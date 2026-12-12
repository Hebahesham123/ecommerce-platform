"use client";

import { useState } from "react";
import { IcImage } from "./icons";

/**
 * A product's picture in a square, for lists of order and return lines.
 *
 * A link that fails to load (a re-uploaded product, an old CDN address) falls
 * back to the same placeholder as no link at all, rather than the browser's
 * broken-image glyph or an empty box that looks like a layout bug.
 */
export function ProductThumb({
  src,
  size = 48,
  className = "",
  title,
}: {
  src: string | null | undefined;
  size?: number;
  className?: string;
  title?: string;
}) {
  const [broken, setBroken] = useState(false);
  const show = !!src && !broken;
  return (
    <span
      title={title}
      style={{ width: size, height: size }}
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-page ${className}`}
    >
      {show ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src!}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <IcImage className="h-[40%] w-[40%] text-ink-soft" />
      )}
    </span>
  );
}

/**
 * Up to `max` overlapping thumbnails and a "+N" for the rest — what is in a
 * request, readable in a table row without opening it.
 */
export function ThumbStack({
  items,
  max = 3,
  size = 36,
}: {
  items: { src: string | null; title?: string }[];
  max?: number;
  size?: number;
}) {
  if (!items.length) return <span className="text-ink-soft">—</span>;
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  return (
    <span className="inline-flex items-center">
      {shown.map((it, i) => (
        <ProductThumb
          key={i}
          src={it.src}
          title={it.title}
          size={size}
          className={`ring-2 ring-surface ${i > 0 ? "-ms-2.5" : ""}`}
        />
      ))}
      {rest > 0 && (
        <span
          style={{ height: size, minWidth: size }}
          className="-ms-2.5 inline-flex items-center justify-center rounded-lg bg-brand-50 px-1.5 text-xs font-semibold text-brand-700 ring-2 ring-surface dark:bg-brand-500/15 dark:text-brand-600"
        >
          +{rest}
        </span>
      )}
    </span>
  );
}
