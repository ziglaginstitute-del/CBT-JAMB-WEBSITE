-- PrepCBT: Connect uploaded Theory questions to Question Bank practice,
-- support "both" (Objective + Theory) mode, and configure WASSCE Objective = 50 questions across ALL subjects (including English).
-- Run in Supabase SQL Editor. Idempotent and safe to re-run.

begin;

-- 1. Ensure metadata columns exist on public.questions
alter table public.questions
  add column if not exists question_format text default 'objective',
  add column if not exists exam_standard text default 'ALL';

-- 2. Backfill existing theory questions where questionFormat was saved inside options._meta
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
      and lower(coalesce(elem->'_meta'->>'questionFormat', '')) = 'theory'
  );

-- Backfill exam_standard from options._meta when currently default/null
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

-- 3. Update start_practice_attempt() to:
--    - Support 'objective', 'theory', and 'both' (mixed Objective + Theory)
--    - Match theory questions across ALL topics when no topic filter is selected
--    - Match theory questions stored via either question_format='theory' OR options._meta.questionFormat='theory'
--    - Configure WASSCE Objective to 50 questions across ALL subjects (including English)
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
  v_obj_limit integer;
  v_theory_limit integer;
  v_total_selected integer := 0;
  v_fmt text := lower(trim(coalesce(p_question_format, 'objective')));
  v_std text := nullif(upper(trim(coalesce(p_exam_standard, ''))), '');
  v_is_wassce boolean := false;
  v_diff text := nullif(lower(trim(coalesce(p_difficulty, ''))), '');
begin
  if v_uid is null then
    raise exception 'Authentication required to start a practice examination.';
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
    -- WASSCE Objective = 50 questions across ALL subjects (including English).
    -- JAMB UTME Objective = 60 for English, 40 for other subjects.
    v_obj_limit := case
      when coalesce(p_is_lie_practice, false) then 20
      when v_is_wassce then 50
      when lower(v_sub_id) = 'english' then 60
      else 40
    end;
    v_theory_limit := case
      when coalesce(p_is_lie_practice, false) then 10
      else 20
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

    with eligible_raw as (
      select
        q.*,
        case
          when lower(trim(coalesce(q.question_format, 'objective'))) = 'theory' then 'theory'
          when exists (
            select 1
            from pg_catalog.jsonb_array_elements(
              case when pg_catalog.jsonb_typeof(q.options) = 'array' then q.options else '[]'::jsonb end
            ) as elem
            where pg_catalog.jsonb_typeof(elem) = 'object'
              and elem ? '_meta'
              and lower(coalesce(elem->'_meta'->>'questionFormat', '')) = 'theory'
          ) then 'theory'
          else 'objective'
        end as resolved_format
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
        or (v_fmt not in ('theory', 'both', 'all', 'mixed') and er.resolved_format = 'objective')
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
          'examStandard', s.exam_standard,
          'visibility', s.visibility
        )
        order by s.section_order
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

commit;
