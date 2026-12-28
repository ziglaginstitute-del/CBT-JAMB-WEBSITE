import React, { useState, useEffect, useRef } from 'react';
import { 
  ShieldCheck, Play, CheckCircle2, Clock, BookOpen, 
  User, Mail, Key, ArrowRight, Printer, Pause, 
  Sparkles, X, Award, AlertCircle, GraduationCap, ChevronRight
} from 'lucide-react';
import { supabase } from '../supabaseClient';
import { registerIndependentCandidateViaRpc, fetchCandidateByAuthUserId } from '../services/supabaseService';
import { 
  getCandidates,
  addCandidate, 
  generateUsernameFromEmail,
  syncFromSupabase,
  getAllSubjects,
  getQuestionBank,
  getAvailableTopicsForSubject
} from '../utils/storage';

const SUBJECT_PRESETS = [
  { name: 'Physical Sciences / Engineering', subjects: ['english', 'mathematics', 'physics', 'chemistry'] },
  { name: 'Biological / Medical Sciences', subjects: ['english', 'biology', 'chemistry', 'physics'] },
  { name: 'Social / Management Sciences', subjects: ['english', 'mathematics', 'economics', 'government'] },
  { name: 'Arts & Humanities', subjects: ['english', 'literature', 'government', 'economics'] },
  { name: 'Commercial & Business', subjects: ['english', 'mathematics', 'economics', 'commerce'] }
];

export default function GoogleExamAuthModal({ 
  isOpen, 
  onClose, 
  onStartExam, 
  onViewResults,
  onViewSlip,
  onStudentLogin
}) {
  const [googleEmail, setGoogleEmail] = useState('');
  const [studentName, setStudentName] = useState('');
  const [examType, setExamType] = useState('JAMB UTME');
  const [selectedSubjects, setSelectedSubjects] = useState(['english', 'mathematics', 'physics', 'chemistry']);
  const [durationMinutes, setDurationMinutes] = useState(120);
  
  // Stages: 'input' -> 'briefing'
  const [step, setStep] = useState('input');
  const [activeCandidate, setActiveCandidate] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [isOAuthLoading, setIsOAuthLoading] = useState(false);

  // Auto-launch countdown timer state
  const [countdown, setCountdown] = useState(6);
  const [isCountdownPaused, setIsCountdownPaused] = useState(false);
  const [autoLaunchEnabled, setAutoLaunchEnabled] = useState(true);
  const processingUserRef = useRef(false);

  const isGoogleAuthSession = (session) => {
    const user = session?.user;
    if (!user) return false;
    const emailLower = String(user.email || '').trim().toLowerCase();
    if (!emailLower || emailLower.endsWith('@student.prepcbt.internal')) return false;
    const appProvider = user.app_metadata?.provider;
    const providers = Array.isArray(user.app_metadata?.providers) ? user.app_metadata.providers : [];
    const identityProviders = Array.isArray(user.identities)
      ? user.identities.map((id) => id?.provider).filter(Boolean)
      : [];
    return appProvider === 'google' || providers.includes('google') || identityProviders.includes('google');
  };

  // Check on mount and listen strictly to verified Supabase Google OAuth sessions
  useEffect(() => {
    if (!isOpen) return;

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user?.email) {
        if (!isGoogleAuthSession(session)) {
          setErrorMessage('An active non-Google session was detected. Click "Continue with Google" to sign in with your Google account.');
          return;
        }
        const email = session.user.email;
        const name = session.user.user_metadata?.full_name || 
                     session.user.user_metadata?.name || 
                     email.split('@')[0];
        setGoogleEmail(email);
        setStudentName(name);
        handleProcessGoogleUser(email, name, session.user.id, session.user);
      }
    }).catch(err => {
      console.warn('Supabase auth session check notice:', err);
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (
        (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') &&
        session?.user?.email &&
        isGoogleAuthSession(session)
      ) {
        const email = session.user.email;
        const name = session.user.user_metadata?.full_name || 
                     session.user.user_metadata?.name || 
                     email.split('@')[0];
        setGoogleEmail(email);
        setStudentName(name);
        handleProcessGoogleUser(email, name, session.user.id, session.user);
      }
    });

    return () => {
      authListener?.subscription?.unsubscribe();
    };
  }, [isOpen]);

  // Countdown timer for automatic sign-in & exam launch
  useEffect(() => {
    let timer = null;
    if (step === 'briefing' && autoLaunchEnabled && !isCountdownPaused && countdown > 0) {
      timer = setTimeout(() => {
        setCountdown(prev => prev - 1);
      }, 1000);
    } else if (step === 'briefing' && autoLaunchEnabled && !isCountdownPaused && countdown === 0) {
      handleConfirmLaunch();
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [step, autoLaunchEnabled, isCountdownPaused, countdown]);

  if (!isOpen) return null;

  // Safe Supabase Google OAuth Trigger - clears any non-Google session before full browser redirect
  const handleGoogleOAuthLogin = async () => {
    setIsOAuthLoading(true);
    setErrorMessage('');
    try {
      const { data: existingSessionData } = await supabase.auth.getSession();
      if (existingSessionData?.session && !isGoogleAuthSession(existingSessionData.session)) {
        await supabase.auth.signOut().catch(() => {});
      }
      // 1. Get the OAuth target URL with skipBrowserRedirect: true so the user is never stranded on a raw JSON error page
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          skipBrowserRedirect: true
        }
      });

      if (error) {
        setErrorMessage('Google OAuth redirect notice: ' + error.message);
        setIsOAuthLoading(false);
        return;
      }

      if (data?.url) {
        // Provider is active and configured -> proceed directly to Google OAuth consent screen
        window.location.href = data.url;
      }
    } catch (err) {
      setErrorMessage('Could not connect to Google OAuth: ' + (err.message || 'Please use direct email entry below.'));
    } finally {
      setIsOAuthLoading(false);
    }
  };

  const handleProcessGoogleUser = async (email, name, verifiedUserId = null, sessionUser = null) => {
    if (processingUserRef.current) return;
    processingUserRef.current = true;
    setErrorMessage('');
    try {
      const cleanEmail = (email || '').trim().toLowerCase();
      if (!cleanEmail || !verifiedUserId) {
        setErrorMessage('Google sign-in requires a verified Supabase Auth session.');
        return;
      }

      let verifiedUser = sessionUser;
      if (!verifiedUser) {
        const { data: userData } = await supabase.auth.getUser();
        verifiedUser = userData?.user || null;
      }
      if (!isGoogleAuthSession({ user: verifiedUser })) {
        setErrorMessage('Only verified Google OAuth sessions can be used here. Please click "Continue with Google".');
        return;
      }

      // Reuse ONLY an existing candidate already bound to this verified Auth userId (no auto-link by email)
      let existingCand = await fetchCandidateByAuthUserId(verifiedUserId);
      if (!existingCand) {
        existingCand = getCandidates().find((c) => c.userId === verifiedUserId) || null;
      }
      if (!existingCand) {
        await syncFromSupabase().catch(() => {});
        existingCand = getCandidates().find((c) => c.userId === verifiedUserId) || null;
      }

      if (existingCand) {
        if (existingCand.candidateType === 'institutional' || existingCand.candidate_type === 'institutional') {
          setErrorMessage('This account is registered as a School Candidate. Please use the School Candidate login tab instead of Independent Google sign-in.');
          return;
        }
        if (onStudentLogin) {
          onStudentLogin(existingCand);
          onClose();
          return;
        }
        setActiveCandidate(existingCand);
        setStep('completed-notice');
        return;
      }

      // Create new self-registered Google candidate via Stage 1B RPC, retrying with unique suffix on username collision
      const baseUsername = generateUsernameFromEmail(cleanEmail).slice(0, 24);
      let finalUsername = baseUsername;
      let rpcRes = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        finalUsername = attempt === 0
          ? baseUsername
          : `${baseUsername.slice(0, 22)}_${Math.random().toString(36).slice(2, 6)}`;
        rpcRes = await registerIndependentCandidateViaRpc({
          fullName: name,
          username: finalUsername,
          examType: examType === 'Topic Practice' ? 'Custom Topic Drill' : examType,
          registeredSubjects: selectedSubjects
        });
        if (rpcRes.success && rpcRes.data?.id) break;
        const msg = String(rpcRes.error?.message || '').toLowerCase();
        if (!msg.includes('username is already taken') && rpcRes.error?.code !== '23505') {
          break;
        }
      }

      if (!rpcRes?.success || !rpcRes.data?.id) {
        const isMissingRpc = rpcRes?.error?.code === '42883' || rpcRes?.error?.code === 'PGRST202';
        setErrorMessage(
          isMissingRpc
            ? 'Google registration is temporarily unavailable (security RPC not deployed). Please contact support.'
            : (rpcRes?.error?.message || 'Could not complete Google candidate registration.')
        );
        return;
      }
      const serverCandId = rpcRes.data.id;

      const newCand = addCandidate({
        id: serverCandId,
        userId: verifiedUserId,
        candidateType: 'independent',
        fullName: name,
        username: rpcRes.data.username || finalUsername,
        password: '[AUTH_MANAGED]',
        email: cleanEmail,
        examType: examType === 'Topic Practice' ? 'Custom Topic Drill' : examType,
        category: examType === 'Topic Practice' ? 'Targeted Topic Practice' : 'Online Self-Service',
        registeredSubjects: selectedSubjects,
        durationMinutes: Number(durationMinutes),
        center: 'PrepCBT Online Portal (Google Verified)',
        status: 'Pending',
        isSelfRegistered: true,
        resultsReleased: true
      }, { skipCloudSync: true });

      if (onStudentLogin) {
        onStudentLogin(newCand);
        onClose();
        return;
      }

      setActiveCandidate(newCand);
      setStep('briefing');
      setCountdown(6);
    } finally {
      processingUserRef.current = false;
    }
  };

  const handleConfirmLaunch = () => {
    if (!activeCandidate) return;
    onStartExam(activeCandidate);
    onClose();
  };

  const allSubjects = getAllSubjects();

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-slate-900 border border-slate-700/90 rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        
        {/* Modal Header */}
        <div className="bg-slate-950 px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center p-2 shadow-inner">
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-bold text-white tracking-tight">Google Candidate Fast-Track Portal</h3>
              <p className="text-xs text-slate-400">Instant Student Examination Registration & Auto-Login</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* STEP 1: Google Account Input / One-Click */}
        {step === 'input' && (
          <div className="p-6 sm:p-8 space-y-6">
            
            {/* Value Proposition Banner */}
            <div className="p-4 rounded-2xl bg-sky-500/10 border border-sky-500/25 flex items-start gap-3 text-xs text-sky-200 leading-relaxed">
              <Sparkles size={18} className="text-sky-400 shrink-0 mt-0.5" />
              <div>
                <strong className="text-white font-bold block mb-0.5">Skip manual form filling & passcodes</strong>
                Sign in with your Google email address to automatically configure your exam track, receive your official candidate registration number, and jump directly into the CBT examination hall with immediate results!
              </div>
            </div>

            {/* Error Message */}
            {errorMessage && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2.5">
                <AlertCircle size={16} className="shrink-0 mt-0.5 text-rose-400" />
                <div className="space-y-1">
                  <span>{errorMessage}</span>
                </div>
              </div>
            )}

            {/* One-Click Google OAuth Button */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleGoogleOAuthLogin}
                disabled={isOAuthLoading}
                className="w-full py-3.5 px-4 rounded-xl border border-slate-600 bg-white hover:bg-slate-100 text-slate-900 font-bold text-sm flex items-center justify-center gap-3 transition shadow-md hover:scale-[1.01] active:scale-[0.99] disabled:opacity-60"
              >
                <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>{isOAuthLoading ? 'Verifying Google Connection...' : '1-Click Sign in with Google Account'}</span>
              </button>

              <div className="text-center text-[11px] text-slate-400">
                Verified Google OAuth authentication via Supabase Auth. If Google sign-in is unavailable, please close this modal and use standard Email + Password registration.
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: PRE-EXAM INFORMATION BRIEFING & AUTO-SIGN-IN */}
        {step === 'briefing' && activeCandidate && (
          <div className="p-6 sm:p-8 space-y-5 animate-in fade-in duration-200">
            
            {/* Top Auto-Launch Countdown Banner */}
            {autoLaunchEnabled && (
              <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/15 via-teal-500/15 to-emerald-500/15 border border-emerald-500/30 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5 text-emerald-300 font-semibold">
                  <Clock size={16} className="text-emerald-400 animate-spin" />
                  <span>
                    Auto-launching exam in <strong className="text-white text-sm font-mono">{countdown}s</strong>...
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsCountdownPaused(!isCountdownPaused)}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold transition flex items-center gap-1 border border-slate-700"
                  >
                    {isCountdownPaused ? <Play size={11} className="fill-white" /> : <Pause size={11} />}
                    <span>{isCountdownPaused ? 'Resume Countdown' : 'Pause'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmLaunch}
                    className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition shadow-sm"
                  >
                    Start Now
                  </button>
                </div>
              </div>
            )}

            {/* Official Candidate CBT Photocard Information */}
            <div className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-400 font-black text-lg">
                    {activeCandidate.fullName?.charAt(0)?.toUpperCase() || 'C'}
                  </div>
                  <div>
                    <h4 className="font-bold text-white text-sm">{activeCandidate.fullName}</h4>
                    <p className="text-xs text-sky-400 font-mono">{activeCandidate.email}</p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                  Google Verified
                </span>
              </div>

              {/* Grid of Exam Credentials & Parameters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold block">Reg Number</span>
                  <strong className="text-white font-mono text-xs font-bold">{activeCandidate.username}</strong>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold block">Passcode</span>
                  <strong className="text-amber-400 font-mono text-xs font-bold">{activeCandidate.password}</strong>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold block">Category</span>
                  <strong className="text-sky-300 text-xs font-bold">{activeCandidate.examType || 'JAMB UTME'}</strong>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold block">Duration</span>
                  <strong className="text-white text-xs font-bold">{activeCandidate.durationMinutes || 120} Minutes</strong>
                </div>
              </div>

              {/* Registered Subjects */}
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
                <span className="text-[10px] text-slate-400 uppercase font-semibold block">
                  Registered Examination Subjects (4)
                </span>
                <div className="flex flex-wrap gap-2">
                  {(activeCandidate.registeredSubjects || []).map((subId, idx) => (
                    <span 
                      key={subId} 
                      className="px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-400"></span>
                      <span>{allSubjects.find(s => s.id === subId)?.name || subId}</span>
                      <span className="text-[10px] text-slate-400">({subId === 'english' ? '60 Qs' : '40 Qs'})</span>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Essential Examination Rules & Hotkeys */}
            <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 text-xs text-slate-300 space-y-2.5">
              <div className="font-bold text-white flex items-center gap-2">
                <ShieldCheck size={16} className="text-sky-400" />
                <span>Information Needed to Take the Examination</span>
              </div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-400">
                <li className="flex items-start gap-1.5">
                  <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>Use keys <kbd className="px-1 bg-slate-800 text-slate-200 rounded font-mono text-[10px]">A, B, C, D</kbd> to select answer choices.</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>Use keys <kbd className="px-1 bg-slate-800 text-slate-200 rounded font-mono text-[10px]">N</kbd> (Next), <kbd className="px-1 bg-slate-800 text-slate-200 rounded font-mono text-[10px]">P</kbd> (Previous), <kbd className="px-1 bg-slate-800 text-slate-200 rounded font-mono text-[10px]">S</kbd> (Submit).</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>An on-screen scientific calculator is available at the top right header.</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span className="text-emerald-300 font-semibold">Immediate Results: Your score & full corrections with explanations display right here immediately after submitting!</span>
                </li>
              </ul>
            </div>

            {/* Actions */}
            <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => {
                    onViewSlip(activeCandidate);
                    onClose();
                  }}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 border border-slate-700 transition"
                >
                  <Printer size={15} />
                  <span>Exam Docket</span>
                </button>

                {onStudentLogin && (
                  <button
                    type="button"
                    onClick={() => {
                      onStudentLogin(activeCandidate);
                      onClose();
                    }}
                    className="px-4 py-2.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 text-xs font-semibold flex items-center justify-center gap-1.5 transition"
                  >
                    <GraduationCap size={15} />
                    <span>Open My Student Dashboard</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleConfirmLaunch}
                className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 transition hover:scale-[1.02]"
              >
                <Play size={15} className="fill-white" />
                <span>Start CBT Examination Now</span>
              </button>
            </div>

          </div>
        )}

        {/* COMPLETED EXAM NOTICE: Direct Dashboard & Results Access */}
        {step === 'completed-notice' && activeCandidate && (
          <div className="p-6 sm:p-8 space-y-5 text-center">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto">
              <Award size={28} />
            </div>
            <div>
              <h4 className="text-lg font-bold text-white">Welcome Back, {activeCandidate.fullName}!</h4>
              <p className="text-xs text-slate-400 mt-1">
                Candidate <strong>{activeCandidate.fullName}</strong> ({activeCandidate.username}). You can view past test records or launch a new exam below.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 max-w-md mx-auto text-xs space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-400">Latest Aggregate Score:</span>
                <strong className="text-emerald-400 font-bold text-sm">
                  {activeCandidate.examResult?.totalScore ?? 'N/A'} / {activeCandidate.examResult?.maxScore ?? '400'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Accuracy:</span>
                <strong className="text-sky-300 font-bold">{activeCandidate.examResult?.percentage ?? '0'}%</strong>
              </div>
            </div>

            <div className="pt-2 flex flex-wrap justify-center gap-3">
              {onStudentLogin && (
                <button
                  type="button"
                  onClick={() => {
                    onStudentLogin(activeCandidate);
                    onClose();
                  }}
                  className="px-6 py-2.5 bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 rounded-xl text-xs font-black transition shadow-lg shadow-emerald-500/25 flex items-center gap-2 hover:scale-[1.02]"
                >
                  <GraduationCap size={15} />
                  <span>Go to My Student Dashboard (Take More Exams)</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onViewResults(activeCandidate);
                  onClose();
                }}
                className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition"
              >
                Review Latest Questions
              </button>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
