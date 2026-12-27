// Pure ES module: no Node-only imports so it can be served directly to the browser.

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

const INLINE_TOKEN_RE = /(`+)([\s\S]*?)\1|\[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))*)\)|(\*\*)([\s\S]+?)\*\*|(~~)([\s\S]+?)~~|(\*)([^*\n]+?)\*|(_)([^_\n]+?)_/g;

function renderInline(text) {
  const source = String(text ?? '');
  const re = new RegExp(INLINE_TOKEN_RE.source, 'g');
  let out = '';
  let lastIndex = 0;

  let match;
  while ((match = re.exec(source)) !== null) {
    out += escapeHtml(source.slice(lastIndex, match.index));
    lastIndex = re.lastIndex;

    if (match[1] !== undefined) {
      // Inline code: literal content, escaped.
      out += `<code>${escapeHtml(match[2])}</code>`;
    } else if (match[3] !== undefined) {
      const label = match[3];
      const url = match[4].trim();
      if (/^https?:\/\/[^\s<>"'`]+$/i.test(url)) {
        out += `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${renderInline(label)}</a>`;
      } else {
        // Reject javascript:, data:, vbscript:, relative or malformed URLs.
        out += escapeHtml(label);
      }
    } else if (match[5] !== undefined) {
      out += `<strong>${renderInline(match[6])}</strong>`;
    } else if (match[7] !== undefined) {
      out += `<del>${renderInline(match[8])}</del>`;
    } else if (match[9] !== undefined) {
      out += `<em>${renderInline(match[10])}</em>`;
    } else if (match[11] !== undefined) {
      out += `<em>${renderInline(match[12])}</em>`;
    }
  }

  out += escapeHtml(source.slice(lastIndex));
  return out;
}

const FENCE_OPEN_RE = /^ {0,3}```([^\n`]*)$/;
const FENCE_CLOSE_RE = /^ {0,3}```\s*$/;
const HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*)$/;
const QUOTE_RE = /^ {0,3}>\s?/;
const UL_RE = /^ {0,3}[-*+]\s+(.*)$/;
const OL_RE = /^ {0,3}\d+\.\s+(.*)$/;

function isBlockStart(line) {
  return (
    FENCE_OPEN_RE.test(line) ||
    HR_RE.test(line) ||
    HEADING_RE.test(line) ||
    QUOTE_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

export function renderMarkdown(markdown) {
  const normalized = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const lang = fence[1].trim().split(/\s+/)[0] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      const code = codeLines.join('\n');
      html.push(
        '<div class="code-block">' +
          '<div class="code-block-header">' +
          `<span class="code-lang">${escapeHtml(lang)}</span>` +
          '<button type="button" class="code-copy-btn" data-copy-code>复制</button>' +
          '</div>' +
          `<pre><code>${escapeHtml(code)}</code></pre>` +
          '</div>'
      );
      continue;
    }

    if (HR_RE.test(line)) {
      html.push('<hr>');
      i += 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_RE, ''));
        i += 1;
      }
      html.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    const ul = UL_RE.exec(line);
    if (ul) {
      const items = [];
      while (i < lines.length) {
        const item = UL_RE.exec(lines[i]);
        if (!item) break;
        items.push(`<li>${renderInline(item[1])}</li>`);
        i += 1;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    const ol = OL_RE.exec(line);
    if (ol) {
      const items = [];
      while (i < lines.length) {
        const item = OL_RE.exec(lines[i]);
        if (!item) break;
        items.push(`<li>${renderInline(item[1])}</li>`);
        i += 1;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const paraLines = [];
    while (i < lines.length && lines[i].trim() && !(paraLines.length > 0 && isBlockStart(lines[i]))) {
      paraLines.push(lines[i]);
      i += 1;
    }
    html.push(`<p>${paraLines.map((l) => renderInline(l)).join('<br>')}</p>`);
  }

  return html.join('\n');
}

const FENCED_BLOCK_RE = /^ {0,3}```[^\n]*\n([\s\S]*?)^ {0,3}```\s*$/gm;
const INLINE_CODE_RE = /(`+)([\s\S]*?)\1/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
const WORD_TOKEN_RE = /[A-Za-z0-9]+(?:['’_.-][A-Za-z0-9]+)*[#+]*/g;

function markdownToPlainText(markdown, { truncateFences = false } = {}) {
  let text = String(markdown ?? '').replace(/\r\n?/g, '\n');

  let sentinel = '\u0000';
  while (text.includes(sentinel)) {
    sentinel += '\u0000';
  }
  const protectedSegments = [];
  const protect = (value) => {
    const token = `${sentinel}${protectedSegments.length}${sentinel}`;
    protectedSegments.push(value);
    return token;
  };

  // Preserve code block content without fence markers; optionally truncate for summaries.
  text = text.replace(FENCED_BLOCK_RE, (_full, code) => {
    const lines = code
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const snippet = truncateFences
      ? lines.slice(0, 2).join(' ').slice(0, 60)
      : lines.join(' ');
    return snippet ? ` ${protect(snippet)} ` : ' ';
  });
  // Unclosed fence: remove the marker line.
  text = text.replace(/^ {0,3}```[^\n]*$/gm, ' ');

  // Protect inline code content before stripping markdown syntax.
  text = text.replace(INLINE_CODE_RE, (_full, _ticks, code) => protect(code));

  text = text
    .replace(/\[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g, '$1')
    .replace(/^ {0,3}>\s?/gm, '')
    .replace(/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
    .replace(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/gm, '$1')
    .replace(/^ {0,3}(?:[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/(^|[^A-Za-z0-9_])__(\S(?:[^\n]*?\S)??)__(?![A-Za-z0-9_])/g, '$1$2')
    .replace(/(^|[^A-Za-z0-9_])_(\S(?:[^\n]*?\S)??)_(?![A-Za-z0-9_])/g, '$1$2')
    .replace(/\*\*(\S(?:[^\n]*?\S)??)\*\*/g, '$1')
    .replace(/~~(\S(?:[^\n]*?\S)??)~~/g, '$1')
    .replace(/\*(\S(?:[^\n]*?\S)??)\*/g, '$1');

  if (protectedSegments.length > 0) {
    const tokenRe = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g');
    text = text.replace(tokenRe, (_full, idx) => protectedSegments[Number(idx)]);
  }

  return text.replace(/\s+/g, ' ').trim();
}

export function extractPlainSummary(markdown, maxLen = 140) {
  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 140;
  const text = markdownToPlainText(markdown, { truncateFences: true });

  if (text.length <= limit) return text;
  if (limit === 0) return '';
  return `${text.slice(0, limit - 1)}…`;
}

export function estimateReadingTime(markdown) {
  const plain = markdownToPlainText(markdown, { truncateFences: false });
  if (!plain) return 1;

  const cjkMatches = plain.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkText = plain.replace(CJK_CHAR_RE, ' ');
  const wordMatches = nonCjkText.match(WORD_TOKEN_RE);
  const wordCount = wordMatches ? wordMatches.length : 0;

  // 300 CJK chars/min + 200 words/min using exact integer numerator/denominator (LCM = 600).
  return Math.max(1, Math.ceil((cjkCount * 2 + wordCount * 3) / 600));
}

export function formatReadingTime(minutes) {
  const parsed = Number(minutes);
  const normalized = Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : 1;
  return `约 ${normalized} 分钟`;
}
