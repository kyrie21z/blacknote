import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  escapeHtml,
  renderMarkdown,
  extractPlainSummary,
  estimateReadingTime,
  formatReadingTime,
} from '../src/markdown.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const BASELINE_PATH = join(__dirname, 'markdown-baseline.json');

const CORPUS_SIZE = 500;
const WARMUP_ROUNDS = 3;
const MEASURE_ROUNDS = 15;
const PRNG_SEED = 0x517cc1b7;

function assertExports() {
  const required = {
    escapeHtml,
    renderMarkdown,
    extractPlainSummary,
    estimateReadingTime,
    formatReadingTime,
  };
  for (const [name, fn] of Object.entries(required)) {
    if (typeof fn !== 'function') {
      throw new Error(`Expected exported function "${name}", got ${typeof fn}`);
    }
  }
}

// Deterministic Mulberry32 PRNG (no Math.random()).
function createRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function sha256(str) {
  return createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function combinedDigest(items) {
  const hash = createHash('sha256');
  for (let i = 0; i < items.length; i += 1) {
    const s = String(items[i]);
    hash.update(`${i}:${Buffer.byteLength(s, 'utf8')}:`, 'utf8');
    hash.update(s, 'utf8');
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

function buildCorpus(size) {
  const rng = createRng(PRNG_SEED);

  const headings = [
    '# 系统设计与性能基准 ##',
    '# C# 与 F# 入门 ##',
    '## Architecture & Trade-offs',
    '### 内存分配与 `epoll_create1(0)`',
    '#### Attention: `head_dim` / `dtype_bytes` / `d_k`',
    '##### 边界测试与 XSS 防护 ###',
    '###### Tiny Detail Note',
    '## 标题 ##',
    '# 中文 English Mixed Heading',
    '### Inline *italic* and **bold** inside heading',
  ];

  const zhParagraphs = [
    '在构建高性能笔记系统时，需要兼顾 Markdown 渲染速度与安全性。常见标识符包括 foo_bar_baz、head_dim、dtype_bytes 与 d_k，不应被误判为斜体。',
    '系统调用 `epoll_create1(0)` 可以避免竞态条件，同时我们还要关注 C# 与 F# 在类型推导上的差异。',
    '这里包含 **粗体**、__双下划线粗体__、*斜体*、_下划线斜体_ 和 ~~废弃语法~~，以及嵌套样式 **粗体中的 *斜体* 与 [安全链接](https://example.com/a?b=1&c=2)**。',
    '安全校验必须转义 <script>alert("xss")</script>、<img src=x onerror=alert(1)> 以及 <svg/onload=alert(2)> 等危险载荷。',
    '内联代码测试：`foo_bar_baz`、`C#`、`_raw_`、``a `b` c``，确保反引号内部内容原样转义且保留符号。',
  ];

  const enParagraphs = [
    'The parser normalizes line endings and handles identifiers like foo_bar_baz, epoll_create1(0), head_dim, dtype_bytes, and d_k without mangling underscores.',
    'Comparing C# and F# idioms highlights why closed ATX headings and inline code spans such as ``a `b` c`` and `C#` matter for technical notes.',
    'Formatting mixes **bold**, __strong__, *italic*, _em_, ~~strikethrough~~, and nested **emphasis with [Wiki](https://en.wikipedia.org/wiki/Markdown_(markup)) links**.',
    'Untrusted input may include <script>alert(1)</script>, <img src=x onerror="alert(2)">, or unsafe links like [bad](javascript:alert(1)) and [uri](data:text/html,<script>1</script>).',
    'HTTP links such as [docs](http://example.org/docs?lang=zh&v=2) and HTTPS links like [api](https://example.com/a?b=1&c=2) should stay safe with rel attributes.',
  ];

  const mixedParagraphs = [
    'Mixed note：调试 `epoll_create1(0)` 时检查 `dtype_bytes * head_dim / d_k`，并参考 [RFC](https://example.com/a?b=1&c=2) 与 [paren](https://example.com/fn(x)).',
    '测试 _斜体_ __粗体__ **粗体** *斜体* ~~删除~~ 与技术词 C# / F# 和 foo_bar_baz 的共存表现。',
    'Unsafe links: [js](javascript:void(0))、[data](data:text/plain;base64,SGVsbG8=)、<svg/onload=alert(1)> 以及普通文本 a < b && c > d "quote" \'single\'.',
  ];

  const codeBlocks = [
    '```python\n# compute scaled dot-product\ndef score(head_dim, dtype_bytes, d_k):\n    tag = "<script>&\'\\""\n    val = foo_bar_baz * 2 # ~approx\n    return val / (d_k ** 0.5)\n```',
    '```js\n// XSS & inline markers inside fence\nconst tpl = `<img src=x onerror="alert(1)">`;\nconst snake_case = foo_bar_baz + "~tilde*" + \'ok\';\n```',
    '```c\n/* Linux epoll helper */\nint fd = epoll_create1(0);\nif (fd < 0 && errno != 0) {\n    return -1; // foo_bar_baz\n}\n```',
    '```bash\n# comment with <tag> & "quotes"\nFOO_BAR_BAZ="a*b~c" echo \'hello > world\'\n```',
    '```\n# unlabeled fence\nC# & F# -> foo_bar_baz <T> "str" \'ch\' * ~\n```',
    '```python\n# unclosed fence edge case\nmsg = "<svg/onload=alert(1)>"\nvalue = dtype_bytes * head_dim\n',
  ];

  const tables = [
    '| 字段 | 类型 | 说明 |\n| --- | --- | --- |\n| `foo_bar_baz` | `string` | 参考 [文档](https://example.com/a?b=1&c=2) |\n| `d_k` | `int` | C# / F# 与 **粗体** |',
    '| Metric | Formula | Link |\n| :--- | :---: | ---: |\n| `head_dim` | `d_k * 2` | [ref](http://example.org/test_(1)) |\n| `dtype_bytes` | `sizeof(float)` | [bad](javascript:alert(1)) |',
  ];

  const listsAndQuotes = [
    '- 第一项：包含 `foo_bar_baz` 和 **粗体**\n- 第二项：包含 [链接](https://example.com/a?b=1&c=2) 与 _斜体_\n* 第三项：包含 C# / F# 与 ~~旧方案~~\n+ 第四项：<img src=x onerror=alert(1)>',
    '1. 初始化 `epoll_create1(0)`\n2. 校验 `head_dim`、`dtype_bytes`、`d_k`\n3. 过滤 [危险](data:text/html,hi) 与 <script>x</script>',
    '> 引用段落：**重要提示** 与 *斜体* 和 [安全](https://example.com/a?b=1&c=2)\n> 包含 `C#`、`foo_bar_baz` 与 ~~删除线~~\n>\n> # 引用中的标题 ##',
    '---',
    '***',
    '___',
  ];

  const corpus = [];

  // Deterministic edge-focused lead notes so every construct is guaranteed present early.
  corpus.push('# 标题 ##\n\nC# / F# 与 foo_bar_baz\n\n_斜体_ __粗体__ **粗体** *斜体* ~~删除~~');
  corpus.push(codeBlocks.join('\n\n'));
  corpus.push(`${tables[0]}\n\n${tables[1]}`);
  corpus.push('Null byte sentinel test:\u0000`foo_bar_baz`\u0000**bold**\u0000[link](https://example.com/a?b=1&c=2)');
  corpus.push('CRLF line endings:\r\n# Heading ##\r\n- item `C#`\r\n> quote _em_\r\n```js\r\nconst x = "<>&";\r\n```');
  corpus.push('Lone CR endings:\r# Title\rParagraph **bold** with foo_bar_baz\r- list *italic*');
  corpus.push('');
  corpus.push('   \n\t\n  ');

  while (corpus.length < size) {
    const idx = corpus.length;
    const bucket = idx % 10;
    const sections = [];

    if (bucket < 3) {
      // Short note (1-2 blocks)
      sections.push(pick(rng, [pick(rng, headings), pick(rng, zhParagraphs), pick(rng, enParagraphs)]));
      if (rng() > 0.35) {
        sections.push(pick(rng, [...mixedParagraphs, ...listsAndQuotes, ...codeBlocks]));
      }
    } else if (bucket < 7) {
      // Medium note (3-5 blocks)
      sections.push(pick(rng, headings));
      sections.push(pick(rng, zhParagraphs));
      sections.push(pick(rng, enParagraphs));
      if (rng() > 0.3) sections.push(pick(rng, listsAndQuotes));
      if (rng() > 0.4) sections.push(pick(rng, codeBlocks));
      if (rng() > 0.55) sections.push(pick(rng, tables));
    } else {
      // Long multi-section note (7-11 blocks)
      const count = 7 + Math.floor(rng() * 5);
      sections.push(pick(rng, headings));
      for (let s = 1; s < count; s += 1) {
        const roll = rng();
        if (roll < 0.16) sections.push(pick(rng, headings));
        else if (roll < 0.34) sections.push(pick(rng, zhParagraphs));
        else if (roll < 0.52) sections.push(pick(rng, enParagraphs));
        else if (roll < 0.66) sections.push(pick(rng, mixedParagraphs));
        else if (roll < 0.80) sections.push(pick(rng, listsAndQuotes));
        else if (roll < 0.92) sections.push(pick(rng, codeBlocks));
        else sections.push(pick(rng, tables));
      }
    }

    // Ensure unclosed fence never eats unintended trailing content unless chosen last.
    let note = sections.join('\n\n');

    // Mix line endings deterministically: LF (most), CRLF, lone CR.
    const leMode = idx % 17;
    if (leMode === 3 || leMode === 11) {
      note = note.replace(/\n/g, '\r\n');
    } else if (leMode === 7) {
      note = note.replace(/\n/g, '\r');
    } else if (leMode === 13) {
      // Mixed CRLF and CR
      note = note.replace(/\n\n/g, '\r\n\r');
    }

    corpus.push(note);
  }

  return corpus;
}

const BOUNDARY_TEXTS = [
  null,
  undefined,
  '',
  '   ',
  '# 标题 ##',
  '# C# 与 F# 入门 ##',
  'C# / F# 与 foo_bar_baz',
  '_斜体_ __粗体__ **粗体** *斜体* ~~删除~~',
  '`foo_bar_baz` `C#` `_raw_`',
  '``a `b` c``',
  '<script>alert("xss")</script> & <img src=x onerror=\'alert(1)\'> <svg/onload=alert(2)>',
  '[safe](https://example.com/a?b=1&c=2) [http](http://example.com/fn(1)) [js](javascript:alert(1)) [data](data:text/html,hi)',
  'epoll_create1(0) head_dim dtype_bytes d_k foo_bar_baz',
  'Line1\r\nLine2\rLine3\nLine4',
  '```python\n# unclosed\nprint("<>&")',
  '\u0000sentinel\u0000`code`\u0000**bold**',
];

const MAX_LENS = [0, 3, 50, 140];
const READING_TIME_INPUTS = [0, -1, NaN, 1, 1.2, 2, 5.1];

function evaluateBoundaryCases() {
  const results = {
    escapeHtml: BOUNDARY_TEXTS.map((input, idx) => ({
      idx,
      input: input === undefined ? '__UNDEFINED__' : input,
      output: escapeHtml(input),
    })),
    renderMarkdown: BOUNDARY_TEXTS.map((input, idx) => ({
      idx,
      input: input === undefined ? '__UNDEFINED__' : input,
      output: renderMarkdown(input),
    })),
    extractPlainSummary: [],
    estimateReadingTime: BOUNDARY_TEXTS.map((input, idx) => ({
      idx,
      input: input === undefined ? '__UNDEFINED__' : input,
      output: estimateReadingTime(input),
    })),
    formatReadingTime: READING_TIME_INPUTS.map((input) => ({
      input: Number.isNaN(input) ? '__NAN__' : input,
      output: formatReadingTime(input),
    })),
  };

  for (let i = 0; i < BOUNDARY_TEXTS.length; i += 1) {
    const input = BOUNDARY_TEXTS[i];
    for (const maxLen of MAX_LENS) {
      results.extractPlainSummary.push({
        idx: i,
        maxLen,
        output: extractPlainSummary(input, maxLen),
      });
    }
  }

  return results;
}

function computeSnapshot(corpus) {
  const corpusSha256 = combinedDigest(corpus);

  const renderOutputs = new Array(corpus.length);
  const renderHashes = new Array(corpus.length);
  const summary140Outputs = new Array(corpus.length);
  const summary140Hashes = new Array(corpus.length);
  const summary80Outputs = new Array(corpus.length);
  const summary80Hashes = new Array(corpus.length);
  const readingTimeCombined = new Array(corpus.length);
  const readingTimeHashes = new Array(corpus.length);

  let renderTotalLen = 0;
  let summary140TotalLen = 0;
  let summary80TotalLen = 0;
  let readingTimeTotalLen = 0;

  for (let i = 0; i < corpus.length; i += 1) {
    const note = corpus[i];

    const rendered = renderMarkdown(note);
    renderOutputs[i] = rendered;
    renderHashes[i] = sha256(rendered);
    renderTotalLen += rendered.length;

    const sum140 = extractPlainSummary(note);
    summary140Outputs[i] = sum140;
    summary140Hashes[i] = sha256(sum140);
    summary140TotalLen += sum140.length;

    const sum80 = extractPlainSummary(note, 80);
    summary80Outputs[i] = sum80;
    summary80Hashes[i] = sha256(sum80);
    summary80TotalLen += sum80.length;

    const minutes = estimateReadingTime(note);
    const formatted = formatReadingTime(minutes);
    const rt = `${minutes}|${formatted}`;
    readingTimeCombined[i] = rt;
    readingTimeHashes[i] = sha256(rt);
    readingTimeTotalLen += rt.length;
  }

  const boundaryResults = evaluateBoundaryCases();
  const boundaryJson = JSON.stringify(boundaryResults);

  return {
    corpusSize: corpus.length,
    corpusSha256,
    render: {
      combinedSha256: combinedDigest(renderOutputs),
      totalLength: renderTotalLen,
      perNoteSha256: renderHashes,
    },
    summary: {
      combinedSha256: combinedDigest(summary140Outputs),
      totalLength: summary140TotalLen,
      perNoteSha256: summary140Hashes,
    },
    summary80: {
      combinedSha256: combinedDigest(summary80Outputs),
      totalLength: summary80TotalLen,
      perNoteSha256: summary80Hashes,
    },
    readingTime: {
      combinedSha256: combinedDigest(readingTimeCombined),
      totalLength: readingTimeTotalLen,
      perNoteSha256: readingTimeHashes,
    },
    boundary: {
      sha256: sha256(boundaryJson),
      length: boundaryJson.length,
      json: boundaryJson,
    },
  };
}

function comparePerNote(label, actualArr, expectedArr, mismatches) {
  if (!Array.isArray(expectedArr) || actualArr.length !== expectedArr.length) {
    mismatches.push(`${label}.length: actual=${actualArr.length} expected=${expectedArr?.length}`);
    return;
  }
  for (let i = 0; i < actualArr.length; i += 1) {
    if (actualArr[i] !== expectedArr[i]) {
      mismatches.push(`${label}[${i}]: actual=${actualArr[i]} expected=${expectedArr[i]}`);
      if (mismatches.length >= 20) return;
    }
  }
}

function verifySnapshot(actual, expected) {
  const mismatches = [];

  if (actual.corpusSize !== expected.corpusSize) {
    mismatches.push(`corpusSize: actual=${actual.corpusSize} expected=${expected.corpusSize}`);
  }
  if (actual.corpusSha256 !== expected.corpusSha256) {
    mismatches.push(`corpusSha256: actual=${actual.corpusSha256} expected=${expected.corpusSha256}`);
  }

  for (const key of ['render', 'summary', 'summary80', 'readingTime']) {
    if (!expected[key]) {
      mismatches.push(`${key}: missing in baseline`);
      continue;
    }
    if (actual[key].combinedSha256 !== expected[key].combinedSha256) {
      mismatches.push(
        `${key}.combinedSha256: actual=${actual[key].combinedSha256} expected=${expected[key].combinedSha256}`
      );
    }
    if (actual[key].totalLength !== expected[key].totalLength) {
      mismatches.push(
        `${key}.totalLength: actual=${actual[key].totalLength} expected=${expected[key].totalLength}`
      );
    }
    if (mismatches.length < 20) {
      comparePerNote(`${key}.perNoteSha256`, actual[key].perNoteSha256, expected[key].perNoteSha256, mismatches);
    }
  }

  if (!expected.boundary) {
    mismatches.push('boundary: missing in baseline');
  } else {
    if (actual.boundary.sha256 !== expected.boundary.sha256) {
      mismatches.push(`boundary.sha256: actual=${actual.boundary.sha256} expected=${expected.boundary.sha256}`);
    }
    if (actual.boundary.length !== expected.boundary.length) {
      mismatches.push(`boundary.length: actual=${actual.boundary.length} expected=${expected.boundary.length}`);
    }
    if (actual.boundary.json !== expected.boundary.json) {
      let diffPos = 0;
      const minLen = Math.min(actual.boundary.json.length, expected.boundary.json.length);
      while (diffPos < minLen && actual.boundary.json[diffPos] === expected.boundary.json[diffPos]) {
        diffPos += 1;
      }
      mismatches.push(
        `boundary.json: mismatch at char ${diffPos} (actual=${JSON.stringify(
          actual.boundary.json.slice(Math.max(0, diffPos - 20), diffPos + 40)
        )}, expected=${JSON.stringify(expected.boundary.json.slice(Math.max(0, diffPos - 20), diffPos + 40))})`
      );
    }
  }

  return mismatches;
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const sum = values.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  return {
    median: round3(median),
    mean: round3(mean),
    min: round3(sorted[0]),
    max: round3(sorted[n - 1]),
  };
}

function round3(v) {
  return Number(v.toFixed(3));
}

function runTimedBenchmark(corpus) {
  let checksum = 0;

  // Warmup rounds (untimed)
  for (let r = 0; r < WARMUP_ROUNDS; r += 1) {
    for (let i = 0; i < corpus.length; i += 1) {
      checksum += renderMarkdown(corpus[i]).length;
    }
    for (let i = 0; i < corpus.length; i += 1) {
      checksum += extractPlainSummary(corpus[i]).length;
    }
  }

  const renderSamples = [];
  const summarySamples = [];
  const totalSamples = [];

  for (let r = 0; r < MEASURE_ROUNDS; r += 1) {
    const t0 = performance.now();
    for (let i = 0; i < corpus.length; i += 1) {
      checksum += renderMarkdown(corpus[i]).length;
    }
    const t1 = performance.now();
    for (let i = 0; i < corpus.length; i += 1) {
      checksum += extractPlainSummary(corpus[i]).length;
    }
    const t2 = performance.now();

    const renderMs = t1 - t0;
    const summaryMs = t2 - t1;
    renderSamples.push(renderMs);
    summarySamples.push(summaryMs);
    totalSamples.push(renderMs + summaryMs);
  }

  return {
    render: stats(renderSamples),
    summary: stats(summarySamples),
    total: stats(totalSamples),
    checksum,
  };
}

function main() {
  assertExports();
  const writeBaseline = process.argv.includes('--write-baseline');
  const corpus = buildCorpus(CORPUS_SIZE);

  // Equivalence verification (strictly outside the timed loop)
  const snapshot = computeSnapshot(corpus);

  if (writeBaseline) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    console.log(`BASELINE_WRITTEN=${BASELINE_PATH}`);
  } else {
    let baseline;
    try {
      baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    } catch (err) {
      console.error(`EQUIVALENCE=FAIL`);
      console.error(`Failed to read baseline at ${BASELINE_PATH}: ${err.message}`);
      process.exit(1);
    }

    const mismatches = verifySnapshot(snapshot, baseline);
    if (mismatches.length > 0) {
      console.error(`EQUIVALENCE=FAIL`);
      for (const m of mismatches) {
        console.error(`MISMATCH ${m}`);
      }
      process.exit(1);
    }
  }

  // Timed benchmark loop
  const result = runTimedBenchmark(corpus);

  console.log(`CORPUS_SIZE=${CORPUS_SIZE}`);
  console.log(`WARMUP_ROUNDS=${WARMUP_ROUNDS}`);
  console.log(`MEASURE_ROUNDS=${MEASURE_ROUNDS}`);
  console.log(`CORPUS_SHA256=${snapshot.corpusSha256}`);
  console.log(`RENDER_MEDIAN_MS=${result.render.median}`);
  console.log(`RENDER_MEAN_MS=${result.render.mean}`);
  console.log(`RENDER_MIN_MS=${result.render.min}`);
  console.log(`RENDER_MAX_MS=${result.render.max}`);
  console.log(`SUMMARY_MEDIAN_MS=${result.summary.median}`);
  console.log(`SUMMARY_MEAN_MS=${result.summary.mean}`);
  console.log(`SUMMARY_MIN_MS=${result.summary.min}`);
  console.log(`SUMMARY_MAX_MS=${result.summary.max}`);
  console.log(`TOTAL_MEDIAN_MS=${result.total.median}`);
  console.log(`TOTAL_MEAN_MS=${result.total.mean}`);
  console.log(`TOTAL_MIN_MS=${result.total.min}`);
  console.log(`TOTAL_MAX_MS=${result.total.max}`);
  console.log(`CHECKSUM=${result.checksum}`);
  console.log(`EQUIVALENCE=PASS`);
}

main();
