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
    focus() {},
    select() {},
    remove() {},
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
  const fetchCalls = [];
  const unhandledErrors = [];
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
  if (detailLikeBtn) {
    detailLikeBtn.innerHTML = '<span class="like-count">0</span>';
  }
  const detailBookmarkBtn = byId.get('detail-bookmark-btn');
  if (detailBookmarkBtn) {
    detailBookmarkBtn.innerHTML = '<span class="bookmark-count">0</span>';
  }

  const body = createMockElement('body', {}, registry);
  const document = {
    body,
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

  const context = vm.createContext({
    document,
    window: { scrollTo() {}, document },
    navigator: {},
    URLSearchParams,
    setTimeout,
    clearTimeout,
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
    process.off('unhandledRejection', onUnhandled);
  }

  return { document, fetchCalls, unhandledErrors, flush, cleanup };
}

function createSampleNote(overrides = {}) {
  return {
    id: 10,
    title: 'FlashAttention Notes',
    content: 'IO-aware exact attention.',
    summary: 'IO-aware exact attention.',
    tags: ['LLM', 'Systems'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T10:00:00.000Z',
    likeCount: 5,
    liked: true,
    commentCount: 2,
    bookmarkCount: 3,
    bookmarked: false,
    bookmarkedFolderIds: [],
    ...overrides,
  };
}

test('initial unauthenticated boot does not fetch /api/bookmarks/folders and renders independent like/bookmark controls', async () => {
  const note = createSampleNote({ id: 10, likeCount: 5, liked: true, bookmarkCount: 3, bookmarked: false });
  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [note], total: 1 });
    if (url === '/api/notes/10') return jsonResponse({ note });
    if (url === '/api/notes/10/comments') return jsonResponse({ comments: [], commentCount: 2 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    assert.equal(h.unhandledErrors.length, 0);
    assert.equal(
      h.fetchCalls.some((c) => c.url.startsWith('/api/bookmarks')),
      false,
      'must not call bookmark APIs on unauthenticated initial boot'
    );

    const card = h.document.getElementById('notes-grid').querySelector('[data-testid="note-card"]');
    assert.ok(card, 'note card must render');
    const likeBtn = card.querySelector('[data-testid="card-like-btn"]');
    const bookmarkBtn = card.querySelector('[data-testid="bookmark-btn"]');
    assert.ok(likeBtn, 'card like button must exist');
    assert.ok(bookmarkBtn, 'card bookmark button must exist');
    assert.equal(likeBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(bookmarkBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(bookmarkBtn.getAttribute('data-note-id'), '10');
    const gridHtml = h.document.getElementById('notes-grid').innerHTML;
    assert.match(gridHtml, /class="bookmark-count">3<\/span>/);
    assert.match(gridHtml, /class="like-count">5<\/span>/);

    // Open detail modal and verify independent controls
    card.click();
    await h.flush();
    const detailLike = h.document.getElementById('detail-like-btn');
    const detailBookmark = h.document.getElementById('detail-bookmark-btn');
    const detailFolderBtn = h.document.getElementById('detail-bookmark-folder-btn');
    assert.equal(detailLike.getAttribute('aria-pressed'), 'true');
    assert.equal(detailLike.querySelector('.like-count').textContent, '5');
    assert.equal(detailBookmark.getAttribute('aria-pressed'), 'false');
    assert.equal(detailBookmark.querySelector('.bookmark-count').textContent, '3');
    assert.ok(detailFolderBtn, 'detail-bookmark-folder-btn must exist');
  } finally {
    h.cleanup();
  }
});

test('unauthenticated bookmark button and 我的收藏 button open auth modal without calling bookmark API', async () => {
  const note = createSampleNote({ id: 10 });
  const h = createHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [note], total: 1 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const bookmarkBtn = h.document.getElementById('notes-grid').querySelector('[data-testid="bookmark-btn"]');
    bookmarkBtn.click();
    await h.flush();

    assert.equal(h.document.getElementById('auth-modal').hidden, false, 'auth modal must open');
    assert.match(h.document.getElementById('auth-notice').textContent, /登录/);
    assert.equal(
      h.fetchCalls.some((c) => c.url.includes('/bookmark')),
      false,
      'must not call bookmark API when unauthenticated'
    );

    // Also clicking #view-bookmarks-btn while unauthenticated
    h.document.getElementById('auth-close-btn').click();
    h.document.getElementById('view-bookmarks-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('auth-modal').hidden, false);
    assert.match(h.document.getElementById('auth-notice').textContent, /我的收藏/);
    assert.equal(h.fetchCalls.some((c) => c.url.startsWith('/api/bookmarks')), false);
  } finally {
    h.cleanup();
  }
});

test('authenticated one-click bookmark toggle syncs card and detail, preserves like state, and shows toast', async () => {
  const note = createSampleNote({ id: 10, likeCount: 5, liked: true, bookmarkCount: 3, bookmarked: false, bookmarkedFolderIds: [] });
  let bookmarked = false;
  let bookmarkCount = 3;

  const h = createHarness(async (url, options, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [note], total: 1 });
    if (url === '/api/notes/10') return jsonResponse({ note: { ...note, bookmarked, bookmarkCount, bookmarkedFolderIds: bookmarked ? [1] : [] } });
    if (url === '/api/notes/10/comments') return jsonResponse({ comments: [], commentCount: 2 });
    if (url === '/api/notes/10/bookmark' && call.method === 'POST') {
      bookmarked = !bookmarked;
      bookmarkCount += bookmarked ? 1 : -1;
      return jsonResponse({
        noteId: 10,
        bookmarked,
        bookmarkCount,
        folderIds: bookmarked ? [1] : [],
      });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const card = h.document.getElementById('notes-grid').querySelector('[data-testid="note-card"]');
    card.click();
    await h.flush();
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Toggle bookmark from detail button
    h.document.getElementById('detail-bookmark-btn').click();
    await h.flush();

    const detailBookmark = h.document.getElementById('detail-bookmark-btn');
    const detailLike = h.document.getElementById('detail-like-btn');
    const cardBookmark = card.querySelector('[data-testid="bookmark-btn"]');
    const cardLike = card.querySelector('[data-testid="card-like-btn"]');

    assert.equal(detailBookmark.getAttribute('aria-pressed'), 'true');
    assert.equal(detailBookmark.classList.contains('is-bookmarked'), true);
    assert.equal(detailBookmark.querySelector('.bookmark-count').textContent, '4');
    assert.equal(cardBookmark.getAttribute('aria-pressed'), 'true');
    assert.equal(cardBookmark.classList.contains('is-bookmarked'), true);
    assert.equal(cardBookmark.querySelector('.bookmark-count').textContent, '4');

    // Likes must be completely untouched
    assert.equal(detailLike.getAttribute('aria-pressed'), 'true');
    assert.equal(detailLike.querySelector('.like-count').textContent, '5');
    assert.equal(cardLike.getAttribute('aria-pressed'), 'true');
    assert.equal(cardLike.querySelector('.like-count').textContent, '5');

    // Toast should be shown with action
    const toast = h.document.getElementById('bookmark-toast');
    assert.equal(toast.hidden, false);
    assert.match(h.document.getElementById('bookmark-toast-text').textContent, /已收藏到/);
    assert.equal(h.document.getElementById('bookmark-toast-action').hidden, false);

    // Toggle off from card
    cardBookmark.click();
    await h.flush();
    assert.equal(detailBookmark.getAttribute('aria-pressed'), 'false');
    assert.equal(detailBookmark.querySelector('.bookmark-count').textContent, '3');
    assert.equal(cardBookmark.getAttribute('aria-pressed'), 'false');
    assert.equal(cardBookmark.querySelector('.bookmark-count').textContent, '3');
    assert.match(h.document.getElementById('bookmark-toast-text').textContent, /已取消收藏/);
  } finally {
    h.cleanup();
  }
});

test('bookmark modal loads folders, pre-checks assigned folders, creates new folder (auto-selected), saves, and Escape closes modal cleanly over detail', async () => {
  const note = createSampleNote({ id: 10, bookmarked: true, bookmarkCount: 2, bookmarkedFolderIds: [1] });
  let folders = [
    { id: 1, name: '默认收藏', isDefault: true, noteCount: 1, createdAt: '2025-02-01T00:00:00Z' },
    { id: 2, name: 'Papers', isDefault: false, noteCount: 0, createdAt: '2025-02-01T00:00:00Z' },
  ];
  let savedPayload = null;

  const h = createHarness(async (url, options, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [note], total: 1 });
    if (url === '/api/notes/10') return jsonResponse({ note });
    if (url === '/api/notes/10/comments') return jsonResponse({ comments: [], commentCount: 2 });
    if (url === '/api/bookmarks/folders' && call.method === 'GET') {
      return jsonResponse({ folders, totalBookmarked: 1 });
    }
    if (url === '/api/bookmarks/folders' && call.method === 'POST') {
      const created = { id: 3, name: call.body.name, isDefault: false, noteCount: 0, createdAt: '2025-02-02T00:00:00Z' };
      folders = [...folders, created];
      return jsonResponse({ folder: created }, 201);
    }
    if (url === '/api/notes/10/bookmark' && call.method === 'POST') {
      savedPayload = call.body;
      return jsonResponse({
        noteId: 10,
        bookmarked: call.body.folderIds.length > 0,
        bookmarkCount: call.body.folderIds.length > 0 ? 2 : 1,
        folderIds: call.body.folderIds,
      });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    // Open detail modal first
    h.document.getElementById('notes-grid').querySelector('[data-testid="note-card"]').click();
    await h.flush();
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Open bookmark modal from detail
    h.document.getElementById('detail-bookmark-folder-btn').click();
    await h.flush();

    const modal = h.document.getElementById('bookmark-modal');
    assert.equal(modal.hidden, false);
    const options = h.document.getElementById('bookmark-folder-list').querySelectorAll('[data-testid="bookmark-folder-option"]');
    assert.equal(options.length, 2);
    const firstCheckbox = options[0].querySelector('input');
    const secondCheckbox = options[1].querySelector('input');
    assert.equal(firstCheckbox.checked, true, 'default folder should be pre-checked');
    assert.equal(secondCheckbox.checked, false);

    // Escape closes bookmark-modal first while keeping detail-modal open
    h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(modal.hidden, true, 'Escape should close bookmark modal');
    assert.equal(h.document.getElementById('detail-modal').hidden, false, 'detail modal must stay open underneath');

    // Re-open, create new custom folder inline (auto-selected), and save
    h.document.getElementById('detail-bookmark-folder-btn').click();
    await h.flush();
    h.document.getElementById('bookmark-new-folder-input').value = 'CUDA Kernels';
    h.document.getElementById('bookmark-new-folder-form').dispatchEvent({ type: 'submit' });
    await h.flush();

    const updatedOptions = h.document.getElementById('bookmark-folder-list').querySelectorAll('[data-testid="bookmark-folder-option"]');
    assert.equal(updatedOptions.length, 3);
    assert.equal(updatedOptions[2].querySelector('input').checked, true, 'newly created folder must be auto-selected');

    h.document.getElementById('bookmark-modal-save').click();
    await h.flush();

    assert.deepEqual(savedPayload, { folderIds: [1, 3] });
    assert.equal(modal.hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);
    assert.equal(h.document.getElementById('detail-bookmark-btn').getAttribute('aria-pressed'), 'true');
  } finally {
    h.cleanup();
  }
});

test('opening bookmark modal hides visible bookmark toast across card and detail triggers', async () => {
  const note = createSampleNote({ id: 10, bookmarked: false, bookmarkCount: 1, bookmarkedFolderIds: [] });
  let bookmarked = false;
  let bookmarkCount = 1;
  const folders = [
    { id: 1, name: '默认收藏', isDefault: true, noteCount: 0, createdAt: '2025-02-01T00:00:00Z' },
  ];

  const h = createHarness(async (url, options, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [note], total: 1 });
    if (url === '/api/notes/10') return jsonResponse({ note: { ...note, bookmarked, bookmarkCount, bookmarkedFolderIds: bookmarked ? [1] : [] } });
    if (url === '/api/notes/10/comments') return jsonResponse({ comments: [], commentCount: 2 });
    if (url === '/api/bookmarks/folders' && call.method === 'GET') {
      return jsonResponse({ folders, totalBookmarked: bookmarked ? 1 : 0 });
    }
    if (url === '/api/notes/10/bookmark' && call.method === 'POST') {
      bookmarked = !bookmarked;
      bookmarkCount += bookmarked ? 1 : -1;
      return jsonResponse({
        noteId: 10,
        bookmarked,
        bookmarkCount,
        folderIds: bookmarked ? [1] : [],
      });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const toast = h.document.getElementById('bookmark-toast');
    const modal = h.document.getElementById('bookmark-modal');
    const card = h.document.getElementById('notes-grid').querySelector('[data-testid="note-card"]');

    // One-click bookmark from card shows toast, then card folder trigger hides toast
    card.querySelector('[data-testid="bookmark-btn"]').click();
    await h.flush();
    assert.equal(toast.hidden, false, 'toast must appear after one-click bookmarking on card');

    card.querySelector('.bookmark-folder-trigger').click();
    await h.flush();
    assert.equal(modal.hidden, false, 'bookmark modal must open from card folder trigger');
    assert.equal(toast.hidden, true, 'toast must hide when opening bookmark modal from card folder trigger');

    // Close bookmark modal, open detail modal, bookmark/unbookmark shows toast, then detail folder button hides toast
    h.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(modal.hidden, true);

    card.click();
    await h.flush();
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    h.document.getElementById('detail-bookmark-btn').click();
    await h.flush();
    assert.equal(toast.hidden, false, 'toast must appear after bookmark action in detail modal');

    h.document.getElementById('detail-bookmark-folder-btn').click();
    await h.flush();
    assert.equal(modal.hidden, false, 'bookmark modal must open from detail folder button');
    assert.equal(toast.hidden, true, 'toast must hide when opening bookmark modal from detail folder button');
  } finally {
    h.cleanup();
  }
});

test('我的收藏 view shows folder bar, hides tag bar, filters by folder, creates/deletes folder, removes unbookmarked note, returns to feed, and resets on logout', async () => {
  const n1 = createSampleNote({ id: 10, title: 'Note A', bookmarked: true, bookmarkCount: 1, bookmarkedFolderIds: [1, 2] });
  const n2 = createSampleNote({ id: 20, title: 'Note B', bookmarked: true, bookmarkCount: 1, bookmarkedFolderIds: [1] });
  let folders = [
    { id: 1, name: '默认收藏', isDefault: true, noteCount: 2, createdAt: '2025-02-01T00:00:00Z' },
    { id: 2, name: 'Distributed', isDefault: false, noteCount: 1, createdAt: '2025-02-01T00:00:00Z' },
  ];

  const h = createHarness(async (url, options, call) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/auth/logout') return jsonResponse({ ok: true });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [n1, n2], total: 2 });
    if (url === '/api/bookmarks/folders' && call.method === 'GET') {
      return jsonResponse({ folders, totalBookmarked: 2 });
    }
    if (url === '/api/bookmarks/folders' && call.method === 'POST') {
      const f = { id: 3, name: call.body.name, isDefault: false, noteCount: 0, createdAt: '2025-02-02T00:00:00Z' };
      folders = [...folders, f];
      return jsonResponse({ folder: f }, 201);
    }
    if (url === '/api/bookmarks/folders/3' && call.method === 'DELETE') {
      folders = folders.filter((f) => f.id !== 3);
      return jsonResponse({ ok: true, folderId: 3, deletedBookmarkCount: 0 });
    }
    if (url.startsWith('/api/bookmarks')) {
      const parsed = new URL(url, 'http://localhost');
      const folderId = parsed.searchParams.get('folderId');
      if (folderId === '2') return jsonResponse({ notes: [n1], total: 1, folderId: 2 });
      return jsonResponse({ notes: [n1, n2], total: 2, folderId: null });
    }
    if (url === '/api/notes/10/bookmark' && call.method === 'POST') {
      return jsonResponse({ noteId: 10, bookmarked: false, bookmarkCount: 0, folderIds: [] });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    // Switch to 我的收藏
    h.document.getElementById('view-bookmarks-btn').click();
    await h.flush();

    assert.equal(h.document.getElementById('bookmark-folder-bar').hidden, false);
    assert.equal(h.document.getElementById('tag-bar').hidden, true);
    assert.equal(h.document.getElementById('view-bookmarks-btn').getAttribute('aria-pressed'), 'true');
    assert.equal(h.document.getElementById('sort-latest').getAttribute('aria-pressed'), 'false');
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="note-card"]').length, 2);

    // Filter by folder chip (id=2)
    const chips = h.document.getElementById('bookmark-folder-chips').querySelectorAll('[data-testid="bookmark-folder-chip"]');
    assert.equal(chips.length, 2);
    chips[1].click();
    await h.flush();
    assert.equal(
      h.fetchCalls.some((c) => c.url === '/api/bookmarks?folderId=2'),
      true,
      'must fetch filtered bookmarks by folderId'
    );
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="note-card"]').length, 1);

    // Create custom folder inline
    h.document.getElementById('new-folder-btn').click();
    assert.equal(h.document.getElementById('folder-inline-form').hidden, false);
    h.document.getElementById('folder-inline-input').value = 'Compilers';
    h.document.getElementById('folder-inline-form').dispatchEvent({ type: 'submit' });
    await h.flush();
    assert.equal(h.document.getElementById('folder-inline-form').hidden, true);
    assert.equal(h.document.getElementById('bookmark-folder-chips').querySelectorAll('[data-testid="bookmark-folder-chip"]').length, 3);

    // Delete custom folder (id=3)
    const deleteBtns = h.document.getElementById('bookmark-folder-chips').querySelectorAll('[data-testid="delete-folder-btn"]');
    assert.equal(deleteBtns.length, 2, 'default folder must not have delete button');
    deleteBtns[1].click();
    await h.flush();
    assert.equal(h.fetchCalls.some((c) => c.url === '/api/bookmarks/folders/3' && c.method === 'DELETE'), true);
    assert.equal(h.document.getElementById('bookmark-folder-chips').querySelectorAll('[data-testid="bookmark-folder-chip"]').length, 2);

    // Unbookmarking removes note from current bookmarks view
    h.document.getElementById('notes-grid').querySelector('[data-testid="bookmark-btn"]').click();
    await h.flush();
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="note-card"]').length, 0);
    assert.match(h.document.getElementById('notes-grid').innerHTML, /data-testid="browse-all-notes-btn"/);

    // Returning via #sort-popular switches cleanly back to feed
    h.document.getElementById('sort-popular').click();
    await h.flush();
    assert.equal(h.document.getElementById('bookmark-folder-bar').hidden, true);
    assert.equal(h.document.getElementById('tag-bar').hidden, false);
    assert.equal(h.document.getElementById('sort-popular').getAttribute('aria-pressed'), 'true');
    assert.equal(h.document.getElementById('view-bookmarks-btn').getAttribute('aria-pressed'), 'false');

    // Switch back to 我的收藏, then logout -> returns to public feed and clears folder bar
    h.document.getElementById('view-bookmarks-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('bookmark-folder-bar').hidden, false);

    h.document.getElementById('logout-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('bookmark-folder-bar').hidden, true);
    assert.equal(h.document.getElementById('tag-bar').hidden, false);
    assert.equal(h.document.getElementById('view-bookmarks-btn').getAttribute('aria-pressed'), 'false');
    assert.equal(h.document.getElementById('sort-popular').getAttribute('aria-pressed'), 'true');
  } finally {
    h.cleanup();
  }
});

test('HTML and CSS structural anchors maintain BlackNote strict monochrome editorial system', () => {
  assert.match(htmlSource, /id="view-bookmarks-btn"[^>]*data-testid="view-bookmarks-btn"/);
  assert.match(htmlSource, /id="bookmark-folder-bar"[^>]*data-testid="bookmark-folder-bar"/);
  assert.match(htmlSource, /id="folder-inline-form"[^>]*data-testid="folder-inline-form"/);
  assert.match(htmlSource, /data-testid="detail-bookmark-btn"[^>]*id="detail-bookmark-btn"/);
  assert.match(htmlSource, /data-testid="detail-bookmark-folder-btn"[^>]*id="detail-bookmark-folder-btn"/);
  assert.match(htmlSource, /data-testid="bookmark-modal"[^>]*id="bookmark-modal"/);
  assert.match(htmlSource, /id="bookmark-toast"[^>]*data-testid="bookmark-toast"/);
  assert.match(htmlSource, /登录以发布笔记、收藏与同步点赞状态/);

  for (const selector of [
    '.bookmark-folder-bar',
    '.folder-chip',
    '.folder-chip.is-active',
    '.folder-chip-delete',
    '.folder-inline-form',
    '.bookmark-panel',
    '.bookmark-folder-option',
    '.bookmark-toast',
    '.detail-bookmark-btn',
    '.bookmark-folder-btn',
  ]) {
    assert.ok(cssSource.includes(selector), `expected CSS rule for ${selector}`);
  }
});
