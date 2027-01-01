import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  renderMarkdown,
  renderLatexToHtml,
  renderMermaidSvg,
  extractPlainSummary,
  escapeHtml,
  estimateReadingTime,
  formatReadingTime,
  normalizeCodeLanguage,
  highlightCodeHtml,
  createHeadingSlug,
  extractTocHeadings,
  countCodeLines,
} from '../src/markdown.js';
import { WAVE4_SEED_NOTES } from '../src/seed-catalog.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const APP_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
const CSS_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'public/styles.css'), 'utf8');

// ============================================================================
// 1. GFM Tables
// ============================================================================

test('F10 GFM Tables: alignment, escaped pipes, .md-table-wrap scroll wrapper, inline formatting, and XSS escaping', () => {
  const md = [
    '| 左对齐 | 居中对齐 | 右对齐 | 表达式 |',
    '|:---|:---:|---:|---|',
    '| **FlashAttention** | `1.92x` | 64 KB | $O(N^2 d / M)$ |',
    '| `a \\| b` 管道 | *italic* [docs](https://example.com) | 100% | `x \\| y` |',
    '| <script>alert(1)</script> | <img src=x onerror=alert(2)> | [bad](javascript:alert(3)) | normal |',
  ].join('\n');

  const html = renderMarkdown(md);

  // Scroll wrapper & table structure
  assert.ok(html.includes('<div class="md-table-wrap"><table class="md-table">'), 'expected .md-table-wrap wrapper');
  assert.ok(html.includes('<thead><tr>'), 'expected thead');
  assert.ok(html.includes('<tbody>'), 'expected tbody');

  // Column alignments (left, center, right)
  assert.match(html, /<th[^>]*text-align:\s*left[^>]*>左对齐<\/th>/);
  assert.match(html, /<th[^>]*text-align:\s*center[^>]*>居中对齐<\/th>/);
  assert.match(html, /<th[^>]*text-align:\s*right[^>]*>右对齐<\/th>/);
  assert.match(html, /<td[^>]*text-align:\s*left[^>]*><strong>FlashAttention<\/strong><\/td>/);
  assert.match(html, /<td[^>]*text-align:\s*center[^>]*><code>1\.92x<\/code><\/td>/);
  assert.match(html, /<td[^>]*text-align:\s*right[^>]*>64 KB<\/td>/);

  // Escaped pipe \| stays literal inside cell without creating extra <td> columns
  const rowMatches = [...html.matchAll(/<tr>(.*?)<\/tr>/gs)].map((m) => m[1]);
  assert.equal(rowMatches.length, 4, 'expected 1 header row + 3 body rows');
  for (let i = 1; i < rowMatches.length; i += 1) {
    const tdCount = (rowMatches[i].match(/<td\b/g) || []).length;
    assert.equal(tdCount, 4, `body row ${i} should have exactly 4 cells, got ${tdCount}`);
  }
  assert.ok(html.includes('<code>a | b</code> 管道'), 'escaped pipe inside inline code should render literal |');
  assert.ok(html.includes('<code>x | y</code>'), 'escaped pipe in last cell should render literal |');

  // Inline formatting & inline math inside cells
  assert.ok(html.includes('<em>italic</em>'));
  assert.ok(html.includes('href="https://example.com"'));
  assert.ok(html.includes('class="md-math-inline"'));

  // XSS escaping in cells
  assert.equal(html.includes('<script>'), false, 'raw <script> must be escaped');
  assert.equal(html.includes('<img src=x'), false, 'raw <img> must be escaped');
  assert.equal(/onerror\s*=/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), false, 'raw event handler must not survive');
  assert.equal(/href="javascript:/i.test(html), false, 'javascript: href must be blocked');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

// ============================================================================
// 2. GFM Task Lists vs Regular Unordered Lists
// ============================================================================

test('F10 Task Lists: renders .md-task-list, disabled checkboxes, .is-checked, while preserving plain <ul><li>...</li></ul>', () => {
  const taskMd = [
    '- [ ] Pending item with **bold**',
    '- [x] Completed lower-x item',
    '- [X] Completed upper-X item',
  ].join('\n');

  const taskHtml = renderMarkdown(taskMd);
  assert.ok(taskHtml.startsWith('<ul class="md-task-list">'), `expected .md-task-list, got: ${taskHtml}`);

  const liMatches = [...taskHtml.matchAll(/<li([^>]*)>(.*?)<\/li>/gs)];
  assert.equal(liMatches.length, 3);

  // Item 0: unchecked, disabled, no .is-checked
  assert.equal(liMatches[0][1].includes('is-checked'), false);
  assert.match(liMatches[0][2], /<input[^>]*type="checkbox"[^>]*disabled[^>]*>/);
  assert.equal(/\bchecked\b/.test(liMatches[0][2]), false);
  assert.ok(liMatches[0][2].includes('<strong>bold</strong>'));

  // Item 1 & 2: checked, disabled, .is-checked
  for (const idx of [1, 2]) {
    assert.ok(liMatches[idx][1].includes('is-checked'), `task item ${idx} should have .is-checked`);
    assert.match(liMatches[idx][2], /<input[^>]*type="checkbox"[^>]*disabled[^>]*checked[^>]*>/);
  }

  // Regular unordered list remains exact <ul><li>...</li></ul>
  const regularHtml = renderMarkdown('- alpha\n- beta\n- gamma');
  assert.equal(regularHtml, '<ul><li>alpha</li><li>beta</li><li>gamma</li></ul>');
  assert.equal(regularHtml.includes('md-task-list'), false);
  assert.equal(regularHtml.includes('checkbox'), false);
});

// ============================================================================
// 3. Pure Local LaTeX Math + Currency / Shell / Code Immunity + XSS Safety
// ============================================================================

test('F10 LaTeX Math: block/inline equations, operators, Greek, fonts, currency/shell/code immunity, and XSS escaping', () => {
  // Block single-line & multi-line equations
  const singleBlock = renderMarkdown('$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$');
  assert.ok(singleBlock.includes('<div class="md-math-block"'), 'single-line $$...$$ should render .md-math-block');
  assert.ok(singleBlock.includes('math-frac'), 'expected fraction layout for \\frac');
  assert.ok(singleBlock.includes('math-sqrt'), 'expected sqrt rendering');
  assert.ok(singleBlock.includes('Attention'));

  const multiBlock = renderMarkdown([
    '$$',
    '\\theta_i = 10000^{-\\frac{2i}{d}}, \\quad \\sum_{i=1}^{d/2} \\prod_{j=1}^{k} \\int_{0}^{\\infty} \\lim_{n \\to \\infty} \\mathbf{x}_i \\in \\mathbb{R}^d',
    '$$',
  ].join('\n'));
  assert.ok(multiBlock.includes('<div class="md-math-block"'), 'multi-line $$...$$ should render .md-math-block');
  assert.ok(multiBlock.includes('θ'), 'expected Greek \\theta');
  assert.ok(multiBlock.includes('∑'), 'expected \\sum');
  assert.ok(multiBlock.includes('∏'), 'expected \\prod');
  assert.ok(multiBlock.includes('∫'), 'expected \\int');
  assert.ok(multiBlock.includes('lim'), 'expected \\lim');
  assert.ok(multiBlock.includes('∞'), 'expected \\infty');
  assert.ok(multiBlock.includes('→'), 'expected \\to');
  assert.ok(multiBlock.includes('∈'), 'expected \\in');
  assert.ok(multiBlock.includes('ℝ') || multiBlock.includes('md-math-bb'), 'expected \\mathbb{R}');
  assert.ok(multiBlock.includes('<sup') && multiBlock.includes('<sub'), 'expected superscript and subscript tags');

  // Direct renderLatexToHtml operator & Greek coverage
  const symHtml = renderLatexToHtml(
    '\\alpha + \\beta \\cdot \\gamma \\times \\delta \\le \\lambda \\ge \\sigma \\neq \\approx \\nabla_{\\theta} \\mathcal{L}',
    { displayMode: false }
  );
  for (const ch of ['α', 'β', '·', 'γ', '×', 'δ', '≤', 'λ', '≥', 'σ', '≠', '≈', '∇', 'θ']) {
    assert.ok(symHtml.includes(ch), `expected symbol ${ch} in ${symHtml}`);
  }

  // Inline math inside paragraph
  const inlineMd = renderMarkdown('复杂度为 $O(n^2 d)$，梯度 $\\nabla_{\\theta} \\mathbf{W} \\in \\mathbb{R}^{d \\times d}$。');
  assert.ok(inlineMd.includes('class="md-math-inline"'));
  assert.ok(inlineMd.includes('∇'));

  // Currency & shell-variable immunity (MUST NOT trigger math rendering!)
  const immuneCases = [
    '预算约 $100 / 周。',
    '区间价格 $50-$80 即可覆盖。',
    '对比方案：$100 和 $200 差距明显。',
    '检查环境变量 $HOME 与 $PATH 配置。',
    '导出 $HOME/bin:$PATH 并预留 $20 预算。',
  ];
  for (const sample of immuneCases) {
    const html = renderMarkdown(sample);
    assert.equal(html.includes('md-math-inline'), false, `currency/shell should NOT render math: ${sample} -> ${html}`);
    assert.equal(html.includes('md-math-block'), false, `currency/shell should NOT render block math: ${sample}`);
  }

  // Inline code & fenced code immunity
  const codeImmune = renderMarkdown([
    '行内代码 `$x^2 + \\alpha$` 与 `$$\\frac{1}{2}$$` 保持原样。',
    '',
    '```bash',
    'echo "$HOME" && echo "$100" && echo "$$\\sum_{i=1}^n i$$"',
    '```',
  ].join('\n'));
  assert.equal(codeImmune.includes('md-math-inline'), false, 'inline code must be immune to math parsing');
  assert.equal(codeImmune.includes('md-math-block'), false, 'fenced code must be immune to math parsing');
  assert.ok(codeImmune.includes('<code>$x^2 + \\alpha$</code>'));

  // XSS escaping in LaTeX
  const xssLatex = renderMarkdown([
    '行内 $<script>alert(1)</script>$ 测试。',
    '',
    '$$\\text{<img src=x onerror=alert(2)>} + \\mathbf{<svg onload=alert(3)>}$$',
  ].join('\n'));
  assert.equal(xssLatex.includes('<script>'), false);
  assert.equal(xssLatex.includes('<img src=x'), false);
  assert.equal(xssLatex.includes('<svg onload'), false);
  assert.ok(xssLatex.includes('&lt;script&gt;'));
});

// ============================================================================
// 4. Pure Local Mermaid SVG (Flowchart + Sequence + Cycle-Safe + Fallback + XSS)
// ============================================================================

test('F10 Mermaid SVG: flowchart LR/TD shapes/labels/cycles, sequenceDiagram, inline polygon arrowheads, grayscale-only, XSS-safe, graceful fallback', () => {
  // 1. Flowchart LR with rect [], rounded (), diamond {}, edge labels, AND cycle (D --> B)
  const flowLr = renderMarkdown([
    '```mermaid',
    'flowchart LR',
    '  A[Tokenizer] --> B(Prefill Engine)',
    '  B -->|KV blocks| C{Cache Hit?}',
    '  C -->|Yes| D[Decode Loop]',
    '  C -->|No| B',
    '  D --> E(Detokenizer)',
    '```',
  ].join('\n'));

  assert.ok(flowLr.includes('<svg class="md-mermaid-svg"'), 'expected rendered flowchart LR SVG');
  assert.ok(flowLr.includes('Tokenizer'));
  assert.ok(flowLr.includes('Prefill Engine'));
  assert.ok(flowLr.includes('Cache Hit?'));
  assert.ok(flowLr.includes('KV blocks'));
  assert.ok(flowLr.includes('<rect '), 'rect [] / rounded () shapes expected');
  assert.ok(flowLr.includes('<polygon '), 'diamond {} and inline polygon arrowheads expected');
  assert.equal(flowLr.includes('<marker'), false, 'must use inline polygon arrowheads with zero <marker> IDs');

  // 2. Flowchart TD
  const flowTd = renderMermaidSvg([
    'flowchart TD',
    '  Start(Request) --> Check{Auth OK?}',
    '  Check -->|Yes| Serve[API Handler]',
    '  Check -->|No| Reject[401 Error]',
  ].join('\n'));
  assert.ok(flowTd && flowTd.ok, 'expected flowchart TD to succeed');
  assert.ok(flowTd.svg.includes('<svg class="md-mermaid-svg"'));
  assert.equal(flowTd.svg.includes('<marker'), false);

  // 3. Sequence diagram (participant + alias, ->>, -->>, Note over)
  const seqMd = renderMarkdown([
    '```mermaid',
    'sequenceDiagram',
    '  participant Client',
    '  participant Sched as Scheduler',
    '  participant GPU',
    '  Client->>Sched: Submit prompt',
    '  Note over Sched,GPU: Continuous Batching',
    '  Sched->>GPU: Launch Prefill',
    '  GPU-->>Sched: First logits',
    '  Sched-->>Client: Stream SSE',
    '```',
  ].join('\n'));

  assert.ok(seqMd.includes('<svg class="md-mermaid-svg"'), 'expected sequenceDiagram SVG');
  assert.ok(seqMd.includes('Client'));
  assert.ok(seqMd.includes('Scheduler'));
  assert.ok(seqMd.includes('Continuous Batching'));
  assert.ok(seqMd.includes('Submit prompt'));
  assert.ok(seqMd.includes('stroke-dasharray'), 'dashed -->> reply arrow expected');
  assert.ok(seqMd.includes('<polygon '), 'inline polygon arrowheads expected in sequenceDiagram');
  assert.equal(seqMd.includes('<marker'), false, 'no <marker> in sequenceDiagram');

  // 4. Strictly grayscale CSS variables / colors in Mermaid SVG (zero chromatic hex/rgb!)
  for (const svgChunk of [flowLr, flowTd.svg, seqMd]) {
    assert.ok(svgChunk.includes('var(--'), 'Mermaid SVG should use grayscale CSS variables');
    const hexes = svgChunk.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    for (const h of hexes) {
      const s = h.slice(1).toLowerCase();
      const isGray =
        (s.length === 3 && s[0] === s[1] && s[1] === s[2]) ||
        (s.length === 6 && s.slice(0, 2) === s.slice(2, 4) && s.slice(2, 4) === s.slice(4, 6));
      assert.ok(isGray, `non-grayscale hex ${h} found in Mermaid SVG`);
    }
  }

  // 5. XSS escaping in Mermaid labels, edges, participants, and notes
  const xssMermaid = renderMarkdown([
    '```mermaid',
    'flowchart LR',
    '  A[<script>alert(1)</script>] -->|<img src=x onerror=alert(2)>| B["Safe & Sound"]',
    '```',
  ].join('\n'));
  assert.equal(xssMermaid.includes('<script>'), false);
  assert.equal(xssMermaid.includes('<img src=x'), false);
  assert.ok(xssMermaid.includes('&lt;script&gt;'));

  // 6. Malformed / unsupported Mermaid syntax gracefully falls back to Mermaid 源码 code block without throwing
  const unsupportedInputs = [
    'gantt\n  title Schedule\n  section Dev\n  Task A :a1, 2026-01-01, 5d',
    'flowchart LR\n  @@@ broken syntax without arrows or nodes @@@',
    'sequenceDiagram\n  this is completely invalid syntax',
  ];
  for (const src of unsupportedInputs) {
    assert.doesNotThrow(() => renderMermaidSvg(src));
    const direct = renderMermaidSvg(src);
    assert.equal(direct.ok, false, `unsupported/malformed Mermaid should return ok:false: ${src}`);

    const mdHtml = renderMarkdown(['```mermaid', src, '```'].join('\n'));
    assert.ok(
      mdHtml.includes('<span class="code-lang">Mermaid 源码</span>'),
      `expected Mermaid 源码 fallback for: ${src}`
    );
    assert.equal(mdHtml.includes('<svg class="md-mermaid-svg"'), false);
  }
});

// ============================================================================
// 5. Frontend VM Test: Code Block Line Numbers & Pure Copy Contract
// ============================================================================

function createCodeBlockVmHarness() {
  const copiedTexts = [];

  function makeElement(tagName, init = {}) {
    const attrs = new Map(Object.entries(init.attrs || {}));
    const listeners = new Map();
    const el = {
      tagName: String(tagName).toUpperCase(),
      className: init.className || '',
      textContent: init.textContent || '',
      innerHTML: init.innerHTML || '',
      value: '',
      style: {},
      dataset: {},
      parentNode: null,
      parentElement: null,
      children: [],
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      hasAttribute(name) {
        return attrs.has(name);
      },
      setAttribute(name, value) {
        attrs.set(name, String(value));
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async click() {
        const handlers = listeners.get('click') || [];
        for (const fn of handlers) {
          await fn.call(el, { type: 'click', target: el, preventDefault() {}, stopPropagation() {} });
        }
      },
      appendChild(child) {
        if (child.parentNode) {
          const prevIdx = child.parentNode.children.indexOf(child);
          if (prevIdx !== -1) child.parentNode.children.splice(prevIdx, 1);
        }
        child.parentNode = el;
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        if (newNode.parentNode) {
          const prevIdx = newNode.parentNode.children.indexOf(newNode);
          if (prevIdx !== -1) newNode.parentNode.children.splice(prevIdx, 1);
        }
        const idx = refNode ? el.children.indexOf(refNode) : -1;
        newNode.parentNode = el;
        newNode.parentElement = el;
        if (idx === -1) el.children.push(newNode);
        else el.children.splice(idx, 0, newNode);
        return newNode;
      },
      matches(selector) {
        if (selector.startsWith('.')) {
          return String(el.className || '').split(/\s+/).includes(selector.slice(1));
        }
        if (selector.startsWith('[') && selector.endsWith(']')) {
          return attrs.has(selector.slice(1, -1));
        }
        return el.tagName === selector.toUpperCase();
      },
      closest(selector) {
        let cur = el;
        while (cur) {
          if (cur.matches(selector)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.matches(selector)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      },
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] || null;
      },
      classList: {
        add(c) {
          const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
          set.add(c);
          el.className = [...set].join(' ');
        },
        remove(c) {
          const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
          set.delete(c);
          el.className = [...set].join(' ');
        },
        contains(c) {
          return String(el.className || '').split(/\s+/).includes(c);
        },
        toggle(c, force) {
          if (force === undefined) {
            if (el.classList.contains(c)) el.classList.remove(c);
            else el.classList.add(c);
          } else if (force) el.classList.add(c);
          else el.classList.remove(c);
        },
      },
    };
    return el;
  }

  const stubEl = makeElement('div');
  const document = {
    body: makeElement('body'),
    documentElement: makeElement('html'),
    getElementById() {
      return stubEl;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement(tag) {
      return makeElement(tag);
    },
    addEventListener() {},
  };

  const context = vm.createContext({
    document,
    window: {
      document,
      scrollTo() {},
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {
      clipboard: {
        async writeText(text) {
          copiedTexts.push(text);
        },
      },
    },
    URLSearchParams,
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: (fn) => fn(0),
    console,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        user: null,
        notes: [],
        total: 0,
        tags: [],
        hotTags: [],
        recommendedTags: [],
        presets: [],
        presetTags: [],
      }),
    }),
    renderMarkdown,
    extractPlainSummary,
    escapeHtml,
    estimateReadingTime,
    formatReadingTime,
    normalizeCodeLanguage,
    highlightCodeHtml,
    createHeadingSlug,
    extractTocHeadings,
    countCodeLines,
  });

  const strippedSource = APP_SOURCE.replace(
    /^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm,
    ''
  );
  vm.runInContext(strippedSource, context, { filename: 'public/app.js' });
  return { context, makeElement, copiedTexts };
}

test('F10 Frontend VM: enhanceCodeBlocks mounts .code-line-numbers outside <pre><code> for multi-line only and copies 100% pure code', async () => {
  const { context, makeElement, copiedTexts } = createCodeBlockVmHarness();

  const container = makeElement('div');

  // Helper to build a rendered .code-block DOM tree matching renderMarkdown output
  function addCodeBlock(lang, codeText) {
    const block = makeElement('div', { className: 'code-block' });
    const header = makeElement('div', { className: 'code-block-header' });
    const langSpan = makeElement('span', { className: 'code-lang', textContent: lang });
    const copyBtn = makeElement('button', {
      className: 'code-copy-btn',
      textContent: '复制',
      attrs: { 'data-copy-code': '' },
    });
    header.appendChild(langSpan);
    header.appendChild(copyBtn);

    const pre = makeElement('pre');
    const code = makeElement('code', { textContent: codeText });
    pre.appendChild(code);

    block.appendChild(header);
    block.appendChild(pre);
    container.appendChild(block);
    return { block, pre, code, copyBtn };
  }

  const multiCode = [
    'def allocate_kv_blocks(token_ids: list[int], block_size: int = 16):',
    '    allocated = []',
    '    for offset in range(0, len(token_ids), block_size):',
    '        allocated.append(offset // block_size)',
    '    return allocated',
  ].join('\n');
  const singleCode = 'echo "hello blacknote"';

  const multi = addCodeBlock('python', multiCode);
  const single = addCodeBlock('bash', singleCode);

  // Execute enhanceCodeBlocks inside VM
  context.enhanceCodeBlocks(container);

  // 1. Multi-line block gets .code-line-numbers mounted OUTSIDE <pre><code> (as sibling inside .code-block-body)
  const gutter = multi.block.querySelector('.code-line-numbers');
  assert.ok(gutter, 'multi-line code block MUST mount .code-line-numbers');
  assert.equal(gutter.getAttribute('aria-hidden'), 'true');
  assert.equal(gutter.getAttribute('data-testid'), 'code-line-numbers');
  assert.equal(gutter.innerHTML, '<span>1</span><span>2</span><span>3</span><span>4</span><span>5</span>');
  assert.equal(multi.pre.querySelector('.code-line-numbers'), null, '.code-line-numbers must be OUTSIDE <pre>');
  assert.equal(multi.code.querySelector('.code-line-numbers'), null, '.code-line-numbers must be OUTSIDE <code>');

  const bodyWrap = multi.block.querySelector('.code-block-body');
  assert.ok(bodyWrap, 'expected .code-block-body wrapping gutter and pre');
  assert.equal(bodyWrap.children[0], gutter);
  assert.equal(bodyWrap.children[1], multi.pre);

  // 2. Single-line block MUST NOT mount .code-line-numbers
  assert.equal(single.block.querySelector('.code-line-numbers'), null, 'single-line block must NOT have line numbers');

  // 3. Pure copy contract: clicking copy copies 100% pure code with ZERO line numbers
  await multi.copyBtn.click();
  assert.equal(copiedTexts.length, 1);
  assert.equal(copiedTexts[0], multiCode, 'copied code must exactly equal raw source without any line numbers');

  await single.copyBtn.click();
  assert.equal(copiedTexts.length, 2);
  assert.equal(copiedTexts[1], singleCode);

  // 4. Idempotent re-enhancement does not duplicate .code-line-numbers
  context.enhanceCodeBlocks(container);
  assert.equal(multi.block.querySelectorAll('.code-line-numbers').length, 1);
});

// ============================================================================
// 6. Strict Grayscale CSS Audit (public/styles.css)
// ============================================================================

test('F10 Brand Discipline: public/styles.css contains strictly grayscale hex colors (bad_hex === [])', () => {
  const hexes = [...new Set(CSS_SOURCE.match(/#[0-9a-fA-F]{3,8}\b/g) || [])];
  assert.ok(hexes.length > 0, 'expected hex color tokens in public/styles.css');

  const badHex = hexes.filter((h) => {
    const s = h.slice(1).toLowerCase();
    if (s.length === 3 || s.length === 4) {
      return !(s[0] === s[1] && s[1] === s[2]);
    }
    if (s.length === 6 || s.length === 8) {
      return !(s.slice(0, 2) === s.slice(2, 4) && s.slice(2, 4) === s.slice(4, 6));
    }
    return true;
  });

  assert.deepEqual(badHex, [], `found non-grayscale hex colors in public/styles.css: ${badHex.join(', ')}`);
});

// ============================================================================
// 7. Argus Round 14 Regressions (vfind-0cbfaddfbb3a & vfind-259ac07002fb)
// ============================================================================

function parseSeqSvgParticipants(svg) {
  const headerRe =
    /<rect x="[^"]+" y="20" width="[^"]+" height="36" rx="4" fill="var\(--surface, #f4f4f4\)" stroke="var\(--ink, currentColor\)" stroke-width="1\.5"\/><text [^>]*font-size="13"[^>]*>([^<]+)<\/text>/g;
  const labels = [];
  for (const m of svg.matchAll(headerRe)) {
    labels.push(m[1]);
  }
  return labels;
}

function parseSeqDashedReplyLines(svg) {
  return [...svg.matchAll(/<line [^>]*stroke="var\(--ink, currentColor\)"[^>]*stroke-dasharray="[^"]+"[^>]*\/>/g)].map(
    (m) => m[0]
  );
}

test('Argus R14 vfind-0cbfaddfbb3a: spaceless -->> and hyphenated sequence participants never emit trailing-hyphen ghosts', () => {
  const cases = [
    { line: 'A-->>B: reply', from: 'A', to: 'B' },
    { line: 'KV-->>Sched: blocks', from: 'KV', to: 'Sched' },
    { line: 'api-gw-->>db: ack', from: 'api-gw', to: 'db' },
    { line: 'GPU-->>KV: done', from: 'GPU', to: 'KV' },
    { line: 'Sched-->>Client: stream token', from: 'Sched', to: 'Client' },
  ];

  for (const { line, from, to } of cases) {
    const res = renderMermaidSvg(`sequenceDiagram\n  ${line}`);
    assert.equal(res.ok, true, `expected valid sequenceDiagram SVG for "${line}"`);

    const participants = parseSeqSvgParticipants(res.svg);
    assert.equal(participants.length, 2, `expected strictly 2 participants for "${line}", got ${JSON.stringify(participants)}`);
    assert.deepEqual(participants, [from, to], `unexpected participants for "${line}"`);
    assert.equal(
      participants.some((p) => p.endsWith('-')),
      false,
      `ghost trailing-hyphen participant detected for "${line}": ${JSON.stringify(participants)}`
    );

    const allParticipantRects =
      res.svg.match(/<rect x="[^"]+" y="[^"]+" width="[^"]+" height="36" rx="4" fill="var\(--surface, #f4f4f4\)"/g) || [];
    assert.equal(allParticipantRects.length, 4, `expected 2 top + 2 bottom participant boxes for "${line}"`);

    const dashedReplies = parseSeqDashedReplyLines(res.svg);
    assert.equal(dashedReplies.length, 1, `expected 1 dashed reply <line> for "${line}"`);
    assert.match(dashedReplies[0], /stroke-dasharray=/);
  }
});

test('Argus R14 vfind-0cbfaddfbb3a: flagship note #65 sequenceDiagram renders strictly 4 participants and dashed replies with zero ghosts', () => {
  const flagship = WAVE4_SEED_NOTES.find((n) => n.slug === 'wave4-flagship-tech-handbook');
  assert.ok(flagship, 'expected flagship note wave4-flagship-tech-handbook in WAVE4_SEED_NOTES');

  const mermaidBlocks = [...flagship.content.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);
  const seqSource = mermaidBlocks.find((block) => block.trim().startsWith('sequenceDiagram'));
  assert.ok(seqSource, 'expected sequenceDiagram block in flagship note #65');

  const res = renderMermaidSvg(seqSource);
  assert.equal(res.ok, true, 'expected flagship sequenceDiagram to render successfully');

  const participants = parseSeqSvgParticipants(res.svg);
  assert.equal(participants.length, 4, `expected strictly 4 participants, got ${JSON.stringify(participants)}`);
  assert.deepEqual(participants, ['Client', 'Scheduler', 'KVManager', 'GPU']);

  for (const ghost of ['KV-', 'GPU-', 'Sched-']) {
    assert.equal(res.svg.includes(`>${ghost}<`), false, `ghost participant "${ghost}" must not appear in SVG`);
  }
  assert.equal(
    participants.some((p) => p.endsWith('-')),
    false,
    `no participant may end with '-': ${JSON.stringify(participants)}`
  );

  const dashedReplies = parseSeqDashedReplyLines(res.svg);
  assert.equal(dashedReplies.length, 3, `expected 3 dashed reply <line> elements, got ${dashedReplies.length}`);
  for (const lineTag of dashedReplies) {
    assert.match(lineTag, /stroke-dasharray="5 4"/);
  }
});

test('Argus R14 vfind-259ac07002fb: .md-table td .md-math-inline enforces white-space: nowrap with strictly grayscale CSS', () => {
  assert.match(
    CSS_SOURCE,
    /\.md-table\s+td\s+\.md-math-inline\s*,\s*\.markdown-body\s+\.md-table\s+td\s+\.md-math-inline\s*\{\s*white-space:\s*nowrap;\s*\}/,
    'expected .md-table td .md-math-inline white-space: nowrap rule in public/styles.css'
  );

  const hexes = [...new Set(CSS_SOURCE.match(/#[0-9a-fA-F]{3,8}\b/g) || [])];
  const badHex = hexes.filter((h) => {
    const s = h.slice(1).toLowerCase();
    if (s.length === 3 || s.length === 4) {
      return !(s[0] === s[1] && s[1] === s[2]);
    }
    if (s.length === 6 || s.length === 8) {
      return !(s.slice(0, 2) === s.slice(2, 4) && s.slice(2, 4) === s.slice(4, 6));
    }
    return true;
  });
  assert.deepEqual(badHex, [], `non-grayscale hex colors found in public/styles.css: ${badHex.join(', ')}`);
});
