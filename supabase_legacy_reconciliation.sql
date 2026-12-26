-- ============================================================================
-- PREPCBT HYBRID MULTI-TENANT — STEP 2: READ-ONLY LEGACY DATA RECONCILIATION
-- Safe to run anytime: performs ZERO writes, updates, or deletes.
-- Run this in Supabase SQL Editor to review legacy record ownership before
-- running supabase_multitenant_migration.sql.
-- ============================================================================

-- 1. Classify existing CANDIDATES
select
  case
    when lower(coalesce(category, '')) like '%self%' and scheduled_exam_id is null
      then 'Independent Candidate (Suggested)'
    when scheduled_exam_id is not null or lower(coalesce(category, '')) like '%institution%' or lower(coalesce(category, '')) like '%mock%'
      then 'Ziglag Legacy Institution (Suggested)'
    else 'Unknown Ownership — Human Confirmation Required'
  end as suggested_classification,
  count(*) as record_count
from public.candidates
group by 1
order by record_count desc;

-- 2. Classify existing QUESTIONS
select
  case
    when subject is not null and trim(subject) <> ''
      then 'Platform-Shared Candidate (Suggested — verify private mock items)'
    else 'Unknown Ownership — Human Confirmation Required'
  end as suggested_classification,
  subject,
  count(*) as record_count
from public.questions
group by 1, 2
order by subject;

-- 3. Classify existing SCHEDULED EXAMS
select
  id,
  title,
  exam_type,
  starts_at,
  ends_at,
  'Ziglag Legacy Institution (Suggested)' as suggested_classification
from public.scheduled_exams
order by created_at desc;

-- 4. Classify existing EXAM HISTORY
select
  case
    when scheduled_exam_id is not null and trim(scheduled_exam_id) <> ''
      then 'Institutional Attempt (Ziglag Legacy Suggested)'
    when candidate_id is not null and trim(candidate_id) <> ''
      then 'Candidate Attempt (Check Candidate Type)'
    else 'Unknown Ownership — Human Confirmation Required'
  end as suggested_classification,
  count(*) as record_count
from public.exam_history
group by 1
order by record_count desc;
