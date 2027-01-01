import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { seedCommunityCatalog, seedIfEmpty } from '../src/seed.js';
import { ensureNotesFtsSynced } from '../src/search.js';
import {
  BRIDGING_DEFAULTS,
  POLL_ALLOWED_DAYS,
  computeJaccardDissimilarity,
  computeBridgingConsensus,
  getCommunityNotesForDetail,
} from '../src/consensus.js';

function makeTempDir(prefix = 'bn-wave4-f21-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestApp(t, options = {}) {
  const dir = makeTempDir('bn-wave4-f21-app-');
  const dbPath = options.memory ? ':memory:' : path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  const app = createApp({ dbPath, uploadsDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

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
    baseUrl,
    dir,
    uploadsDir,
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
    put: (p, body, opts = {}) => req('PUT', p, { ...opts, body }),
    del: (p, opts) => req('DELETE', p, opts),
    registerUser,
  };
}

// ============================================================================
// 1. Poll Creation & Validation via POST /api/notes
// ============================================================================

test('F21 Polls: POST /api/notes creates valid polls (2..4 options, 1/3/7/30 days) and rejects invalid configs with 400', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const author = await ctx.registerUser('poll_creator_u1');

  // Valid creations covering 2, 3, 4 options and every allowed duration (1, 3, 7, 30 days)
  const validCases = [
    { durationDays: 1, options: ['Option A', 'Option B'], question: '2-option 1-day poll' },
    { durationDays: 3, options: ['CUDA', 'Triton', 'CuTe'], question: '3-option 3-day poll' },
    {
      durationDays: 7,
      options: ['FP8', 'INT8', 'INT4', 'BF16'],
      question: '4-option 7-day poll',
    },
    { durationDays: 30, options: ['Sync', 'Async'], question: '2-option 30-day poll' },
  ];

  for (const vc of validCases) {
    assert.ok(POLL_ALLOWED_DAYS.includes(vc.durationDays));
    const beforeMs = Date.now();
    const res = await ctx.post(
      '/api/notes',
      {
        title: `Note for ${vc.question}`,
        content: 'Benchmark notes for poll validation.',
        tags: ['Systems'],
        poll: {
          question: vc.question,
          options: vc.options,
          durationDays: vc.durationDays,
        },
      },
      { headers: author.headers }
    );
    assert.equal(res.status, 201, `expected 201 for ${vc.question}, got ${res.status}: ${res.text}`);
    const note = res.body.note;
    assert.ok(note.poll, 'note should include hydrated poll');
    assert.equal(note.poll.question, vc.question);
    assert.equal(note.poll.options.length, vc.options.length);
    assert.deepEqual(
      note.poll.options.map((o) => o.label),
      vc.options
    );
    assert.equal(note.poll.totalVotes, 0);
    assert.equal(note.poll.hasVoted, false);
    assert.equal(note.poll.userVotedOptionId, null);
    assert.equal(note.poll.isExpired, false);

    // Verify expiresAt matches durationDays within reasonable tolerance
    const expiresMs = Date.parse(note.poll.expiresAt);
    const expectedMs = beforeMs + vc.durationDays * 24 * 60 * 60 * 1000;
    assert.ok(Math.abs(expiresMs - expectedMs) < 15_000, `expiresAt drift too large for ${vc.durationDays}d`);

    // Verify GET /api/notes/:id returns identical poll structure
    const detail = await ctx.get(`/api/notes/${note.id}`, { headers: author.headers });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.note.poll.id, note.poll.id);
    assert.equal(detail.body.note.poll.options.length, vc.options.length);
  }

  // Invalid poll configurations -> 400
  const invalidCases = [
    { label: '0 options', poll: { question: 'Empty', options: [], durationDays: 7 } },
    { label: '1 option (<2)', poll: { question: 'Too few', options: ['Only One'], durationDays: 7 } },
    {
      label: '5 options (>4)',
      poll: { question: 'Too many', options: ['A', 'B', 'C', 'D', 'E'], durationDays: 7 },
    },
    {
      label: 'exact duplicate options',
      poll: { question: 'Dup', options: ['Triton', 'Triton'], durationDays: 7 },
    },
    {
      label: 'case-insensitive duplicate options',
      poll: { question: 'CaseDup', options: ['CUDA', '  cuda  '], durationDays: 7 },
    },
    {
      label: 'blank option text',
      poll: { question: 'BlankOpt', options: ['Valid', '   '], durationDays: 7 },
    },
    {
      label: 'invalid durationDays=2',
      poll: { question: 'BadDur2', options: ['A', 'B'], durationDays: 2 },
    },
    {
      label: 'invalid durationDays=0',
      poll: { question: 'BadDur0', options: ['A', 'B'], durationDays: 0 },
    },
    {
      label: 'invalid durationDays=14',
      poll: { question: 'BadDur14', options: ['A', 'B'], durationDays: 14 },
    },
    {
      label: 'invalid durationDays=-7',
      poll: { question: 'BadDurNeg', options: ['A', 'B'], durationDays: -7 },
    },
    {
      label: 'invalid durationDays string',
      poll: { question: 'BadDurStr', options: ['A', 'B'], durationDays: 'forever' },
    },
  ];

  for (const ic of invalidCases) {
    const res = await ctx.post(
      '/api/notes',
      {
        title: `Invalid poll: ${ic.label}`,
        content: 'Should be rejected by poll validator.',
        tags: ['Systems'],
        poll: ic.poll,
      },
      { headers: author.headers }
    );
    assert.equal(res.status, 400, `expected 400 for ${ic.label}, got ${res.status}: ${res.text}`);
    assert.equal(typeof res.body?.error, 'string');
  }
});

// ============================================================================
// 2. Poll Voting: Auth, Validation, Concurrent Double-Vote Protection, Expiry
// ============================================================================

test('F21 Polls: voting enforces 401/400/404, atomic concurrent double-vote protection (1x200 + 4x409), and expired 409 lock', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const author = await ctx.registerUser('poll_vote_author');
  const voter1 = await ctx.registerUser('poll_voter_race');
  const voter2 = await ctx.registerUser('poll_voter_second');

  // Create a note WITH poll and a note WITHOUT poll
  const withPollRes = await ctx.post(
    '/api/notes',
    {
      title: 'Note With Poll',
      content: 'Vote on your preferred inference engine.',
      tags: ['LLM'],
      poll: {
        question: '首选推理引擎？',
        options: ['vLLM', 'SGLang', 'TensorRT-LLM'],
        durationDays: 7,
      },
    },
    { headers: author.headers }
  );
  assert.equal(withPollRes.status, 201);
  const pollNoteId = withPollRes.body.note.id;
  const pollOptions = withPollRes.body.note.poll.options;

  const noPollRes = await ctx.post(
    '/api/notes',
    {
      title: 'Note Without Poll',
      content: 'Plain technical note.',
      tags: ['Systems'],
    },
    { headers: author.headers }
  );
  assert.equal(noPollRes.status, 201);
  const noPollNoteId = noPollRes.body.note.id;

  // Guest -> 401
  const guestVote = await ctx.post(`/api/notes/${pollNoteId}/poll/vote`, {
    optionId: pollOptions[0].id,
  });
  assert.equal(guestVote.status, 401);

  // Invalid optionId -> 400
  const badOption1 = await ctx.post(
    `/api/notes/${pollNoteId}/poll/vote`,
    { optionId: 999999 },
    { headers: voter1.headers }
  );
  assert.equal(badOption1.status, 400);

  const badOption2 = await ctx.post(
    `/api/notes/${pollNoteId}/poll/vote`,
    { optionId: 'not-an-id' },
    { headers: voter1.headers }
  );
  assert.equal(badOption2.status, 400);

  // Note without poll -> 404; nonexistent note -> 404
  const noPollVote = await ctx.post(
    `/api/notes/${noPollNoteId}/poll/vote`,
    { optionId: pollOptions[0].id },
    { headers: voter1.headers }
  );
  assert.equal(noPollVote.status, 404);

  const missingNoteVote = await ctx.post(
    '/api/notes/999999/poll/vote',
    { optionId: pollOptions[0].id },
    { headers: voter1.headers }
  );
  assert.equal(missingNoteVote.status, 404);

  // Concurrent double-vote protection: 5 simultaneous vote requests for the same user
  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      ctx.post(
        `/api/notes/${pollNoteId}/poll/vote`,
        { optionId: pollOptions[idx % pollOptions.length].id },
        { headers: voter1.headers }
      )
    )
  );
  const okCount = concurrentResults.filter((r) => r.status === 200).length;
  const conflictCount = concurrentResults.filter((r) => r.status === 409).length;
  assert.equal(okCount, 1, `expected strictly 1 HTTP 200, got statuses=${concurrentResults.map((r) => r.status)}`);
  assert.equal(conflictCount, 4, `expected strictly 4 HTTP 409, got statuses=${concurrentResults.map((r) => r.status)}`);

  // Verify DB and API totalVotes incremented by strictly 1
  const detailAfterRace = await ctx.get(`/api/notes/${pollNoteId}`, { headers: voter1.headers });
  assert.equal(detailAfterRace.status, 200);
  assert.equal(detailAfterRace.body.note.poll.totalVotes, 1);
  assert.equal(detailAfterRace.body.note.poll.hasVoted, true);
  assert.ok(pollOptions.some((o) => o.id === detailAfterRace.body.note.poll.userVotedOptionId));
  const dbVoteRows = ctx.db
    .prepare('SELECT COUNT(*) AS c FROM note_poll_votes WHERE poll_id = ?')
    .get(detailAfterRace.body.note.poll.id).c;
  assert.equal(dbVoteRows, 1);

  // Expired poll lock -> 409
  const expiredAt = new Date(Date.now() - 60_000).toISOString();
  ctx.db
    .prepare('UPDATE note_polls SET expires_at = ? WHERE note_id = ?')
    .run(expiredAt, pollNoteId);

  const expiredDetail = await ctx.get(`/api/notes/${pollNoteId}`, { headers: voter2.headers });
  assert.equal(expiredDetail.status, 200);
  assert.equal(expiredDetail.body.note.poll.isExpired, true);

  const expiredVote = await ctx.post(
    `/api/notes/${pollNoteId}/poll/vote`,
    { optionId: pollOptions[1].id },
    { headers: voter2.headers }
  );
  assert.equal(expiredVote.status, 409);

  // Confirm totalVotes stayed 1 after expired attempt
  const finalVoteRows = ctx.db
    .prepare('SELECT COUNT(*) AS c FROM note_poll_votes WHERE poll_id = ?')
    .get(detailAfterRace.body.note.poll.id).c;
  assert.equal(finalVoteRows, 1);
});

// ============================================================================
// 3. Bridging Consensus: Pure Function + SQLite / HTTP End-to-End
// ============================================================================

test('F21 Bridging Consensus: pure function enforces Jaccard dissimilarity and net-helpful thresholds', () => {
  assert.equal(BRIDGING_DEFAULTS.minHelpfulVotes, 2);
  assert.equal(BRIDGING_DEFAULTS.minNetHelpful, 2);
  assert.equal(BRIDGING_DEFAULTS.minBridgingScore, 0.5);

  // Jaccard dissimilarity edge cases
  assert.equal(computeJaccardDissimilarity(new Set(), new Set()), 0);
  assert.equal(computeJaccardDissimilarity(new Set([1, 2]), new Set([1, 2])), 0);
  assert.equal(computeJaccardDissimilarity(new Set([1, 2]), new Set([3, 4])), 1);
  assert.equal(computeJaccardDissimilarity(new Set([1, 2]), new Set([2, 3])), Number((1 - 1 / 3).toFixed(16)));

  // Echo-chamber clique: 3 voters with identical follow sets -> bridgingScore = 0 -> NOT published
  const echoFollows = new Map([
    [101, new Set([1, 2, 3])],
    [102, new Set([1, 2, 3])],
    [103, new Set([1, 2, 3])],
  ]);
  const echoResult = computeBridgingConsensus([101, 102, 103], [], echoFollows);
  assert.equal(echoResult.helpfulCount, 3);
  assert.equal(echoResult.netHelpful, 3);
  assert.equal(echoResult.bridgingScore, 0);
  assert.equal(echoResult.status, 'needs_more_ratings');

  // Cross-cluster diverse voters: disjoint follow sets -> bridgingScore = 1.0 -> published
  const diverseFollows = new Map([
    [201, new Set([1, 2])],
    [202, new Set([3, 4])],
    [203, new Set([5, 6])],
  ]);
  const diverseResult = computeBridgingConsensus([201, 202, 203], [], diverseFollows);
  assert.equal(diverseResult.helpfulCount, 3);
  assert.equal(diverseResult.netHelpful, 3);
  assert.equal(diverseResult.bridgingScore, 1);
  assert.equal(diverseResult.status, 'published');

  // High bridgingScore but netHelpful < 2 -> stays needs_more_ratings
  const contestedResult = computeBridgingConsensus([201, 202], [203], diverseFollows);
  assert.equal(contestedResult.helpfulCount, 2);
  assert.equal(contestedResult.notHelpfulCount, 1);
  assert.equal(contestedResult.netHelpful, 1);
  assert.equal(contestedResult.bridgingScore, 1);
  assert.equal(contestedResult.status, 'needs_more_ratings');
});

test('F21 Bridging Consensus SQLite E2E: echo-chamber blocked, cross-cluster publishes, vote flip reverts', async (t) => {
  const ctx = await startTestApp(t, { memory: true });

  // Create target note by postAuthor and Community Note by cnAuthor
  const postAuthor = await ctx.registerUser('cn_e2e_post_author');
  const cnAuthor = await ctx.registerUser('cn_e2e_note_author');

  const noteRes = await ctx.post(
    '/api/notes',
    {
      title: 'GPU Bandwidth Claim Note',
      content: 'Claims H100 HBM3 bandwidth is 1.2 TB/s.',
      tags: ['CUDA'],
    },
    { headers: postAuthor.headers }
  );
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.body.note.id;

  // Create distinct author anchors (using seeded authors 1..6) for follow graphs
  const seededAuthors = ctx.db
    .prepare('SELECT id FROM users ORDER BY id ASC LIMIT 6')
    .all()
    .map((r) => Number(r.id));
  assert.equal(seededAuthors.length, 6);

  // ---- Case A: Echo-chamber clique (3 voters following IDENTICAL authors) ----
  const cnEchoRes = await ctx.post(
    `/api/notes/${noteId}/community-notes`,
    {
      body: '勘误（回音壁测试）：H100 SXM5 的 HBM3 带宽实测为 3.35 TB/s，而非 1.2 TB/s。',
      sourceUrl: 'https://www.nvidia.com/en-us/data-center/h100/',
    },
    { headers: cnAuthor.headers }
  );
  assert.equal(cnEchoRes.status, 201);
  const cnEchoId = cnEchoRes.body.communityNote.id;
  assert.equal(cnEchoRes.body.communityNote.status, 'needs_more_ratings');

  const echoVoters = [
    await ctx.registerUser('echo_voter_1'),
    await ctx.registerUser('echo_voter_2'),
    await ctx.registerUser('echo_voter_3'),
  ];
  for (const v of echoVoters) {
    // All 3 follow the exact same 2 authors -> Jaccard dissimilarity = 0
    for (const targetId of [seededAuthors[0], seededAuthors[1]]) {
      const f = await ctx.post(`/api/users/${targetId}/follow`, {}, { headers: v.headers });
      assert.equal(f.status, 200);
    }
    const voteRes = await ctx.post(
      `/api/community-notes/${cnEchoId}/vote`,
      { helpful: true },
      { headers: v.headers }
    );
    assert.equal(voteRes.status, 200);
  }

  const echoAfter = await ctx.get(`/api/notes/${noteId}/community-notes`, { headers: cnAuthor.headers });
  const echoCn = echoAfter.body.notes.find((n) => n.id === cnEchoId);
  assert.equal(echoCn.helpfulCount, 3);
  assert.equal(echoCn.bridgingScore, 0);
  assert.equal(echoCn.status, 'needs_more_ratings', 'echo-chamber clique must NOT publish');

  // ---- Case B: Cross-cluster diverse voters -> publishes, then vote flip reverts ----
  const cnDiverseRes = await ctx.post(
    `/api/notes/${noteId}/community-notes`,
    {
      body: '勘误（跨圈层测试）：H100 SXM5 理论峰值 HBM3 带宽为 3.35 TB/s，PCIe 版本为 2.0 TB/s。',
      sourceUrl: 'https://resources.nvidia.com/en-us-tensor-core',
    },
    { headers: cnAuthor.headers }
  );
  assert.equal(cnDiverseRes.status, 201);
  const cnDiverseId = cnDiverseRes.body.communityNote.id;

  const diverseVoters = [
    { user: await ctx.registerUser('div_voter_1'), targets: [seededAuthors[0], seededAuthors[1]] },
    { user: await ctx.registerUser('div_voter_2'), targets: [seededAuthors[2], seededAuthors[3]] },
    { user: await ctx.registerUser('div_voter_3'), targets: [seededAuthors[4], seededAuthors[5]] },
  ];

  for (const entry of diverseVoters) {
    for (const targetId of entry.targets) {
      const f = await ctx.post(`/api/users/${targetId}/follow`, {}, { headers: entry.user.headers });
      assert.equal(f.status, 200);
    }
  }

  // First 2 diverse helpful votes -> bridgingScore = 1.0, netHelpful = 2 -> published!
  const v1 = await ctx.post(
    `/api/community-notes/${cnDiverseId}/vote`,
    { helpful: true },
    { headers: diverseVoters[0].user.headers }
  );
  assert.equal(v1.status, 200);
  assert.equal(v1.body.communityNote.status, 'needs_more_ratings');

  const v2 = await ctx.post(
    `/api/community-notes/${cnDiverseId}/vote`,
    { helpful: true },
    { headers: diverseVoters[1].user.headers }
  );
  assert.equal(v2.status, 200);
  assert.equal(v2.body.communityNote.bridgingScore, 1);
  assert.equal(v2.body.communityNote.helpfulCount, 2);
  assert.equal(v2.body.communityNote.status, 'published');

  // 3rd diverse voter votes helpful -> remains published
  const v3 = await ctx.post(
    `/api/community-notes/${cnDiverseId}/vote`,
    { helpful: true },
    { headers: diverseVoters[2].user.headers }
  );
  assert.equal(v3.status, 200);
  assert.equal(v3.body.communityNote.status, 'published');
  assert.equal(v3.body.communityNote.helpfulCount, 3);

  // Flip voter 3 from helpful -> unhelpful (netHelpful drops to 2 - 1 = 1 < 2) -> MUST revert to needs_more_ratings!
  const flip1 = await ctx.post(
    `/api/community-notes/${cnDiverseId}/vote`,
    { helpful: false },
    { headers: diverseVoters[2].user.headers }
  );
  assert.equal(flip1.status, 200);
  assert.equal(flip1.body.communityNote.helpfulCount, 2);
  assert.equal(flip1.body.communityNote.notHelpfulCount, 1);
  assert.equal(flip1.body.communityNote.viewerVote, 'not_helpful');
  assert.equal(
    flip1.body.communityNote.status,
    'needs_more_ratings',
    'flipping helpful -> unhelpful below net threshold must revert status to needs_more_ratings'
  );

  // Confirm DB status also reverted
  const dbStatus = ctx.db
    .prepare('SELECT status FROM community_notes WHERE id = ?')
    .get(cnDiverseId).status;
  assert.equal(dbStatus, 'needs_more_ratings');
});

// ============================================================================
// 4. Community Notes Permission Boundaries & Anonymous Read-Only Visibility
// ============================================================================

test('F21 Permissions: URL XSS check, author_response 403 boundary, DELETE 403 for post author vs 200 for CN author, and guest published-only view', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const postAuthor = await ctx.registerUser('perm_post_author');
  const cnAuthor = await ctx.registerUser('perm_cn_author');
  const bystander = await ctx.registerUser('perm_bystander');

  const noteRes = await ctx.post(
    '/api/notes',
    {
      title: 'Permissions Verification Note',
      content: 'Testing Community Notes permission boundaries.',
      tags: ['Systems'],
    },
    { headers: postAuthor.headers }
  );
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.body.note.id;

  // Reject unsafe sourceUrl protocols with 400
  for (const badUrl of ['javascript:alert(1)', 'JAVASCRIPT:void(0)', 'data:text/html,<script>alert(1)</script>', 'ftp://example.com/a']) {
    const badRes = await ctx.post(
      `/api/notes/${noteId}/community-notes`,
      { body: 'Unsafe source URL test payload.', sourceUrl: badUrl },
      { headers: cnAuthor.headers }
    );
    assert.equal(badRes.status, 400, `expected 400 for sourceUrl=${badUrl}`);
  }

  // Reader creates valid Community Note -> 201
  const createCn = await ctx.post(
    `/api/notes/${noteId}/community-notes`,
    {
      body: '补充依据：该结论仅适用于 Hopper SM90 架构，Ampere SM80 不支持 TMA 指令。',
      sourceUrl: 'https://docs.nvidia.com/cuda/hopper-tuning-guide/index.html',
    },
    { headers: cnAuthor.headers }
  );
  assert.equal(createCn.status, 201);
  const cnId = createCn.body.communityNote.id;

  // Also create a second Community Note that stays pending (needs_more_ratings) while we publish the first
  const createPendingCn = await ctx.post(
    `/api/notes/${noteId}/community-notes`,
    {
      body: '待评审勘误：需要更多跨圈层投票才能展示给游客。',
      sourceUrl: 'https://arxiv.org/abs/2309.06180',
    },
    { headers: bystander.headers }
  );
  assert.equal(createPendingCn.status, 201);
  const pendingCnId = createPendingCn.body.communityNote.id;

  // Promote cnId to published using two diverse voters
  const seededAuthors = ctx.db
    .prepare('SELECT id FROM users ORDER BY id ASC LIMIT 4')
    .all()
    .map((r) => Number(r.id));
  const vA = await ctx.registerUser('perm_voter_a');
  const vB = await ctx.registerUser('perm_voter_b');
  await ctx.post(`/api/users/${seededAuthors[0]}/follow`, {}, { headers: vA.headers });
  await ctx.post(`/api/users/${seededAuthors[2]}/follow`, {}, { headers: vB.headers });
  await ctx.post(`/api/community-notes/${cnId}/vote`, { helpful: true }, { headers: vA.headers });
  const publishVote = await ctx.post(`/api/community-notes/${cnId}/vote`, { helpful: true }, { headers: vB.headers });
  assert.equal(publishVote.status, 200);
  assert.equal(publishVote.body.communityNote.status, 'published');

  // Non-author (both CN author and bystander) attempting author_response -> 403; guest -> 401
  const guestRespond = await ctx.post(`/api/community-notes/${cnId}/respond`, { response: 'Guest attempt' });
  assert.equal(guestRespond.status, 401);

  const cnAuthorRespond = await ctx.post(
    `/api/community-notes/${cnId}/respond`,
    { response: 'CN author trying to impersonate post author' },
    { headers: cnAuthor.headers }
  );
  assert.equal(cnAuthorRespond.status, 403);

  const bystanderRespond = await ctx.post(
    `/api/community-notes/${cnId}/respond`,
    { response: 'Bystander response' },
    { headers: bystander.headers }
  );
  assert.equal(bystanderRespond.status, 403);

  // Original post author submits author_response -> 200
  const authorRespond = await ctx.post(
    `/api/community-notes/${cnId}/respond`,
    { response: '感谢核查！原文已补充说明仅针对 Hopper SM90 架构。' },
    { headers: postAuthor.headers }
  );
  assert.equal(authorRespond.status, 200);
  assert.equal(
    authorRespond.body.communityNote.authorResponse,
    '感谢核查！原文已补充说明仅针对 Hopper SM90 架构。'
  );

  // Anonymous guest sees ONLY published notes read-only (viewerVote: null, canRespond: false, canDelete: false)
  const guestList = await ctx.get(`/api/notes/${noteId}/community-notes`);
  assert.equal(guestList.status, 200);
  assert.equal(guestList.body.publishedCount, 1);
  assert.equal(guestList.body.pendingCount, 1);
  assert.equal(guestList.body.notes.length, 1, 'anonymous guest must ONLY see published community notes');
  assert.equal(guestList.body.notes[0].id, cnId);
  assert.equal(guestList.body.notes[0].status, 'published');
  assert.equal(guestList.body.notes[0].viewerVote, null);
  assert.equal(guestList.body.notes[0].canRespond, false);
  assert.equal(guestList.body.notes[0].canDelete, false);
  assert.equal(guestList.body.notes.some((n) => n.id === pendingCnId), false);

  // Also check GET /api/notes/:id embeds the exact same guest-safe published-only view
  const guestDetail = await ctx.get(`/api/notes/${noteId}`);
  assert.equal(guestDetail.status, 200);
  assert.equal(guestDetail.body.note.communityNotes.notes.length, 1);
  assert.equal(guestDetail.body.note.communityNotes.notes[0].id, cnId);
  assert.equal(guestDetail.body.note.communityNotes.notes[0].viewerVote, null);
  assert.equal(guestDetail.body.note.communityNotes.notes[0].canRespond, false);
  assert.equal(guestDetail.body.note.communityNotes.notes[0].canDelete, false);

  // Logged-in post author sees both notes with canRespond=true, canDelete=false on someone else's CN
  const authorView = await ctx.get(`/api/notes/${noteId}/community-notes`, { headers: postAuthor.headers });
  assert.equal(authorView.body.notes.length, 2);
  const cnForPostAuthor = authorView.body.notes.find((n) => n.id === cnId);
  assert.equal(cnForPostAuthor.canRespond, true);
  assert.equal(cnForPostAuthor.canDelete, false);

  // CRITICAL: Original post author MUST NOT be able to delete someone else's Community Note -> 403!
  const postAuthorDelete = await ctx.del(`/api/community-notes/${cnId}`, { headers: postAuthor.headers });
  assert.equal(
    postAuthorDelete.status,
    403,
    'original post author must receive 403 when trying to delete another user Community Note'
  );

  // Bystander also gets 403; guest gets 401
  const bystanderDelete = await ctx.del(`/api/community-notes/${cnId}`, { headers: bystander.headers });
  assert.equal(bystanderDelete.status, 403);
  const guestDelete = await ctx.del(`/api/community-notes/${cnId}`);
  assert.equal(guestDelete.status, 401);

  // Community Note's own author CAN delete -> 200
  const ownDelete = await ctx.del(`/api/community-notes/${cnId}`, { headers: cnAuthor.headers });
  assert.equal(ownDelete.status, 200);
  assert.equal(ownDelete.body.ok, true);
  assert.equal(ownDelete.body.id, cnId);

  // Confirm deleted from DB
  const remaining = ctx.db.prepare('SELECT id FROM community_notes WHERE id = ?').get(cnId);
  assert.equal(remaining, undefined);
});

// ============================================================================
// 5. Pre-Wave-4 64-Note DB Lossless Upgrade & Strict Idempotency
// ============================================================================

test('F21 Migration: pre-Wave-4 64-note DB upgrades losslessly to 65 notes + 2 Polls + 2 published Community Notes and is strictly idempotent', (t) => {
  const dir = makeTempDir('bn-wave4-mig-');
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Build an authentic pre-Wave-4 64-note DB with a custom legacy user 'kyrie' (bio = null)
  const prepDb = openDatabase(dbPath);
  try {
    seedCommunityCatalog(prepDb, { uploadsDir });
    // Remove Wave 4 note #65 and drop all Wave 4 tables to replicate pre-Wave-4 schema + 64-note state
    prepDb.exec(`
      DELETE FROM notes WHERE id > 64;
      DROP TABLE IF EXISTS community_note_votes;
      DROP TABLE IF EXISTS community_notes;
      DROP TABLE IF EXISTS note_poll_votes;
      DROP TABLE IF EXISTS note_poll_options;
      DROP TABLE IF EXISTS note_polls;
    `);
    prepDb
      .prepare("INSERT INTO users (username, password_hash, bio, created_at) VALUES ('kyrie', 'legacy_hash', NULL, '2026-10-01T00:00:00.000Z')")
      .run();
    ensureNotesFtsSynced(prepDb);
  } finally {
    prepDb.close();
  }

  // Snapshot all 64 pre-upgrade notes + user kyrie
  const snapDb = openDatabase(dbPath);
  let preNotes;
  let preKyrie;
  try {
    preNotes = snapDb
      .prepare(
        'SELECT id, author_id, author_username, title, content, summary, like_count, created_at, updated_at, thread_id, thread_position, quote_of_note_id FROM notes ORDER BY id ASC'
      )
      .all()
      .map((r) => ({ ...r }));
    preKyrie = {
      ...snapDb
        .prepare("SELECT id, username, password_hash, bio, created_at FROM users WHERE username = 'kyrie'")
        .get(),
    };
  } finally {
    snapDb.close();
  }
  assert.equal(preNotes.length, 64);
  assert.equal(preKyrie.bio, null);

  // Run Wave 4 openDatabase + seedCommunityCatalog + ensureNotesFtsSynced
  const db = openDatabase(dbPath);
  t.after(() => db.close());

  const firstUpgrade = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(firstUpgrade.seeded, true);
  assert.equal(firstUpgrade.inserted.notes, 1);
  ensureNotesFtsSynced(db);

  // All 64 existing notes preserved field-for-field; user kyrie untouched
  const postNotes64 = db
    .prepare(
      'SELECT id, author_id, author_username, title, content, summary, like_count, created_at, updated_at, thread_id, thread_position, quote_of_note_id FROM notes WHERE id <= 64 ORDER BY id ASC'
    )
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(postNotes64, preNotes);

  const postKyrie = {
    ...db
      .prepare("SELECT id, username, password_hash, bio, created_at FROM users WHERE username = 'kyrie'")
      .get(),
  };
  assert.deepEqual(postKyrie, preKyrie);

  // Verify Wave 4 additions: note #65 + 2 Polls + 8 options + 17 votes + 2 published Community Notes via real Bridging Consensus
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 65);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes_fts').get().c, 65);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_polls').get().c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_poll_options').get().c, 8);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_poll_votes').get().c, 17);

  const cns = db.prepare('SELECT id, note_id, status FROM community_notes ORDER BY id ASC').all();
  assert.equal(cns.length, 2);
  for (const cn of cns) {
    assert.equal(cn.status, 'published');
    const detail = getCommunityNotesForDetail(db, cn.note_id, null);
    const hydrated = detail.notes.find((n) => n.id === cn.id);
    assert.ok(hydrated, `expected published community note ${cn.id} visible to guest`);
    assert.ok(
      hydrated.bridgingScore >= BRIDGING_DEFAULTS.minBridgingScore,
      `expected real bridgingScore >= 0.5, got ${hydrated.bridgingScore}`
    );
    assert.ok(hydrated.helpfulCount >= BRIDGING_DEFAULTS.minHelpfulVotes);
  }

  // 2nd call strictly idempotent
  const secondUpgrade = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(secondUpgrade.seeded, false);
  assert.equal(secondUpgrade.inserted.notes, 0);
  assert.equal(secondUpgrade.inserted.polls, 0);
  assert.equal(secondUpgrade.inserted.communityNotes, 0);
  assert.deepEqual(seedIfEmpty(db, { uploadsDir }), { seeded: false });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 65);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_polls').get().c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM community_notes').get().c, 2);
});
