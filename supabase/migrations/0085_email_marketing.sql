-- =============================================================================
-- Email marketing, on the server
-- =============================================================================
-- Templates, segments and campaigns lived in each browser's localStorage, so a
-- template made on one computer did not exist on another, the starter
-- templates were never saved at all (opening one said "Template not found"),
-- and "Send" only wrote a row saying it had been sent.
--
-- This moves them into the database and adds what a real send needs:
--
--   email_templates     the block templates the editor builds
--   email_segments      saved audience rules (lib/segments)
--   email_campaigns     one send: subject, content snapshot, audience, status
--                       and its counters
--   email_sends         one row per recipient of a campaign: delivery, opens,
--                       clicks, unsubscribe; the token is the recipient's key
--                       in every tracking and unsubscribe link
--   email_suppressions  addresses that must not get marketing email again
--                       (unsubscribed, bounced, complained)
--
-- Additive only. Nothing reads these tables until the code that ships with
-- this migration does.
-- =============================================================================

begin;

create table if not exists public.email_templates (
  id          text primary key,
  name        text not null default '',
  subject     text not null default '',
  preheader   text not null default '',
  theme       jsonb not null default '{}'::jsonb,
  blocks      jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.email_segments (
  id          text primary key,
  name        text not null default '',
  match       text not null default 'all' check (match in ('all', 'any')),
  rules       jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.email_campaigns (
  id             uuid primary key default gen_random_uuid(),
  name           text not null default '',
  subject        text not null default '',
  preheader      text not null default '',
  template_id    text,
  segment_id     text,
  discount_code  text not null default '',
  -- The template as it was when the campaign was sent or scheduled, so later
  -- edits to the template do not change what a sent campaign shows.
  content        jsonb,
  status         text not null default 'draft'
                 check (status in ('draft', 'scheduled', 'sending', 'sent', 'failed', 'cancelled')),
  scheduled_at   timestamptz,
  started_at     timestamptz,
  sent_at        timestamptz,
  recipients     integer not null default 0,
  delivered      integer not null default 0,
  failed         integer not null default 0,
  last_error     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists email_campaigns_status_idx on public.email_campaigns (status, scheduled_at);

create table if not exists public.email_sends (
  id               uuid primary key default gen_random_uuid(),
  campaign_id      uuid not null references public.email_campaigns (id) on delete cascade,
  email            text not null,
  phone            text,
  name             text,
  merge            jsonb not null default '{}'::jsonb,
  token            text not null unique,
  status           text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  error            text,
  sent_at          timestamptz,
  opened_at        timestamptz,
  open_count       integer not null default 0,
  clicked_at       timestamptz,
  click_count      integer not null default 0,
  unsubscribed_at  timestamptz,
  created_at       timestamptz not null default now(),
  unique (campaign_id, email)
);
create index if not exists email_sends_campaign_status_idx on public.email_sends (campaign_id, status);
create index if not exists email_sends_phone_idx on public.email_sends (phone);

create table if not exists public.email_suppressions (
  email        text primary key,
  reason       text not null default 'unsubscribed' check (reason in ('unsubscribed', 'bounced', 'complained', 'manual')),
  campaign_id  uuid,
  created_at   timestamptz not null default now()
);

alter table public.email_templates    enable row level security;
alter table public.email_segments     enable row level security;
alter table public.email_campaigns    enable row level security;
alter table public.email_sends        enable row level security;
alter table public.email_suppressions enable row level security;

grant select, insert, update, delete on table
  public.email_templates, public.email_segments, public.email_campaigns,
  public.email_sends, public.email_suppressions
to service_role;

commit;
