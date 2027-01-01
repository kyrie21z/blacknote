import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { RECOMMENDED_TAGS } from '../src/seed.js';

async function withApp(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-api-'));
  const dbPath = options.dbPath || path.join(dir, 'app.db');
  const publicDir = options.publicDir || path.join(dir, 'public');
  const app = createApp({ dbPath, publicDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const req = async (method, urlPath, { body, headers = {}, rawBody } = {}) => {
    const h = { ...headers };
    let payload;
    if (rawBody !== undefined) payload = rawBody;
    else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, { method, headers: h, body: payload });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Non-JSON response (static file).
    }
    return {
      status: res.status,
      body: json,
      text,
      headers: res.headers,
      setCookies: res.headers.getSetCookie(),
    };
  };

  return {
    app,
    base,
    dbPath,
    publicDir,
    dir,
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
  };
}

function cookieHeader(res) {
  return res.setCookies.map((c) => c.split(';')[0]).join('; ');
}

function cookieValue(res, name) {
  const found = res.setCookies.find((c) => c.startsWith(`${name}=`));
  return found ? found.split(';')[0].slice(name.length + 1) : null;
}

async function register(t, username = 'alice', password = 'secret123') {
  const ctx = await withApp(t);
  const res = await ctx.post('/api/auth/register', { username, password });
  assert.equal(res.status, 201);
  return { ...ctx, regRes: res, cookie: cookieHeader(res), session: cookieValue(res, 'bn_session'), visitor: cookieValue(res, 'bn_visitor') };
}

test('GET /api/health and GET /shared/markdown.js', async (t) => {
  const ctx = await withApp(t);
  const health = await ctx.get('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { ok: true });

  const shared = await ctx.get('/shared/markdown.js');
  assert.equal(shared.status, 200);
  assert.match(shared.headers.get('content-type'), /^application\/javascript/);
  assert.match(shared.text, /export function renderMarkdown/);
  assert.doesNotMatch(shared.text, /node:|import .* from/);
});

test('static serving honors publicDir and blocks path traversal', async (t) => {
  const ctx = await withApp(t);
  fs.mkdirSync(ctx.publicDir, { recursive: true });
  fs.writeFileSync(path.join(ctx.publicDir, 'index.html'), '<h1>blacknote</h1>');
  fs.writeFileSync(path.join(ctx.publicDir, 'app.css'), 'body { color: black; }');

  const root = await ctx.get('/');
  assert.equal(root.status, 200);
  assert.equal(root.text, '<h1>blacknote</h1>');
  assert.match(root.headers.get('content-type'), /text\/html/);

  const css = await ctx.get('/app.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const encoded = await ctx.get('/%2e%2e%2fpackage.json');
  assert.equal(encoded.status, 403);

  const encodedMixed = await ctx.get('/%2e%2e%2fsrc%2fdb.js');
  assert.equal(encodedMixed.status, 403);

  const encodedSlash = await ctx.get('/..%2fpackage.json');
  assert.equal(encodedSlash.status, 403);

  const missing = await ctx.get('/does-not-exist.js');
  assert.equal(missing.status, 404);
});

test('GET /api/auth/me ensures visitor cookie and reports unauthenticated', async (t) => {
  const ctx = await withApp(t);
  const res = await ctx.get('/api/auth/me');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { authenticated: false, user: null });
  assert.equal(res.setCookies.length, 1);
  assert.match(res.setCookies[0], /^bn_visitor=[0-9a-f-]{36}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000$/);

  const second = await ctx.get('/api/auth/me', { headers: { Cookie: cookieHeader(res) } });
  assert.equal(second.setCookies.length, 0);
});

test('POST /api/auth/register validates username and password', async (t) => {
  const ctx = await withApp(t);
  const cases = [
    { username: 'a', password: 'secret123', field: 'username' },
    { username: 'x'.repeat(25), password: 'secret123', field: 'username' },
    { username: '   ', password: 'secret123', field: 'username' },
    { username: 'bad name!', password: 'secret123', field: 'username' },
    { username: 'bad\nname', password: 'secret123', field: 'username' },
    { username: 'alice', password: '', field: 'password' },
    { username: 'alice', password: '      ', field: 'password' },
    { username: 'alice', password: '12345', field: 'password' },
    { username: 'alice', password: 'a'.repeat(129), field: 'password' },
  ];
  for (const c of cases) {
    const res = await ctx.post('/api/auth/register', { username: c.username, password: c.password });
    assert.equal(res.status, 400, JSON.stringify(c));
    assert.ok(res.body.error, JSON.stringify(c));
    assert.ok(res.body.errors[c.field], JSON.stringify(c));
  }
});

test('register creates persistent session, sets cookies, and rejects duplicate case-insensitively', async (t) => {
  const ctx = await withApp(t);
  const res = await ctx.post('/api/auth/register', {
    username: '  Alice_01  ',
    password: 'correct-horse',
    authorUsername: 'forged',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.username, 'Alice_01');
  assert.equal(typeof res.body.user.id, 'number');
  assert.ok(cookieValue(res, 'bn_session'));
  assert.match(res.setCookies.find((c) => c.startsWith('bn_session=')), /HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  assert.match(cookieValue(res, 'bn_visitor'), /^[0-9a-f-]{36}$/);

  const me = await ctx.get('/api/auth/me', { headers: { Cookie: cookieHeader(res) } });
  assert.deepEqual(me.body, { authenticated: true, user: res.body.user });

  const dup = await ctx.post('/api/auth/register', { username: 'alice_01', password: 'another-pass' });
  assert.equal(dup.status, 409);
  assert.deepEqual(dup.body, {
    error: '该用户名已被注册',
    errors: { username: '该用户名已被注册' },
  });
});

test('register allows CJK usernames', async (t) => {
  const ctx = await withApp(t);
  const res = await ctx.post('/api/auth/register', { username: '张三_笔记', password: 'secret123' });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.username, '张三_笔记');
});

test('POST /api/auth/login verifies credentials case-insensitively', async (t) => {
  const ctx = await withApp(t);
  await ctx.post('/api/auth/register', { username: 'Bob', password: 'secret123' });

  const bad = await ctx.post('/api/auth/login', { username: 'bob', password: 'wrongpass' });
  assert.equal(bad.status, 401);
  assert.deepEqual(bad.body, { error: '用户名或密码错误' });

  const invalid = await ctx.post('/api/auth/login', { username: 'b', password: 'secret123' });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.errors.username);

  const ok = await ctx.post('/api/auth/login', { username: 'BOB', password: 'secret123' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.username, 'Bob');
  assert.ok(cookieValue(ok, 'bn_session'));

  const me = await ctx.get('/api/auth/me', { headers: { Cookie: cookieHeader(ok) } });
  assert.equal(me.body.authenticated, true);
});

test('POST /api/auth/logout deletes session and expires cookie', async (t) => {
  const auth = await register(t);
  const logout = await auth.post('/api/auth/logout', {}, { headers: { Cookie: auth.cookie } });
  assert.equal(logout.status, 200);
  assert.deepEqual(logout.body, { ok: true });
  assert.match(logout.setCookies[0], /^bn_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/);

  const me = await auth.get('/api/auth/me', { headers: { Cookie: auth.cookie } });
  assert.equal(me.body.authenticated, false);
});

test('expired session is not accepted', async (t) => {
  const auth = await register(t);
  auth.app.db
    .prepare('UPDATE sessions SET expires_at = ? WHERE token = ?')
    .run('2020-01-01T00:00:00.000Z', auth.session);

  const me = await auth.get('/api/auth/me', { headers: { Cookie: auth.cookie } });
  assert.equal(me.body.authenticated, false);

  const publish = await auth.post(
    '/api/notes',
    { title: 'nope', content: 'body', tags: ['LLM'] },
    { headers: { Cookie: auth.cookie } }
  );
  assert.equal(publish.status, 401);
});

test('POST /api/notes requires authentication and writes nothing when unauthenticated', async (t) => {
  const ctx = await withApp(t);
  const before = ctx.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  const res = await ctx.post('/api/notes', {
    title: 'hack',
    content: '# nope',
    tags: ['LLM'],
    authorUsername: 'admin',
  });
  assert.equal(res.status, 401);
  assert.deepEqual(res.body, { error: '请先登录后再发布笔记' });
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, before);
});

test('POST /api/notes ignores forged author and normalizes/deduplicates tags', async (t) => {
  const auth = await register(t, 'author_me');
  const res = await auth.post(
    '/api/notes',
    {
      title: '  RAG 实践  ',
      content: '\n\n# 检索增强\n\n使用 `FAISS` 做向量检索。\n\n',
      tags: ['llm', 'LLM', '  rag    pipeline ', 'RAG Pipeline', 'Systems'],
      author: 'root',
      authorUsername: 'root',
    },
    { headers: { Cookie: auth.cookie } }
  );
  assert.equal(res.status, 201);
  const note = res.body.note;
  assert.equal(note.authorUsername, 'author_me');
  assert.equal(note.title, 'RAG 实践');
  assert.deepEqual(note.tags, ['LLM', 'rag pipeline', 'Systems']);
  assert.equal(note.likeCount, 0);
  assert.equal(note.liked, false);
  assert.equal(note.summary, '检索增强 使用 FAISS 做向量检索。');
  const expectedUserId = auth.app.db
    .prepare('SELECT id FROM users WHERE username = ?')
    .get('author_me').id;
  assert.equal(
    auth.app.db.prepare('SELECT author_id FROM notes WHERE id = ?').get(note.id).author_id,
    expectedUserId
  );

  const comma = await auth.post(
    '/api/notes',
    { title: '逗号标签', content: '内容', tags: 'LLM, CUDA' },
    { headers: { Cookie: auth.cookie } }
  );
  assert.equal(comma.status, 201);
  assert.deepEqual(comma.body.note.tags, ['LLM', 'CUDA']);
});

test('POST /api/notes validates all field boundaries and returns field errors', async (t) => {
  const auth = await register(t);
  const headers = { Cookie: auth.cookie };
  const cases = [
    { body: { title: '', content: 'x', tags: ['LLM'] }, field: 'title' },
    { body: { title: 'a'.repeat(121), content: 'x', tags: ['LLM'] }, field: 'title', error: '标题最多 120 个字符' },
    { body: { title: 'ok', content: '   \n  ', tags: ['LLM'] }, field: 'content' },
    { body: { title: 'ok', content: 'x'.repeat(20001), tags: ['LLM'] }, field: 'content' },
    { body: { title: 'ok', content: 'x', tags: [] }, field: 'tags' },
    { body: { title: 'ok', content: 'x', tags: ['LLM', '   '] }, field: 'tags' },
    { body: { title: 'ok', content: 'x', tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }, field: 'tags', error: '最多只能添加 8 个标签' },
    { body: { title: 'ok', content: 'x', tags: ['a'.repeat(25)] }, field: 'tags' },
  ];
  for (const c of cases) {
    const res = await auth.post('/api/notes', c.body, { headers });
    assert.equal(res.status, 400, JSON.stringify(c.body));
    assert.ok(res.body.error);
    assert.ok(res.body.errors[c.field], `${c.field}: ${JSON.stringify(res.body.errors)}`);
    if (c.error) assert.equal(res.body.errors[c.field], c.error);
  }

  const boundary = await auth.post(
    '/api/notes',
    { title: 'a'.repeat(120), content: 'x'.repeat(20000), tags: ['a'.repeat(24)] },
    { headers }
  );
  assert.equal(boundary.status, 201);
  assert.equal(boundary.body.note.title.length, 120);
  assert.deepEqual(boundary.body.note.tags, ['a'.repeat(24)]);

  const expandedBoundary = await auth.post(
    '/api/notes',
    { title: 'a'.repeat(81), content: 'ok', tags: Array.from({ length: 8 }, (_, i) => `t${i}`) },
    { headers }
  );
  assert.equal(expandedBoundary.status, 201);
  assert.equal(expandedBoundary.body.note.title.length, 81);
  assert.equal(expandedBoundary.body.note.tags.length, 8);
});

test('GET /api/notes orders latest and popular/hot with deterministic tie-breaker', async (t) => {
  const ctx = await withApp(t);
  const fetchAll = async (qs) => {
    const all = [];
    let offset = 0;
    let firstBody = null;
    while (true) {
      const sep = qs ? '&' : '';
      const res = await ctx.get(`/api/notes?${qs}${sep}limit=50&offset=${offset}`);
      assert.equal(res.status, 200);
      if (!firstBody) firstBody = res.body;
      all.push(...res.body.notes);
      if (!res.body.hasMore) break;
      offset = res.body.nextOffset;
    }
    return { firstBody, notes: all };
  };

  const latestDefault = await ctx.get('/api/notes');
  assert.equal(latestDefault.status, 200);
  assert.equal(latestDefault.body.sort, 'latest');
  assert.equal(latestDefault.body.total, 65);
  assert.equal(latestDefault.body.notes.length, 20);

  const latestAll = await fetchAll('sort=latest');
  assert.equal(latestAll.notes.length, 65);
  for (let i = 1; i < latestAll.notes.length; i += 1) {
    const prev = latestAll.notes[i - 1];
    const curr = latestAll.notes[i];
    assert.ok(
      prev.createdAt > curr.createdAt || (prev.createdAt === curr.createdAt && prev.id > curr.id),
      `latest order violated between ${prev.id} and ${curr.id}`
    );
  }
  const origLatest = latestAll.notes.filter((n) => n.id <= 6);
  assert.deepEqual(
    origLatest.map((n) => n.id),
    [6, 5, 4, 3, 2, 1]
  );
  assert.equal(origLatest[5].likeCount, 58);
  assert.equal(origLatest[0].likeCount, 9);

  const popularAll = await fetchAll('sort=popular');
  const hotAll = await fetchAll('sort=hot');
  assert.equal(popularAll.notes.length, 65);
  assert.deepEqual(
    hotAll.notes.map((n) => n.id),
    popularAll.notes.map((n) => n.id)
  );
  for (let i = 1; i < popularAll.notes.length; i += 1) {
    const prev = popularAll.notes[i - 1];
    const curr = popularAll.notes[i];
    assert.ok(
      prev.likeCount > curr.likeCount ||
        (prev.likeCount === curr.likeCount &&
          (prev.createdAt > curr.createdAt || (prev.createdAt === curr.createdAt && prev.id > curr.id))),
      `popular order violated between ${prev.id} and ${curr.id}`
    );
  }
  // Original notes 1..6 retain exact popular order with tie-breaker (note 3 & note 2 both 42 likes)
  const origPopular = popularAll.notes.filter((n) => n.id <= 6);
  assert.deepEqual(origPopular.map((n) => n.id), [1, 3, 2, 4, 5, 6]);
  assert.deepEqual(origPopular.map((n) => n.likeCount), [58, 42, 42, 27, 19, 9]);

  const invalidSort = await ctx.get('/api/notes?sort=weird');
  assert.equal(invalidSort.body.sort, 'latest');
  assert.deepEqual(
    invalidSort.body.notes.map((n) => n.id),
    latestDefault.body.notes.map((n) => n.id)
  );
});

test('GET /api/notes filters by tag case-insensitively and matches exact tag', async (t) => {
  const ctx = await withApp(t);
  const expectedLlmIds = ctx.app.db
    .prepare(
      `SELECT n.id FROM notes n
       JOIN note_tags nt ON nt.note_id = n.id
       WHERE nt.tag_norm = 'llm'
       ORDER BY n.created_at DESC, n.id DESC`
    )
    .all()
    .map((r) => r.id);

  const llm = await ctx.get('/api/notes?tag=LLM&limit=50');
  assert.equal(llm.body.total, expectedLlmIds.length);
  assert.deepEqual(llm.body.notes.map((n) => n.id), expectedLlmIds);
  assert.deepEqual(llm.body.notes.filter((n) => n.id <= 6).map((n) => n.id), [6, 2, 1]);
  assert.equal(llm.body.tag, 'LLM');

  const lower = await ctx.get('/api/notes?tag=%20llm%20&limit=50');
  assert.deepEqual(lower.body.notes.map((n) => n.id), expectedLlmIds);

  const partial = await ctx.get('/api/notes?tag=LL');
  assert.equal(partial.body.total, 0);
});

test('GET /api/notes normalizes internal and edge whitespace in tag filters', async (t) => {
  const auth = await register(t, 'tag_ws_user');
  const created = await auth.post(
    '/api/notes',
    {
      title: 'Whitespace Tag Note',
      content: 'Pipeline automation details with deploy_token.',
      tags: ['  dev   ops  ', '  foo\t\tbar  '],
    },
    { headers: { Cookie: auth.cookie } }
  );
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.note.tags, ['dev ops', 'foo bar']);
  const noteId = created.body.note.id;

  const queries = [
    { raw: 'dev%20%20%20ops', expectedTag: 'dev ops' },
    { raw: '%20%20DEV%20%20%20OPS%20%20', expectedTag: 'DEV OPS' },
    { raw: 'dev%20ops', expectedTag: 'dev ops' },
    { raw: 'dev%09%09ops', expectedTag: 'dev ops' },
    { raw: '%20foo%09%20%09bar%20', expectedTag: 'foo bar' },
  ];
  for (const { raw, expectedTag } of queries) {
    const res = await auth.get(`/api/notes?tag=${raw}`);
    assert.equal(res.status, 200, raw);
    assert.equal(res.body.tag, expectedTag, raw);
    assert.deepEqual(res.body.notes.map((n) => n.id), [noteId], raw);
  }

  const withRelevant = await auth.get(
    '/api/notes?sort=relevant&tag=%20%20DEV%20%20%20OPS%20%20&q=automation'
  );
  assert.equal(withRelevant.status, 200);
  assert.equal(withRelevant.body.sort, 'relevant');
  assert.equal(withRelevant.body.tag, 'DEV OPS');
  assert.deepEqual(withRelevant.body.notes.map((n) => n.id), [noteId]);

  const partial = await auth.get('/api/notes?tag=dev');
  assert.equal(partial.status, 200);
  assert.equal(partial.body.total, 0);

  const whitespaceOnly = await auth.get('/api/notes?tag=%20%09%20%20');
  assert.equal(whitespaceOnly.status, 200);
  assert.equal(whitespaceOnly.body.tag, '');
  assert.equal(whitespaceOnly.body.total, 66);
});

test('GET /api/notes escapes SQLite LIKE wildcards and backslashes across latest and popular sorts', async (t) => {
  const auth = await register(t, 'like_user');
  const headers = { Cookie: auth.cookie };
  const publish = async (title, content, tags) => {
    const res = await auth.post('/api/notes', { title, content, tags }, { headers });
    assert.equal(res.status, 201);
    return res.body.note.id;
  };

  const scopeTag = 'LikeEscapeScope';
  const pctId = await publish('Discount', 'Guaranteed 100% literal match.', [scopeTag]);
  const underId = await publish('Pattern', 'Contains literal a_b pair.', [scopeTag]);
  const decoyId = await publish('Decoy', 'Contains axb and 100x_ok only.', [scopeTag]);
  const slashId = await publish('Windows', 'Store files at C:\\temp.', [scopeTag]);
  const escPctId = await publish('EscapedPct', 'Syntax uses \\% token.', [scopeTag]);
  const escUnderId = await publish('EscapedUnder', 'Syntax uses \\_ token.', [scopeTag]);
  const escSlashId = await publish('EscapedSlash', 'Syntax uses \\\\ token.', [scopeTag]);
  const compoundId = await publish('Compound', 'Exact string 100%_\\ok here.', [scopeTag]);
  const titleWildId = await publish('Title 50%_\\x', 'plain body', [scopeTag]);
  const tagWildId = await publish('Tag carrier', 'plain body', [scopeTag, 'tag%a_b\\z']);

  // Give pctId and tagWildId distinct like counts so popular sort differs from latest.
  await auth.post(`/api/notes/${pctId}/like`, {}, { headers });
  await auth.post(`/api/notes/${tagWildId}/like`, {}, { headers });

  for (const sort of ['latest', 'popular']) {
    const check = async (q, expectedIds, label = q) => {
      const res = await auth.get(
        `/api/notes?sort=${sort}&tag=${encodeURIComponent(scopeTag)}&q=${encodeURIComponent(q)}`
      );
      assert.equal(res.status, 200, `${sort}:${label}`);
      assert.equal(res.body.sort, sort, `${sort}:${label}`);
      assert.equal(res.body.q, q.trim(), `${sort}:${label}`);
      assert.deepEqual(
        res.body.notes.map((n) => n.id).sort((a, b) => a - b),
        [...expectedIds].sort((a, b) => a - b),
        `${sort}:${label}`
      );
      return res.body.notes;
    };

    // Single wildcards / escape char (scoped to synthetic notes, plus unscoped non-wildcard guard).
    const pctNotes = await check('%', [pctId, escPctId, compoundId, titleWildId, tagWildId]);
    assert.equal(pctNotes.some((n) => n.id === decoyId || n.id === underId), false);
    const unscopedPct = await auth.get(`/api/notes?sort=${sort}&limit=50&q=${encodeURIComponent('%')}`);
    assert.equal(unscopedPct.status, 200);
    assert.equal(unscopedPct.body.notes.some((n) => n.id === decoyId || n.id === underId), false);

    const underNotes = await auth.get(
      `/api/notes?sort=${sort}&tag=${encodeURIComponent(scopeTag)}&q=${encodeURIComponent('_')}`
    );
    assert.equal(underNotes.status, 200);
    const underIds = underNotes.body.notes.map((n) => n.id);
    for (const id of [underId, decoyId, escUnderId, compoundId, titleWildId, tagWildId]) {
      assert.equal(underIds.includes(id), true, `${sort}:_ missing ${id}`);
    }
    for (const id of [pctId, slashId]) {
      assert.equal(underIds.includes(id), false, `${sort}:_ falsely matched ${id}`);
    }

    await check('a_b', [underId, tagWildId]);
    await check('\\', [slashId, escPctId, escUnderId, escSlashId, compoundId, titleWildId, tagWildId]);

    // Compound escaped/literal sequences.
    await check('\\%', [escPctId]);
    await check('\\_', [escUnderId]);
    await check('\\\\', [escSlashId]);
    await check('100%_\\ok', [compoundId]);

    // Leading/trailing whitespace around wildcards and escapes.
    await check('  %  ', [pctId, escPctId, compoundId, titleWildId, tagWildId], 'padded %');
    await check('  a_b  ', [underId, tagWildId], 'padded a_b');
    await check('  C:\\temp  ', [slashId], 'padded C:\\temp');

    // Wildcard/backslash matching inside title and tag fields specifically.
    await check('50%_\\x', [titleWildId]);
    await check('tag%a_b\\z', [tagWildId]);
  }
});

test('GET /api/notes searches title, content and tags case-insensitively', async (t) => {
  const ctx = await withApp(t);
  const byTitle = await ctx.get('/api/notes?q=%20kv-cache%20&limit=50');
  assert.ok(byTitle.body.notes.some((n) => n.id === 2));
  assert.ok(
    byTitle.body.notes.every(
      (n) =>
        n.title.toLowerCase().includes('kv-cache') ||
        n.content.toLowerCase().includes('kv-cache') ||
        n.tags.some((tag) => tag.toLowerCase().includes('kv-cache'))
    )
  );

  const byContent = await ctx.get('/api/notes?q=epoll&limit=50');
  assert.ok(byContent.body.notes.some((n) => n.id === 3));
  assert.ok(
    byContent.body.notes.every(
      (n) =>
        n.title.toLowerCase().includes('epoll') ||
        n.content.toLowerCase().includes('epoll') ||
        n.tags.some((tag) => tag.toLowerCase().includes('epoll'))
    )
  );

  const byTag = await ctx.get('/api/notes?q=pytorch&limit=50');
  assert.ok(byTag.body.notes.some((n) => n.id === 5));
  assert.ok(byTag.body.notes.some((n) => n.id === 1));
  assert.ok(
    byTag.body.notes.every(
      (n) =>
        n.title.toLowerCase().includes('pytorch') ||
        n.content.toLowerCase().includes('pytorch') ||
        n.tags.some((tag) => tag.toLowerCase().includes('pytorch'))
    )
  );

  const byContentUnique = await ctx.get('/api/notes?q=TorchDynamo');
  assert.ok(byContentUnique.body.notes.some((n) => n.id === 5));
  assert.ok(
    byContentUnique.body.notes.every(
      (n) =>
        n.title.toLowerCase().includes('torchdynamo') ||
        n.content.toLowerCase().includes('torchdynamo') ||
        n.tags.some((tag) => tag.toLowerCase().includes('torchdynamo'))
    )
  );

  const blank = await ctx.get('/api/notes?q=%20%20%20');
  assert.equal(blank.body.q, '');
  assert.equal(blank.body.total, 65);

  const none = await ctx.get('/api/notes?q=这个关键词一定不存在');
  assert.equal(none.body.total, 0);
  assert.deepEqual(none.body.notes, []);
});

test('GET /api/notes intersects tag, q and sort', async (t) => {
  const ctx = await withApp(t);
  const res = await ctx.get('/api/notes?tag=llm&q=attention&sort=popular&limit=50');
  assert.equal(res.body.sort, 'popular');
  assert.equal(res.body.tag, 'llm');
  assert.equal(res.body.q, 'attention');
  assert.ok(res.body.total >= 2);
  assert.equal(res.body.notes.length, res.body.total);
  for (const note of res.body.notes) {
    assert.ok(note.tags.some((tag) => tag.toLowerCase() === 'llm'));
    assert.ok(
      note.title.toLowerCase().includes('attention') ||
        note.content.toLowerCase().includes('attention') ||
        note.tags.some((tag) => tag.toLowerCase().includes('attention'))
    );
  }
  for (let i = 1; i < res.body.notes.length; i += 1) {
    assert.ok(res.body.notes[i - 1].likeCount >= res.body.notes[i].likeCount);
  }
  const idx1 = res.body.notes.findIndex((n) => n.id === 1);
  const idx2 = res.body.notes.findIndex((n) => n.id === 2);
  assert.ok(idx1 >= 0 && idx2 > idx1);

  const narrow = await ctx.get('/api/notes?tag=llm&q=缩放点积&sort=popular');
  assert.equal(narrow.body.total, 3);
  assert.equal(narrow.body.notes[0].id, 65);
  assert.equal(narrow.body.notes[1].id, 1);
  assert.equal(narrow.body.notes[2].id, 63);

  const empty = await ctx.get('/api/notes?tag=Algorithms&q=epoll');
  assert.equal(empty.body.total, 0);
});

test('GET /api/notes/:id returns note or 404', async (t) => {
  const ctx = await withApp(t);
  const res = await ctx.get('/api/notes/1');
  assert.equal(res.status, 200);
  assert.equal(res.body.note.id, 1);
  assert.equal(res.body.note.liked, false);
  assert.deepEqual(res.body.note.tags, ['LLM', 'Transformer', 'Papers']);
  assert.ok(res.body.note.summary.length <= 140);

  assert.equal((await ctx.get('/api/notes/99999')).status, 404);
  assert.equal((await ctx.get('/api/notes/abc')).status, 404);
  assert.equal((await ctx.get('/api/notes/0')).status, 404);
});

test('GET /api/tags returns presets first then custom tags by count and name', async (t) => {
  const ctx = await withApp(t);
  const res = await ctx.get('/api/tags');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.presetTags, ['LLM', 'Systems', 'Algorithms', 'Papers']);
  assert.equal(RECOMMENDED_TAGS.length, 13);
  assert.deepEqual(res.body.recommendedTags, RECOMMENDED_TAGS);

  const dbCountByNorm = new Map(
    ctx.app.db
      .prepare('SELECT tag_norm, COUNT(*) AS c FROM note_tags GROUP BY tag_norm')
      .all()
      .map((r) => [r.tag_norm, r.c])
  );
  assert.deepEqual(res.body.tags.slice(0, 4), [
    { name: 'LLM', count: dbCountByNorm.get('llm'), isPreset: true },
    { name: 'Systems', count: dbCountByNorm.get('systems'), isPreset: true },
    { name: 'Algorithms', count: dbCountByNorm.get('algorithms'), isPreset: true },
    { name: 'Papers', count: dbCountByNorm.get('papers'), isPreset: true },
  ]);
  const custom = res.body.tags.slice(4);
  assert.equal(custom.length, dbCountByNorm.size - 4);
  assert.ok(custom.length >= RECOMMENDED_TAGS.length - 4);
  assert.ok(custom.every((x) => x.isPreset === false && x.count >= 1));
  const customByNorm = new Map(custom.map((x) => [x.name.toLowerCase(), x]));
  for (const recTag of RECOMMENDED_TAGS.slice(4)) {
    const entry = customByNorm.get(recTag.toLowerCase());
    assert.ok(entry && entry.count >= 5, `recommended custom tag ${recTag} expected >= 5 notes`);
  }
  for (let i = 1; i < custom.length; i += 1) {
    const prev = custom[i - 1];
    const curr = custom[i];
    if (prev.count === curr.count) {
      assert.ok(prev.name.toLowerCase().localeCompare(curr.name.toLowerCase()) <= 0);
    } else {
      assert.ok(prev.count > curr.count);
    }
  }
});

test('user like/unlike toggles exactly once without double counting', async (t) => {
  const auth = await register(t, 'liker');
  const headers = { Cookie: auth.cookie };

  const first = await auth.post('/api/notes/1/like', {}, { headers });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { noteId: 1, liked: true, likeCount: 59 });

  const detail = await auth.get('/api/notes/1', { headers });
  assert.equal(detail.body.note.liked, true);
  assert.equal(detail.body.note.likeCount, 59);

  const list = await auth.get('/api/notes?tag=LLM&limit=50', { headers });
  assert.equal(list.body.notes.find((n) => n.id === 1).liked, true);

  const second = await auth.post('/api/notes/1/like', {}, { headers });
  assert.deepEqual(second.body, { noteId: 1, liked: false, likeCount: 58 });

  const third = await auth.post('/api/notes/1/like', {}, { headers });
  assert.deepEqual(third.body, { noteId: 1, liked: true, likeCount: 59 });
});

test('visitor likes are independent and cannot drive like_count below zero', async (t) => {
  const ctx = await withApp(t);
  const first = await ctx.post('/api/notes/6/like', {});
  assert.equal(first.status, 200);
  assert.equal(first.body.liked, true);
  assert.equal(first.body.likeCount, 10);
  const visitorA = cookieHeader(first);

  const second = await ctx.post('/api/notes/6/like', {});
  assert.equal(second.body.likeCount, 11);
  const visitorB = cookieHeader(second);
  assert.notEqual(visitorA, visitorB);

  const repeatA = await ctx.post('/api/notes/6/like', {}, { headers: { Cookie: visitorA } });
  assert.deepEqual(repeatA.body, { noteId: 6, liked: false, likeCount: 10 });

  const repeatB = await ctx.post('/api/notes/6/like', {}, { headers: { Cookie: visitorB } });
  assert.deepEqual(repeatB.body, { noteId: 6, liked: false, likeCount: 9 });

  // New note with zero likes: unlike first must clamp at 0.
  const reg = await ctx.post('/api/auth/register', { username: 'zero', password: 'secret123' });
  const created = await ctx.post(
    '/api/notes',
    { title: '零赞', content: '测试', tags: ['Systems'] },
    { headers: { Cookie: cookieHeader(reg) } }
  );
  const id = created.body.note.id;
  const unlike = await ctx.post(`/api/notes/${id}/like`, {}, { headers: { Cookie: cookieHeader(reg) } });
  assert.deepEqual(unlike.body, { noteId: id, liked: true, likeCount: 1 });
  const unlikeAgain = await ctx.post(`/api/notes/${id}/like`, {}, { headers: { Cookie: cookieHeader(reg) } });
  assert.deepEqual(unlikeAgain.body, { noteId: id, liked: false, likeCount: 0 });
  assert.equal(ctx.app.db.prepare('SELECT like_count FROM notes WHERE id = ?').get(id).like_count, 0);

  const missing = await ctx.post('/api/notes/99999/like', {});
  assert.equal(missing.status, 404);
  assert.equal((await ctx.post('/api/notes/abc/like', {})).status, 404);
});

test('malformed JSON and oversized bodies are handled cleanly', async (t) => {
  const ctx = await withApp(t);
  const badJson = await ctx.req('POST', '/api/auth/login', {
    rawBody: '{"username": ',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(badJson.status, 400);
  assert.ok(badJson.body.error);

  const tooBig = await ctx.req('POST', '/api/auth/login', {
    rawBody: JSON.stringify({ username: 'x'.repeat(300 * 1024), password: 'secret123' }),
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(tooBig.status, 413);
});

test('HEAD / and HEAD /api/health preserve headers with empty bodies alongside GET baselines', async (t) => {
  const ctx = await withApp(t);
  fs.mkdirSync(ctx.publicDir, { recursive: true });
  const html = '<h1>blacknote</h1>';
  fs.writeFileSync(path.join(ctx.publicDir, 'index.html'), html);

  const headRoot = await ctx.req('HEAD', '/');
  assert.equal(headRoot.status, 200);
  assert.equal(headRoot.text, '');
  assert.equal(headRoot.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(headRoot.headers.get('cache-control'), 'no-cache');

  const getRoot = await ctx.get('/');
  assert.equal(getRoot.status, 200);
  assert.equal(getRoot.text, html);
  assert.equal(getRoot.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(getRoot.headers.get('cache-control'), 'no-cache');

  const headHealth = await ctx.req('HEAD', '/api/health');
  assert.equal(headHealth.status, 200);
  assert.equal(headHealth.text, '');
  assert.equal(headHealth.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(headHealth.headers.get('cache-control'), 'no-store');

  const getHealth = await ctx.get('/api/health');
  assert.equal(getHealth.status, 200);
  assert.deepEqual(getHealth.body, { ok: true });
  assert.equal(getHealth.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(getHealth.headers.get('cache-control'), 'no-store');
  assert.deepEqual(headHealth.setCookies, getHealth.setCookies);

  const unknownApi = await ctx.req('HEAD', '/api/unknown');
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.text, '');

  const disallowedStatic = await ctx.post('/', {});
  assert.equal(disallowedStatic.status, 405);
});
