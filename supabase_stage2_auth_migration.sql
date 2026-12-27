-- ============================================================================
-- PREPCBT STAGE 2 — ACCOUNT LINKING & LEGACY AUTHENTICATION RETIREMENT
-- Status: FOR REVIEW ONLY — Part A (claim tokens + link_legacy_candidate_account)
-- can be deployed during transition; Part B (legacy auth retirement) must ONLY
-- run after all active legacy candidates have user_id IS NOT NULL.
-- ============================================================================

-- PART A: ADMIN-ISSUED ONE-TIME CLAIM TOKENS & VERIFIED ACCOUNT LINKING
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

alter table public.legacy_account_claim_tokens enable row level security;
revoke all on table public.legacy_account_claim_tokens from public, anon, authenticated;

create or replace function public.issue_legacy_claim_token(
  p_candidate_id text,
  p_token_hash text,
  p_expires_in_hours integer default 48
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_clean_hash text := lower(trim(coalesce(p_token_hash, '')));
  v_expires_at timestamptz := now() + make_interval(hours => greatest(1, coalesce(p_expires_in_hours, 48)));
  v_token_id uuid;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if v_clean_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Hashed claim token must be a valid SHA-256 hex digest.';
  end if;

  select * into v_cand
  from public.candidates
  where id = trim(coalesce(p_candidate_id, ''));

  if not found then
    raise exception 'Candidate record not found.';
  end if;

  if not (
    public.is_platform_admin()
    or (v_cand.institution_id is not null and public.has_institution_role(v_cand.institution_id, array['owner', 'admin']))
  ) then
    raise exception 'Unauthorised to issue legacy claim token for this candidate.';
  end if;

  if v_cand.user_id is not null then
    raise exception 'Candidate is already bound to a Supabase Auth identity.';
  end if;

  -- Invalidate any prior unused tokens for this candidate so only the latest token is active
  update public.legacy_account_claim_tokens
  set expires_at = least(expires_at, now())
  where candidate_id = v_cand.id
    and used_at is null
    and expires_at > now();

  insert into public.legacy_account_claim_tokens (
    candidate_id, institution_id, token_hash, expires_at, created_by
  ) values (
    v_cand.id, v_cand.institution_id, v_clean_hash, v_expires_at, v_uid
  )
  returning id into v_token_id;

  insert into public.audit_logs (institution_id, candidate_id, actor_user_id, event_type, details)
  values (
    v_cand.institution_id, v_cand.id, v_uid, 'legacy_claim_token_issued',
    jsonb_build_object('tokenId', v_token_id, 'expiresAt', v_expires_at)
  );

  return jsonb_build_object('success', true, 'tokenId', v_token_id, 'expiresAt', v_expires_at);
end;
$$;

revoke all on function public.issue_legacy_claim_token(text, text, integer) from public, anon;
grant execute on function public.issue_legacy_claim_token(text, text, integer) to authenticated;

create or replace function public.link_legacy_candidate_account(
  p_candidate_id text,
  p_claim_token_hash text default null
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
  v_cand public.candidates%rowtype;
  v_tok public.legacy_account_claim_tokens%rowtype;
  v_cand_email text;
  v_dup_count integer := 0;
  v_clean_hash text := lower(trim(coalesce(p_claim_token_hash, '')));
begin
  if v_uid is null then
    raise exception 'Authentication required to link a candidate account.';
  end if;

  select lower(trim(u.email)), u.email_confirmed_at
    into v_auth_email, v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if not found or v_email_confirmed_at is null or coalesce(v_auth_email, '') = '' then
    raise exception 'A verified Supabase Auth email is required before linking.';
  end if;

  if exists (select 1 from public.candidates c where c.user_id = v_uid and c.id <> trim(coalesce(p_candidate_id, ''))) then
    raise exception 'Your Auth account is already linked to another candidate profile.';
  end if;

  select * into v_cand
  from public.candidates
  where id = trim(coalesce(p_candidate_id, ''))
  for update;

  if not found then
    raise exception 'Candidate record not found.';
  end if;

  if v_cand.user_id is not null and v_cand.user_id <> v_uid then
    raise exception 'Candidate record is already bound to a different Auth identity.';
  end if;

  v_cand_email := lower(trim(coalesce(v_cand.exam_result->>'email', '')));

  if v_cand_email <> '' then
    -- Legacy candidate has an email: require exact verified match + no duplicate/ambiguous emails
    select count(*) into v_dup_count
    from public.candidates c
    where lower(trim(coalesce(c.exam_result->>'email', ''))) = v_auth_email
      and c.id <> v_cand.id;

    if v_dup_count > 0 then
      raise exception 'Ambiguous legacy email match detected. Contact administrator for manual reconciliation.';
    end if;

    if v_cand_email <> v_auth_email then
      raise exception 'Verified email does not match the email on this candidate profile.';
    end if;
  else
    -- Blank-email legacy candidate: MUST present a valid, single-use admin-issued claim token
    if v_clean_hash = '' then
      raise exception 'Legacy candidate has no email on file; an administrator-issued claim token is required.';
    end if;

    select * into v_tok
    from public.legacy_account_claim_tokens
    where token_hash = v_clean_hash
      and candidate_id = v_cand.id
    for update;

    if not found or v_tok.used_at is not null or now() > v_tok.expires_at then
      raise exception 'Invalid, expired, or already-used legacy claim token.';
    end if;

    update public.legacy_account_claim_tokens
    set used_at = now()
    where id = v_tok.id;
  end if;

  update public.candidates
  set user_id = v_uid,
      password = '[AUTH_MANAGED]',
      exam_result = coalesce(exam_result, '{}'::jsonb) || jsonb_build_object('email', v_auth_email),
      updated_at = now()
  where id = v_cand.id;

  insert into public.audit_logs (institution_id, candidate_id, actor_user_id, event_type, details)
  values (
    v_cand.institution_id,
    v_cand.id,
    v_uid,
    'legacy_candidate_account_linked',
    jsonb_build_object('email', v_auth_email, 'usedClaimToken', (v_cand_email = ''))
  );

  return jsonb_build_object('success', true, 'candidateId', v_cand.id, 'email', v_auth_email);
end;
$$;

revoke all on function public.link_legacy_candidate_account(text, text) from public, anon;
grant execute on function public.link_legacy_candidate_account(text, text) to authenticated;

-- PART B: LEGACY AUTHENTICATION RETIREMENT (Runs ONLY when 0 unbound candidates remain)
begin;

do $$
declare
  v_unbound_count integer;
begin
  select count(*) into v_unbound_count
  from public.candidates
  where user_id is null;

  if v_unbound_count > 0 then
    raise exception 'STAGE 2 PREFLIGHT: % candidate(s) still have user_id IS NULL. Complete account binding before retiring legacy auth.', v_unbound_count;
  end if;
end $$;

revoke all on function public.candidate_login(text, text) from public, anon, authenticated;
drop function if exists public.candidate_login(text, text);

revoke all on function public.candidate_register(text, text, text, text, text, text, jsonb) from public, anon, authenticated;
drop function if exists public.candidate_register(text, text, text, text, text, text, jsonb);

alter table public.candidates
  alter column password drop not null;

update public.candidates
set password = '[AUTH_MANAGED]'
where password is distinct from '[AUTH_MANAGED]';

commit;
