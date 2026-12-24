// More than one app, and more than one theme in each.
//
// Nothing has ever tested the app theme — it was one row with one editor, and
// the editor was the test. Two levels is a different thing: there is now a
// question on every storefront request ("which app is this?") whose wrong
// answer is one brand's customers seeing another brand's shop, and a question
// on every delete ("is this the last one?") whose wrong answer is an app with
// no theme to read.
//
// The rules themselves are in src/lib/app-brands.ts, which imports nothing, so
// they are loaded and called here rather than described. The parts that cannot
// be pure — the guards, the fallbacks, the wiring — are asserted against the
// source text, which is weaker and still catches the failure that matters:
// somebody deleting the line.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const brandsSrc = read("src/lib/app-brands.ts");
const js = ts.transpileModule(brandsSrc, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const {
  brandSlug,
  resolveBrand,
  liveThemeOf,
  canDeleteBrand,
  canDeleteTheme,
  duplicateName,
  newBrandName,
  normalizeBundleId,
  isBadBundleId,
} = await import("data:text/javascript;base64," + Buffer.from(js, "utf8").toString("base64"));

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log("  ok   " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + (extra ? "  -> " + extra : ""));
  }
};

const brand = (id, over = {}) => ({
  id,
  name: id,
  bundleId: null,
  isDefault: false,
  ...over,
});
const theme = (id, appId, over = {}) => ({ id, appId, name: id, isLive: false, ...over });

// ---- which app is asking ---------------------------------------------------
// This is the one that decides what a phone sees, so it is first and it is the
// longest. Every wrong answer here is visible to a customer.
{
  const a = brand("a", { isDefault: true });
  const b = brand("b");
  const list = [a, b];

  ok("the app that was named", resolveBrand(list, "b")?.id === "b");
  ok("NO id means the default app, not nothing",
     resolveBrand(list, null)?.id === "a", JSON.stringify(resolveBrand(list, null)));
  ok("an empty id means the default app", resolveBrand(list, "")?.id === "a");
  ok("whitespace is not an id", resolveBrand(list, "   ")?.id === "a");
  ok("an id nobody recognises means the default app, not nothing",
     resolveBrand(list, "deleted-brand")?.id === "a");

  // Every build generated before x-app-id existed sends no id at all. If that
  // ever resolves to null the installed apps go dark, which is the single
  // worst outcome in this change.
  ok("a build from before this change still resolves to an app",
     resolveBrand(list, undefined) !== null);

  // No default flag at all: a store mid-migration, or one where the flag was
  // lost. The first app is still better than no app.
  const flagless = [brand("x"), brand("y")];
  ok("with no default flag the first app answers", resolveBrand(flagless, null)?.id === "x");
  ok("with no apps at all the answer is null, not a guess",
     resolveBrand([], null) === null && resolveBrand(null, "a") === null);

  // Order must not decide it when a flag does.
  ok("the default wins over being first",
     resolveBrand([brand("first"), brand("second", { isDefault: true })], null)?.id === "second");
}

// ---- which theme is live ---------------------------------------------------
{
  const list = [
    theme("t1", "a", { isLive: false }),
    theme("t2", "a", { isLive: true, updatedAt: "2026-01-01" }),
  ];
  ok("the live theme is found", liveThemeOf(list)?.id === "t2");
  ok("no live theme is null rather than the first draft", liveThemeOf([theme("t1", "a")]) === null);
  ok("nothing is null", liveThemeOf([]) === null && liveThemeOf(undefined) === null);

  // The trigger keeps one live per app; two means something went around it,
  // and a stable answer beats whichever the query happened to return.
  const two = [
    theme("old", "a", { isLive: true, updatedAt: "2026-01-01" }),
    theme("new", "a", { isLive: true, updatedAt: "2026-06-01" }),
  ];
  ok("two live themes answer with the newest, not the first", liveThemeOf(two)?.id === "new");
}

// ---- deleting an app -------------------------------------------------------
{
  const only = [brand("a", { isDefault: true })];
  ok("the last app cannot be deleted", canDeleteBrand(only, "a").error === "last_brand");

  const two = [brand("a", { isDefault: true }), brand("b")];
  ok("the default app cannot be deleted", canDeleteBrand(two, "a").error === "default_brand");
  ok("another app can be deleted", canDeleteBrand(two, "b").ok === true);
  ok("an app that is not there is refused, not allowed",
     canDeleteBrand(two, "nope").error === "brand_not_found");

  // The order matters: with one app that is also the default, "the only one"
  // is the more useful thing to say.
  ok("the last app says so even though it is also the default",
     canDeleteBrand(only, "a").error === "last_brand");
}

// ---- deleting a theme ------------------------------------------------------
{
  const mine = [theme("live", "a", { isLive: true }), theme("draft", "a")];
  ok("the live theme cannot be deleted", canDeleteTheme(mine, "live").error === "live_theme");
  ok("a draft can be deleted", canDeleteTheme(mine, "draft").ok === true);
  ok("an app's only theme cannot be deleted",
     canDeleteTheme([theme("solo", "a", { isLive: true })], "solo").error === "last_theme");
  ok("a theme that is not there is refused",
     canDeleteTheme(mine, "nope").error === "theme_not_found");

  // The list passed in holds every app's themes. Another app's rows must not
  // make this one look deletable.
  const across = [
    theme("solo", "a", { isLive: false }),
    theme("x", "b"),
    theme("y", "b"),
  ];
  ok("another app's themes do not make this app's only theme deletable",
     canDeleteTheme(across, "solo").error === "last_theme");
}

// ---- names -----------------------------------------------------------------
{
  ok("a copy is named for what it copied", duplicateName(["Default"], "Default") === "Default (copy)");
  ok("a second copy does not collide",
     duplicateName(["Default", "Default (copy)"], "Default") === "Default (copy 2)");
  ok("case does not defeat the collision check",
     duplicateName(["default (copy)"], "Default") === "Default (copy 2)");
  ok("a copy of nothing still has a name", duplicateName([], "") === "Theme (copy)");

  ok("a new app keeps the name asked for", newBrandName(["BeautyBar"], "Second brand") === "Second brand");
  ok("a new app with a taken name is numbered",
     newBrandName(["Second brand"], "Second brand") === "Second brand 2");
  ok("a new app with no name has one", newBrandName([], null) === "New app");

  ok("a slug is usable in a URL and an Android id", brandSlug("Beauty Bar!") === "beauty-bar");
  ok("an Arabic-only name still slugs to something", brandSlug("بيوتي بار") === "app");
  ok("a slug is never empty", brandSlug("") === "app" && brandSlug("---") === "app");
}

// ---- the bundle id ---------------------------------------------------------
// The one value in a generated project that can never be changed after the app
// is published. A near-miss saved here is a near-miss in the stores forever.
{
  ok("a real bundle id is kept", normalizeBundleId("com.beautybar.app") === "com.beautybar.app");
  ok("four parts are fine", normalizeBundleId("com.eg.beautybar.app") === "com.eg.beautybar.app");
  ok("empty means 'derive one', not an error", normalizeBundleId("") === null);
  ok("two parts is not enough", normalizeBundleId("com.beautybar") === null);
  ok("a hyphen is refused — Android will not take it",
     normalizeBundleId("com.beauty-bar.app") === null);
  ok("a part starting with a digit is refused", normalizeBundleId("com.1bar.app") === null);
  ok("a trailing dot is refused", normalizeBundleId("com.beautybar.app.") === null);
  ok("spaces are refused", normalizeBundleId("com.beauty bar.app") === null);

  // The difference that matters on screen: nothing typed is fine, something
  // typed that cannot work must be said out loud.
  ok("nothing typed is not a complaint", isBadBundleId("") === false && isBadBundleId(null) === false);
  ok("a near-miss IS a complaint", isBadBundleId("com.beautybar") === true);
  ok("a good id is not a complaint", isBadBundleId("com.beautybar.app") === false);
}

// ---- the parts that are not pure -------------------------------------------
const service = read("src/lib/app-theme-service.ts");
const request = read("src/lib/app-theme-request.ts");
const listActions = read("src/app/(admin)/app/themes/actions.ts");
const editorActions = read("src/app/(admin)/app/theme/actions.ts");
const editor = read("src/app/(admin)/app/theme/theme-editor.tsx");
const codegen = read("src/lib/app-theme-codegen.ts");
const project = read("src/lib/app-project-files.ts");
const guard = read("src/lib/admin-guard.ts");
const migration = read("supabase/migrations/0094_app_brands.sql");
const probe = read("scripts/migration-test/0094/after.sql");

// Every one of these is a POST endpoint whose id ships in the public bundle,
// so the button being hidden is not a rule. One of them deletes an app.
{
  const names = [...listActions.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
  ok("the themes screen has actions to check", names.length >= 10, names.join(","));
  /*
   * One function's body, and not a word of the next one's.
   *
   * A fixed window of characters was the first version of this and it passed
   * while the guard was deleted: the window ran past the end of the short
   * function into the next one, which had a requireAdmin() of its own. So the
   * body ends where the next export begins.
   */
  const bodyOf = (src, name) => {
    const at = src.indexOf(`export async function ${name}`);
    if (at < 0) return "";
    const next = src.indexOf("export async function ", at + 1);
    return src.slice(at, next < 0 ? src.length : next);
  };

  const unguarded = names.filter((n) => !/await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(bodyOf(listActions, n)));
  ok("EVERY action on the themes screen guards on requireAdmin()",
     unguarded.length === 0, "unguarded: " + unguarded.join(", "));

  const editorNames = [...editorActions.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
  const editorUnguarded = editorNames.filter(
    (n) => !/await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(bodyOf(editorActions, n)),
  );
  ok("so does every action on the editor", editorUnguarded.length === 0,
     "unguarded: " + editorUnguarded.join(", "));

  // The refusals are decided in one place and applied in the service, so the
  // screen and the endpoint cannot disagree about what is allowed.
  ok("deleting an app is refused in the service, not only on screen",
     /canDeleteBrand\(/.test(service));
  ok("deleting a theme is refused in the service, not only on screen",
     /canDeleteTheme\(/.test(service));
}

// A phone that sends no id must get the default app. This is the fallback that
// keeps every build already installed working.
{
  /*
   * The call, not the word.
   *
   * `/x-app-id/` was the first version of this and it passed with the header
   * read deleted, because the comment above it says "x-app-id" too. A test
   * that a comment can satisfy is not a test.
   */
  ok("the storefront reads the header a generated project sends",
     /request\.headers\.get\("x-app-id"\)/.test(request));
  ok("and the query parameter the browser preview sends",
     /searchParams\.get\("app"\)/.test(request));
  ok("an id that is not there is null, and null means the default app",
     /return null/.test(request) && /resolveBrand\(brands, appId\)/.test(service));

  for (const [name, file] of [
    ["app-theme", "src/app/api/storefront/app-theme/route.ts"],
    ["theme", "src/app/api/storefront/theme/route.ts"],
    ["home", "src/app/api/storefront/home/route.ts"],
  ]) {
    const src = read(file);
    ok(`/${name} answers for the app that asked`, /themeForRequest\(request\)/.test(src));
    ok(`/${name} does not read the theme its own way`, !/getAppTheme\(/.test(src));
  }

  // getAppTheme's signature is the fallback: an optional id, resolved through
  // resolveBrand rather than used as a key.
  ok("getAppTheme takes an optional app id",
     /export async function getAppTheme\(appId\?: string \| null\)/.test(service));
  ok("the theme cache is keyed by the RESOLVED app, never by what arrived",
     /themeCache\.set\(key,/.test(service) && /const key = brand\?\.id \?\? "default"/.test(service));
}

// A draft is an unannounced campaign. Guessing a row id is unlikely, and
// unlikely is not a permission.
{
  ok("a named theme is honoured only for the dashboard",
     /if \(draft && \(await isAdminRequest\(\)\)\)/.test(request));
  ok("the draft gate is the same guard as everything else, in admin-guard",
     /export async function isAdminRequest/.test(guard));
  ok("the guard refuses on Vercel, like requireAdmin",
     /isAdminRequest[\s\S]{0,200}process\.env\.VERCEL/.test(guard));
  ok("a shopper naming a draft gets the live theme rather than an error",
     /return getAppTheme\(askedAppId\(request\)\)/.test(request));
}

// Two versions of the dashboard can be open at once, and a store can be a
// deploy ahead of its database. Both were already handled; neither may be lost
// to this change.
{
  ok("carryForward is still on the save path", /carryForward\(clean, existing\)/.test(service));
  ok("carryForward still puts back blocks this build cannot name",
     /known\.has\(type\)/.test(service));
  ok("an unapplied migration still falls back rather than going dark",
     /function missingColumn/.test(service) && /PRE_0026_COLUMNS/.test(service));
  // The expression, not the name: declaring LEGACY_BRAND and never falling
  // back to it is a store whose app has no theme to read.
  ok("a store without app_brands still has one app",
     /list\.length \? list : \[LEGACY_BRAND\]/.test(service) && /notMigrated\(/.test(service));
  // A dropped connection is not a store with one app. Remembering the
  // fallback through a blip would answer a second brand's phones with the
  // first brand's theme for a whole minute.
  ok("a blip is not cached as 'this store has one app'",
     /if \(error && !notMigrated\(error\)\) return \[LEGACY_BRAND\];/.test(service));
  ok("a store with no saved blocks is still seeded from the website",
     /seedFromWebsite\(/.test(service));
}

// The editor is 4.5k lines and was deliberately not moved. What it must do is
// carry the theme id through both ends: load it and save it.
{
  ok("the editor takes which theme to edit", /function ThemeEditor\(\{ themeId \}/.test(editor));
  ok("the editor loads the theme it was given", /loadThemeEditor\(themeId\)/.test(editor));
  ok("and saves to the row the server resolved, not to a fixed one",
     /saveTheme\(normalizeTheme\(draft\), data\?\.themeId \?\? themeId\)/.test(editor));
  ok("a different ?theme= is a different load", /\}, \[themeId\]\);/.test(editor));
  ok("the editor's page reads ?theme=", /searchParams/.test(read("src/app/(admin)/app/theme/page.tsx")));
  ok("saving with no id writes what loading with no id opened",
     /saveAppTheme\(\s*theme: AppTheme,\s*themeId\?: string \| null,/.test(service));
}

// A generated project says which app it is, and carries its own bundle id.
{
  ok("the generated client sends the app id", /"x-app-id": APP_ID/.test(codegen));
  ok("an app with no id generates no header rather than an empty one",
     /\.\.\.\(APP_ID \? \{ "x-app-id": APP_ID \} : \{\}\)/.test(codegen));
  ok("generateApp takes which app it is building", /app\?: AppIdentity,/.test(codegen));
  ok("app.json carries the brand's own bundle id when there is one",
     /app\?\.bundleId\?\.trim\(\) \|\| bundleId\(theme\.settings\.storeName\)/.test(project));
  ok("and derives one as before when there is not", /function bundleId\(name: string\)/.test(project));
  ok("the zip is named for the app, so two brands' downloads differ",
     /brandSlug\(brand\?\.name \|\| theme\.settings\.storeName/.test(editorActions));
}

// ---- 0094 itself -----------------------------------------------------------
// The file, not the database: there is no psql on the machine this runs on.
// test:migration -- 0094 is what actually applies it.
{
  ok("0094 is wrapped in begin/commit",
     /^begin;/m.test(migration) && /^commit;/m.test(migration));
  ok("0094 is additive and re-runnable",
     (migration.match(/if not exists/g) ?? []).length >= 5);

  // The whole difference from 0003's trigger, which clears EVERY other row.
  const live = migration.slice(
    migration.indexOf("create or replace function public.app_theme_single_live"),
  );
  const body = live.slice(0, live.indexOf("drop trigger"));
  ok("one live theme per APP, not one live theme in the store",
     /app_id = new\.app_id/.test(body), body.slice(0, 200));
  ok("the trigger fires on insert as well as update",
     /before insert or update of is_live on public\.app_theme/.test(migration));

  ok("deleting an app takes its themes", /on delete cascade/.test(migration));
  ok("a second theme gets an id of its own",
     /alter column id set default gen_random_uuid\(\)::text/.test(migration));
  ok("the store's existing row becomes the first app's live theme",
     /set is_live = true/.test(migration) && /app_id = 'default'/.test(migration));
  ok("app_brands is RLS-on with no policies",
     /enable row level security/.test(migration) &&
       !/create policy[\s\S]*app_brands/.test(migration));
  ok("the REVOKE is written and said not to be the half that lasts",
     /revoke all on table public\.app_brands/.test(migration) &&
       /02-after-restore/.test(migration));
  ok("the dashboard can still write themes after the lock-down",
     /grant select, insert, update, delete on table public\.app_theme to service_role/.test(migration));

  // The self-test must roll back, and both halves of the sentinel have to
  // agree or the migration fails on apply instead of rolling back.
  const sentinels = [...migration.matchAll(/__0094_rollback__/g)].length;
  ok("0094's self-test rolls back, and both halves of the sentinel match",
     sentinels === 2, "found " + sentinels);
  const probeSentinels = [...probe.matchAll(/__after_0094_rollback__/g)].length;
  ok("the probe rolls back too", probeSentinels === 4, "found " + probeSentinels);

  // The probe's reason for existing: the self-test runs as the owner.
  ok("the probe tries the roles the app actually connects as",
     /set local role anon/.test(probe) && /set local role service_role/.test(probe));
  ok("the probe checks the negative case — one app publishing, another unaffected",
     /unpublished another app/.test(probe));
  ok("the probe checks the triggers are attached, not merely written",
     /from pg_trigger/.test(probe));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
