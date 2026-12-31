import { submitCandidateAttemptViaRpc } from '../services/supabaseService';

const OFFLINE_OUTBOX_KEY = 'prepcbt_offline_submission_outbox_v1';

const readOutbox = () => {
  try {
    const raw = localStorage.getItem(OFFLINE_OUTBOX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeOutbox = (items) => {
  try {
    localStorage.setItem(OFFLINE_OUTBOX_KEY, JSON.stringify(items || []));
  } catch (err) {
    console.warn('Could not persist offline submission outbox:', err);
  }
};

export const isLikelyNetworkError = (err) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err) return false;
  if (err.name === 'TypeError') return true;
  const msg = String(err.message || '');
  const code = err.code ? String(err.code) : '';
  return !code && /failed to fetch|networkerror|network request failed|load failed|timeout|offline|internet/i.test(msg);
};

export const enqueueOfflineSubmission = (payload) => {
  if (!payload?.attemptId) return null;
  const items = readOutbox().filter((it) => it.attemptId !== payload.attemptId);
  const entry = {
    ...payload,
    queuedAt: payload.queuedAt || new Date().toISOString(),
    lastError: payload.lastError || null,
    terminalError: null
  };
  items.push(entry);
  writeOutbox(items);
  return entry;
};

export const getOfflineOutbox = (candidateId = null) => {
  const items = readOutbox();
  if (!candidateId) return items;
  return items.filter((it) => it.candidateId === candidateId);
};

export const removeOfflineSubmission = (attemptId) => {
  const next = readOutbox().filter((it) => it.attemptId !== attemptId);
  writeOutbox(next);
};

export const flushOfflineOutbox = async ({ candidateId = null, onSynced = null } = {}) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, remainingCount: getOfflineOutbox(candidateId).length, offline: true };
  }

  const allItems = readOutbox();
  const targets = candidateId ? allItems.filter((it) => it.candidateId === candidateId) : allItems;
  if (targets.length === 0) {
    return { syncedCount: 0, remainingCount: 0, offline: false };
  }

  let syncedCount = 0;
  for (const item of targets) {
    try {
      const rpcRes = await submitCandidateAttemptViaRpc({
        candidateId: item.candidateId,
        attemptId: item.attemptId,
        scheduledExamId: item.scheduledExamId || null,
        examType: item.examType || 'JAMB UTME',
        maxScore: item.maxScore || 400,
        timeSpentSeconds: item.timeSpentSeconds || 0,
        responses: item.responses || {},
        questionIdsBySubject: item.questionIdsBySubject || {},
        metadata: item.metadata || {}
      });

      if (rpcRes?.success && rpcRes.data) {
        removeOfflineSubmission(item.attemptId);
        syncedCount += 1;
        if (onSynced) onSynced(item, rpcRes.data);
        continue;
      }

      const rawMsg = String(rpcRes?.error?.message || '');
      if (/already been submitted|already exists/i.test(rawMsg)) {
        removeOfflineSubmission(item.attemptId);
        syncedCount += 1;
        continue;
      }

      // Update error state on queued item
      const current = readOutbox().map((it) =>
        it.attemptId === item.attemptId
          ? {
              ...it,
              lastError: rawMsg || 'Sync failed',
              terminalError: /window has closed|manifest not found|expired/i.test(rawMsg) ? rawMsg : null
            }
          : it
      );
      writeOutbox(current);
    } catch (err) {
      const current = readOutbox().map((it) =>
        it.attemptId === item.attemptId ? { ...it, lastError: err?.message || 'Network error' } : it
      );
      writeOutbox(current);
    }
  }

  return {
    syncedCount,
    remainingCount: getOfflineOutbox(candidateId).length,
    offline: false
  };
};
