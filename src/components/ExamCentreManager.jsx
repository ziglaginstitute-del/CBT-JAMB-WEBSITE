import React, { useState, useMemo } from 'react';
import {
  Building2, Plus, Trash2, Users, CheckCircle2, Monitor,
  UserCheck, UserX, Search, Sparkles
} from 'lucide-react';
import {
  getExamCentres, addExamCentre, deleteExamCentre,
  allocateSeatsForCentre, markCandidateAttendance
} from '../utils/centreStorage';
import { setCandidateAttendanceViaRpc } from '../services/supabaseService';
import { getCandidates } from '../utils/storage';
import { logAdminAction } from '../utils/auditLog';
import { Card, StatusBadge, EmptyState, Button } from './ui';

export default function ExamCentreManager() {
  const [centres, setCentres] = useState(() => getExamCentres());
  const [candidates, setCandidates] = useState(() => getCandidates());
  const [selectedCentreId, setSelectedCentreId] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCandIds, setSelectedCandIds] = useState([]);
  const [toastMsg, setToastMsg] = useState('');

  // Create centre form
  const [isAdding, setIsAdding] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [capacity, setCapacity] = useState(60);
  const [supervisor, setSupervisor] = useState('');
  const [location, setLocation] = useState('');

  const reloadData = () => {
    setCentres(getExamCentres());
    setCandidates(getCandidates());
  };

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3000);
  };

  const handleCreateCentre = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    const created = addExamCentre({ name, code, capacity, supervisor, location });
    logAdminAction({
      action: 'create_exam_centre',
      target: created.name,
      details: `Capacity ${created.capacity} seats`
    });
    setName('');
    setCode('');
    setCapacity(60);
    setSupervisor('');
    setLocation('');
    setIsAdding(false);
    reloadData();
    showToast(`Examination centre "${created.name}" added.`);
  };

  const handleDeleteCentre = (ctr) => {
    if (!window.confirm(`Remove examination centre "${ctr.name}"?`)) return;
    deleteExamCentre(ctr.id);
    logAdminAction({ action: 'delete_exam_centre', target: ctr.name, details: 'Removed centre record' });
    if (selectedCentreId === ctr.id) setSelectedCentreId('all');
    reloadData();
    showToast(`Removed centre "${ctr.name}".`);
  };

  const handleAllocateSeats = (centre) => {
    if (selectedCandIds.length === 0) return;
    const count = allocateSeatsForCentre(centre, selectedCandIds);
    logAdminAction({
      action: 'allocate_centre_seats',
      target: centre.name,
      details: `Allocated ${count} seat(s)`
    });
    setSelectedCandIds([]);
    reloadData();
    showToast(`Allocated ${count} computer seat(s) in ${centre.name}.`);
  };

  const handleAttendance = async (candId, status) => {
    markCandidateAttendance(candId, status);
    const rpcRes = await setCandidateAttendanceViaRpc(candId, status);
    if (!rpcRes.success && rpcRes.error?.code !== '42883' && rpcRes.error?.code !== 'PGRST202') {
      showToast(rpcRes.error?.message || 'Could not sync attendance to server.');
    }
    logAdminAction({
      action: 'mark_attendance',
      target: candId,
      details: `Marked ${status}`
    });
    reloadData();
  };

  const centreStats = useMemo(() => {
    return centres.map((ctr) => {
      const assigned = candidates.filter((c) => c.center === ctr.name || c.centreId === ctr.id);
      const checkedIn = assigned.filter((c) => c.attendanceStatus === 'Checked-In').length;
      const inProgress = assigned.filter((c) => c.status === 'In Progress').length;
      const completed = assigned.filter((c) => c.status === 'Completed').length;
      const scored = assigned.filter((c) => c.examResult?.totalScore !== undefined);
      const avgScore = scored.length > 0
        ? Math.round(scored.reduce((s, c) => s + (c.examResult.totalScore || 0), 0) / scored.length)
        : null;
      return { ...ctr, assignedCount: assigned.length, checkedIn, inProgress, completed, avgScore };
    });
  }, [centres, candidates]);

  const activeCentre = centres.find((c) => c.id === selectedCentreId) || null;
  const q = searchQuery.trim().toLowerCase();

  const filteredCandidates = candidates.filter((c) => {
    const matchCentre = !activeCentre || c.center === activeCentre.name || c.centreId === activeCentre.id;
    const matchSearch =
      !q ||
      (c.fullName || '').toLowerCase().includes(q) ||
      (c.username || '').toLowerCase().includes(q) ||
      (c.center || '').toLowerCase().includes(q) ||
      (c.seatNumber || '').toLowerCase().includes(q);
    return matchCentre && matchSearch;
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#159A9C] text-white px-4 py-2.5 rounded-xl shadow-xl text-xs font-semibold flex items-center gap-2">
          <Sparkles size={15} />
          <span>{toastMsg}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0] dark:border-slate-800">
        <div>
          <h1 className="text-[22px] sm:text-[26px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
            Examination Centre Management
          </h1>
          <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Manage physical CBT centres, computer seat allocations, candidate attendance, and centre-level reporting.
          </p>
        </div>
        <Button type="button" variant="primary" size="sm" onClick={() => setIsAdding((v) => !v)}>
          <Plus size={15} />
          <span>{isAdding ? 'Close Form' : 'Add Exam Centre'}</span>
        </Button>
      </div>

      {/* Add Centre Form */}
      {isAdding && (
        <Card>
          <form onSubmit={handleCreateCentre} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">Centre Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Main CBT Hall A"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">Code</label>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="e.g. CTR-01"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">PC Capacity</label>
              <input
                type="number"
                min="1"
                max="1000"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">Supervisor</label>
              <input
                type="text"
                value={supervisor}
                onChange={(e) => setSupervisor(e.target.value)}
                placeholder="e.g. Mr. Adeyemi"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
            </div>
            <Button type="submit" variant="teal" size="md">
              Save Centre
            </Button>
          </form>
        </Card>
      )}

      {/* Centre Cards */}
      {centreStats.length === 0 ? (
        <Card>
          <EmptyState
            icon={Building2}
            title="No examination centres configured yet"
            description="Add an examination centre above to allocate computer seats and track candidate attendance."
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {centreStats.map((ctr) => (
            <Card key={ctr.id} className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#102A43]/10 text-[#102A43] dark:bg-teal-950/60 dark:text-teal-300">
                      {ctr.code}
                    </span>
                    <span className="text-[11px] text-[#64748B] dark:text-slate-400">
                      {ctr.assignedCount}/{ctr.capacity} Seats
                    </span>
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#172B4D] dark:text-white mt-1">{ctr.name}</h3>
                  {ctr.supervisor && (
                    <p className="text-[12px] text-[#64748B] dark:text-slate-400">Supervisor: {ctr.supervisor}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteCentre(ctr)}
                  className="p-1.5 text-[#64748B] hover:text-[#DC2626] rounded-lg transition-colors"
                  title="Remove centre"
                >
                  <Trash2 size={14} />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center text-[11px] pt-2 border-t border-[#E2E8F0] dark:border-slate-800">
                <div className="p-2 rounded-lg bg-[#F8FAFC] dark:bg-slate-900">
                  <div className="font-mono font-bold text-[#159A9C]">{ctr.checkedIn}</div>
                  <div className="text-[#64748B]">Checked In</div>
                </div>
                <div className="p-2 rounded-lg bg-[#F8FAFC] dark:bg-slate-900">
                  <div className="font-mono font-bold text-[#D97706]">{ctr.inProgress}</div>
                  <div className="text-[#64748B]">In Session</div>
                </div>
                <div className="p-2 rounded-lg bg-[#F8FAFC] dark:bg-slate-900">
                  <div className="font-mono font-bold text-[#16A34A]">{ctr.completed}</div>
                  <div className="text-[#64748B]">Completed</div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 text-[12px]">
                <span className="text-[#64748B] dark:text-slate-400">
                  Avg Score: <strong className="font-mono text-[#172B4D] dark:text-white">{ctr.avgScore !== null ? ctr.avgScore : '—'}</strong>
                </span>
                {selectedCandIds.length > 0 && (
                  <Button type="button" variant="teal" size="sm" onClick={() => handleAllocateSeats(ctr)}>
                    <Monitor size={13} />
                    <span>Assign {selectedCandIds.length} Seats</span>
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Attendance & Seat Roster */}
      <Card padding="p-0" className="overflow-hidden">
        <div className="p-4 border-b border-[#E2E8F0] dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users size={16} className="text-[#159A9C]" />
            <h2 className="text-[15px] font-semibold text-[#172B4D] dark:text-white">
              Seat Allocation &amp; Attendance Roster ({filteredCandidates.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedCentreId}
              onChange={(e) => setSelectedCentreId(e.target.value)}
              className="px-3 py-1.5 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
            >
              <option value="all">All Centres</option>
              {centres.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>

            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#64748B]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search candidate or seat..."
                className="pl-8 pr-3 py-1.5 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/60 text-[11px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                <th className="py-3 px-4 w-8">Sel</th>
                <th className="py-3 px-4">Candidate</th>
                <th className="py-3 px-4">Centre</th>
                <th className="py-3 px-4">Seat / PC</th>
                <th className="py-3 px-4">Exam Status</th>
                <th className="py-3 px-4">Attendance</th>
                <th className="py-3 px-4 text-right">Check-In</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
              {filteredCandidates.map((c) => {
                const isChecked = selectedCandIds.includes(c.id);
                const att = c.attendanceStatus || 'Not Checked In';
                return (
                  <tr key={c.id} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() =>
                          setSelectedCandIds((prev) =>
                            prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                          )
                        }
                        className="w-4 h-4 rounded border-[#CBD5E1]"
                      />
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-[#172B4D] dark:text-white">{c.fullName}</div>
                      <div className="text-[11px] font-mono text-[#64748B]">{c.username}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-[#172B4D] dark:text-slate-300">{c.center || 'Unassigned'}</td>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-[#102A43] dark:text-teal-300">
                      {c.seatNumber || '—'}
                    </td>
                    <td className="py-3 px-4">
                      <StatusBadge variant={c.status === 'Completed' ? 'success' : c.status === 'In Progress' ? 'warning' : 'neutral'}>
                        {c.status || 'Pending'}
                      </StatusBadge>
                    </td>
                    <td className="py-3 px-4">
                      <StatusBadge variant={att === 'Checked-In' ? 'teal' : att === 'Absent' ? 'error' : 'neutral'}>
                        {att}
                      </StatusBadge>
                    </td>
                    <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleAttendance(c.id, 'Checked-In')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#16A34A]/10 hover:bg-[#16A34A] text-[#16A34A] hover:text-white text-xs font-semibold transition-colors"
                      >
                        <UserCheck size={12} />
                        <span>Present</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAttendance(c.id, 'Absent')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#DC2626]/10 hover:bg-[#DC2626] text-[#DC2626] hover:text-white text-xs font-semibold transition-colors"
                      >
                        <UserX size={12} />
                        <span>Absent</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
