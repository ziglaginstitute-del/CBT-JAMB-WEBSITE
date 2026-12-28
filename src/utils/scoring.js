/**
 * Shared authoritative scoring utility for PrepCBT.
 * - Single-subject practice/exam: normalized to maximumScore = 100, displayedScore = percentage.
 * - Multi-subject combined examination (e.g. 4-subject JAMB mock): each subject contributes / 100,
 *   total maxScore = subjects.length * 100 (400 for 4 subjects).
 */

export function computeExamScoring({
  examType = 'JAMB UTME',
  subjects = [],
  answers = {},
  examQuestionsBySubject = {},
  markingConfig = null
}) {
  const safeSubjects = Array.isArray(subjects) && subjects.length > 0
    ? subjects
    : Object.keys(examQuestionsBySubject || {});

  let totalQuestions = 0;
  let totalCorrect = 0;
  let totalAttempted = 0;
  let sumSubjectScaled = 0;
  const subjectScores = {};

  safeSubjects.forEach((subId) => {
    const questions = (examQuestionsBySubject && examQuestionsBySubject[subId]) || [];
    let subCorrect = 0;
    let subAttempted = 0;
    let objectiveCount = 0;
    let theoryCount = 0;
    let theoryAnswered = 0;

    questions.forEach((q) => {
      if (!q || !q.id) return;
      if (q.questionFormat === 'theory') {
        theoryCount += 1;
        if (typeof answers[q.id] === 'string' && answers[q.id].trim().length > 0) {
          theoryAnswered += 1;
        }
      } else {
        objectiveCount += 1;
        const ans = answers[q.id];
        if (ans !== undefined && ans !== null && String(ans).trim() !== '') {
          subAttempted += 1;
          totalAttempted += 1;
          if (String(ans).trim().toUpperCase() === String(q.correctOption || '').trim().toUpperCase()) {
            subCorrect += 1;
            totalCorrect += 1;
          }
        }
      }
    });

    totalQuestions += objectiveCount;
    const subPercentage = objectiveCount > 0 ? Math.round((subCorrect / objectiveCount) * 100) : 0;
    sumSubjectScaled += subPercentage;

    subjectScores[subId] = {
      correct: subCorrect,
      attempted: subAttempted,
      total: objectiveCount,
      score: subPercentage,
      percentage: subPercentage,
      maxScore: 100,
      ...(theoryCount > 0 ? { theoryCount, theoryAnswered, pendingTheoryReview: true } : {})
    };
  });

  const isSingleSubject = safeSubjects.length <= 1;

  // Explicit markingConfig override when provided (e.g. scheduled exam configuration)
  const configuredMax = Number(markingConfig?.totalMarks || markingConfig?.maxScore || 0);
  let maxScore;
  let totalScore;
  let percentage;

  if (configuredMax > 0) {
    maxScore = configuredMax;
    totalScore = totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * maxScore) : 0;
    percentage = totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0;
  } else if (isSingleSubject) {
    // Every single-subject practice/exam is scored out of 100
    maxScore = 100;
    percentage = totalQuestions > 0 ? Math.round((totalCorrect / totalQuestions) * 100) : 0;
    totalScore = percentage;
  } else {
    // Multi-subject combined examination: each subject contributes / 100
    maxScore = safeSubjects.length * 100;
    totalScore = sumSubjectScaled;
    percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0;
  }

  return {
    totalScore,
    maxScore,
    percentage,
    totalCorrect,
    totalAttempted,
    totalQuestions,
    subjectScores,
    isSingleSubject
  };
}
