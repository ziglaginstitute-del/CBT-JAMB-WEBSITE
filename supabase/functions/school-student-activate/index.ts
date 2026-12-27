// Supabase Edge Function: school-student-activate
// Public, rate-limited endpoint for Method 2 school candidate activation invitations.
// Verifies hashed single-use token, lets the student set their own password in
// Supabase Auth, atomically consumes the invitation, and returns an Auth session.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const WINDOW_SECONDS = 15 * 60;
const MAX_IP_ATTEMPTS = 25;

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

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse(500, { error: 'Activation service not configured.' });
  }

  let body: { action?: string; token?: string; newPassword?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, { error: 'Invalid request payload.' });
  }

  const action = String(body.action || 'verify');
  const rawToken = String(body.token || '').trim();
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
    return jsonResponse(400, { valid: false, error: 'Invalid activation token format.' });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const ipHash = await sha256Hex(getTrustedClientIp(req));
  const { data: limitRes, error: limitErr } = await adminClient.rpc('check_and_increment_username_login_rate_limit', {
    p_rate_key: `act_ip:${ipHash}`,
    p_max_attempts: MAX_IP_ATTEMPTS,
    p_window_seconds: WINDOW_SECONDS
  });

  if (limitErr) {
    return jsonResponse(503, { error: 'Activation service temporarily unavailable.' });
  }
  if (limitRes?.allowed === false) {
    return jsonResponse(429, { error: 'Too many activation attempts. Please wait 15 minutes and try again.' });
  }

  const tokenHash = await sha256Hex(rawToken);

  if (action === 'verify') {
    const { data, error } = await adminClient.rpc('verify_school_activation_token', {
      p_token_hash: tokenHash
    });
    if (error || !data?.valid) {
      return jsonResponse(400, { valid: false, error: data?.reason || 'Invalid or expired activation token.' });
    }
    return jsonResponse(200, data);
  }

  if (action === 'activate') {
    const newPassword = String(body.newPassword || '').trim();
    if (!isStrongPassword(newPassword)) {
      return jsonResponse(400, {
        error: 'Password must be at least 8 characters and include letters, numbers, and a special character.'
      });
    }

    const { data: preview, error: prevErr } = await adminClient.rpc('verify_school_activation_token', {
      p_token_hash: tokenHash
    });
    if (prevErr || !preview?.valid || !preview?.candidateId) {
      return jsonResponse(400, { error: preview?.reason || 'Invalid or expired activation token.' });
    }

    // Ensure Auth identity exists for this candidate
    const { data: candRow } = await adminClient
      .from('candidates')
      .select('id, user_id, username, full_name, institution_id')
      .eq('id', preview.candidateId)
      .maybeSingle();

    if (!candRow) {
      return jsonResponse(404, { error: 'Candidate record not found.' });
    }

    const safeSlug = String(candRow.id).toLowerCase().replace(/[^a-z0-9-]/g, '');
    let authEmail = `school.${safeSlug}@student.prepcbt.internal`;
    let authUserId = candRow.user_id as string | null;

    if (authUserId) {
      const { data: existingUser } = await adminClient.auth.admin.getUserById(authUserId);
      if (existingUser?.user?.email) authEmail = existingUser.user.email;
      const { error: updErr } = await adminClient.auth.admin.updateUserById(authUserId, {
        password: newPassword,
        email_confirm: true,
        ban_duration: 'none'
      });
      if (updErr) {
        return jsonResponse(500, { error: 'Failed to set account password.' });
      }
    } else {
      const { data: created, error: crErr } = await adminClient.auth.admin.createUser({
        email: authEmail,
        password: newPassword,
        email_confirm: true,
        user_metadata: {
          role: 'candidate',
          candidate_type: 'institutional',
          institution_id: candRow.institution_id,
          username: candRow.username,
          full_name: candRow.full_name
        }
      });
      if (crErr || !created?.user?.id) {
        return jsonResponse(500, { error: 'Failed to create Auth account.' });
      }
      authUserId = created.user.id;
    }

    // Atomically consume single-use activation invitation
    const { data: consumed, error: consErr } = await adminClient.rpc('consume_school_activation_invitation', {
      p_token_hash: tokenHash,
      p_user_id: authUserId
    });

    if (consErr || !consumed?.success) {
      return jsonResponse(400, { error: consumed?.error || 'Could not complete activation.' });
    }

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: authData, error: signInErr } = await authClient.auth.signInWithPassword({
      email: authEmail,
      password: newPassword
    });

    if (signInErr || !authData?.session || !authData?.user) {
      return jsonResponse(500, { error: 'Account activated, but automatic sign-in failed. Please sign in manually.' });
    }

    return jsonResponse(200, {
      success: true,
      session: {
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
        expires_in: authData.session.expires_in,
        token_type: authData.session.token_type
      },
      user: {
        id: authData.user.id,
        email: authData.user.email
      },
      institution: {
        institutionId: consumed.institutionId,
        institutionName: consumed.institutionName,
        institutionCode: consumed.institutionCode
      }
    });
  }

  return jsonResponse(400, { error: 'Unsupported action.' });
});
