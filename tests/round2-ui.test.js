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
} from '../src/markdown.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

function createMockLocalStorage(initial = {}, { throwOnRead = false, throwOnWrite = false, throwOnRemove = false } = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _store: store,
    getItem(key) {
      if (throwOnRead) throw new Error('localStorage getItem blocked');
      return store.has(String(key)) ? store.get(String(key)) : null;
    },
    setItem(key, value) {
      if (throwOnWrite) throw new Error('localStorage setItem blocked');
      store.set(String(key), String(value));
    },
    removeItem(key) {
      if (throwOnRemove) throw new Error('localStorage removeItem blocked');
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

function parseAttributes(attrString) {
  const attrs = new Map();
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrString)) !== null) {
    attrs.set(match[1], match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function createClassList(el) {
  const getSet = () => new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean));
  const saveSet = (set) => {
    const value = [...set].join(' ');
    if (value) el.setAttribute('class', value);
    else el.removeAttribute('class');
  };
  return {
    add(...names) {
      const set = getSet();
      names.forEach((n) => n && set.add(n));
      saveSet(set);
    },
    remove(...names) {
      const set = getSet();
      names.forEach((n) => set.delete(n));
      saveSet(set);
    },
    contains(name) {
      return getSet().has(name);
    },
    toggle(name, force) {
      const set = getSet();
      const shouldAdd = force === undefined ? !set.has(name) : Boolean(force);
      if (shouldAdd) set.add(name);
      else set.delete(name);
      saveSet(set);
      return shouldAdd;
    },
  };
}

function parseFragmentInto(parent, html, registry) {
  const created = [];
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'line']);
  const stack = [parent];
  const tokenRe = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*?)(\/?)>/gi;
  let match;
  let lastIndex = 0;
  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const textChunk = html.slice(lastIndex, match.index);
      const currentParent = stack[stack.length - 1];
      if (currentParent && currentParent !== parent) {
        currentParent.textContent += textChunk;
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
    if (parentNode === parent) created.push(child);
    if (child.id) registry.register(child.id, child);
    if (!isSelfClosing) stack.push(child);
  }
  return created;
}

function createMockElement(tagName, initialAttrs = {}, registry) {
  const attrs = new Map();
  const listeners = new Map();
  let innerHtml = '';
  let childElements = [];
  let textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    value: '',
    hidden: false,
    disabled: false,
    checked: false,
    scrollTop: 0,
    style: {},
    dataset: {},
    parentElement: null,
    focusCount: 0,
    insertAdjacentHTMLCalls: [],
    _listeners: listeners,
    get id() { return attrs.get('id') || ''; },
    get textContent() { return textContent; },
    set textContent(val) { textContent = String(val ?? ''); },
    get innerHTML() { return innerHtml; },
    set innerHTML(html) {
      const unregisterTree = (node) => {
        if (node.id) registry.unregister(node.id, node);
        for (const c of node.children || []) unregisterTree(c);
      };
      for (const oldChild of childElements) unregisterTree(oldChild);
      innerHtml = String(html ?? '');
      childElements = [];
      parseFragmentInto(el, innerHtml, registry);
    },
    insertAdjacentHTML(position, html) {
      const chunk = String(html ?? '');
      el.insertAdjacentHTMLCalls.push({ position, html: chunk });
      if (position === 'beforeend') {
        innerHtml += chunk;
        parseFragmentInto(el, chunk, registry);
      } else {
        el.innerHTML = chunk + innerHtml;
      }
    },
    get children() { return childElements; },
    _appendParsedChild(child) {
      childElements.push(child);
    },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    hasAttribute(name) { return attrs.has(name); },
    setAttribute(name, val) {
      const str = String(val);
      attrs.set(name, str);
      if (name === 'hidden') el.hidden = true;
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[key] = str;
      }
    },
    removeAttribute(name) {
      attrs.delete(name);
      if (name === 'hidden') el.hidden = false;
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete el.dataset[key];
      }
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        key: '',
        target: el,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        _stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; },
        ...event,
      };
      let current = el;
      while (current) {
        const handlers = current._listeners.get(evt.type) || [];
        for (const handler of handlers) handler.call(current, evt);
        if (evt._stopped) break;
        current = current.parentElement;
      }
      if (!evt._stopped && evt.type === 'click') {
        registry.dispatchDocumentClick(evt);
      }
      return evt;
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() {
      el.focusCount += 1;
      el.dispatchEvent({ type: 'focus', target: el });
    },
    matches(selector) {
      const parts = selector.match(/(?:\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\]|[a-zA-Z][a-zA-Z0-9-]*)/g) || [];
      if (!parts.length) return false;
      return parts.every((part) => {
        if (part.startsWith('.')) return el.classList.contains(part.slice(1));
        if (part.startsWith('#')) return el.id === part.slice(1);
        if (part.startsWith('[')) {
          const m = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(part);
          if (!m) return false;
          if (!el.hasAttribute(m[1])) return false;
          return m[2] === undefined ? true : el.getAttribute(m[1]) === m[2];
        }
        return el.tagName.toLowerCase() === part.toLowerCase();
      });
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (child.matches(selector)) results.push(child);
          walk(child);
        }
      };
      walk(el);
      return results;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    appendChild(child) {
      child.parentElement = el;
      childElements.push(child);
      if (child.id) registry.register(child.id, child);
      return child;
    },
    remove() {
      if (el.parentElement) {
        const siblings = el.parentElement.children;
        const idx = siblings.indexOf(el);
        if (idx !== -1) siblings.splice(idx, 1);
      }
    },
  };
  el.classList = createClassList(el);
  for (const [k, v] of Object.entries(initialAttrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createAppHarness(fetchHandler, { localStorage = createMockLocalStorage(), innerWidth = 1280 } = {}) {
  const elementsById = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const fetchCalls = [];
  const unhandledErrors = [];
  const timers = new Set();

  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const registry = {
    register(id, el) { elementsById.set(id, el); },
    unregister(id, el) {
      if (elementsById.get(id) === el) elementsById.delete(id);
    },
    dispatchDocumentClick(evt) {
      const handlers = documentListeners.get('click') || [];
      for (const handler of handlers) handler(evt);
    },
  };

  // Parse public/index.html preserving parentElement nesting so .closest('.search-wrap') works!
  const root = createMockElement('div', { id: '__root__' }, registry);
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'line']);
  const stack = [root];
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*?)(\/?)>/gi;
  let match;
  let lastIndex = 0;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    if (match.index > lastIndex) {
      const textChunk = htmlSource.slice(lastIndex, match.index);
      const currentParent = stack[stack.length - 1];
      if (currentParent && currentParent !== root) {
        currentParent.textContent += textChunk;
      }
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
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return createMockElement(tag, {}, registry); },
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(handler);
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
      for (const handler of handlers) handler(evt);
      return evt;
    },
    execCommand() { return true; },
  };

  const windowObj = {
    innerWidth,
    scrollTo() {},
    addEventListener(type, handler) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(handler);
    },
    localStorage,
  };

  const trackedSetTimeout = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    timers.delete(id);
    clearTimeout(id);
  };

  const fetchMock = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method || 'GET',
      body: options.body || null,
    };
    fetchCalls.push(call);
    return fetchHandler(call.url, call);
  };

  const scriptSource = appSource.replace(
    /import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?/,
    ''
  );
  const context = vm.createContext({
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    document,
    window: windowObj,
    localStorage,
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
    JSON,
    Boolean,
    Promise,
    encodeURIComponent,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    console,
  });

  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  async function flush(ticks = 6) {
    for (let i = 0; i < ticks; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function cleanup() {
    for (const id of timers) clearTimeout(id);
    timers.clear();
    process.removeListener('unhandledRejection', onUnhandled);
    assert.deepEqual(unhandledErrors, [], `unexpected unhandled rejections: ${unhandledErrors.join('; ')}`);
  }

  return {
    document,
    window: windowObj,
    localStorage,
    fetchCalls,
    flush,
    cleanup,
  };
}

function makeNote(id, overrides = {}) {
  return {
    id,
    title: `Note ${id}`,
    content: `Content for note ${id}`,
    summary: `Summary for note ${id}`,
    tags: ['LLM'],
    authorId: 10,
    authorUsername: 'alice',
    createdAt: '2025-05-01T10:00:00.000Z',
    updatedAt: '2025-05-01T10:00:00.000Z',
    likeCount: id,
    liked: false,
    bookmarked: false,
    bookmarkCount: 0,
    commentCount: 0,
    images: [],
    ...overrides,
  };
}

test('Round 2 HTML/CSS contracts: IDs, strict monochrome, responsive wraps, stacked >=640px & compact <640px footer', () => {
  const requiredIds = [
    'feed-discover-btn',
    'feed-following-btn',
    'view-bookmarks-btn',
    'sort-tabs',
    'sort-latest',
    'sort-popular',
    'tag-bar',
    'search-input',
    'search-dropdown',
    'search-history-section',
    'search-history-clear',
    'search-history-list',
    'hot-tags-section',
    'hot-tags-list',
    'feed-pagination',
    'load-more-btn',
    'feed-end-hint',
    'detail-author',
    'profile-modal',
    'profile-close-btn',
    'profile-error',
    'profile-header',
    'profile-avatar',
    'profile-username',
    'profile-submeta',
    'profile-stats',
    'profile-stat-following',
    'profile-stat-followers',
    'profile-stat-likes',
    'profile-follow-btn',
    'profile-tab-posts',
    'profile-tab-bookmarks',
    'profile-tab-likes',
    'profile-notes-list',
    'profile-pagination',
    'profile-load-more-btn',
    'profile-end-hint',
  ];
  for (const id of requiredIds) {
    assert.match(htmlSource, new RegExp(`id="${id}"`), `missing id="${id}" in public/index.html`);
  }

  // Strict monochrome palette across every hex literal
  const hexColors = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const hex of hexColors) {
    const clean = hex.slice(1).toLowerCase();
    const isGray = clean.length === 3
      ? clean[0] === clean[1] && clean[1] === clean[2]
      : clean.slice(0, 2) === clean.slice(2, 4) && clean.slice(2, 4) === clean.slice(4, 6);
    assert.equal(isGray, true, `non-monochrome color found in public/styles.css: ${hex}`);
  }

  // Header & filter wrap rules for 390px and 768px
  assert.match(cssSource, /\.user-badge\s*\{[^}]*max-width:\s*140px[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/s);
  assert.match(cssSource, /\.filter-top\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(cssSource, /\.feed-tabs\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(cssSource, /\.sort-tabs\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(cssSource, /\.detail-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.35fr\)\s*minmax\(340px,\s*0\.9fr\)/s);

  // Stacked footer on >=640px, single-row compact footer on <640px
  assert.match(cssSource, /\.note-card-footer\s*\{[^}]*flex-direction:\s*column/s);
  const mobileNarrowMatch = cssSource.match(/@media\s*\(max-width:\s*639px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mobileNarrowMatch, 'missing @media (max-width: 639px)');
  assert.match(mobileNarrowMatch[1], /\.note-card\s+\.note-card-footer\s*\{[^}]*flex-direction:\s*row/s);
  assert.match(mobileNarrowMatch[1], /\.note-card\s+\.card-author-btn/);
});

test('Feed switch: guest following shows login prompt; logged-in 0 follows shows discover prompt; follows shows notes', async () => {
  let authed = false;
  let followingCount = 0;
  let followingNotes = [];

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') {
      return jsonResponse({ authenticated: authed, user: authed ? { id: 1, username: 'alice' } : null });
    }
    if (url === '/api/tags') {
      return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [], hotTags: [] });
    }
    if (url.startsWith('/api/notes?')) {
      const u = new URL(url, 'http://localhost');
      if (u.searchParams.get('feed') === 'following') {
        if (!authed) return jsonResponse({ error: '请先登录后再查看关注动态' }, 401);
        return jsonResponse({ notes: followingNotes, total: followingNotes.length, limit: 20, offset: 0, hasMore: false, nextOffset: null, followingCount });
      }
      return jsonResponse({ notes: [makeNote(1)], total: 1, limit: 20, offset: 0, hasMore: false, nextOffset: null });
    }
    if (url === '/api/bookmarks') {
      return jsonResponse({ notes: [], total: 0 });
    }
    if (url === '/api/bookmarks/folders') {
      return jsonResponse({ folders: [], totalBookmarked: 0 });
    }
    if (url === '/api/auth/login') {
      authed = true;
      return jsonResponse({ user: { id: 1, username: 'alice' } });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    assert.equal(h.document.getElementById('feed-discover-btn').getAttribute('aria-pressed'), 'true');
    assert.equal(h.document.getElementById('sort-tabs').hidden, false);

    // Guest clicks 关注 -> inline login prompt, no API call to feed=following, pagination hidden
    h.document.getElementById('feed-following-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('feed-following-btn').getAttribute('aria-pressed'), 'true');
    assert.equal(h.document.getElementById('sort-tabs').hidden, false);
    assert.match(h.document.getElementById('notes-grid').innerHTML, /登录后查看你关注的作者动态/);
    assert.equal(h.document.getElementById('feed-pagination').hidden, true);
    assert.equal(h.fetchCalls.some((c) => c.url.includes('feed=following')), false);

    // Login via the inline button
    h.document.getElementById('following-login-btn').click();
    assert.equal(h.document.getElementById('auth-modal').hidden, false);
    h.document.getElementById('auth-username').value = 'alice';
    h.document.getElementById('auth-password').value = 'secret123';
    h.document.getElementById('auth-form').dispatchEvent({ type: 'submit' });
    await h.flush();

    // Following with 0 follows -> shows discover prompt
    assert.match(h.document.getElementById('notes-grid').innerHTML, /还没有关注任何作者/);
    assert.ok(h.document.getElementById('following-discover-btn'));

    // Click 去发现页看看 -> switches back to discover
    h.document.getElementById('following-discover-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('feed-discover-btn').getAttribute('aria-pressed'), 'true');

    // Now simulate following 1 author with 1 note
    followingCount = 1;
    followingNotes = [makeNote(99, { authorId: 2, authorUsername: 'bob', title: 'Followed Note' })];
    h.document.getElementById('feed-following-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="note-card"]').length, 1);
    assert.match(h.document.getElementById('notes-grid').innerHTML, /Followed Note/);

    // Following with 1 follow but 0 notes
    followingNotes = [];
    h.document.getElementById('sort-popular').click();
    await h.flush();
    assert.match(h.document.getElementById('notes-grid').innerHTML, /关注的作者暂未发布笔记/);

    // Bookmarks hides sort tabs
    h.document.getElementById('view-bookmarks-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('sort-tabs').hidden, true);
    assert.equal(h.document.getElementById('view-bookmarks-btn').getAttribute('aria-pressed'), 'true');
  } finally {
    h.cleanup();
  }
});

test('Smooth Load More: fetches offset=20, deduplicates IDs, appends into existing masonry columns, and shows end hint', async () => {
  const page1 = Array.from({ length: 20 }, (_, i) => makeNote(i + 1));
  const page2 = [makeNote(20), makeNote(21), makeNote(22)]; // note 20 is duplicate

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [], hotTags: [] });
    if (url.startsWith('/api/notes?')) {
      const u = new URL(url, 'http://localhost');
      const offset = Number(u.searchParams.get('offset') || 0);
      if (offset === 0) {
        return jsonResponse({ notes: page1, total: 22, limit: 20, offset: 0, hasMore: true, nextOffset: 20 });
      }
      if (offset === 20) {
        return jsonResponse({ notes: page2, total: 22, limit: 20, offset: 20, hasMore: false, nextOffset: null });
      }
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const grid = h.document.getElementById('notes-grid');
    const colsBefore = grid.querySelectorAll('[data-testid="masonry-col"]');
    assert.equal(colsBefore.length, 4);
    assert.equal(grid.querySelectorAll('[data-testid="note-card"]').length, 20);
    assert.equal(h.document.getElementById('feed-pagination').hidden, false);
    assert.equal(h.document.getElementById('load-more-btn').hidden, false);
    assert.equal(h.document.getElementById('feed-end-hint').hidden, true);

    h.document.getElementById('load-more-btn').click();
    await h.flush();

    assert.ok(h.fetchCalls.some((c) => c.url.includes('offset=20') && c.url.includes('limit=20')));
    const colsAfter = grid.querySelectorAll('[data-testid="masonry-col"]');
    assert.equal(colsAfter.length, 4);
    // Exact same column element references (existing cards/images NOT replaced!)
    for (let i = 0; i < 4; i += 1) {
      assert.strictEqual(colsAfter[i], colsBefore[i], `masonry column ${i} must be preserved on load more`);
    }
    const totalAppends = colsAfter.reduce((sum, col) => sum + col.insertAdjacentHTMLCalls.length, 0);
    assert.equal(totalAppends, 2, 'only 2 unique new notes should be appended (note 20 deduplicated)');
    assert.equal(grid.querySelectorAll('[data-testid="note-card"]').length, 22);
    assert.equal(h.document.getElementById('load-more-btn').hidden, true);
    assert.equal(h.document.getElementById('feed-end-hint').hidden, false);
    assert.match(h.document.getElementById('feed-end-hint').textContent.trim(), /已展示全部内容/);
  } finally {
    h.cleanup();
  }
});

test('Search dropdown: MRU cap 10, dedupe, per-user isolation, clear, localStorage throw fallback, hot tag highlight', async () => {
  const storage = createMockLocalStorage({
    'blacknote_search_history_v1:guest': JSON.stringify(['guest-term']),
    'blacknote_search_history_v1:1': JSON.stringify(['Old1', 'Old2', 'Old3', 'Old4', 'Old5', 'Old6', 'Old7', 'Old8', 'Old9', 'Old10']),
  });
  const hotTags = [
    { name: 'LLM', count: 5, isPreset: true },
    { name: 'CUDA', count: 3, isPreset: false },
  ];

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM', 'CUDA'], tags: hotTags, hotTags });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [makeNote(1)], total: 1, limit: 20, offset: 0, hasMore: false, nextOffset: null });
    return jsonResponse({}, 404);
  }, { localStorage: storage });

  try {
    await h.flush();
    const searchInput = h.document.getElementById('search-input');
    const dropdown = h.document.getElementById('search-dropdown');
    assert.equal(dropdown.hidden, true);

    // Focus opens dropdown with user 1 history (NOT guest history) and hot tags
    searchInput.focus();
    assert.equal(dropdown.hidden, false);
    const items = h.document.getElementById('search-history-list').querySelectorAll('[data-testid="search-history-item"]');
    assert.equal(items.length, 10);
    assert.equal(items[0].dataset.query, 'Old1');
    assert.equal(items.some((el) => el.dataset.query === 'guest-term'), false);

    // Submit duplicate (case-insensitive) -> moves to top MRU, still capped at 10
    searchInput.value = 'old5';
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await h.flush();
    assert.equal(dropdown.hidden, true);
    const savedAfterDedupe = JSON.parse(storage.getItem('blacknote_search_history_v1:1'));
    assert.equal(savedAfterDedupe.length, 10);
    assert.equal(savedAfterDedupe[0], 'old5');

    // Submit new term -> caps at 10, drops Old10
    searchInput.value = 'Transformer';
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await h.flush();
    const savedAfterNew = JSON.parse(storage.getItem('blacknote_search_history_v1:1'));
    assert.equal(savedAfterNew.length, 10);
    assert.equal(savedAfterNew[0], 'Transformer');
    assert.equal(savedAfterNew.includes('Old10'), false);

    // Click history item fills input, searches, closes dropdown
    searchInput.focus();
    assert.equal(dropdown.hidden, false);
    const historyBtns = h.document.getElementById('search-history-list').querySelectorAll('[data-testid="search-history-item"]');
    historyBtns[1].click();
    await h.flush();
    assert.equal(searchInput.value, 'old5');
    assert.equal(dropdown.hidden, true);
    assert.ok(h.fetchCalls.some((c) => c.url.includes('q=old5')));

    // Hot tag click highlights BOTH dropdown chip and #tag-bar chip
    searchInput.focus();
    const hotBtns = h.document.getElementById('hot-tags-list').querySelectorAll('[data-testid="hot-tag-item"]');
    assert.equal(hotBtns.length, 2);
    hotBtns[1].click(); // CUDA
    await h.flush();
    assert.equal(dropdown.hidden, true);
    assert.ok(h.fetchCalls.some((c) => c.url.includes('tag=CUDA')));
    const tagBarCuda = h.document.getElementById('tag-bar').querySelector('[data-tag="CUDA"]');
    assert.ok(tagBarCuda.classList.contains('is-active'));
    searchInput.focus();
    const hotCuda = h.document.getElementById('hot-tags-list').querySelector('[data-tag="CUDA"]');
    assert.ok(hotCuda.classList.contains('is-active'));

    // Clear history wipes ONLY current user's history
    h.document.getElementById('search-history-clear').click();
    assert.equal(h.document.getElementById('search-history-section').hidden, true);
    assert.equal(storage.getItem('blacknote_search_history_v1:1'), null);
    assert.equal(storage.getItem('blacknote_search_history_v1:guest'), JSON.stringify(['guest-term']));

    // Escape closes dropdown when open
    assert.equal(dropdown.hidden, false);
    h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(dropdown.hidden, true);
  } finally {
    h.cleanup();
  }

  // Verify graceful operation when localStorage throws
  const brokenStorage = createMockLocalStorage({}, { throwOnRead: true, throwOnWrite: true, throwOnRemove: true });
  const h2 = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [], hotTags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0, limit: 20, offset: 0, hasMore: false, nextOffset: null });
    return jsonResponse({}, 404);
  }, { localStorage: brokenStorage });

  try {
    await h2.flush();
    const input = h2.document.getElementById('search-input');
    input.value = 'KV-Cache';
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await h2.flush();
    input.focus();
    const memItems = h2.document.getElementById('search-history-list').querySelectorAll('[data-testid="search-history-item"]');
    assert.equal(memItems.length, 1);
    assert.equal(memItems[0].dataset.query, 'KV-Cache');
  } finally {
    h2.cleanup();
  }
});

test('Author Profile Modal: open from card/detail, static stats, tab privacy, follow/unfollow, Escape priority, block /', async () => {
  let authed = true;
  let isFollowingBob = false;
  let bobFollowers = 7;

  const h = createAppHarness(async (url, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: authed, user: authed ? { id: 1, username: 'alice' } : null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [], hotTags: [] });
    if (url.startsWith('/api/notes?')) {
      return jsonResponse({
        notes: [
          makeNote(1, { authorId: 2, authorUsername: 'bob', title: 'Bob Post' }),
          makeNote(2, { authorId: 1, authorUsername: 'alice', title: 'Alice Post' }),
        ],
        total: 2,
        limit: 20,
        offset: 0,
        hasMore: false,
        nextOffset: null,
      });
    }
    if (url === '/api/notes/1') return jsonResponse({ note: makeNote(1, { authorId: 2, authorUsername: 'bob', title: 'Bob Post' }) });
    if (url === '/api/notes/1/comments') return jsonResponse({ comments: [], commentCount: 0 });
    if (url.startsWith('/api/users/2/profile')) {
      const u = new URL(url, 'http://localhost');
      const tab = u.searchParams.get('tab') || 'posts';
      return jsonResponse({
        profile: {
          id: 2,
          username: 'bob',
          createdAt: '2025-03-15T08:00:00.000Z',
          bio: null,
          isSelf: false,
          isFollowing: isFollowingBob,
          stats: { followingCount: 3, followerCount: bobFollowers, likeReceivedCount: 12, postCount: 1, likeGivenCount: 4, bookmarkCount: 0 },
        },
        tab,
        notes: tab === 'posts' ? [makeNote(1, { authorId: 2, authorUsername: 'bob', title: 'Bob Post' })] : [],
        total: tab === 'posts' ? 1 : 0,
        limit: 20,
        offset: 0,
        hasMore: false,
        nextOffset: null,
      });
    }
    if (url.startsWith('/api/users/1/profile')) {
      const u = new URL(url, 'http://localhost');
      const tab = u.searchParams.get('tab') || 'posts';
      return jsonResponse({
        profile: {
          id: 1,
          username: 'alice',
          createdAt: '2025-01-01T00:00:00.000Z',
          bio: null,
          isSelf: true,
          isFollowing: false,
          stats: { followingCount: 1, followerCount: 5, likeReceivedCount: 9, postCount: 1, likeGivenCount: 2, bookmarkCount: 3 },
        },
        tab,
        notes: [],
        total: 0,
        limit: 20,
        offset: 0,
        hasMore: false,
        nextOffset: null,
      });
    }
    if (url === '/api/users/2/follow' && call.method === 'POST') {
      if (!authed) return jsonResponse({ error: '请先登录' }, 401);
      isFollowingBob = true;
      bobFollowers += 1;
      return jsonResponse({ ok: true, userId: 2, isFollowing: true, followerCount: bobFollowers, followingCount: 3, actorFollowingCount: 1 });
    }
    if (url === '/api/users/2/follow' && call.method === 'DELETE') {
      isFollowingBob = false;
      bobFollowers -= 1;
      return jsonResponse({ ok: true, userId: 2, isFollowing: false, followerCount: bobFollowers, followingCount: 3, actorFollowingCount: 0 });
    }
    if (url === '/api/auth/logout') {
      authed = false;
      return jsonResponse({ ok: true });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const authorBtns = h.document.getElementById('notes-grid').querySelectorAll('[data-testid="card-author-btn"]');
    assert.equal(authorBtns.length, 2);

    // Clicking card @bob opens profile modal WITHOUT opening detail modal
    authorBtns[0].click();
    await h.flush();
    assert.equal(h.document.getElementById('profile-modal').hidden, false);
    assert.equal(h.document.getElementById('detail-modal').hidden, true);
    assert.equal(h.document.getElementById('profile-avatar').textContent, 'B');
    assert.equal(h.document.getElementById('profile-username').textContent, '@bob');
    assert.equal(h.document.getElementById('profile-submeta').textContent, '加入于 2025-03-15');
    assert.equal(h.document.getElementById('profile-stat-following').textContent, '3');
    assert.equal(h.document.getElementById('profile-stat-followers').textContent, '7');
    assert.equal(h.document.getElementById('profile-stat-likes').textContent, '12');
    assert.equal(h.document.getElementById('profile-tab-bookmarks').hidden, true, 'bookmarks tab must be hidden on other user profile');

    // Follow toggle POST -> 已关注 & count 8
    const followBtn = h.document.getElementById('profile-follow-btn');
    assert.equal(followBtn.hidden, false);
    assert.equal(followBtn.textContent, '关注');
    followBtn.click();
    await h.flush();
    assert.equal(followBtn.textContent, '已关注');
    assert.equal(followBtn.classList.contains('is-following'), true);
    assert.equal(h.document.getElementById('profile-stat-followers').textContent, '8');

    // Unfollow toggle DELETE -> 关注 & count 7
    followBtn.click();
    await h.flush();
    assert.equal(followBtn.textContent, '关注');
    assert.equal(h.document.getElementById('profile-stat-followers').textContent, '7');

    // While profile-modal is open, '/' shortcut is blocked
    const searchInput = h.document.getElementById('search-input');
    const beforeFocus = searchInput.focusCount;
    const slashEvt = h.document.dispatchEvent({ type: 'keydown', key: '/' });
    assert.equal(slashEvt.defaultPrevented, false);
    assert.equal(searchInput.focusCount, beforeFocus);

    // Clicking a note inside profile modal opens detail modal
    h.document.getElementById('profile-notes-list').querySelector('[data-testid="profile-note-item"]').click();
    await h.flush();
    assert.equal(h.document.getElementById('profile-modal').hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Clicking #detail-author opens profile-modal OVER detail-modal
    h.document.getElementById('detail-author').click();
    await h.flush();
    assert.equal(h.document.getElementById('profile-modal').hidden, false);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Escape closes profile-modal BEFORE detail-modal
    h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(h.document.getElementById('profile-modal').hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Second Escape closes detail-modal
    h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(h.document.getElementById('detail-modal').hidden, true);

    // Self profile shows 收藏 tab and hides follow button
    authorBtns[1].click();
    await h.flush();
    assert.equal(h.document.getElementById('profile-tab-bookmarks').hidden, false);
    assert.equal(h.document.getElementById('profile-follow-btn').hidden, true);

    // Logout closes profile-modal and clears user state
    h.document.getElementById('logout-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('profile-modal').hidden, true);

    // Guest clicking follow opens auth modal
    h.document.getElementById('notes-grid').querySelectorAll('[data-testid="card-author-btn"]')[0].click();
    await h.flush();
    h.document.getElementById('profile-follow-btn').click();
    assert.equal(h.document.getElementById('profile-modal').hidden, true);
    assert.equal(h.document.getElementById('auth-modal').hidden, false);
  } finally {
    h.cleanup();
  }
});

test('Logout resets following feed, bookmarks, profile modal, pagination, and search history scope', async () => {
  const storage = createMockLocalStorage({
    'blacknote_search_history_v1:1': JSON.stringify(['alice-query']),
    'blacknote_search_history_v1:guest': JSON.stringify(['guest-query']),
  });
  let authed = true;

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: authed, user: authed ? { id: 1, username: 'alice' } : null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [], hotTags: [] });
    if (url.startsWith('/api/notes?')) {
      const u = new URL(url, 'http://localhost');
      if (u.searchParams.get('feed') === 'following') {
        return jsonResponse({ notes: [makeNote(5, { title: 'Private Follow' })], total: 1, limit: 20, offset: 0, hasMore: false, nextOffset: null, followingCount: 1 });
      }
      return jsonResponse({ notes: [makeNote(1, { title: 'Public Discover' })], total: 1, limit: 20, offset: 0, hasMore: false, nextOffset: null });
    }
    if (url === '/api/auth/logout') {
      authed = false;
      return jsonResponse({ ok: true });
    }
    return jsonResponse({}, 404);
  }, { localStorage: storage });

  try {
    await h.flush();
    h.document.getElementById('feed-following-btn').click();
    await h.flush();
    assert.match(h.document.getElementById('notes-grid').innerHTML, /Private Follow/);

    h.document.getElementById('logout-btn').click();
    await h.flush();

    assert.equal(h.document.getElementById('feed-discover-btn').getAttribute('aria-pressed'), 'true');
    assert.equal(h.document.getElementById('feed-following-btn').getAttribute('aria-pressed'), 'false');
    assert.match(h.document.getElementById('notes-grid').innerHTML, /Public Discover/);
    assert.doesNotMatch(h.document.getElementById('notes-grid').innerHTML, /Private Follow/);

    // Search history scope switched to guest
    h.document.getElementById('search-input').focus();
    const items = h.document.getElementById('search-history-list').querySelectorAll('[data-testid="search-history-item"]');
    assert.equal(items.length, 1);
    assert.equal(items[0].dataset.query, 'guest-query');
  } finally {
    h.cleanup();
  }
});
