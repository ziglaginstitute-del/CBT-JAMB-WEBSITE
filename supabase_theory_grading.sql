-- ============================================================================
-- PREPCBT — THEORY GRADING, HANDWRITTEN WORKINGS STORAGE & MIXED SCORING
-- Status: FOR REVIEW ONLY — Do NOT execute without explicit approval.
-- Adds:
--   1. Private storage bucket `theory-workings` + tenant-safe RLS policies
--   2. Theory-safe `submit_candidate_attempt()` (allows text/JSON theory answers)
--   3. `public.grade_theory_attempt(text, jsonb)` RPC for teacher/admin grading
-- ============================================================================

begin;

-- 1. Private Storage Bucket for Handwritten Theory Workings (5 MB limit)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'theory-workings',
  'theory-workings',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Theory workings candidate upload own" on storage.objects;
create policy "Theory workings candidate upload own"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'theory-workings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Theory workings candidate update own" on storage.objects;
create policy "Theory workings candidate update own"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'theory-workings'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'theory-workings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Theory workings candidate delete own" on storage.objects;
create policy "Theory workings candidate delete own"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'theory-workings'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Theory workings select scoped" on storage.objects;
create policy "Theory workings select scoped"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'theory-workings'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_platform_admin()
      or public.is_admin()
      or exists (
        select 1
        from public.candidates c
        where c.user_id::text = (storage.foldername(name))[1]
          and c.institution_id is not null
          and public.has_institution_role(c.institution_id, array['owner', 'admin', 'exam_officer'])
      )
    )
  );

-- 2. Theory-safe submit_candidate_attempt() (preserves exact signature & Stage 1B checks)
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
  v_objective_questions integer := 0;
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
  v_explanations jsonb := '{}'::jsonb;
  v_question_snapshots jsonb := '{}'::jsonb;
  v_official_result jsonb;
  v_exam_cfg jsonb := '{}'::jsonb;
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

  select * into v_existing_eh
  from public.exam_history eh
  where eh.id = trim(p_attempt_id);

  if found then
    if v_existing_eh.candidate_id <> v_cand.id then
      raise exception 'Attempt ID already belongs to another candidate.';
    end if;
    v_released := coalesce(v_existing_eh.results_released, not v_is_scheduled);
    if v_released and not v_is_scheduled then
      select
        coalesce(jsonb_object_agg(q.id, q.correct_option), '{}'::jsonb),
        coalesce(jsonb_object_agg(q.id, coalesce(q.explanation, '')), '{}'::jsonb)
      into v_correct_options, v_explanations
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
      'maxScore', case when v_released then v_existing_eh.max_score else null end,
      'percentage', case when v_released then v_existing_eh.percentage else null end,
      'subjectScores', case when v_released then v_existing_eh.subject_scores else null end,
      'correctOptions', case when v_released and not v_is_scheduled then v_correct_options else null end,
      'explanations', case when v_released and not v_is_scheduled then v_explanations else null end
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

    select * into v_existing_eh
    from public.exam_history eh
    where eh.id = trim(p_attempt_id);

    if found then
      if v_existing_eh.candidate_id <> v_cand.id then
        raise exception 'Attempt ID already belongs to another candidate.';
      end if;
      v_released := coalesce(v_existing_eh.results_released, true);
      if v_released then
        select
          coalesce(jsonb_object_agg(q.id, q.correct_option), '{}'::jsonb),
          coalesce(jsonb_object_agg(q.id, coalesce(q.explanation, '')), '{}'::jsonb)
        into v_correct_options, v_explanations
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
        'maxScore', case when v_released then v_existing_eh.max_score else null end,
        'percentage', case when v_released then v_existing_eh.percentage else null end,
        'subjectScores', case when v_released then v_existing_eh.subject_scores else null end,
        'correctOptions', case when v_released and not v_is_scheduled then v_correct_options else null end,
        'explanations', case when v_released and not v_is_scheduled then v_explanations else null end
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

  -- Skip option-key validation for theory questions (they accept free-form workings/JSON)
  select r.val into v_bad_opt
  from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
  join public.questions q on q.id = r.qid
  where nullif(trim(coalesce(r.val, '')), '') is not null
    and coalesce(q.question_format, 'objective') <> 'theory'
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
    count(*) filter (
      where coalesce(q.question_format, 'objective') <> 'theory'
        and upper(trim(r.val)) = upper(trim(q.correct_option))
    )
  into v_attempted_count, v_correct_count
  from pg_catalog.jsonb_each_text(v_responses) as r(qid, val)
  join public.questions q on q.id = r.qid
  where nullif(trim(coalesce(r.val, '')), '') is not null;

  if v_is_scheduled then
    select count(*) filter (where coalesce(q.question_format, 'objective') <> 'theory')
    into v_objective_questions
    from public.questions q
    where q.id = any(v_allowed_qids);

    select coalesce(jsonb_object_agg(
      subj,
      jsonb_build_object(
        'correct', corr_cnt,
        'attempted', att_cnt,
        'total', obj_cnt,
        'score', case when obj_cnt > 0 then round((corr_cnt::numeric / obj_cnt) * 100) else 0 end,
        'percentage', case when obj_cnt > 0 then round((corr_cnt::numeric / obj_cnt) * 100, 2) else 0 end
      ) || case
        when theory_cnt > 0 then jsonb_build_object(
          'theoryCount', theory_cnt,
          'theoryAnswered', theory_att_cnt,
          'pendingTheoryReview', true
        )
        else '{}'::jsonb
      end
    ), '{}'::jsonb)
    into v_computed_subjects
    from (
      select
        q.subject as subj,
        count(*) filter (where coalesce(q.question_format, 'objective') <> 'theory') as obj_cnt,
        count(*) filter (
          where coalesce(q.question_format, 'objective') <> 'theory'
            and nullif(trim(coalesce(v_responses->>q.id, '')), '') is not null
        ) as att_cnt,
        count(*) filter (
          where coalesce(q.question_format, 'objective') <> 'theory'
            and upper(trim(coalesce(v_responses->>q.id, ''))) = upper(trim(q.correct_option))
        ) as corr_cnt,
        count(*) filter (where q.question_format = 'theory') as theory_cnt,
        count(*) filter (
          where q.question_format = 'theory'
            and nullif(trim(coalesce(v_responses->>q.id, '')), '') is not null
        ) as theory_att_cnt
      from public.questions q
      where q.id = any(v_allowed_qids)
      group by q.subject
    ) s;

    if coalesce(v_objective_questions, 0) > 0 then
      v_computed_pct := round((v_correct_count::numeric / v_objective_questions) * 100, 2);
      v_computed_score := round((v_correct_count::numeric / v_objective_questions) * v_computed_max);
    else
      v_computed_pct := 0;
      v_computed_score := 0;
    end if;

    select coalesce(jsonb_object_agg(subj, q_arr), '{}'::jsonb)
    into v_question_snapshots
    from (
      select
        q.subject as subj,
        jsonb_agg(
          jsonb_build_object(
            'id', q.id,
            'subject', q.subject,
            'topic', q.topic,
            'subtopic', q.subtopic,
            'difficulty', q.difficulty,
            'question', q.question_text,
            'passage', q.passage,
            'options', q.options,
            'correctOption', q.correct_option,
            'explanation', coalesce(q.explanation, ''),
            'hint', q.hint,
            'year', q.year,
            'questionFormat', coalesce(q.question_format, 'objective')
          )
        ) as q_arr
      from public.questions q
      where q.id = any(v_allowed_qids)
      group by q.subject
    ) qs;
  else
    select
      coalesce(jsonb_object_agg(
        subj,
        jsonb_build_object(
          'correct', corr_cnt,
          'attempted', att_cnt,
          'total', obj_cnt,
          'score', case when obj_cnt > 0 then round((corr_cnt::numeric / obj_cnt) * 100) else 0 end,
          'percentage', case when obj_cnt > 0 then round((corr_cnt::numeric / obj_cnt) * 100, 2) else 0 end
        ) || case
          when theory_cnt > 0 then jsonb_build_object(
            'theoryCount', theory_cnt,
            'theoryAnswered', theory_att_cnt,
            'pendingTheoryReview', true
          )
          else '{}'::jsonb
        end
      ), '{}'::jsonb),
      count(*),
      coalesce(sum(case when obj_cnt > 0 then round((corr_cnt::numeric / obj_cnt) * 100) else 0 end)::integer, 0)
    into v_computed_subjects, v_subject_count, v_sum_subject_scores
    from (
      select
        trim(both '"' from subj_elem::text) as subj,
        count(q.id) filter (where coalesce(q.question_format, 'objective') <> 'theory') as obj_cnt,
        count(q.id) filter (
          where coalesce(q.question_format, 'objective') <> 'theory'
            and nullif(trim(coalesce(v_responses->>q.id, '')), '') is not null
        ) as att_cnt,
        count(q.id) filter (
          where coalesce(q.question_format, 'objective') <> 'theory'
            and upper(trim(coalesce(v_responses->>q.id, ''))) = upper(trim(q.correct_option))
        ) as corr_cnt,
        count(q.id) filter (where q.question_format = 'theory') as theory_cnt,
        count(q.id) filter (
          where q.question_format = 'theory'
            and nullif(trim(coalesce(v_responses->>q.id, '')), '') is not null
        ) as theory_att_cnt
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

    select count(*) filter (where coalesce(q.question_format, 'objective') <> 'theory')
    into v_objective_questions
    from public.questions q
    where q.id = any(v_presented_qids);

    v_computed_max := greatest(1, v_subject_count) * 100;
    if v_subject_count <= 1 then
      v_computed_pct := round((v_correct_count::numeric / greatest(v_objective_questions, 1)) * 100, 2);
      v_computed_score := round(v_computed_pct)::integer;
    else
      v_computed_score := v_sum_subject_scores;
      v_computed_pct := round((v_computed_score::numeric / v_computed_max) * 100, 2);
    end if;

    select
      coalesce(jsonb_object_agg(q.id, q.correct_option), '{}'::jsonb),
      coalesce(jsonb_object_agg(q.id, coalesce(q.explanation, '')), '{}'::jsonb)
    into v_correct_options, v_explanations
    from public.questions q
    where q.id = any(v_presented_qids);

    update public.practice_attempt_manifests
    set consumed_at = now()
    where attempt_id = v_manifest.attempt_id;
  end if;

  v_exam_cfg := jsonb_build_object(
    'resultsReleased', v_released,
    'isLiePractice', coalesce((p_exam_result->>'isLiePractice')::boolean, (v_manifest.config->>'isLiePractice')::boolean, false),
    'lieTopic', coalesce(p_exam_result->>'lieTopic', v_manifest.config->>'lieTopic'),
    'responses', case when v_is_scheduled then v_responses else '{}'::jsonb end,
    'questionSnapshots', case when v_is_scheduled then coalesce(v_question_snapshots, '{}'::jsonb) else 'null'::jsonb end
  );

  v_official_result := jsonb_build_object(
    'attemptId', trim(p_attempt_id),
    'scheduledExamId', nullif(trim(coalesce(p_scheduled_exam_id, '')), ''),
    'examType', coalesce(v_exam.exam_type, p_exam_type),
    'totalScore', case when v_released then v_computed_score else null end,
    'maxScore', case when v_released then v_computed_max else null end,
    'percentage', case when v_released then v_computed_pct else null end,
    'subjectScores', case when v_released then v_computed_subjects else null end,
    'totalQuestions', v_total_exam_questions,
    'attemptedCount', v_attempted_count,
    'correctCount', case when v_released then v_correct_count else null end,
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
    score, max_score, percentage, time_spent_seconds, subject_scores, exam_config, results_released
  ) values (
    trim(p_attempt_id), v_uid, v_cand.id, v_inst_id, nullif(trim(coalesce(p_scheduled_exam_id, '')), ''),
    coalesce(v_exam.exam_type, p_exam_type),
    v_computed_score, v_computed_max, v_computed_pct, greatest(0, coalesce(p_time_spent_seconds, 0)),
    v_computed_subjects, v_exam_cfg, v_released
  )
  on conflict (id) do nothing;

  return jsonb_build_object(
    'success', true,
    'status', 'Completed',
    'resultsReleased', v_released,
    'totalScore', case when v_released then v_computed_score else null end,
    'maxScore', case when v_released then v_computed_max else null end,
    'percentage', case when v_released then v_computed_pct else null end,
    'subjectScores', case when v_released then v_computed_subjects else null end,
    'correctOptions', case when v_released and not v_is_scheduled then v_correct_options else null end,
    'explanations', case when v_released and not v_is_scheduled then v_explanations else null end
  );
end;
$$;

-- 3. Teacher/Admin Theory Grading RPC (supports manual & AI-assisted grades)
create or replace function public.grade_theory_attempt(
  p_attempt_id text,
  p_theory_grades jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_eh public.exam_history%rowtype;
  v_exam public.scheduled_exams%rowtype;
  v_inst_id uuid := null;
  v_is_institution boolean := false;
  v_snapshots jsonb;
  v_subj_key text;
  v_subj_qs jsonb;
  v_q jsonb;
  v_qid text;
  v_grade jsonb;
  v_awarded numeric;
  v_qmax numeric;
  v_subj_obj_correct numeric := 0;
  v_subj_obj_total numeric := 0;
  v_subj_theory_awarded numeric := 0;
  v_subj_theory_max numeric := 0;
  v_total_raw_awarded numeric := 0;
  v_total_raw_max numeric := 0;
  v_subj_pct numeric;
  v_new_subjects jsonb := '{}'::jsonb;
  v_existing_subj jsonb;
  v_new_total_score integer := 0;
  v_new_max_score integer := 0;
  v_new_pct numeric(5,2) := 0;
  v_sanitized_grades jsonb := '{}'::jsonb;
  v_new_cfg jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required to grade theory responses.';
  end if;

  if nullif(trim(coalesce(p_attempt_id, '')), '') is null then
    raise exception 'Attempt ID is required.';
  end if;

  if p_theory_grades is null or pg_catalog.jsonb_typeof(p_theory_grades) <> 'object' then
    raise exception 'Theory grades payload must be a JSON object.';
  end if;

  select * into v_eh
  from public.exam_history
  where id = trim(p_attempt_id)
  for update;

  if not found then
    raise exception 'Examination attempt not found.';
  end if;

  if v_eh.scheduled_exam_id is not null then
    select * into v_exam
    from public.scheduled_exams
    where id = v_eh.scheduled_exam_id;

    if found then
      v_inst_id := v_exam.institution_id;
      v_is_institution := (
        v_exam.institution_id is not null
        or v_exam.owner_type = 'institution'
        or v_exam.visibility = 'institution_private'
      );
    end if;
  else
    v_inst_id := v_eh.institution_id;
    v_is_institution := (v_eh.institution_id is not null);
  end if;

  if v_is_institution then
    if v_inst_id is null then
      raise exception 'Institutional attempt is missing institution identifier.';
    end if;
    if (
      public.is_platform_admin()
      or public.has_institution_role(v_inst_id, array['owner', 'admin', 'exam_officer'])
    ) is not true then
      raise exception 'Unauthorised: institution administrator privileges required.';
    end if;
  else
    if (public.is_platform_admin() or public.is_admin()) is not true then
      raise exception 'Unauthorised: platform administrator privileges required.';
    end if;
  end if;

  v_snapshots := coalesce(v_eh.exam_config->'questionSnapshots', '{}'::jsonb);

  -- Iterate subjects in snapshots (or existing subject_scores) to recalculate objective + theory totals
  for v_subj_key, v_subj_qs in select key, value from pg_catalog.jsonb_each(v_snapshots) loop
    v_existing_subj := coalesce(v_eh.subject_scores->v_subj_key, '{}'::jsonb);
    v_subj_obj_correct := coalesce((v_existing_subj->>'correct')::numeric, 0);
    v_subj_obj_total := coalesce((v_existing_subj->>'total')::numeric, 0);
    v_subj_theory_awarded := 0;
    v_subj_theory_max := 0;

    if pg_catalog.jsonb_typeof(v_subj_qs) = 'array' then
      for v_q in select elem from pg_catalog.jsonb_array_elements(v_subj_qs) as t(elem) loop
        if coalesce(v_q->>'questionFormat', 'objective') = 'theory' then
          v_qid := v_q->>'id';
          v_grade := p_theory_grades->v_qid;
          v_qmax := coalesce(nullif((v_grade->>'maxMarks')::numeric, 0), nullif((v_q->>'marks')::numeric, 0), 10);
          if v_qmax <= 0 then
            raise exception 'Invalid maxMarks for theory question %.', v_qid;
          end if;

          if v_grade is not null and pg_catalog.jsonb_typeof(v_grade) = 'object' then
            v_awarded := coalesce((v_grade->>'awardedMarks')::numeric, 0);
            if v_awarded < 0 or v_awarded > v_qmax then
              raise exception 'Awarded marks (%) out of range [0, %] for question %.', v_awarded, v_qmax, v_qid;
            end if;
            v_sanitized_grades := v_sanitized_grades || jsonb_build_object(
              v_qid,
              jsonb_build_object(
                'awardedMarks', v_awarded,
                'maxMarks', v_qmax,
                'feedback', coalesce(v_grade->>'feedback', ''),
                'gradedByAi', coalesce((v_grade->>'gradedByAi')::boolean, false),
                'gradedAt', now(),
                'gradedBy', v_uid
              )
            );
          else
            v_awarded := 0;
          end if;

          v_subj_theory_awarded := v_subj_theory_awarded + v_awarded;
          v_subj_theory_max := v_subj_theory_max + v_qmax;
        end if;
      end loop;
    end if;

    v_total_raw_awarded := v_total_raw_awarded + v_subj_obj_correct + v_subj_theory_awarded;
    v_total_raw_max := v_total_raw_max + v_subj_obj_total + v_subj_theory_max;

    if (v_subj_obj_total + v_subj_theory_max) > 0 then
      v_subj_pct := round(((v_subj_obj_correct + v_subj_theory_awarded) / (v_subj_obj_total + v_subj_theory_max)) * 100, 2);
    else
      v_subj_pct := 0;
    end if;

    v_new_subjects := v_new_subjects || jsonb_build_object(
      v_subj_key,
      v_existing_subj || jsonb_build_object(
        'theoryAwarded', v_subj_theory_awarded,
        'theoryMax', v_subj_theory_max,
        'pendingTheoryReview', false,
        'score', round(v_subj_pct),
        'percentage', v_subj_pct
      )
    );
  end loop;

  if v_total_raw_max > 0 then
    v_new_pct := round((v_total_raw_awarded / v_total_raw_max) * 100, 2);
  else
    v_new_pct := 0;
  end if;

  if coalesce(v_eh.max_score, 0) > 0 and v_eh.scheduled_exam_id is not null
     and coalesce(v_exam.marking_config->>'mode', '') = 'scaled' then
    v_new_max_score := v_eh.max_score;
    v_new_total_score := round((v_new_pct / 100.0) * v_new_max_score);
  else
    v_new_max_score := greatest(1, round(v_total_raw_max)::integer);
    v_new_total_score := round(v_total_raw_awarded)::integer;
  end if;

  v_new_cfg := coalesce(v_eh.exam_config, '{}'::jsonb) || jsonb_build_object(
    'theoryGrades', v_sanitized_grades,
    'theoryGradedAt', now(),
    'theoryGradedBy', v_uid
  );

  update public.exam_history
  set
    score = v_new_total_score,
    max_score = v_new_max_score,
    percentage = v_new_pct,
    subject_scores = v_new_subjects,
    exam_config = v_new_cfg
  where id = v_eh.id;

  if coalesce(v_eh.results_released, false) then
    update public.candidates c
    set
      exam_result = coalesce(c.exam_result, '{}'::jsonb) || jsonb_build_object(
        'totalScore', v_new_total_score,
        'maxScore', v_new_max_score,
        'percentage', v_new_pct,
        'subjectScores', v_new_subjects
      ),
      updated_at = now()
    where c.id = v_eh.candidate_id
      and c.exam_result->>'attemptId' = v_eh.id;
  end if;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, actor_role, event_type, details
  ) values (
    v_inst_id,
    v_eh.candidate_id,
    v_uid,
    'admin',
    'theory_attempt_graded',
    jsonb_build_object(
      'attemptId', v_eh.id,
      'scheduledExamId', v_eh.scheduled_exam_id,
      'score', v_new_total_score,
      'maxScore', v_new_max_score,
      'percentage', v_new_pct
    )
  );

  return jsonb_build_object(
    'success', true,
    'attemptId', v_eh.id,
    'totalScore', v_new_total_score,
    'maxScore', v_new_max_score,
    'percentage', v_new_pct,
    'subjectScores', v_new_subjects,
    'theoryGrades', v_sanitized_grades
  );
end;
$$;

revoke all on function public.grade_theory_attempt(text, jsonb) from public, anon;
grant execute on function public.grade_theory_attempt(text, jsonb) to authenticated;

commit;

-- ============================================================================
-- ROLLBACK (manual if needed):
-- begin;
--   drop function if exists public.grade_theory_attempt(text, jsonb);
--   drop policy if exists "Theory workings select scoped" on storage.objects;
--   drop policy if exists "Theory workings candidate delete own" on storage.objects;
--   drop policy if exists "Theory workings candidate update own" on storage.objects;
--   drop policy if exists "Theory workings candidate upload own" on storage.objects;
-- commit;
-- ============================================================================
