// Supabase Edge Function: school-student-login
// Authenticates an institutional student using the username/identifier
// and password issued by their School Admin (or set via activation),
// strictly via Supabase Auth (zero plaintext passwords in public.candidates).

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

const uniformFailure = () => jsonResponse(401, { error: 'Invalid school username or password.' });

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
  const password = typeof body?.password === 'string' ? body.password : '';

  if (!cleanUsername || !password || cleanUsername.length > 64 || !/^[a-z0-9._/-]+$/i.test(cleanUsername)) {
    return uniformFailure();
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  // Durable shared rate limiting
  const clientIp = getTrustedClientIp(req);
  const ipKey = `sch_ip:${await sha256Hex(clientIp)}`;
  const acctKey = `sch_acct:${await sha256Hex(cleanUsername)}`;
  const ipUserKey = `sch_ip_user:${await sha256Hex(`${clientIp}:${cleanUsername}`)}`;

  const [
    { data: ipLimit, error: ipErr },
    { data: acctLimit, error: acctErr },
    { data: userLimit, error: userErr }
  ] = await Promise.all([
    adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: ipKey, p_max_attempts: MAX_IP_ATTEMPTS, p_window_seconds: WINDOW_SECONDS
    }),
    adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: acctKey, p_max_attempts: MAX_USER_ATTEMPTS, p_window_seconds: WINDOW_SECONDS
    }),
    adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: ipUserKey, p_max_attempts: MAX_IP_USER_ATTEMPTS, p_window_seconds: WINDOW_SECONDS
    })
  ]);

  if (ipErr || acctErr || userErr) {
    return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' });
  }
  if (ipLimit?.allowed === false || acctLimit?.allowed === false || userLimit?.allowed === false) {
    return jsonResponse(429, { error: 'Too many login attempts. Please wait 15 minutes and try again.' });
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  // Exact lookup of institutional candidate (non-revoked, active institution)
  const { data: cand, error: candErr } = await adminClient.rpc('resolve_school_candidate_for_login', {
    p_username: cleanUsername
  });

  let authEmail = '';
  if (!candErr && cand?.candidateId && cand?.institutionId && cand?.userId && cand?.credentialStatus !== 'revoked') {
    const { data: existingUser } = await adminClient.auth.admin.getUserById(cand.userId);
    if (existingUser?.user?.email) {
      authEmail = existingUser.user.email;
    }
  }

  // Timing equalization when username is unknown or unprovisioned
  if (!authEmail) {
    await authClient.auth.signInWithPassword({
      email: 'nonexistent-school-timing-pad@invalid.local',
      password
    }).catch(() => {});
    return uniformFailure();
  }

  // Authenticate strictly through Supabase Auth
  const { data: authData, error: authErr } = await authClient.auth.signInWithPassword({
    email: authEmail,
    password
  });

  if (authErr || !authData?.session || !authData?.user) {
    return uniformFailure();
  }

  // Verify authenticated Auth user matches the resolved candidate & credentials remain valid
  if (
    cand.userId !== authData.user.id ||
    (cand.credentialStatus !== 'temporary' && cand.credentialStatus !== 'active')
  ) {
    return uniformFailure();
  }

  // Only after valid authentication, check institution approval/suspension status (prevents enumeration)
  if (cand.institutionStatus === 'pending') {
    return jsonResponse(403, {
      code: 'INSTITUTION_PENDING_APPROVAL',
      error: 'Your school is awaiting platform administrator approval. Please contact your school administrator.'
    });
  }
  if (cand.institutionStatus !== 'active') {
    return jsonResponse(403, {
      code: 'INSTITUTION_SUSPENDED',
      error: 'Access to this school is currently suspended. Please contact your school administrator.'
    });
  }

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
      email: authData.user.email
    },
    institution: {
      institutionId: cand.institutionId,
      institutionName: cand.institutionName,
      institutionCode: cand.institutionCode
    },
    mustChangePassword: Boolean(cand.mustChangePassword),
    credentialStatus: cand.credentialStatus || 'active',
    classGroup: cand.classGroup || null
  });
});
