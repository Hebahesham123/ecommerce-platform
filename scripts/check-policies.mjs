// Store policies and the checkout's language (Shopify's Settings > Policies,
// Translate & Adapt's shop_policy, /shop/policies/<handle>, shop.policies,
// and a checkout that follows the storefront language).
//
// Real modules, no network: shop-policies, shop-policies-server, theme-i18n
// and liquid-render through jiti; the database is an in-memory store_settings
// table and an in-memory I18nRepo; the AI is a fake. The checkout is rendered
// for real (react-dom/server) from checkout-client.tsx, transpiled by
// TypeScript, with its server actions, cart and router stubbed.
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

// One drive-letter spelling: jiti writes "C:", and two spellings load React twice on Windows.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-policies-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- stubs: server-only, the database, the languages ----------------------------------
const serverOnly = w("server-only.js", "module.exports = {};\n");
globalThis.__POL = { rows: [], repo: null, languages: [{ code: "en", is_default: true, published: true, position: 0 }, { code: "ar", is_default: false, published: true, position: 1 }] };
const sbStub = w("sb.js", `
function table(name) {
  const all = () => globalThis.__POL.rows.filter((r) => r.__t === name);
  let op = "select", payload = null, filters = [], wantSelect = false;
  const match = (r) => filters.every(([k, v]) => (v === null ? r[k] == null : r[k] === v));
  const pick = (r) => { const { __t, ...rest } = r; return JSON.parse(JSON.stringify(rest)); };
  const run = () => {
    if (op === "insert") {
      if (all().some((r) => r.id === payload.id)) return { data: null, error: { code: "23505", message: "duplicate" } };
      globalThis.__POL.rows.push({ __t: name, updated_at: "t" + Date.now() + Math.random(), ...JSON.parse(JSON.stringify(payload)) });
      return { data: null, error: null };
    }
    if (op === "update") {
      const hit = all().filter(match);
      for (const r of hit) Object.assign(r, JSON.parse(JSON.stringify(payload)), { updated_at: "t" + Date.now() + Math.random() });
      return { data: wantSelect ? hit.map((r) => ({ id: r.id })) : null, error: null };
    }
    return { data: all().filter(match).map(pick), error: null };
  };
  const b = {
    select() { if (op !== "select") wantSelect = true; return b; },
    insert(p) { op = "insert"; payload = p; return b; },
    update(p) { op = "update"; payload = p; return b; },
    eq(k, v) { filters.push([k, v]); return b; },
    is(k, v) { filters.push([k, v]); return b; },
    maybeSingle() { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }); },
    then(res, rej) { return Promise.resolve(run()).then(res, rej); },
  };
  return b;
}
module.exports = { getServerSupabase: () => ({ from: table }), isSupabaseConfigured: () => true };`);
const i18nSrvStub = w("i18n-srv.js", `
class MigrationMissing extends Error {}
module.exports = {
  MigrationMissing,
  supabaseRepo: () => globalThis.__POL.repo,
  readStoreLanguages: async () => ({ rows: globalThis.__POL.languages, fromTable: true }),
};`);
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: { "@/lib/supabase/server": sbStub, "@/lib/theme-i18n-server": i18nSrvStub, "@/": path.join(ROOT, "src") + "/", "server-only": serverOnly },
  interopDefault: true,
  cache: false,
});
const P = jiti(path.join(ROOT, "src/lib/shop-policies.ts"));
const PS = jiti(path.join(ROOT, "src/lib/shop-policies-server.ts"));
const I = jiti(path.join(ROOT, "src/lib/theme-i18n.ts"));
const L = jiti(path.join(ROOT, "src/lib/liquid-render.ts"));
const AR_RULES = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));

// ---- an in-memory I18nRepo (the 0096 tables) and a fake AI -----------------------------
function memRepo() {
  const sources = [], trs = new Map(), memory = new Map();
  let nextId = 1;
  return {
    sources, trs, memory,
    async listSources(t, id) { return sources.filter((s) => s.resource_type === t && s.resource_id === id).map((s) => ({ ...s })); },
    async upsertSources(rows) {
      for (const r of rows) {
        const old = sources.find((s) => s.resource_type === r.resource_type && s.resource_id === r.resource_id && s.field === r.field);
        if (old) Object.assign(old, r);
        else sources.push({ id: `s${nextId++}`, ...r });
      }
    },
    async markRemoved(ids, at) { for (const s of sources) if (ids.includes(s.id)) s.removed_at = at; },
    async listTranslations(t, id, locale) {
      const ids = new Set(sources.filter((s) => s.resource_type === t && s.resource_id === id).map((s) => s.id));
      return [...trs.values()].filter((x) => ids.has(x.source_id) && x.locale === locale).map((x) => ({ ...x }));
    },
    async saveTranslations(rows) { for (const r of rows) trs.set(`${r.source_id}|${r.locale}`, { ...r }); },
    async memoryGet(locale, hashes) { return hashes.map((h) => memory.get(`${locale}|${h}`)).filter(Boolean); },
    async memoryPut(rows) { for (const r of rows) { const k = `${r.locale}|${r.source_hash}`; if (r.origin === "human" || !memory.has(k)) memory.set(k, { ...r }); } },
    async glossary() { return []; },
  };
}
function fakeAi(answer) {
  const calls = [];
  const fn = async (req) => {
    calls.push(req);
    const texts = JSON.parse(req.prompt.match(/\[[\s\S]*\]$/)[0]);
    return JSON.stringify(texts.map(answer));
  };
  fn.calls = calls;
  return fn;
}
// Arabic-looking text with every tag kept and an email address left as written (what a good answer does).
const fakeArabic = (t) => t.replace(/>([^<]+)</g, (m, txt) => (/^\s*[^\s@]+@[^\s@]+\s*$/.test(txt) ? m : `>ترجمة ${txt.length}<`));
const setting = (key) => globalThis.__POL.rows.find((r) => r.__t === "store_settings" && r.id === "default")?.data?.[key];

console.log("\n1. Policies as stored: the five, legacy text, empty ones\n");
{
  eq("the five policies, Shopify's handles", P.POLICIES.map((d) => d.handle), ["refund-policy", "shipping-policy", "privacy-policy", "terms-of-service", "contact-information"]);
  eq("…and Shopify's Liquid properties", P.POLICIES.map((d) => d.liquid), ["refund_policy", "shipping_policy", "privacy_policy", "terms_of_service", ""]);
  const p = P.readPolicies({ refund: "Returns within 14 days.\n\nKeep the receipt.\nThanks", privacy: "<p>Already <strong>HTML</strong></p>", terms: 7, shipping_policy: "   " });
  eq("text typed in the old settings box becomes paragraphs", p.refund, "<p>Returns within 14 days.</p>\n<p>Keep the receipt.<br>Thanks</p>");
  eq("HTML is kept as written", p.privacy, "<p>Already <strong>HTML</strong></p>");
  eq("missing, odd and blank ones are empty", [p.terms, p.shipping_policy, p.contact], ["", "", ""]);
  ok("empty by default: nothing stored → every policy empty", Object.values(P.readPolicies(null)).every((v) => v === ""));
  ok("<p><br></p> and &nbsp; count as empty", P.isEmptyPolicy("<p><br></p>") && P.isEmptyPolicy("<p>&nbsp;</p>") && !P.isEmptyPolicy("<p>x</p>"));
  eq("filled ones only", P.filledPolicies(p).map((d) => d.key), ["refund", "privacy"]);
  ok("text with < and & is escaped", P.asPolicyHtml("A < B & C") === "<p>A &lt; B &amp; C</p>");
}

console.log("\n2. Templates: generic, with the store's own details from settings\n");
{
  globalThis.__POL.rows = [{ __t: "store_settings", id: "default", updated_at: "t0", data: {
    general: { store_name: "Nile Goods", legal_name: "Nile Goods LLC", store_email: "hello@nile.example", store_phone: "+20 2 1234 5678", store_whatsapp: "+20 100 000 0000", address1: "1 Tahrir St", city: "Cairo", country: "Egypt" },
  } }];
  const d = await PS.shopDetails();
  eq("shopDetails reads Settings > General (and the WhatsApp number)", [d.name, d.legalName, d.email, d.whatsapp, d.phone], ["Nile Goods", "Nile Goods LLC", "hello@nile.example", "+20 100 000 0000", "+20 2 1234 5678"]);
  for (const k of P.POLICY_KEYS) {
    const en = P.policyTemplate(k, d, "en");
    ok(`${k} (en): fills a draft`, en.length > 40 && !P.isEmptyPolicy(en));
    ok(`${k} (en): uses the store's name and email`, (en.includes("Nile Goods") || en.includes("Nile Goods LLC")) && (k === "contact" || en.includes("hello@nile.example")), en.slice(0, 200));
  }
  const contact = P.policyTemplate("contact", d, "en");
  ok("contact information: email, WhatsApp (wa.me link), phone and address", /mailto:hello@nile\.example/.test(contact) && /wa\.me\/201000000000/.test(contact) && contact.includes("+20 2 1234 5678") && contact.includes("1 Tahrir St"), contact);
  const ar = P.policyTemplate("refund", d, "ar");
  ok("the store's default language Arabic → an Arabic draft", /[؀-ۿ]/.test(ar) && ar.includes("Nile Goods"));
  const gendered = P.POLICY_KEYS.filter((k) => AR_RULES.arabicGenderedSentence(P.policyTemplate(k, d, "ar")));
  eq("Arabic templates: no sentence opens with a gendered command (the platform's rule)", gendered, []);
  ok("…the check itself catches one, masculine or feminine, anywhere in a paragraph", AR_RULES.arabicGenderedSentence("<p>شكرًا لكم. أرسل الطلب الآن.</p>") && AR_RULES.arabicGenderedSentence("<ul><li>أرسلي المنتج</li></ul>") && !AR_RULES.arabicGenderedSentence("<p>يُرجى إرسال الطلب.</p>"));
  const bare = P.policyTemplate("privacy", { name: "" }, "en");
  ok("no settings: brackets for the merchant, never invented details", bare.includes("[email address]") && !/@/.test(bare));
  const esc = P.policyTemplate("contact", { name: "A<b>&", email: "x\"@y" }, "en");
  ok("settings values are escaped into the HTML", esc.includes("A&lt;b&gt;&amp;") && !esc.includes("A<b>"));
  ok("no settings: the missing parts are highlighted placeholders", /<mark data-placeholder="">\[email address\]<\/mark>/.test(bare));
  const srcFiles = ["src/lib/shop-policies.ts", "src/app/(admin)/settings/policies/policy-details-form.tsx", "src/lib/shop-policies-server.ts", "src/app/(admin)/settings/policies/page.tsx", "src/app/(admin)/settings/policies/actions.ts", "src/app/store/checkout/checkout-client.tsx", "src/app/store/checkout/page.tsx"];
  const branded = srcFiles.filter((f) => /beauty\s*bar|بيوتي/i.test(read(f)));
  eq("no store's own name in the code (templates, settings, checkout)", branded, []);
}

console.log("\n2b. Policy details, shipping and payments in the templates\n");
{
  // Cleaning what the form sends.
  const r = P.readPolicyDetails({ returnWindowDays: "14", refundDays: -3, returnFeeOriginal: "50", returnFeeStoreCredit: 0, returnShippingPaidBy: "nobody", exchanges: "yes", finalSaleReturnable: "maybe", deliveryDaysMin: 5, deliveryDaysMax: "2", legalName: "  X LLC  ", governingLaw: 7 });
  eq("readPolicyDetails: numbers parsed, negatives dropped, min/max ordered, unknown choices empty", [r.returnWindowDays, r.refundDays, r.returnFeeOriginal, r.returnFeeStoreCredit, r.returnShippingPaidBy, r.exchanges, r.finalSaleReturnable, r.deliveryDaysMin, r.deliveryDaysMax, r.legalName, r.governingLaw], [14, null, 50, 0, "", "yes", "", 2, 5, "X LLC", ""]);
  eq("nothing saved: every detail empty", P.readPolicyDetails(null), P.EMPTY_POLICY_DETAILS);

  // Settings: general + shipping + payments; the details saved through the server module.
  globalThis.__POL.rows = [{ __t: "store_settings", id: "default", updated_at: "t0", data: {
    general: { store_name: "Nile Goods", legal_name: "Nile Goods LLC", store_email: "hello@nile.example", address1: "1 Tahrir St", city: "Cairo", country: "Egypt", currency: "EGP" },
    shipping: { free_shipping_enabled: true, free_shipping_threshold: 1500, zones: [{ name: "Cairo", areas: "Cairo, Giza", rate_name: "Standard", rate_price: 50 }, { name: "Upper Egypt", areas: "", rate_name: "", rate_price: 80 }, { name: "", areas: "" }] },
    payments: { methods: [{ id: "cod", name: "Cash on delivery", name_ar: "الدفع عند الاستلام", kind: "cod" }, { id: "valu", name: "ValU", name_ar: "ڤاليو", kind: "instalment" }, { id: "off", name: "Old", kind: "wallet", enabled: false }] },
  } }];
  const saved = await PS.savePolicyDetails({ returnWindowDays: 14, refundDays: 7, returnFeeOriginal: 50, returnFeeStoreCredit: 0, returnShippingPaidBy: "customer", exchanges: "yes", finalSaleReturnable: "no", deliveryDaysMin: 2, deliveryDaysMax: 5, governingLaw: "Egypt", legalName: "", address: "" });
  const row = globalThis.__POL.rows.find((x) => x.__t === "store_settings" && x.id === "default");
  ok("savePolicyDetails: stored in store_settings data.policy_details, other keys kept", row.data.policy_details?.returnWindowDays === 14 && row.data.general?.store_name === "Nile Goods" && row.data.shipping?.zones?.length === 3);
  eq("loadPolicyDetails reads them back", await PS.loadPolicyDetails(), saved);

  const d = await PS.shopDetails();
  eq("shopDetails: shipping zones (empty rows dropped) and free-shipping threshold", [d.shipping.freeOver, d.shipping.zones.map((z) => [z.name, z.price])], [1500, [["Cairo", 50], ["Upper Egypt", 80]]]);
  eq("shopDetails: the payment methods the checkout offers (disabled ones out)", d.payments.map((m) => m.name), ["Cash on delivery", "ValU"]);
  eq("shopDetails: currency and details", [d.currency, d.details.returnWindowDays], ["EGP", 14]);

  const refund = P.policyTemplate("refund", d, "en");
  ok("refund (en): return window, refund time, who pays return shipping", refund.includes("within 14 days") && refund.includes("within 7 business days") && refund.includes("Return shipping is paid by the customer."), refund);
  ok("refund (en): return fee by refund method", refund.includes("Refund to the original payment method: 50 EGP") && refund.includes("Refund as store credit: no fee"));
  ok("refund (en): exchanges yes, final sale not returnable", refund.includes("You can exchange an item") && refund.includes("Items bought on final sale can't be returned or exchanged."));
  eq("refund (en): only the 'other items' list is left to fill in", P.countPlaceholders(refund), 1);
  const ship = P.policyTemplate("shipping_policy", d, "en");
  ok("shipping (en): each zone with its fee", ship.includes("<li>Cairo (Cairo, Giza): 50 EGP</li>") && ship.includes("<li>Upper Egypt: 80 EGP</li>"), ship);
  ok("shipping (en): delivery days and free-shipping threshold", ship.includes("2 to 5 business days") && ship.includes("Orders over 1,500 EGP ship free."));
  eq("shipping (en): only the processing time is left to fill in", P.countPlaceholders(ship), 1);
  const terms = P.policyTemplate("terms", d, "en");
  ok("terms (en): payment methods, address and governing law", terms.includes("We accept: Cash on delivery, ValU.") && terms.includes("Nile Goods LLC, 1 Tahrir St, Cairo, Egypt") && terms.includes("governed by the laws of Egypt"), terms);
  eq("terms (en): nothing left to fill in", P.countPlaceholders(terms), 0);
  const arRefund = P.policyTemplate("refund", d, "ar");
  const arShip = P.policyTemplate("shipping_policy", d, "ar");
  const arTerms = P.policyTemplate("terms", d, "ar");
  ok("Arabic: fees in ج.م, zones, Arabic payment names, governing law", arRefund.includes("50 ج.م") && arRefund.includes("دون رسوم") && arShip.includes("<li>Cairo (Cairo, Giza): 50 ج.م</li>") && arShip.includes("1,500 ج.م") && arTerms.includes("الدفع عند الاستلام، ڤاليو") && arTerms.includes("لقوانين Egypt"), arShip);
  const genderedFilled = P.POLICY_KEYS.filter((k) => AR_RULES.arabicGenderedSentence(P.policyTemplate(k, d, "ar")));
  eq("Arabic filled templates: no gendered command", genderedFilled, []);
  const choices = [["customer", "store", "store_if_faulty", ""], ["yes", "no", ""]];
  let neutral = true;
  for (const payer of choices[0]) for (const yn of choices[1]) {
    const dd = { ...d, details: { ...d.details, returnShippingPaidBy: payer, exchanges: yn, finalSaleReturnable: yn, deliveryDaysMin: 3, deliveryDaysMax: 3 } };
    for (const k of P.POLICY_KEYS) if (AR_RULES.arabicGenderedSentence(P.policyTemplate(k, dd, "ar"))) neutral = false;
  }
  ok("…every choice of every detail stays gender-neutral", neutral);

  // Nothing known: highlighted placeholders, never invented values.
  const none = { name: "Nile Goods", email: "hello@nile.example" };
  const r0 = P.policyTemplate("refund", none, "en");
  ok("no details: placeholders for window, fees, shipping payer, refund time, exchanges, final sale", P.countPlaceholders(r0) >= 8 && r0.includes('<mark data-placeholder="">[who pays return shipping]</mark>') && r0.includes("[Do you offer exchanges?]"), r0);
  const s0 = P.policyTemplate("shipping_policy", none, "en");
  ok("no shipping settings readable: placeholders for zones and the free-shipping offer", s0.includes("[delivery areas and fees]") && s0.includes("[Describe any free-shipping offer]"));
  const t0 = P.policyTemplate("terms", none, "en");
  ok("no payments readable: 'shown at checkout'; governing law is a placeholder", t0.includes("Payment methods are shown at checkout.") && t0.includes("[country]"));
  const sNone = P.policyTemplate("shipping_policy", { ...none, shipping: { freeOver: null, zones: [] } }, "en");
  ok("shipping read, no free-shipping offer: no sentence about it, no placeholder", !/ship free|free-shipping/.test(sNone));

  // The placeholder survives saving, is highlighted in the editor and plain on the storefront.
  ok("cleanPolicyHtml keeps <mark data-placeholder> and drops anything else on it", PS.cleanPolicyHtml('<p><mark data-placeholder="" onclick="x()" style="color:red">[number]</mark></p>') === "<p><mark data-placeholder>[number]</mark></p>" && P.countPlaceholders(PS.cleanPolicyHtml('<p><mark data-placeholder="">[a]</mark></p>')) === 1);
  ok("a placeholder typed over is no longer counted, and loses its mark on save", P.countPlaceholders('<p><mark data-placeholder="">14</mark> and <mark data-placeholder="">[x]</mark></p>') === 1 && PS.cleanPolicyHtml('<p>within <mark data-placeholder="">14</mark> days, <mark data-placeholder="">[x]</mark></p>') === "<p>within 14 days, <mark data-placeholder>[x]</mark></p>");
  ok("a plain <mark> (not a placeholder) is unwrapped", PS.cleanPolicyHtml("<p><mark>hi</mark></p>") === "<p>hi</p>");
  ok("unmarkPlaceholders: the storefront shows the brackets, not the highlight", P.unmarkPlaceholders('<p>within <mark data-placeholder="">[number]</mark> days</p>') === "<p>within [number] days</p>");
  const drops = P.policyDrops({ ...P.readPolicies(null), refund: '<p>within <mark data-placeholder="">[number]</mark> days</p>' }, { refund: '<p>خلال <mark data-placeholder="">[عدد]</mark> يومًا</p>' }, "ar", "/shop");
  ok("policyDrops: no <mark> reaches the storefront (source or translation)", drops.length === 1 && !drops[0].body.includes("<mark") && drops[0].body.includes("[عدد]"));
  const rte = read("src/components/rich-text-editor.tsx");
  ok("the editor highlights placeholders", /\[&_mark\]:bg-amber-200/.test(rte));
  const page = read("src/app/(admin)/settings/policies/page.tsx");
  ok("Settings → Policies shows the Policy details form and a to-fill count per policy", /<PolicyDetailsForm /.test(page) && /countPlaceholders\(draft\[d\.key\]\)/.test(page));
  const form = read("src/app/(admin)/settings/policies/policy-details-form.tsx");
  const fields = ["returnWindowDays", "returnFeeOriginal", "returnFeeStoreCredit", "returnShippingPaidBy", "refundDays", "exchanges", "finalSaleReturnable", "deliveryDaysMin", "deliveryDaysMax", "legalName", "address", "governingLaw"];
  eq("the form has every detail", fields.filter((f) => !form.includes(`key: "${f}"`)), []);
}

console.log("\n3. Save and load (store_settings data.policies), registered for translation\n");
{
  globalThis.__POL.repo = memRepo();
  const rp = globalThis.__POL.repo;
  const saved = await PS.savePolicies({
    refund: `<h2>Returns</h2><p onclick="steal()">Within 14 days. <a href="javascript:alert(1)">x</a> <a href="mailto:hello@nile.example">mail</a></p><script>alert(1)</script>`,
    privacy: "<p>We keep your data safe.</p>",
  });
  ok("scripts, event handlers and javascript: links are removed", !/script|onclick|javascript:/i.test(saved.refund), saved.refund);
  ok("…formatting and mailto links stay", saved.refund.includes("<h2>Returns</h2>") && saved.refund.includes('href="mailto:hello@nile.example"'));
  eq("stored under data.policies, the settings form's keys", Object.keys(setting("policies")).sort(), ["contact", "privacy", "refund", "shipping_policy", "terms"]);
  ok("…without touching the other settings (general kept)", setting("general")?.store_name === "Nile Goods");
  PS.invalidatePolicies();
  const loaded = await PS.loadPolicies();
  eq("load returns what was saved", [loaded.refund === saved.refund, loaded.privacy], [true, "<p>We keep your data safe.</p>"]);
  eq("empty ones stay empty", [loaded.terms, loaded.shipping_policy, loaded.contact], ["", "", ""]);
  const pol = (f) => rp.sources.find((s) => s.resource_type === I.SHOP_POLICY && s.field === f);
  eq("each filled policy is a shop_policy source (resource id \"\")", rp.sources.filter((s) => s.resource_type === "shop_policy" && !s.removed_at).map((s) => [s.resource_id, s.field]).sort(), [["", "privacy"], ["", "refund"]]);
  ok("…its text is the cleaned HTML", pol("refund").source_text === saved.refund);
  // An Arabic translation, then the English changes: outdated.
  await I.saveHumanTranslation(rp, pol("privacy"), "ar", "<p>نحافظ على أمان بياناتكم.</p>", "admin");
  eq("a translation saved by hand is reviewed", (await I.themeStrings(rp, { type: I.SHOP_POLICY, id: "" }, "ar")).find((i) => i.field === "privacy").status, "reviewed");
  await PS.savePolicies({ privacy: "<p>We keep your data safe and private.</p>" });
  eq("the policy changes → its translation is outdated (same statuses as the theme)", (await I.themeStrings(rp, { type: I.SHOP_POLICY, id: "" }, "ar")).find((i) => i.field === "privacy").status, "outdated");
  await PS.savePolicies({ refund: "<p><br></p>" });
  ok("a policy emptied → its source is marked removed (translations kept)", Boolean(pol("refund").removed_at));
  await PS.savePolicies({ refund: saved.refund });
  ok("…and comes back when written again", !pol("refund").removed_at);
  const keysBefore = JSON.stringify(setting("policies"));
  await PS.savePolicies({});
  eq("saving nothing new changes nothing", JSON.stringify(setting("policies")), keysBefore);
}

console.log("\n4. Translate & Adapt: policies paragraph by paragraph (fake AI)\n");
{
  const rp = memRepo();
  globalThis.__POL.repo = rp;
  const long = `<h2>Returns</h2>\n<p>You can return an item within 14 days. Email <a href="mailto:hello@nile.example">hello@nile.example</a>.</p>\n<ul><li>Unused</li><li>In its box</li></ul>\n<p>Refunds take 5 business days.</p>`;
  const pieces = I.documentPieces(long);
  eq("pieces join back to the document exactly", pieces.map((p) => p.s).join(""), long);
  eq("one piece per heading, paragraph and list", pieces.filter((p) => p.tr).map((p) => p.s.slice(0, 4)), ["<h2>", "<p>Y", "<ul>", "<p>R"]);
  const bigList = "<ul>" + Array.from({ length: 60 }, (_, i) => `<li>Item number ${i} with some words</li>`).join("") + "</ul>";
  ok("a long list is split into its items", I.documentPieces(bigList).filter((p) => p.tr).length === 60 && I.documentPieces(bigList).map((p) => p.s).join("") === bigList);
  eq("inline text at the top level stays one piece", I.documentPieces("Hello <strong>you</strong> there").filter((p) => p.tr).length, 1);

  await I.registerThemeKeys(rp, { type: I.SHOP_POLICY, id: "" }, { refund: long, privacy: "<p>We keep your data safe.</p>" }, new Date());
  const ai = fakeAi(fakeArabic);
  const r = await I.autoTranslateTheme(rp, ai, { type: I.SHOP_POLICY, id: "" }, "ar", { missing: true }, 100, "admin", "en");
  eq("both policies translated, as machine", [r.translated, r.rejected.length], [2, 0]);
  const items = await I.themeStrings(rp, { type: I.SHOP_POLICY, id: "" }, "ar");
  const refund = items.find((i) => i.field === "refund");
  eq("…the HTML structure is kept exactly", I.tagsOf(refund.value), I.tagsOf(long));
  ok("…the email address is kept", refund.value.includes("hello@nile.example"));
  ok("…every paragraph is Arabic", !/Returns|return an item|Unused|Refunds take/.test(refund.value), refund.value);
  ok("the AI gets the policy rules (legal text), not the theme's button rules", ai.calls.every((c) => /policy pages of an online store/.test(c.system) && !/buttons, labels/.test(c.system)));
  ok("…from the store's default language into Arabic", /from English into Arabic/.test(ai.calls[0].system));
  ok("…with the gender-neutral Arabic rule", ai.calls.every((c) => c.system.includes(AR_RULES.ARABIC_UI_NEUTRAL_RULE)));
  ok("…in requests of at most ~3000 characters", ai.calls.every((c) => c.prompt.length < I.DOC_BATCH_CHARS + 1200));
  // Memory: the same paragraph in another policy is not sent again.
  await I.registerThemeKeys(rp, { type: I.SHOP_POLICY, id: "" }, { refund: long, privacy: "<p>We keep your data safe.</p>", terms: "<p>Refunds take 5 business days.</p>" }, new Date());
  const n = ai.calls.length;
  const r2 = await I.autoTranslateTheme(rp, ai, { type: I.SHOP_POLICY, id: "" }, "ar", { missing: true }, 100, "admin", "en");
  eq("a paragraph already translated comes from the memory (no AI call)", [r2.translated, r2.fromMemory, ai.calls.length - n], [1, 1, 0]);
  // A gendered answer for one paragraph: the whole policy is rejected, nothing half-translated saved.
  const rp2 = memRepo();
  await I.registerThemeKeys(rp2, { type: I.SHOP_POLICY, id: "" }, { refund: "<p>Contact us to return an item.</p><p>Thanks.</p>" }, new Date());
  const gAi = fakeAi((t) => (t.includes("Contact") ? "<p>شكرًا لاختياركم. أرسل لنا رسالة لإرجاع المنتج وسنساعدكم في ذلك.</p>" : "<p>شكرًا.</p>"));
  const rg = await I.autoTranslateTheme(rp2, gAi, { type: I.SHOP_POLICY, id: "" }, "ar", { missing: true }, 100, "admin", "en");
  eq("a gendered Arabic paragraph rejects the policy (nothing saved)", [rg.translated, rg.rejected[0]?.reason, rp2.trs.size], [0, "gendered", 0]);
  const bad = fakeAi((t) => t.replace(/<\/?p>/g, ""));
  const rp3 = memRepo();
  await I.registerThemeKeys(rp3, { type: I.SHOP_POLICY, id: "" }, { privacy: "<p>Hello.</p>" }, new Date());
  eq("an answer that drops the HTML tags is rejected", (await I.autoTranslateTheme(rp3, bad, { type: I.SHOP_POLICY, id: "" }, "ar", { missing: true }, 100, "admin", "en")).rejected[0]?.reason, "html");
  // Reviewed + outdated: kept (Phase 0's rule).
  const id = items.find((i) => i.field === "privacy").id;
  await I.approveTranslations(rp, { type: I.SHOP_POLICY, id: "" }, "ar", [id], "admin");
  await I.registerThemeKeys(rp, { type: I.SHOP_POLICY, id: "" }, { refund: long, privacy: "<p>We keep your data very safe.</p>", terms: "<p>Refunds take 5 business days.</p>" }, new Date());
  const rk = await I.autoTranslateTheme(rp, ai, { type: I.SHOP_POLICY, id: "" }, "ar", { ids: [id] }, 100, "admin", "en");
  eq("a reviewed policy whose source changed is kept, shown outdated", [rk.kept.map((k) => k.field), (await I.themeStrings(rp, { type: I.SHOP_POLICY, id: "" }, "ar")).find((i) => i.field === "privacy").status], [["privacy"], "outdated"]);
  // Served per language.
  globalThis.__POL.rows = [{ __t: "store_settings", id: "default", updated_at: "t1", data: { policies: { refund: long, privacy: "<p>We keep your data very safe.</p>" } } }];
  PS.invalidatePolicies();
  const arDrops = await PS.localizedPolicies("ar", "/shop");
  const enDrops = await PS.localizedPolicies("en", "/shop");
  eq("Arabic shoppers: Arabic titles", arDrops.map((d) => d.title), ["سياسة الاسترجاع والاسترداد", "سياسة الخصوصية"]);
  ok("…and the Arabic text", /ترجمة/.test(arDrops[0].body) && !/Returns/.test(arDrops[0].body));
  ok("…an outdated translation is still shown until someone updates it (as Shopify)", /ترجمة|نحافظ/.test(arDrops[1].body));
  eq("English shoppers: the policies as written (cleaned)", [enDrops.map((d) => d.title), enDrops[0].body === PS.cleanPolicyHtml(long)], [["Refund policy", "Privacy policy"], true]);
  eq("…with Shopify's URLs", enDrops.map((d) => d.url), ["/shop/policies/refund-policy", "/shop/policies/privacy-policy"]);
}

console.log("\n5. Storefront: /policies/<handle> in the theme layout, shop.policies\n");
{
  const drops = [
    { id: "refund-policy", handle: "refund-policy", title: "Refund policy", body: "<p>Within 14 days.</p>", url: "/shop/policies/refund-policy" },
    { id: "privacy-policy", handle: "privacy-policy", title: "Privacy policy", body: "<p>Safe.</p>", url: "/shop/policies/privacy-policy" },
  ];
  const route = P.policyRoute(drops, "refund-policy", {}, 1);
  eq("a filled policy is a page (200)", [route?.type, route?.path, route?.pageTitle], ["policy", "/policies/refund-policy", "Refund policy"]);
  eq("an empty policy is a 404", P.policyRoute(drops, "terms-of-service", {}, 1), null);
  eq("an unknown handle is a 404", P.policyRoute(drops, "cookie-policy", {}, 1), null);
  const files = {
    "layout/theme.liquid": `<html><head><title>{{ page_title }}</title></head><body><header>HDR {{ shop.name }}</header>{{ content_for_layout }}<footer>[{{ request.page_type }}] R:{{ shop.refund_policy.title }}|{{ shop.refund_policy.url }} S:{% if shop.shipping_policy %}yes{% else %}none{% endif %} P:{{ shop.privacy_policy.body }} L:{% for p in shop.policies %}{{ p.title }}={{ p.url }};{% endfor %}</footer></body></html>`,
    "templates/index.liquid": "HOME",
  };
  const cat = { shop: { name: "Nile Goods", currency: "EGP" }, products: [], collections: [], menus: [], productByHandle: new Map(), collectionByHandle: new Map(), variantById: new Map(), hiddenCount: 0 };
  const langs = [{ code: "en", is_default: true, published: true, position: 0 }, { code: "ar", is_default: false, published: true, position: 1 }];
  const html = await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: cat, route, language: "en", locale: "en", languages: langs, policies: drops });
  ok("rendered inside the theme layout (header and footer)", html.includes("HDR Nile Goods") && html.includes("<footer>"));
  ok("with Shopify's policy markup and the body", /shopify-policy__container[\s\S]*<h1>Refund policy<\/h1>[\s\S]*Within 14 days/.test(html));
  ok("a proper <title>", html.includes("<title>Refund policy — Nile Goods</title>"), (html.match(/<title>[^<]*<\/title>/) || [""])[0]);
  ok("request.page_type is policy", html.includes("[policy]"));
  ok("shop.refund_policy: title and url", html.includes("R:Refund policy|/shop/policies/refund-policy"));
  ok("shop.shipping_policy is nil when empty", html.includes("S:none"));
  ok("shop.privacy_policy.body", html.includes("P:<p>Safe.</p>"));
  ok("shop.policies lists the filled ones (title, url)", html.includes("L:Refund policy=/shop/policies/refund-policy;Privacy policy=/shop/policies/privacy-policy;"));
  const arRoute = P.policyRoute([{ ...drops[0], title: "سياسة الاسترجاع والاسترداد", body: "<p>خلال ١٤ يومًا.</p>" }], "refund-policy", {}, 1);
  const arHtml = await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: cat, route: arRoute, language: "ar", locale: "ar", languages: langs, policies: [] });
  ok("Arabic: right-to-left page", /<html lang="ar" dir="rtl"/.test(arHtml), arHtml.slice(0, 120));
  ok("…Arabic title and text", arHtml.includes("<title>سياسة الاسترجاع والاسترداد — Nile Goods</title>") && arHtml.includes("خلال ١٤ يومًا"));
  const home = await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: cat, route: { type: "index", path: "/", query: {}, page: 1 }, language: "en", locale: "en", languages: langs });
  ok("no policies: shop.policies empty, properties nil", home.includes("R:|") && home.includes("S:none") && home.includes("L:</footer>"));

  const svc = read("src/lib/theme-render-service.ts");
  ok("renderStorefront routes /policies/<handle> (404 when empty or unknown)", /segments\[0\] === "policies" && segments\.length === 2\)[\s\S]{0,120}policyRoute\(policies, segments\[1\][\s\S]{0,60}\?\? notFound\(\)/.test(svc));
  ok("…in the shopper's language, and hands them to the theme", /localizedPolicies\(req\.language \?\? locale, (?:mount|linkMount)\)/.test(svc) && /usedTranslations: used,\s*policies,/.test(svc));
  const sm = read("src/app/sitemap.ts");
  ok("sitemap: the filled policies only", /filledPolicies\(await loadPolicies\(\)\)\.map\(\(d\) => d\.handle\)/.test(sm) && /\/policies\/\$\{handle\}/.test(read("src/lib/sitemap-entries.ts")));
}

console.log("\n6. Checkout: the storefront's language, Arabic right-to-left, policies in a modal\n");
{
  const stubs = {
    "next/link": w("link.js", `const R=require("react");module.exports=function Link(p){const {href,children,...r}=p;return R.createElement("a",{href:String(href),...r},children)};module.exports.default=module.exports;`),
    "next/navigation": w("nav.js", `module.exports={useRouter:()=>({push(){},replace(){},refresh(){}})};`),
    "../cart": w("cart.js", `module.exports={useCart:()=>({items:[],clear(){},seed(){},hydrated:true})};`),
    "../actions": w("actions.js", `const f=async()=>({ok:false});module.exports={sendOtp:f,verifyOtp:f,placeOrder:f,getCustomer:f,previewCoupon:f,previewAutomaticDiscounts:async()=>({ok:true,data:{amount:0,applied:[]}})};`),
    "../loyalty-actions": w("loy.js", `const f=async()=>({ok:false});module.exports={getMyLoyalty:f,redeemMyReward:f};`),
    "../gift-card-actions": w("gc.js", `module.exports={giftCardBalance:async()=>({ok:false})};`),
    "@/lib/shopper-client": w("sc.js", `module.exports={track(){}};`),
    "@/lib/meta-client": w("mc.js", `module.exports={metaTrack(){},metaContents:()=>[]};`),
  };
  const ts = require("typescript");
  const out = ts.transpileModule(read("src/app/store/checkout/checkout-client.tsx"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const built = w("checkout-client.js", out);
  const J = require("jiti")(path.join(ROOT, "package.json"), {
    alias: { ...stubs, "react/jsx-runtime": require.resolve("react/jsx-runtime"), react: require.resolve("react"), "@/": path.join(ROOT, "src") + "/", "server-only": serverOnly },
    interopDefault: true,
    cache: false,
  });
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = J(built);
  const Checkout = mod.default ?? mod;
  const item = { itemId: "v1", productName: "Item", variantTitle: null, sku: "SKU1", imageUrl: null, price: 100, quantity: 1, maxAvailable: 5 };
  const methods = [
    { id: "cod", kind: "cod", name: "Cash on delivery", nameAr: "الدفع عند الاستلام", note: "Pay when it arrives", noteAr: "الدفع عند وصول الطلب", enabled: true },
    { id: "card", kind: "card", name: "Card", nameAr: "بطاقة بنكية", note: "", noteAr: "", enabled: true },
  ];
  const policies = [{ handle: "refund-policy", title: "سياسة الاسترجاع والاسترداد", body: "<p>x</p>" }, { handle: "privacy-policy", title: "سياسة الخصوصية", body: "<p>y</p>" }];
  const errs = [];
  const origError = console.error;
  console.error = (...a) => errs.push(a.join(" "));
  const arHtml = renderToStaticMarkup(React.createElement(Checkout, { initialItems: [item], lang: "ar", shopName: "نايل", policies, methods }));
  const enHtml = renderToStaticMarkup(React.createElement(Checkout, { initialItems: [item], lang: "en", shopName: "Nile Goods", policies: [], methods }));
  console.error = origError;
  ok("Arabic: the checkout is right-to-left", /^<div class="co-root bb-checkout min-h-screen" dir="rtl">/.test(arHtml), arHtml.slice(0, 90));
  ok("…in Arabic", arHtml.includes("ملخص الطلب") && arHtml.includes("إتمام الطلب") && !arHtml.includes("Order summary"));
  ok("…with the payment method's Arabic name", arHtml.includes("الدفع عند الاستلام") && arHtml.includes("بطاقة بنكية") && !arHtml.includes("Cash on delivery"));
  const pay = J(path.join(ROOT, "src/lib/payments.ts"));
  eq("…and its Arabic note (payNote, shown once the method is chosen)", [pay.payNote(methods[0], true), pay.payNote(methods[0], false)], ["الدفع عند وصول الطلب", "Pay when it arrives"]);
  ok("…the store's own name in the header", arHtml.includes(">نايل</a>"));
  ok("footer: only the filled policies, as buttons that open over the checkout", (arHtml.match(/data-policy="/g) || []).length === 2 && arHtml.includes(">سياسة الخصوصية</button>") && !arHtml.includes('href="/shop/policies/'));
  ok("English: left-to-right, English names", /dir="ltr"/.test(enHtml.slice(0, 80)) && enHtml.includes("Cash on delivery") && !enHtml.includes("الدفع عند الاستلام"));
  ok("…no policies written: no policy footer", !enHtml.includes("data-policy="));
  ok("renders without React errors", errs.length === 0, errs.join(" | ").slice(0, 300));

  const client = read("src/app/store/checkout/checkout-client.tsx");
  ok("no forced English any more (const ar = false)", !/const ar = false/.test(client) && /const ar = lang === "ar"/.test(client));
  const modal = client.slice(client.indexOf("function PolicyModal"), client.indexOf("/* ---------------------------------- page"));
  ok("the policy modal: a dialog over the checkout, Escape and ✕ close it", /role="dialog"/.test(modal) && /e\.key === "Escape"/.test(modal) && /onClick=\{onClose\}/.test(modal) && /dangerouslySetInnerHTML/.test(modal));
  const feminine = ["أدخلي", "أكملي", "تسوّقي", "اختاري", "انتظري", "حاولي", "سجّلي", "أضيفي", "استخدمي", "اطلبي", "تواصلي", "طلبتِ", "استخدمتِ", "استبدلتِ"].filter((w) => client.includes(w));
  eq("checkout's Arabic: no gendered commands", feminine, []);
  const page = read("src/app/store/checkout/page.tsx");
  ok("the server shell reads the storefront's language and the policies", /checkoutLocale\(\)/.test(page) && /localizedPolicies\(language, "\/shop"\)/.test(page) && /lang=\{lang\}/.test(page));
  const loc = read("src/lib/store-locale.ts");
  ok("…resolved as the storefront does (sf_locale if published, else the default)", /pickLanguage\(cookie, \(await readStoreLanguages\(\)\)\.rows\)/.test(loc));
}

console.log("\n7. Wiring\n");
{
  const settings = read("src/lib/settings.ts");
  ok("Settings > Policies opens its own screen", /key: "policies"[\s\S]{0,400}href: "\/settings\/policies"/.test(settings));
  ok("General settings has a WhatsApp number (for the templates)", /key: "store_whatsapp"/.test(settings));
  const act = read("src/app/(admin)/online-store/translate/actions.ts");
  ok("Translate & Adapt has a Policies kind (shop_policy)", /"policies"/.test(act) && /kind === "policies"\) return \{ type: SHOP_POLICY, id: "" \}/.test(act));
  ok("…translated from the store's default language", /res\.type === SHOP_POLICY \? await policySourceLanguage\(\)/.test(act));
  ok("Re-scan registers the policies too", /registerPolicies\(await loadPolicies\(\)\)/.test(read("src/lib/theme-scan.ts")));
  ok("a Translate & Adapt save clears the policies' cache", /__shopPolicyCache\?\.drops\.clear\(\)/.test(read("src/lib/theme-i18n-server.ts")));
  ok("no new migration: shop_policy fits 0096's resource_type check", /resource_type ~ '\^\[a-z_\]\+\$'/.test(read("supabase/migrations/0096_translations.sql")) && /^[a-z_]+$/.test(I.SHOP_POLICY));
  const pa = read("src/app/(admin)/settings/policies/actions.ts");
  ok("policy actions require an admin, and the saves are audited", (pa.match(/await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/g) || []).length === 4 && /settings\.policies_save/.test(pa) && /settings\.policy_details_save/.test(pa));
}

fs.rmSync(SD, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
