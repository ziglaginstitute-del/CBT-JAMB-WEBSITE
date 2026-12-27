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

test('3. submit_candidate_attempt enforces server-side scoring, foreign qid rejection, invalid option rejection, and duplicate prevention', () => {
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

test('6. Preflight SQL includes ::text casts in UNION and aclexplode() checks', () => {
  assert.match(preflightSql, /c\.id::text as record_id/);
  assert.match(preflightSql, /q\.id::text as record_id/);
  assert.match(preflightSql, /s\.id::text as record_id/);
  assert.match(preflightSql, /h\.id::text as record_id/);
  assert.match(preflightSql, /pg_catalog\.aclexplode\(/);
});

test('7. Stage 2 SQL includes verified account-linking RPC before legacy retirement', () => {
  assert.match(stage2Sql, /create or replace function public\.link_legacy_candidate_account/i);
  assert.match(stage2Sql, /v_email_confirmed_at is null/i);
  assert.match(stage2Sql, /Ambiguous legacy email match detected/i);
  assert.match(stage2Sql, /v_unbound_count > 0/i);
});

test('8. Frontend enrolmentService & App.jsx wire Stage 1B RPCs and legacy fallback safely', () => {
  const enrolmentJs = fs.readFileSync(path.join(rootDir, 'src/services/enrolmentService.js'), 'utf8');
  const appJsx = fs.readFileSync(path.join(rootDir, 'src/App.jsx'), 'utf8');
  const googleJsx = fs.readFileSync(path.join(rootDir, 'src/components/GoogleExamAuthModal.jsx'), 'utf8');
  assert.match(enrolmentJs, /rpcRes\.success === false/);
  assert.match(enrolmentJs, /revoke_school_registration_code/);
  assert.match(enrolmentJs, /update_candidate_enrollment_status/);
  assert.match(appJsx, /submitCandidateAttemptViaRpc/);
  assert.match(googleJsx, /userId:\s*authUserId/);
});
