import { supabase } from '../supabaseClient';

/**
 * ============================================================================
 * SUPABASE SERVICE FOR PREPCBT
 * Clean CRUD operations for Candidates, Questions, Exams, and History.
 * Each operation maps to Supabase tables with Row Level Security (RLS).
 * ============================================================================
 */

// Helper to check if current user is logged in via Supabase Auth
export const getCurrentUserId = async () => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.user?.id || null;
  } catch (err) {
    console.warn('Could not retrieve Supabase session:', err);
    return null;
  }
};

const getActiveInstitutionRecord = () => {
  try {
    const raw = localStorage.getItem('prepcbt_active_institution');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const getActiveInstitutionId = () => {
  const parsed = getActiveInstitutionRecord();
  if (!parsed || parsed.scope === 'platform_independent') return null;
  return parsed.institutionId || null;
};

const isPlatformIndependentScope = () => {
  const parsed = getActiveInstitutionRecord();
  return !parsed || !parsed.institutionId || parsed.scope === 'platform_independent';
};

// Verify whether the current Supabase Auth session belongs to a Platform Admin or active Institution Staff
export const verifyAdminSession = async () => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user?.id) return false;
    const { data: isAdmin } = await supabase.rpc('is_admin');
    if (isAdmin) return true;

    const { data: memberships } = await supabase
      .from('institution_memberships')
      .select('id')
      .eq('user_id', session.user.id)
      .eq('status', 'active')
      .limit(1);
    return Array.isArray(memberships) && memberships.length > 0;
  } catch {
    return false;
  }
};

// Authenticate Platform Admin or Institution Staff via Supabase Auth
export const signInAdminWithSupabase = async (email, password) => {
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: (email || '').trim(),
      password: (password || '').trim()
    });
    if (error) {
      return { success: false, error: error.message || 'Invalid administrator email or password.' };
    }
    const { data: isAdmin, error: roleError } = await supabase.rpc('is_admin');
    if (isAdmin) {
      return { success: true, user: data.user };
    }

    const { data: memberships } = await supabase
      .from('institution_memberships')
      .select('id')
      .eq('user_id', data.user.id)
      .eq('status', 'active')
      .limit(1);

    if (Array.isArray(memberships) && memberships.length > 0) {
      return { success: true, user: data.user };
    }

    if (roleError) {
      await supabase.auth.signOut();
      return { success: false, error: 'Admin role check failed. Ensure supabase_security_stage1.sql has been applied.' };
    }

    await supabase.auth.signOut();
    return { success: false, error: 'Access denied: this account does not have administrator or institution staff privileges.' };
  } catch (err) {
    return { success: false, error: err?.message || 'Unable to verify administrator credentials.' };
  }
};

export const signOutAdminFromSupabase = async () => {
  try {
    await supabase.auth.signOut();
  } catch (err) {
    console.warn('Supabase admin signOut notice:', err);
  }
};

// ============================================================================
// 1. CANDIDATES CRUD
// Table: 'candidates'
// ============================================================================

// Helper to test if Supabase table is reachable without writing any dummy data
export const checkSupabaseStatus = async () => {
  try {
    // Pure read-only query: checks connectivity without creating any test rows
    const { error } = await supabase.from('candidates').select('id').limit(1);

    if (error) {
      console.warn('Supabase status check notice:', error);
      return {
        connected: false,
        code: error.code,
        message: error.message,
        isRlsBlocked: error.code === '42501' || error.message?.toLowerCase().includes('row-level security')
      };
    }

    return { connected: true, isRlsBlocked: false, message: 'Connected & Writable' };
  } catch (err) {
    console.warn('Supabase connection check error:', err);
    return { connected: false, message: err.message || 'Network error' };
  }
};

const mapCandidateRow = (row) => {
  const rawResult = row.exam_result || null;
  const hasRealSubmission = Boolean(
    rawResult && (rawResult.submittedAt || rawResult.totalScore !== undefined)
  );
  const cleanResult = hasRealSubmission
    ? (() => {
        const { examHistory: _ignored, ...rest } = rawResult;
        return rest;
      })()
    : null;
  const restoredHistory = Array.isArray(rawResult?.examHistory)
    ? rawResult.examHistory.filter(att => att && (att.submittedAt || att.totalScore !== undefined))
    : (cleanResult ? [cleanResult] : []);

  const normalizedStatus =
    hasRealSubmission && (row.status === 'Pending' || row.status === 'In Progress')
      ? 'Completed'
      : row.status;

  return {
    id: row.id,
    userId: row.user_id || null,
    candidateType: row.candidate_type || (row.institution_id ? 'institutional' : 'independent'),
    institutionId: row.institution_id || null,
    fullName: row.full_name,
    examType: row.exam_type,
    category: row.category,
    username: row.username,
    password: row.password,
    email: row.email || rawResult?.email || '',
    resultsReleased: row.results_released ?? rawResult?.resultsReleased ?? false,
    registeredSubjects: row.registered_subjects || [],
    center: row.center,
    seatNumber: row.seat_number,
    scheduledExamId: row.scheduled_exam_id,
    status: normalizedStatus,
    attemptStatus: cleanResult?.submissionType === 'auto' ? 'Auto-Submitted' : (hasRealSubmission ? 'Submitted' : (normalizedStatus === 'In Progress' ? 'In Progress' : 'Not Started')),
    examResult: cleanResult,
    examHistory: restoredHistory,
    registeredAt: row.created_at,
    mustChangePassword: Boolean(row.must_change_password),
    credentialStatus: row.credential_status || 'active',
    credentialIssuedAt: row.credential_issued_at || null,
    activatedAt: row.activated_at || null,
    credentialsRevokedAt: row.credentials_revoked_at || null,
    classGroup: row.class_group || null
  };
};

/**
 * Load all candidates belonging to the authenticated user / active admin workspace
 */
export const fetchCandidates = async () => {
  try {
    const activeInstId = getActiveInstitutionId();
    const platformIndependent = isPlatformIndependentScope();
    let query = supabase
      .from('candidates')
      .select('*')
      .order('created_at', { ascending: false });
    if (platformIndependent) {
      query = query.is('institution_id', null).eq('candidate_type', 'independent');
    } else if (activeInstId) {
      query = query.eq('institution_id', activeInstId);
    }
    const { data, error } = await query;

    if (error) {
      console.warn('Supabase fetchCandidates notice:', error.message);
      return null;
    }

    // Map database snake_case fields to application camelCase and ignore any ping test or seed rows
    return (data || [])
      .filter(row =>
        !row.full_name?.toLowerCase().includes('ping') &&
        !row.username?.toLowerCase().includes('ping') &&
        !row.id?.startsWith('test-ping') &&
        !row.id?.startsWith('cand-seed-')
      )
      .map(mapCandidateRow);
  } catch (err) {
    console.warn('Supabase network error in fetchCandidates:', err);
  }
};

/**
 * Retrieve the authenticated candidate's own record via candidates.user_id = auth.uid().
 */
export const fetchCandidateByAuthUserId = async (authUserId) => {
  try {
    if (!authUserId) return null;
    const { data, error } = await supabase
      .from('candidates')
      .select('*')
      .eq('user_id', authUserId)
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return mapCandidateRow(data);
  } catch {
    return null;
  }
};

/**
 * Synchronize candidate_independent_profiles.email_verified from auth.users.email_confirmed_at.
 */
export const syncIndependentEmailVerification = async () => {
  try {
    const { data, error } = await supabase.rpc('sync_independent_email_verification');
    if (error) return { success: false, error };
    return { success: Boolean(data?.success), data };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Authenticate a candidate with either Email + Password or Username + Password
 * through Supabase Auth (direct signInWithPassword for emails; server-side
 * Edge Function candidate-username-login for usernames).
 */
export const signInCandidateWithIdentifier = async ({ identifier, password }) => {
  const cleanId = (identifier || '').trim().toLowerCase();
  const cleanPass = password || '';
  if (!cleanId || !cleanPass) {
    return { success: false, error: 'Identifier and password are required.' };
  }

  try {
    let authUser = null;

    if (cleanId.includes('@')) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanId,
        password: cleanPass
      });
      if (error) {
        if (error.message?.toLowerCase().includes('email not confirmed')) {
          return {
            success: false,
            emailNotConfirmed: true,
            error: 'Please confirm your email address via the verification link sent to your inbox before signing in.'
          };
        }
        return { success: false, error: 'Invalid username/email or password.' };
      }
      authUser = data?.user || null;
    } else {
      const { data, error } = await supabase.functions.invoke('candidate-username-login', {
        body: { username: cleanId, password: cleanPass }
      });

      if (error) {
        const status = error?.context?.status;
        if (status === 429) {
          return {
            success: false,
            error: 'Too many login attempts. Please wait 15 minutes and try again.'
          };
        }
        return { success: false, error: 'Invalid username/email or password.' };
      }

      if (!data?.session?.access_token || !data?.session?.refresh_token) {
        return { success: false, error: 'Invalid username/email or password.' };
      }

      const { data: sessData, error: sessErr } = await supabase.auth.setSession({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token
      });
      if (sessErr || !sessData?.user) {
        return { success: false, error: 'Could not establish authenticated session.' };
      }
      authUser = sessData.user;
    }

    if (authUser) {
      await syncIndependentEmailVerification().catch(() => {});
    }
    return { success: Boolean(authUser), user: authUser };
  } catch {
    return { success: false, error: 'Invalid username/email or password.' };
  }
};

const extractEdgeFunctionError = async (data, error, fallback) => {
  if (data?.error) return data.error;
  if (error?.context && typeof error.context.json === 'function') {
    try {
      const parsed = await error.context.json();
      if (parsed?.error) return parsed.error;
      if (parsed?.message) return parsed.message;
    } catch {
      // Ignore JSON parse errors
    }
  }
  return error?.message || fallback;
};

export const signInSchoolStudentWithCredentials = async ({ username, password }) => {
  if (!supabase) {
    return { success: false, error: 'Supabase authentication is not configured.' };
  }
  const cleanUsername = String(username || '').trim().toLowerCase();
  const rawPassword = String(password || '');
  if (!cleanUsername || !rawPassword) {
    return { success: false, error: 'Please enter your school username and passcode.' };
  }

  try {
    const { data, error } = await supabase.functions.invoke('school-student-login', {
      body: { username: cleanUsername, password: rawPassword },
    });

    if (error || !data?.session?.access_token || !data?.session?.refresh_token) {
      return {
        success: false,
        error: await extractEdgeFunctionError(data, error, 'Invalid school username or password.'),
      };
    }

    const { data: sessionData, error: sessionError } = await supabase.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });

    if (sessionError) {
      return { success: false, error: 'Unable to establish school student session.' };
    }

    return {
      success: Boolean(sessionData?.user || data?.user),
      user: sessionData?.user || data?.user,
      institution: data?.institution || null,
      mustChangePassword: Boolean(data?.mustChangePassword),
      credentialStatus: data?.credentialStatus || 'active',
      classGroup: data?.classGroup || null,
    };
  } catch {
    return { success: false, error: 'Invalid school username or password.' };
  }
};

export const provisionSchoolCandidatesViaEdge = async ({ institutionId, candidates }) => {
  if (!supabase) return { success: false, error: 'Supabase not configured.' };
  const { data, error } = await supabase.functions.invoke('school-candidate-admin', {
    body: { action: 'provision', institutionId, candidates },
  });
  if (error || !data?.success) {
    return {
      success: false,
      error: await extractEdgeFunctionError(data, error, 'Failed to provision school candidates.'),
    };
  }
  return { success: true, candidates: data.candidates || [] };
};

export const resetSchoolCandidatePasswordViaEdge = async ({ institutionId, candidateId, temporaryPassword }) => {
  if (!supabase) return { success: false, error: 'Supabase not configured.' };
  const { data, error } = await supabase.functions.invoke('school-candidate-admin', {
    body: { action: 'reset_password', institutionId, candidateId, temporaryPassword },
  });
  if (error || !data?.success) {
    return {
      success: false,
      error: await extractEdgeFunctionError(data, error, 'Failed to reset candidate password.'),
    };
  }
  return data;
};

export const revokeSchoolCandidateCredentialsViaEdge = async ({ institutionId, candidateId }) => {
  if (!supabase) return { success: false, error: 'Supabase not configured.' };
  const { data, error } = await supabase.functions.invoke('school-candidate-admin', {
    body: { action: 'revoke_credentials', institutionId, candidateId },
  });
  if (error || !data?.success) {
    return {
      success: false,
      error: await extractEdgeFunctionError(data, error, 'Failed to revoke candidate credentials.'),
    };
  }
  return data;
};

export const createSchoolActivationInvitationViaEdge = async ({ institutionId, candidateId, expiresInDays = 7 }) => {
  if (!supabase) return { success: false, error: 'Supabase not configured.' };
  const { data, error } = await supabase.functions.invoke('school-candidate-admin', {
    body: { action: 'create_activation', institutionId, candidateId, expiresInDays },
  });
  if (error || !data?.success) {
    return {
      success: false,
      error: await extractEdgeFunctionError(data, error, 'Failed to create activation invitation.'),
    };
  }
  return data;
};

export const verifySchoolActivationTokenViaEdge = async (token) => {
  if (!supabase) return { valid: false, error: 'Supabase not configured.' };
  const { data, error } = await supabase.functions.invoke('school-student-activate', {
    body: { action: 'verify', token },
  });
  if (error || !data?.valid) {
    return {
      valid: false,
      error: await extractEdgeFunctionError(data, error, 'Invalid or expired activation token.'),
    };
  }
  return data;
};

export const activateSchoolStudentViaEdge = async ({ token, newPassword }) => {
  if (!supabase) return { success: false, error: 'Supabase not configured.' };
  const { data, error } = await supabase.functions.invoke('school-student-activate', {
    body: { action: 'activate', token, newPassword },
  });
  if (error || !data?.success || !data?.session?.access_token) {
    return {
      success: false,
      error: await extractEdgeFunctionError(data, error, 'Could not activate school account.'),
    };
  }
  const { data: sessionData, error: sessErr } = await supabase.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (sessErr) {
    return { success: false, error: 'Account activated, but session setup failed. Please sign in.' };
  }
  return {
    success: true,
    user: sessionData?.user || data.user,
    institution: data.institution || null,
  };
};

export const completeSchoolFirstLoginPasswordChange = async (newPassword) => {
  if (!supabase) return { success: false, error: 'Supabase not configured.' };
  const { error: authErr } = await supabase.auth.updateUser({ password: newPassword });
  if (authErr) {
    return { success: false, error: authErr.message || 'Could not update password.' };
  }
  const { data, error: rpcErr } = await supabase.rpc('complete_school_password_change');
  if (rpcErr || !data?.success) {
    return { success: false, error: rpcErr?.message || 'Password updated, but profile sync failed.' };
  }
  return { success: true, data };
};

export const registerIndependentWithoutEmailViaEdge = async ({
  fullName,
  username,
  password,
  examType = 'JAMB UTME',
  registeredSubjects = ['english', 'mathematics', 'physics', 'chemistry'],
}) => {
  if (!supabase) return { success: false, error: 'Supabase authentication is not configured.' };
  const { data, error } = await supabase.functions.invoke('independent-username-register', {
    body: {
      fullName,
      username,
      password,
      examType,
      registeredSubjects,
    },
  });
  if (error || !data?.success || !data?.session?.access_token) {
    return {
      success: false,
      error: await extractEdgeFunctionError(data, error, 'Could not complete registration.'),
    };
  }
  const { data: sessionData, error: sessErr } = await supabase.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (sessErr) {
    return { success: false, error: 'Account created, but session setup failed. Please sign in with your username.' };
  }
  return {
    success: true,
    candidateId: data.candidateId,
    user: sessionData?.user || data.user,
  };
};

/**
 * Create a new candidate in Supabase.
 * - Independent / self-registered candidates MUST go through register_independent_candidate RPC.
 * - Institutional roster candidates MUST be inserted by an authorised institution admin
 *   (or platform admin) without binding user_id from the client.
 */
export const createCandidate = async (candidate) => {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) {
      return {
        success: false,
        error: new Error('Authenticated Supabase session is required to persist candidate records.')
      };
    }

    const activeInstId = getActiveInstitutionId();
    const isIndependent =
      candidate.candidateType === 'independent' ||
      candidate.isSelfRegistered === true ||
      !activeInstId;

    if (isIndependent && !candidate.institutionId && !activeInstId) {
      return await registerIndependentCandidateViaRpc({
        fullName: candidate.fullName,
        username: candidate.username,
        examType: candidate.examType || 'JAMB UTME',
        registeredSubjects: candidate.registeredSubjects || ['english', 'mathematics', 'physics', 'chemistry']
      });
    }

    const targetInstId = candidate.institutionId || activeInstId;
    if (!targetInstId) {
      return {
        success: false,
        error: new Error('An active institution workspace is required for institutional candidate creation.')
      };
    }

    const candidateEmail = candidate.email || candidate.examResult?.email || '';
    const isReleased = candidate.resultsReleased ?? candidate.examResult?.resultsReleased ?? false;

    const row = {
      id: candidate.id,
      candidate_type: 'institutional',
      institution_id: targetInstId,
      full_name: candidate.fullName,
      exam_type: candidate.examType || 'JAMB UTME',
      category: candidate.category || 'Science',
      username: candidate.username,
      password: candidate.password || '[AUTH_MANAGED]',
      registered_subjects: candidate.registeredSubjects || [],
      center: candidate.center || 'PrepCBT Center 01',
      seat_number: candidate.seatNumber || 'Seat 01',
      scheduled_exam_id: candidate.scheduledExamId || null,
      status: candidate.status || 'Pending',
      exam_result: candidate.examResult ? {
        ...candidate.examResult,
        email: candidateEmail,
        resultsReleased: isReleased,
        examHistory: Array.isArray(candidate.examHistory) && candidate.examHistory.length > 0 ? candidate.examHistory : undefined
      } : (candidateEmail || isReleased || (Array.isArray(candidate.examHistory) && candidate.examHistory.length > 0) ? {
        ...(candidateEmail ? { email: candidateEmail } : {}),
        ...(isReleased ? { resultsReleased: true } : {}),
        ...(Array.isArray(candidate.examHistory) && candidate.examHistory.length > 0 ? { examHistory: candidate.examHistory } : {})
      } : null)
    };

    const { data, error } = await supabase
      .from('candidates')
      .insert(row)
      .select()
      .single();

    if (error) {
      console.warn('Supabase createCandidate notice:', error.message, error.code);
      return { success: false, error };
    }
    return { success: true, data };
  } catch (err) {
    console.warn('Supabase network error in createCandidate:', err);
    return { success: false, error: err };
  }
};

/**
 * Push institutional roster candidates to Supabase in bulk (insert-only, preserving existing records).
 */
export const pushAllCandidatesToSupabase = async (candidatesList) => {
  try {
    if (!candidatesList || candidatesList.length === 0) {
      return { success: true, count: 0 };
    }

    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.user) {
      return {
        success: false,
        error: new Error('Authenticated administrator session is required to sync candidates.')
      };
    }

    const activeInstId = getActiveInstitutionId();
    let isPlatform = false;
    if (!activeInstId) {
      const { data: platData } = await supabase.rpc('is_platform_admin');
      isPlatform = Boolean(platData);
    }

    if (!activeInstId && !isPlatform) {
      return {
        success: false,
        error: new Error('An active institution workspace or platform admin session is required to sync roster candidates.')
      };
    }

    const rows = candidatesList.map(c => ({
      id: c.id,
      ...(activeInstId
        ? { institution_id: activeInstId, candidate_type: 'institutional' }
        : {
            ...(c.institutionId ? { institution_id: c.institutionId } : {}),
            candidate_type: c.candidateType || (c.institutionId ? 'institutional' : 'independent')
          }),
      full_name: c.fullName,
      exam_type: c.examType || 'JAMB UTME',
      category: c.category || 'Science',
      username: c.username,
      password: c.password || '[AUTH_MANAGED]',
      registered_subjects: c.registeredSubjects || [],
      center: c.center || 'PrepCBT Center 01',
      seat_number: c.seatNumber || 'Seat 01',
      scheduled_exam_id: c.scheduledExamId || null,
      status: c.status || 'Pending',
      exam_result: c.examResult || null
    }));

    const { error } = await supabase
      .from('candidates')
      .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });

    if (error) {
      console.warn('Supabase pushAllCandidatesToSupabase error:', error.message);
      return { success: false, error };
    }
    return { success: true, count: rows.length };
  } catch (err) {
    console.warn('Supabase pushAllCandidatesToSupabase network error:', err);
    return { success: false, error: err };
  }
};

/**
 * Update candidate in Supabase (e.g. password reset, status, or exam result)
 */
export const updateCandidateRecord = async (id, fields) => {
  try {
    const updates = {};
    if (fields.fullName !== undefined) updates.full_name = fields.fullName;
    if (fields.examType !== undefined) updates.exam_type = fields.examType;
    if (fields.category !== undefined) updates.category = fields.category;
    if (fields.username !== undefined) updates.username = fields.username;
    if (fields.password !== undefined) updates.password = fields.password;
    if (fields.registeredSubjects !== undefined) updates.registered_subjects = fields.registeredSubjects;
    if (fields.center !== undefined) updates.center = fields.center;
    if (fields.seatNumber !== undefined) updates.seat_number = fields.seatNumber;
    if (fields.scheduledExamId !== undefined) updates.scheduled_exam_id = fields.scheduledExamId;
    if (fields.status !== undefined) updates.status = fields.status;
    if (fields.examResult !== undefined || fields.examHistory !== undefined) {
      const stripCfg = (cfg) => {
        if (!cfg || typeof cfg !== 'object') return cfg;
        const { questionsBySubject: _qbsCfg, ...restCfg } = cfg;
        return restCfg;
      };
      const baseResult = fields.examResult ? { ...fields.examResult } : {};
      if (fields.email !== undefined) baseResult.email = fields.email;
      if (fields.resultsReleased !== undefined) baseResult.resultsReleased = fields.resultsReleased;
      if (baseResult.examConfig) baseResult.examConfig = stripCfg(baseResult.examConfig);
      delete baseResult.examQuestionsBySubject;
      if (Array.isArray(fields.examHistory)) {
        baseResult.examHistory = fields.examHistory.map(({ examHistory: _nested, examQuestionsBySubject: _qbs, examConfig, ...att }) => ({
          ...att,
          ...(examConfig ? { examConfig: stripCfg(examConfig) } : {})
        }));
      }
      updates.exam_result = baseResult;
    }
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('candidates')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      console.warn('Supabase updateCandidateRecord notice:', error.message);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Supabase network error in updateCandidateRecord:', err);
    return null;
  }
};

/**
 * Delete a candidate from Supabase
 */
export const deleteCandidateRecord = async (id) => {
  try {
    const { error } = await supabase
      .from('candidates')
      .delete()
      .eq('id', id);

    if (error) {
      console.warn('Supabase deleteCandidateRecord notice:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Supabase network error in deleteCandidateRecord:', err);
    return false;
  }
};

// ============================================================================
// 2. QUESTION BANK CRUD
// Table: 'questions'
// ============================================================================

const unpackQuestionMeta = (q) => {
  if (!q || typeof q !== 'object') return q;
  const rawOptions = Array.isArray(q.options) ? q.options : [];
  const metaEntry = rawOptions.find((o) => o && typeof o === 'object' && (o.__meta === true || o._meta));
  const meta = metaEntry?.__meta === true ? metaEntry : (metaEntry?._meta || {});
  const cleanOptions = rawOptions.filter((o) => !(o && typeof o === 'object' && (o.__meta === true || o._meta)));
  return {
    ...q,
    options: cleanOptions,
    diagramUrl: q.diagramUrl || q.imageUrl || meta.diagramUrl || '',
    solutionImageUrl: q.solutionImageUrl || meta.solutionImageUrl || '',
    examStandard: q.examStandard || meta.examStandard || 'ALL',
    questionFormat: q.questionFormat || meta.questionFormat || 'objective',
    marks: Number(q.marks || meta.marks || (String(q.questionFormat || meta.questionFormat || '').toLowerCase() === 'theory' ? 10 : 1))
  };
};

const unpackQuestionsBySubject = (questionsBySubject) => {
  if (!questionsBySubject || typeof questionsBySubject !== 'object') return {};
  const out = {};
  Object.entries(questionsBySubject).forEach(([subId, list]) => {
    out[subId] = Array.isArray(list) ? list.map(unpackQuestionMeta) : [];
  });
  return out;
};

const packOptionsWithMeta = (q) => {
  const cleanOptions = Array.isArray(q.options) ? q.options.filter(o => !o?.__meta) : [];
  const hasMeta = Boolean(q.diagramUrl || q.imageUrl || q.solutionImageUrl || q.examStandard || q.questionFormat || q.marks);
  if (!hasMeta) return cleanOptions;
  return [
    ...cleanOptions,
    {
      __meta: true,
      diagramUrl: q.diagramUrl || q.imageUrl || '',
      solutionImageUrl: q.solutionImageUrl || '',
      examStandard: q.examStandard || 'ALL',
      questionFormat: q.questionFormat || 'objective',
      marks: q.marks || 1
    }
  ];
};

/**
 * Load all questions from Supabase grouped into subjects
 */
export const fetchQuestions = async () => {
  try {
    const activeInstId = getActiveInstitutionId();
    const platformIndependent = isPlatformIndependentScope();
    let query = supabase
      .from('questions')
      .select('*')
      .order('created_at', { ascending: false });
    if (activeInstId) {
      query = query.eq('institution_id', activeInstId);
    } else if (platformIndependent) {
      query = query.is('institution_id', null).eq('owner_type', 'platform');
    }
    const { data, error } = await query;

    if (error) {
      console.warn('Supabase fetchQuestions notice:', error.message);
      return null;
    }

    if (!data || data.length === 0) {
      return activeInstId ? {} : null;
    }

    // Group rows by subject
    const bank = {};
    data.forEach(row => {
      const sub = (row.subject || 'english').toLowerCase();
      if (!bank[sub]) bank[sub] = [];
      const rawOpts = Array.isArray(row.options) ? row.options : [];
      const metaEntry = rawOpts.find(o => o && o.__meta);
      const cleanOpts = rawOpts.filter(o => !o?.__meta);

      bank[sub].push({
        id: row.id,
        subject: row.subject,
        topic: row.topic,
        difficulty: row.difficulty,
        question: row.question_text,
        passage: row.passage,
        options: cleanOpts,
        correctOption: row.correct_option,
        hint: row.hint,
        explanation: row.explanation,
        year: row.year,
        diagramUrl: row.diagram_url || metaEntry?.diagramUrl || '',
        solutionImageUrl: row.solution_image_url || metaEntry?.solutionImageUrl || '',
        examStandard: row.exam_standard || metaEntry?.examStandard || 'ALL',
        questionFormat: row.question_format || metaEntry?.questionFormat || 'objective',
        marks: row.marks || metaEntry?.marks || 1
      });
    });

    return bank;
  } catch (err) {
    console.warn('Supabase network error in fetchQuestions:', err);
    return null;
  }
};

/**
 * Create a new question in Supabase
 */
export const createQuestion = async (q) => {
  try {
    const activeInstId = getActiveInstitutionId();
    const row = {
      id: q.id,
      owner_type: activeInstId ? 'institution' : 'platform',
      institution_id: activeInstId || null,
      visibility: activeInstId ? 'institution_private' : 'platform_shared',
      subject: (q.subject || 'english').toLowerCase(),
      topic: q.topic || 'General',
      difficulty: q.difficulty || 'Intermediate',
      question_text: q.question,
      passage: q.passage || null,
      options: packOptionsWithMeta(q),
      correct_option: String(q.questionFormat || '').toLowerCase() === 'theory' ? (q.correctOption ?? '') : q.correctOption,
      question_format: String(q.questionFormat || 'objective').toLowerCase() === 'theory' ? 'theory' : 'objective',
      exam_standard: q.examStandard || 'ALL',
      hint: q.hint || null,
      explanation: q.explanation || null,
      year: q.year || 2026
    };

    const { data, error } = await supabase
      .from('questions')
      .upsert(row)
      .select()
      .single();

    if (error) {
      console.warn('Supabase createQuestion notice:', error.message);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Supabase network error in createQuestion:', err);
    return null;
  }
};

/**
 * Insert new questions into Supabase in chunks of 100 (insert-only; never overwrites existing IDs).
 * Returns confirmed IDs and failed records separately so callers can cache only persisted rows and retry failures.
 */
export const bulkCreateQuestions = async (questions, { chunkSize = 100 } = {}) => {
  const list = Array.isArray(questions) ? questions : [];
  if (list.length === 0) {
    return { success: true, confirmedIds: [], failedRecords: [], error: null };
  }

  const activeInstId = getActiveInstitutionId();
  const confirmedIds = [];
  const failedRecords = [];
  let lastError = null;

  for (let i = 0; i < list.length; i += chunkSize) {
    const chunk = list.slice(i, i + chunkSize);
    const rows = chunk.map((q) => ({
      id: q.id,
      owner_type: activeInstId ? 'institution' : 'platform',
      institution_id: activeInstId || null,
      visibility: activeInstId ? 'institution_private' : 'platform_shared',
      status: 'active',
      subject: (q.subject || 'english').toLowerCase(),
      topic: q.topic || 'General',
      difficulty: q.difficulty || 'Intermediate',
      question_text: q.question,
      passage: q.passage || null,
      options: packOptionsWithMeta(q),
      correct_option: String(q.questionFormat || '').toLowerCase() === 'theory' ? (q.correctOption ?? '') : q.correctOption,
      question_format: String(q.questionFormat || 'objective').toLowerCase() === 'theory' ? 'theory' : 'objective',
      exam_standard: q.examStandard || 'ALL',
      hint: q.hint || null,
      explanation: q.explanation || null,
      year: q.year || 2026
    }));

    try {
      const { data, error } = await supabase
        .from('questions')
        .insert(rows)
        .select('id');

      if (error) {
        lastError = error;
        failedRecords.push(...chunk);
      } else {
        const persistedSet = new Set((data || []).map((r) => r.id));
        chunk.forEach((item) => {
          if (persistedSet.has(item.id)) {
            confirmedIds.push(item.id);
          } else {
            failedRecords.push(item);
          }
        });
      }
    } catch (err) {
      lastError = err;
      failedRecords.push(...chunk);
    }
  }

  return {
    success: failedRecords.length === 0 && !lastError,
    confirmedIds,
    failedRecords,
    error: lastError
  };
};

/**
 * Explicit ID-preserving question recovery RPC (never overwrites conflicting existing rows).
 */
export const recoverQuestionsViaRpc = async (questions) => {
  try {
    const activeInstId = getActiveInstitutionId();
    const { data, error } = await supabase.rpc('recover_question_records', {
      p_questions: questions || [],
      p_institution_id: activeInstId || null
    });
    if (error || !data?.success) {
      return { success: false, error: error || new Error('Question recovery failed.') };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Update an existing question
 */
export const updateQuestionRecord = async (id, fields) => {
  try {
    const updates = {};
    if (fields.subject !== undefined) updates.subject = fields.subject.toLowerCase();
    if (fields.topic !== undefined) updates.topic = fields.topic;
    if (fields.difficulty !== undefined) updates.difficulty = fields.difficulty;
    if (fields.question !== undefined) updates.question_text = fields.question;
    if (fields.passage !== undefined) updates.passage = fields.passage;
    if (fields.options !== undefined || fields.diagramUrl !== undefined || fields.solutionImageUrl !== undefined || fields.examStandard !== undefined || fields.questionFormat !== undefined || fields.marks !== undefined) {
      updates.options = packOptionsWithMeta(fields);
    }
    if (fields.questionFormat !== undefined) {
      updates.question_format = String(fields.questionFormat || 'objective').toLowerCase() === 'theory' ? 'theory' : 'objective';
    }
    if (fields.examStandard !== undefined) {
      updates.exam_standard = fields.examStandard || 'ALL';
    }
    if (fields.correctOption !== undefined) updates.correct_option = fields.correctOption;
    if (fields.hint !== undefined) updates.hint = fields.hint;
    if (fields.explanation !== undefined) updates.explanation = fields.explanation;
    if (fields.year !== undefined) updates.year = fields.year;
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('questions')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      console.warn('Supabase updateQuestionRecord notice:', error.message);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Supabase network error in updateQuestionRecord:', err);
    return null;
  }
};

/**
 * Delete a question from Supabase
 */
export const deleteQuestionRecord = async (id) => {
  try {
    const { error } = await supabase
      .from('questions')
      .delete()
      .eq('id', id);

    if (error) {
      console.warn('Supabase deleteQuestionRecord notice:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Supabase network error in deleteQuestionRecord:', err);
    return false;
  }
};

// ============================================================================
// 3. SCHEDULED EXAMS CRUD
// Table: 'scheduled_exams'
// ============================================================================

/**
 * Load all scheduled exams from Supabase
 */
export const fetchScheduledExams = async () => {
  try {
    const activeInstId = getActiveInstitutionId();
    let query = supabase
      .from('scheduled_exams')
      .select('*')
      .order('starts_at', { ascending: false });
    if (activeInstId) {
      query = query.eq('institution_id', activeInstId);
    }
    const { data, error } = await query;

    if (error) {
      console.warn('Supabase fetchScheduledExams notice:', error.message);
      return null;
    }

    return (data || []).map(row => ({
      id: row.id,
      title: row.title,
      accessCode: row.access_code,
      examType: row.exam_type,
      subjectIds: row.subject_ids || [],
      durationMinutes: row.duration_minutes,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      questionsBySubject: row.questions_by_subject || {},
      submissions: row.submissions || [],
      requireVenueCheckin: Boolean(row.require_venue_checkin),
      requireHallPin: Boolean(row.require_hall_pin),
      createdAt: row.created_at
    }));
  } catch (err) {
    console.warn('Supabase network error in fetchScheduledExams:', err);
    return null;
  }
};

/**
 * Server-validated scheduled examination creation & update RPC.
 * Validates all question IDs against public.questions and stores lean { id } references.
 */
export const saveScheduledExamViaRpc = async (exam, isUpdate = false) => {
  try {
    const activeInstId = getActiveInstitutionId();
    const { data, error } = await supabase.rpc('save_scheduled_exam', {
      p_exam: {
        ...exam,
        institutionId: activeInstId || null,
        isUpdate: Boolean(isUpdate)
      }
    });
    if (error || !data?.success) {
      return { success: false, error: error || new Error('Could not save scheduled examination.') };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Create a new scheduled exam in Supabase
 */
export const createScheduledExam = async (exam) => {
  try {
    const activeInstId = getActiveInstitutionId();
    const row = {
      id: exam.id,
      owner_type: activeInstId ? 'institution' : 'platform',
      institution_id: activeInstId || null,
      visibility: activeInstId ? 'institution_private' : 'platform_shared',
      title: exam.title,
      access_code: exam.accessCode,
      exam_type: exam.examType || 'jamb',
      subject_ids: exam.subjectIds || [],
      duration_minutes: exam.durationMinutes || 120,
      starts_at: exam.startsAt,
      ends_at: exam.endsAt,
      questions_by_subject: exam.questionsBySubject || {},
      submissions: exam.submissions || []
    };

    const { data, error } = await supabase
      .from('scheduled_exams')
      .upsert(row)
      .select()
      .single();

    if (error) {
      console.warn('Supabase createScheduledExam notice:', error.message);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Supabase network error in createScheduledExam:', err);
    return null;
  }
};

/**
 * Update scheduled exam (e.g. adding submissions)
 */
export const updateScheduledExamRecord = async (id, fields) => {
  try {
    const updates = {};
    if (fields.title !== undefined) updates.title = fields.title;
    if (fields.accessCode !== undefined) updates.access_code = fields.accessCode;
    if (fields.durationMinutes !== undefined) updates.duration_minutes = fields.durationMinutes;
    if (fields.startsAt !== undefined) updates.starts_at = fields.startsAt;
    if (fields.endsAt !== undefined) updates.ends_at = fields.endsAt;
    if (fields.questionsBySubject !== undefined) updates.questions_by_subject = fields.questionsBySubject;
    if (fields.submissions !== undefined) updates.submissions = fields.submissions;
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('scheduled_exams')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      console.warn('Supabase updateScheduledExamRecord notice:', error.message);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Supabase network error in updateScheduledExamRecord:', err);
    return null;
  }
};

/**
 * Delete a scheduled exam from Supabase
 */
export const deleteScheduledExamRecord = async (id) => {
  try {
    const { error } = await supabase
      .from('scheduled_exams')
      .delete()
      .eq('id', id);

    if (error) {
      console.warn('Supabase deleteScheduledExamRecord notice:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Supabase network error in deleteScheduledExamRecord:', err);
    return false;
  }
};

// ============================================================================
// 4. EXAM HISTORY / RESULTS CRUD
// Table: 'exam_history'
// ============================================================================

/**
 * Load user's exam attempt history from Supabase
 */
export const fetchExamHistory = async (candidateId = null) => {
  try {
    let query = supabase
      .from('exam_history')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (candidateId) {
      query = query.eq('candidate_id', candidateId);
    }

    const { data, error } = await query;

    if (error) {
      console.warn('Supabase fetchExamHistory notice:', error.message);
      return null;
    }

    return (data || []).map(row => {
      const cfg = row.exam_config || {};
      const isSched = Boolean(row.scheduled_exam_id);
      const rawSubj = row.subject_scores || cfg.subjectScores || {};
      const normalizedSubjects = {};
      Object.entries(rawSubj).forEach(([subId, s]) => {
        if (!s || typeof s !== 'object') return;
        const total = Number(s.total ?? s.attempted ?? 0);
        const correct = Number(s.correct ?? 0);
        const pct = s.percentage !== undefined ? Number(s.percentage) : (total > 0 ? Math.round((correct / total) * 100) : 0);
        normalizedSubjects[subId] = {
          ...s,
          correct,
          total,
          attempted: Number(s.attempted ?? total),
          score: Number(s.score ?? pct),
          percentage: pct
        };
      });
      return {
        id: row.id,
        timestamp: row.created_at,
        submittedAt: row.created_at,
        examType: row.exam_type || cfg.examType || 'JAMB UTME',
        score: row.score,
        totalScore: row.score,
        maxScore: row.max_score || 100,
        percentage: row.percentage,
        timeSpentSeconds: row.time_spent_seconds,
        subjectScores: normalizedSubjects,
        examConfig: cfg,
        candidateId: row.candidate_id,
        institutionId: row.institution_id || null,
        candidateName: row.candidate_name,
        scheduledExamId: row.scheduled_exam_id,
        isScheduled: isSched,
        resultsReleased: row.results_released !== undefined && row.results_released !== null
          ? Boolean(row.results_released)
          : (!isSched || Boolean(cfg.resultsReleased))
      };
    });
  } catch (err) {
    console.warn('Supabase network error in fetchExamHistory:', err);
    return null;
  }
};

/**
 * Save exam result to Supabase
 */
export const createExamHistoryRecord = async (record) => {
  try {
    const row = {
      id: record.id || `hist-${Date.now()}`,
      candidate_id: record.examConfig?.candidateId || record.candidateId || null,
      candidate_name: record.examConfig?.candidateName || record.candidateName || 'Candidate',
      candidate_reg: record.examConfig?.candidateReg || null,
      scheduled_exam_id: record.examConfig?.scheduledExamId || null,
      exam_type: record.examConfig?.examType || 'JAMB UTME',
      score: record.score,
      max_score: record.maxScore || 400,
      percentage: record.percentage,
      time_spent_seconds: record.timeSpentSeconds || 0,
      exam_config: record.examConfig || {},
      subject_scores: record.examConfig?.subjectScores || {}
    };

    const { data, error } = await supabase
      .from('exam_history')
      .upsert(row)
      .select()
      .single();

    if (error) {
      console.warn('Supabase createExamHistoryRecord notice:', error.message);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Supabase network error in createExamHistoryRecord:', err);
    return null;
  }
};

/**
 * Server-authoritative practice start via start_practice_attempt RPC.
 * Creates an immutable practice_attempt_manifests row and returns questions WITHOUT correct_option.
 */
export const startPracticeAttemptViaRpc = async ({
  candidateId = null,
  examType = 'JAMB UTME',
  subjects = ['english', 'mathematics', 'physics', 'chemistry'],
  selectedTopics = {},
  questionFormat = 'objective',
  examStandard = null,
  institutionId = null,
  isLiePractice = false,
  lieTopic = null,
  difficulty = null
}) => {
  try {
    const { data, error } = await supabase.rpc('start_practice_attempt', {
      p_candidate_id: candidateId || null,
      p_exam_type: examType,
      p_subjects: subjects,
      p_selected_topics: selectedTopics || {},
      p_question_format: questionFormat,
      p_exam_standard: examStandard || null,
      p_institution_id: institutionId || null,
      p_is_lie_practice: Boolean(isLiePractice),
      p_lie_topic: lieTopic || null,
      p_difficulty: difficulty || null
    });
    console.info('[PrepCBT] RPC start_practice_attempt:', {
      rpc: 'start_practice_attempt',
      candidateId: candidateId || null,
      authenticated: true,
      attemptIdReturned: Boolean(data?.attemptId),
      attemptId: data?.attemptId || null,
      errorCode: error?.code || null
    });
    if (error || !data?.success || !data?.attemptId) {
      return { success: false, error: error || new Error('Could not start practice attempt.') };
    }
    return {
      success: true,
      attemptId: data.attemptId,
      subjects: data.subjects || subjects,
      questionIdsBySubject: data.questionIdsBySubject || {},
      questionsBySubject: unpackQuestionsBySubject(data.questionsBySubject || {}),
      expiresAt: data.expiresAt || null
    };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Authoritative administrator result approval / release RPC.
 * Enforces platform-admin vs institution-admin ownership server-side.
 */
export const releaseExamResultsViaRpc = async ({
  scheduledExamId,
  candidateId = null,
  release = true
}) => {
  try {
    const { data, error } = await supabase.rpc('release_exam_results', {
      p_scheduled_exam_id: scheduledExamId,
      p_candidate_id: candidateId || null,
      p_release: Boolean(release)
    });
    if (error || !data?.success) {
      return { success: false, error: error || new Error('Could not update result release status.') };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Authoritative scheduled examination question delivery RPC.
 * Returns exact configured questions from scheduled_exams.questions_by_subject WITHOUT answer keys.
 */
export const fetchScheduledExamQuestionsViaRpc = async (scheduledExamId, accessCode = null) => {
  try {
    const rpcParams = { p_scheduled_exam_id: scheduledExamId };
    if (accessCode !== null && accessCode !== undefined && String(accessCode).trim() !== '') {
      rpcParams.p_access_code = String(accessCode).trim();
    }
    const { data, error } = await supabase.rpc('get_scheduled_exam_questions', rpcParams);
    const rawMsg = String(error?.message || '');
    const errCode = error?.code ? String(error.code) : null;
    let errorType = null;
    if (error || !data?.success) {
      if (errCode === '42883' || errCode === 'PGRST202') {
        errorType = 'missing_rpc';
      } else if (/venue check-in required/i.test(rawMsg)) {
        errorType = 'venue_checkin_required';
      } else if (/hall access pin/i.test(rawMsg)) {
        errorType = 'hall_pin_required';
      } else if (/unauthorised|authentication/i.test(rawMsg)) {
        errorType = 'unauthorised';
      } else if (/inactive|incomplete|no valid configured|not found|closed/i.test(rawMsg)) {
        errorType = 'invalid_config';
      } else {
        errorType = 'rpc_error';
      }
    }
    console.info('[PrepCBT] RPC get_scheduled_exam_questions:', {
      rpc: 'get_scheduled_exam_questions',
      scheduledExamId: scheduledExamId || null,
      success: Boolean(!error && data?.success),
      totalQuestions: data?.totalQuestions || 0,
      errorType,
      errorCode: errCode
    });
    if (error || !data?.success) {
      return {
        success: false,
        errorType,
        error: error || new Error('Could not load scheduled examination questions.')
      };
    }
    return {
      success: true,
      scheduledExamId: data.scheduledExamId || scheduledExamId,
      subjectIds: Array.isArray(data.subjectIds) ? data.subjectIds : [],
      totalQuestions: Number(data.totalQuestions || 0),
      markingConfig: data.markingConfig || null,
      questionsBySubject: data.questionsBySubject || {}
    };
  } catch (err) {
    return { success: false, errorType: 'network_error', error: err };
  }
};

/**
 * Post-release scheduled examination review RPC.
 * Returns questions, correct answers, and explanations ONLY after results_released = true.
 */
export const fetchScheduledExamReviewViaRpc = async (attemptId) => {
  try {
    const { data, error } = await supabase.rpc('get_scheduled_exam_review', {
      p_attempt_id: attemptId
    });
    if (error || !data?.success) {
      return { success: false, error: error || new Error('Examination review is not available.') };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Authoritative server-side examination submission via Stage 1B RPC.
 * Sends candidate responses so the server computes & persists official scores.
 */
export const submitCandidateAttemptViaRpc = async ({
  candidateId,
  attemptId,
  scheduledExamId = null,
  examType = 'JAMB UTME',
  maxScore = 100,
  timeSpentSeconds = 0,
  responses = {},
  questionIdsBySubject = null,
  metadata = {}
}) => {
  try {
    const examResultPayload = {
      responses: responses || {},
      ...(questionIdsBySubject && typeof questionIdsBySubject === 'object'
        ? { questionIdsBySubject }
        : {}),
      ...(metadata && typeof metadata === 'object' ? metadata : {})
    };
    const { data, error } = await supabase.rpc('submit_candidate_attempt', {
      p_candidate_id: candidateId,
      p_attempt_id: attemptId,
      p_scheduled_exam_id: scheduledExamId || null,
      p_exam_type: examType,
      p_total_score: 0,
      p_max_score: Number(maxScore) || 100,
      p_percentage: 0,
      p_time_spent_seconds: Math.max(0, Number(timeSpentSeconds) || 0),
      p_subject_scores: {},
      p_exam_result: examResultPayload
    });
    console.info('[PrepCBT] RPC submit_candidate_attempt:', {
      rpc: 'submit_candidate_attempt',
      candidateId: candidateId || null,
      attemptId: attemptId || null,
      scheduledExamId: scheduledExamId || null,
      isServerPractice: typeof attemptId === 'string' && attemptId.startsWith('prac-'),
      success: Boolean(!error && data?.success),
      errorCode: error?.code || null
    });
    if (error) {
      return { success: false, error };
    }
    return { success: Boolean(data?.success), data };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Register an independent candidate via Stage 1B SECURITY DEFINER RPC.
 * Uses the active Supabase Auth session; prevents duplicate profiles.
 */
export const registerIndependentCandidateViaRpc = async ({
  fullName,
  username,
  examType = 'JAMB UTME',
  registeredSubjects = ['english', 'mathematics', 'physics', 'chemistry']
}) => {
  try {
    const { data, error } = await supabase.rpc('register_independent_candidate', {
      p_full_name: fullName,
      p_username: username,
      p_exam_type: examType,
      p_registered_subjects: registeredSubjects
    });
    console.info('[PrepCBT] RPC submit_candidate_attempt:', {
      rpc: 'submit_candidate_attempt',
      candidateId: candidateId || null,
      attemptId: attemptId || null,
      scheduledExamId: scheduledExamId || null,
      isServerPractice: typeof attemptId === 'string' && attemptId.startsWith('prac-'),
      success: Boolean(!error && data?.success),
      errorCode: error?.code || null
    });
    if (error) {
      return { success: false, error };
    }
    return { success: Boolean(data?.success), data };
  } catch (err) {
    return { success: false, error: err };
  }
};

const sha256Hex = async (rawValue) => {
  const bytes = new TextEncoder().encode(rawValue);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
};

const generateRawLegacyClaimToken = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const randomBytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(randomBytes);
  const chars = Array.from(randomBytes, (b) => alphabet[b % alphabet.length]);
  return `PCBT-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}-${chars.slice(12, 16).join('')}`;
};

/**
 * Administrator helper: generates a cryptographically random one-time claim token,
 * hashes it with SHA-256 before sending to issue_legacy_claim_token RPC, and returns
 * ONLY the candidate-facing raw token for secure delivery (never exposing the hash).
 */
export const issueLegacyClaimTokenForCandidate = async (candidateId, expiresInHours = 48) => {
  try {
    const rawToken = generateRawLegacyClaimToken();
    const tokenHash = await sha256Hex(rawToken);
    const { data, error } = await supabase.rpc('issue_legacy_claim_token', {
      p_candidate_id: candidateId,
      p_token_hash: tokenHash,
      p_expires_in_hours: expiresInHours
    });
    if (error || !data?.success) {
      return { success: false, error: error || new Error('Could not issue legacy claim token.') };
    }
    return {
      success: true,
      claimToken: rawToken,
      tokenId: data.tokenId,
      expiresAt: data.expiresAt
    };
  } catch (err) {
    return { success: false, error: err };
  }
};

/**
 * Candidate helper: hashes a candidate-provided one-time claim token (if any)
 * and calls link_legacy_candidate_account RPC under the authenticated session.
 */
export const linkLegacyCandidateAccountWithToken = async (candidateId, rawClaimToken = '') => {
  try {
    const cleanToken = String(rawClaimToken || '').trim().toUpperCase();
    const tokenHash = cleanToken ? await sha256Hex(cleanToken) : null;
    const { data, error } = await supabase.rpc('link_legacy_candidate_account', {
      p_candidate_id: candidateId,
      p_claim_token_hash: tokenHash
    });
    if (error || !data?.success) {
      return { success: false, error: error || new Error('Could not link legacy candidate account.') };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err };
  }
};

// ============================================================================
// UNIFIED PASSCODE RECOVERY HELPERS
// ============================================================================

export const requestEmailPasscodeRecovery = async ({ email, accountType = 'independent', redirectTo }) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: {
        action: 'request_email_recovery',
        email: String(email || '').trim().toLowerCase(),
        accountType,
        redirectTo: redirectTo || window.location.origin
      }
    });
    if (error || !data?.success) {
      return {
        success: false,
        error: await extractEdgeFunctionError(data, error, 'Could not initiate email recovery.')
      };
    }
    return { success: true, message: data.message };
  } catch (err) {
    return { success: false, error: err?.message || 'Could not initiate email recovery.' };
  }
};

export const requestUsernameRecoveryGuidance = async ({ username, accountType = 'independent' }) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: {
        action: 'request_username_help',
        username: String(username || '').trim().toLowerCase(),
        accountType
      }
    });
    if (error || !data?.success) {
      return {
        success: false,
        error: await extractEdgeFunctionError(data, error, 'Could not process recovery request.')
      };
    }
    return { success: true, message: data.message };
  } catch (err) {
    return { success: false, error: err?.message || 'Could not process recovery request.' };
  }
};

export const verifyPasscodeRecoveryToken = async (token) => {
  if (!supabase) return { valid: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: { action: 'verify_token', token: String(token || '').trim() }
    });
    if (error || !data?.valid) {
      return {
        valid: false,
        error: await extractEdgeFunctionError(data, error, 'Invalid or expired recovery token.')
      };
    }
    return data;
  } catch (err) {
    return { valid: false, error: err?.message || 'Invalid or expired recovery token.' };
  }
};

export const completeTokenPasscodeRecovery = async ({ token, newPassword }) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: {
        action: 'complete_recovery',
        token: String(token || '').trim(),
        newPassword
      }
    });
    if (error || !data?.success) {
      return {
        success: false,
        error: await extractEdgeFunctionError(data, error, 'Could not complete passcode recovery.')
      };
    }
    return data;
  } catch (err) {
    return { success: false, error: err?.message || 'Could not complete passcode recovery.' };
  }
};

export const completeSupabaseEmailRecoveryPassword = async (newPassword) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      return { success: false, error: error.message || 'Could not update passcode.' };
    }
    await supabase.auth.signOut().catch(() => {});
    return { success: true, user: data?.user || null };
  } catch (err) {
    return { success: false, error: err?.message || 'Could not update passcode.' };
  }
};

export const issueAdminPasscodeRecoveryToken = async ({ candidateId, expiresInHours = 24 }) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: { action: 'issue_token', candidateId, expiresInHours }
    });
    if (error || !data?.success) {
      return {
        success: false,
        error: await extractEdgeFunctionError(data, error, 'Could not issue recovery token.')
      };
    }
    return data;
  } catch (err) {
    return { success: false, error: err?.message || 'Could not issue recovery token.' };
  }
};

export const listAdminPasscodeRecoveryTokens = async (institutionId = null) => {
  if (!supabase) return { success: false, tokens: [] };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: { action: 'list_tokens', institutionId }
    });
    if (error || !data?.success) {
      return {
        success: false,
        tokens: [],
        error: await extractEdgeFunctionError(data, error, 'Could not load recovery tokens.')
      };
    }
    return { success: true, tokens: data.tokens || [] };
  } catch (err) {
    return { success: false, tokens: [], error: err?.message };
  }
};

export const revokeAdminPasscodeRecoveryToken = async (tokenId) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('passcode-recovery', {
      body: { action: 'revoke_token', tokenId }
    });
    if (error || !data?.success) {
      return {
        success: false,
        error: await extractEdgeFunctionError(data, error, 'Could not revoke recovery token.')
      };
    }
    return data;
  } catch (err) {
    return { success: false, error: err?.message || 'Could not revoke recovery token.' };
  }
};

// ============================================================================
// THEORY GRADING & HANDWRITTEN WORKINGS STORAGE
// ============================================================================

export const uploadTheoryWorkingFile = async (file, questionId = 'q', attemptId = null) => {
  if (!supabase) return { success: false, error: 'Supabase is not configured.' };
  if (!file) return { success: false, error: 'No file selected.' };
  if (file.size > 5 * 1024 * 1024) {
    return { success: false, error: 'File size must be 5 MB or less.' };
  }
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  if (!allowedTypes.includes(file.type)) {
    return { success: false, error: 'Only JPG, PNG, WebP images or PDF files are supported.' };
  }
  try {
    const { data: authData, error: authErr } = await supabase.auth.getUser();
    const uid = authData?.user?.id;
    if (authErr || !uid) {
      return { success: false, error: 'Please sign in to upload handwritten workings.' };
    }
    const safeExt = (file.name.split('.').pop() || 'jpg').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
    const safeQ = String(questionId || 'q').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    const safeAttempt = attemptId ? String(attemptId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : null;
    const storagePath = safeAttempt
      ? `${uid}/${safeAttempt}/${safeQ}/${Date.now()}.${safeExt}`
      : `${uid}/${safeQ}-${Date.now()}.${safeExt}`;

    const { error: uploadErr } = await supabase.storage
      .from('theory-workings')
      .upload(storagePath, file, { upsert: true, contentType: file.type });

    if (uploadErr) {
      return { success: false, error: uploadErr.message || 'Upload failed.' };
    }
    return { success: true, path: storagePath, name: file.name };
  } catch (err) {
    return { success: false, error: err?.message || 'Could not upload workings.' };
  }
};

export const getTheoryWorkingSignedUrl = async (storagePath, expiresInSeconds = 3600) => {
  if (!supabase || !storagePath) return null;
  try {
    const { data, error } = await supabase.storage
      .from('theory-workings')
      .createSignedUrl(storagePath, expiresInSeconds);
    if (error || !data?.signedUrl) return null;
    return data.signedUrl;
  } catch {
    return null;
  }
};

export const saveAttemptResponseViaRpc = async ({ attemptId, questionId, responseText, responseMeta = {} }) => {
  if (!supabase || !attemptId || !questionId) {
    return { success: false, error: { message: 'Missing attempt or question identifier.' } };
  }
  try {
    const { data, error } = await supabase.rpc('save_attempt_response', {
      p_attempt_id: attemptId,
      p_question_id: questionId,
      p_response_text: responseText ?? '',
      p_response_meta: responseMeta || {}
    });
    if (error) return { success: false, error };
    return { success: Boolean(data?.success), data };
  } catch (err) {
    return { success: false, error: err };
  }
};

export const getAttemptResponsesViaRpc = async (attemptId) => {
  if (!supabase || !attemptId) {
    return { success: false, responses: {}, savedAtByQuestion: {} };
  }
  try {
    const { data, error } = await supabase.rpc('get_attempt_responses', {
      p_attempt_id: attemptId
    });
    if (error || !data?.success) {
      return { success: false, responses: {}, savedAtByQuestion: {}, error };
    }
    return {
      success: true,
      responses: data.responses || {},
      savedAtByQuestion: data.savedAtByQuestion || {}
    };
  } catch (err) {
    return { success: false, responses: {}, savedAtByQuestion: {}, error: err };
  }
};

export const gradeTheoryAttemptViaRpc = async ({ attemptId, theoryGrades }) => {
  if (!supabase) return { success: false, error: { message: 'Supabase is not configured.' } };
  try {
    const { data, error } = await supabase.rpc('grade_theory_attempt', {
      p_attempt_id: attemptId,
      p_theory_grades: theoryGrades || {}
    });
    if (error) return { success: false, error };
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err };
  }
};

export const suggestTheoryGradeViaAi = async (payload) => {
  if (!supabase) return { success: false, aiConfigured: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await supabase.functions.invoke('grade-theory-ai', {
      body: payload
    });
    if (error || !data?.success) {
      return {
        success: false,
        aiConfigured: data?.aiConfigured !== false,
        error: await extractEdgeFunctionError(data, error, 'AI grading suggestion unavailable. Enter marks manually.')
      };
    }
    return data;
  } catch (err) {
    return {
      success: false,
      aiConfigured: false,
      error: err?.message || 'AI grading suggestion unavailable. Enter marks manually.'
    };
  }
};

export const setCandidateAttendanceViaRpc = async (candidateId, attendanceStatus) => {
  if (!supabase) return { success: false, error: { message: 'Supabase is not configured.' } };
  try {
    const { data, error } = await supabase.rpc('set_candidate_attendance', {
      p_candidate_id: candidateId,
      p_attendance_status: attendanceStatus
    });
    if (error) return { success: false, error };
    return { success: Boolean(data?.success), data };
  } catch (err) {
    return { success: false, error: err };
  }
};

export const setScheduledExamProctoringViaRpc = async ({
  scheduledExamId,
  requireVenueCheckin = false,
  requireHallPin = false
}) => {
  if (!supabase) return { success: false, error: { message: 'Supabase is not configured.' } };
  try {
    const { data, error } = await supabase.rpc('set_scheduled_exam_proctoring', {
      p_scheduled_exam_id: scheduledExamId,
      p_require_venue_checkin: Boolean(requireVenueCheckin),
      p_require_hall_pin: Boolean(requireHallPin)
    });
    if (error) return { success: false, error };
    return { success: Boolean(data?.success), data };
  } catch (err) {
    return { success: false, error: err };
  }
};
