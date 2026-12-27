-- ============================================================================
-- PREPCBT — COMPLETE EXECUTABLE ROLLBACK FOR:
--   supabase_stage1b_independent_candidate_fixes.sql
-- Status: FOR REVIEW ONLY — DO NOT EXECUTE UNLESS REVERTING THE MIGRATION
--
-- Restores the exact pre-migration definitions, security settings, and grants
-- of guard_independent_profile_fields() and register_independent_candidate(),
-- and removes all objects introduced by supabase_stage1b_independent_candidate_fixes.sql.
-- Does not drop unrelated objects or modify candidate records.
-- ============================================================================

begin;

-- 1. Remove new RPCs & durable rate-limit storage introduced by the fixes migration
revoke all on function public.sync_independent_email_verification() from public, anon, authenticated;
drop function if exists public.sync_independent_email_verification();

revoke all on function public.resolve_auth_candidate_by_username(text) from public, anon, authenticated, service_role;
drop function if exists public.resolve_auth_candidate_by_username(text);

revoke all on function public.clear_username_login_rate_limit(text) from public, anon, authenticated, service_role;
drop function if exists public.clear_username_login_rate_limit(text);

revoke all on function public.check_and_increment_username_login_rate_limit(text, integer, integer) from public, anon, authenticated, service_role;
drop function if exists public.check_and_increment_username_login_rate_limit(text, integer, integer);

drop table if exists public.username_login_attempts;

-- 2. Remove indexes introduced by the fixes migration
drop index if exists public.idx_candidates_auth_username_unique;
drop index if exists public.idx_candidates_username_normalized;

-- 3. Restore original guard_independent_profile_fields() & trigger
create or replace function public.guard_independent_profile_fields()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if not public.is_platform_admin() then
    if tg_op = 'INSERT' then
      new.email_verified := false;
    elsif tg_op = 'UPDATE' then
      new.email_verified := old.email_verified;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_independent_profile_fields on public.candidate_independent_profiles;
create trigger trg_guard_independent_profile_fields
  before insert or update on public.candidate_independent_profiles
  for each row
  execute function public.guard_independent_profile_fields();

-- 4. Restore original register_independent_candidate() & grants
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
begin
  if v_uid is null then
    raise exception 'Authentication required to register an independent candidate.';
  end if;

  select lower(trim(u.email)), u.email_confirmed_at
    into v_auth_email, v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if not found or coalesce(v_auth_email, '') = '' then
    raise exception 'Verified Supabase Auth email is required.';
  end if;

  -- Return existing profile if already bound to this Auth user (prevents duplicates)
  select * into v_existing
  from public.candidates c
  where c.user_id = v_uid
  limit 1;

  if found then
    return jsonb_build_object(
      'success', true,
      'alreadyExists', true,
      'id', v_existing.id,
      'fullName', v_existing.full_name,
      'username', v_existing.username,
      'email', v_auth_email,
      'examType', v_existing.exam_type,
      'candidateType', v_existing.candidate_type
    );
  end if;

  if trim(coalesce(p_full_name, '')) = '' or v_clean_user = '' then
    raise exception 'Full name and username are required.';
  end if;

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
    (v_email_confirmed_at is not null),
    now()
  )
  on conflict (candidate_id) do nothing;

  return jsonb_build_object(
    'success', true,
    'alreadyExists', false,
    'id', v_cand_id,
    'fullName', trim(p_full_name),
    'username', v_clean_user,
    'email', v_auth_email,
    'examType', coalesce(nullif(trim(p_exam_type), ''), 'JAMB UTME'),
    'candidateType', 'independent'
  );
end;
$$;

revoke all on function public.register_independent_candidate(text, text, text, jsonb) from public, anon;
grant execute on function public.register_independent_candidate(text, text, text, jsonb) to authenticated;

do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'postgres') then
    execute 'alter function public.guard_independent_profile_fields() owner to postgres';
    execute 'alter function public.register_independent_candidate(text, text, text, jsonb) owner to postgres';
  end if;
end $$;

commit;
