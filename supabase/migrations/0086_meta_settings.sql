-- =============================================================================
-- Meta: every setting in the dashboard, so switching accounts needs no server
-- =============================================================================
-- The Meta app's id and secret, the Facebook Login configuration and the ad
-- account lived in the server's environment file. Moving the store from one
-- Meta business to another (a test business now, the owner's real one when
-- the Shopify store closes) meant editing that file and restarting the site.
--
-- They now live beside the pixel and the Conversions API token, entered on
-- Channels -> Meta. The environment values still work as a fallback, so
-- nothing changes until someone saves new values.
--
--   app_id, app_secret        the Meta app (developers.facebook.com)
--   login_config_id           Facebook Login for Business configuration id
--   ad_account_id             the ad account the Analytics page reads
--   system_token              a System User token: ads results, catalog,
--                             and server events when no separate CAPI token
--   domain_verification       the facebook-domain-verification meta tag code
--   health / health_checked_at  the last "Check everything" result
--
-- Additive only.
-- =============================================================================

begin;

alter table public.meta_connection
  add column if not exists app_id              text,
  add column if not exists app_secret          text,
  add column if not exists login_config_id     text,
  add column if not exists ad_account_id       text,
  add column if not exists system_token        text,
  add column if not exists domain_verification text,
  add column if not exists health              jsonb,
  add column if not exists health_checked_at   timestamptz;

comment on column public.meta_connection.app_secret is
  'Meta app secret. Server-only; never sent to the browser.';
comment on column public.meta_connection.system_token is
  'System User access token (ads_read, catalog_management, business_management). Server-only.';

commit;
