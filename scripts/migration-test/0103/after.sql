-- Probe for 0103, run after the migration is applied.
--
-- The migration's own self-test runs as the OWNER, for whom RLS and grants do
-- not apply -- so it can only prove the shape. This runs as the roles the app
-- actually connects as, which is the only way to know the lock is real.
--
-- It matters more here than on any other table in this repo: every row holds a
-- bcrypt hash of somebody's password, and the anon key is published in the
-- website's own JavaScript.

do $probe$
declare
  n int;
  blocked boolean;
begin
  insert into public.app_users (username, name, role, password_hash)
    values ('probeuser', 'Probe', 'staff', '$2b$12$not.a.real.hash.at.all.just.a.probe.value.xxxxxxxxxxxxx');

  -- ---- anon is shut out ---------------------------------------------------
  --
  -- Either answer counts as closed: zero rows (RLS with no policies) or a
  -- refusal (the grant is gone). Both are checked because they do not survive
  -- the same things -- 02-after-restore.sql grants all on all tables back to
  -- service_role and a dump restores --no-privileges, so after a rebuild the
  -- grant may well be there and RLS is what is still holding.
  begin
    set local role anon;
    select count(*) into n from public.app_users;
    blocked := (n = 0);
    reset role;
  exception
    when insufficient_privilege then
      reset role;
      blocked := true;
  end;
  if not blocked then
    raise exception '__after_0103_fail__ anon can read app_users (password hashes)';
  end if;

  -- ---- and so is a signed-in shopper --------------------------------------
  --
  -- "authenticated" on this platform is a CUSTOMER with an account on the
  -- shop. Reading this table would hand every shopper the staff list and their
  -- password hashes.
  begin
    set local role authenticated;
    select count(*) into n from public.app_users;
    blocked := (n = 0);
    reset role;
  exception
    when insufficient_privilege then
      reset role;
      blocked := true;
  end;
  if not blocked then
    raise exception '__after_0103_fail__ a signed-in shopper can read app_users';
  end if;

  -- Writing is the worse half: an insert here is an account on the dashboard.
  begin
    set local role authenticated;
    insert into public.app_users (username, name, role)
      values ('injected', 'Injected', 'owner');
    reset role;
    raise exception '__after_0103_fail__ a signed-in shopper can create an owner account';
  exception
    when insufficient_privilege then reset role;
    when others then
      reset role;
      if sqlerrm like '__after_0103_fail__%' then raise; end if;
  end;

  -- Nor may a shopper promote themselves by updating a row they cannot read.
  begin
    set local role authenticated;
    update public.app_users set role = 'owner' where username = 'probeuser';
    reset role;
    if found then
      raise exception '__after_0103_fail__ a signed-in shopper can change a member''s role';
    end if;
  exception
    when insufficient_privilege then reset role;
    when others then
      reset role;
      if sqlerrm like '__after_0103_fail__%' then raise; end if;
  end;

  -- ---- service_role, which is what the app uses, still works -------------
  begin
    set local role service_role;
    select count(*) into n from public.app_users where username = 'probeuser';
    if n <> 1 then
      reset role;
      raise exception '__after_0103_fail__ service_role cannot read app_users';
    end if;
    update public.app_users set session_epoch = session_epoch + 1 where username = 'probeuser';
    delete from public.app_users where username = 'probeuser';
    reset role;
  exception
    when insufficient_privilege then
      reset role;
      raise exception '__after_0103_fail__ service_role is locked out of app_users';
  end;

  -- ---- the shape the guard depends on ------------------------------------
  select count(*) into n
    from pg_indexes
   where schemaname = 'public' and indexname = 'app_users_username_idx';
  if n <> 1 then
    raise exception '__after_0103_fail__ the username unique index is missing';
  end if;

  select count(*) into n
    from pg_trigger
   where tgrelid = 'public.app_users'::regclass and tgname = 'app_users_touch';
  if n <> 1 then
    raise exception '__after_0103_fail__ the updated_at trigger is not attached';
  end if;

  -- The four roles the app knows, and nothing else.
  begin
    insert into public.app_users (username, name, role) values ('probebad', 'Bad', 'root');
    raise exception '__after_0103_fail__ an unknown role survived into the live table';
  exception
    when check_violation then null;
  end;

  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'app_users';
  if n <> 0 then
    raise exception '__after_0103_fail__ app_users grew % polic(ies)', n;
  end if;

  -- Nothing was seeded. The environment owner is still the way in, and a
  -- migration that invented an account would be a password in git.
  select count(*) into n from public.app_users;
  if n <> 0 then
    raise exception '__after_0103_fail__ % row(s) left behind; 0103 seeds nothing', n;
  end if;

  raise exception '__after_0103_rollback__';
exception
  when others then
    if sqlerrm = '__after_0103_rollback__' then
      raise notice '0103 probe passed';
      return;
    end if;
    raise;
end
$probe$;
