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

function createAppHarness(fetchImpl = async () => ({
  ok: true,
  status: 200,
  async json() { return {}; },
})) {
  const elementsById = new Map();
  const unhandledErrors = [];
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
    const el = {
      tagName: tagName.toUpperCase(),
      value: '',
      hidden: attrs.has('hidden'),
      disabled: false,
      scrollTop: 0,
      textContent: '',
      get innerHTML() { return innerHtml; },
      set innerHTML(html) {
        innerHtml = String(html ?? '');
        const childTagRe = /<([a-z][a-z0-9-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi;
        let childMatch;
        while ((childMatch = childTagRe.exec(innerHtml)) !== null) {
          const childAttrs = Object.fromEntries(parseAttributes(childMatch[2]));
          const child = makeElement(childMatch[1], childAttrs);
          if (child.id) elementsById.set(child.id, child);
        }
      },
      style: {},
      dataset: {},
      parentElement: null,
      children: [],
      get id() { return attrs.get('id') || ''; },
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
      focus() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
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

  const document = {
    body: makeElement('body'),
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return makeElement(tag); },
    addEventListener() {},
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
    fetch: async (url, options = {}) => fetchImpl(String(url), options),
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
    unhandledErrors,
    async flush() {
      for (let i = 0; i < 6; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    cleanup() {
      process.off('unhandledRejection', onUnhandled);
    },
  };
}

test('estimateReadingTime enforces minimum 1 minute for empty, whitespace, nullish, and short inputs', () => {
  assert.equal(estimateReadingTime(''), 1);
  assert.equal(estimateReadingTime('   \n\t  '), 1);
  assert.equal(estimateReadingTime(null), 1);
  assert.equal(estimateReadingTime(undefined), 1);
  assert.equal(estimateReadingTime('---'), 1);
  assert.equal(estimateReadingTime('简短笔记'), 1);
  assert.equal(estimateReadingTime('Hello world'), 1);
});

test('estimateReadingTime applies exact integer rounding boundaries for Chinese, English, and mixed text', () => {
  // Pure Chinese: 300 CJK chars/min
  assert.equal(estimateReadingTime('汉'.repeat(300)), 1);
  assert.equal(estimateReadingTime('汉'.repeat(301)), 2);
  assert.equal(estimateReadingTime('汉'.repeat(600)), 2);
  assert.equal(estimateReadingTime('汉'.repeat(601)), 3);

  // Pure English: 200 words/min
  assert.equal(estimateReadingTime(Array(200).fill('word').join(' ')), 1);
  assert.equal(estimateReadingTime(Array(201).fill('word').join(' ')), 2);
  assert.equal(estimateReadingTime(Array(400).fill('word').join(' ')), 2);
  assert.equal(estimateReadingTime(Array(401).fill('word').join(' ')), 3);

  // Mixed exact boundary: 150 CJK (0.5 min) + 100 EN (0.5 min) = 1.0 min
  const mixedExact = `${'中'.repeat(150)} ${Array(100).fill('token').join(' ')}`;
  assert.equal(estimateReadingTime(mixedExact), 1);

  const mixedOverEn = `${'中'.repeat(150)} ${Array(101).fill('token').join(' ')}`;
  assert.equal(estimateReadingTime(mixedOverEn), 2);

  const mixedOverCjk = `${'中'.repeat(151)} ${Array(100).fill('token').join(' ')}`;
  assert.equal(estimateReadingTime(mixedOverCjk), 2);
});

test('estimateReadingTime counts fenced code blocks and inline code without truncation and strips markdown syntax', () => {
  // A long fenced code block exceeds extractPlainSummary's 60-char snippet cap,
  // but must be fully counted in estimateReadingTime.
  const codeLines = Array.from({ length: 11 }, (_, i) =>
    Array.from({ length: 20 }, (__, j) => `var_${i}_${j}`).join(' ')
  ).join('\n');
  const fencedMd = `# 标题\n\n\`\`\`js\n${codeLines}\n\`\`\``;
  // 2 CJK chars + 220 code words => (4 + 660) / 600 = 1.106... => 2 min
  assert.equal(estimateReadingTime(fencedMd), 2);

  // Inline code counts too
  const inlineCodeMd = Array(201).fill('`foo_bar`').join(' ');
  assert.equal(estimateReadingTime(inlineCodeMd), 2);

  // Link URLs and markdown punctuation alone must not inflate reading time
  const linkOnlyMd = Array.from(
    { length: 150 },
    () => '[a](https://example.com/very/long/path/with/many/segments/for/testing)'
  ).join(' ');
  assert.equal(estimateReadingTime(linkOnlyMd), 1);

  // Preserves identifiers like C#, F#, foo_bar_baz cleanly
  assert.equal(extractPlainSummary('# C# 与 F# 中的 foo_bar_baz ##'), 'C# 与 F# 中的 foo_bar_baz');
  assert.equal(estimateReadingTime('# C# 与 F# 中的 foo_bar_baz ##'), 1);
});

test('estimateReadingTime handles mixed CJK adjacent to English tokens and ignores pure CJK punctuation', () => {
  const punctuationOnly = '，。！？、；：“”‘’（）【】《》—…'.repeat(50);
  assert.equal(estimateReadingTime(punctuationOnly), 1);

  const adjacentMixed = Array(101).fill('foo中文bar').join(' ');
  // 202 CJK chars (404) + 202 EN tokens (606) = 1010 / 600 => 2 min
  assert.equal(estimateReadingTime(adjacentMixed), 2);
});

test('formatReadingTime formats Chinese display labels and normalizes invalid values to 1', () => {
  assert.equal(formatReadingTime(1), '约 1 分钟');
  assert.equal(formatReadingTime(2), '约 2 分钟');
  assert.equal(formatReadingTime(15), '约 15 分钟');
  assert.equal(formatReadingTime(1.2), '约 2 分钟');
  assert.equal(formatReadingTime(0), '约 1 分钟');
  assert.equal(formatReadingTime(-5), '约 1 分钟');
  assert.equal(formatReadingTime(NaN), '约 1 分钟');
  assert.equal(formatReadingTime(Infinity), '约 1 分钟');
  assert.equal(formatReadingTime(undefined), '约 1 分钟');
  assert.equal(formatReadingTime(null), '约 1 分钟');
});

test('renderCard and renderDetail display reading time preferring note.content over note.summary', async () => {
  const h = createAppHarness(async (url) => {
    if (url === '/api/auth/me') return { ok: true, status: 200, async json() { return { authenticated: false, user: null }; } };
    if (url === '/api/tags') return { ok: true, status: 200, async json() { return { presetTags: [], recommendedTags: [], tags: [] }; } };
    if (url.startsWith('/api/notes?')) return { ok: true, status: 200, async json() { return { notes: [], total: 0 }; } };
    return { ok: false, status: 404, async json() { return {}; } };
  });

  try {
    await h.flush();

    const longContent = Array(420).fill('word').join(' '); // 3 min
    const shortSummary = 'short summary'; // 1 min
    const noteWithContent = {
      id: 1,
      title: 'Full Content Note',
      content: longContent,
      summary: shortSummary,
      tags: ['Systems'],
      authorUsername: 'alice',
      createdAt: '2025-01-01T00:00:00.000Z',
      likeCount: 2,
      liked: false,
    };

    const cardWithContent = h.context.renderCard(noteWithContent);
    assert.match(cardWithContent, /class="card-reading-time"[^>]*>约 3 分钟</);
    h.context.renderDetail(noteWithContent);
    assert.equal(h.document.getElementById('detail-reading-time').textContent, '约 3 分钟');

    // Missing content falls back to summary
    const longSummary = '文'.repeat(350); // 2 min
    const noteSummaryOnly = {
      id: 2,
      title: 'Summary Fallback Note',
      content: '',
      summary: longSummary,
      tags: ['LLM'],
      authorUsername: 'bob',
      createdAt: '2025-01-02T00:00:00.000Z',
      likeCount: 0,
      liked: false,
    };

    const cardFallback = h.context.renderCard(noteSummaryOnly);
    assert.match(cardFallback, /class="card-reading-time"[^>]*>约 2 分钟</);
    h.context.renderDetail(noteSummaryOnly);
    assert.equal(h.document.getElementById('detail-reading-time').textContent, '约 2 分钟');

    // Whitespace-only content also falls back to summary
    const noteWhitespaceContent = { ...noteSummaryOnly, content: '   \n  ' };
    const cardWhitespaceFallback = h.context.renderCard(noteWhitespaceContent);
    assert.match(cardWhitespaceFallback, /class="card-reading-time"[^>]*>约 2 分钟</);
    h.context.renderDetail(noteWhitespaceContent);
    assert.equal(h.document.getElementById('detail-reading-time').textContent, '约 2 分钟');

    // Empty detail clears reading time
    h.context.renderDetail(null, true);
    assert.equal(h.document.getElementById('detail-reading-time').textContent, '');
    assert.equal(h.unhandledErrors.length, 0);
  } finally {
    h.cleanup();
  }
});
