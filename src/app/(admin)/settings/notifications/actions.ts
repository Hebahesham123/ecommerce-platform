"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { readSettingKey, writeSettingKey } from "@/lib/store-settings-keys";
import { forgetSettings } from "@/lib/settings-server";
import { getStoreLanguages, supabaseRepo } from "@/lib/theme-i18n-server";
import { defaultLanguage, validLanguageCode } from "@/lib/theme-i18n";
import { RES_TYPE, saveEntryTranslations } from "@/lib/catalog-i18n";
import { loadEntry, typeTranslations } from "@/lib/catalog-i18n-server";
import { TEMPLATES_KEY, buildTestMessage, defaultLanguageTemplates, previewMessage, translatedTemplates } from "@/lib/order-notifications-server";
import { EVENT_LABEL, EVENT_TOGGLE, ORDER_EVENTS, PLACEHOLDERS, builtInTemplate, cleanTemplate, cleanTestAddress, type OrderEvent, type Template } from "@/lib/order-notifications";
import { sendMail, smtpMissing } from "@/lib/mailer";
import { createRateLimiter } from "@/lib/translate-guard";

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
  await requireAdmin("settings");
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
  const who = await requireWrite("settings");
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
  const who = await requireWrite("settings");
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
  await requireAdmin("settings");
  if (!isEvent(event)) return { ok: false, error: "bad_event" };
  if (!validLanguageCode(language)) return { ok: false, error: "bad_language" };
  try {
    const m = await previewMessage(event, language, draft ? cleanInput(draft) : null);
    return { ok: true, data: { subject: m.subject, html: m.html, language: m.language } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Send test email ------------------------------------------------------------------

/** At most 10 test emails an hour per admin (this server's memory; a restart starts a new hour). */
const TEST_EMAILS_PER_HOUR = 10;
const testLimiter = createRateLimiter(TEST_EMAILS_PER_HOUR, 60 * 60 * 1000);

/** A provider's failure as something the screen can explain (never a password or user name). */
function providerError(res: { error?: string; code?: string }): string {
  const c = String(res.code ?? "");
  if (c === "NOT_CONFIGURED") return "smtp_not_configured:user,pass";
  if (c === "EAUTH") return "smtp_auth";
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH"].includes(c)) return "smtp_connection";
  if (c === "EENVELOPE") return `smtp_recipient:${String(res.error ?? "").slice(0, 200)}`;
  return `smtp_error:${String(res.error ?? "").slice(0, 200)}`;
}

/**
 * Send the template shown (the text being edited, saved or not) in the
 * language shown, to the address typed and only there: never to a customer.
 * Same renderer and same mailbox as a real message (lib/mailer); the subject
 * starts with «[تجربة]» / "[Test]". Works whatever the automatic-sending
 * switches say, and changes no setting, no order and no order timeline. An
 * order number swaps the sample order for that order's real data (read only).
 * Each attempt is one audit row: template, language, address, result (no body).
 */
export async function sendTestNotification(
  event: string,
  language: string,
  to: string,
  draft?: { subject: string; message: string } | null,
  orderNumber?: string | null,
): Promise<R<{ to: string; subject: string; source: "sample" | "order" }>> {
  const who = await requireWrite("settings");
  if (!isEvent(event)) return { ok: false, error: "bad_event" };
  if (!validLanguageCode(language)) return { ok: false, error: "bad_language" };
  const address = cleanTestAddress(to);
  if (!address) return { ok: false, error: "bad_address" };
  let template: Template | null = null;
  if (draft) {
    template = cleanInput(draft);
    if (!template) return { ok: false, error: "empty" };
    const unknown = unknownPlaceholders(template);
    if (unknown.length) return { ok: false, error: `unknown_placeholder:${unknown.join(",")}` };
  }
  const num = String(orderNumber ?? "").trim().replace(/^#/, "").slice(0, 40);
  const audit = (result: string, source?: string) =>
    writeAudit({
      action: "settings.notification_test_send",
      subject: `${event}:${language}`,
      summary: `Test email "${EVENT_LABEL[event].en}" (${language}) to ${address}: ${result}`,
      meta: { event, language, to: address, result, source: source ?? (num ? "order" : "sample"), ...(num ? { order_number: num } : {}) },
    }).catch(() => undefined);

  if (!testLimiter.take(who)) {
    await audit("rate_limited");
    return { ok: false, error: "rate_limited" };
  }
  try {
    const missing = await smtpMissing();
    if (missing.length) {
      await audit("smtp_not_configured");
      return { ok: false, error: `smtp_not_configured:${missing.join(",")}` };
    }
    const built = await buildTestMessage(event, language, template, num || null);
    if (!built.ok) {
      await audit(built.error);
      return { ok: false, error: built.error };
    }
    const res = await sendMail({ to: address, subject: built.subject, html: built.html, text: built.text });
    if (!res.ok) {
      const why = providerError(res);
      await audit(why.split(":")[0], built.source);
      return { ok: false, error: why };
    }
    await audit("sent", built.source);
    return { ok: true, data: { to: address, subject: built.subject, source: built.source } };
  } catch (e) {
    await audit("error");
    return { ok: false, error: (e as Error).message };
  }
}
