import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, extractPlainSummary, escapeHtml, estimateReadingTime, formatReadingTime } from '../src/markdown.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

function extractDefinedIds(source) {
  const ids = new Set();
  for (const match of source.matchAll(/\bid="([^"]+)"/g)) {
    ids.add(match[1]);
  }
  return ids;
}

function parseAttributes(attrString) {
  const attrs = new Map();
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrString)) !== null) {
    const name = match[1];
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(name, value);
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
    get id() {
      return attrs.get('id') || '';
    },
    set id(val) {
      if (val) {
        attrs.set('id', String(val));
        registry.register(el);
      } else {
        attrs.delete('id');
      }
    },
    get textContent() {
      return textContent;
    },
    set textContent(val) {
      textContent = String(val ?? '');
    },
    get innerHTML() {
      return innerHtml;
    },
    set innerHTML(html) {
      // Unregister previous descendants before replacing children.
      for (const oldChild of childElements) {
        if (oldChild.id) registry.unregister(oldChild.id, oldChild);
      }
      innerHtml = String(html ?? '');
      childElements = [];
      const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
      let match;
      while ((match = tagRe.exec(innerHtml)) !== null) {
        const childTag = match[1];
        const childAttrs = Object.fromEntries(parseAttributes(match[2]));
        const child = createMockElement(childTag, childAttrs, registry);
        child.parentElement = el;
        childElements.push(child);
        if (child.id) registry.register(child);
      }
    },
    get children() {
      return childElements;
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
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
    listenerCount(type) {
      return (listeners.get(type) || []).length;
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
      if (selector.startsWith('.')) {
        return el.classList.contains(selector.slice(1));
      }
      if (selector.startsWith('#')) {
        return el.id === selector.slice(1);
      }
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
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      return childElements.filter((child) => child.matches(selector));
    },
  };

  el.classList = createClassList(el);

  for (const [k, v] of Object.entries(initialAttrs)) {
    el.setAttribute(k, v);
  }

  return el;
}

function createMockApp(fetchImpl) {
  const elementsById = new Map();
  const registry = {
    register(el) {
      if (el.id) elementsById.set(el.id, el);
    },
    unregister(id, el) {
      if (elementsById.get(id) === el) elementsById.delete(id);
    },
  };

  // Seed mock DOM with every element carrying id="..." in public/index.html.
  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    const tagName = match[1];
    const attrs = Object.fromEntries(parseAttributes(match[2]));
    const el = createMockElement(tagName, attrs, registry);
    registry.register(el);
  }

  const documentListeners = new Map();
  const body = createMockElement('body', {}, registry);
  const document = {
    body,
    getElementById(id) {
      return elementsById.get(id) || null;
    },
    createElement(tag) {
      return createMockElement(tag, {}, registry);
    },
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(handler);
    },
    execCommand() { return true; },
  };

  const fetchCalls = [];
  const unhandledErrors = [];
  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const windowObj = {
    scrollTo() {},
    document,
  };

  const context = vm.createContext({
    document,
    window: windowObj,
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
  });

  // Replace the browser ESM import line with the injected markdown helpers.
  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );

  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  async function flush() {
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function cleanup() {
    process.off('unhandledRejection', onUnhandled);
  }

  return { document, fetchCalls, unhandledErrors, flush, cleanup };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

function getNotesRequests(fetchCalls) {
  return fetchCalls.filter((c) => c.url.startsWith('/api/notes?'));
}

function assertResetButtonContract(doc) {
  const btn = doc.getElementById('reset-filters-btn');
  assert.ok(btn, 'reset-filters-btn must be found via document.getElementById');
  assert.equal(btn.getAttribute('id'), 'reset-filters-btn');
  assert.equal(btn.getAttribute('data-testid'), 'reset-filters-btn');
  assert.equal(btn.listenerCount('click'), 1, 'reset-filters-btn must have a click listener attached');

  const gridButtons = doc.getElementById('notes-grid').querySelectorAll('[data-testid="reset-filters-btn"]');
  assert.equal(gridButtons.length, 1, 'notes-grid must render exactly one reset-filters-btn');
  assert.equal(gridButtons[0], btn);
  return btn;
}

function assertAllTagChipActive(doc) {
  const allChip = doc.getElementById('tag-bar').querySelector('[data-testid="tag-chip-all"]');
  assert.ok(allChip, 'tag-chip-all must be rendered in tag-bar');
  assert.equal(allChip.classList.contains('is-active'), true, 'tag-chip-all must have is-active class');
  assert.equal(allChip.getAttribute('aria-pressed'), 'true', 'tag-chip-all must have aria-pressed="true"');
}

function assertCleanNotesRequest(urlString, expectedSort = 'for_you') {
  const url = new URL(urlString, 'http://localhost');
  assert.equal(url.pathname, '/api/notes');
  assert.equal(url.searchParams.get('sort'), expectedSort);
  assert.equal(url.searchParams.has('tag'), false, `expected no tag param in ${urlString}`);
  assert.equal(url.searchParams.has('q'), false, `expected no q param in ${urlString}`);
}

test('all static $("...") IDs in public/app.js exist in public/index.html or public/app.js', () => {
  const htmlIds = extractDefinedIds(htmlSource);
  const appIds = extractDefinedIds(appSource);

  const staticIds = new Set();
  for (const match of appSource.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    staticIds.add(match[1]);
  }
  assert.ok(staticIds.size > 0, 'expected to extract static $("...") IDs');

  const missing = [...staticIds].filter((id) => !htmlIds.has(id) && !appIds.has(id));
  assert.deepEqual(missing, [], `missing IDs referenced by $("..."): ${missing.join(', ')}`);

  // Also verify modal template-literal IDs used in openModal/closeModal/bindStaticListeners.
  for (const key of ['detail', 'auth', 'compose']) {
    const modalId = `${key}-modal`;
    assert.equal(htmlIds.has(modalId), true, `expected ${modalId} in public/index.html`);
  }
});

test('empty state: search-only, tag-only, and combined tag+search render working reset-filters-btn', async () => {
  const sampleNote = {
    id: 1,
    title: 'Recovered Note',
    content: 'Hello world',
    summary: 'Hello world',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-01-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
  };

  const mock = createMockApp(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') {
      return jsonResponse({ presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM'], tags: [] });
    }
    if (url.startsWith('/api/notes?')) {
      const parsed = new URL(url, 'http://localhost');
      const hasFilter = parsed.searchParams.has('q') || parsed.searchParams.has('tag');
      if (hasFilter) return jsonResponse({ notes: [], total: 0 });
      return jsonResponse({ notes: [sampleNote], total: 1 });
    }
    return jsonResponse({}, 404);
  });

  try {
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'init must not throw');

    const searchInput = mock.document.getElementById('search-input');
    const tagBar = mock.document.getElementById('tag-bar');

    // (1) Search-only no match
    searchInput.value = 'no-such-query';
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'search-only empty state must not throw');

    let btn = assertResetButtonContract(mock.document);
    btn.click();
    await mock.flush();
    assert.equal(searchInput.value, '', 'search input must be cleared');
    assertAllTagChipActive(mock.document);
    assertCleanNotesRequest(getNotesRequests(mock.fetchCalls).at(-1).url);

    // (2) Tag-only no match
    let llmChip = tagBar.querySelector('[data-testid="tag-chip-LLM"]');
    assert.ok(llmChip, 'LLM tag chip must exist');
    llmChip.click();
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'tag-only empty state must not throw');

    btn = assertResetButtonContract(mock.document);
    btn.click();
    await mock.flush();
    assert.equal(searchInput.value, '');
    assertAllTagChipActive(mock.document);
    assertCleanNotesRequest(getNotesRequests(mock.fetchCalls).at(-1).url);

    // (3) Combined tag + search no match
    llmChip = tagBar.querySelector('[data-testid="tag-chip-LLM"]');
    llmChip.click();
    await mock.flush();
    searchInput.value = 'combined-miss';
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'combined empty state must not throw');

    const lastFiltered = new URL(getNotesRequests(mock.fetchCalls).at(-1).url, 'http://localhost');
    assert.equal(lastFiltered.searchParams.get('tag'), 'LLM');
    assert.equal(lastFiltered.searchParams.get('q'), 'combined-miss');

    btn = assertResetButtonContract(mock.document);
    btn.click();
    await mock.flush();
    assert.equal(searchInput.value, '', 'search input must be cleared after combined reset');
    assertAllTagChipActive(mock.document);
    assertCleanNotesRequest(getNotesRequests(mock.fetchCalls).at(-1).url);
  } finally {
    mock.cleanup();
  }
});

test('error state: API 500 and network failure render reset-filters-btn and recover on click', async () => {
  const sampleNote = {
    id: 2,
    title: 'After Recovery',
    content: 'Back online',
    summary: 'Back online',
    tags: ['Systems'],
    authorUsername: 'bob',
    createdAt: '2025-01-02T00:00:00.000Z',
    likeCount: 3,
    liked: false,
  };

  let mode = 'http-500';
  const mock = createMockApp(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') {
      return jsonResponse({ presetTags: ['LLM', 'Systems'], recommendedTags: ['Systems'], tags: [] });
    }
    if (url.startsWith('/api/notes?')) {
      if (mode === 'http-500') {
        return jsonResponse({ error: '服务器错误' }, 500);
      }
      if (mode === 'network-error') {
        throw new Error('ECONNRESET');
      }
      return jsonResponse({ notes: [sampleNote], total: 1 });
    }
    return jsonResponse({}, 404);
  });

  try {
    // (1) HTTP 500 API failure during initial load
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'API 500 error state must not throw');
    assert.match(mock.document.getElementById('notes-grid').innerHTML, /ERROR/);

    let btn = assertResetButtonContract(mock.document);
    mode = 'ok';
    btn.click();
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'recovery after API 500 must not throw');
    assertCleanNotesRequest(getNotesRequests(mock.fetchCalls).at(-1).url);
    assert.match(mock.document.getElementById('notes-grid').innerHTML, /After Recovery/);
    assertAllTagChipActive(mock.document);

    // (2) Network failure on /api/notes
    mode = 'network-error';
    const searchInput = mock.document.getElementById('search-input');
    searchInput.value = 'retry-me';
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'network error state must not throw');
    assert.match(mock.document.getElementById('notes-grid').innerHTML, /ERROR/);

    btn = assertResetButtonContract(mock.document);
    mode = 'ok';
    btn.click();
    await mock.flush();
    assert.equal(mock.unhandledErrors.length, 0, 'recovery after network failure must not throw');
    assert.equal(searchInput.value, '');
    assertAllTagChipActive(mock.document);
    assertCleanNotesRequest(getNotesRequests(mock.fetchCalls).at(-1).url);
    assert.match(mock.document.getElementById('notes-grid').innerHTML, /After Recovery/);
  } finally {
    mock.cleanup();
  }
});
