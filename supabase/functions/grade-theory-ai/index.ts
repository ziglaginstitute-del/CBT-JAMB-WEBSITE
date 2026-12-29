import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const geminiApiKey = Deno.env.get('GEMINI_API_KEY') || '';

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Server environment is not configured.' }, 500);
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey || serviceRoleKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return jsonResponse({ error: 'Invalid or expired session.' }, 401);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const body = await req.json().catch(() => ({}));
    const {
      questionText = '',
      modelAnswer = '',
      maxMarks = 10,
      studentWorkings = '',
      finalAnswer = '',
      attachmentPath = null,
      institutionId = null
    } = body || {};

    // Verify caller is platform admin or active institution admin
    const uid = userData.user.id;
    const { data: platAdmin } = await adminClient
      .from('platform_admins')
      .select('user_id')
      .eq('user_id', uid)
      .maybeSingle();

    let isAllowed = Boolean(platAdmin);
    if (!isAllowed) {
      let memQuery = adminClient
        .from('institution_memberships')
        .select('id')
        .eq('user_id', uid)
        .eq('status', 'active')
        .in('role', ['owner', 'admin', 'exam_officer']);
      if (institutionId) {
        memQuery = memQuery.eq('institution_id', institutionId);
      }
      const { data: memRows } = await memQuery.limit(1);
      isAllowed = Array.isArray(memRows) && memRows.length > 0;
    }

    if (!isAllowed) {
      return jsonResponse({ error: 'Unauthorised: administrator role required.' }, 403);
    }

    if (!geminiApiKey) {
      return jsonResponse({
        aiConfigured: false,
        error: 'AI Suggest Marks is not configured yet (missing GEMINI_API_KEY secret). You can enter marks manually right away.'
      }, 503);
    }

    const safeMax = Math.max(1, Number(maxMarks) || 10);
    const parts = [
      {
        text: `You are a strict, fair WASSCE/JAMB examiner grading a student's theory/calculative answer.
Award Method (M), Substitution/Steps, and Final Accuracy & Units (A) marks (including follow-through marks if an early arithmetic slip occurs).
Return ONLY valid JSON with keys: {"suggestedMarks": number, "breakdown": string, "feedback": string}.
suggestedMarks must be between 0 and ${safeMax}.

QUESTION (Max ${safeMax} marks):
${questionText}

MODEL ANSWER & MARKING SCHEME:
${modelAnswer || 'Grade based on standard scientific/mathematical correctness.'}

STUDENT TYPED WORKINGS:
${studentWorkings || '(none typed)'}

STUDENT FINAL ANSWER & UNIT:
${finalAnswer || '(none entered)'}`
      }
    ];

    if (attachmentPath && typeof attachmentPath === 'string') {
      const { data: fileBlob, error: dlErr } = await adminClient.storage
        .from('theory-workings')
        .download(attachmentPath);
      if (!dlErr && fileBlob) {
        const buf = new Uint8Array(await fileBlob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < buf.length; i += 1) {
          binary += String.fromCharCode(buf[i]);
        }
        const base64 = btoa(binary);
        parts.push({
          inline_data: {
            mime_type: fileBlob.type || 'image/jpeg',
            data: base64
          }
        });
      }
    }

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
        })
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      console.error('Gemini API error:', geminiRes.status, errText);
      return jsonResponse({ error: 'AI grading service returned an error. Please enter marks manually.' }, 502);
    }

    const geminiJson = await geminiRes.json();
    const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);
    const suggested = Math.max(0, Math.min(safeMax, Number(parsed.suggestedMarks) || 0));

    return jsonResponse({
      success: true,
      aiConfigured: true,
      suggestedMarks: suggested,
      maxMarks: safeMax,
      breakdown: String(parsed.breakdown || ''),
      feedback: String(parsed.feedback || '')
    });
  } catch (err) {
    console.error('grade-theory-ai unexpected error:', err);
    return jsonResponse({ error: 'Could not generate AI grading suggestion. Please grade manually.' }, 500);
  }
});
