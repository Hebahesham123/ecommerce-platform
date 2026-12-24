// Staff accounts: who may open what, and who may only look.
//
// Two halves, and it matters which is which.
//
//   RUN.  src/lib/permissions.ts is import-free on purpose, so the rules
//         themselves — roles, sections, paths, who may change whom — are
//         loaded and executed here. When this half passes, the model is right.
//
//   READ. requireAdmin/requireWrite live behind next/headers and a database,
//         so they cannot be run from a script. What is checked instead is the
//         wiring: that every action names its section, that no screen was left
//         on the old "signed in is enough" guard, and that the layout and the
//         edge still refuse. Source checks catch a guard someone deleted; they
//         do not prove the guard works at runtime. The brief's five scenarios
//         are covered on both sides — the decision is run, the wiring is read.
//
// Deny by default is the whole design: an address whose folder is not in
// PATH_SECTIONS resolves to null, and null is a refusal, not a pass. The
// folder list is read off disk here so that a new dashboard folder fails this
// suite on the day it is added rather than quietly letting everyone in.
import fs from "fs";
import path from "path";
import { loadLib, REPO } from "./lib/real-renderer.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const ADMIN = path.join(REPO, "src/app/(admin)");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};
const group = (name) => console.log("\n" + name);

const P = loadLib("permissions.ts");
const {
  ROLES, SECTIONS, DEFAULT_STAFF_SECTIONS, OWNER_ONLY_SETTINGS, PATH_SECTIONS,
  isRole, isSection, normalizeSections, allowedSections, canSee, canWrite,
  canManageUsers, canSeeSettingsSection, canWriteSettingsSection,
  settingsSectionOwner, sectionForPath, canOpenPath, isAlwaysAllowedPath,
  normalizeUsername, usernameProblem, passwordProblem, userChangeProblem,
  activeOwners, sectionsForSave,
} = P;

const viewer = (role, sections = [], extra = {}) => ({
  id: extra.id ?? "v1",
  username: extra.username ?? "someone",
  name: extra.name ?? "Someone",
  role,
  sections,
  mustChangePassword: extra.mustChangePassword ?? false,
});

const OWNER = viewer("owner", [], { id: "o1", username: "heba" });
const ADMIN_V = viewer("admin", [], { id: "a1", username: "mira" });
const ORDERS_ONLY = viewer("staff", ["orders"], { id: "s1", username: "sara" });
const LIMITED_ORDERS = viewer("limited", ["orders"], { id: "l1", username: "nour" });

// =============================================================================
group("The roles are the four in the brief, and nothing else");
// =============================================================================
ok("owner, admin, staff and limited", JSON.stringify(ROLES) === JSON.stringify(["owner", "admin", "staff", "limited"]));
ok("a made-up role is not a role", !isRole("superuser") && !isRole("") && !isRole("OWNER"));

ok("owner may open every section", SECTIONS.every((s) => canSee(OWNER, s)));
ok("owner may write every section", SECTIONS.every((s) => canWrite(OWNER, s)));
ok("owner is the only role that manages users",
   canManageUsers(OWNER) && !canManageUsers(ADMIN_V) && !canManageUsers(ORDERS_ONLY) && !canManageUsers(LIMITED_ORDERS));

ok("admin may open every section", SECTIONS.every((s) => canSee(ADMIN_V, s)));
ok("admin may write every section", SECTIONS.every((s) => canWrite(ADMIN_V, s)));
ok("admin is kept out of users, plan and billing",
   OWNER_ONLY_SETTINGS.every((k) => !canSeeSettingsSection(ADMIN_V, k)));
ok("…and the owner is not", OWNER_ONLY_SETTINGS.every((k) => canSeeSettingsSection(OWNER, k)));
ok("an ordinary settings card is open to an admin", canSeeSettingsSection(ADMIN_V, "general"));

ok("nobody is somebody: a missing viewer sees nothing",
   SECTIONS.every((s) => !canSee(null, s) && !canWrite(null, s)) && !canManageUsers(null));

// =============================================================================
group("The twelve sections of the brief");
// =============================================================================
const WANT = ["orders", "products", "customers", "couriers", "marketing", "loyalty",
              "online_store", "app", "channels", "analytics", "accounting", "settings"];
ok("all twelve, in the brief's own order", JSON.stringify(SECTIONS) === JSON.stringify(WANT),
   JSON.stringify(SECTIONS));
ok("orders covers drafts and returns",
   sectionForPath("/draft-orders") === "orders" && sectionForPath("/returns") === "orders");
ok("products covers inventory", sectionForPath("/inventory") === "products");
ok("a section that was never a section is refused", !isSection("staff") && !isSection(""));
ok("rubbish in a stored list is dropped, not trusted",
   JSON.stringify(normalizeSections(["orders", "nonsense", "orders", 7, null])) === JSON.stringify(["orders"]));

// =============================================================================
group("staff and limited: only what is ticked");
// =============================================================================
ok("a new staff member starts on orders and customers",
   JSON.stringify(DEFAULT_STAFF_SECTIONS) === JSON.stringify(["orders", "customers"]));
ok("staff see exactly their list", JSON.stringify(allowedSections(ORDERS_ONLY)) === JSON.stringify(["orders"]));
ok("owner and admin are expanded to everything, whatever is stored",
   allowedSections(viewer("owner", ["orders"])).length === SECTIONS.length
   && allowedSections(viewer("admin", [])).length === SECTIONS.length);
ok("staff with orders only cannot see accounting or settings",
   !canSee(ORDERS_ONLY, "accounting") && !canSee(ORDERS_ONLY, "settings"));
ok("…and cannot write them either",
   !canWrite(ORDERS_ONLY, "accounting") && !canWrite(ORDERS_ONLY, "settings"));
ok("limited sees its sections", canSee(LIMITED_ORDERS, "orders"));
ok("limited never writes, not even its own sections",
   SECTIONS.every((s) => !canWrite(LIMITED_ORDERS, s)));
ok("a section not ticked is not visible to limited either", !canSee(LIMITED_ORDERS, "products"));
ok("saving a role that gets everything stores no list",
   sectionsForSave("owner", ["orders"]).length === 0 && sectionsForSave("admin", SECTIONS).length === 0);
ok("saving staff keeps the ticks", JSON.stringify(sectionsForSave("staff", ["orders", "app"])) === JSON.stringify(["orders", "app"]));

// =============================================================================
group("Addresses: deny by default");
// =============================================================================
ok("an unknown folder has no section", sectionForPath("/not-a-real-page") === null);
ok("…and an unknown folder is refused, to everyone but nobody",
   !canOpenPath(OWNER, "/not-a-real-page") && !canOpenPath(ADMIN_V, "/not-a-real-page"));
ok("a signed-out visitor opens no dashboard address",
   !canOpenPath(null, "/orders") && !canOpenPath(null, "/dashboard"));
ok("overview is everybody's, so a member lands somewhere",
   canOpenPath(ORDERS_ONLY, "/dashboard") && canOpenPath(LIMITED_ORDERS, "/") && sectionForPath("/") === "home");
ok("a query string does not smuggle an address past the check",
   !canOpenPath(ORDERS_ONLY, "/accounting?from=/orders"));
ok("nor does a trailing slash or a double one",
   !canOpenPath(ORDERS_ONLY, "/accounting/") && !canOpenPath(ORDERS_ONLY, "//accounting"));
ok("sign-in, sign-out and the password screen are always reachable",
   ["/admin-login", "/logout", "/no-permission", "/account/password"].every(isAlwaysAllowedPath));
ok("the always-allowed list does not open the dashboard by accident",
   !isAlwaysAllowedPath("/orders") && !isAlwaysAllowedPath("/settings/users"));

// Every folder that can be opened must be mapped, or someone is let in by an
// omission. Read off disk, so a new folder fails here the day it appears.
const folders = fs.readdirSync(ADMIN, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith("["))
  .map((e) => e.name)
  .filter((n) => fs.existsSync(path.join(ADMIN, n, "page.tsx"))
    || fs.readdirSync(path.join(ADMIN, n), { withFileTypes: true }).some((c) => c.isDirectory()));
const unmapped = folders.filter((f) => !(f in PATH_SECTIONS));
ok("every dashboard folder is mapped to a section", unmapped.length === 0,
   "unmapped: " + unmapped.join(", "));

// =============================================================================
group("Scenario 1 — staff with orders only");
// =============================================================================
ok("/orders opens", canOpenPath(ORDERS_ONLY, "/orders") && canOpenPath(ORDERS_ONLY, "/orders/1234"));
ok("/settings is refused", !canOpenPath(ORDERS_ONLY, "/settings") && !canOpenPath(ORDERS_ONLY, "/settings/users"));
ok("/accounting is refused", !canOpenPath(ORDERS_ONLY, "/accounting"));
ok("drafts and returns come with orders",
   canOpenPath(ORDERS_ONLY, "/draft-orders") && canOpenPath(ORDERS_ONLY, "/returns"));

// The same refusal when the action is called directly rather than the page
// opened: every accounting and settings action names its own section, so the
// guard does not depend on which screen posted it.
const accounting = read("src/app/(admin)/accounting/actions.ts");
ok("every guard in accounting/actions.ts names accounting",
   /require(Admin|Write)\("accounting"\)/.test(accounting)
   && !/require(Admin|Write)\(\s*\)/.test(accounting.replace(/^\s*(\*|\/\/).*$/gm, "")));
const settingsActions = read("src/app/(admin)/settings/actions.ts");
ok("reading the settings blob needs the settings section",
   /getSettings[\s\S]{0,200}requireAdmin\("settings"\)/.test(settingsActions));
ok("saving a settings section asks who owns that section",
   /canWriteSettingsSection\(viewer, section\)/.test(settingsActions));
ok("…and refuses rather than saving", /return \{ ok: false, error: "not_allowed" \}/.test(settingsActions));

// =============================================================================
group("Scenario 2 — limited may look, not save");
// =============================================================================
ok("limited opens /orders", canOpenPath(LIMITED_ORDERS, "/orders"));
ok("limited may not write orders", !canWrite(LIMITED_ORDERS, "orders"));
const guard = read("src/lib/admin-guard.ts");
ok("requireWrite is a different question from requireAdmin",
   /export async function requireWrite\(section: Section\)/.test(guard)
   && /canWrite\(/.test(guard));
ok("requireAdmin(section) asks canSee, requireWrite asks canWrite",
   /requireAdmin\(section\?: Section\)[\s\S]{0,1800}canSee\(viewer, section\)/.test(guard)
   && /requireWrite\(section: Section\)[\s\S]{0,400}canWrite\(viewer, section\)/.test(guard));
const orders = read("src/app/(admin)/orders/actions.ts");
ok("an order is fulfilled through requireWrite, not requireAdmin",
   /export async function fulfillOrder[\s\S]{0,300}requireWrite\("orders"\)/.test(orders));
ok("…while the order list is a read", /export async function listStoreOrders[\s\S]{0,300}require(Admin|AnySection)/.test(orders));

// A view-only member must not merely be missing a button: the action itself
// refuses. Count how much of the dashboard is behind requireWrite, so that a
// future edit that swaps them back shows up here.
const actionFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/actions.*\.ts$/.test(e.name)) actionFiles.push(p);
  }
})(ADMIN);
const strip = (s) => s.replace(/^\s*(\*|\/\/).*$/gm, "");
let writes = 0, reads = 0, bare = [];
for (const f of actionFiles) {
  const src = strip(fs.readFileSync(f, "utf8"));
  writes += (src.match(/requireWrite\(/g) ?? []).length;
  reads += (src.match(/requireAdmin\("/g) ?? []).length;
  for (const _ of src.match(/requireAdmin\(\)/g) ?? []) bare.push(path.relative(ADMIN, f).split(path.sep).join("/"));
}
ok("most of the dashboard's actions are writes behind requireWrite", writes > 150, `writes=${writes}`);
ok("and the rest name their section when they read", reads > 100, `reads=${reads}`);
// One exception, written down rather than tolerated silently.
const ALLOWED_BARE = ["settings/stock-actions.ts"];
ok("no action is left on the old signed-in-is-enough guard",
   bare.every((f) => ALLOWED_BARE.includes(f)),
   "bare requireAdmin() in: " + [...new Set(bare.filter((f) => !ALLOWED_BARE.includes(f)))].join(", "));
ok("the one exception is still the low-stock number, and still says why",
   /Signed in is enough, and deliberately so/.test(read("src/app/(admin)/settings/stock-actions.ts")));

// =============================================================================
group("Scenario 3 — a disabled member is out, and stays out");
// =============================================================================
const staffAuth = read("src/lib/staff-auth.ts");
ok("a disabled member is refused, not merely noticed",
   /if \(!row\.active\) return \{ ok: false, reason: "disabled" \};/.test(staffAuth));
ok("…and checks the password first, so a disabled name is not a clue",
   /compare[\s\S]{0,400}row\.active/.test(staffAuth) || /ok\s*=\s*await[\s\S]{0,300}active/.test(staffAuth));
ok("a session carries the epoch it was signed at", /session_epoch|sessionEpoch/.test(staffAuth));
ok("the guard refuses a cookie signed before the epoch moved",
   /row && row\.active && row\.sessionEpoch === epoch/.test(guard),
   "staffViewer must compare the cookie's epoch with the row's");
ok("ending sessions raises the epoch", /export async function endSessions[\s\S]{0,400}session_epoch/.test(staffAuth));
ok("…and setting a password ends them in the same breath",
   /export async function setPassword[\s\S]{0,700}session_epoch/.test(staffAuth));
const users = read("src/app/(admin)/settings/users/actions.ts");
ok("disabling a member ends their sessions", /setMemberActive[\s\S]{0,900}endSessions/.test(users));
ok("resetting a password ends them too", /resetMemberPassword[\s\S]{0,900}(setPassword|endSessions)/.test(users));
ok("changing a role or the ticks ends them as well", /editMember[\s\S]{0,1400}endSessions/.test(users));
ok("the viewer cache is keyed by the epoch, so it cannot keep someone in",
   /const key = `\$\{username\}#\$\{epoch\}`/.test(guard));

// =============================================================================
group("Scenario 4 — a wrong password, and the owner's own login");
// =============================================================================
const login = read("src/app/api/admin-auth/login/route.ts");
ok("the owner from the environment is tried first, with the password they have",
   /checkPassword/.test(login) && /envOwner|ADMIN_GATE_USER|envOwnerUsername/.test(login + read("src/lib/admin-session.ts")));
ok("a member is tried against their own hash", /checkStaffPassword/.test(login));
ok("a wrong username and a wrong password end in the same place",
   /(wrong|bad)[\s\S]{0,200}redirect|e=1|error=/.test(login));
ok("an unknown username still costs a password check, so timing says nothing",
   /DUMMY_HASH/.test(staffAuth)
   && (staffAuth.match(/await burnTime\(\);/g) ?? []).length >= 2,
   "burnTime must be awaited on both the no-such-name paths, not merely defined");
{
  const n = Number((staffAuth.match(/LOCK_AFTER_FAILURES = (\d+)/) ?? [])[1]);
  ok("repeated failures lock the account, at a number a person reaches",
     n >= 3 && n <= 12 && /locked_until/.test(staffAuth), "LOCK_AFTER_FAILURES = " + n);
 }
ok("there is a per-address limit on top of that", /limit|attempts|tooMany|too_many/.test(login));
ok("passwords are hashed with bcrypt at a real cost", /BCRYPT_ROUNDS = 12/.test(staffAuth));
{
  // Not "the word does not appear" — the row that leaves this module must
  // carry no hash of any name. toRow is the one place it could escape.
  const toRow = (staffAuth.match(/function toRow\([\s\S]*?\n\}/) ?? [""])[0];
  ok("a stored hash is never handed to the screen",
     !/password_hash/.test(users)
     && /hasPassword: Boolean\(r\.password_hash\)/.test(toRow)
     && !/(hash|Hash)\s*:\s*(String|r\.password_hash)/.test(toRow),
     "toRow may expose hasPassword and nothing else about the hash");
 }
ok("nothing logs a password",
   !/console\.(log|info|warn|error)\([^)]*password(?!_)/i.test(login + staffAuth + users));
ok("no password or key is written into the code",
   !/(password|secret)\s*[:=]\s*"[^"]{8,}"/i.test(staffAuth + users + login));

// =============================================================================
group("Scenario 5 — one store's members stay in that store");
// =============================================================================
// Comments stripped: "covered by the unique index above" is prose, and a check
// that reads prose as SQL answers its own question. It did, until a mutation
// dropped the word "unique" from the index and this still passed.
const migration = read("supabase/migrations/0103_staff_accounts.sql").replace(/^\s*--.*$/gm, "");
ok("the members table is created in the store's own database",
   /create table (if not exists )?public\.app_users/.test(migration));
ok("it is locked down: row level security on, and no policy to open it",
   /enable row level security/.test(migration) && !/create policy/.test(migration));
ok("only the service role reaches it", /grant [^;]*on table public\.app_users to service_role/.test(migration));
ok("a username is unique inside the store",
   /create unique index[\s\S]{0,120}app_users_username_idx/.test(migration));
const platform = read("infra/platform/platform.sh");
ok("the shared sign-in page reads each store's own members",
   /\bstaff_of_store\b/.test(platform) && /\bstaff_of_front\b/.test(platform) && /app_users/.test(platform));
ok("…and sends nothing but a name and an address",
   /no password, hash or key/.test(platform));
ok("a store whose migration has not run yet still lists its owner",
   /contributes nobody|2>\/dev\/null \|\| true/.test(platform));
ok("the page can be written again when a member is added", /portal refresh/.test(platform));

// =============================================================================
group("Three locks, not one");
// =============================================================================
const layout = read("src/app/(admin)/layout.tsx");
ok("the dashboard layout asks who this is", /currentViewer\(\)/.test(layout));
ok("…and refuses the address with canOpenPath, not with a guess",
   /canOpenPath\(/.test(layout));
ok("…sends a stranger to sign in", /admin-login/.test(layout));
ok("…sends someone to the address they may not open to /no-permission", /no-permission/.test(layout));
ok("…and makes a first-time password the only thing they can do",
   /mustChangePassword[\s\S]{0,200}account\/password/.test(layout));
const verify = read("src/app/api/admin-auth/verify/route.ts");
ok("the edge asks the same question of a page", /canOpenPath\(viewer, asked\)/.test(verify));
ok("an action at the edge is authenticated, not section-checked", /An action is not checked here/.test(verify));
ok("…and the file says why, so nobody 'fixes' it", /Next forwards/.test(verify));
ok("the path the edge judges comes from the proxy, not the page",
   /x-forwarded-uri/.test(verify));
const middleware = read("src/middleware.ts");
ok("the layout learns the address from a header the server sets",
   /PATH_HEADER/.test(middleware) && /PATH_HEADER/.test(layout));

// =============================================================================
group("The front door lets a member in at all");
// =============================================================================
// basic_auth only ever knew the owner's password, so leaving it in front of the
// dashboard would lock out every member however well the app knew them.
const caddy = read("infra/server/Caddyfile").replace(/^\s*#.*$/gm, "");
ok("the shared password is gone from in front of the dashboard", !/basic_auth @admin/.test(caddy));
ok("the gate asks the website who this is instead", /forward_auth @admin web:3000/.test(caddy));
ok("an action is asked about too", /forward_auth @admin_action web:3000/.test(caddy));
ok("whatever X-Admin-User the client sent is thrown away first",
   /request_header -X-Admin-User/.test(caddy));
ok("…and the name comes from the gate's answer", /copy_headers X-Admin-User/.test(caddy));
ok("sign-in itself is not behind the gate",
   !/path \/admin-login/.test(caddy) && !/path \/api\/admin-auth/.test(caddy));

// =============================================================================
group("The menu hides, it does not protect");
// =============================================================================
const sidebar = read("src/components/sidebar.tsx");
ok("the sidebar filters links through sectionForPath", /sectionForPath\(/.test(sidebar));
ok("…and the filter is applied to the groups, not just written",
   /items: g\.items\.filter\(\(i\) => mayOpen\(i\.href\)\)/.test(sidebar));
ok("…and says out loud that it is not the lock", /not protect|does not protect/.test(sidebar));
ok("a group with nothing left in it disappears", /items\.length > 0/.test(sidebar));
ok("settings leaves the menu for someone who has no settings", /canSeeSettings/.test(sidebar));
const shell = read("src/components/settings-shell.tsx");
ok("users, plan and billing leave the settings menu for a non-owner",
   /OWNER_ONLY_SETTINGS/.test(shell) && /canManageUsers/.test(shell));
const sectionPage = read("src/app/(admin)/settings/[section]/page.tsx");
ok("…and the address is refused on the server as well",
   /canSeeSettingsSection\(viewer, section\)/.test(sectionPage) && /no-permission/.test(sectionPage));
const noPerm = read("src/app/no-permission/page.tsx");
ok("the refusal page is in both languages", /lang === "ar"|isAr|ar:/.test(noPerm));

// =============================================================================
group("The owner cannot lock the shop, or promote themselves");
// =============================================================================
const people = [
  { id: "o1", role: "owner", active: true },
  { id: "o2", role: "owner", active: true },
  { id: "s1", role: "staff", active: true },
];
ok("two active owners are two active owners", activeOwners(people).length === 2);
ok("a disabled owner does not count", activeOwners([{ id: "o1", role: "owner", active: false }]).length === 0);
ok("nobody changes their own role", userChangeProblem(people, "o1", "o1", { role: "admin" }) === "self_role");
ok("nobody changes their own ticks", userChangeProblem(people, "s1", "s1", { sections: ["app"] }) === "self_sections");
ok("nobody disables themselves", userChangeProblem(people, "o1", "o1", { active: false }) === "self_disable");
ok("nobody deletes themselves", userChangeProblem(people, "o1", "o1", { deleted: true }) === "self_delete");
ok("changing somebody else is fine", userChangeProblem(people, "o1", "s1", { role: "admin" }) === null);
const one = [{ id: "o1", role: "owner", active: true }, { id: "s1", role: "staff", active: true }];
ok("the last owner is not deleted", userChangeProblem(one, "s1", "o1", { deleted: true }) === "last_owner");
ok("the last owner is not disabled", userChangeProblem(one, "s1", "o1", { active: false }) === "last_owner");
ok("the last owner is not demoted", userChangeProblem(one, "s1", "o1", { role: "admin" }) === "last_owner");
ok("…but one of two owners may be", userChangeProblem(people, "o2", "o1", { role: "admin" }) === null);
ok("a member who is not there is not changed", userChangeProblem(people, "o1", "zz", { role: "admin" }) === "user_not_found");
ok("only an owner opens the users screen", /requireOwner\(\)/.test(users));
ok("every action on that screen does, not just the first",
   (users.match(/requireOwner\(\)/g) ?? []).length >= (users.match(/^export async function/gm) ?? []).length);

// =============================================================================
group("Usernames and passwords");
// =============================================================================
ok("a username is lowercased and trimmed", normalizeUsername("  Sara.M  ") === "sara.m");
ok("a short one is refused", usernameProblem("ab") === "username_short");
ok("a long one is refused", usernameProblem("a".repeat(41)) === "username_long");
ok("spaces and symbols are refused", usernameProblem("sara m") !== null && usernameProblem("sara@m") !== null);
ok("an ordinary one is fine", usernameProblem("sara.m-1") === null);
ok("a short password is refused", passwordProblem("abc12") === "password_short");
ok("letters only is refused", passwordProblem("abcdefghij") === "password_weak");
ok("digits only is refused", passwordProblem("1234567890") === "password_weak");
ok("ten with both is fine", passwordProblem("beautybar1") === null);

// =============================================================================
group("Settings sections know who owns them");
// =============================================================================
ok("a storefront page's wording belongs to the online store",
   settingsSectionOwner("page_checkout") === "online_store" && settingsSectionOwner("page_login") === "online_store");
ok("everything else belongs to settings",
   settingsSectionOwner("general") === "settings" && settingsSectionOwner("billing") === "settings");
const onlineStoreOnly = viewer("staff", ["online_store"], { id: "w1" });
ok("someone who runs the online store may edit a page's wording",
   canWriteSettingsSection(onlineStoreOnly, "page_checkout"));
ok("…but not the shop's general settings", !canWriteSettingsSection(onlineStoreOnly, "general"));
ok("an admin writes general settings", canWriteSettingsSection(ADMIN_V, "general"));
ok("an admin does not write billing", !canWriteSettingsSection(ADMIN_V, "billing"));
ok("the owner does", canWriteSettingsSection(OWNER, "billing"));
ok("a view-only member writes nothing, whoever owns it",
   !canWriteSettingsSection(viewer("limited", ["settings", "online_store"]), "general")
   && !canWriteSettingsSection(viewer("limited", ["settings", "online_store"]), "page_checkout"));

// =============================================================================
group("The two-factor toggle that did nothing is gone");
// =============================================================================
const settingsLib = read("src/lib/settings.ts");
ok("require_2fa is no longer offered", !/require_2fa/.test(settingsLib));
ok("the users card goes to the users screen instead", /href: "\/settings\/users"/.test(settingsLib));
ok("nothing anywhere still reads it",
   !fs.readdirSync(path.join(REPO, "src/lib"), { withFileTypes: true })
     .filter((e) => e.isFile())
     .some((e) => /require_2fa/.test(fs.readFileSync(path.join(REPO, "src/lib", e.name), "utf8"))));

// =============================================================================
group("Existing members keep their place");
// =============================================================================
ok("a member with no password simply cannot sign in yet",
   /password_hash text/.test(migration) && /no_password/.test(staffAuth));
ok("the migration seeds nobody and sets no password",
   !/insert into public\.app_users[\s\S]{0,200}password_hash\s*\)/.test(migration));
ok("a new member must change the password they were given",
   /must_change_password boolean not null default true/.test(migration));
ok("…and the dashboard sends them there before anything else",
   /mustChangePassword/.test(layout));
ok("the owner's own login is left alone",
   /envOwner|environment/.test(guard) && /ADMIN_GATE_USER/.test(read("src/lib/admin-session.ts")));
ok("courier and customer sign-in are untouched",
   !/courier/i.test(login) && !/customer/i.test(login));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
