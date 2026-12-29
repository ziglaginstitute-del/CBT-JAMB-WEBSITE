/**
 * Helpers for structured theory & calculative question responses.
 * Backward compatible with legacy plain-string responses.
 */

export const THEORY_SYMBOL_TOOLBAR = [
  '×', '÷', '²', '³', '√', 'π', 'θ', 'Δ', '→', '⇌', '≥', '≤', '°C', 'mol/dm³', 'm/s²'
];

export const parseTheoryResponse = (raw) => {
  if (!raw) {
    return { workings: '', finalAnswer: '', attachmentPath: '', attachmentName: '' };
  }
  if (typeof raw === 'object') {
    return {
      workings: String(raw.workings || ''),
      finalAnswer: String(raw.finalAnswer || ''),
      attachmentPath: String(raw.attachmentPath || ''),
      attachmentName: String(raw.attachmentName || '')
    };
  }
  const str = String(raw);
  if (str.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object' && ('workings' in parsed || 'finalAnswer' in parsed || 'attachmentPath' in parsed)) {
        return {
          workings: String(parsed.workings || ''),
          finalAnswer: String(parsed.finalAnswer || ''),
          attachmentPath: String(parsed.attachmentPath || ''),
          attachmentName: String(parsed.attachmentName || '')
        };
      }
    } catch {
      // Fall through to plain text
    }
  }
  return { workings: str, finalAnswer: '', attachmentPath: '', attachmentName: '' };
};

export const serializeTheoryResponse = ({ workings = '', finalAnswer = '', attachmentPath = '', attachmentName = '' }) => {
  const cleanWorkings = String(workings || '');
  const cleanFinal = String(finalAnswer || '');
  const cleanPath = String(attachmentPath || '');
  const cleanName = String(attachmentName || '');

  if (!cleanWorkings.trim() && !cleanFinal.trim() && !cleanPath.trim()) {
    return '';
  }
  if (!cleanFinal.trim() && !cleanPath.trim()) {
    return cleanWorkings;
  }
  return JSON.stringify({
    workings: cleanWorkings,
    finalAnswer: cleanFinal,
    attachmentPath: cleanPath,
    attachmentName: cleanName
  });
};
