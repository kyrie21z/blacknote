import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { seedIfEmpty } from '../src/seed.js';
import { verifyPassword } from '../src/auth.js';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-persist-'));
  return { dir, dbPath: path.join(dir, 'data', 'blacknote.db') };
}

async function startApp(dbPath) {
  const app = createApp({ dbPath });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const req = async (method, urlPath, body, cookie) => {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + urlPath, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return {
      status: res.status,
      body: await res.json(),
      cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '),
    };
  };
  return { app, req };
}

function mergeCookies(...responses) {
  const map = new Map();
  for (const r of responses) {
    if (!r.cookie) continue;
    for (const part of r.cookie.split('; ')) {
      const idx = part.indexOf('=');
      if (idx > 0) map.set(part.slice(0, idx), part.slice(idx + 1));
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

test('cold-start seed populates 4 authors and 6 rich notes with distinct latest/popular order', (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase(dbPath);
  t.after(() => db.close());

  const first = seedIfEmpty(db);
  assert.deepEqual(first, { seeded: true });
  const second = seedIfEmpty(db);
  assert.deepEqual(second, { seeded: false });

  const users = db.prepare('SELECT * FROM users').all();
  const notes = db.prepare('SELECT * FROM notes ORDER BY id ASC').all();
  const likes = db.prepare('SELECT COUNT(*) AS c FROM note_likes').get().c;
  assert.equal(users.length, 4);
  assert.equal(notes.length, 6);
  assert.equal(likes, notes.reduce((sum, n) => sum + n.like_count, 0));

  for (const user of users) {
    assert.match(user.password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
    assert.equal(verifyPassword('blacknote123', user.password_hash), true);
    assert.equal(verifyPassword('wrongpass', user.password_hash), false);
  }

  const timestamps = new Set(notes.map((n) => n.created_at));
  assert.equal(timestamps.size, 6);

  for (const note of notes) {
    assert.match(note.content, /^#{1,6}\s+/m, `heading missing in note ${note.id}`);
    assert.match(note.content, /^[-*+]\s+/m, `bullet missing in note ${note.id}`);
    assert.match(note.content, /`[^`]+`/, `inline code missing in note ${note.id}`);
    assert.match(note.content, /```[a-z]+\n[\s\S]*?\n```/, `code fence missing in note ${note.id}`);
    assert.ok(note.summary.length > 0 && note.summary.length <= 140);
    assert.ok(note.like_count >= 0);
    const tags = db.prepare('SELECT tag FROM note_tags WHERE note_id = ?').all(note.id);
    assert.ok(tags.length >= 1 && tags.length <= 5);
  }

  const allTags = new Set(
    db.prepare('SELECT tag FROM note_tags').all().map((r) => r.tag.toLowerCase())
  );
  for (const tag of ['llm', 'systems', 'algorithms', 'papers']) {
    assert.ok(allTags.has(tag), `missing preset tag ${tag}`);
  }

  const latest = db.prepare('SELECT id FROM notes ORDER BY created_at DESC, id DESC').all().map((r) => r.id);
  const popular = db
    .prepare('SELECT id FROM notes ORDER BY like_count DESC, created_at DESC, id DESC')
    .all()
    .map((r) => r.id);
  assert.notDeepEqual(latest, popular);
  assert.equal(latest[0], 6);
  assert.equal(popular[0], 1);
  assert.ok(notes.find((n) => n.id === 1).like_count >= 50);
  assert.ok(notes.find((n) => n.id === 6).like_count <= 10);
});

test('full server close and restart preserves seed, sessions, notes and both user/visitor likes', async (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startApp(dbPath);
  const reg = await first.req('POST', '/api/auth/register', {
    username: 'restart_user',
    password: 'secret123',
  });
  assert.equal(reg.status, 201);
  const userCookie = mergeCookies(reg);

  const created = await first.req(
    'POST',
    '/api/notes',
    {
      title: '重启后依然存在的笔记',
      content: '# 持久化\n\n- `WAL` 模式\n\n```js\nconsole.log("ok");\n```',
      tags: ['LLM', 'persist-check'],
    },
    userCookie
  );
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  const userLike = await first.req('POST', '/api/notes/1/like', {}, userCookie);
  assert.deepEqual(userLike.body, { noteId: 1, liked: true, likeCount: 59 });

  const visitorLike = await first.req('POST', '/api/notes/2/like', {});
  assert.deepEqual(visitorLike.body, { noteId: 2, liked: true, likeCount: 43 });
  const visitorCookie = mergeCookies(visitorLike);

  const beforeCounts = {
    users: first.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
    notes: first.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c,
    likes: first.app.db.prepare('SELECT COUNT(*) AS c FROM note_likes').get().c,
  };
  const beforeNotes = first.app.db
    .prepare('SELECT id, title, created_at, like_count FROM notes ORDER BY id')
    .all();
  await first.app.close();

  const second = await startApp(dbPath);
  t.after(() => second.app.close());

  const afterCounts = {
    users: second.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
    notes: second.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c,
    likes: second.app.db.prepare('SELECT COUNT(*) AS c FROM note_likes').get().c,
  };
  assert.deepEqual(afterCounts, beforeCounts);
  const afterNotes = second.app.db
    .prepare('SELECT id, title, created_at, like_count FROM notes ORDER BY id')
    .all();
  assert.deepEqual(afterNotes, beforeNotes);

  const me = await second.req('GET', '/api/auth/me', undefined, userCookie);
  assert.deepEqual(me.body, {
    authenticated: true,
    user: { id: reg.body.user.id, username: 'restart_user' },
  });

  const detail = await second.req('GET', `/api/notes/${noteId}`, undefined, userCookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.note.title, '重启后依然存在的笔记');
  assert.equal(detail.body.note.authorUsername, 'restart_user');
  assert.deepEqual(detail.body.note.tags, ['LLM', 'persist-check']);

  const note1 = await second.req('GET', '/api/notes/1', undefined, userCookie);
  assert.equal(note1.body.note.likeCount, 59);
  assert.equal(note1.body.note.liked, true);

  const note2 = await second.req('GET', '/api/notes/2', undefined, visitorCookie);
  assert.equal(note2.body.note.likeCount, 43);
  assert.equal(note2.body.note.liked, true);

  const unlikeUser = await second.req('POST', '/api/notes/1/like', {}, userCookie);
  assert.deepEqual(unlikeUser.body, { noteId: 1, liked: false, likeCount: 58 });

  const unlikeVisitor = await second.req('POST', '/api/notes/2/like', {}, visitorCookie);
  assert.deepEqual(unlikeVisitor.body, { noteId: 2, liked: false, likeCount: 42 });
});

test('a database containing only one user does not trigger reseeding on restart', async (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const setup = openDatabase(dbPath);
  setup
    .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run('solo', `${'a'.repeat(32)}:${'f'.repeat(128)}`, '2026-01-01T00:00:00.000Z');
  setup.close();

  const first = await startApp(dbPath);
  assert.equal(first.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
  assert.equal(first.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 0);
  assert.deepEqual(seedIfEmpty(first.app.db), { seeded: false });
  const notesRes = await first.req('GET', '/api/notes');
  assert.equal(notesRes.body.total, 0);
  await first.app.close();

  const second = await startApp(dbPath);
  t.after(() => second.app.close());
  assert.equal(second.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
  assert.equal(second.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 0);
  assert.equal(second.app.db.prepare('SELECT username FROM users').get().username, 'solo');
  assert.deepEqual(seedIfEmpty(second.app.db), { seeded: false });
});
