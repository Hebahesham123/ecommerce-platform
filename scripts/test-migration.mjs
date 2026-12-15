// =============================================================================
// Execute the migrations against a real Postgres 17, not read them.
//
//   npm run test:migration              # the newest migration
//   npm run test:migration -- 0073      # a named one
//   npm run test:migration -- --keep    # leave the server up afterwards
//
// Why this exists: 0073 reached production carrying `min((a, b))`, which is
// not a function Postgres has. check:variants read the file and saw nothing
// wrong, because a regex cannot know which functions exist. The migration had
// never been executed.
//
// What it does, from nothing, every time:
//
//   1. starts a throwaway Postgres 17.2 - the version production runs
//   2. creates what a Supabase project provides and a bare server does not
//      (the three PostgREST roles, auth.users, storage.buckets/objects)
//   3. applies every migration BEFORE the one under test, in order
//   4. seeds a catalogue built to hit the awkward branches
//   5. applies the migration under test with psql -1 -v ON_ERROR_STOP=1, the
//      way it is applied on the server, and prints the output
//   6. asserts what it did to the data
//
// Engines, in order of preference:
//
//   docker        - `docker run postgres:17.2`. Nothing to install.
//   PG_BIN=<dir>  - a directory holding initdb/pg_ctl/psql, for a machine
//                   with no Docker. A cluster is created under the system
//                   temp directory and removed at the end.
// =============================================================================

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const FIXTURES = path.join(ROOT, "scripts/migration-test");
const IMAGE = "postgres:17.2";
const DB = "store";
const USER = "postgres";
const PASSWORD = "migration-test-only";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const wanted = args.filter((a) => !a.startsWith("-"));

// ---- the files ---------------------------------------------------------------
const all = fs
  .readdirSync(MIGRATIONS)
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort();
if (!all.length) die("No migrations found in " + MIGRATIONS);

const target = wanted.length
  ? all.find((f) => f.startsWith(wanted[0].padStart(4, "0")))
  : all[all.length - 1];
if (!target) die(`No migration matching "${wanted[0]}"`);
const before = all.slice(0, all.indexOf(target));

// =============================================================================
// Engines
// =============================================================================
function have(cmd) {
  const r = spawnSync(cmd, ["--version"], { stdio: "ignore", shell: process.platform === "win32" });
  return !r.error && r.status === 0;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, {
    encoding: "utf8",
    shell: process.platform === "win32",
    ...opts,
  });
  if (r.error) throw r.error;
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

/** Postgres in a container. */
function dockerEngine() {
  const name = "bb-migration-test";
  run("docker", ["rm", "-f", name], { stdio: "ignore" });
  return {
    kind: "docker " + IMAGE,
    async start() {
      const r = run("docker", [
        "run", "-d", "--name", name,
        "-e", `POSTGRES_PASSWORD=${PASSWORD}`,
        "-e", `POSTGRES_DB=${DB}`,
        IMAGE,
      ]);
      if (r.status !== 0) die("docker run failed:\n" + r.out);
      // Wait for the server, not for a fixed number of seconds.
      for (let i = 0; i < 120; i++) {
        const p = run("docker", ["exec", name, "pg_isready", "-U", USER, "-d", DB]);
        if (p.status === 0) return;
        await sleep(500);
      }
      die("the container never became ready:\n" + run("docker", ["logs", name]).out);
    },
    psql(sqlFile, extra = []) {
      const sql = fs.readFileSync(sqlFile, "utf8");
      return pipe("docker", [
        "exec", "-i", "-e", "PGPASSWORD=" + PASSWORD, name,
        "psql", "-U", USER, "-d", DB, "-v", "ON_ERROR_STOP=1",
        ...extra, "-f", "-",
      ], sql);
    },
    stop() {
      if (KEEP) {
        console.log(`\n(--keep: container "${name}" left running)`);
        return;
      }
      run("docker", ["rm", "-f", name], { stdio: "ignore" });
    },
  };
}

/** Postgres from a directory of binaries, for a machine with no Docker. */
function binEngine(bin) {
  const exe = (n) => path.join(bin, process.platform === "win32" ? n + ".exe" : n);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bb-migration-test-"));
  const data = path.join(base, "data");
  const pwFile = path.join(base, "pw");
  let port = 0;

  return {
    kind: "PG_BIN " + bin,
    async start() {
      fs.writeFileSync(pwFile, PASSWORD, "utf8");
      let r = run(exe("initdb"), [
        "-D", data, "-U", USER, "--pwfile=" + pwFile,
        "--encoding=UTF8", "--locale=C", "-A", "trust",
      ]);
      if (r.status !== 0) die("initdb failed:\n" + r.out);

      port = await freePort();
      // Loopback only, and a unique port, so this never collides with a real
      // server or answers anything outside this machine.
      r = run(exe("pg_ctl"), [
        "-D", data, "-l", path.join(base, "server.log"),
        "-o", `-p ${port} -h 127.0.0.1 -k ${base} -c listen_addresses=127.0.0.1`,
        "-w", "start",
      ]);
      if (r.status !== 0) {
        die("pg_ctl start failed:\n" + r.out + "\n" + tail(path.join(base, "server.log")));
      }
      r = run(exe("createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", USER, DB]);
      if (r.status !== 0) die("createdb failed:\n" + r.out);
    },
    psql(sqlFile, extra = []) {
      const sql = fs.readFileSync(sqlFile, "utf8");
      return pipe(
        exe("psql"),
        ["-h", "127.0.0.1", "-p", String(port), "-U", USER, "-d", DB,
         "-v", "ON_ERROR_STOP=1", ...extra, "-f", "-"],
        sql,
        { PGPASSWORD: PASSWORD, PGCLIENTENCODING: "UTF8" },
      );
    },
    stop() {
      if (KEEP) {
        console.log(`\n(--keep: cluster left at ${data} on port ${port})`);
        return;
      }
      run(exe("pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
      try {
        fs.rmSync(base, { recursive: true, force: true });
      } catch {
        /* a file still held open on Windows is not a test failure */
      }
    },
  };
}

/** psql reads the script on stdin, so nothing has to be copied into a container. */
function pipe(cmd, argv, stdin, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, argv, {
      env: { ...process.env, ...env },
      shell: process.platform === "win32",
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (status) => resolve({ status, out }));
    p.stdin.end(stdin, "utf8");
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (f, n = 40) => {
  try {
    return fs.readFileSync(f, "utf8").split("\n").slice(-n).join("\n");
  } catch {
    return "";
  }
};
function die(msg) {
  console.error("\n" + msg);
  process.exit(1);
}

// =============================================================================
// The run
// =============================================================================
const engine = process.env.PG_BIN
  ? binEngine(process.env.PG_BIN)
  : have("docker")
    ? dockerEngine()
    : die(
        "No Postgres to test against.\n\n" +
          "  Either install Docker (then this needs nothing else):\n" +
          "    npm run test:migration\n\n" +
          "  Or point PG_BIN at a directory holding initdb/pg_ctl/psql from\n" +
          "  PostgreSQL 17:\n" +
          "    PG_BIN=/usr/lib/postgresql/17/bin npm run test:migration\n",
      );

console.log(`Testing ${target}`);
console.log(`  engine:  ${engine.kind}`);
console.log(`  before:  ${before.length} migration(s)`);
console.log("");

let failed = false;
try {
  await engine.start();

  // ---- what Supabase provides and a bare server does not -------------------
  let r = await engine.psql(path.join(FIXTURES, "bootstrap.sql"), ["--single-transaction"]);
  if (r.status !== 0) die("bootstrap failed:\n" + r.out);

  // ---- the schema the migration will meet ----------------------------------
  // One file at a time, each in a single transaction. -1 is not only the
  // stricter choice: 0025 builds a temp table ON COMMIT DROP and then reads
  // it, which needs the whole file inside one transaction or the table is
  // gone by the next statement.
  for (const f of before) {
    r = await engine.psql(path.join(MIGRATIONS, f), ["-1"]);
    if (r.status !== 0) die(`${f} failed:\n` + r.out);
  }
  console.log(`  applied ${before.length} earlier migration(s) cleanly`);

  // ---- what the server has that no migration creates -----------------------
  // store_settings allows one row (single_row): see migration-test/prod-shape.sql.
  r = await engine.psql(path.join(FIXTURES, "prod-shape.sql"), ["-1"]);
  if (r.status !== 0) die("prod-shape.sql failed:\n" + r.out);

  // ---- the fixture, if this migration has one -------------------------------
  // Per migration, in migration-test/<nnnn>/. A seed written for 0073 is
  // applied AFTER 0073 when the target is 0074, so 0073's backfill never sees
  // it and its assertions fail against a migration they were never about.
  const fixtures = path.join(FIXTURES, target.slice(0, 4));
  const seed = path.join(fixtures, "seed.sql");
  if (fs.existsSync(seed)) {
    r = await engine.psql(seed);
    if (r.status !== 0) die("seed failed:\n" + r.out);
    console.log(`  seeded ${path.basename(fixtures)}/seed.sql`);
  } else {
    console.log("  no seed for this migration (its self-test builds its own data)");
  }

  // ---- the migration under test --------------------------------------------
  console.log(`\n$ psql -1 -v ON_ERROR_STOP=1 -f ${target}\n`);
  r = await engine.psql(path.join(MIGRATIONS, target), ["--single-transaction", "--echo-errors"]);
  console.log(r.out.trimEnd());
  if (r.status !== 0) {
    console.error(`\n${target} FAILED (nothing was committed)`);
    failed = true;
  } else {
    console.log("\nCOMMIT");

    // ---- what it did to the data -------------------------------------------
    const after = path.join(fixtures, "after.sql");
    if (fs.existsSync(after)) {
      console.log(`\n$ psql -f ${path.basename(fixtures)}/after.sql\n`);
      const a = await engine.psql(after);
      console.log(a.out.trimEnd());
      if (a.status !== 0) {
        console.error("\nthe assertions FAILED");
        failed = true;
      }
    }

    // ---- and the checks that hold for every migration ------------------------
    const probe = path.join(FIXTURES, "probe.sql");
    if (!failed && fs.existsSync(probe)) {
      const p = await engine.psql(probe);
      console.log(p.out.trimEnd());
      if (p.status !== 0) failed = true;
    }
  }
} finally {
  engine.stop();
}

console.log(failed ? `\n${target}: FAILED` : `\n${target}: passed`);
process.exit(failed ? 1 : 0);
