import React, { useState, useEffect } from 'react';
import {
  User, Mail, Lock, AlertCircle, ArrowRight,
  RefreshCw, Eye, EyeOff, GraduationCap, CheckCircle2
} from 'lucide-react';
import { supabase } from '../supabaseClient';
import {
  registerIndependentCandidateViaRpc,
  registerIndependentWithoutEmailViaEdge
} from '../services/supabaseService';
import {
  addCandidate,
  findCandidateByUsername,
  findCandidateByEmail,
  generateCandidatePasscode,
  isStrongPassword,
  syncFromSupabase
} from '../utils/storage';
import { Button, Input, Card } from './ui';

export default function StudentSelfRegistration({ onRegistrationSuccess, onSwitchToLogin, onOpenGoogleAuth }) {
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [passcode, setPasscode] = useState('');
  const [preferredExam, setPreferredExam] = useState('JAMB UTME');
  const [showPasscode, setShowPasscode] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdCandidate, setCreatedCandidate] = useState(null);
  const [pendingEmailNotice, setPendingEmailNotice] = useState('');
  const [provisioningAuthUserId, setProvisioningAuthUserId] = useState(null);

  const examType = preferredExam;
  const selectedSubjects = ['english', 'mathematics', 'physics', 'chemistry'];
  const durationMinutes = preferredExam === 'WASSCE' ? 150 : 120;

  useEffect(() => {
    setPasscode(generateCandidatePasscode());
  }, []);

  const handleGeneratePasscode = () => {
    setPasscode(generateCandidatePasscode());
    if (errorMessage) setErrorMessage('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting || createdCandidate) return;
    setErrorMessage('');
    setPendingEmailNotice('');

    if (!fullName.trim()) {
      setErrorMessage('Please enter your full name.');
      return;
    }
    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername) {
      setErrorMessage('Please create a username.');
      return;
    }
    if (!/^[a-z0-9._-]{3,30}$/i.test(cleanUsername)) {
      setErrorMessage('Username must be 3–30 characters using only letters, numbers, dots, underscores, or hyphens.');
      return;
    }
    if (email.trim() && !email.includes('@')) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!isStrongPassword(passcode)) {
      setErrorMessage('Passcode must be at least 8 characters and include letters, numbers, and special characters (e.g. !@#$%&*?).');
      return;
    }

    setIsSubmitting(true);

    try {
      await syncFromSupabase().catch(() => {});

      const cleanEmail = email.trim().toLowerCase();

      if (findCandidateByUsername(cleanUsername)) {
        setErrorMessage('This username is already taken. Please choose another username.');
        setIsSubmitting(false);
        return;
      }

      if (!provisioningAuthUserId && cleanEmail && findCandidateByEmail(cleanEmail)) {
        setErrorMessage('An account with this email already exists. Please sign in instead.');
        setIsSubmitting(false);
        return;
      }

      if (!cleanEmail) {
        const edgeRes = await registerIndependentWithoutEmailViaEdge({
          fullName: fullName.trim(),
          username: cleanUsername,
          password: passcode,
          examType,
          registeredSubjects: selectedSubjects
        });

        if (!edgeRes.success || !edgeRes.candidateId) {
          setErrorMessage(edgeRes.error || 'Could not complete registration. Please try again.');
          setIsSubmitting(false);
          return;
        }

        const newCandidate = addCandidate({
          id: edgeRes.candidateId,
          userId: edgeRes.user?.id || null,
          fullName: fullName.trim(),
          username: cleanUsername,
          password: '[AUTH_MANAGED]',
          email: '',
          examType,
          category: 'Online Self-Service',
          candidateType: 'independent',
          isSelfRegistered: true,
          resultsReleased: true,
          registeredSubjects: selectedSubjects,
          durationMinutes,
          center: 'PrepCBT Online Portal (Independent)',
          status: 'Pending',
          questionsBySubject: null
        }, { skipCloudSync: true });

        setCreatedCandidate(newCandidate);
        setTimeout(() => {
          onRegistrationSuccess(newCandidate);
        }, 600);
        return;
      }

      let authUserId = provisioningAuthUserId;

      if (!authUserId && cleanEmail) {
        const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
          email: cleanEmail,
          password: passcode,
          options: {
            emailRedirectTo: window.location.origin,
            data: {
              full_name: fullName.trim(),
              username: cleanUsername,
              role: 'candidate'
            }
          }
        });

        if (signUpError) {
          setErrorMessage(
            signUpError.message?.toLowerCase().includes('already registered')
              ? 'An account with this email already exists. Please sign in instead.'
              : (signUpError.message || 'Authentication sign-up failed.')
          );
          setIsSubmitting(false);
          return;
        }

        if (signUpData?.user && !signUpData?.session) {
          // Persist non-sensitive onboarding context only (NEVER store password)
          // Use localStorage so it survives opening the verification link in a new tab
          try {
            const pendingPayload = JSON.stringify({
              fullName: fullName.trim(),
              username: cleanUsername,
              email: cleanEmail,
              examType,
              selectedSubjects,
              durationMinutes
            });
            localStorage.setItem('prepcbt_pending_onboarding', pendingPayload);
            sessionStorage.setItem('prepcbt_pending_onboarding', pendingPayload);
          } catch {
            // Ignore storage errors
          }
          setPendingEmailNotice(
            `Verification link sent to ${cleanEmail}. Please check your email inbox (and spam folder), click the confirmation link, then sign in with your email/username and password to open your dashboard.`
          );
          setIsSubmitting(false);
          return;
        }

        authUserId = signUpData?.user?.id || null;
        if (authUserId && signUpData?.session) {
          setProvisioningAuthUserId(authUserId);
        }
      }

      if (!authUserId) {
        setErrorMessage('Authenticated session is required to complete registration. Please verify your email and sign in.');
        setIsSubmitting(false);
        return;
      }

      const rpcRes = await registerIndependentCandidateViaRpc({
        fullName: fullName.trim(),
        username: cleanUsername,
        examType,
        registeredSubjects: selectedSubjects
      });
      if (!rpcRes.success || !rpcRes.data?.id) {
        const isMissingRpc = rpcRes.error?.code === '42883' || rpcRes.error?.code === 'PGRST202';
        const isUsernameConflict =
          rpcRes.error?.code === '23505' ||
          String(rpcRes.error?.message || '').toLowerCase().includes('username is already taken');
        setErrorMessage(
          isMissingRpc
            ? 'Registration service is temporarily unavailable (security RPC not deployed). Please contact support and try again.'
            : isUsernameConflict
            ? 'Your account was created, but that username is already taken. Choose another username and click "Complete Registration" to finish.'
            : `${rpcRes.error?.message || 'Profile provisioning failed.'} Your account was preserved — click "Complete Registration" to retry.`
        );
        setIsSubmitting(false);
        return;
      }
      setProvisioningAuthUserId(null);
      const serverCandId = rpcRes.data.id;

      const newCandidate = addCandidate({
        id: serverCandId,
        userId: authUserId,
        fullName: fullName.trim(),
        username: cleanUsername,
        password: '[AUTH_MANAGED]',
        email: cleanEmail,
        examType,
        category: 'Online Self-Service',
        candidateType: 'independent',
        isSelfRegistered: true,
        resultsReleased: true,
        registeredSubjects: selectedSubjects,
        durationMinutes,
        center: 'PrepCBT Online Portal (Independent)',
        status: 'Pending',
        questionsBySubject: null
      }, { skipCloudSync: true });

      setCreatedCandidate(newCandidate);
      setTimeout(() => {
        onRegistrationSuccess(newCandidate);
      }, 600);
    } catch (err) {
      setErrorMessage('Registration error: ' + (err.message || 'Please try again.'));
      setIsSubmitting(false);
    }
  };

  return (
    <Card padding="p-6 sm:p-7" className="space-y-6">
      {/* Header */}
      <div className="flex items-start gap-3.5 pb-5 border-b border-[#E2E8F0] dark:border-slate-700">
        <div className="w-11 h-11 rounded-lg bg-[#102A43] dark:bg-[#159A9C] flex items-center justify-center text-white shrink-0">
          <GraduationCap size={22} />
        </div>
        <div>
          <h2 className="text-[18px] font-semibold text-[#172B4D] dark:text-slate-100">
            Student Self-Registration
          </h2>
          <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Create your own username and strong passcode to access your candidate dashboard anytime.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div
          className="p-3 rounded-lg bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] dark:text-rose-300 text-[13px] flex items-start gap-2"
          role="alert"
        >
          <AlertCircle size={16} className="shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {pendingEmailNotice && (
        <div
          className="p-4 rounded-xl bg-[#159A9C]/10 border border-[#159A9C]/35 text-[#102A43] dark:text-teal-200 text-[13px] space-y-2.5"
          role="status"
        >
          <div className="flex items-start gap-2.5">
            <Mail size={18} className="text-[#159A9C] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">Check your email to complete registration</p>
              <p>{pendingEmailNotice}</p>
            </div>
          </div>
          {onSwitchToLogin && (
            <div>
              <Button type="button" variant="primary" size="sm" onClick={onSwitchToLogin}>
                <span>Proceed to Candidate Login</span>
                <ArrowRight size={14} />
              </Button>
            </div>
          )}
        </div>
      )}

      {createdCandidate && (
        <div
          className="p-3.5 rounded-lg bg-[#16A34A]/10 border border-[#16A34A]/25 text-[#16A34A] dark:text-emerald-300 text-[13px] flex items-center gap-2.5"
          role="status"
        >
          <CheckCircle2 size={18} className="shrink-0" />
          <span>
            Account created! Your username is{' '}
            <strong className="font-mono">{createdCandidate.username}</strong>. Opening your dashboard...
          </span>
        </div>
      )}

      {/* Google Fast-Track Option (Independent mode only) */}
      {onOpenGoogleAuth && (
        <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-slate-900/60 border border-[#E2E8F0] dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-white dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
            </div>
            <div>
              <p className="text-[13px] font-semibold text-[#172B4D] dark:text-slate-100">
                Prefer quick Google registration?
              </p>
              <p className="text-[12px] text-[#64748B] dark:text-slate-400">
                Use your Google email to create your profile automatically.
              </p>
            </div>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={onOpenGoogleAuth} className="shrink-0">
            <span>Use Google Account</span>
            <ArrowRight size={14} />
          </Button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
        {/* Section 1: Personal Information */}
        <div className="space-y-4">
          <h3 className="text-[13px] font-semibold uppercase tracking-wider text-[#102A43] dark:text-teal-300">
            1. Personal Information
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Full Name"
              required
              type="text"
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                if (errorMessage) setErrorMessage('');
              }}
              placeholder="e.g. Chioma Emmanuel"
              leftIcon={User}
              helperText="Enter your surname and first name as on your exam slip"
            />

            <Input
              label="Email Address"
              optional
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (errorMessage) setErrorMessage('');
              }}
              placeholder="e.g. student@gmail.com"
              leftIcon={Mail}
              helperText="Optional. Leave blank to register and sign in with just your username and password."
            />
          </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#172B4D] dark:text-slate-200 mb-1.5">
                Primary Examination Preparation Focus
              </label>
              <div className="grid grid-cols-2 gap-2">
                {['JAMB UTME', 'WASSCE'].map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setPreferredExam(ex)}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                      preferredExam === ex
                        ? 'bg-[#102A43] text-white border-[#102A43] dark:bg-[#159A9C] dark:border-[#159A9C]'
                        : 'bg-white dark:bg-slate-900 text-[#64748B] border-[#E2E8F0] dark:border-slate-700'
                    }`}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
        </div>

        {/* Section 2: Examination Credentials */}
        <div className="space-y-4 pt-2 border-t border-[#E2E8F0] dark:border-slate-700">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold uppercase tracking-wider text-[#102A43] dark:text-teal-300">
              2. Examination Credentials
            </h3>
            <button
              type="button"
              onClick={handleGeneratePasscode}
              className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#159A9C] hover:underline"
            >
              <RefreshCw size={13} />
              <span>Generate New Passcode</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Username"
              required
              type="text"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                if (errorMessage) setErrorMessage('');
              }}
              placeholder="e.g. chioma_01"
              leftIcon={User}
              inputClassName="font-mono"
              helperText="3–30 characters (letters, numbers, ., _, -). Use this to log in anytime."
              autoComplete="username"
            />

            <Input
              label="Create Examination Passcode"
              required
              type={showPasscode ? 'text' : 'password'}
              value={passcode}
              onChange={(e) => {
                setPasscode(e.target.value);
                if (errorMessage) setErrorMessage('');
              }}
              placeholder="Min. 8 chars (letters, numbers & symbols)"
              leftIcon={Lock}
              inputClassName="font-mono font-semibold"
              helperText="At least 8 characters with letters, numbers, and special characters (e.g. !@#$%&*?)."
              autoComplete="new-password"
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowPasscode((prev) => !prev)}
                  aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] font-medium text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-700 transition-colors"
                >
                  {showPasscode ? <EyeOff size={15} /> : <Eye size={15} />}
                  <span>{showPasscode ? 'Hide' : 'Show'}</span>
                </button>
              }
            />
          </div>
        </div>

        {/* Pending Email Confirmation Notice */}
        {pendingEmailNotice && (
          <div className="p-4 rounded-xl bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 flex items-start gap-3 text-[13px] text-teal-800 dark:text-teal-200">
            <CheckCircle2 size={18} className="shrink-0 mt-0.5 text-[#159A9C]" />
            <div className="space-y-1">
              <p className="font-semibold">Email Verification Required</p>
              <p>{pendingEmailNotice}</p>
            </div>
          </div>
        )}

        {/* Submit */}
        <div className="pt-4 border-t border-[#E2E8F0] dark:border-slate-700 space-y-3">
          <Button
            type="submit"
            variant="teal"
            size="lg"
            loading={isSubmitting}
            className="w-full"
          >
            <span>
              {isSubmitting
                ? 'Creating Candidate Account...'
                : provisioningAuthUserId
                  ? 'Complete Registration'
                  : 'Create Account & Open Dashboard'}
            </span>
            {!isSubmitting && <ArrowRight size={16} />}
          </Button>

          <div className="text-center">
            <button
              type="button"
              onClick={onSwitchToLogin}
              className="text-[13px] text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white transition-colors"
            >
              Already have an account or exam slip?{' '}
              <span className="text-[#159A9C] font-semibold hover:underline">Sign in here</span>
            </button>
          </div>
        </div>
      </form>
    </Card>
  );
}
