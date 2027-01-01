import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { validateCommentInput } from '../src/validation.js';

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
    del: (p, opts) => req('DELETE', p, opts),
  };
}

async function withApp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-comments-'));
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

async function createNote(ctx, cookie, { title = 'Test Note', content = 'Body text', tags = ['LLM'] } = {}) {
  const res = await ctx.post('/api/notes', { title, content, tags }, { cookie });
  assert.equal(res.status, 201);
  return res.body.note;
}

test('validateCommentInput enforces content and parentId rules', () => {
  assert.deepEqual(validateCommentInput({ content: '  hello  ' }), {
    ok: true,
    data: { content: 'hello', parentId: null },
    errors: {},
    error: null,
  });
  assert.deepEqual(validateCommentInput({ content: 'ok', parentId: '' }), {
    ok: true,
    data: { content: 'ok', parentId: null },
    errors: {},
    error: null,
  });
  assert.deepEqual(validateCommentInput({ content: 'ok', parentId: null }), {
    ok: true,
    data: { content: 'ok', parentId: null },
    errors: {},
    error: null,
  });
  assert.deepEqual(validateCommentInput({ content: 'ok', parentId: 42 }), {
    ok: true,
    data: { content: 'ok', parentId: 42 },
    errors: {},
    error: null,
  });
  assert.deepEqual(validateCommentInput({ content: 'ok', parentId: '42' }), {
    ok: true,
    data: { content: 'ok', parentId: 42 },
    errors: {},
    error: null,
  });
  assert.equal(validateCommentInput({ content: 'a'.repeat(1000) }).ok, true);

  for (const bad of [
    undefined,
    null,
    {},
    { content: '' },
    { content: '   \n\t  ' },
    { content: 123 },
    { content: 'a'.repeat(1001) },
    { content: ` ${'a'.repeat(1000)}` },
  ]) {
    const res = validateCommentInput(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(res.data, null);
    assert.ok(res.errors.content);
    assert.equal(res.error, res.errors.content);
  }

  for (const badParentId of [
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    true,
    false,
    {},
    [],
    '0',
    '-1',
    '1.5',
    '1abc',
    ' 1 ',
    '+1',
    '1e2',
    '9007199254740992',
  ]) {
    const res = validateCommentInput({ content: 'valid', parentId: badParentId });
    assert.equal(res.ok, false, String(badParentId));
    assert.equal(res.data, null);
    assert.ok(res.errors.parentId);
    assert.equal(res.error, res.errors.parentId);
  }
});

test('unauthenticated requests return 401 for create, reply, like, and delete', async (t) => {
  const ctx = await withApp(t);
  const author = await registerUser(ctx, 'note_owner');
  const note = await createNote(ctx, author.cookie);
  const top = await ctx.post(`/api/notes/${note.id}/comments`, { content: 'first' }, { cookie: author.cookie });
  assert.equal(top.status, 201);
  const commentId = top.body.comment.id;
  const commentsBefore = ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comments').get().c;
  const commentLikesBefore = ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comment_likes').get().c;

  const createUnauth = await ctx.post(`/api/notes/${note.id}/comments`, { content: 'nope' });
  assert.equal(createUnauth.status, 401);
  assert.deepEqual(createUnauth.body, { error: '请先登录后再发表评论' });

  const replyUnauth = await ctx.post(`/api/notes/${note.id}/comments`, { content: 'nope', parentId: commentId });
  assert.equal(replyUnauth.status, 401);
  assert.deepEqual(replyUnauth.body, { error: '请先登录后再发表评论' });

  const likeUnauth = await ctx.post(`/api/comments/${commentId}/like`, {});
  assert.equal(likeUnauth.status, 401);
  assert.deepEqual(likeUnauth.body, { error: '请先登录后再点赞评论' });

  const delUnauth = await ctx.del(`/api/comments/${commentId}`);
  assert.equal(delUnauth.status, 401);
  assert.deepEqual(delUnauth.body, { error: '请先登录后再删除评论' });

  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comments WHERE note_id = ?').get(note.id).c, 1);
  assert.equal(
    ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comment_likes WHERE comment_id = ?').get(commentId).c,
    0
  );
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comments').get().c, commentsBefore);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comment_likes').get().c, commentLikesBefore);
});

test('comment validation errors, invalid ids, missing parent, and cross-note reply', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const noteA = await createNote(ctx, alice.cookie, { title: 'Note A' });
  const noteB = await createNote(ctx, alice.cookie, { title: 'Note B' });

  const commentOnB = await ctx.post(
    `/api/notes/${noteB.id}/comments`,
    { content: 'on B' },
    { cookie: alice.cookie }
  );
  assert.equal(commentOnB.status, 201);

  for (const invalidNote of ['99999', '0', 'abc']) {
    const getRes = await ctx.get(`/api/notes/${invalidNote}/comments`);
    assert.equal(getRes.status, 404);
    assert.deepEqual(getRes.body, { error: '笔记不存在' });

    const postRes = await ctx.post(
      `/api/notes/${invalidNote}/comments`,
      { content: 'hi' },
      { cookie: alice.cookie }
    );
    assert.equal(postRes.status, 404);
    assert.deepEqual(postRes.body, { error: '笔记不存在' });
  }

  for (const invalidComment of ['99999', '0', 'abc']) {
    const likeRes = await ctx.post(`/api/comments/${invalidComment}/like`, {}, { cookie: alice.cookie });
    assert.equal(likeRes.status, 404);
    assert.deepEqual(likeRes.body, { error: '评论不存在' });

    const delRes = await ctx.del(`/api/comments/${invalidComment}`, { cookie: alice.cookie });
    assert.equal(delRes.status, 404);
    assert.deepEqual(delRes.body, { error: '评论不存在' });
  }

  for (const payload of [
    { content: '' },
    { content: '   \n  ' },
    { content: 'a'.repeat(1001) },
    { content: 'ok', parentId: 1.5 },
    { content: 'ok', parentId: 0 },
    { content: 'ok', parentId: -5 },
    { content: 'ok', parentId: true },
    { content: 'ok', parentId: {} },
    { content: 'ok', parentId: 'not-a-number' },
  ]) {
    const res = await ctx.post(`/api/notes/${noteA.id}/comments`, payload, { cookie: alice.cookie });
    assert.equal(res.status, 400, JSON.stringify(payload));
    assert.ok(res.body.error);
    assert.ok(res.body.errors);
  }

  const missingParent = await ctx.post(
    `/api/notes/${noteA.id}/comments`,
    { content: 'reply to ghost', parentId: 99999 },
    { cookie: alice.cookie }
  );
  assert.equal(missingParent.status, 404);
  assert.deepEqual(missingParent.body, { error: '要回复的评论不存在' });

  const crossNote = await ctx.post(
    `/api/notes/${noteA.id}/comments`,
    { content: 'cross note reply', parentId: commentOnB.body.comment.id },
    { cookie: alice.cookie }
  );
  assert.equal(crossNote.status, 400);
  assert.deepEqual(crossNote.body, { error: '回复目标不属于当前笔记' });
});

test('two-level thread flattening, ordering, replies, and canDelete flags', async (t) => {
  const ctx = await withApp(t);
  const author = await registerUser(ctx, 'note_author');
  const bob = await registerUser(ctx, 'bob');
  const carol = await registerUser(ctx, 'carol');
  const dave = await registerUser(ctx, 'dave');

  const note = await createNote(ctx, author.cookie, { title: 'Thread Test' });

  // Top-level 1 by bob
  const top1Res = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: '  First top comment  ' },
    { cookie: bob.cookie }
  );
  assert.equal(top1Res.status, 201);
  assert.equal(top1Res.body.commentCount, 1);
  const top1 = top1Res.body.comment;
  assert.equal(top1.noteId, note.id);
  assert.equal(top1.parentId, null);
  assert.equal(top1.rootId, null);
  assert.equal(top1.authorId, bob.user.id);
  assert.equal(top1.authorUsername, 'bob');
  assert.equal(top1.replyToUserId, null);
  assert.equal(top1.replyToUsername, null);
  assert.equal(top1.content, 'First top comment');
  assert.equal(top1.likeCount, 0);
  assert.equal(top1.liked, false);
  assert.equal(top1.canDelete, true);
  assert.deepEqual(top1.replies, []);

  // Reply 1 to top-level 1 by carol (using numeric string parentId)
  const r1Res = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: 'Reply to bob', parentId: String(top1.id) },
    { cookie: carol.cookie }
  );
  assert.equal(r1Res.status, 201);
  assert.equal(r1Res.body.commentCount, 2);
  const r1 = r1Res.body.comment;
  assert.equal(r1.parentId, top1.id);
  assert.equal(r1.rootId, top1.id);
  assert.equal(r1.replyToUserId, bob.user.id);
  assert.equal(r1.replyToUsername, 'bob');
  assert.equal(r1.canDelete, true);
  assert.equal(r1.liked, false);
  assert.equal('replies' in r1, false);

  // Reply 2 to reply 1 by dave -> flattens rootId to top1.id, replyTo carol
  const r2Res = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: 'Reply to carol', parentId: r1.id },
    { cookie: dave.cookie }
  );
  assert.equal(r2Res.status, 201);
  assert.equal(r2Res.body.commentCount, 3);
  const r2 = r2Res.body.comment;
  assert.equal(r2.parentId, r1.id);
  assert.equal(r2.rootId, top1.id);
  assert.equal(r2.replyToUserId, carol.user.id);
  assert.equal(r2.replyToUsername, 'carol');

  // Top-level 2 by carol (newer -> should appear first)
  const top2Res = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: 'Second top comment' },
    { cookie: carol.cookie }
  );
  assert.equal(top2Res.status, 201);
  assert.equal(top2Res.body.commentCount, 4);
  const top2 = top2Res.body.comment;

  // Verify ordering for anonymous user: top-level DESC, replies ASC, all canDelete=false
  const anonList = await ctx.get(`/api/notes/${note.id}/comments`);
  assert.equal(anonList.status, 200);
  assert.equal(anonList.body.noteId, note.id);
  assert.equal(anonList.body.commentCount, 4);
  assert.deepEqual(anonList.body.comments.map((c) => c.id), [top2.id, top1.id]);
  assert.deepEqual(anonList.body.comments[0].replies, []);
  assert.deepEqual(anonList.body.comments[1].replies.map((r) => r.id), [r1.id, r2.id]);
  assert.equal(anonList.body.comments[0].canDelete, false);
  assert.equal(anonList.body.comments[1].canDelete, false);
  assert.equal(anonList.body.comments[1].replies[0].canDelete, false);
  assert.equal(anonList.body.comments[1].replies[1].canDelete, false);

  // Verify canDelete flags for bob (owns only top1)
  const bobList = await ctx.get(`/api/notes/${note.id}/comments`, { cookie: bob.cookie });
  assert.equal(bobList.body.comments[0].canDelete, false);
  assert.equal(bobList.body.comments[1].canDelete, true);
  assert.equal(bobList.body.comments[1].replies[0].canDelete, false);
  assert.equal(bobList.body.comments[1].replies[1].canDelete, false);

  // Verify canDelete flags for note author (owns all on their note)
  const ownerList = await ctx.get(`/api/notes/${note.id}/comments`, { cookie: author.cookie });
  assert.equal(ownerList.body.comments[0].canDelete, true);
  assert.equal(ownerList.body.comments[1].canDelete, true);
  assert.equal(ownerList.body.comments[1].replies[0].canDelete, true);
  assert.equal(ownerList.body.comments[1].replies[1].canDelete, true);
});

test('comment like/unlike independence and persistence across DB reopen', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-comments-persist-'));
  const dbPath = path.join(dir, 'blacknote.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const first = await startApp(dbPath);
  const alice = await registerUser(first, 'alice');
  const bob = await registerUser(first, 'bob');
  const note = await createNote(first, alice.cookie);
  const created = await first.post(
    `/api/notes/${note.id}/comments`,
    { content: 'persist like me' },
    { cookie: alice.cookie }
  );
  const commentId = created.body.comment.id;

  const aliceLike = await first.post(`/api/comments/${commentId}/like`, {}, { cookie: alice.cookie });
  assert.equal(aliceLike.status, 200);
  assert.deepEqual(aliceLike.body, {
    commentId,
    noteId: note.id,
    liked: true,
    likeCount: 1,
  });

  const bobLike = await first.post(`/api/comments/${commentId}/like`, {}, { cookie: bob.cookie });
  assert.deepEqual(bobLike.body, {
    commentId,
    noteId: note.id,
    liked: true,
    likeCount: 2,
  });

  await first.app.close();

  const second = await startApp(dbPath);
  t.after(() => second.app.close());

  const aliceComments = await second.get(`/api/notes/${note.id}/comments`, { cookie: alice.cookie });
  assert.equal(aliceComments.body.comments[0].likeCount, 2);
  assert.equal(aliceComments.body.comments[0].liked, true);

  const anonComments = await second.get(`/api/notes/${note.id}/comments`);
  assert.equal(anonComments.body.comments[0].likeCount, 2);
  assert.equal(anonComments.body.comments[0].liked, false);

  const aliceUnlike = await second.post(`/api/comments/${commentId}/like`, {}, { cookie: alice.cookie });
  assert.deepEqual(aliceUnlike.body, {
    commentId,
    noteId: note.id,
    liked: false,
    likeCount: 1,
  });

  const bobComments = await second.get(`/api/notes/${note.id}/comments`, { cookie: bob.cookie });
  assert.equal(bobComments.body.comments[0].likeCount, 1);
  assert.equal(bobComments.body.comments[0].liked, true);

  const bobUnlike = await second.post(`/api/comments/${commentId}/like`, {}, { cookie: bob.cookie });
  assert.deepEqual(bobUnlike.body, {
    commentId,
    noteId: note.id,
    liked: false,
    likeCount: 0,
  });
});

test('delete authz, sibling reply preservation, and top-level cascade delete', async (t) => {
  const ctx = await withApp(t);
  const noteAuthor = await registerUser(ctx, 'note_author');
  const bob = await registerUser(ctx, 'bob');
  const carol = await registerUser(ctx, 'carol');
  const stranger = await registerUser(ctx, 'stranger');

  const note = await createNote(ctx, noteAuthor.cookie);
  const top = (await ctx.post(`/api/notes/${note.id}/comments`, { content: 'top' }, { cookie: bob.cookie })).body.comment;
  const r1 = (await ctx.post(`/api/notes/${note.id}/comments`, { content: 'reply 1', parentId: top.id }, { cookie: carol.cookie })).body.comment;
  const r2 = (await ctx.post(`/api/notes/${note.id}/comments`, { content: 'reply 2 to reply 1', parentId: r1.id }, { cookie: bob.cookie })).body.comment;

  // Unrelated user cannot delete
  const forbidden = await ctx.del(`/api/comments/${r1.id}`, { cookie: stranger.cookie });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(forbidden.body, { error: '无权删除该评论' });

  // Comment author deletes reply 1 -> sibling reply 2 is preserved with parentId=null
  const delReply = await ctx.del(`/api/comments/${r1.id}`, { cookie: carol.cookie });
  assert.equal(delReply.status, 200);
  assert.deepEqual(delReply.body, {
    ok: true,
    commentId: r1.id,
    noteId: note.id,
    deletedCount: 1,
    commentCount: 2,
  });

  const afterReplyDel = await ctx.get(`/api/notes/${note.id}/comments`);
  assert.equal(afterReplyDel.body.commentCount, 2);
  assert.equal(afterReplyDel.body.comments.length, 1);
  assert.equal(afterReplyDel.body.comments[0].replies.length, 1);
  assert.equal(afterReplyDel.body.comments[0].replies[0].id, r2.id);
  assert.equal(afterReplyDel.body.comments[0].replies[0].parentId, null);
  assert.equal(afterReplyDel.body.comments[0].replies[0].rootId, top.id);
  assert.equal(afterReplyDel.body.comments[0].replies[0].replyToUsername, 'carol');

  // Note author deletes top-level comment -> cascades reply 2
  const delTop = await ctx.del(`/api/comments/${top.id}`, { cookie: noteAuthor.cookie });
  assert.equal(delTop.status, 200);
  assert.deepEqual(delTop.body, {
    ok: true,
    commentId: top.id,
    noteId: note.id,
    deletedCount: 2,
    commentCount: 0,
  });

  const afterTopDel = await ctx.get(`/api/notes/${note.id}/comments`);
  assert.equal(afterTopDel.body.commentCount, 0);
  assert.deepEqual(afterTopDel.body.comments, []);
  assert.equal(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM comments WHERE note_id = ?').get(note.id).c, 0);
});

test('commentCount is accurate across note endpoints and like response stays unchanged', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const note = await createNote(ctx, alice.cookie, {
    title: 'Quantum Vector Search',
    content: 'Unique token xyzcommentcount for relevance ranking.',
    tags: ['LLM'],
  });
  assert.equal(note.commentCount, 0);

  const c1 = (await ctx.post(`/api/notes/${note.id}/comments`, { content: 'c1' }, { cookie: alice.cookie })).body.comment;
  await ctx.post(`/api/notes/${note.id}/comments`, { content: 'c2', parentId: c1.id }, { cookie: alice.cookie });

  const emptyNote = await createNote(ctx, alice.cookie, {
    title: 'Zero Comment Note',
    content: 'No comments here yet.',
    tags: ['LLM'],
  });
  const detail = await ctx.get(`/api/notes/${note.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.note.commentCount, 2);

  const note1Detail = await ctx.get('/api/notes/1');
  const note1ExpectedComments = ctx.app.db
    .prepare('SELECT COUNT(*) AS c FROM comments WHERE note_id = 1')
    .get().c;
  assert.equal(note1Detail.body.note.commentCount, note1ExpectedComments);

  const listLatest = await ctx.get('/api/notes');
  assert.equal(listLatest.body.notes.find((n) => n.id === note.id).commentCount, 2);
  assert.equal(listLatest.body.notes.find((n) => n.id === emptyNote.id).commentCount, 0);

  const listPopular = await ctx.get('/api/notes?sort=popular&q=xyzcommentcount');
  assert.equal(listPopular.body.notes.find((n) => n.id === note.id).commentCount, 2);

  const listRelevant = await ctx.get('/api/notes?sort=relevant&q=xyzcommentcount');
  assert.equal(listRelevant.status, 200);
  assert.equal(listRelevant.body.notes.length, 1);
  assert.equal(listRelevant.body.notes[0].id, note.id);
  assert.equal(listRelevant.body.notes[0].commentCount, 2);

  const listRelevantBlank = await ctx.get('/api/notes?sort=relevant&q=%20%20');
  assert.equal(listRelevantBlank.body.notes.find((n) => n.id === note.id).commentCount, 2);

  const likeNote = await ctx.post(`/api/notes/${note.id}/like`, {}, { cookie: alice.cookie });
  assert.equal(likeNote.status, 200);
  assert.deepEqual(likeNote.body, { noteId: note.id, liked: true, likeCount: 1 });
});

test('XSS payload is stored verbatim as plain text', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const note = await createNote(ctx, alice.cookie);
  const payload = '<script>alert("xss")</script><img src=x onerror=alert(1)>';

  const created = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: payload },
    { cookie: alice.cookie }
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.comment.content, payload);

  const list = await ctx.get(`/api/notes/${note.id}/comments`);
  assert.equal(list.status, 200);
  assert.equal(list.body.comments[0].content, payload);
});
