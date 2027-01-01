/**
 * Phase 5: PrepCBT Learning Intelligence Engine (LIE)
 * Transparent, data-driven performance & recommendation engine.
 * Formula: Performance = (Correct responses / Valid attempted responses) * 100
 * Practice sessions are stored separately from official examination attempts.
 */

const PRACTICE_STORAGE_PREFIX = 'prepcbt_lie_practice_sessions_';
const MIN_SAMPLE_FOR_CLASSIFICATION = 3;

export const getPracticeSessionsForStudent = (studentId) => {
  if (!studentId) return [];
  try {
    const raw = localStorage.getItem(`${PRACTICE_STORAGE_PREFIX}${studentId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const savePracticeSessionResult = ({
  studentId,
  subjectId,
  topic,
  subtopic = '',
  answers = {},
  questions = [],
  timeSpentSeconds = 0
}) => {
  if (!studentId || !subjectId) return null;
  let attempts = 0;
  let correct = 0;
  let unanswered = 0;

  (questions || []).forEach((q) => {
    if (!q || !q.id || String(q.questionFormat || 'objective').toLowerCase() === 'theory') return;
    const ans = answers[q.id];
    if (ans && ['A', 'B', 'C', 'D'].includes(ans)) {
      attempts += 1;
      if (ans === q.correctOption) correct += 1;
    } else {
      unanswered += 1;
    }
  });

  const performance = attempts > 0 ? Math.round((correct / attempts) * 100) : null;
  const record = {
    id: `lie-prac-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    subjectId,
    topic: (topic || 'General').trim(),
    subtopic: (subtopic || '').trim(),
    attempts,
    correct,
    unanswered,
    totalQuestions: questions.length,
    performance,
    timeSpentSeconds
  };

  const existing = getPracticeSessionsForStudent(studentId);
  const updated = [record, ...existing].slice(0, 100);
  try {
    localStorage.setItem(`${PRACTICE_STORAGE_PREFIX}${studentId}`, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
  return record;
};

const classifyPerformanceBand = (attempts, performance) => {
  if (attempts < MIN_SAMPLE_FOR_CLASSIFICATION || performance === null) {
    return {
      band: 'needs_data',
      label: 'Needs More Assessment Data',
      confidence: `Low sample (${attempts} valid attempt${attempts === 1 ? '' : 's'})`,
      priority: 3
    };
  }
  const confidence = attempts >= 8 ? `High sample (${attempts} attempts)` : `Moderate sample (${attempts} attempts)`;
  if (performance >= 80) {
    return { band: 'strong', label: 'Strong Area', confidence, priority: 5 };
  }
  if (performance >= 65) {
    return { band: 'maintain', label: 'Area to Maintain', confidence, priority: 4 };
  }
  if (performance >= 45) {
    return { band: 'improve', label: 'Area Needing Improvement', confidence, priority: 2 };
  }
  return { band: 'priority_gap', label: 'Priority Learning Gap', confidence, priority: 1 };
};

export const analyzeSingleAttemptInsights = (resultData, questionBank = {}) => {
  if (!resultData) return null;
  const rawAnswers = resultData.answers || resultData.responses || resultData.examConfig?.responses || {};
  const rawQuestionsBySubj =
    (resultData.examQuestionsBySubject && Object.keys(resultData.examQuestionsBySubject).length > 0
      ? resultData.examQuestionsBySubject
      : null) ||
    (resultData.examConfig?.questionSnapshots && typeof resultData.examConfig.questionSnapshots === 'object'
      ? resultData.examConfig.questionSnapshots
      : null) ||
    {};

  const answers = rawAnswers;
  const examQuestionsBySubject = rawQuestionsBySubj;

  const topicMap = new Map();
  const subtopicMap = new Map();
  const subjectMap = new Map();

  let totalAttempts = 0;
  let totalCorrect = 0;
  let totalUnanswered = 0;
  let pendingTheoryCount = 0;

  // Fallback: if Supabase exam_history row lacks per-question snapshots (e.g. practice objective rows),
  // derive subject-level accuracy from authoritative subjectScores so Learning Insights still populates.
  if (Object.keys(examQuestionsBySubject).length === 0 && resultData.subjectScores && typeof resultData.subjectScores === 'object') {
    Object.entries(resultData.subjectScores).forEach(([subId, sc]) => {
      if (!sc || typeof sc !== 'object') return;
      const attempted = Number(sc.attempted ?? sc.total ?? 0);
      const correct = Number(sc.correct ?? 0);
      const total = Number(sc.total ?? attempted);
      const theoryCnt = Number(sc.theoryCount ?? 0);
      if (theoryCnt > 0 && sc.pendingTheoryReview !== false) {
        pendingTheoryCount += theoryCnt;
      }
      if (total <= 0) return;
      const validAttempts = Math.max(0, attempted);
      const unanswered = Math.max(0, total - validAttempts);
      subjectMap.set(subId, { subjectId: subId, attempts: validAttempts, correct, unanswered });
      topicMap.set(`${subId}::General`, { subjectId: subId, topic: 'General', attempts: validAttempts, correct, unanswered });
      totalAttempts += validAttempts;
      totalCorrect += correct;
      totalUnanswered += unanswered;
    });
  }

  Object.entries(examQuestionsBySubject || {}).forEach(([subId, qList]) => {
    if (!subjectMap.has(subId)) {
      subjectMap.set(subId, { subjectId: subId, attempts: 0, correct: 0, unanswered: 0 });
    }
    const subEntry = subjectMap.get(subId);

    (qList || []).forEach((q) => {
      if (!q || !q.id) return;
      if (String(q.questionFormat || 'objective').toLowerCase() === 'theory') {
        pendingTheoryCount += 1;
        return;
      }
      const topic = (q.topic || '').trim() || 'General';
      const subtopic = (q.subtopic || '').trim();
      const ans = answers[q.id];
      const isValidAttempt = Boolean(ans && ['A', 'B', 'C', 'D'].includes(ans));
      const isCorrect = isValidAttempt && ans === q.correctOption;

      if (isValidAttempt) {
        totalAttempts += 1;
        subEntry.attempts += 1;
        if (isCorrect) {
          totalCorrect += 1;
          subEntry.correct += 1;
        }
      } else {
        totalUnanswered += 1;
        subEntry.unanswered += 1;
      }

      const tKey = `${subId}::${topic}`;
      if (!topicMap.has(tKey)) {
        topicMap.set(tKey, { subjectId: subId, topic, attempts: 0, correct: 0, unanswered: 0 });
      }
      const tEntry = topicMap.get(tKey);
      if (isValidAttempt) {
        tEntry.attempts += 1;
        if (isCorrect) tEntry.correct += 1;
      } else {
        tEntry.unanswered += 1;
      }

      if (subtopic) {
        const stKey = `${subId}::${topic}::${subtopic}`;
        if (!subtopicMap.has(stKey)) {
          subtopicMap.set(stKey, { subjectId: subId, topic, subtopic, attempts: 0, correct: 0, unanswered: 0 });
        }
        const stEntry = subtopicMap.get(stKey);
        if (isValidAttempt) {
          stEntry.attempts += 1;
          if (isCorrect) stEntry.correct += 1;
        } else {
          stEntry.unanswered += 1;
        }
      }
    });
  });

  const enrichEntry = (entry) => {
    const performance = entry.attempts > 0 ? Math.round((entry.correct / entry.attempts) * 100) : null;
    const cls = classifyPerformanceBand(entry.attempts, performance);
    const availablePracticeCount = (questionBank[entry.subjectId] || []).filter(
      (q) => !q.mockOnly && (q.questionFormat || 'objective') === 'objective' && ((q.topic || '').trim() || 'General') === entry.topic
    ).length;

    return {
      ...entry,
      performance,
      ...cls,
      availablePracticeCount
    };
  };

  const topics = Array.from(topicMap.values()).map(enrichEntry).sort((a, b) => a.priority - b.priority || (a.performance ?? 100) - (b.performance ?? 100));
  const subtopics = Array.from(subtopicMap.values()).map(enrichEntry).sort((a, b) => a.priority - b.priority);
  const subjects = Array.from(subjectMap.values()).map((s) => ({
    ...s,
    performance: s.attempts > 0 ? Math.round((s.correct / s.attempts) * 100) : null
  }));

  return {
    summary: {
      totalAttempts,
      totalCorrect,
      totalUnanswered,
      pendingTheoryCount,
      overallPerformance: totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null
    },
    subjects,
    topics,
    subtopics,
    strengths: topics.filter((t) => t.band === 'strong' || t.band === 'maintain'),
    gaps: topics.filter((t) => t.band === 'priority_gap' || t.band === 'improve'),
    needsMoreData: topics.filter((t) => t.band === 'needs_data')
  };
};

export const computeCandidateLearningProfile = (student, releasedAttempts = [], questionBank = {}) => {
  const practiceSessions = student?.id ? getPracticeSessionsForStudent(student.id) : [];

  // Combine released exam attempts and separate practice sessions chronologically for topic progression
  const timelineByTopic = new Map(); // `${subId}::${topic}` -> [{ date, source, performance, attempts, correct }]

  // 1. Released exam attempts (oldest -> newest)
  const orderedExams = [...(releasedAttempts || [])].sort(
    (a, b) => new Date(a.submittedAt || 0) - new Date(b.submittedAt || 0)
  );
  orderedExams.forEach((att) => {
    const insight = analyzeSingleAttemptInsights(att, questionBank);
    if (!insight) return;
    insight.topics.forEach((t) => {
      if (t.attempts === 0 || t.performance === null) return;
      const key = `${t.subjectId}::${t.topic}`;
      if (!timelineByTopic.has(key)) timelineByTopic.set(key, []);
      timelineByTopic.get(key).push({
        date: att.submittedAt,
        source: att.scheduledExamTitle || att.examType || 'Examination',
        performance: t.performance,
        attempts: t.attempts,
        correct: t.correct
      });
    });
  });

  // 2. Separate LIE Practice sessions (oldest -> newest)
  const orderedPractice = [...practiceSessions].sort(
    (a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0)
  );
  orderedPractice.forEach((p) => {
    if (!p.attempts || p.performance === null) return;
    const key = `${p.subjectId}::${p.topic}`;
    if (!timelineByTopic.has(key)) timelineByTopic.set(key, []);
    timelineByTopic.get(key).push({
      date: p.timestamp,
      source: 'Focused Practice',
      performance: p.performance,
      attempts: p.attempts,
      correct: p.correct
    });
  });

  const topicProfiles = [];
  timelineByTopic.forEach((events, key) => {
    const [subjectId, topic] = key.split('::');
    const sorted = [...events].sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
    const totalAttempts = sorted.reduce((sum, e) => sum + e.attempts, 0);
    const totalCorrect = sorted.reduce((sum, e) => sum + e.correct, 0);
    const cumulativePerf = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null;
    const firstPerf = sorted[0]?.performance ?? null;
    const latestPerf = sorted[sorted.length - 1]?.performance ?? null;
    const delta = sorted.length >= 2 && firstPerf !== null && latestPerf !== null ? latestPerf - firstPerf : null;

    const cls = classifyPerformanceBand(totalAttempts, latestPerf ?? cumulativePerf);
    const availablePracticeCount = (questionBank[subjectId] || []).filter(
      (q) => !q.mockOnly && (q.questionFormat || 'objective') === 'objective' && ((q.topic || '').trim() || 'General') === topic
    ).length;

    topicProfiles.push({
      subjectId,
      topic,
      attempts: totalAttempts,
      correct: totalCorrect,
      performance: cumulativePerf,
      latestPerformance: latestPerf,
      firstPerformance: firstPerf,
      delta,
      history: sorted,
      availablePracticeCount,
      ...cls
    });
  });

  topicProfiles.sort((a, b) => a.priority - b.priority || (a.latestPerformance ?? 100) - (b.latestPerformance ?? 100));

  const masteryList = topicProfiles.map((t) => {
    const perf = t.latestPerformance ?? t.performance ?? 0;
    let masteryLevel = 'Calibrating';
    if (t.attempts >= 5 && perf >= 80) masteryLevel = 'Mastered';
    else if (t.attempts >= 3 && perf >= 65) masteryLevel = 'Developing';
    else if (t.attempts >= 3) masteryLevel = 'Needs Focus';
    return { ...t, masteryLevel };
  });

  const adaptivePathway = [
    {
      stage: 1,
      title: 'Priority Gap Repair',
      description: 'Focus first on weak topics below 65% accuracy.',
      items: masteryList.filter((t) => t.masteryLevel === 'Needs Focus').slice(0, 3)
    },
    {
      stage: 2,
      title: 'Sample Consolidation',
      description: 'Complete at least 5 questions in developing or under-sampled topics.',
      items: masteryList.filter((t) => t.masteryLevel === 'Calibrating' || t.masteryLevel === 'Developing').slice(0, 3)
    },
    {
      stage: 3,
      title: 'Mastery Verification',
      description: 'Topics at 80%+ across 5+ attempts — maintain with periodic drills.',
      items: masteryList.filter((t) => t.masteryLevel === 'Mastered').slice(0, 3)
    }
  ];

  return {
    topicProfiles: masteryList,
    adaptivePathway,
    practiceSessions,
    strengths: masteryList.filter((t) => t.band === 'strong' || t.band === 'maintain'),
    gaps: masteryList.filter((t) => t.band === 'priority_gap' || t.band === 'improve'),
    needsMoreData: masteryList.filter((t) => t.band === 'needs_data')
  };
};
