import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import {
  renderMarkdown,
  extractPlainSummary,
  escapeHtml,
  estimateReadingTime,
  formatReadingTime,
  normalizeCodeLanguage,
  highlightCodeHtml,
  createHeadingSlug,
} from '../src/markdown.js';
import {
  PNG_SIGNATURE,
  isValidPngBytes,
  sanitizeExportFilename,
  extractCardSummary,
  extractCodeBlocks,
  selectPrimaryCodeBlock,
  countNoteStats,
  createDefaultMeasureFn,
  wrapMixedText,
  truncateSingleLine,
  getCardPalette,
  layoutCardSpec,
  renderCardToCanvas,
  canvasToPngBlob,
  copyPngBlobToClipboard,
} from '../src/card-export.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const cardExportSource = fs.readFileSync(path.join(ROOT, 'src/card-export.js'), 'utf8');

// Minimal valid 1x1 PNG (67 bytes, real IHDR width=1, height=1).
const MINIMAL_VALID_PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
);

function makeValidPngBytesWithSize(width, height) {
  const bytes = new Uint8Array(MINIMAL_VALID_PNG_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

/* ---------- 1. extractCardSummary & countNoteStats ---------- */

test('extractCardSummary prefers content, strips fenced code blocks, preserves C#/F#/snake_case, and truncates with …', () => {
  const noteWithCode = {
    content: [
      '# 深入理解 C# 与 F# 运行时',
      '',
      '本文介绍 `snake_case_var` 与异步任务调度原理。',
      '',
      '```js',
      'const secret = "should_not_dominate_summary";',
      'console.log(secret);',
      '```',
      '',
      '结语：合理设计并发模型可显著降低延迟。',
    ].join('\n'),
    summary: '旧摘要',
  };

  const summary = extractCardSummary(noteWithCode, 420);
  assert.ok(summary.includes('C#'), `expected C# preserved in: ${summary}`);
  assert.ok(summary.includes('F#'), `expected F# preserved in: ${summary}`);
  assert.ok(summary.includes('snake_case_var'), `expected snake_case_var preserved in: ${summary}`);
  assert.ok(summary.includes('结语'), `expected trailing prose in: ${summary}`);
  assert.equal(summary.includes('should_not_dominate_summary'), false);
  assert.equal(summary.includes('旧摘要'), false);

  // Falls back to note.summary when content is blank.
  assert.equal(extractCardSummary({ content: '   ', summary: '来自摘要字段' }), '来自摘要字段');

  // Code-only note falls back gracefully to extractPlainSummary.
  const codeOnly = {
    content: '```python\ndef hello():\n    return "world"\n```',
  };
  const codeOnlySummary = extractCardSummary(codeOnly, 120);
  assert.ok(codeOnlySummary.includes('hello'), `expected fallback code summary, got: ${codeOnlySummary}`);

  // Truncation appends ellipsis cleanly.
  const longNote = { content: '深度学习推理优化'.repeat(40) };
  const truncated = extractCardSummary(longNote, 30);
  assert.equal(truncated.length, 30);
  assert.equal(truncated.endsWith('…'), true);
});

test('countNoteStats returns consistent charCount, minutes, readingTimeLabel, and statsLabel', () => {
  const note = { content: '人工智能技术笔记 with two words' };
  const stats = countNoteStats(note);
  assert.equal(stats.charCount, 8 + 3); // 8 CJK chars + 3 English words ('with', 'two', 'words')
  assert.equal(stats.minutes, estimateReadingTime(note.content));
  assert.equal(stats.readingTimeLabel, formatReadingTime(stats.minutes));
  assert.equal(stats.statsLabel, `${stats.charCount} 字 · ${stats.readingTimeLabel}`);
});

/* ---------- 2. extractCodeBlocks & selectPrimaryCodeBlock ---------- */

test('extractCodeBlocks handles multiple blocks, language aliases, unlabeled, unclosed, CRLF', () => {
  const md = [
    '说明文字',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '```',
    'plain line 1',
    'plain line 2',
    '```',
    '',
    '```py',
    'def add(x, y):',
    '    return x + y',
  ].join('\r\n');

  const blocks = extractCodeBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].lang, 'js');
  assert.equal(blocks[0].canonicalLang, 'javascript');
  assert.equal(blocks[0].code, 'const a = 1;');
  assert.equal(blocks[0].lineCount, 1);

  assert.equal(blocks[1].lang, '');
  assert.equal(blocks[1].canonicalLang, '');
  assert.equal(blocks[1].lineCount, 2);

  assert.equal(blocks[2].lang, 'py');
  assert.equal(blocks[2].canonicalLang, 'python');
  assert.equal(blocks[2].code, 'def add(x, y):\n    return x + y');
  assert.equal(blocks[2].lineCount, 2);
});

test('selectPrimaryCodeBlock picks best non-empty block and returns null when none exist', () => {
  assert.equal(selectPrimaryCodeBlock('纯文本笔记，没有任何代码块。'), null);
  assert.equal(selectPrimaryCodeBlock('```js\n   \n```'), null);

  // Skips empty first block and trivial unlabeled block to pick recognized language block.
  const md = [
    '```js',
    '',
    '```',
    '',
    '```',
    'echo hi',
    '```',
    '',
    '```ts',
    'export const ok: boolean = true;',
    '```',
  ].join('\n');

  const primary = selectPrimaryCodeBlock(md);
  assert.ok(primary);
  assert.equal(primary.canonicalLang, 'typescript');
  assert.equal(primary.code, 'export const ok: boolean = true;');

  // Unlabeled-only note still returns the first non-empty block.
  const unlabeledOnly = selectPrimaryCodeBlock('```\nhello world\n```');
  assert.ok(unlabeledOnly);
  assert.equal(unlabeledOnly.code, 'hello world');
});

/* ---------- 3. wrapMixedText & truncateSingleLine ---------- */

test('wrapMixedText and truncateSingleLine enforce <= maxWidth for CJK, English, mixed, overlong URLs, newlines, and maxLines', () => {
  const fontSize = 15;
  const measure = createDefaultMeasureFn(fontSize);
  const maxWidth = 180;

  const samples = [
    '这是一段非常长的纯中文技术笔记用于测试自动换行与边界约束是否严格成立。',
    'Minimalist monochrome typography makes technical writing calm and readable.',
    '结合 Transformer Attention 与 KV-Cache 量化策略，在 superlongidentifierwithoutanyspacesatall123456 场景下保持低延迟。\n第二段 https://example.com/very/long/path/to/some/resource/that/must/wrap/cleanly',
  ];

  for (const text of samples) {
    const lines = wrapMixedText(text, maxWidth, measure, { fontSize });
    assert.ok(lines.length >= 2, `expected wrapping for: ${text}`);
    for (const line of lines) {
      assert.ok(
        measure(line) <= maxWidth + 1e-6,
        `line exceeded maxWidth (${measure(line)} > ${maxWidth}): "${line}"`
      );
    }
  }

  // Explicit newlines preserved as separate lines.
  const paraLines = wrapMixedText('第一行\n第二行\n第三行', 400, measure, { fontSize });
  assert.deepEqual(paraLines, ['第一行', '第二行', '第三行']);

  // maxLines truncates with ellipsis while keeping width <= maxWidth.
  const capped = wrapMixedText(
    '深度学习推理优化涉及算子融合、量化、批处理调度与显存复用等多项关键工程技术。',
    160,
    measure,
    { fontSize, maxLines: 2 }
  );
  assert.equal(capped.length, 2);
  assert.equal(capped[1].endsWith('…'), true);
  assert.ok(measure(capped[1]) <= 160 + 1e-6);

  // truncateSingleLine invariant.
  const clipped = truncateSingleLine('超长标题用于检验单行截断是否严格不超过最大宽度限制', 140, measure);
  assert.equal(clipped.endsWith('…'), true);
  assert.ok(measure(clipped) <= 140 + 1e-6);
});

/* ---------- 4. getCardPalette & layoutCardSpec ---------- */

test('getCardPalette returns strictly grayscale hex literals for light and dark', () => {
  for (const theme of ['light', 'dark']) {
    const palette = getCardPalette(theme);
    assert.equal(palette.theme, theme);
    for (const [key, value] of Object.entries(palette)) {
      if (typeof value === 'string' && value.startsWith('#')) {
        const raw = value.slice(1);
        assert.equal(raw.length, 6, `expected 6-digit hex for ${theme}.${key}: ${value}`);
        const r = raw.slice(0, 2).toLowerCase();
        const g = raw.slice(2, 4).toLowerCase();
        const b = raw.slice(4, 6).toLowerCase();
        assert.equal(r === g && g === b, true, `non-grayscale palette color ${theme}.${key}: ${value}`);
      }
    }
  }
});

test('layoutCardSpec covers summary/code, light/dark, 2x DPI, height bounds, fallback, and long code truncation', () => {
  const richNote = {
    title: '实现极简黑白技术知识卡片导出引擎',
    authorUsername: 'alice',
    createdAt: '2025-05-01T12:00:00.000Z',
    tags: ['Systems', 'Canvas', 'Typography', 'PNG', 'ExtraTag'],
    content: [
      '通过原生 Canvas 2D API 渲染高对比度黑白知识卡片。',
      '',
      '```javascript',
      ...Array.from({ length: 80 }, (_, i) => `const value_${i} = ${i} * 2; // line ${i + 1}`),
      '```',
    ].join('\n'),
  };

  const summarySpec = layoutCardSpec(richNote, {
    layout: 'summary',
    theme: 'light',
    width: 640,
    dpr: 2,
    minLogicalHeight: 420,
    maxLogicalHeight: 1600,
  });
  assert.equal(summarySpec.effectiveLayout, 'summary');
  assert.equal(summarySpec.fallbackReason, '');
  assert.equal(summarySpec.pixelWidth, summarySpec.logicalWidth * 2);
  assert.equal(summarySpec.pixelHeight, summarySpec.logicalHeight * 2);
  assert.ok(summarySpec.logicalHeight >= 420 && summarySpec.logicalHeight <= 1600);
  assert.equal(summarySpec.tags.length, 4);
  assert.equal(summarySpec.footerBrand, 'BLACKNOTE');
  assert.equal(summarySpec.authorLabel, '@alice');

  const codeSpec = layoutCardSpec(richNote, {
    layout: 'code',
    theme: 'dark',
    width: 640,
    dpr: 2,
    minLogicalHeight: 420,
    maxLogicalHeight: 1600,
    maxCodeLines: 30,
  });
  assert.equal(codeSpec.effectiveLayout, 'code');
  assert.equal(codeSpec.hasCodeBlock, true);
  assert.equal(codeSpec.theme, 'dark');
  assert.equal(codeSpec.pixelWidth, 1280);
  assert.equal(codeSpec.pixelHeight, codeSpec.logicalHeight * 2);
  assert.ok(codeSpec.logicalHeight >= 420 && codeSpec.logicalHeight <= 1600);
  assert.ok(codeSpec.codeBlock);
  assert.equal(codeSpec.codeBlock.langLabel, 'JAVASCRIPT');
  assert.equal(codeSpec.codeBlock.truncated, true);
  assert.equal(codeSpec.codeBlock.omittedLines, 50);
  assert.equal(codeSpec.codeBlock.truncationNotice, '... 已省略 50 行');
  assert.ok(codeSpec.codeBlock.lines.length === 30);
  assert.ok(codeSpec.codeBlock.lines[0].tokens.some((t) => t.type === 'keyword'));

  // Code-less note gracefully falls back to summary card with hint message.
  const proseOnly = {
    title: '纯文字思考笔记',
    authorUsername: 'bob',
    content: '没有代码块的笔记在切换代码海报时应自动降级为摘要卡片。',
  };
  const fallbackSpec = layoutCardSpec(proseOnly, { layout: 'code', theme: 'light' });
  assert.equal(fallbackSpec.layout, 'code');
  assert.equal(fallbackSpec.effectiveLayout, 'summary');
  assert.equal(fallbackSpec.hasCodeBlock, false);
  assert.ok(fallbackSpec.fallbackReason.includes('自动降级'));
});

/* ---------- 5. sanitizeExportFilename ---------- */

test('sanitizeExportFilename strips illegal/control chars, preserves CJK, caps length, applies fallback and suffix', () => {
  assert.equal(sanitizeExportFilename('深入理解 KV-Cache / 推理优化: v2?'), '深入理解-KV-Cache-推理优化-v2-card.png');
  assert.equal(sanitizeExportFilename('二分查找\u0000模板<code*>', 'code'), '二分查找-模板-code-code.png');
  assert.equal(sanitizeExportFilename('   ///:::**   ', 'summary'), 'blacknote-note-card.png');
  assert.equal(sanitizeExportFilename('', 'code'), 'blacknote-note-code.png');

  const overlong = '极简黑白技术笔记'.repeat(20);
  const sanitized = sanitizeExportFilename(overlong, 'summary');
  assert.equal(sanitized.endsWith('-card.png'), true);
  const base = sanitized.slice(0, -'-card.png'.length);
  assert.ok(Array.from(base).length <= 60);
});

/* ---------- 6. isValidPngBytes ---------- */

test('isValidPngBytes validates magic signature, length, IHDR chunk, and non-zero dimensions', () => {
  assert.equal(PNG_SIGNATURE.length, 8);
  const ok = isValidPngBytes(makeValidPngBytesWithSize(1280, 960));
  assert.deepEqual(ok, { valid: true, width: 1280, height: 960, reason: '' });

  // ArrayBuffer input works.
  const abCheck = isValidPngBytes(MINIMAL_VALID_PNG_BYTES.buffer);
  assert.equal(abCheck.valid, true);
  assert.equal(abCheck.width, 1);
  assert.equal(abCheck.height, 1);

  // Bad magic header.
  const badMagic = new Uint8Array(MINIMAL_VALID_PNG_BYTES);
  badMagic[0] = 0x00;
  assert.equal(isValidPngBytes(badMagic).valid, false);

  // Truncated buffer.
  assert.equal(isValidPngBytes(new Uint8Array(10)).valid, false);

  // Wrong chunk type (not IHDR).
  const badChunk = new Uint8Array(MINIMAL_VALID_PNG_BYTES);
  badChunk[12] = 0x58; // 'X'
  assert.equal(isValidPngBytes(badChunk).valid, false);

  // Zero width or height.
  assert.equal(isValidPngBytes(makeValidPngBytesWithSize(0, 100)).valid, false);
  assert.equal(isValidPngBytes(makeValidPngBytesWithSize(100, 0)).valid, false);
});

/* ---------- 7. canvasToPngBlob ---------- */

test('canvasToPngBlob validates toBlob PNG, rejects invalid bytes, and supports toDataURL fallback', async () => {
  const validBytes = makeValidPngBytesWithSize(1280, 720);
  const validCanvas = {
    toBlob(cb, mime) {
      assert.equal(mime, 'image/png');
      cb(new Blob([validBytes], { type: 'image/png' }));
    },
  };
  const result = await canvasToPngBlob(validCanvas);
  assert.equal(result.width, 1280);
  assert.equal(result.height, 720);
  assert.ok(result.blob instanceof Blob);

  // Invalid PNG bytes rejected.
  const badCanvas = {
    toBlob(cb) {
      cb(new Blob([new TextEncoder().encode('not-a-png-at-all-1234567890')], { type: 'image/png' }));
    },
  };
  await assert.rejects(() => canvasToPngBlob(badCanvas), /PNG/);

  // toDataURL fallback when toBlob absent.
  const base64 = Buffer.from(makeValidPngBytesWithSize(640, 480)).toString('base64');
  const fallbackCanvas = {
    toDataURL(mime) {
      assert.equal(mime, 'image/png');
      return `data:image/png;base64,${base64}`;
    },
  };
  const fb = await canvasToPngBlob(fallbackCanvas);
  assert.equal(fb.width, 640);
  assert.equal(fb.height, 480);
});

/* ---------- 8. copyPngBlobToClipboard ---------- */

test('copyPngBlobToClipboard handles success, unsupported environment, and write failure', async () => {
  const blob = new Blob([MINIMAL_VALID_PNG_BYTES], { type: 'image/png' });

  class MockClipboardItem {
    constructor(items) {
      this.items = items;
    }
  }

  let writtenItems = null;
  const okRes = await copyPngBlobToClipboard(blob, {
    clipboard: {
      async write(items) {
        writtenItems = items;
      },
    },
    ClipboardItemCtor: MockClipboardItem,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 'copied');
  assert.equal(okRes.message, '已复制图片到剪贴板');
  assert.equal(writtenItems.length, 1);
  assert.equal(writtenItems[0].items['image/png'], blob);

  const unsupportedRes = await copyPngBlobToClipboard(blob, {
    clipboard: null,
    ClipboardItemCtor: undefined,
  });
  assert.equal(unsupportedRes.ok, false);
  assert.equal(unsupportedRes.status, 'unsupported');
  assert.ok(unsupportedRes.message.includes('下载 PNG'));

  const failRes = await copyPngBlobToClipboard(blob, {
    clipboard: {
      async write() {
        throw new Error('Permission denied');
      },
    },
    ClipboardItemCtor: MockClipboardItem,
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 'failed');
  assert.ok(failRes.message.includes('复制图片失败'));
});

/* ---------- 9. HTTP Route GET /shared/card-export.js ---------- */

test('GET /shared/card-export.js serves valid browser-safe ESM without Node imports', async (t) => {
  assert.equal(/from\s+['"]node:/.test(cardExportSource), false, 'card-export.js must have zero Node imports');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-card-route-'));
  const app = createApp({ dbPath: path.join(dir, 'test.db'), publicDir: path.join(dir, 'public') });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const res = await fetch(`${base}/shared/card-export.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/javascript/);
  const text = await res.text();
  assert.ok(text.includes('export function renderCardToCanvas'));
  assert.ok(text.includes('export function layoutCardSpec'));
});

/* ---------- 10. Frontend UI/DOM Integration + CSS Contracts ---------- */

function createMockCanvasContext() {
  const drawOps = [];
  return {
    drawOps,
    font: '14px sans-serif',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    textBaseline: 'top',
    textAlign: 'left',
    setTransform(...args) { drawOps.push(['setTransform', ...args]); },
    scale(...args) { drawOps.push(['scale', ...args]); },
    fillRect(...args) { drawOps.push(['fillRect', ...args]); },
    strokeRect(...args) { drawOps.push(['strokeRect', ...args]); },
    beginPath() { drawOps.push(['beginPath']); },
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    save() {},
    restore() {},
    clip() {},
    fill() {},
    stroke() {},
    fillText(text, x, y) { drawOps.push(['fillText', text, x, y, this.font, this.fillStyle]); },
    measureText(text) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const size = m ? Number(m[1]) : 14;
      return { width: createDefaultMeasureFn(size)(text) };
    },
  };
}

function createUiHarness(initialTheme = 'light', clipboardImpl = null) {
  const elements = new Map();
  const downloaded = [];
  const createdObjects = [];
  const revokedObjects = [];

  function makeClassList(el) {
    const set = new Set();
    return {
      add(...names) { names.forEach((n) => set.add(n)); },
      remove(...names) { names.forEach((n) => set.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name); return true;
        }
        if (force) set.add(name);
        else set.delete(name);
        return Boolean(force);
      },
      contains(name) { return set.has(name); },
    };
  }

  function makeEl(id, tagName = 'DIV') {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      hidden: id.endsWith('-modal') || id === 'open-export-card-btn' || id === 'export-card-hint' || id === 'export-card-status',
      disabled: false,
      textContent: '',
      innerHTML: '',
      value: '',
      href: '',
      download: '',
      scrollTop: 0,
      style: {},
      dataset: {},
      focused: false,
      classList: null,
      children: [],
      setAttribute(name, val) {
        const s = String(val);
        attrs.set(name, s);
        if (name === 'href') this.href = s;
        if (name === 'download') this.download = s;
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) { attrs.delete(name); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, eventInit = {}) {
        const event = {
          type,
          target: this,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          ...eventInit,
        };
        const list = listeners.get(type) || [];
        for (const fn of list) fn(event);
        return event;
      },
      focus() { this.focused = true; },
      appendChild(child) { this.children.push(child); return child; },
      remove() {},
      click() {
        if (this.tagName === 'A' && this.download) {
          downloaded.push({ href: this.href, download: this.download });
        }
        return this.dispatch('click');
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
    };
    el.classList = makeClassList(el);
    return el;
  }

  for (const m of htmlSource.matchAll(/id="([^"]+)"/g)) {
    const id = m[1];
    elements.set(id, makeEl(id, id === 'export-card-canvas' ? 'CANVAS' : 'DIV'));
  }

  const canvasEl = elements.get('export-card-canvas');
  const mockCtx = createMockCanvasContext();
  canvasEl.width = 0;
  canvasEl.height = 0;
  canvasEl.getContext = (type) => (type === '2d' ? mockCtx : null);
  canvasEl.toBlob = (cb) => {
    cb(new Blob([makeValidPngBytesWithSize(canvasEl.width || 1280, canvasEl.height || 800)], { type: 'image/png' }));
  };

  const docListeners = new Map();
  const documentElementAttrs = new Map([['data-theme', initialTheme]]);
  const documentElement = {
    style: {},
    setAttribute(name, val) { documentElementAttrs.set(name, String(val)); },
    getAttribute(name) { return documentElementAttrs.get(name) ?? null; },
  };
  const body = makeEl('body', 'BODY');
  const document = {
    documentElement,
    body,
    getElementById(id) { return elements.get(id) || null; },
    createElement(tag) { return makeEl(`dyn-${tag}`, tag); },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchKeydown(key, extra = {}) {
      const event = {
        key,
        target: body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...extra,
      };
      for (const fn of docListeners.get('keydown') || []) fn(event);
      return event;
    },
  };

  const storageMap = new Map([['blacknote_theme', initialTheme]]);
  const localStorage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); },
  };

  const sampleNotes = [
    {
      id: 1,
      title: 'Transformer 注意力机制代码解析',
      authorId: 10,
      authorUsername: 'lin',
      createdAt: '2025-05-02T08:00:00.000Z',
      tags: ['LLM', 'PyTorch'],
      content: '核心公式实现：\n\n```python\ndef attention(q, k, v):\n    return q @ k.T\n```',
      likeCount: 5,
      liked: false,
      bookmarkCount: 1,
      bookmarked: false,
      commentCount: 0,
      images: [],
    },
    {
      id: 2,
      title: '纯文字思考：系统简洁性',
      authorId: 11,
      authorUsername: 'chen',
      createdAt: '2025-05-03T08:00:00.000Z',
      tags: ['Systems'],
      content: '这是一篇没有代码块的笔记，用于测试自动降级提示。',
      likeCount: 2,
      liked: false,
      bookmarkCount: 0,
      bookmarked: false,
      commentCount: 0,
      images: [],
    },
  ];

  const windowObj = {
    localStorage,
    innerWidth: 1200,
    matchMedia: () => ({ matches: initialTheme === 'dark', addEventListener() {} }),
    addEventListener() {},
  };

  const urlApi = {
    createObjectURL(blob) {
      const url = `blob:mock-${createdObjects.length + 1}`;
      createdObjects.push({ url, blob });
      return url;
    },
    revokeObjectURL(url) {
      revokedObjects.push(url);
    },
  };

  class MockClipboardItem {
    constructor(items) {
      this.items = items;
    }
  }

  const context = vm.createContext({
    document,
    window: windowObj,
    localStorage,
    navigator: clipboardImpl !== null ? { clipboard: clipboardImpl } : {},
    ClipboardItem: clipboardImpl !== null ? MockClipboardItem : undefined,
    URL: urlApi,
    URLSearchParams,
    Blob,
    Uint8Array,
    ArrayBuffer,
    DataView,
    setTimeout(fn) {
      // Execute revoke callback immediately in tests for deterministic checks.
      if (typeof fn === 'function') fn();
      return 1;
    },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    console,
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/api/auth/me')) {
        return { ok: true, status: 200, async json() { return { authenticated: false, user: null }; } };
      }
      if (u.includes('/api/tags')) {
        return { ok: true, status: 200, async json() { return { presetTags: ['LLM', 'Systems'], recommendedTags: [], tags: [] }; } };
      }
      if (u.includes('/api/notes/1')) {
        return { ok: true, status: 200, async json() { return { note: sampleNotes[0] }; } };
      }
      if (u.includes('/api/notes/2')) {
        return { ok: true, status: 200, async json() { return { note: sampleNotes[1] }; } };
      }
      if (u.includes('/comments')) {
        return { ok: true, status: 200, async json() { return { comments: [] }; } };
      }
      return { ok: true, status: 200, async json() { return { notes: sampleNotes, total: sampleNotes.length }; } };
    },
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    normalizeCodeLanguage,
    highlightCodeHtml,
    createHeadingSlug,
    renderCardToCanvas,
    canvasToPngBlob,
    copyPngBlobToClipboard,
    isValidPngBytes,
    sanitizeExportFilename,
  });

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

  return {
    context,
    document,
    elements,
    canvasEl,
    mockCtx,
    downloaded,
    revokedObjects,
    sampleNotes,
    flush,
  };
}

test('Export modal UI flow: inherits theme, independent theme toggle, layout fallback, download, copy, Esc/backdrop/buttons keep detail-modal open, blocks / shortcut', async () => {
  let clipboardCalls = 0;
  const h = createUiHarness('dark', {
    async write(items) {
      clipboardCalls += 1;
      assert.equal(items.length, 1);
    },
  });
  await h.flush();

  // Open detail modal for note 1 (has Python code block).
  h.context.openDetail(1);
  await h.flush();

  const detailModal = h.elements.get('detail-modal');
  const exportBtn = h.elements.get('open-export-card-btn');
  const exportModal = h.elements.get('export-card-modal');
  assert.equal(detailModal.hidden, false);
  assert.equal(exportBtn.hidden, false);

  // Open export card modal: inherits page dark theme, keeps detail modal open.
  exportBtn.click();
  assert.equal(exportModal.hidden, false);
  assert.equal(detailModal.hidden, false);
  assert.equal(h.elements.get('export-theme-dark').getAttribute('aria-pressed'), 'true');
  assert.equal(h.elements.get('export-theme-light').getAttribute('aria-pressed'), 'false');
  assert.equal(h.canvasEl.width, 1280);
  assert.ok(h.canvasEl.height >= 840 && h.canvasEl.height <= 3200);

  // Independent card theme switch does NOT alter global data-theme.
  h.elements.get('export-theme-light').click();
  assert.equal(h.elements.get('export-theme-light').getAttribute('aria-pressed'), 'true');
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'dark');

  // Switch to code poster layout: re-renders 2x DPI canvas without fallback hint.
  h.elements.get('export-layout-code').click();
  assert.equal(h.elements.get('export-layout-code').getAttribute('aria-pressed'), 'true');
  assert.equal(h.elements.get('export-card-hint').hidden, true);
  assert.equal(h.canvasEl.width, 1280);

  // '/' search shortcut is blocked while export modal is open.
  const searchInput = h.elements.get('search-input');
  searchInput.focused = false;
  const slashEv = h.document.dispatchKeydown('/');
  assert.equal(slashEv.defaultPrevented, false);
  assert.equal(searchInput.focused, false);

  // Download PNG validates bytes & triggers sanitized -code.png filename.
  h.elements.get('export-card-download-btn').click();
  await h.flush();
  assert.equal(h.downloaded.length, 1);
  assert.equal(
    h.downloaded[0].download.endsWith('-code.png'),
    true,
    `expected -code.png, got ${JSON.stringify(h.downloaded[0])} status=${h.elements.get('export-card-status').textContent}`
  );
  assert.ok(h.revokedObjects.length >= 1);
  assert.ok(h.elements.get('export-card-status').textContent.includes('已导出'));

  // Copy PNG succeeds with feedback.
  h.elements.get('export-card-copy-btn').click();
  await h.flush();
  assert.equal(clipboardCalls, 1);
  assert.equal(h.elements.get('export-card-status').textContent, '已复制图片到剪贴板');

  // Esc closes ONLY export-card-modal, keeping detail-modal open.
  const escEv = h.document.dispatchKeydown('Escape');
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(exportModal.hidden, true);
  assert.equal(detailModal.hidden, false);

  // Close button keeps detail-modal open.
  exportBtn.click();
  assert.equal(exportModal.hidden, false);
  h.elements.get('export-card-close-btn').click();
  assert.equal(exportModal.hidden, true);
  assert.equal(detailModal.hidden, false);

  // Cancel button keeps detail-modal open.
  exportBtn.click();
  assert.equal(exportModal.hidden, false);
  h.elements.get('export-card-cancel-btn').click();
  assert.equal(exportModal.hidden, true);
  assert.equal(detailModal.hidden, false);

  // Backdrop click keeps detail-modal open.
  exportBtn.click();
  assert.equal(exportModal.hidden, false);
  exportModal.dispatch('click', { target: exportModal });
  assert.equal(exportModal.hidden, true);
  assert.equal(detailModal.hidden, false);

  // Code-less note shows fallback hint when switching to code poster.
  h.context.openDetail(2);
  await h.flush();
  exportBtn.click();
  h.elements.get('export-layout-code').click();
  assert.equal(h.elements.get('export-card-hint').hidden, false);
  assert.ok(h.elements.get('export-card-hint').textContent.includes('自动降级'));
});

test('CSS satisfies grayscale-only hex literals, export-card-overlay z-index > .modal-overlay, and <=899px rules', () => {
  const hexes = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.ok(hexes.length > 0);
  for (const hex of hexes) {
    const raw = hex.slice(1);
    let r;
    let g;
    let b;
    if (raw.length === 3 || raw.length === 4) {
      r = raw[0] + raw[0];
      g = raw[1] + raw[1];
      b = raw[2] + raw[2];
    } else if (raw.length === 6 || raw.length === 8) {
      r = raw.slice(0, 2);
      g = raw.slice(2, 4);
      b = raw.slice(4, 6);
    } else {
      assert.fail(`unexpected hex length: ${hex}`);
    }
    assert.equal(
      r.toLowerCase() === g.toLowerCase() && g.toLowerCase() === b.toLowerCase(),
      true,
      `non-grayscale hex in public/styles.css: ${hex}`
    );
  }

  const baseOverlayMatch = /\.modal-overlay\s*\{[^}]*z-index:\s*(\d+)/s.exec(cssSource);
  const exportOverlayMatch = /\.export-card-overlay\s*\{[^}]*z-index:\s*(\d+)/s.exec(cssSource);
  assert.ok(baseOverlayMatch, 'missing .modal-overlay z-index');
  assert.ok(exportOverlayMatch, 'missing .export-card-overlay z-index');
  assert.ok(
    Number(exportOverlayMatch[1]) > Number(baseOverlayMatch[1]),
    `.export-card-overlay z-index (${exportOverlayMatch[1]}) must exceed .modal-overlay (${baseOverlayMatch[1]})`
  );

  const mobileMatch = /@media\s*\(max-width:\s*899px\)\s*\{[\s\S]*?\n\}/.exec(cssSource);
  assert.ok(mobileMatch, 'missing @media (max-width: 899px) block');
  assert.ok(mobileMatch[0].includes('.export-card-panel'));
  assert.ok(mobileMatch[0].includes('.export-card-toolbar'));
  assert.ok(mobileMatch[0].includes('.export-card-stage'));
});
