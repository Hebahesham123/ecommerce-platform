"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ImagePicker } from "@/components/image-picker";
import { IcEye, IcEyeOff, IcChevron, IcX, IcSearch } from "@/components/icons";
import { listStoreProducts } from "@/app/store/actions";
import { listCollections } from "@/app/(admin)/collections/actions";
import { SOCIAL_NETWORKS } from "@/lib/social-icons";
import { EMAIL_FONTS, PICK_MAX, buttonWidthOf, type ButtonWidth, DEFAULT_TIMEZONE, MERGE_TAGS, blockLabel, countdownEnd, tzLabel, upgradeCountdown, videoInfo, wallTimeToEpoch, type Align, type ButtonShape, type ImageShape, type EmailBlock, type EmailTheme, type ColumnItem, DYNAMIC_DEFAULT, DYNAMIC_MAX, dynamicCount, dynamicSpec, isPersonal, type DynamicDisplay } from "@/lib/email";
import { toEmailProduct } from "@/lib/email-picker";
import { discountRequirements, discountTitle } from "@/lib/email-discount";
import { CollectionsPicker, DiscountPicker, GiftCardPanel, ProductPicker, type PickerCollection } from "./pickers";
import { pickerCollectionsAction } from "@/app/(admin)/email/actions";
import { listDiscounts } from "@/app/(admin)/discounts/actions";
import type { Discount } from "@/lib/discounts";

/**
 * The left-hand panel of the email editor: the settings of the selected section
 * (each type has its own), or the email's colours when nothing is selected.
 */

type Upd<T> = (patch: Partial<T>) => void;
const L = (ar: boolean, en: string, a: string) => (ar ? a : en);

// ---- small building blocks ---------------------------------------------------

export function PanelHeader({ title, onClose, ar }: { title: string; onClose?: () => void; ar: boolean }) {
  return (
    <div className="flex items-center gap-2 border-b border-line px-5 py-4">
      <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{title}</h2>
      {onClose && (
        <button onClick={onClose} aria-label={L(ar, "Close", "إغلاق")} className="btn-ghost h-8 w-8 p-0 text-ink-muted">
          <IcX className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="space-y-3 border-b border-line px-5 py-4 last:border-b-0">
      {title && <div className="text-sm font-semibold text-ink">{title}</div>}
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] text-ink-muted">{label}</span>
      {children}
    </label>
  );
}

const inputCls = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";

function Text({ value, onChange, placeholder, dir }: { value: string; onChange: (v: string) => void; placeholder?: string; dir?: string }) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} dir={dir} className={inputCls} />;
}

function Area({ value, onChange, rows = 4, mono }: { value: string; onChange: (v: string) => void; rows?: number; mono?: boolean }) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={rows}
      dir="auto"
      className={`w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-brand-600 ${mono ? "font-mono text-xs" : ""}`}
    />
  );
}

function Num({ value, onChange, min = 0, max = 200, suffix }: { value: number; onChange: (v: number) => void; min?: number; max?: number; suffix?: string }) {
  const [t, setT] = useState(String(value));
  useEffect(() => setT(String(value)), [value]);
  const commit = () => {
    const n = Number(t);
    if (t.trim() === "" || !Number.isFinite(n)) return setT(String(value));
    onChange(Math.min(max, Math.max(min, Math.round(n))));
  };
  return (
    <div className="flex items-center gap-3">
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="min-w-0 flex-1 accent-black" />
      <label className="flex h-9 w-[5.5rem] shrink-0 items-center rounded-lg border border-line bg-surface px-2.5 focus-within:border-brand-600">
        <input
          value={t}
          inputMode="numeric"
          onChange={(e) => setT(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          className="w-full min-w-0 bg-transparent text-sm tabular-nums text-ink outline-none"
        />
        <span className="text-xs text-ink-soft">{suffix ?? "px"}</span>
      </label>
    </div>
  );
}

type FontPick = { value: string | undefined; onChange: (v: string) => void };
/** Lets a Font field open "Select font" in place of the panel it is in (SectionSettings provides it). */
const FontPageCtx = createContext<((p: FontPick) => void) | null>(null);

const fontLabel = (key: string | undefined, ar: boolean) => {
  const f = EMAIL_FONTS.find((x) => x.key === (key ?? ""));
  return !f || f.key === "" ? L(ar, "Default", "الافتراضي") : f.label;
};
const fontStyle = (key: string | undefined) => {
  const css = EMAIL_FONTS.find((x) => x.key === (key ?? ""))?.css;
  return css ? { fontFamily: css } : undefined;
};

/** The Font field: shows the font in itself; opens "Select font". */
export function FontSelect({ value, onChange, ar }: { value: string | undefined; onChange: (v: string) => void; ar: boolean }) {
  const openPage = useContext(FontPageCtx);
  const [modal, setModal] = useState(false);
  return (
    <Field label={L(ar, "Font", "الخط")}>
      <button type="button" onClick={() => (openPage ? openPage({ value, onChange }) : setModal(true))} className={`${inputCls} relative flex items-center ps-8 pe-8 text-start`}>
        <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 font-serif text-[15px] text-ink-muted">A</span>
        <span className="truncate" style={fontStyle(value)}>{fontLabel(value, ar)}</span>
        <IcChevron className="pointer-events-none absolute end-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted rtl:rotate-180" />
      </button>
      {modal &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setModal(false)}>
            <div className="h-[80vh] w-full max-w-sm overflow-hidden rounded-2xl bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()} dir={ar ? "rtl" : "ltr"}>
              <FontPage value={value} onChange={onChange} onDone={() => setModal(false)} ar={ar} />
            </div>
          </div>,
          document.body,
        )}
    </Field>
  );
}

/** "Select font": every listed font, each shown in itself; the chosen one large at the bottom. */
function FontPage({ value, onChange, onDone, ar }: FontPick & { onDone: () => void; ar: boolean }) {
  const [cur, setCur] = useState(value ?? "");
  const pick = (k: string) => {
    setCur(k);
    onChange(k);
  };
  return (
    <div className="flex h-full min-h-[480px] flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-4">
        <button onClick={onDone} aria-label={L(ar, "Back", "رجوع")} className="btn-ghost h-8 w-8 p-0 text-ink">
          <IcChevron className="h-4 w-4 rotate-180 rtl:rotate-0" />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{L(ar, "Select font", "اختاري الخط")}</h2>
        <button onClick={onDone} className="px-2 text-sm font-semibold text-blue-600 hover:underline">{L(ar, "Done", "تم")}</button>
      </div>
      <p className="px-4 pt-3 text-xs text-ink-soft">{L(ar, "These fonts appear in most email providers. Otherwise, a similar font will show.", "الخطوط دي بتظهر في أغلب برامج الإيميل. لو مش موجودة، هيظهر خط شبهها.")}</p>
      <ul role="listbox" aria-label={L(ar, "Fonts", "الخطوط")} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {EMAIL_FONTS.filter((f) => !f.hidden).map((f) => (
          <li key={f.key}>
            <button role="option" aria-selected={cur === f.key} onClick={() => pick(f.key)} className={`flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-start text-[15px] text-ink hover:bg-surface-hover ${cur === f.key ? "bg-surface-page" : ""}`}>
              <span className="min-w-0 flex-1 truncate" style={{ fontFamily: f.css }}>{f.label}</span>
              {cur === f.key && <span aria-hidden className="text-ink">✓</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="border-t border-line px-4 py-4">
        <div className="text-xs text-ink-soft">{L(ar, "Preview", "معاينة")}</div>
        <div className="mt-1 truncate text-[28px] leading-tight text-ink" style={fontStyle(cur)} dir="ltr">{fontLabel(cur, ar)}</div>
      </div>
    </div>
  );
}

/** A row of equal buttons, one of them pressed (Shopify's segmented control). */
function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { v: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-lg bg-surface-page p-0.5">
      {options.map((o) => (
        <button
          key={String(o.v)}
          type="button"
          title={o.title}
          aria-label={o.title}
          aria-pressed={value === o.v}
          onClick={() => onChange(o.v)}
          className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md text-sm ${value === o.v ? "bg-surface font-medium text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const AlignIcon = ({ a }: { a: Align }) => (
  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
    <path d="M4 6h12" />
    {a === "left" && <path d="M4 10h8M4 14h10" />}
    {a === "center" && <path d="M6 10h8M5 14h10" />}
    {a === "right" && <path d="M8 10h8M6 14h10" />}
  </svg>
);

function AlignField({ value, onChange, ar }: { value: Align; onChange: (a: Align) => void; ar: boolean }) {
  return (
    <Field label={L(ar, "Alignment", "المحاذاة")}>
      <Segmented
        value={value}
        onChange={onChange}
        options={(["left", "center", "right"] as Align[]).map((a) => ({ v: a, label: <AlignIcon a={a} />, title: a }))}
      />
    </Field>
  );
}

function Info({ text }: { text: string }) {
  return (
    <span title={text} aria-label={text} className="inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full border border-ink-soft text-[10px] font-semibold text-ink-soft">
      i
    </span>
  );
}

/** Square / rounded / pill. */
/** A button's Width: Auto (fits the label), Narrow (half the space) or Wide (all of it). */
function WidthSelect({ value, onChange, ar }: { value: ButtonWidth; onChange: (v: ButtonWidth) => void; ar: boolean }) {
  return (
    <Field label={L(ar, "Width", "العرض")}>
      <select value={value} onChange={(e) => onChange(e.target.value as ButtonWidth)} className={inputCls} aria-label={L(ar, "Width", "العرض")}>
        <option value="auto">{L(ar, "Auto", "تلقائي")}</option>
        <option value="narrow">{L(ar, "Narrow", "ضيق")}</option>
        <option value="wide">{L(ar, "Wide", "عريض")}</option>
      </select>
    </Field>
  );
}

function ShapePicker({ value, onChange, ar }: { value: ButtonShape; onChange: (v: ButtonShape) => void; ar: boolean }) {
  const r: Record<ButtonShape, number> = { square: 0, rounded: 5, pill: 9 };
  return (
    <Field label={L(ar, "Shape", "الشكل")}>
      <Segmented
        value={value}
        onChange={onChange}
        options={(["square", "rounded", "pill"] as ButtonShape[]).map((v) => ({
          v,
          title: v === "square" ? L(ar, "Square", "مربع") : v === "rounded" ? L(ar, "Rounded", "مدوّر") : L(ar, "Pill", "كبسولة"),
          label: <svg viewBox="0 0 28 18" className="h-4 w-7" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="2" y="3" width="24" height="12" rx={r[v]} /></svg>,
        }))}
      />
    </Field>
  );
}

// Products and collections for LinkInput, loaded once per page.
let linkTargets: Promise<{ label: string; kind: string; href: string }[]> | null = null;
function loadLinkTargets() {
  if (!linkTargets) {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    linkTargets = Promise.all([listStoreProducts(), listCollections()]).then(([p, c]) => [
      ...(p.ok ? p.data.map((x) => ({ label: x.name, kind: "product", href: `${origin}/store/product/${x.id}` })) : []),
      ...(c.ok ? c.data.map((x) => ({ label: x.title, kind: "collection", href: `${origin}/shop/collections/${x.handle}` })) : []),
    ]);
  }
  return linkTargets;
}

/** "Paste a link or search": a URL as typed, or pick one of the store's products or collections. */
function LinkInput({ value, onChange, ar, label }: { value: string; onChange: (v: string) => void; ar: boolean; label?: string }) {
  const [q, setQ] = useState(value);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<{ label: string; kind: string; href: string }[]>([]);
  useEffect(() => setQ(value), [value]);
  const isUrl = /^(https?:\/\/|mailto:|tel:|\{\{)/i.test(q.trim());
  useEffect(() => {
    if (open && !isUrl && q.trim().length >= 1) void loadLinkTargets().then(setAll);
  }, [open, isUrl, q]);
  const hits = isUrl ? [] : all.filter((t) => t.label.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8);
  return (
    <Field label={label ?? L(ar, "Link", "الرابط")}>
      <div className="relative">
        <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
        <input
          value={q}
          dir="ltr"
          placeholder={L(ar, "Paste a link or search", "الصقي رابط أو دوّري")}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            if (/^(https?:\/\/|mailto:|tel:|\{\{)/i.test(e.target.value.trim()) || e.target.value === "") onChange(e.target.value.trim());
          }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          className={`${inputCls} ps-8`}
        />
        {open && hits.length > 0 && (
          <div className="absolute inset-x-0 top-10 z-30 max-h-60 overflow-y-auto rounded-lg border border-line bg-surface shadow-lg">
            {hits.map((t) => (
              <button
                key={t.href}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(t.href);
                  setQ(t.href);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-surface-hover"
              >
                <span className="min-w-0 flex-1 truncate text-ink">{t.label}</span>
                <span className="text-xs text-ink-soft">{t.kind === "product" ? L(ar, "Product", "منتج") : L(ar, "Collection", "مجموعة")}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {!isUrl && q.trim() && hits.length === 0 && open && (
        <span className="mt-1 block text-xs text-ink-soft">{L(ar, "Type a full link (https://…) or a product or collection name.", "اكتبي رابط كامل (https://…) أو اسم منتج أو مجموعة.")}</span>
      )}
    </Field>
  );
}

/** Shopify's colour row: a round swatch, the name, the hex under it. */
export function ColorRow({ label, value, onChange, allowEmpty }: { label: string; value: string; onChange: (v: string) => void; allowEmpty?: boolean }) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  const shown = value || "#ffffff";
  return (
    <div className="flex items-center gap-3">
      <label className="relative h-11 w-11 shrink-0 cursor-pointer overflow-hidden rounded-full border border-line shadow-inner" style={{ background: shown }}>
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(shown) ? shown : "#ffffff"} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label={label} />
        {!value && <span className="absolute inset-0 m-auto h-px w-14 -rotate-45 bg-rose-400" />}
      </label>
      <div className="min-w-0 flex-1">
        <div className="text-sm text-ink">{label}</div>
        <input
          value={hex}
          onChange={(e) => setHex(e.target.value)}
          onBlur={() => {
            const v = hex.trim();
            if (!v && allowEmpty) onChange("");
            else if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v)) onChange(v.toUpperCase());
            else setHex(value);
          }}
          placeholder={allowEmpty ? "None" : "#FFFFFF"}
          className="w-24 bg-transparent text-xs uppercase text-ink-muted outline-none focus:text-ink"
        />
      </div>
      {allowEmpty && value && (
        <button type="button" onClick={() => onChange("")} className="text-xs text-ink-soft hover:text-ink">
          ✕
        </button>
      )}
    </div>
  );
}

/** The file name at the end of a picture's address, for showing under its thumbnail. */
export function fileNameOf(url: string): string {
  try {
    return decodeURIComponent(url.split("?")[0].split("#")[0].split("/").pop() ?? "").slice(0, 80);
  } catch {
    return "";
  }
}

export function ImageField({ label, value, onChange, ar, name, freeImages }: { label: string; value: string; onChange: (v: string) => void; ar: boolean; name?: string; freeImages?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen(true)} className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-line bg-surface-page text-xs text-ink-soft hover:border-brand-600">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {value ? <img src={value} alt="" className="h-full w-full object-cover" /> : "+"}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <button type="button" onClick={() => setOpen(true)} className="btn-outline h-8 px-3 text-xs">
            {value ? L(ar, "Change", "تغيير") : L(ar, "Select image", "اختيار صورة")}
          </button>
          {value && (
            <span className="truncate text-xs text-ink-muted" dir="ltr" title={name || fileNameOf(value)}>{name || fileNameOf(value)}</span>
          )}
          {value && (
            <button type="button" onClick={() => onChange("")} className="text-start text-xs text-rose-600 hover:underline">
              {L(ar, "Remove", "إزالة")}
            </button>
          )}
        </div>
      </div>
      {freeImages && (
        // Stub: no free stock-image library is connected yet.
        <button type="button" disabled title={L(ar, "Coming soon", "قريبًا")} className="mt-2 h-8 w-full rounded-lg border border-dashed border-line text-xs text-ink-soft">
          {L(ar, "Explore free images (coming soon)", "صور مجانية (قريبًا)")}
        </button>
      )}
      {open && createPortal(<ImagePicker value={value} onChange={(v) => { onChange(v); setOpen(false); }} onClose={() => setOpen(false)} ar={ar} />, document.body)}
    </Field>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 rounded accent-black" />
      {label}
    </label>
  );
}

/** "Auto" or a number of px, the way Shopify's padding boxes work. */
function AutoPx({ value, onChange, icon, title }: { value: number | null | undefined; onChange: (v: number | null) => void; icon: ReactNode; title: string }) {
  const [t, setT] = useState(value == null ? "" : String(value));
  useEffect(() => setT(value == null ? "" : String(value)), [value]);
  return (
    <label className="flex flex-1 items-center gap-1.5" title={title}>
      <span className="text-ink-soft">{icon}</span>
      <input
        value={t}
        placeholder="Auto"
        inputMode="numeric"
        onChange={(e) => setT(e.target.value.replace(/[^\d]/g, "").slice(0, 3))}
        onBlur={() => onChange(t === "" ? null : Math.min(200, Number(t)))}
        className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm outline-none placeholder:text-ink placeholder:opacity-80 focus:border-brand-600"
      />
    </label>
  );
}

const padIco = {
  y: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" strokeDasharray="2 2" /><path d="M3 3h10M3 13h10" /></svg>,
  x: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" strokeDasharray="2 2" /><path d="M3 3v10M13 3v10" /></svg>,
  t: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" strokeDasharray="2 2" /><path d="M3 3h10" /></svg>,
  b: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" strokeDasharray="2 2" /><path d="M3 13h10" /></svg>,
  l: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" strokeDasharray="2 2" /><path d="M3 3v10" /></svg>,
  r: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" strokeDasharray="2 2" /><path d="M13 3v10" /></svg>,
  sides: <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5" /><path d="M3 3v10" strokeWidth="2.4" /></svg>,
};

/** Shopify's padding field: two boxes (top/bottom, left/right), or four with "individual sides". */
function PaddingField({ block, set, ar }: { block: EmailBlock; set: Upd<EmailBlock>; ar: boolean }) {
  const sides = Boolean(block.padSides);
  const toggle = () =>
    sides
      ? set({ padSides: false })
      : set({ padSides: true, padTop: block.padTop ?? block.padY, padBottom: block.padBottom ?? block.padY, padLeft: block.padLeft ?? block.padX, padRight: block.padRight ?? block.padX });
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-sm text-ink">{L(ar, "Padding", "المسافات الداخلية")}</span>
        <span
          className="flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-ink-soft text-[10px] font-semibold text-ink-soft"
          title={L(ar, "Space between the section's edge and its content. Auto uses the default for this kind of section.", "المسافة بين حافة السيكشن والمحتوى. Auto بيستخدم المسافة الافتراضية لنوع السيكشن ده.")}
        >
          i
        </span>
      </div>
      <div className="flex items-start gap-2">
        <div className="grid flex-1 grid-cols-2 gap-2">
          {sides ? (
            <>
              <AutoPx value={block.padTop} onChange={(v) => set({ padTop: v })} title={L(ar, "Top", "فوق")} icon={padIco.t} />
              <AutoPx value={block.padBottom} onChange={(v) => set({ padBottom: v })} title={L(ar, "Bottom", "تحت")} icon={padIco.b} />
              <AutoPx value={block.padLeft} onChange={(v) => set({ padLeft: v })} title={L(ar, "Left", "شمال")} icon={padIco.l} />
              <AutoPx value={block.padRight} onChange={(v) => set({ padRight: v })} title={L(ar, "Right", "يمين")} icon={padIco.r} />
            </>
          ) : (
            <>
              <AutoPx value={block.padY} onChange={(v) => set({ padY: v })} title={L(ar, "Top and bottom", "فوق وتحت")} icon={padIco.y} />
              <AutoPx value={block.padX} onChange={(v) => set({ padX: v })} title={L(ar, "Left and right", "يمين وشمال")} icon={padIco.x} />
            </>
          )}
        </div>
        <button
          type="button"
          onClick={toggle}
          aria-pressed={sides}
          title={L(ar, "Individual sides", "كل جنب لوحده")}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${sides ? "bg-ink text-surface" : "bg-surface-page text-ink-muted hover:text-ink"}`}
        >
          {padIco.sides}
        </button>
      </div>
    </div>
  );
}

/** Shopify's Layout group: the section's own fields, then padding, then `after` (e.g. column spacing), then background. */
function SectionLayout({ block, set, ar, children, after, title }: { block: EmailBlock; set: Upd<EmailBlock>; ar: boolean; children?: ReactNode; after?: ReactNode; title?: string }) {
  return (
    <Group title={title ?? L(ar, "Layout", "التخطيط")}>
      {children}
      {block.type !== "spacer" && <PaddingField block={block} set={set} ar={ar} />}
      {after}
      <ColorRow label={L(ar, "Background color", "لون الخلفية")} value={block.background ?? ""} onChange={(v) => set({ background: v || undefined })} allowEmpty />
    </Group>
  );
}

/** A Shopify "content" row: name, an eye to hide it (shown on hover, or always when hidden), a chevron that opens its own settings page. */
function ContentRow({ label, icon, shown, onToggle, onOpen, ar }: { label: string; icon: ReactNode; shown: boolean; onToggle?: () => void; onOpen?: () => void; ar: boolean }) {
  return (
    <div className={`group flex items-center gap-2.5 rounded-lg px-2 py-2 ${shown ? "text-ink" : "bg-surface-page text-ink-soft"} hover:bg-surface-hover`}>
      <span className="shrink-0">{icon}</span>
      {/* A hidden element can't be opened until it is shown again. */}
      <button type="button" onClick={shown ? onOpen : undefined} disabled={!shown} className="min-w-0 flex-1 text-start text-sm disabled:cursor-default">{label}</button>
      {onToggle && (
        <button
          type="button"
          onClick={onToggle}
          className={`text-ink-soft hover:text-ink ${shown ? "opacity-0 focus:opacity-100 group-hover:opacity-100" : ""}`}
          title={shown ? L(ar, "Hide", "إخفاء") : L(ar, "Show", "إظهار")}
          aria-label={shown ? L(ar, "Hide", "إخفاء") : L(ar, "Show", "إظهار")}
        >
          {shown ? <IcEye className="h-4 w-4" /> : <IcEyeOff className="h-4 w-4" />}
        </button>
      )}
      {onOpen && (
        <button type="button" onClick={shown ? onOpen : undefined} disabled={!shown} aria-label={label} className="text-ink-soft disabled:opacity-40">
          <IcChevron className="h-4 w-4 rtl:rotate-180" />
        </button>
      )}
    </div>
  );
}

/** The header of a drilled-in settings page: "‹ Title". */
function SubHeader({ title, onBack, ar }: { title: string; onBack: () => void; ar: boolean }) {
  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-4">
      <button onClick={onBack} aria-label={L(ar, "Back", "رجوع")} className="btn-ghost h-8 w-8 p-0 text-ink">
        <IcChevron className="h-4 w-4 rotate-180 rtl:rotate-0" />
      </button>
      <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{title}</h2>
    </div>
  );
}

const ico = {
  image: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="8" cy="8.5" r="1.3" /><path d="m4 15 4-4 3 3 2-2 3 3" /></svg>,
  title: <span className="w-4 text-center font-serif text-[15px] font-semibold leading-none">A</span>,
  price: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 10.5V4h6.5L17 11.5 10.5 18z" /><circle cx="6.5" cy="7.5" r="1" /></svg>,
  button: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="5" width="15" height="9" rx="2" /><path d="m11 11 4 5-2 .5-1 2z" fill="currentColor" /></svg>,
  shop: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M3.5 8v8.5h13V8" /><path d="M2.5 4h15l-1 4a2.2 2.2 0 0 1-4.3 0 2.2 2.2 0 0 1-4.4 0 2.2 2.2 0 0 1-4.3 0z" /><path d="M8 16.5v-4h4v4" /></svg>,
  social: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M3 4.5h14v9H9l-4 3v-3H3z" /></svg>,
  lines: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 5h12M4 10h8M4 15h12" /></svg>,
  dynamic: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11.5 2.5 6 11h4.5l-1 6.5L15 9h-4.5z" /><path d="M2.5 7h2M2 10.5h2.5M3 14h2" /></svg>,
  static: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M3 10.5V4h6.5L17 11.5 10.5 18z" /><circle cx="6.5" cy="7.5" r="1" /></svg>,
};

// ---- per-type settings -----------------------------------------------------------

/** A drilled-in page; `parent` is the page Back returns to (Multicolumn: column → its image). */
type SubPage = { key: string; title: string; parent?: SubPage };
type Sub = SubPage | null;

export function SectionSettings({
  block,
  onChange,
  onClose,
  ar,
  autoPick = false,
  onPicked,
  tz = DEFAULT_TIMEZONE,
  tzMissing = false,
  dir = "ltr",
}: {
  block: EmailBlock;
  onChange: (b: EmailBlock) => void;
  onClose: () => void;
  ar: boolean;
  /** Open the section's picker straight away (a collection or express checkout that was just added). */
  autoPick?: boolean;
  onPicked?: () => void;
  /** The store's timezone, for the countdown's end time. */
  tz?: string;
  /** Settings → General → Timezone was never set (times are then in DEFAULT_TIMEZONE). */
  tzMissing?: boolean;
  /** The email's direction: alignment not chosen yet starts on its side. */
  dir?: "ltr" | "rtl";
}) {
  const set = (patch: Partial<EmailBlock>) => onChange({ ...block, ...patch } as EmailBlock);
  const title = blockLabel(block, ar);
  // A content row's own page (Shopify's "‹ Title"); back to the section when another one is selected.
  const [sub, setSub] = useState<Sub>(null);
  // "Select font" replaces the panel (or the sub-page) it was opened from; Back / Done return to it.
  const [fontPage, setFontPage] = useState<FontPick | null>(null);
  useEffect(() => {
    setSub(null);
    setFontPage(null);
  }, [block.id]);
  const openSub = (key: string, t: string) => setSub((cur) => ({ key, title: t, parent: cur ?? undefined }));
  // A new Image with text opens on its Image page (Back goes to the section).
  useEffect(() => {
    if (autoPick && block.type === "imagetext") {
      setSub({ key: "it:image", title: L(ar, "Image", "الصورة") });
      onPicked?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPick, block.id]);
  const subBody = sub ? <SubBody block={block} set={set} ar={ar} which={sub.key} openSub={openSub} /> : null;
  if (fontPage) return <FontPage {...fontPage} onDone={() => setFontPage(null)} ar={ar} />;
  return (
    <FontPageCtx.Provider value={setFontPage}>
      <div>
        {sub && subBody ? (
          <>
            <SubHeader title={sub.title} onBack={() => setSub(sub.parent ?? null)} ar={ar} />
            {subBody}
          </>
        ) : (
          <>
            <PanelHeader title={title} onClose={onClose} ar={ar} />
            <Body block={block} set={set} ar={ar} openSub={openSub} autoPick={autoPick} onPicked={onPicked} tz={tz} tzMissing={tzMissing} dir={dir} />
          </>
        )}
      </div>
    </FontPageCtx.Provider>
  );
}

type FooterBlock = Extract<EmailBlock, { type: "footer" }>;

/** The footer's three pages: shop information, social media, additional information. */
function FooterSub({ block: b, set, ar, which }: { block: FooterBlock; set: Upd<EmailBlock>; ar: boolean; which: string }) {
  const note = (children: ReactNode) => <div className="border-b border-line px-5 py-4 text-sm text-ink-muted">{children}</div>;
  if (which === "shop") {
    const row = (label: string, shown: boolean, key: "showName" | "showAddress" | "showPhone" | "showEmail") => (
      <div className="flex items-center py-1.5">
        <span className={`flex-1 text-sm ${shown ? "text-ink" : "text-ink-soft"}`}>{label}</span>
        <button type="button" onClick={() => set({ [key]: !shown } as Partial<EmailBlock>)} title={shown ? L(ar, "Hide", "إخفاء") : L(ar, "Show", "إظهار")} aria-label={label} aria-pressed={shown} className="text-ink hover:text-ink-muted">
          {shown ? <IcEye className="h-4 w-4" /> : <IcEyeOff className="h-4 w-4 text-ink-soft" />}
        </button>
      </div>
    );
    return (
      <>
        {note(
          <>
            {L(ar, "To change the shop's name, address, phone or email on all footers, go to ", "علشان تغيّري اسم المتجر أو العنوان أو الرقم أو الإيميل في كل الفوترز، روحي ")}
            <a href="/settings/general" target="_blank" className="text-ink underline">{L(ar, "Settings → General", "الإعدادات ← عام")}</a>.
          </>,
        )}
        <div className="border-b border-line px-5 py-3">
          {row(L(ar, "Name", "الاسم"), b.showName !== false, "showName")}
          {row(L(ar, "Address", "العنوان"), b.showAddress !== false, "showAddress")}
          {row(L(ar, "Phone number", "رقم التليفون"), Boolean(b.showPhone), "showPhone")}
          {row(L(ar, "Email", "الإيميل"), Boolean(b.showEmail), "showEmail")}
        </div>
        <Group title={L(ar, "Style", "الشكل")}>
          <FontSelect value={b.font} onChange={(font) => set({ font: font || undefined })} ar={ar} />
          <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.size ?? 12} min={9} max={24} onChange={(size) => set({ size })} /></Field>
          <ColorRow label={L(ar, "Links", "الروابط")} value={b.linkColor ?? b.color ?? "#FFFFFF"} onChange={(linkColor) => set({ linkColor })} />
          <ColorRow label={L(ar, "Text", "النص")} value={b.color ?? (b.background ? "#FFFFFF" : "#6B7280")} onChange={(color) => set({ color })} />
        </Group>
      </>
    );
  }
  if (which === "social") {
    const urls: Record<string, string> = { facebook: b.facebook ?? "", instagram: b.instagram ?? "", tiktok: b.tiktok ?? "", ...(b.socials ?? {}) };
    const setUrl = (key: string, v: string) => {
      const socials = { ...urls, [key]: v };
      for (const k of Object.keys(socials)) if (!socials[k]) delete socials[k];
      // The old single fields move into `socials`.
      set({ socials, facebook: undefined, instagram: undefined, tiktok: undefined } as Partial<EmailBlock>);
    };
    return (
      <>
        {note(L(ar, "Add the links to your shop's accounts. Only the ones you fill in show in the email.", "حطي روابط حسابات المتجر. اللي هتكتبي له رابط بس هو اللي هيظهر في الإيميل."))}
        <div className="space-y-4 border-b border-line px-5 py-4">
          {SOCIAL_NETWORKS.map((n) => (
            <div key={n.key}>
              <div className="mb-1.5 text-sm font-medium text-ink">{n.label}</div>
              <div className="flex items-center gap-2">
                <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink-muted" fill="currentColor" aria-hidden><path d={n.path} /></svg>
                <input
                  value={urls[n.key] ?? ""}
                  onChange={(e) => setUrl(n.key, e.target.value)}
                  dir="ltr"
                  className={inputCls}
                  aria-label={n.label}
                />
              </div>
              <div className="mt-1 text-xs text-ink-soft" dir="ltr">{n.placeholder}</div>
            </div>
          ))}
        </div>
        <Group title={L(ar, "Style", "الشكل")}>
          <ColorRow label={L(ar, "Icon color", "لون الأيقونات")} value={b.iconColor ?? b.color ?? "#FFFFFF"} onChange={(iconColor) => set({ iconColor })} />
        </Group>
      </>
    );
  }
  if (which === "extra") {
    const toggle = (label: string, shown: boolean, onToggle?: () => void, hint?: string) => (
      <div className="flex items-center py-1.5">
        <span className={`flex-1 text-sm ${shown ? "text-ink" : "text-ink-soft"}`}>{label}</span>
        {hint && <span className="me-2 text-xs text-ink-soft">{hint}</span>}
        <button type="button" onClick={onToggle} disabled={!onToggle} aria-label={label} aria-pressed={shown} className="text-ink hover:text-ink-muted disabled:cursor-not-allowed disabled:opacity-50">
          {shown ? <IcEye className="h-4 w-4" /> : <IcEyeOff className="h-4 w-4 text-ink-soft" />}
        </button>
      </div>
    );
    return (
      <>
        <div className="border-b border-line px-5 py-3">
          {toggle(L(ar, "Unsubscribe details", "تفاصيل إلغاء الاشتراك"), true, undefined, L(ar, "Required", "إجباري"))}
          {toggle(L(ar, "Copyright", "حقوق النشر"), Boolean(b.showCopyright), () => set({ showCopyright: !b.showCopyright }))}
          {toggle(L(ar, "Legal details", "بيانات قانونية"), Boolean(b.showLegal), () => set({ showLegal: !b.showLegal }))}
          {b.showLegal && (
            <div className="pt-2">
              <Area value={b.legal ?? ""} onChange={(legal) => set({ legal })} rows={3} />
            </div>
          )}
        </div>
        <Group title={L(ar, "Text", "النص")}>
          <Area value={b.text} onChange={(text) => set({ text })} rows={4} />
          <p className="text-xs text-ink-soft">{L(ar, "Shows under the shop information. **bold**, [link](https://…) and {{shop_name}} work here.", "بيظهر تحت بيانات المتجر. **عريض** و [رابط](https://…) و {{shop_name}} بيشتغلوا هنا.")}</p>
        </Group>
        <Group title={L(ar, "Style", "الشكل")}>
          <FontSelect value={b.font} onChange={(font) => set({ font: font || undefined })} ar={ar} />
          <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.size ?? 12} min={9} max={24} onChange={(size) => set({ size })} /></Field>
          <ColorRow label={L(ar, "Links", "الروابط")} value={b.linkColor ?? b.color ?? "#FFFFFF"} onChange={(linkColor) => set({ linkColor })} />
          <ColorRow label={L(ar, "Text", "النص")} value={b.color ?? (b.background ? "#FFFFFF" : "#6B7280")} onChange={(color) => set({ color })} />
        </Group>
      </>
    );
  }
  return null;
}

/** The pages behind a product section's content rows. */
function SubBody({ block: b, set, ar, which, openSub }: { block: EmailBlock; set: Upd<EmailBlock>; ar: boolean; which: string; openSub: (key: string, title: string) => void }) {
  if (b.type === "footer") return <FooterSub block={b} set={set} ar={ar} which={which} />;
  if (b.type === "imagetext" || b.type === "columns") return <LayoutSub b={b} set={set} ar={ar} which={which} openSub={openSub} />;
  const extra = SubBody2({ block: b, set, ar, which, openSub });
  if (extra) return <>{extra}</>;
  if (b.type !== "products") return null;
  switch (which) {
    case "image":
      return (
        <Group title={L(ar, "Style", "الشكل")}>
          <Field label={L(ar, "Image shape", "شكل الصورة")}>
            <Segmented value={b.imageSquare ? "square" : "original"} onChange={(v) => set({ imageSquare: v === "square" })} options={[{ v: "original", label: L(ar, "Original", "الأصلي") }, { v: "square", label: L(ar, "Square", "مربع") }]} />
          </Field>
          <Field label={L(ar, "Corner radius", "استدارة الحواف")}><Num value={b.imageRadius ?? 0} max={40} onChange={(imageRadius) => set({ imageRadius })} /></Field>
        </Group>
      );
    case "title":
      return (
        <Group title={L(ar, "Style", "الشكل")}>
          <FontSelect value={b.titleFont} onChange={(titleFont) => set({ titleFont: titleFont || undefined })} ar={ar} />
          <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.titleSize ?? 18} min={10} max={48} onChange={(titleSize) => set({ titleSize })} /></Field>
          <ColorRow label={L(ar, "Text color", "لون النص")} value={b.titleColor ?? b.textColor ?? "#333333"} onChange={(titleColor) => set({ titleColor })} />
          <Check label={L(ar, "Bold", "عريض")} checked={Boolean(b.titleBold)} onChange={(titleBold) => set({ titleBold })} />
        </Group>
      );
    case "price":
      return (
        <>
          <Group title={L(ar, "Style", "الشكل")}>
            <FontSelect value={b.priceFont} onChange={(priceFont) => set({ priceFont: priceFont || undefined })} ar={ar} />
            <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.priceSize ?? 16} min={10} max={48} onChange={(priceSize) => set({ priceSize })} /></Field>
            <ColorRow label={L(ar, "Price color", "لون السعر")} value={b.priceColor ?? b.textColor ?? "#333333"} onChange={(priceColor) => set({ priceColor })} />
          </Group>
          <Group title={L(ar, "Compare at price", "السعر قبل الخصم")}>
            <Check label={L(ar, "Show price strikethrough", "إظهار السعر القديم مشطوب")} checked={b.showCompare !== false} onChange={(showCompare) => set({ showCompare })} />
            <ColorRow label={L(ar, "Compare at price color", "لون السعر القديم")} value={b.compareColor ?? b.priceColor ?? b.textColor ?? "#333333"} onChange={(compareColor) => set({ compareColor })} />
          </Group>
        </>
      );
    case "button":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText ?? "Shop now"} onChange={(buttonText) => set({ buttonText })} /></Field>
          </Group>
          <Group title={L(ar, "Style", "الشكل")}>
            <ColorRow label={L(ar, "Button color", "لون الزرار")} value={b.buttonBg ?? "#111111"} onChange={(buttonBg) => set({ buttonBg })} />
            <ColorRow label={L(ar, "Label color", "لون النص")} value={b.buttonColor ?? "#ffffff"} onChange={(buttonColor) => set({ buttonColor })} />
            <Field label={L(ar, "Corner radius", "استدارة الحواف")}><Num value={b.buttonRadius ?? 4} max={40} onChange={(buttonRadius) => set({ buttonRadius })} /></Field>
          </Group>
        </>
      );
  }
  return null;
}

function Body({
  block: b,
  set,
  ar,
  openSub,
  autoPick,
  onPicked,
  tz,
  tzMissing,
  dir,
}: {
  block: EmailBlock;
  set: Upd<EmailBlock>;
  ar: boolean;
  openSub: (key: string, title: string) => void;
  autoPick?: boolean;
  onPicked?: () => void;
  tz: string;
  tzMissing: boolean;
  dir: "ltr" | "rtl";
}) {
  const [picking, setPickingRaw] = useState(Boolean(autoPick));
  const setPicking = (v: boolean) => {
    setPickingRaw(v);
    if (!v) onPicked?.();
  };
  switch (b.type) {
    case "logo": {
      const mode = b.mode ?? (b.src ? "logo" : "name");
      return (
        <>
          <Group title={L(ar, "Store branding", "هوية المتجر")}>
            <Segmented value={mode} onChange={(m) => set({ mode: m })} options={[{ v: "logo", label: L(ar, "Logo", "لوجو") }, { v: "name", label: L(ar, "Store name", "اسم المتجر") }]} />
            {mode === "logo" ? (
              <>
                <ImageField label={L(ar, "Logo", "اللوجو")} value={b.src} onChange={(src) => set({ src })} ar={ar} />
                <Field label={L(ar, "Logo width", "عرض اللوجو")}><Num value={b.width} min={40} max={400} onChange={(width) => set({ width })} /></Field>
              </>
            ) : (
              <Field label={L(ar, "Store name", "اسم المتجر")}><Text value={b.text ?? "{{shop_name}}"} onChange={(text) => set({ text })} /></Field>
            )}
          </Group>
          {mode === "name" && (
            <Group title={L(ar, "Typography", "الكتابة")}>
              <FontSelect value={b.font} onChange={(font) => set({ font: font || undefined })} ar={ar} />
              <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.size ?? 25} min={12} max={60} onChange={(size) => set({ size })} /></Field>
              <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color ?? "#333333"} onChange={(color) => set({ color })} />
            </Group>
          )}
          <SectionLayout block={b} set={set} ar={ar}>
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    }
    case "image":
      return (
        <>
          <Group title={L(ar, "Image", "الصورة")}>
            <ImageField label={L(ar, "File", "الملف")} value={b.src} name={b.name} onChange={(src) => set({ src, name: src ? fileNameOf(src) : "" })} ar={ar} freeImages />
            <Field label={L(ar, "Alt text (optional)", "وصف الصورة (اختياري)")}><Text value={b.alt ?? ""} onChange={(alt) => set({ alt })} placeholder={L(ar, "What the image shows", "الصورة فيها إيه")} /></Field>
            <LinkInput value={b.href} onChange={(href) => set({ href })} ar={ar} label={L(ar, "URL", "الرابط")} />
          </Group>
          <Group title={L(ar, "Style", "الشكل")}>
            <ImageShapeField value={b.shape ?? "none"} onChange={(shape) => set({ shape })} ar={ar} />
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <Field label={L(ar, "Image width", "عرض الصورة")}><Num value={b.width ?? 100} min={20} max={100} suffix="%" onChange={(width) => set({ width })} /></Field>
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "heading":
    case "text":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Area value={b.text} onChange={(text) => set({ text })} rows={b.type === "heading" ? 3 : 6} />
            <p className="text-xs text-ink-soft">
              {L(ar, "You can also type straight into the email. **bold**, *italic*, [link](https://…) and {{first_name}} work here.", "تقدري تكتبي في الإيميل نفسه كمان. **عريض** و *مائل* و [رابط](https://…) و {{first_name}} بيشتغلوا هنا.")}
            </p>
          </Group>
          <Group title={L(ar, "Style", "الشكل")}>
            <FontSelect value={b.font} onChange={(font) => set({ font: font || undefined })} ar={ar} />
            <Field label={L(ar, "Font size", "حجم الخط")}>
              <Num value={b.type === "heading" ? b.size : b.size ?? 16} min={10} max={72} onChange={(size) => set({ size })} />
            </Field>
            <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
            <ColorRow label={L(ar, "Link color", "لون الروابط")} value={b.linkColor ?? b.color} onChange={(linkColor) => set({ linkColor })} />
            {b.type === "heading" && <Check label={L(ar, "Italic", "مائل")} checked={Boolean(b.italic)} onChange={(italic) => set({ italic })} />}
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "button": {
      const shape: ButtonShape = b.shape ?? (b.radius == null ? "rounded" : b.radius === 0 ? "square" : b.radius >= 20 ? "pill" : "rounded");
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.text} onChange={(text) => set({ text })} /></Field>
            <LinkInput value={b.href} onChange={(href) => set({ href })} ar={ar} label={L(ar, "URL", "الرابط")} />
          </Group>
          <Group title={L(ar, "Style", "الشكل")}>
            <FontSelect value={b.font} onChange={(font) => set({ font: font || undefined })} ar={ar} />
            <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.size ?? 16} min={10} max={32} onChange={(size) => set({ size })} /></Field>
            <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
            <ColorRow label={L(ar, "Button color", "لون الزرار")} value={b.bg} onChange={(v) => set({ bg: v } as Partial<EmailBlock>)} />
            <Field label={L(ar, "Fill", "التعبئة")}>
              <Segmented value={b.outline ? "outline" : "solid"} onChange={(v) => set({ outline: v === "outline" })} options={[{ v: "solid", label: L(ar, "Solid", "ممتلئ") }, { v: "outline", label: L(ar, "Outline", "إطار") }]} />
            </Field>
            <ShapePicker value={shape} onChange={(sh) => set({ shape: sh })} ar={ar} />
            <WidthSelect value={buttonWidthOf(b.buttonWidth, b.fullWidth)} onChange={(buttonWidth) => set({ buttonWidth, fullWidth: undefined })} ar={ar} />
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    }
    case "divider":
      return (
        <>
          <Group title={L(ar, "Style", "الشكل")}>
            <Field label={L(ar, "Stroke", "نوع الخط")}>
              <Segmented
                value={b.stroke ?? "solid"}
                onChange={(stroke) => set({ stroke })}
                options={(["solid", "dashed", "dotted"] as const).map((v) => ({
                  v,
                  title: v,
                  label: <svg viewBox="0 0 40 6" className="h-2 w-10"><line x1="1" y1="3" x2="39" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray={v === "dashed" ? "6 4" : v === "dotted" ? "1 4" : undefined} strokeLinecap="round" /></svg>,
                }))}
              />
            </Field>
            <Field label={L(ar, "Thickness", "السُمك")}><Num value={b.thickness ?? 2} min={1} max={10} onChange={(thickness) => set({ thickness })} /></Field>
            <Field label={L(ar, "Width", "العرض")}><Num value={b.width ?? 100} min={5} max={100} suffix="%" onChange={(width) => set({ width })} /></Field>
            <ColorRow label={L(ar, "Divider color", "لون الفاصل")} value={b.color} onChange={(color) => set({ color })} />
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <AlignField value={b.align ?? "center"} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "spacer":
      return (
        <SectionLayout block={b} set={set} ar={ar}>
          <Field label={L(ar, "Height", "الارتفاع")}><Num value={b.height} min={4} max={160} onChange={(height) => set({ height })} /></Field>
        </SectionLayout>
      );
    case "products":
      return b.express ? (
        <ExpressPanel b={b} set={set} ar={ar} openSub={openSub} picking={picking} setPicking={setPicking} />
      ) : (
        <ProductsPanel b={b} set={set} ar={ar} openSub={openSub} picking={picking} setPicking={setPicking} />
      );
    case "footer":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <div className="-mx-2">
              <ContentRow ar={ar} label={L(ar, "Shop information", "بيانات المتجر")} icon={ico.shop} shown onOpen={() => openSub("shop", L(ar, "Shop information", "بيانات المتجر"))} />
              <ContentRow ar={ar} label={L(ar, "Social media", "السوشيال ميديا")} icon={ico.social} shown onOpen={() => openSub("social", L(ar, "Social media", "السوشيال ميديا"))} />
              <ContentRow ar={ar} label={L(ar, "Additional information", "معلومات إضافية")} icon={ico.lines} shown onOpen={() => openSub("extra", L(ar, "Additional information", "معلومات إضافية"))} />
            </div>
          </Group>
          <SectionLayout block={b} set={set} ar={ar} title={L(ar, "Style", "الشكل")}>
            <Field label={L(ar, "Layout", "التخطيط")}>
              <Segmented value={b.layout ?? "compact"} onChange={(layout) => set({ layout })} options={[{ v: "compact", label: L(ar, "Compact", "مضغوط") }, { v: "expanded", label: L(ar, "Expanded", "موسّع") }]} />
            </Field>
            <AlignField value={b.align ?? "center"} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "video":
      return <VideoPanel b={b} set={set} ar={ar} />;
    case "countdown":
      return <CountdownPanel b={b} set={set} ar={ar} tz={tz} tzMissing={tzMissing} />;
    case "collection":
      return <CollectionPanel b={b} set={set} ar={ar} openSub={openSub} picking={picking} setPicking={setPicking} />;
    case "giftcard":
      return <GiftCardBody b={b} set={set} ar={ar} picking={picking} setPicking={setPicking} />;
    case "discount":
      return <DiscountPanel b={b} set={set} ar={ar} openSub={openSub} picking={picking} setPicking={setPicking} />;
    case "imagetext":
      return <ImageTextPanel b={b} set={set} ar={ar} openSub={openSub} dir={dir} />;
    case "columns":
      return <ColumnsPanel b={b} set={set} ar={ar} openSub={openSub} dir={dir} />;
    case "html":
      return <HtmlPanel b={b} set={set} ar={ar} />;
  }
}

// ---- nothing selected: the email's colours -----------------------------------------

export function EmailColors({ theme, onChange, ar }: { theme: EmailTheme; onChange: (t: EmailTheme) => void; ar: boolean }) {
  return (
    <div>
      <PanelHeader title={L(ar, "Email colors", "ألوان الإيميل")} ar={ar} />
      <Group title={L(ar, "Colors", "الألوان")}>
        <ColorRow label={L(ar, "Content background", "خلفية المحتوى")} value={theme.cardBg} onChange={(cardBg) => onChange({ ...theme, cardBg })} />
        <ColorRow label={L(ar, "Border", "الإطار")} value={theme.border ?? ""} onChange={(border) => onChange({ ...theme, border })} allowEmpty />
        <ColorRow label={L(ar, "Page background", "خلفية الصفحة")} value={theme.pageBg} onChange={(pageBg) => onChange({ ...theme, pageBg })} />
      </Group>
      <Group title={L(ar, "Corners", "الحواف")}>
        <Num value={theme.radius ?? 16} max={32} onChange={(radius) => onChange({ ...theme, radius })} />
      </Group>
      <Group title={L(ar, "Text direction", "اتجاه الكتابة")}>
        <Segmented
          value={theme.dir ?? "auto"}
          onChange={(dir) => onChange({ ...theme, dir: dir === "auto" ? undefined : dir })}
          options={[
            { v: "auto", label: L(ar, "Auto", "تلقائي") },
            { v: "ltr", label: L(ar, "Left to right", "من الشمال") },
            { v: "rtl", label: L(ar, "Right to left", "من اليمين") },
          ]}
        />
        <p className="text-xs text-ink-soft">{L(ar, "Auto reads right to left when the email's text is mostly Arabic.", "التلقائي بيخلي الإيميل من اليمين للشمال لما أغلب الكلام عربي.")}</p>
      </Group>
      <p className="px-5 py-4 text-xs leading-relaxed text-ink-soft">
        {L(ar, "Click a section in the email to change it, or use + to add one.", "دوسي على أي سكشن في الإيميل علشان تعدّليه، أو استخدمي + علشان تضيفي سكشن.")}
      </p>
    </div>
  );
}

// ---- Phase 2 panels: product, express checkout, collection, gift card, discount ----

type ProductsBlock = Extract<EmailBlock, { type: "products" }>;
type CollectionBlock = Extract<EmailBlock, { type: "collection" }>;
type GiftBlock = Extract<EmailBlock, { type: "giftcard" }>;
type DiscountBlock = Extract<EmailBlock, { type: "discount" }>;
type PanelProps<B> = { b: B; set: Upd<EmailBlock>; ar: boolean; openSub: (key: string, title: string) => void; picking: boolean; setPicking: (v: boolean) => void };

function ColumnsField<N extends 1 | 2 | 3>({ value, onChange, ar }: { value: N; onChange: (n: N) => void; ar: boolean }) {
  return (
    <Field label={L(ar, "Columns", "الأعمدة")}>
      <Segmented
        value={value}
        onChange={onChange}
        options={([1, 2, 3] as N[]).map((n) => ({
          v: n,
          title: String(n),
          label: (
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="3" y="3" width="14" height="14" rx="3" />
              {n >= 2 && <path d={n === 2 ? "M10 3v14" : "M7.7 3v14M12.3 3v14"} />}
            </svg>
          ),
        }))}
      />
    </Field>
  );
}

function PickedList<T>({ items, label, image, onRemove }: { items: T[]; label: (x: T) => string; image: (x: T) => string; onRemove: (i: number) => void }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1">
      {items.map((it, i) => (
        <li key={i} className="flex items-center gap-2 rounded-lg border border-line px-2 py-1.5">
          <span className="h-8 w-8 shrink-0 overflow-hidden rounded bg-surface-page">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {image(it) ? <img src={image(it)} alt="" className="h-full w-full object-cover" /> : null}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-ink">{label(it)}</span>
          <button type="button" onClick={() => onRemove(i)} aria-label="Remove" className="text-ink-soft hover:text-rose-600">
            <IcX className="h-3.5 w-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

const blackBtn = "h-9 w-full rounded-full bg-black text-sm font-semibold text-white hover:bg-black/85 disabled:opacity-40";

function ProductsPanel({ b, set, ar, openSub, picking, setPicking }: PanelProps<ProductsBlock>) {
  const dynamic = b.source === "dynamic";
  const max = PICK_MAX.products;
  const spec = dynamicSpec(b);
  const [cols, setCols] = useState<PickerCollection[] | null>(null);
  useEffect(() => {
    if (dynamic && spec.scope === "collection" && !cols) pickerCollectionsAction().then((r) => r.ok && setCols(r.data));
  }, [dynamic, spec.scope, cols]);
  return (
    <>
      <Group>
        <Segmented
          value={dynamic ? "dynamic" : "static"}
          onChange={(v) => set(v === "dynamic" && !b.display && !b.rule ? { source: "dynamic", display: "bestsellers", scope: "all", limit: DYNAMIC_DEFAULT } : { source: v as "static" | "dynamic" })}
          options={[
            { v: "dynamic", label: <>{ico.dynamic} {L(ar, "Dynamic", "تلقائي")}</> },
            { v: "static", label: <>{ico.static} {L(ar, "Static", "ثابت")}</> },
          ]}
        />
        {dynamic ? (
          <>
            <div role="radiogroup" aria-label={L(ar, "Products from", "المنتجات من")} className="space-y-2 text-sm text-ink">
              {(["all", "collection"] as const).map((v) => (
                <label key={v} className="flex items-center gap-2">
                  <input type="radio" name={`scope-${b.id}`} checked={spec.scope === v} onChange={() => set({ scope: v, display: spec.display, rule: undefined })} className="accent-black" />
                  {v === "all" ? L(ar, "All products", "كل المنتجات") : L(ar, "Collection", "مجموعة")}
                </label>
              ))}
            </div>
            {spec.scope === "collection" && (
              <select aria-label={L(ar, "Select collection", "اختاري مجموعة")} value={spec.handle} onChange={(e) => set({ scope: "collection", display: spec.display, rule: undefined, ruleHandle: e.target.value, ruleTitle: cols?.find((c) => c.handle === e.target.value)?.title })} className={inputCls}>
                <option value="">{cols ? L(ar, "Select collection", "اختاري مجموعة") : L(ar, "Loading…", "جاري التحميل…")}</option>
                {(cols ?? []).map((c) => (
                  <option key={c.id} value={c.handle}>{`${c.title} (${c.count})`}</option>
                ))}
              </select>
            )}
            <Field label={L(ar, "Display", "العرض")}>
              <select value={spec.display} onChange={(e) => set({ display: e.target.value as DynamicDisplay, scope: spec.scope, rule: undefined })} className={inputCls}>
                <option value="bestsellers">{L(ar, "Best sellers", "الأكثر مبيعًا")}</option>
                <option value="newest">{L(ar, "Recently published", "المنشورة حديثًا")}</option>
                <option value="similar">{L(ar, "Similar products", "منتجات مشابهة")}</option>
                <option value="complementary">{L(ar, "Complementary products", "منتجات مكمّلة")}</option>
                <option value="both">{L(ar, "Similar and complementary", "مشابهة ومكمّلة")}</option>
              </select>
            </Field>
            <Field label={L(ar, "Product count", "عدد المنتجات")}>
              <Num value={dynamicCount(b)} min={1} max={DYNAMIC_MAX} suffix="" onChange={(limit) => set({ limit, display: spec.display, scope: spec.scope, rule: undefined })} />
            </Field>
            <div className="flex gap-2 rounded-lg bg-blue-50 px-3 py-2.5 text-xs text-blue-900" role="note">
              <svg viewBox="0 0 20 20" className="mt-px h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="10" cy="10" r="7.5" /><path d="M10 9v5M10 6.5v.01" strokeLinecap="round" /></svg>
              <span>
                {L(ar, "Products shown depend on availability in your store and may differ at send time.", "المنتجات اللي بتظهر بتعتمد على المتاح في متجرك وممكن تختلف وقت الإرسال.")}
                {isPersonal(spec.display) &&
                  ` ${L(ar, "Each customer gets their own, picked from their orders. Customers with no orders, and this preview, get best sellers.", "كل عميل بيوصله منتجات خاصة بيه من طلباته. العملاء اللي مالهمش طلبات، والمعاينة دي، بيظهر لهم الأكثر مبيعًا.")}`}
              </span>
            </div>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setPicking(true)} disabled={b.items.length >= max} className={blackBtn}>
              {L(ar, "Add products", "إضافة منتجات")}
            </button>
            <p className="text-xs text-ink-soft">{L(ar, `${b.items.length}/${max} products`, `${b.items.length}/${max} منتجات`)}</p>
            <PickedList items={b.items} label={(x) => x.title} image={(x) => x.image} onRemove={(i) => set({ items: b.items.filter((_, j) => j !== i) })} />
          </>
        )}
        {picking && (
          <ProductPicker
            ar={ar}
            max={max}
            taken={b.items.flatMap((x) => (x.id ? [x.id] : []))}
            onClose={() => setPicking(false)}
            onPick={(ps) => {
              set({ items: [...b.items, ...ps.map(toEmailProduct)].slice(0, max) });
              setPicking(false);
            }}
          />
        )}
      </Group>
      <Group title={L(ar, "Content", "المحتوى")}>
        <div className="-mx-2">
          <ContentRow ar={ar} label={L(ar, "Image", "الصورة")} icon={ico.image} shown={b.showImage !== false} onToggle={() => set({ showImage: b.showImage === false })} onOpen={() => openSub("image", L(ar, "Image", "الصورة"))} />
          <ContentRow ar={ar} label={L(ar, "Title", "الاسم")} icon={ico.title} shown={b.showTitle !== false} onToggle={() => set({ showTitle: b.showTitle === false })} onOpen={() => openSub("title", L(ar, "Title", "الاسم"))} />
          <ContentRow ar={ar} label={L(ar, "Price", "السعر")} icon={ico.price} shown={b.showPrice !== false} onToggle={() => set({ showPrice: b.showPrice === false })} onOpen={() => openSub("price", L(ar, "Price", "السعر"))} />
          <ContentRow ar={ar} label={L(ar, "Description", "الوصف")} icon={ico.lines} shown={Boolean(b.showDescription)} onToggle={() => set({ showDescription: !b.showDescription })} onOpen={() => openSub("description", L(ar, "Description", "الوصف"))} />
          <ContentRow ar={ar} label={L(ar, "Button", "الزرار")} icon={ico.button} shown={Boolean(b.showButton)} onToggle={() => set({ showButton: !b.showButton })} onOpen={() => openSub("button", L(ar, "Button", "الزرار"))} />
        </div>
        {b.heading ? <Field label={L(ar, "Heading", "العنوان")}><Text value={b.heading} onChange={(heading) => set({ heading })} /></Field> : null}
      </Group>
      <SectionLayout block={b} set={set} ar={ar} after={<Check label={L(ar, "Show column spacing", "إظهار المسافة بين الأعمدة")} checked={b.spacing !== false} onChange={(spacing) => set({ spacing })} />}>
        <ColumnsField value={b.columns} onChange={(columns) => set({ columns })} ar={ar} />
        <AlignField value={b.align ?? "center"} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

function ExpressPanel({ b, set, ar, openSub, picking, setPicking }: PanelProps<ProductsBlock>) {
  const p = b.items[0];
  return (
    <>
      <Group title={L(ar, "Product", "المنتج")}>
        {p ? (
          <div className="flex items-center gap-2 rounded-lg border border-line px-2 py-1.5">
            <span className="h-9 w-9 shrink-0 overflow-hidden rounded bg-surface-page">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {p.image ? <img src={p.image} alt="" className="h-full w-full object-cover" /> : null}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{p.title}</span>
            <button type="button" onClick={() => setPicking(true)} className="text-xs font-medium text-brand-600 hover:underline">{L(ar, "Change", "تغيير")}</button>
          </div>
        ) : (
          <button type="button" onClick={() => setPicking(true)} className={blackBtn}>{L(ar, "Select product", "اختيار منتج")}</button>
        )}
        <p className="text-xs text-ink-soft">{L(ar, "The button puts this product in the shopper's cart and opens checkout.", "الزرار بيحط المنتج ده في السلة ويفتح صفحة الدفع على طول.")}</p>
        {picking && (
          <ProductPicker
            ar={ar}
            max={PICK_MAX.express}
            onClose={() => setPicking(false)}
            onPick={(ps) => {
              set({ items: ps.slice(0, 1).map(toEmailProduct) });
              setPicking(false);
            }}
          />
        )}
      </Group>
      <Group title={L(ar, "Content", "المحتوى")}>
        <div className="-mx-2">
          {/* No Image row: the product's picture is always shown. */}
          <ContentRow ar={ar} label={L(ar, "Title", "الاسم")} icon={ico.title} shown={b.showTitle !== false} onToggle={() => set({ showTitle: b.showTitle === false })} onOpen={() => openSub("title", L(ar, "Title", "الاسم"))} />
          <ContentRow ar={ar} label={L(ar, "Price", "السعر")} icon={ico.price} shown={b.showPrice !== false} onToggle={() => set({ showPrice: b.showPrice === false })} onOpen={() => openSub("price", L(ar, "Price", "السعر"))} />
          <ContentRow ar={ar} label={L(ar, "Checkout buttons", "زراير الدفع")} icon={ico.button} shown onOpen={() => openSub("buttons", L(ar, "Checkout buttons", "زراير الدفع"))} />
        </div>
      </Group>
      <SectionLayout block={b} set={set} ar={ar}>
        <AlignField value={b.align ?? "center"} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

function CollectionPanel({ b, set, ar, openSub, picking, setPicking }: PanelProps<CollectionBlock>) {
  const list = b.collections ?? [];
  const max = PICK_MAX.collections;
  return (
    <>
      <Group title={L(ar, "Collections", "المجموعات")}>
        <button type="button" onClick={() => setPicking(true)} disabled={list.length >= max} className={blackBtn}>
          {list.length ? L(ar, "Add collections", "إضافة مجموعات") : L(ar, "Select collections", "اختيار مجموعات")}
        </button>
        <p className="text-xs text-ink-soft">{L(ar, `${list.length}/${max} collections`, `${list.length}/${max} مجموعات`)}</p>
        <PickedList items={list} label={(x) => (x.count != null ? `${x.title} · ${x.count}` : x.title)} image={(x) => x.image} onRemove={(i) => set({ collections: list.filter((_, j) => j !== i) })} />
        {!b.collections && b.handle && <p className="text-xs text-ink-soft">{L(ar, `Older section showing “${b.title}”. Selecting collections switches it to the grid.`, `سكشن قديم بيعرض «${b.title}». لو اخترتي مجموعات هيتحول للشكل الجديد.`)}</p>}
        {picking && (
          <CollectionsPicker
            ar={ar}
            max={max}
            taken={list.map((x) => x.id)}
            onClose={() => setPicking(false)}
            onPick={(cs) => {
              const added = cs.map((c) => ({ id: c.id, handle: c.handle, title: c.title, image: c.image, href: c.href, count: c.count }));
              // An older single-collection section becomes a grid: its title stays as the heading.
              set({ collections: [...list, ...added].slice(0, max), ...(b.collections ? {} : { title: "", columns: b.columns ?? 3, showTitle: true, showButton: Boolean(b.buttonText) }) });
              setPicking(false);
            }}
          />
        )}
        <Field label={L(ar, "Heading", "العنوان")}><Text value={b.title} onChange={(title) => set({ title })} placeholder={L(ar, "Optional", "اختياري")} /></Field>
      </Group>
      <Group title={L(ar, "Content", "المحتوى")}>
        <div className="-mx-2">
          <ContentRow ar={ar} label={L(ar, "Image", "الصورة")} icon={ico.image} shown={b.showImage !== false} onToggle={() => set({ showImage: b.showImage === false })} />
          <ContentRow ar={ar} label={L(ar, "Title", "الاسم")} icon={ico.title} shown={b.showTitle !== false} onToggle={() => set({ showTitle: b.showTitle === false })} onOpen={() => openSub("c_title", L(ar, "Title", "الاسم"))} />
          <ContentRow ar={ar} label={L(ar, "Button", "الزرار")} icon={ico.button} shown={b.showButton !== false} onToggle={() => set({ showButton: b.showButton === false })} onOpen={() => openSub("c_button", L(ar, "Button", "الزرار"))} />
        </div>
      </Group>
      <SectionLayout block={b} set={set} ar={ar} after={<Check label={L(ar, "Show column spacing", "إظهار المسافة بين الأعمدة")} checked={b.spacing !== false} onChange={(spacing) => set({ spacing })} />}>
        <ColumnsField value={b.columns ?? 3} onChange={(columns) => set({ columns })} ar={ar} />
        <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
        <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

function GiftCardBody({ b, set, ar, picking, setPicking }: Omit<PanelProps<GiftBlock>, "openSub">) {
  if (picking)
    return (
      <div className="-mt-[1px]">
        <GiftCardPanel
          ar={ar}
          current={b.productId}
          onDone={() => setPicking(false)}
          onPick={(p) => set({ productId: p.id, productTitle: p.title, href: p.href, image: p.image || b.image, amount: p.price != null ? `${p.price} EGP` : b.amount })}
        />
      </div>
    );
  return (
    <>
      <Group title={L(ar, "Gift card", "كارت الهدية")}>
        {b.productId ? (
          <div className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{b.productTitle}</span>
            <button type="button" onClick={() => setPicking(true)} className="text-xs font-medium text-brand-600 hover:underline">{L(ar, "Change", "تغيير")}</button>
          </div>
        ) : (
          <button type="button" onClick={() => setPicking(true)} className={blackBtn}>{L(ar, "Select gift card", "اختيار كارت هدية")}</button>
        )}
        {!b.productId && <LinkInput value={b.href === "https://" ? "" : b.href} onChange={(href) => set({ href })} ar={ar} label={L(ar, "Or link to a page", "أو رابط لصفحة")} />}
      </Group>
      <Group title={L(ar, "Content", "المحتوى")}>
        <Field label={L(ar, "Amount", "القيمة")}><Text value={b.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label={L(ar, "Title", "العنوان")}><Text value={b.title} onChange={(title) => set({ title })} /></Field>
        <Field label={L(ar, "Text", "النص")}><Area value={b.text} onChange={(text) => set({ text })} rows={3} /></Field>
        <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
      </Group>
      <SectionLayout block={b} set={set} ar={ar}>
        <ColorRow label={L(ar, "Card color", "لون الكارت")} value={b.cardBg} onChange={(cardBg) => set({ cardBg })} />
        <ColorRow label={L(ar, "Card text color", "لون نص الكارت")} value={b.cardColor} onChange={(cardColor) => set({ cardColor })} />
        <WidthSelect value={buttonWidthOf(b.buttonWidth)} onChange={(buttonWidth) => set({ buttonWidth })} ar={ar} />
        <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

function DiscountPanel({ b, set, ar, openSub, picking, setPicking }: PanelProps<DiscountBlock>) {
  const [busy, setBusy] = useState(false);
  const fromDiscount = (d: Discount) =>
    set({ discountId: d.id, discountStamp: d.updatedAt, code: d.code ?? "", title: discountTitle(d), requirements: discountRequirements(d), href: "" });
  async function refresh() {
    setBusy(true);
    const r = await listDiscounts();
    setBusy(false);
    const d = r.ok ? r.data.find((x) => x.id === b.discountId) : null;
    if (d) fromDiscount(d);
  }
  const on = (v: boolean | undefined) => v !== false;
  return (
    <>
      <Group title={L(ar, "Discount", "الخصم")}>
        {b.discountId ? (
          <div className="rounded-lg border border-line px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-sm font-semibold text-ink">{b.code}</span>
              <button type="button" onClick={() => setPicking(true)} className="text-xs font-medium text-brand-600 hover:underline">{L(ar, "Change", "تغيير")}</button>
            </div>
            <div className="mt-0.5 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-xs text-ink-soft">{b.title}</span>
              <button type="button" onClick={refresh} disabled={busy} className="text-xs text-ink-muted hover:text-ink disabled:opacity-50" title={L(ar, "Read the discount again", "اقري الخصم تاني")}>
                {busy ? "…" : L(ar, "Refresh", "تحديث")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <button type="button" onClick={() => setPicking(true)} className={blackBtn}>{L(ar, "Select discount", "اختيار خصم")}</button>
            {b.code && <Field label={L(ar, "Discount code", "كود الخصم")}><Text value={b.code} onChange={(code) => set({ code })} dir="ltr" /></Field>}
          </>
        )}
        {picking && (
          <DiscountPicker
            ar={ar}
            current={b.discountId}
            onClose={() => setPicking(false)}
            onPick={(d) => {
              fromDiscount(d);
              setPicking(false);
            }}
          />
        )}
      </Group>
      <Group title={L(ar, "Content", "المحتوى")}>
        <div className="-mx-2">
          <ContentRow ar={ar} label={L(ar, "Header", "الهيدر")} icon={ico.lines} shown={Boolean(b.showHeader)} onToggle={() => set({ showHeader: !b.showHeader })} onOpen={() => openSub("d_header", L(ar, "Header", "الهيدر"))} />
          <ContentRow ar={ar} label={L(ar, "Title", "العنوان")} icon={ico.title} shown={on(b.showTitle)} onToggle={() => set({ showTitle: !on(b.showTitle) })} onOpen={() => openSub("d_title", L(ar, "Title", "العنوان"))} />
          <ContentRow ar={ar} label={L(ar, "Description", "الوصف")} icon={ico.lines} shown={on(b.showDescription)} onToggle={() => set({ showDescription: !on(b.showDescription) })} onOpen={() => openSub("d_description", L(ar, "Description", "الوصف"))} />
          <ContentRow ar={ar} label={L(ar, "Discount code", "كود الخصم")} icon={ico.price} shown={on(b.showCode)} onToggle={() => set({ showCode: !on(b.showCode) })} />
          <ContentRow ar={ar} label={L(ar, "Button", "الزرار")} icon={ico.button} shown={on(b.showButton)} onToggle={() => set({ showButton: !on(b.showButton) })} onOpen={() => openSub("d_button", L(ar, "Button", "الزرار"))} />
          <ContentRow ar={ar} label={L(ar, "Requirements", "الشروط")} icon={ico.lines} shown={Boolean(b.showRequirements)} onToggle={() => set({ showRequirements: !b.showRequirements })} onOpen={() => openSub("d_requirements", L(ar, "Requirements", "الشروط"))} />
        </div>
      </Group>
      <SectionLayout block={b} set={set} ar={ar}>
        <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
        <ColorRow label={L(ar, "Code border", "إطار الكود")} value={b.accent} onChange={(accent) => set({ accent })} />
        <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

/** The drill-in pages added in Phase 2 (product description and checkout button, collection, discount). */
function SubBody2({ block: b, set, ar, which, openSub }: { block: EmailBlock; set: Upd<EmailBlock>; ar: boolean; which: string; openSub: (key: string, title: string) => void }): ReactNode {
  if (b.type === "products") {
    if (which === "description")
      return (
        <Group title={L(ar, "Style", "الشكل")}>
          <p className="text-xs text-ink-soft">{L(ar, "The product's own description, shortened to two lines.", "وصف المنتج نفسه، متقصّر لسطرين.")}</p>
          <ColorRow label={L(ar, "Text color", "لون النص")} value={b.descriptionColor ?? b.textColor ?? "#333333"} onChange={(descriptionColor) => set({ descriptionColor })} />
        </Group>
      );
    if (which === "buttons")
      return (
        <>
          <Group title={L(ar, "Standard checkout", "الدفع العادي")}>
            <div className="-mx-2">
              <ContentRow ar={ar} label={L(ar, "Checkout button", "زرار الدفع")} icon={ico.button} shown onOpen={() => openSub("checkout", L(ar, "Checkout button", "زرار الدفع"))} />
            </div>
          </Group>
          {/* A wallet button needs a wallet the store can take payments with; none is offered yet. */}
          <Group title={L(ar, "Wallet", "المحفظة")}>
            <p className="text-sm text-ink-muted">
              {L(ar, "Add a wallet button to your email by activating a wallet. ", "ضيفي زرار محفظة للإيميل لما تفعّلي محفظة دفع. ")}
              <a href="/settings/payments" target="_blank" className="font-medium text-blue-600 hover:underline">{L(ar, "Manage payment methods", "إدارة طرق الدفع")}</a>
            </p>
            <button type="button" disabled title={L(ar, "Coming soon", "قريبًا")} className="h-9 w-full rounded-lg border border-line text-sm font-medium text-ink-soft">
              {L(ar, "Add wallet button", "إضافة زرار المحفظة")}
            </button>
          </Group>
          <Group title={L(ar, "Button styles", "شكل الزراير")}>
            <ShapePicker value={b.buttonShape ?? "square"} onChange={(buttonShape) => set({ buttonShape })} ar={ar} />
            <WidthSelect value={buttonWidthOf(b.buttonWidth, b.buttonFull ?? true)} onChange={(buttonWidth) => set({ buttonWidth, buttonFull: undefined })} ar={ar} />
          </Group>
        </>
      );
    if (which === "checkout")
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText ?? "Checkout"} onChange={(buttonText) => set({ buttonText })} /></Field>
            <Field label={L(ar, "Note under the button", "ملاحظة تحت الزرار")}><Text value={b.checkoutNote ?? ""} onChange={(checkoutNote) => set({ checkoutNote })} placeholder={L(ar, "Optional", "اختياري")} /></Field>
          </Group>
          <Group title={L(ar, "Style", "الشكل")}>
            <FontSelect value={b.buttonFont} onChange={(buttonFont) => set({ buttonFont: buttonFont || undefined })} ar={ar} />
            <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.buttonSize ?? 15} min={10} max={32} onChange={(buttonSize) => set({ buttonSize })} /></Field>
            <ColorRow label={L(ar, "Button color", "لون الزرار")} value={b.buttonBg ?? "#111111"} onChange={(buttonBg) => set({ buttonBg })} />
            <ColorRow label={L(ar, "Label color", "لون النص")} value={b.buttonColor ?? "#ffffff"} onChange={(buttonColor) => set({ buttonColor })} />
            <Field label={L(ar, "Fill", "التعبئة")}>
              <Segmented value={b.buttonOutline ? "outline" : "fill"} onChange={(v) => set({ buttonOutline: v === "outline" })} options={[{ v: "fill", label: L(ar, "Fill", "مليان") }, { v: "outline", label: L(ar, "Outline", "إطار") }]} />
            </Field>
          </Group>
        </>
      );
  }
  if (b.type === "collection") {
    if (which === "c_title")
      return (
        <Group title={L(ar, "Style", "الشكل")}>
          <FontSelect value={b.titleFont} onChange={(titleFont) => set({ titleFont: titleFont || undefined })} ar={ar} />
          <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.titleSize ?? 18} min={10} max={40} onChange={(titleSize) => set({ titleSize })} /></Field>
        </Group>
      );
    if (which === "c_button")
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
            <p className="text-xs text-ink-soft">{L(ar, "Each button opens its own collection.", "كل زرار بيفتح المجموعة بتاعته.")}</p>
          </Group>
          <Group title={L(ar, "Style", "الشكل")}>
            <ColorRow label={L(ar, "Button color", "لون الزرار")} value={b.buttonBg ?? "#111111"} onChange={(buttonBg) => set({ buttonBg })} />
            <ColorRow label={L(ar, "Label color", "لون النص")} value={b.buttonColor ?? "#ffffff"} onChange={(buttonColor) => set({ buttonColor })} />
            <ShapePicker value={b.buttonShape ?? "square"} onChange={(buttonShape) => set({ buttonShape })} ar={ar} />
          </Group>
        </>
      );
  }
  if (b.type === "discount") {
    const auto = (text: string) => <p className="text-xs text-ink-soft">{text}</p>;
    switch (which) {
      case "d_header":
        return (
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Header", "الهيدر")}><Text value={b.header ?? ""} onChange={(header) => set({ header })} /></Field>
          </Group>
        );
      case "d_title":
        return (
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Title", "العنوان")}><Text value={b.title} onChange={(title) => set({ title })} /></Field>
            {auto(L(ar, "Filled in from the discount when you pick it; Refresh fills it in again.", "بيتكتب من الخصم لما تختاريه؛ «تحديث» بيكتبه تاني."))}
          </Group>
        );
      case "d_description":
        return (
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Description", "الوصف")}><Area value={b.text} onChange={(text) => set({ text })} rows={3} /></Field>
          </Group>
        );
      case "d_button":
        return (
          <>
            <Group title={L(ar, "Content", "المحتوى")}>
              <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
              <Field label={L(ar, "After applying, open", "بعد التطبيق افتحي")}><Text value={b.redirect ?? "/"} onChange={(redirect) => set({ redirect })} placeholder="/" dir="ltr" /></Field>
              {auto(L(ar, "The button saves the code for checkout, then opens this page of the store (/ is the home page, e.g. /collections/sale).", "الزرار بيحفظ الكود لصفحة الدفع، وبعدين يفتح الصفحة دي من المتجر (/ هي الرئيسية، مثلاً /collections/sale)."))}
            </Group>
            <Group title={L(ar, "Style", "الشكل")}>
              <ColorRow label={L(ar, "Button color", "لون الزرار")} value={b.buttonBg ?? b.accent ?? "#111111"} onChange={(buttonBg) => set({ buttonBg })} />
              <ColorRow label={L(ar, "Label color", "لون النص")} value={b.buttonColor ?? "#ffffff"} onChange={(buttonColor) => set({ buttonColor })} />
              <ShapePicker value={b.buttonShape ?? "rounded"} onChange={(buttonShape) => set({ buttonShape })} ar={ar} />
              <WidthSelect value={buttonWidthOf(b.buttonWidth)} onChange={(buttonWidth) => set({ buttonWidth })} ar={ar} />
            </Group>
          </>
        );
      case "d_requirements":
        return (
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Requirements", "الشروط")}><Area value={b.requirements ?? ""} onChange={(requirements) => set({ requirements })} rows={3} /></Field>
            {auto(L(ar, "Filled in from the discount (minimum purchase, end date…).", "بتتكتب من الخصم (أقل مبلغ، تاريخ الانتهاء…)."))}
          </Group>
        );
    }
  }
  return null;
}

// ---- Phase 3 panels: video, countdown, image with text, multicolumn, custom HTML ----

type VideoBlock = Extract<EmailBlock, { type: "video" }>;
type CountdownBlock = Extract<EmailBlock, { type: "countdown" }>;
type ImageTextBlock = Extract<EmailBlock, { type: "imagetext" }>;
type ColumnsBlock = Extract<EmailBlock, { type: "columns" }>;
type HtmlBlock = Extract<EmailBlock, { type: "html" }>;
type P3<B> = { b: B; set: Upd<EmailBlock>; ar: boolean };

const warnCls = "rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800";

function VideoPanel({ b, set, ar }: P3<VideoBlock>) {
  const url = b.href.trim();
  const notVideo = url !== "" && url !== "https://" && !videoInfo(url);
  return (
    <>
      <Group title={L(ar, "Content", "المحتوى")}>
        <Field label={L(ar, "URL", "الرابط")}>
          <Text value={b.href} onChange={(href) => set({ href })} placeholder="https://" dir="ltr" />
        </Field>
        <p className="-mt-1 text-xs text-ink-soft">{L(ar, "Accepts YouTube or Vimeo links", "بيقبل روابط YouTube أو Vimeo")}</p>
        {notVideo && <p className={warnCls}>{L(ar, "This isn't a YouTube or Vimeo link, so there's no thumbnail to show.", "ده مش رابط YouTube أو Vimeo، فمفيش صورة للفيديو تظهر.")}</p>}
        <p className="text-xs text-ink-soft">{L(ar, "Email apps can't play video: the email shows the video's thumbnail with ▶, and opens the video when clicked.", "برامج الإيميل مش بتشغّل فيديو: الإيميل بيعرض صورة الفيديو وعليها ▶، ولما تدوسي عليها بيفتح الفيديو.")}</p>
        {/* Older sections had their own picture and caption: kept until removed. */}
        {b.thumb && <ImageField label={L(ar, "Custom thumbnail", "صورة مخصصة")} value={b.thumb} onChange={(thumb) => set({ thumb })} ar={ar} />}
        {b.caption ? <Field label={L(ar, "Caption", "تعليق")}><Text value={b.caption} onChange={(caption) => set({ caption })} /></Field> : null}
      </Group>
      <SectionLayout block={b} set={set} ar={ar} />
    </>
  );
}

function CountdownPanel({ b: raw, set: setRaw, ar, tz, tzMissing }: P3<CountdownBlock> & { tz: string; tzMissing: boolean }) {
  // An older countdown is shown, and saved on the first change, in today's fields.
  const b = upgradeCountdown(raw);
  const set: Upd<EmailBlock> = (patch) => setRaw(b === raw ? patch : ({ ...b, ...patch } as Partial<EmailBlock>));
  const [date, time = "00:00"] = countdownEnd(b).split("T");
  const expired = wallTimeToEpoch(`${date}T${time}`, tz) <= Date.now();
  return (
    <>
      <Group title={L(ar, "Content", "المحتوى")}>
        <div className="flex items-center gap-1.5 text-sm font-medium text-ink">
          {L(ar, "Fixed timer", "تايمر ثابت")}
          <Info text={L(ar, "Every recipient counts down to the same end time.", "كل اللي هيستلموا الإيميل بيعدّوا لنفس وقت الانتهاء.")} />
        </div>
        <Field label={L(ar, "End date", "تاريخ الانتهاء")}>
          <input type="date" value={date} onChange={(e) => e.target.value && set({ endDate: e.target.value, endTime: time })} className={inputCls} />
        </Field>
        <Field label={L(ar, `End time (${tzLabel(tz)})`, `وقت الانتهاء (${tzLabel(tz)})`)}>
          <input type="time" value={time} onChange={(e) => e.target.value && set({ endDate: date, endTime: e.target.value })} className={inputCls} />
        </Field>
        {tzMissing && <p className={warnCls}>{L(ar, "Your store's timezone isn't set, so times are in UTC. Set it in Settings → General.", "المنطقة الزمنية للمتجر مش متظبطة، فالأوقات بتوقيت UTC. ظبطيها من الإعدادات ← عام.")}</p>}
        {expired && <p className={warnCls}>{L(ar, "This time has passed: the email shows 00:00:00:00.", "الوقت ده عدّى: الإيميل هيعرض 00:00:00:00.")}</p>}
        <LinkInput value={b.href ?? ""} onChange={(href) => set({ href })} ar={ar} label={L(ar, "URL", "الرابط")} />
        {b.heading ? <Field label={L(ar, "Heading", "العنوان")}><Text value={b.heading} onChange={(heading) => set({ heading })} /></Field> : null}
        <p className="text-xs text-ink-soft">{L(ar, "The timer is a picture made each time the email is opened, so it's always right.", "التايمر صورة بتتعمل كل مرة الإيميل يتفتح، فبيبقى مظبوط دايمًا.")}</p>
      </Group>
      <Group title={L(ar, "Style", "الشكل")}>
        <FontSelect value={b.font ?? "futura"} onChange={(font) => set({ font: font || undefined })} ar={ar} />
        <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color || "#000000"} onChange={(color) => set({ color })} />
        <Check label={L(ar, "Hide labels", "إخفاء الكلمات (أيام، ساعات…)")} checked={Boolean(b.hideLabels)} onChange={(hideLabels) => set({ hideLabels })} />
      </Group>
      <SectionLayout block={b} set={set} ar={ar} />
    </>
  );
}

const SHAPES: ImageShape[] = ["none", "square", "rounded", "arch", "circle"];
const shapeName = (v: ImageShape, ar: boolean) =>
  v === "none" ? L(ar, "None", "بدون") : v === "square" ? L(ar, "Square", "مربع") : v === "rounded" ? L(ar, "Rounded corners", "حواف مدوّرة") : v === "arch" ? L(ar, "Arch", "قوس") : L(ar, "Circle", "دايرة");
function ShapeIcon({ v }: { v: ImageShape }) {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      {v === "none" ? <><rect x="2" y="3" width="12" height="10" strokeDasharray="2 2" /></> : v === "arch" ? <path d="M3 14V7a5 5 0 0 1 10 0v7Z" /> : <rect x="2" y="2" width="12" height="12" rx={v === "square" ? 0 : v === "rounded" ? 3 : 6} />}
    </svg>
  );
}

/** Image shape: a select whose options each have their icon (None, Square, Rounded corners, Arch, Circle). */
function ImageShapeField({ value, onChange, ar }: { value: ImageShape; onChange: (v: ImageShape) => void; ar: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  return (
    <Field label={L(ar, "Image shape", "شكل الصورة")}>
      <div ref={ref} className="relative">
        <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${inputCls} flex items-center gap-2 text-start`}>
          <ShapeIcon v={value} />
          <span className="flex-1">{shapeName(value, ar)}</span>
          <IcChevron className="h-3.5 w-3.5 rotate-90 text-ink-muted" />
        </button>
        {open && (
          <ul role="listbox" aria-label={L(ar, "Image shape", "شكل الصورة")} className="absolute inset-x-0 top-11 z-30 rounded-lg border border-line bg-surface p-1 shadow-lg">
            {SHAPES.map((v) => (
              <li key={v}>
                <button type="button" role="option" aria-selected={v === value} onClick={() => { onChange(v); setOpen(false); }} className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-sm text-ink hover:bg-surface-hover ${v === value ? "bg-surface-page font-medium" : ""}`}>
                  <ShapeIcon v={v} />
                  {shapeName(v, ar)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Field>
  );
}

/** The rows of Image with text, or of one column: [Image] [Text] [Button]. */
function TBRows({ shown, toggle, open, ar }: { shown: { image: boolean; text: boolean; button: boolean }; toggle: (k: "image" | "text" | "button") => void; open: (k: "image" | "text" | "button", title: string) => void; ar: boolean }) {
  const t = { image: L(ar, "Image", "الصورة"), text: L(ar, "Text", "النص"), button: L(ar, "Button", "الزرار") };
  return (
    <div className="-mx-2">
      <ContentRow ar={ar} label={t.image} icon={ico.image} shown={shown.image} onToggle={() => toggle("image")} onOpen={() => open("image", t.image)} />
      <ContentRow ar={ar} label={t.text} icon={ico.lines} shown={shown.text} onToggle={() => toggle("text")} onOpen={() => open("text", t.text)} />
      <ContentRow ar={ar} label={t.button} icon={ico.button} shown={shown.button} onToggle={() => toggle("button")} onOpen={() => open("button", t.button)} />
    </div>
  );
}

function ImageTextPanel({ b, set, ar, openSub, dir }: P3<ImageTextBlock> & { openSub: (key: string, title: string) => void; dir: "ltr" | "rtl" }) {
  const shown = { image: b.showImage !== false, text: b.showText !== false, button: b.showButton !== false };
  const key = { image: "showImage", text: "showText", button: "showButton" } as const;
  return (
    <>
      {/* The image is always shown: its row has no eye. */}
      <Group title={L(ar, "Image", "الصورة")}>
        <div className="-mx-2">
          <ContentRow ar={ar} label={L(ar, "Image", "الصورة")} icon={ico.image} shown onOpen={() => openSub("it:image", L(ar, "Image", "الصورة"))} />
        </div>
      </Group>
      <Group title={L(ar, "Content", "المحتوى")}>
        <div className="-mx-2">
          <ContentRow ar={ar} label={L(ar, "Text", "النص")} icon={ico.lines} shown={shown.text} onToggle={() => set({ [key.text]: !shown.text } as Partial<EmailBlock>)} onOpen={() => openSub("it:text", L(ar, "Text", "النص"))} />
          <ContentRow ar={ar} label={L(ar, "Button", "الزرار")} icon={ico.button} shown={shown.button} onToggle={() => set({ [key.button]: !shown.button } as Partial<EmailBlock>)} onOpen={() => openSub("it:button", L(ar, "Button", "الزرار"))} />
        </div>
      </Group>
      <SectionLayout block={b} set={set} ar={ar}>
        <Field label={L(ar, "Position", "مكان الصورة")}>
          <Segmented value={b.imageSide} onChange={(imageSide) => set({ imageSide })} options={[{ v: "left", label: L(ar, "Left", "شمال") }, { v: "right", label: L(ar, "Right", "يمين") }]} />
        </Field>
        <p className="-mt-1 text-xs text-ink-soft">{L(ar, "On phones the image goes on top.", "على الموبايل الصورة بتبقى فوق.")}</p>
        <AlignField value={b.align ?? (dir === "rtl" ? "right" : "left")} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

const ORDINAL = [
  ["Column one", "العمود الأول"],
  ["Column two", "العمود التاني"],
  ["Column three", "العمود التالت"],
];

function ColumnsPanel({ b, set, ar, openSub, dir }: P3<ColumnsBlock> & { openSub: (key: string, title: string) => void; dir: "ltr" | "rtl" }) {
  return (
    <>
      <Group title={L(ar, "Columns", "الأعمدة")}>
        <div className="-mx-2">
          {b.items.slice(0, 3).map((_, i) => {
            const t = L(ar, ORDINAL[i][0], ORDINAL[i][1]);
            return <ContentRow key={i} ar={ar} label={t} icon={ico.image} shown onOpen={() => openSub(`col:${i}`, t)} />;
          })}
        </div>
      </Group>
      <SectionLayout
        block={b}
        set={set}
        ar={ar}
        after={<Check label={L(ar, "Show column spacing", "مسافة بين الأعمدة")} checked={b.spacing !== false} onChange={(spacing) => set({ spacing })} />}
      >
        <Field label={L(ar, "Position", "مكان الصورة")}>
          <Segmented value={b.position ?? "top"} onChange={(position) => set({ position })} options={[{ v: "top", label: L(ar, "Top", "فوق") }, { v: "bottom", label: L(ar, "Bottom", "تحت") }]} />
        </Field>
        <AlignField value={b.align ?? (dir === "rtl" ? "right" : "left")} onChange={(align) => set({ align })} ar={ar} />
      </SectionLayout>
    </>
  );
}

/** Text styling shared by Image with text and every column. */
function TextStyle({ b, set, ar, shared }: P3<ImageTextBlock | ColumnsBlock> & { shared?: boolean }) {
  return (
    <Group title={L(ar, "Style", "الشكل")}>
      {shared && <p className="text-xs text-ink-soft">{L(ar, "Applies to every column.", "بيتطبق على كل الأعمدة.")}</p>}
      <FontSelect value={b.textFont} onChange={(textFont) => set({ textFont: textFont || undefined })} ar={ar} />
      <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.textSize ?? 16} min={10} max={40} onChange={(textSize) => set({ textSize })} /></Field>
      <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color || "#000000"} onChange={(color) => set({ color })} />
      <ColorRow label={L(ar, "Link color", "لون الروابط")} value={b.linkColor ?? b.color ?? "#000000"} onChange={(linkColor) => set({ linkColor })} />
    </Group>
  );
}

function ButtonStyle({ b, set, ar, shared }: P3<ImageTextBlock | ColumnsBlock> & { shared?: boolean }) {
  return (
    <Group title={L(ar, "Style", "الشكل")}>
      {shared && <p className="text-xs text-ink-soft">{L(ar, "Applies to every column.", "بيتطبق على كل الأعمدة.")}</p>}
      <FontSelect value={b.buttonFont} onChange={(buttonFont) => set({ buttonFont: buttonFont || undefined })} ar={ar} />
      <Field label={L(ar, "Font size", "حجم الخط")}><Num value={b.buttonSize ?? 16} min={10} max={32} onChange={(buttonSize) => set({ buttonSize })} /></Field>
      <ColorRow label={L(ar, "Text color", "لون النص")} value={b.buttonColor ?? "#FFFFFF"} onChange={(buttonColor) => set({ buttonColor })} />
      <ColorRow label={L(ar, "Button color", "لون الزرار")} value={b.buttonBg ?? "#000000"} onChange={(buttonBg) => set({ buttonBg })} />
      <Field label={L(ar, "Fill", "التعبئة")}>
        <Segmented value={b.buttonOutline ? "outline" : "solid"} onChange={(v) => set({ buttonOutline: v === "outline" })} options={[{ v: "solid", label: L(ar, "Solid", "ممتلئ") }, { v: "outline", label: L(ar, "Outline", "إطار") }]} />
      </Field>
      <ShapePicker value={b.buttonShape ?? "rounded"} onChange={(buttonShape) => set({ buttonShape })} ar={ar} />
      <WidthSelect value={buttonWidthOf(b.buttonWidth, b.buttonFull)} onChange={(buttonWidth) => set({ buttonWidth, buttonFull: undefined } as Partial<EmailBlock>)} ar={ar} />
    </Group>
  );
}

const inlineHint = (ar: boolean) => (
  <p className="text-xs text-ink-soft">{L(ar, "You can also type straight into the email. **bold**, *italic*, [link](https://…) and {{first_name}} work here.", "تقدري تكتبي في الإيميل نفسه كمان. **عريض** و *مائل* و [رابط](https://…) و {{first_name}} بيشتغلوا هنا.")}</p>
);

/** The pages behind Image with text's rows (it:image…) and Multicolumn's columns (col:0, col:0:image…). */
function LayoutSub({ b, set, ar, which, openSub }: P3<ImageTextBlock | ColumnsBlock> & { which: string; openSub: (key: string, title: string) => void }) {
  // One shape of fields for both: Image with text keeps them on the section, a column on its item.
  let item: { image: string; alt: string; imageHref: string; text: string; buttonText: string; href: string; shown: Record<"image" | "text" | "button", boolean> };
  let setItem: (patch: Partial<ColumnItem>) => void;
  let page: string;
  let shared = false;
  if (b.type === "imagetext") {
    if (!which.startsWith("it:")) return null;
    page = which.slice(3);
    item = { image: b.image, alt: b.alt ?? "", imageHref: b.imageHref ?? "", text: b.text, buttonText: b.buttonText, href: b.href, shown: { image: b.showImage !== false, text: b.showText !== false, button: b.showButton !== false } };
    setItem = (patch) => set(patch as Partial<EmailBlock>);
  } else {
    const m = /^col:(\d)(?::(\w+))?$/.exec(which);
    if (!m) return null;
    const i = Number(m[1]);
    const it = b.items[i];
    if (!it) return null;
    shared = true;
    setItem = (patch) => set({ items: b.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
    item = { image: it.image, alt: it.alt ?? "", imageHref: it.imageHref ?? "", text: it.text, buttonText: it.buttonText ?? "", href: it.href, shown: { image: it.showImage !== false, text: it.showText !== false, button: it.showButton !== false } };
    if (!m[2]) {
      const key = { image: "showImage", text: "showText", button: "showButton" } as const;
      return (
        <Group title={L(ar, "Content", "المحتوى")}>
          <TBRows shown={item.shown} ar={ar} toggle={(k) => setItem({ [key[k]]: !item.shown[k] })} open={(k, t) => openSub(`col:${i}:${k}`, t)} />
          {it.title && (
            <Field label={L(ar, "Title (older section)", "العنوان (سكشن قديم)")}><Text value={it.title} onChange={(title) => setItem({ title })} /></Field>
          )}
        </Group>
      );
    }
    page = m[2];
  }
  if (page === "image")
    return (
      <>
        <Group title={L(ar, "Image", "الصورة")}>
          <ImageField label={L(ar, "File", "الملف")} value={item.image} onChange={(image) => setItem({ image })} ar={ar} freeImages />
          <Field label={L(ar, "Alt text (optional)", "وصف الصورة (اختياري)")}><Text value={item.alt} onChange={(alt) => setItem({ alt })} placeholder={L(ar, "What the image shows", "الصورة فيها إيه")} /></Field>
          <LinkInput value={item.imageHref} onChange={(imageHref) => setItem({ imageHref })} ar={ar} label={L(ar, "URL", "الرابط")} />
        </Group>
        <Group title={L(ar, "Style", "الشكل")}>
          {shared && <p className="text-xs text-ink-soft">{L(ar, "The shape applies to every column.", "الشكل بيتطبق على كل الأعمدة.")}</p>}
          <ImageShapeField value={b.imageShape ?? (b.type === "imagetext" ? "square" : "none")} onChange={(imageShape) => set({ imageShape })} ar={ar} />
        </Group>
      </>
    );
  if (page === "text")
    return (
      <>
        <Group title={L(ar, "Content", "المحتوى")}>
          <Area value={item.text} onChange={(text) => setItem({ text })} rows={5} />
          {inlineHint(ar)}
        </Group>
        <TextStyle b={b} set={set} ar={ar} shared={shared} />
      </>
    );
  if (page === "button")
    return (
      <>
        {/* The label is edited on the canvas only, as in Shopify. */}
        <Group title={L(ar, "Content", "المحتوى")}>
          <LinkInput value={item.href} onChange={(href) => setItem({ href })} ar={ar} label={L(ar, "URL", "الرابط")} />
          <p className="text-xs text-ink-soft">{L(ar, "Edit the button's label in the email.", "عدّلي نص الزرار من الإيميل نفسه.")}</p>
        </Group>
        <ButtonStyle b={b} set={set} ar={ar} shared={shared} />
      </>
    );
  return null;
}

/** A plain code editor: line numbers beside a textarea; Tab indents. */
function CodeEditor({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const gutter = useRef<HTMLDivElement>(null);
  const lines = Math.max(12, value.split("\n").length);
  return (
    <div dir="ltr" className="flex h-80 overflow-hidden rounded-lg border border-line bg-surface font-mono text-xs leading-5 focus-within:border-brand-600">
      <div ref={gutter} aria-hidden className="w-9 shrink-0 select-none overflow-hidden border-e border-line bg-surface-page py-2 pe-1.5 text-end text-ink-soft">
        {Array.from({ length: lines }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
        <div className="h-8" />
      </div>
      <textarea
        aria-label={label}
        value={value}
        spellCheck={false}
        wrap="off"
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
        }}
        onKeyDown={(e) => {
          if (e.key !== "Tab" || e.shiftKey) return;
          e.preventDefault();
          const el = e.currentTarget;
          el.setRangeText("  ", el.selectionStart, el.selectionEnd, "end");
          onChange(el.value);
        }}
        className="min-w-0 flex-1 resize-none whitespace-pre bg-transparent px-2 py-2 pb-8 text-ink outline-none"
      />
    </div>
  );
}

const HTML_VARS = [
  ...MERGE_TAGS.map((t) => t.tag),
  "{{customer.first_name}}",
  "{{shop.name}}",
  "{{discount.code}}",
  "{{unsubscribe.url}}",
];

function HtmlPanel({ b, set, ar }: P3<HtmlBlock>) {
  const [copied, setCopied] = useState("");
  return (
    <>
      <Group title={L(ar, "Code", "الكود")}>
        <p className="text-xs text-ink-soft">
          {L(ar, "Add a custom section with HTML and template variables.", "ضيفي سكشن مخصص بـ HTML ومتغيرات القالب.")}{" "}
          <a href="https://www.caniemail.com/" target="_blank" rel="noreferrer" className="text-ink underline">{L(ar, "What works in email", "إيه اللي بيشتغل في الإيميل")}</a>
        </p>
        <CodeEditor value={b.html} onChange={(html) => set({ html })} label={L(ar, "HTML", "HTML")} />
        <p className="text-xs text-ink-soft">{L(ar, "Tables and inline styles work best in email. Scripts, forms and event handlers are removed when you save.", "الجداول والـ inline styles هي الأنسب للإيميل. الـ scripts والفورمز والـ event handlers بتتشال وقت الحفظ.")}</p>
      </Group>
      <Group title={L(ar, "Variables", "المتغيرات")}>
        <p className="text-xs text-ink-soft">{L(ar, "Click one to copy it.", "دوسي على أي واحد علشان تنسخيه.")}</p>
        <div className="flex flex-wrap gap-1.5" dir="ltr">
          {HTML_VARS.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(v);
                setCopied(v);
                setTimeout(() => setCopied((c) => (c === v ? "" : c)), 1200);
              }}
              className="rounded-md border border-line bg-surface-page px-2 py-1 font-mono text-[11px] text-ink hover:border-ink-soft"
            >
              {copied === v ? L(ar, "Copied", "اتنسخ") : v}
            </button>
          ))}
        </div>
      </Group>
      <SectionLayout block={b} set={set} ar={ar} />
    </>
  );
}
