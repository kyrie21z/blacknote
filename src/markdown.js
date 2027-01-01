// Pure ES module: no Node-only imports so it can be served directly to the browser.

const SAFE_URL_RE = /^https?:\/\/[^\s<>"'`]+$/i;
const WIKI_ID_RE = /^(?:note[-:]?|#)?(\d+)$/i;
const DIGITS_ONLY_RE = /^\d+$/;
const ESC_TEST_RE = /[&<>"']/;
const ESC_ALL_RE = /[&<>"']/g;
const INLINE_OR_ESC_G_RE = /[`[*~_&<>"']/g;
const PLAIN_INLINE_G_RE = /[`*~_]|\]\(|\[\[/g;

function escapeHtmlRange(str, start, end) {
  if (start >= end) return '';
  ESC_ALL_RE.lastIndex = start;
  let m = ESC_ALL_RE.exec(str);
  if (m === null || m.index >= end) {
    return start === 0 && end === str.length ? str : str.slice(start, end);
  }
  let out = '';
  let last = start;
  do {
    const idx = m.index;
    const c = str.charCodeAt(idx);
    const ent =
      c === 38 ? '&amp;' : c === 60 ? '&lt;' : c === 62 ? '&gt;' : c === 34 ? '&quot;' : '&#39;';
    out += last < idx ? str.slice(last, idx) + ent : ent;
    last = idx + 1;
    m = ESC_ALL_RE.exec(str);
  } while (m !== null && m.index < end);
  return last < end ? out + str.slice(last, end) : out;
}

export function escapeHtml(str) {
  const s = String(str ?? '');
  if (s.length === 0 || !ESC_TEST_RE.test(s)) return s;
  return escapeHtmlRange(s, 0, s.length);
}

function indexOfRunBounded(str, code, runLen, from, end) {
  const limit = end - runLen + 1;
  let i = from;
  while (i < limit) {
    if (str.charCodeAt(i) === code) {
      let m = 1;
      while (m < runLen && str.charCodeAt(i + m) === code) m += 1;
      if (m === runLen) return i;
      i += m;
      continue;
    }
    i += 1;
  }
  return -1;
}

function safeEncodeUriComponent(str) {
  try {
    return encodeURIComponent(str);
  } catch {
    return encodeURIComponent(str.replace(/[\uD800-\uDFFF]/g, ''));
  }
}

function countPrecedingBackslashes(str, idx, minIndex) {
  let count = 0;
  let pos = idx - 1;
  while (pos >= minIndex && str.charCodeAt(pos) === 92) {
    count += 1;
    pos -= 1;
  }
  return count;
}

function parseWikiLinkAt(source, startPos, end) {
  let closePos = -1;
  for (let k = startPos + 2; k < end; k += 1) {
    const c = source.charCodeAt(k);
    if (c === 10 || c === 13 || c === 91) return null;
    if (c === 93 && k + 1 < end && source.charCodeAt(k + 1) === 93) {
      closePos = k;
      break;
    }
  }
  if (closePos === -1) return null;

  const inner = source.slice(startPos + 2, closePos).trim();
  if (inner.length < 1 || inner.length > 120) return null;

  const pipeIdx = inner.indexOf('|');
  const rawTarget = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim();
  const displayLabel = pipeIdx === -1 ? '' : inner.slice(pipeIdx + 1).trim();
  if (rawTarget.length === 0) return null;

  const idMatch = WIKI_ID_RE.exec(rawTarget);
  if (idMatch) {
    const idNum = Number.parseInt(idMatch[1], 10);
    if (Number.isSafeInteger(idNum) && idNum > 0) {
      const refValue = String(idNum);
      return {
        endPos: closePos + 2,
        kind: 'id',
        refValue,
        rawTarget,
        label: displayLabel || (DIGITS_ONLY_RE.test(rawTarget) ? '#' + rawTarget : rawTarget),
        safeHref: refValue,
      };
    }
  }

  return {
    endPos: closePos + 2,
    kind: 'title',
    refValue: rawTarget,
    rawTarget,
    label: displayLabel || rawTarget,
    safeHref: safeEncodeUriComponent(rawTarget),
  };
}

function renderInline(source, start = 0, end = source.length) {
  if (start >= end) return '';

  INLINE_OR_ESC_G_RE.lastIndex = start;
  const first = INLINE_OR_ESC_G_RE.exec(source);
  if (first === null || first.index >= end) {
    return start === 0 && end === source.length ? source : source.slice(start, end);
  }

  let out = '';
  let plainStart = start;
  let i = first.index;

  while (true) {
    const ch = source.charCodeAt(i);

    if (ch === 38) {
      out += plainStart < i ? source.slice(plainStart, i) + '&amp;' : '&amp;';
      plainStart = i + 1;
    } else if (ch === 60) {
      out += plainStart < i ? source.slice(plainStart, i) + '&lt;' : '&lt;';
      plainStart = i + 1;
    } else if (ch === 62) {
      out += plainStart < i ? source.slice(plainStart, i) + '&gt;' : '&gt;';
      plainStart = i + 1;
    } else if (ch === 34) {
      out += plainStart < i ? source.slice(plainStart, i) + '&quot;' : '&quot;';
      plainStart = i + 1;
    } else if (ch === 39) {
      out += plainStart < i ? source.slice(plainStart, i) + '&#39;' : '&#39;';
      plainStart = i + 1;
    } else if (ch === 96) {
      // Inline code: (`+)([\s\S]*?)\1
      let runEnd = i + 1;
      while (runEnd < end && source.charCodeAt(runEnd) === 96) runEnd += 1;
      const runLen = runEnd - i;
      if (runLen === 1) {
        const close = source.indexOf('`', i + 1);
        if (close !== -1 && close < end) {
          if (plainStart < i) out += source.slice(plainStart, i);
          out += '<code>' + escapeHtmlRange(source, i + 1, close) + '</code>';
          plainStart = close + 1;
          INLINE_OR_ESC_G_RE.lastIndex = plainStart;
        }
      } else {
        let nextPos = -1;
        for (let r = runLen; r >= 1; r -= 1) {
          const close =
            r === 1
              ? source.indexOf('`', i + 1)
              : indexOfRunBounded(source, 96, r, i + r, end);
          if (close !== -1 && close < end) {
            if (plainStart < i) out += source.slice(plainStart, i);
            out += '<code>' + escapeHtmlRange(source, i + r, close) + '</code>';
            nextPos = close + r;
            break;
          }
        }
        if (nextPos !== -1) {
          plainStart = nextPos;
          INLINE_OR_ESC_G_RE.lastIndex = nextPos;
        }
      }
    } else if (ch === 91) {
      let handledWiki = false;
      if (i + 1 < end && source.charCodeAt(i + 1) === 91) {
        if (i > start && (countPrecedingBackslashes(source, i, start) & 1) === 1) {
          if (plainStart < i - 1) out += source.slice(plainStart, i - 1);
          out += '[[';
          plainStart = i + 2;
          INLINE_OR_ESC_G_RE.lastIndex = plainStart;
          handledWiki = true;
        } else {
          const wiki = parseWikiLinkAt(source, i, end);
          if (wiki !== null) {
            if (plainStart < i) out += source.slice(plainStart, i);
            out +=
              '<a class="wiki-link" href="#note-' +
              escapeHtml(wiki.safeHref) +
              '" data-note-ref="' +
              escapeHtml(wiki.refValue) +
              '" data-note-ref-kind="' +
              wiki.kind +
              '" data-note-raw-ref="' +
              escapeHtml(wiki.rawTarget) +
              '">' +
              escapeHtml(wiki.label) +
              '</a>';
            plainStart = wiki.endPos;
            INLINE_OR_ESC_G_RE.lastIndex = plainStart;
            handledWiki = true;
          }
        }
      }
      if (!handledWiki) {
        // Link: \[([^\]\n]+)\]\(((?:[^()\n]|\([^()\n]*\))*)\)
        const closeBracket = source.indexOf(']', i + 1);
        if (
          closeBracket > i + 1 &&
          closeBracket + 1 < end &&
          source.charCodeAt(closeBracket + 1) === 40
        ) {
          const urlStart = closeBracket + 2;
          let urlEnd = source.indexOf(')', urlStart);
          if (urlEnd !== -1 && urlEnd < end) {
            const openParen = source.indexOf('(', urlStart);
            if (openParen !== -1 && openParen < urlEnd) {
              // Balance one level of nested parens.
              let p = openParen;
              urlEnd = -1;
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
            }
            if (urlEnd !== -1 && urlEnd < end) {
              let us = urlStart;
              let ue = urlEnd;
              while (us < ue && isWsChar(source.charCodeAt(us))) us += 1;
              while (ue > us && isWsChar(source.charCodeAt(ue - 1))) ue -= 1;
              const url = source.slice(us, ue);
              if (plainStart < i) out += source.slice(plainStart, i);
              if (SAFE_URL_RE.test(url)) {
                out +=
                  '<a href="' +
                  escapeHtml(url) +
                  '" target="_blank" rel="noopener noreferrer">' +
                  renderInline(source, i + 1, closeBracket) +
                  '</a>';
              } else {
                // Reject javascript:, data:, vbscript:, relative or malformed URLs.
                out += escapeHtmlRange(source, i + 1, closeBracket);
              }
              plainStart = urlEnd + 1;
              INLINE_OR_ESC_G_RE.lastIndex = plainStart;
            }
          }
        }
      }
    } else if (ch === 42) {
      // Strong: (\*\*)([\s\S]+?)\*\*
      if (i + 1 < end && source.charCodeAt(i + 1) === 42) {
        const close = source.indexOf('**', i + 3);
        if (close !== -1 && close + 2 <= end) {
          if (plainStart < i) out += source.slice(plainStart, i);
          out += '<strong>' + renderInline(source, i + 2, close) + '</strong>';
          plainStart = close + 2;
          INLINE_OR_ESC_G_RE.lastIndex = plainStart;
        }
      } else if (i + 2 < end) {
        // Emphasis: (\*)([^*\n]+?)\*
        const close = source.indexOf('*', i + 2);
        if (close !== -1 && close < end) {
          if (plainStart < i) out += source.slice(plainStart, i);
          out += '<em>' + renderInline(source, i + 1, close) + '</em>';
          plainStart = close + 1;
          INLINE_OR_ESC_G_RE.lastIndex = plainStart;
        }
      }
    } else if (ch === 126) {
      // Strikethrough: (~~)([\s\S]+?)~~
      if (i + 1 < end && source.charCodeAt(i + 1) === 126) {
        const close = source.indexOf('~~', i + 3);
        if (close !== -1 && close + 2 <= end) {
          if (plainStart < i) out += source.slice(plainStart, i);
          out += '<del>' + renderInline(source, i + 2, close) + '</del>';
          plainStart = close + 2;
          INLINE_OR_ESC_G_RE.lastIndex = plainStart;
        }
      }
    } else if (i + 2 < end && source.charCodeAt(i + 1) !== 95) {
      // Emphasis: (_)([^_\n]+?)_
      const close = source.indexOf('_', i + 2);
      if (close !== -1 && close < end) {
        if (plainStart < i) out += source.slice(plainStart, i);
        out += '<em>' + renderInline(source, i + 1, close) + '</em>';
        plainStart = close + 1;
        INLINE_OR_ESC_G_RE.lastIndex = plainStart;
      }
    }

    const m = INLINE_OR_ESC_G_RE.exec(source);
    if (m === null || m.index >= end) break;
    i = m.index;
  }

  if (plainStart === start) {
    return start === 0 && end === source.length ? source : source.slice(start, end);
  }
  return plainStart < end ? out + source.slice(plainStart, end) : out;
}

function isBlankRange(str, start, end) {
  for (let i = start; i < end; i += 1) {
    if (!isWsChar(str.charCodeAt(i))) return false;
  }
  return true;
}

function findFenceCloseLineStart(source, nextPos, len, fenceStr = '```') {
  let idx = source.indexOf(fenceStr, nextPos);
  while (idx !== -1) {
    let lineStart = idx;
    const minStart = idx - 3 > nextPos ? idx - 3 : nextPos;
    while (lineStart > minStart && source.charCodeAt(lineStart - 1) === 32) {
      lineStart -= 1;
    }
    const atLineStart = lineStart === nextPos || source.charCodeAt(lineStart - 1) === 10;
    const sNl = source.indexOf('\n', idx + 3);
    const sEnd = sNl === -1 ? len : sNl;
    if (atLineStart) {
      let ok = true;
      for (let k = idx + 3; k < sEnd; k += 1) {
        const c = source.charCodeAt(k);
        if (c > 32 && c < 160) {
          ok = false;
          break;
        }
        if (!isWsChar(c)) {
          ok = false;
          break;
        }
      }
      if (ok) return lineStart;
    }
    if (sNl === -1) break;
    idx = source.indexOf(fenceStr, sNl + 1);
  }
  return -1;
}

function parseFenceOpenLang(str, p, lineEnd, fenceChar = 96) {
  if (
    p + 2 >= lineEnd ||
    str.charCodeAt(p) !== fenceChar ||
    str.charCodeAt(p + 1) !== fenceChar ||
    str.charCodeAt(p + 2) !== fenceChar
  ) {
    return null;
  }
  const restStart = p + 3;
  const marker = fenceChar === 96 ? '`' : '~';
  const extra = str.indexOf(marker, restStart);
  if (extra !== -1 && extra < lineEnd) return null;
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
  if (ch === 96 || ch === 126) {
    if (
      p + 2 < end &&
      str.charCodeAt(p + 1) === ch &&
      str.charCodeAt(p + 2) === ch
    ) {
      const marker = ch === 96 ? '`' : '~';
      const extra = str.indexOf(marker, p + 3);
      return extra === -1 || extra >= end;
    }
    return false;
  }
  return false;
}

const BLOCK_OR_WS = new Uint8Array(128);
for (let c = 0; c <= 32; c += 1) BLOCK_OR_WS[c] = 1;
BLOCK_OR_WS[35] = 1; // #
BLOCK_OR_WS[42] = 1; // *
BLOCK_OR_WS[43] = 1; // +
BLOCK_OR_WS[45] = 1; // -
for (let c = 48; c <= 57; c += 1) BLOCK_OR_WS[c] = 1; // 0-9
BLOCK_OR_WS[62] = 1; // >
BLOCK_OR_WS[95] = 1; // _
BLOCK_OR_WS[96] = 1; // `
BLOCK_OR_WS[126] = 1; // ~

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

    if (pos === lineEnd) {
      pos = nextPos;
      continue;
    }

    const firstCh = source.charCodeAt(pos);
    // Fast-path normal paragraph lines (including table rows `|`, letters, links, CJK).
    if (
      firstCh < 128
        ? BLOCK_OR_WS[firstCh] === 0
        : firstCh > 0x3000
          ? firstCh !== 0xfeff
          : firstCh > 160 && firstCh < 0x1680
    ) {
      if (out.length > 0) out += '\n';
      out += '<p>' + renderInline(source, pos, lineEnd);
      pos = nextPos;
      while (pos < len) {
        const pNl = source.indexOf('\n', pos);
        const pEnd = pNl === -1 ? len : pNl;
        if (pos === pEnd) break;
        const pc = source.charCodeAt(pos);
        if (
          (pc < 128
            ? BLOCK_OR_WS[pc] !== 0
            : pc > 0x3000
              ? pc === 0xfeff
              : pc <= 160 || pc >= 0x1680) &&
          (isBlankRange(source, pos, pEnd) || isBlockStartAt(source, pos, pEnd))
        ) {
          break;
        }
        out += '<br>' + renderInline(source, pos, pEnd);
        pos = pNl === -1 ? len : pNl + 1;
      }
      out += '</p>';
      continue;
    }

    if (isBlankRange(source, pos, lineEnd)) {
      pos = nextPos;
      continue;
    }

    const p = firstNonSpaceOffset(source, pos, lineEnd);
    const ch = source.charCodeAt(p);

    if (ch === 96 || ch === 126) {
      const lang = parseFenceOpenLang(source, p, lineEnd, ch);
      if (lang !== null) {
        const fenceStr = ch === 96 ? '```' : '~~~';
        const closeLineStart = findFenceCloseLineStart(source, nextPos, len, fenceStr);
        let codeHtml;
        if (closeLineStart !== -1) {
          codeHtml =
            closeLineStart === nextPos
              ? ''
              : escapeHtmlRange(source, nextPos, closeLineStart - 1);
          const closeNl = source.indexOf('\n', closeLineStart + 3);
          pos = closeNl === -1 ? len : closeNl + 1;
        } else {
          codeHtml = escapeHtmlRange(source, nextPos, len);
          pos = len;
        }
        if (out.length > 0) out += '\n';
        out +=
          '<div class="code-block">' +
          '<div class="code-block-header">' +
          '<span class="code-lang">' +
          (lang.length > 0 ? escapeHtml(lang) : '') +
          '</span>' +
          '<button type="button" class="code-copy-btn" data-copy-code>复制</button>' +
          '</div>' +
          '<pre><code>' +
          codeHtml +
          '</code></pre>' +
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
          out += '<ul><li>' + renderInline(source, firstContent, lineEnd) + '</li>';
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
            out += '<li>' + renderInline(source, uContent, uEnd) + '</li>';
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
        out += '<h' + level + '>' + renderInline(source, hContent, lineEnd) + '</h' + level + '>';
        pos = nextPos;
        continue;
      }
    } else if (ch === 62) {
      let qStart = p + 1;
      if (qStart < lineEnd && isWsChar(source.charCodeAt(qStart))) qStart += 1;
      let quoteText = null;
      pos = nextPos;
      while (pos < len) {
        const qNl = source.indexOf('\n', pos);
        const qEnd = qNl === -1 ? len : qNl;
        const qp = firstNonSpaceOffset(source, pos, qEnd);
        if (qp >= qEnd || source.charCodeAt(qp) !== 62) break;
        if (quoteText === null) {
          quoteText = qStart < lineEnd ? source.slice(qStart, lineEnd) : '';
        }
        let qs = qp + 1;
        if (qs < qEnd && isWsChar(source.charCodeAt(qs))) qs += 1;
        quoteText += qs < qEnd ? '\n' + source.slice(qs, qEnd) : '\n';
        pos = qNl === -1 ? len : qNl + 1;
      }
      if (out.length > 0) out += '\n';
      if (quoteText === null) {
        if (qStart >= lineEnd || isBlankRange(source, qStart, lineEnd)) {
          out += '<blockquote></blockquote>';
        } else if (isBlockStartAt(source, qStart, lineEnd)) {
          out += '<blockquote>' + renderMarkdown(source.slice(qStart, lineEnd)) + '</blockquote>';
        } else {
          out += '<blockquote><p>' + renderInline(source, qStart, lineEnd) + '</p></blockquote>';
        }
      } else {
        out += '<blockquote>' + renderMarkdown(quoteText) + '</blockquote>';
      }
      continue;
    } else if (ch === 43) {
      const firstContent = ulContentStart(source, p, lineEnd);
      if (firstContent !== -1) {
        if (out.length > 0) out += '\n';
        out += '<ul><li>' + renderInline(source, firstContent, lineEnd) + '</li>';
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
          out += '<li>' + renderInline(source, uContent, uEnd) + '</li>';
          pos = uNl === -1 ? len : uNl + 1;
        }
        out += '</ul>';
        continue;
      }
    } else if (ch >= 48 && ch <= 57) {
      const firstContent = olContentStart(source, p, lineEnd);
      if (firstContent !== -1) {
        if (out.length > 0) out += '\n';
        out += '<ol><li>' + renderInline(source, firstContent, lineEnd) + '</li>';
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
          out += '<li>' + renderInline(source, oContent, oEnd) + '</li>';
          pos = oNl === -1 ? len : oNl + 1;
        }
        out += '</ol>';
        continue;
      }
    }

    if (out.length > 0) out += '\n';
    out += '<p>' + renderInline(source, pos, lineEnd);
    pos = nextPos;
    while (pos < len) {
      const pNl = source.indexOf('\n', pos);
      const pEnd = pNl === -1 ? len : pNl;
      if (pos === pEnd) break;
      const pFirst = source.charCodeAt(pos);
      if (
        (pFirst < 128
          ? BLOCK_OR_WS[pFirst] !== 0
          : pFirst > 0x3000
            ? pFirst === 0xfeff
            : pFirst < 0x1680
              ? pFirst === 160
              : isWsChar(pFirst)) &&
        (isBlankRange(source, pos, pEnd) || isBlockStartAt(source, pos, pEnd))
      ) {
        break;
      }
      out += '<br>' + renderInline(source, pos, pEnd);
      pos = pNl === -1 ? len : pNl + 1;
    }
    out += '</p>';
  }

  return out;
}

const FENCED_BLOCK_RE = /^ {0,3}```[^\n]*\n([\s\S]*?)^ {0,3}```\s*$/gm;
const UNCLOSED_FENCE_RE = /^ {0,3}```[^\n]*$/gm;
const FENCED_TILDE_BLOCK_RE = /^ {0,3}~~~[^~\n]*\n([\s\S]*?)^ {0,3}~~~\s*$/gm;
const UNCLOSED_TILDE_FENCE_RE = /^ {0,3}~~~[^~\n]*$/gm;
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
const COLLAPSE_WS_TEST_RE = /  |[\t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const CRLF_RE = /\r\n?/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
const WORD_TOKEN_RE = /[A-Za-z0-9]+(?:['’_.-][A-Za-z0-9]+)*[#+]*/g;

function isWsChar(code) {
  if (code === 32) return true;
  if (code < 160) return code >= 9 && code <= 13;
  if (code > 0x3000) return code === 0xfeff;
  if (code < 0x1680) return code === 160;
  return (
    code === 0x3000 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x1680 ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f
  );
}

function firstNonSpaceOffset(str, start, end) {
  const limit = Math.min(start + 3, end);
  let i = start;
  while (i < limit && str.charCodeAt(i) === 32) i += 1;
  return i;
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

  text = stripWikiLinksPlain(text);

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

  if (text.indexOf('~~~') !== -1) {
    text = text.replace(FENCED_TILDE_BLOCK_RE, (_full, code) => {
      const lines = code
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const snippet = truncateFences
        ? lines.slice(0, 2).join(' ').slice(0, 60)
        : lines.join(' ');
      return snippet ? ` ${protect(snippet)} ` : ' ';
    });
    text = text.replace(UNCLOSED_TILDE_FENCE_RE, ' ');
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
  text = stripWikiLinksPlain(text);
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

function isAsciiWordChar(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function stripWikiLinksPlain(text) {
  if (text.indexOf('[[') === -1) return text;
  let out = '';
  let last = 0;
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    const idx = text.indexOf('[[', pos);
    if (idx === -1) break;
    if (idx > 0 && (countPrecedingBackslashes(text, idx, 0) & 1) === 1) {
      out += text.slice(last, idx - 1) + '[[';
      last = idx + 2;
      pos = last;
      continue;
    }
    const wiki = parseWikiLinkAt(text, idx, len);
    if (wiki !== null) {
      out += text.slice(last, idx) + wiki.label;
      last = wiki.endPos;
      pos = last;
    } else {
      pos = idx + 1;
    }
  }
  return last === 0 ? text : out + text.slice(last);
}

function stripInlineMarkdown(text) {
  text = stripWikiLinksPlain(text);
  if (text.indexOf('](') !== -1) text = text.replace(LINK_RE, '$1');
  const firstU = text.indexOf('_');
  if (firstU !== -1 && text.indexOf('_', firstU + 1) !== -1) {
    const tLen = text.length;
    let hasOpenU = false;
    let hasPairU = false;
    let u = firstU;
    while (u !== -1) {
      if (hasOpenU) {
        if (u + 1 === tLen || !isAsciiWordChar(text.charCodeAt(u + 1))) {
          hasPairU = true;
          break;
        }
      } else if (u === 0 || !isAsciiWordChar(text.charCodeAt(u - 1))) {
        hasOpenU = true;
      }
      u = text.indexOf('_', u + 1);
    }
    if (hasPairU) {
      const firstDD = text.indexOf('__', firstU);
      if (firstDD !== -1 && text.indexOf('__', firstDD + 2) !== -1) {
        text = text.replace(PLAIN_DUNDER_RE, '$1$2');
      }
      text = text.replace(PLAIN_UNDER_RE, '$1$2');
    }
  }
  const firstStar = text.indexOf('*');
  let strongReplaced = false;
  let hasSecondStar = false;
  if (firstStar !== -1) {
    hasSecondStar = text.indexOf('*', firstStar + 1) !== -1;
    if (hasSecondStar) {
      const firstSS = text.indexOf('**', firstStar);
      if (firstSS !== -1 && text.indexOf('**', firstSS + 2) !== -1) {
        text = text.replace(PLAIN_STRONG_RE, '$1');
        strongReplaced = true;
      }
    }
  }
  const firstTilde = text.indexOf('~~');
  if (firstTilde !== -1 && text.indexOf('~~', firstTilde + 2) !== -1) {
    text = text.replace(PLAIN_DEL_RE, '$1');
  }
  if (hasSecondStar) {
    if (!strongReplaced) {
      text = text.replace(PLAIN_EM_RE, '$1');
    } else {
      const s2 = text.indexOf('*');
      if (s2 !== -1 && text.indexOf('*', s2 + 1) !== -1) {
        text = text.replace(PLAIN_EM_RE, '$1');
      }
    }
  }
  return text;
}

let plainOut = '';
let plainPendingSpace = false;
let plainStopAfter = Infinity;

function appendCollapsedRange(str, start, end) {
  let s = start;
  let e = end;
  while (s < e) {
    const c = str.charCodeAt(s);
    if ((c > 32 && c < 160) || (c > 0x3000 && c !== 0xfeff) || !isWsChar(c)) break;
    if (plainOut.length > 0) plainPendingSpace = true;
    s += 1;
  }
  if (s >= e) return false;

  let hadTrailingWs = false;
  if (plainStopAfter === Infinity || e - s <= plainStopAfter + 1 - plainOut.length) {
    while (e > s) {
      const c = str.charCodeAt(e - 1);
      if ((c > 32 && c < 160) || (c > 0x3000 && c !== 0xfeff) || !isWsChar(c)) break;
      hadTrailingWs = true;
      e -= 1;
    }
  }

  // Fast path: check only the prefix we actually need (never scanning past stopAfter+1 or e).
  const need =
    plainStopAfter === Infinity
      ? e - s
      : plainStopAfter + 1 - plainOut.length - (plainPendingSpace ? 1 : 0);
  const checkEnd = need <= 0 ? s : s + need < e ? s + need : e;

  if (need <= 0) {
    plainOut += ' ';
    plainPendingSpace = false;
    return true;
  }

  const seg = s === 0 && checkEnd === str.length ? str : str.slice(s, checkEnd);
  if (!COLLAPSE_WS_TEST_RE.test(seg)) {
    if (plainPendingSpace) {
      plainOut += ' ';
      plainPendingSpace = false;
      if (plainOut.length > plainStopAfter) return true;
    }
    plainOut += seg;
    if (plainOut.length > plainStopAfter) return true;
    if (hadTrailingWs && plainOut.length > 0) plainPendingSpace = true;
    return false;
  }

  // Slow path: collapse whitespace runs in [s, e).
  const stopAfter = plainStopAfter;
  let out = plainOut;
  let pendingSpace = plainPendingSpace;
  let i = s;
  while (i < e) {
    while (i < e) {
      const c = str.charCodeAt(i);
      if (c > 32 && c < 160) break;
      if (c > 0x3000 && c !== 0xfeff) break;
      if (!isWsChar(c)) break;
      if (out.length > 0) pendingSpace = true;
      i += 1;
    }
    if (i >= e) break;
    const runStart = i;
    i += 1;
    while (i < e) {
      const c = str.charCodeAt(i);
      if (c > 32 && c < 160) {
        i += 1;
        continue;
      }
      if (c > 0x3000 && c !== 0xfeff) {
        i += 1;
        continue;
      }
      if (isWsChar(c)) break;
      i += 1;
    }
    if (pendingSpace) {
      out += ' ';
      pendingSpace = false;
      if (out.length > stopAfter) {
        plainOut = out;
        plainPendingSpace = false;
        return true;
      }
    }
    if (stopAfter !== Infinity) {
      const rem = stopAfter + 1 - out.length;
      if (i - runStart >= rem) {
        plainOut = out + str.slice(runStart, runStart + rem);
        plainPendingSpace = false;
        return true;
      }
    }
    out += str.slice(runStart, i);
  }

  plainOut = out;
  plainPendingSpace = hadTrailingWs && out.length > 0 ? true : pendingSpace;
  return false;
}

function markdownToPlainText(markdown, truncateFences = false, maxChars = Infinity) {
  let source = String(markdown ?? '');
  if (source.length === 0) return '';
  if (source.indexOf('\r') !== -1) source = source.replace(CRLF_RE, '\n');
  const len = source.length;

  plainOut = '';
  plainPendingSpace = false;
  plainStopAfter = Number.isFinite(maxChars) ? maxChars : Infinity;
  let pos = 0;

  while (pos < len) {
    const nl = source.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const nextPos = nl === -1 ? len : nl + 1;

    if (pos === lineEnd) {
      pos = nextPos;
      continue;
    }

    let cStart = pos;
    let cEnd = lineEnd;
    let p = firstNonSpaceOffset(source, cStart, cEnd);
    let ch = p < cEnd ? source.charCodeAt(p) : 0;

    if (
      (ch === 96 && p + 2 < cEnd && source.charCodeAt(p + 1) === 96 && source.charCodeAt(p + 2) === 96) ||
      (ch === 126 && parseFenceOpenLang(source, p, cEnd, 126) !== null)
    ) {
      const fenceStr = ch === 96 ? '```' : '~~~';
      const closeLineStart = findFenceCloseLineStart(source, nextPos, len, fenceStr);
      if (closeLineStart !== -1) {
        if (plainOut.length > 0) plainPendingSpace = true;
        // Extract code lines from [nextPos, closeLineStart) without allocating trimmed strings.
        let cPos = nextPos;
        let count = 0;
        let budget = truncateFences ? 60 : Infinity;
        while (cPos < closeLineStart && budget > 0) {
          const cNl = source.indexOf('\n', cPos);
          const lEnd = cNl === -1 || cNl >= closeLineStart ? closeLineStart : cNl;
          let ts = cPos;
          while (ts < lEnd && isWsChar(source.charCodeAt(ts))) ts += 1;
          let te = lEnd;
          while (te > ts && isWsChar(source.charCodeAt(te - 1))) te -= 1;
          if (ts < te) {
            if (count > 0) {
              if (plainOut.length > 0) plainPendingSpace = true;
              budget -= 1;
              if (budget <= 0) break;
            }
            const segEnd = te - ts > budget ? ts + budget : te;
            if (appendCollapsedRange(source, ts, segEnd)) {
              const res = plainOut;
              plainOut = '';
              return res;
            }
            budget -= segEnd - ts;
            count += 1;
            if (truncateFences && count >= 2) break;
          }
          cPos = lEnd >= closeLineStart ? closeLineStart : lEnd + 1;
        }
        if (plainOut.length > 0) plainPendingSpace = true;
        const closeNl = source.indexOf('\n', closeLineStart + 3);
        pos = closeNl === -1 ? len : closeNl + 1;
        continue;
      }

      // Unclosed fence: replace marker line with space and continue parsing normally.
      if (plainOut.length > 0) plainPendingSpace = true;
      pos = nextPos;
      continue;
    }

    // Only fall back to link-first stripPlainLine when the line starts with `[`
    // (a link later on the line cannot reveal a leading block prefix).
    let linkNeedsFallback = false;
    if (ch === 91) {
      const li = source.indexOf('](', p);
      if (li !== -1 && li < cEnd) linkNeedsFallback = true;
    }

    if (!linkNeedsFallback) {
      if (ch === 62) {
        cStart = p + 1;
        if (cStart < cEnd && isWsChar(source.charCodeAt(cStart))) cStart += 1;
        p = firstNonSpaceOffset(source, cStart, cEnd);
        ch = p < cEnd ? source.charCodeAt(p) : 0;
        if (ch === 91) {
          const li = source.indexOf('](', p);
          if (li !== -1 && li < cEnd) linkNeedsFallback = true;
        }
      }
    }

    if (!linkNeedsFallback) {
      if ((ch === 45 || ch === 42 || ch === 95) && isHrAt(source, p, cEnd)) {
        if (plainOut.length > 0) plainPendingSpace = true;
        pos = nextPos;
        continue;
      }

      if (ch === 35) {
        let k = p + 1;
        while (k < cEnd && source.charCodeAt(k) === 35) k += 1;
        const level = k - p;
        if (level <= 6 && k < cEnd) {
          const sp = source.charCodeAt(k);
          if (sp === 32 || sp === 9) {
            k += 1;
            while (k < cEnd) {
              const sc = source.charCodeAt(k);
              if (sc !== 32 && sc !== 9) break;
              k += 1;
            }
            cStart = k;
            // Strip optional trailing [ \t]+#+[ \t]* (preserving C#, F#, foo#).
            let te = cEnd;
            while (te > cStart) {
              const tc = source.charCodeAt(te - 1);
              if (tc !== 32 && tc !== 9) break;
              te -= 1;
            }
            let hStart = te;
            while (hStart > cStart && source.charCodeAt(hStart - 1) === 35) hStart -= 1;
            if (hStart < te && hStart > cStart) {
              const prev = source.charCodeAt(hStart - 1);
              if (prev === 32 || prev === 9) {
                let wsStart = hStart - 1;
                while (wsStart > cStart) {
                  const wc = source.charCodeAt(wsStart - 1);
                  if (wc !== 32 && wc !== 9) break;
                  wsStart -= 1;
                }
                cEnd = wsStart;
              }
            }
            p = firstNonSpaceOffset(source, cStart, cEnd);
            ch = p < cEnd ? source.charCodeAt(p) : 0;
            if (ch === 91) {
              const li = source.indexOf('](', p);
              if (li !== -1 && li < cEnd) linkNeedsFallback = true;
            }
          }
        }
      }
    }

    if (!linkNeedsFallback) {
      if (ch === 45 || ch === 42 || ch === 43) {
        const lc = ulContentStart(source, p, cEnd);
        if (lc !== -1) cStart = lc;
      } else if (ch >= 48 && ch <= 57) {
        const lc = olContentStart(source, p, cEnd);
        if (lc !== -1) cStart = lc;
      }

      if (cStart >= cEnd) {
        if (plainOut.length > 0) plainPendingSpace = true;
        pos = nextPos;
        continue;
      }

      // Single inline marker scan on the stripped [cStart, cEnd) range.
      PLAIN_INLINE_G_RE.lastIndex = cStart;
      const m = PLAIN_INLINE_G_RE.exec(source);
      if (m === null || m.index >= cEnd) {
        if (appendCollapsedRange(source, cStart, cEnd)) {
          const res = plainOut;
          plainOut = '';
          return res;
        }
        if (plainOut.length > 0) plainPendingSpace = true;
        pos = nextPos;
        continue;
      }

      const bt = source.indexOf('`', m.index);
      if (bt === -1 || bt >= cEnd) {
        const stripped = stripInlineMarkdown(source.slice(cStart, cEnd));
        if (appendCollapsedRange(stripped, 0, stripped.length)) {
          const res = plainOut;
          plainOut = '';
          return res;
        }
        if (plainOut.length > 0) plainPendingSpace = true;
        pos = nextPos;
        continue;
      }

      // Has backticks on [cStart, cEnd): single scan collects backtick pairs and checks other inline markers.
      const btSpans = [];
      let btPos = bt;
      let otherInline = m.index < bt;
      let scan = cStart;
      let unclosed = false;
      while (btPos !== -1 && btPos < cEnd) {
        if (!otherInline && btPos > scan && scan > cStart) {
          PLAIN_INLINE_G_RE.lastIndex = scan;
          const om = PLAIN_INLINE_G_RE.exec(source);
          if (om !== null && om.index < btPos) otherInline = true;
        }
        let runEnd = btPos + 1;
        while (runEnd < cEnd && source.charCodeAt(runEnd) === 96) runEnd += 1;
        const runLen = runEnd - btPos;
        const closePos =
          runLen === 1
            ? source.indexOf('`', runEnd)
            : indexOfRunBounded(source, 96, runLen, runEnd, cEnd);
        if (closePos === -1 || closePos >= cEnd) {
          unclosed = true;
          break;
        }
        scan = closePos + runLen;
        btSpans.push(btPos, runEnd, closePos, scan);
        btPos = source.indexOf('`', scan);
      }
      if (unclosed) {
        plainOut = '';
        return markdownToPlainTextFallback(source, truncateFences);
      }
      if (!otherInline && scan < cEnd) {
        PLAIN_INLINE_G_RE.lastIndex = scan;
        const om = PLAIN_INLINE_G_RE.exec(source);
        if (om !== null && om.index < cEnd) otherInline = true;
      }

      if (!otherInline) {
        // Pure backtick line: emit plain and code-span contents directly without sentinels!
        let emit = cStart;
        for (let i = 0; i < btSpans.length; i += 4) {
          const spanStart = btSpans[i];
          const codeStart = btSpans[i + 1];
          const codeEnd = btSpans[i + 2];
          if (emit < spanStart && appendCollapsedRange(source, emit, spanStart)) {
            const res = plainOut;
            plainOut = '';
            return res;
          }
          if (codeStart < codeEnd && appendCollapsedRange(source, codeStart, codeEnd)) {
            const res = plainOut;
            plainOut = '';
            return res;
          }
          emit = btSpans[i + 3];
        }
        if (emit < cEnd && appendCollapsedRange(source, emit, cEnd)) {
          const res = plainOut;
          plainOut = '';
          return res;
        }
        if (plainOut.length > 0) plainPendingSpace = true;
        pos = nextPos;
        continue;
      }

      // Line has BOTH backticks AND other inline markers: protect code spans with sentinel.
      let sentinel = '\u0000';
      while (true) {
        const sIdx = source.indexOf(sentinel, cStart);
        if (sIdx === -1 || sIdx >= cEnd) break;
        sentinel += '\u0000';
      }
      const spanCount = btSpans.length >> 2;
      const protectedSegments = new Array(spanCount);
      let working = '';
      let last = cStart;
      for (let i = 0, si = 0; i < btSpans.length; i += 4, si += 1) {
        const spanStart = btSpans[i];
        const codeStart = btSpans[i + 1];
        const codeEnd = btSpans[i + 2];
        working += source.slice(last, spanStart) + sentinel + si + sentinel;
        protectedSegments[si] = source.slice(codeStart, codeEnd);
        last = btSpans[i + 3];
      }
      working += source.slice(last, cEnd);
      working = stripInlineMarkdown(working);
      // Restore protected segments directly into appendCollapsedRange without building full string.
      const sLen = sentinel.length;
      if (sLen === 1) {
        let rPos = 0;
        while (true) {
          const sStart = working.indexOf('\u0000', rPos);
          if (sStart === -1) break;
          const sEnd = working.indexOf('\u0000', sStart + 1);
          if (sEnd === -1) break;
          if (rPos < sStart && appendCollapsedRange(working, rPos, sStart)) {
            const res = plainOut;
            plainOut = '';
            return res;
          }
          const seg = protectedSegments[Number(working.slice(sStart + 1, sEnd))];
          if (seg.length > 0 && appendCollapsedRange(seg, 0, seg.length)) {
            const res = plainOut;
            plainOut = '';
            return res;
          }
          rPos = sEnd + 1;
        }
        if (rPos < working.length && appendCollapsedRange(working, rPos, working.length)) {
          const res = plainOut;
          plainOut = '';
          return res;
        }
      } else {
        const tokenRe = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g');
        const restored = working.replace(tokenRe, (_full, idx) => protectedSegments[Number(idx)]);
        if (appendCollapsedRange(restored, 0, restored.length)) {
          const res = plainOut;
          plainOut = '';
          return res;
        }
      }
      if (plainOut.length > 0) plainPendingSpace = true;
      pos = nextPos;
      continue;
    }

    // Line starts with `[` (possibly after `>`/`#`) and contains `](`: exact link-first path.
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
        plainOut = '';
        return markdownToPlainTextFallback(source, truncateFences);
      }
    }

    const stripped = stripPlainLine(working, protectedSegments, sentinel);
    if (appendCollapsedRange(stripped, 0, stripped.length)) {
      const res = plainOut;
      plainOut = '';
      return res;
    }
    if (plainOut.length > 0) plainPendingSpace = true;
    pos = nextPos;
  }

  const res = plainOut;
  plainOut = '';
  return res;
}

export function extractPlainSummary(markdown, maxLen = 140) {
  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 140;
  if (limit === 0) return '';
  const text = markdownToPlainText(markdown, true, limit);

  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

export function estimateReadingTime(markdown) {
  const plain = markdownToPlainText(markdown, false);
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

/* ---------- F9: Code Syntax Highlighting & TOC Helpers (Pure, Browser-Safe) ---------- */

const CODE_LANG_ALIASES = Object.freeze({
  js: 'javascript',
  javascript: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  python: 'python',
  python3: 'python',
  sh: 'bash',
  shell: 'bash',
  bash: 'bash',
  zsh: 'bash',
  sql: 'sql',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  css: 'css',
  go: 'go',
  golang: 'go',
});

export function normalizeCodeLanguage(lang) {
  const key = String(lang ?? '').trim().toLowerCase();
  if (!key) return '';
  return Object.prototype.hasOwnProperty.call(CODE_LANG_ALIASES, key)
    ? CODE_LANG_ALIASES[key]
    : '';
}

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false',
  'finally', 'for', 'from', 'function', 'get', 'if', 'import', 'in',
  'instanceof', 'let', 'new', 'null', 'of', 'return', 'set', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined',
  'var', 'void', 'while', 'with', 'yield', 'as',
]);

const TS_EXTRA_KEYWORDS = new Set([
  'abstract', 'any', 'declare', 'enum', 'implements', 'infer', 'interface',
  'is', 'keyof', 'module', 'namespace', 'never', 'override', 'private',
  'protected', 'public', 'readonly', 'satisfies', 'type', 'unknown',
]);

const JS_TYPES = new Set([
  'Array', 'BigInt', 'Boolean', 'Date', 'Error', 'Function', 'JSON', 'Map',
  'Math', 'Number', 'Object', 'Promise', 'Proxy', 'Reflect', 'RegExp', 'Set',
  'Symbol', 'WeakMap', 'WeakSet', 'Uint8Array', 'Int32Array', 'Float64Array',
  'ArrayBuffer', 'DataView', 'URL', 'URLSearchParams', 'Headers', 'Request',
  'Response', 'String', 'Buffer',
]);

const TS_PRIMITIVE_TYPES = new Set([
  'boolean', 'bigint', 'number', 'object', 'string', 'symbol',
  'Record', 'Partial', 'Required', 'Readonly', 'Pick', 'Omit', 'Exclude',
  'Extract', 'NonNullable', 'ReturnType', 'Parameters', 'ConstructorParameters',
  'InstanceType', 'Awaited', 'ReadonlyArray',
]);

const PY_KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'False', 'finally',
  'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'match',
  'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try',
  'while', 'with', 'yield',
]);

const PY_TYPES = new Set([
  'Any', 'bool', 'bytes', 'Callable', 'cls', 'dict', 'Dict', 'float',
  'frozenset', 'int', 'Iterable', 'list', 'List', 'Mapping', 'object',
  'Optional', 'self', 'Sequence', 'set', 'Set', 'str', 'tuple', 'Tuple',
  'type', 'Union', 'range', 'len', 'print', 'enumerate', 'zip', 'map',
  'filter', 'sum', 'min', 'max', 'sorted', 'reversed', 'any', 'all',
  'isinstance', 'issubclass', 'super',
]);

const BASH_KEYWORDS = new Set([
  'if', 'then', 'elif', 'else', 'fi', 'for', 'in', 'do', 'done', 'while',
  'until', 'case', 'esac', 'select', 'function', 'return', 'exit', 'local',
  'export', 'unset', 'readonly', 'shift', 'trap', 'source', 'eval', 'exec',
  'set', 'true', 'false', 'echo', 'printf', 'cd', 'pwd', 'ls', 'cp', 'mv',
  'rm', 'mkdir', 'rmdir', 'cat', 'grep', 'sed', 'awk', 'find', 'xargs',
  'curl', 'wget', 'git', 'node', 'npm', 'npx', 'python', 'python3', 'pip',
  'docker', 'sudo', 'chmod', 'chown', 'test', 'read', 'kill', 'ps', 'tar',
  'touch', 'head', 'tail', 'sort', 'uniq', 'wc', 'tee', 'mkdir', 'env',
]);

const SQL_KEYWORDS = new Set([
  'ADD', 'ALL', 'ALTER', 'ANALYZE', 'AND', 'AS', 'ASC', 'AVG', 'BEGIN',
  'BETWEEN', 'BY', 'CASE', 'CAST', 'CHECK', 'COALESCE', 'COLUMN', 'COMMIT',
  'CONFLICT', 'CONSTRAINT', 'COUNT', 'CREATE', 'CROSS', 'DATABASE', 'DEFAULT',
  'DELETE', 'DESC', 'DISTINCT', 'DO', 'DROP', 'ELSE', 'END', 'EXISTS',
  'EXPLAIN', 'FALSE', 'FOREIGN', 'FROM', 'FULL', 'GROUP', 'HAVING', 'IF',
  'ILIKE', 'IN', 'INDEX', 'INNER', 'INSERT', 'INTO', 'IS', 'JOIN', 'KEY',
  'LEFT', 'LIKE', 'LIMIT', 'MAX', 'MIN', 'NOT', 'NOTHING', 'NULL', 'OFFSET',
  'ON', 'OR', 'ORDER', 'OUTER', 'PRAGMA', 'PRIMARY', 'RECURSIVE',
  'REFERENCES', 'RETURNING', 'RIGHT', 'ROLLBACK', 'SCHEMA', 'SELECT', 'SET',
  'SUM', 'TABLE', 'THEN', 'TRANSACTION', 'TRIGGER', 'TRUE', 'UNION', 'UNIQUE',
  'UPDATE', 'USING', 'VALUES', 'VIEW', 'WHEN', 'WHERE', 'WITH',
]);

const SQL_TYPES = new Set([
  'BIGINT', 'BLOB', 'BOOL', 'BOOLEAN', 'CHAR', 'DATE', 'DATETIME', 'DECIMAL',
  'DOUBLE', 'FLOAT', 'INT', 'INTEGER', 'JSON', 'JSONB', 'NUMERIC', 'REAL',
  'SMALLINT', 'TEXT', 'TIME', 'TIMESTAMP', 'UUID', 'VARCHAR',
]);

const GO_KEYWORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
  'fallthrough', 'false', 'for', 'func', 'go', 'goto', 'if', 'import',
  'interface', 'iota', 'map', 'nil', 'package', 'range', 'return', 'select',
  'struct', 'switch', 'true', 'type', 'var',
]);

const GO_TYPES = new Set([
  'any', 'append', 'bool', 'byte', 'cap', 'clear', 'close', 'comparable',
  'complex', 'complex64', 'complex128', 'copy', 'delete', 'error', 'float32',
  'float64', 'imag', 'int', 'int8', 'int16', 'int32', 'int64', 'len', 'make',
  'max', 'min', 'new', 'panic', 'print', 'println', 'real', 'recover', 'rune',
  'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr',
]);

const JSON_KEYWORDS = new Set(['true', 'false', 'null']);

function isAsciiDigit(c) {
  return c >= 48 && c <= 57;
}

function isHexDigit(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function isAsciiAlpha(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isIdentStart(c) {
  return isAsciiAlpha(c) || c === 95 || c === 36;
}

function isIdentPart(c) {
  return isAsciiAlpha(c) || isAsciiDigit(c) || c === 95 || c === 36;
}

function isSimpleIdentStart(c) {
  return isAsciiAlpha(c) || c === 95;
}

function isSimpleIdentPart(c) {
  return isAsciiAlpha(c) || isAsciiDigit(c) || c === 95;
}

function isPascalCase(word) {
  if (word.length < 2) return false;
  const first = word.charCodeAt(0);
  if (first < 65 || first > 90) return false;
  for (let i = 1; i < word.length; i += 1) {
    const c = word.charCodeAt(i);
    if (c >= 97 && c <= 122) return true;
  }
  return false;
}

function pushToken(tokens, type, value) {
  if (!value) return;
  if (tokens.length > 0 && tokens[tokens.length - 1].type === type) {
    tokens[tokens.length - 1].value += value;
  } else {
    tokens.push({ type, value });
  }
}

function scanLineComment(src, i, len) {
  const nl = src.indexOf('\n', i);
  return nl === -1 ? len : nl;
}

function scanBlockComment(src, i, len) {
  const close = src.indexOf('*/', i + 2);
  return close === -1 ? len : close + 2;
}

function scanQuotedString(src, i, len, quoteCode, allowEscape) {
  let k = i + 1;
  while (k < len) {
    const c = src.charCodeAt(k);
    if (allowEscape && c === 92) {
      k += k + 1 < len ? 2 : 1;
      continue;
    }
    if (c === quoteCode) {
      return k + 1;
    }
    k += 1;
  }
  return len;
}

function scanTripleString(src, i, len, quoteCode, allowEscape) {
  let k = i + 3;
  while (k < len) {
    const c = src.charCodeAt(k);
    if (allowEscape && c === 92) {
      k += k + 1 < len ? 2 : 1;
      continue;
    }
    if (
      c === quoteCode &&
      k + 2 < len &&
      src.charCodeAt(k + 1) === quoteCode &&
      src.charCodeAt(k + 2) === quoteCode
    ) {
      return k + 3;
    }
    k += 1;
  }
  return len;
}

function scanDoubledQuoteString(src, i, len, quoteCode) {
  let k = i + 1;
  while (k < len) {
    if (src.charCodeAt(k) === quoteCode) {
      if (k + 1 < len && src.charCodeAt(k + 1) === quoteCode) {
        k += 2;
        continue;
      }
      return k + 1;
    }
    k += 1;
  }
  return len;
}

function scanNumber(src, i, len, allowSuffix) {
  let k = i;
  if (src.charCodeAt(k) === 48 && k + 1 < len) {
    const next = src.charCodeAt(k + 1);
    if (next === 120 || next === 88) {
      k += 2;
      while (k < len && (isHexDigit(src.charCodeAt(k)) || src.charCodeAt(k) === 95)) k += 1;
      if (allowSuffix && k < len && (src.charCodeAt(k) === 110 || src.charCodeAt(k) === 106 || src.charCodeAt(k) === 74)) k += 1;
      return k;
    }
    if (next === 98 || next === 66) {
      k += 2;
      while (k < len && (src.charCodeAt(k) === 48 || src.charCodeAt(k) === 49 || src.charCodeAt(k) === 95)) k += 1;
      if (allowSuffix && k < len && src.charCodeAt(k) === 110) k += 1;
      return k;
    }
    if (next === 111 || next === 79) {
      k += 2;
      while (k < len && ((src.charCodeAt(k) >= 48 && src.charCodeAt(k) <= 55) || src.charCodeAt(k) === 95)) k += 1;
      if (allowSuffix && k < len && src.charCodeAt(k) === 110) k += 1;
      return k;
    }
  }
  while (k < len && (isAsciiDigit(src.charCodeAt(k)) || src.charCodeAt(k) === 95)) k += 1;
  if (k < len && src.charCodeAt(k) === 46 && k + 1 < len && isAsciiDigit(src.charCodeAt(k + 1))) {
    k += 1;
    while (k < len && (isAsciiDigit(src.charCodeAt(k)) || src.charCodeAt(k) === 95)) k += 1;
  }
  if (k < len && (src.charCodeAt(k) === 101 || src.charCodeAt(k) === 69)) {
    let e = k + 1;
    if (e < len && (src.charCodeAt(e) === 43 || src.charCodeAt(e) === 45)) e += 1;
    if (e < len && isAsciiDigit(src.charCodeAt(e))) {
      k = e + 1;
      while (k < len && (isAsciiDigit(src.charCodeAt(k)) || src.charCodeAt(k) === 95)) k += 1;
    }
  }
  if (allowSuffix && k < len) {
    const s = src.charCodeAt(k);
    if (s === 110 || s === 106 || s === 74 || s === 105) k += 1;
  }
  return k;
}

function isOperatorChar(c) {
  return (
    c === 43 || c === 45 || c === 42 || c === 47 || c === 37 ||
    c === 61 || c === 33 || c === 60 || c === 62 || c === 38 ||
    c === 124 || c === 94 || c === 126 || c === 63 || c === 58
  );
}

function isPunctChar(c) {
  return (
    c === 40 || c === 41 || c === 123 || c === 125 ||
    c === 91 || c === 93 || c === 44 || c === 59 || c === 46
  );
}

function tokenizeJsTs(src, isTs) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 47 && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === 47) {
        const end = scanLineComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
      if (next === 42) {
        const end = scanBlockComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
    }
    if (c === 39 || c === 34 || c === 96) {
      const end = scanQuotedString(src, i, len, c, true);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (isAsciiDigit(c) || (c === 46 && i + 1 < len && isAsciiDigit(src.charCodeAt(i + 1)))) {
      let end;
      if (c === 46) {
        end = i + 1;
        while (end < len && (isAsciiDigit(src.charCodeAt(end)) || src.charCodeAt(end) === 95)) end += 1;
        if (end < len && (src.charCodeAt(end) === 101 || src.charCodeAt(end) === 69)) {
          let e = end + 1;
          if (e < len && (src.charCodeAt(e) === 43 || src.charCodeAt(e) === 45)) e += 1;
          if (e < len && isAsciiDigit(src.charCodeAt(e))) {
            end = e + 1;
            while (end < len && (isAsciiDigit(src.charCodeAt(end)) || src.charCodeAt(end) === 95)) end += 1;
          }
        }
      } else {
        end = scanNumber(src, i, len, true);
      }
      pushToken(tokens, 'number', src.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(c)) {
      let k = i + 1;
      while (k < len && isIdentPart(src.charCodeAt(k))) k += 1;
      const word = src.slice(i, k);
      let type = 'plain';
      if (JS_KEYWORDS.has(word) || (isTs && TS_EXTRA_KEYWORDS.has(word))) {
        type = 'keyword';
      } else if (JS_TYPES.has(word) || (isTs && TS_PRIMITIVE_TYPES.has(word)) || isPascalCase(word)) {
        type = 'type';
      }
      pushToken(tokens, type, word);
      i = k;
      continue;
    }
    if (c === 46 && i + 2 < len && src.charCodeAt(i + 1) === 46 && src.charCodeAt(i + 2) === 46) {
      pushToken(tokens, 'operator', '...');
      i += 3;
      continue;
    }
    if (isOperatorChar(c)) {
      pushToken(tokens, 'operator', src[i]);
      i += 1;
      continue;
    }
    if (isPunctChar(c)) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function isPythonStringPrefix(src, i, len) {
  let k = i;
  const c1 = src.charCodeAt(k);
  const isP = (ch) =>
    ch === 114 || ch === 82 || ch === 102 || ch === 70 ||
    ch === 98 || ch === 66 || ch === 117 || ch === 85;
  if (!isP(c1)) return -1;
  k += 1;
  if (k < len) {
    const q = src.charCodeAt(k);
    if (q === 39 || q === 34) return k;
    if (isP(q) && k + 1 < len) {
      const q2 = src.charCodeAt(k + 1);
      if (q2 === 39 || q2 === 34) return k + 1;
    }
  }
  return -1;
}

function tokenizePython(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 35) {
      const end = scanLineComment(src, i, len);
      pushToken(tokens, 'comment', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 64 && i + 1 < len && isSimpleIdentStart(src.charCodeAt(i + 1))) {
      let k = i + 2;
      while (k < len && (isSimpleIdentPart(src.charCodeAt(k)) || src.charCodeAt(k) === 46)) k += 1;
      pushToken(tokens, 'attr', src.slice(i, k));
      i = k;
      continue;
    }
    const prefixQuoteIdx = isPythonStringPrefix(src, i, len);
    if (prefixQuoteIdx !== -1 || c === 39 || c === 34) {
      const qIdx = prefixQuoteIdx !== -1 ? prefixQuoteIdx : i;
      const q = src.charCodeAt(qIdx);
      let end;
      if (qIdx + 2 < len && src.charCodeAt(qIdx + 1) === q && src.charCodeAt(qIdx + 2) === q) {
        end = scanTripleString(src, qIdx, len, q, true);
      } else {
        end = scanQuotedString(src, qIdx, len, q, true);
      }
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (isAsciiDigit(c)) {
      const end = scanNumber(src, i, len, true);
      pushToken(tokens, 'number', src.slice(i, end));
      i = end;
      continue;
    }
    if (isSimpleIdentStart(c)) {
      let k = i + 1;
      while (k < len && isSimpleIdentPart(src.charCodeAt(k))) k += 1;
      const word = src.slice(i, k);
      let type = 'plain';
      if (PY_KEYWORDS.has(word)) {
        type = 'keyword';
      } else if (PY_TYPES.has(word) || isPascalCase(word)) {
        type = 'type';
      }
      pushToken(tokens, type, word);
      i = k;
      continue;
    }
    if (isOperatorChar(c)) {
      pushToken(tokens, 'operator', src[i]);
      i += 1;
      continue;
    }
    if (isPunctChar(c)) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function tokenizeBash(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 35) {
      const prev = i > 0 ? src.charCodeAt(i - 1) : 10;
      if (prev === 10 || prev === 13 || prev === 32 || prev === 9 || prev === 59 || prev === 124 || prev === 38) {
        const end = scanLineComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
    }
    if (c === 39) {
      const end = scanQuotedString(src, i, len, 39, false);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 34) {
      const end = scanQuotedString(src, i, len, 34, true);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 36) {
      if (i + 1 < len && src.charCodeAt(i + 1) === 123) {
        const close = src.indexOf('}', i + 2);
        const end = close === -1 ? len : close + 1;
        pushToken(tokens, 'attr', src.slice(i, end));
        i = end;
        continue;
      }
      if (i + 1 < len) {
        const next = src.charCodeAt(i + 1);
        if (isSimpleIdentStart(next)) {
          let k = i + 2;
          while (k < len && isSimpleIdentPart(src.charCodeAt(k))) k += 1;
          pushToken(tokens, 'attr', src.slice(i, k));
          i = k;
          continue;
        }
        if (isAsciiDigit(next) || next === 63 || next === 64 || next === 42 || next === 35 || next === 36 || next === 33) {
          pushToken(tokens, 'attr', src.slice(i, i + 2));
          i += 2;
          continue;
        }
      }
    }
    if (isAsciiDigit(c)) {
      const end = scanNumber(src, i, len, false);
      pushToken(tokens, 'number', src.slice(i, end));
      i = end;
      continue;
    }
    if (isSimpleIdentStart(c)) {
      let k = i + 1;
      while (k < len && (isSimpleIdentPart(src.charCodeAt(k)) || src.charCodeAt(k) === 45)) k += 1;
      const word = src.slice(i, k);
      const prev = i > 0 ? src.charCodeAt(i - 1) : 10;
      const afterFlag = prev === 45;
      pushToken(tokens, !afterFlag && BASH_KEYWORDS.has(word) ? 'keyword' : 'plain', word);
      i = k;
      continue;
    }
    if (isOperatorChar(c)) {
      pushToken(tokens, 'operator', src[i]);
      i += 1;
      continue;
    }
    if (isPunctChar(c)) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function tokenizeSql(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 45 && i + 1 < len && src.charCodeAt(i + 1) === 45) {
      const end = scanLineComment(src, i, len);
      pushToken(tokens, 'comment', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 47 && i + 1 < len && src.charCodeAt(i + 1) === 42) {
      const end = scanBlockComment(src, i, len);
      pushToken(tokens, 'comment', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 39) {
      const end = scanDoubledQuoteString(src, i, len, 39);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 34) {
      const end = scanDoubledQuoteString(src, i, len, 34);
      pushToken(tokens, 'attr', src.slice(i, end));
      i = end;
      continue;
    }
    if (isAsciiDigit(c)) {
      const end = scanNumber(src, i, len, false);
      pushToken(tokens, 'number', src.slice(i, end));
      i = end;
      continue;
    }
    if (isSimpleIdentStart(c)) {
      let k = i + 1;
      while (k < len && isSimpleIdentPart(src.charCodeAt(k))) k += 1;
      const word = src.slice(i, k);
      const upper = word.toUpperCase();
      let type = 'plain';
      if (SQL_KEYWORDS.has(upper)) type = 'keyword';
      else if (SQL_TYPES.has(upper)) type = 'type';
      pushToken(tokens, type, word);
      i = k;
      continue;
    }
    if (isOperatorChar(c)) {
      pushToken(tokens, 'operator', src[i]);
      i += 1;
      continue;
    }
    if (isPunctChar(c)) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function tokenizeJson(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 47 && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === 47) {
        const end = scanLineComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
      if (next === 42) {
        const end = scanBlockComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
    }
    if (c === 34) {
      const end = scanQuotedString(src, i, len, 34, true);
      let peek = end;
      while (peek < len) {
        const pc = src.charCodeAt(peek);
        if (pc !== 32 && pc !== 9 && pc !== 10 && pc !== 13) break;
        peek += 1;
      }
      const isKey = peek < len && src.charCodeAt(peek) === 58;
      pushToken(tokens, isKey ? 'attr' : 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (isAsciiDigit(c) || (c === 45 && i + 1 < len && isAsciiDigit(src.charCodeAt(i + 1)))) {
      const numStart = c === 45 ? i + 1 : i;
      const end = scanNumber(src, numStart, len, false);
      pushToken(tokens, 'number', src.slice(i, end));
      i = end;
      continue;
    }
    if (isSimpleIdentStart(c)) {
      let k = i + 1;
      while (k < len && isSimpleIdentPart(src.charCodeAt(k))) k += 1;
      const word = src.slice(i, k);
      pushToken(tokens, JSON_KEYWORDS.has(word) ? 'keyword' : 'plain', word);
      i = k;
      continue;
    }
    if (c === 123 || c === 125 || c === 91 || c === 93 || c === 58 || c === 44) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function tokenizeHtml(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      pushToken(tokens, 'plain', src.slice(i, len));
      break;
    }
    if (lt > i) {
      pushToken(tokens, 'plain', src.slice(i, lt));
      i = lt;
    }
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      const end = close === -1 ? len : close + 3;
      pushToken(tokens, 'comment', src.slice(i, end));
      i = end;
      continue;
    }
    let k = i + 1;
    let isClosing = false;
    if (k < len && src.charCodeAt(k) === 47) {
      isClosing = true;
      k += 1;
    }
    if (
      k < len &&
      (isAsciiAlpha(src.charCodeAt(k)) || src.charCodeAt(k) === 33 || src.charCodeAt(k) === 63)
    ) {
      pushToken(tokens, 'punct', isClosing ? '</' : '<');
      let nameEnd = k + 1;
      while (nameEnd < len) {
        const nc = src.charCodeAt(nameEnd);
        if (
          nc === 32 || nc === 9 || nc === 10 || nc === 13 ||
          nc === 62 || nc === 47 || nc === 61
        ) {
          break;
        }
        nameEnd += 1;
      }
      pushToken(tokens, 'keyword', src.slice(k, nameEnd));
      i = nameEnd;

      while (i < len) {
        const c = src.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13) {
          let w = i + 1;
          while (w < len) {
            const wc = src.charCodeAt(w);
            if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
            w += 1;
          }
          pushToken(tokens, 'plain', src.slice(i, w));
          i = w;
          continue;
        }
        if (c === 62) {
          pushToken(tokens, 'punct', '>');
          i += 1;
          break;
        }
        if (c === 47 && i + 1 < len && src.charCodeAt(i + 1) === 62) {
          pushToken(tokens, 'punct', '/>');
          i += 2;
          break;
        }
        if (c === 61) {
          pushToken(tokens, 'punct', '=');
          i += 1;
          continue;
        }
        if (c === 34 || c === 39) {
          const end = scanQuotedString(src, i, len, c, false);
          pushToken(tokens, 'string', src.slice(i, end));
          i = end;
          continue;
        }
        let aEnd = i + 1;
        while (aEnd < len) {
          const ac = src.charCodeAt(aEnd);
          if (
            ac === 32 || ac === 9 || ac === 10 || ac === 13 ||
            ac === 61 || ac === 62 || ac === 47 || ac === 34 || ac === 39
          ) {
            break;
          }
          aEnd += 1;
        }
        pushToken(tokens, 'attr', src.slice(i, aEnd));
        i = aEnd;
      }
      continue;
    }

    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function isCssIdentChar(c) {
  return isAsciiAlpha(c) || isAsciiDigit(c) || c === 95 || c === 45;
}

function tokenizeCss(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;
  let blockStack = [];
  let pendingAtRule = false;

  const isDeclBlock = () => blockStack.length > 0 && blockStack[blockStack.length - 1] === 'decl';

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 47 && i + 1 < len && src.charCodeAt(i + 1) === 42) {
      const end = scanBlockComment(src, i, len);
      pushToken(tokens, 'comment', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 39 || c === 34) {
      const end = scanQuotedString(src, i, len, c, true);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 123) {
      blockStack.push(pendingAtRule ? 'at' : 'decl');
      pendingAtRule = false;
      pushToken(tokens, 'punct', '{');
      i += 1;
      continue;
    }
    if (c === 125) {
      if (blockStack.length > 0) blockStack.pop();
      pendingAtRule = false;
      pushToken(tokens, 'punct', '}');
      i += 1;
      continue;
    }
    if (c === 59) {
      pendingAtRule = false;
      pushToken(tokens, 'punct', ';');
      i += 1;
      continue;
    }
    if (c === 35 && i + 1 < len && isCssIdentChar(src.charCodeAt(i + 1))) {
      let k = i + 1;
      let allHex = true;
      while (k < len && isCssIdentChar(src.charCodeAt(k))) {
        if (!isHexDigit(src.charCodeAt(k))) allHex = false;
        k += 1;
      }
      const hexLen = k - i - 1;
      const isHexColor = allHex && (hexLen === 3 || hexLen === 4 || hexLen === 6 || hexLen === 8);
      pushToken(tokens, isHexColor && isDeclBlock() ? 'number' : 'keyword', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 64 && i + 1 < len && isCssIdentChar(src.charCodeAt(i + 1))) {
      let k = i + 1;
      while (k < len && isCssIdentChar(src.charCodeAt(k))) k += 1;
      const atName = src.slice(i, k).toLowerCase();
      if (
        atName === '@media' || atName === '@supports' || atName === '@layer' ||
        atName === '@container' || atName === '@scope' || atName === '@keyframes'
      ) {
        pendingAtRule = true;
      }
      pushToken(tokens, 'keyword', src.slice(i, k));
      i = k;
      continue;
    }
    if (
      isAsciiDigit(c) ||
      (c === 46 && i + 1 < len && isAsciiDigit(src.charCodeAt(i + 1)) && isDeclBlock()) ||
      (c === 45 && i + 1 < len && isAsciiDigit(src.charCodeAt(i + 1)) && isDeclBlock())
    ) {
      let k = c === 45 ? i + 1 : i;
      if (src.charCodeAt(k) === 46) {
        k += 1;
        while (k < len && isAsciiDigit(src.charCodeAt(k))) k += 1;
      } else {
        k = scanNumber(src, k, len, false);
      }
      if (k < len && src.charCodeAt(k) === 37) {
        k += 1;
      } else {
        let u = k;
        while (u < len && isAsciiAlpha(src.charCodeAt(u))) u += 1;
        k = u;
      }
      pushToken(tokens, 'number', src.slice(i, k));
      i = k;
      continue;
    }
    if (isSimpleIdentStart(c) || (c === 45 && i + 1 < len && isCssIdentChar(src.charCodeAt(i + 1)))) {
      let k = i + 1;
      while (k < len && isCssIdentChar(src.charCodeAt(k))) k += 1;
      if (isDeclBlock() || pendingAtRule) {
        let peek = k;
        while (peek < len && (src.charCodeAt(peek) === 32 || src.charCodeAt(peek) === 9)) peek += 1;
        const isProp = peek < len && src.charCodeAt(peek) === 58;
        pushToken(tokens, isProp ? 'attr' : 'plain', src.slice(i, k));
      } else {
        pushToken(tokens, 'keyword', src.slice(i, k));
      }
      i = k;
      continue;
    }
    if (c === 46 && i + 1 < len && isCssIdentChar(src.charCodeAt(i + 1)) && !isDeclBlock()) {
      let k = i + 1;
      while (k < len && isCssIdentChar(src.charCodeAt(k))) k += 1;
      pushToken(tokens, 'keyword', src.slice(i, k));
      i = k;
      continue;
    }
    if (
      c === 58 || c === 44 || c === 40 || c === 41 ||
      c === 91 || c === 93 || c === 62 || c === 43 || c === 126 ||
      c === 42 || c === 61 || c === 46
    ) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

function tokenizeGo(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      let k = i + 1;
      while (k < len) {
        const wc = src.charCodeAt(k);
        if (wc !== 32 && wc !== 9 && wc !== 10 && wc !== 13) break;
        k += 1;
      }
      pushToken(tokens, 'plain', src.slice(i, k));
      i = k;
      continue;
    }
    if (c === 47 && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === 47) {
        const end = scanLineComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
      if (next === 42) {
        const end = scanBlockComment(src, i, len);
        pushToken(tokens, 'comment', src.slice(i, end));
        i = end;
        continue;
      }
    }
    if (c === 96) {
      const end = scanQuotedString(src, i, len, 96, false);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === 34 || c === 39) {
      const end = scanQuotedString(src, i, len, c, true);
      pushToken(tokens, 'string', src.slice(i, end));
      i = end;
      continue;
    }
    if (isAsciiDigit(c)) {
      const end = scanNumber(src, i, len, true);
      pushToken(tokens, 'number', src.slice(i, end));
      i = end;
      continue;
    }
    if (isSimpleIdentStart(c)) {
      let k = i + 1;
      while (k < len && isSimpleIdentPart(src.charCodeAt(k))) k += 1;
      const word = src.slice(i, k);
      let type = 'plain';
      if (GO_KEYWORDS.has(word)) type = 'keyword';
      else if (GO_TYPES.has(word) || isPascalCase(word)) type = 'type';
      pushToken(tokens, type, word);
      i = k;
      continue;
    }
    if (c === 58 && i + 1 < len && src.charCodeAt(i + 1) === 61) {
      pushToken(tokens, 'operator', ':=');
      i += 2;
      continue;
    }
    if (c === 60 && i + 1 < len && src.charCodeAt(i + 1) === 45) {
      pushToken(tokens, 'operator', '<-');
      i += 2;
      continue;
    }
    if (c === 46 && i + 2 < len && src.charCodeAt(i + 1) === 46 && src.charCodeAt(i + 2) === 46) {
      pushToken(tokens, 'operator', '...');
      i += 3;
      continue;
    }
    if (isOperatorChar(c)) {
      pushToken(tokens, 'operator', src[i]);
      i += 1;
      continue;
    }
    if (isPunctChar(c)) {
      pushToken(tokens, 'punct', src[i]);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', src[i]);
    i += 1;
  }

  return tokens;
}

export function tokenizeCode(code, lang) {
  const source = String(code ?? '');
  if (!source) return [];
  const canonical = normalizeCodeLanguage(lang);
  switch (canonical) {
    case 'javascript':
      return tokenizeJsTs(source, false);
    case 'typescript':
      return tokenizeJsTs(source, true);
    case 'python':
      return tokenizePython(source);
    case 'bash':
      return tokenizeBash(source);
    case 'sql':
      return tokenizeSql(source);
    case 'json':
      return tokenizeJson(source);
    case 'html':
      return tokenizeHtml(source);
    case 'css':
      return tokenizeCss(source);
    case 'go':
      return tokenizeGo(source);
    default:
      return [{ type: 'plain', value: source }];
  }
}

export function highlightCodeHtml(code, lang) {
  const source = String(code ?? '');
  if (!source) return '';
  const canonical = normalizeCodeLanguage(lang);
  if (!canonical) return escapeHtml(source);
  const tokens = tokenizeCode(source, canonical);
  let out = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'plain') {
      out += escapeHtml(tok.value);
    } else {
      out += `<span class="tok-${tok.type}">${escapeHtml(tok.value)}</span>`;
    }
  }
  return out;
}

const SLUG_ALLOWED_RE = /[^\p{L}\p{N}-]+/gu;
const SLUG_MULTI_DASH_RE = /-{2,}/g;
const SLUG_EDGE_DASH_RE = /^-+|-+$/g;
const TOC_HEADING_RE = /^ {0,3}(#{1,3})[ \t]+(.*)$/;
const TOC_TRAILING_HASH_RE = /[ \t]+#+[ \t]*$/;

export function createHeadingSlug(text, usedIds) {
  const raw = String(text ?? '')
    .toLowerCase()
    .trim()
    .replace(SLUG_ALLOWED_RE, '-')
    .replace(SLUG_MULTI_DASH_RE, '-')
    .replace(SLUG_EDGE_DASH_RE, '');
  const base = `doc-heading-${raw || 'section'}`;
  if (!(usedIds instanceof Set)) {
    return base;
  }
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function stripHeadingInlineMarkdown(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.indexOf('`') === -1) {
    return stripInlineMarkdown(s).replace(COLLAPSE_WS_RE, ' ').trim();
  }
  let sentinel = '\u0000';
  while (s.indexOf(sentinel) !== -1) {
    sentinel += '\u0000';
  }
  const protectedSegments = [];
  const protect = (value) => {
    const token = `${sentinel}${protectedSegments.length}${sentinel}`;
    protectedSegments.push(value);
    return token;
  };
  const working = protectInlineCodeOnLine(s, protect);
  if (working === null) {
    return markdownToPlainText(s, false);
  }
  let stripped = stripInlineMarkdown(working);
  if (protectedSegments.length > 0) {
    const tokenRe = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g');
    stripped = stripped.replace(tokenRe, (_full, idx) => protectedSegments[Number(idx)]);
  }
  return stripped.replace(COLLAPSE_WS_RE, ' ').trim();
}

export function extractTocHeadings(markdown) {
  let source = String(markdown ?? '');
  if (!source) return [];
  if (source.indexOf('\r') !== -1) source = source.replace(CRLF_RE, '\n');

  const lines = source.split('\n');
  const usedIds = new Set();
  const headings = [];
  let fenceChar = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const p = firstNonSpaceOffset(line, 0, line.length);
    const ch = p < line.length ? line.charCodeAt(p) : 0;
    if (
      (ch === 96 || ch === 126) &&
      p + 2 < line.length &&
      line.charCodeAt(p + 1) === ch &&
      line.charCodeAt(p + 2) === ch
    ) {
      if (fenceChar === 0) {
        if (parseFenceOpenLang(line, p, line.length, ch) !== null) {
          fenceChar = ch;
          continue;
        }
      } else if (ch === fenceChar) {
        let ok = true;
        for (let k = p + 3; k < line.length; k += 1) {
          if (!isWsChar(line.charCodeAt(k))) {
            ok = false;
            break;
          }
        }
        if (ok) {
          fenceChar = 0;
          continue;
        }
      }
    }
    if (fenceChar !== 0) continue;

    const match = TOC_HEADING_RE.exec(line);
    if (!match) continue;
    const level = match[1].length;
    const rawTitle = match[2].replace(TOC_TRAILING_HASH_RE, '').trim();
    const text = stripHeadingInlineMarkdown(rawTitle);
    if (!text) continue;
    headings.push({
      level,
      text,
      id: createHeadingSlug(text, usedIds),
    });
  }

  return headings;
}
