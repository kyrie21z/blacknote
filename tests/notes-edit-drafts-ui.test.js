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

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _store: store,
    getItem(key) {
      return store.has(String(key)) ? store.get(String(key)) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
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
      while ((match = tokenRe.exec(innerHtml)) !== null) {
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
    querySelector(selector) { return el.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) results.push(child);
          walk(child);
        }
      };
      walk(el);
      return results;
    },
  };

  el.classList = createClassList(el);
  for (const [k, v] of Object.entries(initialAttrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createAppHarness(fetchImpl, { localStorage = createMockLocalStorage() } = {}) {
  const elementsById = new Map();
  const registry = {
    register(el) { if (el.id) elementsById.set(el.id, el); },
    unregister(id, el) { if (elementsById.get(id) === el) elementsById.delete(id); },
  };

  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    const attrs = Object.fromEntries(parseAttributes(match[2]));
    const el = createMockElement(match[1], attrs, registry);
    registry.register(el);
  }

  const documentListeners = new Map();
  const body = createMockElement('body', {}, registry);
  const document = {
    body,
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return createMockElement(tag, {}, registry); },
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(handler);
    },
    dispatchKeydown(event) {
      const evt = {
        type: 'keydown',
        key: '',
        target: body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...event,
      };
      for (const handler of documentListeners.get('keydown') || []) {
        handler.call(document, evt);
      }
      return evt;
    },
    execCommand() { return true; },
  };

  const fetchCalls = [];
  const unhandledErrors = [];
  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const sandbox = {
    document,
    window: { scrollTo() {}, document },
    navigator: {},
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    fetch: async (url, options = {}) => {
      fetchCalls.push({ url: String(url), options });
      return fetchImpl(String(url), options);
    },
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
  };
  if (localStorage !== undefined) {
    sandbox.localStorage = localStorage;
  }

  const context = vm.createContext(sandbox);
  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );
  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  return {
    context,
    document,
    localStorage,
    fetchCalls,
    unhandledErrors,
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

test('detail modal shows edit/delete controls only for note author and hides for non-authors and guests', async () => {
  const authorNote = {
    id: 101,
    title: 'Author Note',
    content: '# Hello',
    summary: 'Hello',
    tags: ['LLM'],
    authorId: 1,
    authorUsername: 'alice',
    createdAt: '2025-02-01T10:00:00.000Z',
    updatedAt: '2025-02-01T12:00:00.000Z',
    canEdit: true,
    canDelete: true,
    likeCount: 0,
    liked: false,
    commentCount: 0,
  };
  const otherNote = {
    id: 102,
    title: 'Other Note',
    content: 'Not yours',
    summary: 'Not yours',
    tags: ['Systems'],
    authorId: 2,
    authorUsername: 'bob',
    createdAt: '2025-02-01T10:00:00.000Z',
    updatedAt: '2025-02-01T10:00:00.000Z',
    canEdit: false,
    canDelete: false,
    likeCount: 0,
    liked: false,
    commentCount: 0,
  };

  let authState = { authenticated: false, user: null };
  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse(authState);
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM', 'Systems'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [authorNote, otherNote], total: 2 });
    if (url === '/api/notes/101') return jsonResponse({ note: authorNote });
    if (url === '/api/notes/102') return jsonResponse({ note: otherNote });
    if (url.endsWith('/comments')) return jsonResponse({ comments: [], commentCount: 0 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const editBtn = h.document.getElementById('detail-edit-btn');
    const deleteBtn = h.document.getElementById('detail-delete-btn');
    const editedBadge = h.document.getElementById('detail-edited-badge');

    // Guest visitor: strictly hidden even if note object says canEdit: true
    h.context.openDetail(101);
    await h.flush();
    assert.equal(editBtn.hidden, true);
    assert.equal(deleteBtn.hidden, true);
    assert.equal(editedBadge.hidden, false);

    // Logged in as alice (author of 101, not author of 102)
    authState = { authenticated: true, user: { id: 1, username: 'alice' } };
    await h.context.loadAuth();
    await h.flush();

    h.context.openDetail(101);
    await h.flush();
    assert.equal(editBtn.hidden, false);
    assert.equal(deleteBtn.hidden, false);
    assert.equal(editedBadge.hidden, false);

    h.context.openDetail(102);
    await h.flush();
    assert.equal(editBtn.hidden, true);
    assert.equal(deleteBtn.hidden, true);
    assert.equal(editedBadge.hidden, true);

    // Explicit boolean false overrides matching authorId; fallback compares authorId
    assert.equal(h.context.canMutateNote({ authorId: 1, canEdit: false }, 'canEdit'), false);
    assert.equal(h.context.canMutateNote({ authorId: '1' }, 'canEdit'), true);
    assert.equal(h.context.canMutateNote({ authorId: 2 }, 'canDelete'), false);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('edit flow prefills compose without overwriting localStorage draft, sends PUT, and handles 400/403 errors', async () => {
  const initialDraft = {
    title: 'Saved Draft Title',
    content: '## Saved Draft Body',
    tags: ['PyTorch'],
    updatedAt: '2025-02-02T09:30:00.000Z',
  };
  const storage = createMockLocalStorage({
    'blacknote_draft_v1:1': JSON.stringify(initialDraft),
  });

  let notes = [
    {
      id: 201,
      title: 'Original Title',
      content: '# Original Body',
      summary: 'Original Body',
      tags: ['LLM', 'Systems'],
      authorId: 1,
      authorUsername: 'alice',
      createdAt: '2025-02-01T08:00:00.000Z',
      updatedAt: '2025-02-01T08:00:00.000Z',
      canEdit: true,
      canDelete: true,
      likeCount: 2,
      liked: false,
      commentCount: 0,
    },
  ];

  let nextPutResponse = null;
  const h = createAppHarness(async (url, options = {}) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM', 'Systems', 'PyTorch'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes, total: notes.length });
    if (url === '/api/notes/201' && (!options.method || options.method === 'GET')) {
      return jsonResponse({ note: notes[0] });
    }
    if (url === '/api/notes/201' && options.method === 'PUT') {
      if (nextPutResponse) return nextPutResponse;
      const body = JSON.parse(options.body);
      const updated = {
        ...notes[0],
        ...body,
        summary: body.content,
        updatedAt: '2025-02-02T10:15:00.000Z',
      };
      notes = [updated];
      return jsonResponse({ note: updated }, 200);
    }
    if (url.endsWith('/comments')) return jsonResponse({ comments: [], commentCount: 0 });
    return jsonResponse({}, 404);
  }, { localStorage: storage });

  try {
    await h.flush();
    // Draft badge visible for user 1
    assert.equal(h.document.getElementById('compose-draft-badge').hidden, false);

    // Keep an active tag filter via UI click to verify editing does not wipe it
    const llmChip = h.document.getElementById('tag-bar').querySelector('[data-testid="tag-chip-LLM"]');
    assert.ok(llmChip);
    llmChip.click();
    await h.flush();

    // Open detail and click Edit
    h.context.openDetail(201);
    await h.flush();
    h.document.getElementById('detail-edit-btn').click();
    await h.flush();

    assert.equal(h.document.getElementById('compose-modal').hidden, false);
    assert.equal(h.document.getElementById('detail-modal').hidden, true);
    assert.equal(h.document.getElementById('compose-kicker').textContent, 'NOTE / EDIT');
    assert.equal(h.document.getElementById('compose-heading').textContent, '编辑笔记');
    assert.equal(h.document.getElementById('compose-submit').textContent, '保存修改');
    assert.equal(h.document.getElementById('compose-title').value, 'Original Title');
    assert.equal(h.document.getElementById('compose-content').value, '# Original Body');
    assert.equal(h.document.getElementById('compose-title-counter').textContent, '14 / 120');
    assert.equal(h.document.getElementById('compose-tags-counter').textContent, '2 / 8');
    assert.equal(h.document.getElementById('compose-draft-bar').hidden, true);

    // Cancel edit -> must reset heading & NOT touch saved draft
    h.document.getElementById('compose-cancel-btn').click();
    assert.equal(h.document.getElementById('compose-modal').hidden, true);
    assert.equal(h.document.getElementById('compose-kicker').textContent, 'NOTE / COMPOSE');
    assert.equal(h.document.getElementById('compose-heading').textContent, '发布笔记');
    assert.equal(h.document.getElementById('compose-submit').textContent, '发布');
    assert.deepEqual(JSON.parse(storage.getItem('blacknote_draft_v1:1')), initialDraft);

    // Re-enter edit mode, verify preview works and modify values
    h.context.openDetail(201);
    await h.flush();
    h.document.getElementById('detail-edit-btn').click();
    await h.flush();

    h.document.getElementById('compose-title').value = 'Updated Title';
    h.document.getElementById('compose-title').dispatchEvent({ type: 'input' });
    h.document.getElementById('compose-content').value = '## Updated Markdown';
    h.document.getElementById('compose-content').dispatchEvent({ type: 'input' });
    h.document.getElementById('compose-mode-preview').click();
    assert.match(h.document.getElementById('compose-preview').innerHTML, /<h2[^>]*>Updated Markdown<\/h2>/);

    // Draft in localStorage MUST remain completely untouched while typing in edit mode
    assert.deepEqual(JSON.parse(storage.getItem('blacknote_draft_v1:1')), initialDraft);

    // Server 400 validation error
    nextPutResponse = jsonResponse({ error: '参数错误', errors: { title: '标题不符合规范' } }, 400);
    h.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h.flush();
    assert.equal(h.document.getElementById('compose-modal').hidden, false);
    assert.equal(h.document.getElementById('compose-title-error').hidden, false);
    assert.equal(h.document.getElementById('compose-title-error').textContent, '标题不符合规范');

    // Server 403 error
    nextPutResponse = jsonResponse({ error: '无权编辑他人笔记' }, 403);
    h.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h.flush();
    assert.equal(h.document.getElementById('compose-modal').hidden, false);
    assert.equal(h.document.getElementById('compose-error').hidden, false);
    assert.equal(h.document.getElementById('compose-error').textContent, '无权编辑他人笔记');

    // Server 200 success
    nextPutResponse = null;
    h.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h.flush();

    const putCall = h.fetchCalls.find((c) => c.url === '/api/notes/201' && c.options.method === 'PUT');
    assert.ok(putCall);
    assert.equal(h.document.getElementById('compose-modal').hidden, true);
    assert.equal(vm.runInContext('state.editingNoteId', h.context), null);
    assert.equal(vm.runInContext('state.activeTag', h.context), 'LLM');
    assert.match(h.document.getElementById('notes-grid').innerHTML, /Updated Title/);
    assert.equal(h.document.getElementById('compose-heading').textContent, '发布笔记');
    assert.deepEqual(JSON.parse(storage.getItem('blacknote_draft_v1:1')), initialDraft);

    // Opening compose afterwards still restores the untouched new-note draft
    h.document.getElementById('open-compose-btn').click();
    assert.equal(h.document.getElementById('compose-title').value, 'Saved Draft Title');
    assert.equal(h.document.getElementById('compose-content').value, '## Saved Draft Body');
    assert.match(h.document.getElementById('compose-draft-status').textContent, /已恢复草稿/);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('delete flow requires secondary confirmation, handles cancel/Escape, 403 error, and success', async () => {
  let notes = [
    {
      id: 301,
      title: 'To Delete',
      content: 'Delete me',
      summary: 'Delete me',
      tags: ['Systems'],
      authorId: 1,
      authorUsername: 'alice',
      createdAt: '2025-02-01T08:00:00.000Z',
      updatedAt: '2025-02-01T08:00:00.000Z',
      canEdit: true,
      canDelete: true,
      likeCount: 0,
      liked: false,
      commentCount: 0,
    },
  ];
  let deleteMode = '403';

  const h = createAppHarness(async (url, options = {}) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['Systems'], recommendedTags: ['Systems'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes, total: notes.length });
    if (url === '/api/notes/301' && (!options.method || options.method === 'GET')) {
      return jsonResponse({ note: notes[0] });
    }
    if (url === '/api/notes/301' && options.method === 'DELETE') {
      if (deleteMode === '403') return jsonResponse({ error: '无权删除这篇笔记' }, 403);
      notes = [];
      return jsonResponse({ ok: true, noteId: 301 }, 200);
    }
    if (url.endsWith('/comments')) return jsonResponse({ comments: [], commentCount: 0 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const deleteBtn = h.document.getElementById('detail-delete-btn');
    const confirmBox = h.document.getElementById('detail-delete-confirm');
    const cancelBtn = h.document.getElementById('detail-delete-cancel-btn');
    const confirmBtn = h.document.getElementById('detail-delete-confirm-btn');
    const deleteError = h.document.getElementById('detail-delete-error');

    const countDeleteRequests = () => h.fetchCalls.filter((c) => c.options.method === 'DELETE').length;

    // 1. Clicking delete must NOT send DELETE; shows alertdialog
    h.context.openDetail(301);
    await h.flush();
    deleteBtn.click();
    assert.equal(confirmBox.hidden, false);
    assert.equal(confirmBox.getAttribute('role'), 'alertdialog');
    assert.equal(countDeleteRequests(), 0);

    // 2. Cancel hides confirm bar without deleting
    cancelBtn.click();
    assert.equal(confirmBox.hidden, true);
    assert.equal(countDeleteRequests(), 0);

    // 3. Escape hides confirm bar without deleting
    deleteBtn.click();
    assert.equal(confirmBox.hidden, false);
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(confirmBox.hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, true);
    assert.equal(countDeleteRequests(), 0);

    // 4. Confirm delete returning 403 keeps confirm open, shows error, retains note
    h.context.openDetail(301);
    await h.flush();
    deleteBtn.click();
    confirmBtn.click();
    await h.flush();
    assert.equal(countDeleteRequests(), 1);
    assert.equal(confirmBox.hidden, false);
    assert.equal(deleteError.hidden, false);
    assert.equal(deleteError.textContent, '无权删除这篇笔记');
    assert.equal(vm.runInContext('state.notes.length', h.context), 1);

    // 5. Confirm delete returning 200 closes modal and removes note
    deleteMode = '200';
    confirmBtn.click();
    await h.flush();
    assert.equal(countDeleteRequests(), 2);
    assert.equal(confirmBox.hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, true);
    assert.equal(vm.runInContext('state.notes.length', h.context), 0);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('draft auto-save, restore after reload, clear, publish cleanup, and per-user isolation', async () => {
  const sharedStorage = createMockLocalStorage();
  let currentUser = { id: 10, username: 'alice' };

  const makeFetch = () => async (url, options = {}) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: Boolean(currentUser), user: currentUser });
    if (url === '/api/auth/logout') return jsonResponse({ ok: true });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM', 'CUDA'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/notes' && options.method === 'POST') {
      const body = JSON.parse(options.body);
      return jsonResponse({
        note: {
          id: 900,
          ...body,
          summary: body.content,
          authorId: currentUser.id,
          authorUsername: currentUser.username,
          createdAt: '2025-02-03T10:00:00.000Z',
          updatedAt: '2025-02-03T10:00:00.000Z',
          canEdit: true,
          canDelete: true,
          likeCount: 0,
          liked: false,
          commentCount: 0,
        },
      }, 201);
    }
    return jsonResponse({}, 404);
  };

  // Session 1: User 10 writes a draft
  const h1 = createAppHarness(makeFetch(), { localStorage: sharedStorage });
  try {
    await h1.flush();
    assert.equal(h1.document.getElementById('compose-draft-badge').hidden, true);

    h1.document.getElementById('open-compose-btn').click();
    const titleEl = h1.document.getElementById('compose-title');
    const contentEl = h1.document.getElementById('compose-content');
    titleEl.value = 'User 10 Draft';
    titleEl.dispatchEvent({ type: 'input' });
    contentEl.value = 'Draft **bold** text and <script>alert(1)</script>';
    contentEl.dispatchEvent({ type: 'input' });
    h1.document.getElementById('compose-custom-tag-input').value = 'Transformer';
    h1.document.getElementById('compose-add-tag-btn').click();

    const savedRaw = sharedStorage.getItem('blacknote_draft_v1:10');
    assert.ok(savedRaw);
    const saved = JSON.parse(savedRaw);
    assert.equal(saved.title, 'User 10 Draft');
    assert.deepEqual(saved.tags, ['Transformer']);
    assert.equal(h1.document.getElementById('compose-draft-bar').hidden, false);
    assert.match(h1.document.getElementById('compose-draft-status').textContent, /已自动保存草稿/);
    assert.equal(h1.document.getElementById('compose-draft-badge').hidden, false);

    // Close modal without publishing -> draft persists
    h1.document.getElementById('compose-close-btn').click();
    assert.ok(sharedStorage.getItem('blacknote_draft_v1:10'));
    assert.equal(h1.document.getElementById('compose-draft-badge').hidden, false);
  } finally {
    h1.cleanup();
  }

  // Session 2: Reload page as User 10 -> badge visible, restore works, preview renders & escapes XSS
  const h2 = createAppHarness(makeFetch(), { localStorage: sharedStorage });
  try {
    await h2.flush();
    assert.equal(h2.document.getElementById('compose-draft-badge').hidden, false);

    h2.document.getElementById('open-compose-btn').click();
    assert.equal(h2.document.getElementById('compose-title').value, 'User 10 Draft');
    assert.equal(h2.document.getElementById('compose-title-counter').textContent, '13 / 120');
    assert.equal(h2.document.getElementById('compose-tags-counter').textContent, '1 / 8');
    assert.match(h2.document.getElementById('compose-draft-status').textContent, /已恢复草稿/);

    // Switch to preview -> renders Markdown and prevents XSS
    h2.document.getElementById('compose-mode-preview').click();
    const previewHtml = h2.document.getElementById('compose-preview').innerHTML;
    assert.match(previewHtml, /<strong>bold<\/strong>/);
    assert.doesNotMatch(previewHtml, /<script>/i);

    // Clear draft button resets everything
    h2.document.getElementById('compose-clear-draft-btn').click();
    assert.equal(h2.document.getElementById('compose-title').value, '');
    assert.equal(h2.document.getElementById('compose-content').value, '');
    assert.equal(h2.document.getElementById('compose-tags-counter').textContent, '0 / 8');
    assert.equal(h2.document.getElementById('compose-preview').textContent, '暂无内容可预览');
    assert.equal(sharedStorage.getItem('blacknote_draft_v1:10'), null);
    assert.equal(h2.document.getElementById('compose-draft-bar').hidden, true);
    assert.equal(h2.document.getElementById('compose-draft-badge').hidden, true);

    // Save again and publish -> publish auto-clears draft and badge
    const titleEl = h2.document.getElementById('compose-title');
    const contentEl = h2.document.getElementById('compose-content');
    titleEl.value = 'Published Note';
    titleEl.dispatchEvent({ type: 'input' });
    contentEl.value = 'Publish body';
    contentEl.dispatchEvent({ type: 'input' });
    h2.context.toggleRecommendedTag('LLM');
    assert.ok(sharedStorage.getItem('blacknote_draft_v1:10'));

    h2.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h2.flush();
    assert.equal(sharedStorage.getItem('blacknote_draft_v1:10'), null);
    assert.equal(h2.document.getElementById('compose-draft-badge').hidden, true);

    // Write another draft for user 10, then switch to user 20 -> strict isolation
    h2.document.getElementById('open-compose-btn').click();
    titleEl.value = 'Alice Private Draft';
    titleEl.dispatchEvent({ type: 'input' });
    assert.ok(sharedStorage.getItem('blacknote_draft_v1:10'));
  } finally {
    h2.cleanup();
  }

  // Session 3: User 20 logs in -> cannot see User 10's draft
  currentUser = { id: 20, username: 'bob' };
  const h3 = createAppHarness(makeFetch(), { localStorage: sharedStorage });
  try {
    await h3.flush();
    assert.equal(h3.document.getElementById('compose-draft-badge').hidden, true);
    h3.document.getElementById('open-compose-btn').click();
    assert.equal(h3.document.getElementById('compose-title').value, '');
    assert.equal(h3.document.getElementById('compose-draft-bar').hidden, true);
    assert.ok(sharedStorage.getItem('blacknote_draft_v1:10'));
    assert.equal(sharedStorage.getItem('blacknote_draft_v1:20'), null);
    assert.equal(h3.unhandledErrors.length, 0);
  } finally {
    h3.cleanup();
  }
});

test('app works cleanly when localStorage is unavailable', async () => {
  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 5, username: 'eva' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    return jsonResponse({}, 404);
  }, { localStorage: undefined });

  try {
    await h.flush();
    h.document.getElementById('open-compose-btn').click();
    h.document.getElementById('compose-title').value = 'No Storage Note';
    h.document.getElementById('compose-title').dispatchEvent({ type: 'input' });
    h.document.getElementById('compose-content').value = 'Hello *markdown*';
    h.document.getElementById('compose-content').dispatchEvent({ type: 'input' });
    h.document.getElementById('compose-mode-preview').click();
    assert.match(h.document.getElementById('compose-preview').innerHTML, /<em>markdown<\/em>/);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});
