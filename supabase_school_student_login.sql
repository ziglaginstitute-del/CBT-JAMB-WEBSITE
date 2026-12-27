-- ============================================================================
-- PREPCBT — SCHOOL STUDENT LOGIN SUPPORT (SERVICE_ROLE-ONLY RPCS)
-- Enables institutional students created by a School Admin (username + passcode)
-- to authenticate from any device and receive a scoped Supabase Auth session
-- bound to their school's active enrolment.
-- ============================================================================

begin;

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
  where lower(trim(c.username)) = v_clean_user
    and c.candidate_type = 'institutional'
    and c.institution_id is not null
    and i.status = 'active'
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
    'password', v_cand.password,
    'fullName', v_cand.full_name,
    'status', v_cand.status
  );
end;
$$;

revoke all on function public.resolve_school_candidate_for_login(text) from public, anon, authenticated;
grant execute on function public.resolve_school_candidate_for_login(text) to service_role;

create or replace function public.bind_school_candidate_auth_and_enrolment(
  p_candidate_id text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_cand public.candidates%rowtype;
begin
  if nullif(trim(coalesce(p_candidate_id, '')), '') is null or p_user_id is null then
    raise exception 'Candidate ID and Auth user ID are required.';
  end if;

  select * into v_cand
  from public.candidates
  where id = trim(p_candidate_id)
    and candidate_type = 'institutional'
    and institution_id is not null
  for update;

  if not found then
    raise exception 'Institutional candidate not found.';
  end if;

  if v_cand.user_id is not null and v_cand.user_id <> p_user_id then
    raise exception 'Candidate is already bound to another Auth account.';
  end if;

  update public.candidates
  set user_id = p_user_id,
      updated_at = now()
  where id = v_cand.id;

  insert into public.candidate_institution_enrollments (
    candidate_id, institution_id, status, registration_source, enrolled_at, updated_at
  ) values (
    v_cand.id, v_cand.institution_id, 'active', 'admin_roster', now(), now()
  )
  on conflict (candidate_id, institution_id) do update
    set status = case
          when public.candidate_institution_enrollments.status = 'pending' then 'active'
          else public.candidate_institution_enrollments.status
        end,
        updated_at = now();

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand.id,
    'institutionId', v_cand.institution_id
  );
end;
$$;

revoke all on function public.bind_school_candidate_auth_and_enrolment(text, uuid) from public, anon, authenticated;
grant execute on function public.bind_school_candidate_auth_and_enrolment(text, uuid) to service_role;

commit;
