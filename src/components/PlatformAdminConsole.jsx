import React, { useState, useEffect } from 'react';
import {
  Globe, Building2, Plus, CheckCircle2, PauseCircle, RefreshCw, ShieldCheck, AlertCircle, UserPlus, Trash2
} from 'lucide-react';
import {
  fetchMyPlatformAdminStatus,
  fetchAllInstitutionsForPlatform,
  updateInstitutionStatus,
  deleteInstitution,
  registerNewInstitution,
  assignInstitutionMemberByEmail
} from '../services/tenantService';
import { logAdminAction } from '../utils/auditLog';
import { Card, StatusBadge, EmptyState, Button, Modal } from './ui';

export default function PlatformAdminConsole() {
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [institutions, setInstitutions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Onboarding form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [instName, setInstName] = useState('');
  const [instCode, setInstCode] = useState('');
  const [contactEmail, setContactEmail] = useState('');

  // Staff / Owner Assignment & Delete confirmation state
  const [assigningInst, setAssigningInst] = useState(null);
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRole, setStaffRole] = useState('owner');
  const [deletingInst, setDeletingInst] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const loadData = async () => {
    setIsLoading(true);
    setErrorMessage('');
    const isPlat = await fetchMyPlatformAdminStatus();
    setIsPlatformAdmin(isPlat);
    if (isPlat) {
      const res = await fetchAllInstitutionsForPlatform();
      if (res.success) {
        setInstitutions(res.institutions);
      } else {
        setErrorMessage(res.error || 'Could not load institutions. Ensure supabase_multitenant_migration.sql has been applied.');
      }
    }
    setIsLoading(false);
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleStatusChange = async (inst, nextStatus) => {
    const res = await updateInstitutionStatus(inst.id, nextStatus);
    if (res.success) {
      logAdminAction({
        action: `institution_${nextStatus}`,
        target: inst.name,
        details: `Changed institution status to ${nextStatus}`
      });
      setStatusMessage(`Institution "${inst.name}" is now ${nextStatus}.`);
      setTimeout(() => setStatusMessage(''), 3000);
      loadData();
    } else {
      setErrorMessage(res.error || 'Failed to update institution status.');
    }
  };

  const handleCreateInstitution = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    const res = await registerNewInstitution({ name: instName, code: instCode, contactEmail });
    if (res.success) {
      logAdminAction({
        action: 'register_institution',
        target: instName.trim(),
        details: `Code: ${instCode.trim().toUpperCase()}`
      });
      setInstName('');
      setInstCode('');
      setContactEmail('');
      setShowCreateForm(false);
      setStatusMessage(`Institution "${res.institution?.name || instName}" registered (pending activation).`);
      loadData();
    } else {
      setErrorMessage(res.error || 'Failed to register institution.');
    }
  };

  const handleAssignStaff = async (e) => {
    e.preventDefault();
    if (!assigningInst || !staffEmail.trim()) return;
    setErrorMessage('');
    const res = await assignInstitutionMemberByEmail({
      institutionId: assigningInst.id,
      email: staffEmail,
      role: staffRole
    });
    if (res.success) {
      logAdminAction({
        action: 'assign_institution_staff',
        target: assigningInst.name,
        details: `Assigned ${staffEmail.trim()} as ${staffRole}`
      });
      setStatusMessage(`Assigned ${staffEmail.trim()} as ${staffRole} for ${assigningInst.name}.`);
      setAssigningInst(null);
      setStaffEmail('');
      setTimeout(() => setStatusMessage(''), 4000);
    } else {
      setErrorMessage(res.error || 'Could not assign staff member.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingInst) return;
    setIsDeleting(true);
    setErrorMessage('');
    const res = await deleteInstitution(deletingInst.id);
    setIsDeleting(false);
    if (res.success) {
      logAdminAction({
        action: 'delete_institution',
        target: deletingInst.name,
        details: `Deleted institution ${deletingInst.code}`
      });
      setStatusMessage(`Deleted institution "${deletingInst.name}" (${deletingInst.code}).`);
      setDeletingInst(null);
      setTimeout(() => setStatusMessage(''), 4000);
      loadData();
    } else {
      setErrorMessage(res.error || 'Failed to delete institution.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0] dark:border-slate-800">
        <div>
          <h1 className="text-[22px] sm:text-[26px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
            Platform &amp; Multi-Tenant Administration
          </h1>
          <p className="text-[13px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Ziglag Institute platform-level control for onboarding, activating, and suspending tenant schools.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={loadData}>
            <RefreshCw size={14} />
            <span>Refresh</span>
          </Button>
          {isPlatformAdmin && (
            <Button type="button" variant="primary" size="sm" onClick={() => setShowCreateForm((v) => !v)}>
              <Plus size={14} />
              <span>{showCreateForm ? 'Close Form' : 'Onboard Institution'}</span>
            </Button>
          )}
        </div>
      </div>

      {statusMessage && (
        <div className="p-3 rounded-xl bg-[#16A34A]/10 border border-[#16A34A]/25 text-[#16A34A] dark:text-emerald-300 text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 size={15} />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="p-3 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/25 text-[#DC2626] dark:text-rose-300 text-xs font-semibold flex items-center gap-2">
          <AlertCircle size={15} />
          <span>{errorMessage}</span>
        </div>
      )}

      {!isLoading && !isPlatformAdmin && (
        <Card>
          <EmptyState
            icon={ShieldCheck}
            title="Platform Super Admin SQL Migration Pending"
            description="Run supabase_multitenant_migration.sql in your Supabase SQL Editor to activate multi-tenant institution management for your Platform Super Admin account."
          />
        </Card>
      )}

      {isPlatformAdmin && showCreateForm && (
        <Card>
          <form onSubmit={handleCreateInstitution} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">Institution Name *</label>
              <input
                type="text"
                required
                value={instName}
                onChange={(e) => setInstName(e.target.value)}
                placeholder="e.g. Ziglag Model College"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">Unique Code *</label>
              <input
                type="text"
                required
                value={instCode}
                onChange={(e) => setInstCode(e.target.value)}
                placeholder="e.g. ZIGLAG-01"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-[#64748B] mb-1">Contact Email</label>
              <input
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="principal@school.edu.ng"
                className="w-full px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
            </div>
            <Button type="submit" variant="teal" size="md">
              Register Institution
            </Button>
          </form>
        </Card>
      )}

      {isPlatformAdmin && (
        <Card padding="p-0" className="overflow-hidden">
          <div className="p-4 border-b border-[#E2E8F0] dark:border-slate-800 flex items-center gap-2">
            <Globe size={16} className="text-[#159A9C]" />
            <h2 className="text-[15px] font-semibold text-[#172B4D] dark:text-white">
              Registered Institutions ({institutions.length})
            </h2>
          </div>

          {institutions.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={Building2}
                title="No institutions registered yet"
                description="Use 'Onboard Institution' above to register your first school tenant."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E2E8F0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/60 text-[11px] uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Institution</th>
                    <th className="py-3 px-4">Code</th>
                    <th className="py-3 px-4">Contact</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] dark:divide-slate-800">
                  {institutions.map((inst) => (
                    <tr key={inst.id} className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-semibold text-[#172B4D] dark:text-white">{inst.name}</td>
                      <td className="py-3 px-4 font-mono text-xs text-[#102A43] dark:text-teal-300">{inst.code}</td>
                      <td className="py-3 px-4 text-xs text-[#64748B]">{inst.contact_email || '—'}</td>
                      <td className="py-3 px-4">
                        <StatusBadge variant={inst.status === 'active' ? 'success' : inst.status === 'suspended' ? 'error' : 'warning'}>
                          {inst.status}
                        </StatusBadge>
                      </td>
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setAssigningInst(inst);
                            setStaffEmail(inst.contact_email || '');
                            setStaffRole('owner');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#102A43]/10 hover:bg-[#102A43] text-[#102A43] hover:text-white dark:bg-teal-950/60 dark:text-teal-300 text-xs font-semibold transition-colors"
                        >
                          <UserPlus size={12} />
                          <span>Assign Staff</span>
                        </button>
                        {inst.status !== 'active' && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(inst, 'active')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#16A34A]/10 hover:bg-[#16A34A] text-[#16A34A] hover:text-white text-xs font-semibold transition-colors"
                          >
                            <CheckCircle2 size={12} />
                            <span>Activate</span>
                          </button>
                        )}
                        {inst.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(inst, 'suspended')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#DC2626]/10 hover:bg-[#DC2626] text-[#DC2626] hover:text-white text-xs font-semibold transition-colors"
                          >
                            <PauseCircle size={12} />
                            <span>Suspend</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeletingInst(inst)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-[#DC2626] text-[#64748B] hover:text-white dark:bg-slate-800 dark:text-slate-300 text-xs font-semibold transition-colors"
                          title={`Delete ${inst.name}`}
                        >
                          <Trash2 size={12} />
                          <span>Delete</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {isPlatformAdmin && assigningInst && (
        <Card>
          <form onSubmit={handleAssignStaff} className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#102A43] dark:text-white">
                Assign Owner / Staff to {assigningInst.name}
              </h3>
              <button
                type="button"
                onClick={() => setAssigningInst(null)}
                className="text-xs text-[#64748B] hover:text-[#172B4D]"
              >
                Cancel
              </button>
            </div>
            <p className="text-xs text-[#64748B]">
              Enter the staff member&apos;s Supabase Auth email address (create their user in Supabase Authentication → Users first).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <input
                type="email"
                required
                value={staffEmail}
                onChange={(e) => setStaffEmail(e.target.value)}
                placeholder="owner@school.edu.ng"
                className="px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              />
              <select
                value={staffRole}
                onChange={(e) => setStaffRole(e.target.value)}
                className="px-3 py-2 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#172B4D] dark:text-white"
              >
                <option value="owner">Institution Owner</option>
                <option value="admin">Institution Admin</option>
                <option value="exam_officer">Examination Officer</option>
              </select>
              <Button type="submit" variant="teal" size="md">
                Assign Role
              </Button>
            </div>
          </form>
        </Card>
      )}

      <Modal
        isOpen={Boolean(deletingInst)}
        onClose={() => !isDeleting && setDeletingInst(null)}
        title="Delete Institution"
        description="Permanent multi-tenant cleanup"
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setDeletingInst(null)} disabled={isDeleting}>
              Cancel
            </Button>
            <Button variant="danger" size="sm" onClick={handleConfirmDelete} loading={isDeleting}>
              Confirm Delete
            </Button>
          </div>
        }
      >
        {deletingInst && (
          <div className="space-y-2 text-[13px] text-[#64748B] dark:text-slate-300">
            <p>
              Are you sure you want to permanently delete{' '}
              <strong className="text-[#172B4D] dark:text-white">{deletingInst.name}</strong>{' '}
              (<span className="font-mono">{deletingInst.code}</span>)?
            </p>
            <p className="text-xs text-[#DC2626] dark:text-rose-300">
              This will remove its staff memberships, private questions, scheduled exams, and institutional candidate records. Independent candidates and their personal history are not affected.
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}
