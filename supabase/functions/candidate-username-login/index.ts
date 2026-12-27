// Supabase Edge Function: candidate-username-login
// - Uses durable PostgreSQL rate-limiting RPCs (shared across all isolates).
// - Uses exact normalized username lookup RPC (no LIKE/ILIKE wildcards).
// - Resolves email strictly server-side via service_role, then authenticates
//   with a standard anon-key Supabase Auth client.
// - Returns uniform HTTP 401 ("Invalid username or password.") for unknown
//   usernames, wrong passwords, and unconfirmed accounts (zero enumeration).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const WINDOW_SECONDS = 15 * 60;
const MAX_IP_USER_ATTEMPTS = 10;
const MAX_USER_ATTEMPTS = 15;
const MAX_IP_ATTEMPTS = 30;

// Extract client IP only from proxy-appended headers (never trust client-prepended XFF[0])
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
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

const uniformAuthFailure = () => jsonResponse(401, { error: 'Invalid username or password.' });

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
    return jsonResponse(500, { error: 'Authentication service is not configured.' });
  }

  let body: { username?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, { error: 'Invalid request payload.' });
  }

  const cleanUsername = String(body?.username || '').trim().toLowerCase();
  const password = String(body?.password || '');

  if (!cleanUsername || !password || cleanUsername.length > 64 || !/^[a-z0-9._-]+$/i.test(cleanUsername)) {
    return uniformAuthFailure();
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  // 1. Durable shared rate limiting (per-IP and per-IP+username, hashed keys)
  // 1. Durable shared rate limiting (per-IP, per-username, and per-IP+username; hashed keys)
  const clientIp = getTrustedClientIp(req);
  const ipKey = `ip:${await sha256Hex(clientIp)}`;
  const acctKey = `acct:${await sha256Hex(cleanUsername)}`;
  const ipUserKey = `ip_user:${await sha256Hex(`${clientIp}:${cleanUsername}`)}`;

  const [
    { data: ipLimit, error: ipLimitErr },
    { data: acctLimit, error: acctLimitErr },
    { data: userLimit, error: userLimitErr }
  ] = await Promise.all([
    adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: ipKey,
      p_max_attempts: MAX_IP_ATTEMPTS,
      p_window_seconds: WINDOW_SECONDS
    }),
    adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: acctKey,
      p_max_attempts: MAX_USER_ATTEMPTS,
      p_window_seconds: WINDOW_SECONDS
    }),
    adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: ipUserKey,
      p_max_attempts: MAX_IP_USER_ATTEMPTS,
      p_window_seconds: WINDOW_SECONDS
    })
  ]);

  if (ipLimitErr || acctLimitErr || userLimitErr) {
    console.error('[candidate-username-login] rate_limit_rpc_error');
    return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' });
  }

  if (ipLimit?.allowed === false || acctLimit?.allowed === false || userLimit?.allowed === false) {
    console.warn('[candidate-username-login] rate_limited', {
      ipBlocked: ipLimit?.allowed === false,
      acctBlocked: acctLimit?.allowed === false,
      ipUserBlocked: userLimit?.allowed === false
    });
    return jsonResponse(429, { error: 'Too many login attempts. Please wait 15 minutes and try again.' });
  }

  // 2. Exact normalized username lookup (zero LIKE/ILIKE wildcards)
  const { data: resolved, error: resolveErr } = await adminClient.rpc('resolve_auth_candidate_by_username', {
    p_username: cleanUsername
  });

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  let resolvedEmail = '';
  if (!resolveErr && resolved?.userId) {
    const { data: userLookup, error: userErr } = await adminClient.auth.admin.getUserById(resolved.userId);
    if (!userErr && userLookup?.user?.email) {
      resolvedEmail = userLookup.user.email.trim().toLowerCase();
    }
  }

  // Equalize timing & response path even when username is unknown
  if (!resolvedEmail) {
    await authClient.auth.signInWithPassword({
      email: 'nonexistent-timing-pad@invalid.local',
      password
    }).catch(() => {});
    console.info('[candidate-username-login] auth_rejected', { reason: 'uniform_invalid_or_unconfirmed' });
    return uniformAuthFailure();
  }

  // 3. Authenticate password via standard anon-key Supabase Auth client
  const { data: authData, error: authErr } = await authClient.auth.signInWithPassword({
    email: resolvedEmail,
    password
  });

  if (authErr || !authData?.session || !authData?.user) {
    // Uniform 401 regardless of wrong password or unconfirmed email (zero enumeration)
    console.info('[candidate-username-login] auth_rejected', { reason: 'uniform_invalid_or_unconfirmed' });
    return uniformAuthFailure();
  }

  // Clear per-IP+username and per-account failure counters on successful sign-in
  await Promise.all([
    adminClient.rpc('clear_username_login_rate_limit', { p_rate_key: ipUserKey }),
    adminClient.rpc('clear_username_login_rate_limit', { p_rate_key: acctKey })
  ]).catch(() => {});

  return jsonResponse(200, {
    session: {
      access_token: authData.session.access_token,
      refresh_token: authData.session.refresh_token,
      expires_in: authData.session.expires_in,
      token_type: authData.session.token_type
    },
    user: {
      id: authData.user.id,
      email: authData.user.email,
      email_confirmed_at: authData.user.email_confirmed_at
    }
  });
});
