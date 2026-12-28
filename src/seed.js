import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.js';
import { extractPlainSummary } from './markdown.js';
import { runInTransaction } from './db.js';
import { ensureUploadsDir, generateEditorialPng } from './images.js';

export const PRESET_TAGS = ['LLM', 'Systems', 'Algorithms', 'Papers'];
export const RECOMMENDED_TAGS = [
  'LLM',
  'Systems',
  'Algorithms',
  'Papers',
  'PyTorch',
  'Distributed',
  'Compiler',
  'CUDA',
];

const SEED_AUTHORS = [
  { username: 'tensor_wu', password: 'blacknote123' },
  { username: 'kernel_zhou', password: 'blacknote123' },
  { username: 'ada_chen', password: 'blacknote123' },
  { username: 'lin_note', password: 'blacknote123' },
];

const SEED_NOTES = [
  {
    authorIndex: 0,
    title: '从零推导 Transformer 的自注意力机制',
    createdAt: '2026-10-05T09:00:00.000Z',
    likeCount: 58,
    tags: ['LLM', 'Transformer', 'Papers'],
    content: `# 自注意力到底在算什么

给定输入序列 \`X ∈ R^{n×d}\`，通过三组线性投影得到 \`Q\`、\`K\`、\`V\`，缩放点积注意力定义为 \`softmax(QK^T / sqrt(d_k))V\`。

## 关键直觉

- \`Q\` 表示「我想查询什么」，\`K\` 表示「我能提供什么」，\`V\` 是真正被聚合的信息。
- 除以 \`sqrt(d_k)\` 是为了防止点积方差随维度增大，导致 softmax 饱和、梯度消失。
- 多头注意力让模型在不同子空间并行关注句法、指代与位置关系。

## PyTorch 最小实现

\`\`\`python
import torch
import torch.nn.functional as F

def scaled_dot_attention(q, k, v, mask=None):
    d_k = q.size(-1)
    scores = q @ k.transpose(-2, -1) / (d_k ** 0.5)
    if mask is not None:
        scores = scores.masked_fill(mask == 0, -1e9)
    return F.softmax(scores, dim=-1) @ v
\`\`\`

建议结合原论文 [Attention Is All You Need](https://arxiv.org/abs/1706.03762) 对照阅读，重点关注复杂度 \`O(n^2 d)\` 的来源。`,
  },
  {
    authorIndex: 1,
    title: 'KV-Cache 显存账本：MQA、GQA 与 PagedAttention',
    createdAt: '2026-10-18T14:30:00.000Z',
    likeCount: 42,
    tags: ['LLM', 'KV-Cache', 'Systems'],
    content: `# 解码阶段的显存瓶颈

自回归生成时每步只计算一个新 token，但如果不缓存历史 \`K\` / \`V\`，每步都要重算整个前缀，复杂度退化为 \`O(n^2)\`。

## 显存估算

- 单 token KV 大小：\`2 × layers × heads × head_dim × dtype_bytes\`。
- 以 \`Llama-3-8B\` 为例，\`32\` 层、\`8\` 个 KV 头、\`head_dim=128\`、\`fp16\`，每 token 约 \`128 KB\`。
- 并发 \`64\` 条 \`4096\` 长度请求，仅 KV 就超过 \`32 GB\`。

## 常用优化路线

- \`MQA\`：所有查询头共享一组 KV，显存最小但表达能力受损。
- \`GQA\`：把查询头分组，每组共享 KV，是当前主流折中方案。
- \`PagedAttention\`：借鉴操作系统分页，按 block 管理 KV，消除连续内存碎片。

\`\`\`python
def kv_bytes(layers, kv_heads, head_dim, seq_len, batch, dtype_bytes=2):
    return 2 * layers * kv_heads * head_dim * seq_len * batch * dtype_bytes

print(kv_bytes(32, 8, 128, 4096, 64) / 1024**3, "GiB")
\`\`\`

工程上还要为 \`max_seq_len\` 预留显存余量，避免长上下文请求触发 OOM。`,
  },
  {
    authorIndex: 1,
    title: 'Linux epoll 与高并发网络服务设计笔记',
    createdAt: '2026-11-02T11:15:00.000Z',
    likeCount: 42,
    tags: ['Systems', 'Linux'],
    content: `# 为什么是 epoll

\`select\` / \`poll\` 每次调用都要把全部 fd 集合在用户态与内核态之间拷贝，并返回后线性扫描，连接数上升时开销为 \`O(n)\`。

## epoll 的三个接口

- \`epoll_create1(0)\`：创建内核事件表。
- \`epoll_ctl\` ：注册 \`EPOLLIN\` / \`EPOLLOUT\` 等关注事件，避免重复传递 fd 集合。
- \`epoll_wait\` ：只返回就绪事件，复杂度接近 \`O(ready)\`。

## LT 与 ET

- 水平触发 \`LT\`：只要缓冲区可读就持续通知，编程简单，容易漏掉非阻塞读写循环。
- 边缘触发 \`ET\`：状态变化时才通知一次，必须配合 \`EPOLLET\` 与「读空 / 写满」循环。

\`\`\`c
int epfd = epoll_create1(0);
struct epoll_event ev = { .events = EPOLLIN | EPOLLET, .data.fd = listen_fd };
epoll_ctl(epfd, EPOLL_CTL_ADD, listen_fd, &ev);

while (1) {
    int n = epoll_wait(epfd, events, MAX_EVENTS, -1);
    for (int i = 0; i < n; i++) accept_and_handle(events[i].data.fd);
}
\`\`\`

生产服务还要处理 \`EAGAIN\`、半关闭连接与惊群问题，必要时使用 \`SO_REUSEPORT\`。`,
  },
  {
    authorIndex: 2,
    title: '动态规划与单调栈：常用算法模板整理',
    createdAt: '2026-11-16T08:20:00.000Z',
    likeCount: 27,
    tags: ['Algorithms'],
    content: `# 状态定义比转移方程更重要

做 DP 题时先明确「状态表示什么」以及「答案落在哪个状态」，再推导转移与边界条件。

## 常用套路

- 线性 DP：\`dp[i]\` 表示以 \`i\` 结尾的最优解，注意初始化 \`dp[0]\`。
- 区间 DP：按区间长度枚举 \`len\`，再枚举左端点 \`l\`，保证子区间已计算。
- 单调栈：维护严格递增 / 递减下标栈，用于「下一个更大元素」「最大矩形」等问题。

## 最大矩形模板

\`\`\`python
def largest_rectangle(heights):
    stack, ans = [], 0
    for i, h in enumerate(heights + [0]):
        while stack and heights[stack[-1]] > h:
            height = heights[stack.pop()]
            left = stack[-1] if stack else -1
            ans = max(ans, height * (i - left - 1))
        stack.append(i)
    return ans
\`\`\`

复杂度为 \`O(n)\`，每个柱子恰好入栈、出栈一次；哨兵 \`0\` 可以省去结尾的清空循环。`,
  },
  {
    authorIndex: 3,
    title: '读 PyTorch 2.x 编译栈：TorchDynamo 与 Inductor',
    createdAt: '2026-12-08T16:45:00.000Z',
    likeCount: 19,
    tags: ['Papers', 'PyTorch', 'Compiler'],
    content: `# 从 Eager 到 Compile

PyTorch 2.x 的关键不是抛弃动态图，而是在 Python 字节码层面捕获可编译的子图，把热点算子交给后端融合。

## 三层架构

- \`TorchDynamo\`：通过 PEP 523 钩子拦截帧执行，遇到不支持的 Python 特性就 graph break，回退到 Eager。
- \`AOTAutograd\`：在前向图基础上生成反向图，统一做编译优化。
- \`TorchInductor\`：把 ATen 算子 lowers 到 \`triton\` 内核或 C++ 代码，自动做算子融合与内存规划。

## 排障清单

- 用 \`torch._dynamo.explain\` 查看 graph break 的具体原因。
- 避免在热点路径里打印 Tensor 或读取 \`tensor.item()\`，它们会强制同步并触发断图。
- 固定输入 shape 或使用 \`dynamic=True\` 减少重编译次数。

\`\`\`python
import torch

@torch.compile(mode="reduce-overhead")
def step(x, w):
    return torch.relu(x @ w + 0.1)

x = torch.randn(64, 256, device="cuda")
w = torch.randn(256, 128, device="cuda")
print(step(x, w).shape)
\`\`\`

想深入细节可参考 [PyTorch 2 Compiler 文档](https://pytorch.org/docs/stable/torch.compiler.html)。`,
  },
  {
    authorIndex: 0,
    title: '分布式训练中的 AllReduce 与通信计算重叠',
    createdAt: '2026-12-20T10:10:00.000Z',
    likeCount: 9,
    tags: ['Distributed', 'LLM', 'CUDA'],
    content: `# 通信为什么成为瓶颈

数据并行下每张卡完成反向传播后需要同步梯度，\`AllReduce\` 的耗时随参数量和卡数增长，带宽受限时 GPU 会空转等待。

## 优化要点

- \`Ring AllReduce\`：把数据切成 \`N\` 块，分 \`reduce-scatter\` 与 \`all-gather\` 两阶段，带宽利用率接近最优。
- \`Bucket 梯度\`：按桶聚合梯度，桶满即触发通信，和反向计算重叠。
- \`ZeRO / FSDP\`：切分优化器状态、梯度与参数，降低单卡显存峰值。
- 使用 \`NCCL\` 并绑定正确网卡，跨节点注意 \`IB\` 与 \`GPU\` 的 NUMA 亲和性。

\`\`\`python
import torch
import torch.distributed as dist

def sync_bucket(grads):
    flat = torch.cat([g.reshape(-1) for g in grads])
    dist.all_reduce(flat, op=dist.ReduceOp.SUM)
    flat.div_(dist.get_world_size())
    offset = 0
    for g in grads:
        n = g.numel()
        g.copy_(flat[offset:offset + n].view_as(g))
        offset += n
\`\`\`

真实项目建议直接使用 \`DistributedDataParallel\` 或 \`FSDP\` 的内置分桶逻辑，上面的伪代码仅用于说明梯度分桶与通信调度的思路。`,
  },
];

const SEED_NOTE_IMAGES = {
  0: [
    { filename: 'seed-note-1-a.png', width: 600, height: 800, variant: 0 },
    { filename: 'seed-note-1-b.png', width: 600, height: 800, variant: 1 },
    { filename: 'seed-note-1-c.png', width: 600, height: 800, variant: 2 },
  ],
  1: [{ filename: 'seed-note-2-a.png', width: 640, height: 640, variant: 3 }],
  3: [{ filename: 'seed-note-4-a.png', width: 800, height: 480, variant: 4 }],
  5: [
    { filename: 'seed-note-6-a.png', width: 600, height: 760, variant: 5 },
    { filename: 'seed-note-6-b.png', width: 600, height: 760, variant: 6 },
  ],
};

function resolveSeedUploadsDir(db, options = {}) {
  if (options.uploadsDir) return path.resolve(options.uploadsDir);
  if (process.env.BLACKNOTE_UPLOADS_DIR) {
    return path.resolve(process.env.BLACKNOTE_UPLOADS_DIR);
  }
  const dbList = db.prepare('PRAGMA database_list').all();
  const mainEntry = dbList.find((item) => item.name === 'main');
  if (mainEntry && mainEntry.file) {
    return path.join(path.dirname(mainEntry.file), 'uploads');
  }
  return path.join(process.cwd(), 'data', 'uploads');
}

export function seedIfEmpty(db, options = {}) {
  const row = db.prepare(
    'SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM notes) + (SELECT COUNT(*) FROM note_likes) AS total'
  ).get();
  if (Number(row.total) > 0) return { seeded: false };

  const uploadsDir = ensureUploadsDir(resolveSeedUploadsDir(db, options));
  const preparedImages = new Map();
  const writtenFiles = [];

  try {
    for (const [noteIdxStr, specs] of Object.entries(SEED_NOTE_IMAGES)) {
      const noteIdx = Number(noteIdxStr);
      const entries = [];
      for (const spec of specs) {
        const buffer = generateEditorialPng({
          width: spec.width,
          height: spec.height,
          variant: spec.variant,
        });
        const filePath = path.join(uploadsDir, spec.filename);
        fs.writeFileSync(filePath, buffer);
        writtenFiles.push(filePath);
        entries.push({
          filename: spec.filename,
          url: `/uploads/${spec.filename}`,
          width: spec.width,
          height: spec.height,
          size: buffer.length,
        });
      }
      preparedImages.set(noteIdx, entries);
    }

    const now = new Date().toISOString();
    const insertUser = db.prepare(
      'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
    );
    const insertNote = db.prepare(
      `INSERT INTO notes (title, content, summary, author_id, author_username, like_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insertTag = db.prepare(
      'INSERT INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
    );
    const insertLike = db.prepare(
      'INSERT INTO note_likes (note_id, actor_key, created_at) VALUES (?, ?, ?)'
    );
    const insertImage = db.prepare(
      `INSERT INTO note_images (
         note_id, uploader_id, filename, url, mime_type, size_bytes,
         width, height, position, is_seed, created_at
       ) VALUES (?, ?, ?, ?, 'image/png', ?, ?, ?, ?, 1, ?)`
    );

    runInTransaction(db, () => {
      const authorIds = SEED_AUTHORS.map((author) => {
        const info = insertUser.run(author.username, hashPassword(author.password), now);
        return Number(info.lastInsertRowid);
      });

      SEED_NOTES.forEach((note, noteIndex) => {
        const authorId = authorIds[note.authorIndex];
        const authorUsername = SEED_AUTHORS[note.authorIndex].username;
        const summary = extractPlainSummary(note.content);
        const info = insertNote.run(
          note.title,
          note.content,
          summary,
          authorId,
          authorUsername,
          note.likeCount,
          note.createdAt
        );
        const noteId = Number(info.lastInsertRowid);

        note.tags.forEach((tag, position) => {
          insertTag.run(noteId, tag, tag.toLowerCase(), position);
        });

        for (let k = 0; k < note.likeCount; k += 1) {
          insertLike.run(noteId, `seed:${k + 1}`, note.createdAt);
        }

        const images = preparedImages.get(noteIndex) || [];
        images.forEach((img, position) => {
          insertImage.run(
            noteId,
            authorId,
            img.filename,
            img.url,
            img.size,
            img.width,
            img.height,
            position,
            note.createdAt
          );
        });
      });
    });
  } catch (err) {
    for (const filePath of writtenFiles) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore rollback cleanup errors.
      }
    }
    throw err;
  }

  return { seeded: true };
}
