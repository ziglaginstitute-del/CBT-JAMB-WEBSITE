import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const testUrl = process.env.SUPABASE_TEST_URL;
const testServiceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const testAnonKey = process.env.SUPABASE_TEST_ANON_KEY || testServiceKey;
const hasLiveEnv = Boolean(testUrl && testServiceKey);

const createAuthedClient = async (email, password) => {
  const client = createClient(testUrl, testAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  assert.ifError(error);
  assert.ok(data?.session?.access_token, `Expected session for ${email}`);
  return { client, user: data.user };
};

const buildSampleQuestions = (prefix, subject, count, ownerExtras = {}) => {
  const list = [];
  for (let i = 1; i <= count; i += 1) {
    list.push({
      id: `${prefix}-${subject}-${i}`,
      subject,
      topic: 'Staging Seed Topic',
      difficulty: 'Intermediate',
      question: `Staging ${subject} question #${i}`,
      options: [
        { id: 'A', text: 'Option A' },
        { id: 'B', text: 'Option B' },
        { id: 'C', text: 'Option C' },
        { id: 'D', text: 'Option D' }
      ],
      correctOption: 'A',
      explanation: `Staging explanation #${i}`,
      questionFormat: 'objective',
      examStandard: 'UTME',
      ...ownerExtras
    });
  }
  return list;
};

test('Phase 1 Staging Database Validation (recover_question_records, save_scheduled_exam, get_scheduled_exam_questions)', async (t) => {
  if (!hasLiveEnv) {
    t.skip('Isolated staging environment unavailable (SUPABASE_TEST_URL / SUPABASE_TEST_SERVICE_ROLE_KEY not set); skipping live staging DB validation.');
    return;
  }

  const admin = createClient(testUrl, testServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const anonClient = createClient(testUrl, testAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const runId = crypto.randomBytes(4).toString('hex');
  const password = `StgPass!${runId}99`;
  const createdUserIds = [];
  const createdInstIds = [];
  const createdCandIds = [];
  const createdQuestionIds = [];
  const createdExamIds = [];
  const createdAttemptIds = [];

  const createTestAuthUser = async (prefix) => {
    const email = `stg-${prefix}-${runId}@example.com`;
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
    // 1. Seed Platform Admin, School A & School B, School Admins, Candidates & Enrolments
    const platAdminUser = await createTestAuthUser('plat-admin');
    const indUser = await createTestAuthUser('ind-cand');
    const schAAdminUser = await createTestAuthUser('scha-admin');
    const schACandUser = await createTestAuthUser('scha-cand');
    const schAInactiveUser = await createTestAuthUser('scha-inact');
    const schBAdminUser = await createTestAuthUser('schb-admin');

    const { error: paErr } = await admin.from('platform_admins').insert({
      user_id: platAdminUser.id,
      email: platAdminUser.email
    });
    assert.ifError(paErr);

    const { data: instA, error: instAErr } = await admin
      .from('institutions')
      .insert({
        name: `Staging School A ${runId}`,
        code: `STGA-${runId.toUpperCase()}`,
        status: 'active',
        owner_user_id: schAAdminUser.id,
        contact_email: schAAdminUser.email
      })
      .select()
      .single();
    assert.ifError(instAErr);
    createdInstIds.push(instA.id);

    const { data: instB, error: instBErr } = await admin
      .from('institutions')
      .insert({
        name: `Staging School B ${runId}`,
        code: `STGB-${runId.toUpperCase()}`,
        status: 'active',
        owner_user_id: schBAdminUser.id,
        contact_email: schBAdminUser.email
      })
      .select()
      .single();
    assert.ifError(instBErr);
    createdInstIds.push(instB.id);

    const { error: memErr } = await admin.from('institution_memberships').insert([
      { institution_id: instA.id, user_id: schAAdminUser.id, role: 'admin', status: 'active' },
      { institution_id: instB.id, user_id: schBAdminUser.id, role: 'admin', status: 'active' }
    ]);
    assert.ifError(memErr);

    const indCandId = `cand-stg-ind-${runId}`;
    const schACandId = `cand-stg-scha-${runId}`;
    const schAInactiveCandId = `cand-stg-inact-${runId}`;
    createdCandIds.push(indCandId, schACandId, schAInactiveCandId);

    const { error: candErr } = await admin.from('candidates').insert([
      {
        id: indCandId,
        user_id: indUser.id,
        full_name: `Staging Independent ${runId}`,
        username: `stg_ind_${runId}`,
        password: '[AUTH_MANAGED]',
        candidate_type: 'independent',
        status: 'Pending'
      },
      {
        id: schACandId,
        user_id: schACandUser.id,
        full_name: `Staging School A Student ${runId}`,
        username: `stga-stu-${runId}`,
        password: '[AUTH_MANAGED]',
        candidate_type: 'institutional',
        institution_id: instA.id,
        status: 'Pending'
      },
      {
        id: schAInactiveCandId,
        user_id: schAInactiveUser.id,
        full_name: `Staging Inactive Student ${runId}`,
        username: `stga-inact-${runId}`,
        password: '[AUTH_MANAGED]',
        candidate_type: 'institutional',
        institution_id: instA.id,
        status: 'Pending'
      }
    ]);
    assert.ifError(candErr);

    const { error: enrErr } = await admin.from('candidate_institution_enrollments').insert([
      { candidate_id: schACandId, institution_id: instA.id, status: 'active' },
      { candidate_id: schAInactiveCandId, institution_id: instA.id, status: 'suspended' }
    ]);
    assert.ifError(enrErr);

    const { client: platAdminClient } = await createAuthedClient(platAdminUser.email, password);
    const { client: indClient } = await createAuthedClient(indUser.email, password);
    const { client: schAAdminClient } = await createAuthedClient(schAAdminUser.email, password);
    const { client: schACandClient } = await createAuthedClient(schACandUser.email, password);
    const { client: schAInactiveClient } = await createAuthedClient(schAInactiveUser.email, password);

    // 2. Seed Platform & Institution-Private Questions via recover_question_records()
    const platEng = buildSampleQuestions(`q-stg-plat-${runId}`, 'english', 60);
    const platMath = buildSampleQuestions(`q-stg-plat-${runId}`, 'mathematics', 40);
    const platPhys = buildSampleQuestions(`q-stg-plat-${runId}`, 'physics', 40);
    const platChem = buildSampleQuestions(`q-stg-plat-${runId}`, 'chemistry', 40);
    const allPlatQuestions = [...platEng, ...platMath, ...platPhys, ...platChem];
    allPlatQuestions.forEach((q) => createdQuestionIds.push(q.id));

    await t.test('A. recover_question_records(): objective, theory, ID preservation, duplicates, conflicts & cross-tenant rejection', async () => {
      const { data: recPlat, error: recPlatErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: allPlatQuestions,
        p_institution_id: null
      });
      assert.ifError(recPlatErr);
      assert.equal(recPlat.insertedCount, 180);

      // Theory question recovery (empty options & omitted correctOption)
      const theoryId = `q-stg-theory-${runId}`;
      createdQuestionIds.push(theoryId);
      const { data: recTheory, error: recTheoryErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: [{
          id: theoryId,
          subject: 'english',
          question: 'Explain the theme of staging validation.',
          options: [],
          questionFormat: 'theory'
        }],
        p_institution_id: null
      });
      assert.ifError(recTheoryErr);
      assert.equal(recTheory.insertedCount, 1);

      // Missing questionFormat rejected
      const { error: missingFmtErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: [{
          id: `q-stg-nofmt-${runId}`,
          subject: 'english',
          question: 'Missing format',
          options: []
        }],
        p_institution_id: null
      });
      assert.ok(missingFmtErr, 'Expected error when questionFormat is omitted');

      // Duplicate IDs in payload rejected
      const { error: dupErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: [platEng[0], platEng[0]],
        p_institution_id: null
      });
      assert.ok(dupErr, 'Expected error on duplicate IDs');

      // Conflicting existing record rejected
      const { error: conflictErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: [{ ...platEng[0], question: 'Tampered question text' }],
        p_institution_id: null
      });
      assert.ok(conflictErr, 'Expected error on conflicting existing record');

      // Cross-institution recovery rejected
      const { error: crossErr } = await schAAdminClient.rpc('recover_question_records', {
        p_questions: buildSampleQuestions(`q-stg-cross-${runId}`, 'english', 1),
        p_institution_id: instB.id
      });
      assert.ok(crossErr, 'Expected error when School A admin recovers for School B');

      // Invalid correctOption rejected
      const { error: badOptErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: [{
          ...platEng[0],
          id: `q-stg-badopt-${runId}`,
          correctOption: 'Z'
        }],
        p_institution_id: null
      });
      assert.ok(badOptErr, 'Expected error on invalid correctOption');

      // Valid institution-private questions for School A & School B
      const schAQs = buildSampleQuestions(`q-stg-scha-${runId}`, 'mathematics', 5);
      const schBQs = buildSampleQuestions(`q-stg-schb-${runId}`, 'mathematics', 5);
      schAQs.forEach((q) => createdQuestionIds.push(q.id));
      schBQs.forEach((q) => createdQuestionIds.push(q.id));

      const { error: recAErr } = await schAAdminClient.rpc('recover_question_records', {
        p_questions: schAQs,
        p_institution_id: instA.id
      });
      assert.ifError(recAErr);

      const { error: recBErr } = await admin.rpc('recover_question_records', {
        p_questions: schBQs,
        p_institution_id: instB.id
      });
      // Service role has auth.uid() = null, so use School B admin? Seed via platAdminClient (platform admin allowed for instB)
      assert.ok(recBErr);
      const { error: recBPlatErr } = await platAdminClient.rpc('recover_question_records', {
        p_questions: schBQs,
        p_institution_id: instB.id
      });
      assert.ifError(recBPlatErr);
    });

    // 3. save_scheduled_exam() & get_scheduled_exam_questions()
    const now = Date.now();
    const futureStart = new Date(now + 3600_000).toISOString();
    const futureEnd = new Date(now + 7200_000).toISOString();
    const activeStart = new Date(now - 600_000).toISOString();
    const activeEnd = new Date(now + 3600_000).toISOString();

    const platExamId = `exam-stg-plat-${runId}`;
    const instAExamId = `exam-stg-insta-${runId}`;
    const instBExamId = `exam-stg-instb-${runId}`;
    createdExamIds.push(platExamId, instAExamId, instBExamId);

    await t.test('B. save_scheduled_exam(): JAMB, WAEC, duration, marking_config, cross-tenant & post-activity immutability', async () => {
      // Valid JAMB exam (60/40/40/40)
      const { error: jambErr } = await platAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          id: platExamId,
          title: `Staging JAMB Mock ${runId}`,
          accessCode: `PIN${runId.slice(0, 4).toUpperCase()}`,
          examType: 'jamb',
          subjectIds: ['english', 'mathematics', 'physics', 'chemistry'],
          durationMinutes: 120,
          startsAt: activeStart,
          endsAt: activeEnd,
          markingConfig: { mode: 'scaled', totalMarks: 400 },
          questionsBySubject: {
            english: platEng.map((q) => ({ id: q.id })),
            mathematics: platMath.map((q) => ({ id: q.id })),
            physics: platPhys.map((q) => ({ id: q.id })),
            chemistry: platChem.map((q) => ({ id: q.id }))
          }
        }
      });
      assert.ifError(jambErr);

      // Valid WAEC exam for School A (per_question marking)
      const { error: waecErr } = await schAAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          id: instAExamId,
          institutionId: instA.id,
          title: `Staging WAEC School A ${runId}`,
          accessCode: `WAEC${runId.slice(0, 4).toUpperCase()}`,
          examType: 'waec',
          subjectIds: ['mathematics'],
          durationMinutes: 60,
          startsAt: futureStart,
          endsAt: futureEnd,
          markingConfig: { mode: 'per_question', marksPerQuestion: 2 },
          questionsBySubject: {
            mathematics: [1, 2, 3, 4, 5].map((i) => ({ id: `q-stg-scha-${runId}-mathematics-${i}` }))
          }
        }
      });
      assert.ifError(waecErr);

      // Pre-activity update allowed (change window to activeStart/activeEnd so candidate can test delivery)
      const { error: preUpdErr } = await schAAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          id: instAExamId,
          isUpdate: true,
          institutionId: instA.id,
          title: `Staging WAEC School A Active ${runId}`,
          accessCode: `WAEC${runId.slice(0, 4).toUpperCase()}`,
          examType: 'waec',
          subjectIds: ['mathematics'],
          durationMinutes: 60,
          startsAt: activeStart,
          endsAt: activeEnd,
          markingConfig: { mode: 'per_question', marksPerQuestion: 2 },
          questionsBySubject: {
            mathematics: [1, 2, 3, 4, 5].map((i) => ({ id: `q-stg-scha-${runId}-mathematics-${i}` }))
          }
        }
      });
      assert.ifError(preUpdErr);

      // Post-activity immutability: platExamId has startsAt <= now(), so duration change must fail
      const { error: postDurErr } = await platAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          id: platExamId,
          isUpdate: true,
          title: `Staging JAMB Mock ${runId}`,
          accessCode: `PIN${runId.slice(0, 4).toUpperCase()}`,
          examType: 'jamb',
          subjectIds: ['english', 'mathematics', 'physics', 'chemistry'],
          durationMinutes: 90,
          startsAt: activeStart,
          endsAt: activeEnd,
          markingConfig: { mode: 'scaled', totalMarks: 400 },
          questionsBySubject: {
            english: platEng.map((q) => ({ id: q.id })),
            mathematics: platMath.map((q) => ({ id: q.id })),
            physics: platPhys.map((q) => ({ id: q.id })),
            chemistry: platChem.map((q) => ({ id: q.id }))
          }
        }
      });
      assert.ok(postDurErr, 'Expected error modifying duration after examination start');

      // Zero duration rejected
      const { error: zeroDurErr } = await platAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          title: 'Zero Duration',
          accessCode: 'ZERO1',
          examType: 'waec',
          subjectIds: ['mathematics'],
          durationMinutes: 0,
          startsAt: futureStart,
          endsAt: futureEnd,
          questionsBySubject: { mathematics: [{ id: platMath[0].id }] }
        }
      });
      assert.ok(zeroDurErr, 'Expected error on zero duration');

      // Invalid JAMB counts rejected
      const { error: badJambErr } = await platAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          title: 'Bad JAMB Count',
          accessCode: 'BJAMB',
          examType: 'jamb',
          subjectIds: ['english'],
          durationMinutes: 60,
          startsAt: futureStart,
          endsAt: futureEnd,
          questionsBySubject: { english: [{ id: platEng[0].id }] }
        }
      });
      assert.ok(badJambErr, 'Expected error on invalid JAMB count');

      // School B exam for cross-tenant isolation test
      const { error: instBErr } = await platAdminClient.rpc('save_scheduled_exam', {
        p_exam: {
          id: instBExamId,
          institutionId: instB.id,
          title: `Staging School B Exam ${runId}`,
          accessCode: `SCHB${runId.slice(0, 4).toUpperCase()}`,
          examType: 'waec',
          subjectIds: ['mathematics'],
          durationMinutes: 45,
          startsAt: activeStart,
          endsAt: activeEnd,
          markingConfig: { mode: 'per_question', marksPerQuestion: 1 },
          questionsBySubject: {
            mathematics: [1, 2, 3, 4, 5].map((i) => ({ id: `q-stg-schb-${runId}-mathematics-${i}` }))
          }
        }
      });
      assert.ifError(instBErr);
    });

    await t.test('C. get_scheduled_exam_questions(): access scoping, no answer keys & anon blocked', async () => {
      // Independent candidate accesses platform exam
      const { data: platDelivery, error: platDelErr } = await indClient.rpc('get_scheduled_exam_questions', {
        p_scheduled_exam_id: platExamId
      });
      assert.ifError(platDelErr);
      assert.equal(platDelivery.totalQuestions, 180);
      assert.equal(platDelivery.questionsBySubject.english[0].correctOption, undefined);
      assert.equal(platDelivery.questionsBySubject.english[0].explanation, undefined);

      // School A active candidate accesses School A exam
      const { data: instADelivery, error: instADelErr } = await schACandClient.rpc('get_scheduled_exam_questions', {
        p_scheduled_exam_id: instAExamId
      });
      assert.ifError(instADelErr);
      assert.equal(instADelivery.totalQuestions, 5);

      // School A candidate blocked from School B exam
      const { error: crossDelErr } = await schACandClient.rpc('get_scheduled_exam_questions', {
        p_scheduled_exam_id: instBExamId
      });
      assert.ok(crossDelErr, 'Expected School A candidate to be blocked from School B exam');

      // Inactive enrolment blocked
      const { error: inactDelErr } = await schAInactiveClient.rpc('get_scheduled_exam_questions', {
        p_scheduled_exam_id: instAExamId
      });
      assert.ok(inactDelErr, 'Expected suspended candidate enrolment to be blocked');

      // Anon blocked
      const { error: anonErr } = await anonClient.rpc('get_scheduled_exam_questions', {
        p_scheduled_exam_id: platExamId
      });
      assert.ok(anonErr, 'Expected anon caller to be rejected');
    });
  } finally {
    // Cleanup ONLY records created during this runId
    if (createdAttemptIds.length > 0) {
      await admin.from('exam_history').delete().in('id', createdAttemptIds);
      await admin.from('practice_attempt_manifests').delete().in('attempt_id', createdAttemptIds);
    }
    if (createdExamIds.length > 0) {
      await admin.from('exam_history').delete().in('scheduled_exam_id', createdExamIds);
      await admin.from('scheduled_exams').delete().in('id', createdExamIds);
    }
    if (createdQuestionIds.length > 0) {
      await admin.from('questions').delete().in('id', createdQuestionIds);
    }
    if (createdCandIds.length > 0) {
      await admin.from('candidate_institution_enrollments').delete().in('candidate_id', createdCandIds);
      await admin.from('candidates').delete().in('id', createdCandIds);
    }
    if (createdInstIds.length > 0) {
      await admin.from('institution_memberships').delete().in('institution_id', createdInstIds);
      await admin.from('institutions').delete().in('id', createdInstIds);
    }
    if (createdUserIds.length > 0) {
      await admin.from('platform_admins').delete().in('user_id', createdUserIds);
      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid);
      }
    }
  }
});
