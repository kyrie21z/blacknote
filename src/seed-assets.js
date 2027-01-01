import zlib from 'node:zlib';

export const SUPPORTED_DIAGRAM_KINDS = Object.freeze([
  'architecture',
  'memory_layout',
  'benchmark_curve',
  'bar_comparison',
  'state_machine',
  'terminal_card',
  'algorithm_grid',
  'formula_card',
]);

const DEFAULT_WIDTH = 960;
const DEFAULT_HEIGHT = 560;
const MIN_DIM = 320;
const MAX_DIM = 1600;
const MAX_CACHE_ENTRIES = 256;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const THEMES = Object.freeze({
  light: Object.freeze({
    bg: 247, // #F7F7F5 paper white
    primary: 18, // #121212 ink
    secondary: 74, // #4A4A4A secondary ink
    muted: 120, // #787878 micro text
    hairline: 214, // #D6D6D2 hairline rule
    subtleFill: 235, // #EBEBE8 panel fill
    midFill: 204, // #CCCCC8 mid block fill
    inkFill: 18, // #121212 solid ink block
    inkText: 247, // text on inkFill
    inkSubText: 196, // secondary text on inkFill
    hatchBg: 239, // hatched block background
    hatchLine: 182, // hatched diagonal stripe
    barMuted: 108, // non-accent bar fill
    border: 22, // crisp 2px outer frame
    outerContrast: 214, // subtle inner/outer accent
  }),
  dark: Object.freeze({
    bg: 20, // #141414 deep ink
    primary: 242, // #F2F2F0 primary light ink
    secondary: 166, // #A6A6A6 secondary
    muted: 116, // #747474 micro text
    hairline: 54, // #363636 hairline rule
    subtleFill: 34, // #222222 panel fill
    midFill: 62, // #3E3E3E mid block fill
    inkFill: 242, // #F2F2F0 inverted solid block
    inkText: 20, // text on inkFill
    inkSubText: 74, // secondary text on inkFill
    hatchBg: 30, // hatched block background
    hatchLine: 82, // hatched diagonal stripe
    barMuted: 128, // non-accent bar fill
    border: 76, // crisp 2px frame visible on light and dark pages
    outerContrast: 54,
  }),
});

// ---------------------------------------------------------------------------
// PNG encoding (strict 8-bit grayscale, colorType = 0)
// ---------------------------------------------------------------------------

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

function encodeGrayscalePng(width, height, pixels) {
  const stride = width + 1;
  const raw = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOut = y * stride;
    raw[rowOut] = 0; // PNG filter type 0 (None)
    const rowIn = y * width;
    for (let x = 0; x < width; x += 1) {
      raw[rowOut + 1 + x] = pixels[rowIn + x];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth: 8
  ihdr[9] = 0; // color type: 0 (grayscale)
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method: standard
  ihdr[12] = 0; // interlace: none

  const idat = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Complete 5x7 ASCII bitmap font (printable ASCII 32..126)
// ---------------------------------------------------------------------------

const RAW_FONT_5X7 = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '"': ['.#.#.', '.#.#.', '.#.#.', '.....', '.....', '.....', '.....'],
  '#': ['.#.#.', '#####', '.#.#.', '.#.#.', '#####', '.#.#.', '.....'],
  '$': ['..#..', '.####', '#.#..', '.###.', '..#.#', '####.', '..#..'],
  '%': ['##..#', '##.#.', '..#..', '.#...', '#.##.', '.##..', '.....'],
  '&': ['.##..', '#..#.', '.##..', '#.#.#', '#..#.', '#..#.', '.##.#'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  '*': ['.....', '..#..', '#.#.#', '.###.', '#.#.#', '..#..', '.....'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  ',': ['.....', '.....', '.....', '.....', '..##.', '..#..', '.#...'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  '/': ['....#', '...#.', '...#.', '..#..', '.#...', '.#...', '#....'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  '3': ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  ':': ['.....', '..#..', '..#..', '.....', '..#..', '..#..', '.....'],
  ';': ['.....', '..#..', '..#..', '.....', '..#..', '..#..', '.#...'],
  '<': ['...#.', '..#..', '.#...', '#....', '.#...', '..#..', '...#.'],
  '=': ['.....', '.....', '#####', '.....', '#####', '.....', '.....'],
  '>': ['.#...', '..#..', '...#.', '....#', '...#.', '..#..', '.#...'],
  '?': ['.###.', '#...#', '....#', '..##.', '..#..', '.....', '..#..'],
  '@': ['.###.', '#...#', '#.###', '#.#.#', '#.###', '#....', '.###.'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '#..#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.###.', '#...#', '#....', '.###.', '....#', '#...#', '.###.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '.#.#.', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '[': ['.###.', '.#...', '.#...', '.#...', '.#...', '.#...', '.###.'],
  '\\': ['#....', '.#...', '.#...', '..#..', '...#.', '...#.', '....#'],
  ']': ['.###.', '...#.', '...#.', '...#.', '...#.', '...#.', '.###.'],
  '^': ['..#..', '.#.#.', '#...#', '.....', '.....', '.....', '.....'],
  _: ['.....', '.....', '.....', '.....', '.....', '.....', '#####'],
  '`': ['.#...', '..#..', '.....', '.....', '.....', '.....', '.....'],
  a: ['.....', '.....', '.###.', '....#', '.####', '#...#', '.####'],
  b: ['#....', '#....', '####.', '#...#', '#...#', '#...#', '####.'],
  c: ['.....', '.....', '.###.', '#....', '#....', '#...#', '.###.'],
  d: ['....#', '....#', '.####', '#...#', '#...#', '#...#', '.####'],
  e: ['.....', '.....', '.###.', '#...#', '#####', '#....', '.###.'],
  f: ['..##.', '.#..#', '.#...', '####.', '.#...', '.#...', '.#...'],
  g: ['.....', '.....', '.####', '#...#', '.####', '....#', '.###.'],
  h: ['#....', '#....', '####.', '#...#', '#...#', '#...#', '#...#'],
  i: ['..#..', '.....', '.##..', '..#..', '..#..', '..#..', '.###.'],
  j: ['...#.', '.....', '..##.', '...#.', '...#.', '#..#.', '.##..'],
  k: ['#....', '#....', '#..#.', '#.#..', '##...', '#.#..', '#..#.'],
  l: ['.##..', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#...#', '#...#'],
  n: ['.....', '.....', '####.', '#...#', '#...#', '#...#', '#...#'],
  o: ['.....', '.....', '.###.', '#...#', '#...#', '#...#', '.###.'],
  p: ['.....', '.....', '####.', '#...#', '####.', '#....', '#....'],
  q: ['.....', '.....', '.####', '#...#', '.####', '....#', '....#'],
  r: ['.....', '.....', '#.##.', '##..#', '#....', '#....', '#....'],
  s: ['.....', '.....', '.####', '#....', '.###.', '....#', '####.'],
  t: ['.#...', '.#...', '####.', '.#...', '.#...', '.#..#', '..##.'],
  u: ['.....', '.....', '#...#', '#...#', '#...#', '#..##', '.##.#'],
  v: ['.....', '.....', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  w: ['.....', '.....', '#...#', '#...#', '#.#.#', '#.#.#', '.#.#.'],
  x: ['.....', '.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
  y: ['.....', '.....', '#...#', '#...#', '.####', '....#', '.###.'],
  z: ['.....', '.....', '#####', '...#.', '..#..', '.#...', '#####'],
  '{': ['..##.', '.#...', '.#...', '#....', '.#...', '.#...', '..##.'],
  '|': ['..#..', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  '}': ['.##..', '...#.', '...#.', '....#', '...#.', '...#.', '.##..'],
  '~': ['.....', '.....', '.#.#.', '#.#.#', '.....', '.....', '.....'],
};

const FONT_GLYPHS = (() => {
  const map = new Array(128);
  for (let code = 32; code <= 126; code += 1) {
    const ch = String.fromCharCode(code);
    const rows = RAW_FONT_5X7[ch] || RAW_FONT_5X7['?'];
    const bits = new Uint8Array(7);
    for (let r = 0; r < 7; r += 1) {
      let mask = 0;
      const row = rows[r] || '.....';
      for (let c = 0; c < 5; c += 1) {
        if (row[c] === '#') mask |= 1 << (4 - c);
      }
      bits[r] = mask;
    }
    map[code] = bits;
  }
  return map;
})();

const UNICODE_ASCII_FALLBACKS = {
  '\u2192': '->',
  '\u2190': '<-',
  '\u2194': '<->',
  '\u21d2': '=>',
  '\u2264': '<=',
  '\u2265': '>=',
  '\u2260': '!=',
  '\u2248': '~=',
  '\u00d7': 'x',
  '\u00f7': '/',
  '\u00b7': '.',
  '\u2022': '*',
  '\u2014': '-',
  '\u2013': '-',
  '\u2026': '...',
  '\u00b2': '^2',
  '\u00b3': '^3',
  '\u221a': 'sqrt',
  '\u2211': 'Sum',
  '\u03a3': 'Sum',
  '\u03bc': 'u',
  '\u03c0': 'pi',
  '\u03b1': 'a',
  '\u03b2': 'b',
  '\u03bb': 'lambda',
  '\u0394': 'd',
  '\u2208': 'in',
  '\u221e': 'inf',
  '\u00b0': 'deg',
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
};

function sanitizeAscii(input) {
  const raw = String(input ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      out += ch;
    } else if (Object.prototype.hasOwnProperty.call(UNICODE_ASCII_FALLBACKS, ch)) {
      out += UNICODE_ASCII_FALLBACKS[ch];
    } else {
      out += '?';
    }
  }
  return out;
}

export function measureText(text, scale = 1) {
  const s = Math.max(1, Math.floor(scale || 1));
  const clean = sanitizeAscii(text);
  if (!clean.length) return { width: 0, height: 7 * s };
  return {
    width: (clean.length * 6 - 1) * s,
    height: 7 * s,
  };
}

function truncateText(text, maxWidth, scale = 1) {
  const s = Math.max(1, Math.floor(scale || 1));
  const clean = sanitizeAscii(text);
  if (!clean) return '';
  if (maxWidth == null || !Number.isFinite(maxWidth)) return clean;
  const limit = Math.floor(maxWidth);
  if (limit <= 0) return '';
  if ((clean.length * 6 - 1) * s <= limit) return clean;

  const maxChars = Math.floor((limit / s + 1) / 6);
  if (maxChars <= 0) return '';
  if (maxChars <= 3) return '.'.repeat(maxChars);
  return `${clean.slice(0, maxChars - 3).trimEnd()}...`;
}

function pickFittingScale(text, maxWidth, preferredScale = 2, minScale = 1) {
  const clean = sanitizeAscii(text);
  for (let s = Math.max(minScale, Math.floor(preferredScale)); s >= minScale; s -= 1) {
    if (measureText(clean, s).width <= maxWidth) return s;
  }
  return minScale;
}

function wrapTextLines(text, maxWidth, scale = 1, maxLines = 2) {
  const clean = sanitizeAscii(text);
  if (!clean || maxLines <= 0 || maxWidth <= 0) return [];
  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (measureText(candidate, scale).width <= maxWidth) {
      current = candidate;
    } else if (!current) {
      lines.push(truncateText(word, maxWidth, scale));
      if (lines.length >= maxLines) return lines;
    } else {
      lines.push(current);
      if (lines.length >= maxLines - 1) {
        const rest = words.slice(i).join(' ');
        lines.push(truncateText(rest, maxWidth, scale));
        return lines;
      }
      current = word;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(truncateText(current, maxWidth, scale));
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Grayscale Canvas & Drawing Primitives
// ---------------------------------------------------------------------------

function clampByte(v) {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v | 0;
}

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

class GrayCanvas {
  constructor(width, height, bg = 247) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height);
    this.pixels.fill(clampByte(bg));
  }

  setPixel(x, y, color) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    this.pixels[iy * this.width + ix] = clampByte(color);
  }

  fillRect(x, y, w, h, color) {
    const c = clampByte(color);
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    for (let py = y0; py < y1; py += 1) {
      const rowStart = py * this.width;
      this.pixels.fill(c, rowStart + x0, rowStart + x1);
    }
  }

  strokeRect(x, y, w, h, color, thickness = 1) {
    const t = Math.max(1, Math.round(thickness));
    const rx = Math.round(x);
    const ry = Math.round(y);
    const rw = Math.round(w);
    const rh = Math.round(h);
    if (rw <= 0 || rh <= 0) return;
    this.fillRect(rx, ry, rw, Math.min(t, rh), color);
    this.fillRect(rx, ry + rh - Math.min(t, rh), rw, Math.min(t, rh), color);
    this.fillRect(rx, ry, Math.min(t, rw), rh, color);
    this.fillRect(rx + rw - Math.min(t, rw), ry, Math.min(t, rw), rh, color);
  }

  drawRoundedRect(x, y, w, h, radius = 4, opts = {}) {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const rw = Math.round(w);
    const rh = Math.round(h);
    if (rw <= 0 || rh <= 0) return;

    const r = Math.max(0, Math.min(Math.round(radius), Math.floor(Math.min(rw, rh) / 2)));
    const { fill = null, stroke = null, strokeWidth = 1 } = opts;
    const sw = Math.max(1, Math.round(strokeWidth));

    if (r <= 0) {
      if (fill != null) this.fillRect(rx, ry, rw, rh, fill);
      if (stroke != null) this.strokeRect(rx, ry, rw, rh, stroke, sw);
      return;
    }

    // Crisp editorial rounded/chamfered rectangle
    const x0 = Math.max(0, rx);
    const y0 = Math.max(0, ry);
    const x1 = Math.min(this.width - 1, rx + rw - 1);
    const y1 = Math.min(this.height - 1, ry + rh - 1);
    const fillByte = fill != null ? clampByte(fill) : -1;
    const strokeByte = stroke != null ? clampByte(stroke) : -1;

    const rSq = (r + 0.35) * (r + 0.35);
    const innerR = Math.max(0, r - sw);
    const innerRSq = (innerR + 0.35) * (innerR + 0.35);

    for (let py = y0; py <= y1; py += 1) {
      const ly = py - ry;
      const dyTop = ly < r ? r - ly : 0;
      const dyBot = ly >= rh - r ? ly - (rh - 1 - r) : 0;
      const dy = dyTop > 0 ? dyTop : dyBot;

      const rowBase = py * this.width;
      for (let px = x0; px <= x1; px += 1) {
        const lx = px - rx;
        const dxLeft = lx < r ? r - lx : 0;
        const dxRight = lx >= rw - r ? lx - (rw - 1 - r) : 0;
        const dx = dxLeft > 0 ? dxLeft : dxRight;

        if (dx > 0 && dy > 0 && dx * dx + dy * dy > rSq) continue;

        let isStroke = false;
        if (strokeByte >= 0) {
          if (lx < sw || lx >= rw - sw || ly < sw || ly >= rh - sw) {
            isStroke = true;
          } else if (dx > 0 && dy > 0) {
            const idx = Math.max(0, dx - (r - innerR));
            const idy = Math.max(0, dy - (r - innerR));
            if (idx * idx + idy * idy > innerRSq) {
              isStroke = true;
            }
          }
        }

        if (isStroke) {
          this.pixels[rowBase + px] = strokeByte;
        } else if (fillByte >= 0) {
          this.pixels[rowBase + px] = fillByte;
        }
      }
    }
  }

  fillCircle(cx, cy, r, color) {
    const icx = Math.round(cx);
    const icy = Math.round(cy);
    const ir = Math.max(0, Math.round(r));
    const c = clampByte(color);
    const rSq = (ir + 0.35) * (ir + 0.35);
    const y0 = Math.max(0, icy - ir);
    const y1 = Math.min(this.height - 1, icy + ir);
    const x0 = Math.max(0, icx - ir);
    const x1 = Math.min(this.width - 1, icx + ir);
    for (let py = y0; py <= y1; py += 1) {
      const dy = py - icy;
      const dy2 = dy * dy;
      const rowBase = py * this.width;
      for (let px = x0; px <= x1; px += 1) {
        const dx = px - icx;
        if (dx * dx + dy2 <= rSq) {
          this.pixels[rowBase + px] = c;
        }
      }
    }
  }

  drawCircle(cx, cy, r, color, thickness = 1) {
    const icx = Math.round(cx);
    const icy = Math.round(cy);
    const ir = Math.max(0, Math.round(r));
    const sw = Math.max(1, Math.round(thickness));
    const c = clampByte(color);
    const outerSq = (ir + 0.35) * (ir + 0.35);
    const innerR = Math.max(0, ir - sw);
    const innerSq = innerR > 0 ? (innerR + 0.35) * (innerR + 0.35) : -1;
    const y0 = Math.max(0, icy - ir);
    const y1 = Math.min(this.height - 1, icy + ir);
    const x0 = Math.max(0, icx - ir);
    const x1 = Math.min(this.width - 1, icx + ir);
    for (let py = y0; py <= y1; py += 1) {
      const dy = py - icy;
      const dy2 = dy * dy;
      const rowBase = py * this.width;
      for (let px = x0; px <= x1; px += 1) {
        const dx = px - icx;
        const d2 = dx * dx + dy2;
        if (d2 <= outerSq && d2 >= innerSq) {
          this.pixels[rowBase + px] = c;
        }
      }
    }
  }

  drawDiamond(cx, cy, r, opts = {}) {
    const icx = Math.round(cx);
    const icy = Math.round(cy);
    const ir = Math.max(1, Math.round(r));
    const { fill = null, stroke = null } = opts;
    const fillByte = fill != null ? clampByte(fill) : -1;
    const strokeByte = stroke != null ? clampByte(stroke) : -1;
    for (let dy = -ir; dy <= ir; dy += 1) {
      const span = ir - Math.abs(dy);
      for (let dx = -span; dx <= span; dx += 1) {
        const onEdge = Math.abs(dx) === span || Math.abs(dy) === ir;
        if (onEdge && strokeByte >= 0) {
          this.setPixel(icx + dx, icy + dy, strokeByte);
        } else if (fillByte >= 0) {
          this.setPixel(icx + dx, icy + dy, fillByte);
        }
      }
    }
  }

  _stampBrush(x, y, color, thickness) {
    if (thickness <= 1) {
      this.setPixel(x, y, color);
      return;
    }
    const half = Math.floor(thickness / 2);
    this.fillRect(x - half, y - half, thickness, thickness, color);
  }

  drawLine(x0, y0, x1, y1, color, thickness = 1) {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);
    const t = Math.max(1, Math.round(thickness));

    const dx = Math.abs(ix1 - ix0);
    const dy = Math.abs(iy1 - iy0);
    const sx = ix0 < ix1 ? 1 : -1;
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      this._stampBrush(ix0, iy0, color, t);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        ix0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        iy0 += sy;
      }
    }
  }

  drawDashedLine(x0, y0, x1, y1, color, opts = {}) {
    const { dash = 6, gap = 4, thickness = 1 } = opts;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) {
      this._stampBrush(Math.round(x0), Math.round(y0), color, Math.max(1, Math.round(thickness)));
      return;
    }
    const ux = dx / dist;
    const uy = dy / dist;
    const step = Math.max(2, dash + gap);
    for (let d = 0; d < dist; d += step) {
      const segEnd = Math.min(dist, d + dash);
      this.drawLine(
        x0 + ux * d,
        y0 + uy * d,
        x0 + ux * segEnd,
        y0 + uy * segEnd,
        color,
        thickness
      );
    }
  }

  fillTriangle(x0, y0, x1, y1, x2, y2, color) {
    const c = clampByte(color);
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1, y2)));

    const edge = (ax, ay, bx, by, px, py) => (px - ax) * (by - ay) - (py - ay) * (bx - ax);
    const area = edge(x0, y0, x1, y1, x2, y2);
    if (Math.abs(area) < 1e-6) return;
    const sign = area > 0 ? 1 : -1;

    for (let py = minY; py <= maxY; py += 1) {
      const rowBase = py * this.width;
      for (let px = minX; px <= maxX; px += 1) {
        const w0 = edge(x1, y1, x2, y2, px + 0.5, py + 0.5) * sign;
        const w1 = edge(x2, y2, x0, y0, px + 0.5, py + 0.5) * sign;
        const w2 = edge(x0, y0, x1, y1, px + 0.5, py + 0.5) * sign;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
          this.pixels[rowBase + px] = c;
        }
      }
    }
  }

  drawArrow(x0, y0, x1, y1, color, opts = {}) {
    const {
      thickness = 2,
      headLength = 9,
      headWidth = 6,
      dashed = false,
      dash = 6,
      gap = 4,
    } = opts;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 2) return;

    const ux = dx / dist;
    const uy = dy / dist;
    const hl = Math.min(headLength, dist * 0.6);
    const shaftEndX = x1 - ux * (hl * 0.72);
    const shaftEndY = y1 - uy * (hl * 0.72);

    if (dashed) {
      this.drawDashedLine(x0, y0, shaftEndX, shaftEndY, color, { dash, gap, thickness });
    } else {
      this.drawLine(x0, y0, shaftEndX, shaftEndY, color, thickness);
    }

    const baseX = x1 - ux * hl;
    const baseY = y1 - uy * hl;
    const px = -uy * (headWidth / 2);
    const py = ux * (headWidth / 2);
    this.fillTriangle(x1, y1, baseX + px, baseY + py, baseX - px, baseY - py, color);
  }

  drawHatchedRect(x, y, w, h, opts = {}) {
    const { bg = 238, stripe = 180, stroke = null, spacing = 7, strokeWidth = 1 } = opts;
    const rx = Math.round(x);
    const ry = Math.round(y);
    const rw = Math.round(w);
    const rh = Math.round(h);
    if (rw <= 0 || rh <= 0) return;

    this.fillRect(rx, ry, rw, rh, bg);

    const s = Math.max(3, Math.round(spacing));
    const stripeByte = clampByte(stripe);
    const x0 = Math.max(0, rx);
    const y0 = Math.max(0, ry);
    const x1 = Math.min(this.width, rx + rw);
    const y1 = Math.min(this.height, ry + rh);

    for (let py = y0; py < y1; py += 1) {
      const rowBase = py * this.width;
      for (let px = x0; px < x1; px += 1) {
        if (((px + py) % s + s) % s === 0) {
          this.pixels[rowBase + px] = stripeByte;
        }
      }
    }

    if (stroke != null) {
      this.strokeRect(rx, ry, rw, rh, stroke, strokeWidth);
    }
  }

  drawDotGrid(x, y, w, h, color, step = 20) {
    const c = clampByte(color);
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let py = y0 + Math.floor(step / 2); py < y1; py += step) {
      const rowBase = py * this.width;
      for (let px = x0 + Math.floor(step / 2); px < x1; px += step) {
        this.pixels[rowBase + px] = c;
      }
    }
  }

  drawText(text, x, y, color, opts = {}) {
    const { scale = 1, align = 'left', maxWidth = null, clipRect = null } = opts;
    const s = Math.max(1, Math.floor(scale || 1));
    const clean = maxWidth != null ? truncateText(text, maxWidth, s) : sanitizeAscii(text);
    if (!clean) return { width: 0, height: 7 * s };

    const measured = measureText(clean, s);
    let drawX = Math.round(x);
    const drawY = Math.round(y);
    if (align === 'center') drawX = Math.round(x - measured.width / 2);
    else if (align === 'right') drawX = Math.round(x - measured.width);

    const minX = clipRect ? Math.max(0, Math.round(clipRect.x)) : 0;
    const minY = clipRect ? Math.max(0, Math.round(clipRect.y)) : 0;
    const maxX = clipRect
      ? Math.min(this.width, Math.round(clipRect.x + clipRect.w))
      : this.width;
    const maxY = clipRect
      ? Math.min(this.height, Math.round(clipRect.y + clipRect.h))
      : this.height;

    const c = clampByte(color);
    for (let i = 0; i < clean.length; i += 1) {
      const code = clean.charCodeAt(i);
      const glyph = FONT_GLYPHS[code] || FONT_GLYPHS[63];
      const gx = drawX + i * 6 * s;
      if (gx >= maxX) break;
      if (gx + 5 * s <= minX) continue;

      for (let row = 0; row < 7; row += 1) {
        const mask = glyph[row];
        if (!mask) continue;
        for (let col = 0; col < 5; col += 1) {
          if ((mask & (1 << (4 - col))) === 0) continue;
          const px0 = Math.max(minX, gx + col * s);
          const py0 = Math.max(minY, drawY + row * s);
          const px1 = Math.min(maxX, gx + (col + 1) * s);
          const py1 = Math.min(maxY, drawY + (row + 1) * s);
          for (let py = py0; py < py1; py += 1) {
            const rowBase = py * this.width;
            for (let px = px0; px < px1; px += 1) {
              this.pixels[rowBase + px] = c;
            }
          }
        }
      }
    }

    return measured;
  }

  toPngBuffer() {
    return encodeGrayscalePng(this.width, this.height, this.pixels);
  }
}

// ---------------------------------------------------------------------------
// Editorial Shell (Outer Border, Header Bar, Divider, Footer)
// ---------------------------------------------------------------------------

function drawEditorialFrame(canvas, spec, p) {
  const w = canvas.width;
  const h = canvas.height;

  // Outer crisp 2px border for sharp contrast on both light and dark pages
  canvas.strokeRect(0, 0, w, h, p.border, 2);

  const pad = Math.max(16, Math.min(28, Math.round(Math.min(w, h) * 0.038)));
  const innerW = w - pad * 2;
  let cursorY = pad;

  // Top metadata strip: left uppercase tag pill + right micro-label
  const rawTag = spec.tag || String(spec.kind || 'DIAGRAM').replace(/_/g, ' ');
  const tagText = sanitizeAscii(rawTag).toUpperCase() || 'DIAGRAM';
  const microLabel = 'BLACKNOTE // TECH DIAGRAM';

  const microScale = 1;
  const microWidth = measureText(microLabel, microScale).width;
  const tagScale = w >= 620 ? 1 : 1;
  const maxTagTextW = Math.max(40, innerW - microWidth - 28);
  const clippedTag = truncateText(tagText, maxTagTextW, tagScale);
  const tagMetrics = measureText(clippedTag, tagScale);
  const pillPadX = 8;
  const pillPadY = 5;
  const pillW = tagMetrics.width + pillPadX * 2;
  const pillH = tagMetrics.height + pillPadY * 2;

  canvas.fillRect(pad, cursorY, pillW, pillH, p.inkFill);
  canvas.drawText(clippedTag, pad + pillPadX, cursorY + pillPadY, p.inkText, {
    scale: tagScale,
  });

  if (innerW - pillW - 12 >= microWidth) {
    canvas.drawText(
      microLabel,
      w - pad,
      cursorY + Math.floor((pillH - 7 * microScale) / 2),
      p.muted,
      { scale: microScale, align: 'right' }
    );
  }

  cursorY += pillH + (h >= 460 ? 12 : 8);

  // Title
  const titleText = sanitizeAscii(spec.title || 'Technical Diagram');
  const preferredTitleScale = w >= 820 ? 3 : w >= 500 ? 2 : 1;
  const titleScale = pickFittingScale(titleText, innerW, preferredTitleScale, 1);
  canvas.drawText(titleText, pad, cursorY, p.primary, {
    scale: titleScale,
    maxWidth: innerW,
  });
  cursorY += 7 * titleScale + (h >= 460 ? 8 : 5);

  // Optional subtitle
  const subtitleText = sanitizeAscii(spec.subtitle || '');
  if (subtitleText) {
    const subScale = w >= 780 && measureText(subtitleText, 2).width <= innerW ? 2 : 1;
    canvas.drawText(subtitleText, pad, cursorY, p.secondary, {
      scale: subScale,
      maxWidth: innerW,
    });
    cursorY += 7 * subScale + (h >= 460 ? 10 : 6);
  } else {
    cursorY += 4;
  }

  // Hairline divider with bold left editorial accent mark
  canvas.fillRect(pad, cursorY, innerW, 1, p.hairline);
  canvas.fillRect(pad, cursorY - 1, Math.min(48, Math.round(innerW * 0.08)), 3, p.primary);
  cursorY += h >= 460 ? 14 : 10;

  // Footer
  const footerText = sanitizeAscii(spec.footer ?? spec.data?.footer ?? '');
  let bottomLimit = h - pad;
  if (footerText) {
    const footerScale = 1;
    const footerH = 7 * footerScale + 12;
    const footerTop = h - pad - footerH;
    canvas.fillRect(pad, footerTop, innerW, 1, p.hairline);
    const kindStamp = sanitizeAscii(String(spec.kind || 'diagram').toUpperCase());
    const stampW = measureText(kindStamp, 1).width;
    const footerMaxW = innerW > stampW + 80 ? innerW - stampW - 16 : innerW;
    canvas.drawText(footerText, pad, footerTop + 8, p.secondary, {
      scale: footerScale,
      maxWidth: footerMaxW,
    });
    if (innerW > stampW + 80) {
      canvas.drawText(kindStamp, w - pad, footerTop + 8, p.muted, {
        scale: 1,
        align: 'right',
      });
    }
    bottomLimit = footerTop - 10;
  }

  return {
    x: pad,
    y: cursorY,
    w: innerW,
    h: Math.max(80, bottomLimit - cursorY),
  };
}

// ---------------------------------------------------------------------------
// Helper: Label Pill on Edges / Callouts
// ---------------------------------------------------------------------------

function drawEdgeLabelPill(canvas, text, cx, cy, p, bounds, scale = 1) {
  const clean = sanitizeAscii(text);
  if (!clean) return;
  const maxW = Math.min(180, Math.max(48, bounds.w * 0.35));
  const clipped = truncateText(clean, maxW, scale);
  const m = measureText(clipped, scale);
  const padX = 5;
  const padY = 3;
  const bw = m.width + padX * 2;
  const bh = m.height + padY * 2;
  const bx = clamp(Math.round(cx - bw / 2), bounds.x + 2, bounds.x + bounds.w - bw - 2);
  const by = clamp(Math.round(cy - bh / 2), bounds.y + 2, bounds.y + bounds.h - bh - 2);
  canvas.fillRect(bx, by, bw, bh, p.bg);
  canvas.strokeRect(bx, by, bw, bh, p.hairline, 1);
  canvas.drawText(clipped, bx + padX, by + padY, p.secondary, { scale });
}

function clipSegmentToRect(cx, cy, tx, ty, rect) {
  const dx = tx - cx;
  const dy = ty - cy;
  const hw = rect.w / 2;
  const hh = rect.h / 2;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return { x: cx, y: cy };
  const sx = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity;
  const sy = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(sx, sy);
  return { x: cx + dx * t, y: cy + dy * t };
}

// ---------------------------------------------------------------------------
// 1. Architecture Diagram
// ---------------------------------------------------------------------------

function renderArchitecture(canvas, box, data, p) {
  canvas.drawDotGrid(box.x, box.y, box.w, box.h, p.hairline, 24);

  const rawNodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const rawEdges = Array.isArray(data?.edges) ? data.edges : [];
  if (rawNodes.length === 0) {
    canvas.drawText('NO ARCHITECTURE NODES SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  let inferredCols = 1;
  let inferredRows = 1;
  const nodes = rawNodes.map((n, idx) => {
    const col = Number.isFinite(n?.col) ? Math.max(0, Math.floor(n.col)) : idx % 3;
    const row = Number.isFinite(n?.row) ? Math.max(0, Math.floor(n.row)) : Math.floor(idx / 3);
    const spanCol = Number.isFinite(n?.spanCol) ? Math.max(1, Math.floor(n.spanCol)) : 1;
    inferredCols = Math.max(inferredCols, col + spanCol);
    inferredRows = Math.max(inferredRows, row + 1);
    return {
      label: sanitizeAscii(n?.label ?? `Node ${idx}`),
      sub: sanitizeAscii(n?.sub ?? ''),
      col,
      row,
      spanCol,
      tone: n?.tone === 'ink' || n?.tone === 'mid' ? n.tone : 'light',
    };
  });

  const cols = Number.isFinite(data?.cols) ? Math.max(inferredCols, Math.floor(data.cols)) : inferredCols;
  const rows = Number.isFinite(data?.rows) ? Math.max(inferredRows, Math.floor(data.rows)) : inferredRows;

  const padIn = 10;
  const gapX = cols > 1 ? clamp(Math.round(box.w * 0.062), 24, 58) : 0;
  const gapY = rows > 1 ? clamp(Math.round(box.h * 0.095), 24, 52) : 0;
  const usableW = box.w - padIn * 2;
  const usableH = box.h - padIn * 2;
  const cellW = Math.max(48, Math.floor((usableW - gapX * (cols - 1)) / cols));
  const cellH = Math.max(36, Math.floor((usableH - gapY * (rows - 1)) / rows));

  // Center grid inside box
  const totalGridW = cellW * cols + gapX * (cols - 1);
  const totalGridH = cellH * rows + gapY * (rows - 1);
  const originX = box.x + Math.floor((box.w - totalGridW) / 2);
  const originY = box.y + Math.floor((box.h - totalGridH) / 2);

  const rects = nodes.map((n) => {
    const x = originX + n.col * (cellW + gapX);
    const y = originY + n.row * (cellH + gapY);
    const w = n.spanCol * cellW + (n.spanCol - 1) * gapX;
    const h = cellH;
    return {
      x,
      y,
      w,
      h,
      cx: x + w / 2,
      cy: y + h / 2,
      node: n,
    };
  });

  // Draw edges first, then nodes, then edge labels on top
  const labelQueue = [];

  for (let i = 0; i < rawEdges.length; i += 1) {
    const edge = rawEdges[i];
    if (!Array.isArray(edge) || edge.length < 2) continue;
    const fromRect = rects[edge[0]];
    const toRect = rects[edge[1]];
    if (!fromRect || !toRect || fromRect === toRect) continue;
    const edgeLabel = edge[2] != null ? sanitizeAscii(edge[2]) : '';

    const sameRow = fromRect.node.row === toRect.node.row;
    const sameCol = fromRect.node.col === toRect.node.col && fromRect.node.spanCol === toRect.node.spanCol;

    let labelX = (fromRect.cx + toRect.cx) / 2;
    let labelY = (fromRect.cy + toRect.cy) / 2;

    if (sameRow) {
      const goingRight = toRect.cx > fromRect.cx;
      const colSpanGap = Math.abs(toRect.node.col - (fromRect.node.col + fromRect.node.spanCol));
      const directAdj = goingRight
        ? toRect.node.col === fromRect.node.col + fromRect.node.spanCol
        : fromRect.node.col === toRect.node.col + toRect.node.spanCol;

      if (directAdj) {
        const sx = goingRight ? fromRect.x + fromRect.w : fromRect.x;
        const ex = goingRight ? toRect.x : toRect.x + toRect.w;
        const y = fromRect.cy;
        canvas.drawArrow(sx, y, ex, y, p.primary, { thickness: 2, headLength: 8, headWidth: 6 });
        labelX = (sx + ex) / 2;
        labelY = y - 12;
      } else {
        // Route cleanly in the horizontal channel above or below the row
        const offset = Math.max(12, Math.floor(gapY * 0.45) + (colSpanGap > 1 ? 4 : 0));
        const laneY = fromRect.y - offset > box.y + 8 ? fromRect.y - offset : fromRect.y + fromRect.h + offset;
        const sy = laneY < fromRect.cy ? fromRect.y : fromRect.y + fromRect.h;
        const ey = laneY < toRect.cy ? toRect.y : toRect.y + toRect.h;
        canvas.drawLine(fromRect.cx, sy, fromRect.cx, laneY, p.primary, 2);
        canvas.drawLine(fromRect.cx, laneY, toRect.cx, laneY, p.primary, 2);
        canvas.drawArrow(toRect.cx, laneY, toRect.cx, ey, p.primary, {
          thickness: 2,
          headLength: 8,
          headWidth: 6,
        });
        labelX = (fromRect.cx + toRect.cx) / 2;
        labelY = laneY;
      }
    } else if (sameCol || (fromRect.cx >= toRect.x + 8 && fromRect.cx <= toRect.x + toRect.w - 8)) {
      const goingDown = toRect.cy > fromRect.cy;
      const sx = clamp(fromRect.cx, toRect.x + 12, toRect.x + toRect.w - 12);
      const sy = goingDown ? fromRect.y + fromRect.h : fromRect.y;
      const ey = goingDown ? toRect.y : toRect.y + toRect.h;
      canvas.drawArrow(sx, sy, sx, ey, p.primary, { thickness: 2, headLength: 8, headWidth: 6 });
      labelX = sx;
      labelY = (sy + ey) / 2;
    } else {
      // Orthogonal Manhattan elbow connector between rows
      const goingDown = toRect.cy > fromRect.cy;
      const sy = goingDown ? fromRect.y + fromRect.h : fromRect.y;
      const ey = goingDown ? toRect.y : toRect.y + toRect.h;
      const midY = Math.round((sy + ey) / 2);
      const sx = clamp(fromRect.cx, fromRect.x + 14, fromRect.x + fromRect.w - 14);
      const ex = clamp(toRect.cx, toRect.x + 14, toRect.x + toRect.w - 14);
      canvas.drawLine(sx, sy, sx, midY, p.primary, 2);
      canvas.drawLine(sx, midY, ex, midY, p.primary, 2);
      canvas.drawArrow(ex, midY, ex, ey, p.primary, {
        thickness: 2,
        headLength: 8,
        headWidth: 6,
      });
      labelX = (sx + ex) / 2;
      labelY = midY;
    }

    if (edgeLabel) {
      labelQueue.push({ text: edgeLabel, x: labelX, y: labelY });
    }
  }

  // Render nodes
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    const n = r.node;
    const isInk = n.tone === 'ink';
    const isMid = n.tone === 'mid';
    const fill = isInk ? p.inkFill : isMid ? p.midFill : p.subtleFill;
    const titleColor = isInk ? p.inkText : p.primary;
    const subColor = isInk ? p.inkSubText : p.secondary;

    canvas.fillRect(r.x, r.y, r.w, r.h, fill);
    canvas.strokeRect(r.x, r.y, r.w, r.h, p.primary, 2);

    // Subtle editorial index pip on top-left corner of box
    if (r.w >= 72 && r.h >= 42) {
      canvas.fillRect(r.x + 2, r.y + 2, 10, 3, isInk ? p.inkText : p.primary);
    }

    const innerPadX = 10;
    const maxTextW = Math.max(20, r.w - innerPadX * 2);
    const hasSub = Boolean(n.sub) && r.h >= 40;
    const preferredTitleScale = r.h >= 54 && r.w >= 110 ? 2 : 1;
    const titleScale = pickFittingScale(n.label, maxTextW, preferredTitleScale, 1);
    const titleH = 7 * titleScale;

    if (hasSub) {
      const subScale = 1;
      const subH = 7 * subScale;
      const gap = Math.min(8, Math.max(4, Math.floor((r.h - titleH - subH) * 0.22)));
      const totalH = titleH + gap + subH;
      const ty = Math.round(r.y + (r.h - totalH) / 2);
      canvas.drawText(n.label, r.cx, ty, titleColor, {
        scale: titleScale,
        align: 'center',
        maxWidth: maxTextW,
        clipRect: r,
      });
      canvas.drawText(n.sub, r.cx, ty + titleH + gap, subColor, {
        scale: subScale,
        align: 'center',
        maxWidth: maxTextW,
        clipRect: r,
      });
    } else {
      const ty = Math.round(r.y + (r.h - titleH) / 2);
      canvas.drawText(n.label, r.cx, ty, titleColor, {
        scale: titleScale,
        align: 'center',
        maxWidth: maxTextW,
        clipRect: r,
      });
    }
  }

  for (const lbl of labelQueue) {
    drawEdgeLabelPill(canvas, lbl.text, lbl.x, lbl.y, p, box, 1);
  }
}

// ---------------------------------------------------------------------------
// 2. Memory Layout Diagram
// ---------------------------------------------------------------------------

function renderMemoryLayout(canvas, box, data, p) {
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const legend = Array.isArray(data?.legend) ? data.legend : [];
  if (rows.length === 0) {
    canvas.drawText('NO MEMORY ROWS SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  const legendH = legend.length > 0 ? 32 : 0;
  const rulerH = 22;
  const availH = Math.max(60, box.h - legendH - rulerH);

  const labelColW = clamp(Math.round(box.w * 0.22), 84, 190);
  const labelGap = 14;
  const trackX = box.x + labelColW + labelGap;
  const trackW = Math.max(120, box.w - labelColW - labelGap);

  // Top offset ruler
  const rulerY = box.y + 4;
  canvas.fillRect(trackX, rulerY + 12, trackW, 1, p.hairline);
  const tickMarks = [
    { frac: 0, text: '0%' },
    { frac: 0.25, text: '25%' },
    { frac: 0.5, text: '50%' },
    { frac: 0.75, text: '75%' },
    { frac: 1, text: '100%' },
  ];
  for (const tm of tickMarks) {
    const tx = trackX + Math.round(tm.frac * (trackW - 1));
    canvas.fillRect(tx, rulerY + 9, 1, 6, p.secondary);
    const align = tm.frac === 0 ? 'left' : tm.frac === 1 ? 'right' : 'center';
    canvas.drawText(tm.text, tx, rulerY, p.muted, { scale: 1, align });
  }

  // Row dimensions
  const rowGap = clamp(Math.round(availH * 0.08), 8, 20);
  const maxBarH = 56;
  const rawBarH = Math.floor((availH - rowGap * Math.max(0, rows.length - 1)) / rows.length);
  const barH = clamp(rawBarH, 24, maxBarH);
  const totalRowsH = barH * rows.length + rowGap * Math.max(0, rows.length - 1);
  const startY = box.y + rulerH + Math.max(0, Math.floor((availH - totalRowsH) / 2));

  const usedFills = [];

  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx] || {};
    const ry = startY + rIdx * (barH + rowGap);
    const rowLabel = sanitizeAscii(row.label ?? `Row ${rIdx}`);

    // Row label (right-aligned next to memory track)
    const labelScale = pickFittingScale(rowLabel, labelColW - 4, barH >= 36 ? 2 : 1, 1);
    canvas.drawText(
      rowLabel,
      box.x + labelColW,
      Math.round(ry + (barH - 7 * labelScale) / 2),
      p.primary,
      { scale: labelScale, align: 'right', maxWidth: labelColW }
    );

    const blocks = Array.isArray(row.blocks) ? row.blocks : [];
    const spans = blocks.map((b) => (Number.isFinite(b?.span) && b.span > 0 ? b.span : 1));
    const totalSpan = spans.reduce((acc, v) => acc + v, 0) || 1;

    // Track base
    canvas.fillRect(trackX, ry, trackW, barH, p.bg);

    let accSpan = 0;
    for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
      const blk = blocks[bIdx] || {};
      const bx0 = trackX + Math.round((accSpan / totalSpan) * trackW);
      accSpan += spans[bIdx];
      const bx1 = trackX + Math.round((accSpan / totalSpan) * trackW);
      const bw = Math.max(1, bx1 - bx0);
      const fillType = blk.fill || 'light';
      if (!usedFills.includes(fillType)) usedFills.push(fillType);

      if (fillType === 'ink') {
        canvas.fillRect(bx0, ry, bw, barH, p.inkFill);
      } else if (fillType === 'mid') {
        canvas.fillRect(bx0, ry, bw, barH, p.midFill);
      } else if (fillType === 'striped') {
        canvas.drawHatchedRect(bx0, ry, bw, barH, {
          bg: p.hatchBg,
          stripe: p.hatchLine,
          spacing: 7,
        });
      } else {
        canvas.fillRect(bx0, ry, bw, barH, p.subtleFill);
      }

      // Vertical seam between blocks
      if (bIdx > 0) {
        canvas.fillRect(bx0, ry, 1, barH, p.primary);
      }

      // Block text
      const txt = sanitizeAscii(blk.text ?? '');
      if (txt && bw >= 16) {
        const textMaxW = Math.max(8, bw - 8);
        const preferredScale = barH >= 38 && bw >= 92 ? 2 : 1;
        const tScale = pickFittingScale(txt, textMaxW, preferredScale, 1);
        const clipped = truncateText(txt, textMaxW, tScale);
        const tm = measureText(clipped, tScale);
        const tx = Math.round(bx0 + bw / 2);
        const ty = Math.round(ry + (barH - tm.height) / 2);

        if (fillType === 'striped' && tm.width + 6 <= bw - 2) {
          canvas.fillRect(tx - Math.floor(tm.width / 2) - 3, ty - 2, tm.width + 6, tm.height + 4, p.bg);
        }
        const textColor = fillType === 'ink' ? p.inkText : p.primary;
        canvas.drawText(clipped, tx, ty, textColor, {
          scale: tScale,
          align: 'center',
          clipRect: { x: bx0 + 2, y: ry + 2, w: Math.max(0, bw - 4), h: Math.max(0, barH - 4) },
        });
      }
    }

    // Crisp outer frame around each memory row
    canvas.strokeRect(trackX, ry, trackW, barH, p.primary, 2);
  }

  // Bottom legend strip
  if (legend.length > 0) {
    const legY = box.y + box.h - 20;
    const canonicalCycle = ['ink', 'mid', 'light', 'striped'];
    let lx = trackX;
    for (let i = 0; i < legend.length; i += 1) {
      const itemText = sanitizeAscii(legend[i]);
      if (!itemText) continue;
      const lower = itemText.toLowerCase();
      let swatchType = canonicalCycle[i % canonicalCycle.length];
      if (/(free|pad|stripe|unalloc|unused|empty|frag)/.test(lower)) {
        swatchType = 'striped';
      } else if (/(shared|meta|header|light)/.test(lower)) {
        swatchType = 'light';
      }
      const swW = 14;
      const swH = 10;
      const itemMaxW = Math.min(200, Math.max(48, box.x + box.w - lx - swW - 12));
      if (itemMaxW < 28) break;

      if (swatchType === 'ink') {
        canvas.fillRect(lx, legY, swW, swH, p.inkFill);
      } else if (swatchType === 'mid') {
        canvas.fillRect(lx, legY, swW, swH, p.midFill);
      } else if (swatchType === 'striped') {
        canvas.drawHatchedRect(lx, legY, swW, swH, { bg: p.hatchBg, stripe: p.hatchLine, spacing: 5 });
      } else {
        canvas.fillRect(lx, legY, swW, swH, p.subtleFill);
      }
      canvas.strokeRect(lx, legY, swW, swH, p.primary, 1);

      const m = canvas.drawText(itemText, lx + swW + 6, legY + 1, p.secondary, {
        scale: 1,
        maxWidth: itemMaxW,
      });
      lx += swW + 6 + m.width + 18;
      if (lx > box.x + box.w - 30) break;
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Benchmark Curve Diagram
// ---------------------------------------------------------------------------

function formatAxisNum(val) {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs >= 1000) {
    const scaled = val / 1000;
    const rounded = Number(scaled.toFixed(2));
    return `${rounded}k`;
  }
  if (Math.abs(val - Math.round(val)) < 1e-6) return String(Math.round(val));
  return abs >= 10 ? Number(val.toFixed(1)).toString() : Number(val.toFixed(2)).toString();
}

function formatExactNum(val) {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val - Math.round(val)) < 1e-6) return String(Math.round(val));
  return Number(val.toFixed(2)).toString();
}

function niceStep(rawStep) {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const base = Math.pow(10, exp);
  const frac = rawStep / base;
  if (frac <= 1) return 1 * base;
  if (frac <= 2) return 2 * base;
  if (frac <= 2.5) return 2.5 * base;
  if (frac <= 5) return 5 * base;
  return 10 * base;
}

function drawSeriesMarker(canvas, idx, x, y, p) {
  const kind = idx % 3;
  if (kind === 0) {
    canvas.fillCircle(x, y, 4, p.primary);
  } else if (kind === 1) {
    canvas.fillRect(x - 4, y - 4, 9, 9, p.bg);
    canvas.strokeRect(x - 4, y - 4, 9, 9, p.primary, 2);
  } else {
    canvas.drawDiamond(x, y, 5, { fill: p.secondary, stroke: p.primary });
  }
}

function renderBenchmarkCurve(canvas, box, data, p) {
  const seriesList = Array.isArray(data?.series) ? data.series : [];
  const xTicks = Array.isArray(data?.xTicks) ? data.xTicks : [];
  const rawYTicks = Array.isArray(data?.yTicks) ? data.yTicks : [];

  if (seriesList.length === 0) {
    canvas.drawText('NO BENCHMARK SERIES SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  // Collect numeric bounds
  let minVal = Infinity;
  let maxVal = -Infinity;
  let maxPoints = xTicks.length;
  for (const s of seriesList) {
    const pts = Array.isArray(s?.points) ? s.points : [];
    maxPoints = Math.max(maxPoints, pts.length);
    for (const v of pts) {
      if (Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 100;
  }

  // Determine Y-axis domain and ticks
  let yMin = minVal;
  let yMax = maxVal;
  let yTicks = [];
  if (rawYTicks.length >= 2) {
    const parsed = rawYTicks.map((t) => parseFloat(String(t).replace(/[^0-9eE.+-]/g, '')));
    if (parsed.every(Number.isFinite)) {
      yMin = Math.min(yMin, ...parsed);
      yMax = Math.max(yMax, ...parsed);
    }
    yTicks = rawYTicks.map((t) => sanitizeAscii(t));
  } else {
    if (yMin >= 0 && yMin < yMax * 0.45) yMin = 0;
    const intervals = 4;
    if (Math.abs(yMax - yMin) < 1e-6) {
      yMax = yMin + 10;
    } else {
      const step = niceStep((yMax - yMin) * 1.08 / intervals);
      yMin = Math.floor(yMin / step) * step;
      if (minVal >= 0 && yMin < 0) yMin = 0;
      yMax = yMin + step * intervals;
      while (yMax < maxVal) yMax += step;
    }
    const tickCount = intervals + 1;
    for (let i = 0; i < tickCount; i += 1) {
      const v = yMin + ((yMax - yMin) * i) / (tickCount - 1);
      yTicks.push(formatAxisNum(v));
    }
  }
  if (Math.abs(yMax - yMin) < 1e-6) yMax = yMin + 1;

  // Legend row at top of content box
  const legendH = 26;
  const yLabelText = sanitizeAscii(data?.yLabel || '');
  const xLabelText = sanitizeAscii(data?.xLabel || '');

  if (yLabelText) {
    canvas.drawText(yLabelText, box.x, box.y + 4, p.secondary, {
      scale: 1,
      maxWidth: Math.floor(box.w * 0.36),
    });
  }

  // Right-aligned series legend
  let legendRight = box.x + box.w;
  for (let i = seriesList.length - 1; i >= 0; i -= 1) {
    const s = seriesList[i] || {};
    const name = sanitizeAscii(s.name || `S${i + 1}`);
    const clipped = truncateText(name, 140, 1);
    const m = measureText(clipped, 1);
    const itemW = m.width + 28;
    if (legendRight - itemW < box.x + Math.floor(box.w * 0.32)) break;

    const itemX = legendRight - itemW;
    const midY = box.y + 8;
    const isDashed = s.dashed != null ? Boolean(s.dashed) : i % 2 === 1;
    const lineColor = i === 0 ? p.primary : p.secondary;
    if (isDashed) {
      canvas.drawDashedLine(itemX, midY, itemX + 20, midY, lineColor, { dash: 4, gap: 3, thickness: 2 });
    } else {
      canvas.drawLine(itemX, midY, itemX + 20, midY, lineColor, 2);
    }
    drawSeriesMarker(canvas, i, itemX + 10, midY, p);
    canvas.drawText(clipped, itemX + 26, box.y + 4, p.primary, { scale: 1 });
    legendRight = itemX - 16;
  }

  // Compute plot margins
  let maxYTickW = 32;
  for (const yt of yTicks) {
    maxYTickW = Math.max(maxYTickW, measureText(yt, 1).width);
  }
  const marginL = clamp(maxYTickW + 14, 42, 92);
  const marginR = 18;
  const marginT = legendH + 4;
  const marginB = xLabelText ? 38 : 24;

  const plotX = box.x + marginL;
  const plotY = box.y + marginT;
  const plotW = Math.max(80, box.w - marginL - marginR);
  const plotH = Math.max(60, box.h - marginT - marginB);

  // Plot subtle background frame
  canvas.fillRect(plotX, plotY, plotW, plotH, p.bg);

  // Horizontal gridlines & Y ticks
  const yCount = Math.max(2, yTicks.length);
  for (let i = 0; i < yCount; i += 1) {
    const frac = i / (yCount - 1);
    const gy = Math.round(plotY + plotH - frac * plotH);
    canvas.fillRect(plotX, gy, plotW, 1, i === 0 ? p.primary : p.hairline);
    canvas.fillRect(plotX - 4, gy, 4, 1, p.primary);
    canvas.drawText(yTicks[i] || '', plotX - 8, gy - 3, p.secondary, {
      scale: 1,
      align: 'right',
      maxWidth: marginL - 10,
    });
  }

  // Vertical X ticks & labels
  const numX = Math.max(2, maxPoints);
  const stepSkip = Math.max(1, Math.ceil((numX * 48) / plotW));
  for (let i = 0; i < numX; i += 1) {
    const gx = Math.round(plotX + (i / (numX - 1)) * plotW);
    canvas.fillRect(gx, plotY + plotH, 1, 5, p.primary);
    if (i > 0 && i < numX - 1) {
      canvas.drawDashedLine(gx, plotY, gx, plotY + plotH, p.hairline, { dash: 2, gap: 6, thickness: 1 });
    }
    if (i % stepSkip === 0 || i === numX - 1) {
      const lbl = xTicks[i] != null ? sanitizeAscii(xTicks[i]) : String(i);
      const align = i === 0 ? 'left' : i === numX - 1 ? 'right' : 'center';
      canvas.drawText(lbl, gx, plotY + plotH + 8, p.secondary, {
        scale: 1,
        align,
        maxWidth: Math.max(36, Math.floor(plotW / Math.min(numX, 6))),
      });
    }
  }

  // Crisp 2px axes
  canvas.fillRect(plotX, plotY, 2, plotH + 1, p.primary);
  canvas.fillRect(plotX, plotY + plotH - 1, plotW, 2, p.primary);

  if (xLabelText) {
    canvas.drawText(xLabelText, plotX + plotW / 2, plotY + plotH + 24, p.secondary, {
      scale: 1,
      align: 'center',
      maxWidth: plotW,
    });
  }

  // Map data points to pixel coords
  const mappedSeries = seriesList.map((s) => {
    const pts = Array.isArray(s?.points) ? s.points : [];
    const denom = Math.max(1, (pts.length > 1 ? pts.length : numX) - 1);
    return pts.map((v, idx) => {
      const px = Math.round(plotX + (idx / denom) * plotW);
      const normY = Number.isFinite(v) ? clamp((v - yMin) / (yMax - yMin), 0, 1) : 0;
      const py = Math.round(plotY + plotH - normY * plotH);
      return { x: px, y: py, val: v, valid: Number.isFinite(v) };
    });
  });

  // Draw polylines then markers
  for (let sIdx = 0; sIdx < seriesList.length; sIdx += 1) {
    const s = seriesList[sIdx] || {};
    const pts = mappedSeries[sIdx];
    const isDashed = s.dashed != null ? Boolean(s.dashed) : sIdx % 2 === 1;
    const lineColor = sIdx === 0 ? p.primary : p.secondary;
    const lineThickness = sIdx === 0 ? 2 : 2;

    for (let i = 1; i < pts.length; i += 1) {
      if (!pts[i - 1].valid || !pts[i].valid) continue;
      if (isDashed) {
        canvas.drawDashedLine(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, lineColor, {
          dash: 6,
          gap: 4,
          thickness: lineThickness,
        });
      } else {
        canvas.drawLine(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, lineColor, lineThickness);
      }
    }

    for (let i = 0; i < pts.length; i += 1) {
      if (!pts[i].valid) continue;
      drawSeriesMarker(canvas, sIdx, pts[i].x, pts[i].y, p);
    }
  }

  // Highlight callout
  const hl = data?.highlight;
  if (hl && Number.isInteger(hl.seriesIdx) && Number.isInteger(hl.pointIdx)) {
    const target = mappedSeries[hl.seriesIdx]?.[hl.pointIdx];
    if (target && target.valid) {
      canvas.drawCircle(target.x, target.y, 9, p.primary, 2);
      const label = sanitizeAscii(hl.label || formatAxisNum(target.val));
      const maxCalloutW = Math.min(220, Math.floor(plotW * 0.45));
      const clipped = truncateText(label, maxCalloutW - 14, 1);
      const tm = measureText(clipped, 1);
      const cw = tm.width + 14;
      const ch = tm.height + 10;

      const placeLeft = target.x + cw + 22 > plotX + plotW;
      const placeBelow = target.y - ch - 18 < plotY;
      const cx = placeLeft
        ? clamp(target.x - cw - 16, plotX + 4, plotX + plotW - cw - 4)
        : clamp(target.x + 16, plotX + 4, plotX + plotW - cw - 4);
      const cy = placeBelow
        ? clamp(target.y + 16, plotY + 4, plotY + plotH - ch - 4)
        : clamp(target.y - ch - 14, plotY + 4, plotY + plotH - ch - 4);

      const anchorX = placeLeft ? cx + cw : cx;
      const anchorY = cy + Math.floor(ch / 2);
      canvas.drawLine(target.x, target.y, anchorX, anchorY, p.primary, 1);
      canvas.fillRect(cx, cy, cw, ch, p.inkFill);
      canvas.strokeRect(cx, cy, cw, ch, p.primary, 1);
      canvas.drawText(clipped, cx + 7, cy + 5, p.inkText, { scale: 1 });
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Bar Comparison Diagram
// ---------------------------------------------------------------------------

function renderBarComparison(canvas, box, data, p) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const unit = sanitizeAscii(data?.unit ?? '');
  if (items.length === 0) {
    canvas.drawText('NO COMPARISON ITEMS SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  let maxVal = Number.isFinite(data?.maxValue) && data.maxValue > 0 ? data.maxValue : 0;
  for (const it of items) {
    if (Number.isFinite(it?.value) && it.value > maxVal) maxVal = it.value;
  }
  if (maxVal <= 0) maxVal = 100;

  const labelColW = clamp(Math.round(box.w * 0.27), 90, 230);
  const valueColW = clamp(Math.round(box.w * 0.21), 76, 180);
  const colGap = 14;
  const trackX = box.x + labelColW + colGap;
  const trackW = Math.max(80, box.w - labelColW - valueColW - colGap * 2);

  const topRulerH = 18;
  const botRulerH = 18;
  const plotY = box.y + topRulerH;
  const plotH = Math.max(60, box.h - topRulerH - botRulerH);

  // Subtle vertical scale gridlines (0, 25%, 50%, 75%, 100%)
  for (let i = 0; i <= 4; i += 1) {
    const gx = trackX + Math.round((i / 4) * trackW);
    canvas.fillRect(gx, plotY, 1, plotH, i === 0 ? p.primary : p.hairline);
    const valText = `${formatAxisNum((maxVal * i) / 4)}${i === 4 && unit ? ` ${unit}` : ''}`;
    const align = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
    canvas.drawText(valText, gx, plotY + plotH + 6, p.muted, { scale: 1, align });
  }

  if (unit) {
    canvas.drawText(`UNIT: ${unit.toUpperCase()}`, box.x + box.w, box.y + 2, p.muted, {
      scale: 1,
      align: 'right',
    });
  }

  // Row spacing
  const rowCount = items.length;
  const slotH = Math.floor(plotH / rowCount);
  const barH = clamp(Math.floor(slotH * 0.56), 14, 34);

  for (let i = 0; i < rowCount; i += 1) {
    const it = items[i] || {};
    const slotY = plotY + i * slotH;
    const by = Math.round(slotY + (slotH - barH) / 2);
    const val = Number.isFinite(it.value) ? Math.max(0, it.value) : 0;
    const frac = clamp(val / maxVal, 0, 1);
    const isAccent = Boolean(it.accent);

    // Label on left
    const labelText = sanitizeAscii(it.label ?? `Item ${i + 1}`);
    const noteText = sanitizeAscii(it.note ?? '');
    const labelScale = pickFittingScale(labelText, labelColW - 2, slotH >= 36 ? 2 : 1, 1);
    const labelY = Math.round(by + (barH - 7 * labelScale) / 2);
    canvas.drawText(labelText, box.x + labelColW, labelY, isAccent ? p.primary : p.secondary, {
      scale: labelScale,
      align: 'right',
      maxWidth: labelColW,
    });

    // Bar track
    canvas.fillRect(trackX + 1, by, Math.max(1, trackW - 1), barH, p.subtleFill);
    canvas.strokeRect(trackX, by, trackW, barH, p.hairline, 1);

    // Value bar
    const fillW = Math.max(val > 0 ? 3 : 0, Math.round(frac * trackW));
    if (fillW > 0) {
      if (isAccent) {
        canvas.fillRect(trackX, by, fillW, barH, p.inkFill);
        canvas.strokeRect(trackX, by, fillW, barH, p.primary, 1);
      } else {
        canvas.fillRect(trackX, by, fillW, barH, p.barMuted);
        canvas.strokeRect(trackX, by, fillW, barH, p.primary, 1);
      }
    }

    // Right-aligned exact value + optional note
    const valStr = `${formatExactNum(val)}${unit ? ` ${unit}` : ''}`;
    const valScale = pickFittingScale(valStr, valueColW, slotH >= 46 ? 2 : 1, 1);
    if (noteText && slotH >= 28) {
      const totalH = 7 * valScale + 4 + 7;
      const vy = Math.round(slotY + (slotH - totalH) / 2);
      canvas.drawText(valStr, box.x + box.w, vy, isAccent ? p.primary : p.secondary, {
        scale: valScale,
        align: 'right',
        maxWidth: valueColW,
      });
      canvas.drawText(noteText, box.x + box.w, vy + 7 * valScale + 4, p.muted, {
        scale: 1,
        align: 'right',
        maxWidth: valueColW,
      });
    } else {
      const combined = noteText ? `${valStr} (${noteText})` : valStr;
      const vy = Math.round(by + (barH - 7 * valScale) / 2);
      canvas.drawText(combined, box.x + box.w, vy, isAccent ? p.primary : p.secondary, {
        scale: valScale,
        align: 'right',
        maxWidth: valueColW,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// 5. State Machine Diagram
// ---------------------------------------------------------------------------

function renderStateMachine(canvas, box, data, p) {
  canvas.drawDotGrid(box.x, box.y, box.w, box.h, p.hairline, 24);

  const rawStates = Array.isArray(data?.states) ? data.states : [];
  const rawTransitions = Array.isArray(data?.transitions) ? data.transitions : [];
  if (rawStates.length === 0) {
    canvas.drawText('NO STATES SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  const nodeW = clamp(Math.round(box.w / Math.max(3.6, Math.sqrt(rawStates.length) * 2.2)), 96, 176);
  const nodeH = clamp(Math.round(box.h * 0.19), 40, 62);
  const marginX = Math.ceil(nodeW / 2) + 12;
  const marginY = Math.ceil(nodeH / 2) + 16;
  const usableW = Math.max(10, box.w - marginX * 2);
  const usableH = Math.max(10, box.h - marginY * 2);

  const labelToIdx = new Map();
  const nodes = rawStates.map((st, idx) => {
    const label = sanitizeAscii(st?.label ?? `S${idx}`);
    labelToIdx.set(label, idx);
    const nx = Number.isFinite(st?.x) ? clamp(st.x, 0, 1) : rawStates.length === 1 ? 0.5 : idx / (rawStates.length - 1);
    const ny = Number.isFinite(st?.y) ? clamp(st.y, 0, 1) : 0.5;
    const cx = Math.round(box.x + marginX + nx * usableW);
    const cy = Math.round(box.y + marginY + ny * usableH);
    return {
      label,
      sub: sanitizeAscii(st?.sub ?? ''),
      primary: Boolean(st?.primary),
      cx,
      cy,
      x: Math.round(cx - nodeW / 2),
      y: Math.round(cy - nodeH / 2),
      w: nodeW,
      h: nodeH,
    };
  });

  const resolveStateIdx = (ref) => {
    if (Number.isInteger(ref) && ref >= 0 && ref < nodes.length) return ref;
    if (typeof ref === 'string') {
      const idx = labelToIdx.get(sanitizeAscii(ref));
      if (idx != null) return idx;
    }
    return -1;
  };

  // Detect bidirectional edges so we can offset parallel arrows cleanly
  const edgePairs = new Set();
  const resolved = [];
  for (const tr of rawTransitions) {
    const fromIdx = resolveStateIdx(tr?.from);
    const toIdx = resolveStateIdx(tr?.to);
    if (fromIdx < 0 || toIdx < 0) continue;
    edgePairs.add(`${fromIdx}->${toIdx}`);
    resolved.push({ fromIdx, toIdx, label: sanitizeAscii(tr?.label ?? '') });
  }

  const labelQueue = [];

  for (const tr of resolved) {
    const from = nodes[tr.fromIdx];
    const to = nodes[tr.toIdx];

    if (tr.fromIdx === tr.toIdx) {
      // Clean self-loop above the state box
      const loopH = 22;
      const lx1 = from.cx - Math.min(22, Math.floor(from.w * 0.25));
      const lx2 = from.cx + Math.min(22, Math.floor(from.w * 0.25));
      const topY = Math.max(box.y + 8, from.y - loopH);
      canvas.drawLine(lx1, from.y, lx1, topY, p.primary, 2);
      canvas.drawLine(lx1, topY, lx2, topY, p.primary, 2);
      canvas.drawArrow(lx2, topY, lx2, from.y, p.primary, {
        thickness: 2,
        headLength: 8,
        headWidth: 6,
      });
      if (tr.label) labelQueue.push({ text: tr.label, x: from.cx, y: topY - 4 });
      continue;
    }

    const isBidirectional = edgePairs.has(`${tr.toIdx}->${tr.fromIdx}`);
    const dx = to.cx - from.cx;
    const dy = to.cy - from.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const offset = isBidirectional ? 9 : 0;

    const sxCenter = from.cx + nx * offset;
    const syCenter = from.cy + ny * offset;
    const exCenter = to.cx + nx * offset;
    const eyCenter = to.cy + ny * offset;

    const p0 = clipSegmentToRect(sxCenter, syCenter, exCenter, eyCenter, from);
    const p1 = clipSegmentToRect(exCenter, eyCenter, sxCenter, syCenter, to);

    canvas.drawArrow(p0.x, p0.y, p1.x, p1.y, p.primary, {
      thickness: 2,
      headLength: 9,
      headWidth: 6,
    });

    if (tr.label) {
      const tPos = isBidirectional ? 0.42 : 0.5;
      const mx = p0.x + (p1.x - p0.x) * tPos + nx * (isBidirectional ? 15 : 0);
      const my = p0.y + (p1.y - p0.y) * tPos + ny * (isBidirectional ? 15 : 0);
      labelQueue.push({ text: tr.label, x: mx, y: my });
    }
  }

  // Render state nodes
  for (const st of nodes) {
    if (st.primary) {
      // Double-bordered primary state
      canvas.drawRoundedRect(st.x, st.y, st.w, st.h, 6, {
        fill: p.bg,
        stroke: p.primary,
        strokeWidth: 2,
      });
      canvas.drawRoundedRect(st.x + 4, st.y + 4, st.w - 8, st.h - 8, 3, {
        fill: p.inkFill,
        stroke: p.primary,
        strokeWidth: 1,
      });
    } else {
      canvas.drawRoundedRect(st.x, st.y, st.w, st.h, 6, {
        fill: p.subtleFill,
        stroke: p.primary,
        strokeWidth: 2,
      });
    }

    const titleColor = st.primary ? p.inkText : p.primary;
    const subColor = st.primary ? p.inkSubText : p.secondary;
    const maxTextW = Math.max(24, st.w - 18);
    const hasSub = Boolean(st.sub) && st.h >= 42;
    const tScale = pickFittingScale(st.label, maxTextW, st.h >= 50 ? 2 : 1, 1);

    if (hasSub) {
      const totalH = 7 * tScale + 5 + 7;
      const ty = Math.round(st.y + (st.h - totalH) / 2);
      canvas.drawText(st.label, st.cx, ty, titleColor, {
        scale: tScale,
        align: 'center',
        maxWidth: maxTextW,
        clipRect: st,
      });
      canvas.drawText(st.sub, st.cx, ty + 7 * tScale + 5, subColor, {
        scale: 1,
        align: 'center',
        maxWidth: maxTextW,
        clipRect: st,
      });
    } else {
      const ty = Math.round(st.y + (st.h - 7 * tScale) / 2);
      canvas.drawText(st.label, st.cx, ty, titleColor, {
        scale: tScale,
        align: 'center',
        maxWidth: maxTextW,
        clipRect: st,
      });
    }
  }

  for (const lbl of labelQueue) {
    drawEdgeLabelPill(canvas, lbl.text, lbl.x, lbl.y, p, box, 1);
  }
}

// ---------------------------------------------------------------------------
// 6. Terminal Card Diagram
// ---------------------------------------------------------------------------

function renderTerminalCard(canvas, box, data, p) {
  const cmd = sanitizeAscii(data?.cmd ?? 'status --verbose');
  const lines = Array.isArray(data?.lines) ? data.lines : [];
  const metrics = Array.isArray(data?.metrics) ? data.metrics : [];

  const hasMetrics = metrics.length > 0;
  const metricsH = hasMetrics ? clamp(Math.round(box.h * 0.28), 64, 96) : 0;
  const metricsGap = hasMetrics ? 12 : 0;
  const termH = Math.max(80, box.h - metricsH - metricsGap);

  // Outer terminal frame
  canvas.fillRect(box.x, box.y, box.w, termH, p.bg);
  canvas.strokeRect(box.x, box.y, box.w, termH, p.primary, 2);

  // Top chrome header bar
  const chromeH = 26;
  canvas.fillRect(box.x + 2, box.y + 2, box.w - 4, chromeH, p.subtleFill);
  canvas.fillRect(box.x + 2, box.y + chromeH + 2, box.w - 4, 1, p.hairline);

  // Monochrome window dots
  const dotY = box.y + Math.floor(chromeH / 2) + 2;
  canvas.fillCircle(box.x + 16, dotY, 4, p.primary);
  canvas.drawCircle(box.x + 30, dotY, 4, p.secondary, 1);
  canvas.drawCircle(box.x + 44, dotY, 4, p.secondary, 1);
  canvas.drawText('SESSION // MONOSPACE READOUT', box.x + 60, dotY - 3, p.muted, {
    scale: 1,
    maxWidth: Math.max(40, box.w - 130),
  });
  canvas.drawText('[READY]', box.x + box.w - 12, dotY - 3, p.secondary, {
    scale: 1,
    align: 'right',
  });

  // Command bar
  let cy = box.y + chromeH + 12;
  const padX = 16;
  const cmdScale = box.w >= 640 && termH >= 150 ? 2 : 1;
  const prefixW = measureText('$', cmdScale).width + 6 * cmdScale;
  canvas.drawText('$', box.x + padX, cy, p.secondary, { scale: cmdScale });
  canvas.drawText(cmd, box.x + padX + prefixW, cy, p.primary, {
    scale: cmdScale,
    maxWidth: Math.max(40, box.w - padX * 2 - prefixW),
  });
  cy += 7 * cmdScale + 10;

  canvas.fillRect(box.x + padX, cy, box.w - padX * 2, 1, p.hairline);
  cy += 10;

  // Log lines
  const logBottom = box.y + termH - 10;
  const availLogH = Math.max(12, logBottom - cy);
  const lineScale = box.w >= 720 && lines.length <= 6 && availLogH >= lines.length * 24 ? 2 : 1;
  const lineStep = 7 * lineScale + (lineScale === 2 ? 10 : 7);
  const maxVisibleLines = Math.max(1, Math.floor(availLogH / lineStep));
  const gutterW = 24 * lineScale;

  for (let i = 0; i < Math.min(lines.length, maxVisibleLines); i += 1) {
    const rawLine = sanitizeAscii(lines[i]);
    const isLastTruncated = i === maxVisibleLines - 1 && lines.length > maxVisibleLines;
    const textToDraw = isLastTruncated ? `... (${lines.length - i} more lines)` : rawLine;
    const idxStr = String(i + 1).padStart(2, '0');
    canvas.drawText(idxStr, box.x + padX, cy, p.muted, { scale: lineScale });

    const isEmphasized =
      /^(\[\+\]|OK|PASS|DONE|=>|TOTAL|SUMMARY)/i.test(rawLine) || rawLine.includes('->');
    const lineColor = isLastTruncated ? p.muted : isEmphasized ? p.primary : p.secondary;
    canvas.drawText(textToDraw, box.x + padX + gutterW, cy, lineColor, {
      scale: lineScale,
      maxWidth: Math.max(40, box.w - padX * 2 - gutterW),
    });
    cy += lineStep;
  }

  // Bottom metric cards
  if (hasMetrics) {
    const my = box.y + termH + metricsGap;
    const count = Math.min(4, metrics.length);
    const gap = 12;
    const cardW = Math.floor((box.w - gap * (count - 1)) / count);

    for (let i = 0; i < count; i += 1) {
      const m = metrics[i] || {};
      const cx = box.x + i * (cardW + gap);
      const cw = i === count - 1 ? box.x + box.w - cx : cardW;

      canvas.fillRect(cx, my, cw, metricsH, p.subtleFill);
      canvas.strokeRect(cx, my, cw, metricsH, p.primary, 1);
      // Top accent strip
      canvas.fillRect(cx, my, cw, 3, p.primary);

      const mPad = 10;
      const innerCardW = Math.max(20, cw - mPad * 2);
      const mLabel = sanitizeAscii(m.label ?? `METRIC ${i + 1}`).toUpperCase();
      const mVal = sanitizeAscii(m.value ?? '-');

      canvas.drawText(mLabel, cx + mPad, my + 10, p.secondary, {
        scale: 1,
        maxWidth: innerCardW,
      });

      const valScale = pickFittingScale(mVal, innerCardW, metricsH >= 72 ? 2 : 1, 1);
      canvas.drawText(mVal, cx + mPad, my + 24, p.primary, {
        scale: valScale,
        maxWidth: innerCardW,
      });

      if (Number.isFinite(m.barPct)) {
        const pct = clamp(m.barPct, 0, 100);
        const barH = 8;
        const barY = my + metricsH - mPad - barH;
        canvas.fillRect(cx + mPad, barY, innerCardW, barH, p.bg);
        canvas.strokeRect(cx + mPad, barY, innerCardW, barH, p.hairline, 1);
        const fillW = Math.round((pct / 100) * innerCardW);
        if (fillW > 0) {
          canvas.fillRect(cx + mPad, barY, fillW, barH, p.inkFill);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 7. Algorithm Grid Diagram
// ---------------------------------------------------------------------------

function renderAlgorithmGrid(canvas, box, data, p) {
  const cols = Array.isArray(data?.cols) ? data.cols : [];
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const cells = Array.isArray(data?.cells) ? data.cells : [];
  const highlights = Array.isArray(data?.highlights) ? data.highlights : [];
  const caption = sanitizeAscii(data?.caption ?? '');

  const nCols = Math.max(cols.length, ...cells.map((r) => (Array.isArray(r) ? r.length : 0)), 0);
  const nRows = Math.max(rows.length, cells.length, 0);

  if (nCols === 0 || nRows === 0) {
    canvas.drawText('NO MATRIX DATA SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  const hlSet = new Set();
  for (const h of highlights) {
    if (Array.isArray(h) && h.length >= 2) {
      hlSet.add(`${h[0]},${h[1]}`);
    }
  }

  const captionH = caption ? 28 : 0;
  const gridAvailH = Math.max(60, box.h - captionH);

  const rowHeaderW = clamp(Math.round(box.w * 0.14), 56, 130);
  const colHeaderH = clamp(Math.round(gridAvailH / (nRows + 1)), 24, 42);
  const cellW = Math.max(24, Math.floor((box.w - rowHeaderW) / nCols));
  const cellH = Math.max(22, Math.floor((gridAvailH - colHeaderH) / nRows));

  const gridW = rowHeaderW + cellW * nCols;
  const gridH = colHeaderH + cellH * nRows;
  const gx = box.x + Math.floor((box.w - gridW) / 2);
  const gy = box.y + Math.floor((gridAvailH - gridH) / 2);

  // Corner header
  canvas.fillRect(gx, gy, rowHeaderW, colHeaderH, p.midFill);
  canvas.drawText('R\\C', gx + rowHeaderW / 2, gy + Math.floor((colHeaderH - 7) / 2), p.primary, {
    scale: 1,
    align: 'center',
    maxWidth: rowHeaderW - 8,
  });

  // Column headers
  for (let c = 0; c < nCols; c += 1) {
    const cx = gx + rowHeaderW + c * cellW;
    canvas.fillRect(cx, gy, cellW, colHeaderH, p.subtleFill);
    const lbl = sanitizeAscii(cols[c] ?? `C${c}`);
    const sc = pickFittingScale(lbl, cellW - 8, cellH >= 34 && cellW >= 64 ? 2 : 1, 1);
    canvas.drawText(lbl, cx + cellW / 2, gy + Math.floor((colHeaderH - 7 * sc) / 2), p.primary, {
      scale: sc,
      align: 'center',
      maxWidth: cellW - 6,
    });
  }

  // Row headers + cells
  for (let r = 0; r < nRows; r += 1) {
    const ry = gy + colHeaderH + r * cellH;
    canvas.fillRect(gx, ry, rowHeaderW, cellH, p.subtleFill);
    const rLbl = sanitizeAscii(rows[r] ?? `R${r}`);
    const rSc = pickFittingScale(rLbl, rowHeaderW - 10, cellH >= 34 && rowHeaderW >= 72 ? 2 : 1, 1);
    canvas.drawText(rLbl, gx + rowHeaderW / 2, ry + Math.floor((cellH - 7 * rSc) / 2), p.primary, {
      scale: rSc,
      align: 'center',
      maxWidth: rowHeaderW - 8,
    });

    const rowData = Array.isArray(cells[r]) ? cells[r] : [];
    for (let c = 0; c < nCols; c += 1) {
      const cx = gx + rowHeaderW + c * cellW;
      const isHl = hlSet.has(`${r},${c}`);
      const val = sanitizeAscii(rowData[c] ?? '');
      canvas.fillRect(cx, ry, cellW, cellH, isHl ? p.inkFill : p.bg);

      if (isHl && cellW >= 18 && cellH >= 18) {
        canvas.strokeRect(cx + 2, ry + 2, cellW - 4, cellH - 4, p.inkSubText, 1);
      }

      if (val) {
        const sc = pickFittingScale(val, cellW - 8, cellH >= 34 && cellW >= 54 ? 2 : 1, 1);
        canvas.drawText(val, cx + cellW / 2, ry + Math.floor((cellH - 7 * sc) / 2), isHl ? p.inkText : p.primary, {
          scale: sc,
          align: 'center',
          maxWidth: cellW - 6,
          clipRect: { x: cx + 2, y: ry + 2, w: Math.max(0, cellW - 4), h: Math.max(0, cellH - 4) },
        });
      }
    }
  }

  // Gridlines
  for (let c = 1; c < nCols; c += 1) {
    const x = gx + rowHeaderW + c * cellW;
    canvas.fillRect(x, gy, 1, gridH, p.hairline);
  }
  for (let r = 1; r < nRows; r += 1) {
    const y = gy + colHeaderH + r * cellH;
    canvas.fillRect(gx, y, gridW, 1, p.hairline);
  }

  // Header dividers (2px bold)
  canvas.fillRect(gx, gy + colHeaderH, gridW, 2, p.primary);
  canvas.fillRect(gx + rowHeaderW, gy, 2, gridH, p.primary);

  // Outer frame
  canvas.strokeRect(gx, gy, gridW, gridH, p.primary, 2);

  // Caption bar
  if (caption) {
    const capY = box.y + box.h - 18;
    canvas.fillRect(gx, capY, 6, 7, p.primary);
    canvas.drawText(caption, gx + 12, capY, p.secondary, {
      scale: 1,
      maxWidth: Math.max(60, gridW - 12),
    });
  }
}

// ---------------------------------------------------------------------------
// 8. Formula Card Diagram
// ---------------------------------------------------------------------------

function renderFormulaCard(canvas, box, data, p) {
  const equations = Array.isArray(data?.equations) ? data.equations : [];
  const notes = Array.isArray(data?.notes) ? data.notes : [];
  const table = data?.table && typeof data.table === 'object' ? data.table : null;
  const tableHeaders = Array.isArray(table?.headers) ? table.headers : [];
  const tableRows = Array.isArray(table?.rows) ? table.rows : [];
  const hasTable = tableHeaders.length > 0 || tableRows.length > 0;
  const hasNotes = notes.length > 0;
  const hasBottom = hasNotes || hasTable;

  if (equations.length === 0 && !hasBottom) {
    canvas.drawText('NO FORMULAS SPECIFIED', box.x + box.w / 2, box.y + box.h / 2, p.muted, {
      scale: 2,
      align: 'center',
      maxWidth: box.w - 16,
    });
    return;
  }

  // Allocate height between equation blocks and bottom section
  const eqShare = !hasBottom ? 1 : equations.length >= 3 ? 0.54 : 0.46;
  const eqAreaH = equations.length > 0 ? Math.max(64, Math.floor(box.h * eqShare)) : 0;
  const eqGap = 10;

  let cursorY = box.y;

  if (equations.length > 0) {
    const cardH = clamp(
      Math.floor((eqAreaH - eqGap * (equations.length - 1)) / equations.length),
      34,
      74
    );
    for (let i = 0; i < equations.length; i += 1) {
      const eq = equations[i] || {};
      const ey = cursorY + i * (cardH + eqGap);
      canvas.fillRect(box.x, ey, box.w, cardH, p.subtleFill);
      canvas.strokeRect(box.x, ey, box.w, cardH, p.hairline, 1);
      // Bold editorial left bar
      canvas.fillRect(box.x, ey, 5, cardH, p.inkFill);

      const label = sanitizeAscii(eq.label ?? `EQ.${i + 1}`).toUpperCase();
      const expr = sanitizeAscii(eq.expr ?? '');
      const padL = 16;
      const innerW = Math.max(40, box.w - padL - 14);

      if (cardH >= 48) {
        canvas.drawText(label, box.x + padL, ey + 8, p.secondary, {
          scale: 1,
          maxWidth: innerW,
        });
        const exprScale = pickFittingScale(expr, innerW, 2, 1);
        const exprY = ey + 22 + Math.max(0, Math.floor((cardH - 28 - 7 * exprScale) / 2));
        canvas.drawText(expr, box.x + padL, exprY, p.primary, {
          scale: exprScale,
          maxWidth: innerW,
        });
      } else {
        const lblW = Math.min(140, Math.floor(innerW * 0.3));
        canvas.drawText(label, box.x + padL, ey + Math.floor((cardH - 7) / 2), p.secondary, {
          scale: 1,
          maxWidth: lblW,
        });
        const exprX = box.x + padL + lblW + 10;
        const exprMaxW = Math.max(40, box.x + box.w - exprX - 10);
        const exprScale = pickFittingScale(expr, exprMaxW, 2, 1);
        canvas.drawText(expr, exprX, ey + Math.floor((cardH - 7 * exprScale) / 2), p.primary, {
          scale: exprScale,
          maxWidth: exprMaxW,
        });
      }
    }
    cursorY += equations.length * cardH + (equations.length - 1) * eqGap + 14;
  }

  if (!hasBottom) return;

  const botY = cursorY;
  const botH = Math.max(40, box.y + box.h - botY);
  const sideBySide = hasNotes && hasTable && box.w >= 620;

  // Render notes helper
  const drawNotesPanel = (nx, ny, nw, nh) => {
    canvas.drawText('NOTES', nx, ny, p.muted, { scale: 1 });
    canvas.fillRect(nx, ny + 11, nw, 1, p.hairline);
    let ly = ny + 18;
    const maxY = ny + nh;
    for (let i = 0; i < notes.length; i += 1) {
      if (ly + 8 > maxY) break;
      const lines = wrapTextLines(notes[i], Math.max(40, nw - 16), 1, 2);
      if (!lines.length) continue;
      canvas.fillRect(nx + 2, ly + 1, 5, 5, p.primary);
      for (let li = 0; li < lines.length; li += 1) {
        if (ly + 8 > maxY) break;
        canvas.drawText(lines[li], nx + 14, ly, li === 0 ? p.primary : p.secondary, {
          scale: 1,
          maxWidth: nw - 14,
        });
        ly += 12;
      }
      ly += 4;
    }
  };

  // Render table helper
  const drawTablePanel = (tx, ty, tw, th) => {
    const colCount = Math.max(
      tableHeaders.length,
      ...tableRows.map((r) => (Array.isArray(r) ? r.length : 0)),
      1
    );
    const totalRows = (tableHeaders.length > 0 ? 1 : 0) + tableRows.length;
    if (totalRows === 0) return;

    const rowH = clamp(Math.floor(th / totalRows), 18, 30);
    const visibleDataRows = Math.max(
      0,
      Math.min(tableRows.length, Math.floor((th - (tableHeaders.length > 0 ? rowH : 0)) / rowH))
    );
    const actualH = (tableHeaders.length > 0 ? rowH : 0) + visibleDataRows * rowH;
    const colW = Math.floor(tw / colCount);

    let ry = ty;
    if (tableHeaders.length > 0) {
      canvas.fillRect(tx, ry, tw, rowH, p.inkFill);
      for (let c = 0; c < colCount; c += 1) {
        const cx = tx + c * colW;
        const cw = c === colCount - 1 ? tx + tw - cx : colW;
        const hText = sanitizeAscii(tableHeaders[c] ?? '');
        canvas.drawText(hText, cx + 8, ry + Math.floor((rowH - 7) / 2), p.inkText, {
          scale: 1,
          maxWidth: Math.max(12, cw - 12),
        });
      }
      ry += rowH;
    }

    for (let r = 0; r < visibleDataRows; r += 1) {
      const rowData = Array.isArray(tableRows[r]) ? tableRows[r] : [];
      canvas.fillRect(tx, ry, tw, rowH, r % 2 === 0 ? p.bg : p.subtleFill);
      for (let c = 0; c < colCount; c += 1) {
        const cx = tx + c * colW;
        const cw = c === colCount - 1 ? tx + tw - cx : colW;
        const cellText = sanitizeAscii(rowData[c] ?? '');
        canvas.drawText(cellText, cx + 8, ry + Math.floor((rowH - 7) / 2), c === 0 ? p.primary : p.secondary, {
          scale: 1,
          maxWidth: Math.max(12, cw - 12),
        });
        if (c > 0) canvas.fillRect(cx, ry, 1, rowH, p.hairline);
      }
      canvas.fillRect(tx, ry, tw, 1, p.hairline);
      ry += rowH;
    }

    canvas.strokeRect(tx, ty, tw, actualH, p.primary, 2);
  };

  if (sideBySide) {
    const gap = 18;
    const notesW = Math.floor((box.w - gap) * 0.43);
    const tableW = box.w - gap - notesW;
    drawNotesPanel(box.x, botY, notesW, botH);
    drawTablePanel(box.x + notesW + gap, botY, tableW, botH);
  } else if (hasNotes && hasTable) {
    const notesH = Math.max(36, Math.floor(botH * 0.42));
    drawNotesPanel(box.x, botY, box.w, notesH);
    drawTablePanel(box.x, botY + notesH + 8, box.w, Math.max(36, botH - notesH - 8));
  } else if (hasNotes) {
    drawNotesPanel(box.x, botY, box.w, botH);
  } else if (hasTable) {
    drawTablePanel(box.x, botY, box.w, botH);
  }
}

// ---------------------------------------------------------------------------
// Deterministic Cache & Main Entrypoint
// ---------------------------------------------------------------------------

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const parts = [];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = value[k];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${stableStringify(v)}`);
  }
  return `{${parts.join(',')}}`;
}

const DIAGRAM_CACHE = new Map();

const RENDERERS = {
  architecture: renderArchitecture,
  memory_layout: renderMemoryLayout,
  benchmark_curve: renderBenchmarkCurve,
  bar_comparison: renderBarComparison,
  state_machine: renderStateMachine,
  terminal_card: renderTerminalCard,
  algorithm_grid: renderAlgorithmGrid,
  formula_card: renderFormulaCard,
};

export function renderTechDiagramPng(spec = {}) {
  const safeSpec = spec && typeof spec === 'object' ? spec : {};
  const width = clamp(
    Number.isFinite(safeSpec.width) ? Math.round(safeSpec.width) : DEFAULT_WIDTH,
    MIN_DIM,
    MAX_DIM
  );
  const height = clamp(
    Number.isFinite(safeSpec.height) ? Math.round(safeSpec.height) : DEFAULT_HEIGHT,
    MIN_DIM,
    MAX_DIM
  );
  const themeName = safeSpec.theme === 'dark' ? 'dark' : 'light';
  const kind = typeof safeSpec.kind === 'string' && RENDERERS[safeSpec.kind] ? safeSpec.kind : 'architecture';

  const normalizedSpec = {
    kind,
    theme: themeName,
    width,
    height,
    tag: safeSpec.tag ?? '',
    title: safeSpec.title ?? '',
    subtitle: safeSpec.subtitle ?? '',
    footer: safeSpec.footer ?? null,
    data: safeSpec.data ?? {},
  };

  const cacheKey = stableStringify(normalizedSpec);
  const cached = DIAGRAM_CACHE.get(cacheKey);
  if (cached) {
    return cached;
  }

  const palette = THEMES[themeName];
  const canvas = new GrayCanvas(width, height, palette.bg);
  const contentBox = drawEditorialFrame(canvas, normalizedSpec, palette);

  const renderer = RENDERERS[kind];
  renderer(canvas, contentBox, normalizedSpec.data, palette);

  const png = canvas.toPngBuffer();

  if (DIAGRAM_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = DIAGRAM_CACHE.keys().next().value;
    if (oldestKey !== undefined) DIAGRAM_CACHE.delete(oldestKey);
  }
  DIAGRAM_CACHE.set(cacheKey, png);
  return png;
}
