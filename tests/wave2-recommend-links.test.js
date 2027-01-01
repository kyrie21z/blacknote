import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { seedCommunityCatalog, seedIfEmpty } from '../src/seed.js';
import {
  RECOMMEND_DEFAULTS,
  computeTimeDecay,
  computeEngagementScore,
  buildUserInterestProfile,
  scoreCandidateNote,
  diversifyWithMmr,
} from '../src/recommend.js';
import {
  QUOTE_TOMBSTONE_TEXT,
  extractNoteRefs,
  resolveNoteRefs,
  syncNoteLinks,
  wouldCreateQuoteCycle,
  buildLocalLinkGraph,
  getNoteGraphContext,
} from '../src/links.js';
import { renderMarkdown, extractPlainSummary } from '../src/markdown.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function makeTempDir(prefix = 'bn-wave2-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestApp(t, options = {}) {
  const dir = makeTempDir('bn-wave2-app-');
  const dbPath = options.memory ? ':memory:' : path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  const app = createApp({ dbPath, uploadsDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function req(method, urlPath, { body, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${urlPath}`, init);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, body: json, text };
  }

  async function registerUser(username, password = 'password123') {
    const res = await req('POST', '/api/auth/register', { body: { username, password } });
    assert.equal(res.status, 201, `register ${username} failed: ${res.text}`);
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    assert.ok(cookieHeader.includes('bn_session='), 'expected session cookie');
    return {
      user: res.body.user,
      cookie: cookieHeader,
      headers: { Cookie: cookieHeader },
    };
  }

  return {
    app,
    db: app.db,
    dir,
    baseUrl,
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
    put: (p, body, opts = {}) => req('PUT', p, { ...opts, body }),
    del: (p, opts) => req('DELETE', p, opts),
    registerUser,
  };
}

// ============================================================================
// F18: Recommendation Engine Unit & Integration Tests
// ============================================================================

test('F18: computeTimeDecay is monotonic, exact at half-life multiples, and safe for future/invalid dates', () => {
  const nowMs = Date.parse('2026-06-01T12:00:00.000Z');
  const halfLife = RECOMMEND_DEFAULTS.halfLifeHours; // 72h
  const hourMs = 3600 * 1000;

  // Exact half-life points
  const atNow = computeTimeDecay(new Date(nowMs).toISOString(), nowMs, halfLife);
  const at1HL = computeTimeDecay(new Date(nowMs - halfLife * hourMs).toISOString(), nowMs, halfLife);
  const at2HL = computeTimeDecay(new Date(nowMs - 2 * halfLife * hourMs).toISOString(), nowMs, halfLife);
  const at3HL = computeTimeDecay(new Date(nowMs - 3 * halfLife * hourMs).toISOString(), nowMs, halfLife);

  assert.equal(atNow, 1);
  assert.ok(Math.abs(at1HL - 0.5) < 1e-12, `expected 0.5, got ${at1HL}`);
  assert.ok(Math.abs(at2HL - 0.25) < 1e-12, `expected 0.25, got ${at2HL}`);
  assert.ok(Math.abs(at3HL - 0.125) < 1e-12, `expected 0.125, got ${at3HL}`);

  // Monotonic decay across increasing ages
  const agesHours = [0, 1, 6, 24, 72, 144, 360, 720];
  let prev = Infinity;
  for (const ageH of agesHours) {
    const val = computeTimeDecay(new Date(nowMs - ageH * hourMs).toISOString(), nowMs, halfLife);
    assert.ok(val > 0 && val <= 1, `out of range decay ${val} at ${ageH}h`);
    assert.ok(val < prev, `decay not strictly decreasing at ${ageH}h: ${val} >= ${prev}`);
    prev = val;
  }

  // Custom half-life
  const customHL = computeTimeDecay(new Date(nowMs - 10 * hourMs).toISOString(), nowMs, 10);
  assert.ok(Math.abs(customHL - 0.5) < 1e-12);

  // Future timestamps clamp age to 0 -> decay = 1.0
  const futureVal = computeTimeDecay(new Date(nowMs + 48 * hourMs).toISOString(), nowMs, halfLife);
  assert.equal(futureVal, 1);

  // Invalid / missing dates safely return 0
  assert.equal(computeTimeDecay(null, nowMs), 0);
  assert.equal(computeTimeDecay(undefined, nowMs), 0);
  assert.equal(computeTimeDecay('', nowMs), 0);
  assert.equal(computeTimeDecay('not-a-date', nowMs), 0);
  assert.equal(computeTimeDecay(Number.NaN, nowMs), 0);
});

test('F18: computeEngagementScore weights likes/comments/bookmarks/quotes/backlinks accurately', () => {
  const w = RECOMMEND_DEFAULTS.engagementWeights;

  assert.equal(computeEngagementScore({}), 0);
  assert.equal(computeEngagementScore(null), 0);
  assert.equal(
    computeEngagementScore({ likeCount: -5, commentCount: Number.NaN, bookmarkCount: -1 }),
    0
  );

  // Individual signal contributions match log1p(count * weight)
  const likeOnly = computeEngagementScore({ likeCount: 10 });
  const commentOnly = computeEngagementScore({ commentCount: 10 });
  const bookmarkOnly = computeEngagementScore({ bookmarkCount: 10 });
  const quoteOnly = computeEngagementScore({ quoteCount: 10 });
  const backlinkOnly = computeEngagementScore({ backlinkCount: 10 });

  assert.ok(Math.abs(likeOnly - Math.log1p(10 * w.likes)) < 1e-12);
  assert.ok(Math.abs(commentOnly - Math.log1p(10 * w.comments)) < 1e-12);
  assert.ok(Math.abs(bookmarkOnly - Math.log1p(10 * w.bookmarks)) < 1e-12);
  assert.ok(Math.abs(quoteOnly - Math.log1p(10 * w.quotes)) < 1e-12);
  assert.ok(Math.abs(backlinkOnly - Math.log1p(10 * w.backlinks)) < 1e-12);

  // Ordering matches configured weights: quotes (3.2) > bookmarks (2.8) > comments (2.2) > backlinks (1.6) > likes (1.0)
  assert.ok(quoteOnly > bookmarkOnly);
  assert.ok(bookmarkOnly > commentOnly);
  assert.ok(commentOnly > backlinkOnly);
  assert.ok(backlinkOnly > likeOnly);

  // Combined camelCase and snake_case parity
  const camel = computeEngagementScore({
    likeCount: 5,
    commentCount: 3,
    bookmarkCount: 4,
    quoteCount: 2,
    backlinkCount: 1,
  });
  const snake = computeEngagementScore({
    like_count: 5,
    comment_count: 3,
    bookmark_count: 4,
    quote_count: 2,
    backlink_count: 1,
  });
  const expectedCombined = Math.log1p(
    5 * w.likes + 3 * w.comments + 4 * w.bookmarks + 2 * w.quotes + 1 * w.backlinks
  );
  assert.ok(Math.abs(camel - expectedCombined) < 1e-12);
  assert.ok(Math.abs(snake - expectedCombined) < 1e-12);
});

test('F18: buildUserInterestProfile and scoreCandidateNote personalize for history and fall back cleanly for guests', (t) => {
  const dir = makeTempDir('bn-rec-profile-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase(':memory:');
  t.after(() => db.close());
  seedCommunityCatalog(db, { uploadsDir: dir });

  // Guest / invalid userId -> empty cold-start profile
  const guestProfile = buildUserInterestProfile(db, null);
  assert.equal(guestProfile.hasHistory, false);
  assert.equal(guestProfile.followedAuthorIds.size, 0);
  assert.equal(guestProfile.tagAffinity.size, 0);

  // Zero-history newly inserted user -> cold-start profile
  const nowIso = '2026-06-01T12:00:00.000Z';
  const nowMs = Date.parse(nowIso);
  const newUserRes = db
    .prepare(
      'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
    )
    .run('fresh_cold_user', 'salt:hash', nowIso);
  const freshUserId = Number(newUserRes.lastInsertRowid);
  const zeroHistoryProfile = buildUserInterestProfile(db, freshUserId);
  assert.equal(zeroHistoryProfile.hasHistory, false);

  // Give user follows (author 1) and likes on CUDA/Compiler notes
  const followedAuthorId = 1;
  db.prepare('INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)').run(
    freshUserId,
    followedAuthorId,
    nowIso
  );
  const cudaNotes = db
    .prepare("SELECT note_id FROM note_tags WHERE tag_norm = 'cuda' ORDER BY note_id ASC LIMIT 3")
    .all();
  assert.ok(cudaNotes.length >= 2);
  for (const row of cudaNotes) {
    db.prepare('INSERT INTO note_likes (note_id, actor_key, created_at) VALUES (?, ?, ?)').run(
      row.note_id,
      `user:${freshUserId}`,
      nowIso
    );
  }

  const activeProfile = buildUserInterestProfile(db, freshUserId);
  assert.equal(activeProfile.hasHistory, true);
  assert.equal(activeProfile.followedAuthorIds.has(followedAuthorId), true);
  assert.ok(activeProfile.tagAffinity.get('cuda') > 0.5, 'expected strong CUDA tag affinity');
  assert.equal(activeProfile.interactedNoteIds.has(cudaNotes[0].note_id), true);

  // Score identical candidates differing only in author/tags
  const baseCandidate = {
    id: 9001,
    authorId: 99,
    createdAt: '2026-05-20T12:00:00.000Z',
    likeCount: 5,
    commentCount: 0,
    bookmarkCount: 0,
    quoteCount: 0,
    backlinkCount: 0,
    tags: ['Web'],
  };
  const followedCandidate = { ...baseCandidate, id: 9002, authorId: followedAuthorId };
  const tagMatchCandidate = { ...baseCandidate, id: 9003, tags: ['CUDA'] };

  const baseScored = scoreCandidateNote(baseCandidate, activeProfile, nowMs);
  const followedScored = scoreCandidateNote(followedCandidate, activeProfile, nowMs);
  const tagScored = scoreCandidateNote(tagMatchCandidate, activeProfile, nowMs);

  assert.equal(followedScored.recommendReason, '关注作者');
  assert.equal(tagScored.recommendReason, '标签匹配 · #CUDA');
  assert.ok(followedScored.score > baseScored.score, 'followed author must receive personalized boost');
  assert.ok(tagScored.score > baseScored.score, 'matching tag must receive affinity boost');

  // Guest cold-start fallback must NOT claim 关注作者 or 标签匹配
  const guestScoredFollow = scoreCandidateNote(followedCandidate, guestProfile, nowMs);
  const guestScoredHot = scoreCandidateNote(
    {
      ...baseCandidate,
      id: 9004,
      createdAt: '2026-06-01T10:00:00.000Z',
      likeCount: 40,
      commentCount: 5,
    },
    guestProfile,
    nowMs
  );
  const guestScoredDiscussion = scoreCandidateNote(
    {
      ...baseCandidate,
      id: 9005,
      createdAt: '2026-04-01T10:00:00.000Z',
      likeCount: 2,
      commentCount: 4,
      quoteCount: 1,
    },
    guestProfile,
    nowMs
  );
  assert.equal(guestScoredFollow.recommendReason, '精选推荐');
  assert.equal(guestScoredHot.recommendReason, '近期热门');
  assert.equal(guestScoredDiscussion.recommendReason, '社区热议');

  // Cold-start tag richness bonus prefers richer tagged notes when otherwise identical
  const singleTagGuest = scoreCandidateNote({ ...baseCandidate, tags: ['LLM'] }, guestProfile, nowMs);
  const multiTagGuest = scoreCandidateNote(
    { ...baseCandidate, tags: ['LLM', 'CUDA', 'Systems'] },
    guestProfile,
    nowMs
  );
  assert.ok(multiTagGuest.score > singleTagGuest.score);
});

test('F18: diversifyWithMmr prevents consecutive author clustering, caps top-window author share, and breaks ties deterministically', () => {
  // 12 candidates from author 1 with high scores + 12 from authors 2..7 with slightly lower scores
  const candidates = [];
  for (let i = 0; i < 12; i += 1) {
    candidates.push({
      id: 100 + i,
      authorId: 1,
      createdAt: `2026-06-01T00:${String(i).padStart(2, '0')}:00.000Z`,
      score: 10 - i * 0.05,
      primaryTag: 'LLM',
      tags: ['LLM'],
    });
  }
  for (let i = 0; i < 12; i += 1) {
    const authorId = 2 + (i % 6);
    candidates.push({
      id: 200 + i,
      authorId,
      createdAt: `2026-06-01T01:${String(i).padStart(2, '0')}:00.000Z`,
      score: 9.2 - i * 0.05,
      primaryTag: `Tag${authorId}`,
      tags: [`Tag${authorId}`],
    });
  }

  const topWindow = 10;
  const maxPerAuthorInTopWindow = 2;
  const ranked1 = diversifyWithMmr(candidates, { topWindow, maxPerAuthorInTopWindow });
  const ranked2 = diversifyWithMmr(candidates, { topWindow, maxPerAuthorInTopWindow });

  assert.equal(ranked1.length, candidates.length);
  assert.deepEqual(
    ranked1.map((c) => c.note.id),
    ranked2.map((c) => c.note.id),
    'diversifyWithMmr must be deterministic'
  );

  // Within topWindow, no consecutive same-author notes and each author capped at <= maxPerAuthorInTopWindow
  const topSlice = ranked1.slice(0, topWindow);
  const authorCounts = new Map();
  for (let i = 0; i < topSlice.length; i += 1) {
    const a = topSlice[i].note.authorId;
    authorCounts.set(a, (authorCounts.get(a) || 0) + 1);
    if (i > 0) {
      assert.notEqual(
        topSlice[i].note.authorId,
        topSlice[i - 1].note.authorId,
        `consecutive same author at position ${i - 1}..${i} (author ${a})`
      );
    }
  }
  for (const [authorId, count] of authorCounts.entries()) {
    assert.ok(
      count <= maxPerAuthorInTopWindow,
      `author ${authorId} appeared ${count} times in top ${topWindow} (max ${maxPerAuthorInTopWindow})`
    );
  }

  // Deterministic tie-breaker on exact same score & timestamp -> higher id wins
  const tied = [
    { id: 10, authorId: 1, createdAt: '2026-06-01T00:00:00.000Z', score: 5.0, primaryTag: 'A', tags: ['A'] },
    { id: 30, authorId: 2, createdAt: '2026-06-01T00:00:00.000Z', score: 5.0, primaryTag: 'B', tags: ['B'] },
    { id: 20, authorId: 3, createdAt: '2026-06-01T00:00:00.000Z', score: 5.0, primaryTag: 'C', tags: ['C'] },
  ];
  const tieOut = diversifyWithMmr(tied);
  assert.deepEqual(
    tieOut.map((n) => n.note.id),
    [30, 20, 10]
  );
});

test('F18: GET /api/notes?sort=for_you paginates offset=0,20,40,60 across all 65 unique notes with zero duplicates and personalized reasons', async (t) => {
  const ctx = await startTestApp(t, { memory: true });

  // 1. Guest pagination across offset=0, 20, 40, 60
  const offsets = [0, 20, 40, 60];
  const expectedLengths = [20, 20, 20, 5];
  const seenGuestIds = new Set();

  for (let i = 0; i < offsets.length; i += 1) {
    const res = await ctx.get(`/api/notes?sort=for_you&limit=20&offset=${offsets[i]}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.sort, 'for_you');
    assert.equal(res.body.total, 65);
    assert.equal(res.body.offset, offsets[i]);
    assert.equal(res.body.notes.length, expectedLengths[i]);
    assert.equal(res.body.hasMore, i < offsets.length - 1);
    assert.equal(res.body.nextOffset, i < offsets.length - 1 ? offsets[i] + 20 : null);

    for (const note of res.body.notes) {
      assert.equal(seenGuestIds.has(note.id), false, `duplicate note ${note.id} at offset=${offsets[i]}`);
      seenGuestIds.add(note.id);
      assert.equal(typeof note.recommendReason, 'string');
      assert.ok(note.recommendReason.length > 0);
    }
  }
  assert.equal(seenGuestIds.size, 65);

  // 2. Logged-in user with follow gets 关注作者 reason & still paginates cleanly with 0 duplicates
  const viewer = await ctx.registerUser('rec_viewer');
  const targetAuthor = ctx.db
    .prepare('SELECT author_id FROM notes WHERE id = 1')
    .get().author_id;
  const followRes = await ctx.post(`/api/users/${targetAuthor}/follow`, {}, { headers: viewer.headers });
  assert.equal(followRes.status, 200);

  const seenAuthIds = new Set();
  let sawFollowedReason = false;
  for (const offset of offsets) {
    const res = await ctx.get(`/api/notes?sort=for_you&limit=20&offset=${offset}`, {
      headers: viewer.headers,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 65);
    for (const note of res.body.notes) {
      assert.equal(seenAuthIds.has(note.id), false, `duplicate auth note ${note.id}`);
      seenAuthIds.add(note.id);
      if (note.authorId === targetAuthor) {
        assert.equal(note.recommendReason, '关注作者');
        sawFollowedReason = true;
      }
    }
  }
  assert.equal(seenAuthIds.size, 65);
  assert.equal(sawFollowedReason, true);
});

// ============================================================================
// F17: Schema Migration, Threads, Quote Notes, [[note]] Links, Backlinks & Graph
// ============================================================================

test('F17: pre-Wave-2 54-note DB migrates cleanly to 65 notes, preserves all 54 notes byte-for-byte, and is idempotent', (t) => {
  const dir = makeTempDir('bn-wave2-mig-');
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Build a genuine pre-Wave-2 54-note DB without thread_id/thread_position/quote_of_note_id/note_links
  {
    const prepDb = openDatabase(dbPath);
    seedCommunityCatalog(prepDb, { uploadsDir });
    prepDb.close();

    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec('PRAGMA foreign_keys = OFF;');
    rawDb.exec('DELETE FROM notes WHERE id > 54;');
    rawDb.exec('DELETE FROM note_tags WHERE note_id > 54;');
    rawDb.exec('DELETE FROM note_likes WHERE note_id > 54;');
    rawDb.exec('DROP TABLE IF EXISTS note_links;');
    rawDb.exec(`
      CREATE TABLE notes_pre_wave2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        author_username TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        summary TEXT NOT NULL,
        like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT
      );
      INSERT INTO notes_pre_wave2 (id, author_id, author_username, title, content, summary, like_count, created_at, updated_at)
      SELECT id, author_id, author_username, title, content, summary, like_count, created_at, updated_at
      FROM notes
      WHERE id <= 54
      ORDER BY id ASC;
      DROP TABLE notes;
      ALTER TABLE notes_pre_wave2 RENAME TO notes;
      UPDATE sqlite_sequence SET seq = 54 WHERE name = 'notes';
    `);
    rawDb.exec('PRAGMA foreign_keys = ON;');

    const colsBefore = rawDb.prepare('PRAGMA table_info(notes)').all().map((c) => c.name);
    assert.equal(colsBefore.includes('thread_id'), false);
    assert.equal(colsBefore.includes('thread_position'), false);
    assert.equal(colsBefore.includes('quote_of_note_id'), false);
    const hasLinksTableBefore = rawDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'note_links'")
      .get();
    assert.equal(hasLinksTableBefore, undefined);
    assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 54);
    rawDb.close();
  }

  // Snapshot all 54 pre-Wave-2 notes byte-for-byte
  let preSnapshot;
  {
    const snapDb = new DatabaseSync(dbPath);
    preSnapshot = snapDb
      .prepare(
        'SELECT id, author_id, author_username, title, content, summary, like_count, created_at, updated_at FROM notes ORDER BY id ASC'
      )
      .all()
      .map((r) => ({ ...r }));
    snapDb.close();
  }
  assert.equal(preSnapshot.length, 54);

  // Run Wave 2 openDatabase + seedCommunityCatalog
  const db = openDatabase(dbPath);
  t.after(() => db.close());

  const colsAfter = db.prepare('PRAGMA table_info(notes)').all().map((c) => c.name);
  assert.ok(colsAfter.includes('thread_id'));
  assert.ok(colsAfter.includes('thread_position'));
  assert.ok(colsAfter.includes('quote_of_note_id'));
  assert.ok(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'note_links'").get()
  );

  const firstRun = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(firstRun.seeded, true);
  assert.equal(firstRun.inserted.notes, 11);

  // Verify 65 notes total and ALL 54 original notes preserved byte-for-byte
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 65);
  const postSnapshot = db
    .prepare(
      'SELECT id, author_id, author_username, title, content, summary, like_count, created_at, updated_at FROM notes WHERE id <= 54 ORDER BY id ASC'
    )
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(postSnapshot, preSnapshot);

  // Threads, Quote Notes, and note_links populated
  const distinctThreads = db
    .prepare('SELECT COUNT(DISTINCT thread_id) AS c FROM notes WHERE thread_id IS NOT NULL')
    .get().c;
  const threadNotesCount = db
    .prepare('SELECT COUNT(*) AS c FROM notes WHERE thread_id IS NOT NULL')
    .get().c;
  const quoteNotesCount = db
    .prepare('SELECT COUNT(*) AS c FROM notes WHERE quote_of_note_id IS NOT NULL')
    .get().c;
  const linksCount = db.prepare('SELECT COUNT(*) AS c FROM note_links').get().c;

  assert.equal(distinctThreads, 2);
  assert.equal(threadNotesCount, 5);
  assert.equal(quoteNotesCount, 3);
  assert.ok(linksCount >= 20, `expected populated note_links, got ${linksCount}`);

  // Repeated seedCommunityCatalog & seedIfEmpty are strictly idempotent
  const secondRun = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(secondRun.seeded, false);
  assert.equal(secondRun.inserted.notes, 0);
  assert.equal(secondRun.inserted.links || 0, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 65);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_links').get().c, linksCount);
  assert.deepEqual(seedIfEmpty(db, { uploadsDir }), { seeded: false });
});

test('F17: Thread workflow (continueFromNoteId promotion, threadId continuation, 403 cross-author, /api/users/me/threads, hydration)', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const alice = await ctx.registerUser('thread_alice');
  const bob = await ctx.registerUser('thread_bob');

  // Unauthenticated /api/users/me/threads -> 401
  const unauthThreads = await ctx.get('/api/users/me/threads');
  assert.equal(unauthThreads.status, 401);

  // 1. Alice creates standalone base note
  const baseRes = await ctx.post(
    '/api/notes',
    { title: 'Thread Base Note', content: 'Part 1 content', tags: ['Systems'] },
    { headers: alice.headers }
  );
  assert.equal(baseRes.status, 201);
  const baseId = baseRes.body.note.id;
  assert.equal(baseRes.body.note.threadId, null);
  assert.equal(baseRes.body.note.threadPosition, null);

  // 2. Alice continues from base note -> promotes base to (threadId=baseId, pos=1) and creates pos=2
  const part2Res = await ctx.post(
    '/api/notes',
    {
      title: 'Thread Part 2',
      content: 'Part 2 content',
      tags: ['Systems'],
      continueFromNoteId: baseId,
    },
    { headers: alice.headers }
  );
  assert.equal(part2Res.status, 201);
  const part2Id = part2Res.body.note.id;
  assert.equal(part2Res.body.note.threadId, baseId);
  assert.equal(part2Res.body.note.threadPosition, 2);

  // Verify base note was promoted
  const baseDetailAfter = await ctx.get(`/api/notes/${baseId}`);
  assert.equal(baseDetailAfter.status, 200);
  assert.equal(baseDetailAfter.body.note.threadId, baseId);
  assert.equal(baseDetailAfter.body.note.threadPosition, 1);

  // 3. Alice continues via threadId -> creates pos=3
  const part3Res = await ctx.post(
    '/api/notes',
    {
      title: 'Thread Part 3',
      content: 'Part 3 content',
      tags: ['Systems'],
      threadId: baseId,
    },
    { headers: alice.headers }
  );
  assert.equal(part3Res.status, 201);
  const part3Id = part3Res.body.note.id;
  assert.equal(part3Res.body.note.threadId, baseId);
  assert.equal(part3Res.body.note.threadPosition, 3);

  // 4. Cross-author continuation rejected with 403 (both continueFromNoteId and threadId)
  const crossContinue = await ctx.post(
    '/api/notes',
    {
      title: 'Hijack via continueFromNoteId',
      content: 'Should fail',
      tags: ['Systems'],
      continueFromNoteId: baseId,
    },
    { headers: bob.headers }
  );
  assert.equal(crossContinue.status, 403);

  const crossThread = await ctx.post(
    '/api/notes',
    {
      title: 'Hijack via threadId',
      content: 'Should fail',
      tags: ['Systems'],
      threadId: baseId,
    },
    { headers: bob.headers }
  );
  assert.equal(crossThread.status, 403);

  // 5. GET /api/users/me/threads returns Alice's thread & recentNotes
  const myThreads = await ctx.get('/api/users/me/threads', { headers: alice.headers });
  assert.equal(myThreads.status, 200);
  assert.equal(myThreads.body.threads.length, 1);
  assert.equal(myThreads.body.threads[0].threadId, baseId);
  assert.equal(myThreads.body.threads[0].rootNoteId, baseId);
  assert.equal(myThreads.body.threads[0].rootTitle, 'Thread Base Note');
  assert.equal(myThreads.body.threads[0].count, 3);
  assert.equal(myThreads.body.recentNotes.length, 3);

  // 6. GET /api/notes/:id returns ordered threadNotes; list hydration exposes threadCount
  const detail = await ctx.get(`/api/notes/${part2Id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.note.threadCount, 3);
  assert.deepEqual(
    detail.body.note.threadNotes.map((n) => ({ id: n.id, pos: n.threadPosition })),
    [
      { id: baseId, pos: 1 },
      { id: part2Id, pos: 2 },
      { id: part3Id, pos: 3 },
    ]
  );

  const list = await ctx.get('/api/notes?sort=latest&limit=10');
  const listedPart3 = list.body.notes.find((n) => n.id === part3Id);
  assert.ok(listedPart3);
  assert.equal(listedPart3.threadCount, 3);
});

test('F17: Quote Note workflow (creation, 1-level max depth + hasNestedQuote, self/cycle 400 rejection, delete tombstone)', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const alice = await ctx.registerUser('quote_alice');
  const bob = await ctx.registerUser('quote_bob');

  // 1. Original note A
  const noteARes = await ctx.post(
    '/api/notes',
    { title: 'Original Quote Target A', content: 'Core theorem content', tags: ['Papers'] },
    { headers: alice.headers }
  );
  assert.equal(noteARes.status, 201);
  const idA = noteARes.body.note.id;

  // 2. Quote Note B quotes A
  const noteBRes = await ctx.post(
    '/api/notes',
    {
      title: 'Quote Note B',
      content: 'Commentary on A',
      tags: ['Papers'],
      quoteOfNoteId: idA,
    },
    { headers: bob.headers }
  );
  assert.equal(noteBRes.status, 201);
  const idB = noteBRes.body.note.id;
  assert.equal(noteBRes.body.note.quoteOfNoteId, idA);
  assert.equal(noteBRes.body.note.quotedNote.id, idA);
  assert.equal(noteBRes.body.note.quotedNote.deleted, false);
  assert.equal(noteBRes.body.note.quotedNote.hasNestedQuote, false);

  // 3. Quote Note C quotes B -> enforces 1-level max depth (no quotedNote.quotedNote) + hasNestedQuote: true
  const noteCRes = await ctx.post(
    '/api/notes',
    {
      title: 'Quote Note C',
      content: 'Commentary on B',
      tags: ['Papers'],
      quoteOfNoteId: idB,
    },
    { headers: alice.headers }
  );
  assert.equal(noteCRes.status, 201);
  const idC = noteCRes.body.note.id;
  assert.equal(noteCRes.body.note.quotedNote.id, idB);
  assert.equal(noteCRes.body.note.quotedNote.deleted, false);
  assert.equal(noteCRes.body.note.quotedNote.hasNestedQuote, true);
  assert.equal('quotedNote' in noteCRes.body.note.quotedNote, false);

  // 4. PUT /api/notes/:id rejects self-quote with 400
  const selfQuote = await ctx.put(
    `/api/notes/${idA}`,
    {
      title: 'Original Quote Target A',
      content: 'Trying self quote',
      tags: ['Papers'],
      quoteOfNoteId: idA,
    },
    { headers: alice.headers }
  );
  assert.equal(selfQuote.status, 400);

  // 5. PUT /api/notes/:id rejects 2-node quote cycle (B already quotes A; A trying to quote B -> 400)
  assert.equal(wouldCreateQuoteCycle(ctx.db, idA, idB), true);
  const cycleQuote = await ctx.put(
    `/api/notes/${idA}`,
    {
      title: 'Original Quote Target A',
      content: 'Trying 2-node cycle',
      tags: ['Papers'],
      quoteOfNoteId: idB,
    },
    { headers: alice.headers }
  );
  assert.equal(cycleQuote.status, 400);

  // 6. Deleting original note A NEVER deletes B and hydrates tombstone
  const delA = await ctx.del(`/api/notes/${idA}`, { headers: alice.headers });
  assert.equal(delA.status, 200);

  const detailB = await ctx.get(`/api/notes/${idB}`);
  assert.equal(detailB.status, 200);
  assert.equal(detailB.body.note.id, idB);
  assert.equal(detailB.body.note.quoteOfNoteId, idA);
  assert.deepEqual(detailB.body.note.quotedNote, {
    id: idA,
    deleted: true,
    tombstoneText: QUOTE_TOMBSTONE_TEXT,
  });
  assert.equal(detailB.body.note.quotedNote.tombstoneText, '原笔记已被作者删除');

  // Note C still intact and quoting B
  const detailC = await ctx.get(`/api/notes/${idC}`);
  assert.equal(detailC.status, 200);
  assert.equal(detailC.body.note.quotedNote.id, idB);
});

test('F17: [[note]] extractNoteRefs, XSS-safe renderMarkdown, extractPlainSummary, syncNoteLinks, mutual graph & resolve-ref', async (t) => {
  // 1. Pure extractNoteRefs ignores fenced code blocks (``` / ~~~), inline code, escaped brackets
  const md = [
    'See [[1]], [[note-2]], [[线性注意力推导]], and [[1|自注意力别名]].',
    'Escaped \\[[3]] must be ignored.',
    'Inline code `[[4]]` and ``[[note-5]]`` must be ignored.',
    '```js',
    'const x = "[[6]] and [[note-7]]";',
    '```',
    '~~~python',
    's = "[[8]] and [[标题忽略]]"',
    '~~~',
    'Duplicate [[note-1]] should dedupe with [[1]].',
  ].join('\n');

  const refs = extractNoteRefs(md);
  assert.deepEqual(refs, [
    { kind: 'id', id: 1, raw: '1', label: null },
    { kind: 'id', id: 2, raw: 'note-2', label: null },
    { kind: 'title', title: '线性注意力推导', raw: '线性注意力推导', label: null },
  ]);

  // Alias parsing check when target is unique
  const aliasRefs = extractNoteRefs('Refer to [[9|自定义别名]] here.');
  assert.deepEqual(aliasRefs, [{ kind: 'id', id: 9, raw: '9', label: '自定义别名' }]);

  // 2. renderMarkdown renders XSS-safe <a class="wiki-link"> and extractPlainSummary strips brackets
  const xssMd = 'Link [[1|<script>alert(1)</script>]] and [[<img src=x onerror=alert(1)>]] and [[note-2|Safe Alias]].';
  const rendered = renderMarkdown(xssMd);
  assert.ok(rendered.includes('<a class="wiki-link"'));
  assert.ok(rendered.includes('data-note-ref="1"'));
  assert.ok(rendered.includes('data-note-ref="2"'));
  assert.ok(rendered.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(rendered.includes('<script>'), false, 'raw script tag must never appear');
  assert.equal(rendered.includes('<img src=x'), false, 'raw img XSS payload must never appear');

  const summary = extractPlainSummary('参考 [[1|注意力笔记]] 与 [[note-2]] 以及 [[图谱总结]]。');
  assert.equal(summary.includes('[['), false);
  assert.equal(summary.includes(']]'), false);
  assert.ok(summary.includes('注意力笔记'));
  assert.ok(summary.includes('图谱总结'));

  // 3. HTTP & DB syncNoteLinks lifecycle (POST, PUT, DELETE, self-ref blocking, mutual A<->B graph, resolve-ref)
  const ctx = await startTestApp(t, { memory: true });
  const author = await ctx.registerUser('link_author');

  const noteARes = await ctx.post(
    '/api/notes',
    { title: 'Alpha Knowledge Node', content: 'Initial alpha body', tags: ['Algorithms'] },
    { headers: author.headers }
  );
  assert.equal(noteARes.status, 201);
  const idA = noteARes.body.note.id;

  // Note B links to A by ID and tries to self-reference itself (via its future title)
  const noteBRes = await ctx.post(
    '/api/notes',
    {
      title: 'Beta Knowledge Node',
      content: `Links to [[${idA}]] and self [[Beta Knowledge Node]]`,
      tags: ['Algorithms'],
    },
    { headers: author.headers }
  );
  assert.equal(noteBRes.status, 201);
  const idB = noteBRes.body.note.id;

  // Verify self-reference strictly blocked in DB (CHECK + resolveNoteRefs excludeNoteId)
  const bLinks = ctx.db
    .prepare('SELECT source_note_id, target_note_id FROM note_links WHERE source_note_id = ?')
    .all(idB);
  assert.equal(bLinks.length, 1);
  assert.equal(bLinks[0].target_note_id, idA);
  assert.notEqual(bLinks[0].source_note_id, bLinks[0].target_note_id);

  // Direct syncNoteLinks self-ref check
  const selfSync = syncNoteLinks(ctx.db, idB, `[[${idB}]] [[note-${idB}]] [[${idA}]]`);
  const syncedTargets = selfSync.map((item) => item.targetNoteId);
  assert.equal(syncedTargets.includes(idB), false);
  assert.deepEqual(syncedTargets, [idA]);

  // PUT Note A to link back to B by title -> mutual A <-> B link!
  const putA = await ctx.put(
    `/api/notes/${idA}`,
    {
      title: 'Alpha Knowledge Node',
      content: `Mutual link to [[Beta Knowledge Node]] and self [[${idA}]].`,
      tags: ['Algorithms'],
    },
    { headers: author.headers }
  );
  assert.equal(putA.status, 200);

  // Check getNoteGraphContext & buildLocalLinkGraph for mutual cycle-safe non-overlapping layout
  const graphCtx = getNoteGraphContext(ctx.db, idA);
  assert.equal(graphCtx.references.some((r) => r.id === idB), true);
  assert.equal(graphCtx.backlinks.some((r) => r.id === idB), true);
  const mutualNode = graphCtx.graph.nodes.find((n) => n.id === idB);
  assert.ok(mutualNode, 'expected mutual node in local link graph');
  assert.equal(mutualNode.role, 'mutual');

  // Verify buildLocalLinkGraph produces non-overlapping bounding boxes even with many mutual/ref/backlink nodes
  const stressGraph = buildLocalLinkGraph(
    { id: 1, title: 'Center Hub' },
    [
      { id: 2, title: 'Mutual 1' },
      { id: 3, title: 'Mutual 2' },
      { id: 4, title: 'Mutual 3' },
      { id: 5, title: 'Out 1' },
      { id: 6, title: 'Out 2' },
    ],
    [
      { id: 2, title: 'Mutual 1' },
      { id: 3, title: 'Mutual 2' },
      { id: 4, title: 'Mutual 3' },
      { id: 7, title: 'In 1' },
      { id: 8, title: 'In 2' },
    ]
  );
  assert.equal(stressGraph.hasLinks, true);
  assert.equal(stressGraph.nodes.filter((n) => n.role === 'mutual').length, 3);
  for (let i = 0; i < stressGraph.nodes.length; i += 1) {
    const a = stressGraph.nodes[i];
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && a.w > 0 && a.h > 0);
    for (let j = i + 1; j < stressGraph.nodes.length; j += 1) {
      const b = stressGraph.nodes[j];
      const overlaps =
        a.x < b.x + b.w &&
        a.x + a.w > b.x &&
        a.y < b.y + b.h &&
        a.y + a.h > b.y;
      assert.equal(overlaps, false, `graph nodes ${a.id} and ${b.id} overlap`);
    }
  }

  // GET /api/notes/resolve-ref by ID, note-ID, title, empty 400, and unknown 404
  const resById = await ctx.get(`/api/notes/resolve-ref?ref=${idA}`);
  assert.equal(resById.status, 200);
  assert.equal(resById.body.note.id, idA);

  const resByPrefix = await ctx.get(`/api/notes/resolve-ref?ref=note-${idB}&kind=id`);
  assert.equal(resByPrefix.status, 200);
  assert.equal(resByPrefix.body.note.id, idB);

  const resByTitle = await ctx.get(
    `/api/notes/resolve-ref?ref=${encodeURIComponent('Beta Knowledge Node')}&kind=title`
  );
  assert.equal(resByTitle.status, 200);
  assert.equal(resByTitle.body.note.id, idB);

  const resEmpty = await ctx.get('/api/notes/resolve-ref?ref=');
  assert.equal(resEmpty.status, 400);

  const resMissing = await ctx.get('/api/notes/resolve-ref?ref=NonExistentNoteTitle99999');
  assert.equal(resMissing.status, 404);

  // DELETE Note B cascades note_links cleanly
  const delB = await ctx.del(`/api/notes/${idB}`, { headers: author.headers });
  assert.equal(delB.status, 200);
  const remainingLinks = ctx.db
    .prepare('SELECT COUNT(*) AS c FROM note_links WHERE source_note_id = ? OR target_note_id = ?')
    .get(idB, idB).c;
  assert.equal(remainingLinks, 0);

  // resolveNoteRefs directly excludes self
  const resolvedDirect = resolveNoteRefs(ctx.db, extractNoteRefs(`[[${idA}]]`), {
    excludeNoteId: idA,
  });
  assert.deepEqual(resolvedDirect, []);
});

test('F17/F18: Frontend UI/CSS contract checks and strict grayscale audit on public/styles.css', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public/styles.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');

  // Required HTML IDs
  for (const id of [
    'sort-for-you',
    'sort-latest',
    'sort-popular',
    'detail-thread-chain',
    'detail-links-section',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `public/index.html missing id="${id}"`);
  }

  // Required CSS selectors & app.js bindings
  for (const selector of [
    '.note-recommend-badge',
    '.note-thread-badge',
    '.quoted-note-card',
    '.quoted-note-card.is-tombstone',
    '.detail-thread-chain',
    '.detail-links-section',
    '.link-graph-svg-wrap',
  ]) {
    assert.ok(css.includes(selector), `public/styles.css missing selector ${selector}`);
  }
  assert.ok(appJs.includes('note-recommend-badge'));
  assert.ok(appJs.includes('note-thread-badge'));
  assert.ok(appJs.includes('quoted-note-card'));
  assert.ok(appJs.includes('is-tombstone'));
  assert.ok(appJs.includes('link-graph-svg-wrap'));

  // .link-graph-svg-wrap hidden inside @media (max-width: 699px)
  const mobileMediaMatch = css.match(/@media\s*\(\s*max-width:\s*699px\s*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mobileMediaMatch, 'missing @media (max-width: 699px) block in public/styles.css');
  assert.match(
    mobileMediaMatch[1],
    /\.link-graph-svg-wrap\s*\{[^}]*display:\s*none\b/,
    '.link-graph-svg-wrap must have display: none inside @media (max-width: 699px)'
  );

  // Strict monochrome / grayscale hex audit across public/styles.css
  const hexes = css.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.ok(hexes.length > 0, 'expected hex color tokens in public/styles.css');
  const badHex = [];
  for (const token of new Set(hexes)) {
    const hex = token.slice(1).toLowerCase();
    let r;
    let g;
    let b;
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length === 6 || hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    } else {
      badHex.push(token);
      continue;
    }
    if (!(r === g && g === b)) {
      badHex.push(token);
    }
  }
  assert.deepEqual(badHex, [], `non-grayscale hex colors found in public/styles.css: ${badHex.join(', ')}`);
});
