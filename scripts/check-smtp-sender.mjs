// Marketing → Email → Sender: saving the mailbox password and the Test button.
//
// Real modules, no network, no mail: the Sender server actions (email/actions.ts),
// lib/email-transport, lib/mailer and lib/smtp-password through jiti, over an
// in-memory store_settings row, with nodemailer replaced in Node's module cache
// (every host below is 127.0.0.1 as well, so nothing could leave this machine).
// No password value is ever printed: failures show lengths and booleans only.
//
//   1. what a paste adds to a password is removed; anything else is kept
//   2. Save: the password stored as cleaned; an empty field keeps the saved one
//   3. Test: the values on screen (saved or not), nothing saved; or the saved mailbox
//   4. errors: refused login → smtp_auth, unreachable → smtp_connection; no secret in them
//   5. a password saved before this fix is cleaned when read (no need to type it again)
//   6. the form: no browser autofill; Test enabled without saving first
//   7. the Sender tab's Arabic (and the order page's mailbox message) is gender-neutral
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-smtp-sender-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + String(extra).slice(0, 400) : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
// Never print a password: only whether it matches, and its length.
const same = (name, got, want) => ok(name, got === want, `got length ${String(got ?? "").length}, want length ${String(want ?? "").length}`);

// ---- stand-ins -------------------------------------------------------------------------------
globalThis.__SS = { settings: {}, writes: [], sent: [], audit: [], fail: null };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
function query(name) {
  let op = "select", payload = null;
  const b = {
    select() { return b; }, eq() { return b; }, order() { return b; }, limit() { return b; }, in() { return b; }, is() { return b; }, gte() { return b; }, lte() { return b; },
    upsert(p) { op = "upsert"; payload = p; return b; }, insert(p) { op = "insert"; payload = p; return b; }, update(p) { op = "update"; payload = p; return b; },
    maybeSingle() { return Promise.resolve(b.result()).then((r) => ({ data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null })); },
    single() { return b.maybeSingle(); },
    result() {
      if (op !== "select") {
        globalThis.__SS.writes.push({ table: name, op, payload: JSON.parse(JSON.stringify(payload)) });
        if (name === "store_settings" && op === "upsert") globalThis.__SS.settings = JSON.parse(JSON.stringify(payload.data));
        return { data: null, error: null };
      }
      if (name === "store_settings") return { data: [{ id: "default", data: JSON.parse(JSON.stringify(globalThis.__SS.settings)) }], error: null };
      return { data: [], error: null };
    },
    then(res, rej) { return Promise.resolve(b.result()).then(res, rej); },
  };
  return b;
}
exports.isSupabaseConfigured = () => true;
exports.getServerSupabase = () => ({ from: (t) => query(t), rpc: () => query("rpc") });
`);
const guardStub = w("guard.js", `exports.requireAdmin = async () => "owner@store"; exports.requireWrite = async () => "owner@store"; exports.requireAnySection = async () => "owner@store";`);
const auditStub = w("audit.js", `exports.writeAudit = async (e) => { globalThis.__SS.audit.push(JSON.parse(JSON.stringify(e))); };`);
const cacheStub = w("cache.js", `exports.revalidatePath = () => {}; exports.revalidateTag = () => {}; exports.unstable_cache = (fn) => fn;`);
const nodemailerStub = w("nodemailer.js", `
module.exports = { createTransport: (opts) => ({
  close() {},
  sendMail: async (m) => {
    const f = globalThis.__SS.fail;
    if (f) { const e = new Error(f.message(opts)); e.code = f.code; throw e; }
    globalThis.__SS.sent.push({ host: opts.host, port: opts.port, user: opts.auth.user, pass: opts.auth.pass, to: m.to, from: m.from });
    return { messageId: "x" };
  },
}) };
`);
const nmPath = require.resolve("nodemailer");
require.cache[nmPath] = { id: nmPath, filename: nmPath, loaded: true, exports: require(nodemailerStub) };
delete process.env.SES_ACCESS_KEY_ID; delete process.env.SES_SECRET_ACCESS_KEY; delete process.env.SES_REGION;
delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: {
    "@/lib/supabase/server": sbStub,
    "@/lib/admin-guard": guardStub,
    "@/lib/audit": auditStub,
    "next/cache": cacheStub,
    "@/": path.join(ROOT, "src") + "/",
    "server-only": serverOnly,
  },
  interopDefault: true,
  cache: false,
  requireCache: false,
});
const P = jiti(path.join(ROOT, "src/lib/smtp-password.ts"));
const A = jiti(path.join(ROOT, "src/app/(admin)/email/actions.ts"));
const TR = jiti(path.join(ROOT, "src/lib/email-transport.ts"));
const MAILER = jiti(path.join(ROOT, "src/lib/mailer.ts"));
const RULES = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));

const APP = "abcdefghijklmnop"; // a made-up 16-letter app password
const SPACED = "abcd efgh ijkl mnop";
const LOCAL = { host: "127.0.0.1", port: 587, user: "shop@mail.example", fromEmail: "", fromName: "Shop" };
const reset = (smtp) => { globalThis.__SS.settings = smtp ? { other: "kept", smtp } : { other: "kept" }; globalThis.__SS.writes = []; globalThis.__SS.sent = []; globalThis.__SS.audit = []; globalThis.__SS.fail = null; };

// =============================================================================
console.log("\n1. What a paste adds is removed; anything else is kept\n");
{
  same("Google's 4×4 app password with spaces → the 16 letters", P.cleanSmtpPassword(SPACED), APP);
  same("…copied with no-break spaces (a web page's spacing)", P.cleanSmtpPassword("abcd\u00a0efgh\u00a0ijkl\u00a0mnop"), APP);
  same("…with a line break and spaces around it", P.cleanSmtpPassword(`  ${SPACED}\n`), APP);
  same("…with invisible characters (zero-width space, BOM)", P.cleanSmtpPassword("\ufeffabcd \u200befgh ijkl mnop\u200d"), APP);
  same("a password with a space inside that is not an app password: kept", P.cleanSmtpPassword("my pass word 9!"), "my pass word 9!");
  same("symbols and case kept exactly", P.cleanSmtpPassword("Xy#9 $%&'()*"), "Xy#9 $%&'()*");
  same("not four groups of four letters: spaces kept", P.cleanSmtpPassword("abcd efgh ijkl"), "abcd efgh ijkl");
  eq("empty, null, only spaces → empty", [P.cleanSmtpPassword(""), P.cleanSmtpPassword(null), P.cleanSmtpPassword("   \n")], ["", "", ""]);
}

// =============================================================================
console.log("\n2. Save\n");
{
  reset({ ...LOCAL, pass: "old-password-1" });
  let r = await A.saveSenderAction({ ...LOCAL, pass: ` ${SPACED} ` });
  same("a pasted app password is saved as its 16 letters", r.ok && globalThis.__SS.settings.smtp.pass, APP);
  ok("…the rest of store_settings is kept", globalThis.__SS.settings.other === "kept");
  ok("…the audit row names the mailbox, never the password", globalThis.__SS.audit.length === 1 && !JSON.stringify(globalThis.__SS.audit).includes(APP) && !JSON.stringify(globalThis.__SS.audit).includes("abcd"));
  r = await A.saveSenderAction({ ...LOCAL, pass: "" });
  same("an empty password field keeps the saved one", r.ok && globalThis.__SS.settings.smtp.pass, APP);
  r = await A.saveSenderAction({ ...LOCAL, pass: "   " });
  same("…so does a field of spaces only", r.ok && globalThis.__SS.settings.smtp.pass, APP);
  r = await A.saveSenderAction({ ...LOCAL, pass: "New Pass 2" });
  same("a new password replaces it (inner spaces kept)", r.ok && globalThis.__SS.settings.smtp.pass, "New Pass 2");
  r = await A.saveSenderAction({ ...LOCAL, host: "bad host!", pass: "x" });
  ok("a bad host is refused and nothing is written", !r.ok && r.error === "bad_host" && globalThis.__SS.settings.smtp.pass === "New Pass 2");
  const src = read("src/app/(admin)/email/actions.ts");
  ok("the password is never logged (no console call near it)", !/console\.(log|warn|error|info)\([^)]*pass/i.test(src));
}

// =============================================================================
console.log("\n3. Test: the values on screen, nothing saved\n");
{
  reset({ ...LOCAL, pass: "old-password-1" });
  let r = await A.testSenderAction("me@test.example", { ...LOCAL, pass: SPACED });
  const s = globalThis.__SS.sent[0];
  same("a new password typed but not saved: Test uses it (cleaned), not the saved one", r.ok && s?.pass, APP);
  ok("…on the host and user typed, to the address typed", s?.host === "127.0.0.1" && s?.user === "shop@mail.example" && s?.to === "me@test.example");
  ok("…says the settings are not saved yet", r.ok && r.data.unsaved === true);
  ok("…and saves nothing", !globalThis.__SS.writes.length && globalThis.__SS.settings.smtp.pass === "old-password-1");
  reset({ ...LOCAL, pass: APP });
  r = await A.testSenderAction("me@test.example", { ...LOCAL, pass: "" });
  same("an empty password field: Test uses the saved password", r.ok && globalThis.__SS.sent[0]?.pass, APP);
  ok("…and nothing unsaved is reported when the form matches what is saved", r.ok && r.data.unsaved === false, JSON.stringify(r));
  reset({ ...LOCAL, pass: APP });
  r = await A.testSenderAction("me@test.example");
  same("without form values (older callers): the saved mailbox", r.ok && globalThis.__SS.sent[0]?.pass, APP);
  reset({ ...LOCAL });
  r = await A.testSenderAction("me@test.example", { ...LOCAL, pass: "" });
  ok("no password typed and none saved: smtp_not_configured, nothing sent", !r.ok && r.error === "smtp_not_configured" && !globalThis.__SS.sent.length);
  r = await A.testSenderAction("not-an-email", { ...LOCAL, pass: "x" });
  ok("a bad test address is refused", !r.ok && r.error === "bad_email");
  const page = read("src/app/(admin)/email/page.tsx");
  ok("the page sends what is on screen to Test", /testSenderAction\(testTo, \{ host, port, user, pass, fromEmail: fromEmail \|\| user, fromName \}\)/.test(page));
  ok("Test is enabled once host, user and a password (typed or saved) are there, without saving first", /disabled=\{busy \|\| !testTo \|\| !host \|\| !user \|\| !\(pass \|\| sender\?\.hasPassword\)\}/.test(page));
  ok("Save and Test cannot run at the same time (one busy flag for both)", /<button onClick=\{save\} disabled=\{busy /.test(page) && /setBusy\(true\);[\s\S]{0,40}const r = await saveSenderAction/.test(page));
}

// =============================================================================
console.log("\n4. Errors, without secrets\n");
{
  reset({ ...LOCAL, pass: APP });
  globalThis.__SS.fail = { code: "EAUTH", message: (o) => `Invalid login: 535-5.7.8 Username and Password not accepted for ${o.auth.user} / ${o.auth.pass}. BadCredentials` };
  let r = await A.testSenderAction("me@test.example", { ...LOCAL, pass: "" });
  eq("Gmail's 535 5.7.8 BadCredentials → smtp_auth", r.error, "smtp_auth");
  const t = await TR.sendWithSmtp({ host: "127.0.0.1", port: 587, secure: false, user: "shop@mail.example", pass: APP, fromEmail: "shop@mail.example", fromName: "" }, { to: "me@test.example", subject: "s", html: "h" });
  ok("the transport's error has the code and neither the user name nor the password", !t.ok && t.code === "EAUTH" && !t.error.includes(APP) && !t.error.includes("shop@mail.example") && t.error.includes("***"));
  globalThis.__SS.fail = { code: "ETIMEDOUT", message: () => "Connection timeout" };
  r = await A.testSenderAction("me@test.example", { ...LOCAL, pass: "" });
  eq("an unreachable server → smtp_connection", r.error, "smtp_connection");
  const E = jiti(path.join(ROOT, "src/app/(admin)/email/email-errors.ts"));
  ok("smtp_auth explains Gmail's app password in Arabic and English, with no secret", /كلمة مرور التطبيق/.test(E.errText("smtp_auth", true)) && /app password/.test(E.errText("smtp_auth", false)));
  ok("Save's errors are explained too (bad_host, bad_user, bad_from_email, bad_port)", ["bad_host", "bad_user", "bad_from_email", "bad_port"].every((k) => E.errText(k, true) !== k && E.errText(k, false) !== k));
}

// =============================================================================
console.log("\n5. A password saved before this fix\n");
{
  reset({ ...LOCAL, pass: ` ${SPACED}\u00a0\n` });
  const cfg = await TR.readStoreSmtp();
  same("the marketing mailbox reads it cleaned", cfg?.pass, APP);
  const r = await A.testSenderAction("me@test.example");
  same("…and the saved-mailbox Test sends with the cleaned value", r.ok && globalThis.__SS.sent[0]?.pass, APP);
  globalThis.__SS.fail = null;
  globalThis.__SS.sent = [];
  const m = await MAILER.sendMail({ to: "me@test.example", subject: "s", html: "h" });
  same("order emails (lib/mailer: notifications, invoice) read it cleaned too", m.ok && globalThis.__SS.sent[0]?.pass, APP);
  eq("…and the mailbox counts as set up", await MAILER.smtpMissing(), []);
  ok("nothing is cached between Save and the mailer: both read store_settings on every send", /from\("store_settings"\)\.select\("data"\)\.eq\("id", "default"\)\.maybeSingle\(\)/.test(read("src/lib/email-transport.ts")) && /from\("store_settings"\)[\s\S]{0,40}\.select\("data"\)/.test(read("src/lib/mailer.ts")));
}

// =============================================================================
console.log("\n6. The form: no browser autofill\n");
{
  const page = read("src/app/(admin)/email/page.tsx");
  const userInput = (page.match(/<input value=\{user\}.*\/>/) || [""])[0];
  const passInput = (page.match(/<input\s+type="password"[\s\S]*?\/>/) || [""])[0];
  ok("the username field: autoComplete=\"off\" (and password managers told to skip it)", /autoComplete="off"/.test(userInput) && /data-1p-ignore/.test(userInput) && /data-lpignore="true"/.test(userInput), userInput);
  ok("the password field: autoComplete=\"new-password\" (never the account's saved password)", /autoComplete="new-password"/.test(passInput) && /data-1p-ignore/.test(passInput) && /name="smtp-app-password"/.test(passInput), passInput);
}

// =============================================================================
console.log("\n7. Gender-neutral Arabic\n");
{
  const page = read("src/app/(admin)/email/page.tsx");
  const start = page.indexOf("function SenderTab(");
  const end = page.indexOf("\nfunction ", page.indexOf("function UtmDefaultsCard("));
  const parts = page.slice(start, end) + read("src/app/(admin)/email/sending-domain.tsx");
  const errors = read("src/app/(admin)/email/email-errors.ts");
  const senderErrors = ["bad_domain", "no_domain", "domain_not_verified", "smtp_not_configured", "smtp_auth", "smtp_connection", "bad_host", "bad_user", "bad_from_email", "bad_port"]
    .map((k) => (errors.match(new RegExp(`${k}: \\{\\s*ar: "([^"]+)"`)) || [])[1]);
  const orderMsg = (read("src/app/(admin)/orders/order-ui.tsx").match(/smtp_not_configured: \{ ar: "([^"]+)"/) || [])[1];
  const strings = [...parts.matchAll(/"([^"]*[\u0600-\u06FF][^"]*)"/g), ...parts.matchAll(/`([^`]*[\u0600-\u06FF][^`]*)`/g)].map((m) => m[1]).concat(senderErrors.filter(Boolean), orderMsg ? [orderMsg] : []);
  const FEM = /(^|[\s«(،])(استخدمي|ابعتي|ضيفي|تقدري|أرسلي|اتركيها|اتركي|أضيفي|اختاري|اكتبي|دوسي|غيّري|غيري|اشتريتي|راجعي|جربي|جرّبي|حطي|اعملي|خلي|خلّي)(?=$|[\s،.:»)…])/;
  const bad = strings.filter((s) => FEM.test(s) || RULES.arabicGenderedSentence(s) || RULES.arabicGenderedCommand(s));
  ok(`the Sender tab (mailbox, sending domain, UTMs), its errors and the order page's mailbox message: ${strings.length} Arabic strings, none gendered`, strings.length >= 40 && senderErrors.every(Boolean) && Boolean(orderMsg) && !bad.length, JSON.stringify(bad));
  ok("«تواصل معنا» is not added to the gender-check list", ![...RULES.ARABIC_MASCULINE_IMPERATIVES, ...RULES.ARABIC_FEMININE_IMPERATIVES].includes("تواصل") && !RULES.arabicGenderedSentence("تواصل معنا"));
  ok("package.json runs this check as check:smtp-sender", /"check:smtp-sender": "node scripts\/check-smtp-sender\.mjs"/.test(read("package.json")));
}

fs.rmSync(SD, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
