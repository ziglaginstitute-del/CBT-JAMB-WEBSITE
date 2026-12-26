const EXAM_AUDIT_LOGS_KEY = 'prepcbt_exam_audit_logs';
const ADMIN_AUDIT_LOGS_KEY = 'prepcbt_admin_audit_logs';
const MAX_EXAM_LOGS = 500;
const MAX_ADMIN_LOGS = 300;

const readJsonList = (key) => {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeJsonList = (key, list) => {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
};

export const logExamEvent = ({
  attemptId = '',
  candidateId = '',
  candidateName = '',
  username = '',
  examTitle = '',
  eventType,
  details = ''
}) => {
  if (!eventType) return null;
  const entry = {
    id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    attemptId,
    candidateId,
    candidateName,
    username,
    examTitle,
    eventType,
    details
  };
  const existing = readJsonList(EXAM_AUDIT_LOGS_KEY);
  const updated = [entry, ...existing].slice(0, MAX_EXAM_LOGS);
  writeJsonList(EXAM_AUDIT_LOGS_KEY, updated);
  return entry;
};

export const getExamAuditLogs = () => readJsonList(EXAM_AUDIT_LOGS_KEY);

export const logAdminAction = ({ action, target = '', details = '' }) => {
  if (!action) return null;
  const entry = {
    id: `adm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    actor: 'Administrator',
    action,
    target,
    details
  };
  const existing = readJsonList(ADMIN_AUDIT_LOGS_KEY);
  const updated = [entry, ...existing].slice(0, MAX_ADMIN_LOGS);
  writeJsonList(ADMIN_AUDIT_LOGS_KEY, updated);
  return entry;
};

export const getAdminAuditLogs = () => readJsonList(ADMIN_AUDIT_LOGS_KEY);

export const summarizeAttemptAudit = (attemptId) => {
  if (!attemptId) {
    return {
      refreshCount: 0,
      offlineCount: 0,
      reconnectCount: 0,
      tabHiddenCount: 0,
      startedAt: null,
      submittedAt: null,
      eventCount: 0
    };
  }
  const events = getExamAuditLogs()
    .filter((e) => e.attemptId === attemptId)
    .reverse();

  return {
    refreshCount: events.filter((e) => e.eventType === 'session_restored').length,
    offlineCount: events.filter((e) => e.eventType === 'network_offline').length,
    reconnectCount: events.filter((e) => e.eventType === 'network_reconnected').length,
    tabHiddenCount: events.filter((e) => e.eventType === 'tab_hidden').length,
    startedAt: events.find((e) => e.eventType === 'exam_started')?.timestamp || null,
    submittedAt:
      [...events].reverse().find((e) => e.eventType === 'exam_submitted' || e.eventType === 'exam_auto_submitted')?.timestamp || null,
    eventCount: events.length
  };
};
