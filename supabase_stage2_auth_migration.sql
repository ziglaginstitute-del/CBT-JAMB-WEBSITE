-- ============================================================================
-- PREPCBT STAGE 2 — ACCOUNT LINKING & LEGACY AUTHENTICATION RETIREMENT
-- Status: FOR REVIEW ONLY — Part A (link_legacy_candidate_account) can be
-- deployed during transition; Part B (legacy auth retirement) must ONLY run
-- after all active legacy candidates have user_id IS NOT NULL.
-- ============================================================================

-- PART A: SAFE VERIFIED ACCOUNT-UPGRADE RPC (Preserves candidate ID & history)
create or replace function public.link_legacy_candidate_account(
  p_candidate_id text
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
  v_dup_count integer := 0;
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

  -- Reject ambiguous/duplicate email matches across legacy rows
  select count(*) into v_dup_count
  from public.candidates c
  where lower(trim(coalesce(c.exam_result->>'email', ''))) = v_auth_email
    and c.id <> v_cand.id;

  if v_dup_count > 0 then
    raise exception 'Ambiguous legacy email match detected. Contact administrator for manual reconciliation.';
  end if;

  if trim(coalesce(v_cand.exam_result->>'email', '')) <> ''
     and lower(trim(coalesce(v_cand.exam_result->>'email', ''))) <> v_auth_email then
    raise exception 'Verified email does not match the email on this candidate profile.';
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
    jsonb_build_object('email', v_auth_email)
  );

  return jsonb_build_object('success', true, 'candidateId', v_cand.id, 'email', v_auth_email);
end;
$$;

revoke all on function public.link_legacy_candidate_account(text) from public, anon;
grant execute on function public.link_legacy_candidate_account(text) to authenticated;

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
