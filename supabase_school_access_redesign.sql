-- ============================================================================
-- PREPCBT — SCHOOL & INDEPENDENT CANDIDATE ACCESS REDESIGN MIGRATION
-- Additive, non-destructive migration:
--   1. Preserves all existing candidates, candidate IDs, Auth user_ids & exam_history.
--   2. Adds credential lifecycle columns to public.candidates (no plaintext passwords).
--   3. Extends public.candidate_invitations for single-use school activation tokens.
--   4. Updates resolve_school_candidate_for_login (drops plaintext password return).
--   5. Adds complete_school_password_change, create_school_activation_invitation,
--      verify_school_activation_token, and consume_school_activation_invitation.
-- ============================================================================

begin;

-- 1. Credential lifecycle & class group columns on public.candidates
alter table public.candidates
  add column if not exists must_change_password boolean not null default false,
  add column if not exists credential_status text not null default 'active',
  add column if not exists credential_issued_at timestamptz,
  add column if not exists activated_at timestamptz,
  add column if not exists credentials_revoked_at timestamptz,
  add column if not exists class_group text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'candidates_credential_status_check'
      and conrelid = 'public.candidates'::regclass
  ) then
    alter table public.candidates
      add constraint candidates_credential_status_check
      check (credential_status in ('invited', 'temporary', 'active', 'revoked'));
  end if;
end $$;

-- 2. Extend public.candidate_invitations for school activation invitations
alter table public.candidate_invitations
  add column if not exists invitation_type text not null default 'enrolment';

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'candidate_invitations'
      and column_name = 'email'
      and is_nullable = 'NO'
  ) then
    alter table public.candidate_invitations
      alter column email drop not null;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'candidate_invitations_type_check'
      and conrelid = 'public.candidate_invitations'::regclass
  ) then
    alter table public.candidate_invitations
      add constraint candidate_invitations_type_check
      check (invitation_type in ('enrolment', 'activation'));
  end if;
end $$;

-- 3. Backfill active enrolments for legacy institutional candidates (explicit transition path)
insert into public.candidate_institution_enrollments (
  candidate_id, institution_id, status, registration_source, enrolled_at, updated_at
)
select
  c.id,
  c.institution_id,
  'active',
  'admin_roster',
  coalesce(c.created_at, now()),
  now()
from public.candidates c
join public.institutions i on i.id = c.institution_id
where c.candidate_type = 'institutional'
  and c.institution_id is not null
  and i.status in ('active', 'pending')
  and coalesce(c.credential_status, 'active') in ('temporary', 'active')
  and c.credentials_revoked_at is null
on conflict (candidate_id, institution_id) do nothing;

-- 4. Update resolve_school_candidate_for_login (service_role only, mandatory active enrolment)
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
    and coalesce(c.credential_status, 'active') in ('temporary', 'active')
    and c.credentials_revoked_at is null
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
    'institutionStatus', v_inst.status,
    'userId', v_cand.user_id,
    'fullName', v_cand.full_name,
    'username', v_cand.username,
    'status', v_cand.status,
    'mustChangePassword', coalesce(v_cand.must_change_password, false),
    'credentialStatus', coalesce(v_cand.credential_status, 'active'),
    'classGroup', v_cand.class_group
  );
end;
$$;

revoke all on function public.resolve_school_candidate_for_login(text) from public, anon, authenticated;
grant execute on function public.resolve_school_candidate_for_login(text) to service_role;

-- 4. First-login temporary password change completion (authenticated candidate only)
create or replace function public.complete_school_password_change()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_cand
  from public.candidates
  where user_id = v_uid
    and candidate_type = 'institutional'
    and institution_id is not null
  for update;

  if not found then
    raise exception 'Authenticated institutional candidate not found.';
  end if;

  if coalesce(v_cand.credential_status, 'active') = 'revoked' or v_cand.credentials_revoked_at is not null then
    raise exception 'Candidate credentials have been revoked.';
  end if;

  update public.candidates
  set must_change_password = false,
      credential_status = 'active',
      activated_at = coalesce(activated_at, now()),
      password = '[AUTH_MANAGED]'
  where id = v_cand.id;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, actor_role, event_type, details
  ) values (
    v_cand.institution_id, v_cand.id, v_uid, 'candidate', 'school_password_changed',
    jsonb_build_object('username', v_cand.username)
  );

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand.id,
    'credentialStatus', 'active',
    'mustChangePassword', false
  );
end;
$$;

revoke all on function public.complete_school_password_change() from public, anon;
grant execute on function public.complete_school_password_change() to authenticated, service_role;

-- 5. Create school activation invitation (authenticated institution admin or platform admin)
create or replace function public.create_school_activation_invitation(
  p_institution_id uuid,
  p_candidate_id text,
  p_token_hash text,
  p_expires_in_days integer default 7
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_hash text := trim(coalesce(p_token_hash, ''));
  v_clean_cand_id text := trim(coalesce(p_candidate_id, ''));
  v_cand public.candidates%rowtype;
  v_enrolment_id uuid;
  v_inv_id uuid;
  v_expires_at timestamptz := now() + make_interval(days => greatest(1, least(coalesce(p_expires_in_days, 7), 30)));
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if p_institution_id is null or v_clean_cand_id = '' or v_clean_hash = '' then
    raise exception 'Institution ID, candidate ID, and hashed token are required.';
  end if;

  if not (public.is_platform_admin() or public.has_institution_role(p_institution_id, array['owner', 'admin', 'staff'])) then
    raise exception 'Unauthorised: only institution administrators may create activation invitations.';
  end if;

  select * into v_cand
  from public.candidates
  where id = v_clean_cand_id
    and institution_id = p_institution_id
    and candidate_type = 'institutional'
  for update;

  if not found then
    raise exception 'Target institutional candidate not found for this institution.';
  end if;

  -- Revoke any prior pending activation invitations for this candidate in this institution
  update public.candidate_invitations
  set status = 'revoked'
  where institution_id = p_institution_id
    and candidate_id = v_cand.id
    and invitation_type = 'activation'
    and status = 'pending';

  insert into public.candidate_institution_enrollments (
    candidate_id, institution_id, status, registration_source
  ) values (
    v_cand.id, p_institution_id, 'invited', 'invitation'
  )
  on conflict (candidate_id, institution_id)
  do update set status = case
    when public.candidate_institution_enrollments.status = 'active' then 'active'
    when public.candidate_institution_enrollments.status in ('suspended', 'withdrawn', 'completed') then public.candidate_institution_enrollments.status
    else 'invited'
  end
  returning id into v_enrolment_id;

  insert into public.candidate_invitations (
    institution_id, enrollment_id, candidate_id, email, token_hash, expires_at, status, invitation_type
  ) values (
    p_institution_id, v_enrolment_id, v_cand.id, nullif(lower(trim(coalesce(v_cand.exam_result->>'email', ''))), ''),
    v_clean_hash, v_expires_at, 'pending', 'activation'
  )
  returning id into v_inv_id;

  update public.candidates
  set credential_status = case when credential_status = 'active' then 'active' else 'invited' end
  where id = v_cand.id;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, actor_role, event_type, details
  ) values (
    p_institution_id, v_cand.id, v_uid, 'admin', 'school_activation_invitation_created',
    jsonb_build_object('invitationId', v_inv_id, 'candidateId', v_cand.id, 'expiresAt', v_expires_at)
  );

  return jsonb_build_object(
    'id', v_inv_id,
    'candidateId', v_cand.id,
    'institutionId', p_institution_id,
    'expiresAt', v_expires_at,
    'status', 'pending'
  );
end;
$$;

revoke all on function public.create_school_activation_invitation(uuid, text, text, integer) from public, anon;
grant execute on function public.create_school_activation_invitation(uuid, text, text, integer) to authenticated, service_role;

-- 6. Verify school activation token (service_role only)
create or replace function public.verify_school_activation_token(
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_inv public.candidate_invitations%rowtype;
  v_inst public.institutions%rowtype;
  v_cand public.candidates%rowtype;
begin
  select * into v_inv
  from public.candidate_invitations
  where token_hash = trim(coalesce(p_token_hash, ''))
    and invitation_type = 'activation'
  for update;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'Invalid or unknown activation token.');
  end if;

  if v_inv.status <> 'pending' or v_inv.used_at is not null then
    return jsonb_build_object('valid', false, 'reason', 'This activation invitation has already been used or revoked.');
  end if;

  if v_inv.expires_at is not null and v_inv.expires_at <= now() then
    update public.candidate_invitations set status = 'expired' where id = v_inv.id;
    return jsonb_build_object('valid', false, 'reason', 'This activation invitation has expired.');
  end if;

  select * into v_inst from public.institutions where id = v_inv.institution_id and status = 'active';
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'The issuing school is not active.');
  end if;

  select * into v_cand from public.candidates where id = v_inv.candidate_id and institution_id = v_inv.institution_id;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'Candidate record not found for this invitation.');
  end if;

  return jsonb_build_object(
    'valid', true,
    'invitationId', v_inv.id,
    'candidateId', v_cand.id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name,
    'institutionCode', v_inst.code,
    'fullName', v_cand.full_name,
    'username', v_cand.username,
    'expiresAt', v_inv.expires_at
  );
end;
$$;

revoke all on function public.verify_school_activation_token(text) from public, anon, authenticated;
grant execute on function public.verify_school_activation_token(text) to service_role;

-- 7. Atomically consume school activation token and activate candidate (service_role only)
create or replace function public.consume_school_activation_invitation(
  p_token_hash text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_inv public.candidate_invitations%rowtype;
  v_inst public.institutions%rowtype;
  v_cand public.candidates%rowtype;
  v_enrol public.candidate_institution_enrollments%rowtype;
begin
  if p_user_id is null or trim(coalesce(p_token_hash, '')) = '' then
    return jsonb_build_object('success', false, 'error', 'Invalid activation request.');
  end if;

  select * into v_inv
  from public.candidate_invitations
  where token_hash = trim(coalesce(p_token_hash, ''))
    and invitation_type = 'activation'
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'Invalid or unknown activation token.');
  end if;

  if v_inv.status <> 'pending' or v_inv.used_at is not null then
    return jsonb_build_object('success', false, 'error', 'This activation invitation has already been used or revoked.');
  end if;

  if v_inv.expires_at is not null and v_inv.expires_at <= now() then
    update public.candidate_invitations set status = 'expired' where id = v_inv.id;
    return jsonb_build_object('success', false, 'error', 'This activation invitation has expired.');
  end if;

  select * into v_inst from public.institutions where id = v_inv.institution_id and status = 'active';
  if not found then
    return jsonb_build_object('success', false, 'error', 'The issuing school is not active.');
  end if;

  select * into v_cand
  from public.candidates
  where id = v_inv.candidate_id
    and institution_id = v_inv.institution_id
    and candidate_type = 'institutional'
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'Candidate record not found for this institution.');
  end if;

  if v_cand.user_id is not null and v_cand.user_id <> p_user_id then
    return jsonb_build_object('success', false, 'error', 'Candidate is already bound to another Auth identity.');
  end if;

  select * into v_enrol
  from public.candidate_institution_enrollments
  where candidate_id = v_cand.id and institution_id = v_inv.institution_id
  for update;

  if found and v_enrol.status in ('suspended', 'withdrawn', 'completed') then
    return jsonb_build_object('success', false, 'error', 'Enrolment status cannot be self-activated.');
  end if;

  update public.candidate_invitations
  set status = 'accepted',
      used_at = now()
  where id = v_inv.id;

  update public.candidates
  set user_id = p_user_id,
      password = '[AUTH_MANAGED]',
      must_change_password = false,
      credential_status = 'active',
      activated_at = now(),
      credentials_revoked_at = null
  where id = v_cand.id;

  insert into public.candidate_institution_enrollments (
    candidate_id, institution_id, status, registration_source, enrolled_at, updated_at
  ) values (
    v_cand.id, v_inv.institution_id, 'active', 'invitation', now(), now()
  )
  on conflict (candidate_id, institution_id) do update
    set status = 'active',
        updated_at = now();

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, actor_role, event_type, details
  ) values (
    v_inv.institution_id, v_cand.id, p_user_id, 'candidate', 'school_activation_invitation_accepted',
    jsonb_build_object('invitationId', v_inv.id, 'username', v_cand.username)
  );

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand.id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name,
    'institutionCode', v_inst.code,
    'fullName', v_cand.full_name,
    'username', v_cand.username,
    'userId', p_user_id
  );
end;
$$;

revoke all on function public.consume_school_activation_invitation(text, uuid) from public, anon, authenticated;
grant execute on function public.consume_school_activation_invitation(text, uuid) to service_role;

-- 8. Ensure resolve_auth_candidate_by_username only resolves independent candidates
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
    and c.candidate_type = 'independent'
    and c.user_id is not null;

  if v_match_count <> 1 then
    return null;
  end if;

  select c.* into v_cand
  from public.candidates c
  where lower(trim(c.username)) = v_clean_user
    and c.candidate_type = 'independent'
    and c.user_id is not null
  limit 1;

  return jsonb_build_object(
    'candidateId', v_cand.id,
    'userId', v_cand.user_id,
    'username', v_cand.username
  );
end;
$$;

revoke all on function public.resolve_auth_candidate_by_username(text) from public, anon, authenticated;
grant execute on function public.resolve_auth_candidate_by_username(text) to service_role;

-- 9. Authoritative authenticated candidate enrolment & school lookup (no client-supplied IDs)
create or replace function public.get_my_school_enrolments()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_rows jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    return '[]'::jsonb;
  end if;

  begin
    select * into strict v_cand
    from public.candidates
    where user_id = v_uid;
  exception
    when no_data_found then
      return '[]'::jsonb;
    when too_many_rows then
      raise exception 'Ambiguous candidate-to-Auth mapping for user %.', v_uid;
  end;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', e.id,
      'candidateId', e.candidate_id,
      'institutionId', i.id,
      'institutionName', i.name,
      'institutionCode', i.code,
      'status', e.status,
      'registrationSource', e.registration_source,
      'className', v_cand.class_group,
      'enrolledAt', e.enrolled_at
    )
    order by e.enrolled_at desc nulls last
  ), '[]'::jsonb)
  into v_rows
  from public.candidate_institution_enrollments e
  join public.institutions i on i.id = e.institution_id
  where e.candidate_id = v_cand.id
    and e.status = 'active'
    and i.status = 'active';

  return v_rows;
end;
$$;

revoke all on function public.get_my_school_enrolments() from public, anon;
grant execute on function public.get_my_school_enrolments() to authenticated, service_role;

commit;
