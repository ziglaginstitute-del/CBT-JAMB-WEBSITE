# PrepCBT — Candidate Registration, School Enrolment & Dashboard Architecture

## 1. Existing Schema Reuse & Extensions
- **Reused tables:** `public.institutions`, `public.candidates`, `public.candidate_institution_enrollments`.
- **New tables ([supabase_candidate_enrolment_migration.sql](file:///c:/Users/USER/Downloads/CBT-JAMB-WEBSITE-main/CBT-JAMB-WEBSITE-main/supabase_candidate_enrolment_migration.sql)):**
  - `public.institution_classes` & `public.institution_academic_sessions`
  - `public.candidate_independent_profiles`
  - `public.institution_registration_codes` (`roster_restricted` vs `open_code`, capacity & expiry)
  - `public.candidate_invitations` (stores SHA-256 `token_hash` only, single-use `used_at`, `attempts_count` rate-limit, `expires_at`)

## 2. Backward Compatibility & Rollback
- Existing candidate IDs, usernames, passcodes, `exam_history`, and `exam_result` rows are preserved untouched.
- Enrolment lifecycle supports `pending`, `invited`, `active`, `suspended`, `completed`, and `withdrawn`; suspending/ending an enrolment never deletes the candidate's personal account or independent history.
- **Rollback:** Drop the 5 new additive tables listed in the rollback section of `supabase_candidate_enrolment_migration.sql` without affecting `candidates`, `questions`, `scheduled_exams`, or `exam_history`.
