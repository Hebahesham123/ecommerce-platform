"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { readAiConfig } from "@/lib/ai";
import { writeAudit } from "@/lib/audit";
import { isSupabaseConfigured } from "@/lib/supabase/server";
import { MigrationMissing, ensureGlossarySeed, isMissingTable, supabaseRepo, themeAi } from "@/lib/theme-i18n-server";
import { writeSweepRow } from "@/lib/translation-sweep-server";
import { estimateCost, translateTexts, validLanguageCode } from "@/lib/theme-i18n";
import {
  CATALOG_AUTO_ROW,
  HANDLE_FIELD,
  DESCRIBE_BATCH,
  DESCRIBE_COST,
  RES_TYPE,
  approveEntryFields,
  autoTranslateEntries,
  entryStates,
  filterItems,
  isCatalogKind,
  kindProgress,
  mayAutoTranslate,
  needsDescription,
  richSource,
  saveEntryTranslations,
  syncEntry,
  type CatalogEntry,
  type CatalogKind,
  type FieldState,
  type ItemFilter,
  type ItemSummary,
} from "@/lib/catalog-i18n";
import {
  baselineCatalog,
  capState,
  catalogSourceLanguage,
  cleanRich,
  importLegacyFor,
  loadEntries,
  loadEntry,
  projectEntry,
  readCatalogAuto,
  spendCap,
  summaries,
  typeStates,
  writeProductDescription,
  handleFreeFor,
  type DescribeResult,
} from "@/lib/catalog-i18n-server";
import { forgetLocalizedHandles, keepOldHandle } from "@/lib/localized-handles-server";
import type { HandleType } from "@/lib/localized-urls";
import { aiEnabled } from "@/lib/ai";

/**
 * Translate & Adapt: products, collections and blog posts (lib/catalog-i18n).
 * Every action starts with requireAdmin(); every write is in admin_audit.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

const errorOf = (e: unknown): string =>
  e instanceof MigrationMissing ? "migration_missing" : isMissingTable(e as { message?: string }) ? "migration_missing" : (e as Error)?.message || String(e);

/** Fields auto-translated per request; the screen asks again for the next ones. */
const PER_REQUEST = 80;

function guard(kind: unknown, locale: unknown): string | null {
  if (!isSupabaseConfigured()) return "not_configured";
  if (!isCatalogKind(kind)) return "bad_kind";
  if (!validLanguageCode(locale)) return "bad_language";
  return null;
}

/** Products, collections and posts: translated / total items per type. */
export type CatalogProgress = Record<CatalogKind, ReturnType<typeof kindProgress> | null>;

export async function getCatalogProgress(locale: string): Promise<R<CatalogProgress>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    const out: CatalogProgress = { products: null, collections: null, blog: null, notifications: null };
    for (const k of ["products", "collections", "blog", "notifications"] as const) out[k] = kindProgress(await summaries(k, locale));
    return { ok: true, data: out };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export type CatalogPage = { items: ItemSummary[]; total: number; progress: ReturnType<typeof kindProgress> };

export async function listCatalogItems(
  kind: CatalogKind,
  locale: string,
  filter: ItemFilter,
  search: string,
  offset: number,
  limit: number,
): Promise<R<CatalogPage>> {
  await requireAdmin("online_store");
  const bad = guard(kind, locale);
  if (bad) return { ok: false, error: bad };
  try {
    const all = await summaries(kind, locale);
    const f: ItemFilter = filter === "untranslated" || filter === "outdated" ? filter : "all";
    const hits = filterItems(all, f, String(search ?? "").slice(0, 200));
    const from = Math.max(0, Math.floor(offset) || 0);
    const n = Math.min(100, Math.max(1, Math.floor(limit) || 25));
    return { ok: true, data: { items: hits.slice(from, from + n), total: hits.length, progress: kindProgress(all) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export type CatalogField = FieldState & {
  /** A rich field's original as HTML, for the read-only side. */
  sourceHtml?: string;
  /** Auto-translate may fill it (missing, or outdated and untouched by a person). */
  auto: boolean;
};

export type CatalogItem = { id: string; handle: string; label: string; kind: CatalogKind; fields: CatalogField[] };

export async function getCatalogItem(kind: CatalogKind, id: string, locale: string): Promise<R<CatalogItem>> {
  await requireAdmin("online_store");
  const bad = guard(kind, locale);
  if (bad) return { ok: false, error: bad };
  try {
    const entry = await loadEntry(kind, String(id));
    if (!entry) return { ok: false, error: "not_found" };
    const type = RES_TYPE[kind];
    const repo = supabaseRepo();
    if (kind === "products" || kind === "collections") await importLegacyFor(kind, [entry], repo);
    await syncEntry(repo, type, entry, new Date());
    const states = await entryStates(repo, type, entry, locale);
    return {
      ok: true,
      data: {
        id: entry.id,
        handle: entry.handle,
        label: entry.label,
        kind,
        // The read-only side of a rich field: as the storefront shows it, sanitized.
        fields: states.map((s) => ({ ...s, auto: mayAutoTranslate(s), ...(s.rich ? { sourceHtml: cleanRich(richSource(s.source)) } : {}) })),
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function saveCatalogItem(
  kind: CatalogKind,
  id: string,
  locale: string,
  values: Record<string, string>,
): Promise<R<{ saved: string[]; cleared: string[]; rejected: { field: string; reason: string }[] }>> {
  const who = await requireWrite("online_store");
  const bad = guard(kind, locale);
  if (bad) return { ok: false, error: bad };
  try {
    const entry = await loadEntry(kind, String(id));
    if (!entry) return { ok: false, error: "not_found" };
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(values && typeof values === "object" ? values : {}).slice(0, 500)) clean[String(k)] = String(v ?? "");
    const repo = supabaseRepo();
    const type = RES_TYPE[kind];
    const free = handleFreeFor(type, locale);
    const r = await saveEntryTranslations(repo, type, entry, locale, clean, who, new Date(), cleanRich, { handleFree: (h) => free(entry, h) });
    const handleChanged = r.saved.includes(HANDLE_FIELD) || r.cleared.includes(HANDLE_FIELD);
    if (handleChanged) {
      // The address it replaced answers 301 from now on (0100); the storefront re-reads the handles.
      if (r.movedHandle) await keepOldHandle(type as HandleType, locale, r.movedHandle, entry.id, r.saved.includes(HANDLE_FIELD) ? clean[HANDLE_FIELD].trim() : null);
      forgetLocalizedHandles();
    }
    if (r.saved.length || r.cleared.length) {
      await projectEntry(kind, entry, repo);
      await writeAudit({
        action: "translations.catalog_save",
        subject: `${kind}:${entry.handle || entry.id}`,
        summary: `${r.saved.length} field(s) of ${kind.replace(/s$/, "")} "${entry.label}" in ${locale} saved by hand`,
        meta: { kind, id: entry.id, locale, fields: r.saved, rejected: r.rejected },
      });
    }
    return { ok: true, data: r };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function approveCatalogFields(kind: CatalogKind, id: string, locale: string, fields: string[]): Promise<R<{ approved: number }>> {
  const who = await requireWrite("online_store");
  const bad = guard(kind, locale);
  if (bad) return { ok: false, error: bad };
  try {
    const entry = await loadEntry(kind, String(id));
    if (!entry) return { ok: false, error: "not_found" };
    const approved = await approveEntryFields(supabaseRepo(), RES_TYPE[kind], entry, locale, (Array.isArray(fields) ? fields : []).map(String), who);
    if (approved)
      await writeAudit({
        action: "translations.catalog_approve",
        subject: `${kind}:${entry.handle || entry.id}`,
        summary: `${approved} machine translation(s) of "${entry.label}" in ${locale} approved`,
        meta: { kind, id: entry.id, locale, approved },
      });
    return { ok: true, data: { approved } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- auto-translate ----------------------------------------------------------------------

/** One item (optionally some of its fields), or every item with something to fill. */
export type CatalogScope = { id: string; fields?: string[] } | { all: true; exclude?: string[] };

async function scopeEntries(kind: CatalogKind, locale: string, scope: CatalogScope) {
  if ("id" in scope) {
    const e = await loadEntry(kind, String(scope.id));
    return e ? [e] : [];
  }
  const skip = new Set((scope.exclude ?? []).map(String));
  // The first items with work, about one request's worth.
  const out: CatalogEntry[] = [];
  let n = 0;
  for (const { entry, states } of await typeStates(kind, locale)) {
    if (n >= PER_REQUEST) break;
    const work = states.filter(mayAutoTranslate).length;
    if (!work || skip.has(entry.id)) continue;
    out.push(entry);
    n += work;
  }
  return out;
}

export type CatalogEstimate = {
  items: number;
  fields: number;
  words: number;
  fromMemory: number;
  toAi: number;
  usd: number;
  provider: "anthropic" | "openai";
  capLeft: number;
  aiEnabled: boolean;
};

/** What a run would use, before it starts: fields, how many the memory answers, and the cap left today. */
export async function estimateCatalogAuto(kind: CatalogKind, locale: string, scope: CatalogScope): Promise<R<CatalogEstimate>> {
  await requireAdmin("online_store");
  const bad = guard(kind, locale);
  if (bad) return { ok: false, error: bad };
  try {
    const repo = supabaseRepo();
    const type = RES_TYPE[kind];
    let picked: { states: FieldState[] }[] = [];
    if ("id" in scope) {
      const e = await loadEntry(kind, String(scope.id));
      if (!e) return { ok: false, error: "not_found" };
      const only = scope.fields ? new Set(scope.fields.map(String)) : null;
      picked = [{ states: (await entryStates(repo, type, e, locale)).filter((s) => !only || only.has(s.field)) }];
    } else {
      // Every item: from the bulk read (no per-item queries).
      picked = (await typeStates(kind, locale)).filter((x) => x.states.some(mayAutoTranslate));
    }
    const send = picked.flatMap((p) => p.states.filter(mayAutoTranslate));
    const short = send.filter((s) => !s.rich).map((s) => s.source);
    const mem = await translateTexts(short, locale, { ai: null, memoryGet: (l, h) => repo.memoryGet(l, h), memoryPut: async () => {}, glossary: [] });
    const known = new Set(mem.done.map((d) => d.text));
    const fromMemory = send.filter((s) => !s.rich && known.has(s.source)).length;
    const aiTexts = send.filter((s) => s.rich || !known.has(s.source)).map((s) => s.source);
    const cfg = await readAiConfig().catch(() => ({ provider: "anthropic" as const }));
    const provider = cfg.provider === "openai" ? "openai" : "anthropic";
    const cap = await capState();
    return {
      ok: true,
      data: {
        items: picked.filter((p) => p.states.some(mayAutoTranslate)).length,
        fields: send.length,
        words: estimateCost(send.map((s) => s.source), provider).words,
        fromMemory,
        toAi: aiTexts.length,
        usd: estimateCost(aiTexts, provider).usd,
        provider,
        capLeft: cap.left,
        aiEnabled: Boolean(await themeAi()),
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export type CatalogRun = {
  translated: number;
  fromMemory: number;
  fromAi: number;
  rejected: { id: string; field: string; reason: string; value?: string }[];
  kept: number;
  remaining: number;
  capLeft: number;
  aiOff: boolean;
};

/**
 * One round: up to PER_REQUEST fields, memory first, within the daily cap
 * shared with the theme. Reviewed and hand-edited translations are never
 * overwritten; rejected answers write nothing and are reported.
 */
export async function runCatalogAuto(kind: CatalogKind, locale: string, scope: CatalogScope): Promise<R<CatalogRun>> {
  const who = await requireWrite("online_store");
  const bad = guard(kind, locale);
  if (bad) return { ok: false, error: bad };
  try {
    const now = new Date();
    const cap = await capState(now);
    if (cap.left <= 0) return { ok: false, error: "cap_reached" };
    const ai = await themeAi();
    const repo = supabaseRepo();
    await ensureGlossarySeed().catch(() => {});
    const entries = await scopeEntries(kind, locale, scope);
    const only = "id" in scope && scope.fields ? { [String(scope.id)]: scope.fields.map(String) } : undefined;
    const r = await autoTranslateEntries(repo, ai, RES_TYPE[kind], entries, locale, {
      from: await catalogSourceLanguage(),
      capLeft: Math.min(PER_REQUEST, cap.left),
      who,
      now,
      only,
      handleFree: handleFreeFor(RES_TYPE[kind], locale),
    });
    await spendCap(cap.day, cap.usedToday, r.aiStrings);
    if (r.handles) forgetLocalizedHandles();
    for (const id of r.touched) {
      const e = entries.find((x) => x.id === id);
      if (e) await projectEntry(kind, e, repo);
    }
    if (r.translated || r.rejected.length)
      await writeAudit({
        action: "translations.catalog_auto",
        subject: kind,
        summary: `${r.translated} ${kind} field(s) auto-translated into ${locale} (${r.fromMemory} from memory, ${r.fromAi} by AI, ${r.rejected.length} rejected)`,
        meta: { kind, locale, translated: r.translated, rejected: r.rejected.length, items: r.touched.length, aiCalls: r.aiCalls },
      });
    let remaining = 0;
    if ("id" in scope) {
      const e = entries[0];
      const rej = new Set(r.rejected.map((x) => x.field));
      if (e) remaining = (await entryStates(repo, RES_TYPE[kind], e, locale)).filter((s) => mayAutoTranslate(s) && !rej.has(s.field) && (!only || only[e.id].includes(s.field))).length;
    } else {
      const skip = new Set([...(scope.exclude ?? []), ...r.rejected.map((x) => x.id)]);
      remaining = (await summaries(kind, locale)).filter((s) => !skip.has(s.id)).reduce((n, s) => n + s.sendable, 0);
    }
    return {
      ok: true,
      data: {
        translated: r.translated,
        fromMemory: r.fromMemory,
        fromAi: r.fromAi,
        rejected: r.rejected,
        kept: r.kept.length,
        remaining,
        capLeft: Math.max(0, cap.daily_cap - cap.usedToday - r.aiStrings),
        aiOff: !ai,
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- the setting -------------------------------------------------------------------------

export async function getCatalogAutoSetting(): Promise<R<{ enabled: boolean; since: string | null }>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    return { ok: true, data: await readCatalogAuto() };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** On: today's catalogue is registered first, so only products and collections added or edited from now on are translated. */
export async function saveCatalogAutoSetting(enabled: boolean): Promise<R<{ enabled: boolean; since: string | null }>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const before = await readCatalogAuto();
    let next = { enabled: false, since: null as string | null };
    if (enabled) {
      if (before.enabled) next = before;
      else {
        await baselineCatalog();
        next = { enabled: true, since: new Date().toISOString() };
      }
    }
    await writeSweepRow(CATALOG_AUTO_ROW, next);
    await writeAudit({
      action: "translations.catalog_auto_setting",
      summary: `Auto-translate new and edited products and collections: ${next.enabled ? "on" : "off"}`,
      before,
      after: next,
    });
    return { ok: true, data: next };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- AI-written descriptions (the old Products → Translations tool) -----------------------

/** Description fields the hub may translate on from the written ones, into a third language. */
const DESCRIBE_FIELDS = ["description", "seo_title", "seo_description"];

export type DescribeOutcome = DescribeResult & {
  /** The hub's language, when it is neither of the two the AI wrote: translated on from the new description. */
  alsoTranslated?: { locale: string; fields: number };
  capLeft: number;
};

/**
 * One product: writeProductDescription (the old tool's prompt and rules), then,
 * when the screen's language is a third one, the new description translated
 * into it with the hub's translator. Within the shared daily cap.
 */
export async function writeCatalogDescription(id: string, locale: string): Promise<R<DescribeOutcome>> {
  const who = await requireWrite("online_store");
  const bad = guard("products", locale);
  if (bad) return { ok: false, error: bad };
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return { ok: false, error: "bad_id" };
  try {
    const now = new Date();
    const cap = await capState(now);
    if (cap.left < DESCRIBE_COST) return { ok: false, error: "cap_reached" };
    const repo = supabaseRepo();
    const r = await writeProductDescription(String(id), who, repo);
    let spent = r.aiCalled ? DESCRIBE_COST : 0;
    let alsoTranslated: DescribeOutcome["alsoTranslated"];
    if (r.status === "ok" && r.source !== locale && r.translated?.locale !== locale) {
      const entry = await loadEntry("products", String(id));
      const ai = await themeAi();
      if (entry && ai && cap.left - spent > 0) {
        const t = await autoTranslateEntries(repo, ai, RES_TYPE.products, [entry], locale, {
          from: await catalogSourceLanguage(),
          capLeft: Math.min(DESCRIBE_FIELDS.length, cap.left - spent),
          who,
          now,
          only: { [entry.id]: DESCRIBE_FIELDS },
        });
        spent += t.aiStrings;
        alsoTranslated = { locale, fields: t.translated };
        if (t.touched.length) await projectEntry("products", entry, repo);
      }
    }
    await spendCap(cap.day, cap.usedToday, spent);
    if (r.status === "ok")
      await writeAudit({
        action: "translations.catalog_describe",
        subject: String(id),
        summary: `Description written by AI for "${r.name}" (${r.source}); ${r.translated?.fields.length ?? 0} field(s) saved as machine translations in ${r.translated?.locale ?? "-"}`,
        meta: { id, source: r.source, translated: r.translated, alsoTranslated },
      });
    return { ok: true, data: { ...r, alsoTranslated, capLeft: Math.max(0, cap.left - spent) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export type DescribeEstimate = {
  /** The next products the bulk run would write for (at most DESCRIBE_BATCH). */
  next: { id: string; label: string }[];
  /** Every product with no description. */
  total: number;
  /** Daily-cap strings the next run uses (DESCRIBE_COST each). */
  cost: number;
  capLeft: number;
  aiEnabled: boolean;
};

/** Before the bulk run: which products come next, what it uses, the cap left today. */
export async function estimateDescriptions(exclude: string[] = []): Promise<R<DescribeEstimate>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const skip = new Set(exclude.map(String));
    const all = (await loadEntries("products")).filter(needsDescription);
    const next = all.filter((e) => !skip.has(e.id)).slice(0, DESCRIBE_BATCH);
    const cap = await capState();
    return {
      ok: true,
      data: {
        next: next.map((e) => ({ id: e.id, label: e.label })),
        total: all.length,
        cost: next.length * DESCRIBE_COST,
        capLeft: cap.left,
        aiEnabled: await aiEnabled(),
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
