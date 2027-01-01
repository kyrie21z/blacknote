import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { createSession, SESSION_COOKIE } from '../src/auth.js';
import { createRealtimeHub } from '../src/realtime.js';
import { seedCommunityCatalog } from '../src/seed.js';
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

function makeTempDir(prefix = 'bn-wave3-f19-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestApp(t, options = {}) {
  const dir = makeTempDir('bn-wave3-f19-app-');
  const dbPath = options.memory ? ':memory:' : path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  const app = createApp({ dbPath, uploadsDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const openSseClients = new Set();

  t.after(async () => {
    for (const client of openSseClients) {
      client.close();
    }
    openSseClients.clear();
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

  async function loginUser(username, password) {
    const res = await req('POST', '/api/auth/login', { body: { username, password } });
    assert.equal(res.status, 200, `login ${username} failed: ${res.text}`);
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    assert.ok(cookieHeader.includes('bn_session='), 'expected session cookie on login');
    return {
      user: res.body.user,
      cookie: cookieHeader,
      headers: { Cookie: cookieHeader },
    };
  }

  function openSse(urlPath = '/api/events/stream', { cookie, lastEventId } = {}) {
    return connectSse(`http://127.0.0.1:${port}${urlPath}`, { cookie, lastEventId, trackSet: openSseClients });
  }

  return {
    app,
    db: app.db,
    dir,
    uploadsDir,
    port,
    baseUrl,
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
    put: (p, body, opts = {}) => req('PUT', p, { ...opts, body }),
    del: (p, opts) => req('DELETE', p, opts),
    registerUser,
    loginUser,
    openSse,
  };
}

function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  const comments = [];
  let id = null;
  let event = null;
  let retry = null;
  const dataLines = [];

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(':')) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const idx = line.indexOf(':');
    const field = idx === -1 ? line : line.slice(0, idx);
    let value = idx === -1 ? '' : line.slice(idx + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'id') id = value;
    else if (field === 'event') event = value;
    else if (field === 'retry') retry = Number(value);
    else if (field === 'data') dataLines.push(value);
  }

  const rawData = dataLines.join('\n');
  let data = rawData;
  if (rawData) {
    try {
      data = JSON.parse(rawData);
    } catch {
      data = rawData;
    }
  }

  return { id, event, retry, data, rawData, comments };
}

function connectSse(fullUrl, { cookie, lastEventId, trackSet } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(fullUrl);
    const headers = { Accept: 'text/event-stream' };
    if (cookie) headers.Cookie = cookie;
    if (lastEventId !== undefined && lastEventId !== null) {
      headers['Last-Event-ID'] = String(lastEventId);
    }

    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers,
      agent: false,
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.on('response', (res) => {
      res.setEncoding('utf8');
      let buffer = '';
      const frames = [];
      const waiters = [];
      let ended = false;
      const endWaiters = [];

      function notifyWaiters() {
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          const w = waiters[i];
          const found = frames.find(w.predicate);
          if (found) {
            clearTimeout(w.timer);
            waiters.splice(i, 1);
            w.resolve(found);
          }
        }
      }

      function markEnded() {
        if (ended) return;
        ended = true;
        while (endWaiters.length) {
          const w = endWaiters.shift();
          clearTimeout(w.timer);
          w.resolve();
        }
      }

      res.on('data', (chunk) => {
        buffer += chunk;
        let sepIdx;
        while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
          const rawBlock = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          if (!rawBlock.trim()) continue;
          frames.push(parseSseBlock(rawBlock));
          notifyWaiters();
        }
      });

      res.on('end', markEnded);
      res.on('close', markEnded);

      const client = {
        statusCode: res.statusCode,
        headers: res.headers,
        frames,
        get ended() {
          return ended;
        },
        waitForFrame(predicate, timeoutMs = 3000) {
          const existing = frames.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((resWait, rejWait) => {
            const entry = {
              predicate,
              resolve: resWait,
              timer: setTimeout(() => {
                const idx = waiters.indexOf(entry);
                if (idx !== -1) waiters.splice(idx, 1);
                rejWait(new Error(`Timed out waiting for SSE frame after ${timeoutMs}ms (have ${frames.length} frames)`));
              }, timeoutMs),
            };
            waiters.push(entry);
          });
        },
        waitForEnd(timeoutMs = 3000) {
          if (ended) return Promise.resolve();
          return new Promise((resEnd, rejEnd) => {
            const entry = {
              resolve: resEnd,
              timer: setTimeout(() => {
                const idx = endWaiters.indexOf(entry);
                if (idx !== -1) endWaiters.splice(idx, 1);
                rejEnd(new Error(`Timed out waiting for SSE stream end after ${timeoutMs}ms`));
              }, timeoutMs),
            };
            endWaiters.push(entry);
          });
        },
        close() {
          if (trackSet) trackSet.delete(client);
          for (const w of waiters) clearTimeout(w.timer);
          waiters.length = 0;
          for (const w of endWaiters) clearTimeout(w.timer);
          endWaiters.length = 0;
          try { req.destroy(); } catch {}
          try { res.destroy(); } catch {}
        },
      };

      if (trackSet) trackSet.add(client);
      resolve(client);
    });

    req.end();
  });
}

// ============================================================================
// 1. Real HTTP SSE Endpoint & Realtime Hub Tests
// ============================================================================

test('F19 SSE: unauthenticated GET /api/events/stream returns 401', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const res = await ctx.get('/api/events/stream');
  assert.equal(res.status, 401);
});

test('F19 SSE: authenticated stream returns exact headers, : connected frame, and monotonic notification/dm/unread_sync IDs', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const alice = await ctx.registerUser('sse_alice');
  const bob = await ctx.registerUser('sse_bob');

  const noteRes = await ctx.post('/api/notes', {
    title: 'SSE Notification Target Note',
    content: 'Testing realtime SSE delivery',
    tags: ['Systems'],
  }, { headers: alice.headers });
  assert.equal(noteRes.status, 201);
  const noteId = noteRes.body.note.id;

  const stream = await ctx.openSse('/api/events/stream', { cookie: alice.cookie });
  try {
    assert.equal(stream.statusCode, 200);
    assert.equal(stream.headers['content-type'], 'text/event-stream; charset=utf-8');
    assert.ok(String(stream.headers['cache-control'] || '').includes('no-cache'), `cache-control=${stream.headers['cache-control']}`);
    assert.equal(String(stream.headers.connection || '').toLowerCase(), 'keep-alive');
    assert.equal(stream.headers['x-accel-buffering'], 'no');

    const connected = await stream.waitForFrame((f) => f.comments.includes('connected'));
    assert.ok(connected, 'expected initial : connected frame');

    // Trigger notification + unread_sync via Bob liking Alice's note
    const likeRes = await ctx.post(`/api/notes/${noteId}/like`, {}, { headers: bob.headers });
    assert.equal(likeRes.status, 200);

    const notifFrame = await stream.waitForFrame((f) => f.event === 'notification');
    assert.equal(notifFrame.data.notification.type, 'note_like');
    assert.equal(notifFrame.data.unreadCount, 1);

    const syncAfterLike = await stream.waitForFrame(
      (f) => f.event === 'unread_sync' && Number(f.id) > Number(notifFrame.id)
    );
    assert.equal(syncAfterLike.data.notificationUnreadCount, 1);

    // Trigger dm + unread_sync via Bob sending DM to Alice
    const dmRes = await ctx.post(`/api/dm/conversations/${alice.user.id}/messages`, {
      body: 'Hello Alice via SSE!',
    }, { headers: bob.headers });
    assert.equal(dmRes.status, 201);

    const dmFrame = await stream.waitForFrame((f) => f.event === 'dm');
    assert.equal(dmFrame.data.message.body, 'Hello Alice via SSE!');
    assert.equal(dmFrame.data.unreadCount, 1);

    const syncAfterDm = await stream.waitForFrame(
      (f) => f.event === 'unread_sync' && Number(f.id) > Number(dmFrame.id)
    );
    assert.equal(syncAfterDm.data.dmUnreadCount, 1);

    // Verify strict monotonic event IDs across all pushed events
    const eventFrames = stream.frames.filter((f) => f.id !== null);
    assert.ok(eventFrames.length >= 4, `expected >=4 event frames, got ${eventFrames.length}`);
    let prevId = 0;
    for (const f of eventFrames) {
      const numericId = Number(f.id);
      assert.ok(Number.isInteger(numericId) && numericId > prevId, `non-monotonic id ${f.id} after ${prevId}`);
      prevId = numericId;
    }
  } finally {
    stream.close();
  }
});

test('F19 SSE: periodic : heartbeat frame arrives and timers clear on hub.close()', async () => {
  const hub = createRealtimeHub({ heartbeatMs: 100, retryMs: 500 });
  const server = http.createServer((req, res) => {
    hub.subscribe(req, res, { userId: 42, sessionToken: 'hb-sess-1' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  let stream = null;
  try {
    stream = await connectSse(`http://127.0.0.1:${port}/stream`);
    assert.equal(stream.statusCode, 200);
    await stream.waitForFrame((f) => f.comments.includes('connected'));
    const hb = await stream.waitForFrame((f) => f.comments.includes('heartbeat'), 1500);
    assert.ok(hb, 'expected periodic : heartbeat frame');
    assert.equal(hub.getStats().heartbeatActive, true);

    hub.close();
    await stream.waitForEnd(1500);
    assert.equal(hub.getStats().closed, true);
    assert.equal(hub.getStats().heartbeatActive, false);
    assert.equal(hub.getStats().activeClients, 0);
  } finally {
    if (stream) stream.close();
    hub.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('F19 SSE: Last-Event-ID disconnect & reconnect replays missed events with ZERO loss, ZERO duplicates, and strict cross-user isolation', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const alice = await ctx.registerUser('replay_alice');
  const bob = await ctx.registerUser('replay_bob');
  const charlie = await ctx.registerUser('replay_charlie');

  // 1. Alice connects and receives initial event
  const s1 = await ctx.openSse('/api/events/stream', { cookie: alice.cookie });
  let lastSeenId;
  try {
    await s1.waitForFrame((f) => f.comments.includes('connected'));
    const firstDm = await ctx.post(`/api/dm/conversations/${alice.user.id}/messages`, {
      body: 'msg-before-disconnect',
    }, { headers: bob.headers });
    assert.equal(firstDm.status, 201);
    const f1 = await s1.waitForFrame((f) => f.event === 'dm' && f.data.message.body === 'msg-before-disconnect');
    const sync1 = await s1.waitForFrame((f) => f.event === 'unread_sync' && Number(f.id) > Number(f1.id));
    lastSeenId = Number(sync1.id);
  } finally {
    s1.close();
  }

  // Wait briefly for server socket close cleanup
  await new Promise((r) => setTimeout(r, 30));

  // 2. While Alice is disconnected: send 2 DMs to Alice AND 1 DM to Charlie (cross-user event!)
  const missed1 = await ctx.post(`/api/dm/conversations/${alice.user.id}/messages`, {
    body: 'missed-msg-1',
  }, { headers: bob.headers });
  assert.equal(missed1.status, 201);

  const charliePrivate = await ctx.post(`/api/dm/conversations/${charlie.user.id}/messages`, {
    body: 'secret-for-charlie-only',
  }, { headers: bob.headers });
  assert.equal(charliePrivate.status, 201);

  const missed2 = await ctx.post(`/api/dm/conversations/${alice.user.id}/messages`, {
    body: 'missed-msg-2',
  }, { headers: bob.headers });
  assert.equal(missed2.status, 201);

  // 3. Alice reconnects with Last-Event-ID header
  const s2 = await ctx.openSse('/api/events/stream', {
    cookie: alice.cookie,
    lastEventId: lastSeenId,
  });
  try {
    await s2.waitForFrame((f) => f.comments.includes('connected'));
    await s2.waitForFrame((f) => f.event === 'dm' && f.data.message.body === 'missed-msg-2');
    // Allow any trailing buffered frames to flush
    await new Promise((r) => setTimeout(r, 40));

    const replayedDmBodies = s2.frames
      .filter((f) => f.event === 'dm')
      .map((f) => f.data.message.body);
    assert.deepEqual(replayedDmBodies, ['missed-msg-1', 'missed-msg-2']);

    // Verify ZERO duplicates and every replayed ID > lastSeenId
    const replayedIds = s2.frames.filter((f) => f.id !== null).map((f) => Number(f.id));
    assert.equal(new Set(replayedIds).size, replayedIds.length, 'duplicate event IDs replayed');
    for (const id of replayedIds) {
      assert.ok(id > lastSeenId, `replayed old event id ${id} <= ${lastSeenId}`);
    }

    // Verify Charlie's private DM NEVER leaked into Alice's replay
    const serialized = JSON.stringify(s2.frames);
    assert.ok(!serialized.includes('secret-for-charlie-only'), 'cross-user event leaked into Alice replay');
  } finally {
    s2.close();
  }
});

test('F19 SSE: POST /api/auth/logout closes active session SSE stream and app.close() closes live SSE streams cleanly without hanging', async () => {
  const dir = makeTempDir('bn-wave3-f19-close-');
  const app = createApp({ dbPath: ':memory:', uploadsDir: path.join(dir, 'uploads') });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function reg(username) {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'password123' }),
    });
    assert.equal(res.status, 201);
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    return { cookie };
  }

  let logoutStream = null;
  let closeStream = null;
  try {
    const u1 = await reg('logout_sse_user');
    const u2 = await reg('shutdown_sse_user');

    logoutStream = await connectSse(`${baseUrl}/api/events/stream`, { cookie: u1.cookie });
    await logoutStream.waitForFrame((f) => f.comments.includes('connected'));

    closeStream = await connectSse(`${baseUrl}/api/events/stream`, { cookie: u2.cookie });
    await closeStream.waitForFrame((f) => f.comments.includes('connected'));
    assert.equal(app.realtimeHub.getStats().activeClients, 2);

    // Logout u1 -> closes u1's SSE stream, leaves u2 connected
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: u1.cookie },
    });
    assert.equal(logoutRes.status, 200);
    await logoutStream.waitForEnd(2000);
    assert.equal(logoutStream.ended, true);
    assert.equal(closeStream.ended, false);
    assert.equal(app.realtimeHub.getStats().activeClients, 1);

    // app.close() must actively close remaining SSE streams and finish quickly (zero hang)
    const started = Date.now();
    await app.close();
    const elapsed = Date.now() - started;
    await closeStream.waitForEnd(2000);
    assert.equal(closeStream.ended, true);
    assert.ok(elapsed < 2000, `app.close() hung too long: ${elapsed}ms`);
    assert.equal(app.realtimeHub.getStats().closed, true);
    assert.equal(app.realtimeHub.getStats().activeClients, 0);
  } finally {
    if (logoutStream) logoutStream.close();
    if (closeStream) closeStream.close();
    try { await app.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. 1:1 DM & User Block REST API Tests
// ============================================================================

test('F19 DM: seeded CS·AI demo conversations (3 pairs = 13 messages) are idempotent and ordered by latest message DESC', async (t) => {
  // Fresh DB idempotency verification
  const freshDir = makeTempDir('bn-wave3-dm-seed-');
  const freshDb = openDatabase(':memory:');
  try {
    const seed1 = seedCommunityCatalog(freshDb, { uploadsDir: path.join(freshDir, 'uploads') });
    assert.equal(seed1.seeded, true);
    assert.equal(seed1.inserted.dmMessages, 13);

    const seed2 = seedCommunityCatalog(freshDb, { uploadsDir: path.join(freshDir, 'uploads') });
    assert.equal(seed2.seeded, false);
    assert.equal(freshDb.prepare('SELECT COUNT(*) AS c FROM dm_messages').get().c, 13);
  } finally {
    freshDb.close();
    fs.rmSync(freshDir, { recursive: true, force: true });
  }

  // App startup auto-seed verification + REST API ordering
  const ctx = await startTestApp(t, { memory: true });
  const totalDm = ctx.db.prepare('SELECT COUNT(*) AS c FROM dm_messages').get().c;
  assert.equal(totalDm, 13);

  // Idempotent 2nd run on app DB must not insert duplicate DM messages
  const reseed = seedCommunityCatalog(ctx.db, { uploadsDir: ctx.uploadsDir });
  assert.equal(reseed.seeded, false);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM dm_messages').get().c, 13);

  // Verify the 3 distinct conversation pairs in DB (5 + 4 + 4 = 13)
  const pairCounts = ctx.db.prepare(`
    SELECT
      CASE WHEN sender_id < recipient_id THEN sender_id ELSE recipient_id END AS a,
      CASE WHEN sender_id < recipient_id THEN recipient_id ELSE sender_id END AS b,
      COUNT(*) AS cnt
    FROM dm_messages
    GROUP BY a, b
    ORDER BY cnt DESC
  `).all();
  assert.equal(pairCounts.length, 3);
  assert.deepEqual(pairCounts.map((r) => r.cnt), [5, 4, 4]);

  // Verify API ordering & peer metadata for seeded user tensor_wu
  const tensorRow = ctx.db.prepare('SELECT id, username FROM users WHERE username = ?').get('tensor_wu');
  assert.ok(tensorRow, 'expected seeded user tensor_wu');
  const tensorSession = createSession(ctx.db, tensorRow.id);
  const tensor = {
    user: tensorRow,
    cookie: `${SESSION_COOKIE}=${tensorSession.token}`,
    headers: { Cookie: `${SESSION_COOKIE}=${tensorSession.token}` },
  };
  const convRes = await ctx.get('/api/dm/conversations', { headers: tensor.headers });
  assert.equal(convRes.status, 200);
  assert.equal(convRes.body.conversations.length, 1);
  assert.equal(convRes.body.conversations[0].peer.username, 'vllm_xu');
  assert.equal(convRes.body.conversations[0].unreadCount, 1);
  assert.equal(convRes.body.totalUnread, 1);

  // Add a second newer conversation for tensor_wu -> must sort first (DESC)
  const newPeer = await ctx.registerUser('dm_sort_peer');
  const sendNew = await ctx.post(`/api/dm/conversations/${tensor.user.id}/messages`, {
    body: 'Brand new latest conversation message',
  }, { headers: newPeer.headers });
  assert.equal(sendNew.status, 201);

  const convRes2 = await ctx.get('/api/dm/conversations', { headers: tensor.headers });
  assert.equal(convRes2.status, 200);
  assert.equal(convRes2.body.conversations.length, 2);
  assert.equal(convRes2.body.conversations[0].peer.username, 'dm_sort_peer');
  assert.equal(convRes2.body.conversations[1].peer.username, 'vllm_xu');
  assert.equal(convRes2.body.totalUnread, 2);
});

test('F19 DM: strict 2-party isolation on conversation messages and GET /api/dm/messages/:id', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const alice = await ctx.registerUser('iso_alice');
  const bob = await ctx.registerUser('iso_bob');
  const eve = await ctx.registerUser('iso_eve');

  const sent = await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, {
    body: 'Top secret between Alice and Bob',
  }, { headers: alice.headers });
  assert.equal(sent.status, 201);
  const msgId = sent.body.message.id;

  // Alice and Bob can both read the message by ID
  const aliceGet = await ctx.get(`/api/dm/messages/${msgId}`, { headers: alice.headers });
  assert.equal(aliceGet.status, 200);
  assert.equal(aliceGet.body.message.body, 'Top secret between Alice and Bob');

  const bobGet = await ctx.get(`/api/dm/messages/${msgId}`, { headers: bob.headers });
  assert.equal(bobGet.status, 200);

  // Eve (3rd party) gets 403 on message ID
  const eveGetById = await ctx.get(`/api/dm/messages/${msgId}`, { headers: eve.headers });
  assert.equal(eveGetById.status, 403);

  // Eve checking conversation with Alice or Bob sees 0 messages from Alice<->Bob pair
  const eveWithAlice = await ctx.get(`/api/dm/conversations/${alice.user.id}/messages`, { headers: eve.headers });
  assert.equal(eveWithAlice.status, 200);
  assert.equal(eveWithAlice.body.messages.length, 0);

  const eveWithBob = await ctx.get(`/api/dm/conversations/${bob.user.id}/messages`, { headers: eve.headers });
  assert.equal(eveWithBob.status, 200);
  assert.equal(eveWithBob.body.messages.length, 0);

  // Eve's conversation list is empty
  const eveConvs = await ctx.get('/api/dm/conversations', { headers: eve.headers });
  assert.equal(eveConvs.status, 200);
  assert.equal(eveConvs.body.conversations.length, 0);
});

test('F19 DM: validation (empty/oversize/self -> 400, nonexistent -> 404), bidirectional block/unblock (403 -> 201), dedupe, and read receipt SSE', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const alice = await ctx.registerUser('dm_val_alice');
  const bob = await ctx.registerUser('dm_val_bob');

  // Validation: empty, whitespace, oversize (>2000), self -> 400; nonexistent -> 404
  assert.equal((await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, { body: '' }, { headers: alice.headers })).status, 400);
  assert.equal((await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, { body: '   \n\t  ' }, { headers: alice.headers })).status, 400);
  assert.equal((await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, { body: 'x'.repeat(2001) }, { headers: alice.headers })).status, 400);
  assert.equal((await ctx.post(`/api/dm/conversations/${alice.user.id}/messages`, { body: 'self msg' }, { headers: alice.headers })).status, 400);
  assert.equal((await ctx.post('/api/dm/conversations/999999/messages', { body: 'ghost' }, { headers: alice.headers })).status, 404);

  // Bidirectional block enforcement
  const blockRes = await ctx.post(`/api/users/${bob.user.id}/block`, {}, { headers: alice.headers });
  assert.equal(blockRes.status, 200);
  assert.equal(blockRes.body.blocked, true);

  // Neither Alice (blocker) nor Bob (blocked) can send DM
  const blockedSend1 = await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, {
    body: 'Alice trying while blocking Bob',
  }, { headers: alice.headers });
  assert.equal(blockedSend1.status, 403);

  const blockedSend2 = await ctx.post(`/api/dm/conversations/${alice.user.id}/messages`, {
    body: 'Bob trying while blocked by Alice',
  }, { headers: bob.headers });
  assert.equal(blockedSend2.status, 403);

  // Unblock restores DM in both directions
  const unblockRes = await ctx.del(`/api/users/${bob.user.id}/block`, { headers: alice.headers });
  assert.equal(unblockRes.status, 200);
  assert.equal(unblockRes.body.blocked, false);

  // Connect Bob's SSE to verify live delivery + dedupe + read receipt sync
  const bobStream = await ctx.openSse('/api/events/stream', { cookie: bob.cookie });
  const aliceStream = await ctx.openSse('/api/events/stream', { cookie: alice.cookie });
  try {
    await bobStream.waitForFrame((f) => f.comments.includes('connected'));
    await aliceStream.waitForFrame((f) => f.comments.includes('connected'));

    // 1. clientMsgId idempotent dedupe
    const c1 = await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, {
      body: 'Idempotent clientMsgId message',
      clientMsgId: 'client-dedupe-001',
    }, { headers: alice.headers });
    assert.equal(c1.status, 201);
    assert.equal(c1.body.deduped, false);

    const c2 = await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, {
      body: 'Idempotent clientMsgId message',
      clientMsgId: 'client-dedupe-001',
    }, { headers: alice.headers });
    assert.equal(c2.status, 200);
    assert.equal(c2.body.deduped, true);
    assert.equal(c2.body.message.id, c1.body.message.id);

    // 2. 3s window identical-body dedupe (without clientMsgId)
    const w1 = await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, {
      body: '3s window dedupe payload',
    }, { headers: alice.headers });
    assert.equal(w1.status, 201);
    assert.equal(w1.body.deduped, false);

    const w2 = await ctx.post(`/api/dm/conversations/${bob.user.id}/messages`, {
      body: '3s window dedupe payload',
    }, { headers: alice.headers });
    assert.equal(w2.status, 200);
    assert.equal(w2.body.deduped, true);
    assert.equal(w2.body.message.id, w1.body.message.id);

    // Bob should receive exactly 2 live SSE 'dm' events (not 4)
    await bobStream.waitForFrame((f) => f.event === 'dm' && f.data.message.id === w1.body.message.id);
    await new Promise((r) => setTimeout(r, 40));
    const bobDmEvents = bobStream.frames.filter((f) => f.event === 'dm');
    assert.equal(bobDmEvents.length, 2);

    // Mark conversation read as Bob -> sets read_at and pushes unread_sync SSE to Bob & Alice
    const readRes = await ctx.post(`/api/dm/conversations/${alice.user.id}/read`, {}, { headers: bob.headers });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.body.updatedCount, 2);
    assert.ok(readRes.body.readAt, 'expected readAt timestamp');
    assert.equal(readRes.body.totalUnread, 0);

    const bobReadSync = await bobStream.waitForFrame(
      (f) => f.event === 'unread_sync' && f.data.reason === 'dm_read'
    );
    assert.equal(bobReadSync.data.dmUnreadCount, 0);

    const aliceReadSync = await aliceStream.waitForFrame(
      (f) => f.event === 'unread_sync' && f.data.reason === 'dm_read'
    );
    assert.equal(aliceReadSync.data.peerId, bob.user.id);
    assert.ok(aliceReadSync.data.readAt);

    // Verify persisted read_at in conversation messages
    const msgsRes = await ctx.get(`/api/dm/conversations/${alice.user.id}/messages`, { headers: bob.headers });
    assert.equal(msgsRes.status, 200);
    assert.equal(msgsRes.body.messages.length, 2);
    assert.equal(msgsRes.body.unreadCount, 0);
    for (const m of msgsRes.body.messages) {
      assert.ok(m.readAt, `message ${m.id} should have readAt set`);
    }
  } finally {
    bobStream.close();
    aliceStream.close();
  }
});

// ============================================================================
// 3. Frontend VM Tests for F19 (EventSource, BroadcastChannel, Backoff, DM Modal)
// ============================================================================

function parseAttributes(attrString) {
  const attrs = new Map();
  const re = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs.set(name, val);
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
    hidden: attrs.has('hidden'),
    disabled: attrs.has('disabled'),
    focused: false,
    parentElement: null,
    children: [],
    scrollTop: 0,
    scrollHeight: 400,
    style: {},
    dataset,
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
      let stopped = false;
      const evt = {
        type: event.type,
        target: event.target || el,
        currentTarget: el,
        key: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        ...event,
      };
      const handlers = listeners.get(evt.type) || [];
      for (const fn of handlers) fn(evt);
      if (!stopped && el.parentElement && typeof el.parentElement.dispatchEvent === 'function') {
        el.parentElement.dispatchEvent(evt);
      } else if (!stopped && registry && evt.type === 'keydown') {
        registry.dispatchDocumentKeydown(evt);
      }
      return evt;
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() { el.focused = true; },
    blur() { el.focused = false; },
    scrollIntoView() {},
    getBoundingClientRect() { return { left: 100, top: 100, right: 300, bottom: 132, width: 200, height: 32 }; },
    matches(selector) {
      if (!selector) return false;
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
    _appendParsedChild(child) {
      el.children.push(child);
    },
  };
  return el;
}

function createF19VmHarness(fetchHandler) {
  const elementsById = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const intervals = new Map();
  const timeouts = new Map();
  let nextIntervalId = 1;
  let nextTimeoutId = 1;
  const eventSources = [];
  const broadcastChannels = [];
  const unhandledErrors = [];

  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const registry = {
    register(id, el) { elementsById.set(id, el); },
    unregister(id, el) {
      if (elementsById.get(id) === el) elementsById.delete(id);
    },
    dispatchDocumentKeydown(evt) {
      const handlers = documentListeners.get('keydown') || [];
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

  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.readyState = 1;
      this.listeners = new Map();
      this.onopen = null;
      this.onerror = null;
      eventSources.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, { data, lastEventId = '' } = {}) {
      if (this.closed) return;
      const evt = {
        type,
        data: typeof data === 'string' ? data : JSON.stringify(data),
        lastEventId: String(lastEventId),
      };
      const handlers = this.listeners.get(type) || [];
      for (const fn of handlers) fn(evt);
    }
    triggerError() {
      if (this.closed) return;
      if (typeof this.onerror === 'function') this.onerror(new Error('sse error'));
    }
    close() {
      this.closed = true;
      this.readyState = 2;
    }
  }

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.closed = false;
      this.onmessage = null;
      this.posted = [];
      broadcastChannels.push(this);
    }
    postMessage(msg) {
      if (this.closed) return;
      this.posted.push(msg);
      for (const ch of broadcastChannels) {
        if (ch !== this && !ch.closed && ch.name === this.name && typeof ch.onmessage === 'function') {
          ch.onmessage({ data: msg });
        }
      }
    }
    close() {
      this.closed = true;
    }
  }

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
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    localStorage,
    EventSource: MockEventSource,
    BroadcastChannel: MockBroadcastChannel,
  };

  const mockSetInterval = (fn, ms) => {
    const id = nextIntervalId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  const mockClearInterval = (id) => {
    intervals.delete(id);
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
    const result = await fetchHandler(String(url), {
      method: options.method || 'GET',
      body: options.body || null,
    });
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
    EventSource: MockEventSource,
    BroadcastChannel: MockBroadcastChannel,
    fetch: fetchMock,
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
    setInterval: mockSetInterval,
    clearInterval: mockClearInterval,
    console,
  });

  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  async function flush(ticks = 8) {
    for (let i = 0; i < ticks; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function runPendingTimeouts(predicate = () => true) {
    const due = Array.from(timeouts.values()).filter(predicate);
    for (const item of due) {
      timeouts.delete(item.id);
      item.fn();
    }
    return due.map((d) => d.ms);
  }

  function cleanup() {
    timeouts.clear();
    intervals.clear();
    for (const s of eventSources) s.close();
    for (const c of broadcastChannels) c.close();
    process.removeListener('unhandledRejection', onUnhandled);
    assert.deepEqual(unhandledErrors, [], `unexpected unhandled rejections: ${unhandledErrors.join('; ')}`);
  }

  return {
    document,
    window: windowObj,
    intervals,
    timeouts,
    eventSources,
    broadcastChannels,
    flush,
    runPendingTimeouts,
    cleanup,
    evalInVm: (expr) => vm.runInContext(expr, context),
  };
}

test('F19 Frontend VM: EventSource replaces 60s polling, handles dm/notification/unread_sync, deduplicates via BroadcastChannel, backs off on error, and tears down on logout', async () => {
  let authed = true;
  const harness = createF19VmHarness(async (url, opts) => {
    if (url === '/api/auth/me') {
      return authed
        ? { status: 200, body: { authenticated: true, user: { id: 10, username: 'vm_alice' } } }
        : { status: 200, body: { authenticated: false, user: null } };
    }
    if (url === '/api/auth/logout' && opts.method === 'POST') {
      authed = false;
      return { status: 200, body: { ok: true } };
    }
    if (url.startsWith('/api/tags')) return { status: 200, body: { presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] } };
    if (url.startsWith('/api/notes')) return { status: 200, body: { notes: [], total: 0, hasMore: false } };
    if (url === '/api/notifications/unread-count') return { status: 200, body: { unreadCount: 0 } };
    if (url === '/api/dm/unread-count') return { status: 200, body: { unreadCount: 0 } };
    if (url === '/api/dm/conversations') return { status: 200, body: { conversations: [], totalUnread: 0 } };
    return { status: 200, body: {} };
  });

  try {
    await harness.flush(10);

    // 1. Connects /api/events/stream WITHOUT starting 60s setInterval polling
    assert.equal(harness.intervals.size, 0, 'EventSource active must NOT start setInterval polling');
    assert.equal(harness.eventSources.length, 1);
    assert.equal(harness.eventSources[0].url, '/api/events/stream');
    assert.equal(harness.broadcastChannels.length, 1);
    assert.equal(harness.broadcastChannels[0].name, 'blacknote_realtime');

    const es1 = harness.eventSources[0];
    const ch1 = harness.broadcastChannels[0];

    // 2. Handles notification, dm, and unread_sync SSE events + broadcasts cross-tab
    es1.emit('notification', {
      lastEventId: '101',
      data: {
        notification: { id: 501, type: 'note_like', actorUsername: 'bob', isRead: false, createdAt: '2026-12-31T10:00:00.000Z' },
        unreadCount: 1,
      },
    });
    assert.equal(harness.document.getElementById('notif-unread-count').textContent, '1');
    assert.equal(ch1.posted.some((m) => m.type === 'notification' && m.eventId === '101'), true);

    es1.emit('dm', {
      lastEventId: '102',
      data: {
        message: { id: 901, senderId: 20, recipientId: 10, body: 'Hello from SSE', createdAt: '2026-12-31T10:01:00.000Z', readAt: null },
        peer: { id: 20, username: 'peer_bob', bio: null },
        unreadCount: 1,
      },
    });
    assert.equal(harness.document.getElementById('dm-unread-count').textContent, '1');
    assert.equal(ch1.posted.some((m) => m.type === 'dm' && m.eventId === '102'), true);

    // 3. Cross-tab BroadcastChannel dedupe: receiving duplicate eventId from peer tab does NOT double increment
    ch1.onmessage({
      data: {
        type: 'dm',
        tabId: 'other_tab_xyz',
        eventId: '102',
        payload: {
          message: { id: 901, senderId: 20, recipientId: 10, body: 'Hello from SSE', createdAt: '2026-12-31T10:01:00.000Z', readAt: null },
          peer: { id: 20, username: 'peer_bob' },
        },
      },
    });
    assert.equal(harness.document.getElementById('dm-unread-count').textContent, '1');

    // Receiving a NEW eventId from another tab increments unread count cleanly
    ch1.onmessage({
      data: {
        type: 'dm',
        tabId: 'other_tab_xyz',
        eventId: '103',
        payload: {
          message: { id: 902, senderId: 20, recipientId: 10, body: 'Second msg via peer tab', createdAt: '2026-12-31T10:02:00.000Z', readAt: null },
          peer: { id: 20, username: 'peer_bob' },
        },
      },
    });
    assert.equal(harness.document.getElementById('dm-unread-count').textContent, '2');

    // unread_sync updates both counters
    es1.emit('unread_sync', {
      lastEventId: '104',
      data: { notificationUnreadCount: 3, dmUnreadCount: 4, reason: 'sync' },
    });
    assert.equal(harness.document.getElementById('notif-unread-count').textContent, '3');
    assert.equal(harness.document.getElementById('dm-unread-count').textContent, '4');

    // 4. Reconnect with exponential backoff (1000ms -> 2000ms -> 4000ms) preserving ?lastEventId=104
    es1.triggerError();
    await harness.flush(6);
    assert.equal(es1.closed, true);
    const timerId1 = harness.evalInVm('state.realtimeReconnectTimer');
    assert.ok(timerId1 != null, 'expected reconnect timer 1');
    const delays1 = harness.runPendingTimeouts((t) => t.id === timerId1);
    assert.deepEqual(delays1, [1000]);
    assert.equal(harness.eventSources.length, 2);
    assert.equal(harness.eventSources[1].url, '/api/events/stream?lastEventId=104');

    // Trigger another error immediately -> backoff doubles to 2000ms
    harness.eventSources[1].triggerError();
    await harness.flush(6);
    const timerId2 = harness.evalInVm('state.realtimeReconnectTimer');
    assert.ok(timerId2 != null, 'expected reconnect timer 2');
    const delays2 = harness.runPendingTimeouts((t) => t.id === timerId2);
    assert.deepEqual(delays2, [2000]);
    assert.equal(harness.eventSources.length, 3);

    // Trigger a 3rd error -> backoff doubles to 4000ms
    harness.eventSources[2].triggerError();
    await harness.flush(6);
    const timerId3 = harness.evalInVm('state.realtimeReconnectTimer');
    assert.ok(timerId3 != null, 'expected reconnect timer 3');
    const delays3 = harness.runPendingTimeouts((t) => t.id === timerId3);
    assert.deepEqual(delays3, [4000]);
    assert.equal(harness.eventSources.length, 4);
    assert.equal(harness.eventSources[3].closed, false);

    // 5. Logout tears down SSE stream, BroadcastChannel, timers, and state cleanly
    const activeEs = harness.eventSources[3];
    harness.document.getElementById('logout-btn').click();
    await harness.flush(8);

    assert.equal(activeEs.closed, true, 'logout must close active EventSource');
    assert.equal(ch1.closed, true, 'logout must close BroadcastChannel');
    assert.equal(harness.intervals.size, 0);
    assert.equal(harness.evalInVm('state.realtimeSource'), null);
    assert.equal(harness.evalInVm('state.realtimeLastEventId'), null);
    assert.equal(harness.evalInVm('state.dmUnreadCount'), 0);
  } finally {
    harness.cleanup();
  }
});

test('F19 Frontend VM: DM modal open/close, Esc layered close, and / shortcut blocked while DM modal is open', async () => {
  const harness = createF19VmHarness(async (url) => {
    if (url === '/api/auth/me') {
      return { status: 200, body: { authenticated: true, user: { id: 10, username: 'vm_alice' } } };
    }
    if (url.startsWith('/api/tags')) return { status: 200, body: { presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] } };
    if (url.startsWith('/api/notes')) return { status: 200, body: { notes: [], total: 0, hasMore: false } };
    if (url === '/api/notifications/unread-count') return { status: 200, body: { unreadCount: 0 } };
    if (url === '/api/dm/unread-count') return { status: 200, body: { unreadCount: 1 } };
    if (url === '/api/dm/conversations') {
      return {
        status: 200,
        body: {
          conversations: [{
            peerId: 20,
            peer: { id: 20, username: 'tensor_wu', bio: 'ML Systems' },
            lastMessage: { id: 1, senderId: 20, recipientId: 10, body: 'Hi', readAt: null, createdAt: '2026-12-31T10:00:00.000Z' },
            unreadCount: 1,
            isBlockedByMe: false,
            hasBlockedMe: false,
          }],
          totalUnread: 1,
        },
      };
    }
    return { status: 200, body: {} };
  });

  try {
    await harness.flush(10);
    const dmModal = harness.document.getElementById('dm-modal');
    const searchInput = harness.document.getElementById('search-input');

    assert.equal(dmModal.hidden, true);

    // Open DM modal via header button
    harness.document.getElementById('open-dm-btn').click();
    await harness.flush(6);
    assert.equal(dmModal.hidden, false);
    assert.equal(harness.evalInVm('state.dmModalOpen'), true);

    // `/` shortcut MUST be blocked while DM modal is open
    searchInput.focused = false;
    const slashWhileOpen = harness.document.dispatchEvent({ type: 'keydown', key: '/', target: harness.document.body });
    assert.equal(slashWhileOpen.defaultPrevented, false);
    assert.equal(searchInput.focused, false);

    // Layered Esc: if profileModal is underneath DM modal, first Esc closes DM modal ONLY, second Esc closes profileModal
    harness.evalInVm('state.profileModalOpen = true; els.profileModal.hidden = false;');
    const esc1 = harness.document.dispatchEvent({ type: 'keydown', key: 'Escape', target: harness.document.body });
    assert.equal(esc1.defaultPrevented, true);
    assert.equal(dmModal.hidden, true);
    assert.equal(harness.evalInVm('state.dmModalOpen'), false);
    assert.equal(harness.evalInVm('state.profileModalOpen'), true, 'Esc must close DM modal layer before underlying profileModal');

    const esc2 = harness.document.dispatchEvent({ type: 'keydown', key: 'Escape', target: harness.document.body });
    assert.equal(esc2.defaultPrevented, true);
    assert.equal(harness.evalInVm('state.profileModalOpen'), false);

    // Now that all modals are closed, `/` focuses #search-input again
    const slashAfterClose = harness.document.dispatchEvent({ type: 'keydown', key: '/', target: harness.document.body });
    assert.equal(slashAfterClose.defaultPrevented, true);
    assert.equal(searchInput.focused, true);
  } finally {
    harness.cleanup();
  }
});
