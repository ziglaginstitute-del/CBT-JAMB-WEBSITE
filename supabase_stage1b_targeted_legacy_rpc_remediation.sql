-- ============================================================================
-- PREPCBT — STAGE 1B TARGETED LEGACY RPC SECURITY REMEDIATION
-- Status: FOR REVIEW ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL
-- Preserves all candidate IDs, examination history, results, enrolments, and
-- legacy function definitions during Stage 1B -> Stage 2 transition.
-- ============================================================================

begin;

-- 1. Revoke PUBLIC and anon execution on legacy plaintext-password RPCs
--    (Preserves function definitions until Stage 2 retirement; frontend does not call them)
revoke all on function public.candidate_login(text, text) from public, anon;
grant execute on function public.candidate_login(text, text) to authenticated, service_role;

revoke all on function public.candidate_register(text, text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.candidate_register(text, text, text, text, text, text, jsonb) to authenticated, service_role;

-- 2. Revoke PUBLIC and anon execution on validate_school_registration_code
revoke all on function public.validate_school_registration_code(text) from public, anon;
grant execute on function public.validate_school_registration_code(text) to authenticated, service_role;

-- 3. Restrict has_institution_role to authenticated and service_role
revoke all on function public.has_institution_role(uuid, text[]) from public, anon;
grant execute on function public.has_institution_role(uuid, text[]) to authenticated, service_role;

-- 4. Harden is_admin() search_path (pg_catalog first) and restrict execution
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.admin_users au
      where au.user_id = auth.uid()
    );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

commit;
