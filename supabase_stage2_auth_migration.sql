-- ============================================================================
-- PREPCBT STAGE 2 — LEGACY AUTHENTICATION RETIREMENT MIGRATION (DRAFT)
-- Status: FOR REVIEW ONLY — DO NOT EXECUTE UNTIL ALL LEGACY CANDIDATES HAVE
-- BOUND SUPABASE AUTH IDENTITIES (user_id IS NOT NULL) OR BEEN ARCHIVED.
-- ============================================================================

begin;

-- 1. Preflight check: abort if active legacy candidates still have user_id IS NULL
--    (Remove this guard only when intentionally retiring remaining unbound accounts)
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

-- 2. Revoke and drop legacy plaintext-password RPCs
revoke all on function public.candidate_login(text, text) from public, anon, authenticated;
drop function if exists public.candidate_login(text, text);

revoke all on function public.candidate_register(text, text, text, text, text, text, jsonb) from public, anon, authenticated;
drop function if exists public.candidate_register(text, text, text, text, text, text, jsonb);

-- 3. Retire plaintext password storage safely without deleting candidate records or history
alter table public.candidates
  alter column password drop not null;

update public.candidates
set password = '[AUTH_MANAGED]'
where password is distinct from '[AUTH_MANAGED]';

commit;
