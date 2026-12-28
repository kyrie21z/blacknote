import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { createApp } from '../src/app.js';
import { openDatabase, runInTransaction } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { extractPlainSummary } from '../src/markdown.js';

const BENCH_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(BENCH_DIR, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const BASELINE_PATH = path.join(BENCH_DIR, 'api-baseline.json');

const PRNG_SEED = 0x424e3235;
const BASE_TS_MS = Date.parse('2025-01-01T00:00:00.000Z');
const USER_COUNT = 25;
const NOTE_COUNT = 1200;
const BENCH_USER_ID = 1;
const BENCH_USER_LIKES_TARGET = 300;
const FIXED_SESSION_TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const FIXED_SESSION_EXPIRES_AT = '2099-01-01T00:00:00.000Z';
const FIXED_VISITOR_ID = '00000000-0000-4000-8000-000000000001';
const COOKIE_HEADER = `bn_session=${FIXED_SESSION_TOKEN}; bn_visitor=${FIXED_VISITOR_ID}`;
const WARMUP_REQUESTS = 5;

const SCENARIOS = Object.freeze([
  { name: 'latest', type: 'list', path: '/api/notes?sort=latest', iterations: 30 },
  { name: 'popular', type: 'list', path: '/api/notes?sort=popular', iterations: 30 },
  { name: 'tag_llm', type: 'list', path: '/api/notes?tag=LLM', iterations: 45 },
  { name: 'q_zh', type: 'list', path: '/api/notes?q=%E9%AB%98%E5%B9%B6%E5%8F%91', iterations: 45 },
  { name: 'q_en', type: 'list', path: '/api/notes?q=Transformer', iterations: 45 },
  { name: 'q_short_ai', type: 'list', path: '/api/notes?q=AI', iterations: 45 },
  { name: 'q_short_csharp', type: 'list', path: '/api/notes?q=C%23', iterations: 45 },
  {
    name: 'q_relevant',
    type: 'list',
    path: '/api/notes?q=Transformer%20%E6%B3%A8%E6%84%8F%E5%8A%9B&sort=relevant',
    iterations: 35,
  },
  { name: 'detail', type: 'detail', path: '/api/notes/600', iterations: 60 },
]);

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
    totalMs: round3(totalMs),
    rps: round1(rps),
  };
}

function buildDataset() {
  const rng = createRng(PRNG_SEED);

  const users = [];
  for (let u = 1; u <= USER_COUNT; u += 1) {
    const username = u === 1 ? 'bench_user' : `dev_user_${String(u).padStart(2, '0')}`;
    const passwordHash =
      u === 1
        ? hashPassword('benchpass123')
        : `00000000000000000000000000000000:${sha256(`bench-fake-pass-${u}`).repeat(2)}`;
    users.push({
      id: u,
      username,
      passwordHash,
      createdAt: isoAt(u * 60_000),
    });
  }

  // Neutral filler blocks deliberately avoid substrings matching selective search terms:
  // no "ai", no "c#", no "transformer", no "高并发", no "注意力".
  const neutralHeadings = [
    '# 系统设计与性能复盘',
    '## 算子融合与内存布局',
    '### Linux `epoll_create1(0)` 调度实验',
    '#### 标识符解析：`foo_bar_baz` / `head_dim`',
    '## Go 与 F# 工程实践笔记',
    '### 分布式训练与通信重叠分析',
    '## 动态规划状态转移梳理',
    '### PyTorch TorchDynamo 编译观察',
  ];

  const neutralParagraphs = [
    '在构建低延迟服务时，核心指标集中在尾延迟、内存带宽与锁竞争。常见函数名包括 `foo_bar_baz`、`epoll_create1(0)` 与 `head_dim`。',
    'KV-Cache 的显存占用与层数、头数、序列长度线性相关。工程上通常通过分页块管理、量化与显存优化策略降低峰值压力。',
    '分布式训练中，AllReduce 与梯度分桶可以在反向传播期间隐藏通信开销，结合 NCCL 拓扑绑定能显著提升吞吐。',
    '动态规划问题需要先明确状态定义和边界条件，再考虑滚动数组优化以及单调栈辅助转移。',
    'Using Go workers with bounded queues keeps memory steady under bursty traffic while keeping profiling overhead low.',
    'Comparing F# discriminated unions and strict pattern matching helps catch edge cases before runtime deployment.',
    'TorchDynamo intercepts Python frames and lowers fused subgraphs through TorchInductor without rewriting PyTorch model code.',
    'Kernel benchmarking tracks throughput, L2 hit rate, tensor layout alignment, and `head_dim` padding across GPU generations.',
  ];

  const neutralCodeBlocks = [
    '```c\nint epfd = epoll_create1(0);\nstruct epoll_event ev = { .events = EPOLLIN, .data.fd = fd };\nepoll_ctl(epfd, EPOLL_CTL_ADD, fd, &ev);\nepoll_ctl(epfd, EPOLL_CTL_MOD, fd, &ev);\n```',
    '```go\nfunc worker(jobs <-chan int, out chan<- int) {\n    for id := range jobs {\n        foo_bar_baz := id * 2\n        out <- foo_bar_baz\n    }\n}\n```',
    '```python\ndef kv_bytes(layers, kv_heads, head_dim, seq_len, dtype_bytes=2):\n    return 2 * layers * kv_heads * head_dim * seq_len * dtype_bytes\n```',
    '```fsharp\ntype Bucket = { Size: int; Ready: bool }\nlet isFull b = b.Ready && b.Size >= 1024\n```',
    '```python\ndef dp_step(heights):\n    stack, best = [], 0\n    for idx, h in enumerate(heights + [0]):\n        while stack and heights[stack[-1]] > h:\n            top = heights[stack.pop()]\n            left = stack[-1] if stack else -1\n            best = max(best, top * (idx - left - 1))\n        stack.append(idx)\n    return best\n```',
  ];

  const neutralLists = [
    '- 校验 `foo_bar_baz` 边界输入\n- 核对 `epoll_create1(0)` 返回值与错误码\n- 记录 `head_dim` 与显存优化前后对比',
    '1. 准备基线样本与固定输入序列\n2. 运行 PyTorch 与 TorchDynamo 对比测试\n3. 统计 AllReduce 通信占比与分布式训练步耗时',
    '- Verify Go goroutine shutdown paths\n- Review F# type signatures for null safety\n- Confirm KV-Cache block size alignment',
  ];

  const topicTagsPool = [
    'Systems',
    'Algorithms',
    'Papers',
    'PyTorch',
    'Distributed',
    'Compiler',
    'CUDA',
    'KV-Cache',
    'Linux',
    'Go',
    'F#',
    'RAG',
    'Rust',
    'epoll',
    'NCCL',
    'Triton',
  ];

  // Choose note 600 to belong to a rich multi-tag cohort and be liked by user:1.
  const benchLikeSet = new Set([600]);
  for (let i = 1; i <= NOTE_COUNT; i += 1) {
    if (benchLikeSet.size >= BENCH_USER_LIKES_TARGET) break;
    // Deterministic spread across all 1,200 notes
    const candidate = ((i * 37) % NOTE_COUNT) + 1;
    benchLikeSet.add(candidate);
  }
  // Fill deterministically if needed (guaranteed unique by Set).
  for (let i = 1; i <= NOTE_COUNT && benchLikeSet.size < BENCH_USER_LIKES_TARGET; i += 1) {
    benchLikeSet.add(i);
  }

  const notes = [];
  const noteTags = [];
  const noteLikes = [];

  for (let i = 1; i <= NOTE_COUNT; i += 1) {
    const author = users[Math.floor(rng() * USER_COUNT)];
    const tagCount = i === 600 ? 4 : i % 3 === 0 ? 4 : i % 3 === 1 ? 2 : 3;

    // Deterministic selective topic cohorts (non-zero, realistic subsets of 1,200):
    const hasLlmTag = i % 5 === 0 || i === 600; // 240 notes
    const hasHighConc = i % 13 === 2; // ~92 notes: "高并发"
    const hasTransformer = i % 9 === 3 || i === 600; // ~134 notes: "Transformer"
    const hasAttention = i % 11 === 4 || (hasTransformer && i % 2 === 0); // overlaps Transformer
    const hasAiTopic = i % 10 === 7; // 120 notes: "AI" (substring-safe)
    const hasCsharpTopic = i % 17 === 5; // ~70 notes: "C#"

    const sections = [];
    let title;

    if (hasTransformer && hasAttention) {
      title = `Transformer 注意力机制调优记录 #${i}`;
      sections.push(`# Transformer 与注意力机制`);
      sections.push(
        `在长上下文推理中，Transformer 的自注意力机制需要配合 KV-Cache 与显存优化，控制 \`head_dim\` 维度下的访存开销。`
      );
    } else if (hasTransformer) {
      title = `Transformer 模型编译与吞吐分析 #${i}`;
      sections.push(`# Transformer 工程笔记`);
      sections.push(`通过 TorchDynamo 对 Transformer 主干图做融合，结合 PyTorch 算子剖析减少内核启动次数。`);
    } else if (hasAttention) {
      title = `注意力机制分块计算草稿 #${i}`;
      sections.push(`# 注意力机制分块策略`);
      sections.push(`对长序列执行分块注意力计算，避免一次性分配巨大中间矩阵，兼顾显存优化与数值稳定性。`);
    } else if (hasHighConc) {
      title = `高并发网关与 epoll 事件循环 #${i}`;
      sections.push(`# 高并发服务实践`);
      sections.push(`在高并发场景下使用 \`epoll_create1(0)\` 与非阻塞读循环，减少锁争用并保持 Go 服务低抖动。`);
    } else if (hasAiTopic) {
      title = `AI 推理管线与调度笔记 #${i}`;
      sections.push(`# AI 服务部署清单`);
      sections.push(`围绕 AI 推理节点整理批处理、动态队列与显存优化指标，配合分布式训练产出的权重版本管理。`);
    } else if (hasCsharpTopic) {
      title = `C# 与 F# 异步流性能对比 #${i}`;
      sections.push(`# C# 运行时观察`);
      sections.push(`对比 C# Span 零拷贝解析与 F# 不可变结构在日志归并中的表现，并与 Go 实现交叉核对。`);
    } else {
      const titlePool = [
        `KV-Cache 显存优化实验 #${i}`,
        `epoll 与网络缓冲调优 #${i}`,
        `分布式训练 AllReduce 笔记 #${i}`,
        `TorchDynamo 编译栈记录 #${i}`,
        `动态规划模板复盘 #${i}`,
        `Go 调度器与队列测试 #${i}`,
        `F# 类型设计备忘 #${i}`,
        `PyTorch 性能剖析记录 #${i}`,
      ];
      title = titlePool[i % titlePool.length];
      sections.push(pick(rng, neutralHeadings));
    }

    sections.push(pick(rng, neutralParagraphs));
    if (rng() > 0.25) sections.push(pick(rng, neutralLists));
    sections.push(pick(rng, neutralCodeBlocks));
    if (i % 4 === 0) sections.push(pick(rng, neutralParagraphs));

    // Unique filler tokens keep notes distinct and prevent degenerate search/hash patterns.
    sections.push(
      `样本标记：\`note_${String(i).padStart(4, '0')}\` \`grp_${i % 19}\` \`rev_${Math.floor(rng() * 900) + 100}\` \`foo_bar_baz\``
    );

    const content = sections.join('\n\n');
    const summary = extractPlainSummary(content);

    // Deterministic timestamp ordering with mild PRNG jitter (always anchored at BASE_TS_MS).
    const jitterMs = Math.floor(rng() * 1800) * 1000;
    const createdAt = isoAt(86_400_000 + i * 3_600_000 + jitterMs);

    // Tags: deduplicated by lowercase tag_norm, target avg ~3 tags per note.
    const chosenTags = [];
    const chosenNorms = new Set();
    const pushTag = (t) => {
      const norm = t.toLowerCase();
      if (chosenNorms.has(norm)) return;
      chosenNorms.add(norm);
      chosenTags.push(t);
    };

    if (hasLlmTag) pushTag('LLM');
    if (hasTransformer) pushTag('Transformer');
    if (hasAiTopic) pushTag('AI');
    if (hasCsharpTopic) pushTag('C#');

    let guard = 0;
    while (chosenTags.length < tagCount && guard < 30) {
      guard += 1;
      const candidate = pick(rng, topicTagsPool);
      pushTag(candidate);
    }

    chosenTags.forEach((tag, position) => {
      noteTags.push({
        noteId: i,
        tag,
        tagNorm: tag.toLowerCase(),
        position,
      });
    });

    // Likes: ~300 from user:1, plus deterministic subset from users 2..25 (~15.2/note -> ~18,500+ total).
    let likeCount = 0;
    if (benchLikeSet.has(i)) {
      noteLikes.push({ noteId: i, actorKey: `user:${BENCH_USER_ID}`, createdAt });
      likeCount += 1;
    }

    const otherLikeTarget = 12 + (i % 7); // 12..18 (avg 15.0 -> 18,000 from users 2..25)
    const startOffset = Math.floor(rng() * (USER_COUNT - 1));
    for (let k = 0; k < otherLikeTarget; k += 1) {
      const otherUserId = 2 + ((startOffset + k) % (USER_COUNT - 1));
      noteLikes.push({ noteId: i, actorKey: `user:${otherUserId}`, createdAt });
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

  return { users, notes, noteTags, noteLikes, benchLikeCount: benchLikeSet.size };
}

function seedDatabase(dbPath, dataset) {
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
    });
  } finally {
    db.close();
  }
}

function computeFingerprint(scenario, payload) {
  if (scenario.type === 'detail') {
    const n = payload?.note;
    if (!n || typeof n !== 'object') {
      throw new Error(`Scenario "${scenario.name}": expected object "note" in response`);
    }
    const canonical = {
      note: {
        id: n.id,
        title: n.title,
        summary: n.summary,
        contentSha256: sha256(n.content),
        authorUsername: n.authorUsername,
        tags: n.tags,
        likeCount: n.likeCount,
        liked: n.liked,
        createdAt: n.createdAt,
      },
    };
    return {
      total: 1,
      fingerprint: sha256(JSON.stringify(canonical)),
    };
  }

  if (!Array.isArray(payload?.notes)) {
    throw new Error(`Scenario "${scenario.name}": expected array "notes" in response`);
  }
  const canonical = {
    total: payload.total,
    sort: payload.sort,
    tag: payload.tag,
    q: payload.q,
    ids: payload.notes.map((n) => n.id),
    items: payload.notes.map((n) => ({
      id: n.id,
      title: n.title,
      summary: n.summary,
      contentLen: n.content.length,
      authorUsername: n.authorUsername,
      tags: n.tags,
      likeCount: n.likeCount,
      liked: n.liked,
      createdAt: n.createdAt,
    })),
  };
  return {
    total: payload.total,
    fingerprint: sha256(JSON.stringify(canonical)),
  };
}

async function runScenario(baseUrl, scenario) {
  const url = `${baseUrl}${scenario.path}`;
  const headers = { Cookie: COOKIE_HEADER };

  // Warmup requests (untimed)
  for (let w = 0; w < WARMUP_REQUESTS; w += 1) {
    const res = await fetch(url, { headers });
    const text = await res.text();
    if (res.status !== 200) {
      throw new Error(`Scenario "${scenario.name}" warmup failed: HTTP ${res.status} (${text.slice(0, 120)})`);
    }
  }

  const samples = new Array(scenario.iterations);
  let lastText = '';
  let lastContentType = '';
  const batchStart = performance.now();

  for (let i = 0; i < scenario.iterations; i += 1) {
    const t0 = performance.now();
    const res = await fetch(url, { headers });
    const text = await res.text();
    const dt = performance.now() - t0;

    if (res.status !== 200) {
      throw new Error(`Scenario "${scenario.name}" iteration ${i} failed: HTTP ${res.status}`);
    }
    samples[i] = dt;
    if (i === scenario.iterations - 1) {
      lastText = text;
      lastContentType = res.headers.get('content-type') || '';
    }
  }

  const totalMs = performance.now() - batchStart;

  if (!lastContentType.toLowerCase().includes('application/json')) {
    throw new Error(
      `Scenario "${scenario.name}": expected application/json content-type, got "${lastContentType}"`
    );
  }

  const payload = JSON.parse(lastText);
  const { total, fingerprint } = computeFingerprint(scenario, payload);

  if (scenario.type === 'list' && (total <= 0 || (scenario.path.includes('?q=') && total >= NOTE_COUNT))) {
    throw new Error(
      `Scenario "${scenario.name}": non-selective total=${total} for path=${scenario.path}`
    );
  }

  const stats = computeStats(samples, totalMs);
  return {
    name: scenario.name,
    path: scenario.path,
    iterations: scenario.iterations,
    total,
    fingerprint,
    ...stats,
  };
}

function padRight(str, width) {
  return String(str).padEnd(width, ' ');
}

function padLeft(str, width) {
  return String(str).padStart(width, ' ');
}

function printResultsTable(results) {
  const header = [
    padRight('scenario', 15),
    padLeft('iter', 4),
    padLeft('total', 5),
    padLeft('p50(ms)', 9),
    padLeft('p95(ms)', 9),
    padLeft('p99(ms)', 9),
    padLeft('mean(ms)', 9),
    padLeft('rps', 7),
    padRight('fingerprint', 14),
  ].join('  ');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const r of results) {
    console.log(
      [
        padRight(r.name, 15),
        padLeft(r.iterations, 4),
        padLeft(r.total, 5),
        padLeft(r.p50.toFixed(3), 9),
        padLeft(r.p95.toFixed(3), 9),
        padLeft(r.p99.toFixed(3), 9),
        padLeft(r.mean.toFixed(3), 9),
        padLeft(r.rps.toFixed(1), 7),
        padRight(r.fingerprint.slice(0, 12), 14),
      ].join('  ')
    );
  }
}

function pctDelta(after, before) {
  if (!Number.isFinite(before) || before === 0) return 'n/a';
  const pct = ((after - before) / before) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function printCompareTable(results, baseline) {
  const header = [
    padRight('scenario', 15),
    padLeft('base_p50', 9),
    padLeft('curr_p50', 9),
    padLeft('p50_Δ', 8),
    padLeft('speedup', 8),
    padLeft('base_p95', 9),
    padLeft('curr_p95', 9),
    padLeft('base_rps', 8),
    padLeft('curr_rps', 8),
  ].join('  ');
  console.log('');
  console.log('Before vs After comparison:');
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const r of results) {
    const b = baseline.scenarios[r.name];
    if (!b) continue;
    const speedup = r.p50 > 0 ? `${(b.p50 / r.p50).toFixed(2)}x` : 'n/a';
    console.log(
      [
        padRight(r.name, 15),
        padLeft(b.p50.toFixed(3), 9),
        padLeft(r.p50.toFixed(3), 9),
        padLeft(pctDelta(r.p50, b.p50), 8),
        padLeft(speedup, 8),
        padLeft(b.p95.toFixed(3), 9),
        padLeft(r.p95.toFixed(3), 9),
        padLeft(b.rps.toFixed(1), 8),
        padLeft(r.rps.toFixed(1), 8),
      ].join('  ')
    );
  }
}

function verifyAgainstBaseline(results, baseline) {
  const mismatches = [];
  for (const r of results) {
    const expected = baseline.scenarios?.[r.name];
    if (!expected) {
      mismatches.push(`Missing scenario "${r.name}" in baseline`);
      continue;
    }
    if (r.total !== expected.total) {
      mismatches.push(`Scenario "${r.name}" total mismatch: actual=${r.total} expected=${expected.total}`);
    }
    if (r.fingerprint !== expected.fingerprint) {
      mismatches.push(
        `Scenario "${r.name}" fingerprint mismatch: actual=${r.fingerprint} expected=${expected.fingerprint}`
      );
    }
  }
  return mismatches;
}

async function main() {
  const writeBaseline = process.argv.includes('--write-baseline');
  const compareMode = process.argv.includes('--compare');

  const wallStart = performance.now();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-api-bench-'));
  const dbPath = path.join(tempDir, 'bench.db');
  let app = null;

  try {
    const seedStart = performance.now();
    const dataset = buildDataset();
    seedDatabase(dbPath, dataset);
    const seedMs = performance.now() - seedStart;

    app = createApp({ dbPath, publicDir: PUBLIC_DIR });
    await new Promise((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = app.server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    console.log(
      `DATASET users=${dataset.users.length} notes=${dataset.notes.length} tags=${dataset.noteTags.length} likes=${dataset.noteLikes.length} benchUserLikes=${dataset.benchLikeCount} seedMs=${round3(seedMs)}`
    );
    console.log(`WARMUP=${WARMUP_REQUESTS} PORT=${addr.port}`);
    console.log('');

    const results = [];
    for (const scenario of SCENARIOS) {
      const result = await runScenario(baseUrl, scenario);
      results.push(result);
    }

    const wallMs = performance.now() - wallStart;
    printResultsTable(results);
    console.log('');
    console.log(`WALL_MS=${round3(wallMs)}`);

    if (writeBaseline) {
      const iterations = {};
      const scenarios = {};
      for (const r of results) {
        iterations[r.name] = r.iterations;
        scenarios[r.name] = {
          path: r.path,
          total: r.total,
          fingerprint: r.fingerprint,
          p50: r.p50,
          p95: r.p95,
          p99: r.p99,
          mean: r.mean,
          totalMs: r.totalMs,
          rps: r.rps,
        };
      }
      const baselineDoc = {
        schemaVersion: 1,
        dataset: {
          seed: PRNG_SEED,
          baseTimestamp: isoAt(0),
          users: dataset.users.length,
          notes: dataset.notes.length,
          noteTags: dataset.noteTags.length,
          noteLikes: dataset.noteLikes.length,
          benchUserId: BENCH_USER_ID,
          benchUserLikes: dataset.benchLikeCount,
        },
        warmupRequests: WARMUP_REQUESTS,
        iterations,
        scenarios,
      };
      fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(baselineDoc, null, 2)}\n`, 'utf8');
      console.log(`BASELINE_WRITTEN=${BASELINE_PATH}`);
      console.log('FINGERPRINTS=RECORDED');
      return;
    }

    let baseline;
    try {
      baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
    } catch (err) {
      console.error('FINGERPRINTS=FAIL');
      console.error(`Failed to read baseline at ${BASELINE_PATH}: ${err.message}`);
      process.exitCode = 1;
      return;
    }

    const mismatches = verifyAgainstBaseline(results, baseline);
    if (mismatches.length > 0) {
      console.error('FINGERPRINTS=FAIL');
      for (const msg of mismatches) {
        console.error(`MISMATCH: ${msg}`);
      }
      process.exitCode = 1;
      return;
    }

    if (compareMode) {
      printCompareTable(results, baseline);
      console.log('');
    }
    console.log('FINGERPRINTS=PASS');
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
