import { supabase } from '../supabaseClient';
import { QUESTION_BANK as SEED_QUESTIONS, SUBJECTS } from '../data/questions';
import {
  fetchCandidates,
  createCandidate,
  updateCandidateRecord,
  deleteCandidateRecord,
  fetchQuestions,
  createQuestion,
  bulkCreateQuestions,
  recoverQuestionsViaRpc,
  updateQuestionRecord,
  deleteQuestionRecord,
  fetchScheduledExams,
  createScheduledExam,
  updateScheduledExamRecord,
  deleteScheduledExamRecord,
  saveScheduledExamViaRpc,
  fetchExamHistory,
  createExamHistoryRecord
} from '../services/supabaseService';

const QUESTION_BANK_KEY = 'prepcbt_question_bank';
const SCHEDULED_EXAMS_KEY = 'prepcbt_scheduled_exams';
const CANDIDATES_KEY = 'prepcbt_registered_candidates';
const RESULTS_RELEASED_KEY = 'prepcbt_results_released';
const CUSTOM_SUBJECTS_KEY = 'prepcbt_custom_subjects';
const SUBJECT_TOPICS_KEY = 'prepcbt_subject_topics';
const EMAIL_SETTINGS_KEY = 'prepcbt_email_settings';

export const DEFAULT_EMAIL_SETTINGS = {
  provider: 'resend', // 'resend' | 'emailjs' | 'webhook'
  resendApiKey: '',
  resendFrom: 'PrepCBT <onboarding@resend.dev>',
  emailjsServiceId: '',
  emailjsTemplateId: '',
  emailjsPublicKey: '',
  webhookUrl: '',
  adminCopyEmail: ''
};

export const getEmailSettings = () => {
  try {
    const raw = localStorage.getItem(EMAIL_SETTINGS_KEY);
    return raw ? { ...DEFAULT_EMAIL_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_EMAIL_SETTINGS };
  } catch (e) {
    return { ...DEFAULT_EMAIL_SETTINGS };
  }
};

export const saveEmailSettings = (settings) => {
  try {
    const merged = { ...DEFAULT_EMAIL_SETTINGS, ...settings };
    localStorage.setItem(EMAIL_SETTINGS_KEY, JSON.stringify(merged));
    syncToElectronDisk();
    return merged;
  } catch (e) {
    console.error('Failed to save email settings', e);
    return DEFAULT_EMAIL_SETTINGS;
  }
};

// ============================================================================
// DYNAMIC SUBJECTS ENGINE (PRE-POPULATED + ADMIN CUSTOM SUBJECTS)
// ============================================================================

export const getCustomSubjects = () => {
  try {
    const raw = localStorage.getItem(CUSTOM_SUBJECTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
};

export const saveCustomSubjects = (subjects) => {
  try {
    localStorage.setItem(CUSTOM_SUBJECTS_KEY, JSON.stringify(subjects));
    syncToElectronDisk();
  } catch (e) {
    console.error('Failed to save custom subjects', e);
  }
};

export const getAllSubjects = () => {
  const custom = getCustomSubjects();
  const map = new Map();
  // Add base default subjects
  SUBJECTS.forEach(s => map.set(s.id, s));
  // Add custom subjects
  custom.forEach(s => map.set(s.id, s));
  return Array.from(map.values());
};

export const addCustomSubject = (subject) => {
  if (!subject || !subject.name) return null;
  const id = subject.id || subject.name.toLowerCase().trim().replace(/[^a-z0-9]/g, '_');
  const custom = getCustomSubjects();
  const existingIdx = custom.findIndex(s => s.id === id);
  const newSub = {
    id,
    name: subject.name.trim(),
    icon: subject.icon || 'BookOpen',
    isCustom: true,
    createdAt: new Date().toISOString()
  };
  if (existingIdx !== -1) {
    custom[existingIdx] = newSub;
  } else {
    custom.push(newSub);
  }
  saveCustomSubjects(custom);
  return newSub;
};

export const deleteCustomSubject = (id) => {
  const custom = getCustomSubjects();
  const filtered = custom.filter(s => s.id !== id);
  saveCustomSubjects(filtered);
  return filtered;
};

// ============================================================================
// SUBJECT CURRICULUM TOPICS ENGINE (ADMIN-CONFIGURED PER-SUBJECT TOPICS)
// ============================================================================

const normalizeTopicLabel = (topic) =>
  String(topic || '')
    .replace(/\s+/g, ' ')
    .trim();

export const getAllSubjectTopics = () => {
  try {
    const raw = localStorage.getItem(SUBJECT_TOPICS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
};

export const saveAllSubjectTopics = (topicsMap) => {
  try {
    const safeMap = topicsMap && typeof topicsMap === 'object' && !Array.isArray(topicsMap) ? topicsMap : {};
    localStorage.setItem(SUBJECT_TOPICS_KEY, JSON.stringify(safeMap));
    syncToElectronDisk();
  } catch (e) {
    console.error('Failed to save subject topics', e);
  }
};

export const getSubjectTopics = (subjectId, { includeQuestionBankTopics = true } = {}) => {
  const key = String(subjectId || '').trim().toLowerCase();
  if (!key) return [];

  const allMap = getAllSubjectTopics();
  const configured = Array.isArray(allMap[key]) ? allMap[key] : [];
  const seen = new Set();
  const result = [];

  for (const item of configured) {
    const clean = normalizeTopicLabel(item);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(clean);
    }
  }

  if (includeQuestionBankTopics) {
    try {
      const bank = getQuestionBank();
      const subjectQuestions = Array.isArray(bank[key]) ? bank[key] : [];
      for (const q of subjectQuestions) {
        const clean = normalizeTopicLabel(q?.topic);
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          result.push(clean);
        }
      }
    } catch {
      // ignore question bank read errors
    }
  }

  return result;
};

export const addSubjectTopic = (subjectId, topicOrList) => {
  const key = String(subjectId || '').trim().toLowerCase();
  if (!key) return [];

  const incoming = Array.isArray(topicOrList)
    ? topicOrList
    : String(topicOrList || '').split(/[\n,;]+/);

  const allMap = getAllSubjectTopics();
  const existing = Array.isArray(allMap[key]) ? allMap[key] : [];
  const seen = new Set();
  const next = [];

  for (const item of existing) {
    const clean = normalizeTopicLabel(item);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      next.push(clean);
    }
  }

  for (const raw of incoming) {
    const clean = normalizeTopicLabel(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      next.push(clean);
    }
  }

  allMap[key] = next;
  saveAllSubjectTopics(allMap);
  return next;
};

export const deleteSubjectTopic = (subjectId, topic) => {
  const key = String(subjectId || '').trim().toLowerCase();
  const targetLower = normalizeTopicLabel(topic).toLowerCase();
  if (!key || !targetLower) return getSubjectTopics(key, { includeQuestionBankTopics: false });

  const allMap = getAllSubjectTopics();
  const existing = Array.isArray(allMap[key]) ? allMap[key] : [];
  const filtered = existing.filter(t => normalizeTopicLabel(t).toLowerCase() !== targetLower);
  allMap[key] = filtered;
  saveAllSubjectTopics(allMap);
  return filtered;
};

// ============================================================================
// ELECTRON OFFLINE DATABASE PERSISTENCE & HARDWARE BRIDGE
// ============================================================================

export const isElectronApp = () => {
  return typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron);
};

let electronSyncDebounce = null;
export const syncToElectronDisk = () => {
  if (!isElectronApp()) return;
  if (electronSyncDebounce) clearTimeout(electronSyncDebounce);

  electronSyncDebounce = setTimeout(async () => {
    try {
      const dump = {
        questionBank: getQuestionBank(),
        candidates: getCandidates(),
        scheduledExams: getScheduledExams(),
        resultsReleased: getGlobalResultsReleased(),
        customSubjects: getCustomSubjects(),
        subjectTopics: getAllSubjectTopics(),
        emailSettings: getEmailSettings(),
        lastSaved: new Date().toISOString()
      };
      await window.electronAPI.saveData(dump);
    } catch (err) {
      console.warn('[PrepCBT Storage] Electron disk persistence notice:', err);
    }
  }, 350);
};

export const initElectronStorage = async () => {
  if (!isElectronApp()) return false;
  try {
    const offlineDb = await window.electronAPI.loadData();
    if (offlineDb) {
      if (offlineDb.questionBank && Object.keys(offlineDb.questionBank).length > 0) {
        localStorage.setItem(QUESTION_BANK_KEY, JSON.stringify(offlineDb.questionBank));
      }
      if (Array.isArray(offlineDb.candidates) && offlineDb.candidates.length > 0) {
        localStorage.setItem(CANDIDATES_KEY, JSON.stringify(offlineDb.candidates));
      }
      if (Array.isArray(offlineDb.scheduledExams) && offlineDb.scheduledExams.length > 0) {
        localStorage.setItem(SCHEDULED_EXAMS_KEY, JSON.stringify(offlineDb.scheduledExams));
      }
      if (typeof offlineDb.resultsReleased === 'boolean') {
        localStorage.setItem(RESULTS_RELEASED_KEY, offlineDb.resultsReleased ? 'true' : 'false');
      }
      if (Array.isArray(offlineDb.customSubjects) && offlineDb.customSubjects.length > 0) {
        localStorage.setItem(CUSTOM_SUBJECTS_KEY, JSON.stringify(offlineDb.customSubjects));
      }
      if (offlineDb.emailSettings && typeof offlineDb.emailSettings === 'object') {
        localStorage.setItem(EMAIL_SETTINGS_KEY, JSON.stringify(offlineDb.emailSettings));
      }
      return true;
    } else {
      // First boot on Windows offline machine: write initial seed state to local JSON
      syncToElectronDisk();
      return true;
    }
  } catch (err) {
    console.warn('[PrepCBT Storage] Failed to initialize Electron offline storage:', err);
    return false;
  }
};

/**
 * Export Question Bank to USB Flash Drive or Local Disk (.json)
 */
export const exportQuestionBankUSB = async () => {
  const bank = getQuestionBank();
  const count = Object.values(bank).reduce((acc, list) => acc + (list?.length || 0), 0);

  const packageData = {
    app: 'PrepCBT Examination System',
    format: 'PREPCBT_QUESTION_BANK_PACKAGE',
    version: '2026.1',
    exportedAt: new Date().toISOString(),
    totalQuestions: count,
    questionBank: bank
  };

  if (isElectronApp()) {
    return await window.electronAPI.exportDataToUSB(packageData);
  } else {
    // Browser fallback: download file through browser blob URL
    try {
      const jsonStr = JSON.stringify(packageData, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const filename = `PrepCBT_Question_Bank_${new Date().toISOString().slice(0, 10)}.json`;
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return { success: true, filePath: filename };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }
};

/**
 * Import Questions from USB Flash Drive (.json) and merge into local Question Bank
 */
export const importQuestionBankUSB = async (onFileSelect) => {
  if (isElectronApp()) {
    const res = await window.electronAPI.importDataFromUSB();
    if (!res.success) return res;

    const data = res.data;
    const incomingBank = data.questionBank || (typeof data === 'object' && !data.format ? data : null);
    if (!incomingBank) {
      return { success: false, error: 'Unrecognized question bank file format.' };
    }

    const currentBank = getQuestionBank();
    let mergedCount = 0;

    Object.keys(incomingBank).forEach(subjectKey => {
      if (!currentBank[subjectKey]) currentBank[subjectKey] = [];
      const existingIds = new Set(currentBank[subjectKey].map(q => q.id));

      (incomingBank[subjectKey] || []).forEach(q => {
        if (!existingIds.has(q.id)) {
          currentBank[subjectKey].push(q);
          mergedCount++;
        }
      });
    });

    saveQuestionBank(currentBank);
    return { success: true, count: mergedCount, filePath: res.filePath };
  } else {
    // Web browser fallback via HTML file input picker
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = (e) => {
        const file = e.target.files?.[0];
        if (!file) {
          resolve({ success: false, canceled: true });
          return;
        }
        const reader = new FileReader();
        reader.onload = (event) => {
          try {
            const data = JSON.parse(event.target.result);
            const incomingBank = data.questionBank || (typeof data === 'object' && !data.format ? data : null);
            if (!incomingBank) {
              resolve({ success: false, error: 'Unrecognized question bank file format.' });
              return;
            }

            const currentBank = getQuestionBank();
            let mergedCount = 0;

            Object.keys(incomingBank).forEach(subjectKey => {
              if (!currentBank[subjectKey]) currentBank[subjectKey] = [];
              const existingIds = new Set(currentBank[subjectKey].map(q => q.id));

              (incomingBank[subjectKey] || []).forEach(q => {
                if (!existingIds.has(q.id)) {
                  currentBank[subjectKey].push(q);
                  mergedCount++;
                }
              });
            });

            saveQuestionBank(currentBank);
            resolve({ success: true, count: mergedCount, filePath: file.name });
          } catch (err) {
            resolve({ success: false, error: 'Failed to parse JSON file: ' + err.message });
          }
        };
        reader.readAsText(file);
      };
      input.click();
    });
  }
};

/**
 * Toggle Fullscreen / Kiosk Examination Lockdown Mode
 */
export const toggleExamKioskMode = async (enabled) => {
  if (isElectronApp()) {
    return await window.electronAPI.toggleKioskMode(enabled);
  } else {
    // Browser Fullscreen API fallback
    try {
      if (enabled) {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        }
      } else {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        }
      }
      return { success: true, isKiosk: Boolean(document.fullscreenElement) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }
};

// Global Result Release Approval State (controlled by admin)
export const getGlobalResultsReleased = () => {
  try {
    const val = localStorage.getItem(RESULTS_RELEASED_KEY);
    return val === 'true';
  } catch {
    return false;
  }
};

export const setGlobalResultsReleased = (isReleased) => {
  try {
    localStorage.setItem(RESULTS_RELEASED_KEY, isReleased ? 'true' : 'false');
    // Also update all candidates
    const candidates = getCandidates();
    const updated = candidates.map(c => ({
      ...c,
      resultsReleased: isReleased,
      examResult: c.examResult ? { ...c.examResult, resultsReleased: isReleased } : null
    }));
    saveCandidates(updated);
    syncToElectronDisk();
    return true;
  } catch (err) {
    console.error('Failed to set results release status', err);
    return false;
  }
};

export const toggleCandidateResultsReleased = (candidateId) => {
  const candidates = getCandidates();
  const cand = candidates.find(c => c.id === candidateId);
  if (cand) {
    const newStatus = !cand.resultsReleased;
    cand.resultsReleased = newStatus;
    if (cand.examResult) {
      cand.examResult.resultsReleased = newStatus;
    }
    saveCandidates(candidates);
    updateCandidate(candidateId, { resultsReleased: newStatus, examResult: cand.examResult });
    syncToElectronDisk();
    return newStatus;
  }
  return false;
};

// ============================================================================
// SUPABASE REAL-TIME BACKGROUND SYNC
// Pulls live data from Supabase into memory / storage on app initialization
// ============================================================================
export const flushPendingCandidateSyncs = async () => {
  try {
    const pendingRaw = localStorage.getItem(PENDING_CANDIDATE_SYNC_KEY);
    const pendingIds = pendingRaw ? JSON.parse(pendingRaw) : [];
    if (Array.isArray(pendingIds) && pendingIds.length > 0) {
      const localAll = getCandidates();
      const remaining = [];
      for (const pid of pendingIds) {
        const cand = localAll.find(c => c.id === pid);
        if (cand) {
          const ok = await syncCandidateToCloud(cand, true);
          if (!ok) remaining.push(pid);
        }
      }
      if (remaining.length > 0) {
        localStorage.setItem(PENDING_CANDIDATE_SYNC_KEY, JSON.stringify(remaining));
      } else {
        localStorage.removeItem(PENDING_CANDIDATE_SYNC_KEY);
      }
      return remaining.length === 0;
    }
  } catch {
    // Ignore pending queue flush errors
  }
  return true;
};

const CACHE_SCOPE_KEY = 'prepcbt_cache_scope';

export const getActiveInstitutionScope = () => {
  try {
    const raw = localStorage.getItem('prepcbt_active_institution');
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || !parsed.institutionId || parsed.scope === 'platform_independent') {
      return 'platform_independent';
    }
    return parsed.institutionId;
  } catch {
    return 'platform_independent';
  }
};

export const resetTenantLocalCache = (newScope) => {
  try {
    const prevScope = localStorage.getItem(CACHE_SCOPE_KEY);
    if (prevScope === newScope) return false;
    localStorage.setItem(CACHE_SCOPE_KEY, newScope);
    localStorage.setItem(CANDIDATES_KEY, JSON.stringify([]));
    localStorage.setItem(SCHEDULED_EXAMS_KEY, JSON.stringify([]));
    localStorage.setItem(QUESTION_BANK_KEY, JSON.stringify({}));
    localStorage.removeItem('prepcbt_exam_centres');
    localStorage.removeItem('prepcbt_exam_audit_logs');
    localStorage.removeItem('prepcbt_admin_audit_logs');
    localStorage.removeItem('prepcbt_verification_history');
    return true;
  } catch {
    return false;
  }
};

export const syncFromSupabase = async () => {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) {
      // Unauthenticated visitors cannot read private tables (RLS/REVOKE); fetch public mocks only
      try {
        const { data: pubExams } = await supabase.rpc('get_public_scheduled_exams');
        if (Array.isArray(pubExams)) {
          localStorage.setItem(SCHEDULED_EXAMS_KEY, JSON.stringify(pubExams));
        }
      } catch {
        // Ignore offline/public sync errors
      }
      return;
    }

    const activeScope = getActiveInstitutionScope();
    const isPlatformScope = activeScope === 'platform_independent';
    const isScopedInstitution = !isPlatformScope && activeScope !== 'global';
    resetTenantLocalCache(activeScope);

    // 0. Flush any pending offline/failed candidate submissions before pulling remote state
    await flushPendingCandidateSyncs();

    // 1. Sync Candidates safely by merging (preserve full multi-attempt examHistory)
    const [remoteCandidates, remoteHistoryRows] = await Promise.all([
      fetchCandidates(),
      fetchExamHistory().catch(() => null)
    ]);
    const historyByCandidateId = new Map();
    if (Array.isArray(remoteHistoryRows)) {
      remoteHistoryRows.forEach(hr => {
        if (!hr?.candidateId) return;
        if (!historyByCandidateId.has(hr.candidateId)) {
          historyByCandidateId.set(hr.candidateId, []);
        }
        historyByCandidateId.get(hr.candidateId).push(hr);
      });
    }

    if (Array.isArray(remoteCandidates)) {
      const localCandidates = getCandidates();
      const localMap = new Map(localCandidates.map(c => [c.id, c]));
      const candidateMap = new Map();

      const mergeHistory = (localHist = [], remoteHist = []) => {
        const seen = new Set();
        const combined = [];
        [...localHist, ...remoteHist].forEach(att => {
          if (!att) return;
          const key = att.id || att.submittedAt;
          if (key && seen.has(key)) return;
          if (key) seen.add(key);
          combined.push(att);
        });
        return combined.sort((a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0));
      };

      // Merge remote candidates with any local history & remote exam_history rows
      remoteCandidates.forEach(remote => {
        const local = localMap.get(remote.id);
        const tableHist = historyByCandidateId.get(remote.id) || [];
        const remoteHistBase = Array.isArray(remote.examHistory) && remote.examHistory.length > 0
          ? remote.examHistory
          : (remote.examResult?.submittedAt ? [remote.examResult] : []);
        const remoteHist = mergeHistory(remoteHistBase, tableHist);

        if (local) {
          const localHist = Array.isArray(local.examHistory) && local.examHistory.length > 0
            ? local.examHistory
            : (local.examResult?.submittedAt ? [local.examResult] : []);
          const mergedHistory = mergeHistory(localHist, remoteHist);
          const latestSub = mergedHistory[0];
          const latestSubTime = latestSub?.submittedAt ? new Date(latestSub.submittedAt).getTime() : 0;
          const localLaunchTime = local.lastActiveAt ? new Date(local.lastActiveAt).getTime() : 0;

          // Never allow a stale remote 'In Progress' status to overwrite a newer local 'Completed' submission
          let resolvedStatus = remote.status || local.status || 'Pending';
          if (local.status === 'Completed' && remote.status === 'In Progress') {
            resolvedStatus = 'Completed';
          } else if (resolvedStatus === 'In Progress' && latestSubTime > 0 && localLaunchTime <= latestSubTime) {
            resolvedStatus = 'Completed';
          } else if (mergedHistory.length > 0 && resolvedStatus === 'Pending') {
            resolvedStatus = 'Completed';
          }

          candidateMap.set(remote.id, {
            ...remote,
            status: resolvedStatus,
            attemptStatus: latestSub?.submissionType === 'auto' ? 'Auto-Submitted' : (latestSub ? 'Submitted' : remote.attemptStatus),
            examHistory: mergedHistory,
            examResult: latestSub || remote.examResult || local.examResult
          });
        } else {
          const latestRemote = remoteHist[0] || remote.examResult || null;
          candidateMap.set(remote.id, {
            ...remote,
            examHistory: remoteHist,
            examResult: latestRemote
          });
        }
      });

      // Keep any local candidate that isn't on remote yet ONLY when matching the active workspace scope
      localCandidates.forEach(c => {
        if (candidateMap.has(c.id)) return;
        const isLocalIndependent = !c.institutionId && c.candidateType !== 'institutional';
        if (isPlatformScope && isLocalIndependent) {
          candidateMap.set(c.id, c);
        } else if (isScopedInstitution && c.institutionId === activeScope) {
          candidateMap.set(c.id, c);
        }
      });
      saveCandidates(Array.from(candidateMap.values()));

      // Refresh active student session if logged in
      const activeSess = getActiveStudentSession();
      if (activeSess && candidateMap.has(activeSess.id)) {
        setActiveStudentSession(candidateMap.get(activeSess.id));
      }
    }

    // 2. Sync Questions safely (preserve diagramUrl, examStandard, questionFormat, marks)
    const remoteQuestions = await fetchQuestions();
    const isSchoolScoped = activeScope !== 'global' && activeScope !== 'platform_independent';
    if (remoteQuestions && (Object.keys(remoteQuestions).length > 0 || isSchoolScoped)) {
      const localQuestions = getQuestionBank();
      const localById = new Map();
      Object.values(localQuestions).flat().forEach(lq => {
        if (lq?.id) localById.set(lq.id, lq);
      });

      const mergedBank = {};
      Object.entries(remoteQuestions).forEach(([sub, list]) => {
        mergedBank[sub] = (list || []).map(rq => {
          const lq = localById.get(rq.id);
          if (!lq) return rq;
          return {
            ...rq,
            subtopic: rq.subtopic || lq.subtopic || '',
            mockOnly: rq.mockOnly !== undefined ? rq.mockOnly : Boolean(lq.mockOnly),
            diagramUrl: rq.diagramUrl || lq.diagramUrl || '',
            examStandard: rq.examStandard && rq.examStandard !== 'ALL' ? rq.examStandard : (lq.examStandard || rq.examStandard || 'ALL'),
            questionFormat: rq.questionFormat && rq.questionFormat !== 'objective' ? rq.questionFormat : (lq.questionFormat || rq.questionFormat || 'objective'),
            marks: rq.marks || lq.marks || 1
          };
        });
      });

      if (!isSchoolScoped) {
        // Keep any locally added questions not yet in remote for platform/global mode
        Object.entries(localQuestions).forEach(([sub, list]) => {
          if (!mergedBank[sub]) mergedBank[sub] = [];
          const remoteIds = new Set(mergedBank[sub].map(q => q.id));
          (list || []).forEach(lq => {
            if (lq?.id && !remoteIds.has(lq.id)) {
              mergedBank[sub].push(lq);
            }
          });
        });
      }

      saveQuestionBank(mergedBank);
    }

    // 3. Sync Scheduled Exams safely by merging
    const remoteExams = await fetchScheduledExams();
    if (Array.isArray(remoteExams)) {
      const localExams = getScheduledExams();
      const examMap = new Map();
      remoteExams.forEach(e => examMap.set(e.id, e));
      if (!isScopedInstitution) {
        localExams.forEach(e => {
          if (!examMap.has(e.id)) {
            examMap.set(e.id, e);
          }
        });
      }
      saveScheduledExams(Array.from(examMap.values()));
    }
  } catch (err) {
    console.warn('Background Supabase sync notice:', err);
  }
};

// ============================================================================
// MULTI-ADMIN CONCURRENT SYNCHRONIZATION ENGINE
// Allows multiple examination officers/admins to work simultaneously across
// different computers or browser windows with real-time state synchronization.
// ============================================================================
export const initMultiAdminSync = (onDataUpdate) => {
  if (typeof window === 'undefined') return () => {};

  // 1. Cross-tab local storage event listener (instant local sync)
  const handleStorageChange = (e) => {
    if (
      e.key === CANDIDATES_KEY ||
      e.key === QUESTION_BANK_KEY ||
      e.key === SCHEDULED_EXAMS_KEY ||
      e.key === RESULTS_RELEASED_KEY ||
      e.key === CUSTOM_SUBJECTS_KEY
    ) {
      if (onDataUpdate) {
        onDataUpdate({ source: 'local_storage', key: e.key, timestamp: new Date().toISOString() });
      }
    }
  };
  window.addEventListener('storage', handleStorageChange);

  // 2. Periodic background Supabase sync for concurrent cloud admins (every 8 seconds)
  const syncInterval = setInterval(async () => {
    try {
      await syncFromSupabase();
      if (onDataUpdate) {
        onDataUpdate({ source: 'supabase_poll', timestamp: new Date().toISOString() });
      }
    } catch {
      // Quiet background network retry
    }
  }, 8000);

  return () => {
    window.removeEventListener('storage', handleStorageChange);
    clearInterval(syncInterval);
  };
};

// ============================================================================
// 1. QUESTION BANK STORAGE & SUPABASE SYNC
// ============================================================================

export const getQuestionBank = () => {
  try {
    const stored = localStorage.getItem(QUESTION_BANK_KEY);
    if (stored) {
      return JSON.parse(stored);
    }
  } catch (err) {
    console.error('Failed to parse question bank from localStorage', err);
  }
  // Do not seed platform demo questions into an isolated school institution's blank template
  const scope = getActiveInstitutionScope();
  if (scope !== 'global' && scope !== 'platform_independent') {
    return {};
  }
  // Fallback / seed initial questions
  try {
    localStorage.setItem(QUESTION_BANK_KEY, JSON.stringify(SEED_QUESTIONS));
  } catch (e) {
    console.warn('Unable to seed questions to localStorage', e);
  }
  return SEED_QUESTIONS;
};

export const saveQuestionBank = (bank) => {
  try {
    localStorage.setItem(QUESTION_BANK_KEY, JSON.stringify(bank));
    syncToElectronDisk();
  } catch (err) {
    console.error('Failed to save question bank to localStorage', err);
  }
};

export const addQuestion = (question) => {
  const bank = getQuestionBank();
  const sub = question.subject || 'english';
  if (!bank[sub]) {
    bank[sub] = [];
  }
  const newQ = {
    ...question,
    id: question.id || `q-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`
  };
  bank[sub].unshift(newQ);
  saveQuestionBank(bank);

  // Sync to Supabase in real-time
  createQuestion(newQ).catch(e => console.warn('Supabase question write error', e));

  return newQ;
};

export const updateQuestion = (id, updatedFields) => {
  const bank = getQuestionBank();
  let found = false;
  let targetQ = null;

  for (const sub of Object.keys(bank)) {
    const idx = bank[sub].findIndex(q => q.id === id);
    if (idx !== -1) {
      bank[sub][idx] = { ...bank[sub][idx], ...updatedFields };
      targetQ = bank[sub][idx];
      found = true;
      break;
    }
  }
  if (found) {
    saveQuestionBank(bank);
    // Sync to Supabase in real-time (send full targetQ so diagramUrl & metadata stay intact)
    if (targetQ) {
      updateQuestionRecord(id, targetQ).catch(e => console.warn('Supabase question update error', e));
    }
  }
  return found;
};

export const deleteQuestion = (id) => {
  const bank = getQuestionBank();
  for (const sub of Object.keys(bank)) {
    const beforeCount = bank[sub].length;
    bank[sub] = bank[sub].filter(q => q.id !== id);
    if (bank[sub].length !== beforeCount) {
      saveQuestionBank(bank);
      // Sync to Supabase in real-time
      deleteQuestionRecord(id).catch(e => console.warn('Supabase question delete error', e));
      return true;
    }
  }
  return false;
};

export const bulkDeleteQuestions = (ids) => {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const idSet = new Set(ids);
  const bank = getQuestionBank();
  let deletedCount = 0;

  for (const sub of Object.keys(bank)) {
    const beforeCount = bank[sub].length;
    bank[sub] = bank[sub].filter(q => !idSet.has(q.id));
    deletedCount += beforeCount - bank[sub].length;
  }

  if (deletedCount > 0) {
    saveQuestionBank(bank);
    ids.forEach((id) => {
      deleteQuestionRecord(id).catch(e => console.warn('Supabase bulk question delete error', e));
    });
  }
  return deletedCount;
};

export const bulkClassifyQuestions = (ids, { topic, subtopic, difficulty } = {}) => {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const idSet = new Set(ids);
  const bank = getQuestionBank();
  let updatedCount = 0;
  const updatedQuestions = [];

  for (const sub of Object.keys(bank)) {
    bank[sub] = (bank[sub] || []).map(q => {
      if (idSet.has(q.id)) {
        updatedCount++;
        const nextQ = {
          ...q,
          ...(topic !== undefined && topic.trim() ? { topic: topic.trim() } : {}),
          ...(subtopic !== undefined ? { subtopic: subtopic.trim() } : {}),
          ...(difficulty ? { difficulty } : {})
        };
        updatedQuestions.push(nextQ);
        return nextQ;
      }
      return q;
    });
  }

  if (updatedCount > 0) {
    saveQuestionBank(bank);
    updatedQuestions.forEach(q => {
      modifyQuestion(q.id, { topic: q.topic, difficulty: q.difficulty }).catch(e =>
        console.warn('Supabase classify update error', e)
      );
    });
  }
  return updatedCount;
};

export const bulkSetQuestionsMockOnly = (ids, mockOnly) => {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const idSet = new Set(ids);
  const bank = getQuestionBank();
  let updatedCount = 0;
  const updatedQuestions = [];

  for (const sub of Object.keys(bank)) {
    bank[sub] = (bank[sub] || []).map(q => {
      if (idSet.has(q.id) && Boolean(q.mockOnly) !== Boolean(mockOnly)) {
        updatedCount++;
        const nextQ = { ...q, mockOnly: Boolean(mockOnly) };
        updatedQuestions.push(nextQ);
        return nextQ;
      }
      return q;
    });
  }

  if (updatedCount > 0) {
    saveQuestionBank(bank);
    updatedQuestions.forEach(q => {
      modifyQuestion(q.id, { mockOnly: q.mockOnly }).catch(e =>
        console.warn('Supabase mockOnly update error', e)
      );
    });
  }
  return updatedCount;
};

export const releaseExamMockQuestionsToGeneralBank = (exam) => {
  if (!exam) return 0;
  const resolved = resolveLiveScheduledExamQuestions(exam);
  const mockOnlyIds = [];
  Object.values(resolved).forEach(list => {
    (list || []).forEach(q => {
      if (q && q.id && q.mockOnly) {
        mockOnlyIds.push(q.id);
      }
    });
  });
  if (mockOnlyIds.length === 0) return 0;
  return bulkSetQuestionsMockOnly(mockOnlyIds, false);
};

// Mock-only questions remain secluded until explicitly approved by an admin via releaseExamMockQuestionsToGeneralBank().
export const autoReleaseExpiredMockQuestions = () => 0;

export const bulkAddQuestions = async (newQuestions) => {
  const list = Array.isArray(newQuestions) ? newQuestions : [];
  const invalid = list.filter((q) => {
    if (!q || !q.subject || !String(q.question || '').trim()) return true;
    const isTheory = String(q.questionFormat || '').toLowerCase() === 'theory';
    if (isTheory) return false;
    return !Array.isArray(q.options) || q.options.length === 0 || !q.correctOption;
  });
  if (invalid.length > 0) {
    return {
      success: false,
      importedCount: 0,
      confirmedIds: [],
      failedRecords: list,
      error: new Error(`${invalid.length} question(s) are missing required fields (subject, question, and for objective questions: options & correctOption).`)
    };
  }

  let count = 0;
  const formattedList = list.map((q) => ({
    ...q,
    id: q.id || `q-imp-${Date.now()}-${count++}-${Math.random().toString(36).substr(2, 6)}`
  }));

  const res = await bulkCreateQuestions(formattedList, { chunkSize: 100 });
  const confirmedSet = new Set(res.confirmedIds || []);

  if (confirmedSet.size > 0) {
    const bank = getQuestionBank();
    formattedList.forEach((formatted) => {
      if (!confirmedSet.has(formatted.id)) return;
      const sub = (formatted.subject || 'english').toLowerCase();
      if (!bank[sub]) bank[sub] = [];
      if (!bank[sub].some((existing) => existing && existing.id === formatted.id)) {
        bank[sub].unshift(formatted);
      }
    });
    saveQuestionBank(bank);
  }

  return {
    success: Boolean(res.success),
    importedCount: confirmedSet.size,
    confirmedIds: res.confirmedIds || [],
    failedRecords: res.failedRecords || [],
    error: res.error || null
  };
};

export const recoverImportedQuestions = async (questions) => {
  const list = Array.isArray(questions) ? questions : [];
  if (list.some((q) => !q || !q.id)) {
    return {
      success: false,
      error: new Error('Every recovery question record must preserve its original ID.')
    };
  }
  const res = await recoverQuestionsViaRpc(list);
  if (!res.success) return res;

  const bank = getQuestionBank();
  list.forEach((q) => {
    const sub = (q.subject || 'english').toLowerCase();
    if (!bank[sub]) bank[sub] = [];
    if (!bank[sub].some((existing) => existing && existing.id === q.id)) {
      bank[sub].unshift(q);
    }
  });
  saveQuestionBank(bank);
  return res;
};

// ============================================================================
// 2. SCHEDULED EXAMS STORAGE & SUPABASE SYNC
// ============================================================================

const getSeedExams = () => {
  return [];
};

export const getScheduledExams = () => {
  try {
    const stored = localStorage.getItem(SCHEDULED_EXAMS_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      const cleaned = Array.isArray(parsed)
        ? parsed.filter(e => e && e.id !== 'exam-seed-national-mock-1')
        : [];
      if (Array.isArray(parsed) && cleaned.length !== parsed.length) {
        try {
          localStorage.setItem(SCHEDULED_EXAMS_KEY, JSON.stringify(cleaned));
        } catch {}
      }
      return cleaned;
    }
  } catch (err) {
    console.error('Failed to parse scheduled exams', err);
  }
  const defaultExams = getSeedExams();
  try {
    localStorage.setItem(SCHEDULED_EXAMS_KEY, JSON.stringify(defaultExams));
  } catch (e) {
    console.warn('Unable to seed scheduled exams to localStorage', e);
  }
  return defaultExams;
};

export const saveScheduledExams = (exams) => {
  try {
    localStorage.setItem(SCHEDULED_EXAMS_KEY, JSON.stringify(exams));
    syncToElectronDisk();
  } catch (err) {
    console.error('Failed to save scheduled exams', err);
  }
};

export const saveScheduledExamAuthoritatively = async (exam, isUpdate = false) => {
  const res = await saveScheduledExamViaRpc(exam, isUpdate);
  if (!res.success) {
    return { success: false, error: res.error };
  }
  const savedId = res.data?.id || exam.id;
  const savedQbs = res.data?.questionsBySubject || exam.questionsBySubject;
  const exams = getScheduledExams();
  if (isUpdate) {
    const idx = exams.findIndex((e) => e.id === savedId);
    const updated = {
      ...(idx >= 0 ? exams[idx] : {}),
      ...exam,
      id: savedId,
      questionsBySubject: savedQbs,
      updatedAt: new Date().toISOString()
    };
    if (idx >= 0) exams[idx] = updated;
    else exams.unshift(updated);
    saveScheduledExams(exams);
    return { success: true, exam: updated };
  }
  const newExam = {
    ...exam,
    id: savedId,
    questionsBySubject: savedQbs,
    submissions: exam.submissions || [],
    createdAt: exam.createdAt || new Date().toISOString()
  };
  exams.unshift(newExam);
  saveScheduledExams(exams);
  return { success: true, exam: newExam };
};

export const addScheduledExam = (exam) => {
  const exams = getScheduledExams();
  const newExam = {
    ...exam,
    id: exam.id || `exam-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    submissions: exam.submissions || [],
    createdAt: exam.createdAt || new Date().toISOString()
  };
  exams.unshift(newExam);
  saveScheduledExams(exams);

  // Sync to Supabase in real-time
  createScheduledExam(newExam).catch(e => console.warn('Supabase scheduled exam write error', e));

  return newExam;
};

export const updateScheduledExam = (id, updates) => {
  const exams = getScheduledExams();
  const idx = exams.findIndex(e => e.id === id);
  if (idx === -1) return null;

  const updated = {
    ...exams[idx],
    ...updates,
    updatedAt: new Date().toISOString()
  };
  exams[idx] = updated;
  saveScheduledExams(exams);

  updateScheduledExamRecord(id, updates).catch(e =>
    console.warn('Supabase scheduled exam update error', e)
  );

  return updated;
};

/**
 * Resolve fresh, up-to-date questions from the Question Bank for a scheduled mock
 * so any additions, edits, or replacements in the Question Bank are reflected immediately.
 */
export const resolveLiveScheduledExamQuestions = (exam) => {
  if (!exam) return {};
  const bank = getQuestionBank();
  const subjectIds = exam.subjectIds || Object.keys(exam.questionsBySubject || {});
  const strategy = exam.selectionStrategy || 'jamb_standard';
  const storedBySub = exam.questionsBySubject || {};
  const counts = exam.questionCounts || {};
  const selectedTopics = exam.selectedTopics || {};
  const resolved = {};

  subjectIds.forEach(subId => {
    const livePool = bank[subId] || [];
    const configured = Array.isArray(storedBySub[subId]) ? storedBySub[subId] : [];

    // Always prefer administrator-configured questions when present (regardless of selectionStrategy)
    if (configured.length > 0) {
      if (livePool.length > 0) {
        const liveById = new Map(livePool.map(q => [q.id, q]));
        resolved[subId] = configured
          .map(oldQ => {
            const qid = typeof oldQ === 'string' ? oldQ : oldQ?.id;
            return (qid && liveById.get(qid)) || (typeof oldQ === 'object' ? oldQ : null);
          })
          .filter(Boolean);
      } else {
        resolved[subId] = configured;
      }
      return;
    }

    if (livePool.length === 0) {
      resolved[subId] = [];
      return;
    }

    let pool = [...livePool];
    const topicsForSub = selectedTopics[subId];
    if (strategy === 'topic_filter' && Array.isArray(topicsForSub) && topicsForSub.length > 0) {
      const filtered = pool.filter(q => q.topic && topicsForSub.includes(q.topic));
      if (filtered.length > 0) pool = filtered;
    }

    if (strategy === 'all') {
      resolved[subId] = pool;
      return;
    }

    const targetCount = Number(counts[subId]) || (subId === 'english' ? 60 : (counts.defaultOther || 40));
    resolved[subId] = pool.slice(0, targetCount);
  });

  return resolved;
};

export const deleteScheduledExam = (id) => {
  const exams = getScheduledExams();
  const filtered = exams.filter(e => e.id !== id);
  saveScheduledExams(filtered);

  // Sync to Supabase in real-time
  deleteScheduledExamRecord(id).catch(e => console.warn('Supabase scheduled exam delete error', e));

  return filtered;
};

export const findExamByPin = (pin) => {
  const exams = getScheduledExams();
  const cleanPin = String(pin).replace(/[^0-9]/g, '');
  return exams.find(e => String(e.accessCode).replace(/[^0-9]/g, '') === cleanPin);
};

export const recordExamSubmission = (examId, submission) => {
  const exams = getScheduledExams();
  const exam = exams.find(e => e.id === examId);
  if (exam) {
    if (!exam.submissions) exam.submissions = [];
    // Prevent duplicate submission for the same candidate in the same scheduled exam
    const regLower = submission.candidateId ? String(submission.candidateId).toLowerCase() : null;
    const isDuplicate = exam.submissions.some(s =>
      (submission.id && s.id === submission.id) ||
      (submission.candidateRecordId && s.candidateRecordId === submission.candidateRecordId) ||
      (regLower && s.candidateId && String(s.candidateId).toLowerCase() === regLower)
    );
    if (isDuplicate) return true;

    const newSubmission = {
      id: submission.id || `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ...submission,
      resultsReleased: false, // Scheduled mock results ALWAYS require admin approval
      submittedAt: submission.submittedAt || new Date().toISOString()
    };
    exam.submissions.unshift(newSubmission);
    saveScheduledExams(exams);

    // Sync to Supabase in real-time
    updateScheduledExamRecord(examId, { submissions: exam.submissions }).catch(e =>
      console.warn('Supabase exam submission write error', e)
    );

    return true;
  }
  return false;
};

export const approveScheduledExamResults = (examId, targetCandidateRegOrId = null) => {
  const exams = getScheduledExams();
  const exam = exams.find(e => e.id === examId);
  if (!exam || !Array.isArray(exam.submissions)) return 0;

  let approvedCount = 0;
  const approvedRegs = new Set();
  const approvedRecordIds = new Set();

  exam.submissions = exam.submissions.map(sub => {
    const matchesTarget = !targetCandidateRegOrId ||
      sub.id === targetCandidateRegOrId ||
      sub.candidateId === targetCandidateRegOrId ||
      sub.candidateRecordId === targetCandidateRegOrId;

    if (matchesTarget) {
      if (!sub.resultsReleased) approvedCount++;
      if (sub.candidateId) approvedRegs.add(String(sub.candidateId).toLowerCase());
      if (sub.candidateRecordId) approvedRecordIds.add(sub.candidateRecordId);
      return {
        ...sub,
        resultsReleased: true,
        approvedAt: sub.approvedAt || new Date().toISOString()
      };
    }
    return sub;
  });

  saveScheduledExams(exams);
  updateScheduledExamRecord(examId, { submissions: exam.submissions }).catch(e =>
    console.warn('Supabase scheduled exam approval sync error', e)
  );

  // Also release matching candidate attempts so students can check with username & password
  const candidates = getCandidates();
  let candChanged = false;
  const updatedCandidates = candidates.map(c => {
    const matchesCandidate =
      approvedRecordIds.has(c.id) ||
      (c.username && approvedRegs.has(String(c.username).toLowerCase())) ||
      (!targetCandidateRegOrId && c.scheduledExamId === examId);

    if (!matchesCandidate) return c;

    let touched = false;
    const history = Array.isArray(c.examHistory) ? c.examHistory.map(att => {
      if (att.scheduledExamId === examId && !att.resultsReleased) {
        touched = true;
        return { ...att, resultsReleased: true, approvedAt: new Date().toISOString() };
      }
      return att;
    }) : c.examHistory;

    let examResult = c.examResult;
    if (examResult && examResult.scheduledExamId === examId && !examResult.resultsReleased) {
      touched = true;
      examResult = { ...examResult, resultsReleased: true, approvedAt: new Date().toISOString() };
    }

    if (touched || (!targetCandidateRegOrId && c.scheduledExamId === examId)) {
      candChanged = true;
      const nextCand = {
        ...c,
        resultsReleased: true,
        examHistory: history,
        examResult
      };
      updateCandidateRecord(c.id, {
        resultsReleased: true,
        examResult,
        examHistory: history
      }).catch(e => console.warn('Supabase candidate approval sync error', e));

      // Update active session if currently signed in
      const currentSession = getActiveStudentSession();
      if (currentSession && (currentSession.id === c.id || currentSession.username === c.username)) {
        setActiveStudentSession(nextCand);
      }
      return nextCand;
    }
    return c;
  });

  if (candChanged) {
    saveCandidates(updatedCandidates);
  }

  return approvedCount;
};

/**
 * Compute a student's own rank within a scheduled mock (returns only rank & total count)
 */
export const getStudentScheduledRank = (scheduledExamId, candidateReg, candidateRecordId = null) => {
  if (!scheduledExamId) return null;
  const exams = getScheduledExams();
  const exam = exams.find(e => e.id === scheduledExamId);
  if (!exam || !Array.isArray(exam.submissions) || exam.submissions.length === 0) return null;

  const ranked = [...exam.submissions].sort((a, b) => {
    const scoreDiff = (Number(b.totalScore) || 0) - (Number(a.totalScore) || 0);
    if (scoreDiff !== 0) return scoreDiff;
    const pctDiff = (Number(b.percentage) || 0) - (Number(a.percentage) || 0);
    if (pctDiff !== 0) return pctDiff;
    return (Number(a.timeSpentSeconds) || 999999) - (Number(b.timeSpentSeconds) || 999999);
  });

  const regLower = candidateReg ? String(candidateReg).toLowerCase() : null;
  const idx = ranked.findIndex(sub =>
    (candidateRecordId && sub.candidateRecordId === candidateRecordId) ||
    (regLower && sub.candidateId && String(sub.candidateId).toLowerCase() === regLower)
  );

  if (idx === -1) return null;
  return {
    rank: idx + 1,
    totalCandidates: ranked.length,
    examTitle: exam.title
  };
};

// ============================================================================
// 3. CANDIDATE MANAGEMENT & AUTHENTICATION
// ============================================================================

export const generateCandidateRegNo = (examType = 'JAMB UTME') => {
  const prefix = examType.includes('WASSCE') ? 'WA/2026' : 'JAMB/2026';
  const serial = Math.floor(100 + Math.random() * 900);
  return `${prefix}/${serial}`;
};

export const generateStrongPassword = (length = 10) => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%&*?';
  const all = upper + lower + digits + special;

  const chars = [
    upper[Math.floor(Math.random() * upper.length)],
    lower[Math.floor(Math.random() * lower.length)],
    digits[Math.floor(Math.random() * digits.length)],
    special[Math.floor(Math.random() * special.length)],
  ];

  const targetLen = Math.max(8, length);
  while (chars.length < targetLen) {
    chars.push(all[Math.floor(Math.random() * all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
};

export const isStrongPassword = (password) => {
  if (!password || typeof password !== 'string') return false;
  const trimmed = password.trim();
  return (
    trimmed.length >= 8 &&
    /[A-Za-z]/.test(trimmed) &&
    /[0-9]/.test(trimmed) &&
    /[^A-Za-z0-9]/.test(trimmed)
  );
};

export const generateCandidatePasscode = () => {
  return generateStrongPassword(10);
};

const getSeedCandidates = () => {
  return [];
};

export const getCandidates = () => {
  try {
    const stored = localStorage.getItem(CANDIDATES_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      // Automatically purge any dummy ping test artifacts or legacy seed candidates
      const cleaned = parsed.filter(c => 
        !c.fullName?.toLowerCase().includes('ping') && 
        !c.username?.toLowerCase().includes('ping') && 
        !c.id?.startsWith('test-ping') &&
        !c.id?.startsWith('cand-seed-')
      );
      if (cleaned.length !== parsed.length) {
        try {
          localStorage.setItem(CANDIDATES_KEY, JSON.stringify(cleaned));
        } catch {}
      }
      return cleaned;
    }
  } catch (err) {
    console.error('Failed to parse candidates from localStorage', err);
  }
  const defaultCandidates = getSeedCandidates();
  try {
    localStorage.setItem(CANDIDATES_KEY, JSON.stringify(defaultCandidates));
  } catch (e) {
    console.warn('Unable to seed candidates to localStorage', e);
  }
  return defaultCandidates;
};

export const saveCandidates = (candidates) => {
  try {
    localStorage.setItem(CANDIDATES_KEY, JSON.stringify(candidates));
    syncToElectronDisk();
  } catch (err) {
    console.error('Failed to save candidates to localStorage', err);
  }
};

export const addCandidate = (candidateData, options = {}) => {
  const candidates = getCandidates();
  const examType = candidateData.examType || 'JAMB UTME';
  const newCandidate = {
    ...candidateData,
    id: candidateData.id || `cand-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    username: candidateData.username?.trim() || generateCandidateRegNo(examType),
    password: candidateData.password?.trim() || generateCandidatePasscode(),
    email: candidateData.email?.trim() || '',
    resultsReleased: candidateData.resultsReleased ?? getGlobalResultsReleased(),
    registeredSubjects: candidateData.registeredSubjects && candidateData.registeredSubjects.length > 0
      ? candidateData.registeredSubjects
      : ['english', 'mathematics', 'physics', 'chemistry'],
    status: candidateData.status || 'Pending',
    examResult: candidateData.examResult || null,
    examHistory: Array.isArray(candidateData.examHistory) ? candidateData.examHistory : [],
    registeredAt: candidateData.registeredAt || new Date().toISOString()
  };
  candidates.unshift(newCandidate);
  saveCandidates(candidates);

  // Sync to Supabase in real-time unless already persisted via an authoritative RPC
  if (!options?.skipCloudSync) {
    createCandidate(newCandidate).catch(e => console.warn('Supabase candidate create error', e));
  }

  return newCandidate;
};

export const updateCandidate = (id, fields) => {
  const candidates = getCandidates();
  const idx = candidates.findIndex(c => c.id === id);
  if (idx !== -1) {
    candidates[idx] = { ...candidates[idx], ...fields };
    saveCandidates(candidates);

    // Sync to Supabase in real-time
    updateCandidateRecord(id, fields).catch(e => console.warn('Supabase candidate update error', e));

    return candidates[idx];
  }
  return null;
};

export const deleteCandidate = (id) => {
  const candidates = getCandidates();
  const filtered = candidates.filter(c => c.id !== id);
  saveCandidates(filtered);

  // Sync to Supabase in real-time
  deleteCandidateRecord(id).catch(e => console.warn('Supabase candidate delete error', e));

  return filtered;
};

export const resetCandidateExam = (candidateId) => {
  const candidates = getCandidates();
  const candidate = candidates.find(c => c.id === candidateId);
  if (candidate) {
    candidate.status = 'Pending';
    candidate.examResult = null;
    saveCandidates(candidates);

    // Sync to Supabase in real-time
    updateCandidateRecord(candidateId, { status: 'Pending', examResult: null }).catch(e =>
      console.warn('Supabase reset exam error', e)
    );

    return true;
  }
  return false;
};

export const getAvailableTopicsForSubject = (subId, { excludeMockOnly = false } = {}) => {
  const bank = getQuestionBank();
  const list = bank[subId] || [];
  const topicMap = new Map();
  list.forEach(q => {
    if (excludeMockOnly && q.mockOnly) return;
    if (q.topic && q.topic.trim()) {
      const t = q.topic.trim();
      topicMap.set(t, (topicMap.get(t) || 0) + 1);
    }
  });
  return Array.from(topicMap.entries()).map(([name, count]) => ({ name, count }));
};

export const findCandidateByCredentials = (usernameOrEmailOrReg, password) => {
  if (!usernameOrEmailOrReg || !password) return null;
  const candidates = getCandidates();
  
  const cleanInput = usernameOrEmailOrReg.trim().toLowerCase();
  const strippedInput = cleanInput.replace(/[^a-z0-9]/g, '');

  const cleanPass = password.trim().toLowerCase();
  const strippedPass = cleanPass.replace(/[^a-z0-9]/g, '');

  return candidates.find(c => {
    const candUser = (c.username || '').trim().toLowerCase();
    const candUserStripped = candUser.replace(/[^a-z0-9]/g, '');
    const candEmail = (c.email || '').trim().toLowerCase();

    // Match Registration Number, Raw username, or Registered Email
    const matchIdentifier = candUser === cleanInput || 
      (strippedInput.length > 0 && candUserStripped === strippedInput) ||
      (candEmail.length > 0 && candEmail === cleanInput);

    const candPass = (c.password || '').trim().toLowerCase();
    const candPassStripped = candPass.replace(/[^a-z0-9]/g, '');
    const matchPassword = candPass === cleanPass || (strippedPass.length > 0 && candPassStripped === strippedPass);

    return matchIdentifier && matchPassword;
  }) || null;
};

export const findCandidateByEmail = (email) => {
  if (!email) return null;
  const candidates = getCandidates();
  const cleanEmail = email.trim().toLowerCase();
  return candidates.find(c => (c.email || '').trim().toLowerCase() === cleanEmail) || null;
};

export const findCandidateByUsername = (username) => {
  if (!username) return null;
  const candidates = getCandidates();
  const cleanUsername = username.trim().toLowerCase();
  return candidates.find(c => (c.username || '').trim().toLowerCase() === cleanUsername) || null;
};

export const generateUsernameFromEmail = (email) => {
  const rawBase = (email || 'student').split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const base = rawBase.length >= 3 ? rawBase : `student${rawBase}`;
  if (!findCandidateByUsername(base)) return base;
  let suffix = Math.floor(10 + Math.random() * 90);
  while (findCandidateByUsername(`${base}${suffix}`)) {
    suffix = Math.floor(100 + Math.random() * 9000);
  }
  return `${base}${suffix}`;
};

export const bulkAddCandidates = (newCandidates) => {
  const candidates = getCandidates();
  let added = 0;
  newCandidates.forEach(c => {
    const examType = c.examType || 'JAMB UTME';
    const candObj = {
      ...c,
      id: c.id || `cand-${Date.now()}-${added++}-${Math.random().toString(36).substr(2, 5)}`,
      username: c.username?.trim() || generateCandidateRegNo(examType),
      password: c.password?.trim() || generateCandidatePasscode(),
      email: c.email?.trim() || '',
      resultsReleased: c.resultsReleased ?? getGlobalResultsReleased(),
      registeredSubjects: c.registeredSubjects || ['english', 'mathematics', 'physics', 'chemistry'],
      status: c.status || 'Pending',
      examResult: null,
      registeredAt: new Date().toISOString()
    };
    candidates.unshift(candObj);
    // Sync to Supabase
    createCandidate(candObj).catch(e => console.warn('Supabase bulk candidate write error', e));
  });
  saveCandidates(candidates);
  return newCandidates.length;
};

export const STUDENT_SESSION_KEY = 'prepcbt_active_student';

export const getActiveStudentSession = () => {
  try {
    const raw = localStorage.getItem(STUDENT_SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    const candidates = getCandidates();
    return candidates.find(c => c.id === session.id || c.username === session.username || (c.email && c.email.toLowerCase() === session.email?.toLowerCase())) || session;
  } catch {
    return null;
  }
};

export const setActiveStudentSession = (student) => {
  try {
    if (student) {
      localStorage.setItem(STUDENT_SESSION_KEY, JSON.stringify(student));
    } else {
      localStorage.removeItem(STUDENT_SESSION_KEY);
    }
  } catch (e) {
    console.warn('Failed to save student session to localStorage', e);
  }
};

export const clearActiveStudentSession = () => {
  try {
    localStorage.removeItem(STUDENT_SESSION_KEY);
  } catch {}
};

const PENDING_CANDIDATE_SYNC_KEY = 'prepcbt_pending_candidate_sync';

const stripHeavyExamFields = (att) => {
  if (!att || typeof att !== 'object') return att;
  const { examQuestionsBySubject: _qbs, examHistory: _nested, examConfig, ...rest } = att;
  if (examConfig && typeof examConfig === 'object') {
    const { questionsBySubject: _cfgQbs, ...restCfg } = examConfig;
    return { ...rest, examConfig: restCfg };
  }
  return rest;
};

export const syncCandidateToCloud = async (candidate, skipQueueOnFail = false) => {
  if (!candidate || !candidate.id) return false;
  const compactResultForCloud = candidate.examResult ? stripHeavyExamFields(candidate.examResult) : null;
  const compactHistoryForCloud = Array.isArray(candidate.examHistory)
    ? candidate.examHistory.map(stripHeavyExamFields)
    : [];

  const attemptSync = async () => {
    const updated = await updateCandidateRecord(candidate.id, {
      status: candidate.status || 'Completed',
      resultsReleased: candidate.resultsReleased,
      email: candidate.email || '',
      examResult: compactResultForCloud,
      examHistory: compactHistoryForCloud
    });

    if (updated) return true;

    // Fallback to upsert in case initial createCandidate had not landed yet
    const upserted = await createCandidate({
      ...candidate,
      examResult: compactResultForCloud,
      examHistory: compactHistoryForCloud
    });
    return Boolean(upserted?.success);
  };

  try {
    if (await attemptSync()) return true;
    // Brief retry on transient network hiccup
    await new Promise(resolve => setTimeout(resolve, 600));
    if (await attemptSync()) return true;
  } catch (e) {
    console.warn('Supabase candidate cloud sync error:', e);
  }

  if (!skipQueueOnFail) {
    try {
      const raw = localStorage.getItem(PENDING_CANDIDATE_SYNC_KEY);
      const list = raw ? JSON.parse(raw) : [];
      if (Array.isArray(list) && !list.includes(candidate.id)) {
        list.push(candidate.id);
        localStorage.setItem(PENDING_CANDIDATE_SYNC_KEY, JSON.stringify(list));
      }
    } catch {}
  }
  return false;
};

export const recordCandidateSubmission = (candidateId, resultData) => {
  const candidates = getCandidates();
  const candidate = candidates.find(c => c.id === candidateId || c.username === candidateId);
  if (candidate) {
    const isScheduled = Boolean(resultData.isScheduled || resultData.scheduledExamId);
    const isSelfReg = candidate.isSelfRegistered || 
                      candidate.category?.toLowerCase().includes('self') || 
                      candidate.category?.toLowerCase().includes('practice') || 
                      candidate.category?.toLowerCase().includes('online') ||
                      resultData.isSelfRegistered;

    // Scheduled mock results are NEVER released automatically — they require admin approval
    const isReleased = isScheduled
      ? false
      : (isSelfReg ? true : (candidate.resultsReleased ?? getGlobalResultsReleased()));

    const attemptId = resultData.attemptId || `attempt-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;

    // Idempotent check: if this exact attemptId was already recorded, return existing candidate without duplicating
    const existingHistory = Array.isArray(candidate.examHistory) ? candidate.examHistory : [];
    if (existingHistory.some(h => h && h.id === attemptId)) {
      return candidate;
    }

    const submittedAt = resultData.submittedAt || new Date().toISOString();
    const refSeed = `${candidate.username || candidate.id}::${attemptId}::${resultData.totalScore ?? ''}`;
    let refHash = 2166136261;
    for (let i = 0; i < refSeed.length; i++) {
      refHash ^= refSeed.charCodeAt(i);
      refHash = Math.imul(refHash, 16777619);
    }
    const verificationRef = `PCBT-${(refHash >>> 0).toString(36).toUpperCase().padStart(7, '0').slice(0, 7)}`;

    const finalResultData = {
      id: attemptId,
      verificationRef,
      ...resultData,
      isScheduled,
      scheduledExamId: resultData.scheduledExamId || null,
      scheduledExamTitle: resultData.scheduledExamTitle || null,
      submittedAt,
      submissionType: resultData.submissionType || 'manual',
      email: candidate.email || '',
      resultsReleased: isReleased,
      examType: resultData.examConfig?.examType || candidate.examType || 'JAMB UTME'
    };

    // Store in multi-attempt examHistory array
    const history = Array.isArray(candidate.examHistory) ? [...candidate.examHistory] : [];
    if (candidate.examResult && !history.some(h => (h.id && h.id === candidate.examResult.id) || (h.submittedAt && h.submittedAt === candidate.examResult.submittedAt))) {
      history.push(candidate.examResult);
    }
    candidate.examHistory = [finalResultData, ...history];
    candidate.examResult = finalResultData;
    candidate.resultsReleased = isReleased;
    candidate.status = 'Completed';
    candidate.attemptStatus = finalResultData.submissionType === 'auto' ? 'Auto-Submitted' : 'Submitted';
    candidate.lastActiveAt = finalResultData.submittedAt;
    saveCandidates(candidates);

    // Update active student session if matching
    const currentSession = getActiveStudentSession();
    if (currentSession && (currentSession.id === candidate.id || currentSession.username === candidate.username)) {
      setActiveStudentSession(candidate);
    }

    return candidate;
  }
  return null;
};
