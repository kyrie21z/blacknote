import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { seedCommunityCatalog, ensureSeedRevisions, WAVE4_SEED_NOTES, ORIGINAL_SEED_NOTES } from '../src/seed.js';
import {
  computeLineDiff,
  ensureBaselineRevisionForNote,
  hydrateRevisionCountsByNoteIds,
  listNoteRevisions,
} from '../src/revisions.js';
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
import * as motion from '../src/motion.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

function makeTempDir(prefix = 'bn-f14-revisions-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestApp(t, options = {}) {
  const dir = makeTempDir('bn-f14-app-');
  const dbPath = options.dbPath || (options.memory ? ':memory:' : path.join(dir, 'blacknote.db'));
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
    baseUrl,
    dir,
    req,
    get: (p, opts) => req('GET', p, opts),
    post: (p, body, opts = {}) => req('POST', p, { ...opts, body }),
    put: (p, body, opts = {}) => req('PUT', p, { ...opts, body }),
    registerUser,
  };
}

/* =========================================================================
 * 1. Schema migration & idempotent seeded revisions
 * ========================================================================= */

test('F14 Schema & Seed: idempotent migration, 3 revs on flagship #65, 2 revs on #1/#2, zero duplicates on re-run', (t) => {
  const dir = makeTempDir('bn-f14-seed-');
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');

  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const db = openDatabase(dbPath);
  t.after(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
  });

  seedCommunityCatalog(db, { uploadsDir });

  const noteCountBefore = Number(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c);
  assert.equal(noteCountBefore, 65, 'must preserve exact 65 seed notes');

  // Verify Flagship Note #65 has 3 progressive revisions ending in exact live note
  const flagshipNote = db
    .prepare('SELECT * FROM notes WHERE title = ?')
    .get(WAVE4_SEED_NOTES[0].title);
  assert.ok(flagshipNote, 'flagship note #65 should exist');
  const flagshipRevs = listNoteRevisions(db, flagshipNote.id);
  assert.equal(flagshipRevs.totalRevisions, 3);
  assert.equal(flagshipRevs.currentRevisionNumber, 3);
  assert.deepEqual(
    flagshipRevs.revisions.map((r) => r.revisionNumber),
    [3, 2, 1],
    'revisions should be ordered newest-first'
  );
  const flagshipV3Row = db
    .prepare('SELECT * FROM note_revisions WHERE note_id = ? AND revision_number = 3')
    .get(flagshipNote.id);
  assert.equal(flagshipV3Row.title, flagshipNote.title);
  assert.equal(flagshipV3Row.content, flagshipNote.content);

  // Verify Note #1 & Note #2 have 2 revisions each
  const orig1 = db.prepare('SELECT * FROM notes WHERE title = ?').get(ORIGINAL_SEED_NOTES[0].title);
  const orig2 = db.prepare('SELECT * FROM notes WHERE title = ?').get(ORIGINAL_SEED_NOTES[1].title);
  assert.ok(orig1 && orig2, 'orig:1 and orig:2 should exist');

  const orig1Revs = listNoteRevisions(db, orig1.id);
  const orig2Revs = listNoteRevisions(db, orig2.id);
  assert.equal(orig1Revs.totalRevisions, 2);
  assert.equal(orig2Revs.totalRevisions, 2);

  // Verify batched revision count hydration without N+1
  const countsMap = hydrateRevisionCountsByNoteIds(db, [flagshipNote.id, orig1.id, orig2.id, 99999]);
  assert.equal(countsMap.get(flagshipNote.id), 3);
  assert.equal(countsMap.get(orig1.id), 2);
  assert.equal(countsMap.get(orig2.id), 2);
  assert.equal(countsMap.get(99999), 1, 'unmaterialized note defaults to 1');

  const revTotalFirst = Number(db.prepare('SELECT COUNT(*) AS c FROM note_revisions').get().c);

  // Re-running seedCommunityCatalog and ensureSeedRevisions produces 0 duplicates & 0 note mutations
  const secondSeed = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(secondSeed.seeded, false);
  const secondEnsure = ensureSeedRevisions(db);
  assert.equal(secondEnsure.inserted, 0);

  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c), 65);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM note_revisions').get().c), revTotalFirst);

  // Simulate pre-F14 65-note DB (clear note_revisions, re-run ensureSeedRevisions)
  db.exec('DELETE FROM note_revisions');
  const upgraded = ensureSeedRevisions(db);
  assert.equal(upgraded.inserted, 7, 'should backfill 3 + 2 + 2 = 7 seed revisions');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c), 65);
});

/* =========================================================================
 * 2. Pure zero-dependency computeLineDiff unit tests
 * ========================================================================= */

test('F14 Diff Engine: adds, removes, unchanged, multi-hunk, CRLF, empty/identical, and large-input OOM guard', () => {
  // Identical & empty
  const emptyBoth = computeLineDiff('', '');
  assert.equal(emptyBoth.changed, false);
  assert.equal(emptyBoth.added_lines, 0);
  assert.equal(emptyBoth.removed_lines, 0);
  assert.equal(emptyBoth.unchanged_lines, 0);
  assert.deepEqual(emptyBoth.hunks, []);

  const fromEmpty = computeLineDiff('', 'alpha\nbeta');
  assert.equal(fromEmpty.changed, true);
  assert.equal(fromEmpty.added_lines, 2);
  assert.equal(fromEmpty.removed_lines, 0);
  assert.equal(fromEmpty.lines[0].oldLine, null);
  assert.equal(fromEmpty.lines[0].newLine, 1);
  assert.equal(fromEmpty.lines[1].newLine, 2);

  // CRLF normalization
  const crlfSame = computeLineDiff('line1\r\nline2\r\nline3', 'line1\nline2\nline3');
  assert.equal(crlfSame.changed, false);
  assert.equal(crlfSame.unchanged_lines, 3);
  assert.deepEqual(crlfSame.hunks, []);

  // Multi-hunk separation with contextLines = 2
  const oldDoc = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`);
  const newDoc = oldDoc.slice();
  newDoc[1] = 'row-2-edited';
  newDoc.splice(17, 1, 'row-18-a', 'row-18-b');
  const multi = computeLineDiff(oldDoc.join('\n'), newDoc.join('\n'), { contextLines: 2 });
  assert.equal(multi.changed, true);
  assert.equal(multi.removed_lines, 2);
  assert.equal(multi.added_lines, 3);
  assert.equal(multi.unchanged_lines, 18);
  assert.equal(multi.hunks.length, 2, 'distant edits should split into 2 distinct hunks');
  assert.equal(multi.hunks[0].oldStart, 1);
  assert.ok(multi.hunks[1].oldStart >= 15);

  // Large input linear fallback guard (m * n > 250000 -> 600 * 600 = 360000)
  const sharedHead = ['header-1', 'header-2'];
  const sharedTail = ['footer-1', 'footer-2'];
  const bigOld = [...sharedHead, ...Array.from({ length: 600 }, (_, i) => `old-${i}`), ...sharedTail].join('\n');
  const bigNew = [...sharedHead, ...Array.from({ length: 600 }, (_, i) => `new-${i}`), ...sharedTail].join('\n');
  const startMs = Date.now();
  const bigDiff = computeLineDiff(bigOld, bigNew);
  const elapsedMs = Date.now() - startMs;
  assert.equal(bigDiff.changed, true);
  assert.equal(bigDiff.unchanged_lines, 4, 'prefix and suffix should still match');
  assert.equal(bigDiff.removed_lines, 600);
  assert.equal(bigDiff.added_lines, 600);
  assert.ok(elapsedMs < 1500, `large fallback diff should finish quickly, took ${elapsedMs}ms`);
});

/* =========================================================================
 * 3. REST API: auto-capture on POST/PUT, list revisions, diff, and rollback
 * ========================================================================= */

test('F14 API: POST/PUT auto-capture revisions, diff prev/current, rollback auth/403/404, immutable v+1, FTS5 sync', async (t) => {
  const ctx = await startTestApp(t, { memory: true });
  const author = await ctx.registerUser('rev_author_u1');
  const other = await ctx.registerUser('rev_other_u2');

  // Create note -> captures v1
  const created = await ctx.post(
    '/api/notes',
    {
      title: 'FlashAttention V1 Note',
      content: 'line one\nalpha_v1_unique_token\nline three',
      tags: ['LLM', 'CUDA'],
    },
    { headers: author.headers }
  );
  assert.equal(created.status, 201);
  const noteId = created.body.note.id;
  assert.equal(created.body.note.revisionCount, 1);

  // Edit #1 -> captures v2
  const edited2 = await ctx.put(
    `/api/notes/${noteId}`,
    {
      title: 'FlashAttention V2 Note',
      content: 'line one\nbeta_v2_token\nline three\nline four',
      tags: ['LLM', 'CUDA', 'Systems'],
    },
    { headers: author.headers }
  );
  assert.equal(edited2.status, 200);
  assert.equal(edited2.body.note.revisionCount, 2);

  // Edit #2 -> captures v3
  const edited3 = await ctx.put(
    `/api/notes/${noteId}`,
    {
      title: 'FlashAttention V3 Note',
      content: 'line one\ngamma_v3_only_token\nline three\nline four\nline five',
      tags: ['LLM', 'Papers'],
    },
    { headers: author.headers }
  );
  assert.equal(edited3.status, 200);
  assert.equal(edited3.body.note.revisionCount, 3);

  // GET /api/notes/:id/revisions (author vs other vs guest vs 404)
  const listAuthor = await ctx.get(`/api/notes/${noteId}/revisions`, { headers: author.headers });
  assert.equal(listAuthor.status, 200);
  assert.equal(listAuthor.body.noteId, noteId);
  assert.equal(listAuthor.body.currentRevisionNumber, 3);
  assert.equal(listAuthor.body.totalRevisions, 3);
  assert.equal(listAuthor.body.canRollback, true);
  assert.deepEqual(
    listAuthor.body.revisions.map((r) => r.revisionNumber),
    [3, 2, 1]
  );
  assert.equal(listAuthor.body.revisions[0].isCurrent, true);
  assert.equal(listAuthor.body.revisions[2].isCurrent, false);

  const listOther = await ctx.get(`/api/notes/${noteId}/revisions`, { headers: other.headers });
  assert.equal(listOther.status, 200);
  assert.equal(listOther.body.canRollback, false);

  const listGuest = await ctx.get(`/api/notes/${noteId}/revisions`);
  assert.equal(listGuest.status, 200);
  assert.equal(listGuest.body.canRollback, false);

  const listMissing = await ctx.get('/api/notes/999999/revisions');
  assert.equal(listMissing.status, 404);

  const rev1 = listAuthor.body.revisions.find((r) => r.revisionNumber === 1);
  const rev2 = listAuthor.body.revisions.find((r) => r.revisionNumber === 2);

  // GET /api/notes/:id/revisions/:revId/diff (prev vs current + 404s)
  const diffV2Prev = await ctx.get(`/api/notes/${noteId}/revisions/${rev2.id}/diff?compare=prev`);
  assert.equal(diffV2Prev.status, 200);
  assert.equal(diffV2Prev.body.compareTarget, 'prev');
  assert.equal(diffV2Prev.body.baseRevision.revisionNumber, 1);
  assert.equal(diffV2Prev.body.titleDiff.changed, true);
  assert.equal(diffV2Prev.body.titleDiff.before, 'FlashAttention V1 Note');
  assert.equal(diffV2Prev.body.titleDiff.after, 'FlashAttention V2 Note');
  assert.deepEqual(diffV2Prev.body.tagsDiff.added, ['Systems']);
  assert.equal(diffV2Prev.body.removed_lines, 1);
  assert.equal(diffV2Prev.body.added_lines, 2);

  const diffV1Current = await ctx.get(`/api/notes/${noteId}/revisions/${rev1.id}/diff?compare=current`);
  assert.equal(diffV1Current.status, 200);
  assert.equal(diffV1Current.body.compareTarget, 'current');
  assert.equal(diffV1Current.body.titleDiff.before, 'FlashAttention V1 Note');
  assert.equal(diffV1Current.body.titleDiff.after, 'FlashAttention V3 Note');
  assert.deepEqual(diffV1Current.body.tagsDiff.added, ['Papers']);
  assert.deepEqual(diffV1Current.body.tagsDiff.removed, ['CUDA']);
  assert.ok(diffV1Current.body.diff.lines.some((l) => l.type === 'remove' && l.text === 'alpha_v1_unique_token'));
  assert.ok(diffV1Current.body.diff.lines.some((l) => l.type === 'add' && l.text === 'gamma_v3_only_token'));

  assert.equal((await ctx.get(`/api/notes/${noteId}/revisions/999999/diff`)).status, 404);
  assert.equal((await ctx.get(`/api/notes/999999/revisions/${rev1.id}/diff`)).status, 404);

  // POST rollback permission & error boundaries
  const guestRollback = await ctx.post(`/api/notes/${noteId}/revisions/${rev1.id}/rollback`);
  assert.equal(guestRollback.status, 401);

  const nonAuthorRollback = await ctx.post(
    `/api/notes/${noteId}/revisions/${rev1.id}/rollback`,
    undefined,
    { headers: other.headers }
  );
  assert.equal(nonAuthorRollback.status, 403);
  assert.equal(nonAuthorRollback.body.error, '仅笔记作者可回滚历史版本');

  const invalidRevRollback = await ctx.post(
    `/api/notes/${noteId}/revisions/999999/rollback`,
    undefined,
    { headers: author.headers }
  );
  assert.equal(invalidRevRollback.status, 404);

  // Author rollback to v1 -> creates immutable v4, keeps v1/v2/v3 intact, syncs FTS5
  const rollbackRes = await ctx.post(
    `/api/notes/${noteId}/revisions/${rev1.id}/rollback`,
    undefined,
    { headers: author.headers }
  );
  assert.equal(rollbackRes.status, 200);
  assert.equal(rollbackRes.body.rolledBackFromRevisionNumber, 1);
  assert.equal(rollbackRes.body.totalRevisions, 4);
  assert.equal(rollbackRes.body.revision.revisionNumber, 4);
  assert.equal(rollbackRes.body.note.title, 'FlashAttention V1 Note');
  assert.deepEqual(rollbackRes.body.note.tags, ['LLM', 'CUDA']);
  assert.equal(rollbackRes.body.note.revisionCount, 4);

  // All 4 revisions remain intact
  const listAfter = await ctx.get(`/api/notes/${noteId}/revisions`, { headers: author.headers });
  assert.equal(listAfter.body.totalRevisions, 4);
  assert.deepEqual(
    listAfter.body.revisions.map((r) => r.revisionNumber),
    [4, 3, 2, 1]
  );

  // FTS5 search synced: v1 token now matches, v3-only token no longer matches
  const searchV1 = await ctx.get('/api/notes?q=alpha_v1_unique_token');
  assert.equal(searchV1.status, 200);
  assert.ok(searchV1.body.notes.some((n) => n.id === noteId), 'FTS5 should index restored v1 content');

  const searchV3 = await ctx.get('/api/notes?q=gamma_v3_only_token');
  assert.equal(searchV3.status, 200);
  assert.ok(!searchV3.body.notes.some((n) => n.id === noteId), 'FTS5 should drop rolled-back v3 content');
});

/* =========================================================================
 * 4. Frontend VM tests: toggle, timeline/diff XSS escaping, rollback UI, Esc
 * ========================================================================= */

function createMockElement(id = '', tagName = 'DIV') {
  const attrs = new Map();
  if (id) attrs.set('id', id);
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    _innerHTML: '',
    scrollTop: 0,
    style: {},
    dataset: {},
    children: [],
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) { classes.add(name); return true; }
        classes.delete(name); return false;
      },
      contains(name) { return classes.has(name); },
    },
    get innerHTML() { return this._innerHTML; },
    set innerHTML(val) { this._innerHTML = String(val ?? ''); },
    setAttribute(name, value) {
      attrs.set(name, String(value));
      if (name === 'id') this.id = String(value);
    },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      const list = listeners.get(event.type) || [];
      for (const fn of list.slice()) fn(event);
    },
    click() {
      this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
    },
    focus() { this._focused = true; },
    blur() { this._focused = false; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      return child;
    },
    contains() { return false; },
    getBoundingClientRect() { return { top: 0, left: 0, width: 320, height: 100, right: 320, bottom: 100 }; },
  };
  return el;
}

function createFrontendVm(fetchHandler) {
  const elements = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const unhandledErrors = [];

  const getOrCreate = (id) => {
    if (!elements.has(id)) {
      elements.set(id, createMockElement(id));
    }
    return elements.get(id);
  };

  // Pre-seed critical elements with initial hidden defaults matching public/index.html
  [
    'detail-modal',
    'auth-modal',
    'compose-modal',
    'notifications-modal',
    'detail-revisions-panel',
    'toggle-revisions-btn',
    'bookmark-toast',
    'bookmark-toast-action',
    'revisions-panel-error',
    'detail-delete-confirm',
  ].forEach((id) => {
    getOrCreate(id).hidden = true;
  });

  const document = {
    body: createMockElement('body', 'BODY'),
    documentElement: createMockElement('html', 'HTML'),
    hidden: false,
    activeElement: null,
    getElementById: (id) => getOrCreate(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement('', tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      const list = docListeners.get(event.type) || [];
      for (const fn of list.slice()) fn(event);
    },
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { href: 'http://127.0.0.1:3000/', pathname: '/', search: '', hash: '', origin: 'http://127.0.0.1:3000' },
    history: { replaceState() {}, pushState() {} },
    scrollTo() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
  };

  const storage = new Map();
  const localStorageObj = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
  };

  const sandbox = {
    globalThis: null,
    console: {
      log() {},
      warn() {},
      error(...args) { unhandledErrors.push(args.join(' ')); },
    },
    window: windowObj,
    document,
    navigator: { clipboard: { writeText: async () => {} } },
    location: windowObj.location,
    history: windowObj.history,
    localStorage: localStorageObj,
    fetch: async (url, init = {}) => {
      const result = await fetchHandler(String(url), init);
      const bodyStr = JSON.stringify(result.body ?? {});
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        headers: { get: () => 'application/json' },
        text: async () => bodyStr,
        json: async () => result.body,
      };
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    WeakMap,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    Date,
    JSON,
    RegExp,
    Promise,
    Error,
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    normalizeCodeLanguage,
    highlightCodeHtml,
    createHeadingSlug,
    __blacknoteMotion: motion,
  };
  sandbox.globalThis = sandbox;

  const strippedSource = appSource.replace(/^import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];\s*\r?\n/, '');
  vm.runInNewContext(strippedSource, sandbox, { filename: 'public/app.js' });

  const tick = async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  };

  return {
    document,
    getEl: getOrCreate,
    unhandledErrors,
    tick,
    run: (code) => vm.runInNewContext(code, sandbox),
  };
}

test('F14 Frontend VM: toggle badge/panel, XSS-safe diff rendering, author rollback refresh, non-author hide, layered Escape', async () => {
  let rollbackCalled = 0;
  let currentNoteState = {
    id: 65,
    title: 'Current Note <img src=x onerror=alert(1)>',
    content: '# Current\n<script>alert("xss")</script>\nstable line',
    summary: 'Current summary',
    authorId: 10,
    authorUsername: 'tensor_wu',
    tags: ['LLM', '<script>tag</script>'],
    likeCount: 12,
    liked: false,
    commentCount: 0,
    bookmarkCount: 0,
    bookmarked: false,
    bookmarkedFolderIds: [],
    images: [],
    createdAt: '2026-12-31T09:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
    canEdit: true,
    canDelete: true,
    revisionCount: 2,
  };
  let canRollbackFlag = true;
  let revisionsPayload = {
    noteId: 65,
    currentRevisionNumber: 2,
    totalRevisions: 2,
    canRollback: true,
    revisions: [
      {
        id: 202,
        noteId: 65,
        revisionNumber: 2,
        title: currentNoteState.title,
        tags: currentNoteState.tags,
        editorUsername: 'tensor_wu',
        createdAt: '2026-12-31T10:00:00.000Z',
        isCurrent: true,
        added_lines: 1,
        removed_lines: 1,
        vsCurrent: { added_lines: 0, removed_lines: 0, changed: false },
      },
      {
        id: 201,
        noteId: 65,
        revisionNumber: 1,
        title: 'Old Title <script>old()</script>',
        tags: ['LLM'],
        editorUsername: 'tensor_wu',
        createdAt: '2026-12-30T09:00:00.000Z',
        isCurrent: false,
        added_lines: 2,
        removed_lines: 0,
        vsCurrent: { added_lines: 1, removed_lines: 1, changed: true },
      },
    ],
  };

  const fetched = [];
  const vmEnv = createFrontendVm(async (url, init) => {
    fetched.push(`${init.method || 'GET'} ${url}`);
    if (url.startsWith('/api/auth/me')) {
      return { status: 200, body: { authenticated: true, user: { id: 10, username: 'tensor_wu' } } };
    }
    if (url.startsWith('/api/tags')) {
      return { status: 200, body: { preset: ['LLM'], recommended: ['LLM'], tags: [] } };
    }
    if (url.startsWith('/api/notifications/unread-count')) {
      return { status: 200, body: { unreadCount: 0 } };
    }
    if (url.startsWith('/api/dm/unread-count')) {
      return { status: 200, body: { unreadCount: 0 } };
    }
    if (url === '/api/notes/65') {
      return { status: 200, body: { note: currentNoteState } };
    }
    if (url.startsWith('/api/notes/65/comments')) {
      return { status: 200, body: { comments: [], total: 0 } };
    }
    if (url === '/api/notes/65/revisions') {
      return { status: 200, body: { ...revisionsPayload, canRollback: canRollbackFlag } };
    }
    if (url.startsWith('/api/notes/65/revisions/201/diff')) {
      const compareCurrent = url.includes('compare=current');
      return {
        status: 200,
        body: {
          ok: true,
          noteId: 65,
          compareTarget: compareCurrent ? 'current' : 'prev',
          revision: {
            id: 201,
            noteId: 65,
            revisionNumber: 1,
            title: 'Old Title <script>old()</script>',
            tags: ['LLM'],
            editorUsername: '<b>tensor_wu</b>',
            createdAt: '2026-12-30T09:00:00.000Z',
          },
          baseRevision: null,
          titleDiff: {
            changed: true,
            before: 'Old Title <script>old()</script>',
            after: 'Current Note <img src=x onerror=alert(1)>',
          },
          tagsDiff: {
            changed: true,
            before: ['LLM'],
            after: ['LLM', '<script>tag</script>'],
            added: ['<script>tag</script>'],
            removed: [],
          },
          diff: {
            lines: [
              { type: 'remove', text: 'old <img src=x onerror=alert(2)>', oldLine: 1, newLine: null },
              { type: 'add', text: 'new <script>alert("xss")</script>', oldLine: null, newLine: 1 },
              { type: 'equal', text: 'stable line', oldLine: 2, newLine: 2 },
            ],
            hunks: [
              {
                oldStart: 1,
                oldLines: 2,
                newStart: 1,
                newLines: 2,
                lines: [
                  { type: 'remove', text: 'old <img src=x onerror=alert(2)>', oldLine: 1, newLine: null },
                  { type: 'add', text: 'new <script>alert("xss")</script>', oldLine: null, newLine: 1 },
                  { type: 'equal', text: 'stable line', oldLine: 2, newLine: 2 },
                ],
              },
            ],
            added_lines: 1,
            removed_lines: 1,
            unchanged_lines: 1,
            changed: true,
          },
          added_lines: 1,
          removed_lines: 1,
        },
      };
    }
    if (url.startsWith('/api/notes/65/revisions/202/diff') || url.startsWith('/api/notes/65/revisions/203/diff')) {
      const revNum = url.includes('/203/') ? 3 : 2;
      return {
        status: 200,
        body: {
          ok: true,
          noteId: 65,
          compareTarget: 'prev',
          revision: {
            id: revNum === 3 ? 203 : 202,
            noteId: 65,
            revisionNumber: revNum,
            title: currentNoteState.title,
            tags: currentNoteState.tags,
            editorUsername: 'tensor_wu',
            createdAt: '2026-12-31T10:00:00.000Z',
          },
          baseRevision: { id: 201, revisionNumber: 1 },
          titleDiff: { changed: false, before: currentNoteState.title, after: currentNoteState.title },
          tagsDiff: { changed: false, before: currentNoteState.tags, after: currentNoteState.tags, added: [], removed: [] },
          diff: {
            lines: [{ type: 'add', text: 'updated line', oldLine: null, newLine: 1 }],
            hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: [{ type: 'add', text: 'updated line', oldLine: null, newLine: 1 }] }],
            added_lines: 1,
            removed_lines: 0,
            unchanged_lines: 0,
            changed: true,
          },
          added_lines: 1,
          removed_lines: 0,
        },
      };
    }
    if (url === '/api/notes/65/revisions/201/rollback' && init.method === 'POST') {
      rollbackCalled += 1;
      currentNoteState = {
        ...currentNoteState,
        title: 'Restored V1 Title',
        content: '# Restored V1 Body',
        tags: ['LLM'],
        revisionCount: 3,
      };
      revisionsPayload = {
        ...revisionsPayload,
        currentRevisionNumber: 3,
        totalRevisions: 3,
        revisions: [
          {
            id: 203,
            noteId: 65,
            revisionNumber: 3,
            title: 'Restored V1 Title',
            tags: ['LLM'],
            editorUsername: 'tensor_wu',
            createdAt: '2026-12-31T11:00:00.000Z',
            isCurrent: true,
            added_lines: 1,
            removed_lines: 1,
            vsCurrent: { added_lines: 0, removed_lines: 0, changed: false },
          },
          ...revisionsPayload.revisions.map((r) => ({ ...r, isCurrent: false })),
        ],
      };
      return {
        status: 200,
        body: {
          note: currentNoteState,
          revision: { id: 203, revisionNumber: 3 },
          rolledBackFromRevisionNumber: 1,
          totalRevisions: 3,
        },
      };
    }
    return { status: 200, body: { notes: [], total: 0, pagination: { hasMore: false, nextOffset: null } } };
  });

  await vmEnv.tick();

  // Open detail modal for note 65
  vmEnv.run('openDetail(65, { immediate: true });');
  await vmEnv.tick();

  const toggleBtn = vmEnv.getEl('toggle-revisions-btn');
  const badgeEl = vmEnv.getEl('detail-revision-count-badge');
  const panelEl = vmEnv.getEl('detail-revisions-panel');
  const diffViewEl = vmEnv.getEl('revisions-diff-view');
  const timelineEl = vmEnv.getEl('revisions-timeline');

  assert.equal(toggleBtn.hidden, false, 'toggle button should be visible once detail note loads');
  assert.equal(badgeEl.textContent, '2', 'badge should show revisionCount');
  assert.equal(panelEl.hidden, true, 'panel should be hidden by default');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

  // Open revisions panel
  toggleBtn.click();
  await vmEnv.tick();

  assert.equal(panelEl.hidden, false, 'panel should expand on click');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(timelineEl.innerHTML.includes('v2') && timelineEl.innerHTML.includes('v1'));
  // Current revision v2 selected by default -> rollback button should NOT appear on current revision
  assert.ok(!diffViewEl.innerHTML.includes('revision-rollback-btn'), 'rollback button must not appear on current revision');

  // Select older revision v1 (id 201) and verify XSS escaping + rollback button visible for author
  vmEnv.run('state.revisionsSelectedId = "201"; renderRevisionsTimeline(); loadRevisionDiff(65, 201, "prev");');
  await vmEnv.tick();

  assert.ok(diffViewEl.innerHTML.includes('diff-line is-remove'));
  assert.ok(diffViewEl.innerHTML.includes('diff-line is-add'));
  assert.ok(diffViewEl.innerHTML.includes('diff-line is-equal'));
  assert.ok(diffViewEl.innerHTML.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'), 'script tag must be escaped');
  assert.ok(diffViewEl.innerHTML.includes('&lt;img src=x onerror=alert(2)&gt;'), 'img onerror must be escaped');
  assert.ok(!diffViewEl.innerHTML.includes('<script>'), 'raw <script> must never appear in diff HTML');
  assert.ok(!diffViewEl.innerHTML.includes('<img src=x'), 'raw <img must never appear in diff HTML');
  assert.ok(diffViewEl.innerHTML.includes('id="revision-rollback-btn"'), 'author should see rollback button on non-current revision');

  // Compare-mode switch to "current"
  vmEnv.getEl('revisions-compare-current-btn').click();
  await vmEnv.tick();
  assert.ok(fetched.some((u) => u.includes('/api/notes/65/revisions/201/diff?compare=current')));

  // Non-author hides rollback button
  canRollbackFlag = false;
  vmEnv.run('loadNoteRevisions(65, { selectRevisionId: 201 });');
  await vmEnv.tick();
  assert.ok(!diffViewEl.innerHTML.includes('id="revision-rollback-btn"'), 'non-author must not see rollback button');

  // Restore author permission & trigger rollback -> updates detail article, badge, timeline, and toast
  canRollbackFlag = true;
  vmEnv.run('loadNoteRevisions(65, { selectRevisionId: 201 });');
  await vmEnv.tick();
  vmEnv.run('handleRollbackRevision(201);');
  await vmEnv.tick();

  assert.equal(rollbackCalled, 1);
  assert.equal(vmEnv.getEl('detail-title').textContent, 'Restored V1 Title');
  assert.equal(badgeEl.textContent, '3', 'badge should refresh to v3 after rollback');
  assert.equal(vmEnv.getEl('bookmark-toast').hidden, false);
  assert.equal(vmEnv.getEl('bookmark-toast-text').textContent, '已回滚至 v1 并生成 v3');

  // Layered Escape: 1st Escape closes revisions panel ONLY; 2nd Escape closes detail-modal & resets button
  const detailModal = vmEnv.getEl('detail-modal');
  assert.equal(detailModal.hidden, false);
  assert.equal(panelEl.hidden, false);

  vmEnv.document.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isComposing: false,
    keyCode: 27,
    preventDefault() {},
    stopPropagation() {},
  });
  await vmEnv.tick();
  assert.equal(panelEl.hidden, true, '1st Escape should close revisions panel');
  assert.equal(detailModal.hidden, false, '1st Escape must NOT close detail-modal');

  vmEnv.document.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isComposing: false,
    keyCode: 27,
    preventDefault() {},
    stopPropagation() {},
  });
  await vmEnv.tick();
  assert.equal(detailModal.hidden, true, '2nd Escape should close detail-modal');
  assert.equal(toggleBtn.hidden, true, 'closing detail-modal should hide toggle-revisions-btn');
});

/* =========================================================================
 * 5. Brand / CSS / HTML / Responsive Discipline Audit
 * ========================================================================= */

test('F14 Visual & Structural Audit: strict grayscale hex (bad_hex === []), reduced-motion, mobile overflow rules, HTML anchors', () => {
  const hexMatches = cssSource.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g) || [];
  const badHex = [];
  for (const hex of hexMatches) {
    const raw = hex.slice(1).toLowerCase();
    if (raw.length === 3) {
      if (!(raw[0] === raw[1] && raw[1] === raw[2])) badHex.push(hex);
    } else {
      const r = raw.slice(0, 2);
      const g = raw.slice(2, 4);
      const b = raw.slice(4, 6);
      if (!(r === g && g === b)) badHex.push(hex);
    }
  }
  assert.deepEqual(badHex, [], `public/styles.css must be strictly monochrome grayscale; found: ${badHex.join(', ')}`);

  // HTML anchors
  assert.ok(htmlSource.includes('id="toggle-revisions-btn"'));
  assert.ok(htmlSource.includes('data-testid="toggle-revisions-btn"'));
  assert.ok(htmlSource.includes('id="detail-revision-count-badge"'));
  assert.ok(htmlSource.includes('id="detail-revisions-panel"'));
  assert.ok(htmlSource.includes('data-testid="detail-revisions-panel"'));
  assert.ok(htmlSource.includes('id="close-revisions-panel-btn"'));
  assert.ok(htmlSource.includes('id="revisions-timeline"'));
  assert.ok(htmlSource.includes('id="revisions-diff-view"'));

  // Responsive & reduced-motion CSS anchors
  assert.ok(cssSource.includes('.detail-revisions-panel'));
  assert.ok(cssSource.includes('.revisions-diff-scroll'));
  assert.ok(cssSource.includes('overflow-x: auto'));
  assert.ok(cssSource.includes('@media (max-width: 699px)'));
  assert.ok(cssSource.includes('.detail-revisions-btn') && cssSource.includes('@media (prefers-reduced-motion: reduce)'));
});
