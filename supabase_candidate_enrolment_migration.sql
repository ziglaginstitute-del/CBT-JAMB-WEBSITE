-- ============================================================================
-- PREPCBT — CANDIDATE REGISTRATION, SCHOOL ENROLMENT & INVITATION MIGRATION
-- Non-destructive: reuses institutions, candidates, and
-- candidate_institution_enrollments; preserves 100% of existing records.
-- ============================================================================

create extension if not exists "uuid-ossp";

-- 1. INSTITUTION CLASSES & ACADEMIC SESSIONS
create table if not exists public.institution_classes (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null,
  code text default '',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  unique (institution_id, name)
);

create table if not exists public.institution_academic_sessions (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null,
  is_current boolean not null default false,
  created_at timestamptz default timezone('utc'::text, now()) not null,
  unique (institution_id, name)
);

-- 2. INDEPENDENT CANDIDATE PROFILES (reuses public.candidates.id)
create table if not exists public.candidate_independent_profiles (
  candidate_id text primary key references public.candidates(id) on delete cascade,
  preferred_exams jsonb not null default '["JAMB UTME"]'::jsonb,
  email_verified boolean not null default false,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

-- 3. EXTEND CANDIDATE INSTITUTION ENROLMENTS IN PLACE
alter table public.candidate_institution_enrollments
  add column if not exists class_id uuid references public.institution_classes(id) on delete set null,
  add column if not exists session_id uuid references public.institution_academic_sessions(id) on delete set null,
  add column if not exists registration_source text not null default 'admin_created',
  add column if not exists activated_at timestamptz,
  add column if not exists ended_at timestamptz;

alter table public.candidate_institution_enrollments
  drop constraint if exists candidate_institution_enrollments_status_check;

alter table public.candidate_institution_enrollments
  add constraint candidate_institution_enrollments_status_check
  check (status in ('pending', 'invited', 'active', 'suspended', 'completed', 'withdrawn'));

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'chk_enrollment_reg_source'
  ) then
    alter table public.candidate_institution_enrollments
      add constraint chk_enrollment_reg_source
      check (registration_source in ('admin_created', 'bulk_import', 'invitation', 'school_code', 'existing_linked'));
  end if;
end $$;

-- 4. SCHOOL REGISTRATION CODES
create table if not exists public.institution_registration_codes (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  code text unique not null,
  mode text not null default 'open_code' check (mode in ('roster_restricted', 'open_code')),
  class_id uuid references public.institution_classes(id) on delete set null,
  session_id uuid references public.institution_academic_sessions(id) on delete set null,
  max_uses integer not null default 100,
  used_count integer not null default 0,
  expires_at timestamptz,
  status text not null default 'active' check (status in ('active', 'revoked', 'expired')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

-- 5. CRYPTOGRAPHICALLY HASHED SINGLE-USE CANDIDATE INVITATIONS
create table if not exists public.candidate_invitations (
  id uuid primary key default uuid_generate_v4(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  enrollment_id uuid references public.candidate_institution_enrollments(id) on delete cascade,
  candidate_id text references public.candidates(id) on delete cascade,
  email text not null,
  token_hash text unique not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  attempts_count integer not null default 0,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  created_at timestamptz default timezone('utc'::text, now()) not null
);

-- Indexes
create index if not exists idx_reg_codes_inst on public.institution_registration_codes(institution_id, status);
create index if not exists idx_invitations_inst on public.candidate_invitations(institution_id, status);
create index if not exists idx_invitations_hash on public.candidate_invitations(token_hash);

-- 6. RLS POLICIES (STRICT TENANT ISOLATION)
alter table public.institution_classes enable row level security;
alter table public.institution_academic_sessions enable row level security;
alter table public.candidate_independent_profiles enable row level security;
alter table public.institution_registration_codes enable row level security;
alter table public.candidate_invitations enable row level security;

drop policy if exists "Classes tenant isolation" on public.institution_classes;
create policy "Classes tenant isolation"
  on public.institution_classes for all
  using (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  with check (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin','exam_officer']));

drop policy if exists "Sessions tenant isolation" on public.institution_academic_sessions;
create policy "Sessions tenant isolation"
  on public.institution_academic_sessions for all
  using (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  with check (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin','exam_officer']));

drop policy if exists "Reg codes tenant isolation" on public.institution_registration_codes;
create policy "Reg codes tenant isolation"
  on public.institution_registration_codes for all
  using (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin']))
  with check (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin']));

drop policy if exists "Invitations tenant isolation" on public.candidate_invitations;
create policy "Invitations tenant isolation"
  on public.candidate_invitations for all
  using (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin']))
  with check (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin']));

drop policy if exists "Enrollments tenant isolation" on public.candidate_institution_enrollments;
create policy "Enrollments tenant isolation"
  on public.candidate_institution_enrollments for all
  using (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
  with check (public.is_platform_admin() or public.has_institution_role(institution_id, array['owner','admin','exam_officer']));

-- 7. HARDENED SECURITY DEFINER REGISTRATION & INVITATION RPCS
create or replace function public.validate_school_registration_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code public.institution_registration_codes%rowtype;
  v_inst public.institutions%rowtype;
begin
  select * into v_code
  from public.institution_registration_codes
  where upper(trim(code)) = upper(trim(coalesce(p_code, '')))
  limit 1;

  if not found or v_code.status <> 'active' then
    return jsonb_build_object('valid', false, 'reason', 'Invalid or revoked school registration code.');
  end if;

  if v_code.expires_at is not null and now() > v_code.expires_at then
    return jsonb_build_object('valid', false, 'reason', 'This school registration code has expired.');
  end if;

  if v_code.used_count >= v_code.max_uses then
    return jsonb_build_object('valid', false, 'reason', 'This school registration code has reached its maximum capacity.');
  end if;

  select * into v_inst from public.institutions where id = v_code.institution_id;
  if not found or v_inst.status <> 'active' then
    return jsonb_build_object('valid', false, 'reason', 'This institution is not currently active.');
  end if;

  return jsonb_build_object(
    'valid', true,
    'codeId', v_code.id,
    'institutionId', v_inst.id,
    'institutionName', v_inst.name,
    'institutionCode', v_inst.code,
    'mode', v_code.mode,
    'classId', v_code.class_id,
    'sessionId', v_code.session_id
  );
end;
$$;

grant execute on function public.validate_school_registration_code(text) to anon, authenticated;

create or replace function public.verify_candidate_invitation(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.candidate_invitations%rowtype;
  v_inst public.institutions%rowtype;
begin
  select * into v_inv
  from public.candidate_invitations
  where token_hash = trim(coalesce(p_token_hash, ''))
  limit 1;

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

grant execute on function public.verify_candidate_invitation(text) to anon, authenticated;

-- ============================================================================
-- ROLLBACK INSTRUCTIONS:
--   drop table if exists public.candidate_invitations cascade;
--   drop table if exists public.institution_registration_codes cascade;
--   drop table if exists public.candidate_independent_profiles cascade;
--   drop table if exists public.institution_academic_sessions cascade;
--   drop table if exists public.institution_classes cascade;
-- ============================================================================
