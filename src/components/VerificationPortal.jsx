import React, { useState } from 'react';
import {
  QrCode, Search, CheckCircle2, XCircle, Clock, ShieldCheck, Lock
} from 'lucide-react';
import {
  verifyCredentialOrReference,
  getVerificationHistory
} from '../utils/verification';
import { logAdminAction } from '../utils/auditLog';
import { Card, StatusBadge, EmptyState, Button } from './ui';

export default function VerificationPortal() {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [history, setHistory] = useState(() => getVerificationHistory());

  const handleVerify = (e) => {
    e.preventDefault();
    if (!query.trim()) return;
    const res = verifyCredentialOrReference(query);
    setResult(res);
    logAdminAction({
      action: 'verify_result_reference',
      target: query.trim(),
      details: res.found ? `Matched ${res.candidate.username}` : 'Not found'
    });
    setHistory(getVerificationHistory());
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="pb-4 border-b border-[#E2E8F0] dark:border-slate-800">
        <h1 className="text-[22px] sm:text-[26px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
          Institution Verification Portal
        </h1>
        <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
          Verify candidate registration and official examination result authenticity using a username or result reference code (<code className="font-mono text-[#102A43] dark:text-teal-300">PCBT-XXXXXXX</code>).
        </p>
      </div>

      {/* Verification Lookup Card */}
      <Card>
        <form onSubmit={handleVerify} className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#64748B]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Enter Candidate Username or Verification Ref (e.g. PCBT-4F9K2A1)"
              className="w-full pl-10 pr-4 py-2.5 rounded-lg text-sm border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white font-mono focus:outline-none focus:border-[#159A9C]"
            />
          </div>
          <Button type="submit" variant="primary" size="md">
            <QrCode size={15} />
            <span>Verify Record</span>
          </Button>
        </form>

        {result && (
          <div className="mt-5 pt-5 border-t border-[#E2E8F0] dark:border-slate-800">
            {!result.found ? (
              <div className="p-4 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] dark:text-rose-300 text-sm flex items-center gap-2.5">
                <XCircle size={18} className="shrink-0" />
                <span>{result.reason}</span>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-slate-900/70 border border-[#E2E8F0] dark:border-slate-700 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 size={18} className="text-[#16A34A]" />
                    <span className="font-semibold text-[#102A43] dark:text-white text-sm">
                      Authentic PrepCBT Record Found
                    </span>
                  </div>
                  <StatusBadge variant={result.released ? 'success' : 'warning'}>
                    {result.attempt ? (result.released ? 'Official Result Released' : 'Pending Admin Release') : 'Registered (No Submission Yet)'}
                  </StatusBadge>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div>
                    <span className="text-[#64748B] block">Candidate Name</span>
                    <strong className="text-[#172B4D] dark:text-white text-sm">{result.candidate.fullName}</strong>
                  </div>
                  <div>
                    <span className="text-[#64748B] block">Username</span>
                    <strong className="font-mono text-[#102A43] dark:text-teal-300 text-sm">{result.candidate.username}</strong>
                  </div>
                  <div>
                    <span className="text-[#64748B] block">Verification Reference</span>
                    <strong className="font-mono text-[#159A9C] text-sm">{result.verificationRef}</strong>
                  </div>
                  <div>
                    <span className="text-[#64748B] block">Verified Score</span>
                    {result.attempt && result.released ? (
                      <strong className="font-mono text-[#16A34A] text-sm">
                        {result.attempt.totalScore} / {result.attempt.maxScore || 400} ({result.attempt.percentage}%)
                      </strong>
                    ) : result.attempt ? (
                      <span className="inline-flex items-center gap-1 text-[#D97706] font-semibold">
                        <Lock size={12} /> Withheld
                      </span>
                    ) : (
                      <span className="text-[#64748B]">—</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Verification History */}
      <Card padding="p-0" className="overflow-hidden">
        <div className="p-4 border-b border-[#E2E8F0] dark:border-slate-800 flex items-center gap-2">
          <Clock size={16} className="text-[#159A9C]" />
          <h2 className="text-[15px] font-semibold text-[#172B4D] dark:text-white">
            Verification History ({history.length})
          </h2>
        </div>

        {history.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={ShieldCheck}
              title="No verification checks recorded yet"
              description="Every lookup performed in the Verification Portal is logged here for institutional audit."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/60 text-[11px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Query</th>
                  <th className="py-3 px-4">Candidate</th>
                  <th className="py-3 px-4">Ref Code</th>
                  <th className="py-3 px-4">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                {history.map((item) => (
                  <tr key={item.id} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono text-xs text-[#64748B] whitespace-nowrap">
                      {new Date(item.timestamp).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#172B4D] dark:text-slate-200">{item.query}</td>
                    <td className="py-3 px-4 text-xs text-[#172B4D] dark:text-slate-300">
                      {item.matched ? `${item.candidateName} (${item.username})` : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#159A9C]">{item.verificationRef || '—'}</td>
                    <td className="py-3 px-4">
                      <StatusBadge variant={item.matched ? 'success' : 'error'}>{item.status}</StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
