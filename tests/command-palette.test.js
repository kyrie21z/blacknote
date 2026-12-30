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
import * as commandPalette from '../src/command-palette.js';

const {
  COMMAND_MRU_STORAGE_KEY,
  COMMAND_MRU_MAX_ITEMS,
  escapeHtml,
  isImeComposingEvent,
  isCommandPaletteShortcut,
  moveActiveIndex,
  fuzzyMatchText,
  buildHighlightHtml,
  rankCommandItems,
  readCommandMru,
  recordCommandMru,
  clearCommandMru,
} = commandPalette;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
const paletteSource = fs.readFileSync(path.join(ROOT, 'src/command-palette.js'), 'utf8');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
  };
}

function createCommandPaletteHarness({
  authenticated = false,
  user = null,
  notes = [],
  tags = [],
  folders = [],
  foldersError = false,
  platform = 'Win32',
  userAgent = 'Mozilla/5.0 (Windows NT 10.0)',
  storage = createMemoryStorage(),
  unreadCount = 0,
} = {}) {
  const elementsById = new Map();
  const documentListeners = new Map();
  const unhandledErrors = [];
  const fetchCalls = [];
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

  let activeElement = null;
  let body;

  function parseDataset(attrs) {
    const dataset = {};
    for (const [k, v] of attrs.entries()) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        dataset[camel] = v;
      }
    }
    return dataset;
  }

  function makeElement(tagName, initialAttrs = {}) {
    const attrs = new Map(Object.entries(initialAttrs));
    const listeners = new Map();
    const classes = new Set((attrs.get('class') || '').split(/\s+/).filter(Boolean));
    let innerHtml = '';
    const el = {
      tagName: tagName.toUpperCase(),
      value: '',
      hidden: attrs.has('hidden'),
      disabled: attrs.has('disabled'),
      isConnected: true,
      scrollTop: 0,
      textContent: '',
      style: {},
      dataset: parseDataset(attrs),
      parentElement: null,
      children: [],
      focusCount: 0,
      scrollIntoViewCalls: [],
      isContentEditable: false,
      get id() { return attrs.get('id') || ''; },
      get innerHTML() { return innerHtml; },
      set innerHTML(html) {
        innerHtml = String(html ?? '');
        el.children = [];
        const childTagRe = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
        let childMatch;
        while ((childMatch = childTagRe.exec(innerHtml)) !== null) {
          const childAttrs = Object.fromEntries(parseAttributes(childMatch[2]));
          const child = makeElement(childMatch[1], childAttrs);
          child.parentElement = el;
          el.children.push(child);
          if (child.id) elementsById.set(child.id, child);
        }
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      hasAttribute(name) { return attrs.has(name); },
      setAttribute(name, val) {
        attrs.set(name, String(val));
        if (name === 'hidden') el.hidden = true;
      },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === 'hidden') el.hidden = false;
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
          shiftKey: false,
          isComposing: false,
          defaultPrevented: false,
          stopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.stopped = true; },
          ...event,
        };
        const handlers = listeners.get(evt.type) || [];
        for (const handler of handlers) {
          handler.call(el, evt);
        }
        return evt;
      },
      click() {
        return el.dispatchEvent({ type: 'click', target: el });
      },
      focus() {
        el.focusCount += 1;
        activeElement = el;
      },
      scrollIntoView(opts) {
        el.scrollIntoViewCalls.push(opts);
      },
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
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] || null;
      },
      querySelectorAll(selector) {
        const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(selector);
        if (testIdMatch) {
          return el.children.filter((c) => c.getAttribute('data-testid') === testIdMatch[1]);
        }
        return [];
      },
      closest(selector) {
        let cur = el;
        while (cur) {
          const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(selector);
          if (testIdMatch && cur.getAttribute('data-testid') === testIdMatch[1]) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      },
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
    };
    return el;
  }

  const tagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(htmlSource)) !== null) {
    const attrs = Object.fromEntries(parseAttributes(match[2]));
    const el = makeElement(match[1], attrs);
    elementsById.set(el.id, el);
  }

  body = makeElement('body');
  activeElement = body;

  const document = {
    body,
    documentElement: makeElement('html'),
    get activeElement() { return activeElement; },
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return makeElement(tag); },
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(handler);
    },
    dispatchKeydown(event) {
      const evt = {
        type: 'keydown',
        key: '',
        target: activeElement || body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...event,
      };
      const handlers = documentListeners.get('keydown') || [];
      for (const handler of handlers) {
        handler.call(document, evt);
      }
      return evt;
    },
    execCommand() { return true; },
  };

  const context = vm.createContext({
    document,
    window: {
      scrollTo() {},
      document,
      localStorage: storage,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    navigator: { platform, userAgent },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    console,
    __blacknoteCommandPalette: commandPalette,
    fetch: async (url) => {
      const urlStr = String(url);
      fetchCalls.push(urlStr);
      if (urlStr === '/api/auth/me') {
        return {
          ok: true,
          status: 200,
          async json() { return { authenticated, user }; },
        };
      }
      if (urlStr === '/api/tags') {
        return {
          ok: true,
          status: 200,
          async json() { return { presetTags: ['LLM', 'Systems'], recommendedTags: ['LLM'], tags }; },
        };
      }
      if (urlStr === '/api/bookmarks/folders') {
        if (foldersError) {
          throw new Error('network error');
        }
        return {
          ok: true,
          status: 200,
          async json() { return { folders, totalBookmarked: folders.reduce((s, f) => s + (f.noteCount || 0), 0) }; },
        };
      }
      if (urlStr.startsWith('/api/notifications/unread-count')) {
        return { ok: true, status: 200, async json() { return { unreadCount }; } };
      }
      if (urlStr.startsWith('/api/notifications')) {
        return { ok: true, status: 200, async json() { return { notifications: [], total: 0, hasMore: false, unreadCount }; } };
      }
      if (urlStr.startsWith('/api/users/')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              user: { id: 10, username: 'alice', isSelf: false, isFollowing: false, stats: { following: 1, followers: 2, likes: 3 } },
              notes: [],
              total: 0,
              hasMore: false,
            };
          },
        };
      }
      if (urlStr.startsWith('/api/notes/')) {
        const idPart = urlStr.split('/')[3].split('?')[0];
        if (urlStr.includes('/comments')) {
          return { ok: true, status: 200, async json() { return { comments: [], total: 0 }; } };
        }
        const found = notes.find((n) => String(n.id) === idPart);
        return { ok: Boolean(found), status: found ? 200 : 404, async json() { return found ? { note: found } : { error: 'not found' }; } };
      }
      if (urlStr.startsWith('/api/notes')) {
        return { ok: true, status: 200, async json() { return { notes, total: notes.length }; } };
      }
      return { ok: true, status: 200, async json() { return {}; } };
    },
    renderMarkdown,
    extractPlainSummary,
    escapeHtml: mdEscapeHtml,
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
    body,
    storage,
    fetchCalls,
    unhandledErrors,
    makeElement,
    setActive(el) { activeElement = el; },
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

test('fuzzyMatchText scores exact > prefix > substring > multi-word > subsequence and handles CJK/EN', () => {
  const exact = fuzzyMatchText('Transformer', 'Transformer');
  const prefix = fuzzyMatchText('Trans', 'Transformer 架构精读');
  const subBoundary = fuzzyMatchText('架构', 'Transformer 架构精读');
  const subMid = fuzzyMatchText('form', 'Transformer 架构精读');
  const multiWord = fuzzyMatchText('Trans 精读', 'Transformer 架构精读');
  const subseq = fuzzyMatchText('tfjd', 'Transformer 架构 精读 jingdu');
  const empty = fuzzyMatchText('   ', 'Anything');
  const miss = fuzzyMatchText('zzzz', 'Transformer');

  assert.equal(exact.matched, true);
  assert.equal(prefix.matched, true);
  assert.equal(subBoundary.matched, true);
  assert.equal(subMid.matched, true);
  assert.equal(multiWord.matched, true);
  assert.equal(subseq.matched, true);
  assert.deepEqual(empty, { matched: true, score: 0, ranges: [] });
  assert.equal(miss.matched, false);

  assert.ok(exact.score > prefix.score, 'exact > prefix');
  assert.ok(prefix.score > subBoundary.score, 'prefix > boundary substring');
  assert.ok(subBoundary.score > subMid.score, 'boundary substring > mid-word substring');
  assert.ok(subMid.score > multiWord.score, 'contiguous substring > multi-word');
  assert.ok(multiWord.score > subseq.score, 'multi-word > ordered subsequence');

  // Case-insensitive CJK + English mixed
  const cjkMix = fuzzyMatchText('llm 推理', '高效 LLM 推理优化');
  assert.equal(cjkMix.matched, true);
  assert.ok(cjkMix.ranges.length >= 1);
  // Ensure ranges are sorted and non-overlapping
  for (let i = 1; i < cjkMix.ranges.length; i += 1) {
    assert.ok(cjkMix.ranges[i][0] > cjkMix.ranges[i - 1][1]);
  }
});

test('buildHighlightHtml strictly escapes XSS payloads in matched and unmatched spans', () => {
  const payload = '<script>alert("xss")</script> & <img src=x onerror=\'boom()\'>';
  const match = fuzzyMatchText('script', payload);
  assert.equal(match.matched, true);
  const html = buildHighlightHtml(payload, match.ranges);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;<mark class="cmd-match">script</mark>&gt;'));
  assert.ok(html.includes('&quot;xss&quot;'));
  assert.ok(html.includes('&#39;boom()&#39;'));
  assert.ok(html.includes('&amp;'));

  // Overlapping ranges are safely merged without duplicating characters
  const merged = buildHighlightHtml('<b>hi</b>', [[0, 3], [1, 5]]);
  assert.equal(merged, '<mark class="cmd-match">&lt;b&gt;hi</mark>&lt;/b&gt;');
  assert.equal(escapeHtml(`a&b<c>d"e'f`), 'a&amp;b&lt;c&gt;d&quot;e&#39;f');
});

test('rankCommandItems prioritizes MRU when empty and title > subtitle/keywords > group when querying', () => {
  const items = [
    { id: 'action:compose', group: '快捷操作', title: '新建笔记', subtitle: 'editor', keywords: ['new'], isQuickAction: true },
    { id: 'action:theme', group: '快捷操作', title: '切换主题', subtitle: 'dark light', keywords: ['theme'], isQuickAction: true },
    { id: 'note:1', group: '笔记', title: 'CUDA Kernel 优化', subtitle: 'gpu memory', keywords: ['nvidia'] },
    { id: 'note:2', group: '笔记', title: '其他笔记', subtitle: 'CUDA 指南', keywords: ['guide'] },
    { id: 'folder:1', group: 'CUDA', title: '收藏夹A', subtitle: 'notes', keywords: [] },
  ];

  // Empty query puts MRU first in exact order, then remaining quick actions, then rest
  const emptyRanked = rankCommandItems(items, '', ['note:2', 'action:theme', 'non-existent']);
  assert.deepEqual(
    emptyRanked.map((r) => r.item.id),
    ['note:2', 'action:theme', 'action:compose', 'note:1', 'folder:1']
  );
  assert.equal(emptyRanked[0].isMru, true);
  assert.equal(emptyRanked[1].isMru, true);
  assert.equal(emptyRanked[2].isMru, false);

  // Non-empty query ranks title > subtitle/keywords > group
  const queryRanked = rankCommandItems(items, 'CUDA', []);
  assert.deepEqual(queryRanked.map((r) => r.item.id), ['note:1', 'note:2', 'folder:1']);

  // MRU breaks ties cleanly
  const tieItems = [
    { id: 'a', group: '笔记', title: 'Alpha', subtitle: '' },
    { id: 'b', group: '笔记', title: 'Alpha', subtitle: '' },
  ];
  const tieRanked = rankCommandItems(tieItems, 'Alpha', ['b']);
  assert.deepEqual(tieRanked.map((r) => r.item.id), ['b', 'a']);
});

test('MRU storage dedupes, caps at 8, and degrades safely on corrupt or throwing storage', () => {
  const storage = createMemoryStorage();
  for (let i = 1; i <= 10; i += 1) {
    recordCommandMru(`cmd:${i}`, storage);
  }
  const capped = readCommandMru(storage);
  assert.equal(capped.length, COMMAND_MRU_MAX_ITEMS);
  assert.equal(COMMAND_MRU_MAX_ITEMS, 8);
  assert.equal(capped[0], 'cmd:10');
  assert.equal(capped[7], 'cmd:3');

  // Re-recording moves existing item to front without duplicating
  const deduped = recordCommandMru('cmd:5', storage);
  assert.equal(deduped.length, 8);
  assert.equal(deduped[0], 'cmd:5');
  assert.equal(deduped.filter((x) => x === 'cmd:5').length, 1);

  clearCommandMru(storage);
  assert.deepEqual(readCommandMru(storage), []);

  // Missing / corrupted / non-array JSON / invalid entries
  assert.deepEqual(readCommandMru(null), []);
  assert.deepEqual(readCommandMru(createMemoryStorage({ [COMMAND_MRU_STORAGE_KEY]: '{broken' })), []);
  assert.deepEqual(readCommandMru(createMemoryStorage({ [COMMAND_MRU_STORAGE_KEY]: '{"a":1}' })), []);
  assert.deepEqual(
    readCommandMru(createMemoryStorage({ [COMMAND_MRU_STORAGE_KEY]: JSON.stringify(['', null, 42, '  ok  ', 'ok']) })),
    ['ok']
  );

  // Throwing storage never throws
  const throwingStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('quota'); },
    removeItem() { throw new Error('readonly'); },
  };
  assert.deepEqual(readCommandMru(throwingStorage), []);
  assert.deepEqual(recordCommandMru('x', throwingStorage), ['x']);
  assert.doesNotThrow(() => clearCommandMru(throwingStorage));
});

test('moveActiveIndex, isImeComposingEvent, and isCommandPaletteShortcut handle boundaries and IME', () => {
  assert.equal(moveActiveIndex(0, -1, 0), -1);
  assert.equal(moveActiveIndex(0, 1, 0), -1);
  assert.equal(moveActiveIndex(0, -1, 3), 2);
  assert.equal(moveActiveIndex(2, 1, 3), 0);
  assert.equal(moveActiveIndex(0, -1, 3, { loop: false }), 0);
  assert.equal(moveActiveIndex(2, 1, 3, { loop: false }), 2);

  assert.equal(isImeComposingEvent({ isComposing: true }), true);
  assert.equal(isImeComposingEvent({ keyCode: 229 }), true);
  assert.equal(isImeComposingEvent({ which: 229 }), true);
  assert.equal(isImeComposingEvent({ isComposing: false, keyCode: 75 }), false);

  assert.equal(isCommandPaletteShortcut({ ctrlKey: true, key: 'k' }), true);
  assert.equal(isCommandPaletteShortcut({ metaKey: true, key: 'K' }), true);
  assert.equal(isCommandPaletteShortcut({ ctrlKey: true, shiftKey: true, key: 'k' }), false);
  assert.equal(isCommandPaletteShortcut({ ctrlKey: true, altKey: true, key: 'k' }), false);
  assert.equal(isCommandPaletteShortcut({ ctrlKey: true, key: 'k', isComposing: true }), false);
  assert.equal(isCommandPaletteShortcut({ metaKey: true, key: 'k', keyCode: 229 }), false);
  assert.equal(isCommandPaletteShortcut({ key: 'k' }), false);
});

test('GET /shared/command-palette.js serves HTTP 200 application/javascript with zero Node imports', async () => {
  assert.ok(!/from\s+['"]node:/.test(paletteSource), 'src/command-palette.js must have zero Node imports');
  assert.ok(!/\brequire\s*\(/.test(paletteSource), 'src/command-palette.js must not use require()');

  const tmpUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blacknote-cmd-test-'));
  const { server, db } = createApp({ dbPath: ':memory:', uploadsDir: tmpUploadsDir, seed: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/shared/command-palette.js`, resolve).on('error', reject);
    });
    const chunks = [];
    for await (const c of res) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type'] || ''), /application\/javascript/i);
    assert.ok(body.includes('export function fuzzyMatchText'));
    assert.ok(body.includes('export function rankCommandItems'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpUploadsDir, { recursive: true, force: true });
  }
});

test('Ctrl+K / Cmd+K toggles command palette, focuses input, updates aria-expanded, and adapts Mac hint', async () => {
  const hWin = createCommandPaletteHarness({ platform: 'Win32' });
  try {
    await hWin.flush();
    assert.equal(hWin.document.getElementById('cmd-trigger-kbd').textContent, 'Ctrl K');

    const trigger = hWin.document.getElementById('open-command-palette-btn');
    const modal = hWin.document.getElementById('command-palette-modal');
    const input = hWin.document.getElementById('command-palette-input');
    trigger.focus();

    const openEvt = hWin.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: trigger });
    assert.equal(openEvt.defaultPrevented, true);
    assert.equal(modal.hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(hWin.document.activeElement, input);

    const closeEvt = hWin.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: input });
    assert.equal(closeEvt.defaultPrevented, true);
    assert.equal(modal.hidden, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(hWin.document.activeElement, trigger);

    // Click button opens as well
    trigger.click();
    assert.equal(modal.hidden, false);
    assert.equal(hWin.unhandledErrors.length, 0);
  } finally {
    hWin.cleanup();
  }

  const hMac = createCommandPaletteHarness({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' });
  try {
    await hMac.flush();
    assert.equal(hMac.document.getElementById('cmd-trigger-kbd').textContent, '⌘K');
    const evt = hMac.document.dispatchKeydown({ metaKey: true, key: 'K', target: hMac.body });
    assert.equal(evt.defaultPrevented, true);
    assert.equal(hMac.document.getElementById('command-palette-modal').hidden, false);
  } finally {
    hMac.cleanup();
  }
});

test('fuzzy search escapes XSS, arrow keys loop & scrollIntoView, Enter executes and records MRU', async () => {
  const xssNotes = [
    {
      id: 99,
      title: 'XSS <script>alert(1)</script> Note',
      content: '<img src=x onerror=alert(2)> summary',
      authorId: 10,
      authorUsername: 'alice',
      tags: ['LLM'],
    },
  ];
  const h = createCommandPaletteHarness({ notes: xssNotes, tags: [{ tag: 'LLM', count: 1 }] });
  try {
    await h.flush();
    h.document.dispatchKeydown({ ctrlKey: true, key: 'k' });
    await h.flush();

    const input = h.document.getElementById('command-palette-input');
    const list = h.document.getElementById('command-palette-list');

    input.value = 'script';
    input.dispatchEvent({ type: 'input' });
    assert.ok(list.innerHTML.includes('<mark class="cmd-match">script</mark>'));
    assert.ok(!list.innerHTML.includes('<script>'));
    assert.ok(!list.innerHTML.includes('<img src=x'));

    // Clear query to test arrow looping across all items
    input.value = '';
    input.dispatchEvent({ type: 'input' });
    const items = list.querySelectorAll('[data-testid="cmd-palette-item"]');
    assert.ok(items.length >= 4);

    // ArrowUp from 0 wraps to last item
    input.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });
    assert.equal(input.getAttribute('aria-activedescendant'), `cmd-palette-option-${items.length - 1}`);
    assert.equal(items[items.length - 1].scrollIntoViewCalls.length, 1);

    // ArrowDown wraps back to 0
    input.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    assert.equal(input.getAttribute('aria-activedescendant'), 'cmd-palette-option-0');

    // Search theme toggle and press Enter -> toggles theme, records MRU
    input.value = '切换主题';
    input.dispatchEvent({ type: 'input' });
    const beforeTheme = h.document.documentElement.getAttribute('data-theme');
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await h.flush();
    const afterTheme = h.document.documentElement.getAttribute('data-theme');
    assert.notEqual(beforeTheme, afterTheme);
    assert.equal(h.document.getElementById('command-palette-modal').hidden, true);
    assert.deepEqual(readCommandMru(h.storage)[0], 'action:toggle-theme');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('Tab / Shift+Tab focus trap stays strictly inside command palette panel', async () => {
  const h = createCommandPaletteHarness();
  try {
    await h.flush();
    h.document.dispatchKeydown({ ctrlKey: true, key: 'k' });
    await h.flush();

    const input = h.document.getElementById('command-palette-input');
    const items = h.document.getElementById('command-palette-list').querySelectorAll('[data-testid="cmd-palette-item"]');
    const lastItem = items[items.length - 1];

    // Shift+Tab on first focusable wraps to last item
    input.focus();
    const backEvt = h.document.dispatchKeydown({ key: 'Tab', shiftKey: true, target: input });
    assert.equal(backEvt.defaultPrevented, true);
    assert.equal(h.document.activeElement, lastItem);

    // Tab on last focusable wraps to input
    const fwdEvt = h.document.dispatchKeydown({ key: 'Tab', shiftKey: false, target: lastItem });
    assert.equal(fwdEvt.defaultPrevented, true);
    assert.equal(h.document.activeElement, input);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('Esc restores previous focus and falls back safely when previous focus is detached or hidden', async () => {
  const h = createCommandPaletteHarness();
  try {
    await h.flush();
    const searchInput = h.document.getElementById('search-input');
    const triggerBtn = h.document.getElementById('open-command-palette-btn');

    // Case 1: valid previous focus restored
    searchInput.focus();
    h.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: searchInput });
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(h.document.activeElement, searchInput);

    // Case 2: detached previous focus falls back to trigger button
    const detachedBtn = h.makeElement('button');
    detachedBtn.focus();
    h.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: detachedBtn });
    detachedBtn.isConnected = false;
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(h.document.activeElement, triggerBtn);

    // Case 3: hidden previous focus and hidden trigger fall back to search input
    const hiddenBtn = h.makeElement('button');
    hiddenBtn.focus();
    h.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: hiddenBtn });
    hiddenBtn.hidden = true;
    triggerBtn.hidden = true;
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(h.document.activeElement, searchInput);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('actions opening new modals do not steal focus back to trigger button', async () => {
  // Logged-out: compose & notifications guide to auth modal
  const hOut = createCommandPaletteHarness({ authenticated: false });
  try {
    await hOut.flush();
    const trigger = hOut.document.getElementById('open-command-palette-btn');
    trigger.focus();
    hOut.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: trigger });
    const input = hOut.document.getElementById('command-palette-input');
    input.value = '打开通知中心';
    input.dispatchEvent({ type: 'input' });
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await hOut.flush();
    assert.equal(hOut.document.getElementById('command-palette-modal').hidden, true);
    assert.equal(hOut.document.getElementById('auth-modal').hidden, false);
    assert.notEqual(hOut.document.activeElement, trigger);

    // Also test 新建笔记 logged out
    hOut.context.closeModal();
    trigger.focus();
    hOut.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: trigger });
    input.value = '新建笔记';
    input.dispatchEvent({ type: 'input' });
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await hOut.flush();
    assert.equal(hOut.document.getElementById('auth-modal').hidden, false);
    assert.notEqual(hOut.document.activeElement, trigger);
  } finally {
    hOut.cleanup();
  }

  // Logged-in: compose, notifications, note detail keep new modal active
  const hIn = createCommandPaletteHarness({
    authenticated: true,
    user: { id: 1, username: 'bob' },
    notes: [{ id: 7, title: 'My Note', content: 'Body', authorId: 10, authorUsername: 'alice', tags: ['LLM'] }],
    foldersError: true,
  });
  try {
    await hIn.flush();
    const trigger = hIn.document.getElementById('open-command-palette-btn');
    const input = hIn.document.getElementById('command-palette-input');

    // Folder fetch failure degrades cleanly without unhandled errors
    trigger.focus();
    hIn.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: trigger });
    await hIn.flush();
    assert.equal(hIn.document.getElementById('command-palette-modal').hidden, false);

    // Execute 新建笔记
    input.value = '新建笔记';
    input.dispatchEvent({ type: 'input' });
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await hIn.flush();
    assert.equal(hIn.document.getElementById('compose-modal').hidden, false);
    assert.equal(hIn.document.activeElement, hIn.document.getElementById('compose-title'));
    hIn.context.closeModal();

    // Execute 打开通知中心
    trigger.focus();
    hIn.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: trigger });
    input.value = '打开通知中心';
    input.dispatchEvent({ type: 'input' });
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await hIn.flush();
    assert.equal(hIn.document.getElementById('notifications-modal').hidden, false);
    assert.notEqual(hIn.document.activeElement, trigger);
    hIn.context.closeModal();

    // Execute note open
    trigger.focus();
    hIn.document.dispatchKeydown({ ctrlKey: true, key: 'k', target: trigger });
    input.value = 'My Note';
    input.dispatchEvent({ type: 'input' });
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await hIn.flush();
    assert.equal(hIn.document.getElementById('detail-modal').hidden, false);
    assert.notEqual(hIn.document.activeElement, trigger);
    assert.equal(hIn.unhandledErrors.length, 0);
  } finally {
    hIn.cleanup();
  }
});

test('mutex blocks Ctrl+K in lightbox/delete-confirm, Esc closes only top layer, IME guards apply', async () => {
  const h = createCommandPaletteHarness({
    notes: [{ id: 1, title: 'Note 1', content: 'Hello', authorId: 1, authorUsername: 'a', tags: [] }],
  });
  try {
    await h.flush();
    const paletteModal = h.document.getElementById('command-palette-modal');
    const detailModal = h.document.getElementById('detail-modal');
    const deleteConfirm = h.document.getElementById('detail-delete-confirm');
    const searchInput = h.document.getElementById('search-input');

    // Lightbox blocks Ctrl+K
    vm.runInContext('state.lightboxOpen = true;', h.context);
    assert.equal(h.document.dispatchKeydown({ ctrlKey: true, key: 'k' }).defaultPrevented, false);
    assert.equal(paletteModal.hidden, true);
    vm.runInContext('state.lightboxOpen = false;', h.context);

    // Delete confirm visible blocks Ctrl+K
    h.context.openDetail(1);
    deleteConfirm.hidden = false;
    assert.equal(h.document.dispatchKeydown({ ctrlKey: true, key: 'k' }).defaultPrevented, false);
    assert.equal(paletteModal.hidden, true);
    deleteConfirm.hidden = true;

    // Layered Esc closes ONLY command palette, leaving detail modal open
    h.document.dispatchKeydown({ ctrlKey: true, key: 'k' });
    assert.equal(paletteModal.hidden, false);
    assert.equal(detailModal.hidden, false);
    // Slash blocked while command palette open
    assert.equal(h.document.dispatchKeydown({ key: '/', target: h.body }).defaultPrevented, false);
    // IME composition blocks Enter & ArrowDown inside palette
    const input = h.document.getElementById('command-palette-input');
    input.value = '切换主题';
    input.dispatchEvent({ type: 'input' });
    assert.equal(input.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true }).defaultPrevented, false);
    assert.equal(input.dispatchEvent({ type: 'keydown', key: 'ArrowDown', keyCode: 229 }).defaultPrevented, false);
    assert.equal(paletteModal.hidden, false);

    // Esc closes ONLY palette
    h.document.dispatchKeydown({ key: 'Escape' });
    assert.equal(paletteModal.hidden, true);
    assert.equal(detailModal.hidden, false);

    // Close detail modal; IME blocks Ctrl+K and /; normal / still focuses search
    h.context.closeModal();
    assert.equal(h.document.dispatchKeydown({ ctrlKey: true, key: 'k', isComposing: true }).defaultPrevented, false);
    assert.equal(h.document.dispatchKeydown({ ctrlKey: true, key: 'k', keyCode: 229 }).defaultPrevented, false);
    assert.equal(h.document.dispatchKeydown({ key: '/', keyCode: 229, target: h.body }).defaultPrevented, false);

    const slashEvt = h.document.dispatchKeydown({ key: '/', target: h.body });
    assert.equal(slashEvt.defaultPrevented, true);
    assert.equal(h.document.activeElement, searchInput);
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});

test('CSS contract: strictly grayscale hex literals, z-index 220 > lightbox 200, <= 699px hides .cmd-trigger-kbd', () => {
  const hexes = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const hex of hexes) {
    const raw = hex.slice(1);
    const expanded = raw.length === 3
      ? raw.split('').map((c) => c + c).join('')
      : raw.slice(0, 6);
    const r = expanded.slice(0, 2).toLowerCase();
    const g = expanded.slice(2, 4).toLowerCase();
    const b = expanded.slice(4, 6).toLowerCase();
    assert.equal(r === g && g === b, true, `non-grayscale hex literal in public/styles.css: ${hex}`);
  }

  const paletteOverlayMatch = cssSource.match(/\.cmd-palette-overlay\s*\{[^}]*z-index:\s*(\d+)/);
  const lightboxOverlayMatch = cssSource.match(/\.lightbox-overlay\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(paletteOverlayMatch, 'missing .cmd-palette-overlay z-index');
  assert.ok(lightboxOverlayMatch, 'missing .lightbox-overlay z-index');
  assert.equal(Number(paletteOverlayMatch[1]), 220);
  assert.ok(Number(paletteOverlayMatch[1]) > Number(lightboxOverlayMatch[1]));

  const mobileMatch = cssSource.match(/@media\s*\(max-width:\s*699px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mobileMatch, 'missing @media (max-width: 699px) block');
  assert.match(mobileMatch[1], /\.cmd-trigger-kbd\s*\{\s*display:\s*none;\s*\}/);
});
