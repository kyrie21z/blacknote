// Pure browser-safe ES module: zero Node-only imports so it can be served directly at /shared/card-export.js.

import {
  extractPlainSummary,
  estimateReadingTime,
  formatReadingTime,
  normalizeCodeLanguage,
  tokenizeCode,
} from './markdown.js';

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const IHDR_BYTES = [0x49, 0x48, 0x44, 0x52]; // 'IHDR'
const CRLF_RE = /\r\n?/g;
const CTRL_OR_ILLEGAL_RE = /[\u0000-\u001f\u007f\\/:*?"<>|]+/g;
const FILENAME_SEP_RUN_RE = /[\s\-_.,;:!?()[\]{}·•—–，。；：！？（）【】"'`~@#$%^&+=]+/g;
const EDGE_TRIM_RE = /^[-.]+|[-.]+$/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
const WORD_TOKEN_RE = /[A-Za-z0-9]+(?:['’_.-][A-Za-z0-9]+)*[#+]*/g;

const FONT_SANS = '-apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Noto Sans SC", sans-serif';
const FONT_MONO = '"JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace';

/**
 * Convert Uint8Array / ArrayBuffer / ArrayBufferView into a Uint8Array view without copying when possible.
 */
function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

/**
 * Validate PNG bytes (header signature + IHDR chunk + positive big-endian width & height).
 */
export function isValidPngBytes(input) {
  const bytes = toUint8Array(input);
  if (!bytes) {
    return { valid: false, width: 0, height: 0, reason: '输入不是有效的字节数组' };
  }
  if (bytes.byteLength < 24) {
    return { valid: false, width: 0, height: 0, reason: 'PNG 数据长度不足 24 字节' };
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return { valid: false, width: 0, height: 0, reason: 'PNG 文件头签名不匹配' };
    }
  }
  for (let i = 0; i < 4; i += 1) {
    if (bytes[12 + i] !== IHDR_BYTES[i]) {
      return { valid: false, width: 0, height: 0, reason: 'PNG 缺少 IHDR 头块' };
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    return { valid: false, width, height, reason: 'PNG 图像宽高必须大于 0' };
  }
  return { valid: true, width, height, reason: '' };
}

/**
 * Sanitize a note title into a safe export PNG filename preserving CJK and ASCII cleanly.
 */
export function sanitizeExportFilename(title, layout = 'summary') {
  const suffix = layout === 'code' ? '-code.png' : '-card.png';
  let base = String(title ?? '')
    .replace(CTRL_OR_ILLEGAL_RE, ' ')
    .replace(FILENAME_SEP_RUN_RE, '-')
    .replace(EDGE_TRIM_RE, '');

  const chars = Array.from(base);
  if (chars.length > 60) {
    base = chars.slice(0, 60).join('').replace(EDGE_TRIM_RE, '');
  }
  if (!base) {
    base = 'blacknote-note';
  }
  return `${base}${suffix}`;
}

function isFenceOpenLine(line) {
  let p = 0;
  const limit = Math.min(3, line.length);
  while (p < limit && line.charCodeAt(p) === 32) p += 1;
  if (
    p + 2 >= line.length ||
    line.charCodeAt(p) !== 96 ||
    line.charCodeAt(p + 1) !== 96 ||
    line.charCodeAt(p + 2) !== 96
  ) {
    return null;
  }
  const rest = line.slice(p + 3);
  if (rest.includes('`')) return null;
  const trimmed = rest.trim();
  if (!trimmed) return '';
  const spaceIdx = trimmed.search(/\s/);
  return spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
}

function isFenceCloseLine(line) {
  let p = 0;
  const limit = Math.min(3, line.length);
  while (p < limit && line.charCodeAt(p) === 32) p += 1;
  if (
    p + 2 >= line.length ||
    line.charCodeAt(p) !== 96 ||
    line.charCodeAt(p + 1) !== 96 ||
    line.charCodeAt(p + 2) !== 96
  ) {
    return false;
  }
  for (let k = p + 3; k < line.length; k += 1) {
    const c = line.charCodeAt(k);
    if (c !== 32 && c !== 9) return false;
  }
  return true;
}

/**
 * Strip fenced code blocks from markdown (CRLF-safe, handles unclosed fences).
 */
function stripFencedCodeBlocks(markdown) {
  const normalized = String(markdown ?? '').replace(CRLF_RE, '\n');
  if (!normalized) return '';
  const lines = normalized.split('\n');
  const out = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      if (isFenceOpenLine(line) !== null) {
        inFence = true;
        continue;
      }
      out.push(line);
    } else if (isFenceCloseLine(line)) {
      inFence = false;
    }
  }
  return out.join('\n');
}

/**
 * Extract clean prose summary for a knowledge card.
 * Prefers note.content over note.summary, strips fenced code blocks cleanly,
 * and falls back gracefully to extractPlainSummary for code-only notes.
 */
export function extractCardSummary(note, maxLen = 420) {
  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 420;
  if (limit === 0) return '';
  const obj = typeof note === 'string' ? { content: note } : (note || {});
  const content = typeof obj.content === 'string' ? obj.content : '';
  const summary = typeof obj.summary === 'string' ? obj.summary : '';
  const preferred = content.trim() ? content : summary;
  if (!preferred.trim()) return '';

  const proseOnly = stripFencedCodeBlocks(preferred).trim();
  if (proseOnly) {
    const cleaned = extractPlainSummary(proseOnly, limit).trim();
    if (cleaned) return cleaned;
  }
  return extractPlainSummary(preferred, limit).trim();
}

/**
 * CRLF-safe line scanner extracting all fenced code blocks from markdown.
 * Supports unclosed fences and unlabeled blocks.
 */
export function extractCodeBlocks(markdown) {
  const normalized = String(markdown ?? '').replace(CRLF_RE, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  const blocks = [];

  let i = 0;
  while (i < lines.length) {
    const lang = isFenceOpenLine(lines[i]);
    if (lang === null) {
      i += 1;
      continue;
    }
    const blockLines = [];
    i += 1;
    while (i < lines.length && !isFenceCloseLine(lines[i])) {
      blockLines.push(lines[i]);
      i += 1;
    }
    if (i < lines.length && isFenceCloseLine(lines[i])) {
      i += 1;
    }
    // Trim trailing whitespace-only lines so posters stay visually balanced.
    while (blockLines.length > 0 && blockLines[blockLines.length - 1].trim() === '') {
      blockLines.pop();
    }
    const code = blockLines.join('\n');
    blocks.push({
      lang,
      canonicalLang: normalizeCodeLanguage(lang),
      code,
      lineCount: blockLines.length,
    });
  }
  return blocks;
}

/**
 * Select the primary code block for a code poster.
 * Prefers the first non-empty block; if the first non-empty block lacks a recognized
 * canonicalLang and is trivial (<= 2 lines), prefers the next non-empty block with a recognized language.
 */
export function selectPrimaryCodeBlock(markdown) {
  const blocks = extractCodeBlocks(markdown).filter((block) => block.code.trim().length > 0);
  if (blocks.length === 0) return null;
  const first = blocks[0];
  if (first.canonicalLang) return first;
  if (first.lineCount <= 2) {
    const recognized = blocks.find((block) => Boolean(block.canonicalLang));
    if (recognized) return recognized;
  }
  return first;
}

/**
 * Count note stats consistently with estimateReadingTime:
 * charCount = CJK characters + English/alphanumeric word tokens from the plain text source.
 */
export function countNoteStats(note) {
  const obj = typeof note === 'string' ? { content: note } : (note || {});
  const source =
    typeof obj.content === 'string' && obj.content.trim()
      ? obj.content
      : (typeof obj.summary === 'string' ? obj.summary : '');

  const normalized = source.replace(CRLF_RE, '\n');
  // Strip fence marker lines while keeping code content for accurate stats.
  const withoutFenceMarkers = normalized
    .split('\n')
    .filter((line) => isFenceOpenLine(line) === null && !isFenceCloseLine(line))
    .join('\n');

  const cjkMatches = withoutFenceMarkers.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkText = withoutFenceMarkers.replace(CJK_CHAR_RE, ' ');
  const wordMatches = nonCjkText.match(WORD_TOKEN_RE);
  const wordCount = wordMatches ? wordMatches.length : 0;
  const charCount = cjkCount + wordCount;

  const minutes = estimateReadingTime(source);
  const readingTimeLabel = formatReadingTime(minutes);
  const statsLabel = `${charCount} 字 · ${readingTimeLabel}`;
  return { charCount, minutes, readingTimeLabel, statsLabel };
}

function isWideGlyph(codePoint) {
  return (
    codePoint >= 0x2e80 ||
    (codePoint >= 0x1100 && codePoint <= 0x11ff)
  );
}

/**
 * Deterministic fallback text width estimator (no DOM/Canvas required).
 * CJK/fullwidth: 1.0 * fontSize, ASCII/latin: 0.56 * fontSize, space: 0.32 * fontSize.
 */
export function createDefaultMeasureFn(fontSize = 15) {
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 15;
  return (text) => {
    let total = 0;
    for (const ch of String(text ?? '')) {
      const cp = ch.codePointAt(0);
      if (cp === 32 || cp === 9) {
        total += 0.32 * size;
      } else if (isWideGlyph(cp)) {
        total += 1.0 * size;
      } else {
        total += 0.56 * size;
      }
    }
    return total;
  };
}

/**
 * Truncate a single line with '…' so measured width is strictly <= maxWidth.
 */
export function truncateSingleLine(text, maxWidth, measureFn) {
  const str = String(text ?? '').replace(CRLF_RE, ' ').replace(/\n/g, ' ');
  const limit = Math.max(0, Number(maxWidth) || 0);
  const measure = typeof measureFn === 'function' ? measureFn : createDefaultMeasureFn(15);

  if (!str || limit <= 0) return '';
  if (measure(str) <= limit) return str;

  const ellipsis = '…';
  if (measure(ellipsis) > limit) return ellipsis;

  const chars = Array.from(str);
  let low = 0;
  let high = chars.length;
  let best = ellipsis;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const candidate = `${chars.slice(0, mid).join('').trimEnd()}${ellipsis}`;
    if (measure(candidate) <= limit) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Split a paragraph into wrapping segments:
 * - whitespace runs stay distinct
 * - CJK characters are individual breakable tokens
 * - ASCII/word tokens stay together, splitting cleanly after '-' when hyphenated
 */
function tokenizeForWrap(paragraph) {
  const tokens = [];
  const chars = Array.from(paragraph);
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    const cp = ch.codePointAt(0);
    if (ch === ' ' || ch === '\t') {
      let ws = ch === '\t' ? '  ' : ' ';
      i += 1;
      while (i < chars.length && (chars[i] === ' ' || chars[i] === '\t')) {
        ws += chars[i] === '\t' ? '  ' : ' ';
        i += 1;
      }
      tokens.push({ kind: 'ws', text: ws });
      continue;
    }
    if (isWideGlyph(cp)) {
      tokens.push({ kind: 'cjk', text: ch });
      i += 1;
      continue;
    }
    let word = ch;
    i += 1;
    if (ch === '-') {
      tokens.push({ kind: 'word', text: word });
      continue;
    }
    while (i < chars.length) {
      const next = chars[i];
      const nextCp = next.codePointAt(0);
      if (next === ' ' || next === '\t' || isWideGlyph(nextCp)) break;
      word += next;
      i += 1;
      if (next === '-') break;
    }
    tokens.push({ kind: 'word', text: word });
  }
  return tokens;
}

function breakOverlongToken(tokenText, maxWidth, measure) {
  const lines = [];
  let current = '';
  for (const ch of Array.from(tokenText)) {
    const candidate = current + ch;
    if (current && measure(candidate) > maxWidth) {
      lines.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Pure deterministic CJK + English mixed line wrapper.
 * Supports explicit '\n' paragraphs, English word/hyphen wrapping,
 * overlong token char-breaking, CJK char wrapping, and maxLines with '…'.
 */
export function wrapMixedText(text, maxWidth, measureFn, options = {}) {
  const raw = String(text ?? '').replace(CRLF_RE, '\n');
  if (!raw) return [];

  const fontSize = Number.isFinite(options.fontSize) && options.fontSize > 0 ? options.fontSize : 15;
  const measure = typeof measureFn === 'function' ? measureFn : createDefaultMeasureFn(fontSize);
  const limit = Math.max(1, Number(maxWidth) || 1);
  const maxLines =
    Number.isFinite(options.maxLines) && options.maxLines > 0
      ? Math.floor(options.maxLines)
      : Infinity;

  const paragraphs = raw.split('\n');
  const lines = [];
  let truncated = false;

  for (let p = 0; p < paragraphs.length; p += 1) {
    const para = paragraphs[p];
    if (para.trim() === '') {
      if (lines.length > 0 && p < paragraphs.length - 1) {
        lines.push('');
      }
      continue;
    }

    const tokens = tokenizeForWrap(para);
    let current = '';
    let pendingWs = '';

    for (let t = 0; t < tokens.length; t += 1) {
      const tok = tokens[t];
      if (tok.kind === 'ws') {
        if (current) pendingWs = tok.text;
        continue;
      }

      const candidate = current ? `${current}${pendingWs}${tok.text}` : tok.text;
      if (measure(candidate) <= limit) {
        current = candidate;
        pendingWs = '';
        continue;
      }

      if (current) {
        lines.push(current);
        current = '';
        pendingWs = '';
      }

      if (measure(tok.text) <= limit) {
        current = tok.text;
      } else {
        const chunks = breakOverlongToken(tok.text, limit, measure);
        for (let c = 0; c < chunks.length - 1; c += 1) {
          lines.push(chunks[c]);
        }
        current = chunks[chunks.length - 1] || '';
      }
    }

    if (current) {
      lines.push(current);
    }

    if (lines.length > maxLines) {
      truncated = true;
      break;
    }
  }

  // Trim trailing empty lines.
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  if (lines.length > maxLines || (truncated && lines.length >= maxLines)) {
    const capped = lines.slice(0, maxLines);
    const lastIdx = capped.length - 1;
    if (lastIdx >= 0) {
      const base = capped[lastIdx].trimEnd();
      const withEllipsis = base.endsWith('…') ? base : `${base}…`;
      capped[lastIdx] = measure(withEllipsis) <= limit
        ? withEllipsis
        : truncateSingleLine(base, limit, measure);
    }
    return capped;
  }

  return lines;
}

/**
 * Minimalist high-contrast grayscale palettes (strictly r === g === b hex literals).
 */
export function getCardPalette(theme = 'light') {
  if (theme === 'dark') {
    return Object.freeze({
      theme: 'dark',
      bg: '#121212',
      cardBg: '#121212',
      surface: '#1C1C1C',
      title: '#F5F5F5',
      brand: '#F5F5F5',
      body: '#E5E5E5',
      muted: '#A6A6A6',
      line: '#343434',
      border: '#343434',
      tagBg: '#222222',
      tagText: '#E5E5E5',
      tagBorder: '#3D3D3D',
      codeBg: '#0A0A0A',
      codeHeaderBg: '#161616',
      codeBorder: '#333333',
      codeDivider: '#2A2A2A',
      codeText: '#F0F0F0',
      codeLineNo: '#6E6E6E',
      codeLang: '#BDBDBD',
      tokKeyword: '#FFFFFF',
      tokType: '#F5F5F5',
      tokString: '#D4D4D4',
      tokNumber: '#E5E5E5',
      tokComment: '#8C8C8C',
      tokOperator: '#CCCCCC',
      tokPunct: '#A3A3A3',
      tokAttr: '#E0E0E0',
    });
  }

  return Object.freeze({
    theme: 'light',
    bg: '#FFFFFF',
    cardBg: '#FFFFFF',
    surface: '#F4F4F4',
    title: '#0A0A0A',
    brand: '#0A0A0A',
    body: '#262626',
    muted: '#737373',
    line: '#E5E5E5',
    border: '#D4D4D4',
    tagBg: '#F4F4F4',
    tagText: '#262626',
    tagBorder: '#E5E5E5',
    codeBg: '#111111',
    codeHeaderBg: '#1B1B1B',
    codeBorder: '#111111',
    codeDivider: '#2E2E2E',
    codeText: '#F2F2F2',
    codeLineNo: '#737373',
    codeLang: '#CFCFCF',
    tokKeyword: '#FFFFFF',
    tokType: '#F5F5F5',
    tokString: '#D4D4D4',
    tokNumber: '#E5E5E5',
    tokComment: '#8C8C8C',
    tokOperator: '#CCCCCC',
    tokPunct: '#A3A3A3',
    tokAttr: '#E0E0E0',
  });
}

function formatCardDate(value) {
  if (!value) return '';
  const str = String(value);
  const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(str);
  if (isoMatch) return isoMatch[1];
  const date = new Date(str);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Split syntax tokens across newlines so multi-line comments/strings preserve highlighting per line.
 */
function splitTokensByLine(code, lang) {
  const tokens = tokenizeCode(code, lang);
  const lineTokens = [[]];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.value.indexOf('\n') === -1) {
      lineTokens[lineTokens.length - 1].push(tok);
      continue;
    }
    const parts = tok.value.split('\n');
    for (let p = 0; p < parts.length; p += 1) {
      if (p > 0) lineTokens.push([]);
      if (parts[p].length > 0) {
        lineTokens[lineTokens.length - 1].push({ type: tok.type, value: parts[p] });
      }
    }
  }
  return lineTokens;
}

/**
 * Clip a line's token array so its rendered text strictly fits within maxWidth (appending '…' if clipped).
 */
function clipLineTokens(tokens, maxWidth, measure) {
  const fullText = tokens.map((t) => t.value).join('');
  if (measure(fullText) <= maxWidth) {
    return { text: fullText, tokens };
  }
  const truncatedText = truncateSingleLine(fullText, maxWidth, measure);
  const ellipsisLen = truncatedText.endsWith('…') ? 1 : 0;
  const keepChars = Math.max(0, Array.from(truncatedText).length - ellipsisLen);

  const out = [];
  let remaining = keepChars;
  for (let i = 0; i < tokens.length && remaining > 0; i += 1) {
    const tok = tokens[i];
    const chars = Array.from(tok.value);
    if (chars.length <= remaining) {
      out.push(tok);
      remaining -= chars.length;
    } else {
      out.push({ type: tok.type, value: chars.slice(0, remaining).join('') });
      remaining = 0;
    }
  }
  if (ellipsisLen) {
    out.push({ type: 'punct', value: '…' });
  }
  return { text: truncatedText, tokens: out };
}

/**
 * Build a complete deterministic layout specification for either a summary card or code poster.
 * Guarantees zero overlap and strict logicalHeight within [minLogicalHeight, maxLogicalHeight].
 */
export function layoutCardSpec(note, options = {}) {
  const obj = note && typeof note === 'object' ? note : {};
  const requestedLayout = options.layout === 'code' ? 'code' : 'summary';
  const theme = options.theme === 'dark' ? 'dark' : 'light';
  const logicalWidth = Math.max(320, Math.round(Number(options.width) || 640));
  const dpr = Number.isFinite(options.dpr) && options.dpr > 0 ? Number(options.dpr) : 2;
  const minLogicalHeight = Math.max(320, Math.round(Number(options.minLogicalHeight) || 420));
  const maxLogicalHeight = Math.max(
    minLogicalHeight,
    Math.round(Number(options.maxLogicalHeight) || 1600)
  );
  const maxCodeLinesOpt =
    Number.isFinite(options.maxCodeLines) && options.maxCodeLines > 0
      ? Math.floor(options.maxCodeLines)
      : 36;

  const palette = getCardPalette(theme);

  const padX = 48;
  const padY = 44;
  const innerWidth = logicalWidth - padX * 2;

  const titleFontSize = 28;
  const titleLineHeight = 38;
  const metaFontSize = 13;
  const metaLineHeight = 20;
  const bodyFontSize = 15.5;
  const bodyLineHeight = 27;
  const codeFontSize = 12.5;
  const codeLineHeight = 20;
  const codeHeaderHeight = 38;
  const codePadX = 18;
  const codePadY = 16;

  const makeMeasure = (role, size, weight = '400', family = FONT_SANS) => {
    if (typeof options.measureText === 'function') {
      return (text) => options.measureText(String(text ?? ''), { role, fontSize: size, weight, family });
    }
    return createDefaultMeasureFn(size);
  };

  const titleMeasure = makeMeasure('title', titleFontSize, '700', FONT_SANS);
  const bodyMeasure = makeMeasure('body', bodyFontSize, '400', FONT_SANS);
  const tagMeasure = makeMeasure('tag', 11.5, '600', FONT_SANS);
  const codeMeasure = makeMeasure('code', codeFontSize, '400', FONT_MONO);

  const sourceMarkdown = typeof obj.content === 'string' ? obj.content : '';
  const primaryCode = selectPrimaryCodeBlock(sourceMarkdown);
  const hasCodeBlock = Boolean(primaryCode);

  let effectiveLayout = requestedLayout;
  let fallbackReason = '';
  if (requestedLayout === 'code' && !hasCodeBlock) {
    effectiveLayout = 'summary';
    fallbackReason = '当前笔记未包含代码块，已自动降级为摘要卡片版式';
  }

  const kicker = effectiveLayout === 'code' ? 'BLACKNOTE / CODE POSTER' : 'BLACKNOTE / SUMMARY CARD';
  const rawTitle = String(obj.title ?? '').trim() || '未命名笔记';
  const titleLines = wrapMixedText(rawTitle, innerWidth, titleMeasure, {
    fontSize: titleFontSize,
    maxLines: 3,
  });

  const authorRaw = String(obj.authorUsername ?? obj.author ?? 'anonymous').trim() || 'anonymous';
  const authorLabel = authorRaw.startsWith('@') ? authorRaw : `@${authorRaw}`;
  const stats = countNoteStats(obj);
  const statsLabel = stats.statsLabel;
  const dateLabel = formatCardDate(obj.createdAt || obj.updatedAt);

  const rawTags = Array.isArray(obj.tags) ? obj.tags : [];
  const tags = [];
  for (let i = 0; i < rawTags.length && tags.length < 4; i += 1) {
    const cleaned = String(rawTags[i] ?? '').trim();
    if (!cleaned) continue;
    tags.push(truncateSingleLine(cleaned, Math.min(180, innerWidth - 24), tagMeasure));
  }

  // Vertical cursor calculations (top-down, deterministic, zero overlap).
  let y = padY;
  const kickerY = y;
  y += 26; // kicker line + breathing room

  const titleY = y;
  y += Math.max(1, titleLines.length) * titleLineHeight + 16;

  const metaY = y;
  y += metaLineHeight + (tags.length > 0 ? 14 : 20);

  let tagsY = y;
  const tagChips = [];
  const tagHeight = 24;
  if (tags.length > 0) {
    let tx = padX;
    let ty = tagsY;
    for (let i = 0; i < tags.length; i += 1) {
      const label = tags[i];
      const chipWidth = Math.ceil(tagMeasure(label) + 18);
      if (tx + chipWidth > padX + innerWidth && tx > padX) {
        tx = padX;
        ty += tagHeight + 8;
      }
      tagChips.push({ text: label, x: tx, y: ty, width: chipWidth, height: tagHeight });
      tx += chipWidth + 8;
    }
    y = ty + tagHeight + 22;
  } else {
    tagsY = y;
  }

  const topDividerY = y;
  y += 26;

  const footerHeight = 46;
  const bottomSectionReserve = footerHeight + padY;
  const availableContentHeight = Math.max(100, maxLogicalHeight - y - bottomSectionReserve);

  let bodyLines = [];
  let codeBlockSpec = null;
  let contentY = y;
  let contentHeight = 0;

  if (effectiveLayout === 'code' && primaryCode) {
    const allLines = primaryCode.code.split('\n');
    const allTokenLines = splitTokensByLine(primaryCode.code, primaryCode.lang);
    const noticeReserve = 24;
    const maxByHeight = Math.max(
      1,
      Math.floor((availableContentHeight - codeHeaderHeight - codePadY * 2 - noticeReserve) / codeLineHeight)
    );
    const lineLimit = Math.min(maxCodeLinesOpt, maxByHeight);
    const truncated = allLines.length > lineLimit;
    const visibleCount = truncated ? lineLimit : allLines.length;
    const omittedLines = truncated ? allLines.length - visibleCount : 0;
    const truncationNotice = truncated ? `... 已省略 ${omittedLines} 行` : '';

    const digits = Math.max(2, String(visibleCount).length);
    const lineNoWidth = Math.ceil(codeMeasure('0'.repeat(digits)) + 16);
    const codeTextMaxWidth = Math.max(80, innerWidth - codePadX * 2 - lineNoWidth - 6);

    const lines = [];
    for (let i = 0; i < visibleCount; i += 1) {
      const tokLine = allTokenLines[i] || [];
      const clipped = clipLineTokens(tokLine, codeTextMaxWidth, codeMeasure);
      lines.push({
        lineNo: i + 1,
        text: clipped.text,
        tokens: clipped.tokens,
      });
    }

    const langLabel = primaryCode.canonicalLang
      ? primaryCode.canonicalLang.toUpperCase()
      : (primaryCode.lang ? primaryCode.lang.toUpperCase() : 'CODE');

    const boxHeight =
      codeHeaderHeight +
      codePadY * 2 +
      visibleCount * codeLineHeight +
      (truncated ? 22 : 0);

    codeBlockSpec = {
      lang: primaryCode.lang,
      canonicalLang: primaryCode.canonicalLang,
      langLabel,
      totalLines: allLines.length,
      visibleLines: visibleCount,
      lineNoWidth,
      codeTextMaxWidth,
      headerHeight: codeHeaderHeight,
      padX: codePadX,
      padY: codePadY,
      lineHeight: codeLineHeight,
      x: padX,
      y: contentY,
      width: innerWidth,
      height: boxHeight,
      lines,
      truncated,
      omittedLines,
      truncationNotice,
    };
    contentHeight = boxHeight;
  } else {
    const summaryText = extractCardSummary(obj, 420);
    const maxBodyLines = Math.max(1, Math.floor(availableContentHeight / bodyLineHeight));
    bodyLines = summaryText
      ? wrapMixedText(summaryText, innerWidth, bodyMeasure, {
          fontSize: bodyFontSize,
          maxLines: maxBodyLines,
        })
      : [];
    contentHeight = Math.max(bodyLineHeight * 2, bodyLines.length * bodyLineHeight);
  }

  const naturalHeight = contentY + contentHeight + 28 + footerHeight + padY;
  const logicalHeight = Math.min(maxLogicalHeight, Math.max(minLogicalHeight, Math.ceil(naturalHeight)));
  const footerDividerY = logicalHeight - padY - footerHeight;
  const footerY = footerDividerY + 26;

  return {
    layout: requestedLayout,
    effectiveLayout,
    fallbackReason,
    hasCodeBlock,
    theme,
    palette,
    logicalWidth,
    logicalHeight,
    dpr,
    pixelWidth: Math.round(logicalWidth * dpr),
    pixelHeight: Math.round(logicalHeight * dpr),
    padX,
    padY,
    innerWidth,
    kicker,
    kickerY,
    titleLines,
    titleFontSize,
    titleLineHeight,
    titleY,
    authorLabel,
    statsLabel,
    dateLabel,
    metaFontSize,
    metaY,
    tags,
    tagChips,
    tagsY,
    topDividerY,
    contentY,
    bodyLines,
    bodyFontSize,
    bodyLineHeight,
    codeFontSize,
    codeBlock: codeBlockSpec,
    footerDividerY,
    footerY,
    footerBrand: 'BLACKNOTE',
    footerSub: '极简 · 黑白 · 技术笔记',
  };
}

function drawRoundedRectPath(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function getTokenStyle(type, palette) {
  switch (type) {
    case 'keyword':
      return { color: palette.tokKeyword, weight: '700', italic: false };
    case 'type':
      return { color: palette.tokType, weight: '600', italic: false };
    case 'string':
      return { color: palette.tokString, weight: '400', italic: false };
    case 'number':
      return { color: palette.tokNumber, weight: '400', italic: false };
    case 'comment':
      return { color: palette.tokComment, weight: '400', italic: true };
    case 'operator':
      return { color: palette.tokOperator, weight: '400', italic: false };
    case 'punct':
      return { color: palette.tokPunct, weight: '400', italic: false };
    case 'attr':
      return { color: palette.tokAttr, weight: '400', italic: false };
    default:
      return { color: palette.codeText, weight: '400', italic: false };
  }
}

function buildFontString(size, weight = '400', family = FONT_SANS, italic = false) {
  return `${italic ? 'italic ' : ''}${weight} ${size}px ${family}`;
}

/**
 * Render a minimalist high-contrast B&W knowledge card or code poster onto a 2D canvas at 2× DPI.
 */
export function renderCardToCanvas(canvas, note, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    throw new Error('缺少有效的 Canvas 元素');
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化 2D 绘图上下文');
  }

  const measureText = typeof ctx.measureText === 'function'
    ? (text, meta = {}) => {
        ctx.font = buildFontString(meta.fontSize || 15, meta.weight || '400', meta.family || FONT_SANS);
        const measured = ctx.measureText(text);
        if (measured && Number.isFinite(measured.width)) return measured.width;
        return createDefaultMeasureFn(meta.fontSize || 15)(text);
      }
    : undefined;

  const spec = layoutCardSpec(note, { ...options, measureText });
  const { palette } = spec;

  canvas.width = spec.pixelWidth;
  canvas.height = spec.pixelHeight;
  if (typeof ctx.setTransform === 'function') {
    ctx.setTransform(spec.dpr, 0, 0, spec.dpr, 0, 0);
  } else if (typeof ctx.scale === 'function') {
    ctx.scale(spec.dpr, spec.dpr);
  }

  // Background fill + crisp editorial frame
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, spec.logicalWidth, spec.logicalHeight);

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(16.5, 16.5, spec.logicalWidth - 33, spec.logicalHeight - 33);

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // Kicker
  ctx.font = buildFontString(11, '600', FONT_MONO);
  ctx.fillStyle = palette.muted;
  ctx.fillText(spec.kicker, spec.padX, spec.kickerY);

  // Title lines
  ctx.font = buildFontString(spec.titleFontSize, '700', FONT_SANS);
  ctx.fillStyle = palette.title;
  for (let i = 0; i < spec.titleLines.length; i += 1) {
    ctx.fillText(spec.titleLines[i], spec.padX, spec.titleY + i * spec.titleLineHeight);
  }

  // Meta row (author · stats · date)
  const metaParts = [spec.authorLabel, spec.statsLabel];
  if (spec.dateLabel) metaParts.push(spec.dateLabel);
  const metaText = truncateSingleLine(
    metaParts.join(' · '),
    spec.innerWidth,
    measureText ? (s) => measureText(s, { fontSize: spec.metaFontSize, weight: '400', family: FONT_SANS }) : undefined
  );
  ctx.font = buildFontString(spec.metaFontSize, '400', FONT_SANS);
  ctx.fillStyle = palette.muted;
  ctx.fillText(metaText, spec.padX, spec.metaY);

  // Tag chips
  if (spec.tagChips.length > 0) {
    ctx.font = buildFontString(11.5, '600', FONT_SANS);
    for (let i = 0; i < spec.tagChips.length; i += 1) {
      const chip = spec.tagChips[i];
      drawRoundedRectPath(ctx, chip.x, chip.y, chip.width, chip.height, 4);
      ctx.fillStyle = palette.tagBg;
      ctx.fill();
      ctx.strokeStyle = palette.tagBorder;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = palette.tagText;
      ctx.fillText(chip.text, chip.x + 9, chip.y + 6);
    }
  }

  // Top divider
  ctx.strokeStyle = palette.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(spec.padX, spec.topDividerY);
  ctx.lineTo(spec.padX + spec.innerWidth, spec.topDividerY);
  ctx.stroke();

  // Body content OR Code window
  if (spec.effectiveLayout === 'code' && spec.codeBlock) {
    const cb = spec.codeBlock;
    // Outer code window frame
    drawRoundedRectPath(ctx, cb.x, cb.y, cb.width, cb.height, 8);
    ctx.fillStyle = palette.codeBg;
    ctx.fill();
    ctx.strokeStyle = palette.codeBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Header bar background
    ctx.save();
    drawRoundedRectPath(ctx, cb.x, cb.y, cb.width, cb.height, 8);
    ctx.clip();
    ctx.fillStyle = palette.codeHeaderBg;
    ctx.fillRect(cb.x, cb.y, cb.width, cb.headerHeight);
    ctx.restore();

    // Monochrome window dots
    const dotY = cb.y + cb.headerHeight / 2;
    const dotColors = ['#525252', '#737373', '#A3A3A3'];
    for (let d = 0; d < 3; d += 1) {
      ctx.beginPath();
      ctx.arc(cb.x + cb.padX + d * 14, dotY, 4, 0, Math.PI * 2);
      ctx.fillStyle = dotColors[d];
      ctx.fill();
    }

    // Header lang label & line count
    ctx.font = buildFontString(11, '600', FONT_MONO);
    ctx.fillStyle = palette.codeLang;
    ctx.fillText(cb.langLabel, cb.x + cb.padX + 52, cb.y + 13);

    ctx.textAlign = 'right';
    ctx.font = buildFontString(11, '400', FONT_MONO);
    ctx.fillStyle = palette.codeLineNo;
    ctx.fillText(`${cb.totalLines} 行`, cb.x + cb.width - cb.padX, cb.y + 13);
    ctx.textAlign = 'left';

    // Header divider
    ctx.strokeStyle = palette.codeDivider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cb.x, cb.y + cb.headerHeight + 0.5);
    ctx.lineTo(cb.x + cb.width, cb.y + cb.headerHeight + 0.5);
    ctx.stroke();

    // Code lines with gutter + syntax-tokenized grayscale text
    const codeStartY = cb.y + cb.headerHeight + cb.padY;
    const codeTextStartX = cb.x + cb.padX + cb.lineNoWidth;

    for (let i = 0; i < cb.lines.length; i += 1) {
      const line = cb.lines[i];
      const lineY = codeStartY + i * cb.lineHeight;

      // Line number
      ctx.font = buildFontString(spec.codeFontSize, '400', FONT_MONO);
      ctx.fillStyle = palette.codeLineNo;
      ctx.textAlign = 'right';
      ctx.fillText(String(line.lineNo), cb.x + cb.padX + cb.lineNoWidth - 14, lineY);
      ctx.textAlign = 'left';

      // Syntax-highlighted tokens
      let cursorX = codeTextStartX;
      for (let t = 0; t < line.tokens.length; t += 1) {
        const tok = line.tokens[t];
        const style = getTokenStyle(tok.type, palette);
        ctx.font = buildFontString(spec.codeFontSize, style.weight, FONT_MONO, style.italic);
        ctx.fillStyle = style.color;
        ctx.fillText(tok.value, cursorX, lineY);
        if (typeof ctx.measureText === 'function') {
          const m = ctx.measureText(tok.value);
          cursorX += m && Number.isFinite(m.width) ? m.width : createDefaultMeasureFn(spec.codeFontSize)(tok.value);
        } else {
          cursorX += createDefaultMeasureFn(spec.codeFontSize)(tok.value);
        }
      }
    }

    if (cb.truncated && cb.truncationNotice) {
      ctx.font = buildFontString(11.5, '400', FONT_MONO, true);
      ctx.fillStyle = palette.codeLineNo;
      ctx.fillText(cb.truncationNotice, codeTextStartX, codeStartY + cb.lines.length * cb.lineHeight + 4);
    }
  } else {
    ctx.font = buildFontString(spec.bodyFontSize, '400', FONT_SANS);
    ctx.fillStyle = palette.body;
    for (let i = 0; i < spec.bodyLines.length; i += 1) {
      if (!spec.bodyLines[i]) continue;
      ctx.fillText(spec.bodyLines[i], spec.padX, spec.contentY + i * spec.bodyLineHeight);
    }
  }

  // Bottom divider
  ctx.strokeStyle = palette.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(spec.padX, spec.footerDividerY);
  ctx.lineTo(spec.padX + spec.innerWidth, spec.footerDividerY);
  ctx.stroke();

  // Footer wordmark & subtitle
  ctx.font = buildFontString(15, '700', FONT_SANS);
  ctx.fillStyle = palette.brand;
  ctx.fillText(spec.footerBrand, spec.padX, spec.footerY);

  ctx.textAlign = 'right';
  ctx.font = buildFontString(11.5, '400', FONT_SANS);
  ctx.fillStyle = palette.muted;
  ctx.fillText(spec.footerSub, spec.padX + spec.innerWidth, spec.footerY + 2);
  ctx.textAlign = 'left';

  return {
    spec,
    filename: sanitizeExportFilename(note?.title, spec.effectiveLayout),
  };
}

function decodeDataUrlToBytes(dataUrl) {
  const str = String(dataUrl ?? '');
  const commaIdx = str.indexOf(',');
  if (commaIdx === -1 || !str.slice(0, commaIdx).startsWith('data:image/png;base64')) {
    throw new Error('Canvas 生成的 Data URL 不是有效的 PNG 格式');
  }
  const base64 = str.slice(commaIdx + 1);
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  throw new Error('当前环境缺少 Base64 解码能力');
}

/**
 * Convert a canvas to a validated image/png Blob.
 * Prefers canvas.toBlob, falls back to canvas.toDataURL('image/png'), and strictly validates PNG bytes.
 */
export async function canvasToPngBlob(canvas) {
  if (!canvas) {
    throw new Error('缺少有效的 Canvas 元素');
  }

  let blob = null;
  let fallbackBytes = null;

  if (typeof canvas.toBlob === 'function') {
    blob = await new Promise((resolve, reject) => {
      try {
        canvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error('Canvas 导出 PNG 失败'));
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    });
  } else if (typeof canvas.toDataURL === 'function') {
    const dataUrl = canvas.toDataURL('image/png');
    fallbackBytes = decodeDataUrlToBytes(dataUrl);
    if (typeof Blob === 'function') {
      blob = new Blob([fallbackBytes], { type: 'image/png' });
    }
  } else {
    throw new Error('当前环境不支持 Canvas PNG 导出');
  }

  if (!blob) {
    throw new Error('无法生成 PNG Blob');
  }

  let bytes;
  if (typeof blob.arrayBuffer === 'function') {
    const buffer = await blob.arrayBuffer();
    bytes = new Uint8Array(buffer);
  } else if (fallbackBytes) {
    bytes = fallbackBytes;
  } else {
    throw new Error('无法读取 PNG 字节数据');
  }

  const check = isValidPngBytes(bytes);
  if (!check.valid) {
    throw new Error(`导出的 PNG 无效：${check.reason}`);
  }

  return {
    blob,
    bytes,
    width: check.width,
    height: check.height,
  };
}

/**
 * Copy a PNG Blob to the clipboard with structured status results.
 */
export async function copyPngBlobToClipboard(blob, options = {}) {
  const clipboard =
    options.clipboard !== undefined
      ? options.clipboard
      : (typeof globalThis.navigator !== 'undefined' ? globalThis.navigator?.clipboard : undefined);
  const ClipboardItemCtor =
    options.ClipboardItemCtor !== undefined
      ? options.ClipboardItemCtor
      : globalThis.ClipboardItem;

  if (
    !clipboard ||
    typeof clipboard.write !== 'function' ||
    typeof ClipboardItemCtor !== 'function'
  ) {
    return {
      ok: false,
      status: 'unsupported',
      message: '当前环境不支持复制图片，请点击「下载 PNG」保存',
    };
  }

  if (!blob) {
    return {
      ok: false,
      status: 'failed',
      message: '复制图片失败，请检查剪贴板权限或改用「下载 PNG」',
    };
  }

  try {
    const item = new ClipboardItemCtor({ 'image/png': blob });
    await clipboard.write([item]);
    return {
      ok: true,
      status: 'copied',
      message: '已复制图片到剪贴板',
    };
  } catch {
    return {
      ok: false,
      status: 'failed',
      message: '复制图片失败，请检查剪贴板权限或改用「下载 PNG」',
    };
  }
}
