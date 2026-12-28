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

function createAppHarness(fetchImpl) {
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
    execCommand() { return true; },
  };

  const fetchCalls = [];
  const unhandledErrors = [];
  const onUnhandled = (err) => unhandledErrors.push(err);
  process.on('unhandledRejection', onUnhandled);

  const context = vm.createContext({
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
  });

  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );
  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  return {
    context,
    document,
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

function getCardCommentCount(doc, noteId) {
  const card = doc.getElementById('notes-grid')
    .querySelectorAll('[data-note-id]')
    .find((el) => el.dataset.noteId === String(noteId));
  assert.ok(card, `expected card DOM element for note ${noteId}`);
  const countSpan = card.querySelector('[data-testid="card-comment-count"]');
  assert.ok(countSpan, 'expected card-comment-count span inside note card');
  const metaSpan = card.querySelector('.card-comment-meta');
  assert.ok(metaSpan, 'expected card-comment-meta span inside note card');
  assert.equal(metaSpan.getAttribute('aria-label'), `评论数 ${countSpan.textContent}`);
  return countSpan.textContent;
}

test('two-column detail modal markup, required IDs, and responsive CSS are present', () => {
  const requiredIdsAndTestIds = [
    'detail-modal',
    'detail-close-btn',
    'detail-scroll',
    'detail-article',
    'detail-title',
    'detail-author',
    'detail-time',
    'detail-reading-time',
    'detail-tags',
    'detail-body',
    'detail-like-btn',
    'detail-comments-col',
    'detail-comment-count',
    'comments-list',
    'comment-reply-bar',
    'comment-reply-cancel',
    'comment-form',
    'comment-input',
    'comment-submit',
    'comment-error',
    'detail-comment-stat',
  ];

  for (const id of requiredIdsAndTestIds) {
    assert.match(htmlSource, new RegExp(`id="${id}"`), `missing id="${id}" in public/index.html`);
  }

  assert.match(htmlSource, /class="detail-layout"/);
  assert.match(htmlSource, /class="detail-content-col"/);
  assert.match(htmlSource, /class="detail-comments-col"/);
  assert.match(cssSource, /\.detail-panel\s*\{[^}]*width:\s*min\(1120px,\s*100%\)/s);
  assert.match(cssSource, /\.detail-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.35fr\)\s*minmax\(340px,\s*0\.9fr\)/s);
  assert.match(cssSource, /\.comments-footer\s*\{[^}]*background:\s*var\(--white\)/s);

  const mobileMatch = cssSource.match(/@media\s*\(max-width:\s*899px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mobileMatch, 'missing @media (max-width: 899px) block in public/styles.css');
  const mobileCss = mobileMatch[1];
  assert.match(mobileCss, /\.detail-layout\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
  assert.match(mobileCss, /\.detail-content-col\s*\{[^}]*flex:\s*0 0 auto[^}]*min-height:\s*auto/s);
  assert.match(mobileCss, /\.detail-comments-col\s*\{[^}]*flex:\s*0 0 auto[^}]*min-height:\s*auto/s);
  assert.match(mobileCss, /\.detail-comments-col\s*\{[^}]*border-top:\s*1px solid var\(--line\)/s);
  assert.match(mobileCss, /\.comments-footer\s*\{[^}]*z-index:\s*\d+/s);
  assert.match(mobileCss, /\.comments-footer\s*\{[^}]*background:\s*var\(--white\)/s);

  // Verify strict monochrome palette (no colored hex literals).
  const hexColors = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const hex of hexColors) {
    const clean = hex.slice(1).toLowerCase();
    const isGray = clean.length === 3
      ? clean[0] === clean[1] && clean[1] === clean[2]
      : clean.slice(0, 2) === clean.slice(2, 4) && clean.slice(2, 4) === clean.slice(4, 6);
    assert.equal(isGray, true, `non-monochrome color found in public/styles.css: ${hex}`);
  }
});

test('formatCommentContent and renderComments escape XSS payloads safely', async () => {
  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: [], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [], total: 0 });
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();

    const formatted = h.context.formatCommentContent('<script>alert(1)</script>\nline 2\r\n<img src=x onerror=alert(2)>');
    assert.equal(
      formatted,
      '&lt;script&gt;alert(1)&lt;/script&gt;<br>line 2<br>&lt;img src=x onerror=alert(2)&gt;'
    );

    const maliciousComment = {
      id: 101,
      noteId: 1,
      parentId: null,
      rootId: 101,
      authorId: 2,
      authorUsername: 'eve"><script>alert(3)</script>',
      replyToUserId: null,
      replyToUsername: null,
      content: '<b>hi</b>\n<img src=x onerror="evil()">',
      likeCount: 1,
      liked: false,
      canDelete: false,
      createdAt: '2025-02-01T10:00:00.000Z',
      replies: [
        {
          id: 102,
          noteId: 1,
          parentId: 101,
          rootId: 101,
          authorId: 3,
          authorUsername: 'mallory" onmouseover="x()',
          replyToUserId: 2,
          replyToUsername: 'victim<script>',
          content: '<script>xss()</script>',
          likeCount: 0,
          liked: false,
          canDelete: true,
          createdAt: '2025-02-01T10:05:00.000Z',
        },
      ],
    };

    const html = h.context.renderCommentItem(maliciousComment, false) +
      h.context.renderCommentItem(maliciousComment.replies[0], true);

    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('<img src=x onerror'), false);
    assert.equal(html.includes('onmouseover="x()"'), false);
    assert.match(html, /&lt;script&gt;alert\(3\)&lt;\/script&gt;/);
    assert.match(html, /&lt;b&gt;hi&lt;\/b&gt;<br>&lt;img src=x onerror=&quot;evil\(\)&quot;&gt;/);
    assert.match(html, /回复 @victim&lt;script&gt;/);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('renderComments renders top-level threads, nested replies, @author, and canDelete visibility', async () => {
  const sampleNote = {
    id: 7,
    title: 'Thread Test Note',
    content: 'Body',
    summary: 'Body',
    tags: ['Systems'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 1,
    liked: false,
    commentCount: 2,
  };

  const commentsPayload = {
    noteId: 7,
    commentCount: 2,
    comments: [
      {
        id: 10,
        noteId: 7,
        parentId: null,
        rootId: 10,
        authorId: 2,
        authorUsername: 'bob',
        replyToUserId: null,
        replyToUsername: null,
        content: 'Top-level comment\nsecond line',
        likeCount: 3,
        liked: true,
        canDelete: false,
        createdAt: '2025-02-01T12:00:00.000Z',
        replies: [
          {
            id: 11,
            noteId: 7,
            parentId: 10,
            rootId: 10,
            authorId: 1,
            authorUsername: 'alice',
            replyToUserId: 2,
            replyToUsername: 'bob',
            content: 'Reply content',
            likeCount: 0,
            liked: false,
            canDelete: true,
            createdAt: '2025-02-01T12:05:00.000Z',
          },
        ],
      },
    ],
  };

  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['Systems'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [sampleNote], total: 1 });
    if (url === '/api/notes/7') return jsonResponse({ note: sampleNote });
    if (url === '/api/notes/7/comments') return jsonResponse(commentsPayload);
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();

    // Card displays comment count and footer actions wrapper
    const cardHtml = h.document.getElementById('notes-grid').innerHTML;
    assert.match(cardHtml, /class="card-footer-actions"/);
    assert.match(cardHtml, /class="card-comment-meta" aria-label="评论数 2"/);
    assert.match(cardHtml, /data-testid="card-comment-count">2</);

    h.context.openDetail(7);
    await h.flush();

    assert.equal(h.document.getElementById('detail-comment-count').textContent, '2');
    assert.equal(h.document.getElementById('detail-comment-stat').textContent, '2');

    const listHtml = h.document.getElementById('comments-list').innerHTML;
    assert.match(listHtml, /@bob/);
    assert.match(listHtml, /@alice/);
    assert.match(listHtml, /Top-level comment<br>second line/);
    assert.match(listHtml, /class="comment-replies"/);
    assert.match(listHtml, /回复 @bob/);

    // canDelete: false on top-level comment (id=10), true on reply (id=11)
    const deleteMatches = listHtml.match(/data-testid="comment-delete-btn"/g) || [];
    assert.equal(deleteMatches.length, 1, 'delete button must appear only when canDelete is true');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('creating top-level comment and reply updates thread list and syncs commentCount across card and modal', async () => {
  const sampleNote = {
    id: 1,
    title: 'Sync Note',
    content: 'Content',
    summary: 'Content',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 0,
  };

  let nextCommentId = 50;
  let serverCount = 0;

  const h = createAppHarness(async (url, options) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [{ ...sampleNote, commentCount: serverCount }], total: 1 });
    if (url === '/api/notes/1') return jsonResponse({ note: { ...sampleNote, commentCount: serverCount } });
    if (url === '/api/notes/1/comments' && (!options.method || options.method === 'GET')) {
      return jsonResponse({ noteId: 1, commentCount: serverCount, comments: [] });
    }
    if (url === '/api/notes/1/comments' && options.method === 'POST') {
      const body = JSON.parse(options.body);
      const id = nextCommentId++;
      serverCount += 1;
      return jsonResponse({
        comment: {
          id,
          noteId: 1,
          parentId: body.parentId || null,
          rootId: body.parentId ? body.parentId : id,
          authorId: 1,
          authorUsername: 'alice',
          replyToUserId: body.parentId ? 1 : null,
          replyToUsername: body.parentId ? 'alice' : null,
          content: body.content,
          likeCount: 0,
          liked: false,
          canDelete: true,
          createdAt: '2025-02-01T14:00:00.000Z',
        },
        commentCount: serverCount,
      }, 201);
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.context.openDetail(1);
    await h.flush();
    assert.match(h.document.getElementById('comments-list').innerHTML, /data-testid="comments-empty"/);

    // Post top-level comment
    const input = h.document.getElementById('comment-input');
    input.value = 'First top-level comment';
    await h.context.submitComment({ preventDefault() {} });
    await h.flush();

    assert.equal(input.value, '');
    assert.equal(h.document.getElementById('detail-comment-count').textContent, '1');
    assert.equal(h.document.getElementById('detail-comment-stat').textContent, '1');
    assert.equal(getCardCommentCount(h.document, 1), '1');
    assert.match(h.document.getElementById('comments-list').innerHTML, /First top-level comment/);

    // Start reply to comment 50 and submit
    h.context.startReply(50);
    assert.equal(h.document.getElementById('comment-reply-bar').hidden, false);
    assert.equal(h.document.getElementById('comment-reply-target').textContent, '回复 @alice');

    input.value = 'Nested reply here';
    await h.context.submitComment({ preventDefault() {} });
    await h.flush();

    assert.equal(h.document.getElementById('comment-reply-bar').hidden, true);
    assert.equal(h.document.getElementById('detail-comment-count').textContent, '2');
    assert.equal(h.document.getElementById('detail-comment-stat').textContent, '2');
    assert.equal(getCardCommentCount(h.document, 1), '2');
    const listHtml = h.document.getElementById('comments-list').innerHTML;
    assert.match(listHtml, /class="comment-replies"/);
    assert.match(listHtml, /Nested reply here/);
    assert.match(listHtml, /回复 @alice/);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('deleting top-level comment cascades replies, clears replyTarget, and syncs commentCount', async () => {
  const sampleNote = {
    id: 3,
    title: 'Delete Note',
    content: 'Body',
    summary: 'Body',
    tags: ['Papers'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 3,
  };

  const commentsPayload = {
    noteId: 3,
    commentCount: 3,
    comments: [
      {
        id: 20,
        noteId: 3,
        parentId: null,
        rootId: 20,
        authorId: 1,
        authorUsername: 'alice',
        replyToUserId: null,
        replyToUsername: null,
        content: 'Root to delete',
        likeCount: 0,
        liked: false,
        canDelete: true,
        createdAt: '2025-02-01T10:00:00.000Z',
        replies: [
          {
            id: 21,
            noteId: 3,
            parentId: 20,
            rootId: 20,
            authorId: 2,
            authorUsername: 'bob',
            replyToUserId: 1,
            replyToUsername: 'alice',
            content: 'Cascaded reply',
            likeCount: 0,
            liked: false,
            canDelete: false,
            createdAt: '2025-02-01T10:02:00.000Z',
          },
        ],
      },
      {
        id: 22,
        noteId: 3,
        parentId: null,
        rootId: 22,
        authorId: 1,
        authorUsername: 'alice',
        replyToUserId: null,
        replyToUsername: null,
        content: 'Remaining root',
        likeCount: 0,
        liked: false,
        canDelete: true,
        createdAt: '2025-02-01T09:00:00.000Z',
        replies: [],
      },
    ],
  };

  const h = createAppHarness(async (url, options) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['Papers'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [sampleNote], total: 1 });
    if (url === '/api/notes/3') return jsonResponse({ note: sampleNote });
    if (url === '/api/notes/3/comments') return jsonResponse(commentsPayload);
    if (url === '/api/comments/20' && options.method === 'DELETE') {
      return jsonResponse({ ok: true, commentId: 20, noteId: 3, deletedCount: 2, commentCount: 1 });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.context.openDetail(3);
    await h.flush();

    // Target reply 21, then delete its root 20
    h.context.startReply(21);
    assert.equal(h.document.getElementById('comment-reply-bar').hidden, false);

    await h.context.deleteComment(20);
    await h.flush();

    assert.equal(h.document.getElementById('comment-reply-bar').hidden, true);
    assert.equal(h.document.getElementById('detail-comment-count').textContent, '1');
    assert.equal(h.document.getElementById('detail-comment-stat').textContent, '1');
    assert.equal(getCardCommentCount(h.document, 3), '1');
    const html = h.document.getElementById('comments-list').innerHTML;
    assert.equal(html.includes('Root to delete'), false);
    assert.equal(html.includes('Cascaded reply'), false);
    assert.match(html, /Remaining root/);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('comment like toggle updates count and aria-pressed and rolls back on server error', async () => {
  const sampleNote = {
    id: 4,
    title: 'Like Note',
    content: 'Body',
    summary: 'Body',
    tags: ['Algorithms'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 1,
  };

  let shouldFail = false;
  const h = createAppHarness(async (url, options) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['Algorithms'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [sampleNote], total: 1 });
    if (url === '/api/notes/4') return jsonResponse({ note: sampleNote });
    if (url === '/api/notes/4/comments') {
      return jsonResponse({
        noteId: 4,
        commentCount: 1,
        comments: [
          {
            id: 30,
            noteId: 4,
            parentId: null,
            rootId: 30,
            authorId: 2,
            authorUsername: 'bob',
            replyToUserId: null,
            replyToUsername: null,
            content: 'Likeable comment',
            likeCount: 2,
            liked: false,
            canDelete: false,
            createdAt: '2025-02-01T10:00:00.000Z',
            replies: [],
          },
        ],
      });
    }
    if (url === '/api/comments/30/like' && options.method === 'POST') {
      if (shouldFail) return jsonResponse({ error: '服务器错误' }, 500);
      return jsonResponse({ commentId: 30, noteId: 4, liked: true, likeCount: 3 });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.context.openDetail(4);
    await h.flush();

    // Success toggle
    await h.context.toggleCommentLike(30);
    await h.flush();
    let html = h.document.getElementById('comments-list').innerHTML;
    assert.match(html, /data-testid="comment-like-btn" aria-pressed="true"/);
    assert.match(html, /class="comment-like-count">3</);

    // Failure rollback (3 -> optimistic 2 -> rollback 3)
    shouldFail = true;
    await h.context.toggleCommentLike(30);
    await h.flush();
    html = h.document.getElementById('comments-list').innerHTML;
    assert.match(html, /data-testid="comment-like-btn" aria-pressed="true"/);
    assert.match(html, /class="comment-like-count">3</);
    assert.equal(h.document.getElementById('comment-error').hidden, false);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('unauthenticated comment submit/like opens auth modal with notice and returns to note after login', async () => {
  const sampleNote = {
    id: 9,
    title: 'Auth Return Note',
    content: 'Body',
    summary: 'Body',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 1,
  };

  let loggedIn = false;
  const h = createAppHarness(async (url, options) => {
    if (url === '/api/auth/me') {
      return jsonResponse({ authenticated: loggedIn, user: loggedIn ? { id: 1, username: 'alice' } : null });
    }
    if (url === '/api/auth/login' && options.method === 'POST') {
      loggedIn = true;
      return jsonResponse({ user: { id: 1, username: 'alice' } });
    }
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [sampleNote], total: 1 });
    if (url === '/api/notes/9') return jsonResponse({ note: sampleNote });
    if (url === '/api/notes/9/comments') {
      return jsonResponse({
        noteId: 9,
        commentCount: 1,
        comments: [
          {
            id: 40,
            noteId: 9,
            parentId: null,
            rootId: 40,
            authorId: 1,
            authorUsername: 'alice',
            replyToUserId: null,
            replyToUsername: null,
            content: 'My own comment',
            likeCount: 0,
            liked: loggedIn,
            canDelete: loggedIn,
            createdAt: '2025-02-01T10:00:00.000Z',
            replies: [],
          },
        ],
      });
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.context.openDetail(9);
    await h.flush();

    // Unauthenticated comment submit
    h.document.getElementById('comment-input').value = 'Trying to post';
    await h.context.submitComment({ preventDefault() {} });
    assert.equal(h.document.getElementById('auth-modal').hidden, false);
    assert.equal(h.document.getElementById('auth-notice').textContent, '请先登录后再发表评论');

    // Close auth modal? No, test like notice first while re-opening detail.
    h.context.openDetail(9);
    await h.flush();
    await h.context.toggleCommentLike(40);
    assert.equal(h.document.getElementById('auth-modal').hidden, false);
    assert.equal(h.document.getElementById('auth-notice').textContent, '请先登录后再点赞评论');

    // Complete login -> should return to note 9 detail modal with refreshed canDelete=true
    h.document.getElementById('auth-username').value = 'alice';
    h.document.getElementById('auth-password').value = 'secret123';
    await h.context.submitAuth({ preventDefault() {} });
    await h.flush();

    assert.equal(h.document.getElementById('detail-modal').hidden, false);
    assert.equal(h.document.getElementById('auth-modal').hidden, true);
    const listHtml = h.document.getElementById('comments-list').innerHTML;
    assert.match(listHtml, /data-testid="comment-delete-btn"/);
    assert.match(listHtml, /data-testid="comment-like-btn" aria-pressed="true"/);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('deleteComment does not mutate newly opened note state when switching notes mid-flight', async () => {
  const noteA = {
    id: 11,
    title: 'Note A',
    content: 'Body A',
    summary: 'Body A',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-02-01T00:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 1,
  };
  const noteB = {
    id: 12,
    title: 'Note B',
    content: 'Body B',
    summary: 'Body B',
    tags: ['Systems'],
    authorUsername: 'bob',
    createdAt: '2025-02-01T01:00:00.000Z',
    likeCount: 0,
    liked: false,
    commentCount: 2,
  };

  let resolveDeleteA;
  const deleteAPromise = new Promise((resolve) => { resolveDeleteA = resolve; });

  const h = createAppHarness(async (url, options) => {
    if (url === '/api/auth/me') return jsonResponse({ authenticated: true, user: { id: 1, username: 'alice' } });
    if (url === '/api/tags') return jsonResponse({ presetTags: ['LLM', 'Systems'], recommendedTags: [], tags: [] });
    if (url.startsWith('/api/notes?')) return jsonResponse({ notes: [noteA, noteB], total: 2 });
    if (url === '/api/notes/11') return jsonResponse({ note: noteA });
    if (url === '/api/notes/12') return jsonResponse({ note: noteB });
    if (url === '/api/notes/11/comments') {
      return jsonResponse({
        noteId: 11,
        commentCount: 1,
        comments: [
          {
            id: 101,
            noteId: 11,
            parentId: null,
            rootId: 101,
            authorId: 1,
            authorUsername: 'alice',
            replyToUserId: null,
            replyToUsername: null,
            content: 'Comment on A',
            likeCount: 0,
            liked: false,
            canDelete: true,
            createdAt: '2025-02-01T10:00:00.000Z',
            replies: [],
          },
        ],
      });
    }
    if (url === '/api/notes/12/comments') {
      return jsonResponse({
        noteId: 12,
        commentCount: 2,
        comments: [
          {
            id: 101,
            noteId: 12,
            parentId: null,
            rootId: 101,
            authorId: 2,
            authorUsername: 'bob',
            replyToUserId: null,
            replyToUsername: null,
            content: 'Comment on B with colliding id',
            likeCount: 0,
            liked: false,
            canDelete: false,
            createdAt: '2025-02-01T11:00:00.000Z',
            replies: [],
          },
          {
            id: 202,
            noteId: 12,
            parentId: null,
            rootId: 202,
            authorId: 2,
            authorUsername: 'bob',
            replyToUserId: null,
            replyToUsername: null,
            content: 'Second comment on B',
            likeCount: 0,
            liked: false,
            canDelete: false,
            createdAt: '2025-02-01T11:05:00.000Z',
            replies: [],
          },
        ],
      });
    }
    if (url === '/api/comments/101' && options.method === 'DELETE') {
      return deleteAPromise;
    }
    return jsonResponse({}, 404);
  });

  try {
    await h.flush();
    h.context.openDetail(11);
    await h.flush();

    // Start deleting comment 101 on Note A without awaiting completion yet.
    const deleteTask = h.context.deleteComment(101);
    await h.flush();

    // Switch to Note B while DELETE for Note A is still in flight.
    h.context.openDetail(12);
    await h.flush();
    h.context.startReply(101);
    assert.equal(h.document.getElementById('comment-reply-bar').hidden, false);
    assert.equal(h.document.getElementById('detail-comment-count').textContent, '2');

    // Now resolve DELETE /api/comments/101 for Note A.
    resolveDeleteA(jsonResponse({ ok: true, commentId: 101, noteId: 11, deletedCount: 1, commentCount: 0 }));
    await deleteTask;
    await h.flush();

    // Note B's comments, replyTarget, detail count, and card count must remain untouched.
    const listHtml = h.document.getElementById('comments-list').innerHTML;
    assert.match(listHtml, /Comment on B with colliding id/);
    assert.match(listHtml, /Second comment on B/);
    assert.equal(h.document.getElementById('comment-reply-bar').hidden, false);
    assert.equal(h.document.getElementById('detail-comment-count').textContent, '2');
    assert.equal(h.document.getElementById('detail-comment-stat').textContent, '2');
    assert.equal(getCardCommentCount(h.document, 12), '2');

    // Original Note A's card count must still be updated, and in-flight key cleared.
    assert.equal(getCardCommentCount(h.document, 11), '0');
    assert.equal(vm.runInContext('state.commentDeleteInFlight.has("101")', h.context), false);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});
