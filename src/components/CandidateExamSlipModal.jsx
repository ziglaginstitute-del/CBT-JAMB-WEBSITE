import React, { useEffect } from 'react';
import {
  X, Printer, ShieldCheck, ArrowLeft, Play
} from 'lucide-react';

export default function CandidateExamSlipModal({ 
  candidate, 
  isOpen = true, 
  onClose,
  assignedExam = null,
  timeWindowStatus = { valid: true, message: '' },
  onConfirmStart = null
}) {
  const isVisible = isOpen !== false && !!candidate;

  // Global Escape key listener to close slip anytime
  useEffect(() => {
    if (!isVisible) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isVisible, onClose]);

  if (!isVisible) return null;

  const handlePrint = () => {
    window.print();
  };

  const isCompleted = candidate.status === 'Completed';
  const isWindowBlocked = timeWindowStatus && !timeWindowStatus.valid;
  const canStart = onConfirmStart && !isCompleted && !isWindowBlocked;

  return (
    <div 
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto print:p-0 print:bg-white"
      onClick={(e) => {
        // Clicking outside the docket card closes the modal
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="printable-slip bg-slate-900 border border-slate-700/80 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200 my-8 print:border-none print:shadow-none print:bg-white print:text-black print:my-0">
        
        {/* Top Modal Controls Header (Hidden in Print) */}
        <div className="bg-slate-950 px-5 py-3.5 border-b border-slate-800 flex items-center justify-between text-xs print:hidden">
          <div className="flex items-center gap-2 text-sky-400 font-bold">
            <ShieldCheck size={16} />
            <span>Official Candidate CBT Examination Docket / Slip</span>
          </div>
          <div className="flex items-center gap-2">
            {canStart && (
              <button
                type="button"
                onClick={onConfirmStart}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white rounded-lg font-bold transition shadow-sm"
              >
                <Play size={13} className="fill-white" />
                <span>Start CBT Exam</span>
              </button>
            )}
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded-lg font-bold transition shadow-sm"
              title="Print official docket to PDF or physical printer"
            >
              <Printer size={14} />
              <span>Print to PDF / Docket</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg font-bold transition border border-slate-700"
              title="Close modal (Esc)"
            >
              <X size={14} />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Printable Examination Docket Body (Username & Passcode only) */}
        <div className="p-6 sm:p-8 bg-white text-slate-900 print:p-6 print:text-black font-sans">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <span className="text-[11px] uppercase font-bold text-slate-500 tracking-wider block mb-1">
                Username
              </span>
              <p className="text-lg font-mono font-bold text-[#102A43] tracking-wide break-all">
                {candidate.username}
              </p>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <span className="text-[11px] uppercase font-bold text-slate-500 tracking-wider block mb-1">
                Passcode
              </span>
              <p className="text-lg font-mono font-bold text-[#102A43] tracking-wide break-all">
                {candidate.password}
              </p>
            </div>
          </div>
        </div>

        {/* Bottom Action Footer (Hidden in Print) */}
        <div className="bg-slate-950 px-6 py-4 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 print:hidden">
          <div className="text-xs text-slate-400 flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-400"></span>
            <span>Identity verified • Press <kbd className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-mono text-[10px]">ESC</kbd> or click outside to dismiss</span>
          </div>
          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={handlePrint}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl font-bold text-xs transition"
            >
              <Printer size={15} />
              <span>Print Slip</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold text-xs transition border border-slate-700"
            >
              <ArrowLeft size={15} />
              <span>Back</span>
            </button>
            {onConfirmStart && (
              <button
                type="button"
                onClick={onConfirmStart}
                disabled={!canStart}
                className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-6 py-2.5 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white rounded-xl font-black text-xs transition shadow-lg shadow-emerald-600/30 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Play size={15} className="fill-white" />
                <span>Start CBT Examination</span>
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
