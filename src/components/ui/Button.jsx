import React from 'react';
import { Loader2 } from 'lucide-react';

const VARIANTS = {
  primary:
    'bg-[#102A43] hover:bg-[#1D3B58] text-white border border-transparent shadow-sm dark:bg-[#159A9C] dark:hover:bg-[#128486]',
  secondary:
    'bg-white hover:bg-[#F8FAFC] text-[#172B4D] border border-[#E2E8F0] shadow-sm dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-100 dark:border-slate-700',
  teal:
    'bg-[#159A9C] hover:bg-[#128486] text-white border border-transparent shadow-sm',
  accent:
    'bg-[#F28C28] hover:bg-[#DE7B1A] text-white border border-transparent shadow-sm',
  danger:
    'bg-[#DC2626] hover:bg-[#B91C1C] text-white border border-transparent shadow-sm',
  ghost:
    'bg-transparent hover:bg-[#F1F5F9] text-[#64748B] hover:text-[#172B4D] border border-transparent dark:hover:bg-slate-800 dark:text-slate-400 dark:hover:text-slate-100',
};

const SIZES = {
  sm: 'h-9 px-3 text-xs rounded-lg gap-1.5',
  md: 'h-10 px-4 text-sm rounded-lg gap-2',
  lg: 'h-11 px-5 text-sm rounded-lg gap-2',
};

export default function Button({
  children,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  className = '',
  type = 'button',
  ...props
}) {
  const variantClass = VARIANTS[variant] || VARIANTS.primary;
  const sizeClass = SIZES[size] || SIZES.md;

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#159A9C] focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed ${variantClass} ${sizeClass} ${className}`}
      {...props}
    >
      {loading && <Loader2 size={16} className="animate-spin shrink-0" />}
      {children}
    </button>
  );
}
