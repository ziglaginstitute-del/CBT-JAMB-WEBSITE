import React from 'react';

export default function Input({
  label,
  id,
  required = false,
  optional = false,
  helperText,
  error,
  leftIcon: LeftIcon,
  rightElement,
  className = '',
  inputClassName = '',
  ...props
}) {
  const inputId = id || (label ? `input-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : undefined);

  return (
    <div className={`space-y-1.5 ${className}`}>
      {label && (
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={inputId}
            className="block text-[13px] font-medium text-[#172B4D] dark:text-slate-200"
          >
            {label}
            {required && <span className="text-[#DC2626] ml-1" aria-hidden="true">*</span>}
          </label>
          {optional && !required && (
            <span className="text-[12px] text-[#64748B] dark:text-slate-400">Optional</span>
          )}
        </div>
      )}

      <div className="relative">
        {LeftIcon && (
          <LeftIcon
            size={16}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#64748B] dark:text-slate-400 pointer-events-none"
          />
        )}
        <input
          id={inputId}
          required={required}
          aria-invalid={error ? 'true' : 'false'}
          className={`w-full h-11 rounded-lg border bg-white text-[#172B4D] placeholder:text-[#94A3B8] text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-[#159A9C]/25 focus:border-[#159A9C] disabled:bg-[#F8FAFC] disabled:text-[#64748B] disabled:cursor-not-allowed dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 ${
            error
              ? 'border-[#DC2626] focus:border-[#DC2626] focus:ring-[#DC2626]/20'
              : 'border-[#E2E8F0] dark:border-slate-700'
          } ${LeftIcon ? 'pl-10' : 'pl-3.5'} ${rightElement ? 'pr-11' : 'pr-3.5'} ${inputClassName}`}
          {...props}
        />
        {rightElement && (
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center">
            {rightElement}
          </div>
        )}
      </div>

      {error ? (
        <p className="text-[12px] text-[#DC2626] font-medium" role="alert">
          {error}
        </p>
      ) : helperText ? (
        <p className="text-[12px] text-[#64748B] dark:text-slate-400">{helperText}</p>
      ) : null}
    </div>
  );
}
