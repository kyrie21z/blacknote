const MS_PER_HOUR = 3_600_000;
const SQL_CHUNK_SIZE = 500;
const SQLITE_UTC_DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;
const NUMERIC_STRING_RE = /^-?\d+(\.\d+)?$/;

export const RECOMMEND_DEFAULTS = Object.freeze({
  halfLifeHours: 72,
  engagementWeights: Object.freeze({
    likes: 1.0,
    comments: 2.2,
    bookmarks: 2.8,
    quotes: 3.2,
    backlinks: 1.6,
  }),
  interactionWeights: Object.freeze({
    bookmark: 3.0,
    comment: 2.5,
    like: 1.5,
  }),
  interactionHistoryLimit: 60,
  followAuthorBoost: 1.45,
  tagAffinityWeight: 1.35,
  noveltyBonus: 0.2,
  coldStartMomentumWeight: 0.35,
  coldStartTagRichnessStep: 0.08,
  coldStartTagRichnessMaxSteps: 3,
  mmrAuthorRepeatPenalty: 0.45,
  mmrConsecutivePenalty: 1.35,
  mmrTopWindow: 10,
  mmrMaxPerAuthorInTopWindow: 2,
  mmrTagRepeatPenalty: 0.42,
  mmrRecentTagWindow: 3,
  tagReasonThreshold: 0.25,
  hotFreshnessThreshold: 0.45,
  hotEngagementThreshold: 2.2,
  discussionThreshold: 3,
});

function nonNegativeFinite(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function escapeLike(str) {
  if (str == null) return '';
  return String(str).replace(/[\\%_]/g, '\\$&');
}

function cleanDisplayTag(tag) {
  if (typeof tag !== 'string') return '';
  return tag.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim();
}

function normalizeTag(tag) {
  return cleanDisplayTag(tag).normalize('NFC').toLowerCase();
}

function parseTimestampMs(value) {
  if (value == null) return NaN;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : NaN;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    if (NUMERIC_STRING_RE.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isFinite(num) ? num : NaN;
    }
    const isoCandidate = SQLITE_UTC_DATETIME_RE.test(trimmed)
      ? `${trimmed.replace(' ', 'T')}Z`
      : trimmed;
    const parsed = Date.parse(isoCandidate);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function resolveNowMs(now) {
  const parsed = parseTimestampMs(now);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function resolvePositiveUserId(userId) {
  if (userId == null || userId === '') return null;
  const num = Number(userId);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function tableExists(db, tableName) {
  try {
    const row = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName);
    return Boolean(row);
  } catch {
    return false;
  }
}

function columnExists(db, tableName, columnName) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return rows.some((col) => col.name === columnName);
  } catch {
    return false;
  }
}

export function computeTimeDecay(
  createdAt,
  nowMs = Date.now(),
  halfLifeHours = RECOMMEND_DEFAULTS.halfLifeHours
) {
  const createdMs = parseTimestampMs(createdAt);
  if (!Number.isFinite(createdMs)) {
    return 0;
  }
  const safeNowMs = resolveNowMs(nowMs);
  const safeHalfLife =
    Number.isFinite(Number(halfLifeHours)) && Number(halfLifeHours) > 0
      ? Number(halfLifeHours)
      : RECOMMEND_DEFAULTS.halfLifeHours;
  const ageMs = Math.max(0, safeNowMs - createdMs);
  const ageHours = ageMs / MS_PER_HOUR;
  return Math.pow(0.5, ageHours / safeHalfLife);
}

export function computeEngagementScore(metrics = {}) {
  const source = metrics && typeof metrics === 'object' ? metrics : {};
  const likes = nonNegativeFinite(source.likeCount ?? source.like_count);
  const comments = nonNegativeFinite(source.commentCount ?? source.comment_count);
  const bookmarks = nonNegativeFinite(source.bookmarkCount ?? source.bookmark_count);
  const quotes = nonNegativeFinite(source.quoteCount ?? source.quote_count);
  const backlinks = nonNegativeFinite(source.backlinkCount ?? source.backlink_count);
  const w = RECOMMEND_DEFAULTS.engagementWeights;

  const weighted =
    likes * w.likes +
    comments * w.comments +
    bookmarks * w.bookmarks +
    quotes * w.quotes +
    backlinks * w.backlinks;

  return Math.log1p(weighted);
}

export function buildUserInterestProfile(db, userId) {
  const emptyProfile = {
    userId: null,
    hasHistory: false,
    followedAuthorIds: new Set(),
    tagAffinity: new Map(),
    interactedNoteIds: new Set(),
  };

  const resolvedUserId = resolvePositiveUserId(userId);
  if (!db || resolvedUserId === null) {
    return emptyProfile;
  }

  const limit = RECOMMEND_DEFAULTS.interactionHistoryLimit;
  const weights = RECOMMEND_DEFAULTS.interactionWeights;
  const followedAuthorIds = new Set();
  const interactedNoteIds = new Set();
  const noteWeightById = new Map();

  const addNoteWeight = (noteId, weight) => {
    if (noteId == null) return;
    interactedNoteIds.add(noteId);
    noteWeightById.set(noteId, (noteWeightById.get(noteId) || 0) + weight);
  };

  for (const row of db
    .prepare('SELECT following_id FROM follows WHERE follower_id = ?')
    .all(resolvedUserId)) {
    if (row.following_id != null) {
      followedAuthorIds.add(row.following_id);
    }
  }

  for (const row of db
    .prepare(
      `SELECT note_id
       FROM note_likes
       WHERE actor_key = 'user:' || ?
       ORDER BY created_at DESC, note_id DESC
       LIMIT ?`
    )
    .all(String(resolvedUserId), limit)) {
    addNoteWeight(row.note_id, weights.like);
  }

  for (const row of db
    .prepare(
      `SELECT note_id, MAX(created_at) AS last_at
       FROM note_bookmarks
       WHERE user_id = ?
       GROUP BY note_id
       ORDER BY last_at DESC, note_id DESC
       LIMIT ?`
    )
    .all(resolvedUserId, limit)) {
    addNoteWeight(row.note_id, weights.bookmark);
  }

  for (const row of db
    .prepare(
      `SELECT note_id, MAX(created_at) AS last_at
       FROM comments
       WHERE author_id = ?
       GROUP BY note_id
       ORDER BY last_at DESC, note_id DESC
       LIMIT ?`
    )
    .all(resolvedUserId, limit)) {
    addNoteWeight(row.note_id, weights.comment);
  }

  const tagAffinity = new Map();
  if (interactedNoteIds.size > 0) {
    const interactedIds = [...interactedNoteIds];
    const rawTagScores = new Map();

    for (let i = 0; i < interactedIds.length; i += SQL_CHUNK_SIZE) {
      const chunk = interactedIds.slice(i, i + SQL_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      const tagRows = db
        .prepare(
          `SELECT note_id, tag, tag_norm
           FROM note_tags
           WHERE note_id IN (${placeholders})`
        )
        .all(...chunk);

      for (const row of tagRows) {
        const key = normalizeTag(row.tag_norm || row.tag);
        if (!key) continue;
        const noteWeight = noteWeightById.get(row.note_id) || 0;
        if (noteWeight <= 0) continue;
        rawTagScores.set(key, (rawTagScores.get(key) || 0) + noteWeight);
      }
    }

    let maxTagScore = 0;
    for (const value of rawTagScores.values()) {
      if (value > maxTagScore) maxTagScore = value;
    }

    if (maxTagScore > 0) {
      for (const [tagNorm, value] of rawTagScores.entries()) {
        tagAffinity.set(tagNorm, Math.min(1, Math.max(0, value / maxTagScore)));
      }
    }
  }

  const hasHistory = followedAuthorIds.size > 0 || tagAffinity.size > 0;
  return {
    userId: resolvedUserId,
    hasHistory,
    followedAuthorIds,
    tagAffinity,
    interactedNoteIds,
  };
}

export function scoreCandidateNote(candidate, userProfile = null, nowMs = Date.now()) {
  const item = candidate && typeof candidate === 'object' ? candidate : {};
  const id = item.id ?? null;
  const authorId = item.authorId ?? item.author_id ?? null;
  const createdAt = item.createdAt ?? item.created_at;
  const commentCount = nonNegativeFinite(item.commentCount ?? item.comment_count);
  const quoteCount = nonNegativeFinite(item.quoteCount ?? item.quote_count);

  const rawTags = Array.isArray(item.tags) ? item.tags : [];
  const cleanedTags = [];
  const seenNormTags = new Set();
  for (const rawTag of rawTags) {
    const display = cleanDisplayTag(rawTag);
    const norm = display.normalize('NFC').toLowerCase();
    if (!display || !norm || seenNormTags.has(norm)) continue;
    seenNormTags.add(norm);
    cleanedTags.push({ display, norm });
  }

  const freshness = computeTimeDecay(createdAt, nowMs);
  const engagement = computeEngagementScore(item);
  const baseScore = (0.45 + 0.55 * freshness) * (1.0 + engagement);

  const hasHistory = Boolean(userProfile && userProfile.hasHistory);
  let isFollowed = false;
  let bestTagAffinity = 0;
  let matchedTag = null;
  let score = baseScore;

  if (hasHistory) {
    if (
      authorId != null &&
      userProfile.followedAuthorIds instanceof Set &&
      userProfile.followedAuthorIds.has(authorId)
    ) {
      isFollowed = true;
    }

    if (userProfile.tagAffinity instanceof Map && userProfile.tagAffinity.size > 0) {
      for (const { display, norm } of cleanedTags) {
        const rawVal =
          userProfile.tagAffinity.get(norm) ?? userProfile.tagAffinity.get(display);
        const affinity = nonNegativeFinite(rawVal);
        if (affinity > bestTagAffinity) {
          bestTagAffinity = Math.min(1, affinity);
          matchedTag = display;
        }
      }
    }

    const followBoost = isFollowed ? RECOMMEND_DEFAULTS.followAuthorBoost : 0;
    const tagBoost = bestTagAffinity * RECOMMEND_DEFAULTS.tagAffinityWeight;
    const isInteracted =
      id != null &&
      userProfile.interactedNoteIds instanceof Set &&
      userProfile.interactedNoteIds.has(id);
    const noveltyBonus = isInteracted
      ? 0
      : RECOMMEND_DEFAULTS.noveltyBonus * (0.5 + 0.5 * freshness);

    score = baseScore + followBoost + tagBoost + noveltyBonus;
  } else {
    const coldStartMomentum =
      RECOMMEND_DEFAULTS.coldStartMomentumWeight * freshness * engagement;
    const extraTags = Math.max(0, cleanedTags.length - 1);
    const tagRichnessBonus =
      Math.min(extraTags, RECOMMEND_DEFAULTS.coldStartTagRichnessMaxSteps) *
      RECOMMEND_DEFAULTS.coldStartTagRichnessStep;
    score = baseScore + coldStartMomentum + tagRichnessBonus;
  }

  let recommendReason = '精选推荐';
  if (isFollowed) {
    recommendReason = '关注作者';
  } else if (matchedTag && bestTagAffinity >= RECOMMEND_DEFAULTS.tagReasonThreshold) {
    recommendReason = `标签匹配 · #${matchedTag}`;
  } else if (
    freshness >= RECOMMEND_DEFAULTS.hotFreshnessThreshold &&
    engagement >= RECOMMEND_DEFAULTS.hotEngagementThreshold
  ) {
    recommendReason = '近期热门';
  } else if (commentCount + quoteCount >= RECOMMEND_DEFAULTS.discussionThreshold) {
    recommendReason = '社区热议';
  }

  const primaryTag = matchedTag || (cleanedTags.length > 0 ? cleanedTags[0].display : null);

  return {
    score,
    freshness,
    engagement,
    recommendReason,
    primaryTag,
  };
}

function compareMmrChoice(a, b) {
  if (a.adjustedScore !== b.adjustedScore) {
    return b.adjustedScore - a.adjustedScore;
  }
  if (a.createdAtMs !== b.createdAtMs) {
    return b.createdAtMs - a.createdAtMs;
  }
  if (a.idNum !== b.idNum) {
    return b.idNum - a.idNum;
  }
  if (a.idStr !== b.idStr) {
    return a.idStr < b.idStr ? 1 : -1;
  }
  return a.originalIndex - b.originalIndex;
}

export function diversifyWithMmr(scoredCandidates, options = {}) {
  if (!Array.isArray(scoredCandidates) || scoredCandidates.length === 0) {
    return [];
  }

  const topWindow =
    options.topWindow ?? options.mmrTopWindow ?? RECOMMEND_DEFAULTS.mmrTopWindow;
  const maxPerAuthorInTopWindow =
    options.maxPerAuthorInTopWindow ??
    options.mmrMaxPerAuthorInTopWindow ??
    RECOMMEND_DEFAULTS.mmrMaxPerAuthorInTopWindow;
  const authorRepeatPenalty =
    options.authorRepeatPenalty ??
    options.mmrAuthorRepeatPenalty ??
    RECOMMEND_DEFAULTS.mmrAuthorRepeatPenalty;
  const consecutivePenalty =
    options.consecutivePenalty ??
    options.mmrConsecutivePenalty ??
    RECOMMEND_DEFAULTS.mmrConsecutivePenalty;
  const tagRepeatPenalty =
    options.tagRepeatPenalty ??
    options.mmrTagRepeatPenalty ??
    RECOMMEND_DEFAULTS.mmrTagRepeatPenalty;
  const recentTagWindow =
    options.recentTagWindow ?? RECOMMEND_DEFAULTS.mmrRecentTagWindow;
  const coldStart = Boolean(options.coldStart);

  let minScore = Infinity;
  let maxScore = -Infinity;

  const pool = scoredCandidates.map((entry, originalIndex) => {
    const note = entry.note ?? entry;
    const rawScore = Number(entry.score);
    const score = Number.isFinite(rawScore) ? rawScore : 0;
    if (score < minScore) minScore = score;
    if (score > maxScore) maxScore = score;

    const authorId = entry.authorId ?? note?.authorId ?? note?.author_id ?? null;
    const createdAtRaw = entry.createdAt ?? note?.createdAt ?? note?.created_at;
    const parsedCreatedAt = parseTimestampMs(createdAtRaw);
    const createdAtMs = Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : 0;

    const rawId = entry.id ?? note?.id;
    const idNum = Number.isFinite(Number(rawId)) ? Number(rawId) : 0;
    const idStr = rawId == null ? '' : String(rawId);

    const rawPrimaryTag =
      entry.primaryTag ??
      (Array.isArray(note?.tags) && note.tags.length > 0 ? note.tags[0] : null);
    const primaryTagNorm = normalizeTag(rawPrimaryTag);

    return {
      note,
      score,
      recommendReason: entry.recommendReason || '精选推荐',
      authorId,
      createdAtMs,
      idNum,
      idStr,
      primaryTagNorm,
      originalIndex,
      adjustedScore: score,
    };
  });

  const scoreScale = Math.max(1, maxScore - minScore);
  const remaining = pool.slice();
  const selected = [];
  const authorCountInTopWindow = new Map();
  const recentTags = [];
  let lastAuthorId = null;

  for (let slot = 0; slot < pool.length; slot += 1) {
    const inTopWindow = slot < topWindow;
    let bestPos = 0;
    let bestItem = null;

    for (let i = 0; i < remaining.length; i += 1) {
      const candidate = remaining[i];
      let penalty = 0;

      if (
        consecutivePenalty > 0 &&
        lastAuthorId !== null &&
        candidate.authorId !== null &&
        candidate.authorId === lastAuthorId
      ) {
        penalty += consecutivePenalty * scoreScale;
      }

      if (inTopWindow && candidate.authorId !== null) {
        const countInWindow = authorCountInTopWindow.get(candidate.authorId) || 0;
        if (countInWindow >= maxPerAuthorInTopWindow) {
          const overflow = countInWindow - maxPerAuthorInTopWindow + 1;
          penalty +=
            overflow * (scoreScale + authorRepeatPenalty * 2) +
            countInWindow * authorRepeatPenalty;
        } else if (countInWindow > 0 && authorRepeatPenalty > 0) {
          penalty += countInWindow * authorRepeatPenalty;
        }
      }

      if (coldStart && tagRepeatPenalty > 0 && candidate.primaryTagNorm) {
        let tagHits = 0;
        for (let t = 0; t < recentTags.length; t += 1) {
          if (recentTags[t] === candidate.primaryTagNorm) {
            tagHits += 1;
          }
        }
        if (tagHits > 0) {
          penalty += tagHits * tagRepeatPenalty;
        }
      }

      candidate.adjustedScore = candidate.score - penalty;

      if (bestItem === null || compareMmrChoice(candidate, bestItem) < 0) {
        bestItem = candidate;
        bestPos = i;
      }
    }

    const lastIdx = remaining.length - 1;
    if (bestPos !== lastIdx) {
      remaining[bestPos] = remaining[lastIdx];
    }
    remaining.pop();

    selected.push({
      note: bestItem.note,
      score: bestItem.score,
      recommendReason: bestItem.recommendReason,
    });

    lastAuthorId = bestItem.authorId;
    if (inTopWindow && bestItem.authorId !== null) {
      authorCountInTopWindow.set(
        bestItem.authorId,
        (authorCountInTopWindow.get(bestItem.authorId) || 0) + 1
      );
    }

    if (recentTagWindow > 0) {
      recentTags.push(bestItem.primaryTagNorm || null);
      if (recentTags.length > recentTagWindow) {
        recentTags.shift();
      }
    }
  }

  return selected;
}

function queryCandidateRows(db, options) {
  const { userId = null, tag = null, q = null, feed = 'discover', whereSql = '', whereParams = [] } =
    options;

  const trimmedWhereSql = typeof whereSql === 'string' ? whereSql.trim() : '';
  if (trimmedWhereSql) {
    const clause = /^where\b/i.test(trimmedWhereSql)
      ? ` ${trimmedWhereSql}`
      : ` WHERE ${trimmedWhereSql}`;
    const params = Array.isArray(whereParams) ? whereParams : [];
    return db
      .prepare(`SELECT n.* FROM notes n${clause} ORDER BY n.created_at DESC, n.id DESC`)
      .all(...params);
  }

  const where = [];
  const params = [];
  const normalizedFeed = String(feed || 'discover').trim().toLowerCase();

  if (normalizedFeed === 'following') {
    const resolvedUserId = resolvePositiveUserId(userId);
    if (resolvedUserId === null) {
      return [];
    }
    where.push(
      'EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = n.author_id) AND n.author_id != ?'
    );
    params.push(resolvedUserId, resolvedUserId);
  }

  const cleanedTag = typeof tag === 'string' ? normalizeTag(tag) : '';
  if (cleanedTag) {
    where.push('EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_norm = ?)');
    params.push(cleanedTag);
  }

  const cleanedQ = typeof q === 'string' ? q.trim() : '';
  if (cleanedQ) {
    const needle = `%${escapeLike(cleanedQ.toLowerCase())}%`;
    where.push(
      `(LOWER(n.title) LIKE ? ESCAPE '\\' OR LOWER(n.content) LIKE ? ESCAPE '\\' OR
        EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND LOWER(nt.tag) LIKE ? ESCAPE '\\'))`
    );
    params.push(needle, needle, needle);
  }

  const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(`SELECT n.* FROM notes n${clause} ORDER BY n.created_at DESC, n.id DESC`)
    .all(...params);
}

function enrichCandidateSignals(db, rows) {
  const noteIds = [...new Set(rows.map((row) => row.id).filter((id) => id != null))];
  const tagsByNote = new Map();
  const commentCountsByNote = new Map();
  const bookmarkCountsByNote = new Map();
  const quoteCountsByNote = new Map();
  const backlinkCountsByNote = new Map();

  if (!db || noteIds.length === 0) {
    return {
      tagsByNote,
      commentCountsByNote,
      bookmarkCountsByNote,
      quoteCountsByNote,
      backlinkCountsByNote,
      hasQuoteColumn: false,
      hasNoteLinksTable: false,
    };
  }

  let hasQuoteColumn = columnExists(db, 'notes', 'quote_of_note_id');
  let hasNoteLinksTable =
    tableExists(db, 'note_links') && columnExists(db, 'note_links', 'target_note_id');

  for (let i = 0; i < noteIds.length; i += SQL_CHUNK_SIZE) {
    const chunk = noteIds.slice(i, i + SQL_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');

    for (const row of db
      .prepare(
        `SELECT note_id, tag
         FROM note_tags
         WHERE note_id IN (${placeholders})
         ORDER BY note_id ASC, position ASC`
      )
      .all(...chunk)) {
      if (!tagsByNote.has(row.note_id)) {
        tagsByNote.set(row.note_id, []);
      }
      tagsByNote.get(row.note_id).push(row.tag);
    }

    for (const row of db
      .prepare(
        `SELECT note_id, COUNT(*) AS count
         FROM comments
         WHERE note_id IN (${placeholders})
         GROUP BY note_id`
      )
      .all(...chunk)) {
      commentCountsByNote.set(row.note_id, row.count);
    }

    for (const row of db
      .prepare(
        `SELECT note_id, COUNT(DISTINCT user_id) AS count
         FROM note_bookmarks
         WHERE note_id IN (${placeholders})
         GROUP BY note_id`
      )
      .all(...chunk)) {
      bookmarkCountsByNote.set(row.note_id, row.count);
    }

    if (hasQuoteColumn) {
      try {
        for (const row of db
          .prepare(
            `SELECT quote_of_note_id AS note_id, COUNT(*) AS count
             FROM notes
             WHERE quote_of_note_id IN (${placeholders})
             GROUP BY quote_of_note_id`
          )
          .all(...chunk)) {
          quoteCountsByNote.set(row.note_id, row.count);
        }
      } catch {
        hasQuoteColumn = false;
      }
    }

    if (hasNoteLinksTable) {
      try {
        for (const row of db
          .prepare(
            `SELECT target_note_id AS note_id, COUNT(*) AS count
             FROM note_links
             WHERE target_note_id IN (${placeholders})
             GROUP BY target_note_id`
          )
          .all(...chunk)) {
          backlinkCountsByNote.set(row.note_id, row.count);
        }
      } catch {
        hasNoteLinksTable = false;
      }
    }
  }

  return {
    tagsByNote,
    commentCountsByNote,
    bookmarkCountsByNote,
    quoteCountsByNote,
    backlinkCountsByNote,
    hasQuoteColumn,
    hasNoteLinksTable,
  };
}

export function rankForYouNotes(db, options = {}) {
  const {
    userId = null,
    limit = 20,
    offset = 0,
    now = Date.now(),
    candidateRows = null,
    userProfile: providedProfile = null,
  } = options;

  const rawRows = Array.isArray(candidateRows)
    ? candidateRows
    : db
      ? queryCandidateRows(db, options)
      : [];

  if (rawRows.length === 0) {
    return {
      total: 0,
      items: [],
      rows: [],
      reasonByNoteId: new Map(),
    };
  }

  const nowMs = resolveNowMs(now);
  const userProfile =
    providedProfile && typeof providedProfile === 'object'
      ? providedProfile
      : buildUserInterestProfile(db, userId);

  const signals = enrichCandidateSignals(db, rawRows);

  const scoredCandidates = rawRows.map((row) => {
    const id = row.id;
    const tags = signals.tagsByNote.has(id)
      ? signals.tagsByNote.get(id)
      : Array.isArray(row.tags)
        ? row.tags
        : [];
    const candidate = {
      id,
      authorId: row.authorId ?? row.author_id,
      authorUsername: row.authorUsername ?? row.author_username,
      createdAt: row.createdAt ?? row.created_at,
      likeCount: nonNegativeFinite(row.likeCount ?? row.like_count),
      commentCount: db
        ? signals.commentCountsByNote.get(id) || 0
        : nonNegativeFinite(row.commentCount ?? row.comment_count),
      bookmarkCount: db
        ? signals.bookmarkCountsByNote.get(id) || 0
        : nonNegativeFinite(row.bookmarkCount ?? row.bookmark_count),
      quoteCount: signals.hasQuoteColumn
        ? signals.quoteCountsByNote.get(id) || 0
        : nonNegativeFinite(row.quoteCount ?? row.quote_count),
      backlinkCount: signals.hasNoteLinksTable
        ? signals.backlinkCountsByNote.get(id) || 0
        : nonNegativeFinite(row.backlinkCount ?? row.backlink_count),
      tags,
    };

    const scored = scoreCandidateNote(candidate, userProfile, nowMs);
    return {
      note: row,
      score: scored.score,
      recommendReason: scored.recommendReason,
      primaryTag: scored.primaryTag,
    };
  });

  const diversified = diversifyWithMmr(scoredCandidates, {
    ...options,
    coldStart: !userProfile.hasHistory,
  });

  const safeOffset =
    Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0;
  const safeLimit =
    Number.isFinite(Number(limit)) && Number(limit) >= 0 ? Math.floor(Number(limit)) : 20;

  const total = diversified.length;
  const items = diversified.slice(safeOffset, safeOffset + safeLimit);
  const rows = items.map((item) => item.note);
  const reasonByNoteId = new Map();
  for (const item of items) {
    if (item.note && item.note.id != null) {
      reasonByNoteId.set(item.note.id, item.recommendReason);
    }
  }

  return {
    total,
    items,
    rows,
    reasonByNoteId,
  };
}
