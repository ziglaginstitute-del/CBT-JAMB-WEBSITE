-- ============================================================================
-- PREPCBT — REGISTRATION INFRASTRUCTURE REMEDIATION (STAGE 1)
-- Atomic, transaction-safe SECURITY DEFINER RPCs for:
--   1. create_candidate_invitation
--   2. revoke_candidate_invitation
--   3. accept_candidate_invitation (FOR UPDATE single-use lock)
--   4. consume_school_code_registration (FOR UPDATE capacity & roster lock)
--   5. get_candidate_workspace_exams (backend-enforced workspace filtering)
-- ============================================================================

-- 1. Create Candidate Invitation (Admin/Owner only; stores ONLY token_hash)
create or replace function public.create_candidate_invitation(
  p_institution_id uuid,
  p_email text,
  p_token_hash text,
  p_candidate_id text default null,
  p_expires_in_days integer default 7
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean_email text := lower(trim(coalesce(p_email, '')));
  v_clean_hash text := trim(coalesce(p_token_hash, ''));
  v_enrolment_id uuid;
  v_inv_id uuid;
  v_expires_at timestamptz := timezone('utc'::text, now()) + make_interval(days => greatest(1, coalesce(p_expires_in_days, 7)));
begin
  if not (public.is_platform_admin() or public.has_institution_role(p_institution_id, array['owner', 'admin'])) then
    raise exception 'Unauthorised: only institution administrators may create invitations.';
  end if;

  if v_clean_email = '' or v_clean_hash = '' then
    raise exception 'Email and hashed token are required.';
  end if;

  if p_candidate_id is not null and trim(p_candidate_id) <> '' then
    insert into public.candidate_institution_enrollments (
      candidate_id, institution_id, status, registration_source
    ) values (
      p_candidate_id, p_institution_id, 'invited', 'invitation'
    )
    on conflict (candidate_id, institution_id)
    do update set status = case
      when candidate_institution_enrollments.status = 'active' then 'active'
      else 'invited'
    end
    returning id into v_enrolment_id;
  end if;

  insert into public.candidate_invitations (
    institution_id, enrollment_id, candidate_id, email, token_hash, expires_at, status
  ) values (
    p_institution_id, v_enrolment_id, nullif(trim(coalesce(p_candidate_id, '')), ''), v_clean_email, v_clean_hash, v_expires_at, 'pending'
  )
  returning id into v_inv_id;

  return jsonb_build_object(
    'id', v_inv_id,
    'institutionId', p_institution_id,
    'email', v_clean_email,
    'expiresAt', v_expires_at,
    'status', 'pending'
  );
end;
$$;

grant execute on function public.create_candidate_invitation(uuid, text, text, text, integer) to authenticated;

-- 2. Revoke Candidate Invitation (Admin/Owner only)
create or replace function public.revoke_candidate_invitation(
  p_invitation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst_id uuid;
begin
  select institution_id into v_inst_id
  from public.candidate_invitations
  where id = p_invitation_id;

  if not found then
    return false;
  end if;

  if not (public.is_platform_admin() or public.has_institution_role(v_inst_id, array['owner', 'admin'])) then
    raise exception 'Unauthorised to revoke this invitation.';
  end if;

  update public.candidate_invitations
  set status = 'revoked'
  where id = p_invitation_id and status = 'pending';

  return true;
end;
$$;

grant execute on function public.revoke_candidate_invitation(uuid) to authenticated;

-- 3. Accept Candidate Invitation (Atomic FOR UPDATE single-use + Auth binding)
create or replace function public.accept_candidate_invitation(
  p_token_hash text,
  p_candidate_id text default null,
  p_full_name text default null,
  p_username text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_inv public.candidate_invitations%rowtype;
  v_inst public.institutions%rowtype;
  v_cand_id text;
  v_clean_user text := lower(trim(coalesce(p_username, '')));
begin
  if v_uid is null then
    raise exception 'Authentication required to accept an invitation.';
  end if;

  -- Lock row so concurrent requests cannot redeem the same invitation twice
  select * into v_inv
  from public.candidate_invitations
  where token_hash = trim(coalesce(p_token_hash, ''))
  for update;

  if not found then
    raise exception 'Invalid invitation token.';
  end if;

  if v_inv.status <> 'pending' or v_inv.used_at is not null then
    raise exception 'This invitation has already been used or revoked.';
  end if;

  if timezone('utc'::text, now()) > v_inv.expires_at then
    update public.candidate_invitations set status = 'expired' where id = v_inv.id;
    raise exception 'This invitation has expired.';
  end if;

  select * into v_inst from public.institutions where id = v_inv.institution_id;
  if not found or v_inst.status <> 'active' then
    raise exception 'Institution is not currently active.';
  end if;

  -- Resolve or create candidate profile bound to auth.uid()
  v_cand_id := coalesce(nullif(trim(coalesce(v_inv.candidate_id, '')), ''), nullif(trim(coalesce(p_candidate_id, '')), ''));

  if v_cand_id is null then
    select id into v_cand_id from public.candidates where user_id = v_uid limit 1;
  end if;

  if v_cand_id is null then
    if trim(coalesce(p_full_name, '')) = '' or v_clean_user = '' then
      raise exception 'Full name and username are required for new candidate accounts.';
    end if;
    if exists (select 1 from public.candidates where lower(trim(username)) = v_clean_user) then
      raise exception 'Username is already taken.';
    end if;
    v_cand_id := 'cand-' || replace(uuid_generate_v4()::text, '-', '');
    insert into public.candidates (
      id, user_id, full_name, username, password, exam_type, category,
      candidate_type, institution_id, center, status, exam_result
    ) values (
      v_cand_id, v_uid, trim(p_full_name), v_clean_user, '[AUTH_MANAGED]',
      'JAMB UTME', v_inst.name, 'institutional', v_inst.id, v_inst.name, 'Pending',
      jsonb_build_object('email', v_inv.email, 'resultsReleased', false)
    );
  else
    -- Bind existing candidate to auth.uid() if not already bound
    update public.candidates
    set user_id = coalesce(user_id, v_uid), updated_at = timezone('utc'::text, now())
    where id = v_cand_id and (user_id is null or user_id = v_uid);
  end if;

  -- Activate institutional enrolment in the same transaction
  insert into public.candidate_institution_enrollments (
    candidate_id, institution_id, status, registration_source, activated_at
  ) values (
    v_cand_id, v_inst.id, 'active',
    case when p_candidate_id is not null then 'existing_linked' else 'invitation' end,
    timezone('utc'::text, now())
  )
  on conflict (candidate_id, institution_id)
  do update set status = 'active', activated_at = coalesce(candidate_institution_enrollments.activated_at, timezone('utc'::text, now()));

  -- Mark invitation single-use accepted
  update public.candidate_invitations
  set status = 'accepted', used_at = timezone('utc'::text, now()), candidate_id = v_cand_id
  where id = v_inv.id;

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand_id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name
  );
end;
$$;

grant execute on function public.accept_candidate_invitation(text, text, text, text) to authenticated;

-- 4. Consume School Registration Code (Atomic FOR UPDATE + roster/capacity checks)
create or replace function public.consume_school_code_registration(
  p_code text,
  p_candidate_id text default null,
  p_full_name text default null,
  p_username text default null,
  p_email text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_code public.institution_registration_codes%rowtype;
  v_inst public.institutions%rowtype;
  v_cand_id text;
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_clean_email text := lower(trim(coalesce(p_email, '')));
begin
  if v_uid is null then
    raise exception 'Authentication required before joining a school.';
  end if;

  select * into v_code
  from public.institution_registration_codes
  where upper(trim(code)) = upper(trim(coalesce(p_code, '')))
  for update;

  if not found or v_code.status <> 'active' then
    raise exception 'Invalid or revoked school registration code.';
  end if;

  if v_code.expires_at is not null and timezone('utc'::text, now()) > v_code.expires_at then
    update public.institution_registration_codes set status = 'expired' where id = v_code.id;
    raise exception 'This school registration code has expired.';
  end if;

  if v_code.used_count >= v_code.max_uses then
    raise exception 'This school registration code has reached its maximum capacity.';
  end if;

  select * into v_inst from public.institutions where id = v_code.institution_id;
  if not found or v_inst.status <> 'active' then
    raise exception 'Institution is not currently active.';
  end if;

  v_cand_id := nullif(trim(coalesce(p_candidate_id, '')), '');
  if v_cand_id is null then
    select id into v_cand_id from public.candidates where user_id = v_uid limit 1;
  end if;

  if v_code.mode = 'roster_restricted' and v_cand_id is null then
    select c.id into v_cand_id
    from public.candidates c
    where c.institution_id = v_inst.id
      and (
        (v_clean_email <> '' and lower(trim(coalesce(c.exam_result->>'email', ''))) = v_clean_email)
        or (v_clean_user <> '' and lower(trim(c.username)) = v_clean_user)
      )
    limit 1;

    if v_cand_id is null then
      raise exception 'Roster-restricted code: no preloaded candidate record matched your email or username.';
    end if;
  end if;

  if v_cand_id is null then
    if trim(coalesce(p_full_name, '')) = '' or v_clean_user = '' then
      raise exception 'Full name and username are required.';
    end if;
    if exists (select 1 from public.candidates where lower(trim(username)) = v_clean_user) then
      raise exception 'Username is already taken.';
    end if;
    v_cand_id := 'cand-' || replace(uuid_generate_v4()::text, '-', '');
    insert into public.candidates (
      id, user_id, full_name, username, password, exam_type, category,
      candidate_type, institution_id, center, status, exam_result
    ) values (
      v_cand_id, v_uid, trim(p_full_name), v_clean_user, '[AUTH_MANAGED]',
      'JAMB UTME', v_inst.name, 'institutional', v_inst.id, v_inst.name, 'Pending',
      jsonb_build_object('email', v_clean_email, 'resultsReleased', false)
    );
  else
    update public.candidates
    set user_id = coalesce(user_id, v_uid), updated_at = timezone('utc'::text, now())
    where id = v_cand_id and (user_id is null or user_id = v_uid);
  end if;

  if exists (
    select 1 from public.candidate_institution_enrollments
    where candidate_id = v_cand_id and institution_id = v_inst.id and status = 'active'
  ) then
    raise exception 'You are already actively enrolled in this institution.';
  end if;

  insert into public.candidate_institution_enrollments (
    candidate_id, institution_id, class_id, session_id, status, registration_source, activated_at
  ) values (
    v_cand_id, v_inst.id, v_code.class_id, v_code.session_id, 'active',
    case when p_candidate_id is not null then 'existing_linked' else 'school_code' end,
    timezone('utc'::text, now())
  )
  on conflict (candidate_id, institution_id)
  do update set status = 'active', activated_at = timezone('utc'::text, now());

  update public.institution_registration_codes
  set used_count = used_count + 1
  where id = v_code.id;

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand_id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name
  );
end;
$$;

grant execute on function public.consume_school_code_registration(text, text, text, text, text) to authenticated;

-- 5. Backend-Enforced Candidate Workspace Scheduled Exams Query
create or replace function public.get_candidate_workspace_exams(
  p_candidate_id text,
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_institution_id is null then
    -- Independent workspace: only platform_shared exams
    return coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', id,
          'title', title,
          'examType', exam_type,
          'subjectIds', subject_ids,
          'durationMinutes', duration_minutes,
          'startsAt', starts_at,
          'endsAt', ends_at,
          'visibility', visibility,
          'institutionId', institution_id
        )
        order by starts_at desc
      )
      from public.scheduled_exams
      where owner_type = 'platform' and visibility = 'platform_shared'
    ), '[]'::jsonb);
  end if;

  if not public.is_enrolled_candidate(p_candidate_id, p_institution_id) then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', id,
        'title', title,
        'examType', exam_type,
        'subjectIds', subject_ids,
        'durationMinutes', duration_minutes,
        'startsAt', starts_at,
        'endsAt', ends_at,
        'visibility', visibility,
        'institutionId', institution_id
      )
      order by starts_at desc
    )
    from public.scheduled_exams
    where institution_id = p_institution_id
  ), '[]'::jsonb);
end;
$$;

grant execute on function public.get_candidate_workspace_exams(text, uuid) to anon, authenticated;
