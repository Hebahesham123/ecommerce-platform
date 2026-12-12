// Customer segmentation: a small rule engine over the real audience.
// Pure + client-safe so both the Audiences UI and the campaign flow can filter
// the same way. The audience itself is loaded server-side (audience-actions).

export type AudienceCustomer = {
  phone: string;
  name: string;
  email: string | null;
  governorate: string | null;
  birthday: string | null;
  ordersCount: number;
  totalSpent: number;
  lastOrderDate: string | null;
  firstOrderDate: string | null;
  /** Filled by the server where known; absent on older callers. */
  city?: string | null;
  /** When the customer record was created (ISO). */
  createdAt?: string | null;
  /** Beauty Bar Society level (discovery, curated, insider, icon, muse). */
  loyaltyLevel?: string | null;
  /** False when the address unsubscribed or bounced (email_suppressions). */
  emailSubscribed?: boolean;
};

export type RuleField =
  | "totalSpent"
  | "ordersCount"
  | "lastOrderDays" // days since last order
  | "governorate"
  | "hasEmail"
  // Added with Customers → Segments (Shopify's customer filters):
  | "avgOrder" // average order value
  | "firstOrderDays" // days since first order
  | "customerSinceDays" // days since the customer record was created
  | "city"
  | "loyaltyLevel"
  | "emailSubscribed"
  | "birthdayMonth"; // 1–12, or 0 for "this month"

export type RuleOp = "gte" | "lte" | "is" | "not";

export type SegmentRule = {
  field: RuleField;
  op: RuleOp;
  value: string | number | boolean;
};

export type Segment = {
  id: string;
  name: string;
  match: "all" | "any";
  rules: SegmentRule[];
  updatedAt: number;
};

export const FIELD_LABELS: Record<RuleField, string> = {
  totalSpent: "Total spent (EGP)",
  ordersCount: "Number of orders",
  lastOrderDays: "Days since last order",
  governorate: "Governorate",
  hasEmail: "Has email",
  avgOrder: "Average order (EGP)",
  firstOrderDays: "Days since first order",
  customerSinceDays: "Days as a customer",
  city: "City",
  loyaltyLevel: "Loyalty level",
  emailSubscribed: "Subscribed to email",
  birthdayMonth: "Birthday month",
};

export const FIELD_LABELS_AR: Record<RuleField, string> = {
  totalSpent: "إجمالي الإنفاق (ج.م)",
  ordersCount: "عدد الطلبات",
  lastOrderDays: "أيام منذ آخر طلب",
  governorate: "المحافظة",
  hasEmail: "لديه بريد إلكتروني",
  avgOrder: "متوسط الطلب (ج.م)",
  firstOrderDays: "أيام منذ أول طلب",
  customerSinceDays: "أيام منذ التسجيل",
  city: "المدينة",
  loyaltyLevel: "مستوى الولاء",
  emailSubscribed: "مشترك في البريد",
  birthdayMonth: "شهر عيد الميلاد",
};

/** How each field is compared and entered. */
export const FIELD_KIND: Record<RuleField, "number" | "text" | "bool" | "level" | "month"> = {
  totalSpent: "number",
  ordersCount: "number",
  lastOrderDays: "number",
  avgOrder: "number",
  firstOrderDays: "number",
  customerSinceDays: "number",
  governorate: "text",
  city: "text",
  hasEmail: "bool",
  emailSubscribed: "bool",
  loyaltyLevel: "level",
  birthdayMonth: "month",
};

export const LOYALTY_LEVELS = ["discovery", "curated", "insider", "icon", "muse"] as const;

function daysSince(date: string | null | undefined): number {
  if (!date) return Infinity;
  const t = new Date(date.length <= 10 ? date + "T00:00:00" : date).getTime();
  if (!Number.isFinite(t)) return Infinity;
  return Math.floor((Date.now() - t) / 86_400_000);
}

const cmp = (v: number, r: SegmentRule) =>
  r.op === "lte" ? v <= Number(r.value) : r.op === "is" ? v === Number(r.value) : r.op === "not" ? v !== Number(r.value) : v >= Number(r.value);
const same = (a: string | null | undefined, b: unknown) => (a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

export function evalRule(c: AudienceCustomer, r: SegmentRule): boolean {
  switch (r.field) {
    case "avgOrder":
      return cmp(c.ordersCount > 0 ? c.totalSpent / c.ordersCount : 0, r);
    case "firstOrderDays":
      return cmp(daysSince(c.firstOrderDate), r);
    case "customerSinceDays":
      return cmp(daysSince(c.createdAt ?? c.firstOrderDate), r);
    case "city":
      return r.op === "not" ? !same(c.city, r.value) : same(c.city, r.value);
    case "loyaltyLevel":
      return r.op === "not" ? !same(c.loyaltyLevel, r.value) : same(c.loyaltyLevel, r.value);
    case "emailSubscribed":
      return Boolean(c.email && c.emailSubscribed !== false) === Boolean(r.value);
    case "birthdayMonth": {
      if (!c.birthday) return false;
      const m = Number(String(c.birthday).slice(5, 7));
      const want = Number(r.value) || new Date().getMonth() + 1;
      return r.op === "not" ? m !== want : m === want;
    }
    case "totalSpent":
      return cmp(c.totalSpent, r);
    case "ordersCount":
      return cmp(c.ordersCount, r);
    case "lastOrderDays":
      return cmp(daysSince(c.lastOrderDate), r);
    case "governorate":
      return r.op === "not" ? !same(c.governorate, r.value) : same(c.governorate, r.value);
    case "hasEmail":
      return Boolean(c.email) === Boolean(r.value);
    default:
      return true;
  }
}

export function matchesSegment(c: AudienceCustomer, seg: Pick<Segment, "match" | "rules">): boolean {
  if (!seg.rules.length) return true;
  return seg.match === "all"
    ? seg.rules.every((r) => evalRule(c, r))
    : seg.rules.some((r) => evalRule(c, r));
}

export function filterAudience(audience: AudienceCustomer[], seg: Pick<Segment, "match" | "rules">): AudienceCustomer[] {
  return audience.filter((c) => matchesSegment(c, seg));
}

/** Ready-made segments so the merchant gets value before building any rules. */
export function presetSegments(): Segment[] {
  const mk = (id: string, name: string, match: Segment["match"], rules: SegmentRule[]): Segment => ({
    id,
    name,
    match,
    rules,
    updatedAt: 0,
  });
  return [
    mk("has_email", "Everyone with email", "all", [{ field: "hasEmail", op: "is", value: true }]),
    mk("repeat", "Repeat buyers (2+)", "all", [{ field: "ordersCount", op: "gte", value: 2 }]),
    mk("vip", "VIP (spent 1000+)", "all", [{ field: "totalSpent", op: "gte", value: 1000 }]),
    mk("new", "New (1 order)", "all", [{ field: "ordersCount", op: "lte", value: 1 }]),
    mk("lapsed", "Lapsed (60+ days)", "all", [{ field: "lastOrderDays", op: "gte", value: 60 }]),
  ];
}

/** Shopify-style templates offered when creating a segment (not saved until used). */
export function segmentTemplates(): (Omit<Segment, "id" | "updatedAt"> & { key: string; nameAr: string })[] {
  return [
    { key: "repeat", name: "Customers who purchased more than once", nameAr: "اشتروا أكثر من مرة", match: "all", rules: [{ field: "ordersCount", op: "gte", value: 2 }] },
    { key: "first_time", name: "First-time customers", nameAr: "عملاء لأول مرة", match: "all", rules: [{ field: "ordersCount", op: "is", value: 1 }] },
    { key: "no_orders", name: "Customers who haven't purchased", nameAr: "لم يشتروا بعد", match: "all", rules: [{ field: "ordersCount", op: "is", value: 0 }] },
    { key: "lapsed_90", name: "Haven't purchased in 90 days", nameAr: "لم يشتروا منذ ٩٠ يوماً", match: "all", rules: [{ field: "ordersCount", op: "gte", value: 1 }, { field: "lastOrderDays", op: "gte", value: 90 }] },
    { key: "recent_30", name: "Purchased in the last 30 days", nameAr: "اشتروا خلال آخر ٣٠ يوماً", match: "all", rules: [{ field: "lastOrderDays", op: "lte", value: 30 }] },
    { key: "big_spenders", name: "High spenders (10,000+ EGP)", nameAr: "الأعلى إنفاقاً (١٠٬٠٠٠+ ج.م)", match: "all", rules: [{ field: "totalSpent", op: "gte", value: 10000 }] },
    { key: "email_subscribers", name: "Email subscribers", nameAr: "المشتركون في البريد", match: "all", rules: [{ field: "emailSubscribed", op: "is", value: true }] },
    { key: "birthday_month", name: "Birthday this month", nameAr: "عيد ميلادهم هذا الشهر", match: "all", rules: [{ field: "birthdayMonth", op: "is", value: 0 }] },
    { key: "top_level", name: "Muse & Icon members", nameAr: "أعضاء Muse وIcon", match: "any", rules: [{ field: "loyaltyLevel", op: "is", value: "muse" }, { field: "loyaltyLevel", op: "is", value: "icon" }] },
  ];
}
