-- ============================================================================
-- PREPCBT — QUESTION BANK PERSISTENCE & SCHEDULED EXAM INTEGRITY (HARDENED)
-- Status: FOR REVIEW ONLY — Do NOT execute without explicit approval.
-- Adds:
--   1. public.recover_question_records(jsonb, uuid) — ID-preserving, duplicate-safe,
--      full 16-field conflict detection, option/answer validation
--   2. public.save_scheduled_exam(jsonb) — strict create/update separation,
--      post-start/submission immutability, expected question count validation,
--      safe marking_config updates, and {id}-only storage
-- ============================================================================

begin;

-- 1. Explicit ID-preserving question recovery RPC (rejects duplicates & conflicting existing records)
create or replace function public.recover_question_records(
  p_questions jsonb,
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_owner_type text := case when p_institution_id is not null then 'institution' else 'platform' end;
  v_visibility text := case when p_institution_id is not null then 'institution_private' else 'platform_shared' end;
  v_elem jsonb;
  v_qid text;
  v_subj text;
  v_qtext text;
  v_passage text;
  v_options jsonb;
  v_correct text;
  v_hint text;
  v_expl text;
  v_topic text;
  v_subtopic text;
  v_diff text;
  v_year_raw text;
  v_year integer;
  v_qformat text;
  v_exam_std text;
  v_seen_ids text[] := array[]::text[];
  v_existing public.questions%rowtype;
  v_inserted_ids text[] := array[]::text[];
  v_present_ids text[] := array[]::text[];
  v_conflict_ids text[] := array[]::text[];
begin
  if v_uid is null then
    raise exception 'Authentication required to recover question records.';
  end if;

  if p_institution_id is null then
    if public.is_platform_admin() is not true then
      raise exception 'Unauthorised: only platform administrators may recover platform questions.';
    end if;
  else
    if (
      public.is_platform_admin()
      or public.has_institution_role(p_institution_id, array['owner','admin','exam_officer'])
    ) is not true then
      raise exception 'Unauthorised: administrator role required for this institution.';
    end if;
  end if;

  if p_questions is null or pg_catalog.jsonb_typeof(p_questions) <> 'array' then
    raise exception 'Recovery payload must be a JSON array of question records.';
  end if;

  if pg_catalog.jsonb_array_length(p_questions) = 0 then
    raise exception 'Recovery payload cannot be empty.';
  end if;

  for v_elem in select elem from pg_catalog.jsonb_array_elements(p_questions) as t(elem) loop
    if pg_catalog.jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each recovery record must be a JSON object.';
    end if;

    v_qid := nullif(trim(coalesce(v_elem->>'id', '')), '');
    if v_qid is null then
      raise exception 'Recovery aborted: every record must preserve its original question ID.';
    end if;

    if v_qid = any(v_seen_ids) then
      raise exception 'Recovery aborted: duplicate question ID in recovery payload: %.', v_qid;
    end if;
    v_seen_ids := array_append(v_seen_ids, v_qid);

    v_subj := lower(nullif(trim(coalesce(v_elem->>'subject', '')), ''));
    v_qtext := nullif(trim(coalesce(v_elem->>'question', v_elem->>'question_text', '')), '');
    v_passage := nullif(trim(coalesce(v_elem->>'passage', '')), '');
    v_options := v_elem->'options';
    v_correct := upper(nullif(trim(coalesce(v_elem->>'correctOption', v_elem->>'correct_option', '')), ''));
    v_hint := nullif(trim(coalesce(v_elem->>'hint', '')), '');
    v_expl := nullif(trim(coalesce(v_elem->>'explanation', '')), '');
    v_topic := nullif(trim(coalesce(v_elem->>'topic', '')), '');
    v_subtopic := nullif(trim(coalesce(v_elem->>'subtopic', '')), '');
    v_diff := nullif(trim(coalesce(v_elem->>'difficulty', '')), '');
    v_year_raw := nullif(trim(coalesce(v_elem->>'year', '')), '');
    if v_year_raw is not null then
      if v_year_raw !~ '^[0-9]{4}$' then
        raise exception 'Recovery aborted: invalid year (%) for question ID %.', v_year_raw, v_qid;
      end if;
      v_year := v_year_raw::integer;
    else
      v_year := null;
    end if;
    v_qformat := lower(nullif(trim(coalesce(v_elem->>'questionFormat', v_elem->>'question_format', '')), ''));
    v_exam_std := upper(nullif(trim(coalesce(v_elem->>'examStandard', v_elem->>'exam_standard', '')), ''));

    if v_qformat is null or v_qformat not in ('objective', 'theory') then
      raise exception 'Recovery aborted: questionFormat must be explicitly specified as objective or theory for question ID %.', v_qid;
    end if;

    if v_subj is null or v_qtext is null or v_options is null or pg_catalog.jsonb_typeof(v_options) <> 'array' then
      raise exception 'Recovery aborted: incomplete content for question ID %.', v_qid;
    end if;

    if v_qformat = 'objective' then
      if v_correct is null then
        raise exception 'Recovery aborted: objective question % must include correctOption.', v_qid;
      end if;
      if pg_catalog.jsonb_array_length(v_options) < 2 then
        raise exception 'Recovery aborted: question % must have at least 2 options.', v_qid;
      end if;
      if not exists (
        select 1
        from pg_catalog.jsonb_array_elements(v_options) as opt(val)
        where upper(trim(coalesce(opt.val->>'id', opt.val->>'label', trim(both '"' from opt.val::text)))) = v_correct
      ) then
        raise exception 'Recovery aborted: correctOption (%) does not match any option for question %.', v_correct, v_qid;
      end if;
    else
      -- Theory questions use options: [] and may omit correctOption; public.questions.correct_option is NOT NULL,
      -- so preserve empty string '' rather than inventing an option key.
      v_correct := coalesce(v_correct, '');
    end if;

    select * into v_existing
    from public.questions
    where id = v_qid
    for update;

    if not found then
      insert into public.questions (
        id, owner_type, institution_id, visibility, status,
        subject, topic, subtopic, difficulty, question_text, passage,
        options, correct_option, hint, explanation, year,
        question_format, exam_standard
      ) values (
        v_qid, v_owner_type, p_institution_id, v_visibility, 'active',
        v_subj, v_topic, v_subtopic, v_diff, v_qtext, v_passage,
        v_options, v_correct, v_hint, v_expl, v_year,
        v_qformat, v_exam_std
      );
      v_inserted_ids := array_append(v_inserted_ids, v_qid);
    else
      -- Comprehensive 16-field content & ownership conflict detection (never silently overwrite)
      if (
        v_existing.owner_type = v_owner_type
        and v_existing.institution_id is not distinct from p_institution_id
        and v_existing.visibility = v_visibility
        and lower(trim(coalesce(v_existing.subject, ''))) = v_subj
        and trim(coalesce(v_existing.question_text, '')) = v_qtext
        and coalesce(trim(v_existing.passage), '') = coalesce(v_passage, '')
        and v_existing.options = v_options
        and upper(trim(coalesce(v_existing.correct_option, ''))) = v_correct
        and coalesce(trim(v_existing.explanation), '') = coalesce(v_expl, '')
        and coalesce(trim(v_existing.hint), '') = coalesce(v_hint, '')
        and nullif(trim(coalesce(v_existing.topic, '')), '') is not distinct from v_topic
        and nullif(trim(coalesce(v_existing.subtopic, '')), '') is not distinct from v_subtopic
        and nullif(trim(coalesce(v_existing.difficulty, '')), '') is not distinct from v_diff
        and v_existing.year is not distinct from v_year
        and lower(nullif(trim(coalesce(v_existing.question_format, '')), '')) is not distinct from v_qformat
        and upper(nullif(trim(coalesce(v_existing.exam_standard, '')), '')) is not distinct from v_exam_std
        and v_existing.status = 'active'
      ) is not true then
        v_conflict_ids := array_append(v_conflict_ids, v_qid);
      else
        v_present_ids := array_append(v_present_ids, v_qid);
      end if;
    end if;
  end loop;

  if coalesce(array_length(v_conflict_ids, 1), 0) > 0 then
    raise exception 'Recovery aborted due to conflicting or cross-tenant existing question record(s): %', array_to_string(v_conflict_ids, ', ');
  end if;

  return jsonb_build_object(
    'success', true,
    'insertedCount', coalesce(array_length(v_inserted_ids, 1), 0),
    'alreadyPresentCount', coalesce(array_length(v_present_ids, 1), 0),
    'insertedIds', to_jsonb(v_inserted_ids),
    'alreadyPresentIds', to_jsonb(v_present_ids)
  );
end;
$$;

revoke all on function public.recover_question_records(jsonb, uuid) from public, anon;
grant execute on function public.recover_question_records(jsonb, uuid) to authenticated;

-- 2. Server-validated scheduled examination creation & update RPC
create or replace function public.save_scheduled_exam(
  p_exam jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_exam_id text;
  v_is_update boolean := coalesce((p_exam->>'isUpdate')::boolean, false);
  v_inst_id uuid := nullif(trim(coalesce(p_exam->>'institutionId', '')), '')::uuid;
  v_owner_type text := case when v_inst_id is not null then 'institution' else 'platform' end;
  v_visibility text := case when v_inst_id is not null then 'institution_private' else 'platform_shared' end;
  v_title text;
  v_access_code text;
  v_exam_type text;
  v_duration_raw text;
  v_duration integer;
  v_starts_at timestamptz;
  v_ends_at timestamptz;
  v_subject_ids jsonb;
  v_qbs jsonb;
  v_has_marking_cfg boolean := (p_exam ? 'markingConfig') and pg_catalog.jsonb_typeof(p_exam->'markingConfig') = 'object';
  v_marking_cfg jsonb;
  v_marking_mode text;
  v_total_marks_raw text;
  v_max_score_raw text;
  v_marks_per_q_raw text;
  v_total_marks_cfg integer;
  v_max_score_cfg integer;
  v_explicit_total integer;
  v_marks_per_q_cfg integer;
  v_ordered_subjects text[] := array[]::text[];
  v_sub_id text;
  v_sub_arr jsonb;
  v_expected_cnt integer;
  v_sub_qids text[] := array[]::text[];
  v_seen_qids text[] := array[]::text[];
  v_sub_count integer := 0;
  v_distinct_count integer := 0;
  v_missing_count integer := 0;
  v_unauthorised_q_count integer := 0;
  v_subject_mismatch_count integer := 0;
  v_total_questions integer := 0;
  v_normalized_refs jsonb;
  v_normalized_qbs jsonb := '{}'::jsonb;
  v_existing public.scheduled_exams%rowtype;
  v_has_activity boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required to save scheduled examinations.';
  end if;

  if p_exam is null or pg_catalog.jsonb_typeof(p_exam) <> 'object' then
    raise exception 'Scheduled examination payload must be a JSON object.';
  end if;

  if v_inst_id is null then
    if public.is_platform_admin() is not true then
      raise exception 'Unauthorised: only platform administrators may manage platform scheduled examinations.';
    end if;
  else
    if (
      public.is_platform_admin()
      or public.has_institution_role(v_inst_id, array['owner','admin','exam_officer'])
    ) is not true then
      raise exception 'Unauthorised: administrator role required for this institution.';
    end if;
  end if;

  v_exam_id := nullif(trim(coalesce(p_exam->>'id', '')), '');
  if v_is_update and v_exam_id is null then
    raise exception 'Scheduled examination ID is required for updates.';
  end if;
  if not v_is_update and v_exam_id is null then
    v_exam_id := 'exam-' || replace(pg_catalog.gen_random_uuid()::text, '-', '');
  end if;

  v_title := nullif(trim(coalesce(p_exam->>'title', '')), '');
  v_access_code := nullif(trim(coalesce(p_exam->>'accessCode', '')), '');
  v_exam_type := coalesce(nullif(trim(coalesce(p_exam->>'examType', '')), ''), 'jamb');
  v_duration_raw := nullif(trim(coalesce(p_exam->>'durationMinutes', '')), '');
  if v_duration_raw is null then
    v_duration := 120;
  elsif v_duration_raw !~ '^-?[0-9]+$' then
    raise exception 'Invalid scheduled examination duration: durationMinutes must be a positive integer.';
  else
    v_duration := v_duration_raw::integer;
    if v_duration <= 0 then
      raise exception 'Invalid scheduled examination duration: durationMinutes must be greater than zero.';
    end if;
  end if;
  v_starts_at := (p_exam->>'startsAt')::timestamptz;
  v_ends_at := (p_exam->>'endsAt')::timestamptz;
  v_subject_ids := p_exam->'subjectIds';
  v_qbs := p_exam->'questionsBySubject';
  v_marking_cfg := case
    when v_has_marking_cfg then p_exam->'markingConfig'
    when lower(v_exam_type) like '%jamb%' then jsonb_build_object('mode', 'scaled', 'totalMarks', 400)
    else jsonb_build_object('mode', 'per_question', 'marksPerQuestion', 1)
  end;

  if v_title is null or v_access_code is null or v_starts_at is null or v_ends_at is null or v_ends_at <= v_starts_at then
    raise exception 'Invalid scheduled examination metadata or availability window.';
  end if;

  if v_subject_ids is null or pg_catalog.jsonb_typeof(v_subject_ids) <> 'array' then
    raise exception 'Scheduled examination has no valid configured subjects.';
  end if;
  if pg_catalog.jsonb_array_length(v_subject_ids) = 0 then
    raise exception 'Scheduled examination has no valid configured subjects.';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(v_subject_ids) as subjects(value)
    where pg_catalog.jsonb_typeof(subjects.value) <> 'string'
  ) then
    raise exception 'Scheduled examination contains invalid subject entries.';
  end if;

  select coalesce(array_agg(subjects.val order by subjects.ord), array[]::text[])
  into v_ordered_subjects
  from pg_catalog.jsonb_array_elements_text(v_subject_ids) with ordinality as subjects(val, ord);

  if exists (
    select 1 from unnest(v_ordered_subjects) as subj(s_id)
    where nullif(trim(coalesce(subj.s_id, '')), '') is null
       or subj.s_id <> lower(trim(subj.s_id))
  ) then
    raise exception 'Scheduled examination contains non-canonical, null, or blank subject IDs.';
  end if;
  if (select count(distinct subj.s_id) <> count(*) from unnest(v_ordered_subjects) as subj(s_id)) then
    raise exception 'Scheduled examination contains duplicate subject entries.';
  end if;

  if v_qbs is null or pg_catalog.jsonb_typeof(v_qbs) <> 'object' then
    raise exception 'Scheduled examination has no valid configured questions.';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_object_keys(v_qbs) as subj_keys(subject_key)
    where not (subj_keys.subject_key = any(v_ordered_subjects))
  ) then
    raise exception 'Scheduled examination contains unconfigured subject keys.';
  end if;

  foreach v_sub_id in array v_ordered_subjects loop
    v_sub_arr := v_qbs -> v_sub_id;
    if v_sub_arr is null or pg_catalog.jsonb_typeof(v_sub_arr) <> 'array' then
      raise exception 'Scheduled examination configuration is incomplete for subject: %.', v_sub_id;
    end if;
    if pg_catalog.jsonb_array_length(v_sub_arr) = 0 then
      raise exception 'Scheduled examination configuration is incomplete for subject: %.', v_sub_id;
    end if;

    if exists (
      select 1 from pg_catalog.jsonb_array_elements(v_sub_arr) as elements(value)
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
              v_owner_type = 'institution'
              and v_inst_id is not null
              and q.owner_type = 'institution'
              and q.visibility = 'institution_private'
              and q.institution_id = v_inst_id
            )
          ) is not true
        )
      ),
      count(*) filter (where q.id is not null and lower(trim(coalesce(q.subject, ''))) <> v_sub_id),
      coalesce(array_agg(qid order by ord), array[]::text[]),
      coalesce(jsonb_agg(jsonb_build_object('id', q.id) order by ord), '[]'::jsonb)
    into v_sub_count, v_distinct_count, v_missing_count, v_unauthorised_q_count, v_subject_mismatch_count, v_sub_qids, v_normalized_refs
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
      raise exception 'Scheduled examination references missing or inactive question IDs in subject: %.', v_sub_id;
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
      raise exception 'Scheduled examination contains duplicate question IDs.';
    end if;

    -- Server-authoritative JAMB standard question counts (cannot be weakened by client selectionStrategy or questionCounts)
    if lower(v_exam_type) like '%jamb%' then
      v_expected_cnt := case when v_sub_id = 'english' then 60 else 40 end;
      if v_sub_count <> v_expected_cnt then
        raise exception 'Scheduled JAMB examination question count mismatch for subject % (expected %, got %).', v_sub_id, v_expected_cnt, v_sub_count;
      end if;
    end if;

    v_seen_qids := v_seen_qids || v_sub_qids;
    v_normalized_qbs := v_normalized_qbs || jsonb_build_object(v_sub_id, v_normalized_refs);
    v_total_questions := v_total_questions + v_sub_count;
  end loop;

  if v_total_questions = 0 then
    raise exception 'Scheduled examination has no valid configured questions.';
  end if;

  if v_marking_cfg is null or pg_catalog.jsonb_typeof(v_marking_cfg) <> 'object' then
    raise exception 'Scheduled examination requires a valid markingConfig object.';
  end if;

  v_marking_mode := lower(nullif(trim(coalesce(v_marking_cfg->>'mode', '')), ''));
  if v_marking_mode is null or v_marking_mode not in ('scaled', 'per_question') then
    raise exception 'Invalid marking configuration: mode must be scaled or per_question.';
  end if;

  v_total_marks_raw := nullif(trim(coalesce(v_marking_cfg->>'totalMarks', '')), '');
  v_max_score_raw := nullif(trim(coalesce(v_marking_cfg->>'maxScore', '')), '');
  v_marks_per_q_raw := nullif(trim(coalesce(v_marking_cfg->>'marksPerQuestion', '')), '');

  if v_total_marks_raw is not null then
    if v_total_marks_raw !~ '^-?[0-9]+$' or v_total_marks_raw::integer <= 0 then
      raise exception 'Invalid marking configuration: totalMarks must be a positive integer.';
    end if;
    v_total_marks_cfg := v_total_marks_raw::integer;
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
    v_marks_per_q_cfg := v_marks_per_q_raw::integer;
  end if;

  if v_total_marks_cfg is not null and v_max_score_cfg is not null and v_total_marks_cfg <> v_max_score_cfg then
    raise exception 'Inconsistent marking configuration: totalMarks and maxScore do not match.';
  end if;

  v_explicit_total := coalesce(v_total_marks_cfg, v_max_score_cfg);

  if v_marking_mode = 'scaled' and v_explicit_total is null then
    raise exception 'Invalid marking configuration: scaled mode requires a positive totalMarks or maxScore.';
  end if;

  if v_marking_mode = 'per_question' and v_marks_per_q_cfg is null then
    raise exception 'Invalid marking configuration: per_question mode requires a positive marksPerQuestion.';
  end if;

  if v_explicit_total is not null and v_marks_per_q_cfg is not null
     and v_explicit_total <> (v_total_questions * v_marks_per_q_cfg) then
    raise exception 'Inconsistent marking configuration: totalMarks does not match marksPerQuestion * totalQuestions.';
  end if;

  select * into v_existing
  from public.scheduled_exams
  where id = v_exam_id
  for update;

  if v_is_update then
    if not found then
      raise exception 'Scheduled examination not found for update.';
    end if;

    if (
      v_existing.owner_type = v_owner_type
      and v_existing.institution_id is not distinct from v_inst_id
    ) is not true then
      raise exception 'Unauthorised: cannot modify scheduled examination across ownership scopes.';
    end if;

    v_has_activity := (
      (v_existing.starts_at is not null and now() >= v_existing.starts_at)
      or (v_existing.submissions is not null and pg_catalog.jsonb_typeof(v_existing.submissions) = 'array' and pg_catalog.jsonb_array_length(v_existing.submissions) > 0)
      or exists (select 1 from public.exam_history eh where eh.scheduled_exam_id = v_exam_id)
      or exists (select 1 from public.candidates c where c.scheduled_exam_id = v_exam_id and c.status = 'In Progress')
      or exists (
        select 1 from public.audit_logs al
        where al.event_type in ('exam_started', 'scheduled_exam_started')
          and (al.target = v_exam_id or al.details->>'scheduledExamId' = v_exam_id)
      )
    );

    if v_has_activity then
      if (
        v_existing.questions_by_subject is distinct from v_normalized_qbs
        or v_existing.subject_ids is distinct from v_subject_ids
        or lower(coalesce(v_existing.exam_type, '')) <> lower(v_exam_type)
        or (v_has_marking_cfg and v_existing.marking_config is distinct from v_marking_cfg)
        or v_existing.duration_minutes is distinct from v_duration
        or v_existing.starts_at is distinct from v_starts_at
        or v_existing.ends_at is distinct from v_ends_at
      ) then
        raise exception 'Cannot modify questions, subjects, exam type, marking configuration, duration, or schedule window after examination start or candidate activity has begun. Create a new scheduled examination version instead.';
      end if;
    end if;

    update public.scheduled_exams
    set
      title = v_title,
      access_code = v_access_code,
      exam_type = v_exam_type,
      subject_ids = v_subject_ids,
      duration_minutes = v_duration,
      starts_at = v_starts_at,
      ends_at = v_ends_at,
      questions_by_subject = v_normalized_qbs,
      marking_config = case
        when v_has_marking_cfg then v_marking_cfg
        else coalesce(v_existing.marking_config, v_marking_cfg)
      end,
      updated_at = now()
    where id = v_exam_id;
  else
    if found then
      raise exception 'A scheduled examination with ID % already exists.', v_exam_id;
    end if;

    insert into public.scheduled_exams (
      id, owner_type, institution_id, visibility, status,
      title, access_code, exam_type, subject_ids, duration_minutes,
      starts_at, ends_at, questions_by_subject, marking_config, submissions
    ) values (
      v_exam_id, v_owner_type, v_inst_id, v_visibility, 'active',
      v_title, v_access_code, v_exam_type, v_subject_ids, v_duration,
      v_starts_at, v_ends_at, v_normalized_qbs, v_marking_cfg, '[]'::jsonb
    );
  end if;

  return jsonb_build_object(
    'success', true,
    'id', v_exam_id,
    'questionsBySubject', v_normalized_qbs
  );
end;
$$;

revoke all on function public.save_scheduled_exam(jsonb) from public, anon;
grant execute on function public.save_scheduled_exam(jsonb) to authenticated;

commit;

-- ============================================================================
-- ROLLBACK PROCEDURE (if needed, run manually):
-- begin;
--   drop function if exists public.save_scheduled_exam(jsonb);
--   drop function if exists public.recover_question_records(jsonb, uuid);
-- commit;
-- ============================================================================
