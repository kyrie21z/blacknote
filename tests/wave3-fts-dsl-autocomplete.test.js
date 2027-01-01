import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import {
  parseSearchDsl,
  ensureNotesFtsSynced,
  queryFts5Candidates,
  buildSafeFts5Query,
} from '../src/search.js';
import {
  renderMarkdown,
  extractPlainSummary,
  escapeHtml,
  estimateReadingTime,
  formatReadingTime,
  normalizeCodeLanguage,
  highlightCodeHtml,
  createHeadingSlug,
} from '../src/markdown.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const HTML_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
const APP_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public/styles.css'), 'utf8');

function makeTempDir(prefix = 'bn-wave3-f20-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestApp(t, options = {}) {
  const dir = makeTempDir('bn-wave3-f20-app-');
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
// 1. SQLite FTS5 + BM25 Hybrid Search Tests
// ============================================================================

test('F20 FTS5: startup ensureNotesFtsSynced indexes all 65 notes and CRUD keeps notes_fts strictly in sync with zero ghost hits', async (t) => {
  const ctx = await startTestApp(t, { memory: true });

  // Startup already seeded 65 notes and synced notes_fts
  const notesCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  const ftsCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM notes_fts').get().c;
  assert.equal(notesCount, 65);
  assert.equal(ftsCount, 65);

  // Calling ensureNotesFtsSynced again is a no-op
  const resync = ensureNotesFtsSynced(ctx.db);
  assert.equal(resync.rebuilt, false);
  assert.equal(resync.count, 65);

  // Create note -> indexed in notes_fts immediately
  const author = await ctx.registerUser('fts_crud_author');
  const tokenCreate = 'zxqFtsUniqueAlpha991';
  const tokenUpdated = 'zxqFtsUniqueBeta882';
  const created = await ctx.post('/api/notes', {
    title: `Intro ${tokenCreate}`,
    content: `Body covering ${tokenCreate} internals`,
    tags: ['Systems'],
  }, { headers: author.headers });
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM notes_fts').get().c, 66);
  const hitAfterCreate = await ctx.get(`/api/notes?q=${encodeURIComponent(tokenCreate)}&sort=relevant`);
  assert.equal(hitAfterCreate.status, 200);
  assert.deepEqual(hitAfterCreate.body.notes.map((n) => n.id), [noteId]);

  // Edit note -> new token searchable, old token produces ZERO ghost hits in both API & notes_fts
  const updated = await ctx.put(`/api/notes/${noteId}`, {
    title: `Revised ${tokenUpdated}`,
    content: `Updated body with ${tokenUpdated} only`,
    tags: ['Compiler'],
  }, { headers: author.headers });
  assert.equal(updated.status, 200);

  const hitOldAfterEdit = await ctx.get(`/api/notes?q=${encodeURIComponent(tokenCreate)}&sort=relevant`);
  assert.equal(hitOldAfterEdit.status, 200);
  assert.equal(hitOldAfterEdit.body.notes.length, 0, 'old token must not ghost-hit after edit');
  assert.equal(queryFts5Candidates(ctx.db, tokenCreate).size, 0, 'notes_fts must not retain old token after edit');

  const hitNewAfterEdit = await ctx.get(`/api/notes?q=${encodeURIComponent(tokenUpdated)}&sort=relevant`);
  assert.equal(hitNewAfterEdit.status, 200);
  assert.deepEqual(hitNewAfterEdit.body.notes.map((n) => n.id), [noteId]);

  // Delete note -> removed from notes_fts with ZERO ghost hits
  const deleted = await ctx.del(`/api/notes/${noteId}`, { headers: author.headers });
  assert.equal(deleted.status, 200);

  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM notes_fts').get().c, 65);
  assert.equal(queryFts5Candidates(ctx.db, tokenUpdated).size, 0, 'notes_fts must not retain deleted note');
  const hitAfterDelete = await ctx.get(`/api/notes?q=${encodeURIComponent(tokenUpdated)}&sort=relevant`);
  assert.equal(hitAfterDelete.status, 200);
  assert.equal(hitAfterDelete.body.notes.length, 0);
});

test('F20 BM25: bm25(notes_fts, 12.0, 6.0, 2.0) ranks Title > Tag > Content', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const author = await ctx.registerUser('bm25_rank_author');
  const kw = 'QuasarKernel77';

  // Insert in reverse priority order so recency/id cannot accidentally help Title win
  const contentNote = await ctx.post('/api/notes', {
    title: 'General Systems Overview',
    content: `Detailed appendix mentioning ${kw} once in the prose.`,
    tags: ['Systems'],
  }, { headers: author.headers });
  assert.equal(contentNote.status, 201);

  const tagNote = await ctx.post('/api/notes', {
    title: 'Memory Hierarchy Notes',
    content: 'Discusses cache lines and associativity without naming the keyword in prose.',
    tags: [kw],
  }, { headers: author.headers });
  assert.equal(tagNote.status, 201);

  const titleNote = await ctx.post('/api/notes', {
    title: `${kw} Architecture Deep Dive`,
    content: 'Benchmarking throughput and scheduling behavior across nodes.',
    tags: ['Distributed'],
  }, { headers: author.headers });
  assert.equal(titleNote.status, 201);

  const titleId = titleNote.body.note.id;
  const tagId = tagNote.body.note.id;
  const contentId = contentNote.body.note.id;

  // Verify raw SQLite BM25 scores (more negative = stronger rank in SQLite FTS5)
  const rawBm25 = queryFts5Candidates(ctx.db, kw);
  assert.ok(rawBm25.has(titleId) && rawBm25.has(tagId) && rawBm25.has(contentId), 'all 3 notes must hit FTS5');
  assert.ok(rawBm25.get(titleId) > rawBm25.get(tagId), `title bm25 (${rawBm25.get(titleId)}) should beat tag (${rawBm25.get(tagId)})`);
  assert.ok(rawBm25.get(tagId) > rawBm25.get(contentId), `tag bm25 (${rawBm25.get(tagId)}) should beat content (${rawBm25.get(contentId)})`);

  // Verify REST API relevance ordering strictly returns [Title, Tag, Content]
  const res = await ctx.get(`/api/notes?q=${encodeURIComponent(kw)}&sort=relevant`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.notes.map((n) => n.id), [titleId, tagId, contentId]);
});

test('F20 CJK & Code-Symbol Precision: CJK bigram/LIKE hybrid recall and exact code symbols rank decisively #1', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const author = await ctx.registerUser('cjk_code_author');

  // CJK hybrid recall test
  const cjkNote = await ctx.post('/api/notes', {
    title: '稀疏注意力推理显存优化实践',
    content: '本文剖析前缀缓存复用与页式键值显存碎片治理，结合异步预取降低首字延迟。',
    tags: ['LLM'],
  }, { headers: author.headers });
  assert.equal(cjkNote.status, 201);
  const cjkId = cjkNote.body.note.id;

  // Exact Chinese substring recall
  const cjkExact = await ctx.get(`/api/notes?q=${encodeURIComponent('页式键值显存')}&sort=relevant`);
  assert.equal(cjkExact.status, 200);
  assert.equal(cjkExact.body.notes[0]?.id, cjkId);

  // CJK bigram hybrid recall (query combines non-contiguous bigrams from the note)
  const cjkBigram = await ctx.get(`/api/notes?q=${encodeURIComponent('显存碎片异步预取')}&sort=relevant`);
  assert.equal(cjkBigram.status, 200);
  assert.ok(cjkBigram.body.notes.some((n) => n.id === cjkId), 'expected CJK bigram hybrid recall to surface note');

  // Code-symbol exact precision tests: std::move, __shfl_down_sync, torch.compile, useEffect
  const codeCases = [
    {
      symbol: 'std::move',
      distractorTitle: 'Standard Move Semantics Intro',
      distractorBody: 'Comparing std library containers and how values move across scopes.',
      exactTitle: 'Zero-Copy Buffers with std::move',
      exactBody: 'Using `std::move` safely avoids redundant heap copies in hot paths.',
    },
    {
      symbol: '__shfl_down_sync',
      distractorTitle: 'Warp Shuffle Reduction Overview',
      distractorBody: 'Sync primitives shuffle lane values down inside CUDA warps.',
      exactTitle: 'Warp Reduction via __shfl_down_sync',
      exactBody: '```cuda\nval += __shfl_down_sync(0xffffffff, val, offset);\n```',
    },
    {
      symbol: 'torch.compile',
      distractorTitle: 'Torch Graph Compile Notes',
      distractorBody: 'How torch traces graphs before compile backends fuse kernels.',
      exactTitle: 'Inductor Guards in torch.compile',
      exactBody: 'Enable `torch.compile(model, fullgraph=True)` to catch graph breaks.',
    },
    {
      symbol: 'useEffect',
      distractorTitle: 'State Effect Hooks Guide',
      distractorBody: 'When to use side effect cleanup handlers in UI components.',
      exactTitle: 'Avoiding Stale Closures in useEffect',
      exactBody: 'Always return an AbortController cleanup function inside `useEffect`.',
    },
  ];

  for (const tc of codeCases) {
    // Insert distractor first with extra content mentions, then exact symbol note
    const distRes = await ctx.post('/api/notes', {
      title: tc.distractorTitle,
      content: tc.distractorBody,
      tags: ['Systems'],
    }, { headers: author.headers });
    assert.equal(distRes.status, 201);

    const exactRes = await ctx.post('/api/notes', {
      title: tc.exactTitle,
      content: tc.exactBody,
      tags: ['Systems'],
    }, { headers: author.headers });
    assert.equal(exactRes.status, 201);
    const exactId = exactRes.body.note.id;
    const distId = distRes.body.note.id;

    const searchRes = await ctx.get(`/api/notes?q=${encodeURIComponent(tc.symbol)}&sort=relevant`);
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.body.notes.length >= 1, `expected match for ${tc.symbol}`);

    // #1 result MUST be an exact symbol match (either our exact note or an even higher-liked seeded exact match like note #39 for __shfl_down_sync)
    const topNote = searchRes.body.notes[0];
    const topRow = ctx.db.prepare('SELECT title, content FROM notes WHERE id = ?').get(topNote.id);
    assert.ok(
      topRow.title.includes(tc.symbol) || topRow.content.includes(tc.symbol),
      `expected #1 result for ${tc.symbol} to contain exact symbol, got "${topRow.title}"`
    );

    // And our exact note must decisively outrank the distractor note
    const ids = searchRes.body.notes.map((n) => n.id);
    const exactIdx = ids.indexOf(exactId);
    const distIdx = ids.indexOf(distId);
    assert.notEqual(exactIdx, -1, `expected exact note ${exactId} in results for ${tc.symbol}`);
    assert.ok(distIdx === -1 || exactIdx < distIdx, `exact note (${exactIdx}) must rank ahead of distractor (${distIdx}) for ${tc.symbol}`);
  }
});

test('F20 Resilience: malformed FTS5 queries and SQL-injection payloads never 500 and never mutate DB', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const beforeCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;

  const nastyQueries = [
    '"unclosed AND OR (foo) [bar] ^*: - ; DROP TABLE notes; --',
    'NEAR/5 "" (((( ))) *** ^^^ :::',
    'title:secret NOT OR AND',
    "'; DELETE FROM notes; --",
    'from:@"" tag:"" since:not-a-date "unclosed phrase',
    '--- +++ *** ???',
  ];

  for (const q of nastyQueries) {
    // Direct FTS query helper never throws
    assert.doesNotThrow(() => buildSafeFts5Query(q));
    assert.doesNotThrow(() => queryFts5Candidates(ctx.db, q));

    // HTTP endpoint across relevant and latest never 500s
    for (const sort of ['relevant', 'latest']) {
      const res = await ctx.get(`/api/notes?q=${encodeURIComponent(q)}&sort=${sort}`);
      assert.equal(res.status, 200, `query ${JSON.stringify(q)} (${sort}) returned ${res.status}: ${res.text}`);
      assert.ok(Array.isArray(res.body.notes));
    }
  }

  const afterCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  assert.equal(afterCount, beforeCount, 'notes table must remain intact after SQL-injection payloads');
});

// ============================================================================
// 2. X-Style Advanced Search DSL Tests
// ============================================================================

test('F20 DSL: parseSearchDsl parses all operators, phrases, and combined queries cleanly', () => {
  const parsed = parseSearchDsl('from:@tensor_wu tag:LLM has:image has:code since:2026-12-20 "KV Cache" attention');
  assert.equal(parsed.hasDsl, true);
  assert.equal(parsed.hasQuery, true);
  assert.deepEqual(parsed.filters.fromAuthors, ['tensor_wu']);
  assert.deepEqual(parsed.filters.tags, ['llm']);
  assert.equal(parsed.filters.hasImage, true);
  assert.equal(parsed.filters.hasCode, true);
  assert.equal(parsed.filters.sinceDate, '2026-12-20');
  assert.deepEqual(parsed.phrases, ['KV Cache']);
  assert.equal(parsed.textQuery, 'attention');

  // Unclosed quote falls back gracefully without throwing
  const unclosed = parseSearchDsl('tag:Systems "unclosed phrase');
  assert.equal(unclosed.hasDsl, true);
  assert.deepEqual(unclosed.filters.tags, ['systems']);
  assert.equal(unclosed.phrases.length, 0);
  assert.ok(unclosed.textQuery.includes('unclosed'));
});

test('F20 DSL Integration: from:@, tag:, has:image, has:code, since:, "exact phrase", and combined multi-operator queries work across relevant/latest/popular/for_you', async (t) => {
  const ctx = await startTestApp(t, { memory: true });

  // 1. from:@tensor_wu
  const fromRes = await ctx.get(`/api/notes?q=${encodeURIComponent('from:@tensor_wu')}&sort=relevant`);
  assert.equal(fromRes.status, 200);
  assert.ok(fromRes.body.notes.length > 0, 'expected notes from @tensor_wu');
  for (const n of fromRes.body.notes) {
    assert.equal(n.authorUsername.toLowerCase(), 'tensor_wu');
  }

  // 2. tag:LLM
  const tagRes = await ctx.get(`/api/notes?q=${encodeURIComponent('tag:LLM')}&sort=relevant`);
  assert.equal(tagRes.status, 200);
  assert.ok(tagRes.body.notes.length > 0, 'expected notes tagged LLM');
  for (const n of tagRes.body.notes) {
    assert.ok(n.tags.map((x) => x.toLowerCase()).includes('llm'), `note ${n.id} missing tag LLM`);
  }

  // 3. has:image
  const imgRes = await ctx.get(`/api/notes?q=${encodeURIComponent('has:image')}&sort=relevant`);
  assert.equal(imgRes.status, 200);
  assert.ok(imgRes.body.notes.length > 0, 'expected notes with images');
  for (const n of imgRes.body.notes) {
    assert.ok((n.images && n.images.length > 0) || n.imageCount > 0, `note ${n.id} should have image`);
  }

  // 4. has:code (matches fenced ``` / ~~~ or inline `)
  const codeRes = await ctx.get(`/api/notes?q=${encodeURIComponent('has:code')}&sort=relevant`);
  assert.equal(codeRes.status, 200);
  assert.ok(codeRes.body.notes.length > 0, 'expected notes with code blocks');
  for (const n of codeRes.body.notes) {
    const row = ctx.db.prepare('SELECT content FROM notes WHERE id = ?').get(n.id);
    assert.ok(
      row.content.includes('```') || row.content.includes('~~~') || row.content.includes('`'),
      `note ${n.id} should contain fenced or inline code`
    );
  }

  // 5. since:2026-12-20
  const sinceRes = await ctx.get(`/api/notes?q=${encodeURIComponent('since:2026-12-20')}&sort=latest`);
  assert.equal(sinceRes.status, 200);
  assert.ok(sinceRes.body.notes.length > 0, 'expected notes since 2026-12-20');
  for (const n of sinceRes.body.notes) {
    assert.ok(n.createdAt >= '2026-12-20T00:00:00.000Z', `note ${n.id} createdAt ${n.createdAt} < 2026-12-20`);
  }

  // 6. "exact phrase" + combined multi-operator query across ALL 4 sort modes
  const author = await ctx.registerUser('dsl_combo_user');
  const noteWithAll = await ctx.post('/api/notes', {
    title: 'Speculative Decoding Pipeline',
    content: 'Exact quote: "deterministic draft tree verification" with fenced snippet:\n```python\ndef verify():\n    return True\n```',
    tags: ['LLM', 'Systems'],
  }, { headers: author.headers });
  assert.equal(noteWithAll.status, 201);
  const comboNoteId = noteWithAll.body.note.id;

  // Attach an image row to satisfy has:image in the combined query
  ctx.db.prepare(`
    INSERT INTO note_images (note_id, uploader_id, filename, url, mime_type, size_bytes, width, height, position, is_seed, created_at)
    VALUES (?, ?, 'combo-test.png', '/uploads/combo-test.png', 'image/png', 128, 120, 80, 0, 0, ?)
  `).run(comboNoteId, author.user.id, new Date().toISOString());

  // Ensure created_at is >= 2026-12-20 (current clock is 2027, so it already is, double-check)
  const combinedQuery = `from:@dsl_combo_user tag:LLM has:image has:code since:2026-12-20 "deterministic draft tree verification"`;

  for (const sort of ['relevant', 'latest', 'popular', 'for_you']) {
    const res = await ctx.get(`/api/notes?q=${encodeURIComponent(combinedQuery)}&sort=${sort}`, {
      headers: author.headers,
    });
    assert.equal(res.status, 200, `combined DSL failed for sort=${sort}: ${res.text}`);
    assert.deepEqual(
      res.body.notes.map((n) => n.id),
      [comboNoteId],
      `combined DSL mismatch for sort=${sort}`
    );
  }
});

// ============================================================================
// 3. Live @user / #tag Suggest API Tests
// ============================================================================

test('F20 Suggest API: GET /api/suggest/users and /api/suggest/tags are fast, capped (<=12), prefix-first, and work for guest & authed callers', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const authed = await ctx.registerUser('suggest_viewer');

  // Guest caller: users?q=ten (also test leading @ strip)
  const t0 = performance.now();
  const guestUsers = await ctx.get('/api/suggest/users?q=ten');
  const elapsedUsers = performance.now() - t0;
  assert.equal(guestUsers.status, 200);
  assert.ok(elapsedUsers < 500, `suggest/users took ${elapsedUsers.toFixed(1)}ms`);
  assert.ok(guestUsers.body.users.length >= 1);
  assert.equal(guestUsers.body.users[0].username, 'tensor_wu');
  assert.ok(guestUsers.body.users.length <= 12);

  const atStripped = await ctx.get('/api/suggest/users?q=@ten');
  assert.equal(atStripped.status, 200);
  assert.equal(atStripped.body.users[0].username, 'tensor_wu');

  // Authed caller with limit=99 must be strictly capped at <= 12
  const cappedUsers = await ctx.get('/api/suggest/users?q=&limit=99', { headers: authed.headers });
  assert.equal(cappedUsers.status, 200);
  assert.ok(cappedUsers.body.users.length > 0 && cappedUsers.body.users.length <= 12);

  // Guest caller: tags?q=ll (prefix-first: LLM before any substring match like 'Compiler' or 'Parallel')
  const t1 = performance.now();
  const guestTags = await ctx.get('/api/suggest/tags?q=ll');
  const elapsedTags = performance.now() - t1;
  assert.equal(guestTags.status, 200);
  assert.ok(elapsedTags < 500, `suggest/tags took ${elapsedTags.toFixed(1)}ms`);
  assert.ok(guestTags.body.tags.length >= 1);
  assert.ok(
    guestTags.body.tags[0].name.toLowerCase().startsWith('ll'),
    `expected prefix match first for q=ll, got ${guestTags.body.tags[0].name}`
  );
  assert.ok(guestTags.body.tags.length <= 12);

  // Leading # stripped + authed cap <= 12
  const hashStripped = await ctx.get('/api/suggest/tags?q=%23ll', { headers: authed.headers });
  assert.equal(hashStripped.status, 200);
  assert.ok(hashStripped.body.tags[0].name.toLowerCase().startsWith('ll'));

  const cappedTags = await ctx.get('/api/suggest/tags?q=&limit=99', { headers: authed.headers });
  assert.equal(cappedTags.status, 200);
  assert.ok(cappedTags.body.tags.length > 0 && cappedTags.body.tags.length <= 12);
});

// ============================================================================
// 4. Frontend VM Tests for F20 (Autocomplete, Esc Layering, IME Guard, DSL Chips, CSS Audit)
// ============================================================================

function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(attrString) {
  const attrs = new Map();
  const re = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const name = m[1].toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
    attrs.set(name, decodeHtmlEntities(rawVal));
  }
  return attrs;
}

function parseFragmentInto(parent, html, registry) {
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'line']);
  const stack = [parent];
  const tokenRe = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*?)(\/?)>/gi;
  let match;
  let lastIndex = 0;
  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const currentParent = stack[stack.length - 1];
      if (currentParent && currentParent !== parent) {
        currentParent.textContent += html.slice(lastIndex, match.index);
      }
    }
    lastIndex = tokenRe.lastIndex;
    const isClosing = match[1] === '/';
    const childTag = match[2].toLowerCase();
    const attrStr = match[3] || '';
    const isSelfClosing = match[4] === '/' || voidTags.has(childTag);
    if (isClosing) {
      if (stack.length > 1) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tagName.toLowerCase() === childTag) {
            stack.length = i;
            break;
          }
        }
      }
      continue;
    }
    const childAttrs = Object.fromEntries(parseAttributes(attrStr));
    const child = createMockElement(childTag, childAttrs, registry);
    const parentNode = stack[stack.length - 1];
    child.parentElement = parentNode;
    parentNode._appendParsedChild(child);
    if (child.id && registry) registry.register(child.id, child);
    if (!isSelfClosing) stack.push(child);
  }
}

function createMockElement(tagName, initialAttrs = {}, registry = null) {
  const attrs = new Map();
  for (const [k, v] of Object.entries(initialAttrs)) {
    attrs.set(k.toLowerCase(), String(v));
  }
  const listeners = new Map();
  const classes = new Set(String(attrs.get('class') || '').split(/\s+/).filter(Boolean));
  const dataset = {};
  for (const [k, v] of attrs.entries()) {
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      dataset[camel] = v;
    }
  }

  let _innerHTML = '';
  let _textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    id: attrs.get('id') || '',
    type: attrs.get('type') || '',
    value: attrs.get('value') || '',
    selectionStart: 0,
    selectionEnd: 0,
    hidden: attrs.has('hidden'),
    disabled: attrs.has('disabled'),
    focused: false,
    parentElement: null,
    children: [],
    scrollTop: 0,
    scrollLeft: 0,
    offsetWidth: 280,
    offsetHeight: 160,
    style: {},
    dataset,
    _listeners: listeners,
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); },
    },
    get className() { return Array.from(classes).join(' '); },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    get innerHTML() { return _innerHTML; },
    set innerHTML(val) {
      const unregisterTree = (node) => {
        if (node.id && registry) registry.unregister(node.id, node);
        for (const c of node.children || []) unregisterTree(c);
      };
      for (const oldChild of el.children) unregisterTree(oldChild);
      _innerHTML = String(val ?? '');
      el.children = [];
      if (_innerHTML) parseFragmentInto(el, _innerHTML, registry);
    },
    get textContent() { return _textContent; },
    set textContent(val) { _textContent = String(val ?? ''); },
    setSelectionRange(start, end) {
      el.selectionStart = start;
      el.selectionEnd = end;
    },
    setAttribute(name, val) {
      const lower = name.toLowerCase();
      attrs.set(lower, String(val));
      if (lower === 'id') {
        el.id = String(val);
        if (registry) registry.register(el.id, el);
      } else if (lower === 'hidden') {
        el.hidden = true;
      } else if (lower.startsWith('data-')) {
        const camel = lower.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(val);
      }
    },
    getAttribute(name) {
      const lower = name.toLowerCase();
      if (lower === 'id') return el.id || null;
      return attrs.has(lower) ? attrs.get(lower) : null;
    },
    removeAttribute(name) {
      const lower = name.toLowerCase();
      attrs.delete(lower);
      if (lower === 'hidden') el.hidden = false;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target || el,
        currentTarget: el,
        key: '',
        keyCode: 0,
        which: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        _stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; },
        ...event,
      };
      let current = el;
      while (current) {
        const handlers = current._listeners.get(evt.type) || [];
        for (const fn of handlers) fn.call(current, evt);
        if (evt._stopped) break;
        current = current.parentElement;
      }
      if (!evt._stopped && registry) {
        registry.dispatchDocumentEvent(evt);
      }
      return evt;
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() { el.focused = true; },
    blur() { el.focused = false; },
    scrollIntoView() {},
    getBoundingClientRect() { return { left: 80, top: 120, right: 380, bottom: 156, width: 300, height: 36 }; },
    matches(selector) {
      if (!selector) return false;
      // Handle compound class selector like .mention-ac-item.is-active
      if (selector.includes('.') && !selector.startsWith('[')) {
        const parts = selector.split('.').filter(Boolean);
        return parts.every((cls) => classes.has(cls));
      }
      if (selector.startsWith('#')) return el.id === selector.slice(1);
      if (selector.startsWith('.')) return classes.has(selector.slice(1));
      const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, attrName, expected] = attrMatch;
        const actual = el.getAttribute(attrName);
        return expected === undefined ? actual !== null : actual === expected;
      }
      return el.tagName.toLowerCase() === selector.toLowerCase();
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(selector) {
      for (const child of el.children) {
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
      return out;
    },
    appendChild(child) {
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    remove() {
      if (el.parentElement) {
        el.parentElement.children = el.parentElement.children.filter((c) => c !== el);
      }
    },
    _appendParsedChild(child) {
      el.children.push(child);
    },
  };
  return el;
}

function createF20VmHarness(fetchHandler) {
  const elementsById = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const timeouts = new Map();
  const fetchCalls = [];
  let nextTimeoutId = 1;
  const unhandledErrors = [];

  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const registry = {
    register(id, el) { elementsById.set(id, el); },
    unregister(id, el) {
      if (elementsById.get(id) === el) elementsById.delete(id);
    },
    dispatchDocumentEvent(evt) {
      const handlers = documentListeners.get(evt.type) || [];
      for (const h of handlers) h(evt);
    },
  };

  const root = createMockElement('div', { id: '__root__' }, registry);
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'line']);
  const stack = [root];
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*?)(\/?)>/gi;
  let match;
  let lastIndex = 0;
  while ((match = tagRe.exec(HTML_SOURCE)) !== null) {
    if (match.index > lastIndex) {
      const parent = stack[stack.length - 1];
      if (parent && parent !== root) parent.textContent += HTML_SOURCE.slice(lastIndex, match.index);
    }
    lastIndex = tagRe.lastIndex;
    const isClosing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrStr = match[3] || '';
    const isSelfClosing = match[4] === '/' || voidTags.has(tag);
    if (isClosing) {
      if (stack.length > 1) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tagName.toLowerCase() === tag) {
            stack.length = i;
            break;
          }
        }
      }
      continue;
    }
    if (['html', 'head', 'body', 'script', 'title', 'meta', 'link'].includes(tag)) continue;
    const attrsObj = Object.fromEntries(parseAttributes(attrStr));
    const el = createMockElement(tag, attrsObj, registry);
    const parent = stack[stack.length - 1];
    el.parentElement = parent;
    parent._appendParsedChild(el);
    if (el.id) elementsById.set(el.id, el);
    if (!isSelfClosing) stack.push(el);
  }

  const body = createMockElement('body', {}, registry);
  const document = {
    body,
    activeElement: body,
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return createMockElement(tag, {}, registry); },
    addEventListener(type, fn) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        key: '',
        target: event.target || body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...event,
      };
      const handlers = documentListeners.get(evt.type) || [];
      for (const h of handlers) h(evt);
      return evt;
    },
    execCommand() { return true; },
  };

  const store = new Map();
  const localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollTo() {},
    getComputedStyle() {
      return {
        fontFamily: 'monospace',
        fontSize: '14px',
        fontWeight: '400',
        lineHeight: '20px',
        paddingTop: '8px',
        paddingLeft: '10px',
        borderTopWidth: '1px',
        borderLeftWidth: '1px',
        letterSpacing: '0px',
        boxSizing: 'border-box',
      };
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    localStorage,
  };

  const mockSetTimeout = (fn, ms) => {
    const id = nextTimeoutId++;
    timeouts.set(id, { id, fn, ms });
    return id;
  };
  const mockClearTimeout = (id) => {
    timeouts.delete(id);
  };

  const fetchMock = async (url, options = {}) => {
    const call = { url: String(url), method: options.method || 'GET', body: options.body || null };
    fetchCalls.push(call);
    const result = await fetchHandler(call.url, call);
    const status = result.status ?? 200;
    const payload = result.body ?? {};
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return payload; },
      async text() { return JSON.stringify(payload); },
    };
  };

  const scriptSource = APP_SOURCE.replace(
    /import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?/,
    ''
  );

  const context = vm.createContext({
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    normalizeCodeLanguage,
    highlightCodeHtml,
    createHeadingSlug,
    document,
    window: windowObj,
    localStorage,
    fetch: fetchMock,
    AbortController,
    navigator: {},
    URLSearchParams,
    URL,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    WeakSet,
    JSON,
    Boolean,
    Promise,
    encodeURIComponent,
    setTimeout: mockSetTimeout,
    clearTimeout: mockClearTimeout,
    console,
  });

  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  async function flush(ticks = 8) {
    for (let i = 0; i < ticks; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function flushTimeouts(predicate = () => true) {
    const due = Array.from(timeouts.values()).filter(predicate);
    for (const item of due) {
      timeouts.delete(item.id);
      item.fn();
    }
    return due.length;
  }

  function cleanup() {
    timeouts.clear();
    process.removeListener('unhandledRejection', onUnhandled);
    assert.deepEqual(unhandledErrors, [], `unexpected unhandled rejections: ${unhandledErrors.join('; ')}`);
  }

  return {
    document,
    window: windowObj,
    fetchCalls,
    timeouts,
    flush,
    flushTimeouts,
    cleanup,
    evalInVm: (expr) => vm.runInContext(expr, context),
  };
}

test('F20 Frontend VM: #mention-autocomplete works in #compose-content, #comment-input, and #search-input with ArrowDown/Up + Enter/Tab, layered Escape, IME guard, and DSL chips', async () => {
  const harness = createF20VmHarness(async (url) => {
    if (url === '/api/auth/me') {
      return { status: 200, body: { authenticated: true, user: { id: 1, username: 'vm_tester' } } };
    }
    if (url.startsWith('/api/tags')) return { status: 200, body: { presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM', 'Systems'], tags: [] } };
    if (url.startsWith('/api/notes')) return { status: 200, body: { notes: [], total: 0, hasMore: false } };
    if (url === '/api/notifications/unread-count') return { status: 200, body: { unreadCount: 0 } };
    if (url === '/api/dm/unread-count') return { status: 200, body: { unreadCount: 0 } };
    if (url.startsWith('/api/suggest/users')) {
      return {
        status: 200,
        body: {
          users: [
            { id: 2, username: 'tensor_wu', bio: 'GPU Systems', postCount: 8 },
            { id: 3, username: 'triton_li', bio: 'Kernel Compiler', postCount: 5 },
          ],
        },
      };
    }
    if (url.startsWith('/api/suggest/tags')) {
      return {
        status: 200,
        body: {
          tags: [
            { name: 'LLM', count: 14 },
            { name: 'Linux', count: 6 },
          ],
        },
      };
    }
    return { status: 200, body: {} };
  });

  try {
    await harness.flush(10);

    const popover = harness.document.getElementById('mention-autocomplete');
    const composeInput = harness.document.getElementById('compose-content');
    const commentInput = harness.document.getElementById('comment-input');
    const searchInput = harness.document.getElementById('search-input');

    assert.equal(popover.hidden, true);

    // 1. #compose-content: trigger '@ten', navigate ArrowDown -> ArrowUp -> ArrowDown, select with Enter
    harness.evalInVm('openComposeModal();');
    assert.equal(harness.evalInVm('state.activeModal'), 'compose');

    composeInput.value = 'cc @ten';
    composeInput.setSelectionRange(7, 7);
    composeInput.dispatchEvent({ type: 'input' });
    harness.flushTimeouts();
    await harness.flush(6);

    assert.equal(popover.hidden, false, 'popover should open on @ in #compose-content');
    assert.equal(composeInput.getAttribute('aria-activedescendant'), 'mention-ac-opt-0');

    // ArrowDown -> index 1, ArrowUp -> index 0, ArrowDown -> index 1 ('triton_li')
    composeInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.equal(composeInput.getAttribute('aria-activedescendant'), 'mention-ac-opt-1');
    composeInput.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(composeInput.getAttribute('aria-activedescendant'), 'mention-ac-opt-0');
    composeInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.equal(composeInput.getAttribute('aria-activedescendant'), 'mention-ac-opt-1');

    // Enter inserts '@triton_li '
    const enterEvt = composeInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.equal(enterEvt.defaultPrevented, true);
    assert.equal(composeInput.value, 'cc @triton_li ');
    assert.equal(popover.hidden, true);

    // 2. Escape layered close in #compose-content: closes autocomplete ONLY without closing compose modal!
    composeInput.value = 'topic #ll';
    composeInput.setSelectionRange(9, 9);
    composeInput.dispatchEvent({ type: 'input' });
    harness.flushTimeouts();
    await harness.flush(6);
    assert.equal(popover.hidden, false);

    const esc1 = composeInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(esc1.defaultPrevented, true);
    assert.equal(popover.hidden, true, 'first Escape must close mention popover');
    assert.equal(harness.evalInVm('state.activeModal'), 'compose', 'first Escape must NOT close underlying compose modal');

    // Second Escape when popover is closed bubbles to document and closes compose modal
    composeInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(harness.evalInVm('state.activeModal'), null, 'second Escape should close compose modal');

    // 3. #comment-input: trigger '#ll', select with Tab, and verify Escape doesn't close detail modal
    harness.evalInVm('state.activeModal = "detail"; els.detailModal.hidden = false;');
    commentInput.value = 'See #ll';
    commentInput.setSelectionRange(7, 7);
    commentInput.dispatchEvent({ type: 'input' });
    harness.flushTimeouts();
    await harness.flush(6);
    assert.equal(popover.hidden, false, 'popover should open on # in #comment-input');

    // Escape closes autocomplete without closing detail modal
    commentInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(popover.hidden, true);
    assert.equal(harness.evalInVm('state.activeModal'), 'detail', 'Escape on comment autocomplete must not close detail modal');

    // Re-trigger and accept with Tab
    commentInput.dispatchEvent({ type: 'input' });
    harness.flushTimeouts();
    await harness.flush(6);
    assert.equal(popover.hidden, false);
    const tabEvt = commentInput.dispatchEvent({ type: 'keydown', key: 'Tab' });
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(commentInput.value, 'See #LLM ');
    assert.equal(popover.hidden, true);
    harness.evalInVm('state.activeModal = null; els.detailModal.hidden = true;');

    // 4. Strict IME guard: compositionstart + isComposing + keyCode===229 prevent premature trigger or Enter interception
    const suggestCallsBeforeIme = harness.fetchCalls.filter((c) => c.url.startsWith('/api/suggest/')).length;
    composeInput.dispatchEvent({ type: 'compositionstart' });
    composeInput.value = '@ten';
    composeInput.setSelectionRange(4, 4);
    composeInput.dispatchEvent({ type: 'input', isComposing: true });
    harness.flushTimeouts();
    await harness.flush(4);

    assert.equal(popover.hidden, true, 'must NOT open autocomplete during IME composition');
    assert.equal(
      harness.fetchCalls.filter((c) => c.url.startsWith('/api/suggest/')).length,
      suggestCallsBeforeIme,
      'must NOT fetch suggest during IME composition'
    );

    // Finish composition -> popover opens normally
    composeInput.dispatchEvent({ type: 'compositionend' });
    harness.flushTimeouts();
    await harness.flush(6);
    assert.equal(popover.hidden, false, 'compositionend should trigger autocomplete');

    // While popover is open, an IME keydown (isComposing: true OR keyCode: 229) must NOT intercept Enter
    const imeEnter1 = composeInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true });
    assert.equal(imeEnter1.defaultPrevented, false, 'Enter with isComposing=true must NOT be intercepted');
    assert.equal(popover.hidden, false);

    const imeEnter2 = composeInput.dispatchEvent({ type: 'keydown', key: 'Enter', keyCode: 229 });
    assert.equal(imeEnter2.defaultPrevented, false, 'Enter with keyCode=229 must NOT be intercepted');
    assert.equal(popover.hidden, false);

    composeInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(popover.hidden, true);

    // 5. #search-input: '@' inserts 'from:@tensor_wu ' and '#' inserts 'tag:LLM '
    searchInput.value = '@ten';
    searchInput.setSelectionRange(4, 4);
    searchInput.dispatchEvent({ type: 'input' });
    harness.flushTimeouts();
    await harness.flush(6);
    assert.equal(popover.hidden, false, 'popover should open on @ in #search-input');

    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.equal(searchInput.value, 'from:@tensor_wu ');
    assert.equal(popover.hidden, true);

    searchInput.value = 'from:@tensor_wu #ll';
    searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
    searchInput.dispatchEvent({ type: 'input' });
    harness.flushTimeouts();
    await harness.flush(6);
    assert.equal(popover.hidden, false);
    searchInput.dispatchEvent({ type: 'keydown', key: 'Tab' });
    assert.equal(searchInput.value, 'from:@tensor_wu tag:LLM ');

    // 6. DSL hint chips insert into #search-input
    const dslList = harness.document.getElementById('search-dsl-list');
    const chips = dslList.querySelectorAll('.search-dsl-chip');
    assert.ok(chips.length >= 6, `expected >= 6 DSL hint chips, got ${chips.length}`);

    searchInput.value = '';
    const hasCodeChip = chips.find((c) => c.getAttribute('data-snippet') === 'has:code');
    assert.ok(hasCodeChip, 'expected has:code DSL chip');
    hasCodeChip.click();
    assert.equal(searchInput.value, 'has:code ');

    const phraseChip = chips.find((c) => c.getAttribute('data-snippet') === '"精确短语"');
    assert.ok(phraseChip, 'expected exact phrase DSL chip');
    phraseChip.click();
    assert.equal(searchInput.value, 'has:code "精确短语"');
  } finally {
    harness.cleanup();
  }
});

test('F20 CSS Audit: public/styles.css strictly uses grayscale hex literals only (bad_hex === [])', () => {
  const hexMatches = CSS_SOURCE.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.ok(hexMatches.length > 0, 'expected hex color tokens in public/styles.css');

  const badHex = [];
  for (const hex of hexMatches) {
    const raw = hex.slice(1).toLowerCase();
    let r;
    let g;
    let b;
    if (raw.length === 3 || raw.length === 4) {
      r = raw[0];
      g = raw[1];
      b = raw[2];
    } else if (raw.length === 6 || raw.length === 8) {
      r = raw.slice(0, 2);
      g = raw.slice(2, 4);
      b = raw.slice(4, 6);
    } else {
      badHex.push(hex);
      continue;
    }
    if (!(r === g && g === b)) {
      badHex.push(hex);
    }
  }
  assert.deepEqual(badHex, [], `non-grayscale hex colors found in public/styles.css: ${badHex.join(', ')}`);
});
