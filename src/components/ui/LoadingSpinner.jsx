import React from 'react';
import { Loader2 } from 'lucide-react';

export default function LoadingSpinner({ label = 'Loading...', size = 20, className = '' }) {
  return (
    <div className={`inline-flex items-center gap-2 text-sm text-[#64748B] dark:text-slate-400 ${className}`} role="status">
      <Loader2 size={size} className="animate-spin text-[#159A9C]" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
