/**
 * Automatic translation of new products and collections: a small sweep the
 * server runs every few minutes (instrumentation.ts → /api/translations/dispatch).
 * OFF until switched on in Products → Translations.
 *
 * - It uses the same plan and translators as the page (translation-backfill):
 *   an existing translation is never overwritten, a product with source
 *   problems (flagged) is never translated, and every write re-reads first.
 * - At most SWEEP_BATCH items per run, and at most the daily cap of AI calls
 *   per day (Cairo time). Items that were skipped do not count.
 * - A failure never throws and never stops a save or an import: the item
 *   stays untranslated and is tried again after RETRY_AFTER_MS.
 * - Each translation it writes is recorded in admin_audit.
 *
 * The settings and the run status are two store_settings rows of their own
 * (no migration): "translation_sweep" (written by the page) and
 * "translation_sweep_status" (written by the sweep), so neither overwrites the
 * other, nor the store's "default" row.
 *
 * Pure: the database and the translator are passed in, so the check script
 * runs it against an in-memory database.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LocalizedProductCopy, TranslateCopyInput } from "@/lib/ai-content";
import { planCollections, planProducts, translateCollection, translateProduct, type ItemResult } from "@/lib/translation-backfill";

export const SWEEP_BATCH = 5;
export const DEFAULT_DAILY_CAP = 50;
export const MAX_DAILY_CAP = 1000;
export const SWEEP_EVERY_MS = 5 * 60_000;
/** A failed or skipped item waits this long before the sweep tries it again. */
export const RETRY_AFTER_MS = 60 * 60_000;
export const CONFIG_ROW = "translation_sweep";
export const STATUS_ROW = "translation_sweep_status";
export const AUDIT_ACTION = "translations.auto_translate";
const AI_TIMEOUT_MS = 45_000;

export type SweepConfig = { enabled: boolean; daily_cap: number };
export type SweepStatus = {
  /** The Cairo day the counts are for. */
  day: string;
  /** AI calls today (translated + failed): what the cap counts. */
  attempts: number;
  translated: number;
  last_run_at: string | null;
  last_result: string | null;
  last_error: string | null;
  last_error_at: string | null;
  /** id → when it last failed or was skipped. */
  held: Record<string, number>;
};

export function cleanConfig(raw: unknown): SweepConfig {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const cap = Math.round(Number(o.daily_cap));
  return {
    enabled: o.enabled === true,
    daily_cap: Number.isFinite(cap) && cap >= 1 ? Math.min(cap, MAX_DAILY_CAP) : DEFAULT_DAILY_CAP,
  };
}

/** The date in Cairo, "YYYY-MM-DD". */
export function cairoDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The stored status, with today's counts (a new day starts at zero). */
export function cleanStatus(raw: unknown, now: Date): SweepStatus {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const day = cairoDay(now);
  const sameDay = o.day === day;
  const n = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  const held: Record<string, number> = {};
  if (o.held && typeof o.held === "object")
    for (const [k, v] of Object.entries(o.held as Record<string, unknown>)) if (Number.isFinite(Number(v))) held[k] = Number(v);
  return {
    day,
    attempts: sameDay ? n(o.attempts) : 0,
    translated: sameDay ? n(o.translated) : 0,
    last_run_at: s(o.last_run_at),
    last_result: s(o.last_result),
    last_error: s(o.last_error),
    last_error_at: s(o.last_error_at),
    held,
  };
}

export type SweepDeps = {
  sb: SupabaseClient;
  translate: (input: TranslateCopyInput) => Promise<LocalizedProductCopy | null>;
  aiEnabled: () => Promise<boolean>;
  readRow: (id: string) => Promise<unknown>;
  writeRow: (id: string, data: unknown) => Promise<void>;
  /** One admin_audit row. */
  audit: (entry: Record<string, unknown>) => Promise<void>;
  /** After anything was written (e.g. drop the storefront cache). */
  changed?: () => void;
  now?: () => Date;
};

export type SweepRun = { ran: boolean; reason?: string; results: (ItemResult & { kind: "products" | "collections" })[]; status: SweepStatus | null };

/** One run. Never throws. */
export async function runSweep(d: SweepDeps): Promise<SweepRun> {
  const now = (d.now ?? (() => new Date()))();
  let config: SweepConfig;
  try {
    config = cleanConfig(await d.readRow(CONFIG_ROW));
  } catch {
    return { ran: false, reason: "no_config", results: [], status: null };
  }
  // OFF: nothing is read, called or written.
  if (!config.enabled) return { ran: false, reason: "off", results: [], status: null };

  let status: SweepStatus;
  try {
    status = cleanStatus(await d.readRow(STATUS_ROW), now);
  } catch {
    status = cleanStatus(null, now);
  }
  const results: SweepRun["results"] = [];
  const save = async (result: string, error?: string) => {
    status.last_run_at = now.toISOString();
    status.last_result = result;
    if (error) {
      status.last_error = error.slice(0, 300);
      status.last_error_at = now.toISOString();
    }
    // Forget what is old, and never keep more than 500.
    const keep = Object.entries(status.held)
      .filter(([, at]) => now.getTime() - at < 24 * 60 * 60_000)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 500);
    status.held = Object.fromEntries(keep);
    try {
      await d.writeRow(STATUS_ROW, status);
    } catch {
      /* the next run writes it again */
    }
  };

  try {
    if (!(await d.aiEnabled())) {
      await save("ai_off", "ai_off");
      return { ran: false, reason: "ai_off", results, status };
    }
    const left = config.daily_cap - status.attempts;
    if (left <= 0) {
      await save("cap_reached");
      return { ran: false, reason: "cap_reached", results, status };
    }
    const [products, collections] = await Promise.all([planProducts(d.sb), planCollections(d.sb)]);
    const waiting = (id: string) => status.held[id] != null && now.getTime() - status.held[id] < RETRY_AFTER_MS;
    const queue = [
      ...products.todo.map((it) => ({ kind: "products" as const, it })),
      ...collections.todo.map((it) => ({ kind: "collections" as const, it })),
    ].filter((q) => !q.it.problems.length && !waiting(q.it.id));
    let lastError: string | undefined;
    for (const q of queue.slice(0, Math.min(SWEEP_BATCH, left))) {
      let r: ItemResult;
      try {
        r =
          q.kind === "products"
            ? await translateProduct(d.sb, q.it.id, d.translate, { timeoutMs: AI_TIMEOUT_MS })
            : await translateCollection(d.sb, q.it.id, d.translate, { timeoutMs: AI_TIMEOUT_MS });
      } catch (e) {
        r = { id: q.it.id, handle: q.it.handle, name: q.it.name, to: q.it.to, status: "failed", reason: e instanceof Error ? e.message : String(e) };
      }
      results.push({ ...r, kind: q.kind });
      if (r.status !== "skipped") status.attempts++;
      if (r.status === "ok") {
        status.translated++;
        delete status.held[r.id];
        try {
          await d.audit({
            actor: "auto-translate",
            action: AUDIT_ACTION,
            subject: (r.name || q.it.name).slice(0, 200),
            summary: `Auto-translated ${q.kind === "products" ? "product" : "collection"} "${r.name || q.it.name}" to ${r.to}`.slice(0, 1000),
            after_data: r.written ?? null,
            meta: { kind: q.kind, id: r.id, to: r.to, source: "sweep" },
          });
        } catch {
          /* the translation is saved; a missing audit row is logged by the caller */
        }
      } else {
        status.held[r.id] = now.getTime();
        if (r.status === "failed") lastError = `${r.name || q.it.name}: ${r.reason ?? "failed"}`;
      }
      if (status.attempts >= config.daily_cap) break;
    }
    if (results.some((r) => r.status === "ok")) d.changed?.();
    const count = (s: string) => results.filter((r) => r.status === s).length;
    await save(`ok ${count("ok")}, failed ${count("failed")}, skipped ${count("skipped")}`, lastError);
    return { ran: true, results, status };
  } catch (e) {
    await save("error", e instanceof Error ? e.message : String(e));
    return { ran: false, reason: "error", results, status };
  }
}
