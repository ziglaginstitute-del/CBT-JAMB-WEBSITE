-- ============================================================================
-- PREPCBT STAGE 1B — FINAL CORRECTED SECURITY & DATA PRESERVATION MIGRATION
-- Status: FOR REVIEW ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisite: Run supabase_stage1b_preflight.sql and confirm zero duplicate
-- non-null user_id values, zero invalid auth.users references, and no
-- composite FKs on user_id.
-- ============================================================================

begin;

-- ============================================================================
-- 0. SCHEMA PRIVILEGE HARDENING
-- Prevent untrusted roles from creating objects in schema public (search_path safety)
-- ============================================================================
revoke create on schema public from public, anon, authenticated;

-- ============================================================================
-- 1. CATALOG-BASED FOREIGN KEY REPLACEMENT (ON DELETE CASCADE -> SET NULL)
-- Dynamically inspects pg_constraint for single-column FKs on user_id -> auth.users(id).
-- Aborts if any composite FK involves user_id or if duplicate user_id values exist.
-- ============================================================================
do $$
declare
  v_table text;
  v_fk record;
  v_is_nullable text;
begin
  if exists (
    select 1
    from public.candidates
    where user_id is not null
    group by user_id
    having count(*) > 1
  ) then
    raise exception 'PREFLIGHT FAILED: Duplicate non-null user_id values exist in public.candidates.';
  end if;

  foreach v_table in array array['candidates', 'questions', 'scheduled_exams', 'exam_history']
  loop
    select is_nullable into v_is_nullable
    from information_schema.columns
    where table_schema = 'public'
      and table_name = v_table
      and column_name = 'user_id';

    if not found then
      raise exception 'Expected column public.%.user_id does not exist.', v_table;
    end if;

    if v_is_nullable <> 'YES' then
      execute format('alter table public.%I alter column user_id drop not null', v_table);
    end if;

    -- Abort if a composite FK includes user_id so we never drop an unexpected multi-column constraint
    if exists (
      select 1
      from pg_catalog.pg_constraint con
      join pg_catalog.pg_class cls on cls.oid = con.conrelid
      join pg_catalog.pg_namespace ns on ns.oid = cls.relnamespace
      join pg_catalog.pg_attribute att on att.attrelid = cls.oid and att.attnum = any(con.conkey)
      where con.contype = 'f'
        and ns.nspname = 'public'
        and cls.relname = v_table
        and att.attname = 'user_id'
        and array_length(con.conkey, 1) > 1
    ) then
      raise exception 'Composite FK detected on public.%.user_id; manual review required.', v_table;
    end if;

    for v_fk in
      select con.conname
      from pg_catalog.pg_constraint con
      join pg_catalog.pg_class cls on cls.oid = con.conrelid
      join pg_catalog.pg_namespace ns on ns.oid = cls.relnamespace
      join pg_catalog.pg_attribute att on att.attrelid = cls.oid and att.attnum = any(con.conkey)
      join pg_catalog.pg_class ref_cls on ref_cls.oid = con.confrelid
      join pg_catalog.pg_namespace ref_ns on ref_ns.oid = ref_cls.relnamespace
      where con.contype = 'f'
        and ns.nspname = 'public'
        and cls.relname = v_table
        and att.attname = 'user_id'
        and array_length(con.conkey, 1) = 1
        and ref_ns.nspname = 'auth'
        and ref_cls.relname = 'users'
    loop
      execute format('alter table public.%I drop constraint %I', v_table, v_fk.conname);
    end loop;

    execute format(
      'alter table public.%I add constraint %I foreign key (user_id) references auth.users(id) on delete set null',
      v_table,
      v_table || '_user_id_fkey'
    );
  end loop;
end $$;

-- ============================================================================
-- 2. CANONICAL CANDIDATE INDEXES (non-destructive)
-- ============================================================================
create index if not exists idx_candidates_institution_id
  on public.candidates(institution_id);

create unique index if not exists uq_candidates_user_id_not_null
  on public.candidates(user_id)
  where user_id is not null;

-- ============================================================================
-- 3. CORE & ENROLMENT RLS REMEDIATION (all 6 tables)
--    Enables RLS (without FORCE ROW LEVEL SECURITY so postgres-owned
--    SECURITY DEFINER RPCs and service_role remain operational), locks down
--    direct table GRANTs, drops EVERY existing policy on all 6 tables, and
--    creates separated least-privilege SELECT / INSERT / UPDATE / DELETE policies.
-- ============================================================================
alter table public.candidates enable row level security;
alter table public.questions enable row level security;
alter table public.scheduled_exams enable row level security;
alter table public.exam_history enable row level security;
alter table public.candidate_independent_profiles enable row level security;
alter table public.candidate_institution_enrollments enable row level security;

-- Lock down direct table GRANTs: revoke anon/public direct access on private tables
revoke all on table public.candidates from public, anon;
revoke all on table public.questions from public, anon;
revoke all on table public.scheduled_exams from public, anon;
revoke all on table public.exam_history from public, anon;
revoke all on table public.candidate_independent_profiles from public, anon;
revoke all on table public.candidate_institution_enrollments from public, anon;

grant select, insert, delete on table public.candidates to authenticated;
revoke update on table public.candidates from authenticated;
grant update (
  full_name, exam_type, category, username, registered_subjects,
  center, seat_number, scheduled_exam_id, status, exam_result,
  extra_time_minutes, attendance_status, updated_at
) on table public.candidates to authenticated;

-- Protect audit_logs from modification or deletion by untrusted roles
revoke update, delete on table public.audit_logs from public, anon, authenticated;
grant select, insert, update, delete on table public.questions to authenticated;
grant select, insert, update, delete on table public.scheduled_exams to authenticated;
grant select, insert, update, delete on table public.exam_history to authenticated;
grant select, insert, update, delete on table public.candidate_independent_profiles to authenticated;
grant select, insert, update, delete on table public.candidate_institution_enrollments to authenticated;

-- Drop EVERY existing policy on all 6 tables so no unknown permissive policy survives
do $$
declare
  v_pol record;
begin
  for v_pol in
    select tablename, policyname
    from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename in (
        'candidates', 'questions', 'scheduled_exams', 'exam_history',
        'candidate_independent_profiles', 'candidate_institution_enrollments'
      )
  loop
    execute format('drop policy if exists %I on public.%I', v_pol.policyname, v_pol.tablename);
  end loop;
end $$;

-- 3.1 public.candidates
drop policy if exists "Allow public access to candidates" on public.candidates;
drop policy if exists "Authenticated users can select their candidates" on public.candidates;
drop policy if exists "Authenticated users can insert their candidates" on public.candidates;
drop policy if exists "Authenticated users can update their candidates" on public.candidates;
drop policy if exists "Authenticated users can delete their candidates" on public.candidates;
drop policy if exists "Admins full access to candidates" on public.candidates;
drop policy if exists "Candidates tenant isolation" on public.candidates;
drop policy if exists "Candidates select scoped" on public.candidates;
drop policy if exists "Candidates insert scoped" on public.candidates;
drop policy if exists "Candidates update scoped" on public.candidates;
drop policy if exists "Candidates delete scoped" on public.candidates;

create policy "Candidates select scoped"
  on public.candidates for select
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
    or user_id = auth.uid()
  );

create policy "Candidates insert scoped"
  on public.candidates for insert
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

create policy "Candidates update scoped"
  on public.candidates for update
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

create policy "Candidates delete scoped"
  on public.candidates for delete
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

-- Protect sensitive candidate identity & auth fields using SECURITY INVOKER
-- so current_user/auth.uid()/auth.role() reflect the actual caller.
-- Inside SECURITY DEFINER RPCs owned by postgres, current_user is genuinely 'postgres'.
create or replace function public.guard_candidate_identity_fields()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_is_trusted_server boolean := (
    current_user in ('postgres', 'supabase_admin', 'service_role')
    or auth.role() = 'service_role'
  );
  v_is_platform boolean := public.is_platform_admin();
begin
  if v_is_trusted_server or v_is_platform then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Institution administrator adding a roster candidate (cannot bind another user's auth.uid())
    -- Independent candidate self-registration must go through register_independent_candidate().
    if new.institution_id is not null and public.has_institution_role(new.institution_id, array['owner','admin']) then
      new.user_id := null;
      new.candidate_type := 'institutional';
      return new;
    end if;

    raise exception 'Unauthorised candidate identity creation. Use the approved registration RPC.';
  end if;

  if tg_op = 'UPDATE' then
    new.id := old.id;
    new.user_id := old.user_id;
    new.password := old.password;
    new.candidate_type := old.candidate_type;
    new.institution_id := old.institution_id;
    return new;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_candidate_identity_fields on public.candidates;
create trigger trg_guard_candidate_identity_fields
  before insert or update on public.candidates
  for each row
  execute function public.guard_candidate_identity_fields();

-- 3.2 public.questions (candidates never read raw questions directly; correct_option/explanation stay hidden)
drop policy if exists "Allow public access to questions" on public.questions;
drop policy if exists "Authenticated users can select their questions" on public.questions;
drop policy if exists "Authenticated users can insert their questions" on public.questions;
drop policy if exists "Authenticated users can update their questions" on public.questions;
drop policy if exists "Authenticated users can delete their questions" on public.questions;
drop policy if exists "Admins full access to questions" on public.questions;
drop policy if exists "Questions tenant write isolation" on public.questions;
drop policy if exists "Questions select scoped" on public.questions;
drop policy if exists "Questions insert scoped" on public.questions;
drop policy if exists "Questions update scoped" on public.questions;
drop policy if exists "Questions delete scoped" on public.questions;

create policy "Questions select scoped"
  on public.questions for select
  using (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  );

create policy "Questions insert scoped"
  on public.questions for insert
  with check (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  );

create policy "Questions update scoped"
  on public.questions for update
  using (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  );

create policy "Questions delete scoped"
  on public.questions for delete
  using (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner','admin']))
  );

-- 3.3 public.scheduled_exams (candidates never read raw scheduled_exams directly; access_code PINs & submissions stay hidden)
drop policy if exists "Allow public access to scheduled_exams" on public.scheduled_exams;
drop policy if exists "Authenticated users can select their scheduled exams" on public.scheduled_exams;
drop policy if exists "Authenticated users can insert their scheduled exams" on public.scheduled_exams;
drop policy if exists "Authenticated users can update their scheduled exams" on public.scheduled_exams;
drop policy if exists "Authenticated users can delete their scheduled exams" on public.scheduled_exams;
drop policy if exists "Admins full access to scheduled_exams" on public.scheduled_exams;
drop policy if exists "Scheduled exams tenant isolation" on public.scheduled_exams;
drop policy if exists "Scheduled exams select scoped" on public.scheduled_exams;
drop policy if exists "Scheduled exams insert scoped" on public.scheduled_exams;
drop policy if exists "Scheduled exams update scoped" on public.scheduled_exams;
drop policy if exists "Scheduled exams delete scoped" on public.scheduled_exams;

create policy "Scheduled exams select scoped"
  on public.scheduled_exams for select
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  );

create policy "Scheduled exams insert scoped"
  on public.scheduled_exams for insert
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  );

create policy "Scheduled exams update scoped"
  on public.scheduled_exams for update
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  );

create policy "Scheduled exams delete scoped"
  on public.scheduled_exams for delete
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

-- 3.4 public.exam_history (candidates can read own history; writes go through admins or submit_candidate_attempt RPC)
drop policy if exists "Allow public access to exam_history" on public.exam_history;
drop policy if exists "Authenticated users can select their exam history" on public.exam_history;
drop policy if exists "Authenticated users can insert their exam history" on public.exam_history;
drop policy if exists "Authenticated users can update their exam history" on public.exam_history;
drop policy if exists "Authenticated users can delete their exam history" on public.exam_history;
drop policy if exists "Admins full access to exam_history" on public.exam_history;
drop policy if exists "Exam history tenant isolation" on public.exam_history;
drop policy if exists "Exam history select scoped" on public.exam_history;
drop policy if exists "Exam history insert scoped" on public.exam_history;
drop policy if exists "Exam history update scoped" on public.exam_history;
drop policy if exists "Exam history delete scoped" on public.exam_history;

create policy "Exam history select scoped"
  on public.exam_history for select
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
    or user_id = auth.uid()
    or exists (
      select 1 from public.candidates c
      where c.id = exam_history.candidate_id
        and c.user_id = auth.uid()
    )
  );

create policy "Exam history insert scoped"
  on public.exam_history for insert
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

create policy "Exam history update scoped"
  on public.exam_history for update
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

create policy "Exam history delete scoped"
  on public.exam_history for delete
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin']))
  );

-- 3.5 candidate_independent_profiles
drop policy if exists "Candidates manage own independent profile" on public.candidate_independent_profiles;
drop policy if exists "Independent profile select" on public.candidate_independent_profiles;
drop policy if exists "Independent profile insert" on public.candidate_independent_profiles;
drop policy if exists "Independent profile update" on public.candidate_independent_profiles;
drop policy if exists "Independent profile delete" on public.candidate_independent_profiles;

create policy "Independent profile select"
  on public.candidate_independent_profiles for select
  using (
    public.is_platform_admin()
    or exists (
      select 1 from public.candidates c
      where c.id = candidate_independent_profiles.candidate_id
        and c.user_id = auth.uid()
    )
  );

create policy "Independent profile insert"
  on public.candidate_independent_profiles for insert
  with check (
    public.is_platform_admin()
    or (
      email_verified = false
      and exists (
        select 1 from public.candidates c
        where c.id = candidate_independent_profiles.candidate_id
          and c.user_id = auth.uid()
      )
    )
  );

create policy "Independent profile update"
  on public.candidate_independent_profiles for update
  using (
    public.is_platform_admin()
    or exists (
      select 1 from public.candidates c
      where c.id = candidate_independent_profiles.candidate_id
        and c.user_id = auth.uid()
    )
  )
  with check (
    public.is_platform_admin()
    or exists (
      select 1 from public.candidates c
      where c.id = candidate_independent_profiles.candidate_id
        and c.user_id = auth.uid()
    )
  );

create policy "Independent profile delete"
  on public.candidate_independent_profiles for delete
  using (public.is_platform_admin());

-- Guard privileged fields (email_verified) via trigger so candidates cannot
-- escalate email_verified on INSERT or UPDATE while platform_admins retain full control.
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

-- 3b. candidate_institution_enrollments (separate SELECT / INSERT / UPDATE / DELETE)
drop policy if exists "Enrollments tenant isolation" on public.candidate_institution_enrollments;
drop policy if exists "Candidates read own enrollments" on public.candidate_institution_enrollments;
drop policy if exists "Enrollments select scoped" on public.candidate_institution_enrollments;
drop policy if exists "Enrollments insert scoped" on public.candidate_institution_enrollments;
drop policy if exists "Enrollments update scoped" on public.candidate_institution_enrollments;
drop policy if exists "Enrollments delete scoped" on public.candidate_institution_enrollments;

create policy "Enrollments select scoped"
  on public.candidate_institution_enrollments for select
  using (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner','admin','exam_officer'])
    or exists (
      select 1 from public.candidates c
      where c.id = candidate_institution_enrollments.candidate_id
        and c.user_id = auth.uid()
    )
  );

create policy "Enrollments insert scoped"
  on public.candidate_institution_enrollments for insert
  with check (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner','admin'])
  );

create policy "Enrollments update scoped"
  on public.candidate_institution_enrollments for update
  using (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner','admin'])
  )
  with check (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner','admin'])
  );

create policy "Enrollments delete scoped"
  on public.candidate_institution_enrollments for delete
  using (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner','admin'])
  );

-- ============================================================================
-- 4. HARDEN is_enrolled_candidate (pg_catalog-first search_path, authenticated only)
-- ============================================================================
create or replace function public.is_enrolled_candidate(
  p_cand_id text,
  p_inst_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.candidate_institution_enrollments e
      join public.institutions i on i.id = e.institution_id
      join public.candidates c on c.id = e.candidate_id
      where e.candidate_id = p_cand_id
        and e.institution_id = p_inst_id
        and e.status = 'active'
        and i.status = 'active'
        and (
          c.user_id = auth.uid()
          or public.is_platform_admin()
          or public.has_institution_role(p_inst_id, array['owner','admin','exam_officer'])
        )
    );
$$;

revoke all on function public.is_enrolled_candidate(text, uuid) from public;
revoke all on function public.is_enrolled_candidate(text, uuid) from anon;
grant execute on function public.is_enrolled_candidate(text, uuid) to authenticated;

-- ============================================================================
-- 5. PUBLIC SCHEDULED EXAMS (intentionally public: platform_shared active only)
-- ============================================================================
create or replace function public.get_public_scheduled_exams()
returns jsonb
language sql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', id,
      'title', title,
      'examType', exam_type,
      'subjectIds', subject_ids,
      'durationMinutes', duration_minutes,
      'startsAt', starts_at,
      'endsAt', ends_at,
      'visibility', visibility
    )
    order by starts_at desc
  ), '[]'::jsonb)
  from public.scheduled_exams
  where owner_type = 'platform'
    and visibility = 'platform_shared'
    and status = 'active';
$$;

revoke all on function public.get_public_scheduled_exams() from public;
grant execute on function public.get_public_scheduled_exams() to anon, authenticated;

-- ============================================================================
-- 6. HARDEN get_candidate_workspace_exams (authenticated-only, auth.uid() bound)
-- ============================================================================
create or replace function public.get_candidate_workspace_exams(
  p_candidate_id text,
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if p_institution_id is null then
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
          'ownerType', owner_type,
          'institutionId', null
        )
        order by starts_at desc
      )
      from public.scheduled_exams
      where owner_type = 'platform'
        and visibility = 'platform_shared'
        and status = 'active'
    ), '[]'::jsonb);
  end if;

  if not exists (
    select 1
    from public.candidates c
    join public.candidate_institution_enrollments e on e.candidate_id = c.id
    join public.institutions i on i.id = e.institution_id
    where c.id = p_candidate_id
      and c.user_id = v_uid
      and e.institution_id = p_institution_id
      and e.status = 'active'
      and i.status = 'active'
  ) then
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
        'ownerType', owner_type,
        'institutionId', institution_id
      )
      order by starts_at desc
    )
    from public.scheduled_exams
    where status = 'active'
      and (
        (owner_type = 'institution' and institution_id = p_institution_id and visibility = 'institution_private')
        or (owner_type = 'platform' and visibility = 'platform_shared')
      )
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.get_candidate_workspace_exams(text, uuid) from public;
revoke all on function public.get_candidate_workspace_exams(text, uuid) from anon;
grant execute on function public.get_candidate_workspace_exams(text, uuid) to authenticated;

-- ============================================================================
-- 7. HARDEN accept_candidate_invitation
--    - Transaction-safe expiry persistence (returns {success:false} so UPDATE commits)
--    - Verified email enforcement via auth.users.email_confirmed_at
--    - Never trusts frontend p_candidate_id to claim an unbound profile
-- ============================================================================
create or replace function public.accept_candidate_invitation(
  p_token_hash text,
  p_candidate_id text default null,
  p_full_name text default null,
  p_username text default null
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
  v_inv public.candidate_invitations%rowtype;
  v_inst public.institutions%rowtype;
  v_cand public.candidates%rowtype;
  v_inv_cand_id text;
  v_sup_cand_id text;
  v_owned_cand_id text;
  v_cand_id text;
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_rows_updated integer := 0;
  v_existing_enr_status text;
begin
  if v_uid is null then
    raise exception 'Authentication required to accept an invitation.';
  end if;

  select lower(trim(u.email)), u.email_confirmed_at
    into v_auth_email, v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if not found then
    raise exception 'Authenticated user record not found.';
  end if;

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

  -- Transaction-safe expiry: persist status='expired' and return structured failure without rollback
  if now() > v_inv.expires_at then
    update public.candidate_invitations set status = 'expired' where id = v_inv.id;
    return jsonb_build_object(
      'success', false,
      'error', 'expired',
      'message', 'This invitation has expired.'
    );
  end if;

  -- Require verified, matching email whenever invitation specifies an email
  if trim(coalesce(v_inv.email, '')) <> '' then
    if v_email_confirmed_at is null or coalesce(v_auth_email, '') = '' then
      raise exception 'A verified email address is required to accept this invitation.';
    end if;
    if lower(trim(v_inv.email)) <> v_auth_email then
      raise exception 'This invitation was issued for a different email address.';
    end if;
  end if;

  select * into v_inst from public.institutions where id = v_inv.institution_id;
  if not found or v_inst.status <> 'active' then
    raise exception 'Institution is not currently active.';
  end if;

  v_inv_cand_id := nullif(trim(coalesce(v_inv.candidate_id, '')), '');
  v_sup_cand_id := nullif(trim(coalesce(p_candidate_id, '')), '');

  -- Look up candidate already owned by auth.uid()
  select c.id into v_owned_cand_id
  from public.candidates c
  where c.user_id = v_uid
  limit 1;

  if v_inv_cand_id is not null then
    -- Invitation explicitly targets a specific candidate record
    if v_sup_cand_id is not null and v_sup_cand_id <> v_inv_cand_id then
      raise exception 'Supplied candidate ID does not match the invitation target.';
    end if;
    v_cand_id := v_inv_cand_id;
  elsif v_sup_cand_id is not null then
    -- Frontend-supplied candidate_id is ONLY accepted if already owned by auth.uid()
    if v_owned_cand_id is null or v_sup_cand_id <> v_owned_cand_id then
      raise exception 'Supplied candidate ID does not belong to the authenticated user.';
    end if;
    v_cand_id := v_owned_cand_id;
  else
    v_cand_id := v_owned_cand_id;
  end if;

  if v_cand_id is not null then
    select * into v_cand
    from public.candidates
    where id = v_cand_id
    for update;

    if not found then
      raise exception 'Target candidate profile does not exist.';
    end if;

    if v_cand.user_id is not null and v_cand.user_id <> v_uid then
      raise exception 'Candidate profile is already bound to another account.';
    end if;

    if v_cand.institution_id is not null and v_cand.institution_id <> v_inst.id then
      raise exception 'Target candidate belongs to a different institution.';
    end if;

    if v_owned_cand_id is not null and v_owned_cand_id <> v_cand_id then
      raise exception 'Your account is already linked to a different candidate profile.';
    end if;

    if v_cand.user_id is null then
      if v_email_confirmed_at is null or coalesce(v_auth_email, '') = '' then
        raise exception 'A verified email is required to claim an existing candidate profile.';
      end if;
      if trim(coalesce(v_cand.exam_result->>'email', '')) <> ''
         and lower(trim(coalesce(v_cand.exam_result->>'email', ''))) <> v_auth_email then
        raise exception 'Verified email does not match the target candidate profile.';
      end if;
      if trim(coalesce(v_inv.email, '')) = ''
         and trim(coalesce(v_cand.exam_result->>'email', '')) = '' then
        raise exception 'Candidate profile has no verified email on file for linking.';
      end if;
    end if;

    update public.candidates
    set user_id = v_uid,
        updated_at = timezone('utc'::text, now())
    where id = v_cand_id
      and (user_id is null or user_id = v_uid);

    get diagnostics v_rows_updated = row_count;
    if v_rows_updated <> 1 then
      raise exception 'Failed to bind candidate profile to authenticated user.';
    end if;
  else
    if trim(coalesce(p_full_name, '')) = '' or v_clean_user = '' then
      raise exception 'Full name and username are required for new candidate accounts.';
    end if;
    if exists (select 1 from public.candidates where lower(trim(username)) = v_clean_user) then
      raise exception 'Username is already taken.';
    end if;

    v_cand_id := 'cand-' || replace(pg_catalog.gen_random_uuid()::text, '-', '');
    insert into public.candidates (
      id, user_id, full_name, username, password, exam_type, category,
      candidate_type, institution_id, center, status, exam_result
    ) values (
      v_cand_id, v_uid, trim(p_full_name), v_clean_user, '[AUTH_MANAGED]',
      'JAMB UTME', v_inst.name, 'institutional', v_inst.id, v_inst.name, 'Pending',
      jsonb_build_object('email', coalesce(nullif(trim(v_inv.email), ''), v_auth_email, ''), 'resultsReleased', false)
    );
  end if;

  -- Enforce explicit enrolment lifecycle transitions (never reactivate suspended/withdrawn/completed)
  select e.status into v_existing_enr_status
  from public.candidate_institution_enrollments e
  where e.candidate_id = v_cand_id
    and e.institution_id = v_inst.id
  for update;

  if found then
    if v_existing_enr_status in ('suspended', 'withdrawn', 'completed') then
      raise exception 'Enrolment is currently % and cannot be reactivated via invitation. Contact your institution administrator.', v_existing_enr_status;
    end if;
    update public.candidate_institution_enrollments
    set status = 'active',
        activated_at = coalesce(activated_at, now())
    where candidate_id = v_cand_id
      and institution_id = v_inst.id;
  else
    insert into public.candidate_institution_enrollments (
      candidate_id, institution_id, status, registration_source, activated_at
    ) values (
      v_cand_id, v_inst.id, 'active',
      case when v_owned_cand_id is not null then 'existing_linked' else 'invitation' end,
      now()
    );
  end if;

  update public.candidate_invitations
  set status = 'accepted',
      used_at = now(),
      candidate_id = v_cand_id
  where id = v_inv.id;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, event_type, details
  ) values (
    v_inst.id, v_cand_id, v_uid, 'candidate_invitation_accepted',
    jsonb_build_object(
      'invitationId', v_inv.id,
      'email', v_auth_email,
      'linkedExisting', (v_owned_cand_id is not null or v_inv_cand_id is not null)
    )
  );

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand_id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name
  );
end;
$$;

revoke all on function public.accept_candidate_invitation(text, text, text, text) from public;
revoke all on function public.accept_candidate_invitation(text, text, text, text) from anon;
grant execute on function public.accept_candidate_invitation(text, text, text, text) to authenticated;

-- ============================================================================
-- 8. HARDEN consume_school_code_registration
--    - Transaction-safe expiry persistence (returns {success:false} so UPDATE commits)
--    - Never allows claiming arbitrary unbound candidate_id
--    - Roster-restricted claiming requires verified auth.users email match
-- ============================================================================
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
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_auth_email text;
  v_email_confirmed_at timestamptz;
  v_code public.institution_registration_codes%rowtype;
  v_inst public.institutions%rowtype;
  v_cand public.candidates%rowtype;
  v_owned_cand_id text;
  v_sup_cand_id text;
  v_cand_id text;
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_clean_email text := lower(trim(coalesce(p_email, '')));
  v_rows_updated integer := 0;
  v_existing_enr_status text;
begin
  if v_uid is null then
    raise exception 'Authentication required before joining a school.';
  end if;

  select lower(trim(u.email)), u.email_confirmed_at
    into v_auth_email, v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if not found then
    raise exception 'Authenticated user record not found.';
  end if;

  select * into v_code
  from public.institution_registration_codes
  where upper(trim(code)) = upper(trim(coalesce(p_code, '')))
  for update;

  if not found or v_code.status <> 'active' then
    raise exception 'Invalid or revoked school registration code.';
  end if;

  -- Transaction-safe expiry: persist status='expired' and return structured failure without rollback
  if v_code.expires_at is not null and now() > v_code.expires_at then
    update public.institution_registration_codes set status = 'expired' where id = v_code.id;
    return jsonb_build_object(
      'success', false,
      'error', 'expired',
      'message', 'This school registration code has expired.'
    );
  end if;

  if v_code.used_count >= v_code.max_uses then
    raise exception 'This school registration code has reached its maximum capacity.';
  end if;

  select * into v_inst from public.institutions where id = v_code.institution_id;
  if not found or v_inst.status <> 'active' then
    raise exception 'Institution is not currently active.';
  end if;

  -- Only trust existing candidate_id if already bound to auth.uid()
  select c.id into v_owned_cand_id
  from public.candidates c
  where c.user_id = v_uid
  limit 1;

  v_sup_cand_id := nullif(trim(coalesce(p_candidate_id, '')), '');
  if v_sup_cand_id is not null and (v_owned_cand_id is null or v_sup_cand_id <> v_owned_cand_id) then
    raise exception 'Supplied candidate ID does not belong to the authenticated user.';
  end if;

  v_cand_id := v_owned_cand_id;

  -- Roster-restricted mode: if user has no candidate yet, match ONLY via verified email on preloaded roster
  if v_code.mode = 'roster_restricted' and v_cand_id is null then
    if v_email_confirmed_at is null or coalesce(v_auth_email, '') = '' then
      raise exception 'Roster-restricted registration requires a verified email address.';
    end if;

    select c.id into v_cand_id
    from public.candidates c
    where c.institution_id = v_inst.id
      and lower(trim(coalesce(c.exam_result->>'email', ''))) = v_auth_email
    limit 1;

    if v_cand_id is null then
      raise exception 'Roster-restricted code: no preloaded candidate record matched your verified email.';
    end if;
  end if;

  if v_cand_id is not null then
    select * into v_cand from public.candidates where id = v_cand_id for update;
    if not found then
      raise exception 'Target candidate profile does not exist.';
    end if;
    if v_cand.user_id is not null and v_cand.user_id <> v_uid then
      raise exception 'Candidate profile is already bound to another account.';
    end if;
    if v_code.mode = 'roster_restricted' and v_cand.institution_id is not null and v_cand.institution_id <> v_inst.id then
      raise exception 'Target candidate belongs to a different institution.';
    end if;

    update public.candidates
    set user_id = v_uid, updated_at = timezone('utc'::text, now())
    where id = v_cand_id and (user_id is null or user_id = v_uid);

    get diagnostics v_rows_updated = row_count;
    if v_rows_updated <> 1 then
      raise exception 'Failed to bind candidate profile to authenticated user.';
    end if;
  else
    if trim(coalesce(p_full_name, '')) = '' or v_clean_user = '' then
      raise exception 'Full name and username are required.';
    end if;
    if exists (select 1 from public.candidates where lower(trim(username)) = v_clean_user) then
      raise exception 'Username is already taken.';
    end if;

    v_cand_id := 'cand-' || replace(pg_catalog.gen_random_uuid()::text, '-', '');
    insert into public.candidates (
      id, user_id, full_name, username, password, exam_type, category,
      candidate_type, institution_id, center, status, exam_result
    ) values (
      v_cand_id, v_uid, trim(p_full_name), v_clean_user, '[AUTH_MANAGED]',
      'JAMB UTME', v_inst.name, 'institutional', v_inst.id, v_inst.name, 'Pending',
      jsonb_build_object('email', coalesce(nullif(v_auth_email, ''), v_clean_email, ''), 'resultsReleased', false)
    );
  end if;

  -- Enforce explicit enrolment lifecycle transitions (never reactivate suspended/withdrawn/completed)
  select e.status into v_existing_enr_status
  from public.candidate_institution_enrollments e
  where e.candidate_id = v_cand_id
    and e.institution_id = v_inst.id
  for update;

  if found then
    if v_existing_enr_status = 'active' then
      raise exception 'You are already actively enrolled in this institution.';
    end if;
    if v_existing_enr_status in ('suspended', 'withdrawn', 'completed') then
      raise exception 'Enrolment is currently % and cannot be reactivated via school code. Contact your institution administrator.', v_existing_enr_status;
    end if;
    update public.candidate_institution_enrollments
    set status = 'active',
        class_id = coalesce(v_code.class_id, class_id),
        session_id = coalesce(v_code.session_id, session_id),
        activated_at = coalesce(activated_at, now())
    where candidate_id = v_cand_id
      and institution_id = v_inst.id;
  else
    insert into public.candidate_institution_enrollments (
      candidate_id, institution_id, class_id, session_id, status, registration_source, activated_at
    ) values (
      v_cand_id, v_inst.id, v_code.class_id, v_code.session_id, 'active',
      case when v_owned_cand_id is not null then 'existing_linked' else 'school_code' end,
      now()
    );
  end if;

  update public.institution_registration_codes
  set used_count = used_count + 1
  where id = v_code.id;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, event_type, details
  ) values (
    v_inst.id, v_cand_id, v_uid, 'school_code_enrolment_activated',
    jsonb_build_object(
      'codeId', v_code.id,
      'mode', v_code.mode,
      'linkedExisting', (v_owned_cand_id is not null)
    )
  );

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand_id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name
  );
end;
$$;

revoke all on function public.consume_school_code_registration(text, text, text, text, text) from public;
revoke all on function public.consume_school_code_registration(text, text, text, text, text) from anon;
grant execute on function public.consume_school_code_registration(text, text, text, text, text) to authenticated;

-- ============================================================================
-- 9. HARDEN EXISTING ADMIN INVITATION RPCS (search_path + explicit grants)
-- ============================================================================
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
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_email text := lower(trim(coalesce(p_email, '')));
  v_clean_hash text := trim(coalesce(p_token_hash, ''));
  v_enrolment_id uuid;
  v_inv_id uuid;
  v_expires_at timestamptz := now() + make_interval(days => greatest(1, coalesce(p_expires_in_days, 7)));
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not (public.is_platform_admin() or public.has_institution_role(p_institution_id, array['owner', 'admin'])) then
    raise exception 'Unauthorised: only institution administrators may create invitations.';
  end if;

  if v_clean_email = '' or v_clean_hash = '' then
    raise exception 'Email and hashed token are required.';
  end if;

  if p_candidate_id is not null and trim(p_candidate_id) <> '' then
    if not exists (
      select 1 from public.candidates c
      where c.id = trim(p_candidate_id)
        and (c.institution_id = p_institution_id or c.institution_id is null)
    ) then
      raise exception 'Target candidate does not belong to this institution.';
    end if;

    insert into public.candidate_institution_enrollments (
      candidate_id, institution_id, status, registration_source
    ) values (
      trim(p_candidate_id), p_institution_id, 'invited', 'invitation'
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

revoke all on function public.create_candidate_invitation(uuid, text, text, text, integer) from public;
revoke all on function public.create_candidate_invitation(uuid, text, text, text, integer) from anon;
grant execute on function public.create_candidate_invitation(uuid, text, text, text, integer) to authenticated;

create or replace function public.revoke_candidate_invitation(
  p_invitation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_inst_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select institution_id into v_inst_id
  from public.candidate_invitations
  where id = p_invitation_id
  for update;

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

revoke all on function public.revoke_candidate_invitation(uuid) from public;
revoke all on function public.revoke_candidate_invitation(uuid) from anon;
grant execute on function public.revoke_candidate_invitation(uuid) to authenticated;

-- ============================================================================
-- 10. NEW SERVER-SIDE RPC: revoke_school_registration_code
-- ============================================================================
create or replace function public.revoke_school_registration_code(p_code_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_inst_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select institution_id into v_inst_id
  from public.institution_registration_codes
  where id = p_code_id
  for update;

  if not found then return false; end if;

  if not (public.is_platform_admin() or public.has_institution_role(v_inst_id, array['owner', 'admin'])) then
    raise exception 'Unauthorised to revoke this registration code.';
  end if;

  update public.institution_registration_codes
  set status = 'revoked'
  where id = p_code_id and status = 'active';

  return true;
end;
$$;

revoke all on function public.revoke_school_registration_code(uuid) from public;
revoke all on function public.revoke_school_registration_code(uuid) from anon;
grant execute on function public.revoke_school_registration_code(uuid) to authenticated;

-- ============================================================================
-- 11. NEW SERVER-SIDE RPC: update_candidate_enrollment_status
-- ============================================================================
create or replace function public.update_candidate_enrollment_status(
  p_enrollment_id uuid,
  p_next_status text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_inst_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if p_next_status not in ('pending', 'invited', 'active', 'suspended', 'completed', 'withdrawn') then
    raise exception 'Invalid enrolment status: %', p_next_status;
  end if;

  select institution_id into v_inst_id
  from public.candidate_institution_enrollments
  where id = p_enrollment_id
  for update;

  if not found then return false; end if;

  if not (public.is_platform_admin() or public.has_institution_role(v_inst_id, array['owner', 'admin'])) then
    raise exception 'Unauthorised to modify this enrolment.';
  end if;

  update public.candidate_institution_enrollments
  set
    status = p_next_status,
    activated_at = case when p_next_status = 'active' and activated_at is null then now() else activated_at end,
    ended_at = case when p_next_status in ('completed', 'withdrawn') then now() else null end
  where id = p_enrollment_id;

  return true;
end;
$$;

revoke all on function public.update_candidate_enrollment_status(uuid, text) from public;
revoke all on function public.update_candidate_enrollment_status(uuid, text) from anon;
grant execute on function public.update_candidate_enrollment_status(uuid, text) to authenticated;

-- ============================================================================
-- 12. HARDEN ROLE HELPER FUNCTIONS (pg_catalog-first search_path)
-- ============================================================================
create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.platform_admins pa where pa.user_id = auth.uid()
    );
$$;

revoke all on function public.is_platform_admin() from public;
grant execute on function public.is_platform_admin() to anon, authenticated;

create or replace function public.has_institution_role(
  p_inst_id uuid,
  p_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.institution_memberships m
      join public.institutions i on i.id = m.institution_id
      where m.institution_id = p_inst_id
        and m.user_id = auth.uid()
        and m.status = 'active'
        and i.status = 'active'
        and m.role = any(p_roles)
    );
$$;

revoke all on function public.has_institution_role(uuid, text[]) from public;
grant execute on function public.has_institution_role(uuid, text[]) to anon, authenticated;

-- ============================================================================
-- 13. REMEDIATE get_practice_questions & HARDEN get_hybrid_practice_questions
--     Enforces ownership/visibility, excludes mock_only & inactive items,
--     and never exposes correct_option or explanation.
-- ============================================================================
create or replace function public.get_practice_questions(
  p_subject text default null
)
returns jsonb
language sql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'subject', q.subject,
      'topic', q.topic,
      'subtopic', q.subtopic,
      'difficulty', q.difficulty,
      'question', q.question_text,
      'passage', q.passage,
      'options', q.options,
      'hint', q.hint,
      'year', q.year,
      'visibility', q.visibility
    )
  ), '[]'::jsonb)
  from public.questions q
  where q.status = 'active'
    and q.mock_only = false
    and (p_subject is null or q.subject = p_subject)
    and (
      (q.owner_type = 'platform' and q.visibility = 'platform_shared')
      or (
        auth.uid() is not null
        and q.owner_type = 'institution'
        and q.visibility = 'institution_private'
        and (
          public.is_platform_admin()
          or public.has_institution_role(q.institution_id, array['owner','admin','exam_officer'])
          or exists (
            select 1
            from public.candidates c
            join public.candidate_institution_enrollments e on e.candidate_id = c.id
            join public.institutions i on i.id = e.institution_id
            where c.user_id = auth.uid()
              and e.institution_id = q.institution_id
              and e.status = 'active'
              and i.status = 'active'
          )
        )
      )
    );
$$;

revoke all on function public.get_practice_questions(text) from public;
grant execute on function public.get_practice_questions(text) to anon, authenticated;

create or replace function public.get_hybrid_practice_questions(
  p_candidate_id text default null,
  p_subject text default null,
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_allow_private boolean := false;
begin
  if auth.uid() is not null and p_institution_id is not null and p_candidate_id is not null then
    v_allow_private := public.is_enrolled_candidate(p_candidate_id, p_institution_id);
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'subject', q.subject,
        'topic', q.topic,
        'subtopic', q.subtopic,
        'difficulty', q.difficulty,
        'question', q.question_text,
        'passage', q.passage,
        'options', q.options,
        'hint', q.hint,
        'visibility', q.visibility
      )
    )
    from public.questions q
    where q.status = 'active'
      and q.mock_only = false
      and (p_subject is null or q.subject = p_subject)
      and (
        (q.owner_type = 'platform' and q.visibility = 'platform_shared')
        or (v_allow_private and q.owner_type = 'institution' and q.institution_id = p_institution_id and q.visibility = 'institution_private')
      )
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.get_hybrid_practice_questions(text, text, uuid) from public;
grant execute on function public.get_hybrid_practice_questions(text, text, uuid) to anon, authenticated;

-- ============================================================================
-- 14. REMEDIATE verify_scheduled_exam_pin (with rate limiting & audit logging)
--     Requires authenticated user; verifies institutional enrolment for
--     institution_private exams; never returns access_code or submissions.
-- ============================================================================
create table if not exists public.exam_pin_attempts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  failed_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  last_attempt_at timestamptz not null default now()
);

alter table public.exam_pin_attempts enable row level security;
revoke all on table public.exam_pin_attempts from public, anon, authenticated;

create or replace function public.verify_scheduled_exam_pin(
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_exam public.scheduled_exams%rowtype;
  v_clean_pin text := pg_catalog.regexp_replace(coalesce(p_pin, ''), '[^0-9]', '', 'g');
  v_rate public.exam_pin_attempts%rowtype;
  v_new_count integer;
begin
  if v_uid is null then
    raise exception 'Authentication required to verify an examination PIN.';
  end if;

  insert into public.exam_pin_attempts (user_id, failed_count, window_started_at, last_attempt_at)
  values (v_uid, 0, now(), now())
  on conflict (user_id) do nothing;

  select * into v_rate
  from public.exam_pin_attempts
  where user_id = v_uid
  for update;

  if v_rate.locked_until is not null and now() < v_rate.locked_until then
    raise exception 'Too many invalid PIN attempts. Please wait 15 minutes before trying again.';
  end if;

  if now() > (v_rate.window_started_at + interval '15 minutes') then
    update public.exam_pin_attempts
    set failed_count = 0, window_started_at = now(), locked_until = null
    where user_id = v_uid;
    v_rate.failed_count := 0;
  end if;

  if v_clean_pin = '' then
    return null;
  end if;

  select * into v_exam
  from public.scheduled_exams
  where pg_catalog.regexp_replace(access_code, '[^0-9]', '', 'g') = v_clean_pin
    and status = 'active'
  limit 1;

  if not found or (
    (v_exam.owner_type = 'institution' or v_exam.visibility = 'institution_private')
    and not (
      public.is_platform_admin()
      or public.has_institution_role(v_exam.institution_id, array['owner','admin','exam_officer'])
      or exists (
        select 1
        from public.candidates c
        join public.candidate_institution_enrollments e on e.candidate_id = c.id
        join public.institutions i on i.id = e.institution_id
        where c.user_id = v_uid
          and e.institution_id = v_exam.institution_id
          and e.status = 'active'
          and i.status = 'active'
      )
    )
  ) then
    v_new_count := v_rate.failed_count + 1;
    update public.exam_pin_attempts
    set
      failed_count = v_new_count,
      locked_until = case when v_new_count >= 5 then now() + interval '15 minutes' else null end,
      last_attempt_at = now()
    where user_id = v_uid;

    insert into public.audit_logs (actor_user_id, event_type, details)
    values (
      v_uid,
      case when v_new_count >= 5 then 'pin_rate_limit_triggered' else 'pin_verification_failed' end,
      jsonb_build_object('failedCount', v_new_count)
    );
    return null;
  end if;

  update public.exam_pin_attempts
  set failed_count = 0, locked_until = null, last_attempt_at = now()
  where user_id = v_uid;

  if now() < v_exam.starts_at or now() > v_exam.ends_at then
    return jsonb_build_object(
      'valid', false,
      'reason', 'This scheduled examination is outside its active availability window.',
      'startsAt', v_exam.starts_at,
      'endsAt', v_exam.ends_at
    );
  end if;

  return jsonb_build_object(
    'valid', true,
    'id', v_exam.id,
    'title', v_exam.title,
    'examType', v_exam.exam_type,
    'subjectIds', v_exam.subject_ids,
    'durationMinutes', v_exam.duration_minutes,
    'startsAt', v_exam.starts_at,
    'endsAt', v_exam.ends_at,
    'visibility', v_exam.visibility,
    'institutionId', v_exam.institution_id
  );
end;
$$;

revoke all on function public.verify_scheduled_exam_pin(text) from public;
revoke all on function public.verify_scheduled_exam_pin(text) from anon;
grant execute on function public.verify_scheduled_exam_pin(text) to authenticated;

-- ============================================================================
-- 15. REMEDIATE submit_candidate_attempt
--     Revokes PUBLIC/anon; enforces auth.uid() candidate ownership,
--     institutional enrolment, deadline validation, duplicate prevention,
--     and authoritative server-side scoring from scheduled_exams.marking_config.
-- ============================================================================
alter table public.scheduled_exams
  add column if not exists marking_config jsonb default '{}'::jsonb;

-- Backfill legacy scheduled_exams that have empty marking_config so existing
-- examination formats are explicitly configured rather than assumed at runtime.
update public.scheduled_exams
set marking_config = case
  when lower(coalesce(exam_type, '')) like '%jamb%'
    then jsonb_build_object('totalMarks', 400, 'mode', 'scaled')
  else
    jsonb_build_object('marksPerQuestion', 1, 'mode', 'per_question')
end
where marking_config is null
   or marking_config = '{}'::jsonb;

create or replace function public.submit_candidate_attempt(
  p_candidate_id text,
  p_attempt_id text,
  p_scheduled_exam_id text default null,
  p_exam_type text default 'JAMB UTME',
  p_total_score integer default 0,
  p_max_score integer default 400,
  p_percentage numeric default 0,
  p_time_spent_seconds integer default 0,
  p_subject_scores jsonb default '{}'::jsonb,
  p_exam_result jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_exam public.scheduled_exams%rowtype;
  v_is_scheduled boolean := (p_scheduled_exam_id is not null and trim(p_scheduled_exam_id) <> '');
  v_released boolean := not v_is_scheduled;
  v_inst_id uuid := null;
  v_existing_attempt_cand_id text;
  v_responses jsonb := coalesce(p_exam_result->'responses', p_exam_result->'answers', '{}'::jsonb);
  v_allowed_qids text[] := null;
  v_total_exam_questions integer := 0;
  v_attempted_count integer := 0;
  v_correct_count integer := 0;
  v_total_marks_raw text;
  v_max_score_raw text;
  v_marks_per_q_raw text;
  v_total_marks integer := null;
  v_max_score_cfg integer := null;
  v_marks_per_q integer := null;
  v_explicit_total integer := null;
  v_marking_rule text := 'scheduled_configured';
  v_computed_max integer := 0;
  v_computed_score integer := 0;
  v_computed_pct numeric(5,2) := 0;
  v_computed_subjects jsonb := '{}'::jsonb;
  v_official_result jsonb;
  v_bad_qid text;
  v_bad_opt text;
begin
  if v_uid is null then
    raise exception 'Authentication required to submit an examination attempt.';
  end if;

  if nullif(trim(coalesce(p_candidate_id, '')), '') is null or nullif(trim(coalesce(p_attempt_id, '')), '') is null then
    raise exception 'Candidate ID and Attempt ID are required.';
  end if;

  select * into v_cand
  from public.candidates
  where id = trim(p_candidate_id)
  for update;

  if not found then
    raise exception 'Candidate record not found.';
  end if;

  if v_cand.user_id is null or v_cand.user_id <> v_uid then
    raise exception 'Unauthorised: candidate record does not belong to the authenticated user.';
  end if;

  select eh.candidate_id into v_existing_attempt_cand_id
  from public.exam_history eh
  where eh.id = trim(p_attempt_id);

  if found then
    if v_existing_attempt_cand_id <> v_cand.id then
      raise exception 'Attempt ID already belongs to another candidate.';
    end if;
    return jsonb_build_object(
      'success', true,
      'status', 'Completed',
      'resultsReleased', v_released,
      'idempotent', true
    );
  end if;

  if v_is_scheduled then
    select * into v_exam
    from public.scheduled_exams
    where id = trim(p_scheduled_exam_id);

    if not found or v_exam.status <> 'active' then
      raise exception 'Scheduled examination not found or inactive.';
    end if;

    if now() > (v_exam.ends_at + interval '2 minutes') then
      raise exception 'Examination submission window has closed.';
    end if;

    v_inst_id := v_exam.institution_id;

    if v_exam.owner_type = 'institution' or v_exam.visibility = 'institution_private' then
      if not (
        public.is_platform_admin()
        or public.has_institution_role(v_exam.institution_id, array['owner','admin','exam_officer'])
        or exists (
          select 1
          from public.candidate_institution_enrollments e
          join public.institutions i on i.id = e.institution_id
          where e.candidate_id = v_cand.id
            and e.institution_id = v_exam.institution_id
            and e.status = 'active'
            and i.status = 'active'
        )
      ) then
        raise exception 'Unauthorised: candidate is not actively enrolled in this institution.';
      end if;
    end if;

    if exists (
      select 1
      from public.exam_history eh
      where eh.candidate_id = v_cand.id
        and eh.scheduled_exam_id = trim(p_scheduled_exam_id)
        and eh.id <> trim(p_attempt_id)
    ) then
      raise exception 'A submission already exists for this scheduled examination.';
    end if;

    select array_agg(distinct coalesce(elem->>'id', trim(both '"' from elem::text)))
    into v_allowed_qids
    from pg_catalog.jsonb_each(coalesce(v_exam.questions_by_subject, '{}'::jsonb)) as subj(k, arr),
         pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(arr) = 'array' then arr else '[]'::jsonb end) as elem
    where coalesce(elem->>'id', trim(both '"' from elem::text)) <> '';

    v_total_exam_questions := coalesce(array_length(v_allowed_qids, 1), 0);
    if v_total_exam_questions = 0 then
      raise exception 'Scheduled examination has no valid configured questions.';
    end if;

    if v_exam.marking_config is null or pg_catalog.jsonb_typeof(v_exam.marking_config) <> 'object' then
      raise exception 'Scheduled examination is missing a valid marking configuration.';
    end if;

    v_total_marks_raw := nullif(trim(coalesce(v_exam.marking_config->>'totalMarks', '')), '');
    v_max_score_raw := nullif(trim(coalesce(v_exam.marking_config->>'maxScore', '')), '');
    v_marks_per_q_raw := nullif(trim(coalesce(v_exam.marking_config->>'marksPerQuestion', '')), '');

    if v_total_marks_raw is not null then
      if v_total_marks_raw !~ '^-?[0-9]+$' or v_total_marks_raw::integer <= 0 then
        raise exception 'Invalid marking configuration: totalMarks must be a positive integer.';
      end if;
      v_total_marks := v_total_marks_raw::integer;
    end if;

    if v_max_score_raw is not null then
      if v_max_score_raw !~ '^-?[0-9]+$' or v_max_score_raw::integer <= 0 then
        raise exception 'Invalid marking configuration: maxScore must be a positive integer.';
      end if;
      v_max_score_cfg := v_max_score_raw::integer;
    end if;

    if v_marks_per_q_raw is not null then
      if v_marks_per_q_raw !~ '^-?[0-9]+$' or v_marks_per_q_raw::integer <= 0 then
        raise exception 'Invalid marking configuration: marksPerQuestion must be a positive integer.';
      end if;
      v_marks_per_q := v_marks_per_q_raw::integer;
    end if;

    if v_total_marks is not null and v_max_score_cfg is not null and v_total_marks <> v_max_score_cfg then
      raise exception 'Inconsistent marking configuration: totalMarks and maxScore do not match.';
    end if;

    v_explicit_total := coalesce(v_total_marks, v_max_score_cfg);

    if v_explicit_total is not null and v_marks_per_q is not null
       and v_explicit_total <> (v_total_exam_questions * v_marks_per_q) then
      raise exception 'Inconsistent marking configuration: totalMarks does not match marksPerQuestion * questionCount.';
    end if;

    v_computed_max := coalesce(
      v_explicit_total,
      case
        when v_marks_per_q is not null then v_total_exam_questions * v_marks_per_q
        else null
      end
    );

    if v_computed_max is null or v_computed_max <= 0 then
      raise exception 'Scheduled examination is missing a valid marking configuration.';
    end if;
  else
    v_inst_id := v_cand.institution_id;
    v_marking_rule := 'practice_1_mark_per_question';
    v_computed_max := 0;
  end if;

  select r.qid into v_bad_qid
  from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
  where nullif(trim(coalesce(r.val, '')), '') is not null
    and not exists (
      select 1 from public.questions q
      where q.id = r.qid
        and q.status = 'active'
        and (
          (v_is_scheduled and (v_allowed_qids is null or r.qid = any(v_allowed_qids)))
          or (
            not v_is_scheduled
            and q.mock_only = false
            and (
              (q.owner_type = 'platform' and q.visibility = 'platform_shared')
              or (
                q.owner_type = 'institution'
                and q.visibility = 'institution_private'
                and exists (
                  select 1
                  from public.candidate_institution_enrollments e
                  join public.institutions i on i.id = e.institution_id
                  where e.candidate_id = v_cand.id
                    and e.institution_id = q.institution_id
                    and e.status = 'active'
                    and i.status = 'active'
                )
              )
            )
          )
        )
    )
  limit 1;

  if v_bad_qid is not null then
    raise exception 'Invalid or unauthorised question ID in submission: %', v_bad_qid;
  end if;

  select r.val into v_bad_opt
  from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
  join public.questions q on q.id = r.qid
  where nullif(trim(coalesce(r.val, '')), '') is not null
    and not exists (
      select 1
      from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(q.options) = 'array' then q.options else '[]'::jsonb end) as opt
      where upper(trim(coalesce(opt->>'id', opt->>'label', trim(both '"' from opt::text)))) = upper(trim(r.val))
    )
  limit 1;

  if v_bad_opt is not null then
    raise exception 'Invalid answer option submitted: %', v_bad_opt;
  end if;

  select
    count(*),
    count(*) filter (where upper(trim(r.val)) = upper(trim(q.correct_option)))
  into v_attempted_count, v_correct_count
  from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
  join public.questions q on q.id = r.qid
  where nullif(trim(coalesce(r.val, '')), '') is not null;

  if not v_is_scheduled then
    -- Explicit practice marking rule: 1 mark per valid attempted question
    v_total_exam_questions := v_attempted_count;
    v_computed_max := v_attempted_count;
    v_marking_rule := 'practice_1_mark_per_question';
  end if;

  select coalesce(jsonb_object_agg(
    subj,
    jsonb_build_object(
      'correct', corr_cnt,
      'attempted', att_cnt,
      'percentage', round((corr_cnt::numeric / greatest(att_cnt, 1)) * 100, 2)
    )
  ), '{}'::jsonb)
  into v_computed_subjects
  from (
    select
      q.subject as subj,
      count(*) as att_cnt,
      count(*) filter (where upper(trim(r.val)) = upper(trim(q.correct_option))) as corr_cnt
    from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
    join public.questions q on q.id = r.qid
    where nullif(trim(coalesce(r.val, '')), '') is not null
    group by q.subject
  ) s;

  if v_total_exam_questions > 0 then
    v_computed_pct := round((v_correct_count::numeric / v_total_exam_questions) * 100, 2);
    v_computed_score := round((v_correct_count::numeric / v_total_exam_questions) * v_computed_max);
  else
    v_computed_pct := 0;
    v_computed_score := 0;
  end if;

  v_official_result := jsonb_build_object(
    'attemptId', trim(p_attempt_id),
    'examType', coalesce(v_exam.exam_type, p_exam_type),
    'totalScore', v_computed_score,
    'maxScore', v_computed_max,
    'percentage', v_computed_pct,
    'subjectScores', v_computed_subjects,
    'totalQuestions', v_total_exam_questions,
    'attemptedCount', v_attempted_count,
    'correctCount', v_correct_count,
    'gradingSource', 'server_verified',
    'markingRule', v_marking_rule,
    'resultsReleased', v_released,
    'submittedAt', now(),
    'email', coalesce(v_cand.exam_result->>'email', '')
  );

  update public.candidates
  set
    status = 'Completed',
    exam_result = v_official_result,
    updated_at = now()
  where id = v_cand.id;

  insert into public.exam_history (
    id, user_id, candidate_id, institution_id, scheduled_exam_id, exam_type,
    score, max_score, percentage, time_spent_seconds, subject_scores
  ) values (
    trim(p_attempt_id), v_uid, v_cand.id, v_inst_id, nullif(trim(coalesce(p_scheduled_exam_id, '')), ''),
    coalesce(v_exam.exam_type, p_exam_type),
    v_computed_score, v_computed_max, v_computed_pct, greatest(0, coalesce(p_time_spent_seconds, 0)), v_computed_subjects
  )
  on conflict (id) do nothing;

  return jsonb_build_object(
    'success', true,
    'status', 'Completed',
    'resultsReleased', v_released,
    'totalScore', case when v_released then v_computed_score else null end,
    'maxScore', v_computed_max,
    'percentage', case when v_released then v_computed_pct else null end,
    'subjectScores', case when v_released then v_computed_subjects else null end
  );
end;
$$;

revoke all on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) from public;
revoke all on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) from anon;
grant execute on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) to authenticated;

-- ============================================================================
-- 16. HARDEN search_path ON verify_candidate_invitation & LEGACY AUTH RPCS
--     (Preserves legacy behaviour untouched for Stage 2 transition)
-- ============================================================================
create or replace function public.verify_candidate_invitation(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_inv public.candidate_invitations%rowtype;
  v_inst public.institutions%rowtype;
begin
  select * into v_inv
  from public.candidate_invitations
  where token_hash = trim(coalesce(p_token_hash, ''))
  for update;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'Invalid invitation link.');
  end if;

  update public.candidate_invitations
  set attempts_count = attempts_count + 1
  where id = v_inv.id;

  if v_inv.attempts_count >= 10 then
    return jsonb_build_object('valid', false, 'reason', 'Too many verification attempts. Request a new invitation.');
  end if;

  if v_inv.status <> 'pending' or v_inv.used_at is not null then
    return jsonb_build_object('valid', false, 'reason', 'This invitation has already been used or revoked.');
  end if;

  if now() > v_inv.expires_at then
    return jsonb_build_object('valid', false, 'reason', 'This invitation has expired.');
  end if;

  select * into v_inst from public.institutions where id = v_inv.institution_id;
  if not found or v_inst.status <> 'active' then
    return jsonb_build_object('valid', false, 'reason', 'Institution is not active.');
  end if;

  return jsonb_build_object(
    'valid', true,
    'invitationId', v_inv.id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name,
    'email', v_inv.email,
    'candidateId', v_inv.candidate_id
  );
end;
$$;

revoke all on function public.verify_candidate_invitation(text) from public;
grant execute on function public.verify_candidate_invitation(text) to anon, authenticated;

create or replace function public.candidate_login(
  p_identifier text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_row public.candidates%rowtype;
  v_clean_id text := lower(trim(coalesce(p_identifier, '')));
  v_clean_pw text := trim(coalesce(p_password, ''));
  v_released boolean;
begin
  if v_clean_id = '' or v_clean_pw = '' then
    return null;
  end if;

  select * into v_row
  from public.candidates
  where (
    lower(trim(username)) = v_clean_id
    or lower(trim(coalesce(exam_result->>'email', ''))) = v_clean_id
  )
  and trim(password) = v_clean_pw
  limit 1;

  if not found then
    return null;
  end if;

  v_released := coalesce((v_row.exam_result->>'resultsReleased')::boolean, false);

  return jsonb_build_object(
    'id', v_row.id,
    'fullName', v_row.full_name,
    'examType', v_row.exam_type,
    'category', v_row.category,
    'username', v_row.username,
    'email', coalesce(v_row.exam_result->>'email', ''),
    'resultsReleased', v_released,
    'registeredSubjects', v_row.registered_subjects,
    'center', v_row.center,
    'seatNumber', v_row.seat_number,
    'scheduledExamId', v_row.scheduled_exam_id,
    'status', v_row.status,
    'examResult', case when v_released then v_row.exam_result else null end
  );
end;
$$;

revoke all on function public.candidate_login(text, text) from public;
grant execute on function public.candidate_login(text, text) to anon, authenticated;

create or replace function public.candidate_register(
  p_id text,
  p_full_name text,
  p_username text,
  p_password text,
  p_email text default '',
  p_exam_type text default 'JAMB UTME',
  p_registered_subjects jsonb default '["english", "mathematics", "physics", "chemistry"]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_clean_user text := lower(trim(coalesce(p_username, '')));
  v_clean_email text := lower(trim(coalesce(p_email, '')));
begin
  if v_clean_user = '' or trim(coalesce(p_password, '')) = '' or trim(coalesce(p_full_name, '')) = '' then
    raise exception 'Full name, username, and passcode are required.';
  end if;

  if exists (select 1 from public.candidates where lower(trim(username)) = v_clean_user) then
    raise exception 'Username is already taken.';
  end if;

  insert into public.candidates (
    id, full_name, exam_type, category, username, password,
    registered_subjects, center, seat_number, status, exam_result
  ) values (
    p_id,
    trim(p_full_name),
    coalesce(nullif(trim(p_exam_type), ''), 'JAMB UTME'),
    'Online Self-Service',
    v_clean_user,
    trim(p_password),
    coalesce(p_registered_subjects, '["english", "mathematics", "physics", "chemistry"]'::jsonb),
    'PrepCBT Online Portal (Self-Service)',
    'Online',
    'Pending',
    case when v_clean_email <> '' then jsonb_build_object('email', v_clean_email, 'resultsReleased', true)
         else jsonb_build_object('resultsReleased', true) end
  );

  return jsonb_build_object(
    'id', p_id,
    'fullName', trim(p_full_name),
    'username', v_clean_user,
    'email', v_clean_email,
    'status', 'Pending'
  );
end;
$$;

revoke all on function public.candidate_register(text, text, text, text, text, text, jsonb) from public;
grant execute on function public.candidate_register(text, text, text, text, text, text, jsonb) to anon, authenticated;

-- ============================================================================
-- 17. AUTHORITATIVE MARKING CONFIG & INDEPENDENT CANDIDATE REGISTRATION RPC
-- ============================================================================
alter table public.scheduled_exams
  add column if not exists marking_config jsonb default '{}'::jsonb;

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

commit;
