import React, { useState, useMemo, useEffect } from 'react';
import { 
  Award, CheckCircle2, XCircle, Clock, RotateCcw, 
  ChevronRight, BookOpen, AlertCircle, FileText, Check, HelpCircle,
  GraduationCap, Brain
} from 'lucide-react';
import { getWassceGrade } from '../data/questions';
import { getAllSubjects, getStudentScheduledRank, getQuestionBank } from '../utils/storage';
import { fetchScheduledExamReviewViaRpc } from '../services/supabaseService';
import { computeExamScoring } from '../utils/scoring';
import { computeResultVerificationRef } from '../utils/verification';
import { analyzeSingleAttemptInsights } from '../utils/learningIntelligence';
import LearningInsightsPanel from './LearningInsightsPanel';
import MathText from './MathText';
import Question from './Question';

export default function ResultAnalytics({ 
  resultData, 
  onRetake, 
  onPracticeSubject,
  onPracticeTopic,
  onGoToDashboard,
  activeStudent 
}) {
  const { examConfig, answers: rawAnswers, examQuestionsBySubject: rawQuestionsBySubject, timeSpentSeconds } = resultData;
  const { examType, candidateName, candidateReg, subjects } = examConfig;
  const [scheduledReview, setScheduledReview] = useState(null);

  useEffect(() => {
    let cancelled = false;
    if (examConfig?.scheduledExamId && examConfig?.attemptId) {
      fetchScheduledExamReviewViaRpc(examConfig.attemptId).then((res) => {
        if (!cancelled && res.success && res.data) {
          setScheduledReview(res.data);
        }
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [examConfig?.scheduledExamId, examConfig?.attemptId]);

  const answers = scheduledReview?.answers || rawAnswers;
  const examQuestionsBySubject = scheduledReview?.questionsBySubject || rawQuestionsBySubject;

  const [resultSection, setResultSection] = useState('result'); // 'result' | 'insights'
  const [reviewFilter, setReviewFilter] = useState('all'); // 'all' | 'incorrect' | 'correct'
  const [activeReviewSubject, setActiveReviewSubject] = useState(subjects[0] || 'all');
  const allSubjects = getAllSubjects();
  const lieInsights = useMemo(
    () => analyzeSingleAttemptInsights(resultData, getQuestionBank()),
    [resultData]
  );

  const normLabel = (v) => String(v || '').trim().toUpperCase();
  const effectiveServer = scheduledReview || resultData?.serverResult;
  const serverRes = effectiveServer && effectiveServer.resultsReleased !== false
    ? effectiveServer
    : null;
  const hasServerResult = Boolean(
    serverRes &&
    serverRes.totalScore !== null &&
    serverRes.totalScore !== undefined
  );

  // Use authoritative serverResult when present; only fall back to local computeExamScoring for offline/legacy results
  const computed = useMemo(() => computeExamScoring({
    examType,
    subjects,
    answers,
    examQuestionsBySubject,
    markingConfig: examConfig?.markingConfig || null
  }), [examType, subjects, answers, examQuestionsBySubject, examConfig?.markingConfig]);

  const subjectScores = subjects.map(subId => {
    const subObj = allSubjects.find(s => s.id === subId) || { name: subId, id: subId };
    const srvSubj = hasServerResult ? serverRes.subjectScores?.[subId] : null;
    const s = srvSubj || computed.subjectScores[subId] || { correct: 0, attempted: 0, total: 0, score: 0, percentage: 0 };
    const total = Number(s.total ?? s.attempted ?? 0);
    const correct = Number(s.correct ?? 0);
    const attempted = Number(s.attempted ?? total);
    const percentage = Number(s.percentage ?? (total > 0 ? Math.round((correct / total) * 100) : 0));
    const scaledScore = Number(s.score ?? Math.round(percentage));
    return {
      subId,
      name: subObj.name,
      totalQuestions: total,
      attempted,
      correct,
      scaledScore,
      percentage,
      wassce: getWassceGrade(percentage)
    };
  });

  const totalScaledJambScore = hasServerResult ? Number(serverRes.totalScore) : computed.totalScore;
  const maxPossibleScore = hasServerResult ? Number(serverRes.maxScore || computed.maxScore || 100) : computed.maxScore;
  const totalCorrect = subjectScores.reduce((acc, curr) => acc + curr.correct, 0);
  const totalQuestions = subjectScores.reduce((acc, curr) => acc + curr.totalQuestions, 0);
  const overallPercentage = hasServerResult
    ? Math.round(Number(serverRes.percentage ?? computed.percentage))
    : computed.percentage;
  const isSingleSubjectResult = subjects.length <= 1;
  const studentRank = examConfig?.scheduledExamId
    ? getStudentScheduledRank(examConfig.scheduledExamId, candidateReg, examConfig.candidateId)
    : null;

  // Format time spent
  const formatTimeSpent = (secs) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}m ${s}s`;
  };

  // Viability remark for Nigerian universities (JAMB benchmark)
  const getJambRemark = (score) => {
    if (score >= 300) return { label: 'Exceptional (Tier 1 Medicine / Law / Eng. Guaranteed)', color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' };
    if (score >= 250) return { label: 'Very High (Competitive for Federal Universities)', color: 'text-sky-400 bg-sky-500/10 border-sky-500/30' };
    if (score >= 200) return { label: 'Satisfactory (Above General Federal University Cutoff)', color: 'text-blue-400 bg-blue-500/10 border-blue-500/30' };
    if (score >= 160) return { label: 'Eligible for State Universities & Polytechnics', color: 'text-amber-400 bg-amber-500/10 border-amber-500/30' };
    return { label: 'Below Average Cutoff — Needs Remedial Practice', color: 'text-rose-400 bg-rose-500/10 border-rose-500/30' };
  };

  // Compile question review list
  const reviewQuestions = (examQuestionsBySubject[activeReviewSubject] || []).filter(q => {
    const studentAns = answers[q.id];
    const isCorrect = Boolean(q.correctOption) && normLabel(studentAns) === normLabel(q.correctOption);
    if (reviewFilter === 'correct') return isCorrect;
    if (reviewFilter === 'incorrect') return !isCorrect;
    return true;
  });

  return (
    <div className="printable-transcript max-w-6xl mx-auto px-4 py-8 space-y-8 animate-in fade-in duration-300 print:p-0 print:space-y-5">
      {/* Section Switcher: Official Examination Result vs My Learning Insights */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-2 shadow-sm print:hidden">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setResultSection('result')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              resultSection === 'result'
                ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                : 'text-[#64748B] hover:text-[#172B4D] dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <Award size={15} />
            <span>A. Examination Result</span>
          </button>
          <button
            type="button"
            onClick={() => setResultSection('insights')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              resultSection === 'insights'
                ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                : 'text-[#64748B] hover:text-[#172B4D] dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <Brain size={15} />
            <span>B. My Learning Insights</span>
          </button>
        </div>
        {onGoToDashboard && (
          <button
            type="button"
            onClick={onGoToDashboard}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold text-[#102A43] dark:text-teal-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 transition-colors"
          >
            Back to Dashboard
          </button>
        )}
      </div>

      {resultSection === 'insights' ? (
        <LearningInsightsPanel
          insights={lieInsights}
          onStartFocusedPractice={onPracticeTopic}
        />
      ) : (
        <>
      {resultData?.submissionType === 'auto' && (
        <div
          className="p-4 rounded-xl bg-[#D97706]/10 border border-[#D97706]/30 text-[#D97706] dark:bg-amber-950/50 dark:text-amber-200 text-sm font-semibold flex items-center gap-2.5 print:hidden"
          role="status"
        >
          <Clock size={18} className="shrink-0" />
          <span>Your examination time has expired. Your answers have been submitted automatically.</span>
        </div>
      )}
      {/* Top Banner / Scorecard */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-850 to-slate-900 border border-slate-700/80 rounded-3xl p-6 sm:p-10 shadow-2xl relative overflow-hidden print:bg-white print:border print:border-slate-300 print:shadow-none print:p-6">
        {/* Decorative background glow */}
        <div className="absolute top-0 right-0 -mr-20 -mt-20 w-80 h-80 bg-sky-500/10 rounded-full blur-3xl pointer-events-none"></div>

        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-8">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider bg-sky-500/20 text-sky-400 border border-sky-500/30">
                Official Mock Performance Report
              </span>
              <span className="text-xs text-slate-400">
                Time Elapsed: <strong className="text-slate-200">{formatTimeSpent(timeSpentSeconds)}</strong>
              </span>
            </div>

            <h1 className="text-2xl sm:text-4xl font-extrabold text-white mt-2 tracking-tight">
              {candidateName}
            </h1>
            <p className="text-sm text-slate-400 font-mono mt-0.5">
              Username: <span className="text-sky-400">{candidateReg}</span> • {examType}
              {!examConfig?.isLiePractice && (
                <>
                  {' '}• Ref:{' '}
                  <span className="text-emerald-300 font-semibold">
                    {computeResultVerificationRef(
                      { username: candidateReg, id: examConfig?.candidateId },
                      { id: examConfig?.attemptId, totalScore: totalScaledJambScore }
                    )}
                  </span>
                </>
              )}
            </p>

            <div className="mt-4">
              {String(examType || '').toUpperCase().includes('JAMB') ? (
                <div className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold ${getJambRemark(totalScaledJambScore).color}`}>
                  <Award size={16} />
                  <span>{getJambRemark(totalScaledJambScore).label}</span>
                </div>
              ) : (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-400 text-xs font-bold">
                  <Award size={16} />
                  <span>WASSCE Grade Evaluation Complete</span>
                </div>
              )}
            </div>
          </div>

          {/* Big Score Card */}
          <div className="bg-slate-950/70 border border-slate-700/80 rounded-2xl p-6 text-center shrink-0 min-w-[240px] shadow-xl backdrop-blur-md">
            {maxPossibleScore > 100 || String(examType || '').toUpperCase().includes('JAMB') ? (
              <div>
                <span className="text-xs uppercase font-extrabold tracking-wider text-slate-400 font-mono">
                  {isSingleSubjectResult ? 'Practice Score' : 'Aggregate Examination Score'}
                </span>
                <div className="text-5xl sm:text-6xl font-black text-transparent bg-clip-text bg-gradient-to-r from-sky-400 via-sky-300 to-white font-mono my-1">
                  {totalScaledJambScore}
                </div>
                <div className="text-xs text-slate-400 font-mono">
                  out of <span className="font-bold text-white">{maxPossibleScore} Marks</span> ({overallPercentage}%)
                </div>
              </div>
            ) : (
              <div>
                <span className="text-xs uppercase font-extrabold tracking-wider text-slate-400 font-mono">
                  Practice Score
                </span>
                <div className="text-5xl sm:text-6xl font-black text-sky-400 font-mono my-1">
                  {totalScaledJambScore}
                </div>
                <div className="text-xs text-slate-400 font-mono">
                  out of <span className="font-bold text-white">{maxPossibleScore}</span> ({totalCorrect} of {totalQuestions} Correct)
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="mt-8 pt-6 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4 print:hidden">
          <div className="flex flex-wrap items-center gap-3">
            {onGoToDashboard && (
              <button
                type="button"
                onClick={onGoToDashboard}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-xs sm:text-sm shadow-lg shadow-emerald-500/25 transition hover:scale-[1.02]"
              >
                <GraduationCap size={17} />
                <span>Return to My Student Dashboard</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRetake}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs sm:text-sm font-bold shadow-lg shadow-sky-600/30 transition"
            >
              <RotateCcw size={16} />
              <span>Take Another Exam</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs sm:text-sm font-semibold border border-slate-700 transition"
            >
              <FileText size={16} />
              <span>Print Score Slip</span>
            </button>
          </div>
        </div>
      </div>

      {/* Subject-by-Subject Score Breakdown Cards (Screen) & Structured Table (Print PDF) */}
      <div className="space-y-4">
        {studentRank && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 print:bg-slate-100 print:border-slate-300 flex items-center justify-between text-xs sm:text-sm">
            <span className="font-bold uppercase tracking-wider text-amber-300 print:text-black">
              Official Scheduled Mock Ranking{studentRank.examTitle ? ` (${studentRank.examTitle})` : ''}
            </span>
            <span className="font-mono font-black text-base text-amber-400 print:text-black">
              Rank #{studentRank.rank} <span className="text-xs font-semibold text-slate-400 print:text-slate-600">of {studentRank.totalCandidates} Candidates</span>
            </span>
          </div>
        )}

        <h2 className="text-xl font-bold text-white print:text-black flex items-center gap-2">
          <Award className="text-sky-400 print:hidden" size={20} />
          <span>Subject Performance & Grades</span>
        </h2>

        {/* Print-only clean breakdown table */}
        <div className="hidden print:block">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-100">
                <th className="p-2.5 font-bold">Subject</th>
                <th className="p-2.5 font-bold text-center">Correct / Total</th>
                <th className="p-2.5 font-bold text-center">Accuracy</th>
                <th className="p-2.5 font-bold text-right">{examType === 'WASSCE' ? 'Grade' : 'Score (/100)'}</th>
              </tr>
            </thead>
            <tbody>
              {subjectScores.map(sub => (
                <tr key={sub.subId}>
                  <td className="p-2.5 font-semibold">{sub.name}</td>
                  <td className="p-2.5 text-center font-mono">{sub.correct} / {sub.totalQuestions}</td>
                  <td className="p-2.5 text-center font-mono">{sub.percentage}%</td>
                  <td className="p-2.5 text-right font-mono font-bold">
                    {examType === 'WASSCE' ? sub.wassce.grade : sub.scaledScore}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[10px] text-slate-500 mt-4 text-right">
            Generated by PrepCBT Official Result Portal • {new Date().toLocaleDateString()}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 print:hidden">
          {subjectScores.map(sub => (
            <div
              key={sub.subId}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg space-y-3 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-white text-sm truncate">{sub.name}</h3>
                  {examType === 'WASSCE' ? (
                    <span className={`px-2 py-0.5 rounded font-mono font-bold text-xs border ${sub.wassce.color}`}>
                      {sub.wassce.grade}
                    </span>
                  ) : (
                    <span className="text-xs font-mono font-bold text-sky-400">
                      {sub.scaledScore}/100
                    </span>
                  )}
                </div>

                {/* Accuracy Bar */}
                <div className="mt-3 space-y-1">
                  <div className="flex justify-between text-xs text-slate-400">
                    <span>Accuracy</span>
                    <span className="font-mono text-white font-bold">{sub.percentage}%</span>
                  </div>
                  <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        sub.percentage >= 70 ? 'bg-emerald-400' : sub.percentage >= 50 ? 'bg-sky-400' : 'bg-rose-500'
                      }`}
                      style={{ width: `${sub.percentage}%` }}
                    ></div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between text-xs text-slate-400 pt-2 border-t border-slate-800/80">
                  <span>Correct: <strong className="text-emerald-400">{sub.correct}</strong></span>
                  <span>Attempted: <strong className="text-white">{sub.attempted}/{sub.totalQuestions}</strong></span>
                </div>
              </div>

              <button
                onClick={() => onPracticeSubject(sub.subId)}
                className="w-full mt-2 py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700/80 text-sky-300 hover:text-sky-200 text-xs font-semibold border border-slate-700/70 transition flex items-center justify-center gap-1.5"
              >
                <BookOpen size={14} />
                <span>Practice Questions</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Comprehensive Question-by-Question Solution Review (Screen Only - Excluded from Printed PDF) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 shadow-xl space-y-6 print:hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-800">
          <div>
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <CheckCircle2 className="text-sky-400" size={20} />
              <span>Thorough Solution & Explanation Review</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Review every attempted and skipped question with examiner notes and step-by-step guidance.
            </p>
          </div>

          {/* Filter Pills */}
          <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
            <button
              onClick={() => setReviewFilter('all')}
              className={`px-3 py-1.5 rounded-lg font-semibold transition ${
                reviewFilter === 'all'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All Questions
            </button>
            <button
              onClick={() => setReviewFilter('incorrect')}
              className={`px-3 py-1.5 rounded-lg font-semibold transition ${
                reviewFilter === 'incorrect'
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Incorrect / Missed
            </button>
            <button
              onClick={() => setReviewFilter('correct')}
              className={`px-3 py-1.5 rounded-lg font-semibold transition ${
                reviewFilter === 'correct'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Correct
            </button>
          </div>
        </div>

        {/* Subject Review Switcher */}
        <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-none">
          {subjects.map(subId => {
            const sub = allSubjects.find(s => s.id === subId);
            return (
              <button
                key={subId}
                onClick={() => setActiveReviewSubject(subId)}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                  activeReviewSubject === subId
                    ? 'bg-sky-600 text-white shadow-md shadow-sky-600/30'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {sub?.name || subId}
              </button>
            );
          })}
        </div>

        {/* Questions Cards */}
        <div className="space-y-4">
          {reviewQuestions.length === 0 ? (
            <div className="py-12 text-center text-slate-400">
              No questions found under the "{reviewFilter}" filter for this subject.
            </div>
          ) : (
            reviewQuestions.map((q, idx) => {
              const studentAns = answers[q.id];
              const isCorrect = studentAns === q.correctOption;
              const isSkipped = !studentAns;

              return (
                <div
                  key={q.id}
                  className="p-5 rounded-2xl border bg-slate-950/60 border-slate-800 transition-all hover:border-slate-700"
                >
                  <Question
                    question={q}
                    questionNumber={idx + 1}
                    totalQuestions={reviewQuestions.length}
                    studentAnswer={studentAns}
                    mode="review"
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
}
