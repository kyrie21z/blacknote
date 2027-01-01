import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import {
  renderMarkdown,
  extractPlainSummary,
  escapeHtml as mdEscapeHtml,
  estimateReadingTime,
  formatReadingTime,
} from '../src/markdown.js';
import * as motion from '../src/motion.js';

const {
  FLIP_EASING,
  FLIP_OPEN_DURATION_MS,
  FLIP_CLOSE_DURATION_MS,
  FALLBACK_OPEN_DURATION_MS,
  FALLBACK_CLOSE_DURATION_MS,
  MICRO_PULSE_DURATION_MS,
  FLIP_MIN_SCALE,
  FLIP_MAX_SCALE,
  VIEWPORT_MARGIN_PX,
  isValidRect,
  isRectNearViewport,
  computeFlipTransform,
  computeTabIndicatorGeometry,
  resolveMotionPreference,
  createFlipTransitionController,
} = motion;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const readmeSource = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const serverSource = fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8');
const motionSource = fs.readFileSync(path.join(ROOT, 'src/motion.js'), 'utf8');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

function httpRequest(port, method, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function createFakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach((n) => { if (n) set.add(n); }); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    toArray() { return Array.from(set); },
  };
}

function createFakeStyle() {
  const props = new Map();
  const style = {
    setProperty(k, v) { props.set(k, String(v)); },
    getPropertyValue(k) { return props.get(k) || ''; },
    removeProperty(k) { props.delete(k); },
  };
  return new Proxy(style, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return props.get(prop) || '';
    },
    set(target, prop, value) {
      if (value === '' || value == null) props.delete(prop);
      else props.set(prop, String(value));
      return true;
    },
  });
}

function createFakeElement(id = '', opts = {}) {
  const listeners = new Map();
  const attrs = new Map();
  const childrenMap = new Map();
  const style = createFakeStyle();
  const classList = createFakeClassList(opts.classes || []);
  let rect = opts.rect || { left: 0, top: 0, width: 0, height: 0 };
  let hidden = Boolean(opts.hidden);
  let innerHTML = '';
  let textContent = '';
  let focused = 0;

  const el = {
    id,
    tagName: (opts.tagName || 'DIV').toUpperCase(),
    dataset: { ...(opts.dataset || {}) },
    classList,
    style,
    value: opts.value || '',
    disabled: Boolean(opts.disabled),
    isConnected: opts.isConnected !== undefined ? opts.isConnected : true,
    scrollTop: 0,
    offsetWidth: rect.width || 0,
    src: '',
    alt: '',
    get hidden() { return hidden; },
    set hidden(v) { hidden = Boolean(v); },
    get innerHTML() { return innerHTML; },
    set innerHTML(v) { innerHTML = String(v || ''); },
    get textContent() { return textContent; },
    set textContent(v) { textContent = String(v || ''); },
    get className() { return classList.toArray().join(' '); },
    set className(v) {
      classList.toArray().forEach((c) => classList.remove(c));
      String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classList.add(c));
    },
    setRect(nextRect) {
      rect = nextRect;
      el.offsetWidth = nextRect ? nextRect.width : 0;
    },
    getBoundingClientRect() {
      return { ...rect };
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
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) { attrs.delete(k); },
    focus() { focused += 1; },
    blur() {},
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
    appendChild() {},
    remove() {},
    _listeners: listeners,
    _cards: [],
    _closest: null,
  };
  if (opts.testid) el.setAttribute('data-testid', opts.testid);
  return el;
}

function createMotionHarness({
  reducedMotion = false,
  withRaf = true,
  notes = [],
  authenticated = true,
  user = { id: 1, username: 'alice' },
} = {}) {
  const elements = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const rafQueue = [];
  let nextRafId = 1;
  const timers = [];
  let nextTimerId = 1;
  const unhandledErrors = [];

  const getOrCreate = (id, opts = {}) => {
    if (!elements.has(id)) elements.set(id, createFakeElement(id, opts));
    return elements.get(id);
  };

  // Pre-build key modal and UI elements
  const detailModal = getOrCreate('detail-modal', { hidden: true, rect: { left: 0, top: 0, width: 1280, height: 800 } });
  const detailPanel = createFakeElement('detail-panel', {
    classes: ['modal-panel', 'detail-panel'],
    rect: { left: 80, top: 64, width: 1120, height: 672 },
  });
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
  getOrCreate('detail-like-btn');
  getOrCreate('detail-bookmark-btn');
  getOrCreate('detail-close-btn');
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
  getOrCreate('search-input');
  getOrCreate('search-clear', { hidden: true });
  getOrCreate('tag-bar');
  getOrCreate('notes-grid');
  getOrCreate('feed-meta');
  getOrCreate('sort-tabs');
  getOrCreate('sort-latest', { classes: ['sort-tab', 'is-active'] });
  getOrCreate('sort-popular', { classes: ['sort-tab'] });
  getOrCreate('bookmark-folder-bar', { hidden: true });
  getOrCreate('profile-follow-btn', { hidden: true });
  getOrCreate('profile-username');
  getOrCreate('profile-avatar');
  getOrCreate('profile-stat-notes');
  getOrCreate('profile-stat-followers');
  getOrCreate('profile-stat-likes');
  getOrCreate('profile-notes-list');
  getOrCreate('profile-pagination', { hidden: true });
  getOrCreate('profile-load-more-btn', { hidden: true });
  getOrCreate('profile-end-hint', { hidden: true });

  // Feed tabs with indicator
  const feedTabs = getOrCreate('feed-tabs', { rect: { left: 20, top: 60, width: 300, height: 40 } });
  const feedDiscover = getOrCreate('feed-discover-btn', { classes: ['feed-tab', 'is-active'], rect: { left: 24, top: 64, width: 80, height: 32 } });
  const feedFollowing = getOrCreate('feed-following-btn', { classes: ['feed-tab'], rect: { left: 104, top: 64, width: 80, height: 32 } });
  const feedBookmarks = getOrCreate('view-bookmarks-btn', { classes: ['feed-tab'], rect: { left: 184, top: 64, width: 100, height: 32 } });
  const feedIndicator = createFakeElement('feed-indicator', { classes: ['tab-slide-indicator'] });
  feedTabs.registerChild('.tab-slide-indicator', feedIndicator);
  feedTabs.registerChild('.feed-tab.is-active', feedDiscover);

  // Profile tabs with indicator
  const profileTabs = createFakeElement('profile-tabs', { classes: ['profile-tabs'], rect: { left: 100, top: 180, width: 360, height: 40 } });
  const profileTabPosts = getOrCreate('profile-tab-posts', { classes: ['profile-tab', 'is-active'], dataset: { tab: 'posts' }, rect: { left: 100, top: 180, width: 90, height: 40 } });
  const profileTabBookmarks = getOrCreate('profile-tab-bookmarks', { classes: ['profile-tab'], dataset: { tab: 'bookmarks' }, rect: { left: 194, top: 180, width: 90, height: 40 } });
  const profileTabLikes = getOrCreate('profile-tab-likes', { classes: ['profile-tab'], dataset: { tab: 'likes' }, rect: { left: 288, top: 180, width: 90, height: 40 } });
  const profileIndicator = createFakeElement('profile-indicator', { classes: ['tab-slide-indicator'] });
  profileTabs.registerChild('.tab-slide-indicator', profileIndicator);
  profileTabs.registerChild('.profile-tab.is-active', profileTabPosts);

  const notesGrid = getOrCreate('notes-grid');
  const cardEls = notes.map((note, idx) => {
    const card = createFakeElement(`card-${note.id}`, {
      tagName: 'ARTICLE',
      classes: ['note-card'],
      testid: 'note-card',
      dataset: { noteId: String(note.id) },
      rect: note._rect || { left: 40 + idx * 260, top: 160, width: 240, height: 300 },
    });
    const likeBtn = createFakeElement(`card-like-${note.id}`, { classes: ['like-btn'] });
    const bookmarkBtn = createFakeElement(`card-bookmark-${note.id}`, { classes: ['bookmark-btn'] });
    card.registerChild('.like-btn', likeBtn);
    card.registerChild('.bookmark-btn', bookmarkBtn);
    elements.set(card.id, card);
    return card;
  });
  notesGrid._cards = cardEls;

  // Dynamic comment item nodes for comment like pulse
  const commentNodes = new Map();

  const body = createFakeElement('body');
  const docEl = createFakeElement('html');
  const document = {
    body,
    documentElement: docEl,
    activeElement: null,
    getElementById(id) {
      return getOrCreate(id);
    },
    createElement(tag) {
      return createFakeElement(`dyn-${tag}`, { tagName: tag });
    },
    querySelector(selector) {
      if (selector === '.profile-tabs') return profileTabs;
      if (selector === '.detail-panel') return detailPanel;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-comment-id]') return Array.from(commentNodes.values());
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
      const ev = {
        target: body,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
    },
  };

  let reduced = reducedMotion;
  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia(query) {
      if (query === '(prefers-reduced-motion: reduce)') {
        return { matches: reduced, addEventListener() {}, removeEventListener() {} };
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
    dispatchResize(width, height) {
      windowObj.innerWidth = width;
      windowObj.innerHeight = height;
      const set = winListeners.get('resize');
      if (set) for (const fn of Array.from(set)) fn({ type: 'resize' });
    },
    location: { search: '', pathname: '/', hash: '' },
    history: { replaceState() {}, pushState() {} },
    navigator: { platform: 'Linux', userAgent: 'node-test' },
  };

  if (withRaf) {
    windowObj.requestAnimationFrame = (cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb, cancelled: false });
      return id;
    };
    windowObj.cancelAnimationFrame = (id) => {
      const entry = rafQueue.find((item) => item.id === id);
      if (entry) entry.cancelled = true;
    };
  }

  const fakeSetTimeout = (fn, delay) => {
    const id = nextTimerId++;
    timers.push({ id, fn, delay: Number(delay) || 0, cleared: false, fired: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const entry = timers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };

  const notesData = notes.map((n) => {
    const copy = { ...n };
    delete copy._rect;
    return copy;
  });

  const profileData = {
    user: { id: 2, username: 'bob' },
    isSelf: false,
    isFollowing: false,
    stats: { noteCount: 1, followerCount: 5, totalLikes: 10 },
  };

  const fetchMock = async (url, options = {}) => {
    const urlStr = String(url);
    const jsonResp = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => data,
    });
    if (urlStr.startsWith('/api/auth/me')) {
      return jsonResp({ authenticated, user: authenticated ? user : null });
    }
    if (urlStr.startsWith('/api/tags')) {
      return jsonResp({ tags: [], hotTags: [], presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM'] });
    }
    if (urlStr === '/api/notes' || urlStr.startsWith('/api/notes?')) {
      return jsonResp({ notes: notesData, total: notesData.length, hasMore: false, nextOffset: null });
    }
    if (urlStr.match(/^\/api\/notes\/\d+\/like$/)) {
      return jsonResp({ liked: true, likeCount: 2 });
    }
    if (urlStr.match(/^\/api\/notes\/\d+\/bookmark$/)) {
      return jsonResp({ bookmarked: true, bookmarkCount: 1, folderIds: [] });
    }
    if (urlStr.match(/^\/api\/comments\/\d+\/like$/)) {
      return jsonResp({ liked: true, likeCount: 1 });
    }
    if (urlStr.match(/^\/api\/notes\/\d+\/comments$/)) {
      return jsonResp({
        comments: [
          { id: 101, authorUsername: 'bob', content: 'hi', createdAt: '2026-01-01T00:00:00Z', liked: false, likeCount: 0, replies: [] },
        ],
        total: 1,
      });
    }
    if (urlStr.match(/^\/api\/notes\/\d+$/)) {
      const id = urlStr.split('/').pop();
      const found = notesData.find((n) => String(n.id) === id);
      return found ? jsonResp({ note: found }) : jsonResp({ error: 'not found' }, 404);
    }
    if (urlStr.match(/^\/api\/users\/\d+\/follow$/)) {
      const isDelete = (options.method || 'GET').toUpperCase() === 'DELETE';
      return jsonResp({ isFollowing: !isDelete, followerCount: isDelete ? 5 : 6, followingCount: 2 });
    }
    if (urlStr.match(/^\/api\/users\/\d+/)) {
      return jsonResp({
        ...profileData,
        notes: notesData,
        pagination: { total: notesData.length, hasMore: false, nextOffset: null },
      });
    }
    if (urlStr.startsWith('/api/notifications/unread-count')) {
      return jsonResp({ unreadCount: 0 });
    }
    return jsonResp({ ok: true });
  };

  const sandbox = {
    globalThis: null,
    console: { log() {}, warn() {}, error(...args) { unhandledErrors.push(args.join(' ')); } },
    window: windowObj,
    document,
    navigator: windowObj.navigator,
    location: windowObj.location,
    history: windowObj.history,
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
    escapeHtml: mdEscapeHtml,
    estimateReadingTime,
    formatReadingTime,
    __blacknoteMotion: motion,
  };
  sandbox.globalThis = sandbox;

  const strippedSource = appSource.replace(/^import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];\s*\r?\n/, '');
  vm.runInNewContext(strippedSource, sandbox, { filename: 'public/app.js' });

  const flushRaf = () => {
    const pending = rafQueue.splice(0, rafQueue.length);
    for (const item of pending) {
      if (!item.cancelled) item.cb(Date.now());
    }
  };
  const flushTimers = () => {
    const pending = timers.filter((t) => !t.cleared && !t.fired);
    for (const item of pending) {
      item.fired = true;
      item.fn();
    }
  };
  const tick = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };

  const registerCommentNode = (commentId) => {
    const wrap = createFakeElement(`comment-${commentId}`, { dataset: { commentId: String(commentId) } });
    const btn = createFakeElement(`comment-like-${commentId}`, { classes: ['comment-like-btn'] });
    wrap.registerChild('.comment-like-btn', btn);
    commentNodes.set(String(commentId), wrap);
    return btn;
  };

  return {
    document,
    window: windowObj,
    detailModal,
    detailPanel,
    feedTabs,
    feedDiscover,
    feedFollowing,
    feedIndicator,
    profileTabs,
    profileTabPosts,
    profileTabLikes,
    profileIndicator,
    notesGrid,
    cardEls,
    unhandledErrors,
    setReducedMotion(v) { reduced = Boolean(v); },
    flushRaf,
    flushTimers,
    tick,
    registerCommentNode,
    getActiveProfileTabSetter(el) {
      profileTabs.registerChild('.profile-tab.is-active', el);
    },
    getActiveFeedTabSetter(el) {
      feedTabs.registerChild('.feed-tab.is-active', el);
    },
    run(code) {
      return vm.runInNewContext(code, sandbox);
    },
  };
}

/* ---------- 1. src/motion.js pure unit tests ---------- */

test('motion.js exports expected constants and pure helpers', () => {
  assert.equal(FLIP_EASING, 'cubic-bezier(0.22, 1, 0.36, 1)');
  assert.equal(FLIP_OPEN_DURATION_MS, 320);
  assert.equal(FLIP_CLOSE_DURATION_MS, 260);
  assert.equal(FALLBACK_OPEN_DURATION_MS, 220);
  assert.equal(FALLBACK_CLOSE_DURATION_MS, 180);
  assert.equal(MICRO_PULSE_DURATION_MS, 250);
  assert.equal(FLIP_MIN_SCALE, 0.12);
  assert.equal(FLIP_MAX_SCALE, 2.5);
  assert.equal(VIEWPORT_MARGIN_PX, 120);
});

test('isValidRect validates finite positive dimensions', () => {
  assert.equal(isValidRect({ left: 0, top: 0, width: 100, height: 80 }), true);
  assert.equal(isValidRect({ left: -20, top: -5, width: 10, height: 10 }), true);
  assert.equal(isValidRect({ left: 0, top: 0, width: 0, height: 80 }), false);
  assert.equal(isValidRect({ left: 0, top: 0, width: 100, height: -1 }), false);
  assert.equal(isValidRect({ left: NaN, top: 0, width: 100, height: 80 }), false);
  assert.equal(isValidRect({ left: 0, top: Infinity, width: 100, height: 80 }), false);
  assert.equal(isValidRect(null), false);
});

test('isRectNearViewport handles margin intersection and invalid inputs', () => {
  const vp = { width: 1000, height: 800 };
  assert.equal(isRectNearViewport({ left: 100, top: 100, width: 200, height: 200 }, vp), true);
  // Just within 120px margin below viewport
  assert.equal(isRectNearViewport({ left: 100, top: 910, width: 200, height: 200 }, vp), true);
  // Outside 120px margin below viewport
  assert.equal(isRectNearViewport({ left: 100, top: 930, width: 200, height: 200 }, vp), false);
  // Custom margin
  assert.equal(isRectNearViewport({ left: 100, top: 930, width: 200, height: 200 }, vp, 200), true);
  // Far left
  assert.equal(isRectNearViewport({ left: -500, top: 100, width: 200, height: 200 }, vp), false);
  // Invalid inputs
  assert.equal(isRectNearViewport(null, vp), false);
  assert.equal(isRectNearViewport({ left: 0, top: 0, width: 10, height: 10 }, { width: 0, height: 800 }), false);
  assert.equal(isRectNearViewport({ left: 0, top: 0, width: 10, height: 10 }, null), false);
});

test('computeFlipTransform calculates center delta, clamps extreme scale, and rejects invalid rects', () => {
  const from = { left: 100, top: 200, width: 200, height: 100 };
  const to = { left: 300, top: 100, width: 400, height: 400 };
  const res = computeFlipTransform(from, to);
  assert.equal(res.valid, true);
  assert.equal(res.dx, -300); // centerX: 200 - 500
  assert.equal(res.dy, -50);  // centerY: 250 - 300
  assert.equal(res.scaleX, 0.5);
  assert.equal(res.scaleY, 0.25);
  assert.equal(res.origin, 'center center');
  assert.match(res.transform, /^translate3d\(-300\.00px, -50\.00px, 0\) scale\(0\.5000, 0\.2500\)$/);

  // Extreme min/max clamping
  const tiny = computeFlipTransform(
    { left: 0, top: 0, width: 1, height: 1 },
    { left: 0, top: 0, width: 1000, height: 1000 }
  );
  assert.equal(tiny.scaleX, FLIP_MIN_SCALE);
  assert.equal(tiny.scaleY, FLIP_MIN_SCALE);

  const huge = computeFlipTransform(
    { left: 0, top: 0, width: 1000, height: 1000 },
    { left: 0, top: 0, width: 10, height: 10 }
  );
  assert.equal(huge.scaleX, FLIP_MAX_SCALE);
  assert.equal(huge.scaleY, FLIP_MAX_SCALE);

  // Invalid rects
  const invalid = computeFlipTransform(null, to);
  assert.deepEqual(invalid, {
    valid: false,
    dx: 0,
    dy: 0,
    scaleX: 1,
    scaleY: 1,
    origin: 'center center',
    transform: '',
  });
});

test('computeTabIndicatorGeometry clamps negative and overflowing edges safely', () => {
  const container = { left: 100, top: 50, width: 300, height: 40 };
  assert.deepEqual(
    computeTabIndicatorGeometry(container, { left: 120, top: 50, width: 80, height: 40 }),
    { visible: true, left: 20, width: 80 }
  );
  // Negative offset clamped to 0
  assert.deepEqual(
    computeTabIndicatorGeometry(container, { left: 80, top: 50, width: 70, height: 40 }),
    { visible: true, left: 0, width: 50 }
  );
  // Overflowing right edge clamped to container width
  assert.deepEqual(
    computeTabIndicatorGeometry(container, { left: 360, top: 50, width: 100, height: 40 }),
    { visible: true, left: 260, width: 40 }
  );
  // Completely outside container
  assert.deepEqual(
    computeTabIndicatorGeometry(container, { left: 500, top: 50, width: 60, height: 40 }),
    { visible: false, left: 0, width: 0 }
  );
  // Invalid container
  assert.deepEqual(
    computeTabIndicatorGeometry(null, { left: 120, top: 50, width: 80, height: 40 }),
    { visible: false, left: 0, width: 0 }
  );
});

test('resolveMotionPreference safely handles matchMedia variants and errors', () => {
  assert.equal(resolveMotionPreference(() => ({ matches: true })), true);
  assert.equal(resolveMotionPreference(() => ({ matches: false })), false);
  assert.equal(resolveMotionPreference(null), false);
  assert.equal(resolveMotionPreference(undefined), false);
  assert.equal(resolveMotionPreference(() => { throw new Error('boom'); }), false);
});

test('createFlipTransitionController handles concurrency, stale tokens, and idempotent cancel', () => {
  const ctrl = createFlipTransitionController();
  const events = [];
  assert.deepEqual(ctrl.getState(), { token: 0, phase: 'idle' });

  const r1 = ctrl.begin('opening', () => events.push('cancel-1'));
  assert.equal(r1.token, 1);
  assert.equal(ctrl.isCurrent(r1.token), true);
  ctrl.addCleanup(r1.token, () => { throw new Error('ignore me'); });
  ctrl.addCleanup(r1.token, () => events.push('cancel-1b'));

  // Starting a new transition auto-cancels the first and invalidates token 1
  const r2 = ctrl.begin('closing', () => events.push('cancel-2'));
  assert.equal(r2.token, 2);
  assert.deepEqual(events, ['cancel-1', 'cancel-1b']);
  assert.equal(ctrl.isCurrent(r1.token), false);
  assert.equal(ctrl.complete(r1.token, 'open'), false);
  assert.equal(ctrl.complete(r2.token, 'idle'), true);
  assert.deepEqual(events, ['cancel-1', 'cancel-1b', 'cancel-2']);
  assert.deepEqual(ctrl.getState(), { token: 2, phase: 'idle' });

  // Idempotent cancel advances token without re-running completed cleanups
  const c1 = ctrl.cancel('idle');
  assert.equal(c1.token, 3);
  assert.deepEqual(events, ['cancel-1', 'cancel-1b', 'cancel-2']);
});

/* ---------- 2. HTTP static route tests ---------- */

test('GET /shared/motion.js serves pure ESM, POST returns 405, traversal blocked', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blacknote-wave1-'));
  const app = createApp({ dbPath: ':memory:', uploadsDir: tmpDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  try {
    const getRes = await httpRequest(port, 'GET', '/shared/motion.js');
    assert.equal(getRes.status, 200);
    assert.match(getRes.headers['content-type'] || '', /application\/javascript;\s*charset=utf-8/i);
    assert.doesNotMatch(getRes.body, /from\s+['"]node:/);
    assert.match(getRes.body, /computeFlipTransform/);

    const postRes = await httpRequest(port, 'POST', '/shared/motion.js');
    assert.equal(postRes.status, 405);

    const travRes = await httpRequest(port, 'GET', '/shared/../src/db.js');
    assert.ok(travRes.status === 403 || travRes.status === 404, `expected 403/404, got ${travRes.status}`);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ---------- 3. Frontend VM / DOM integration tests ---------- */

test('Card click triggers FLIP open, reverse FLIP close when in viewport, and cleans inline styles', async () => {
  const h = createMotionHarness({
    notes: [
      { id: 1, title: 'Note 1', content: 'Body 1', authorId: 1, authorUsername: 'alice', tags: ['LLM'], liked: false, likeCount: 1, bookmarked: false, bookmarkCount: 0, images: [], _rect: { left: 40, top: 180, width: 240, height: 280 } },
    ],
  });
  await h.tick();

  // Open via card click
  h.run('openDetail("1", { sourceEl: document.getElementById("card-1") });');
  assert.equal(h.detailModal.hidden, false);
  assert.equal(h.detailModal.classList.contains('is-entering'), true);
  assert.match(h.detailPanel.style.transform, /^translate3d\(/);
  assert.equal(h.detailPanel.style.opacity, '0.88');

  // Play frame
  h.flushRaf();
  assert.equal(h.detailModal.classList.contains('is-entering'), false);
  assert.equal(h.detailPanel.style.transform, 'translate3d(0, 0, 0) scale(1, 1)');
  assert.equal(h.detailPanel.style.opacity, '1');

  // End open transition
  h.detailPanel.dispatchEvent({ type: 'transitionend', target: h.detailPanel, propertyName: 'transform' });
  assert.equal(h.detailPanel.style.transform, '');
  assert.equal(h.detailPanel.style.transition, '');
  assert.equal(h.detailPanel.style.willChange, '');

  // Close with card still in viewport -> reverse FLIP
  h.run('closeModal();');
  assert.equal(h.detailModal.hidden, false);
  assert.equal(h.detailModal.classList.contains('is-closing'), true);
  h.flushRaf();
  assert.match(h.detailPanel.style.transform, /^translate3d\(-480\.00px, -80\.00px, 0\)/);
  h.detailPanel.dispatchEvent({ type: 'transitionend', target: h.detailPanel, propertyName: 'transform' });
  assert.equal(h.detailModal.hidden, true);
  assert.equal(h.detailModal.classList.contains('is-closing'), false);
  assert.equal(h.detailPanel.style.transform, '');
  assert.equal(h.cardEls[0].getFocusCount(), 1);
  assert.deepEqual(h.unhandledErrors, []);
});

test('Offscreen source card and command-palette open degrade gracefully to centered scale fade', async () => {
  const h = createMotionHarness({
    notes: [
      { id: 1, title: 'Note 1', content: 'Body 1', authorId: 1, authorUsername: 'alice', tags: ['LLM'], liked: false, likeCount: 1, bookmarked: false, bookmarkCount: 0, images: [], _rect: { left: 40, top: 180, width: 240, height: 280 } },
    ],
  });
  await h.tick();

  // Case A: Card scrolled out of viewport before close
  h.run('openDetail("1", { sourceEl: document.getElementById("card-1") });');
  h.flushRaf();
  h.detailPanel.dispatchEvent({ type: 'transitionend', target: h.detailPanel, propertyName: 'transform' });
  h.cardEls[0].setRect({ left: 40, top: 2000, width: 240, height: 280 });
  h.run('closeModal();');
  h.flushRaf();
  assert.equal(h.detailPanel.style.transform, 'translate3d(0, 0, 0) scale(0.95)');
  assert.equal(h.detailPanel.style.opacity, '0');
  h.flushTimers();
  assert.equal(h.detailModal.hidden, true);
  assert.equal(h.detailModal.classList.contains('is-closing'), false);

  // Case B: Opened without sourceEl (e.g. command palette)
  h.cardEls[0].setRect({ left: 40, top: 180, width: 240, height: 280 });
  h.run('openDetail("1");');
  assert.equal(h.detailPanel.style.transform, 'translate3d(0, 0, 0) scale(0.95)');
  assert.equal(h.detailPanel.style.opacity, '0');
  h.flushRaf();
  h.flushTimers();
  h.run('closeModal();');
  h.flushRaf();
  assert.equal(h.detailPanel.style.transform, 'translate3d(0, 0, 0) scale(0.95)');
  h.flushTimers();
  assert.equal(h.detailModal.hidden, true);
  assert.equal(h.detailModal.classList.contains('is-closing'), false);
});

test('Interrupting open/close animations with Escape or rapid card switching never deadlocks', async () => {
  const h = createMotionHarness({
    notes: [
      { id: 1, title: 'Note 1', content: 'Body 1', authorId: 1, authorUsername: 'alice', tags: [], liked: false, likeCount: 0, bookmarked: false, bookmarkCount: 0, images: [], _rect: { left: 40, top: 160, width: 240, height: 260 } },
      { id: 2, title: 'Note 2', content: 'Body 2', authorId: 1, authorUsername: 'alice', tags: [], liked: false, likeCount: 0, bookmarked: false, bookmarkCount: 0, images: [], _rect: { left: 320, top: 160, width: 240, height: 260 } },
    ],
  });
  await h.tick();

  // Interrupt open with Escape mid-transition, then press Escape again to force immediate finish
  h.run('openDetail("1", { sourceEl: document.getElementById("card-1") });');
  assert.equal(h.detailModal.classList.contains('is-entering'), true);
  h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(h.detailModal.classList.contains('is-closing'), true);
  h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(h.detailModal.hidden, true);
  assert.equal(h.detailModal.classList.contains('is-entering'), false);
  assert.equal(h.detailModal.classList.contains('is-closing'), false);
  assert.equal(h.detailPanel.style.transform, '');

  // Rapidly switch between cards during open animation
  h.run('openDetail("1", { sourceEl: document.getElementById("card-1") });');
  h.run('openDetail("2", { sourceEl: document.getElementById("card-2") });');
  assert.equal(h.detailModal.hidden, false);
  assert.equal(h.run('state.detailNote.id'), 2);
  assert.equal(h.detailModal.classList.contains('is-entering'), false);
  assert.equal(h.detailModal.classList.contains('is-closing'), false);
  assert.equal(h.detailPanel.style.transform, '');

  // Immediate close cancels any active transition synchronously
  h.run('closeModal({ immediate: true });');
  assert.equal(h.detailModal.hidden, true);
  assert.equal(h.detailPanel.style.transform, '');
});

test('prefers-reduced-motion skips FLIP and opens/closes synchronously', async () => {
  const h = createMotionHarness({
    reducedMotion: true,
    notes: [
      { id: 1, title: 'Note 1', content: 'Body 1', authorId: 1, authorUsername: 'alice', tags: [], liked: false, likeCount: 0, bookmarked: false, bookmarkCount: 0, images: [] },
    ],
  });
  await h.tick();

  h.run('openDetail("1", { sourceEl: document.getElementById("card-1") });');
  assert.equal(h.detailModal.hidden, false);
  assert.equal(h.detailModal.classList.contains('is-entering'), false);
  assert.equal(h.detailPanel.style.transform, '');

  h.run('closeModal();');
  assert.equal(h.detailModal.hidden, true);
  assert.equal(h.detailModal.classList.contains('is-closing'), false);
});

test('Like, comment like, bookmark, and follow trigger .is-pulsing micro-feedback', async () => {
  const h = createMotionHarness({
    notes: [
      { id: 1, title: 'Note 1', content: 'Body 1', authorId: 2, authorUsername: 'bob', tags: [], liked: false, likeCount: 0, bookmarked: false, bookmarkCount: 0, images: [] },
    ],
  });
  await h.tick();

  h.run('openDetail("1", { immediate: true });');
  await h.tick();

  // Note like
  await h.run('toggleLike("1");');
  assert.equal(h.document.getElementById('detail-like-btn').classList.contains('is-pulsing'), true);

  // Comment like
  const commentLikeBtn = h.registerCommentNode(101);
  await h.run('toggleCommentLike(101);');
  assert.equal(commentLikeBtn.classList.contains('is-pulsing'), true);

  // Bookmark
  await h.run('toggleBookmark("1");');
  assert.equal(h.document.getElementById('detail-bookmark-btn').classList.contains('is-pulsing'), true);

  // Profile follow
  h.run('state.profileUserId = "2"; state.profileData = { user: { id: 2, username: "bob" }, isSelf: false, isFollowing: false, stats: { followerCount: 5, followingCount: 2 } };');
  await h.run('toggleProfileFollow();');
  assert.equal(h.document.getElementById('profile-follow-btn').classList.contains('is-pulsing'), true);

  // Timers clean up pulsing class
  h.flushTimers();
  assert.equal(h.document.getElementById('detail-like-btn').classList.contains('is-pulsing'), false);
  assert.equal(h.document.getElementById('detail-bookmark-btn').classList.contains('is-pulsing'), false);
  assert.equal(h.document.getElementById('profile-follow-btn').classList.contains('is-pulsing'), false);
});

test('Tab slide indicators align on #feed-tabs, .profile-tabs, and window resize', async () => {
  const h = createMotionHarness({ notes: [] });
  await h.tick();

  assert.equal(h.feedIndicator.classList.contains('is-visible'), true);
  assert.equal(h.feedIndicator.style.getPropertyValue('--tab-indicator-x'), '4px');
  assert.equal(h.feedIndicator.style.getPropertyValue('--tab-indicator-w'), '80px');

  // Switch active feed tab and resize
  h.getActiveFeedTabSetter(h.feedFollowing);
  h.window.dispatchResize(1024, 768);
  h.flushRaf();
  assert.equal(h.feedIndicator.style.getPropertyValue('--tab-indicator-x'), '84px');
  assert.equal(h.feedIndicator.style.getPropertyValue('--tab-indicator-w'), '80px');

  // Open profile modal and switch profile tab
  h.run('state.profileModalOpen = true; state.profileTab = "likes"; renderProfileTabs();');
  h.getActiveProfileTabSetter(h.profileTabLikes);
  h.run('syncAllTabIndicators();');
  assert.equal(h.profileIndicator.classList.contains('is-visible'), true);
  assert.equal(h.profileIndicator.style.getPropertyValue('--tab-indicator-x'), '188px');
  assert.equal(h.profileIndicator.style.getPropertyValue('--tab-indicator-w'), '90px');
});

test('#detail-carousel applies directional transition classes on next, prev, dots, and arrow keys', async () => {
  const h = createMotionHarness({
    notes: [
      {
        id: 1,
        title: 'Multi Image Note',
        content: 'Body',
        authorId: 1,
        authorUsername: 'alice',
        tags: [],
        liked: false,
        likeCount: 0,
        bookmarked: false,
        bookmarkCount: 0,
        images: [
          { id: 1, url: '/uploads/a.png' },
          { id: 2, url: '/uploads/b.png' },
          { id: 3, url: '/uploads/c.png' },
        ],
      },
    ],
  });
  await h.tick();

  h.run('openDetail("1", { immediate: true });');
  const imgEl = h.document.getElementById('detail-carousel-img');
  // Initial open has no directional animation
  assert.equal(imgEl.classList.contains('is-slide-next'), false);
  assert.equal(imgEl.classList.contains('is-slide-prev'), false);

  // Next via explicit direction
  h.run('setDetailImageIndex(1, "next");');
  assert.equal(imgEl.classList.contains('is-slide-next'), true);
  assert.equal(imgEl.classList.contains('is-slide-prev'), false);

  // Prev via keyboard ArrowLeft
  h.document.dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(imgEl.classList.contains('is-slide-prev'), true);
  assert.equal(imgEl.classList.contains('is-slide-next'), false);

  // Next via keyboard ArrowRight
  h.document.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(imgEl.classList.contains('is-slide-next'), true);

  // Dot jump forward (index 0 -> 2 inferred as next)
  h.run('state.detailImageIndex = 0; setDetailImageIndex(2);');
  assert.equal(imgEl.classList.contains('is-slide-next'), true);

  // Cleanup timer removes slide class
  h.flushTimers();
  assert.equal(imgEl.classList.contains('is-slide-next'), false);
  assert.equal(imgEl.classList.contains('is-slide-prev'), false);
});

/* ---------- 4. Brand unification & static contracts ---------- */

test('Brand unification and static contracts hold', () => {
  assert.match(readmeSource, /^# BlackNote\b/);
  assert.doesNotMatch(readmeSource, /blacknote-v2|BlackNote v2/i);
  assert.match(serverSource, /BlackNote listening on http:\/\//);
  assert.doesNotMatch(serverSource, /blacknote-v2|BlackNote v2/i);
  assert.doesNotMatch(htmlSource, /blacknote-v2|BlackNote v2/i);
  assert.doesNotMatch(appSource, /blacknote-v2|BlackNote v2/i);

  assert.equal(pkgJson.name, 'blacknote-v2');
  assert.equal(pkgJson.dependencies, undefined);
  assert.equal(pkgJson.devDependencies, undefined);
  assert.match(pkgJson.scripts.check, /node --check src\/motion\.js/);

  // No Node imports in src/motion.js
  assert.doesNotMatch(motionSource, /from\s+['"]node:/);

  // public/app.js must keep only the single top-level import on line 1
  const topLevelImports = appSource.split(/\r?\n/).filter((line) => /^import\s/.test(line));
  assert.equal(topLevelImports.length, 1);

  // Strict monochrome CSS: all #hex have R === G === B
  const hexMatches = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const hex of hexMatches) {
    const raw = hex.slice(1);
    let r; let g; let b;
    if (raw.length === 3 || raw.length === 4) {
      r = raw[0] + raw[0]; g = raw[1] + raw[1]; b = raw[2] + raw[2];
    } else if (raw.length === 6 || raw.length === 8) {
      r = raw.slice(0, 2); g = raw.slice(2, 4); b = raw.slice(4, 6);
    } else {
      assert.fail(`Unexpected hex color length: ${hex}`);
    }
    assert.equal(r.toLowerCase(), g.toLowerCase(), `Non-monochrome hex color ${hex}`);
    assert.equal(g.toLowerCase(), b.toLowerCase(), `Non-monochrome hex color ${hex}`);
  }

  // Strict monochrome CSS: all rgba() have R === G === B
  const rgbaMatches = cssSource.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,[^)]+\)/g) || [];
  for (const rgba of rgbaMatches) {
    const m = rgba.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/);
    assert.equal(m[1], m[2], `Non-monochrome rgba color ${rgba}`);
    assert.equal(m[2], m[3], `Non-monochrome rgba color ${rgba}`);
  }

  // Media queries intact + prefers-reduced-motion added
  assert.match(cssSource, /@media\s*\(max-width:\s*899px\)/);
  assert.match(cssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  // Slide indicators present in HTML
  assert.match(htmlSource, /id="feed-tabs"[\s\S]*?tab-slide-indicator/);
  assert.match(htmlSource, /class="profile-tabs"[\s\S]*?tab-slide-indicator/);
});
