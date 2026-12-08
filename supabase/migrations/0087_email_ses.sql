-- =============================================================================
-- Email sending providers (Amazon SES next to the store's SMTP mailbox)
-- =============================================================================
-- Campaigns went out over the store's own mailbox, one at a time, 30 a
-- minute. They can now also go out through Amazon SES at the account's rate
-- (lib/email-transport, lib/email-campaigns). What that needs here:
--
--   email_sends
--     status 'sending'    claimed by the sender. A row left in it by a crash
--                         is never sent again (SES may already have it); the
--                         next run marks it failed ('interrupted').
--     provider            'smtp' or 'ses', whichever sent it
--     provider_id         SES's MessageId: SES events find their row by it
--     attempts,           throttled / temporary failures are retried later
--     next_attempt_at     with backoff, up to a limit
--     delivered_at,       from SES events (SNS → /api/email/ses-events)
--     bounced_at,
--     bounce_type,
--     complained_at
--
--   email_campaigns
--     paused_until        a new domain's warm-up cap was reached; the
--                         campaign carries on by itself after this
--     blocked_since       the provider has refused every send since then
--                         (access denied, sending paused…); retried with a
--                         growing pause, failed after 24 hours
--     bounced,            counters filled in from SES events
--     complained
--
-- Additive only: existing rows keep working as they are.
-- =============================================================================

begin;

alter table public.email_sends drop constraint if exists email_sends_status_check;
alter table public.email_sends
  add constraint email_sends_status_check check (status in ('queued', 'sending', 'sent', 'failed', 'skipped'));

alter table public.email_sends
  add column if not exists provider         text,
  add column if not exists provider_id      text,
  add column if not exists attempts         integer not null default 0,
  add column if not exists next_attempt_at  timestamptz,
  add column if not exists delivered_at     timestamptz,
  add column if not exists bounced_at       timestamptz,
  add column if not exists bounce_type      text,
  add column if not exists complained_at    timestamptz;

create unique index if not exists email_sends_provider_id_idx
  on public.email_sends (provider_id) where provider_id is not null;
create index if not exists email_sends_sent_at_idx
  on public.email_sends (sent_at) where provider = 'ses';

alter table public.email_campaigns
  add column if not exists paused_until  timestamptz,
  add column if not exists blocked_since timestamptz,
  add column if not exists bounced       integer not null default 0,
  add column if not exists complained    integer not null default 0;

commit;

notify pgrst, 'reload schema';
