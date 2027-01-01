import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import {
  validateBookmarkFolderInput,
  validateBookmarkUpdateInput,
} from '../src/validation.js';

async function startApp(dbPath) {
  const app = createApp({ dbPath });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const req = async (method, urlPath, { body, cookie, headers = {} } = {}) => {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    let payload;
    if (body !== undefined) {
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
      cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '),
    };
  };

  return {
    app,
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
    patch: (p, body, opts = {}) => req('PATCH', p, { ...opts, body }),
    del: (p, opts) => req('DELETE', p, opts),
  };
}

async function withApp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-bookmarks-'));
  const dbPath = path.join(dir, 'app.db');
  const ctx = await startApp(dbPath);
  t.after(async () => {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { ...ctx, dir, dbPath };
}

async function registerUser(ctx, username, password = 'secret123') {
  const res = await ctx.post('/api/auth/register', { username, password });
  assert.equal(res.status, 201);
  return { user: res.body.user, cookie: res.cookie };
}

async function createNote(
  ctx,
  cookie,
  { title = 'Bookmark Note', content = 'Body text', tags = ['LLM'] } = {}
) {
  const res = await ctx.post('/api/notes', { title, content, tags }, { cookie });
  assert.equal(res.status, 201);
  return res.body.note;
}

test('validateBookmarkFolderInput enforces trim, collapse, and length rules', () => {
  assert.deepEqual(validateBookmarkFolderInput({ name: '  AI   论文  精选 ' }), {
    ok: true,
    data: { name: 'AI 论文 精选' },
    errors: {},
    error: null,
  });
  assert.deepEqual(validateBookmarkFolderInput({ name: 'a'.repeat(30) }), {
    ok: true,
    data: { name: 'a'.repeat(30) },
    errors: {},
    error: null,
  });
  assert.equal(
    validateBookmarkFolderInput({ name: `  ${'a'.repeat(15)}   ${'b'.repeat(14)}  ` }).ok,
    true
  );

  for (const bad of [
    undefined,
    null,
    {},
    { name: '' },
    { name: '   \t\n  ' },
    { name: 123 },
    { name: ['folder'] },
    { name: true },
  ]) {
    const res = validateBookmarkFolderInput(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(res.data, null);
    assert.equal(res.errors.name, '请输入收藏夹名称');
    assert.equal(res.error, '请输入收藏夹名称');
  }

  const tooLong = validateBookmarkFolderInput({ name: 'a'.repeat(31) });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.data, null);
  assert.equal(tooLong.errors.name, '收藏夹名称最多 30 个字符');
  assert.equal(tooLong.error, '收藏夹名称最多 30 个字符');
});

test('validateBookmarkUpdateInput handles toggle and strict folderIds validation', () => {
  for (const toggleInput of [undefined, null, {}, { folderIds: undefined }, { foo: 1 }]) {
    assert.deepEqual(validateBookmarkUpdateInput(toggleInput), {
      ok: true,
      data: { mode: 'toggle', folderIds: null },
      errors: {},
      error: null,
    });
  }

  assert.deepEqual(validateBookmarkUpdateInput({ folderIds: [] }), {
    ok: true,
    data: { mode: 'set', folderIds: [] },
    errors: {},
    error: null,
  });

  assert.deepEqual(validateBookmarkUpdateInput({ folderIds: [3, 1, 3, 2, 1] }), {
    ok: true,
    data: { mode: 'set', folderIds: [3, 1, 2] },
    errors: {},
    error: null,
  });

  for (const bad of [
    { folderIds: null },
    { folderIds: '1' },
    { folderIds: 1 },
    { folderIds: {} },
    { folderIds: true },
    { folderIds: [0] },
    { folderIds: [-1] },
    { folderIds: [1.5] },
    { folderIds: [NaN] },
    { folderIds: [Infinity] },
    { folderIds: [Number.MAX_SAFE_INTEGER + 1] },
    { folderIds: ['1'] },
    { folderIds: [true] },
    { folderIds: [null] },
    { folderIds: [1, undefined] },
    { folderIds: [1, '2'] },
  ]) {
    const res = validateBookmarkUpdateInput(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(res.data, null);
    assert.deepEqual(res.errors, { folderIds: '收藏夹列表无效' });
    assert.equal(res.error, '收藏夹列表无效');
  }
});

test('unauthenticated requests return 401 for all bookmark endpoints', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const note = await createNote(ctx, alice.cookie);
  const folderRes = await ctx.post(
    '/api/bookmarks/folders',
    { name: 'Read Later' },
    { cookie: alice.cookie }
  );
  assert.equal(folderRes.status, 201);
  const folderId = folderRes.body.folder.id;

  const checks = [
    await ctx.get('/api/bookmarks/folders'),
    await ctx.post('/api/bookmarks/folders', { name: 'Nope' }),
    await ctx.patch(`/api/bookmarks/folders/${folderId}`, { name: 'Hack' }),
    await ctx.del(`/api/bookmarks/folders/${folderId}`),
    await ctx.get('/api/bookmarks'),
    await ctx.post(`/api/notes/${note.id}/bookmark`, {}),
    await ctx.del(`/api/notes/${note.id}/bookmark`),
  ];

  for (const res of checks) {
    assert.equal(res.status, 401);
    assert.ok(res.body && res.body.error);
  }
});

test('lazy default folder creation is idempotent and protected from rename/delete', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');

  // Before first call, no folder rows exist for alice
  assert.equal(
    ctx.app.db
      .prepare('SELECT COUNT(*) AS c FROM bookmark_folders WHERE user_id = ?')
      .get(alice.user.id).c,
    0
  );

  const first = await ctx.get('/api/bookmarks/folders', { cookie: alice.cookie });
  assert.equal(first.status, 200);
  assert.equal(first.body.totalBookmarked, 0);
  assert.equal(first.body.folders.length, 1);
  assert.equal(first.body.folders[0].name, '默认收藏');
  assert.equal(first.body.folders[0].isDefault, true);
  assert.equal(first.body.folders[0].noteCount, 0);
  const defaultId = first.body.folders[0].id;

  const second = await ctx.get('/api/bookmarks/folders', { cookie: alice.cookie });
  assert.equal(second.status, 200);
  assert.equal(second.body.folders.length, 1);
  assert.equal(second.body.folders[0].id, defaultId);

  const renameDefault = await ctx.patch(
    `/api/bookmarks/folders/${defaultId}`,
    { name: '新名字' },
    { cookie: alice.cookie }
  );
  assert.equal(renameDefault.status, 400);
  assert.equal(renameDefault.body.error, '默认收藏夹不可重命名');

  const deleteDefault = await ctx.del(`/api/bookmarks/folders/${defaultId}`, {
    cookie: alice.cookie,
  });
  assert.equal(deleteDefault.status, 400);
  assert.equal(deleteDefault.body.error, '默认收藏夹不可删除');
});

test('folder CRUD, duplicate normalization 409, malformed IDs, and cascade delete', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const note1 = await createNote(ctx, alice.cookie, { title: 'Note 1' });
  const note2 = await createNote(ctx, alice.cookie, { title: 'Note 2' });

  const initial = await ctx.get('/api/bookmarks/folders', { cookie: alice.cookie });
  const defaultId = initial.body.folders[0].id;

  // Create custom folder
  const f1Res = await ctx.post(
    '/api/bookmarks/folders',
    { name: '  AI   Reading  ' },
    { cookie: alice.cookie }
  );
  assert.equal(f1Res.status, 201);
  assert.equal(f1Res.body.folder.name, 'AI Reading');
  assert.equal(f1Res.body.folder.isDefault, false);
  assert.equal(f1Res.body.folder.noteCount, 0);
  const f1 = f1Res.body.folder;

  // Duplicate name (case-insensitive & whitespace collapsed) -> 409
  const dup = await ctx.post(
    '/api/bookmarks/folders',
    { name: 'ai reading' },
    { cookie: alice.cookie }
  );
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, '收藏夹名称已存在');
  assert.deepEqual(dup.body.errors, { name: '收藏夹名称已存在' });

  const dupDefault = await ctx.post(
    '/api/bookmarks/folders',
    { name: ' 默认收藏 ' },
    { cookie: alice.cookie }
  );
  assert.equal(dupDefault.status, 409);

  // Create second custom folder
  const f2 = (
    await ctx.post('/api/bookmarks/folders', { name: 'Systems' }, { cookie: alice.cookie })
  ).body.folder;

  // Invalid folder name -> 400
  const badCreate = await ctx.post(
    '/api/bookmarks/folders',
    { name: '   ' },
    { cookie: alice.cookie }
  );
  assert.equal(badCreate.status, 400);
  assert.ok(badCreate.body.errors.name);

  // Rename collision -> 409
  const renameDup = await ctx.patch(
    `/api/bookmarks/folders/${f2.id}`,
    { name: 'ai   reading' },
    { cookie: alice.cookie }
  );
  assert.equal(renameDup.status, 409);

  // Bookmark note1 into default + f1, note2 into f1
  await ctx.post(
    `/api/notes/${note1.id}/bookmark`,
    { folderIds: [defaultId, f1.id] },
    { cookie: alice.cookie }
  );
  await ctx.post(
    `/api/notes/${note2.id}/bookmark`,
    { folderIds: [f1.id] },
    { cookie: alice.cookie }
  );

  // Rename f1 preserving noteCount
  const renamed = await ctx.patch(
    `/api/bookmarks/folders/${f1.id}`,
    { name: 'Deep Learning' },
    { cookie: alice.cookie }
  );
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.folder.name, 'Deep Learning');
  assert.equal(renamed.body.folder.noteCount, 2);

  // Malformed IDs return 404
  for (const badId of ['abc', '0', '99999']) {
    assert.equal(
      (await ctx.patch(`/api/bookmarks/folders/${badId}`, { name: 'X' }, { cookie: alice.cookie }))
        .status,
      404
    );
    assert.equal(
      (await ctx.del(`/api/bookmarks/folders/${badId}`, { cookie: alice.cookie })).status,
      404
    );
    assert.equal(
      (await ctx.post(`/api/notes/${badId}/bookmark`, {}, { cookie: alice.cookie })).status,
      404
    );
    assert.equal(
      (await ctx.del(`/api/notes/${badId}/bookmark`, { cookie: alice.cookie })).status,
      404
    );
  }

  // Delete f1 cascades bookmarks in f1, preserving default folder bookmark on note1
  const delF1 = await ctx.del(`/api/bookmarks/folders/${f1.id}`, { cookie: alice.cookie });
  assert.equal(delF1.status, 200);
  assert.deepEqual(delF1.body, {
    ok: true,
    folderId: f1.id,
    deletedBookmarkCount: 2,
  });

  const foldersAfter = await ctx.get('/api/bookmarks/folders', { cookie: alice.cookie });
  assert.equal(foldersAfter.body.totalBookmarked, 1);
  assert.deepEqual(
    foldersAfter.body.folders.map((f) => ({ id: f.id, isDefault: f.isDefault, noteCount: f.noteCount })),
    [
      { id: defaultId, isDefault: true, noteCount: 1 },
      { id: f2.id, isDefault: false, noteCount: 0 },
    ]
  );

  const note1Detail = await ctx.get(`/api/notes/${note1.id}`, { cookie: alice.cookie });
  assert.equal(note1Detail.body.note.bookmarked, true);
  assert.equal(note1Detail.body.note.bookmarkCount, 1);
  assert.deepEqual(note1Detail.body.note.bookmarkedFolderIds, [defaultId]);

  const note2Detail = await ctx.get(`/api/notes/${note2.id}`, { cookie: alice.cookie });
  assert.equal(note2Detail.body.note.bookmarked, false);
  assert.equal(note2Detail.body.note.bookmarkCount, 0);
  assert.deepEqual(note2Detail.body.note.bookmarkedFolderIds, []);
});

test('cross-user isolation and accurate distinct bookmarkCount', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');
  const note = await createNote(ctx, alice.cookie, { title: 'Shared Note' });

  const aliceFolder = (
    await ctx.post('/api/bookmarks/folders', { name: 'Private' }, { cookie: alice.cookie })
  ).body.folder;

  const aliceBm = await ctx.post(
    `/api/notes/${note.id}/bookmark`,
    { folderIds: [aliceFolder.id] },
    { cookie: alice.cookie }
  );
  assert.equal(aliceBm.status, 200);
  assert.equal(aliceBm.body.bookmarkCount, 1);

  // Bob cannot view, rename, delete, filter by, or bookmark into Alice's folder (404)
  assert.equal(
    (await ctx.patch(`/api/bookmarks/folders/${aliceFolder.id}`, { name: 'Stolen' }, { cookie: bob.cookie }))
      .status,
    404
  );
  assert.equal(
    (await ctx.del(`/api/bookmarks/folders/${aliceFolder.id}`, { cookie: bob.cookie })).status,
    404
  );
  assert.equal(
    (await ctx.get(`/api/bookmarks?folderId=${aliceFolder.id}`, { cookie: bob.cookie })).status,
    404
  );
  assert.equal(
    (
      await ctx.post(
        `/api/notes/${note.id}/bookmark`,
        { folderIds: [aliceFolder.id] },
        { cookie: bob.cookie }
      )
    ).status,
    404
  );
  assert.equal(
    (
      await ctx.del(`/api/notes/${note.id}/bookmark?folderId=${aliceFolder.id}`, {
        cookie: bob.cookie,
      })
    ).status,
    404
  );

  // Bob sees global bookmarkCount=1, but his own bookmarked=false, bookmarkedFolderIds=[]
  const bobNoteView = await ctx.get(`/api/notes/${note.id}`, { cookie: bob.cookie });
  assert.equal(bobNoteView.body.note.bookmarkCount, 1);
  assert.equal(bobNoteView.body.note.bookmarked, false);
  assert.deepEqual(bobNoteView.body.note.bookmarkedFolderIds, []);

  // Anonymous sees global bookmarkCount=1, bookmarked=false, bookmarkedFolderIds=[]
  const anonNoteView = await ctx.get(`/api/notes/${note.id}`);
  assert.equal(anonNoteView.body.note.bookmarkCount, 1);
  assert.equal(anonNoteView.body.note.bookmarked, false);
  assert.deepEqual(anonNoteView.body.note.bookmarkedFolderIds, []);

  // Bob's /api/bookmarks is empty
  const bobList = await ctx.get('/api/bookmarks', { cookie: bob.cookie });
  assert.equal(bobList.status, 200);
  assert.deepEqual(bobList.body.notes, []);
  assert.equal(bobList.body.total, 0);

  // Bob toggles bookmark -> distinct users becomes 2
  const bobBm = await ctx.post(`/api/notes/${note.id}/bookmark`, {}, { cookie: bob.cookie });
  assert.equal(bobBm.status, 200);
  assert.equal(bobBm.body.bookmarked, true);
  assert.equal(bobBm.body.bookmarkCount, 2);
  assert.equal(bobBm.body.folderIds.length, 1);
  assert.notEqual(bobBm.body.folderIds[0], aliceFolder.id);
});

test('toggle, multi-folder set, partial delete, and empty folderIds', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const note = await createNote(ctx, alice.cookie);

  // Toggle ON with empty body -> creates default folder lazily
  const toggleOn = await ctx.post(`/api/notes/${note.id}/bookmark`, undefined, {
    cookie: alice.cookie,
  });
  assert.equal(toggleOn.status, 200);
  assert.equal(toggleOn.body.noteId, note.id);
  assert.equal(toggleOn.body.bookmarked, true);
  assert.equal(toggleOn.body.bookmarkCount, 1);
  assert.equal(toggleOn.body.folderIds.length, 1);
  const defaultId = toggleOn.body.folderIds[0];

  // Toggle OFF
  const toggleOff = await ctx.post(`/api/notes/${note.id}/bookmark`, {}, { cookie: alice.cookie });
  assert.equal(toggleOff.status, 200);
  assert.deepEqual(toggleOff.body, {
    noteId: note.id,
    bookmarked: false,
    bookmarkCount: 0,
    folderIds: [],
  });

  // Create two custom folders and assign both (with duplicates in request)
  const f1 = (
    await ctx.post('/api/bookmarks/folders', { name: 'Folder A' }, { cookie: alice.cookie })
  ).body.folder;
  const f2 = (
    await ctx.post('/api/bookmarks/folders', { name: 'Folder B' }, { cookie: alice.cookie })
  ).body.folder;

  const setBoth = await ctx.post(
    `/api/notes/${note.id}/bookmark`,
    { folderIds: [f2.id, f1.id, f2.id] },
    { cookie: alice.cookie }
  );
  assert.equal(setBoth.status, 200);
  assert.deepEqual(setBoth.body, {
    noteId: note.id,
    bookmarked: true,
    bookmarkCount: 1, // same user in 2 folders counts as 1
    folderIds: [f1.id, f2.id].sort((a, b) => a - b),
  });

  // DELETE with ?folderId removes only from that folder
  const removeOne = await ctx.del(`/api/notes/${note.id}/bookmark?folderId=${f1.id}`, {
    cookie: alice.cookie,
  });
  assert.equal(removeOne.status, 200);
  assert.deepEqual(removeOne.body, {
    noteId: note.id,
    bookmarked: true,
    bookmarkCount: 1,
    folderIds: [f2.id],
  });

  // Setting folderIds: [] unbookmarks completely
  const clearAll = await ctx.post(
    `/api/notes/${note.id}/bookmark`,
    { folderIds: [] },
    { cookie: alice.cookie }
  );
  assert.equal(clearAll.status, 200);
  assert.deepEqual(clearAll.body, {
    noteId: note.id,
    bookmarked: false,
    bookmarkCount: 0,
    folderIds: [],
  });

  // Re-bookmark into default + f1, then DELETE without folderId clears all
  await ctx.post(
    `/api/notes/${note.id}/bookmark`,
    { folderIds: [defaultId, f1.id] },
    { cookie: alice.cookie }
  );
  const delAll = await ctx.del(`/api/notes/${note.id}/bookmark`, { cookie: alice.cookie });
  assert.equal(delAll.status, 200);
  assert.deepEqual(delAll.body, {
    noteId: note.id,
    bookmarked: false,
    bookmarkCount: 0,
    folderIds: [],
  });
});

test('likes and bookmarks remain strictly separate and formatNote works on all list branches', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const note = await createNote(ctx, alice.cookie, {
    title: 'Separation Vector',
    content: 'Unique token xyzbmsep for relevance search.',
    tags: ['LLM', 'RAG'],
  });
  assert.equal(note.bookmarkCount, 0);
  assert.equal(note.bookmarked, false);
  assert.deepEqual(note.bookmarkedFolderIds, []);

  // Bookmarking does not change likes
  const bm = await ctx.post(`/api/notes/${note.id}/bookmark`, {}, { cookie: alice.cookie });
  assert.equal(bm.status, 200);
  assert.equal(bm.body.bookmarked, true);

  let detail = (await ctx.get(`/api/notes/${note.id}`, { cookie: alice.cookie })).body.note;
  assert.equal(detail.likeCount, 0);
  assert.equal(detail.liked, false);
  assert.equal(detail.bookmarkCount, 1);
  assert.equal(detail.bookmarked, true);

  // Liking keeps exact response contract and does not change bookmarks
  const like = await ctx.post(`/api/notes/${note.id}/like`, {}, { cookie: alice.cookie });
  assert.equal(like.status, 200);
  assert.deepEqual(like.body, { noteId: note.id, liked: true, likeCount: 1 });

  detail = (await ctx.get(`/api/notes/${note.id}`, { cookie: alice.cookie })).body.note;
  assert.equal(detail.likeCount, 1);
  assert.equal(detail.liked, true);
  assert.equal(detail.bookmarkCount, 1);
  assert.equal(detail.bookmarked, true);

  // Verify GET /api/notes across latest, popular, relevant, and blank relevant
  for (const qs of [
    '',
    '?sort=popular&q=xyzbmsep',
    '?sort=relevant&q=xyzbmsep',
    '?sort=relevant&q=%20%20',
  ]) {
    const list = await ctx.get(`/api/notes${qs}`, { cookie: alice.cookie });
    assert.equal(list.status, 200, qs);
    const found = list.body.notes.find((n) => n.id === note.id);
    assert.ok(found, qs);
    assert.equal(found.bookmarkCount, 1, qs);
    assert.equal(found.bookmarked, true, qs);
    assert.deepEqual(found.bookmarkedFolderIds, bm.body.folderIds, qs);
  }
});

test('GET /api/bookmarks supports folderId, all, tag, q filtering and bookmarkedAt DESC ordering', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const noteA = await createNote(ctx, alice.cookie, {
    title: 'Alpha Transformers',
    content: 'Attention mechanisms explained.',
    tags: ['LLM', 'Deep Dive'],
  });
  const noteB = await createNote(ctx, alice.cookie, {
    title: 'Beta Databases',
    content: 'SQLite WAL mode internals with special 100% token.',
    tags: ['Backend'],
  });

  const f1 = (
    await ctx.post('/api/bookmarks/folders', { name: 'Folder 1' }, { cookie: alice.cookie })
  ).body.folder;
  const f2 = (
    await ctx.post('/api/bookmarks/folders', { name: 'Folder 2' }, { cookie: alice.cookie })
  ).body.folder;

  // Bookmark noteA into f1 & f2, then wait briefly and bookmark noteB into f2
  await ctx.post(
    `/api/notes/${noteA.id}/bookmark`,
    { folderIds: [f1.id, f2.id] },
    { cookie: alice.cookie }
  );
  await new Promise((r) => setTimeout(r, 15));
  await ctx.post(
    `/api/notes/${noteB.id}/bookmark`,
    { folderIds: [f2.id] },
    { cookie: alice.cookie }
  );

  // All bookmarks ordered newest bookmarkedAt first
  const all = await ctx.get('/api/bookmarks?folderId=all', { cookie: alice.cookie });
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 2);
  assert.equal(all.body.folderId, null);
  assert.deepEqual(all.body.notes.map((n) => n.id), [noteB.id, noteA.id]);
  assert.ok(all.body.notes[0].bookmarkedAt >= all.body.notes[1].bookmarkedAt);
  // bookmarkedFolderIds contains ALL of user's folder IDs even when filtered to one folder
  const inF1 = await ctx.get(`/api/bookmarks?folderId=${f1.id}`, { cookie: alice.cookie });
  assert.equal(inF1.status, 200);
  assert.equal(inF1.body.folderId, f1.id);
  assert.deepEqual(inF1.body.notes.map((n) => n.id), [noteA.id]);
  assert.deepEqual(inF1.body.notes[0].bookmarkedFolderIds, [f1.id, f2.id].sort((a, b) => a - b));
  assert.equal(inF1.body.notes[0].bookmarked, true);

  // Filter by tag (case-insensitive & whitespace collapsed)
  const byTag = await ctx.get('/api/bookmarks?tag=deep%20%20dive', { cookie: alice.cookie });
  assert.equal(byTag.status, 200);
  assert.deepEqual(byTag.body.notes.map((n) => n.id), [noteA.id]);

  // Filter by search q (including literal %)
  const byQ = await ctx.get('/api/bookmarks?q=100%25', { cookie: alice.cookie });
  assert.equal(byQ.status, 200);
  assert.deepEqual(byQ.body.notes.map((n) => n.id), [noteB.id]);

  // Combined folderId + tag returning empty
  const empty = await ctx.get(`/api/bookmarks?folderId=${f1.id}&tag=backend`, {
    cookie: alice.cookie,
  });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.notes, []);
  assert.equal(empty.body.total, 0);
});

test('bookmarks and folders persist across closing and reopening SQLite DB', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-bookmarks-persist-'));
  const dbPath = path.join(dir, 'blacknote.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startApp(dbPath);
  const alice = await registerUser(first, 'alice');
  const note = await createNote(first, alice.cookie, { title: 'Persistent Bookmark' });
  const folder = (
    await first.post('/api/bookmarks/folders', { name: 'Saved' }, { cookie: alice.cookie })
  ).body.folder;
  const bm = await first.post(
    `/api/notes/${note.id}/bookmark`,
    { folderIds: [folder.id] },
    { cookie: alice.cookie }
  );
  assert.equal(bm.status, 200);
  await first.app.close();

  const second = await startApp(dbPath);
  t.after(() => second.app.close());

  const folders = await second.get('/api/bookmarks/folders', { cookie: alice.cookie });
  assert.equal(folders.status, 200);
  assert.equal(folders.body.totalBookmarked, 1);
  const savedFolder = folders.body.folders.find((f) => f.id === folder.id);
  assert.ok(savedFolder);
  assert.equal(savedFolder.name, 'Saved');
  assert.equal(savedFolder.noteCount, 1);

  const list = await second.get(`/api/bookmarks?folderId=${folder.id}`, {
    cookie: alice.cookie,
  });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.notes.map((n) => n.id), [note.id]);
  assert.equal(list.body.notes[0].bookmarkCount, 1);
  assert.equal(list.body.notes[0].bookmarked, true);
  assert.deepEqual(list.body.notes[0].bookmarkedFolderIds, [folder.id]);
});

test('reserved default folder name is rejected with 409 before lazy init and toggle succeeds', async (t) => {
  const ctx = await withApp(t);
  const fresh = await registerUser(ctx, 'freshuser');

  // Do NOT call GET /api/bookmarks/folders or bookmark anything first.
  const exact = await ctx.post(
    '/api/bookmarks/folders',
    { name: '默认收藏' },
    { cookie: fresh.cookie }
  );
  assert.equal(exact.status, 409);
  assert.equal(exact.body.error, '收藏夹名称已存在');
  assert.deepEqual(exact.body.errors, { name: '收藏夹名称已存在' });

  const padded = await ctx.post(
    '/api/bookmarks/folders',
    { name: '  默认收藏  ' },
    { cookie: fresh.cookie }
  );
  assert.equal(padded.status, 409);
  assert.equal(padded.body.error, '收藏夹名称已存在');
  assert.deepEqual(padded.body.errors, { name: '收藏夹名称已存在' });

  const toggle = await ctx.post('/api/notes/1/bookmark', {}, { cookie: fresh.cookie });
  assert.equal(toggle.status, 200);
  assert.equal(toggle.body.bookmarked, true);
  assert.equal(toggle.body.folderIds.length, 1);

  const foldersRes = await ctx.get('/api/bookmarks/folders', { cookie: fresh.cookie });
  assert.equal(foldersRes.status, 200);
  const defaultFolders = foldersRes.body.folders.filter((f) => f.isDefault);
  assert.equal(defaultFolders.length, 1);
  assert.equal(defaultFolders[0].name, '默认收藏');
  assert.equal(defaultFolders[0].isDefault, true);
  assert.deepEqual(toggle.body.folderIds, [defaultFolders[0].id]);

  // Creating a custom folder and trying to PATCH rename it to the reserved default name returns 409.
  const customRes = await ctx.post(
    '/api/bookmarks/folders',
    { name: '稍后阅读' },
    { cookie: fresh.cookie }
  );
  assert.equal(customRes.status, 201);
  const renameToDefault = await ctx.patch(
    `/api/bookmarks/folders/${customRes.body.folder.id}`,
    { name: '默认收藏' },
    { cookie: fresh.cookie }
  );
  assert.equal(renameToDefault.status, 409);
  assert.equal(renameToDefault.body.error, '收藏夹名称已存在');
  assert.deepEqual(renameToDefault.body.errors, { name: '收藏夹名称已存在' });

  // Pre-corrupted DB state recovery: legacy row with name_norm='默认收藏' and is_default=0 is promoted cleanly.
  const legacy = await registerUser(ctx, 'legacyuser');
  const inserted = ctx.app.db
    .prepare(
      `INSERT INTO bookmark_folders (user_id, name, name_norm, is_default, created_at)
       VALUES (?, '默认收藏', '默认收藏', 0, ?)`
    )
    .run(legacy.user.id, new Date().toISOString());
  const legacyFolderId = Number(inserted.lastInsertRowid);

  const legacyToggle = await ctx.post('/api/notes/1/bookmark', {}, { cookie: legacy.cookie });
  assert.equal(legacyToggle.status, 200);
  assert.equal(legacyToggle.body.bookmarked, true);
  assert.deepEqual(legacyToggle.body.folderIds, [legacyFolderId]);

  const legacyFolders = await ctx.get('/api/bookmarks/folders', { cookie: legacy.cookie });
  assert.equal(legacyFolders.status, 200);
  const legacyDefaults = legacyFolders.body.folders.filter((f) => f.isDefault);
  assert.equal(legacyDefaults.length, 1);
  assert.equal(legacyDefaults[0].id, legacyFolderId);
});
