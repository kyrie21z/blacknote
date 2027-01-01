import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const APP_JS_PATH = path.join(ROOT, 'public', 'app.js');
const INDEX_HTML_PATH = path.join(ROOT, 'public', 'index.html');
const STYLES_CSS_PATH = path.join(ROOT, 'public', 'styles.css');
const AGENTS_MD_PATH = path.join(ROOT, 'AGENTS.md');

const appSource = fs.readFileSync(APP_JS_PATH, 'utf8');
const indexHtml = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
const stylesCss = fs.readFileSync(STYLES_CSS_PATH, 'utf8');

function makeNote(overrides = {}) {
  return {
    id: 65,
    title: 'RoPE 与长上下文外推笔记',
    content: '# RoPE\n\nRotary position embedding notes for **BlackNote**.',
    authorId: 2,
    authorUsername: 'alice',
    tags: ['LLM', 'Systems'],
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    likeCount: 12,
    liked: false,
    bookmarkCount: 4,
    bookmarked: false,
    bookmarkedFolderIds: [],
    commentCount: 1,
    quoteCount: 0,
    images: [],
    canEdit: false,
    canDelete: false,
    ...overrides,
  };
}

function createFakeElement(id, opts = {}) {
  const attrs = new Map();
  const classes = new Set(opts.classes || []);
  const listeners = new Map();
  const childrenMap = new Map();
  const rect = opts.rect || { left: 0, top: 0, width: 120, height: 32 };
  const styleObj = {
    props: new Map(),
    setProperty(k, v) { this.props.set(k, String(v)); this[k] = String(v); },
    removeProperty(k) { this.props.delete(k); delete this[k]; },
    getPropertyValue(k) { return this.props.get(k) || this[k] || ''; },
  };
  let focused = 0;

  const el = {
    id: id || '',
    tagName: (opts.tagName || 'DIV').toUpperCase(),
    hidden: Boolean(opts.hidden),
    disabled: false,
    readOnly: false,
    value: opts.value || '',
    textContent: opts.textContent || '',
    innerHTML: '',
    scrollTop: 0,
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    clientWidth: rect.width,
    clientHeight: rect.height,
    dataset: { ...(opts.dataset || {}) },
    style: styleObj,
    parentNode: null,
    children: [],
    _selected: false,
    _selectedWhileAttached: false,
    _removed: false,
    classList: {
      add(...names) { names.forEach((n) => { if (n) classes.add(n); }); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(n, force) {
        if (force === undefined) {
          if (classes.has(n)) { classes.delete(n); return false; }
          classes.add(n); return true;
        }
        if (force) classes.add(n);
        else classes.delete(n);
        return Boolean(force);
      },
      contains(n) { return classes.has(n); },
      toArray() { return Array.from(classes); },
    },
    get className() { return Array.from(classes).join(' '); },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    getBoundingClientRect() {
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
      };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(event) {
      const ev = {
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
    },
    click() {
      el.dispatchEvent({ type: 'click' });
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
      if (k === 'readonly') el.readOnly = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'readonly') el.readOnly = false;
    },
    focus() { focused += 1; },
    blur() {},
    select() {
      el._selected = true;
      el._selectedWhileAttached = Boolean(el.parentNode);
    },
    getFocusCount() { return focused; },
    closest(selector) {
      if (el._closest && selector in el._closest) return el._closest[selector];
      if (selector === '[data-testid="note-card"]' && el.getAttribute('data-testid') === 'note-card') return el;
      if (selector === '[data-note-id]' && el.dataset.noteId != null) return el;
      return null;
    },
    registerChild(selector, child) {
      childrenMap.set(selector, child);
    },
    querySelector(selector) {
      if (childrenMap.has(selector)) return childrenMap.get(selector);
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        for (const child of childrenMap.values()) {
          if (child && !Array.isArray(child) && child.classList && child.classList.contains(cls)) return child;
        }
      }
      return null;
    },
    querySelectorAll(selector) {
      if (childrenMap.has(selector)) {
        const val = childrenMap.get(selector);
        return Array.isArray(val) ? val : [val];
      }
      if (selector === '.note-card' || selector === '[data-note-id]') {
        return el._cards || [];
      }
      return [];
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      child._removed = false;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx !== -1) el.children.splice(idx, 1);
      if (child) {
        child.parentNode = null;
        child._removed = true;
      }
      return child;
    },
    remove() {
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      } else {
        el._removed = true;
      }
    },
    _listeners: listeners,
    _cards: [],
    _closest: null,
  };
  if (opts.testid) el.setAttribute('data-testid', opts.testid);
  return el;
}

function createDeepLinkHarness({
  origin = 'https://blacknote.example',
  pathname = '/',
  search = '',
  hash = '',
  notes = [makeNote({ id: 65 }), makeNote({ id: 88, title: 'KV Cache 压缩实战' })],
  detailById = null,
  clipboard = undefined,
  hasClipboard = true,
  execCommandImpl = null,
  replaceStateImpl = null,
  hasReplaceState = true,
  reducedMotion = true,
} = {}) {
  const elements = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const timers = [];
  let nextTimerId = 1;
  const unhandledErrors = [];
  const fetchedUrls = [];
  const replaceStateCalls = [];
  const createdElements = [];
  const execCommandCalls = [];
  const clipboardWrites = [];

  const getOrCreate = (id, opts = {}) => {
    if (!elements.has(id)) elements.set(id, createFakeElement(id, opts));
    return elements.get(id);
  };

  // Pre-build key DOM elements mirroring public/index.html
  const detailModal = getOrCreate('detail-modal', { hidden: true });
  const detailPanel = createFakeElement('detail-panel', { classes: ['modal-panel', 'detail-panel'] });
  detailModal.registerChild('.detail-panel', detailPanel);

  getOrCreate('auth-modal', { hidden: true });
  getOrCreate('compose-modal', { hidden: true });
  getOrCreate('notifications-modal', { hidden: true });
  getOrCreate('profile-modal', { hidden: true });
  getOrCreate('lightbox-modal', { hidden: true });
  getOrCreate('bookmark-modal', { hidden: true });
  getOrCreate('export-card-modal', { hidden: true });
  getOrCreate('command-palette-modal', { hidden: true });
  getOrCreate('detail-carousel', { hidden: true });
  getOrCreate('detail-carousel-img');
  getOrCreate('detail-carousel-prev', { hidden: true });
  getOrCreate('detail-carousel-next', { hidden: true });
  getOrCreate('detail-carousel-counter', { hidden: true });
  getOrCreate('detail-carousel-dots', { hidden: true });
  getOrCreate('copy-note-link-btn', {
    tagName: 'BUTTON',
    classes: ['btn', 'btn-ghost', 'detail-copy-link-btn'],
    hidden: true,
    textContent: '复制链接',
    testid: 'copy-note-link-btn',
  });
  getOrCreate('open-export-card-btn', { tagName: 'BUTTON', hidden: true, textContent: '导出卡片' });
  getOrCreate('detail-close-btn', { tagName: 'BUTTON' });
  getOrCreate('detail-like-btn', { tagName: 'BUTTON' });
  getOrCreate('detail-bookmark-btn', { tagName: 'BUTTON' });
  getOrCreate('detail-quote-btn', { tagName: 'BUTTON' });
  getOrCreate('detail-quote-count', { hidden: true });
  getOrCreate('detail-title');
  getOrCreate('detail-author');
  getOrCreate('detail-body');
  getOrCreate('detail-tags');
  getOrCreate('detail-time');
  getOrCreate('detail-reading-time');
  getOrCreate('detail-scroll');
  getOrCreate('detail-comment-count');
  getOrCreate('comments-list');
  getOrCreate('comment-input');
  getOrCreate('comment-submit');
  getOrCreate('comment-error', { hidden: true });
  getOrCreate('comment-reply-bar', { hidden: true });
  getOrCreate('comment-reply-target');
  getOrCreate('bookmark-toast', { hidden: true });
  getOrCreate('bookmark-toast-text');
  getOrCreate('bookmark-toast-action', { hidden: true });
  getOrCreate('search-input');
  getOrCreate('search-clear', { hidden: true });
  getOrCreate('tag-bar');
  getOrCreate('notes-grid');
  getOrCreate('feed-meta');
  getOrCreate('sort-tabs');
  getOrCreate('sort-latest', { classes: ['sort-tab', 'is-active'] });
  getOrCreate('sort-popular', { classes: ['sort-tab'] });
  getOrCreate('bookmark-folder-bar', { hidden: true });

  const body = createFakeElement('body', { tagName: 'BODY' });
  const docEl = createFakeElement('html', { tagName: 'HTML' });

  const document = {
    body,
    documentElement: docEl,
    activeElement: null,
    hidden: false,
    getElementById(id) {
      return getOrCreate(id);
    },
    createElement(tag) {
      const el = createFakeElement(`dyn-${tag}-${createdElements.length + 1}`, { tagName: tag });
      createdElements.push(el);
      return el;
    },
    querySelector(selector) {
      if (selector === '.detail-panel') return detailPanel;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
    dispatchEvent(event) {
      const ev = { target: body, preventDefault() {}, stopPropagation() {}, ...event };
      const set = docListeners.get(ev.type);
      if (set) for (const fn of Array.from(set)) fn(ev);
    },
    execCommand(cmd) {
      const attachedTextareas = body.children.filter((c) => c.tagName === 'TEXTAREA');
      execCommandCalls.push({
        cmd,
        attachedCount: attachedTextareas.length,
        attachedValues: attachedTextareas.map((t) => t.value),
        selectedStates: attachedTextareas.map((t) => t._selected),
      });
      if (typeof execCommandImpl === 'function') {
        return execCommandImpl(cmd, attachedTextareas);
      }
      return true;
    },
  };

  const locationObj = {
    origin,
    pathname,
    search,
    hash,
    get href() {
      return `${this.origin}${this.pathname}${this.search}${this.hash}`;
    },
  };

  const historyObj = {
    state: null,
  };
  if (hasReplaceState) {
    historyObj.replaceState = (nextState, title, url) => {
      replaceStateCalls.push({ state: nextState, title, url });
      if (typeof replaceStateImpl === 'function') {
        return replaceStateImpl(nextState, title, url);
      }
      historyObj.state = nextState;
      const base = origin && origin !== 'null' ? origin : 'http://localhost';
      const parsed = new URL(String(url), `${base}${locationObj.pathname}`);
      locationObj.pathname = parsed.pathname;
      locationObj.search = parsed.search;
      locationObj.hash = parsed.hash;
    };
  }

  const navigatorObj = {
    platform: 'Linux',
    userAgent: 'node-test',
  };
  if (hasClipboard) {
    navigatorObj.clipboard = clipboard || {
      async writeText(text) {
        clipboardWrites.push(String(text));
      },
    };
  }

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia(query) {
      if (query === '(prefers-reduced-motion: reduce)') {
        return { matches: reducedMotion, addEventListener() {}, removeEventListener() {} };
      }
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    location: locationObj,
    history: historyObj,
    navigator: navigatorObj,
  };

  const fakeSetTimeout = (fn, delay) => {
    const id = nextTimerId++;
    timers.push({ id, fn, delay: Number(delay) || 0, cleared: false, fired: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const entry = timers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };

  const detailMap = new Map();
  for (const n of notes) detailMap.set(String(n.id), n);
  if (detailById && typeof detailById === 'object') {
    for (const [k, v] of Object.entries(detailById)) {
      detailMap.set(String(k), v);
    }
  }

  const fetchMock = async (url) => {
    const urlStr = String(url);
    fetchedUrls.push(urlStr);
    const jsonResp = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => data,
    });
    if (urlStr.startsWith('/api/auth/me')) {
      return jsonResp({ authenticated: false, user: null });
    }
    if (urlStr.startsWith('/api/tags')) {
      return jsonResp({ tags: [], hotTags: [], presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM'] });
    }
    if (urlStr === '/api/notes' || urlStr.startsWith('/api/notes?')) {
      return jsonResp({ notes, total: notes.length, hasMore: false, nextOffset: null });
    }
    if (urlStr.match(/^\/api\/notes\/[^/]+\/comments$/)) {
      return jsonResp({ comments: [], total: 0 });
    }
    if (urlStr.match(/^\/api\/notes\/[^/]+$/)) {
      const id = decodeURIComponent(urlStr.split('/').pop());
      const found = detailMap.get(id);
      if (found instanceof Error) {
        throw found;
      }
      return found ? jsonResp({ note: found }, 200) : jsonResp({ error: 'Not found' }, 404);
    }
    return jsonResp({ ok: true }, 200);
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
    navigator: navigatorObj,
    location: locationObj,
    history: historyObj,
    fetch: fetchMock,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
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
    for (let i = 0; i < 20; i += 1) {
      await Promise.resolve();
    }
    await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };

  const flushTimers = (predicate = null) => {
    const pending = timers.filter((t) => !t.cleared && !t.fired && (!predicate || predicate(t)));
    for (const item of pending) {
      item.fired = true;
      item.fn();
    }
  };

  return {
    document,
    window: windowObj,
    elements,
    getEl: (id) => getOrCreate(id),
    timers,
    unhandledErrors,
    fetchedUrls,
    replaceStateCalls,
    createdElements,
    execCommandCalls,
    clipboardWrites,
    tick,
    flushTimers,
    run(code) {
      return vm.runInNewContext(code, sandbox);
    },
  };
}

/* =========================================================================
 * 1. /?note=<id> parsing & URL sync helpers (Node VM against public/app.js)
 * ========================================================================= */

test('parseNoteIdFromSearch handles valid positive integers, absent param, and invalid values', async () => {
  const h = createDeepLinkHarness();
  await h.tick();

  // Valid positive integers
  assert.deepEqual(
    { ...h.run(`parseNoteIdFromSearch('?note=65')`) },
    { hasParam: true, valid: true, noteId: 65, raw: '65' }
  );
  assert.deepEqual(
    { ...h.run(`parseNoteIdFromSearch('?tag=LLM&note=1')`) },
    { hasParam: true, valid: true, noteId: 1, raw: '1' }
  );
  assert.deepEqual(
    { ...h.run(`parseNoteIdFromSearch('?q=RoPE&note=4096&sort=popular')`) },
    { hasParam: true, valid: true, noteId: 4096, raw: '4096' }
  );

  // Absent param
  assert.deepEqual(
    { ...h.run(`parseNoteIdFromSearch('')`) },
    { hasParam: false, valid: false, noteId: null, raw: null }
  );
  assert.deepEqual(
    { ...h.run(`parseNoteIdFromSearch('?tag=LLM&q=RoPE')`) },
    { hasParam: false, valid: false, noteId: null, raw: null }
  );

  // Invalid values
  for (const [search, expectedRaw] of [
    ['?note=abc', 'abc'],
    ['?note=0', '0'],
    ['?note=-5', '-5'],
    ['?note=1.5', '1.5'],
    ['?note=', ''],
    ['?note=007', '007'],
    ['?note=65px', '65px'],
  ]) {
    const parsed = { ...h.run(`parseNoteIdFromSearch(${JSON.stringify(search)})`) };
    assert.deepEqual(
      parsed,
      { hasParam: true, valid: false, noteId: null, raw: expectedRaw },
      `expected invalid parse result for ${search}`
    );
  }
  assert.equal(h.unhandledErrors.length, 0);
});

test('syncUrlNoteParam preserves other query params & hash, removes only note, and handles A->B switches', async () => {
  const h = createDeepLinkHarness({
    pathname: '/',
    search: '?tag=LLM&q=RoPE',
    hash: '#top',
  });
  await h.tick();

  // Opening note 65 adds note=65 while preserving existing query params & hash
  h.run('syncUrlNoteParam(65)');
  assert.equal(h.window.location.search, '?tag=LLM&q=RoPE&note=65');
  assert.equal(h.window.location.hash, '#top');
  assert.equal(h.replaceStateCalls.at(-1).url, '/?tag=LLM&q=RoPE&note=65#top');

  // Switching directly from note 65 to note 88 updates URL cleanly to note=88
  h.run('syncUrlNoteParam(88)');
  assert.equal(h.window.location.search, '?tag=LLM&q=RoPE&note=88');
  assert.equal(h.window.location.hash, '#top');
  assert.equal(h.replaceStateCalls.at(-1).url, '/?tag=LLM&q=RoPE&note=88#top');

  // Closing removes ONLY note, preserving ?tag=LLM&q=RoPE and #top
  h.run('syncUrlNoteParam(null)');
  assert.equal(h.window.location.search, '?tag=LLM&q=RoPE');
  assert.equal(h.window.location.hash, '#top');
  assert.equal(h.replaceStateCalls.at(-1).url, '/?tag=LLM&q=RoPE#top');

  // When note is the ONLY query param, removing restores clean '/' without trailing '?'
  const hClean = createDeepLinkHarness({
    pathname: '/',
    search: '?note=65',
    hash: '',
  });
  await hClean.tick();
  hClean.run('syncUrlNoteParam(null)');
  assert.equal(hClean.window.location.pathname, '/');
  assert.equal(hClean.window.location.search, '');
  assert.equal(hClean.replaceStateCalls.at(-1).url, '/');
  assert.equal(hClean.window.location.href, 'https://blacknote.example/');
  assert.equal(h.unhandledErrors.length, 0);
  assert.equal(hClean.unhandledErrors.length, 0);
});

test('syncUrlNoteParam degrades safely when history.replaceState is missing or throws', async () => {
  // Missing replaceState
  const hMissing = createDeepLinkHarness({
    search: '?tag=LLM',
    hasReplaceState: false,
  });
  await hMissing.tick();
  assert.doesNotThrow(() => {
    hMissing.run('syncUrlNoteParam(65)');
    hMissing.run('syncUrlNoteParam(null)');
  });
  assert.equal(hMissing.unhandledErrors.length, 0);

  // Throwing replaceState (e.g. SecurityError in sandboxed iframe)
  const hThrows = createDeepLinkHarness({
    search: '?tag=LLM',
    replaceStateImpl: () => {
      throw new Error('SecurityError: replaceState blocked');
    },
  });
  await hThrows.tick();
  assert.doesNotThrow(() => {
    hThrows.run('syncUrlNoteParam(65)');
    hThrows.run('syncUrlNoteParam(88)');
    hThrows.run('syncUrlNoteParam(null)');
  });
  assert.ok(hThrows.replaceStateCalls.length >= 1);
  assert.equal(hThrows.unhandledErrors.length, 0);
});

/* =========================================================================
 * 2. Boot-time deep-link auto-open & graceful error degradation
 * ========================================================================= */

test('Booting with /?note=65 fetches note, opens detail modal, reveals copy button, and cleans URL on close', async () => {
  const note65 = makeNote({ id: 65, title: 'FlashAttention-3 内核剖析' });
  const note88 = makeNote({ id: 88, title: 'Speculative Decoding 笔记' });
  const h = createDeepLinkHarness({
    search: '?note=65',
    notes: [note65, note88],
  });
  await h.tick();

  assert.ok(h.fetchedUrls.includes('/api/notes/65'), 'should fetch /api/notes/65 on boot');
  assert.equal(h.getEl('detail-modal').hidden, false, 'detail modal should be visible');
  assert.equal(h.run('state.activeModal'), 'detail');
  assert.equal(h.getEl('detail-title').textContent, 'FlashAttention-3 内核剖析');
  assert.equal(h.getEl('copy-note-link-btn').hidden, false, 'copy link button should be revealed');
  assert.equal(h.getEl('copy-note-link-btn').textContent, '复制链接');
  assert.equal(h.window.location.search, '?note=65');

  // Direct switch from note 65 to note 88 updates URL cleanly to ?note=88
  await h.run('openDetail(88, { immediate: true })');
  await h.tick();
  assert.equal(h.window.location.search, '?note=88');
  assert.equal(h.getEl('detail-title').textContent, 'Speculative Decoding 笔记');
  assert.equal(h.getEl('copy-note-link-btn').hidden, false);

  // Closing detail modal clears ?note=88 and hides #copy-note-link-btn
  h.getEl('detail-close-btn').click();
  await h.tick();
  assert.equal(h.getEl('detail-modal').hidden, true);
  assert.equal(h.run('state.activeModal'), null);
  assert.equal(h.getEl('copy-note-link-btn').hidden, true);
  assert.equal(h.window.location.search, '');
  assert.equal(h.replaceStateCalls.at(-1).url, '/');
  assert.equal(h.unhandledErrors.length, 0);
});

test('Booting with /?note=999999 (404 nonexistent) closes modal, clears URL note param, and shows notice toast', async () => {
  const h = createDeepLinkHarness({
    search: '?note=999999',
    notes: [makeNote({ id: 65 })],
  });
  await h.tick();

  assert.ok(h.fetchedUrls.includes('/api/notes/999999'), 'should attempt GET /api/notes/999999');
  assert.equal(h.getEl('detail-modal').hidden, true, 'must not leave blank/stuck detail modal open');
  assert.equal(h.run('state.activeModal'), null);
  assert.equal(h.getEl('copy-note-link-btn').hidden, true);
  assert.equal(h.window.location.search, '', 'note=999999 should be removed from URL');
  assert.equal(h.replaceStateCalls.at(-1).url, '/');
  assert.equal(h.getEl('bookmark-toast').hidden, false);
  assert.equal(h.getEl('bookmark-toast-text').textContent, '未找到该笔记或已被作者删除');
  assert.equal(h.unhandledErrors.length, 0);
});

test('Booting with /?note=abc (invalid) removes note param, shows notice toast, and leaves feed intact', async () => {
  const h = createDeepLinkHarness({
    search: '?tag=LLM&note=abc',
    notes: [makeNote({ id: 65 }), makeNote({ id: 88 })],
  });
  await h.tick();

  assert.equal(
    h.fetchedUrls.some((u) => u.startsWith('/api/notes/abc')),
    false,
    'must not fetch invalid note id'
  );
  assert.equal(h.getEl('detail-modal').hidden, true, 'detail modal must stay closed');
  assert.equal(h.run('state.activeModal'), null);
  assert.equal(h.window.location.search, '?tag=LLM', 'invalid note param removed while preserving other params');
  assert.equal(h.getEl('bookmark-toast').hidden, false);
  assert.equal(h.getEl('bookmark-toast-text').textContent, '无效的笔记链接参数');
  assert.equal(h.run('state.notes.length'), 2, 'feed notes remain loaded and normal');
  assert.equal(h.unhandledErrors.length, 0);
});

/* =========================================================================
 * 3. One-Click 「复制链接」 micro-interaction, fallback paths & HTML/CSS contract
 * ========================================================================= */

test('Copy link primary navigator.clipboard.writeText path copies exact URL and auto-reverts button after timer', async () => {
  const h = createDeepLinkHarness({
    origin: 'https://blacknote.example',
    pathname: '/feed',
    search: '?note=65',
    notes: [makeNote({ id: 65 })],
  });
  await h.tick();

  const btn = h.getEl('copy-note-link-btn');
  assert.equal(btn.hidden, false);
  assert.equal(btn.textContent, '复制链接');
  assert.equal(btn.classList.contains('is-copied'), false);

  btn.click();
  await h.tick();

  assert.deepEqual(h.clipboardWrites, ['https://blacknote.example/feed?note=65']);
  assert.equal(btn.textContent, '已复制');
  assert.equal(btn.classList.contains('is-copied'), true);
  assert.equal(h.getEl('bookmark-toast').hidden, false);
  assert.equal(h.getEl('bookmark-toast-text').textContent, '已复制笔记链接');

  // Auto-reverts after the 1800ms timer fires
  const revertTimer = h.timers.find((t) => !t.cleared && !t.fired && t.delay === 1800);
  assert.ok(revertTimer, 'should schedule 1800ms auto-revert timer');
  h.flushTimers((t) => t.delay === 1800);
  assert.equal(btn.textContent, '复制链接');
  assert.equal(btn.classList.contains('is-copied'), false);
  assert.equal(h.unhandledErrors.length, 0);
});

test('Copy link falls back to off-screen readonly textarea + execCommand when navigator.clipboard is undefined or rejects', async () => {
  const expectedUrl = 'https://blacknote.example/?note=65';

  // Case A: navigator.clipboard is undefined
  const hNoClip = createDeepLinkHarness({
    search: '?note=65',
    hasClipboard: false,
    execCommandImpl: () => true,
  });
  await hNoClip.tick();
  const btnA = hNoClip.getEl('copy-note-link-btn');
  btnA.click();
  await hNoClip.tick();

  const textareasA = hNoClip.createdElements.filter((el) => el.tagName === 'TEXTAREA');
  assert.equal(textareasA.length, 1, 'should create one off-screen textarea');
  const taA = textareasA[0];
  assert.equal(taA.readOnly, true);
  assert.equal(taA.getAttribute('readonly'), '');
  assert.equal(taA.value, expectedUrl);
  assert.equal(taA.style.position, 'fixed');
  assert.equal(taA.style.top, '-9999px');
  assert.equal(taA.style.left, '-9999px');
  assert.equal(taA._selected, true);
  assert.equal(taA._selectedWhileAttached, true, 'textarea.select() must run while attached to document.body');
  assert.equal(hNoClip.execCommandCalls.length, 1);
  assert.equal(hNoClip.execCommandCalls[0].cmd, 'copy');
  assert.equal(hNoClip.execCommandCalls[0].attachedCount, 1);
  assert.deepEqual(hNoClip.execCommandCalls[0].attachedValues, [expectedUrl]);
  assert.equal(hNoClip.document.body.children.length, 0, 'textarea MUST be removed from document.body in finally');
  assert.equal(taA.parentNode, null);
  assert.equal(taA._removed, true);
  assert.equal(btnA.textContent, '已复制');
  assert.equal(btnA.classList.contains('is-copied'), true);

  // Case B: navigator.clipboard.writeText rejects
  const hReject = createDeepLinkHarness({
    search: '?note=65',
    clipboard: {
      async writeText() {
        throw new Error('NotAllowedError');
      },
    },
    execCommandImpl: () => true,
  });
  await hReject.tick();
  const btnB = hReject.getEl('copy-note-link-btn');
  btnB.click();
  await hReject.tick();

  const textareasB = hReject.createdElements.filter((el) => el.tagName === 'TEXTAREA');
  assert.equal(textareasB.length, 1);
  assert.equal(textareasB[0].value, expectedUrl);
  assert.equal(textareasB[0]._selectedWhileAttached, true);
  assert.equal(hReject.execCommandCalls.length, 1);
  assert.equal(hReject.execCommandCalls[0].cmd, 'copy');
  assert.equal(hReject.document.body.children.length, 0, 'textarea MUST be removed from document.body in finally');
  assert.equal(btnB.textContent, '已复制');
  assert.equal(btnB.classList.contains('is-copied'), true);
  assert.equal(hNoClip.unhandledErrors.length, 0);
  assert.equal(hReject.unhandledErrors.length, 0);
});

test('Copy link failure path (execCommand returns false or throws) cleans textarea, keeps button uncopied, and shows failure toast', async () => {
  // Case A: execCommand returns false
  const hFalse = createDeepLinkHarness({
    search: '?note=65',
    hasClipboard: false,
    execCommandImpl: () => false,
  });
  await hFalse.tick();
  const btnFalse = hFalse.getEl('copy-note-link-btn');
  btnFalse.click();
  await hFalse.tick();

  const textareasFalse = hFalse.createdElements.filter((el) => el.tagName === 'TEXTAREA');
  assert.equal(textareasFalse.length, 1);
  assert.equal(hFalse.document.body.children.length, 0, 'textarea removed cleanly when execCommand returns false');
  assert.equal(textareasFalse[0].parentNode, null);
  assert.equal(textareasFalse[0]._removed, true);
  assert.equal(btnFalse.textContent, '复制链接', 'must NOT set 已复制 when execCommand returns false');
  assert.equal(btnFalse.classList.contains('is-copied'), false);
  assert.equal(hFalse.getEl('bookmark-toast').hidden, false);
  assert.equal(hFalse.getEl('bookmark-toast-text').textContent, '复制失败，请手动复制地址栏链接');
  assert.equal(hFalse.unhandledErrors.length, 0);

  // Case B: clipboard rejects AND execCommand throws
  const hThrow = createDeepLinkHarness({
    search: '?note=65',
    clipboard: {
      async writeText() {
        throw new Error('ClipboardDenied');
      },
    },
    execCommandImpl: () => {
      throw new Error('ExecCommandDisabled');
    },
  });
  await hThrow.tick();
  const btnThrow = hThrow.getEl('copy-note-link-btn');
  assert.doesNotThrow(() => btnThrow.click());
  await hThrow.tick();

  const textareasThrow = hThrow.createdElements.filter((el) => el.tagName === 'TEXTAREA');
  assert.equal(textareasThrow.length, 1);
  assert.equal(hThrow.document.body.children.length, 0, 'textarea removed cleanly in finally even when execCommand throws');
  assert.equal(textareasThrow[0].parentNode, null);
  assert.equal(textareasThrow[0]._removed, true);
  assert.equal(btnThrow.textContent, '复制链接', 'must NOT set 已复制 when execCommand throws');
  assert.equal(btnThrow.classList.contains('is-copied'), false);
  assert.equal(hThrow.getEl('bookmark-toast').hidden, false);
  assert.equal(hThrow.getEl('bookmark-toast-text').textContent, '复制失败，请手动复制地址栏链接');
  assert.equal(hThrow.unhandledErrors.length, 0);
});

test('HTML/CSS contract: #copy-note-link-btn in detail modal header, .detail-copy-link-btn styles, and strict grayscale CSS audit', () => {
  // #copy-note-link-btn exists right inside #detail-modal .modal-header .modal-header-actions
  const detailModalMatch = indexHtml.match(/<div[^>]*id="detail-modal"[\s\S]*?<div class="modal-header">([\s\S]*?)<\/div>\s*<\/div>/);
  assert.ok(detailModalMatch, 'detail modal header block must exist in public/index.html');
  const headerHtml = detailModalMatch[1];
  assert.match(headerHtml, /class="modal-header-actions"/);
  assert.match(
    headerHtml,
    /<button[^>]*id="copy-note-link-btn"[^>]*>复制链接<\/button>/,
    '#copy-note-link-btn must reside inside #detail-modal .modal-header'
  );
  assert.match(headerHtml, /id="copy-note-link-btn"[^>]*class="[^"]*detail-copy-link-btn[^"]*"|class="[^"]*detail-copy-link-btn[^"]*"[^>]*id="copy-note-link-btn"/);
  assert.match(headerHtml, /id="copy-note-link-btn"[^>]*hidden/);

  // .detail-copy-link-btn and .is-copied styles exist in public/styles.css
  assert.match(stylesCss, /\.detail-copy-link-btn\s*\{/);
  assert.match(stylesCss, /\.detail-copy-link-btn\.is-copied/);

  // Strict grayscale hex audit across entire public/styles.css (bad_hex === [])
  const hexMatches = stylesCss.match(/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g) || [];
  assert.ok(hexMatches.length > 0, 'public/styles.css should contain grayscale hex tokens');
  const badHex = [];
  for (const hex of hexMatches) {
    const raw = hex.slice(1).toLowerCase();
    let r;
    let g;
    let b;
    if (raw.length === 3 || raw.length === 4) {
      r = raw[0] + raw[0];
      g = raw[1] + raw[1];
      b = raw[2] + raw[2];
    } else if (raw.length === 6 || raw.length === 8) {
      r = raw.slice(0, 2);
      g = raw.slice(2, 4);
      b = raw.slice(4, 6);
    } else {
      badHex.push(hex);
      continue;
    }
    if (!(r === g && g === b)) {
      badHex.push(hex);
    }
  }
  assert.deepEqual(badHex, [], `non-grayscale hex literals found in public/styles.css: ${badHex.join(', ')}`);
});

/* =========================================================================
 * 4. AGENTS.md existence & mandatory engineering red-line clauses
 * ========================================================================= */

test('AGENTS.md exists in repo root and documents all mandatory BlackNote engineering red-line clauses', () => {
  assert.equal(fs.existsSync(AGENTS_MD_PATH), true, 'AGENTS.md must exist in repository root');
  const agentsMd = fs.readFileSync(AGENTS_MD_PATH, 'utf8');
  assert.ok(agentsMd.trim().length > 200, 'AGENTS.md must be non-empty');

  // Zero third-party runtime dependencies
  assert.match(agentsMd, /zero third-party runtime dependencies/i);
  assert.match(agentsMd, /dependencies.*devDependencies.*optionalDependencies/i);
  assert.match(agentsMd, /npm install/i);
  assert.match(agentsMd, /node_modules\//);

  // Node 24 ESM + node:sqlite + native frontend
  assert.match(agentsMd, /Node\.js 24 ESM/);
  assert.match(agentsMd, /node:sqlite/);
  assert.match(agentsMd, /native HTML, CSS, and ES modules/i);
  assert.match(agentsMd, /\/shared\/\*\.js/);

  // Paper-White / Ink-Black grayscale dual-theme & 390×844 zero horizontal overflow
  assert.match(agentsMd, /Paper-White\s*\/\s*Ink-Black/i);
  assert.match(agentsMd, /\[data-theme="light"\]/);
  assert.match(agentsMd, /\[data-theme="dark"\]/);
  assert.match(agentsMd, /R === G === B/);
  assert.match(agentsMd, /390×844/);
  assert.match(agentsMd, /zero horizontal overflow/i);

  // npm run check & npm test + syncing package.json check script for new src/*.js
  assert.match(agentsMd, /npm run check/);
  assert.match(agentsMd, /npm test/);
  assert.match(agentsMd, /scripts\.check/);
  assert.match(agentsMd, /src\/(?:<file>|\*)\.js/);

  // GitHub Issue -> Feature Branch -> Pull Request (Closes #) -> GitHub Actions CI (Syntax Check & Test Suite) -> Squash Merge
  assert.match(agentsMd, /GitHub Issue/);
  assert.match(agentsMd, /Feature Branch/);
  assert.match(agentsMd, /Pull Request/);
  assert.match(agentsMd, /Closes #/);
  assert.match(agentsMd, /Syntax Check & Test Suite/);
  assert.match(agentsMd, /Squash Merge/);

  // No direct push to main & never committing data/
  assert.match(agentsMd, /Never commit or push directly to `main`/i);
  assert.match(agentsMd, /data\//);
  assert.match(agentsMd, /data\/blacknote\.db/);
});
