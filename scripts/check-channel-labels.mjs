// One label table for six channels, and nothing printing its own.
//
// The bug this exists to stop was not subtle and not caught by anything: the
// order page asked `channel === "app"` and called everything else the online
// store, so order #33 - taken on WhatsApp, completed from a draft - said it
// came from the website on the one screen a merchant opens to decide who to
// message back. The two halves below are deliberately different in kind:
// channelLabel is exercised for real, and the screens are read as source,
// because what went wrong was a screen answering the question by itself.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// channel.ts imports nothing, so node runs the real module (it strips the
// types) rather than a transpiled copy of a copy.
const { channelLabel, CHANNELS, CHANNEL_LABELS, MANUAL_CHANNELS, normalizeChannel } =
  await import(pathToFileURL(path.join(ROOT, "src/lib/channel.ts")).href);

let pass = 0, fail = 0;
const is = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log(`  FAIL ${name}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

console.log("\nchannelLabel — every channel the shop records\n");

is("whatsapp", channelLabel("whatsapp", "en"), "WhatsApp");
is("whatsapp, in Arabic", channelLabel("whatsapp", "ar"), "واتساب");
is("instagram", channelLabel("instagram", "en"), "Instagram");
is("phone", channelLabel("phone", "en"), "Phone");
is("in_store", channelLabel("in_store", "en"), "In store");
is("in_store, in Arabic", channelLabel("in_store", "ar"), "في المتجر");
is("web is still the website", channelLabel("web", "en"), "Website");
is("app is still the app", channelLabel("app", "en"), "App");

// The exact shape of the reported bug: the value the database holds for #33.
is("#33's channel does NOT read as the website", channelLabel("whatsapp", "en") === "Website", false);

// Every channel in the type has a label. A seventh added to CHANNELS without
// one would come out as its raw key, and this is where that shows up.
for (const c of CHANNELS) {
  ok(`${c} has both labels`, Boolean(CHANNEL_LABELS[c]?.en && CHANNEL_LABELS[c]?.ar));
}
is("all six are listed", [...CHANNELS].sort(), ["app", "in_store", "instagram", "phone", "web", "whatsapp"]);
is("four of them are pickable on a draft", [...MANUAL_CHANNELS].sort(), ["in_store", "instagram", "phone", "whatsapp"]);

// Edges a real row hits: an order from before the column existed, and the
// free-text channel of a surface this build predates.
is("a missing channel is the website", channelLabel(null, "en"), "Website");
is("an empty channel is the website", channelLabel("", "en"), "Website");
is("whitespace too", channelLabel("  ", "en"), "Website");
is("case does not matter", channelLabel("WhatsApp", "en"), "WhatsApp");
is("nor does surrounding space", channelLabel(" in_store ", "en"), "In store");
// Not renamed to "Website": store_orders.channel is free text so a kiosk needs
// no migration, and a label table that hid it would defeat the point.
is("an unknown channel prints itself", channelLabel("kiosk", "en"), "kiosk");
is("…while normalizeChannel still treats it as web", normalizeChannel("kiosk"), "web");

console.log("\nthe screens ask the table, and never answer for themselves\n");

// ---- the order page: the reported bug ---------------------------------------
const orderPage = read("src/app/(admin)/orders/order-detail-page.tsx");
ok("the order header labels the channel from the table",
   /\{fmt\(d\.createdAt\)\} · \{channelLabel\(d\.channel, ar \? "ar" : "en"\)\}/.test(orderPage));
ok("and no longer calls every non-app order the online store",
   !/"Online Store"/.test(orderPage));
ok("it imports the table", /import \{ channelLabel \} from "@\/lib\/channel";/.test(orderPage));

// ---- the badge on every list ------------------------------------------------
const badge = read("src/components/channel-badge.tsx");
ok("the badge is keyed by Channel, so a seventh will not compile without a mark",
   /const LOOK: Record<Channel, \{ Icon: typeof IcGlobe; tone: string \}>/.test(badge));
for (const c of CHANNELS) {
  ok(`the badge has a mark for ${c}`, new RegExp(`\\b${c}: \\{ Icon: Ic`).test(badge));
}
ok("the badge no longer draws the globe for everything that is not the app",
   !/channel === "app" \? IcMobile : IcGlobe/.test(badge));
ok("whatsapp is not drawn as a website",
   /whatsapp: \{ Icon: IcWhatsApp/.test(badge));

// ---- the reports -------------------------------------------------------------
const analytics = read("src/app/(admin)/analytics/page.tsx");
ok("sales by channel labels each row from the table",
   /label: channelLabel\(r\.key, ar \? "ar" : "en"\)/.test(analytics));

const appReport = read("src/app/(admin)/analytics/app/page.tsx");
// This card is app-vs-website adoption. Counting "not app" as web credited the
// website with every WhatsApp sale.
ok('the app report counts web as web, not as "not app"',
   /=== "web"\)\.length/.test(appReport) && !/!== "app"\)\.length/.test(appReport));

// ---- the customer's own timeline --------------------------------------------
const customer = read("src/app/(admin)/customers/[phone]/page.tsx");
ok("the customer page keeps no private label table",
   !/web: \{ en: "Website"/.test(customer));
ok("it labels a surface through the shared table",
   /return channelLabel\(key, ar \? "ar" : "en"\);/.test(customer));
ok('only "shop" stays local, because no order channel names it',
   /if \(key === "shop"\)/.test(customer));

const tracking = read("src/lib/shopper-tracking.ts");
ok("a tracked event may carry an order channel",
   /export type ShopperChannel = Channel \| "shop";/.test(tracking));
const ordersLib = read("src/lib/orders.ts");
ok("and the order's own channel is what gets recorded",
   /channel: opts\.channel,/.test(ordersLib)
   && !/channel: opts\.channel === "app" \? "app" : "web"/.test(ordersLib));

// ---- the drift guard ---------------------------------------------------------
// What remains of `channel === "app"` is about BROWSING surfaces - a visitor's
// device, a session, a pageview, the Meta pixel's content type - where web and
// app are genuinely the only two and a draft order has no visitor at all. The
// total is pinned so that adding a thirteenth has to be a decision: if it is
// another browsing surface, raise the number and say which file; if it is an
// order channel, it belongs in CHANNEL_LABELS instead.
const SURFACE_TERNARIES = 11;
const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir + "/" + e.name;
    if (e.isDirectory()) walk(rel);
    else if (/\.tsx?$/.test(e.name)) files.push(rel);
  }
};
walk("src");
let found = 0;
const where = [];
for (const f of files) {
  const hits = (read(f).match(/channel === "app"/g) ?? []).length;
  if (hits) { found += hits; where.push(`${f} ×${hits}`); }
}
ok(`${SURFACE_TERNARIES} browsing-surface tests remain, all about web vs app`,
   found === SURFACE_TERNARIES, `found ${found}: ${where.join(", ")}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
