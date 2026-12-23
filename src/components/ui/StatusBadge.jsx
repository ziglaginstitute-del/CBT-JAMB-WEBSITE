import React from 'react';
import { CheckCircle2, Clock, AlertTriangle, XCircle, Info } from 'lucide-react';

const STATUS_STYLES = {
  success: {
    classes: 'bg-[#16A34A]/10 text-[#16A34A] border-[#16A34A]/25 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700/40',
    Icon: CheckCircle2,
  },
  warning: {
    classes: 'bg-[#D97706]/10 text-[#D97706] border-[#D97706]/25 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700/40',
    Icon: Clock,
  },
  error: {
    classes: 'bg-[#DC2626]/10 text-[#DC2626] border-[#DC2626]/25 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-700/40',
    Icon: XCircle,
  },
  teal: {
    classes: 'bg-[#159A9C]/10 text-[#159A9C] border-[#159A9C]/25 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-700/40',
    Icon: Info,
  },
  navy: {
    classes: 'bg-[#102A43]/10 text-[#102A43] border-[#102A43]/20 dark:bg-slate-700/70 dark:text-slate-200 dark:border-slate-600',
    Icon: Info,
  },
  neutral: {
    classes: 'bg-[#F1F5F9] text-[#64748B] border-[#E2E8F0] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    Icon: AlertTriangle,
  },
};

export default function StatusBadge({
  children,
  variant = 'neutral',
  showIcon = true,
  icon: CustomIcon,
  className = '',
}) {
  const style = STATUS_STYLES[variant] || STATUS_STYLES.neutral;
  const Icon = CustomIcon || style.Icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-medium border ${style.classes} ${className}`}
    >
      {showIcon && <Icon size={12} className="shrink-0" aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}
