/**
 * ============================================================================
 * PREPCBT .TEX (LATEX SOURCE) QUESTION PARSER
 * Parses LaTeX (.tex) exam files directly into structured CBT questions while
 * preserving exact KaTeX-compatible math ($...$ and $$...$$).
 * ============================================================================
 */

const LETTERS = ['A', 'B', 'C', 'D'];

/**
 * Strip unescaped LaTeX % comments line-by-line while preserving \%
 */
function stripComments(source) {
  return source
    .split('\n')
    .map((line) => {
      let out = '';
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '\\' && i + 1 < line.length) {
          out += ch + line[i + 1];
          i++;
          continue;
        }
        if (ch === '%') {
          break;
        }
        out += ch;
      }
      return out;
    })
    .join('\n');
}

/**
 * Find the matching closing brace index for an opening '{' at startIdx
 */
function findMatchingBrace(str, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < str.length; i++) {
    if (str[i] === '\\' && i + 1 < str.length) {
      i++;
      continue;
    }
    if (str[i] === '{') depth++;
    else if (str[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Replace a LaTeX command like \textbf{...} using a transform function on its inner content.
 */
function replaceBraceCommand(str, cmd, transformFn) {
  let out = str;
  let searchFrom = 0;
  while (searchFrom < out.length) {
    const cmdIdx = out.indexOf(cmd + '{', searchFrom);
    if (cmdIdx === -1) break;
    const braceStart = cmdIdx + cmd.length;
    const braceEnd = findMatchingBrace(out, braceStart);
    if (braceEnd === -1) break;
    const inner = out.slice(braceStart + 1, braceEnd);
    const replacement = transformFn(inner);
    out = out.slice(0, cmdIdx) + replacement + out.slice(braceEnd + 1);
    searchFrom = cmdIdx + replacement.length;
  }
  return out;
}

/**
 * Unwrap / convert text styling commands outside math mode while preserving
 * bold (**...**), italics (*...*), underline (<u>...</u>), uppercase, and fill-in-the-gaps.
 * Preserves everything inside $...$, $$...$$, \(...\), \[...\].
 */
function unwrapTextCommandsOutsideMath(input) {
  const mathSplit = input.split(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$(?:\\\$|[^\$])+?\$)/g);

  return mathSplit
    .map((seg, idx) => {
      // Odd segments are math blocks: keep exact LaTeX, just normalize \( \) and \[ \]
      if (idx % 2 === 1) {
        if (seg.startsWith('\\(') && seg.endsWith('\\)')) {
          return `$${seg.slice(2, -2).trim()}$`;
        }
        if (seg.startsWith('\\[') && seg.endsWith('\\]')) {
          return `$$${seg.slice(2, -2).trim()}$$`;
        }
        return seg;
      }

      // Even segments are prose: preserve bold, italics, underline, uppercase, and fill-in-the-gap
      let s = seg;

      // Fill-in-the-gap blanks like \rule{2cm}{0.4pt}, \hrulefill, \dotfill, \_\_\_\_
      s = s
        .replace(/\\(?:rule|hrulefill|dotfill)(?:\[[^\]]*\])?(?:\{[^}]*\})*(?:\{[^}]*\})?/g, ' <u>________</u> ')
        .replace(/(?:\\_){2,}/g, '<u>________</u>');

      let prev;
      let guard = 0;
      do {
        prev = s;
        guard++;
        // Bold -> **...** (except bare structural prefixes like 5., A., Answer:)
        s = replaceBraceCommand(s, '\\textbf', (inner) => {
          const t = inner.trim();
          if (/^(?:\d+[.)\]:]|[A-D][.)]|(?:Ans(?:wer)?|Key|Correct|Hint|Explanation|Solution|Marking\s*Scheme|Model\s*Answer|Marks?|Topic)\s*:?)$/i.test(t)) {
            return inner;
          }
          return `**${inner}**`;
        });
        // Italics -> *...*
        s = replaceBraceCommand(s, '\\textit', (inner) => `*${inner}*`);
        s = replaceBraceCommand(s, '\\emph', (inner) => `*${inner}*`);
        // Underline / Fill-in-the-gap -> <u>...</u>
        s = replaceBraceCommand(s, '\\underline', (inner) => {
          const stripped = inner.replace(/\\(?:hspace\*?\{[^}]*\}|quad|qquad)|[\s_]/g, '');
          if (!stripped) return '<u>________</u>';
          return `<u>${inner}</u>`;
        });
        // Uppercase commands -> uppercase text
        s = replaceBraceCommand(s, '\\uppercase', (inner) => inner.toUpperCase());
        s = replaceBraceCommand(s, '\\MakeUppercase', (inner) => inner.toUpperCase());
        s = replaceBraceCommand(s, '\\textsc', (inner) => inner.toUpperCase());
        // Plain font wrappers
        s = replaceBraceCommand(s, '\\textrm', (inner) => inner);
        s = replaceBraceCommand(s, '\\textsf', (inner) => inner);
        s = replaceBraceCommand(s, '\\mbox', (inner) => inner);
      } while (s !== prev && guard < 8);

      // Remove common layout/spacing commands outside math
      s = s
        .replace(/\\(?:newpage|pagebreak|clearpage|cleardoublepage|medskip|bigskip|smallskip|noindent|centering|raggedright|par|hfill|vfill|quad|qquad)\b/g, ' ')
        .replace(/\\(?:vspace|hspace)\*?\{[^}]*\}/g, ' ')
        .replace(/\\\\(?:\[[^\]]*\])?/g, ' ')
        .replace(/~+/g, ' ')
        .replace(/``|''/g, '"')
        .replace(/\\&/g, '&')
        .replace(/\\%/g, '%')
        .replace(/\\#/g, '#');

      return s;
    })
    .join('');
}

/**
 * Normalize whitespace while keeping math blocks intact
 */
function cleanInlineText(str) {
  if (!str) return '';
  return str
    .replace(/\s+/g, ' ')
    .replace(/^\s*[:.\-–—]\s*/, '')
    .trim();
}

/**
 * Parse a single LaTeX document body into clean text for the general parser
 * OR directly extract structured questions if LaTeX environments are used.
 */
export function parseTexQuestions(rawTex, defaults = {}) {
  const {
    targetSubject = 'mathematics',
    defaultDifficulty = 'Intermediate',
    targetTopic = '',
    questionFormat = 'objective'
  } = defaults;

  if (!rawTex || !rawTex.trim()) {
    return { questions: [], error: 'The .tex file is empty.' };
  }

  let content = rawTex.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // 1. Strip comments
  content = stripComments(content);

  // 2. Isolate \begin{document} ... \end{document} if present
  const docMatch = content.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/i);
  if (docMatch) {
    content = docMatch[1];
  }

  // 3. Remove common title/header environments
  content = content
    .replace(/\\maketitle\b/g, '')
    .replace(/\\begin\{center\}[\s\S]*?\\end\{center\}/gi, (match) => {
      // Keep center block only if it contains math/questions
      if (/\\item|\\question|\bA[.)]|\(A\)/i.test(match)) return match;
      return '';
    });

  // 4. Try structured LaTeX `exam` class (\question / \choice / \CorrectChoice / \parts)
  if (/\\question\b/i.test(content)) {
    const examQuestions = parseExamClassFormat(content, { targetSubject, defaultDifficulty, targetTopic, questionFormat });
    if (examQuestions.length > 0) {
      return { questions: examQuestions, format: 'LaTeX exam class' };
    }
  }

  // 5. Try structured LaTeX `enumerate` environment with nested options or theory sub-parts
  const enumQuestions = parseEnumerateFormat(content, { targetSubject, defaultDifficulty, targetTopic, questionFormat });
  if (enumQuestions.length > 0) {
    return { questions: enumQuestions, format: 'LaTeX enumerate' };
  }

  // 6. General numbered LaTeX format (e.g. \textbf{5.} Solve for $x$: ...)
  const normalized = unwrapTextCommandsOutsideMath(content)
    // Remove leftover \begin{...} / \end{...} wrapper lines (but keep math envs like matrix/cases/align)
    .replace(/\\(?:begin|end)\{(?:document|enumerate|itemize|tasks|multicols|minipage|flushleft|quote|center|questions|parts)\}(?:\[[^\]]*\])?(?:\{[^}]*\})?/gi, '\n')
    .replace(/\\(?:item|part)(?:\[[^\]]*\])?\s*/g, '\n');

  const numberedQuestions = parseNumberedTextWithMath(normalized, { targetSubject, defaultDifficulty, targetTopic, questionFormat });
  if (numberedQuestions.length > 0) {
    return { questions: numberedQuestions, format: 'LaTeX formatted' };
  }

  return {
    questions: [],
    error: 'Could not detect structured questions in this .tex file. Supported formats: numbered questions (1. / \\textbf{1.}) with options A–D, \\begin{enumerate} with nested \\item, or exam class (\\question / \\choice).'
  };
}

function extractTheoryMarks(text, fallback = 10) {
  const m = String(text || '').match(/(?:\[(\d{1,3})\s*marks?\]|\((\d{1,3})\s*marks?\)|Marks?\s*[:\-]\s*(\d{1,3}))/i);
  if (!m) return fallback;
  const n = parseInt(m[1] || m[2] || m[3], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function formatTheoryParts(raw) {
  return String(raw || '')
    .replace(/\\begin\{parts\}|\\end\{parts\}/gi, '\n')
    .replace(/\\part(?:\[[^\]]*\])?\s*/gi, '\n• ')
    .replace(/\\begin\{subparts\}|\\end\{subparts\}/gi, '\n')
    .replace(/\\subpart(?:\[[^\]]*\])?\s*/gi, '\n  - ');
}

/**
 * Parse LaTeX `exam` document class format
 */
function parseExamClassFormat(content, defaults) {
  const { targetSubject, defaultDifficulty, targetTopic, questionFormat = 'objective' } = defaults;
  const parts = content.split(/\\question(?:\[[^\]]*\])?\s*/i).slice(1);
  const questions = [];

  parts.forEach((rawChunk, idx) => {
    let chunk = rawChunk.trim();
    if (!chunk) return;

    // Extract solution environment if present
    let explanation = 'Official step-by-step solution provided by PrepCBT.';
    const solMatch = chunk.match(/\\begin\{solution\}([\s\S]*?)\\end\{solution\}/i);
    if (solMatch) {
      explanation = cleanInlineText(unwrapTextCommandsOutsideMath(solMatch[1]));
      chunk = chunk.replace(solMatch[0], '');
    }

    if (questionFormat === 'theory') {
      const marks = extractTheoryMarks(chunk, 10);
      const questionText = cleanInlineText(unwrapTextCommandsOutsideMath(formatTheoryParts(chunk)));
      if (questionText) {
        questions.push({
          id: `tex-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          subject: targetSubject,
          difficulty: defaultDifficulty,
          questionFormat: 'theory',
          marks,
          topic: targetTopic.trim(),
          passage: '',
          question: questionText,
          options: [],
          correctOption: null,
          hint: '',
          explanation
        });
      }
      return;
    }

    // Extract choices block
    let correctOption = 'A';
    const options = LETTERS.map((label) => ({ label, text: '' }));
    const choicesMatch = chunk.match(/\\begin\{(?:onepar)?choices\}([\s\S]*?)\\end\{(?:onepar)?choices\}/i);

    let stemRaw = chunk;
    if (choicesMatch) {
      stemRaw = chunk.slice(0, choicesMatch.index);
      const choiceTokens = choicesMatch[1].split(/(\\(?:CorrectChoice|choice)\b)/i);
      let optIdx = 0;
      for (let i = 1; i < choiceTokens.length; i += 2) {
        const marker = choiceTokens[i];
        const optBody = choiceTokens[i + 1] || '';
        if (optIdx < 4) {
          options[optIdx].text = cleanInlineText(unwrapTextCommandsOutsideMath(optBody));
          if (/CorrectChoice/i.test(marker)) {
            correctOption = LETTERS[optIdx];
          }
          optIdx++;
        }
      }
    }

    const questionText = cleanInlineText(unwrapTextCommandsOutsideMath(stemRaw));
    if (questionText && (options[0].text || options[1].text)) {
      options.forEach((o) => { if (!o.text) o.text = `Option ${o.label}`; });
      questions.push({
        id: `tex-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        subject: targetSubject,
        difficulty: defaultDifficulty,
        topic: targetTopic.trim(),
        passage: '',
        question: questionText,
        options,
        correctOption,
        hint: '',
        explanation
      });
    }
  });

  return questions;
}

/**
 * Parse top-level \begin{enumerate} ... \item ... \end{enumerate} where each
 * item contains either a nested enumerate/tasks or A./B./C./D. options.
 */
function parseEnumerateFormat(content, defaults) {
  const { targetSubject, defaultDifficulty, targetTopic } = defaults;

  // Find the first outer \begin{enumerate}...\end{enumerate} by tracking depth
  const startMatch = /\\begin\{enumerate\}(?:\[[^\]]*\])?/i.exec(content);
  if (!startMatch) return [];

  const envRegex = /\\begin\{enumerate\}(?:\[[^\]]*\])?|\\end\{enumerate\}/gi;
  envRegex.lastIndex = startMatch.index;

  let depth = 0;
  let outerBodyStart = startMatch.index + startMatch[0].length;
  let outerBodyEnd = -1;
  let m;
  while ((m = envRegex.exec(content)) !== null) {
    if (/^\\begin/i.test(m[0])) {
      depth++;
    } else {
      depth--;
      if (depth === 0) {
        outerBodyEnd = m.index;
        break;
      }
    }
  }

  if (outerBodyEnd === -1) return [];
  const outerBody = content.slice(outerBodyStart, outerBodyEnd);

  // Split outerBody on depth-0 \item tokens
  const items = [];
  const tokenRegex = /\\begin\{(?:enumerate|itemize|tasks)\}(?:\[[^\]]*\])?(?:\(\d+\))?|\\end\{(?:enumerate|itemize|tasks)\}|\\item(?:\[[^\]]*\])?/gi;
  let nestedDepth = 0;
  let lastStart = -1;
  while ((m = tokenRegex.exec(outerBody)) !== null) {
    const tok = m[0];
    if (/^\\begin/i.test(tok)) {
      nestedDepth++;
    } else if (/^\\end/i.test(tok)) {
      nestedDepth = Math.max(0, nestedDepth - 1);
    } else if (/^\\item/i.test(tok) && nestedDepth === 0) {
      if (lastStart !== -1) {
        items.push(outerBody.slice(lastStart, m.index).trim());
      }
      lastStart = m.index + tok.length;
    }
  }
  if (lastStart !== -1) {
    items.push(outerBody.slice(lastStart).trim());
  }

  if (items.length === 0) return [];

  const questions = [];
  items.forEach((rawItem, idx) => {
    let item = rawItem;

    // Extract Answer / Explanation / Hint from unwrapped text
    const itemUnwrappedForMeta = unwrapTextCommandsOutsideMath(item);
    const ansMatch = itemUnwrappedForMeta.match(/(?:Ans(?:wer)?|Key|Correct)\s*[:\-=]\s*([A-D])\b/i);
    const correctOption = ansMatch ? ansMatch[1].toUpperCase() : 'A';

    const hintMatch = itemUnwrappedForMeta.match(/(?:Hint)\s*[:]\s*([^\n]+)/i);
    const hint = hintMatch ? cleanInlineText(hintMatch[1]) : '';

    const expMatch = itemUnwrappedForMeta.match(/(?:Explanation|Solution|Marking\s*Scheme|Model\s*Answer)\s*[:]\s*([\s\S]*?)(?=(?:\n\s*\n|$))/i);
    const explanation = expMatch
      ? cleanInlineText(expMatch[1])
      : 'Official step-by-step solution provided by PrepCBT.';

    if (defaults.questionFormat === 'theory') {
      const marks = extractTheoryMarks(itemUnwrappedForMeta, 10);
      const cleanTheory = unwrapTextCommandsOutsideMath(
        item
          .replace(/\\begin\{(?:enumerate|itemize)\}(?:\[[^\]]*\])?/gi, '\n')
          .replace(/\\end\{(?:enumerate|itemize)\}/gi, '\n')
          .replace(/\\item(?:\[([^\]]*)\])?\s*/gi, (_, lbl) => (lbl ? `\n(${lbl}) ` : '\n• '))
      )
        .replace(/(?:Hint)\s*[:][^\n]*/gi, '')
        .replace(/(?:Explanation|Solution|Marking\s*Scheme|Model\s*Answer)\s*[:][\s\S]*/gi, '')
        .trim();

      const questionText = cleanInlineText(cleanTheory);
      if (questionText) {
        questions.push({
          id: `tex-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          subject: targetSubject,
          difficulty: defaultDifficulty,
          questionFormat: 'theory',
          marks,
          topic: targetTopic.trim(),
          passage: '',
          question: questionText,
          options: [],
          correctOption: null,
          hint,
          explanation
        });
      }
      return;
    }

    // Check for nested options environment: enumerate / itemize / tasks
    const nestedMatch = item.match(/\\begin\{(enumerate|itemize|tasks)\}(?:\[[^\]]*\])?(?:\(\d+\))?([\s\S]*?)\\end\{\1\}/i);
    const options = LETTERS.map((label) => ({ label, text: '' }));
    let stemRaw = item;

    if (nestedMatch) {
      stemRaw = item.slice(0, nestedMatch.index);
      const innerOpts = nestedMatch[2]
        .split(/\\(?:item|task)(?:\[[^\]]*\])?\s*/i)
        .slice(1)
        .map((s) => cleanInlineText(unwrapTextCommandsOutsideMath(s)));

      if (innerOpts.length < 2) return;
      for (let i = 0; i < Math.min(4, innerOpts.length); i++) {
        options[i].text = innerOpts[i];
      }
    } else {
      // Fallback: A. / B. / C. / D. inside the item
      const cleanItem = unwrapTextCommandsOutsideMath(item)
        .replace(/(?:Ans(?:wer)?|Key|Correct)\s*[:\-=]\s*[A-D]\b[^\n]*/gi, '')
        .replace(/(?:Hint)\s*[:][^\n]*/gi, '')
        .replace(/(?:Explanation|Solution)\s*[:][\s\S]*/gi, '')
        .trim();

      const parsed = extractStemAndOptions(cleanItem);
      if (!parsed.options[0].text && !parsed.options[1].text) return;
      stemRaw = parsed.stem;
      parsed.options.forEach((o, i) => { options[i].text = o.text; });
    }

    const questionText = cleanInlineText(unwrapTextCommandsOutsideMath(stemRaw));
    if (questionText && (options[0].text || options[1].text)) {
      options.forEach((o) => { if (!o.text) o.text = `Option ${o.label}`; });
      questions.push({
        id: `tex-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        subject: targetSubject,
        difficulty: defaultDifficulty,
        topic: targetTopic.trim(),
        passage: '',
        question: questionText,
        options,
        correctOption,
        hint,
        explanation
      });
    }
  });

  return questions;
}

/**
 * Extract question stem and A/B/C/D options from unwrapped LaTeX text
 */
function extractStemAndOptions(body) {
  const optRegex = /(?:^|\n|\s)(?:\(([A-D])\)|\[([A-D])\]|([A-D])[.)])\s+/g;
  const optMatches = [];
  let om;
  while ((om = optRegex.exec(body)) !== null) {
    const letter = (om[1] || om[2] || om[3]).toUpperCase();
    optMatches.push({ index: om.index, len: om[0].length, letter });
  }

  const options = LETTERS.map((label) => ({ label, text: '' }));
  let stem = body;

  if (optMatches.length > 0) {
    stem = body.slice(0, optMatches[0].index).trim();
    for (let j = 0; j < optMatches.length; j++) {
      const cur = optMatches[j];
      const nxt = optMatches[j + 1];
      const optText = body.slice(cur.index + cur.len, nxt ? nxt.index : body.length).trim();
      const target = options.find((o) => o.label === cur.letter);
      if (target) target.text = cleanInlineText(optText);
    }
  }

  return { stem: cleanInlineText(stem), options };
}

/**
 * Parse numbered questions from unwrapped LaTeX text while keeping math intact
 */
function parseNumberedTextWithMath(text, defaults) {
  const { targetSubject, defaultDifficulty, targetTopic, questionFormat = 'objective' } = defaults;

  // Match question numbers at start of line (e.g. "1. ", "5. ", "Q2: ", "Question 3.")
  const qRegex = /(?:^|\n)\s*(?:Q(?:uestion)?\.?\s*)?(\d{1,3})[.)\]:]\s+(?=[A-Za-z0-9"'\[(\$\_\-\\])/g;
  const matches = [];
  let m;
  while ((m = qRegex.exec(text)) !== null) {
    matches.push({ index: m.index, matchLen: m[0].length, qNum: parseInt(m[1], 10) });
  }

  const questions = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nxt = matches[i + 1];
    const chunk = text.slice(cur.index + cur.matchLen, nxt ? nxt.index : text.length).trim();
    if (!chunk) continue;

    const topicMatch = chunk.match(/(?:^|\n)\s*(?:Topic|Unit|Chapter|Section)\s*[:]\s*([^\n]+)/i);
    const topic = topicMatch ? topicMatch[1].trim() : targetTopic.trim();

    const ansMatch = chunk.match(/(?:^|\n)\s*(?:Ans(?:wer)?|Key|Correct)\s*[:\-=]\s*([A-D])\b/i);
    const correctOption = ansMatch ? ansMatch[1].toUpperCase() : 'A';

    const hintMatch = chunk.match(/(?:^|\n)\s*(?:Hint)\s*[:]\s*([^\n]+)/i);
    const hint = hintMatch ? cleanInlineText(hintMatch[1]) : '';

    const expMatch = chunk.match(/(?:^|\n)\s*(?:Explanation|Solution|Marking\s*Scheme|Model\s*Answer)\s*[:]\s*([\s\S]*?)(?=(?:\n\s*\n\s*\n|$))/i);
    const explanation = expMatch
      ? cleanInlineText(expMatch[1])
      : 'Official step-by-step solution provided by PrepCBT.';

    const body = chunk
      .replace(/(?:^|\n)\s*(?:Ans(?:wer)?|Key|Correct)\s*[:\-=]\s*[A-D]\b[^\n]*/gi, '')
      .replace(/(?:^|\n)\s*(?:Hint)\s*[:][^\n]*/gi, '')
      .replace(/(?:^|\n)\s*(?:Topic|Unit|Chapter|Section)\s*[:][^\n]*/gi, '')
      .replace(/(?:^|\n)\s*(?:Explanation|Solution|Marking\s*Scheme|Model\s*Answer)\s*[:][\s\S]*/gi, '')
      .trim();

    if (questionFormat === 'theory') {
      const marks = extractTheoryMarks(chunk, 10);
      const stem = body.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      if (stem) {
        questions.push({
          id: `tex-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          subject: targetSubject,
          difficulty: defaultDifficulty,
          questionFormat: 'theory',
          marks,
          topic,
          passage: '',
          question: stem,
          options: [],
          correctOption: null,
          hint,
          explanation
        });
      }
      continue;
    }

    const { stem, options } = extractStemAndOptions(body);
    if (stem && (options[0].text || options[1].text)) {
      options.forEach((o) => { if (!o.text) o.text = `Option ${o.label}`; });
      questions.push({
        id: `tex-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
        subject: targetSubject,
        difficulty: defaultDifficulty,
        topic,
        passage: '',
        question: stem,
        options,
        correctOption,
        hint,
        explanation
      });
    }
  }

  return questions;
}
