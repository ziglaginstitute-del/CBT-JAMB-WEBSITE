import React, { useState, useEffect } from 'react';
import { 
  User, Mail, Lock, Key, BookOpen, Layers, Clock, 
  CheckCircle2, Sparkles, AlertCircle, ArrowRight, Check, Plus, 
  Filter, HelpCircle, Eye, EyeOff, ShieldCheck, GraduationCap, ChevronDown, ChevronUp
} from 'lucide-react';
import { 
  getAllSubjects, 
  getQuestionBank, 
  addCandidate, 
  generateCandidateRegNo, 
  generateCandidatePasscode,
  getAvailableTopicsForSubject
} from '../utils/storage';

const SUBJECT_PRESETS = [
  { name: 'Physical Sciences / Engineering', subjects: ['english', 'mathematics', 'physics', 'chemistry'] },
  { name: 'Biological / Medical Sciences', subjects: ['english', 'biology', 'chemistry', 'physics'] },
  { name: 'Social / Management Sciences', subjects: ['english', 'mathematics', 'economics', 'government'] },
  { name: 'Arts & Humanities', subjects: ['english', 'literature', 'government', 'economics'] },
  { name: 'Commercial & Business', subjects: ['english', 'mathematics', 'economics', 'commerce'] }
];

export default function StudentSelfRegistration({ onRegistrationSuccess, onSwitchToLogin, onOpenGoogleAuth }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [examType, setExamType] = useState('JAMB UTME'); // 'JAMB UTME' | 'WASSCE' | 'Topic Practice'
  const [selectedSubjects, setSelectedSubjects] = useState(['english', 'mathematics', 'physics', 'chemistry']);
  const [selectedTopics, setSelectedTopics] = useState({}); // { [subjectId]: string[] }
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [errorMessage, setErrorMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [allSubjects, setAllSubjects] = useState([]);
  const [expandedTopicSubject, setExpandedTopicSubject] = useState(null);

  useEffect(() => {
    setAllSubjects(getAllSubjects());
    // Auto generate an initial memorable passcode
    setPasscode(generateCandidatePasscode());
  }, []);

  const handleGeneratePasscode = () => {
    setPasscode(generateCandidatePasscode());
  };

  const handleExamTypeChange = (type) => {
    setExamType(type);
    setErrorMessage('');
    if (type === 'JAMB UTME') {
      setDurationMinutes(120);
      if (!selectedSubjects.includes('english')) {
        setSelectedSubjects(['english', ...selectedSubjects.filter(s => s !== 'english').slice(0, 3)]);
      } else if (selectedSubjects.length > 4) {
        setSelectedSubjects(selectedSubjects.slice(0, 4));
      }
    } else if (type === 'WASSCE') {
      setDurationMinutes(150);
    } else if (type === 'Topic Practice') {
      setDurationMinutes(45);
    }
  };

  const applyPreset = (preset) => {
    setSelectedSubjects(preset.subjects);
    setErrorMessage('');
  };

  const toggleSubject = (subId) => {
    if (examType === 'JAMB UTME' && subId === 'english') {
      return; // English is compulsory in JAMB
    }

    if (selectedSubjects.includes(subId)) {
      if (selectedSubjects.length <= 1) return;
      setSelectedSubjects(selectedSubjects.filter(id => id !== subId));
    } else {
      if (examType === 'JAMB UTME' && selectedSubjects.length >= 4) {
        setErrorMessage('JAMB UTME requires exactly 4 subjects (English + 3 electives).');
        return;
      }
      setSelectedSubjects([...selectedSubjects, subId]);
      setErrorMessage('');
    }
  };

  const toggleTopic = (subId, topicName) => {
    setSelectedTopics(prev => {
      const current = prev[subId] || [];
      const updated = current.includes(topicName)
        ? current.filter(t => t !== topicName)
        : [...current, topicName];
      return { ...prev, [subId]: updated };
    });
  };

  const selectAllTopicsForSubject = (subId, topics) => {
    setSelectedTopics(prev => ({
      ...prev,
      [subId]: topics.map(t => t.name)
    }));
  };

  const clearTopicsForSubject = (subId) => {
    setSelectedTopics(prev => ({
      ...prev,
      [subId]: []
    }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!fullName.trim()) {
      setErrorMessage('Please enter your full name.');
      return;
    }
    if (email.trim() && !email.includes('@')) {
      setErrorMessage('Please enter a valid email address, or leave it blank.');
      return;
    }
    if (!passcode.trim()) {
      setErrorMessage('Please enter or generate a passcode.');
      return;
    }
    if (examType === 'JAMB UTME' && selectedSubjects.length !== 4) {
      setErrorMessage('JAMB UTME requires exactly 4 subjects. Please select English plus 3 other subjects.');
      return;
    }
    if (selectedSubjects.length === 0) {
      setErrorMessage('Please select at least one subject to examine.');
      return;
    }

    setIsSubmitting(true);

    try {
      // 1. Build customized questionsBySubject if topics were filtered
      const bank = getQuestionBank();
      const customQuestionsBySubject = {};
      let hasCustomTopicFilter = false;

      selectedSubjects.forEach(subId => {
        const available = bank[subId] || [];
        const chosenTopics = selectedTopics[subId] || [];

        if (chosenTopics.length > 0) {
          hasCustomTopicFilter = true;
          const filtered = available.filter(q => q.topic && chosenTopics.includes(q.topic.trim()));
          customQuestionsBySubject[subId] = filtered.length > 0 ? filtered : available;
        } else {
          customQuestionsBySubject[subId] = available;
        }
      });

      // 2. Generate official candidate registration
      const cleanReg = generateCandidateRegNo(examType);
      const newCandidate = addCandidate({
        fullName: fullName.trim(),
        username: cleanReg,
        password: passcode.trim(),
        email: email.trim().toLowerCase(),
        examType: examType === 'Topic Practice' ? 'Custom Topic Drill' : examType,
        category: examType === 'Topic Practice' ? 'Targeted Topic Practice' : 'Online Self-Service',
        isSelfRegistered: true,
        resultsReleased: true,
        registeredSubjects: selectedSubjects,
        durationMinutes: Number(durationMinutes),
        center: 'PrepCBT Online Portal (Self-Service)',
        status: 'Pending',
        questionsBySubject: hasCustomTopicFilter ? customQuestionsBySubject : null
      });

      // 3. Trigger immediate entry into verification docket & exam hall
      onRegistrationSuccess(newCandidate);

    } catch (err) {
      setErrorMessage('Registration error: ' + (err.message || 'Please try again.'));
      setIsSubmitting(false);
    }
  };

  return (
    <div className="bg-slate-800/90 border border-slate-700/80 rounded-3xl p-6 sm:p-8 shadow-2xl backdrop-blur-md space-y-6">
      
      {/* Header */}
      <div className="flex items-center gap-3 pb-5 border-b border-slate-700/80">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-sky-500 to-emerald-400 flex items-center justify-center text-white shadow-lg shadow-sky-500/20 shrink-0">
          <GraduationCap size={24} className="stroke-[2.2]" />
        </div>
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
            New Student Online Registration
          </h2>
          <p className="text-xs text-slate-400">
            Create your candidate profile, pick your subjects, and take your test immediately.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2.5 animate-fadeIn">
          <AlertCircle size={16} className="shrink-0 mt-0.5 text-rose-400" />
          <span className="leading-relaxed">{errorMessage}</span>
        </div>
      )}

      {/* Fast-Track Google Banner */}
      {onOpenGoogleAuth && (
        <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-700/80 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center p-2 shrink-0 shadow-inner">
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
            </div>
            <div>
              <h4 className="text-xs sm:text-sm font-bold text-white">Don't want to sign in or register manually?</h4>
              <p className="text-[11px] text-slate-400">Register with your Google email address, view briefing, and start testing automatically!</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenGoogleAuth}
            className="w-full sm:w-auto px-4 py-2.5 bg-white hover:bg-slate-100 text-slate-900 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition shadow-md hover:scale-[1.02] shrink-0"
          >
            <span>Use Google Account</span>
            <ArrowRight size={14} />
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6 text-xs sm:text-sm">
        
        {/* Step 1: Candidate Information */}
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-sky-400 font-bold uppercase tracking-wider text-xs">
            <span className="w-5 h-5 rounded-full bg-sky-500/20 text-sky-300 flex items-center justify-center font-mono text-[11px]">1</span>
            <span>Personal Information & Result Destination</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wide">
                Full Name <span className="text-rose-400">*</span>
              </label>
              <div className="relative">
                <User size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Chioma Emmanuel"
                  className="w-full pl-9 pr-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs sm:text-sm focus:outline-none focus:border-sky-500 font-medium"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wide">
                Email Address <span className="text-slate-400 font-normal normal-case">(Optional)</span>
              </label>
              <div className="relative">
                <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="e.g. student@gmail.com (optional)"
                  className="w-full pl-9 pr-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs sm:text-sm focus:outline-none focus:border-sky-500 font-medium"
                />
              </div>
              <p className="text-[10px] text-slate-400 mt-1">
                Optional. Your score appears immediately after submitting your exam.
              </p>
            </div>
          </div>

          {/* Passcode */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wide">
                Create Examination Passcode <span className="text-rose-400">*</span>
              </label>
              <button
                type="button"
                onClick={handleGeneratePasscode}
                className="text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 font-semibold"
              >
                <Sparkles size={12} />
                <span>Auto-Generate</span>
              </button>
            </div>
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type={showPasscode ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="e.g. PASS-8924"
                className="w-full pl-9 pr-12 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sky-300 font-mono text-sm focus:outline-none focus:border-sky-500 font-bold"
                required
              />
              <button
                type="button"
                onClick={() => setShowPasscode(!showPasscode)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                {showPasscode ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <p className="text-[10px] text-slate-400 mt-1">
              Save this passcode! You will use it together with your registration number or email to log back in.
            </p>
          </div>
        </div>

        {/* Submit Button */}
        <div className="pt-4 border-t border-slate-700/80 space-y-3">
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-4 px-6 rounded-2xl font-extrabold text-sm sm:text-base bg-gradient-to-r from-sky-500 via-sky-600 to-emerald-500 hover:from-sky-400 hover:to-emerald-400 text-white shadow-xl shadow-sky-500/25 transition-all hover:scale-[1.01] active:scale-[0.99] flex items-center justify-center gap-2.5 disabled:opacity-50"
          >
            <span>Create Account &amp; Open Dashboard</span>
            <ArrowRight size={18} />
          </button>

          <div className="text-center pt-1">
            <button
              type="button"
              onClick={onSwitchToLogin}
              className="text-xs text-slate-400 hover:text-white transition"
            >
              Already registered with an official slip? <strong className="text-sky-400 underline font-semibold">Sign in here</strong>
            </button>
          </div>
        </div>

      </form>
    </div>
  );
}
