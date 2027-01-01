import { runInTransaction } from './db.js';

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 4;
export const POLL_ALLOWED_DAYS = [1, 3, 7, 30];
export const POLL_MAX_QUESTION_LENGTH = 140;
export const POLL_MAX_OPTION_LENGTH = 60;
export const CN_MAX_BODY_LENGTH = 500;
export const CN_MAX_RESPONSE_LENGTH = 500;
export const CN_MAX_URL_LENGTH = 400;
export const BRIDGING_DEFAULTS = Object.freeze({
  minHelpfulVotes: 2,
  minNetHelpful: 2,
  minBridgingScore: 0.5,
});

const BATCH_CHUNK_SIZE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const communityNotesColumnsCache = new WeakMap();

function parsePositiveInt(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
}

function normalizeNowIso(nowIso) {
  if (typeof nowIso === 'string' && nowIso.trim()) {
    const ms = Date.parse(nowIso.trim());
    if (Number.isFinite(ms)) {
      return nowIso.trim();
    }
  }
  return new Date().toISOString();
}

function normalizeNowMs(nowMs) {
  if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
    return nowMs;
  }
  if (typeof nowMs === 'string' && nowMs.trim()) {
    const parsed = Date.parse(nowMs.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return Date.now();
}

function parseValidIsoDate(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !ISO_DATE_RE.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function chunkArray(items, chunkSize = BATCH_CHUNK_SIZE) {
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

function makePlaceholders(count) {
  return Array.from({ length: count }, () => '?').join(', ');
}

function uniquePositiveInts(values) {
  const seen = new Set();
  const result = [];
  for (const raw of values || []) {
    const id = parsePositiveInt(raw);
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function isSqliteUniqueError(err) {
  if (!err) return false;
  const code = Number(err.errcode);
  if (code === 2067 || code === 1555) {
    return true;
  }
  const msg = String(err.message || '');
  return /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(msg);
}

function getCommunityNotesColumns(db) {
  let cached = communityNotesColumnsCache.get(db);
  if (cached) return cached;
  const rows = db.prepare('PRAGMA table_info(community_notes)').all();
  cached = new Set(rows.map((col) => col.name));
  communityNotesColumnsCache.set(db, cached);
  return cached;
}

function getFollowSet(followSetsByUserId, userId) {
  if (!followSetsByUserId) return new Set();
  let raw;
  if (followSetsByUserId instanceof Map) {
    raw = followSetsByUserId.get(userId);
    if (raw === undefined && typeof userId === 'number') {
      raw = followSetsByUserId.get(String(userId));
    } else if (raw === undefined && typeof userId === 'string') {
      const asNum = Number(userId);
      if (Number.isFinite(asNum)) {
        raw = followSetsByUserId.get(asNum);
      }
    }
  } else if (typeof followSetsByUserId === 'object') {
    raw = followSetsByUserId[userId] ?? followSetsByUserId[String(userId)];
  }
  if (!raw) return new Set();
  return raw instanceof Set ? raw : new Set(raw);
}

function fetchFollowSetsByUserIds(db, userIds) {
  const cleanIds = uniquePositiveInts(userIds);
  const followSets = new Map();
  for (const id of cleanIds) {
    followSets.set(id, new Set());
  }
  if (cleanIds.length === 0) {
    return followSets;
  }
  for (const chunk of chunkArray(cleanIds)) {
    const rows = db.prepare(`
      SELECT follower_id, following_id
      FROM follows
      WHERE follower_id IN (${makePlaceholders(chunk.length)})
    `).all(...chunk);
    for (const row of rows) {
      const followerId = Number(row.follower_id);
      const followingId = Number(row.following_id);
      let set = followSets.get(followerId);
      if (!set) {
        set = new Set();
        followSets.set(followerId, set);
      }
      set.add(followingId);
    }
  }
  return followSets;
}

// ============================================================================
// Interactive Tech Polls
// ============================================================================

export function validatePollInput(rawPoll, fallbackQuestion = '技术投票') {
  if (rawPoll === undefined || rawPoll === null) {
    return { ok: true, poll: null };
  }
  if (typeof rawPoll !== 'object' || Array.isArray(rawPoll)) {
    return {
      ok: false,
      error: '投票参数格式无效',
      fieldErrors: { poll: '投票参数格式无效' },
    };
  }

  const fieldErrors = {};

  // Validate question
  const cleanFallback = typeof fallbackQuestion === 'string' && fallbackQuestion.trim()
    ? fallbackQuestion.trim().slice(0, POLL_MAX_QUESTION_LENGTH)
    : '技术投票';
  let question = cleanFallback;

  if (rawPoll.question !== undefined && rawPoll.question !== null) {
    if (typeof rawPoll.question !== 'string') {
      fieldErrors.question = '投票问题必须为文本';
    } else {
      const trimmedQuestion = rawPoll.question.trim();
      if (trimmedQuestion.length > POLL_MAX_QUESTION_LENGTH) {
        fieldErrors.question = `投票问题最多 ${POLL_MAX_QUESTION_LENGTH} 个字符`;
      } else if (trimmedQuestion.length > 0) {
        question = trimmedQuestion;
      }
    }
  }

  // Validate options
  const cleanOptions = [];
  if (!Array.isArray(rawPoll.options)) {
    fieldErrors.options = `投票选项需为 ${POLL_MIN_OPTIONS}-${POLL_MAX_OPTIONS} 个非空字符串`;
  } else {
    const seenLower = new Set();
    let optionError = null;

    for (const item of rawPoll.options) {
      if (typeof item !== 'string') {
        optionError = '投票选项必须为非空文本';
        break;
      }
      const trimmed = item.trim();
      if (!trimmed) {
        optionError = '投票选项不能为空';
        break;
      }
      if (trimmed.length > POLL_MAX_OPTION_LENGTH) {
        optionError = `每个投票选项最多 ${POLL_MAX_OPTION_LENGTH} 个字符`;
        break;
      }
      const key = trimmed.toLowerCase();
      if (seenLower.has(key)) {
        optionError = '投票选项不能重复';
        break;
      }
      seenLower.add(key);
      cleanOptions.push(trimmed);
    }

    if (optionError) {
      fieldErrors.options = optionError;
    } else if (cleanOptions.length < POLL_MIN_OPTIONS) {
      fieldErrors.options = `投票至少需要 ${POLL_MIN_OPTIONS} 个选项`;
    } else if (cleanOptions.length > POLL_MAX_OPTIONS) {
      fieldErrors.options = `投票最多支持 ${POLL_MAX_OPTIONS} 个选项`;
    }
  }

  // Validate durationDays & optional expiresAt
  let durationDays = 7;
  if (
    rawPoll.durationDays !== undefined
    && rawPoll.durationDays !== null
    && rawPoll.durationDays !== ''
  ) {
    let parsedDays = null;
    if (typeof rawPoll.durationDays === 'number' && Number.isInteger(rawPoll.durationDays)) {
      parsedDays = rawPoll.durationDays;
    } else if (typeof rawPoll.durationDays === 'string' && /^\d+$/.test(rawPoll.durationDays.trim())) {
      parsedDays = Number(rawPoll.durationDays.trim());
    }
    if (parsedDays === null || !POLL_ALLOWED_DAYS.includes(parsedDays)) {
      fieldErrors.durationDays = `投票有效期仅支持 ${POLL_ALLOWED_DAYS.join('、')} 天`;
    } else {
      durationDays = parsedDays;
    }
  }

  const errorKeys = Object.keys(fieldErrors);
  if (errorKeys.length > 0) {
    return {
      ok: false,
      error: fieldErrors[errorKeys[0]],
      fieldErrors,
    };
  }

  const explicitExpiresAt = parseValidIsoDate(rawPoll.expiresAt);
  const expiresAt = explicitExpiresAt || new Date(Date.now() + durationDays * DAY_MS).toISOString();

  return {
    ok: true,
    poll: {
      question,
      options: cleanOptions,
      durationDays,
      expiresAt,
    },
  };
}

export function createPollForNote(db, noteId, pollInput, nowIso = new Date().toISOString()) {
  if (!pollInput) return null;
  const cleanNoteId = parsePositiveInt(noteId);
  if (!cleanNoteId) {
    throw new Error('Invalid noteId for createPollForNote');
  }

  const createdAt = normalizeNowIso(nowIso);
  const createdMs = Date.parse(createdAt);
  const durationDays = Number.isInteger(pollInput.durationDays) && POLL_ALLOWED_DAYS.includes(pollInput.durationDays)
    ? pollInput.durationDays
    : 7;
  const explicitExpiresAt = parseValidIsoDate(pollInput.expiresAt);
  const expiresAt = explicitExpiresAt || new Date(createdMs + durationDays * DAY_MS).toISOString();
  const question = typeof pollInput.question === 'string' && pollInput.question.trim()
    ? pollInput.question.trim().slice(0, POLL_MAX_QUESTION_LENGTH)
    : '技术投票';

  const insertPollResult = db.prepare(`
    INSERT INTO note_polls (note_id, question, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(cleanNoteId, question, expiresAt, createdAt);

  const pollId = Number(insertPollResult.lastInsertRowid);
  const insertOptionStmt = db.prepare(`
    INSERT INTO note_poll_options (poll_id, position, label)
    VALUES (?, ?, ?)
  `);

  const options = Array.isArray(pollInput.options) ? pollInput.options : [];
  for (let i = 0; i < options.length; i += 1) {
    insertOptionStmt.run(pollId, i, String(options[i]).trim());
  }

  return pollId;
}

export function hydratePollsByNoteIds(db, noteIds, viewerUserId = null, nowMs = Date.now()) {
  const result = new Map();
  const cleanNoteIds = uniquePositiveInts(noteIds);
  if (cleanNoteIds.length === 0) {
    return result;
  }

  const effectiveNowMs = normalizeNowMs(nowMs);
  const viewerId = parsePositiveInt(viewerUserId);

  const pollRows = [];
  for (const chunk of chunkArray(cleanNoteIds)) {
    const rows = db.prepare(`
      SELECT id, note_id, question, expires_at, created_at
      FROM note_polls
      WHERE note_id IN (${makePlaceholders(chunk.length)})
    `).all(...chunk);
    for (const row of rows) {
      pollRows.push(row);
    }
  }

  if (pollRows.length === 0) {
    return result;
  }

  const pollIds = pollRows.map((row) => Number(row.id));
  const optionsByPollId = new Map();
  const voteCountsByKey = new Map();
  const viewerVoteByPollId = new Map();

  for (const chunk of chunkArray(pollIds)) {
    const placeholders = makePlaceholders(chunk.length);

    const optRows = db.prepare(`
      SELECT id, poll_id, position, label
      FROM note_poll_options
      WHERE poll_id IN (${placeholders})
      ORDER BY position ASC, id ASC
    `).all(...chunk);
    for (const opt of optRows) {
      const pollId = Number(opt.poll_id);
      let list = optionsByPollId.get(pollId);
      if (!list) {
        list = [];
        optionsByPollId.set(pollId, list);
      }
      list.push(opt);
    }

    const countRows = db.prepare(`
      SELECT poll_id, option_id, COUNT(*) AS vote_count
      FROM note_poll_votes
      WHERE poll_id IN (${placeholders})
      GROUP BY poll_id, option_id
    `).all(...chunk);
    for (const row of countRows) {
      const key = `${Number(row.poll_id)}:${Number(row.option_id)}`;
      voteCountsByKey.set(key, Number(row.vote_count));
    }

    if (viewerId) {
      const viewerRows = db.prepare(`
        SELECT poll_id, option_id
        FROM note_poll_votes
        WHERE poll_id IN (${placeholders}) AND user_id = ?
      `).all(...chunk, viewerId);
      for (const row of viewerRows) {
        viewerVoteByPollId.set(Number(row.poll_id), Number(row.option_id));
      }
    }
  }

  for (const pollRow of pollRows) {
    const pollId = Number(pollRow.id);
    const noteId = Number(pollRow.note_id);
    const rawOptions = optionsByPollId.get(pollId) || [];

    let totalVotes = 0;
    const optionVotes = rawOptions.map((opt) => {
      const votes = voteCountsByKey.get(`${pollId}:${Number(opt.id)}`) || 0;
      totalVotes += votes;
      return votes;
    });

    const userVotedOptionId = viewerVoteByPollId.get(pollId) ?? null;
    const expiresMs = Date.parse(pollRow.expires_at);
    const isExpired = Number.isFinite(expiresMs) ? effectiveNowMs >= expiresMs : false;

    const options = rawOptions.map((opt, idx) => {
      const votes = optionVotes[idx];
      const percentage = totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0;
      return {
        id: Number(opt.id),
        position: Number(opt.position),
        label: opt.label,
        votes,
        percentage,
      };
    });

    result.set(noteId, {
      id: pollId,
      noteId,
      question: pollRow.question,
      expiresAt: pollRow.expires_at,
      createdAt: pollRow.created_at,
      isExpired,
      totalVotes,
      hasVoted: Boolean(userVotedOptionId),
      userVotedOptionId,
      options,
    });
  }

  return result;
}

export function voteOnNotePoll(
  db,
  { noteId, optionId, userId, nowIso = new Date().toISOString() } = {},
) {
  const cleanNoteId = parsePositiveInt(noteId);
  const cleanOptionId = parsePositiveInt(optionId);
  const cleanUserId = parsePositiveInt(userId);

  if (!cleanUserId) {
    return { ok: false, status: 401, error: '请先登录后再投票' };
  }
  if (!cleanNoteId) {
    return { ok: false, status: 404, error: '该笔记未附带投票' };
  }

  const normalizedNowIso = normalizeNowIso(nowIso);
  const nowMs = Date.parse(normalizedNowIso);

  return runInTransaction(db, () => {
    const poll = db.prepare(`
      SELECT id, note_id, question, expires_at, created_at
      FROM note_polls
      WHERE note_id = ?
    `).get(cleanNoteId);

    if (!poll) {
      return { ok: false, status: 404, error: '该笔记未附带投票' };
    }

    if (nowMs >= Date.parse(poll.expires_at)) {
      return { ok: false, status: 409, error: '该投票已截止，无法继续投票' };
    }

    const pollId = Number(poll.id);
    if (!cleanOptionId) {
      return { ok: false, status: 400, error: '无效的投票选项' };
    }

    const option = db.prepare(`
      SELECT id
      FROM note_poll_options
      WHERE id = ? AND poll_id = ?
    `).get(cleanOptionId, pollId);

    if (!option) {
      return { ok: false, status: 400, error: '无效的投票选项' };
    }

    const existingVote = db.prepare(`
      SELECT option_id
      FROM note_poll_votes
      WHERE poll_id = ? AND user_id = ?
    `).get(pollId, cleanUserId);

    if (existingVote) {
      return { ok: false, status: 409, error: '你已参与过该投票，不可重复投票' };
    }

    try {
      db.prepare(`
        INSERT INTO note_poll_votes (poll_id, option_id, user_id, created_at)
        VALUES (?, ?, ?, ?)
      `).run(pollId, cleanOptionId, cleanUserId, normalizedNowIso);
    } catch (err) {
      if (isSqliteUniqueError(err)) {
        return { ok: false, status: 409, error: '你已参与过该投票，不可重复投票' };
      }
      throw err;
    }

    const hydratedPoll = hydratePollsByNoteIds(db, [cleanNoteId], cleanUserId, nowMs).get(cleanNoteId);
    return { ok: true, poll: hydratedPoll };
  });
}

// ============================================================================
// Community Notes & Pure Deterministic Bridging Consensus
// ============================================================================

export function validateSafeHttpUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null) {
    return { ok: true, url: null };
  }
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: '参考来源必须为有效的 http/https 链接' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, url: null };
  }
  if (trimmed.length > CN_MAX_URL_LENGTH) {
    return { ok: false, error: `参考来源链接最多 ${CN_MAX_URL_LENGTH} 个字符` };
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, error: '参考来源必须为有效的 http/https 链接' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '参考来源必须为有效的 http/https 链接' };
  }

  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return { ok: false, error: '参考来源必须为有效的 http/https 链接' };
  }

  return { ok: true, url: trimmed };
}

export function validateCommunityNoteInput({ body, sourceUrl } = {}) {
  const fieldErrors = {};

  let cleanBody = '';
  if (typeof body !== 'string') {
    fieldErrors.body = '勘误附注内容不能为空';
  } else {
    cleanBody = body.replace(/\r\n/g, '\n').trim();
    if (!cleanBody) {
      fieldErrors.body = '勘误附注内容不能为空';
    } else if (cleanBody.length > CN_MAX_BODY_LENGTH) {
      fieldErrors.body = `勘误附注内容最多 ${CN_MAX_BODY_LENGTH} 个字符`;
    }
  }

  const urlCheck = validateSafeHttpUrl(sourceUrl);
  if (!urlCheck.ok) {
    fieldErrors.sourceUrl = urlCheck.error;
  }

  const errorKeys = Object.keys(fieldErrors);
  if (errorKeys.length > 0) {
    return {
      ok: false,
      error: fieldErrors[errorKeys[0]],
      fieldErrors,
    };
  }

  return {
    ok: true,
    body: cleanBody,
    sourceUrl: urlCheck.url,
  };
}

export function computeJaccardDissimilarity(setA, setB) {
  const a = setA instanceof Set ? setA : new Set(setA || []);
  const b = setB instanceof Set ? setB : new Set(setB || []);

  if (a.size === 0 && b.size === 0) {
    return 0;
  }

  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const item of smaller) {
    if (larger.has(item)) {
      intersection += 1;
    }
  }

  const union = a.size + b.size - intersection;
  if (union === 0) {
    return 0;
  }
  return 1 - intersection / union;
}

export function computeBridgingConsensus(
  helpfulVoterIds,
  notHelpfulVoterIds,
  followSetsByUserId,
  thresholds = BRIDGING_DEFAULTS,
) {
  const helpfulIds = [...new Set(helpfulVoterIds || [])];
  const notHelpfulIds = [...new Set(notHelpfulVoterIds || [])];

  const helpfulCount = helpfulIds.length;
  const notHelpfulCount = notHelpfulIds.length;
  const netHelpful = helpfulCount - notHelpfulCount;

  let avgDissimilarity = 0;
  if (helpfulCount >= 2) {
    const sets = helpfulIds.map((uid) => getFollowSet(followSetsByUserId, uid));
    let totalDissimilarity = 0;
    let pairCount = 0;
    for (let i = 0; i < sets.length; i += 1) {
      for (let j = i + 1; j < sets.length; j += 1) {
        totalDissimilarity += computeJaccardDissimilarity(sets[i], sets[j]);
        pairCount += 1;
      }
    }
    avgDissimilarity = pairCount > 0 ? totalDissimilarity / pairCount : 0;
  }

  const bridgingScore = Number(avgDissimilarity.toFixed(4));
  const minHelpfulVotes = thresholds?.minHelpfulVotes ?? BRIDGING_DEFAULTS.minHelpfulVotes;
  const minNetHelpful = thresholds?.minNetHelpful ?? BRIDGING_DEFAULTS.minNetHelpful;
  const minBridgingScore = thresholds?.minBridgingScore ?? BRIDGING_DEFAULTS.minBridgingScore;

  const published = helpfulCount >= minHelpfulVotes
    && netHelpful >= minNetHelpful
    && bridgingScore >= minBridgingScore;

  return {
    helpfulCount,
    notHelpfulCount,
    netHelpful,
    bridgingScore,
    status: published ? 'published' : 'needs_more_ratings',
  };
}

export function recomputeCommunityNoteStatus(db, communityNoteId, thresholds = BRIDGING_DEFAULTS) {
  const cleanCnId = parsePositiveInt(communityNoteId);
  if (!cleanCnId) {
    throw new Error('Invalid communityNoteId for recomputeCommunityNoteStatus');
  }

  const voteRows = db.prepare(`
    SELECT user_id, helpful
    FROM community_note_votes
    WHERE community_note_id = ?
  `).all(cleanCnId);

  const helpfulVoterIds = [];
  const notHelpfulVoterIds = [];
  for (const row of voteRows) {
    const uid = Number(row.user_id);
    if (Number(row.helpful) === 1) {
      helpfulVoterIds.push(uid);
    } else {
      notHelpfulVoterIds.push(uid);
    }
  }

  const followSetsByUserId = fetchFollowSetsByUserIds(db, helpfulVoterIds);
  const consensus = computeBridgingConsensus(
    helpfulVoterIds,
    notHelpfulVoterIds,
    followSetsByUserId,
    thresholds,
  );

  db.prepare(`
    UPDATE community_notes
    SET status = ?
    WHERE id = ?
  `).run(consensus.status, cleanCnId);

  return {
    status: consensus.status,
    helpfulCount: consensus.helpfulCount,
    notHelpfulCount: consensus.notHelpfulCount,
    netHelpful: consensus.netHelpful,
    bridgingScore: consensus.bridgingScore,
  };
}

function hydrateCommunityNoteRows(db, rows, parentAuthorIdByNoteId, viewerId) {
  if (rows.length === 0) {
    return [];
  }

  const cnIds = rows.map((row) => Number(row.id));
  const votesByCnId = new Map();
  const allHelpfulVoterIds = [];

  for (const chunk of chunkArray(cnIds)) {
    const voteRows = db.prepare(`
      SELECT community_note_id, user_id, helpful
      FROM community_note_votes
      WHERE community_note_id IN (${makePlaceholders(chunk.length)})
    `).all(...chunk);

    for (const v of voteRows) {
      const cnId = Number(v.community_note_id);
      const uid = Number(v.user_id);
      const isHelpful = Number(v.helpful) === 1;
      let bucket = votesByCnId.get(cnId);
      if (!bucket) {
        bucket = { helpfulIds: [], notHelpfulIds: [], viewerVote: null };
        votesByCnId.set(cnId, bucket);
      }
      if (isHelpful) {
        bucket.helpfulIds.push(uid);
        allHelpfulVoterIds.push(uid);
      } else {
        bucket.notHelpfulIds.push(uid);
      }
      if (viewerId && uid === viewerId) {
        bucket.viewerVote = isHelpful ? 'helpful' : 'not_helpful';
      }
    }
  }

  const followSetsByUserId = fetchFollowSetsByUserIds(db, allHelpfulVoterIds);

  return rows.map((row) => {
    const id = Number(row.id);
    const noteId = Number(row.note_id);
    const authorId = Number(row.author_id);
    const bucket = votesByCnId.get(id) || {
      helpfulIds: [],
      notHelpfulIds: [],
      viewerVote: null,
    };
    const consensus = computeBridgingConsensus(
      bucket.helpfulIds,
      bucket.notHelpfulIds,
      followSetsByUserId,
    );
    const parentAuthorId = parentAuthorIdByNoteId.get(noteId) ?? null;

    return {
      id,
      noteId,
      authorId,
      authorUsername: row.author_username || '',
      body: row.body,
      sourceUrl: row.source_url ?? null,
      status: row.status,
      authorResponse: row.author_response ?? null,
      createdAt: row.created_at,
      helpfulCount: consensus.helpfulCount,
      notHelpfulCount: consensus.notHelpfulCount,
      bridgingScore: consensus.bridgingScore,
      viewerVote: viewerId ? bucket.viewerVote : null,
      canRespond: Boolean(viewerId && parentAuthorId && viewerId === parentAuthorId),
      canDelete: Boolean(viewerId && viewerId === authorId),
    };
  });
}

function loadFormattedCommunityNoteById(db, communityNoteId, viewerUserId = null) {
  const row = db.prepare(`
    SELECT
      cn.id,
      cn.note_id,
      cn.author_id,
      cn.body,
      cn.source_url,
      cn.status,
      cn.author_response,
      cn.created_at,
      u.username AS author_username,
      n.author_id AS parent_author_id
    FROM community_notes cn
    LEFT JOIN users u ON u.id = cn.author_id
    LEFT JOIN notes n ON n.id = cn.note_id
    WHERE cn.id = ?
  `).get(communityNoteId);

  if (!row) return null;

  const viewerId = parsePositiveInt(viewerUserId);
  const parentAuthorIdByNoteId = new Map();
  if (row.parent_author_id !== undefined && row.parent_author_id !== null) {
    parentAuthorIdByNoteId.set(Number(row.note_id), Number(row.parent_author_id));
  }
  return hydrateCommunityNoteRows(db, [row], parentAuthorIdByNoteId, viewerId)[0];
}

export function createCommunityNote(
  db,
  { noteId, authorId, body, sourceUrl = null, nowIso = new Date().toISOString() } = {},
) {
  const cleanAuthorId = parsePositiveInt(authorId);
  if (!cleanAuthorId) {
    return { ok: false, status: 401, error: '请先登录后再提交社区勘误附注' };
  }

  const cleanNoteId = parsePositiveInt(noteId);
  if (!cleanNoteId) {
    return { ok: false, status: 404, error: '笔记不存在' };
  }

  const parentNote = db.prepare('SELECT id, author_id FROM notes WHERE id = ?').get(cleanNoteId);
  if (!parentNote) {
    return { ok: false, status: 404, error: '笔记不存在' };
  }

  const validation = validateCommunityNoteInput({ body, sourceUrl });
  if (!validation.ok) {
    return {
      ok: false,
      status: 400,
      error: validation.error,
      fieldErrors: validation.fieldErrors,
    };
  }

  const createdAt = normalizeNowIso(nowIso);
  const columns = getCommunityNotesColumns(db);
  const insertCols = ['note_id', 'author_id', 'body', 'source_url', 'status', 'created_at'];
  const insertVals = [
    cleanNoteId,
    cleanAuthorId,
    validation.body,
    validation.sourceUrl,
    'needs_more_ratings',
    createdAt,
  ];

  if (columns.has('author_username')) {
    const authorRow = db.prepare('SELECT username FROM users WHERE id = ?').get(cleanAuthorId);
    insertCols.push('author_username');
    insertVals.push(authorRow?.username || '');
  }
  if (columns.has('updated_at')) {
    insertCols.push('updated_at');
    insertVals.push(createdAt);
  }

  const insertResult = db.prepare(`
    INSERT INTO community_notes (${insertCols.join(', ')})
    VALUES (${makePlaceholders(insertCols.length)})
  `).run(...insertVals);

  const communityNoteId = Number(insertResult.lastInsertRowid);
  const formatted = loadFormattedCommunityNoteById(db, communityNoteId, cleanAuthorId);

  return { ok: true, communityNote: formatted };
}

export function voteCommunityNote(
  db,
  { communityNoteId, userId, helpful, nowIso = new Date().toISOString() } = {},
) {
  const cleanUserId = parsePositiveInt(userId);
  if (!cleanUserId) {
    return { ok: false, status: 401, error: '请先登录后再参与评分' };
  }

  const cleanCnId = parsePositiveInt(communityNoteId);
  if (!cleanCnId) {
    return { ok: false, status: 404, error: '社区勘误附注不存在' };
  }

  let helpfulInt = null;
  if (helpful === true || helpful === 1) {
    helpfulInt = 1;
  } else if (helpful === false || helpful === 0) {
    helpfulInt = 0;
  }

  const createdAt = normalizeNowIso(nowIso);

  return runInTransaction(db, () => {
    const existing = db.prepare('SELECT id, note_id FROM community_notes WHERE id = ?').get(cleanCnId);
    if (!existing) {
      return { ok: false, status: 404, error: '社区勘误附注不存在' };
    }

    if (helpfulInt === null) {
      return { ok: false, status: 400, error: '评分参数无效，必须为布尔值或 0/1' };
    }

    db.prepare(`
      INSERT INTO community_note_votes (community_note_id, user_id, helpful, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(community_note_id, user_id) DO UPDATE SET
        helpful = excluded.helpful,
        created_at = excluded.created_at
    `).run(cleanCnId, cleanUserId, helpfulInt, createdAt);

    recomputeCommunityNoteStatus(db, cleanCnId);

    const formatted = loadFormattedCommunityNoteById(db, cleanCnId, cleanUserId);
    return { ok: true, communityNote: formatted };
  });
}

export function respondToCommunityNote(db, { communityNoteId, userId, response } = {}) {
  const cleanUserId = parsePositiveInt(userId);
  if (!cleanUserId) {
    return { ok: false, status: 401, error: '请先登录后再提交作者回应' };
  }

  const cleanCnId = parsePositiveInt(communityNoteId);
  if (!cleanCnId) {
    return { ok: false, status: 404, error: '社区勘误附注不存在' };
  }

  const cn = db.prepare('SELECT id, note_id FROM community_notes WHERE id = ?').get(cleanCnId);
  if (!cn) {
    return { ok: false, status: 404, error: '社区勘误附注不存在' };
  }

  const parentNote = db.prepare('SELECT id, author_id FROM notes WHERE id = ?').get(Number(cn.note_id));
  if (!parentNote) {
    return { ok: false, status: 404, error: '原帖不存在' };
  }

  if (Number(parentNote.author_id) !== Number(cleanUserId)) {
    return { ok: false, status: 403, error: '仅原帖作者可提交公开作者回应' };
  }

  if (typeof response !== 'string') {
    return { ok: false, status: 400, error: '作者回应内容不能为空' };
  }
  const cleanResponse = response.replace(/\r\n/g, '\n').trim();
  if (!cleanResponse) {
    return { ok: false, status: 400, error: '作者回应内容不能为空' };
  }
  if (cleanResponse.length > CN_MAX_RESPONSE_LENGTH) {
    return { ok: false, status: 400, error: `作者回应内容最多 ${CN_MAX_RESPONSE_LENGTH} 个字符` };
  }

  db.prepare(`
    UPDATE community_notes
    SET author_response = ?
    WHERE id = ?
  `).run(cleanResponse, cleanCnId);

  const formatted = loadFormattedCommunityNoteById(db, cleanCnId, cleanUserId);
  return { ok: true, communityNote: formatted };
}

export function deleteCommunityNote(db, { communityNoteId, userId } = {}) {
  const cleanUserId = parsePositiveInt(userId);
  if (!cleanUserId) {
    return { ok: false, status: 401, error: '请先登录后再操作' };
  }

  const cleanCnId = parsePositiveInt(communityNoteId);
  if (!cleanCnId) {
    return { ok: false, status: 404, error: '社区勘误附注不存在' };
  }

  const cn = db.prepare('SELECT id, note_id, author_id FROM community_notes WHERE id = ?').get(cleanCnId);
  if (!cn) {
    return { ok: false, status: 404, error: '社区勘误附注不存在' };
  }

  if (Number(cn.author_id) !== Number(cleanUserId)) {
    return {
      ok: false,
      status: 403,
      error: '原帖作者无权删除或隐藏他人发起的社区勘误附注',
    };
  }

  runInTransaction(db, () => {
    db.prepare('DELETE FROM community_note_votes WHERE community_note_id = ?').run(cleanCnId);
    db.prepare('DELETE FROM community_notes WHERE id = ?').run(cleanCnId);
  });

  return {
    ok: true,
    id: Number(cn.id),
    noteId: Number(cn.note_id),
  };
}

export function hydrateCommunityNoteSummaryByNoteIds(db, noteIds) {
  const result = new Map();
  const cleanNoteIds = uniquePositiveInts(noteIds);
  if (cleanNoteIds.length === 0) {
    return result;
  }

  for (const id of cleanNoteIds) {
    result.set(id, { publishedCount: 0, topPublishedNote: null });
  }

  for (const chunk of chunkArray(cleanNoteIds)) {
    const rows = db.prepare(`
      SELECT
        cn.id,
        cn.note_id,
        cn.body,
        cn.source_url,
        cn.author_response,
        cn.created_at,
        u.username AS author_username
      FROM community_notes cn
      LEFT JOIN users u ON u.id = cn.author_id
      WHERE cn.note_id IN (${makePlaceholders(chunk.length)})
        AND cn.status = 'published'
      ORDER BY cn.created_at DESC, cn.id DESC
    `).all(...chunk);

    for (const row of rows) {
      const noteId = Number(row.note_id);
      const entry = result.get(noteId);
      if (!entry) continue;
      entry.publishedCount += 1;
      if (!entry.topPublishedNote) {
        entry.topPublishedNote = {
          id: Number(row.id),
          body: row.body,
          sourceUrl: row.source_url ?? null,
          authorUsername: row.author_username || '',
          authorResponse: row.author_response ?? null,
          createdAt: row.created_at,
        };
      }
    }
  }

  return result;
}

export function getCommunityNotesForDetail(db, noteId, viewerUserId = null) {
  const cleanNoteId = parsePositiveInt(noteId);
  if (!cleanNoteId) {
    return { notes: [], publishedCount: 0, pendingCount: 0 };
  }

  const viewerId = parsePositiveInt(viewerUserId);
  const parentNote = db.prepare('SELECT author_id FROM notes WHERE id = ?').get(cleanNoteId);
  const parentAuthorIdByNoteId = new Map();
  if (parentNote) {
    parentAuthorIdByNoteId.set(cleanNoteId, Number(parentNote.author_id));
  }

  const allRows = db.prepare(`
    SELECT
      cn.id,
      cn.note_id,
      cn.author_id,
      cn.body,
      cn.source_url,
      cn.status,
      cn.author_response,
      cn.created_at,
      u.username AS author_username
    FROM community_notes cn
    LEFT JOIN users u ON u.id = cn.author_id
    WHERE cn.note_id = ?
    ORDER BY
      CASE WHEN cn.status = 'published' THEN 0 ELSE 1 END ASC,
      cn.created_at DESC,
      cn.id DESC
  `).all(cleanNoteId);

  let publishedCount = 0;
  let pendingCount = 0;
  for (const row of allRows) {
    if (row.status === 'published') {
      publishedCount += 1;
    } else {
      pendingCount += 1;
    }
  }

  const visibleRows = viewerId
    ? allRows
    : allRows.filter((row) => row.status === 'published');

  const notes = hydrateCommunityNoteRows(db, visibleRows, parentAuthorIdByNoteId, viewerId);

  return {
    notes,
    publishedCount,
    pendingCount,
  };
}
