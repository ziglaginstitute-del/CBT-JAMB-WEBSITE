import React from 'react';
import {
  GraduationCap, BookOpen, HelpCircle, Key, Layers, Calendar,
  LogOut, Users, BarChart3, Sun, Moon
} from 'lucide-react';

export default function Header({
  activeTab,
  setActiveTab,
  onOpenInstructions,
  isAdminAuthenticated = false,
  onLockAdminSession,
  activeStudent = null,
  onStudentLogout,
  theme = 'light',
  onToggleTheme
}) {
  return (
    <header className="sticky top-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-[#E2E8F0] dark:border-slate-800">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-3">
          {/* Brand Logo */}
          <button
            type="button"
            onClick={() => setActiveTab(isAdminAuthenticated ? 'candidates' : 'login')}
            className="flex items-center gap-2.5 sm:gap-3 text-left group focus:outline-none min-w-0 shrink-0"
          >
            <div
              className={`w-9 h-9 sm:w-10 sm:h-10 rounded-lg flex items-center justify-center text-white shadow-sm transition-transform group-hover:scale-[1.03] shrink-0 ${
                isAdminAuthenticated
                  ? 'bg-[#102A43] ring-2 ring-[#F28C28]/40'
                  : 'bg-[#102A43] dark:bg-[#159A9C]'
              }`}
            >
              <GraduationCap size={19} className="stroke-[2.2]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[17px] sm:text-[19px] font-bold tracking-tight text-[#102A43] dark:text-white font-display">
                  Prep<span className={isAdminAuthenticated ? 'text-[#F28C28]' : 'text-[#159A9C]'}>CBT</span>
                </span>
                <span
                  className={`hidden sm:inline-flex px-2 py-0.5 text-[11px] font-semibold tracking-wide rounded-full border ${
                    isAdminAuthenticated
                      ? 'bg-[#F28C28]/10 text-[#D97706] border-[#F28C28]/30 dark:text-amber-300'
                      : 'bg-[#159A9C]/10 text-[#159A9C] border-[#159A9C]/25 dark:text-teal-300'
                  }`}
                >
                  {isAdminAuthenticated ? 'Admin Console' : 'UTME & WASSCE'}
                </span>
              </div>
              <p className="text-[12px] text-[#64748B] dark:text-slate-400 hidden sm:block">
                {isAdminAuthenticated
                  ? 'Institutional Control & Examination Management'
                  : 'PrepCBT by Ziglag Institute'}
              </p>
            </div>
          </button>

          {/* Navigation Controls */}
          <nav className="flex items-center gap-1.5 sm:gap-2 shrink-0" aria-label="Primary Navigation">
            {!isAdminAuthenticated ? (
              <>
                {activeStudent ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveTab('student-dashboard')}
                      className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-lg text-[12px] sm:text-[13px] font-semibold transition-colors ${
                        activeTab === 'student-dashboard'
                          ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                          : 'bg-[#F8FAFC] text-[#172B4D] border border-[#E2E8F0] hover:bg-[#F1F5F9] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700'
                      }`}
                      title="My Dashboard"
                    >
                      <GraduationCap size={15} />
                      <span className="hidden xs:inline sm:inline">Dashboard</span>
                    </button>

                    <div className="flex items-center gap-1.5 sm:gap-2 pl-1.5 sm:pl-2 border-l border-[#E2E8F0] dark:border-slate-700">
                      <div className="hidden sm:flex items-center gap-2 text-[13px] text-[#172B4D] dark:text-slate-200">
                        <div className="w-7 h-7 rounded-full bg-[#159A9C]/15 text-[#159A9C] font-semibold flex items-center justify-center text-xs">
                          {activeStudent.fullName?.charAt(0)?.toUpperCase() || 'S'}
                        </div>
                        <span className="font-medium hidden md:inline truncate max-w-[140px]">
                          {activeStudent.fullName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={onStudentLogout}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#FEF2F2] hover:text-[#DC2626] hover:border-[#FECACA] text-[#64748B] text-[12px] font-medium transition-colors dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
                        title="Sign Out"
                        aria-label="Sign Out"
                      >
                        <LogOut size={14} />
                        <span className="hidden sm:inline">Sign Out</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab('login')}
                    className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-lg text-[12px] sm:text-[13px] font-semibold transition-colors ${
                      activeTab === 'login'
                        ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                        : 'bg-[#F8FAFC] text-[#172B4D] border border-[#E2E8F0] hover:bg-[#F1F5F9] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700'
                    }`}
                    title="Candidate Portal"
                  >
                    <Key size={14} />
                    <span className="hidden sm:inline">Candidate Portal</span>
                  </button>
                )}

                {onToggleTheme && (
                  <button
                    type="button"
                    onClick={onToggleTheme}
                    className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-2 rounded-lg text-[12px] font-medium bg-white hover:bg-[#F8FAFC] text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] transition-colors dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-300 dark:border-slate-700"
                    title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                    aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                  >
                    {theme === 'dark' ? (
                      <Sun size={15} className="text-[#F28C28]" />
                    ) : (
                      <Moon size={15} className="text-[#102A43]" />
                    )}
                    <span className="hidden sm:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onOpenInstructions}
                  className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-2 text-[12px] font-medium text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] rounded-lg transition-colors dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800"
                  title="Keyboard Shortcuts & Examination Guidelines"
                  aria-label="Help"
                >
                  <HelpCircle size={15} />
                  <span className="hidden sm:inline">Help</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTab('candidates')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors ${
                    activeTab === 'candidates' || activeTab === 'candidate-manager'
                      ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                      : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800'
                  }`}
                >
                  <Users size={15} />
                  <span className="hidden md:inline">Candidates</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('subjects')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors ${
                    activeTab === 'subjects'
                      ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                      : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800'
                  }`}
                >
                  <BookOpen size={15} />
                  <span className="hidden md:inline">Curriculum</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('candidate-results')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors ${
                    activeTab === 'candidate-results'
                      ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                      : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800'
                  }`}
                >
                  <BarChart3 size={15} />
                  <span className="hidden lg:inline">Gradebook</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('question-bank')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors ${
                    activeTab === 'question-bank'
                      ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                      : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800'
                  }`}
                >
                  <Layers size={15} />
                  <span className="hidden md:inline">Question Bank</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('scheduled-exams')}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors ${
                    activeTab === 'scheduled-exams' || activeTab === 'scheduler'
                      ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
                      : 'text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800'
                  }`}
                >
                  <Calendar size={15} />
                  <span className="hidden lg:inline">Mocks Scheduler</span>
                </button>

                {onToggleTheme && (
                  <button
                    type="button"
                    onClick={onToggleTheme}
                    className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-[12px] font-medium bg-white hover:bg-[#F8FAFC] text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] transition-colors dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-300 dark:border-slate-700"
                    title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                    aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                  >
                    {theme === 'dark' ? (
                      <Sun size={15} className="text-[#F28C28]" />
                    ) : (
                      <Moon size={15} className="text-[#102A43]" />
                    )}
                    <span className="hidden xl:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onOpenInstructions}
                  className="p-2 text-[#64748B] hover:text-[#172B4D] hover:bg-[#F1F5F9] rounded-lg transition-colors dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800"
                  title="Keyboard Shortcuts & Exam Instructions"
                  aria-label="Help and shortcuts"
                >
                  <HelpCircle size={17} />
                </button>

                <button
                  type="button"
                  onClick={onLockAdminSession}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[12px] font-semibold bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA] hover:bg-[#DC2626] hover:text-white transition-colors dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30 dark:hover:bg-rose-600 dark:hover:text-white"
                  title="Lock and exit admin console"
                >
                  <LogOut size={14} />
                  <span className="hidden sm:inline">Lock</span>
                </button>
              </>
            )}
          </nav>
        </div>
      </div>
    </header>
  );
}
