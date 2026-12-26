import React, { useState, useMemo } from 'react';
import {
  ShieldCheck, Clock, RefreshCw, WifiOff, Wifi, Eye, Lock,
  Search, Info, FileText, UserCheck
} from 'lucide-react';
import { getExamAuditLogs, getAdminAuditLogs } from '../utils/auditLog';
import { getCandidates } from '../utils/storage';
import { Card, StatusBadge, EmptyState } from './ui';

const EVENT_LABELS = {
  exam_started: { label: 'Exam Started', variant: 'navy' },
  session_restored: { label: 'Browser Refresh / Restored', variant: 'warning' },
  network_offline: { label: 'Connection Lost', variant: 'warning' },
  network_reconnected: { label: 'Reconnected', variant: 'teal' },
  tab_hidden: { label: 'Tab Left / Minimized', variant: 'neutral' },
  tab_returned: { label: 'Tab Returned', variant: 'neutral' },
  exam_submitted: { label: 'Manual Submit', variant: 'success' },
  exam_auto_submitted: { label: 'Auto-Submitted (Time Expired)', variant: 'teal' }
};

export default function AuditIntegrityPanel() {
  const [activeTab, setActiveTab] = useState('integrity'); // 'integrity' | 'exam-events' | 'admin-logs'
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  const candidates = useMemo(() => getCandidates(), [refreshTick]);
  const examLogs = useMemo(() => getExamAuditLogs(), [refreshTick]);
  const adminLogs = useMemo(() => getAdminAuditLogs(), [refreshTick]);

  const submittedAttempts = useMemo(() => {
    const list = [];
    candidates.forEach((c) => {
      const history = Array.isArray(c.examHistory) && c.examHistory.length > 0
        ? c.examHistory
        : (c.examResult?.submittedAt ? [c.examResult] : []);
      history.forEach((att) => {
        if (!att || (!att.submittedAt && att.totalScore === undefined)) return;
        list.push({
          candidateId: c.id,
          fullName: c.fullName,
          username: c.username,
          examTitle: att.scheduledExamTitle || att.examConfig?.scheduledExamTitle || att.examType || 'JAMB UTME',
          submittedAt: att.submittedAt,
          submissionType: att.submissionType || 'manual',
          resultsReleased: att.resultsReleased ?? c.resultsReleased ?? false,
          auditSummary: att.auditSummary || null
        });
      });
    });
    return list.sort((a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0));
  }, [candidates]);

  const q = searchQuery.trim().toLowerCase();

  const filteredAttempts = submittedAttempts.filter((a) =>
    !q ||
    (a.fullName || '').toLowerCase().includes(q) ||
    (a.username || '').toLowerCase().includes(q) ||
    (a.examTitle || '').toLowerCase().includes(q)
  );

  const filteredExamLogs = examLogs.filter((e) =>
    !q ||
    (e.candidateName || '').toLowerCase().includes(q) ||
    (e.username || '').toLowerCase().includes(q) ||
    (e.examTitle || '').toLowerCase().includes(q) ||
    (e.eventType || '').toLowerCase().includes(q)
  );

  const filteredAdminLogs = adminLogs.filter((l) =>
    !q ||
    (l.action || '').toLowerCase().includes(q) ||
    (l.target || '').toLowerCase().includes(q) ||
    (l.details || '').toLowerCase().includes(q)
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0] dark:border-slate-800">
        <div>
          <h1 className="text-[22px] sm:text-[26px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
            Examination Audit & Security
          </h1>
          <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Traceable submission timestamps, session telemetry, reconnection records, and administrative action logs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRefreshTick((t) => t + 1)}
          className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 text-[#172B4D] dark:text-slate-200 hover:bg-[#F8FAFC] dark:hover:bg-slate-700 transition-colors"
        >
          <RefreshCw size={14} />
          <span>Refresh Logs</span>
        </button>
      </div>

      {/* Role & Security Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card padding="p-4" className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#102A43]/10 dark:bg-teal-950/60 text-[#102A43] dark:text-teal-300 flex items-center justify-center shrink-0">
            <Lock size={18} />
          </div>
          <div>
            <p className="text-[13px] font-semibold text-[#172B4D] dark:text-white">Admin Session Isolation</p>
            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
              Protected by session-scoped passcode gate (<code className="font-mono text-[#102A43] dark:text-teal-300">ADMIN_PROTECTED_VIEWS</code>). Candidates cannot access admin routes.
            </p>
          </div>
        </Card>

        <Card padding="p-4" className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#159A9C]/10 text-[#159A9C] flex items-center justify-center shrink-0">
            <UserCheck size={18} />
          </div>
          <div>
            <p className="text-[13px] font-semibold text-[#172B4D] dark:text-white">Recorded Submissions</p>
            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
              {submittedAttempts.length} verified submission(s) • {examLogs.length} session telemetry event(s)
            </p>
          </div>
        </Card>

        <Card padding="p-4" className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#F28C28]/10 text-[#D97706] flex items-center justify-center shrink-0">
            <ShieldCheck size={18} />
          </div>
          <div>
            <p className="text-[13px] font-semibold text-[#172B4D] dark:text-white">Admin Action Trail</p>
            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
              {adminLogs.length} administrative action(s) logged (logins, releases, mock updates).
            </p>
          </div>
        </Card>
      </div>

      {/* Neutral Integrity Policy Notice */}
      <div className="p-3.5 rounded-xl bg-[#102A43]/5 dark:bg-slate-800/70 border border-[#E2E8F0] dark:border-slate-700 flex items-start gap-2.5 text-[12px] text-[#172B4D] dark:text-slate-300">
        <Info size={16} className="text-[#159A9C] shrink-0 mt-0.5" />
        <span>
          <strong>Fairness Policy:</strong> Browser refreshes, brief network drops, or tab switches are recorded as neutral diagnostic telemetry for support and audit review—they are <strong>never</strong> treated as automatic proof of malpractice.
        </span>
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 p-1 rounded-xl border border-[#E2E8F0] dark:border-slate-800 w-fit">
          {[
            { id: 'integrity', label: 'Integrity Report', icon: ShieldCheck },
            { id: 'exam-events', label: 'Exam Event Log', icon: Clock },
            { id: 'admin-logs', label: 'Admin Action Log', icon: FileText }
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                    : 'text-[#64748B] hover:text-[#172B4D] dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Icon size={14} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-72">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by candidate, exam, or action..."
            className="w-full pl-9 pr-3 py-2 rounded-lg text-xs bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 text-[#172B4D] dark:text-slate-100 focus:outline-none focus:border-[#159A9C]"
          />
        </div>
      </div>

      {/* Tab 1: Integrity Report */}
      {activeTab === 'integrity' && (
        <Card padding="p-0" className="overflow-hidden">
          {filteredAttempts.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={ShieldCheck}
                title="No submitted attempts found"
                description="Completed candidate submissions and their session telemetry will appear here."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/60 text-[11px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Candidate</th>
                    <th className="py-3 px-4">Examination</th>
                    <th className="py-3 px-4">Submitted At</th>
                    <th className="py-3 px-4">Mode</th>
                    <th className="py-3 px-4">Refreshes</th>
                    <th className="py-3 px-4">Reconnects</th>
                    <th className="py-3 px-4">Tab Leaves</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                  {filteredAttempts.map((item, idx) => {
                    const summary = item.auditSummary || {};
                    return (
                      <tr key={`${item.candidateId}-${idx}`} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#172B4D] dark:text-white">{item.fullName}</div>
                          <div className="text-[11px] font-mono text-[#64748B] dark:text-slate-400">{item.username}</div>
                        </td>
                        <td className="py-3 px-4 text-[#172B4D] dark:text-slate-300">{item.examTitle}</td>
                        <td className="py-3 px-4 font-mono text-xs text-[#64748B] dark:text-slate-400">
                          {item.submittedAt ? new Date(item.submittedAt).toLocaleString() : '—'}
                        </td>
                        <td className="py-3 px-4">
                          <StatusBadge variant={item.submissionType === 'auto' ? 'teal' : 'success'}>
                            {item.submissionType === 'auto' ? 'Auto-Submitted' : 'Manual'}
                          </StatusBadge>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-[#172B4D] dark:text-slate-300">
                          {summary.refreshCount ?? 0}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-[#172B4D] dark:text-slate-300">
                          {summary.reconnectCount ?? 0}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-[#172B4D] dark:text-slate-300">
                          {summary.tabHiddenCount ?? 0}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Tab 2: Exam Event Log */}
      {activeTab === 'exam-events' && (
        <Card padding="p-0" className="overflow-hidden">
          {filteredExamLogs.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={Clock}
                title="No examination events recorded yet"
                description="Session starts, browser refreshes, reconnections, and submissions will appear here."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/60 text-[11px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Candidate</th>
                    <th className="py-3 px-4">Event</th>
                    <th className="py-3 px-4">Examination</th>
                    <th className="py-3 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                  {filteredExamLogs.map((ev) => {
                    const meta = EVENT_LABELS[ev.eventType] || { label: ev.eventType, variant: 'neutral' };
                    return (
                      <tr key={ev.id} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-mono text-xs text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                          {new Date(ev.timestamp).toLocaleString()}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#172B4D] dark:text-white">{ev.candidateName || 'Candidate'}</div>
                          <div className="text-[11px] font-mono text-[#64748B] dark:text-slate-400">{ev.username}</div>
                        </td>
                        <td className="py-3 px-4">
                          <StatusBadge variant={meta.variant}>{meta.label}</StatusBadge>
                        </td>
                        <td className="py-3 px-4 text-[#172B4D] dark:text-slate-300">{ev.examTitle || '—'}</td>
                        <td className="py-3 px-4 text-xs text-[#64748B] dark:text-slate-400">{ev.details || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Tab 3: Admin Action Log */}
      {activeTab === 'admin-logs' && (
        <Card padding="p-0" className="overflow-hidden">
          {filteredAdminLogs.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={FileText}
                title="No administrative actions logged yet"
                description="Admin logins, session locks, result releases, and mock updates will appear here."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/60 text-[11px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Target</th>
                    <th className="py-3 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                  {filteredAdminLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-mono text-xs text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                        {new Date(log.timestamp).toLocaleString()}
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#172B4D] dark:text-white">{log.actor}</td>
                      <td className="py-3 px-4">
                        <StatusBadge variant="navy">{log.action}</StatusBadge>
                      </td>
                      <td className="py-3 px-4 text-[#172B4D] dark:text-slate-300">{log.target || '—'}</td>
                      <td className="py-3 px-4 text-xs text-[#64748B] dark:text-slate-400">{log.details || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
