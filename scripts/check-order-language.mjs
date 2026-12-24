// Translate & Adapt, phase 2: the order's language, and every customer
// message about an order in it.
//
// Real modules, no network, no mail: order-language, order-notifications,
// order-notifications-server, catalog-i18n(-server) through jiti, over an
// in-memory database (filters applied) and a mailbox that only records.
//
//   1. the order's language is saved (order and customer), and an old
//      database without 0101 still takes the order
//   2. each message picks the order's language, falling back to the default
//   3. an old order without a language: the default language
//   4. the Arabic text is gender-neutral, with the same {{ placeholders }}
//   5. money, dates and direction per language
//   6. sending: off unless switched on; logged on the order
//   7. every trigger, the templates screen, the hub, the dashboard and the
//      order / account pages
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-order-language-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + String(extra).slice(0, 500) : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- an in-memory database: eq / in / is filters applied, writes recorded ----------------
globalThis.__OL = { tables: {}, writes: [], errors: {}, settings: {}, mail: [] };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
const at = (row, col) => col.split(".").reduce((v, k) => (v == null ? v : Array.isArray(v) ? v[0]?.[k] : v[k]), row);
function query(name) {
  const f = [];
  let op = "select", payload = null;
  const rows = () => (globalThis.__OL.tables[name] ?? []).filter((r) => f.every((fn) => fn(r)));
  const done = () => {
    if (op !== "select") {
      globalThis.__OL.writes.push({ table: name, op, payload, filters: f.map((x) => x.desc) });
      const err = globalThis.__OL.errors[name];
      return { data: null, error: err ?? null };
    }
    return { data: JSON.parse(JSON.stringify(rows())), error: null };
  };
  const b = {
    select() { return b; }, order() { return b; }, range() { return b; }, limit() { return b; },
    eq(c, v) { const fn = (r) => at(r, c) === v; fn.desc = c + "=" + v; f.push(fn); return b; },
    in(c, vs) { const fn = (r) => vs.includes(at(r, c)); fn.desc = c + " in " + vs; f.push(fn); return b; },
    is(c, v) { const fn = (r) => (at(r, c) ?? null) === v; fn.desc = c + " is " + v; f.push(fn); return b; },
    update(p) { op = "update"; payload = p; return b; },
    insert(p) { op = "insert"; payload = p; return b; },
    upsert(p) { op = "upsert"; payload = p; return b; },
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
exports.getSettingsSection = async (k) => globalThis.__OL.settings[k] ?? {};
exports.forgetSettings = () => {};
`);
const mailStub = w("mail.js", `exports.sendMail = async (m) => { globalThis.__OL.mail.push(m); return { ok: true }; };`);
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: {
    "@/lib/supabase/server": sbStub,
    "@/lib/settings-server": settingsStub,
    "@/lib/mailer": mailStub,
    "@/": path.join(ROOT, "src") + "/",
    "server-only": serverOnly,
  },
  interopDefault: true,
  cache: false,
  requireCache: true,
});
process.env.NEXT_PUBLIC_SITE_URL = "https://store.example";
const ON = jiti(path.join(ROOT, "src/lib/order-notifications.ts"));
const OS = jiti(path.join(ROOT, "src/lib/order-notifications-server.ts"));
const OL = jiti(path.join(ROOT, "src/lib/order-language.ts"));
const CS = jiti(path.join(ROOT, "src/lib/catalog-i18n-server.ts"));
const I = jiti(path.join(ROOT, "src/lib/theme-i18n.ts"));
const RULES = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));
const sb = require(sbStub).getServerSupabase();

const T = globalThis.__OL.tables;
const LANGS = [
  { code: "en", is_default: true, published: true, position: 0 },
  { code: "ar", is_default: false, published: true, position: 1 },
  { code: "fr", is_default: false, published: true, position: 2 },
];
T.store_locales = LANGS;
T.store_customers = [{ phone: "+201000000001", email: "nour@example.com" }, { phone: "+201000000002", email: "sam@example.com" }, { phone: "+201000000003", email: "old@example.com" }];
T.store_orders = [
  { id: "o1", order_number: "1001", phone: "+201000000001", customer_name: "نور", total: 1250, amount_paid: 0, created_at: "2026-12-17T10:00:00Z", language: "ar" },
  { id: "o2", order_number: "1002", phone: "+201000000002", customer_name: "Sam", total: 300, amount_paid: 300, created_at: "2026-03-05T10:00:00Z", language: "en" },
  { id: "o3", order_number: "1003", phone: "+201000000003", customer_name: "Old", total: 99, amount_paid: 0, created_at: "2025-01-01T10:00:00Z" },
  { id: "o4", order_number: "1004", phone: "+201000000002", customer_name: "Lou", total: 50, amount_paid: 0, created_at: "2026-06-01T10:00:00Z", language: "fr" },
];
T.content_translations = [];
globalThis.__OL.settings.general = { store_name: "Nile Goods", store_phone: "0100", currency: "EGP" };
const reset = () => { globalThis.__OL.writes = []; globalThis.__OL.mail = []; globalThis.__OL.errors = {}; };
const arText = (s) => /[؀-ۿ]/.test(s);

// =============================================================================
console.log("\n1. The order's language is saved\n");
{
  eq("a published language as given; a regional code to its base; anything else the default", [await OL.orderLanguage("ar"), await OL.orderLanguage("AR"), await OL.orderLanguage("ar-EG"), await OL.orderLanguage("de"), await OL.orderLanguage(""), await OL.orderLanguage(null)], ["ar", "ar", "ar", "en", "en", "en"]);
  reset();
  await OL.stampOrderLanguage(sb, "1005", "+201000000009", "ar");
  const w1 = globalThis.__OL.writes;
  ok("the order gets store_orders.language", w1.some((x) => x.table === "store_orders" && x.op === "update" && x.payload.language === "ar" && x.filters.includes("order_number=1005")));
  ok("the customer gets store_customers.preferred_language (updated on each order)", w1.some((x) => x.table === "store_customers" && x.op === "update" && x.payload.preferred_language === "ar" && x.filters.includes("phone=+201000000009")));
  reset();
  globalThis.__OL.errors.store_orders = { code: "PGRST204", message: "Could not find the 'language' column of 'store_orders' in the schema cache" };
  let threw = false;
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try { await OL.stampOrderLanguage(sb, "1006", "+201000000009", "ar"); } catch { threw = true; }
  console.error = orig;
  ok("before 0101 (no column): nothing thrown, nothing logged as an error, the customer not touched", !threw && !logged.length && !globalThis.__OL.writes.some((x) => x.table === "store_customers"), JSON.stringify(logged));
  const orders = read("src/lib/orders.ts");
  ok("placing an order stamps it, after the order exists, and a failure never fails the order", /await stampOrderLanguage\(supabase, orderNumber, ph, await orderLanguage\(payload\.language\)\)\.catch\(\(\) => \{\}\)/.test(orders));
  ok("the checkout passes the shopper's language (the cookie the /shop/<code>/checkout step set)", /language: await shopperLanguage\(\)/.test(read("src/app/store/actions.ts")));
  ok("the app's order API passes its language (body.language, else the request's)", /language: str\(body\.language, 16\) \|\| requestLang\(request\)/.test(read("src/app/api/storefront/orders/route.ts")));
  const mig = read("supabase/migrations/0101_order_language.sql");
  ok("0101: own numbered file, applied before merging, additive (two nullable columns, an index)", /APPLY ON THE SERVER BEFORE MERGING/.test(mig) && /add column if not exists language text/.test(mig) && /add column if not exists preferred_language text/.test(mig) && /create index if not exists store_orders_language/.test(mig) && !/not null/i.test(mig.replace(/--.*$/gm, "").replace(/is not null|not exists/gi, "")));
}

// =============================================================================
console.log("\n2. Each message in the order's language, falling back to the default\n");
{
  const stored = (map) => (l) => map[l] ?? null;
  const own = { subject: "Store's own {{ order_number }}", message: "Own text" };
  eq("the language's own stored text first", ON.pickTemplate("delivered", "ar", "en", stored({ ar: own })).template, own);
  eq("no stored text: the built-in text of that language", ON.pickTemplate("delivered", "ar", "en", stored({})).template.subject, ON.builtInTemplate("delivered", "ar").subject);
  ok("a language with no text at all (French): the default language's", ON.pickTemplate("delivered", "fr", "en", stored({ en: own })).language === "en" && ON.pickTemplate("delivered", "fr", "en", stored({ en: own })).template === own);
  ok("the default language: the store's own text beats the built-in", ON.pickTemplate("delivered", "en", "en", stored({ en: own })).template === own);
  ok("no language (an old order): the default language", ON.pickTemplate("delivered", null, "en", stored({})).language === "en");
  ok("a store whose default is Arabic: an old order gets Arabic", arText(ON.pickTemplate("delivered", null, "ar", stored({})).template.subject));

  for (const ev of ON.ORDER_EVENTS) {
    reset();
    const ar = await OS.buildOrderMessage(ev, "1001", { tracking_number: "EG1", refund_amount: 100, return_reference: "R-1", cancel_reason: "سبب" });
    const en = await OS.buildOrderMessage(ev, "1002", { tracking_number: "EG1", refund_amount: 100, return_reference: "R-1", cancel_reason: "reason" });
    ok(`${ev}: an Arabic order gets Arabic, an English order English`, ar.ok && en.ok && ar.message.language === "ar" && arText(ar.message.subject) && en.message.language === "en" && !arText(en.message.subject), JSON.stringify([ar.ok && ar.message.subject, en.ok && en.message.subject]));
  }
  T.content_translations = [
    { source_id: "s1", locale: "ar", value: "طلبكم {{ order_number }} وصل", source_hash: "h", ai_hash: null, status: "reviewed", updated_by: "admin", translation_sources: { resource_type: "notification", resource_id: "delivered", field: "subject", removed_at: null } },
    { source_id: "s2", locale: "ar", value: "تم تسليم الطلب {{ order_number }}.", source_hash: "h", ai_hash: null, status: "reviewed", updated_by: "admin", translation_sources: { resource_type: "notification", resource_id: "delivered", field: "message", removed_at: null } },
  ];
  const hub = await OS.buildOrderMessage("delivered", "1001");
  ok("the store's Arabic text from the hub (Translate & Adapt → Notifications) is used", hub.ok && /^طلبكم #1001 وصل$/.test(hub.message.subject), hub.ok && hub.message.subject);
  T.content_translations = [];
  globalThis.__OL.settings.notification_templates = { delivered: { subject: "Delivered: {{ order_number }}", message: "Your parcel arrived." } };
  const st = await OS.buildOrderMessage("delivered", "1002");
  ok("the store's default-language text from Settings → Notifications is used", st.ok && st.message.subject === "Delivered: #1002", st.ok && st.message.subject);
  const fr = await OS.buildOrderMessage("delivered", "1004");
  ok("a French order with no French text: the default language's (the store's own)", fr.ok && fr.message.language === "en" && fr.message.subject === "Delivered: #1004", fr.ok && JSON.stringify([fr.message.language, fr.message.subject]));
  delete globalThis.__OL.settings.notification_templates;
}

// =============================================================================
console.log("\n3. An old order without a language: the default language\n");
{
  const m = await OS.buildOrderMessage("order_confirmation", "1003");
  ok("order 1003 (before 0101): English, the default", m.ok && m.message.language === "en" && /confirmed/.test(m.message.subject), m.ok && m.message.subject);
  const inv = await OS.buildOrderMessage("invoice", "1003", {}, () => "<table></table>");
  ok("…the invoice too", inv.ok && inv.message.language === "en" && !arText(inv.message.subject));
}

// =============================================================================
console.log("\n4. The Arabic text: gender-neutral, same placeholders\n");
{
  const bad = [];
  for (const ev of ON.ORDER_EVENTS) {
    const t = ON.builtInTemplate(ev, "ar");
    for (const s of [t.subject, ...t.message.split(/\n+/), ON.EVENT_LABEL[ev].ar]) if (RULES.arabicGenderedSentence(s) || RULES.arabicGenderedCommand(s)) bad.push(s);
  }
  ok("every built-in Arabic subject, line and label passes the gender check", !bad.length, JSON.stringify(bad));
  ok("…and is never a command to the reader (no imperative of either gender)", ON.ORDER_EVENTS.every((ev) => !/(^|[\s،.:])(اطلبي|اطلب|تابعي|تابع|اتصلي|اتصل|احتفظي|احتفظ|راسلي|راسل|يرجى)(?=$|[\s،.:])/m.test(ON.builtInTemplate(ev, "ar").message)));
  const mismatch = ON.ORDER_EVENTS.filter((ev) => ["subject", "message"].some((f) => I.placeholdersOf(ON.builtInTemplate(ev, "ar")[f]).join() !== I.placeholdersOf(ON.builtInTemplate(ev, "en")[f]).join()));
  eq("Arabic and English use the same {{ placeholders }} (so the hub accepts the Arabic as a translation)", mismatch, []);
  const settingsPage = read("src/app/(admin)/settings/notifications/page.tsx");
  const settingsArabic = [...settingsPage.matchAll(/"([^"]*[؀-ۿ][^"]*)"/g), ...settingsPage.matchAll(/`([^`]*[؀-ۿ][^`]*)`/g)].map((m) => m[1]);
  const lib = read("src/lib/settings.ts");
  const toggles = ["auto_send", "refund_issued", "return_update", "exchange_update"].map((k) => (lib.match(new RegExp(`key: "${k}", label: \\{ ar: "([^"]+)"`)) || [])[1]);
  const all = [...settingsArabic, ...toggles.filter(Boolean)];
  const gendered = all.filter((s) => RULES.arabicGenderedSentence(s) || RULES.arabicGenderedCommand(s));
  ok(`Settings → Notifications' Arabic (${all.length} strings, toggles included) is gender-neutral`, all.length > 15 && toggles.every(Boolean) && !gendered.length, JSON.stringify(gendered));
  ok("«تواصل معنا» is not added to the gender-check list", ![...RULES.ARABIC_MASCULINE_IMPERATIVES, ...RULES.ARABIC_FEMININE_IMPERATIVES].includes("تواصل") && !RULES.arabicGenderedSentence("تواصل معنا"));
}

// =============================================================================
console.log("\n5. Money, dates and direction per language\n");
{
  ok("money in Arabic: ج.م (EGP)", /ج\.م/.test(ON.moneyIn("ar", 1250, "EGP")), ON.moneyIn("ar", 1250, "EGP"));
  ok("money in English: EGP", /EGP|E£/.test(ON.moneyIn("en", 1250, "EGP")), ON.moneyIn("en", 1250, "EGP"));
  ok("money follows the store's currency setting", /\$|USD/.test(ON.moneyIn("en", 10, "USD")), ON.moneyIn("en", 10, "USD"));
  ok("dates in Arabic: Arabic month names, with the same digits as the prices", /ديسمبر/.test(ON.dateIn("ar", "2026-12-17T10:00:00Z")) && /17/.test(ON.dateIn("ar", "2026-12-17T10:00:00Z")) && /1,250|1250/.test(ON.moneyIn("ar", 1250, "EGP")), ON.dateIn("ar", "2026-12-17T10:00:00Z"));
  ok("dates in English: English month names", /December/.test(ON.dateIn("en", "2026-12-17T10:00:00Z")));
  const m = await OS.buildOrderMessage("order_confirmation", "1001");
  ok("an Arabic order's email: dir=rtl, lang=ar, Arabic money and date in the text", m.ok && /dir="rtl"/.test(m.message.html) && /lang="ar"/.test(m.message.html) && /ج\.م/.test(m.message.text) && /ديسمبر/.test(m.message.text), m.ok && m.message.text);
  const e = await OS.buildOrderMessage("order_confirmation", "1002");
  ok("an English order's email: dir=ltr", e.ok && /dir="ltr"/.test(e.message.html) && !/dir="rtl"/.test(e.message.html));
  const inv = await OS.buildOrderMessage("invoice", "1001", {}, (o, l, s) => ON.invoiceBlockHtml(o, [], l, s.currency));
  ok("the invoice's table is in the order's language too", inv.ok && /الإجمالي|المجموع/.test(inv.message.html), inv.ok && inv.message.html.slice(-600));
  ok("no store name written into the code: the store's own name", m.ok && /Nile Goods/.test(m.message.text) && !/Beauty ?Bar/i.test(read("src/lib/order-notifications.ts") + read("src/lib/order-notifications-server.ts") + read("src/lib/order-invoice.ts")));
  ok("a line whose value is empty (no tracking number) is left out", !/Tracking number:\s*$/m.test(ON.fillTemplate(ON.builtInTemplate("shipping_confirmation", "en").message, { tracking_number: "" })) && !/Tracking number/.test(ON.fillTemplate(ON.builtInTemplate("shipping_confirmation", "en").message, {})));
}

// =============================================================================
console.log("\n6. Sending: off unless switched on; logged on the order\n");
{
  globalThis.__OL.settings.notifications = {};
  reset();
  let r = await OS.notifyOrder("order_confirmation", "1001");
  ok("nothing is sent while 'send automatically' is off (the default after merging)", !r.sent && r.reason === "off" && !globalThis.__OL.mail.length);
  globalThis.__OL.settings.notifications = { auto_send: true, order_confirmation: false };
  r = await OS.notifyOrder("order_confirmation", "1001");
  ok("…nor when the event's own switch is off", !r.sent && !globalThis.__OL.mail.length);
  globalThis.__OL.settings.notifications = { auto_send: true, order_confirmation: true, delivered: true };
  r = await OS.notifyOrder("order_confirmation", "1001");
  const sent = globalThis.__OL.mail[0];
  ok("both on: sent to the customer's email, in Arabic", r.sent && sent?.to === "nour@example.com" && arText(sent.subject), JSON.stringify(sent?.subject));
  ok("…and logged on the order's timeline with its language", globalThis.__OL.writes.some((x) => x.table === "order_events" && x.payload.type === "notification_sent" && x.payload.meta.language === "ar"));
  reset();
  r = await OS.notifyOrder("delivered", "1003");
  ok("an old order (no language): sent in the default language", r.sent && !arText(globalThis.__OL.mail[0]?.subject ?? "ع"), JSON.stringify(globalThis.__OL.mail[0]?.subject));
  reset();
  r = await OS.notifyOrder("delivered", "9999");
  ok("an unknown order: not sent, never thrown", !r.sent && r.reason === "order_not_found");
  eq("which switch sends which message", Object.fromEntries(ON.ORDER_EVENTS.map((e) => [e, ON.EVENT_TOGGLE[e]])), {
    order_confirmation: "order_confirmation", shipping_confirmation: "shipping_confirmation", out_for_delivery: "out_for_delivery", delivered: "delivered",
    order_cancelled: "order_cancelled", refund_issued: "refund_issued", return_opened: "return_update", return_completed: "return_update",
    exchange_opened: "exchange_update", exchange_completed: "exchange_update", invoice: null,
  });
  const settings = read("src/lib/settings.ts");
  ok("Settings → Notifications has the master switch and a switch for each event", ["auto_send", "order_confirmation", "order_cancelled", "shipping_confirmation", "out_for_delivery", "delivered", "refund_issued", "return_update", "exchange_update"].every((k) => new RegExp(`key: "${k}"`).test(settings)));
}

// =============================================================================
console.log("\n7. Triggers, the templates screen, the hub, the dashboard, the order pages\n");
{
  const orders = read("src/app/(admin)/orders/actions.ts");
  const couriers = read("src/app/(admin)/couriers/actions.ts");
  const placed = read("src/lib/orders.ts");
  const triggers = {
    order_confirmation: /notifyOrderLater\("order_confirmation", orderNumber\)/.test(placed),
    shipping_confirmation: /notifyOrderLater\("shipping_confirmation"/.test(orders),
    out_for_delivery: /notifyOrderLater\("out_for_delivery"/.test(couriers),
    delivered: /notifyOrderLater\("delivered"/.test(orders) && /notifyOrderLater\("delivered"/.test(couriers),
    order_cancelled: /notifyOrderLater\("order_cancelled"/.test(orders),
    refund_issued: /notifyOrderLater\("refund_issued"/.test(orders),
    return_and_exchange_opened: /"exchange_opened" : "return_opened"/.test(orders),
    return_and_exchange_completed: /"exchange_completed" : "return_completed"/.test(orders),
    invoice: /buildOrderMessage\(\s*"invoice"/.test(read("src/lib/order-invoice.ts")),
  };
  ok("every event has its trigger (placing, shipping, courier, delivery, cancel, refund, return, exchange, invoice)", Object.values(triggers).every(Boolean), JSON.stringify(triggers));
  ok("the triggers never wait for the mailbox (fire and forget)", !/await notifyOrder\(/.test(orders + couriers + placed));
  const acts = read("src/app/(admin)/settings/notifications/actions.ts");
  ok("templates screen: every action is admin-only and audited", (acts.match(/export async function/g) ?? []).length === (acts.match(/await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/g) ?? []).length && /writeAudit\(/.test(acts));
  ok("…the default language saves in store_settings, the others as hub translations (one copy of each text)", /writeSettingKey\(sb, TEMPLATES_KEY/.test(acts) && /saveEntryTranslations\(supabaseRepo\(\), RES_TYPE\.notifications/.test(acts));
  ok("…an unknown {{ placeholder }} is refused before it reaches a customer", /unknown_placeholder/.test(acts));
  ok("…the preview renders the real email in a sandboxed frame", /previewMessage\(/.test(acts) && /sandbox=""/.test(read("src/app/(admin)/settings/notifications/page.tsx")));
  const entries = await CS.loadEntries("notifications");
  eq("the hub lists one Notifications item per message", entries.map((e) => e.id), [...ON.ORDER_EVENTS]);
  ok("…its original is the default language's text (built-in until the store writes its own)", entries.find((e) => e.id === "delivered").fields.subject === ON.builtInTemplate("delivered", "en").subject);
  globalThis.__OL.settings.notification_templates = { delivered: { subject: "Delivered #{{ order_number }}", message: "Arrived." } };
  ok("…and the store's own once saved (its translations then show as outdated)", (await CS.loadEntries("notifications")).find((e) => e.id === "delivered").fields.subject === "Delivered #{{ order_number }}");
  delete globalThis.__OL.settings.notification_templates;
  ok("…the built-in Arabic goes in as a reviewed translation, so auto-translate never replaces it", /seedBuiltInNotifications/.test(read("src/lib/catalog-i18n-server.ts")) && /"system:built-in"/.test(read("src/lib/catalog-i18n-server.ts")));
  ok("…not swept by the five-minute auto-translate (products and collections only)", /for \(const kind of \["products", "collections"\] as const\)/.test(read("src/lib/catalog-i18n-server.ts")));
  const detail = read("src/app/(admin)/orders/order-detail-page.tsx");
  const list = read("src/app/(admin)/orders/orders-list.tsx");
  ok("dashboard: a language badge on the order page", /data-testid="order-language"/.test(detail) && /language: sn\(order\.language\)/.test(orders));
  ok("dashboard: a language filter in the orders list (with 'no language saved' for old orders)", /languagesOnPage/.test(list) && /value="none"/.test(list) && /language: r\.language \? String\(r\.language\) : null/.test(orders));
  ok("the order status page opens in the order's language", /setLang\(own\)/.test(read("src/app/store/order/[number]/order-client.tsx")));
  const account = read("src/app/store/account/account-app.tsx");
  ok("the account opens in the preferred language when the browser has none; an order inside it in its own language", /account\.preferredLanguage/.test(account) && /sf_locale=/.test(account) && /data-order-language/.test(account) && /preferredLanguage/.test(read("src/lib/account-service.ts")));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
