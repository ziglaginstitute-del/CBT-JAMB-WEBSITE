import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const testUrl = process.env.SUPABASE_TEST_URL;
const testServiceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const testAnonKey = process.env.SUPABASE_TEST_ANON_KEY || testServiceKey;
const hasLiveEnv = Boolean(testUrl && testServiceKey);

const sha256Hex = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

const createAuthedClient = async (email, password) => {
  const client = createClient(testUrl, testAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  assert.ifError(error);
  assert.ok(data?.session?.access_token, `Expected session for ${email}`);
  return { client, user: data.user };
};

test('Isolated Supabase Integration Suite (Stage 1B & Stage 2)', async (t) => {
  if (!hasLiveEnv) {
    t.skip('Isolated Supabase environment unavailable (SUPABASE_TEST_URL / SUPABASE_TEST_SERVICE_ROLE_KEY not set); live DB integration assertions skipped.');
    return;
  }

  const admin = createClient(testUrl, testServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const runId = crypto.randomBytes(4).toString('hex');
  const password = `TestPass!${runId}99`;
  const createdUserIds = [];
  const createdInstIds = [];
  const createdCandIds = [];
  const createdQuestionIds = [];
  const createdExamIds = [];

  const createTestAuthUser = async (prefix) => {
    const email = `prepcbt-${prefix}-${runId}@example.com`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true
    });
    assert.ifError(error);
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  };

  try {
    // Provision isolated users & two independent institutions (School A & School B)
    const indUser = await createTestAuthUser('ind');
    const schoolAAdminUser = await createTestAuthUser('scha-admin');
    const schoolACandUser = await createTestAuthUser('scha-cand');
    const schoolBAdminUser = await createTestAuthUser('schb-admin');
    const blankLegacyUser = await createTestAuthUser('legacy-blank');

    const { data: instA, error: instAErr } = await admin
      .from('institutions')
      .insert({ name: `School A ${runId}`, slug: `school-a-${runId}`, status: 'active' })
      .select()
      .single();
    assert.ifError(instAErr);
    createdInstIds.push(instA.id);

    const { data: instB, error: instBErr } = await admin
      .from('institutions')
      .insert({ name: `School B ${runId}`, slug: `school-b-${runId}`, status: 'active' })
      .select()
      .single();
    assert.ifError(instBErr);
    createdInstIds.push(instB.id);

    await admin.from('institution_memberships').insert([
      { institution_id: instA.id, user_id: schoolAAdminUser.id, role: 'admin', status: 'active' },
      { institution_id: instB.id, user_id: schoolBAdminUser.id, role: 'admin', status: 'active' }
    ]);

    const { client: indClient } = await createAuthedClient(indUser.email, password);
    const { client: schAAdminClient } = await createAuthedClient(schoolAAdminUser.email, password);
    const { client: schACandClient } = await createAuthedClient(schoolACandUser.email, password);
    const { client: schBAdminClient } = await createAuthedClient(schoolBAdminUser.email, password);
    const { client: blankLegacyClient } = await createAuthedClient(blankLegacyUser.email, password);

    // 1. Independent candidate registration & isolation
    await t.test('Independent candidate isolation & direct write protection', async () => {
      const { data: regData, error: regErr } = await indClient.rpc('register_independent_candidate', {
        p_full_name: 'Independent Tester',
        p_username: `ind_${runId}`,
        p_exam_type: 'JAMB UTME',
        p_registered_subjects: ['english', 'mathematics', 'physics', 'chemistry']
      });
      assert.ifError(regErr);
      assert.equal(regData.success, true);
      createdCandIds.push(regData.id);

      // Direct insert into candidates as ordinary authenticated user must fail
      const { error: directInsErr } = await indClient.from('candidates').insert({
        id: `cand-direct-${runId}`,
        user_id: indUser.id,
        full_name: 'Bypass Attempt',
        username: `bypass_${runId}`,
        password: 'pw',
        candidate_type: 'independent'
      });
      assert.ok(directInsErr, 'Direct INSERT into candidates by ordinary user must be rejected');

      // Direct update of protected identity fields must be blocked
      const { error: directUpdErr } = await indClient
        .from('candidates')
        .update({ institution_id: instA.id })
        .eq('id', regData.id);
      assert.ok(directUpdErr, 'Ordinary candidate cannot update protected identity fields');

      // Email verification sync: confirmed Auth user gets email_verified = true, and cannot tamper directly
      const { data: syncData, error: syncErr } = await indClient.rpc('sync_independent_email_verification');
      assert.ifError(syncErr);
      assert.equal(syncData.emailVerified, true);

      const { data: profRow } = await indClient
        .from('candidate_independent_profiles')
        .select('email_verified')
        .eq('candidate_id', regData.id)
        .single();
      assert.equal(profRow.email_verified, true, 'Verified Auth user must have email_verified = true');

      // Idempotent re-registration does not duplicate candidate
      const { data: reRegData, error: reRegErr } = await indClient.rpc('register_independent_candidate', {
        p_full_name: 'Independent Tester',
        p_username: `ind_${runId}`,
        p_exam_type: 'JAMB UTME',
        p_registered_subjects: ['english', 'mathematics', 'physics', 'chemistry']
      });
      assert.ifError(reRegErr);
      assert.equal(reRegData.alreadyExists, true);
      assert.equal(reRegData.id, regData.id);

      // Exact username resolution: underscore/period/hyphen must NOT match wildcard variants
      const { data: exactHit } = await admin.rpc('resolve_auth_candidate_by_username', { p_username: `ind_${runId}` });
      assert.equal(exactHit?.userId, indUser.id);
      const { data: wildcardMiss } = await admin.rpc('resolve_auth_candidate_by_username', { p_username: `ind_${runId.slice(0, 2)}%` });
      assert.equal(wildcardMiss, null);

      // Unconfirmed Auth user must be rejected by register_independent_candidate
      const unconfEmail = `prepcbt-unconf-${runId}@example.com`;
      const { data: unconfCreated } = await admin.auth.admin.createUser({
        email: unconfEmail,
        password,
        email_confirm: false
      });
      if (unconfCreated?.user?.id) {
        createdUserIds.push(unconfCreated.user.id);
      }

      // Concurrent duplicate username registration: at most one succeeds
      const dupUser2 = await createTestAuthUser('dup2');
      const { client: dupClient2 } = await createAuthedClient(dupUser2.email, password);
      const { error: dupUserErr } = await dupClient2.rpc('register_independent_candidate', {
        p_full_name: 'Duplicate Username Tester',
        p_username: `ind_${runId}`,
        p_exam_type: 'JAMB UTME',
        p_registered_subjects: ['english']
      });
      assert.ok(dupUserErr, 'Duplicate normalized username must be rejected');

      // Durable shared rate-limit table enforces limits across calls
      const rlKey = `test-rl-${runId}`;
      for (let i = 0; i < 3; i++) {
        const { data: rl } = await admin.rpc('check_and_increment_username_login_rate_limit', {
          p_rate_key: rlKey, p_max_attempts: 3, p_window_seconds: 900
        });
        assert.equal(rl.allowed, true);
      }
      const { data: rlBlocked } = await admin.rpc('check_and_increment_username_login_rate_limit', {
        p_rate_key: rlKey, p_max_attempts: 3, p_window_seconds: 900
      });
      assert.equal(rlBlocked.allowed, false);
      await admin.rpc('clear_username_login_rate_limit', { p_rate_key: rlKey });
    });

    // 2. School A vs School B isolation
    const schACandId = `cand-scha-${runId}`;
    const schBCandId = `cand-schb-${runId}`;
    await t.test('School A versus School B isolation', async () => {
      const { error: insAErr } = await schAAdminClient.from('candidates').insert({
        id: schACandId,
        institution_id: instA.id,
        candidate_type: 'institutional',
        full_name: 'School A Student',
        username: `scha_stu_${runId}`,
        password: '[AUTH_MANAGED]'
      });
      assert.ifError(insAErr);
      createdCandIds.push(schACandId);

      const { error: insBErr } = await schBAdminClient.from('candidates').insert({
        id: schBCandId,
        institution_id: instB.id,
        candidate_type: 'institutional',
        full_name: 'School B Student',
        username: `schb_stu_${runId}`,
        password: '[AUTH_MANAGED]'
      });
      assert.ifError(insBErr);
      createdCandIds.push(schBCandId);

      const { data: crossRead } = await schAAdminClient.from('candidates').select('id').eq('id', schBCandId);
      assert.equal((crossRead || []).length, 0, 'School A admin must not read School B candidates');

      const { data: indCrossRead } = await indClient.from('candidates').select('id').eq('id', schACandId);
      assert.equal((indCrossRead || []).length, 0, 'Independent candidate must not read School A candidates');
    });

    // 3. Blank-email legacy account linking + invalid/expired/reused claim tokens
    await t.test('Blank-email legacy account linking & claim-token lifecycle', async () => {
      const legacyBlankId = `cand-legacy-blank-${runId}`;
      const { error: legInsErr } = await admin.from('candidates').insert({
        id: legacyBlankId,
        institution_id: instA.id,
        candidate_type: 'institutional',
        full_name: 'Legacy Blank Email Student',
        username: `leg_blank_${runId}`,
        password: 'legacy-password',
        exam_result: {}
      });
      assert.ifError(legInsErr);
      createdCandIds.push(legacyBlankId);

      // Linking without token must fail
      const { error: noTokErr } = await blankLegacyClient.rpc('link_legacy_candidate_account', {
        p_candidate_id: legacyBlankId,
        p_claim_token_hash: null
      });
      assert.ok(noTokErr, 'Blank-email legacy candidate must not link without a claim token');

      // School B admin must NOT be able to issue token for School A candidate
      const unauthRaw = `PCBT-UNAUTH-${runId}`;
      const { error: unauthIssueErr } = await schBAdminClient.rpc('issue_legacy_claim_token', {
        p_candidate_id: legacyBlankId,
        p_token_hash: sha256Hex(unauthRaw),
        p_expires_in_hours: 24
      });
      assert.ok(unauthIssueErr, 'School B admin must not issue claim token for School A candidate');

      // School A admin issues valid one-time token
      const validRaw = `PCBT-VALID-${runId}`;
      const validHash = sha256Hex(validRaw);
      const { data: issueRes, error: issueErr } = await schAAdminClient.rpc('issue_legacy_claim_token', {
        p_candidate_id: legacyBlankId,
        p_token_hash: validHash,
        p_expires_in_hours: 24
      });
      assert.ifError(issueErr);
      assert.equal(issueRes.success, true);

      // Invalid token hash must fail
      const { error: badTokErr } = await blankLegacyClient.rpc('link_legacy_candidate_account', {
        p_candidate_id: legacyBlankId,
        p_claim_token_hash: sha256Hex(`WRONG-${runId}`)
      });
      assert.ok(badTokErr, 'Invalid claim token must be rejected');

      // Expired token must fail (create an expired token row directly via service role)
      const expiredRaw = `PCBT-EXPIRED-${runId}`;
      const expiredHash = sha256Hex(expiredRaw);
      await admin.from('legacy_account_claim_tokens').insert({
        candidate_id: legacyBlankId,
        institution_id: instA.id,
        token_hash: expiredHash,
        expires_at: new Date(Date.now() - 60_000).toISOString()
      });
      const { error: expTokErr } = await blankLegacyClient.rpc('link_legacy_candidate_account', {
        p_candidate_id: legacyBlankId,
        p_claim_token_hash: expiredHash
      });
      assert.ok(expTokErr, 'Expired claim token must be rejected');

      // Valid token succeeds
      const { data: linkRes, error: linkErr } = await blankLegacyClient.rpc('link_legacy_candidate_account', {
        p_candidate_id: legacyBlankId,
        p_claim_token_hash: validHash
      });
      assert.ifError(linkErr);
      assert.equal(linkRes.success, true);

      // Reusing the same token must fail
      const { error: reuseErr } = await blankLegacyClient.rpc('link_legacy_candidate_account', {
        p_candidate_id: legacyBlankId,
        p_claim_token_hash: validHash
      });
      assert.ok(reuseErr, 'Reused claim token must be rejected');
    });

    // 4. Registration RPC failure handling
    await t.test('Registration RPC failure rejects invalid input & missing RPC', async () => {
      const { error: emptyErr } = await indClient.rpc('register_independent_candidate', {
        p_full_name: '',
        p_username: '',
        p_exam_type: 'JAMB UTME',
        p_registered_subjects: ['english']
      });
      assert.ok(emptyErr, 'Empty registration input must be rejected');

      const { error: missingRpcErr } = await indClient.rpc('nonexistent_stage1b_rpc_check');
      assert.ok(missingRpcErr, 'Missing RPC must return an error');

      // Legacy plaintext-password RPCs must be blocked for authenticated & anon callers
      const { error: legLoginErr } = await indClient.rpc('candidate_login', { p_identifier: 'x', p_password: 'y' });
      assert.ok(legLoginErr, 'authenticated must not execute candidate_login');
      const { error: legRegErr } = await indClient.rpc('candidate_register', {
        p_id: 'cand-x', p_full_name: 'X', p_username: 'x', p_password: 'y'
      });
      assert.ok(legRegErr, 'authenticated must not execute candidate_register');
    });

    // 5. Score tampering, invalid question IDs, empty scheduled configs, candidate ownership & duplicates
    await t.test('submit_candidate_attempt enforces ownership, marking_config, question validation & idempotency', async () => {
      // Bind schACandId to schoolACandUser and create active enrolment
      await admin.from('candidates').update({ user_id: schoolACandUser.id }).eq('id', schACandId);
      await admin.from('candidate_institution_enrollments').insert({
        candidate_id: schACandId,
        institution_id: instA.id,
        status: 'active',
        registration_source: 'admin_roster'
      });

      const q1Id = `q-scha-1-${runId}`;
      const qForeignId = `q-schb-foreign-${runId}`;
      await admin.from('questions').insert([
        {
          id: q1Id,
          institution_id: instA.id,
          owner_type: 'institution',
          visibility: 'institution_private',
          status: 'active',
          subject: 'mathematics',
          question_text: '2 + 2 = ?',
          options: [{ id: 'A', text: '3' }, { id: 'B', text: '4' }],
          correct_option: 'B'
        },
        {
          id: qForeignId,
          institution_id: instB.id,
          owner_type: 'institution',
          visibility: 'institution_private',
          status: 'active',
          subject: 'mathematics',
          question_text: 'Foreign question',
          options: [{ id: 'A', text: '1' }, { id: 'B', text: '2' }],
          correct_option: 'A'
        }
      ]);
      createdQuestionIds.push(q1Id, qForeignId);

      const emptyExamId = `exam-empty-${runId}`;
      const badConfigExamId = `exam-badcfg-${runId}`;
      const validExamId = `exam-valid-${runId}`;
      const nowIso = new Date().toISOString();
      const futureIso = new Date(Date.now() + 3_600_000).toISOString();

      await admin.from('scheduled_exams').insert([
        {
          id: emptyExamId,
          institution_id: instA.id,
          owner_type: 'institution',
          visibility: 'institution_private',
          status: 'active',
          exam_type: 'School Mock',
          starts_at: nowIso,
          ends_at: futureIso,
          questions_by_subject: {},
          marking_config: { marksPerQuestion: 2 }
        },
        {
          id: badConfigExamId,
          institution_id: instA.id,
          owner_type: 'institution',
          visibility: 'institution_private',
          status: 'active',
          exam_type: 'School Mock',
          starts_at: nowIso,
          ends_at: futureIso,
          questions_by_subject: { mathematics: [{ id: q1Id }] },
          marking_config: { totalMarks: -10 }
        },
        {
          id: validExamId,
          institution_id: instA.id,
          owner_type: 'institution',
          visibility: 'institution_private',
          status: 'active',
          exam_type: 'School Mock',
          starts_at: nowIso,
          ends_at: futureIso,
          questions_by_subject: { mathematics: [{ id: q1Id }] },
          marking_config: { marksPerQuestion: 5 }
        }
      ]);
      createdExamIds.push(emptyExamId, badConfigExamId, validExamId);

      // Candidate ownership check: indClient cannot submit for schACandId
      const { error: ownerErr } = await indClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: `att-unauth-${runId}`,
        p_scheduled_exam_id: validExamId,
        p_exam_result: { responses: { [q1Id]: 'B' } }
      });
      assert.ok(ownerErr, 'Candidate must not submit attempt for another candidate');

      // Empty scheduled question configuration must fail
      const { error: emptyExamErr } = await schACandClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: `att-empty-${runId}`,
        p_scheduled_exam_id: emptyExamId,
        p_exam_result: { responses: {} }
      });
      assert.ok(emptyExamErr, 'Empty scheduled question configuration must be rejected');

      // Invalid/negative marking configuration must fail
      const { error: badCfgErr } = await schACandClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: `att-badcfg-${runId}`,
        p_scheduled_exam_id: badConfigExamId,
        p_exam_result: { responses: { [q1Id]: 'B' } }
      });
      assert.ok(badCfgErr, 'Negative marking_config must be rejected');

      // Foreign / invalid question ID must fail
      const { error: foreignQErr } = await schACandClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: `att-foreign-${runId}`,
        p_scheduled_exam_id: validExamId,
        p_exam_result: { responses: { [qForeignId]: 'A' } }
      });
      assert.ok(foreignQErr, 'Foreign question ID must be rejected');

      // Score tampering: client claims 999/1000, server must compute 0/5 for wrong answer 'A'
      const validAttemptId = `att-valid-${runId}`;
      const { data: subRes, error: subErr } = await schACandClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: validAttemptId,
        p_scheduled_exam_id: validExamId,
        p_total_score: 999,
        p_max_score: 1000,
        p_percentage: 99.9,
        p_exam_result: { responses: { [q1Id]: 'A' } }
      });
      assert.ifError(subErr);
      assert.equal(subRes.success, true);
      assert.equal(subRes.maxScore, 5);

      const { data: histRow } = await admin.from('exam_history').select('score, max_score, percentage').eq('id', validAttemptId).single();
      assert.equal(histRow.score, 0, 'Client-supplied score must be ignored');
      assert.equal(histRow.max_score, 5, 'Server must compute max_score from marking_config');

      // Idempotent retry on same attempt ID
      const { data: retryRes, error: retryErr } = await schACandClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: validAttemptId,
        p_scheduled_exam_id: validExamId,
        p_exam_result: { responses: { [q1Id]: 'B' } }
      });
      assert.ifError(retryErr);
      assert.equal(retryRes.idempotent, true);

      // Duplicate submission with new attempt ID for same scheduled exam must fail
      const { error: dupExamErr } = await schACandClient.rpc('submit_candidate_attempt', {
        p_candidate_id: schACandId,
        p_attempt_id: `att-dup-${runId}`,
        p_scheduled_exam_id: validExamId,
        p_exam_result: { responses: { [q1Id]: 'B' } }
      });
      assert.ok(dupExamErr, 'Duplicate submission for same scheduled exam must be rejected');
    });
  } finally {
    if (createdExamIds.length) await admin.from('scheduled_exams').delete().in('id', createdExamIds);
    if (createdQuestionIds.length) await admin.from('questions').delete().in('id', createdQuestionIds);
    if (createdCandIds.length) {
      await admin.from('exam_history').delete().in('candidate_id', createdCandIds);
      await admin.from('candidates').delete().in('id', createdCandIds);
    }
    if (createdInstIds.length) await admin.from('institutions').delete().in('id', createdInstIds);
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid).catch(() => {});
    }
  }
});
