import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { createApp } from '../src/app.js';
import { openDatabase, runInTransaction } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { extractPlainSummary } from '../src/markdown.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

const PRNG_SEED = 0x5232424e;
const BASE_TS_MS = Date.parse('2025-02-01T00:00:00.000Z');
const USER_COUNT = 20;
const FOLLOW_COUNT = 8;
const NOTE_COUNT = 500;
const COMMENT_COUNT = 2000;
const IMAGE_COUNT = 150;
const BENCH_USER_ID = 1;
const FIXED_SESSION_TOKEN = 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a2';
const FIXED_SESSION_EXPIRES_AT = '2099-01-01T00:00:00.000Z';
const FIXED_VISITOR_ID = '00000000-0000-4000-8000-000000000002';
const COOKIE_HEADER = `bn_session=${FIXED_SESSION_TOKEN}; bn_visitor=${FIXED_VISITOR_ID}`;

const WARMUP_REQUESTS = 5;
const ITERATIONS = 40;
const P95_THRESHOLD_MS = 100;

// 1x1 valid PNG (68 bytes) for realistic seed-like image metadata/files
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const SCENARIOS = Object.freeze([
  { name: 'discover_page', path: '/api/notes?feed=discover&sort=latest&limit=20&offset=0' },
  { name: 'following_page', path: '/api/notes?feed=following&sort=latest&limit=20&offset=0' },
  { name: 'tag_filter', path: '/api/notes?tag=LLM&limit=20&offset=0' },
  { name: 'keyword_search', path: '/api/notes?q=Transformer&limit=20&offset=0' },
  { name: 'note_detail', path: '/api/notes/250' },
]);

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

function isoAt(offsetMs) {
  return new Date(BASE_TS_MS + offsetMs).toISOString();
}

function round3(v) {
  return Number(v.toFixed(3));
}

function round1(v) {
  return Number(v.toFixed(1));
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const weight = pos - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

function computeStats(samples, totalMs) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((acc, v) => acc + v, 0);
  const mean = sum / samples.length;
  const rps = totalMs > 0 ? samples.length / (totalMs / 1000) : 0;
  return {
    p50: round3(percentile(sorted, 50)),
    p95: round3(percentile(sorted, 95)),
    p99: round3(percentile(sorted, 99)),
    mean: round3(mean),
    rps: round1(rps),
  };
}

function buildDataset() {
  const rng = createRng(PRNG_SEED);

  const users = [];
  for (let u = 1; u <= USER_COUNT; u += 1) {
    users.push({
      id: u,
      username: u === 1 ? 'viewer_user' : `author_${String(u).padStart(2, '0')}`,
      passwordHash:
        u === 1
          ? hashPassword('benchpass123')
          : `00000000000000000000000000000000:${sha256(`r2-bench-${u}`).repeat(2)}`,
      createdAt: isoAt(u * 60_000),
    });
  }

  // Viewer user #1 follows 8 distinct authors (users 2..9)
  const follows = [];
  for (let u = 2; u < 2 + FOLLOW_COUNT; u += 1) {
    follows.push({
      followerId: BENCH_USER_ID,
      followingId: u,
      createdAt: isoAt(1_000_000 + u * 10_000),
    });
  }

  const TAGS = [
    'LLM',
    'Systems',
    'Algorithms',
    'Papers',
    'PyTorch',
    'Distributed',
    'Compiler',
    'CUDA',
    'KV-Cache',
    'Rust',
    'Database',
    'RAG',
  ];

  const titles = [
    'Transformer 注意力机制显存分析',
    'KV-Cache 分页管理实践记录',
    '分布式训练 AllReduce 通信重叠',
    'PyTorch TorchDynamo 图融合复盘',
    '高并发网关 epoll 事件循环调优',
    'SQLite WAL 模式并发读性能测试',
    'RAG 向量召回与重排工程笔记',
    'CUDA Kernel 访存带宽剖析',
    'Rust 异步运行时调度器对比',
    '动态规划状态压缩模板整理',
  ];

  const paragraphs = [
    '在长上下文推理服务中，Transformer 的自注意力层往往受限于显存带宽与 KV-Cache 碎片化问题。',
    'Using paginated KV blocks reduces memory fragmentation across concurrent decode requests while keeping p95 latency predictable.',
    '结合 SQLite 复合索引与批量 hydration 查询，可以避免全表扫描并把单页响应时间稳定控制在毫秒级。',
    'When profiling Distributed training jobs, overlapping gradient bucketing with backward computation hides NCCL communication overhead.',
    '在编译器后端阶段，算子融合能有效减少 GPU kernel 启动次数与中间张量写回开销。',
  ];

  const codeBlocks = [
    '```python\ndef attention_bytes(seq_len, heads, head_dim):\n    return 2 * seq_len * heads * head_dim * 2\n```',
    '```sql\nCREATE INDEX IF NOT EXISTS idx_notes_author_created\nON notes(author_id, created_at DESC, id DESC);\n```',
    '```js\nexport function batchIds(rows) {\n  return [...new Set(rows.map((r) => r.id))];\n}\n```',
  ];

  const notes = [];
  const noteTags = [];
  const noteLikes = [];
  const noteImages = [];

  for (let i = 1; i <= NOTE_COUNT; i += 1) {
    const author = users[Math.floor(rng() * USER_COUNT)];
    const hasTransformer = i % 6 === 0 || i === 250;
    const hasLlm = i % 4 === 0 || i === 250;

    const title = hasTransformer
      ? `Transformer 推理与长上下文优化 #${i}`
      : `${titles[i % titles.length]} #${i}`;
    const content = [
      `# ${title}`,
      pick(rng, paragraphs),
      pick(rng, paragraphs),
      pick(rng, codeBlocks),
      `编号：\`r2_note_${String(i).padStart(4, '0')}\``,
    ].join('\n\n');
    const summary = extractPlainSummary(content);
    const createdAt = isoAt(2_000_000 + i * 300_000 + Math.floor(rng() * 100_000));

    const chosenTags = [];
    const seenNorms = new Set();
    const addTag = (t) => {
      const norm = t.toLowerCase();
      if (seenNorms.has(norm)) return;
      seenNorms.add(norm);
      chosenTags.push(t);
    };
    if (hasLlm) addTag('LLM');
    const targetTagCount = 2 + (i % 3); // 2..4 tags
    let guard = 0;
    while (chosenTags.length < targetTagCount && guard < 20) {
      guard += 1;
      addTag(pick(rng, TAGS));
    }
    chosenTags.forEach((tag, pos) => {
      noteTags.push({ noteId: i, tag, tagNorm: tag.toLowerCase(), position: pos });
    });

    const likersCount = 3 + (i % 6);
    const startUser = Math.floor(rng() * USER_COUNT);
    let likeCount = 0;
    for (let k = 0; k < likersCount; k += 1) {
      const likerId = 1 + ((startUser + k) % USER_COUNT);
      noteLikes.push({ noteId: i, actorKey: `user:${likerId}`, createdAt });
      likeCount += 1;
    }

    notes.push({
      id: i,
      title,
      content,
      summary,
      authorId: author.id,
      authorUsername: author.username,
      likeCount,
      createdAt,
    });
  }

  // ~150 seed-like images distributed across notes (always including note 250)
  for (let imgIdx = 1; imgIdx <= IMAGE_COUNT; imgIdx += 1) {
    const noteId = imgIdx === 1 ? 250 : 1 + (((imgIdx - 1) * 3) % NOTE_COUNT);
    const note = notes[noteId - 1];
    const filename = `r2-seed-${String(imgIdx).padStart(3, '0')}.png`;
    noteImages.push({
      noteId,
      uploaderId: note.authorId,
      filename,
      url: `/uploads/${filename}`,
      mimeType: 'image/png',
      sizeBytes: TINY_PNG.length,
      width: 1,
      height: 1,
      position: 0,
      isSeed: 1,
      createdAt: note.createdAt,
    });
  }

  // 2,000 comments distributed across 500 notes (top-level + nested replies)
  const comments = [];
  const topCommentIdsByNote = new Map();
  for (let c = 1; c <= COMMENT_COUNT; c += 1) {
    const noteId = ((c - 1) % NOTE_COUNT) + 1;
    const author = users[Math.floor(rng() * USER_COUNT)];
    const existingTops = topCommentIdsByNote.get(noteId) || [];
    const makeReply = existingTops.length > 0 && c % 2 === 0;
    let parentId = null;
    let rootId = null;
    let replyToUserId = null;
    let replyToUsername = null;

    if (makeReply) {
      const parent = pick(rng, existingTops);
      parentId = parent.id;
      rootId = parent.id;
      replyToUserId = parent.authorId;
      replyToUsername = parent.authorUsername;
    }

    const comment = {
      id: c,
      noteId,
      parentId,
      rootId,
      replyToUserId,
      replyToUsername,
      authorId: author.id,
      authorUsername: author.username,
      content: makeReply
        ? `补充回复 #${c}：这个测试结论在我们的线上环境也验证通过了。`
        : `很有价值的笔记 #${c}，关于性能剖析的思路很清晰。`,
      likeCount: c % 5,
      createdAt: isoAt(3_000_000 + c * 15_000),
    };
    comments.push(comment);
    if (!makeReply) {
      existingTops.push(comment);
      topCommentIdsByNote.set(noteId, existingTops);
    }
  }

  return { users, follows, notes, noteTags, noteLikes, noteImages, comments };
}

function seedDatabase(dbPath, uploadsDir, dataset) {
  fs.mkdirSync(uploadsDir, { recursive: true });
  const uniqueFiles = new Set(dataset.noteImages.map((img) => img.filename));
  for (const filename of uniqueFiles) {
    fs.writeFileSync(path.join(uploadsDir, filename), TINY_PNG);
  }

  const db = openDatabase(dbPath);
  try {
    runInTransaction(db, () => {
      const insertUser = db.prepare(
        'INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)'
      );
      for (const u of dataset.users) {
        insertUser.run(u.id, u.username, u.passwordHash, u.createdAt);
      }

      db.prepare(
        'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
      ).run(FIXED_SESSION_TOKEN, BENCH_USER_ID, isoAt(0), FIXED_SESSION_EXPIRES_AT);

      const insertFollow = db.prepare(
        'INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
      );
      for (const f of dataset.follows) {
        insertFollow.run(f.followerId, f.followingId, f.createdAt);
      }

      const insertNote = db.prepare(
        `INSERT INTO notes (id, title, content, summary, author_id, author_username, like_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const n of dataset.notes) {
        insertNote.run(
          n.id,
          n.title,
          n.content,
          n.summary,
          n.authorId,
          n.authorUsername,
          n.likeCount,
          n.createdAt
        );
      }

      const insertTag = db.prepare(
        'INSERT INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
      );
      for (const t of dataset.noteTags) {
        insertTag.run(t.noteId, t.tag, t.tagNorm, t.position);
      }

      const insertLike = db.prepare(
        'INSERT INTO note_likes (note_id, actor_key, created_at) VALUES (?, ?, ?)'
      );
      for (const l of dataset.noteLikes) {
        insertLike.run(l.noteId, l.actorKey, l.createdAt);
      }

      const insertImage = db.prepare(
        `INSERT INTO note_images (
           note_id, uploader_id, filename, url, mime_type, size_bytes,
           width, height, position, is_seed, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const img of dataset.noteImages) {
        insertImage.run(
          img.noteId,
          img.uploaderId,
          img.filename,
          img.url,
          img.mimeType,
          img.sizeBytes,
          img.width,
          img.height,
          img.position,
          img.isSeed,
          img.createdAt
        );
      }

      const insertComment = db.prepare(
        `INSERT INTO comments (
           id, note_id, parent_id, root_id, reply_to_user_id, reply_to_username,
           author_id, author_username, content, like_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const c of dataset.comments) {
        insertComment.run(
          c.id,
          c.noteId,
          c.parentId,
          c.rootId,
          c.replyToUserId,
          c.replyToUsername,
          c.authorId,
          c.authorUsername,
          c.content,
          c.likeCount,
          c.createdAt
        );
      }
    });
  } finally {
    db.close();
  }
}

async function runScenario(baseUrl, scenario) {
  const url = `${baseUrl}${scenario.path}`;
  const headers = { Cookie: COOKIE_HEADER };

  for (let w = 0; w < WARMUP_REQUESTS; w += 1) {
    const res = await fetch(url, { headers });
    await res.text();
    if (res.status !== 200) {
      throw new Error(`Scenario "${scenario.name}" warmup failed: HTTP ${res.status}`);
    }
  }

  const samples = new Array(ITERATIONS);
  let lastPayload = null;
  const batchStart = performance.now();

  for (let i = 0; i < ITERATIONS; i += 1) {
    const t0 = performance.now();
    const res = await fetch(url, { headers });
    const text = await res.text();
    const dt = performance.now() - t0;
    if (res.status !== 200) {
      throw new Error(`Scenario "${scenario.name}" iteration ${i} failed: HTTP ${res.status}`);
    }
    samples[i] = dt;
    if (i === ITERATIONS - 1) {
      lastPayload = JSON.parse(text);
    }
  }

  const totalMs = performance.now() - batchStart;
  const stats = computeStats(samples, totalMs);
  const status = stats.p95 < P95_THRESHOLD_MS ? 'pass' : 'fail';

  const result = {
    scenario: scenario.name,
    path: scenario.path,
    iterations: ITERATIONS,
    ...stats,
    status,
  };
  if (lastPayload?.note) {
    result.returned = 1;
  } else if (Array.isArray(lastPayload?.notes)) {
    result.returned = lastPayload.notes.length;
    result.total = lastPayload.total;
  }
  return result;
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-round2-bench-'));
  const dbPath = path.join(tempDir, 'round2-bench.db');
  const uploadsDir = path.join(tempDir, 'uploads');
  let app = null;

  try {
    const seedStart = performance.now();
    const dataset = buildDataset();
    seedDatabase(dbPath, uploadsDir, dataset);
    const seedMs = round3(performance.now() - seedStart);

    app = createApp({ dbPath, publicDir: PUBLIC_DIR, uploadsDir });
    await new Promise((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = app.server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const scenarios = [];
    for (const scenario of SCENARIOS) {
      scenarios.push(await runScenario(baseUrl, scenario));
    }

    const allPass = scenarios.every((s) => s.status === 'pass');
    const report = {
      benchmark: 'blacknote-round2',
      thresholdP95Ms: P95_THRESHOLD_MS,
      warmupRequests: WARMUP_REQUESTS,
      iterations: ITERATIONS,
      dataset: {
        users: dataset.users.length,
        follows: dataset.follows.length,
        notes: dataset.notes.length,
        noteTags: dataset.noteTags.length,
        noteLikes: dataset.noteLikes.length,
        noteImages: dataset.noteImages.length,
        comments: dataset.comments.length,
        seedMs,
      },
      status: allPass ? 'pass' : 'fail',
      scenarios,
    };

    console.log(JSON.stringify(report, null, 2));
    if (!allPass) {
      process.exitCode = 1;
    }
  } finally {
    if (app) {
      await app.close();
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
