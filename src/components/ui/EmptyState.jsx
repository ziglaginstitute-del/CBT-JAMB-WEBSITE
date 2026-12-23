import React from 'react';

export default function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className = '',
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center py-12 px-6 rounded-xl border border-dashed border-[#E2E8F0] dark:border-slate-700 bg-[#F8FAFC]/60 dark:bg-slate-800/40 ${className}`}
    >
      {Icon && (
        <div className="w-12 h-12 rounded-full bg-white dark:bg-slate-800 border border-[#E2E8F0] dark:border-slate-700 flex items-center justify-center text-[#64748B] dark:text-slate-400 mb-3">
          <Icon size={22} aria-hidden="true" />
        </div>
      )}
      <h4 className="text-[15px] font-semibold text-[#172B4D] dark:text-slate-100">{title}</h4>
      {description && (
        <p className="mt-1 text-[13px] text-[#64748B] dark:text-slate-400 max-w-md">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
