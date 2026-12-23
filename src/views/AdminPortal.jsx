import React, { useState, useEffect } from 'react';
import { 
  Users, BookOpen, BarChart3, Calendar, Lock, Unlock, 
  Usb, HardDrive, ShieldCheck, Monitor, Sparkles, RefreshCw, AlertTriangle, Layers, Cloud, Sun, Moon
} from 'lucide-react';
import QuestionBankManager from '../components/QuestionBankManager';
import CandidateManager from '../components/CandidateManager';
import CandidateResultsTable from '../components/CandidateResultsTable';
import ExamScheduler from '../components/ExamScheduler';
import SubjectManager from '../components/SubjectManager';
import { 
  exportQuestionBankUSB, 
  importQuestionBankUSB, 
  toggleExamKioskMode, 
  isElectronApp, 
  syncFromSupabase,
  initMultiAdminSync 
} from '../utils/storage';

export default function AdminPortal({ onDirectLoginCandidate, onDirectLaunchExam, theme = 'dark', onToggleTheme }) {
  const [activeAdminTab, setActiveAdminTab] = useState('question-bank'); // 'question-bank' | 'candidates' | 'gradebook' | 'scheduler' | 'subjects'
  const [isKioskMode, setIsKioskMode] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isSyncingLive, setIsSyncingLive] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState(new Date());
  const [syncKey, setSyncKey] = useState(0);
  const [toastMsg, setToastMsg] = useState(null);

  const isElectron = isElectronApp();

  // Multi-user Concurrent Admin Synchronization Listener
  useEffect(() => {
    const unsubscribe = initMultiAdminSync((event) => {
      setLastSyncTime(new Date());
      setSyncKey(prev => prev + 1);
    });
    return () => unsubscribe();
  }, []);

  const handleManualCloudSync = async () => {
    setIsSyncingLive(true);
    try {
      await syncFromSupabase();
      setLastSyncTime(new Date());
      setSyncKey(prev => prev + 1);
      showToast('✅ Multi-Admin sync completed: Latest candidates & questions retrieved.');
    } catch (e) {
      showToast('⚠️ Cloud sync notice: Operating in local offline mode.');
    } finally {
      setIsSyncingLive(false);
    }
  };

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  const handleExportFlashDrive = async () => {
    setIsExporting(true);
    try {
      const res = await exportQuestionBankUSB();
      if (res.success) {
        showToast(`✅ Exported Question Bank to flash drive (${res.filePath || 'saved'})!`);
      } else if (!res.canceled) {
        showToast(`❌ Export failed: ${res.error || 'Unknown error'}`);
      }
    } catch (err) {
      showToast(`Export error: ${err.message}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleImportFlashDrive = async () => {
    setIsImporting(true);
    try {
      const res = await importQuestionBankUSB();
      if (res.success) {
        showToast(`✅ Successfully imported & merged ${res.count} questions from flash drive!`);
      } else if (!res.canceled) {
        showToast(`❌ Import failed: ${res.error || 'Unknown error'}`);
      }
    } catch (err) {
      showToast(`Import error: ${err.message}`);
    } finally {
      setIsImporting(false);
    }
  };

  const handleToggleKiosk = async () => {
    const nextState = !isKioskMode;
    const res = await toggleExamKioskMode(nextState);
    if (res.success) {
      setIsKioskMode(nextState);
      showToast(nextState 
        ? '🔒 Exam Center Kiosk Mode ACTIVATED! Full-screen examination locked.' 
        : '🔓 Exam Center Kiosk Mode DEACTIVATED. Standard desktop window restored.'
      );
    } else {
      showToast(`Kiosk toggle failed: ${res.error || 'Failed'}`);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">
      
      {/* Toast Feedback */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-600 text-white px-5 py-3 rounded-xl shadow-2xl text-xs sm:text-sm font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <Sparkles size={16} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Admin Executive Header Bar */}
      <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-6 shadow-sm flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
        <div>
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider bg-[#102A43]/10 text-[#102A43] dark:bg-amber-500/15 dark:text-amber-300 border border-[#102A43]/20 dark:border-amber-500/30 flex items-center gap-1.5">
              <ShieldCheck size={13} className="text-[#159A9C]" />
              <span>PrepCBT Master Administration</span>
            </span>
            {isElectron ? (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium bg-[#159A9C]/10 text-[#159A9C] border border-[#159A9C]/25">
                Offline Windows Desktop Engine
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium bg-[#F1F5F9] text-[#64748B] border border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700">
                Web Edition
              </span>
            )}
          </div>
          <h1 className="text-[24px] sm:text-[28px] font-bold text-[#102A43] dark:text-white tracking-tight font-display">
            Institutional Exam Center Controller
          </h1>
          <p className="text-[13px] sm:text-[14px] text-[#64748B] dark:text-slate-400 mt-1 max-w-2xl">
            Manage question banks with offline USB sync, authorize candidate re-sits, configure scheduled mock windows, and lock workstations into Kiosk mode.
          </p>
        </div>

        {/* Global Hardware & Lockdown Quick Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Multi-Admin Live Concurrent Sync Status */}
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#F8FAFC] dark:bg-slate-950/80 border border-[#E2E8F0] dark:border-slate-800 text-xs text-[#172B4D] dark:text-slate-300">
            <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
            <span className="font-medium hidden sm:inline">Live Sync:</span>
            <span className="text-[#64748B] dark:text-slate-400 font-mono text-[11px]">
              {lastSyncTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
            <button
              type="button"
              onClick={handleManualCloudSync}
              disabled={isSyncingLive}
              className="p-1 text-[#64748B] hover:text-[#159A9C] transition"
              title="Manual cloud sync from Supabase"
            >
              <RefreshCw size={13} className={isSyncingLive ? 'animate-spin text-[#159A9C]' : ''} />
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportFlashDrive}
            disabled={isExporting}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-[#F8FAFC] text-[#172B4D] border border-[#E2E8F0] transition shadow-sm disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 dark:border-slate-700"
            title="Export full question bank to USB drive"
          >
            <Usb size={15} className="text-[#159A9C]" />
            <span>{isExporting ? 'Exporting...' : 'Export USB'}</span>
          </button>

          <button
            type="button"
            onClick={handleImportFlashDrive}
            disabled={isImporting}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-[#F8FAFC] text-[#172B4D] border border-[#E2E8F0] transition shadow-sm disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 dark:border-slate-700"
            title="Import questions from USB drive"
          >
            <HardDrive size={15} className="text-[#F28C28]" />
            <span>{isImporting ? 'Importing...' : 'Import USB'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleKiosk}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition shadow-sm shrink-0 ${
              isKioskMode 
                ? 'bg-[#DC2626] hover:bg-[#B91C1C] text-white' 
                : 'bg-[#102A43] hover:bg-[#1D3B58] text-white dark:bg-[#159A9C]'
            }`}
          >
            {isKioskMode ? <Unlock size={15} /> : <Lock size={15} />}
            <span>{isKioskMode ? 'Exit Kiosk' : 'Kiosk Mode'}</span>
          </button>
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="flex items-center gap-2 border-b border-[#E2E8F0] dark:border-slate-800 pb-3 overflow-x-auto text-xs sm:text-sm font-semibold">
        <button
          onClick={() => setActiveAdminTab('question-bank')}
          className={`px-4 py-2 rounded-lg flex items-center gap-2 transition ${
            activeAdminTab === 'question-bank'
              ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
              : 'bg-white text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800'
          }`}
        >
          <BookOpen size={16} />
          <span>Question Bank</span>
        </button>

        <button
          onClick={() => setActiveAdminTab('subjects')}
          className={`px-4 py-2 rounded-lg flex items-center gap-2 transition ${
            activeAdminTab === 'subjects'
              ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
              : 'bg-white text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800'
          }`}
        >
          <Layers size={16} />
          <span>Subjects & Curriculum</span>
        </button>

        <button
          onClick={() => setActiveAdminTab('candidates')}
          className={`px-4 py-2 rounded-lg flex items-center gap-2 transition ${
            activeAdminTab === 'candidates'
              ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
              : 'bg-white text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800'
          }`}
        >
          <Users size={16} />
          <span>Candidates Roster</span>
        </button>

        <button
          onClick={() => setActiveAdminTab('gradebook')}
          className={`px-4 py-2 rounded-lg flex items-center gap-2 transition ${
            activeAdminTab === 'gradebook'
              ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
              : 'bg-white text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800'
          }`}
        >
          <BarChart3 size={16} />
          <span>Gradebook & Transcripts</span>
        </button>

        <button
          onClick={() => setActiveAdminTab('scheduler')}
          className={`px-4 py-2 rounded-lg flex items-center gap-2 transition ${
            activeAdminTab === 'scheduler'
              ? 'bg-[#102A43] text-white dark:bg-[#159A9C]'
              : 'bg-white text-[#64748B] hover:text-[#172B4D] border border-[#E2E8F0] dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800'
          }`}
        >
          <Calendar size={16} />
          <span>Mocks Scheduler</span>
        </button>
      </div>

      {/* Active Sub-Tab View */}
      <div>
        {activeAdminTab === 'question-bank' && <QuestionBankManager key={syncKey} />}
        {activeAdminTab === 'subjects' && <SubjectManager key={syncKey} onSubjectsUpdated={() => setSyncKey(k => k + 1)} />}
        {activeAdminTab === 'candidates' && (
          <CandidateManager key={syncKey} onDirectLoginCandidate={onDirectLoginCandidate} />
        )}
        {activeAdminTab === 'gradebook' && <CandidateResultsTable key={syncKey} />}
        {activeAdminTab === 'scheduler' && (
          <ExamScheduler key={syncKey} onDirectLaunchExam={onDirectLaunchExam} />
        )}
      </div>

    </div>
  );
}
