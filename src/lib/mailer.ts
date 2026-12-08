import "server-only";

import nodemailer from "nodemailer";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * Transactional email over SMTP — used to send an order's invoice from the
 * shop's own mailbox (an Outlook / Microsoft 365 account, per the merchant).
 *
 * The mailbox is the store's own: Marketing → Email → Sender
 * (store_settings.data.smtp), set by the merchant without a redeploy, used as
 * a whole. Marketing email (campaigns and Send test) uses only that one. The
 * order invoice may also use a deployment's env mailbox (SMTP_HOST /
 * SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM / SMTP_FROM_NAME), again as a
 * whole, when the store has none: the two are never mixed field by field.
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

/** "store": the Sender tab's mailbox only. "store_or_env": that, else the deployment's env mailbox. */
export type MailboxSource = "store" | "store_or_env";

const s = (v: unknown): string => (v == null ? "" : String(v).trim());

function complete(host: string, port: unknown, user: string, pass: string, fromEmail: string, fromName: string): SmtpConfig | null {
  if (!host || !user || !pass) return null; // not set up yet
  const p = Number(port) || 587;
  return { host, port: p, secure: p === 465, user, pass, fromEmail: fromEmail || user, fromName };
}

export async function readSmtp(source: MailboxSource = "store"): Promise<SmtpConfig | null> {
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
      /* no store mailbox */
    }
  }
  // The pass is kept as typed (spaces can be part of it).
  const own = complete(s(cfg.host), cfg.port, s(cfg.user), cfg.pass == null ? "" : String(cfg.pass), s(cfg.fromEmail), s(cfg.fromName));
  if (own || source === "store") return own;
  const env = process.env;
  return complete(s(env.SMTP_HOST) || "smtp.office365.com", env.SMTP_PORT, s(env.SMTP_USER), env.SMTP_PASS ?? "", s(env.SMTP_FROM), s(env.SMTP_FROM_NAME));
}

/** Is a mailbox configured? Lets the UI disable "Send invoice" with a reason. */
export async function isMailerReady(source: MailboxSource = "store"): Promise<boolean> {
  return (await readSmtp(source)) != null;
}

/** "Name <address>" as an address object, so a name with quotes or commas can't break the header. */
function fromHeader(name: string, address: string): string | { name: string; address: string } {
  const n = String(name ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  return n ? { name: n, address } : address;
}

export async function sendMail(opts: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  /** Overrides the mailbox's sender name for this email (the editor's "From" name). */
  fromName?: string;
  /** Which mailbox may send it (default: the store's own only). */
  source?: MailboxSource;
}): Promise<{ ok: boolean; error?: string }> {
  const cfg = await readSmtp(opts.source ?? "store");
  if (!cfg) return { ok: false, error: "smtp_not_configured" };
  try {
    const transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure, // 465 = implicit TLS; 587 = STARTTLS (upgraded automatically)
      auth: { user: cfg.user, pass: cfg.pass },
    });
    await transport.sendMail({
      from: fromHeader(opts.fromName || cfg.fromName, cfg.fromEmail),
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      replyTo: opts.replyTo,
      headers: opts.headers,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * One pooled connection for a campaign: opening a new SMTP session per
 * recipient is slow and is what providers flag. Null when no mailbox is set.
 */
export async function bulkSender(): Promise<{
  send: (m: { to: string; subject: string; html: string; text?: string; headers?: Record<string, string>; fromName?: string }) => Promise<{ ok: boolean; error?: string }>;
  close: () => void;
  from: string;
  replyTo: string | null;
} | null> {
  const cfg = await readSmtp("store");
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
        await transport.sendMail({ from: m.fromName ? fromHeader(m.fromName, cfg.fromEmail) : from, to: m.to, subject: m.subject, html: m.html, text: m.text, headers: m.headers });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
  };
}
