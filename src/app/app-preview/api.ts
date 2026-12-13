"use client";

import { useSyncExternalStore } from "react";
import type { AppTheme } from "@/lib/app-theme";

/**
 * The preview app's only way of talking to the store.
 *
 * Deliberately nothing but `fetch` against /api/storefront — no server
 * actions, no imports from the storefront's own code. That restriction is the
 * whole point: this screen can only do what a real mobile app could do, so if
 * something works here it works there, and if it breaks here it would have
 * broken there too.
 *
 * Every call is recorded. A test client that fails silently teaches you
 * nothing, so the log is a first-class part of the thing rather than a
 * developer-tools afterthought.
 */

const BASE = "/api/storefront";
const TOKEN_KEY = "app_preview_token";
const PHONE_KEY = "app_preview_phone";

export type LogEntry = {
  id: number;
  method: string;
  path: string;
  status: number;
  ms: number;
  ok: boolean;
  error?: string;
  at: string;
};

/**
 * Which app, and which of its themes, this preview is of.
 *
 * Taken from the preview page's own URL (`?app=`, `?theme=`) and passed on the
 * same way a real phone would: the app id as the `x-app-id` header a generated
 * project sends, the theme id as a query parameter the storefront honours only
 * for the dashboard. Neither is required — with neither, this is the default
 * app's live theme, exactly as the preview has always been.
 *
 * Read per request rather than once, because the Pages hub swaps the query
 * string on the frames it draws without reloading the module.
 */
function previewScope(): { appId: string; themeId: string } {
  try {
    const sp = new URLSearchParams(window.location.search);
    return {
      appId: (sp.get("app") ?? "").trim(),
      themeId: (sp.get("theme") ?? "").trim(),
    };
  } catch {
    return { appId: "", themeId: "" };
  }
}

let log: LogEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function publish() {
  listeners.forEach((l) => l());
}

export function useApiLog(): LogEntry[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => log,
    () => log,
  );
}

export function clearLog() {
  log = [];
  publish();
}

// ---- The token, which is the whole of "being signed in" --------------------
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null, phone?: string | null) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
      if (phone) localStorage.setItem(PHONE_KEY, phone);
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(PHONE_KEY);
    }
  } catch {
    /* private browsing — the session just won't survive a reload */
  }
}

export function getPhone(): string | null {
  try {
    return localStorage.getItem(PHONE_KEY);
  } catch {
    return null;
  }
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number };

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  opts?: { form?: FormData },
): Promise<ApiResult<T>> {
  const started = performance.now();
  const headers: Record<string, string> = {
    // This header is what makes everything done here land in the dashboard's
    // App section rather than being counted as website traffic.
    "x-store-channel": "app",
  };
  const scope = previewScope();
  // The same header a generated project sends, so previewing a second brand
  // exercises the same path the built app takes rather than a special case.
  if (scope.appId) headers["x-app-id"] = scope.appId;
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  // FormData sets its own multipart boundary — setting content-type breaks it.
  if (body !== undefined && !opts?.form) headers["content-type"] = "application/json";

  let status = 0;
  let error: string | undefined;
  try {
    // A named theme may be a draft, which is the point of previewing one. The
    // endpoints that do not know the parameter ignore it.
    const url =
      BASE +
      path +
      (scope.themeId
        ? `${path.includes("?") ? "&" : "?"}theme=${encodeURIComponent(scope.themeId)}`
        : "");
    const res = await fetch(url, {
      method,
      headers,
      body: opts?.form ?? (body !== undefined ? JSON.stringify(body) : undefined),
      cache: "no-store",
    });
    status = res.status;
    const json = (await res.json().catch(() => null)) as
      | { ok: boolean; data?: T; error?: string }
      | null;

    if (!json) {
      error = "bad_response";
      return { ok: false, error, status };
    }
    if (!json.ok) {
      error = json.error ?? "unknown_error";
      return { ok: false, error, status };
    }
    return { ok: true, data: json.data as T };
  } catch (e) {
    error = (e as Error).message;
    return { ok: false, error, status: 0 };
  } finally {
    log = [
      {
        id: nextId++,
        method,
        path,
        status,
        ms: Math.round(performance.now() - started),
        ok: !error,
        error,
        at: new Date().toLocaleTimeString(),
      },
      ...log,
    ].slice(0, 60);
    publish();
  }
}

export const api = {
  get: <T,>(path: string) => request<T>("GET", path),
  post: <T,>(path: string, body?: unknown) => request<T>("POST", path, body),
  postForm: <T,>(path: string, form: FormData) => request<T>("POST", path, undefined, { form }),
};

// ---- What the routes actually hand back ------------------------------------
export type Variant = {
  id: string;
  variantTitle: string | null;
  sku: string | null;
  price: number | null;
  compareAt: number | null;
  available: number;
};
export type Product = {
  id: string;
  handle: string;
  name: string;
  description: string | null;
  image: string | null;
  images: string[];
  category: string | null;
  vendor: string | null;
  tags: string[];
  priceMin: number | null;
  priceMax: number | null;
  compareAt: number | null;
  available: number;
  variants: Variant[];
};
/** What a grid tile gets. The full product is one tap away at /products/{id}. */
export type ProductCard = {
  id: string;
  handle: string;
  name: string;
  image: string | null;
  priceMin: number | null;
  priceMax: number | null;
  compareAt: number | null;
  available: number;
  vendor?: string | null;
  /** Set only when the product has exactly one variant — see AppProductCard. */
  variantId?: string | null;
  variantCount?: number;
  /** How many have been bought. Counted off order lines that were not cancelled. */
  sold?: number;
};

export type Collection = {
  handle: string;
  title: string;
  description: string | null;
  image: string | null;
  productCount: number;
};

/** A menu item points at a screen, not a URL. */
export type LinkTarget =
  | { type: "home" }
  | { type: "collection"; handle: string }
  | { type: "product"; handle: string }
  | { type: "search" }
  | { type: "cart" }
  | { type: "page"; handle: string }
  | { type: "url"; url: string };

export type MenuItem = { title: string; target: LinkTarget; children: MenuItem[] };
export type Menu = { handle: string; title: string; items: MenuItem[] };

export type HomeReview = {
  id: string;
  name: string;
  productRating: number | null;
  comment: string | null;
};

/** Everything the front page needs, in one request — the theme included. */
export type Home = {
  theme: AppTheme;
  shop: { name: string; currency: string };
  menus: Menu[];
  collections: Collection[];
  /** Products by collection handle. Two blocks on one collection cost one copy. */
  rows: Record<string, ProductCard[]>;
  newArrivals: ProductCard[];
  reviews: HomeReview[];
  /** The shop's real lives, for the Live now and Coming up rows. */
  lives?: {
    id: string;
    title: string;
    hostName: string | null;
    coverUrl: string | null;
    status: "scheduled" | "live" | "ended" | "cancelled";
    scheduledAt: string | null;
    peakViewers: number;
  likes?: number;
  pieces?: number;
    href: string;
  }[];
  productCount: number;
  /** The ways the shop takes money, as the checkout knows them. */
  payments?: {
    id: string;
    name: string;
    nameAr: string;
    kind: string;
    note: string;
    noteAr: string;
    /** The ground this one is drawn on. Empty falls back to the shop's accent. */
    color: string;
    logo: string;
  }[];
};
export type PricedLine = {
  itemId: string;
  productName: string;
  variantTitle: string | null;
  imageUrl: string | null;
  price: number;
  quantity: number;
  maxAvailable: number;
  adjusted: boolean;
};
export type PricedCart = {
  lines: PricedLine[];
  subtotal: number;
  itemCount: number;
  removed: string[];
};
export type AccountOrder = {
  orderNumber: string;
  total: number;
  createdAt: string;
  lifecycle: string;
  paymentStatus: string;
  fulfillmentStatus: string;
};
export type Account = {
  phone: string;
  name: string | null;
  email: string | null;
  governorate: string | null;
  city: string | null;
  address: string | null;
  orders: AccountOrder[];
};
export type ReturnableLine = {
  orderItemId: string;
  productName: string;
  variantTitle: string | null;
  imageUrl: string | null;
  price: number;
  quantity: number;
  returnable: number;
};
export type ReturnableOrder = {
  orderId: string;
  orderNumber: string;
  createdAt: string;
  windowExpiresAt: string;
  total: number;
  lines: ReturnableLine[];
};
export type MyRequest = {
  reference: string;
  kind: string;
  status: string;
  orderNumber: string;
  refundAmount: number;
  extraAmount: number;
  createdAt: string;
};
