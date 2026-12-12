import { appCatalog, appMenus, requestLang, SYNTHETIC, toCard, toCollection } from "@/lib/api/catalog";
import { attachSold, soldByProduct } from "@/lib/api/sold";
import { themeForRequest } from "@/lib/app-theme-request";
import { getPaymentMethods } from "@/lib/payments-server";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { fail, ok } from "@/lib/api/http";
import { itemsOf, type Block } from "@/lib/app-theme";
import { listPublicLives } from "@/lib/live-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The front page, arranged the way the merchant arranged it.
 *
 * The theme decides what is on the home screen; this fetches exactly what
 * those blocks need and nothing else. A store whose home is one banner and one
 * collection does not pay for six rows of products it never shows.
 *
 * Products come back keyed by collection handle rather than nested inside each
 * block, so two blocks pointing at the same collection cost one copy. The app
 * walks `theme.blocks` in order and looks up what it needs.
 *
 * One request rather than five, because a home screen that paints in stages
 * over a phone connection reads as a broken app rather than a fast one.
 */

const PER_ROW_MAX = 12;

/**
 * How many collections "every collection" actually means.
 *
 * This store has 53. Fifty-three rows is not a home screen, it is a sitemap —
 * and fetching twelve products for each of them made the front page a 232KB
 * download over mobile data. The merchant's own order decides which eight win,
 * and the rest are one tap away under the category chips.
 */
const ALL_ROWS_CAP = 8;

const int = (v: unknown, fallback: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.trunc(n), max) : fallback;
};

/**
 * The lives themselves, for the Live now and Coming up rows.
 *
 * These rows used to be typed in by hand — a name, a photo, a number of
 * viewers — which meant the app could advertise a live that was not running
 * and stay silent about one that was. They now come from the lives the shop
 * actually scheduled, with the cover chosen when the live was created.
 */
async function homeLives() {
  const res = await listPublicLives();
  if (!res.ok) return [];
  return res.data.map((l) => ({
    id: l.id,
    title: l.title,
    hostName: l.hostName,
    coverUrl: l.coverUrl,
    status: l.status,
    scheduledAt: l.scheduledAt,
    peakViewers: l.peakViewers,
    // What the tile can say about a live besides who is on it: how many have
    // reacted, and how many things are pinned to it to buy.
    likes: Number((l as { likes?: number }).likes ?? 0),
    pieces: Array.isArray((l as { products?: unknown[] }).products)
      ? (l as { products: unknown[] }).products.length
      : 0,
    // Where a tap goes. The watching page is a real URL, so it opens the
    // same way from the app, from a share, or from a message.
    href: `/store/live/${l.id}`,
  }));
}

async function featuredReviews(limit: number) {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await getServerSupabase()
    .from("store_reviews")
    .select("id,reviewer_name,product_rating,comment,created_at")
    .eq("status", "published")
    .eq("featured", true)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    name: String(r.reviewer_name ?? "Anonymous"),
    productRating: r.product_rating == null ? null : Number(r.product_rating),
    comment: (r.comment as string) ?? null,
    createdAt: String(r.created_at ?? ""),
  }));
}

/** `?lang=ar|en` (or Accept-Language) picks the language of product and collection names. */
export async function GET(request: Request) {
  try {
    const lang = requestLang(request);
    // The theme and the home screen have to come from the same app, or the
    // rows would be arranged by one brand's blocks and painted in another's
    // colours. One helper decides it for all three theme endpoints.
    const [theme, catalog] = await Promise.all([themeForRequest(request), appCatalog(lang)]);
    const collections = catalog.collections.filter((c) => c.handle !== SYNTHETIC);

    // Which collections any block actually asks for, and how many products
    // each needs. Two blocks on one collection share a single copy, sized to
    // whichever asked for more.
    const wanted = new Map<string, number>();
    const want = (handle: string, limit: number) =>
      wanted.set(handle, Math.max(wanted.get(handle) ?? 0, Math.min(limit, PER_ROW_MAX)));

    let wantsAll = 0;
    let newArrivalsLimit = 0;
    let reviewsLimit = 0;
    let wantsLives = false;

    for (const block of theme.blocks as Block[]) {
      const s = block.settings ?? {};
      switch (block.type) {
        case "collection_row":
        case "collection_grid": {
          const handle = String(s.handle ?? "").trim().toLowerCase();
          const limit = int(s.limit, block.type === "collection_row" ? 8 : 6, PER_ROW_MAX);
          // An empty handle means "every collection I have", capped — see above.
          if (handle) want(handle, limit);
          else wantsAll = Math.max(wantsAll, limit);
          break;
        }
        case "collection_tabs": {
          // Every tab's products, because switching tab must not cost a round
          // trip — a tab that pauses is a tab that feels broken.
          const limit = int(s.limit, 8, PER_ROW_MAX);
          for (const item of itemsOf(block)) {
            const handle = String(item.handle ?? "").trim().toLowerCase();
            if (handle) want(handle, limit);
          }
          break;
        }
        case "new_arrivals":
          newArrivalsLimit = Math.max(newArrivalsLimit, int(s.limit, 12, 40));
          break;
        // A bundle offers whatever collection it was pointed at, and falls back
        // to what is new. Both have to be asked for here or the section quietly
        // offers something else instead.
        case "bundle_save": {
          const handle = String(s.handle ?? "").trim().toLowerCase();
          if (handle) want(handle, int(s.limit, 12, PER_ROW_MAX));
          else newArrivalsLimit = Math.max(newArrivalsLimit, int(s.limit, 12, 40));
          break;
        }
        // A deal points at a collection and shows one thing out of it. Its
        // products have to be asked for here too, or every deal falls back to
        // the collection's lead picture - and two collections that lead with
        // the same bag then show the same bag twice. A few each is plenty:
        // the row needs enough to tell them apart, not a whole collection.
        case "countdown_deals": {
          for (const item of itemsOf(block)) {
            const handle = String(item.handle ?? "").trim().toLowerCase();
            if (handle) want(handle, 8);
          }
          break;
        }
        case "reviews":
          reviewsLimit = Math.max(reviewsLimit, int(s.limit, 6, 20));
          break;
        case "live_now":
        case "coming_up_live":
          wantsLives = true;
          break;
        default:
          // hero, banner, cards, tiers, split, categories, trust_badges and
          // text all point at collections without listing their products —
          // they need the collection to exist, not its contents.
          break;
      }
    }
    if (wantsAll) {
      for (const c of collections.slice(0, ALL_ROWS_CAP)) want(String(c.handle), wantsAll);
    }

    const sold = await soldByProduct();
    const rows: Record<string, ReturnType<typeof toCard>[]> = {};
    for (const [handle, limit] of wanted) {
      const found = catalog.collectionByHandle.get(handle);
      if (found) rows[handle] = attachSold(found.products.slice(0, limit).map(toCard), sold);
    }

    const newArrivals = newArrivalsLimit
      ? attachSold(
          [...catalog.products]
            .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))
            .slice(0, newArrivalsLimit)
            .map(toCard),
          sold,
        )
      : [];

    return ok({
      theme,
      shop: { name: catalog.shop.name, currency: catalog.shop.currency },
      menus: await appMenus(),
      collections: collections.map(toCollection),
      rows,
      newArrivals,
      reviews: reviewsLimit ? await featuredReviews(reviewsLimit) : [],
      lives: wantsLives ? await homeLives() : [],
      productCount: catalog.products.length,
      lang,
      // What the checkout will actually offer, so a strip on the home screen
      // cannot name a provider that was switched off in settings. Both
      // languages travel: this route does not know which one is reading it.
      payments: (await getPaymentMethods())
        .filter((m) => m.enabled)
        .map((m) => ({
          id: m.id,
          name: m.name,
          nameAr: m.nameAr,
          kind: m.kind,
          note: m.note,
          noteAr: m.noteAr,
          color: m.color,
          logo: m.logo,
        })),
    });
  } catch (e) {
    return fail((e as Error).message, 503);
  }
}
