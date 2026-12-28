import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveDbPath } from './db.js';

export const MAX_IMAGES_PER_NOTE = 9;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_DIMENSION = 20000;
export const MAX_MULTIPART_BYTES = MAX_IMAGES_PER_NOTE * MAX_IMAGE_BYTES + 256 * 1024;

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_UPLOAD_FILENAME_RE = /^[A-Za-z0-9._-]+$/;
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%00/i;

const ERR_INVALID_TYPE = '仅支持 PNG、JPG、WebP 或 GIF 图片文件';
const ERR_MISMATCH = '图片格式与文件内容不匹配，请上传真实的 PNG、JPG、WebP 或 GIF 图片';
const ERR_TOO_LARGE = '单张图片大小不能超过 5MB';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function normalizeDeclaredMime(declaredMime) {
  const base = String(declaredMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'image/jpg') return 'image/jpeg';
  return base;
}

function extractSafeBasename(rawFilename) {
  const str = String(rawFilename || '').trim();
  if (!str) return '';
  const parts = str.split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

function isValidDimensions(width, height) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_DIMENSION &&
    height <= MAX_DIMENSION
  );
}

function inspectPng(buffer) {
  if (buffer.length < 24) return null;
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

  const firstLen = buffer.readUInt32BE(8);
  if (firstLen !== 13) return null;
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!isValidDimensions(width, height)) return null;

  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;
  while (offset + 12 <= buffer.length) {
    const chunkLen = buffer.readUInt32BE(offset);
    if (chunkLen > 0x7fffffff) return null;
    const typeBuf = buffer.subarray(offset + 4, offset + 8);
    for (let i = 0; i < 4; i += 1) {
      const b = typeBuf[i];
      if (!((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a))) return null;
    }
    const type = typeBuf.toString('ascii');
    const next = offset + 12 + chunkLen;
    if (next > buffer.length) return null;

    if (type === 'IHDR') {
      if (offset !== 8 || chunkLen !== 13) return null;
      sawIhdr = true;
    } else if (type === 'IEND') {
      if (chunkLen !== 0) return null;
      sawIend = true;
      break;
    }
    offset = next;
  }

  if (!sawIhdr || !sawIend) return null;
  return { mimeType: 'image/png', width, height };
}

function inspectJpeg(buffer) {
  if (buffer.length < 4) return null;
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) return null;

  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) return null;

    const marker = buffer[offset];
    offset += 1;

    if (marker === 0xd9) return null; // EOI before SOF
    if (marker === 0xda) return null; // SOS before SOF
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > buffer.length) return null;
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.length) return null;

    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      if (segLen < 7) return null;
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      if (!isValidDimensions(width, height)) return null;
      return { mimeType: 'image/jpeg', width, height };
    }

    offset += segLen;
  }

  return null;
}

function inspectGif(buffer) {
  if (buffer.length < 10) return null;
  const header = buffer.toString('ascii', 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return null;

  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  if (!isValidDimensions(width, height)) return null;
  return { mimeType: 'image/gif', width, height };
}

function inspectWebp(buffer) {
  if (buffer.length < 30) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buffer.toString('ascii', 8, 12) !== 'WEBP') return null;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const fourcc = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (dataStart + chunkSize > buffer.length) return null;

    if (fourcc === 'VP8X') {
      if (chunkSize < 10 || dataStart + 10 > buffer.length) return null;
      const width = 1 + buffer.readUIntLE(dataStart + 4, 3);
      const height = 1 + buffer.readUIntLE(dataStart + 7, 3);
      if (!isValidDimensions(width, height)) return null;
      return { mimeType: 'image/webp', width, height };
    }

    if (fourcc === 'VP8 ') {
      if (chunkSize < 10 || dataStart + 10 > buffer.length) return null;
      if (
        buffer[dataStart + 3] !== 0x9d ||
        buffer[dataStart + 4] !== 0x01 ||
        buffer[dataStart + 5] !== 0x2a
      ) {
        return null;
      }
      const width = buffer.readUInt16LE(dataStart + 6) & 0x3fff;
      const height = buffer.readUInt16LE(dataStart + 8) & 0x3fff;
      if (!isValidDimensions(width, height)) return null;
      return { mimeType: 'image/webp', width, height };
    }

    if (fourcc === 'VP8L') {
      if (chunkSize < 5 || dataStart + 5 > buffer.length) return null;
      if (buffer[dataStart] !== 0x2f) return null;
      const bits = buffer.readUInt32LE(dataStart + 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (!isValidDimensions(width, height)) return null;
      return { mimeType: 'image/webp', width, height };
    }

    offset = dataStart + chunkSize + (chunkSize & 1);
  }

  return null;
}

function detectImageFormat(buffer) {
  return (
    inspectPng(buffer) ||
    inspectJpeg(buffer) ||
    inspectGif(buffer) ||
    inspectWebp(buffer)
  );
}

export function resolveUploadsDir(dbPath, uploadsDir) {
  if (uploadsDir) return path.resolve(uploadsDir);
  if (process.env.BLACKNOTE_UPLOADS_DIR) {
    return path.resolve(process.env.BLACKNOTE_UPLOADS_DIR);
  }
  return path.join(path.dirname(resolveDbPath(dbPath)), 'uploads');
}

export function ensureUploadsDir(dir) {
  const resolved = path.resolve(dir);
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function validateAndInspectImage(buffer, { declaredMime, originalFilename } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, status: 400, error: '图片文件为空' };
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: ERR_TOO_LARGE };
  }

  const normalizedMime = normalizeDeclaredMime(declaredMime);
  if (!normalizedMime || !Object.prototype.hasOwnProperty.call(MIME_TO_EXT, normalizedMime)) {
    return { ok: false, status: 400, error: ERR_INVALID_TYPE };
  }

  const baseName = extractSafeBasename(originalFilename);
  const ext = path.extname(baseName).toLowerCase();
  if (ext) {
    const extMime = EXT_TO_MIME[ext];
    if (!extMime) {
      return { ok: false, status: 400, error: ERR_INVALID_TYPE };
    }
    if (extMime !== normalizedMime) {
      return { ok: false, status: 400, error: ERR_MISMATCH };
    }
  }

  const detected = detectImageFormat(buffer);
  if (!detected || detected.mimeType !== normalizedMime) {
    return { ok: false, status: 400, error: ERR_MISMATCH };
  }

  return {
    ok: true,
    mimeType: detected.mimeType,
    ext: MIME_TO_EXT[detected.mimeType],
    width: detected.width,
    height: detected.height,
    size: buffer.length,
  };
}

function parseBoundary(contentType) {
  if (typeof contentType !== 'string') return null;
  if (!/^multipart\/form-data\b/i.test(contentType.trim())) return null;
  const match = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!match) return null;
  const boundary = (match[1] ?? match[2] ?? '').trim();
  if (!boundary || boundary.length > 200 || /[\r\n]/.test(boundary)) return null;
  return boundary;
}

function parsePartHeaders(rawHeader) {
  const headers = {};
  const lines = rawHeader.split(/\r?\n/);
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    headers[key] = val;
  }
  return headers;
}

function decodeRfc5987Value(raw) {
  const match = /^([^']*)'[^']*'(.*)$/.exec(raw);
  if (!match) return '';
  try {
    return decodeURIComponent(match[2]);
  } catch {
    return '';
  }
}

function parseContentDisposition(value) {
  if (typeof value !== 'string' || !/^form-data\b/i.test(value.trim())) {
    return null;
  }
  const params = {};
  const re = /;\s*([A-Za-z0-9!#$&^_.+-]+\*?)=(?:"((?:\\.|[^"\\])*)"|([^;\s]*))/g;
  let match;
  while ((match = re.exec(value)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3];
    params[key] = val;
  }

  let hasFilename = false;
  let originalFilename = '';
  if (Object.prototype.hasOwnProperty.call(params, 'filename*')) {
    hasFilename = true;
    originalFilename = decodeRfc5987Value(params['filename*']);
  } else if (Object.prototype.hasOwnProperty.call(params, 'filename')) {
    hasFilename = true;
    originalFilename = params.filename;
  }

  return {
    fieldName: params.name || '',
    hasFilename,
    originalFilename,
  };
}

function isBoundaryTrailer(body, afterDelimiter) {
  let idx = afterDelimiter;
  while (idx < body.length && (body[idx] === 0x20 || body[idx] === 0x09)) idx += 1;
  if (idx >= body.length) return true;
  if (body[idx] === 0x2d && body[idx + 1] === 0x2d) return true;
  if (body[idx] === 0x0d && body[idx + 1] === 0x0a) return true;
  if (body[idx] === 0x0a) return true;
  return false;
}

function findNextBoundary(body, startOffset, delimiterBuf) {
  const crlfDelim = Buffer.concat([Buffer.from('\r\n'), delimiterBuf]);
  const lfDelim = Buffer.concat([Buffer.from('\n'), delimiterBuf]);

  // Handle empty part body immediately followed by boundary delimiter
  if (
    body.subarray(startOffset, startOffset + delimiterBuf.length).equals(delimiterBuf) &&
    isBoundaryTrailer(body, startOffset + delimiterBuf.length)
  ) {
    return { bodyEnd: startOffset, delimStart: startOffset };
  }

  let searchFrom = startOffset;
  while (searchFrom < body.length) {
    const idxCrlf = body.indexOf(crlfDelim, searchFrom);
    const idxLf = body.indexOf(lfDelim, searchFrom);

    let candidate = -1;
    let prefixLen = 0;
    if (idxCrlf !== -1 && (idxLf === -1 || idxCrlf <= idxLf)) {
      candidate = idxCrlf;
      prefixLen = 2;
    } else if (idxLf !== -1) {
      candidate = idxLf;
      prefixLen = 1;
    } else {
      return null;
    }

    const delimStart = candidate + prefixLen;
    if (isBoundaryTrailer(body, delimStart + delimiterBuf.length)) {
      return { bodyEnd: candidate, delimStart };
    }
    searchFrom = delimStart;
  }

  return null;
}

function readRequestBuffer(req, maxBytes) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        resolve({ ok: false, status: 413, error: '上传内容过大，单张图片不能超过 5MB' });
        return;
      }
      resolve({ ok: true, buffer: Buffer.concat(chunks) });
    });

    req.on('error', () => {
      resolve({ ok: false, status: 400, error: '读取上传数据失败' });
    });
  });
}

export async function parseMultipartImages(req) {
  const boundary = parseBoundary(req.headers['content-type']);
  if (!boundary) {
    req.resume();
    return {
      ok: false,
      status: 400,
      error: '请使用表单上传图片文件（multipart/form-data）',
    };
  }

  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_BYTES) {
    req.resume();
    return {
      ok: false,
      status: 413,
      error: '上传内容过大，单张图片不能超过 5MB',
    };
  }

  const raw = await readRequestBuffer(req, MAX_MULTIPART_BYTES);
  if (!raw.ok) return raw;

  const body = raw.buffer;
  const delimiterBuf = Buffer.from(`--${boundary}`, 'latin1');
  let cursor = body.indexOf(delimiterBuf);
  if (cursor === -1) {
    return { ok: false, status: 400, error: '请选择至少 1 张图片' };
  }

  const files = [];
  while (cursor !== -1) {
    let pos = cursor + delimiterBuf.length;
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break;

    while (pos < body.length && (body[pos] === 0x20 || body[pos] === 0x09)) pos += 1;
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) {
      pos += 2;
    } else if (body[pos] === 0x0a) {
      pos += 1;
    } else {
      return { ok: false, status: 400, error: '上传表单格式无效' };
    }

    const crlfEnd = body.indexOf(Buffer.from('\r\n\r\n'), pos);
    const lfEnd = body.indexOf(Buffer.from('\n\n'), pos);
    let headerEnd = -1;
    let sepLen = 0;
    if (crlfEnd !== -1 && (lfEnd === -1 || crlfEnd < lfEnd)) {
      headerEnd = crlfEnd;
      sepLen = 4;
    } else if (lfEnd !== -1) {
      headerEnd = lfEnd;
      sepLen = 2;
    } else {
      return { ok: false, status: 400, error: '上传表单格式无效' };
    }

    const rawHeader = body.subarray(pos, headerEnd).toString('utf8');
    const bodyStart = headerEnd + sepLen;
    const next = findNextBoundary(body, bodyStart, delimiterBuf);
    if (!next) {
      return { ok: false, status: 400, error: '上传表单格式无效' };
    }

    const headers = parsePartHeaders(rawHeader);
    const disposition = parseContentDisposition(headers['content-disposition']);
    if (disposition && disposition.hasFilename) {
      const partBuffer = body.subarray(bodyStart, next.bodyEnd);
      if (partBuffer.length > MAX_IMAGE_BYTES) {
        return { ok: false, status: 413, error: ERR_TOO_LARGE };
      }
      files.push({
        fieldName: disposition.fieldName,
        originalFilename: extractSafeBasename(disposition.originalFilename),
        declaredMime: headers['content-type'] || '',
        buffer: Buffer.from(partBuffer),
      });
    }

    cursor = next.delimStart;
  }

  if (files.length === 0) {
    return { ok: false, status: 400, error: '请选择至少 1 张图片' };
  }
  if (files.length > MAX_IMAGES_PER_NOTE) {
    return { ok: false, status: 400, error: `单次最多上传 ${MAX_IMAGES_PER_NOTE} 张图片` };
  }

  return { ok: true, files };
}

function clampByte(value) {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value | 0;
}

function renderEditorialPixel(u, v, x, y, width, height, pattern) {
  const border = x < 2 || y < 2 || x >= width - 2 || y >= height - 2;
  if (border) return 18;

  const gridMajor = x % 64 === 0 || y % 64 === 0;
  const gridMinor = x % 16 === 0 || y % 16 === 0;

  if (pattern === 0) {
    // Editorial grid + bold offset monolith + accent square
    let p = 246;
    if (gridMinor) p = 236;
    if (gridMajor) p = 212;
    if (u >= 0.16 && u <= 0.62 && v >= 0.14 && v <= 0.84) p = 18;
    if (u >= 0.24 && u <= 0.54 && v >= 0.22 && v <= 0.28) p = 242;
    if (u >= 0.68 && u <= 0.86 && v >= 0.14 && v <= 0.30) p = 88;
    if (u >= 0.68 && u <= 0.86 && v >= 0.34 && v <= 0.355) p = 24;
    if (u >= 0.68 && u <= 0.86 && v >= 0.68 && v <= 0.84) p = 245;
    if (
      u >= 0.68 &&
      u <= 0.86 &&
      v >= 0.68 &&
      v <= 0.84 &&
      (Math.abs(u - 0.68) < 0.008 ||
        Math.abs(u - 0.86) < 0.008 ||
        Math.abs(v - 0.68) < 0.008 ||
        Math.abs(v - 0.84) < 0.008)
    ) {
      p = 18;
    }
    if (Math.abs((u - 0.16) - (v - 0.52) * 0.65) < 0.006 && u >= 0.16 && u <= 0.62) p = 246;
    return p;
  }

  if (pattern === 1) {
    // Diagonal editorial bands + negative-space frame
    const diag = u * 0.85 + v * 1.15;
    const band = Math.floor(diag * 7.5);
    let p = band % 2 === 0 ? 24 : 244;
    if (band % 4 === 1) p = 216;
    if (u >= 0.14 && u <= 0.86 && v >= 0.20 && v <= 0.80) {
      const innerBorder = u < 0.155 || u > 0.845 || v < 0.215 || v > 0.785;
      if (innerBorder) return 16;
      p = 248;
      if (u >= 0.24 && u <= 0.76 && v >= 0.44 && v <= 0.56) p = 20;
      if (u >= 0.24 && u <= 0.52 && v >= 0.30 && v <= 0.36) p = 96;
      if (u >= 0.24 && u <= 0.68 && v >= 0.64 && v <= 0.66) p = 44;
    }
    return p;
  }

  if (pattern === 2) {
    // Concentric geometric rings off-axis + thin crosshairs
    const dx = u - 0.38;
    const dy = (v - 0.52) * (height / width);
    const r = Math.hypot(dx, dy);
    let p = 247;
    if (gridMajor) p = 232;
    const ring = Math.floor(r * 13);
    if (r >= 0.12 && r <= 0.78 && ring % 2 === 0) p = r < 0.38 ? 22 : 120;
    if (r < 0.12) p = 18;
    if (Math.abs(u - 0.38) < 0.004 || Math.abs(v - 0.52) < 0.004) p = 247;
    if (u >= 0.66 && u <= 0.90 && v >= 0.10 && v <= 0.16) p = 20;
    if (u >= 0.66 && u <= 0.90 && v >= 0.82 && v <= 0.90) p = 178;
    return p;
  }

  if (pattern === 3) {
    // Minimalist matrix bars (vertical columns on baseline grid)
    let p = 246;
    if (y % 48 === 0) p = 224;
    const cols = 7;
    const margin = 0.1;
    const inner = 1 - margin * 2;
    if (u >= margin && u <= 1 - margin && v >= 0.14 && v <= 0.86) {
      const cell = ((u - margin) / inner) * cols;
      const idx = Math.floor(cell);
      const frac = cell - idx;
      const heights = [0.28, 0.56, 0.82, 0.44, 0.92, 0.64, 0.36];
      const barH = heights[idx % heights.length];
      const barTop = 0.86 - barH * 0.72;
      if (frac > 0.14 && frac < 0.86 && v >= barTop) {
        p = idx % 3 === 0 ? 18 : idx % 3 === 1 ? 82 : 156;
      }
    }
    if (Math.abs(v - 0.86) < 0.006 && u >= margin && u <= 1 - margin) p = 16;
    if (u >= 0.1 && u <= 0.38 && v >= 0.1 && v <= 0.118) p = 20;
    return p;
  }

  if (pattern === 4) {
    // Asymmetric landscape split — ink left with cutouts, paper right with wireframes
    if (u < 0.46) {
      let p = 20;
      const r1 = Math.hypot((u - 0.23) * (width / height), v - 0.5);
      if (r1 < 0.28 && r1 > 0.16) p = 244;
      if (r1 <= 0.09) p = 148;
      if (u >= 0.05 && u <= 0.12 && v >= 0.10 && v <= 0.14) p = 240;
      return p;
    }
    let p = 246;
    if (gridMinor) p = 236;
    const boxes = [
      [0.54, 0.16, 0.90, 0.44, 24],
      [0.54, 0.52, 0.70, 0.84, 168],
      [0.74, 0.52, 0.90, 0.84, 72],
    ];
    for (const [x0, y0, x1, y1, shade] of boxes) {
      if (u >= x0 && u <= x1 && v >= y0 && v <= y1) {
        if (shade === 24) {
          p = 24;
          if (u >= 0.58 && u <= 0.82 && v >= 0.26 && v <= 0.32) p = 244;
        } else {
          p = shade;
        }
      }
    }
    return p;
  }

  if (pattern === 5) {
    // Nested editorial frames with stepped tonal blocks
    let p = 246;
    if (u >= 0.08 && u <= 0.92 && v >= 0.08 && v <= 0.92) p = 228;
    if (u >= 0.14 && u <= 0.86 && v >= 0.14 && v <= 0.86) p = 20;
    if (u >= 0.20 && u <= 0.80 && v >= 0.20 && v <= 0.80) p = 246;
    if (u >= 0.26 && u <= 0.60 && v >= 0.26 && v <= 0.58) p = 96;
    if (u >= 0.44 && u <= 0.74 && v >= 0.42 && v <= 0.74) p = 20;
    if (u >= 0.48 && u <= 0.70 && v >= 0.46 && v <= 0.52) p = 244;
    if (u >= 0.26 && u <= 0.40 && v >= 0.64 && v <= 0.74) p = 188;
    return p;
  }

  // pattern === 6: Rhythmic ruled horizontal lines intersecting two monochrome discs
  let p = 247;
  if (y % 18 < 3) p = 204;
  const d1 = Math.hypot((u - 0.36) * (width / height), v - 0.36);
  const d2 = Math.hypot((u - 0.64) * (width / height), v - 0.64);
  if (d1 < 0.23) p = 20;
  if (d2 < 0.23) p = 112;
  if (d1 < 0.23 && d2 < 0.23) p = 246;
  if (u >= 0.12 && u <= 0.88 && (Math.abs(v - 0.10) < 0.008 || Math.abs(v - 0.90) < 0.008)) {
    p = 18;
  }
  return p;
}

export function generateEditorialPng({ width, height, variant = 0 }) {
  const w = Math.max(16, Math.min(MAX_DIMENSION, Math.floor(width)));
  const h = Math.max(16, Math.min(MAX_DIMENSION, Math.floor(height)));
  const pattern = ((Math.floor(variant) % 7) + 7) % 7;

  const stride = w + 1;
  const raw = Buffer.allocUnsafe(stride * h);
  for (let y = 0; y < h; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // filter type None
    const v = y / (h - 1);
    for (let x = 0; x < w; x += 1) {
      const u = x / (w - 1);
      raw[rowOffset + 1 + x] = clampByte(renderEditorialPixel(u, v, x, y, w, h, pattern));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // color type: grayscale
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function safeUnlinkUpload(uploadsDir, filename) {
  if (typeof filename !== 'string' || !filename) return false;
  if (filename.startsWith('seed-')) return false;
  if (
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('..') ||
    filename.includes('\0')
  ) {
    return false;
  }
  const base = path.resolve(uploadsDir);
  const target = path.resolve(base, filename);
  if (!target.startsWith(`${base}${path.sep}`)) return false;

  try {
    fs.unlinkSync(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    console.error('[blacknote] failed to unlink upload:', err);
    return false;
  }
}

export function resolveSafeUploadPath(uploadsDir, rawPathname) {
  if (typeof rawPathname !== 'string' || !rawPathname.startsWith('/uploads/')) {
    return { ok: false, status: 400, error: '无效的图片地址' };
  }
  if (ENCODED_TRAVERSAL_RE.test(rawPathname)) {
    return { ok: false, status: 400, error: '无效的图片地址' };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return { ok: false, status: 400, error: '无效的图片地址' };
  }

  if (decoded.includes('\0') || !decoded.startsWith('/uploads/')) {
    return { ok: false, status: 400, error: '无效的图片地址' };
  }

  const filename = decoded.slice('/uploads/'.length);
  if (
    !filename ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('..') ||
    !SAFE_UPLOAD_FILENAME_RE.test(filename)
  ) {
    return { ok: false, status: 400, error: '无效的图片地址' };
  }

  const base = path.resolve(uploadsDir);
  const filePath = path.resolve(base, filename);
  if (!filePath.startsWith(`${base}${path.sep}`)) {
    return { ok: false, status: 403, error: '禁止访问' };
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, status: 404, error: '图片不存在' };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 404, error: '图片不存在' };
  }

  let realBase;
  let realFile;
  try {
    realBase = fs.realpathSync(base);
    realFile = fs.realpathSync(filePath);
  } catch {
    return { ok: false, status: 404, error: '图片不存在' };
  }
  if (!realFile.startsWith(`${realBase}${path.sep}`)) {
    return { ok: false, status: 403, error: '禁止访问' };
  }

  return { ok: true, filePath: realFile, filename };
}
