-- ============================================================================
-- PREPCBT SECURITY REMEDIATION — STAGE 1 MIGRATION
-- Non-destructive: preserves 100% of existing candidates, questions,
-- scheduled_exams, and exam_history records.
--
-- PREREQUISITE BEFORE RUNNING:
-- 1. Create your Admin user in Supabase Dashboard -> Authentication -> Users.
-- 2. After running this script, insert that user's UUID and email into
--    public.admin_users:
--      insert into public.admin_users (user_id, email)
--      values ('<ADMIN_AUTH_USER_UUID>', 'admin@yourdomain.com')
--      on conflict (user_id) do nothing;
-- ============================================================================

-- 1. Admin Role Table (provisioned only via service_role / SQL Editor)
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

alter table public.admin_users enable row level security;

drop policy if exists "Admins can read own record" on public.admin_users;
create policy "Admins can read own record"
  on public.admin_users for select
  using (auth.uid() = user_id);

-- 2. Trusted Role Helper (non-recursive SECURITY DEFINER)
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admin_users where user_id = auth.uid()
  );
$$;

grant execute on function public.is_admin() to anon, authenticated;

-- 3. Tighten RLS Policies on All 4 Existing Tables
-- Direct table reads/writes require verified Admin privileges.
-- Candidate & public operations go through narrow SECURITY DEFINER RPCs below.

drop policy if exists "Allow public access to candidates" on public.candidates;
drop policy if exists "Admins full access to candidates" on public.candidates;
create policy "Admins full access to candidates"
  on public.candidates for all
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Allow public access to questions" on public.questions;
drop policy if exists "Admins full access to questions" on public.questions;
create policy "Admins full access to questions"
  on public.questions for all
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Allow public access to scheduled_exams" on public.scheduled_exams;
drop policy if exists "Admins full access to scheduled_exams" on public.scheduled_exams;
create policy "Admins full access to scheduled_exams"
  on public.scheduled_exams for all
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Allow public access to exam_history" on public.exam_history;
drop policy if exists "Admins full access to exam_history" on public.exam_history;
create policy "Admins full access to exam_history"
  on public.exam_history for all
  using (public.is_admin())
  with check (public.is_admin());

-- ============================================================================
-- 4. NARROW SECURITY DEFINER RPCS FOR CANDIDATE & EXAM WORKFLOWS
-- ============================================================================

-- 4a. Candidate Login (verifies credentials server-side, masks withheld scores)
create or replace function public.candidate_login(
  p_identifier text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public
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

grant execute on function public.candidate_login(text, text) to anon, authenticated;

-- 4b. Self-Service Candidate Registration (prevents duplicate usernames or admin escalation)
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
set search_path = public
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

grant execute on function public.candidate_register(text, text, text, text, text, text, jsonb) to anon, authenticated;

-- 4c. Public Scheduled Exams Metadata (excludes access_code PINs and private submissions)
create or replace function public.get_public_scheduled_exams()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', id,
      'title', title,
      'examType', exam_type,
      'subjectIds', subject_ids,
      'durationMinutes', duration_minutes,
      'startsAt', starts_at,
      'endsAt', ends_at
    )
    order by starts_at desc
  ), '[]'::jsonb)
  from public.scheduled_exams;
$$;

grant execute on function public.get_public_scheduled_exams() to anon, authenticated;

-- 4d. Practice Questions (omits correct_option and explanation during active session)
create or replace function public.get_practice_questions(
  p_subject text default null
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', id,
      'subject', subject,
      'topic', topic,
      'difficulty', difficulty,
      'question', question_text,
      'passage', passage,
      'options', options,
      'hint', hint,
      'year', year
    )
  ), '[]'::jsonb)
  from public.questions
  where (p_subject is null or subject = p_subject);
$$;

grant execute on function public.get_practice_questions(text) to anon, authenticated;

-- 4e. Verify Scheduled Exam PIN (server-side PIN & window check, omits answer keys)
create or replace function public.verify_scheduled_exam_pin(
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exam public.scheduled_exams%rowtype;
  v_clean_pin text := regexp_replace(coalesce(p_pin, ''), '[^0-9]', '', 'g');
begin
  if v_clean_pin = '' then
    return null;
  end if;

  select * into v_exam
  from public.scheduled_exams
  where regexp_replace(access_code, '[^0-9]', '', 'g') = v_clean_pin
  limit 1;

  if not found then
    return null;
  end if;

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
    'endsAt', v_exam.ends_at
  );
end;
$$;

grant execute on function public.verify_scheduled_exam_pin(text) to anon, authenticated;

-- 4f. Server-Side Attempt Submission (enforces deadline & records completion atomically)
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
set search_path = public
as $$
declare
  v_exam public.scheduled_exams%rowtype;
  v_is_scheduled boolean := (p_scheduled_exam_id is not null and trim(p_scheduled_exam_id) <> '');
  v_released boolean := not v_is_scheduled;
begin
  if v_is_scheduled then
    select * into v_exam from public.scheduled_exams where id = p_scheduled_exam_id;
    if found and now() > (v_exam.ends_at + interval '2 minutes') then
      raise exception 'Examination submission window has closed.';
    end if;
  end if;

  update public.candidates
  set
    status = 'Completed',
    exam_result = coalesce(p_exam_result, '{}'::jsonb) || jsonb_build_object(
      'resultsReleased', v_released,
      'submittedAt', timezone('utc'::text, now())
    ),
    updated_at = timezone('utc'::text, now())
  where id = p_candidate_id;

  insert into public.exam_history (
    id, candidate_id, scheduled_exam_id, exam_type,
    score, max_score, percentage, time_spent_seconds, subject_scores
  ) values (
    p_attempt_id, p_candidate_id, p_scheduled_exam_id, p_exam_type,
    p_total_score, p_max_score, p_percentage, p_time_spent_seconds, p_subject_scores
  )
  on conflict (id) do nothing;

  return jsonb_build_object(
    'success', true,
    'status', 'Completed',
    'resultsReleased', v_released
  );
end;
$$;

grant execute on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) to anon, authenticated;

-- ============================================================================
-- EMERGENCY ROLLBACK (if needed during cutover):
--   drop policy if exists "Admins full access to candidates" on public.candidates;
--   create policy "Allow public access to candidates" on public.candidates for all using (true) with check (true);
--   (repeat for questions, scheduled_exams, exam_history)
-- ============================================================================
