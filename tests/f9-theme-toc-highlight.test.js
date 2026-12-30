import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';
import {
  renderMarkdown,
  extractPlainSummary,
  escapeHtml,
  estimateReadingTime,
  formatReadingTime,
  normalizeCodeLanguage,
  tokenizeCode,
  highlightCodeHtml,
  createHeadingSlug,
  extractTocHeadings,
} from '../src/markdown.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const htmlSource = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const cssSource = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
const appSource = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

function unescapeHtmlBasic(html) {
  return String(html)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return String(html).replace(/<[^>]*>/g, '');
}

function hasNestedSpans(html) {
  let depth = 0;
  const tagRe = /<\/?span\b[^>]*>/gi;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth < 0) return true;
    } else {
      depth += 1;
      if (depth > 1) return true;
    }
  }
  return depth !== 0;
}

const SAMPLES = {
  javascript: [
    '// line comment <script>',
    '/* block comment */',
    'export async function fetchData(url) {',
    '  const count = 0xff + 0b1010 + 0o77 + 3.14e-2 + 42n;',
    '  const msg = "hello\\nworld";',
    '  const tpl = `value=${count}`;',
    '  return new Promise((resolve) => resolve({ msg, tpl }));',
    '}',
  ].join('\n'),
  typescript: [
    'interface User extends Base {',
    '  readonly id: number;',
    '  name: string;',
    '}',
    'type Maybe<T> = T | never | unknown | any;',
    'export class Service implements Disposable {',
    '  private count: number = 0;',
    '  public getValue(): Maybe<User> {',
    '    return { id: 1, name: "alice" } satisfies User;',
    '  }',
    '}',
  ].join('\n'),
  python: [
    '# comment <img src=x onerror=alert(1)>',
    '@decorator.route',
    'def compute(items: List[int]) -> Optional[str]:',
    '    """triple docstring"""',
    "    single = '''alt'''",
    '    raw = r"line\\n"',
    '    fval = f"{len(items)}"',
    '    if not items:',
    '        return None',
    '    return str(0x10 + 2.5e3)',
  ].join('\n'),
  bash: [
    '#!/usr/bin/env bash',
    '# deploy script',
    'export APP_DIR="/srv/app"',
    "MSG='hello $WORLD'",
    'for f in ${FILES}; do',
    '  echo "$f" && grep -q "ok" "$f" || exit 1',
    'done',
  ].join('\n'),
  sql: [
    '-- fetch active users',
    '/* multi-line',
    '   comment */',
    'select id, "user_name", count(*) as total',
    "from users where bio != 'it''s fine' and age >= 18",
    'group by id, "user_name" limit 10;',
  ].join('\n'),
  json: [
    '{',
    '  "name": "blacknote",',
    '  "version": 2,',
    '  "ratio": -3.14e+1,',
    '  "active": true,',
    '  "deleted": false,',
    '  "extra": null',
    '}',
  ].join('\n'),
  go: [
    'package main',
    '// greet helper',
    '/* block */',
    'func main() {',
    '  ch := make(chan string, 4)',
    '  raw := `hello <world>`',
    '  msg := "hi\\n"',
    '  r := \'a\'',
    '  go func() { ch <- raw + msg + string(r) }()',
    '  _ = 0x2A + 1.5',
    '}',
  ].join('\n'),
  html: [
    '<!-- banner <script> -->',
    '<div class="hero" data-id="42" disabled>',
    '  <a href="https://example.com?a=1&b=2">Docs</a>',
    '  <img src="cover.png" alt=\'note\' />',
    '</div>',
  ].join('\n'),
  css: [
    '/* card styles */',
    '@media (max-width: 700px) {',
    '  .card, #hero {',
    '    color: #0A0A0A;',
    '    padding: 12px 1.5rem;',
    '    width: 100%;',
    '    content: "ok";',
    '  }',
    '}',
  ].join('\n'),
};

test('normalizeCodeLanguage maps all documented aliases and rejects unknown values', () => {
  const cases = [
    ['js', 'javascript'],
    ['JavaScript', 'javascript'],
    [' mjs ', 'javascript'],
    ['cjs', 'javascript'],
    ['JSX', 'javascript'],
    ['ts', 'typescript'],
    ['typescript', 'typescript'],
    ['mts', 'typescript'],
    ['cts', 'typescript'],
    ['tsx', 'typescript'],
    ['py', 'python'],
    ['python', 'python'],
    ['PYTHON3', 'python'],
    ['sh', 'bash'],
    ['shell', 'bash'],
    ['bash', 'bash'],
    ['zsh', 'bash'],
    ['sql', 'sql'],
    ['SQL', 'sql'],
    ['json', 'json'],
    ['jsonc', 'json'],
    ['html', 'html'],
    ['htm', 'html'],
    ['xml', 'html'],
    ['svg', 'html'],
    ['css', 'css'],
    ['go', 'go'],
    ['golang', 'go'],
    ['', ''],
    ['   ', ''],
    ['rust', ''],
    ['unknown-lang', ''],
    [null, ''],
    [undefined, ''],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeCodeLanguage(input), expected, `alias mismatch for ${JSON.stringify(input)}`);
  }
});

test('tokenizeCode preserves byte-exact round-trip across all supported languages and edge cases', () => {
  for (const [lang, sample] of Object.entries(SAMPLES)) {
    const tokens = tokenizeCode(sample, lang);
    assert.ok(tokens.length > 0, `expected tokens for ${lang}`);
    assert.equal(tokens.map((t) => t.value).join(''), sample, `round-trip mismatch for ${lang}`);
    const allowed = new Set(['plain', 'comment', 'string', 'keyword', 'type', 'number', 'operator', 'punct', 'attr']);
    for (const tok of tokens) {
      assert.equal(allowed.has(tok.type), true, `invalid token type ${tok.type} in ${lang}`);
    }

    const html = highlightCodeHtml(sample, lang);
    assert.equal(hasNestedSpans(html), false, `nested span detected for ${lang}`);
    assert.equal(unescapeHtmlBasic(stripTags(html)), sample, `HTML text round-trip mismatch for ${lang}`);
  }

  // Unclosed strings/comments should also preserve every character identically.
  const unclosedCases = [
    ['javascript', 'const a = "unterminated'],
    ['javascript', '/* unterminated comment'],
    ['python', '"""unterminated triple'],
    ['bash', "echo 'unterminated"],
    ['sql', "SELECT 'it''s unterminated"],
    ['html', '<!-- unterminated comment'],
    ['css', '/* unterminated'],
    ['go', '`unterminated raw'],
  ];
  for (const [lang, code] of unclosedCases) {
    const tokens = tokenizeCode(code, lang);
    assert.equal(tokens.map((t) => t.value).join(''), code, `unclosed round-trip failed for ${lang}`);
    assert.equal(unescapeHtmlBasic(stripTags(highlightCodeHtml(code, lang))), code);
  }
});

test('tokenizeCode classifies key tokens accurately for JS/TS/Python/Bash/SQL/JSON/Go/HTML/CSS', () => {
  const hasToken = (code, lang, type, value) =>
    tokenizeCode(code, lang).some((t) => t.type === type && t.value === value);

  // JS
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'comment', '// line comment <script>'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'comment', '/* block comment */'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'keyword', 'async'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'keyword', 'return'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'type', 'Promise'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'string', '"hello\\nworld"'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'string', '`value=${count}`'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'number', '0xff'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'number', '0b1010'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'number', '0o77'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'number', '3.14e-2'), true);
  assert.equal(hasToken(SAMPLES.javascript, 'js', 'number', '42n'), true);

  // TS
  for (const kw of ['interface', 'readonly', 'type', 'never', 'unknown', 'any', 'implements', 'private', 'public', 'satisfies']) {
    assert.equal(hasToken(SAMPLES.typescript, 'ts', 'keyword', kw), true, `missing TS keyword ${kw}`);
  }
  assert.equal(hasToken(SAMPLES.typescript, 'ts', 'type', 'User'), true);
  assert.equal(hasToken(SAMPLES.typescript, 'ts', 'type', 'number'), true);
  assert.equal(hasToken(SAMPLES.typescript, 'ts', 'type', 'string'), true);

  // Python
  assert.equal(hasToken(SAMPLES.python, 'py', 'comment', '# comment <img src=x onerror=alert(1)>'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'attr', '@decorator.route'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'keyword', 'def'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'keyword', 'None'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'type', 'List'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'string', '"""triple docstring"""'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'string', "'''alt'''"), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'string', 'r"line\\n"'), true);
  assert.equal(hasToken(SAMPLES.python, 'py', 'string', 'f"{len(items)}"'), true);

  // Bash
  assert.equal(hasToken(SAMPLES.bash, 'sh', 'comment', '# deploy script'), true);
  assert.equal(hasToken(SAMPLES.bash, 'sh', 'attr', '${FILES}'), true);
  assert.equal(hasToken(SAMPLES.bash, 'sh', 'attr', '$f'), false); // inside double quotes -> string
  assert.equal(hasToken('echo $HOME ${USER}', 'bash', 'attr', '$HOME'), true);
  assert.equal(hasToken('echo $HOME ${USER}', 'bash', 'attr', '${USER}'), true);
  assert.equal(hasToken(SAMPLES.bash, 'sh', 'keyword', 'export'), true);
  assert.equal(hasToken(SAMPLES.bash, 'sh', 'keyword', 'echo'), true);
  assert.equal(hasToken(SAMPLES.bash, 'sh', 'keyword', 'grep'), true);

  // SQL (case-insensitive)
  assert.equal(hasToken(SAMPLES.sql, 'sql', 'comment', '-- fetch active users'), true);
  assert.equal(hasToken(SAMPLES.sql, 'sql', 'keyword', 'select'), true);
  assert.equal(hasToken(SAMPLES.sql, 'sql', 'keyword', 'from'), true);
  assert.equal(hasToken(SAMPLES.sql, 'sql', 'keyword', 'where'), true);
  assert.equal(hasToken(SAMPLES.sql, 'sql', 'string', "'it''s fine'"), true);
  assert.equal(hasToken(SAMPLES.sql, 'sql', 'attr', '"user_name"'), true);

  // JSON
  assert.equal(hasToken(SAMPLES.json, 'json', 'attr', '"name"'), true);
  assert.equal(hasToken(SAMPLES.json, 'json', 'string', '"blacknote"'), true);
  assert.equal(hasToken(SAMPLES.json, 'json', 'number', '-3.14e+1'), true);
  assert.equal(hasToken(SAMPLES.json, 'json', 'keyword', 'true'), true);
  assert.equal(hasToken(SAMPLES.json, 'json', 'keyword', 'false'), true);
  assert.equal(hasToken(SAMPLES.json, 'json', 'keyword', 'null'), true);

  // Go
  assert.equal(hasToken(SAMPLES.go, 'go', 'keyword', 'package'), true);
  assert.equal(hasToken(SAMPLES.go, 'go', 'keyword', 'func'), true);
  assert.equal(hasToken(SAMPLES.go, 'go', 'keyword', 'go'), true);
  assert.equal(hasToken(SAMPLES.go, 'go', 'type', 'string'), true);
  assert.equal(hasToken(SAMPLES.go, 'go', 'operator', ':='), true);
  assert.equal(hasToken(SAMPLES.go, 'go', 'operator', '<-'), true);
  assert.equal(hasToken(SAMPLES.go, 'go', 'string', '`hello <world>`'), true);

  // HTML
  assert.equal(hasToken(SAMPLES.html, 'html', 'comment', '<!-- banner <script> -->'), true);
  assert.equal(hasToken(SAMPLES.html, 'html', 'keyword', 'div'), true);
  assert.equal(hasToken(SAMPLES.html, 'html', 'attr', 'class'), true);
  assert.equal(hasToken(SAMPLES.html, 'html', 'string', '"hero"'), true);
  assert.equal(hasToken(SAMPLES.html, 'html', 'punct', '</'), true);

  // CSS
  assert.equal(hasToken(SAMPLES.css, 'css', 'comment', '/* card styles */'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'keyword', '@media'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'keyword', '.card'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'keyword', '#hero'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'attr', 'color'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'number', '#0A0A0A'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'number', '12px'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'number', '1.5rem'), true);
  assert.equal(hasToken(SAMPLES.css, 'css', 'number', '100%'), true);
});

test('highlightCodeHtml escapes unknown languages with zero spans and blocks XSS in all languages', () => {
  const payload = '<script>alert("xss")</script> & \'single\'';
  const unknown = highlightCodeHtml(payload, 'brainfuck');
  assert.equal(unknown, escapeHtml(payload));
  assert.equal(unknown.includes('<span'), false);

  const emptyLang = highlightCodeHtml(payload, '');
  assert.equal(emptyLang, escapeHtml(payload));
  assert.equal(emptyLang.includes('<span'), false);

  const xssByLang = {
    js: '// <script>alert(1)</script>\nconst s = "<img src=x onerror=alert(1)>";',
    ts: 'const x: <script> = "<svg/onload=alert(1)>";',
    py: '# <script>alert(1)</script>\ns = "<img src=x onerror=alert(1)>"',
    sh: '# <script>\necho "<img src=x onerror=alert(1)>"',
    sql: "-- <script>\nSELECT '<img src=x onerror=alert(1)>';",
    json: '{"<script>": "<img src=x onerror=alert(1)>"}',
    go: '// <script>\ns := `<img src=x onerror=alert(1)>`',
    html: '<script>alert("x")</script><!-- <img onerror=1> -->',
    css: '/* <script> */ .a { content: "<img src=x onerror=1>"; }',
  };
  for (const [lang, code] of Object.entries(xssByLang)) {
    const out = highlightCodeHtml(code, lang);
    assert.equal(hasNestedSpans(out), false, `nested span in ${lang}`);
    assert.equal(/<script\b/i.test(out), false, `unescaped <script> in ${lang}: ${out}`);
    assert.equal(/<img\b/i.test(out), false, `unescaped <img> in ${lang}: ${out}`);
    assert.equal(unescapeHtmlBasic(stripTags(out)), code, `XSS round-trip mismatch in ${lang}`);
  }
});

test('highlightCodeHtml executes in linear time on 10,000-char adversarial inputs (< 50ms)', () => {
  const adversarial = [
    ['javascript', '"' + 'a'.repeat(10000)],
    ['javascript', '/*' + '*'.repeat(10000)],
    ['python', '"""' + 'x'.repeat(10000)],
    ['html', '<div ' + 'attr="val" '.repeat(900)],
    ['css', '.a { ' + 'margin: 10px; '.repeat(750) + '}'],
    ['sql', "'" + "''".repeat(5000)],
    ['json', '{' + '"k":1,'.repeat(1600) + '"z":2}'],
    ['bash', '${' + 'VAR_'.repeat(2500)],
    ['go', '`' + 'z'.repeat(10000)],
  ];
  for (const [lang, input] of adversarial) {
    const t0 = performance.now();
    const out = highlightCodeHtml(input, lang);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 50, `${lang} took ${elapsed.toFixed(2)}ms on ${input.length} chars`);
    assert.equal(unescapeHtmlBasic(stripTags(out)), input);
  }
});

test('createHeadingSlug and extractTocHeadings handle unicode, ATX closing hashes, fences, dedupe, and XSS', () => {
  const used = new Set();
  assert.equal(createHeadingSlug('Hello World!', used), 'doc-heading-hello-world');
  assert.equal(createHeadingSlug('Hello World!', used), 'doc-heading-hello-world-2');
  assert.equal(createHeadingSlug('中文 标题：KV Cache 优化', used), 'doc-heading-中文-标题-kv-cache-优化');
  assert.equal(createHeadingSlug('!!!', used), 'doc-heading-section');
  assert.equal(createHeadingSlug('search-input', used), 'doc-heading-search-input');

  const md = [
    '# 1. 系统设计 ###',
    '```markdown',
    '# Fake Heading In Code Fence',
    '## Another Fake Heading',
    '```',
    '## **Bold** 与 `code` 及 [链接](https://example.com)',
    '### C# 互操作',
    '#### H4 Ignored',
    '##### H5 Ignored',
    '###### H6 Ignored',
    '## 重复标题',
    '## 重复标题',
    '### <script>alert(1)</script>',
  ].join('\n');

  const headings = extractTocHeadings(md);
  assert.deepEqual(headings, [
    { level: 1, text: '1. 系统设计', id: 'doc-heading-1-系统设计' },
    { level: 2, text: 'Bold 与 code 及 链接', id: 'doc-heading-bold-与-code-及-链接' },
    { level: 3, text: 'C# 互操作', id: 'doc-heading-c-互操作' },
    { level: 2, text: '重复标题', id: 'doc-heading-重复标题' },
    { level: 2, text: '重复标题', id: 'doc-heading-重复标题-2' },
    { level: 3, text: '<script>alert(1)</script>', id: 'doc-heading-script-alert-1-script' },
  ]);
  for (const h of headings) {
    assert.ok(h.id.startsWith('doc-heading-'), `slug must have doc-heading- prefix: ${h.id}`);
  }
});

/* ---------- Minimal DOM Harness for public/app.js F9 Integration ---------- */

function createClassList(el) {
  const set = new Set();
  return {
    add(...names) { names.forEach((n) => n && set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) set.add(name); else set.delete(name);
      return Boolean(force);
    },
    contains(name) { return set.has(name); },
    get size() { return set.size; },
    syncFromString(cls) {
      set.clear();
      String(cls || '').split(/\s+/).filter(Boolean).forEach((c) => set.add(c));
    },
    toString() { return [...set].join(' '); },
  };
}

function createF9DomHarness({ savedTheme = null, prefersDark = false, clipboard = null, detailScrollOverflowY = 'auto', detailLayoutOverflowY = 'visible' } = {}) {
  const storageMap = new Map();
  if (savedTheme !== null) storageMap.set('blacknote_theme', savedTheme);
  const localStorage = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); },
  };

  const elementsById = new Map();
  const bodyChildren = [];
  const docListeners = new Map();
  const mqlListeners = [];
  const windowScrollCalls = [];
  const timers = [];
  let currentPrefersDark = Boolean(prefersDark);

  function makeEl(tag, id = '') {
    const attrs = new Map();
    const listeners = new Map();
    const classList = createClassList();
    let innerHTMLValue = '';
    let textContentValue = '';
    let parsedBlocks = [];
    let parsedHeadings = [];
    let parsedTocLinks = [];
    let offsetTopValue = 0;

    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      value: '',
      style: {},
      dataset: {},
      classList,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      scrollCalls: [],
      offsetTop: 0,
      parentElement: null,
      children: [],
      _parsedBlocks: parsedBlocks,
      _parsedHeadings: parsedHeadings,
      _parsedTocLinks: parsedTocLinks,
      get offsetTop() { return offsetTopValue; },
      set offsetTop(v) { offsetTopValue = v; },
      get className() { return classList.toString(); },
      set className(v) { classList.syncFromString(v); },
      get innerHTML() { return innerHTMLValue; },
      set innerHTML(html) {
        innerHTMLValue = String(html || '');
        if (el.id === 'detail-body' || el.id === 'compose-preview') {
          parsedBlocks = [];
          parsedHeadings = [];
          const blockRe = /<div class="code-block"><div class="code-block-header"><span class="code-lang">([^<]*)<\/span><button type="button" class="code-copy-btn" data-copy-code>([^<]*)<\/button><\/div><pre><code>([\s\S]*?)<\/code><\/pre><\/div>/g;
          let bm;
          while ((bm = blockRe.exec(innerHTMLValue)) !== null) {
            const langEl = makeEl('span');
            langEl.className = 'code-lang';
            langEl.textContent = unescapeHtmlBasic(bm[1]);
            const copyBtn = makeEl('button');
            copyBtn.className = 'code-copy-btn';
            copyBtn.setAttribute('data-copy-code', '');
            copyBtn.textContent = bm[2];
            const codeEl = makeEl('code');
            codeEl.innerHTML = bm[3];
            codeEl.textContent = unescapeHtmlBasic(stripTags(bm[3]));
            const preEl = makeEl('pre');
            preEl._codeEl = codeEl;
            preEl.querySelector = (sel) => (sel === 'code' ? codeEl : (sel === '.code-copy-btn' ? copyBtn : null));
            const blockEl = makeEl('div');
            blockEl.className = 'code-block';
            blockEl.querySelector = (sel) => {
              if (sel === '[data-copy-code]') return copyBtn;
              if (sel === 'pre') return preEl;
              if (sel === '.code-lang') return langEl;
              return null;
            };
            blockEl._langEl = langEl;
            blockEl._copyBtn = copyBtn;
            blockEl._codeEl = codeEl;
            parsedBlocks.push(blockEl);
          }
          const hRe = /<(h[1-6])>([\s\S]*?)<\/\1>/gi;
          let hm;
          let idx = 0;
          while ((hm = hRe.exec(innerHTMLValue)) !== null) {
            const hEl = makeEl(hm[1]);
            hEl.textContent = unescapeHtmlBasic(stripTags(hm[2]));
            hEl.offsetTop = (idx + 1) * 200;
            hEl.setAttribute = (name, value) => {
              hEl._attrs.set(name, String(value));
              if (name === 'id') {
                hEl.id = String(value);
                elementsById.set(String(value), hEl);
              }
            };
            parsedHeadings.push(hEl);
            idx += 1;
          }
          el._parsedBlocks = parsedBlocks;
          el._parsedHeadings = parsedHeadings;
        }
        if (el.id === 'detail-toc-list') {
          parsedTocLinks = [];
          const btnRe = /<button class="([^"]*)" type="button" data-testid="detail-toc-link" data-heading-id="([^"]*)"([^>]*)>([\s\S]*?)<\/button>/g;
          let tm;
          while ((tm = btnRe.exec(innerHTMLValue)) !== null) {
            const btn = makeEl('button');
            btn.className = tm[1];
            btn.dataset.headingId = unescapeHtmlBasic(tm[2]);
            btn.setAttribute('data-testid', 'detail-toc-link');
            btn.setAttribute('data-heading-id', unescapeHtmlBasic(tm[2]));
            if (tm[3].includes('aria-current="true"')) {
              btn.setAttribute('aria-current', 'true');
            }
            btn.textContent = unescapeHtmlBasic(tm[4]);
            btn.closest = (sel) => (sel === '[data-testid="detail-toc-link"]' ? btn : null);
            parsedTocLinks.push(btn);
          }
          el._parsedTocLinks = parsedTocLinks;
        }
      },
      get textContent() { return textContentValue; },
      set textContent(v) { textContentValue = String(v == null ? '' : v); },
      _attrs: attrs,
      setAttribute(name, value) {
        const s = String(value);
        attrs.set(name, s);
        if (name === 'id') {
          el.id = s;
          elementsById.set(s, el);
        }
        if (name === 'data-heading-id') el.dataset.headingId = s;
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      hasAttribute(name) { return attrs.has(name); },
      removeAttribute(name) { attrs.delete(name); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, eventObj = {}) {
        const ev = { target: el, preventDefault() {}, stopPropagation() {}, ...eventObj };
        const handlers = listeners.get(type) || [];
        for (const fn of handlers) fn(ev);
      },
      click() { el.dispatch('click'); },
      focus() {},
      select() {},
      remove() {
        const idx = bodyChildren.indexOf(el);
        if (idx !== -1) bodyChildren.splice(idx, 1);
      },
      appendChild(child) {
        bodyChildren.push(child);
        return child;
      },
      closest() { return null; },
      scrollTo(opts) {
        el.scrollCalls.push(opts);
        if (opts && typeof opts.top === 'number') el.scrollTop = opts.top;
      },
      querySelector(sel) {
        if (sel === '.code-copy-btn') return el._copyBtn || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.code-block') return parsedBlocks;
        if (sel === 'pre') return [];
        if (sel === 'h1, h2, h3') return parsedHeadings;
        if (sel === '[data-testid="detail-toc-link"]') return parsedTocLinks;
        return [];
      },
    };

    if (id) elementsById.set(id, el);
    return el;
  }

  // Seed all IDs from public/index.html.
  const idRe = /\bid="([^"]+)"/g;
  let m;
  while ((m = idRe.exec(htmlSource)) !== null) {
    const id = m[1];
    if (!elementsById.has(id)) makeEl('div', id);
  }
  const detailToc = elementsById.get('detail-toc');
  if (detailToc) detailToc.hidden = true;
  const detailTocToggle = elementsById.get('detail-toc-toggle');
  if (detailTocToggle) {
    detailTocToggle.textContent = '收起';
    detailTocToggle.setAttribute('aria-expanded', 'true');
  }

  const detailLayout = makeEl('div');
  detailLayout.className = 'detail-layout';
  const detailScrollEl = elementsById.get('detail-scroll');
  if (detailScrollEl) {
    detailScrollEl.parentElement = detailLayout;
    detailScrollEl.closest = (sel) => (sel === '.detail-layout' ? detailLayout : null);
  }

  const documentElement = makeEl('html');
  const body = makeEl('body');
  const document = {
    hidden: false,
    documentElement,
    body,
    getElementById(id) { return elementsById.get(id) || null; },
    querySelector(sel) {
      if (sel === '.detail-layout') return detailLayout;
      return null;
    },
    createElement(tag) { return makeEl(tag); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    execCommand() { return true; },
  };

  const mql = {
    get matches() { return currentPrefersDark; },
    addEventListener(type, fn) {
      if (type === 'change') mqlListeners.push(fn);
    },
  };

  const windowObj = {
    innerWidth: 1280,
    document,
    localStorage,
    matchMedia() { return mql; },
    getComputedStyle(el) {
      if (el === detailScrollEl) return { overflowY: detailScrollOverflowY };
      if (el === detailLayout) return { overflowY: detailLayoutOverflowY };
      return { overflowY: 'visible' };
    },
    addEventListener() {},
    scrollTo(opts) { windowScrollCalls.push(opts); },
  };

  const context = vm.createContext({
    document,
    window: windowObj,
    localStorage,
    navigator: clipboard ? { clipboard } : {},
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
    console,
    setTimeout(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    fetch: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { authenticated: false, user: null, presetTags: [], recommendedTags: [], tags: [], notes: [], total: 0 };
      },
    }),
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    normalizeCodeLanguage,
    highlightCodeHtml,
    createHeadingSlug,
  });

  const scriptSource = appSource.replace(
    /^import\s+\{[^}]+\}\s+from\s+['"]\/shared\/markdown\.js['"];?\s*$/m,
    ''
  );
  vm.runInContext(scriptSource, context, { filename: 'public/app.js' });

  return {
    context,
    document,
    documentElement,
    localStorage,
    elementsById,
    detailLayout,
    windowScrollCalls,
    setSystemDark(nextDark) {
      currentPrefersDark = Boolean(nextDark);
      mqlListeners.forEach((fn) => fn({ matches: currentPrefersDark }));
    },
    async flush() {
      for (let i = 0; i < 6; i += 1) {
        await new Promise((r) => setImmediate(r));
      }
    },
  };
}

test('Detail TOC hides for <2 headings, expands for >=2, collapses, scrolls #detail-scroll, tracks active on scroll, and clears on close', async () => {
  const h = createF9DomHarness();
  await h.flush();

  const toc = h.elementsById.get('detail-toc');
  const toggle = h.elementsById.get('detail-toc-toggle');
  const list = h.elementsById.get('detail-toc-list');
  const scroll = h.elementsById.get('detail-scroll');
  const body = h.elementsById.get('detail-body');

  // Single heading -> hidden.
  h.context.renderDetail({
    id: 1,
    title: 'Short Note',
    content: '# Only One\n\nBody text.',
    tags: ['LLM'],
    authorUsername: 'alice',
    createdAt: '2025-01-01T00:00:00.000Z',
  });
  assert.equal(toc.hidden, true);
  assert.equal(list.innerHTML, '');

  // Multiple headings -> visible, expanded by default, XSS escaped.
  h.context.renderDetail({
    id: 2,
    title: 'Long Note',
    content: [
      '# 概览',
      'intro',
      '## 架构 <script>alert(1)</script>',
      'details',
      '### 重复小节',
      '### 重复小节',
      '#### 忽略四级',
    ].join('\n'),
    tags: ['Systems'],
    authorUsername: 'alice',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  assert.equal(toc.hidden, false);
  assert.equal(list.hidden, false);
  assert.equal(toggle.textContent, '收起');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(list._parsedTocLinks.length, 4);
  assert.equal(list.innerHTML.includes('<script>'), false);
  assert.equal(list.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);

  // Heading IDs are unique and prefixed with doc-heading-.
  const ids = body._parsedHeadings.filter((x) => ['H1', 'H2', 'H3'].includes(x.tagName)).map((x) => x.id);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
  ids.forEach((id) => assert.ok(id.startsWith('doc-heading-'), `expected doc-heading- prefix, got ${id}`));

  // Collapse & re-expand.
  toggle.click();
  assert.equal(list.hidden, true);
  assert.equal(toggle.textContent, '展开');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  assert.equal(list.hidden, false);
  assert.equal(toggle.textContent, '收起');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');

  // Click TOC item scrolls #detail-scroll, never window.scrollTo.
  const secondLink = list._parsedTocLinks[1];
  list.dispatch('click', { target: secondLink });
  assert.equal(h.windowScrollCalls.length, 0, 'TOC navigation must never call window.scrollTo');
  assert.equal(scroll.scrollCalls.length, 1);
  assert.equal(scroll.scrollCalls[0].behavior, 'smooth');
  assert.equal(secondLink.classList.contains('is-active'), true);
  assert.equal(secondLink.getAttribute('aria-current'), 'true');

  // Scroll event updates active heading.
  scroll.scrollTop = 790;
  scroll.dispatch('scroll');
  assert.equal(list._parsedTocLinks[3].classList.contains('is-active'), true);
  assert.equal(list._parsedTocLinks[3].getAttribute('aria-current'), 'true');
  assert.equal(list._parsedTocLinks[1].classList.contains('is-active'), false);

  // closeModal clears TOC.
  h.context.closeModal();
  assert.equal(toc.hidden, true);
  assert.equal(list.innerHTML, '');
  assert.equal(toggle.textContent, '收起');
});

test('Detail TOC narrow viewport (<= 899px) scrolls .detail-layout, tracks scroll, and openDetail resets both containers', async () => {
  const h = createF9DomHarness({
    detailScrollOverflowY: 'visible',
    detailLayoutOverflowY: 'auto',
  });
  await h.flush();

  const list = h.elementsById.get('detail-toc-list');
  const scroll = h.elementsById.get('detail-scroll');
  const layout = h.detailLayout;

  h.context.renderDetail({
    id: 101,
    title: 'Narrow Note',
    content: '# 第一节\n\ntext\n\n## 第二节\n\ntext\n\n### 第三节\n\ntext',
    tags: ['Systems'],
    authorUsername: 'alice',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  // 1. Clicking a TOC link scrolls .detail-layout (NOT #detail-scroll).
  const secondLink = list._parsedTocLinks[1];
  list.dispatch('click', { target: secondLink });
  assert.equal(h.windowScrollCalls.length, 0);
  assert.equal(layout.scrollCalls.length, 1);
  assert.equal(layout.scrollCalls[0].behavior, 'smooth');
  assert.equal(scroll.scrollCalls.length, 0);
  assert.equal(secondLink.classList.contains('is-active'), true);
  assert.equal(secondLink.getAttribute('aria-current'), 'true');

  // 2. Dispatching scroll on .detail-layout updates active TOC highlight.
  layout.scrollTop = 590;
  layout.dispatch('scroll');
  assert.equal(list._parsedTocLinks[2].classList.contains('is-active'), true);
  assert.equal(list._parsedTocLinks[2].getAttribute('aria-current'), 'true');
  assert.equal(list._parsedTocLinks[1].classList.contains('is-active'), false);

  // 3. openDetail resets scrollTop to 0 on BOTH #detail-scroll and .detail-layout.
  scroll.scrollTop = 180;
  layout.scrollTop = 420;
  h.context.openDetail(101);
  assert.equal(scroll.scrollTop, 0);
  assert.equal(layout.scrollTop, 0);
  await h.flush();
});

test('Detail TOC desktop viewport scrolls #detail-scroll (NOT .detail-layout) and tracks active highlight', async () => {
  const h = createF9DomHarness({
    detailScrollOverflowY: 'auto',
    detailLayoutOverflowY: 'visible',
  });
  await h.flush();

  const list = h.elementsById.get('detail-toc-list');
  const scroll = h.elementsById.get('detail-scroll');
  const layout = h.detailLayout;

  h.context.renderDetail({
    id: 102,
    title: 'Desktop Note',
    content: '# Alpha\n\ntext\n\n## Beta\n\ntext\n\n### Gamma\n\ntext',
    tags: ['Systems'],
    authorUsername: 'alice',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  const secondLink = list._parsedTocLinks[1];
  list.dispatch('click', { target: secondLink });
  assert.equal(scroll.scrollCalls.length, 1);
  assert.equal(layout.scrollCalls.length, 0);
  assert.equal(secondLink.classList.contains('is-active'), true);

  scroll.scrollTop = 590;
  scroll.dispatch('scroll');
  assert.equal(list._parsedTocLinks[2].classList.contains('is-active'), true);
  assert.equal(list._parsedTocLinks[1].classList.contains('is-active'), false);
});

test('Detail TOC bottom-reach highlights last heading only when container is scrollable', async () => {
  const h = createF9DomHarness({
    detailScrollOverflowY: 'auto',
    detailLayoutOverflowY: 'visible',
  });
  await h.flush();

  const list = h.elementsById.get('detail-toc-list');
  const scroll = h.elementsById.get('detail-scroll');
  const body = h.elementsById.get('detail-body');

  h.context.renderDetail({
    id: 103,
    title: 'Bottom Reach Note',
    content: '# Start\n\ntext\n\n## Middle\n\ntext\n\n### End\n\ntext',
    tags: ['Systems'],
    authorUsername: 'alice',
    createdAt: '2025-01-01T00:00:00.000Z',
  });

  // Use getBoundingClientRect so headings sit well below scrollRect.top + 48.
  scroll.getBoundingClientRect = () => ({ top: 100 });
  const rectTops = [120, 320, 480];
  body._parsedHeadings.forEach((headingEl, idx) => {
    headingEl.getBoundingClientRect = () => ({ top: rectTops[idx] });
  });

  // 1. Scrollable container reached bottom (scrollHeight: 1200, clientHeight: 500, scrollTop: 699).
  scroll.scrollHeight = 1200;
  scroll.clientHeight = 500;
  scroll.scrollTop = 699;
  scroll.dispatch('scroll');
  assert.equal(list._parsedTocLinks[2].classList.contains('is-active'), true);
  assert.equal(list._parsedTocLinks[2].getAttribute('aria-current'), 'true');
  assert.equal(list._parsedTocLinks[0].classList.contains('is-active'), false);

  // 2. Non-scrollable container (scrollHeight: 500, clientHeight: 500, scrollTop: 0) keeps first heading active.
  scroll.scrollHeight = 500;
  scroll.clientHeight = 500;
  scroll.scrollTop = 0;
  scroll.dispatch('scroll');
  assert.equal(list._parsedTocLinks[0].classList.contains('is-active'), true);
  assert.equal(list._parsedTocLinks[0].getAttribute('aria-current'), 'true');
  assert.equal(list._parsedTocLinks[2].classList.contains('is-active'), false);
});

test('Code highlighting + copy button work in both #detail-body and #compose-preview', async () => {
  const copiedTexts = [];
  const h = createF9DomHarness({
    clipboard: {
      async writeText(text) { copiedTexts.push(text); },
    },
  });
  await h.flush();

  const md = [
    '```js',
    'const msg = "<script>alert(1)</script>";',
    'return msg;',
    '```',
    '',
    '```unknownlang',
    'raw <b>tag</b> & text',
    '```',
  ].join('\n');

  // Detail body
  h.context.renderDetail({
    id: 9,
    title: 'Code Note',
    content: md,
    tags: ['Systems'],
    authorUsername: 'bob',
    createdAt: '2025-01-01T00:00:00.000Z',
  });
  const detailBody = h.elementsById.get('detail-body');
  assert.equal(detailBody._parsedBlocks.length, 2);

  const jsBlock = detailBody._parsedBlocks[0];
  assert.equal(jsBlock._codeEl.getAttribute('data-highlighted'), 'true');
  assert.equal(jsBlock._codeEl.getAttribute('data-lang'), 'javascript');
  assert.ok(jsBlock._codeEl.innerHTML.includes('<span class="tok-keyword">const</span>'));
  assert.equal(/<script\b/i.test(jsBlock._codeEl.innerHTML), false);
  await jsBlock._copyBtn.click();
  await h.flush();
  assert.equal(copiedTexts[0], 'const msg = "<script>alert(1)</script>";\nreturn msg;');
  assert.equal(jsBlock._copyBtn.textContent, '已复制');

  const unkBlock = detailBody._parsedBlocks[1];
  assert.equal(unkBlock._codeEl.getAttribute('data-highlighted'), null);
  assert.equal(unkBlock._codeEl.innerHTML.includes('<span'), false);
  assert.equal(unkBlock._codeEl.innerHTML.includes('&lt;b&gt;tag&lt;/b&gt;'), true);

  // Compose preview
  const contentInput = h.elementsById.get('compose-content');
  contentInput.value = md;
  h.context.updateComposePreview();
  const previewEl = h.elementsById.get('compose-preview');
  assert.equal(previewEl._parsedBlocks.length, 2);
  const pJs = previewEl._parsedBlocks[0];
  assert.equal(pJs._codeEl.getAttribute('data-highlighted'), 'true');
  assert.equal(pJs._codeEl.getAttribute('data-lang'), 'javascript');
  assert.ok(pJs._codeEl.innerHTML.includes('<span class="tok-keyword">return</span>'));
  await pJs._copyBtn.click();
  await h.flush();
  assert.equal(copiedTexts[1], 'const msg = "<script>alert(1)</script>";\nreturn msg;');
  const pUnk = previewEl._parsedBlocks[1];
  assert.equal(pUnk._codeEl.innerHTML.includes('<span'), false);
});

test('FOUC inline script precedes styles.css and resolves localStorage / prefers-color-scheme / light', () => {
  const headMatch = htmlSource.match(/<head>([\s\S]*?)<\/head>/i);
  assert.ok(headMatch, 'missing <head>');
  const headHtml = headMatch[1];
  const scriptIdx = headHtml.indexOf('<script>');
  const styleIdx = headHtml.indexOf('<link rel="stylesheet" href="/styles.css">');
  assert.ok(scriptIdx !== -1, 'missing inline FOUC <script> in <head>');
  assert.ok(styleIdx !== -1, 'missing styles.css link in <head>');
  assert.ok(scriptIdx < styleIdx, 'inline FOUC script must appear BEFORE styles.css');

  const scriptBodyMatch = headHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptBodyMatch);

  const runHeadScript = ({ saved, dark }) => {
    const attrs = new Map();
    const style = {};
    const ctx = vm.createContext({
      window: {
        localStorage: { getItem: (k) => (k === 'blacknote_theme' ? saved : null) },
        matchMedia: () => ({ matches: dark }),
      },
      document: {
        documentElement: {
          setAttribute: (k, v) => attrs.set(k, v),
          style,
        },
      },
    });
    vm.runInContext(scriptBodyMatch[1], ctx);
    return { theme: attrs.get('data-theme'), colorScheme: style.colorScheme };
  };

  assert.deepEqual(runHeadScript({ saved: 'dark', dark: false }), { theme: 'dark', colorScheme: 'dark' });
  assert.deepEqual(runHeadScript({ saved: 'light', dark: true }), { theme: 'light', colorScheme: 'light' });
  assert.deepEqual(runHeadScript({ saved: null, dark: true }), { theme: 'dark', colorScheme: 'dark' });
  assert.deepEqual(runHeadScript({ saved: null, dark: false }), { theme: 'light', colorScheme: 'light' });
});

test('Theme controller resolves initial preference, toggles with persistence, and respects system changes only without saved preference', async () => {
  // 1. Default light
  const hLight = createF9DomHarness({ savedTheme: null, prefersDark: false });
  await hLight.flush();
  assert.equal(hLight.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(hLight.documentElement.style.colorScheme, 'light');
  const btn = hLight.elementsById.get('theme-toggle-btn');
  const lbl = hLight.elementsById.get('theme-toggle-label');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
  assert.equal(lbl.textContent, '墨黑');

  // System change applies when nothing saved in localStorage.
  hLight.setSystemDark(true);
  assert.equal(hLight.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(lbl.textContent, '纸白');
  assert.equal(hLight.localStorage.getItem('blacknote_theme'), null);

  // User toggle persists to localStorage and locks out system change.
  btn.click();
  assert.equal(hLight.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(hLight.localStorage.getItem('blacknote_theme'), 'light');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
  assert.equal(lbl.textContent, '墨黑');
  hLight.setSystemDark(true);
  assert.equal(hLight.documentElement.getAttribute('data-theme'), 'light');

  // 2. Saved dark overrides system light.
  const hSavedDark = createF9DomHarness({ savedTheme: 'dark', prefersDark: false });
  await hSavedDark.flush();
  assert.equal(hSavedDark.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(hSavedDark.documentElement.style.colorScheme, 'dark');
  assert.equal(hSavedDark.elementsById.get('theme-toggle-label').textContent, '纸白');

  // 3. System dark without saved value starts dark.
  const hSysDark = createF9DomHarness({ savedTheme: null, prefersDark: true });
  await hSysDark.flush();
  assert.equal(hSysDark.documentElement.getAttribute('data-theme'), 'dark');
});

test('CSS defines full dual-theme monochrome tokens, strictly grayscale hex literals, and key component styles', () => {
  assert.match(cssSource, /:root,\s*\[data-theme="light"\]/);
  assert.match(cssSource, /\[data-theme="dark"\]/);

  const requiredTokens = [
    '--white', '--paper', '--surface', '--line', '--muted', '--ink', '--black',
    '--code-bg', '--code-header-bg', '--code-border', '--code-text', '--code-lang',
    '--code-copy-bg', '--code-copy-fg', '--code-copy-border', '--code-copy-hover-bg', '--code-copy-hover-fg',
    '--overlay-bg', '--tok-keyword', '--tok-type', '--tok-string', '--tok-number',
    '--tok-comment', '--tok-operator', '--tok-punct', '--tok-attr',
  ];
  for (const tok of requiredTokens) {
    assert.ok(cssSource.includes(`${tok}:`), `missing CSS token ${tok}`);
  }

  for (const sel of [
    '.theme-toggle-btn', '.theme-icon', '.detail-toc', '.detail-toc-head',
    '.detail-toc-toggle', '.detail-toc-list', '.detail-toc-link',
    '.toc-level-1', '.toc-level-2', '.toc-level-3',
    '.tok-keyword', '.tok-type', '.tok-string', '.tok-number',
    '.tok-comment', '.tok-operator', '.tok-punct', '.tok-attr',
    'scrollbar-color:', 'scrollbar-width:',
  ]) {
    assert.ok(cssSource.includes(sel), `missing CSS rule/property ${sel}`);
  }

  // Every #hex literal must be strictly grayscale.
  const hexes = cssSource.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.ok(hexes.length > 0);
  for (const hex of hexes) {
    const raw = hex.slice(1);
    let r, g, b;
    if (raw.length === 3 || raw.length === 4) {
      r = raw[0] + raw[0]; g = raw[1] + raw[1]; b = raw[2] + raw[2];
    } else if (raw.length === 6 || raw.length === 8) {
      r = raw.slice(0, 2); g = raw.slice(2, 4); b = raw.slice(4, 6);
    } else {
      assert.fail(`unexpected hex length: ${hex}`);
    }
    assert.equal(r.toLowerCase() === g.toLowerCase() && g.toLowerCase() === b.toLowerCase(), true, `non-grayscale hex: ${hex}`);
  }
});
