import React, { useState } from 'react';
import { 
  CheckCircle2, XCircle, Lightbulb, Sparkles, Flag, 
  Check, ChevronLeft, ChevronRight, HelpCircle 
} from 'lucide-react';
import MathText from './MathText';

/**
 * Question Component
 * Standardized CBT Question rendering component with integrated KaTeX library support.
 * Renders LaTeX formatting in:
 * - Question prompts
 * - Passage / reading contexts
 * - Options (A, B, C, D)
 * - Hints
 * - Step-by-step explanations & solutions
 * 
 * Modes:
 * - 'exam': Official timed CBT mode (keyboard shortcuts, flagged indicator)
 * - 'practice': Interactive self-paced practice (hint toggle, check answer, solution breakdown)
 * - 'review': Result analytics breakdown (shows student choice vs correct answer, full solution)
 * - 'preview': Compact card for Question Bank and PDF imports
 */
export default function Question({
  question,
  questionNumber,
  totalQuestions,
  selectedOption,
  onSelectOption,
  mode = 'practice', // 'exam' | 'practice' | 'review' | 'preview'
  isAnswerChecked = false,
  onCheckAnswer,
  onNext,
  onPrev,
  isFirst = false,
  isLast = false,
  isFlagged = false,
  onToggleFlag,
  studentAnswer,
  showHintByDefault = false,
  showExplanationByDefault = false,
  disabled = false,
  subjectName,
  className = '',
  customActions = null
}) {
  const [showHint, setShowHint] = useState(showHintByDefault);

  if (!question) {
    return (
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-8 text-center text-slate-400">
        No question data provided.
      </div>
    );
  }

  // Fallbacks & normalized label comparison
  const normLabel = (v) => String(v || '').trim().toUpperCase();
  const isTheory = question.questionFormat === 'theory';
  const diagramSrc = question.diagramUrl || question.imageUrl || '';
  const options = question.options || [];
  const correctOption = question.correctOption;
  const activeSelection = mode === 'review' ? studentAnswer : selectedOption;
  const isCorrectReview = !isTheory && Boolean(correctOption) && normLabel(studentAnswer) === normLabel(correctOption);
  const isSkippedReview = mode === 'review' && !studentAnswer;

  return (
    <div className={`space-y-5 ${className}`}>
      {/* 1. Header Row (Question Number, Subject, Difficulty, Flag) */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-[#E2E8F0] dark:border-slate-800">
        <div className="flex items-center gap-2.5 flex-wrap">
          {questionNumber !== undefined && (
            <span className="text-xs uppercase font-bold tracking-wider text-[#102A43] dark:text-teal-300 font-mono">
              Question {questionNumber} {totalQuestions ? `of ${totalQuestions}` : ''}
            </span>
          )}

          {subjectName && (
            <>
              <span className="text-xs text-[#CBD5E1] dark:text-slate-600">•</span>
              <span className="text-xs text-[#64748B] dark:text-slate-400 font-medium">
                {subjectName}
              </span>
            </>
          )}

          {question.difficulty && (
            <span className={`px-2 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wider ${
              question.difficulty === 'Beginner'
                ? 'bg-[#16A34A]/10 text-[#16A34A] border border-[#16A34A]/25 dark:bg-emerald-500/15 dark:text-emerald-400'
                : question.difficulty === 'Advanced'
                ? 'bg-[#D97706]/10 text-[#D97706] border border-[#D97706]/25 dark:bg-amber-500/15 dark:text-amber-400'
                : 'bg-[#159A9C]/10 text-[#159A9C] border border-[#159A9C]/25 dark:bg-sky-500/15 dark:text-sky-400'
            }`}>
              {question.difficulty}
            </span>
          )}

          {question.topic && (
            <span className="hidden sm:inline-block text-xs text-[#64748B] dark:text-slate-400 italic">
              ({question.topic})
            </span>
          )}
        </div>

        {/* Right side controls: Flag for exam, Hint toggle for practice, Status for review */}
        <div className="flex items-center gap-2">
          {mode === 'exam' && onToggleFlag && (
            <button
              type="button"
              onClick={onToggleFlag}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                isFlagged
                  ? 'bg-[#F28C28]/15 text-[#D97706] border-[#F28C28] dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500'
                  : 'bg-white text-[#64748B] border-[#E2E8F0] hover:text-[#D97706] hover:border-[#F28C28]/50 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
              }`}
            >
              <Flag size={14} className={isFlagged ? 'fill-[#F28C28] text-[#F28C28]' : ''} />
              <span>{isFlagged ? 'Flagged [R]' : 'Flag for Review [R]'}</span>
            </button>
          )}

          {mode === 'practice' && question.hint && (
            <button
              onClick={() => setShowHint(!showHint)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                showHint
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-slate-400 hover:text-amber-300 hover:bg-slate-800/80'
              }`}
            >
              <Lightbulb size={14} className={showHint ? 'fill-amber-400 text-amber-400' : ''} />
              <span>{showHint ? 'Hide Hint' : 'Need a Hint?'}</span>
            </button>
          )}

          {mode === 'review' && (
            <div>
              {isTheory ? (
                <span className="px-2.5 py-1 rounded-md font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs">
                  WASSCE Theory ({question.marks || 10} Marks)
                </span>
              ) : isCorrectReview ? (
                <span className="px-2.5 py-1 rounded-md font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-xs flex items-center gap-1">
                  <CheckCircle2 size={13} />
                  <span>Correct (+1)</span>
                </span>
              ) : isSkippedReview ? (
                <span className="px-2.5 py-1 rounded-md font-bold bg-slate-800 text-slate-400 border border-slate-700 text-xs">
                  Unanswered / Skipped
                </span>
              ) : (
                <span className="px-2.5 py-1 rounded-md font-bold bg-rose-500/15 text-rose-400 border border-rose-500/30 text-xs flex items-center gap-1">
                  <XCircle size={13} />
                  <span>Incorrect (Chose {studentAnswer || 'None'})</span>
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 2. Hint Drawer (LaTeX Supported) */}
      {showHint && question.hint && (
        <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs sm:text-sm flex items-start gap-2.5 animate-in fade-in duration-200">
          <Lightbulb size={18} className="shrink-0 text-amber-400 mt-0.5" />
          <div className="leading-relaxed">
            <span className="font-bold text-amber-300 mr-1.5">Examination Hint:</span>
            <MathText text={question.hint} />
          </div>
        </div>
      )}

      {/* 3. Reading Passage / Context (LaTeX Supported) */}
      {question.passage && (
        <div className="p-4 bg-[#F8FAFC] dark:bg-slate-950/70 rounded-xl border border-[#E2E8F0] dark:border-slate-800 text-[14px] text-[#172B4D] dark:text-slate-300 leading-relaxed overflow-x-auto">
          <span className="font-semibold text-[#102A43] dark:text-teal-300 mr-1.5">Passage:</span>
          <MathText text={question.passage} />
        </div>
      )}

      {/* 4. Main Question Prompt (LaTeX Supported) */}
      <div className="text-[16px] sm:text-[17px] font-medium text-[#172B4D] dark:text-white leading-relaxed max-w-full min-w-0 break-words overflow-x-auto">
        <MathText text={question.question} />
      </div>

      {/* 4b. Question Diagram / Figure (If Attached) */}
      {diagramSrc && (
        <div className="p-3 bg-white rounded-xl border border-[#E2E8F0] dark:border-slate-700 inline-block max-w-full">
          <img
            src={diagramSrc}
            alt="Question figure or diagram"
            className="max-h-72 w-auto object-contain rounded-lg mx-auto"
          />
        </div>
      )}

      {/* 5. Theory Response Box OR Objective Options List */}
      {isTheory ? (
        <div className="space-y-3 pt-1">
          {mode === 'exam' || mode === 'practice' ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold uppercase tracking-wider text-[#102A43] dark:text-amber-400">
                  Your Theory / Essay Response ({question.marks || 10} Marks)
                </span>
                <span className="text-[#64748B] dark:text-slate-400 text-[11px]">Show clear steps, formulas, or explanations</span>
              </div>
              <textarea
                rows={6}
                disabled={disabled || (mode === 'practice' && isAnswerChecked)}
                value={typeof activeSelection === 'string' ? activeSelection : ''}
                onChange={(e) => onSelectOption && onSelectOption(e.target.value)}
                placeholder="Type your full theory answer and workings here..."
                className="w-full bg-white dark:bg-slate-950 border border-[#E2E8F0] dark:border-slate-700 rounded-xl p-4 text-sm text-[#172B4D] dark:text-white focus:outline-none focus:border-[#159A9C] leading-relaxed select-text"
              />
            </div>
          ) : mode === 'review' ? (
            <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-slate-950/70 border border-[#E2E8F0] dark:border-slate-800 space-y-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400 block">
                Your Submitted Response:
              </span>
              <p className="text-sm text-[#172B4D] dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                {studentAnswer ? studentAnswer : <span className="italic text-[#64748B]">No response typed.</span>}
              </p>
            </div>
          ) : null}
        </div>
      ) : (
      <div className="space-y-3 pt-1">
        {options.map((opt) => {
          const isSelected = Boolean(activeSelection) && normLabel(activeSelection) === normLabel(opt.label);
          const isCorrect = Boolean(correctOption) && normLabel(correctOption) === normLabel(opt.label);

          // Styling logic by mode
          let optionStyle =
            'bg-white hover:bg-[#F8FAFC] border-[#E2E8F0] text-[#172B4D] dark:bg-slate-950/60 dark:hover:bg-slate-800/60 dark:border-slate-800 dark:text-slate-200';
          let badgeStyle =
            'bg-[#F1F5F9] text-[#102A43] group-hover:bg-[#E2E8F0] dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-slate-700';

          if (mode === 'exam') {
            if (isSelected) {
              optionStyle =
                'bg-[#159A9C]/10 border-[#159A9C] text-[#102A43] ring-1 ring-[#159A9C] dark:bg-teal-950/50 dark:border-[#159A9C] dark:text-white';
              badgeStyle = 'bg-[#159A9C] text-white';
            }
          } else if (mode === 'practice') {
            if (isAnswerChecked) {
              if (isCorrect) {
                optionStyle = 'bg-[#16A34A]/10 border-[#16A34A] text-[#172B4D] dark:text-emerald-200 font-medium';
                badgeStyle = 'bg-[#16A34A] text-white';
              } else if (isSelected && !isCorrect) {
                optionStyle = 'bg-[#DC2626]/10 border-[#DC2626] text-[#172B4D] dark:text-rose-200';
                badgeStyle = 'bg-[#DC2626] text-white';
              } else {
                optionStyle = 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B] opacity-70 dark:bg-slate-900/40 dark:border-slate-800 dark:text-slate-500';
                badgeStyle = 'bg-[#E2E8F0] text-[#64748B] dark:bg-slate-800 dark:text-slate-500';
              }
            } else if (isSelected) {
              optionStyle =
                'bg-[#159A9C]/10 border-[#159A9C] text-[#102A43] ring-1 ring-[#159A9C] dark:bg-teal-950/50 dark:text-white';
              badgeStyle = 'bg-[#159A9C] text-white';
            }
          } else if (mode === 'review') {
            if (isCorrect) {
              optionStyle = 'bg-[#16A34A]/10 border-[#16A34A] text-[#172B4D] dark:text-emerald-200 font-semibold';
              badgeStyle = 'bg-[#16A34A] text-white';
            } else if (isSelected && !isCorrect) {
              optionStyle = 'bg-[#DC2626]/10 border-[#DC2626] text-[#172B4D] dark:text-rose-200';
              badgeStyle = 'bg-[#DC2626] text-white';
            } else {
              optionStyle = 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B] dark:bg-slate-950/40 dark:border-slate-800/80 dark:text-slate-400';
              badgeStyle = 'bg-[#E2E8F0] text-[#64748B] dark:bg-slate-800 dark:text-slate-500';
            }
          } else if (mode === 'preview') {
            if (isCorrect) {
              optionStyle = 'bg-[#16A34A]/10 border-[#16A34A] text-[#172B4D] dark:text-emerald-200 font-medium';
              badgeStyle = 'bg-[#16A34A] text-white';
            }
          }

          const isClickable = !disabled && (mode === 'exam' || (mode === 'practice' && !isAnswerChecked));

          return (
            <button
              key={opt.label}
              type="button"
              disabled={!isClickable}
              onClick={() => onSelectOption && onSelectOption(opt.label)}
              aria-pressed={mode === 'exam' ? isSelected : undefined}
              className={`w-full text-left p-4 rounded-xl border transition-colors flex items-start gap-3.5 group ${optionStyle} ${
                !isClickable ? 'cursor-default' : 'cursor-pointer'
              }`}
            >
              {/* Option Key Badge */}
              <span className={`w-8 h-8 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 font-mono transition-colors ${badgeStyle}`}>
                {opt.label}
              </span>

              {/* Option Content with KaTeX Math Formatting */}
              <span className="text-[14px] sm:text-[15px] pt-1 flex-1 min-w-0 break-words leading-relaxed overflow-x-auto">
                <MathText text={opt.text} />
              </span>

              {/* Visual State Indicators */}
              {mode === 'exam' && isSelected && (
                <CheckCircle2 size={18} className="text-[#159A9C] shrink-0 mt-1" />
              )}
              {(mode === 'practice' && isAnswerChecked || mode === 'review') && isCorrect && (
                <CheckCircle2 size={18} className="text-emerald-400 shrink-0 mt-1" />
              )}
              {(mode === 'practice' && isAnswerChecked || mode === 'review') && isSelected && !isCorrect && (
                <XCircle size={18} className="text-rose-400 shrink-0 mt-1" />
              )}
              {mode === 'preview' && isCorrect && (
                <span className="text-[10px] uppercase font-bold text-emerald-400 bg-emerald-500/20 px-2 py-0.5 rounded shrink-0 mt-1">
                  Key
                </span>
              )}
            </button>
          );
        })}
      </div>
      )}

      {/* 6. Step-by-Step Solution & Official Explanation (LaTeX Supported) */}
      {((mode === 'practice' && isAnswerChecked) || (mode === 'review') || showExplanationByDefault) && question.explanation && (
        <div className="p-4 sm:p-5 rounded-xl bg-slate-900/90 border border-sky-500/30 space-y-2 animate-in fade-in duration-200">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-sky-400">
              <Sparkles size={16} />
              <span>{isTheory ? 'Model Answer & Marking Scheme' : 'Official Solution & Explanation'}</span>
            </div>
            {!isTheory && correctOption && (
              <span className="text-xs text-slate-300">
                Correct Option: <strong className="text-emerald-400 font-mono font-bold text-sm">[{correctOption}]</strong>
              </span>
            )}
          </div>
          <div className="text-xs sm:text-sm text-slate-200 leading-relaxed pt-1">
            <MathText text={question.explanation} />
          </div>
        </div>
      )}

      {/* 7. Action Bar for Practice Mode (Check Answer / Next) */}
      {mode === 'practice' && (
        <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {onPrev && (
              <button
                type="button"
                onClick={onPrev}
                disabled={isFirst}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-700 text-slate-300 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center gap-1.5"
              >
                <ChevronLeft size={16} />
                <span>Previous</span>
              </button>
            )}

            {onNext && (
              <button
                type="button"
                onClick={onNext}
                disabled={isLast}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-700 text-slate-300 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center gap-1.5"
              >
                <span>Next</span>
                <ChevronRight size={16} />
              </button>
            )}
          </div>

          <div>
            {!isAnswerChecked ? (
              <button
                type="button"
                onClick={onCheckAnswer}
                disabled={!selectedOption}
                className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-sky-600 hover:bg-sky-500 text-white shadow-md shadow-sky-600/30 disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                Check Answer
              </button>
            ) : (
              <button
                type="button"
                onClick={onNext}
                disabled={isLast}
                className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-600/30 disabled:opacity-40 transition flex items-center gap-1.5"
              >
                <span>Continue to Next</span>
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Custom slotted actions if passed */}
      {customActions}
    </div>
  );
}

// Subcomponents export for specialized layouts
export { MathText };
