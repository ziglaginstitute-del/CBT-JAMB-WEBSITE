import React, { useState } from 'react';
import {
  Key, Mail, Users, Plus, Copy, Ban, CheckCircle2, PauseCircle,
  Link2, RefreshCw, Sparkles, GraduationCap
} from 'lucide-react';
import {
  getInstitutionClasses, addInstitutionClass,
  getInstitutionSessions, addInstitutionSession,
  getSchoolRegistrationCodes, createSchoolRegistrationCode, revokeSchoolRegistrationCode,
  getCandidateInvitations, createCandidateInvitation, revokeCandidateInvitation,
  getEnrolmentsForInstitution, updateEnrolmentStatus
} from '../services/enrolmentService';
import { getActiveInstitution } from '../services/tenantService';
import { getCandidates } from '../utils/storage';
import { Card, StatusBadge, Button } from './ui';

export default function SchoolEnrolmentPanel({ onRefreshCandidates }) {
  const activeInst = getActiveInstitution();
  const institutionId = activeInst?.institutionId || 'local-default';
  const institutionName = activeInst?.name || 'PrepCBT Partner School';

  const [subTab, setSubTab] = useState('codes'); // 'codes' | 'invites' | 'enrolments'
  const [classes, setClasses] = useState(() => getInstitutionClasses(institutionId));
  const [sessions, setSessions] = useState(() => getInstitutionSessions(institutionId));
  const [codes, setCodes] = useState(() => getSchoolRegistrationCodes(institutionId));
  const [invites, setInvites] = useState(() => getCandidateInvitations(institutionId));
  const [enrolments, setEnrolments] = useState(() => getEnrolmentsForInstitution(institutionId));
  const [toast, setToast] = useState('');

  // Code form
  const [codeMode, setCodeMode] = useState('open_code');
  const [codeClass, setCodeClass] = useState('');
  const [codeSession, setCodeSession] = useState('');
  const [codeMaxUses, setCodeMaxUses] = useState(100);
  const [codeExpiryDays, setCodeExpiryDays] = useState(30);

  // Class / Session quick add
  const [newClass, setNewClass] = useState('');
  const [newSession, setNewSession] = useState('');

  // Invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteCandId, setInviteCandId] = useState('');
  const [lastInviteLink, setLastInviteLink] = useState('');

  const candidates = getCandidates();

  const reloadAll = () => {
    setClasses(getInstitutionClasses(institutionId));
    setSessions(getInstitutionSessions(institutionId));
    setCodes(getSchoolRegistrationCodes(institutionId));
    setInvites(getCandidateInvitations(institutionId));
    setEnrolments(getEnrolmentsForInstitution(institutionId));
    onRefreshCandidates?.();
  };

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  };

  const handleCreateCode = async (e) => {
    e.preventDefault();
    const created = await createSchoolRegistrationCode({
      institutionId,
      institutionName,
      mode: codeMode,
      className: codeClass,
      sessionName: codeSession,
      maxUses: codeMaxUses,
      expiresInDays: codeExpiryDays
    });
    reloadAll();
    showToast(`Generated school code ${created.code}`);
  };

  const handleCreateInvite = async (e) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    const cand = candidates.find((c) => c.id === inviteCandId) || null;
    const res = await createCandidateInvitation({
      institutionId,
      institutionName,
      candidateId: cand?.id || null,
      candidateName: cand?.fullName || '',
      email: inviteEmail,
      expiresInDays: 7
    });
    setLastInviteLink(res.inviteUrl);
    setInviteEmail('');
    setInviteCandId('');
    reloadAll();
    showToast('Single-use hashed invitation created! Copy the link below to send.');
  };

  const copyText = (text, label) => {
    navigator.clipboard?.writeText(text);
    showToast(`Copied ${label} to clipboard.`);
  };

  return (
    <Card className="space-y-5 border-l-4 border-l-[#102A43] dark:border-l-[#159A9C]">
      {toast && (
        <div className="p-2.5 rounded-lg bg-[#16A34A]/10 border border-[#16A34A]/25 text-[#16A34A] dark:text-emerald-300 text-xs font-semibold flex items-center gap-2">
          <Sparkles size={14} />
          <span>{toast}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E2E8F0] dark:border-slate-800">
        <div>
          <h3 className="text-[16px] font-bold text-[#102A43] dark:text-white flex items-center gap-2">
            <GraduationCap size={18} className="text-[#159A9C]" />
            <span>School Enrolments, Invitations &amp; Registration Codes</span>
          </h3>
          <p className="text-xs text-[#64748B] dark:text-slate-400">
            Active School: <strong className="text-[#102A43] dark:text-teal-300">{institutionName}</strong>
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {[
            { id: 'codes', label: `School Codes (${codes.length})`, icon: Key },
            { id: 'invites', label: `Invitations (${invites.length})`, icon: Mail },
            { id: 'enrolments', label: `Enrolments (${enrolments.length})`, icon: Users }
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                    : 'bg-[#F8FAFC] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 border border-[#E2E8F0] dark:border-slate-700'
                }`}
              >
                <Icon size={13} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: SCHOOL REGISTRATION CODES */}
      {subTab === 'codes' && (
        <div className="space-y-4">
          {/* Quick Class & Session Builders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-[#F8FAFC] dark:bg-slate-900/60 border border-[#E2E8F0] dark:border-slate-800">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newClass}
                onChange={(e) => setNewClass(e.target.value)}
                placeholder="Add class (e.g. SS3 Science)"
                className="flex-1 px-2.5 py-1.5 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (!newClass.trim()) return;
                  addInstitutionClass(institutionId, newClass);
                  setNewClass('');
                  reloadAll();
                }}
              >
                <Plus size={13} /> Class
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newSession}
                onChange={(e) => setNewSession(e.target.value)}
                placeholder="Add session (e.g. 2026/2027)"
                className="flex-1 px-2.5 py-1.5 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (!newSession.trim()) return;
                  addInstitutionSession(institutionId, newSession);
                  setNewSession('');
                  reloadAll();
                }}
              >
                <Plus size={13} /> Session
              </Button>
            </div>
          </div>

          <form onSubmit={handleCreateCode} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Mode</label>
              <select
                value={codeMode}
                onChange={(e) => setCodeMode(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              >
                <option value="open_code">Open Code</option>
                <option value="roster_restricted">Roster-Restricted</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Class (Optional)</label>
              <select
                value={codeClass}
                onChange={(e) => setCodeClass(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              >
                <option value="">All Classes</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.name}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Session (Optional)</label>
              <select
                value={codeSession}
                onChange={(e) => setCodeSession(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              >
                <option value="">Current Session</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.name}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Max Uses</label>
              <input
                type="number"
                min="1"
                value={codeMaxUses}
                onChange={(e) => setCodeMaxUses(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Valid (Days)</label>
              <input
                type="number"
                min="1"
                value={codeExpiryDays}
                onChange={(e) => setCodeExpiryDays(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white font-mono"
              />
            </div>
            <Button type="submit" variant="teal" size="md">
              Generate Code
            </Button>
          </form>

          {codes.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-slate-800 text-[#64748B] uppercase text-[10px]">
                    <th className="py-2 px-3">Code</th>
                    <th className="py-2 px-3">Mode</th>
                    <th className="py-2 px-3">Class / Session</th>
                    <th className="py-2 px-3">Usage</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                  {codes.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#102A43] dark:text-teal-300">{c.code}</td>
                      <td className="py-2.5 px-3">{c.mode === 'roster_restricted' ? 'Roster-Restricted' : 'Open Code'}</td>
                      <td className="py-2.5 px-3 text-[#64748B]">{[c.className, c.sessionName].filter(Boolean).join(' • ') || 'Any'}</td>
                      <td className="py-2.5 px-3 font-mono">{c.usedCount} / {c.maxUses}</td>
                      <td className="py-2.5 px-3">
                        <StatusBadge variant={c.status === 'active' ? 'success' : 'error'}>{c.status}</StatusBadge>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-2">
                        <button type="button" onClick={() => copyText(c.code, 'school code')} className="text-[#159A9C] hover:underline font-semibold">
                          Copy
                        </button>
                        {c.status === 'active' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await revokeSchoolRegistrationCode(c.id);
                              reloadAll();
                            }}
                            className="text-[#DC2626] hover:underline font-semibold"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: INVITATIONS */}
      {subTab === 'invites' && (
        <div className="space-y-4">
          <form onSubmit={handleCreateInvite} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Student Email *</label>
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="student@gmail.com"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Link Roster Candidate (Optional)</label>
              <select
                value={inviteCandId}
                onChange={(e) => setInviteCandId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              >
                <option value="">New Student Invitation</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>{c.fullName} ({c.username})</option>
                ))}
              </select>
            </div>
            <Button type="submit" variant="primary" size="md">
              <Link2 size={14} />
              <span>Generate Single-Use Invite</span>
            </Button>
          </form>

          {lastInviteLink && (
            <div className="p-3 rounded-xl bg-[#159A9C]/10 border border-[#159A9C]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <span className="font-mono text-[#102A43] dark:text-teal-300 truncate">{lastInviteLink}</span>
              <Button type="button" size="sm" variant="teal" onClick={() => copyText(lastInviteLink, 'invitation link')}>
                <Copy size={12} /> Copy Invite Link
              </Button>
            </div>
          )}

          {invites.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-slate-800 text-[#64748B] uppercase text-[10px]">
                    <th className="py-2 px-3">Email</th>
                    <th className="py-2 px-3">Candidate</th>
                    <th className="py-2 px-3">Expires</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                  {invites.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-2.5 px-3 font-medium">{inv.email}</td>
                      <td className="py-2.5 px-3 text-[#64748B]">{inv.candidateName || 'Unlinked'}</td>
                      <td className="py-2.5 px-3 font-mono">{new Date(inv.expiresAt).toLocaleDateString()}</td>
                      <td className="py-2.5 px-3">
                        <StatusBadge variant={inv.status === 'accepted' ? 'success' : inv.status === 'pending' ? 'warning' : 'error'}>
                          {inv.status}
                        </StatusBadge>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-2">
                        {inv.status === 'pending' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await revokeCandidateInvitation(inv.id);
                              reloadAll();
                            }}
                            className="text-[#DC2626] hover:underline font-semibold"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ENROLMENT LIFECYCLE */}
      {subTab === 'enrolments' && (
        <div className="overflow-x-auto">
          {enrolments.length === 0 ? (
            <p className="text-xs text-[#64748B] py-4 text-center">No school enrolments recorded yet.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] dark:border-slate-800 text-[#64748B] uppercase text-[10px]">
                  <th className="py-2 px-3">Candidate</th>
                  <th className="py-2 px-3">Class / Session</th>
                  <th className="py-2 px-3">Source</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3 text-right">Lifecycle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                {enrolments.map((e) => {
                  const cand = candidates.find((c) => c.id === e.candidateId);
                  return (
                    <tr key={e.id}>
                      <td className="py-2.5 px-3 font-semibold">{cand?.fullName || e.candidateId}</td>
                      <td className="py-2.5 px-3 text-[#64748B]">{[e.className, e.sessionName].filter(Boolean).join(' • ') || '—'}</td>
                      <td className="py-2.5 px-3 font-mono">{e.registrationSource}</td>
                      <td className="py-2.5 px-3">
                        <StatusBadge variant={e.status === 'active' ? 'success' : e.status === 'suspended' ? 'error' : 'warning'}>
                          {e.status}
                        </StatusBadge>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-2">
                        {e.status !== 'active' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await updateEnrolmentStatus(e.id, 'active');
                              reloadAll();
                            }}
                            className="text-[#16A34A] hover:underline font-semibold"
                          >
                            Activate
                          </button>
                        )}
                        {e.status === 'active' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await updateEnrolmentStatus(e.id, 'suspended');
                              reloadAll();
                            }}
                            className="text-[#D97706] hover:underline font-semibold"
                          >
                            Suspend
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </Card>
  );
}
