import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { 
  Clock, Flag, ChevronLeft, ChevronRight, Calculator, CheckCircle2, 
  AlertTriangle, User, HelpCircle, Send, GraduationCap, Grid, ChevronDown, ChevronUp
} from 'lucide-react';
import { SUBJECTS } from '../data/questions';
import { getQuestionBank } from '../utils/storage';
import JambCalculator from './JambCalculator';
import MathText from './MathText';
import Question from './Question';
import TheoryExamView from './TheoryExamView';
import { logExamEvent, summarizeAttemptAudit } from '../utils/auditLog';
import {
  saveAttemptResponseViaRpc,
  getAttemptResponsesViaRpc
} from '../services/supabaseService';

export default function ExamInterface({ examConfig, onFinishExam, onExitExam }) {
  const { examType, candidateName, candidateReg, subjects, durationMinutes } = examConfig;
  const isUntimed = Boolean(examConfig.isUntimed);

  const draftKey = useMemo(() => {
    const candKey = examConfig.candidateId || examConfig.candidateReg || 'anon';
    const examKey = examConfig.scheduledExamId || examConfig.examType || 'mock';
    const attKey = examConfig.attemptId ? `_${examConfig.attemptId}` : '';
    return `prepcbt_exam_draft_${candKey}_${examKey}${attKey}`;
  }, [examConfig.candidateId, examConfig.candidateReg, examConfig.scheduledExamId, examConfig.examType, examConfig.attemptId]);

  const savedDraft = useMemo(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.attemptId && examConfig.attemptId && parsed.attemptId !== examConfig.attemptId) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }, [draftKey, examConfig.attemptId]);

  const isSubmittedRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const computeInitialEndTimestamp = () => {
    const durationEnd =
      savedDraft?.endTimestamp && Number.isFinite(savedDraft.endTimestamp)
        ? savedDraft.endTimestamp
        : Date.now() + (durationMinutes || 60) * 60 * 1000;
    const scheduledEnd = examConfig.endsAt ? new Date(examConfig.endsAt).getTime() : NaN;
    if (!Number.isNaN(scheduledEnd)) {
      return Math.min(durationEnd, scheduledEnd);
    }
    return durationEnd;
  };

  const endTimestampRef = useRef(computeInitialEndTimestamp());

  // Active Subject ID
  const [activeSubject, setActiveSubject] = useState(() =>
    savedDraft?.activeSubject && subjects.includes(savedDraft.activeSubject)
      ? savedDraft.activeSubject
      : (subjects[0] || 'english')
  );

  // Answers Map: { [questionId]: 'A' | 'B' | 'C' | 'D' }
  const [answers, setAnswers] = useState(() =>
    savedDraft?.answers && typeof savedDraft.answers === 'object' ? savedDraft.answers : {}
  );

  // Flagged Map: { [questionId]: boolean }
  const [flagged, setFlagged] = useState(() =>
    savedDraft?.flagged && typeof savedDraft.flagged === 'object' ? savedDraft.flagged : {}
  );

  // Active question index within current subject
  const [subjectQuestionIndices, setSubjectQuestionIndices] = useState(() => {
    const initial = {};
    subjects.forEach(s => {
      const savedIdx = savedDraft?.subjectQuestionIndices?.[s];
      initial[s] = typeof savedIdx === 'number' && savedIdx >= 0 ? savedIdx : 0;
    });
    return initial;
  });

  // Timer: durationMinutes * 60 seconds (or elapsedSeconds when untimed)
  const [timeLeft, setTimeLeft] = useState(() => {
    if (isUntimed) return (durationMinutes || 60) * 60;
    return Math.max(0, Math.ceil((endTimestampRef.current - Date.now()) / 1000));
  });
  const [elapsedSeconds, setElapsedSeconds] = useState(() =>
    typeof savedDraft?.elapsedSeconds === 'number' && savedDraft.elapsedSeconds >= 0
      ? savedDraft.elapsedSeconds
      : 0
  );
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
  const [showHotkeysHelp, setShowHotkeysHelp] = useState(false);
  const [isMobilePaletteOpen, setIsMobilePaletteOpen] = useState(false);
  const [fontScale, setFontScale] = useState(() => {
    try {
      return localStorage.getItem('prepcbt_exam_font_scale') || 'normal';
    } catch {
      return 'normal';
    }
  });
  const [isOffline, setIsOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));

  const attemptId = examConfig.attemptId || draftKey;
  const examTitle = examConfig.scheduledExamTitle || examType || 'JAMB UTME';

  useEffect(() => {
    logExamEvent({
      attemptId,
      candidateId: examConfig.candidateId || '',
      candidateName,
      username: candidateReg,
      examTitle,
      eventType: savedDraft ? 'session_restored' : 'exam_started',
      details: savedDraft ? 'Recovered draft after browser refresh/reload' : `${subjects.length} subject(s)`
    });
  }, []);

  useEffect(() => {
    const goOffline = () => {
      setIsOffline(true);
      if (!isSubmittedRef.current) {
        logExamEvent({
          attemptId,
          candidateId: examConfig.candidateId || '',
          candidateName,
          username: candidateReg,
          examTitle,
          eventType: 'network_offline',
          details: 'Connection lost; answers saved locally'
        });
      }
    };
    const goOnline = () => {
      setIsOffline(false);
      if (!isSubmittedRef.current) {
        logExamEvent({
          attemptId,
          candidateId: examConfig.candidateId || '',
          candidateName,
          username: candidateReg,
          examTitle,
          eventType: 'network_reconnected',
          details: 'Network connection restored'
        });
      }
    };
    const onVisChange = () => {
      if (isSubmittedRef.current) return;
      logExamEvent({
        attemptId,
        candidateId: examConfig.candidateId || '',
        candidateName,
        username: candidateReg,
        examTitle,
        eventType: document.visibilityState === 'hidden' ? 'tab_hidden' : 'tab_returned'
      });
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [attemptId, examConfig.candidateId, candidateName, candidateReg, examTitle]);

  // Compile list of questions for each subject in this exam with anti-malpractice shuffling
  const examQuestionsBySubject = useMemo(() => {
    let baseMap = {};
    if (examConfig.questionsBySubject && Object.keys(examConfig.questionsBySubject).length > 0) {
      baseMap = examConfig.questionsBySubject;
    } else {
      const bank = getQuestionBank();
      subjects.forEach(subId => {
        baseMap[subId] = bank[subId] || [];
      });
    }

    // Anti-malpractice deterministic shuffle:
    // Every student receives the exact same questions from the question bank,
    // but shuffled uniquely per candidate session so adjacent seats don't match!
    const seed = examConfig.candidateReg || examConfig.candidateId || 'seed-default';
    let sVal = 0;
    for (let i = 0; i < seed.length; i++) {
      sVal = (sVal * 31 + seed.charCodeAt(i)) % 2147483647;
    }

    const shuffledMap = {};
    subjects.forEach(subId => {
      const rawList = [...(baseMap[subId] || [])];
      let localSeed = (sVal + subId.length * 17) % 2147483647;
      const getRng = () => {
        localSeed = (localSeed * 16807) % 2147483647;
        return (localSeed - 1) / 2147483646;
      };

      // Fisher-Yates deterministic shuffle
      for (let i = rawList.length - 1; i > 0; i--) {
        const j = Math.floor(getRng() * (i + 1));
        [rawList[i], rawList[j]] = [rawList[j], rawList[i]];
      }

      shuffledMap[subId] = rawList;
    });

    return shuffledMap;
  }, [subjects, examConfig.questionsBySubject, examConfig.candidateReg, examConfig.candidateId]);

  const currentSubjectQuestions = examQuestionsBySubject[activeSubject] || [];
  const currentQIndex = subjectQuestionIndices[activeSubject] || 0;
  const currentQuestion = currentSubjectQuestions[currentQIndex];

  const isLocked = isSubmitting || isSubmittedRef.current || (!isUntimed && timeLeft <= 0);

  const handleAutoSubmit = useCallback(async (submissionType = 'auto') => {
    if (isSubmittedRef.current) return;
    isSubmittedRef.current = true;
    setIsSubmitting(true);
    setSubmitError('');
    setShowSubmitConfirm(false);

    try {
      logExamEvent({
        attemptId,
        candidateId: examConfig.candidateId || '',
        candidateName,
        username: candidateReg,
        examTitle,
        eventType: submissionType === 'auto' ? 'exam_auto_submitted' : 'exam_submitted',
        details: `Answered ${Object.keys(answers).length} question(s)`
      });
      const auditSummary = summarizeAttemptAudit(attemptId);

      await onFinishExam({
        examConfig,
        answers,
        flagged,
        examQuestionsBySubject,
        submissionType,
        auditSummary,
        timeSpentSeconds: isUntimed ? elapsedSeconds : Math.max(0, (durationMinutes || 60) * 60 - timeLeft)
      });

      try {
        localStorage.removeItem(draftKey);
      } catch {
        // Ignore storage errors
      }
    } catch (err) {
      isSubmittedRef.current = false;
      setIsSubmitting(false);
      setSubmitError(err?.message || 'Submission could not be completed. Your answers are safely saved—please click Submit again.');
    }
  }, [draftKey, examConfig, answers, flagged, examQuestionsBySubject, durationMinutes, timeLeft, elapsedSeconds, isUntimed, onFinishExam]);

  // Keep latest auto-submit reference so timer interval never invokes a stale closure
  const latestAutoSubmitRef = useRef(handleAutoSubmit);
  useEffect(() => {
    latestAutoSubmitRef.current = handleAutoSubmit;
  }, [handleAutoSubmit]);

  const [answerSavedAt, setAnswerSavedAt] = useState(() => savedDraft?.answerSavedAt || {});

  // Persist active exam draft to localStorage so refreshes do not lose answers, timestamps, or timer
  useEffect(() => {
    if (isSubmittedRef.current) return;
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({
          attemptId: examConfig.attemptId || null,
          answers,
          answerSavedAt,
          flagged,
          activeSubject,
          subjectQuestionIndices,
          endTimestamp: endTimestampRef.current,
          elapsedSeconds
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [draftKey, answers, answerSavedAt, flagged, activeSubject, subjectQuestionIndices, elapsedSeconds]);

  // Countdown timer effect (or elapsed time counter when untimed)
  useEffect(() => {
    if (isUntimed) {
      const interval = setInterval(() => {
        setElapsedSeconds(prev => prev + 1);
      }, 1000);
      return () => clearInterval(interval);
    }

    // If restored draft already expired, submit immediately on next tick
    if (endTimestampRef.current <= Date.now()) {
      latestAutoSubmitRef.current();
      return undefined;
    }

    const interval = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((endTimestampRef.current - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
        latestAutoSubmitRef.current();
      }
    }, 1000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      const remaining = Math.max(0, Math.ceil((endTimestampRef.current - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0 && !isSubmittedRef.current) {
        clearInterval(interval);
        latestAutoSubmitRef.current('auto');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [isUntimed]);

  const serverSaveTimersRef = useRef({});

  // Restore durable server-saved responses when resuming an authenticated attempt
  useEffect(() => {
    const serverAttemptId = examConfig.attemptId;
    if (!serverAttemptId || !examConfig.isCandidateSession) return;
    let active = true;
    (async () => {
      const res = await getAttemptResponsesViaRpc(serverAttemptId);
      if (!active || !res.success) return;
      if (res.responses && Object.keys(res.responses).length > 0) {
        setAnswers((prev) => ({ ...res.responses, ...prev }));
      }
      if (res.savedAtByQuestion && Object.keys(res.savedAtByQuestion).length > 0) {
        setAnswerSavedAt((prev) => ({ ...res.savedAtByQuestion, ...prev }));
      }
    })();
    return () => { active = false; };
  }, [examConfig.attemptId, examConfig.isCandidateSession]);

  // Clear pending server-save timers on unmount
  useEffect(() => {
    return () => {
      Object.values(serverSaveTimersRef.current || {}).forEach((id) => clearTimeout(id));
    };
  }, []);

  const handleSelectOption = useCallback((optionLabel) => {
    if (!currentQuestion || isLocked) return;
    const qid = currentQuestion.id;
    const isTheoryQ = String(currentQuestion.questionFormat || '').toLowerCase() === 'theory';
    setAnswers(prev => ({
      ...prev,
      [qid]: optionLabel
    }));
    setAnswerSavedAt(prev => ({
      ...prev,
      [qid]: new Date().toISOString()
    }));

    // Debounced durable server save for authenticated candidate attempts (localStorage remains fallback)
    if (examConfig.attemptId && examConfig.isCandidateSession) {
      if (serverSaveTimersRef.current[qid]) {
        clearTimeout(serverSaveTimersRef.current[qid]);
      }
      const delay = isTheoryQ ? 750 : 250;
      serverSaveTimersRef.current[qid] = setTimeout(async () => {
        const res = await saveAttemptResponseViaRpc({
          attemptId: examConfig.attemptId,
          questionId: qid,
          responseText: String(optionLabel ?? ''),
          responseMeta: {
            questionFormat: isTheoryQ ? 'theory' : 'objective',
            ...(examConfig.scheduledExamId ? { scheduledExamId: examConfig.scheduledExamId } : {})
          }
        });
        if (res.success && res.data?.savedAt) {
          setAnswerSavedAt(prev => ({ ...prev, [qid]: res.data.savedAt }));
        }
      }, delay);
    }
  }, [currentQuestion, isLocked, examConfig.attemptId, examConfig.isCandidateSession]);

  const handleToggleFlag = useCallback(() => {
    if (!currentQuestion || isLocked) return;
    setFlagged(prev => ({
      ...prev,
      [currentQuestion.id]: !prev[currentQuestion.id]
    }));
  }, [currentQuestion, isLocked]);

  const handleNext = useCallback(() => {
    if (currentQIndex < currentSubjectQuestions.length - 1) {
      setSubjectQuestionIndices(prev => ({
        ...prev,
        [activeSubject]: currentQIndex + 1
      }));
    } else {
      // Optional: jump to next subject if at end of current
      const currentSubIdx = subjects.indexOf(activeSubject);
      if (currentSubIdx < subjects.length - 1) {
        setActiveSubject(subjects[currentSubIdx + 1]);
      }
    }
  }, [currentQIndex, currentSubjectQuestions.length, activeSubject, subjects]);

  const handlePrev = useCallback(() => {
    if (currentQIndex > 0) {
      setSubjectQuestionIndices(prev => ({
        ...prev,
        [activeSubject]: currentQIndex - 1
      }));
    } else {
      // Jump to previous subject if at start
      const currentSubIdx = subjects.indexOf(activeSubject);
      if (currentSubIdx > 0) {
        const prevSub = subjects[currentSubIdx - 1];
        const prevQuestions = examQuestionsBySubject[prevSub] || [];
        setActiveSubject(prevSub);
        setSubjectQuestionIndices(prev => ({
          ...prev,
          [prevSub]: Math.max(0, prevQuestions.length - 1)
        }));
      }
    }
  }, [currentQIndex, activeSubject, subjects, examQuestionsBySubject]);

  // Global Keyboard Shortcuts handler (A, B, C, D, N, P, R, S)
  useEffect(() => {
    const handleKeyDown = (e) => {
      // If user is focused on an input or calculator, or exam is locked, ignore
      if (isLocked) return;
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;

      const key = e.key.toUpperCase();

      if (['A', 'B', 'C', 'D'].includes(key) && currentQuestion?.questionFormat !== 'theory') {
        e.preventDefault();
        handleSelectOption(key);
      } else if (key === 'N') {
        e.preventDefault();
        handleNext();
      } else if (key === 'P') {
        e.preventDefault();
        handlePrev();
      } else if (key === 'R') {
        e.preventDefault();
        handleToggleFlag();
      } else if (key === 'S') {
        e.preventDefault();
        setShowSubmitConfirm(true);
      } else if (key === 'C') {
        // Toggle calculator with 'C'
        setIsCalculatorOpen(prev => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSelectOption, handleNext, handlePrev, handleToggleFlag, isLocked]);

  // Time format: HH:MM:SS
  const formatTime = (secs) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  // Timer warning shifts:
  // < 15 mins: Amber
  // < 5 mins: Pulsing Red
  const isTimeCritical = timeLeft <= 300; // < 5 mins
  const isTimeWarning = timeLeft > 300 && timeLeft <= 900; // 5-15 mins

  // Overall question stats across all subjects
  const allQuestions = useMemo(() => {
    return Object.values(examQuestionsBySubject).flat();
  }, [examQuestionsBySubject]);

  const theoryQuestionsCount = useMemo(
    () => allQuestions.filter((q) => String(q?.questionFormat || '').toLowerCase() === 'theory').length,
    [allQuestions]
  );
  const objectiveQuestionsCount = allQuestions.length - theoryQuestionsCount;
  const isTheoryOnlySession =
    (String(examConfig.questionFormat || '').toLowerCase() === 'theory' || (theoryQuestionsCount > 0 && objectiveQuestionsCount === 0)) &&
    allQuestions.length > 0;
  const isMixedPaperSession = theoryQuestionsCount > 0 && objectiveQuestionsCount > 0;
  const totalTheoryMarks = useMemo(
    () => allQuestions.reduce(
      (sum, q) => sum + (String(q?.questionFormat || '').toLowerCase() === 'theory' ? Number(q.marks || 10) : 0),
      0
    ),
    [allQuestions]
  );

  const totalAnswered = useMemo(() => {
    return allQuestions.filter(q => !!answers[q.id]).length;
  }, [allQuestions, answers]);

  const totalFlagged = useMemo(() => {
    return allQuestions.filter(q => !!flagged[q.id]).length;
  }, [allQuestions, flagged]);

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-950 text-[#172B4D] dark:text-slate-100 flex flex-col select-none overflow-x-hidden">
      {submitError && (
        <div
          role="alert"
          className="bg-[#DC2626] text-white px-4 py-2.5 text-[13px] font-medium flex items-center justify-center gap-2 text-center"
        >
          <AlertTriangle size={16} className="shrink-0" />
          <span>{submitError}</span>
        </div>
      )}

      {/* Official CBT / Written Theory Top Bar (sticky on mobile/tablet so timer & submit stay reachable) */}
      <header
        className={`sticky top-0 z-30 border-b px-3 sm:px-4 py-2.5 sm:py-3 ${
          isTheoryOnlySession
            ? 'bg-amber-50/95 dark:bg-slate-900 border-amber-300/80 dark:border-amber-500/40'
            : 'bg-white dark:bg-slate-900 border-[#E2E8F0] dark:border-slate-800'
        }`}
      >
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          {/* PrepCBT Brand + Candidate Bio Info */}
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0 ${
                isTheoryOnlySession ? 'bg-amber-600' : 'bg-[#102A43] dark:bg-[#159A9C]'
              }`}
            >
              <GraduationCap size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-[#102A43] dark:text-white text-sm font-display">
                  PrepCBT
                </span>
                <span className="text-[#CBD5E1] dark:text-slate-600 hidden sm:inline">|</span>
                <span className="font-semibold text-[#172B4D] dark:text-slate-100 text-sm truncate">
                  {candidateName}
                </span>
                <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-[#102A43]/8 text-[#102A43] dark:bg-teal-950/60 dark:text-teal-300 border border-[#102A43]/15 dark:border-teal-700/40">
                  {candidateReg}
                </span>
                {isTheoryOnlySession && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/40">
                    Written Theory Booklet
                  </span>
                )}
                {isMixedPaperSession && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/40">
                    Mixed: {objectiveQuestionsCount} Obj • {theoryQuestionsCount} Theory
                  </span>
                )}
              </div>
              <div className="text-[12px] text-[#64748B] dark:text-slate-400 truncate">
                {examConfig.scheduledExamTitle || examType} •{' '}
                {isTheoryOnlySession
                  ? `Theory & Written Response Script (${totalTheoryMarks} Total Marks)`
                  : isMixedPaperSession
                    ? 'Objective (MCQ) + Theory Written Paper'
                    : 'Computer-Based Examination'}
              </div>
            </div>
          </div>

          {/* Controls: Offline indicator, Calculator, Shortcuts, Timer & Submit */}
          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
            {isOffline && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-[#D97706]/10 text-[#D97706] border border-[#D97706]/30">
                Offline • Saved Locally
              </span>
            )}
            <button
              type="button"
              onClick={() => setIsCalculatorOpen(!isCalculatorOpen)}
              className={`min-h-[40px] sm:min-h-[38px] flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                isCalculatorOpen
                  ? 'bg-[#102A43] text-white border-[#102A43] dark:bg-[#159A9C] dark:border-[#159A9C]'
                  : 'bg-white text-[#172B4D] border-[#E2E8F0] hover:bg-[#F8FAFC] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-700'
              }`}
              title="Toggle Official JAMB Calculator (HotKey: C)"
            >
              <Calculator size={15} />
              <span className="hidden sm:inline">Calculator [C]</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const order = ['normal', 'large', 'xlarge'];
                const next = order[(order.indexOf(fontScale) + 1) % order.length];
                setFontScale(next);
                try {
                  localStorage.setItem('prepcbt_exam_font_scale', next);
                } catch {}
              }}
              className="min-h-[40px] sm:min-h-[38px] px-2.5 py-2 bg-white text-[#172B4D] hover:bg-[#F8FAFC] rounded-lg border border-[#E2E8F0] text-xs font-mono font-semibold transition-colors dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
              title="Adjust question text size (Readability)"
              aria-label="Adjust question text size"
            >
              {fontScale === 'normal' ? 'A' : fontScale === 'large' ? 'A+' : 'A++'}
            </button>

            <button
              type="button"
              onClick={() => setShowHotkeysHelp(true)}
              className="p-2 bg-white text-[#64748B] hover:text-[#172B4D] hover:bg-[#F8FAFC] rounded-lg border border-[#E2E8F0] transition-colors dark:bg-slate-800 dark:text-slate-400 dark:hover:text-slate-200 dark:border-slate-700"
              title="Keyboard Shortcuts Guide"
              aria-label="Keyboard Shortcuts Guide"
            >
              <HelpCircle size={16} />
            </button>

            {/* Countdown Timer OR Untimed Practice Badge */}
            {isUntimed ? (
              <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg font-mono text-xs sm:text-sm font-bold border bg-[#16A34A]/10 text-[#16A34A] border-[#16A34A]/30 dark:bg-emerald-950/50 dark:text-emerald-300">
                <Clock size={15} />
                <span>Untimed ({formatTime(elapsedSeconds)})</span>
              </div>
            ) : (
              <div
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg font-mono text-sm sm:text-base font-bold border transition-colors ${
                  isTimeCritical
                    ? 'bg-[#DC2626]/10 text-[#DC2626] border-[#DC2626] ring-2 ring-[#DC2626]/30 dark:bg-rose-950/60 dark:text-rose-300'
                    : isTimeWarning
                    ? 'bg-[#D97706]/10 text-[#D97706] border-[#D97706] dark:bg-amber-950/60 dark:text-amber-300'
                    : 'bg-[#102A43]/8 text-[#102A43] border-[#102A43]/20 dark:bg-slate-800 dark:text-teal-300 dark:border-slate-700'
                }`}
                aria-live="polite"
              >
                <Clock size={16} />
                <span>{formatTime(timeLeft)}</span>
                {Number(examConfig.extraTimeMinutes) > 0 && (
                  <span className="ml-1 px-1.5 py-0.5 rounded bg-[#159A9C]/15 text-[#159A9C] text-[10px] font-sans font-semibold">
                    +{examConfig.extraTimeMinutes}m
                  </span>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowSubmitConfirm(true)}
              className="min-h-[40px] sm:min-h-[38px] flex items-center gap-1.5 px-3.5 py-2 bg-[#16A34A] hover:bg-[#15803D] text-white rounded-lg text-xs font-semibold transition-colors"
            >
              <Send size={14} />
              <span>Submit [S]</span>
            </button>
          </div>
        </div>
      </header>

      {/* Subject Tabs Navigation */}
      <div className="bg-white dark:bg-slate-900/80 border-b border-[#E2E8F0] dark:border-slate-800 px-4">
        <div className="max-w-7xl mx-auto flex items-center gap-2 overflow-x-auto py-2.5 scrollbar-none">
          {subjects.map(subId => {
            const sub = SUBJECTS.find(s => s.id === subId) || { name: subId };
            const isActive = activeSubject === subId;
            const subQuestions = examQuestionsBySubject[subId] || [];
            const subAnsweredCount = subQuestions.filter(q => !!answers[q.id]).length;

            return (
              <button
                key={subId}
                type="button"
                onClick={() => setActiveSubject(subId)}
                className={`min-h-[44px] flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                    : 'bg-[#F8FAFC] text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#172B4D] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                }`}
              >
                <span>{sub.name}</span>
                <span className={`px-1.5 py-0.5 rounded text-[11px] font-mono ${
                  isActive
                    ? 'bg-white/20 text-white font-semibold'
                    : 'bg-[#E2E8F0] text-[#172B4D] dark:bg-slate-700 dark:text-slate-300'
                }`}>
                  {subAnsweredCount}/{subQuestions.length}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Mobile Collapsible Question Navigator Toggle */}
      <div className="lg:hidden bg-[#F8FAFC] dark:bg-slate-950 border-b border-[#E2E8F0] dark:border-slate-800 px-4 py-2">
        <button
          type="button"
          onClick={() => setIsMobilePaletteOpen((prev) => !prev)}
          className="w-full min-h-[44px] flex items-center justify-between px-3.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 text-xs font-semibold text-[#102A43] dark:text-slate-100"
        >
          <span className="flex items-center gap-2">
            <Grid size={14} className="text-[#159A9C]" />
            <span>
              Question Navigator ({totalAnswered}/{allQuestions.length} Answered{totalFlagged > 0 ? `, ${totalFlagged} Flagged` : ''})
            </span>
          </span>
          {isMobilePaletteOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>

        {isMobilePaletteOpen && (
          <div className="mt-2 p-3 rounded-lg bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 space-y-3">
            <div className="grid grid-cols-6 sm:grid-cols-8 gap-2 max-h-48 overflow-y-auto p-1">
              {currentSubjectQuestions.map((q, idx) => {
                const isCurrent = currentQIndex === idx;
                const isAnswered = !!answers[q.id];
                const isFlagged = !!flagged[q.id];

                let colorClass =
                  'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';

                if (isAnswered && isFlagged) {
                  colorClass = 'bg-[#159A9C] text-white border-2 border-[#F28C28]';
                } else if (isFlagged) {
                  colorClass = 'bg-[#F28C28]/15 text-[#D97706] border-[#F28C28]';
                } else if (isAnswered) {
                  colorClass = 'bg-[#159A9C] text-white border-[#159A9C]';
                }

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setSubjectQuestionIndices(prev => ({
                        ...prev,
                        [activeSubject]: idx
                      }));
                      setIsMobilePaletteOpen(false);
                    }}
                    className={`min-h-[44px] h-11 rounded-lg font-mono text-xs font-semibold border transition relative ${colorClass} ${
                      isCurrent ? 'ring-2 ring-[#102A43] dark:ring-white ring-offset-1' : ''
                    }`}
                  >
                    {idx + 1}
                    {isFlagged && (
                      <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-[#F28C28] rounded-full border border-white dark:border-slate-900" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-[#E2E8F0] dark:border-slate-800 grid grid-cols-2 gap-1.5 text-[11px] text-[#64748B] dark:text-slate-400">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#159A9C] shrink-0" />
                <span>Answered</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#F28C28]/20 border border-[#F28C28] shrink-0" />
                <span>Flagged</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#159A9C] border-2 border-[#F28C28] shrink-0" />
                <span>Both</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#F8FAFC] border border-[#E2E8F0] dark:bg-slate-800 dark:border-slate-700 shrink-0" />
                <span>Unanswered</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Examination Body */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Left Column: Question Area (Objective CBT Card OR Distinct Theory Answer Booklet) */}
        <div
          className={`lg:col-span-3 min-w-0 flex flex-col justify-between rounded-xl p-5 sm:p-8 shadow-sm border ${
            String(currentQuestion?.questionFormat || '').toLowerCase() === 'theory'
              ? 'bg-amber-50/30 dark:bg-slate-900 border-amber-300/70 dark:border-amber-500/35'
              : 'bg-white dark:bg-slate-900 border-[#E2E8F0] dark:border-slate-800'
          } ${
            fontScale === 'xlarge' ? 'text-[18px] leading-relaxed' : fontScale === 'large' ? 'text-[16px] leading-relaxed' : ''
          }`}
        >
          {currentQuestion && (isMixedPaperSession || String(currentQuestion?.questionFormat || '').toLowerCase() === 'theory') && (
            <div
              className={`mb-5 px-4 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                String(currentQuestion?.questionFormat || '').toLowerCase() === 'theory'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'
                  : 'bg-teal-500/10 border-teal-500/30 text-teal-800 dark:text-teal-300'
              }`}
            >
              <span className="font-bold uppercase tracking-wider">
                {String(currentQuestion?.questionFormat || '').toLowerCase() === 'theory'
                  ? `${isMixedPaperSession ? 'Section B • ' : ''}Written Theory Answer Booklet (${currentQuestion.marks || 10} Marks)`
                  : 'Section A • Objective Multiple Choice (A–D)'}
              </span>
              <span className="text-[11px] opacity-90">
                {String(currentQuestion?.questionFormat || '').toLowerCase() === 'theory'
                  ? 'Type your step-by-step response below • Insert symbols • Attach handwritten workings if needed'
                  : 'Select one option A, B, C, or D'}
              </span>
            </div>
          )}
          {currentQuestion ? (
            String(currentQuestion?.questionFormat || '').toLowerCase() === 'theory' ? (
              <TheoryExamView
                question={currentQuestion}
                questionNumber={currentQIndex + 1}
                totalQuestions={currentSubjectQuestions.length}
                value={answers[currentQuestion.id]}
                onChange={handleSelectOption}
                disabled={isLocked}
                isFlagged={!!flagged[currentQuestion.id]}
                onToggleFlag={handleToggleFlag}
                subjectName={SUBJECTS.find(s => s.id === activeSubject)?.name}
                lastSavedAt={answerSavedAt[currentQuestion.id] || null}
                isSectionB={isMixedPaperSession}
                attemptId={examConfig.attemptId || null}
              />
            ) : (
              <Question
                question={currentQuestion}
                questionNumber={currentQIndex + 1}
                totalQuestions={currentSubjectQuestions.length}
                selectedOption={answers[currentQuestion.id]}
                onSelectOption={handleSelectOption}
                mode="exam"
                disabled={isLocked}
                isFlagged={!!flagged[currentQuestion.id]}
                onToggleFlag={handleToggleFlag}
                subjectName={SUBJECTS.find(s => s.id === activeSubject)?.name}
              />
            )
          ) : (
            <div className="text-center py-12 text-[#64748B] dark:text-slate-400">
              No questions found for this subject.
            </div>
          )}

          {/* CBT Navigation Footer */}
          <div className="mt-8 pt-5 border-t border-[#E2E8F0] dark:border-slate-800 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={handlePrev}
              disabled={currentQIndex === 0 && subjects.indexOf(activeSubject) === 0}
              className="min-h-[44px] flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-[#E2E8F0] bg-white text-[#172B4D] hover:bg-[#F8FAFC] disabled:opacity-40 disabled:cursor-not-allowed transition-colors dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <ChevronLeft size={16} />
              <span>Previous [P]</span>
            </button>

            <button
              type="button"
              onClick={handleNext}
              disabled={currentQIndex === currentSubjectQuestions.length - 1 && subjects.indexOf(activeSubject) === subjects.length - 1}
              className="min-h-[44px] flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-[#102A43] hover:bg-[#1D3B58] text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors dark:bg-[#159A9C] dark:hover:bg-[#128486]"
            >
              <span>Next [N]</span>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        {/* Right Column: Palette Grid & Candidate Summary */}
        <div className="space-y-5 min-w-0 lg:sticky lg:top-4 lg:self-start">
          {/* Palette Grid / Answer Booklet Outline Container (Desktop; mobile uses collapsible top navigator) */}
          <div className="hidden lg:block bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-5 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0] dark:border-slate-800">
              <h3 className="font-semibold text-[#172B4D] dark:text-white text-sm">
                {isTheoryOnlySession ? 'Answer Booklet' : 'Question Navigator'}
              </h3>
              <span className="text-xs text-[#159A9C] font-medium">
                {SUBJECTS.find(s => s.id === activeSubject)?.name}
              </span>
            </div>

            {isTheoryOnlySession ? (
              /* Dedicated Theory Booklet Outline */
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {currentSubjectQuestions.map((q, idx) => {
                  const isCurrent = currentQIndex === idx;
                  const isAnswered = !!answers[q.id];
                  const isFlagged = !!flagged[q.id];
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setSubjectQuestionIndices(prev => ({
                          ...prev,
                          [activeSubject]: idx
                        }));
                      }}
                      className={`w-full px-3 py-2.5 rounded-xl border text-left transition flex items-center justify-between gap-2 text-xs ${
                        isCurrent
                          ? 'bg-amber-500/15 border-amber-500 text-amber-900 dark:text-amber-200 ring-1 ring-amber-500/50'
                          : isAnswered
                            ? 'bg-teal-500/10 border-teal-500/40 text-[#172B4D] dark:text-slate-100'
                            : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B] hover:border-[#CBD5E1] dark:bg-slate-800/70 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold flex items-center gap-1.5">
                          <span>Question {idx + 1}</span>
                          {isFlagged && <span className="w-2 h-2 rounded-full bg-[#F28C28]" title="Flagged" />}
                        </div>
                        <div className="text-[10px] opacity-75 truncate">
                          {q.topic || 'General Theory'} • {q.marks || 10} Marks
                        </div>
                      </div>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                        isAnswered
                          ? 'bg-teal-600 text-white'
                          : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                      }`}>
                        {isAnswered ? 'Written' : 'Blank'}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
            /* Grid of numbers (with THY badge for Mixed papers) */
            <div className="grid grid-cols-5 gap-2 max-h-64 overflow-y-auto p-1">
              {currentSubjectQuestions.map((q, idx) => {
                const isCurrent = currentQIndex === idx;
                const isAnswered = !!answers[q.id];
                const isFlagged = !!flagged[q.id];
                const isTheoryQ = String(q?.questionFormat || '').toLowerCase() === 'theory';

                let colorClass =
                  'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0] hover:border-[#CBD5E1] dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';

                if (isAnswered && isFlagged) {
                  colorClass =
                    'bg-[#159A9C] text-white border-2 border-[#F28C28]';
                } else if (isFlagged) {
                  colorClass =
                    'bg-[#F28C28]/15 text-[#D97706] border-[#F28C28] dark:bg-amber-500/25 dark:text-amber-300 dark:border-amber-500';
                } else if (isAnswered) {
                  colorClass = 'bg-[#159A9C] text-white border-[#159A9C]';
                }

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setSubjectQuestionIndices(prev => ({
                        ...prev,
                        [activeSubject]: idx
                      }));
                    }}
                    aria-label={`Question ${idx + 1}${isTheoryQ ? ' (Theory)' : ''}${isAnswered && isFlagged ? ' (Answered and Flagged)' : isFlagged ? ' (Flagged)' : isAnswered ? ' (Answered)' : ' (Unanswered)'}`}
                    className={`h-9 rounded-lg font-mono text-xs font-semibold border transition relative ${colorClass} ${
                      isCurrent ? 'ring-2 ring-[#102A43] dark:ring-white ring-offset-2 ring-offset-white dark:ring-offset-slate-900' : ''
                    } ${isTheoryQ && isMixedPaperSession ? 'border-b-2 border-b-amber-500' : ''}`}
                    title={isTheoryQ ? 'Theory / Written question' : 'Objective (MCQ) question'}
                  >
                    {idx + 1}
                    {isTheoryQ && isMixedPaperSession && (
                      <span className="absolute -bottom-1 -right-1 px-0.5 text-[8px] font-sans font-bold bg-amber-500 text-white rounded leading-none">
                        T
                      </span>
                    )}
                    {isFlagged && (
                      <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-[#F28C28] rounded-full border border-white dark:border-slate-900" />
                    )}
                  </button>
                );
              })}
            </div>
            )}

            {/* Legend */}
            <div className="pt-3 border-t border-[#E2E8F0] dark:border-slate-800 grid grid-cols-2 gap-1.5 text-[11px] text-[#64748B] dark:text-slate-400">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#159A9C] shrink-0" />
                <span>Answered</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#F28C28]/20 border border-[#F28C28] shrink-0" />
                <span>Flagged</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#159A9C] border-2 border-[#F28C28] shrink-0" />
                <span>Both</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded bg-[#F8FAFC] border border-[#E2E8F0] dark:bg-slate-800 dark:border-slate-700 shrink-0" />
                <span>Unanswered</span>
              </div>
            </div>
          </div>

          {/* Total Exam Overview Summary */}
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-[12px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                {isTheoryOnlySession ? 'Written Script Progress' : 'Examination Progress'}
              </h4>
              <span className="text-[12px] font-mono font-semibold text-[#102A43] dark:text-slate-300">
                {allQuestions.length} Total
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="px-1.5 py-2.5 bg-[#F8FAFC] dark:bg-slate-800/60 rounded-lg border border-[#E2E8F0] dark:border-slate-800 min-w-0">
                <div className="text-base font-bold text-[#159A9C] font-mono">{totalAnswered}</div>
                <div className="text-[10px] sm:text-[11px] text-[#64748B] dark:text-slate-400 truncate">Answered</div>
              </div>
              <div className="px-1.5 py-2.5 bg-[#F8FAFC] dark:bg-slate-800/60 rounded-lg border border-[#E2E8F0] dark:border-slate-800 min-w-0">
                <div className="text-base font-bold text-[#D97706] font-mono">{totalFlagged}</div>
                <div className="text-[10px] sm:text-[11px] text-[#64748B] dark:text-slate-400 truncate">Flagged</div>
              </div>
              <div className="px-1.5 py-2.5 bg-[#F8FAFC] dark:bg-slate-800/60 rounded-lg border border-[#E2E8F0] dark:border-slate-800 min-w-0">
                <div className="text-base font-bold text-[#172B4D] dark:text-slate-300 font-mono">{allQuestions.length - totalAnswered}</div>
                <div className="text-[10px] sm:text-[11px] text-[#64748B] dark:text-slate-400 truncate">Remaining</div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSubmitConfirm(true)}
              className="w-full mt-2 py-2.5 bg-[#16A34A] hover:bg-[#15803D] text-white rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-2"
            >
              <Send size={14} />
              <span>Submit Examination</span>
            </button>
          </div>
        </div>
      </main>

      {/* Submitting Overlay */}
      {isSubmitting && (
        <div className="fixed inset-0 z-50 bg-[#102A43]/60 backdrop-blur-[2px] flex items-center justify-center p-4" role="status" aria-live="polite">
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 rounded-xl px-6 py-5 shadow-xl text-center space-y-2 max-w-sm w-full">
            <div className="w-8 h-8 border-2 border-[#159A9C] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm font-semibold text-[#102A43] dark:text-white">
              Submitting Examination...
            </p>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              Saving your responses and updating your record.
            </p>
          </div>
        </div>
      )}

      {/* Floating Jamb Calculator */}
      {isCalculatorOpen && (
        <JambCalculator onClose={() => setIsCalculatorOpen(false)} />
      )}

      {/* Hotkeys Modal */}
      {showHotkeysHelp && (
        <div
          className="fixed inset-0 z-50 bg-[#102A43]/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-semibold text-[#102A43] dark:text-white flex items-center gap-2">
              <HelpCircle className="text-[#159A9C]" size={20} />
              <span>Keyboard Shortcuts</span>
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-300 leading-relaxed">
              Use the following keyboard shortcuts for rapid navigation during your examination:
            </p>

            <div className="space-y-2 text-xs">
              {[
                { key: 'A, B, C, D', desc: 'Select option A, B, C, or D' },
                { key: 'N', desc: 'Navigate to Next question' },
                { key: 'P', desc: 'Navigate to Previous question' },
                { key: 'R', desc: 'Flag / Unflag question for review' },
                { key: 'C', desc: 'Toggle on-screen calculator' },
                { key: 'S', desc: 'Open exam submission confirmation' },
              ].map(item => (
                <div key={item.key} className="flex items-center justify-between p-2.5 rounded-lg bg-[#F8FAFC] dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700">
                  <kbd className="font-mono font-semibold text-[#102A43] dark:text-teal-300 text-xs bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 px-2 py-0.5 rounded">
                    {item.key}
                  </kbd>
                  <span className="text-[#172B4D] dark:text-slate-300">{item.desc}</span>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowHotkeysHelp(false)}
              className="w-full py-2.5 bg-[#102A43] hover:bg-[#1D3B58] dark:bg-[#159A9C] text-white rounded-lg text-xs font-semibold transition-colors"
            >
              Return to Examination
            </button>
          </div>
        </div>
      )}

      {/* Submit Confirmation Dialog */}
      {showSubmitConfirm && (
        <div
          className="fixed inset-0 z-50 bg-[#102A43]/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 rounded-xl max-w-lg w-full p-6 space-y-5 shadow-xl">
            <div className="flex items-center gap-3 text-[#D97706]">
              <AlertTriangle size={22} />
              <h3 className="text-lg font-semibold text-[#102A43] dark:text-white">Confirm Examination Submission</h3>
            </div>

            <p className="text-sm text-[#64748B] dark:text-slate-300">
              Are you sure you want to finish and submit your examination now? You cannot change your answers once submitted.
            </p>

            {/* Stats Breakdown */}
            <div className="p-4 rounded-lg bg-[#F8FAFC] dark:bg-slate-950 border border-[#E2E8F0] dark:border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#64748B] dark:text-slate-400">Questions Answered:</span>
                <span className="font-semibold text-[#159A9C] font-mono">{totalAnswered} / {allQuestions.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B] dark:text-slate-400">Unanswered Questions:</span>
                <span className="font-semibold text-[#DC2626] font-mono">{allQuestions.length - totalAnswered}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B] dark:text-slate-400">Flagged for Review:</span>
                <span className="font-semibold text-[#D97706] font-mono">{totalFlagged}</span>
              </div>
              <div className="flex justify-between pt-1 border-t border-[#E2E8F0] dark:border-slate-800">
                <span className="text-[#64748B] dark:text-slate-400">{isUntimed ? 'Time Spent (Untimed):' : 'Remaining Exam Time:'}</span>
                <span className="font-semibold text-[#102A43] dark:text-teal-300 font-mono">{formatTime(isUntimed ? elapsedSeconds : timeLeft)}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowSubmitConfirm(false)}
                className="px-4 py-2.5 rounded-lg text-xs font-semibold border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#172B4D] dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300 transition-colors"
              >
                Return to Examination
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowSubmitConfirm(false);
                  handleAutoSubmit('manual');
                }}
                className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-[#16A34A] hover:bg-[#15803D] text-white transition-colors flex items-center gap-1.5"
              >
                <CheckCircle2 size={15} />
                <span>Yes, Submit Examination</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
