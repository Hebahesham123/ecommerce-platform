import { Liquid, Tag, type TagToken, type TopLevelToken } from "liquidjs";

/**
 * Custom Liquid sections, rendered with liquidjs (MIT) — a real Liquid
 * engine, the same one in the browser (the canvas) and on the server (the
 * send), synchronous so the email renderer stays synchronous.
 *
 * What a section can use:
 *   customer   first_name, last_name, name, email, orders_count, total_spent,
 *              city, province, country
 *   shop       name, email, phone, address, url
 *   discount   code
 *   unsubscribe_url
 * plus liquidjs's own filters and `money` (an amount in pounds → "1,250.00 EGP").
 * The older flat names ({{ first_name }}, {{ shop_name }}…) still work.
 *
 * Guard rails: every {{ output }} is HTML-escaped unless `| raw`; no file
 * includes (include / render / layout raise an error); parse size, render
 * time and memory are capped; only an object's own properties are readable.
 */

const NO_FILES = "File includes are disabled in emails.";

class NoFiles extends Tag {
  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid) {
    super(token, remain, liquid);
    throw new Error(NO_FILES);
  }
  *render(): Generator<unknown, void, unknown> {
    /* never reached: the constructor refuses the tag */
  }
}

const noFs = {
  exists: async () => false,
  existsSync: () => false,
  readFile: async () => {
    throw new Error(NO_FILES);
  },
  readFileSync: () => {
    throw new Error(NO_FILES);
  },
  resolve: (_dir: string, file: string) => file,
  contains: async () => false,
  containsSync: () => false,
  sep: "/",
};

let engine: Liquid | null = null;

function liquid(): Liquid {
  if (engine) return engine;
  const e = new Liquid({
    outputEscape: "escape",
    ownPropertyOnly: true,
    // Source size (characters), render time (ms) and memory (string length budget).
    parseLimit: 50_000,
    renderLimit: 250,
    memoryLimit: 2_000_000,
    cache: 200,
    fs: noFs,
    root: [],
    relativeReference: false,
    dynamicPartials: false,
  });
  for (const t of ["include", "render", "layout"]) e.registerTag(t, NoFiles);
  e.registerFilter("money", (v: unknown) => liquidMoney(v));
  engine = e;
  return e;
}

/** "1,250.00 EGP" from 1250, "1250", or an already formatted "1,250 EGP". */
export function liquidMoney(v: unknown): string {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(n)) return String(v ?? "");
  return `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`;
}

const amount = (v: string | undefined) => {
  const n = Number(String(v ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/** The objects a section sees, from the email's merge values. */
export function liquidScope(ctx: Record<string, string>): Record<string, unknown> {
  return {
    // Older Custom HTML used the flat names; keep them working.
    ...ctx,
    customer: {
      first_name: ctx.first_name ?? "",
      last_name: ctx.last_name ?? "",
      name: ctx.name ?? "",
      email: ctx.email ?? "",
      orders_count: amount(ctx.order_count),
      total_spent: amount(ctx.total_spent),
      city: ctx.city ?? "",
      province: ctx.governorate ?? "",
      country: ctx.country ?? "",
    },
    shop: { name: ctx.shop_name ?? "", email: ctx.shop_email ?? "", phone: ctx.shop_phone ?? "", address: ctx.shop_address ?? "", url: ctx.site_url ?? "" },
    discount: { code: ctx.discount_code ?? "" },
    unsubscribe_url: ctx.unsubscribe_url ?? "",
    unsubscribe: { url: ctx.unsubscribe_url ?? "" },
  };
}

/** Render a section. Never throws: a broken template comes back as `error`. */
export function renderLiquid(src: string, ctx: Record<string, string>): { html: string; error: string | null } {
  try {
    return { html: liquid().parseAndRenderSync(String(src ?? ""), liquidScope(ctx)) as string, error: null };
  } catch (e) {
    const m = String((e as Error)?.message ?? e).split("\n")[0].slice(0, 240);
    return { html: "", error: m };
  }
}

/** Does the template parse? (validation) */
export function liquidError(src: string): string | null {
  try {
    liquid().parse(String(src ?? ""));
    return null;
  } catch (e) {
    return String((e as Error)?.message ?? e).split("\n")[0].slice(0, 240);
  }
}

/**
 * Keep {{ … }} and {% … %} out of an HTML sanitizer's reach (it would turn
 * `>` into `&gt;` and break the Liquid), then put them back.
 */
export function shieldLiquid(src: string, clean: (html: string) => string): string {
  const saved: string[] = [];
  const marked = String(src ?? "").replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, (m) => `LQX${saved.push(m) - 1}XQL`);
  return clean(marked).replace(/LQX(\d+)XQL/g, (_, i) => saved[Number(i)] ?? "");
}
