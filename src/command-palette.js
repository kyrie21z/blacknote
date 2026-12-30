// Shared pure command palette helpers for browser and Node tests.
// Zero Node-only imports.

export const COMMAND_MRU_STORAGE_KEY = 'blacknote_command_mru';
export const COMMAND_MRU_MAX_ITEMS = 8;

const WORD_BOUNDARY_RE = /[\s\-_/@#:.·(（\[【,，;；]/;

export function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isImeComposingEvent(event) {
  return Boolean(
    event && (event.isComposing === true || event.keyCode === 229 || event.which === 229)
  );
}

export function isCommandPaletteShortcut(event) {
  if (!event || isImeComposingEvent(event)) return false;
  if (!(event.ctrlKey || event.metaKey)) return false;
  if (event.altKey || event.shiftKey) return false;
  return String(event.key || '').toLowerCase() === 'k';
}

export function moveActiveIndex(currentIndex, delta, count, { loop = true } = {}) {
  const total = Number.isFinite(count) ? Math.floor(count) : 0;
  if (total <= 0) return -1;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  const current = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : -1;

  if (step === 0) {
    if (current < 0) return 0;
    if (current >= total) return total - 1;
    return current;
  }

  if (current < 0 || current >= total) {
    return step > 0 ? 0 : total - 1;
  }

  const next = current + step;
  if (loop) {
    return ((next % total) + total) % total;
  }
  if (next < 0) return 0;
  if (next >= total) return total - 1;
  return next;
}

function mergeRanges(ranges, maxLen) {
  if (!Array.isArray(ranges) || ranges.length === 0 || maxLen <= 0) return [];
  const valid = [];
  for (const pair of ranges) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const start = Math.max(0, Math.min(maxLen, Math.trunc(pair[0])));
    const end = Math.max(0, Math.min(maxLen, Math.trunc(pair[1])));
    if (end > start) valid.push([start, end]);
  }
  if (valid.length === 0) return [];
  valid.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const merged = [valid[0]];
  for (let i = 1; i < valid.length; i += 1) {
    const cur = valid[i];
    const last = merged[merged.length - 1];
    if (cur[0] <= last[1]) {
      if (cur[1] > last[1]) last[1] = cur[1];
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

function toLowerIndexedChars(str) {
  const out = [];
  let offset = 0;
  for (const ch of str) {
    const end = offset + ch.length;
    out.push({ ch: ch.toLowerCase(), raw: ch, start: offset, end });
    offset = end;
  }
  return out;
}

function isWordBoundaryBefore(text, index) {
  if (index <= 0) return true;
  return WORD_BOUNDARY_RE.test(text.charAt(index - 1));
}

function matchSubsequence(normQueryChars, textChars, rawText) {
  if (normQueryChars.length === 0) return null;
  const ranges = [];
  let qIdx = 0;
  let lastMatchPos = -1;
  let consecutiveCount = 0;
  let boundaryHits = 0;
  let firstMatchPos = -1;
  let totalGap = 0;

  for (let tIdx = 0; tIdx < textChars.length && qIdx < normQueryChars.length; tIdx += 1) {
    if (textChars[tIdx].ch === normQueryChars[qIdx]) {
      if (firstMatchPos === -1) firstMatchPos = tIdx;
      if (lastMatchPos !== -1) {
        if (tIdx === lastMatchPos + 1) {
          consecutiveCount += 1;
        } else {
          totalGap += tIdx - lastMatchPos - 1;
        }
      }
      if (isWordBoundaryBefore(rawText, textChars[tIdx].start)) {
        boundaryHits += 1;
      }
      ranges.push([textChars[tIdx].start, textChars[tIdx].end]);
      lastMatchPos = tIdx;
      qIdx += 1;
    }
  }

  if (qIdx < normQueryChars.length) return null;

  const densityBonus = Math.round((normQueryChars.length / Math.max(1, textChars.length)) * 60);
  const consecutiveBonus = Math.min(120, consecutiveCount * 24);
  const boundaryBonus = Math.min(60, boundaryHits * 20);
  const startBonus = Math.max(0, 30 - Math.min(firstMatchPos, 30));
  const gapPenalty = Math.min(90, totalGap * 6);
  const score = Math.max(100, Math.min(390, 140 + densityBonus + consecutiveBonus + boundaryBonus + startBonus - gapPenalty));

  return {
    score,
    ranges: mergeRanges(ranges, rawText.length),
  };
}

export function fuzzyMatchText(query, text) {
  const rawQuery = String(query == null ? '' : query).trim();
  const rawText = String(text == null ? '' : text);

  if (!rawQuery) {
    return { matched: true, score: 0, ranges: [] };
  }
  if (!rawText) {
    return { matched: false, score: -1, ranges: [] };
  }

  const normQuery = rawQuery.toLowerCase();
  const normText = rawText.toLowerCase();

  // Exact match
  if (normText === normQuery) {
    return {
      matched: true,
      score: 1000,
      ranges: [[0, rawText.length]],
    };
  }
  if (normText.trim() === normQuery) {
    const idx = normText.indexOf(normQuery);
    return {
      matched: true,
      score: 980,
      ranges: idx >= 0 ? [[idx, idx + normQuery.length]] : [[0, rawText.length]],
    };
  }

  // Prefix match
  if (normText.startsWith(normQuery)) {
    const ratioBonus = Math.round((normQuery.length / normText.length) * 100);
    return {
      matched: true,
      score: 800 + Math.min(120, ratioBonus),
      ranges: [[0, normQuery.length]],
    };
  }

  // Contiguous substring match (word-boundary bonus)
  const subIdx = normText.indexOf(normQuery);
  if (subIdx >= 0) {
    const boundaryBonus = isWordBoundaryBefore(rawText, subIdx) ? 80 : 0;
    const positionBonus = Math.max(0, 40 - Math.min(subIdx, 40));
    const ratioBonus = Math.round((normQuery.length / normText.length) * 50);
    return {
      matched: true,
      score: 600 + boundaryBonus + positionBonus + ratioBonus,
      ranges: [[subIdx, subIdx + normQuery.length]],
    };
  }

  const textChars = toLowerIndexedChars(rawText);

  // Multi-word tokens match (all tokens must match)
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const tokenRanges = [];
    let allMatched = true;
    let tokenScoreAcc = 0;

    for (const token of tokens) {
      const idx = normText.indexOf(token);
      if (idx >= 0) {
        const boundaryBonus = isWordBoundaryBefore(rawText, idx) ? 30 : 0;
        tokenRanges.push([idx, idx + token.length]);
        tokenScoreAcc += 40 + boundaryBonus;
      } else {
        const tokenChars = Array.from(token);
        const sub = matchSubsequence(tokenChars, textChars, rawText);
        if (!sub) {
          allMatched = false;
          break;
        }
        tokenRanges.push(...sub.ranges);
        tokenScoreAcc += 15;
      }
    }

    if (allMatched) {
      const avgBonus = Math.round(tokenScoreAcc / tokens.length);
      return {
        matched: true,
        score: Math.min(590, 420 + avgBonus),
        ranges: mergeRanges(tokenRanges, rawText.length),
      };
    }
  }

  // Ordered character subsequence fuzzy match (ignore spaces in query)
  const compactQueryChars = Array.from(normQuery.replace(/\s+/g, ''));
  const sub = matchSubsequence(compactQueryChars, textChars, rawText);
  if (sub) {
    return {
      matched: true,
      score: sub.score,
      ranges: sub.ranges,
    };
  }

  return { matched: false, score: -1, ranges: [] };
}

export function buildHighlightHtml(text, ranges, escFn = escapeHtml) {
  const str = String(text == null ? '' : text);
  const safeEsc = typeof escFn === 'function' ? escFn : escapeHtml;
  const merged = mergeRanges(ranges, str.length);
  if (merged.length === 0) return safeEsc(str);

  let html = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) {
      html += safeEsc(str.slice(cursor, start));
    }
    html += `<mark class="cmd-match">${safeEsc(str.slice(start, end))}</mark>`;
    cursor = end;
  }
  if (cursor < str.length) {
    html += safeEsc(str.slice(cursor));
  }
  return html;
}

function normalizeMruIds(rawIds) {
  if (!Array.isArray(rawIds)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of rawIds) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function isQuickActionItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.isQuickAction === true) return true;
  if (item.category === 'action' || item.type === 'action') return true;
  if (item.group === '快捷操作') return true;
  if (typeof item.id === 'string' && item.id.startsWith('action:')) return true;
  return false;
}

function matchKeywords(query, keywords) {
  if (!keywords) return { matched: false, score: -1, ranges: [] };
  if (Array.isArray(keywords)) {
    let best = { matched: false, score: -1, ranges: [] };
    for (const kw of keywords) {
      if (kw == null) continue;
      const res = fuzzyMatchText(query, String(kw));
      if (res.matched && res.score > best.score) best = res;
    }
    return best;
  }
  return fuzzyMatchText(query, String(keywords));
}

export function rankCommandItems(items, query, mruIds = []) {
  const list = Array.isArray(items) ? items.filter((it) => it && typeof it === 'object') : [];
  const normalizedMru = normalizeMruIds(mruIds);
  const mruIndexMap = new Map();
  normalizedMru.forEach((id, idx) => mruIndexMap.set(id, idx));

  const rawQuery = String(query == null ? '' : query).trim();

  if (!rawQuery) {
    const byId = new Map();
    for (const item of list) {
      const id = item.id != null ? String(item.id) : '';
      if (id && !byId.has(id)) byId.set(id, item);
    }

    const usedIds = new Set();
    const out = [];

    // 1. MRU items first in MRU order
    for (const id of normalizedMru) {
      const item = byId.get(id);
      if (!item) continue;
      usedIds.add(id);
      out.push({
        item,
        score: 0,
        titleRanges: [],
        subtitleRanges: [],
        isMru: true,
      });
    }

    // 2. Remaining quick actions
    const remainingOthers = [];
    for (const item of list) {
      const id = item.id != null ? String(item.id) : '';
      if (id && usedIds.has(id)) continue;
      const entry = {
        item,
        score: 0,
        titleRanges: [],
        subtitleRanges: [],
        isMru: false,
      };
      if (isQuickActionItem(item)) {
        out.push(entry);
      } else {
        remainingOthers.push(entry);
      }
    }

    // 3. Remaining items preserving deterministic order
    for (const entry of remainingOthers) {
      out.push(entry);
    }
    return out;
  }

  const ranked = [];
  for (let idx = 0; idx < list.length; idx += 1) {
    const item = list[idx];
    const title = item.title != null ? String(item.title) : '';
    const subtitle = item.subtitle != null ? String(item.subtitle) : '';
    const group = item.group != null ? String(item.group) : '';
    const keywords = item.keywords;

    const titleMatch = fuzzyMatchText(rawQuery, title);
    const subtitleMatch = fuzzyMatchText(rawQuery, subtitle);
    const keywordMatch = matchKeywords(rawQuery, keywords);
    const groupMatch = fuzzyMatchText(rawQuery, group);

    if (!titleMatch.matched && !subtitleMatch.matched && !keywordMatch.matched && !groupMatch.matched) {
      continue;
    }

    // Weight hierarchy: title > subtitle / keywords > group + slight MRU tie-breaker
    const titleScore = titleMatch.matched ? titleMatch.score * 3 : 0;
    const secondaryScore = Math.max(
      subtitleMatch.matched ? Math.round(subtitleMatch.score * 1.2) : 0,
      keywordMatch.matched ? Math.round(keywordMatch.score * 1.2) : 0
    );
    const secondaryBonus = (subtitleMatch.matched && keywordMatch.matched) ? 40 : 0;
    const groupScore = groupMatch.matched ? Math.round(groupMatch.score * 0.5) : 0;

    const id = item.id != null ? String(item.id) : '';
    const mruIdx = mruIndexMap.has(id) ? mruIndexMap.get(id) : -1;
    const isMru = mruIdx >= 0;
    const mruBoost = isMru ? Math.max(1, 20 - mruIdx) : 0;

    const score = titleScore + secondaryScore + secondaryBonus + groupScore + mruBoost;
    ranked.push({
      item,
      score,
      titleRanges: titleMatch.matched ? titleMatch.ranges : [],
      subtitleRanges: subtitleMatch.matched ? subtitleMatch.ranges : [],
      isMru,
      _idx: idx,
    });
  }

  ranked.sort((a, b) => (b.score - a.score) || (a._idx - b._idx));
  return ranked.map(({ _idx, ...rest }) => rest);
}

export function readCommandMru(storage, maxItems = COMMAND_MRU_MAX_ITEMS) {
  const limit = Number.isFinite(maxItems) ? Math.max(0, Math.trunc(maxItems)) : COMMAND_MRU_MAX_ITEMS;
  if (!storage || typeof storage.getItem !== 'function' || limit === 0) return [];
  try {
    const raw = storage.getItem(COMMAND_MRU_STORAGE_KEY);
    if (!raw || typeof raw !== 'string') return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeMruIds(parsed).slice(0, limit);
  } catch (_) {
    return [];
  }
}

export function recordCommandMru(id, storage, maxItems = COMMAND_MRU_MAX_ITEMS) {
  const limit = Number.isFinite(maxItems) ? Math.max(0, Math.trunc(maxItems)) : COMMAND_MRU_MAX_ITEMS;
  const trimmedId = typeof id === 'string' ? id.trim() : '';
  const current = readCommandMru(storage, limit);
  if (!trimmedId || limit === 0) return current;
  const next = [trimmedId, ...current.filter((item) => item !== trimmedId)].slice(0, limit);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(COMMAND_MRU_STORAGE_KEY, JSON.stringify(next));
    } catch (_) {
      // Storage quota/privacy errors must never break command execution.
    }
  }
  return next;
}

export function clearCommandMru(storage) {
  if (!storage) return;
  try {
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(COMMAND_MRU_STORAGE_KEY);
    } else if (typeof storage.setItem === 'function') {
      storage.setItem(COMMAND_MRU_STORAGE_KEY, '[]');
    }
  } catch (_) {
    // Ignore storage errors safely.
  }
}
