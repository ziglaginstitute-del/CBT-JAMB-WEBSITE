import { getCandidates } from './storage';

const VERIFICATION_HISTORY_KEY = 'prepcbt_verification_history';

export const computeResultVerificationRef = (candidate, attempt) => {
  if (!candidate || !attempt) return '';
  const seed = `${candidate.username || candidate.id}::${attempt.id || attempt.submittedAt || ''}::${attempt.totalScore ?? ''}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const code = (hash >>> 0).toString(36).toUpperCase().padStart(7, '0').slice(0, 7);
  return `PCBT-${code}`;
};

export const getVerificationHistory = () => {
  try {
    const raw = localStorage.getItem(VERIFICATION_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const recordVerificationCheck = ({ query, matched, candidateName = '', username = '', verificationRef = '', status = '' }) => {
  const entry = {
    id: `ver-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    query,
    matched,
    candidateName,
    username,
    verificationRef,
    status
  };
  const updated = [entry, ...getVerificationHistory()].slice(0, 200);
  try {
    localStorage.setItem(VERIFICATION_HISTORY_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
  return entry;
};

export const verifyCredentialOrReference = (rawQuery) => {
  const q = (rawQuery || '').trim();
  if (!q) return { found: false, reason: 'Please enter a candidate username or verification reference.' };

  const qUpper = q.toUpperCase();
  const qLower = q.toLowerCase();
  const candidates = getCandidates();

  for (const cand of candidates) {
    const history = Array.isArray(cand.examHistory) && cand.examHistory.length > 0
      ? cand.examHistory
      : (cand.examResult?.submittedAt ? [cand.examResult] : []);

    // 1. Check result verification reference match
    for (const att of history) {
      if (!att || (!att.submittedAt && att.totalScore === undefined)) continue;
      const refCode = att.verificationRef || computeResultVerificationRef(cand, att);
      if (refCode.toUpperCase() === qUpper) {
        const released = att.resultsReleased ?? cand.resultsReleased ?? false;
        recordVerificationCheck({
          query: q,
          matched: true,
          candidateName: cand.fullName,
          username: cand.username,
          verificationRef: refCode,
          status: released ? 'Verified (Released)' : 'Pending Admin Release'
        });
        return {
          found: true,
          matchType: 'result_ref',
          candidate: cand,
          attempt: att,
          verificationRef: refCode,
          released
        };
      }
    }

    // 2. Check candidate username match
    if ((cand.username || '').trim().toLowerCase() === qLower) {
      const latest = history[0] || cand.examResult || null;
      const refCode = latest ? (latest.verificationRef || computeResultVerificationRef(cand, latest)) : '—';
      const released = latest ? (latest.resultsReleased ?? cand.resultsReleased ?? false) : false;
      recordVerificationCheck({
        query: q,
        matched: true,
        candidateName: cand.fullName,
        username: cand.username,
        verificationRef: refCode,
        status: latest ? (released ? 'Verified (Released)' : 'Pending Admin Release') : 'Registered (No Submission)'
      });
      return {
        found: true,
        matchType: 'candidate',
        candidate: cand,
        attempt: latest,
        verificationRef: refCode,
        released
      };
    }
  }

  recordVerificationCheck({
    query: q,
    matched: false,
    status: 'Not Found'
  });
  return { found: false, reason: 'No matching candidate username or result verification reference was found.' };
};
