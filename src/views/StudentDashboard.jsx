import React, { useState, useEffect, useMemo } from 'react';
import { 
  GraduationCap, Award, TrendingUp, BarChart3, Clock, Calendar, 
  Play, CheckCircle2, XCircle, BookOpen, ArrowRight, User, Mail, 
  Key, Printer, RotateCcw, FileText, Sparkles, Filter, Layers, 
  LogOut, ExternalLink, ShieldCheck, HelpCircle, ChevronRight, 
  AlertCircle, Plus, Eye, Check, ChevronDown, ChevronUp, Lock, Brain, Building2
} from 'lucide-react';
import { computeCandidateLearningProfile } from '../utils/learningIntelligence';
import { getOfflineOutbox, flushOfflineOutbox } from '../utils/offlineOutbox';
import LearningInsightsPanel from '../components/LearningInsightsPanel';
import {
  getEnrolmentsForCandidate,
  fetchCandidateEnrolmentsFromSupabase,
  validateSchoolCode,
  consumeSchoolCodeRegistration,
  verifyInvitationToken,
  acceptCandidateInvitation,
  fetchWorkspaceScheduledExams
} from '../services/enrolmentService';
import { supabase } from '../supabaseClient';
import {
  completeSchoolFirstLoginPasswordChange,
  fetchExamHistory,
  startPracticeAttemptViaRpc,
  fetchScheduledExamQuestionsViaRpc
} from '../services/supabaseService';
import { 
  getAllSubjects, 
  getQuestionBank, 
  getScheduledExams, 
  getAvailableTopicsForSubject,
  getCandidates,
  updateCandidate,
  syncFromSupabase,
  resolveLiveScheduledExamQuestions,
  isStrongPassword,
  setActiveStudentSession
} from '../utils/storage';
import CandidateExamSlipModal from '../components/CandidateExamSlipModal';
import StudentResultReviewModal from '../components/StudentResultReviewModal';
import {
  Button, Card, StatusBadge, MetricCard, EmptyState
} from '../components/ui';

const SUBJECT_PRESETS = [
  { name: 'Physical Sciences / Engineering', subjects: ['english', 'mathematics', 'physics', 'chemistry'] },
  { name: 'Biological / Medical Sciences', subjects: ['english', 'biology', 'chemistry', 'physics'] },
  { name: 'Social / Management Sciences', subjects: ['english', 'mathematics', 'economics', 'government'] },
  { name: 'Arts & Humanities', subjects: ['english', 'literature', 'government', 'economics'] },
  { name: 'Commercial & Business', subjects: ['english', 'mathematics', 'economics', 'commerce'] }
];

export default function StudentDashboard({ 
  student, 
  onStartExam, 
  onLogout 
}) {
  const [activeTab, setActiveTab] = useState('overview');
  const [enrolments, setEnrolments] = useState(() => getEnrolmentsForCandidate(student?.id));
  const [activeWorkspace, setActiveWorkspace] = useState(() => {
    if (student?.candidateType !== 'institutional') return 'independent';
    const activeEnrs = getEnrolmentsForCandidate(student?.id).filter((e) => e.status === 'active');
    return activeEnrs.length > 0 ? activeEnrs[0].institutionId : (student?.institutionId || 'independent');
  });
  const [showJoinSchoolModal, setShowJoinSchoolModal] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joinSuccess, setJoinSuccess] = useState(''); // 'overview' | 'new-exam' | 'history' | 'scheduled'
  const [showBindModal, setShowBindModal] = useState(false);
  const [bindEmail, setBindEmail] = useState(() => student?.email || '');
  const [bindPassword, setBindPassword] = useState('');
  const [bindError, setBindError] = useState('');
  const [bindSuccess, setBindSuccess] = useState('');
  const [isBinding, setIsBinding] = useState(false);
  const [selectedReviewAttempt, setSelectedReviewAttempt] = useState(null);
  const [showSlipModal, setShowSlipModal] = useState(false);
  const [mustChangePw, setMustChangePw] = useState(() => Boolean(student?.mustChangePassword));
  const [newPwInput, setNewPwInput] = useState('');
  const [confirmPwInput, setConfirmPwInput] = useState('');
  const [pwChangeErr, setPwChangeErr] = useState('');
  const [isSavingPw, setIsSavingPw] = useState(false);
  
  // Custom Exam Builder States
  const [selectedExamType, setSelectedExamType] = useState('JAMB UTME'); // 'JAMB UTME' | 'WASSCE' | 'Topic Practice'
  const [selectedSubjects, setSelectedSubjects] = useState(
    student?.registeredSubjects && student.registeredSubjects.length > 0 
      ? student.registeredSubjects 
      : ['english', 'mathematics', 'physics', 'chemistry']
  );
  const [selectedTopics, setSelectedTopics] = useState({}); // { [subjectId]: string[] }
  const [wassceFormat, setWassceFormat] = useState('objective'); // 'objective' | 'theory' | 'both'
  const [practiceDifficulty, setPracticeDifficulty] = useState('all'); // 'all' | 'beginner' | 'intermediate' | 'advanced'
  const [isUntimed, setIsUntimed] = useState(false);
  const [launchError, setLaunchError] = useState('');
  const [hallPinPromptExam, setHallPinPromptExam] = useState(null);
  const [hallPinInput, setHallPinInput] = useState('');
  const [hallPinError, setHallPinError] = useState('');
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [pendingOutbox, setPendingOutbox] = useState(() => getOfflineOutbox(student?.id));
  const [isSyncingOutbox, setIsSyncingOutbox] = useState(false);

  const handleSyncOutbox = async () => {
    if (!student?.id || isSyncingOutbox) return;
    setIsSyncingOutbox(true);
    try {
      const res = await flushOfflineOutbox({ candidateId: student.id });
      setPendingOutbox(getOfflineOutbox(student.id));
      if (res.syncedCount > 0) {
        const rows = await fetchExamHistory(student.id).catch(() => null);
        if (Array.isArray(rows)) setServerExamHistory(rows);
      }
    } finally {
      setIsSyncingOutbox(false);
    }
  };

  useEffect(() => {
    setPendingOutbox(getOfflineOutbox(student?.id));
    const onOnline = () => {
      setIsOnline(true);
      handleSyncOutbox();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      if (getOfflineOutbox(student?.id).length > 0) {
        handleSyncOutbox();
      }
    }
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [student?.id]);
  const [isStartingPractice, setIsStartingPractice] = useState(false);
  const isLaunchingPracticeRef = React.useRef(false);
  const [liveStudent, setLiveStudent] = useState(student);
  const [serverExamHistory, setServerExamHistory] = useState([]);
  const [allScheduledExams, setAllScheduledExams] = useState(() => getScheduledExams());
  const [serverWorkspaceExams, setServerWorkspaceExams] = useState(null);

  useEffect(() => {
    setLiveStudent(student);
  }, [student]);

  useEffect(() => {
    syncFromSupabase().then(() => {
      setAllScheduledExams(getScheduledExams());
      const cands = getCandidates();
      const fresh = cands.find(c => c.id === student?.id || (c.username && c.username === student?.username));
      if (fresh) setLiveStudent(fresh);
    }).catch(() => {});

    fetchCandidateEnrolmentsFromSupabase(student?.id).then((synced) => {
      if (Array.isArray(synced) && synced.length > 0) {
        setEnrolments(synced);
        const activeEnrs = synced.filter((e) => e.status === 'active');
        if (activeEnrs.length > 0 && (activeWorkspace === 'independent' && student?.candidateType === 'institutional')) {
          setActiveWorkspace(activeEnrs[0].institutionId);
        }
      }
    }).catch(() => {});

    if (student?.id) {
      fetchExamHistory(student.id).then((rows) => {
        if (Array.isArray(rows)) {
          setServerExamHistory(rows);
          const currentRes = liveStudent?.examResult;
          if (currentRes && currentRes.resultsReleased === false) {
            const currentAttKey = String(currentRes.attemptId || currentRes.id || '');
            const releasedMatch = rows.find((sh) =>
              sh.resultsReleased === true && (
                (currentAttKey && String(sh.attemptId || sh.id || '') === currentAttKey) ||
                (!currentAttKey && currentRes.scheduledExamId && sh.scheduledExamId === currentRes.scheduledExamId)
              )
            );
            if (releasedMatch) {
              updateCandidate(student.id, {
                examResult: {
                  ...currentRes,
                  resultsReleased: true,
                  totalScore: releasedMatch.totalScore ?? releasedMatch.score ?? currentRes.totalScore,
                  maxScore: releasedMatch.maxScore ?? currentRes.maxScore,
                  percentage: releasedMatch.percentage ?? currentRes.percentage,
                  subjectScores: releasedMatch.subjectScores ?? currentRes.subjectScores
                }
              });
            }
          }
        }
      }).catch(() => {});
    }
  }, [student?.id, student?.username]);

  useEffect(() => {
    let cancelled = false;
    fetchWorkspaceScheduledExams(student?.id, activeWorkspace).then((rows) => {
      if (!cancelled) {
        setServerWorkspaceExams(Array.isArray(rows) ? rows : null);
      }
    }).catch(() => {
      if (!cancelled) setServerWorkspaceExams(null);
    });
    return () => { cancelled = true; };
  }, [student?.id, activeWorkspace]);

  const visibleScheduledExams = useMemo(() => {
    if (Array.isArray(serverWorkspaceExams)) {
      return serverWorkspaceExams;
    }
    if (activeWorkspace === 'independent') {
      return allScheduledExams.filter((e) => {
        const isPlatform = !e.ownerType || e.ownerType === 'platform';
        const isShared = !e.visibility || e.visibility === 'platform_shared';
        return isPlatform && isShared && !e.institutionId;
      });
    }
    return allScheduledExams.filter((e) => {
      if (activeWorkspace === 'local-default') {
        return !e.institutionId || e.institutionId === 'local-default';
      }
      return e.institutionId === activeWorkspace;
    });
  }, [serverWorkspaceExams, allScheduledExams, activeWorkspace]);

  const allSubjects = getAllSubjects();

  // Multi-attempt exam history for this student (merge Supabase exam_history + local attempts, exclude empty metadata-only objects)
  const isValidAttempt = (att) => Boolean(att && (att.submittedAt || att.totalScore !== undefined || att.score !== undefined));
  const localExamHistory = (
    Array.isArray(liveStudent?.examHistory) && liveStudent.examHistory.length > 0
      ? liveStudent.examHistory
      : (liveStudent?.examResult ? [liveStudent.examResult] : [])
  ).filter(isValidAttempt);

  const rawExamHistory = useMemo(() => {
    const byId = new Map();
    [...serverExamHistory, ...localExamHistory].forEach((att) => {
      if (!isValidAttempt(att)) return;
      const key = String(att.attemptId || att.id || `${att.submittedAt || att.timestamp || ''}-${att.examType || ''}`);
      const existing = byId.get(key);
      byId.set(key, existing ? { ...att, ...existing } : att);
    });
    return Array.from(byId.values()).sort((a, b) => {
      const ta = new Date(a.submittedAt || a.timestamp || 0).getTime();
      const tb = new Date(b.submittedAt || b.timestamp || 0).getTime();
      return tb - ta;
    });
  }, [serverExamHistory, localExamHistory]);

  // Check whether a given attempt's result is released (scheduled mocks require admin approval;
  // authenticated/server-backed practice requires a matching persisted server exam_history record)
  const isAttemptReleased = (att) => {
    if (!att) return false;
    const attKey = String(att.attemptId || att.id || '');
    const isServerAuth = Boolean(liveStudent?.userId);
    const isServerPractice = attKey.startsWith('prac-');

    if (!att.isScheduled && !att.scheduledExamId) {
      if (isServerAuth || isServerPractice) {
        return serverExamHistory.some(
          (sh) => sh.resultsReleased !== false && String(sh.attemptId || sh.id || '') === attKey
        );
      }
      return true;
    }
    // Authoritative Supabase exam_history (protected by RLS) always overrides stale localStorage flags
    const serverMatch = serverExamHistory.find(
      (sh) =>
        (attKey && String(sh.attemptId || sh.id || '') === attKey) ||
        (!attKey && att.scheduledExamId && sh.scheduledExamId === att.scheduledExamId)
    );
    if (serverMatch) {
      return Boolean(serverMatch.resultsReleased);
    }
    // If liveStudent.examResult explicitly marks this scheduled exam as withheld/revoked, respect it over stale cache
    if (
      liveStudent?.examResult &&
      liveStudent.examResult.scheduledExamId === att.scheduledExamId &&
      liveStudent.examResult.resultsReleased === false
    ) {
      return false;
    }
    // If serverExamHistory was loaded from Supabase (where RLS hides results_released = false), require presence there
    if (serverExamHistory.length > 0 || isServerAuth) {
      return false;
    }
    if (att.resultsReleased) return true;
    const exam = allScheduledExams.find(e => e.id === att.scheduledExamId);
    if (exam && Array.isArray(exam.submissions)) {
      const match = exam.submissions.find(s =>
        (s.candidateRecordId && s.candidateRecordId === liveStudent?.id) ||
        (s.candidateId && liveStudent?.username && String(s.candidateId).toLowerCase() === String(liveStudent.username).toLowerCase())
      );
      if (match && match.resultsReleased) return true;
    }
    return false;
  };

  const examHistory = rawExamHistory;
  const releasedHistory = rawExamHistory.filter(isAttemptReleased);

  // Compute aggregated analytics strictly across RELEASED attempts
  const totalAttempts = releasedHistory.length;
  const hasPendingOnly = examHistory.length > 0 && totalAttempts === 0;
  
  const averagePercentage = totalAttempts > 0 
    ? Math.round(releasedHistory.reduce((acc, curr) => acc + (Number(curr.percentage) || 0), 0) / totalAttempts)
    : 0;

  const bestAttempt = totalAttempts > 0
    ? releasedHistory.reduce((best, curr) =>
        (Number(curr.totalScore) || 0) >= (Number(best.totalScore) || 0) ? curr : best
      , releasedHistory[0])
    : null;
  const highestScore = bestAttempt ? (Number(bestAttempt.totalScore) || 0) : 0;
  const highestMaxScore = bestAttempt ? (Number(bestAttempt.maxScore) || 400) : 400;

  const latestAttempt = releasedHistory[0] || null;

  const totalTimeSpentSeconds = rawExamHistory.reduce((acc, curr) => acc + (Number(curr.timeSpentSeconds) || 0), 0);
  const totalHoursPracticed = (totalTimeSpentSeconds / 3600).toFixed(1);

  // Subject Mastery Matrix: Aggregate performance per subject across RELEASED attempts
  const subjectMastery = (() => {
    const map = {};
    releasedHistory.forEach(att => {
      const scores = att.subjectScores || {};
      Object.entries(scores).forEach(([subId, data]) => {
        if (!map[subId]) {
          map[subId] = { correct: 0, total: 0, attemptsCount: 0 };
        }
        map[subId].correct += (Number(data.correct) || 0);
        map[subId].total += (Number(data.total ?? data.attempted ?? 0));
        map[subId].attemptsCount++;
      });
    });

    return Object.entries(map).map(([subId, data]) => {
      const subObj = allSubjects.find(s => s.id === subId) || { name: subId.toUpperCase(), id: subId };
      const accuracy = data.total > 0 ? Math.round((data.correct / data.total) * 100) : 0;
      return {
        subId,
        name: subObj.name,
        accuracy,
        totalAnswered: data.total,
        correctCount: data.correct,
        attemptsCount: data.attemptsCount
      };
    }).sort((a, b) => b.accuracy - a.accuracy);
  })();

  const bestSubject = subjectMastery.length > 0 ? subjectMastery[0] : null;
  const weakestSubject = subjectMastery.length > 1 ? subjectMastery[subjectMastery.length - 1] : null;

  // Dynamic proportional exam time based on number of selected subjects & paper format
  const calculateProportionalDuration = (type, subjectList, format = 'objective') => {
    const count = Math.max(1, subjectList.length);
    if (type === 'JAMB UTME') return count * 30; // 1 subj=30m, 2=60m, 3=90m, 4=120m
    if (type === 'WASSCE') {
      if (format === 'both') return count * 60;
      return format === 'theory' ? count * 45 : count * 35;
    }
    if (format === 'both') return count * 45;
    return format === 'theory' ? count * 35 : count * 20;
  };
  const computedDuration = calculateProportionalDuration(selectedExamType, selectedSubjects, wassceFormat);

  // Handle Server-Authoritative Practice Exam Launch from Dashboard
  const handleLaunchConfiguredExam = async (overrideConfig = null) => {
    if (overrideConfig) {
      onStartExam(overrideConfig);
      return;
    }

    if (isLaunchingPracticeRef.current) return;
    isLaunchingPracticeRef.current = true;
    setIsStartingPractice(true);
    setLaunchError('');
    const supportsFormatChoice = selectedExamType === 'WASSCE' || selectedExamType === 'Topic Practice';
    const resolvedFormat = supportsFormatChoice ? wassceFormat : 'objective';
    const formatLabel = resolvedFormat === 'theory'
      ? 'Theory'
      : (resolvedFormat === 'both' ? 'Objective + Theory' : 'Objective');
    const resolvedExamType = selectedExamType === 'Topic Practice'
      ? (resolvedFormat === 'theory'
          ? 'Theory Practice'
          : (resolvedFormat === 'both' ? 'Mixed Practice (Obj + Theory)' : 'Random Practice'))
      : (selectedExamType === 'WASSCE' ? `WASSCE (${formatLabel})` : selectedExamType);
    const resolvedStandard = selectedExamType === 'WASSCE' ? 'WASSCE' : (selectedExamType === 'JAMB UTME' ? 'JAMB' : null);

    try {
      const { data: sessData } = await supabase.auth.getSession();
      if (!sessData?.session?.user) {
        setLaunchError('Your session has expired. Please sign in again to start a practice examination.');
        return;
      }

      const rpcRes = await startPracticeAttemptViaRpc({
        candidateId: liveStudent.id,
        examType: resolvedExamType,
        subjects: selectedSubjects,
        selectedTopics: selectedExamType === 'Topic Practice' ? selectedTopics : {},
        questionFormat: resolvedFormat,
        examStandard: resolvedStandard,
        institutionId: liveStudent.candidateType === 'institutional'
          ? (activeWorkspace !== 'independent' ? activeWorkspace : liveStudent.institutionId || null)
          : null,
        isLiePractice: false,
        difficulty: selectedExamType === 'Topic Practice' && practiceDifficulty !== 'all' ? practiceDifficulty : null
      });

      if (!rpcRes.success || !rpcRes.attemptId) {
        const isMissingRpc = rpcRes.error?.code === '42883' || rpcRes.error?.code === 'PGRST202';
        setLaunchError(
          isMissingRpc
            ? 'Practice examination service is temporarily unavailable. Please try again shortly or contact support.'
            : (rpcRes.error?.message || 'Unable to start practice examination. Please try again.')
        );
        return;
      }

      const activeSubs = Object.keys(rpcRes.questionsBySubject || {}).filter(
        (s) => Array.isArray(rpcRes.questionsBySubject[s]) && rpcRes.questionsBySubject[s].length > 0
      );

      if (activeSubs.length === 0) {
        setLaunchError('No active questions are available for your selected configuration.');
        return;
      }

      onStartExam({
        attemptId: rpcRes.attemptId,
        examType: resolvedExamType,
        candidateName: liveStudent.fullName,
        candidateReg: liveStudent.username,
        candidateId: liveStudent.id,
        candidatePasscode: liveStudent.password,
        candidateEmail: liveStudent.email || '',
        category: selectedExamType === 'Topic Practice' ? 'Targeted Topic Practice' : 'Online Self-Service',
        isCandidateSession: true,
        candidateType: liveStudent.candidateType || 'independent',
        institutionId: liveStudent.candidateType === 'institutional' ? (liveStudent.institutionId || null) : null,
        isSelfRegistered: liveStudent.candidateType !== 'institutional',
        showImmediateResult: true,
        subjects: activeSubs,
        durationMinutes: isUntimed ? 0 : computedDuration,
        isUntimed,
        isScheduled: false,
        scheduledExamId: null,
        questionFormat: resolvedFormat,
        questionsBySubject: rpcRes.questionsBySubject
      });
    } catch {
      setLaunchError('Practice examination service is temporarily unavailable. Please check your connection and try again.');
    } finally {
      isLaunchingPracticeRef.current = false;
      setIsStartingPractice(false);
    }
  };

  const handleLaunchScheduledExam = async (exam, suppliedHallPin = null) => {
    const isSchoolExam = exam?.ownerType === 'institution' || Boolean(exam?.institutionId);
    if (isSchoolExam && exam?.requireHallPin && !suppliedHallPin) {
      setHallPinInput('');
      setHallPinError('');
      setHallPinPromptExam(exam);
      return;
    }

    if (isLaunchingPracticeRef.current) return;
    isLaunchingPracticeRef.current = true;
    setIsStartingPractice(true);
    setLaunchError('');

    try {
      const { data: sessData } = await supabase.auth.getSession();
      const hasAuthSession = Boolean(sessData?.session?.user);
      let authoritativeQuestions = null;
      let authoritativeSubjects = exam.subjectIds || ['english', 'mathematics', 'physics', 'chemistry'];
      let authoritativeMarkingConfig = exam.markingConfig || null;

      if (hasAuthSession) {
        const rpcRes = await fetchScheduledExamQuestionsViaRpc(exam.id, suppliedHallPin);
        if (!rpcRes.success || !rpcRes.questionsBySubject) {
          if (rpcRes.errorType === 'missing_rpc') {
            setLaunchError('Scheduled examination service is temporarily unavailable. Please try again shortly or contact support.');
          } else if (rpcRes.errorType === 'venue_checkin_required') {
            setHallPinPromptExam(null);
            setLaunchError(rpcRes.error?.message || 'Venue check-in required: please check in with your school exam supervisor at the venue to unlock this examination.');
          } else if (rpcRes.errorType === 'hall_pin_required') {
            setHallPinError(rpcRes.error?.message || 'Invalid or missing Hall Access PIN.');
            setHallPinPromptExam(exam);
          } else if (rpcRes.errorType === 'unauthorised') {
            setLaunchError('You are not authorised to access this scheduled examination.');
          } else {
            setLaunchError(rpcRes.error?.message || 'Scheduled examination questions could not be loaded. Please contact your administrator.');
          }
          return;
        }
        setHallPinPromptExam(null);

        const returnedSubjects = Object.keys(rpcRes.questionsBySubject).filter(
          (s) => Array.isArray(rpcRes.questionsBySubject[s]) && rpcRes.questionsBySubject[s].length > 0
        );
        const totalReturned = returnedSubjects.reduce(
          (sum, s) => sum + rpcRes.questionsBySubject[s].length,
          0
        );
        if (returnedSubjects.length === 0 || totalReturned === 0 || (rpcRes.totalQuestions > 0 && totalReturned !== rpcRes.totalQuestions)) {
          setLaunchError('Scheduled examination configuration is incomplete. Please contact your administrator.');
          return;
        }

        const configuredOrder = (rpcRes.subjectIds?.length > 0 ? rpcRes.subjectIds : authoritativeSubjects)
          .filter((s) => returnedSubjects.includes(s));
        authoritativeSubjects = configuredOrder.length > 0 ? configuredOrder : returnedSubjects;
        authoritativeQuestions = rpcRes.questionsBySubject;
        authoritativeMarkingConfig = rpcRes.markingConfig || authoritativeMarkingConfig;
      } else {
        authoritativeQuestions = resolveLiveScheduledExamQuestions(exam);
      }

      const config = {
        examType: exam.examType?.toUpperCase() || 'JAMB UTME',
        candidateName: liveStudent.fullName,
        candidateReg: liveStudent.username,
        candidateId: liveStudent.id,
        candidatePasscode: liveStudent.password,
        candidateEmail: liveStudent.email || '',
        category: 'Institution Scheduled Mock',
        isCandidateSession: true,
        isSelfRegistered: false,
        showImmediateResult: false, // Scheduled mocks require admin approval before result release
        subjects: authoritativeSubjects,
        durationMinutes: exam.durationMinutes || 120,
        endsAt: exam.endsAt || null,
        isScheduled: true,
        scheduledExamId: exam.id,
        scheduledExamTitle: exam.title,
        markingConfig: authoritativeMarkingConfig,
        questionsBySubject: authoritativeQuestions
      };

      onStartExam(config);
    } catch {
      setLaunchError('Scheduled examination could not be loaded. Please check your connection and try again.');
    } finally {
      isLaunchingPracticeRef.current = false;
      setIsStartingPractice(false);
    }
  };

  if (!liveStudent?.id || !['independent', 'institutional'].includes(liveStudent?.candidateType)) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-900 flex items-center justify-center p-4">
        <Card className="max-w-md w-full space-y-4 text-center">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <AlertCircle size={24} />
          </div>
          <h2 className="text-lg font-bold text-[#102A43] dark:text-white">
            Candidate Profile Unavailable
          </h2>
          <p className="text-sm text-[#64748B] dark:text-slate-400">
            Your candidate identity or account type could not be verified. Please sign out and sign in again through the appropriate portal.
          </p>
          <Button type="button" variant="primary" onClick={onLogout} className="w-full">
            Return to Login
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-900 text-[#172B4D] dark:text-slate-100 flex flex-col">
      
      {/* Top Student Identity Bar */}
      <div className="bg-white dark:bg-slate-900 border-b border-[#E2E8F0] dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-wrap items-center justify-between gap-4">
          
          {/* Candidate Identity */}
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-full bg-[#102A43] dark:bg-[#159A9C] flex items-center justify-center text-white font-bold text-base shrink-0">
              {student.fullName?.charAt(0)?.toUpperCase() || 'S'}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-[17px] sm:text-[18px] font-semibold text-[#172B4D] dark:text-white truncate">
                  {student.fullName}
                </h1>
                <StatusBadge variant="navy" showIcon={false}>
                  Candidate Portal
                </StatusBadge>
                {liveStudent?.candidateType === 'institutional' && activeWorkspace !== 'independent' && (() => {
                  const activeSchool = enrolments.find(
                    (e) => e.institutionId === activeWorkspace && e.status === 'active'
                  );
                  return activeSchool ? (
                    <StatusBadge variant="teal" showIcon={false}>
                      School: {activeSchool.institutionName}
                    </StatusBadge>
                  ) : null;
                })()}
                {student.email && (
                  <StatusBadge variant="success">Verified Email</StatusBadge>
                )}
              </div>
              <p className="text-[12px] text-[#64748B] dark:text-slate-400 flex items-center flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
                <span>
                  Username: <strong className="font-mono text-[#102A43] dark:text-teal-300">{student.username}</strong>
                </span>
                {student.classGroup && (
                  <>
                    <span aria-hidden="true">•</span>
                    <span>Group: <strong className="text-[#172B4D] dark:text-slate-200">{student.classGroup}</strong></span>
                  </>
                )}
                {student.email && (
                  <>
                    <span aria-hidden="true">•</span>
                    <span className="truncate max-w-[220px]">{student.email}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          {/* Quick Actions (Workspace Switcher, Join School & Docket) */}
          <div className="flex flex-wrap items-center gap-2">
            {enrolments.filter((e) => e.status === 'active').length > 0 && (
              <select
                value={activeWorkspace}
                onChange={(e) => setActiveWorkspace(e.target.value)}
                aria-label="Switch candidate workspace"
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-800 text-[#102A43] dark:text-teal-300"
              >
                {student?.candidateType !== 'institutional' && (
                  <option value="independent">Workspace: Independent PrepCBT</option>
                )}
                {enrolments
                  .filter((e) => e.status === 'active')
                  .map((e) => (
                    <option key={e.id} value={e.institutionId}>
                      School: {e.institutionName}{e.className ? ` (${e.className})` : ''}
                    </option>
                  ))}
              </select>
            )}

            {student?.candidateType !== 'institutional' && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setJoinCodeInput('');
                  setJoinError('');
                  setJoinSuccess('');
                  setShowJoinSchoolModal(true);
                }}
                title="Join a school using a School Registration Code or Invitation Token"
              >
                <Building2 size={14} />
                <span>Join a School</span>
              </Button>
            )}

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowSlipModal(true)}
              title="Print official candidate docket"
            >
              <Printer size={14} />
              <span>Exam Docket</span>
            </Button>
          </div>
        </div>

        {/* View Switcher Tabs */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center gap-1 border-t border-[#E2E8F0] dark:border-slate-800 overflow-x-auto">
          {[
            { id: 'overview', label: 'Overview & Analytics', icon: BarChart3 },
            { id: 'insights', label: 'My Learning Insights', icon: Brain },
            { id: 'new-exam', label: 'Choose an Examination', icon: Play },
            { id: 'history', label: `Examination History (${examHistory.length})`, icon: Clock },
            { id: 'scheduled', label: `Scheduled Mocks (${visibleScheduledExams.length})`, icon: Calendar }
          ].map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-4 py-3 text-[13px] font-medium border-b-2 whitespace-nowrap transition-colors ${
                  isActive
                    ? 'border-[#159A9C] text-[#102A43] dark:text-teal-300 font-semibold'
                    : 'border-transparent text-[#64748B] hover:text-[#172B4D] dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Icon size={15} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content Area */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 flex-1 w-full space-y-6">

        {/* Legacy Account Binding Banner (for user_id IS NULL accounts) */}
        {!liveStudent?.userId && (
          <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <ShieldCheck size={20} className="text-[#D97706] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-[#102A43] dark:text-amber-200">
                  Link a Verified Email to Unlock Scheduled Examinations
                </p>
                <p className="text-xs text-[#64748B] dark:text-amber-100/80 mt-0.5">
                  Your account is currently using legacy username sign-in. Bind a verified email and password to keep full access to scheduled mocks and server-verified submissions while preserving all your exam history.
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setBindEmail(liveStudent?.email || '');
                setBindPassword('');
                setBindError('');
                setBindSuccess('');
                setShowBindModal(true);
              }}
              className="shrink-0"
            >
              Link Email Now
            </Button>
          </div>
        )}

        {showBindModal && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
            <Card className="max-w-md w-full space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                  Secure Your Candidate Account
                </h3>
                <button
                  type="button"
                  onClick={() => setShowBindModal(false)}
                  className="text-xs text-[#64748B] hover:text-[#102A43]"
                >
                  Close
                </button>
              </div>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Enter your email and a strong password (8+ characters) to bind Supabase Auth to your existing candidate record ({liveStudent?.username}). Your ID and exam history will remain intact.
              </p>
              {bindError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {bindError}
                </div>
              )}
              {bindSuccess && (
                <div className="p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800">
                  {bindSuccess}
                </div>
              )}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBindError('');
                  setBindSuccess('');
                  const cleanEmail = bindEmail.trim().toLowerCase();
                  if (!cleanEmail || !cleanEmail.includes('@')) {
                    setBindError('Please enter a valid email address.');
                    return;
                  }
                  if (bindPassword.length < 8) {
                    setBindError('Password must be at least 8 characters.');
                    return;
                  }
                  setIsBinding(true);
                  try {
                    const { data, error } = await supabase.auth.signUp({
                      email: cleanEmail,
                      password: bindPassword,
                      options: {
                        data: {
                          full_name: liveStudent?.fullName || '',
                          username: liveStudent?.username || '',
                          role: 'candidate'
                        }
                      }
                    });
                    if (error) {
                      setBindError(error.message || 'Could not link email.');
                      setIsBinding(false);
                      return;
                    }
                    if (data?.user && !data?.session) {
                      setBindSuccess(`Verification email sent to ${cleanEmail}. Confirm the link in your inbox, then sign in with your email and password.`);
                      setIsBinding(false);
                      return;
                    }
                    if (data?.user?.id) {
                      const updated = updateCandidate(liveStudent.id, {
                        userId: data.user.id,
                        email: cleanEmail,
                        password: '[AUTH_MANAGED]'
                      });
                      if (updated) setLiveStudent(updated);
                      setBindSuccess('Account linked successfully! Your candidate ID and exam history are preserved.');
                      setTimeout(() => setShowBindModal(false), 1200);
                    }
                  } catch (err) {
                    setBindError(err.message || 'Account binding failed.');
                  } finally {
                    setIsBinding(false);
                  }
                }}
                className="space-y-3"
              >
                <input
                  type="email"
                  value={bindEmail}
                  onChange={(e) => setBindEmail(e.target.value)}
                  placeholder="your.email@example.com"
                  className="w-full px-3 py-2 rounded-lg border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  required
                />
                <input
                  type="password"
                  value={bindPassword}
                  onChange={(e) => setBindPassword(e.target.value)}
                  placeholder="Create password (8+ chars)"
                  className="w-full px-3 py-2 rounded-lg border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  required
                />
                <Button type="submit" variant="teal" size="md" loading={isBinding} className="w-full">
                  {isBinding ? 'Linking Account...' : 'Bind Email & Secure Account'}
                </Button>
              </form>
            </Card>
          </div>
        )}
        
        {/* Offline / Pending Cloud Sync Banner */}
        {(!isOnline || pendingOutbox.length > 0) && (
          <div className={`mb-5 p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            !isOnline
              ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'
              : 'bg-sky-500/10 border-sky-500/30 text-sky-900 dark:text-sky-200'
          }`}>
            <div className="text-xs space-y-0.5">
              <div className="font-bold">
                {!isOnline
                  ? 'Offline Mode Active — Saved drafts and queued submissions are safe on this device'
                  : `${pendingOutbox.length} queued exam submission(s) waiting to sync`}
              </div>
              {pendingOutbox.some((it) => it.terminalError) && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold">
                  {pendingOutbox.find((it) => it.terminalError)?.terminalError}
                </div>
              )}
            </div>
            {pendingOutbox.length > 0 && isOnline && (
              <Button
                type="button"
                variant="teal"
                size="sm"
                loading={isSyncingOutbox}
                onClick={handleSyncOutbox}
              >
                {isSyncingOutbox ? 'Syncing...' : 'Sync Pending Submissions'}
              </Button>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 1: OVERVIEW & PERFORMANCE TRACKER                                     */}
        {/* ========================================================================= */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            
            {/* Main Action Area */}
            <Card padding="p-6 sm:p-7" className="border-l-4 border-l-[#159A9C]">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                <div className="space-y-1.5 max-w-2xl">
                  <p className="text-[12px] font-semibold uppercase tracking-wider text-[#159A9C]">
                    Examination Readiness
                  </p>
                  <h2 className="text-[22px] sm:text-[26px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
                    Choose an Examination, {student.fullName.split(' ')[0]}
                  </h2>
                  <p className="text-[14px] text-[#64748B] dark:text-slate-400 leading-relaxed">
                    Start an available practice test, WASSCE theory or objective paper, JAMB UTME simulation, or enter an open scheduled institutional mock.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    onClick={() => setActiveTab('new-exam')}
                  >
                    <Play size={16} />
                    <span>Choose an Examination</span>
                    <ArrowRight size={16} />
                  </Button>

                  {latestAttempt && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="lg"
                      onClick={() => setSelectedReviewAttempt(latestAttempt)}
                    >
                      <Eye size={16} />
                      <span>Review Latest ({latestAttempt.totalScore}/{latestAttempt.maxScore})</span>
                    </Button>
                  )}
                </div>
              </div>
            </Card>

            {/* Performance Summary: 4 Metric Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <MetricCard
                label="Examinations Completed"
                value={examHistory.length}
                subtitle={
                  hasPendingOnly
                    ? `${examHistory.length} awaiting admin release`
                    : totalAttempts > 0
                    ? `${totalAttempts} released`
                    : 'No attempts yet'
                }
                icon={BookOpen}
                tone="navy"
              />
              <MetricCard
                label="Average Score"
                value={
                  totalAttempts > 0
                    ? `${averagePercentage}%`
                    : hasPendingOnly
                    ? 'Pending'
                    : '—'
                }
                subtitle={
                  totalAttempts > 0
                    ? 'Mean accuracy across released tests'
                    : hasPendingOnly
                    ? 'Awaiting admin score release'
                    : 'Complete a test to see average'
                }
                icon={TrendingUp}
                tone={hasPendingOnly ? 'orange' : 'success'}
              />
              <MetricCard
                label="Personal Best"
                value={
                  totalAttempts > 0 ? (
                    <>
                      {highestScore}
                      <span className="text-sm font-normal text-[#64748B] dark:text-slate-400"> / {highestMaxScore}</span>
                    </>
                  ) : hasPendingOnly ? (
                    'Pending'
                  ) : (
                    '—'
                  )
                }
                subtitle={
                  totalAttempts > 0
                    ? 'Highest aggregate score'
                    : hasPendingOnly
                    ? 'Awaiting admin score release'
                    : 'Complete a test to set a best'
                }
                icon={Award}
                tone="orange"
              />
              <MetricCard
                label="Total Practice Time"
                value={
                  <>
                    {totalHoursPracticed}
                    <span className="text-sm font-normal text-[#64748B] dark:text-slate-400"> hrs</span>
                  </>
                }
                subtitle="Cumulative examination duration"
                icon={Clock}
                tone="teal"
              />
            </div>

            {/* Subject Mastery Matrix & Score Progression Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              
              {/* Subject Mastery Breakdown */}
              <Card className="lg:col-span-2 space-y-5">
                <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0] dark:border-slate-700">
                  <div className="flex items-center gap-2">
                    <BarChart3 size={18} className="text-[#159A9C]" />
                    <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">
                      Subject Mastery &amp; Accuracy Breakdown
                    </h3>
                  </div>
                  <span className="text-[12px] text-[#64748B] dark:text-slate-400">
                    Released attempts
                  </span>
                </div>

                {subjectMastery.length === 0 ? (
                  <EmptyState
                    icon={BarChart3}
                    title="No subject analytics yet"
                    description="Complete your first examination to view subject-by-subject accuracy and mastery progress."
                  />
                ) : (
                  <div className="space-y-4">
                    {subjectMastery.map(sub => {
                      const barColor =
                        sub.accuracy >= 70
                          ? 'bg-[#16A34A]'
                          : sub.accuracy >= 50
                          ? 'bg-[#D97706]'
                          : 'bg-[#DC2626]';
                      const textColor =
                        sub.accuracy >= 70
                          ? 'text-[#16A34A]'
                          : sub.accuracy >= 50
                          ? 'text-[#D97706]'
                          : 'text-[#DC2626]';
                      return (
                        <div key={sub.subId} className="space-y-1.5">
                          <div className="flex items-center justify-between text-[13px]">
                            <span className="font-medium text-[#172B4D] dark:text-slate-200">
                              {sub.name}
                            </span>
                            <div className="flex items-center gap-2.5">
                              <span className="text-[#64748B] dark:text-slate-400 text-[12px] tabular-nums">
                                {sub.correctCount} / {sub.totalAnswered} correct ({sub.attemptsCount} {sub.attemptsCount === 1 ? 'test' : 'tests'})
                              </span>
                              <span className={`font-semibold tabular-nums ${textColor}`}>
                                {sub.accuracy}%
                              </span>
                            </div>
                          </div>

                          <div className="w-full h-2.5 bg-[#F1F5F9] dark:bg-slate-900 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                              style={{ width: `${Math.max(4, sub.accuracy)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}

                    <div className="pt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
                      {bestSubject && (
                        <div className="p-3.5 rounded-lg bg-[#16A34A]/8 border border-[#16A34A]/20 flex items-start gap-2.5">
                          <CheckCircle2 size={16} className="text-[#16A34A] shrink-0 mt-0.5" />
                          <div>
                            <strong className="text-[#172B4D] dark:text-slate-100 block">
                              Strongest Subject: {bestSubject.name}
                            </strong>
                            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
                              {bestSubject.accuracy}% overall accuracy across attempts.
                            </p>
                          </div>
                        </div>
                      )}
                      {weakestSubject && weakestSubject.subId !== bestSubject?.subId && (
                        <div className="p-3.5 rounded-lg bg-[#D97706]/8 border border-[#D97706]/20 flex items-start gap-2.5">
                          <AlertCircle size={16} className="text-[#D97706] shrink-0 mt-0.5" />
                          <div>
                            <strong className="text-[#172B4D] dark:text-slate-100 block">
                              Recommended Focus: {weakestSubject.name}
                            </strong>
                            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
                              Target topic practice here to raise your aggregate score.
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Card>

              {/* Score Progression Log */}
              <Card className="flex flex-col justify-between space-y-5">
                <div>
                  <div className="flex items-center gap-2 pb-3 border-b border-[#E2E8F0] dark:border-slate-700">
                    <TrendingUp size={17} className="text-[#159A9C]" />
                    <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">
                      Score Progression
                    </h3>
                  </div>

                  {releasedHistory.length === 0 ? (
                    <div className="py-10 text-center text-[13px] text-[#64748B] dark:text-slate-400">
                      Your score progression will appear here after your first released examination.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#E2E8F0] dark:divide-slate-700 mt-2">
                      {releasedHistory.slice(0, 5).map((att, idx) => (
                        <div key={att.id || idx} className="py-3 flex items-center justify-between text-[13px]">
                          <div>
                            <span className="font-medium text-[#172B4D] dark:text-slate-100 block">
                              Attempt #{releasedHistory.length - idx}
                            </span>
                            <span className="text-[12px] text-[#64748B] dark:text-slate-400">
                              {att.submittedAt ? new Date(att.submittedAt).toLocaleDateString() : 'Recent'} • {att.examType || 'JAMB UTME'}
                            </span>
                          </div>
                          <div className="text-right tabular-nums">
                            <span className="font-semibold text-[#102A43] dark:text-teal-300">
                              {att.totalScore} <span className="text-[11px] font-normal text-[#64748B]">/ {att.maxScore || 400}</span>
                            </span>
                            <span className="block text-[11px] text-[#16A34A] font-medium">
                              {att.percentage}%
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-4 border-t border-[#E2E8F0] dark:border-slate-700">
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={() => setActiveTab('new-exam')}
                    className="w-full"
                  >
                    <Plus size={15} />
                    <span>Start New Examination</span>
                  </Button>
                </div>
              </Card>

            </div>

            {/* Recent Exam Attempts Table */}
            <Card className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0] dark:border-slate-700">
                <div className="flex items-center gap-2">
                  <Clock size={17} className="text-[#159A9C]" />
                  <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">
                    Recent Examination History
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className="text-[13px] text-[#159A9C] hover:underline font-medium flex items-center gap-1"
                >
                  <span>View All ({examHistory.length})</span>
                  <ChevronRight size={14} />
                </button>
              </div>

              {/* Format & Theory Marking Summary Strip (unmarked theory attempts excluded from objective average) */}
            {examHistory.length > 0 && (() => {
              const releasedObj = examHistory.filter(
                (h) => h.resultsReleased !== false && !String(h.examType || '').toLowerCase().includes('theory')
              );
              const objAvg = releasedObj.length > 0
                ? Math.round(releasedObj.reduce((s, h) => s + Number(h.percentage || 0), 0) / releasedObj.length)
                : null;
              const pendingTheory = examHistory.filter((h) => {
                const subScores = Object.values(h.subjectScores || {});
                const hasTheory = subScores.some((sc) => Number(sc?.theoryCount || 0) > 0) ||
                  String(h.examType || '').toLowerCase().includes('theory');
                return hasTheory && (h.theoryMarkingStatus === 'pending' || h.resultsReleased === false);
              });
              const gradedTheory = examHistory.filter((h) => {
                const subScores = Object.values(h.subjectScores || {});
                const hasTheory = subScores.some((sc) => Number(sc?.theoryCount || 0) > 0) ||
                  String(h.examType || '').toLowerCase().includes('theory');
                return hasTheory && h.resultsReleased !== false && h.theoryMarkingStatus !== 'pending';
              });
              return (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">Objective Avg</div>
                    <div className="text-xl font-bold text-[#102A43] dark:text-white mt-0.5">{objAvg !== null ? `${objAvg}%` : '—'}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">Graded Theory</div>
                    <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">{gradedTheory.length}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30">
                    <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 uppercase tracking-wider">Pending Theory Marking</div>
                    <div className="text-xl font-bold text-amber-700 dark:text-amber-300 mt-0.5">{pendingTheory.length}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">Total Attempts</div>
                    <div className="text-xl font-bold text-[#159A9C] mt-0.5">{examHistory.length}</div>
                  </div>
                </div>
              );
            })()}

            {examHistory.length === 0 ? (
                <EmptyState
                  icon={Clock}
                  title="No examinations completed yet"
                  description="Choose an examination above to begin your first practice or mock test."
                />
              ) : (
                <>
                  {/* Mobile Stacked Cards (< 640px) */}
                  <div className="sm:hidden space-y-3">
                    {examHistory.slice(0, 5).map((attempt, index) => {
                      const dateStr = attempt.submittedAt
                        ? new Date(attempt.submittedAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
                        : 'Recent';
                      const timeStr = attempt.submittedAt
                        ? new Date(attempt.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        : '';
                      const minutes = Math.round((attempt.timeSpentSeconds || 0) / 60);
                      const released = isAttemptReleased(attempt);

                      return (
                        <div
                          key={attempt.id || index}
                          className="p-3.5 rounded-xl border border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-900/60 space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-white dark:bg-slate-800 text-[#102A43] dark:text-slate-200 border border-[#E2E8F0] dark:border-slate-700">
                                {attempt.scheduledExamTitle || attempt.examType || 'JAMB UTME'}
                              </span>
                              <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-1">
                                {dateStr} {timeStr ? `• ${timeStr}` : ''}
                              </p>
                            </div>
                            <div className="text-right">
                              {released ? (
                                <div className="font-mono">
                                  <strong className="text-[#102A43] dark:text-white text-sm font-bold">{attempt.totalScore}</strong>
                                  <span className="text-[#64748B] dark:text-slate-400 text-[11px]"> / {attempt.maxScore || 400}</span>
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D97706]/10 border border-[#D97706]/25 text-[#D97706] dark:text-amber-300 text-[10px] font-semibold">
                                  <Lock size={10} />
                                  Pending
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E2E8F0] dark:border-slate-800 text-[12px]">
                            <div className="flex items-center gap-3 text-[#64748B] dark:text-slate-400">
                              <span>
                                Accuracy:{' '}
                                {released ? (
                                  <strong className={
                                    attempt.percentage >= 70 ? 'text-[#16A34A] dark:text-emerald-400' :
                                    attempt.percentage >= 50 ? 'text-[#D97706] dark:text-amber-400' : 'text-[#DC2626] dark:text-rose-400'
                                  }>
                                    {attempt.percentage}%
                                  </strong>
                                ) : '—'}
                              </span>
                              <span>• {minutes} Mins</span>
                            </div>

                            {released ? (
                              <button
                                type="button"
                                onClick={() => setSelectedReviewAttempt(attempt)}
                                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#159A9C] hover:bg-[#128486] text-white text-xs font-semibold transition inline-flex items-center gap-1.5"
                              >
                                <Eye size={12} />
                                <span>Review</span>
                              </button>
                            ) : (
                              <span className="text-[11px] text-[#D97706] dark:text-amber-400 italic">Awaiting Release</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Tablet & Desktop Table (>= 640px) */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead>
                        <tr className="border-b border-[#E2E8F0] dark:border-slate-700 text-[12px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                          <th className="py-2.5 px-3">Date & Time</th>
                          <th className="py-2.5 px-3">Category</th>
                          <th className="py-2.5 px-3">Aggregate Score</th>
                          <th className="py-2.5 px-3">Accuracy</th>
                          <th className="py-2.5 px-3">Time Spent</th>
                          <th className="py-2.5 px-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800/60 font-mono">
                        {examHistory.slice(0, 5).map((attempt, index) => {
                          const dateStr = attempt.submittedAt 
                            ? new Date(attempt.submittedAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
                            : 'Recent';
                          const timeStr = attempt.submittedAt
                            ? new Date(attempt.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                            : '';
                          const minutes = Math.round((attempt.timeSpentSeconds || 0) / 60);
                          const released = isAttemptReleased(attempt);

                          return (
                            <tr key={attempt.id || index} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40 transition">
                              <td className="py-3 px-3 text-[#172B4D] dark:text-slate-300 font-sans">
                                <span className="font-semibold block">{dateStr}</span>
                                <span className="text-[11px] text-[#64748B] dark:text-slate-500 font-mono">{timeStr}</span>
                              </td>
                              <td className="py-3 px-3 font-sans">
                                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#F1F5F9] text-[#102A43] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                                  {attempt.scheduledExamTitle || attempt.examType || 'JAMB UTME'}
                                </span>
                              </td>
                              <td className="py-3 px-3">
                                {released ? (
                                  <>
                                    <strong className="text-[#102A43] dark:text-white text-sm font-bold">{attempt.totalScore}</strong>
                                    <span className="text-[#64748B] dark:text-slate-400 text-[11px]"> / {attempt.maxScore || 400}</span>
                                  </>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D97706]/10 border border-[#D97706]/25 text-[#D97706] dark:text-amber-400 text-[11px] font-sans font-semibold">
                                    <Lock size={10} />
                                    Pending Approval
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-3 font-sans">
                                {released ? (
                                  <span className={`font-bold ${
                                    attempt.percentage >= 70 ? 'text-[#16A34A] dark:text-emerald-400' :
                                    attempt.percentage >= 50 ? 'text-[#D97706] dark:text-amber-400' : 'text-[#DC2626] dark:text-rose-400'
                                  }`}>
                                    {attempt.percentage}%
                                  </span>
                                ) : (
                                  <span className="text-[#64748B] dark:text-slate-500">—</span>
                                )}
                              </td>
                              <td className="py-3 px-3 text-[#64748B] dark:text-slate-400 font-sans">
                                {minutes} Mins
                              </td>
                              <td className="py-3 px-3 text-right font-sans">
                                {released ? (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedReviewAttempt(attempt)}
                                    className="px-3 py-1.5 rounded-lg bg-[#159A9C]/10 hover:bg-[#159A9C] text-[#159A9C] hover:text-white border border-[#159A9C]/30 text-xs font-semibold transition inline-flex items-center gap-1.5"
                                  >
                                    <Eye size={12} />
                                    <span>Review Questions</span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-[#D97706] dark:text-amber-400/80 italic">Awaiting Admin Release</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>

          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 1B: MY LEARNING INSIGHTS (PrepCBT Learning Intelligence Engine)       */}
        {/* ========================================================================= */}
        {activeTab === 'insights' && (
          <div className="space-y-6">
            <div className="border-b border-[#E2E8F0] dark:border-slate-800 pb-4">
              <h2 className="text-[20px] sm:text-[22px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
                My Learning Insights
              </h2>
              <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
                Personalised topic strengths, learning gaps, historical improvement tracking, and focused practice recommendations.
              </p>
            </div>
            <LearningInsightsPanel
              profile={computeCandidateLearningProfile(student, releasedHistory, getQuestionBank())}
              onStartFocusedPractice={async ({ subjectId, topic }) => {
                if (isLaunchingPracticeRef.current) return;
                isLaunchingPracticeRef.current = true;
                setIsStartingPractice(true);
                setLaunchError('');
                try {
                  const { data: sessData } = await supabase.auth.getSession();
                  if (!sessData?.session?.user) {
                    setLaunchError('Your session has expired. Please sign in again to start focused practice.');
                    return;
                  }
                  const rpcRes = await startPracticeAttemptViaRpc({
                    candidateId: liveStudent.id,
                    examType: 'LIE Focused Practice',
                    subjects: [subjectId],
                    questionFormat: 'objective',
                    institutionId: liveStudent.candidateType === 'institutional'
                      ? (activeWorkspace !== 'independent' ? activeWorkspace : liveStudent.institutionId || null)
                      : null,
                    isLiePractice: true,
                    lieTopic: topic
                  });
                  if (!rpcRes.success || !rpcRes.attemptId || !Array.isArray(rpcRes.questionsBySubject?.[subjectId]) || rpcRes.questionsBySubject[subjectId].length === 0) {
                    setLaunchError(rpcRes.error?.message || 'Focused practice service is temporarily unavailable. Please try again shortly.');
                    return;
                  }
                  onStartExam({
                    attemptId: rpcRes.attemptId,
                    examType: 'LIE Focused Practice',
                    candidateName: student.fullName,
                    candidateReg: student.username,
                    candidateId: student.id,
                    candidateEmail: student.email || '',
                    category: 'Focused Learning Practice',
                    isCandidateSession: true,
                    candidateType: liveStudent.candidateType || 'independent',
                    institutionId: liveStudent.candidateType === 'institutional' ? (liveStudent.institutionId || null) : null,
                    isSelfRegistered: liveStudent.candidateType !== 'institutional',
                    showImmediateResult: true,
                    isLiePractice: true,
                    lieTopic: topic,
                    subjects: [subjectId],
                    durationMinutes: 0,
                    isUntimed: true,
                    questionsBySubject: rpcRes.questionsBySubject
                  });
                } catch {
                  setLaunchError('Focused practice service is temporarily unavailable. Please try again shortly.');
                } finally {
                  isLaunchingPracticeRef.current = false;
                  setIsStartingPractice(false);
                }
              }}
            />
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: TAKE AN EXAMINATION (Choose any mock, topic drill, or scheduled)    */}
        {/* ========================================================================= */}
        {activeTab === 'new-exam' && (
          <div className="space-y-6">
            
            <div className="border-b border-[#E2E8F0] dark:border-slate-800 pb-4">
              <h2 className="text-[20px] sm:text-[22px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
                Choose Examination Category
              </h2>
              <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
                Select an examination format, choose your subjects, and start testing.
              </p>
            </div>

            {/* 3 Main Choice Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              
              {/* Card 1: JAMB UTME Full Mock */}
              <button
                type="button"
                onClick={() => {
                  setSelectedExamType('JAMB UTME');
                  setIsUntimed(false);
                  setLaunchError('');
                }}
                className={`p-5 rounded-xl border text-left transition-all flex flex-col justify-between ${
                  selectedExamType === 'JAMB UTME'
                    ? 'bg-white dark:bg-slate-800 border-[#159A9C] ring-2 ring-[#159A9C]/25 shadow-sm'
                    : 'bg-white dark:bg-slate-800/80 border-[#E2E8F0] dark:border-slate-700 hover:border-[#CBD5E1]'
                }`}
              >
                <div className="space-y-3">
                  <div className="w-10 h-10 rounded-lg bg-[#102A43]/8 dark:bg-slate-700 text-[#102A43] dark:text-teal-300 flex items-center justify-center">
                    <GraduationCap size={20} />
                  </div>
                  <div>
                    <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">JAMB UTME Mock</h3>
                    <p className="text-[13px] text-[#64748B] dark:text-slate-400 leading-relaxed mt-1">
                      60 English &amp; 40 questions per other subject (1–4 subjects). Duration scales automatically.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-[#159A9C] font-medium">
                    <span>1–4 Subjects</span>
                    <span>•</span>
                    <span>30 Mins / Subject</span>
                  </div>
                </div>

                <div className="pt-4 mt-4 border-t border-[#E2E8F0] dark:border-slate-700 w-full">
                  <span className={`text-[12px] font-semibold flex items-center gap-1 ${
                    selectedExamType === 'JAMB UTME' ? 'text-[#159A9C]' : 'text-[#64748B] dark:text-slate-400'
                  }`}>
                    {selectedExamType === 'JAMB UTME' ? 'Selected Category' : 'Select Category'}
                    <ChevronRight size={14} />
                  </span>
                </div>
              </button>

              {/* Card 2: WASSCE / WAEC Standard Mock */}
              <button
                type="button"
                onClick={() => {
                  setSelectedExamType('WASSCE');
                  setLaunchError('');
                }}
                className={`p-5 rounded-xl border text-left transition-all flex flex-col justify-between ${
                  selectedExamType === 'WASSCE'
                    ? 'bg-white dark:bg-slate-800 border-[#159A9C] ring-2 ring-[#159A9C]/25 shadow-sm'
                    : 'bg-white dark:bg-slate-800/80 border-[#E2E8F0] dark:border-slate-700 hover:border-[#CBD5E1]'
                }`}
              >
                <div className="space-y-3">
                  <div className="w-10 h-10 rounded-lg bg-[#16A34A]/10 text-[#16A34A] flex items-center justify-center">
                    <Award size={20} />
                  </div>
                  <div>
                    <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">WASSCE / WAEC Mock</h3>
                    <p className="text-[13px] text-[#64748B] dark:text-slate-400 leading-relaxed mt-1">
                      Practice Objective (MCQ), Theory / Essay, or Both papers together for your selected subjects.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-[#16A34A] font-medium">
                    <span>Obj, Theory or Both</span>
                    <span>•</span>
                    <span>Timed / Untimed</span>
                  </div>
                </div>

                <div className="pt-4 mt-4 border-t border-[#E2E8F0] dark:border-slate-700 w-full">
                  <span className={`text-[12px] font-semibold flex items-center gap-1 ${
                    selectedExamType === 'WASSCE' ? 'text-[#159A9C]' : 'text-[#64748B] dark:text-slate-400'
                  }`}>
                    {selectedExamType === 'WASSCE' ? 'Selected Category' : 'Select Category'}
                    <ChevronRight size={14} />
                  </span>
                </div>
              </button>

              {/* Card 3: Untimed Random Subject & Topic Practice */}
              <button
                type="button"
                onClick={() => {
                  setSelectedExamType('Topic Practice');
                  setIsUntimed(true);
                  setLaunchError('');
                }}
                className={`p-5 rounded-xl border text-left transition-all flex flex-col justify-between ${
                  selectedExamType === 'Topic Practice'
                    ? 'bg-white dark:bg-slate-800 border-[#159A9C] ring-2 ring-[#159A9C]/25 shadow-sm'
                    : 'bg-white dark:bg-slate-800/80 border-[#E2E8F0] dark:border-slate-700 hover:border-[#CBD5E1]'
                }`}
              >
                <div className="space-y-3">
                  <div className="w-10 h-10 rounded-lg bg-[#F28C28]/10 text-[#F28C28] flex items-center justify-center">
                    <Layers size={20} />
                  </div>
                  <div>
                    <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">Free Random Practice</h3>
                    <p className="text-[13px] text-[#64748B] dark:text-slate-400 leading-relaxed mt-1">
                      Practice Objective (MCQ), Theory / Essay, or mixed questions with optional topic filtering.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-[#D97706] font-medium">
                    <span>Objective or Theory</span>
                    <span>•</span>
                    <span>Untimed by Default</span>
                  </div>
                </div>

                <div className="pt-4 mt-4 border-t border-[#E2E8F0] dark:border-slate-700 w-full">
                  <span className={`text-[12px] font-semibold flex items-center gap-1 ${
                    selectedExamType === 'Topic Practice' ? 'text-[#159A9C]' : 'text-[#64748B] dark:text-slate-400'
                  }`}>
                    {selectedExamType === 'Topic Practice' ? 'Selected Category' : 'Select Category'}
                    <ChevronRight size={14} />
                  </span>
                </div>
              </button>

            </div>

            {/* Subject Configuration Card */}
            <Card className="space-y-6">
              
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0] dark:border-slate-700">
                <div>
                  <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">
                    Select Examination Subjects
                  </h3>
                  <p className="text-[13px] text-[#64748B] dark:text-slate-400">
                    {selectedExamType === 'JAMB UTME' 
                      ? 'Pick 1 to 4 subjects. 60 random questions for English, 40 for each other subject.'
                      : 'Choose 1 to 4 subjects (up to 60 English / 40 other subjects randomly selected).'}
                  </p>
                </div>

                {/* Preset Combinations Dropdown */}
                <div className="flex items-center gap-2">
                  <label htmlFor="subject-preset-select" className="text-[12px] font-medium text-[#64748B] dark:text-slate-400">
                    Presets:
                  </label>
                  <select
                    id="subject-preset-select"
                    onChange={(e) => {
                      const idx = Number(e.target.value);
                      if (idx >= 0 && SUBJECT_PRESETS[idx]) {
                        setSelectedSubjects(SUBJECT_PRESETS[idx].subjects);
                      }
                    }}
                    className="h-9 px-3 bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 rounded-lg text-[#172B4D] dark:text-white text-xs focus:outline-none focus:border-[#159A9C]"
                  >
                    <option value="-1">Custom Selection</option>
                    {SUBJECT_PRESETS.map((p, i) => (
                      <option key={i} value={i}>{p.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Subject Pills Selection */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                {allSubjects.map(sub => {
                  const isSelected = selectedSubjects.includes(sub.id);

                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        setLaunchError('');
                        if (isSelected) {
                          if (selectedSubjects.length <= 1) return;
                          setSelectedSubjects(selectedSubjects.filter(id => id !== sub.id));
                        } else {
                          if (selectedSubjects.length >= 4) {
                            setSelectedSubjects([...selectedSubjects.slice(0, 3), sub.id]);
                            return;
                          }
                          setSelectedSubjects([...selectedSubjects, sub.id]);
                        }
                      }}
                      aria-pressed={isSelected}
                      className={`p-3.5 rounded-xl border text-left transition-colors flex items-center justify-between gap-2 ${
                        isSelected
                          ? 'bg-[#159A9C]/10 border-[#159A9C] text-[#102A43] dark:bg-teal-950/40 dark:text-white'
                          : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B] hover:border-[#CBD5E1] hover:text-[#172B4D] dark:bg-slate-900 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[13px] truncate">{sub.name}</div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {selectedExamType === 'WASSCE'
                            ? (wassceFormat === 'theory'
                                ? 'Up to 20 Theory'
                                : wassceFormat === 'both'
                                  ? '50 Obj + Theory'
                                  : '50 Questions')
                            : (selectedExamType === 'Topic Practice' && wassceFormat === 'theory'
                                ? 'Up to 20 Theory'
                                : sub.id === 'english' ? '60 Questions' : '40 Questions')}
                        </div>
                      </div>
                      {isSelected && (
                        <Check size={16} className="text-[#159A9C] shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Topic Filter for Topic Practice */}
              {selectedExamType === 'Topic Practice' && (
                <div className="p-4 rounded-2xl bg-slate-950 border border-indigo-500/30 space-y-3">
                  <div className="flex items-center gap-2 text-indigo-300 font-bold text-xs">
                    <Filter size={14} className="text-indigo-400" />
                    <span>Select Specific Topics to Practice</span>
                  </div>
                  <div className="space-y-3">
                    {selectedSubjects.map(subId => {
                      const sub = allSubjects.find(s => s.id === subId);
                      const topics = getAvailableTopicsForSubject(subId, { excludeMockOnly: true });
                      const currentSelected = selectedTopics[subId] || [];

                      return (
                        <div key={subId} className="space-y-1.5 p-3 rounded-xl bg-slate-900 border border-slate-800">
                          <span className="text-xs font-bold text-slate-200 block">{sub?.name || subId} Topics:</span>
                          {topics.length === 0 ? (
                            <span className="text-[11px] text-slate-500 italic">No specific topic tags set; all questions will be included.</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {topics.map(t => {
                                const isChecked = currentSelected.includes(t.name);
                                return (
                                  <button
                                    key={t.name}
                                    type="button"
                                    onClick={() => {
                                      const updated = isChecked 
                                        ? currentSelected.filter(x => x !== t.name)
                                        : [...currentSelected, t.name];
                                      setSelectedTopics(prev => ({ ...prev, [subId]: updated }));
                                    }}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${
                                      isChecked
                                        ? 'bg-indigo-600 text-white border-indigo-500'
                                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                                    }`}
                                  >
                                    {t.name} ({t.count})
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-300">Difficulty Level:</span>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { id: 'all', label: 'All Levels' },
                        { id: 'beginner', label: 'Beginner' },
                        { id: 'intermediate', label: 'Intermediate' },
                        { id: 'advanced', label: 'Advanced' }
                      ].map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPracticeDifficulty(opt.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                            practiceDifficulty === opt.id
                              ? 'bg-sky-600 text-white border-sky-500'
                              : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Question Paper Format Selector (Objective / Theory / Both) + Timing Mode Selector */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 rounded-2xl bg-slate-950/70 border border-slate-800">
                {(selectedExamType === 'WASSCE' || selectedExamType === 'Topic Practice') && (
                  <div className="space-y-2 md:col-span-2">
                    <label className="text-xs font-bold uppercase tracking-wider text-emerald-400 block">
                      {selectedExamType === 'WASSCE' ? 'WASSCE Question Paper Type' : 'Practice Question Format'}
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <button
                        type="button"
                        onClick={() => { setWassceFormat('objective'); setLaunchError(''); }}
                        className={`p-3 rounded-xl border text-left transition ${
                          wassceFormat === 'objective'
                            ? 'bg-emerald-600/20 border-emerald-500 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                    <div className="font-bold text-xs">Objective (MCQ)</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {selectedExamType === 'WASSCE' ? '50 questions per subject' : 'Multiple choice A–D'}
                    </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setWassceFormat('theory'); setLaunchError(''); }}
                        className={`p-3 rounded-xl border text-left transition ${
                          wassceFormat === 'theory'
                            ? 'bg-amber-500/20 border-amber-500 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        <div className="font-bold text-xs">Theory / Essay</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">Written answer booklet</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setWassceFormat('both'); setLaunchError(''); }}
                        className={`p-3 rounded-xl border text-left transition ${
                          wassceFormat === 'both'
                            ? 'bg-sky-500/20 border-sky-500 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        <div className="font-bold text-xs">Both (Obj + Theory)</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">Objective &amp; written sections</div>
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-2 md:col-span-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-sky-400 block">
                    Exam Timing Mode
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setIsUntimed(false)}
                      className={`p-3 rounded-xl border text-left transition ${
                        !isUntimed
                          ? 'bg-sky-600/20 border-sky-500 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      <div className="font-bold text-xs">Timed ({computedDuration} Mins)</div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        Auto-scaled for {selectedSubjects.length} subject{selectedSubjects.length > 1 ? 's' : ''}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsUntimed(true)}
                      className={`p-3 rounded-xl border text-left transition ${
                        isUntimed
                          ? 'bg-indigo-600/20 border-indigo-500 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      <div className="font-bold text-xs">Untimed Practice</div>
                      <div className="text-[10px] text-slate-400 mt-0.5">No countdown timer</div>
                    </button>
                  </div>
                </div>
              </div>

              {launchError && (
                <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{launchError}</span>
                </div>
              )}

              {/* Start Button */}
              <div className="pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t border-[#E2E8F0] dark:border-slate-700">
                <div className="text-[13px] text-[#64748B] dark:text-slate-400">
                  Selected: <strong className="text-[#172B4D] dark:text-white">{selectedExamType}{(selectedExamType === 'WASSCE' || selectedExamType === 'Topic Practice') ? ` (${wassceFormat === 'theory' ? 'Theory' : wassceFormat === 'both' ? 'Obj + Theory' : 'Objective'})` : ''}</strong> •{' '}
                  <strong className="text-[#159A9C]">{selectedSubjects.length} Subject{selectedSubjects.length > 1 ? 's' : ''}</strong> ({isUntimed ? 'Untimed' : `${computedDuration} Mins`})
                </div>

                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  disabled={isStartingPractice}
                  onClick={() => handleLaunchConfiguredExam()}
                  className="w-full sm:w-auto"
                >
                  <Play size={16} />
                  <span>{isStartingPractice ? 'Starting Examination...' : 'Start Examination'}</span>
                  <ArrowRight size={16} />
                </Button>
              </div>

            </Card>

          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 3: MY EXAM HISTORY & COMPREHENSIVE RECORDS LOG                       */}
        {/* ========================================================================= */}
        {activeTab === 'history' && (
          <div className="space-y-6">
            <div className="border-b border-[#E2E8F0] dark:border-slate-800 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-[20px] sm:text-[22px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
                  Examination History
                </h2>
                <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
                  View your completed examinations, scores, accuracy, and question-by-question reviews where released.
                </p>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setActiveTab('new-exam')}
                className="self-start sm:self-auto"
              >
                <Plus size={14} />
                <span>Take Another Exam</span>
              </Button>
            </div>

            {/* Format & Theory Marking Summary Strip (unmarked theory attempts excluded from objective average) */}
            {examHistory.length > 0 && (() => {
              const releasedObj = examHistory.filter(
                (h) => h.resultsReleased !== false && !String(h.examType || '').toLowerCase().includes('theory')
              );
              const objAvg = releasedObj.length > 0
                ? Math.round(releasedObj.reduce((s, h) => s + Number(h.percentage || 0), 0) / releasedObj.length)
                : null;
              const pendingTheory = examHistory.filter((h) => {
                const subScores = Object.values(h.subjectScores || {});
                const hasTheory = subScores.some((sc) => Number(sc?.theoryCount || 0) > 0) ||
                  String(h.examType || '').toLowerCase().includes('theory');
                return hasTheory && (h.theoryMarkingStatus === 'pending' || h.resultsReleased === false);
              });
              const gradedTheory = examHistory.filter((h) => {
                const subScores = Object.values(h.subjectScores || {});
                const hasTheory = subScores.some((sc) => Number(sc?.theoryCount || 0) > 0) ||
                  String(h.examType || '').toLowerCase().includes('theory');
                return hasTheory && h.resultsReleased !== false && h.theoryMarkingStatus !== 'pending';
              });
              return (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">Objective Avg</div>
                    <div className="text-xl font-bold text-[#102A43] dark:text-white mt-0.5">{objAvg !== null ? `${objAvg}%` : '—'}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">Graded Theory</div>
                    <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">{gradedTheory.length}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30">
                    <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 uppercase tracking-wider">Pending Theory Marking</div>
                    <div className="text-xl font-bold text-amber-700 dark:text-amber-300 mt-0.5">{pendingTheory.length}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">Total Attempts</div>
                    <div className="text-xl font-bold text-[#159A9C] mt-0.5">{examHistory.length}</div>
                  </div>
                </div>
              );
            })()}

            {examHistory.length === 0 ? (
              <EmptyState
                icon={Clock}
                title="No examination records found"
                description="You haven't completed any examinations on this account yet. Choose an examination to get started."
                action={
                  <Button type="button" variant="primary" onClick={() => setActiveTab('new-exam')}>
                    Choose an Examination
                  </Button>
                }
              />
            ) : (
              <div className="space-y-4">
                {examHistory.map((att, index) => {
                  const dateStr = att.submittedAt 
                    ? new Date(att.submittedAt).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
                    : 'Recent';
                  const timeStr = att.submittedAt
                    ? new Date(att.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : '';
                  const minutes = Math.round((att.timeSpentSeconds || 0) / 60);
                  const released = isAttemptReleased(att);

                  return (
                    <Card key={att.id || index} padding="p-5" className="space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E2E8F0] dark:border-slate-700">
                        <div className="flex items-center gap-3.5">
                          <div className={`w-12 h-12 rounded-xl flex items-center justify-center font-bold text-sm shrink-0 ${
                            !released ? 'bg-[#D97706]/10 text-[#D97706]' :
                            att.percentage >= 70 ? 'bg-[#16A34A]/10 text-[#16A34A]' :
                            att.percentage >= 50 ? 'bg-[#D97706]/10 text-[#D97706]' :
                            'bg-[#DC2626]/10 text-[#DC2626]'
                          }`}>
                            {released ? `${att.percentage}%` : <Lock size={18} />}
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="font-semibold text-[#172B4D] dark:text-white text-[15px]">
                                {att.scheduledExamTitle || att.examType || 'JAMB UTME Mock'} — Attempt #{examHistory.length - index}
                              </h4>
                              <StatusBadge variant={released ? 'success' : 'warning'}>
                                {released ? 'Released' : 'Pending Approval'}
                              </StatusBadge>
                            </div>
                            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
                              {dateStr}{timeStr ? ` at ${timeStr}` : ''} • Time spent: {minutes} mins
                            </p>
                          </div>
                        </div>

                        <div className="text-left sm:text-right">
                          <span className="text-[11px] text-[#64748B] dark:text-slate-400 uppercase font-medium block">
                            Score
                          </span>
                          {released ? (
                            <strong className="text-lg font-bold text-[#102A43] dark:text-teal-300 tabular-nums">
                              {att.totalScore} <span className="text-xs font-normal text-[#64748B]">/ {att.maxScore || 400}</span>
                            </strong>
                          ) : (
                            <span className="text-xs font-semibold text-[#D97706]">Withheld until approved</span>
                          )}
                        </div>
                      </div>

                      {released && att.subjectScores && Object.keys(att.subjectScores).length > 0 && (
                        <div className="flex flex-wrap gap-2 text-[12px]">
                          {Object.entries(att.subjectScores).map(([subId, sc]) => (
                            <span 
                              key={subId}
                              className="px-2.5 py-1 rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 text-[#172B4D] dark:text-slate-300 flex items-center gap-1.5"
                            >
                              <span className="font-medium capitalize">{allSubjects.find(s => s.id === subId)?.name || subId}:</span>
                              <strong className="font-mono text-[#102A43] dark:text-teal-300">{sc.correct}/{sc.total}</strong>
                              <span className="text-[11px] text-[#64748B]">({sc.score || 0} pts)</span>
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-3 pt-1">
                        {released ? (
                          <Button
                            type="button"
                            variant="teal"
                            size="sm"
                            onClick={() => setSelectedReviewAttempt(att)}
                          >
                            <Eye size={14} />
                            <span>Review Questions &amp; Explanations</span>
                          </Button>
                        ) : (
                          <span className="text-[12px] text-[#D97706] flex items-center gap-1.5 font-medium">
                            <Lock size={13} />
                            <span>Submitted successfully. Results unlock after administrator approval.</span>
                          </span>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 4: SCHEDULED INSTITUTIONAL MOCKS                                      */}
        {/* ========================================================================= */}
        {activeTab === 'scheduled' && (
          <div className="space-y-6">
            <div className="border-b border-[#E2E8F0] dark:border-slate-800 pb-4">
              <h2 className="text-[20px] sm:text-[22px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
                Scheduled Mock Examinations
              </h2>
              <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
                Official institutional mock examinations scheduled by your administrator.
              </p>
            </div>

            {launchError && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle size={16} className="shrink-0" />
                <span>{launchError}</span>
              </div>
            )}

            {visibleScheduledExams.length === 0 ? (
              <EmptyState
                icon={Calendar}
                title="No scheduled mock examinations available"
                description="There are no active or upcoming scheduled mocks right now. You can take an on-demand examination instead."
                action={
                  <Button type="button" variant="primary" onClick={() => setActiveTab('new-exam')}>
                    Choose an On-Demand Examination
                  </Button>
                }
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {visibleScheduledExams.map(exam => {
                  const now = new Date();
                  const start = new Date(exam.startsAt);
                  const end = new Date(exam.endsAt);
                  const isOpen = now >= start && now <= end;
                  const isUpcoming = now < start;

                  const completedAttempt = examHistory.find(att => att.scheduledExamId === exam.id);
                  const isCompleted = Boolean(completedAttempt);
                  const isCompletedReleased = isCompleted && isAttemptReleased(completedAttempt);

                  return (
                    <Card key={exam.id} className="flex flex-col justify-between space-y-4">
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <StatusBadge variant="navy" showIcon={false}>
                            Batch {exam.batch || 'General'}
                          </StatusBadge>
                          <StatusBadge
                            variant={
                              isCompleted
                                ? isCompletedReleased
                                  ? 'success'
                                  : 'warning'
                                : isOpen
                                ? 'success'
                                : isUpcoming
                                ? 'teal'
                                : 'neutral'
                            }
                          >
                            {isCompleted
                              ? isCompletedReleased
                                ? 'Completed'
                                : 'Submitted • Pending Release'
                              : isOpen
                              ? 'Open Now'
                              : isUpcoming
                              ? 'Upcoming'
                              : 'Expired'}
                          </StatusBadge>
                        </div>

                        <div>
                          <h3 className="text-[16px] font-semibold text-[#172B4D] dark:text-white">{exam.title}</h3>
                          <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
                            {exam.examType || 'JAMB UTME'} • Duration: {exam.durationMinutes || 120} minutes
                          </p>
                        </div>

                        <div className="p-3 rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 space-y-1.5 text-[12px]">
                          <div className="flex justify-between text-[#64748B] dark:text-slate-400">
                            <span>Opens:</span>
                            <strong className="text-[#172B4D] dark:text-slate-200 font-mono">
                              {start.toLocaleDateString()} {start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </strong>
                          </div>
                          <div className="flex justify-between text-[#64748B] dark:text-slate-400">
                            <span>Closes:</span>
                            <strong className="text-[#172B4D] dark:text-slate-200 font-mono">
                              {end.toLocaleDateString()} {end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </strong>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {(exam.subjectIds || []).map(sId => (
                            <span key={sId} className="px-2.5 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 text-[#172B4D] dark:text-slate-300 text-[11px] font-medium capitalize">
                              {allSubjects.find(s => s.id === sId)?.name || sId}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="pt-4 border-t border-[#E2E8F0] dark:border-slate-700">
                        {isCompleted ? (
                          isCompletedReleased ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="md"
                              onClick={() => setSelectedReviewAttempt(completedAttempt)}
                              className="w-full"
                            >
                              <Eye size={14} />
                              <span>View Released Result ({completedAttempt.totalScore}/{completedAttempt.maxScore || 400})</span>
                            </Button>
                          ) : (
                            <p className="text-center py-1.5 text-[12px] text-[#D97706] font-medium">
                              Submitted — awaiting administrator score release.
                            </p>
                          )
                        ) : isOpen ? (
                          <Button
                            type="button"
                            variant="teal"
                            size="md"
                            onClick={() => handleLaunchScheduledExam(exam)}
                            className="w-full"
                          >
                            <Play size={14} />
                            <span>Start Scheduled Examination</span>
                          </Button>
                        ) : isUpcoming ? (
                          <p className="text-center py-1.5 text-[12px] text-[#159A9C] font-medium">
                            Scheduled — please wait until the opening window.
                          </p>
                        ) : (
                          <p className="text-center py-1.5 text-[12px] text-[#64748B]">
                            This examination window has expired.
                          </p>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )}

      </main>

      {/* Review Past Attempt Modal */}
      {selectedReviewAttempt && (
        <StudentResultReviewModal
          candidate={{
            ...liveStudent,
            examResult: selectedReviewAttempt
          }}
          onClose={() => setSelectedReviewAttempt(null)}
        />
      )}

      {/* Join a School Modal (Existing Independent Candidate Linking) */}
      {showJoinSchoolModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <Card className="w-full max-w-md space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0] dark:border-slate-800">
              <h3 className="text-base font-bold text-[#102A43] dark:text-white flex items-center gap-2">
                <Building2 size={17} className="text-[#159A9C]" />
                <span>Join a School</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowJoinSchoolModal(false)}
                className="text-xs text-[#64748B] hover:text-[#172B4D]"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              Enter a <strong>School Registration Code</strong> (e.g. <code>SCH-XXXXXX</code>) or an <strong>Invitation Token</strong> to link this PrepCBT account to your school without creating a duplicate account.
            </p>
            {joinError && (
              <div className="p-2.5 rounded-lg bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] text-xs">{joinError}</div>
            )}
            {joinSuccess && (
              <div className="p-2.5 rounded-lg bg-[#16A34A]/10 border border-[#16A34A]/25 text-[#16A34A] text-xs font-semibold">{joinSuccess}</div>
            )}
            <input
              type="text"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value)}
              placeholder="School Code or Invitation Token..."
              className="w-full px-3 py-2 rounded-lg text-sm font-mono border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setShowJoinSchoolModal(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="teal"
                size="sm"
                onClick={async () => {
                  setJoinError('');
                  setJoinSuccess('');
                  const raw = joinCodeInput.trim();
                  if (!raw) {
                    setJoinError('Please enter a code or token.');
                    return;
                  }
                  if (raw.toUpperCase().startsWith('SCH-')) {
                    const codeRes = await validateSchoolCode(raw);
                    if (!codeRes.valid) {
                      setJoinError(codeRes.reason || 'Invalid school code.');
                      return;
                    }
                    try {
                      await consumeSchoolCodeRegistration({ codeInfo: codeRes, existingCandidate: student });
                      const updated = getEnrolmentsForCandidate(student.id);
                      setEnrolments(updated);
                      setActiveWorkspace(codeRes.institutionId);
                      setJoinSuccess(`Joined ${codeRes.institutionName}! Your independent history is preserved.`);
                    } catch (err) {
                      setJoinError(err.message);
                    }
                  } else {
                    const invRes = await verifyInvitationToken(raw);
                    if (!invRes.valid) {
                      setJoinError(invRes.reason || 'Invalid invitation token.');
                      return;
                    }
                    try {
                      await acceptCandidateInvitation({ invitationInfo: invRes, existingCandidate: student });
                      const updated = getEnrolmentsForCandidate(student.id);
                      setEnrolments(updated);
                      setActiveWorkspace(invRes.institutionId);
                      setJoinSuccess(`Accepted invitation from ${invRes.institutionName}!`);
                    } catch (err) {
                      setJoinError(err.message);
                    }
                  }
                }}
              >
                Link School Account
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Official Candidate Docket Slip Modal */}
      {showSlipModal && (
        <CandidateExamSlipModal
          candidate={student}
          onClose={() => setShowSlipModal(false)}
        />
      )}

      {/* Required First-Login Temporary Password Change Modal */}
      {mustChangePw && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4">
          <Card padding="p-6" className="w-full max-w-md space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#F28C28]/15 text-[#F28C28] flex items-center justify-center shrink-0">
                <Lock size={18} />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                  Set Your New Password
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
                  You signed in with a temporary school passcode. Please set a private, strong password to continue to your dashboard.
                </p>
              </div>
            </div>

            {pwChangeErr && (
              <div className="p-2.5 rounded-lg bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] dark:text-rose-300 text-xs">
                {pwChangeErr}
              </div>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setPwChangeErr('');
                if (!isStrongPassword(newPwInput)) {
                  setPwChangeErr('Password must be at least 8 characters and include letters, numbers, and a special character (e.g. !@#$%&*?).');
                  return;
                }
                if (newPwInput !== confirmPwInput) {
                  setPwChangeErr('Passwords do not match.');
                  return;
                }
                setIsSavingPw(true);
                const res = await completeSchoolFirstLoginPasswordChange(newPwInput.trim());
                setIsSavingPw(false);
                if (!res.success) {
                  setPwChangeErr(res.error || 'Could not update password.');
                  return;
                }
                const updated = updateCandidate(student.id, {
                  mustChangePassword: false,
                  credentialStatus: 'active',
                  password: '[AUTH_MANAGED]'
                });
                if (updated) {
                  setActiveStudentSession(updated);
                }
                setMustChangePw(false);
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-semibold text-[#172B4D] dark:text-slate-200 mb-1">
                  New Password
                </label>
                <input
                  type="password"
                  required
                  value={newPwInput}
                  onChange={(e) => setNewPwInput(e.target.value)}
                  placeholder="Min. 8 chars (letters, numbers & symbol)"
                  className="w-full px-3 py-2 rounded-lg text-sm border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B4D] dark:text-slate-200 mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  required
                  value={confirmPwInput}
                  onChange={(e) => setConfirmPwInput(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="w-full px-3 py-2 rounded-lg text-sm border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
                />
              </div>
              <Button type="submit" variant="teal" size="lg" loading={isSavingPw} className="w-full">
                Save Password & Enter Dashboard
              </Button>
            </form>
          </Card>
        </div>
      )}

      {/* Hall Access PIN Modal for School-Only Venue-Proctored Exams */}
      {hallPinPromptExam && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <Card className="w-full max-w-md p-6 space-y-4 shadow-2xl border border-slate-200 dark:border-slate-700">
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-[#102A43] dark:text-white">
                School Exam Hall Verification
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Enter the 6-digit Hall Access PIN announced by your school exam supervisor to unlock{' '}
                <strong className="text-[#102A43] dark:text-white">{hallPinPromptExam.title}</strong>.
              </p>
            </div>
            {hallPinError && (
              <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-600 dark:text-rose-400">
                {hallPinError}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!hallPinInput.trim()) {
                  setHallPinError('Please enter the Hall Access PIN.');
                  return;
                }
                handleLaunchScheduledExam(hallPinPromptExam, hallPinInput.trim());
              }}
              className="space-y-3"
            >
              <input
                type="text"
                autoFocus
                maxLength={12}
                value={hallPinInput}
                onChange={(e) => setHallPinInput(e.target.value)}
                placeholder="Enter Hall Access PIN"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-center font-mono text-lg font-bold tracking-widest text-[#102A43] dark:text-white"
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setHallPinPromptExam(null);
                    setHallPinError('');
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="teal" loading={isStartingPractice}>
                  Verify &amp; Start Exam
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

    </div>
  );
}
