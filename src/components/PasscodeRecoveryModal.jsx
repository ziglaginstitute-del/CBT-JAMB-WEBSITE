import React, { useState, useEffect } from 'react';
import {
  Mail, Key, ShieldCheck, CheckCircle2, AlertCircle,
  Eye, EyeOff, ArrowRight, User, Building2, Lock
} from 'lucide-react';
import {
  requestEmailPasscodeRecovery,
  requestUsernameRecoveryGuidance,
  verifyPasscodeRecoveryToken,
  completeTokenPasscodeRecovery,
  completeSupabaseEmailRecoveryPassword
} from '../services/supabaseService';
import { isStrongPassword } from '../utils/storage';
import { Button, Input, Modal, StatusBadge } from './ui';

export default function PasscodeRecoveryModal({
  isOpen,
  onClose,
  initialAccountType = 'independent', // 'independent' | 'school'
  initialMode = 'email', // 'email' | 'token' | 'email-reset'
  initialToken = '',
  onRecoveryComplete
}) {
  const [accountType, setAccountType] = useState(initialAccountType);
  const [method, setMethod] = useState(initialMode); // 'email' | 'token' | 'email-reset'
  const [emailInput, setEmailInput] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [tokenInput, setTokenInput] = useState(initialToken);
  const [verifiedTokenData, setVerifiedTokenData] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [completedAccountType, setCompletedAccountType] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setAccountType(initialAccountType);
    setMethod(initialMode);
    setTokenInput(initialToken || '');
    setVerifiedTokenData(null);
    setNewPassword('');
    setConfirmPassword('');
    setErrorMsg('');
    setInfoMsg('');
    setCompletedAccountType(null);

    if (initialMode === 'token' && initialToken) {
      handleVerifyToken(initialToken);
    }
  }, [isOpen, initialAccountType, initialMode, initialToken]);

  const handleRequestEmail = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    const clean = emailInput.trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      setErrorMsg('Please enter a valid registered email address.');
      return;
    }
    setIsSubmitting(true);
    const res = await requestEmailPasscodeRecovery({
      email: clean,
      accountType,
      redirectTo: window.location.origin
    });
    setIsSubmitting(false);
    if (!res.success) {
      setErrorMsg(res.error || 'Unable to process recovery request.');
      return;
    }
    setInfoMsg(res.message);
  };

  const handleRequestGuidance = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    const clean = usernameInput.trim().toLowerCase();
    if (!clean) {
      setErrorMsg('Please enter your username.');
      return;
    }
    setIsSubmitting(true);
    const res = await requestUsernameRecoveryGuidance({ username: clean, accountType });
    setIsSubmitting(false);
    if (!res.success) {
      setErrorMsg(res.error || 'Unable to process guidance request.');
      return;
    }
    setInfoMsg(res.message);
  };

  const handleVerifyToken = async (overrideToken = null) => {
    const raw = String(overrideToken ?? tokenInput).trim();
    setErrorMsg('');
    setInfoMsg('');
    if (!raw) {
      setErrorMsg('Please enter the recovery token issued by your administrator.');
      return;
    }
    setIsSubmitting(true);
    const res = await verifyPasscodeRecoveryToken(raw);
    setIsSubmitting(false);
    if (!res.valid) {
      setVerifiedTokenData(null);
      setErrorMsg(res.error || 'Invalid or expired recovery token.');
      return;
    }
    setVerifiedTokenData(res);
    setAccountType(res.candidateType === 'institutional' ? 'school' : 'independent');
  };

  const handleSetNewPassword = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    if (!isStrongPassword(newPassword)) {
      setErrorMsg('Passcode must be at least 8 characters and include letters, numbers, and special characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('Passcodes do not match. Please re-enter carefully.');
      return;
    }

    setIsSubmitting(true);
    if (method === 'email-reset') {
      const res = await completeSupabaseEmailRecoveryPassword(newPassword);
      setIsSubmitting(false);
      if (!res.success) {
        setErrorMsg(res.error || 'Could not update your passcode.');
        return;
      }
      setCompletedAccountType(accountType);
      setInfoMsg('Your passcode has been updated. Please sign in with your new passcode.');
      return;
    }

    const res = await completeTokenPasscodeRecovery({
      token: tokenInput.trim(),
      newPassword
    });
    setIsSubmitting(false);
    if (!res.success) {
      setErrorMsg(res.error || 'Could not complete passcode recovery.');
      return;
    }
    const resolvedSegment = res.candidateType === 'institutional' ? 'school' : 'independent';
    setCompletedAccountType(resolvedSegment);
    setInfoMsg('Passcode updated successfully. Your candidate ID, enrolment, and exam history remain intact.');
  };

  const handleFinish = () => {
    const targetSegment = completedAccountType || accountType;
    if (onRecoveryComplete) {
      onRecoveryComplete(targetSegment);
    }
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Passcode Recovery"
      description="Securely reset your PrepCBT access passcode"
      size="md"
    >
      <div className="space-y-4">
        {completedAccountType ? (
          <div className="space-y-4 text-center py-2">
            <div className="w-12 h-12 rounded-full bg-teal-50 dark:bg-teal-900/30 text-[#159A9C] flex items-center justify-center mx-auto">
              <CheckCircle2 size={26} />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                Passcode Updated Successfully
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-300">{infoMsg}</p>
            </div>
            <Button type="button" variant="primary" className="w-full" onClick={handleFinish}>
              <span>
                Return to {completedAccountType === 'school' ? 'School Candidate' : 'Independent Candidate'} Login
              </span>
              <ArrowRight size={15} />
            </Button>
          </div>
        ) : (
          <>
            {method !== 'email-reset' && (
              <>
                {/* Account Type Selector */}
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#F1F5F9] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => {
                      setAccountType('independent');
                      setErrorMsg('');
                      setInfoMsg('');
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-md text-xs font-semibold transition-all ${
                      accountType === 'independent'
                        ? 'bg-[#102A43] text-white shadow-sm'
                        : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43]'
                    }`}
                  >
                    <User size={13} />
                    <span>Independent</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountType('school');
                      setErrorMsg('');
                      setInfoMsg('');
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-md text-xs font-semibold transition-all ${
                      accountType === 'school'
                        ? 'bg-[#F28C28] text-white shadow-sm'
                        : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43]'
                    }`}
                  >
                    <Building2 size={13} />
                    <span>School Candidate</span>
                  </button>
                </div>

                {/* Method Selector */}
                <div className="flex gap-2 border-b border-[#E2E8F0] dark:border-slate-700 pb-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMethod('email');
                      setErrorMsg('');
                      setInfoMsg('');
                    }}
                    className={`text-xs font-semibold px-3 py-1.5 rounded-md transition-colors ${
                      method === 'email'
                        ? 'bg-[#159A9C]/10 text-[#159A9C]'
                        : 'text-[#64748B] hover:text-[#102A43]'
                    }`}
                  >
                    Recover via Email
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMethod('token');
                      setErrorMsg('');
                      setInfoMsg('');
                    }}
                    className={`text-xs font-semibold px-3 py-1.5 rounded-md transition-colors ${
                      method === 'token'
                        ? 'bg-[#159A9C]/10 text-[#159A9C]'
                        : 'text-[#64748B] hover:text-[#102A43]'
                    }`}
                  >
                    Admin-Assisted Token
                  </button>
                </div>
              </>
            )}

            {errorMsg && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {infoMsg && (
              <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 flex items-start gap-2 text-xs text-teal-800 dark:text-teal-200">
                <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-[#159A9C]" />
                <span>{infoMsg}</span>
              </div>
            )}

            {/* Mode 1: Email Recovery */}
            {method === 'email' && (
              <form onSubmit={handleRequestEmail} className="space-y-3">
                <p className="text-xs text-[#64748B] dark:text-slate-400">
                  Enter the verified email address registered on your {accountType === 'school' ? 'School' : 'Independent'} candidate account.
                </p>
                <Input
                  label="Registered Email Address"
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="candidate@example.com"
                  leftIcon={Mail}
                />
                <div className="flex justify-end gap-2 pt-1">
                  <Button type="button" variant="secondary" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" loading={isSubmitting}>
                    Send Recovery Link
                  </Button>
                </div>
              </form>
            )}

            {/* Mode 2: Admin-Assisted Recovery (No Email) */}
            {method === 'token' && !verifiedTokenData && (
              <div className="space-y-4">
                <form onSubmit={handleRequestGuidance} className="space-y-2.5 p-3 rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700">
                  <p className="text-xs font-semibold text-[#102A43] dark:text-slate-200">
                    Need a recovery token?
                  </p>
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <Input
                        type="text"
                        value={usernameInput}
                        onChange={(e) => setUsernameInput(e.target.value)}
                        placeholder="Enter your username"
                        leftIcon={User}
                      />
                    </div>
                    <Button type="submit" variant="secondary" size="sm" loading={isSubmitting}>
                      Get Instructions
                    </Button>
                  </div>
                </form>

                <div className="space-y-2.5">
                  <Input
                    label="Administrator Recovery Token"
                    type="text"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Paste single-use recovery token"
                    leftIcon={Key}
                    inputClassName="font-mono text-xs"
                  />
                  <div className="flex justify-end gap-2 pt-1">
                    <Button type="button" variant="secondary" onClick={onClose}>
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      loading={isSubmitting}
                      onClick={() => handleVerifyToken()}
                    >
                      Verify Token
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Mode 3: Set New Passcode (after Email Recovery Link OR Verified Admin Token) */}
            {(method === 'email-reset' || (method === 'token' && verifiedTokenData)) && (
              <form onSubmit={handleSetNewPassword} className="space-y-3">
                {verifiedTokenData && (
                  <div className="p-3 rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#102A43] dark:text-white">
                        {verifiedTokenData.fullName}
                      </span>
                      <StatusBadge variant="teal" showIcon={false}>
                        {verifiedTokenData.candidateType === 'institutional' ? 'School Candidate' : 'Independent'}
                      </StatusBadge>
                    </div>
                    <div className="text-[#64748B] dark:text-slate-400 font-mono">
                      Username: {verifiedTokenData.username}
                      {verifiedTokenData.institutionName ? ` • ${verifiedTokenData.institutionName}` : ''}
                    </div>
                  </div>
                )}

                {method === 'email-reset' && (
                  <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 text-xs text-teal-800 dark:text-teal-200 flex items-center gap-2">
                    <ShieldCheck size={16} className="shrink-0 text-[#159A9C]" />
                    <span>Email recovery session verified. Choose a strong new passcode below.</span>
                  </div>
                )}

                <Input
                  label="New Passcode"
                  required
                  type={showNewPw ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min. 8 chars (letters, numbers & symbols)"
                  leftIcon={Lock}
                  helperText="At least 8 characters with letters, numbers, and special characters."
                  rightElement={
                    <button
                      type="button"
                      onClick={() => setShowNewPw((prev) => !prev)}
                      className="text-xs font-medium text-[#64748B] hover:text-[#102A43] px-1.5"
                    >
                      {showNewPw ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  }
                />

                <Input
                  label="Confirm New Passcode"
                  required
                  type={showNewPw ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new passcode"
                  leftIcon={Lock}
                />

                <div className="flex justify-end gap-2 pt-1">
                  <Button type="button" variant="secondary" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" loading={isSubmitting}>
                    Save New Passcode
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
