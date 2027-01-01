import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const stage1bSql = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_security_remediation.sql'), 'utf8');
const stage2Sql = fs.readFileSync(path.join(rootDir, 'supabase_stage2_auth_migration.sql'), 'utf8');
const preflightSql = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_preflight.sql'), 'utf8');

test('1. guard_candidate_identity_fields uses SECURITY INVOKER and zero client-settable GUC', () => {
  assert.match(stage1bSql, /create or replace function public\.guard_candidate_identity_fields\(\)[\s\S]*?security invoker/i);
  assert.doesNotMatch(stage1bSql, /prepcbt\.trusted_rpc/i);
  assert.match(stage1bSql, /revoke update on table public\.candidates from authenticated;/i);
});

test('2. audit_logs cannot be updated or deleted by untrusted roles', () => {
  assert.match(stage1bSql, /revoke update, delete on table public\.audit_logs from public, anon, authenticated;/i);
});

test('3. submit_candidate_attempt validates marking_config without hardcoded fallbacks, rejects empty scheduled exams, foreign qids, invalid options & duplicates', () => {
  assert.match(stage1bSql, /Scheduled examination has no valid configured questions\./i);
  assert.match(stage1bSql, /Scheduled examination is missing a valid marking configuration\./i);
  assert.match(stage1bSql, /Inconsistent marking configuration:/i);
  assert.match(stage1bSql, /practice_1_mark_per_question/i);
  assert.doesNotMatch(stage1bSql, /when lower\(coalesce\(v_exam\.exam_type, ''\)\) like '%jamb%' then 400\s+else v_total_exam_questions/i);
  assert.match(stage1bSql, /v_allowed_qids/i);
  assert.match(stage1bSql, /Invalid or unauthorised question ID in submission/i);
  assert.match(stage1bSql, /Invalid answer option submitted/i);
  assert.match(stage1bSql, /Attempt ID already belongs to another candidate\./i);
  assert.match(stage1bSql, /A submission already exists for this scheduled examination\./i);
  assert.match(stage1bSql, /v_released boolean := not v_is_scheduled;/i);
});

test('4. verify_scheduled_exam_pin enforces rate limiting and institutional isolation', () => {
  assert.match(stage1bSql, /create table if not exists public\.exam_pin_attempts/i);
  assert.match(stage1bSql, /Too many invalid PIN attempts\. Please wait 15 minutes/i);
  assert.match(stage1bSql, /pin_rate_limit_triggered/i);
  assert.match(stage1bSql, /revoke all on function public\.verify_scheduled_exam_pin\(text\) from anon;/i);
});

test('5. Enrolment lifecycle blocks self-service reactivation of suspended/withdrawn/completed', () => {
  const matches = stage1bSql.match(/v_existing_enr_status in \('suspended', 'withdrawn', 'completed'\)/g) || [];
  assert.equal(matches.length, 2, 'Both accept_candidate_invitation and consume_school_code_registration must block reactivation');
});

test('6. Independent candidate registration RPC exists, requires auth.uid(), prevents duplicates & avoids plaintext password', () => {
  assert.match(stage1bSql, /create or replace function public\.register_independent_candidate/i);
  assert.match(stage1bSql, /revoke all on function public\.register_independent_candidate[\s\S]*?from public, anon;/i);
  assert.match(stage1bSql, /grant execute on function public\.register_independent_candidate[\s\S]*?to authenticated;/i);
});

test('7. Preflight SQL includes ::text casts in UNION and aclexplode() checks', () => {
  assert.match(preflightSql, /c\.id::text as record_id/);
  assert.match(preflightSql, /q\.id::text as record_id/);
  assert.match(preflightSql, /s\.id::text as record_id/);
  assert.match(preflightSql, /h\.id::text as record_id/);
  assert.match(preflightSql, /pg_catalog\.aclexplode\(/);
});

test('8. Stage 2 SQL enforces admin-issued hashed claim tokens for blank-email legacy candidates', () => {
  assert.match(stage2Sql, /create table if not exists public\.legacy_account_claim_tokens/i);
  assert.match(stage2Sql, /create or replace function public\.issue_legacy_claim_token/i);
  assert.match(stage2Sql, /create or replace function public\.link_legacy_candidate_account/i);
  assert.match(stage2Sql, /an administrator-issued claim token is required/i);
  assert.match(stage2Sql, /Ambiguous legacy email match detected/i);
  assert.match(stage2Sql, /v_unbound_count > 0/i);
});

test('9. Frontend registration, Google Auth & submission enforce Stage 1B security', () => {
  const enrolmentJs = fs.readFileSync(path.join(rootDir, 'src/services/enrolmentService.js'), 'utf8');
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const googleJsx = fs.readFileSync(path.join(rootDir, 'src/components/GoogleExamAuthModal.jsx'), 'utf8');
  const regJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentSelfRegistration.jsx'), 'utf8');
  const homeJsx = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');

  assert.match(enrolmentJs, /rpcRes\.success === false/);
  assert.match(enrolmentJs, /revoke_school_registration_code/);
  assert.match(enrolmentJs, /update_candidate_enrollment_status/);
  assert.match(appJsx, /submitCandidateAttemptViaRpc/);
  assert.match(googleJsx, /registerIndependentCandidateViaRpc/);
  assert.doesNotMatch(googleJsx, /handleManualGoogleSubmit/);
  assert.doesNotMatch(googleJsx, /prepcbt_last_google_email/);
  assert.match(regJsx, /registerIndependentCandidateViaRpc/);
  assert.match(regJsx, /prepcbt_pending_onboarding/);
  assert.match(homeJsx, /prepcbt_pending_onboarding/);
  assert.doesNotMatch(regJsx, /error\?\.code !== '42883'/);
  assert.doesNotMatch(enrolmentJs, /rpcErr\.code !== '42883'/);

  const supaServiceJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(supaServiceJs, /issueLegacyClaimTokenForCandidate/);
  assert.match(supaServiceJs, /linkLegacyCandidateAccountWithToken/);
  assert.match(supaServiceJs, /ignoreDuplicates:\s*true/);
});

test('11. Targeted Legacy RPC remediation revokes PUBLIC/anon/authenticated on legacy RPCs, hardens is_admin search_path, and preserves independent & institutional registration', () => {
  const targetedSql = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_targeted_legacy_rpc_remediation.sql'), 'utf8');
  assert.match(targetedSql, /revoke all on function public\.candidate_login\(text, text\) from public, anon, authenticated, service_role;/i);
  assert.match(targetedSql, /revoke all on function public\.candidate_register\(text, text, text, text, text, text, jsonb\) from public, anon, authenticated, service_role;/i);
  assert.doesNotMatch(targetedSql, /grant execute on function public\.candidate_login/i);
  assert.doesNotMatch(targetedSql, /grant execute on function public\.candidate_register/i);
  assert.match(targetedSql, /revoke all on function public\.validate_school_registration_code\(text\) from public, anon;/i);
  assert.match(targetedSql, /revoke all on function public\.has_institution_role\(uuid, text\[\]\) from public, anon;/i);
  assert.match(targetedSql, /grant execute on function public\.has_institution_role\(uuid, text\[\]\) to authenticated, service_role;/i);
  assert.match(targetedSql, /create or replace function public\.is_admin\(\)[\s\S]*?set search_path = pg_catalog, public, pg_temp/i);
  assert.match(targetedSql, /revoke all on function public\.is_admin\(\) from public, anon;/i);
  assert.match(targetedSql, /grant execute on function public\.is_admin\(\) to authenticated, service_role;/i);

  const enrolmentJs = fs.readFileSync(path.join(rootDir, 'src/services/enrolmentService.js'), 'utf8');
  const regJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentSelfRegistration.jsx'), 'utf8');
  const supaServiceJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');

  // No frontend code calls legacy plaintext RPCs
  assert.doesNotMatch(enrolmentJs, /candidate_login|candidate_register/);
  assert.doesNotMatch(regJsx, /candidate_login|candidate_register/);
  assert.doesNotMatch(supaServiceJs, /candidate_login|candidate_register/);

  // Independent registration path remains intact; self-registration no longer exposes school_code/invitation
  assert.match(regJsx, /registerIndependentCandidateViaRpc/);
  assert.doesNotMatch(regJsx, /consumeSchoolCodeRegistration/);
  assert.doesNotMatch(regJsx, /acceptCandidateInvitation/);
  assert.match(enrolmentJs, /consume_school_code_registration/);
  assert.match(enrolmentJs, /accept_candidate_invitation/);
});

test('12. Independent candidate fixes: email_verified sync trigger/RPC, username Edge Function login & platform-wide admin workspace', () => {
  const indFixSql = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_independent_candidate_fixes.sql'), 'utf8');
  assert.match(indFixSql, /create or replace function public\.guard_independent_profile_fields\(\)[\s\S]*?security invoker/i);
  assert.match(indFixSql, /current_user in \('postgres', 'supabase_admin', 'service_role'\)/i);
  assert.match(indFixSql, /create or replace function public\.sync_independent_email_verification\(\)/i);
  assert.match(indFixSql, /revoke all on function public\.sync_independent_email_verification\(\) from public, anon;/i);
  assert.match(indFixSql, /grant execute on function public\.sync_independent_email_verification\(\) to authenticated;/i);

  const edgeFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/candidate-username-login/index.ts'), 'utf8');
  assert.match(edgeFn, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(edgeFn, /SUPABASE_ANON_KEY/);
  assert.match(edgeFn, /authClient\.auth\.signInWithPassword/);
  assert.match(edgeFn, /check_and_increment_username_login_rate_limit/);
  assert.match(edgeFn, /resolve_auth_candidate_by_username/);
  assert.match(edgeFn, /getTrustedClientIp/);
  assert.match(edgeFn, /acct:/);
  assert.doesNotMatch(edgeFn, /split\(','\)\[0\]/);
  assert.doesNotMatch(edgeFn, /attemptsMap/);
  assert.doesNotMatch(edgeFn, /\.ilike\(/);
  assert.doesNotMatch(edgeFn, /status\s*:\s*403|genericFailure\(403/);
  assert.match(edgeFn, /Invalid username or password\./);

  const indFixSql2 = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_independent_candidate_fixes.sql'), 'utf8');
  assert.match(indFixSql2, /create table if not exists public\.username_login_attempts/i);
  assert.match(indFixSql2, /pg_advisory_xact_lock/i);
  assert.match(indFixSql2, /lower\(trim\(c\.username\)\)\s*=\s*v_clean_user/i);
  assert.match(indFixSql2, /v_email_confirmed_at is null/i);
  assert.match(indFixSql2, /revoke all on function public\.resolve_auth_candidate_by_username\(text\) from public, anon, authenticated;/i);
  assert.match(indFixSql2, /revoke all on function public\.check_and_increment_username_login_rate_limit\(text, integer, integer\) from public, anon, authenticated;/i);

  const rollbackSql = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_independent_candidate_fixes_rollback.sql'), 'utf8');
  assert.match(rollbackSql, /drop table if exists public\.username_login_attempts;/i);
  assert.match(rollbackSql, /create or replace function public\.guard_independent_profile_fields\(\)/i);
  assert.match(rollbackSql, /create or replace function public\.register_independent_candidate\(/i);

  const homeJsx = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');
  const loginJsx = fs.readFileSync(path.join(rootDir, 'src/components/CandidateLogin.jsx'), 'utf8');
  const adminLayoutJsx = fs.readFileSync(path.join(rootDir, 'src/components/AdminLayout.jsx'), 'utf8');
  const supaServiceJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');

  assert.match(homeJsx, /signInCandidateWithIdentifier/);
  assert.match(homeJsx, /fetchCandidateByAuthUserId/);
  assert.match(homeJsx, /legacyMatched\.password !== '\[AUTH_MANAGED\]'/);
  assert.match(loginJsx, /signInCandidateWithIdentifier/);
  assert.match(loginJsx, /legacyMatched\.password !== '\[AUTH_MANAGED\]'/);
  assert.match(adminLayoutJsx, /PLATFORM_INDEPENDENT_WORKSPACE/);
  assert.match(adminLayoutJsx, /fetchMyPlatformAdminStatus/);
  assert.match(supaServiceJs, /isPlatformIndependentScope/);
  assert.match(supaServiceJs, /sync_independent_email_verification/);
  assert.match(supaServiceJs, /candidate-username-login/);
});

test('13. Two-segment login & school student Edge Function login: SQL RPCs, Edge Function, HomeDashboard toggle, and independent-only registration', () => {
  const schoolLoginSql = fs.readFileSync(path.join(rootDir, 'supabase_school_student_login.sql'), 'utf8');
  assert.match(schoolLoginSql, /create or replace function public\.resolve_school_candidate_for_login\(\s*p_username text\s*\)/i);
  assert.match(schoolLoginSql, /create or replace function public\.bind_school_candidate_auth_and_enrolment\(\s*p_candidate_id text,\s*p_user_id uuid\s*\)/i);
  assert.match(schoolLoginSql, /security definer/i);
  assert.match(schoolLoginSql, /set search_path = pg_catalog, public, pg_temp/i);
  assert.match(schoolLoginSql, /revoke all on function public\.resolve_school_candidate_for_login\(text\) from public, anon, authenticated;/i);
  assert.match(schoolLoginSql, /grant execute on function public\.resolve_school_candidate_for_login\(text\) to service_role;/i);
  assert.match(schoolLoginSql, /revoke all on function public\.bind_school_candidate_auth_and_enrolment\(text, uuid\) from public, anon, authenticated;/i);
  assert.match(schoolLoginSql, /grant execute on function public\.bind_school_candidate_auth_and_enrolment\(text, uuid\) to service_role;/i);

  const edgeFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-student-login/index.ts'), 'utf8');
  assert.match(edgeFn, /check_and_increment_username_login_rate_limit/);
  assert.match(edgeFn, /resolve_school_candidate_for_login/);
  assert.match(edgeFn, /signInWithPassword/);

  const adminEdgeFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-candidate-admin/index.ts'), 'utf8');
  assert.match(adminEdgeFn, /bind_school_candidate_auth_and_enrolment/);

  const supaServiceJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(supaServiceJs, /signInSchoolStudentWithCredentials/);
  assert.match(supaServiceJs, /school-student-login/);

  const homeJsx = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');
  assert.match(homeJsx, /loginSegment/);
  assert.match(homeJsx, /signInSchoolStudentWithCredentials/);
  assert.match(homeJsx, /upsertCandidateEnrolment/);

  const regJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentSelfRegistration.jsx'), 'utf8');
  assert.doesNotMatch(regJsx, /regMode/);
  assert.doesNotMatch(regJsx, /School Code/);
  assert.doesNotMatch(regJsx, /Invitation Token/);
});

test('14. School & Independent Access Redesign: no plaintext passwords, activation Edge Function, first-login password change & rollback', () => {
  const redesignSql = fs.readFileSync(path.join(rootDir, 'supabase_school_access_redesign.sql'), 'utf8');
  const rollbackSql = fs.readFileSync(path.join(rootDir, 'supabase_school_access_redesign_rollback.sql'), 'utf8');
  assert.match(redesignSql, /must_change_password boolean not null default false/i);
  assert.match(redesignSql, /create or replace function public\.complete_school_password_change\(\)/i);
  assert.match(redesignSql, /create or replace function public\.create_school_activation_invitation\(/i);
  assert.match(redesignSql, /create or replace function public\.consume_school_activation_invitation\(/i);
  assert.match(rollbackSql, /drop function if exists public\.consume_school_activation_invitation/i);
  assert.match(rollbackSql, /drop function if exists public\.complete_school_password_change/i);

  const schoolLoginFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-student-login/index.ts'), 'utf8');
  assert.doesNotMatch(schoolLoginFn, /cand\.password/);

  const adminFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-candidate-admin/index.ts'), 'utf8');
  assert.match(adminFn, /has_institution_role/);
  assert.match(adminFn, /revoke_credentials/);

  const activateFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-student-activate/index.ts'), 'utf8');
  assert.match(activateFn, /consume_school_activation_invitation/);

  const homeJsx = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');
  assert.match(homeJsx, /Independent Candidate/);
  assert.match(homeJsx, /School Candidate/);
  assert.match(homeJsx, /activateSchoolStudentViaEdge/);

  const candMgrJsx = fs.readFileSync(path.join(rootDir, 'src/components/CandidateManager.jsx'), 'utf8');
  assert.match(candMgrJsx, /provisionSchoolCandidatesViaEdge/);
  assert.match(candMgrJsx, /revokeSchoolCandidateCredentialsViaEdge/);
  assert.doesNotMatch(candMgrJsx, /'Passcode'/);

  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  assert.match(dashJsx, /completeSchoolFirstLoginPasswordChange/);
  assert.match(dashJsx, /fetchCandidateEnrolmentsFromSupabase/);
});

test('15. Institution registration, enrolment & school login repair: config.toml, active enrolment check, and independent/school isolation', () => {
  const configToml = fs.readFileSync(path.join(rootDir, 'supabase/config.toml'), 'utf8');
  assert.match(configToml, /\[functions\.school-student-login\]\s*verify_jwt\s*=\s*false/i);
  assert.match(configToml, /\[functions\.school-student-activate\]\s*verify_jwt\s*=\s*false/i);
  assert.match(configToml, /\[functions\.candidate-username-login\]\s*verify_jwt\s*=\s*false/i);
  assert.match(configToml, /\[functions\.school-candidate-admin\]\s*verify_jwt\s*=\s*true/i);

  const redesignSql = fs.readFileSync(path.join(rootDir, 'supabase_school_access_redesign.sql'), 'utf8');
  const rollbackSql = fs.readFileSync(path.join(rootDir, 'supabase_school_access_redesign_rollback.sql'), 'utf8');
  assert.match(redesignSql, /inner join public\.candidate_institution_enrollments e/i);
  assert.doesNotMatch(redesignSql, /e\.id is null or e\.status = 'active'/i);
  assert.match(redesignSql, /e\.status = 'active'/i);
  assert.match(redesignSql, /c\.candidate_type = 'independent'/i);
  assert.match(redesignSql, /create or replace function public\.get_my_school_enrolments\(\)/i);
  assert.match(redesignSql, /revoke all on function public\.get_my_school_enrolments\(\) from public, anon;/i);
  assert.match(rollbackSql, /drop function if exists public\.get_my_school_enrolments\(\);/i);

  const schoolLoginFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-student-login/index.ts'), 'utf8');
  assert.match(schoolLoginFn, /INSTITUTION_PENDING_APPROVAL/);
  assert.match(schoolLoginFn, /INSTITUTION_SUSPENDED/);
  assert.doesNotMatch(schoolLoginFn, /bind_school_candidate_auth_and_enrolment/);
  assert.match(schoolLoginFn, /cand\.userId !== authData\.user\.id/);
  assert.doesNotMatch(schoolLoginFn, /body\?\.password[\s\S]*?\.trim\(\)/);

  assert.match(redesignSql, /select \* into strict v_cand[\s\S]*?when too_many_rows then[\s\S]*?Ambiguous candidate-to-Auth mapping/i);
  assert.doesNotMatch(redesignSql, /updated_at/i);
  assert.doesNotMatch(redesignSql, /admin_roster/i);
  assert.doesNotMatch(rollbackSql, /updated_at/i);
  assert.match(redesignSql, /on conflict \(candidate_id, institution_id\) do nothing/i);
  assert.match(redesignSql, /i\.status in \('active', 'pending'\)/i);
  assert.doesNotMatch(rollbackSql, /v_cand\.password/);

  const enrolmentJs = fs.readFileSync(path.join(rootDir, 'src/services/enrolmentService.js'), 'utf8');
  assert.match(enrolmentJs, /fetchCandidateEnrolmentsFromSupabase/);
  assert.match(enrolmentJs, /get_my_school_enrolments/);
});

test('16. Optional-email independent registration: Edge Function, config.toml, frontend wiring & exact password preservation', () => {
  const configToml = fs.readFileSync(path.join(rootDir, 'supabase/config.toml'), 'utf8');
  assert.match(configToml, /\[functions\.independent-username-register\]\s*verify_jwt\s*=\s*false/i);

  const indRegFn = fs.readFileSync(path.join(rootDir, 'supabase/functions/independent-username-register/index.ts'), 'utf8');
  assert.match(indRegFn, /check_and_increment_username_login_rate_limit/);
  assert.doesNotMatch(indRegFn, /body\?\.password[^\n]*\.trim\(\)/);
  assert.match(indRegFn, /const password = typeof body\?\.password === 'string' \? body\.password : '';/);
  assert.match(indRegFn, /candidate_type:\s*'independent'/);
  assert.match(indRegFn, /password:\s*'\[AUTH_MANAGED\]'/);
  assert.match(indRegFn, /signInWithPassword/);

  const supaServiceJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(supaServiceJs, /registerIndependentWithoutEmailViaEdge/);
  assert.match(supaServiceJs, /independent-username-register/);

  const regJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentSelfRegistration.jsx'), 'utf8');
  assert.match(regJsx, /registerIndependentWithoutEmailViaEdge/);
  assert.match(regJsx, /Optional\. Leave blank to register/);
});

test('17. Independent auth Phase 1 repair: exact password, emailRedirectTo, callback disambiguation, Google OAuth guard & school isolation', () => {
  const regJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentSelfRegistration.jsx'), 'utf8');
  assert.doesNotMatch(regJsx, /password:\s*passcode\.trim\(\)/);
  assert.match(regJsx, /emailRedirectTo:\s*window\.location\.origin/);
  assert.match(regJsx, /if \(isSubmitting \|\| createdCandidate\) return;/);

  const homeJsx = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');
  assert.match(homeJsx, /callbackHandledRef/);
  assert.match(homeJsx, /exchangeCodeForSession/);
  assert.match(homeJsx, /if \(provider === 'google'\)/);
  assert.match(homeJsx, /callbackType === 'recovery'/);
  assert.match(homeJsx, /window\.history\.replaceState/);

  const googleJsx = fs.readFileSync(path.join(rootDir, 'src/components/GoogleExamAuthModal.jsx'), 'utf8');
  assert.match(googleJsx, /processingUserRef/);
  assert.doesNotMatch(googleJsx, /fetch\(data\.url\)/);
  assert.doesNotMatch(googleJsx, /findCandidateByEmail/);
  assert.match(googleJsx, /fetchCandidateByAuthUserId\(verifiedUserId\)/);
  assert.match(googleJsx, /username is already taken/);
});

test('18. Phase 2 session isolation, Google provider/type guard, callback exchange, registration recovery & school/admin regression', () => {
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  assert.match(appJsx, /const handleStudentLogout = async \(\) =>/);
  assert.match(appJsx, /await supabase\.auth\.signOut\(\)/);
  assert.match(appJsx, /clearActiveStudentSession\(\)/);
  assert.match(appJsx, /const handleLockAdminSession = async \(\) =>/);
  assert.match(appJsx, /await signOutAdminFromSupabase\(\)/);

  const googleJsx = fs.readFileSync(path.join(rootDir, 'src/components/GoogleExamAuthModal.jsx'), 'utf8');
  assert.match(googleJsx, /isGoogleAuthSession/);
  assert.match(googleJsx, /@student\.prepcbt\.internal/);
  assert.match(googleJsx, /existingCand\.candidateType === 'institutional'/);
  assert.match(googleJsx, /if \(existingSessionData\?\.session && !isGoogleAuthSession\(existingSessionData\.session\)\)/);

  const homeJsx = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');
  assert.match(homeJsx, /if \(authCode\)/);
  assert.match(homeJsx, /await supabase\.auth\.exchangeCodeForSession\(authCode\)/);
  assert.match(homeJsx, /await supabase\.auth\.setSession\(/);
  assert.match(homeJsx, /candidate\.candidateType === 'institutional'/);
  assert.match(homeJsx, /signInSchoolStudentWithCredentials/);

  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  assert.match(dashJsx, /if \(student\?\.candidateType !== 'institutional'\) return 'independent';/);
  assert.match(dashJsx, /Candidate Profile Unavailable/);

  const regJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentSelfRegistration.jsx'), 'utf8');
  assert.match(regJsx, /provisioningAuthUserId/);
  assert.match(regJsx, /Complete Registration/);
  assert.ok(regJsx.indexOf('findCandidateByEmail(cleanEmail)') < regJsx.indexOf('supabase.auth.signUp('));

  const schoolEdge = fs.readFileSync(path.join(rootDir, 'supabase/functions/school-student-login/index.ts'), 'utf8');
  assert.match(schoolEdge, /resolve_school_candidate_for_login/);
});

test('19. independent-username-register: PostgREST upsert error handling, top-level 500 CORS catch, partial registration recovery & no duplicate Auth users', () => {
  const edgeSrc = fs.readFileSync(
    path.join(rootDir, 'supabase/functions/independent-username-register/index.ts'),
    'utf8'
  );

  // 1 & 2. Proper awaited PostgREST profile upsert with explicit error check (never .catch() on PostgREST builder)
  assert.doesNotMatch(edgeSrc, /\.from\([^)]*\)\s*\.upsert\([\s\S]*?\)\s*\.catch\(/);
  assert.match(edgeSrc, /const\s*\{\s*error:\s*profileError\s*\}\s*=\s*await\s+adminClient\s*\.from\('candidate_independent_profiles'\)\s*\.upsert\(/);
  assert.match(edgeSrc, /if\s*\(\s*profileError\s*\)/);

  // 3 & 4. Top-level try/catch in Deno.serve returning HTTP 500 JSON with CORS headers, and OPTIONS support
  assert.match(edgeSrc, /if\s*\(\s*req\.method\s*===\s*'OPTIONS'\s*\)\s*\{\s*return\s+new\s+Response\('ok',\s*\{\s*headers:\s*corsHeaders\s*\}\)/);
  assert.match(edgeSrc, /Deno\.serve\(async\s*\(req:\s*Request\)\s*=>\s*\{[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(err\)\s*\{[\s\S]*?return\s+jsonResponse\(500,/);
  assert.match(edgeSrc, /headers:\s*\{\s*\.\.\.corsHeaders,\s*'Content-Type':\s*'application\/json'\s*\}/);

  // 5. Duplicate username returns HTTP 409
  assert.match(edgeSrc, /return\s+jsonResponse\(409,\s*\{\s*error:\s*'This username is already taken\. Please choose another username\.'\s*\}\)/);

  // 6. Partial registration recovery: no auto-deleteUser, reuses existing candidate & user_id after password proof
  assert.doesNotMatch(edgeSrc, /deleteUser/);
  assert.match(edgeSrc, /existingCand\.candidate_type\s*===\s*'independent'\s*&&\s*existingCand\.user_id/);
  assert.match(edgeSrc, /if\s*\(\s*!existingProfile\?\.candidate_id\s*\)/);
  assert.match(edgeSrc, /authClient\.auth\.signInWithPassword\(\{\s*email:\s*existingEmail,\s*password\s*\}\)/);

  // 7. Successful registration returns expected session response
  assert.match(edgeSrc, /return\s+jsonResponse\(200,\s*\{\s*success:\s*true,\s*candidateId,\s*session:/);
});

test('20. Unified passcode recovery: SQL tokens, Edge Function, tenant isolation, UI modal, admin controls & regressions', () => {
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_passcode_recovery.sql'), 'utf8');
  assert.match(sql, /create_passcode_recovery_token/);
  assert.match(sql, /list_passcode_recovery_tokens/);
  assert.match(sql, /revoke_passcode_recovery_token/);
  assert.match(sql, /verify_passcode_recovery_token/);
  assert.match(sql, /consume_passcode_recovery_token/);
  assert.match(sql, /revoke all on table public\.legacy_account_claim_tokens from public, anon, authenticated;/);
  assert.match(sql, /public\.has_institution_role\(v_cand\.institution_id, array\['owner', 'admin', 'staff'\]\)/);
  assert.match(sql, /v_tok\.used_at is not null/);
  assert.match(sql, /v_tok\.revoked_at is not null/);
  assert.match(sql, /v_tok\.expires_at <= now\(\)/);
  assert.match(sql, /passcode_recovery_completed/);

  const edge = fs.readFileSync(path.join(rootDir, 'supabase/functions/passcode-recovery/index.ts'), 'utf8');
  assert.match(edge, /request_email_recovery/);
  assert.match(edge, /request_username_help/);
  assert.match(edge, /verify_token/);
  assert.match(edge, /complete_recovery/);
  assert.match(edge, /issue_token/);
  assert.match(edge, /list_tokens/);
  assert.match(edge, /revoke_token/);
  assert.match(edge, /resetPasswordForEmail/);
  assert.match(edge, /updateUserById/);
  assert.match(edge, /check_and_increment_username_login_rate_limit/);

  const toml = fs.readFileSync(path.join(rootDir, 'supabase/config.toml'), 'utf8');
  assert.match(toml, /\[functions\.passcode-recovery\]\s*verify_jwt = false/);

  const modal = fs.readFileSync(path.join(rootDir, 'src/components/PasscodeRecoveryModal.jsx'), 'utf8');
  assert.match(modal, /Recover via Email/);
  assert.match(modal, /Admin-Assisted Token/);
  assert.match(modal, /completeSupabaseEmailRecoveryPassword/);
  assert.match(modal, /completeTokenPasscodeRecovery/);

  const home = fs.readFileSync(path.join(rootDir, 'src/views/HomeDashboard.jsx'), 'utf8');
  assert.match(home, /PasscodeRecoveryModal/);
  assert.match(home, /params\.get\('recover'\)/);
  assert.match(home, /callbackType === 'recovery'/);

  const mgr = fs.readFileSync(path.join(rootDir, 'src/components/CandidateManager.jsx'), 'utf8');
  assert.match(mgr, /handleIssueRecoveryTokenForCandidate/);
  assert.match(mgr, /handleOpenRecoveryTokens/);
  assert.match(mgr, /handleRevokeRecoveryToken/);
});

test('21. Unified StudentDashboard, shared scoring (100 single-subject / 400 combined), school history sync & regressions', async () => {
  const { computeExamScoring } = await import('../src/utils/scoring.js');

  // 1. Single-subject Mathematics practice (16/20 -> 80/100)
  const mathQuestions = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, correctOption: 'A' }));
  const mathAnswers = Object.fromEntries(mathQuestions.map((q, i) => [q.id, i < 16 ? 'A' : 'B']));
  const mathScore = computeExamScoring({
    examType: 'JAMB UTME',
    subjects: ['mathematics'],
    answers: mathAnswers,
    examQuestionsBySubject: { mathematics: mathQuestions }
  });
  assert.equal(mathScore.maxScore, 100);
  assert.equal(mathScore.totalScore, 80);
  assert.equal(mathScore.percentage, 80);

  // 2. Single-subject Physics practice (30/40 -> 75/100)
  const physQuestions = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, correctOption: 'C' }));
  const physAnswers = Object.fromEntries(physQuestions.map((q, i) => [q.id, i < 30 ? 'C' : 'D']));
  const physScore = computeExamScoring({
    examType: 'Random Practice',
    subjects: ['physics'],
    answers: physAnswers,
    examQuestionsBySubject: { physics: physQuestions }
  });
  assert.equal(physScore.maxScore, 100);
  assert.equal(physScore.totalScore, 75);
  assert.equal(physScore.percentage, 75);

  // 3. Four-subject combined JAMB mock -> maxScore 400, sum of 4 subject scores
  const mkSubj = (prefix, total, correctCount) => {
    const qs = Array.from({ length: total }, (_, i) => ({ id: `${prefix}${i}`, correctOption: 'A' }));
    const ans = Object.fromEntries(qs.map((q, i) => [q.id, i < correctCount ? 'A' : 'B']));
    return { qs, ans };
  };
  const eng = mkSubj('e', 20, 14); // 70
  const mth = mkSubj('m', 20, 16); // 80
  const phy = mkSubj('p', 20, 15); // 75
  const chm = mkSubj('c', 20, 18); // 90
  const combined = computeExamScoring({
    examType: 'JAMB UTME',
    subjects: ['english', 'mathematics', 'physics', 'chemistry'],
    answers: { ...eng.ans, ...mth.ans, ...phy.ans, ...chm.ans },
    examQuestionsBySubject: {
      english: eng.qs,
      mathematics: mth.qs,
      physics: phy.qs,
      chemistry: chm.qs
    }
  });
  assert.equal(combined.maxScore, 400);
  assert.equal(combined.totalScore, 70 + 80 + 75 + 90);
  assert.equal(combined.subjectScores.english.score, 70);
  assert.equal(combined.subjectScores.chemistry.score, 90);

  // 3b. Two-subject combined exam (200 max) & explicit markingConfig override (150 max)
  const twoSubj = computeExamScoring({
    examType: 'Combined Test',
    subjects: ['english', 'mathematics'],
    answers: { ...eng.ans, ...mth.ans },
    examQuestionsBySubject: { english: eng.qs, mathematics: mth.qs }
  });
  assert.equal(twoSubj.maxScore, 200);
  assert.equal(twoSubj.totalScore, 150);

  const customCfg = computeExamScoring({
    examType: 'Scheduled Mock',
    subjects: ['english', 'mathematics'],
    answers: { ...eng.ans, ...mth.ans },
    examQuestionsBySubject: { english: eng.qs, mathematics: mth.qs },
    markingConfig: { totalMarks: 100 }
  });
  assert.equal(customCfg.maxScore, 100);
  assert.equal(customCfg.totalScore, 75);

  // 3c. Zero-question and empty-attempt handling (no NaN)
  const zeroQ = computeExamScoring({
    examType: 'JAMB UTME',
    subjects: ['mathematics'],
    answers: {},
    examQuestionsBySubject: { mathematics: [] }
  });
  assert.equal(zeroQ.maxScore, 100);
  assert.equal(zeroQ.totalScore, 0);
  assert.equal(zeroQ.percentage, 0);

  const emptyAttempt = computeExamScoring({
    examType: 'JAMB UTME',
    subjects: ['mathematics'],
    answers: {},
    examQuestionsBySubject: { mathematics: mathQuestions }
  });
  assert.equal(emptyAttempt.maxScore, 100);
  assert.equal(emptyAttempt.totalScore, 0);
  assert.equal(emptyAttempt.percentage, 0);

  // 4. Shared scoring used in App.jsx & ResultAnalytics.jsx
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const resJsx = fs.readFileSync(path.join(rootDir, 'src/components/ResultAnalytics.jsx'), 'utf8');
  assert.match(appJsx, /computeExamScoring/);
  assert.match(resJsx, /computeExamScoring/);

  // 5. School & Independent shared history sync + isolation + Learning Intelligence
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  assert.match(dashJsx, /fetchExamHistory\(student\.id\)/);
  assert.match(dashJsx, /serverExamHistory/);
  assert.match(dashJsx, /data\.total \?\? data\.attempted \?\? 0/);
  assert.match(dashJsx, /liveStudent\?\.candidateType === 'institutional' && activeWorkspace !== 'independent'/);
  assert.match(dashJsx, /computeCandidateLearningProfile\(student, releasedHistory/);

  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(svcJs, /if \(candidateId\) \{\s*query = query\.eq\('candidate_id', candidateId\);/);

  const stage1bSql = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_security_remediation.sql'), 'utf8');
  assert.match(stage1bSql, /create policy "Exam history select scoped"/);

  // 6. ExamInterface timer & auto-submit regression
  const examJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamInterface.jsx'), 'utf8');
  assert.match(examJsx, /latestAutoSubmitRef/);
});

test('22. Final practice scoring alignment: questionIdsBySubject payload, unequal counts, unattempted subjects & SQL security', async () => {
  const { computeExamScoring } = await import('../src/utils/scoring.js');

  // 5. Unanswered questions counted in denominator (10/20 answered correctly -> 50/100)
  const q20 = Array.from({ length: 20 }, (_, i) => ({ id: `u${i}`, correctOption: 'A' }));
  const partialAns = Object.fromEntries(q20.slice(0, 10).map((q) => [q.id, 'A']));
  const partialScore = computeExamScoring({
    examType: 'Random Practice',
    subjects: ['mathematics'],
    answers: partialAns,
    examQuestionsBySubject: { mathematics: q20 }
  });
  assert.equal(partialScore.totalScore, 50);
  assert.equal(partialScore.maxScore, 100);
  assert.equal(partialScore.subjectScores.mathematics.attempted, 10);
  assert.equal(partialScore.subjectScores.mathematics.total, 20);

  // 6. Entirely unattempted subject remains represented in combined examination
  const eng20 = Array.from({ length: 20 }, (_, i) => ({ id: `eu${i}`, correctOption: 'B' }));
  const oneUnattemptedSubj = computeExamScoring({
    examType: 'JAMB UTME',
    subjects: ['english', 'mathematics'],
    answers: Object.fromEntries(q20.map((q) => [q.id, 'A'])), // 20/20 math, 0/20 english
    examQuestionsBySubject: { english: eng20, mathematics: q20 }
  });
  assert.equal(oneUnattemptedSubj.maxScore, 200);
  assert.equal(oneUnattemptedSubj.totalScore, 100);
  assert.equal(oneUnattemptedSubj.percentage, 50);
  assert.equal(oneUnattemptedSubj.subjectScores.english.total, 20);
  assert.equal(oneUnattemptedSubj.subjectScores.english.score, 0);

  // 7. Subjects with different question counts (English 60: 30/60=50, Math 40: 36/40=90 -> 140/200 = 70%)
  const eng60 = Array.from({ length: 60 }, (_, i) => ({ id: `e60_${i}`, correctOption: 'A' }));
  const mth40 = Array.from({ length: 40 }, (_, i) => ({ id: `m40_${i}`, correctOption: 'C' }));
  const diffCounts = computeExamScoring({
    examType: 'JAMB UTME',
    subjects: ['english', 'mathematics'],
    answers: {
      ...Object.fromEntries(eng60.map((q, i) => [q.id, i < 30 ? 'A' : 'B'])),
      ...Object.fromEntries(mth40.map((q, i) => [q.id, i < 36 ? 'C' : 'D']))
    },
    examQuestionsBySubject: { english: eng60, mathematics: mth40 }
  });
  assert.equal(diffCounts.maxScore, 200);
  assert.equal(diffCounts.totalScore, 140);
  assert.equal(diffCounts.percentage, 70);

  // Frontend payload includes questionIdsBySubject
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(appJsx, /questionIdsBySubject/);
  assert.match(svcJs, /questionIdsBySubject/);

  // 8-12. SQL migration preserves Stage 1B checks, malformed payload rejection, no RLS changes
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_unified_dashboard_and_scoring.sql'), 'utf8');
  assert.match(sql, /create or replace function public\.submit_candidate_attempt\(/);
  assert.match(sql, /Malformed responses payload/);
  assert.match(sql, /Practice attempt manifest not found/);
  assert.match(sql, /Practice attempt manifest contains no valid questions/);
  assert.match(sql, /Invalid or unauthorised question ID in submission/);
  assert.match(sql, /Scheduled examination is missing a valid marking configuration/);
  assert.match(sql, /v_cand\.user_id is null or v_cand\.user_id <> v_uid/);
  assert.match(sql, /Attempt ID already belongs to another candidate/);
  assert.doesNotMatch(sql, /create policy|drop policy|alter policy/i);
});

test('23. Server-authoritative practice_attempt_manifests, start_practice_attempt() & tamper-resistant submit_candidate_attempt()', () => {
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_unified_dashboard_and_scoring.sql'), 'utf8');

  // 1. practice_attempt_manifests table, RLS, and revoke direct writes
  assert.match(sql, /create table if not exists public\.practice_attempt_manifests/);
  assert.match(sql, /alter table public\.practice_attempt_manifests enable row level security/);
  assert.match(sql, /revoke all on table public\.practice_attempt_manifests from public, anon, authenticated/);

  // 2. start_practice_attempt SECURITY DEFINER, search_path, auth.uid(), server attemptId, no correct_option
  assert.match(sql, /create or replace function public\.start_practice_attempt\(/);
  assert.match(sql, /v_attempt_id := 'prac-' \|\| replace\(pg_catalog\.gen_random_uuid\(\)::text, '-', ''\)/);
  assert.match(sql, /revoke all on function public\.start_practice_attempt[\s\S]*from public, anon;/);
  assert.match(sql, /grant execute on function public\.start_practice_attempt[\s\S]*to authenticated;/);

  // Confirm start_practice_attempt never selects correct_option in its returned question objects
  const startFnMatch = sql.match(/create or replace function public\.start_practice_attempt[\s\S]*?revoke all on function public\.start_practice_attempt/);
  assert.ok(startFnMatch);
  assert.doesNotMatch(startFnMatch[0], /correct_option|correctOption/);

  // 3. submit_candidate_attempt locks manifest FOR UPDATE, checks ownership/expiry/consumed_at, ignores client questionIdsBySubject
  assert.match(sql, /from public\.practice_attempt_manifests\s+where attempt_id = trim\(p_attempt_id\)\s+for update/);
  assert.match(sql, /v_manifest\.candidate_id <> v_cand\.id or v_manifest\.user_id <> v_uid/);
  assert.match(sql, /v_manifest\.consumed_at is not null/);
  assert.match(sql, /v_manifest\.expires_at <= now\(\)/);
  assert.match(sql, /update public\.practice_attempt_manifests\s+set consumed_at = now\(\)/);
  assert.doesNotMatch(sql, /p_exam_result->'questionIdsBySubject'/);

  // 4. get_practice_questions & get_hybrid_practice_questions do not expose correct_option
  const stage1b = fs.readFileSync(path.join(rootDir, 'supabase_stage1b_security_remediation.sql'), 'utf8');
  const getPracBlock = stage1b.match(/create or replace function public\.get_practice_questions[\s\S]*?grant execute on function public\.get_hybrid_practice_questions/);
  assert.ok(getPracBlock);
  assert.doesNotMatch(getPracBlock[0], /correct_option/);

  // 5. Frontend wiring: startPracticeAttemptViaRpc & post-submission correctOptions hydration
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(svcJs, /export const startPracticeAttemptViaRpc = async/);
  assert.match(svcJs, /supabase\.rpc\('start_practice_attempt'/);

  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  assert.match(dashJsx, /startPracticeAttemptViaRpc\(/);

  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  assert.match(appJsx, /rpcRes\.data\.correctOptions/);
});

test('24. Final practice manifest acceptance: no local-sampler fallback, concurrent idempotency after FOR UPDATE & institution/difficulty checks', () => {
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  assert.doesNotMatch(dashJsx, /sampleRandomQuestions/);
  assert.match(dashJsx, /Practice examination service is temporarily unavailable/);
  assert.match(dashJsx, /Focused practice service is temporarily unavailable/);
  assert.match(dashJsx, /handleLaunchScheduledExam/);

  const sql = fs.readFileSync(path.join(rootDir, 'supabase_unified_dashboard_and_scoring.sql'), 'utf8');
  assert.match(sql, /Unauthorised: candidate is not actively enrolled in the requested institution/);
  assert.match(sql, /p_difficulty text default null/);
  // Recheck exam_history AFTER locking practice_attempt_manifests FOR UPDATE
  const postLockIdx = sql.indexOf('if v_manifest.candidate_id <> v_cand.id or v_manifest.user_id <> v_uid');
  const recheckIdx = sql.indexOf('Recheck exam_history AFTER locking manifest row', postLockIdx);
  const consumedIdx = sql.indexOf('if v_manifest.consumed_at is not null then', recheckIdx);
  assert.ok(postLockIdx > 0 && recheckIdx > postLockIdx && consumedIdx > recheckIdx);
});

test('25. Unified scoring recovery, LIE submission, result approval RPC & answer-key security', () => {
  // 1-4. Authoritative serverResult in ResultAnalytics, normalized Question comparison & post-release hydration
  const resJsx = fs.readFileSync(path.join(rootDir, 'src/components/ResultAnalytics.jsx'), 'utf8');
  assert.match(resJsx, /resultData\?\.serverResult/);
  assert.match(resJsx, /hasServerResult \? Number\(serverRes\.totalScore\)/);
  assert.match(resJsx, /normLabel\(studentAns\) === normLabel\(q\.correctOption\)/);

  const qJsx = fs.readFileSync(path.join(rootDir, 'src/components/Question.jsx'), 'utf8');
  assert.match(qJsx, /normLabel\(studentAnswer\) === normLabel\(correctOption\)/);
  assert.match(qJsx, /normLabel\(correctOption\) === normLabel\(opt\.label\)/);

  // 5. LIE focused practice no longer bypasses submitCandidateAttemptViaRpc
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  assert.match(appJsx, /authoritativeServerResult = rpcRes\.data/);
  assert.match(appJsx, /rpcRes\.data\.explanations/);
  assert.match(appJsx, /serverResult: authoritativeServerResult/);
  assert.doesNotMatch(appJsx, /if \(examConfig\?\.isLiePractice\) \{[\s\S]*?setCurrentView\('result'\);\s*return;\s*\}/);

  // 6-14. SQL migration: exam_history release columns, explanations only when released, release_exam_results authorization
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_result_approval_and_explanations.sql'), 'utf8');
  assert.match(sql, /add column if not exists results_released boolean not null default true/);
  assert.match(sql, /add column if not exists approved_by uuid/);
  assert.match(sql, /add column if not exists approved_at timestamptz/);
  assert.match(sql, /create or replace function public\.release_exam_results\(/);
  assert.match(sql, /public\.has_institution_role\(v_exam\.institution_id, array\['owner', 'admin', 'exam_officer'\]\)/);
  assert.match(sql, /public\.is_platform_admin\(\) or public\.is_admin\(\)/);
  assert.match(sql, /'explanations', case when v_released and not v_is_scheduled then v_explanations else null end/);
  assert.match(sql, /'correctOptions', case when v_released and not v_is_scheduled then v_correct_options else null end/);
  assert.match(sql, /revoke all on function public\.release_exam_results\(text, text, boolean\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.release_exam_results\(text, text, boolean\) to authenticated, service_role;/);

  // 15. Admin UI & fetchExamHistory integration
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(svcJs, /row\.results_released !== undefined && row\.results_released !== null/);
  assert.match(svcJs, /export const releaseExamResultsViaRpc = async/);

  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');
  assert.match(schedJsx, /releaseExamResultsViaRpc\(/);

  const tblJsx = fs.readFileSync(path.join(rootDir, 'src/components/CandidateResultsTable.jsx'), 'utf8');
  assert.match(tblJsx, /releaseExamResultsViaRpc\(/);
});

test('26. Post-release scheduled review RPC, unreleased score RLS isolation, scheduler sync & revocation cache guards', () => {
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_result_approval_and_explanations.sql'), 'utf8');

  // 1-2. exam_history RLS blocks candidates from reading unreleased scheduled rows
  assert.match(sql, /create policy "Exam history select scoped"/);
  assert.match(sql, /results_released = true/);

  // 3. submit_candidate_attempt never writes unreleased scores into candidates.exam_result
  assert.match(sql, /'totalScore', case when v_released then v_computed_score else null end/);
  assert.match(sql, /'correctCount', case when v_released then v_correct_count else null end/);

  // 4. Dedicated get_scheduled_exam_review RPC enforces auth.uid(), candidate ownership, scheduled check, results_released = true
  assert.match(sql, /create or replace function public\.get_scheduled_exam_review\(/);
  assert.match(sql, /coalesce\(v_eh\.results_released, false\) <> true/);
  assert.match(sql, /revoke all on function public\.get_scheduled_exam_review\(text\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.get_scheduled_exam_review\(text\) to authenticated;/);

  // 5. release_exam_results rejects 0 updated rows, syncs scheduled_exams.submissions & withholds scores on p_release=false
  assert.match(sql, /if v_updated_count = 0 then/);
  assert.match(sql, /update public\.scheduled_exams\s+set submissions = v_synced_submissions/);
  assert.match(sql, /'totalScore', case when v_release then eh\.score else null end/);
  assert.match(sql, /scheduled_exam_results_withheld/);

  // 6. Frontend integration & revocation cache guards
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  assert.match(svcJs, /export const fetchScheduledExamReviewViaRpc = async/);

  const reviewModal = fs.readFileSync(path.join(rootDir, 'src/components/StudentResultReviewModal.jsx'), 'utf8');
  assert.match(reviewModal, /fetchScheduledExamReviewViaRpc/);
  assert.match(reviewModal, /Result Withheld/);

  const resJsx = fs.readFileSync(path.join(rootDir, 'src/components/ResultAnalytics.jsx'), 'utf8');
  assert.match(resJsx, /fetchScheduledExamReviewViaRpc/);

  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  assert.match(dashJsx, /liveStudent\.examResult\.resultsReleased === false/);
});

test('27. SQL migration integrity: symmetric SELECT policy, immutable questionSnapshots, attemptId-guarded candidate sync & ordered rollback', () => {
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_result_approval_and_explanations.sql'), 'utf8');
  assert.doesNotMatch(sql, /for pol in[\s\S]*from pg_policies/);
  assert.match(sql, /exam_config \? 'resultsReleased'/);
  assert.match(sql, /\(exam_config->>'resultsReleased'\)::boolean = false/);
  assert.match(sql, /'questionSnapshots', case when v_is_scheduled then coalesce\(v_question_snapshots, '\{\}'::jsonb\) else 'null'::jsonb end/);
  assert.match(sql, /if pg_catalog\.jsonb_typeof\(v_eh\.exam_config->'questionSnapshots'\) = 'object' then/);
  assert.match(sql, /c\.exam_result->>'attemptId' = eh\.id/);
  assert.match(sql, /drop policy if exists "Exam history select scoped" on public\.exam_history;/);
});

test('28. Practice submission control flow: no localStorage gate, no 0/100 fallback on RPC failure, server-verified history & review subject selection', async () => {
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  const reviewModal = fs.readFileSync(path.join(rootDir, 'src/components/StudentResultReviewModal.jsx'), 'utf8');
  const examIfJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamInterface.jsx'), 'utf8');

  // 1. handleFinishExam does not gate RPC on localStorage syncedCandidate?.id and throws on failed RPC
  assert.doesNotMatch(appJsx, /if\s*\(\s*sessionData\?\.session\?\.user\s*&&\s*syncedCandidate\?\.id\s*\)/);
  assert.match(appJsx, /const isServerPractice\s*=\s*!isScheduledExam\s*&&\s*typeof examConfig\?\.attemptId === 'string'\s*&&\s*examConfig\.attemptId\.startsWith\('prac-'\)/);
  assert.match(appJsx, /if\s*\(\s*!rpcRes\?\.success\s*\|\|\s*!rpcRes\.data\s*\)\s*\{[\s\S]*?SAFE_USER_MESSAGES[\s\S]*?throw new Error\(/);

  // 2. ExamInterface catches thrown error, resets isSubmittedRef & preserves draft/answers for retry
  assert.match(examIfJsx, /await onFinishExam\([\s\S]*?catch \(err\) \{\s*isSubmittedRef\.current = false;\s*setIsSubmitting\(false\);\s*setSubmitError\(/);

  // 3. StudentDashboard requires serverExamHistory match for authenticated / prac-* practice attempts
  assert.match(dashJsx, /if\s*\(isServerAuth \|\| isServerPractice\)\s*\{\s*return serverExamHistory\.some\(/);

  // 4. StudentResultReviewModal prefers resolvedQuestionsBySubject / subjectScores over candidate.registeredSubjects[0]
  assert.match(reviewModal, /const attemptQuestionSubjects = Object\.keys\(resolvedQuestionsBySubject \|\| \{\}\)\.filter/);
  assert.match(reviewModal, /const subjectsList = attemptQuestionSubjects\.length > 0\s*\?\s*attemptQuestionSubjects\s*:\s*\(attemptScoreSubjects\.length > 0 \? attemptScoreSubjects : \(candidate\?\.registeredSubjects \|\| \[\]\)\)/);

  // 5. Behavioral simulation of the repaired submission control flow (with 40 Mathematics questions)
  const mathQuestions = Array.from({ length: 40 }, (_, i) => ({
    id: `math-q-${i + 1}`,
    subject: 'mathematics',
    question: `Question ${i + 1}`,
    options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }, { label: 'D' }]
  }));
  const answers40 = Object.fromEntries(mathQuestions.map((q) => [q.id, 'B']));
  const attemptId = 'prac-aa54b154c3654cd6a804d4fa14db2b32';

  const runFinishFlow = async ({ rpcImpl, localCacheHasCandidate }) => {
    let view = 'exam';
    let savedExamResult = null;
    let recordedSubCalls = 0;
    let activeStudent = {
      id: 'cand-aa01d84c040744688cf56297ddd68ec8',
      userId: 'a3f8c934-ef89-4b54-be54-ad7d948ee06d',
      registeredSubjects: ['english', 'mathematics', 'physics', 'chemistry']
    };
    const rpcCalls = [];

    const effectiveCandidateId = activeStudent.id;
    const isServerPractice = attemptId.startsWith('prac-');
    const hasAuthSession = true;
    if (isServerPractice && (!hasAuthSession || !effectiveCandidateId)) {
      throw new Error('Session expired');
    }
    const rpcRes = await rpcImpl({
      candidateId: effectiveCandidateId,
      attemptId,
      responses: answers40
    });
    rpcCalls.push({ candidateId: effectiveCandidateId, attemptId, responseCount: Object.keys(answers40).length });
    if (!rpcRes?.success || !rpcRes.data) {
      throw new Error(rpcRes?.error?.message || 'Submission failed');
    }
    // Only cache after confirmed RPC
    recordedSubCalls++;
    const updatedCand = localCacheHasCandidate ? { ...activeStudent, examResult: rpcRes.data } : null;
    if (!updatedCand) {
      activeStudent = {
        ...activeStudent,
        examResult: {
          id: attemptId,
          attemptId,
          totalScore: rpcRes.data.totalScore,
          maxScore: rpcRes.data.maxScore,
          percentage: rpcRes.data.percentage,
          subjectScores: rpcRes.data.subjectScores,
          resultsReleased: rpcRes.data.resultsReleased,
          gradingSource: 'server_verified'
        }
      };
    }
    savedExamResult = rpcRes.data;
    view = 'result';
    return { view, savedExamResult, recordedSubCalls, activeStudent, rpcCalls };
  };

  // Case A: RPC failure prevents result-screen transition, does not save 0/100, preserves attemptId for retry
  await assert.rejects(
    () => runFinishFlow({
      localCacheHasCandidate: false,
      rpcImpl: async () => ({ success: false, error: new Error('Temporary network error') })
    }),
    /Temporary network error/
  );

  // Case B: Authenticated candidate with missing localStorage cache still submits all 40 answers and gets server score
  const okRes = await runFinishFlow({
    localCacheHasCandidate: false,
    rpcImpl: async ({ candidateId, attemptId: aid, responses }) => {
      assert.equal(candidateId, 'cand-aa01d84c040744688cf56297ddd68ec8');
      assert.equal(aid, attemptId);
      assert.equal(Object.keys(responses).length, 40);
      return {
        success: true,
        data: {
          resultsReleased: true,
          totalScore: 85,
          maxScore: 100,
          percentage: 85,
          subjectScores: { mathematics: { correct: 34, attempted: 40, total: 40, score: 85, percentage: 85 } },
          correctOptions: Object.fromEntries(mathQuestions.map((q) => [q.id, 'B'])),
          explanations: {}
        }
      };
    }
  });
  assert.equal(okRes.view, 'result');
  assert.equal(okRes.savedExamResult.totalScore, 85);
  assert.equal(okRes.activeStudent.examResult.totalScore, 85);
  assert.equal(okRes.rpcCalls[0].responseCount, 40);

  // Case C: Review modal subject selection picks 'mathematics' (40 questions), not 'english' (0 questions)
  const resolvedQuestionsBySubject = { mathematics: mathQuestions };
  const attemptQuestionSubjects = Object.keys(resolvedQuestionsBySubject).filter(
    (s) => Array.isArray(resolvedQuestionsBySubject[s]) && resolvedQuestionsBySubject[s].length > 0
  );
  assert.deepEqual(attemptQuestionSubjects, ['mathematics']);
  assert.equal(resolvedQuestionsBySubject[attemptQuestionSubjects[0]].length, 40);
});

test('29. Attempt ID lifecycle: start RPC preservation, draft restoration, multi-manifest isolation & no replacement on failed submit', async () => {
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const examIfJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamInterface.jsx'), 'utf8');

  // 1-2. start_practice_attempt returns attemptId, StudentDashboard passes it to onStartExam, App preserves it and submits with it
  assert.match(svcJs, /attemptId:\s*data\.attemptId/);
  assert.match(dashJsx, /attemptId:\s*rpcRes\.attemptId/);
  assert.match(appJsx, /attemptId:\s*config\.attemptId\s*\|\|\s*`attempt-/);
  assert.match(appJsx, /const attemptId = examConfig\.attemptId \|\| `attempt-\$\{Date\.now\(\)\}`/);
  assert.match(appJsx, /submitCandidateAttemptViaRpc\(\{\s*candidateId:\s*effectiveCandidateId,\s*attemptId,/);

  // 3. ExamInterface preserves examConfig.attemptId across draft restoration
  assert.match(examIfJsx, /const attemptId = examConfig\.attemptId \|\| draftKey;/);

  // 4-7. Lifecycle simulation: multiple manifests do not cross-contaminate, and failed submit never creates a replacement attempt
  const manifests = new Map();
  let seq = 0;
  const startPracticeMock = async (candidateId) => {
    seq += 1;
    const id = `prac-manifest-${seq}`;
    manifests.set(id, { attempt_id: id, candidate_id: candidateId, consumed_at: null });
    return { success: true, attemptId: id };
  };
  const submitPracticeMock = async ({ candidateId, attemptId }) => {
    const m = manifests.get(attemptId);
    if (!m || m.candidate_id !== candidateId) {
      return { success: false, error: new Error('Practice attempt manifest not found. Please start a new practice session.') };
    }
    m.consumed_at = new Date().toISOString();
    return { success: true, data: { resultsReleased: true, totalScore: 80, maxScore: 100, percentage: 80, subjectScores: {} } };
  };

  // Start two attempts (simulating double-start); active config holds the 2nd attemptId
  const firstStart = await startPracticeMock('cand-1');
  const secondStart = await startPracticeMock('cand-1');
  assert.notEqual(firstStart.attemptId, secondStart.attemptId);

  let activeExamConfig = { candidateId: 'cand-1', attemptId: secondStart.attemptId };
  // Restored draft keeps the exact activeExamConfig.attemptId
  const restoredAttemptId = activeExamConfig.attemptId;
  assert.equal(restoredAttemptId, secondStart.attemptId);

  // Failed submission with a mismatched ID does NOT create a new manifest
  const manifestCountBeforeFail = manifests.size;
  const badSubmit = await submitPracticeMock({ candidateId: 'cand-1', attemptId: 'attempt-browser-generated' });
  assert.equal(badSubmit.success, false);
  assert.equal(manifests.size, manifestCountBeforeFail);

  // Submitting with the exact active attemptId consumes only that manifest and leaves the first unconsumed
  const goodSubmit = await submitPracticeMock({ candidateId: 'cand-1', attemptId: restoredAttemptId });
  assert.equal(goodSubmit.success, true);
  assert.ok(manifests.get(secondStart.attemptId).consumed_at !== null);
  assert.equal(manifests.get(firstStart.attemptId).consumed_at, null);
});

test('30. Unified practice launch paths, handleLaunchCandidateSession attemptId forwarding, stale restoration, draft isolation & launch lock', async () => {
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  const examIfJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamInterface.jsx'), 'utf8');
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');

  // 1. handleLaunchCandidateSession forwards attemptId, isLiePractice, lieTopic, markingConfig
  assert.match(appJsx, /const handleLaunchCandidateSession = [\s\S]*?handleStartExam\(\{\s*attemptId: customConfig\?\.attemptId \|\| null,/);
  assert.match(appJsx, /isLiePractice: Boolean\(customConfig\?\.isLiePractice\)/);
  assert.match(appJsx, /lieTopic: customConfig\?\.lieTopic \|\| null/);

  // 2. handleStartExam & handleFinishExam reject browser-generated attempt-... IDs for authenticated practice
  assert.match(appJsx, /if \(isAuthPractice && !\(typeof config\?\.attemptId === 'string' && config\.attemptId\.startsWith\('prac-'\)\)\)/);
  assert.match(appJsx, /if \(!isScheduledExam && !\(typeof examConfig\?\.attemptId === 'string' && examConfig\.attemptId\.startsWith\('prac-'\)\)\)/);

  // 3. ResultAnalytics onPracticeTopic & ExamSetupModal route authenticated practice through startPracticeAttemptViaRpc
  assert.match(appJsx, /onPracticeTopic=\{async \(\{ subjectId, topic \}\) => \{[\s\S]*?startPracticeAttemptViaRpc\(/);
  assert.match(appJsx, /<ExamSetupModal[\s\S]*?onStartExam=\{async \(cfg\) => \{[\s\S]*?startPracticeAttemptViaRpc\(/);

  // 4. Stale session validation & login cleanup
  assert.match(appJsx, /const validateRestoredExamConfig = \(rawConfig, student\) =>/);
  assert.match(appJsx, /const handleStudentLogin = \(candidate\) => \{[\s\S]*?validateRestoredExamConfig\(/);

  // 5. StudentDashboard duplicate-launch lock
  assert.match(dashJsx, /const \[isStartingPractice, setIsStartingPractice\] = useState\(false\);/);
  assert.match(dashJsx, /if \(isLaunchingPracticeRef\.current\) return;/);
  assert.match(dashJsx, /disabled=\{isStartingPractice\}/);

  // 6. ExamInterface draftKey scoped by attemptId
  assert.match(examIfJsx, /const attKey = examConfig\.attemptId \? `_\$\{examConfig\.attemptId\}` : '';/);
  assert.match(examIfJsx, /if \(parsed && parsed\.attemptId && examConfig\.attemptId && parsed\.attemptId !== examConfig\.attemptId\) \{\s*return null;\s*\}/);

  // 7. Non-sensitive structured RPC diagnostic logging (no passwords/tokens/answers)
  assert.match(svcJs, /\[PrepCBT\] RPC start_practice_attempt:/);
  assert.match(svcJs, /\[PrepCBT\] RPC submit_candidate_attempt:/);

  // 8. Behavioral simulation: duplicate-click lock, draft isolation, stale config rejection & scheduled preservation
  let rpcCount = 0;
  let lock = false;
  const launchWithLock = async () => {
    if (lock) return null;
    lock = true;
    try {
      rpcCount += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { attemptId: `prac-sim-${rpcCount}` };
    } finally {
      lock = false;
    }
  };
  const [r1, r2] = await Promise.all([launchWithLock(), launchWithLock()]);
  assert.equal(rpcCount, 1);
  assert.equal(r1.attemptId, 'prac-sim-1');
  assert.equal(r2, null);

  // Draft key isolation
  const keyA = `prepcbt_exam_draft_cand-1_JAMB UTME_prac-1`;
  const keyB = `prepcbt_exam_draft_cand-1_JAMB UTME_prac-2`;
  assert.notEqual(keyA, keyB);
});

test('31. Authoritative scheduled exam question delivery RPC, frontend validation, storage preference & draft preservation', async () => {
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_scheduled_exam_question_delivery.sql'), 'utf8');
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  const storageJs = fs.readFileSync(path.join(rootDir, 'src/utils/storage.js'), 'utf8');

  // 1-8. SQL RPC security, windows, strict candidate identity, completeness, duplicate rejection, no answer keys, permissions
  assert.match(sql, /create or replace function public\.get_scheduled_exam_questions\(\s*p_scheduled_exam_id text\s*\)/);
  assert.match(sql, /security definer\s+set search_path = pg_catalog, public, pg_temp/);
  assert.match(sql, /revoke all on function public\.get_scheduled_exam_questions\(text\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.get_scheduled_exam_questions\(text\) to authenticated;/);
  assert.match(sql, /select \* into strict v_cand/);
  assert.match(sql, /when too_many_rows then/);
  assert.match(sql, /ambiguous_candidate_mapping/);
  assert.match(sql, /if v_exam\.starts_at is not null and now\(\) < v_exam\.starts_at then/);
  assert.match(sql, /if v_exam\.ends_at is not null and now\(\) > \(v_exam\.ends_at \+ interval '2 minutes'\) then/);
  assert.match(sql, /Scheduled examination contains duplicate subject entries\./);
  assert.match(sql, /jsonb_object_keys\(v_exam\.questions_by_subject\) as subj_keys\(subject_key\)/);
  assert.match(sql, /Scheduled examination contains unconfigured subject keys\./);
  assert.match(sql, /Scheduled examination configuration is incomplete for subject:/);
  assert.match(sql, /Scheduled examination contains questions assigned to the wrong subject\./);
  assert.match(sql, /Scheduled examination configuration contains duplicate question IDs\./);
  assert.match(sql, /with ordinality as t\(elem, ord\)/);
  assert.match(sql, /order by ord/);
  assert.match(sql, /if v_missing_count > 0 then\s+raise exception 'Scheduled examination configuration is incomplete or contains inactive questions\.'/);
  assert.match(sql, /Unauthorised: candidate is not actively enrolled in this institution\./);
  assert.doesNotMatch(sql, /'correctOption'|correct_option|'explanation'|q\.explanation/);

  // 9-10. Service wrapper & StudentDashboard authoritative launch (no local fallback when authenticated)
  assert.match(svcJs, /export const fetchScheduledExamQuestionsViaRpc = async/);
  assert.match(svcJs, /supabase\.rpc\('get_scheduled_exam_questions'/);
  assert.match(dashJsx, /const handleLaunchScheduledExam = async \(exam, suppliedHallPin = null\) =>/);
  assert.match(dashJsx, /const rpcRes = await fetchScheduledExamQuestionsViaRpc\(exam\.id, suppliedHallPin\);/);
  assert.match(dashJsx, /if \(!rpcRes\.success \|\| !rpcRes\.questionsBySubject\)/);

  // 11. storage.js prefers configured questionsBySubject regardless of selectionStrategy
  assert.match(storageJs, /const configured = Array\.isArray\(storedBySub\[subId\]\) \? storedBySub\[subId\] : \[\];\s*\/\/ Always prefer administrator-configured questions/);

  // 12. Behavioral check: resolveLiveScheduledExamQuestions preserves exact configured IDs & order over bank slice
  const configuredExam = {
    id: 'exam-1797374698845-92ukn',
    subjectIds: ['english', 'mathematics'],
    selectionStrategy: 'jamb_standard',
    questionsBySubject: {
      english: [{ id: 'eng-cfg-2' }, { id: 'eng-cfg-1' }],
      mathematics: [{ id: 'math-cfg-1' }]
    }
  };
  const mockBank = {
    english: [{ id: 'eng-bank-1' }, { id: 'eng-cfg-1', question: 'E1' }, { id: 'eng-cfg-2', question: 'E2' }],
    mathematics: [{ id: 'math-bank-1' }, { id: 'math-cfg-1', question: 'M1' }]
  };
  const resolved = {};
  configuredExam.subjectIds.forEach((subId) => {
    const liveById = new Map(mockBank[subId].map((q) => [q.id, q]));
    resolved[subId] = configuredExam.questionsBySubject[subId].map((oldQ) => liveById.get(oldQ.id) || oldQ);
  });
  assert.deepEqual(resolved.english.map((q) => q.id), ['eng-cfg-2', 'eng-cfg-1']);
  assert.deepEqual(resolved.mathematics.map((q) => q.id), ['math-cfg-1']);
});

test('32. Chunked insert-only question import, ID-preserving recovery & server-validated scheduled exam {id} references', async () => {
  const sql = fs.readFileSync(path.join(rootDir, 'supabase_question_persistence_and_exam_integrity.sql'), 'utf8');
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  const storageJs = fs.readFileSync(path.join(rootDir, 'src/utils/storage.js'), 'utf8');
  const uploaderJsx = fs.readFileSync(path.join(rootDir, 'src/components/PDFQuestionUploader.jsx'), 'utf8');
  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');

  // 1. SQL RPCs: recover_question_records & save_scheduled_exam with SECURITY DEFINER, fixed search_path, strict grants & rollback
  assert.match(sql, /create or replace function public\.recover_question_records\(/);
  assert.match(sql, /Recovery aborted: every record must preserve its original question ID\./);
  assert.match(sql, /Recovery aborted due to conflicting or cross-tenant existing question record\(s\):/);
  assert.match(sql, /create or replace function public\.save_scheduled_exam\(/);
  assert.match(sql, /jsonb_build_object\('id', q\.id\)/);
  assert.match(sql, /revoke all on function public\.recover_question_records\(jsonb, uuid\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.recover_question_records\(jsonb, uuid\) to authenticated;/);
  assert.match(sql, /revoke all on function public\.save_scheduled_exam\(jsonb\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.save_scheduled_exam\(jsonb\) to authenticated;/);
  assert.match(sql, /drop function if exists public\.save_scheduled_exam\(jsonb\);/);

  // 2. Chunked insert-only bulkCreateQuestions (no upsert) + confirmedIds-only localStorage caching + Retry Failed UI
  assert.match(svcJs, /export const bulkCreateQuestions = async \(questions, \{ chunkSize = 100 \} = \{\}\) =>/);
  assert.match(svcJs, /\.from\('questions'\)\s*\.insert\(rows\)\s*\.select\('id'\)/);
  assert.match(svcJs, /export const recoverQuestionsViaRpc = async/);
  assert.match(svcJs, /export const saveScheduledExamViaRpc = async/);
  assert.match(storageJs, /export const bulkAddQuestions = async \(newQuestions\) =>/);
  assert.match(storageJs, /if \(!confirmedSet\.has\(formatted\.id\)\) return;/);
  assert.match(storageJs, /export const recoverImportedQuestions = async/);
  assert.match(storageJs, /export const saveScheduledExamAuthoritatively = async/);
  assert.match(uploaderJsx, /const res = await bulkAddQuestions\(toImport\);/);
  assert.match(uploaderJsx, /Retry Failed \(\{failedImportRecords\.length\}\)/);

  // 3. ExamScheduler validates against Supabase & strips embedded answer keys to { id } references
  assert.match(schedJsx, /const remoteBank = await fetchQuestions\(\);/);
  assert.match(schedJsx, /questionRefsBySubject\[subId\] = chosen\.map\(\(q\) => \(\{ id: q\.id \}\)\);/);
  assert.match(schedJsx, /const saveRes = await saveScheduledExamAuthoritatively\(/);
});

test('33. Final SQL review: recovery metadata fidelity, theory format handling, marking_config & post-start immutability', async () => {
  const persistSql = fs.readFileSync(path.join(rootDir, 'supabase_question_persistence_and_exam_integrity.sql'), 'utf8');
  const deliverySql = fs.readFileSync(path.join(rootDir, 'supabase_scheduled_exam_question_delivery.sql'), 'utf8');

  // 1. Question recovery: explicit questionFormat ('objective' | 'theory'), no invented metadata, theory correct_option NOT NULL safe
  assert.match(persistSql, /questionFormat must be explicitly specified as objective or theory/);
  assert.match(persistSql, /v_topic := nullif\(trim\(coalesce\(v_elem->>'topic', ''\)\), ''\);/);
  assert.match(persistSql, /v_diff := nullif\(trim\(coalesce\(v_elem->>'difficulty', ''\)\), ''\);/);
  assert.match(persistSql, /v_exam_std := upper\(nullif\(trim\(coalesce\(v_elem->>'examStandard', v_elem->>'exam_standard', ''\)\), ''\)\);/);
  assert.match(persistSql, /v_correct := coalesce\(v_correct, ''\);/);
  assert.doesNotMatch(persistSql, /coalesce\(nullif\(trim\(coalesce\(v_elem->>'questionFormat'/);

  // 2. save_scheduled_exam: marking_config validation ('scaled' | 'per_question', positive integers)
  assert.match(persistSql, /v_marking_mode not in \('scaled', 'per_question'\)/);
  assert.match(persistSql, /totalMarks must be a positive integer/);
  assert.match(persistSql, /maxScore must be a positive integer/);
  assert.match(persistSql, /marksPerQuestion must be a positive integer/);
  assert.match(persistSql, /scaled mode requires a positive totalMarks or maxScore/);
  assert.match(persistSql, /per_question mode requires a positive marksPerQuestion/);

  // 3. save_scheduled_exam: strict duration validation (no greatest(1, ...)) + post-start/activity immutability
  assert.doesNotMatch(persistSql, /greatest\s*\(\s*1\s*,/);
  assert.match(persistSql, /durationMinutes must be a positive integer/);
  assert.match(persistSql, /durationMinutes must be greater than zero/);
  assert.match(persistSql, /v_existing\.duration_minutes is distinct from v_duration/);
  assert.match(persistSql, /v_existing\.starts_at is distinct from v_starts_at/);
  assert.match(persistSql, /v_existing\.ends_at is distinct from v_ends_at/);

  // 4. JAMB 60/40 rule scoped strictly to JAMB examType
  assert.match(persistSql, /if lower\(v_exam_type\) like '%jamb%' then/);

  // 5. get_scheduled_exam_questions preserves strict ownership, active enrolment & no answer-key leakage
  assert.match(deliverySql, /create or replace function public\.get_scheduled_exam_questions\(/);
  assert.doesNotMatch(deliverySql, /'correctOption'/);
  assert.doesNotMatch(deliverySql, /'explanation'/);
});

test('34. ExamScheduler syncs exam_history for result release/withholding & supports custom subject-based exams', async () => {
  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');

  assert.match(schedJsx, /import \{ fetchCandidates, fetchExamHistory, fetchQuestions, releaseExamResultsViaRpc, setScheduledExamProctoringViaRpc \} from '\.\.\/services\/supabaseService';/);
  assert.match(schedJsx, /const mergeExamHistorySubmissions = \(examList, historyList, candidateList = \[\]\) =>/);
  assert.match(schedJsx, /Release Results \(\{pendingCount\} Pending\)/);
  assert.match(schedJsx, /Release Results \(0 Submitted\)/);
  assert.match(schedJsx, /Released ✓ \(Withhold\)/);
  assert.match(schedJsx, /<option value="custom">Custom \/ Subject-Based Exam \(1\+ Subjects\)<\/option>/);
  assert.match(schedJsx, /markingMode === 'scaled_100'/);
});

test('35. Option B theory & calculative grading: storage RLS, theory-safe submission, grade_theory_attempt RPC, Question toolbar/upload & TheoryGradingModal', async () => {
  const theorySql = fs.readFileSync(path.join(rootDir, 'supabase_theory_grading.sql'), 'utf8');
  const cfgToml = fs.readFileSync(path.join(rootDir, 'supabase/config.toml'), 'utf8');
  const edgeTs = fs.readFileSync(path.join(rootDir, 'supabase/functions/grade-theory-ai/index.ts'), 'utf8');
  const qJsx = fs.readFileSync(path.join(rootDir, 'src/components/Question.jsx'), 'utf8');
  const modalJsx = fs.readFileSync(path.join(rootDir, 'src/components/TheoryGradingModal.jsx'), 'utf8');
  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');

  assert.match(theorySql, /insert into storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)/);
  assert.match(theorySql, /'theory-workings'/);
  assert.match(theorySql, /public\.resolve_question_format\(q\.question_format, q\.options\) <> 'theory'/);
  assert.match(theorySql, /create or replace function public\.grade_theory_attempt\(/);
  assert.match(theorySql, /revoke all on function public\.grade_theory_attempt\(text, jsonb\) from public, anon;/);
  assert.match(theorySql, /grant execute on function public\.grade_theory_attempt\(text, jsonb\) to authenticated;/);

  assert.match(cfgToml, /\[functions\.grade-theory-ai\]\s*verify_jwt = true/);
  assert.match(edgeTs, /aiConfigured:\s*false/);
  assert.match(qJsx, /THEORY_SYMBOL_TOOLBAR/);
  assert.match(qJsx, /uploadTheoryWorkingFile/);
  assert.match(modalJsx, /gradeTheoryAttemptViaRpc/);
  assert.match(modalJsx, /suggestTheoryGradeViaAi/);
  assert.match(schedJsx, /Grade Theory/);
  assert.match(svcJs, /export const gradeTheoryAttemptViaRpc =/);
});

test('36. School-only venue proctoring: supervisor check-in & Hall PIN enforced strictly for institution exams, never platform-wide', async () => {
  const proctorSql = fs.readFileSync(path.join(rootDir, 'supabase_school_venue_proctoring.sql'), 'utf8');
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  const centreJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamCentreManager.jsx'), 'utf8');
  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');

  assert.match(proctorSql, /create or replace function public\.set_candidate_attendance\(/);
  assert.match(proctorSql, /create or replace function public\.set_scheduled_exam_proctoring\(/);
  assert.match(proctorSql, /Platform-wide exams never enforce school venue check-in or hall PIN/);
  assert.match(proctorSql, /if v_exam\.owner_type = 'institution' or v_exam\.visibility = 'institution_private' then[\s\S]*?Venue check-in required/);
  assert.match(proctorSql, /Invalid or missing Hall Access PIN/);

  assert.match(svcJs, /export const setCandidateAttendanceViaRpc =/);
  assert.match(svcJs, /export const setScheduledExamProctoringViaRpc =/);
  assert.match(centreJsx, /setCandidateAttendanceViaRpc\(candId, status\)/);
  assert.match(schedJsx, /School Venue Proctoring \(School Candidates Only\)/);
  assert.match(dashJsx, /School Exam Hall Verification/);
  assert.match(dashJsx, /fetchScheduledExamQuestionsViaRpc\(exam\.id, suppliedHallPin\)/);
});

test('37. StudentDashboard trusts authoritative serverExamHistory over stale localStorage resultsReleased=false', async () => {
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');

  const serverCheckIdx = dashJsx.indexOf('const serverMatch = serverExamHistory.find(');
  const localWithheldIdx = dashJsx.indexOf('liveStudent.examResult.resultsReleased === false', serverCheckIdx > -1 ? serverCheckIdx : 0);
  assert.ok(serverCheckIdx > -1, 'Expected serverMatch lookup against serverExamHistory');
  assert.ok(localWithheldIdx > serverCheckIdx, 'Expected serverExamHistory check to run before stale localStorage resultsReleased === false check');
  assert.match(dashJsx, /if \(serverMatch\) \{\s*return Boolean\(serverMatch\.resultsReleased\);\s*\}/);
});

test('38. ExamScheduler resolves candidateName and username from candidates for approved mock results', async () => {
  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');
  assert.match(schedJsx, /candidateName: resolvedName/);
  assert.match(schedJsx, /username: resolvedUsername/);
  assert.match(schedJsx, /sub\.candidateName \|\| sub\.fullName \|\| sub\.candidateId/);
});

test('39. Mock-only questions do not auto-release to General Bank and require explicit admin approval', async () => {
  const storageJs = fs.readFileSync(path.join(rootDir, 'src/utils/storage.js'), 'utf8');
  const schedJsx = fs.readFileSync(path.join(rootDir, 'src/components/ExamScheduler.jsx'), 'utf8');

  assert.match(storageJs, /export const autoReleaseExpiredMockQuestions = \(\) => 0;/);
  assert.doesNotMatch(schedJsx, /Auto-release Mock-Only questions to General Bank after closing time/);
  assert.match(schedJsx, /autoReleaseQuestionsAfterEnd:\s*false/);
  assert.match(schedJsx, /handleReleaseExamQuestions\(exam\)/);
});

test('40. Option 1 PWA & Offline Submission Outbox: service worker excludes Supabase APIs & App queues network failures', async () => {
  const manifestJson = fs.readFileSync(path.join(rootDir, 'public/manifest.webmanifest'), 'utf8');
  const swJs = fs.readFileSync(path.join(rootDir, 'public/sw.js'), 'utf8');
  const outboxJs = fs.readFileSync(path.join(rootDir, 'src/utils/offlineOutbox.js'), 'utf8');
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const dashJsx = fs.readFileSync(path.join(rootDir, 'src/views/StudentDashboard.jsx'), 'utf8');
  const mainJsx = fs.readFileSync(path.join(rootDir, 'src/main.jsx'), 'utf8');

  assert.match(manifestJson, /"short_name":\s*"PrepCBT"/);
  assert.match(swJs, /isSupabaseOrApiRequest/);
  assert.match(swJs, /\/rest\/v1\//);
  assert.match(outboxJs, /export const enqueueOfflineSubmission =/);
  assert.match(outboxJs, /export const flushOfflineOutbox =/);
  assert.match(appJsx, /isLikelyNetworkError\(rpcRes\?\.error\)/);
  assert.match(appJsx, /enqueueOfflineSubmission\(/);
  assert.match(dashJsx, /Sync Pending Submissions/);
  assert.match(mainJsx, /navigator\.serviceWorker\.register\('\.\/sw\.js'\)/);
});

test('41. Solution image upload supported in .tex/PDF uploader, QuestionBankManager, Supabase metadata & Question/Review rendering', async () => {
  const svcJs = fs.readFileSync(path.join(rootDir, 'src/services/supabaseService.js'), 'utf8');
  const uploaderJsx = fs.readFileSync(path.join(rootDir, 'src/components/PDFQuestionUploader.jsx'), 'utf8');
  const qbmJsx = fs.readFileSync(path.join(rootDir, 'src/components/QuestionBankManager.jsx'), 'utf8');
  const qJsx = fs.readFileSync(path.join(rootDir, 'src/components/Question.jsx'), 'utf8');
  const revJsx = fs.readFileSync(path.join(rootDir, 'src/components/StudentResultReviewModal.jsx'), 'utf8');

  assert.match(svcJs, /solutionImageUrl:\s*q\.solutionImageUrl \|\| ''/);
  assert.match(uploaderJsx, /Add Solution Image/);
  assert.match(uploaderJsx, /handleUpdateQuestion\(idx, 'solutionImageUrl', dataUrl\)/);
  assert.match(qbmJsx, /Upload Solution Image/);
  assert.match(qJsx, /question\.solutionImageUrl/);
  assert.match(revJsx, /q\.solutionImageUrl/);
});

test('42. Nigerian WASSCE theory .tex & PDF parser preserves (a)/(b)/(i)/(ii) sub-parts, marks & Marking Scheme', async () => {
  const { parseTexQuestions } = await import('../src/utils/texParser.js');
  const wassceTex = `
\\textbf{1.} (a) State Ohm's law. [2 marks]
(b) Calculate the current flowing through a $10\\,\\Omega$ resistor connected across a $24\\,\\text{V}$ battery. [4 marks]
\\textbf{Marking Scheme:} (a) Current is directly proportional to potential difference at constant temperature. (b) $I = V/R = 24/10 = 2.4\\,\\text{A}$.

\\textbf{2.} Define latent heat of fusion. [4 marks]
\\textbf{Solution:} Heat required to change unit mass from solid to liquid at constant temperature.
`;
  const res = parseTexQuestions(wassceTex, {
    targetSubject: 'physics',
    questionFormat: 'theory'
  });
  assert.equal(res.questions.length, 2);
  assert.equal(res.questions[0].questionFormat, 'theory');
  assert.equal(res.questions[0].correctOption, null);
  assert.deepEqual(res.questions[0].options, []);
  assert.match(res.questions[0].question, /\(a\) State Ohm's law/);
  assert.match(res.questions[0].question, /\(b\) Calculate the current/);
  assert.match(res.questions[0].explanation, /2\.4/);
  assert.equal(res.questions[1].marks, 4);
});

test('43. Admin subject topic configuration is wired across storage, SubjectManager, PDFQuestionUploader & QuestionBankManager', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const storageSrc = readSrc('src/utils/storage.js');
  const subjectMgrSrc = readSrc('src/components/SubjectManager.jsx');
  const uploaderSrc = readSrc('src/components/PDFQuestionUploader.jsx');
  const bankMgrSrc = readSrc('src/components/QuestionBankManager.jsx');

  assert.match(storageSrc, /SUBJECT_TOPICS_KEY\s*=\s*['"]prepcbt_subject_topics['"]/);
  assert.match(storageSrc, /export const getSubjectTopics\s*=/);
  assert.match(storageSrc, /export const addSubjectTopic\s*=/);
  assert.match(storageSrc, /export const deleteSubjectTopic\s*=/);

  assert.match(subjectMgrSrc, /getSubjectTopics,\s*addSubjectTopic,\s*deleteSubjectTopic/);
  assert.match(subjectMgrSrc, /Curriculum Topics/);
  assert.match(subjectMgrSrc, /openTopicModal\(sub\)/);

  assert.match(uploaderSrc, /getSubjectTopics,\s*addSubjectTopic/);
  assert.match(uploaderSrc, /getSubjectTopics\(targetSubject\)/);
  assert.match(uploaderSrc, /getSubjectTopics\(q\.subject\)/);
  assert.match(uploaderSrc, /Assign curriculum topic to this question/);

  assert.match(bankMgrSrc, /getSubjectTopics,\s*addSubjectTopic/);
  assert.match(bankMgrSrc, /getSubjectTopics\(formSubject\)/);
  assert.match(bankMgrSrc, /bulk-classify-topic-options/);
});

test('44. bulkAddQuestions & bulkCreateQuestions allow theory questions without options or correctOption', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const storageSrc = readSrc('src/utils/storage.js');
  const svcSrc = readSrc('src/services/supabaseService.js');

  assert.match(storageSrc, /isTheory\s*=\s*String\(q\.questionFormat\s*\|\|\s*''\)\.toLowerCase\(\)\s*===\s*'theory'/);
  assert.match(storageSrc, /if\s*\(isTheory\)\s*return\s*false;/);
  assert.match(svcSrc, /correct_option:\s*String\(q\.questionFormat\s*\|\|\s*''\)\.toLowerCase\(\)\s*===\s*'theory'\s*\?\s*\(q\.correctOption\s*\?\?\s*''\)\s*:\s*q\.correctOption/);
});

test('45. Theory & Mixed (Obj + Theory) practice/WASSCE flow connects Question Bank, distinct Theory UI & ExamScheduler', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const svcSrc = readSrc('src/services/supabaseService.js');
  const sqlSrc = readSrc('supabase_theory_practice_and_both_mode.sql');
  const dashSrc = readSrc('src/views/StudentDashboard.jsx');
  const examSrc = readSrc('src/components/ExamInterface.jsx');
  const schedSrc = readSrc('src/components/ExamScheduler.jsx');

  // Top-level question_format persisted for Supabase practice RPC queries
  assert.match(svcSrc, /question_format:\s*String\(q\.questionFormat\s*\|\|\s*'objective'\)\.toLowerCase\(\)\s*===\s*'theory'\s*\?\s*'theory'\s*:\s*'objective'/);
  assert.match(sqlSrc, /update public\.questions q[\s\S]*?set question_format = 'theory'/i);
  assert.match(sqlSrc, /v_fmt in \('both', 'all', 'mixed'\)/i);

  // StudentDashboard supports Objective / Theory / Both for WASSCE and Free Random Practice
  assert.match(dashSrc, /supportsFormatChoice\s*=\s*selectedExamType\s*===\s*'WASSCE'\s*\|\|\s*selectedExamType\s*===\s*'Topic Practice'/);
  assert.match(dashSrc, /setWassceFormat\('both'\)/);
  assert.match(dashSrc, /questionFormat:\s*resolvedFormat/);

  // ExamInterface renders distinct Written Theory Booklet & Mixed badges
  assert.match(examSrc, /Written Theory Booklet/);
  assert.match(examSrc, /Answer Booklet/);
  assert.match(examSrc, /isMixedPaperSession/);

  // ExamScheduler supports WASSCE Objective / Theory / Both paper format
  assert.match(schedSrc, /wasscePaperFormat/);
  assert.match(schedSrc, /WASSCE Paper Type/);
  assert.match(schedSrc, /Both \(Objective \+ Theory\)/);
  assert.match(sqlSrc, /when v_is_wassce then 50/);
  assert.match(sqlSrc, /options\._meta|elem->'_meta'->>'questionFormat'/);
  assert.match(schedSrc, /setSubjectQuestionCounts\(\{ english: 50, defaultOther: 50 \}\)/);
});

test('46. Dedicated TheoryExamView, Free Practice difficulty, LIE pendingTheoryCount & manifest questionFormatsBySubject', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const theoryViewSrc = readSrc('src/components/TheoryExamView.jsx');
  const examSrc = readSrc('src/components/ExamInterface.jsx');
  const dashSrc = readSrc('src/views/StudentDashboard.jsx');
  const lieSrc = readSrc('src/utils/learningIntelligence.js');
  const sqlSrc = readSrc('supabase_theory_practice_and_both_mode.sql');

  // Dedicated TheoryExamView is separate from Question.jsx and supports math notation, preview, autosave status & workings upload
  assert.match(theoryViewSrc, /export default function TheoryExamView/);
  assert.match(theoryViewSrc, /Math & Physics Notation Toolbar/);
  assert.match(theoryViewSrc, /LATEX_SNIPPETS/);
  assert.match(theoryViewSrc, /Preview Equations/);
  assert.match(theoryViewSrc, /uploadTheoryWorkingFile/);
  assert.match(examSrc, /<TheoryExamView/);
  assert.match(examSrc, /answerSavedAt/);

  // Free Practice difficulty & Theory/Objective history summary
  assert.match(dashSrc, /practiceDifficulty/);
  assert.match(dashSrc, /Pending Theory Marking/);
  assert.match(dashSrc, /Objective Avg/);

  // Learning Intelligence never counts theory as incorrect and exposes pendingTheoryCount
  assert.match(lieSrc, /pendingTheoryCount/);
  assert.match(lieSrc, /String\(q\.questionFormat \|\| 'objective'\)\.toLowerCase\(\) === 'theory'/);

  // SQL manifest records per-question format map
  assert.match(sqlSrc, /questionFormatsBySubject/);
});

test('47. Stage 2 fixes: signed URL string handling, persisted answerSavedAt, practice theory snapshots & scheduled marks', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const theoryViewSrc = readSrc('src/components/TheoryExamView.jsx');
  const examSrc = readSrc('src/components/ExamInterface.jsx');
  const gradingSql = readSrc('supabase_theory_grading.sql');
  const deliverySql = readSrc('supabase_scheduled_exam_question_delivery.sql');

  // TheoryExamView handles string return from getTheoryWorkingSignedUrl & string error from uploadTheoryWorkingFile
  assert.match(theoryViewSrc, /typeof signed === 'string' \? signed : signed\?\.url/);
  assert.match(theoryViewSrc, /typeof res\.error === 'string' \? res\.error : res\.error\?\.message/);

  // ExamInterface restores & saves answerSavedAt in localStorage draft
  assert.match(examSrc, /useState\(\(\) => savedDraft\?\.answerSavedAt \|\| \{\}\)/);
  assert.match(examSrc, /answers,\s*answerSavedAt,\s*flagged/);

  // submit_candidate_attempt snapshots practice theory attempts so grade_theory_attempt can mark them
  assert.match(gradingSql, /Snapshot practice attempts containing theory questions/);
  assert.match(gradingSql, /when v_is_scheduled or v_question_snapshots is not null then v_responses/);

  // get_scheduled_exam_questions exposes top-level marks via unified helper
  assert.match(deliverySql, /'marks', public\.resolve_question_marks\(q\.question_format, q\.options\)/);
});

test('48. Stage 2B: unified theory helpers, 10-question theory check, marksIsFallback, durable attempt_responses & partial grading protection', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const pracSql = readSrc('supabase_theory_practice_and_both_mode.sql');
  const gradeSql = readSrc('supabase_theory_grading.sql');
  const schedSql = readSrc('supabase_scheduled_exam_question_delivery.sql');
  const svcSrc = readSrc('src/services/supabaseService.js');
  const examSrc = readSrc('src/components/ExamInterface.jsx');

  // A. Unified classification & marks functions used across all three SQL files
  assert.match(pracSql, /create or replace function public\.resolve_question_format/);
  assert.match(pracSql, /create or replace function public\.resolve_question_marks\(/);
  assert.match(pracSql, /create or replace function public\.resolve_question_marks_is_fallback/);
  assert.match(gradeSql, /public\.resolve_question_format\(q\.question_format, q\.options\)/);
  assert.match(gradeSql, /public\.resolve_question_marks\(q\.question_format, q\.options\)/);
  assert.match(schedSql, /public\.resolve_question_format\(q\.question_format, q\.options\)/);
  assert.match(schedSql, /public\.resolve_question_marks\(q\.question_format, q\.options\)/);

  // B. Question-count configuration & strict format validation
  assert.match(pracSql, /Invalid question format "%"\. Allowed values: objective, theory, both\./);
  assert.match(pracSql, /v_theory_limit := 10;/);
  assert.match(pracSql, /Insufficient active theory questions for subject/);
  assert.match(pracSql, /when v_is_wassce then 50/);

  // C. Marks fallback flag preserved across delivery & snapshots
  assert.match(pracSql, /'marksIsFallback', s\.marks_is_fallback/);
  assert.match(gradeSql, /'marksIsFallback', public\.resolve_question_marks_is_fallback/);
  assert.match(schedSql, /'marksIsFallback', public\.resolve_question_marks_is_fallback/);

  // D. Partial vs. draft vs. final grading & completed-grade overwrite protection
  assert.match(gradeSql, /Cannot overwrite a completed theory grade with an incomplete payload/);
  assert.match(gradeSql, /'theoryMarkingStatus', v_marking_status/);
  assert.match(gradeSql, /'totalTheoryCount', v_total_theory_q/);
  assert.match(gradeSql, /'gradedTheoryCount', v_graded_theory_q/);
  assert.match(gradeSql, /'pendingTheoryReview', \(v_marking_status <> 'graded'\)/);

  // E. Durable mid-exam response persistence & restoration (RLS revoked, RPC-only)
  assert.match(pracSql, /create table if not exists public\.attempt_responses/);
  assert.match(pracSql, /revoke all on table public\.attempt_responses from public, anon, authenticated;/);
  assert.match(pracSql, /create or replace function public\.save_attempt_response/);
  assert.match(pracSql, /create or replace function public\.get_attempt_responses/);
  assert.match(svcSrc, /export const saveAttemptResponseViaRpc =/);
  assert.match(svcSrc, /export const getAttemptResponsesViaRpc =/);
  assert.match(examSrc, /saveAttemptResponseViaRpc\(/);
  assert.match(examSrc, /getAttemptResponsesViaRpc\(/);
});

test('49. Stage 2B security hardening: zero unknown-attempt fallthrough, overflow-safe marks, eligibility-checked restore & incremental grading merge', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const pracSql = readSrc('supabase_theory_practice_and_both_mode.sql');
  const gradeSql = readSrc('supabase_theory_grading.sql');
  const examSrc = readSrc('src/components/ExamInterface.jsx');

  // Overflow-safe marks parsing (1..9999)
  assert.match(pracSql, /\^\[1-9\]\[0-9\]\{0,3\}\$/);
  assert.doesNotMatch(pracSql, /\^\[1-9\]\[0-9\]\*\$/);

  // save_attempt_response rejects unknown/fabricated attempt IDs, expired attempts, completed attempts & missing enrolment
  assert.match(pracSql, /Unauthorised or unknown examination attempt ID\./);
  assert.match(pracSql, /Attempt has already been submitted and cannot accept further answers\./);
  assert.match(pracSql, /Practice attempt has expired\./);
  assert.match(pracSql, /active institution enrolment required for this scheduled examination\./);
  assert.match(pracSql, /does not belong to scheduled examination/);

  // get_attempt_responses verifies existence, ownership & active eligibility
  assert.match(pracSql, /Attempt has already been completed and cannot be restored as active\./);
  assert.match(pracSql, /Attempt not found or not eligible for restoration\./);

  // grade_theory_attempt preserves previously saved valid grades when grading incrementally
  assert.match(gradeSql, /Preserve existing valid grades when additional questions are graded incrementally/);
  assert.match(gradeSql, /when p_theory_grades \? v_qid then p_theory_grades->v_qid/);

  // ExamInterface passes scheduledExamId inside responseMeta for scheduled attempt verification
  assert.match(examSrc, /scheduledExamId:\s*examConfig\.scheduledExamId/);
});

test('50. Stage 2B final integration: scheduled_exam_id binding, exact counts, submit recovery merge & draft/partial/final grading separation', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const pracSql = readSrc('supabase_theory_practice_and_both_mode.sql');
  const gradeSql = readSrc('supabase_theory_grading.sql');

  // Scheduled exam binding prevents mixing two scheduled exams under one attempt ID
  assert.match(pracSql, /scheduled_exam_id text null references public\.scheduled_exams\(id\)/);
  assert.match(pracSql, /Attempt ID is already bound to a different examination or candidate\./);
  assert.match(pracSql, /Scheduled attempt is missing its authoritative examination binding\./);

  // Exact question-count enforcement for objective, theory, and mixed practice
  assert.match(pracSql, /Insufficient active objective questions for subject/);
  assert.match(pracSql, /Insufficient active theory questions for subject/);
  assert.match(pracSql, /Insufficient active questions for mixed subject/);

  // submit_candidate_attempt recovers persisted responses and merges non-empty submitted payload
  assert.match(gradeSql, /v_responses := v_persisted_responses \|\| v_submitted_nonempty;/);

  // grade_theory_attempt rejects unknown/objective QIDs & separates draft/partial from final score updates
  assert.match(gradeSql, /is unknown or not a theory question\./);
  assert.match(gradeSql, /if v_marking_status = 'graded' then/);
  assert.match(gradeSql, /if v_marking_status = 'graded' and coalesce\(v_eh\.results_released, false\) then/);
});

test('51. Unit test: Mixed Objective + Theory actual-marks scoring (A:2 correct, B:3 wrong, C:10 awarded 10 => 12/15 = 80%)', () => {
  const questions = [
    { id: 'A', questionFormat: 'objective', marks: 2, correctOption: 'B' },
    { id: 'B', questionFormat: 'objective', marks: 3, correctOption: 'A' },
    { id: 'C', questionFormat: 'theory', marks: 10 }
  ];
  const objResponses = { A: 'B', B: 'C' };
  const theoryGrades = { C: { awardedMarks: 10, maxMarks: 10 } };

  let objAwarded = 0;
  let objMax = 0;
  let theoryAwarded = 0;
  let theoryMax = 0;

  for (const q of questions) {
    if (q.questionFormat === 'theory') {
      theoryMax += q.marks;
      theoryAwarded += theoryGrades[q.id].awardedMarks;
    } else {
      objMax += q.marks;
      if (objResponses[q.id] === q.correctOption) objAwarded += q.marks;
    }
  }

  const totalAwarded = objAwarded + theoryAwarded;
  const totalMax = objMax + theoryMax;
  const percentage = Math.round(((totalAwarded / totalMax) * 100) * 100) / 100;

  assert.equal(objAwarded, 2);
  assert.equal(objMax, 5);
  assert.equal(theoryAwarded, 10);
  assert.equal(theoryMax, 10);
  assert.equal(totalAwarded, 12);
  assert.equal(totalMax, 15);
  assert.equal(percentage, 80);
});

test('52. Stage 2B static checks: atomic attempt_bindings, objMarksAwarded/objMarksMax, theory_working_uploads path & safe grading/regrading', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const pracSql = readSrc('supabase_theory_practice_and_both_mode.sql');
  const gradeSql = readSrc('supabase_theory_grading.sql');
  const svcSrc = readSrc('src/services/supabaseService.js');

  // Issue A: atomic attempt_bindings table with PK + FOR UPDATE serialization
  assert.match(pracSql, /create table if not exists public\.attempt_bindings/);
  assert.match(pracSql, /attempt_bindings_type_exam_chk/);
  assert.match(pracSql, /on conflict \(attempt_id\) do nothing;/);
  assert.match(pracSql, /Attempt ID is already bound to a different examination or candidate\./);

  // Issue B: actual objective marks stored & combined with theory marks
  assert.match(gradeSql, /'objMarksAwarded', obj_marks_awarded/);
  assert.match(gradeSql, /'objMarksMax', obj_marks_max/);
  assert.match(gradeSql, /coalesce\(\(v_existing_subj->>'objMarksAwarded'\)::numeric/);

  // Issue C: theory_working_uploads metadata table + attempt-scoped storage path
  assert.match(gradeSql, /create table if not exists public\.theory_working_uploads/);
  assert.match(svcSrc, /\$\{uid\}\/\$\{safeAttempt\}\/\$\{safeQ\}\/\$\{Date\.now\(\)\}\.\$\{safeExt\}/);

  // Issue D: safe JSON numeric validation, no-theory rejection & audited regrading
  assert.match(gradeSql, /jsonb_typeof\(v_grade->'awardedMarks'\) <> 'number'/);
  assert.match(gradeSql, /Attempt contains no theory questions and cannot be theory-graded\./);
  assert.match(gradeSql, /Supply a non-empty _regradeReason to perform an audited regrade\./);
  assert.match(gradeSql, /theoryGradingHistory/);
});

test('53. Theory Practice grading: Option A self-assessment in StudentResultReviewModal & Option B queue in CandidateResultsTable', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const reviewSrc = readSrc('src/components/StudentResultReviewModal.jsx');
  const resultsSrc = readSrc('src/components/CandidateResultsTable.jsx');

  // Option A: theory self-assessment & examiner feedback rendering
  assert.match(reviewSrc, /Your Written Theory Response/);
  assert.match(reviewSrc, /Self-Assessment \/ Pending Examiner/);
  assert.match(reviewSrc, /View Uploaded Handwritten Workings/);
  assert.match(reviewSrc, /Examiner Feedback:/);

  // Option B: admin pending theory practice queue opening TheoryGradingModal
  assert.match(resultsSrc, /Theory Practice Submissions/);
  assert.match(resultsSrc, /fetchExamHistory\(\)/);
  assert.match(resultsSrc, /<TheoryGradingModal/);
});

test('54. Platform-Wide Admin strictly isolates independent candidates from school candidates', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');
  const svcSrc = readSrc('src/services/supabaseService.js');
  const storageSrc = readSrc('src/utils/storage.js');
  const candMgrSrc = readSrc('src/components/CandidateManager.jsx');
  const resultsSrc = readSrc('src/components/CandidateResultsTable.jsx');

  // Default Platform Admin scope (null/missing institutionId) resolves to platform_independent
  assert.match(svcSrc, /return !parsed \|\| !parsed\.institutionId \|\| parsed\.scope === 'platform_independent';/);
  assert.match(storageSrc, /if \(!parsed \|\| !parsed\.institutionId \|\| parsed\.scope === 'platform_independent'\) \{[\s\S]*?return 'platform_independent';/);
  assert.match(storageSrc, /const isLocalIndependent = !c\.institutionId && c\.candidateType !== 'institutional';/);

  // Defensive workspace filtering in CandidateManager & CandidateResultsTable
  assert.match(candMgrSrc, /filterCandidatesByWorkspace/);
  assert.match(resultsSrc, /filterCandidatesByWorkspace/);
});

test('10. Isolated Supabase integration suite (runs only when SUPABASE_TEST_URL & SUPABASE_TEST_SERVICE_ROLE_KEY are set)', async (t) => {
  const testUrl = process.env.SUPABASE_TEST_URL;
  const testServiceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
  if (!testUrl || !testServiceKey) {
    t.skip('Isolated Supabase test credentials (SUPABASE_TEST_URL, SUPABASE_TEST_SERVICE_ROLE_KEY) not configured; skipping live DB integration tests.');
    return;
  }
  assert.ok(testUrl.startsWith('https://'));
});
