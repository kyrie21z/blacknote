import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blacknote-round2-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function withApp(t) {
  const dir = createTempDir(t);
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  const app = createApp({ dbPath, uploadsDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
  });

  async function request(method, reqPath, { body, headers = {} } = {}) {
    const opts = { method, headers: { ...headers } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${reqPath}`, opts);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [];
    const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
    return { status: res.status, body: json, cookie, setCookies, headers: res.headers };
  }

  async function registerUser(username, password = 'password123') {
    const res = await request('POST', '/api/auth/register', {
      body: { username, password },
    });
    assert.equal(res.status, 201, `register ${username} failed: ${JSON.stringify(res.body)}`);
    return {
      user: res.body.user,
      cookie: res.cookie,
      headers: { Cookie: res.cookie },
    };
  }

  return {
    app,
    baseUrl,
    request,
    get: (p, opts) => request('GET', p, opts),
    post: (p, body, opts) => request('POST', p, { ...opts, body }),
    del: (p, opts) => request('DELETE', p, opts),
    registerUser,
  };
}

function hasChinese(str) {
  return typeof str === 'string' && /[\u4e00-\u9fff]/.test(str);
}

test('follow/unfollow enforces auth, self-follow ban, 404, idempotency, and counts', async (t) => {
  const ctx = await withApp(t);
  const alice = await ctx.registerUser('alice');
  const bob = await ctx.registerUser('bob');
  const carol = await ctx.registerUser('carol');

  // Unauthenticated -> 401
  const unauthPost = await ctx.post(`/api/users/${bob.user.id}/follow`, {});
  assert.equal(unauthPost.status, 401);
  assert.ok(hasChinese(unauthPost.body.error));

  const unauthDel = await ctx.del(`/api/users/${bob.user.id}/follow`);
  assert.equal(unauthDel.status, 401);
  assert.ok(hasChinese(unauthDel.body.error));

  // Invalid / nonexistent user -> 404
  for (const badId of ['0', '-1', 'abc', '99999']) {
    const badPost = await ctx.post(`/api/users/${badId}/follow`, {}, { headers: alice.headers });
    assert.equal(badPost.status, 404);
    assert.equal(badPost.body.error, '用户不存在');

    const badDel = await ctx.del(`/api/users/${badId}/follow`, { headers: alice.headers });
    assert.equal(badDel.status, 404);
    assert.equal(badDel.body.error, '用户不存在');
  }

  // Self follow / unfollow -> 400
  const selfPost = await ctx.post(`/api/users/${alice.user.id}/follow`, {}, { headers: alice.headers });
  assert.equal(selfPost.status, 400);
  assert.equal(selfPost.body.error, '不能关注自己');

  const selfDel = await ctx.del(`/api/users/${alice.user.id}/follow`, { headers: alice.headers });
  assert.equal(selfDel.status, 400);
  assert.equal(selfDel.body.error, '不能取消关注自己');

  // DB CHECK constraint also blocks self-follow
  assert.throws(() => {
    ctx.app.db
      .prepare('INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)')
      .run(alice.user.id, alice.user.id, new Date().toISOString());
  });

  // Alice follows Bob (idempotent double POST)
  const f1 = await ctx.post(`/api/users/${bob.user.id}/follow`, {}, { headers: alice.headers });
  assert.equal(f1.status, 200);
  assert.deepEqual(f1.body, {
    ok: true,
    userId: bob.user.id,
    isFollowing: true,
    followerCount: 1,
    followingCount: 0,
    actorFollowingCount: 1,
  });

  const f2 = await ctx.post(`/api/users/${bob.user.id}/follow`, {}, { headers: alice.headers });
  assert.equal(f2.status, 200);
  assert.deepEqual(f2.body, f1.body);

  // Carol also follows Bob -> Bob followerCount = 2, Carol actorFollowingCount = 1
  const cf = await ctx.post(`/api/users/${bob.user.id}/follow`, {}, { headers: carol.headers });
  assert.equal(cf.status, 200);
  assert.deepEqual(cf.body, {
    ok: true,
    userId: bob.user.id,
    isFollowing: true,
    followerCount: 2,
    followingCount: 0,
    actorFollowingCount: 1,
  });

  // Alice follows Carol -> Alice actorFollowingCount = 2, Carol followerCount = 1
  const ac = await ctx.post(`/api/users/${carol.user.id}/follow`, {}, { headers: alice.headers });
  assert.equal(ac.status, 200);
  assert.equal(ac.body.actorFollowingCount, 2);
  assert.equal(ac.body.followerCount, 1);

  // Cross-user isolation: Bob's followingCount is still 0
  const bobProfile = await ctx.get(`/api/users/${bob.user.id}/profile`, { headers: carol.headers });
  assert.equal(bobProfile.status, 200);
  assert.equal(bobProfile.body.profile.stats.followerCount, 2);
  assert.equal(bobProfile.body.profile.stats.followingCount, 0);
  assert.equal(bobProfile.body.profile.isFollowing, true);

  // Alice unfollows Bob (idempotent double DELETE)
  const u1 = await ctx.del(`/api/users/${bob.user.id}/follow`, { headers: alice.headers });
  assert.equal(u1.status, 200);
  assert.deepEqual(u1.body, {
    ok: true,
    userId: bob.user.id,
    isFollowing: false,
    followerCount: 1,
    followingCount: 0,
    actorFollowingCount: 1,
  });

  const u2 = await ctx.del(`/api/users/${bob.user.id}/follow`, { headers: alice.headers });
  assert.equal(u2.status, 200);
  assert.deepEqual(u2.body, u1.body);
});

test('author profile returns stats, enforces bookmark privacy, and paginates tabs', async (t) => {
  const ctx = await withApp(t);
  const author = await ctx.registerUser('ProfileAuthor');
  const viewer = await ctx.registerUser('ProfileViewer');

  // Create 3 notes for author
  const createdIds = [];
  for (let i = 1; i <= 3; i += 1) {
    const res = await ctx.post(
      '/api/notes',
      { title: `Author Note ${i}`, content: `Body ${i}`, tags: ['LLM'] },
      { headers: author.headers }
    );
    assert.equal(res.status, 201);
    createdIds.push(res.body.note.id);
  }

  // Viewer likes author's first two notes; author likes seed notes 1 & 2 and bookmarks 1 & 3
  await ctx.post(`/api/notes/${createdIds[0]}/like`, {}, { headers: viewer.headers });
  await ctx.post(`/api/notes/${createdIds[1]}/like`, {}, { headers: viewer.headers });
  await ctx.post('/api/notes/1/like', {}, { headers: author.headers });
  await ctx.post('/api/notes/2/like', {}, { headers: author.headers });
  await ctx.post('/api/notes/1/bookmark', {}, { headers: author.headers });
  await ctx.post('/api/notes/3/bookmark', {}, { headers: author.headers });
  await ctx.post(`/api/users/${author.user.id}/follow`, {}, { headers: viewer.headers });

  // 404 nonexistent / invalid id
  for (const badId of ['0', 'abc', '99999']) {
    const res = await ctx.get(`/api/users/${badId}/profile`);
    assert.equal(res.status, 404);
    assert.equal(res.body.error, '用户不存在');
  }

  // Invalid tab -> 400
  const badTab = await ctx.get(`/api/users/${author.user.id}/profile?tab=drafts`);
  assert.equal(badTab.status, 400);
  assert.ok(hasChinese(badTab.body.error));

  // Invalid pagination -> 400
  const badLimit = await ctx.get(`/api/users/${author.user.id}/profile?tab=posts&limit=0`);
  assert.equal(badLimit.status, 400);
  assert.ok(hasChinese(badLimit.body.error));

  // Self profile (posts tab with pagination)
  const selfPosts = await ctx.get(`/api/users/${author.user.id}/profile?tab=posts&limit=2&offset=0`, {
    headers: author.headers,
  });
  assert.equal(selfPosts.status, 200);
  assert.equal(selfPosts.body.profile.id, author.user.id);
  assert.equal(selfPosts.body.profile.username, 'ProfileAuthor');
  assert.equal(typeof selfPosts.body.profile.createdAt, 'string');
  assert.equal(selfPosts.body.profile.bio, null);
  assert.equal(selfPosts.body.profile.isSelf, true);
  assert.equal(selfPosts.body.profile.isFollowing, false);
  assert.deepEqual(selfPosts.body.profile.stats, {
    followingCount: 0,
    followerCount: 1,
    likeReceivedCount: 2,
    postCount: 3,
    likeGivenCount: 2,
    bookmarkCount: 2,
  });
  assert.equal(selfPosts.body.tab, 'posts');
  assert.equal(selfPosts.body.total, 3);
  assert.equal(selfPosts.body.limit, 2);
  assert.equal(selfPosts.body.offset, 0);
  assert.equal(selfPosts.body.hasMore, true);
  assert.equal(selfPosts.body.nextOffset, 2);
  assert.deepEqual(
    selfPosts.body.notes.map((n) => n.id),
    [createdIds[2], createdIds[1]]
  );

  // Page 2 of posts
  const selfPostsP2 = await ctx.get(`/api/users/${author.user.id}/profile?tab=posts&limit=2&offset=2`, {
    headers: author.headers,
  });
  assert.equal(selfPostsP2.status, 200);
  assert.deepEqual(selfPostsP2.body.notes.map((n) => n.id), [createdIds[0]]);
  assert.equal(selfPostsP2.body.hasMore, false);
  assert.equal(selfPostsP2.body.nextOffset, null);

  // Self likes tab
  const selfLikes = await ctx.get(`/api/users/${author.user.id}/profile?tab=likes&limit=1&offset=0`, {
    headers: author.headers,
  });
  assert.equal(selfLikes.status, 200);
  assert.equal(selfLikes.body.total, 2);
  assert.equal(selfLikes.body.notes.length, 1);
  assert.equal(selfLikes.body.notes[0].id, 2);
  assert.equal(selfLikes.body.hasMore, true);
  assert.equal(selfLikes.body.nextOffset, 1);

  // Self bookmarks tab -> 200
  const selfBookmarks = await ctx.get(`/api/users/${author.user.id}/profile?tab=bookmarks`, {
    headers: author.headers,
  });
  assert.equal(selfBookmarks.status, 200);
  assert.equal(selfBookmarks.body.total, 2);
  assert.deepEqual(selfBookmarks.body.notes.map((n) => n.id), [3, 1]);

  // Other user viewing profile: bookmarkCount is null, bookmarks tab -> 403
  const otherPosts = await ctx.get(`/api/users/${author.user.id}/profile?tab=posts`, {
    headers: viewer.headers,
  });
  assert.equal(otherPosts.status, 200);
  assert.equal(otherPosts.body.profile.isSelf, false);
  assert.equal(otherPosts.body.profile.isFollowing, true);
  assert.equal(otherPosts.body.profile.stats.bookmarkCount, null);

  const otherBookmarks = await ctx.get(`/api/users/${author.user.id}/profile?tab=bookmarks`, {
    headers: viewer.headers,
  });
  assert.equal(otherBookmarks.status, 403);
  assert.equal(otherBookmarks.body.error, '仅本人可查看收藏列表');

  // Unauth viewing bookmarks tab -> 403
  const anonBookmarks = await ctx.get(`/api/users/${author.user.id}/profile?tab=bookmarks`);
  assert.equal(anonBookmarks.status, 403);
  assert.equal(anonBookmarks.body.error, '仅本人可查看收藏列表');

  // Unauth viewing public likes tab -> 200
  const anonLikes = await ctx.get(`/api/users/${author.user.id}/profile?tab=likes`);
  assert.equal(anonLikes.status, 200);
  assert.equal(anonLikes.body.total, 2);
});

test('dual feed supports discover/following with auth, empty state, filters, and sorting', async (t) => {
  const ctx = await withApp(t);
  const viewer = await ctx.registerUser('feed_viewer');
  const authorA = await ctx.registerUser('author_a');
  const authorB = await ctx.registerUser('author_b');
  const authorC = await ctx.registerUser('author_c');

  // Unauth following feed -> 401
  const unauth = await ctx.get('/api/notes?feed=following');
  assert.equal(unauth.status, 401);
  assert.ok(hasChinese(unauth.body.error));

  // Logged-in with 0 follows -> empty list + followingCount: 0
  const emptyFollowing = await ctx.get('/api/notes?feed=following', { headers: viewer.headers });
  assert.equal(emptyFollowing.status, 200);
  assert.equal(emptyFollowing.body.feed, 'following');
  assert.equal(emptyFollowing.body.followingCount, 0);
  assert.equal(emptyFollowing.body.total, 0);
  assert.deepEqual(emptyFollowing.body.notes, []);
  assert.equal(emptyFollowing.body.hasMore, false);
  assert.equal(emptyFollowing.body.nextOffset, null);

  // Create notes for viewer (self), A, B, C
  const selfNote = (
    await ctx.post('/api/notes', { title: 'Self Alpha', content: 'self', tags: ['LLM'] }, { headers: viewer.headers })
  ).body.note;
  const noteA = (
    await ctx.post('/api/notes', { title: 'AuthorA Alpha', content: 'alpha detail', tags: ['LLM'] }, { headers: authorA.headers })
  ).body.note;
  const noteB = (
    await ctx.post('/api/notes', { title: 'AuthorB Beta', content: 'alpha in body', tags: ['Systems'] }, { headers: authorB.headers })
  ).body.note;
  const noteC = (
    await ctx.post('/api/notes', { title: 'AuthorC Alpha', content: 'hidden', tags: ['LLM'] }, { headers: authorC.headers })
  ).body.note;

  // Give noteA 2 likes, noteB 0 likes
  await ctx.post(`/api/notes/${noteA.id}/like`, {}, { headers: viewer.headers });
  await ctx.post(`/api/notes/${noteA.id}/like`, {}, { headers: authorC.headers });

  // Viewer follows A and B (not C)
  await ctx.post(`/api/users/${authorA.user.id}/follow`, {}, { headers: viewer.headers });
  await ctx.post(`/api/users/${authorB.user.id}/follow`, {}, { headers: viewer.headers });

  // Following feed (latest) -> only B, A (excludes self and C)
  const latest = await ctx.get('/api/notes?feed=following&sort=latest', { headers: viewer.headers });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.followingCount, 2);
  assert.equal(latest.body.total, 2);
  assert.deepEqual(latest.body.notes.map((n) => n.id), [noteB.id, noteA.id]);

  // Following feed (popular) -> A (2 likes), B (0 likes)
  const popular = await ctx.get('/api/notes?feed=following&sort=popular', { headers: viewer.headers });
  assert.equal(popular.status, 200);
  assert.deepEqual(popular.body.notes.map((n) => n.id), [noteA.id, noteB.id]);

  // Following feed + tag filter
  const tagged = await ctx.get('/api/notes?feed=following&tag=LLM', { headers: viewer.headers });
  assert.equal(tagged.status, 200);
  assert.deepEqual(tagged.body.notes.map((n) => n.id), [noteA.id]);

  // Following feed + keyword search (relevant)
  const searched = await ctx.get('/api/notes?feed=following&sort=relevant&q=Alpha', { headers: viewer.headers });
  assert.equal(searched.status, 200);
  assert.equal(searched.body.followingCount, 2);
  assert.deepEqual(searched.body.notes.map((n) => n.id), [noteA.id, noteB.id]);

  // Unknown feed falls back to discover
  const fallback = await ctx.get('/api/notes?feed=invalid&limit=50', { headers: viewer.headers });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.feed, 'discover');
  const ids = fallback.body.notes.map((n) => n.id);
  assert.ok(ids.includes(selfNote.id));
  assert.ok(ids.includes(noteC.id));
});

test('GET /api/notes pagination defaults, clamping, slicing, and 400 validation', async (t) => {
  const ctx = await withApp(t);
  const author = await ctx.registerUser('pager');

  const initial = await ctx.get('/api/notes');
  assert.equal(initial.status, 200);
  const baseTotal = initial.body.total;
  assert.equal(baseTotal, 64);

  // Add 25 more notes -> total baseTotal + 25 (89)
  const expectedTotal = baseTotal + 25;
  for (let i = 1; i <= 25; i += 1) {
    const res = await ctx.post(
      '/api/notes',
      { title: `PageItem ${i}`, content: `Batch paginate item ${i}`, tags: ['PaginationTag'] },
      { headers: author.headers }
    );
    assert.equal(res.status, 201);
  }

  // Default limit=20
  const p1 = await ctx.get('/api/notes');
  assert.equal(p1.status, 200);
  assert.equal(p1.body.limit, 20);
  assert.equal(p1.body.offset, 0);
  assert.equal(p1.body.total, expectedTotal);
  assert.equal(p1.body.notes.length, 20);
  assert.equal(p1.body.hasMore, true);
  assert.equal(p1.body.nextOffset, 20);

  // Walk remaining pages with default limit=20 and verify zero duplicates
  const seenIds = new Set(p1.body.notes.map((n) => n.id));
  let nextOffset = p1.body.nextOffset;
  while (nextOffset !== null) {
    const page = await ctx.get(`/api/notes?offset=${nextOffset}`);
    assert.equal(page.status, 200);
    assert.equal(page.body.limit, 20);
    assert.equal(page.body.offset, nextOffset);
    assert.equal(page.body.total, expectedTotal);
    for (const note of page.body.notes) {
      assert.equal(seenIds.has(note.id), false, `duplicate note ${note.id}`);
      seenIds.add(note.id);
    }
    if (page.body.hasMore) {
      assert.equal(page.body.nextOffset, nextOffset + page.body.notes.length);
      nextOffset = page.body.nextOffset;
    } else {
      assert.equal(page.body.nextOffset, null);
      nextOffset = null;
    }
  }
  assert.equal(seenIds.size, expectedTotal);

  // limit=100 clamps to 50 and hasMore=true when total > 50
  const clamped = await ctx.get('/api/notes?limit=100');
  assert.equal(clamped.status, 200);
  assert.equal(clamped.body.limit, 50);
  assert.equal(clamped.body.total, expectedTotal);
  assert.equal(clamped.body.notes.length, 50);
  assert.equal(clamped.body.hasMore, true);
  assert.equal(clamped.body.nextOffset, 50);

  const clampedPage2 = await ctx.get('/api/notes?limit=100&offset=50');
  assert.equal(clampedPage2.status, 200);
  assert.equal(clampedPage2.body.limit, 50);
  assert.equal(clampedPage2.body.notes.length, expectedTotal - 50);
  assert.equal(clampedPage2.body.hasMore, false);
  assert.equal(clampedPage2.body.nextOffset, null);

  // Pagination works with sort=relevant&q=...
  const relP1 = await ctx.get('/api/notes?sort=relevant&q=PageItem&limit=10&offset=0');
  assert.equal(relP1.status, 200);
  assert.equal(relP1.body.total, 25);
  assert.equal(relP1.body.limit, 10);
  assert.equal(relP1.body.offset, 0);
  assert.equal(relP1.body.notes.length, 10);
  assert.equal(relP1.body.hasMore, true);
  assert.equal(relP1.body.nextOffset, 10);

  // Invalid limit / offset -> 400 with Chinese message
  for (const badQuery of [
    'limit=0',
    'limit=-1',
    'limit=1.5',
    'limit=abc',
    'offset=-1',
    'offset=1.5',
    'offset=xyz',
  ]) {
    const res = await ctx.get(`/api/notes?${badQuery}`);
    assert.equal(res.status, 400, badQuery);
    assert.ok(hasChinese(res.body.error), `expected Chinese error for ${badQuery}, got ${res.body.error}`);
  }
});

test('GET /api/tags returns hotTags ordered by count DESC, name ASC, max 10, count > 0', async (t) => {
  const ctx = await withApp(t);
  const author = await ctx.registerUser('tagger');

  // Compute max seeded tag count dynamically so HotOne/HotTwo cleanly outrank all seeded tags
  const baselineTags = await ctx.get('/api/tags');
  assert.equal(baselineTags.status, 200);
  const maxSeedTagCount = Math.max(...baselineTags.body.tags.map((x) => x.count));
  const hotOneCount = maxSeedTagCount + 2;
  const hotTwoCount = maxSeedTagCount + 1;

  const customTags = [
    ['TagZ', 1],
    ['TagA', 1],
    ['HotOne', hotOneCount],
    ['HotTwo', hotTwoCount],
  ];
  for (const [tag, count] of customTags) {
    for (let i = 0; i < count; i += 1) {
      const res = await ctx.post(
        '/api/notes',
        { title: `${tag} ${i}`, content: 'body', tags: [tag] },
        { headers: author.headers }
      );
      assert.equal(res.status, 201);
    }
  }

  const res = await ctx.get('/api/tags');
  assert.equal(res.status, 200);
  // Existing presetTags/tags contract intact
  assert.deepEqual(res.body.presetTags, ['LLM', 'Systems', 'Algorithms', 'Papers']);
  assert.deepEqual(
    res.body.tags.slice(0, 4).map((x) => x.name),
    ['LLM', 'Systems', 'Algorithms', 'Papers']
  );

  // hotTags constraints
  const hot = res.body.hotTags;
  assert.ok(Array.isArray(hot));
  assert.equal(hot.length, 10);
  assert.ok(hot.every((x) => x.count > 0));
  assert.equal(hot[0].name, 'HotOne');
  assert.equal(hot[0].count, hotOneCount);
  assert.equal(hot[1].name, 'HotTwo');
  assert.equal(hot[1].count, hotTwoCount);

  // Verify strict ordering: count DESC, name ASC (case-insensitive)
  for (let i = 1; i < hot.length; i += 1) {
    const prev = hot[i - 1];
    const curr = hot[i];
    if (prev.count === curr.count) {
      assert.ok(
        prev.name.toLowerCase().localeCompare(curr.name.toLowerCase()) <= 0,
        `expected ${prev.name} <= ${curr.name}`
      );
    } else {
      assert.ok(prev.count > curr.count, `expected ${prev.count} > ${curr.count}`);
    }
  }
});

test('deleting a note updates following feed, bookmarks, likes, profile stats, and hotTags', async (t) => {
  const ctx = await withApp(t);
  const author = await ctx.registerUser('del_author');
  const reader = await ctx.registerUser('del_reader');

  const baselineTags = await ctx.get('/api/tags');
  const baseSystemsCount = baselineTags.body.hotTags.find((tag) => tag.name === 'Systems').count;
  const baseLlmCount = baselineTags.body.hotTags.find((tag) => tag.name === 'LLM').count;

  await ctx.post(`/api/users/${author.user.id}/follow`, {}, { headers: reader.headers });

  // Publish note with unique tag + hot tag to verify both tag removal and hotTags decrement
  const created = await ctx.post(
    '/api/notes',
    { title: 'Ephemeral Note', content: 'to be deleted', tags: ['AAUniqueHotTag', 'Systems'] },
    { headers: author.headers }
  );
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;

  // Also publish two notes with shared tag + hot tag to verify count decrement on delete
  const shared1 = await ctx.post(
    '/api/notes',
    { title: 'Shared Note 1', content: 'keep me', tags: ['AARetainedTag', 'LLM'] },
    { headers: author.headers }
  );
  const shared2 = await ctx.post(
    '/api/notes',
    { title: 'Shared Note 2', content: 'delete me', tags: ['AARetainedTag', 'LLM'] },
    { headers: author.headers }
  );
  assert.equal(shared1.status, 201);
  assert.equal(shared2.status, 201);

  // Reader likes and bookmarks the ephemeral note
  await ctx.post(`/api/notes/${noteId}/like`, {}, { headers: reader.headers });
  await ctx.post(`/api/notes/${noteId}/bookmark`, {}, { headers: reader.headers });

  // Sanity check before delete
  assert.equal((await ctx.get('/api/notes?feed=following', { headers: reader.headers })).body.total, 3);
  assert.equal((await ctx.get('/api/bookmarks', { headers: reader.headers })).body.total, 1);
  assert.equal(
    (await ctx.get(`/api/users/${reader.user.id}/profile?tab=likes`, { headers: reader.headers })).body.total,
    1
  );
  assert.equal(
    (await ctx.get(`/api/users/${author.user.id}/profile`, { headers: author.headers })).body.profile.stats.likeReceivedCount,
    1
  );
  const tagsBefore = await ctx.get('/api/tags');
  assert.ok(tagsBefore.body.tags.some((tag) => tag.name === 'AAUniqueHotTag' && tag.count === 1));
  assert.ok(tagsBefore.body.tags.some((tag) => tag.name === 'AARetainedTag' && tag.count === 2));
  assert.ok(tagsBefore.body.hotTags.some((tag) => tag.name === 'Systems' && tag.count === baseSystemsCount + 1));
  assert.ok(tagsBefore.body.hotTags.some((tag) => tag.name === 'LLM' && tag.count === baseLlmCount + 2));

  // Author deletes both target notes
  const deleted = await ctx.del(`/api/notes/${noteId}`, { headers: author.headers });
  assert.equal(deleted.status, 200);
  const deletedShared = await ctx.del(`/api/notes/${shared2.body.note.id}`, { headers: author.headers });
  assert.equal(deletedShared.status, 200);

  // Immediately reflected everywhere
  assert.equal((await ctx.get('/api/notes?feed=following', { headers: reader.headers })).body.total, 1);
  assert.equal((await ctx.get('/api/bookmarks', { headers: reader.headers })).body.total, 0);
  const readerLikes = await ctx.get(`/api/users/${reader.user.id}/profile?tab=likes`, { headers: reader.headers });
  assert.equal(readerLikes.body.total, 0);
  assert.equal(readerLikes.body.profile.stats.likeGivenCount, 0);
  const readerBookmarks = await ctx.get(`/api/users/${reader.user.id}/profile?tab=bookmarks`, { headers: reader.headers });
  assert.equal(readerBookmarks.body.total, 0);
  assert.equal(readerBookmarks.body.profile.stats.bookmarkCount, 0);
  const authorProfile = await ctx.get(`/api/users/${author.user.id}/profile`, { headers: author.headers });
  assert.equal(authorProfile.body.profile.stats.likeReceivedCount, 0);
  assert.equal(authorProfile.body.profile.stats.postCount, 1);

  const tagsAfter = await ctx.get('/api/tags');
  assert.ok(!tagsAfter.body.hotTags.some((tag) => tag.name === 'AAUniqueHotTag'));
  assert.ok(!tagsAfter.body.tags.some((tag) => tag.name === 'AAUniqueHotTag'));
  assert.ok(tagsAfter.body.tags.some((tag) => tag.name === 'AARetainedTag' && tag.count === 1));
  assert.ok(tagsAfter.body.hotTags.some((tag) => tag.name === 'Systems' && tag.count === baseSystemsCount));
  assert.ok(tagsAfter.body.hotTags.some((tag) => tag.name === 'LLM' && tag.count === baseLlmCount + 1));
});
