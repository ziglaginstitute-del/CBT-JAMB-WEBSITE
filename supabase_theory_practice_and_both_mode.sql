-- PrepCBT Stage 2B: Unified Theory Classification, Actual Marks Preservation,
-- Question-Count Configuration, Durable Mid-Exam Answer Persistence, and WASSCE Objective = 50.
-- Run in Supabase SQL Editor. Idempotent and safe to re-run.
-- DO NOT execute in production without staging review and approval.

begin;

-- 1. Ensure metadata columns exist on public.questions
alter table public.questions
  add column if not exists question_format text default 'objective',
  add column if not exists exam_standard text default 'ALL';

-- 2. Unified, reusable classification & marks helper functions (IMMUTABLE)
create or replace function public.resolve_question_format(
  p_question_format text,
  p_options jsonb
)
returns text
language sql
immutable
as $$
  select case
    when lower(trim(coalesce(p_question_format, ''))) = 'theory' then 'theory'
    when exists (
      select 1
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end
      ) as elem
      where pg_catalog.jsonb_typeof(elem) = 'object'
        and (
          (coalesce((elem->>'__meta')::boolean, false) and lower(trim(coalesce(elem->>'questionFormat', ''))) = 'theory')
          or (elem ? '_meta' and lower(trim(coalesce(elem->'_meta'->>'questionFormat', ''))) = 'theory')
        )
    ) then 'theory'
    else 'objective'
  end;
$$;

create or replace function public.resolve_question_marks(
  p_question_format text,
  p_options jsonb
)
returns integer
language sql
immutable
as $$
  select coalesce(
    (
      select nullif(trim(case
        when coalesce((elem->>'__meta')::boolean, false) then elem->>'marks'
        else elem->'_meta'->>'marks'
      end), '')::integer
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end
      ) as elem
      where pg_catalog.jsonb_typeof(elem) = 'object'
        and (
          (coalesce((elem->>'__meta')::boolean, false) and (elem->>'marks') ~ '^[1-9][0-9]{0,3}$')
          or (elem ? '_meta' and (elem->'_meta'->>'marks') ~ '^[1-9][0-9]{0,3}$')
        )
      limit 1
    ),
    case
      when public.resolve_question_format(p_question_format, p_options) = 'theory' then 10
      else 1
    end
  );
$$;

create or replace function public.resolve_question_marks_is_fallback(
  p_options jsonb
)
returns boolean
language sql
immutable
as $$
  select not exists (
    select 1
    from pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end
    ) as elem
    where pg_catalog.jsonb_typeof(elem) = 'object'
      and (
        (coalesce((elem->>'__meta')::boolean, false) and (elem->>'marks') ~ '^[1-9][0-9]{0,3}$')
        or (elem ? '_meta' and (elem->'_meta'->>'marks') ~ '^[1-9][0-9]{0,3}$')
      )
  );
$$;

-- 3. Safe idempotent backfill of legacy theory metadata into top-level columns
update public.questions q
set question_format = 'theory'
where coalesce(lower(trim(q.question_format)), 'objective') <> 'theory'
  and exists (
    select 1
    from pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(q.options) = 'array' then q.options else '[]'::jsonb end
    ) as elem
    where pg_catalog.jsonb_typeof(elem) = 'object'
      and elem ? '_meta'
      and lower(trim(coalesce(elem->'_meta'->>'questionFormat', ''))) = 'theory'
  );

update public.questions q
set exam_standard = meta.std
from (
  select
    q2.id,
    upper(nullif(trim(elem->'_meta'->>'examStandard'), '')) as std
  from public.questions q2
  cross join lateral pg_catalog.jsonb_array_elements(
    case when pg_catalog.jsonb_typeof(q2.options) = 'array' then q2.options else '[]'::jsonb end
  ) as elem
  where pg_catalog.jsonb_typeof(elem) = 'object'
    and elem ? '_meta'
    and nullif(trim(elem->'_meta'->>'examStandard'), '') is not null
) as meta
where q.id = meta.id
  and (q.exam_standard is null or upper(q.exam_standard) = 'ALL')
  and meta.std in ('UTME', 'JAMB', 'WASSCE', 'ALL');

-- 4a. Atomic attempt-level binding table (prevents concurrent first-save race conditions)
create table if not exists public.attempt_bindings (
  attempt_id text primary key,
  candidate_id text not null references public.candidates(id) on delete cascade,
  user_id uuid not null,
  scheduled_exam_id text null references public.scheduled_exams(id) on delete cascade,
  institution_id uuid null references public.institutions(id) on delete set null,
  attempt_type text not null check (attempt_type in ('practice', 'scheduled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint attempt_bindings_type_exam_chk check (
    (attempt_type = 'practice' and scheduled_exam_id is null)
    or (attempt_type = 'scheduled' and scheduled_exam_id is not null)
  )
);

alter table public.attempt_bindings enable row level security;
revoke all on table public.attempt_bindings from public, anon, authenticated;

-- 4b. Durable mid-exam response persistence table (strictly accessed via SECURITY DEFINER RPCs)
create table if not exists public.attempt_responses (
  attempt_id text not null,
  scheduled_exam_id text null references public.scheduled_exams(id) on delete cascade,
  candidate_id text not null references public.candidates(id) on delete cascade,
  user_id uuid not null,
  institution_id uuid null references public.institutions(id) on delete set null,
  question_id text not null,
  question_format text not null check (question_format in ('objective', 'theory')),
  response_text text not null default '',
  response_meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (attempt_id, question_id)
);

alter table public.attempt_responses
  add column if not exists scheduled_exam_id text null references public.scheduled_exams(id) on delete cascade;

alter table public.attempt_responses enable row level security;
revoke all on table public.attempt_responses from public, anon, authenticated;

-- 5. Authenticated server-side response save RPC (idempotent upsert, strict attempt validation, zero fall-through)
create or replace function public.save_attempt_response(
  p_attempt_id text,
  p_question_id text,
  p_response_text text default '',
  p_response_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_attempt_id text := nullif(trim(coalesce(p_attempt_id, '')), '');
  v_qid text := nullif(trim(coalesce(p_question_id, '')), '');
  v_text text := coalesce(p_response_text, '');
  v_meta jsonb := case when pg_catalog.jsonb_typeof(p_response_meta) = 'object' then p_response_meta else '{}'::jsonb end;
  v_cand public.candidates%rowtype;
  v_manifest public.practice_attempt_manifests%rowtype;
  v_exam public.scheduled_exams%rowtype;
  v_sched_exam_id text := nullif(trim(coalesce(v_meta->>'scheduledExamId', '')), '');
  v_binding public.attempt_bindings%rowtype;
  v_expected_type text := 'practice';
  v_expected_sched_id text := null;
  v_q public.questions%rowtype;
  v_qfmt text;
  v_inst_id uuid := null;
  v_in_attempt boolean := false;
  v_saved_at timestamptz;
begin
  if v_uid is null then
    raise exception 'Authentication required to save examination response.';
  end if;

  if v_attempt_id is null or v_qid is null then
    raise exception 'Attempt ID and Question ID are required.';
  end if;

  select * into v_cand
  from public.candidates
  where user_id = v_uid
  limit 1;

  if not found then
    raise exception 'Authenticated candidate profile not found.';
  end if;

  -- Reject responses for attempts that have already been submitted into exam_history
  if exists (
    select 1 from public.exam_history eh where eh.id = v_attempt_id
  ) then
    raise exception 'Attempt has already been submitted and cannot accept further answers.';
  end if;

  -- Branch 1: Practice attempt manifest (strict ownership, expiry, and question membership)
  select * into v_manifest
  from public.practice_attempt_manifests
  where attempt_id = v_attempt_id;

  if found then
    if v_manifest.user_id <> v_uid or v_manifest.candidate_id <> v_cand.id then
      raise exception 'Unauthorised: attempt does not belong to the authenticated candidate.';
    end if;
    if v_manifest.consumed_at is not null then
      raise exception 'Attempt has already been submitted.';
    end if;
    if v_manifest.expires_at is not null and v_manifest.expires_at <= now() then
      raise exception 'Practice attempt has expired.';
    end if;

    v_inst_id := v_manifest.institution_id;
    select exists (
      select 1
      from pg_catalog.jsonb_each(v_manifest.question_ids_by_subject) as s(k, arr)
      cross join lateral pg_catalog.jsonb_array_elements_text(
        case when pg_catalog.jsonb_typeof(s.arr) = 'array' then s.arr else '[]'::jsonb end
      ) as qid
      where qid = v_qid
    ) into v_in_attempt;

    if not v_in_attempt then
      raise exception 'Question % does not belong to attempt %.', v_qid, v_attempt_id;
    end if;
  elsif v_sched_exam_id is not null then
    -- Branch 2: Active scheduled examination (strict access, window, enrolment & question membership)
    select * into v_exam
    from public.scheduled_exams
    where id = v_sched_exam_id
      and status = 'active';

    if not found then
      raise exception 'Scheduled examination not found or inactive.';
    end if;

    if v_exam.starts_at is not null and now() < v_exam.starts_at then
      raise exception 'Scheduled examination has not started yet.';
    end if;
    if v_exam.ends_at is not null and now() > (v_exam.ends_at + interval '2 minutes') then
      raise exception 'Scheduled examination window has expired.';
    end if;

    if v_exam.owner_type = 'institution' or v_exam.institution_id is not null then
      if v_exam.institution_id is null then
        raise exception 'Scheduled examination has invalid institution metadata.';
      end if;
      if exists (
        select 1
        from public.candidate_institution_enrollments e
        join public.institutions i on i.id = e.institution_id
        where e.candidate_id = v_cand.id
          and e.institution_id = v_exam.institution_id
          and e.status = 'active'
          and i.status = 'active'
      ) is not true then
        raise exception 'Unauthorised: active institution enrolment required for this scheduled examination.';
      end if;
      v_inst_id := v_exam.institution_id;
    end if;

    select exists (
      select 1
      from pg_catalog.jsonb_each(v_exam.questions_by_subject) as s(k, arr)
      cross join lateral pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(s.arr) = 'array' then s.arr else '[]'::jsonb end
      ) as elem
      where (
        case
          when pg_catalog.jsonb_typeof(elem) = 'object' then trim(coalesce(elem->>'id', ''))
          when pg_catalog.jsonb_typeof(elem) = 'string' then trim(elem #>> '{}')
          else ''
        end
      ) = v_qid
    ) into v_in_attempt;

    if not v_in_attempt then
      raise exception 'Question % does not belong to scheduled examination %.', v_qid, v_sched_exam_id;
    end if;

    -- Prevent mixing two different scheduled examinations under the same attempt ID
    v_expected_type := 'scheduled';
    v_expected_sched_id := v_exam.id;
  else
    -- Reject unknown/fabricated attempt IDs instead of falling through
    raise exception 'Unauthorised or unknown examination attempt ID.';
  end if;

  -- Transaction-safe atomic attempt binding (prevents concurrent first-save race conditions)
  insert into public.attempt_bindings (
    attempt_id,
    candidate_id,
    user_id,
    scheduled_exam_id,
    institution_id,
    attempt_type,
    created_at,
    updated_at
  ) values (
    v_attempt_id,
    v_cand.id,
    v_uid,
    v_expected_sched_id,
    v_inst_id,
    v_expected_type,
    now(),
    now()
  )
  on conflict (attempt_id) do nothing;

  select * into v_binding
  from public.attempt_bindings
  where attempt_id = v_attempt_id
  for update;

  if not found
     or v_binding.user_id <> v_uid
     or v_binding.candidate_id <> v_cand.id
     or v_binding.attempt_type <> v_expected_type
     or v_binding.scheduled_exam_id is distinct from v_expected_sched_id then
    raise exception 'Attempt ID is already bound to a different examination or candidate.';
  end if;

  select * into v_q
  from public.questions
  where id = v_qid
    and status = 'active';

  if not found then
    raise exception 'Question % is missing or inactive.', v_qid;
  end if;

  v_qfmt := public.resolve_question_format(v_q.question_format, v_q.options);

  -- Enforce format-specific response validation without weakening objective checks
  if v_qfmt = 'objective' and nullif(trim(v_text), '') is not null then
    if not exists (
      select 1
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(v_q.options) = 'array' then v_q.options else '[]'::jsonb end
      ) as opt
      where upper(trim(coalesce(opt->>'id', opt->>'label', trim(both '"' from opt::text)))) = upper(trim(v_text))
    ) then
      raise exception 'Invalid objective answer option submitted.';
    end if;
  end if;

  insert into public.attempt_responses (
    attempt_id,
    scheduled_exam_id,
    candidate_id,
    user_id,
    institution_id,
    question_id,
    question_format,
    response_text,
    response_meta,
    created_at,
    updated_at
  ) values (
    v_attempt_id,
    case when v_manifest.attempt_id is null then v_exam.id else null end,
    v_cand.id,
    v_uid,
    v_inst_id,
    v_qid,
    v_qfmt,
    v_text,
    v_meta,
    now(),
    now()
  )
  on conflict (attempt_id, question_id) do update
  set
    response_text = excluded.response_text,
    response_meta = excluded.response_meta,
    question_format = excluded.question_format,
    updated_at = now()
  where public.attempt_responses.user_id = v_uid
    and public.attempt_responses.candidate_id = v_cand.id
    and public.attempt_responses.scheduled_exam_id is not distinct from excluded.scheduled_exam_id
  returning updated_at into v_saved_at;

  if v_saved_at is null then
    raise exception 'Unauthorised: cannot overwrite another candidate''s response.';
  end if;

  return jsonb_build_object(
    'success', true,
    'attemptId', v_attempt_id,
    'questionId', v_qid,
    'questionFormat', v_qfmt,
    'savedAt', v_saved_at
  );
end;
$$;

revoke all on function public.save_attempt_response(text, text, text, jsonb) from public, anon;
grant execute on function public.save_attempt_response(text, text, text, jsonb) to authenticated;

-- 6. Server-side response restoration RPC (verifies existence, ownership & active eligibility)
create or replace function public.get_attempt_responses(
  p_attempt_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_attempt_id text := nullif(trim(coalesce(p_attempt_id, '')), '');
  v_cand public.candidates%rowtype;
  v_manifest public.practice_attempt_manifests%rowtype;
  v_binding public.attempt_bindings%rowtype;
  v_exam public.scheduled_exams%rowtype;
  v_sched_exam_id text := null;
  v_responses jsonb := '{}'::jsonb;
  v_saved_at jsonb := '{}'::jsonb;
  v_other_owner boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required to load saved responses.';
  end if;
  if v_attempt_id is null then
    raise exception 'Attempt ID is required.';
  end if;

  select * into v_cand
  from public.candidates
  where user_id = v_uid
  limit 1;

  if not found then
    raise exception 'Authenticated candidate profile not found.';
  end if;

  -- Reject restoration for completed attempts already recorded in exam_history
  if exists (select 1 from public.exam_history eh where eh.id = v_attempt_id) then
    raise exception 'Attempt has already been completed and cannot be restored as active.';
  end if;

  -- Verify practice manifest if present
  select * into v_manifest
  from public.practice_attempt_manifests
  where attempt_id = v_attempt_id;

  if found then
    if v_manifest.user_id <> v_uid or v_manifest.candidate_id <> v_cand.id then
      raise exception 'Unauthorised: attempt does not belong to the authenticated candidate.';
    end if;
    if v_manifest.consumed_at is not null then
      raise exception 'Attempt has already been submitted.';
    end if;
    if v_manifest.expires_at is not null and v_manifest.expires_at <= now() then
      raise exception 'Practice attempt has expired.';
    end if;
  else
    -- Reject cross-candidate access to scheduled attempt_responses rows
    select exists (
      select 1 from public.attempt_responses r
      where r.attempt_id = v_attempt_id
        and (r.user_id <> v_uid or r.candidate_id <> v_cand.id)
    ) into v_other_owner;
    if v_other_owner then
      raise exception 'Unauthorised: attempt does not belong to the authenticated candidate.';
    end if;
    if not exists (
      select 1 from public.attempt_responses r
      where r.attempt_id = v_attempt_id
        and r.user_id = v_uid
        and r.candidate_id = v_cand.id
    ) then
      raise exception 'Attempt not found or not eligible for restoration.';
    end if;

    -- Verify authoritative attempt_bindings record (prevents cross-candidate & cross-exam restore)
    select * into v_binding
    from public.attempt_bindings
    where attempt_id = v_attempt_id;

    if found then
      if v_binding.user_id <> v_uid or v_binding.candidate_id <> v_cand.id or v_binding.attempt_type <> 'scheduled' then
        raise exception 'Unauthorised: attempt does not belong to the authenticated candidate.';
      end if;
      v_sched_exam_id := v_binding.scheduled_exam_id;
    else
      select r.scheduled_exam_id into v_sched_exam_id
      from public.attempt_responses r
      where r.attempt_id = v_attempt_id
        and r.user_id = v_uid
        and r.candidate_id = v_cand.id
        and r.scheduled_exam_id is not null
      limit 1;
    end if;

    if v_sched_exam_id is null then
      raise exception 'Scheduled attempt is missing its authoritative examination binding.';
    end if;

    select * into v_exam
    from public.scheduled_exams
    where id = v_sched_exam_id
      and status = 'active';

    if not found then
      raise exception 'Scheduled examination is no longer active.';
    end if;
    if v_exam.starts_at is not null and now() < v_exam.starts_at then
      raise exception 'Scheduled examination has not started yet.';
    end if;
    if v_exam.ends_at is not null and now() > (v_exam.ends_at + interval '2 minutes') then
      raise exception 'Scheduled examination window has expired.';
    end if;
    if v_exam.owner_type = 'institution' or v_exam.institution_id is not null then
      if exists (
        select 1
        from public.candidate_institution_enrollments e
        join public.institutions i on i.id = e.institution_id
        where e.candidate_id = v_cand.id
          and e.institution_id = v_exam.institution_id
          and e.status = 'active'
          and i.status = 'active'
      ) is not true then
        raise exception 'Unauthorised: active institution enrolment required to restore this examination.';
      end if;
    end if;
  end if;

  select
    coalesce(jsonb_object_agg(r.question_id, r.response_text), '{}'::jsonb),
    coalesce(jsonb_object_agg(r.question_id, r.updated_at), '{}'::jsonb)
  into v_responses, v_saved_at
  from public.attempt_responses r
  where r.attempt_id = v_attempt_id
    and r.user_id = v_uid
    and r.candidate_id = v_cand.id;

  return jsonb_build_object(
    'success', true,
    'attemptId', v_attempt_id,
    'responses', v_responses,
    'savedAtByQuestion', v_saved_at
  );
end;
$$;

revoke all on function public.get_attempt_responses(text) from public, anon;
grant execute on function public.get_attempt_responses(text) to authenticated;

-- 7. Update start_practice_attempt():
--    - Reject invalid p_question_format values
--    - Unified resolve_question_format() & resolve_question_marks() (preserves actual marks + marksIsFallback)
--    - Theory Practice: exactly 10 theory questions per subject (no silent objective substitution)
--    - WASSCE Objective: 50 objective questions per subject including English
--    - JAMB Objective: 60 English / 40 others (unchanged)
--    - Mixed ('both'/'all'/'mixed'): independent objective & theory sampling
create or replace function public.start_practice_attempt(
  p_candidate_id text default null,
  p_exam_type text default 'JAMB UTME',
  p_subjects jsonb default '["english","mathematics","physics","chemistry"]'::jsonb,
  p_selected_topics jsonb default '{}'::jsonb,
  p_question_format text default 'objective',
  p_exam_standard text default null,
  p_institution_id uuid default null,
  p_is_lie_practice boolean default false,
  p_lie_topic text default null,
  p_difficulty text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_inst_id uuid := null;
  v_allow_private boolean := false;
  v_attempt_id text;
  v_expires_at timestamptz := now() + interval '12 hours';
  v_subjects jsonb := '[]'::jsonb;
  v_sub_id text;
  v_qids_by_subj jsonb := '{}'::jsonb;
  v_formats_by_subj jsonb := '{}'::jsonb;
  v_questions_by_subj jsonb := '{}'::jsonb;
  v_sub_qids jsonb;
  v_sub_formats jsonb;
  v_sub_questions jsonb;
  v_topics text[];
  v_obj_limit integer;
  v_theory_limit integer;
  v_total_selected integer := 0;
  v_fmt text := lower(trim(coalesce(p_question_format, 'objective')));
  v_std text := nullif(upper(trim(coalesce(p_exam_standard, ''))), '');
  v_is_wassce boolean := false;
  v_diff text := nullif(lower(trim(coalesce(p_difficulty, ''))), '');
  v_obj_count integer := 0;
  v_theory_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required to start a practice examination.';
  end if;

  if v_fmt not in ('objective', 'theory', 'both', 'all', 'mixed') then
    raise exception 'Invalid question format "%". Allowed values: objective, theory, both.', v_fmt;
  end if;

  v_is_wassce := coalesce(v_std = 'WASSCE', false) or (upper(coalesce(p_exam_type, '')) like '%WASSCE%');

  if nullif(trim(coalesce(p_candidate_id, '')), '') is not null then
    select * into v_cand
    from public.candidates
    where id = trim(p_candidate_id)
      and user_id = v_uid
    limit 1;
  else
    select * into v_cand
    from public.candidates
    where user_id = v_uid
    limit 1;
  end if;

  if not found then
    raise exception 'Authenticated candidate profile not found.';
  end if;

  if p_subjects is null or pg_catalog.jsonb_typeof(p_subjects) <> 'array' then
    raise exception 'Subjects must be provided as a non-empty array.';
  end if;

  select coalesce(jsonb_agg(distinct trim(both '"' from elem::text)), '[]'::jsonb)
  into v_subjects
  from pg_catalog.jsonb_array_elements(p_subjects) as elem
  where pg_catalog.jsonb_typeof(elem) = 'string'
    and trim(both '"' from elem::text) <> '';

  if pg_catalog.jsonb_array_length(v_subjects) = 0 then
    raise exception 'At least one subject is required to start practice.';
  end if;

  v_inst_id := coalesce(p_institution_id, case when v_cand.candidate_type = 'institutional' then v_cand.institution_id else null end);
  if v_inst_id is not null then
    v_allow_private := exists (
      select 1
      from public.candidate_institution_enrollments e
      join public.institutions i on i.id = e.institution_id
      where e.candidate_id = v_cand.id
        and e.institution_id = v_inst_id
        and e.status = 'active'
        and i.status = 'active'
    );
    if not v_allow_private then
      if p_institution_id is not null then
        raise exception 'Unauthorised: candidate is not actively enrolled in the requested institution.';
      end if;
      v_inst_id := null;
    end if;
  end if;

  for v_sub_id in
    select trim(both '"' from elem::text)
    from pg_catalog.jsonb_array_elements(v_subjects) as elem
  loop
    -- WASSCE Objective = 50 across ALL subjects (including English).
    -- JAMB UTME Objective = 60 English / 40 others.
    v_obj_limit := case
      when coalesce(p_is_lie_practice, false) then 20
      when v_is_wassce then 50
      when lower(v_sub_id) = 'english' then 60
      else 40
    end;
    -- Theory Practice = 10 questions per selected subject (never silently substituted with objective).
    v_theory_limit := 10;

    v_topics := null;
    if coalesce(p_is_lie_practice, false) and nullif(trim(coalesce(p_lie_topic, '')), '') is not null then
      v_topics := array[trim(p_lie_topic)];
    elsif p_selected_topics is not null
      and pg_catalog.jsonb_typeof(p_selected_topics) = 'object'
      and pg_catalog.jsonb_typeof(p_selected_topics->v_sub_id) = 'array' then
      select array_agg(trim(both '"' from t::text))
      into v_topics
      from pg_catalog.jsonb_array_elements(p_selected_topics->v_sub_id) as t
      where pg_catalog.jsonb_typeof(t) = 'string'
        and trim(both '"' from t::text) <> '';
    end if;

    with eligible_raw as (
      select
        q.*,
        public.resolve_question_format(q.question_format, q.options) as resolved_format,
        public.resolve_question_marks(q.question_format, q.options) as resolved_marks,
        public.resolve_question_marks_is_fallback(q.options) as marks_is_fallback
      from public.questions q
      where q.status = 'active'
        and q.mock_only = false
        and lower(trim(q.subject)) = lower(trim(v_sub_id))
        and (
          (q.owner_type = 'platform' and q.visibility = 'platform_shared')
          or (
            v_allow_private
            and q.owner_type = 'institution'
            and q.institution_id = v_inst_id
            and q.visibility = 'institution_private'
          )
        )
    ),
    eligible as (
      select er.*
      from eligible_raw er
      where (
        (v_fmt = 'theory' and er.resolved_format = 'theory')
        or (v_fmt in ('both', 'all', 'mixed'))
        or (v_fmt = 'objective' and er.resolved_format = 'objective')
      )
    ),
    targeted as (
      select e.*
      from eligible e
      where (
        v_topics is null
        or array_length(v_topics, 1) is null
        or lower(trim(coalesce(e.topic, ''))) = any(
          select lower(trim(x)) from unnest(v_topics) as x
        )
      )
      and (
        v_std is null
        or (v_std = 'WASSCE' and upper(coalesce(e.exam_standard, '')) in ('WASSCE', 'ALL'))
        or (v_std = 'JAMB' and upper(coalesce(e.exam_standard, '')) <> 'WASSCE')
      )
      and (
        v_diff is null
        or v_diff = 'all'
        or lower(coalesce(e.difficulty, '')) = v_diff
      )
    ),
    pool as (
      select * from targeted
      union all
      select e.* from eligible e
      where not exists (select 1 from targeted)
    ),
    sampled_obj as (
      select *
      from pool
      where resolved_format = 'objective'
        and v_fmt <> 'theory'
      order by pg_catalog.random()
      limit v_obj_limit
    ),
    sampled_theory as (
      select *
      from pool
      where resolved_format = 'theory'
        and v_fmt in ('theory', 'both', 'all', 'mixed')
      order by pg_catalog.random()
      limit v_theory_limit
    ),
    sampled as (
      select *, 0 as section_order from sampled_obj
      union all
      select *, 1 as section_order from sampled_theory
    )
    select
      coalesce(jsonb_agg(s.id order by s.section_order), '[]'::jsonb),
      coalesce(jsonb_object_agg(s.id, s.resolved_format), '{}'::jsonb),
      coalesce(jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'subject', s.subject,
          'topic', s.topic,
          'subtopic', s.subtopic,
          'difficulty', s.difficulty,
          'question', s.question_text,
          'passage', s.passage,
          'options', s.options,
          'hint', s.hint,
          'year', s.year,
          'questionFormat', s.resolved_format,
          'marks', s.resolved_marks,
          'marksIsFallback', s.marks_is_fallback,
          'examStandard', s.exam_standard,
          'visibility', s.visibility
        )
        order by s.section_order
      ), '[]'::jsonb),
      count(*) filter (where s.resolved_format = 'objective'),
      count(*) filter (where s.resolved_format = 'theory')
    into v_sub_qids, v_sub_formats, v_sub_questions, v_obj_count, v_theory_count
    from sampled s;

    if not coalesce(p_is_lie_practice, false) then
      if v_fmt = 'theory' and v_theory_count < v_theory_limit then
        raise exception 'Insufficient active theory questions for subject "%" (requested %, found %).', v_sub_id, v_theory_limit, v_theory_count;
      end if;
      if v_fmt = 'objective' and v_obj_count < v_obj_limit then
        raise exception 'Insufficient active objective questions for subject "%" (requested %, found %).', v_sub_id, v_obj_limit, v_obj_count;
      end if;
      if v_fmt in ('both', 'all', 'mixed') and (v_obj_count < v_obj_limit or v_theory_count < v_theory_limit) then
        raise exception 'Insufficient active questions for mixed subject "%" (objective %/%, theory %/%).', v_sub_id, v_obj_count, v_obj_limit, v_theory_count, v_theory_limit;
      end if;
    end if;

    if pg_catalog.jsonb_array_length(v_sub_qids) > 0 then
      v_qids_by_subj := v_qids_by_subj || jsonb_build_object(v_sub_id, v_sub_qids);
      v_formats_by_subj := v_formats_by_subj || jsonb_build_object(v_sub_id, v_sub_formats);
      v_questions_by_subj := v_questions_by_subj || jsonb_build_object(v_sub_id, v_sub_questions);
      v_total_selected := v_total_selected + pg_catalog.jsonb_array_length(v_sub_qids);
    end if;
  end loop;

  if v_total_selected = 0 then
    raise exception 'No active practice questions are available for your selected configuration.';
  end if;

  v_attempt_id := 'prac-' || replace(pg_catalog.gen_random_uuid()::text, '-', '');

  insert into public.practice_attempt_manifests (
    attempt_id,
    candidate_id,
    user_id,
    institution_id,
    exam_type,
    subjects,
    question_ids_by_subject,
    config,
    expires_at
  ) values (
    v_attempt_id,
    v_cand.id,
    v_uid,
    v_inst_id,
    coalesce(nullif(trim(coalesce(p_exam_type, '')), ''), 'JAMB UTME'),
    v_subjects,
    v_qids_by_subj,
    jsonb_build_object(
      'questionFormat', v_fmt,
      'questionFormatsBySubject', v_formats_by_subj,
      'examStandard', v_std,
      'isLiePractice', coalesce(p_is_lie_practice, false),
      'lieTopic', p_lie_topic
    ),
    v_expires_at
  );

  return jsonb_build_object(
    'success', true,
    'attemptId', v_attempt_id,
    'candidateId', v_cand.id,
    'expiresAt', v_expires_at,
    'subjects', v_subjects,
    'questionIdsBySubject', v_qids_by_subj,
    'questionsBySubject', v_questions_by_subj
  );
end;
$$;

revoke all on function public.start_practice_attempt(text, text, jsonb, jsonb, text, text, uuid, boolean, text, text) from public, anon;
grant execute on function public.start_practice_attempt(text, text, jsonb, jsonb, text, text, uuid, boolean, text, text) to authenticated;

commit;
