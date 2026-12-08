"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ImagePicker } from "@/components/image-picker";
import { IcEye, IcEyeOff, IcChevron, IcX, IcSearch } from "@/components/icons";
import { listStoreProducts, type StoreProduct } from "@/app/store/actions";
import { listCollections } from "@/app/(admin)/collections/actions";
import type { Collection } from "@/lib/collections";
import { SOCIAL_NETWORKS } from "@/lib/social-icons";
import { BLOCK_LABELS, EMAIL_FONTS, type Align, type ButtonShape, type ImageShape, type EmailBlock, type EmailProduct, type EmailTheme, type ColumnItem } from "@/lib/email";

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

/** Shopify's font dropdown, with the "A" glyph in front. */
function FontSelect({ value, onChange, ar }: { value: string | undefined; onChange: (v: string) => void; ar: boolean }) {
  return (
    <Field label={L(ar, "Font", "الخط")}>

      <div className="relative">
        <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 font-serif text-[15px] text-ink-muted">A</span>
        <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} className={`${inputCls} appearance-none ps-8 pe-8`}>
          {EMAIL_FONTS.map((f) => (
            <option key={f.key} value={f.key} style={f.css ? { fontFamily: f.css } : undefined}>
              {f.key === "" ? L(ar, "Default (email font)", "الافتراضي (خط الإيميل)") : f.label}
            </option>
          ))}
        </select>
        <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-[10px] leading-[0.6] text-ink-muted">▲<br />▼</span>
      </div>
      <span className="mt-1 flex items-center gap-1 text-xs text-ink-soft">
        <Info text={L(ar, "Some email apps don't have every font and show a similar one instead.", "بعض برامج الإيميل مش عندها كل الخطوط، فبتعرض خط شبهه.")} />
        {L(ar, "Some inboxes use a fallback font.", "بعض البرامج بتستخدم خط بديل.")}
      </span>
    </Field>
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

function ImageField({ label, value, onChange, ar, name, freeImages }: { label: string; value: string; onChange: (v: string) => void; ar: boolean; name?: string; freeImages?: boolean }) {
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

// ---- product picker ------------------------------------------------------------

function ProductPicker({ ar, onPick, onClose }: { ar: boolean; onPick: (p: EmailProduct[]) => void; onClose: () => void }) {
  const [list, setList] = useState<StoreProduct[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    listStoreProducts().then((r) => (r.ok ? setList(r.data) : setErr(r.error)));
  }, []);
  const shown = (list ?? []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line bg-surface-page px-5 py-3">
          <div className="flex-1 text-[15px] font-semibold text-ink">{L(ar, "Add products", "إضافة منتجات")}</div>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
        </div>
        <div className="border-b border-line p-3">
          <div className="relative">
            <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search products", "ابحث عن منتج")} className={`${inputCls} ps-8`} />
          </div>
        </div>
        <div className="min-h-[12rem] flex-1 overflow-y-auto">
          {err ? (
            <p className="p-6 text-center text-sm text-rose-600">{err}</p>
          ) : !list ? (
            <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
          ) : shown.length === 0 ? (
            <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "No products found.", "لا توجد منتجات.")}</p>
          ) : (
            shown.map((p) => (
              <label key={p.id} className="flex cursor-pointer items-center gap-3 border-b border-line px-5 py-2.5 hover:bg-surface-hover">
                <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} className="h-4 w-4 accent-black" />
                <span className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-line bg-surface-page">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.image ? <img src={p.image} alt="" className="h-full w-full object-cover" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink">{p.name}</span>
                <span className="text-xs text-ink-soft">{p.priceMin != null ? `${p.priceMin} EGP` : ""}</span>
              </label>
            ))
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button onClick={onClose} className="h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover">{L(ar, "Cancel", "إلغاء")}</button>
          <button
            disabled={picked.size === 0}
            onClick={() =>
              onPick(
                (list ?? [])
                  .filter((p) => picked.has(p.id))
                  .map((p) => ({ title: p.name, price: p.priceMin != null ? `${p.priceMin} EGP` : "", compareAt: compareAtOf(p), image: p.image ?? "", href: `${typeof window !== "undefined" ? window.location.origin : ""}/store/product/${p.id}` })),
              )
            }
            className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-40"
          >
            {L(ar, "Add", "إضافة")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The cheapest variant's "was" price, when it is above what it sells for. */
function compareAtOf(p: StoreProduct): string {
  const v = p.variants.find((x) => x.price === p.priceMin && x.compareAt != null && x.compareAt > (x.price ?? 0));
  return v ? `${v.compareAt} EGP` : "";
}

/** Pick one of the store's collections: sets its link, and its title and picture when empty. */
function CollectionPicker({ ar, current, onPick, onClose }: { ar: boolean; current?: string; onPick: (c: Collection) => void; onClose: () => void }) {
  const [list, setList] = useState<Collection[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    listCollections().then((r) => (r.ok ? setList(r.data) : setErr(r.error)));
  }, []);
  const shown = (list ?? []).filter((c) => !q || c.title.toLowerCase().includes(q.toLowerCase()));
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line bg-surface-page px-5 py-3">
          <div className="flex-1 text-[15px] font-semibold text-ink">{L(ar, "Select collection", "اختيار مجموعة")}</div>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
        </div>
        <div className="border-b border-line p-3">
          <div className="relative">
            <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search collections", "ابحث عن مجموعة")} className={`${inputCls} ps-8`} />
          </div>
        </div>
        <div className="min-h-[12rem] flex-1 overflow-y-auto">
          {err ? (
            <p className="p-6 text-center text-sm text-rose-600">{err}</p>
          ) : !list ? (
            <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
          ) : shown.length === 0 ? (
            <div className="p-6 text-center text-sm text-ink-soft">
              {L(ar, "No collections yet.", "مفيش مجموعات لسه.")}{" "}
              <a href="/collections" className="text-brand-600 hover:underline">{L(ar, "Create one", "اعملي واحدة")}</a>
            </div>
          ) : (
            shown.map((c) => (
              <button key={c.id} onClick={() => onPick(c)} className={`flex w-full items-center gap-3 border-b border-line px-5 py-2.5 text-start hover:bg-surface-hover ${current === c.handle ? "bg-surface-hover" : ""}`}>
                <span className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-line bg-surface-page">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.imageUrl ? <img src={c.imageUrl} alt="" className="h-full w-full object-cover" /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{c.title}</span>
                  {!c.isPublished && <span className="text-xs text-amber-600">{L(ar, "Hidden from the store", "مخفية من المتجر")}</span>}
                </span>
                {current === c.handle && <span className="text-sm">✓</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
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

type Sub = { key: string; title: string } | null;

export function SectionSettings({ block, onChange, onClose, ar }: { block: EmailBlock; onChange: (b: EmailBlock) => void; onClose: () => void; ar: boolean }) {
  const set = (patch: Partial<EmailBlock>) => onChange({ ...block, ...patch } as EmailBlock);
  const title = ar ? BLOCK_LABELS[block.type].ar : BLOCK_LABELS[block.type].en;
  // A content row's own page (Shopify's "‹ Title"); back to the section when another one is selected.
  const [sub, setSub] = useState<Sub>(null);
  useEffect(() => setSub(null), [block.id]);
  const subBody = sub ? <SubBody block={block} set={set} ar={ar} which={sub.key} /> : null;
  return (
    <div>
      {sub && subBody ? (
        <>
          <SubHeader title={sub.title} onBack={() => setSub(null)} ar={ar} />
          {subBody}
        </>
      ) : (
        <>
          <PanelHeader title={title} onClose={onClose} ar={ar} />
          <Body block={block} set={set} ar={ar} openSub={(key, t) => setSub({ key, title: t })} />
        </>
      )}
    </div>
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
function SubBody({ block: b, set, ar, which }: { block: EmailBlock; set: Upd<EmailBlock>; ar: boolean; which: string }) {
  if (b.type === "footer") return <FooterSub block={b} set={set} ar={ar} which={which} />;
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

function Body({ block: b, set, ar, openSub }: { block: EmailBlock; set: Upd<EmailBlock>; ar: boolean; openSub: (key: string, title: string) => void }) {
  const [picking, setPicking] = useState(false);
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
            <Field label={L(ar, "Image shape", "شكل الصورة")}>
              <Segmented
                value={b.shape ?? "none"}
                onChange={(shape) => set({ shape })}
                options={(["none", "square", "rounded", "circle"] as ImageShape[]).map((v) => ({
                  v,
                  title: v,
                  label: v === "none" ? L(ar, "None", "بدون") : <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="2" width="12" height="12" rx={v === "square" ? 0 : v === "rounded" ? 3 : 6} /></svg>,
                }))}
              />
            </Field>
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
            <Field label={L(ar, "Width", "العرض")}>
              <Segmented value={b.fullWidth ? "full" : "auto"} onChange={(v) => set({ fullWidth: v === "full" })} options={[{ v: "auto", label: L(ar, "Auto", "تلقائي") }, { v: "full", label: L(ar, "Full", "كامل") }]} />
            </Field>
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
    case "products": {
      const dynamic = b.source === "dynamic";
      return (
        <>
          <Group>
            <Segmented
              value={dynamic ? "dynamic" : "static"}
              onChange={(v) => set({ source: v as "static" | "dynamic" })}
              options={[
                { v: "dynamic", label: <>{ico.dynamic} {L(ar, "Dynamic", "تلقائي")}</> },
                { v: "static", label: <>{ico.static} {L(ar, "Static", "ثابت")}</> },
              ]}
            />
            {dynamic ? (
              <>
                <p className="text-xs text-ink-soft">{L(ar, "Shows your newest products, filled in when the email is sent.", "بيعرض أحدث منتجاتك، وبيتملا وقت إرسال الإيميل.")}</p>
                <Field label={L(ar, "Number of products", "عدد المنتجات")}><Num value={b.limit ?? b.columns} min={1} max={9} suffix="" onChange={(limit) => set({ limit })} /></Field>
              </>
            ) : (
              <>
                <button type="button" onClick={() => setPicking(true)} className="h-9 w-full rounded-full bg-black text-sm font-semibold text-white hover:bg-black/85">
                  {L(ar, "Add products", "إضافة منتجات")}
                </button>
                {b.items.length > 0 && (
                  <ul className="space-y-1">
                    {b.items.map((it, i) => (
                      <li key={i} className="flex items-center gap-2 rounded-lg border border-line px-2 py-1.5">
                        <span className="h-8 w-8 shrink-0 overflow-hidden rounded bg-surface-page">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {it.image ? <img src={it.image} alt="" className="h-full w-full object-cover" /> : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-xs text-ink">{it.title}</span>
                        <button type="button" onClick={() => set({ items: b.items.filter((_, j) => j !== i) })} aria-label="Remove" className="text-ink-soft hover:text-rose-600">
                          <IcX className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {picking && <ProductPicker ar={ar} onClose={() => setPicking(false)} onPick={(items) => { set({ items: [...b.items, ...items] }); setPicking(false); }} />}
          </Group>
          <Group title={L(ar, "Content", "المحتوى")}>
            <div className="-mx-2">
              <ContentRow ar={ar} label={L(ar, "Image", "الصورة")} icon={ico.image} shown={b.showImage !== false} onToggle={() => set({ showImage: b.showImage === false })} onOpen={() => openSub("image", L(ar, "Image", "الصورة"))} />
              <ContentRow ar={ar} label={L(ar, "Title", "الاسم")} icon={ico.title} shown={b.showTitle !== false} onToggle={() => set({ showTitle: b.showTitle === false })} onOpen={() => openSub("title", L(ar, "Title", "الاسم"))} />
              <ContentRow ar={ar} label={L(ar, "Price", "السعر")} icon={ico.price} shown={b.showPrice !== false} onToggle={() => set({ showPrice: b.showPrice === false })} onOpen={() => openSub("price", L(ar, "Price", "السعر"))} />
              <ContentRow ar={ar} label={L(ar, "Button", "الزرار")} icon={ico.button} shown={Boolean(b.showButton)} onToggle={() => set({ showButton: !b.showButton })} onOpen={() => openSub("button", L(ar, "Button", "الزرار"))} />
            </div>
            {b.heading ? <Field label={L(ar, "Heading", "العنوان")}><Text value={b.heading} onChange={(heading) => set({ heading })} /></Field> : null}
          </Group>
          <SectionLayout
            block={b}
            set={set}
            ar={ar}
            after={<Check label={L(ar, "Show column spacing", "إظهار المسافة بين الأعمدة")} checked={b.spacing !== false} onChange={(spacing) => set({ spacing })} />}
          >
            <Field label={L(ar, "Columns", "الأعمدة")}>
              <Segmented
                value={b.columns}
                onChange={(columns) => set({ columns })}
                options={([1, 2, 3] as const).map((n) => ({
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
            <AlignField value={b.align ?? "center"} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    }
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
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <ImageField label={L(ar, "Thumbnail", "صورة الفيديو")} value={b.thumb} onChange={(thumb) => set({ thumb })} ar={ar} />
            <Field label={L(ar, "Video link (YouTube, TikTok…)", "رابط الفيديو")}><Text value={b.href} onChange={(href) => set({ href })} placeholder="https://" dir="ltr" /></Field>
            <Field label={L(ar, "Caption", "تعليق")}><Text value={b.caption ?? ""} onChange={(caption) => set({ caption })} /></Field>
            <p className="text-xs text-ink-soft">{L(ar, "Email apps can't play video, so this shows the picture with a play button that opens the link.", "تطبيقات الإيميل مش بتشغّل فيديو، فبتظهر الصورة وعليها زرار تشغيل بيفتح الرابط.")}</p>
          </Group>
          <SectionLayout block={b} set={set} ar={ar} />
        </>
      );
    case "countdown":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Heading", "العنوان")}><Text value={b.heading} onChange={(heading) => set({ heading })} /></Field>
            <Field label={L(ar, "Ends at", "ينتهي في")}>
              <input type="datetime-local" value={b.endsAt} onChange={(e) => set({ endsAt: e.target.value })} className={inputCls} />
            </Field>
            <p className="text-xs text-ink-soft">{L(ar, "The time left is worked out when each email is sent.", "الوقت المتبقي بيتحسب وقت إرسال كل إيميل.")}</p>
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <ColorRow label={L(ar, "Heading color", "لون العنوان")} value={b.color} onChange={(color) => set({ color })} />
            <ColorRow label={L(ar, "Box color", "لون المربعات")} value={b.boxBg} onChange={(boxBg) => set({ boxBg })} />
            <ColorRow label={L(ar, "Number color", "لون الأرقام")} value={b.boxColor} onChange={(boxColor) => set({ boxColor })} />
          </SectionLayout>
        </>
      );
    case "collection":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Collection", "المجموعة")}>
              {b.handle ? (
                <div className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">{b.title}</span>
                  <button type="button" onClick={() => setPicking(true)} className="text-xs font-medium text-brand-600 hover:underline">{L(ar, "Change", "تغيير")}</button>
                </div>
              ) : (
                <button type="button" onClick={() => setPicking(true)} className="h-9 w-full rounded-full bg-black text-sm font-semibold text-white hover:bg-black/85">
                  {L(ar, "Select collection", "اختيار مجموعة")}
                </button>
              )}
            </Field>
            {picking && (
              <CollectionPicker
                ar={ar}
                current={b.handle}
                onClose={() => setPicking(false)}
                onPick={(c) => {
                  set({
                    handle: c.handle,
                    title: c.title,
                    href: `${window.location.origin}/shop/collections/${c.handle}`,
                    image: c.imageUrl || b.image,
                    text: b.text || c.description || "",
                  });
                  setPicking(false);
                }}
              />
            )}
            <ImageField label={L(ar, "Image", "الصورة")} value={b.image} onChange={(image) => set({ image })} ar={ar} />
            <Field label={L(ar, "Title", "العنوان")}><Text value={b.title} onChange={(title) => set({ title })} /></Field>
            <Field label={L(ar, "Text", "النص")}><Area value={b.text} onChange={(text) => set({ text })} rows={3} /></Field>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "giftcard":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Amount", "القيمة")}><Text value={b.amount} onChange={(amount) => set({ amount })} /></Field>
            <Field label={L(ar, "Title", "العنوان")}><Text value={b.title} onChange={(title) => set({ title })} /></Field>
            <Field label={L(ar, "Text", "النص")}><Area value={b.text} onChange={(text) => set({ text })} rows={3} /></Field>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
            <Field label={L(ar, "Link", "الرابط")}><Text value={b.href} onChange={(href) => set({ href })} placeholder="https://" dir="ltr" /></Field>
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <ColorRow label={L(ar, "Card color", "لون الكارت")} value={b.cardBg} onChange={(cardBg) => set({ cardBg })} />
            <ColorRow label={L(ar, "Card text color", "لون نص الكارت")} value={b.cardColor} onChange={(cardColor) => set({ cardColor })} />
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "discount":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <Field label={L(ar, "Title", "العنوان")}><Text value={b.title} onChange={(title) => set({ title })} /></Field>
            <Field label={L(ar, "Discount code", "كود الخصم")}><Text value={b.code} onChange={(code) => set({ code })} dir="ltr" /></Field>
            <p className="text-xs text-ink-soft">{L(ar, "Leave {{discount_code}} to type the code when you send.", "سيبي {{discount_code}} علشان تكتبي الكود وقت الإرسال.")}</p>
            <Field label={L(ar, "Text", "النص")}><Area value={b.text} onChange={(text) => set({ text })} rows={3} /></Field>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
            <Field label={L(ar, "Link", "الرابط")}><Text value={b.href} onChange={(href) => set({ href })} placeholder="https://" dir="ltr" /></Field>
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
            <ColorRow label={L(ar, "Accent color", "اللون المميز")} value={b.accent} onChange={(accent) => set({ accent })} />
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    case "imagetext":
      return (
        <>
          <Group title={L(ar, "Content", "المحتوى")}>
            <ImageField label={L(ar, "Image", "الصورة")} value={b.image} onChange={(image) => set({ image })} ar={ar} />
            <Field label={L(ar, "Heading", "العنوان")}><Text value={b.heading} onChange={(heading) => set({ heading })} /></Field>
            <Field label={L(ar, "Text", "النص")}><Area value={b.text} onChange={(text) => set({ text })} rows={3} /></Field>
            <Field label={L(ar, "Button label", "نص الزرار")}><Text value={b.buttonText} onChange={(buttonText) => set({ buttonText })} /></Field>
            <Field label={L(ar, "Link", "الرابط")}><Text value={b.href} onChange={(href) => set({ href })} placeholder="https://" dir="ltr" /></Field>
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <Field label={L(ar, "Image position", "مكان الصورة")}>
              <Segmented value={b.imageSide} onChange={(imageSide) => set({ imageSide })} options={[{ v: "left", label: L(ar, "Left", "شمال") }, { v: "right", label: L(ar, "Right", "يمين") }]} />
            </Field>
            <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
          </SectionLayout>
        </>
      );
    case "columns": {
      const setItem = (i: number, patch: Partial<ColumnItem>) => set({ items: b.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
      return (
        <>
          <Group title={L(ar, "Columns", "الأعمدة")}>
            {b.items.map((it, i) => (
              <div key={i} className="space-y-2 rounded-lg border border-line p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-ink">{L(ar, `Column ${i + 1}`, `عمود ${i + 1}`)}</span>
                  {b.items.length > 1 && (
                    <button type="button" onClick={() => set({ items: b.items.filter((_, j) => j !== i) })} className="text-xs text-rose-600 hover:underline">{L(ar, "Remove", "إزالة")}</button>
                  )}
                </div>
                <ImageField label={L(ar, "Image", "الصورة")} value={it.image} onChange={(image) => setItem(i, { image })} ar={ar} />
                <Text value={it.title} onChange={(title) => setItem(i, { title })} placeholder={L(ar, "Title", "العنوان")} />
                <Area value={it.text} onChange={(text) => setItem(i, { text })} rows={2} />
                <Text value={it.href} onChange={(href) => setItem(i, { href })} placeholder="https://" dir="ltr" />
              </div>
            ))}
            {b.items.length < 3 && (
              <button type="button" onClick={() => set({ items: [...b.items, { image: "", title: L(ar, "New column", "عمود جديد"), text: "", href: "" }] })} className="btn-outline h-9 w-full text-sm">
                + {L(ar, "Add column", "إضافة عمود")}
              </button>
            )}
          </Group>
          <SectionLayout block={b} set={set} ar={ar}>
            <ColorRow label={L(ar, "Text color", "لون النص")} value={b.color} onChange={(color) => set({ color })} />
            <AlignField value={b.align} onChange={(align) => set({ align })} ar={ar} />
          </SectionLayout>
        </>
      );
    }
    case "html":
      return (
        <>
          <Group title={L(ar, "Code", "الكود")}>
            <Area value={b.html} onChange={(html) => set({ html })} rows={14} mono />
            <p className="text-xs text-ink-soft">{L(ar, "Tables and inline styles work best in email. Scripts and forms are removed when you save.", "الجداول والـ inline styles هي الأنسب للإيميل. الـ scripts والفورمز بتتشال وقت الحفظ.")}</p>
          </Group>
          <SectionLayout block={b} set={set} ar={ar} />
        </>
      );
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
      <p className="px-5 py-4 text-xs leading-relaxed text-ink-soft">
        {L(ar, "Click a section in the email to change it, or use + to add one.", "دوسي على أي سكشن في الإيميل علشان تعدّليه، أو استخدمي + علشان تضيفي سكشن.")}
      </p>
    </div>
  );
}
