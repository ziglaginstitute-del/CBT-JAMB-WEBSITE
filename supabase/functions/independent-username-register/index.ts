// Supabase Edge Function: independent-username-register
// Enables independent candidates to register with Full Name + Username + Password
// without requiring an email address, while still creating a genuine Supabase Auth
// identity (internal non-routable .internal identifier) and zero plaintext passwords.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const WINDOW_SECONDS = 15 * 60;
const MAX_IP_REGISTRATIONS = 10;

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

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

    if (!supabaseUrl || !serviceRoleKey || !anonKey) {
      return jsonResponse(500, { error: 'Registration service not configured.' });
    }

    let body: {
      fullName?: string;
      username?: string;
      password?: string;
      examType?: string;
      registeredSubjects?: string[];
    };
    try {
      body = await req.json();
    } catch {
      return jsonResponse(400, { error: 'Invalid request payload.' });
    }

    const fullName = String(body?.fullName || '').trim();
    const cleanUsername = String(body?.username || '').trim().toLowerCase();
    const password = typeof body?.password === 'string' ? body.password : '';
    const examType = String(body?.examType || 'JAMB UTME').trim() || 'JAMB UTME';
    const registeredSubjects = Array.isArray(body?.registeredSubjects) && body.registeredSubjects.length > 0
      ? body.registeredSubjects
      : ['english', 'mathematics', 'physics', 'chemistry'];

    if (!fullName || fullName.length < 2) {
      return jsonResponse(400, { error: 'Please enter your full name.' });
    }
    if (!cleanUsername || !/^[a-z0-9._-]{3,30}$/.test(cleanUsername)) {
      return jsonResponse(400, {
        error: 'Username must be 3-30 characters using only letters, numbers, dots, underscores, or hyphens.'
      });
    }
    if (!isStrongPassword(password)) {
      return jsonResponse(400, {
        error: 'Passcode must be at least 8 characters and include letters, numbers, and special characters.'
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const ipHash = await sha256Hex(getTrustedClientIp(req));
    const { data: limitRes, error: limitErr } = await adminClient.rpc('check_and_increment_username_login_rate_limit', {
      p_rate_key: `ind_reg_ip:${ipHash}`,
      p_max_attempts: MAX_IP_REGISTRATIONS,
      p_window_seconds: WINDOW_SECONDS
    });

    if (limitErr) {
      return jsonResponse(503, { error: 'Registration service temporarily unavailable.' });
    }
    if (limitRes?.allowed === false) {
      return jsonResponse(429, { error: 'Too many registration attempts. Please wait 15 minutes and try again.' });
    }

    // Exact normalized username uniqueness check, with safe recovery for partial registrations
    const { data: existingCand, error: existingCandErr } = await adminClient
      .from('candidates')
      .select('id, user_id, candidate_type')
      .eq('username', cleanUsername)
      .limit(1)
      .maybeSingle();

    if (existingCandErr) {
      console.error('Candidate uniqueness check failed:', existingCandErr.message);
      return jsonResponse(500, { error: 'Unable to verify username availability.' });
    }

    let candidateId = '';
    let authUserId = '';
    let internalAuthId = '';
    let recoveredSession: {
      access_token: string;
      refresh_token: string;
      expires_in: number;
      token_type: string;
    } | null = null;
    let recoveredUser: { id: string; email?: string } | null = null;

    if (existingCand?.id) {
      // Allow recovery ONLY if this is an incomplete optional-email independent registration
      // whose profile row is missing AND the caller proves ownership with the exact password.
      if (existingCand.candidate_type === 'independent' && existingCand.user_id) {
        const { data: existingProfile } = await adminClient
          .from('candidate_independent_profiles')
          .select('candidate_id')
          .eq('candidate_id', existingCand.id)
          .limit(1)
          .maybeSingle();

        if (!existingProfile?.candidate_id) {
          const { data: existingAuthData } = await adminClient.auth.admin.getUserById(existingCand.user_id);
          const existingEmail = String(existingAuthData?.user?.email || '').toLowerCase();
          if (existingEmail.startsWith('ind.') && existingEmail.endsWith('@independent.prepcbt.internal')) {
            const { data: recoveryAuth, error: recoverySignInErr } = await authClient.auth.signInWithPassword({
              email: existingEmail,
              password
            });
            if (!recoverySignInErr && recoveryAuth?.session && recoveryAuth?.user) {
              candidateId = existingCand.id;
              authUserId = existingCand.user_id;
              internalAuthId = existingEmail;
              recoveredSession = {
                access_token: recoveryAuth.session.access_token,
                refresh_token: recoveryAuth.session.refresh_token,
                expires_in: recoveryAuth.session.expires_in,
                token_type: recoveryAuth.session.token_type
              };
              recoveredUser = {
                id: recoveryAuth.user.id,
                email: recoveryAuth.user.email
              };
            }
          }
        }
      }

      if (!candidateId) {
        return jsonResponse(409, { error: 'This username is already taken. Please choose another username.' });
      }
    } else {
      candidateId = `cand-${crypto.randomUUID().replace(/-/g, '')}`;
      const safeSlug = candidateId.toLowerCase().replace(/[^a-z0-9-]/g, '');
      internalAuthId = `ind.${safeSlug}@independent.prepcbt.internal`;

      const { data: createdAuth, error: authErr } = await adminClient.auth.admin.createUser({
        email: internalAuthId,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: fullName,
          username: cleanUsername,
          role: 'candidate',
          candidate_type: 'independent'
        }
      });

      if (authErr || !createdAuth?.user?.id) {
        console.error('Independent auth user creation failed:', authErr?.message || 'missing user id');
        return jsonResponse(500, { error: 'Could not create your authentication account.' });
      }

      authUserId = createdAuth.user.id;

      const { error: candInsertErr } = await adminClient.from('candidates').insert({
        id: candidateId,
        user_id: authUserId,
        full_name: fullName,
        username: cleanUsername,
        password: '[AUTH_MANAGED]',
        exam_type: examType,
        category: 'Online Self-Service',
        candidate_type: 'independent',
        institution_id: null,
        registered_subjects: registeredSubjects,
        center: 'PrepCBT Online Portal (Independent)',
        status: 'Pending'
      });

      if (candInsertErr) {
        console.error('Candidate record insert failed:', candInsertErr.message);
        const isDuplicate = candInsertErr.code === '23505';
        return jsonResponse(isDuplicate ? 409 : 500, {
          error: isDuplicate
            ? 'This username is already taken. Please choose another username.'
            : 'Could not save your candidate profile.'
        });
      }
    }

    const { error: profileError } = await adminClient
      .from('candidate_independent_profiles')
      .upsert(
        {
          candidate_id: candidateId,
          preferred_exams: [examType],
          email_verified: false
        },
        { onConflict: 'candidate_id' }
      );

    if (profileError) {
      console.error('Independent profile provisioning failed:', profileError.message || profileError);
      return jsonResponse(500, {
        error: 'Your account was created, but profile setup failed. Please submit again with the same details to complete registration.'
      });
    }

    if (recoveredSession && recoveredUser) {
      return jsonResponse(200, {
        success: true,
        candidateId,
        session: recoveredSession,
        user: recoveredUser
      });
    }

    const { data: authData, error: signInErr } = await authClient.auth.signInWithPassword({
      email: internalAuthId,
      password
    });

    if (signInErr || !authData?.session || !authData?.user) {
      return jsonResponse(500, { error: 'Account created, but automatic sign-in failed. Please sign in manually.' });
    }

    return jsonResponse(200, {
      success: true,
      candidateId,
      session: {
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
        expires_in: authData.session.expires_in,
        token_type: authData.session.token_type
      },
      user: {
        id: authData.user.id,
        email: authData.user.email
      }
    });
  } catch (err) {
    console.error('independent-username-register unexpected error:', err instanceof Error ? err.message : 'Unknown error');
    return jsonResponse(500, { error: 'Registration failed due to an unexpected error. Please try again.' });
  }
});
