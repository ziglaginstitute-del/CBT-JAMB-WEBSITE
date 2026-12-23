import React from 'react';

const TONE_MAP = {
  navy: 'bg-[#102A43]/8 text-[#102A43] dark:bg-slate-700 dark:text-slate-100',
  teal: 'bg-[#159A9C]/10 text-[#159A9C] dark:bg-teal-950/60 dark:text-teal-300',
  orange: 'bg-[#F28C28]/10 text-[#F28C28] dark:bg-amber-950/60 dark:text-amber-300',
  success: 'bg-[#16A34A]/10 text-[#16A34A] dark:bg-emerald-950/60 dark:text-emerald-300',
};

export default function MetricCard({
  label,
  value,
  subtitle,
  icon: Icon,
  tone = 'navy',
  className = '',
}) {
  const iconTone = TONE_MAP[tone] || TONE_MAP.navy;

  return (
    <div
      className={`bg-white dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 rounded-xl p-5 shadow-sm flex items-start justify-between gap-4 ${className}`}
    >
      <div className="min-w-0">
        <p className="text-[12px] font-medium uppercase tracking-wider text-[#64748B] dark:text-slate-400">
          {label}
        </p>
        <p className="mt-2 text-2xl sm:text-[26px] font-bold text-[#172B4D] dark:text-slate-100 tabular-nums leading-tight">
          {value}
        </p>
        {subtitle && (
          <p className="mt-1 text-[12px] text-[#64748B] dark:text-slate-400 truncate">
            {subtitle}
          </p>
        )}
      </div>
      {Icon && (
        <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${iconTone}`}>
          <Icon size={20} aria-hidden="true" />
        </div>
      )}
    </div>
  );
}
