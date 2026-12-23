/**
 * Who may open which part of the dashboard, and who may only look at it.
 *
 * Every rule lives here, as plain functions over plain data, so that the
 * screen and the server cannot disagree about what is allowed: the sidebar
 * hides a section by asking `canSee`, and the server refuses it by asking the
 * same function. A rule that exists in two places is a rule that will be true
 * in one of them.
 *
 * Nothing in this file imports anything, so the check script loads it straight
 * through the TypeScript transpiler and tests the rules themselves rather than
 * a copy of them.
 *
 * DENY BY DEFAULT is the whole design. `sectionForPath` returns null for a
 * path it does not recognise, and null is a refusal, not a shrug — a page
 * added next month is closed to everyone but the owner until somebody maps
 * it, and `check:permissions` fails the build until somebody does.
 */

// =============================================================================
// Roles
// =============================================================================

export type Role = "owner" | "admin" | "staff" | "limited";

export const ROLES: Role[] = ["owner", "admin", "staff", "limited"];

export const ROLE_LABELS: Record<Role, { ar: string; en: string }> = {
  owner: { ar: "مالك", en: "Owner" },
  admin: { ar: "مدير", en: "Admin" },
  staff: { ar: "موظف", en: "Staff" },
  limited: { ar: "محدود", en: "Limited" },
};

export const ROLE_HINTS: Record<Role, { ar: string; en: string }> = {
  owner: {
    ar: "كل شيء، وهو الدور الوحيد الذي يدير المستخدمين والاشتراك والفواتير.",
    en: "Everything, and the only role that can manage users, plan and billing.",
  },
  admin: {
    ar: "كل شيء ما عدا إدارة المستخدمين والاشتراك والفواتير.",
    en: "Everything except managing users, plan and billing.",
  },
  staff: {
    ar: "الأقسام المحددة له فقط، مع إمكانية التعديل.",
    en: "Only the ticked sections, and can make changes in them.",
  },
  limited: {
    ar: "نفس أقسام الموظف، لكن للاطلاع فقط — لا يستطيع الحفظ.",
    en: "The same sections as staff, but view only — cannot save anything.",
  },
};

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as string[]).includes(v);
}

// =============================================================================
// Sections
// =============================================================================

/**
 * The twelve parts of the dashboard a member can be given.
 *
 * Coarser than the menu on purpose. "Orders" is orders, drafts and returns
 * together because they are one job: a person who may refund an order can
 * already undo the sale, so a separate tick for returns would be a tick that
 * looks like a boundary and is not one.
 */
export type Section =
  | "orders"
  | "products"
  | "customers"
  | "couriers"
  | "marketing"
  | "loyalty"
  | "online_store"
  | "app"
  | "channels"
  | "analytics"
  | "accounting"
  | "settings";

export const SECTIONS: Section[] = [
  "orders",
  "products",
  "customers",
  "couriers",
  "marketing",
  "loyalty",
  "online_store",
  "app",
  "channels",
  "analytics",
  "accounting",
  "settings",
];

export const SECTION_LABELS: Record<Section, { ar: string; en: string }> = {
  orders: { ar: "الطلبات", en: "Orders" },
  products: { ar: "المنتجات والمخزون", en: "Products and inventory" },
  customers: { ar: "العملاء", en: "Customers" },
  couriers: { ar: "المناديب", en: "Couriers" },
  marketing: { ar: "التسويق", en: "Marketing" },
  loyalty: { ar: "الولاء", en: "Loyalty" },
  online_store: { ar: "المتجر الإلكتروني", en: "Online store" },
  app: { ar: "التطبيق", en: "App" },
  channels: { ar: "قنوات البيع", en: "Sales channels" },
  analytics: { ar: "التحليلات", en: "Analytics" },
  accounting: { ar: "الحسابات", en: "Accounting" },
  settings: { ar: "الإعدادات", en: "Settings" },
};

export const SECTION_HINTS: Record<Section, { ar: string; en: string }> = {
  orders: { ar: "الطلبات والمسودات والمرتجعات", en: "Orders, drafts and returns" },
  products: { ar: "المنتجات والمجموعات والمخزون وبطاقات الهدايا", en: "Products, collections, inventory and gift cards" },
  customers: { ar: "العملاء والرسائل والطلبات الخاصة والتقييمات", en: "Customers, inbox, requests and reviews" },
  couriers: { ar: "المناديب ولوحة التوزيع", en: "Couriers and the dispatch board" },
  marketing: { ar: "الحملات والخصومات والبريد والتنبيهات", en: "Campaigns, discounts, email and nudges" },
  loyalty: { ar: "برنامج الولاء وأعضاؤه", en: "The loyalty programme and its members" },
  online_store: { ar: "القوالب والصفحات والمدونة والقوائم و SEO", en: "Themes, pages, blog, menus and SEO" },
  app: { ar: "التطبيق ومظاهره وإشعاراته والبث", en: "The app, its themes, notifications and lives" },
  channels: { ar: "فيسبوك وإنستجرام", en: "Facebook and Instagram" },
  analytics: { ar: "التقارير والزوار", en: "Reports and visitors" },
  accounting: { ar: "الحسابات والمدفوعات", en: "Accounting and payments" },
  settings: { ar: "إعدادات المتجر", en: "Store settings" },
};

/** What a new staff or limited member gets when nobody ticks anything. */
export const DEFAULT_STAFF_SECTIONS: Section[] = ["orders", "customers"];

export function isSection(v: unknown): v is Section {
  return typeof v === "string" && (SECTIONS as string[]).includes(v);
}

/** Whatever came out of the database, as a clean list in a fixed order. */
export function normalizeSections(raw: unknown): Section[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set(list.filter(isSection));
  return SECTIONS.filter((s) => seen.has(s));
}

// =============================================================================
// The viewer
// =============================================================================

export type Viewer = {
  /** The row id, or "" for the owner who signs in from the environment. */
  id: string;
  username: string;
  name: string;
  role: Role;
  /** As stored. Meaningless for owner and admin, who get everything. */
  sections: Section[];
  mustChangePassword: boolean;
};

/**
 * Everything this person may open.
 *
 * Owner and admin get the whole list rather than a stored copy of it, so a
 * section added later is theirs on the day it ships instead of on the day
 * somebody remembers to tick it for them.
 */
export function allowedSections(v: Viewer | null): Section[] {
  if (!v) return [];
  if (v.role === "owner" || v.role === "admin") return [...SECTIONS];
  return normalizeSections(v.sections);
}

export function canSee(v: Viewer | null, section: Section | "home" | null): boolean {
  if (!v) return false;
  // Overview and the handful of pages every signed-in person needs. They have
  // to land somewhere, and "signed in with nowhere to go" is not a state worth
  // building.
  if (section === "home") return true;
  if (!section) return false;
  return allowedSections(v).includes(section);
}

/**
 * May this person change something here?
 *
 * The one difference between staff and limited. Limited can read every section
 * ticked for them and write in none of them, which is what "view only" has to
 * mean to be worth offering at all.
 */
export function canWrite(v: Viewer | null, section: Section | "home" | null): boolean {
  if (!v || v.role === "limited") return false;
  if (section === "home") return true;
  return canSee(v, section);
}

/** Only the owner manages users. An admin who could would be an owner. */
export function canManageUsers(v: Viewer | null): boolean {
  return !!v && v.role === "owner";
}

/**
 * Settings has three rooms an admin may not enter.
 *
 * Users is where roles are handed out, and plan and billing are where the
 * money is. Everything else under Settings is the shop's own configuration,
 * which an admin runs.
 */
export const OWNER_ONLY_SETTINGS = ["users", "plan", "billing"];

export function canSeeSettingsSection(v: Viewer | null, key: string): boolean {
  if (!canSee(v, "settings")) return false;
  if (OWNER_ONLY_SETTINGS.includes(String(key))) return canManageUsers(v);
  return true;
}

/**
 * Which section owns a settings key when it is written.
 *
 * Nearly all of them are Settings. The exception is the wording of a
 * storefront page — `page_login`, `page_checkout` and the rest — which is
 * edited from Online store > Pages, beside the page it belongs to, and is
 * only stored in `store_settings` because that is where the shop's text
 * lives. Someone who runs the online store may write those words without
 * being handed the whole of Settings.
 */
export function settingsSectionOwner(key: string): Section {
  return String(key).startsWith("page_") ? "online_store" : "settings";
}

export function canWriteSettingsSection(v: Viewer | null, key: string): boolean {
  const owner = settingsSectionOwner(key);
  if (owner === "online_store") return canWrite(v, "online_store");
  if (OWNER_ONLY_SETTINGS.includes(String(key))) return canManageUsers(v) && canWrite(v, "settings");
  return canWrite(v, "settings");
}

// =============================================================================
// Paths
// =============================================================================

/**
 * The first segment of every dashboard address, and the section it belongs to.
 *
 * Coarse on purpose: one entry per top-level route folder, so that a new page
 * inside an existing folder is covered the day it is added, and a new folder
 * is refused until it appears here. `check:permissions` reads the folder list
 * off disk and fails when one is missing, which is what keeps this honest.
 */
export const PATH_SECTIONS: Record<string, Section | "home"> = {
  // Everyone who is signed in
  "": "home",
  dashboard: "home",

  // Orders, drafts and returns are one job
  orders: "orders",
  "draft-orders": "orders",
  returns: "orders",

  products: "products",
  collections: "products",
  inventory: "products",
  "gift-cards": "products",

  customers: "customers",
  inbox: "customers",
  requests: "customers",
  reviews: "customers",

  couriers: "couriers",
  "courier-system": "couriers",

  marketing: "marketing",
  discounts: "marketing",
  nudges: "marketing",
  email: "marketing",

  loyalty: "loyalty",

  "online-store": "online_store",
  pages: "online_store",
  blog: "online_store",
  navigation: "online_store",
  content: "online_store",
  seo: "online_store",

  app: "app",
  "app-preview": "app",
  lives: "app",

  channels: "channels",

  analytics: "analytics",

  accounting: "accounting",
  payments: "accounting",

  settings: "settings",
};

/**
 * Pages that are not part of any section.
 *
 * Signing in, signing out, being told you may not open something, and changing
 * your own password. Gating these would lock a member out of the very screen
 * that unlocks them.
 */
export const ALWAYS_ALLOWED = [
  "/admin-login",
  "/logout",
  "/no-permission",
  "/account",
  "/api/admin-auth",
];

export function isAlwaysAllowedPath(path: string): boolean {
  const p = cleanPath(path);
  return ALWAYS_ALLOWED.some((a) => p === a || p.startsWith(`${a}/`) || p.startsWith(`${a}?`));
}

function cleanPath(raw: string): string {
  let p = String(raw ?? "").trim();
  const q = p.search(/[?#]/);
  if (q >= 0) p = p.slice(0, q);
  if (!p.startsWith("/")) p = `/${p}`;
  // "//evil.com" is a path to a browser and a host to a parser. Collapse it.
  p = p.replace(/\/{2,}/g, "/");
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

/**
 * Which section an address belongs to, or null when nothing claims it.
 *
 * null is the refusal. A caller that treats it as "no restriction" has undone
 * the entire feature, which is why this returns null rather than a section and
 * why the tests say so out loud.
 */
export function sectionForPath(path: string): Section | "home" | null {
  const p = cleanPath(path);
  if (p === "/") return "home";
  const first = p.slice(1).split("/")[0];
  const found = PATH_SECTIONS[first];
  return found ?? null;
}

/** May this person open this address? */
export function canOpenPath(v: Viewer | null, path: string): boolean {
  if (isAlwaysAllowedPath(path)) return true;
  if (!v) return false;
  const section = sectionForPath(path);
  // Settings has rooms inside it that an admin may not enter.
  if (section === "settings") {
    const key = cleanPath(path).split("/")[2] ?? "";
    if (key) return canSeeSettingsSection(v, key);
  }
  return canSee(v, section);
}

// =============================================================================
// Usernames and passwords
// =============================================================================

/** Lower-case, no spaces: what the shared sign-in page has to be able to map. */
export function normalizeUsername(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .slice(0, 40);
}

export function usernameProblem(raw: string): string | null {
  // Judged on what was typed, not on what normalizeUsername would make of it.
  // That function strips spaces and cuts at 40 so a sign-in survives a phone
  // keyboard's trailing space; running the owner's new username through it
  // first would quietly turn "sara m" into "saram" and accept a name forty
  // characters longer than the one they chose. Here, both are refused out loud.
  const u = String(raw ?? "").trim().toLowerCase();
  if (u.length < 3) return "username_short";
  if (u.length > 40) return "username_long";
  // Letters, digits, dot, dash, underscore. The portal builds a Caddy map from
  // these and a store address from the match, so anything that could be read
  // as punctuation there has no business being in one.
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(u)) return "username_chars";
  return null;
}

/**
 * Long rather than clever.
 *
 * Ten characters with a letter and a digit. A rule that demands a symbol and a
 * capital gets written on a sticky note under the keyboard, which is a worse
 * outcome than a slightly shorter password nobody needs to write down.
 */
export function passwordProblem(raw: string): string | null {
  const p = String(raw ?? "");
  if (p.length < 10) return "password_short";
  if (p.length > 200) return "password_long";
  if (!/[a-zA-Z]/.test(p) || !/[0-9]/.test(p)) return "password_weak";
  return null;
}

// =============================================================================
// Rules about users themselves
// =============================================================================

export type UserRow = {
  id: string;
  username: string;
  role: Role;
  active: boolean;
};

/** The owners who can still sign in — the ones that keep the shop reachable. */
export function activeOwners(users: UserRow[]): UserRow[] {
  return (Array.isArray(users) ? users : []).filter((u) => u.role === "owner" && u.active);
}

/**
 * Why a change to a member must be refused, or null.
 *
 * Two rules, and both exist because the shop has to stay reachable:
 *
 *   - the last owner cannot be deleted, disabled or demoted, or nobody can
 *     ever hand out a role again;
 *   - nobody can change their own role or their own sections, or every
 *     restriction is one click from being lifted by the person it restricts.
 *
 * `actorId` is the person doing it, `targetId` the person it is done to. The
 * env owner has no row and therefore no id, which is also why it is never the
 * target of one of these.
 */
export function userChangeProblem(
  users: UserRow[],
  actorId: string,
  targetId: string,
  change: { role?: Role; active?: boolean; sections?: Section[]; deleted?: boolean },
): string | null {
  const target = (Array.isArray(users) ? users : []).find((u) => u.id === targetId);
  if (!target) return "user_not_found";

  const self = actorId !== "" && actorId === targetId;
  if (self && change.role !== undefined && change.role !== target.role) return "self_role";
  if (self && change.sections !== undefined) return "self_sections";
  if (self && change.active === false) return "self_disable";
  if (self && change.deleted) return "self_delete";

  const losesOwner =
    target.role === "owner" &&
    (change.deleted === true || change.active === false || (change.role !== undefined && change.role !== "owner"));
  if (losesOwner && activeOwners(users).filter((u) => u.id !== targetId).length === 0) {
    return "last_owner";
  }
  return null;
}

/**
 * The sections a member actually gets when they are saved.
 *
 * Owner and admin are stored with none, because storing a copy of "everything"
 * is storing something that goes stale. Staff and limited with nothing ticked
 * get the default rather than nothing at all: a member who can open no part of
 * the dashboard is a support call, not a security posture.
 */
export function sectionsForSave(role: Role, wanted: unknown): Section[] {
  if (role === "owner" || role === "admin") return [];
  const picked = normalizeSections(wanted);
  return picked.length ? picked : [...DEFAULT_STAFF_SECTIONS];
}
