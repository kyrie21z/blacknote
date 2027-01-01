import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { extractPlainSummary } from '../src/markdown.js';

function cookieHeader(res) {
  return res.setCookies.map((c) => c.split(';')[0]).join('; ');
}

async function startApp({ dbPath, publicDir }) {
  const app = createApp({ dbPath, publicDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const req = async (method, urlPath, { body, cookie, headers = {}, rawBody } = {}) => {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
    } else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, { method, headers: h, body: payload });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Non-JSON response.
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
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
    put: (p, body, opts = {}) => req('PUT', p, { ...opts, body }),
    del: (p, opts = {}) => req('DELETE', p, opts),
    close: () => app.close(),
  };
}

async function withApp(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-edit-del-'));
  const dbPath = options.dbPath || path.join(dir, 'app.db');
  const publicDir = options.publicDir || path.join(dir, 'public');
  const ctx = await startApp({ dbPath, publicDir });

  t.after(async () => {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { ...ctx, dir, dbPath, publicDir };
}

async function registerUser(ctx, username, password = 'password123') {
  const res = await ctx.post('/api/auth/register', { username, password });
  assert.equal(res.status, 201);
  return { user: res.body.user, cookie: cookieHeader(res) };
}

test('unauthenticated PUT and DELETE return 401 without mutating data', async (t) => {
  const ctx = await withApp(t);
  const author = await registerUser(ctx, 'alice');
  const created = await ctx.post(
    '/api/notes',
    { title: 'Original Title', content: '# Body\nkeep me', tags: ['LLM', 'Notes'] },
    { cookie: author.cookie }
  );
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  const putRes = await ctx.put(`/api/notes/${noteId}`, {
    title: 'Hacked',
    content: 'Hacked content',
    tags: ['Hacked'],
  });
  assert.equal(putRes.status, 401);
  assert.deepEqual(putRes.body, { error: '请先登录后再编辑笔记' });

  const delRes = await ctx.del(`/api/notes/${noteId}`);
  assert.equal(delRes.status, 401);
  assert.deepEqual(delRes.body, { error: '请先登录后再删除笔记' });

  const after = await ctx.get(`/api/notes/${noteId}`);
  assert.equal(after.status, 200);
  assert.equal(after.body.note.title, 'Original Title');
  assert.equal(after.body.note.content, '# Body\nkeep me');
  assert.deepEqual(after.body.note.tags, ['LLM', 'Notes']);
  assert.equal(after.body.note.updatedAt, null);
});

test('non-author PUT and DELETE strictly return 403 and preserve all data', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');

  const created = await ctx.post(
    '/api/notes',
    { title: 'Alice Note', content: 'Original content', tags: ['Systems', 'Custom'] },
    { cookie: alice.cookie }
  );
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  const likeRes = await ctx.post(`/api/notes/${noteId}/like`, {}, { cookie: bob.cookie });
  assert.equal(likeRes.status, 200);
  const commentRes = await ctx.post(
    `/api/notes/${noteId}/comments`,
    { content: 'Keep this comment' },
    { cookie: bob.cookie }
  );
  assert.equal(commentRes.status, 201);

  const putOther = await ctx.put(
    `/api/notes/${noteId}`,
    { title: 'Tampered', content: 'Tampered', tags: ['Bad'] },
    { cookie: bob.cookie }
  );
  assert.equal(putOther.status, 403);
  assert.deepEqual(putOther.body, { error: '无权编辑该笔记' });

  const delOther = await ctx.del(`/api/notes/${noteId}`, { cookie: bob.cookie });
  assert.equal(delOther.status, 403);
  assert.deepEqual(delOther.body, { error: '无权删除该笔记' });

  const seedBefore = await ctx.get('/api/notes/1');
  assert.equal(seedBefore.status, 200);

  const putSeed = await ctx.put(
    '/api/notes/1',
    { title: 'Hijack seed', content: 'Hijack seed', tags: ['LLM'] },
    { cookie: bob.cookie }
  );
  assert.equal(putSeed.status, 403);
  assert.deepEqual(putSeed.body, { error: '无权编辑该笔记' });

  const delSeed = await ctx.del('/api/notes/1', { cookie: bob.cookie });
  assert.equal(delSeed.status, 403);
  assert.deepEqual(delSeed.body, { error: '无权删除该笔记' });

  const afterAlice = await ctx.get(`/api/notes/${noteId}`, { cookie: alice.cookie });
  assert.equal(afterAlice.status, 200);
  assert.equal(afterAlice.body.note.title, 'Alice Note');
  assert.equal(afterAlice.body.note.content, 'Original content');
  assert.deepEqual(afterAlice.body.note.tags, ['Systems', 'Custom']);
  assert.equal(afterAlice.body.note.updatedAt, null);
  assert.equal(afterAlice.body.note.likeCount, 1);
  assert.equal(afterAlice.body.note.commentCount, 1);

  const seedAfter = await ctx.get('/api/notes/1');
  assert.equal(seedAfter.body.note.title, seedBefore.body.note.title);
  assert.equal(seedAfter.body.note.content, seedBefore.body.note.content);
  assert.deepEqual(seedAfter.body.note.tags, seedBefore.body.note.tags);
  assert.equal(seedAfter.body.note.updatedAt, null);
});

test('invalid and non-existent noteId return 404 JSON on GET, PUT, and DELETE', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');

  for (const invalidId of ['999999', 'abc', '0', '-1']) {
    const getRes = await ctx.get(`/api/notes/${invalidId}`);
    assert.equal(getRes.status, 404, `GET ${invalidId}`);
    assert.deepEqual(getRes.body, { error: '笔记不存在' });

    const putRes = await ctx.put(
      `/api/notes/${invalidId}`,
      { title: 'Valid', content: 'Valid', tags: ['LLM'] },
      { cookie: alice.cookie }
    );
    assert.equal(putRes.status, 404, `PUT ${invalidId}`);
    assert.deepEqual(putRes.body, { error: '笔记不存在' });

    const delRes = await ctx.del(`/api/notes/${invalidId}`, { cookie: alice.cookie });
    assert.equal(delRes.status, 404, `DELETE ${invalidId}`);
    assert.deepEqual(delRes.body, { error: '笔记不存在' });
  }
});

test('author PUT validation failures return 400 and leave note unchanged', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const created = await ctx.post(
    '/api/notes',
    { title: 'Stable Title', content: 'Stable Content', tags: ['LLM'] },
    { cookie: alice.cookie }
  );
  const noteId = created.body.note.id;

  const invalidPayloads = [
    { title: '   ', content: 'Body', tags: ['LLM'] },
    { title: 'Valid', content: '   ', tags: ['LLM'] },
    { title: 'Valid', content: 'Body', tags: [] },
    { title: 'Valid', content: 'Body', tags: ['   '] },
    { title: 'a'.repeat(121), content: 'Body', tags: ['LLM'] },
    {
      title: 'Valid',
      content: 'Body',
      tags: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
    },
  ];

  for (const payload of invalidPayloads) {
    const res = await ctx.put(`/api/notes/${noteId}`, payload, { cookie: alice.cookie });
    assert.equal(res.status, 400);
    assert.equal(typeof res.body.error, 'string');
    assert.equal(typeof res.body.errors, 'object');
  }

  const badJson = await ctx.put(`/api/notes/${noteId}`, undefined, {
    cookie: alice.cookie,
    headers: { 'Content-Type': 'application/json' },
    rawBody: '{not-json',
  });
  assert.equal(badJson.status, 400);

  const after = await ctx.get(`/api/notes/${noteId}`, { cookie: alice.cookie });
  assert.equal(after.status, 200);
  assert.equal(after.body.note.title, 'Stable Title');
  assert.equal(after.body.note.content, 'Stable Content');
  assert.deepEqual(after.body.note.tags, ['LLM']);
  assert.equal(after.body.note.updatedAt, null);
});

test('author PUT updates content, summary, normalized tags, updatedAt and ignores forged fields', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');

  const created = await ctx.post(
    '/api/notes',
    { title: 'Initial', content: '# Old\nold body', tags: ['LLM', 'OldTag'] },
    { cookie: alice.cookie }
  );
  assert.equal(created.status, 201);
  const original = created.body.note;
  assert.equal(original.authorId, alice.user.id);
  assert.equal(original.updatedAt, null);
  assert.equal(original.canEdit, true);
  assert.equal(original.canDelete, true);

  const likeRes = await ctx.post(`/api/notes/${original.id}/like`, {}, { cookie: alice.cookie });
  assert.equal(likeRes.status, 200);
  const commentRes = await ctx.post(
    `/api/notes/${original.id}/comments`,
    { content: 'Nice note' },
    { cookie: bob.cookie }
  );
  assert.equal(commentRes.status, 201);

  const newContent = '# Updated Heading\n\nNew **markdown** content with details.';
  const putRes = await ctx.put(
    `/api/notes/${original.id}`,
    {
      title: '  Updated Title  ',
      content: newContent,
      tags: ['llm', 'Systems', 'systems', '  New   Tag  '],
      authorId: bob.user.id,
      authorUsername: bob.user.username,
      likeCount: 9999,
      createdAt: '1999-01-01T00:00:00.000Z',
    },
    { cookie: alice.cookie }
  );

  assert.equal(putRes.status, 200);
  const updated = putRes.body.note;
  assert.equal(updated.id, original.id);
  assert.equal(updated.title, 'Updated Title');
  assert.equal(updated.content, newContent);
  assert.equal(updated.summary, extractPlainSummary(newContent));
  assert.deepEqual(updated.tags, ['LLM', 'Systems', 'New Tag']);
  assert.equal(updated.authorId, alice.user.id);
  assert.equal(updated.authorUsername, alice.user.username);
  assert.equal(updated.likeCount, 1);
  assert.equal(updated.liked, true);
  assert.equal(updated.commentCount, 1);
  assert.equal(updated.createdAt, original.createdAt);
  assert.equal(typeof updated.updatedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(updated.updatedAt)));
  assert.equal(updated.canEdit, true);
  assert.equal(updated.canDelete, true);

  const tagRows = ctx.app.db
    .prepare('SELECT tag, tag_norm, position FROM note_tags WHERE note_id = ? ORDER BY position ASC')
    .all(original.id)
    .map((row) => ({ tag: row.tag, tag_norm: row.tag_norm, position: row.position }));
  assert.deepEqual(tagRows, [
    { tag: 'LLM', tag_norm: 'llm', position: 0 },
    { tag: 'Systems', tag_norm: 'systems', position: 1 },
    { tag: 'New Tag', tag_norm: 'new tag', position: 2 },
  ]);

  const tagsRes = await ctx.get('/api/tags');
  const tagNames = new Set(tagsRes.body.tags.map((tag) => tag.name));
  assert.equal(tagNames.has('OldTag'), false);
  assert.equal(tagNames.has('New Tag'), true);
});

test('GET /api/notes and GET /api/notes/:id expose accurate authorId, updatedAt, canEdit, canDelete', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');

  const created = await ctx.post(
    '/api/notes',
    { title: 'PermissionCheck UniqueTitle', content: 'Permission check content', tags: ['LLM'] },
    { cookie: alice.cookie }
  );
  const noteId = created.body.note.id;

  const checkPermissions = (note, expectedCanManage) => {
    assert.equal(note.authorId, alice.user.id);
    assert.equal(note.updatedAt, null);
    assert.equal(note.canEdit, expectedCanManage);
    assert.equal(note.canDelete, expectedCanManage);
  };

  for (const [label, cookie, expected] of [
    ['author', alice.cookie, true],
    ['non-author', bob.cookie, false],
    ['visitor', undefined, false],
  ]) {
    const detail = await ctx.get(`/api/notes/${noteId}`, { cookie });
    assert.equal(detail.status, 200, label);
    checkPermissions(detail.body.note, expected);

    const listLatest = await ctx.get('/api/notes?sort=latest', { cookie });
    checkPermissions(listLatest.body.notes.find((n) => n.id === noteId), expected);

    const listPopular = await ctx.get('/api/notes?sort=popular&q=PermissionCheck', { cookie });
    checkPermissions(listPopular.body.notes.find((n) => n.id === noteId), expected);

    const listRel = await ctx.get('/api/notes?sort=relevant&q=PermissionCheck', { cookie });
    checkPermissions(listRel.body.notes.find((n) => n.id === noteId), expected);
  }
});

test('author DELETE cascades note_tags, note_likes, comments, comment_likes and updates tag counts', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');

  const created = await ctx.post(
    '/api/notes',
    { title: 'To Be Deleted', content: 'Bye world', tags: ['LLM', 'TempCascadeTag'] },
    { cookie: alice.cookie }
  );
  const noteId = created.body.note.id;

  await ctx.post(`/api/notes/${noteId}/like`, {}, { cookie: alice.cookie });
  await ctx.post(`/api/notes/${noteId}/like`, {}, { cookie: bob.cookie });

  const topComment = (
    await ctx.post(`/api/notes/${noteId}/comments`, { content: 'Top comment' }, { cookie: bob.cookie })
  ).body.comment;
  const reply = (
    await ctx.post(
      `/api/notes/${noteId}/comments`,
      { content: 'Reply comment', parentId: topComment.id },
      { cookie: alice.cookie }
    )
  ).body.comment;
  await ctx.post(`/api/comments/${topComment.id}/like`, {}, { cookie: alice.cookie });
  await ctx.post(`/api/comments/${reply.id}/like`, {}, { cookie: bob.cookie });

  const tagsBefore = await ctx.get('/api/tags');
  const llmBefore = tagsBefore.body.tags.find((tag) => tag.name === 'LLM').count;
  assert.equal(tagsBefore.body.tags.find((tag) => tag.name === 'TempCascadeTag').count, 1);

  const delRes = await ctx.del(`/api/notes/${noteId}`, { cookie: alice.cookie });
  assert.equal(delRes.status, 200);
  assert.deepEqual(delRes.body, { ok: true, noteId });

  assert.equal((await ctx.get(`/api/notes/${noteId}`)).status, 404);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM notes WHERE id = ?').get(noteId).c, 0);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM note_tags WHERE note_id = ?').get(noteId).c, 0);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM note_likes WHERE note_id = ?').get(noteId).c, 0);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comments WHERE note_id = ?').get(noteId).c, 0);
  assert.equal(
    ctx.app.db
      .prepare('SELECT COUNT(*) AS c FROM comment_likes WHERE comment_id IN (?, ?)')
      .get(topComment.id, reply.id).c,
    0
  );

  const tagsAfter = await ctx.get('/api/tags');
  assert.equal(tagsAfter.body.tags.find((tag) => tag.name === 'LLM').count, llmBefore - 1);
  assert.equal(tagsAfter.body.tags.find((tag) => tag.name === 'TempCascadeTag'), undefined);
});

test('openDatabase safely migrates legacy notes table missing updated_at column', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-migrate-'));
  const dbPath = path.join(dir, 'legacy.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      summary TEXT NOT NULL,
      author_id INTEGER NOT NULL REFERENCES users(id),
      author_username TEXT NOT NULL,
      like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_notes_created ON notes(created_at DESC, id DESC);
  `);
  legacy
    .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run('legacy_user', 'dummyhash', '2026-01-01T00:00:00.000Z');
  legacy
    .prepare(
      'INSERT INTO notes (title, content, summary, author_id, author_username, like_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run('Legacy Note', 'Legacy body', 'Legacy body', 1, 'legacy_user', 5, '2026-01-02T00:00:00.000Z');
  legacy.close();

  const migrated = openDatabase(dbPath);
  const cols = migrated.prepare('PRAGMA table_info(notes)').all().map((c) => c.name);
  assert.ok(cols.includes('updated_at'));

  const row = migrated.prepare('SELECT * FROM notes WHERE id = 1').get();
  assert.equal(row.title, 'Legacy Note');
  assert.equal(row.like_count, 5);
  assert.equal(row.updated_at, null);

  const indexes = migrated
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notes'")
    .all()
    .map((i) => i.name);
  assert.ok(indexes.includes('idx_notes_created'));
  assert.ok(indexes.includes('idx_notes_popular'));
  migrated.close();

  // Re-opening via createApp works cleanly and preserves legacy note.
  const ctx = await startApp({ dbPath, publicDir: path.join(dir, 'public') });
  t.after(() => ctx.close());

  const legacyRes = await ctx.get('/api/notes/1');
  assert.equal(legacyRes.status, 200);
  assert.equal(legacyRes.body.note.title, 'Legacy Note');
  assert.equal(legacyRes.body.note.authorId, 1);
  assert.equal(legacyRes.body.note.updatedAt, null);
  assert.equal(legacyRes.body.note.canEdit, false);
  assert.equal(legacyRes.body.note.canDelete, false);
});

test('note edits and deletions persist across createApp restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-persist-edit-del-'));
  const dbPath = path.join(dir, 'persist.db');
  const publicDir = path.join(dir, 'public');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startApp({ dbPath, publicDir });
  const alice = await registerUser(first, 'alice');
  const kept = (
    await first.post(
      '/api/notes',
      { title: 'Before Edit', content: 'Old body', tags: ['LLM', 'Old'] },
      { cookie: alice.cookie }
    )
  ).body.note;
  const removed = (
    await first.post(
      '/api/notes',
      { title: 'Remove Me', content: 'Gone soon', tags: ['Systems'] },
      { cookie: alice.cookie }
    )
  ).body.note;

  const editRes = await first.put(
    `/api/notes/${kept.id}`,
    { title: 'After Edit', content: 'New persisted body', tags: ['LLM', 'Persisted'] },
    { cookie: alice.cookie }
  );
  assert.equal(editRes.status, 200);
  const expectedUpdatedAt = editRes.body.note.updatedAt;

  const delRes = await first.del(`/api/notes/${removed.id}`, { cookie: alice.cookie });
  assert.equal(delRes.status, 200);
  await first.close();

  const second = await startApp({ dbPath, publicDir });
  t.after(() => second.close());

  const loginRes = await second.post('/api/auth/login', {
    username: 'alice',
    password: 'password123',
  });
  assert.equal(loginRes.status, 200);
  const cookie = cookieHeader(loginRes);

  const keptAfter = await second.get(`/api/notes/${kept.id}`, { cookie });
  assert.equal(keptAfter.status, 200);
  assert.equal(keptAfter.body.note.title, 'After Edit');
  assert.equal(keptAfter.body.note.content, 'New persisted body');
  assert.deepEqual(keptAfter.body.note.tags, ['LLM', 'Persisted']);
  assert.equal(keptAfter.body.note.updatedAt, expectedUpdatedAt);
  assert.equal(keptAfter.body.note.canEdit, true);
  assert.equal(keptAfter.body.note.canDelete, true);

  const removedAfter = await second.get(`/api/notes/${removed.id}`, { cookie });
  assert.equal(removedAfter.status, 404);
});

test('editing preserves bookmark state and deleting cascades bookmarks, comments, and likes cleanly', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');

  const created = await ctx.post(
    '/api/notes',
    { title: 'Cross Feature Note', content: '# Initial\nbody', tags: ['LLM', 'Systems'] },
    { cookie: alice.cookie }
  );
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  // Alice creates a custom folder and bookmarks her note into default + custom folder.
  const customFolderRes = await ctx.post(
    '/api/bookmarks/folders',
    { name: '旗舰收藏' },
    { cookie: alice.cookie }
  );
  assert.equal(customFolderRes.status, 201);
  const customFolderId = customFolderRes.body.folder.id;

  const foldersBefore = await ctx.get('/api/bookmarks/folders', { cookie: alice.cookie });
  assert.equal(foldersBefore.status, 200);
  const defaultFolderId = foldersBefore.body.folders.find((f) => f.isDefault).id;

  const aliceBm = await ctx.post(
    `/api/notes/${noteId}/bookmark`,
    { folderIds: [defaultFolderId, customFolderId] },
    { cookie: alice.cookie }
  );
  assert.equal(aliceBm.status, 200);
  assert.equal(aliceBm.body.bookmarked, true);
  assert.equal(aliceBm.body.bookmarkCount, 1);

  // Bob also bookmarks, likes, and posts a nested comment thread with comment likes.
  const bobBm = await ctx.post(`/api/notes/${noteId}/bookmark`, {}, { cookie: bob.cookie });
  assert.equal(bobBm.status, 200);
  assert.equal(bobBm.body.bookmarkCount, 2);

  const bobLike = await ctx.post(`/api/notes/${noteId}/like`, {}, { cookie: bob.cookie });
  assert.equal(bobLike.status, 200);

  const topComment = await ctx.post(
    `/api/notes/${noteId}/comments`,
    { content: 'Top level comment' },
    { cookie: bob.cookie }
  );
  assert.equal(topComment.status, 201);
  const replyComment = await ctx.post(
    `/api/notes/${noteId}/comments`,
    { content: 'Nested reply', parentId: topComment.body.comment.id },
    { cookie: alice.cookie }
  );
  assert.equal(replyComment.status, 201);
  const likeComment = await ctx.post(
    `/api/comments/${topComment.body.comment.id}/like`,
    {},
    { cookie: alice.cookie }
  );
  assert.equal(likeComment.status, 200);

  // Editing the note preserves bookmark metadata and updates bookmark feed entries.
  const edited = await ctx.put(
    `/api/notes/${noteId}`,
    { title: 'Cross Feature Note v2', content: '## Updated\nwith code', tags: ['LLM', 'CUDA'] },
    { cookie: alice.cookie }
  );
  assert.equal(edited.status, 200);
  assert.equal(edited.body.note.bookmarkCount, 2);
  assert.equal(edited.body.note.bookmarked, true);
  assert.deepEqual(
    edited.body.note.bookmarkedFolderIds.slice().sort((a, b) => a - b),
    [defaultFolderId, customFolderId].sort((a, b) => a - b)
  );
  assert.equal(edited.body.note.canEdit, true);
  assert.equal(edited.body.note.canDelete, true);
  assert.equal(edited.body.note.commentCount, 2);
  assert.equal(edited.body.note.likeCount, 1);

  const aliceBookmarks = await ctx.get(`/api/bookmarks?folderId=${customFolderId}`, {
    cookie: alice.cookie,
  });
  assert.equal(aliceBookmarks.status, 200);
  assert.equal(aliceBookmarks.body.notes.length, 1);
  assert.equal(aliceBookmarks.body.notes[0].title, 'Cross Feature Note v2');
  assert.equal(aliceBookmarks.body.notes[0].canEdit, true);
  assert.equal(aliceBookmarks.body.notes[0].canDelete, true);
  assert.ok(aliceBookmarks.body.notes[0].updatedAt);

  // Deleting the note cascades bookmarks, nested comments, comment likes, note likes, and tags without FK errors.
  const deleted = await ctx.del(`/api/notes/${noteId}`, { cookie: alice.cookie });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { ok: true, noteId });

  const aliceBookmarksAfter = await ctx.get('/api/bookmarks', { cookie: alice.cookie });
  assert.equal(aliceBookmarksAfter.status, 200);
  assert.equal(aliceBookmarksAfter.body.total, 0);

  const foldersAfter = await ctx.get('/api/bookmarks/folders', { cookie: alice.cookie });
  assert.equal(foldersAfter.status, 200);
  const customAfter = foldersAfter.body.folders.find((f) => f.id === customFolderId);
  assert.ok(customAfter);
  assert.equal(customAfter.noteCount, 0);

  const bobBookmarksAfter = await ctx.get('/api/bookmarks', { cookie: bob.cookie });
  assert.equal(bobBookmarksAfter.status, 200);
  assert.equal(bobBookmarksAfter.body.total, 0);

  // Inspect raw SQLite rows to guarantee zero orphaned records.
  const checkDb = new DatabaseSync(ctx.dbPath);
  t.after(() => checkDb.close());
  assert.equal(checkDb.prepare('SELECT COUNT(*) AS c FROM note_bookmarks WHERE note_id = ?').get(noteId).c, 0);
  assert.equal(checkDb.prepare('SELECT COUNT(*) AS c FROM comments WHERE note_id = ?').get(noteId).c, 0);
  assert.equal(
    checkDb
      .prepare('SELECT COUNT(*) AS c FROM comment_likes WHERE comment_id IN (?, ?)')
      .get(topComment.body.comment.id, replyComment.body.comment.id).c,
    0
  );
  assert.equal(
    checkDb
      .prepare('SELECT COUNT(*) AS c FROM comment_likes WHERE comment_id NOT IN (SELECT id FROM comments)')
      .get().c,
    0
  );
  assert.equal(checkDb.prepare('SELECT COUNT(*) AS c FROM note_likes WHERE note_id = ?').get(noteId).c, 0);
  assert.equal(checkDb.prepare('SELECT COUNT(*) AS c FROM note_tags WHERE note_id = ?').get(noteId).c, 0);
});
