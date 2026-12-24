// Settings → Notifications → "Send test email" (Shopify's "Send test notification").
//
// Real modules, no network, no mail: the server action (actions.ts), the
// notifications library and the real mailer, through jiti, over an in-memory
// database that records every write, a recording audit log, an admin guard
// that can refuse, and a nodemailer stand-in.
//
//   1. admin only
//   2. the address: one valid address, only there, never the customer
//   3. the subject: «[تجربة]» in Arabic, "[Test]" otherwise; rendered as a real message
//   4. the text being edited (unsaved) is what is sent
//   5. an order number: that order's real data, read only
//   6. nothing written: no setting, no order, no order event; works with automatic sending off
//   7. clear errors: no mailbox user / password, refused login, unreachable server; no secret shown
//   8. rate limit (10 an hour per admin) and the audit row (no body)
//   9. the screen: button, fields, gender-neutral Arabic; the invoice uses the same mailer
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-notification-test-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + String(extra).slice(0, 500) : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- stand-ins -------------------------------------------------------------------------------
globalThis.__NT = { tables: {}, writes: [], settings: {}, mail: [], audit: [], who: "owner@store", admin: true, smtpMissing: [], sendResult: { ok: true }, transport: null };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
const at = (row, col) => col.split(".").reduce((v, k) => (v == null ? v : Array.isArray(v) ? v[0]?.[k] : v[k]), row);
function query(name) {
  const f = [];
  let op = "select", payload = null, ord = null, lim = null;
  const rows = () => {
    let r = (globalThis.__NT.tables[name] ?? []).filter((x) => f.every((fn) => fn(x)));
    if (ord) r = [...r].sort((a, b) => (ord.asc ? 1 : -1) * ((a[ord.col] ?? 0) - (b[ord.col] ?? 0)));
    return lim == null ? r : r.slice(0, lim);
  };
  const done = () => {
    if (op !== "select") { globalThis.__NT.writes.push({ table: name, op, payload }); return { data: null, error: null }; }
    return { data: JSON.parse(JSON.stringify(rows())), error: null };
  };
  const b = {
    select() { return b; }, range() { return b; },
    order(col, o) { ord = { col, asc: o?.ascending !== false }; return b; },
    limit(n) { lim = n; return b; },
    eq(c, v) { f.push((r) => at(r, c) === v); return b; },
    in(c, vs) { f.push((r) => vs.includes(at(r, c))); return b; },
    is(c, v) { f.push((r) => (at(r, c) ?? null) === v); return b; },
    update(p) { op = "update"; payload = p; return b; },
    insert(p) { op = "insert"; payload = p; return b; },
    upsert(p) { op = "upsert"; payload = p; return b; },
    delete() { op = "delete"; return b; },
    maybeSingle() { const r = done(); return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error }); },
    single() { return b.maybeSingle(); },
    then(res, rej) { return Promise.resolve(done()).then(res, rej); },
  };
  return b;
}
exports.isSupabaseConfigured = () => true;
exports.getServerSupabase = () => ({ from: (t) => query(t), rpc: () => query("rpc") });
`);
const settingsStub = w("settings.js", `
exports.getSettingsSection = async (k) => globalThis.__NT.settings[k] ?? {};
exports.forgetSettings = () => {};
`);
const mailStub = w("mail.js", `
exports.sendMail = async (m) => { globalThis.__NT.mail.push(m); return globalThis.__NT.sendResult; };
exports.smtpMissing = async () => globalThis.__NT.smtpMissing;
exports.isMailerReady = async () => !globalThis.__NT.smtpMissing.length;
`);
const guardStub = w("guard.js", `exports.requireAdmin = async () => { if (!globalThis.__NT.admin) throw new Error("not_authorised"); return globalThis.__NT.who; }; exports.requireWrite = async () => { if (!globalThis.__NT.admin) throw new Error("not_authorised"); return globalThis.__NT.who; }; exports.requireAnySection = async () => { if (!globalThis.__NT.admin) throw new Error("not_authorised"); return globalThis.__NT.who; };`);
const auditStub = w("audit.js", `exports.writeAudit = async (e) => { globalThis.__NT.audit.push(JSON.parse(JSON.stringify(e))); };`);
const cacheStub = w("cache.js", `exports.revalidatePath = () => {};`);
const nodemailerStub = w("nodemailer.js", `
module.exports = { createTransport: (opts) => ({ sendMail: async (m) => { const t = globalThis.__NT.transport; if (t && t.fail) { const e = new Error(t.fail.message); e.code = t.fail.code; throw e; } globalThis.__NT.mail.push({ via: "nodemailer", opts, ...m }); return {}; } }) };
`);
const alias = {
  "@/lib/supabase/server": sbStub,
  "@/lib/settings-server": settingsStub,
  "@/lib/admin-guard": guardStub,
  "@/lib/audit": auditStub,
  "next/cache": cacheStub,
  "@/": path.join(ROOT, "src") + "/",
  "server-only": serverOnly,
};
const jitiFor = (extra) => require("jiti")(path.join(ROOT, "package.json"), { alias: { ...extra, ...alias }, interopDefault: true, cache: false, requireCache: false });
process.env.NEXT_PUBLIC_SITE_URL = "https://store.example";
const J = jitiFor({ "@/lib/mailer": mailStub });
const A = J(path.join(ROOT, "src/app/(admin)/settings/notifications/actions.ts"));
const ON = J(path.join(ROOT, "src/lib/order-notifications.ts"));
const RULES = J(path.join(ROOT, "src/lib/ai-copy-rules.ts"));
// The real mailer with nodemailer replaced in Node's module cache (a jiti alias does not reach a
// package in node_modules), so no SMTP connection is ever opened. Its mailbox also points at
// 127.0.0.1:1 below, so even a real nodemailer could not leave this machine.
const nmPath = require.resolve("nodemailer");
require.cache[nmPath] = { id: nmPath, filename: nmPath, loaded: true, exports: require(nodemailerStub) };
const MAILER = jitiFor({})(path.join(ROOT, "src/lib/mailer.ts"));

const T = globalThis.__NT.tables;
T.store_locales = [
  { code: "en", is_default: true, published: true, position: 0 },
  { code: "ar", is_default: false, published: true, position: 1 },
];
T.store_customers = [{ phone: "+201000000002", email: "sam@example.com" }];
T.store_orders = [
  { id: "o2", order_number: "1002", phone: "+201000000002", customer_name: "Sam Real", total: 300, amount_paid: 0, subtotal: 280, shipping_cost: 20, created_at: "2026-03-05T10:00:00Z", language: "en", store_order_items: [{ product_name: "Silk Scarf", quantity: 2, price: 140, total: 280 }] },
];
T.order_fulfillments = [{ order_number: "1002", tracking: "TRK-OLD", sequence: 1 }, { order_number: "1002", tracking: "TRK-NEW", sequence: 2 }];
T.content_translations = [];
globalThis.__NT.settings.general = { store_name: "Nile Goods", store_phone: "0100 000 0000", store_email: "hello@nile.example", currency: "EGP" };
globalThis.__NT.settings.notifications = {}; // automatic sending OFF (the default)
const reset = () => Object.assign(globalThis.__NT, { writes: [], mail: [], audit: [], admin: true, smtpMissing: [], sendResult: { ok: true }, transport: null });
// Each test admin gets its own hour, so the rate limit only bites where it is tested.
let adminN = 0;
const freshAdmin = () => { globalThis.__NT.who = `admin${++adminN}@store`; };
const send = (o = {}) => A.sendTestNotification(o.event ?? "order_confirmation", o.language ?? "en", o.to ?? "me@test.example", o.draft ?? null, o.order ?? null);

// =============================================================================
console.log("\n1. Admin only\n");
{
  reset(); freshAdmin();
  globalThis.__NT.admin = false;
  let refused = false;
  try { await send(); } catch (e) { refused = /not_authorised/.test(e.message); }
  ok("without an admin: refused before anything happens (nothing sent, nothing audited)", refused && !globalThis.__NT.mail.length && !globalThis.__NT.audit.length);
  ok("requireAdmin() is the action's first line", /export async function sendTestNotification\([\s\S]*?\): Promise<[^{]*\{[^}]*\}>> \{\n  const who = await require(?:Admin|Write|AnySection|Owner)\([^)]*\);/.test(read("src/app/(admin)/settings/notifications/actions.ts")));
}

// =============================================================================
console.log("\n2. The address: one valid address, only there\n");
{
  const good = ["me@test.example", "a.b+tag@sub.domain.co", "Owner@Store.EG"];
  const bad = ["", "me", "me@", "@x.com", "me@x", "me@x.c", "a b@x.com", "a@x.com, b@y.com", "a@x.com;b@y.com", "Name <a@x.com>", "a@x.com\nBcc: b@y.com", "a..b@x.com", ".a@x.com", "a@x..com", "x".repeat(65) + "@x.com", "a@" + "d".repeat(250) + ".com"];
  ok("valid: " + good.join(", "), good.every((g) => ON.cleanTestAddress(g) === g));
  const passed = bad.filter((b) => ON.cleanTestAddress(b) !== null);
  ok(`refused: empty, no @, no domain, two addresses, a name, a header injection, dots, too long (${bad.length})`, !passed.length, JSON.stringify(passed));
  reset(); freshAdmin();
  const r = await send({ to: "a@x.com, victim@y.com" });
  ok("the action refuses a bad address with bad_address and sends nothing", !r.ok && r.error === "bad_address" && !globalThis.__NT.mail.length);
  reset(); freshAdmin();
  const r2 = await send({ to: "  me@test.example  ", order: "1002" });
  ok("sent to the typed address only (trimmed), even with a real order: never the customer's", r2.ok && globalThis.__NT.mail.length === 1 && globalThis.__NT.mail[0].to === "me@test.example" && !JSON.stringify(globalThis.__NT.mail).includes("sam@example.com"), JSON.stringify(globalThis.__NT.mail.map((m) => m.to)));
}

// =============================================================================
console.log("\n3. Subject prefix per language; rendered as a real message\n");
{
  eq("testSubject", [ON.testSubject("Order #1042 confirmed", "en"), ON.testSubject("تم تأكيد طلبك #1042", "ar"), ON.testSubject("Commande", "fr"), ON.testSubject("x", "ar-eg")], ["[Test] Order #1042 confirmed", "[تجربة] تم تأكيد طلبك #1042", "[Test] Commande", "[تجربة] x"]);
  reset(); freshAdmin();
  const en = await send({ language: "en" });
  const m = globalThis.__NT.mail[0];
  ok("English: subject starts with [Test], left-to-right email, the store's name, money in EGP, sample order #1042", en.ok && /^\[Test\] /.test(m.subject) && /dir="ltr"/.test(m.html) && /Nile Goods/.test(m.html) && /EGP|E£/.test(m.text) && /1042/.test(m.subject + m.text), m && m.subject);
  reset(); freshAdmin();
  const ar = await send({ language: "ar" });
  const a = globalThis.__NT.mail[0];
  ok("Arabic: subject starts with «[تجربة]», right-to-left, Arabic money and date", ar.ok && /^\[تجربة\] /.test(a.subject) && /dir="rtl"/.test(a.html) && /lang="ar"/.test(a.html) && /ج\.م/.test(a.text) && /ديسمبر/.test(a.text), a && a.subject);
  const P = J(path.join(ROOT, "src/lib/order-notifications-server.ts"));
  const pv = await P.previewMessage("order_confirmation", "ar");
  ok("…the same text and email as the preview (same sample order, same renderer); only the subject is prefixed", a && a.html === pv.html && a.text === pv.text && a.subject === `[تجربة] ${pv.subject}`);
  ok("the store's phone and email from Settings fill their placeholders", (await A.sendTestNotification("order_confirmation", "en", "me@test.example", { subject: "S", message: "Call {{ store_phone }} or write {{ store_email }}" }, null)).ok && /0100 000 0000/.test(globalThis.__NT.mail.at(-1).text) && /hello@nile\.example/.test(globalThis.__NT.mail.at(-1).text));
}

// =============================================================================
console.log("\n4. The text being edited is what is sent\n");
{
  reset(); freshAdmin();
  const r = await send({ draft: { subject: "Unsaved {{ order_number }}", message: "Draft body for {{ customer_name }}" } });
  const m = globalThis.__NT.mail[0];
  ok("an unsaved subject and message are sent (placeholders filled)", r.ok && m.subject === "[Test] Unsaved #1042" && /Draft body for Nour/.test(m.text), m && `${m.subject} | ${m.text}`);
  reset(); freshAdmin();
  const bad = await send({ draft: { subject: "Hi {{ ordr_number }}", message: "x" } });
  ok("an unknown {{ placeholder }} in the draft is refused, nothing sent", !bad.ok && bad.error === "unknown_placeholder:ordr_number" && !globalThis.__NT.mail.length);
  const empty = await send({ draft: { subject: " ", message: "" } });
  ok("an empty draft is refused", !empty.ok && empty.error === "empty");
}

// =============================================================================
console.log("\n5. An order number: that order's real data, read only\n");
{
  reset(); freshAdmin();
  const r = await send({ order: "#1002", draft: { subject: "Order {{ order_number }}", message: "{{ customer_name }} | {{ order_total }} | {{ tracking_number }}" } });
  const m = globalThis.__NT.mail[0];
  ok("the order's own name, number, total and latest tracking number", r.ok && r.data.source === "order" && m.subject === "[Test] Order #1002" && /Sam Real/.test(m.text) && /300/.test(m.text) && /TRK-NEW/.test(m.text) && !/Nour/.test(m.text), m && m.text);
  reset(); freshAdmin();
  const inv = await send({ event: "invoice", order: "1002" });
  ok("the invoice with an order: its table of items, as the real invoice", inv.ok && /Silk Scarf/.test(globalThis.__NT.mail[0].html));
  reset(); freshAdmin();
  const none = await send({ order: "9999" });
  ok("an unknown order number: a clear error, nothing sent", !none.ok && none.error === "order_not_found" && !globalThis.__NT.mail.length);
  ok("…and with no order number: the sample order", (await send({})).ok);
}

// =============================================================================
console.log("\n6. Nothing written; works with automatic sending off\n");
{
  reset(); freshAdmin();
  globalThis.__NT.settings.notifications = { auto_send: false, order_confirmation: false };
  const r1 = await send({});
  const r2 = await send({ order: "1002", event: "shipping_confirmation" });
  const r3 = await send({ order: "1002", event: "invoice", language: "ar" });
  ok("sent with automatic sending and the event's switch both off", r1.ok && r2.ok && r3.ok && globalThis.__NT.mail.length === 3);
  eq("no write at all to the database (no setting, no order, no order event, no customer)", globalThis.__NT.writes, []);
  ok("the settings are as they were", JSON.stringify(globalThis.__NT.settings.notifications) === JSON.stringify({ auto_send: false, order_confirmation: false }));
  const src = read("src/lib/order-notifications-server.ts");
  const fn = src.slice(src.indexOf("export async function buildTestMessage"), src.indexOf("}", src.indexOf("return { ok: true, ...m, subject: testSubject")) + 1);
  ok("buildTestMessage only reads (no insert / update / upsert / delete, no order_events)", fn.length > 200 && !/\.(insert|update|upsert|delete)\(|order_events|writeSettingKey/.test(fn));
}

// =============================================================================
console.log("\n7. Clear errors, no secret shown\n");
{
  reset(); freshAdmin();
  globalThis.__NT.smtpMissing = ["user", "pass"];
  let r = await send({});
  ok("no mailbox at all: smtp_not_configured:user,pass, nothing sent", !r.ok && r.error === "smtp_not_configured:user,pass" && !globalThis.__NT.mail.length);
  globalThis.__NT.smtpMissing = ["pass"];
  r = await send({});
  ok("only the password missing: smtp_not_configured:pass", !r.ok && r.error === "smtp_not_configured:pass");
  globalThis.__NT.smtpMissing = [];
  globalThis.__NT.sendResult = { ok: false, code: "EAUTH", error: "Invalid login: 535 Authentication unsuccessful" };
  r = await send({});
  eq("a refused login: smtp_auth", r.error, "smtp_auth");
  globalThis.__NT.sendResult = { ok: false, code: "ETIMEDOUT", error: "Connection timeout" };
  r = await send({});
  eq("an unreachable server: smtp_connection", r.error, "smtp_connection");
  globalThis.__NT.sendResult = { ok: false, code: "EMESSAGE", error: "552 Message size exceeds" };
  r = await send({});
  eq("anything else: the server's own words", r.error, "smtp_error:552 Message size exceeds");

  // The real mailer: what is missing (names only), and a provider error without the login in it.
  const saved = { ...process.env };
  delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
  process.env.SMTP_HOST = "127.0.0.1"; process.env.SMTP_PORT = "1";
  T.store_settings = [{ id: "default", data: { smtp: { user: "shop@mail.example", pass: "" } } }];
  eq("mailer.smtpMissing(): names what is missing, never a value", await MAILER.smtpMissing(), ["pass"]);
  T.store_settings = [{ id: "default", data: { smtp: {} } }];
  eq("…nothing set anywhere", await MAILER.smtpMissing(), ["user", "pass"]);
  process.env.SMTP_USER = "env-user@mail.example"; process.env.SMTP_PASS = "S3cr3t-Pa55";
  eq("…the server's SMTP_USER / SMTP_PASS count", await MAILER.smtpMissing(), []);
  globalThis.__NT.transport = { fail: { code: "EAUTH", message: "Invalid login for env-user@mail.example with S3cr3t-Pa55: 535 denied" } };
  const res = await MAILER.sendMail({ to: "me@test.example", subject: "s", html: "h" });
  ok("mailer.sendMail(): the error code is returned, the user name and password are blanked out", !res.ok && res.code === "EAUTH" && !/S3cr3t-Pa55|env-user@mail\.example/.test(res.error) && /\*\*\*/.test(res.error), JSON.stringify(res));
  globalThis.__NT.transport = null;
  const sent = await MAILER.sendMail({ to: "me@test.example", subject: "s", html: "h" });
  ok("…and a successful send goes through the same SMTP transport (the stand-in; host 127.0.0.1)", sent.ok && globalThis.__NT.mail.at(-1)?.via === "nodemailer" && globalThis.__NT.mail.at(-1)?.opts.auth.user === "env-user@mail.example" && globalThis.__NT.mail.at(-1)?.opts.host === "127.0.0.1");
  process.env = saved;
  delete T.store_settings;
  const page = read("src/app/(admin)/settings/notifications/page.tsx");
  ok("the screen explains each error in Arabic and English, and never shows a password", ["smtp_not_configured", "smtp_auth", "smtp_connection", "smtp_recipient:", "smtp_error:", "bad_address", "rate_limited", "order_not_found"].every((k) => page.includes(`"${k}"`)) && /SMTP_USER/.test(page) && !/\.pass\b|SMTP_PASS=|password:/.test(page));
}

// =============================================================================
console.log("\n8. Rate limit and audit\n");
{
  reset(); freshAdmin();
  const results = [];
  for (let i = 0; i < 11; i++) results.push(await send({}));
  ok("10 an hour per admin: the 11th is refused with rate_limited and not sent", results.slice(0, 10).every((r) => r.ok) && !results[10].ok && results[10].error === "rate_limited" && globalThis.__NT.mail.length === 10);
  freshAdmin();
  ok("…another admin has their own hour", (await send({})).ok);
  reset(); freshAdmin();
  await send({ language: "ar", to: "audit@test.example" });
  const row = globalThis.__NT.audit[0];
  ok("one audit row per attempt: template, language, address and result", row && row.action === "settings.notification_test_send" && row.subject === "order_confirmation:ar" && row.meta.event === "order_confirmation" && row.meta.language === "ar" && row.meta.to === "audit@test.example" && row.meta.result === "sent", JSON.stringify(row));
  ok("…without the message body", row && !JSON.stringify(row).includes("dir=\"rtl\"") && !("html" in row.meta) && !("text" in row.meta) && !("message" in row.meta) && !row.before && !row.after);
  reset(); freshAdmin();
  globalThis.__NT.sendResult = { ok: false, code: "EAUTH", error: "x" };
  await send({});
  ok("a failure is audited with its result too", globalThis.__NT.audit[0]?.meta.result === "smtp_auth");
}

// =============================================================================
console.log("\n9. The screen; the invoice uses the same mailer\n");
{
  const page = read("src/app/(admin)/settings/notifications/page.tsx");
  ok("an email field, an optional order number field and «إرسال رسالة تجربة» / \"Send test email\" next to Preview", /data-testid="notification-test-to"/.test(page) && /data-testid="notification-test-order"/.test(page) && /"إرسال رسالة تجربة" : "Send test email"/.test(page) && page.indexOf("notification-preview-btn") < page.indexOf("notification-test-btn"));
  ok("it sends the draft shown (saved or not) in the language shown", /sendTestNotification\(event, language, testTo, draft, testOrder\.trim\(\) \|\| null\)/.test(page));
  const start = page.indexOf("// Send test email");
  const added = page.slice(start, page.indexOf("return e;\n}", start)) + page.slice(page.indexOf("const sendTest = () =>"), page.indexOf("const originBadge")) + page.slice(page.indexOf('data-testid="notification-test"'), page.indexOf("{preview && ("));
  const arabic = [...added.matchAll(/"([^"]*[؀-ۿ][^"]*)"/g), ...added.matchAll(/`([^`]*[؀-ۿ][^`]*)`/g)].map((m) => m[1]);
  const gendered = arabic.filter((s) => RULES.arabicGenderedSentence(s) || RULES.arabicGenderedCommand(s) || /(^|[\s«(])(أضيفي|أضف|اكتبي|اكتب|راجعي|راجع|حاولي|حاول|تأكدي|تأكد|اضغطي|اضغط)(?=$|[\s،.:»)])/.test(s));
  ok(`the new Arabic text (${arabic.length} strings) is gender-neutral`, arabic.length >= 10 && !gendered.length, JSON.stringify(gendered));
  const inv = read("src/lib/order-invoice.ts");
  ok("the order's «Send invoice» email goes through the same mailer (lib/mailer sendMail) as notifications and the test", /import \{ sendMail \} from "@\/lib\/mailer"/.test(inv) && /await sendMail\(/.test(inv) && /import \{ sendMail \} from "@\/lib\/mailer"/.test(read("src/lib/order-notifications-server.ts")) && /sendMail, smtpMissing \} from "@\/lib\/mailer"/.test(read("src/app/(admin)/settings/notifications/actions.ts")));
  ok("package.json runs this check as check:notification-test", /"check:notification-test": "node scripts\/check-notification-test\.mjs"/.test(read("package.json")));
}

fs.rmSync(SD, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
