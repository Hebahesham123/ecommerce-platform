"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { readSettingKey, writeSettingKey } from "@/lib/store-settings-keys";
import { forgetSettings } from "@/lib/settings-server";
import { getStoreLanguages, supabaseRepo } from "@/lib/theme-i18n-server";
import { defaultLanguage, validLanguageCode } from "@/lib/theme-i18n";
import { RES_TYPE, saveEntryTranslations } from "@/lib/catalog-i18n";
import { loadEntry, typeTranslations } from "@/lib/catalog-i18n-server";
import { TEMPLATES_KEY, defaultLanguageTemplates, previewMessage, translatedTemplates } from "@/lib/order-notifications-server";
import { EVENT_LABEL, EVENT_TOGGLE, ORDER_EVENTS, PLACEHOLDERS, builtInTemplate, cleanTemplate, type OrderEvent, type Template } from "@/lib/order-notifications";

/**
 * Settings → Notifications: the customer messages about an order, per
 * language. The default language's text is kept in store_settings
 * (data.notification_templates); every other language is a translation in
 * Translate & Adapt (0096, type "notification"), so the hub and this screen
 * edit the same text. Every action starts with requireAdmin(); saves are audited.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

export type TemplateView = {
  event: OrderEvent;
  label: { en: string; ar: string };
  /** The Settings switch that sends it (null: sent by hand only, the invoice). */
  toggle: string | null;
  template: Template;
  /** Where the text comes from: the store's own, a translation, or the built-in text. */
  origin: "store" | "translation" | "built_in";
};

export type NotificationsView = {
  languages: { code: string; primary: boolean }[];
  defaultLanguage: string;
  language: string;
  templates: TemplateView[];
};

const isEvent = (e: unknown): e is OrderEvent => (ORDER_EVENTS as readonly string[]).includes(e as string);

async function languagesNow() {
  const rows = await getStoreLanguages().catch(() => []);
  const def = defaultLanguage(rows);
  const list = rows.filter((l) => l.published || l.is_default).map((l) => ({ code: l.code, primary: l.code === def }));
  return { def, list: list.length ? list : [{ code: def, primary: true }] };
}

export async function getNotificationsView(language?: string): Promise<R<NotificationsView>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { def, list } = await languagesNow();
    const lang = language && list.some((l) => l.code === language) ? language : def;
    const own = await defaultLanguageTemplates();
    const tr = lang === def ? {} : await translatedTemplates(lang);
    const templates = ORDER_EVENTS.map((event): TemplateView => {
      const mine = lang === def ? own[event] : (tr as Partial<Record<OrderEvent, Template>>)[event];
      const builtIn = builtInTemplate(event, lang) ?? own[event] ?? builtInTemplate(event, def) ?? builtInTemplate(event, "en")!;
      return {
        event,
        label: EVENT_LABEL[event],
        toggle: EVENT_TOGGLE[event],
        template: mine ?? builtIn,
        origin: mine ? (lang === def ? "store" : "translation") : "built_in",
      };
    });
    return { ok: true, data: { languages: list, defaultLanguage: def, language: lang, templates } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** {{ names }} a template may use; anything else is refused so a typo never reaches a customer. */
function unknownPlaceholders(t: Template): string[] {
  const known = new Set<string>(PLACEHOLDERS);
  const used = [...`${t.subject}\n${t.message}`.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map((m) => m[1]);
  return [...new Set(used.filter((u) => !known.has(u)))];
}

function cleanInput(raw: unknown): Template | null {
  const t = cleanTemplate(raw);
  if (!t) return null;
  return { subject: t.subject.slice(0, 255), message: t.message.slice(0, 5000) };
}

export async function saveNotificationTemplate(event: string, language: string, input: { subject: string; message: string }): Promise<R<{ origin: TemplateView["origin"] }>> {
  const who = await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!isEvent(event)) return { ok: false, error: "bad_event" };
  if (!validLanguageCode(language)) return { ok: false, error: "bad_language" };
  const t = cleanInput(input);
  if (!t) return { ok: false, error: "empty" };
  const unknown = unknownPlaceholders(t);
  if (unknown.length) return { ok: false, error: `unknown_placeholder:${unknown.join(",")}` };
  try {
    const { def, list } = await languagesNow();
    if (!list.some((l) => l.code === language)) return { ok: false, error: "bad_language" };
    if (language === def) {
      const sb = getServerSupabase();
      const cur = await readSettingKey(sb, TEMPLATES_KEY);
      const before = cur && typeof cur === "object" && !Array.isArray(cur) ? (cur as Record<string, unknown>) : {};
      await writeSettingKey(sb, TEMPLATES_KEY, { ...before, [event]: t });
      forgetSettings();
    } else {
      // A translation of the default language's text: the hub's checks apply (same {{ placeholders }}).
      const entry = await loadEntry("notifications", event);
      if (!entry) return { ok: false, error: "not_found" };
      const r = await saveEntryTranslations(supabaseRepo(), RES_TYPE.notifications, entry, language, { subject: t.subject, message: t.message }, who, new Date(), (x) => x);
      if (r.rejected.length) return { ok: false, error: `rejected_${r.rejected[0].reason}` };
    }
    await writeAudit({
      action: "settings.notification_template_save",
      subject: `${event}:${language}`,
      summary: `Notification "${EVENT_LABEL[event].en}" saved in ${language}`,
      meta: { event, language },
    });
    revalidatePath("/settings/notifications");
    return { ok: true, data: { origin: language === def ? "store" : "translation" } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Back to the built-in text in that language (the store's own text, or its translation, is removed). */
export async function resetNotificationTemplate(event: string, language: string): Promise<R<{ template: Template }>> {
  const who = await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!isEvent(event)) return { ok: false, error: "bad_event" };
  if (!validLanguageCode(language)) return { ok: false, error: "bad_language" };
  try {
    const { def } = await languagesNow();
    const builtIn = builtInTemplate(event, language);
    if (language === def) {
      const sb = getServerSupabase();
      const cur = await readSettingKey(sb, TEMPLATES_KEY);
      const before = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...(cur as Record<string, unknown>) } : {};
      delete before[event];
      await writeSettingKey(sb, TEMPLATES_KEY, before);
      forgetSettings();
    } else {
      const entry = await loadEntry("notifications", event);
      if (!entry) return { ok: false, error: "not_found" };
      const repo = supabaseRepo();
      const has = (await typeTranslations(RES_TYPE.notifications, language)).get(event);
      if (builtIn && has) {
        // The language's built-in text, as a reviewed translation (when it still fits the original).
        const r = await saveEntryTranslations(repo, RES_TYPE.notifications, entry, language, { subject: builtIn.subject, message: builtIn.message }, who, new Date(), (x) => x);
        if (r.rejected.length) await saveEntryTranslations(repo, RES_TYPE.notifications, entry, language, { subject: "", message: "" }, who, new Date(), (x) => x);
      } else if (has) await saveEntryTranslations(repo, RES_TYPE.notifications, entry, language, { subject: "", message: "" }, who, new Date(), (x) => x);
    }
    await writeAudit({
      action: "settings.notification_template_reset",
      subject: `${event}:${language}`,
      summary: `Notification "${EVENT_LABEL[event].en}" in ${language} back to the built-in text`,
      meta: { event, language },
    });
    revalidatePath("/settings/notifications");
    const view = await getNotificationsView(language);
    const t = view.ok ? view.data.templates.find((x) => x.event === event)?.template : null;
    return { ok: true, data: { template: t ?? builtIn ?? builtInTemplate(event, "en")! } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** The email as a customer would get it, with a sample order (nothing is sent). */
export async function previewNotification(event: string, language: string, draft?: { subject: string; message: string } | null): Promise<R<{ subject: string; html: string; language: string }>> {
  await requireAdmin();
  if (!isEvent(event)) return { ok: false, error: "bad_event" };
  if (!validLanguageCode(language)) return { ok: false, error: "bad_language" };
  try {
    const m = await previewMessage(event, language, draft ? cleanInput(draft) : null);
    return { ok: true, data: { subject: m.subject, html: m.html, language: m.language } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
