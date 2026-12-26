// Default application settings and session keys (Admin auth is verified via Supabase Auth + public.is_admin())

export const ADMIN_SESSION_STORAGE_KEY = 'prepcbt_admin_auth';

// ============================================================================
// OFFICIAL JAMB UTME MOCK QUESTION COUNTS CONFIGURATION
// Default standard: 60 questions for Use of English, 40 questions each for
// the remaining 3 subjects (Total = 180 questions).
// To modify question counts globally in code or via storage, edit below.
// ============================================================================
export const MOCK_QUESTION_COUNTS_STORAGE_KEY = 'prepcbt_mock_question_counts';

export const DEFAULT_MOCK_QUESTION_COUNTS = {
  english: 60,
  defaultOther: 40
};

export const getMockQuestionCounts = () => {
  try {
    const saved = localStorage.getItem(MOCK_QUESTION_COUNTS_STORAGE_KEY);
    if (saved) {
      return { ...DEFAULT_MOCK_QUESTION_COUNTS, ...JSON.parse(saved) };
    }
  } catch (err) {
    console.warn('Failed to parse saved mock question counts:', err);
  }
  return { ...DEFAULT_MOCK_QUESTION_COUNTS };
};

export const setMockQuestionCounts = (newCounts) => {
  try {
    const merged = { ...DEFAULT_MOCK_QUESTION_COUNTS, ...newCounts };
    localStorage.setItem(MOCK_QUESTION_COUNTS_STORAGE_KEY, JSON.stringify(merged));
    return merged;
  } catch (err) {
    console.error('Failed to save mock question counts:', err);
    return DEFAULT_MOCK_QUESTION_COUNTS;
  }
};

export const getTargetQuestionCountForSubject = (subjectId) => {
  const counts = getMockQuestionCounts();
  if (subjectId === 'english') {
    return Number(counts.english) || 60;
  }
  if (counts[subjectId] !== undefined) {
    return Number(counts[subjectId]) || 40;
  }
  return Number(counts.defaultOther) || 40;
};
