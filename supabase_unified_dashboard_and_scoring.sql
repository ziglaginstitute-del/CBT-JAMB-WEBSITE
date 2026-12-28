-- ============================================================================
-- PREPCBT — SERVER-AUTHORITATIVE PRACTICE ATTEMPT MANIFEST & SCORING MIGRATION
-- Status: FOR REVIEW ONLY — Do NOT execute without explicit approval.
-- Preserves:
--   - Exact submit_candidate_attempt() signature, return type, SECURITY DEFINER
--   - All Stage 1B candidate/institution/enrolment/question/option checks
--   - Scheduled examination marking_config validation
--   - Existing RLS policies on exam_history, candidates, questions, scheduled_exams
--   - Historical exam_history rows (no updates or backfills)
-- ============================================================================

begin;

-- Ensure optional question metadata columns exist on public.questions before referencing them
alter table public.questions
  add column if not exists question_format text default 'objective',
  add column if not exists exam_standard text default 'ALL';

-- 1. Server-authoritative practice attempt manifest table
create table if not exists public.practice_attempt_manifests (
  attempt_id text primary key,
  candidate_id text not null references public.candidates(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  institution_id uuid references public.institutions(id) on delete set null,
  exam_type text not null default 'JAMB UTME',
  subjects jsonb not null,
  question_ids_by_subject jsonb not null,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '12 hours'),
  consumed_at timestamptz
);

create index if not exists idx_practice_manifests_cand_user
  on public.practice_attempt_manifests(candidate_id, user_id, created_at desc);

create index if not exists idx_practice_manifests_expires
  on public.practice_attempt_manifests(expires_at)
  where consumed_at is null;

alter table public.practice_attempt_manifests enable row level security;
revoke all on table public.practice_attempt_manifests from public, anon, authenticated;

-- 2. Server-authoritative practice start RPC (returns questions WITHOUT correct_option)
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
  v_questions_by_subj jsonb := '{}'::jsonb;
  v_sub_qids jsonb;
  v_sub_questions jsonb;
  v_topics text[];
  v_limit integer;
  v_total_selected integer := 0;
  v_fmt text := lower(trim(coalesce(p_question_format, 'objective')));
  v_std text := nullif(upper(trim(coalesce(p_exam_standard, ''))), '');
  v_diff text := nullif(lower(trim(coalesce(p_difficulty, ''))), '');
begin
  if v_uid is null then
    raise exception 'Authentication required to start a practice examination.';
  end if;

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
    v_limit := case
      when coalesce(p_is_lie_practice, false) then 20
      when lower(v_sub_id) = 'english' then 60
      else 40
    end;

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

    with eligible as (
      select q.*
      from public.questions q
      where q.status = 'active'
        and q.mock_only = false
        and q.subject = v_sub_id
        and (
          (v_fmt = 'theory' and q.question_format = 'theory')
          or (v_fmt <> 'theory' and coalesce(q.question_format, 'objective') = 'objective')
        )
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
    targeted as (
      select e.*
      from eligible e
      where (
        v_topics is null
        or array_length(v_topics, 1) is null
        or trim(coalesce(e.topic, '')) = any(v_topics)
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
    sampled as (
      select *
      from pool
      order by pg_catalog.random()
      limit v_limit
    )
    select
      coalesce(jsonb_agg(s.id), '[]'::jsonb),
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
          'questionFormat', coalesce(s.question_format, 'objective'),
          'examStandard', s.exam_standard,
          'visibility', s.visibility
        )
      ), '[]'::jsonb)
    into v_sub_qids, v_sub_questions
    from sampled s;

    if pg_catalog.jsonb_array_length(v_sub_qids) > 0 then
      v_qids_by_subj := v_qids_by_subj || jsonb_build_object(v_sub_id, v_sub_qids);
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

-- 3. Authoritative submission RPC enforcing stored practice_attempt_manifests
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
  v_manifest public.practice_attempt_manifests%rowtype;
  v_is_scheduled boolean := (p_scheduled_exam_id is not null and trim(p_scheduled_exam_id) <> '');
  v_released boolean := not v_is_scheduled;
  v_inst_id uuid := null;
  v_existing_eh public.exam_history%rowtype;
  v_responses jsonb := coalesce(p_exam_result->'responses', p_exam_result->'answers', '{}'::jsonb);
  v_presented_qids text[] := null;
  v_allowed_qids text[] := null;
  v_total_exam_questions integer := 0;
  v_attempted_count integer := 0;
  v_correct_count integer := 0;
  v_subject_count integer := 0;
  v_sum_subject_scores integer := 0;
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
  v_correct_options jsonb := '{}'::jsonb;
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

  if v_responses is not null and pg_catalog.jsonb_typeof(v_responses) <> 'object' then
    raise exception 'Malformed responses payload.';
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

  -- Idempotency check BEFORE manifest consumption check so duplicate submissions return existing result
  select * into v_existing_eh
  from public.exam_history eh
  where eh.id = trim(p_attempt_id);

  if found then
    if v_existing_eh.candidate_id <> v_cand.id then
      raise exception 'Attempt ID already belongs to another candidate.';
    end if;
    if v_released and not v_is_scheduled then
      select coalesce(jsonb_object_agg(q.id, q.correct_option), '{}'::jsonb)
      into v_correct_options
      from public.questions q
      where q.id in (
        select trim(both '"' from qid_elem::text)
        from public.practice_attempt_manifests pm,
             pg_catalog.jsonb_each(coalesce(pm.question_ids_by_subject, '{}'::jsonb)) as subj(k, arr),
             pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(arr) = 'array' then arr else '[]'::jsonb end) as qid_elem
        where pm.attempt_id = trim(p_attempt_id)
          and pm.candidate_id = v_cand.id
      );
    end if;
    return jsonb_build_object(
      'success', true,
      'status', 'Completed',
      'resultsReleased', v_released,
      'idempotent', true,
      'totalScore', case when v_released then v_existing_eh.score else null end,
      'maxScore', v_existing_eh.max_score,
      'percentage', case when v_released then v_existing_eh.percentage else null end,
      'subjectScores', case when v_released then v_existing_eh.subject_scores else null end,
      'correctOptions', case when v_released and not v_is_scheduled then v_correct_options else null end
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
      case when v_marks_per_q is not null then v_total_exam_questions * v_marks_per_q else null end
    );

    if v_computed_max is null or v_computed_max <= 0 then
      raise exception 'Scheduled examination is missing a valid marking configuration.';
    end if;
  else
    -- Practice examination: lock and enforce authoritative server-side manifest
    select * into v_manifest
    from public.practice_attempt_manifests
    where attempt_id = trim(p_attempt_id)
    for update;

    if not found then
      raise exception 'Practice attempt manifest not found. Please start a new practice session.';
    end if;

    if v_manifest.candidate_id <> v_cand.id or v_manifest.user_id <> v_uid then
      raise exception 'Unauthorised: practice manifest does not belong to the authenticated candidate.';
    end if;

    -- Recheck exam_history AFTER locking manifest row to handle concurrent submissions idempotently
    select * into v_existing_eh
    from public.exam_history eh
    where eh.id = trim(p_attempt_id);

    if found then
      if v_existing_eh.candidate_id <> v_cand.id then
        raise exception 'Attempt ID already belongs to another candidate.';
      end if;
      if v_released then
        select coalesce(jsonb_object_agg(q.id, q.correct_option), '{}'::jsonb)
        into v_correct_options
        from public.questions q
        where q.id in (
          select trim(both '"' from qid_elem::text)
          from pg_catalog.jsonb_each(coalesce(v_manifest.question_ids_by_subject, '{}'::jsonb)) as subj(k, arr),
               pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(arr) = 'array' then arr else '[]'::jsonb end) as qid_elem
        );
      end if;
      return jsonb_build_object(
        'success', true,
        'status', 'Completed',
        'resultsReleased', v_released,
        'idempotent', true,
        'totalScore', case when v_released then v_existing_eh.score else null end,
        'maxScore', v_existing_eh.max_score,
        'percentage', case when v_released then v_existing_eh.percentage else null end,
        'subjectScores', case when v_released then v_existing_eh.subject_scores else null end,
        'correctOptions', case when v_released then v_correct_options else null end
      );
    end if;

    if v_manifest.consumed_at is not null then
      raise exception 'This practice attempt has already been submitted.';
    end if;

    if v_manifest.expires_at <= now() then
      raise exception 'Practice attempt manifest has expired. Please start a new practice session.';
    end if;

    v_inst_id := coalesce(v_manifest.institution_id, v_cand.institution_id);
    v_marking_rule := 'practice_normalized_100_per_subject';

    select array_agg(distinct trim(both '"' from elem::text))
    into v_presented_qids
    from pg_catalog.jsonb_each(coalesce(v_manifest.question_ids_by_subject, '{}'::jsonb)) as subj(k, arr),
         pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(arr) = 'array' then arr else '[]'::jsonb end) as elem
    where trim(both '"' from elem::text) <> '';

    v_total_exam_questions := coalesce(array_length(v_presented_qids, 1), 0);
    if v_total_exam_questions = 0 then
      raise exception 'Practice attempt manifest contains no valid questions.';
    end if;
  end if;

  -- Validate every submitted answer's question ID against the authoritative pool
  select r.qid into v_bad_qid
  from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
  where nullif(trim(coalesce(r.val, '')), '') is not null
    and (
      (v_is_scheduled and (v_allowed_qids is null or not (r.qid = any(v_allowed_qids))))
      or (not v_is_scheduled and (v_presented_qids is null or not (r.qid = any(v_presented_qids))))
      or not exists (
        select 1 from public.questions q
        where q.id = r.qid
          and q.status = 'active'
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

  if v_is_scheduled then
    select coalesce(jsonb_object_agg(
      subj,
      jsonb_build_object(
        'correct', corr_cnt,
        'attempted', att_cnt,
        'total', total_cnt,
        'score', round((corr_cnt::numeric / greatest(total_cnt, 1)) * 100),
        'percentage', round((corr_cnt::numeric / greatest(total_cnt, 1)) * 100, 2)
      )
    ), '{}'::jsonb)
    into v_computed_subjects
    from (
      select
        q.subject as subj,
        count(*) as total_cnt,
        count(*) filter (where nullif(trim(coalesce(v_responses->>q.id, '')), '') is not null) as att_cnt,
        count(*) filter (where upper(trim(coalesce(v_responses->>q.id, ''))) = upper(trim(q.correct_option))) as corr_cnt
      from public.questions q
      where q.id = any(v_allowed_qids)
      group by q.subject
    ) s;

    v_computed_pct := round((v_correct_count::numeric / v_total_exam_questions) * 100, 2);
    v_computed_score := round((v_correct_count::numeric / v_total_exam_questions) * v_computed_max);
  else
    -- Practice: derive subject count & denominators strictly from v_manifest (includes unattempted subjects)
    select
      coalesce(jsonb_object_agg(
        subj,
        jsonb_build_object(
          'correct', corr_cnt,
          'attempted', att_cnt,
          'total', total_cnt,
          'score', case when total_cnt > 0 then round((corr_cnt::numeric / total_cnt) * 100) else 0 end,
          'percentage', case when total_cnt > 0 then round((corr_cnt::numeric / total_cnt) * 100, 2) else 0 end
        )
      ), '{}'::jsonb),
      count(*),
      coalesce(sum(case when total_cnt > 0 then round((corr_cnt::numeric / total_cnt) * 100) else 0 end)::integer, 0)
    into v_computed_subjects, v_subject_count, v_sum_subject_scores
    from (
      select
        trim(both '"' from subj_elem::text) as subj,
        count(q.id) as total_cnt,
        count(q.id) filter (where nullif(trim(coalesce(v_responses->>q.id, '')), '') is not null) as att_cnt,
        count(q.id) filter (where upper(trim(coalesce(v_responses->>q.id, ''))) = upper(trim(q.correct_option))) as corr_cnt
      from pg_catalog.jsonb_array_elements(v_manifest.subjects) as subj_elem
      left join lateral (
        select trim(both '"' from qid_elem::text) as qid
        from pg_catalog.jsonb_array_elements(
          case
            when pg_catalog.jsonb_typeof(v_manifest.question_ids_by_subject->trim(both '"' from subj_elem::text)) = 'array'
            then v_manifest.question_ids_by_subject->trim(both '"' from subj_elem::text)
            else '[]'::jsonb
          end
        ) as qid_elem
      ) mq on true
      left join public.questions q on q.id = mq.qid
      group by trim(both '"' from subj_elem::text)
    ) s;

    v_computed_max := greatest(1, v_subject_count) * 100;
    if v_subject_count <= 1 then
      v_computed_pct := round((v_correct_count::numeric / greatest(v_total_exam_questions, 1)) * 100, 2);
      v_computed_score := round(v_computed_pct)::integer;
    else
      v_computed_score := v_sum_subject_scores;
      v_computed_pct := round((v_computed_score::numeric / v_computed_max) * 100, 2);
    end if;

    -- Provide post-submission answer keys ONLY after manifest is validated
    select coalesce(jsonb_object_agg(q.id, q.correct_option), '{}'::jsonb)
    into v_correct_options
    from public.questions q
    where q.id = any(v_presented_qids);

    -- Atomically consume the manifest
    update public.practice_attempt_manifests
    set consumed_at = now()
    where attempt_id = v_manifest.attempt_id;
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
    'subjectScores', case when v_released then v_computed_subjects else null end,
    'correctOptions', case when v_released and not v_is_scheduled then v_correct_options else null end
  );
end;
$$;

revoke all on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) from public;
revoke all on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) from anon;
grant execute on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) to authenticated;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (read-only)
-- ============================================================================
-- select pg_get_functiondef('public.start_practice_attempt(text,text,jsonb,jsonb,text,text,uuid,boolean,text,text)'::regprocedure);
-- select pg_get_functiondef('public.submit_candidate_attempt(text,text,text,text,integer,integer,numeric,integer,jsonb,jsonb)'::regprocedure);
-- select tablename, rowsecurity from pg_tables where schemaname = 'public' and tablename = 'practice_attempt_manifests';

-- ============================================================================
-- ROLLBACK INSTRUCTIONS
-- ============================================================================
-- begin;
-- drop function if exists public.start_practice_attempt(text, text, jsonb, jsonb, text, text, uuid, boolean, text, text);
-- -- Re-execute original submit_candidate_attempt() from supabase_stage1b_security_remediation.sql (lines 1619-1956)
-- drop table if exists public.practice_attempt_manifests;
-- commit;
