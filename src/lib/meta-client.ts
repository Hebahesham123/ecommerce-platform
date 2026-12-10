"use client";

import { metaContentId } from "@/lib/meta-ids";

/**
 * Fire a Meta event from a storefront page.
 *
 * The pixel script (lib/meta.ts pixelBaseCode) defines window.bbMeta, which
 * fires the browser pixel and sends the same event, with the same id, to the
 * server for the Conversions API. When the pixel has not loaded yet the event
 * waits in a small queue; when no pixel is configured it is dropped.
 *
 * content_ids are SKUs, the product catalog's ids.
 */

type Data = Record<string, unknown>;
type W = Window & {
  bbMeta?: { track: (e: string, d?: Data, id?: string) => string | undefined };
  __bbMetaQueue?: { push: (a: [string, Data, string | null]) => void } | [string, Data, string | null][];
};

export function metaTrack(event: string, data: Data = {}, eventId?: string): void {
  if (typeof window === "undefined") return;
  const w = window as W;
  try {
    if (w.bbMeta) {
      w.bbMeta.track(event, data, eventId);
      return;
    }
    const q = (w.__bbMetaQueue = w.__bbMetaQueue ?? []);
    q.push([event, data, eventId ?? null]);
  } catch {
    /* tracking never breaks the shop */
  }
}

/** One line of a cart or order, as Meta's `contents`. */
export type MetaLine = { sku: string | null; itemId: string; price: number; quantity: number };

export function metaContents(lines: MetaLine[]) {
  const ids = lines.map((l) => metaContentId(l.sku, l.itemId));
  return {
    content_type: "product",
    content_ids: [...new Set(ids)],
    contents: lines.map((l, i) => ({ id: ids[i], quantity: l.quantity, item_price: l.price })),
    num_items: lines.reduce((n, l) => n + l.quantity, 0),
    value: Math.round(lines.reduce((s, l) => s + l.price * l.quantity, 0) * 100) / 100,
    currency: "EGP",
  };
}
