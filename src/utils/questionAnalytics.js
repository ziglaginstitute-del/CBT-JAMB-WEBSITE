/**
 * Phase 4: Intelligent Question Bank Analytics
 * Computes real question-level, topic-level, and subtopic-level performance
 * from submitted candidate attempts. Never labels a question defective on small samples.
 */

const MIN_SAMPLE_FOR_DIFFICULTY = 5;
const MIN_SAMPLE_FOR_QUALITY_REVIEW = 10;

export const computeQuestionBankAnalytics = (questionBank = {}, candidates = []) => {
  const questionStats = new Map(); // qId -> stats
  const topicStats = new Map(); // `${sub}::${topic}` -> stats
  const subtopicStats = new Map(); // `${sub}::${topic}::${subtopic}` -> stats

  const allQuestions = [];
  Object.entries(questionBank || {}).forEach(([subId, list]) => {
    (list || []).forEach((q) => {
      if (!q || !q.id) return;
      allQuestions.push({ ...q, subject: q.subject || subId });
      questionStats.set(q.id, {
        id: q.id,
        subject: q.subject || subId,
        topic: (q.topic || '').trim() || 'General',
        subtopic: (q.subtopic || '').trim() || '',
        difficulty: q.difficulty || 'Intermediate',
        correctOption: q.correctOption || null,
        questionFormat: q.questionFormat || 'objective',
        presentedCount: 0,
        attempts: 0,
        correctCount: 0,
        optionCounts: { A: 0, B: 0, C: 0, D: 0 }
      });
    });
  });

  // Collect unique submitted attempts across candidates
  const seenAttemptIds = new Set();
  (candidates || []).forEach((cand) => {
    const history = Array.isArray(cand.examHistory) && cand.examHistory.length > 0
      ? cand.examHistory
      : (cand.examResult?.submittedAt ? [cand.examResult] : []);

    history.forEach((att) => {
      if (!att || (!att.submittedAt && att.totalScore === undefined)) return;
      if (att.id && seenAttemptIds.has(att.id)) return;
      if (att.id) seenAttemptIds.add(att.id);

      const answers = att.answers || {};
      const qBySub = att.examQuestionsBySubject || {};

      Object.entries(qBySub).forEach(([subId, qList]) => {
        (qList || []).forEach((q) => {
          if (!q || !q.id || q.questionFormat === 'theory') return;
          if (!questionStats.has(q.id)) {
            questionStats.set(q.id, {
              id: q.id,
              subject: q.subject || subId,
              topic: (q.topic || '').trim() || 'General',
              subtopic: (q.subtopic || '').trim() || '',
              difficulty: q.difficulty || 'Intermediate',
              correctOption: q.correctOption || null,
              questionFormat: q.questionFormat || 'objective',
              presentedCount: 0,
              attempts: 0,
              correctCount: 0,
              optionCounts: { A: 0, B: 0, C: 0, D: 0 }
            });
          }
          const stat = questionStats.get(q.id);
          stat.presentedCount += 1;

          const picked = answers[q.id];
          if (picked && ['A', 'B', 'C', 'D'].includes(picked)) {
            stat.attempts += 1;
            stat.optionCounts[picked] = (stat.optionCounts[picked] || 0) + 1;
            if (picked === (stat.correctOption || q.correctOption)) {
              stat.correctCount += 1;
            }
          }
        });
      });
    });
  });

  // Finalize question-level metrics & aggregate topic/subtopic stats
  const questionAnalyticsList = [];
  questionStats.forEach((stat) => {
    const correctRate = stat.attempts > 0 ? Math.round((stat.correctCount / stat.attempts) * 100) : null;

    let empiricalDifficulty = 'Insufficient Sample';
    if (stat.attempts >= MIN_SAMPLE_FOR_DIFFICULTY && correctRate !== null) {
      if (correctRate >= 75) empiricalDifficulty = 'Easy (Empirical)';
      else if (correctRate >= 40) empiricalDifficulty = 'Moderate (Empirical)';
      else empiricalDifficulty = 'Challenging (Empirical)';
    }

    let qualityStatus = 'Healthy';
    if (stat.attempts < MIN_SAMPLE_FOR_QUALITY_REVIEW) {
      qualityStatus = 'Sample Too Small';
    } else if (correctRate !== null && (correctRate < 15 || correctRate > 96)) {
      qualityStatus = 'Review Recommended';
    }

    const enriched = {
      ...stat,
      correctRate,
      empiricalDifficulty,
      qualityStatus
    };
    questionAnalyticsList.push(enriched);

    // Topic aggregation
    const tKey = `${stat.subject}::${stat.topic}`;
    if (!topicStats.has(tKey)) {
      topicStats.set(tKey, {
        subject: stat.subject,
        topic: stat.topic,
        questionCount: 0,
        attempts: 0,
        correctCount: 0
      });
    }
    const tEntry = topicStats.get(tKey);
    tEntry.questionCount += 1;
    tEntry.attempts += stat.attempts;
    tEntry.correctCount += stat.correctCount;

    // Subtopic aggregation (only when subtopic is set)
    if (stat.subtopic) {
      const stKey = `${stat.subject}::${stat.topic}::${stat.subtopic}`;
      if (!subtopicStats.has(stKey)) {
        subtopicStats.set(stKey, {
          subject: stat.subject,
          topic: stat.topic,
          subtopic: stat.subtopic,
          questionCount: 0,
          attempts: 0,
          correctCount: 0
        });
      }
      const stEntry = subtopicStats.get(stKey);
      stEntry.questionCount += 1;
      stEntry.attempts += stat.attempts;
      stEntry.correctCount += stat.correctCount;
    }
  });

  const topicAnalytics = Array.from(topicStats.values())
    .map((t) => ({
      ...t,
      correctRate: t.attempts > 0 ? Math.round((t.correctCount / t.attempts) * 100) : null
    }))
    .sort((a, b) => b.attempts - a.attempts || b.questionCount - a.questionCount);

  const subtopicAnalytics = Array.from(subtopicStats.values())
    .map((st) => ({
      ...st,
      correctRate: st.attempts > 0 ? Math.round((st.correctCount / st.attempts) * 100) : null
    }))
    .sort((a, b) => b.attempts - a.attempts || b.questionCount - a.questionCount);

  const totalQuestions = allQuestions.length;
  const classifiedQuestions = allQuestions.filter(
    (q) => q.topic && q.topic.trim() && q.topic.trim().toLowerCase() !== 'general' && q.subtopic && q.subtopic.trim()
  ).length;

  return {
    byQuestionId: Object.fromEntries(questionAnalyticsList.map((q) => [q.id, q])),
    questionAnalyticsList: questionAnalyticsList.sort((a, b) => b.attempts - a.attempts),
    topicAnalytics,
    subtopicAnalytics,
    classificationSummary: {
      totalQuestions,
      classifiedQuestions,
      needsClassification: Math.max(0, totalQuestions - classifiedQuestions)
    }
  };
};
