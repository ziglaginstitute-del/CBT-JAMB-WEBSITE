import React, { useState, useEffect } from 'react';
import {
  Users, BookOpen, BarChart3, Layers, Calendar, Building2, QrCode, Globe,
  PanelLeftClose, PanelLeftOpen, Menu, X, Lock, ShieldCheck
} from 'lucide-react';
import {
  fetchMyInstitutionMemberships,
  fetchMyPlatformAdminStatus,
  getActiveInstitution,
  setActiveInstitution
} from '../services/tenantService';
import { resetTenantLocalCache, syncFromSupabase } from '../utils/storage';

const PLATFORM_INDEPENDENT_WORKSPACE = {
  scope: 'platform_independent',
  institutionId: null,
  name: 'Platform-Wide / Independent Candidates',
  role: 'platform_admin'
};

const ADMIN_MODULES = [
  { id: 'candidates', label: 'Candidates', icon: Users, description: 'Roster, registration & credentials' },
  { id: 'subjects', label: 'Curriculum', icon: BookOpen, description: 'Subjects & question counts' },
  { id: 'candidate-results', label: 'Gradebook', icon: BarChart3, description: 'Scores, rankings & release' },
  { id: 'question-bank', label: 'Question Bank', icon: Layers, description: 'Questions, LaTeX & imports' },
  { id: 'scheduled-exams', label: 'Mocks Scheduler', icon: Calendar, description: 'Batches, windows & PINs' },
  { id: 'exam-centres', label: 'Exam Centres', icon: Building2, description: 'Centres, seats & attendance' },
  { id: 'verification', label: 'Verification', icon: QrCode, description: 'Result refs & authenticity' },
  { id: 'audit-integrity', label: 'Audit & Security', icon: ShieldCheck, description: 'Events, timestamps & logs' },
  { id: 'platform-admin', label: 'Institutions', icon: Globe, description: 'Multi-tenant & Ziglag Admin' },
];

export default function AdminLayout({
  activeView,
  onNavigate,
  onLockAdminSession,
  children,
}) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [memberships, setMemberships] = useState([]);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [activeInst, setActiveInst] = useState(() => getActiveInstitution());

  useEffect(() => {
    Promise.all([
      fetchMyInstitutionMemberships().catch(() => []),
      fetchMyPlatformAdminStatus().catch(() => false)
    ]).then(([list, isPlat]) => {
      setMemberships(list);
      setIsPlatformAdmin(Boolean(isPlat));

      const currentIsPlatformMode = activeInst?.scope === 'platform_independent';
      const currentIsMember = Boolean(activeInst?.institutionId && list.some((m) => m.institutionId === activeInst.institutionId));

      if (isPlat) {
        // Platform admins can stay in Platform-Wide Independent mode or any authorized institution;
        // do not auto-lock them into list[0] if they have not chosen an institution.
        if (!currentIsPlatformMode && !currentIsMember) {
          setActiveInst(PLATFORM_INDEPENDENT_WORKSPACE);
          setActiveInstitution(PLATFORM_INDEPENDENT_WORKSPACE);
          resetTenantLocalCache('platform_independent');
          syncFromSupabase();
        }
      } else {
        // Non-platform admins can NEVER select platform-wide mode
        if (currentIsPlatformMode || (list.length > 0 && !currentIsMember)) {
          const fallback = list[0] || null;
          setActiveInst(fallback);
          setActiveInstitution(fallback);
          resetTenantLocalCache(fallback?.institutionId || 'global');
          syncFromSupabase();
        }
      }
    }).catch(() => {});
  }, []);

  const normalizedActive =
    activeView === 'candidate-manager'
      ? 'candidates'
      : activeView === 'scheduler'
      ? 'scheduled-exams'
      : activeView;

  const activeModule = ADMIN_MODULES.find((m) => m.id === normalizedActive) || ADMIN_MODULES[0];

  const handleSelectModule = (id) => {
    onNavigate(id);
    setIsMobileDrawerOpen(false);
  };

  return (
    <div className="flex-1 flex flex-col lg:flex-row bg-[#F8FAFC] dark:bg-slate-900 min-h-[calc(100vh-4rem)]">
      {/* Mobile Sub-header Bar */}
      <div className="lg:hidden bg-white dark:bg-slate-900 border-b border-[#E2E8F0] dark:border-slate-800 px-4 py-2.5 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setIsMobileDrawerOpen(true)}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-800 text-[13px] font-semibold text-[#102A43] dark:text-slate-100"
          aria-label="Open admin navigation menu"
        >
          <Menu size={16} />
          <span>{activeModule.label}</span>
        </button>

        <span className="text-[12px] text-[#64748B] dark:text-slate-400 truncate">
          {activeModule.description}
        </span>
      </div>

      {/* Mobile Navigation Drawer */}
      {isMobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-[#102A43]/40 backdrop-blur-[2px] flex"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsMobileDrawerOpen(false);
          }}
        >
          <aside className="w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full border-r border-[#E2E8F0] dark:border-slate-800 flex flex-col justify-between p-4 shadow-xl">
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0] dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={18} className="text-[#159A9C]" />
                  <span className="font-semibold text-[15px] text-[#102A43] dark:text-white">
                    Admin Modules
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMobileDrawerOpen(false)}
                  aria-label="Close navigation menu"
                  className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-slate-800"
                >
                  <X size={18} />
                </button>
              </div>

              <nav className="space-y-1" aria-label="Admin Modules">
                {ADMIN_MODULES.map((mod) => {
                  const Icon = mod.icon;
                  const isActive = normalizedActive === mod.id;
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => handleSelectModule(mod.id)}
                      className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-left text-[13px] font-medium transition-colors ${
                        isActive
                          ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                          : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon size={17} className="shrink-0" />
                      <div className="min-w-0">
                        <span className="block font-semibold truncate">{mod.label}</span>
                        <span className={`block text-[11px] truncate ${isActive ? 'text-white/80' : 'text-[#64748B] dark:text-slate-400'}`}>
                          {mod.description}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </nav>
            </div>

            {onLockAdminSession && (
              <button
                type="button"
                onClick={() => {
                  setIsMobileDrawerOpen(false);
                  onLockAdminSession();
                }}
                className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] text-[13px] font-semibold dark:bg-rose-950/40 dark:border-rose-800 dark:text-rose-300"
              >
                <Lock size={15} />
                <span>Lock Admin Session</span>
              </button>
            )}
          </aside>
        </div>
      )}

      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`hidden lg:flex flex-col justify-between bg-white dark:bg-slate-900 border-r border-[#E2E8F0] dark:border-slate-800 shrink-0 transition-all duration-200 ${
          isCollapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        <div className="p-3 space-y-2">
          <div className={`flex items-center ${isCollapsed ? 'justify-center' : 'justify-between px-2'} py-2`}>
            {!isCollapsed && (
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                Administration
              </span>
            )}
            <button
              type="button"
              onClick={() => setIsCollapsed((prev) => !prev)}
              title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#102A43] hover:bg-[#F1F5F9] dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 transition-colors"
            >
              {isCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            </button>
          </div>

          {!isCollapsed && (isPlatformAdmin || memberships.length > 0) && (
            <div className="px-2 pb-2">
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400 mb-1">
                Active Workspace
              </label>
              <select
                value={activeInst?.scope === 'platform_independent' ? '__platform_independent__' : (activeInst?.institutionId || '')}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__platform_independent__' && isPlatformAdmin) {
                    setActiveInst(PLATFORM_INDEPENDENT_WORKSPACE);
                    setActiveInstitution(PLATFORM_INDEPENDENT_WORKSPACE);
                    resetTenantLocalCache('platform_independent');
                    window.location.reload();
                    return;
                  }
                  const found = memberships.find((m) => m.institutionId === val) || null;
                  setActiveInst(found);
                  setActiveInstitution(found);
                  resetTenantLocalCache(found?.institutionId || 'global');
                  window.location.reload();
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs border border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-800 text-[#102A43] dark:text-white font-semibold"
              >
                {isPlatformAdmin && (
                  <option value="__platform_independent__">
                    Platform-Wide / Independent Candidates
                  </option>
                )}
                {memberships.map((m) => (
                  <option key={m.institutionId} value={m.institutionId}>
                    {m.name} ({m.role})
                  </option>
                ))}
              </select>
            </div>
          )}

          <nav className="space-y-1" aria-label="Admin Sidebar Navigation">
            {ADMIN_MODULES.map((mod) => {
              const Icon = mod.icon;
              const isActive = normalizedActive === mod.id;
              return (
                <button
                  key={mod.id}
                  type="button"
                  onClick={() => handleSelectModule(mod.id)}
                  title={isCollapsed ? mod.label : undefined}
                  className={`w-full flex items-center ${
                    isCollapsed ? 'justify-center px-2' : 'gap-3 px-3'
                  } py-2.5 rounded-lg text-[13px] font-medium transition-colors ${
                    isActive
                      ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                      : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon size={17} className="shrink-0" />
                  {!isCollapsed && <span className="truncate">{mod.label}</span>}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-3 border-t border-[#E2E8F0] dark:border-slate-800">
          {onLockAdminSession && (
            <button
              type="button"
              onClick={onLockAdminSession}
              title="Lock Admin Session"
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center px-2' : 'gap-2.5 px-3'
              } py-2 rounded-lg text-[13px] font-medium text-[#DC2626] hover:bg-[#FEF2F2] dark:text-rose-400 dark:hover:bg-rose-950/40 transition-colors`}
            >
              <Lock size={16} className="shrink-0" />
              {!isCollapsed && <span>Lock Session</span>}
            </button>
          )}
        </div>
      </aside>

      {/* Admin Module Content */}
      <div className="flex-1 min-w-0 overflow-x-hidden">
        {children}
      </div>
    </div>
  );
}
