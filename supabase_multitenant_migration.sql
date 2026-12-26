-- ============================================================================
-- PREPCBT HYBRID MULTI-TENANT — STEP 3: NON-DESTRUCTIVE SCHEMA & RLS MIGRATION
-- Extends existing tables in place; preserves 100% of existing records.
-- ============================================================================

create extension if not exists "uuid-ossp";

-- 1. PLATFORM SUPER ADMINS & INSTITUTIONS CORE
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

-- Seed any existing Stage 1 admin_users into platform_admins safely
insert into public.platform_admins (user_id, email)
select user_id, email from public.admin_users
on conflict (user_id) do nothing;

create table if not exists public.institutions (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  code text unique not null,
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended')),
  owner_user_id uuid references auth.users(id) on delete set null,
  contact_email text default '',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

create table if not exists public.institution_memberships (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'exam_officer')),
  status text not null default 'active' check (status in ('invited', 'active', 'revoked')),
  created_at timestamptz default timezone('utc'::text, now()) not null,
  unique (institution_id, user_id)
);

create table if not exists public.institution_settings (
  institution_id uuid primary key references public.institutions(id) on delete cascade,
  allow_self_registration boolean not null default true,
  default_results_released boolean not null default false,
  allow_shared_resources boolean not null default true,
  branding jsonb not null default '{}'::jsonb,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

create table if not exists public.institution_subscriptions (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  plan text not null default 'standard',
  status text not null default 'active' check (status in ('trial', 'active', 'past_due', 'cancelled')),
  max_candidates integer not null default 1000,
  valid_until timestamptz,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

-- 2. EXTEND EXISTING TABLES IN PLACE (ADDITIVE ONLY)
alter table public.candidates
  add column if not exists candidate_type text not null default 'independent',
  add column if not exists extra_time_minutes integer not null default 0,
  add column if not exists attendance_status text default 'Not Checked In';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'chk_candidates_type'
  ) then
    alter table public.candidates
      add constraint chk_candidates_type check (candidate_type in ('independent', 'institutional'));
  end if;
end $$;

create table if not exists public.candidate_institution_enrollments (
  id uuid primary key default uuid_generate_v4(),
  candidate_id text not null references public.candidates(id) on delete cascade,
  institution_id uuid not null references public.institutions(id) on delete cascade,
  local_reg_no text,
  status text not null default 'active' check (status in ('active', 'suspended', 'archived')),
  enrolled_at timestamptz default timezone('utc'::text, now()) not null,
  unique (candidate_id, institution_id)
);

-- 3. HYBRID RESOURCE OWNERSHIP (question_banks, questions, examination_templates, scheduled_exams)
create table if not exists public.question_banks (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  subject text not null,
  owner_type text not null default 'institution',
  institution_id uuid references public.institutions(id) on delete cascade,
  visibility text not null default 'institution_private',
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz default timezone('utc'::text, now()) not null,
  constraint chk_qb_ownership_visibility check (
    (owner_type = 'platform' and institution_id is null and visibility = 'platform_shared')
    or
    (owner_type = 'institution' and institution_id is not null and visibility = 'institution_private')
  )
);

alter table public.questions
  add column if not exists question_bank_id uuid references public.question_banks(id) on delete set null,
  add column if not exists owner_type text not null default 'platform',
  add column if not exists institution_id uuid references public.institutions(id) on delete cascade,
  add column if not exists visibility text not null default 'platform_shared',
  add column if not exists subtopic text default '',
  add column if not exists classification_status text default 'unclassified',
  add column if not exists mock_only boolean not null default false,
  add column if not exists status text not null default 'active';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'chk_questions_ownership_visibility'
  ) then
    alter table public.questions
      add constraint chk_questions_ownership_visibility check (
        (owner_type = 'platform' and institution_id is null and visibility = 'platform_shared')
        or
        (owner_type = 'institution' and institution_id is not null and visibility = 'institution_private')
      );
  end if;
end $$;

create table if not exists public.examination_templates (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  exam_type text not null default 'JAMB UTME',
  subject_ids jsonb not null default '[]'::jsonb,
  question_counts jsonb not null default '{}'::jsonb,
  owner_type text not null default 'institution',
  institution_id uuid references public.institutions(id) on delete cascade,
  visibility text not null default 'institution_private',
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz default timezone('utc'::text, now()) not null,
  constraint chk_tpl_ownership_visibility check (
    (owner_type = 'platform' and institution_id is null and visibility = 'platform_shared')
    or
    (owner_type = 'institution' and institution_id is not null and visibility = 'institution_private')
  )
);

create table if not exists public.examination_centres (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null,
  code text not null,
  capacity integer not null default 50,
  supervisor text default '',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  unique (institution_id, code)
);

alter table public.scheduled_exams
  add column if not exists template_id uuid references public.examination_templates(id) on delete set null,
  add column if not exists owner_type text not null default 'platform',
  add column if not exists institution_id uuid references public.institutions(id) on delete cascade,
  add column if not exists visibility text not null default 'platform_shared',
  add column if not exists centre_id uuid references public.examination_centres(id) on delete set null,
  add column if not exists status text not null default 'active';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'chk_sched_ownership_visibility'
  ) then
    alter table public.scheduled_exams
      add constraint chk_sched_ownership_visibility check (
        (owner_type = 'platform' and institution_id is null and visibility = 'platform_shared')
        or
        (owner_type = 'institution' and institution_id is not null and visibility = 'institution_private')
      );
  end if;
end $$;

-- 4. EXTEND EXAM HISTORY & ADD PHASE 3-8 TENANT TABLES
alter table public.exam_history
  add column if not exists institution_id uuid references public.institutions(id) on delete set null,
  add column if not exists ownership_context text not null default 'independent',
  add column if not exists attempt_status text default 'Submitted',
  add column if not exists submission_type text default 'manual',
  add column if not exists verification_ref text,
  add column if not exists audit_summary jsonb default '{}'::jsonb;

create table if not exists public.candidate_learning_profiles (
  candidate_id text primary key references public.candidates(id) on delete cascade,
  profile_data jsonb not null default '{}'::jsonb,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

create table if not exists public.practice_sessions (
  id uuid primary key default uuid_generate_v4(),
  candidate_id text not null references public.candidates(id) on delete cascade,
  institution_id uuid references public.institutions(id) on delete set null,
  source_visibility text not null check (source_visibility in ('platform_shared', 'institution_private')),
  subject_id text not null,
  topic text default 'General',
  subtopic text default '',
  attempts integer not null default 0,
  correct integer not null default 0,
  performance numeric(5,2),
  time_spent_seconds integer not null default 0,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

create table if not exists public.audit_logs (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid references public.institutions(id) on delete set null,
  candidate_id text references public.candidates(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role text not null,
  event_type text not null,
  target text default '',
  details jsonb default '{}'::jsonb,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

create table if not exists public.verification_history (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid references public.institutions(id) on delete set null,
  verified_by uuid references auth.users(id) on delete set null,
  query text not null,
  candidate_id text references public.candidates(id) on delete set null,
  verification_ref text default '',
  outcome text not null,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

-- Indexes
create index if not exists idx_inst_memberships_user on public.institution_memberships(user_id, institution_id);
create index if not exists idx_enrollments_cand_inst on public.candidate_institution_enrollments(candidate_id, institution_id);
create index if not exists idx_questions_inst_vis on public.questions(institution_id, visibility, subject);
create index if not exists idx_sched_inst on public.scheduled_exams(institution_id, starts_at);
create index if not exists idx_history_inst_cand on public.exam_history(institution_id, candidate_id);
create index if not exists idx_practice_cand on public.practice_sessions(candidate_id, created_at desc);

-- 5. NON-RECURSIVE SECURITY DEFINER ROLE HELPERS
create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.platform_admins where user_id = auth.uid()
  );
$$;

create or replace function public.has_institution_role(
  p_inst_id uuid,
  p_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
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

create or replace function public.is_enrolled_candidate(
  p_cand_id text,
  p_inst_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.candidate_institution_enrollments e
    join public.institutions i on i.id = e.institution_id
    where e.candidate_id = p_cand_id
      and e.institution_id = p_inst_id
      and e.status = 'active'
      and i.status = 'active'
  );
$$;

grant execute on function public.is_platform_admin() to anon, authenticated;
grant execute on function public.has_institution_role(uuid, text[]) to anon, authenticated;
grant execute on function public.is_enrolled_candidate(text, uuid) to anon, authenticated;

-- 6. ENABLE TENANT-AWARE RLS ON ALL MULTI-TENANT TABLES
alter table public.platform_admins enable row level security;
alter table public.institutions enable row level security;
alter table public.institution_memberships enable row level security;
alter table public.institution_settings enable row level security;
alter table public.institution_subscriptions enable row level security;
alter table public.candidate_institution_enrollments enable row level security;
alter table public.question_banks enable row level security;
alter table public.examination_templates enable row level security;
alter table public.examination_centres enable row level security;
alter table public.candidate_learning_profiles enable row level security;
alter table public.practice_sessions enable row level security;
alter table public.audit_logs enable row level security;
alter table public.verification_history enable row level security;

-- Platform Admins
drop policy if exists "Platform admins read own row" on public.platform_admins;
create policy "Platform admins read own row"
  on public.platform_admins for select
  using (auth.uid() = user_id or public.is_platform_admin());

-- Institutions
drop policy if exists "Institutions select scoped" on public.institutions;
create policy "Institutions select scoped"
  on public.institutions for select
  using (
    public.is_platform_admin()
    or public.has_institution_role(id, array['owner', 'admin', 'exam_officer'])
  );

drop policy if exists "Platform admins manage institutions" on public.institutions;
create policy "Platform admins manage institutions"
  on public.institutions for all
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

-- Institution Memberships
drop policy if exists "Memberships select scoped" on public.institution_memberships;
create policy "Memberships select scoped"
  on public.institution_memberships for select
  using (
    public.is_platform_admin()
    or user_id = auth.uid()
    or public.has_institution_role(institution_id, array['owner', 'admin'])
  );

drop policy if exists "Owners and platform admins manage memberships" on public.institution_memberships;
create policy "Owners and platform admins manage memberships"
  on public.institution_memberships for all
  using (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner'])
  )
  with check (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner'])
  );

-- Question Banks (Platform + Institution Isolation)
drop policy if exists "Question banks tenant isolation" on public.question_banks;
create policy "Question banks tenant isolation"
  on public.question_banks for select
  using (
    public.is_platform_admin()
    or (owner_type = 'platform' and visibility = 'platform_shared' and status = 'active')
    or (owner_type = 'institution' and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

drop policy if exists "Question banks write isolation" on public.question_banks;
create policy "Question banks write isolation"
  on public.question_banks for all
  using (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

-- Questions (Tenant-isolated writes; active exam delivery omits correct_option via RPC)
drop policy if exists "Admins full access to questions" on public.questions;
drop policy if exists "Questions tenant write isolation" on public.questions;
create policy "Questions tenant write isolation"
  on public.questions for all
  using (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (owner_type = 'institution' and visibility = 'institution_private' and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

-- Examination Centres, Verification History, Audit Logs (Strictly Institution-Scoped)
drop policy if exists "Centres tenant isolation" on public.examination_centres;
create policy "Centres tenant isolation"
  on public.examination_centres for all
  using (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer'])
  )
  with check (
    public.is_platform_admin()
    or public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer'])
  );

drop policy if exists "Audit logs tenant isolation" on public.audit_logs;
create policy "Audit logs tenant isolation"
  on public.audit_logs for select
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin']))
  );

drop policy if exists "Verification history tenant isolation" on public.verification_history;
create policy "Verification history tenant isolation"
  on public.verification_history for all
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

-- 7. HARDENED HYBRID RPC: INSTITUTION ONBOARDING & SAFE QUESTION DELIVERY
create or replace function public.register_institution(
  p_name text,
  p_code text,
  p_contact_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_inst_id uuid;
  v_clean_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9_-]', '', 'g'));
begin
  if v_uid is null then
    raise exception 'Authentication required to register an institution.';
  end if;
  if trim(coalesce(p_name, '')) = '' or length(v_clean_code) < 3 then
    raise exception 'Institution name and code (min 3 chars) are required.';
  end if;
  if exists (select 1 from public.institutions where upper(code) = v_clean_code) then
    raise exception 'Institution code is already registered.';
  end if;

  insert into public.institutions (name, code, status, owner_user_id, contact_email)
  values (trim(p_name), v_clean_code, 'pending', v_uid, lower(trim(coalesce(p_contact_email, ''))))
  returning id into v_inst_id;

  insert into public.institution_memberships (institution_id, user_id, role, status)
  values (v_inst_id, v_uid, 'owner', 'active');

  insert into public.institution_settings (institution_id)
  values (v_inst_id);

  return jsonb_build_object(
    'id', v_inst_id,
    'name', trim(p_name),
    'code', v_clean_code,
    'status', 'pending'
  );
end;
$$;

grant execute on function public.register_institution(text, text, text) to authenticated;

create or replace function public.get_hybrid_practice_questions(
  p_candidate_id text default null,
  p_subject text default null,
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_allow_private boolean := false;
begin
  if p_institution_id is not null and p_candidate_id is not null then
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

grant execute on function public.get_hybrid_practice_questions(text, text, uuid) to anon, authenticated;
