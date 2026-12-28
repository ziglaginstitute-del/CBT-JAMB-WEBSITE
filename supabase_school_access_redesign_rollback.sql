-- ============================================================================
-- PREPCBT — ROLLBACK FOR SCHOOL & INDEPENDENT CANDIDATE ACCESS REDESIGN
--
-- SAFETY & CONSEQUENCES:
--   1. Non-destructive to candidate rows, candidate_institution_enrollments,
--      exam_history, institutions, and auth.users.
--   2. NEVER reintroduces plaintext password exposure in any RPC.
--   3. Dropping credential_status, must_change_password, and
--      credentials_revoked_at removes temporary/revoked DB flags; however,
--      banned Auth users in auth.users remain blocked at the Supabase Auth
--      layer. If you only need an emergency code rollback without losing
--      credential lifecycle state, run ONLY Sections 1 and 2 and skip Section 3.
-- ============================================================================

begin;

-- 1. Drop newly added functions
drop function if exists public.get_my_school_enrolments();
drop function if exists public.consume_school_activation_invitation(text, uuid);
drop function if exists public.verify_school_activation_token(text);
drop function if exists public.create_school_activation_invitation(uuid, text, text, integer);
drop function if exists public.complete_school_password_change();

-- 2. Restore resolve_school_candidate_for_login WITHOUT plaintext password exposure
--    and preserving mandatory active enrolment + active institution checks.
create or replace function public.resolve_school_candidate_for_login(
  p_username text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_cand public.candidates%rowtype;
  v_inst public.institutions%rowtype;
begin
  if v_clean_user = '' or v_clean_user !~ '^[a-z0-9._/-]{3,64}$' then
    return null;
  end if;

  select c.* into v_cand
  from public.candidates c
  join public.institutions i on i.id = c.institution_id
  inner join public.candidate_institution_enrollments e
    on e.candidate_id = c.id and e.institution_id = c.institution_id
  where lower(trim(c.username)) = v_clean_user
    and c.candidate_type = 'institutional'
    and c.institution_id is not null
    and c.user_id is not null
    and i.status = 'active'
    and e.status = 'active'
  order by c.created_at desc
  limit 1;

  if not found then
    return null;
  end if;

  select * into v_inst
  from public.institutions
  where id = v_cand.institution_id;

  return jsonb_build_object(
    'candidateId', v_cand.id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name,
    'institutionCode', v_inst.code,
    'userId', v_cand.user_id,
    'fullName', v_cand.full_name,
    'status', v_cand.status
  );
end;
$$;

revoke all on function public.resolve_school_candidate_for_login(text) from public, anon, authenticated;
grant execute on function public.resolve_school_candidate_for_login(text) to service_role;

-- 3. Remove added constraints and columns (optional: skip if preserving lifecycle flags)
alter table public.candidate_invitations
  drop constraint if exists candidate_invitations_type_check,
  drop column if exists invitation_type;

alter table public.candidates
  drop constraint if exists candidates_credential_status_check,
  drop column if exists class_group,
  drop column if exists credentials_revoked_at,
  drop column if exists activated_at,
  drop column if exists credential_issued_at,
  drop column if exists credential_status,
  drop column if exists must_change_password;

commit;
