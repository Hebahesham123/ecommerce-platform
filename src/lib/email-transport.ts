import "server-only";

import { resolveTxt, resolveMx } from "node:dns/promises";
import nodemailer from "nodemailer";
import {
  CreateEmailIdentityCommand,
  CreateTenantCommand,
  CreateTenantResourceAssociationCommand,
  GetAccountCommand,
  GetEmailIdentityCommand,
  GetTenantCommand,
  PutEmailIdentityMailFromAttributesCommand,
  SESv2Client,
  SendEmailCommand,
} from "@aws-sdk/client-sesv2";
import type { SmtpConfig } from "@/lib/mailer";
import { cleanSmtpPassword } from "@/lib/smtp-password";
import { sesMock } from "@/lib/email-ses-mock";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { DEFAULT_TIMEZONE, epochToWall, wallTimeToEpoch } from "@/lib/email";

/**
 * How marketing email leaves the server.
 *
 * Two drivers behind one shape — `send(message)` and `maxRate()`:
 *
 *   smtp  the store's own mailbox (Marketing → Email → Sender). Fine for a
 *         small list, and what the order invoice keeps using (lib/mailer).
 *   ses   Amazon SES over the SESv2 API, through ONE platform account whose
 *         keys live only in the server's env (SES_REGION, SES_ACCESS_KEY_ID,
 *         SES_SECRET_ACCESS_KEY). Each store is an SES tenant, so one store's
 *         bounces and complaints are counted against that store and not the
 *         others; every send names the tenant.
 *
 * A store sends through SES only when all of these hold: the env keys are
 * set, the store chose SES, its domain is verified, and the From address is
 * on that domain. Anything else — including no AWS account yet — is SMTP, as
 * before. A later provider (Resend, say) is a third driver here.
 *
 * Nothing in this file throws to the caller.
 */

// ---- Settings ------------------------------------------------------------------------

export type TransportDriver = "smtp" | "ses";

/** store_settings.data.email_transport */
export type TransportSettings = {
  driver: TransportDriver;
  /** The store's sending domain, e.g. "beautybar.eg". */
  domain: string;
  /** The From address campaigns use with SES; must be on `domain`. */
  fromEmail: string;
  /** The store's SES tenant. */
  tenant: string;
  /** When SES first saw the domain verified: day 1 of the warm-up. */
  verifiedAt: string | null;
  /**
   * Set when a Check finds a verified domain unverified. Sending through SES
   * stops, but the warm-up (verifiedAt) is kept unless it stays unverified for
   * UNVERIFIED_RESET_MS or the domain changes.
   */
  unverifiedSince: string | null;
  /** The Easy DKIM tokens SES gave us (three CNAME records). */
  dkimTokens: string[];
};

const EMPTY: TransportSettings = { driver: "smtp", domain: "", fromEmail: "", tenant: "", verifiedAt: null, unverifiedSince: null, dkimTokens: [] };

const str = (v: unknown) => (v == null ? "" : String(v).trim());

export function normaliseTransport(raw: unknown): TransportSettings {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    driver: r.driver === "ses" ? "ses" : "smtp",
    domain: str(r.domain).toLowerCase(),
    fromEmail: str(r.fromEmail).toLowerCase(),
    tenant: str(r.tenant),
    verifiedAt: r.verifiedAt ? String(r.verifiedAt) : null,
    unverifiedSince: r.verifiedAt && r.unverifiedSince ? String(r.unverifiedSince) : null,
    dkimTokens: Array.isArray(r.dkimTokens) ? r.dkimTokens.map(String).slice(0, 3) : [],
  };
}

export async function readTransportSettings(): Promise<TransportSettings> {
  if (!isSupabaseConfigured()) return { ...EMPTY };
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    return normaliseTransport((data?.data as Record<string, unknown> | null)?.email_transport);
  } catch {
    return { ...EMPTY };
  }
}

/** Merge into store_settings.data.email_transport, keeping the rest of data as it is. */
export async function saveTransportSettings(patch: Partial<TransportSettings>): Promise<TransportSettings> {
  const sb = getServerSupabase();
  const { data } = await sb.from("store_settings").select("data").eq("id", "default").maybeSingle();
  const all = (data?.data as Record<string, unknown> | null) ?? {};
  const next = normaliseTransport({ ...normaliseTransport(all.email_transport), ...patch });
  const { error } = await sb.from("store_settings").upsert({ id: "default", data: { ...all, email_transport: next } }, { onConflict: "id" });
  if (error) throw new Error(error.message);
  return next;
}

/** A domain as a person might type it → "example.com", or "" if it isn't one. */
export function cleanDomain(v: string): string {
  const d = String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
  return /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : "";
}

/** Is the address on the domain (or one of its subdomains)? */
export function onDomain(email: string, domain: string): boolean {
  const host = email.toLowerCase().split("@")[1] ?? "";
  return !!domain && (host === domain || host.endsWith(`.${domain}`));
}

/** A store's tenant name: letters, digits, - and _, at most 64 (SES's rule). */
export function tenantName(domain: string): string {
  const fixed = str(process.env.SES_TENANT);
  const base = fixed || `store-${domain.replace(/[^a-z0-9]+/gi, "-")}`;
  return base.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "store";
}

// ---- SES client ------------------------------------------------------------------------

type SesEnv = { region: string; accessKeyId: string; secretAccessKey: string; configurationSet: string };

/** The platform's SES keys, or null while there is no AWS account. */
export function sesEnv(): SesEnv | null {
  const region = str(process.env.SES_REGION);
  const accessKeyId = str(process.env.SES_ACCESS_KEY_ID);
  const secretAccessKey = str(process.env.SES_SECRET_ACCESS_KEY);
  if (!region || !accessKeyId || !secretAccessKey) return testClient || mockWanted() ? { region: region || "eu-central-1", accessKeyId: "test", secretAccessKey: "test", configurationSet: str(process.env.SES_CONFIGURATION_SET) } : null;
  return { region, accessKeyId, secretAccessKey, configurationSet: str(process.env.SES_CONFIGURATION_SET) };
}

/** What the code needs from the SDK client (a fake one in tests). */
export type SesLike = { send: (command: unknown) => Promise<unknown> };

let client: SesLike | null = null;
let clientKey = "";
let testClient: SesLike | null = null;

/** Tests swap in a fake SES (the mailbox simulator's behaviour) — never used by the app itself. */
export function setSesClientForTesting(fake: SesLike | null): void {
  testClient = fake;
  accountCache = null;
}

/** SES_MOCK=1 outside production: the simulator stand-in (lib/email-ses-mock). */
function mockWanted(): boolean {
  return process.env.SES_MOCK === "1" && process.env.NODE_ENV !== "production";
}

function ses(): SesLike | null {
  if (testClient) return testClient;
  if (mockWanted()) {
    testClient = sesMock();
    return testClient;
  }
  const env = sesEnv();
  if (!env) return null;
  const key = `${env.region}|${env.accessKeyId}`;
  if (!client || clientKey !== key) {
    const real = new SESv2Client({ region: env.region, credentials: { accessKeyId: env.accessKeyId, secretAccessKey: env.secretAccessKey }, maxAttempts: 1 });
    client = { send: (command) => real.send(command as Parameters<SESv2Client["send"]>[0]) };
    clientKey = key;
  }
  return client;
}

export function isSesAvailable(): boolean {
  return ses() !== null;
}

type AwsError = { name?: string; message?: string; code?: string; $metadata?: { httpStatusCode?: number }; $retryable?: unknown };

function awsName(e: unknown): string {
  const x = e as AwsError;
  return String(x?.name || x?.code || "Error");
}

/** SES error → [retry later?, stop the whole run?]. */
export function classifySesError(e: unknown): { retryable: boolean; fatal: boolean; error: string } {
  const x = e as AwsError;
  const name = awsName(e);
  const status = x?.$metadata?.httpStatusCode ?? 0;
  const error = `${name}: ${String(x?.message ?? "").slice(0, 300)}`.trim();
  if (/TooManyRequests|Throttl|RequestLimitExceeded/i.test(name)) return { retryable: true, fatal: false, error };
  // The account or the tenant may not send now (paused, suspended, quota used up, identity gone).
  if (/SendingPaused|AccountSuspended|MailFromDomainNotVerified|LimitExceeded|NotFound|AccessDenied|UnrecognizedClient|InvalidClientTokenId|SignatureDoesNotMatch|ExpiredToken/i.test(name))
    return { retryable: true, fatal: true, error };
  if (status >= 500 || /ServiceUnavailable|InternalFailure|Timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up/i.test(`${name} ${x?.message}`))
    return { retryable: true, fatal: false, error };
  // MessageRejected, BadRequest…: this one message can't go; the rest can.
  return { retryable: false, fatal: false, error };
}

/** nodemailer error → the same. */
export function classifySmtpError(e: unknown): { retryable: boolean; fatal: boolean; error: string } {
  const x = e as { message?: string; responseCode?: number; code?: string };
  const error = String(x?.message ?? "send_failed").slice(0, 500);
  const code = Number(x?.responseCode) || Number(error.match(/\b([45]\d\d)\b/)?.[1]) || 0;
  if (code === 535 || code === 534 || code === 530 || /EAUTH|auth|login|credentials/i.test(`${x?.code} ${error}`)) return { retryable: false, fatal: true, error };
  if ((code >= 400 && code < 500) || /ECONNECTION|ETIMEDOUT|ESOCKET|ECONNRESET|EDNS|greylist|try again/i.test(`${x?.code} ${error}`))
    return { retryable: true, fatal: false, error };
  return { retryable: false, fatal: false, error };
}

// ---- Account -------------------------------------------------------------------------

export type SesAccount = {
  /** Emails per second the account may send. */
  maxSendRate: number;
  max24HourSend: number;
  sentLast24Hours: number;
  productionAccess: boolean;
  sendingEnabled: boolean;
};

let accountCache: { at: number; value: SesAccount } | null = null;

/** GetAccount, cached for five minutes. Null when SES isn't set up or can't be reached. */
export async function sesAccount(fresh = false): Promise<SesAccount | null> {
  const c = ses();
  if (!c) return null;
  if (!fresh && accountCache && Date.now() - accountCache.at < 5 * 60_000) return accountCache.value;
  try {
    const r = (await c.send(new GetAccountCommand({}))) as {
      SendQuota?: { MaxSendRate?: number; Max24HourSend?: number; SentLast24Hours?: number };
      ProductionAccessEnabled?: boolean;
      SendingEnabled?: boolean;
    };
    const value: SesAccount = {
      maxSendRate: Math.max(1, Number(r.SendQuota?.MaxSendRate) || 1),
      max24HourSend: Number(r.SendQuota?.Max24HourSend) || 200,
      sentLast24Hours: Number(r.SendQuota?.SentLast24Hours) || 0,
      productionAccess: !!r.ProductionAccessEnabled,
      sendingEnabled: r.SendingEnabled !== false,
    };
    accountCache = { at: Date.now(), value };
    return value;
  } catch (e) {
    console.error("[email] SES GetAccount failed:", classifySesError(e).error);
    return null;
  }
}

// ---- Transports ----------------------------------------------------------------------

export type OutMessage = {
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  /** The editor's From name for this email. */
  fromName?: string;
  /** SES message tags (campaign id…), letters/digits/_/- only. */
  tags?: Record<string, string>;
};

export type SendResult = {
  ok: boolean;
  /** SES MessageId (SMTP: the Message-ID header), how events find the send. */
  providerId: string | null;
  error: string | null;
  /** A temporary failure: try this message again later. */
  retryable: boolean;
  /** Nothing else will go now either (bad login, account paused): stop this run. */
  fatal: boolean;
};

export type Transport = {
  driver: TransportDriver;
  /** The From header used when a message has no name of its own. */
  from: string;
  send: (m: OutMessage) => Promise<SendResult>;
  /** Emails per second this transport may send. */
  maxRate: () => Promise<number>;
  close: () => void;
};

/** "Name <address>" as an address object, so a name with quotes or commas can't break the header. */
function fromHeader(name: string, address: string): string | { name: string; address: string } {
  const n = String(name ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  return n ? { name: n, address } : address;
}

/** RFC 5322 display name, quoted when it needs to be, encoded when it isn't ASCII. */
function formatFrom(name: string, address: string): string {
  const n = String(name ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  if (!n) return address;
  if (/[^\x00-\x7f]/.test(n)) return `=?UTF-8?B?${Buffer.from(n, "utf8").toString("base64")}?= <${address}>`;
  return `"${n.replace(/(["\\])/g, "\\$1")}" <${address}>`;
}

/**
 * The store's own mailbox (Marketing → Email → Sender, store_settings.data.smtp),
 * used as a whole: marketing email never borrows a deployment's env mailbox or
 * mixes fields from it. Null until host, user and password are all set.
 * (lib/mailer's readSmtp, which the order invoice uses, is left as it is.)
 */
export async function readStoreSmtp(): Promise<SmtpConfig | null> {
  if (!isSupabaseConfigured()) return null;
  let cfg: Record<string, unknown> = {};
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    cfg = ((data?.data as Record<string, unknown>)?.smtp as Record<string, unknown>) ?? {};
  } catch {
    return null;
  }
  const t = (v: unknown) => (v == null ? "" : String(v).trim());
  const host = t(cfg.host), user = t(cfg.user);
  // The pass as typed, less what a paste adds (lib/smtp-password); inner spaces are kept.
  const pass = cleanSmtpPassword(cfg.pass);
  if (!host || !user || !pass) return null;
  const port = Number(cfg.port) || 587;
  return { host, port, secure: port === 465, user, pass, fromEmail: t(cfg.fromEmail) || user, fromName: t(cfg.fromName) };
}

/** One email from the store's own mailbox (the Sender tab's "Send test"). */
export async function sendStoreMail(m: { to: string; subject: string; html: string; text?: string }): Promise<{ ok: boolean; error?: string; code?: string }> {
  const cfg = await readStoreSmtp();
  if (!cfg) return { ok: false, error: "smtp_not_configured" };
  return sendWithSmtp(cfg, m);
}

/**
 * One email through a given mailbox (the Sender tab's Test with the values
 * on screen, saved or not). The error carries nodemailer's code (EAUTH…) and
 * never the mailbox's user name or password, even when the server echoes them.
 */
export async function sendWithSmtp(cfg: SmtpConfig, m: { to: string; subject: string; html: string; text?: string }): Promise<{ ok: boolean; error?: string; code?: string }> {
  const transport = nodemailer.createTransport({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: { user: cfg.user, pass: cfg.pass } });
  try {
    await transport.sendMail({ from: fromHeader(cfg.fromName, cfg.fromEmail), to: m.to, subject: m.subject, html: m.html, text: m.text });
    return { ok: true };
  } catch (e) {
    const err = e as Error & { code?: unknown };
    let message = String(err.message ?? "");
    for (const secret of [cfg.pass, cfg.user]) if (secret && secret.length >= 3) message = message.split(secret).join("***");
    return { ok: false, error: message.slice(0, 300), code: typeof err.code === "string" ? err.code : undefined };
  } finally {
    transport.close();
  }
}

/** The store's mailbox, one pooled connection. Null when no mailbox is set. */
export async function smtpTransport(): Promise<Transport | null> {
  const cfg = await readStoreSmtp();
  if (!cfg) return null;
  const transport = nodemailer.createTransport({ pool: true, maxConnections: 2, host: cfg.host, port: cfg.port, secure: cfg.secure, auth: { user: cfg.user, pass: cfg.pass } });
  const from = cfg.fromName ? `${cfg.fromName} <${cfg.fromEmail}>` : cfg.fromEmail;
  const perMinute = Math.min(600, Math.max(1, Number(process.env.EMAIL_RATE_PER_MINUTE) || 30));
  return {
    driver: "smtp",
    from,
    maxRate: async () => perMinute / 60,
    close: () => transport.close(),
    send: async (m) => {
      try {
        const info = await transport.sendMail({ from: m.fromName ? fromHeader(m.fromName, cfg.fromEmail) : from, to: m.to, subject: m.subject, html: m.html, text: m.text, headers: m.headers });
        return { ok: true, providerId: info?.messageId ?? null, error: null, retryable: false, fatal: false };
      } catch (e) {
        return { ok: false, providerId: null, ...classifySmtpError(e) };
      }
    },
  };
}

/** SES for this store, or null if it may not use SES (see the top of the file). */
export async function sesTransport(settings?: TransportSettings): Promise<Transport | null> {
  const c = ses();
  const env = sesEnv();
  const t = settings ?? (await readTransportSettings());
  if (!c || !env || !sesReady(t)) return null;
  const tag = (v: string) => v.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256) || "_";
  const share = Math.min(1, Math.max(0.01, Number(process.env.SES_RATE_SHARE) || 1));
  return {
    driver: "ses",
    from: t.fromEmail,
    // The account's rate, times this store's share of it when several stores' servers send through one account.
    maxRate: async () => Math.max(1, ((await sesAccount())?.maxSendRate ?? 1) * share),
    close: () => {},
    send: async (m) => {
      try {
        const r = (await c.send(
          new SendEmailCommand({
            FromEmailAddress: formatFrom(m.fromName ?? "", t.fromEmail),
            Destination: { ToAddresses: [m.to] },
            Content: {
              Simple: {
                Subject: { Data: m.subject, Charset: "UTF-8" },
                Body: { Html: { Data: m.html, Charset: "UTF-8" }, ...(m.text ? { Text: { Data: m.text, Charset: "UTF-8" } } : {}) },
                Headers: Object.entries(m.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
              },
            },
            EmailTags: Object.entries(m.tags ?? {}).map(([Name, Value]) => ({ Name: tag(Name), Value: tag(Value) })),
            TenantName: t.tenant || undefined,
            ConfigurationSetName: env.configurationSet || undefined,
          }),
        )) as { MessageId?: string };
        return { ok: true, providerId: r.MessageId ?? null, error: null, retryable: false, fatal: false };
      } catch (e) {
        return { ok: false, providerId: null, ...classifySesError(e) };
      }
    },
  };
}

/** Is the sending domain verified as of the last Check? */
export function domainVerified(t: TransportSettings): boolean {
  return !!t.verifiedAt && !t.unverifiedSince;
}

/** How long a domain may stay unverified before its warm-up starts over. */
export const UNVERIFIED_RESET_MS = 72 * 60 * 60_000;

/**
 * The settings change after a Check: verifiedAt set the first time it's
 * verified; a failed Check only notes unverifiedSince, and the warm-up is
 * reset after 72 hours of staying unverified.
 */
export function verificationPatch(t: TransportSettings, verified: boolean, now: number): Partial<TransportSettings> {
  if (verified) {
    const p: Partial<TransportSettings> = {};
    if (!t.verifiedAt) p.verifiedAt = new Date(now).toISOString();
    if (t.unverifiedSince) p.unverifiedSince = null;
    return p;
  }
  if (!t.verifiedAt) return {};
  if (!t.unverifiedSince) return { unverifiedSince: new Date(now).toISOString() };
  if (now - Date.parse(t.unverifiedSince) >= UNVERIFIED_RESET_MS) return { verifiedAt: null, unverifiedSince: null };
  return {};
}

/** May this store send through SES right now (settings-wise)? */
export function sesReady(t: TransportSettings): boolean {
  return t.driver === "ses" && !!t.domain && domainVerified(t) && onDomain(t.fromEmail, t.domain);
}

export type TransportChoice = { transport: Transport | null; error: "ses_unavailable" | "smtp_not_configured" | null };

/**
 * The transport campaigns use. While the store has chosen SES, that is SES or
 * nothing: when SES can't be used right now (domain unverified, keys missing,
 * From not on the domain) the answer is "ses_unavailable" and campaigns pause.
 * Never the mailbox instead: a big send through it would go out at the
 * mailbox's pace, from another address, and could get the mailbox blocked.
 */
export async function campaignTransport(): Promise<TransportChoice> {
  const t = await readTransportSettings();
  if (t.driver === "ses") {
    const ses = await sesTransport(t);
    return ses ? { transport: ses, error: null } : { transport: null, error: "ses_unavailable" };
  }
  const smtp = await smtpTransport();
  return smtp ? { transport: smtp, error: null } : { transport: null, error: "smtp_not_configured" };
}

/**
 * Send test: the campaign's way out, except that a test may use the store's
 * mailbox while SES can't be used (`viaMailbox` tells the page to say so).
 */
export async function testTransport(): Promise<TransportChoice & { viaMailbox: boolean }> {
  const c = await campaignTransport();
  if (c.transport || c.error !== "ses_unavailable") return { ...c, viaMailbox: false };
  const smtp = await smtpTransport();
  return smtp ? { transport: smtp, error: null, viaMailbox: true } : { transport: null, error: "ses_unavailable", viaMailbox: false };
}

// ---- Domain identity -----------------------------------------------------------------

export type DnsRecord = { type: "CNAME" | "TXT" | "MX"; name: string; value: string; purpose: "dkim" | "spf" | "mail_from" | "dmarc"; ok: boolean | null };

export type DomainStatus = {
  domain: string;
  verified: boolean;
  /** SES's DKIM status: PENDING, SUCCESS, FAILED, TEMPORARY_FAILURE, NOT_STARTED. */
  dkim: string;
  mailFrom: string;
  records: DnsRecord[];
};

/** The records the store adds at its DNS host. */
export function domainRecords(domain: string, tokens: string[], region: string): DnsRecord[] {
  const mail = `mail.${domain}`;
  return [
    ...tokens.map((t): DnsRecord => ({ type: "CNAME", name: `${t}._domainkey.${domain}`, value: `${t}.dkim.amazonses.com`, purpose: "dkim", ok: null })),
    { type: "MX", name: mail, value: `10 feedback-smtp.${region}.amazonses.com`, purpose: "mail_from", ok: null },
    { type: "TXT", name: mail, value: "v=spf1 include:amazonses.com ~all", purpose: "spf", ok: null },
    { type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;", purpose: "dmarc", ok: null },
  ];
}

/**
 * Create (or find) the domain identity in SES, set its MAIL FROM to
 * mail.<domain> so SPF aligns, and put it in the store's tenant.
 */
export async function setupSesDomain(input: string): Promise<{ ok: true; status: DomainStatus; settings: TransportSettings } | { ok: false; error: string }> {
  const c = ses();
  const env = sesEnv();
  if (!c || !env) return { ok: false, error: "ses_not_configured" };
  const domain = cleanDomain(input);
  if (!domain) return { ok: false, error: "bad_domain" };
  let tokens: string[] = [];
  try {
    const r = (await c.send(new CreateEmailIdentityCommand({ EmailIdentity: domain, ConfigurationSetName: env.configurationSet || undefined }))) as { DkimAttributes?: { Tokens?: string[] } };
    tokens = r.DkimAttributes?.Tokens ?? [];
  } catch (e) {
    if (!/AlreadyExists/i.test(awsName(e))) return { ok: false, error: classifySesError(e).error };
    const r = (await c.send(new GetEmailIdentityCommand({ EmailIdentity: domain })).catch(() => null)) as { DkimAttributes?: { Tokens?: string[] } } | null;
    tokens = r?.DkimAttributes?.Tokens ?? [];
  }
  try {
    await c.send(new PutEmailIdentityMailFromAttributesCommand({ EmailIdentity: domain, MailFromDomain: `mail.${domain}`, BehaviorOnMxFailure: "USE_DEFAULT_VALUE" }));
  } catch (e) {
    console.error("[email] SES MAIL FROM:", classifySesError(e).error);
  }
  const tenant = tenantName(domain);
  await ensureTenant(c, tenant, domain, env).catch((e) => console.error("[email] SES tenant:", classifySesError(e).error));
  const cur = await readTransportSettings();
  const settings = await saveTransportSettings({
    domain,
    tenant,
    dkimTokens: tokens.slice(0, 3),
    // A new domain starts its warm-up again; the From address must be on it.
    verifiedAt: cur.domain === domain ? cur.verifiedAt : null,
    unverifiedSince: cur.domain === domain ? cur.unverifiedSince : null,
    fromEmail: onDomain(cur.fromEmail, domain) ? cur.fromEmail : "",
  });
  const status = await checkSesDomain();
  return { ok: true, status: status.ok ? status.status : { domain, verified: false, dkim: "PENDING", mailFrom: "PENDING", records: domainRecords(domain, tokens, env.region) }, settings };
}

/** Create the tenant if it isn't there, then attach the domain (and the configuration set) to it. */
async function ensureTenant(c: SesLike, tenant: string, domain: string, env: SesEnv): Promise<void> {
  let arn = "";
  try {
    const r = (await c.send(new CreateTenantCommand({ TenantName: tenant }))) as { TenantArn?: string };
    arn = r.TenantArn ?? "";
  } catch (e) {
    if (!/AlreadyExists/i.test(awsName(e))) throw e;
    const r = (await c.send(new GetTenantCommand({ TenantName: tenant }))) as { Tenant?: { TenantArn?: string } };
    arn = r.Tenant?.TenantArn ?? "";
  }
  // arn:aws:ses:<region>:<account>:tenant/<name>/<id> — the account id is in it.
  const account = arn.split(":")[4];
  if (!account) return;
  const resources = [`arn:aws:ses:${env.region}:${account}:identity/${domain}`];
  if (env.configurationSet) resources.push(`arn:aws:ses:${env.region}:${account}:configuration-set/${env.configurationSet}`);
  for (const ResourceArn of resources) {
    try {
      await c.send(new CreateTenantResourceAssociationCommand({ TenantName: tenant, ResourceArn }));
    } catch (e) {
      if (!/AlreadyExists/i.test(awsName(e))) throw e;
    }
  }
}

/** Ask SES whether the store's domain is verified; the first time it is, warm-up day 1 starts. */
export async function checkSesDomain(): Promise<{ ok: true; status: DomainStatus } | { ok: false; error: string }> {
  const c = ses();
  const env = sesEnv();
  if (!c || !env) return { ok: false, error: "ses_not_configured" };
  const t = await readTransportSettings();
  if (!t.domain) return { ok: false, error: "no_domain" };
  try {
    const r = (await c.send(new GetEmailIdentityCommand({ EmailIdentity: t.domain }))) as {
      VerifiedForSendingStatus?: boolean;
      DkimAttributes?: { Status?: string; Tokens?: string[] };
      MailFromAttributes?: { MailFromDomainStatus?: string };
    };
    const tokens = r.DkimAttributes?.Tokens?.length ? r.DkimAttributes.Tokens : t.dkimTokens;
    const dkim = r.DkimAttributes?.Status ?? "PENDING";
    const mailFrom = r.MailFromAttributes?.MailFromDomainStatus ?? "PENDING";
    const verified = !!r.VerifiedForSendingStatus && dkim === "SUCCESS";
    const dmarc = await dnsHas(`_dmarc.${t.domain}`, /^v=DMARC1/i);
    const records = domainRecords(t.domain, tokens, env.region).map((x) => ({
      ...x,
      ok: x.purpose === "dkim" ? dkim === "SUCCESS" : x.purpose === "dmarc" ? dmarc : mailFrom === "SUCCESS",
    }));
    const patch = verificationPatch(t, verified, Date.now());
    if (tokens.join() !== t.dkimTokens.join()) patch.dkimTokens = tokens.slice(0, 3);
    if (Object.keys(patch).length) await saveTransportSettings(patch);
    return { ok: true, status: { domain: t.domain, verified, dkim, mailFrom, records } };
  } catch (e) {
    return { ok: false, error: classifySesError(e).error };
  }
}

/** Does a DNS TXT record at `name` match? Null when DNS can't be asked. */
export async function dnsHas(name: string, re: RegExp): Promise<boolean> {
  try {
    const rows = await withTimeout(resolveTxt(name), 4000);
    return rows.some((parts) => re.test(parts.join("")));
  } catch {
    return false;
  }
}

async function dnsMx(name: string, re: RegExp): Promise<boolean> {
  try {
    const rows = await withTimeout(resolveMx(name), 4000);
    return rows.some((r) => re.test(r.exchange));
  } catch {
    return false;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

// ---- Bulk-sender checklist -------------------------------------------------------------

export type ChecklistItem = { key: "spf" | "dkim" | "dmarc" | "unsubscribe" | "complaints"; ok: boolean | null; detail: string };

/**
 * Gmail's and Yahoo's rules for bulk senders, checked for this store:
 * SPF, DKIM and DMARC on its domain, one-click unsubscribe, complaint rate.
 * `ok: null` = can't tell yet (no domain, nothing sent).
 */
export async function senderChecklist(domainStatus: DomainStatus | null): Promise<ChecklistItem[]> {
  const t = await readTransportSettings();
  const d = t.domain;
  const [spf, dmarc] = d
    ? await Promise.all([
        // With SES the envelope sender is mail.<domain>: SPF passes and aligns there.
        Promise.all([dnsHas(`mail.${d}`, /^v=spf1 .*include:amazonses\.com/i), dnsMx(`mail.${d}`, /amazonses\.com$/i)]).then(([a, b]) => a && b),
        dnsHas(`_dmarc.${d}`, /^v=DMARC1/i),
      ])
    : [null, null];
  const rate = await complaintRate();
  return [
    { key: "spf", ok: d ? spf : null, detail: d ? `mail.${d}` : "" },
    { key: "dkim", ok: domainStatus ? domainStatus.dkim === "SUCCESS" : null, detail: domainStatus?.dkim ?? "" },
    { key: "dmarc", ok: d ? dmarc : null, detail: d ? `_dmarc.${d}` : "" },
    // Every campaign email carries List-Unsubscribe + List-Unsubscribe-Post (RFC 8058).
    { key: "unsubscribe", ok: true, detail: "List-Unsubscribe-Post" },
    { key: "complaints", ok: rate.delivered < 100 ? null : rate.rate < 0.001, detail: rate.delivered ? `${(rate.rate * 100).toFixed(2)}%` : "" },
  ];
}

/** Complaints per email delivered over the last 30 days. */
export async function complaintRate(): Promise<{ delivered: number; complained: number; rate: number }> {
  if (!isSupabaseConfigured()) return { delivered: 0, complained: 0, rate: 0 };
  const sb = getServerSupabase();
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const [{ count: delivered }, { count: complained }] = await Promise.all([
    sb.from("email_sends").select("id", { count: "exact", head: true }).eq("status", "sent").gte("sent_at", since),
    sb.from("email_sends").select("id", { count: "exact", head: true }).not("complained_at", "is", null).gte("sent_at", since),
  ]);
  const n = delivered ?? 0;
  const c = complained ?? 0;
  return { delivered: n, complained: c, rate: n ? c / n : 0 };
}

// ---- Warm-up -------------------------------------------------------------------------

/**
 * A new domain's daily limit for its first two weeks, then none (the SES
 * account's own 24-hour quota still applies). Mailbox providers trust a new
 * sender by its history; jumping straight to thousands a day is what gets a
 * domain throttled or junked.
 */
export const WARMUP_CAPS = [50, 100, 200, 400, 700, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 10000, 15000];

/** "2026-12-08" on the store's clock. */
function dayOf(epoch: number, tz: string): string {
  return epochToWall(epoch, tz).slice(0, 10);
}

/** Midnight that starts the next day on the store's clock. */
export function nextDayStart(epoch: number, tz: string): number {
  const today = dayOf(epoch, tz);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  const at = wallTimeToEpoch(`${d.toISOString().slice(0, 10)}T00:00`, tz);
  return Number.isFinite(at) && at > epoch ? at : epoch + 86400_000;
}

/** Day 1, 2, … of the warm-up (by the store's calendar), and today's cap; cap null after day 14. */
export function warmupDay(verifiedAt: string | null, now: number, tz: string): { day: number; cap: number | null } {
  if (!verifiedAt) return { day: 0, cap: null };
  const start = Date.parse(`${dayOf(Date.parse(verifiedAt), tz)}T00:00:00Z`);
  const today = Date.parse(`${dayOf(now, tz)}T00:00:00Z`);
  const day = Math.floor((today - start) / 86400_000) + 1;
  return { day, cap: day >= 1 && day <= WARMUP_CAPS.length ? WARMUP_CAPS[day - 1] : null };
}

/** How many more emails SES may send for this store today, and when the count starts over. */
export async function sesAllowance(t: TransportSettings, tz: string = DEFAULT_TIMEZONE, now = Date.now()): Promise<{ left: number; day: number; cap: number | null; sentToday: number; resetsAt: number }> {
  const { day, cap } = warmupDay(t.verifiedAt, now, tz);
  const resetsAt = nextDayStart(now, tz);
  const startOfToday = wallTimeToEpoch(`${dayOf(now, tz)}T00:00`, tz);
  let sentToday = 0;
  if (isSupabaseConfigured()) {
    const { count } = await getServerSupabase()
      .from("email_sends")
      .select("id", { count: "exact", head: true })
      .eq("provider", "ses")
      .gte("sent_at", new Date(Number.isFinite(startOfToday) ? startOfToday : now - 86400_000).toISOString());
    sentToday = count ?? 0;
  }
  const acct = await sesAccount();
  const quotaLeft = acct ? Math.max(0, acct.max24HourSend - acct.sentLast24Hours) : Infinity;
  const left = Math.max(0, Math.min(cap == null ? Infinity : cap - sentToday, quotaLeft));
  return { left, day, cap, sentToday, resetsAt };
}
