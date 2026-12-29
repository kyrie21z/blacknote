import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-notifications-'));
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

async function createNote(ctx, cookie, { title = '测试笔记', content = '正文内容', tags = ['LLM'] } = {}) {
  const res = await ctx.post('/api/notes', { title, content, tags }, { cookie });
  assert.equal(res.status, 201);
  return res.body.note;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('unauthenticated requests to all 4 notification endpoints return 401', async (t) => {
  const ctx = await withApp(t);

  for (const [method, urlPath] of [
    ['GET', '/api/notifications/unread-count'],
    ['GET', '/api/notifications'],
    ['POST', '/api/notifications/read-all'],
    ['POST', '/api/notifications/1/read'],
  ]) {
    const res = await ctx.req(method, urlPath);
    assert.equal(res.status, 401, `${method} ${urlPath} should return 401`);
  }
});

test('all 5 notification types are created with accurate schema, messages, and unreadCount', async (t) => {
  const ctx = await withApp(t);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');
  const note = await createNote(ctx, alice.cookie, { title: '深度笔记' });

  const initialUnread = await ctx.get('/api/notifications/unread-count', { cookie: alice.cookie });
  assert.equal(initialUnread.status, 200);
  assert.deepEqual(initialUnread.body, { unreadCount: 0 });

  // 1. note_like
  const likeRes = await ctx.post(`/api/notes/${note.id}/like`, undefined, { cookie: bob.cookie });
  assert.equal(likeRes.status, 200);
  assert.equal(likeRes.body.liked, true);
  await sleep(5);

  // 2. note_bookmark
  const bmRes = await ctx.post(`/api/notes/${note.id}/bookmark`, {}, { cookie: bob.cookie });
  assert.equal(bmRes.status, 200);
  assert.equal(bmRes.body.bookmarked, true);
  await sleep(5);

  // 3. comment (long content to check excerpt truncation)
  const longContent = `这是一条很长的评论内容，用来验证摘要截断逻辑。${'测试'.repeat(45)}`;
  const commentRes = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: longContent },
    { cookie: bob.cookie }
  );
  assert.equal(commentRes.status, 201);
  const bobComment = commentRes.body.comment;
  await sleep(5);

  // 4. follow
  const followRes = await ctx.post(`/api/users/${alice.user.id}/follow`, undefined, { cookie: bob.cookie });
  assert.equal(followRes.status, 200);
  assert.equal(followRes.body.isFollowing, true);
  await sleep(5);

  // 5. reply (alice replies to bob's comment -> bob gets reply notification)
  const replyRes = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: '谢谢反馈！', parentId: bobComment.id },
    { cookie: alice.cookie }
  );
  assert.equal(replyRes.status, 201);
  const aliceReply = replyRes.body.comment;

  // Verify Alice's 4 notifications
  const aliceUnread = await ctx.get('/api/notifications/unread-count', { cookie: alice.cookie });
  assert.equal(aliceUnread.body.unreadCount, 4);

  const aliceList = await ctx.get('/api/notifications', { cookie: alice.cookie });
  assert.equal(aliceList.status, 200);
  assert.equal(aliceList.body.total, 4);
  assert.equal(aliceList.body.unreadCount, 4);
  assert.equal(aliceList.body.hasMore, false);
  assert.equal(aliceList.body.limit, 20);
  assert.equal(aliceList.body.offset, 0);
  assert.equal(aliceList.body.filter, 'all');

  const types = aliceList.body.notifications.map((n) => n.type);
  assert.deepEqual(types, ['follow', 'comment', 'note_bookmark', 'note_like']);

  const [followNotif, commentNotif, bmNotif, likeNotif] = aliceList.body.notifications;

  assert.equal(followNotif.message, 'bob 关注了你');
  assert.deepEqual(followNotif.actor, { id: bob.user.id, username: 'bob' });
  assert.equal(followNotif.actorCount, 1);
  assert.equal(followNotif.noteId, null);
  assert.equal(followNotif.noteTitle, null);
  assert.equal(followNotif.commentId, null);
  assert.equal(followNotif.commentRootId, null);
  assert.equal(followNotif.commentExcerpt, null);
  assert.equal(followNotif.isRead, false);

  assert.equal(commentNotif.message, 'bob 评论了你的笔记《深度笔记》');
  assert.equal(commentNotif.noteId, note.id);
  assert.equal(commentNotif.noteTitle, '深度笔记');
  assert.equal(commentNotif.commentId, bobComment.id);
  assert.equal(commentNotif.commentRootId, bobComment.id);
  assert.ok(commentNotif.commentExcerpt);
  assert.ok(Array.from(commentNotif.commentExcerpt).length <= 80);
  assert.ok(commentNotif.commentExcerpt.endsWith('…'));

  assert.equal(bmNotif.message, 'bob 收藏了你的笔记《深度笔记》');
  assert.equal(bmNotif.noteId, note.id);
  assert.equal(bmNotif.noteTitle, '深度笔记');
  assert.equal(bmNotif.commentId, null);
  assert.equal(bmNotif.commentRootId, null);

  assert.equal(likeNotif.message, 'bob 点赞了你的笔记《深度笔记》');
  assert.equal(likeNotif.actorCount, 1);
  assert.equal(likeNotif.noteId, note.id);
  assert.equal(likeNotif.noteTitle, '深度笔记');

  // Verify Bob's 1 reply notification
  const bobList = await ctx.get('/api/notifications', { cookie: bob.cookie });
  assert.equal(bobList.status, 200);
  assert.equal(bobList.body.unreadCount, 1);
  assert.equal(bobList.body.notifications.length, 1);
  const [replyNotif] = bobList.body.notifications;
  assert.equal(replyNotif.type, 'reply');
  assert.equal(replyNotif.message, 'alice 回复了你的评论');
  assert.deepEqual(replyNotif.actor, { id: alice.user.id, username: 'alice' });
  assert.equal(replyNotif.noteId, note.id);
  assert.equal(replyNotif.commentId, aliceReply.id);
  assert.equal(replyNotif.commentRootId, bobComment.id);
  assert.equal(replyNotif.commentExcerpt, '谢谢反馈！');
  assert.equal(replyNotif.isRead, false);
});

test('aggregated note_like increments actorCount, re-bumps & resets isRead on new like, and updates/deletes on unlike', async (t) => {
  const ctx = await withApp(t);
  const author = await registerUser(ctx, 'author');
  const u1 = await registerUser(ctx, 'user_one');
  const u2 = await registerUser(ctx, 'user_two');
  const note1 = await createNote(ctx, author.cookie, { title: '聚合笔记' });
  const note2 = await createNote(ctx, author.cookie, { title: '新笔记' });

  // u1 likes note1
  await ctx.post(`/api/notes/${note1.id}/like`, undefined, { cookie: u1.cookie });
  await sleep(5);

  let list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.unreadCount, 1);
  const likeNotifId = list.body.notifications[0].id;
  assert.equal(list.body.notifications[0].actorCount, 1);
  assert.equal(list.body.notifications[0].actor.username, 'user_one');
  assert.equal(list.body.notifications[0].message, 'user_one 点赞了你的笔记《聚合笔记》');

  // Author reads it
  const readRes = await ctx.post(`/api/notifications/${likeNotifId}/read`, undefined, { cookie: author.cookie });
  assert.equal(readRes.status, 200);
  assert.equal(readRes.body.unreadCount, 0);

  // Create a newer notification on note2 so note1's notification drops to #2
  await ctx.post(`/api/notes/${note2.id}/bookmark`, {}, { cookie: u1.cookie });
  await sleep(5);

  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.notifications[0].type, 'note_bookmark');
  assert.equal(list.body.notifications[1].type, 'note_like');
  assert.equal(list.body.notifications[1].isRead, true);

  // u2 likes note1 -> single row, actorCount=2, bumps back to top, resets isRead=false
  await ctx.post(`/api/notes/${note1.id}/like`, undefined, { cookie: u2.cookie });

  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 2);
  assert.equal(list.body.unreadCount, 2);
  const bumped = list.body.notifications[0];
  assert.equal(bumped.id, likeNotifId);
  assert.equal(bumped.type, 'note_like');
  assert.equal(bumped.actorCount, 2);
  assert.equal(bumped.actor.username, 'user_two');
  assert.equal(bumped.message, 'user_two 等 2 人点赞了你的笔记《聚合笔记》');
  assert.equal(bumped.isRead, false);

  // Author marks it read, then u2 unlikes -> actorCount drops to 1, promotes u1, does NOT force isRead=false
  await ctx.post(`/api/notifications/${likeNotifId}/read`, undefined, { cookie: author.cookie });
  await ctx.post(`/api/notes/${note1.id}/like`, undefined, { cookie: u2.cookie });

  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  const afterUnlike = list.body.notifications.find((n) => n.id === likeNotifId);
  assert.ok(afterUnlike);
  assert.equal(afterUnlike.actorCount, 1);
  assert.equal(afterUnlike.actor.username, 'user_one');
  assert.equal(afterUnlike.message, 'user_one 点赞了你的笔记《聚合笔记》');
  assert.equal(afterUnlike.isRead, true);

  // u1 unlikes -> last liker gone, row deleted
  await ctx.post(`/api/notes/${note1.id}/like`, undefined, { cookie: u1.cookie });
  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.notifications.find((n) => n.id === likeNotifId), undefined);
});

test('zero noise: self actions, anonymous likes, and 3-party replies avoid spurious notifications', async (t) => {
  const ctx = await withApp(t);
  const a = await registerUser(ctx, 'alice');
  const b = await registerUser(ctx, 'bob');
  const c = await registerUser(ctx, 'carol');
  const note = await createNote(ctx, a.cookie, { title: '三人行笔记' });

  // Self-like
  const selfLike = await ctx.post(`/api/notes/${note.id}/like`, undefined, { cookie: a.cookie });
  assert.equal(selfLike.status, 200);
  assert.equal(selfLike.body.likeCount, 1);

  // Self-bookmark
  const selfBm = await ctx.post(`/api/notes/${note.id}/bookmark`, {}, { cookie: a.cookie });
  assert.equal(selfBm.status, 200);

  // Self-comment
  const selfComment = await ctx.post(`/api/notes/${note.id}/comments`, { content: '作者自评' }, { cookie: a.cookie });
  assert.equal(selfComment.status, 201);

  // Self-reply
  const selfReply = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: '作者自回复', parentId: selfComment.body.comment.id },
    { cookie: a.cookie }
  );
  assert.equal(selfReply.status, 201);

  // Self-follow (rejected 400)
  const selfFollow = await ctx.post(`/api/users/${a.user.id}/follow`, undefined, { cookie: a.cookie });
  assert.equal(selfFollow.status, 400);

  // Anonymous visitor like -> increments likeCount, NO notification
  const anonLike = await ctx.post(`/api/notes/${note.id}/like`, undefined);
  assert.equal(anonLike.status, 200);
  assert.equal(anonLike.body.likeCount, 2);

  const aUnreadAfterSelfAndAnon = await ctx.get('/api/notifications/unread-count', { cookie: a.cookie });
  assert.equal(aUnreadAfterSelfAndAnon.body.unreadCount, 0);

  // 3-party replies:
  // B comments on A's note -> A notified (1)
  const bCommentRes = await ctx.post(`/api/notes/${note.id}/comments`, { content: 'B 的评论' }, { cookie: b.cookie });
  const bCommentId = bCommentRes.body.comment.id;
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 1);

  // C replies to B -> ONLY B notified, NOT A
  const cReplyRes = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: 'C 回复 B', parentId: bCommentId },
    { cookie: c.cookie }
  );
  assert.equal(cReplyRes.status, 201);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 1);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 1);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: c.cookie })).body.unreadCount, 0);

  // C replies to own comment -> NO notification
  const cSelfReply = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: 'C 自回复', parentId: cReplyRes.body.comment.id },
    { cookie: c.cookie }
  );
  assert.equal(cSelfReply.status, 201);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 1);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 1);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: c.cookie })).body.unreadCount, 0);

  // A replies to B's comment -> only B notified
  const aReplyRes = await ctx.post(
    `/api/notes/${note.id}/comments`,
    { content: 'A 回复 B', parentId: bCommentId },
    { cookie: a.cookie }
  );
  assert.equal(aReplyRes.status, 201);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 1);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 2);

  // Anonymous unlike still must NOT create/touch notification
  const anonUnlike = await ctx.post(`/api/notes/${note.id}/like`, undefined, { cookie: anonLike.cookie });
  assert.equal(anonUnlike.status, 200);
  assert.equal(anonUnlike.body.likeCount, 1);
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 1);
});

test('multi-folder bookmark rules and folder deletion retraction', async (t) => {
  const ctx = await withApp(t);
  const author = await registerUser(ctx, 'author');
  const reader = await registerUser(ctx, 'reader');
  const note = await createNote(ctx, author.cookie, { title: '收藏测试笔记' });

  // Create two custom folders for reader
  const foldersRes = await ctx.get('/api/bookmarks/folders', { cookie: reader.cookie });
  const defaultFolderId = foldersRes.body.folders.find((f) => f.isDefault).id;
  const f1 = (await ctx.post('/api/bookmarks/folders', { name: '精选' }, { cookie: reader.cookie })).body.folder;
  const f2 = (await ctx.post('/api/bookmarks/folders', { name: '待读' }, { cookie: reader.cookie })).body.folder;

  // Bookmark into default + f1 -> 1 notification created
  await ctx.post(`/api/notes/${note.id}/bookmark`, { folderIds: [defaultFolderId, f1.id] }, { cookie: reader.cookie });
  let list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.unreadCount, 1);
  const notifId = list.body.notifications[0].id;
  const originalUpdatedAt = list.body.notifications[0].updatedAt;

  // Author marks read
  await ctx.post(`/api/notifications/${notifId}/read`, undefined, { cookie: author.cookie });
  await sleep(5);

  // Reader changes folders (still bookmarked) -> NO duplicate, does NOT reset isRead or updatedAt
  await ctx.post(`/api/notes/${note.id}/bookmark`, { folderIds: [f1.id, f2.id] }, { cookie: reader.cookie });
  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.unreadCount, 0);
  assert.equal(list.body.notifications[0].isRead, true);
  assert.equal(list.body.notifications[0].updatedAt, originalUpdatedAt);

  // Remove from 1 of 2 folders -> notification kept
  await ctx.del(`/api/notes/${note.id}/bookmark?folderId=${f1.id}`, { cookie: reader.cookie });
  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 1);

  // Delete folder f2 which holds the LAST bookmark -> notification deleted!
  const delFolderRes = await ctx.del(`/api/bookmarks/folders/${f2.id}`, { cookie: reader.cookie });
  assert.equal(delFolderRes.status, 200);
  list = await ctx.get('/api/notifications', { cookie: author.cookie });
  assert.equal(list.body.total, 0);
  assert.equal(list.body.unreadCount, 0);

  // Re-bookmark, then delete from last folder via DELETE ?folderId= -> notification deleted
  await ctx.post(`/api/notes/${note.id}/bookmark`, { folderIds: [f1.id] }, { cookie: reader.cookie });
  assert.equal((await ctx.get('/api/notifications', { cookie: author.cookie })).body.total, 1);
  await ctx.del(`/api/notes/${note.id}/bookmark?folderId=${f1.id}`, { cookie: reader.cookie });
  assert.equal((await ctx.get('/api/notifications', { cookie: author.cookie })).body.total, 0);

  // Re-bookmark, then clear via folderIds: [] -> notification deleted
  await ctx.post(`/api/notes/${note.id}/bookmark`, { folderIds: [f1.id] }, { cookie: reader.cookie });
  assert.equal((await ctx.get('/api/notifications', { cookie: author.cookie })).body.total, 1);
  await ctx.post(`/api/notes/${note.id}/bookmark`, { folderIds: [] }, { cookie: reader.cookie });
  assert.equal((await ctx.get('/api/notifications', { cookie: author.cookie })).body.total, 0);
});

test('retractions: unfollow, duplicate follow, comment cascade delete, and note cascade delete', async (t) => {
  const ctx = await withApp(t);
  const a = await registerUser(ctx, 'alice');
  const b = await registerUser(ctx, 'bob');
  const c = await registerUser(ctx, 'carol');
  const note1 = await createNote(ctx, a.cookie, { title: '会被删的笔记' });
  const note2 = await createNote(ctx, a.cookie, { title: '保留的笔记' });

  // Follow + idempotent duplicate follow + unfollow
  await ctx.post(`/api/users/${a.user.id}/follow`, undefined, { cookie: b.cookie });
  let aList = await ctx.get('/api/notifications', { cookie: a.cookie });
  assert.equal(aList.body.total, 1);
  const followNotifId = aList.body.notifications[0].id;
  await ctx.post(`/api/notifications/${followNotifId}/read`, undefined, { cookie: a.cookie });

  // Repeating POST follow while already following does NOT reset isRead
  await ctx.post(`/api/users/${a.user.id}/follow`, undefined, { cookie: b.cookie });
  aList = await ctx.get('/api/notifications', { cookie: a.cookie });
  assert.equal(aList.body.total, 1);
  assert.equal(aList.body.notifications[0].isRead, true);

  // Unfollow deletes follow notification
  await ctx.del(`/api/users/${a.user.id}/follow`, { cookie: b.cookie });
  assert.equal((await ctx.get('/api/notifications', { cookie: a.cookie })).body.total, 0);

  // Re-follow creates fresh unread follow notification
  await ctx.post(`/api/users/${a.user.id}/follow`, undefined, { cookie: b.cookie });
  aList = await ctx.get('/api/notifications', { cookie: a.cookie });
  assert.equal(aList.body.total, 1);
  assert.equal(aList.body.notifications[0].isRead, false);

  // Top-level comment by B on note2, reply by C to B -> deleting top-level comment cascades both!
  const bComment = (await ctx.post(`/api/notes/${note2.id}/comments`, { content: '顶层评论' }, { cookie: b.cookie })).body.comment;
  await ctx.post(`/api/notes/${note2.id}/comments`, { content: '子回复', parentId: bComment.id }, { cookie: c.cookie });

  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 2); // follow + comment
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 1); // reply

  await ctx.del(`/api/comments/${bComment.id}`, { cookie: b.cookie });
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 1); // only follow left
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 0); // reply cascaded!

  // On note1: like + bookmark + comment (for A) + reply (for B) -> deleting note1 cascades ALL of them
  await ctx.post(`/api/notes/${note1.id}/like`, undefined, { cookie: b.cookie });
  await ctx.post(`/api/notes/${note1.id}/bookmark`, {}, { cookie: b.cookie });
  const n1Comment = (await ctx.post(`/api/notes/${note1.id}/comments`, { content: 'n1 评论' }, { cookie: b.cookie })).body.comment;
  await ctx.post(`/api/notes/${note1.id}/comments`, { content: 'n1 回复', parentId: n1Comment.id }, { cookie: c.cookie });

  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: a.cookie })).body.unreadCount, 4); // follow + like + bm + comment
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 1); // n1 reply

  const delNoteRes = await ctx.del(`/api/notes/${note1.id}`, { cookie: a.cookie });
  assert.equal(delNoteRes.status, 200);

  aList = await ctx.get('/api/notifications', { cookie: a.cookie });
  assert.equal(aList.body.total, 1);
  assert.equal(aList.body.notifications[0].type, 'follow');
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: b.cookie })).body.unreadCount, 0);
});

test('filtering, deterministic ordering, pagination, read/read-all idempotency, persistence, and isolation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-notifications-persist-'));
  const dbPath = path.join(dir, 'app.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let ctx = await startApp(dbPath);
  const alice = await registerUser(ctx, 'alice');
  const bob = await registerUser(ctx, 'bob');
  const note = await createNote(ctx, alice.cookie, { title: '分页笔记' });

  // Create 5 distinct notifications for Alice
  await ctx.post(`/api/notes/${note.id}/like`, undefined, { cookie: bob.cookie });
  await ctx.post(`/api/notes/${note.id}/bookmark`, {}, { cookie: bob.cookie });
  await ctx.post(`/api/notes/${note.id}/comments`, { content: '评论 1' }, { cookie: bob.cookie });
  await ctx.post(`/api/notes/${note.id}/comments`, { content: '评论 2' }, { cookie: bob.cookie });
  await ctx.post(`/api/users/${alice.user.id}/follow`, undefined, { cookie: bob.cookie });

  // Invalid params
  assert.equal((await ctx.get('/api/notifications?filter=invalid', { cookie: alice.cookie })).status, 400);
  assert.equal((await ctx.get('/api/notifications?limit=0', { cookie: alice.cookie })).status, 400);
  assert.equal((await ctx.get('/api/notifications?limit=-1', { cookie: alice.cookie })).status, 400);
  assert.equal((await ctx.get('/api/notifications?offset=abc', { cookie: alice.cookie })).status, 400);

  // Limit clamped to 50
  const maxLimitRes = await ctx.get('/api/notifications?limit=200', { cookie: alice.cookie });
  assert.equal(maxLimitRes.status, 200);
  assert.equal(maxLimitRes.body.limit, 50);

  // Paginate across 5 notifications with limit=2 (no duplicates, no gaps)
  const p1 = await ctx.get('/api/notifications?limit=2&offset=0', { cookie: alice.cookie });
  const p2 = await ctx.get('/api/notifications?limit=2&offset=2', { cookie: alice.cookie });
  const p3 = await ctx.get('/api/notifications?limit=2&offset=4', { cookie: alice.cookie });
  assert.equal(p1.body.hasMore, true);
  assert.equal(p2.body.hasMore, true);
  assert.equal(p3.body.hasMore, false);
  const allPagedIds = [...p1.body.notifications, ...p2.body.notifications, ...p3.body.notifications].map((n) => n.id);
  assert.equal(allPagedIds.length, 5);
  assert.equal(new Set(allPagedIds).size, 5);

  const fullList = await ctx.get('/api/notifications?limit=20&offset=0', { cookie: alice.cookie });
  assert.deepEqual(allPagedIds, fullList.body.notifications.map((n) => n.id));

  // Verify ordering is strictly updated_at DESC, id DESC
  const rows = fullList.body.notifications;
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1];
    const curr = rows[i];
    assert.ok(
      prev.updatedAt > curr.updatedAt || (prev.updatedAt === curr.updatedAt && prev.id > curr.id),
      'Notifications must be ordered by updated_at DESC, id DESC'
    );
  }

  // Isolation: Bob trying to read Alice's notification vs missing ID vs bad ID -> uniform 404
  const aliceNotifId = rows[0].id;
  const foreignRes = await ctx.post(`/api/notifications/${aliceNotifId}/read`, undefined, { cookie: bob.cookie });
  const missingRes = await ctx.post('/api/notifications/999999/read', undefined, { cookie: bob.cookie });
  const badIdRes = await ctx.post('/api/notifications/not-a-number/read', undefined, { cookie: bob.cookie });
  assert.equal(foreignRes.status, 404);
  assert.equal(missingRes.status, 404);
  assert.equal(badIdRes.status, 404);
  assert.deepEqual(foreignRes.body, missingRes.body);
  assert.deepEqual(badIdRes.body, missingRes.body);

  // Alice's notification is still unread after Bob's attempt
  assert.equal((await ctx.get('/api/notifications/unread-count', { cookie: alice.cookie })).body.unreadCount, 5);

  // Mark one read (idempotent)
  const read1 = await ctx.post(`/api/notifications/${aliceNotifId}/read`, undefined, { cookie: alice.cookie });
  assert.equal(read1.status, 200);
  assert.deepEqual(read1.body, { ok: true, id: aliceNotifId, isRead: true, unreadCount: 4 });
  const read1Again = await ctx.post(`/api/notifications/${aliceNotifId}/read`, undefined, { cookie: alice.cookie });
  assert.equal(read1Again.status, 200);
  assert.deepEqual(read1Again.body, { ok: true, id: aliceNotifId, isRead: true, unreadCount: 4 });

  // Filter=unread returns only 4
  const unreadRes = await ctx.get('/api/notifications?filter=unread', { cookie: alice.cookie });
  assert.equal(unreadRes.status, 200);
  assert.equal(unreadRes.body.filter, 'unread');
  assert.equal(unreadRes.body.total, 4);
  assert.equal(unreadRes.body.unreadCount, 4);
  assert.equal(unreadRes.body.notifications.length, 4);
  assert.ok(unreadRes.body.notifications.every((n) => n.isRead === false));
  assert.ok(!unreadRes.body.notifications.some((n) => n.id === aliceNotifId));

  // Persistence across app restart
  await ctx.app.close();
  ctx = await startApp(dbPath);
  const relogin = await ctx.post('/api/auth/login', { username: 'alice', password: 'secret123' });
  assert.equal(relogin.status, 200);
  const aliceAfterRestart = await ctx.get('/api/notifications?filter=all', { cookie: relogin.cookie });
  assert.equal(aliceAfterRestart.body.total, 5);
  assert.equal(aliceAfterRestart.body.unreadCount, 4);
  assert.equal(aliceAfterRestart.body.notifications.find((n) => n.id === aliceNotifId).isRead, true);

  // read-all marks remaining 4 read
  const readAllRes = await ctx.post('/api/notifications/read-all', undefined, { cookie: relogin.cookie });
  assert.equal(readAllRes.status, 200);
  assert.deepEqual(readAllRes.body, { ok: true, updatedCount: 4, unreadCount: 0 });
  const readAllAgain = await ctx.post('/api/notifications/read-all', undefined, { cookie: relogin.cookie });
  assert.deepEqual(readAllAgain.body, { ok: true, updatedCount: 0, unreadCount: 0 });

  const afterReadAll = await ctx.get('/api/notifications?filter=unread', { cookie: relogin.cookie });
  assert.equal(afterReadAll.body.total, 0);
  assert.equal(afterReadAll.body.unreadCount, 0);
  assert.deepEqual(afterReadAll.body.notifications, []);

  await ctx.app.close();
});
