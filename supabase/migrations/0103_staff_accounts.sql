-- 0103: real sign-ins for the people who work in the shop.
--
-- Until now the dashboard had exactly one login, ADMIN_GATE_USER/ADMIN_GATE_HASH
-- in the environment. Settings > Users and permissions could add a member with a
-- name, an email and a role, and that member could not sign in: the row was a
-- note to the owner, not an account. This is the table that makes it one.
--
-- WHAT IS NOT HERE
--
-- No password, hash, salt or key is written by this file. The owner sets the
-- first password from the dashboard, and the hash is written by the app
-- (bcrypt, src/lib/staff-auth.ts). A migration that seeded a password would put
-- that password in git, in every backup, and in every store on the platform.
--
-- THE ENVIRONMENT OWNER KEEPS WORKING
--
-- ADMIN_GATE_USER is unchanged and has no row here. It stays the way in when
-- the table is empty, when the migration has not been applied, and when
-- somebody has locked themselves out -- which is the whole reason it is not
-- migrated into this table and then switched off.
--
-- SESSIONS END AT ONCE
--
-- session_epoch is the one column that makes "reset the password" and "disable
-- the member" take effect on a session already open. The signed cookie carries
-- the epoch it was minted at; the guard compares it with this column on every
-- request, so raising it by one invalidates every cookie that member holds
-- without a session table to sweep.

begin;

create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),

  -- What they type to sign in. Lower-case, checked in the app
  -- (normalizeUsername); unique here so two members can never share one.
  username text not null,
  name text not null default '',
  email text,

  role text not null default 'staff',

  -- bcrypt. Null means "the owner has not set a password yet", which is how
  -- every member that existed before this migration arrives: listed, named,
  -- and unable to sign in until the owner gives them a password.
  password_hash text,

  -- A password the owner typed for somebody else is a temporary one.
  must_change_password boolean not null default true,

  active boolean not null default true,

  -- Which parts of the dashboard. Ignored for owner and admin, who get all of
  -- them: storing a copy of "everything" is storing something that goes stale
  -- the next time a section is added.
  sections text[] not null default '{}',

  -- Rate limiting that survives a restart, unlike the in-memory counter the
  -- single-owner login used. Locking the account rather than the address is
  -- what stops somebody working through one member's password from a hundred
  -- addresses.
  failed_attempts integer not null default 0,
  locked_until timestamptz,

  -- Raise to end every session this member has open. Never lowered.
  session_epoch integer not null default 1,

  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint app_users_role_check
    check (role in ('owner', 'admin', 'staff', 'limited')),
  -- Belt and braces with normalizeUsername: a row written by hand, by a script
  -- or by a future bug still cannot hold something the shared sign-in page
  -- could not map to a store.
  constraint app_users_username_check
    check (username ~ '^[a-z0-9][a-z0-9._-]*$' and length(username) between 3 and 40),
  constraint app_users_epoch_check check (session_epoch >= 1)
);

-- One account per username: it is what they type, so it has to be unique.
create unique index if not exists app_users_username_idx
  on public.app_users (username);

-- The owner's screen lists everybody; the guard looks one up by username on
-- every request. Both are covered by the unique index above, so the only extra
-- one worth having is for "can this member still sign in".
create index if not exists app_users_active_idx
  on public.app_users (active, role);

-- set_updated_at() is the shared trigger function from 0003.
drop trigger if exists app_users_touch on public.app_users;
create trigger app_users_touch
  before update on public.app_users
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- A password hash is not a field with a lock on it, it is a field that is
-- never read out.
--
-- The app reads this table with the service key only, inside requireAdmin, and
-- never selects password_hash except in the one function that compares it. RLS
-- on with no policies is the lock that LASTS: a revoke does not survive
-- infra/server/sql/02-after-restore.sql, which grants all on all tables to
-- service_role, nor a dump restored --no-privileges. RLS is schema, so it comes
-- back with the table.
alter table public.app_users enable row level security;

revoke all on table public.app_users from public, anon, authenticated;
grant select, insert, update, delete on table public.app_users to service_role;

-- ---------------------------------------------------------------------------
-- Self-test
--
-- Runs as the owner, for whom RLS and grants do not apply, so this checks the
-- SHAPE only. scripts/migration-test/0103/after.sql checks the lock, as the
-- roles the app actually connects as.
do $test$
declare
  v_id uuid;
  v_other uuid;
  n int;
  v_touched timestamptz;
  v_before timestamptz;
begin
  insert into public.app_users (username, name, role)
    values ('sara', 'Sara', 'staff')
    returning id into v_id;

  -- A new member cannot sign in until the owner sets a password, and the
  -- password they are then given is temporary.
  select count(*) into n
    from public.app_users
   where id = v_id and password_hash is null and must_change_password and active;
  if n <> 1 then
    raise exception '__0103_fail__ a new member is not "no password yet, must change, active"';
  end if;

  -- Sections default to none; the app fills in orders+customers on save. An
  -- empty array here must never read as "everything".
  select count(*) into n from public.app_users where id = v_id and sections = '{}';
  if n <> 1 then
    raise exception '__0103_fail__ a new member did not start with no sections';
  end if;

  -- One account per username.
  begin
    insert into public.app_users (username, name) values ('sara', 'Someone else');
    raise exception '__0103_fail__ two members share the username sara';
  exception
    when unique_violation then null;
  end;

  -- A role the app does not know is not a role.
  begin
    insert into public.app_users (username, name, role) values ('bad1', 'Bad', 'superuser');
    raise exception '__0103_fail__ an unknown role was accepted';
  exception
    when check_violation then null;
  end;

  -- A username the shared sign-in page could not map is not a username.
  begin
    insert into public.app_users (username, name) values ('Has Space', 'Bad');
    raise exception '__0103_fail__ a username with a space and capitals was accepted';
  exception
    when check_violation then null;
  end;
  begin
    insert into public.app_users (username, name) values ('ab', 'Too short');
    raise exception '__0103_fail__ a two-character username was accepted';
  exception
    when check_violation then null;
  end;

  -- The epoch starts at 1 and is what ends a session early.
  select session_epoch into n from public.app_users where id = v_id;
  if n <> 1 then
    raise exception '__0103_fail__ session_epoch did not start at 1';
  end if;
  update public.app_users set session_epoch = session_epoch + 1 where id = v_id;
  select session_epoch into n from public.app_users where id = v_id;
  if n <> 2 then
    raise exception '__0103_fail__ session_epoch did not move';
  end if;

  -- Two members do not share an epoch, or disabling one would sign out the
  -- other.
  insert into public.app_users (username, name) values ('nour', 'Nour') returning id into v_other;
  select session_epoch into n from public.app_users where id = v_other;
  if n <> 1 then
    raise exception '__0103_fail__ raising one member''s epoch moved another''s';
  end if;

  -- updated_at moves on its own. Proved by the trigger overwriting a stale
  -- value, not by the clock moving: this file runs as one transaction
  -- (psql -1), where now() never changes, so "later than before" can never be
  -- observed in here.
  v_before := timestamptz '2000-01-01 00:00:00+00';
  update public.app_users
     set name = 'Sara again', updated_at = v_before
   where id = v_id;
  select updated_at into v_touched from public.app_users where id = v_id;
  if v_touched is not distinct from v_before then
    raise exception '__0103_fail__ updated_at did not move on update';
  end if;

  -- Nothing was seeded. The owner in the environment is still the way in, and
  -- a migration that invented an account would be a password in git.
  select count(*) into n from public.app_users where username not in ('sara', 'nour');
  if n <> 0 then
    raise exception '__0103_fail__ % account(s) were seeded by this migration', n;
  end if;

  -- RLS is on. This is the half that survives a restore.
  select count(*) into n
    from pg_class c
    join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relname = 'app_users' and c.relrowsecurity;
  if n <> 1 then
    raise exception '__0103_fail__ row level security is not enabled';
  end if;

  -- ...and with no policies, so being signed in is not a way in.
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'app_users';
  if n <> 0 then
    raise exception '__0103_fail__ app_users has % polic(ies); it should have none', n;
  end if;

  raise exception '__0103_rollback__';
exception
  when others then
    if sqlerrm = '__0103_rollback__' then
      return;
    end if;
    raise;
end
$test$;

commit;
