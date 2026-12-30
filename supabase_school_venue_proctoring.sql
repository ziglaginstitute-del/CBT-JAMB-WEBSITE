-- ============================================================================
-- PREPCBT — SCHOOL VENUE PROCTORING (CHECK-IN + HALL PIN)
-- Status: FOR REVIEW ONLY — Do NOT execute without explicit approval.
-- Strictly scoped to institution scheduled exams (owner_type = 'institution').
-- Platform-wide scheduled exams (owner_type = 'platform') are unaffected.
-- ============================================================================

begin;

-- 1. Add venue-proctoring flags to public.scheduled_exams (default false for existing & platform exams)
alter table public.scheduled_exams
  add column if not exists require_venue_checkin boolean not null default false,
  add column if not exists require_hall_pin boolean not null default false;

-- 2. Admin RPC to persist candidate check-in status (Checked-In / Not Checked In)
create or replace function public.set_candidate_attendance(
  p_candidate_id text,
  p_attendance_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_cand public.candidates%rowtype;
  v_status text := trim(coalesce(p_attendance_status, ''));
  v_allowed boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required to update candidate attendance.';
  end if;

  if nullif(trim(coalesce(p_candidate_id, '')), '') is null then
    raise exception 'Candidate ID is required.';
  end if;

  if v_status not in ('Checked-In', 'Not Checked In') then
    raise exception 'Invalid attendance status. Must be Checked-In or Not Checked In.';
  end if;

  select * into v_cand
  from public.candidates
  where id = trim(p_candidate_id)
  for update;

  if not found then
    raise exception 'Candidate record not found.';
  end if;

  v_allowed := (
    public.is_platform_admin()
    or public.is_admin()
    or (
      v_cand.institution_id is not null
      and public.has_institution_role(v_cand.institution_id, array['owner', 'admin', 'exam_officer'])
    )
    or exists (
      select 1
      from public.candidate_institution_enrollments e
      where e.candidate_id = v_cand.id
        and e.status = 'active'
        and public.has_institution_role(e.institution_id, array['owner', 'admin', 'exam_officer'])
    )
  );

  if v_allowed is not true then
    raise exception 'Unauthorised: institution administrator role required to update attendance.';
  end if;

  update public.candidates
  set
    attendance_status = v_status,
    updated_at = now()
  where id = v_cand.id;

  insert into public.audit_logs (
    institution_id, candidate_id, actor_user_id, actor_role, event_type, details
  ) values (
    v_cand.institution_id,
    v_cand.id,
    v_uid,
    'admin',
    'candidate_attendance_updated',
    jsonb_build_object('attendanceStatus', v_status)
  );

  return jsonb_build_object(
    'success', true,
    'candidateId', v_cand.id,
    'attendanceStatus', v_status
  );
end;
$$;

revoke all on function public.set_candidate_attendance(text, text) from public, anon;
grant execute on function public.set_candidate_attendance(text, text) to authenticated;

-- 3. Update get_candidate_workspace_exams() to expose venue flags (always false for platform exams)
create or replace function public.get_candidate_workspace_exams(
  p_candidate_id text,
  p_institution_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if p_institution_id is null then
    return coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', id,
          'title', title,
          'examType', exam_type,
          'subjectIds', subject_ids,
          'durationMinutes', duration_minutes,
          'startsAt', starts_at,
          'endsAt', ends_at,
          'visibility', visibility,
          'ownerType', owner_type,
          'institutionId', null,
          'requireVenueCheckin', false,
          'requireHallPin', false
        )
        order by starts_at desc
      )
      from public.scheduled_exams
      where owner_type = 'platform'
        and visibility = 'platform_shared'
        and status = 'active'
    ), '[]'::jsonb);
  end if;

  if not exists (
    select 1
    from public.candidates c
    join public.candidate_institution_enrollments e on e.candidate_id = c.id
    join public.institutions i on i.id = e.institution_id
    where c.id = p_candidate_id
      and c.user_id = v_uid
      and e.institution_id = p_institution_id
      and e.status = 'active'
      and i.status = 'active'
  ) then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', id,
        'title', title,
        'examType', exam_type,
        'subjectIds', subject_ids,
        'durationMinutes', duration_minutes,
        'startsAt', starts_at,
        'endsAt', ends_at,
        'visibility', visibility,
        'ownerType', owner_type,
        'institutionId', institution_id,
        'requireVenueCheckin', case when owner_type = 'institution' then coalesce(require_venue_checkin, false) else false end,
        'requireHallPin', case when owner_type = 'institution' then coalesce(require_hall_pin, false) else false end
      )
      order by starts_at desc
    )
    from public.scheduled_exams
    where status = 'active'
      and (
        (owner_type = 'institution' and institution_id = p_institution_id and visibility = 'institution_private')
        or (owner_type = 'platform' and visibility = 'platform_shared')
      )
  ), '[]'::jsonb);
end;
$$;

-- 4. Update get_scheduled_exam_questions() to enforce Check-In + Hall PIN ONLY for school exams
drop function if exists public.get_scheduled_exam_questions(text);

create or replace function public.get_scheduled_exam_questions(
  p_scheduled_exam_id text,
  p_access_code text default null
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
  v_is_admin_caller boolean := false;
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
    v_is_admin_caller := (
      public.is_platform_admin() is true
      or public.has_institution_role(v_exam.institution_id, array['owner','admin','exam_officer']) is true
    );

    if (
      v_is_admin_caller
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

    -- School-only venue proctoring gates (skipped for admin test-launch; never applied to platform exams)
    if v_is_admin_caller is not true then
      if coalesce(v_exam.require_venue_checkin, false) is true
         and coalesce(v_cand.attendance_status, 'Not Checked In') <> 'Checked-In' then
        raise exception 'Venue check-in required: please check in with your school exam supervisor at the venue to unlock this examination.';
      end if;

      if coalesce(v_exam.require_hall_pin, false) is true
         and nullif(trim(coalesce(p_access_code, '')), '') is distinct from trim(coalesce(v_exam.access_code, '')) then
        raise exception 'Invalid or missing Hall Access PIN. Please obtain the current PIN from your exam supervisor in the hall.';
      end if;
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
          'questionFormat', coalesce(q.question_format, 'objective'),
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

revoke all on function public.get_scheduled_exam_questions(text, text) from public, anon;
grant execute on function public.get_scheduled_exam_questions(text, text) to authenticated;

-- 5. Admin RPC to configure school-only venue proctoring flags (never enabled for platform exams)
create or replace function public.set_scheduled_exam_proctoring(
  p_scheduled_exam_id text,
  p_require_venue_checkin boolean default false,
  p_require_hall_pin boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_exam public.scheduled_exams%rowtype;
  v_is_institution boolean := false;
  v_checkin boolean := false;
  v_pin boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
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

  v_is_institution := (
    v_exam.owner_type = 'institution'
    and v_exam.institution_id is not null
    and v_exam.visibility = 'institution_private'
  );

  if v_is_institution then
    if (
      public.is_platform_admin()
      or public.has_institution_role(v_exam.institution_id, array['owner', 'admin', 'exam_officer'])
    ) is not true then
      raise exception 'Unauthorised: institution administrator privileges required.';
    end if;
    v_checkin := coalesce(p_require_venue_checkin, false);
    v_pin := coalesce(p_require_hall_pin, false);
  else
    if (public.is_platform_admin() or public.is_admin()) is not true then
      raise exception 'Unauthorised: platform administrator privileges required.';
    end if;
    -- Platform-wide exams never enforce school venue check-in or hall PIN
    v_checkin := false;
    v_pin := false;
  end if;

  update public.scheduled_exams
  set
    require_venue_checkin = v_checkin,
    require_hall_pin = v_pin,
    updated_at = now()
  where id = v_exam.id;

  return jsonb_build_object(
    'success', true,
    'scheduledExamId', v_exam.id,
    'requireVenueCheckin', v_checkin,
    'requireHallPin', v_pin
  );
end;
$$;

revoke all on function public.set_scheduled_exam_proctoring(text, boolean, boolean) from public, anon;
grant execute on function public.set_scheduled_exam_proctoring(text, boolean, boolean) to authenticated;

commit;

-- ============================================================================
-- ROLLBACK (manual if needed):
-- begin;
--   drop function if exists public.set_candidate_attendance(text, text);
--   alter table public.scheduled_exams
--     drop column if exists require_venue_checkin,
--     drop column if exists require_hall_pin;
-- commit;
-- ============================================================================
