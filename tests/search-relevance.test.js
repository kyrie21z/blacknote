import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import {
  FIELD_WEIGHTS,
  escapeLike,
  normalizeQuery,
  tokenizeQuery,
  parseQuery,
  buildSqlLikeFilter,
  scoreNote,
  rankNotes,
} from '../src/search.js';

async function withApp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-search-'));
  const dbPath = path.join(dir, 'app.db');
  const publicDir = path.join(dir, 'public');
  const app = createApp({ dbPath, publicDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const get = async (urlPath) => {
    const res = await fetch(base + urlPath);
    const body = await res.json();
    return { status: res.status, body };
  };

  const post = async (urlPath, data, cookie = '') => {
    const headers = { 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + urlPath, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    });
    const setCookies = res.headers.getSetCookie();
    const body = await res.json();
    return { status: res.status, body, setCookies };
  };

  return { app, get, post };
}

async function createAuthorCookie(ctx, username = 'tester') {
  const reg = await ctx.post('/api/auth/register', { username, password: 'password123' });
  assert.equal(reg.status, 201);
  return reg.setCookies.map((c) => c.split(';')[0]).join('; ');
}

test('1. field weights strictly enforce title > tag > content even against keyword stuffing', () => {
  assert.ok(FIELD_WEIGHTS.title > FIELD_WEIGHTS.tags);
  assert.ok(FIELD_WEIGHTS.tags > FIELD_WEIGHTS.content);

  const notes = [
    {
      id: 1,
      title: 'General Overview',
      tags: ['Systems'],
      content: 'vector '.repeat(200),
      like_count: 999,
      created_at: '2026-12-30T00:00:00.000Z',
    },
    {
      id: 2,
      title: 'Storage Notes',
      tags: ['Vector'],
      content: 'unmatched body text',
      like_count: 100,
      created_at: '2026-12-20T00:00:00.000Z',
    },
    {
      id: 3,
      title: 'Intro to Vector Databases',
      tags: ['Database'],
      content: 'unmatched body text',
      like_count: 1,
      created_at: '2026-10-01T00:00:00.000Z',
    },
  ];

  const ranked = rankNotes(notes, 'vector');
  assert.deepEqual(
    ranked.map((r) => r.note.id),
    [3, 2, 1]
  );
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(ranked[1].score > ranked[2].score);
});

test('1b. prefix match field weights also enforce title > tag > content', () => {
  const notes = [
    { id: 1, title: 'Other', tags: ['Other'], content: 'transformer '.repeat(50), like_count: 10, created_at: '2026-01-01T00:00:00.000Z' },
    { id: 2, title: 'Other', tags: ['Transformer'], content: 'none', like_count: 10, created_at: '2026-01-01T00:00:00.000Z' },
    { id: 3, title: 'Learn Transformer', tags: ['Other'], content: 'none', like_count: 10, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const ranked = rankNotes(notes, 'trans');
  assert.deepEqual(ranked.map((r) => r.note.id), [3, 2, 1]);
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(ranked[1].score > ranked[2].score);
});

test('2. multi-term coverage ranks full-coverage notes strictly ahead of partial matches', () => {
  const notes = [
    { id: 1, title: 'LLM Guide', tags: ['Papers'], content: 'Only mentions the first term.', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Memory Accounting', tags: ['LLM'], content: 'Detailed 显存 optimization tips.', like_count: 5, created_at: '2026-01-01T00:00:00.000Z' },
    { id: 3, title: 'Random', tags: ['Misc'], content: 'Mentions LLM and 显存 in body.', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];

  const ranked = rankNotes(notes, 'LLM 显存');
  assert.deepEqual(ranked.map((r) => r.note.id), [2, 3, 1]);
  assert.equal(ranked[0].matchedTerms, 2);
  assert.equal(ranked[1].matchedTerms, 2);
  assert.equal(ranked[2].matchedTerms, 1);
  assert.ok(ranked[1].score > ranked[2].score);
});

test('2b. 3-term query ranks 3/3 content coverage above 2/3 title coverage', () => {
  const notes = [
    { id: 1, title: 'alpha beta', tags: ['Misc'], content: 'only two terms', like_count: 99, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Unrelated', tags: ['Misc'], content: 'alpha and beta and gamma all present', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const ranked = rankNotes(notes, 'alpha beta gamma');
  assert.deepEqual(ranked.map((r) => r.note.id), [2, 1]);
});

test('3. exact phrase match strictly outranks scattered occurrences in title and content', () => {
  const titleNotes = [
    { id: 1, title: '显存账本与 KV-Cache 优化', tags: ['LLM'], content: 'none', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'KV-Cache 显存账本解析', tags: ['LLM'], content: 'none', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const titleRanked = rankNotes(titleNotes, 'KV-Cache 显存');
  assert.deepEqual(titleRanked.map((r) => r.note.id), [2, 1]);
  assert.equal(titleRanked[0].exactPhraseField, 'title');
  assert.equal(titleRanked[1].exactPhraseField, null);

  const contentNotes = [
    { id: 1, title: 'Dist', tags: ['Distributed'], content: 'Use Ring topology. Later do AllReduce.', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Dist', tags: ['Distributed'], content: 'Implement Ring AllReduce step by step.', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const contentRanked = rankNotes(contentNotes, 'Ring AllReduce');
  assert.deepEqual(contentRanked.map((r) => r.note.id), [2, 1]);
  assert.equal(contentRanked[0].exactPhraseField, 'content');
  assert.equal(contentRanked[1].exactPhraseField, null);

  const selfAttentionNotes = [
    { id: 1, title: 'Paper', tags: ['LLM'], content: 'self model with global attention layer', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Paper', tags: ['LLM'], content: 'scaled self  attention computation', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const selfAttentionRanked = rankNotes(selfAttentionNotes, 'self attention');
  assert.deepEqual(selfAttentionRanked.map((r) => r.note.id), [2, 1]);
  assert.equal(selfAttentionRanked[0].exactPhraseField, 'content');

  // Exact phrase boundary prevents false phrase match inside larger ASCII words.
  const boundaryNote = { id: 1, title: 'Note', tags: [], content: 'spring allreducer algorithm', like_count: 0, created_at: '2026-01-01T00:00:00.000Z' };
  const boundaryScore = scoreNote(boundaryNote, 'ring allreduce');
  assert.equal(boundaryScore.exactPhraseField, null);
});

test('4. prefix matching handles word start, hyphen, camelCase, exact tag preference, and CJK title start', () => {
  // Exact tag 'KV' outranks prefix tag 'KV-Cache'.
  const kvNotes = [
    { id: 1, title: 'Note A', tags: ['KV-Cache'], content: 'none', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Note B', tags: ['KV'], content: 'none', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(rankNotes(kvNotes, 'kv').map((r) => r.note.id), [2, 1]);

  // Prefix 'trans' ranks word-prefix 'Transformer' above mid-word substring 'retrans'.
  const transNotes = [
    { id: 1, title: 'retrans protocol', tags: [], content: 'none', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Transformer guide', tags: [], content: 'none', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(rankNotes(transNotes, 'trans').map((r) => r.note.id), [2, 1]);

  // CamelCase prefix 'dyn' matches 'TorchDynamo'.
  const dynNotes = [
    { id: 1, title: 'TorchDynamo internals', tags: [], content: 'none', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const dynRanked = rankNotes(dynNotes, 'dyn');
  assert.equal(dynRanked.length, 1);
  assert.ok(dynRanked[0].score > FIELD_WEIGHTS.title * 0.5);

  // CJK title prefix ranks above mid-title match.
  const cjkNotes = [
    { id: 1, title: '常见算法中的动态问题', tags: ['Algorithms'], content: 'none', like_count: 50, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: '动态规划与单调栈', tags: ['Algorithms'], content: 'none', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(rankNotes(cjkNotes, '动态').map((r) => r.note.id), [2, 1]);

  // Standalone word 'attention' in title beats camelCase 'PagedAttention' in title.
  const attnNotes = [
    { id: 1, title: 'PagedAttention Guide', tags: [], content: 'none', like_count: 99, created_at: '2026-12-01T00:00:00.000Z' },
    { id: 2, title: 'Attention Guide', tags: [], content: 'none', like_count: 1, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(rankNotes(attnNotes, 'attention').map((r) => r.note.id), [2, 1]);
});

test('5. bilingual unspaced queries, deduplication, and defensive edge-case inputs', () => {
  assert.deepEqual(tokenizeQuery('Transformer注意力'), ['transformer', '注意力']);
  assert.deepEqual(tokenizeQuery('KV-Cache\u3000显存'), ['kv-cache', '显存']);
  assert.deepEqual(tokenizeQuery('LLM llm  LLM 显存'), ['llm', '显存']);
  assert.deepEqual(tokenizeQuery('C++ (foo) [bar] % _ \\'), ['c++', '(foo)', '[bar]', '%', '_', '\\']);

  // Defensive non-string / empty / NaN / nested inputs.
  for (const bad of [null, undefined, NaN, 123, {}, [], '', '   \t\n\u3000  ']) {
    assert.equal(normalizeQuery(bad), '');
    assert.deepEqual(tokenizeQuery(bad), []);
    assert.deepEqual(parseQuery(bad), { raw: '', phrase: '', tokens: [] });
  }
  assert.equal(escapeLike(null), '');
  assert.equal(escapeLike(undefined), '');
  assert.equal(escapeLike('100%_\\test'), '100\\%\\_\\\\test');

  // Prototype keys do not pollute or crash scoring.
  const protoScore = scoreNote(
    { id: 1, title: 'constructor __proto__ toString', tags: ['hasOwnProperty'], content: 'valueOf' },
    '__proto__ constructor toString'
  );
  assert.equal(protoScore.matched, true);
  assert.equal(protoScore.matchedTerms, 3);

  // Malformed note objects and non-string tag items are handled safely.
  assert.equal(scoreNote(null, 'llm').matched, false);
  assert.equal(scoreNote(undefined, 'llm').matched, false);
  const partialNote = scoreNote(
    { id: 1, title: 42, content: null, tags: [null, 123, '   ', 'LLM'] },
    'llm'
  );
  assert.equal(partialNote.matched, true);
  assert.deepEqual(partialNote.fieldsMatched, ['tags']);

  // Turkish dotted I changes length on lowercase; scoring must not crash or misread bounds.
  const turkishScore = scoreNote(
    { id: 1, title: 'İSTANBUL Transformer', tags: [], content: 'İzmir attention' },
    'transformer'
  );
  assert.equal(turkishScore.matched, true);

  // Non-ASCII accented characters disable ASCII-only SQL LIKE pre-filtering so JS handles Unicode case folding.
  assert.equal(buildSqlLikeFilter(['café']).canPreFilter, false);
  assert.equal(buildSqlLikeFilter(['transformer', '注意力']).canPreFilter, true);

  // Oversized query is capped cleanly without throwing.
  const hugeQuery = Array.from({ length: 200 }, (_, i) => `term${i}`).join(' ');
  const parsedHuge = parseQuery(hugeQuery);
  assert.equal(parsedHuge.tokens.length, 64);

  // Invalid / NaN sort fields in rankNotes remain total-ordered and crash-free.
  const weirdNotes = [
    null,
    undefined,
    { id: NaN, title: 'alpha', tags: [], content: '', like_count: NaN, created_at: null },
    { id: 2, title: 'alpha', tags: [], content: '', like_count: 5, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(rankNotes(weirdNotes, 'alpha').map((r) => r.note.id), [2, NaN]);
  assert.deepEqual(rankNotes(null, 'alpha'), []);
});

test('6. tie-breaker is strictly deterministic: like_count DESC, created_at DESC, id DESC', () => {
  const notes = [
    { id: 1, title: 'Exact', tags: [], content: 'body', like_count: 10, created_at: '2026-10-01T00:00:00.000Z' },
    { id: 2, title: 'Exact', tags: [], content: 'body', like_count: 20, created_at: '2026-09-01T00:00:00.000Z' },
    { id: 3, title: 'Exact', tags: [], content: 'body', like_count: 10, created_at: '2026-11-01T00:00:00.000Z' },
    { id: 4, title: 'Exact', tags: [], content: 'body', like_count: 10, created_at: '2026-11-01T00:00:00.000Z' },
  ];
  for (let i = 0; i < 5; i += 1) {
    const ranked = rankNotes(notes, 'exact');
    assert.deepEqual(ranked.map((r) => r.note.id), [2, 4, 3, 1]);
  }

  // Symmetric multi-term score equality still resolves via tie-breaker.
  const symmetric = [
    { id: 10, title: 'foo', tags: [], content: 'bar', likeCount: 3, createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 20, title: 'bar', tags: [], content: 'foo', likeCount: 8, createdAt: '2026-01-01T00:00:00.000Z' },
  ];
  const symRanked = rankNotes(symmetric, 'foo bar');
  assert.equal(symRanked[0].score, symRanked[1].score);
  assert.deepEqual(symRanked.map((r) => r.note.id), [20, 10]);
});

test('7-9. HTTP API integration: controlled 6-note matrix, fallback, wildcards, regex chars, unicode, and backwards compatibility', async (t) => {
  const ctx = await withApp(t);
  // Isolate the exact original 6-note benchmark matrix for deterministic MRR=1.0 and exact-set checks.
  ctx.app.db.prepare('DELETE FROM notes WHERE id > 6').run();

  // Empty & whitespace queries with sort=relevant fall back deterministically to latest order.
  const emptyRel = await ctx.get('/api/notes?sort=relevant&q=');
  assert.equal(emptyRel.status, 200);
  assert.deepEqual(Object.keys(emptyRel.body).sort(), ['notes', 'q', 'sort', 'tag', 'total']);
  assert.equal(emptyRel.body.sort, 'relevant');
  assert.equal(emptyRel.body.q, '');
  assert.equal(emptyRel.body.total, 6);
  assert.deepEqual(emptyRel.body.notes.map((n) => n.id), [6, 5, 4, 3, 2, 1]);

  const wsRel = await ctx.get('/api/notes?sort=%20RELEVANT%20&q=%20%20%09%20');
  assert.equal(wsRel.body.sort, 'relevant');
  assert.equal(wsRel.body.q, '');
  assert.deepEqual(wsRel.body.notes.map((n) => n.id), [6, 5, 4, 3, 2, 1]);

  // Real bilingual seed query matrix.
  const seedCases = [
    { q: 'LLM 显存', expectFirst: 2, expectIds: [2, 6, 1] },
    { q: 'epoll 高并发', expectFirst: 3 },
    { q: 'Transformer 注意力', expectFirst: 1 },
    { q: 'Transformer注意力', expectFirst: 1 },
    { q: 'KV-Cache 显存', expectFirst: 2 },
    { q: 'Ring AllReduce', expectFirst: 6 },
    { q: '自注意力', expectFirst: 1 },
    { q: 'trans', expectFirst: 1 },
    { q: 'epol', expectFirst: 3 },
    { q: 'ep', expectFirst: 3 },
    { q: 'pyt', expectFirst: 5, expectIds: [5, 1, 2, 4, 6] },
    { q: 'pyto', expectFirst: 5, expectIds: [5, 1] },
    { q: 'dist', expectFirst: 6 },
    { q: 'dyn', expectFirst: 5 },
    { q: 'kv', expectFirst: 2 },
    { q: 'transformer 注意力', expectFirst: 1 },
    { q: 'kv-cache 显存', expectFirst: 2 },
    { q: 'ALLREDUCE 通信', expectFirst: 6 },
    { q: 'PYTORCH 编译', expectFirst: 5 },
    { q: 'LLM', expectFirst: 1, expectIds: [1, 2, 6] },
    { q: 'C++', expectFirst: 5, expectIds: [5] },
  ];

  let reciprocalRankSum = 0;
  for (const sc of seedCases) {
    const res = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent(sc.q)}`);
    assert.equal(res.status, 200, sc.q);
    assert.equal(res.body.sort, 'relevant', sc.q);
    assert.equal(res.body.q, sc.q, sc.q);
    const ids = res.body.notes.map((n) => n.id);
    const rank = ids.indexOf(sc.expectFirst);
    assert.notEqual(rank, -1, `Query "${sc.q}" missing expected id ${sc.expectFirst} in [${ids}]`);
    reciprocalRankSum += 1 / (rank + 1);
    assert.equal(ids[0], sc.expectFirst, `Query "${sc.q}" got ${ids}`);
    if (sc.expectIds) {
      assert.deepEqual(
        ids,
        sc.expectIds,
        `Query "${sc.q}" expected exact order ${sc.expectIds}`
      );
    }
  }
  const mrr = reciprocalRankSum / seedCases.length;
  assert.equal(mrr, 1, `Expected MRR 1.0 across ${seedCases.length} bilingual seed queries, got ${mrr}`);

  // Repeated request stability for tie-broken query.
  const run1 = (await ctx.get('/api/notes?sort=relevant&q=LLM')).body.notes.map((n) => n.id);
  const run2 = (await ctx.get('/api/notes?sort=relevant&q=LLM')).body.notes.map((n) => n.id);
  assert.deepEqual(run1, [1, 2, 6]);
  assert.deepEqual(run1, run2);

  // Tag intersection with sort=relevant.
  const tagIntersect = await ctx.get(`/api/notes?sort=relevant&tag=llm&q=${encodeURIComponent('显存')}`);
  assert.equal(tagIntersect.body.tag, 'llm');
  assert.equal(tagIntersect.body.sort, 'relevant');
  assert.deepEqual(tagIntersect.body.notes.map((n) => n.id), [2, 6]);

  const tagEmpty = await ctx.get(`/api/notes?sort=relevant&tag=Algorithms&q=${encodeURIComponent('epoll')}`);
  assert.deepEqual(tagEmpty.body, { notes: [], total: 0, sort: 'relevant', tag: 'Algorithms', q: 'epoll' });

  // Wildcards, regex specials, and missing queries return safely with 0 matches.
  const noMatchQueries = ['%', '\\', '不存在的词xyz', '(foo)', '[bar]', 'a.*b', '__proto__'];
  for (const q of noMatchQueries) {
    const res = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent(q)}`);
    assert.equal(res.status, 200, q);
    assert.deepEqual(res.body, { notes: [], total: 0, sort: 'relevant', tag: '', q }, q);
  }

  // SQL injection payloads are strictly parameterized (never executed as SQL).
  const sqliOr = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent("' OR 1=1 --")}`);
  assert.equal(sqliOr.status, 200);
  assert.equal(sqliOr.body.notes.some((n) => n.id === 2), false);

  const sqliDrop = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent("'; DROP TABLE notes; --")}`);
  assert.equal(sqliDrop.status, 200);
  assert.deepEqual(sqliDrop.body.notes.map((n) => n.id), [5]); // literal 'table' inside docs/stable URL
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 6);

  const sqliTag = await ctx.get(`/api/notes?sort=relevant&tag=${encodeURIComponent("' OR '1'='1")}&q=LLM`);
  assert.equal(sqliTag.status, 200);
  assert.equal(sqliTag.body.total, 0);

  // Add synthetic notes containing literal '_', '%', '\', '(foo)', '[bar]', and accented Unicode.
  const cookie = await createAuthorCookie(ctx, 'edge_user');
  const specialNote = await ctx.post(
    '/api/notes',
    {
      title: 'Literal Specials',
      content: 'Contains 100% accuracy, path C:\\temp, expr (foo), index [bar], and Café.',
      tags: ['Systems'],
    },
    cookie
  );
  assert.equal(specialNote.status, 201);
  const specialId = specialNote.body.note.id;

  const pct = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('%')}`);
  assert.deepEqual(pct.body.notes.map((n) => n.id), [specialId]);

  const slash = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('\\')}`);
  assert.deepEqual(slash.body.notes.map((n) => n.id), [specialId]);

  const paren = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('(foo)')}`);
  assert.deepEqual(paren.body.notes.map((n) => n.id), [specialId]);

  const bracket = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('[bar]')}`);
  assert.deepEqual(bracket.body.notes.map((n) => n.id), [specialId]);

  // Underscore must NOT match the note without literal '_'.
  const under = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('_')}`);
  assert.equal(under.body.notes.some((n) => n.id === specialId), false);
  assert.equal(under.body.total, 6);

  // Additional literal '_', escaped wildcards, compound sequence, and padded wildcard queries.
  const abNote = await ctx.post(
    '/api/notes',
    { title: 'Pair', content: 'literal a_b value', tags: ['Systems'] },
    cookie
  );
  const axbNote = await ctx.post(
    '/api/notes',
    { title: 'Decoy', content: 'axb and 100x_ok', tags: ['Systems'] },
    cookie
  );
  const escPctNote = await ctx.post(
    '/api/notes',
    { title: 'EscPct', content: 'token \\% here', tags: ['Systems'] },
    cookie
  );
  const escUnderNote = await ctx.post(
    '/api/notes',
    { title: 'EscUnder', content: 'token \\_ here', tags: ['Systems'] },
    cookie
  );
  const escSlashNote = await ctx.post(
    '/api/notes',
    { title: 'EscSlash', content: 'token \\\\ here', tags: ['Systems'] },
    cookie
  );
  const compoundNote = await ctx.post(
    '/api/notes',
    { title: 'Compound', content: 'exact 100%_\\ok marker', tags: ['Systems'] },
    cookie
  );
  const abId = abNote.body.note.id;
  const axbId = axbNote.body.note.id;
  const escPctId = escPctNote.body.note.id;
  const escUnderId = escUnderNote.body.note.id;
  const escSlashId = escSlashNote.body.note.id;
  const compoundId = compoundNote.body.note.id;

  const expectIds = async (q, expected) => {
    const res = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent(q)}`);
    assert.equal(res.status, 200, q);
    assert.equal(res.body.q, q.trim(), q);
    assert.deepEqual(
      res.body.notes.map((n) => n.id).sort((a, b) => a - b),
      [...expected].sort((a, b) => a - b),
      q
    );
  };

  await expectIds('a_b', [abId]);
  await expectIds('\\%', [escPctId]);
  await expectIds('\\_', [escUnderId]);
  await expectIds('\\\\', [escSlashId]);
  await expectIds('100%_\\ok', [compoundId]);
  await expectIds('  %  ', [specialId, escPctId, compoundId]);
  await expectIds('  a_b  ', [abId]);
  await expectIds('  \\  ', [specialId, escPctId, escUnderId, escSlashId, compoundId]);

  const paddedUnder = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('  _  ')}`);
  assert.equal(paddedUnder.status, 200);
  assert.equal(paddedUnder.body.q, '_');
  const paddedUnderIds = paddedUnder.body.notes.map((n) => n.id);
  for (const id of [abId, axbId, escUnderId, compoundId]) {
    assert.equal(paddedUnderIds.includes(id), true);
  }
  assert.equal(paddedUnderIds.includes(specialId), false);
  assert.equal(paddedUnderIds.includes(escPctId), false);

  // Unicode NFC & case-insensitive match across SQLite -> JS ranking.
  const cafe = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('café')}`);
  assert.deepEqual(cafe.body.notes.map((n) => n.id), [specialId]);

  // Combining accent NFD query matches NFC 'Café'.
  const nfdCafe = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('cafe\u0301')}`);
  assert.deepEqual(nfdCafe.body.notes.map((n) => n.id), [specialId]);

  // Non-relevant sorts preserve exact backwards-compatible behavior and response shape.
  const latest = await ctx.get('/api/notes?sort=latest');
  assert.equal(latest.body.sort, 'latest');
  assert.equal(latest.body.notes[0].id, compoundId);

  const popular = await ctx.get('/api/notes?sort=popular');
  assert.equal(popular.body.sort, 'popular');
  assert.deepEqual(
    popular.body.notes.map((n) => n.id),
    [1, 3, 2, 4, 5, 6, compoundId, escSlashId, escUnderId, escPctId, axbId, abId, specialId]
  );

  const unknown = await ctx.get('/api/notes?sort=relevance');
  assert.equal(unknown.body.sort, 'latest');
  assert.deepEqual(unknown.body.notes.map((n) => n.id), latest.body.notes.map((n) => n.id));
});

test('10. HTTP API integration on full 65-note seeded catalog: fallback, bilingual relevance MRR, tag intersection, SQLi & unicode', async (t) => {
  const ctx = await withApp(t);

  // Empty & whitespace queries with sort=relevant fall back to latest order over all 65 notes.
  const latest = await ctx.get('/api/notes?sort=latest');
  const emptyRel = await ctx.get('/api/notes?sort=relevant&q=');
  assert.equal(emptyRel.status, 200);
  assert.deepEqual(Object.keys(emptyRel.body).sort(), ['notes', 'q', 'sort', 'tag', 'total']);
  assert.equal(emptyRel.body.sort, 'relevant');
  assert.equal(emptyRel.body.q, '');
  assert.equal(emptyRel.body.total, 65);
  assert.equal(emptyRel.body.notes.length, 20);
  assert.deepEqual(
    emptyRel.body.notes.map((n) => n.id),
    latest.body.notes.map((n) => n.id)
  );

  // Full 54-note bilingual relevance matrix (both original and expanded CS·AI topics).
  const catalogCases = [
    { q: 'epoll 高并发', expectFirst: 3 },
    { q: 'Transformer 注意力', expectFirst: 1 },
    { q: 'KV-Cache 显存', expectFirst: 2 },
    { q: 'Ring AllReduce', expectFirst: 6 },
    { q: 'FlashAttention', expectFirst: 7 },
    { q: 'PagedAttention', expectFirst: 8 },
    { q: 'Raft', expectFirst: 10 },
    { q: 'DeepSeek MLA', expectFirst: 13 },
    { q: 'eBPF', expectFirst: 17 },
    { q: 'Triton', expectFirst: 23 },
  ];

  let rrSum = 0;
  for (const sc of catalogCases) {
    const res = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent(sc.q)}`);
    assert.equal(res.status, 200, sc.q);
    const ids = res.body.notes.map((n) => n.id);
    const rank = ids.indexOf(sc.expectFirst);
    assert.notEqual(rank, -1, `Query "${sc.q}" missing expected id ${sc.expectFirst} in [${ids}]`);
    rrSum += 1 / (rank + 1);
    assert.equal(ids[0], sc.expectFirst, `Query "${sc.q}" got [${ids.slice(0, 5)}]`);
  }
  assert.equal(rrSum / catalogCases.length, 1);

  // Deterministic tie-breaking stability on repeated multi-hit queries.
  const run1 = (await ctx.get('/api/notes?sort=relevant&q=LLM')).body.notes.map((n) => n.id);
  const run2 = (await ctx.get('/api/notes?sort=relevant&q=LLM')).body.notes.map((n) => n.id);
  assert.equal(run1.length, 20);
  assert.deepEqual(run1, run2);

  // Tag intersection with sort=relevant on 54-note catalog.
  const tagIntersect = await ctx.get(`/api/notes?sort=relevant&tag=llm&q=${encodeURIComponent('显存')}`);
  assert.equal(tagIntersect.status, 200);
  assert.ok(tagIntersect.body.total >= 2);
  assert.ok(tagIntersect.body.notes.every((n) => n.tags.some((tag) => tag.toLowerCase() === 'llm')));
  assert.ok(tagIntersect.body.notes.some((n) => n.id === 2));

  const tagEmpty = await ctx.get(`/api/notes?sort=relevant&tag=Algorithms&q=${encodeURIComponent('epoll')}`);
  assert.deepEqual(tagEmpty.body, { notes: [], total: 0, sort: 'relevant', tag: 'Algorithms', q: 'epoll' });

  // SQLi safety at 65-note scale.
  const sqliDrop = await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent("'; DROP TABLE notes; --")}`);
  assert.equal(sqliDrop.status, 200);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 65);

  // Regex/special tokens & NFC/NFD Unicode search on 54-note catalog.
  const cookie = await createAuthorCookie(ctx, 'catalog_edge_user');
  const specialNote = await ctx.post(
    '/api/notes',
    {
      title: 'Catalog Literal Specials',
      content: 'Unique marker expr (foo), index [bar], and Café.',
      tags: ['Systems'],
    },
    cookie
  );
  assert.equal(specialNote.status, 201);
  const specialId = specialNote.body.note.id;

  assert.deepEqual(
    (await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('(foo)')}`)).body.notes.map((n) => n.id),
    [specialId]
  );
  assert.deepEqual(
    (await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('[bar]')}`)).body.notes.map((n) => n.id),
    [specialId]
  );
  assert.deepEqual(
    (await ctx.get(`/api/notes?sort=relevant&q=${encodeURIComponent('cafe\u0301')}`)).body.notes.map((n) => n.id),
    [specialId]
  );
});
