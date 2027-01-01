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

// ============================================================================
// F20: X-Style Advanced Search DSL, SQLite FTS5 + BM25, CJK & Code-Symbol Hybrid
// ============================================================================

const FTS5_MAX_CANDIDATES = 400;
const MAX_CJK_BIGRAMS = 16;
const BM25_BOOST_SCALE = 4.0;
const PURE_ASCII_ALNUM_RE = /^[a-z0-9]{2,}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_SYMBOL_OPERATOR_RE = /(::|__|->|\+\+|#)/;
const CODE_DOT_IDENTIFIER_RE = /[a-z0-9_]\.[a-z0-9_]/i;
const CAMEL_CASE_TRANSITION_RE = /[a-z][A-Z]/;
const UNICODE_WORD_OR_CJK_RE = /[a-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/i;

function isValidIsoDate(str) {
  if (typeof str !== 'string' || !ISO_DATE_RE.test(str)) return false;
  const year = Number(str.slice(0, 4));
  const month = Number(str.slice(5, 7));
  const day = Number(str.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function normalizeTagKey(raw) {
  return normalizeWhitespace(toSafeString(raw).normalize('NFC')).toLowerCase();
}

function normalizeAuthorKey(raw) {
  return toSafeString(raw).normalize('NFC').trim().toLowerCase();
}

export function isCodeSymbolToken(rawToken) {
  if (typeof rawToken !== 'string' || rawToken.length < 2) return false;
  if (!/[a-z0-9]/i.test(rawToken)) return false;
  if (CODE_SYMBOL_OPERATOR_RE.test(rawToken)) return true;
  if (CODE_DOT_IDENTIFIER_RE.test(rawToken)) return true;
  if (CAMEL_CASE_TRANSITION_RE.test(rawToken)) return true;
  return false;
}

export function extractCjkBigrams(text, maxBigrams = MAX_CJK_BIGRAMS) {
  if (typeof text !== 'string' || text.length < 2) return [];
  const normalized = text.normalize('NFC');
  const seen = new Set();
  const bigrams = [];

  for (let i = 0; i < normalized.length - 1; i += 1) {
    const a = normalized[i];
    const b = normalized[i + 1];
    if (CJK_RANGE_RE.test(a) && CJK_RANGE_RE.test(b)) {
      const pair = a + b;
      if (!seen.has(pair)) {
        seen.add(pair);
        bigrams.push(pair);
        if (bigrams.length >= maxBigrams) return bigrams;
      }
    }
  }
  return bigrams;
}

export function parseSearchDsl(rawQuery) {
  const empty = {
    raw: '',
    textQuery: '',
    phrases: [],
    filters: {
      fromAuthors: [],
      tags: [],
      hasImage: false,
      hasCode: false,
      sinceDate: null,
    },
    hasDsl: false,
    hasQuery: false,
  };

  if (typeof rawQuery !== 'string') return empty;
  const trimmedRaw = normalizeQuery(rawQuery);
  if (!trimmedRaw) return empty;

  const fromAuthors = [];
  const seenAuthors = new Set();
  const tags = [];
  const seenTags = new Set();
  const phrases = [];
  const seenPhrases = new Set();
  const textParts = [];

  let hasImage = false;
  let hasCode = false;
  let sinceDate = null;
  let hasDsl = false;

  const addAuthor = (val) => {
    const cleaned = val.replace(/^@+/, '').trim();
    if (!cleaned) return false;
    const norm = normalizeAuthorKey(cleaned);
    if (!norm) return false;
    if (!seenAuthors.has(norm)) {
      seenAuthors.add(norm);
      fromAuthors.push(norm);
    }
    return true;
  };

  const addTag = (val) => {
    const cleaned = val.replace(/^#+/, '').trim();
    if (!cleaned) return false;
    const norm = normalizeTagKey(cleaned);
    if (!norm) return false;
    if (!seenTags.has(norm)) {
      seenTags.add(norm);
      tags.push(norm);
    }
    return true;
  };

  const len = trimmedRaw.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(trimmedRaw[i])) i += 1;
    if (i >= len) break;

    // Quoted exact phrase: "..."
    if (trimmedRaw[i] === '"') {
      const closeIdx = trimmedRaw.indexOf('"', i + 1);
      if (closeIdx !== -1) {
        const inner = normalizeWhitespace(trimmedRaw.slice(i + 1, closeIdx));
        if (inner) {
          const phraseKey = inner.toLowerCase();
          if (!seenPhrases.has(phraseKey)) {
            seenPhrases.add(phraseKey);
            phrases.push(inner);
          }
          hasDsl = true;
        }
        i = closeIdx + 1;
        continue;
      }
      // Unclosed quote falls back safely to plain text token
    }

    let end = i;
    while (end < len && !/\s/.test(trimmedRaw[end])) end += 1;
    const token = trimmedRaw.slice(i, end);

    // Quoted operator value: from:"@user" or tag:"KV Cache"
    const quotedOpMatch = /^(from|tag):"(.*)$/i.exec(token);
    if (quotedOpMatch) {
      const opName = quotedOpMatch[1].toLowerCase();
      const quoteStart = i + quotedOpMatch[1].length + 1;
      const closeIdx = trimmedRaw.indexOf('"', quoteStart + 1);
      if (closeIdx !== -1) {
        const rawVal = normalizeWhitespace(trimmedRaw.slice(quoteStart + 1, closeIdx));
        const ok = opName === 'from' ? addAuthor(rawVal) : addTag(rawVal);
        if (ok) {
          hasDsl = true;
        } else {
          textParts.push(trimmedRaw.slice(i, closeIdx + 1));
        }
        i = closeIdx + 1;
        continue;
      }
      // Unclosed quote in operator -> treat as plain text without throwing
      textParts.push(token);
      i = end;
      continue;
    }

    // Unquoted operator: from:, tag:, has:, since:
    const colonIdx = token.indexOf(':');
    if (colonIdx > 0 && colonIdx < token.length - 1) {
      const op = token.slice(0, colonIdx).toLowerCase();
      const val = token.slice(colonIdx + 1);

      if (op === 'from') {
        if (addAuthor(val)) {
          hasDsl = true;
          i = end;
          continue;
        }
      } else if (op === 'tag') {
        if (addTag(val)) {
          hasDsl = true;
          i = end;
          continue;
        }
      } else if (op === 'has') {
        const lowered = val.toLowerCase();
        if (lowered === 'image' || lowered === 'images') {
          hasImage = true;
          hasDsl = true;
          i = end;
          continue;
        }
        if (lowered === 'code') {
          hasCode = true;
          hasDsl = true;
          i = end;
          continue;
        }
      } else if (op === 'since') {
        if (isValidIsoDate(val)) {
          if (sinceDate === null || val > sinceDate) {
            sinceDate = val;
          }
          hasDsl = true;
          i = end;
          continue;
        }
      }
    }

    textParts.push(token);
    i = end;
  }

  const textQuery = hasDsl ? normalizeWhitespace(textParts.join(' ')) : trimmedRaw;
  const hasQuery = Boolean(textQuery.length > 0 || hasDsl);

  return {
    raw: trimmedRaw,
    textQuery,
    phrases,
    filters: {
      fromAuthors,
      tags,
      hasImage,
      hasCode,
      sinceDate,
    },
    hasDsl,
    hasQuery,
  };
}

// ----------------------------------------------------------------------------
// SQLite FTS5 + BM25 Synchronization Helpers
// ----------------------------------------------------------------------------

export function ensureNotesFtsSchema(db) {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
      title,
      tags,
      content,
      tokenize='unicode61 remove_diacritics 2'
    );
  `);
}

function toValidNoteId(noteId) {
  const num = Number(noteId);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

export function deleteNoteFts(db, noteId) {
  const id = toValidNoteId(noteId);
  if (id === null) return false;
  db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(id);
  return true;
}

export function syncNoteFts(db, noteId) {
  const id = toValidNoteId(noteId);
  if (id === null) return false;

  db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(id);
  const note = db.prepare('SELECT id, title, content FROM notes WHERE id = ?').get(id);
  if (!note) return false;

  const tagRows = db
    .prepare('SELECT tag FROM note_tags WHERE note_id = ? ORDER BY position ASC')
    .all(id);
  const tagsText = tagRows
    .map((r) => toSafeString(r.tag).trim())
    .filter(Boolean)
    .join(' ');

  db.prepare('INSERT INTO notes_fts (rowid, title, tags, content) VALUES (?, ?, ?, ?)').run(
    note.id,
    toSafeString(note.title),
    tagsText,
    toSafeString(note.content)
  );
  return true;
}

export function rebuildAllNotesFts(db) {
  ensureNotesFtsSchema(db);
  db.exec('SAVEPOINT blacknote_fts_rebuild');
  try {
    db.exec('DELETE FROM notes_fts');
    const notes = db.prepare('SELECT id, title, content FROM notes ORDER BY id ASC').all();
    const tagRows = db
      .prepare('SELECT note_id, tag FROM note_tags ORDER BY note_id ASC, position ASC')
      .all();

    const tagsByNote = new Map();
    for (const row of tagRows) {
      const t = toSafeString(row.tag).trim();
      if (!t) continue;
      if (!tagsByNote.has(row.note_id)) {
        tagsByNote.set(row.note_id, []);
      }
      tagsByNote.get(row.note_id).push(t);
    }

    const insertStmt = db.prepare(
      'INSERT INTO notes_fts (rowid, title, tags, content) VALUES (?, ?, ?, ?)'
    );
    for (const note of notes) {
      const tagsText = (tagsByNote.get(note.id) || []).join(' ');
      insertStmt.run(
        note.id,
        toSafeString(note.title),
        tagsText,
        toSafeString(note.content)
      );
    }

    db.exec('RELEASE SAVEPOINT blacknote_fts_rebuild');
    return notes.length;
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT blacknote_fts_rebuild');
      db.exec('RELEASE SAVEPOINT blacknote_fts_rebuild');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function ensureNotesFtsSynced(db) {
  ensureNotesFtsSchema(db);
  const notesCount = Number(db.prepare('SELECT COUNT(*) AS count FROM notes').get()?.count ?? 0);
  const ftsCount = Number(db.prepare('SELECT COUNT(*) AS count FROM notes_fts').get()?.count ?? 0);

  let outOfSync = notesCount !== ftsCount;
  if (!outOfSync && notesCount > 0) {
    const missing = db
      .prepare(
        'SELECT 1 AS missing FROM notes n WHERE NOT EXISTS (SELECT 1 FROM notes_fts f WHERE f.rowid = n.id) LIMIT 1'
      )
      .get();
    if (missing) {
      outOfSync = true;
    } else {
      const orphan = db
        .prepare(
          'SELECT 1 AS orphan FROM notes_fts f WHERE NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = f.rowid) LIMIT 1'
        )
        .get();
      if (orphan) {
        outOfSync = true;
      }
    }
  }

  if (outOfSync) {
    const count = rebuildAllNotesFts(db);
    return { rebuilt: true, count };
  }
  return { rebuilt: false, count: notesCount };
}

// ----------------------------------------------------------------------------
// Safe FTS5 Query Builder & BM25 Candidate Retrieval
// ----------------------------------------------------------------------------

function quoteFts5Literal(str) {
  const sanitized = str.replace(/\0/g, '');
  return `"${sanitized.replace(/"/g, '""')}"`;
}

export function buildSafeFts5Query(textQuery, phrases = []) {
  const textTerms = [];
  const seenText = new Set();

  if (typeof textQuery === 'string' && textQuery.trim()) {
    const tokens = tokenizeQuery(textQuery);
    for (const token of tokens) {
      if (!token || !UNICODE_WORD_OR_CJK_RE.test(token)) continue;
      if (seenText.has(token)) continue;
      seenText.add(token);

      const quoted = quoteFts5Literal(token);
      if (PURE_ASCII_ALNUM_RE.test(token)) {
        textTerms.push(`${quoted}*`);
      } else {
        textTerms.push(quoted);
      }
    }
  }

  const strictPhrases = [];
  const cjkPhrases = [];
  const seenPhrase = new Set();

  if (Array.isArray(phrases)) {
    for (const rawPhrase of phrases) {
      if (typeof rawPhrase !== 'string') continue;
      const cleaned = normalizeWhitespace(rawPhrase.normalize('NFC'));
      if (!cleaned || !UNICODE_WORD_OR_CJK_RE.test(cleaned)) continue;
      const key = cleaned.toLowerCase();
      if (seenPhrase.has(key)) continue;
      seenPhrase.add(key);

      const quoted = quoteFts5Literal(cleaned);
      if (CJK_RANGE_RE.test(cleaned)) {
        cjkPhrases.push(quoted);
      } else {
        strictPhrases.push(quoted);
      }
    }
  }

  if (textTerms.length === 0 && strictPhrases.length === 0 && cjkPhrases.length === 0) {
    return null;
  }

  // Phrase-only query: require all phrases strictly.
  if (textTerms.length === 0) {
    return [...strictPhrases, ...cjkPhrases].join(' AND ');
  }

  const orParts = [...textTerms, ...cjkPhrases];
  const textExpr = orParts.length === 1 ? orParts[0] : `(${orParts.join(' OR ')})`;

  if (strictPhrases.length === 0) {
    return orParts.join(' OR ');
  }

  return `${strictPhrases.join(' AND ')} AND ${textExpr}`;
}

export function queryFts5Candidates(db, textQuery, phrases = []) {
  const scores = new Map();
  if (!db) return scores;

  const ftsQuery = buildSafeFts5Query(textQuery, phrases);
  if (!ftsQuery) return scores;

  try {
    const rows = db
      .prepare(
        'SELECT rowid AS id, bm25(notes_fts, 12.0, 6.0, 2.0) AS bm25_rank ' +
          'FROM notes_fts WHERE notes_fts MATCH ? ORDER BY bm25_rank ASC LIMIT ?'
      )
      .all(ftsQuery, FTS5_MAX_CANDIDATES);

    for (const row of rows) {
      const id = Number(row.id);
      if (!Number.isFinite(id)) continue;
      const bm25Score = Math.max(0, -toFiniteNumber(row.bm25_rank));
      scores.set(id, bm25Score);
    }
  } catch {
    return new Map();
  }

  return scores;
}

// ----------------------------------------------------------------------------
// DSL SQL Filter Builder & Hybrid Search Engine
// ----------------------------------------------------------------------------

export function buildDslSqlFilter(dsl, { explicitTag = null } = {}) {
  const whereClauses = [];
  const params = [];
  const filters = dsl && typeof dsl === 'object' && dsl.filters ? dsl.filters : {};

  // from: (OR within authors)
  if (Array.isArray(filters.fromAuthors) && filters.fromAuthors.length > 0) {
    const authors = [];
    const seen = new Set();
    for (const rawAuthor of filters.fromAuthors) {
      const norm = normalizeAuthorKey(toSafeString(rawAuthor).replace(/^@+/, ''));
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      authors.push(norm);
    }
    if (authors.length > 0) {
      const placeholders = authors.map(() => '?').join(', ');
      whereClauses.push(`LOWER(n.author_username) IN (${placeholders})`);
      params.push(...authors);
    }
  }

  // tag: + explicitTag (AND across distinct tags)
  const distinctTags = [];
  const seenTags = new Set();
  const pushTag = (rawTag, stripHash) => {
    if (typeof rawTag !== 'string') return;
    const cleaned = stripHash ? rawTag.replace(/^#+/, '') : rawTag;
    const norm = normalizeTagKey(cleaned);
    if (!norm || seenTags.has(norm)) return;
    seenTags.add(norm);
    distinctTags.push(norm);
  };
  if (Array.isArray(filters.tags)) {
    for (const t of filters.tags) pushTag(t, true);
  }
  if (explicitTag) {
    pushTag(explicitTag, false);
  }
  for (const tagNorm of distinctTags) {
    whereClauses.push(
      'EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_norm = ?)'
    );
    params.push(tagNorm);
  }

  // has:image
  if (filters.hasImage) {
    whereClauses.push('EXISTS (SELECT 1 FROM note_images ni WHERE ni.note_id = n.id)');
  }

  // has:code (fenced ``` / ~~~ or inline `)
  if (filters.hasCode) {
    whereClauses.push(
      "(n.content LIKE ? ESCAPE '\\' OR n.content LIKE ? ESCAPE '\\' OR n.content LIKE ? ESCAPE '\\')"
    );
    params.push('%```%', '%~~~%', '%`%');
  }

  // since:YYYY-MM-DD (prefix-compatible ISO timestamp comparison)
  if (typeof filters.sinceDate === 'string' && isValidIsoDate(filters.sinceDate)) {
    whereClauses.push('n.created_at >= ?');
    params.push(filters.sinceDate);
  }

  // "exact phrase" (AND across distinct phrases)
  if (Array.isArray(dsl?.phrases) && dsl.phrases.length > 0) {
    const seenPhrases = new Set();
    for (const rawPhrase of dsl.phrases) {
      const normPhrase = normalizeWhitespace(toSafeString(rawPhrase).normalize('NFC')).toLowerCase();
      if (!normPhrase || seenPhrases.has(normPhrase)) continue;
      seenPhrases.add(normPhrase);
      const needle = `%${escapeLike(normPhrase)}%`;
      whereClauses.push(
        "(LOWER(n.title) LIKE ? ESCAPE '\\' OR LOWER(n.content) LIKE ? ESCAPE '\\' OR " +
          "EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND LOWER(nt.tag) LIKE ? ESCAPE '\\'))"
      );
      params.push(needle, needle, needle);
    }
  }

  return { whereClauses, params };
}

function loadTagsForNoteIdsDefault(db, noteIds) {
  const map = new Map();
  if (!db || !Array.isArray(noteIds) || noteIds.length === 0) return map;
  const CHUNK_SIZE = 500;
  for (let i = 0; i < noteIds.length; i += CHUNK_SIZE) {
    const chunk = noteIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders}) ORDER BY note_id ASC, position ASC`
      )
      .all(...chunk);
    for (const row of rows) {
      if (!map.has(row.note_id)) map.set(row.note_id, []);
      map.get(row.note_id).push(row.tag);
    }
  }
  return map;
}

function readTagsFromHydrated(tagsLookup, noteId) {
  if (!tagsLookup) return [];
  if (tagsLookup instanceof Map) {
    const list = tagsLookup.get(noteId);
    return Array.isArray(list) ? list : [];
  }
  if (typeof tagsLookup === 'object') {
    const list = tagsLookup[noteId];
    return Array.isArray(list) ? list : [];
  }
  return [];
}

function extractRawCodeSymbolTokens(textQuery, phrases = []) {
  const result = [];
  const seen = new Set();
  const scan = (str) => {
    const normalized = normalizeQuery(str);
    if (!normalized) return;
    for (const chunk of normalized.split(' ')) {
      if (!chunk) continue;
      for (const part of splitMixedScriptChunk(chunk)) {
        if (!isCodeSymbolToken(part)) continue;
        const key = part.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({ raw: part, lower: key });
      }
    }
  };
  scan(textQuery);
  if (Array.isArray(phrases)) {
    for (const p of phrases) scan(p);
  }
  return result;
}

function computeCodeSymbolBoost(origTitle, normTitle, origTags, normTags, origContent, normContent, codeTokens) {
  if (!codeTokens || codeTokens.length === 0) return 0;
  let boost = 0;

  for (const { raw, lower } of codeTokens) {
    let tokenBoost = 0;
    if (normTitle.includes(lower)) {
      tokenBoost = Math.max(tokenBoost, origTitle.includes(raw) ? 13 : 10);
    }
    if (normTags.some((t) => t.includes(lower))) {
      const exactCase = origTags.some((t) => t.includes(raw));
      tokenBoost = Math.max(tokenBoost, exactCase ? 8 : 6);
    }
    if (normContent.includes(lower)) {
      tokenBoost = Math.max(tokenBoost, origContent.includes(raw) ? 5.5 : 4);
    }
    boost += tokenBoost;
  }

  return boost;
}

function computeCjkBigramScore(normTitle, normTags, normContent, cjkTokensWithBigrams) {
  if (!cjkTokensWithBigrams || cjkTokensWithBigrams.length === 0) return 0;
  let total = 0;

  for (const { term, bigrams } of cjkTokensWithBigrams) {
    // If exact CJK term already matched in any field, scoreNote already scored it at full weight.
    if (
      normTitle.includes(term) ||
      normContent.includes(term) ||
      normTags.some((t) => t.includes(term))
    ) {
      continue;
    }

    const minRequired = Math.min(2, bigrams.length);
    let titleMatches = 0;
    let tagMatches = 0;
    let contentMatches = 0;
    let anyMatches = 0;

    for (const bg of bigrams) {
      const inTitle = normTitle.includes(bg);
      const inTag = normTags.some((t) => t.includes(bg));
      const inContent = normContent.includes(bg);
      if (inTitle) titleMatches += 1;
      if (inTag) tagMatches += 1;
      if (inContent) contentMatches += 1;
      if (inTitle || inTag || inContent) anyMatches += 1;
    }

    if (anyMatches >= minRequired) {
      const coverage = anyMatches / bigrams.length;
      const bestFieldWeight =
        titleMatches > 0
          ? FIELD_WEIGHTS.title
          : tagMatches > 0
            ? FIELD_WEIGHTS.tags
            : FIELD_WEIGHTS.content;
      total += bestFieldWeight * 0.25 * coverage;
    }
  }

  return total;
}

function evaluateRequiredPhrases(titlePhraseText, normTitle, normTags, contentPhraseText, normContent, phrases) {
  if (!Array.isArray(phrases) || phrases.length === 0) {
    return { allMatched: true, bonus: 0, exactPhraseField: null };
  }

  let bonus = 0;
  let exactPhraseField = null;

  for (const rawPhrase of phrases) {
    const normPhrase = normalizeWhitespace(toSafeString(rawPhrase).normalize('NFC')).toLowerCase();
    if (!normPhrase) continue;

    const inTitle = normTitle.includes(normPhrase) || titlePhraseText.includes(normPhrase);
    const inTag = normTags.some((t) => t.includes(normPhrase));
    const inContent = normContent.includes(normPhrase) || contentPhraseText.includes(normPhrase);

    if (!inTitle && !inTag && !inContent) {
      return { allMatched: false, bonus: 0, exactPhraseField: null };
    }

    if (inTitle) {
      bonus += BONUS_WEIGHTS.phraseTitle;
      if (titlePhraseText === normPhrase) {
        bonus += BONUS_WEIGHTS.exactTitle;
      }
      if (!exactPhraseField) exactPhraseField = 'title';
    } else if (inTag) {
      bonus += BONUS_WEIGHTS.phraseTag;
      if (!exactPhraseField) exactPhraseField = 'tags';
    } else {
      bonus += BONUS_WEIGHTS.phraseContent;
      if (!exactPhraseField) exactPhraseField = 'content';
    }
  }

  return { allMatched: true, bonus, exactPhraseField };
}

function buildHybridLikeFilter(tokens) {
  const baseFilter = buildSqlLikeFilter(tokens);
  if (!baseFilter.canPreFilter) return baseFilter;

  // Supplement CJK tokens (length >= 3) with CJK bigrams so unspaced multi-char
  // Chinese queries achieve full recall alongside exact substring LIKE.
  const extraBigrams = [];
  const seenTerms = new Set(tokens);
  for (const term of tokens) {
    if (term.length >= 3 && CJK_RANGE_RE.test(term)) {
      for (const bg of extractCjkBigrams(term, MAX_CJK_BIGRAMS)) {
        if (!seenTerms.has(bg)) {
          seenTerms.add(bg);
          extraBigrams.push(bg);
          if (extraBigrams.length >= MAX_CJK_BIGRAMS) break;
        }
      }
    }
    if (extraBigrams.length >= MAX_CJK_BIGRAMS) break;
  }

  if (extraBigrams.length === 0) return baseFilter;

  const extraFilter = buildSqlLikeFilter(extraBigrams);
  if (!extraFilter.canPreFilter) return baseFilter;

  return {
    canPreFilter: true,
    clause: `(${baseFilter.clause} OR ${extraFilter.clause})`,
    params: [...baseFilter.params, ...extraFilter.params],
  };
}

export function searchNotesHybrid(
  db,
  {
    rawQuery = '',
    baseWhereClauses = [],
    baseParams = [],
    explicitTag = null,
    sort = 'relevant',
    hydrateTagsFn = null,
  } = {}
) {
  const dsl = parseSearchDsl(rawQuery);
  const dslFilter = buildDslSqlFilter(dsl, { explicitTag });

  const where = [...(Array.isArray(baseWhereClauses) ? baseWhereClauses : []), ...dslFilter.whereClauses];
  const params = [...(Array.isArray(baseParams) ? baseParams : []), ...dslFilter.params];

  const orderBy =
    sort === 'popular' || sort === 'hot'
      ? 'n.like_count DESC, n.created_at DESC, n.id DESC'
      : 'n.created_at DESC, n.id DESC';

  const loadTags = (noteIds) => {
    if (typeof hydrateTagsFn === 'function') {
      return hydrateTagsFn(noteIds);
    }
    return loadTagsForNoteIdsDefault(db, noteIds);
  };

  const hasText = dsl.textQuery.length > 0;
  const hasPhrases = dsl.phrases.length > 0;

  // Case 1: DSL-only query with no free-text query (e.g. has:image from:@user since:2026-12-01 or "exact phrase")
  if (!hasText) {
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(`SELECT n.* FROM notes n${whereSql} ORDER BY ${orderBy}`)
      .all(...params);

    if (rows.length === 0) {
      return { rows: [], scored: [], total: 0, dsl, ftsHitCount: 0 };
    }

    if (!hasPhrases) {
      return { rows, scored: [], total: rows.length, dsl, ftsHitCount: 0 };
    }

    // Quoted phrase(s) only: verify phrases in JS and rank Title > Tags > Content + BM25 if sort === 'relevant'.
    const ftsScores = sort === 'relevant' ? queryFts5Candidates(db, '', dsl.phrases) : new Map();
    const tagsLookup = loadTags(rows.map((r) => r.id));
    const codeTokens = extractRawCodeSymbolTokens('', dsl.phrases);

    const matchedCandidates = [];
    for (const row of rows) {
      const tags = readTagsFromHydrated(tagsLookup, row.id);
      const note = { ...row, tags };
      const origTitle = toSafeString(note.title).normalize('NFC');
      const normTitle = origTitle.toLowerCase();
      const titlePhraseText = normalizeWhitespace(normTitle);
      const origContent = toSafeString(note.content).normalize('NFC');
      const normContent = origContent.toLowerCase();
      const contentPhraseText = normalizeWhitespace(normContent);
      const origTags = extractNoteTags(note);
      const normTags = origTags.map((t) => t.toLowerCase());

      const phraseEval = evaluateRequiredPhrases(
        titlePhraseText,
        normTitle,
        normTags,
        contentPhraseText,
        normContent,
        dsl.phrases
      );
      if (!phraseEval.allMatched) continue;

      const codeSymbolBoost = computeCodeSymbolBoost(
        origTitle,
        normTitle,
        origTags,
        normTags,
        origContent,
        normContent,
        codeTokens
      );
      matchedCandidates.push({
        note,
        rawBm25: ftsScores.get(note.id) || 0,
        phraseBonus: phraseEval.bonus,
        exactPhraseField: phraseEval.exactPhraseField,
        codeSymbolBoost,
      });
    }

    if (sort !== 'relevant') {
      const filteredRows = matchedCandidates.map((c) => c.note);
      return {
        rows: filteredRows,
        scored: [],
        total: filteredRows.length,
        dsl,
        ftsHitCount: ftsScores.size,
      };
    }

    let maxBm25 = 0;
    for (const c of matchedCandidates) {
      if (c.rawBm25 > maxBm25) maxBm25 = c.rawBm25;
    }

    const scored = matchedCandidates.map((c) => {
      const bm25Boost = maxBm25 > 0 && c.rawBm25 > 0 ? (c.rawBm25 / maxBm25) * BM25_BOOST_SCALE : 0;
      const score = roundScore(c.phraseBonus + bm25Boost + c.codeSymbolBoost);
      return {
        note: c.note,
        score,
        bm25Score: c.rawBm25,
        codeSymbolBoost: c.codeSymbolBoost,
        phraseBonus: c.phraseBonus,
        cjkBigramScore: 0,
        matched: true,
        matchedTerms: dsl.phrases.length,
        totalTerms: dsl.phrases.length,
        coverage: 1,
        exactPhraseField: c.exactPhraseField,
        fieldsMatched: c.exactPhraseField ? [c.exactPhraseField] : [],
      };
    });

    scored.sort(compareScoredEntries);
    return {
      rows: scored.map((entry) => entry.note),
      scored,
      total: scored.length,
      dsl,
      ftsHitCount: ftsScores.size,
    };
  }

  // Case 2: Non-empty free-text query (with optional DSL filters & quoted phrases)
  const parsedText = parseQuery(dsl.textQuery);
  const ftsScores = queryFts5Candidates(db, dsl.textQuery, dsl.phrases);
  const ftsIds = Array.from(ftsScores.keys());
  const hybridLike = buildHybridLikeFilter(parsedText.tokens);

  if (hybridLike.canPreFilter) {
    if (ftsIds.length > 0) {
      const placeholders = ftsIds.map(() => '?').join(', ');
      where.push(`(n.id IN (${placeholders}) OR ${hybridLike.clause})`);
      params.push(...ftsIds, ...hybridLike.params);
    } else {
      where.push(hybridLike.clause);
      params.push(...hybridLike.params);
    }
  }

  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT n.* FROM notes n${whereSql} ORDER BY ${orderBy}`)
    .all(...params);

  if (rows.length === 0) {
    return { rows: [], scored: [], total: 0, dsl, ftsHitCount: ftsScores.size };
  }

  const tagsLookup = loadTags(rows.map((r) => r.id));
  const codeTokens = extractRawCodeSymbolTokens(dsl.textQuery, dsl.phrases);
  const cjkTokensWithBigrams = parsedText.tokens
    .filter((t) => t.length >= 3 && CJK_RANGE_RE.test(t))
    .map((term) => ({ term, bigrams: extractCjkBigrams(term, MAX_CJK_BIGRAMS) }))
    .filter((entry) => entry.bigrams.length > 0);

  const preliminary = [];
  for (const row of rows) {
    const tags = readTagsFromHydrated(tagsLookup, row.id);
    const note = { ...row, tags };

    const origTitle = toSafeString(note.title).normalize('NFC');
    const normTitle = origTitle.toLowerCase();
    const titlePhraseText = normalizeWhitespace(normTitle);
    const origContent = toSafeString(note.content).normalize('NFC');
    const normContent = origContent.toLowerCase();
    const contentPhraseText = normalizeWhitespace(normContent);
    const origTags = extractNoteTags(note);
    const normTags = origTags.map((t) => t.toLowerCase());

    const phraseEval = evaluateRequiredPhrases(
      titlePhraseText,
      normTitle,
      normTags,
      contentPhraseText,
      normContent,
      dsl.phrases
    );
    if (!phraseEval.allMatched) continue;

    const baseResult = scoreNote(note, parsedText);
    const cjkBigramScore = computeCjkBigramScore(
      normTitle,
      normTags,
      normContent,
      cjkTokensWithBigrams
    );

    if (!baseResult.matched && cjkBigramScore <= 0) {
      continue;
    }

    const codeSymbolBoost = computeCodeSymbolBoost(
      origTitle,
      normTitle,
      origTags,
      normTags,
      origContent,
      normContent,
      codeTokens
    );

    preliminary.push({
      note,
      baseResult,
      rawBm25: ftsScores.get(note.id) || 0,
      codeSymbolBoost,
      phraseBonus: phraseEval.bonus,
      exactPhraseField: baseResult.exactPhraseField || phraseEval.exactPhraseField,
      cjkBigramScore,
    });
  }

  if (sort !== 'relevant') {
    const filteredRows = preliminary.map((entry) => entry.note);
    return {
      rows: filteredRows,
      scored: [],
      total: filteredRows.length,
      dsl,
      ftsHitCount: ftsScores.size,
    };
  }

  let maxBm25 = 0;
  for (const item of preliminary) {
    if (item.rawBm25 > maxBm25) maxBm25 = item.rawBm25;
  }

  const scored = preliminary.map((item) => {
    const bm25Boost =
      maxBm25 > 0 && item.rawBm25 > 0 ? (item.rawBm25 / maxBm25) * BM25_BOOST_SCALE : 0;
    const totalScore = roundScore(
      item.baseResult.score +
        bm25Boost +
        item.codeSymbolBoost +
        item.phraseBonus +
        item.cjkBigramScore
    );
    return {
      note: item.note,
      score: totalScore,
      bm25Score: item.rawBm25,
      codeSymbolBoost: item.codeSymbolBoost,
      phraseBonus: item.phraseBonus,
      cjkBigramScore: item.cjkBigramScore,
      matched: true,
      matchedTerms: item.baseResult.matchedTerms,
      totalTerms: item.baseResult.totalTerms,
      coverage: item.baseResult.coverage,
      exactPhraseField: item.exactPhraseField,
      fieldsMatched: item.baseResult.fieldsMatched,
    };
  });

  scored.sort(compareScoredEntries);
  return {
    rows: scored.map((entry) => entry.note),
    scored,
    total: scored.length,
    dsl,
    ftsHitCount: ftsScores.size,
  };
}
