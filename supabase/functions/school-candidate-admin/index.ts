// Supabase Edge Function: school-candidate-admin
// Server-side credential provisioning, password reset, credential revocation,
// and activation invitation generation for School Administrators.
// Never stores plaintext passwords in PostgreSQL or logs.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

function generateStrongTempPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?';
  const all = upper + lower + digits + symbols;
  const rand = new Uint8Array(length);
  crypto.getRandomValues(rand);
  const chars = [
    upper[rand[0] % upper.length],
    lower[rand[1] % lower.length],
    digits[rand[2] % digits.length],
    symbols[rand[3] % symbols.length]
  ];
  for (let i = 4; i < length; i++) {
    chars.push(all[rand[i] % all.length]);
  }
  return chars.sort(() => (crypto.getRandomValues(new Uint8Array(1))[0] % 2 === 0 ? 1 : -1)).join('');
}

function generateRandomTokenHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed.' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const authHeader = req.headers.get('Authorization') ?? '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse(500, { error: 'Service not configured.' });
  }
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse(401, { error: 'Authentication required.' });
  }

  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const { data: callerAuth, error: callerErr } = await callerClient.auth.getUser();
  if (callerErr || !callerAuth?.user?.id) {
    return jsonResponse(401, { error: 'Invalid or expired administrator session.' });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON payload.' });
  }

  const action = String(body.action || '');
  const institutionId = String(body.institutionId || '').trim();
  if (!institutionId) {
    return jsonResponse(400, { error: 'institutionId is required.' });
  }

  // Authorize caller: must be platform admin OR owner/admin/staff of this institution
  const [{ data: isPlat }, { data: isAdm }, { data: hasInstRole }] = await Promise.all([
    callerClient.rpc('is_platform_admin'),
    callerClient.rpc('is_admin'),
    callerClient.rpc('has_institution_role', {
      p_inst_id: institutionId,
      p_roles: ['owner', 'admin', 'staff']
    })
  ]);

  if (!isPlat && !isAdm && !hasInstRole) {
    return jsonResponse(403, { error: 'Unauthorised: you do not manage this institution.' });
  }

  const { data: instRow } = await adminClient
    .from('institutions')
    .select('id, name, code, status')
    .eq('id', institutionId)
    .maybeSingle();

  if (!instRow || instRow.status !== 'active') {
    return jsonResponse(400, { error: 'Target institution is not active.' });
  }

  if (action === 'provision') {
    const items = Array.isArray(body.candidates) ? body.candidates : [];
    if (items.length === 0 || items.length > 200) {
      return jsonResponse(400, { error: 'Provide between 1 and 200 candidates per batch.' });
    }

    const provisioned: Array<Record<string, unknown>> = [];
    for (const rawItem of items as Array<Record<string, unknown>>) {
      const fullName = String(rawItem.fullName || '').trim();
      const username = String(rawItem.username || '').trim().toLowerCase();
      const classGroup = rawItem.classGroup ? String(rawItem.classGroup).trim() : null;
      const examType = String(rawItem.examType || 'JAMB UTME').trim();
      const subjects = Array.isArray(rawItem.registeredSubjects)
        ? rawItem.registeredSubjects
        : ['english', 'mathematics', 'physics', 'chemistry'];
      const mode = String(rawItem.onboardingMode || 'credentials'); // 'credentials' | 'invitation'
      const tempPassword = mode === 'credentials'
        ? (String(rawItem.temporaryPassword || '').trim() || generateStrongTempPassword(10))
        : generateStrongTempPassword(20);

      if (!fullName || !username || !/^[a-z0-9._/-]{3,64}$/.test(username)) {
        return jsonResponse(400, { error: `Invalid name or username for ${fullName || username || 'candidate'}.` });
      }

      const candidateId = String(rawItem.id || `cand-${crypto.randomUUID().replace(/-/g, '')}`);
      const safeSlug = candidateId.toLowerCase().replace(/[^a-z0-9-]/g, '');
      const internalAuthId = `school.${safeSlug}@student.prepcbt.internal`;

      // Check existing username uniqueness
      const { data: existingByUser } = await adminClient
        .from('candidates')
        .select('id, institution_id')
        .ilike('username', username)
        .limit(1)
        .maybeSingle();

      if (existingByUser && existingByUser.id !== candidateId) {
        return jsonResponse(409, { error: `Username "${username}" is already assigned.` });
      }

      let authUserId: string | null = null;
      if (mode === 'credentials') {
        const { data: createdAuth, error: authErr } = await adminClient.auth.admin.createUser({
          email: internalAuthId,
          password: tempPassword,
          email_confirm: true,
          app_metadata: {
            must_change_password: true,
            candidate_id: candidateId,
            institution_id: institutionId
          },
          user_metadata: {
            role: 'candidate',
            candidate_type: 'institutional',
            institution_id: institutionId,
            username,
            full_name: fullName
          }
        });
        if (authErr || !createdAuth?.user?.id) {
          return jsonResponse(500, { error: `Could not provision Auth identity for ${username}.` });
        }
        authUserId = createdAuth.user.id;
      }

      const { error: upsertErr } = await adminClient
        .from('candidates')
        .upsert({
          id: candidateId,
          user_id: authUserId,
          full_name: fullName,
          username,
          password: '[AUTH_MANAGED]',
          email: null,
          exam_type: examType,
          category: instRow.name,
          candidate_type: 'institutional',
          institution_id: institutionId,
          is_self_registered: false,
          results_released: false,
          registered_subjects: subjects,
          center: instRow.name,
          status: 'Pending',
          must_change_password: mode === 'credentials',
          credential_status: mode === 'credentials' ? 'temporary' : 'invited',
          credential_issued_at: mode === 'credentials' ? new Date().toISOString() : null,
          class_group: classGroup
        }, { onConflict: 'id' });

      if (upsertErr) {
        return jsonResponse(500, { error: `Failed to save candidate ${username}: ${upsertErr.message}` });
      }

      if (authUserId) {
        await adminClient.rpc('bind_school_candidate_auth_and_enrolment', {
          p_candidate_id: candidateId,
          p_user_id: authUserId
        });
      } else {
        await adminClient.from('candidate_institution_enrollments').upsert({
          candidate_id: candidateId,
          institution_id: institutionId,
          status: 'invited',
          registration_source: 'invitation'
        }, { onConflict: 'candidate_id,institution_id' });
      }

      provisioned.push({
        id: candidateId,
        fullName,
        username,
        classGroup,
        credentialStatus: mode === 'credentials' ? 'temporary' : 'invited',
        mustChangePassword: mode === 'credentials',
        temporaryPassword: mode === 'credentials' ? tempPassword : null
      });
    }

    await adminClient.from('audit_logs').insert({
      actor_user_id: callerAuth.user.id,
      action: 'school_candidates_provisioned',
      target_type: 'institution',
      target_id: institutionId,
      institution_id: institutionId,
      details: { count: provisioned.length }
    });

    return jsonResponse(200, { success: true, candidates: provisioned });
  }

  if (action === 'reset_password') {
    const candidateId = String(body.candidateId || '').trim();
    const customPass = String(body.temporaryPassword || '').trim();
    const tempPassword = customPass || generateStrongTempPassword(10);

    const { data: cand } = await adminClient
      .from('candidates')
      .select('id, user_id, username, institution_id, candidate_type')
      .eq('id', candidateId)
      .eq('institution_id', institutionId)
      .eq('candidate_type', 'institutional')
      .maybeSingle();

    if (!cand) {
      return jsonResponse(404, { error: 'Candidate not found in this institution.' });
    }

    const safeSlug = cand.id.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const internalAuthId = `school.${safeSlug}@student.prepcbt.internal`;
    let authUserId = cand.user_id as string | null;

    if (authUserId) {
      const { error: updErr } = await adminClient.auth.admin.updateUserById(authUserId, {
        password: tempPassword,
        email_confirm: true,
        ban_duration: 'none'
      });
      if (updErr) {
        return jsonResponse(500, { error: 'Failed to update Auth password.' });
      }
    } else {
      const { data: created, error: crErr } = await adminClient.auth.admin.createUser({
        email: internalAuthId,
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          role: 'candidate',
          candidate_type: 'institutional',
          institution_id: institutionId,
          username: cand.username
        }
      });
      if (crErr || !created?.user?.id) {
        return jsonResponse(500, { error: 'Failed to provision Auth user.' });
      }
      authUserId = created.user.id;
    }

    await adminClient
      .from('candidates')
      .update({
        user_id: authUserId,
        password: '[AUTH_MANAGED]',
        must_change_password: true,
        credential_status: 'temporary',
        credential_issued_at: new Date().toISOString(),
        credentials_revoked_at: null,
        updated_at: new Date().toISOString()
      })
      .eq('id', cand.id);

    await adminClient.rpc('bind_school_candidate_auth_and_enrolment', {
      p_candidate_id: cand.id,
      p_user_id: authUserId
    });

    await adminClient.from('audit_logs').insert({
      actor_user_id: callerAuth.user.id,
      action: 'school_candidate_password_reset',
      target_type: 'candidate',
      target_id: cand.id,
      institution_id: institutionId,
      details: { username: cand.username }
    });

    return jsonResponse(200, {
      success: true,
      candidateId: cand.id,
      username: cand.username,
      temporaryPassword: tempPassword,
      credentialStatus: 'temporary',
      mustChangePassword: true
    });
  }

  if (action === 'revoke_credentials') {
    const candidateId = String(body.candidateId || '').trim();
    const { data: cand } = await adminClient
      .from('candidates')
      .select('id, user_id, username, institution_id')
      .eq('id', candidateId)
      .eq('institution_id', institutionId)
      .eq('candidate_type', 'institutional')
      .maybeSingle();

    if (!cand) {
      return jsonResponse(404, { error: 'Candidate not found in this institution.' });
    }

    if (cand.user_id) {
      await adminClient.auth.admin.updateUserById(cand.user_id, {
        ban_duration: '876000h'
      }).catch(() => {});
    }

    await adminClient
      .from('candidates')
      .update({
        credential_status: 'revoked',
        credentials_revoked_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', cand.id);

    await adminClient.from('audit_logs').insert({
      actor_user_id: callerAuth.user.id,
      action: 'school_candidate_credentials_revoked',
      target_type: 'candidate',
      target_id: cand.id,
      institution_id: institutionId,
      details: { username: cand.username }
    });

    return jsonResponse(200, { success: true, candidateId: cand.id, credentialStatus: 'revoked' });
  }

  if (action === 'create_activation') {
    const candidateId = String(body.candidateId || '').trim();
    const expiresInDays = Number(body.expiresInDays || 7);
    const rawToken = generateRandomTokenHex(24);
    const tokenHash = await sha256Hex(rawToken);

    const { data: invRes, error: invErr } = await callerClient.rpc('create_school_activation_invitation', {
      p_institution_id: institutionId,
      p_candidate_id: candidateId,
      p_token_hash: tokenHash,
      p_expires_in_days: expiresInDays
    });

    if (invErr || !invRes?.id) {
      return jsonResponse(400, { error: invErr?.message || 'Could not create activation invitation.' });
    }

    return jsonResponse(200, {
      success: true,
      invitationId: invRes.id,
      candidateId,
      token: rawToken,
      expiresAt: invRes.expiresAt
    });
  }

  return jsonResponse(400, { error: 'Unsupported action.' });
});
