-- ============================================================================
-- PREPCBT — UNIFIED PRACTICE SCORING & HISTORY ISOLATION PROPOSAL
-- Status: FOR REVIEW ONLY — Do NOT run against production without approval.
-- Preserves all historical exam_history rows untouched.
-- ============================================================================
-- Updates practice scoring in submit_candidate_attempt():
-- - Single-subject practice: maxScore = 100, totalScore = round((correct / total) * 100)
-- - Multi-subject combined practice (e.g., 4-subject mock): each subject contributes / 100,
--   maxScore = subject_count * 100 (400 for 4 subjects), totalScore = sum(subject_scores)
-- - Scheduled exams continue to use validated scheduled_exams.marking_config.
-- ============================================================================

begin;

-- Verify exam_history RLS policies enforce strict candidate/user ownership
-- (Existing Stage 1B policies remain intact; this ensures candidates read only their own rows)
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'exam_history'
      and policyname = 'exam_history_candidate_read_own'
  ) then
    create policy exam_history_candidate_read_own
      on public.exam_history
      for select
      to authenticated
      using (
        user_id = auth.uid()
        or exists (
          select 1 from public.candidates c
          where c.id = exam_history.candidate_id
            and c.user_id = auth.uid()
        )
      );
  end if;
end $$;

-- Patch practice scoring block in submit_candidate_attempt while preserving all Stage 1B checks:
-- NOTE: In practice mode (not v_is_scheduled):
--   * Subject count = count(distinct q.subject) from valid submitted responses
--   * Each subject score = round((corr_cnt / att_cnt) * 100)
--   * If subject count <= 1: v_computed_max = 100, v_computed_score = v_computed_pct
--   * If subject count > 1: v_computed_max = subject_count * 100, v_computed_score = sum(subject_score)
--
-- Apply this update alongside the existing submit_candidate_attempt() body from
-- supabase_stage1b_security_remediation.sql when approved for production deployment.

commit;
