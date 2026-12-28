-- ============================================================================
-- PREPCBT — ADMINISTRATOR RESULT APPROVAL, RLS HARDENING & POST-RELEASE REVIEW
-- Status: FOR REVIEW ONLY — Do NOT execute without explicit approval.
-- Preserves:
--   - Existing questions, candidates, scheduled_exams, exam_history tables
--   - Historical exam_history rows & existing school authentication
--   - Exact submit_candidate_attempt() signature & Stage 1B validations
-- ============================================================================

begin;

-- 1. Add authoritative release & audit columns to public.exam_history
alter table public.exam_history
  add column if not exists results_released boolean not null default true,
  add column if not exists approved_by uuid references auth.users(id) on delete set null,
  add column if not exists approved_at timestamptz;

-- Preserve historical scheduled rows that lack resultsReleased; withhold only those explicitly marked false
update public.exam_history
set results_released = false
where scheduled_exam_id is not null
  and exam_config ? 'resultsReleased'
  and (exam_config->>'resultsReleased')::boolean = false
  and results_released = true;

-- 2. Narrowly replace ONLY "Exam history select scoped" so candidates cannot read unreleased scheduled rows directly
drop policy if exists "Exam history select scoped" on public.exam_history;
create policy "Exam history select scoped"
  on public.exam_history for select
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
    or (
      results_released = true
      and (
        user_id = auth.uid()
        or exists (
          select 1 from public.candidates c
          where c.id = exam_history.candidate_id
            and c.user_id = auth.uid()
        )
      )
    )
  );

-- 3. Update submit_candidate_attempt() so unreleased scheduled scores are NEVER written to candidates.exam_result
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

  -- Idempotency check BEFORE manifest consumption check (respects results_released)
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

    -- Recheck exam_history AFTER locking manifest row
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

    -- Build immutable question snapshots for scheduled attempt review (protected by results_released RLS)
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

  -- Never store unreleased scheduled scores in candidates.exam_result (accessible to candidate)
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

revoke all on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) from public;
revoke all on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) from anon;
grant execute on function public.submit_candidate_attempt(text, text, text, text, integer, integer, numeric, integer, jsonb, jsonb) to authenticated;

-- 4. Dedicated post-release scheduled examination review RPC
create or replace function public.get_scheduled_exam_review(
  p_attempt_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_eh public.exam_history%rowtype;
  v_exam public.scheduled_exams%rowtype;
  v_allowed_qids text[];
  v_questions_by_subj jsonb := '{}'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required to view examination review.';
  end if;

  if nullif(trim(coalesce(p_attempt_id, '')), '') is null then
    raise exception 'Attempt ID is required.';
  end if;

  select * into v_cand
  from public.candidates
  where user_id = v_uid
  limit 1;

  if not found then
    raise exception 'Authenticated candidate record not found.';
  end if;

  select * into v_eh
  from public.exam_history
  where id = trim(p_attempt_id)
    and candidate_id = v_cand.id;

  if not found then
    raise exception 'Examination attempt not found for this candidate.';
  end if;

  if nullif(trim(coalesce(v_eh.scheduled_exam_id, '')), '') is null then
    raise exception 'Only scheduled examination attempts use this review endpoint.';
  end if;

  if coalesce(v_eh.results_released, false) <> true then
    raise exception 'Examination results have not been released yet.';
  end if;

  -- Prefer immutable questionSnapshots stored in exam_history.exam_config at submission;
  -- only use legacy fallback for historical attempts created before this migration.
  if pg_catalog.jsonb_typeof(v_eh.exam_config->'questionSnapshots') = 'object' then
    v_questions_by_subj := v_eh.exam_config->'questionSnapshots';
  else
    -- Legacy fallback for historical attempts without questionSnapshots
    if pg_catalog.jsonb_typeof(v_eh.exam_config->'questionIds') = 'array' then
      select array_agg(distinct trim(both '"' from elem::text))
      into v_allowed_qids
      from pg_catalog.jsonb_array_elements(v_eh.exam_config->'questionIds') as elem
      where pg_catalog.jsonb_typeof(elem) = 'string'
        and trim(both '"' from elem::text) <> '';
    else
      select * into v_exam
      from public.scheduled_exams
      where id = v_eh.scheduled_exam_id;

      if not found then
        raise exception 'Scheduled examination record not found.';
      end if;

      select array_agg(distinct coalesce(elem->>'id', trim(both '"' from elem::text)))
      into v_allowed_qids
      from pg_catalog.jsonb_each(coalesce(v_exam.questions_by_subject, '{}'::jsonb)) as subj(k, arr),
           pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(arr) = 'array' then arr else '[]'::jsonb end) as elem
      where coalesce(elem->>'id', trim(both '"' from elem::text)) <> '';
    end if;

    select coalesce(jsonb_object_agg(subj, q_arr), '{}'::jsonb)
    into v_questions_by_subj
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
      where q.id = any(coalesce(v_allowed_qids, array[]::text[]))
      group by q.subject
    ) s;
  end if;

  return jsonb_build_object(
    'success', true,
    'attemptId', v_eh.id,
    'scheduledExamId', v_eh.scheduled_exam_id,
    'examType', v_eh.exam_type,
    'totalScore', v_eh.score,
    'maxScore', v_eh.max_score,
    'percentage', v_eh.percentage,
    'subjectScores', v_eh.subject_scores,
    'answers', coalesce(v_eh.exam_config->'responses', '{}'::jsonb),
    'questionsBySubject', v_questions_by_subj,
    'resultsReleased', true
  );
end;
$$;

revoke all on function public.get_scheduled_exam_review(text) from public, anon;
grant execute on function public.get_scheduled_exam_review(text) to authenticated;

-- 5. Authoritative administrator result approval / release RPC (synchronizes exam_history, candidates & scheduled_exams)
create or replace function public.release_exam_results(
  p_scheduled_exam_id text,
  p_candidate_id text default null,
  p_release boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_exam public.scheduled_exams%rowtype;
  v_is_institution_exam boolean := false;
  v_release boolean := coalesce(p_release, true);
  v_clean_cand_id text := nullif(trim(coalesce(p_candidate_id, '')), '');
  v_updated_count integer := 0;
  v_synced_submissions jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required to manage examination result release.';
  end if;

  if nullif(trim(coalesce(p_scheduled_exam_id, '')), '') is null then
    raise exception 'Scheduled examination ID is required.';
  end if;

  select * into v_exam
  from public.scheduled_exams
  where id = trim(p_scheduled_exam_id)
  for update;

  if not found then
    raise exception 'Scheduled examination not found.';
  end if;

  v_is_institution_exam := (
    v_exam.institution_id is not null
    or v_exam.owner_type = 'institution'
    or v_exam.visibility = 'institution_private'
  );

  if v_is_institution_exam then
    if v_exam.institution_id is null then
      raise exception 'Institutional examination is missing an institution identifier.';
    end if;
    if not (
      public.is_platform_admin()
      or public.has_institution_role(v_exam.institution_id, array['owner', 'admin', 'exam_officer'])
    ) then
      raise exception 'Unauthorised: you do not have permission to release results for this institution.';
    end if;
  else
    if not (public.is_platform_admin() or public.is_admin()) then
      raise exception 'Unauthorised: platform administrator privileges required for platform-wide examinations.';
    end if;
  end if;

  update public.exam_history eh
  set
    results_released = v_release,
    approved_by = case when v_release then v_uid else null end,
    approved_at = case when v_release then now() else null end,
    exam_config = coalesce(eh.exam_config, '{}'::jsonb) || jsonb_build_object(
      'resultsReleased', v_release,
      'approvedAt', case when v_release then now() else null end
    )
  where eh.scheduled_exam_id = v_exam.id
    and (v_clean_cand_id is null or eh.candidate_id = v_clean_cand_id)
    and (not v_is_institution_exam or eh.institution_id = v_exam.institution_id);

  get diagnostics v_updated_count = row_count;

  if v_updated_count = 0 then
    raise exception 'No eligible submitted examination results found for this scheduled examination.';
  end if;

  -- Synchronize candidates.exam_result ONLY when it represents this exact attempt (never overwrite a newer attempt summary)
  update public.candidates c
  set
    exam_result = coalesce(c.exam_result, '{}'::jsonb) || jsonb_build_object(
      'resultsReleased', v_release,
      'approvedAt', case when v_release then now() else null end,
      'totalScore', case when v_release then eh.score else null end,
      'maxScore', case when v_release then eh.max_score else null end,
      'percentage', case when v_release then eh.percentage else null end,
      'subjectScores', case when v_release then eh.subject_scores else null end
    ),
    updated_at = now()
  from public.exam_history eh
  where eh.candidate_id = c.id
    and eh.scheduled_exam_id = v_exam.id
    and (v_clean_cand_id is null or c.id = v_clean_cand_id)
    and (not v_is_institution_exam or c.institution_id = v_exam.institution_id)
    and (
      c.exam_result->>'attemptId' = eh.id
      or (nullif(c.exam_result->>'attemptId', '') is null and c.exam_result->>'scheduledExamId' = v_exam.id)
    );

  -- Transactionally synchronize scheduled_exams.submissions
  if pg_catalog.jsonb_typeof(v_exam.submissions) = 'array' then
    select coalesce(jsonb_agg(
      case
        when v_clean_cand_id is null
          or elem->>'candidateRecordId' = v_clean_cand_id
          or elem->>'id' = v_clean_cand_id
        then elem || jsonb_build_object(
          'resultsReleased', v_release,
          'approvedAt', case when v_release then now() else null end
        )
        else elem
      end
    ), '[]'::jsonb)
    into v_synced_submissions
    from pg_catalog.jsonb_array_elements(v_exam.submissions) as elem;

    update public.scheduled_exams
    set submissions = v_synced_submissions
    where id = v_exam.id;
  end if;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, actor_role, event_type, details
  ) values (
    v_exam.institution_id,
    v_clean_cand_id,
    v_uid,
    'admin',
    case when v_release then 'scheduled_exam_results_released' else 'scheduled_exam_results_withheld' end,
    jsonb_build_object(
      'scheduledExamId', v_exam.id,
      'resultsReleased', v_release,
      'updatedCount', v_updated_count
    )
  );

  return jsonb_build_object(
    'success', true,
    'scheduledExamId', v_exam.id,
    'resultsReleased', v_release,
    'updatedCount', v_updated_count
  );
end;
$$;

revoke all on function public.release_exam_results(text, text, boolean) from public, anon;
grant execute on function public.release_exam_results(text, text, boolean) to authenticated, service_role;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (read-only)
-- ============================================================================
-- select policyname, cmd, qual from pg_policies where schemaname = 'public' and tablename = 'exam_history';
-- select pg_get_functiondef('public.get_scheduled_exam_review(text)'::regprocedure);
-- select pg_get_functiondef('public.release_exam_results(text,text,boolean)'::regprocedure);

-- ============================================================================
-- ROLLBACK INSTRUCTIONS (ordered safely)
-- ============================================================================
-- begin;
-- drop function if exists public.get_scheduled_exam_review(text);
-- drop function if exists public.release_exam_results(text, text, boolean);
-- drop policy if exists "Exam history select scoped" on public.exam_history;
-- create policy "Exam history select scoped"
--   on public.exam_history for select
--   using (
--     public.is_platform_admin()
--     or (institution_id is not null and public.has_institution_role(institution_id, array['owner','admin','exam_officer']))
--     or user_id = auth.uid()
--     or exists (
--       select 1 from public.candidates c
--       where c.id = exam_history.candidate_id
--         and c.user_id = auth.uid()
--     )
--   );
-- -- Re-execute submit_candidate_attempt() from supabase_unified_dashboard_and_scoring.sql
-- -- (and ensure revoke all from public, anon; grant execute to authenticated;)
-- alter table public.exam_history
--   drop column if exists approved_at,
--   drop column if exists approved_by,
--   drop column if exists results_released;
-- commit;
