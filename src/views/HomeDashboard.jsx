import React, { useState, useEffect, useRef } from 'react';
import {
  Key, Lock, User, ShieldCheck, CheckCircle2, ArrowRight,
  Eye, EyeOff, AlertCircle, UserPlus, Building2, Link2
} from 'lucide-react';
import { supabase } from '../supabaseClient';
import {
  registerIndependentCandidateViaRpc,
  signInCandidateWithIdentifier,
  signInSchoolStudentWithCredentials,
  verifySchoolActivationTokenViaEdge,
  activateSchoolStudentViaEdge,
  fetchCandidateByAuthUserId,
  syncIndependentEmailVerification
} from '../services/supabaseService';
import {
  consumeSchoolCodeRegistration,
  acceptCandidateInvitation,
  upsertCandidateEnrolment
} from '../services/enrolmentService';
import {
  addCandidate,
  findCandidateByCredentials,
  findCandidateByEmail,
  getCandidates,
  getScheduledExams,
  syncFromSupabase,
  getGlobalResultsReleased,
  isStrongPassword
} from '../utils/storage';
import CandidateExamSlipModal from '../components/CandidateExamSlipModal';
import StudentResultReviewModal from '../components/StudentResultReviewModal';
import StudentSelfRegistration from '../components/StudentSelfRegistration';
import GoogleExamAuthModal from '../components/GoogleExamAuthModal';
import PasscodeRecoveryModal from '../components/PasscodeRecoveryModal';
import { Button, Input, Card, Modal, Tabs, StatusBadge } from '../components/ui';

export default function HomeDashboard({ onLoginSuccess, onStudentLogin }) {
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
  const [loginSegment, setLoginSegment] = useState('independent'); // 'independent' | 'school'
  const [showGoogleModal, setShowGoogleModal] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [recoveryModalMode, setRecoveryModalMode] = useState('email');
  const [recoveryModalToken, setRecoveryModalToken] = useState('');
  const [recoveryAccountType, setRecoveryAccountType] = useState('independent');

  // School Candidate Activation Invitation states
  const [schoolActivationMode, setSchoolActivationMode] = useState(false);
  const [activationToken, setActivationToken] = useState('');
  const [verifiedActivation, setVerifiedActivation] = useState(null);
  const [activationPassword, setActivationPassword] = useState('');
  const [activationLoading, setActivationLoading] = useState(false);

  // Verification Modal state
  const [verifiedCandidate, setVerifiedCandidate] = useState(null);
  const [assignedExam, setAssignedExam] = useState(null);
  const [timeWindowStatus, setTimeWindowStatus] = useState({ valid: true, message: '' });

  // Post-Exam Result access states
  const [reviewCandidate, setReviewCandidate] = useState(null);
  const [withheldNoticeCandidate, setWithheldNoticeCandidate] = useState(null);

  // Activation & callback idempotency guard
  const callbackHandledRef = useRef(false);

  // Distinguish Google OAuth, Email Confirmation, Recovery, and School Activation callbacks
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const recoverToken = params.get('recover');
    if (recoverToken) {
      setRecoveryModalMode('token');
      setRecoveryModalToken(recoverToken);
      setShowForgotHelp(true);
      try {
        window.history.replaceState({}, document.title, window.location.pathname);
      } catch {}
      return;
    }

    const actToken = params.get('activate');
    if (actToken) {
      setAuthMode('login');
      setLoginSegment('school');
      setSchoolActivationMode(true);
      setActivationToken(actToken);
      setActivationLoading(true);
      verifySchoolActivationTokenViaEdge(actToken).then((res) => {
        setActivationLoading(false);
        if (res.valid) {
          setVerifiedActivation(res);
        } else {
          setErrorMessage(res.error || 'Invalid or expired school activation link.');
        }
      });
      return;
    }

    const callbackType = params.get('type') || hashParams.get('type');
    const hasOAuthOrEmailCallback =
      window.location.hash.includes('access_token') || window.location.search.includes('code=');

    if (!hasOAuthOrEmailCallback || callbackHandledRef.current) return;
    if (callbackType === 'recovery') {
      callbackHandledRef.current = true;
      (async () => {
        try {
          const authCode = params.get('code');
          const hashAccessToken = hashParams.get('access_token');
          const hashRefreshToken = hashParams.get('refresh_token');
          let session = null;
          if (authCode) {
            const { data: exData } = await supabase.auth.exchangeCodeForSession(authCode);
            session = exData?.session || null;
          } else if (hashAccessToken && hashRefreshToken) {
            const { data: setData } = await supabase.auth.setSession({
              access_token: hashAccessToken,
              refresh_token: hashRefreshToken
            });
            session = setData?.session || null;
          } else {
            const { data: curData } = await supabase.auth.getSession();
            session = curData?.session || null;
          }
          try {
            window.history.replaceState({}, document.title, window.location.pathname);
          } catch {}
          if (session?.user?.id) {
            const cand = await fetchCandidateByAuthUserId(session.user.id);
            setRecoveryAccountType(cand?.candidateType === 'institutional' ? 'school' : 'independent');
            setRecoveryModalMode('email-reset');
            setShowForgotHelp(true);
          } else {
            setErrorMessage('Password recovery link expired or invalid. Please request a new recovery link.');
          }
        } catch {
          setErrorMessage('Unable to verify password recovery link.');
        }
      })();
      return;
    }

    callbackHandledRef.current = true;
    (async () => {
      try {
        const authCode = params.get('code');
        const hashAccessToken = hashParams.get('access_token');
        const hashRefreshToken = hashParams.get('refresh_token');
        let session = null;

        if (authCode) {
          const { data: exData, error: exError } = await supabase.auth.exchangeCodeForSession(authCode);
          if (!exError && exData?.session) {
            session = exData.session;
          } else {
            const { data: fallbackData } = await supabase.auth.getSession();
            session = fallbackData?.session || null;
          }
        } else if (hashAccessToken && hashRefreshToken) {
          const { data: setData, error: setError } = await supabase.auth.setSession({
            access_token: hashAccessToken,
            refresh_token: hashRefreshToken
          });
          if (!setError && setData?.session) {
            session = setData.session;
          } else {
            const { data: fallbackData } = await supabase.auth.getSession();
            session = fallbackData?.session || null;
          }
        } else {
          const { data: currentData } = await supabase.auth.getSession();
          session = currentData?.session || null;
        }

        if (!session?.user) return;
        if (String(session.user.email || '').toLowerCase().endsWith('@student.prepcbt.internal')) {
          setErrorMessage('School candidate accounts must sign in through the School Candidate tab.');
          return;
        }

        const provider =
          session.user.app_metadata?.provider ||
          session.user.identities?.[0]?.provider ||
          'email';

        // Clean callback params from URL so page refresh is idempotent
        try {
          window.history.replaceState({}, document.title, window.location.pathname);
        } catch {}

        if (provider === 'google') {
          setShowGoogleModal(true);
          return;
        }

        // Email confirmation callback (same browser or another browser/device)
        let candidate = await fetchCandidateByAuthUserId(session.user.id);
        if (!candidate) {
          let pending = null;
          try {
            const rawPending =
              localStorage.getItem('prepcbt_pending_onboarding') ||
              sessionStorage.getItem('prepcbt_pending_onboarding');
            if (rawPending) pending = JSON.parse(rawPending);
          } catch {}

          const meta = session.user.user_metadata || {};
          const chosenUsername = String(pending?.username || meta.username || '').trim().toLowerCase();
          const chosenName = String(pending?.fullName || meta.full_name || session.user.email?.split('@')[0] || '').trim();
          const chosenExam = pending?.examType || 'JAMB UTME';
          const chosenSubjects = pending?.selectedSubjects || ['english', 'mathematics', 'physics', 'chemistry'];

          if (chosenUsername && chosenName) {
            const rpcRes = await registerIndependentCandidateViaRpc({
              fullName: chosenName,
              username: chosenUsername,
              examType: chosenExam,
              registeredSubjects: chosenSubjects
            });
            if (!rpcRes?.success || !rpcRes.data?.id) {
              setErrorMessage(rpcRes?.error?.message || 'Could not complete independent candidate registration.');
              return;
            }
            candidate = await fetchCandidateByAuthUserId(session.user.id);
            if (!candidate) {
              candidate = addCandidate({
                id: rpcRes.data.id,
                userId: session.user.id,
                fullName: chosenName,
                username: chosenUsername,
                password: '[AUTH_MANAGED]',
                email: session.user.email || '',
                examType: chosenExam,
                category: 'Online Self-Service',
                candidateType: 'independent',
                isSelfRegistered: true,
                resultsReleased: true,
                registeredSubjects: chosenSubjects,
                durationMinutes: pending?.durationMinutes || 120,
                center: 'PrepCBT Online Portal (Independent)',
                status: 'Pending'
              }, { skipCloudSync: true });
            }
          }
          try {
            localStorage.removeItem('prepcbt_pending_onboarding');
            sessionStorage.removeItem('prepcbt_pending_onboarding');
          } catch {}
        }

        if (candidate) {
          if (candidate.candidateType === 'institutional') {
            setErrorMessage('This account is registered as a School Candidate. Please sign in using the School Candidate tab.');
            return;
          }
          await syncIndependentEmailVerification().catch(() => {});
          if (onStudentLogin) {
            onStudentLogin(candidate);
          }
        } else {
          setErrorMessage('Your email is verified, but your candidate profile could not be loaded. Please sign in or contact support.');
        }
      } catch (err) {
        console.warn('Email confirmation callback error:', err);
      }
    })();
  }, []);

  const handleVerifyActivationToken = async () => {
    setErrorMessage('');
    if (!activationToken.trim()) {
      setErrorMessage('Please enter your school activation token.');
      return;
    }
    setActivationLoading(true);
    const res = await verifySchoolActivationTokenViaEdge(activationToken.trim());
    setActivationLoading(false);
    if (!res.valid) {
      setVerifiedActivation(null);
      setErrorMessage(res.error || 'Invalid or expired activation token.');
      return;
    }
    setVerifiedActivation(res);
  };

  const handleCompleteSchoolActivation = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    if (!verifiedActivation) {
      setErrorMessage('Please verify your activation token first.');
      return;
    }
    if (!isStrongPassword(activationPassword)) {
      setErrorMessage('Password must be at least 8 characters and include letters, numbers, and a special character (e.g. !@#$%&*?).');
      return;
    }
    setActivationLoading(true);
    const res = await activateSchoolStudentViaEdge({
      token: activationToken.trim(),
      newPassword: activationPassword.trim()
    });
    setActivationLoading(false);
    if (!res.success || !res.user) {
      setErrorMessage(res.error || 'Could not activate school account.');
      return;
    }
    let candidate = await fetchCandidateByAuthUserId(res.user.id);
    await syncFromSupabase().catch(() => {});
    if (!candidate) {
      candidate = getCandidates().find((c) => c.userId === res.user.id) || null;
    }
    if (candidate && res.institution?.institutionId) {
      upsertCandidateEnrolment({
        candidateId: candidate.id,
        institutionId: res.institution.institutionId,
        institutionName: res.institution.institutionName || 'School Institution',
        status: 'active',
        registrationSource: 'invitation'
      });
    }
    if (candidate && onStudentLogin) {
      onStudentLogin({ ...candidate, mustChangePassword: false });
    }
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setErrorMessage('Please enter both your Registration Number (or Email) and Examination Passcode.');
      return;
    }
    setIsLoggingIn(true);
    try {
      await verifyCandidateCredentials(username, password);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const verifyCandidateCredentials = async (userVal, passVal) => {
    setErrorMessage('');
    let candidate = null;

    if (loginSegment === 'school') {
      try {
        const schoolRes = await signInSchoolStudentWithCredentials({
          username: userVal,
          password: passVal
        });

        if (!schoolRes.success || !schoolRes.user) {
          setErrorMessage(schoolRes.error || 'Invalid school username or passcode.');
          setVerifiedCandidate(null);
          return;
        }

        candidate = await fetchCandidateByAuthUserId(schoolRes.user.id);
        await syncFromSupabase().catch(() => {});
        if (!candidate) {
          const all = getCandidates();
          candidate = all.find((c) => c.userId === schoolRes.user.id) || null;
        }

        if (candidate && schoolRes.institution?.institutionId) {
          upsertCandidateEnrolment({
            candidateId: candidate.id,
            institutionId: schoolRes.institution.institutionId,
            institutionName: schoolRes.institution.institutionName || 'School Institution',
            status: 'active',
            registrationSource: 'admin_roster'
          });
        }

        if (candidate) {
          candidate = {
            ...candidate,
            mustChangePassword: Boolean(schoolRes.mustChangePassword),
            credentialStatus: schoolRes.credentialStatus || candidate.credentialStatus,
            classGroup: schoolRes.classGroup || candidate.classGroup || null
          };
        }
      } catch (err) {
        console.warn('School student login failed:', err);
        setErrorMessage('Invalid school username or passcode.');
        setVerifiedCandidate(null);
        return;
      }

      if (!candidate) {
        setErrorMessage('School candidate profile not found. Please contact your school administrator.');
        setVerifiedCandidate(null);
        return;
      }

      if (onStudentLogin) {
        onStudentLogin(candidate);
        return;
      }
    }

    // 1. Authenticate via Supabase Auth for BOTH email and username identifiers
    try {
      const authRes = await signInCandidateWithIdentifier({
        identifier: userVal,
        password: passVal
      });

      if (authRes.emailNotConfirmed) {
        setErrorMessage(authRes.error);
        setVerifiedCandidate(null);
        return;
      }

      if (authRes.success && authRes.user) {
        // Complete deferred post-confirmation onboarding if pending (supports cross-tab email links)
        try {
          const rawPending =
            localStorage.getItem('prepcbt_pending_onboarding') ||
            sessionStorage.getItem('prepcbt_pending_onboarding');
          if (rawPending) {
            const pending = JSON.parse(rawPending);
            if (pending?.regMode === 'school_code' && pending.codeInfo) {
              await consumeSchoolCodeRegistration({
                codeInfo: pending.codeInfo,
                fullName: pending.fullName,
                username: pending.username,
                email: authRes.user.email
              });
            } else if (pending?.regMode === 'invitation' && pending.invitationInfo) {
              await acceptCandidateInvitation({
                invitationInfo: pending.invitationInfo,
                fullName: pending.fullName,
                username: pending.username
              });
            } else if (pending?.fullName && pending?.username) {
              const rpcRes = await registerIndependentCandidateViaRpc({
                fullName: pending.fullName,
                username: pending.username,
                examType: pending.examType || 'JAMB UTME',
                registeredSubjects: pending.selectedSubjects || ['english', 'mathematics', 'physics', 'chemistry']
              });
              if (!rpcRes?.success || !rpcRes.data?.id) {
                const isMissingRpc = rpcRes?.error?.code === '42883' || rpcRes?.error?.code === 'PGRST202';
                throw new Error(
                  isMissingRpc
                    ? 'Registration completion failed because the backend security RPC is not deployed. Please contact support.'
                    : (rpcRes?.error?.message || 'Could not complete your candidate registration.')
                );
              }
              addCandidate({
                id: rpcRes.data.id,
                userId: authRes.user.id,
                fullName: pending.fullName,
                username: pending.username,
                password: '[AUTH_MANAGED]',
                email: authRes.user.email,
                examType: pending.examType || 'JAMB UTME',
                category: 'Online Self-Service',
                candidateType: 'independent',
                isSelfRegistered: true,
                resultsReleased: true,
                registeredSubjects: pending.selectedSubjects || ['english', 'mathematics', 'physics', 'chemistry'],
                durationMinutes: pending.durationMinutes || 120,
                center: 'PrepCBT Online Portal (Independent)',
                status: 'Pending'
              }, { skipCloudSync: true });
            }
            localStorage.removeItem('prepcbt_pending_onboarding');
            sessionStorage.removeItem('prepcbt_pending_onboarding');
          }
        } catch (onbErr) {
          console.warn('Deferred email confirmation onboarding notice:', onbErr);
          setErrorMessage(onbErr?.message || 'Could not complete post-verification onboarding. Please try again or contact support.');
          setVerifiedCandidate(null);
          return;
        }

        // Retrieve candidate authoritatively by candidates.user_id = auth.uid()
        candidate = await fetchCandidateByAuthUserId(authRes.user.id);

        // If the user confirmed their email on another device/browser and has no candidate row yet,
        // auto-provision their independent candidate profile from their verified Auth metadata.
        if (!candidate && authRes.user.email_confirmed_at && authRes.user.user_metadata?.username) {
          const metaName = authRes.user.user_metadata.full_name || authRes.user.email.split('@')[0];
          const metaUsername = String(authRes.user.user_metadata.username).trim().toLowerCase();
          const rpcRes = await registerIndependentCandidateViaRpc({
            fullName: metaName,
            username: metaUsername,
            examType: 'JAMB UTME',
            registeredSubjects: ['english', 'mathematics', 'physics', 'chemistry']
          });
          if (rpcRes?.success && rpcRes.data?.id) {
            candidate = await fetchCandidateByAuthUserId(authRes.user.id);
          }
        }
        await syncFromSupabase().catch(() => {});
        if (!candidate) {
          const all = getCandidates();
          candidate = all.find((c) => c.userId === authRes.user.id) || null;
        }
        if (!candidate) {
          setErrorMessage('Your account is authenticated, but your candidate profile could not be loaded. Please complete registration or contact support.');
          setVerifiedCandidate(null);
          return;
        }
        if (candidate.candidateType === 'institutional') {
          setErrorMessage('This account belongs to a School Candidate. Please switch to the School Candidate tab to sign in.');
          setVerifiedCandidate(null);
          return;
        }
      }
    } catch (err) {
      console.warn('Supabase Auth candidate login check failed:', err);
    }

    // 2. Fallback ONLY for legacy unbound accounts (user_id IS NULL); never for [AUTH_MANAGED]
    if (!candidate) {
      const legacyMatched = findCandidateByCredentials(userVal, passVal);
      if (legacyMatched && !legacyMatched.userId && legacyMatched.password !== '[AUTH_MANAGED]') {
        candidate = legacyMatched;
      }
    }

    if (!candidate) {
      setErrorMessage(
        'Invalid Registration Number/Email or Passcode. Please check your credentials or contact your center invigilator.'
      );
      setVerifiedCandidate(null);
      return;
    }

    // Route authenticated students directly to their Student Dashboard
    if (onStudentLogin) {
      onStudentLogin(candidate);
      return;
    }

    if (candidate.status === 'Completed') {
      const isSelfReg =
        candidate.isSelfRegistered ||
        candidate.category === 'Online Self-Service' ||
        candidate.category === 'Targeted Topic Practice';
      const isReleased = isSelfReg || candidate.resultsReleased || getGlobalResultsReleased();
      if (isReleased) {
        setReviewCandidate(candidate);
      } else {
        setWithheldNoticeCandidate(candidate);
      }
      return;
    }

    let scheduledExam = null;
    let windowCheck = { valid: true, message: '' };

    if (candidate.scheduledExamId) {
      const allExams = getScheduledExams();
      scheduledExam = allExams.find((e) => e.id === candidate.scheduledExamId);

      if (scheduledExam) {
        const now = new Date();
        const start = new Date(scheduledExam.startsAt);
        const end = new Date(scheduledExam.endsAt);

        if (now < start) {
          windowCheck = {
            valid: false,
            message: `Examination session has not opened yet. Window opens on ${start.toLocaleDateString()} at ${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
          };
        } else if (now > end) {
          windowCheck = {
            valid: false,
            message: `Examination access window has expired. The session closed on ${end.toLocaleDateString()} at ${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
          };
        }
      }
    }

    setAssignedExam(scheduledExam);
    setTimeWindowStatus(windowCheck);
    setVerifiedCandidate(candidate);
  };

  const handleConfirmStartExam = () => {
    if (!verifiedCandidate) return;
    if (!timeWindowStatus.valid) {
      setErrorMessage(timeWindowStatus.message);
      return;
    }
    onLoginSuccess(verifiedCandidate, assignedExam);
  };

  return (
    <div className="flex-1 flex flex-col justify-center items-center px-4 py-8 sm:py-10 max-w-5xl mx-auto w-full">
      {/* Compact Portal Header */}
      <div className="w-full max-w-2xl text-center space-y-2 mb-6">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 text-[#102A43] dark:text-teal-300 text-[12px] font-medium">
          <ShieldCheck size={14} className="text-[#159A9C]" />
          <span>PrepCBT by Ziglag Institute • JAMB UTME &amp; WASSCE</span>
        </div>

        <h1 className="text-[28px] sm:text-[32px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
          {authMode === 'login' ? 'Welcome to PrepCBT' : 'Create Your Candidate Account'}
        </h1>

        <p className="text-[14px] text-[#64748B] dark:text-slate-400 max-w-xl mx-auto">
          {authMode === 'login'
            ? 'Sign in with your registration number or email address and examination passcode to open your dashboard.'
            : 'Register your candidate profile to access practice tests, scheduled mock examinations, and performance tracking.'}
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="mb-6">
        <Tabs
          activeTab={authMode}
          onChange={(mode) => {
            setAuthMode(mode);
            setErrorMessage('');
          }}
          tabs={[
            { id: 'login', label: 'Candidate Login', icon: Key },
            { id: 'register', label: 'Independent Registration', icon: UserPlus }
          ]}
        />
      </div>

      {/* Auth Content */}
      {authMode === 'register' ? (
        <div className="w-full max-w-2xl mx-auto">
          <StudentSelfRegistration
            onRegistrationSuccess={(cand) => {
              if (onStudentLogin) {
                onStudentLogin(cand);
              } else {
                setTimeWindowStatus({ valid: true, message: '' });
                setAssignedExam(null);
                setVerifiedCandidate(cand);
              }
            }}
            onSwitchToLogin={() => setAuthMode('login')}
            onOpenGoogleAuth={() => setShowGoogleModal(true)}
          />
        </div>
      ) : (
        <div className="w-full max-w-md mx-auto">
          <Card padding="p-6 sm:p-7">
            <div className="mb-5">
              <h2 className="text-[18px] font-semibold text-[#172B4D] dark:text-slate-100">
                Candidate Sign In
              </h2>
              <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
                {loginSegment === 'school'
                  ? 'Sign in with the username and passcode issued by your school.'
                  : 'Enter your examination docket details or continue with Google.'}
              </p>

              {/* Login Segment Toggle: Independent Candidate vs School Candidate */}
              <div className="grid grid-cols-2 gap-1.5 p-1 mt-4 rounded-xl bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700">
                {[
                  { id: 'independent', label: 'Independent Candidate', icon: User },
                  { id: 'school', label: 'School Candidate', icon: Building2 }
                ].map((seg) => {
                  const Icon = seg.icon;
                  const active = loginSegment === seg.id;
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      onClick={() => {
                        setLoginSegment(seg.id);
                        setSchoolActivationMode(false);
                        setErrorMessage('');
                      }}
                      className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                        active
                          ? (seg.id === 'school'
                              ? 'bg-[#F28C28] text-white'
                              : 'bg-[#102A43] text-white dark:bg-[#159A9C]')
                          : 'text-[#64748B] hover:text-[#172B4D] dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      <Icon size={13} />
                      <span>{seg.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {loginSegment === 'school' && schoolActivationMode ? (
              <form onSubmit={handleCompleteSchoolActivation} className="space-y-4" noValidate>
                {errorMessage && (
                  <div
                    className="p-3 rounded-lg bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] dark:text-rose-300 text-[13px] flex items-start gap-2"
                    role="alert"
                  >
                    <AlertCircle size={16} className="shrink-0 mt-0.5" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-[#172B4D] dark:text-slate-200">
                    School Activation Token
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={activationToken}
                      onChange={(e) => {
                        setActivationToken(e.target.value);
                        setVerifiedActivation(null);
                      }}
                      placeholder="Paste activation token from your school"
                      className="min-w-0 flex-1 px-3 py-2 rounded-lg text-xs font-mono border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-950 text-[#172B4D] dark:text-white"
                    />
                    <Button type="button" variant="secondary" size="sm" loading={activationLoading} onClick={handleVerifyActivationToken}>
                      Verify
                    </Button>
                  </div>
                </div>

                {verifiedActivation && (
                  <div className="p-3 rounded-xl bg-[#159A9C]/10 border border-[#159A9C]/30 text-xs space-y-1 text-[#102A43] dark:text-teal-200">
                    <p className="font-semibold">School: {verifiedActivation.institutionName}</p>
                    <p>Student: <strong>{verifiedActivation.fullName}</strong> (<span className="font-mono">{verifiedActivation.username}</span>)</p>
                  </div>
                )}

                {verifiedActivation && (
                  <Input
                    label="Create Your Password"
                    required
                    type={showPassword ? 'text' : 'password'}
                    value={activationPassword}
                    onChange={(e) => setActivationPassword(e.target.value)}
                    placeholder="Min. 8 chars (letters, numbers & symbol)"
                    leftIcon={Lock}
                    rightElement={
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] font-medium text-[#64748B]"
                      >
                        {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                        <span>{showPassword ? 'Hide' : 'Show'}</span>
                      </button>
                    }
                  />
                )}

                <Button type="submit" variant="teal" size="lg" loading={activationLoading} className="w-full" disabled={!verifiedActivation}>
                  <span>Activate School Account</span>
                  <ArrowRight size={16} />
                </Button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSchoolActivationMode(false);
                      setErrorMessage('');
                    }}
                    className="text-xs font-semibold text-[#159A9C] hover:underline"
                  >
                    Back to School Username & Password Sign In
                  </button>
                </div>
              </form>
            ) : (
              <>

            {loginSegment === 'independent' && (
              <>
                {/* Google Sign-In */}
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => setShowGoogleModal(true)}
                  className="w-full"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                  </svg>
                  <span>Continue with Google Account</span>
                </Button>

                <div className="flex items-center gap-3 my-5">
                  <div className="flex-1 border-t border-[#E2E8F0] dark:border-slate-700" />
                  <span className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 uppercase tracking-wider shrink-0">
                    Or sign in manually
                  </span>
                  <div className="flex-1 border-t border-[#E2E8F0] dark:border-slate-700" />
                </div>
              </>
            )}

            <form onSubmit={handleLoginSubmit} className="space-y-4" noValidate>
              {errorMessage && (
                <div
                  className="p-3 rounded-lg bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] dark:text-rose-300 text-[13px] flex items-start gap-2"
                  role="alert"
                >
                  <AlertCircle size={16} className="shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}

              <Input
                label={loginSegment === 'school' ? 'School Username / Identifier' : 'Username or Email Address'}
                required
                type="text"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (errorMessage) setErrorMessage('');
                }}
                placeholder={loginSegment === 'school' ? 'e.g. zig-fem-4821' : 'e.g. chioma_01 or student@gmail.com'}
                leftIcon={User}
                helperText={loginSegment === 'school' ? 'Enter the unique identifier assigned by your school' : 'Enter your username or registered email'}
                autoComplete="username"
              />

              <div className="space-y-1.5">
                <Input
                  label={loginSegment === 'school' ? 'School Passcode' : 'Examination Passcode'}
                  required
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMessage) setErrorMessage('');
                  }}
                  placeholder="Enter your passcode"
                  leftIcon={Lock}
                  inputClassName="font-mono"
                  autoComplete="current-password"
                  rightElement={
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide passcode' : 'Show passcode'}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] font-medium text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-700 transition-colors"
                    >
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      <span>{showPassword ? 'Hide' : 'Show'}</span>
                    </button>
                  }
                />
                <div className="flex items-center justify-between gap-2 text-[12px] text-[#64748B] dark:text-slate-400">
                  <span>Case-sensitive candidate access code</span>
                  <button
                    type="button"
                    onClick={() => {
                      setRecoveryAccountType(loginSegment === 'school' ? 'school' : 'independent');
                      setRecoveryModalMode('email');
                      setRecoveryModalToken('');
                      setShowForgotHelp(true);
                    }}
                    className="text-[#159A9C] hover:underline font-medium whitespace-nowrap shrink-0"
                  >
                    Forgot passcode?
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                loading={isLoggingIn}
                className="w-full mt-2"
              >
                <span>{isLoggingIn ? 'Verifying Credentials...' : 'Login to Dashboard'}</span>
                {!isLoggingIn && <ArrowRight size={16} />}
              </Button>

              {loginSegment === 'independent' ? (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('register');
                      setErrorMessage('');
                    }}
                    className="text-[13px] text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white transition-colors"
                  >
                    New student?{' '}
                    <span className="text-[#159A9C] font-semibold hover:underline">
                      Register here
                    </span>
                  </button>
                </div>
              ) : (
                <div className="pt-2 text-center space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSchoolActivationMode(true);
                      setErrorMessage('');
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#159A9C] hover:underline"
                  >
                    <Link2 size={13} />
                    <span>Have an activation invitation? Activate account</span>
                  </button>
                  <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                    School accounts are provisioned by your school administrator.
                  </p>
                </div>
              )}
            </form>
              </>
            )}

            <div className="mt-5 pt-4 border-t border-[#E2E8F0] dark:border-slate-700 flex items-center justify-between text-[12px] text-[#64748B] dark:text-slate-400">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 size={14} className="text-[#16A34A]" />
                Secure CBT Environment
              </span>
              <span>PrepCBT 2026</span>
            </div>
          </Card>
        </div>
      )}

      {/* Verification Slip Modal */}
      {verifiedCandidate && (
        <CandidateExamSlipModal
          candidate={verifiedCandidate}
          isOpen={true}
          assignedExam={assignedExam}
          timeWindowStatus={timeWindowStatus}
          onClose={() => setVerifiedCandidate(null)}
          onConfirmStart={handleConfirmStartExam}
        />
      )}

      {/* Unified Candidate Passcode Recovery Modal */}
      <PasscodeRecoveryModal
        isOpen={showForgotHelp}
        onClose={() => setShowForgotHelp(false)}
        initialAccountType={recoveryAccountType}
        initialMode={recoveryModalMode}
        initialToken={recoveryModalToken}
        onRecoveryComplete={(targetSegment) => {
          setAuthMode('login');
          setSchoolActivationMode(false);
          setLoginSegment(targetSegment === 'school' ? 'school' : 'independent');
          setErrorMessage('');
        }}
      />

      {/* Student Post-Exam Approved Result & Detailed Breakdown Review Modal */}
      {reviewCandidate && (
        <StudentResultReviewModal
          candidate={reviewCandidate}
          onClose={() => setReviewCandidate(null)}
        />
      )}

      {/* Official Score Withheld / Results Under Audit Notice Modal */}
      <Modal
        isOpen={Boolean(withheldNoticeCandidate)}
        onClose={() => setWithheldNoticeCandidate(null)}
        title="Official Result Under Administrative Audit"
        size="md"
        footer={
          <Button variant="primary" onClick={() => setWithheldNoticeCandidate(null)}>
            Return to Portal
          </Button>
        }
      >
        {withheldNoticeCandidate && (
          <div className="space-y-4">
            <StatusBadge variant="warning">Examination Recorded • Scores Pending Release</StatusBadge>
            <div className="p-4 bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 rounded-lg space-y-2 text-[13px]">
              <div className="flex justify-between">
                <span className="text-[#64748B]">Candidate Name:</span>
                <strong className="text-[#172B4D] dark:text-white">{withheldNoticeCandidate.fullName}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Registration Number:</span>
                <strong className="text-[#102A43] dark:text-teal-300 font-mono">{withheldNoticeCandidate.username}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Examination Track:</span>
                <span className="font-medium text-[#172B4D] dark:text-slate-200">
                  {withheldNoticeCandidate.examType || 'JAMB UTME'}
                </span>
              </div>
            </div>
            <p className="text-[13px] text-[#64748B] dark:text-slate-300 leading-relaxed">
              Your CBT examination answers have been securely logged. Once the center administrator approves and releases the results, you can sign back in to view your full score and breakdown.
            </p>
          </div>
        )}
      </Modal>

      {/* Google Fast-Track Examination Modal */}
      {showGoogleModal && (
        <GoogleExamAuthModal
          isOpen={true}
          onClose={() => setShowGoogleModal(false)}
          onStudentLogin={(cand) => {
            if (onStudentLogin) onStudentLogin(cand);
          }}
          onStartExam={(cand) => {
            onLoginSuccess(cand, null);
          }}
          onViewResults={(cand) => {
            setReviewCandidate(cand);
          }}
          onViewSlip={(cand) => {
            setTimeWindowStatus({ valid: true, message: '' });
            setAssignedExam(null);
            setVerifiedCandidate(cand);
          }}
        />
      )}
    </div>
  );
}
