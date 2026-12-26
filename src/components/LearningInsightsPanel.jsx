import React from 'react';
import {
  Brain, TrendingUp, AlertTriangle, CheckCircle2, HelpCircle,
  Play, BookOpen, ArrowUpRight, Info
} from 'lucide-react';
import { getAllSubjects, getQuestionBank } from '../utils/storage';
import { Card, StatusBadge, EmptyState, Button } from './ui';

const BAND_STYLES = {
  priority_gap: { variant: 'error', bar: 'bg-[#DC2626]' },
  improve: { variant: 'warning', bar: 'bg-[#D97706]' },
  needs_data: { variant: 'neutral', bar: 'bg-[#94A3B8]' },
  maintain: { variant: 'teal', bar: 'bg-[#159A9C]' },
  strong: { variant: 'success', bar: 'bg-[#16A34A]' }
};

export default function LearningInsightsPanel({
  insights,
  profile = null,
  onStartFocusedPractice = null
}) {
  const allSubjects = getAllSubjects();
  const questionBank = getQuestionBank();

  const getSubjectName = (subId) => allSubjects.find((s) => s.id === subId)?.name || subId;

  const launchTopicPractice = (subjectId, topic) => {
    if (!onStartFocusedPractice) return;
    const pool = (questionBank[subjectId] || []).filter(
      (q) => !q.mockOnly && (q.questionFormat || 'objective') === 'objective'
    );
    const topicFiltered = pool.filter(((q) => ((q.topic || '').trim() || 'General') === topic));
    const selected = (topicFiltered.length > 0 ? topicFiltered : pool).slice(0, 20);
    if (selected.length === 0) return;

    onStartFocusedPractice({
      subjectId,
      topic,
      questionsBySubject: { [subjectId]: selected }
    });
  };

  const topicsList = profile ? profile.topicProfiles : (insights?.topics || []);
  const gaps = profile ? profile.gaps : (insights?.gaps || []);
  const strengths = profile ? profile.strengths : (insights?.strengths || []);
  const needsMoreData = profile ? profile.needsMoreData : (insights?.needsMoreData || []);

  if (!topicsList || topicsList.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={Brain}
          title="No Learning Insights available yet"
          description="Complete and receive released results for at least one examination to unlock personalised topic recommendations."
        />
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Transparency Notice */}
      <div className="p-3.5 rounded-xl bg-[#159A9C]/10 border border-[#159A9C]/25 flex items-start gap-2.5 text-[12px] text-[#172B4D] dark:text-slate-200">
        <Info size={16} className="text-[#159A9C] shrink-0 mt-0.5" />
        <span>
          <strong>How recommendations are calculated:</strong> Performance = (Correct responses ÷ Valid attempted responses) × 100. Topics with fewer than 3 attempted questions are marked <em>Needs More Assessment Data</em> rather than claiming mastery. Focused practice sessions do not alter your official examination scores.
        </span>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card padding="p-4" className="border-l-4 border-l-[#DC2626]">
          <div className="flex items-center gap-2 text-[#DC2626] text-xs font-semibold uppercase tracking-wider">
            <AlertTriangle size={14} />
            <span>Priority Study Areas</span>
          </div>
          <p className="text-2xl font-bold text-[#102A43] dark:text-white mt-1 font-mono">{gaps.length}</p>
          <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Topics below 65% accuracy with 3+ attempts
          </p>
        </Card>

        <Card padding="p-4" className="border-l-4 border-l-[#16A34A]">
          <div className="flex items-center gap-2 text-[#16A34A] text-xs font-semibold uppercase tracking-wider">
            <CheckCircle2 size={14} />
            <span>Strong &amp; Maintained</span>
          </div>
          <p className="text-2xl font-bold text-[#102A43] dark:text-white mt-1 font-mono">{strengths.length}</p>
          <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Topics at 65%+ accuracy with sufficient data
          </p>
        </Card>

        <Card padding="p-4" className="border-l-4 border-l-[#64748B]">
          <div className="flex items-center gap-2 text-[#64748B] text-xs font-semibold uppercase tracking-wider">
            <HelpCircle size={14} />
            <span>Needs More Data</span>
          </div>
          <p className="text-2xl font-bold text-[#102A43] dark:text-white mt-1 font-mono">{needsMoreData.length}</p>
          <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
            Topics with fewer than 3 attempted questions
          </p>
        </Card>
      </div>

      {/* Recommended Next Study Priorities */}
      {gaps.length > 0 && (
        <Card className="space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E2E8F0] dark:border-slate-800">
            <div>
              <h3 className="text-[16px] font-semibold text-[#102A43] dark:text-white flex items-center gap-2">
                <BookOpen size={17} className="text-[#F28C28]" />
                <span>Recommended Topics to Study Next</span>
              </h3>
              <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
                Launch a focused, untimed practice session on any weak topic without affecting official exam records.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {gaps.slice(0, 6).map((item, idx) => {
              const style = BAND_STYLES[item.band] || BAND_STYLES.improve;
              return (
                <div
                  key={`${item.subjectId}-${item.topic}-${idx}`}
                  className="p-4 rounded-xl border border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-900/60 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#159A9C]">
                        {getSubjectName(item.subjectId)}
                      </span>
                      <StatusBadge variant={style.variant}>{item.label}</StatusBadge>
                    </div>
                    <h4 className="text-[15px] font-semibold text-[#172B4D] dark:text-white">{item.topic}</h4>
                    <div className="flex items-center gap-3 text-[12px] text-[#64748B] dark:text-slate-400 font-mono">
                      <span>Accuracy: <strong className="text-[#172B4D] dark:text-slate-200">{item.latestPerformance ?? item.performance}%</strong></span>
                      <span>• {item.correct}/{item.attempts} correct</span>
                    </div>
                    {item.delta !== null && item.delta !== undefined && (
                      <div className="text-[11px] font-semibold text-[#159A9C] flex items-center gap-1">
                        <TrendingUp size={12} />
                        <span>
                          Progress: {item.firstPerformance}% → {item.latestPerformance}% ({item.delta >= 0 ? `+${item.delta}%` : `${item.delta}%`})
                        </span>
                      </div>
                    )}
                  </div>

                  {onStartFocusedPractice && item.availablePracticeCount > 0 && (
                    <Button
                      type="button"
                      variant="teal"
                      size="sm"
                      onClick={() => launchTopicPractice(item.subjectId, item.topic)}
                      className="w-full"
                    >
                      <Play size={13} />
                      <span>Practice {item.topic} ({Math.min(20, item.availablePracticeCount)} Qs)</span>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Adaptive Learning Pathway (Phase 8) */}
      {profile?.adaptivePathway && profile.adaptivePathway.some((s) => s.items.length > 0) && (
        <Card className="space-y-4">
          <div className="pb-3 border-b border-[#E2E8F0] dark:border-slate-800">
            <h3 className="text-[16px] font-semibold text-[#102A43] dark:text-white flex items-center gap-2">
              <Brain size={17} className="text-[#159A9C]" />
              <span>Adaptive Learning Pathway &amp; Mastery Indicators</span>
            </h3>
            <p className="text-[12px] text-[#64748B] dark:text-slate-400 mt-0.5">
              Your personalised 3-stage study sequence updated automatically as your topic mastery evolves.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {profile.adaptivePathway.map((step) => (
              <div
                key={step.stage}
                className="p-3.5 rounded-xl border border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-900/60 space-y-2"
              >
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-full bg-[#102A43] dark:bg-[#159A9C] text-white text-xs font-bold flex items-center justify-center">
                    {step.stage}
                  </span>
                  <span className="text-[13px] font-semibold text-[#172B4D] dark:text-white">{step.title}</span>
                </div>
                <p className="text-[11px] text-[#64748B] dark:text-slate-400">{step.description}</p>
                {step.items.length === 0 ? (
                  <p className="text-[11px] text-[#94A3B8] italic">No topics in this stage yet.</p>
                ) : (
                  <div className="space-y-1.5 pt-1">
                    {step.items.map((t, i) => (
                      <div key={i} className="flex items-center justify-between text-[12px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700">
                        <span className="font-medium text-[#172B4D] dark:text-slate-200 truncate">{t.topic}</span>
                        <span className="font-mono text-[11px] font-semibold text-[#159A9C] shrink-0 ml-2">
                          {t.latestPerformance ?? t.performance}%
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Full Topic & Subtopic Breakdown */}
      <Card className="space-y-4">
        <h3 className="text-[16px] font-semibold text-[#102A43] dark:text-white">
          Topic Performance Breakdown ({topicsList.length})
        </h3>
        <div className="space-y-3">
          {topicsList.map((item, idx) => {
            const pct = item.latestPerformance ?? item.performance ?? 0;
            const style = BAND_STYLES[item.band] || BAND_STYLES.needs_data;
            return (
              <div key={`${item.subjectId}-${item.topic}-${idx}`} className="space-y-1.5 p-3 rounded-xl border border-[#E2E8F0] dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-[#172B4D] dark:text-white">{item.topic}</span>
                    <span className="text-[11px] text-[#64748B] dark:text-slate-400">({getSubjectName(item.subjectId)})</span>
                    <StatusBadge variant={style.variant}>{item.label}</StatusBadge>
                  </div>
                  <div className="flex items-center gap-3 text-[12px] font-mono">
                    <span className="text-[#64748B] dark:text-slate-400">{item.confidence}</span>
                    <strong className="text-[#102A43] dark:text-white">
                      {item.performance !== null ? `${pct}%` : '—'}
                    </strong>
                  </div>
                </div>
                <div className="w-full h-2 bg-[#E2E8F0] dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${style.bar}`}
                    style={{ width: `${item.performance !== null ? Math.max(4, pct) : 0}%` }}
                  />
                </div>
                {Array.isArray(item.history) && item.history.length >= 2 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[#64748B] dark:text-slate-400">
                    <ArrowUpRight size={12} className="text-[#159A9C]" />
                    <span>Progression:</span>
                    {item.history.slice(-4).map((h, hIdx) => (
                      <span key={hIdx} className="px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-slate-800 font-mono">
                        {h.source}: {h.performance}%
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
