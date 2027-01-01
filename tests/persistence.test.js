import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { seedIfEmpty, ORIGINAL_SEED_NOTES, MAIN_CS_TAGS } from '../src/seed.js';
import { verifyPassword } from '../src/auth.js';
import { generateEditorialPng, validateAndInspectImage } from '../src/images.js';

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

test('cold-start seed populates 15 authors and 65 rich notes with distinct latest/popular order and preserves original notes 1..6', (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase(dbPath);
  t.after(() => db.close());

  const first = seedIfEmpty(db);
  assert.deepEqual(first, { seeded: true });
  const second = seedIfEmpty(db);
  assert.deepEqual(second, { seeded: false });

  const users = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
  const notes = db.prepare('SELECT * FROM notes ORDER BY id ASC').all();
  const likes = db.prepare('SELECT COUNT(*) AS c FROM note_likes').get().c;
  assert.equal(users.length, 15);
  assert.equal(notes.length, 65);
  assert.equal(likes, notes.reduce((sum, n) => sum + n.like_count, 0));

  for (const user of users) {
    assert.match(user.password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
    assert.equal(verifyPassword('blacknote123', user.password_hash), true);
    assert.equal(verifyPassword('wrongpass', user.password_hash), false);
    assert.ok(typeof user.bio === 'string' && user.bio.trim().length > 0, `missing bio for ${user.username}`);
  }

  const timestamps = new Set(notes.map((n) => n.created_at));
  assert.equal(timestamps.size, 65);

  const likeCountByNote = new Map(
    db
      .prepare('SELECT note_id, COUNT(*) AS c FROM note_likes GROUP BY note_id')
      .all()
      .map((r) => [r.note_id, r.c])
  );

  for (const note of notes) {
    assert.ok(note.summary.length > 0 && note.summary.length <= 140);
    assert.ok(note.like_count >= 0);
    assert.equal(
      note.like_count,
      likeCountByNote.get(note.id) || 0,
      `like_count parity mismatch on note ${note.id}`
    );
    const tags = db.prepare('SELECT tag FROM note_tags WHERE note_id = ?').all(note.id);
    assert.ok(tags.length >= 1 && tags.length <= 5);
  }

  // Original notes 1..6 preserve exact IDs, titles, like_counts, and rich markdown structure.
  const expectedOriginalLikes = [58, 42, 42, 27, 19, 9];
  for (let i = 0; i < ORIGINAL_SEED_NOTES.length; i += 1) {
    const note = notes[i];
    assert.equal(note.id, i + 1);
    assert.equal(note.title, ORIGINAL_SEED_NOTES[i].title);
    assert.equal(note.like_count, expectedOriginalLikes[i]);
    assert.match(note.content, /^#{1,6}\s+/m, `heading missing in note ${note.id}`);
    assert.match(note.content, /^[-*+]\s+/m, `bullet missing in note ${note.id}`);
    assert.match(note.content, /`[^`]+`/, `inline code missing in note ${note.id}`);
    assert.match(note.content, /```[a-z]+\n[\s\S]*?\n```/, `code fence missing in note ${note.id}`);
  }

  const allTags = new Set(
    db.prepare('SELECT tag FROM note_tags').all().map((r) => r.tag.toLowerCase())
  );
  for (const tag of MAIN_CS_TAGS) {
    assert.ok(allTags.has(tag.toLowerCase()), `missing main tag ${tag}`);
  }

  const latest = db.prepare('SELECT id FROM notes ORDER BY created_at DESC, id DESC').all().map((r) => r.id);
  const popular = db
    .prepare('SELECT id FROM notes ORDER BY like_count DESC, created_at DESC, id DESC')
    .all()
    .map((r) => r.id);
  assert.notDeepEqual(latest, popular);

  const origLatest = db
    .prepare('SELECT id FROM notes WHERE id <= 6 ORDER BY created_at DESC, id DESC')
    .all()
    .map((r) => r.id);
  const origPopular = db
    .prepare('SELECT id FROM notes WHERE id <= 6 ORDER BY like_count DESC, created_at DESC, id DESC')
    .all()
    .map((r) => r.id);
  assert.deepEqual(origLatest, [6, 5, 4, 3, 2, 1]);
  assert.deepEqual(origPopular, [1, 3, 2, 4, 5, 6]);
});

test('full server close and restart preserves seed, sessions, notes and both user/visitor likes', async (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startApp(dbPath);
  let reg;
  let userCookie;
  let noteId;
  let visitorCookie;
  let beforeCounts;
  let beforeNotes;
  try {
    reg = await first.req('POST', '/api/auth/register', {
      username: 'restart_user',
      password: 'secret123',
    });
    assert.equal(reg.status, 201);
    userCookie = mergeCookies(reg);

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
    noteId = created.body.note.id;

    const userLike = await first.req('POST', '/api/notes/1/like', {}, userCookie);
    assert.deepEqual(userLike.body, { noteId: 1, liked: true, likeCount: 59 });

    const visitorLike = await first.req('POST', '/api/notes/2/like', {});
    assert.deepEqual(visitorLike.body, { noteId: 2, liked: true, likeCount: 43 });
    visitorCookie = mergeCookies(visitorLike);

    beforeCounts = {
      users: first.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
      notes: first.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c,
      likes: first.app.db.prepare('SELECT COUNT(*) AS c FROM note_likes').get().c,
    };
    beforeNotes = first.app.db
      .prepare('SELECT id, title, created_at, like_count FROM notes ORDER BY id')
      .all();
  } finally {
    await first.app.close();
  }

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
  try {
    assert.equal(first.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
    assert.equal(first.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 0);
    assert.deepEqual(seedIfEmpty(first.app.db), { seeded: false });
    const notesRes = await first.req('GET', '/api/notes');
    assert.equal(notesRes.body.total, 0);
  } finally {
    await first.app.close();
  }

  const second = await startApp(dbPath);
  t.after(() => second.app.close());
  assert.equal(second.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
  assert.equal(second.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 0);
  assert.equal(second.app.db.prepare('SELECT username FROM users').get().username, 'solo');
  assert.deepEqual(seedIfEmpty(second.app.db), { seeded: false });
});

test('cold-start seed attaches deterministic monochrome PNGs to 24 of 65 notes and preserves original 7 images', async (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const app = createApp({ dbPath });
  t.after(() => app.close());
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const notes = [];
  let offset = 0;
  while (true) {
    const listRes = await fetch(`${base}/api/notes?sort=latest&limit=50&offset=${offset}`);
    assert.equal(listRes.status, 200);
    const body = await listRes.json();
    notes.push(...body.notes);
    if (!body.hasMore) break;
    offset = body.nextOffset;
  }
  assert.equal(notes.length, 65);

  const byId = new Map(notes.map((n) => [n.id, n]));
  const withImages = notes.filter((n) => n.images.length > 0);
  const textOnly = notes.filter((n) => n.images.length === 0);
  const totalImages = notes.reduce((sum, n) => sum + n.images.length, 0);
  assert.equal(withImages.length, 24);
  assert.equal(textOnly.length, 41);
  assert.equal(totalImages, 39);

  // Verify exact counts & aspect orientations
  assert.equal(byId.get(1).images.length, 3);
  assert.ok(byId.get(1).images.every((i) => i.width === 600 && i.height === 800));
  assert.equal(byId.get(2).images.length, 1);
  assert.equal(byId.get(2).images[0].width, 640);
  assert.equal(byId.get(2).images[0].height, 640);
  assert.equal(byId.get(3).images.length, 0);
  assert.equal(byId.get(3).coverImage, null);
  assert.equal(byId.get(4).images.length, 1);
  assert.equal(byId.get(4).images[0].width, 800);
  assert.equal(byId.get(4).images[0].height, 480);
  assert.equal(byId.get(5).images.length, 0);
  assert.equal(byId.get(5).coverImage, null);
  assert.equal(byId.get(6).images.length, 2);
  assert.ok(byId.get(6).images.every((i) => i.width === 600 && i.height === 760));

  for (const note of withImages) {
    assert.deepEqual(note.coverImage, note.images[0]);
    for (const img of note.images) {
      assert.equal(img.isSeed, true);
      assert.equal(img.mimeType, 'image/png');
      const imgRes = await fetch(`${base}${img.url}`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get('content-type'), 'image/png');
      assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');
      const buf = Buffer.from(await imgRes.arrayBuffer());
      const check = validateAndInspectImage(buf, {
        declaredMime: 'image/png',
        originalFilename: img.filename,
      });
      assert.equal(check.ok, true);
      assert.equal(check.width, img.width);
      assert.equal(check.height, img.height);
    }
  }
});

test('server restart preserves uploaded images, bindings, order, direct links, and prevents seed duplication', async (t) => {
  const { dir, dbPath } = makeTempDb();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startApp(dbPath);
  const imgA = generateEditorialPng({ width: 80, height: 60, variant: 0 });
  const imgB = generateEditorialPng({ width: 50, height: 90, variant: 1 });
  let reversedIds;
  let noteId;
  try {
    const firstBase = `http://127.0.0.1:${first.app.server.address().port}`;
    const reg = await first.req('POST', '/api/auth/register', {
      username: 'img_persist',
      password: 'secret123',
    });
    assert.equal(reg.status, 201);
    const userCookie = mergeCookies(reg);

    const boundary = '----PersistBoundary';
    const mpBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
      imgA,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="b.png"\r\nContent-Type: image/png\r\n\r\n`),
      imgB,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const upRes = await fetch(`${firstBase}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        Cookie: userCookie,
      },
      body: mpBody,
    });
    assert.equal(upRes.status, 201);
    const uploaded = (await upRes.json()).images;
    assert.equal(uploaded.length, 2);

    // Bind in reversed order [B, A]
    reversedIds = [uploaded[1].id, uploaded[0].id];
    const created = await first.req(
      'POST',
      '/api/notes',
      {
        title: '重启后图片仍在',
        content: '图集持久化验证',
        tags: ['Systems'],
        imageIds: reversedIds,
      },
      userCookie
    );
    assert.equal(created.status, 201);
    noteId = created.body.note.id;
    const seedCountBefore = first.app.db
      .prepare('SELECT COUNT(*) AS c FROM note_images WHERE is_seed = 1')
      .get().c;
    assert.equal(seedCountBefore, 39);
  } finally {
    await first.app.close();
  }

  // Cold restart
  const second = await startApp(dbPath);
  t.after(() => second.app.close());
  const secondBase = `http://127.0.0.1:${second.app.server.address().port}`;

  const seedCountAfter = second.app.db
    .prepare('SELECT COUNT(*) AS c FROM note_images WHERE is_seed = 1')
    .get().c;
  const totalNotesAfter = second.app.db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  assert.equal(seedCountAfter, 39);
  assert.equal(totalNotesAfter, 66);

  const detail = await second.req('GET', `/api/notes/${noteId}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(
    detail.body.note.images.map((i) => i.id),
    reversedIds
  );
  assert.equal(detail.body.note.coverImage.id, reversedIds[0]);

  const directB = await fetch(`${secondBase}${detail.body.note.images[0].url}`);
  assert.equal(directB.status, 200);
  assert.deepEqual(Buffer.from(await directB.arrayBuffer()), imgB);

  const directA = await fetch(`${secondBase}${detail.body.note.images[1].url}`);
  assert.equal(directA.status, 200);
  assert.deepEqual(Buffer.from(await directA.arrayBuffer()), imgA);
});
