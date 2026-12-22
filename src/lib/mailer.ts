import "server-only";

import nodemailer from "nodemailer";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { cleanSmtpPassword } from "@/lib/smtp-password";

/**
 * Transactional email over SMTP — used to send an order's invoice from the
 * shop's own mailbox (an Outlook / Microsoft 365 account, per the merchant).
 *
 * Config comes from the Settings row (store_settings.data.smtp) first, so the
 * merchant sets it from the admin without a redeploy, and falls back to env
 * vars (SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM / SMTP_FROM_NAME).
 * Outlook defaults are baked in: smtp.office365.com:587 with STARTTLS.
 *
 * Nothing here throws to the caller: a mailbox that isn't set up yet returns
 * `smtp_not_configured`, and the order action turns that into a plain message.
 */

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromEmail: string;
  fromName: string;
};

const s = (v: unknown): string => (v == null ? "" : String(v));

export async function readSmtp(): Promise<SmtpConfig | null> {
  const env = process.env;
  let cfg: Record<string, unknown> = {};
  if (isSupabaseConfigured()) {
    try {
      const { data } = await getServerSupabase()
        .from("store_settings")
        .select("data")
        .eq("id", "default")
        .maybeSingle();
      cfg = ((data?.data as Record<string, unknown>)?.smtp as Record<string, unknown>) ?? {};
    } catch {
      /* fall through to env */
    }
  }

  const host = s(cfg.host) || env.SMTP_HOST || "smtp.office365.com";
  const port = Number(s(cfg.port) || env.SMTP_PORT || 587);
  const user = s(cfg.user) || env.SMTP_USER || "";
  const pass = cleanSmtpPassword(s(cfg.pass) || env.SMTP_PASS || "");
  const fromEmail = s(cfg.fromEmail) || env.SMTP_FROM || user;
  const fromName = s(cfg.fromName) || env.SMTP_FROM_NAME || "";
  if (!user || !pass) return null; // not set up yet

  return { host, port, secure: port === 465, user, pass, fromEmail, fromName };
}

/** Is a mailbox configured? Lets the UI disable "Send invoice" with a reason. */
export async function isMailerReady(): Promise<boolean> {
  return (await readSmtp()) != null;
}

/** What the mailbox still lacks ("user", "pass"), names only, never a value. Empty when it is ready. */
export async function smtpMissing(): Promise<("user" | "pass")[]> {
  const env = process.env;
  let cfg: Record<string, unknown> = {};
  if (isSupabaseConfigured()) {
    try {
      const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
      cfg = ((data?.data as Record<string, unknown>)?.smtp as Record<string, unknown>) ?? {};
    } catch {
      /* env only */
    }
  }
  const out: ("user" | "pass")[] = [];
  if (!(s(cfg.user) || env.SMTP_USER)) out.push("user");
  if (!cleanSmtpPassword(s(cfg.pass) || env.SMTP_PASS || "")) out.push("pass");
  return out;
}

/** A provider's error without the mailbox's user name or password in it (some servers echo the login). */
function scrub(message: string, cfg: SmtpConfig): string {
  let m = String(message ?? "");
  for (const secret of [cfg.pass, cfg.user]) if (secret && secret.length >= 3) m = m.split(secret).join("***");
  return m.slice(0, 300);
}

export async function sendMail(opts: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}): Promise<{ ok: boolean; error?: string; code?: string }> {
  const cfg = await readSmtp();
  if (!cfg) return { ok: false, error: "smtp_not_configured", code: "NOT_CONFIGURED" };
  try {
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure, // 465 = implicit TLS; 587 = STARTTLS (upgraded automatically)
      auth: { user: cfg.user, pass: cfg.pass },
    });
    const from = cfg.fromName ? `${cfg.fromName} <${cfg.fromEmail}>` : cfg.fromEmail;
    await transport.sendMail({
      from,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      replyTo: opts.replyTo,
      headers: opts.headers,
    });
    return { ok: true };
  } catch (e) {
    const err = e as Error & { code?: string };
    return { ok: false, error: scrub(err.message, cfg), code: typeof err.code === "string" ? err.code : undefined };
  }
}

/**
 * One pooled connection for a campaign: opening a new SMTP session per
 * recipient is slow and is what providers flag. Null when no mailbox is set.
 */
export async function bulkSender(): Promise<{
  send: (m: { to: string; subject: string; html: string; text?: string; headers?: Record<string, string> }) => Promise<{ ok: boolean; error?: string }>;
  close: () => void;
  from: string;
  replyTo: string | null;
} | null> {
  const cfg = await readSmtp();
  if (!cfg) return null;
  const transport = nodemailer.createTransport({
    pool: true,
    maxConnections: 2,
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
  });
  const from = cfg.fromName ? `${cfg.fromName} <${cfg.fromEmail}>` : cfg.fromEmail;
  return {
    from,
    replyTo: cfg.fromEmail || null,
    close: () => transport.close(),
    send: async (m) => {
      try {
        await transport.sendMail({ from, to: m.to, subject: m.subject, html: m.html, text: m.text, headers: m.headers });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  };
}
