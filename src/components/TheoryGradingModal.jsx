import React, { useEffect, useState } from 'react';
import { X, Sparkles, CheckCircle2, FileText, Paperclip, AlertCircle, Loader2 } from 'lucide-react';
import { parseTheoryResponse } from '../utils/theoryResponse';
import {
  getTheoryWorkingSignedUrl,
  gradeTheoryAttemptViaRpc,
  suggestTheoryGradeViaAi
} from '../services/supabaseService';
import MathText from './MathText';

export default function TheoryGradingModal({ exam, submission, onClose, onGraded }) {
  const snapshotsBySubj = submission?.examConfig?.questionSnapshots || {};
  const responses = submission?.examConfig?.responses || {};
  const existingGrades = submission?.examConfig?.theoryGrades || {};

  const theoryQuestions = [];
  Object.entries(snapshotsBySubj).forEach(([subId, list]) => {
    if (!Array.isArray(list)) return;
    list.forEach((q) => {
      if (q && q.questionFormat === 'theory') {
        theoryQuestions.push({ ...q, subjectId: subId });
      }
    });
  });

  const [grades, setGrades] = useState(() => {
    const init = {};
    theoryQuestions.forEach((q) => {
      const prev = existingGrades[q.id] || {};
      const maxMarks = Number(prev.maxMarks || q.marks || 10);
      init[q.id] = {
        awardedMarks: prev.awardedMarks !== undefined ? String(prev.awardedMarks) : '0',
        maxMarks,
        feedback: prev.feedback || '',
        gradedByAi: Boolean(prev.gradedByAi)
      };
    });
    return init;
  });

  const [attachmentUrls, setAttachmentUrls] = useState({});
  const [aiLoadingId, setAiLoadingId] = useState(null);
  const [aiNotice, setAiNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    let active = true;
    const loadSignedUrls = async () => {
      const urls = {};
      for (const q of theoryQuestions) {
        const parsed = parseTheoryResponse(responses[q.id]);
        if (parsed.attachmentPath) {
          const signed = await getTheoryWorkingSignedUrl(parsed.attachmentPath);
          if (signed) urls[q.id] = { url: signed, name: parsed.attachmentName || 'Attachment', path: parsed.attachmentPath };
        }
      }
      if (active) setAttachmentUrls(urls);
    };
    loadSignedUrls();
    return () => { active = false; };
  }, [submission?.id]);

  const handleGradeChange = (qid, patch) => {
    setGrades((prev) => ({
      ...prev,
      [qid]: { ...(prev[qid] || {}), ...patch }
    }));
  };

  const handleAiSuggest = async (q) => {
    setAiNotice('');
    setErrorMsg('');
    setAiLoadingId(q.id);
    const parsed = parseTheoryResponse(responses[q.id]);
    const maxMarks = Number(grades[q.id]?.maxMarks || q.marks || 10);
    const res = await suggestTheoryGradeViaAi({
      questionText: q.question,
      modelAnswer: q.explanation || '',
      maxMarks,
      studentWorkings: parsed.workings,
      finalAnswer: parsed.finalAnswer,
      attachmentPath: parsed.attachmentPath || null,
      institutionId: exam?.institutionId || null
    });
    setAiLoadingId(null);

    if (!res.success) {
      setAiNotice(res.error || 'AI Suggest Marks is unavailable right now. Please enter marks manually.');
      return;
    }

    handleGradeChange(q.id, {
      awardedMarks: String(res.suggestedMarks),
      feedback: [res.breakdown, res.feedback].filter(Boolean).join(' — '),
      gradedByAi: true
    });
  };

  const handleSaveGrades = async () => {
    setErrorMsg('');
    const payload = {};
    for (const q of theoryQuestions) {
      const g = grades[q.id] || {};
      const maxMarks = Number(g.maxMarks || q.marks || 10);
      const awarded = Number(g.awardedMarks);
      if (Number.isNaN(awarded) || awarded < 0 || awarded > maxMarks) {
        setErrorMsg(`Marks for question "${q.question.slice(0, 40)}..." must be between 0 and ${maxMarks}.`);
        return;
      }
      payload[q.id] = {
        awardedMarks: awarded,
        maxMarks,
        feedback: String(g.feedback || '').trim(),
        gradedByAi: Boolean(g.gradedByAi)
      };
    }

    setSaving(true);
    const res = await gradeTheoryAttemptViaRpc({
      attemptId: submission.attemptId || submission.id,
      theoryGrades: payload
    });
    setSaving(false);

    if (!res.success) {
      setErrorMsg(res.error?.message || 'Could not save theory grades.');
      return;
    }

    if (onGraded) onGraded(res.data);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <FileText size={18} className="text-amber-400" />
              <span>Grade Theory &amp; Calculative Responses</span>
            </h3>
            <p className="text-xs text-slate-400">
              Candidate: <strong className="text-white">{submission.fullName}</strong> • {exam?.title}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white transition"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {aiNotice && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-300 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{aiNotice}</span>
            </div>
          )}
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {theoryQuestions.length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-sm">
              No theory questions found in this attempt&apos;s snapshot.
            </div>
          ) : (
            theoryQuestions.map((q, idx) => {
              const parsed = parseTheoryResponse(responses[q.id]);
              const g = grades[q.id] || { awardedMarks: '0', maxMarks: q.marks || 10, feedback: '' };
              const att = attachmentUrls[q.id];
              const isPdf = att?.name?.toLowerCase().endsWith('.pdf');

              return (
                <div key={q.id} className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                        Theory Q{idx + 1} • {q.subjectId} • Max {g.maxMarks} Marks
                      </span>
                      <div className="text-sm text-white font-medium">
                        <MathText text={q.question} />
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={aiLoadingId === q.id}
                      onClick={() => handleAiSuggest(q)}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-indigo-300 text-xs font-semibold transition disabled:opacity-50"
                      title="Optional: requires GEMINI_API_KEY secret on Supabase Edge Functions"
                    >
                      {aiLoadingId === q.id ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                      <span>AI Suggest Marks</span>
                    </button>
                  </div>

                  {q.explanation && (
                    <div className="p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/20 text-xs text-emerald-200 space-y-1">
                      <span className="font-bold uppercase tracking-wider text-[10px] text-emerald-400 block">
                        Model Answer &amp; Marking Scheme
                      </span>
                      <div className="whitespace-pre-wrap"><MathText text={q.explanation} /></div>
                    </div>
                  )}

                  <div className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-2">
                    <span className="font-bold uppercase tracking-wider text-[10px] text-sky-400 block">
                      Student Response
                    </span>
                    <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {parsed.workings || <span className="italic text-slate-500">No typed workings submitted.</span>}
                    </p>
                    {parsed.finalAnswer && (
                      <div className="text-xs text-sky-300 font-mono pt-1 border-t border-slate-800">
                        Final Answer: {parsed.finalAnswer}
                      </div>
                    )}
                    {att && (
                      <div className="pt-2 border-t border-slate-800 space-y-2">
                        <a
                          href={att.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-400 hover:underline"
                        >
                          <Paperclip size={13} />
                          <span>Open Handwritten Workings ({att.name})</span>
                        </a>
                        {!isPdf && (
                          <img
                            src={att.url}
                            alt="Student handwritten workings"
                            className="max-h-64 rounded-lg border border-slate-700 object-contain bg-white"
                          />
                        )}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                        Awarded Marks (0 – {g.maxMarks})
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={g.maxMarks}
                        step="0.5"
                        value={g.awardedMarks}
                        onChange={(e) => handleGradeChange(q.id, { awardedMarks: e.target.value, gradedByAi: false })}
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-white"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                        Teacher Remark / Breakdown (Optional)
                      </label>
                      <input
                        type="text"
                        value={g.feedback}
                        onChange={(e) => handleGradeChange(q.id, { feedback: e.target.value })}
                        placeholder="e.g. Correct formula & substitution; minor unit slip (-1)"
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white"
                      />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-800 flex items-center justify-end gap-3 bg-slate-950/60">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
          >
            Cancel
          </button>
          {theoryQuestions.length > 0 && (
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveGrades}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 transition"
            >
              <CheckCircle2 size={15} />
              <span>{saving ? 'Saving Grades...' : 'Save Theory Grades'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
