import { supabase } from '../supabaseClient';
import { getCandidates, addCandidate, updateCandidate, findCandidateByUsername, findCandidateByEmail } from '../utils/storage';

const CODES_KEY = 'prepcbt_school_reg_codes';
const INVITES_KEY = 'prepcbt_candidate_invitations';
const ENROLMENTS_KEY = 'prepcbt_candidate_enrolments';
const CLASSES_KEY = 'prepcbt_institution_classes';
const SESSIONS_KEY = 'prepcbt_institution_sessions';

const readList = (key) => {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeList = (key, list) => {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Ignore storage errors
  }
};

// Cryptographically secure random token + SHA-256 hash (raw token is never stored)
export const generateSecureTokenAndHash = async () => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const rawToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const tokenHash = await hashToken(rawToken);
  return { rawToken, tokenHash };
};

export const hashToken = async (rawToken) => {
  const data = new TextEncoder().encode((rawToken || '').trim());
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

// Classes & Academic Sessions
export const getInstitutionClasses = (institutionId = 'local-default') =>
  readList(CLASSES_KEY).filter((c) => c.institutionId === institutionId);

export const addInstitutionClass = (institutionId = 'local-default', name) => {
  const list = readList(CLASSES_KEY);
  const cleanName = (name || '').trim();
  if (!cleanName) return null;
  if (list.some((c) => c.institutionId === institutionId && c.name.toLowerCase() === cleanName.toLowerCase())) {
    return list.find((c) => c.institutionId === institutionId && c.name.toLowerCase() === cleanName.toLowerCase());
  }
  const item = { id: `cls-${Date.now()}`, institutionId, name: cleanName };
  writeList(CLASSES_KEY, [item, ...list]);
  return item;
};

export const getInstitutionSessions = (institutionId = 'local-default') =>
  readList(SESSIONS_KEY).filter((s) => s.institutionId === institutionId);

export const addInstitutionSession = (institutionId = 'local-default', name) => {
  const list = readList(SESSIONS_KEY);
  const cleanName = (name || '').trim();
  if (!cleanName) return null;
  const item = { id: `ses-${Date.now()}`, institutionId, name: cleanName, isCurrent: true };
  writeList(SESSIONS_KEY, [item, ...list]);
  return item;
};

// Candidate Enrolments (Lifecycle: pending | invited | active | suspended | completed | withdrawn)
export const getAllEnrolments = () => readList(ENROLMENTS_KEY);

export const getEnrolmentsForInstitution = (institutionId = 'local-default') =>
  getAllEnrolments().filter((e) => e.institutionId === institutionId);

export const getEnrolmentsForCandidate = (candidateId) =>
  getAllEnrolments().filter((e) => e.candidateId === candidateId);

export const fetchCandidateEnrolmentsFromSupabase = async () => {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) return null;

    const { data, error } = await supabase.rpc('get_my_school_enrolments');
    if (!error && Array.isArray(data)) {
      let resolvedCandidateId = null;
      data.forEach((row) => {
        if (row?.institutionId && row?.candidateId) {
          resolvedCandidateId = row.candidateId;
          upsertCandidateEnrolment({
            candidateId: row.candidateId,
            institutionId: row.institutionId,
            institutionName: row.institutionName || 'School Institution',
            className: row.className || '',
            status: row.status || 'active',
            registrationSource: row.registrationSource || 'admin_roster'
          });
        }
      });
      return resolvedCandidateId ? getEnrolmentsForCandidate(resolvedCandidateId) : [];
    }
    return null;
  } catch {
    return null;
  }
};

export const upsertCandidateEnrolment = ({
  candidateId,
  institutionId = 'local-default',
  institutionName = 'PrepCBT Partner School',
  className = '',
  sessionName = '',
  localRegNo = '',
  status = 'active',
  registrationSource = 'admin_created'
}) => {
  const all = getAllEnrolments();
  const idx = all.findIndex((e) => e.candidateId === candidateId && e.institutionId === institutionId);
  const now = new Date().toISOString();
  const record = {
    id: idx !== -1 ? all[idx].id : `enr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    candidateId,
    institutionId,
    institutionName,
    className,
    sessionName,
    localRegNo,
    status,
    registrationSource,
    activatedAt: status === 'active' ? (idx !== -1 && all[idx].activatedAt ? all[idx].activatedAt : now) : (idx !== -1 ? all[idx].activatedAt : null),
    endedAt: status === 'completed' || status === 'withdrawn' ? now : null,
    updatedAt: now
  };
  if (idx !== -1) {
    all[idx] = { ...all[idx], ...record };
  } else {
    all.unshift(record);
  }
  writeList(ENROLMENTS_KEY, all);
  return record;
};

export const updateEnrolmentStatus = async (enrolmentId, nextStatus) => {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user && /^[0-9a-f-]{36}$/i.test(String(enrolmentId || ''))) {
      const { error } = await supabase.rpc('update_candidate_enrollment_status', {
        p_enrollment_id: enrolmentId,
        p_next_status: nextStatus
      });
      if (error && error.code !== '42883' && error.code !== 'PGRST202') {
        throw new Error(error.message || 'Could not update enrolment status.');
      }
    }
  } catch (err) {
    if (err?.message && !String(err.message).includes('42883') && !String(err.message).includes('PGRST202')) {
      throw err;
    }
  }

  const all = getAllEnrolments();
  const idx = all.findIndex((e) => e.id === enrolmentId);
  if (idx === -1) return null;
  const now = new Date().toISOString();
  all[idx] = {
    ...all[idx],
    status: nextStatus,
    ...(nextStatus === 'active' && !all[idx].activatedAt ? { activatedAt: now } : {}),
    ...(nextStatus === 'completed' || nextStatus === 'withdrawn' ? { endedAt: now } : {}),
    updatedAt: now
  };
  writeList(ENROLMENTS_KEY, all);
  return all[idx];
};

// School Registration Codes
export const getSchoolRegistrationCodes = (institutionId = 'local-default') =>
  readList(CODES_KEY).filter((c) => c.institutionId === institutionId);

export const createSchoolRegistrationCode = async ({
  institutionId = 'local-default',
  institutionName = 'PrepCBT Partner School',
  mode = 'open_code',
  className = '',
  sessionName = '',
  maxUses = 100,
  expiresInDays = 30
}) => {
  const rand = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const code = `SCH-${rand}`;
  const expiresAt = expiresInDays ? new Date(Date.now() + Number(expiresInDays) * 86400000).toISOString() : null;
  const record = {
    id: `code-${Date.now()}`,
    institutionId,
    institutionName,
    code,
    mode,
    className: className.trim(),
    sessionName: sessionName.trim(),
    maxUses: Math.max(1, Number(maxUses) || 100),
    usedCount: 0,
    expiresAt,
    status: 'active',
    createdAt: new Date().toISOString()
  };

  // Persist to Supabase if table exists
  try {
    await supabase.from('institution_registration_codes').insert({
      institution_id: institutionId === 'local-default' ? null : institutionId,
      code,
      mode,
      max_uses: record.maxUses,
      expires_at: expiresAt,
      status: 'active'
    });
  } catch {
    // Fallback to localStorage seamlessly
  }

  writeList(CODES_KEY, [record, ...readList(CODES_KEY)]);
  return record;
};

export const revokeSchoolRegistrationCode = async (codeId) => {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user && /^[0-9a-f-]{36}$/i.test(String(codeId || ''))) {
      const { error } = await supabase.rpc('revoke_school_registration_code', {
        p_code_id: codeId
      });
      if (error && error.code !== '42883' && error.code !== 'PGRST202') {
        throw new Error(error.message || 'Could not revoke school registration code.');
      }
    }
  } catch (err) {
    if (err?.message && !String(err.message).includes('42883') && !String(err.message).includes('PGRST202')) {
      throw err;
    }
  }

  const list = readList(CODES_KEY).map((c) => (c.id === codeId ? { ...c, status: 'revoked' } : c));
  writeList(CODES_KEY, list);
  return list;
};

export const validateSchoolCode = async (rawCode) => {
  const clean = (rawCode || '').trim().toUpperCase();
  if (!clean) return { valid: false, reason: 'Please enter a school registration code.' };

  // Try Supabase RPC when authenticated; anonymous pre-checks must not block sign-up
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user) {
      const { data, error } = await supabase.rpc('validate_school_registration_code', { p_code: clean });
      if (!error && data && typeof data.valid === 'boolean') {
        return { ...data, code: clean };
      }
      if (error) {
        return { valid: false, reason: error.message || 'Could not validate school registration code.' };
      }
    }
  } catch {
    // Fall through to local/deferred check when offline or unauthenticated
  }

  const local = readList(CODES_KEY).find((c) => c.code.toUpperCase() === clean);
  if (!local || local.status !== 'active') {
    return { valid: false, reason: 'Invalid or revoked school registration code.' };
  }
  if (local.expiresAt && Date.now() > new Date(local.expiresAt).getTime()) {
    return { valid: false, reason: 'This school registration code has expired.' };
  }
  if (local.usedCount >= local.maxUses) {
    return { valid: false, reason: 'This school registration code has reached its maximum usage capacity.' };
  }
  return {
    valid: true,
    codeId: local.id,
    institutionId: local.institutionId,
    institutionName: local.institutionName,
    mode: local.mode,
    className: local.className,
    sessionName: local.sessionName
  };
};

export const consumeSchoolCodeRegistration = async ({
  codeInfo,
  fullName,
  username,
  email = '',
  password,
  existingCandidate = null
}) => {
  // 1. Prefer atomic server-side RPC when Supabase Auth session is active
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user) {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('consume_school_code_registration', {
        p_code: codeInfo.code || '',
        p_candidate_id: existingCandidate?.id || null,
        p_full_name: fullName || existingCandidate?.fullName || null,
        p_username: username || existingCandidate?.username || null,
        p_email: (email || existingCandidate?.email || '').trim().toLowerCase()
      });

      if (!rpcErr && rpcRes && rpcRes.success === false) {
        throw new Error(rpcRes.message || 'School code registration failed.');
      }

      if (!rpcErr && rpcRes?.success) {
        const synced = existingCandidate || addCandidate({
          id: rpcRes.candidateId,
          userId: sessionData.session.user.id,
          fullName: (fullName || '').trim(),
          username: (username || '').trim().toLowerCase(),
          password: '[AUTH_MANAGED]',
          email: (email || '').trim().toLowerCase(),
          examType: 'JAMB UTME',
          category: rpcRes.institutionName || codeInfo.institutionName || 'Institutional Candidate',
          candidateType: 'institutional',
          isSelfRegistered: false,
          resultsReleased: false,
          registeredSubjects: ['english', 'mathematics', 'physics', 'chemistry'],
          durationMinutes: 120,
          center: rpcRes.institutionName || codeInfo.institutionName || 'PrepCBT Partner School',
          status: 'Pending'
        }, { skipCloudSync: true });

        upsertCandidateEnrolment({
          candidateId: rpcRes.candidateId,
          institutionId: rpcRes.institutionId || codeInfo.institutionId,
          institutionName: rpcRes.institutionName || codeInfo.institutionName,
          className: codeInfo.className || '',
          sessionName: codeInfo.sessionName || '',
          status: 'active',
          registrationSource: existingCandidate ? 'existing_linked' : 'school_code'
        });

        return synced;
      }

      if (rpcErr) {
        const isMissingRpc = rpcErr.code === '42883' || rpcErr.code === 'PGRST202';
        throw new Error(
          isMissingRpc
            ? 'School-code registration is unavailable because the backend security RPC is not deployed. Please contact support.'
            : (rpcErr.message || 'School code registration failed.')
        );
      }
    }
  } catch (err) {
    if (err?.message) {
      throw err;
    }
  }

  // 2. Local fallback when RPC is not yet deployed or running offline
  const codes = readList(CODES_KEY);
  const codeIdx = codes.findIndex((c) => c.id === codeInfo.codeId);

  if (codeInfo.mode === 'roster_restricted' && !existingCandidate) {
    const rosterMatch = getCandidates().find(
      (c) =>
        (email && (c.email || '').toLowerCase() === email.trim().toLowerCase()) ||
        (username && (c.username || '').toLowerCase() === username.trim().toLowerCase())
    );
    if (!rosterMatch) {
      throw new Error('Roster-restricted mode: your email or admission username was not found on this school’s preloaded roster.');
    }
  }

  let targetCandidate = existingCandidate;
  let source = 'existing_linked';

  if (!targetCandidate) {
    const cleanUsername = username.trim().toLowerCase();
    if (findCandidateByUsername(cleanUsername)) {
      throw new Error('This username is already taken. If you already have an account, switch to "Link Existing Account".');
    }
    if (email.trim() && findCandidateByEmail(email.trim())) {
      throw new Error('An account with this email already exists. Please sign in to link your existing account.');
    }

    targetCandidate = addCandidate({
      fullName: fullName.trim(),
      username: cleanUsername,
      password: password.trim(),
      email: email.trim().toLowerCase(),
      examType: 'JAMB UTME',
      category: codeInfo.institutionName || 'Institutional Candidate',
      candidateType: 'institutional',
      isSelfRegistered: false,
      resultsReleased: false,
      registeredSubjects: ['english', 'mathematics', 'physics', 'chemistry'],
      durationMinutes: 120,
      center: codeInfo.institutionName || 'PrepCBT Partner School',
      status: 'Pending'
    });
    source = 'school_code';
  }

  upsertCandidateEnrolment({
    candidateId: targetCandidate.id,
    institutionId: codeInfo.institutionId,
    institutionName: codeInfo.institutionName,
    className: codeInfo.className || '',
    sessionName: codeInfo.sessionName || '',
    status: 'active',
    registrationSource: source
  });

  if (codeIdx !== -1) {
    codes[codeIdx].usedCount = (codes[codeIdx].usedCount || 0) + 1;
    writeList(CODES_KEY, codes);
  }

  return targetCandidate;
};

// Candidate Invitations (Hashed Single-Use Tokens)
export const getCandidateInvitations = (institutionId = 'local-default') =>
  readList(INVITES_KEY).filter((i) => i.institutionId === institutionId);

export const createCandidateInvitation = async ({
  institutionId = 'local-default',
  institutionName = 'PrepCBT Partner School',
  candidateId = null,
  candidateName = '',
  email,
  expiresInDays = 7
}) => {
  const { rawToken, tokenHash } = await generateSecureTokenAndHash();
  const expiresAt = new Date(Date.now() + Number(expiresInDays) * 86400000).toISOString();
  let serverRecord = null;

  if (institutionId && institutionId !== 'local-default') {
    try {
      const { data, error } = await supabase.rpc('create_candidate_invitation', {
        p_institution_id: institutionId,
        p_email: (email || '').trim().toLowerCase(),
        p_token_hash: tokenHash,
        p_candidate_id: candidateId || null,
        p_expires_in_days: Number(expiresInDays) || 7
      });
      if (!error && data) {
        serverRecord = data;
      }
    } catch {
      // Fallback to localStorage seamlessly
    }
  }

  const record = {
    id: serverRecord?.id || `inv-${Date.now()}`,
    institutionId,
    institutionName,
    candidateId,
    candidateName,
    email: (email || '').trim().toLowerCase(),
    tokenHash,
    expiresAt: serverRecord?.expiresAt || expiresAt,
    usedAt: null,
    attemptsCount: 0,
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  if (candidateId) {
    upsertCandidateEnrolment({
      candidateId,
      institutionId,
      institutionName,
      status: 'invited',
      registrationSource: 'invitation'
    });
  }

  writeList(INVITES_KEY, [record, ...readList(INVITES_KEY)]);
  const inviteUrl = `${window.location.origin}?invite=${rawToken}`;
  return { invitation: record, rawToken, inviteUrl };
};

export const revokeCandidateInvitation = async (invitationId) => {
  try {
    await supabase.rpc('revoke_candidate_invitation', { p_invitation_id: invitationId });
  } catch {
    // Ignore if local-only invitation
  }
  const list = readList(INVITES_KEY).map((i) => (i.id === invitationId ? { ...i, status: 'revoked' } : i));
  writeList(INVITES_KEY, list);
  return list;
};

export const verifyInvitationToken = async (rawToken) => {
  const clean = (rawToken || '').trim();
  if (!clean) return { valid: false, reason: 'Please enter an invitation token.' };
  const tokenHash = await hashToken(clean);

  // Try Supabase RPC first
  try {
    const { data, error } = await supabase.rpc('verify_candidate_invitation', { p_token_hash: tokenHash });
    if (!error && data && typeof data.valid === 'boolean') {
      return { ...data, tokenHash };
    }
  } catch {
    // Fallback to local verification
  }

  const invites = readList(INVITES_KEY);
  const idx = invites.findIndex((i) => i.tokenHash === tokenHash);
  if (idx === -1) return { valid: false, reason: 'Invalid invitation token.' };

  invites[idx].attemptsCount = (invites[idx].attemptsCount || 0) + 1;
  writeList(INVITES_KEY, invites);

  const inv = invites[idx];
  if (inv.attemptsCount > 10) {
    return { valid: false, reason: 'Too many verification attempts. Please request a new invitation.' };
  }
  if (inv.status !== 'pending' || inv.usedAt) {
    return { valid: false, reason: 'This invitation has already been used or revoked.' };
  }
  if (Date.now() > new Date(inv.expiresAt).getTime()) {
    return { valid: false, reason: 'This invitation has expired.' };
  }

  return {
    valid: true,
    tokenHash,
    invitationId: inv.id,
    institutionId: inv.institutionId,
    institutionName: inv.institutionName,
    email: inv.email,
    candidateId: inv.candidateId
  };
};

export const acceptCandidateInvitation = async ({
  invitationInfo,
  fullName,
  username,
  password,
  existingCandidate = null
}) => {
  // 1. Prefer atomic server-side RPC when Supabase Auth session is active
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user && invitationInfo?.tokenHash) {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('accept_candidate_invitation', {
        p_token_hash: invitationInfo.tokenHash,
        p_candidate_id: existingCandidate?.id || invitationInfo.candidateId || null,
        p_full_name: fullName || existingCandidate?.fullName || null,
        p_username: username || existingCandidate?.username || null
      });

      if (!rpcErr && rpcRes && rpcRes.success === false) {
        throw new Error(rpcRes.message || 'Invitation acceptance failed.');
      }

      if (!rpcErr && rpcRes?.success) {
        const synced = existingCandidate || addCandidate({
          id: rpcRes.candidateId,
          userId: sessionData.session.user.id,
          fullName: (fullName || '').trim(),
          username: (username || '').trim().toLowerCase(),
          password: '[AUTH_MANAGED]',
          email: invitationInfo.email || '',
          examType: 'JAMB UTME',
          category: rpcRes.institutionName || invitationInfo.institutionName || 'Institutional Candidate',
          candidateType: 'institutional',
          isSelfRegistered: false,
          resultsReleased: false,
          registeredSubjects: ['english', 'mathematics', 'physics', 'chemistry'],
          durationMinutes: 120,
          center: rpcRes.institutionName || invitationInfo.institutionName || 'PrepCBT Partner School',
          status: 'Pending'
        }, { skipCloudSync: true });

        upsertCandidateEnrolment({
          candidateId: rpcRes.candidateId,
          institutionId: rpcRes.institutionId || invitationInfo.institutionId,
          institutionName: rpcRes.institutionName || invitationInfo.institutionName,
          status: 'active',
          registrationSource: existingCandidate ? 'existing_linked' : 'invitation'
        });

        return synced;
      }

      if (rpcErr) {
        const isMissingRpc = rpcErr.code === '42883' || rpcErr.code === 'PGRST202';
        throw new Error(
          isMissingRpc
            ? 'Invitation acceptance is unavailable because the backend security RPC is not deployed. Please contact support.'
            : (rpcErr.message || 'Invitation acceptance failed.')
        );
      }
    }
  } catch (err) {
    if (err?.message) {
      throw err;
    }
  }

  // 2. Local fallback when RPC is not yet deployed or offline
  const invites = readList(INVITES_KEY);
  const idx = invites.findIndex((i) => i.id === invitationInfo.invitationId);
  if (idx === -1 || invites[idx].status !== 'pending' || invites[idx].usedAt) {
    throw new Error('This invitation is no longer valid.');
  }

  let targetCandidate = existingCandidate;
  if (!targetCandidate && invitationInfo.candidateId) {
    targetCandidate = getCandidates().find((c) => c.id === invitationInfo.candidateId) || null;
    if (targetCandidate && password) {
      updateCandidate(targetCandidate.id, { password: password.trim() });
    }
  }

  if (!targetCandidate) {
    const cleanUsername = username.trim().toLowerCase();
    if (findCandidateByUsername(cleanUsername)) {
      throw new Error('This username is already taken.');
    }
    targetCandidate = addCandidate({
      fullName: fullName.trim(),
      username: cleanUsername,
      password: password.trim(),
      email: invitationInfo.email,
      examType: 'JAMB UTME',
      category: invitationInfo.institutionName || 'Institutional Candidate',
      candidateType: 'institutional',
      isSelfRegistered: false,
      resultsReleased: false,
      registeredSubjects: ['english', 'mathematics', 'physics', 'chemistry'],
      durationMinutes: 120,
      center: invitationInfo.institutionName || 'PrepCBT Partner School',
      status: 'Pending'
    });
  }

  upsertCandidateEnrolment({
    candidateId: targetCandidate.id,
    institutionId: invitationInfo.institutionId,
    institutionName: invitationInfo.institutionName,
    status: 'active',
    registrationSource: existingCandidate ? 'existing_linked' : 'invitation'
  });

  invites[idx] = {
    ...invites[idx],
    status: 'accepted',
    usedAt: new Date().toISOString()
  };
  writeList(INVITES_KEY, invites);

  return targetCandidate;
};

// Backend-enforced workspace scheduled exam fetch
export const fetchWorkspaceScheduledExams = async (candidateId, activeWorkspace = 'independent') => {
  try {
    const instId = activeWorkspace && activeWorkspace !== 'independent' ? activeWorkspace : null;
    const { data, error } = await supabase.rpc('get_candidate_workspace_exams', {
      p_candidate_id: candidateId || '',
      p_institution_id: instId
    });
    if (!error && Array.isArray(data)) {
      return data;
    }
  } catch {
    // Fallback handled by caller
  }
  return null;
};
