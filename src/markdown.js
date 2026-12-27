// Pure ES module: no Node-only imports so it can be served directly to the browser.

const SAFE_URL_RE = /^https?:\/\/[^\s<>"'`]+$/i;
const ESC_RE = /[&<>"']/g;
const INLINE_SCAN_RE = /[`[*~_]/g;

function escapeChar(ch) {
  if (ch === '&') return '&amp;';
  if (ch === '<') return '&lt;';
  if (ch === '>') return '&gt;';
  if (ch === '"') return '&quot;';
  return '&#39;';
}

export function escapeHtml(str) {
  const s = String(str ?? '');
  if (s.length === 0) return s;
  return s.replace(ESC_RE, escapeChar);
}

function renderInline(source, start = 0, end = source.length) {
  if (start >= end) return '';

  let out = '';
  let plainStart = start;
  let i = start;

  while (i < end) {
    INLINE_SCAN_RE.lastIndex = i;
    const match = INLINE_SCAN_RE.exec(source);
    if (match === null || match.index >= end) break;
    i = match.index;
    const ch = source.charCodeAt(i);

    if (ch === 96) {
      // Inline code: (`+)([\s\S]*?)\1
      let runEnd = i + 1;
      while (runEnd < end && source.charCodeAt(runEnd) === 96) runEnd += 1;
      const runLen = runEnd - i;
      if (runLen === 1) {
        const close = source.indexOf('`', i + 1);
        if (close !== -1 && close < end) {
          if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
          out += `<code>${escapeHtml(source.slice(i + 1, close))}</code>`;
          i = close + 1;
          plainStart = i;
          continue;
        }
      } else {
        let matched = false;
        for (let r = runLen; r >= 1; r -= 1) {
          const ticks = r === 1 ? '`' : source.slice(i, i + r);
          const close = source.indexOf(ticks, i + r);
          if (close !== -1 && close + r <= end) {
            if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
            out += `<code>${escapeHtml(source.slice(i + r, close))}</code>`;
            i = close + r;
            plainStart = i;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
      i += 1;
      continue;
    }

    if (ch === 91) {
      // Link: \[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))*)\)
      let closeBracket = i + 1;
      while (closeBracket < end) {
        const bc = source.charCodeAt(closeBracket);
        if (bc === 93 || bc === 10) break;
        closeBracket += 1;
      }
      if (
        closeBracket > i + 1 &&
        closeBracket + 1 < end &&
        source.charCodeAt(closeBracket) === 93 &&
        source.charCodeAt(closeBracket + 1) === 40
      ) {
        let p = closeBracket + 2;
        let urlEnd = -1;
        while (p < end) {
          const uc = source.charCodeAt(p);
          if (uc === 10) break;
          if (uc === 41) {
            urlEnd = p;
            break;
          }
          if (uc === 40) {
            let inner = p + 1;
            let closed = false;
            while (inner < end) {
              const ic = source.charCodeAt(inner);
              if (ic === 10 || ic === 40) break;
              if (ic === 41) {
                closed = true;
                break;
              }
              inner += 1;
            }
            if (!closed) break;
            p = inner + 1;
            continue;
          }
          p += 1;
        }
        if (urlEnd !== -1) {
          const url = source.slice(closeBracket + 2, urlEnd).trim();
          if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
          if (SAFE_URL_RE.test(url)) {
            out += `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${renderInline(source, i + 1, closeBracket)}</a>`;
          } else {
            // Reject javascript:, data:, vbscript:, relative or malformed URLs.
            out += escapeHtml(source.slice(i + 1, closeBracket));
          }
          i = urlEnd + 1;
          plainStart = i;
          continue;
        }
      }
      i += 1;
      continue;
    }

    if (ch === 42) {
      // Strong: (\*\*)([\s\S]+?)\*\*
      if (i + 1 < end && source.charCodeAt(i + 1) === 42) {
        const close = source.indexOf('**', i + 3);
        if (close !== -1 && close + 1 < end) {
          if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
          out += `<strong>${renderInline(source, i + 2, close)}</strong>`;
          i = close + 2;
          plainStart = i;
          continue;
        }
      } else if (i + 1 < end && source.charCodeAt(i + 1) !== 10) {
        // Emphasis: (\*)([^*\n]+?)\*
        let p = i + 2;
        let matched = false;
        while (p < end) {
          const ec = source.charCodeAt(p);
          if (ec === 10) break;
          if (ec === 42) {
            if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
            out += `<em>${renderInline(source, i + 1, p)}</em>`;
            i = p + 1;
            plainStart = i;
            matched = true;
            break;
          }
          p += 1;
        }
        if (matched) continue;
      }
      i += 1;
      continue;
    }

    if (ch === 126) {
      // Strikethrough: (~~)([\s\S]+?)~~
      if (i + 1 < end && source.charCodeAt(i + 1) === 126) {
        const close = source.indexOf('~~', i + 3);
        if (close !== -1 && close + 1 < end) {
          if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
          out += `<del>${renderInline(source, i + 2, close)}</del>`;
          i = close + 2;
          plainStart = i;
          continue;
        }
      }
      i += 1;
      continue;
    }

    // Emphasis: (_)([^_\n]+?)_
    if (i + 1 < end) {
      const next = source.charCodeAt(i + 1);
      if (next !== 95 && next !== 10) {
        let p = i + 2;
        let matched = false;
        while (p < end) {
          const ec = source.charCodeAt(p);
          if (ec === 10) break;
          if (ec === 95) {
            if (plainStart < i) out += escapeHtml(source.slice(plainStart, i));
            out += `<em>${renderInline(source, i + 1, p)}</em>`;
            i = p + 1;
            plainStart = i;
            matched = true;
            break;
          }
          p += 1;
        }
        if (matched) continue;
      }
    }
    i += 1;
  }

  if (plainStart === start) {
    return escapeHtml(start === 0 && end === source.length ? source : source.slice(start, end));
  }
  if (plainStart < end) out += escapeHtml(source.slice(plainStart, end));
  return out;
}

function isBlankRange(str, start, end) {
  for (let i = start; i < end; i += 1) {
    if (!isWsChar(str.charCodeAt(i))) return false;
  }
  return true;
}

function parseFenceOpenLang(str, p, lineEnd) {
  if (
    p + 2 >= lineEnd ||
    str.charCodeAt(p) !== 96 ||
    str.charCodeAt(p + 1) !== 96 ||
    str.charCodeAt(p + 2) !== 96
  ) {
    return null;
  }
  const restStart = p + 3;
  const bt = str.indexOf('`', restStart);
  if (bt !== -1 && bt < lineEnd) return null;
  let s = restStart;
  while (s < lineEnd && isWsChar(str.charCodeAt(s))) s += 1;
  if (s >= lineEnd) return '';
  let e = s + 1;
  while (e < lineEnd && !isWsChar(str.charCodeAt(e))) e += 1;
  return str.slice(s, e);
}

function isHrAt(str, p, lineEnd) {
  const ch = str.charCodeAt(p);
  if (ch !== 45 && ch !== 42 && ch !== 95) return false;
  let k = p + 1;
  while (k < lineEnd && str.charCodeAt(k) === ch) k += 1;
  if (k - p < 3) return false;
  while (k < lineEnd) {
    if (!isWsChar(str.charCodeAt(k))) return false;
    k += 1;
  }
  return true;
}

function headingContentStart(str, p, lineEnd) {
  let k = p + 1;
  while (k < lineEnd && str.charCodeAt(k) === 35) k += 1;
  const level = k - p;
  if (level > 6 || k >= lineEnd || !isWsChar(str.charCodeAt(k))) return -1;
  k += 1;
  while (k < lineEnd && isWsChar(str.charCodeAt(k))) k += 1;
  return k;
}

function ulContentStart(str, p, lineEnd) {
  if (p + 1 >= lineEnd || !isWsChar(str.charCodeAt(p + 1))) return -1;
  let k = p + 2;
  while (k < lineEnd && isWsChar(str.charCodeAt(k))) k += 1;
  return k;
}

function olContentStart(str, p, lineEnd) {
  let k = p + 1;
  while (k < lineEnd) {
    const c = str.charCodeAt(k);
    if (c < 48 || c > 57) break;
    k += 1;
  }
  if (k + 1 >= lineEnd || str.charCodeAt(k) !== 46 || !isWsChar(str.charCodeAt(k + 1))) {
    return -1;
  }
  k += 2;
  while (k < lineEnd && isWsChar(str.charCodeAt(k))) k += 1;
  return k;
}

function isBlockStartAt(str, start, end) {
  const p = firstNonSpaceOffset(str, start, end);
  if (p >= end) return false;
  const ch = str.charCodeAt(p);
  if (ch === 35) return headingContentStart(str, p, end) !== -1;
  if (ch === 62) return true;
  if (ch === 45 || ch === 42) {
    return isHrAt(str, p, end) || (p + 1 < end && isWsChar(str.charCodeAt(p + 1)));
  }
  if (ch === 43) return p + 1 < end && isWsChar(str.charCodeAt(p + 1));
  if (ch === 95) return isHrAt(str, p, end);
  if (ch >= 48 && ch <= 57) return olContentStart(str, p, end) !== -1;
  if (ch === 96) {
    if (
      p + 2 < end &&
      str.charCodeAt(p + 1) === 96 &&
      str.charCodeAt(p + 2) === 96
    ) {
      const bt = str.indexOf('`', p + 3);
      return bt === -1 || bt >= end;
    }
    return false;
  }
  return false;
}

export function renderMarkdown(markdown) {
  let source = String(markdown ?? '');
  if (source.length === 0) return '';
  if (source.indexOf('\r') !== -1) source = source.replace(CRLF_RE, '\n');
  const len = source.length;

  let out = '';
  let pos = 0;

  while (pos < len) {
    const nl = source.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const nextPos = nl === -1 ? len : nl + 1;

    if (pos === lineEnd || isBlankRange(source, pos, lineEnd)) {
      pos = nextPos;
      continue;
    }

    const p = firstNonSpaceOffset(source, pos, lineEnd);
    const ch = source.charCodeAt(p);

    if (ch === 96) {
      const lang = parseFenceOpenLang(source, p, lineEnd);
      if (lang !== null) {
        let scanPos = nextPos;
        let prevLineEnd = nextPos;
        let closeNext = -1;
        while (scanPos < len) {
          const sNl = source.indexOf('\n', scanPos);
          const sEnd = sNl === -1 ? len : sNl;
          const sNext = sNl === -1 ? len : sNl + 1;
          if (isFenceCloseAt(source, scanPos, sEnd)) {
            closeNext = sNext;
            break;
          }
          prevLineEnd = sEnd;
          scanPos = sNext;
        }
        let code;
        if (closeNext !== -1) {
          code = scanPos === nextPos ? '' : source.slice(nextPos, prevLineEnd);
          pos = closeNext;
        } else {
          code = source.slice(nextPos, len);
          pos = len;
        }
        if (out.length > 0) out += '\n';
        out +=
          '<div class="code-block">' +
          '<div class="code-block-header">' +
          `<span class="code-lang">${escapeHtml(lang)}</span>` +
          '<button type="button" class="code-copy-btn" data-copy-code>复制</button>' +
          '</div>' +
          `<pre><code>${escapeHtml(code)}</code></pre>` +
          '</div>';
        continue;
      }
    } else if (ch === 45 || ch === 42 || ch === 95) {
      if (isHrAt(source, p, lineEnd)) {
        if (out.length > 0) out += '\n';
        out += '<hr>';
        pos = nextPos;
        continue;
      }
      if (ch !== 95) {
        const firstContent = ulContentStart(source, p, lineEnd);
        if (firstContent !== -1) {
          if (out.length > 0) out += '\n';
          out += `<ul><li>${renderInline(source, firstContent, lineEnd)}</li>`;
          pos = nextPos;
          while (pos < len) {
            const uNl = source.indexOf('\n', pos);
            const uEnd = uNl === -1 ? len : uNl;
            const up = firstNonSpaceOffset(source, pos, uEnd);
            if (up >= uEnd) break;
            const uc = source.charCodeAt(up);
            if (uc !== 45 && uc !== 42 && uc !== 43) break;
            const uContent = ulContentStart(source, up, uEnd);
            if (uContent === -1) break;
            out += `<li>${renderInline(source, uContent, uEnd)}</li>`;
            pos = uNl === -1 ? len : uNl + 1;
          }
          out += '</ul>';
          continue;
        }
      }
    } else if (ch === 35) {
      const hContent = headingContentStart(source, p, lineEnd);
      if (hContent !== -1) {
        let level = 1;
        while (p + level < lineEnd && source.charCodeAt(p + level) === 35) level += 1;
        if (out.length > 0) out += '\n';
        out += `<h${level}>${renderInline(source, hContent, lineEnd)}</h${level}>`;
        pos = nextPos;
        continue;
      }
    } else if (ch === 62) {
      let quoteText = '';
      let qStart = p + 1;
      if (qStart < lineEnd && isWsChar(source.charCodeAt(qStart))) qStart += 1;
      if (qStart < lineEnd) quoteText = source.slice(qStart, lineEnd);
      pos = nextPos;
      while (pos < len) {
        const qNl = source.indexOf('\n', pos);
        const qEnd = qNl === -1 ? len : qNl;
        const qp = firstNonSpaceOffset(source, pos, qEnd);
        if (qp >= qEnd || source.charCodeAt(qp) !== 62) break;
        let qs = qp + 1;
        if (qs < qEnd && isWsChar(source.charCodeAt(qs))) qs += 1;
        quoteText += qs < qEnd ? `\n${source.slice(qs, qEnd)}` : '\n';
        pos = qNl === -1 ? len : qNl + 1;
      }
      if (out.length > 0) out += '\n';
      out += `<blockquote>${renderMarkdown(quoteText)}</blockquote>`;
      continue;
    } else if (ch === 43) {
      const firstContent = ulContentStart(source, p, lineEnd);
      if (firstContent !== -1) {
        if (out.length > 0) out += '\n';
        out += `<ul><li>${renderInline(source, firstContent, lineEnd)}</li>`;
        pos = nextPos;
        while (pos < len) {
          const uNl = source.indexOf('\n', pos);
          const uEnd = uNl === -1 ? len : uNl;
          const up = firstNonSpaceOffset(source, pos, uEnd);
          if (up >= uEnd) break;
          const uc = source.charCodeAt(up);
          if (uc !== 45 && uc !== 42 && uc !== 43) break;
          const uContent = ulContentStart(source, up, uEnd);
          if (uContent === -1) break;
          out += `<li>${renderInline(source, uContent, uEnd)}</li>`;
          pos = uNl === -1 ? len : uNl + 1;
        }
        out += '</ul>';
        continue;
      }
    } else if (ch >= 48 && ch <= 57) {
      const firstContent = olContentStart(source, p, lineEnd);
      if (firstContent !== -1) {
        if (out.length > 0) out += '\n';
        out += `<ol><li>${renderInline(source, firstContent, lineEnd)}</li>`;
        pos = nextPos;
        while (pos < len) {
          const oNl = source.indexOf('\n', pos);
          const oEnd = oNl === -1 ? len : oNl;
          const op = firstNonSpaceOffset(source, pos, oEnd);
          if (op >= oEnd) break;
          const oc = source.charCodeAt(op);
          if (oc < 48 || oc > 57) break;
          const oContent = olContentStart(source, op, oEnd);
          if (oContent === -1) break;
          out += `<li>${renderInline(source, oContent, oEnd)}</li>`;
          pos = oNl === -1 ? len : oNl + 1;
        }
        out += '</ol>';
        continue;
      }
    }

    if (out.length > 0) out += '\n';
    out += `<p>${renderInline(source, pos, lineEnd)}`;
    pos = nextPos;
    while (pos < len) {
      const pNl = source.indexOf('\n', pos);
      const pEnd = pNl === -1 ? len : pNl;
      if (pos === pEnd || isBlankRange(source, pos, pEnd) || isBlockStartAt(source, pos, pEnd)) {
        break;
      }
      out += `<br>${renderInline(source, pos, pEnd)}`;
      pos = pNl === -1 ? len : pNl + 1;
    }
    out += '</p>';
  }

  return out;
}

const FENCED_BLOCK_RE = /^ {0,3}```[^\n]*\n([\s\S]*?)^ {0,3}```\s*$/gm;
const UNCLOSED_FENCE_RE = /^ {0,3}```[^\n]*$/gm;
const INLINE_CODE_RE = /(`+)([\s\S]*?)\1/g;
const LINK_RE = /\[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g;
const PLAIN_QUOTE_RE = /^ {0,3}>\s?/gm;
const PLAIN_HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm;
const PLAIN_HEADING_RE = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/gm;
const PLAIN_LIST_RE = /^ {0,3}(?:[-*+]\s+|\d+\.\s+)/gm;
const PLAIN_DUNDER_RE = /(^|[^A-Za-z0-9_])__(\S(?:[^\n]*?\S)??)__(?![A-Za-z0-9_])/g;
const PLAIN_UNDER_RE = /(^|[^A-Za-z0-9_])_(\S(?:[^\n]*?\S)??)_(?![A-Za-z0-9_])/g;
const PLAIN_STRONG_RE = /\*\*(\S(?:[^\n]*?\S)??)\*\*/g;
const PLAIN_DEL_RE = /~~(\S(?:[^\n]*?\S)??)~~/g;
const PLAIN_EM_RE = /\*(\S(?:[^\n]*?\S)??)\*/g;
const LINE_QUOTE_RE = /^ {0,3}>\s?/;
const LINE_HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const LINE_HEADING_RE = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/;
const LINE_LIST_RE = /^ {0,3}(?:[-*+]\s+|\d+\.\s+)/;
const COLLAPSE_WS_RE = /\s{2,}|[^\S ]/g;
const CRLF_RE = /\r\n?/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
const WORD_TOKEN_RE = /[A-Za-z0-9]+(?:['’_.-][A-Za-z0-9]+)*[#+]*/g;

function isWsChar(code) {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x1680 ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function firstNonSpaceOffset(str, start, end) {
  const limit = Math.min(start + 3, end);
  let i = start;
  while (i < limit && str.charCodeAt(i) === 32) i += 1;
  return i;
}

function isFenceOpenAt(str, start, end) {
  const p = firstNonSpaceOffset(str, start, end);
  return (
    p + 2 < end &&
    str.charCodeAt(p) === 96 &&
    str.charCodeAt(p + 1) === 96 &&
    str.charCodeAt(p + 2) === 96
  );
}

function isFenceCloseAt(str, start, end) {
  const p = firstNonSpaceOffset(str, start, end);
  if (
    p + 2 >= end ||
    str.charCodeAt(p) !== 96 ||
    str.charCodeAt(p + 1) !== 96 ||
    str.charCodeAt(p + 2) !== 96
  ) {
    return false;
  }
  for (let i = p + 3; i < end; i += 1) {
    if (!isWsChar(str.charCodeAt(i))) return false;
  }
  return true;
}

function protectInlineCodeOnLine(line, protect) {
  let pos = line.indexOf('`');
  if (pos === -1) return line;
  let out = '';
  let last = 0;
  const len = line.length;
  while (pos !== -1) {
    let runEnd = pos + 1;
    while (runEnd < len && line.charCodeAt(runEnd) === 96) runEnd += 1;
    const ticks = line.slice(pos, runEnd);
    const closePos = line.indexOf(ticks, runEnd);
    if (closePos === -1) return null;
    out += line.slice(last, pos);
    out += protect(line.slice(runEnd, closePos));
    last = closePos + ticks.length;
    pos = line.indexOf('`', last);
  }
  out += line.slice(last);
  return out;
}

function stripPlainLine(line, protectedSegments, sentinel) {
  let text = line;

  if (text.indexOf('](') !== -1) {
    text = text.replace(LINK_RE, '$1');
  }

  let first = firstNonSpaceOffset(text, 0, text.length);
  if (first < text.length) {
    let ch = text.charCodeAt(first);
    if (ch === 62) {
      text = text.replace(LINE_QUOTE_RE, '');
      first = firstNonSpaceOffset(text, 0, text.length);
      ch = first < text.length ? text.charCodeAt(first) : 0;
    }

    if ((ch === 45 || ch === 42 || ch === 95) && LINE_HR_RE.test(text)) {
      return ' ';
    }

    if (ch === 35) {
      text = text.replace(LINE_HEADING_RE, '$1');
      first = firstNonSpaceOffset(text, 0, text.length);
      ch = first < text.length ? text.charCodeAt(first) : 0;
    }

    if (ch === 45 || ch === 42 || ch === 43 || (ch >= 48 && ch <= 57)) {
      text = text.replace(LINE_LIST_RE, '');
    }
  }

  if (text.indexOf('_') !== -1) {
    if (text.indexOf('__') !== -1) {
      text = text.replace(PLAIN_DUNDER_RE, '$1$2');
    }
    text = text.replace(PLAIN_UNDER_RE, '$1$2');
  }

  if (text.indexOf('*') !== -1) {
    if (text.indexOf('**') !== -1) {
      text = text.replace(PLAIN_STRONG_RE, '$1');
    }
  }

  if (text.indexOf('~~') !== -1) {
    text = text.replace(PLAIN_DEL_RE, '$1');
  }

  if (text.indexOf('*') !== -1) {
    text = text.replace(PLAIN_EM_RE, '$1');
  }

  if (protectedSegments !== null && protectedSegments.length > 0) {
    if (sentinel.length === 1) {
      let restored = '';
      let pos = 0;
      while (true) {
        const start = text.indexOf('\u0000', pos);
        if (start === -1) break;
        const end = text.indexOf('\u0000', start + 1);
        if (end === -1) break;
        restored += text.slice(pos, start);
        restored += protectedSegments[Number(text.slice(start + 1, end))];
        pos = end + 1;
      }
      restored += text.slice(pos);
      text = restored;
    } else {
      const tokenRe = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g');
      text = text.replace(tokenRe, (_full, idx) => protectedSegments[Number(idx)]);
    }
  }

  return text;
}

function markdownToPlainTextFallback(text, truncateFences) {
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

  if (text.indexOf('```') !== -1) {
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
    text = text.replace(UNCLOSED_FENCE_RE, ' ');
  }

  if (text.indexOf('`') !== -1) {
    // Protect inline code content before stripping markdown syntax.
    text = text.replace(INLINE_CODE_RE, (_full, _ticks, code) => protect(code));
  }

  if (text.indexOf('](') !== -1) text = text.replace(LINK_RE, '$1');
  if (text.indexOf('>') !== -1) text = text.replace(PLAIN_QUOTE_RE, '');
  text = text.replace(PLAIN_HR_RE, ' ');
  if (text.indexOf('#') !== -1) text = text.replace(PLAIN_HEADING_RE, '$1');
  text = text.replace(PLAIN_LIST_RE, '');
  if (text.indexOf('_') !== -1) {
    if (text.indexOf('__') !== -1) text = text.replace(PLAIN_DUNDER_RE, '$1$2');
    text = text.replace(PLAIN_UNDER_RE, '$1$2');
  }
  if (text.indexOf('**') !== -1) text = text.replace(PLAIN_STRONG_RE, '$1');
  if (text.indexOf('~~') !== -1) text = text.replace(PLAIN_DEL_RE, '$1');
  if (text.indexOf('*') !== -1) text = text.replace(PLAIN_EM_RE, '$1');

  if (protectedSegments.length > 0) {
    const tokenRe = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g');
    text = text.replace(tokenRe, (_full, idx) => protectedSegments[Number(idx)]);
  }

  return text.replace(COLLAPSE_WS_RE, ' ').trim();
}

function markdownToPlainText(markdown, { truncateFences = false, maxChars = Infinity } = {}) {
  let source = String(markdown ?? '');
  if (source.length === 0) return '';
  if (source.indexOf('\r') !== -1) source = source.replace(CRLF_RE, '\n');
  const len = source.length;

  const stopAfter = Number.isFinite(maxChars) ? maxChars : Infinity;
  let out = '';
  let pendingSpace = false;
  let pos = 0;

  const appendCollapsed = (segment) => {
    const sLen = segment.length;
    let i = 0;
    while (i < sLen) {
      while (i < sLen && isWsChar(segment.charCodeAt(i))) {
        if (out.length > 0) pendingSpace = true;
        i += 1;
      }
      if (i >= sLen) break;
      const runStart = i;
      i += 1;
      while (i < sLen && !isWsChar(segment.charCodeAt(i))) i += 1;
      if (pendingSpace) {
        out += ' ';
        pendingSpace = false;
        if (out.length > stopAfter) return true;
      }
      if (stopAfter !== Infinity) {
        const need = stopAfter + 1 - out.length;
        if (i - runStart >= need) {
          out += segment.slice(runStart, runStart + need);
          return true;
        }
      }
      out += segment.slice(runStart, i);
    }
    return false;
  };

  while (pos < len) {
    const nl = source.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const nextPos = nl === -1 ? len : nl + 1;

    if (isFenceOpenAt(source, pos, lineEnd)) {
      let scanPos = nextPos;
      let closeNext = -1;
      while (scanPos < len) {
        const sNl = source.indexOf('\n', scanPos);
        const sEnd = sNl === -1 ? len : sNl;
        const sNext = sNl === -1 ? len : sNl + 1;
        if (isFenceCloseAt(source, scanPos, sEnd)) {
          closeNext = sNext;
          break;
        }
        scanPos = sNext;
      }

      if (closeNext !== -1) {
        if (out.length > 0) pendingSpace = true;
        // Extract code lines from [nextPos, scanPos).
        let cPos = nextPos;
        let snippet = '';
        let count = 0;
        while (cPos < scanPos) {
          const cNl = source.indexOf('\n', cPos);
          const cEnd = cNl === -1 || cNl >= scanPos ? scanPos : cNl;
          const trimmed = source.slice(cPos, cEnd).trim();
          if (trimmed) {
            if (count > 0) snippet += ' ';
            snippet += trimmed;
            count += 1;
            if (truncateFences && (count >= 2 || snippet.length >= 60)) break;
          }
          cPos = cEnd >= scanPos ? scanPos : cEnd + 1;
        }
        if (truncateFences && snippet.length > 60) {
          snippet = snippet.slice(0, 60);
        }
        if (snippet && appendCollapsed(snippet)) {
          return out;
        }
        if (out.length > 0) pendingSpace = true;
        pos = closeNext;
        continue;
      }

      // Unclosed fence: replace marker line with space and continue parsing normally.
      if (out.length > 0) pendingSpace = true;
      pos = nextPos;
      continue;
    }

    const line = source.slice(pos, lineEnd);
    let sentinel = '\u0000';
    let protectedSegments = null;
    let working = line;

    if (line.indexOf('`') !== -1) {
      while (line.indexOf(sentinel) !== -1) {
        sentinel += '\u0000';
      }
      protectedSegments = [];
      const protect = (value) => {
        const token = `${sentinel}${protectedSegments.length}${sentinel}`;
        protectedSegments.push(value);
        return token;
      };
      working = protectInlineCodeOnLine(line, protect);
      if (working === null) {
        return markdownToPlainTextFallback(source, truncateFences);
      }
    }

    const stripped = stripPlainLine(working, protectedSegments, sentinel);
    if (appendCollapsed(stripped)) {
      return out;
    }
    if (out.length > 0) pendingSpace = true;
    pos = nextPos;
  }

  return out;
}

export function extractPlainSummary(markdown, maxLen = 140) {
  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 140;
  if (limit === 0) return '';
  const text = markdownToPlainText(markdown, { truncateFences: true, maxChars: limit });

  if (text.length <= limit) return text;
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
