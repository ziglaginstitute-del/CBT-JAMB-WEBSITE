-- ============================================================================
-- PREPCBT — UNIFIED PASSCODE RECOVERY MIGRATION
-- ============================================================================
-- Reuses public.legacy_account_claim_tokens (extending with purpose & revoked_at)
-- and public.audit_logs so no duplicate token/audit tables are created.
-- Idempotent, transactional, and preserves all candidate IDs, Auth links,
-- enrolments, and examination history.
-- ============================================================================

begin;

create table if not exists public.legacy_account_claim_tokens (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  candidate_id text not null references public.candidates(id) on delete cascade,
  institution_id uuid references public.institutions(id) on delete cascade,
  token_hash text unique not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.legacy_account_claim_tokens
  add column if not exists purpose text not null default 'claim',
  add column if not exists revoked_at timestamptz;

alter table public.legacy_account_claim_tokens enable row level security;
revoke all on table public.legacy_account_claim_tokens from public, anon, authenticated;

-- 1. Issue a single-use passcode recovery token (Platform Admin for independent, School Admin for institution)
create or replace function public.create_passcode_recovery_token(
  p_candidate_id text,
  p_token_hash text,
  p_expires_in_hours integer default 24
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_inst public.institutions%rowtype;
  v_clean_hash text := lower(trim(coalesce(p_token_hash, '')));
  v_expires_at timestamptz := now() + make_interval(hours => greatest(1, least(coalesce(p_expires_in_hours, 24), 168)));
  v_token_id uuid;
  v_has_active_enrolment boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if v_clean_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Hashed recovery token must be a valid SHA-256 hex digest.';
  end if;

  select * into v_cand
  from public.candidates
  where id = trim(coalesce(p_candidate_id, ''))
  for update;

  if not found then
    raise exception 'Candidate record not found.';
  end if;

  if v_cand.candidate_type = 'institutional' then
    if v_cand.institution_id is null then
      raise exception 'Institutional candidate is missing an institution assignment.';
    end if;

    if not (
      public.is_platform_admin()
      or public.is_admin()
      or public.has_institution_role(v_cand.institution_id, array['owner', 'admin', 'staff'])
    ) then
      raise exception 'Unauthorised: you cannot issue a recovery token for another institution.';
    end if;

    select * into v_inst
    from public.institutions
    where id = v_cand.institution_id;

    if not found or v_inst.status <> 'active' then
      raise exception 'Target institution is not active.';
    end if;

    if v_cand.credentials_revoked_at is not null or v_cand.credential_status = 'revoked' then
      raise exception 'Candidate credentials are revoked and cannot be recovered.';
    end if;

    select exists (
      select 1
      from public.candidate_institution_enrollments e
      where e.candidate_id = v_cand.id
        and e.institution_id = v_cand.institution_id
        and e.status = 'active'
    ) into v_has_active_enrolment;

    if not v_has_active_enrolment then
      raise exception 'Candidate does not have an active institutional enrolment.';
    end if;
  else
    if not (public.is_platform_admin() or public.is_admin()) then
      raise exception 'Unauthorised: only platform administrators may issue independent recovery tokens.';
    end if;
  end if;

  -- Revoke any prior unused recovery tokens for this candidate
  update public.legacy_account_claim_tokens
  set revoked_at = now()
  where candidate_id = v_cand.id
    and purpose = 'passcode_recovery'
    and used_at is null
    and revoked_at is null
    and expires_at > now();

  insert into public.legacy_account_claim_tokens (
    candidate_id, institution_id, token_hash, expires_at, created_by, purpose
  ) values (
    v_cand.id, v_cand.institution_id, v_clean_hash, v_expires_at, v_uid, 'passcode_recovery'
  )
  returning id into v_token_id;

  insert into public.audit_logs (institution_id, candidate_id, actor_user_id, actor_role, event_type, details)
  values (
    v_cand.institution_id,
    v_cand.id,
    v_uid,
    'admin',
    'passcode_recovery_token_issued',
    jsonb_build_object('tokenId', v_token_id, 'expiresAt', v_expires_at, 'candidateType', v_cand.candidate_type)
  );

  return jsonb_build_object(
    'success', true,
    'tokenId', v_token_id,
    'candidateId', v_cand.id,
    'expiresAt', v_expires_at
  );
end;
$$;

revoke all on function public.create_passcode_recovery_token(text, text, integer) from public, anon;
grant execute on function public.create_passcode_recovery_token(text, text, integer) to authenticated, service_role;

-- 2. List passcode recovery tokens scoped strictly to the authorised institution or platform admin
create or replace function public.list_passcode_recovery_tokens(
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_rows jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if p_institution_id is null then
    if not (public.is_platform_admin() or public.is_admin()) then
      raise exception 'Unauthorised: platform administrator access required.';
    end if;

    select coalesce(jsonb_agg(row_obj order by created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select
        t.id,
        t.candidate_id as "candidateId",
        c.full_name as "fullName",
        c.username,
        c.candidate_type as "candidateType",
        t.expires_at as "expiresAt",
        t.used_at as "usedAt",
        t.revoked_at as "revokedAt",
        t.created_at as "createdAt",
        case
          when t.used_at is not null then 'used'
          when t.revoked_at is not null then 'revoked'
          when t.expires_at <= now() then 'expired'
          else 'pending'
        end as status
      from public.legacy_account_claim_tokens t
      join public.candidates c on c.id = t.candidate_id
      where t.purpose = 'passcode_recovery'
        and t.institution_id is null
      order by t.created_at desc
      limit 100
    ) row_obj;
  else
    if not (
      public.is_platform_admin()
      or public.is_admin()
      or public.has_institution_role(p_institution_id, array['owner', 'admin', 'staff'])
    ) then
      raise exception 'Unauthorised: you do not manage this institution.';
    end if;

    select coalesce(jsonb_agg(row_obj order by created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select
        t.id,
        t.candidate_id as "candidateId",
        c.full_name as "fullName",
        c.username,
        c.candidate_type as "candidateType",
        t.expires_at as "expiresAt",
        t.used_at as "usedAt",
        t.revoked_at as "revokedAt",
        t.created_at as "createdAt",
        case
          when t.used_at is not null then 'used'
          when t.revoked_at is not null then 'revoked'
          when t.expires_at <= now() then 'expired'
          else 'pending'
        end as status
      from public.legacy_account_claim_tokens t
      join public.candidates c on c.id = t.candidate_id
      where t.purpose = 'passcode_recovery'
        and t.institution_id = p_institution_id
      order by t.created_at desc
      limit 100
    ) row_obj;
  end if;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

revoke all on function public.list_passcode_recovery_tokens(uuid) from public, anon;
grant execute on function public.list_passcode_recovery_tokens(uuid) to authenticated, service_role;

-- 3. Revoke an outstanding passcode recovery token
create or replace function public.revoke_passcode_recovery_token(
  p_token_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_tok public.legacy_account_claim_tokens%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_tok
  from public.legacy_account_claim_tokens
  where id = p_token_id
    and purpose = 'passcode_recovery'
  for update;

  if not found then
    raise exception 'Recovery token not found.';
  end if;

  if v_tok.institution_id is not null then
    if not (
      public.is_platform_admin()
      or public.is_admin()
      or public.has_institution_role(v_tok.institution_id, array['owner', 'admin', 'staff'])
    ) then
      raise exception 'Unauthorised to revoke this recovery token.';
    end if;
  else
    if not (public.is_platform_admin() or public.is_admin()) then
      raise exception 'Unauthorised to revoke independent recovery tokens.';
    end if;
  end if;

  if v_tok.used_at is not null then
    raise exception 'Recovery token has already been used.';
  end if;

  update public.legacy_account_claim_tokens
  set revoked_at = coalesce(revoked_at, now())
  where id = v_tok.id;

  insert into public.audit_logs (institution_id, candidate_id, actor_user_id, actor_role, event_type, details)
  values (
    v_tok.institution_id,
    v_tok.candidate_id,
    v_uid,
    'admin',
    'passcode_recovery_token_revoked',
    jsonb_build_object('tokenId', v_tok.id)
  );

  return jsonb_build_object('success', true, 'tokenId', v_tok.id);
end;
$$;

revoke all on function public.revoke_passcode_recovery_token(uuid) from public, anon;
grant execute on function public.revoke_passcode_recovery_token(uuid) to authenticated, service_role;

-- 4. Verify a passcode recovery token (service_role only, pre-auth Edge Function)
create or replace function public.verify_passcode_recovery_token(
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_hash text := lower(trim(coalesce(p_token_hash, '')));
  v_tok public.legacy_account_claim_tokens%rowtype;
  v_cand public.candidates%rowtype;
  v_inst_name text := null;
  v_inst_status text := null;
  v_has_active_enrolment boolean := false;
begin
  if v_clean_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false, 'reason', 'Invalid recovery token format.');
  end if;

  select * into v_tok
  from public.legacy_account_claim_tokens
  where token_hash = v_clean_hash
    and purpose = 'passcode_recovery';

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'Invalid recovery token.');
  end if;

  if v_tok.used_at is not null then
    return jsonb_build_object('valid', false, 'reason', 'This recovery token has already been used.');
  end if;

  if v_tok.revoked_at is not null then
    return jsonb_build_object('valid', false, 'reason', 'This recovery token has been revoked.');
  end if;

  if v_tok.expires_at <= now() then
    return jsonb_build_object('valid', false, 'reason', 'This recovery token has expired.');
  end if;

  select * into v_cand
  from public.candidates
  where id = v_tok.candidate_id;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'Candidate record not found.');
  end if;

  if v_cand.candidate_type = 'institutional' then
    select i.name, i.status
    into v_inst_name, v_inst_status
    from public.institutions i
    where i.id = v_cand.institution_id;

    if v_inst_status is distinct from 'active' then
      return jsonb_build_object('valid', false, 'reason', 'Institution is not currently active.');
    end if;

    if v_cand.credentials_revoked_at is not null or v_cand.credential_status = 'revoked' then
      return jsonb_build_object('valid', false, 'reason', 'Candidate credentials have been revoked.');
    end if;

    select exists (
      select 1
      from public.candidate_institution_enrollments e
      where e.candidate_id = v_cand.id
        and e.institution_id = v_cand.institution_id
        and e.status = 'active'
    ) into v_has_active_enrolment;

    if not v_has_active_enrolment then
      return jsonb_build_object('valid', false, 'reason', 'Candidate does not have an active institutional enrolment.');
    end if;
  end if;

  return jsonb_build_object(
    'valid', true,
    'candidateId', v_cand.id,
    'userId', v_cand.user_id,
    'fullName', v_cand.full_name,
    'username', v_cand.username,
    'candidateType', v_cand.candidate_type,
    'institutionId', v_cand.institution_id,
    'institutionName', v_inst_name,
    'expiresAt', v_tok.expires_at
  );
end;
$$;

revoke all on function public.verify_passcode_recovery_token(text) from public, anon, authenticated;
grant execute on function public.verify_passcode_recovery_token(text) to service_role;

-- 5. Atomically consume a passcode recovery token after Auth password update/linking (service_role only)
create or replace function public.consume_passcode_recovery_token(
  p_token_hash text,
  p_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_hash text := lower(trim(coalesce(p_token_hash, '')));
  v_tok public.legacy_account_claim_tokens%rowtype;
  v_cand public.candidates%rowtype;
begin
  if v_clean_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid recovery token format.';
  end if;

  select * into v_tok
  from public.legacy_account_claim_tokens
  where token_hash = v_clean_hash
    and purpose = 'passcode_recovery'
  for update;

  if not found then
    raise exception 'Invalid recovery token.';
  end if;

  if v_tok.used_at is not null then
    raise exception 'This recovery token has already been used.';
  end if;

  if v_tok.revoked_at is not null then
    raise exception 'This recovery token has been revoked.';
  end if;

  if v_tok.expires_at <= now() then
    raise exception 'This recovery token has expired.';
  end if;

  select * into v_cand
  from public.candidates
  where id = v_tok.candidate_id
  for update;

  if not found then
    raise exception 'Candidate record not found.';
  end if;

  update public.legacy_account_claim_tokens
  set used_at = now()
  where id = v_tok.id;

  -- Link Auth user_id ONLY if candidate was previously unbound (preserving ID, history, type, institution)
  if p_user_id is not null and v_cand.user_id is null then
    update public.candidates
    set user_id = p_user_id
    where id = v_cand.id;
  end if;

  if v_cand.candidate_type = 'institutional' then
    update public.candidates
    set credential_status = 'active',
        must_change_password = false,
        password = '[AUTH_MANAGED]'
    where id = v_cand.id;
  else
    update public.candidates
    set password = '[AUTH_MANAGED]'
    where id = v_cand.id;
  end if;

  insert into public.audit_logs (institution_id, candidate_id, actor_user_id, actor_role, event_type, details)
  values (
    v_cand.institution_id,
    v_cand.id,
    coalesce(p_user_id, v_cand.user_id),
    'candidate',
    'passcode_recovery_completed',
    jsonb_build_object('tokenId', v_tok.id, 'candidateType', v_cand.candidate_type)
  );

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand.id,
    'username', v_cand.username,
    'candidateType', v_cand.candidate_type,
    'institutionId', v_cand.institution_id
  );
end;
$$;

revoke all on function public.consume_passcode_recovery_token(text, uuid) from public, anon, authenticated;
grant execute on function public.consume_passcode_recovery_token(text, uuid) to service_role;

commit;

-- ============================================================================
-- ROLLBACK GUIDANCE (run manually only if reverting this migration)
-- ============================================================================
-- drop function if exists public.consume_passcode_recovery_token(text, uuid);
-- drop function if exists public.verify_passcode_recovery_token(text);
-- drop function if exists public.revoke_passcode_recovery_token(uuid);
-- drop function if exists public.list_passcode_recovery_tokens(uuid);
-- drop function if exists public.create_passcode_recovery_token(text, text, integer);
-- delete from public.legacy_account_claim_tokens where purpose = 'passcode_recovery';
