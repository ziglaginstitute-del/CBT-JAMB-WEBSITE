import React, { useState, useEffect, useMemo, Suspense, lazy } from 'react';
import { 
  Plus, Search, Filter, BookOpen, Trash2, Edit3, 
  FileUp, CheckCircle2, AlertCircle, X, Check, 
  Sparkles, Layers, Award, ChevronDown, ChevronUp, Copy,
  Usb, HardDrive, Lock, Unlock, Monitor, Download, Upload, ShieldAlert, Image as ImageIcon,
  BarChart3, Tag
} from 'lucide-react';
import { DIFFICULTIES } from '../data/questions';
import { 
  getQuestionBank, addQuestion, updateQuestion, 
  deleteQuestion, bulkDeleteQuestions, bulkSetQuestionsMockOnly, bulkClassifyQuestions,
  saveQuestionBank, syncFromSupabase,
  exportQuestionBankUSB, importQuestionBankUSB, toggleExamKioskMode, isElectronApp,
  getAllSubjects, getCandidates, getSubjectTopics, addSubjectTopic
} from '../utils/storage';
import { computeQuestionBankAnalytics } from '../utils/questionAnalytics';
import { autoFormatLatexString } from '../utils/latexHelper';
import { readDiagramFileAsDataUrl } from '../utils/imageHelper';
import LatexEditorToolbar from './LatexEditorToolbar';
const PDFQuestionUploader = lazy(() => import('./PDFQuestionUploader'));
import MathText from './MathText';
import Question from './Question';

export default function QuestionBankManager() {
  const [questionBank, setQuestionBank] = useState({});
  const [allSubjects, setAllSubjects] = useState(() => getAllSubjects());
  const [selectedSubjectFilter, setSelectedSubjectFilter] = useState('all');
  const [selectedDiffFilter, setSelectedDiffFilter] = useState('All');
  const [selectedStandardFilter, setSelectedStandardFilter] = useState('All'); // 'All' | 'UTME' | 'WASSCE'
  const [selectedFormatFilter, setSelectedFormatFilter] = useState('All'); // 'All' | 'objective' | 'theory'
  const [selectedVisibilityFilter, setSelectedVisibilityFilter] = useState('All'); // 'All' | 'general' | 'mockOnly' | 'unclassified'
  const [showAnalyticsPanel, setShowAnalyticsPanel] = useState(false);
  const [bulkTopicInput, setBulkTopicInput] = useState('');
  const [bulkSubtopicInput, setBulkSubtopicInput] = useState('');
  const [showBulkClassifyBox, setShowBulkClassifyBox] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isCreatorOpen, setIsCreatorOpen] = useState(false);
  const [isImporterOpen, setIsImporterOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [selectedQuestionIds, setSelectedQuestionIds] = useState([]);

  // Desktop Offline / USB / Lockdown Examination Mode States
  const [isKioskMode, setIsKioskMode] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const isElectron = isElectronApp();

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
        reloadBank();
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

  // Form State for Question Creator / Editor
  const [formSubject, setFormSubject] = useState('english');
  const [formDifficulty, setFormDifficulty] = useState('Intermediate');
  const [formTopic, setFormTopic] = useState('');
  const [formSubtopic, setFormSubtopic] = useState('');
  const [formPassage, setFormPassage] = useState('');
  const [formQuestion, setFormQuestion] = useState('');
  const [formOptA, setFormOptA] = useState('');
  const [formOptB, setFormOptB] = useState('');
  const [formOptC, setFormOptC] = useState('');
  const [formOptD, setFormOptD] = useState('');
  const [formCorrectKey, setFormCorrectKey] = useState('A');
  const [formHint, setFormHint] = useState('');
  const [formExplanation, setFormExplanation] = useState('');
  const [formExamStandard, setFormExamStandard] = useState('UTME'); // 'UTME' | 'WASSCE' | 'ALL'
  const [formQuestionFormat, setFormQuestionFormat] = useState('objective'); // 'objective' | 'theory'
  const [formMarks, setFormMarks] = useState(10);
  const [formDiagramUrl, setFormDiagramUrl] = useState('');
  const [formSolutionImageUrl, setFormSolutionImageUrl] = useState('');
  const [formMockOnly, setFormMockOnly] = useState(false);
  const [formError, setFormError] = useState('');

  // Load question bank on mount
  useEffect(() => {
    reloadBank();
  }, []);

  const reloadBank = () => {
    setQuestionBank(getQuestionBank());
    setAllSubjects(getAllSubjects());
    syncFromSupabase().then(() => {
      setQuestionBank(getQuestionBank());
      setAllSubjects(getAllSubjects());
    }).catch(() => {});
  };

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  // Open Creator for a new question
  const handleOpenCreate = () => {
    setEditingQuestion(null);
    setFormSubject(selectedSubjectFilter === 'all' ? 'english' : selectedSubjectFilter);
    setFormDifficulty('Intermediate');
    setFormTopic('');
    setFormSubtopic('');
    setFormPassage('');
    setFormQuestion('');
    setFormOptA('');
    setFormOptB('');
    setFormOptC('');
    setFormOptD('');
    setFormCorrectKey('A');
    setFormHint('');
    setFormExplanation('');
    setFormExamStandard('UTME');
    setFormQuestionFormat('objective');
    setFormMarks(10);
    setFormDiagramUrl('');
    setFormSolutionImageUrl('');
    setFormMockOnly(selectedVisibilityFilter === 'mockOnly');
    setFormError('');
    setIsCreatorOpen(true);
  };

  // Open Editor for an existing question
  const handleOpenEdit = (q) => {
    setEditingQuestion(q);
    setFormSubject(q.subject || 'english');
    setFormDifficulty(q.difficulty || 'Intermediate');
    setFormTopic(q.topic || '');
    setFormSubtopic(q.subtopic || '');
    setFormPassage(q.passage || '');
    setFormQuestion(q.question || '');
    setFormOptA(q.options?.find(o => o.label === 'A')?.text || '');
    setFormOptB(q.options?.find(o => o.label === 'B')?.text || '');
    setFormOptC(q.options?.find(o => o.label === 'C')?.text || '');
    setFormOptD(q.options?.find(o => o.label === 'D')?.text || '');
    setFormCorrectKey(q.correctOption || 'A');
    setFormHint(q.hint || '');
    setFormExplanation(q.explanation || '');
    setFormExamStandard(q.examStandard || 'UTME');
    setFormQuestionFormat(q.questionFormat || 'objective');
    setFormMarks(q.marks || 10);
    setFormDiagramUrl(q.diagramUrl || q.imageUrl || '');
    setFormSolutionImageUrl(q.solutionImageUrl || '');
    setFormMockOnly(Boolean(q.mockOnly));
    setFormError('');
    setIsCreatorOpen(true);
  };

  const handleDiagramUpload = async (e) => {
    const imgFile = e.target.files?.[0];
    if (!imgFile) return;
    try {
      const dataUrl = await readDiagramFileAsDataUrl(imgFile);
      setFormDiagramUrl(dataUrl);
    } catch (err) {
      setFormError('Could not load diagram image: ' + err.message);
    } finally {
      e.target.value = '';
    }
  };

  const handleSolutionImageUpload = async (e) => {
    const imgFile = e.target.files?.[0];
    if (!imgFile) return;
    try {
      const dataUrl = await readDiagramFileAsDataUrl(imgFile);
      setFormSolutionImageUrl(dataUrl);
    } catch (err) {
      setFormError('Could not load solution image: ' + err.message);
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveQuestion = (e) => {
    e.preventDefault();
    if (!formQuestion.trim()) {
      setFormError('Please enter the question text.');
      return;
    }
    if (formQuestionFormat === 'objective' && (!formOptA.trim() || !formOptB.trim())) {
      setFormError('Options A and B are mandatory for Objective (MCQ) questions.');
      return;
    }

    const payload = {
      subject: formSubject,
      difficulty: formDifficulty,
      examStandard: formExamStandard,
      questionFormat: formQuestionFormat,
      mockOnly: formMockOnly,
      marks: formQuestionFormat === 'theory' ? (Number(formMarks) || 10) : 1,
      topic: formTopic.trim(),
      subtopic: formSubtopic.trim(),
      passage: formPassage.trim(),
      diagramUrl: formDiagramUrl || '',
      solutionImageUrl: formSolutionImageUrl || '',
      question: formQuestion.trim(),
      options: formQuestionFormat === 'theory'
        ? []
        : [
            { label: 'A', text: formOptA.trim() },
            { label: 'B', text: formOptB.trim() },
            { label: 'C', text: formOptC.trim() || 'Option C' },
            { label: 'D', text: formOptD.trim() || 'Option D' },
          ],
      correctOption: formQuestionFormat === 'theory' ? null : formCorrectKey,
      hint: formHint.trim(),
      explanation: formExplanation.trim() || 'Official PrepCBT explanation.'
    };

    if (editingQuestion) {
      updateQuestion(editingQuestion.id, payload);
      showToast('Question updated successfully!');
    } else {
      addQuestion(payload);
      showToast('New question added to Question Bank!');
    }

    reloadBank();
    setIsCreatorOpen(false);
  };

  const handleDelete = (id) => {
    if (window.confirm('Are you sure you want to delete this question from the Question Bank?')) {
      deleteQuestion(id);
      setSelectedQuestionIds(prev => prev.filter(item => item !== id));
      reloadBank();
      showToast('Question deleted.');
    }
  };

  const toggleSelectQuestion = (id) => {
    setSelectedQuestionIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleToggleSelectAllFiltered = () => {
    const visibleIds = filteredQuestions.map(q => q.id).filter(Boolean);
    const allSelected = visibleIds.length > 0 && visibleIds.every(id => selectedQuestionIds.includes(id));
    if (allSelected) {
      setSelectedQuestionIds(prev => prev.filter(id => !visibleIds.includes(id)));
    } else {
      setSelectedQuestionIds(prev => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleBulkDelete = () => {
    if (selectedQuestionIds.length === 0) return;
    if (window.confirm(`Are you sure you want to permanently delete ${selectedQuestionIds.length} selected question(s) from the Question Bank?`)) {
      const count = bulkDeleteQuestions(selectedQuestionIds);
      setSelectedQuestionIds([]);
      reloadBank();
      showToast(`Deleted ${count} selected question(s) from the Question Bank.`);
    }
  };

  const handleBulkSetMockOnly = (mockOnly) => {
    if (selectedQuestionIds.length === 0) return;
    const count = bulkSetQuestionsMockOnly(selectedQuestionIds, mockOnly);
    setSelectedQuestionIds([]);
    reloadBank();
    showToast(
      mockOnly
        ? `Moved ${count} question(s) to Scheduled Mock Only (hidden from General Practice).`
        : `Pushed ${count} question(s) to the General Question Bank.`
    );
  };

  const handleBulkClassify = (e) => {
    e.preventDefault();
    if (selectedQuestionIds.length === 0) return;
    if (!bulkTopicInput.trim() && !bulkSubtopicInput.trim()) return;
    const count = bulkClassifyQuestions(selectedQuestionIds, {
      topic: bulkTopicInput,
      subtopic: bulkSubtopicInput
    });
    setSelectedQuestionIds([]);
    setBulkTopicInput('');
    setBulkSubtopicInput('');
    setShowBulkClassifyBox(false);
    reloadBank();
    showToast(`Classified ${count} selected question(s) with Topic/Subtopic metadata.`);
  };

  const handleToggleSingleMockOnly = (q) => {
    const nextMockOnly = !q.mockOnly;
    bulkSetQuestionsMockOnly([q.id], nextMockOnly);
    reloadBank();
    showToast(
      nextMockOnly
        ? 'Question secluded for Scheduled Mocks only.'
        : 'Question pushed to General Question Bank.'
    );
  };

  // Flatten and filter questions
  const allQuestions = useMemo(() => {
    const list = [];
    Object.keys(questionBank).forEach(subKey => {
      const questions = questionBank[subKey] || [];
      questions.forEach(q => {
        list.push({ ...q, subject: q.subject || subKey });
      });
    });
    return list;
  }, [questionBank]);

  const analytics = useMemo(() => {
    return computeQuestionBankAnalytics(questionBank, getCandidates());
  }, [questionBank]);

  const filteredQuestions = useMemo(() => {
    return allQuestions.filter(q => {
      const matchSubject = selectedSubjectFilter === 'all' || q.subject === selectedSubjectFilter;
      const matchDiff = selectedDiffFilter === 'All' || q.difficulty === selectedDiffFilter;
      const qStd = q.examStandard || 'ALL';
      const matchStandard = selectedStandardFilter === 'All' || qStd === selectedStandardFilter || qStd === 'ALL';
      const qFmt = q.questionFormat || 'objective';
      const matchFormat = selectedFormatFilter === 'All' || qFmt === selectedFormatFilter;
      const isUnclassified = !q.topic || !q.topic.trim() || q.topic.trim().toLowerCase() === 'general' || !q.subtopic || !q.subtopic.trim();
      const matchVisibility =
        selectedVisibilityFilter === 'All' ||
        (selectedVisibilityFilter === 'mockOnly'
          ? Boolean(q.mockOnly)
          : selectedVisibilityFilter === 'unclassified'
          ? isUnclassified
          : !q.mockOnly);
      const matchQuery = !searchQuery.trim() || 
        q.question.toLowerCase().includes(searchQuery.toLowerCase()) ||
        q.explanation?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        q.topic?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        q.subtopic?.toLowerCase().includes(searchQuery.toLowerCase());

      return matchSubject && matchDiff && matchStandard && matchFormat && matchVisibility && matchQuery;
    });
  }, [allQuestions, selectedSubjectFilter, selectedDiffFilter, selectedStandardFilter, selectedFormatFilter, selectedVisibilityFilter, searchQuery]);

  // Statistics
  const totalQuestions = allQuestions.length;
  const beginnerCount = allQuestions.filter(q => q.difficulty === 'Beginner').length;
  const intermediateCount = allQuestions.filter(q => q.difficulty === 'Intermediate').length;
  const advancedCount = allQuestions.filter(q => q.difficulty === 'Advanced').length;

  return (
    <div className="max-w-7xl mx-auto px-4 py-8 space-y-6">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-600 text-white px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs font-bold animate-in fade-in slide-in-from-bottom-2 duration-150">
          <CheckCircle2 size={16} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Top Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6 shadow-xl">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded text-xs font-bold uppercase tracking-wider bg-sky-500/15 text-sky-400 border border-sky-500/30">
              Admin & Teacher Portal
            </span>
            <span className="text-xs text-slate-400">Dynamic Storage</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white mt-1">
            Question Bank Manager
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl">
            Author past questions, upload official JAMB/WASSCE past question PDFs, manage topics, and configure question repositories for scheduled mock exams.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowAnalyticsPanel(!showAnalyticsPanel)}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold border transition ${
              showAnalyticsPanel
                ? 'bg-indigo-600 text-white border-indigo-500 shadow-lg shadow-indigo-600/25'
                : 'bg-slate-800 hover:bg-slate-700 text-indigo-300 border-slate-700'
            }`}
          >
            <BarChart3 size={16} />
            <span>{showAnalyticsPanel ? 'Hide Intelligence' : 'Question Intelligence'}</span>
          </button>

          <button
            onClick={() => setIsImporterOpen(!isImporterOpen)}
            className="flex items-center gap-2 px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-sky-400 rounded-xl text-xs sm:text-sm font-bold border border-slate-700 transition"
          >
            <FileUp size={16} />
            <span>{isImporterOpen ? 'Close PDF Importer' : 'Import PDF / Bulk Text'}</span>
          </button>

          <button
            onClick={handleOpenCreate}
            className="flex items-center gap-2 px-5 py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs sm:text-sm font-bold shadow-lg shadow-sky-600/30 transition hover:scale-[1.02]"
          >
            <Plus size={16} />
            <span>Create Question</span>
          </button>
        </div>
      </div>

      {/* Phase 4: Intelligent Question Bank Analytics Panel */}
      {showAnalyticsPanel && (
        <div className="bg-slate-900 border border-indigo-500/30 rounded-2xl p-6 space-y-5 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
            <div>
              <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
                <BarChart3 size={18} className="text-indigo-400" />
                <span>Intelligent Question Bank Analytics</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Empirical performance, distractor distribution, topic/subtopic coverage, and sample-size-guarded quality indicators.
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="px-3 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold">
                Fully Classified: {analytics.classificationSummary.classifiedQuestions}/{analytics.classificationSummary.totalQuestions}
              </span>
              <span className="px-3 py-1.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold">
                Needs Topic/Subtopic: {analytics.classificationSummary.needsClassification}
              </span>
            </div>
          </div>

          {/* Topic & Subtopic Response Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-sky-400">
                Topic-Level Response Analysis ({analytics.topicAnalytics.length})
              </h3>
              <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                {analytics.topicAnalytics.slice(0, 12).map((t, idx) => (
                  <div key={idx} className="flex items-center justify-between text-xs p-2 rounded-lg bg-slate-900 border border-slate-800">
                    <div>
                      <span className="font-semibold text-white">{t.topic}</span>
                      <span className="text-[11px] text-slate-400 ml-2">({t.subject} • {t.questionCount} Qs)</span>
                    </div>
                    <div className="font-mono text-right">
                      {t.attempts > 0 ? (
                        <span className={t.correctRate >= 60 ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                          {t.correctRate}% ({t.correctCount}/{t.attempts})
                        </span>
                      ) : (
                        <span className="text-slate-500">No attempts yet</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-400">
                Subtopic-Level Response Analysis ({analytics.subtopicAnalytics.length})
              </h3>
              <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                {analytics.subtopicAnalytics.length === 0 ? (
                  <p className="text-xs text-slate-500 italic py-4">
                    No subtopics tagged yet. Use &quot;Needs Classification&quot; + Bulk Classify or edit questions to add subtopics.
                  </p>
                ) : (
                  analytics.subtopicAnalytics.slice(0, 12).map((st, idx) => (
                    <div key={idx} className="flex items-center justify-between text-xs p-2 rounded-lg bg-slate-900 border border-slate-800">
                      <div>
                        <span className="font-semibold text-white">{st.subtopic}</span>
                        <span className="text-[11px] text-slate-400 ml-2">({st.topic} • {st.questionCount} Qs)</span>
                      </div>
                      <div className="font-mono text-right">
                        {st.attempts > 0 ? (
                          <span className={st.correctRate >= 60 ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                            {st.correctRate}% ({st.correctCount}/{st.attempts})
                          </span>
                        ) : (
                          <span className="text-slate-500">No attempts yet</span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PDF Uploader Section */}
      {isImporterOpen && (
        <div className="animate-in fade-in duration-200">
          <Suspense fallback={<div className="p-6 text-center text-xs text-slate-400">Loading PDF &amp; LaTeX Importer...</div>}>
            <PDFQuestionUploader
              onImportComplete={(count) => {
                reloadBank();
                setIsImporterOpen(false);
                showToast(`Imported ${count} questions successfully!`);
              }}
              onCancel={() => setIsImporterOpen(false)}
            />
          </Suspense>
        </div>
      )}

      {/* Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-lg">
          <span className="text-xs font-medium text-slate-400">Total Questions</span>
          <div className="text-2xl sm:text-3xl font-black text-white font-mono mt-1">{totalQuestions}</div>
          <div className="text-[11px] text-sky-400 mt-0.5">Across 10 subjects</div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-lg">
          <span className="text-xs font-medium text-slate-400">Beginner Tier</span>
          <div className="text-2xl sm:text-3xl font-black text-emerald-400 font-mono mt-1">{beginnerCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">{totalQuestions > 0 ? Math.round((beginnerCount/totalQuestions)*100) : 0}% of bank</div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-lg">
          <span className="text-xs font-medium text-slate-400">Intermediate Tier</span>
          <div className="text-2xl sm:text-3xl font-black text-sky-400 font-mono mt-1">{intermediateCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">{totalQuestions > 0 ? Math.round((intermediateCount/totalQuestions)*100) : 0}% of bank</div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-lg">
          <span className="text-xs font-medium text-slate-400">Advanced Tier</span>
          <div className="text-2xl sm:text-3xl font-black text-amber-400 font-mono mt-1">{advancedCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">{totalQuestions > 0 ? Math.round((advancedCount/totalQuestions)*100) : 0}% of bank</div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
          {/* Search Input */}
          <div className="relative flex-1">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search questions by topic, keyword, or solution..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-4 py-2.5 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-sky-500 font-medium"
            />
            <Search size={16} className="absolute left-3.5 top-3.5 text-slate-400" />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-3 text-slate-400 hover:text-white"
              >
                <X size={15} />
              </button>
            )}
          </div>

          {/* Difficulty Filter */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400 font-medium shrink-0">Difficulty:</span>
            <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
              {DIFFICULTIES.map(diff => (
                <button
                  key={diff}
                  onClick={() => setSelectedDiffFilter(diff)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                    selectedDiffFilter === diff
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {diff}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Standard (UTME / WASSCE) & Format (Objective / Theory) Filters */}
        <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-800/80 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Exam Standard:</span>
            {['All', 'UTME', 'WASSCE'].map(std => (
              <button
                key={std}
                type="button"
                onClick={() => setSelectedStandardFilter(std)}
                className={`px-2.5 py-1 rounded-lg font-bold transition ${
                  selectedStandardFilter === std
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {std === 'All' ? 'All Standards' : std}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Format:</span>
            {[
              { id: 'All', label: 'All Formats' },
              { id: 'objective', label: 'Objective (MCQ)' },
              { id: 'theory', label: 'Theory / Essay' }
            ].map(fmt => (
              <button
                key={fmt.id}
                type="button"
                onClick={() => setSelectedFormatFilter(fmt.id)}
                className={`px-2.5 py-1 rounded-lg font-bold transition ${
                  selectedFormatFilter === fmt.id
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {fmt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Bank Scope:</span>
            {[
              { id: 'All', label: 'All' },
              { id: 'general', label: 'General Practice' },
              { id: 'mockOnly', label: `Mock Only (${allQuestions.filter(q => q.mockOnly).length})` },
              { id: 'unclassified', label: `Needs Classification (${analytics.classificationSummary.needsClassification})` }
            ].map(vis => (
              <button
                key={vis.id}
                type="button"
                onClick={() => setSelectedVisibilityFilter(vis.id)}
                className={`px-2.5 py-1 rounded-lg font-bold transition ${
                  selectedVisibilityFilter === vis.id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {vis.label}
              </button>
            ))}
          </div>
        </div>

        {/* Subject Pills */}
        <div className="pt-2 flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none border-t border-slate-800/80">
          <button
            onClick={() => setSelectedSubjectFilter('all')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 ${
              selectedSubjectFilter === 'all'
                ? 'bg-sky-600 text-white shadow-md shadow-sky-600/30'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
            }`}
          >
            All Subjects ({totalQuestions})
          </button>
          {allSubjects.map(sub => {
            const count = (questionBank[sub.id] || []).length;
            const isSelected = selectedSubjectFilter === sub.id;
            return (
              <button
                key={sub.id}
                onClick={() => setSelectedSubjectFilter(sub.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-sky-600 text-white shadow-md shadow-sky-600/30'
                    : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
              >
                <span>{sub.name}</span>
                <span className={`text-[10px] px-1.5 py-0.2 rounded font-mono ${
                  isSelected ? 'bg-sky-800 text-white' : 'bg-slate-900 text-slate-400'
                }`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Questions Listing */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/70 border border-slate-800 rounded-2xl px-4 py-3 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-3">
            {filteredQuestions.length > 0 && (
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200 font-semibold select-none">
                <input
                  type="checkbox"
                  checked={
                    filteredQuestions.length > 0 &&
                    filteredQuestions.every(q => selectedQuestionIds.includes(q.id))
                  }
                  onChange={handleToggleSelectAllFiltered}
                  className="w-4 h-4 rounded border-slate-600 text-sky-600 focus:ring-sky-500 bg-slate-950"
                />
                <span>Select all shown ({filteredQuestions.length})</span>
              </label>
            )}
            <span>
              Showing <strong className="text-white">{filteredQuestions.length}</strong> matching questions
            </span>
          </div>

          <div className="flex items-center gap-2">
            {selectedQuestionIds.length > 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedQuestionIds([])}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                >
                  Clear ({selectedQuestionIds.length})
                </button>
                <button
                  type="button"
                  onClick={() => setShowBulkClassifyBox(prev => !prev)}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold flex items-center gap-1.5 transition"
                >
                  <Tag size={14} />
                  <span>Classify Topic/Subtopic</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkSetMockOnly(false)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5 transition"
                  title="Make selected questions available in General Practice"
                >
                  <Unlock size={14} />
                  <span>Push to General Bank</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkSetMockOnly(true)}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold flex items-center gap-1.5 transition"
                  title="Hide selected questions from General Practice (Scheduled Mocks only)"
                >
                  <Lock size={14} />
                  <span>Mark Mock Only</span>
                </button>
                <button
                  type="button"
                  onClick={handleBulkDelete}
                  className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-1.5 shadow-md shadow-rose-600/30 transition"
                >
                  <Trash2 size={14} />
                  <span>Delete Selected ({selectedQuestionIds.length})</span>
                </button>
              </>
            ) : (
              <span className="hidden sm:inline">Select checkboxes to bulk delete multiple questions</span>
            )}
          </div>
        </div>

        {showBulkClassifyBox && selectedQuestionIds.length > 0 && (
          <form onSubmit={handleBulkClassify} className="bg-slate-900 border border-indigo-500/40 rounded-2xl p-4 flex flex-col sm:flex-row items-end gap-3 text-xs">
            <div className="flex-1 w-full">
              <label className="block text-[11px] font-bold uppercase text-slate-300 mb-1">Topic</label>
              <input
                type="text"
                list="bulk-classify-topic-options"
                value={bulkTopicInput}
                onChange={(e) => setBulkTopicInput(e.target.value)}
                placeholder="e.g. Calculus"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white"
              />
              <datalist id="bulk-classify-topic-options">
                {(selectedSubjectFilter !== 'all'
                  ? getSubjectTopics(selectedSubjectFilter)
                  : Array.from(new Set(allSubjects.flatMap(s => getSubjectTopics(s.id))))
                ).map(t => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
            <div className="flex-1 w-full">
              <label className="block text-[11px] font-bold uppercase text-slate-300 mb-1">Subtopic</label>
              <input
                type="text"
                value={bulkSubtopicInput}
                onChange={(e) => setBulkSubtopicInput(e.target.value)}
                placeholder="e.g. Differentiation"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white"
              />
            </div>
            <button type="submit" className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold whitespace-nowrap">
              Apply to {selectedQuestionIds.length} Qs
            </button>
          </form>
        )}

        {filteredQuestions.length === 0 ? (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
            <BookOpen size={40} className="mx-auto text-slate-600" />
            <h3 className="text-lg font-bold text-white">No questions found</h3>
            <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto">
              There are no questions matching your current filters. Try resetting filters or adding a new question.
            </p>
            <button
              onClick={handleOpenCreate}
              className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition inline-flex items-center gap-1.5"
            >
              <Plus size={15} />
              <span>Create New Question</span>
            </button>
          </div>
        ) : (
          filteredQuestions.map((q, idx) => {
            const subObj = allSubjects.find(s => s.id === q.subject) || { name: q.subject };
            const isSelected = selectedQuestionIds.includes(q.id);

            return (
              <div
                key={q.id || idx}
                className={`bg-slate-900 border rounded-2xl p-5 shadow-lg space-y-4 transition ${
                  isSelected
                    ? 'border-rose-500/70 ring-1 ring-rose-500/40 bg-rose-950/10'
                    : 'border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelectQuestion(q.id)}
                      className="w-4 h-4 rounded border-slate-600 text-rose-600 focus:ring-rose-500 bg-slate-950 cursor-pointer"
                      aria-label={`Select question ${idx + 1}`}
                    />
                    <span className="px-2.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-sky-500/10 text-sky-400 border border-sky-500/20 font-mono">
                      {subObj.name}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      (q.examStandard || 'ALL') === 'WASSCE'
                        ? 'bg-purple-500/15 text-purple-300 border border-purple-500/30'
                        : (q.examStandard || 'ALL') === 'UTME'
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-800 text-slate-300 border border-slate-700'
                    }`}>
                      {q.examStandard === 'WASSCE' ? 'WASSCE' : q.examStandard === 'UTME' ? 'UTME' : 'UTME & WASSCE'}
                    </span>
                    {q.questionFormat === 'theory' && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
                        Theory ({q.marks || 10} Marks)
                      </span>
                    )}
                    {q.mockOnly && (
                      <button
                        type="button"
                        onClick={() => handleToggleSingleMockOnly(q)}
                        className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 hover:bg-emerald-500/20 hover:text-emerald-300 hover:border-emerald-500/40 transition flex items-center gap-1"
                        title="Hidden from General Practice. Click to push to General Bank."
                      >
                        <Lock size={10} />
                        <span>Mock Only • Click to Release</span>
                      </button>
                    )}
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      q.difficulty === 'Beginner'
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                        : q.difficulty === 'Advanced'
                        ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                        : 'bg-sky-500/15 text-sky-400 border border-sky-500/30'
                    }`}>
                      {q.difficulty}
                    </span>
                    {q.topic && (
                      <span className="text-xs text-slate-400 italic">
                        Topic: <strong className="text-slate-300 not-italic">{q.topic}</strong>
                        {q.subtopic ? <span className="text-indigo-300 not-italic"> / {q.subtopic}</span> : null}
                      </span>
                    )}
                    {analytics.byQuestionId[q.id]?.attempts > 0 && (
                      <span
                        className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                        title={`Distractors A:${analytics.byQuestionId[q.id].optionCounts.A} B:${analytics.byQuestionId[q.id].optionCounts.B} C:${analytics.byQuestionId[q.id].optionCounts.C} D:${analytics.byQuestionId[q.id].optionCounts.D} • ${analytics.byQuestionId[q.id].qualityStatus}`}
                      >
                        {analytics.byQuestionId[q.id].correctRate}% ({analytics.byQuestionId[q.id].attempts} att) • {analytics.byQuestionId[q.id].empiricalDifficulty}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleOpenEdit(q)}
                      className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition"
                      title="Edit Question"
                    >
                      <Edit3 size={15} />
                    </button>
                    <button
                      onClick={() => handleDelete(q.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition"
                      title="Delete Question"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>

                <Question
                  question={q}
                  questionNumber={idx + 1}
                  totalQuestions={filteredQuestions.length}
                  mode="preview"
                  showHintByDefault={true}
                  showExplanationByDefault={true}
                  subjectName={subObj.name}
                />
              </div>
            );
          })
        )}
      </div>

      {/* Interactive Question Creator / Editor Modal */}
      {isCreatorOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-700/80 rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200 my-8">
            <div className="bg-gradient-to-r from-sky-600 to-sky-700 px-6 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5">
                <BookOpen size={20} />
                <h2 className="font-extrabold text-lg">
                  {editingQuestion ? 'Edit Question' : 'Create New CBT Question'}
                </h2>
              </div>
              <button
                onClick={() => setIsCreatorOpen(false)}
                className="p-1 hover:bg-white/20 rounded-lg transition text-white"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveQuestion} className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-xs sm:text-sm">
              {/* Row 1: Subject, Difficulty, Topic */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Subject
                  </label>
                  <select
                    value={formSubject}
                    onChange={(e) => setFormSubject(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                  >
                    {allSubjects.map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Difficulty Level
                  </label>
                  <select
                    value={formDifficulty}
                    onChange={(e) => setFormDifficulty(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                  >
                    <option value="Beginner">Beginner</option>
                    <option value="Intermediate">Intermediate</option>
                    <option value="Advanced">Advanced</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Topic / Category (Optional)
                  </label>
                  {(() => {
                    const modalTopics = getSubjectTopics(formSubject);
                    return (
                      <div className="space-y-1.5">
                        {modalTopics.length > 0 && (
                          <select
                            value={modalTopics.includes(formTopic) ? formTopic : ''}
                            onChange={(e) => setFormTopic(e.target.value)}
                            className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-sky-300 font-medium text-xs"
                          >
                            <option value="">-- Select configured topic --</option>
                            {modalTopics.map(t => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                        )}
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={formTopic}
                            onChange={(e) => setFormTopic(e.target.value)}
                            placeholder="e.g. Calculus, Kinematics, Poetry"
                            className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                          />
                          {formTopic.trim() && !modalTopics.some(t => t.toLowerCase() === formTopic.trim().toLowerCase()) && (
                            <button
                              type="button"
                              onClick={() => {
                                addSubjectTopic(formSubject, formTopic.trim());
                                showToast(`Saved "${formTopic.trim()}" to subject topics.`);
                              }}
                              className="px-2.5 py-2 rounded-xl bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-300 text-xs font-bold whitespace-nowrap"
                              title="Save topic to this subject's list"
                            >
                              + Save
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                  Subtopic (Optional — for Learning Intelligence)
                </label>
                <input
                  type="text"
                  value={formSubtopic}
                  onChange={(e) => setFormSubtopic(e.target.value)}
                  placeholder="e.g. Differentiation, Projectile Motion, Literary Devices"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                />
              </div>

              {/* Row 1b: Exam Standard & Question Format */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-slate-950/60 border border-slate-800">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Exam Standard
                  </label>
                  <select
                    value={formExamStandard}
                    onChange={(e) => {
                      const next = e.target.value;
                      setFormExamStandard(next);
                      if (next === 'UTME' && formQuestionFormat === 'theory') {
                        setFormQuestionFormat('objective');
                      }
                    }}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                  >
                    <option value="UTME">JAMB UTME Only</option>
                    <option value="WASSCE">WASSCE Only</option>
                    <option value="ALL">Both UTME &amp; WASSCE</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                    Question Format
                  </label>
                  <select
                    value={formQuestionFormat}
                    onChange={(e) => {
                      const fmt = e.target.value;
                      setFormQuestionFormat(fmt);
                      if (fmt === 'theory') setFormExamStandard('WASSCE');
                    }}
                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white font-medium"
                  >
                    <option value="objective">Objective (MCQ A–D)</option>
                    <option value="theory">Theory / Essay (WASSCE)</option>
                  </select>
                </div>

                {formQuestionFormat === 'theory' && (
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                      Theory Marks
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="50"
                      value={formMarks}
                      onChange={(e) => setFormMarks(e.target.value)}
                      className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-amber-300 font-mono font-bold"
                    />
                  </div>
                )}
              </div>

              {/* Scheduled Mock Only Toggle */}
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={formMockOnly}
                  onChange={(e) => setFormMockOnly(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-amber-500/50 text-amber-500 focus:ring-amber-500 bg-slate-900"
                />
                <div>
                  <span className="text-xs font-bold text-amber-300 block">
                    Scheduled Mock Only (Hide from General Practice)
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Keep this question secluded for scheduled mocks only. Students will not see it in general practice mode.
                  </span>
                </div>
              </label>

              {/* Optional Question Diagram Upload */}
              <div className="p-3.5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                    <ImageIcon size={14} className="text-sky-400" />
                    <span>Question Diagram / Figure (Optional)</span>
                  </label>
                  {formDiagramUrl && (
                    <button
                      type="button"
                      onClick={() => setFormDiagramUrl('')}
                      className="text-xs text-rose-400 hover:text-rose-300 font-semibold"
                    >
                      Remove Diagram
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-sky-300 cursor-pointer inline-flex items-center gap-2 transition">
                    <Upload size={14} />
                    <span>{formDiagramUrl ? 'Replace Diagram Image' : 'Upload Diagram (PNG/JPG/SVG)'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleDiagramUpload}
                      className="hidden"
                    />
                  </label>
                  <span className="text-[11px] text-slate-400">
                    For circuits, geometry, graphs, biology diagrams, etc.
                  </span>
                </div>

                {formDiagramUrl && (
                  <div className="mt-2 p-2 bg-white rounded-xl border border-slate-700 inline-block max-w-full">
                    <img
                      src={formDiagramUrl}
                      alt="Question diagram preview"
                      className="max-h-48 object-contain rounded"
                    />
                  </div>
                )}
              </div>

              {/* Optional Passage */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                  Comprehension Passage / Reading Context (Optional)
                </label>
                <textarea
                  rows={2}
                  value={formPassage}
                  onChange={(e) => setFormPassage(e.target.value)}
                  placeholder="Include reading passage for English or Literature questions..."
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-white"
                />
              </div>

              {/* Question Text with LaTeX Math Toolbar & Live Preview */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-300">
                    Question Text <span className="text-rose-400">*</span>
                  </label>
                  <span className="text-[11px] text-sky-400 font-medium">
                    LaTeX Math supported (use <code className="bg-slate-950 px-1 py-0.5 rounded text-sky-300 font-mono text-[10px]">$...$</code> or <code className="bg-slate-950 px-1 py-0.5 rounded text-sky-300 font-mono text-[10px]">$$...$$</code>)
                  </span>
                </div>

                {/* Math & Science Quick LaTeX Toolbar */}
                <LatexEditorToolbar
                  previewText={formQuestion}
                  onAutoFormat={() => {
                    setFormQuestion(autoFormatLatexString(formQuestion));
                    setFormOptA(autoFormatLatexString(formOptA));
                    setFormOptB(autoFormatLatexString(formOptB));
                    setFormOptC(autoFormatLatexString(formOptC));
                    setFormOptD(autoFormatLatexString(formOptD));
                    setFormExplanation(autoFormatLatexString(formExplanation));
                  }}
                  onInsertLatex={(latex) => setFormQuestion(prev => prev ? `${prev} $${latex}$` : `$${latex}$`)}
                  showPreview={true}
                />

                <textarea
                  rows={3}
                  value={formQuestion}
                  onChange={(e) => setFormQuestion(e.target.value)}
                  placeholder="e.g. Solve for $x$: $3x^2 - 5x + 2 = 0$, or calculate the velocity in $\text{m/s}$..."
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-white focus:outline-none focus:border-sky-500 font-medium font-mono text-xs sm:text-sm"
                  required
                />
              </div>

              {/* Options A, B, C, D (Only for Objective MCQ) */}
              {formQuestionFormat !== 'theory' && (
                <>
                  <div className="space-y-3">
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-300">
                      Multiple Choice Options
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="flex items-center gap-2">
                        <span className="w-7 h-7 rounded-lg bg-sky-500/20 text-sky-400 font-mono font-bold flex items-center justify-center shrink-0">A</span>
                        <input
                          type="text"
                          value={formOptA}
                          onChange={(e) => setFormOptA(e.target.value)}
                          placeholder="Option A text"
                          className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white"
                          required={formQuestionFormat !== 'theory'}
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="w-7 h-7 rounded-lg bg-sky-500/20 text-sky-400 font-mono font-bold flex items-center justify-center shrink-0">B</span>
                        <input
                          type="text"
                          value={formOptB}
                          onChange={(e) => setFormOptB(e.target.value)}
                          placeholder="Option B text"
                          className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white"
                          required={formQuestionFormat !== 'theory'}
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="w-7 h-7 rounded-lg bg-sky-500/20 text-sky-400 font-mono font-bold flex items-center justify-center shrink-0">C</span>
                        <input
                          type="text"
                          value={formOptC}
                          onChange={(e) => setFormOptC(e.target.value)}
                          placeholder="Option C text"
                          className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="w-7 h-7 rounded-lg bg-sky-500/20 text-sky-400 font-mono font-bold flex items-center justify-center shrink-0">D</span>
                        <input
                          type="text"
                          value={formOptD}
                          onChange={(e) => setFormOptD(e.target.value)}
                          placeholder="Option D text"
                          className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Correct Key and Hint */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                        Correct Option Key
                      </label>
                      <select
                        value={formCorrectKey}
                        onChange={(e) => setFormCorrectKey(e.target.value)}
                        className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-emerald-400 font-bold"
                      >
                        <option value="A">Option A</option>
                        <option value="B">Option B</option>
                        <option value="C">Option C</option>
                        <option value="D">Option D</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                        Exam Hint (Optional)
                      </label>
                      <input
                        type="text"
                        value={formHint}
                        onChange={(e) => setFormHint(e.target.value)}
                        placeholder="e.g. Formula: P = V × I"
                        className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white"
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Explanation / Theory Marking Guide */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1">
                  {formQuestionFormat === 'theory'
                    ? 'Model Answer & Marking Scheme (WASSCE Theory)'
                    : 'Teacher Explanation & Step-by-Step Solution'}
                </label>
                <textarea
                  rows={2}
                  value={formExplanation}
                  onChange={(e) => setFormExplanation(e.target.value)}
                  placeholder="Explain why the answer is correct and why other options are distractors..."
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl p-3 text-white"
                />
                <div className="mt-2 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-emerald-300 cursor-pointer transition">
                      <ImageIcon size={14} />
                      <span>{formSolutionImageUrl ? 'Replace Solution Image' : 'Upload Solution Image (PNG/JPG/SVG)'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleSolutionImageUpload}
                      />
                    </label>
                    {formSolutionImageUrl && (
                      <button
                        type="button"
                        onClick={() => setFormSolutionImageUrl('')}
                        className="text-xs text-rose-400 hover:text-rose-300 font-semibold"
                      >
                        Remove Solution Image
                      </button>
                    )}
                  </div>
                  {formSolutionImageUrl && (
                    <img
                      src={formSolutionImageUrl}
                      alt="Solution diagram preview"
                      className="max-h-36 rounded-lg bg-white p-1.5 border border-slate-700 object-contain"
                    />
                  )}
                </div>
              </div>

              {formError && (
                <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle size={16} />
                  <span>{formError}</span>
                </div>
              )}

              {/* Footer */}
              <div className="pt-4 border-t border-slate-800 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsCreatorOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-sky-600/30 flex items-center gap-2"
                >
                  <Check size={16} />
                  <span>{editingQuestion ? 'Update Question' : 'Save to Bank'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
