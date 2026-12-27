import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, renderMarkdown, extractPlainSummary } from '../src/markdown.js';

test('escapeHtml escapes all dangerous characters', () => {
  assert.equal(
    escapeHtml(`<script>alert("x" & 'y')</script>`),
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
  );
  assert.equal(escapeHtml(null), '');
});

test('renderMarkdown renders headings h1 through h6', () => {
  const html = renderMarkdown('# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6');
  assert.equal(
    html,
    '<h1>H1</h1>\n<h2>H2</h2>\n<h3>H3</h3>\n<h4>H4</h4>\n<h5>H5</h5>\n<h6>H6</h6>'
  );
});

test('renderMarkdown renders exact fenced code block markup and preserves code literally', () => {
  const code = 'def f(x):\n    return x < 1 & x > 0';
  const html = renderMarkdown(`\`\`\`python\n${code}\n\`\`\``);
  assert.equal(
    html,
    '<div class="code-block">' +
      '<div class="code-block-header">' +
      '<span class="code-lang">python</span>' +
      '<button type="button" class="code-copy-btn" data-copy-code>复制</button>' +
      '</div>' +
      `<pre><code>def f(x):\n    return x &lt; 1 &amp; x &gt; 0</code></pre>` +
      '</div>'
  );
});

test('renderMarkdown handles unlabeled and unclosed fences', () => {
  const html = renderMarkdown('```\nplain <b>text</b>\n```');
  assert.match(html, /<span class="code-lang"><\/span>/);
  assert.match(html, /<pre><code>plain &lt;b&gt;text&lt;\/b&gt;<\/code><\/pre>/);

  const unclosed = renderMarkdown('```js\nlet a = 1;');
  assert.match(unclosed, /<pre><code>let a = 1;<\/code><\/pre>/);
});

test('renderMarkdown renders inline formatting, paragraphs and line breaks', () => {
  const html = renderMarkdown('A **bold** *italic* ~~gone~~ `code`\nsecond line\n\nnew paragraph');
  assert.equal(
    html,
    '<p>A <strong>bold</strong> <em>italic</em> <del>gone</del> <code>code</code><br>second line</p>\n<p>new paragraph</p>'
  );
});

test('renderMarkdown renders unordered/ordered lists, blockquotes and horizontal rules', () => {
  const html = renderMarkdown(
    '- first\n* second\n\n1. one\n2. two\n\n> quoted **text**\n\n---'
  );
  assert.match(html, /<ul><li>first<\/li><li>second<\/li><\/ul>/);
  assert.match(html, /<ol><li>one<\/li><li>two<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>quoted <strong>text<\/strong><\/p><\/blockquote>/);
  assert.match(html, /<hr>/);
});

test('renderMarkdown allows only http/https links', () => {
  const html = renderMarkdown(
    '[docs](https://example.com/a?b=1&c=2) [site](http://example.org) ' +
      '[bad](javascript:alert(1)) [data](data:text/html,<script>alert(1)</script>) ' +
      '[relative](/secret) [vbs](vbscript:msgbox(1))'
  );
  assert.match(html, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2"[^>]*>docs<\/a>/);
  assert.match(html, /<a href="http:\/\/example\.org"[^>]*>site<\/a>/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.equal((html.match(/<a /g) || []).length, 2);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /data:text/i);
  assert.doesNotMatch(html, /vbscript:/i);
  assert.doesNotMatch(html, /href="\/secret"/);
});

test('renderMarkdown strictly escapes raw HTML to prevent XSS', () => {
  const payload = [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '<div onclick="alert(1)">raw</div>',
    '<svg/onload=alert(1)>',
    '```html\n<script>alert(2)</script>\n```',
    '[click](javascript:alert(3))',
  ].join('\n\n');
  const html = renderMarkdown(payload);
  assert.doesNotMatch(html, /<(script|img|svg|iframe|div\s+onclick)/i);
  assert.doesNotMatch(html, /<[^>]*\s+on(?:error|click|load)\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /&lt;div onclick=&quot;alert\(1\)&quot;&gt;raw&lt;\/div&gt;/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
});

test('extractPlainSummary strips markdown syntax and collapses whitespace', () => {
  const md = [
    '# 标题 ##',
    '',
    '这是 **粗体** 和 *斜体*，`inline code`，~~删除~~，以及 [链接](https://example.com)。',
    '',
    '- 列表项 A',
    '1. 列表项 B',
    '> 引用文本',
    '',
    '---',
    '',
    '```python',
    'print("hello")',
    '```',
  ].join('\n');
  const summary = extractPlainSummary(md);
  assert.match(summary, /标题/);
  assert.doesNotMatch(summary, /[#*`_~>]/);
  assert.doesNotMatch(summary, /https?:\/\//);
  assert.doesNotMatch(summary, /```/);
  assert.match(summary, /链接/);
  assert.match(summary, /列表项 A/);
  assert.doesNotMatch(summary, /\s{2,}/);
  assert.doesNotMatch(summary, /\n/);
});

test('extractPlainSummary truncates to maxLen with ellipsis', () => {
  const md = 'A'.repeat(300);
  const summary = extractPlainSummary(md, 50);
  assert.equal(summary.length, 50);
  assert.equal(summary, `${'A'.repeat(49)}…`);
  assert.equal(extractPlainSummary('short', 140), 'short');
  assert.equal(extractPlainSummary('abcdef', 3), 'ab…');
});

test('extractPlainSummary preserves # in language names while stripping ATX headings', () => {
  assert.equal(extractPlainSummary('# 标题 ##'), '标题');
  assert.equal(extractPlainSummary('# C# 与 F# 入门 ##'), 'C# 与 F# 入门');
  assert.equal(extractPlainSummary('# C#'), 'C#');
  assert.equal(extractPlainSummary('学习 C# 和 F# 语言'), '学习 C# 和 F# 语言');
  assert.equal(extractPlainSummary('> # 引用标题 ##'), '引用标题');
  assert.equal(extractPlainSummary('# foo# ##'), 'foo#');
});

test('extractPlainSummary preserves snake_case identifiers in prose', () => {
  assert.equal(extractPlainSummary('foo_bar_baz'), 'foo_bar_baz');
  assert.equal(
    extractPlainSummary('foo_bar_baz 和 alpha_beta'),
    'foo_bar_baz 和 alpha_beta'
  );
  assert.equal(
    extractPlainSummary('调用 epoll_create1(0) 与 head_dim、d_k'),
    '调用 epoll_create1(0) 与 head_dim、d_k'
  );
  assert.equal(
    extractPlainSummary('保留 foo_bar_baz，但剥离 _斜体_ 和 alpha_beta'),
    '保留 foo_bar_baz，但剥离 斜体 和 alpha_beta'
  );
});

test('extractPlainSummary protects inline code and fenced code block contents', () => {
  assert.equal(extractPlainSummary('`foo_bar_baz`'), 'foo_bar_baz');
  assert.equal(
    extractPlainSummary('使用 `foo_bar_baz`、`C#` 和 `_raw_`'),
    '使用 foo_bar_baz、C# 和 _raw_'
  );
  assert.equal(extractPlainSummary('`# literal ##` 和 `**keep**`'), '# literal ## 和 **keep**');
  assert.equal(
    extractPlainSummary('```python\ndef foo_bar_baz(x):\n    return x * 2 # calc ~~raw~~\n```'),
    'def foo_bar_baz(x): return x * 2 # calc ~~raw~~'
  );
  assert.equal(
    extractPlainSummary('```js\nconst a = foo_bar_baz;'),
    'const a = foo_bar_baz;'
  );
  assert.equal(
    extractPlainSummary('```py\nprint("foo_bar_baz")\n```'),
    'print("foo_bar_baz")'
  );
});

test('extractPlainSummary strips paired emphasis and strikethrough syntax markers', () => {
  assert.equal(
    extractPlainSummary('**粗体** __粗体__ *斜体* _斜体_ ~~删除~~'),
    '粗体 粗体 斜体 斜体 删除'
  );
  assert.equal(
    extractPlainSummary('中文_斜体_中文，还有中文__粗体__中文。'),
    '中文斜体中文，还有中文粗体中文。'
  );
  assert.equal(
    extractPlainSummary('(_斜体_)与（__粗体__）'),
    '(斜体)与（粗体）'
  );
  assert.equal(
    extractPlainSummary('**a** **b** _c_ _d_ *e* *f* ~~g~~ ~~h~~'),
    'a b c d e f g h'
  );
  assert.equal(extractPlainSummary('_a_**b** 和 **c**_d_'), 'ab 和 cd');
  assert.equal(extractPlainSummary('***粗斜体*** 和 ___粗斜体___'), '粗斜体 和 粗斜体');
  assert.equal(extractPlainSummary('2 * 3 * 4'), '2 * 3 * 4');
});
