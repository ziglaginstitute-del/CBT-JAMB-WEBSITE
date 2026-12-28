// Supabase Edge Function: passcode-recovery
// Unified, rate-limited passcode recovery endpoint for:
// - Email recovery (independent & verified-email school candidates)
// - Admin-assisted token recovery (independent & school candidates without email)
// Never exposes passwords, service-role keys, or account existence.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const WINDOW_SECONDS = 15 * 60;
const MAX_IP_ATTEMPTS = 20;

function getTrustedClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp && /^[0-9a-fA-F:.]{3,45}$/.test(cfIp)) return cfIp;
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp && /^[0-9a-fA-F:.]{3,45}$/.test(realIp)) return realIp;
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost && /^[0-9a-fA-F:.]{3,45}$/.test(rightmost)) return rightmost;
  }
  return 'untrusted';
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function generateRandomTokenHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const isStrongPassword = (pw: string) =>
  pw.length >= 8 && /[A-Za-z]/.test(pw) && /\d/.test(pw) && /[^A-Za-z0-9]/.test(pw);

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed.' });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

    if (!supabaseUrl || !serviceRoleKey || !anonKey) {
      return jsonResponse(500, { error: 'Recovery service is not configured.' });
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse(400, { error: 'Invalid JSON payload.' });
    }

    const action = String(body.action || '');
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // =========================================================================
    // ADMIN-AUTHENTICATED ACTIONS (issue_token, list_tokens, revoke_token)
    // =========================================================================
    if (action === 'issue_token' || action === 'list_tokens' || action === 'revoke_token') {
      const authHeader = req.headers.get('Authorization') ?? '';
      if (!authHeader.startsWith('Bearer ')) {
        return jsonResponse(401, { error: 'Administrator authentication required.' });
      }

      const callerClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader } },
        auth: { persistSession: false, autoRefreshToken: false }
      });

      const { data: callerAuth, error: callerErr } = await callerClient.auth.getUser();
      if (callerErr || !callerAuth?.user?.id) {
        return jsonResponse(401, { error: 'Invalid or expired administrator session.' });
      }

      if (action === 'issue_token') {
        const candidateId = String(body.candidateId || '').trim();
        const expiresInHours = Number(body.expiresInHours || 24);
        if (!candidateId) {
          return jsonResponse(400, { error: 'candidateId is required.' });
        }

        const rawToken = generateRandomTokenHex(24);
        const tokenHash = await sha256Hex(rawToken);

        const { data: rpcRes, error: rpcErr } = await callerClient.rpc('create_passcode_recovery_token', {
          p_candidate_id: candidateId,
          p_token_hash: tokenHash,
          p_expires_in_hours: expiresInHours
        });

        if (rpcErr || !rpcRes?.success) {
          return jsonResponse(403, { error: rpcErr?.message || 'Unable to issue recovery token.' });
        }

        return jsonResponse(200, {
          success: true,
          tokenId: rpcRes.tokenId,
          candidateId: rpcRes.candidateId,
          token: rawToken,
          expiresAt: rpcRes.expiresAt
        });
      }

      if (action === 'list_tokens') {
        const institutionId = body.institutionId ? String(body.institutionId).trim() : null;
        const { data: rows, error: listErr } = await callerClient.rpc('list_passcode_recovery_tokens', {
          p_institution_id: institutionId
        });
        if (listErr) {
          return jsonResponse(403, { error: listErr.message || 'Unable to list recovery tokens.' });
        }
        return jsonResponse(200, { success: true, tokens: rows || [] });
      }

      if (action === 'revoke_token') {
        const tokenId = String(body.tokenId || '').trim();
        if (!tokenId) {
          return jsonResponse(400, { error: 'tokenId is required.' });
        }
        const { data: revRes, error: revErr } = await callerClient.rpc('revoke_passcode_recovery_token', {
          p_token_id: tokenId
        });
        if (revErr || !revRes?.success) {
          return jsonResponse(403, { error: revErr?.message || 'Unable to revoke recovery token.' });
        }
        return jsonResponse(200, { success: true, tokenId: revRes.tokenId });
      }
    }

    // =========================================================================
    // PRE-AUTH CANDIDATE ACTIONS (rate-limited per trusted client IP)
    // =========================================================================
    const ipHash = await sha256Hex(getTrustedClientIp(req));
    const { data: limitRes, error: limitErr } = await adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: `rec_ip:${ipHash}`,
      p_max_attempts: MAX_IP_ATTEMPTS,
      p_window_seconds: WINDOW_SECONDS
    });

    if (limitErr) {
      return jsonResponse(503, { error: 'Recovery service temporarily unavailable.' });
    }
    if (limitRes?.allowed === false) {
      return jsonResponse(429, { error: 'Too many recovery attempts. Please wait 15 minutes and try again.' });
    }

    if (action === 'request_email_recovery') {
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      const redirectTo = String(body.redirectTo || '').trim();
      if (!cleanEmail || !cleanEmail.includes('@') || cleanEmail.endsWith('.internal')) {
        return jsonResponse(400, { error: 'Please enter a valid email address.' });
      }

      // Trigger Supabase Auth recovery email when applicable; always return generic response
      await authClient.auth.resetPasswordForEmail(cleanEmail, {
        ...(redirectTo ? { redirectTo } : {})
      }).catch(() => {});

      return jsonResponse(200, {
        success: true,
        message: 'If an account with that email address exists and is verified, a passcode recovery link has been sent.'
      });
    }

    if (action === 'request_username_help') {
      const cleanUsername = String(body.username || '').trim().toLowerCase();
      const accountType = body.accountType === 'school' ? 'school' : 'independent';
      if (!cleanUsername || cleanUsername.length < 2) {
        return jsonResponse(400, { error: 'Please enter your username.' });
      }

      return jsonResponse(200, {
        success: true,
        message: accountType === 'school'
          ? 'If your account exists, contact your School Exam Officer or Administrator to issue a single-use recovery token.'
          : 'If your account exists without an email address, contact the PrepCBT Platform Administrator to issue a single-use recovery token.'
      });
    }

    if (action === 'verify_token') {
      const rawToken = String(body.token || '').trim();
      if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
        return jsonResponse(400, { valid: false, error: 'Invalid recovery token format.' });
      }
      const tokenHash = await sha256Hex(rawToken);
      const { data, error } = await adminClient.rpc('verify_passcode_recovery_token', {
        p_token_hash: tokenHash
      });
      if (error || !data?.valid) {
        return jsonResponse(400, { valid: false, error: data?.reason || 'Invalid or expired recovery token.' });
      }
      return jsonResponse(200, {
        valid: true,
        candidateId: data.candidateId,
        fullName: data.fullName,
        username: data.username,
        candidateType: data.candidateType,
        institutionId: data.institutionId,
        institutionName: data.institutionName,
        expiresAt: data.expiresAt
      });
    }

    if (action === 'complete_recovery') {
      const rawToken = String(body.token || '').trim();
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
        return jsonResponse(400, { error: 'Invalid recovery token format.' });
      }
      if (!isStrongPassword(newPassword)) {
        return jsonResponse(400, {
          error: 'Passcode must be at least 8 characters and include letters, numbers, and a special character.'
        });
      }

      const tokenHash = await sha256Hex(rawToken);
      const { data: preview, error: prevErr } = await adminClient.rpc('verify_passcode_recovery_token', {
        p_token_hash: tokenHash
      });

      if (prevErr || !preview?.valid || !preview?.candidateId) {
        return jsonResponse(400, { error: preview?.reason || 'Invalid or expired recovery token.' });
      }

      let resolvedUserId: string | null = preview.userId || null;

      if (resolvedUserId) {
        const { error: updErr } = await adminClient.auth.admin.updateUserById(resolvedUserId, {
          password: newPassword
        });
        if (updErr) {
          console.error('Passcode recovery Auth update error:', updErr.message);
          return jsonResponse(500, { error: 'Unable to update your authentication passcode.' });
        }
      } else {
        // Legacy unbound candidate: create Auth identity and bind without creating a duplicate candidate
        const safeSlug = String(preview.candidateId).toLowerCase().replace(/[^a-z0-9-]/g, '');
        const domain = preview.candidateType === 'institutional'
          ? 'student.prepcbt.internal'
          : 'independent.prepcbt.internal';
        const prefix = preview.candidateType === 'institutional' ? 'school' : 'ind';
        const internalEmail = `${prefix}.${safeSlug}@${domain}`;

        const { data: createdAuth, error: createErr } = await adminClient.auth.admin.createUser({
          email: internalEmail,
          password: newPassword,
          email_confirm: true,
          user_metadata: {
            full_name: preview.fullName,
            username: preview.username,
            role: 'candidate',
            candidate_type: preview.candidateType || 'independent'
          }
        });

        if (createErr || !createdAuth?.user?.id) {
          console.error('Passcode recovery Auth link creation error:', createErr?.message || 'missing user');
          return jsonResponse(500, { error: 'Unable to link your authentication identity.' });
        }
        resolvedUserId = createdAuth.user.id;
      }

      const { data: consumed, error: consErr } = await adminClient.rpc('consume_passcode_recovery_token', {
        p_token_hash: tokenHash,
        p_user_id: resolvedUserId
      });

      if (consErr || !consumed?.success) {
        return jsonResponse(400, { error: consErr?.message || 'Could not complete passcode recovery.' });
      }

      return jsonResponse(200, {
        success: true,
        candidateId: consumed.candidateId,
        username: consumed.username,
        candidateType: consumed.candidateType,
        institutionName: preview.institutionName || null
      });
    }

    return jsonResponse(400, { error: 'Unsupported recovery action.' });
  } catch (err) {
    console.error('passcode-recovery unexpected error:', err instanceof Error ? err.message : 'Unknown error');
    return jsonResponse(500, { error: 'Recovery request failed due to an unexpected error.' });
  }
});
