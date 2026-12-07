"use server";

import { requireAdmin } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { starterTemplates, DEFAULT_THEME, SAMPLE_CONTEXT, type EmailTemplate } from "@/lib/email";
import { presetSegments, type Segment } from "@/lib/segments";
import { readSmtp, sendMail } from "@/lib/mailer";
import {
  ATTRIBUTION_DAYS,
  campaignStats,
  isEmail,
  recipientsFor,
  renderForRecipient,
  shopName,
  startCampaign,
  type CampaignStats,
} from "@/lib/email-campaigns";
import { writeAudit } from "@/lib/audit";

/**
 * The Email page's server side: templates, saved audiences and campaigns in
 * the database (they used to live in one browser's localStorage), the store's
 * sending mailbox, test sends, and the campaign send itself (lib/email-campaigns).
 */

type R<T = void> = { ok: true; data: T } | { ok: false; error: string };
type Row = Record<string, unknown>;

const notReady = { ok: false as const, error: "not_configured" };
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ---------------------------------------------------------------- */
/* First run: put the starter templates and segments in, once        */
/* ---------------------------------------------------------------- */

async function seedOnce(): Promise<void> {
  const sb = getServerSupabase();
  const { data } = await sb.from("store_settings").select("data").eq("id", "default").maybeSingle();
  const all = (data?.data ?? {}) as Record<string, unknown>;
  const flags = (all.email_marketing ?? {}) as Record<string, unknown>;
  if (flags.seeded) return;
  const now = new Date().toISOString();
  await sb.from("email_templates").upsert(
    starterTemplates().map((t) => ({ id: t.id, name: t.name, subject: t.subject, preheader: t.preheader, theme: t.theme, blocks: t.blocks, created_at: now, updated_at: now })),
    { onConflict: "id", ignoreDuplicates: true },
  );
  await sb.from("email_segments").upsert(
    presetSegments().map((s) => ({ id: s.id, name: s.name, match: s.match, rules: s.rules, created_at: now, updated_at: now })),
    { onConflict: "id", ignoreDuplicates: true },
  );
  // Seeded once: deleting every template later must not bring the starters back.
  await sb.from("store_settings").upsert({ id: "default", data: { ...all, email_marketing: { ...flags, seeded: true } } }, { onConflict: "id" });
}

/* ---------------------------------------------------------------- */
/* Templates                                                         */
/* ---------------------------------------------------------------- */

const toTemplate = (r: Row): EmailTemplate => ({
  id: String(r.id),
  name: String(r.name ?? ""),
  subject: String(r.subject ?? ""),
  preheader: String(r.preheader ?? ""),
  theme: { ...DEFAULT_THEME, ...((r.theme as object) ?? {}) },
  blocks: (Array.isArray(r.blocks) ? r.blocks : []) as EmailTemplate["blocks"],
  updatedAt: new Date(String(r.updated_at ?? Date.now())).getTime(),
});

export async function listTemplatesAction(): Promise<R<EmailTemplate[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  try {
    await seedOnce();
    const { data, error } = await getServerSupabase().from("email_templates").select("*").order("updated_at", { ascending: false });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: ((data ?? []) as Row[]).map(toTemplate) };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function getTemplateAction(id: string): Promise<R<EmailTemplate | null>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  await seedOnce().catch(() => {});
  const { data, error } = await getServerSupabase().from("email_templates").select("*").eq("id", id).maybeSingle();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: data ? toTemplate(data as Row) : null };
}

export async function saveTemplateAction(t: EmailTemplate): Promise<R<EmailTemplate>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  if (!t?.id || String(t.id).length > 80) return { ok: false, error: "bad_id" };
  const row = {
    id: String(t.id),
    name: String(t.name ?? "").slice(0, 200),
    subject: String(t.subject ?? "").slice(0, 300),
    preheader: String(t.preheader ?? "").slice(0, 300),
    theme: t.theme ?? DEFAULT_THEME,
    blocks: Array.isArray(t.blocks) ? t.blocks : [],
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await getServerSupabase().from("email_templates").upsert(row, { onConflict: "id" }).select("*").single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: toTemplate(data as Row) };
}

export async function deleteTemplateAction(id: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { error } = await getServerSupabase().from("email_templates").delete().eq("id", id);
  return error ? { ok: false, error: error.message } : { ok: true, data: undefined };
}

/* ---------------------------------------------------------------- */
/* Segments                                                          */
/* ---------------------------------------------------------------- */

export async function listSegmentsAction(): Promise<R<Segment[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  try {
    await seedOnce();
    const { data, error } = await getServerSupabase().from("email_segments").select("*").order("created_at");
    if (error) return { ok: false, error: error.message };
    return {
      ok: true,
      data: ((data ?? []) as Row[]).map((r) => ({
        id: String(r.id),
        name: String(r.name ?? ""),
        match: (r.match === "any" ? "any" : "all") as Segment["match"],
        rules: (Array.isArray(r.rules) ? r.rules : []) as Segment["rules"],
        updatedAt: new Date(String(r.updated_at ?? Date.now())).getTime(),
      })),
    };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function saveSegmentAction(s: Segment): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { error } = await getServerSupabase()
    .from("email_segments")
    .upsert(
      { id: String(s.id).slice(0, 80), name: String(s.name ?? "").slice(0, 200), match: s.match === "any" ? "any" : "all", rules: s.rules ?? [], updated_at: new Date().toISOString() },
      { onConflict: "id" },
    );
  return error ? { ok: false, error: error.message } : { ok: true, data: undefined };
}

export async function deleteSegmentAction(id: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { error } = await getServerSupabase().from("email_segments").delete().eq("id", id);
  return error ? { ok: false, error: error.message } : { ok: true, data: undefined };
}

/* ---------------------------------------------------------------- */
/* Campaigns                                                         */
/* ---------------------------------------------------------------- */

export type CampaignStatus = "draft" | "scheduled" | "sending" | "sent" | "failed" | "cancelled";

export type CampaignView = {
  id: string;
  name: string;
  subject: string;
  preheader: string;
  templateId: string | null;
  segmentId: string | null;
  discountCode: string;
  status: CampaignStatus;
  scheduledAt: string | null;
  sentAt: string | null;
  createdAt: string;
  lastError: string | null;
  stats: CampaignStats;
};

export type CampaignInput = {
  id?: string | null;
  name: string;
  subject: string;
  preheader: string;
  templateId: string | null;
  segmentId: string | null;
  discountCode: string;
};

export async function listCampaignsAction(): Promise<R<{ campaigns: CampaignView[]; attributionDays: number }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  try {
    const { data, error } = await getServerSupabase().from("email_campaigns").select("*").order("created_at", { ascending: false }).limit(500);
    if (error) return { ok: false, error: error.message };
    const rows = (data ?? []) as Row[];
    const stats = await campaignStats(rows.map((r) => String(r.id)));
    return {
      ok: true,
      data: {
        attributionDays: ATTRIBUTION_DAYS,
        campaigns: rows.map((r) => ({
          id: String(r.id),
          name: String(r.name ?? ""),
          subject: String(r.subject ?? ""),
          preheader: String(r.preheader ?? ""),
          templateId: (r.template_id as string) ?? null,
          segmentId: (r.segment_id as string) ?? null,
          discountCode: String(r.discount_code ?? ""),
          status: r.status as CampaignStatus,
          scheduledAt: (r.scheduled_at as string) ?? null,
          sentAt: (r.sent_at as string) ?? null,
          createdAt: String(r.created_at),
          lastError: (r.last_error as string) ?? null,
          stats: stats[String(r.id)],
        })),
      },
    };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

async function upsertCampaign(input: CampaignInput, extra: Record<string, unknown> = {}): Promise<R<string>> {
  const sb = getServerSupabase();
  const row = {
    name: String(input.name ?? "").trim().slice(0, 200) || "Untitled campaign",
    subject: String(input.subject ?? "").slice(0, 300),
    preheader: String(input.preheader ?? "").slice(0, 300),
    template_id: input.templateId || null,
    segment_id: input.segmentId || null,
    discount_code: String(input.discountCode ?? "").trim().slice(0, 60),
    updated_at: new Date().toISOString(),
    ...extra,
  };
  if (input.id) {
    const { data: cur } = await sb.from("email_campaigns").select("status").eq("id", input.id).maybeSingle();
    if (!cur) return { ok: false, error: "campaign_not_found" };
    if (!["draft", "scheduled", "failed", "cancelled"].includes(String(cur.status))) return { ok: false, error: "campaign_already_sent" };
    const { error } = await sb.from("email_campaigns").update(row).eq("id", input.id);
    return error ? { ok: false, error: error.message } : { ok: true, data: input.id };
  }
  const { data, error } = await sb.from("email_campaigns").insert(row).select("id").single();
  return error ? { ok: false, error: error.message } : { ok: true, data: String(data.id) };
}

/** The template frozen into the campaign when it is scheduled or sent. */
async function snapshot(templateId: string | null): Promise<EmailTemplate | null> {
  if (!templateId) return null;
  const { data } = await getServerSupabase().from("email_templates").select("*").eq("id", templateId).maybeSingle();
  return data ? toTemplate(data as Row) : null;
}

function checkReady(input: CampaignInput, tpl: EmailTemplate | null): string | null {
  if (!tpl) return "choose_template";
  if (!(input.subject || tpl.subject).trim()) return "subject_required";
  const usesCode = JSON.stringify(tpl.blocks).includes("{{discount_code}}") || (input.subject || tpl.subject).includes("{{discount_code}}");
  if (usesCode && !input.discountCode.trim()) return "discount_code_required";
  const hasUnsub = tpl.blocks.some((b) => b.type === "footer" && b.unsubscribe) || JSON.stringify(tpl.blocks).includes("{{unsubscribe_url}}");
  if (!hasUnsub) return "unsubscribe_link_required";
  return null;
}

export async function saveCampaignDraftAction(input: CampaignInput): Promise<R<string>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  try {
    return await upsertCampaign(input, { status: "draft", scheduled_at: null });
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/** Send now (`at` empty) or schedule for `at` (an ISO time in the future). */
export async function sendCampaignAction(input: CampaignInput, at: string | null): Promise<R<{ id: string; recipients: number; scheduled: boolean }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  try {
    if (!(await readSmtp())) return { ok: false, error: "smtp_not_configured" };
    const tpl = await snapshot(input.templateId);
    const problem = checkReady(input, tpl);
    if (problem) return { ok: false, error: problem };
    const r = await recipientsFor(input.segmentId || null);
    if (!r.ok) return r;
    if (r.data.length === 0) return { ok: false, error: "no_recipients" };

    const when = at ? new Date(at) : null;
    if (when && (isNaN(when.getTime()) || when.getTime() < Date.now() - 60_000)) return { ok: false, error: "schedule_in_past" };
    const saved = await upsertCampaign(input, {
      content: tpl,
      status: when ? "scheduled" : "draft",
      scheduled_at: when ? when.toISOString() : null,
    });
    if (!saved.ok) return saved;
    await writeAudit({
      action: when ? "email.campaign_schedule" : "email.campaign_send",
      subject: input.name,
      summary: `${when ? "Scheduled" : "Sent"} email campaign "${input.name}" to ${r.data.length} recipients${when ? ` for ${when.toISOString()}` : ""}`,
      meta: { campaign: saved.data, recipients: r.data.length },
    }).catch(() => {});
    if (when) return { ok: true, data: { id: saved.data, recipients: r.data.length, scheduled: true } };
    const started = await startCampaign(saved.data);
    if (!started.ok) return started;
    return { ok: true, data: { id: saved.data, recipients: started.recipients, scheduled: false } };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function cancelCampaignAction(id: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const sb = getServerSupabase();
  const { data, error } = await sb.from("email_campaigns").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", id).in("status", ["scheduled", "sending"]).select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "nothing_to_cancel" };
  // Whoever had not been sent to yet will not be.
  await sb.from("email_sends").update({ status: "skipped" }).eq("campaign_id", id).eq("status", "queued");
  return { ok: true, data: undefined };
}

export async function deleteCampaignAction(id: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { data, error } = await getServerSupabase().from("email_campaigns").delete().eq("id", id).in("status", ["draft", "cancelled", "failed"]).select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "only_drafts_can_be_deleted" };
  return { ok: true, data: undefined };
}

export async function audienceCountAction(segmentId: string | null): Promise<R<{ recipients: number; audience: number; suppressed: number }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const r = await recipientsFor(segmentId || null);
  if (!r.ok) return r;
  return { ok: true, data: { recipients: r.data.length, audience: r.audience, suppressed: r.suppressed } };
}

/** A real email of the campaign (or a template) to one address, with sample customer values. */
export async function sendTestAction(input: CampaignInput, to: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  if (!isEmail(to)) return { ok: false, error: "bad_email" };
  const tpl = await snapshot(input.templateId);
  if (!tpl) return { ok: false, error: "choose_template" };
  const shop = await shopName();
  const m = renderForRecipient(
    tpl,
    { name: input.name, subject: input.subject, preheader: input.preheader, discount_code: input.discountCode || SAMPLE_CONTEXT.discount_code },
    { token: "test", merge: { first_name: SAMPLE_CONTEXT.first_name, name: SAMPLE_CONTEXT.name, order_count: SAMPLE_CONTEXT.order_count, total_spent: SAMPLE_CONTEXT.total_spent } },
    shop,
  );
  const r = await sendMail({ to: to.trim(), subject: `[Test] ${m.subject}`, html: m.html, text: m.text });
  return r.ok ? { ok: true, data: undefined } : { ok: false, error: r.error ?? "send_failed" };
}

export async function suppressionsAction(): Promise<R<{ email: string; reason: string; at: string }[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { data, error } = await getServerSupabase().from("email_suppressions").select("email,reason,created_at").order("created_at", { ascending: false }).limit(1000);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: ((data ?? []) as Row[]).map((r) => ({ email: String(r.email), reason: String(r.reason), at: String(r.created_at) })) };
}

export async function resubscribeAction(email: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { error } = await getServerSupabase().from("email_suppressions").delete().eq("email", String(email).toLowerCase());
  return error ? { ok: false, error: error.message } : { ok: true, data: undefined };
}

/* ---------------------------------------------------------------- */
/* The sending mailbox                                               */
/* ---------------------------------------------------------------- */

export type SenderView = {
  configured: boolean;
  host: string;
  port: number;
  user: string;
  fromEmail: string;
  fromName: string;
  hasPassword: boolean;
};

async function smtpRow(): Promise<{ all: Record<string, unknown>; smtp: Record<string, unknown> }> {
  const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
  const all = (data?.data ?? {}) as Record<string, unknown>;
  return { all, smtp: ((all.smtp ?? {}) as Record<string, unknown>) };
}

/** The mailbox, without its password: the page only learns whether one is saved. */
export async function getSenderAction(): Promise<R<SenderView>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const { smtp } = await smtpRow();
  const env = process.env;
  const cfg = await readSmtp();
  return {
    ok: true,
    data: {
      configured: Boolean(cfg),
      host: String(smtp.host ?? env.SMTP_HOST ?? "smtp.office365.com"),
      port: Number(smtp.port ?? env.SMTP_PORT ?? 587) || 587,
      user: String(smtp.user ?? env.SMTP_USER ?? ""),
      fromEmail: String(smtp.fromEmail ?? env.SMTP_FROM ?? ""),
      fromName: String(smtp.fromName ?? env.SMTP_FROM_NAME ?? ""),
      hasPassword: Boolean(smtp.pass || env.SMTP_PASS),
    },
  };
}

export async function saveSenderAction(input: { host: string; port: number; user: string; pass: string; fromEmail: string; fromName: string }): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return notReady;
  const host = String(input.host ?? "").trim();
  const user = String(input.user ?? "").trim();
  const fromEmail = String(input.fromEmail ?? "").trim() || user;
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) return { ok: false, error: "bad_host" };
  if (user && !isEmail(user) && !/^[\w.@+-]{3,}$/.test(user)) return { ok: false, error: "bad_user" };
  if (fromEmail && !isEmail(fromEmail)) return { ok: false, error: "bad_from_email" };
  const port = Math.round(Number(input.port) || 587);
  if (![25, 465, 587, 2525].includes(port)) return { ok: false, error: "bad_port" };
  const { all, smtp } = await smtpRow();
  const next = {
    host,
    port,
    user,
    // An empty password field keeps the saved one.
    pass: String(input.pass ?? "") || String(smtp.pass ?? ""),
    fromEmail,
    fromName: String(input.fromName ?? "").trim().slice(0, 100),
  };
  const { error } = await getServerSupabase().from("store_settings").upsert({ id: "default", data: { ...all, smtp: next } }, { onConflict: "id" });
  if (error) return { ok: false, error: error.message };
  await writeAudit({ action: "email.sender_update", subject: fromEmail, summary: `Email sender set to ${fromEmail} via ${host}:${port}` }).catch(() => {});
  return { ok: true, data: undefined };
}

export async function testSenderAction(to: string): Promise<R> {
  await requireAdmin();
  if (!isEmail(to)) return { ok: false, error: "bad_email" };
  const shop = await shopName();
  const r = await sendMail({
    to: to.trim(),
    subject: `${shop}: test email`,
    html: `<p style="font-family:sans-serif">This is a test from ${shop}. Your sending mailbox works.</p><p dir="rtl" style="font-family:sans-serif">هذه رسالة تجريبية من ${shop}. بريد الإرسال يعمل.</p>`,
    text: `This is a test from ${shop}. Your sending mailbox works.`,
  });
  return r.ok ? { ok: true, data: undefined } : { ok: false, error: r.error ?? "send_failed" };
}
