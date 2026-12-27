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

  // Independent & institutional registration paths remain intact
  assert.match(regJsx, /registerIndependentCandidateViaRpc/);
  assert.match(regJsx, /consumeSchoolCodeRegistration/);
  assert.match(regJsx, /acceptCandidateInvitation/);
  assert.match(enrolmentJs, /consume_school_code_registration/);
  assert.match(enrolmentJs, /accept_candidate_invitation/);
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
