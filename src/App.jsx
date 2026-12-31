import React, { useState, useEffect, Suspense, lazy } from 'react';
import Header from './components/Header';
import HomeDashboard from './views/HomeDashboard';
import StudentDashboard from './views/StudentDashboard';
import AdminAuthModal from './components/AdminAuthModal';
import ExamInterface from './components/ExamInterface';
import ResultAnalytics from './components/ResultAnalytics';
import PracticeMode from './components/PracticeMode';
import PastHistory from './components/PastHistory';
import ExamSetupModal from './components/ExamSetupModal';
import InstructionsModal from './components/InstructionsModal';
import ExamSubmissionSuccess from './components/ExamSubmissionSuccess';
import ErrorBoundary from './components/ErrorBoundary';
import LoadingSpinner from './components/ui/LoadingSpinner';

// Code-split Admin Console modules so candidates download a lean initial bundle
const AdminPortal = lazy(() => import('./views/AdminPortal'));
const AdminLayout = lazy(() => import('./components/AdminLayout'));
const CandidateManager = lazy(() => import('./components/CandidateManager'));
const CandidateResultsTable = lazy(() => import('./components/CandidateResultsTable'));
const QuestionBankManager = lazy(() => import('./components/QuestionBankManager'));
const ExamScheduler = lazy(() => import('./components/ExamScheduler'));
const SubjectManager = lazy(() => import('./components/SubjectManager'));
const ExamCentreManager = lazy(() => import('./components/ExamCentreManager'));
const VerificationPortal = lazy(() => import('./components/VerificationPortal'));
const AuditIntegrityPanel = lazy(() => import('./components/AuditIntegrityPanel'));
const PlatformAdminConsole = lazy(() => import('./components/PlatformAdminConsole'));
import { 
  recordExamSubmission, recordCandidateSubmission, syncCandidateToCloud, flushPendingCandidateSyncs,
  updateCandidate, addCandidate, findCandidateByCredentials, generateCandidatePasscode,
  getScheduledExams, syncFromSupabase, resolveLiveScheduledExamQuestions,
  initElectronStorage,
  getActiveStudentSession, setActiveStudentSession, clearActiveStudentSession
} from './utils/storage';
import { supabase } from './supabaseClient';
import { createExamHistoryRecord, fetchExamHistory, verifyAdminSession, signOutAdminFromSupabase, startPracticeAttemptViaRpc, submitCandidateAttemptViaRpc } from './services/supabaseService';
import { getStoredTheme, applyTheme } from './utils/theme';
import { computeExamScoring } from './utils/scoring';
import { ADMIN_SESSION_STORAGE_KEY } from './data/defaultSettings';
import { logAdminAction } from './utils/auditLog';
import { savePracticeSessionResult } from './utils/learningIntelligence';
import { enqueueOfflineSubmission, flushOfflineOutbox, isLikelyNetworkError } from './utils/offlineOutbox';
import { Lock, ShieldCheck } from 'lucide-react';

// Views that strictly require Master Administrator authentication
const ADMIN_PROTECTED_VIEWS = [
  'candidates',
  'candidate-manager',
  'candidate-results',
  'question-bank',
  'scheduled-exams',
  'scheduler',
  'subjects',
  'exam-centres',
  'verification',
  'audit-integrity',
  'platform-admin',
  'admin-dashboard',
  'admin-portal'
];

export default function App() {
  // Theme preference (dark / light) persisted across sessions
  const [theme, setTheme] = useState(() => getStoredTheme());

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Active student candidate session
  const [activeStudent, setActiveStudent] = useState(() => getActiveStudentSession());

  useEffect(() => {
    if (!activeStudent?.id) return;
    const handleOnline = () => {
      flushOfflineOutbox({ candidateId: activeStudent.id }).catch(() => {});
    };
    window.addEventListener('online', handleOnline);
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      handleOnline();
    }
    return () => window.removeEventListener('online', handleOnline);
  }, [activeStudent?.id]);

  const validateRestoredExamConfig = (rawConfig, student) => {
    if (!rawConfig || typeof rawConfig !== 'object') return { valid: false, config: null };
    const isScheduled = Boolean(rawConfig.isScheduled || rawConfig.scheduledExamId);
    if (isScheduled) return { valid: true, config: rawConfig };

    const requiresManifest = Boolean(
      rawConfig.isCandidateSession ||
      rawConfig.candidateId ||
      student?.userId
    );
    if (requiresManifest) {
      const hasValidPracId = typeof rawConfig.attemptId === 'string' && rawConfig.attemptId.startsWith('prac-');
      const candidateMismatch = Boolean(student?.id && rawConfig.candidateId && rawConfig.candidateId !== student.id);
      if (!hasValidPracId || candidateMismatch) {
        return { valid: false, config: null };
      }
    }
    return { valid: true, config: rawConfig };
  };

  const [staleSessionNotice, setStaleSessionNotice] = useState('');

  // Primary view defaults strictly to candidate CBT login portal or student dashboard (or validated active exam on refresh)
  const [currentView, setCurrentView] = useState(() => {
    const student = getActiveStudentSession();
    try {
      const savedExam = sessionStorage.getItem('prepcbt_active_exam_config');
      if (savedExam) {
        const parsed = JSON.parse(savedExam);
        const check = validateRestoredExamConfig(parsed, student);
        if (check.valid) return 'exam';
        sessionStorage.removeItem('prepcbt_active_exam_config');
      }
    } catch {}
    return student ? 'student-dashboard' : 'login';
  });
  
  // Administrator authentication state
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(() => {
    try {
      return sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [isAdminAuthModalOpen, setIsAdminAuthModalOpen] = useState(false);
  const [pendingAdminView, setPendingAdminView] = useState(null);

  const [isSetupOpen, setIsSetupOpen] = useState(false);
  const [isInstructionsOpen, setIsInstructionsOpen] = useState(false);

  // Active exam configuration (restored from sessionStorage only if validated)
  const [activeExamConfig, setActiveExamConfig] = useState(() => {
    const student = getActiveStudentSession();
    try {
      const saved = sessionStorage.getItem('prepcbt_active_exam_config');
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      const check = validateRestoredExamConfig(parsed, student);
      if (check.valid) return check.config;
      sessionStorage.removeItem('prepcbt_active_exam_config');
      return null;
    } catch {
      return null;
    }
  });

  // Completed exam result data
  const [examResult, setExamResult] = useState(null);

  // History saved in localStorage
  const [historyList, setHistoryList] = useState(() => {
    try {
      const saved = localStorage.getItem('prepcbt_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Background sync with Supabase and Electron Offline DB on app mount
  useEffect(() => {
    initElectronStorage();
    syncFromSupabase();
    verifyAdminSession().then((isValid) => {
      if (!isValid) {
        setIsAdminAuthenticated(false);
        try {
          sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
        } catch {}
      }
    }).catch(() => {});
    fetchExamHistory().then(remoteHistory => {
      if (remoteHistory && remoteHistory.length > 0) {
        setHistoryList(remoteHistory);
      }
    }).catch(err => console.warn('Supabase initial history sync error:', err));

    const handleOnline = () => {
      flushPendingCandidateSyncs().catch(() => {});
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  // Global Keyboard Shortcut Listener for Staff Admin Portal: Ctrl + Shift + A
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'A' || e.key === 'a')) {
        e.preventDefault();
        setIsAdminAuthModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Protected View Navigator
  const handleNavigate = (targetView) => {
    // Normalise alias views
    let viewKey = targetView;
    if (viewKey === 'candidate-manager') viewKey = 'candidates';
    if (viewKey === 'scheduler') viewKey = 'scheduled-exams';

    // If attempting to access an admin view without authentication, intercept
    if (ADMIN_PROTECTED_VIEWS.includes(viewKey) && !isAdminAuthenticated) {
      setPendingAdminView(viewKey);
      setIsAdminAuthModalOpen(true);
      return;
    }

    if (viewKey === 'login' && activeStudent) {
      setCurrentView('student-dashboard');
      return;
    }

    setCurrentView(viewKey);
  };

  const handleStudentLogin = (candidate) => {
    try {
      const rawSaved = sessionStorage.getItem('prepcbt_active_exam_config');
      if (rawSaved) {
        const parsed = JSON.parse(rawSaved);
        const check = validateRestoredExamConfig(parsed, candidate);
        if (!check.valid) {
          sessionStorage.removeItem('prepcbt_active_exam_config');
          setActiveExamConfig(null);
        }
      }
    } catch {
      try { sessionStorage.removeItem('prepcbt_active_exam_config'); } catch {}
      setActiveExamConfig(null);
    }
    setActiveStudent(candidate);
    setActiveStudentSession(candidate);
    setCurrentView('student-dashboard');
  };

  const handleStudentLogout = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.warn('Supabase student signOut notice:', error);
      }
    } catch (err) {
      console.warn('Supabase student signOut error:', err);
    } finally {
      setActiveStudent(null);
      setActiveExamConfig(null);
      try {
        sessionStorage.removeItem('prepcbt_active_exam_config');
      } catch {}
      clearActiveStudentSession();
      setCurrentView('login');
    }
  };

  const handleAdminAuthSuccess = () => {
    setIsAdminAuthenticated(true);
    const target = pendingAdminView || 'candidates';
    setCurrentView(target);
    setPendingAdminView(null);
  };

  const handleLockAdminSession = async () => {
    logAdminAction({ action: 'admin_logout', target: 'Admin Console', details: 'Administrator locked session' });
    try {
      await signOutAdminFromSupabase();
    } finally {
      setIsAdminAuthenticated(false);
      try {
        sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
      } catch (e) {
        console.warn('Failed to clear admin session', e);
      }
      // Return immediately to candidate portal
      setCurrentView('login');
    }
  };

  const saveToHistory = (newAttempt) => {
    try {
      const updated = [newAttempt, ...historyList].slice(0, 30);
      setHistoryList(updated);
      localStorage.setItem('prepcbt_history', JSON.stringify(updated));
    } catch (e) {
      console.warn('Failed to save history to localStorage', e);
    }
  };

  const handleClearHistory = () => {
    setHistoryList([]);
    localStorage.removeItem('prepcbt_history');
  };

  const handleStartExam = (config) => {
    const isScheduled = Boolean(config?.isScheduled || config?.scheduledExamId);
    const isAuthPractice = !isScheduled && Boolean(config?.isCandidateSession || config?.candidateId || activeStudent?.id);
    if (isAuthPractice && !(typeof config?.attemptId === 'string' && config.attemptId.startsWith('prac-'))) {
      setStaleSessionNotice('Practice examination could not be started without a valid server manifest. Please start a new practice session.');
      return;
    }
    setStaleSessionNotice('');
    const enrichedConfig = {
      ...config,
      attemptId: config.attemptId || `attempt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    };
    setActiveExamConfig(enrichedConfig);
    try {
      sessionStorage.setItem('prepcbt_active_exam_config', JSON.stringify(enrichedConfig));
    } catch {}
    setIsSetupOpen(false);
    setCurrentView('exam');
  };

  const handleFinishExam = async (completedData) => {
    const { examConfig, answers, examQuestionsBySubject, timeSpentSeconds } = completedData;

    const isScheduledExam = Boolean(examConfig?.isScheduled || examConfig?.scheduledExamId);
    const isServerPractice = !isScheduledExam && typeof examConfig?.attemptId === 'string' && examConfig.attemptId.startsWith('prac-');
    const isSelfReg = !isScheduledExam && (
      examConfig?.isSelfRegistered || 
      examConfig?.showImmediateResult || 
      examConfig?.category === 'Online Self-Service' ||
      examConfig?.category === 'Targeted Topic Practice'
    );

    let effectiveCandidateId = examConfig.candidateId || activeStudent?.id || null;
    let effectivePasscode = examConfig.candidatePasscode || null;
    const expectedMaxScore = isScheduledExam
      ? Number(examConfig?.markingConfig?.totalMarks || examConfig?.markingConfig?.maxScore || 400)
      : (Math.max(1, (examConfig?.subjects || []).length) * 100);

    const { data: sessionData } = await supabase.auth.getSession();
    const hasAuthSession = Boolean(sessionData?.session?.user);

    if (isServerPractice && (!hasAuthSession || !effectiveCandidateId)) {
      throw new Error('Your session has expired. Please sign in again and retry submission.');
    }

    // Authoritative server-backed submission path (practice manifests + authenticated scheduled exams)
    if (hasAuthSession && (isServerPractice || effectiveCandidateId)) {
      if (!isScheduledExam && !(typeof examConfig?.attemptId === 'string' && examConfig.attemptId.startsWith('prac-'))) {
        throw new Error('This practice session has no valid server manifest. Please start a new practice session.');
      }
      const questionIdsBySubject = {};
      Object.entries(examQuestionsBySubject || {}).forEach(([subId, qList]) => {
        if (Array.isArray(qList) && qList.length > 0) {
          questionIdsBySubject[subId] = qList.map((q) => q?.id).filter(Boolean);
        }
      });

      const attemptId = examConfig.attemptId || `attempt-${Date.now()}`;
      const rpcRes = await submitCandidateAttemptViaRpc({
        candidateId: effectiveCandidateId,
        attemptId,
        scheduledExamId: examConfig.scheduledExamId || null,
        examType: examConfig.examType || 'JAMB UTME',
        maxScore: expectedMaxScore,
        timeSpentSeconds,
        responses: answers || {},
        questionIdsBySubject,
        metadata: examConfig?.isLiePractice
          ? { isLiePractice: true, lieTopic: examConfig.lieTopic || 'General' }
          : {}
      });

      if (!rpcRes?.success || !rpcRes.data) {
        if (isLikelyNetworkError(rpcRes?.error)) {
          enqueueOfflineSubmission({
            attemptId,
            candidateId: effectiveCandidateId,
            scheduledExamId: examConfig.scheduledExamId || null,
            examType: examConfig.examType || 'JAMB UTME',
            maxScore: expectedMaxScore,
            timeSpentSeconds,
            responses: answers || {},
            questionIdsBySubject,
            metadata: examConfig?.isLiePractice
              ? { isLiePractice: true, lieTopic: examConfig.lieTopic || 'General' }
              : {},
            scheduledExamTitle: examConfig.scheduledExamTitle || null
          });
          setExamConfig(null);
          try {
            localStorage.removeItem('prepcbt_active_exam_config');
          } catch {}
          setCurrentView('student-dashboard');
          return;
        }
        const rawErrMsg = String(rpcRes?.error?.message || '');
        const errCode = rpcRes?.error?.code ? String(rpcRes.error.code) : null;
        console.warn('Server submission RPC failed:', {
          code: errCode,
          attemptId,
          isScheduledExam
        });
        const SAFE_USER_MESSAGES = [
          'Authentication required to submit an examination attempt.',
          'Scheduled examination not found or inactive.',
          'Examination submission window has closed.',
          'A submission already exists for this scheduled examination.',
          'This practice attempt has already been submitted.',
          'Practice attempt manifest has expired. Please start a new practice session.',
          'Practice attempt manifest not found. Please start a new practice session.'
        ];
        const safeMessage = SAFE_USER_MESSAGES.find((msg) => rawErrMsg.includes(msg));
        throw new Error(
          safeMessage ||
          'Submission could not be completed on the server. Your answers are safely saved—please click Submit again.'
        );
      }

      const authoritativeServerResult = rpcRes.data;
      const resultsReleased = Boolean(authoritativeServerResult.resultsReleased);
      const serverTotalScore = resultsReleased && authoritativeServerResult.totalScore !== null && authoritativeServerResult.totalScore !== undefined
        ? Number(authoritativeServerResult.totalScore)
        : null;
      const serverMaxScore = resultsReleased && authoritativeServerResult.maxScore
        ? Number(authoritativeServerResult.maxScore)
        : expectedMaxScore;
      const serverPercentage = resultsReleased && authoritativeServerResult.percentage !== null && authoritativeServerResult.percentage !== undefined
        ? Number(authoritativeServerResult.percentage)
        : null;
      const serverSubjectScores = resultsReleased && authoritativeServerResult.subjectScores
        ? authoritativeServerResult.subjectScores
        : {};

      let hydratedQuestionsBySubject = examQuestionsBySubject;
      if (resultsReleased) {
        const correctMap = rpcRes.data.correctOptions && typeof rpcRes.data.correctOptions === 'object'
          ? rpcRes.data.correctOptions
          : {};
        const explanationMap = rpcRes.data.explanations && typeof rpcRes.data.explanations === 'object'
          ? rpcRes.data.explanations
          : {};
        hydratedQuestionsBySubject = Object.fromEntries(
          Object.entries(examQuestionsBySubject || {}).map(([subId, qList]) => [
            subId,
            Array.isArray(qList)
              ? qList.map((q) => {
                  if (!q) return q;
                  const nextCorrect = correctMap[q.id] ?? q.correctOption;
                  const nextExpl = explanationMap[q.id] ?? q.explanation;
                  return {
                    ...q,
                    ...(nextCorrect !== undefined ? { correctOption: nextCorrect } : {}),
                    ...(nextExpl !== undefined ? { explanation: nextExpl } : {})
                  };
                })
              : qList
          ])
        );
      }

      // Record LIE focused practice metadata using server-hydrated answers
      if (examConfig?.isLiePractice) {
        const subjectId = examConfig.subjects?.[0];
        const qList = subjectId ? (hydratedQuestionsBySubject?.[subjectId] || []) : [];
        if (effectiveCandidateId && subjectId) {
          savePracticeSessionResult({
            studentId: effectiveCandidateId,
            subjectId,
            topic: examConfig.lieTopic || 'General',
            answers,
            questions: qList,
            timeSpentSeconds
          });
        }
      }

      const submittedAt = new Date().toISOString();
      const updatedCand = recordCandidateSubmission(effectiveCandidateId, {
        attemptId,
        totalScore: serverTotalScore,
        maxScore: serverMaxScore,
        percentage: serverPercentage,
        timeSpentSeconds,
        submittedAt,
        submissionType: completedData.submissionType || 'manual',
        auditSummary: completedData.auditSummary || null,
        subjectScores: serverSubjectScores,
        answers,
        examQuestionsBySubject: hydratedQuestionsBySubject,
        examConfig,
        gradingSource: 'server_verified',
        resultsReleased,
        isSelfRegistered: isSelfReg,
        isScheduled: isScheduledExam,
        scheduledExamId: examConfig.scheduledExamId || null,
        scheduledExamTitle: examConfig.scheduledExamTitle || null
      });

      if (updatedCand) {
        const patchedResult = updatedCand.examResult
          ? {
              ...updatedCand.examResult,
              resultsReleased,
              gradingSource: 'server_verified',
              ...(resultsReleased && serverTotalScore !== null
                ? {
                    totalScore: serverTotalScore,
                    maxScore: serverMaxScore,
                    percentage: serverPercentage,
                    subjectScores: serverSubjectScores
                  }
                : {})
            }
          : null;
        const patchedHistory = Array.isArray(updatedCand.examHistory)
          ? updatedCand.examHistory.map((att) =>
              att && att.id === attemptId && patchedResult ? { ...att, ...patchedResult } : att
            )
          : (patchedResult ? [patchedResult] : []);
        const updatedLocal = {
          ...updatedCand,
          resultsReleased,
          ...(patchedResult ? { examResult: patchedResult } : {}),
          examHistory: patchedHistory
        };
        effectivePasscode = effectivePasscode || updatedLocal.password;
        setActiveStudent(updatedLocal);
        setActiveStudentSession(updatedLocal);
      } else if (activeStudent && activeStudent.id === effectiveCandidateId) {
        const cachedAttempt = {
          id: attemptId,
          attemptId,
          examType: examConfig.examType || 'JAMB UTME',
          totalScore: serverTotalScore,
          maxScore: serverMaxScore,
          percentage: serverPercentage,
          timeSpentSeconds,
          submittedAt,
          submissionType: completedData.submissionType || 'manual',
          subjectScores: serverSubjectScores,
          answers,
          examQuestionsBySubject: hydratedQuestionsBySubject,
          examConfig,
          gradingSource: 'server_verified',
          resultsReleased,
          isScheduled: isScheduledExam,
          scheduledExamId: examConfig.scheduledExamId || null,
          scheduledExamTitle: examConfig.scheduledExamTitle || null
        };
        const prevHist = Array.isArray(activeStudent.examHistory) ? activeStudent.examHistory : [];
        const nextStudent = {
          ...activeStudent,
          status: 'Completed',
          resultsReleased,
          examResult: cachedAttempt,
          examHistory: [cachedAttempt, ...prevHist.filter((h) => h && h.id !== attemptId)]
        };
        setActiveStudent(nextStudent);
        setActiveStudentSession(nextStudent);
      }

      if (isScheduledExam && examConfig.scheduledExamId) {
        recordExamSubmission(examConfig.scheduledExamId, {
          candidateName: examConfig.candidateName,
          candidateId: examConfig.candidateReg,
          candidateRecordId: effectiveCandidateId,
          subjects: examConfig.subjects || [],
          submittedAt,
          totalScore: serverTotalScore,
          maxScore: serverMaxScore,
          percentage: serverPercentage,
          timeSpentSeconds,
          subjectScores: serverSubjectScores
        });
      }

      saveToHistory({
        id: attemptId,
        timestamp: submittedAt,
        examConfig,
        score: serverTotalScore ?? 0,
        maxScore: serverMaxScore,
        percentage: serverPercentage ?? 0,
        timeSpentSeconds,
        submissionType: completedData.submissionType || 'manual'
      });

      // Refresh authoritative exam_history in background
      fetchExamHistory(effectiveCandidateId).catch(() => null);

      setExamResult({
        ...completedData,
        serverResult: authoritativeServerResult,
        examQuestionsBySubject: hydratedQuestionsBySubject,
        examConfig: {
          ...examConfig,
          candidateId: effectiveCandidateId,
          candidatePasscode: effectivePasscode
        }
      });

      try {
        sessionStorage.removeItem('prepcbt_active_exam_config');
      } catch {}

      if (isSelfReg && resultsReleased) {
        setCurrentView('result');
      } else {
        setCurrentView('submission-confirmed');
      }
      return;
    }

    // Legacy / walk-in PIN scheduled mock path (no Supabase Auth session)
    if (examConfig?.isLiePractice) {
      const subjectId = examConfig.subjects?.[0];
      const qList = subjectId ? (examQuestionsBySubject?.[subjectId] || []) : [];
      if (examConfig.candidateId && subjectId) {
        savePracticeSessionResult({
          studentId: examConfig.candidateId,
          subjectId,
          topic: examConfig.lieTopic || 'General',
          answers,
          questions: qList,
          timeSpentSeconds
        });
      }
    }

    const scored = computeExamScoring({
      examType: examConfig.examType || 'JAMB UTME',
      subjects: examConfig.subjects || [],
      answers,
      examQuestionsBySubject,
      markingConfig: examConfig.markingConfig || null
    });
    const {
      totalScore: finalScore,
      maxScore,
      percentage,
      subjectScores
    } = scored;

    const historyRecord = {
      id: examConfig.attemptId || Date.now().toString(),
      timestamp: new Date().toISOString(),
      examConfig,
      score: finalScore,
      maxScore,
      percentage,
      timeSpentSeconds,
      submissionType: completedData.submissionType || 'manual'
    };

    if (isScheduledExam && !effectiveCandidateId) {
      const generatedPass = generateCandidatePasscode();
      const createdWalkIn = addCandidate({
        fullName: examConfig.candidateName || 'Scheduled Mock Candidate',
        username: examConfig.candidateReg,
        password: generatedPass,
        email: examConfig.candidateEmail || '',
        examType: examConfig.examType || 'JAMB UTME',
        category: 'Institution Scheduled Mock',
        registeredSubjects: examConfig.subjects || [],
        durationMinutes: examConfig.durationMinutes || 120,
        scheduledExamId: examConfig.scheduledExamId || null,
        resultsReleased: false,
        status: 'Completed'
      });
      effectiveCandidateId = createdWalkIn.id;
      effectivePasscode = createdWalkIn.password;
      setActiveExamConfig(prev => prev ? { ...prev, candidateId: effectiveCandidateId, candidatePasscode: effectivePasscode } : prev);
    }

    let syncedCandidate = null;
    if ((examConfig.isCandidateSession && examConfig.candidateId) || effectiveCandidateId) {
      const targetId = examConfig.candidateId || effectiveCandidateId;
      const updatedCand = recordCandidateSubmission(targetId, {
        attemptId: examConfig.attemptId,
        totalScore: finalScore,
        maxScore,
        percentage,
        timeSpentSeconds,
        submittedAt: new Date().toISOString(),
        submissionType: completedData.submissionType || 'manual',
        auditSummary: completedData.auditSummary || null,
        subjectScores,
        answers,
        examQuestionsBySubject,
        examConfig,
        isSelfRegistered: isSelfReg,
        isScheduled: isScheduledExam,
        scheduledExamId: examConfig.scheduledExamId || null,
        scheduledExamTitle: examConfig.scheduledExamTitle || null
      });

      if (updatedCand) {
        syncedCandidate = updatedCand;
        effectivePasscode = effectivePasscode || updatedCand.password;
        setActiveStudent(updatedCand);
        setActiveStudentSession(updatedCand);
      }
    }

    if (isScheduledExam && examConfig.scheduledExamId) {
      recordExamSubmission(examConfig.scheduledExamId, {
        candidateName: examConfig.candidateName,
        candidateId: examConfig.candidateReg,
        candidateRecordId: effectiveCandidateId,
        subjects: examConfig.subjects || [],
        submittedAt: new Date().toISOString(),
        totalScore: finalScore,
        maxScore,
        percentage,
        timeSpentSeconds,
        subjectScores
      });
    }

    saveToHistory(historyRecord);

    const { questionsBySubject: _cfgQbs, ...compactConfig } = examConfig || {};
    const compactHistoryRecord = { ...historyRecord, examConfig: compactConfig };

    try {
      await Promise.race([
        Promise.allSettled([
          syncedCandidate ? syncCandidateToCloud(syncedCandidate) : Promise.resolve(true),
          createExamHistoryRecord(compactHistoryRecord)
        ]),
        new Promise(resolve => setTimeout(resolve, 10000))
      ]);
    } catch (e) {
      console.warn('Cloud submission sync notice:', e);
    }

    setExamResult({
      ...completedData,
      serverResult: null,
      examQuestionsBySubject,
      examConfig: {
        ...examConfig,
        candidateId: effectiveCandidateId,
        candidatePasscode: effectivePasscode
      }
    });

    try {
      sessionStorage.removeItem('prepcbt_active_exam_config');
    } catch {}

    if (isSelfReg) {
      setCurrentView('result');
    } else {
      setCurrentView('submission-confirmed');
    }
  };

  const handleReviewPastAttempt = () => {
    setIsSetupOpen(true);
  };

  const handleDirectLaunchScheduledExam = (exam) => {
    handleStartExam({
      examType: exam.examType?.toUpperCase(),
      candidateName: 'Candidate ' + Math.floor(100 + Math.random() * 900),
      candidateReg: `2026/UTME/${Math.floor(100000 + Math.random() * 900000)}`,
      subjects: exam.subjectIds,
      durationMinutes: exam.durationMinutes,
      endsAt: exam.endsAt || null,
      isScheduled: true,
      scheduledExamId: exam.id,
      scheduledExamTitle: exam.title,
      questionsBySubject: resolveLiveScheduledExamQuestions(exam)
    });
  };

  // Launch personalized candidate CBT session
  const handleLaunchCandidateSession = (candidate, assignedExam = null, customConfig = null) => {
    updateCandidate(candidate.id, { status: 'In Progress', lastActiveAt: new Date().toISOString() });
    setActiveStudent(candidate);
    setActiveStudentSession(candidate);

    const isScheduledExam = customConfig
      ? Boolean(customConfig.isScheduled || customConfig.scheduledExamId)
      : Boolean(assignedExam || candidate.scheduledExamId);
    const isSelfReg = !isScheduledExam && (
      candidate.isSelfRegistered || 
      candidate.category === 'Online Self-Service' || 
      candidate.category === 'Targeted Topic Practice' ||
      !assignedExam
    );

    handleStartExam({
      attemptId: customConfig?.attemptId || null,
      examType: customConfig?.examType || candidate.examType || 'JAMB UTME',
      candidateName: candidate.fullName,
      candidateReg: candidate.username,
      candidateId: candidate.id,
      candidatePasscode: candidate.password,
      candidateEmail: candidate.email || '',
      category: customConfig?.category || candidate.category || (isScheduledExam ? 'Institution Scheduled Mock' : 'Online Self-Service'),
      isCandidateSession: true,
      isSelfRegistered: isSelfReg,
      showImmediateResult: isSelfReg,
      isLiePractice: Boolean(customConfig?.isLiePractice),
      lieTopic: customConfig?.lieTopic || null,
      markingConfig: customConfig?.markingConfig || assignedExam?.markingConfig || null,
      subjects: customConfig?.subjects || assignedExam?.subjectIds || candidate.registeredSubjects || ['english', 'mathematics', 'physics', 'chemistry'],
      extraTimeMinutes: customConfig?.isUntimed ? 0 : Number(candidate.extraTimeMinutes || 0),
      durationMinutes: customConfig?.durationMinutes !== undefined
        ? customConfig.durationMinutes + (customConfig?.isUntimed ? 0 : Number(candidate.extraTimeMinutes || 0))
        : (assignedExam 
          ? assignedExam.durationMinutes + Number(candidate.extraTimeMinutes || 0)
          : ((candidate.durationMinutes || (candidate.examType === 'WASSCE' ? 150 : 120)) + Number(candidate.extraTimeMinutes || 0))),
      isUntimed: Boolean(customConfig?.isUntimed),
      endsAt: customConfig?.endsAt || assignedExam?.endsAt || null,
      isScheduled: isScheduledExam,
      scheduledExamId: isScheduledExam ? (assignedExam ? assignedExam.id : (customConfig?.scheduledExamId || candidate.scheduledExamId || null)) : null,
      scheduledExamTitle: isScheduledExam ? (assignedExam?.title || customConfig?.scheduledExamTitle || null) : null,
      questionsBySubject: customConfig?.questionsBySubject || (assignedExam ? resolveLiveScheduledExamQuestions(assignedExam) : candidate.questionsBySubject) || null
    });
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#172B4D] dark:bg-slate-900 dark:text-slate-100 flex flex-col overflow-x-hidden selection:bg-[#159A9C] selection:text-white">
      {/* Header with high-security Admin Active banner & zero-admin public interface */}
      {currentView !== 'exam' && (
        <Header
          activeTab={currentView}
          setActiveTab={handleNavigate}
          onOpenInstructions={() => setIsInstructionsOpen(true)}
          isAdminAuthenticated={isAdminAuthenticated}
          onLockAdminSession={handleLockAdminSession}
          onOpenAdminAuth={() => setIsAdminAuthModalOpen(true)}
          activeStudent={activeStudent}
          onStudentLogout={handleStudentLogout}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />
      )}

      {/* Main View Router */}
      <main className="flex-1 flex flex-col">
        {staleSessionNotice && currentView !== 'exam' && (
          <div className="max-w-4xl mx-auto w-full px-4 pt-4">
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs flex items-center justify-between gap-3">
              <span>{staleSessionNotice}</span>
              <button
                type="button"
                onClick={() => setStaleSessionNotice('')}
                className="font-bold underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        <ErrorBoundary onNavigateHome={() => setCurrentView('login')}>
          {/* DEDICATED STUDENT DASHBOARD & PROGRESS PORTAL */}
          {currentView === 'student-dashboard' && activeStudent && (
            <StudentDashboard
              student={activeStudent}
              onStartExam={(config) => handleLaunchCandidateSession(activeStudent, null, config)}
              onLogout={handleStudentLogout}
            />
          )}

          {/* PUBLIC FOCUSED CANDIDATE CBT PORTAL (Zero admin traces) */}
          {currentView === 'login' && (
            <HomeDashboard
              onLoginSuccess={handleLaunchCandidateSession}
              onStudentLogin={handleStudentLogin}
            />
          )}

          {/* ================= ADMIN PROTECTED VIEWS ================= */}
          {isAdminAuthenticated && (
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center py-20">
                  <LoadingSpinner label="Loading Administration Module..." />
                </div>
              }
            >
              {(currentView === 'admin-portal' || currentView === 'admin-dashboard') && (
                <AdminPortal
                  onDirectLoginCandidate={(cand) => handleLaunchCandidateSession(cand)}
                  onDirectLaunchExam={handleDirectLaunchScheduledExam}
                  theme={theme}
                  onToggleTheme={handleToggleTheme}
                />
              )}

              {['candidates', 'candidate-results', 'question-bank', 'subjects', 'scheduled-exams', 'exam-centres', 'verification', 'audit-integrity', 'platform-admin'].includes(currentView) && (
                <AdminLayout
                  activeView={currentView}
                  onNavigate={handleNavigate}
                  onLockAdminSession={handleLockAdminSession}
                >
                  {currentView === 'candidates' && (
                    <CandidateManager
                      onDirectLoginCandidate={(cand) => handleLaunchCandidateSession(cand)}
                    />
                  )}

                  {currentView === 'candidate-results' && (
                    <CandidateResultsTable />
                  )}

                  {currentView === 'question-bank' && (
                    <QuestionBankManager />
                  )}

                  {currentView === 'subjects' && (
                    <SubjectManager />
                  )}

                  {currentView === 'scheduled-exams' && (
                    <ExamScheduler
                      onDirectLaunchExam={handleDirectLaunchScheduledExam}
                    />
                  )}

                  {currentView === 'exam-centres' && (
                    <ExamCentreManager />
                  )}

                  {currentView === 'verification' && (
                    <VerificationPortal />
                  )}

                  {currentView === 'audit-integrity' && (
                    <AuditIntegrityPanel />
                  )}

                  {currentView === 'platform-admin' && (
                    <PlatformAdminConsole />
                  )}
                </AdminLayout>
              )}

              {currentView === 'practice' && (
                <PracticeMode
                  onStartMock={() => setIsSetupOpen(true)}
                  onOpenCandidateLogin={() => setCurrentView('login')}
                />
              )}

              {currentView === 'history' && (
                <PastHistory
                  historyList={historyList}
                  onClearHistory={handleClearHistory}
                  onStartMock={() => setIsSetupOpen(true)}
                  onReviewAttempt={handleReviewPastAttempt}
                />
              )}
            </Suspense>
          )}

          {/* Live Examination Interface */}
          {currentView === 'exam' && activeExamConfig && (
            <ExamInterface
              examConfig={activeExamConfig}
              onFinishExam={handleFinishExam}
              onExitExam={() => {
                try {
                  sessionStorage.removeItem('prepcbt_active_exam_config');
                } catch {}
                setActiveExamConfig(null);
                setCurrentView(activeStudent ? 'student-dashboard' : 'login');
              }}
            />
          )}

          {/* Official Withheld Exam Submission Receipt (Anti-Malpractice Protocol) */}
          {currentView === 'submission-confirmed' && activeExamConfig && (
            <ExamSubmissionSuccess
              examConfig={activeExamConfig}
              candidateEmail={activeExamConfig.candidateEmail}
              submissionType={examResult?.submissionType}
              onExitToLogin={() => setCurrentView(activeStudent ? 'student-dashboard' : 'login')}
            />
          )}

          {/* Exam Results & Analytics */}
          {currentView === 'result' && examResult && (
            <ResultAnalytics
              resultData={examResult}
              activeStudent={activeStudent}
              onPracticeTopic={async ({ subjectId, topic }) => {
                if (!activeStudent) return;
                const { data: sessData } = await supabase.auth.getSession();
                if (!sessData?.session?.user) {
                  setStaleSessionNotice('Your session has expired. Please sign in again to start focused practice.');
                  setCurrentView('login');
                  return;
                }
                const rpcRes = await startPracticeAttemptViaRpc({
                  candidateId: activeStudent.id,
                  examType: 'LIE Focused Practice',
                  subjects: [subjectId],
                  questionFormat: 'objective',
                  institutionId: activeStudent.candidateType === 'institutional' ? (activeStudent.institutionId || null) : null,
                  isLiePractice: true,
                  lieTopic: topic
                });
                if (!rpcRes?.success || !rpcRes.attemptId || !Array.isArray(rpcRes.questionsBySubject?.[subjectId]) || rpcRes.questionsBySubject[subjectId].length === 0) {
                  setStaleSessionNotice('Focused practice service is temporarily unavailable. Please try again shortly.');
                  setCurrentView('student-dashboard');
                  return;
                }
                handleStartExam({
                  attemptId: rpcRes.attemptId,
                  examType: 'LIE Focused Practice',
                  candidateName: activeStudent.fullName,
                  candidateReg: activeStudent.username,
                  candidateId: activeStudent.id,
                  candidateEmail: activeStudent.email || '',
                  category: 'Focused Learning Practice',
                  isCandidateSession: true,
                  candidateType: activeStudent.candidateType || 'independent',
                  institutionId: activeStudent.candidateType === 'institutional' ? (activeStudent.institutionId || null) : null,
                  isSelfRegistered: activeStudent.candidateType !== 'institutional',
                  showImmediateResult: true,
                  isLiePractice: true,
                  lieTopic: topic,
                  subjects: [subjectId],
                  durationMinutes: 0,
                  isUntimed: true,
                  questionsBySubject: rpcRes.questionsBySubject
                });
              }}
              onGoToDashboard={() => {
                if (activeStudent) {
                  setCurrentView('student-dashboard');
                } else {
                  setCurrentView('login');
                }
              }}
              onRetake={() => {
                if (activeStudent) {
                  setCurrentView('student-dashboard');
                } else if (examResult?.examConfig?.isCandidateSession) {
                  setCurrentView('login');
                } else {
                  setIsSetupOpen(true);
                }
              }}
              onPracticeSubject={() => {
                if (activeStudent) {
                  setCurrentView('student-dashboard');
                } else if (isAdminAuthenticated) {
                  setCurrentView('practice');
                } else {
                  setCurrentView('login');
                }
              }}
            />
          )}
        </ErrorBoundary>
      </main>

      {/* Footer when not taking an exam */}
      {currentView !== 'exam' && (
        <footer className="mt-auto border-t border-[#E2E8F0] dark:border-slate-800 bg-white dark:bg-slate-950/70 py-5 text-center text-xs text-[#64748B] dark:text-slate-400">
          <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p>
              PrepCBT by Ziglag Institute • JAMB UTME &amp; WASSCE Examination Portal
            </p>

            <div className="flex flex-wrap items-center justify-center gap-4">
              <button 
                onClick={() => setCurrentView('login')} 
                className="hover:text-[#102A43] dark:hover:text-teal-300 transition font-medium text-[#159A9C]"
              >
                Candidate Login
              </button>

              <button 
                onClick={() => setIsInstructionsOpen(true)} 
                className="hover:text-[#102A43] dark:hover:text-slate-200 transition"
              >
                Shortcuts Guide
              </button>

              {/* Privilege Admin Lock: Shown ONLY if Admin Session is Active */}
              {isAdminAuthenticated ? (
                <button 
                  onClick={handleLockAdminSession}
                  className="text-[#DC2626] hover:underline font-semibold transition flex items-center gap-1"
                >
                  <Lock size={12} />
                  <span>Lock Admin Session</span>
                </button>
              ) : (
                /* Discrete, unlabelled lock icon entry point for the school administrator */
                <button
                  type="button"
                  onClick={() => setIsAdminAuthModalOpen(true)}
                  className="p-1.5 text-[#94A3B8] hover:text-[#102A43] dark:text-slate-500 dark:hover:text-slate-300 transition rounded-md hover:bg-[#F1F5F9] dark:hover:bg-slate-800/50"
                  title="Staff Portal (Ctrl + Shift + A)"
                  aria-label="Staff Portal"
                >
                  <Lock size={13} className="opacity-70 hover:opacity-100" />
                </button>
              )}
            </div>
          </div>
        </footer>
      )}

      {/* Hidden Master Admin Password Gate Modal */}
      <AdminAuthModal
        isOpen={isAdminAuthModalOpen}
        onClose={() => {
          setIsAdminAuthModalOpen(false);
          setPendingAdminView(null);
        }}
        onSuccess={handleAdminAuthSuccess}
      />

      {/* Setup Exam Modal (Used if admin triggers manual mock) */}
      <ExamSetupModal
        isOpen={isSetupOpen}
        onClose={() => setIsSetupOpen(false)}
        onStartExam={async (cfg) => {
          const { data: sessData } = await supabase.auth.getSession();
          const hasAuth = Boolean(sessData?.session?.user);
          if (hasAuth && activeStudent?.id && !cfg?.scheduledExamId && !cfg?.isScheduled) {
            const rpcRes = await startPracticeAttemptViaRpc({
              candidateId: activeStudent.id,
              examType: cfg.examType || 'JAMB UTME',
              subjects: cfg.subjects || ['english', 'mathematics', 'physics', 'chemistry'],
              questionFormat: 'objective',
              institutionId: activeStudent.candidateType === 'institutional' ? (activeStudent.institutionId || null) : null
            });
            if (!rpcRes?.success || !rpcRes.attemptId) {
              setStaleSessionNotice('Practice examination service is temporarily unavailable. Please try again shortly.');
              setIsSetupOpen(false);
              setCurrentView('student-dashboard');
              return;
            }
            handleStartExam({
              ...cfg,
              attemptId: rpcRes.attemptId,
              candidateId: activeStudent.id,
              candidateName: activeStudent.fullName || cfg.candidateName,
              candidateReg: activeStudent.username || cfg.candidateReg,
              isCandidateSession: true,
              isSelfRegistered: activeStudent.candidateType !== 'institutional',
              showImmediateResult: true,
              questionsBySubject: rpcRes.questionsBySubject
            });
            return;
          }
          handleStartExam(cfg);
        }}
      />

      {/* Guidelines & Shortcuts Modal */}
      <InstructionsModal
        isOpen={isInstructionsOpen}
        onClose={() => setIsInstructionsOpen(false)}
        onStartMock={() => {
          if (isAdminAuthenticated) {
            setIsSetupOpen(true);
          } else {
            setCurrentView('login');
          }
        }}
      />
    </div>
  );
}
