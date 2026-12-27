-- ============================================================================
-- PREPCBT — STAGE 1B TARGETED INDEPENDENT CANDIDATE FIXES
-- Version: 2026-12-27.2 (Pre-Deployment Security Corrections)
-- Status: FOR REVIEW ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL
--
-- Scope:
--   1. Exact normalized username index & conditional partial unique index
--      (for Auth-bound candidates where user_id IS NOT NULL, without modifying
--       or deleting any existing candidate records).
--   2. Durable shared rate-limiting table & atomic RPCs for Edge Function
--      username login (service_role-only).
--   3. Exact normalized username resolution RPC (service_role-only; no LIKE/ILIKE).
--   4. Fix guard_independent_profile_fields() privilege boundary (SECURITY INVOKER).
--   5. Enforce email_confirmed_at IS NOT NULL in register_independent_candidate()
--      and sync email_verified on conflict.
--   6. Add narrowly scoped sync_independent_email_verification() RPC.
--
-- Complete executable rollback is in:
--   supabase_stage1b_independent_candidate_fixes_rollback.sql
-- ============================================================================

begin;

-- 1. Normalized username lookup index & conditional partial unique index for Auth-bound users
create index if not exists idx_candidates_username_normalized
  on public.candidates (lower(trim(username)));

do $$
begin
  if not exists (
    select 1
    from public.candidates
    where user_id is not null
      and nullif(trim(username), '') is not null
    group by lower(trim(username))
    having count(*) > 1
  ) then
    execute 'create unique index if not exists idx_candidates_auth_username_unique
             on public.candidates (lower(trim(username)))
             where user_id is not null and nullif(trim(username), '''') is not null';
  end if;
end $$;

-- 2. Durable shared rate-limiting storage for username login (service_role-only)
create table if not exists public.username_login_attempts (
  rate_key text primary key,
  attempt_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  last_attempt_at timestamptz not null default now()
);

alter table public.username_login_attempts enable row level security;
revoke all on table public.username_login_attempts from public, anon, authenticated;
grant select, insert, update, delete on table public.username_login_attempts to service_role;

create or replace function public.check_and_increment_username_login_rate_limit(
  p_rate_key text,
  p_max_attempts integer default 10,
  p_window_seconds integer default 900
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_key text := trim(coalesce(p_rate_key, ''));
  v_max integer := greatest(1, coalesce(p_max_attempts, 10));
  v_window interval := make_interval(secs => greatest(60, coalesce(p_window_seconds, 900)));
  v_row public.username_login_attempts%rowtype;
  v_next_count integer;
begin
  if v_clean_key = '' then
    raise exception 'Rate limit key is required.';
  end if;

  -- Opportunistic expiry cleanup of stale rows older than 24 hours
  delete from public.username_login_attempts
  where last_attempt_at < (now() - interval '24 hours');

  insert into public.username_login_attempts (
    rate_key, attempt_count, window_started_at, last_attempt_at
  ) values (
    v_clean_key, 0, now(), now()
  )
  on conflict (rate_key) do nothing;

  select * into v_row
  from public.username_login_attempts
  where rate_key = v_clean_key
  for update;

  if v_row.locked_until is not null and now() < v_row.locked_until then
    return jsonb_build_object(
      'allowed', false,
      'lockedUntil', v_row.locked_until,
      'attemptCount', v_row.attempt_count
    );
  end if;

  if now() > (v_row.window_started_at + v_window) then
    v_next_count := 1;
    update public.username_login_attempts
    set attempt_count = v_next_count,
        window_started_at = now(),
        locked_until = null,
        last_attempt_at = now()
    where rate_key = v_clean_key;
  else
    v_next_count := v_row.attempt_count + 1;
    update public.username_login_attempts
    set attempt_count = v_next_count,
        locked_until = case when v_next_count > v_max then now() + v_window else null end,
        last_attempt_at = now()
    where rate_key = v_clean_key;
  end if;

  if v_next_count > v_max then
    return jsonb_build_object(
      'allowed', false,
      'lockedUntil', now() + v_window,
      'attemptCount', v_next_count
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'attemptCount', v_next_count
  );
end;
$$;

revoke all on function public.check_and_increment_username_login_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_and_increment_username_login_rate_limit(text, integer, integer) to service_role;

create or replace function public.clear_username_login_rate_limit(
  p_rate_key text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  delete from public.username_login_attempts
  where rate_key = trim(coalesce(p_rate_key, ''));
end;
$$;

revoke all on function public.clear_username_login_rate_limit(text) from public, anon, authenticated;
grant execute on function public.clear_username_login_rate_limit(text) to service_role;

-- 3. Exact normalized username -> user_id resolution (service_role-only, zero LIKE/ILIKE wildcards)
create or replace function public.resolve_auth_candidate_by_username(
  p_username text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_match_count integer := 0;
  v_cand public.candidates%rowtype;
begin
  if v_clean_user = '' or v_clean_user !~ '^[a-z0-9._-]{3,64}$' then
    return null;
  end if;

  select count(*) into v_match_count
  from public.candidates c
  where lower(trim(c.username)) = v_clean_user
    and c.user_id is not null;

  if v_match_count <> 1 then
    return null;
  end if;

  select * into v_cand
  from public.candidates c
  where lower(trim(c.username)) = v_clean_user
    and c.user_id is not null
  limit 1;

  return jsonb_build_object(
    'candidateId', v_cand.id,
    'userId', v_cand.user_id
  );
end;
$$;

revoke all on function public.resolve_auth_candidate_by_username(text) from public, anon, authenticated;
grant execute on function public.resolve_auth_candidate_by_username(text) to service_role;

-- 4. Fix guard_independent_profile_fields() using SECURITY INVOKER so
--    current_user reflects the actual invoker ('authenticated' for direct client
--    calls vs 'postgres'/'supabase_admin'/'service_role' inside trusted
--    SECURITY DEFINER RPCs owned by postgres).
create or replace function public.guard_independent_profile_fields()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_is_trusted_server boolean := (
    current_user in ('postgres', 'supabase_admin', 'service_role')
    or auth.role() = 'service_role'
  );
begin
  if v_is_trusted_server or public.is_platform_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.email_verified := false;
  elsif tg_op = 'UPDATE' then
    new.email_verified := old.email_verified;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_independent_profile_fields on public.candidate_independent_profiles;
create trigger trg_guard_independent_profile_fields
  before insert or update on public.candidate_independent_profiles
  for each row
  execute function public.guard_independent_profile_fields();

-- 5. Update register_independent_candidate() to enforce email_confirmed_at IS NOT NULL
--    and synchronize email_verified on conflict.
create or replace function public.register_independent_candidate(
  p_full_name text,
  p_username text,
  p_exam_type text default 'JAMB UTME',
  p_registered_subjects jsonb default '["english", "mathematics", "physics", "chemistry"]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_auth_email text;
  v_email_confirmed_at timestamptz;
  v_existing public.candidates%rowtype;
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_cand_id text;
  v_is_verified boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required to register an independent candidate.';
  end if;

  select lower(trim(u.email)), u.email_confirmed_at
    into v_auth_email, v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if not found or coalesce(v_auth_email, '') = '' or v_email_confirmed_at is null then
    raise exception 'Email address must be confirmed before completing independent candidate registration.';
  end if;

  v_is_verified := true;

  -- Return existing profile if already bound to this Auth user (prevents duplicates)
  select * into v_existing
  from public.candidates c
  where c.user_id = v_uid
  limit 1;

  if found then
    insert into public.candidate_independent_profiles (
      candidate_id, preferred_exams, email_verified, updated_at
    ) values (
      v_existing.id,
      jsonb_build_array(coalesce(nullif(trim(v_existing.exam_type), ''), 'JAMB UTME')),
      v_is_verified,
      now()
    )
    on conflict (candidate_id) do update
      set email_verified = excluded.email_verified,
          updated_at = now()
      where public.candidate_independent_profiles.email_verified is distinct from excluded.email_verified;

    return jsonb_build_object(
      'success', true,
      'alreadyExists', true,
      'id', v_existing.id,
      'fullName', v_existing.full_name,
      'username', v_existing.username,
      'email', v_auth_email,
      'emailVerified', v_is_verified,
      'examType', v_existing.exam_type,
      'candidateType', v_existing.candidate_type
    );
  end if;

  if trim(coalesce(p_full_name, '')) = '' or v_clean_user = '' then
    raise exception 'Full name and username are required.';
  end if;

  if v_clean_user !~ '^[a-z0-9._-]{3,30}$' then
    raise exception 'Username must be 3 to 30 characters using letters, numbers, dots, underscores, or hyphens.';
  end if;

  -- Serialize concurrent registrations for the same normalized username
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('prepcbt_username:' || v_clean_user));

  if exists (select 1 from public.candidates where lower(trim(username)) = v_clean_user) then
    raise exception 'Username is already taken.';
  end if;

  v_cand_id := 'cand-' || replace(pg_catalog.gen_random_uuid()::text, '-', '');

  insert into public.candidates (
    id, user_id, full_name, username, password, exam_type, category,
    candidate_type, institution_id, registered_subjects, center, seat_number,
    status, exam_result
  ) values (
    v_cand_id,
    v_uid,
    trim(p_full_name),
    v_clean_user,
    '[AUTH_MANAGED]',
    coalesce(nullif(trim(p_exam_type), ''), 'JAMB UTME'),
    'Online Self-Service',
    'independent',
    null,
    coalesce(p_registered_subjects, '["english", "mathematics", "physics", "chemistry"]'::jsonb),
    'PrepCBT Online Portal (Independent)',
    'Online',
    'Pending',
    jsonb_build_object('email', v_auth_email, 'resultsReleased', true)
  );

  insert into public.candidate_independent_profiles (
    candidate_id, preferred_exams, email_verified, updated_at
  ) values (
    v_cand_id,
    jsonb_build_array(coalesce(nullif(trim(p_exam_type), ''), 'JAMB UTME')),
    v_is_verified,
    now()
  )
  on conflict (candidate_id) do update
    set email_verified = excluded.email_verified,
        updated_at = now();

  return jsonb_build_object(
    'success', true,
    'alreadyExists', false,
    'id', v_cand_id,
    'fullName', trim(p_full_name),
    'username', v_clean_user,
    'email', v_auth_email,
    'emailVerified', v_is_verified,
    'examType', coalesce(nullif(trim(p_exam_type), ''), 'JAMB UTME'),
    'candidateType', 'independent'
  );
end;
$$;

revoke all on function public.register_independent_candidate(text, text, text, jsonb) from public, anon;
grant execute on function public.register_independent_candidate(text, text, text, jsonb) to authenticated;

-- 6. Narrowly scoped trusted RPC to synchronize candidate_independent_profiles.email_verified
--    from auth.users.email_confirmed_at for the currently authenticated candidate.
create or replace function public.sync_independent_email_verification()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email_confirmed_at timestamptz;
  v_cand public.candidates%rowtype;
  v_is_verified boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select u.email_confirmed_at
    into v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if not found then
    return jsonb_build_object('success', false, 'reason', 'Auth user not found.');
  end if;

  v_is_verified := (v_email_confirmed_at is not null);

  select * into v_cand
  from public.candidates c
  where c.user_id = v_uid
  limit 1;

  if not found then
    return jsonb_build_object('success', true, 'synced', false, 'emailVerified', v_is_verified);
  end if;

  if v_cand.candidate_type = 'independent' then
    insert into public.candidate_independent_profiles (
      candidate_id, preferred_exams, email_verified, updated_at
    ) values (
      v_cand.id,
      jsonb_build_array(coalesce(nullif(trim(v_cand.exam_type), ''), 'JAMB UTME')),
      v_is_verified,
      now()
    )
    on conflict (candidate_id) do update
      set email_verified = excluded.email_verified,
          updated_at = now()
      where public.candidate_independent_profiles.email_verified is distinct from excluded.email_verified;
  end if;

  return jsonb_build_object(
    'success', true,
    'synced', true,
    'candidateId', v_cand.id,
    'emailVerified', v_is_verified
  );
end;
$$;

revoke all on function public.sync_independent_email_verification() from public, anon;
grant execute on function public.sync_independent_email_verification() to authenticated;

commit;
