"use server";

import { requireAdmin, requireWrite, requireAnySection } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  starterTemplates,
  fillDynamicProducts,
  validateEmail,
  DEFAULT_THEME,
  SAMPLE_CONTEXT,
  SEEDED_STARTERS,
  DEFAULT_BRAND,
  catalogRefs,
  dynamicKeys,
  type CatalogStatus,
  type EmailBrand,
  type EmailProduct,
  type EmailTemplate,
  UTM_MAX,
  type UtmDefaults,
} from "@/lib/email";
import { catalogStatus, dynamicLists, giftCardProducts, pickerCollections, pickerProducts, type PickerProduct } from "@/lib/email-catalog";
import { readEmailBrand, readUtmDefaults } from "@/lib/email-campaigns";
import { safeEmailHtml } from "@/lib/email-sanitize";
import { shieldLiquid } from "@/lib/email-liquid";
import { presetSegments, type Segment } from "@/lib/segments";
import { sendBlocker } from "@/lib/email-links";
import {
  ATTRIBUTION_DAYS,
  campaignStats,
  isEmail,
  recipientsFor,
  renderForRecipient,
  shopInfo,
  shopName,
  startCampaign,
  type CampaignStats,
} from "@/lib/email-campaigns";
import { writeAudit } from "@/lib/audit";
import { cleanSmtpPassword } from "@/lib/smtp-password";
import {
  checkSesDomain,
  cleanDomain,
  domainVerified,
  isSesAvailable,
  onDomain,
  readStoreSmtp,
  readTransportSettings,
  saveTransportSettings,
  senderChecklist,
  sesAccount,
  sesAllowance,
  sesReady,
  sendStoreMail,
  sendWithSmtp,
  setupSesDomain,
  campaignTransport,
  testTransport,
  type ChecklistItem,
  type DomainStatus,
  type SesAccount,
  type TransportSettings,
} from "@/lib/email-transport";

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
    starterTemplates().filter((t) => SEEDED_STARTERS.includes(t.id)).map((t) => ({ id: t.id, name: t.name, subject: t.subject, preheader: t.preheader, theme: t.theme, blocks: t.blocks, created_at: now, updated_at: now })),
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
  await requireAdmin("marketing");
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
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  await seedOnce().catch(() => {});
  const { data, error } = await getServerSupabase().from("email_templates").select("*").eq("id", id).maybeSingle();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: data ? toTemplate(data as Row) : null };
}

export async function saveTemplateAction(t: EmailTemplate): Promise<R<EmailTemplate>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  if (!t?.id || String(t.id).length > 80) return { ok: false, error: "bad_id" };
  const row = {
    id: String(t.id),
    name: String(t.name ?? "").slice(0, 200),
    subject: String(t.subject ?? "").slice(0, 300),
    preheader: String(t.preheader ?? "").slice(0, 300),
    theme: t.theme ?? DEFAULT_THEME,
    blocks: Array.isArray(t.blocks) ? t.blocks.map((b) => (b?.type === "html" ? { ...b, html: shieldLiquid(b.html, safeEmailHtml) } : b)) : [],
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await getServerSupabase().from("email_templates").upsert(row, { onConflict: "id" }).select("*").single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: toTemplate(data as Row) };
}

/** A new email from a starter: its footer gets the brand's social links when it has none. */
export async function createTemplateAction(t: EmailTemplate): Promise<R<EmailTemplate>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const brand = await readEmailBrand();
  const socials = Object.fromEntries(Object.entries(brand.socials).filter(([, v]) => v));
  const blocks = (t.blocks ?? []).map((b) =>
    b.type === "footer" && !Object.keys(b.socials ?? {}).length && !b.facebook && !b.instagram && !b.tiktok ? { ...b, socials } : b,
  );
  return saveTemplateAction({ ...t, blocks });
}

export async function deleteTemplateAction(id: string): Promise<R> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const { error } = await getServerSupabase().from("email_templates").delete().eq("id", id);
  return error ? { ok: false, error: error.message } : { ok: true, data: undefined };
}

/* ---------------------------------------------------------------- */
/* Segments                                                          */
/* ---------------------------------------------------------------- */

export async function listSegmentsAction(): Promise<R<Segment[]>> {
    // Segments are built on the Customers screen.
  await requireAnySection(["marketing", "customers"], false);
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
    // Segments are built on the Customers screen.
  await requireAnySection(["marketing", "customers"], true);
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
    // Segments are built on the Customers screen.
  await requireAnySection(["marketing", "customers"], true);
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
  /** A new domain's daily warm-up limit was reached: sending carries on at this time. */
  pausedUntil: string | null;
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
  await requireAdmin("marketing");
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
          pausedUntil: (r.paused_until as string) ?? null,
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

/** For the editor's preview: the shop details a footer shows. */
export async function shopInfoAction(): Promise<R<Record<string, string>>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  return { ok: true, data: await shopInfo() };
}

/** For the editor: what "Dynamic" product sections will show right now, by dynamicKey. */
export async function dynamicProductsAction(keys: string[] = ["newest"]): Promise<R<Record<string, EmailProduct[]>>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    return { ok: true, data: await dynamicLists(keys.slice(0, 20).map(String)) };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/** Every product, drafts included, for the product pickers. */
export async function pickerProductsAction(): Promise<R<PickerProduct[]>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    return { ok: true, data: await pickerProducts() };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function giftCardProductsAction(): Promise<R<PickerProduct[]>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    return { ok: true, data: await giftCardProducts() };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export async function pickerCollectionsAction(): Promise<R<Awaited<ReturnType<typeof pickerCollections>>>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    return { ok: true, data: await pickerCollections() };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/** Whether the products and discounts an email uses can still be bought / applied. */
export async function catalogStatusAction(refs: { products: string[]; discounts: string[] }): Promise<R<CatalogStatus>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    return { ok: true, data: await catalogStatus((refs.products ?? []).slice(0, 200).map(String), (refs.discounts ?? []).slice(0, 50).map(String)) };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/* ---------------------------------------------------------------- */
/* Brand settings                                                    */
/* ---------------------------------------------------------------- */

export async function getBrandAction(): Promise<R<EmailBrand>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  return { ok: true, data: await readEmailBrand() };
}

const hex = (v: unknown, d: string) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : d);
const txt = (v: unknown, max = 300) => String(v ?? "").trim().slice(0, max);

export async function saveBrandAction(input: EmailBrand): Promise<R<EmailBrand>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const socials: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.socials ?? {})) {
    const url = txt(v, 500);
    if (/^[a-z0-9_]{1,30}$/.test(k) && /^https?:\/\/\S+$/i.test(url)) socials[k] = url;
  }
  const brand: EmailBrand = {
    logo: /^(https?:\/\/|\/)\S*$/i.test(txt(input.logo, 1000)) ? txt(input.logo, 1000) : "",
    logoWidth: Math.min(400, Math.max(40, Math.round(Number(input.logoWidth) || DEFAULT_BRAND.logoWidth))),
    storeName: txt(input.storeName, 120),
    primary: hex(input.primary, DEFAULT_BRAND.primary),
    onPrimary: hex(input.onPrimary, DEFAULT_BRAND.onPrimary),
    text: hex(input.text, DEFAULT_BRAND.text),
    background: hex(input.background, DEFAULT_BRAND.background),
    headingFont: txt(input.headingFont, 30),
    bodyFont: txt(input.bodyFont, 30),
    address: txt(input.address),
    phone: txt(input.phone, 60),
    email: txt(input.email, 200),
    socials,
  };
  try {
    const sb = getServerSupabase();
    const { data } = await sb.from("store_settings").select("data").eq("id", "default").maybeSingle();
    const all = (data?.data ?? {}) as Record<string, unknown>;
    const { error } = await sb.from("store_settings").upsert({ id: "default", data: { ...all, email_brand: brand } }, { onConflict: "id" });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: brand };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/** The template frozen into the campaign when it is scheduled or sent, dynamic products filled in. */
async function snapshot(templateId: string | null): Promise<EmailTemplate | null> {
  if (!templateId) return null;
  const { data } = await getServerSupabase().from("email_templates").select("*").eq("id", templateId).maybeSingle();
  if (!data) return null;
  const t = toTemplate(data as Row);
  return fillDynamicProducts(t, await dynamicLists(dynamicKeys(t)));
}

/** The same rules the editor shows (validateEmail, with the catalog as it is now), plus the discount code typed at review. */
async function checkReady(input: CampaignInput, tpl: EmailTemplate | null): Promise<string | null> {
  if (!tpl) return "choose_template";
  const refs = catalogRefs(tpl);
  const catalog = await catalogStatus(refs.products, refs.discounts);
  const { errors } = validateEmail(tpl, { segmentId: input.segmentId, subject: input.subject || tpl.subject, catalog, strict: true });
  if (errors.length) return errors[0].code;
  const usesCode = JSON.stringify(tpl.blocks).includes("{{discount_code}}") || (input.subject || tpl.subject).includes("{{discount_code}}");
  if (usesCode && !input.discountCode.trim()) return "discount_code_required";
  return null;
}

export async function saveCampaignDraftAction(input: CampaignInput): Promise<R<string>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    return await upsertCampaign(input, { status: "draft", scheduled_at: null });
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

export type DraftView = { id: string; status: CampaignStatus; segmentId: string | null; discountCode: string; scheduledAt: string | null };
const EDITABLE: CampaignStatus[] = ["draft", "scheduled", "failed", "cancelled"];

/**
 * Every email that is opened in the editor is an email (a campaign), not just a
 * template: the newest one of this template that can still change, or a new draft.
 */
export async function openDraftAction(templateId: string): Promise<R<DraftView>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    const sb = getServerSupabase();
    const view = (r: Row): DraftView => ({
      id: String(r.id),
      status: r.status as CampaignStatus,
      segmentId: (r.segment_id as string) ?? null,
      discountCode: String(r.discount_code ?? ""),
      scheduledAt: (r.scheduled_at as string) ?? null,
    });
    const { data: found, error } = await sb
      .from("email_campaigns")
      .select("id, status, segment_id, discount_code, scheduled_at")
      .eq("template_id", templateId)
      .in("status", EDITABLE)
      .order("updated_at", { ascending: false })
      .limit(1);
    if (error) return { ok: false, error: error.message };
    if (found?.length) return { ok: true, data: view(found[0] as Row) };
    const { data: t } = await sb.from("email_templates").select("name, subject, preheader").eq("id", templateId).maybeSingle();
    if (!t) return { ok: false, error: "template_not_found" };
    const made = await upsertCampaign(
      { name: String(t.name ?? ""), subject: String(t.subject ?? ""), preheader: String(t.preheader ?? ""), templateId, segmentId: null, discountCode: "" },
      { status: "draft", scheduled_at: null },
    );
    if (!made.ok) return made;
    return { ok: true, data: { id: made.data, status: "draft", segmentId: null, discountCode: "", scheduledAt: null } };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/**
 * Autosave of the email's details (name, subject, audience…) into its campaign; its status is left alone.
 *
 * A scheduled campaign is frozen whole: its content was snapshotted when it
 * was scheduled, so its name (the default utm_campaign), subject, preview
 * text, audience and discount code stay as they were too, and what goes out
 * is exactly what was reviewed. The edits stay in the email (the template)
 * and go into the campaign with Review → Update schedule.
 */
export async function syncCampaignAction(input: CampaignInput): Promise<R> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  if (!input.id) return { ok: true, data: undefined };
  try {
    const { data: cur } = await getServerSupabase().from("email_campaigns").select("status").eq("id", input.id).maybeSingle();
    if (cur && ["scheduled", "sending"].includes(String(cur.status))) return { ok: true, data: undefined };
    const r = await upsertCampaign(input);
    // Already sent: nothing of it can change any more, and that is not an error here.
    if (!r.ok && r.error !== "campaign_already_sent") return r;
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/** Send now (`at` empty) or schedule for `at` (an ISO time in the future). */
export async function sendCampaignAction(input: CampaignInput, at: string | null): Promise<R<{ id: string; recipients: number; scheduled: boolean }>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    const blocked = sendBlocker();
    if (blocked) return { ok: false, error: blocked };
    // SES chosen but unusable right now: refuse rather than send through the mailbox.
    const { transport, error } = await campaignTransport();
    if (!transport) return { ok: false, error: error ?? "smtp_not_configured" };
    transport.close();
    const tpl = await snapshot(input.templateId);
    const problem = await checkReady(input, tpl);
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
  await requireWrite("marketing");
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
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const { data, error } = await getServerSupabase().from("email_campaigns").delete().eq("id", id).in("status", ["draft", "cancelled", "failed"]).select("id");
  if (error) return { ok: false, error: error.message };
  if (!data?.length) return { ok: false, error: "only_drafts_can_be_deleted" };
  return { ok: true, data: undefined };
}

export async function audienceCountAction(segmentId: string | null): Promise<R<{ recipients: number; audience: number; suppressed: number }>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const r = await recipientsFor(segmentId || null);
  if (!r.ok) return r;
  return { ok: true, data: { recipients: r.data.length, audience: r.audience, suppressed: r.suppressed } };
}

/** A real email of the campaign (or a template) to one address, with sample customer values. */
/** `to` may hold up to 5 addresses, separated by commas, spaces or new lines. */
/** The signed-in staff member's address for the Send test dialog, when the login is one. */
export async function staffEmailAction(): Promise<string> {
  const who = await requireAdmin("marketing");
  return isEmail(who) ? who.toLowerCase() : "";
}

export async function sendTestAction(input: CampaignInput, to: string): Promise<R<{ sent: number; viaMailbox: boolean }>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const list = [...new Set(String(to ?? "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
  if (!list.length || list.some((x) => !isEmail(x))) return { ok: false, error: "bad_email" };
  if (list.length > 5) return { ok: false, error: "test_too_many" };
  // Only the store's own mailbox (Sender tab), only to the addresses typed.
  const blocked = sendBlocker();
  if (blocked) return { ok: false, error: blocked };
  // The same way out as the campaign itself; a test (only) may use the mailbox while SES can't.
  const { transport, error, viaMailbox } = await testTransport();
  if (!transport) return { ok: false, error: error ?? "smtp_not_configured" };
  const tpl = await snapshot(input.templateId);
  if (!tpl) {
    transport.close();
    return { ok: false, error: "choose_template" };
  }
  const [shop, utmDefaults] = await Promise.all([shopInfo(), readUtmDefaults()]);
  const m = renderForRecipient(
    tpl,
    { id: input.id, name: input.name, subject: input.subject, preheader: input.preheader, discount_code: input.discountCode || SAMPLE_CONTEXT.discount_code },
    { token: "test", merge: { first_name: SAMPLE_CONTEXT.first_name, last_name: SAMPLE_CONTEXT.last_name, name: SAMPLE_CONTEXT.name, email: SAMPLE_CONTEXT.email, city: SAMPLE_CONTEXT.city, governorate: SAMPLE_CONTEXT.governorate, order_count: SAMPLE_CONTEXT.order_count, total_spent: SAMPLE_CONTEXT.total_spent } },
    shop,
    utmDefaults,
  );
  try {
    for (const addr of list) {
      const r = await transport.send({ to: addr, subject: `[Test] ${m.subject}`, html: m.html, text: m.text, fromName: tpl.theme.fromName });
      if (!r.ok) return { ok: false, error: r.error ?? "send_failed" };
    }
  } finally {
    transport.close();
  }
  return { ok: true, data: { sent: list.length, viaMailbox } };
}

export async function suppressionsAction(): Promise<R<{ email: string; reason: string; at: string }[]>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const { data, error } = await getServerSupabase().from("email_suppressions").select("email,reason,created_at").order("created_at", { ascending: false }).limit(1000);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: ((data ?? []) as Row[]).map((r) => ({ email: String(r.email), reason: String(r.reason), at: String(r.created_at) })) };
}

export async function resubscribeAction(email: string): Promise<R> {
  await requireWrite("marketing");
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
  /** Campaigns go out through Amazon SES (verified domain), from this address. */
  sesFrom: string | null;
};

async function smtpRow(): Promise<{ all: Record<string, unknown>; smtp: Record<string, unknown> }> {
  const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
  const all = (data?.data ?? {}) as Record<string, unknown>;
  return { all, smtp: ((all.smtp ?? {}) as Record<string, unknown>) };
}

/** The store's default UTMs (Email → Sender → Default UTMs), for every email that has no values of its own. */
export async function getUtmDefaultsAction(): Promise<R<UtmDefaults>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  return { ok: true, data: await readUtmDefaults() };
}

export async function saveUtmDefaultsAction(input: UtmDefaults): Promise<R> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const clean = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, "-").slice(0, UTM_MAX);
  const { all } = await smtpRow();
  const email_utm = { source: clean(input.source), medium: clean(input.medium) };
  const { error } = await getServerSupabase().from("store_settings").upsert({ id: "default", data: { ...all, email_utm } }, { onConflict: "id" });
  if (error) return { ok: false, error: error.message };
  await writeAudit({ action: "email.utm_defaults", subject: "email_utm", summary: `Default UTMs set to ${email_utm.source || "email"} / ${email_utm.medium || "email"}` }).catch(() => {});
  return { ok: true, data: undefined };
}

/** The mailbox, without its password: the page only learns whether one is saved. */
export async function getSenderAction(): Promise<R<SenderView>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  // The store's own mailbox only: what marketing email sends with.
  const { smtp } = await smtpRow();
  const cfg = await readStoreSmtp();
  const t = await readTransportSettings();
  const ses = isSesAvailable() && sesReady(t);
  return {
    ok: true,
    data: {
      configured: Boolean(cfg),
      sesFrom: ses ? t.fromEmail : null,
      host: String(smtp.host ?? ""),
      port: Number(smtp.port ?? 587) || 587,
      user: String(smtp.user ?? ""),
      fromEmail: String(smtp.fromEmail ?? ""),
      fromName: String(smtp.fromName ?? ""),
      hasPassword: Boolean(smtp.pass),
    },
  };
}

type SenderInput = { host: string; port: number; user: string; pass: string; fromEmail: string; fromName: string };

/**
 * The Sender form's values as a mailbox, checked the same way for Save and
 * Test. The password is cleaned of what a paste adds (lib/smtp-password:
 * invisible characters, ends, the spaces of a 4×4 app password) and an empty
 * field means the saved one. Never logged, never returned to the page.
 */
function senderFromInput(input: SenderInput, savedPass: unknown) {
  const host = String(input.host ?? "").trim();
  const user = String(input.user ?? "").trim();
  const fromEmail = String(input.fromEmail ?? "").trim() || user;
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) return { ok: false as const, error: "bad_host" };
  if (user && !isEmail(user) && !/^[\w.@+-]{3,}$/.test(user)) return { ok: false as const, error: "bad_user" };
  if (fromEmail && !isEmail(fromEmail)) return { ok: false as const, error: "bad_from_email" };
  const port = Math.round(Number(input.port) || 587);
  if (![25, 465, 587, 2525].includes(port)) return { ok: false as const, error: "bad_port" };
  const typed = cleanSmtpPassword(input.pass);
  return {
    ok: true as const,
    typedPassword: Boolean(typed),
    smtp: { host, port, user, pass: typed || cleanSmtpPassword(savedPass), fromEmail, fromName: String(input.fromName ?? "").trim().slice(0, 100) },
  };
}

export async function saveSenderAction(input: SenderInput): Promise<R> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const { all, smtp } = await smtpRow();
  const parsed = senderFromInput(input, smtp.pass);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  // An empty password field keeps the saved one (senderFromInput).
  const next = parsed.smtp;
  const { host, port, fromEmail } = next;
  const { error } = await getServerSupabase().from("store_settings").upsert({ id: "default", data: { ...all, smtp: next } }, { onConflict: "id" });
  if (error) return { ok: false, error: error.message };
  await writeAudit({ action: "email.sender_update", subject: fromEmail, summary: `Email sender set to ${fromEmail} via ${host}:${port}` }).catch(() => {});
  return { ok: true, data: undefined };
}

/**
 * The Sender tab's Test. With the form's values (`input`) it tests exactly
 * what is on screen, saved or not (an empty password field: the saved one),
 * and saves nothing; without them, the saved mailbox. A refused login comes
 * back as smtp_auth, an unreachable server as smtp_connection, so the page
 * can say what to check; the password never appears in either.
 */
export async function testSenderAction(to: string, input?: SenderInput | null): Promise<R<{ unsaved: boolean }>> {
  await requireWrite("marketing");
  if (!isEmail(to)) return { ok: false, error: "bad_email" };
  const name = await shopName();
  const shop = name.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const message = {
    to: to.trim(),
    subject: name ? `${name}: test email` : "Test email",
    html: `<p style="font-family:sans-serif">This is a test${shop ? ` from ${shop}` : ""}. Your sending mailbox works.</p><p dir="rtl" style="font-family:sans-serif">هذه رسالة تجريبية${shop ? ` من ${shop}` : ""}. بريد الإرسال يعمل.</p>`,
    text: `This is a test${name ? ` from ${name}` : ""}. Your sending mailbox works.`,
  };
  let unsaved = false;
  let r: { ok: boolean; error?: string; code?: string };
  if (input) {
    if (!isSupabaseConfigured()) return notReady;
    const { smtp } = await smtpRow();
    const parsed = senderFromInput(input, smtp.pass);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const c = parsed.smtp;
    if (!c.user || !c.pass) return { ok: false, error: "smtp_not_configured" };
    // Compared as Save would store them (an empty From address is the user name).
    const saved = { host: String(smtp.host ?? ""), user: String(smtp.user ?? ""), fromEmail: String(smtp.fromEmail ?? "") || String(smtp.user ?? ""), fromName: String(smtp.fromName ?? "") };
    unsaved =
      parsed.typedPassword ||
      saved.host !== c.host ||
      saved.user !== c.user ||
      saved.fromEmail !== c.fromEmail ||
      saved.fromName !== c.fromName ||
      (Number(smtp.port) || 587) !== c.port;
    r = await sendWithSmtp({ host: c.host, port: c.port, secure: c.port === 465, user: c.user, pass: c.pass, fromEmail: c.fromEmail || c.user, fromName: c.fromName }, message);
  } else r = await sendStoreMail(message);
  if (r.ok) return { ok: true, data: { unsaved } };
  if (r.code === "EAUTH") return { ok: false, error: "smtp_auth" };
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH"].includes(String(r.code ?? ""))) return { ok: false, error: "smtp_connection" };
  return { ok: false, error: r.error ?? "send_failed" };
}

// ---- Sending provider (Sender tab) --------------------------------------------------

export type TransportView = {
  /** The platform's SES keys are set on this server. */
  sesAvailable: boolean;
  settings: TransportSettings;
  account: SesAccount | null;
  domain: DomainStatus | null;
  checklist: ChecklistItem[];
  /** What campaigns go out through right now. */
  active: "smtp" | "ses";
  warmup: { day: number; cap: number | null; sentToday: number } | null;
};

async function transportView(domain: DomainStatus | null): Promise<TransportView> {
  const settings = await readTransportSettings();
  const sesAvailable = isSesAvailable();
  const [account, checklist, shop] = await Promise.all([sesAvailable ? sesAccount() : null, senderChecklist(domain), shopInfo()]);
  const live = sesAvailable && sesReady(settings);
  const w = live ? await sesAllowance(settings, shop.shop_timezone || "UTC") : null;
  return { sesAvailable, settings, account, domain, checklist, active: live ? "ses" : "smtp", warmup: w ? { day: w.day, cap: w.cap, sentToday: w.sentToday } : null };
}

export async function getTransportAction(): Promise<R<TransportView>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  try {
    const t = await readTransportSettings();
    const status = t.domain && isSesAvailable() ? await checkSesDomain() : null;
    return { ok: true, data: await transportView(status?.ok ? status.status : null) };
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

/** The store's sending domain: create the identity in SES and return the DNS records. */
export async function setupDomainAction(domain: string): Promise<R<TransportView>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  if (!cleanDomain(domain)) return { ok: false, error: "bad_domain" };
  const r = await setupSesDomain(domain);
  if (!r.ok) return r;
  await writeAudit({ action: "email.domain_setup", subject: r.settings.domain, summary: `Sending domain ${r.settings.domain} added to Amazon SES` }).catch(() => {});
  return { ok: true, data: await transportView(r.status) };
}

/** "Check": ask SES again whether the records are in place. */
export async function checkDomainAction(): Promise<R<TransportView>> {
  await requireAdmin("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const r = await checkSesDomain();
  if (!r.ok) return r;
  return { ok: true, data: await transportView(r.status) };
}

/** Which provider campaigns use, and the From address on the domain. */
export async function saveTransportAction(input: { driver: "smtp" | "ses"; fromEmail: string }): Promise<R<TransportView>> {
  await requireWrite("marketing");
  if (!isSupabaseConfigured()) return notReady;
  const t = await readTransportSettings();
  const fromEmail = String(input.fromEmail ?? "").trim().toLowerCase();
  if (input.driver === "ses") {
    if (!isSesAvailable()) return { ok: false, error: "ses_not_configured" };
    if (!t.domain) return { ok: false, error: "no_domain" };
    if (!domainVerified(t)) return { ok: false, error: "domain_not_verified" };
    if (!isEmail(fromEmail) || !onDomain(fromEmail, t.domain)) return { ok: false, error: "from_not_on_domain" };
  }
  await saveTransportSettings({ driver: input.driver === "ses" ? "ses" : "smtp", fromEmail: fromEmail || t.fromEmail });
  await writeAudit({ action: "email.transport", subject: input.driver, summary: input.driver === "ses" ? `Campaigns send through Amazon SES from ${fromEmail}` : "Campaigns send through the store mailbox" }).catch(() => {});
  const st = isSesAvailable() && t.domain ? await checkSesDomain() : null;
  return { ok: true, data: await transportView(st?.ok ? st.status : null) };
}
