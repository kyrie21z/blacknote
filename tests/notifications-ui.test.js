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
    scrollIntoViewCalls: [],
    focused: false,
    style: {},
    dataset: {},
    parentElement: null,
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
      const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path', 'circle', 'line']);
      const stack = [el];
      const tokenRe = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*?)(\/?)>/gi;
      let match;
      let lastIndex = 0;
      while ((match = tokenRe.exec(innerHtml)) !== null) {
        if (match.index > lastIndex) {
          const textChunk = innerHtml.slice(lastIndex, match.index);
          const currentParent = stack[stack.length - 1];
          if (currentParent && currentParent !== el) {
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
        const parent = stack[stack.length - 1];
        parent.appendChild(child);
        if (!isSelfClosing) stack.push(child);
      }
    },
    get children() { return childElements; },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    hasAttribute(name) { return attrs.has(name); },
    setAttribute(name, value) {
      const str = String(value);
      attrs.set(name, str);
      if (name === 'id') registry.register(el);
      if (name === 'hidden') el.hidden = true;
      if (name === 'checked') el.checked = true;
      if (name === 'disabled') el.disabled = true;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[camel] = str;
      }
    },
    removeAttribute(name) {
      if (name === 'id' && attrs.has('id')) {
        registry.unregister(attrs.get('id'), el);
      }
      attrs.delete(name);
      if (name === 'hidden') el.hidden = false;
      if (name === 'checked') el.checked = false;
      if (name === 'disabled') el.disabled = false;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete el.dataset[camel];
      }
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    dispatchEvent(event) {
      let stopped = false;
      const evt = {
        type: event.type,
        key: event.key || '',
        target: event.target || el,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        ...event,
      };
      let current = el;
      while (current && !stopped) {
        const handlers = current._listeners ? (current._listeners.get(evt.type) || []) : [];
        for (const handler of handlers) {
          handler.call(current, evt);
        }
        if (evt.bubbles === false) break;
        current = current.parentElement;
      }
      return evt;
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() { el.focused = true; },
    select() {},
    remove() {},
    scrollIntoView(opts) { el.scrollIntoViewCalls.push(opts || {}); },
    appendChild(child) {
      child.parentElement = el;
      childElements.push(child);
      if (child.id) registry.register(child);
      return child;
    },
    matches(selector) {
      if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
      if (selector.startsWith('#')) return el.id === selector.slice(1);
      const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, name, expected] = attrMatch;
        if (!el.hasAttribute(name)) return false;
        return expected === undefined || el.getAttribute(name) === expected;
      }
      return el.tagName.toLowerCase() === selector.toLowerCase();
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches && cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children || []) {
          if (child.matches && child.matches(selector)) results.push(child);
          visit(child);
        }
      };
      visit(el);
      return results;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
  };

  el.classList = createClassList(el);
  for (const [k, v] of Object.entries(initialAttrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createHarness(fetchImpl) {
  const byId = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const fetchCalls = [];
  const unhandledErrors = [];
  const intervals = new Map();
  const clearedIntervals = [];
  let nextIntervalId = 1;
  const activeTimeouts = new Set();

  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const registry = {
    register(el) {
      if (el.id) byId.set(el.id, el);
    },
    unregister(id, el) {
      if (byId.get(id) === el) byId.delete(id);
    },
  };

  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    const attrs = Object.fromEntries(parseAttributes(match[2]));
    const el = createMockElement(match[1], attrs, registry);
    registry.register(el);
  }

  const detailLikeBtn = byId.get('detail-like-btn');
  if (detailLikeBtn) detailLikeBtn.innerHTML = '<span class="like-count">0</span>';
  const detailBookmarkBtn = byId.get('detail-bookmark-btn');
  if (detailBookmarkBtn) detailBookmarkBtn.innerHTML = '<span class="bookmark-count">0</span>';

  const body = createMockElement('body', {}, registry);
  const document = {
    body,
    hidden: false,
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) { return createMockElement(tag, {}, registry); },
    addEventListener(type, handler) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(handler);
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        key: event.key || '',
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
      const handlers = docListeners.get(evt.type) || [];
      for (const h of handlers) h.call(document, evt);
      return evt;
    },
    execCommand() { return true; },
  };

  const windowObj = {
    document,
    scrollTo() {},
    addEventListener(type, handler) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(handler);
    },
    dispatchEvent(event) {
      const handlers = winListeners.get(event.type) || [];
      for (const h of handlers) h.call(windowObj, event);
    },
  };

  const mockSetInterval = (fn, ms) => {
    const id = nextIntervalId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  const mockClearInterval = (id) => {
    clearedIntervals.push(id);
    intervals.delete(id);
  };
  const mockSetTimeout = (fn, ms) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      fn();
    }, ms);
    activeTimeouts.add(id);
    return id;
  };
  const mockClearTimeout = (id) => {
    activeTimeouts.delete(id);
    clearTimeout(id);
  };

  const context = vm.createContext({
    document,
    window: windowObj,
    navigator: {},
    URLSearchParams,
    setTimeout: mockSetTimeout,
    clearTimeout: mockClearTimeout,
    setInterval: mockSetInterval,
    clearInterval: mockClearInterval,
    console,
    fetch: async (url, options = {}) => {
      const call = {
        url: String(url),
        method: String(options.method || 'GET').toUpperCase(),
        body: options.body ? JSON.parse(options.body) : null,
      };
      fetchCalls.push(call);
      return fetchImpl(call.url, options, call);
    },
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
  });

  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );
  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  async function flush() {
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function cleanup() {
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    process.off('unhandledRejection', onUnhandled);
  }

  return {
    document,
    window: windowObj,
    fetchCalls,
    unhandledErrors,
    intervals,
    clearedIntervals,
    flush,
    cleanup,
  };
}

function makeNotif(overrides = {}) {
  return {
    id: 1,
    type: 'note_like',
    actor: { id: 2, username: 'bob' },
    actorCount: 1,
    noteId: 10,
    noteTitle: 'FlashAttention Notes',
    commentId: null,
    commentRootId: null,
    commentExcerpt: '',
    message: 'bob 点赞了你的笔记《FlashAttention Notes》',
    isRead: false,
    createdAt: '2025-03-01T10:00:00.000Z',
    updatedAt: '2025-03-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeNote(overrides = {}) {
  return {
    id: 10,
    title: 'FlashAttention Notes',
    content: 'IO-aware exact attention.',
    summary: 'IO-aware exact attention.',
    tags: ['LLM'],
    authorId: 1,
    authorUsername: 'alice',
    createdAt: '2025-02-01T10:00:00.000Z',
    likeCount: 1,
    liked: false,
    commentCount: 1,
    bookmarkCount: 0,
    bookmarked: false,
    bookmarkedFolderIds: [],
    ...overrides,
  };
}

test('logged out: notification button, dot, and count are hidden and no notification API is called', async () => {
  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    assert.equal(h.unhandledErrors.length, 0);
    assert.equal(h.document.getElementById('open-notifications-btn').hidden, true);
    assert.equal(h.document.getElementById('notif-unread-dot').hidden, true);
    assert.equal(h.document.getElementById('notif-unread-count').hidden, true);
    assert.equal(
      h.fetchCalls.some((c) => c.url.startsWith('/api/notifications')),
      false,
      'must not call notification APIs while logged out'
    );
    assert.equal(h.intervals.size, 0, 'must not start notification polling while logged out');
  } finally {
    h.cleanup();
  }
});

test('logged in badge states: unread=0 hides dot/count & disables read-all; unread=5 shows 5; unread=120 shows 99+', async () => {
  let unread = 0;
  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/notifications/unread-count') return jsonResponse({ unreadCount: unread });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const btn = h.document.getElementById('open-notifications-btn');
    const dot = h.document.getElementById('notif-unread-dot');
    const count = h.document.getElementById('notif-unread-count');
    const readAll = h.document.getElementById('notif-read-all-btn');

    assert.equal(btn.hidden, false);
    assert.equal(dot.hidden, true);
    assert.equal(count.hidden, true);
    assert.equal(readAll.disabled, true);
    assert.equal(h.intervals.size, 1, 'should start 60s polling interval when logged in');
    assert.equal([...h.intervals.values()][0].ms, 60000);

    // Focus refresh -> unread = 5
    unread = 5;
    h.window.dispatchEvent({ type: 'focus' });
    await h.flush();
    assert.equal(dot.hidden, false);
    assert.equal(count.hidden, false);
    assert.equal(count.textContent, '5');
    assert.equal(readAll.disabled, false);

    // Visibility refresh -> unread = 120 -> 99+
    unread = 120;
    h.document.hidden = false;
    h.document.dispatchEvent({ type: 'visibilitychange' });
    await h.flush();
    assert.equal(dot.hidden, false);
    assert.equal(count.hidden, false);
    assert.equal(count.textContent, '99+');
  } finally {
    h.cleanup();
  }
});

test('open modal loads filter=all, renders unread vs read styling, escapes HTML, and switches to unread empty state', async () => {
  const allItems = [
    makeNotif({ id: 1, isRead: false, message: 'bob <script>alert(1)</script> 点赞了你的笔记' }),
    makeNotif({ id: 2, isRead: true, type: 'comment', message: 'charlie 评论了你的笔记', commentExcerpt: '好文章' }),
  ];

  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/notifications/unread-count') return jsonResponse({ unreadCount: 1 });
    if (url.startsWith('/api/notifications?')) {
      const parsed = new URL(url, 'http://localhost');
      const filter = parsed.searchParams.get('filter');
      if (filter === 'unread') {
        return jsonResponse({ notifications: [], total: 0, unreadCount: 0, hasMore: false, limit: 20, offset: 0, filter: 'unread' });
      }
      return jsonResponse({ notifications: allItems, total: 2, unreadCount: 1, hasMore: false, limit: 20, offset: 0, filter: 'all' });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const entryBtn = h.document.getElementById('open-notifications-btn');
    entryBtn.click();
    await h.flush();

    const modal = h.document.getElementById('notifications-modal');
    assert.equal(modal.hidden, false);
    assert.equal(entryBtn.getAttribute('aria-expanded'), 'true');

    const list = h.document.getElementById('notifications-list');
    assert.doesNotMatch(list.innerHTML, /<script>/);
    assert.match(list.innerHTML, /&lt;script&gt;/);

    const rendered = list.querySelectorAll('[data-testid="notif-item"]');
    assert.equal(rendered.length, 2);
    assert.equal(rendered[0].classList.contains('is-unread'), true);
    assert.equal(rendered[1].classList.contains('is-read'), true);
    assert.equal(rendered[0].querySelectorAll('[data-testid="notif-mark-read-btn"]').length, 1);
    assert.equal(rendered[1].querySelectorAll('[data-testid="notif-mark-read-btn"]').length, 0);
    assert.equal(h.document.getElementById('notif-end-hint').hidden, false);
    assert.equal(h.document.getElementById('notif-load-more-btn').hidden, true);

    // Switch to unread tab -> empty state
    h.document.getElementById('notif-filter-unread').click();
    await h.flush();
    assert.equal(h.document.getElementById('notif-filter-unread').getAttribute('aria-selected'), 'true');
    assert.equal(h.document.getElementById('notif-filter-all').getAttribute('aria-selected'), 'false');
    assert.match(list.innerHTML, /暂无未读消息/);
  } finally {
    h.cleanup();
  }
});

test('pagination appends without duplicates and toggles load-more vs end-hint', async () => {
  const page1 = [makeNotif({ id: 101 }), makeNotif({ id: 102 })];
  const page2 = [makeNotif({ id: 102 }), makeNotif({ id: 103 })];

  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/notifications/unread-count') return jsonResponse({ unreadCount: 3 });
    if (url.startsWith('/api/notifications?')) {
      const parsed = new URL(url, 'http://localhost');
      const offset = Number(parsed.searchParams.get('offset') || '0');
      if (offset === 0) {
        return jsonResponse({ notifications: page1, total: 3, unreadCount: 3, hasMore: true, limit: 20, offset: 0, filter: 'all' });
      }
      return jsonResponse({ notifications: page2, total: 3, unreadCount: 3, hasMore: false, limit: 20, offset: 2, filter: 'all' });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.document.getElementById('open-notifications-btn').click();
    await h.flush();

    const loadMoreBtn = h.document.getElementById('notif-load-more-btn');
    const endHint = h.document.getElementById('notif-end-hint');
    assert.equal(loadMoreBtn.hidden, false);
    assert.equal(endHint.hidden, true);
    assert.equal(h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item"]').length, 2);

    loadMoreBtn.click();
    await h.flush();
    const items = h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item"]');
    assert.equal(items.length, 3, 'duplicate id 102 must be deduplicated');
    assert.deepEqual(items.map((el) => el.getAttribute('data-notif-id')), ['101', '102', '103']);
    assert.equal(loadMoreBtn.hidden, true);
    assert.equal(endHint.hidden, false);
  } finally {
    h.cleanup();
  }
});

test('single mark-read and read-all update unread count, list, badge, and unread filter view', async () => {
  let items = [
    makeNotif({ id: 11, isRead: false }),
    makeNotif({ id: 12, isRead: false }),
  ];

  const h = createHarness(async (url, options, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/notifications/unread-count') {
      return jsonResponse({ unreadCount: items.filter((i) => !i.isRead).length });
    }
    if (url.startsWith('/api/notifications?')) {
      const parsed = new URL(url, 'http://localhost');
      const filter = parsed.searchParams.get('filter');
      const filtered = filter === 'unread' ? items.filter((i) => !i.isRead) : items;
      return jsonResponse({
        notifications: filtered.map((i) => ({ ...i })),
        total: filtered.length,
        unreadCount: items.filter((i) => !i.isRead).length,
        hasMore: false,
        limit: 20,
        offset: 0,
        filter,
      });
    }
    if (url === '/api/notifications/11/read' && call.method === 'POST') {
      items = items.map((i) => (i.id === 11 ? { ...i, isRead: true } : i));
      return jsonResponse({ ok: true, id: 11, isRead: true, unreadCount: items.filter((i) => !i.isRead).length });
    }
    if (url === '/api/notifications/read-all' && call.method === 'POST') {
      const updatedCount = items.filter((i) => !i.isRead).length;
      items = items.map((i) => ({ ...i, isRead: true }));
      return jsonResponse({ ok: true, updatedCount, unreadCount: 0 });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.document.getElementById('open-notifications-btn').click();
    await h.flush();

    // Switch to unread filter first
    h.document.getElementById('notif-filter-unread').click();
    await h.flush();
    assert.equal(h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item"]').length, 2);

    // Mark item 11 read -> removed from unread list, badge becomes 1
    h.document.getElementById('notifications-list').querySelector('[data-testid="notif-mark-read-btn"]').click();
    await h.flush();
    const remaining = h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item"]');
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].getAttribute('data-notif-id'), '12');
    assert.equal(h.document.getElementById('notif-unread-count').textContent, '1');

    // Mark all read -> unread list empty, badge hidden, button disabled
    h.document.getElementById('notif-read-all-btn').click();
    await h.flush();
    assert.match(h.document.getElementById('notifications-list').innerHTML, /暂无未读消息/);
    assert.equal(h.document.getElementById('notif-unread-count').hidden, true);
    assert.equal(h.document.getElementById('notif-unread-dot').hidden, true);
    assert.equal(h.document.getElementById('notif-read-all-btn').disabled, true);
  } finally {
    h.cleanup();
  }
});

test('click-to-navigate handles note_like, comment highlight (and missing comment fallback), and follow profile', async () => {
  const sampleNote = makeNote({ id: 10 });
  const notifItems = [
    makeNotif({ id: 21, type: 'note_like', noteId: 10, isRead: false }),
    makeNotif({ id: 22, type: 'comment', noteId: 10, commentId: 77, commentExcerpt: '好笔记', isRead: false }),
    makeNotif({ id: 23, type: 'follow', actor: { id: 2, username: 'bob' }, noteId: null, isRead: false }),
    makeNotif({ id: 24, type: 'reply', noteId: 10, commentId: 999, isRead: false }),
  ];
  const readIds = new Set();

  const h = createHarness(async (url, options, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [sampleNote], total: 1 });
    if (url === '/api/notes/10') return jsonResponse({ note: sampleNote });
    if (url === '/api/notes/10/comments') {
      return jsonResponse({
        commentCount: 1,
        comments: [
          { id: 77, authorUsername: 'bob', content: 'target comment', createdAt: '2025-03-01T10:00:00Z', likeCount: 0, liked: false, canDelete: false, replies: [] },
        ],
      });
    }
    if (url.startsWith('/api/users/2')) {
      return jsonResponse({
        user: { id: 2, username: 'bob', followerCount: 1, followingCount: 0, likeCount: 0, isFollowing: false, isSelf: false },
        notes: [],
        total: 0,
        hasMore: false,
      });
    }
    if (url === '/api/notifications/unread-count') return jsonResponse({ unreadCount: notifItems.length - readIds.size });
    if (url.startsWith('/api/notifications?')) {
      return jsonResponse({ notifications: notifItems.map((i) => ({ ...i, isRead: readIds.has(i.id) })), total: 4, unreadCount: notifItems.length - readIds.size, hasMore: false, limit: 20, offset: 0, filter: 'all' });
    }
    const readMatch = url.match(/^\/api\/notifications\/(\d+)\/read$/);
    if (readMatch && call.method === 'POST') {
      const id = Number(readMatch[1]);
      readIds.add(id);
      return jsonResponse({ ok: true, id, isRead: true, unreadCount: Math.max(0, notifItems.length - readIds.size) });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    // 1. note_like -> opens detail modal & marks read
    h.document.getElementById('open-notifications-btn').click();
    await h.flush();
    let targets = h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item-target"]');
    targets[0].click();
    await h.flush();
    assert.equal(h.document.getElementById('notifications-modal').hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);
    assert.equal(readIds.has(21), true);

    // 2. comment -> opens detail modal, highlights comment 77 & calls scrollIntoView
    h.document.getElementById('open-notifications-btn').click();
    await h.flush();
    targets = h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item-target"]');
    targets[1].click();
    await h.flush();
    assert.equal(h.document.getElementById('detail-modal').hidden, false);
    const commentEl = h.document.getElementById('comments-list').querySelector('[data-comment-id="77"]');
    assert.ok(commentEl, 'comment 77 must be rendered');
    assert.equal(commentEl.classList.contains('is-highlighted'), true);
    assert.equal(commentEl.scrollIntoViewCalls.length, 1);
    assert.equal(readIds.has(22), true);

    // 3. follow -> opens profile modal for actor 2 & marks read
    h.document.getElementById('open-notifications-btn').click();
    await h.flush();
    targets = h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item-target"]');
    targets[2].click();
    await h.flush();
    assert.equal(h.document.getElementById('notifications-modal').hidden, true);
    assert.equal(h.document.getElementById('profile-modal').hidden, false);
    assert.equal(readIds.has(23), true);

    // 4. missing comment 999 -> scrolls detail-comments-col gracefully without throwing
    h.document.getElementById('open-notifications-btn').click();
    await h.flush();
    targets = h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item-target"]');
    targets[3].click();
    await h.flush();
    assert.equal(h.unhandledErrors.length, 0);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);
    assert.equal(h.document.getElementById('detail-comments-col').scrollIntoViewCalls.length, 1);
    assert.equal(readIds.has(24), true);
  } finally {
    h.cleanup();
  }
});

test('Escape closes notifications modal, / shortcut is blocked while open, and logout clears state & stops polling', async () => {
  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/auth/logout') return jsonResponse({ ok: true });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/notifications/unread-count') return jsonResponse({ unreadCount: 3 });
    if (url.startsWith('/api/notifications?')) {
      return jsonResponse({ notifications: [makeNotif({ id: 55 })], total: 1, unreadCount: 3, hasMore: false, limit: 20, offset: 0, filter: 'all' });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const entryBtn = h.document.getElementById('open-notifications-btn');
    const modal = h.document.getElementById('notifications-modal');
    const searchInput = h.document.getElementById('search-input');

    entryBtn.click();
    await h.flush();
    assert.equal(modal.hidden, false);
    assert.equal(h.intervals.size, 1);

    // `/` shortcut must be blocked while notifications modal is open
    searchInput.focused = false;
    h.document.dispatchEvent({ type: 'keydown', key: '/' });
    assert.equal(searchInput.focused, false, '/ shortcut must not focus search while notifications modal is open');

    // Escape closes notifications modal
    h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(modal.hidden, true);
    assert.equal(entryBtn.getAttribute('aria-expanded'), 'false');

    // Re-open, then logout -> clears list, resets count, hides entry button, closes modal, stops poll timer
    entryBtn.click();
    await h.flush();
    assert.equal(modal.hidden, false);

    h.document.getElementById('logout-btn').click();
    await h.flush();
    assert.equal(modal.hidden, true);
    assert.equal(entryBtn.hidden, true);
    assert.equal(h.document.getElementById('notif-unread-dot').hidden, true);
    assert.equal(h.document.getElementById('notif-unread-count').hidden, true);
    assert.equal(h.document.getElementById('notifications-list').querySelectorAll('[data-testid="notif-item"]').length, 0);
    assert.equal(h.intervals.size, 0, 'polling timer must be cleared on logout');
  } finally {
    h.cleanup();
  }
});

test('HTML and CSS structural anchors preserve monochrome design and responsive rules', () => {
  assert.match(htmlSource, /id="open-notifications-btn"/);
  assert.match(htmlSource, /id="notif-unread-dot"/);
  assert.match(htmlSource, /id="notif-unread-count"/);
  assert.match(htmlSource, /id="notifications-modal"/);
  assert.match(htmlSource, /id="notif-filter-all"/);
  assert.match(htmlSource, /id="notif-filter-unread"/);
  assert.match(htmlSource, /id="notif-read-all-btn"/);
  assert.match(htmlSource, /id="notif-load-more-btn"/);
  assert.match(htmlSource, /id="notif-end-hint"/);

  for (const selector of [
    '.notif-entry-btn',
    '.notif-bell-icon',
    '.notif-dot',
    '.notif-count',
    '.notifications-panel',
    '.notifications-toolbar',
    '.notif-tab.is-active',
    '.notif-item.is-unread',
    '.notif-item.is-read',
    '.notif-excerpt',
    '.notif-mark-read-btn',
    '.comment-item.is-highlighted',
  ]) {
    assert.ok(cssSource.includes(selector), `expected CSS rule for ${selector}`);
  }
});
