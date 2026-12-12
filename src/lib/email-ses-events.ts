import "server-only";

import { createVerify } from "node:crypto";
import { getServerSupabase } from "@/lib/supabase/server";

/**
 * Amazon SES → SNS → POST /api/email/ses-events.
 *
 * SES publishes what happened to each email (delivered, bounced, complained)
 * to an SNS topic; the topic posts it here. Nothing is believed until the SNS
 * signature checks out against Amazon's certificate, fetched only from an
 * sns.<region>.amazonaws.com https URL. The topic is pinned with
 * SES_SNS_TOPIC_ARN (a comma-separated list is fine). In production every
 * message is refused while it is unset, and a subscription is only ever
 * confirmed for a pinned topic.
 *
 * What it does with an event:
 *   Delivery            email_sends.delivered_at
 *   Bounce (Permanent)  bounced_at + bounce_type, address into email_suppressions
 *   Bounce (other)      bounced_at + bounce_type only (a full mailbox can recover)
 *   Complaint           complained_at, address into email_suppressions
 * and the campaign's bounced / complained counters are recounted.
 *
 * An event for a message this store didn't send (another store on the same
 * platform account) matches no row and is ignored.
 */

export type SnsMessage = {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Is this a URL SNS's certificates (or subscribe links) really come from? */
export function isSnsUrl(u: string, pem = false): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && SNS_HOST.test(url.hostname) && (!pem || url.pathname.endsWith(".pem"));
  } catch {
    return false;
  }
}

/** The exact text SNS signed, per its docs: fixed keys, in order, "Key\nValue\n". */
export function snsStringToSign(m: SnsMessage): string {
  const keys =
    m.Type === "Notification"
      ? ["Message", "MessageId", ...(m.Subject != null ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.map((k) => `${k}\n${(m as Record<string, unknown>)[k] ?? ""}\n`).join("");
}

const certCache = new Map<string, string>();

async function fetchCert(url: string): Promise<string> {
  const hit = certCache.get(url);
  if (hit) return hit;
  const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`cert ${r.status}`);
  const pem = await r.text();
  if (!pem.includes("BEGIN CERTIFICATE")) throw new Error("not a certificate");
  if (certCache.size > 20) certCache.clear();
  certCache.set(url, pem);
  return pem;
}

/**
 * Check an SNS message's signature. `getCert` is swappable for tests; the
 * real one only ever fetches from an SNS https URL.
 */
/** Topics allowed to post here (SES_SNS_TOPIC_ARN, comma-separated). */
export function snsPinnedTopics(): string[] {
  return String(process.env.SES_SNS_TOPIC_ARN ?? "").split(",").map((x) => x.trim()).filter(Boolean);
}

/**
 * Whether a verified SubscriptionConfirmation may be confirmed: only for a
 * pinned topic, in every environment (confirming starts the flow of events).
 */
export function maySubscribe(m: SnsMessage): boolean {
  return snsPinnedTopics().includes(m.TopicArn);
}

export async function verifySns(m: SnsMessage, getCert: (url: string) => Promise<string> = fetchCert): Promise<{ ok: boolean; error?: string }> {
  if (!m || typeof m !== "object" || !m.Signature || !m.SigningCertURL || !m.Type) return { ok: false, error: "not_sns" };
  if (!isSnsUrl(m.SigningCertURL, true)) return { ok: false, error: "bad_cert_url" };
  const algo = m.SignatureVersion === "2" ? "RSA-SHA256" : m.SignatureVersion === "1" ? "RSA-SHA1" : "";
  if (!algo) return { ok: false, error: "bad_signature_version" };
  // Any AWS account can create a topic and sign with Amazon's key, so the
  // topic must be pinned. In production nothing is accepted without a pin.
  const pinned = snsPinnedTopics();
  if (!pinned.length && process.env.NODE_ENV === "production") return { ok: false, error: "topic_not_pinned" };
  if (pinned.length && !pinned.includes(m.TopicArn)) return { ok: false, error: "unknown_topic" };
  // Old messages replayed later are refused (SNS retries within an hour).
  const at = Date.parse(m.Timestamp);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > 60 * 60_000) return { ok: false, error: "stale" };
  try {
    const pem = await getCert(m.SigningCertURL);
    const v = createVerify(algo);
    v.update(snsStringToSign(m), "utf8");
    return v.verify(pem, m.Signature, "base64") ? { ok: true } : { ok: false, error: "bad_signature" };
  } catch (e) {
    return { ok: false, error: `cert: ${(e as Error).message}` };
  }
}

type SesEvent = {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: string; destination?: string[] };
  bounce?: { bounceType?: string; bounceSubType?: string; timestamp?: string; bouncedRecipients?: { emailAddress?: string }[] };
  complaint?: { timestamp?: string; complainedRecipients?: { emailAddress?: string }[] };
  delivery?: { timestamp?: string };
};

/** Bare address from "Name <a@b>" or "a@b". */
function addr(v: unknown): string {
  const s = String(v ?? "").trim();
  return (s.match(/<([^>]+)>/)?.[1] ?? s).toLowerCase();
}

/** Record one SES event. Returns what it did, for logs and tests. */
export async function applySesEvent(evt: SesEvent): Promise<{ applied: string; campaignId?: string }> {
  const kind = String(evt?.eventType ?? evt?.notificationType ?? "");
  const messageId = String(evt?.mail?.messageId ?? "");
  if (!kind || !messageId) return { applied: "ignored" };
  const sb = getServerSupabase();
  const { data: row } = await sb.from("email_sends").select("id,campaign_id,email").eq("provider_id", messageId).maybeSingle();
  if (!row) return { applied: "unknown_message" };
  const id = String(row.id);
  const campaignId = String(row.campaign_id);
  const now = new Date().toISOString();
  const suppress = async (emails: string[], reason: "bounced" | "complained") => {
    const list = [...new Set(emails.map(addr).filter(Boolean))];
    if (!list.length) list.push(String(row.email).toLowerCase());
    // A complaint outranks a bounce: it overwrites; a bounce never overwrites anything.
    await sb.from("email_suppressions").upsert(list.map((email) => ({ email, reason, campaign_id: campaignId })), { onConflict: "email", ignoreDuplicates: reason === "bounced" });
  };
  switch (kind) {
    case "Delivery":
      await sb.from("email_sends").update({ delivered_at: evt.delivery?.timestamp ?? now }).eq("id", id).is("delivered_at", null);
      return { applied: "delivered", campaignId };
    case "Bounce": {
      const type = String(evt.bounce?.bounceType ?? "Undetermined");
      await sb.from("email_sends").update({ bounced_at: evt.bounce?.timestamp ?? now, bounce_type: `${type}${evt.bounce?.bounceSubType ? `/${evt.bounce.bounceSubType}` : ""}`.slice(0, 80) }).eq("id", id);
      if (type === "Permanent") await suppress((evt.bounce?.bouncedRecipients ?? []).map((r) => String(r.emailAddress ?? "")), "bounced");
      await recount(campaignId);
      return { applied: type === "Permanent" ? "hard_bounce" : "soft_bounce", campaignId };
    }
    case "Complaint":
      await sb.from("email_sends").update({ complained_at: evt.complaint?.timestamp ?? now }).eq("id", id);
      await suppress((evt.complaint?.complainedRecipients ?? []).map((r) => String(r.emailAddress ?? "")), "complained");
      await recount(campaignId);
      return { applied: "complaint", campaignId };
    default:
      return { applied: "ignored", campaignId };
  }
}

/** The campaign's bounced / complained counters, from its rows. */
async function recount(campaignId: string): Promise<void> {
  const sb = getServerSupabase();
  const n = async (col: string) => {
    const { count } = await sb.from("email_sends").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).not(col, "is", null);
    return count ?? 0;
  };
  const [bounced, complained] = await Promise.all([n("bounced_at"), n("complained_at")]);
  await sb.from("email_campaigns").update({ bounced, complained }).eq("id", campaignId);
}
