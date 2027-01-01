-- ============================================================================
-- PREPCBT — AUTHORITATIVE SCHEDULED EXAMINATION QUESTION DELIVERY (HARDENED)
-- Status: FOR REVIEW ONLY — Do NOT execute without explicit approval.
-- Ensures scheduled examinations deliver the exact questions configured in
-- public.scheduled_exams.questions_by_subject (without answer keys).
-- ============================================================================

begin;

create or replace function public.get_scheduled_exam_questions(
  p_scheduled_exam_id text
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
  v_ordered_subjects text[] := array[]::text[];
  v_sub_id text;
  v_sub_arr jsonb;
  v_sub_questions jsonb;
  v_sub_qids text[] := array[]::text[];
  v_seen_qids text[] := array[]::text[];
  v_sub_count integer := 0;
  v_distinct_count integer := 0;
  v_missing_count integer := 0;
  v_unauthorised_q_count integer := 0;
  v_subject_mismatch_count integer := 0;
  v_total_questions integer := 0;
  v_questions_by_subj jsonb := '{}'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required to access scheduled examination questions.';
  end if;

  if nullif(trim(coalesce(p_scheduled_exam_id, '')), '') is null then
    raise exception 'Scheduled examination ID is required.';
  end if;

  begin
    select * into strict v_cand
    from public.candidates
    where user_id = v_uid;
  exception
    when no_data_found then
      raise exception 'Authenticated candidate profile not found.';
    when too_many_rows then
      raise warning 'get_scheduled_exam_questions: ambiguous_candidate_mapping';
      raise exception 'Ambiguous candidate account mapping. Please contact support.';
  end;

  select * into v_exam
  from public.scheduled_exams
  where id = trim(p_scheduled_exam_id);

  if not found or v_exam.status <> 'active' then
    raise exception 'Scheduled examination not found or inactive.';
  end if;

  if (
    (v_exam.owner_type = 'platform' and v_exam.visibility = 'platform_shared' and v_exam.institution_id is null)
    or (v_exam.owner_type = 'institution' and v_exam.visibility = 'institution_private' and v_exam.institution_id is not null)
  ) is not true then
    raise exception 'Scheduled examination has an invalid ownership or visibility configuration.';
  end if;

  if v_exam.starts_at is not null and now() < v_exam.starts_at then
    raise exception 'Scheduled examination has not started yet.';
  end if;

  if v_exam.ends_at is not null and now() > (v_exam.ends_at + interval '2 minutes') then
    raise exception 'Examination submission window has closed.';
  end if;

  if v_exam.owner_type = 'institution' or v_exam.visibility = 'institution_private' then
    if (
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
    ) is not true then
      raise exception 'Unauthorised: candidate is not actively enrolled in this institution.';
    end if;
  end if;

  if v_exam.subject_ids is null or pg_catalog.jsonb_typeof(v_exam.subject_ids) <> 'array' then
    raise exception 'Scheduled examination has no valid configured subjects.';
  end if;

  if pg_catalog.jsonb_array_length(v_exam.subject_ids) = 0 then
    raise exception 'Scheduled examination has no valid configured subjects.';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(v_exam.subject_ids) as subjects(value)
    where pg_catalog.jsonb_typeof(subjects.value) <> 'string'
  ) then
    raise exception 'Scheduled examination contains invalid subject entries.';
  end if;

  select coalesce(
    array_agg(subjects.val order by subjects.ord),
    array[]::text[]
  )
  into v_ordered_subjects
  from pg_catalog.jsonb_array_elements_text(v_exam.subject_ids)
  with ordinality as subjects(val, ord);

  if exists (
    select 1
    from unnest(v_ordered_subjects) as subj(s_id)
    where nullif(trim(coalesce(subj.s_id, '')), '') is null
       or subj.s_id <> lower(trim(subj.s_id))
  ) then
    raise exception 'Scheduled examination contains non-canonical, null, or blank subject IDs.';
  end if;

  if (
    select count(distinct lower(trim(subj.s_id))) <> count(*)
    from unnest(v_ordered_subjects) as subj(s_id)
  ) then
    raise exception 'Scheduled examination contains duplicate subject entries.';
  end if;

  if v_exam.questions_by_subject is null or pg_catalog.jsonb_typeof(v_exam.questions_by_subject) <> 'object' then
    raise exception 'Scheduled examination has no valid configured questions.';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_object_keys(v_exam.questions_by_subject) as subj_keys(subject_key)
    where not (subj_keys.subject_key = any(v_ordered_subjects))
  ) then
    raise exception 'Scheduled examination contains unconfigured subject keys.';
  end if;

  foreach v_sub_id in array v_ordered_subjects loop
    v_sub_arr := v_exam.questions_by_subject -> v_sub_id;
    if v_sub_arr is null or pg_catalog.jsonb_typeof(v_sub_arr) <> 'array' then
      raise exception 'Scheduled examination configuration is incomplete for subject: %.', v_sub_id;
    end if;

    if pg_catalog.jsonb_array_length(v_sub_arr) = 0 then
      raise exception 'Scheduled examination configuration is incomplete for subject: %.', v_sub_id;
    end if;

    -- Reject null, empty, or malformed question IDs before joining to public.questions
    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(v_sub_arr) as elements(value)
      where (
        case
          when pg_catalog.jsonb_typeof(elements.value) = 'object'
            and pg_catalog.jsonb_typeof(elements.value->'id') = 'string'
            then nullif(trim(elements.value->>'id'), '')
          when pg_catalog.jsonb_typeof(elements.value) = 'string'
            then nullif(trim(elements.value #>> '{}'), '')
          else null
        end
      ) is null
    ) then
      raise exception 'Scheduled examination contains null, empty, or malformed question IDs.';
    end if;

    select
      count(*),
      count(distinct qid),
      count(*) filter (where q.id is null),
      count(*) filter (
        where q.id is not null and (
          (
            (q.owner_type = 'platform' and q.visibility = 'platform_shared')
            or (
              v_exam.owner_type = 'institution'
              and v_exam.institution_id is not null
              and q.owner_type = 'institution'
              and q.visibility = 'institution_private'
              and q.institution_id = v_exam.institution_id
            )
          ) is not true
        )
      ),
      count(*) filter (where q.id is not null and lower(trim(coalesce(q.subject, ''))) <> lower(trim(v_sub_id))),
      coalesce(array_agg(qid order by ord), array[]::text[]),
      coalesce(jsonb_agg(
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
          'questionFormat', public.resolve_question_format(q.question_format, q.options),
          'marks', public.resolve_question_marks(q.question_format, q.options),
          'marksIsFallback', public.resolve_question_marks_is_fallback(q.options),
          'examStandard', q.exam_standard,
          'visibility', q.visibility
        )
        order by ord
      ), '[]'::jsonb)
    into v_sub_count, v_distinct_count, v_missing_count, v_unauthorised_q_count, v_subject_mismatch_count, v_sub_qids, v_sub_questions
    from (
      select
        case
          when pg_catalog.jsonb_typeof(t.elem) = 'object'
            and pg_catalog.jsonb_typeof(t.elem->'id') = 'string'
            then trim(t.elem->>'id')
          when pg_catalog.jsonb_typeof(t.elem) = 'string'
            then trim(t.elem #>> '{}')
          else null
        end as qid,
        t.ord
      from pg_catalog.jsonb_array_elements(v_sub_arr) with ordinality as t(elem, ord)
    ) cfg
    left join public.questions q
      on q.id = cfg.qid
     and q.status = 'active';

    if v_missing_count > 0 then
      raise exception 'Scheduled examination configuration is incomplete or contains inactive questions.';
    end if;

    if v_unauthorised_q_count > 0 then
      raise exception 'Scheduled examination contains questions outside its permitted ownership scope.';
    end if;

    if v_subject_mismatch_count > 0 then
      raise exception 'Scheduled examination contains questions assigned to the wrong subject.';
    end if;

    if v_distinct_count <> v_sub_count or exists (
      select 1 from unnest(v_sub_qids) as sub_q(sq) where sub_q.sq = any(v_seen_qids)
    ) then
      raise exception 'Scheduled examination configuration contains duplicate question IDs.';
    end if;

    v_seen_qids := v_seen_qids || v_sub_qids;
    v_questions_by_subj := v_questions_by_subj || jsonb_build_object(v_sub_id, v_sub_questions);
    v_total_questions := v_total_questions + v_sub_count;
  end loop;

  if v_total_questions = 0 then
    raise exception 'Scheduled examination has no valid configured questions.';
  end if;

  return jsonb_build_object(
    'success', true,
    'scheduledExamId', v_exam.id,
    'subjectIds', to_jsonb(v_ordered_subjects),
    'totalQuestions', v_total_questions,
    'markingConfig', v_exam.marking_config,
    'questionsBySubject', v_questions_by_subj
  );
end;
$$;

revoke all on function public.get_scheduled_exam_questions(text) from public, anon;
grant execute on function public.get_scheduled_exam_questions(text) to authenticated;

commit;
