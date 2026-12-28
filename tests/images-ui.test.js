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

class MockFormData {
  constructor() {
    this.entries = [];
  }
  append(name, value) {
    this.entries.push([name, value]);
  }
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
    src: '',
    alt: '',
    files: [],
    hidden: false,
    disabled: false,
    scrollTop: 0,
    style: {},
    dataset: {},
    parentElement: null,
    focusCount: 0,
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
          const parent = stack[stack.length - 1];
          if (parent && parent !== el) parent.textContent += textChunk;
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
      if (name === 'src') el.src = str;
      if (name === 'alt') el.alt = str;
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
    focus() { el.focusCount += 1; },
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

function createAppHarness(fetchImpl, { localStorage = createMockLocalStorage(), innerWidth = 1280 } = {}) {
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
  const windowListeners = new Map();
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

  const windowObj = {
    innerWidth,
    document,
    scrollTo() {},
    addEventListener(type, handler) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(handler);
    },
    dispatchResize(nextWidth) {
      windowObj.innerWidth = nextWidth;
      for (const handler of windowListeners.get('resize') || []) {
        handler.call(windowObj, { type: 'resize' });
      }
    },
  };

  const fetchCalls = [];
  const unhandledErrors = [];
  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const context = vm.createContext({
    document,
    window: windowObj,
    navigator: {},
    FormData: MockFormData,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    localStorage,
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

  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );
  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  return {
    context,
    document,
    window: windowObj,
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

function makeImg(id, w = 800, h = 1000, overrides = {}) {
  return {
    id,
    url: `/uploads/img-${id}.png`,
    filename: `img-${id}.png`,
    mimeType: 'image/png',
    size: 12345,
    width: w,
    height: h,
    position: 0,
    isSeed: false,
    createdAt: '2025-02-01T10:00:00.000Z',
    ...overrides,
  };
}

test('HTML/CSS contracts: carousel placement, lightbox, compose upload manager, and monochrome mobile rules', () => {
  const carouselIdx = htmlSource.indexOf('id="detail-carousel"');
  const articleIdx = htmlSource.indexOf('id="detail-article"');
  assert.ok(carouselIdx > 0 && articleIdx > 0 && carouselIdx < articleIdx, 'carousel must be inside detail-content-col before detail-article');

  for (const id of [
    'detail-carousel',
    'detail-carousel-img-btn',
    'detail-carousel-img',
    'detail-carousel-prev',
    'detail-carousel-next',
    'detail-carousel-counter',
    'detail-carousel-dots',
    'compose-images-counter',
    'compose-image-input',
    'compose-upload-btn',
    'compose-images-list',
    'compose-images-error',
    'lightbox-modal',
    'lightbox-close-btn',
    'lightbox-prev-btn',
    'lightbox-img',
    'lightbox-next-btn',
    'lightbox-counter',
  ]) {
    assert.match(htmlSource, new RegExp(`id="${id}"`), `missing id="${id}"`);
  }

  // Mobile < 640px CSS hides date and bookmark inside .note-card footer
  const mobileNarrowMatch = cssSource.match(/@media\s*\(max-width:\s*639px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mobileNarrowMatch, 'missing @media (max-width: 639px) block');
  const mobileNarrowCss = mobileNarrowMatch[1];
  assert.match(mobileNarrowCss, /\.note-card\s+\.note-date/);
  assert.match(mobileNarrowCss, /\.note-card\s+\.bookmark-btn/);
  assert.match(mobileNarrowCss, /display:\s*none/);
  assert.match(mobileNarrowCss, /\.notes-grid\s*\{\s*gap:\s*10px/);
  assert.match(mobileNarrowCss, /\.masonry-col\s*\{\s*gap:\s*10px/);

  // Strict monochrome palette
  const hexColors = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const hex of hexColors) {
    const clean = hex.slice(1).toLowerCase();
    const isGray = clean.length === 3
      ? clean[0] === clean[1] && clean[1] === clean[2]
      : clean.slice(0, 2) === clean.slice(2, 4) && clean.slice(2, 4) === clean.slice(4, 6);
    assert.equal(isGray, true, `non-monochrome color in styles.css: ${hex}`);
  }
});

test('masonry column counts respond to desktop (4), tablet (3), and mobile (2) widths', async () => {
  const sampleNotes = Array.from({ length: 6 }, (_, i) => ({
    id: i + 1,
    title: `Note ${i + 1}`,
    content: 'Body text',
    summary: 'Body text',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: i,
    liked: false,
    images: i % 2 === 0 ? [makeImg(i + 1, 600, 900)] : [],
    coverImage: i % 2 === 0 ? makeImg(i + 1, 600, 900) : null,
  }));

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: sampleNotes, total: sampleNotes.length });
    return jsonResponse({}, 404);
  }, { innerWidth: 1280 });

  try {
    await h.flush();
    assert.equal(h.context.getMasonryColumnCount(), 4);
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="masonry-col"]').length, 4);
    assert.equal(h.document.getElementById('notes-grid').classList.contains('is-empty'), false);

    // Resize to tablet (800px -> 3 cols)
    h.window.dispatchResize(800);
    assert.equal(h.context.getMasonryColumnCount(), 3);
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="masonry-col"]').length, 3);

    // Resize to mobile (390px -> 2 cols)
    h.window.dispatchResize(390);
    assert.equal(h.context.getMasonryColumnCount(), 2);
    assert.equal(h.document.getElementById('notes-grid').querySelectorAll('[data-testid="masonry-col"]').length, 2);

    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('image cards preserve aspect-ratio and multi-image badge; text-only cards render editorial cover without duplicate title', async () => {
  const multiNote = {
    id: 1,
    title: 'Multi Image Note',
    content: 'Body',
    summary: 'Body',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 1,
    liked: false,
    images: [makeImg(1, 600, 900), makeImg(2, 1200, 800), makeImg(3, 800, 800)],
    coverImage: makeImg(1, 600, 900),
  };
  const singleNote = {
    id: 2,
    title: 'Single Image Note',
    content: 'Body',
    summary: 'Body',
    tags: ['Systems'],
    authorUsername: 'bob',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 2,
    liked: false,
    images: [makeImg(4, 1600, 900)],
    coverImage: makeImg(4, 1600, 900),
  };
  const textNote = {
    id: 3,
    title: 'Pure Text Editorial Note',
    content: 'Deep dive into distributed consensus algorithms.',
    summary: 'Deep dive into distributed consensus algorithms.',
    tags: ['Algorithms'],
    authorUsername: 'carol',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 3,
    liked: false,
    images: [],
    coverImage: null,
  };

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: false, user: null });
    if (url === '/api/tags') return jsonResponse({ presetTags: [], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [multiNote, singleNote, textNote], total: 3 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const grid = h.document.getElementById('notes-grid');
    const cards = grid.querySelectorAll('[data-testid="note-card"]');
    assert.equal(cards.length, 3);

    const cMulti = cards.find((c) => c.dataset.noteId === '1');
    const cSingle = cards.find((c) => c.dataset.noteId === '2');
    const cText = cards.find((c) => c.dataset.noteId === '3');

    // Multi image card: aspect ratio + badge 1/3 + title below cover
    const multiCover = cMulti.querySelector('.note-cover-wrap');
    assert.equal(multiCover.getAttribute('style'), 'aspect-ratio: 600/900;');
    const multiBadge = cMulti.querySelector('[data-testid="note-multi-image-badge"]');
    assert.ok(multiBadge);
    assert.equal(multiBadge.textContent, '1/3');
    assert.ok(cMulti.querySelector('.note-card-title'));

    // Single image card: aspect ratio + NO multi badge
    const singleCover = cSingle.querySelector('.note-cover-wrap');
    assert.equal(singleCover.getAttribute('style'), 'aspect-ratio: 1600/900;');
    assert.equal(cSingle.querySelector('[data-testid="note-multi-image-badge"]'), null);

    // Text-only card: .note-text-cover present, NO duplicate .note-card-title below
    assert.ok(cText.querySelector('[data-testid="note-text-cover"]'));
    assert.equal(cText.querySelector('.note-card-title'), null);
    assert.equal(cText.querySelector('.note-cover-wrap'), null);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('detail carousel and lightbox sync, arrow keys respect editable/IME, and Escape priority is strict', async () => {
  const multiNote = {
    id: 10,
    title: 'Carousel Note',
    content: 'Body',
    summary: 'Body',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 0,
    images: [makeImg(101), makeImg(102), makeImg(103)],
    coverImage: makeImg(101),
  };
  const singleNote = {
    id: 11,
    title: 'Single Carousel',
    content: 'Body',
    summary: 'Body',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 0,
    images: [makeImg(201)],
    coverImage: makeImg(201),
  };
  const textNote = {
    id: 12,
    title: 'Zero Image Note',
    content: 'Body',
    summary: 'Body',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 0,
    images: [],
    coverImage: null,
  };

  const byId = new Map([[10, multiNote], [11, singleNote], [12, textNote]]);
  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [multiNote, singleNote, textNote], total: 3 });
    if (url === '/api/bookmarks/folders') return jsonResponse({ folders: [{ id: 1, name: '默认收藏', isDefault: true, noteCount: 0 }], totalBookmarked: 0 });
    const noteMatch = url.match(/^\/api\/notes\/(\d+)$/);
    if (noteMatch) return jsonResponse({ note: byId.get(Number(noteMatch[1])) });
    if (url.endsWith('/comments')) return jsonResponse({ comments: [], commentCount: 0 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    const carousel = h.document.getElementById('detail-carousel');
    const cImg = h.document.getElementById('detail-carousel-img');
    const cPrev = h.document.getElementById('detail-carousel-prev');
    const cNext = h.document.getElementById('detail-carousel-next');
    const cCounter = h.document.getElementById('detail-carousel-counter');
    const cDots = h.document.getElementById('detail-carousel-dots');
    const lightbox = h.document.getElementById('lightbox-modal');
    const lImg = h.document.getElementById('lightbox-img');
    const lCounter = h.document.getElementById('lightbox-counter');
    const searchInput = h.document.getElementById('search-input');

    // Zero images hides carousel
    h.context.openDetail(12);
    await h.flush();
    assert.equal(carousel.hidden, true);

    // Single image shows carousel, hides nav/dots/counter
    h.context.openDetail(11);
    await h.flush();
    assert.equal(carousel.hidden, false);
    assert.equal(cImg.src, '/uploads/img-201.png');
    assert.equal(cPrev.hidden, true);
    assert.equal(cNext.hidden, true);
    assert.equal(cCounter.hidden, true);
    assert.equal(cDots.hidden, true);

    // Multi-image shows controls & wraps
    h.context.openDetail(10);
    await h.flush();
    assert.equal(carousel.hidden, false);
    assert.equal(cImg.src, '/uploads/img-101.png');
    assert.equal(cPrev.hidden, false);
    assert.equal(cNext.hidden, false);
    assert.equal(cCounter.hidden, false);
    assert.equal(cCounter.textContent, '1 / 3');
    assert.equal(cDots.querySelectorAll('[data-testid="detail-carousel-dot"]').length, 3);

    cNext.click();
    assert.equal(cImg.src, '/uploads/img-102.png');
    assert.equal(cCounter.textContent, '2 / 3');

    // Dot click jumps to 3rd image
    cDots.querySelectorAll('[data-testid="detail-carousel-dot"]')[2].click();
    assert.equal(cImg.src, '/uploads/img-103.png');
    assert.equal(cCounter.textContent, '3 / 3');

    // Next wraps around to 1st
    cNext.click();
    assert.equal(cImg.src, '/uploads/img-101.png');

    // ArrowRight ignored when typing in textarea or during IME composition
    const commentInput = h.document.getElementById('comment-input');
    const blocked1 = h.document.dispatchKeydown({ key: 'ArrowRight', target: commentInput });
    assert.equal(blocked1.defaultPrevented, false);
    assert.equal(cImg.src, '/uploads/img-101.png');

    const blocked2 = h.document.dispatchKeydown({ key: 'ArrowRight', target: h.document.body, isComposing: true });
    assert.equal(blocked2.defaultPrevented, false);
    assert.equal(cImg.src, '/uploads/img-101.png');

    // ArrowLeft flips to last image (3 / 3)
    const arrowLeft = h.document.dispatchKeydown({ key: 'ArrowLeft', target: h.document.body });
    assert.equal(arrowLeft.defaultPrevented, true);
    assert.equal(cImg.src, '/uploads/img-103.png');

    // Open bookmark modal AND lightbox together to test Escape priority
    await h.context.openBookmarkModal(10);
    await h.flush();
    assert.equal(h.document.getElementById('bookmark-modal').hidden, false);

    h.document.getElementById('detail-carousel-img-btn').click();
    assert.equal(lightbox.hidden, false);
    assert.equal(lImg.src, '/uploads/img-103.png');
    assert.equal(lCounter.textContent, '3 / 3');

    // '/' shortcut blocked while lightbox is open
    const slashEvt = h.document.dispatchKeydown({ key: '/', target: h.document.body });
    assert.equal(slashEvt.defaultPrevented, false);
    assert.equal(searchInput.focusCount, 0);

    // Flip inside lightbox syncs back to carousel
    h.document.getElementById('lightbox-next-btn').click();
    assert.equal(lImg.src, '/uploads/img-101.png');
    assert.equal(cImg.src, '/uploads/img-101.png');
    assert.equal(cCounter.textContent, '1 / 3');

    // Escape 1: closes lightbox ONLY
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(lightbox.hidden, true);
    assert.equal(h.document.getElementById('bookmark-modal').hidden, false);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Escape 2: closes bookmark modal ONLY
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(h.document.getElementById('bookmark-modal').hidden, true);
    assert.equal(h.document.getElementById('detail-modal').hidden, false);

    // Escape 3: closes detail modal
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(h.document.getElementById('detail-modal').hidden, true);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('compose image upload, reorder, remove, image-only draft save/restore/clear, and formal submit validation', async () => {
  const sharedStorage = createMockLocalStorage();
  let uploadSeq = 500;
  const deletedIds = [];
  let createdPayload = null;

  const makeFetch = () => async (url, options = {}) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 7, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    if (url === '/api/uploads' && options.method === 'POST') {
      const files = options.body.entries.filter(([k]) => k === 'images').map(([, v]) => v);
      const images = files.map((file) => makeImg(++uploadSeq, 800, 600, { filename: file.name }));
      return jsonResponse({ images }, 201);
    }
    const delMatch = url.match(/^\/api\/uploads\/(\d+)$/);
    if (delMatch && options.method === 'DELETE') {
      deletedIds.push(Number(delMatch[1]));
      return jsonResponse({ ok: true, id: Number(delMatch[1]) });
    }
    if (url === '/api/notes' && options.method === 'POST') {
      createdPayload = JSON.parse(options.body);
      return jsonResponse({
        note: {
          id: 999,
          ...createdPayload,
          summary: createdPayload.content,
          authorId: 7,
          authorUsername: 'alice',
          createdAt: '2025-02-05T10:00:00.000Z',
          updatedAt: '2025-02-05T10:00:00.000Z',
          canEdit: true,
          canDelete: true,
          likeCount: 0,
          liked: false,
          commentCount: 0,
          images: createdPayload.imageIds.map((id, pos) => makeImg(id, 800, 600, { position: pos })),
          coverImage: createdPayload.imageIds.length ? makeImg(createdPayload.imageIds[0], 800, 600) : null,
        },
      }, 201);
    }
    return jsonResponse({}, 404);
  };

  // Session 1: upload 3 images with NO title/content/tags -> image-only draft persists
  const h1 = createAppHarness(makeFetch(), { localStorage: sharedStorage });
  try {
    await h1.flush();
    h1.document.getElementById('open-compose-btn').click();

    await h1.context.handleImageFilesSelected([
      { name: 'a.png', type: 'image/png', size: 1000 },
      { name: 'b.jpg', type: 'image/jpeg', size: 1000 },
      { name: 'c.webp', type: 'image/webp', size: 1000 },
    ]);
    await h1.flush();

    assert.equal(h1.document.getElementById('compose-images-counter').textContent, '3 / 9');
    const saved = JSON.parse(sharedStorage.getItem('blacknote_draft_v1:7'));
    assert.ok(saved);
    assert.deepEqual(saved.images.map((i) => i.id), [501, 502, 503]);

    // Set 3rd image (503) as cover -> [503, 501, 502]
    h1.context.setCoverImage(2);
    assert.deepEqual(JSON.parse(sharedStorage.getItem('blacknote_draft_v1:7')).images.map((i) => i.id), [503, 501, 502]);

    // Move index 1 (501) right -> [503, 502, 501]
    h1.context.moveComposeImage(1, 1);
    assert.deepEqual(JSON.parse(sharedStorage.getItem('blacknote_draft_v1:7')).images.map((i) => i.id), [503, 502, 501]);

    // Move index 1 (502) left -> [502, 503, 501]
    h1.context.moveComposeImage(1, -1);
    assert.deepEqual(JSON.parse(sharedStorage.getItem('blacknote_draft_v1:7')).images.map((i) => i.id), [502, 503, 501]);

    // Remove index 2 (501) in compose mode -> DELETE /api/uploads/501
    h1.context.removeComposeImage(2);
    await h1.flush();
    assert.deepEqual(deletedIds, [501]);
    assert.deepEqual(JSON.parse(sharedStorage.getItem('blacknote_draft_v1:7')).images.map((i) => i.id), [502, 503]);

    // Formal submit with only images still requires title/content/tags
    h1.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h1.flush();
    assert.equal(h1.document.getElementById('compose-title-error').hidden, false);
    assert.equal(h1.document.getElementById('compose-content-error').hidden, false);
    assert.equal(h1.document.getElementById('compose-tags-error').hidden, false);
    assert.equal(createdPayload, null);
  } finally {
    h1.cleanup();
  }

  // Session 2: reload restores image-only draft; clearDraft deletes remaining uploads
  const h2 = createAppHarness(makeFetch(), { localStorage: sharedStorage });
  try {
    await h2.flush();
    assert.equal(h2.document.getElementById('compose-draft-badge').hidden, false);
    h2.document.getElementById('open-compose-btn').click();
    assert.equal(h2.document.getElementById('compose-images-counter').textContent, '2 / 9');

    h2.document.getElementById('compose-clear-draft-btn').click();
    await h2.flush();
    assert.equal(sharedStorage.getItem('blacknote_draft_v1:7'), null);
    assert.equal(h2.document.getElementById('compose-images-counter').textContent, '0 / 9');
    assert.ok(deletedIds.includes(502));
    assert.ok(deletedIds.includes(503));

    // Upload fresh image and publish -> MUST NOT delete published image
    const deletedBeforePublish = deletedIds.length;
    await h2.context.handleImageFilesSelected([{ name: 'final.png', type: 'image/png', size: 1000 }]);
    h2.document.getElementById('compose-title').value = 'Published With Image';
    h2.document.getElementById('compose-content').value = 'Content here';
    h2.context.toggleRecommendedTag('LLM');
    h2.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h2.flush();

    assert.deepEqual(createdPayload.imageIds, [504]);
    assert.equal(deletedIds.length, deletedBeforePublish);
    assert.equal(sharedStorage.getItem('blacknote_draft_v1:7'), null);
    assert.equal(h2.unhandledErrors.length, 0);
  } finally {
    h2.cleanup();
  }
});

test('edit cancel cleans only newly uploaded images without touching original note or draft; saving [] switches back to text-only', async () => {
  const initialDraft = {
    title: 'Untouched Draft',
    content: 'Keep me intact',
    tags: ['LLM'],
    updatedAt: '2025-02-02T09:00:00.000Z',
  };
  const storage = createMockLocalStorage({
    'blacknote_draft_v1:1': JSON.stringify(initialDraft),
  });

  let notes = [
    {
      id: 42,
      title: 'Editable Image Note',
      content: 'Body',
      summary: 'Body',
      tags: ['LLM'],
      authorId: 1,
      authorUsername: 'alice',
      createdAt: '2025-02-01T08:00:00.000Z',
      updatedAt: '2025-02-01T08:00:00.000Z',
      canEdit: true,
      canDelete: true,
      likeCount: 0,
      liked: false,
      commentCount: 0,
      images: [makeImg(10)],
      coverImage: makeImg(10),
    },
  ];
  const deletedIds = [];
  let putBody = null;

  const h = createAppHarness(async (url, options = {}) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: ['LLM'], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes, total: notes.length });
    if (url === '/api/notes/42' && (!options.method || options.method === 'GET')) {
      return jsonResponse({ note: notes[0] });
    }
    if (url === '/api/notes/42' && options.method === 'PUT') {
      putBody = JSON.parse(options.body);
      const updated = {
        ...notes[0],
        ...putBody,
        images: [],
        coverImage: null,
        updatedAt: '2025-02-03T10:00:00.000Z',
      };
      notes = [updated];
      return jsonResponse({ note: updated });
    }
    if (url === '/api/uploads' && options.method === 'POST') {
      return jsonResponse({ images: [makeImg(99)] }, 201);
    }
    const delMatch = url.match(/^\/api\/uploads\/(\d+)$/);
    if (delMatch && options.method === 'DELETE') {
      deletedIds.push(Number(delMatch[1]));
      return jsonResponse({ ok: true, id: Number(delMatch[1]) });
    }
    if (url.endsWith('/comments')) return jsonResponse({ comments: [], commentCount: 0 });
    return jsonResponse({}, 404);
  }, { localStorage: storage });

  try {
    await h.flush();

    // Enter edit mode, upload a NEW image (99), remove original (10), then CANCEL
    h.context.openDetail(42);
    await h.flush();
    h.document.getElementById('detail-edit-btn').click();
    await h.flush();

    await h.context.handleImageFilesSelected([{ name: 'new.png', type: 'image/png', size: 500 }]);
    h.context.removeComposeImage(0); // removes original saved image 10 in memory ONLY
    await h.flush();
    assert.deepEqual(deletedIds, []);

    h.document.getElementById('compose-cancel-btn').click();
    await h.flush();
    assert.deepEqual(deletedIds, [99], 'cancel must delete only newly uploaded image 99');
    assert.deepEqual(JSON.parse(storage.getItem('blacknote_draft_v1:1')), initialDraft);

    // Re-enter edit mode, remove original image 10, SAVE -> PUT with imageIds: []
    h.context.openDetail(42);
    await h.flush();
    h.document.getElementById('detail-edit-btn').click();
    await h.flush();
    assert.equal(h.document.getElementById('compose-images-counter').textContent, '1 / 9');

    h.context.removeComposeImage(0);
    h.document.getElementById('compose-form').dispatchEvent({ type: 'submit' });
    await h.flush();

    assert.deepEqual(putBody.imageIds, []);
    assert.deepEqual(JSON.parse(storage.getItem('blacknote_draft_v1:1')), initialDraft);

    // Card switched to text-only editorial cover; detail carousel hidden
    const card = h.document.getElementById('notes-grid').querySelector('[data-testid="note-card"]');
    assert.ok(card.querySelector('[data-testid="note-text-cover"]'));
    assert.equal(card.querySelector('.note-cover-wrap'), null);

    h.context.openDetail(42);
    await h.flush();
    assert.equal(h.document.getElementById('detail-carousel').hidden, true);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});
