const MAX_QUERY_TOKENS = 64;
const MAX_PHRASE_LENGTH = 512;
const SCORE_PRECISION = 1e6;

export const FIELD_WEIGHTS = Object.freeze({
  title: 12,
  tags: 6,
  content: 2,
});

export const MATCH_MULTIPLIERS = Object.freeze({
  exact: 1.0,
  subwordExact: 0.9,
  compoundBoundary: 0.82,
  prefix: 0.72,
  camelPrefix: 0.7,
  substring: 0.28,
});

export const BONUS_WEIGHTS = Object.freeze({
  exactTitle: 4,
  titleStart: 1.5,
  exactTag: 1.5,
  tagStart: 0.75,
  extraTag: 0.5,
  extraTagCap: 1.0,
  phraseTitle: 16,
  phraseTag: 10,
  phraseContent: 6,
  coverageScale: 18,
  allTermsBonus: 14,
  crossFieldBonus: 0.5,
});

const CJK_RANGE_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const SQL_SAFE_TERM_RE = /^[\x00-\x7f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+$/;
const ALPHA_NUM_OR_CJK_RE = /[a-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/i;

export function escapeLike(str) {
  if (str == null) return '';
  return String(str).replace(/[\\%_]/g, '\\$&');
}

function toSafeString(value) {
  return typeof value === 'string' ? value : '';
}

function toFiniteNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function normalizeWhitespace(str) {
  return str.replace(/\s+/g, ' ').trim();
}

function normalizeLowerNfc(str) {
  return toSafeString(str).normalize('NFC').toLowerCase();
}

function roundScore(score) {
  if (!Number.isFinite(score) || score <= 0) return 0;
  return Math.round(score * SCORE_PRECISION) / SCORE_PRECISION;
}

function isAsciiUpperCode(code) {
  return code >= 65 && code <= 90;
}

function isAsciiLowerCode(code) {
  return code >= 97 && code <= 122;
}

function isAsciiDigitCode(code) {
  return code >= 48 && code <= 57;
}

function isAsciiWordCode(code) {
  return isAsciiUpperCode(code) || isAsciiLowerCode(code) || isAsciiDigitCode(code);
}

function isJoinerCode(code) {
  return code === 45 /* - */ || code === 95 /* _ */;
}

/**
 * Splits a single whitespace-free chunk at CJK/non-CJK boundaries while keeping
 * ASCII punctuation and symbols (e.g. C++, (foo), [bar], KV-Cache, %, _, \)
 * attached to their non-CJK tokens.
 */
function splitMixedScriptChunk(chunk) {
  const parts = [];
  let start = 0;
  let prevIsCjk = CJK_RANGE_RE.test(chunk[0]);

  for (let i = 1; i < chunk.length; i += 1) {
    const isCjk = CJK_RANGE_RE.test(chunk[i]);
    if (isCjk !== prevIsCjk) {
      parts.push(chunk.slice(start, i));
      start = i;
      prevIsCjk = isCjk;
    }
  }
  parts.push(chunk.slice(start));
  return parts;
}

export function normalizeQuery(rawQuery) {
  if (typeof rawQuery !== 'string') return '';
  return normalizeWhitespace(rawQuery.normalize('NFC'));
}

export function tokenizeQuery(rawQuery) {
  if (typeof rawQuery !== 'string') return [];
  const normalized = normalizeWhitespace(rawQuery.normalize('NFC')).toLowerCase();
  if (!normalized) return [];

  const seen = new Set();
  const tokens = [];
  const chunks = normalized.split(' ');

  for (const chunk of chunks) {
    if (!chunk) continue;
    for (const part of splitMixedScriptChunk(chunk)) {
      if (!part || seen.has(part)) continue;
      seen.add(part);
      tokens.push(part);
      if (tokens.length >= MAX_QUERY_TOKENS) return tokens;
    }
  }

  return tokens;
}

export function parseQuery(rawQuery) {
  const trimmed = normalizeQuery(rawQuery);
  if (!trimmed) {
    return { raw: '', phrase: '', tokens: [] };
  }
  const loweredPhrase = trimmed.toLowerCase();
  const phrase =
    loweredPhrase.length > MAX_PHRASE_LENGTH
      ? loweredPhrase.slice(0, MAX_PHRASE_LENGTH)
      : loweredPhrase;
  const tokens = tokenizeQuery(trimmed);
  return { raw: trimmed, phrase, tokens };
}

function classifyOccurrence(origText, normText, idx, termLength, isCjkTerm, isSymbolOnly, sameLength) {
  if (isCjkTerm || isSymbolOnly) {
    return MATCH_MULTIPLIERS.exact;
  }

  const end = idx + termLength;
  const hasPrev = idx > 0;
  const hasNext = end < normText.length;

  const prevNormCode = hasPrev ? normText.charCodeAt(idx - 1) : 0;
  const nextNormCode = hasNext ? normText.charCodeAt(end) : 0;

  const prevOrigCode = hasPrev && sameLength ? origText.charCodeAt(idx - 1) : prevNormCode;
  const currOrigCode = sameLength ? origText.charCodeAt(idx) : normText.charCodeAt(idx);
  const lastOrigCode = sameLength ? origText.charCodeAt(end - 1) : normText.charCodeAt(end - 1);
  const nextOrigCode = hasNext && sameLength ? origText.charCodeAt(end) : nextNormCode;

  const prevIsWord = hasPrev && isAsciiWordCode(prevNormCode);
  const nextIsWord = hasNext && isAsciiWordCode(nextNormCode);
  const prevIsJoiner = hasPrev && isJoinerCode(prevNormCode);
  const nextIsJoiner = hasNext && isJoinerCode(nextNormCode);

  const leftCamel = sameLength && hasPrev && isAsciiLowerCode(prevOrigCode) && isAsciiUpperCode(currOrigCode);
  const rightCamel = sameLength && hasNext && isAsciiLowerCode(lastOrigCode) && isAsciiUpperCode(nextOrigCode);

  const leftStandalone = !prevIsWord && !prevIsJoiner;
  const rightStandalone = !nextIsWord && !nextIsJoiner;

  if (leftStandalone && rightStandalone) {
    return MATCH_MULTIPLIERS.exact;
  }
  if (leftCamel && (rightStandalone || rightCamel)) {
    return MATCH_MULTIPLIERS.subwordExact;
  }
  if ((prevIsJoiner && !nextIsWord) || (!prevIsWord && nextIsJoiner)) {
    return MATCH_MULTIPLIERS.compoundBoundary;
  }
  if (!prevIsWord && nextIsWord) {
    return MATCH_MULTIPLIERS.prefix;
  }
  if (leftCamel && nextIsWord) {
    return MATCH_MULTIPLIERS.camelPrefix;
  }
  return MATCH_MULTIPLIERS.substring;
}

function inspectTermInText(origText, normText, term) {
  if (!normText || !term) {
    return { matched: false, bestMultiplier: 0, count: 0 };
  }

  const isCjkTerm = CJK_RANGE_RE.test(term);
  const isSymbolOnly = !ALPHA_NUM_OR_CJK_RE.test(term);
  const sameLength = origText.length === normText.length;

  let bestMultiplier = 0;
  let count = 0;
  let pos = 0;

  while (pos <= normText.length - term.length) {
    const idx = normText.indexOf(term, pos);
    if (idx === -1) break;

    count += 1;
    const multiplier = classifyOccurrence(
      origText,
      normText,
      idx,
      term.length,
      isCjkTerm,
      isSymbolOnly,
      sameLength
    );
    if (multiplier > bestMultiplier) {
      bestMultiplier = multiplier;
    }

    pos = idx + term.length;
  }

  return {
    matched: count > 0,
    bestMultiplier,
    count,
  };
}

function containsPhrase(phraseText, phrase) {
  if (!phraseText || !phrase || phrase.length > phraseText.length) return false;

  const startNeedsBoundary = isAsciiWordCode(phrase.charCodeAt(0));
  const endNeedsBoundary = isAsciiWordCode(phrase.charCodeAt(phrase.length - 1));

  let pos = 0;
  while (pos <= phraseText.length - phrase.length) {
    const idx = phraseText.indexOf(phrase, pos);
    if (idx === -1) return false;

    const leftOk = !startNeedsBoundary || idx === 0 || !isAsciiWordCode(phraseText.charCodeAt(idx - 1));
    const end = idx + phrase.length;
    const rightOk =
      !endNeedsBoundary || end === phraseText.length || !isAsciiWordCode(phraseText.charCodeAt(end));

    if (leftOk && rightOk) return true;
    pos = idx + 1;
  }

  return false;
}

function freqFactor(count) {
  if (count <= 0) return 0;
  return 1 + Math.min(0.6, Math.log2(count) * 0.2);
}

function extractNoteTags(note) {
  if (!note || !Array.isArray(note.tags)) return [];
  const tags = [];
  for (const tag of note.tags) {
    if (typeof tag !== 'string') continue;
    const trimmed = normalizeWhitespace(tag.normalize('NFC'));
    if (trimmed) tags.push(trimmed);
  }
  return tags;
}

export function buildSqlLikeFilter(tokens, { titleExpr = 'n.title', contentExpr = 'n.content', tagExpr = 'nt.tag' } = {}) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return { canPreFilter: false, clause: '', params: [] };
  }
  const canPreFilter = tokens.every((term) => typeof term === 'string' && term.length > 0 && SQL_SAFE_TERM_RE.test(term));
  if (!canPreFilter) {
    return { canPreFilter: false, clause: '', params: [] };
  }

  const clauses = [];
  const params = [];
  for (const term of tokens) {
    const needle = `%${escapeLike(term)}%`;
    clauses.push(
      `(LOWER(${titleExpr}) LIKE ? ESCAPE '\\' OR LOWER(${contentExpr}) LIKE ? ESCAPE '\\' OR ` +
        `EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND LOWER(${tagExpr}) LIKE ? ESCAPE '\\'))`
    );
    params.push(needle, needle, needle);
  }

  return {
    canPreFilter: true,
    clause: `(${clauses.join(' OR ')})`,
    params,
  };
}

export function scoreNote(note, parsedOrQuery) {
  const parsed =
    typeof parsedOrQuery === 'string'
      ? parseQuery(parsedOrQuery)
      : parsedOrQuery && Array.isArray(parsedOrQuery.tokens)
        ? parsedOrQuery
        : parseQuery('');

  if (!note || typeof note !== 'object' || parsed.tokens.length === 0) {
    return {
      score: 0,
      matched: false,
      matchedTerms: 0,
      totalTerms: parsed.tokens.length,
      coverage: 0,
      exactPhraseField: null,
      fieldsMatched: [],
    };
  }

  const origTitle = toSafeString(note.title).normalize('NFC');
  const normTitle = origTitle.toLowerCase();
  const titlePhraseText = normalizeWhitespace(normTitle);

  const origContent = toSafeString(note.content).normalize('NFC');
  const normContent = origContent.toLowerCase();
  const contentPhraseText = normalizeWhitespace(normContent);

  const origTags = extractNoteTags(note);
  const normTags = origTags.map((t) => t.toLowerCase());

  let totalScore = 0;
  let matchedTerms = 0;
  const matchedFieldSet = new Set();

  for (const term of parsed.tokens) {
    let termMatched = false;

    const titleHit = inspectTermInText(origTitle, normTitle, term);
    if (titleHit.matched) {
      termMatched = true;
      matchedFieldSet.add('title');
      totalScore += FIELD_WEIGHTS.title * titleHit.bestMultiplier * freqFactor(titleHit.count);
      if (titlePhraseText.startsWith(term)) {
        totalScore += BONUS_WEIGHTS.titleStart;
      }
    }

    let bestTagScore = 0;
    let extraMatchedTags = 0;
    for (let i = 0; i < origTags.length; i += 1) {
      const origTag = origTags[i];
      const normTag = normTags[i];
      const tagHit = inspectTermInText(origTag, normTag, term);
      if (!tagHit.matched) continue;

      let singleTagScore = FIELD_WEIGHTS.tags * tagHit.bestMultiplier * freqFactor(tagHit.count);
      if (normTag === term) {
        singleTagScore += BONUS_WEIGHTS.exactTag;
      }
      if (normTag.startsWith(term)) {
        singleTagScore += BONUS_WEIGHTS.tagStart;
      }

      if (bestTagScore === 0) {
        bestTagScore = singleTagScore;
      } else {
        extraMatchedTags += 1;
        if (singleTagScore > bestTagScore) {
          bestTagScore = singleTagScore;
        }
      }
    }
    if (bestTagScore > 0) {
      termMatched = true;
      matchedFieldSet.add('tags');
      totalScore +=
        bestTagScore + Math.min(BONUS_WEIGHTS.extraTagCap, extraMatchedTags * BONUS_WEIGHTS.extraTag);
    }

    const contentHit = inspectTermInText(origContent, normContent, term);
    if (contentHit.matched) {
      termMatched = true;
      matchedFieldSet.add('content');
      totalScore += FIELD_WEIGHTS.content * contentHit.bestMultiplier * freqFactor(contentHit.count);
    }

    if (termMatched) {
      matchedTerms += 1;
    }
  }

  if (matchedTerms === 0) {
    return {
      score: 0,
      matched: false,
      matchedTerms: 0,
      totalTerms: parsed.tokens.length,
      coverage: 0,
      exactPhraseField: null,
      fieldsMatched: [],
    };
  }

  const totalTerms = parsed.tokens.length;
  const coverage = matchedTerms / totalTerms;

  // Multi-term coverage and complete-match bonuses.
  if (totalTerms >= 2) {
    totalScore += coverage * coverage * BONUS_WEIGHTS.coverageScale;
    if (matchedTerms === totalTerms) {
      totalScore += BONUS_WEIGHTS.allTermsBonus;
    }
    if (matchedFieldSet.size > 1) {
      totalScore += (matchedFieldSet.size - 1) * BONUS_WEIGHTS.crossFieldBonus;
    }
  }

  // Exact full-title match bonus (single or multi-term).
  if (parsed.phrase && titlePhraseText === parsed.phrase) {
    totalScore += BONUS_WEIGHTS.exactTitle;
  }

  // Exact contiguous phrase match bonus (multi-term queries).
  let exactPhraseField = null;
  if (totalTerms >= 2 && parsed.phrase) {
    if (containsPhrase(titlePhraseText, parsed.phrase)) {
      totalScore += BONUS_WEIGHTS.phraseTitle;
      exactPhraseField = 'title';
    } else if (normTags.some((t) => containsPhrase(t, parsed.phrase))) {
      totalScore += BONUS_WEIGHTS.phraseTag;
      exactPhraseField = 'tags';
    } else if (containsPhrase(contentPhraseText, parsed.phrase)) {
      totalScore += BONUS_WEIGHTS.phraseContent;
      exactPhraseField = 'content';
    }
  }

  return {
    score: roundScore(totalScore),
    matched: true,
    matchedTerms,
    totalTerms,
    coverage,
    exactPhraseField,
    fieldsMatched: Array.from(matchedFieldSet),
  };
}

function readLikeCount(note) {
  if (!note) return 0;
  return toFiniteNumber(note.like_count ?? note.likeCount);
}

function readCreatedAt(note) {
  if (!note) return '';
  const value = note.created_at ?? note.createdAt;
  return typeof value === 'string' ? value : '';
}

function readNoteId(note) {
  if (!note) return 0;
  return toFiniteNumber(note.id);
}

export function compareByLatest(a, b) {
  const createdA = readCreatedAt(a);
  const createdB = readCreatedAt(b);
  if (createdA !== createdB) {
    return createdA < createdB ? 1 : -1;
  }
  return readNoteId(b) - readNoteId(a);
}

export function compareScoredEntries(a, b) {
  if (a.score !== b.score) {
    return b.score - a.score;
  }
  const likeDiff = readLikeCount(b.note) - readLikeCount(a.note);
  if (likeDiff !== 0) {
    return likeDiff;
  }
  return compareByLatest(a.note, b.note);
}

export function rankNotes(notes, rawQuery) {
  if (!Array.isArray(notes) || notes.length === 0) return [];
  const parsed = parseQuery(rawQuery);
  if (parsed.tokens.length === 0) {
    return notes
      .filter((note) => note && typeof note === 'object')
      .map((note) => ({
        note,
        score: 0,
        matched: false,
        matchedTerms: 0,
        totalTerms: 0,
        coverage: 0,
        exactPhraseField: null,
        fieldsMatched: [],
      }))
      .sort((a, b) => compareByLatest(a.note, b.note));
  }

  const scored = [];
  for (const note of notes) {
    if (!note || typeof note !== 'object') continue;
    const result = scoreNote(note, parsed);
    if (result.matched && result.score > 0) {
      scored.push({ note, ...result });
    }
  }
  scored.sort(compareScoredEntries);
  return scored;
}
