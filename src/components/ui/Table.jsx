import React from 'react';

export function Table({ children, className = '' }) {
  return (
    <div className={`w-full overflow-x-auto rounded-xl border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-800 ${className}`}>
      <table className="w-full text-left border-collapse text-sm">
        {children}
      </table>
    </div>
  );
}

export function TableHead({ children }) {
  return (
    <thead className="bg-[#F8FAFC] dark:bg-slate-900/60 border-b border-[#E2E8F0] dark:border-slate-700">
      {children}
    </thead>
  );
}

export function TableHeaderCell({ children, className = '' }) {
  return (
    <th className={`px-4 py-3 text-[12px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400 whitespace-nowrap ${className}`}>
      {children}
    </th>
  );
}

export function TableRow({ children, className = '', ...props }) {
  return (
    <tr
      className={`border-b last:border-b-0 border-[#E2E8F0] dark:border-slate-700/70 hover:bg-[#F8FAFC] dark:hover:bg-slate-700/30 transition-colors ${className}`}
      {...props}
    >
      {children}
    </tr>
  );
}

export function TableCell({ children, className = '' }) {
  return (
    <td className={`px-4 py-3.5 text-[#172B4D] dark:text-slate-200 align-middle ${className}`}>
      {children}
    </td>
  );
}

export default Table;
