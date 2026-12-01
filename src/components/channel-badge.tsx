"use client";

import { useI18n } from "@/lib/i18n";
import { IcGlobe, IcInstagram, IcLocation, IcMobile, IcPhone, IcWhatsApp } from "@/components/icons";
import { channelLabel, normalizeChannel, type Channel } from "@/lib/channel";

/**
 * How each channel is drawn.
 *
 * Keyed by `Channel`, so adding a seventh surface to that type will not compile
 * until it has a mark here — which is the point. The badge used to be a
 * two-way choice (app, or the globe for everything else), and a WhatsApp order
 * came out as a globe labelled "whatsapp": the one mark that says "this came
 * from the website" on the one order that did not.
 *
 * The four manual channels are the four conversations the shop actually sells
 * in, and they get four colours so a merchant can tell a column of orders
 * apart without reading any of it.
 */
const LOOK: Record<Channel, { Icon: typeof IcGlobe; tone: string }> = {
  web: { Icon: IcGlobe, tone: "bg-slate-100 text-ink-muted" },
  app: { Icon: IcMobile, tone: "bg-violet-50 text-violet-700" },
  whatsapp: { Icon: IcWhatsApp, tone: "bg-emerald-50 text-emerald-700" },
  instagram: { Icon: IcInstagram, tone: "bg-pink-50 text-pink-700" },
  phone: { Icon: IcPhone, tone: "bg-sky-50 text-sky-700" },
  in_store: { Icon: IcLocation, tone: "bg-amber-50 text-amber-700" },
};

/**
 * Where a row came from.
 *
 * One component for orders, returns and requests, because "which surface is
 * this?" has to look identical everywhere — a merchant scanning three lists
 * should not have to re-learn the mark on each one. An icon carries it as well
 * as the word, so it reads at a glance down a column.
 */
export function ChannelBadge({ value, className = "" }: { value: unknown; className?: string }) {
  const { lang } = useI18n();
  // The label reads the raw value so an unrecognised channel still prints
  // itself; the mark falls back to the globe, which is what normalizeChannel
  // already assumes such a row is.
  const look = LOOK[normalizeChannel(value)];
  const Icon = look.Icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${look.tone} ${className}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {channelLabel(value, lang === "ar" ? "ar" : "en")}
    </span>
  );
}
