import React, { useState, useEffect } from 'react';
import { 
  Calendar, Clock, Key, Plus, Users, Award, 
  Trash2, Eye, Copy, CheckCircle2, AlertTriangle, 
  Sparkles, Check, X, FileText, ChevronRight, Play, BookOpen, Layers, Filter, Search,
  Trophy, Lock, Unlock, ShieldCheck, Edit3, RefreshCw
} from 'lucide-react';
import MathText from './MathText';
import { 
  getScheduledExams, saveScheduledExamAuthoritatively,
  deleteScheduledExam, getQuestionBank, resolveLiveScheduledExamQuestions,
  releaseExamMockQuestionsToGeneralBank, autoReleaseExpiredMockQuestions,
  syncFromSupabase, getAllSubjects, approveScheduledExamResults, getCandidates 
} from '../utils/storage';
import { logAdminAction } from '../utils/auditLog';
import { fetchCandidates, fetchExamHistory, fetchQuestions, releaseExamResultsViaRpc, setScheduledExamProctoringViaRpc } from '../services/supabaseService';
import { getActiveInstitution } from '../services/tenantService';
import TheoryGradingModal from './TheoryGradingModal';
import { SUBJECTS } from '../data/questions';
import { getTargetQuestionCountForSubject, DEFAULT_MOCK_QUESTION_COUNTS } from '../data/defaultSettings';

export default function ExamScheduler({ onDirectLaunchExam }) {
  const [exams, setExams] = useState(() => getScheduledExams());
  const [allSubjects, setAllSubjects] = useState(() => getAllSubjects());
  const [isCreatorOpen, setIsCreatorOpen] = useState(false);
  const [editingExamId, setEditingExamId] = useState(null);
  const [viewingSubmissionsExam, setViewingSubmissionsExam] = useState(null);
  const [gradingSubmission, setGradingSubmission] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);

  // Form State
  const [title, setTitle] = useState('');
  const [examType, setExamType] = useState('jamb');
  const [accessCode, setAccessCode] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [selectedSubjects, setSelectedSubjects] = useState(['english', 'mathematics', 'physics', 'chemistry']);
  const [questionSelectionMode, setQuestionSelectionMode] = useState('jamb_standard'); // 'jamb_standard' | 'topic_filter' | 'manual_pick' | 'all'
  const [subjectQuestionCounts, setSubjectQuestionCounts] = useState({
    english: 60,
    defaultOther: 40
  });
  const [selectedTopics, setSelectedTopics] = useState({}); // { [subId]: string[] }
  const [selectedQuestionIds, setSelectedQuestionIds] = useState({}); // { [subId]: string[] }
  const [pickerSubject, setPickerSubject] = useState('english');
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerTopicFilter, setPickerTopicFilter] = useState('all');
  const [pickerVisibilityFilter, setPickerVisibilityFilter] = useState('all'); // 'all' | 'mockOnly' | 'general'
  const [autoReleaseQuestionsAfterEnd, setAutoReleaseQuestionsAfterEnd] = useState(false);
  const [markingMode, setMarkingMode] = useState('per_question'); // 'per_question' | 'scaled_100'
  const [wasscePaperFormat, setWasscePaperFormat] = useState('both'); // 'objective' | 'theory' | 'both'
  const [requireVenueCheckin, setRequireVenueCheckin] = useState(true);
  const [requireHallPin, setRequireHallPin] = useState(true);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    loadExams();
    initDefaultDates();
    setAllSubjects(getAllSubjects());
  }, []);

  const mergeExamHistorySubmissions = (examList, historyList, candidateList = []) => {
    const candById = new Map();
    (Array.isArray(candidateList) ? candidateList : []).forEach((c) => {
      if (c?.id) candById.set(c.id, c);
    });

    const byExamId = new Map();
    (Array.isArray(historyList) ? historyList : []).forEach((h) => {
      if (!h?.scheduledExamId) return;
      if (!byExamId.has(h.scheduledExamId)) byExamId.set(h.scheduledExamId, []);
      const cand = candById.get(h.candidateId) || null;
      const resolvedName = h.candidateName || cand?.fullName || h.candidateId;
      const resolvedUsername = cand?.username || h.candidateId;
      byExamId.get(h.scheduledExamId).push({
        id: h.id,
        attemptId: h.id,
        candidateRecordId: h.candidateId,
        candidateId: resolvedUsername,
        candidateName: resolvedName,
        fullName: resolvedName,
        username: resolvedUsername,
        totalScore: Number(h.totalScore ?? h.score ?? 0),
        maxScore: Number(h.maxScore ?? 100),
        percentage: Number(h.percentage ?? 0),
        subjectScores: h.subjectScores || {},
        examConfig: h.examConfig || {},
        timeSpentSeconds: Number(h.timeSpentSeconds ?? 0),
        submittedAt: h.submittedAt || h.timestamp,
        resultsReleased: Boolean(h.resultsReleased)
      });
    });

    return (Array.isArray(examList) ? examList : []).map((exam) => {
      const rpcSubs = byExamId.get(exam.id) || [];
      const legacySubs = Array.isArray(exam.submissions) ? exam.submissions : [];
      if (rpcSubs.length === 0) return exam;

      const mergedByCand = new Map();
      legacySubs.forEach((s) => {
        const key = s.candidateRecordId || s.candidateId || s.id;
        if (key) mergedByCand.set(key, s);
      });
      rpcSubs.forEach((s) => {
        const key = s.candidateRecordId || s.candidateId || s.id;
        const prev = mergedByCand.get(key) || {};
        const bestName = (s.candidateName && s.candidateName !== s.candidateRecordId)
          ? s.candidateName
          : (prev.candidateName || prev.fullName || s.candidateName);
        const bestUsername = (s.username && s.username !== s.candidateRecordId)
          ? s.username
          : (prev.username || prev.candidateId || s.username);
        mergedByCand.set(key, {
          ...prev,
          ...s,
          candidateName: bestName,
          fullName: bestName,
          username: bestUsername,
          candidateId: bestUsername
        });
      });
      return { ...exam, submissions: Array.from(mergedByCand.values()) };
    });
  };

  const loadExams = () => {
    autoReleaseExpiredMockQuestions();
    setExams(getScheduledExams());
    setAllSubjects(getAllSubjects());
    Promise.all([
      syncFromSupabase().catch(() => null),
      fetchExamHistory().catch(() => null),
      fetchCandidates().catch(() => null)
    ]).then(([, historyList, remoteCandidates]) => {
      autoReleaseExpiredMockQuestions();
      const baseExams = getScheduledExams();
      const localCands = getCandidates() || [];
      const candList = Array.isArray(remoteCandidates) && remoteCandidates.length > 0
        ? remoteCandidates
        : localCands;
      const mergedExams = mergeExamHistorySubmissions(baseExams, historyList, candList);
      setExams(mergedExams);
      setAllSubjects(getAllSubjects());
      setViewingSubmissionsExam((prev) => (prev ? (mergedExams.find((e) => e.id === prev.id) || prev) : null));
    }).catch(() => {});
  };

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  const generateRandomPin = () => {
    const pin = Math.floor(100000 + Math.random() * 900000).toString();
    setAccessCode(pin);
  };

  const initDefaultDates = () => {
    const now = new Date();
    const startStr = now.toISOString().slice(0, 16);
    const end = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    const endStr = end.toISOString().slice(0, 16);

    setStartsAt(startStr);
    setEndsAt(endStr);
    generateRandomPin();
  };

  const handleOpenCreate = () => {
    setEditingExamId(null);
    setTitle('Statewide UTME Mock - Batch ' + String.fromCharCode(65 + Math.floor(Math.random() * 6)));
    generateRandomPin();
    initDefaultDates();
    setSelectedSubjects(['english', 'mathematics', 'physics', 'chemistry']);
    setSubjectQuestionCounts({
      english: 60,
      defaultOther: 40
    });
    setQuestionSelectionMode('jamb_standard');
    setSelectedTopics({});
    setSelectedQuestionIds({});
    setPickerSubject('english');
    setPickerSearch('');
    setPickerTopicFilter('all');
    setPickerVisibilityFilter('all');
    setAutoReleaseQuestionsAfterEnd(false);
    setMarkingMode('per_question');
    const isSchoolScope = Boolean(getActiveInstitution()?.institutionId);
    setRequireVenueCheckin(isSchoolScope);
    setRequireHallPin(isSchoolScope);
    setFormError('');
    setIsCreatorOpen(true);
  };

  const handleOpenEdit = (exam) => {
    setEditingExamId(exam.id);
    setTitle(exam.title || '');
    setExamType(exam.examType || 'jamb');
    setWasscePaperFormat(exam.questionFormat || 'both');
    setAccessCode(exam.accessCode || '');
    setDurationMinutes(exam.durationMinutes || 120);
    setStartsAt(exam.startsAt ? new Date(exam.startsAt).toISOString().slice(0, 16) : '');
    setEndsAt(exam.endsAt ? new Date(exam.endsAt).toISOString().slice(0, 16) : '');
    const subs = exam.subjectIds || ['english', 'mathematics', 'physics', 'chemistry'];
    setSelectedSubjects(subs);
    setSubjectQuestionCounts(exam.questionCounts || { english: 60, defaultOther: 40 });
    setQuestionSelectionMode(exam.selectionStrategy || 'jamb_standard');
    setSelectedTopics(exam.selectedTopics || {});

    const pickedMap = {};
    Object.entries(exam.questionsBySubject || {}).forEach(([sid, list]) => {
      pickedMap[sid] = (list || []).map(q => q.id).filter(Boolean);
    });
    setSelectedQuestionIds(pickedMap);
    setPickerSubject(subs[0] || 'english');
    setPickerSearch('');
    setPickerTopicFilter('all');
    setPickerVisibilityFilter('all');
    setAutoReleaseQuestionsAfterEnd(Boolean(exam.autoReleaseQuestionsAfterEnd));
    setMarkingMode(exam.markingConfig?.mode === 'scaled' ? 'scaled_100' : 'per_question');
    setRequireVenueCheckin(Boolean(exam.requireVenueCheckin));
    setRequireHallPin(Boolean(exam.requireHallPin));
    setFormError('');
    setIsCreatorOpen(true);
  };

  const handleReleaseExamQuestions = (exam) => {
    const resolved = resolveLiveScheduledExamQuestions(exam);
    const mockCount = Object.values(resolved).reduce(
      (sum, list) => sum + (list || []).filter(q => q?.mockOnly).length,
      0
    );
    if (mockCount === 0) {
      showToast('All questions in this mock are already in the General Question Bank.');
      return;
    }
    if (window.confirm(`Push ${mockCount} Mock-Only question(s) from "${exam.title}" into the General Question Bank so students can practice them?`)) {
      const released = releaseExamMockQuestionsToGeneralBank(exam);
      logAdminAction({
        action: 'release_mock_questions',
        target: exam.title,
        details: `Released ${released} mock-only question(s) to general bank`
      });
      loadExams();
      showToast(`Released ${released} question(s) into the General Question Bank!`);
    }
  };

  const handleSyncExamQuestions = (exam) => {
    const freshQuestions = resolveLiveScheduledExamQuestions(exam);
    updateScheduledExam(exam.id, { questionsBySubject: freshQuestions });
    loadExams();
    showToast(`Refreshed "${exam.title}" with the latest questions from the Question Bank!`);
  };

  const toggleSubject = (subId) => {
    if (examType === 'jamb' && subId === 'english') return;
    if (selectedSubjects.includes(subId)) {
      if (selectedSubjects.length <= 1) return;
      setSelectedSubjects(selectedSubjects.filter(id => id !== subId));
    } else {
      if (examType === 'jamb' && selectedSubjects.length >= 4) {
        setFormError('JAMB exams require exactly 4 subjects.');
        return;
      }
      setSelectedSubjects([...selectedSubjects, subId]);
      setFormError('');
    }
  };

  const handleQuestionCountChange = (subId, count) => {
    const num = Math.max(1, Math.min(200, parseInt(count, 10) || 1));
    setSubjectQuestionCounts(prev => ({
      ...prev,
      [subId]: num
    }));
  };

  const getAvailableTopicsForSubject = (subId) => {
    const bank = getQuestionBank();
    const list = bank[subId] || [];
    const topics = new Set();
    list.forEach(q => {
      if (q.topic && q.topic.trim()) topics.add(q.topic.trim());
    });
    return Array.from(topics);
  };

  const toggleTopicSelection = (subId, topic) => {
    setSelectedTopics(prev => {
      const current = prev[subId] || [];
      const updated = current.includes(topic)
        ? current.filter(t => t !== topic)
        : [...current, topic];
      return { ...prev, [subId]: updated };
    });
  };

  const toggleManualQuestion = (subId, qId) => {
    setSelectedQuestionIds(prev => {
      const current = prev[subId] || [];
      const updated = current.includes(qId)
        ? current.filter(id => id !== qId)
        : [...current, qId];
      return { ...prev, [subId]: updated };
    });
  };

  const selectAllVisibleQuestionsForSubject = (subId, visibleQuestions) => {
    const visibleIds = visibleQuestions.map(q => q.id).filter(Boolean);
    setSelectedQuestionIds(prev => {
      const current = prev[subId] || [];
      const allSelected = visibleIds.length > 0 && visibleIds.every(id => current.includes(id));
      return {
        ...prev,
        [subId]: allSelected
          ? current.filter(id => !visibleIds.includes(id))
          : Array.from(new Set([...current, ...visibleIds]))
      };
    });
  };

  const handleCreateExam = async (e) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('Exam title is required.');
      return;
    }
    if (examType === 'jamb' && selectedSubjects.length !== 4) {
      setFormError('JAMB exams must have exactly 4 subjects selected.');
      return;
    }
    if (new Date(endsAt) <= new Date(startsAt)) {
      setFormError('End time must be after Start time.');
      return;
    }

    // Pull questions from dynamic question bank
    const bank = getQuestionBank();
    const questionsBySubject = {};

    if (questionSelectionMode === 'manual_pick') {
      let totalPicked = 0;
      selectedSubjects.forEach(subId => {
        const available = bank[subId] || [];
        const pickedIds = selectedQuestionIds[subId] || [];
        const pickedSet = new Set(pickedIds);
        const pickedList = available.filter(q => pickedSet.has(q.id));
        questionsBySubject[subId] = pickedList;
        totalPicked += pickedList.length;
      });
      if (totalPicked === 0) {
        setFormError('Please pick at least one question from the Question Bank for this scheduled mock.');
        return;
      }
    } else {
      selectedSubjects.forEach(subId => {
        const available = bank[subId] || [];
        let pool = [...available];

        // Filter WASSCE mock pool by chosen paper format (objective / theory / both)
        if (examType === 'wassce') {
          if (wasscePaperFormat === 'objective') {
            pool = pool.filter(q => String(q.questionFormat || 'objective').toLowerCase() !== 'theory');
          } else if (wasscePaperFormat === 'theory') {
            pool = pool.filter(q => String(q.questionFormat || 'objective').toLowerCase() === 'theory');
          } else {
            // Order Objective (Section A) before Theory (Section B)
            pool.sort((a, b) => {
              const aTheory = String(a.questionFormat || 'objective').toLowerCase() === 'theory' ? 1 : 0;
              const bTheory = String(b.questionFormat || 'objective').toLowerCase() === 'theory' ? 1 : 0;
              return aTheory - bTheory;
            });
          }
        }

        // If topic filter mode is selected and topics were checked
        const topicsForSub = selectedTopics[subId];
        if (questionSelectionMode === 'topic_filter' && topicsForSub && topicsForSub.length > 0) {
          pool = pool.filter(q => q.topic && topicsForSub.includes(q.topic));
        }

        // If 'all' mode is selected, load entire filtered subject bank
        if (questionSelectionMode === 'all') {
          questionsBySubject[subId] = pool;
          return;
        }

        // Determine target question count for this subject:
        // WASSCE Objective = 50 questions across ALL subjects (including English).
        // JAMB UTME = 60 for English, 40 for other subjects.
        const defaultCount = examType === 'wassce'
          ? 50
          : (subId === 'english' ? 60 : (subjectQuestionCounts.defaultOther || 40));
        const targetCount = Number(subjectQuestionCounts[subId]) || defaultCount;

        let selectedList = pool.slice(0, targetCount);
        // Fallback if topic filtering resulted in 0 questions (keep format filter intact for WASSCE)
        if (selectedList.length === 0 && available.length > 0 && examType !== 'wassce') {
          selectedList = available.slice(0, targetCount);
        }

        questionsBySubject[subId] = selectedList;
      });
    }

    const finalPin = accessCode.trim().replace(/[^0-9]/g, '') || Math.floor(100000 + Math.random() * 900000).toString();

    // Validate selected questions against authoritative Supabase question bank & store lean { id } references
    const remoteBank = await fetchQuestions();
    if (!remoteBank) {
      setFormError('Could not verify questions against the Supabase question bank. Please check your connection and try again.');
      return;
    }

    const questionRefsBySubject = {};
    for (const subId of selectedSubjects) {
      const chosen = Array.isArray(questionsBySubject[subId]) ? questionsBySubject[subId] : [];
      const remoteIds = new Set((remoteBank[subId] || []).map((q) => q?.id).filter(Boolean));
      const missing = chosen.filter((q) => !q?.id || !remoteIds.has(q.id));
      if (chosen.length === 0 || missing.length > 0) {
        setFormError(
          missing.length > 0
            ? `${missing.length} selected ${subId} question(s) are not persisted/active in Supabase. Please re-sync or import them first.`
            : `No active questions selected for ${subId}.`
        );
        return;
      }
      questionRefsBySubject[subId] = chosen.map((q) => ({ id: q.id }));
    }

    const markingConfig = examType === 'jamb'
      ? { mode: 'scaled', totalMarks: 400 }
      : (markingMode === 'scaled_100'
        ? { mode: 'scaled', totalMarks: 100 }
        : { mode: 'per_question', marksPerQuestion: 1 });

    const newExamPayload = {
      ...(editingExamId ? { id: editingExamId } : {}),
      title: title.trim(),
      accessCode: finalPin,
      examType,
      questionFormat: examType === 'wassce' ? wasscePaperFormat : (examType === 'jamb' ? 'objective' : 'both'),
      subjectIds: selectedSubjects,
      durationMinutes: Number(durationMinutes),
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      markingConfig,
      questionCounts: subjectQuestionCounts,
      selectedTopics,
      selectionStrategy: questionSelectionMode,
      autoReleaseQuestionsAfterEnd: false,
      questionsBySubject: questionRefsBySubject
    };

    const saveRes = await saveScheduledExamAuthoritatively(newExamPayload, Boolean(editingExamId));
    if (!saveRes.success) {
      setFormError(saveRes.error?.message || 'Server validation rejected this scheduled examination configuration.');
      return;
    }

    const activeInstId = getActiveInstitution()?.institutionId || null;
    const savedExamId = saveRes.exam?.id || newExamPayload.id;
    if (activeInstId && savedExamId) {
      await setScheduledExamProctoringViaRpc({
        scheduledExamId: savedExamId,
        requireVenueCheckin,
        requireHallPin
      });
    }

    loadExams();
    setIsCreatorOpen(false);
    setEditingExamId(null);
    showToast(
      editingExamId
        ? `Scheduled Exam "${title}" updated and validated!`
        : `Batch Exam "${title}" scheduled and validated!`
    );
  };

  const handleDelete = (id) => {
    if (window.confirm('Delete this scheduled exam and all its candidate grade records?')) {
      deleteScheduledExam(id);
      loadExams();
      showToast('Scheduled exam deleted.');
    }
  };

  const copyPin = (pin) => {
    navigator.clipboard?.writeText(pin);
    showToast(`Access PIN ${pin} copied to clipboard!`);
  };

  const handleApproveExamResults = async (examId, targetSubId = null, targetCandidateRecordId = null, release = true) => {
    const rpcRes = await releaseExamResultsViaRpc({
      scheduledExamId: examId,
      candidateId: targetCandidateRecordId || null,
      release
    });
    if (!rpcRes.success) {
      const code = rpcRes.error?.code;
      const isMissingRpc = code === '42883' || code === 'PGRST202';
      if (!isMissingRpc && rpcRes.error?.message) {
        showToast(rpcRes.error.message);
        return;
      }
    }

    const count = release ? approveScheduledExamResults(examId, targetSubId) : 0;
    loadExams();
    showToast(
      release
        ? (targetSubId
          ? 'Candidate result approved and released! Student can now view their score and review.'
          : `Approved and released ${rpcRes.success ? (rpcRes.data?.updatedCount ?? count) : count} pending result(s)!`)
        : 'Result(s) withheld from candidate view.'
    );
  };

  // Compute Admin-Only Rankings for a Scheduled Mock Exam
  const computeExamRankings = (exam) => {
    const submissions = Array.isArray(exam?.submissions) ? exam.submissions : [];
    if (submissions.length === 0) {
      return { ranked: [], bestOverall: null, trackWinners: [], subjectWinners: [] };
    }

    const subjectList = allSubjects && allSubjects.length > 0 ? allSubjects : (SUBJECTS || []);
    const getSubName = (id) => subjectList.find(s => s.id === id)?.name || id.toUpperCase();

    // 1. Overall Result Rank (highest totalScore -> highest percentage -> fastest time)
    const ranked = [...submissions].sort((a, b) => {
      const scoreDiff = (Number(b.totalScore) || 0) - (Number(a.totalScore) || 0);
      if (scoreDiff !== 0) return scoreDiff;
      const pctDiff = (Number(b.percentage) || 0) - (Number(a.percentage) || 0);
      if (pctDiff !== 0) return pctDiff;
      return (Number(a.timeSpentSeconds) || 999999) - (Number(b.timeSpentSeconds) || 999999);
    }).map((sub, idx) => ({ ...sub, rank: idx + 1 }));

    const bestOverall = ranked[0] || null;

    // 2. Best in Subject Combination Tracks
    const trackMap = {};
    ranked.forEach((sub) => {
      const subIds = (
        Array.isArray(sub.subjects) && sub.subjects.length > 0
          ? sub.subjects
          : (sub.subjectScores ? Object.keys(sub.subjectScores) : (exam.subjectIds || []))
      ).slice().sort();
      const trackKey = subIds.join('|') || 'general';
      const trackLabel = subIds.length > 0 ? subIds.map(getSubName).join(' + ') : 'General Track';

      if (!trackMap[trackKey]) {
        trackMap[trackKey] = {
          trackKey,
          trackLabel,
          candidatesCount: 0,
          best: sub
        };
      }
      trackMap[trackKey].candidatesCount++;
      // Since `ranked` is already sorted best-first, first seen in each track is the winner
    });
    const trackWinners = Object.values(trackMap);

    // 3. Best in Each Subject
    const allSubIds = new Set(exam.subjectIds || []);
    ranked.forEach(sub => {
      Object.keys(sub.subjectScores || {}).forEach(sid => allSubIds.add(sid));
    });

    const subjectWinners = Array.from(allSubIds).map((subId) => {
      let bestCandidate = null;
      let bestScore = -1;
      let bestCorrect = -1;

      ranked.forEach((sub) => {
        const sc = sub.subjectScores?.[subId];
        if (!sc) return;
        const pts = sc.score !== undefined ? Number(sc.score) : (sc.total > 0 ? Math.round((sc.correct / sc.total) * 100) : 0);
        const corr = Number(sc.correct) || 0;
        if (pts > bestScore || (pts === bestScore && corr > bestCorrect)) {
          bestScore = pts;
          bestCorrect = corr;
          bestCandidate = {
            candidateName: sub.candidateName,
            candidateId: sub.candidateId,
            score: pts,
            correct: corr,
            total: sc.total || 0
          };
        }
      });

      return {
        subId,
        subjectName: getSubName(subId),
        winner: bestCandidate
      };
    }).filter(item => item.winner !== null);

    return { ranked, bestOverall, trackWinners, subjectWinners };
  };

  // Exam Status Helper
  const getExamStatus = (exam) => {
    try {
      const now = new Date();
      const start = new Date(exam.startsAt || Date.now());
      const end = new Date(exam.endsAt || Date.now() + 86400000);

      if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        return { 
          label: 'Active Now', 
          color: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/40',
          detail: 'Active Session'
        };
      }

      if (now < start) {
        return { 
          label: 'Upcoming', 
          color: 'text-amber-400 bg-amber-500/10 border-amber-500/30',
          detail: `Starts ${start.toLocaleDateString()} ${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
        };
      }
      if (now > end) {
        return { 
          label: 'Expired', 
          color: 'text-slate-400 bg-slate-800 border-slate-700',
          detail: `Ended ${end.toLocaleDateString()}`
        };
      }
      return { 
        label: 'Active Now', 
        color: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/40 animate-pulse',
        detail: `Closes ${end.toLocaleDateString()} ${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      };
    } catch {
      return { 
        label: 'Active Now', 
        color: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/40',
        detail: 'Active Session'
      };
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 py-8 space-y-6">
      {/* Toast */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-sky-600 text-white px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs font-bold animate-in fade-in duration-150">
          <CheckCircle2 size={16} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Top Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6 shadow-xl">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded text-xs font-bold uppercase tracking-wider bg-sky-500/15 text-sky-400 border border-sky-500/30">
              Exam Scheduler & Administration
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white mt-1">
            Scheduled Mock Examinations
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
            Create time-restricted institutional mock exams with secure 6-digit access PINs. Monitor real-time candidate attendance, submissions, and aggregate scores.
          </p>
        </div>

        <button
          onClick={handleOpenCreate}
          className="flex items-center gap-2 px-5 py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs sm:text-sm font-bold shadow-lg shadow-sky-600/30 transition hover:scale-[1.02]"
        >
          <Plus size={16} />
          <span>Schedule New Exam</span>
        </button>
      </div>

      {/* Exams Grid / Table */}
      <div className="space-y-4">
        {exams.length === 0 ? (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
            <Calendar size={40} className="mx-auto text-slate-600" />
            <h3 className="text-lg font-bold text-white">No scheduled mock exams</h3>
            <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto">
              Schedule your first mock examination to issue access PINs to students and track institutional results.
            </p>
            <button
              onClick={handleOpenCreate}
              className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
            >
              <Plus size={15} />
              <span>Schedule First Exam</span>
            </button>
          </div>
        ) : (
          exams.map((exam) => {
            const status = getExamStatus(exam);
            const totalSubmissions = exam.submissions?.length || 0;
            const avgScore = totalSubmissions > 0
              ? Math.round(exam.submissions.reduce((a, b) => a + (b.totalScore || 0), 0) / totalSubmissions)
              : 0;

            const subjectList = allSubjects && allSubjects.length > 0 ? allSubjects : (SUBJECTS || []);
            const subjectNames = (exam.subjectIds || [])
              .map(id => subjectList.find(s => s.id === id)?.name || id)
              .join(' • ');

            return (
              <div
                key={exam.id}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xl space-y-4 hover:border-slate-700 transition"
              >
                {/* Row 1: Status & Title & PIN */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5">
                      <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider border ${status.color}`}>
                        {status.label}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-800 text-sky-400 border border-slate-700">
                        {exam.examType?.toUpperCase()}
                      </span>
                      <span className="text-xs text-slate-400">
                        {status.detail}
                      </span>
                    </div>
                    <h3 className="text-lg font-bold text-white">
                      {exam.title}
                    </h3>
                  </div>

                  {/* Access PIN Badge */}
                  <div className="flex items-center gap-2">
                    <div className="bg-slate-950 border border-sky-500/30 px-3.5 py-1.5 rounded-xl flex items-center gap-2">
                      <Key size={14} className="text-sky-400" />
                      <span className="text-xs text-slate-400">PIN:</span>
                      <span className="text-base font-black text-sky-300 font-mono tracking-widest">
                        {exam.accessCode}
                      </span>
                      <button
                        onClick={() => copyPin(exam.accessCode)}
                        className="p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded"
                        title="Copy Access Code"
                      >
                        <Copy size={13} />
                      </button>
                    </div>

                    <button
                      onClick={() => handleDelete(exam.id)}
                      className="p-2 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-xl transition"
                      title="Delete Exam"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>

                {/* Row 2: Details & Stats */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 bg-slate-950/60 rounded-xl border border-slate-800/80">
                    <span className="text-slate-400">Duration</span>
                    <div className="text-sm font-bold text-white font-mono mt-0.5">{exam.durationMinutes} mins</div>
                  </div>

                  <div className="p-3 bg-slate-950/60 rounded-xl border border-slate-800/80">
                    <span className="text-slate-400">Subjects</span>
                    <div className="text-sm font-bold text-white font-mono mt-0.5">{exam.subjectIds?.length || 0} Subjects</div>
                  </div>

                  <div className="p-3 bg-slate-950/60 rounded-xl border border-slate-800/80">
                    <span className="text-slate-400">Candidates Sat</span>
                    <div className="text-sm font-bold text-sky-400 font-mono mt-0.5">{totalSubmissions} Submitted</div>
                  </div>

                  <div className="p-3 bg-slate-950/60 rounded-xl border border-slate-800/80">
                    <span className="text-slate-400">Avg Score</span>
                    <div className="text-sm font-bold text-emerald-400 font-mono mt-0.5">
                      {totalSubmissions > 0 ? `${avgScore} / 400` : 'No data yet'}
                    </div>
                  </div>
                </div>

                {/* Row 3: Action Buttons */}
                <div className="pt-2 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <span className="text-slate-400 truncate max-w-md">
                    Subjects: <strong className="text-slate-300">{subjectNames}</strong>
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleSyncExamQuestions(exam)}
                      className="flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-sky-300 rounded-xl font-semibold border border-slate-700 transition"
                      title="Pull latest updated questions from the Question Bank into this scheduled mock"
                    >
                      <RefreshCw size={13} />
                      <span>Sync Latest Qs</span>
                    </button>

                    {(() => {
                      const resolvedQs = resolveLiveScheduledExamQuestions(exam);
                      const mockOnlyCount = Object.values(resolvedQs).reduce(
                        (sum, list) => sum + (list || []).filter(q => q?.mockOnly).length,
                        0
                      );
                      if (mockOnlyCount === 0) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => handleReleaseExamQuestions(exam)}
                          className="flex items-center gap-1.5 px-3 py-2 bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-300 rounded-xl font-semibold border border-indigo-500/40 transition"
                          title="Push Mock-Only questions from this exam into the General Question Bank"
                        >
                          <Unlock size={13} />
                          <span>Release Mock Qs ({mockOnlyCount})</span>
                        </button>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={() => handleOpenEdit(exam)}
                      className="flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl font-semibold border border-slate-700 transition"
                      title="Edit exam details or pick different questions for this scheduled mock"
                    >
                      <Edit3 size={13} className="text-amber-400" />
                      <span>Edit Questions</span>
                    </button>

                    {(() => {
                      const pendingCount = (exam.submissions || []).filter(s => !s.resultsReleased).length;
                      if (pendingCount > 0) {
                        return (
                          <button
                            type="button"
                            onClick={() => handleApproveExamResults(exam.id, null, null, true)}
                            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold shadow-md shadow-emerald-600/25 transition"
                            title="Approve and release all pending results for this scheduled mock"
                          >
                            <Unlock size={14} />
                            <span>Release Results ({pendingCount} Pending)</span>
                          </button>
                        );
                      }
                      if (totalSubmissions > 0) {
                        return (
                          <button
                            type="button"
                            onClick={() => handleApproveExamResults(exam.id, null, null, false)}
                            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-500/15 hover:bg-amber-600/25 text-emerald-300 hover:text-amber-300 rounded-xl font-bold border border-emerald-500/30 hover:border-amber-500/40 transition"
                            title="All results released. Click to withhold results."
                          >
                            <CheckCircle2 size={14} />
                            <span>Results Released ({totalSubmissions})</span>
                          </button>
                        );
                      }
                      return (
                        <button
                          type="button"
                          onClick={() => setViewingSubmissionsExam(exam)}
                          className="flex items-center gap-1.5 px-3 py-2 bg-slate-800/70 hover:bg-slate-800 text-slate-400 rounded-xl font-semibold border border-slate-700/70 transition"
                          title="Result release controls appear here once candidates submit"
                        >
                          <Lock size={13} />
                          <span>Release Results (0 Submitted)</span>
                        </button>
                      );
                    })()}

                    <button
                      onClick={() => setViewingSubmissionsExam(exam)}
                      className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl font-semibold border border-slate-700 transition"
                    >
                      <Trophy size={14} className="text-amber-400" />
                      <span>Rankings & Gradebook ({totalSubmissions})</span>
                    </button>

                    <button
                      onClick={() => onDirectLaunchExam(exam)}
                      className="flex items-center gap-1.5 px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl font-bold shadow-md shadow-sky-600/30 transition"
                    >
                      <Play size={14} />
                      <span>Test Launch Exam</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Admin-Only Rankings, Approval & Submissions Modal */}
      {viewingSubmissionsExam && (() => {
        const { ranked, bestOverall, trackWinners, subjectWinners } = computeExamRankings(viewingSubmissionsExam);
        const totalSubs = ranked.length;
        const releasedSubs = ranked.filter(s => s.resultsReleased).length;
        const pendingSubs = totalSubs - releasedSubs;

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-5xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150 my-8">
              <div className="bg-gradient-to-r from-sky-600 to-sky-700 px-6 py-4 flex items-center justify-between text-white">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-extrabold text-lg">Admin Rankings, Approval & Gradebook</h3>
                    <span className="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/40 text-amber-200 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1">
                      <ShieldCheck size={11} />
                      <span>Admin Only</span>
                    </span>
                  </div>
                  <p className="text-xs text-sky-100 mt-0.5">
                    {viewingSubmissionsExam.title} • PIN: {viewingSubmissionsExam.accessCode}
                  </p>
                </div>
                <button
                  onClick={() => setViewingSubmissionsExam(null)}
                  className="p-1.5 hover:bg-white/20 rounded-lg text-white"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 space-y-6 max-h-[78vh] overflow-y-auto">
                {/* Admin Result Approval & Release Bar */}
                <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-xs">
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                      pendingSubs > 0 ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30' : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    }`}>
                      {pendingSubs > 0 ? <Lock size={16} /> : <Unlock size={16} />}
                    </div>
                    <div>
                      <div className="font-bold text-white">
                        Result Release Status: {releasedSubs} of {totalSubs} Approved
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Scheduled mock results stay hidden until approved. Once approved, students can check their results using their username &amp; password.
                      </p>
                    </div>
                  </div>

                  {totalSubs > 0 && (
                    <button
                      type="button"
                      onClick={() => handleApproveExamResults(viewingSubmissionsExam.id)}
                      disabled={pendingSubs === 0}
                      className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-emerald-600/30 disabled:text-emerald-200/70 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-emerald-600/20 transition"
                    >
                      <CheckCircle2 size={15} />
                      <span>
                        {pendingSubs > 0 ? `Approve & Release All (${pendingSubs} Pending)` : 'All Results Approved'}
                      </span>
                    </button>
                  )}
                </div>

                {totalSubs === 0 ? (
                  <div className="py-12 text-center text-slate-400 space-y-2">
                    <Users size={40} className="mx-auto text-slate-600" />
                    <p className="font-semibold text-white">No submissions recorded yet for this exam</p>
                    <p className="text-xs">Students can join using PIN: <strong className="text-sky-400 font-mono">{viewingSubmissionsExam.accessCode}</strong></p>
                  </div>
                ) : (
                  <>
                    {/* 1. Best in Overall Highlight */}
                    {bestOverall && (
                      <div className="p-5 rounded-2xl bg-gradient-to-r from-amber-500/15 via-sky-500/10 to-emerald-500/10 border border-amber-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="flex items-center gap-3.5">
                          <div className="w-12 h-12 rounded-2xl bg-amber-500 text-white flex items-center justify-center shadow-lg shadow-amber-500/30 shrink-0">
                            <Trophy size={24} />
                          </div>
                          <div>
                            <span className="text-[10px] font-black uppercase tracking-widest text-amber-400 block">
                              #1 Best in Overall
                            </span>
                            <h4 className="text-lg font-black text-white">{bestOverall.candidateName}</h4>
                            <p className="text-xs text-slate-300 font-mono">{bestOverall.candidateId}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-4">
                          <div className="text-left sm:text-right">
                            <span className="text-[10px] text-slate-400 uppercase block">Top Aggregate Score</span>
                            <strong className="text-2xl font-black text-amber-400 font-mono">
                              {bestOverall.totalScore} <span className="text-xs font-normal text-slate-400">/ {bestOverall.maxScore || 400}</span>
                            </strong>
                          </div>
                          <div className="px-3 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-mono font-black text-sm">
                            {bestOverall.percentage}%
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 2. Best in Subject Combination Tracks */}
                    {trackWinners.length > 0 && (
                      <div className="space-y-2.5">
                        <h4 className="text-xs font-extrabold uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                          <Layers size={14} />
                          <span>Best in Subject Combination Tracks</span>
                        </h4>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {trackWinners.map((track) => (
                            <div
                              key={track.trackKey}
                              className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0">
                                <span className="text-[10px] text-slate-400 block truncate" title={track.trackLabel}>
                                  {track.trackLabel} ({track.candidatesCount} sat)
                                </span>
                                <strong className="text-sm font-bold text-white block truncate">
                                  {track.best.candidateName}
                                </strong>
                                <span className="text-[11px] text-slate-400 font-mono">{track.best.candidateId}</span>
                              </div>
                              <div className="text-right shrink-0">
                                <strong className="text-base font-black text-sky-400 font-mono block">
                                  {track.best.totalScore}
                                </strong>
                                <span className="text-[11px] font-bold text-emerald-400">{track.best.percentage}%</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 3. Best in Each Subject */}
                    {subjectWinners.length > 0 && (
                      <div className="space-y-2.5">
                        <h4 className="text-xs font-extrabold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                          <Award size={14} />
                          <span>Best in Each Subject</span>
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          {subjectWinners.map((item) => (
                            <div
                              key={item.subId}
                              className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-1.5"
                            >
                              <span className="text-[10px] font-bold uppercase tracking-wider text-sky-400 block truncate">
                                {item.subjectName}
                              </span>
                              <div className="font-bold text-white text-xs truncate">
                                {item.winner.candidateName || item.winner.fullName || item.winner.candidateId}
                              </div>
                              <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-800/80">
                                <span className="text-slate-400 font-mono truncate">{item.winner.candidateId}</span>
                                <strong className="text-emerald-400 font-mono">
                                  {item.winner.score} pts ({item.winner.correct}/{item.winner.total})
                                </strong>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 4. Overall Result Rank Leaderboard Table */}
                    <div className="space-y-2.5">
                      <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                        <Trophy size={14} className="text-amber-400" />
                        <span>Overall Result Rank Leaderboard</span>
                      </h4>
                      <div className="overflow-x-auto rounded-xl border border-slate-800">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-950/70">
                            <tr className="border-b border-slate-800 text-slate-400 font-bold uppercase tracking-wider">
                              <th className="py-3 pl-3">Rank</th>
                              <th className="py-3">Candidate</th>
                              <th className="py-3">Username / Reg. No</th>
                              <th className="py-3">Score</th>
                              <th className="py-3">Percentage</th>
                              <th className="py-3">Release Status</th>
                              <th className="py-3 pr-3 text-right">Approval</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60 font-medium">
                            {ranked.map((sub, idx) => (
                              <tr key={sub.id || idx} className="hover:bg-slate-800/40">
                                <td className="py-3 pl-3 font-mono font-black">
                                  <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs ${
                                    sub.rank === 1 ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40' :
                                    sub.rank === 2 ? 'bg-slate-400/20 text-slate-200 border border-slate-400/40' :
                                    sub.rank === 3 ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40' :
                                    'bg-slate-800 text-slate-400'
                                  }`}>
                                    #{sub.rank}
                                  </span>
                                </td>
                                <td className="py-3 font-bold text-white">{sub.candidateName || sub.fullName || sub.candidateId}</td>
                                <td className="py-3 font-mono text-slate-400">{sub.candidateId}</td>
                                <td className="py-3 font-mono font-bold text-sky-400 text-sm">
                                  {sub.totalScore} / {sub.maxScore || 400}
                                </td>
                                <td className="py-3 font-mono text-white">
                                  {sub.percentage}%
                                </td>
                                <td className="py-3">
                                  {sub.resultsReleased ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                                      <Unlock size={10} />
                                      Approved
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-500/15 text-amber-400 border border-amber-500/30">
                                      <Lock size={10} />
                                      Withheld
                                    </span>
                                  )}
                                </td>
                                <td className="py-3 pr-3 text-right">
                                  <div className="inline-flex items-center gap-1.5 justify-end">
                                    {Object.values(sub.subjectScores || {}).some((s) => s?.theoryCount > 0 || s?.pendingTheoryReview) && (
                                      <button
                                        type="button"
                                        onClick={() => setGradingSubmission(sub)}
                                        className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[11px] font-bold transition"
                                      >
                                        Grade Theory
                                      </button>
                                    )}
                                    {!sub.resultsReleased ? (
                                      <button
                                        type="button"
                                        onClick={() => handleApproveExamResults(viewingSubmissionsExam.id, sub.id || sub.candidateId, sub.candidateRecordId, true)}
                                        className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition"
                                      >
                                        Release
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleApproveExamResults(viewingSubmissionsExam.id, sub.id || sub.candidateId, sub.candidateRecordId, false)}
                                        className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-amber-600/30 text-emerald-400 hover:text-amber-300 border border-emerald-500/30 text-[11px] font-semibold transition"
                                      >
                                        Released ✓ (Withhold)
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="bg-slate-950/80 px-6 py-4 border-t border-slate-800 flex justify-end">
                <button
                  onClick={() => setViewingSubmissionsExam(null)}
                  className="px-5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition"
                >
                  Close Gradebook
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Theory & Calculative Grading Modal */}
      {gradingSubmission && viewingSubmissionsExam && (
        <TheoryGradingModal
          exam={viewingSubmissionsExam}
          submission={gradingSubmission}
          onClose={() => setGradingSubmission(null)}
          onGraded={() => {
            loadExams();
            showToast('Theory grades saved and total score updated!');
          }}
        />
      )}

      {/* Schedule Exam Creation Modal */}
      {isCreatorOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150 my-8">
            <div className="bg-gradient-to-r from-sky-600 to-sky-700 px-6 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2">
                <Calendar size={20} />
                <h3 className="font-extrabold text-lg">
                  {editingExamId ? 'Edit Scheduled Mock & Update Questions' : 'Schedule New Mock Examination'}
                </h3>
              </div>
              <button
                onClick={() => setIsCreatorOpen(false)}
                className="p-1 hover:bg-white/20 rounded-lg text-white"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateExam} className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-xs sm:text-sm">
              {/* Exam Title */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                  Exam Title <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. National JAMB Mega Mock 2026 - Batch A"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2.5 text-white font-medium"
                  required
                />
              </div>

              {/* Exam Type & Access PIN */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Standard
                  </label>
                  <select
                    value={examType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setExamType(nextType);
                      if (nextType === 'wassce') {
                        setSubjectQuestionCounts({ english: 50, defaultOther: 50 });
                      } else if (nextType === 'jamb') {
                        setSubjectQuestionCounts({ english: 60, defaultOther: 40 });
                      }
                    }}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                  >
                    <option value="jamb">JAMB UTME (4 Subjects, 400 Marks)</option>
                    <option value="wassce">WASSCE (WAEC Letter Grades A1-F9)</option>
                    <option value="custom">Custom / Subject-Based Exam (1+ Subjects)</option>
                  </select>
                  {examType !== 'jamb' && (
                    <div className="mt-2 space-y-2">
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                          Scoring Mode
                        </label>
                        <select
                          value={markingMode}
                          onChange={(e) => setMarkingMode(e.target.value)}
                          className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white font-medium"
                        >
                          <option value="per_question">Per Question (1 Mark Each)</option>
                          <option value="scaled_100">Scaled Total (100 Marks)</option>
                        </select>
                      </div>
                      {examType === 'wassce' && (
                        <div>
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-amber-400 mb-1">
                            WASSCE Paper Type
                          </label>
                          <select
                            value={wasscePaperFormat}
                            onChange={(e) => setWasscePaperFormat(e.target.value)}
                            className="w-full bg-slate-800 border border-amber-500/40 rounded-xl px-3 py-1.5 text-xs text-amber-200 font-medium"
                          >
                            <option value="objective">Objective Only (MCQ)</option>
                            <option value="theory">Theory / Essay Only (Written)</option>
                            <option value="both">Both (Objective + Theory)</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-300">
                      Walk-in Access PIN
                    </label>
                    <button
                      type="button"
                      onClick={generateRandomPin}
                      className="text-[11px] text-sky-400 hover:underline"
                    >
                      Regenerate
                    </button>
                  </div>
                  <input
                    type="text"
                    value={accessCode}
                    maxLength={6}
                    onChange={(e) => setAccessCode(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="e.g. 784219"
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-sky-400 font-mono font-bold tracking-widest text-base"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    Optional: Candidates assigned to this batch in the candidate roster will launch automatically without needing to enter a PIN.
                  </p>
                </div>
              </div>

              {/* Start & End Window */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Start Window
                  </label>
                  <input
                    type="datetime-local"
                    value={startsAt}
                    onChange={(e) => setStartsAt(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Close Window
                  </label>
                  <input
                    type="datetime-local"
                    value={endsAt}
                    onChange={(e) => setEndsAt(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Duration (Minutes)
                  </label>
                  <input
                    type="number"
                    min="10"
                    max="300"
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
                    required
                  />
                </div>
              </div>

              {Boolean(getActiveInstitution()?.institutionId) && (
                <div className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/25 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                      School Venue Proctoring (School Candidates Only)
                    </span>
                    <span className="text-[10px] text-slate-400">
                      Prevents students from taking this exam from home
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-200">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requireVenueCheckin}
                        onChange={(e) => setRequireVenueCheckin(e.target.checked)}
                        className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
                      />
                      <span>Require Supervisor Check-In (Checked-In)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requireHallPin}
                        onChange={(e) => setRequireHallPin(e.target.checked)}
                        className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
                      />
                      <span>Require Hall Access PIN at Start</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Subject Selection & Configurable Question Counts */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300">
                    Subjects ({selectedSubjects.length} {examType === 'jamb' ? '/ 4 Selected' : 'Selected'})
                  </label>
                  <span className="text-[11px] text-sky-400 font-medium">
                    {examType === 'jamb'
                      ? 'Standard: English (60 Qs) + 3 Subjects (40 Qs each) = 180 Qs'
                      : 'Select 1 or more subjects (e.g. Chemistry alone) and set question counts'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {allSubjects.map(sub => {
                    const isSelected = selectedSubjects.includes(sub.id);
                    const isMandatory = examType === 'jamb' && sub.id === 'english';
                    const qCount = subjectQuestionCounts[sub.id] !== undefined
                      ? subjectQuestionCounts[sub.id]
                      : (sub.id === 'english' ? 60 : 40);

                    return (
                      <div
                        key={sub.id}
                        className={`p-3 rounded-xl border text-xs transition space-y-2 ${
                          isSelected
                            ? 'bg-slate-900 border-sky-500/80 ring-1 ring-sky-500/30'
                            : 'bg-slate-800/40 border-slate-700/60 opacity-60'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => toggleSubject(sub.id)}
                            className="flex items-center gap-2 font-bold text-left truncate flex-1"
                          >
                            <span className={isSelected ? 'text-white' : 'text-slate-400'}>{sub.name}</span>
                            {isMandatory && (
                              <span className="text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded font-mono uppercase">
                                Mandatory
                              </span>
                            )}
                          </button>

                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={isMandatory}
                            onChange={() => toggleSubject(sub.id)}
                            className="rounded border-slate-700 text-sky-600 focus:ring-sky-500 w-4 h-4"
                          />
                        </div>

                        {isSelected && (
                          <div className="flex items-center justify-between pt-1 border-t border-slate-800 text-[11px]">
                            <span className="text-slate-400">Questions in this Mock:</span>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min="1"
                                max="150"
                                value={qCount}
                                onChange={(e) => handleQuestionCountChange(sub.id, e.target.value)}
                                className="w-16 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-right font-mono font-bold text-sky-300 text-xs focus:outline-none focus:border-sky-500"
                              />
                              <span className="text-slate-500 font-semibold">Qs</span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Question Selection Strategy */}
              <div className="space-y-3">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-300">
                  Question Selection & Curriculum Strategy
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setQuestionSelectionMode('jamb_standard')}
                    className={`p-3 rounded-xl border text-left transition ${
                      questionSelectionMode === 'jamb_standard'
                        ? 'bg-sky-500/15 border-sky-500 text-white ring-1 ring-sky-500'
                        : 'bg-slate-800/60 border-slate-700 text-slate-400'
                    }`}
                  >
                    <div className="font-bold text-xs text-white">JAMB UTME Standard</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">60 English, 40 per other subject (Total 180 Qs)</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setQuestionSelectionMode('topic_filter')}
                    className={`p-3 rounded-xl border text-left transition ${
                      questionSelectionMode === 'topic_filter'
                        ? 'bg-sky-500/15 border-sky-500 text-white ring-1 ring-sky-500'
                        : 'bg-slate-800/60 border-slate-700 text-slate-400'
                    }`}
                  >
                    <div className="font-bold text-xs text-white">Covered Topics Filter</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">Only include topics taught in class so far</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setQuestionSelectionMode('manual_pick');
                      if (!selectedSubjects.includes(pickerSubject)) {
                        setPickerSubject(selectedSubjects[0] || 'english');
                      }
                      setPickerTopicFilter('all');
                      setPickerSearch('');
                    }}
                    className={`p-3 rounded-xl border text-left transition ${
                      questionSelectionMode === 'manual_pick'
                        ? 'bg-emerald-500/15 border-emerald-500 text-white ring-1 ring-emerald-500'
                        : 'bg-slate-800/60 border-slate-700 text-slate-400'
                    }`}
                  >
                    <div className="font-bold text-xs text-white">Pick Specific Questions</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">Hand-pick exact questions from Question Bank</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setQuestionSelectionMode('all')}
                    className={`p-3 rounded-xl border text-left transition ${
                      questionSelectionMode === 'all'
                        ? 'bg-sky-500/15 border-sky-500 text-white ring-1 ring-sky-500'
                        : 'bg-slate-800/60 border-slate-700 text-slate-400'
                    }`}
                  >
                    <div className="font-bold text-xs text-white">All Question Bank Items</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">Load full repository without limit</div>
                  </button>
                </div>
              </div>

              {/* Specific Topics Selector (When Topic Filter is Active) */}
              {questionSelectionMode === 'topic_filter' && (
                <div className="p-4 bg-slate-950/70 border border-slate-800 rounded-2xl space-y-4 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2 text-sky-400 font-bold text-xs uppercase tracking-wider">
                    <Filter size={14} />
                    <span>Select Covered Topics for Each Examination Subject:</span>
                  </div>

                  <div className="space-y-3">
                    {selectedSubjects.map(subId => {
                      const subName = allSubjects.find(s => s.id === subId)?.name || subId;
                      const topics = getAvailableTopicsForSubject(subId);
                      const currentSelected = selectedTopics[subId] || [];

                      return (
                        <div key={subId} className="p-3 bg-slate-900 rounded-xl border border-slate-800 space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-white">{subName} Topics</span>
                            <span className="text-[11px] text-slate-400">
                              {currentSelected.length > 0 ? `${currentSelected.length} topics selected` : 'All topics included'}
                            </span>
                          </div>

                          {topics.length === 0 ? (
                            <p className="text-[11px] text-slate-500 italic">
                              No tagged topics found for this subject yet. All available questions will be included. (You can tag topics when uploading questions).
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {topics.map(t => {
                                const isChecked = currentSelected.includes(t);
                                return (
                                  <button
                                    key={t}
                                    type="button"
                                    onClick={() => toggleTopicSelection(subId, t)}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition flex items-center gap-1.5 ${
                                      isChecked
                                        ? 'bg-sky-600 text-white'
                                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                                    }`}
                                  >
                                    {isChecked ? <Check size={12} /> : <Plus size={12} />}
                                    <span>{t}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Specific Question Bank Picker (When Manual Pick Mode is Active) */}
              {questionSelectionMode === 'manual_pick' && (() => {
                const activeSub = selectedSubjects.includes(pickerSubject)
                  ? pickerSubject
                  : (selectedSubjects[0] || 'english');
                const bank = getQuestionBank();
                const subjectPool = bank[activeSub] || [];
                const availableTopics = getAvailableTopicsForSubject(activeSub);
                const visiblePool = subjectPool.filter(q => {
                  const matchesTopic = pickerTopicFilter === 'all' || (q.topic && q.topic.trim() === pickerTopicFilter);
                  const matchesVisibility =
                    pickerVisibilityFilter === 'all' ||
                    (pickerVisibilityFilter === 'mockOnly' ? Boolean(q.mockOnly) : !q.mockOnly);
                  const searchLower = pickerSearch.trim().toLowerCase();
                  const matchesSearch = !searchLower ||
                    (q.question || '').toLowerCase().includes(searchLower) ||
                    (q.topic || '').toLowerCase().includes(searchLower);
                  return matchesTopic && matchesVisibility && matchesSearch;
                });
                const currentPickedIds = selectedQuestionIds[activeSub] || [];
                const totalPickedAcrossAll = selectedSubjects.reduce(
                  (sum, sid) => sum + ((selectedQuestionIds[sid] || []).length),
                  0
                );
                const allVisibleSelected = visiblePool.length > 0 && visiblePool.every(q => currentPickedIds.includes(q.id));

                return (
                  <div className="p-4 bg-slate-950/70 border border-emerald-500/30 rounded-2xl space-y-3.5 animate-in fade-in duration-150">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs uppercase tracking-wider">
                        <BookOpen size={14} />
                        <span>Pick Exact Questions from Question Bank</span>
                      </div>
                      <span className="text-xs font-bold text-white bg-emerald-600/20 border border-emerald-500/40 px-2.5 py-0.5 rounded-full">
                        {totalPickedAcrossAll} total selected
                      </span>
                    </div>

                    {/* Subject Tabs */}
                    <div className="flex flex-wrap gap-1.5">
                      {selectedSubjects.map(subId => {
                        const subName = allSubjects.find(s => s.id === subId)?.name || subId;
                        const pickedCount = (selectedQuestionIds[subId] || []).length;
                        const isActive = subId === activeSub;
                        return (
                          <button
                            key={subId}
                            type="button"
                            onClick={() => {
                              setPickerSubject(subId);
                              setPickerTopicFilter('all');
                              setPickerSearch('');
                            }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                              isActive
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                            }`}
                          >
                            <span>{subName}</span>
                            <span className={`px-1.5 py-0.2 rounded font-mono text-[10px] ${
                              isActive ? 'bg-emerald-800 text-white' : 'bg-slate-900 text-slate-400'
                            }`}>
                              {pickedCount}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Search, Topic Filter & Select All */}
                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="relative flex-1">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          value={pickerSearch}
                          onChange={(e) => setPickerSearch(e.target.value)}
                          placeholder="Search question text or topic..."
                          className="w-full pl-9 pr-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>

                      {availableTopics.length > 0 && (
                        <select
                          value={pickerTopicFilter}
                          onChange={(e) => setPickerTopicFilter(e.target.value)}
                          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                        >
                          <option value="all">All Topics</option>
                          {availableTopics.map(t => (
                            <option key={t} value={t}>{t}</option>
                          ))}
                        </select>
                      )}

                      <select
                        value={pickerVisibilityFilter}
                        onChange={(e) => setPickerVisibilityFilter(e.target.value)}
                        className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                      >
                        <option value="all">All Questions</option>
                        <option value="mockOnly">Mock Only</option>
                        <option value="general">General Bank</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => selectAllVisibleQuestionsForSubject(activeSub, visiblePool)}
                        className="px-3 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl text-xs font-bold text-slate-200 whitespace-nowrap transition"
                      >
                        {allVisibleSelected ? 'Unselect Shown' : `Select All (${visiblePool.length})`}
                      </button>
                    </div>

                    {/* Scrollable Questions Checklist */}
                    <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                      {visiblePool.length === 0 ? (
                        <p className="text-xs text-slate-400 italic py-6 text-center">
                          No questions found for this subject/filter. Add questions in Question Bank first.
                        </p>
                      ) : (
                        visiblePool.map((q, qIdx) => {
                          const isChecked = currentPickedIds.includes(q.id);
                          return (
                            <label
                              key={q.id || qIdx}
                              className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition ${
                                isChecked
                                  ? 'bg-emerald-500/10 border-emerald-500/50'
                                  : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleManualQuestion(activeSub, q.id)}
                                className="mt-0.5 w-4 h-4 rounded border-slate-600 text-emerald-600 focus:ring-emerald-500 shrink-0"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="text-xs text-slate-200 leading-relaxed">
                                  <span className="font-mono text-slate-400 mr-1.5">#{qIdx + 1}</span>
                                  <MathText text={q.question || ''} />
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold">
                                    Ans: {q.correctOption || 'A'}
                                  </span>
                                  {q.difficulty && (
                                    <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 font-semibold">
                                      {q.difficulty}
                                    </span>
                                  )}
                                  {q.topic && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300">
                                      {q.topic}
                                    </span>
                                  )}
                                  {q.mockOnly && (
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-bold">
                                      Mock Only
                                    </span>
                                  )}
                                </div>
                              </div>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })()}

              {formError && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs flex items-center gap-2">
                  <AlertTriangle size={16} />
                  <span>{formError}</span>
                </div>
              )}

              {/* Submit Buttons */}
              <div className="pt-4 border-t border-slate-800 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsCreatorOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-sky-600/30 flex items-center gap-2"
                >
                  <Check size={16} />
                  <span>{editingExamId ? 'Save & Update Scheduled Exam' : 'Schedule & Publish Exam'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
