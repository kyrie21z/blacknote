import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createApp, computeReadingMeta } from '../src/app.js';
import {
  renderMarkdown,
  extractPlainSummary,
  escapeHtml,
  estimateReadingTime,
  formatReadingTime,
  normalizeCodeLanguage,
  highlightCodeHtml,
  extractTocHeadings,
  countCodeLines,
} from '../src/markdown.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

async function startServer() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blacknote-f16-'));
  const uploadsDir = path.join(tempDir, 'uploads');
  const { server, close } = createApp({ dbPath: ':memory:', uploadsDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close() {
      close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function apiRequest(baseUrl, pathname, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    json = null;
  }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const nextCookie = setCookies.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, json, cookie: nextCookie || cookie || '' };
}

function createF16Harness({ initialStorage = {}, throwingStorage = false, notes = [] } = {}) {
  const elementsById = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const unhandledErrors = [];
  const storageMap = new Map(Object.entries(initialStorage));
  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  function parseAttributes(attrString) {
    const attrs = new Map();
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = attrRe.exec(attrString)) !== null) {
      attrs.set(match[1], match[2] ?? match[3] ?? match[4] ?? '');
    }
    return attrs;
  }

  function makeElement(tagName, initialAttrs = {}) {
    const attrs = new Map(Object.entries(initialAttrs));
    const listeners = new Map();
    const classes = new Set((attrs.get('class') || '').split(/\s+/).filter(Boolean));
    let innerHtml = '';
    const dataset = {};
    for (const [k, v] of attrs.entries()) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = v;
      }
    }

    const el = {
      tagName: tagName.toUpperCase(),
      value: '',
      hidden: attrs.has('hidden'),
      disabled: false,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      textContent: '',
      get innerHTML() { return innerHtml; },
      set innerHTML(html) {
        innerHtml = String(html ?? '');
      },
      style: {},
      dataset,
      parentElement: null,
      children: [],
      focusCount: 0,
      isContentEditable: false,
      get id() { return attrs.get('id') || ''; },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      hasAttribute(name) { return attrs.has(name); },
      setAttribute(name, val) {
        attrs.set(name, String(val));
        if (name === 'hidden') el.hidden = true;
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = String(val);
        }
      },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === 'hidden') el.hidden = false;
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(handler);
      },
      removeEventListener(type, handler) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(handler);
        if (idx !== -1) list.splice(idx, 1);
      },
      dispatchEvent(event) {
        const evt = {
          type: event.type,
          key: '',
          target: el,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          keyCode: 0,
          which: 0,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          ...event,
        };
        const handlers = listeners.get(evt.type) || [];
        for (const handler of handlers) {
          handler.call(el, evt);
        }
        return evt;
      },
      focus() { el.focusCount += 1; },
      classList: {
        add(...names) { names.forEach((n) => n && classes.add(n)); },
        remove(...names) { names.forEach((n) => classes.delete(n)); },
        contains(name) { return classes.has(name); },
        toggle(name, force) {
          const next = force === undefined ? !classes.has(name) : Boolean(force);
          if (next) classes.add(name);
          else classes.delete(name);
          return next;
        },
      },
      querySelector(sel) {
        if (sel === '.like-count' || sel === '.bookmark-count') {
          return makeElement('span');
        }
        return null;
      },
      querySelectorAll(sel) {
        if (el.id === 'detail-typo-popover') {
          if (sel === '[data-typo-size]') {
            return ['sm', 'md', 'lg'].map((k) => elementsById.get(`typo-size-${k}`)).filter(Boolean);
          }
          if (sel === '[data-typo-leading]') {
            return ['compact', 'normal', 'relaxed'].map((k) => elementsById.get(`typo-leading-${k}`)).filter(Boolean);
          }
        }
        return [];
      },
      closest(sel) {
        if (sel === '#detail-typo-popover' && (el.id === 'detail-typo-popover' || el.id.startsWith('typo-'))) {
          return elementsById.get('detail-typo-popover') || null;
        }
        if (sel === '#toggle-typo-popover-btn' && el.id === 'toggle-typo-popover-btn') {
          return el;
        }
        if (sel === '[data-typo-size], [data-typo-leading]' && (el.hasAttribute('data-typo-size') || el.hasAttribute('data-typo-leading'))) {
          return el;
        }
        return null;
      },
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      remove() {},
    };
    return el;
  }

  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>(?:([^<]*)<\/\1>)?/gi;
  let match;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    const attrs = Object.fromEntries(parseAttributes(match[2]));
    const el = makeElement(match[1], attrs);
    if (typeof match[3] === 'string' && match[3].trim()) {
      el.textContent = match[3].trim();
    }
    if (el.id) elementsById.set(el.id, el);
  }

  const body = makeElement('body');
  const documentElement = makeElement('html');

  const document = {
    body,
    documentElement,
    hidden: false,
    activeElement: body,
    getElementById(id) {
      if (!elementsById.has(id)) {
        elementsById.set(id, makeElement('div', { id }));
      }
      return elementsById.get(id);
    },
    createElement(tag) {
      return makeElement(tag);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(handler);
    },
    dispatchKeydown(eventInit = {}) {
      const evt = {
        type: 'keydown',
        key: '',
        target: body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        keyCode: 0,
        which: 0,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...eventInit,
      };
      for (const handler of documentListeners.get('keydown') || []) {
        handler(evt);
      }
      return evt;
    },
    dispatchClick(target = body) {
      const evt = {
        type: 'click',
        target,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
      };
      for (const handler of documentListeners.get('click') || []) {
        handler(evt);
      }
      return evt;
    },
  };

  const localStorageObj = throwingStorage
    ? {
        getItem() { throw new Error('Storage disabled'); },
        setItem() { throw new Error('QuotaExceededError'); },
        removeItem() { throw new Error('Storage disabled'); },
      }
    : {
        getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
        setItem(k, v) { storageMap.set(String(k), String(v)); },
        removeItem(k) { storageMap.delete(String(k)); },
      };

  const notesById = new Map(notes.map((n) => [String(n.id), n]));
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('/api/auth/me')) {
      return { ok: true, status: 200, async json() { return { authenticated: false, user: null }; } };
    }
    if (u.startsWith('/api/tags')) {
      return { ok: true, status: 200, async json() { return { presetTags: [], tags: [] }; } };
    }
    const detailMatch = u.match(/^\/api\/notes\/(\d+)$/);
    if (detailMatch) {
      const found = notesById.get(detailMatch[1]);
      if (!found) {
        return { ok: false, status: 404, async json() { return { error: 'not found' }; } };
      }
      return { ok: true, status: 200, async json() { return { note: found }; } };
    }
    if (u.match(/^\/api\/notes\/\d+\/comments/)) {
      return { ok: true, status: 200, async json() { return { comments: [], total: 0 }; } };
    }
    if (u.match(/^\/api\/notes\/\d+\/links/)) {
      return { ok: true, status: 200, async json() { return { outgoing: [], backlinks: [], graph: { nodes: [], edges: [] } }; } };
    }
    if (u.match(/^\/api\/notes\/\d+\/community-notes/)) {
      return { ok: true, status: 200, async json() { return { notes: [], publishedCount: 0, topPublishedNote: null }; } };
    }
    if (u.startsWith('/api/notes')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { notes, total: notes.length, hasMore: false, nextOffset: null };
        },
      };
    }
    return { ok: true, status: 200, async json() { return {}; } };
  };

  const windowObj = {
    location: { search: '', pathname: '/', hash: '', origin: 'http://127.0.0.1:3000', href: 'http://127.0.0.1:3000/' },
    innerWidth: 1280,
    innerHeight: 800,
    history: { replaceState() {} },
    matchMedia() { return { matches: false, addEventListener() {} }; },
    addEventListener(type, handler) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(handler);
    },
    dispatchResize() {
      for (const handler of windowListeners.get('resize') || []) {
        handler({ type: 'resize' });
      }
    },
    scrollTo() {},
  };

  const context = vm.createContext({
    window: windowObj,
    document,
    navigator: { userAgent: 'node-test', platform: 'Linux' },
    localStorage: localStorageObj,
    fetch: mockFetch,
    URLSearchParams,
    URL,
    FormData,
    setTimeout,
    clearTimeout,
    console,
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    normalizeCodeLanguage,
    highlightCodeHtml,
    extractTocHeadings,
    countCodeLines,
  });

  const strippedSource = appSource.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
  vm.runInContext(strippedSource, context, { filename: 'public/app.js' });
  const appState = vm.runInContext('state', context);

  return {
    context,
    state: appState,
    document,
    window: windowObj,
    storageMap,
    unhandledErrors,
    makeElement,
    async flush() {
      for (let i = 0; i < 8; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    cleanup() {
      process.off('unhandledRejection', onUnhandled);
    },
  };
}

/* ---------- 1. Backend reading_meta unit & HTTP API tests ---------- */

test('computeReadingMeta accurately counts CJK, English, mixed Markdown, code fences, and enforces minimum 1 minute', () => {
  // Empty / whitespace / nullish
  assert.deepEqual(computeReadingMeta(''), { char_count: 0, word_count: 0, estimated_minutes: 1 });
  assert.deepEqual(computeReadingMeta('   \n\t  '), { char_count: 0, word_count: 0, estimated_minutes: 1 });
  assert.deepEqual(computeReadingMeta(null), { char_count: 0, word_count: 0, estimated_minutes: 1 });

  // Pure CJK exact boundary: 300 -> 1 min, 301 -> 2 min
  const cjk300 = '字'.repeat(300);
  assert.deepEqual(computeReadingMeta(cjk300), { char_count: 300, word_count: 300, estimated_minutes: 1 });
  const cjk301 = '字'.repeat(301);
  assert.deepEqual(computeReadingMeta(cjk301), { char_count: 301, word_count: 301, estimated_minutes: 2 });

  // Pure English + technical identifiers (C++, C#, node.js, snake_case, hyphen-word)
  const eng = 'Hello world from C++ C# node.js snake_case http-server';
  const engMeta = computeReadingMeta(eng);
  assert.equal(engMeta.word_count, 8);
  assert.equal(engMeta.char_count, eng.replace(/\s+/g, '').length);
  assert.equal(engMeta.estimated_minutes, 1);

  // Mixed Markdown with headings, bold, inline code, links, and fenced code blocks
  const md = [
    '# 系统设计笔记',
    '',
    '这是 **BlackNote** 的 [架构文档](https://example.com/arch)，使用 `Node.js` 与 `C++`。',
    '',
    '```javascript',
    'const count = 42;',
    '```',
  ].join('\n');
  const mdMeta = computeReadingMeta(md);
  // CJK: 系统设计笔记(6) + 这是(2) + 的(1) + 架构文档(4) + 使用(2) + 与(1) = 16
  // Latin: BlackNote, Node.js, C++, const, count, 42 = 6 -> total word_count = 22
  assert.equal(mdMeta.word_count, 22);
  assert.equal(mdMeta.estimated_minutes, 1);
  assert.ok(mdMeta.char_count >= mdMeta.word_count);
  // Fence delimiter "```javascript" and URL "(https://example.com/arch)" must not inflate counts
  assert.ok(!String(mdMeta.char_count).includes('NaN'));
  assert.ok(mdMeta.char_count < md.replace(/\s+/g, '').length);
});

test('GET /api/notes and GET /api/notes/:id attach accurate reading_meta with zero regressions to 65 seed notes and existing fields', async () => {
  const { baseUrl, close } = await startServer();
  try {
    // List endpoint includes reading_meta and preserves 65 seed notes
    const listRes = await apiRequest(baseUrl, '/api/notes?limit=50&offset=0');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.total, 65);
    assert.equal(listRes.json.notes.length, 50);

    for (const note of listRes.json.notes) {
      assert.equal(typeof note.id, 'number');
      assert.equal(typeof note.title, 'string');
      assert.equal(typeof note.content, 'string');
      assert.ok(note.reading_meta && typeof note.reading_meta === 'object', `note ${note.id} missing reading_meta`);
      assert.equal(Number.isInteger(note.reading_meta.char_count), true);
      assert.equal(Number.isInteger(note.reading_meta.word_count), true);
      assert.equal(Number.isInteger(note.reading_meta.estimated_minutes), true);
      assert.ok(note.reading_meta.char_count >= 0);
      assert.ok(note.reading_meta.word_count >= 0);
      assert.ok(note.reading_meta.estimated_minutes >= 1);
      assert.deepEqual(note.reading_meta, computeReadingMeta(note.content));
    }

    // Detail endpoint matches list endpoint reading_meta
    const first = listRes.json.notes[0];
    const detailRes = await apiRequest(baseUrl, `/api/notes/${first.id}`);
    assert.equal(detailRes.status, 200);
    assert.deepEqual(detailRes.json.note.reading_meta, first.reading_meta);

    // Create a custom mixed CJK+English note (~610 words => 3 min) and verify both detail & list
    const reg = await apiRequest(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'zen_reader_test', password: 'password123' },
    });
    assert.equal(reg.status, 201);

    const longContent = `${'架构'.repeat(160)} ${'kernel '.repeat(290)}`; // 320 CJK + 290 English = 610 words => ceil(610/300) = 3 min
    const created = await apiRequest(baseUrl, '/api/notes', {
      method: 'POST',
      cookie: reg.cookie,
      body: {
        title: 'Zen Reading Metadata Verification',
        content: longContent,
        tags: ['AI', '系统'],
      },
    });
    assert.equal(created.status, 201);
    const createdId = created.json.note.id;
    assert.deepEqual(created.json.note.reading_meta, {
      char_count: 320 + 290 * 6,
      word_count: 610,
      estimated_minutes: 3,
    });

    const fetched = await apiRequest(baseUrl, `/api/notes/${createdId}`);
    assert.equal(fetched.status, 200);
    assert.deepEqual(fetched.json.note.reading_meta, created.json.note.reading_meta);
  } finally {
    close();
  }
});

/* ---------- 2. computeScrollProgress edge cases ---------- */

test('computeScrollProgress handles 0%, mid-scroll, 100% bottom, short content <= viewport, and invalid/negative inputs', async () => {
  const h = createF16Harness();
  try {
    await h.flush();
    const { computeScrollProgress } = h.context;
    assert.equal(typeof computeScrollProgress, 'function');

    // Top, middle, bottom, overscroll
    assert.equal(computeScrollProgress(0, 1600, 600), 0);
    assert.equal(computeScrollProgress(500, 1600, 600), 50);
    assert.equal(computeScrollProgress(1000, 1600, 600), 100);
    assert.equal(computeScrollProgress(1400, 1600, 600), 100);

    // Short content <= viewport => 100%
    assert.equal(computeScrollProgress(0, 400, 600), 100);
    assert.equal(computeScrollProgress(0, 600, 600), 100);

    // Invalid / zero / negative inputs
    assert.equal(computeScrollProgress(0, 0, 600), 0);
    assert.equal(computeScrollProgress(100, -50, 600), 0);
    assert.equal(computeScrollProgress(NaN, NaN, NaN), 0);
    assert.equal(computeScrollProgress(-120, 1600, 600), 0);
    assert.equal(computeScrollProgress(250, 1000, -20), 25);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

/* ---------- 3. Zen Mode toggle, Z shortcut guards, layered Escape, and modal close reset ---------- */

test('Zen Mode toggles via button and Z key, blocks editable/IME/modifier/closed/higher-overlay states, enforces layered Escape, and resets on close', async () => {
  const sampleNote = {
    id: 101,
    title: 'Distributed Consensus Deep Dive',
    summary: 'Raft and Paxos invariants',
    content: '# Raft\n\n' + '一致性协议核心不变量分析。'.repeat(40),
    reading_meta: { char_count: 484, word_count: 445, estimated_minutes: 2 },
    authorId: 1,
    authorUsername: 'linus',
    tags: ['分布式'],
    likeCount: 5,
    liked: false,
    commentCount: 2,
    bookmarkCount: 1,
    bookmarked: false,
    bookmarkedFolderIds: [],
    images: [],
    createdAt: '2026-10-01T12:00:00Z',
  };

  const h = createF16Harness({ notes: [sampleNote] });
  try {
    await h.flush();
    const modal = h.document.getElementById('detail-modal');
    const zenBtn = h.document.getElementById('toggle-zen-mode-btn');
    const typoBtn = h.document.getElementById('toggle-typo-popover-btn');
    const popover = h.document.getElementById('detail-typo-popover');

    // Before opening detail modal, Z must NOT activate Zen Mode
    const zClosed = h.document.dispatchKeydown({ key: 'z' });
    assert.equal(zClosed.defaultPrevented, false);
    assert.equal(h.state.zenMode, false);
    assert.equal(zenBtn.hidden, true);
    assert.equal(typoBtn.hidden, true);

    // Open detail modal
    await h.context.openDetail(101, { immediate: true });
    await h.flush();
    assert.equal(modal.hidden, false);
    assert.equal(zenBtn.hidden, false);
    assert.equal(typoBtn.hidden, false);
    assert.equal(zenBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(zenBtn.textContent, '禅模式');

    // Toggle via button click
    zenBtn.dispatchEvent({ type: 'click' });
    assert.equal(h.state.zenMode, true);
    assert.equal(modal.classList.contains('is-zen-mode'), true);
    assert.equal(modal.getAttribute('data-zen'), 'true');
    assert.equal(zenBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(zenBtn.textContent, '退出禅模式');

    // Toggle off via uppercase Z key
    const zOff = h.document.dispatchKeydown({ key: 'Z' });
    assert.equal(zOff.defaultPrevented, true);
    assert.equal(h.state.zenMode, false);
    assert.equal(modal.classList.contains('is-zen-mode'), false);
    assert.equal(modal.getAttribute('data-zen'), null);
    assert.equal(zenBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(zenBtn.textContent, '禅模式');

    // Blocked when target is editable, modified, or IME composing
    const blockedEvents = [
      { key: 'z', target: h.makeElement('input') },
      { key: 'z', target: h.makeElement('textarea') },
      { key: 'z', target: h.makeElement('select') },
      { key: 'z', target: Object.assign(h.makeElement('div'), { isContentEditable: true }) },
      { key: 'z', ctrlKey: true },
      { key: 'z', metaKey: true },
      { key: 'z', altKey: true },
      { key: 'z', isComposing: true },
      { key: 'z', keyCode: 229 },
      { key: 'z', which: 229 },
    ];
    for (const evtInit of blockedEvents) {
      const evt = h.document.dispatchKeydown(evtInit);
      assert.equal(evt.defaultPrevented, false, `Z should be blocked for ${JSON.stringify(evtInit)}`);
      assert.equal(h.state.zenMode, false);
    }

    // Blocked when higher overlays are open
    const overlayFlags = [
      () => { h.state.commandPaletteOpen = true; },
      () => { h.state.commandPaletteOpen = false; h.state.lightboxOpen = true; },
      () => { h.state.lightboxOpen = false; h.state.exportCardOpen = true; },
      () => { h.state.exportCardOpen = false; h.state.bookmarkModalNoteId = 101; },
      () => { h.state.bookmarkModalNoteId = null; h.state.profileModalOpen = true; },
      () => { h.state.profileModalOpen = false; h.state.dmModalOpen = true; },
      () => { h.state.dmModalOpen = false; h.document.getElementById('detail-delete-confirm').hidden = false; },
    ];
    for (const setFlag of overlayFlags) {
      setFlag();
      const evt = h.document.dispatchKeydown({ key: 'z' });
      assert.equal(evt.defaultPrevented, false);
      assert.equal(h.state.zenMode, false);
    }
    h.document.getElementById('detail-delete-confirm').hidden = true;

    // Layered Escape: Popover -> Zen Mode -> Close Detail Modal
    const zOn = h.document.dispatchKeydown({ key: 'z' });
    assert.equal(zOn.defaultPrevented, true);
    assert.equal(h.state.zenMode, true);

    typoBtn.dispatchEvent({ type: 'click' });
    assert.equal(h.state.typoPopoverOpen, true);
    assert.equal(popover.hidden, false);
    assert.equal(typoBtn.getAttribute('aria-expanded'), 'true');

    // Escape during IME composition must be ignored
    const escIme = h.document.dispatchKeydown({ key: 'Escape', isComposing: true });
    assert.equal(escIme.defaultPrevented, false);
    assert.equal(h.state.typoPopoverOpen, true);

    // 1st Escape: closes typography popover ONLY
    const esc1 = h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(esc1.defaultPrevented, true);
    assert.equal(h.state.typoPopoverOpen, false);
    assert.equal(popover.hidden, true);
    assert.equal(typoBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(h.state.zenMode, true);
    assert.equal(modal.hidden, false);

    // 2nd Escape: exits Zen Mode ONLY (keeps detail modal open)
    const esc2 = h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(esc2.defaultPrevented, true);
    assert.equal(h.state.zenMode, false);
    assert.equal(modal.classList.contains('is-zen-mode'), false);
    assert.equal(modal.hidden, false);

    // 3rd Escape: closes detail modal cleanly
    const esc3 = h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(esc3.defaultPrevented, true);
    assert.equal(modal.hidden, true);
    assert.equal(h.state.activeModal, null);
    assert.equal(zenBtn.hidden, true);
    assert.equal(typoBtn.hidden, true);

    // Re-open, activate BOTH Zen Mode + Popover, then closeDetail() -> everything resets cleanly
    await h.context.openDetail(101, { immediate: true });
    await h.flush();
    zenBtn.dispatchEvent({ type: 'click' });
    typoBtn.dispatchEvent({ type: 'click' });
    assert.equal(h.state.zenMode, true);
    assert.equal(h.state.typoPopoverOpen, true);

    h.context.closeDetail({ immediate: true });
    assert.equal(modal.hidden, true);
    assert.equal(h.state.zenMode, false);
    assert.equal(h.state.typoPopoverOpen, false);
    assert.equal(popover.hidden, true);
    assert.equal(modal.classList.contains('is-zen-mode'), false);
    assert.equal(modal.getAttribute('data-zen'), null);
    assert.equal(zenBtn.hidden, true);
    assert.equal(typoBtn.hidden, true);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

/* ---------- 4. Typography preferences persistence, reload restore, and fallback resilience ---------- */

test('Typography preferences update DOM attributes, persist to localStorage, restore on reload, and recover from corrupted/throwing storage', async () => {
  const sampleNote = {
    id: 202,
    title: 'Typography Test Note',
    content: 'Readable technical prose for typography tests.',
    reading_meta: { char_count: 41, word_count: 6, estimated_minutes: 1 },
    authorId: 1,
    authorUsername: 'ada',
    tags: ['UI'],
    likeCount: 0,
    liked: false,
    commentCount: 0,
    bookmarkCount: 0,
    bookmarked: false,
    bookmarkedFolderIds: [],
    images: [],
    createdAt: '2026-10-02T12:00:00Z',
  };

  // 1) Normal selection & persistence across all combinations
  const h1 = createF16Harness({ notes: [sampleNote] });
  try {
    await h1.flush();
    await h1.context.openDetail(202, { immediate: true });
    await h1.flush();

    const modal = h1.document.getElementById('detail-modal');
    const article = h1.document.getElementById('detail-article');
    assert.equal(modal.getAttribute('data-font-size'), 'md');
    assert.equal(modal.getAttribute('data-line-height'), 'normal');
    assert.equal(article.getAttribute('data-font-size'), 'md');
    assert.equal(article.getAttribute('data-line-height'), 'normal');

    for (const sz of ['sm', 'md', 'lg']) {
      h1.document.getElementById(`typo-size-${sz}`).dispatchEvent({ type: 'click' });
      assert.equal(modal.getAttribute('data-font-size'), sz);
      assert.equal(article.getAttribute('data-font-size'), sz);
      assert.equal(h1.document.getElementById(`typo-size-${sz}`).getAttribute('aria-pressed'), 'true');
    }

    for (const lh of ['compact', 'normal', 'relaxed']) {
      h1.document.getElementById(`typo-leading-${lh}`).dispatchEvent({ type: 'click' });
      assert.equal(modal.getAttribute('data-line-height'), lh);
      assert.equal(article.getAttribute('data-line-height'), lh);
      assert.equal(h1.document.getElementById(`typo-leading-${lh}`).getAttribute('aria-pressed'), 'true');
    }

    const savedRaw = h1.storageMap.get('blacknote_reading_typography_v1');
    assert.ok(savedRaw, 'preferences must be saved under blacknote_reading_typography_v1');
    assert.deepEqual(JSON.parse(savedRaw), { fontSize: 'lg', lineHeight: 'relaxed' });

    // 2) Reload into a fresh VM harness with saved localStorage
    const h2 = createF16Harness({
      initialStorage: { blacknote_reading_typography_v1: savedRaw },
      notes: [sampleNote],
    });
    try {
      await h2.flush();
      assert.deepEqual({ ...h2.state.readingTypography }, { fontSize: 'lg', lineHeight: 'relaxed' });
      assert.equal(h2.document.getElementById('detail-modal').getAttribute('data-font-size'), 'lg');
      assert.equal(h2.document.getElementById('detail-modal').getAttribute('data-line-height'), 'relaxed');
      assert.equal(h2.document.getElementById('detail-article').getAttribute('data-font-size'), 'lg');
      assert.equal(h2.document.getElementById('detail-article').getAttribute('data-line-height'), 'relaxed');
      assert.equal(h2.document.getElementById('typo-size-lg').getAttribute('aria-pressed'), 'true');
      assert.equal(h2.document.getElementById('typo-leading-relaxed').getAttribute('aria-pressed'), 'true');
      assert.equal(h2.unhandledErrors.length, 0);
    } finally {
      h2.cleanup();
    }

    // 3) Corrupted JSON & invalid values fallback
    const hCorrupt = createF16Harness({
      initialStorage: { blacknote_reading_typography_v1: '{not-valid-json' },
      notes: [sampleNote],
    });
    try {
      await hCorrupt.flush();
      assert.deepEqual({ ...hCorrupt.state.readingTypography }, { fontSize: 'md', lineHeight: 'normal' });
      assert.equal(hCorrupt.document.getElementById('detail-modal').getAttribute('data-font-size'), 'md');
      assert.equal(hCorrupt.document.getElementById('detail-modal').getAttribute('data-line-height'), 'normal');
      assert.equal(hCorrupt.unhandledErrors.length, 0);
    } finally {
      hCorrupt.cleanup();
    }

    const hInvalidEnum = createF16Harness({
      initialStorage: { blacknote_reading_typography_v1: JSON.stringify({ fontSize: 'xxl', lineHeight: 'ultra' }) },
      notes: [sampleNote],
    });
    try {
      await hInvalidEnum.flush();
      assert.deepEqual({ ...hInvalidEnum.state.readingTypography }, { fontSize: 'md', lineHeight: 'normal' });
      assert.equal(hInvalidEnum.unhandledErrors.length, 0);
    } finally {
      hInvalidEnum.cleanup();
    }

    // 4) Throwing localStorage fallback
    const hThrow = createF16Harness({ throwingStorage: true, notes: [sampleNote] });
    try {
      await hThrow.flush();
      assert.deepEqual({ ...hThrow.state.readingTypography }, { fontSize: 'md', lineHeight: 'normal' });
      hThrow.document.getElementById('typo-size-sm').dispatchEvent({ type: 'click' });
      assert.equal(hThrow.document.getElementById('detail-modal').getAttribute('data-font-size'), 'sm');
      assert.equal(hThrow.unhandledErrors.length, 0);
    } finally {
      hThrow.cleanup();
    }
  } finally {
    h1.cleanup();
  }
});

/* ---------- 5. Sticky reading progress bar rendering & live scroll updates ---------- */

test('Sticky reading progress bar displays reading_meta label and updates width & percentage live on scroll and fallback', async () => {
  const noteWithMeta = {
    id: 303,
    title: 'Long Technical Essay',
    content: '长文内容。'.repeat(250),
    reading_meta: { char_count: 1500, word_count: 1240, estimated_minutes: 5 },
    authorId: 1,
    authorUsername: 'knuth',
    tags: ['算法'],
    likeCount: 10,
    liked: false,
    commentCount: 0,
    bookmarkCount: 0,
    bookmarked: false,
    bookmarkedFolderIds: [],
    images: [],
    createdAt: '2026-10-03T12:00:00Z',
  };
  const noteWithoutMeta = {
    id: 304,
    title: 'Fallback Note',
    content: '测试回退计算能力',
    authorId: 1,
    authorUsername: 'knuth',
    tags: ['算法'],
    likeCount: 0,
    liked: false,
    commentCount: 0,
    bookmarkCount: 0,
    bookmarked: false,
    bookmarkedFolderIds: [],
    images: [],
    createdAt: '2026-10-03T12:05:00Z',
  };

  const h = createF16Harness({ notes: [noteWithMeta, noteWithoutMeta] });
  try {
    await h.flush();
    const progressEl = h.document.getElementById('detail-reading-progress');
    const barEl = h.document.getElementById('detail-reading-progress-bar');
    const labelEl = h.document.getElementById('detail-reading-time-label');
    const pctEl = h.document.getElementById('detail-reading-progress-pct');
    const detailScroll = h.document.getElementById('detail-scroll');

    assert.equal(progressEl.hidden, true);

    // Open note with reading_meta
    detailScroll.scrollHeight = 2000;
    detailScroll.clientHeight = 500;
    detailScroll.scrollTop = 0;
    await h.context.openDetail(303, { immediate: true });
    await h.flush();

    assert.equal(progressEl.hidden, false);
    assert.equal(labelEl.textContent, '预计阅读 5 分钟 · 1,240 字');
    assert.equal(barEl.style.width, '0%');
    assert.equal(pctEl.textContent, '0%');

    // Scroll halfway (750 / 1500 = 50%)
    detailScroll.scrollTop = 750;
    detailScroll.dispatchEvent({ type: 'scroll' });
    assert.equal(barEl.style.width, '50%');
    assert.equal(pctEl.textContent, '50%');

    // Scroll to bottom (1500 / 1500 = 100%)
    detailScroll.scrollTop = 1500;
    detailScroll.dispatchEvent({ type: 'scroll' });
    assert.equal(barEl.style.width, '100%');
    assert.equal(pctEl.textContent, '100%');

    // Resize recalculates progress cleanly
    detailScroll.scrollTop = 300;
    detailScroll.scrollHeight = 1500;
    detailScroll.clientHeight = 500;
    h.window.dispatchResize();
    assert.equal(barEl.style.width, '30%');
    assert.equal(pctEl.textContent, '30%');

    // Fallback when reading_meta is absent
    await h.context.openDetail(304, { immediate: true });
    await h.flush();
    assert.equal(labelEl.textContent, '预计阅读 1 分钟 · 8 字');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

/* ---------- 6. Strict monochrome grayscale CSS audit, reduced-motion, and HTML/CSS contracts ---------- */

test('Strict monochrome grayscale #hex audit (bad_hex === []), prefers-reduced-motion, sticky progress, typography vars, and 390x844 mobile overflow rules', () => {
  // Strict monochrome grayscale hex check across entire public/styles.css
  const hexMatches = stylesCss.match(/#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g) || [];
  const badHex = [];
  for (const hex of hexMatches) {
    const raw = hex.slice(1);
    let r;
    let g;
    let b;
    if (raw.length === 3 || raw.length === 4) {
      r = raw[0].toLowerCase();
      g = raw[1].toLowerCase();
      b = raw[2].toLowerCase();
    } else {
      r = raw.slice(0, 2).toLowerCase();
      g = raw.slice(2, 4).toLowerCase();
      b = raw.slice(4, 6).toLowerCase();
    }
    if (!(r === g && g === b)) {
      badHex.push(hex);
    }
  }
  assert.deepEqual(badHex, [], `Non-grayscale hex literals found: ${badHex.join(', ')}`);

  // Sticky reading progress bar positioned at top of #detail-scroll
  assert.match(htmlSource, /id="detail-scroll"[\s\S]{0,300}class="detail-reading-progress"/);
  assert.match(stylesCss, /\.detail-reading-progress\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;[^}]*z-index:\s*12;/s);

  // Typography CSS custom properties and exact sizes/line-heights
  assert.match(stylesCss, /data-font-size="sm"[\s\S]*?--reader-font-size:\s*14px/);
  assert.match(stylesCss, /data-font-size="md"[\s\S]*?--reader-font-size:\s*15\.5px/);
  assert.match(stylesCss, /data-font-size="lg"[\s\S]*?--reader-font-size:\s*17\.5px/);
  assert.match(stylesCss, /data-line-height="compact"[\s\S]*?--reader-line-height:\s*1\.58/);
  assert.match(stylesCss, /data-line-height="normal"[\s\S]*?--reader-line-height:\s*1\.78/);
  assert.match(stylesCss, /data-line-height="relaxed"[\s\S]*?--reader-line-height:\s*2\.02/);
  assert.match(stylesCss, /#detail-body\s*\{[^}]*font-size:\s*var\(--reader-font-size[^)]*\);[^}]*line-height:\s*var\(--reader-line-height[^)]*\);/s);

  // Zen Mode hides distracting chrome and centers 780px reading canvas
  assert.match(stylesCss, /#detail-modal\.is-zen-mode\s+#detail-comments-col/);
  assert.match(stylesCss, /#detail-modal\.is-zen-mode\s+\.detail-interaction-bar/);
  assert.match(stylesCss, /#detail-modal\.is-zen-mode\s+#detail-links-section/);
  assert.match(stylesCss, /#detail-modal\.is-zen-mode\s+#detail-community-notes-panel/);
  assert.match(stylesCss, /#detail-modal\.is-zen-mode\s+#detail-article[\s\S]*?max-width:\s*780px;[\s\S]*?margin:\s*0 auto;/s);

  // prefers-reduced-motion covers Zen Mode and progress bar transitions
  const reducedMotionMatch = stylesCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/);
  assert.ok(reducedMotionMatch, '@media (prefers-reduced-motion: reduce) block must exist');
  assert.match(reducedMotionMatch[0], /\.detail-reading-progress-bar/);
  assert.match(reducedMotionMatch[0], /#detail-modal\.is-zen-mode\s+\.detail-panel/);

  // Mobile 390x844 wrapping & bounded popover width
  assert.match(stylesCss, /#detail-modal\s+\.modal-header\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(stylesCss, /#detail-modal\s+\.modal-header-actions\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(stylesCss, /\.detail-typo-popover\s*\{[^}]*max-width:\s*calc\(100%\s*-\s*24px\)/s);
});
