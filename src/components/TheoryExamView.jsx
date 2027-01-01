import React, { useMemo, useRef, useState } from 'react';
import {
  Flag,
  BookOpen,
  Upload,
  Paperclip,
  Trash2,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Sigma
} from 'lucide-react';
import MathText from './MathText';
import { LATEX_SNIPPETS } from '../utils/latexHelper';
import {
  THEORY_SYMBOL_TOOLBAR,
  parseTheoryResponse,
  serializeTheoryResponse
} from '../utils/theoryResponse';
import {
  uploadTheoryWorkingFile,
  getTheoryWorkingSignedUrl
} from '../services/supabaseService';

/**
 * Dedicated Theory / Essay / Calculative Examination & Practice Interface.
 * Intentionally separate from the JAMB/Objective MCQ Question.jsx card.
 */
export default function TheoryExamView({
  question,
  questionNumber,
  totalQuestions,
  value,
  onChange,
  disabled = false,
  isFlagged = false,
  onToggleFlag,
  subjectName = '',
  lastSavedAt = null,
  isSectionB = false,
  attemptId = null
}) {
  const textareaRef = useRef(null);
  const [showMathPreview, setShowMathPreview] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  const isMathOrScience = useMemo(() => {
    const s = String(subjectName || question?.subject || '').toLowerCase();
    return /math|physic|chem|further|econ|account/.test(s);
  }, [subjectName, question?.subject]);

  const parsed = useMemo(() => parseTheoryResponse(value), [value]);

  const wordCount = useMemo(() => {
    const text = String(parsed.workings || '').trim();
    if (!text) return 0;
    return text.split(/\s+/).filter(Boolean).length;
  }, [parsed.workings]);

  const hasContent = Boolean(
    parsed.workings.trim() || parsed.finalAnswer.trim() || parsed.attachmentPath.trim()
  );

  const updateFields = (patch) => {
    if (disabled || !onChange) return;
    const next = { ...parsed, ...patch };
    onChange(serializeTheoryResponse(next));
  };

  const insertAtCursor = (snippet) => {
    if (disabled) return;
    const el = textareaRef.current;
    const current = parsed.workings || '';
    if (!el || typeof el.selectionStart !== 'number') {
      updateFields({ workings: `${current}${snippet}` });
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const updated = current.slice(0, start) + snippet + current.slice(end);
    updateFields({ workings: updated });
    requestAnimationFrame(() => {
      try {
        el.focus();
        const pos = start + snippet.length;
        el.setSelectionRange(pos, pos);
      } catch {
        // ignore focus error
      }
    });
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError('');
    setIsUploading(true);
    try {
      const res = await uploadTheoryWorkingFile(file, question?.id || 'theory', attemptId);
      if (!res.success) {
        const msg = typeof res.error === 'string' ? res.error : res.error?.message;
        setUploadError(msg || 'Unable to upload workings file. Please try again.');
        return;
      }
      updateFields({
        attachmentPath: res.path,
        attachmentName: res.name || file.name
      });
    } catch {
      setUploadError('File upload failed. Check your connection and try again.');
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  const handlePreviewAttachment = async () => {
    if (!parsed.attachmentPath) return;
    const signed = await getTheoryWorkingSignedUrl(parsed.attachmentPath);
    const url = typeof signed === 'string' ? signed : signed?.url;
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      setUploadError('Could not open uploaded attachment.');
    }
  };

  const formattedSavedTime = useMemo(() => {
    if (!lastSavedAt) return '';
    try {
      return new Date(lastSavedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch {
      return '';
    }
  }, [lastSavedAt]);

  if (!question) return null;

  return (
    <div className="space-y-6">
      {/* Header Metadata Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-amber-300/60 dark:border-amber-500/30">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-md font-bold uppercase tracking-wider bg-amber-600 text-white">
            {isSectionB ? 'Section B • ' : ''}Question {questionNumber} of {totalQuestions}
          </span>
          {subjectName && (
            <span className="font-semibold text-[#102A43] dark:text-slate-200">
              {subjectName}
            </span>
          )}
          <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 font-bold">
            {question.marks || 10} Marks
          </span>
          {question.topic && (
            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium">
              {question.topic}
            </span>
          )}
          {question.subtopic && (
            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[11px]">
              {question.subtopic}
            </span>
          )}
        </div>

        {onToggleFlag && (
          <button
            type="button"
            onClick={onToggleFlag}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition ${
              isFlagged
                ? 'bg-[#F28C28]/15 border-[#F28C28] text-[#D97706]'
                : 'bg-white dark:bg-slate-800 border-[#E2E8F0] dark:border-slate-700 text-[#64748B] hover:text-[#172B4D] dark:text-slate-300'
            }`}
          >
            <Flag size={13} />
            <span>{isFlagged ? 'Flagged for Review' : 'Flag Question [R]'}</span>
          </button>
        )}
      </div>

      {/* Supporting Passage / Extract */}
      {question.passage && (
        <div className="p-4 sm:p-5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <BookOpen size={13} />
            <span>Supporting Passage / Extract</span>
          </div>
          <div className="text-sm leading-relaxed text-[#172B4D] dark:text-slate-200 whitespace-pre-wrap select-text">
            <MathText text={question.passage} />
          </div>
        </div>
      )}

      {/* Large Theory Question Display */}
      <div className="space-y-4">
        <div className="text-base sm:text-lg leading-relaxed font-medium text-[#102A43] dark:text-white whitespace-pre-wrap select-text">
          <MathText text={question.question || ''} />
        </div>

        {(() => {
          const metaEntry = Array.isArray(question.options)
            ? question.options.find((o) => o && typeof o === 'object' && (o.__meta === true || o._meta))
            : null;
          const resolvedDiagramUrl =
            question.diagramUrl ||
            question.imageUrl ||
            metaEntry?.diagramUrl ||
            metaEntry?._meta?.diagramUrl ||
            '';
          if (!resolvedDiagramUrl) return null;
          return (
            <div className="p-3 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 inline-block max-w-full">
              <img
                src={resolvedDiagramUrl}
                alt="Question diagram"
                className="max-h-72 object-contain rounded mx-auto"
              />
            </div>
          );
        })()}
      </div>

      {/* Answer Booklet Editor */}
      <div className="pt-4 border-t border-amber-300/50 dark:border-amber-500/25 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-300">
              Written Answer Sheet
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              ({wordCount} word{wordCount === 1 ? '' : 's'})
            </span>
          </div>

          <div className="flex items-center gap-2 text-[11px]">
            {hasContent ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                <CheckCircle2 size={13} />
                <span>{formattedSavedTime ? `Saved • ${formattedSavedTime}` : 'Answer Recorded'}</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                <Clock size={12} />
                <span>Not answered yet</span>
              </span>
            )}
          </div>
        </div>

        {/* Mathematical & Scientific Notation Toolbar */}
        <div className="p-2.5 rounded-xl bg-white dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Sigma size={12} className="text-[#159A9C]" />
              <span>{isMathOrScience ? 'Math & Physics Notation Toolbar' : 'Quick Symbols'}</span>
            </span>
            <button
              type="button"
              onClick={() => setShowMathPreview((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-[#159A9C]"
            >
              {showMathPreview ? <EyeOff size={12} /> : <Eye size={12} />}
              <span>{showMathPreview ? 'Hide Formula Preview' : 'Preview Equations'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {THEORY_SYMBOL_TOOLBAR.map((sym) => (
              <button
                key={sym}
                type="button"
                disabled={disabled}
                onClick={() => insertAtCursor(sym)}
                className="px-2 py-1 text-xs font-mono rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[#102A43] dark:text-slate-200 hover:border-[#159A9C] hover:text-[#159A9C] disabled:opacity-50 transition"
              >
                {sym}
              </button>
            ))}
          </div>

          {isMathOrScience && (
            <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-100 dark:border-slate-800/80">
              <span className="text-[10px] font-semibold text-slate-400 mr-1">LaTeX:</span>
              {LATEX_SNIPPETS.slice(0, 10).map((snip) => (
                <button
                  key={snip.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => insertAtCursor(`$${snip.latex}$`)}
                  className="px-2 py-0.5 text-[11px] font-mono rounded bg-sky-500/10 border border-sky-500/25 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 transition"
                  title={`Insert ${snip.title}`}
                >
                  {snip.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Main Essay / Workings Textarea */}
        <textarea
          ref={textareaRef}
          rows={9}
          disabled={disabled}
          value={parsed.workings || ''}
          onChange={(e) => updateFields({ workings: e.target.value })}
          placeholder={
            isMathOrScience
              ? 'Type your step-by-step workings, formulas, equations (e.g. $x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$), and final units here...'
              : 'Write your complete answer here. Use paragraph breaks for sub-questions such as (a), (b), (i), and (ii)...'
          }
          className="w-full rounded-xl border border-amber-300/80 dark:border-slate-700 bg-white dark:bg-slate-950 p-4 sm:p-5 text-sm sm:text-base text-[#172B4D] dark:text-white leading-relaxed focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-amber-500 select-text"
        />

        {showMathPreview && parsed.workings.trim() && (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
              Live Formatted Answer Preview
            </span>
            <div className="text-sm leading-relaxed text-[#172B4D] dark:text-slate-100 whitespace-pre-wrap">
              <MathText text={parsed.workings} />
            </div>
          </div>
        )}

        {/* Final Answer & Optional Handwritten Workings */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Final Answer &amp; Unit (for calculative questions)
            </label>
            <input
              type="text"
              disabled={disabled}
              value={parsed.finalAnswer || ''}
              onChange={(e) => updateFields({ finalAnswer: e.target.value })}
              placeholder="e.g. 24.5 m/s² or x = 3, -2"
              className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-[#172B4D] dark:text-white focus:outline-none focus:border-amber-500 select-text"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Handwritten Workings Photo / PDF (Optional, max 5 MB)
            </label>
            <div className="flex items-center gap-2">
              <label
                className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition ${
                  disabled || isUploading
                    ? 'opacity-50 pointer-events-none bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-500'
                    : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-[#102A43] dark:text-slate-200 hover:border-amber-500'
                }`}
              >
                <Upload size={14} className="text-amber-600 dark:text-amber-400" />
                <span>
                  {isUploading
                    ? 'Uploading...'
                    : parsed.attachmentPath
                      ? 'Replace File'
                      : 'Upload Workings Photo / PDF'}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
              {parsed.attachmentPath && (
                <button
                  type="button"
                  onClick={() => updateFields({ attachmentPath: '', attachmentName: '' })}
                  title="Remove uploaded workings"
                  className="p-2.5 rounded-xl border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 transition"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>
        </div>

        {parsed.attachmentPath && (
          <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-teal-500/10 border border-teal-500/30 text-xs text-teal-700 dark:text-teal-300">
            <span className="inline-flex items-center gap-1.5 truncate">
              <Paperclip size={13} />
              <span>Attached: {parsed.attachmentName || 'Handwritten workings'}</span>
            </span>
            <button
              type="button"
              onClick={handlePreviewAttachment}
              className="font-bold underline ml-2 shrink-0"
            >
              Preview
            </button>
          </div>
        )}

        {uploadError && (
          <p className="text-xs text-rose-500 font-medium">{uploadError}</p>
        )}
      </div>
    </div>
  );
}
