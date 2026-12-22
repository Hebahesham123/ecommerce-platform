// store_settings holds ONE row on the server (check constraint single_row:
// id = 'default'). Every setting a feature keeps there must be a key of that
// row's data. Saving a row of its own worked on a database without the
// constraint and failed live with
//   new row for relation "store_settings" violates check constraint "single_row"
// ("Used today" stayed 0, the daily cap was never enforced).
//
//   A. every setting, through the real code, against a fake database that
//      enforces single_row: save, read back, other keys kept, old rows read.
//   B. the same against the local test database, which must have the
//      constraint too (scripts/migration-test/prod-shape.sql). Skipped when
//      it is not running. LOCAL_DB_URL / LOCAL_DB_KEY override the defaults.
//   C. the source: no store_settings write with an id other than "default".
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(ROOT, "package.json"));
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-store-settings-"));
const serverOnly = path.join(stubDir, "server-only.js");
fs.writeFileSync(serverOnly, "module.exports = {};\n");
const fakeServer = path.join(stubDir, "supabase-server.js");
fs.writeFileSync(fakeServer, "module.exports = { getServerSupabase: () => globalThis.__fakeSb, isSupabaseConfigured: () => true };\n");
const loader = (alias) => require("jiti")(path.join(ROOT, "package.json"), { alias: { "@/lib/supabase/server": alias, "@/": path.join(ROOT, "src") + "/", "server-only": serverOnly }, interopDefault: true, cache: false, requireCache: false });

let pass = 0, fail = 0, skipped = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};
// jsonb keeps its own key order: compare with the keys sorted
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const VIOLATION = { code: "23514", message: 'new row for relation "store_settings" violates check constraint "single_row"' };

// ---- a fake database with the server's constraint ------------------------------------
function fakeDb({ singleRow = true } = {}) {
  const rows = new Map(); // id -> { id, data, updated_at }
  const glossary = [];
  let clock = 0;
  const stamp = () => new Date(Date.UTC(2026, 11, 15, 0, 0, 0, ++clock)).toISOString();
  const db = { rows, glossary, writes: 0, beforeUpdate: null, singleRow };
  const put = (row) => {
    if (db.singleRow && row.id !== "default") return VIOLATION;
    const old = rows.get(row.id);
    rows.set(row.id, { id: row.id, data: structuredClone(row.data ?? old?.data ?? {}), updated_at: stamp() });
    db.writes++;
    return null;
  };
  db.from = (table) => {
    const q = { table, filters: [], op: "select", wantRows: false };
    const match = (r) => q.filters.every(([c, v]) => (v === null ? r[c] == null : r[c] === v));
    const run = async () => {
      if (table === "translation_glossary") {
        if (q.op === "upsert") for (const r of q.payload) if (!glossary.some((g) => g.locale === r.locale && g.term === r.term)) glossary.push({ ...r });
        return { data: null, error: null };
      }
      if (q.op === "select") {
        const hit = [...rows.values()].filter(match).map((r) => structuredClone(r));
        return { data: q.single ? hit[0] ?? null : hit, error: null };
      }
      if (q.op === "insert") {
        if (rows.has(q.payload.id)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
        return { data: null, error: put(q.payload) };
      }
      if (q.op === "upsert") return { data: null, error: put(q.payload) };
      if (q.op === "update") {
        if (db.beforeUpdate) { const f = db.beforeUpdate; db.beforeUpdate = null; await f(); }
        const hit = [...rows.values()].filter(match);
        for (const r of hit) { const e = put({ ...r, ...q.payload }); if (e) return { data: null, error: e }; }
        return { data: q.wantRows ? hit.map((r) => ({ id: r.id })) : null, error: null };
      }
      throw new Error("fake: " + q.op);
    };
    const b = {
      select() { if (q.op !== "select") q.wantRows = true; return b; },
      eq(c, v) { q.filters.push([c, v]); return b; },
      is(c, v) { q.filters.push([c, v]); return b; },
      maybeSingle() { q.single = true; return run(); },
      insert(p) { q.op = "insert"; q.payload = p; return b; },
      upsert(p) { q.op = "upsert"; q.payload = p; return b; },
      update(p) { q.op = "update"; q.payload = p; return b; },
      then(res, rej) { return run().then(res, rej); },
    };
    return b;
  };
  return db;
}

const F = loader(fakeServer);
const K = F(path.join(ROOT, "src/lib/store-settings-keys.ts"));
const SW = F(path.join(ROOT, "src/lib/translation-sweep-server.ts"));
const TI = F(path.join(ROOT, "src/lib/theme-i18n-server.ts"));
const S = F(path.join(ROOT, "src/lib/translation-sweep.ts"));
const T = F(path.join(ROOT, "src/lib/theme-i18n.ts"));

const SETTINGS = [
  ["product auto-translate settings", S.CONFIG_ROW, { enabled: true, daily_cap: 40 }],
  ["product auto-translate status", S.STATUS_ROW, { day: "2026-12-15", translated: 3, attempts: 4, last_run_at: "2026-12-15T10:00:00.000Z", last_error: null }],
  ["theme text daily cap", T.THEME_CAP_ROW, { daily_cap: 1500 }],
  ["theme text used today", T.THEME_CAP_STATUS_ROW, { day: "2026-12-15", strings: 212 }],
];

console.log("\nA. the real code, against a database with single_row");
{
  const db = fakeDb();
  globalThis.__fakeSb = db;
  db.rows.set("default", { id: "default", data: { general: { store_name: "Beauty Bar" }, payments: { cod: true } }, updated_at: "2026-12-01T00:00:00.000Z" });
  ok("the fake refuses a row of its own, like the server", same(await db.from("store_settings").upsert({ id: "x", data: {} }).then((r) => r.error), VIOLATION));

  for (const [name, key, value] of SETTINGS) {
    let err = null;
    try { await SW.writeSweepRow(key, value); } catch (e) { err = e.message; }
    ok(`${name}: saves`, !err, err ?? "");
    ok(`${name}: reads back`, same(await SW.readSweepRow(key), value));
    ok(`${name}: is a key of the default row`, same(db.rows.get("default").data[key], value));
  }
  await SW.writeSweepRow(T.THEME_CAP_STATUS_ROW, { day: "2026-12-15", strings: 400 });
  ok("theme text used today: a second save replaces the count", T.cleanThemeCapStatus(await SW.readSweepRow(T.THEME_CAP_STATUS_ROW), new Date("2026-12-15T12:00:00Z")).strings === 400);

  await K.writeSettingKey(db, TI.MACHINE_MODE_ROW, { mode: "on" });
  TI.invalidateThemeTranslations?.();
  ok("machine translation mode: saves and reads back", (await TI.machineMode()) === "on");

  await TI.ensureGlossarySeed();
  const seeded = db.rows.get("default").data[TI.GLOSSARY_SEEDED_ROW];
  ok("glossary seed: flag saved in the default row", Boolean(seeded?.at) && db.glossary.length === TI.GLOSSARY_SEED.length);
  db.glossary.length = 0;
  await TI.ensureGlossarySeed();
  ok("glossary seed: runs once (a deleted term stays deleted)", db.glossary.length === 0);

  const d = db.rows.get("default").data;
  ok("other keys are kept (general, payments)", d.general?.store_name === "Beauty Bar" && d.payments?.cod === true);
  ok("still one row", db.rows.size === 1 && db.rows.has("default"));
}
{
  // two saves at once: the merchant saves General while the counter is written
  const db = fakeDb();
  db.rows.set("default", { id: "default", data: { general: { store_name: "A" } }, updated_at: "2026-12-01T00:00:00.000Z" });
  db.beforeUpdate = async () => {
    const cur = db.rows.get("default");
    db.rows.set("default", { ...cur, data: { ...cur.data, general: { store_name: "B" } }, updated_at: "2026-12-02T00:00:00.000Z" });
  };
  await K.writeSettingKey(db, T.THEME_CAP_STATUS_ROW, { day: "2026-12-15", strings: 9 });
  const d = db.rows.get("default").data;
  ok("a save in between is not lost (reads again, retries)", d.general?.store_name === "B" && d[T.THEME_CAP_STATUS_ROW]?.strings === 9, JSON.stringify(d));
}
{
  // no default row yet: created with the key
  const db = fakeDb();
  await K.writeSettingKey(db, S.CONFIG_ROW, { enabled: false, daily_cap: 50 });
  ok("no default row yet: created, with the key", db.rows.get("default")?.data?.[S.CONFIG_ROW]?.daily_cap === 50);
}
{
  // a database from before: rows of their own are still read, until saved
  const db = fakeDb({ singleRow: false });
  db.rows.set("default", { id: "default", data: {}, updated_at: null });
  db.rows.set(T.THEME_CAP_ROW, { id: T.THEME_CAP_ROW, data: { daily_cap: 777 }, updated_at: null });
  db.rows.set(TI.MACHINE_MODE_ROW, { id: TI.MACHINE_MODE_ROW, data: { mode: "off" }, updated_at: null });
  ok("old row of its own: read as a fallback (cap)", (await K.readSettingKey(db, T.THEME_CAP_ROW))?.daily_cap === 777);
  ok("old row of its own: read as a fallback (machine mode)", (await K.readSettingKey(db, TI.MACHINE_MODE_ROW))?.mode === "off");
  db.singleRow = true;
  await K.writeSettingKey(db, T.THEME_CAP_ROW, { daily_cap: 900 });
  ok("once saved, the key in the default row wins", (await K.readSettingKey(db, T.THEME_CAP_ROW))?.daily_cap === 900);
  ok("nothing saved: null", (await K.readSettingKey(db, "never_saved")) === null);
}

console.log("\nB. the local test database");
{
  const url = process.env.LOCAL_DB_URL || "http://localhost:54321";
  const keyFile = path.join(os.homedir(), "local-db", "service-key.txt");
  const key = process.env.LOCAL_DB_KEY || (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, "utf8").trim() : "");
  let up = false;
  if (key) { try { up = (await fetch(url + "/rest/v1/store_settings?select=id&limit=1", { headers: { apikey: key, Authorization: "Bearer " + key } })).ok; } catch { up = false; } }
  if (!up) {
    skipped++;
    console.log(`  skip local database not running at ${url} (start it: local-db/start.sh)`);
  } else {
    process.env.DATABASE_API_URL = url;
    process.env.DATABASE_API_KEY = key;
    const R = loader(path.join(ROOT, "src/lib/supabase/server.ts"));
    const sb = R(path.join(ROOT, "src/lib/supabase/server.ts")).getServerSupabase();
    const RK = R(path.join(ROOT, "src/lib/store-settings-keys.ts"));
    const RSW = R(path.join(ROOT, "src/lib/translation-sweep-server.ts"));
    const RTI = R(path.join(ROOT, "src/lib/theme-i18n-server.ts"));
    const probe = await sb.from("store_settings").insert({ id: "__single_row_probe__", data: {} });
    if (!probe.error) await sb.from("store_settings").delete().eq("id", "__single_row_probe__");
    ok("local DB has single_row, like the server", /single_row/.test(probe.error?.message ?? ""), probe.error?.message ?? "a second row was accepted: run scripts/migration-test/prod-shape.sql");
    const { data: before } = await sb.from("store_settings").select("data").eq("id", "default").maybeSingle();
    const original = before?.data ?? {};
    try {
      for (const [name, k, value] of SETTINGS) {
        let err = null;
        try { await RSW.writeSweepRow(k, value); } catch (e) { err = e.message; }
        ok(`local: ${name}: saves`, !err, err ?? "");
        ok(`local: ${name}: reads back`, same(await RSW.readSweepRow(k), value));
      }
      for (const [name, k, value] of [["machine translation mode", RTI.MACHINE_MODE_ROW, { mode: "off" }], ["glossary seeded flag", RTI.GLOSSARY_SEEDED_ROW, { at: "2026-12-15T00:00:00.000Z" }]]) {
        let err = null;
        try { await RK.writeSettingKey(sb, k, value); } catch (e) { err = e.message; }
        ok(`local: ${name}: saves`, !err, err ?? "");
        ok(`local: ${name}: reads back`, same(await RK.readSettingKey(sb, k), value));
      }
      RTI.invalidateThemeTranslations?.();
      ok("local: machineMode() reads the saved mode", (await RTI.machineMode()) === "off");
      const { data: after } = await sb.from("store_settings").select("id, data");
      ok("local: still one row, other keys kept", after?.length === 1 && Object.keys(original).every((k) => same(after[0].data[k], original[k])), JSON.stringify(after?.map((r) => r.id)));
    } finally {
      await sb.from("store_settings").update({ data: original }).eq("id", "default");
    }
  }
}

console.log("\nC. the source");
{
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) files.push(p); } };
  walk(path.join(ROOT, "src"));
  const bad = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).replace(/\\/g, "/");
    if (rel === "src/lib/store-settings-keys.ts") continue;
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/from\("store_settings"\)([\s\S]{0,240})/g)) {
      const chain = m[1].split(/;\s*\n/)[0];
      const id = chain.match(/\.(?:upsert|insert)\(\{\s*id:\s*([^,}\s]+)/)?.[1] ?? chain.match(/\.eq\("id",\s*([^)]+)\)/)?.[1];
      if (id && id !== '"default"') bad.push(`${rel}: id ${id}`);
    }
  }
  ok('every store_settings read/write in src uses id "default" (or store-settings-keys)', !bad.length, bad.join("; "));
  const lang = fs.readFileSync(path.join(ROOT, "src/app/(admin)/settings/languages/actions.ts"), "utf8");
  ok("Languages saves the machine mode as a key", /writeSettingKey\(getServerSupabase\(\), MACHINE_MODE_ROW/.test(lang));
  const tm = fs.readFileSync(path.join(ROOT, "scripts/test-migration.mjs"), "utf8");
  ok("test:migration applies prod-shape.sql (single_row)", /prod-shape\.sql/.test(tm) && /single_row check \(id = 'default'\)/.test(fs.readFileSync(path.join(ROOT, "scripts/migration-test/prod-shape.sql"), "utf8")));
}

fs.rmSync(stubDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped` : ""}`);
process.exit(fail ? 1 : 0);
