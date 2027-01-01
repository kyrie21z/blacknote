// Complete CS·AI community seed catalog for BlackNote (pure Node ESM, zero external deps).

export const PRESET_TAGS = ['LLM', 'Systems', 'Algorithms', 'Papers'];

export const RECOMMENDED_TAGS = [
  'LLM',
  'Systems',
  'Algorithms',
  'Papers',
  'Compiler',
  'CUDA',
  'Distributed',
  'KV-Cache',
  'Linux',
  'PyTorch',
  'Transformer',
  'Agent',
  'Web',
];

export const MAIN_CS_TAGS = [
  'LLM',
  'Systems',
  'Algorithms',
  'Papers',
  'Compiler',
  'CUDA',
  'Distributed',
  'KV-Cache',
  'Linux',
  'PyTorch',
  'Transformer',
  'Agent',
  'Web',
];

export const ORIGINAL_SEED_AUTHORS = [
  {
    username: 'tensor_wu',
    password: 'blacknote123',
    bio: 'Transformer 架构与分布式预训练工程师，专注 Attention 推导与通信优化。',
  },
  {
    username: 'kernel_zhou',
    password: 'blacknote123',
    bio: '系统与推理引擎开发者，深耕 Linux I/O、KV-Cache 与高并发网络服务。',
  },
  {
    username: 'ada_chen',
    password: 'blacknote123',
    bio: '算法与数据结构研究者，偏好图索引、动态规划与近似最近邻检索。',
  },
  {
    username: 'lin_note',
    password: 'blacknote123',
    bio: '深度学习编译器与论文笔记整理者，关注 PyTorch 2.x 与图优化。',
  },
];

export const SEED_AUTHORS = [
  ...ORIGINAL_SEED_AUTHORS,
  {
    username: 'cuda_he',
    password: 'blacknote123',
    bio: 'GPU Kernel 工程师，专注 PTX/SASS、Hopper TMA 与 SMEM 调优。',
  },
  {
    username: 'raft_gao',
    password: 'blacknote123',
    bio: '分布式存储与一致性协议实践者，写过 Raft、LSM-Tree 与多副本复制引擎。',
  },
  {
    username: 'mlir_shen',
    password: 'blacknote123',
    bio: 'LLVM/MLIR 编译器后端研发，专注 Triton 与 GPU Codegen。',
  },
  {
    username: 'rope_tang',
    password: 'blacknote123',
    bio: '大模型长上下文与位置编码研究员，研究 RoPE 外推、MLA 与稀疏注意力。',
  },
  {
    username: 'agent_lu',
    password: 'blacknote123',
    bio: 'AI Agent 系统架构师，关注工具调用状态机、评测基准与长程上下文管理。',
  },
  {
    username: 'ebpf_fang',
    password: 'blacknote123',
    bio: 'Linux 内核可观测性与性能分析工程师，善用 eBPF、perf 与火焰图定位尾延迟。',
  },
  {
    username: 'vllm_xu',
    password: 'blacknote123',
    bio: 'LLM 推理服务与调度工程师，优化 PagedAttention、投机采样与高吞吐部署。',
  },
  {
    username: 'web_su',
    password: 'blacknote123',
    bio: '前端性能与 WebGPU 工程师，研究浏览器渲染流水线、WASM 与离线本地架构。',
  },
  {
    username: 'graph_qi',
    password: 'blacknote123',
    bio: '图算法与向量检索系统研发，关注 HNSW、DiskANN 与混合索引结构设计。',
  },
  {
    username: 'quant_du',
    password: 'blacknote123',
    bio: '模型量化与低比特训练研究员，主攻 FP8/INT4 校准、AWQ 与硬件感知压缩。',
  },
  {
    username: 'sys_han',
    password: 'blacknote123',
    bio: '操作系统与并发编程作者，拆解无锁队列、内存模型、io_uring 与现代存储栈。',
  },
];

export const ORIGINAL_SEED_NOTES = [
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

export const ORIGINAL_SEED_NOTE_IMAGES = {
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

export const COMMUNITY_SEED_NOTES = [
  // =========================================================================
  // TIER A: 16 DEEP LONG-FORM TECHNICAL ARTICLES (1,100-2,000 chars)
  // =========================================================================
  {
    slug: 'flashattention-3-tma',
    authorUsername: 'cuda_he',
    title: 'FlashAttention-3 分块内存层级与 Hopper TMA/WGMMA 异步流水线',
    createdAt: '2026-12-30T11:20:00.000Z',
    likeCount: 146,
    tags: ['LLM', 'CUDA', 'Papers', 'Transformer'],
    images: [
      {
        filename: 'seed-tech-flashattention-3-tma-1.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'architecture',
        tag: 'HOPPER SM90',
        title: 'FlashAttention-3 Warp-Specialized Pipeline',
        subtitle: 'Producer TMA Load overlapped with Consumer WGMMA + Softmax',
        data: {
          cols: 3,
          rows: 2,
          nodes: [
            { label: 'HBM3 GMEM', sub: 'CUtensorMap 2D Tile', col: 0, row: 0, tone: 'light' },
            { label: 'Producer WG0', sub: 'TMA Async (40 regs)', col: 1, row: 0, tone: 'mid' },
            { label: 'SMEM Ring', sub: '2-Stage 128B Swizzle', col: 2, row: 0, tone: 'light' },
            { label: 'Consumer WG1', sub: 'WGMMA QK^T (232 regs)', col: 0, row: 1, tone: 'ink' },
            { label: 'SFU Softmax', sub: 'Online exp2 + Rescale', col: 1, row: 1, tone: 'mid' },
            { label: 'Consumer WG2', sub: 'Ping-Pong PV + FP8', col: 2, row: 1, tone: 'ink' },
          ],
          edges: [
            [0, 1, 'TMA'],
            [1, 2, 'mbarrier'],
            [2, 3, 'K/V tile'],
            [3, 4, 'S_ij'],
            [4, 5, 'P_ij'],
          ],
          footer: 'H100 SXM5 FP16 740 TFLOPS (75% peak) | FP8 1.2 PFLOPS',
        },
      },
      {
        filename: 'seed-tech-flashattention-3-tma-2.png',
        width: 720,
        height: 860,
        theme: 'light',
        kind: 'memory_layout',
        tag: 'MEMORY HIERARCHY',
        title: 'SM90 228KB Shared Memory Tiling Budget',
        subtitle: 'Q stationary in SMEM/RMEM, K/V double-buffered with 128B Swizzle',
        data: {
          rows: [
            {
              label: 'Q Tile',
              blocks: [
                { text: 'Q 128x128 FP16 (32 KB)', span: 32, fill: 'ink' },
                { text: 'Stationary across KV loop', span: 68, fill: 'light' },
              ],
            },
            {
              label: 'K Ring',
              blocks: [
                { text: 'K Stage 0 (32 KB)', span: 50, fill: 'mid' },
                { text: 'K Stage 1 (32 KB)', span: 50, fill: 'ink' },
              ],
            },
            {
              label: 'V Ring',
              blocks: [
                { text: 'V Stage 0 (32 KB)', span: 50, fill: 'mid' },
                { text: 'V Stage 1 (32 KB)', span: 50, fill: 'ink' },
              ],
            },
            {
              label: 'Aux/Free',
              blocks: [
                { text: 'Epilogue + Mbarrier (36 KB)', span: 36, fill: 'light' },
                { text: 'Headroom (32 KB)', span: 32, fill: 'striped' },
              ],
            },
          ],
          legend: ['Active Stage', 'Double Buffer', 'Shared/Meta', 'Free Headroom'],
          footer: 'Total 196 KB <= 228 KB SM90 limit | Zero bank conflict via SWIZZLE_128B',
        },
      },
      {
        filename: 'seed-tech-flashattention-3-tma-3.png',
        width: 800,
        height: 600,
        theme: 'dark',
        kind: 'benchmark_curve',
        tag: 'H100 SXM5 BENCH',
        title: 'Forward Attention TFLOPS vs Sequence Length',
        subtitle: 'Causal head_dim=128, batch*heads=32, FP16 vs FP8',
        data: {
          xLabel: 'Sequence Length',
          yLabel: 'TFLOPS',
          xTicks: ['1K', '2K', '4K', '8K', '16K'],
          series: [
            { name: 'FA-3 FP8', points: [820, 990, 1120, 1185, 1210], dashed: false },
            { name: 'FA-3 FP16', points: [540, 650, 710, 735, 742], dashed: false },
            { name: 'FA-2 FP16', points: [310, 375, 415, 435, 442], dashed: true },
          ],
          footer: 'Hopper asynchronous TMA + WGMMA lifts utilization from 42% -> 75%',
        },
      },
    ],
    content: `# FlashAttention-3 为什么能在 H100 上把利用率推到 75%

在 Ampere（A100）上，FlashAttention-2 已经把 HBM 访存压到接近理论下界，但在 Hopper（H100 SXM5）上直接跑 FA-2 往往只有 ~35%–42% 的 Tensor Core 利用率。核心矛盾在于：**Hopper 的异步硬件特性没有被同步循环喂饱**。

## 一、Hopper SM90 的两个关键硬件原语

### 1. TMA（Tensor Memory Accelerator）异步多维搬运
传统 \`cp.async\` 需要每个线程计算地址并发射访存指令，消耗大量寄存器与整数流水线。TMA 由硬件单元根据 \`CUtensorMap\` 描述符整块搬运 2D/3D Tile 到 Shared Memory，并原生支持 \`128B Swizzle\` 排布，单线程触发后立即返回，配合 \`mbarrier\` 做到达计数。

### 2. WGMMA（Warpgroup Matrix Multiply-Accumulate）
H100 的矩阵指令升级为 4 个 Warp（128 线程）协同执行一次异步 \`wgmma.mma_async\`，A 操作数可直接从寄存器或 SMEM 读取，B 操作数直接读 SMEM，吞吐达 989 TFLOPS（FP16）。但若按 FA-2 那样串行执行 \`GEMM1 -> Softmax(SFU) -> GEMM2\`，昂贵的 SFU \`MUFU.EX2\` 指数运算会把 Tensor Core 彻底憋停。

## 二、Warp Specialization 与 Ping-Pong 调度

### 1. Producer-Consumer 寄存器再分配
FA-3 把一个 CTA 拆成 1 个 Producer Warpgroup（仅负责发 TMA Load，调用 \`setmaxnreg.dec\` 把寄存器降到 40）和 2 个 Consumer Warpgroup（调用 \`setmaxnreg.inc\` 拿到 232 寄存器承载完整累加器）。

### 2. 交错流水线掩盖 Softmax 延迟
两个 Consumer Warpgroup 通过 named barrier 做 Ping-Pong 交错：当 WG1 独占 Tensor Core 跑 \`WGMMA(Q, K^T)\` 时，WG2 刚好在 SFU 上算上一块的 \`exp2\` 与行归一化；反过来亦然。此外，在单个 Warpgroup 内部，FA-3 还把第 \`j\` 步的 \`WGMMA(P_j, V_j)\` 和第 \`j+1\` 步的 Softmax 做了软件流水（2-stage intra-warpgroup pipelining）。

\`\`\`cpp
// Hopper Warp-Specialized Consumer 主循环骨架（CUTLASS / CuTe 风格）
for (int kv_idx = 0; kv_idx < num_kv_tiles; ++kv_idx) {
  int stage = kv_idx % NUM_STAGES;
  mbarrier_wait(&k_ready[stage], phase);
  bar_sync_named(wg_id == 1 ? 1 : 2, 128);        // Ping-Pong 错峰抢占 MMA
  wgmma_qk_async(acc_s, sQ, sK[stage]);           // 异步发射 QK^T
  wgmma_commit_group();

  // 与上一轮的 P*V 计算或当前 Softmax 重叠
  wgmma_wait_group<0>();
  online_softmax_rescale(acc_s, acc_o, row_max, row_sum);
  mbarrier_arrive(&k_consumed[stage]);            // 归还 K stage 给 Producer

  mbarrier_wait(&v_ready[stage], phase);
  wgmma_pv_async(acc_o, cast_p_to_fp16(acc_s), sV[stage]);
  wgmma_commit_group();
  mbarrier_arrive(&v_consumed[stage]);
}
\`\`\`

## 三、FP8 下的 Block Quantization 与 Incoherent Processing

直接把 Q/K/V 量化到 FP8 E4M3 会遇到 outlier 通道（单列幅值高出均值 20x）导致 RMSE 暴增。FA-3 引入两项低开销补丁：
- **Block-wise Quantization**：按每个 SMEM Tile（如 \`128×128\`）独立存缩放因子，直接融合进 Softmax 之后的 \`scale\`，几乎零额外访存。
- **Incoherent Processing**：在进入 Attention 前对 Q/K 同时右乘随机正交 Hadamard 矩阵 \`H\`（\`(QH)(KH)^T = QK^T\`），把极端 outlier 能量均匀打散到所有维度，使 FP8 数值误差下降约 2.6 倍，H100 实测达到 1.2 PFLOPS。`,
  },
  {
    slug: 'pagedattention-cow-prefix',
    authorUsername: 'vllm_xu',
    title: 'PagedAttention 块表设计与 Copy-on-Write 前缀共享实现拆解',
    createdAt: '2026-12-28T15:10:00.000Z',
    likeCount: 134,
    tags: ['LLM', 'KV-Cache', 'Systems'],
    images: [
      {
        filename: 'seed-tech-pagedattention-cow-prefix-1.png',
        width: 800,
        height: 540,
        theme: 'light',
        kind: 'memory_layout',
        tag: 'PAGED KV POOL',
        title: 'Logical-to-Physical Block Table with CoW Sharing',
        subtitle: 'block_size=16 tokens | shared system prompt refcount=2',
        data: {
          rows: [
            {
              label: 'Req A Log',
              blocks: [
                { text: 'Sys0 -> P#0', span: 25, fill: 'light' },
                { text: 'Sys1 -> P#1', span: 25, fill: 'light' },
                { text: 'GenA -> P#7', span: 30, fill: 'ink' },
                { text: 'Free', span: 20, fill: 'striped' },
              ],
            },
            {
              label: 'Req B Log',
              blocks: [
                { text: 'Sys0 -> P#0', span: 25, fill: 'light' },
                { text: 'Sys1 -> P#1', span: 25, fill: 'light' },
                { text: 'CoW -> P#12', span: 35, fill: 'mid' },
                { text: 'Free', span: 15, fill: 'striped' },
              ],
            },
            {
              label: 'GPU Pool',
              blocks: [
                { text: 'P#0 ref=2', span: 20, fill: 'light' },
                { text: 'P#1 ref=2', span: 20, fill: 'light' },
                { text: 'P#7 ref=1', span: 20, fill: 'ink' },
                { text: 'P#12 CoW', span: 20, fill: 'mid' },
                { text: 'LRU Pool', span: 20, fill: 'striped' },
              ],
            },
          ],
          legend: ['Active Private', 'CoW Fork', 'Shared Prefix', 'Free / LRU'],
          footer: 'Fragmentation drops from 60-80% (contiguous) to < 3.8% (last-block only)',
        },
      },
      {
        filename: 'seed-tech-pagedattention-cow-prefix-2.png',
        width: 680,
        height: 820,
        theme: 'dark',
        kind: 'architecture',
        tag: 'PREFIX CACHE',
        title: 'Chain-Hashed Prefix Eviction & RefCount Flow',
        subtitle: 'Content-addressed block hash = H(parent_hash, token_ids[0..15])',
        data: {
          cols: 2,
          rows: 3,
          nodes: [
            { label: 'Token Chunks', sub: '16-token aligned slices', col: 0, row: 0, spanCol: 2, tone: 'light' },
            { label: 'BlockHasher', sub: 'h_i = H(h_{i-1}, toks)', col: 0, row: 1, tone: 'mid' },
            { label: 'Active Table', sub: 'ref_count > 0 pinned', col: 1, row: 1, tone: 'ink' },
            { label: 'LRU Evictor', sub: 'ref==0 cached in pool', col: 0, row: 2, tone: 'light' },
            { label: 'CoW Fork', sub: 'Tail write -> copy blk', col: 1, row: 2, tone: 'ink' },
          ],
          edges: [
            [0, 1, 'chunk'],
            [1, 2, 'hit'],
            [2, 3, 'release'],
            [3, 2, 'revive'],
            [2, 4, 'ref>1 write'],
          ],
          footer: 'Zero recompute on multi-turn chat & Beam Search shared prefixes',
        },
      },
      {
        filename: 'seed-tech-pagedattention-cow-prefix-3.png',
        width: 800,
        height: 600,
        theme: 'light',
        kind: 'bar_comparison',
        tag: 'MEMORY WASTE',
        title: 'Effective KV Memory Utilization (Llama-3-70B, 8xA100)',
        subtitle: 'ShareGPT trace, max_model_len=8192',
        data: {
          unit: '%',
          maxValue: 100,
          items: [
            { label: 'Static Contiguous', value: 24, note: '76% wasted' },
            { label: 'Dynamic Arena', value: 58, note: 'ext frag' },
            { label: 'PagedAttention', value: 94, accent: true, note: 'blk=16' },
            { label: 'Paged + Prefix CoW', value: 97, accent: true, note: 'APC on' },
          ],
          footer: 'Up to 3.9x higher effective batch size under identical HBM budget',
        },
      },
    ],
    content: `# 从虚拟内存分页到 PagedAttention 工程落地

在早期推理框架中，KV-Cache 按 \`[batch, max_seq_len, kv_heads, head_dim]\` 预分配连续显存。由于请求真实生成长度事前未知，超过 60% 的显存死在内部碎片和为未来 token 预留的空洞里。PagedAttention 的本质就是把操作系统的**非连续分页 + 引用计数 Copy-on-Write**搬进 GPU 显存池。

## 一、物理块池与张量内存布局

### 1. 为什么 K 和 V 的最后维度排布不同
在启动阶段，引擎先用一次 profile run 测出可用剩余显存，划分出 \`N\` 个固定大小的物理块（常见 \`block_size = 16\` 或 \`32\`）。在 vLLM 经典的 decode kernel 布局中：
- \`k_cache\`: \`[num_blocks, num_kv_heads, head_dim / x, block_size, x]\`，其中 \`x = 16 / sizeof(dtype)\`（FP16 下 \`x = 8\`），确保单个线程一次 \`128-bit LDG.E.128\` 加载连续 8 个元素。
- \`v_cache\`: \`[num_blocks, num_kv_heads, head_dim, block_size]\`，方便按 \`block_size\` 维做向量化点积与归约。

### 2. Block Table 的轻量化寻址
每个 Sequence 维护一张一维整型数组 \`block_table[logical_idx] -> physical_block_id\`。单次 Decode step 只需把当前 batch 的 \`block_table\`（每请求仅几百字节）拷到 GPU，Attention kernel 根据 \`token_pos / block_size\` 查物理块号，\`token_pos % block_size\` 算块内偏移。

## 二、Copy-on-Write（CoW）与自动前缀缓存

### 1. Beam Search 与并行采样的零拷贝分叉
当一个 prompt 衍生出 \`k = 4\` 条采样分支时，所有分支直接共享相同的物理块列表，只需把对应块的 \`ref_count += 3\`。只有当某个分支往**最后一个未满块**追加新 token、且该块 \`ref_count > 1\` 时，才触发 CoW：分配一个新物理块、提交一次 GPU 块内 \`copy_blocks\` kernel、递减旧块引用计数，然后写入新 token。

### 2. 链式哈希实现 Automatic Prefix Caching
跨请求共享系统提示词（System Prompt）时，仅靠内容哈希不够——必须把**前缀历史位置**编码进去。工程上对每个填满的 16-token 块计算链式哈希：\`h_i = hash(h_{i-1}, tokens[16i : 16i+16])\`。当块从活跃请求释放（\`ref_count\` 归 0）时不立刻清零，而是放进 LRU 淘汰链表；新请求命中相同 \`h_i\` 时直接复活挂载，TTFT 可从 1.8s 骤降到 90ms。

\`\`\`python
class BlockAllocator:
    def __init__(self, num_blocks: int, block_size: int = 16):
        self.block_size = block_size
        self.free_blocks = list(range(num_blocks))
        self.ref_counts = [0] * num_blocks
        self.hash_to_block: dict[int, int] = {}
        self.evict_lru: dict[int, int] = {}  # block_id -> prefix_hash

    def append_slot(self, seq_blocks: list[int], seq_len: int) -> tuple[int, tuple[int, int] | None]:
        """返回 (目标物理块号, 可选的 CoW copy 任务 (src_blk, dst_blk))"""
        if seq_len % self.block_size == 0:
            blk = self._alloc_one()
            seq_blocks.append(blk)
            return blk, None
        last_blk = seq_blocks[-1]
        if self.ref_counts[last_blk] == 1:
            return last_blk, None
        # 共享尾块写入：触发 Copy-on-Write
        new_blk = self._alloc_one()
        self.ref_counts[last_blk] -= 1
        seq_blocks[-1] = new_blk
        return new_blk, (last_blk, new_blk)
\`\`\`

## 三、调度器抢占（Preemption）的两种代价

当显存池耗尽且无 LRU 块可驱逐时，调度器必须抢占低优先级请求，常见策略有 **Recompute**（直接丢弃其 KV 块，后续把已生成 token 拼回 prompt 重新 prefill）和 **Swap**（通过 PCIe 换出到 Host Pinned Memory）。在 PCIe Gen4（~25 GB/s）与高算力 H100 组合下，中小长度（< 2K）用 Recompute 往往比 Swap 更快，因为重新 prefill 是 compute-bound 而 PCIe 换出换入完全卡在带宽上。`,
  },
  {
    slug: 'mlir-linalg-to-gpu',
    authorUsername: 'mlir_shen',
    title: 'LLVM / MLIR Pass 管道：从 linalg Dialect 到 GPU 降级实战',
    createdAt: '2026-12-25T10:40:00.000Z',
    likeCount: 112,
    tags: ['Compiler', 'CUDA', 'Systems'],
    images: [
      {
        filename: 'seed-tech-mlir-linalg-to-gpu-1.png',
        width: 720,
        height: 860,
        theme: 'dark',
        kind: 'architecture',
        tag: 'MLIR PIPELINE',
        title: 'Progressive Lowering: Linalg -> NVVM / PTX',
        subtitle: 'Each dialect retains exact abstraction level for tiling & fusion',
        data: {
          cols: 1,
          rows: 5,
          nodes: [
            { label: 'linalg + tensor', sub: 'Transform Dialect tile & fuse producer/consumer', col: 0, row: 0, tone: 'light' },
            { label: 'One-Shot Bufferize', sub: 'Value semantics -> in-place memref alloc', col: 0, row: 1, tone: 'mid' },
            { label: 'scf.forall -> gpu.launch', sub: 'Map loops to blockIdx/threadIdx + SMEM promote', col: 0, row: 2, tone: 'mid' },
            { label: 'vector + nvgpu -> nvvm', sub: 'mma.sync / ldmatrix lowering to LLVM IR', col: 0, row: 3, tone: 'ink' },
            { label: 'NVPTX -> cubin', sub: 'Instruction selection, regalloc (ptxas -v)', col: 0, row: 4, tone: 'ink' },
          ],
          edges: [
            [0, 1, 'bufferize'],
            [1, 2, 'outline'],
            [2, 3, 'vectorize'],
            [3, 4, 'ptx84'],
          ],
          footer: 'Inspect every pass with mlir-opt --mlir-print-ir-after-all',
        },
      },
      {
        filename: 'seed-tech-mlir-linalg-to-gpu-2.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'terminal_card',
        tag: 'MLIR-OPT CLI',
        title: 'Lowering Pass Pipeline Command Snapshot',
        subtitle: 'Verified on LLVM 19 targeting sm_90 with PTX 8.4',
        data: {
          cmd: 'mlir-opt matmul.mlir --pass-pipeline="builtin.module(...)"',
          lines: [
            'one-shot-bufferize{bufferize-function-boundaries}',
            'convert-linalg-to-parallel-loops, gpu-map-parallel-loops',
            'gpu-kernel-outlining, lower-affine, convert-scf-to-cf',
            'gpu.module(convert-gpu-to-nvvm{index-bitwidth=32})',
            'nvvm-attach-target{chip=sm_90 features=+ptx84 O=3}',
            'OK -> gpu-module-to-binary{format=fatbin} (142ms)',
          ],
          metrics: [
            { label: 'REGS/THD', value: '124', barPct: 48 },
            { label: 'SMEM/CTA', value: '96 KB', barPct: 42 },
            { label: 'LMEM SPILL', value: '0 B', barPct: 0 },
          ],
          footer: 'index-bitwidth=32 cuts 64-bit address arithmetic register pressure by 25%',
        },
      },
    ],
    content: `# 渐进式降级：为什么 MLIR 不一步跳到 LLVM IR

直接把高层算子（如 MatMul + Bias + GeLU）翻译成 LLVM IR 的最大问题在于：**丢掉了循环结构与数据局部性语义**，导致后端很难重新识别出分块（Tiling）、算子融合和 Shared Memory 提升。MLIR 通过多层级 Dialect 把优化拆在最合适的抽象层完成。

## 一、从 Value 语义到 MemRef 缓冲的边界

### 1. Tensor 层完成 Tiling 与 Producer-Consumer Fusion
在 \`linalg.generic\` 阶段，所有操作数还是不可变的 SSA \`tensor\`。此时用 Transform Dialect（\`transform.structured.tile_using_forall\` + \`fuse_into_containing_op\`）可以无痛做多级分块：外层映射到 GPU Grid（\`gpu.block\`），内层映射到 Thread（\`gpu.thread\`），同时把逐元素激活函数直接融合进外层循环，避免写出中间大张量。

### 2. One-Shot Bufferization 的原地复用分析
只有切分完循环后，才运行 \`one-shot-bufferize\` 把 \`tensor\` 转成带步长信息的 \`memref\`。Bufferization 会做读写冲突分析（RaW / WaR），判断哪些中间张量可以原地覆写（in-place），避免无谓的 \`memref.alloc\` 与全局显存往返。

## 二、GPU 映射与内存层级提升

### 1. Parallel Loop 到 \`gpu.launch\` 与 Outlining
完成 \`convert-linalg-to-parallel-loops\` 后，\`gpu-map-parallel-loops\` 给循环贴上 \`gpu.loop_dim_map\` 属性，将迭代空间绑定到 \`blockIdx.x/y\` 和 \`threadIdx.x/y\`。随后的 \`gpu-kernel-outlining\` 把内核函数体抽离成独立的 \`gpu.module\`，宿主机侧则保留 \`gpu.launch_func\` 调用点。

### 2. Shared Memory 拷贝与 Vector 向量化
在进入 \`nvvm\` 前，关键性能差异来自两步：
- 把热 Tile 通过 \`memref.copy\` 显式提升到地址空间 \`#gpu.address_space<workgroup>\`（即 SMEM），并插入 \`gpu.barrier\`。
- 用 \`vector.transfer_read\` 生成 128-bit 向量加载，并在 \`nvgpu\` Dialect 下把 \`vector.contract\` 降级为 \`nvgpu.mma.sync\` 或 Hopper \`nvgpu.warpgroup.mma\`。

\`\`\`mlir
// Transform Dialect 驱动两级分块与 SMEM 提升示例
module attributes {transform.with_named_sequence} {
  transform.named_sequence @__transform_main(%root: !transform.any_op) {
    %mm = transform.structured.match ops{["linalg.matmul"]} in %root
      : (!transform.any_op) -> !transform.any_op
    // 1. 按 CTA 粒度 (128x128) 切分并映射到 gpu.block
    %tiled_blk, %forall_blk = transform.structured.tile_using_forall %mm
      tile_sizes [128, 128] ( mapping = [#gpu.block<y>, #gpu.block<x>] )
      : (!transform.any_op) -> (!transform.any_op, !transform.any_op)
    // 2. K 维按 32 切分，后续对子块执行 promote 到 workgroup 内存
    %tiled_k, %loop_k = transform.structured.tile_using_for %tiled_blk
      tile_sizes [0, 0, 32] : (!transform.any_op) -> (!transform.any_op, !transform.any_op)
    transform.yield
  }
}
\`\`\`

## 三、降级到 NVVM / PTX 时的三个高频坑点

1. **\`index-bitwidth=32\` 必须显式指定**：默认 64 位索引计算会在循环体内塞满 \`mul.wide\` / 64 位地址算术，寄存器压力暴涨 25% 以上。
2. **Alignment 丢失导致标量化**：\`memref\` 若未标注 \`alignment = 16\`，NVPTX 后端会把原本期望的 \`ld.global.v4.f32\` 退化成 4 条 32-bit 加载指令。
3. **排障务必配合 \`--mlir-print-ir-after-failure\` 与 \`ptxas -v\`**：直接看 \`ptxas\` 输出的 \`Used N registers, M bytes smem, K bytes lmem\`，一旦 \`lmem > 0\`（发生寄存器溢出到本地显存），吞吐立刻腰斩。`,
  },
  {
    slug: 'raft-log-compaction-snapshot',
    authorUsername: 'raft_gao',
    title: 'Raft 日志压实（Log Compaction）与 InstallSnapshot RPC 边界处理',
    createdAt: '2026-12-22T09:15:00.000Z',
    likeCount: 118,
    tags: ['Distributed', 'Systems', 'Algorithms'],
    images: [
      {
        filename: 'seed-tech-raft-log-compaction-snapshot-1.png',
        width: 800,
        height: 540,
        theme: 'light',
        kind: 'state_machine',
        tag: 'RAFT CONSENSUS',
        title: 'Leader Replication vs InstallSnapshot Fallback',
        subtitle: 'Triggered strictly when nextIndex[peer] <= lastIncludedIndex',
        data: {
          states: [
            { label: 'AppendEntries', sub: 'nextIdx > snapIdx', x: 0.14, y: 0.28, primary: true },
            { label: 'Log Truncated', sub: 'nextIdx <= snapIdx', x: 0.84, y: 0.28 },
            { label: 'InstallSnapshot', sub: 'Stream 1MB chunks', x: 0.84, y: 0.78, primary: true },
            { label: 'Apply & Resume', sub: 'nextIdx = snap+1', x: 0.14, y: 0.78 },
          ],
          transitions: [
            { from: 'AppendEntries', to: 'Log Truncated', label: 'lagging peer' },
            { from: 'Log Truncated', to: 'InstallSnapshot', label: 'send RPC' },
            { from: 'InstallSnapshot', to: 'Apply & Resume', label: 'done=true' },
            { from: 'Apply & Resume', to: 'AppendEntries', label: 'normal sync' },
          ],
          footer: 'Reject stale snapshots whenever lastIncludedIndex <= commitIndex',
        },
      },
      {
        filename: 'seed-tech-raft-log-compaction-snapshot-2.png',
        width: 760,
        height: 760,
        theme: 'dark',
        kind: 'memory_layout',
        tag: 'LOG INDEXING',
        title: 'Dummy Entry & Virtual-to-Physical Index Offset',
        subtitle: 'log[0] stores {index: lastIncludedIndex, term: lastIncludedTerm}',
        data: {
          rows: [
            {
              label: 'Logical',
              blocks: [
                { text: 'Compacted [1..1040]', span: 40, fill: 'striped' },
                { text: '1041', span: 15, fill: 'mid' },
                { text: '1042', span: 15, fill: 'mid' },
                { text: '1043..', span: 30, fill: 'ink' },
              ],
            },
            {
              label: 'RAM Slice',
              blocks: [
                { text: 'log[0] Dummy(1040)', span: 32, fill: 'light' },
                { text: 'log[1]', span: 18, fill: 'mid' },
                { text: 'log[2]', span: 18, fill: 'mid' },
                { text: 'log[3..k]', span: 32, fill: 'ink' },
              ],
            },
            {
              label: 'Disk Sync',
              blocks: [
                { text: '1. Snapshot + fsync + rename', span: 55, fill: 'ink' },
                { text: '2. Truncate WAL', span: 45, fill: 'mid' },
              ],
            },
          ],
          legend: ['Active Tail', 'Committed Suffix', 'Meta Sentinel', 'Truncated Free'],
          footer: 'Invariant: physical_idx = logical_idx - log[0].index (never negative)',
        },
      },
    ],
    content: `# Raft 工程实现最容易写挂的地方：日志压实与快照边界

很多同学写完论文里的 Leader Election 和 Log Replication 后觉得 Raft 已经稳了，结果一接入 Snapshot 就频繁出现 \`index out of range\`、状态机回退甚至线性一致性破坏。问题几乎都出在**虚拟下标换算、异步状态机应用与过时快照乱序**三个边界上。

## 一、哨兵节点（Dummy Entry）统一日志下标

### 1. 保留 \`log[0]\` 作为快照锚点
强烈建议在内存日志数组的 \`0\` 号槽位永久保留一个哨兵条目，记录 \`{ index: lastIncludedIndex, term: lastIncludedTerm }\`。这样无论是否发生过快照：
- 任意逻辑下标 \`i\` 对应的物理下标永远是 \`p = i - log[0].index\`；
- 计算 \`prevLogIndex\` 和 \`prevLogTerm\` 时，即便 \`prevLogIndex == lastIncludedIndex\` 也能直接命中 \`log[0]\`，省掉十几处 \`if prevLogIndex == lastIncludedIndex\` 的特判分支。

### 2. 持久化顺序决定崩溃恢复安全性
写盘时**必须先原子持久化 Snapshot 文件（写临时文件 + \`fsync\` + \`rename\`），再持久化 Raft 元数据与截断后的 WAL**，或者将两者放进同一个 RocksDB \`WriteBatch\`。如果先截断了日志、写快照前宕机，重启后中间一段已提交日志就永久蒸发了。

## 二、InstallSnapshot RPC 的五个防御性边界

### 1. 绝不能让旧快照倒灌状态机
网络延迟可能让一个早期的 \`InstallSnapshot\` 在 Follower 已经推进到更高 \`commitIndex\` 后才抵达。Follower 收到 RPC 后必须校验：
- 若 \`args.Term < currentTerm\`：立即拒绝；
- 若 \`args.LastIncludedIndex <= commitIndex\`：直接丢弃并回复当前 \`currentTerm\`（切忌覆盖状态机，否则会把已对客户端确认的写入抹回过去！）。

### 2. 截断日志时保留匹配的尾部后缀
如果 Follower 本地日志恰好包含 \`(args.LastIncludedIndex, args.LastIncludedTerm)\`，只需丢弃该位置及之前的条目，**保留其后的未提交后缀**；否则清空整段内存日志，只留下新的哨兵 \`log[0]\`。

\`\`\`go
func (rf *Raft) handleInstallSnapshot(args *InstallSnapshotArgs, reply *InstallSnapshotReply) {
    rf.mu.Lock()
    defer rf.mu.Unlock()
    reply.Term = rf.currentTerm
    if args.Term < rf.currentTerm {
        return
    }
    if args.Term > rf.currentTerm {
        rf.becomeFollowerLocked(args.Term)
    }
    rf.resetElectionTimerLocked()

    // 关键防回退：不接受落后于当前已提交位置或已有快照的包
    if args.LastIncludedIndex <= rf.commitIndex || args.LastIncludedIndex <= rf.lastIncludedIndex() {
        return
    }
    rf.trimLogWithSnapshotLocked(args.LastIncludedIndex, args.LastIncludedTerm)
    rf.commitIndex = args.LastIncludedIndex
    rf.lastApplied = args.LastIncludedIndex
    rf.persistStateAndSnapshotLocked(args.Data)

    // 通过有序通道交付给状态机，避免与普通 ApplyMsg 竞态
    rf.pendingSnapshot = &ApplyMsg{
        SnapshotValid: true,
        Snapshot:      args.Data,
        SnapshotTerm:  args.LastIncludedTerm,
        SnapshotIndex: args.LastIncludedIndex,
    }
    rf.applyCond.Signal()
}
\`\`\`

## 三、Apply 线程与 Snapshot 的并发竞态

生产实现（如 etcd/raft 与 TiKV）都把状态机执行放到独立 Apply goroutine。如果 RPC 处理协程直接同步回调状态机安装快照，而 Apply 协程正拿着旧批次日志往状态机里写，就会出现「旧日志盖掉新快照」的恶性 Bug。最稳妥的解法是**单一 Apply 循环串行消费**：把 \`pendingSnapshot\` 放在 Raft 结构体里，由同一个 Apply 线程优先排空快照，再继续按 \`lastApplied + 1\` 递送后续日志，彻底消除状态机层面的锁竞争与乱序。`,
  },
  {
    slug: 'rope-yarn-extrapolation',
    authorUsername: 'rope_tang',
    title: 'Transformer RoPE 旋转位置编码与 YaRN 频段外推完整推导',
    createdAt: '2026-12-18T14:20:00.000Z',
    likeCount: 129,
    tags: ['LLM', 'Transformer', 'Papers'],
    images: [
      {
        filename: 'seed-tech-rope-yarn-extrapolation-1.png',
        width: 800,
        height: 540,
        theme: 'light',
        kind: 'formula_card',
        tag: 'ROTARY EMBEDDING',
        title: 'RoPE Inner Product Invariance & YaRN Ramp',
        subtitle: 'Frequency-aware interpolation preserves local high-freq resolution',
        data: {
          equations: [
            { label: 'ROPE', expr: '<R_m q, R_n k> = Re( sum q_j k_j* e^{i(m-n)theta_j} )' },
            { label: 'YARN', expr: 'theta_j\' = (1 - gamma(r)) * theta_j / s + gamma(r) * theta_j' },
            { label: 'TEMP', expr: 'sqrt(1/t) = 0.1 * ln(s) + 1.0  (s = L\' / L)' },
          ],
          notes: [
            'High-freq dims (r > beta=32) stay native: gamma=1',
            'Low-freq dims (r < alpha=1) scale linearly: gamma=0',
            'Always compute inv_freq & cos/sin tables in FP32',
          ],
          footer: 'Orthogonal 2D rotations preserve norm and map cleanly to FlashAttention',
        },
      },
      {
        filename: 'seed-tech-rope-yarn-extrapolation-2.png',
        width: 800,
        height: 600,
        theme: 'dark',
        kind: 'benchmark_curve',
        tag: 'PG19 PERPLEXITY',
        title: 'Long-Context PPL (4K Pretrained -> 64K Eval)',
        subtitle: 'Llama-2-7B evaluated after 400 steps continual fine-tuning',
        data: {
          xLabel: 'Context Length',
          yLabel: 'PPL (lower=better)',
          xTicks: ['4K', '8K', '16K', '32K', '64K'],
          series: [
            { name: 'YaRN', points: [7.8, 7.7, 7.6, 7.5, 7.6], dashed: false },
            { name: 'Linear PI', points: [8.1, 8.4, 9.2, 11.4, 15.8], dashed: true },
            { name: 'NTK-Aware', points: [7.9, 8.0, 8.3, 9.1, 11.2], dashed: true },
          ],
          footer: 'Vanilla RoPE explodes past 8K (PPL > 118 at 16K); YaRN stays flat to 64K',
        },
      },
      {
        filename: 'seed-tech-rope-yarn-extrapolation-3.png',
        width: 760,
        height: 760,
        theme: 'light',
        kind: 'algorithm_grid',
        tag: 'SPECTRUM BANDS',
        title: 'RoPE 64 Dimension Pairs Partitioned by Wavelength',
        subtitle: 'alpha=1, beta=32 | High-freq untouched, Mid blended, Low scaled',
        data: {
          cols: ['+0', '+4', '+8', '+12'],
          rows: ['d0..15', 'd16..31', 'd32..47', 'd48..63'],
          cells: [
            ['EXACT', 'EXACT', 'EXACT', 'EXACT'],
            ['RAMP', 'RAMP', 'RAMP', 'RAMP'],
            ['RAMP', 'RAMP', 'SCALE', 'SCALE'],
            ['SCALE', 'SCALE', 'SCALE', 'SCALE'],
          ],
          highlights: [[0, 0], [0, 1], [0, 2], [0, 3]],
          caption: 'Highlighted = high-freq local syntax dims (gamma=1) | SCALE = theta/s',
        },
      },
    ],
    content: `# 从复数旋转到频段外推：RoPE 与 YaRN 数学本质

绝对位置编码难以泛化到训练长度之外，而相对位置偏置（如 ALiBi）又难以与 FlashAttention 的标准点积结构无损兼容。RoPE（Rotary Position Embedding）用极简的 2D 正交旋转，让**绝对位置编码在点积后自然退化为相对位置函数**。

## 一、RoPE 的复数形式与内积性质

### 1. 二维子空间旋转矩阵
将 \`d\` 维向量两两配对视为 \`d/2\` 个复数 \`z_k = x_{2k} + i x_{2k+1}\`，对位置 \`m\` 施加旋转 \`f(z_k, m) = z_k e^{i m \\theta_k}\`，其中角频率按几何级数分布：\`\\theta_k = b^{-2k/d}\`（经典 \`b = 10000\`，Llama-3 调高至 \`500000\`）。

### 2. 为什么只依赖相对距离 \`m - n\`
计算查询 \`q_m\` 与键 \`k_n\` 的实数内积等价于复共轭乘积的实部：
\`Re( (q_k e^{i m \\theta_k}) (k_k e^{i n \\theta_k})^* ) = Re( q_k k_k^* e^{i (m - n) \\theta_k} )\`。
旋转操作本身是正交变换，不改变向量模长，且不同频率维度形成从局部到全局的多尺度「二进制时钟」：低编号维度波长极短（负责捕捉相邻词序），高编号维度波长极长（负责感知文档级远距依赖）。

## 二、线性插值、NTK 与 YaRN 的演进逻辑

### 1. 为什么直接外推会炸、线性插值又伤局部
直接输入超过预训练长度 \`L\` 的序列时，低频维度进入模型从未见过的相位扇区，导致注意力分数失控（PPL 飙升至数百）。线性位置插值（PI）把所有维度统一除以缩放比 \`s = L'/L\`，虽然压回了训练相位域，却把高频局部维度挤成一团，破坏近邻分辨力。

### 2. YaRN 的三段式频段划分与熵温度补偿
YaRN（Yet another RoPE extensioN）以波长 \`\\lambda_k = 2\\pi / \\theta_k\` 在原始上下文 \`L\` 内旋转的圈数 \`r(k) = L / \\lambda_k\` 为判据：
- **高频段**（\`r > \\beta\`，典型 \`\\beta = 32\`）：在训练时已转满几十圈，相位分布完备，**不做插值**（\`\\gamma = 1\`）；
- **低频段**（\`r < \\alpha\`，典型 \`\\alpha = 1\`）：训练时连一圈都没转完，外推必出界，**纯线性插值**（\`\\gamma = 0\`）；
- **中频段**（\`\\alpha \\le r \\le \\beta\`）：线性斜坡 \`\\gamma = (r - \\alpha)/(\\beta - \\alpha)\` 平滑过渡。

同时，长度拉长 \`s\` 倍后 Softmax 分母项数增加导致注意力分布变平（熵增大），YaRN 在进入 Softmax 前对 logits 乘以温度修正系数 \`\\sqrt{1/t} = 0.1 \\ln(s) + 1\`（等效把 \`q\` 和 \`k\` 各自放大 \`\\sqrt{1/t}\`），零开销兼容 FlashAttention。

\`\`\`python
import math
import torch

def build_yarn_inv_freq(head_dim: int, base: float, orig_len: int, scale: float,
                        alpha: float = 1.0, beta: float = 32.0):
    dim_idx = torch.arange(0, head_dim, 2, dtype=torch.float32)
    base_freq = 1.0 / (base ** (dim_idx / head_dim))
    wavelengths = 2.0 * math.pi / base_freq
    rotations = orig_len / wavelengths

    # gamma=1 保留原高频，gamma=0 线性缩放低频
    gamma = torch.clamp((rotations - alpha) / (beta - alpha), 0.0, 1.0)
    yarn_freq = (1.0 - gamma) * (base_freq / scale) + gamma * base_freq
    mscale = 0.1 * math.log(scale) + 1.0
    return yarn_freq, mscale
\`\`\`

## 三、工程落地时的两个实操经验

1. **\`inv_freq\` 必须全程用 FP32 计算**：FP16/BF16 下大位置下标 \`m = 65536\` 乘以高频 \`\\theta_0 = 1.0\` 会出现严重相位舍入误差，哪怕模型权重是 BF16，RoPE 的 \`cos/sin\` 表也务必在 FP32 生成后再 cast。
2. **动态 YaRN vs 静态 YaRN**：如果服务同时承接 2K 短请求和 128K 长文档，仅在 \`seq_len > orig_len\` 时按当前实际长度动态算 \`scale\`，可彻底避免短文本评测掉点。`,
  },
  {
    slug: 'speculative-decoding-rejection',
    authorUsername: 'vllm_xu',
    title: 'Speculative Decoding 拒绝采样证明与草稿步长权衡',
    createdAt: '2026-12-15T11:30:00.000Z',
    likeCount: 121,
    tags: ['LLM', 'Algorithms', 'Papers', 'KV-Cache'],
    images: [
      {
        filename: 'seed-tech-speculative-decoding-rejection-1.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'formula_card',
        tag: 'EXACT SAMPLING',
        title: 'Modified Rejection Sampling Exactness Proof',
        subtitle: 'Output distribution equals target p(x) identically for any draft q(x)',
        data: {
          equations: [
            { label: 'ACCEPT', expr: 'P_acc(x) = q(x) * min(1, p(x)/q(x)) = min(p(x), q(x))' },
            { label: 'RESID', expr: 'P_rej(x) = (1-alpha) * max(0, p(x)-q(x)) / (1-alpha)' },
            { label: 'EXACT', expr: 'P(X=x) = min(p,q) + max(0, p-q) == p(x)' },
          ],
          notes: [
            'Expected tokens / verify = (1 - alpha^(K+1)) / (1 - alpha)',
            'Net speedup S(K) = E[N] / (c*K + 1)',
            'Zero quality loss; auto-disable when batch hits compute-bound',
          ],
          footer: 'Mathematically identical target distribution regardless of draft accuracy',
        },
      },
      {
        filename: 'seed-tech-speculative-decoding-rejection-2.png',
        width: 800,
        height: 600,
        theme: 'light',
        kind: 'benchmark_curve',
        tag: 'SPEEDUP CURVE',
        title: 'Net Wall-Clock Speedup vs Draft Step K',
        subtitle: 'Target 70B + Draft 1.5B (cost ratio c=0.06), varying alpha',
        data: {
          xLabel: 'Draft Steps K',
          yLabel: 'Speedup (x)',
          xTicks: ['K=1', 'K=3', 'K=5', 'K=7', 'K=9'],
          series: [
            { name: 'alpha=0.85', points: [1.74, 2.52, 2.86, 2.91, 2.78], dashed: false },
            { name: 'alpha=0.70', points: [1.60, 2.04, 2.08, 1.94, 1.76], dashed: true },
            { name: 'alpha=0.50', points: [1.41, 1.52, 1.41, 1.25, 1.11], dashed: true },
          ],
          footer: 'Code tasks (alpha~0.85) peak at K=5..7; creative writing peaks at K=2..3',
        },
      },
    ],
    content: `# 为什么 Speculative Decoding 既能加速 2.5x 又能数学无损

LLM 自回归解码在 batch 较小时完全受限于显存带宽（Memory-Bound）：读一遍 70B 权重只算 1 个 token，和一次并行校验 6 个 token 的耗时几乎相等。投机解码（Speculative Decoding）正是用小草稿模型 \`q\` 串联猜 \`K\` 步，再让大模型 \`p\` 单次前向并行校验，把空转的 Tensor Core 算力变现为吞吐。

## 一、修正拒绝采样的无损证明

### 1. 接受与残差重采样规则
给定草稿模型采出的候选 token \`x ~ q(x)\`，我们以概率 \`min(1, p(x)/q(x))\` 接受它。如果被拒绝，则不再继续信任后续草稿，而是从归一化残差分布 \`p'(x) = norm(max(0, p(x) - q(x)))\` 中采样一个修正 token 并立刻结束本轮校验。

### 2. 两行代数验证 \`P(输出 = x) == p(x)\`
记总接受率为 \`\\alpha = \\sum_y \\min(p(y), q(y))\`，则总拒绝率 \`1 - \\alpha = \\sum_y \\max(0, p(y) - q(y))\`恰好等于残差分布的归一化分母 \`Z\`！因此任意 token \`x\` 被输出的概率是两条互斥路径之和：
- 路径一（直接被接受）：\`q(x) \\cdot \\min(1, p(x)/q(x)) = \\min(p(x), q(x))\`；
- 路径二（拒绝后由残差采出）：\`(1 - \\alpha) \\cdot \\frac{\\max(0, p(x) - q(x))}{1 - \\alpha} = \\max(0, p(x) - q(x))\`。
两者相加恒等于 \`p(x)\`。哪怕草稿模型 \`q\` 胡言乱语，最终输出分布依然与大模型 \`p\` **严格同分布**（只是接受率低导致加速比归零）。

## 二、草稿步长 \`K\` 与期望加速比建模

### 1. 期望产出 Token 数
由于拒绝时会补发 1 个修正 token，若 \`K\` 个草稿全部被接受，大模型还能顺手多吐出第 \`K+1\` 个 bonus token。假设每步接受率独立近似为 \`\\alpha\`，单轮校验期望产出：
\`E[N] = \\frac{1 - \\alpha^{K+1}}{1 - \\alpha}\`。

### 2. 净加速比公式与拐点
设草稿模型单步耗时是大模型单次校验的 \`c\` 倍（例如 1.5B vs 70B 约 \`c = 0.05\`），则理论壁钟加速比为：
\`S(K) = \\frac{1 - \\alpha^{K+1}}{(1 - \\alpha)(cK + 1)}\`。
当 \`K\` 过大时，分子趋近常数 \`1/(1-\\alpha)\`，分母 \`cK+1\` 却持续线性膨胀，速度反而倒退。在代码补全场景 \`\\alpha \\approx 0.85\` 时最优 \`K = 5\\sim 7\`；在创意写作 \`\\alpha \\approx 0.60\` 时最优 \`K = 2\\sim 3\`。

\`\`\`python
import torch

@torch.no_grad()
def speculative_verify_step(draft_tokens: torch.Tensor,
                            q_probs: torch.Tensor,   # [K, V]
                            p_probs: torch.Tensor):  # [K+1, V]
    K = draft_tokens.size(0)
    accepted = []
    for i in range(K):
        tok = int(draft_tokens[i])
        ratio = p_probs[i, tok] / torch.clamp(q_probs[i, tok], min=1e-12)
        if torch.rand(1, device=p_probs.device).item() < min(1.0, ratio.item()):
            accepted.append(tok)
        else:
            # 从残差分布 max(0, p - q) 采样修正 token，立刻终止本轮
            residual = torch.clamp(p_probs[i] - q_probs[i], min=0.0)
            residual /= residual.sum()
            corr_tok = int(torch.multinomial(residual, num_samples=1))
            accepted.append(corr_tok)
            return accepted
    # 全部 K 个草稿通过，白嫖第 K+1 个 bonus token
    bonus = int(torch.multinomial(p_probs[K], num_samples=1))
    accepted.append(bonus)
    return accepted
\`\`\`

## 三、大 Batch 场景为什么投机解码会失效

生产部署常踩的坑是在高并发（如 \`batch = 64\`）下盲目打开投机解码。当 \`batch * (K + 1)\` 超过 GPU 的算术强度拐点（H100 FP16 约 \`295 FLOPs/Byte\`）后，大模型校验本身从 Memory-Bound 变成 Compute-Bound，耗时随 \`K\` 线性飙升。成熟引擎（vLLM / SGLang）的做法是**动态自适应 \`K\`**：低并发时开 \`K=5\` 或 EAGLE-2 树状草稿，当活跃 batch 超过阈值（如 32）时自动退回 \`K=0\` 纯常规解码。`,
  },
  {
    slug: 'deepseek-mla-kv-compression',
    authorUsername: 'rope_tang',
    title: 'DeepSeek MLA（Multi-Head Latent Attention）低秩 KV 压缩推导',
    createdAt: '2026-12-12T16:00:00.000Z',
    likeCount: 141,
    tags: ['LLM', 'Transformer', 'KV-Cache', 'Papers'],
    images: [
      {
        filename: 'seed-tech-deepseek-mla-kv-compression-1.png',
        width: 720,
        height: 860,
        theme: 'light',
        kind: 'architecture',
        tag: 'DEEPSEEK MLA',
        title: 'Low-Rank KV Latent Compression + Decoupled RoPE',
        subtitle: 'Cache only c_KV (512d) + k_R (64d) per token = 93.3% KV saving',
        data: {
          cols: 2,
          rows: 4,
          nodes: [
            { label: 'Hidden h_t', sub: '5120d input token', col: 0, row: 0, spanCol: 2, tone: 'light' },
            { label: 'Down-Proj KV', sub: 'c_KV (512d latent)', col: 0, row: 1, tone: 'ink' },
            { label: 'Decoupled RoPE', sub: 'k_R (64d shared)', col: 1, row: 1, tone: 'mid' },
            { label: 'KV-Cache Pool', sub: '576 floats/tok/layer', col: 0, row: 2, spanCol: 2, tone: 'ink' },
            { label: 'Absorbed Attn', sub: 'W_UK in Q | W_UV in O', col: 0, row: 3, spanCol: 2, tone: 'mid' },
          ],
          edges: [
            [0, 1, 'W_DKV'],
            [0, 2, 'RoPE'],
            [1, 3, '512d'],
            [2, 3, '64d'],
            [3, 4, 'FlashMLA'],
          ],
          footer: 'DeepSeek-V2/V3: 576 cached floats vs 32768 in 128-head MHA (56x smaller)',
        },
      },
      {
        filename: 'seed-tech-deepseek-mla-kv-compression-2.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'formula_card',
        tag: 'MATRIX ABSORPTION',
        title: 'Associative Weight Absorption in MLA Decode',
        subtitle: 'Eliminates materializing full K_C and V_C tensors during generation',
        data: {
          equations: [
            { label: 'ABSORB Q', expr: '(c_Q W_UQ)^T (c_KV W_UK) = c_Q^T (W_UQ W_UK^T) c_KV' },
            { label: 'ABSORB O', expr: '(sum a_ts c_KV) (W_UV W_O)  [zero V materialization]' },
          ],
          table: {
            headers: ['Channel', 'Dims', 'Cached?', 'Role'],
            rows: [
              ['c_KV (NoPE)', '512', 'YES', 'Absorbed content latent'],
              ['k_R (RoPE)', '64', 'YES', 'Shared rotary phase'],
              ['Total / Tok', '576', '1.75%', 'vs 32768 in 128h MHA'],
            ],
          },
          footer: 'Turns 128-head decode into a single MQA-like latent read of 576 dims',
        },
      },
      {
        filename: 'seed-tech-deepseek-mla-kv-compression-3.png',
        width: 800,
        height: 600,
        theme: 'light',
        kind: 'bar_comparison',
        tag: 'KV FOOTPRINT',
        title: 'Per-Token KV-Cache Elements per Layer (128 Heads, d=128)',
        subtitle: 'Comparison of MHA, GQA-8, DeepSeek MLA, and MQA-1',
        data: {
          unit: 'dims',
          items: [
            { label: 'MHA (128 kv)', value: 32768, note: '100%' },
            { label: 'GQA (8 kv)', value: 2048, note: '6.25%' },
            { label: 'MLA (512+64)', value: 576, accent: true, note: '1.75%' },
            { label: 'MQA (1 kv)', value: 256, note: '0.78%' },
          ],
          footer: 'MLA retains 128 independent heads while using 3.5x less KV than GQA-8',
        },
      },
    ],
    content: `# DeepSeek MLA 如何同时做到比 MHA 更强、比 GQA-8 显存更小

传统减缓 KV-Cache 膨胀的路线是 MQA / GQA——直接砍 KV 头数，代价是不同头之间的表示多样性下降。DeepSeek-V2/V3 提出的 **MLA（Multi-Head Latent Attention）** 换了一条思路：把所有头的 K 和 V 联合压缩到一个低秩潜在向量 \`c_t^{KV}\` 里，推理时利用矩阵乘法结合律把上投影权重「吸收」进 Q 和 O，做到**只缓存 576 维、却保留 128 个独立注意力头的表达力**。

## 一、联合低秩压缩与矩阵吸收推导

### 1. 压缩与还原公式
对每个 token 的隐藏状态 \`h_t \\in \\mathbb{R}^{d}\`，MLA 先用下投影得到维度仅 \`d_c = 512\` 的压缩潜在向量：
\`c_t^{KV} = W^{DKV} h_t\`。
在训练或 Prefill 阶段，再通过上投影还原出全部 \`n_h\` 个头的键和值：
\`k_t^C = W^{UK} c_t^{KV}, \\quad v_t^C = W^{UV} c_t^{KV}\`。

### 2. 解码阶段的矩阵吸收（Weight Absorption）
如果解码时真的还原出 \`k_t^C\`，显存带宽还是没省。但把点积展开就能发现结合律魔法：
\`(q_t^C)^T k_s^C = (W^{UQ} c_t^Q)^T (W^{UK} c_s^{KV}) = (c_t^Q)^T \\underbrace{((W^{UQ})^T W^{UK})}_{\\text{吸收进 } Q \\text{ 侧}} c_s^{KV}\`。
同理，注意力加权求和后的输出 \`\\sum_s a_{ts} v_s^C W^O = (\\sum_s a_{ts} c_s^{KV}) (W^{UV} W^O)\`，上投影 \`W^{UV}\` 可以完全吸收进输出矩阵 \`W^O\`！于是解码阶段直接拿 128 个变换后的 \`q\` 去和**同一份 512 维 \`c_s^{KV}\`** 做类似 MQA 的运算，连上投影后的 K/V 都不用显式实例化。

## 二、为什么必须引入 Decoupled RoPE

### 1. RoPE 会打破矩阵吸收的结合律
如果直接在 \`q_t^C\` 和 \`k_s^C\` 上施加位置旋转矩阵 \`R_t, R_s\`，点积里会夹进一个与位置相关的矩阵 \`R_{s-t}\`：
\`(W^{UQ} c_t^Q)^T R_{s-t} W^{UK} c_s^{KV}\`，此时 \`W^{UK}\` 被 \`R_{s-t}\` 隔开，无法预先与 \`W^{UQ}\` 合并！

### 2. 拆出 64 维共享位置通道
MLA 的精妙解法是 **Decoupled RoPE**：把每个头的 Query 和 Key 拆成「内容通道（NoPE，不加旋转，可吸收）」和「位置通道（RoPE，\`d_h^R = 64\`）」，并且位置通道的 Key \`k_t^R = \\text{RoPE}(W^{KR} h_t)\` 在所有注意力头之间**共享同一份 64 维向量**。最终每个 token 每层只需缓存 \`[c_t^{KV} (512) || k_t^R (64)]\` 共 576 个标量，仅为同等 128 头 MHA（32768 标量）的 **1.75%**。

\`\`\`python
import torch
import torch.nn.functional as F

def mla_decode_absorbed(c_q, c_kv_cache, k_r_cache, q_r, W_uq, W_uk, W_uv, W_o):
    """
    c_q:        [B, d_cq]           当前步压缩 Q
    c_kv_cache: [B, S, d_c]         缓存的 512 维潜在向量
    k_r_cache:  [B, S, d_r]         缓存的 64 维共享 RoPE Key
    q_r:        [B, H, d_r]         当前步 RoPE Query
    W_uq:       [H, d_cq, d_hn]     W_uk: [H, d_c, d_hn]
    """
    # 1. 把 W_uk 吸收到 Q 侧：得到 [B, H, d_c] 的吸收后 Query
    q_nope = torch.einsum("bd,hdn->bhn", c_q, W_uq)
    q_absorbed = torch.einsum("bhn,hcn->bhc", q_nope, W_uk)

    # 2. 直接在压缩潜在空间与 64 维 RoPE 空间算注意力分数
    scores_nope = torch.einsum("bhc,bsc->bhs", q_absorbed, c_kv_cache)
    scores_rope = torch.einsum("bhr,bsr->bhs", q_r, k_r_cache)
    scale = (W_uq.size(-1) + q_r.size(-1)) ** -0.5
    attn = F.softmax((scores_nope + scores_rope) * scale, dim=-1)

    # 3. 先在 512 维潜在空间聚合，再通过 W_uv 和 W_o 一次性投影输出
    latent_out = torch.einsum("bhs,bsc->bhc", attn, c_kv_cache)
    v_out = torch.einsum("bhc,hcv->bhv", latent_out, W_uv)
    return torch.einsum("bhv,hvd->bd", v_out, W_o)
\`\`\`

## 三、Prefill 与 Decode 的双路径工程策略

实际部署（如 FlashMLA / SGLang）会对两个阶段走不同算子路径：
- **Prefill 阶段（Compute-Bound）**：不走矩阵吸收（因为吸收会让每个 token 多做一次 \`H × d_c\` 维度扩展反而增加 FLOPs），而是直接展开成常规 \`head_dim = 192 / 128\` 的 FlashAttention；
- **Decode 阶段（Memory-Bound）**：切换到矩阵吸收路径，配合 \`FlashMLA\` 专门针对 \`head_dim_k=576, head_dim_v=512\` 优化的 Hopper 内核，实测在 H800 上达到 3000 GB/s 显存带宽利用率。`,
  },
  {
    slug: 'moe-routing-all-to-all',
    authorUsername: 'tensor_wu',
    title: 'MoE 稀疏专家路由负载均衡与 All-to-All 通信瓶颈剖析',
    createdAt: '2026-12-06T13:25:00.000Z',
    likeCount: 108,
    tags: ['LLM', 'Distributed', 'Transformer', 'CUDA'],
    images: [
      {
        filename: 'seed-tech-moe-routing-all-to-all-1.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'architecture',
        tag: 'EXPERT PARALLEL',
        title: 'MoE Dispatch / GroupedGEMM / Combine Pipeline',
        subtitle: 'Dual-microbatch overlap hides All-to-All behind Attention & Shared Expert',
        data: {
          cols: 4,
          rows: 2,
          nodes: [
            { label: 'Top-K Router', sub: 'Aux-Loss-Free b_i', col: 0, row: 0, tone: 'light' },
            { label: 'A2A Dispatch', sub: 'NVLink -> RDMA IB', col: 1, row: 0, tone: 'mid' },
            { label: 'Grouped GEMM', sub: 'Variable-M FFN', col: 2, row: 0, tone: 'ink' },
            { label: 'A2A Combine', sub: 'Weighted Sum', col: 3, row: 0, tone: 'mid' },
            { label: 'Dual-Batch B', sub: 'Overlaps Attn + Shared Expert while Batch A runs RDMA', col: 0, row: 1, spanCol: 4, tone: 'light' },
          ],
          edges: [
            [0, 1, 'M<=4 nodes'],
            [1, 2, 'tokens'],
            [2, 3, 'outputs'],
          ],
          footer: 'Node-limited routing (M<=4 nodes) cuts cross-node IB traffic by 50%',
        },
      },
      {
        filename: 'seed-tech-moe-routing-all-to-all-2.png',
        width: 760,
        height: 760,
        theme: 'dark',
        kind: 'bar_comparison',
        tag: 'STEP BREAKDOWN',
        title: 'MoE Layer Latency Breakdown (EP=64, 8x8 H800)',
        subtitle: 'Naive synchronous EP vs DeepEP overlapped dual-batch',
        data: {
          unit: 'ms',
          items: [
            { label: 'Naive Total', value: 7.9, note: 'sync wait' },
            { label: 'Naive A2A Stall', value: 4.8, note: '61% idle' },
            { label: 'Overlapped Total', value: 3.9, accent: true, note: '2.0x fast' },
            { label: 'Exposed A2A', value: 1.4, accent: true, note: 'IBGDA' },
          ],
          footer: 'Dual-microbatch pipelining + IBGDA hides >70% of cross-node A2A wait',
        },
      },
    ],
    content: `# MoE 训练与推理的真正门槛：不是算力，是路由均衡与 All-to-All

把稠密 FFN 换成 64–256 个稀疏专家后，总参数量翻 10 倍而单 token FLOPs 几乎不变。但工程上真正决定 MFU（Model FLOPs Utilization）的，往往不是单卡矩阵乘，而是**专家路由塌缩**与**跨节点 All-to-All 尾延迟**。

## 一、路由负载均衡：从 Auxiliary Loss 到无辅助损失策略

### 1. 经典 Aux Loss 的精度副作用
如果不加约束，门控网络（Router）会迅速陷入「马太效应」：少数热专家拿到 80% token，触发容量因子（Capacity Factor）截断丢词，其他 GPU 空转等同步。传统 Switch Transformer 加入辅助均衡损失 \`L_{aux} = \\alpha N \\sum_i f_i P_i\`，但 \`\\alpha\` 太小压不住热点，\`\\alpha\` 太大又会在梯度里与语言建模损失打架，拖垮验证集 Perplexity。

### 2. Auxiliary-Loss-Free 动态偏置法
DeepSeek-V3 验证了更干净的解法：给每个专家维护一个**不参与梯度反传的动态偏置 \`b_i\`**，路由选 Top-K 时看 \`s_{t,i} + b_i\`，而最终专家加权合并仍用原始门控分数 \`s_{t,i}\`。每个 step 结束后统计各专家负载：超载的 \`b_i -= \\gamma\`，欠载的 \`b_i += \\gamma\`（典型 \`\\gamma = 0.001\`）。这样既把负载方差压到接近 0，又完全不污染主任务梯度。

## 二、All-to-All 通信瓶颈与拓扑感知路由

### 1. 跨机带宽断崖与 Node-Limited Routing
单机 8 卡间 NVLink 双向带宽达 400–900 GB/s，跨机 InfiniBand 网卡却常只有 50 GB/s/卡（相差 8–18 倍）。如果 Top-8 专家随机散落在 8 个不同节点，每个 token 都要跨 IB 复制 8 次。**Node-Limited Routing** 强制每个 token 最多只能路由到 \`M = 4\` 个节点上的专家，直接把跨机通信上限砍半，且实验证明对收敛精度几乎零影响。

### 2. Dual-Microbatch 通信计算全重叠
在 EP=64 以上规模，一次同步 \`All-to-All Dispatch -> GroupedGEMM -> All-to-All Combine\` 会让通信占掉 45% 以上层耗时。主流解法（如 DualPipe / DeepEP）把一个 batch 拆成两个微批次 \`A\` 和 \`B\`：当 \`A\` 在 IB 网卡上跑 Dispatch/Combine 时，SM 正全速算 \`B\` 的 Attention、Shared Expert 与本地专家 GroupedGEMM；低延迟推理下甚至用 IBGDA（GPUDirect Async）让 GPU 内核直接敲网卡 doorbell，绕过 CPU 代理线程消除微秒级抖动。

\`\`\`python
import torch

def update_router_bias_no_aux(expert_counts: torch.Tensor, bias: torch.Tensor,
                              gamma: float = 1e-3) -> torch.Tensor:
    """无辅助损失负载均衡：仅调整选路偏置，不污染反向梯度"""
    mean_load = expert_counts.float().mean()
    overload = (expert_counts > mean_load).float()
    underload = (expert_counts < mean_load).float()
    return bias - gamma * overload + gamma * underload

def node_limited_topk(scores: torch.Tensor, bias: torch.Tensor,
                      num_nodes: int, top_nodes: int, top_k: int):
    # scores: [T, E], E = num_nodes * experts_per_node
    T, E = scores.shape
    epn = E // num_nodes
    biased = scores + bias.unsqueeze(0)
    # 按节点聚合每节点前 2 大专家分，筛出 top_nodes 个节点
    node_scores = biased.view(T, num_nodes, epn).topk(2, dim=-1).values.sum(dim=-1)
    top_node_idx = node_scores.topk(top_nodes, dim=-1).indices
    node_mask = torch.zeros(T, num_nodes, dtype=torch.bool, device=scores.device)
    node_mask.scatter_(1, top_node_idx, True)
    masked = biased.masked_fill(~node_mask.repeat_interleave(epn, dim=-1), -1e9)
    topk_idx = masked.topk(top_k, dim=-1).indices
    # 合并权重取原始无偏置分数并归一化
    weights = scores.gather(1, topk_idx)
    return topk_idx, weights / (weights.sum(dim=-1, keepdim=True) + 1e-9)
\`\`\`

## 三、Grouped GEMM 的不规则形状痛点

Dispatch 完成后，单卡上 4 个专家收到的 token 数可能分别是 \`[13, 97, 42, 188]\`。如果写 Python \`for\` 循环逐个调 \`torch.mm\`，不仅 kernel launch 开销巨大，小专家也完全填不满 SM。务必使用 **CUTLASS Grouped GEMM** 或 Triton persistent grouped kernel，把多个变长矩阵乘打包进单次 Grid 启动，按 Tile 队列动态派发给空闲 SM，把尾部空转压到 5% 以内。`,
  },
  {
    slug: 'cuda-smem-bank-conflict-swizzle',
    authorUsername: 'cuda_he',
    title: 'CUDA Shared Memory Bank Conflict 与 Swizzle 排布实测',
    createdAt: '2026-12-01T10:05:00.000Z',
    likeCount: 104,
    tags: ['CUDA', 'Systems', 'Compiler'],
    images: [
      {
        filename: 'seed-tech-cuda-smem-bank-conflict-swizzle-1.png',
        width: 760,
        height: 760,
        theme: 'dark',
        kind: 'algorithm_grid',
        tag: 'SMEM SWIZZLE',
        title: 'XOR Swizzle Mapping (4x4 Chunk -> Bank Group)',
        subtitle: 'col_swizzled = col ^ row eliminates 32-way column conflict',
        data: {
          cols: ['C0', 'C1', 'C2', 'C3'],
          rows: ['R0', 'R1', 'R2', 'R3'],
          cells: [
            ['B0', 'B1', 'B2', 'B3'],
            ['B1', 'B0', 'B3', 'B2'],
            ['B2', 'B3', 'B0', 'B1'],
            ['B3', 'B2', 'B1', 'B0'],
          ],
          highlights: [[0, 0], [1, 1], [2, 2], [3, 3]],
          caption: 'Row read: {B0,B1,B2,B3} | Col read: {B0,B1,B2,B3} | 0 conflicts, 0 padding',
        },
      },
    ],
    content: `# 告别 +1 Padding：用 XOR Swizzle 零开销消灭 Shared Memory Bank Conflict

Shared Memory（SMEM）按 4 字节（32-bit）步长划分为 **32 个独立 Bank**（\`bank = (byte_addr / 4) % 32\`）。一个 Warp 内的 32 个线程如果同时访问同一个 Bank 里的**不同地址**，硬件只能把事务串行回放（最坏 32-way conflict，延迟暴增 32 倍）。

## 一、为什么矩阵转置和 \`ldmatrix\` 特别容易撞 Bank

### 1. 经典 32×32 转置的 32-way 灾难
在 \`float tile[32][32]\` 中，同一行相邻元素落在 Bank \`0..31\`，按行写入完全无冲突；但按列读出时，第 \`t\` 个线程读 \`tile[t][col]\`，地址差恰好是 \`32 * 4 = 128\` 字节（32 个 Bank 的整数倍），全 Warp 32 个线程死死撞在同一个 Bank 上。

### 2. \`+1 Padding\` 的隐藏代价
教材里常教把数组改成 \`float tile[32][33]\` 错开 Bank。这在简单转置里够用，但在现代 Tensor Core 内核里会立刻翻车：
- 破坏 **16 字节对齐**，无法使用 \`cp.async.cg\`（128-bit）或 \`ldmatrix.sync.aligned.x4\`；
- 浪费宝贵的 SMEM 容量（Hopper 每个 CTA 228KB 寸土寸金），尤其在 FP16 128×64 Tile 下额外 padding 会直接把双缓冲挤出 SMEM 上限。

## 二、XOR Swizzle 数学原理与实测对比

### 1. 异或置换为何是双射且保对齐
按 16 字节（8 个 FP16 或 4 个 FP32）为基本块（chunk），对第 \`row\` 行第 \`chunk\` 块，存储位置改为：
\`phys_chunk = chunk ^ (row & 0x7)\`。
因为异或在 \`GF(2)^3\` 上是严格双射：
- **按行访问**：固定 \`row\`，\`chunk\` 遍历 \`0..7\` 时 \`chunk ^ row\` 仍是 \`0..7\` 的全排列，且保持 16 字节严格对齐；
- **按列访问**：固定 \`chunk\`，\`row\` 遍历 \`0..7\` 时 \`chunk ^ row\` 同样覆盖全部 8 个不同 chunk（对应 32 个独立 Bank），**行读与列读同时实现 0 Bank Conflict，且零额外内存开销**。

\`\`\`cpp
// 无 Bank Conflict 且支持 128-bit 对齐的 FP32 32x32 矩阵转置核心片段
__global__ void transpose_swizzle(const float* __restrict__ in,
                                  float* __restrict__ out, int N) {
    __shared__ float smem[32][32]; // 无需 +1 padding，保持 16B 对齐
    int tx = threadIdx.x, ty = threadIdx.y;
    int gx = blockIdx.x * 32 + tx;
    int gy = blockIdx.y * 32 + ty;

    // 写入阶段：按行 XOR 置换列索引
    if (gx < N && gy < N) {
        int swizzled_col = tx ^ ty;
        smem[ty][swizzled_col] = in[gy * N + gx];
    }
    __syncthreads();

    // 读出阶段：转置坐标后用相同 XOR 公式逆映射
    int ox = blockIdx.y * 32 + tx;
    int oy = blockIdx.x * 32 + ty;
    if (ox < N && oy < N) {
        int swizzled_col = ty ^ tx;
        out[oy * N + ox] = smem[tx][swizzled_col];
    }
}
\`\`\`

## 三、Nsight Compute（ncu）实测数据（RTX 4090 / 8192×8192 FP32）

用 \`ncu --metrics l1tex__data_bank_conflicts_pipe_lsu_mem_shared_op_ld.sum\` 实测三种实现：
- **Naive \`[32][32]\`**：32-way conflict，共享内存负载回放 32x，有效显存带宽 **412 GB/s**；
- **Padding \`[32][33]\`**：0 conflict，但无法 128-bit 向量化加载，有效带宽 **785 GB/s**；
- **XOR Swizzle \`[32][32]\` + \`float4\` 向量化**：0 conflict 且 100% 合并访存，有效带宽 **892 GB/s**（达 4090 实测极限带宽的 93%）。

如果你使用 CUTLASS / CuTe，这套映射已经被抽象成 \`Swizzle<B, M, S>\`（例如 Hopper TMA 128B 对应 \`Swizzle<3, 4, 3>\`），不需要手写位运算，但理解底层 XOR 双射是在 NCU 里看懂 \`l1tex\` 指标的前提。`,
  },
  {
    slug: 'continuous-batching-chunked-prefill',
    authorUsername: 'vllm_xu',
    title: 'Continuous Batching 与 Chunked Prefill 消除 TTFT 抖动',
    createdAt: '2026-11-26T15:50:00.000Z',
    likeCount: 97,
    tags: ['LLM', 'KV-Cache', 'Systems'],
    content: `# 从 Static Batching 到 Chunked Prefill：驯服在线推理的尾延迟

在生产 LLM 服务中，用户感知到的两个核心 SLA 是 **TTFT（Time To First Token）** 和 **TPOT（Time Per Output Token / ITL）**。即便单卡离线吞吐看着很美，一旦长 Prompt 和短对话混跑，TPOT 的 p99 就会剧烈毛刺，根因全在调度粒度上。

## 一、Continuous Batching（Iteration-Level Scheduling）

### 1. 静态批处理的「木桶效应」
传统 Static Batching 必须等一个 Batch 里**最长**的请求吐出 \`EOS\` 才释放整批槽位，先结束的短请求只能空占显存和计算槽位陪跑，有效算力浪费常超 40%。

### 2. 按单步 Iteration 动态插拔请求
Orca / vLLM 采用 Iteration-Level Scheduling：每个前向步结束后，完成的序列立刻踢出，新到达的请求立刻塞入空闲槽位。由于不同序列处于不同的解码位置，Attention 算子按序列独立索引 KV-Cache，而最耗时的 Linear（QKV/Out/FFN）则把所有活跃 token 拼成一块扁平张量 \`[total_tokens, hidden]\` 统一跑一次大 GEMM。

## 二、Prefill 与 Decode 混跑的互锁矛盾

### 1. Generation Stall（生成卡顿）现象
纯 Continuous Batching 仍有一个致命缺陷：当一条 **16K 长度的文档总结请求** 突然进场做 Prefill 时，单次前向可能耗掉 **480ms**。如果调度器采用 Prefill-First，正在流畅输出文字的 30 个聊天用户会集体卡顿半秒（TPOT 尖刺）；如果采用 Decode-First，长请求又会被饥饿拖垮 TTFT。

### 2. Chunked Prefill（Sarathi-Serve）的 Piggyback 思路
Chunked Prefill 设定一个严格的单步 token 预算 \`max_num_batched_tokens\`（例如 \`2048\`）：
- 优先把当前所有活跃的 Decode 请求放进本步（比如 64 个请求只占 64 个 token 预算）；
- 剩下的 \`2048 - 64 = 1984\` 预算，用来切分队列头部的长 Prefill 请求，把它拆成若干块逐轮喂入；
- Decode 的内存密集型计算得以「搭便车（Piggyback）」混进 Prefill 的大矩阵乘里，既把 Linear 层的算术强度顶到 Roofline 拐点，又把单步最大延迟严格钉死在 ~35ms 以内。

\`\`\`python
def schedule_chunked_step(running_decode: list, waiting_prefill: list,
                          token_budget: int = 2048):
    batch = []
    remaining = token_budget

    # 1. 优先保障所有正在生成的 Decode 请求（每条仅占 1 token）
    for req in running_decode:
        if remaining <= 0:
            break
        batch.append((req.id, req.computed_len, 1))
        remaining -= 1

    # 2. 用剩余 token 预算切块推进 Prefill，杜绝单次长前向卡死 TPOT
    for req in waiting_prefill:
        if remaining <= 0:
            break
        left_prompt = req.prompt_len - req.computed_len
        chunk = min(left_prompt, remaining)
        batch.append((req.id, req.computed_len, chunk))
        req.computed_len += chunk
        remaining -= chunk
    return batch
\`\`\`

## 三、Chunked Prefill vs Prefill-Decode 分离（Disaggregation）

Chunked Prefill 并非免费午餐：把一条 16K Prompt 切成 8 块后，第 8 块算 Attention 时需要把前 7 块的 KV 从 HBM 重复读一遍，整体 KV 读取量从 \`O(L)\` 涨到 \`O(C \\cdot L)\`（\`C\` 为切块数），在超长上下文（> 32K）下会产生 12%–20% 的额外带宽开销。

因此在多机集群上，演进终点是 **PD 分离（DistServe / Mooncake）**：专门的 Prefill 实例用高并行度极速刷完 Prompt，通过 RDMA 把生成的 KV-Cache 异步推给 Decode 实例。单机或中小集群用 Chunked Prefill 性价比最高；百卡级在线服务则走 PD 分离彻底解耦 TTFT 与 TPOT 的资源配比。`,
  },
  {
    slug: 'ebpf-uprobes-p99-latency',
    authorUsername: 'ebpf_fang',
    title: 'eBPF uprobes 与 perf_event 零侵入诊断线上 p99 尾延迟',
    createdAt: '2026-11-20T09:40:00.000Z',
    likeCount: 94,
    tags: ['Linux', 'Systems'],
    images: [
      {
        filename: 'seed-tech-ebpf-uprobes-p99-latency-1.png',
        width: 800,
        height: 600,
        theme: 'dark',
        kind: 'terminal_card',
        tag: 'BPFTRACE / EBPF',
        title: 'Live p99 Tail Latency Breakdown via RingBuf',
        subtitle: 'Zero binary recompilation | overhead < 1.2% at 45k QPS',
        data: {
          cmd: 'sudo ./tail_probe --pid 18422 --thresh-us 15000',
          lines: [
            '[TID 18449] total=24.8ms | on_cpu=1.1ms | runq=18.4ms | futex=5.3ms',
            'uprobe: InferenceEngine::SubmitBatch +0x0 -> +0x1a8',
            'sched_wakeup -> sched_switch delay = 18412 us (CPU 14 throttled)',
            'cgroup cpu.stat nr_throttled +12 in last 100ms (CFS quota hit)',
            '=> ROOT CAUSE: CFS quota burst exhaustion on 64-vCPU pod',
          ],
          metrics: [
            { label: 'ON-CPU', value: '1.1 ms', barPct: 5 },
            { label: 'RUNQ WAIT', value: '18.4 ms', barPct: 74 },
            { label: 'FUTEX', value: '5.3 ms', barPct: 21 },
          ],
          footer: 'RingBuf emits only requests exceeding threshold_us to keep overhead < 1.2%',
        },
      },
    ],
    content: `# 不重启进程、不改一行代码：用 eBPF 拆解线上 p99 尾延迟

线上服务偶发 p99 从 4ms 飙到 30ms 时，应用层日志往往只会告诉你「某次 RPC 慢了」，却分不清时间究竟死在**用户态计算（On-CPU）**、**内核调度排队（RunQ）**、**锁竞争（Futex）**还是**磁盘/网络阻塞**。用 eBPF 把 \`uprobe\` 与内核 \`tracepoint\` 串在同一条 \`tid\` 时间线上，能在 5 分钟内把黑盒变白盒。

## 一、把单次请求拆成四段互斥时间账

### 1. 入口/出口锚点（\`uprobe\` / \`uretprobe\`）
在业务热点函数（例如 \`handle_request\`）挂上 \`uprobe\` 与 \`uretprobe\`，以 \`bpf_get_current_pid_tgid()\` 为键在 \`BPF_MAP_TYPE_HASH\` 中记录开始时间戳 \`t0\`，并清零该线程的 \`runq_ns\` 与 \`futex_ns\` 累加器。

### 2. 联动内核调度与锁事件
- 挂 \`raw_tp/sched_wakeup\` 记录线程被唤醒时刻，挂 \`raw_tp/sched_switch\` 在切入 CPU 时累加 \`runq_ns += now - wakeup_ts\`，在切出 CPU 时若 \`prev_state != TASK_RUNNING\` 记录阻塞起点；
- 挂 \`tp/syscalls/sys_enter_futex\` 与 \`sys_exit_futex\` 累加锁等待时间。
当 \`uretprobe\` 触发且总耗时 \`delta > threshold_us\` 时，才通过 \`BPF_MAP_TYPE_RINGBUF\` 把一条完整结构化样本抛给用户态，正常快请求在内核态直接丢弃，**避免海量事件打爆通道**。

\`\`\`c
// CO-RE eBPF 核心探针：仅捕获超过阈值的尾延迟请求
SEC("uprobe/handle_req")
int BPF_UPROBE(on_req_enter) {
    u32 tid = (u32)bpf_get_current_pid_tgid();
    struct req_ctx ctx = { .start_ns = bpf_ktime_get_ns(), .runq_ns = 0, .futex_ns = 0 };
    bpf_map_update_elem(&active_reqs, &tid, &ctx, BPF_ANY);
    return 0;
}

SEC("uretprobe/handle_req")
int BPF_URETPROBE(on_req_exit) {
    u32 tid = (u32)bpf_get_current_pid_tgid();
    struct req_ctx *ctx = bpf_map_lookup_elem(&active_reqs, &tid);
    if (!ctx) return 0;

    u64 total_ns = bpf_ktime_get_ns() - ctx->start_ns;
    if (total_ns >= cfg_thresh_ns) {
        struct tail_event *ev = bpf_ringbuf_reserve(&rb, sizeof(*ev), 0);
        if (ev) {
            ev->tid = tid;
            ev->total_ns = total_ns;
            ev->runq_ns = ctx->runq_ns;
            ev->futex_ns = ctx->futex_ns;
            bpf_ringbuf_submit(ev, 0);
        }
    }
    bpf_map_delete_elem(&active_reqs, &tid);
    return 0;
}
\`\`\`

## 二、生产环境挂 \`uprobe\` 的三个避坑红线

### 1. 绝不要在百万 QPS 的高频小函数上直接挂 \`uprobe\`
一次传统 \`uprobe\` 依赖 \`int3\` 断点陷阱切入内核，单次开销约 **1.5–3 微秒**。如果在每秒调用 200 万次的内存分配器或序列号生成函数上挂探针，探针本身就会吃掉 30% CPU。高 QPS 热点应当改用 **USDT 探针 + \`perf_event\` 99Hz 采样栈（Off-CPU FlameGraph）**，或者在 Linux 6.10+ 启用 \`uprobe.multi\` 批量挂载。

### 2. C++ 异常与 Go 协程栈迁移会破坏 \`uretprobe\`
\`uretprobe\` 通过改写栈上返回地址实现跳板。Go 运行时发生 goroutine 栈扩容拷贝时，或者 C++ 抛出异常跨栈展开时，可能触发段错误或丢失成对退出事件。诊断 Go 服务时优先抓函数入口参数与内核 syscall/sched 事件，或按 \`goid\` 追踪而非依赖 \`uretprobe\`。

### 3. 排查容器 CPU Quota 隐性限流
线上最经典的「代码没慢、CPU 利用率才 40%、p99 却飙到 100ms」元凶，十有八九是 Kubernetes \`cpu.cfs_quota_us\` 限流：多核突发把 100ms 周期配额在前 15ms 刷干，随后整组线程被硬冻结 85ms。用上述探针抓出 \`runq_ns\` 尖峰后，顺手核对 \`/sys/fs/cgroup/cpu.stat\` 里的 \`nr_throttled\`，往往一击命中。`,
  },
  {
    slug: 'io-uring-registered-buffer',
    authorUsername: 'sys_han',
    title: 'io_uring SQ/CQ 无锁环与 Registered Buffer 零拷贝实践',
    createdAt: '2026-11-12T14:15:00.000Z',
    likeCount: 91,
    tags: ['Linux', 'Systems'],
    content: `# 突破百万 IOPS：拆解 io_uring 的双环形队列与零拷贝机制

传统的 Linux 异步 I/O（\`libaio\`）只支持 \`O_DIRECT\` 块设备且在元数据操作时常静默退化为同步阻塞；而 \`epoll\` 只管网络就绪通知，真正读写文件仍要走同步 syscall。\`io_uring\` 通过用户态与内核态共享的两条环形缓冲区，把**提交、完成与内存映射**全面异步化。

## 一、SQ / CQ 无锁环形队列的内存同步设计

### 1. 两级索引数组：SQ Ring 与 SQE Array
调用 \`io_uring_setup()\` 后，应用通过 \`mmap\` 映射三个区域：Submission Queue Ring（SQ 环）、Completion Queue Ring（CQ 环）以及存放实际请求描述符的 SQE 数组。
- **SQ 环**：用户态是唯一写者（推进 \`tail\`），内核是唯一读者（推进 \`head\`）；
- **CQ 环**：内核是唯一写者（推进 \`tail\`），用户态是唯一读者（推进 \`head\`）。
因为两个环都是严格的 **SPSC（单生产者单消费者）** 模型，完全不需要内核自旋锁或用户态互斥锁，只需配对的 \`store-release\` 与 \`load-acquire\` 内存屏障就能安全跨特权级交换数据。

### 2. 批处理与 \`SQPOLL\` 消除系统调用开销
常规模式下，应用可以一口气往 SQ 环填满 64 个 SQE，再调一次 \`io_uring_enter()\` 全部提交并收割已完成的 CQE，把 64 次上下文切换摊薄成 1 次。如果开启 \`IORING_SETUP_SQPOLL\`，内核会拉起专用轮询线程自动消费 SQ，在持续高压负载下甚至能做到**零 syscall 读写**（但注意空闲超时后会休眠，需检查 \`IORING_SQ_NEED_WAKEUP\` 标志再唤醒）。

## 二、Registered Buffers 与 Fixed Files 为什么能再提速 25%

### 1. 消除每次 I/O 的 \`get_user_pages\` 开销
即使省掉了 syscall，常规读写每次进入内核仍要对用户缓冲区执行 \`pin_user_pages\`（查页表、锁物理页防止换出、I/O 结束再 \`unpin\`），还会对 fd 表做 \`fget/fput\` 原子引用计数增减——在多核争抢同一文件描述符时，\`f_count\` 缓存行抖动极惨。

### 2. 启动期一次性注册
通过 \`io_uring_register_buffers()\` 提前把一批页对齐缓冲区钉在物理内存，并用 \`io_uring_register_files()\` 注册固定文件表，之后提交 \`IORING_OP_READ_FIXED\` / \`WRITE_FIXED\` 直接传数组下标，彻底绕过页表锁定和文件引用计数。

\`\`\`c
#include <liburing.h>
#include <string.h>

// 使用 Registered Buffer + Fixed File 批量提交 NVMe 异步读
int submit_fixed_reads(struct io_uring *ring, int file_slot,
                       struct iovec *bufs, int count, off_t base_off) {
    for (int i = 0; i < count; i++) {
        struct io_uring_sqe *sqe = io_uring_get_sqe(ring);
        if (!sqe) break;
        io_uring_prep_read_fixed(sqe, file_slot, bufs[i].iov_base,
                                 bufs[i].iov_len, base_off + i * 4096, i);
        sqe->flags |= IOSQE_FIXED_FILE;          // 跳过内核 fget/fput
        io_uring_sqe_set_data64(sqe, (uint64_t)i);
    }
    int submitted = io_uring_submit(ring);       // 单次 syscall 提交整批

    struct io_uring_cqe *cqe;
    unsigned head, done = 0;
    io_uring_for_each_cqe(ring, head, cqe) {
        if (cqe->res < 0) return cqe->res;
        done++;
    }
    io_uring_cq_advance(ring, done);             // 一次批量推进 CQ head
    return submitted;
}
\`\`\`

## 三、生产落地的四条硬约束

1. **\`COOP_TASKRUN\` + \`SINGLE_ISSUER\`（Linux 6.0+）**：如果采用 Thread-per-Core 架构（如 Seastar / Glommio），务必打开这两个标志，告诉内核不存在跨线程提交且禁止 IPI 中断唤醒，单核 4KB 随机读轻松突破 80 万 IOPS。
2. **小心 \`IORING_SETUP_IOPOLL\` 的局限**：轮询块设备硬件队列需要 \`O_DIRECT\` 且底层 NVMe 驱动支持 poll queue，不支持普通 buffered I/O 或网络 socket。
3. **注册缓冲区受 \`RLIMIT_MEMLOCK\` 限制**：容器默认锁页上限可能只有 64KB，上线前务必在 systemd unit 或 Pod SecurityContext 调大 \`memlock\` 限额。
4. **安全与容器隔离**：部分旧内核（< 5.19）曾爆出 \`io_uring\` 权限漏洞，Docker 默认 seccomp 配置可能禁用 \`io_uring_setup\`，需升级至 6.1+ LTS 内核并显式放行白名单。`,
  },
  {
    slug: 'hnsw-recall-qps-pareto',
    authorUsername: 'graph_qi',
    title: 'HNSW 分层图索引构建与 Recall@10 / QPS 帕累托调参',
    createdAt: '2026-11-05T11:00:00.000Z',
    likeCount: 88,
    tags: ['Algorithms', 'Systems', 'Papers'],
    content: `# 向量检索的黄金基准：HNSW 分层图结构与帕累托调参指南

在百万到千万级高维向量（768d / 1536d）的近似最近邻检索（ANN）中，**HNSW（Hierarchical Navigable Small World）** 长期霸占内存态 Recall-QPS 帕累托前沿。理解其分层跳表思想和启发式选边算法，才能避免线上内存爆炸或长尾查询超时。

## 一、从跳表到多层近邻图

### 1. 指数衰减的层级分配
新插入一个向量时，按几何分布随机决定它最高出现在第几层：
\`l = \\lfloor -\\ln(\\text{uniform}(0, 1)) \\cdot m_L \\rfloor\`，其中归一化因子通常取 \`m_L = 1 / \\ln(M)\`。
顶层节点极少、边跨度极大（充当「高速路」）；逐层向下节点数按 \`M\` 倍指数增长，第 0 层包含全部向量且最大出度放宽到 \`M_{max0} = 2M\`。

### 2. 两阶段搜索路径
查询时从最高层的固定入口 \`ep\` 出发：
- **高层（\`L -> 1\`）**：只用 \`ef = 1\` 的贪心爬山法，一路跳到局部最近点再下钻下一层，耗时几乎可忽略；
- **底层（\`Layer 0\`）**：切换为宽度为 \`efSearch\` 的动态候选集 Beam Search，维护一个最小堆（待扩展候选）和一个最大堆（当前最优 \`efSearch\` 个结果），直到候选堆顶距离大于结果堆顶的最远距离时收敛退出。

## 二、为什么「启发式选边（Heuristic）」比朴素 Top-M 更关键

如果建图时只把每个节点连向距离最近的 \`M\` 个邻居，在聚类分布的数据集上会产生**孤立簇**：簇内边密密麻麻，簇与簇之间缺乏桥接边，导致搜索卡死在局部最优。

HNSW 的启发式剪枝（Algorithm 4）会按距离由近到远遍历候选邻居 \`e\`，**只有当 \`e\` 到当前节点 \`q\` 的距离，小于 \`e\` 到所有已入选邻居的距离时，才保留 \`e\`**。几何上这等价于要求新选的边在角度上与已有邻居张开足够大的夹角，强迫每个节点在各个方向都保留至少一条「跨簇长边」。

\`\`\`python
import heapq

def select_neighbors_heuristic(q_vec, candidates, M, dist_fn):
    """HNSW 启发式选边：在角度多样性与局部紧致度之间取得平衡"""
    # candidates: [(dist_to_q, node_id, vec), ...] 已按距离升序
    selected = []
    discarded = []
    for d_q, nid, vec in sorted(candidates, key=lambda x: x[0]):
        if len(selected) >= M:
            break
        # 若候选点比到 q 更靠近某个已选邻居，说明方向冗余，暂缓入选
        is_closer_to_existing = any(dist_fn(vec, s_vec) < d_q for _, _, s_vec in selected)
        if not is_closer_to_existing:
            selected.append((d_q, nid, vec))
        else:
            discarded.append((d_q, nid, vec))
    # keepPrunedConnections=True：不足 M 条边时从被剪枝集合补齐，防止图断连
    for item in discarded:
        if len(selected) >= M:
            break
        selected.append(item)
    return [nid for _, nid, _ in selected]
\`\`\`

## 三、三个核心超参的帕累托调优规律

在 100 万条 1536 维 OpenAI Embedding（FP32，约 6.1 GB 裸向量）上的实测经验：
- **\`M\`（每层最大出度，推荐 16–32）**：决定图连通度与内存占用。图边内存约 \`N × (2M + 2) × 4B\`。\`M=16\` 仅多占 ~136MB；\`M=64\` 在高维空间收益递减但内存翻 4 倍，通常只在 99%+ 极端召回要求下启用。
- **\`efConstruction\`（建图探索宽度，推荐 128–256）**：只影响建索引耗时，**不影响查询单步开销**，但能显著提升底层图质量。同等 \`efSearch=64\` 下，把 \`efConstruction\` 从 64 提到 200，Recall@10 可从 0.942 跃升至 0.978。
- **\`efSearch\`（查询动态候选宽，线上按需热调）**：直接控制 Recall vs QPS 权衡曲线。结合 AVX-512 / NEON SIMD 量化距离（SQ8 精排 + 原始向量 Rerank Top-50），能在 2ms 内把 Recall@10 稳在 0.985 以上。

## 四、带属性过滤（Filtered ANN）的经典陷阱

当业务请求变成 \`WHERE tenant_id = 42 AND category = 'paper'\`（选择率仅 1%）时，如果先搜 HNSW 再后过滤，Top-10 经常全军覆没；而如果图遍历时遇到不满足谓词的节点就停止扩展，图会直接断链。生产引擎（如 Qdrant / Milvus）的应对策略是：**选择率 < 3% 直接退化为倒排位图暴力 SIMD 扫描，选择率 > 15% 用 HNSW 在线过滤扩展（不停止遍历、只过滤结果堆），中间区间走 ACORN 谓词感知图扩展**。`,
  },
  {
    slug: 'lsm-tree-compaction-wa',
    authorUsername: 'raft_gao',
    title: 'LSM-Tree Leveled 与 Tiered Compaction 写放大建模',
    createdAt: '2026-10-28T16:30:00.000Z',
    likeCount: 96,
    tags: ['Systems', 'Algorithms', 'Distributed'],
    content: `# 写放大、读放大与空间放大：LSM-Tree 压缩策略的定量权衡

RocksDB / Pebble / Cassandra 等现代存储引擎之所以能吃下远超 B+Tree 的随机写吞吐，靠的是把随机写转成内存 MemTable + 顺序追加 SSTable。但天下没有免费的午餐：**后台 Compaction 带来的写放大（Write Amplification, WA）** 决定了 SSD 寿命与线上毛刺上限。

## 一、RUM 猜想下的三大放大指标

评估任意 LSM-Tree 配置都绕不开三个量化维度（设相邻层容量倍数为 \`T\`，通常 \`T = 10\`，总层数为 \`L = \\log_T(N / M)\`）：
- **写放大（WA）**：应用写 1 字节数据，最终在磁盘上实际写入的总字节数；
- **读放大（RA）**：一次点查（尤其是查一个不存在的 Key）最多需要探测多少个 SSTable 或 Bloom Filter；
- **空间放大（SA）**：磁盘实际占用空间与有效逻辑数据量之比。

## 二、Leveled vs Size-Tiered 闭式建模

### 1. Leveled Compaction（RocksDB 默认）
除 L0 外，每一层内所有 SSTable 的 Key 范围**严格互不重叠**，每层容量是上一层的 \`T\` 倍。当 \`L_i\` 满时，挑一个文件与 \`L_{i+1}\` 中重叠的约 \`T\` 个文件归并重写。
- **最坏写放大**：每跨一层大约重写 \`T\` 次，全生命周期 \`WA \\approx O(T \\cdot L)\`（\`T=10, L=4\` 时理论达 30–40x，配合分片重叠优化实测常在 12–25x）；
- **读放大极低**：每层最多查 1 个文件（靠二分定位 Key 区间），\`RA \\approx O(L)\`；
- **空间放大极优**：约 \`1 + 1/T \\approx 1.11\\times\`，几乎不攒旧版本垃圾。

### 2. Size-Tiered / Universal Compaction（Cassandra / 时序库偏爱）
每层允许最多 \`T\` 个大小相近、Key 范围**完全重叠**的有序段（Run）；攒满 \`T\` 个后一次性归并成下一层的 1 个大 Run。
- **写放大极低**：数据在每层仅参与一次合并，\`WA \\approx O(L)\`（仅 4–6x，极其保护 NVMe 写寿命）；
- **读放大与空间放大陡增**：最坏每层要查 \`T\` 个 Run，\`RA \\approx O(T \\cdot L)\`；全量合并瞬间需要额外一倍磁盘空闲空间，\`SA\` 瞬时飙到 \`2\\times\`。

\`\`\`python
import math

def model_lsm_amplification(data_gb: float, memtable_mb: float = 64.0,
                            fanout_T: int = 10, bf_bits_per_key: int = 10):
    levels = max(1, math.ceil(math.log((data_gb * 1024) / memtable_mb, fanout_T)))
    bf_fpr = math.exp(-bf_bits_per_key * (math.log(2) ** 2))  # ~0.82% at 10 bits/key

    leveled = {
        "levels": levels,
        "wa_approx": round(1 + levels * fanout_T * 0.65, 1),   # 含实际重叠系数
        "ra_point_miss": round(4 + levels * bf_fpr, 3),        # 假设 L0=4 文件
        "sa_worst": round(1.0 + 1.0 / fanout_T, 2),
    }
    tiered = {
        "levels": levels,
        "wa_approx": round(1 + levels * 1.15, 1),
        "ra_point_miss": round(levels * fanout_T * bf_fpr, 3),
        "sa_worst": 2.0,
    }
    return leveled, tiered
\`\`\`

## 三、生产调优：从纯 Leveled 走向混合策略与 KV 分离

### 1. Monkey 理论：按层级动态分配 Bloom Filter 比特数
传统配置给每一层 SSTable 分配相同的 10 bits/key。但最后一层的 Key 数量占全库 90%，而前几层只占 10%！Dayan 等人在 *Monkey* 论文中证明：把更多 bits 倾斜给高层（如 L1 给 18 bits，底层只给 7 bits），在**总内存不变**的前提下可以把点查负查询 I/O 降低 40% 以上。

### 2. WiscKey / Titan 的 KV 分离
当 Value 较大（> 1KB，如文档正文、Embedding 向量）时，Compaction 反复搬运大 Value 会让写放大惨不忍睹。开启 BlobDB / Titan 后，LSM-Tree 里只存 \`(Key -> BlobFileId + Offset)\` 指针，Value 顺序追加在独立的 Blob 日志里按垃圾率异步 GC，写放大直接砍掉 70% 以上，代价值仅是范围扫描（Range Scan）多一次随机读。`,
  },
  {
    slug: 'tool-use-agent-fsm-idempotency',
    authorUsername: 'agent_lu',
    title: 'Tool-Use Agent 确定性状态机、幂等协议与上下文压缩实践',
    createdAt: '2026-12-27T08:45:00.000Z',
    likeCount: 115,
    tags: ['Agent', 'LLM', 'Systems'],
    images: [
      {
        filename: 'seed-tech-tool-use-agent-fsm-idempotency-1.png',
        width: 720,
        height: 860,
        theme: 'dark',
        kind: 'state_machine',
        tag: 'AGENT RUNTIME',
        title: 'Deterministic Tool-Use State Machine & Guardrails',
        subtitle: 'Bounded retries + idempotency key + checkpointed context',
        data: {
          states: [
            { label: 'PLAN', sub: 'step <= max_steps', x: 0.50, y: 0.12, primary: true },
            { label: 'ACT', sub: 'idempotency key', x: 0.85, y: 0.42 },
            { label: 'OBSERVE', sub: 'compact stdout', x: 0.50, y: 0.64 },
            { label: 'VERIFY', sub: 'tests / lint gate', x: 0.15, y: 0.42, primary: true },
            { label: 'HALT', sub: 'receipt / escalate', x: 0.50, y: 0.92, primary: true },
          ],
          transitions: [
            { from: 'PLAN', to: 'ACT', label: 'valid call' },
            { from: 'ACT', to: 'OBSERVE', label: 'receipt' },
            { from: 'OBSERVE', to: 'VERIFY', label: 'done claim' },
            { from: 'VERIFY', to: 'PLAN', label: 'gate fail' },
            { from: 'VERIFY', to: 'HALT', label: 'checks pass' },
          ],
          footer: 'Idempotency key = sha256(run_id, action_id, canonical_args)',
        },
      },
    ],
    content: `# 把不可靠的大模型关进确定性状态机：生产级 Agent 运行时设计

Demo 里的 ReAct 循环（\`while not done: llm() -> tool()\`）写起来只要 30 行，但放到真实代码库或生产工单系统里很快就会暴露三大灾难：**死循环烧干预算、超时重试触发重复扣款/写脏状态、以及工具输出撑爆上下文导致后半程失忆**。解决之道不是继续堆 Prompt，而是用传统分布式系统的状态机和幂等协议托底。

## 一、显式状态机与熔断预算

### 1. 用状态转换表收敛模型自由度
把 Agent 执行拆成五个受控状态：\`PLAN -> ACT -> OBSERVE -> VERIFY -> HALT\`，并在运行时强制校验前置条件：
- **步数与 Token 硬上限**：不仅限制总步数（如 \`max_steps = 20\`），还要限制「连续相同工具 + 相同报错签名」的重复次数（>= 3 次立刻触发策略切换或人工升级，拒绝原地打转）；
- **验证门禁（Deterministic Gate）**：模型声称「任务完成」时不直接 \`HALT\`，必须先经过确定性验证节点（如跑通单测、JSON Schema 校验、静态类型检查），验证失败则把精简报错注入下一轮 \`PLAN\`。

## 二、副作用工具的幂等键与两阶段确认

### 1. 为什么 Agent 工具比微服务 RPC 更需要幂等性
LLM 接口超时、客户端断连重连或者上下文回滚重试时，模型极有可能再次发出同一条 \`create_pr\`、\`send_email\` 或 \`transfer_balance\` 调用。所有写操作工具都应强制接收运行时生成的确定性幂等键：
\`idempotency_key = sha256(run_id + ":" + step_seq + ":" + canonical_json(args))\`。
工具执行层维护一张带 TTL 的执行结果表：命中相同键直接返回已缓存的回执，绝不二次执行副作用。

### 2. 权限分级与只读优先
把工具显式标注为 \`READ_ONLY\`、\`LOCAL_MUTATE\`（可逆，如改工作区文件）和 \`EXTERNAL_COMMIT\`（不可逆，如推送远程、发消息、删库）。前两类在沙箱内自动放行，第三类统一走挂起审批（Pause & Resume Checkpoint），状态机把当前快照落盘等待人工确认。

\`\`\`python
import hashlib, json
from enum import Enum

class State(Enum):
    PLAN = "plan"
    ACT = "act"
    VERIFY = "verify"
    HALT = "halt"

def make_idempotency_key(run_id: str, step: int, tool: str, args: dict) -> str:
    payload = json.dumps({"tool": tool, "args": args}, sort_keys=True, ensure_ascii=False)
    raw = f"{run_id}:{step}:{payload}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:24]

class ToolExecutor:
    def __init__(self, registry: dict, receipt_store: dict):
        self.registry = registry
        self.receipt_store = receipt_store

    def invoke(self, run_id: str, step: int, tool: str, args: dict) -> dict:
        key = make_idempotency_key(run_id, step, tool, args)
        if key in self.receipt_store:
            return {**self.receipt_store[key], "replayed": True}
        result = self.registry[tool](**args)
        self.receipt_store[key] = result
        return result
\`\`\`

## 三、三层上下文压缩：保住「工作记忆」不丢关键事实

当一次长程排障超过 15 轮工具调用，单次 \`pytest\` 或 \`git diff\` 输出就可能飙到 20KB。如果粗暴截断旧消息，模型会立刻忘记最开始的约束和已经验证过的结论。工程上最稳的是**外置状态 + 分层观测压缩**：
1. **原始输出落盘，上下文只留指针与摘要**：超过 4KB 的工具 stdout 自动写入本地 artifact 文件，消息窗口只保留前 25 行 + 末尾 25 行 + 退出码 + 文件路径；
2. **结构化任务账本（Scratchpad）常驻顶部**：把「目标约束、已确认事实、未解阻塞、已修改文件列表」维护为 <= 800 Token 的结构化状态块，每次压缩历史对话时绝不丢弃账本；
3. **只压缩历史工具体，保留最近 3 轮原文**：早期已消化的 \`read_file\` 返回体可替换为一行 \`[已读 src/db.js:1-120，结论已记入账本]\`，可稳定把 60K 上下文压回 12K 以内且不掉成功率。`,
  },
  {
    slug: 'fp8-blockwise-scaling-training',
    authorUsername: 'quant_du',
    title: 'FP8 E4M3/E5M2 混合精度训练与 Block-wise Scaling 误差分析',
    createdAt: '2026-10-22T10:15:00.000Z',
    likeCount: 102,
    tags: ['LLM', 'CUDA', 'PyTorch', 'Papers'],
    images: [
      {
        filename: 'seed-tech-fp8-blockwise-scaling-training-1.png',
        width: 800,
        height: 600,
        theme: 'dark',
        kind: 'formula_card',
        tag: 'FP8 MIXED PRECISION',
        title: 'E4M3 Forward / E5M2 Backward & Tile Scaling',
        subtitle: '1x128 activation tile + 128x128 weight block prevents outlier clipping',
        data: {
          equations: [
            { label: 'SCALE', expr: 's_tile = max(|X_tile|) / 448.0   (1x128 act, 128x128 wt)' },
            { label: 'ACCUM', expr: 'Y_fp32 += (s_A * s_B) * WGMMA_fp8(Q_A, Q_B)  [every 4 K-tiles]' },
          ],
          table: {
            headers: ['Format', 'Bits', 'Max Val', 'Usage'],
            rows: [
              ['FP8 E4M3', '1/4/3', '448', 'Activations & Weights'],
              ['FP8 E5M2', '1/5/2', '57344', 'Gradients (dY)'],
              ['FP32 Core', '1/8/23', '3.4e38', 'Outer Promotion Accum'],
            ],
          },
          footer: 'Matches BF16 loss curve within < 0.25% gap at 1.6x end-to-end GEMM speed',
        },
      },
    ],
    content: `# FP8 预训练不再掉点：从 Delayed Scaling 到 Fine-Grained Block Scaling

Hopper / Ada / Blackwell GPU 的 FP8 Tensor Core 算力是 BF16 的整整 **2 倍**，显存带宽需求砍半。但早期直接套用 Transformer Engine 的 Per-Tensor Delayed Scaling 训大模型时，动辄在中后期出现 Loss Spike 甚至发散。症结不在 8 比特本身，而在**缩放粒度与硬件累加精度**两个细节。

## 一、E4M3 与 E5M2 的分工与动态范围边界

### 1. 两种格式各司其职
- **E4M3（1 符号 + 4 指数 + 3 尾数）**：最大正规数 \`448\`，相对精度高，适合分布较紧凑的**前向激活（Activation）与权重（Weight）**；
- **E5M2（1 符号 + 5 指数 + 2 尾数）**：最大正规数 \`57344\`（动态范围与 FP16 持平），能兜住反向传播中跨越 6 个数量级的梯度，适合**梯度张量 \`dY\`**。

### 2. Per-Tensor Delayed Scaling 为什么会翻车
旧方案对整个张量只共用一个缩放因子 \`s\`，并且为了省掉一次遍历，沿用**前若干步的历史 \`amax\`** 来缩放当前步。一旦某个隐藏层出现单个极端 Outlier 通道（幅值是中位数的 100 倍）：
- 若历史 \`amax\` 偏小，Outlier 直接饱和截断到 \`448\`；
- 若历史 \`amax\` 偏大，其余 99.9% 的正常值全被挤到 E4M3 最小正规数以下下溢成 \`0\`，梯度信噪比瞬间崩塌。

## 二、细粒度 Block-wise Scaling 与 WGMMA 精度陷阱

### 1. \`1×128\` 激活分块 + \`128×128\` 权重分块
DeepSeek-V3 等新一代 FP8 训练框架彻底抛弃了历史延迟缩放，改用**在线细粒度分块缩放**：
- 激活 \`X\` 按 \`1×128\`（单 token 内每 128 个通道）独立计算实时 \`amax\` 与 \`scale\`；
- 权重 \`W\` 按 \`128×128\` 块独立缩放。
这样单个 Outlier 通道最多只影响同组的 128 个元素，而绝不会污染整个矩阵；且 \`128\` 恰好对齐 Hopper WGMMA 的 K 维分块边界，缩放因子可直接融进 GEMM 内循环。

### 2. 鲜为人知的 Hopper FP8 累加器 14-bit 尾数陷阱
很多人以为 Hopper \`wgmma.mma_async.fp8\` 的累加器是完整的 IEEE FP32（23-bit 尾数）。实测微基准揭示：**硬件内部累加器实际只有约 14-bit 有效尾数（近似 FP22）**！当内积维度 \`K >= 4096\` 时，长期在 Tensor Core 内部累加会产生高达 2% 的系统性截断偏差。标准解法是每做完 4 次 K-tile（\`N_C = 128\`）WGMMA 后，把中间结果显式提到 CUDA Core 的真 FP32 寄存器里做一次**带分块 \`scale_A * scale_B\` 的高精度外层累加**。

\`\`\`python
import torch

FP8_E4M3_MAX = 448.0

def quantize_activation_1x128(x: torch.Tensor):
    """按 [*, 128] 细粒度分块量化到 FP8 E4M3，隔离 Outlier 通道"""
    assert x.shape[-1] % 128 == 0
    orig_shape = x.shape
    blocks = x.view(-1, 128)
    amax = blocks.abs().amax(dim=-1, keepdim=True).clamp(min=1e-12)
    scales = amax / FP8_E4M3_MAX
    q = (blocks / scales).clamp(-FP8_E4M3_MAX, FP8_E4M3_MAX).to(torch.float8_e4m3fn)
    return q.view(orig_shape), scales.view(*orig_shape[:-1], -1)
\`\`\`

## 三、哪些模块仍必须留在高精度

即便主干 Linear 全切 FP8，以下四处务必保留 BF16 / FP32，它们加起来不到 5% 算力却直接决定训练稳定性：
1. **Embedding 与 LM Head 输出层**（词表维度极大，对量化噪声极度敏感）；
2. **RMSNorm / LayerNorm 与 Softmax 归约**；
3. **MoE Router 门控线性层**（微小抖动会导致选路翻转）；
4. **Master Weights 与 AdamW 一二阶矩状态**（权重更新步长远小于 FP8 最小步进，必须用 FP32 累加，或使用带随机舍入 Stochastic Rounding 的 BF16）。`,
  },

  // =========================================================================
  // TIER B: 16 MEDIUM-DEPTH TECHNICAL NOTES (500-950 chars)
  // =========================================================================
  {
    slug: 'triton-fused-rmsnorm-kernel',
    authorUsername: 'mlir_shen',
    title: '用 Triton 手写 Fused RMSNorm + Residual Kernel 的向量化访存细节',
    createdAt: '2026-12-29T18:30:00.000Z',
    likeCount: 76,
    tags: ['CUDA', 'PyTorch', 'Compiler'],
    images: [
      {
        filename: 'seed-tech-triton-fused-rmsnorm-kernel-1.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'bar_comparison',
        tag: 'TRITON KERNEL',
        title: 'RMSNorm + Residual Bandwidth (H=4096, B*S=8192, BF16)',
        subtitle: 'Measured on RTX 4090 (peak 1008 GB/s) via Nsight Compute',
        data: {
          unit: 'GB/s',
          maxValue: 1000,
          items: [
            { label: 'PyTorch Eager', value: 285, note: '3x HBM pass' },
            { label: 'torch.compile', value: 742, note: 'auto fused' },
            { label: 'Triton Fused', value: 896, accent: true, note: '89% peak' },
            { label: 'CUDA Hand-Tuned', value: 918, accent: true, note: '91% peak' },
          ],
          footer: 'Single-pass register retention eliminates 2 redundant HBM round-trips',
        },
      },
    ],
    content: `# 为什么 Eager RMSNorm + Residual 会白白浪费 3 倍显存带宽

在 Transformer 每一层里，\`x = x + attn_out; y = rmsnorm(x)\` 属于纯粹的 Memory-Bound 算子。PyTorch Eager 分两步执行，意味着 \`x\` 要从 HBM 读两次、写两次，中间张量还要额外落一次显存。把残差相加与归一化融进同一个 Triton Kernel 后，一行数据只进出片上寄存器一次。

## 关键调优细节

- **单 Program 吃满整行**：当 \`hidden_size = 4096\` 时，令 \`BLOCK_SIZE = triton.next_power_of_2(N)\`，避免多轮循环读两遍 \`x\`（一次算方差、一次归一化）。
- **方差累加必须转 FP32**：直接在 BF16 上求平方和极易丢失小梯度精度，\`x_f32 = x.to(tl.float32)\` 算完 \`rsqrt\` 再 cast 回 BF16 写出。
- **\`num_warps\` 与 \`num_stages\`**：行宽 4096 时设 \`num_warps=8\` 能把 128-bit 合并访存打满，实测 RTX 4090 上有效带宽从 Eager 的 \`285 GB/s\` 跃升至 \`896 GB/s\`。

\`\`\`python
import triton
import triton.language as tl

@triton.jit
def fused_add_rmsnorm_kernel(X, R, W, Y, stride, N, eps, BLOCK: tl.constexpr):
    row = tl.program_id(0)
    cols = tl.arange(0, BLOCK)
    mask = cols < N
    x = tl.load(X + row * stride + cols, mask=mask, other=0.0).to(tl.float32)
    r = tl.load(R + row * stride + cols, mask=mask, other=0.0).to(tl.float32)
    h = x + r
    tl.store(X + row * stride + cols, h.to(tl.bfloat16), mask=mask)  # 原地更新残差
    rstd = tl.rsqrt(tl.sum(h * h, axis=0) / N + eps)
    w = tl.load(W + cols, mask=mask, other=1.0).to(tl.float32)
    tl.store(Y + row * stride + cols, (h * rstd * w).to(tl.bfloat16), mask=mask)
\`\`\`

如果 \`N > 16384\` 导致寄存器溢出，再切回两遍扫描的 tiled reduction，并用 \`eviction_policy='evict_last'\` 提示 L2 缓存留住第一遍读过的行数据。`,
  },
  {
    slug: 'webgpu-compute-shader-matmul',
    authorUsername: 'web_su',
    title: 'WebGPU Compute Shader 分块矩阵乘：浏览器端跑量化 LLM 的瓶颈',
    createdAt: '2026-12-26T14:00:00.000Z',
    likeCount: 71,
    tags: ['Web', 'CUDA', 'LLM'],
    images: [
      {
        filename: 'seed-tech-webgpu-compute-shader-matmul-1.png',
        width: 680,
        height: 820,
        theme: 'light',
        kind: 'benchmark_curve',
        tag: 'WEBGPU WGSL',
        title: 'Browser MatMul GFLOPS vs Matrix Dimension N',
        subtitle: 'Apple M3 Pro Chrome 131 | Naive vs Workgroup Tiled + vec4',
        data: {
          xLabel: 'Matrix Dim N',
          yLabel: 'GFLOPS',
          xTicks: ['512', '1024', '2048', '4096'],
          series: [
            { name: 'Tiled + vec4 + f16', points: [790, 1480, 1920, 2050], dashed: false },
            { name: 'SMEM 16x16 f32', points: [420, 680, 810, 845], dashed: true },
            { name: 'Naive WGSL', points: [110, 145, 160, 158], dashed: true },
          ],
          footer: '4x4 register sub-tiling + shader-f16 unlocks 12.8x browser compute gain',
        },
      },
    ],
    content: `# 浏览器里跑 Q4 大模型，WebGPU 算子到底卡在哪里

在 WebLLM / Transformers.js 普及之后，浏览器已经能本地运行 3B–7B 量化模型。但把 CUDA 里的分块直觉照搬到 WGSL Compute Shader 时，会立刻撞上三个浏览器特有的硬件与规范约束。

## 三个核心优化杠杆

1. **\`var<workgroup>\` 分块 + 4×4 寄存器子块**：单线程只算一个输出元素时，算术强度太低，全卡在显存读上。让每个线程用 \`vec4<f16>\` 累加一个 \`4×4\` 输出微块，每次 \`workgroupBarrier()\` 后从片上共享内存读 8 个 \`vec4\` 就能做 16 次 FMA，M3 Pro 上 GFLOPS 直接涨 12 倍。
2. **开启 \`shader-f16\` 与 \`subgroups\` 扩展**：FP16 减半权重带宽，而 Subgroup（对应 CUDA Warp）\`subgroupAdd\` 能让 decode 阶段的 GEMV（\`M=1\`）省掉共享内存归约。
3. **打包 INT4 权重避开字节寻址**：WGSL 不支持 8-bit 标量类型，必须把 8 个 4-bit 权重塞进一个 \`u32\`，在寄存器里用位掩码与 \`extractBits\` 原地反量化。

\`\`\`wgsl
@group(0) @binding(0) var<storage, read> A: array<vec4<f16>>;
@group(0) @binding(1) var<storage, read> B: array<vec4<f16>>;
@group(0) @binding(2) var<storage, read_write> C: array<vec4<f16>>;
var<workgroup> tileA: array<vec4<f16>, 256>;

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(local_invocation_id) lid: vec3<u32>,
        @builtin(global_invocation_id) gid: vec3<u32>) {
  // 简化示意：加载 16x64 f16 Tile 后 barrier，再做 4x4 外积累加
  let idx = lid.y * 16u + lid.x;
  tileA[idx] = A[gid.y * 64u + lid.x];
  workgroupBarrier();
  // ... register-level fma loop ...
}
\`\`\`

工程上还要注意 Chrome 的 \`maxStorageBufferBindingSize\`（常见 128MB–1GB）上限，大模型权重务必按层切分成多个 \`GPUBuffer\`，避免单块大权重在集成显卡上分配失败。`,
  },
  {
    slug: 'kv-cache-int4-group-quant',
    authorUsername: 'quant_du',
    title: 'KV-Cache K 按 Channel、V 按 Token 量化：KIVI 论文的工程落地',
    createdAt: '2026-12-23T19:20:00.000Z',
    likeCount: 68,
    tags: ['KV-Cache', 'LLM', 'Papers'],
    content: `# 为什么 KV-Cache 量化不能把 K 和 V 一视同仁

在长上下文（32K–128K）推理时，KV-Cache 显存很快超过模型权重本身。但如果你直接对 K 和 V 都做常规的 Per-Token INT4 量化，会在 GSM8K 和代码生成上看到明显的精度掉点。KIVI（ICML 2024）通过统计各层激活分布揭示了一个极清晰的规律：

## K 与 V 截然不同的 Outlier 几何结构

- **Key 缓存存在极强的固定通道 Outlier**：少数特定维度（例如第 17、93 维）在**所有 token 位置**上幅值都持续偏大；如果按 token 量化，这几个异常通道会把同一 token 其余正常通道的量化刻度拉爆。因此 **Key 必须按 Channel 维度分组量化**。
- **Value 缓存几乎没有固定通道异常**：异常值分散在局部语义关键 token 上，因此 **Value 应当按 Token 维度分组量化**。

## 流式 Residual Buffer 解决逐 Token 追加矛盾

Key 按 Channel 量化看似和自回归逐 token 追加冲突（每次只来 1 个新 token，怎么沿序列维算 group min/max？）。KIVI 的工程解法非常优雅：
- 维护一个长度固定为 \`R = 32\`（或 64）的高精度 **FP16 Residual Buffer** 存放最新生成的 K/V；
- 每当 Residual Buffer 攒满 \`R\` 个 token，一次性沿序列维做 Per-Channel 2-bit/4-bit 打包写进量化主缓存，并清空 Residual；
- 注意力计算时对「量化主缓存」和「FP16 Residual」分别算点积再拼接 Softmax。

\`\`\`python
def quantize_key_per_channel(k_chunk, group_size=32, bits=4):
    # k_chunk: [H, R, D], R == group_size，沿 token 维 R 独立求每个 channel 的刻度
    k_min = k_chunk.amin(dim=1, keepdim=True)
    k_max = k_chunk.amax(dim=1, keepdim=True)
    scale = (k_max - k_min).clamp(min=1e-6) / ((1 << bits) - 1)
    q = torch.round((k_chunk - k_min) / scale).to(torch.uint8)
    return q, scale, k_min
\`\`\`

实测在 Llama-3-8B 上用 KIVI-4bit + \`R=32\`，KV 显存压缩 **3.6×**，在 LongBench 16K 评测集上精度损失不到 **0.3%**，且解码吞吐因为读带宽减半反升 1.45×。`,
  },
  {
    slug: 'mcp-tool-schema-context-budget',
    authorUsername: 'agent_lu',
    title: 'Agent 工具调用的上下文预算：懒加载 Schema 与确定性路由设计',
    createdAt: '2026-12-19T12:10:00.000Z',
    likeCount: 64,
    tags: ['Agent', 'LLM', 'Web'],
    images: [
      {
        filename: 'seed-tech-mcp-tool-schema-context-budget-1.png',
        width: 800,
        height: 540,
        theme: 'light',
        kind: 'architecture',
        tag: 'MCP CONTEXT BUDGET',
        title: 'Two-Stage Lazy Tool Discovery Architecture',
        subtitle: 'Index 80+ tools in ~900 tokens; hydrate JSON schema on demand',
        data: {
          cols: 4,
          rows: 1,
          nodes: [
            { label: 'Tier-0 Index', sub: 'Sorted 1-line map (900t)', col: 0, row: 0, tone: 'light' },
            { label: 'Tool Router', sub: 'BM25 + Tag top-5', col: 1, row: 0, tone: 'mid' },
            { label: 'Lazy Schema', sub: 'Hydrate 2-4 specs', col: 2, row: 0, tone: 'ink' },
            { label: 'AJV Gate', sub: 'Validate -> MCP RPC', col: 3, row: 0, tone: 'mid' },
          ],
          edges: [
            [0, 1, 'query'],
            [1, 2, 'select'],
            [2, 3, 'call'],
          ],
          footer: 'Cuts prompt overhead from 24K -> 1.6K tokens & lifts tool accuracy +14%',
        },
      },
    ],
    content: `# 接了 60 个 MCP 工具后 Agent 反而变笨？问题出在 Schema 塞爆了上下文

给 Agent 接入 GitHub、数据库、文档、浏览器、监控等 60+ 个 MCP 工具时，如果启动就把所有工具的完整 JSON Schema 全部塞进 \`system prompt\`，光是工具定义就会吃掉 **18K–28K Token**。不仅每轮对话 TTFT 翻倍、Prompt Cache 极易因工具列表微调失效，更糟的是模型在几十个相似参数名里出现严重的注意力稀释，选错工具率飙升。

## 两阶段懒加载（Progressive Disclosure）方案

1. **常驻轻量目录（Tier-0 Index）**：System prompt 只放 \`server/tool_name\` + 不超过 15 字的一句话触发条件，60 个工具压缩到 ~900 Token，且按字母序冻结以最大化 Prefix Cache 命中率。
2. **按需加载完整 Schema**：提供单一元工具 \`describe_tools(names)\` 或在运行时做轻量语义/关键词预筛，仅把本轮真正要调用的 2–4 个工具的完整 JSON Schema 注入当前消息。
3. **参数校验前置**：调用前在本地用确定性 Schema 校验器拦截缺参、类型错误，把简短 diff 报错直接喂回模型，比把非法请求发给远端 MCP Server 再吃一坨 HTML 500 报错省 10 倍 Token。

\`\`\`js
export function buildCompactToolCatalog(tools) {
  return tools
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => \`- \${t.name}: \${t.shortSummary.slice(0, 64)}\`)
    .join('\\n');
}
\`\`\`

在我们内部 200 条多工具评测集上，从全量注入切换到两阶段懒加载后，单任务平均输入 Token 下降 **61%**，工具选型准确率从 **78.5%** 提升到 **92.4%**。`,
  },
  {
    slug: 'pytorch-fsdp2-dtensor-comm',
    authorUsername: 'tensor_wu',
    title: 'PyTorch FSDP2 与 DTensor 迁移实录：摆脱 FlatParameter 后的显存与调试变化',
    createdAt: '2026-12-16T09:50:00.000Z',
    likeCount: 79,
    tags: ['PyTorch', 'Distributed', 'LLM'],
    content: `# 从 FSDP1 到 FSDP2：per-parameter DTensor 切分带来的工程红利

用过 PyTorch FSDP1 的同学一定被 \`FlatParameter\` 折磨过：为了把一个模块的所有参数拼成一维连续大数组再切分，FSDP1 不仅破坏了原始参数形状（让 LoRA / 冻结部分参数 / 独立学习率分组极难写），还让 \`torch.compile\` 和分布式 Checkpoint 保存充满脆弱的元数据映射。

## FSDP2（\`fully_shard\`）的三个根本变化

1. **按原始参数第 0 维直接切分为 \`DTensor\`**：不再拼接 \`FlatParameter\`！每个参数仍是独立 \`nn.Parameter\`，底层包了一层带 \`DeviceMesh\` 和 \`Shard(0)\` 布局的 \`DTensor\`，混合冻结权重、LoRA 适配器以及 \`param_groups\` 零适配开箱即用。
2. **原生无通信 \`torch.compile\` 追踪**：FSDP2 直接把 \`all_gather\` 和 \`reduce_scatter\` 暴露为 Inductor 可见的集合通信算子，编译后端能自动重排计算与通信算子的先后顺序，不再需要 FSDP1 里的 \`use_orig_params=True\` 补丁。
3. **显存峰值下降约 7%–12%**：消除了 \`FlatParameter\` 重排与临时视图的碎片峰值，并且配合 \`reshard_after_forward=True\`（等效 ZeRO-3）或 \`False\`（等效 ZeRO-2）可按层细粒度混合配置。

\`\`\`python
from torch.distributed.fsdp import fully_shard, MixedPrecisionPolicy
from torch.distributed.device_mesh import init_device_mesh

mesh = init_device_mesh("cuda", (8,), mesh_dim_names=("dp",))
mp = MixedPrecisionPolicy(param_dtype=torch.bfloat16, reduce_dtype=torch.float32)

for layer in model.layers:
    fully_shard(layer, mesh=mesh, mp_policy=mp, reshard_after_forward=True)
fully_shard(model, mesh=mesh, mp_policy=mp, reshard_after_forward=True)
\`\`\`

迁移时唯一要注意的是：**先对每个 Transformer Block 调 \`fully_shard\`，最后再对顶层 \`model\` 调一次**，并开启 \`set_modules_to_forward_prefetch\` 让第 \`i\` 层计算时提前发起第 \`i+1\` 层的 AllGather，否则默认显式预取未开启会比 FSDP1 慢 8% 左右。`,
  },
  {
    slug: 'virtual-list-masonry-resize',
    authorUsername: 'web_su',
    title: '超长瀑布流的虚拟渲染与 ResizeObserver 抖动消除',
    createdAt: '2026-12-13T20:15:00.000Z',
    likeCount: 58,
    tags: ['Web', 'Systems', 'Algorithms'],
    images: [
      {
        filename: 'seed-tech-virtual-list-masonry-resize-1.png',
        width: 720,
        height: 860,
        theme: 'light',
        kind: 'algorithm_grid',
        tag: 'MASONRY LAYOUT',
        title: 'Shortest-Column Placement + Viewport Windowing',
        subtitle: 'Sorted [top, bottom] intervals + binary search for O(log N) mount',
        data: {
          cols: ['Col 0', 'Col 1', 'Col 2', 'Col 3'],
          rows: ['Above', 'View T', 'View B', 'Below'],
          cells: [
            ['0..260', '0..190', '0..310', '0..220'],
            ['276..490', '206..440', '326..510', '236..480'],
            ['506..740', '456..680', '526..790', '496..710'],
            ['756..980', '696..920', '806..1040', '726..960'],
          ],
          highlights: [[1, 0], [1, 1], [1, 2], [1, 3], [2, 0], [2, 1], [2, 2], [2, 3]],
          caption: 'Highlighted rows mounted in DOM (~45 cards) | Batch relayout in single rAF',
        },
      },
    ],
    content: `# 2000 张变高卡片不掉帧：瀑布流虚拟列表与布局防抖实战

CSS Multi-Column（\`column-count\`）虽然能快速拼出瀑布流，但它是**纵向先填满第一列再换第二列**的：一触发无限滚动追加新卡片，整屏已读卡片会瞬间重排乱跳。社区信息流几乎都必须自己维护「最短列优先（Shortest-Column）」的绝对定位坐标，再叠加虚拟渲染。

## 消除抖动的三条铁律

1. **服务端必返图片 \`width/height\` 预占高度**：图片解码完成后才撑开高度是瀑布流跳动的头号元凶。首屏渲染前就用 \`aspect-ratio: w / h\` 锁死媒体槽位，文字摘要按行高估算初值，图片加载前后高度误差控制在 \`< 2px\`。
2. **单列有序区间二分查可见窗口**：把每列卡片的 \`[top, bottom]\` 存成升序数组，滚动时在 4 列上各做一次二分查找，只挂载 \`[scrollY - 1.5*vh, scrollY + 2.5*vh]\` 内的 DOM 节点，1000+ 条笔记也能把 DOM 节点数压在 ~45 个以内，滚轮帧耗时稳定 \`< 2ms\`。
3. **合并 \`ResizeObserver\` 回调进同一帧 \`rAF\`**：卡片内字体回退或标签换行引起高度微调时，切忌在 observer 回调里同步重算所有后续卡片并立刻读写 \`offsetHeight\`（会触发 Layout Thrashing 死循环）。把脏索引放进 \`Set\`，在下一个 \`requestAnimationFrame\` 里从最小脏索引单趟重排。

\`\`\`js
function placeMasonry(items, colCount, colWidth, gap) {
  const colHeights = new Array(colCount).fill(0);
  return items.map((item) => {
    let minCol = 0;
    for (let c = 1; c < colCount; c++) {
      if (colHeights[c] < colHeights[minCol]) minCol = c;
    }
    const top = colHeights[minCol];
    const left = minCol * (colWidth + gap);
    colHeights[minCol] = top + item.height + gap;
    return { id: item.id, x: left, y: top, height: item.height };
  });
}
\`\`\`

最后用 \`transform: translate3d(x, y, 0)\` 代替修改 \`top/left\`，配合 \`contain: layout style\` 把每张卡片的重绘隔离在独立合成层里。`,
  },
  {
    slug: 'linux-cfs-eevdf-scheduler',
    authorUsername: 'ebpf_fang',
    title: 'Linux 6.6 从 CFS 切换到 EEVDF：虚拟截止时间如何救活交互任务尾延迟',
    createdAt: '2026-12-10T10:30:00.000Z',
    likeCount: 73,
    tags: ['Linux', 'Systems'],
    content: `# 再见 CFS：Linux 6.6 默认调度器 EEVDF 的核心机制

服役了 16 年的 CFS（Completely Fair Scheduler）在 Linux 6.6 被正式替换为 **EEVDF（Earliest Eligible Virtual Deadline First）**。CFS 的老毛病大家都很熟：它只按 \`vruntime\` 最小挑任务，为了照顾交互型短任务，内核里打了一堆脆弱的启发式补丁（\`sleeper fairness\`、\`START_DEBIT\`、\`NEXT_BUDDY\`），一遇到批处理与低延迟 RPC 混部还是会频繁失真。

## EEVDF 的两个核心数学量

1. **Lag（欠账度）决定 Eligibility（资格）**：
   每个任务维护它应得 CPU 时间与已用时间的差值 \`lag_i = V - v_i\`（其中 \`V\` 是就绪队列的加权平均虚拟时间）。只有 \`lag_i >= 0\`（即系统确实「欠」了它时间）的任务才是 **Eligible（有资格被调度）**。这天然替代了 CFS 复杂的唤醒补偿逻辑：刚睡醒的短任务 \`lag >= 0\`，立刻有资格上车；刚跑满大块时间的批处理任务 \`lag < 0\`，必须等别人先跑。
2. **Virtual Deadline（虚拟截止时间）决定谁先跑**：
   在所有 Eligible 任务中，EEVDF 挑 \`v_d = v_e + slice / weight\` 最小的先运行！一个任务申请的时间片 \`slice\` 越短，它的虚拟截止时间越早，从而在**严格保证长期权重公平的前提下，天然赋予短突发任务更高抢占优先级**。

## 观测与调优命令

\`\`\`bash
# 查看进程当前 EEVDF 调度字段：vruntime / vlag / slice（Linux 6.6+）
grep -E "se\.(vruntime|vlag|slice|deadline)" /proc/<pid>/sched

# 检查系统默认基础时间片（默认 3ms，低延迟网关可微调至 1.5ms）
cat /sys/kernel/debug/sched/base_slice_ns
\`\`\`

在我们线上推理网关（64 核 AMD EPYC，混跑心跳健康检查与重型日志压缩）升级 6.6 内核后，不改应用代码，健康检查 RPC 的 p99.9 调度等待延迟从 **14.2ms** 降到了 **1.9ms**。`,
  },
  {
    slug: 'zero-copy-ring-buffer-cpp',
    authorUsername: 'sys_han',
    title: '单生产者单消费者无锁 Ring Buffer：Acquire-Release 与 Cache Line 对齐',
    createdAt: '2026-12-04T15:00:00.000Z',
    likeCount: 66,
    tags: ['Systems', 'Algorithms', 'Linux'],
    images: [
      {
        filename: 'seed-tech-zero-copy-ring-buffer-cpp-1.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'memory_layout',
        tag: 'LOCK-FREE SPSC',
        title: 'Cache-Line Isolated SPSC Queue Layout (64B Padded)',
        subtitle: 'Separate head & tail onto distinct cache lines + local shadow cache',
        data: {
          rows: [
            {
              label: 'Line 0 (64B)',
              blocks: [
                { text: 'head_ (atomic)', span: 25, fill: 'ink' },
                { text: 'cached_tail_', span: 25, fill: 'mid' },
                { text: 'pad 48B', span: 50, fill: 'striped' },
              ],
            },
            {
              label: 'Line 1 (64B)',
              blocks: [
                { text: 'tail_ (atomic)', span: 25, fill: 'ink' },
                { text: 'cached_head_', span: 25, fill: 'mid' },
                { text: 'pad 48B', span: 50, fill: 'striped' },
              ],
            },
            {
              label: 'Ring Data',
              blocks: [
                { text: 'Slot 0', span: 20, fill: 'light' },
                { text: 'Slot 1', span: 20, fill: 'light' },
                { text: 'Active Window', span: 40, fill: 'mid' },
                { text: 'Free', span: 20, fill: 'striped' },
              ],
            },
          ],
          legend: ['Atomic Index', 'Shadow Cache', 'Ring Slot', 'Padding / Free'],
          footer: 'Throughput jumps from 18M -> 145M ops/sec by removing MESI RFO ping-pong',
        },
      },
    ],
    content: `# 写出每秒 1.4 亿次的 SPSC 无锁队列：三个不能省的底层细节

很多自写的 C++ 无锁队列跑出来甚至不如 \`std::mutex\`，99% 的原因不是算法错了，而是死在**默认 \`seq_cst\` 内存序**和**\`head\` / \`tail\` 挤在同一个 64 字节 Cache Line 里造成的伪共享**。

## 三个决定性能十倍差距的细节

1. **用 \`acquire / release\` 替换 \`seq_cst\`**：生产者写完槽位后用 \`head_.store(next, std::memory_order_release)\` 发布；消费者先用 \`head_.load(std::memory_order_acquire)\` 读取。在 x86-64 上这编译成零额外 fence 指令（TSO 硬件天然保证），在 ARM64 上也只发射轻量的 \`stlr/ldar\` 而非全局 \`dmb ish\`。
2. **\`alignas(64)\` 物理隔离 \`head_\` 与 \`tail_\`**：防止生产者和消费者两个核通过 MESI 协议反复互相作废对方 L1 缓存行。
3. **本地影子缓存（Cached Index）**：生产者平时只检查自己的本地 \`cached_tail_\`，只有看似队满时才跨核去读真正的 \`tail_\` 原子变量，把 99% 的跨核缓存行读取直接消灭。

\`\`\`cpp
template <typename T, size_t Cap>
class SpscRing {
    static_assert((Cap & (Cap - 1)) == 0, "Cap must be power of 2");
    alignas(64) std::atomic<size_t> head_{0};
    size_t cached_tail_{0};
    alignas(64) std::atomic<size_t> tail_{0};
    size_t cached_head_{0};
    alignas(64) T buf_[Cap];

public:
    bool try_push(const T& item) noexcept {
        const size_t h = head_.load(std::memory_order_relaxed);
        const size_t next = (h + 1) & (Cap - 1);
        if (next == cached_tail_) {
            cached_tail_ = tail_.load(std::memory_order_acquire);
            if (next == cached_tail_) return false;
        }
        buf_[h] = item;
        head_.store(next, std::memory_order_release);
        return true;
    }
};
\`\`\`

在两颗独立物理核上做 64-bit 整型吞吐压测：普通无 padding 版本约 \`18M ops/s\`，加上 \`alignas(64)\` 与影子索引缓存后实测飙升至 **\`145M ops/s\`**（单次传递延迟低至 ~7ns）。`,
  },
  {
    slug: 'awq-salient-weight-channels',
    authorUsername: 'quant_du',
    title: 'AWQ 激活感知权重量化：为什么只需保护 1% 显著通道就能稳住 INT4 精度',
    createdAt: '2026-11-29T11:45:00.000Z',
    likeCount: 62,
    tags: ['LLM', 'Papers', 'PyTorch'],
    content: `# AWQ 的核心洞见：看激活选重要权重，用等价缩放免混合精度

直接对 LLM 做 RTN（Round-to-Nearest）W4A16 量化时，困惑度往往大幅崩坏；而如果把 1% 重要权重留在 FP16 跑混合精度，GPU 上不规则稀疏索引又会让推理速度倒退。**AWQ（Activation-aware Weight Quantization）** 用一个极其简单的线性代数恒等式同时保住了精度与纯 INT4 GEMM 速度。

## 为什么挑显著通道要看输入激活 \`X\` 而不是权重 \`W\`

线性层计算 \`y = W x\`。就算某列权重 \`w_j\` 绝对值不大，只要对应的输入激活通道 \`x_j\` 幅值极大，\`w_j\` 上一点点量化舍入误差 \`\\Delta w_j\` 都会被 \`x_j\` 放大几十倍！AWQ 通过少量校准集（128 条通用文本，无需反向传播，避免 GPTQ 过拟合校准集）统计每个输入通道的平均幅值 \`s_X\`，找出前 1% 最显著通道。

## 等价缩放（Per-Channel Scaling）降低相对量化误差

对显著通道 \`j\`，把权重放大 \`s_j > 1\`，同时把前一层（如 LayerNorm/RMSNorm）对应输出通道除以 \`s_j\`：
\`Q(w \\cdot s) \\cdot (x / s) \\approx w \\cdot x\`。
奇妙的是，放大 \`w_j\` 后，它在组内（\`group_size = 128\`）占据了更大的动态范围，**舍入误差被缩小了 \`s_j\` 倍**，而且整个缩放系数直接融合进上游 Norm 权重里，推理阶段**零额外算子、100% 纯 INT4 Marlin/GEMM 内核**！

\`\`\`python
def awq_search_best_scale(w_group, x_calib, n_grid=20):
    # w_group: [out, in], x_calib: [tokens, in]
    x_mean = x_calib.abs().mean(dim=0).clamp(min=1e-5)
    org_out = x_calib @ w_group.T
    best_err, best_s = float("inf"), None
    for ratio in range(n_grid):
        alpha = ratio / n_grid
        s = x_mean.pow(alpha)
        s = s / (s.max() * s.min()).sqrt()  # 平衡上下界避免非显著通道溢出
        w_q = pseudo_quant_int4(w_group * s.unsqueeze(0), group_size=128)
        err = (org_out - (x_calib / s) @ w_q.T).pow(2).mean().item()
        if err < best_err:
            best_err, best_s = err, s
    return best_s
\`\`\`

实测在 Qwen2.5-72B 上，AWQ W4A16 配合 Marlin CUDA kernel，单卡 A100-80G 就能流畅跑起 72B 模型，MMLU 与 HumanEval 掉点控制在 **0.4% 以内**。`,
  },
  {
    slug: 'agent-eval-harness-trajectories',
    authorUsername: 'agent_lu',
    title: 'Coding Agent 评测体系避坑：轨迹回放、环境隔离与 Pass@k 方差控制',
    createdAt: '2026-11-24T17:30:00.000Z',
    likeCount: 55,
    tags: ['Agent', 'Systems', 'Papers'],
    content: `# 改了一行 Prompt 评测涨了 6%？先别发喜报，可能只是噪声

做 Coding Agent 迭代时，最容易浪费两周时间的是被**充满方差和泄漏的评测脚手架**带偏。单次跑 50 道 SWE 题，即使模型和代码一字不改，温度 \`T=0.2\` 下两次跑分的波动就能达到 ±4%。

## 搭建可信 Agent Eval Harness 的四条硬原则

1. **容器镜像冻结 + 网络断网隔离**：每道题必须运行在只读基础镜像 + 临时 overlay 工作区里，评测阶段彻底拔掉外网（\`--network=none\`），防止 Agent 在沙箱里偷偷 \`git log\` 看未来 commit 或搜在线题解。
2. **用 \`Pass@1 (N=5 均值)\` 替代单次抽签**：计算无偏估计 \`pass@k\` 并报告 95% 置信区间。只有当两组实验在配对样本上的提升通过 McNemar 检验（\`p < 0.05\`），才算真正正向改动。
3. **落盘完整结构化 Trajectory（轨迹日志）**：不要只存最终 \`PASSED/FAILED\` 布尔值！把每轮的 \`tool_name\`、\`latency_ms\`、\`token_usage\`、\`exit_code\` 和 \`git diff\` 写成 JSONL，配合归因脚本自动把失败归类为「定位文件错误 / 编辑补丁冲突 / 误判测试通过 / 上下文截断遗忘 / 工具死循环」。
4. **防「改测试作弊」审计**：验收前先 \`git checkout -- tests/\` 还原官方测试目录，再打上隐藏的评测 patch，确保 Agent 不是靠删掉断言拿的绿勾。

\`\`\`python
from math import comb

def pass_at_k(n: int, c: int, k: int) -> float:
    """Chen et al. 无偏 pass@k 估计：n 次采样中 c 次通过"""
    if n - c < k:
        return 1.0
    return 1.0 - comb(n - c, k) / comb(n, k)
\`\`\`

记住一条经验：**每多花一天做轨迹失败归因面板，能帮你省下十天盲改 Prompt 的无用功**。`,
  },
  {
    slug: 'graph-diskann-vamana-ssd',
    authorUsername: 'graph_qi',
    title: '亿级向量检索上 NVMe：DiskANN Vamana 图与 PQ 压缩的内存预算账',
    createdAt: '2026-11-18T13:10:00.000Z',
    likeCount: 52,
    tags: ['Algorithms', 'Systems', 'Linux'],
    content: `# 1 亿条 768 维向量塞进 64GB 内存机器：DiskANN 怎么算账

1 亿条 FP32 768 维向量裸数据就要 **307 GB**，纯内存 HNSW 算上图边至少要 400GB+ 内存，单机根本扛不住。微软提出的 **DiskANN（Vamana 图 + SSD 共址存储）** 把全量高精度向量和邻接表放进 NVMe SSD，内存里只留 PQ 压缩编码，做到单台 64GB RAM 机器在 **5ms 内完成 95% Recall@10 检索**。

## 一笔清晰的 RAM / SSD 预算账（1 亿 × 768d）

- **常驻内存的 PQ 编码**：把 768 维拆成 64 个子空间、每子空间 1 字节码本（64B/向量），1 亿条仅占 **6.4 GB RAM**！图遍历时先用内存 PQ 近似距离快速筛候选，无需每步都读盘。
- **SSD 上的共址布局（Co-located Layout）**：每个节点的原始 FP32 向量（3072B）和它的 \`R=64\` 条邻接表（256B）紧挨着塞进同一个 **4KB 磁盘扇区**！于是每做一次图扩展，**只需 1 次 NVMe 随机读**就能同时拿到精确向量和下一跳邻居列表。

## 为什么 SSD 场景用单层 Vamana 而不用分层 HNSW

在 SSD 上，随机读次数（IOPS 与延迟）是绝对瓶颈。HNSW 顶层跳跃虽然在内存里快，但在 SSD 上意味着每换一层就要多串行等好几次磁盘往返。Vamana 是一张**单层高连通图**，通过调大启发式剪枝参数 \`\\alpha = 1.2\` 主动引入长距离捷径边，把 1 亿节点图的平均直径压到 ~8 跳；再配合 **Beam Width \`W=4\` + \`io_uring\` 并发读盘**，每次发起 4 个并行 4KB 读请求，把总磁盘往返压到 10–15 轮（约 3.5ms）。

\`\`\`text
NVMe 4KB Page [Node i]:
+--------------------------------------+-------------------------+----------+
| Full FP32 Vector (768 * 4B = 3072B)  | Neighbor IDs (64 * 4B)  | Pad 768B |
+--------------------------------------+-------------------------+----------+
\`\`\`

工程实践里还会把距离入口 \`medoid\` 3 跳以内的热节点直接缓存在 4GB 内存 LRU 里，直接省掉每次查询前 3 轮的磁盘 I/O。`,
  },
  {
    slug: 'llvm-vectorization-alias-analysis',
    authorUsername: 'mlir_shen',
    title: 'LLVM 自动向量化失败排查：用 `-Rpass-missed=loop-vectorize` 抓指针别名',
    createdAt: '2026-11-10T10:25:00.000Z',
    likeCount: 49,
    tags: ['Compiler', 'Systems'],
    images: [
      {
        filename: 'seed-tech-llvm-vectorization-alias-analysis-1.png',
        width: 800,
        height: 600,
        theme: 'dark',
        kind: 'terminal_card',
        tag: 'CLANG OPT REPORT',
        title: 'LLVM Loop Vectorizer Remark Diagnostic',
        subtitle: 'Spotting pointer aliasing & non-constant trip count in 30 seconds',
        data: {
          cmd: 'clang++ -O3 -march=native -Rpass-missed=loop-vectorize saxpy.cc',
          lines: [
            'saxpy.cc:8:5: remark: loop not vectorized (unsafe pointer alias)',
            '  -> Adding __restrict__ to float* out, a, b + size_t n',
            'OK saxpy.cc:8:5: vectorized loop (VF=8, interleave=4)',
            'objdump: vfmadd213ps ymm0, ymm1, ymm2  [256-bit AVX2 FMA]',
          ],
          metrics: [
            { label: 'SCALAR', value: '1.9 GF/s', barPct: 14 },
            { label: 'AVX2 FMA', value: '14.1 GF/s', barPct: 94 },
            { label: 'SPEEDUP', value: '7.4x', barPct: 88 },
          ],
          footer: 'Use -Rpass-analysis=loop-vectorize to verify SCEV and alias checks',
        },
      },
    ],
    content: `# 明明开了 \`-O3 -march=native\`，为什么热循环还是标量指令？

写数值计算或音频/图像处理内核时，很多人以为开 \`-O3\` 编译器就一定会自动生成 AVX2 / NEON SIMD 指令。结果一反汇编，满屏都是 \`vaddss\` 单精度标量指令。别猜，直接让 LLVM 把自己的决策日志吐出来：

\`\`\`bash
clang++ -O3 -march=native -Rpass=loop-vectorize \
  -Rpass-missed=loop-vectorize -Rpass-analysis=loop-vectorize kernel.cpp
\`\`\`

## 自动向量化失败的三大头号原因

1. **指针别名（Pointer Aliasing）**：函数签名 \`void add(float* out, const float* a, const float* b, int n)\` 里，编译器无法静态证明 \`out\` 和 \`a\` 在内存上不重叠（例如 \`out == a + 1\` 时向量化会改写语义）。要么给参数加上 \`__restrict__\`，要么 LLVM 只能被迫生成昂贵的运行时重叠检查分支（在短循环里得不偿失直接放弃向量化）。
2. **有符号 32 位索引溢出的隐藏顾虑**：在 64 位平台上用 \`int i\` 做数组下标，当 \`n\` 未知且步长非常量时，Scalar Evolution（SCEV）有时无法证明索引不发生回绕，改用 \`size_t\` 往往能立刻打通。
3. **浮点归约未放开结合律**：\`sum += a[i] * b[i]\` 因为 IEEE 754 浮点加法不满足结合律，编译器默认不敢拆成 4 路并行累加器。若业务允许微弱舍入差异，局部对循环加 \`#pragma clang loop vectorize(enable)\` 或开启 \`-ffast-math\`（更稳妥是用 \`-fno-math-errno -fassociative-math\` 局部放开，避免破坏 \`NaN/Inf\` 检查）。

实测在 100 万长度点积上，加上 \`__restrict__\` + 4 路交错累加后，AVX2 FMA 把吞吐从 \`1.9 GFLOPS\` 拉升到 \`14.1 GFLOPS\`。`,
  },
  {
    slug: 'sliding-window-sink-attention',
    authorUsername: 'rope_tang',
    title: 'StreamingLLM Attention Sink 现象复现：为什么前 4 个 Token 不能被踢出 KV-Cache',
    createdAt: '2026-11-01T14:40:00.000Z',
    likeCount: 82,
    tags: ['Transformer', 'KV-Cache', 'Papers'],
    content: `# 滑动窗口一丢开头 Token 困惑度就爆炸？Attention Sink 机制复现

把一个 4K 上下文模型改造成「无限长流式对话」时，最直观的想法是维护固定长度的 Sliding Window KV-Cache（比如只保留最近 2048 个 token）。可只要第 2049 个 token 进来、把索引 \`0\` 的 \`<bos>\` 踢出缓存，模型输出瞬间变成胡言乱语，PPL 从 \`7.5\` 暴涨到 \`3000+\`！

## 根本原因：Softmax 强制和为 1 催生的「垃圾桶」效应

由于 Softmax 要求每行注意力权重严格非负且求和等于 \`1\`，当某个查询 token 在当前上下文里其实**不需要强烈关注任何语义词**时，它依然必须把多余的概率质量「倒」在某个位置上。在自回归因果掩码下，**序列最开头的 1–4 个 token 是全序列唯一对所有后续 token 都可见的公共位置**，于是训练过程自然把它们驯化成了承载多余注意力权重的「Attention Sink（注意力汇聚槽）」。一旦被滑动窗口驱逐，大量本该倒进 Sink 的权重被迫溢出到无关语义词上，彻底搅乱残差流分布。

## StreamingLLM 的极简修复与位置编码细节

只需在 KV-Cache 头部永久钉住前 \`4\` 个 Sink Token，后面再接最近 \`W\` 个滑动窗口 Token：
- **RoPE 必须按「缓存内相对位置」重新赋值**（即保留 Sink 的索引 \`0..3\`，滑动窗口永远分配 \`4..W+3\`），绝不能直接沿用原始绝对位置，否则很快超出训练长度！
- **从头预训练时更治本的做法**：在 Softmax 分母额外加一个可学习标量占位（\`Softmax_1\` / Sink Token），让模型无需劫持真实首词。

\`\`\`python
def update_streaming_kv(k_cache, v_cache, new_k, new_v, sink_size=4, window_size=2044):
    k = torch.cat([k_cache, new_k], dim=-2)
    v = torch.cat([v_cache, new_v], dim=-2)
    max_len = sink_size + window_size
    if k.size(-2) > max_len:
        # 永久保留前 sink_size 个 token，仅丢弃中间过期窗口
        k = torch.cat([k[..., :sink_size, :], k[..., -window_size:, :]], dim=-2)
        v = torch.cat([v[..., :sink_size, :], v[..., -window_size:, :]], dim=-2)
    return k, v
\`\`\`

在 Llama-3-8B 上用 4 个 Sink + 2044 窗口跑 100K 流式文本，PPL 全程稳在 \`7.6\` 附近，显存占用恒定不变。`,
  },
  {
    slug: 'consistent-hashing-bounded-loads',
    authorUsername: 'raft_gao',
    title: '带负载上限的一致性哈希（Bounded Loads）：消除热点 Key 引发的级联雪崩',
    createdAt: '2026-10-25T09:10:00.000Z',
    likeCount: 47,
    tags: ['Distributed', 'Algorithms', 'Systems'],
    content: `# 传统一致性哈希加了 200 个虚拟节点，为什么还是会打爆单机？

经典一致性哈希（Consistent Hashing）配合虚拟节点（Virtual Nodes）只能保证 **Key 数量** 在节点间均匀分布，却完全管不住 **流量倾斜（Zipf 热点 Key）**。只要某个爆款帖子或热门模型权重 Key 吃掉全站 15% 流量，它映射到的那台后端就会瞬间过载，进而引发超时重试、健康检查摘除节点、流量顺时针倾泻到下一台机器的**级联雪崩**。

## Mirrokni 等人（Google/Vimeo）的 Bounded Loads 算法

核心改动只有两行，却把最坏单机负载严格锁死在均值的 \`(1 + \\epsilon)\` 倍以内（常用 \`c = 1.25\`）：
1. 计算当前全局允许的单机最大活跃并发上限：\`cap = \\lceil c \\cdot \\frac{\\text{total\_load} + 1}{N} \\rceil\`；
2. 对请求 Key 做哈希落到哈希环上后，顺时针检查节点负载：若 \`load[node] < cap\` 直接路由；若已满，**跳过该节点继续沿环顺时针 probing**，直到找到第一个未达上限的节点。

\`\`\`go
func (r *Ring) PickBounded(key string, c float64) (string, error) {
    totalLoad := r.totalActiveLoad()
    cap := int(math.Ceil(c * float64(totalLoad+1) / float64(len(r.nodes))))
    idx := r.lowerBound(xxhash64(key))

    for scanned := 0; scanned < len(r.vnodes); scanned++ {
        node := r.vnodes[(idx+scanned)%len(r.vnodes)].host
        if r.activeLoad[node] < cap {
            return node, nil
        }
    }
    return "", ErrAllNodesOverloaded
}
\`\`\`

## 工程权衡：缓存命中率 vs 尾延迟

当单个热点 Key 溢流到环上下一个节点时，最多只在极少数相邻备份节点上多存一份热缓存，其余 99% 正常 Key 仍 100% 命中首选节点，**既保住了高缓存局部性，又彻底根治了热点打垮单机的雪崩链**。HAProxy、NGINX Plus 与 Envoy 的 Ring Hash 均已内置该策略（对应参数 \`c = 1.25\`）。`,
  },
  {
    slug: 'wasm-simd-sqlite-browser',
    authorUsername: 'web_su',
    title: '浏览器里的本地优先架构：OPFS + SQLite WASM 同步访问句柄实测',
    createdAt: '2026-10-15T16:20:00.000Z',
    likeCount: 54,
    tags: ['Web', 'Systems'],
    content: `# 抛弃 IndexedDB 的异步泥潭：浏览器跑真 SQLite 的性能真相

做本地优先（Local-First）笔记或代码搜索应用时，IndexedDB 的游标 API 不仅不支持复合排序和 FTS5 全文检索，在写入上万条记录时事务开销也很高。借助官方 \`sqlite3-wasm\` 与 **OPFS（Origin Private File System）**，现在可以直接在浏览器里跑完整的 C 语言 SQLite 引擎。

## 为什么必须放在 Dedicated Worker 里用 \`SyncAccessHandle\`

SQLite 的 VFS（虚拟文件系统）底层期望同步 \`xRead / xWrite / xSync\`。在主线程无法使用同步文件句柄，但只要把 SQLite WASM 放到 Web Worker 里，就能调用 \`fileHandle.createSyncAccessHandle()\`：
- 绕过主线程安全检查与异步 Promise 调度，直接做近乎原生的块读写；
- 不需要启用 COOP/COEP（\`SharedArrayBuffer\`）响应头即可运行单 Worker 模式，部署极简；
- 开启 \`PRAGMA journal_mode = WAL\`（或单写入者 \`locking_mode = EXCLUSIVE\`）后，批量插入 5 万条带 FTS5 索引的笔记仅需 **420ms**，复杂前缀+标签联合查询稳定在 **1.8ms** 内。

\`\`\`js
// Dedicated Worker 内部：OPFS 同步 VFS 写入示意
const root = await navigator.storage.getDirectory();
const handle = await root.getFileHandle('blacknote-local.db', { create: true });
const access = await handle.createSyncAccessHandle();
// 由 sqlite3-wasm opfs-sahpool VFS 接管底层块读写，支持多标签页经 BroadcastChannel 选主
console.log('OPFS DB size bytes:', access.getSize());
access.close();
\`\`\`

**多标签页互斥是唯一硬骨头**：同一时间只能有一个 Worker 持有 \`SyncAccessHandle\` 独占锁。生产解法是用 \`navigator.locks.request('db-leader')\` 在多标签页之间自动选主，从标签页通过 \`BroadcastChannel\` 转发 SQL RPC，主标签页关闭时锁瞬间释放、下一标签页毫秒级无缝接管。`,
  },
  {
    slug: 'tarjan-scc-dag-scheduling',
    authorUsername: 'ada_chen',
    title: '编译依赖图与任务编排里的 Tarjan 强连通分量与拓扑分层',
    createdAt: '2026-10-10T11:30:00.000Z',
    likeCount: 44,
    tags: ['Algorithms', 'Compiler'],
    content: `# 从算法题到编译器工程：用 Tarjan SCC 拆解循环依赖并生成并行调度层

无论做构建系统（Bazel / Cargo）、编译器跨函数内联（Call Graph），还是 DAG 工作流编排，拿到依赖图后第一件事都不是直接拓扑排序——因为现实世界总有循环引用。**Tarjan 强连通分量（SCC）算法**能在单趟 \`O(V + E)\` DFS 内一次性干完两件事：抓出所有循环依赖环、并把原图缩点成严格无环的 **Condensation DAG**。

## 核心不变量：\`dfn[u]\` 与 \`low[u]\`

- \`dfn[u]\`：节点 \`u\` 的 DFS 首次访问时间戳；
- \`low[u]\`：\`u\` 及其子树通过最多一条**返祖边或指向当前栈内节点的横叉边**所能回溯到的最小时间戳；
- **最常写错的边界**：只有当邻居 \`v\` **仍在 Tarjan 栈中（\`in_stack[v] == True\`）** 时，才能用 \`dfn[v]\` 更新 \`low[u]\`！如果漏判 \`in_stack\`，跨已出栈分量的横叉边会把两个完全独立的 SCC 错误粘在一起。

\`\`\`python
def tarjan_scc(graph: dict[int, list[int]]):
    dfn, low, in_stack, stack, sccs = {}, {}, set(), [], []
    timer = 0

    def dfs(u: int):
        nonlocal timer
        dfn[u] = low[u] = timer
        timer += 1
        stack.append(u)
        in_stack.add(u)
        for v in graph.get(u, ()):
            if v not in dfn:
                dfs(v)
                low[u] = min(low[u], low[v])
            elif v in in_stack:
                low[u] = min(low[u], dfn[v])
        if low[u] == dfn[u]:
            comp = []
            while True:
                w = stack.pop()
                in_stack.remove(w)
                comp.append(w)
                if w == u:
                    break
            sccs.append(comp)

    for node in graph:
        if node not in dfn:
            dfs(node)
    return sccs  # 天然按缩点 DAG 的「逆拓扑序」产出！
\`\`\`

一个很实用的工程彩蛋：Tarjan 输出的 \`sccs\` 列表**天然就是缩点图的逆拓扑序**（叶子依赖先出栈）。在编译器里直接按该顺序做自底向上过程间分析（Bottom-Up IPA），甚至连第二次 Kahn 拓扑排序都省了。`,
  },

  // =========================================================================
  // TIER C: 16 CRISP SHORT ENGINEERING NOTES (180-360 chars)
  // =========================================================================
  {
    slug: 'cuda-shfl-down-sync-mask',
    authorUsername: 'cuda_he',
    title: 'CUDA `__shfl_down_sync` Warp Reduce 的 Active Mask 陷阱',
    createdAt: '2026-12-30T08:15:00.000Z',
    likeCount: 38,
    tags: ['CUDA', 'Compiler'],
    content: `Volta（sm_70）独立线程调度后，在分支内对 \`__shfl_down_sync\` 硬写 \`0xffffffff\` 会触发死锁或脏读：

\`\`\`cpp
float val = (idx < N) ? input[idx] : 0.0f;
for (int off = 16; off > 0; off >>= 1)
    val += __shfl_down_sync(0xffffffffu, val, off);
\`\`\`

务必把越界检查挪到加载处，让整条 Warp 完整参与树形归约；发散分支下即使改用 \`__activemask()\`，非连续 lane 也会算错。`,
  },
  {
    slug: 'vllm-chunked-prefill-tuning',
    authorUsername: 'vllm_xu',
    title: 'vLLM 开启 `enable_chunked_prefill` 后吞吐反降？先查 `max_num_batched_tokens`',
    createdAt: '2026-12-29T09:40:00.000Z',
    likeCount: 44,
    tags: ['LLM', 'KV-Cache'],
    content: `开启 \`--enable-chunked-prefill\` 后 TPOT p99 稳了但总吞吐反降 20%，通常是 \`--max-num-batched-tokens\` 留在了偏小的 \`512\`：

- **设太小**：长 Prompt 切太碎，每块重读前缀 KV，且 GEMM 吃不满 Tensor Core；
- **经验值**：在线低延迟设 \`2048\`，高吞吐离线设 \`4096–8192\`，配 \`--max-num-seqs 256\`。

用 \`vllm bench serve\` 同盯 \`p99_itl\` 与 \`output_tok/s\` 即可定位甜点。`,
  },
  {
    slug: 'torch-compile-dynamic-graph-break',
    authorUsername: 'lin_note',
    title: '`torch.compile` 动态 Shape 触发 Graph Break 速查清单',
    createdAt: '2026-12-27T21:05:00.000Z',
    likeCount: 35,
    tags: ['PyTorch', 'Compiler'],
    content: `排查 \`torch.compile\` 反而变慢，直接跑 \`TORCH_LOGS="graph_breaks,recompiles"\`，高频雷区有四类：

1. **数据依赖分支**：\`loss.item()\` / \`x[x > 0]\` 强制同步断图，改 \`torch.where\`；
2. **动态 Shape 重编译**：对变长维度提前调 \`torch._dynamo.mark_dynamic(x, 1)\`；
3. **热点内打日志/转 NumPy**：移出编译边界；
4. **单测兜底**：核心块加 \`fullgraph=True\` 拦截隐性断图。`,
  },
  {
    slug: 'css-flip-transform-origin-pitfall',
    authorUsername: 'web_su',
    title: 'CSS FLIP 布局动画发抖？90% 是漏了 `transform-origin: 0 0` 与滚动补偿',
    createdAt: '2026-12-26T08:20:00.000Z',
    likeCount: 29,
    tags: ['Web', 'Systems'],
    images: [
      {
        filename: 'seed-tech-css-flip-transform-origin-pitfall-1.png',
        width: 800,
        height: 540,
        theme: 'light',
        kind: 'state_machine',
        tag: 'BROWSER FLIP',
        title: 'Zero-Jank FLIP Pipeline (Compositor Only)',
        subtitle: 'Lock transform-origin: 0 0 so translate + scale invert identically',
        data: {
          states: [
            { label: 'First', sub: 'rect0 = bbox()', x: 0.12, y: 0.50 },
            { label: 'Last', sub: 'DOM -> rect1', x: 0.37, y: 0.50 },
            { label: 'Invert', sub: 'origin: 0 0', x: 0.63, y: 0.50, primary: true },
            { label: 'Play', sub: 'rAF -> none', x: 0.88, y: 0.50, primary: true },
          ],
          transitions: [
            { from: 'First', to: 'Last', label: 'mutate' },
            { from: 'Last', to: 'Invert', label: 'dx,dy,sx,sy' },
            { from: 'Invert', to: 'Play', label: 'WAAPI' },
          ],
          footer: 'Compensate scrollY delta between First and Last to stop end-frame jump',
        },
      },
    ],
    content: `手写 FLIP 卡片展开动画最后一帧「弹跳几像素」，根因通常就两点：

- **默认 \`transform-origin\` 是 \`50% 50%\`**：用 \`rect0.left - rect1.left\` 叠 \`scale(sx, sy)\` 时，缩放中心偏离左上角必然错位，必须设 \`transform-origin: 0 0\`；
- **视口坐标未补滚动差**：First/Last 间若发生 \`scrollY\` 变化需补差值，并用 \`element.animate()\` 避免强制同步回流。`,
  },
  {
    slug: 'epoll-et-starvation-pitfall',
    authorUsername: 'kernel_zhou',
    title: '`epoll` `EPOLLET` 单次大流量读取导致同线程其他连接饥饿',
    createdAt: '2026-12-24T17:10:00.000Z',
    likeCount: 33,
    tags: ['Linux', 'Systems'],
    content: `写 \`EPOLLET\`（边缘触发）时教科书都强调「必须 \`while (read() > 0)\` 一直读到 \`EAGAIN\`」，但高并发网关里照抄这句会埋下严重尾延迟雷区：

如果某条千兆专线连接源源不断涌入大包，\`read()\` 根本不会返回 \`EAGAIN\`，单线程事件循环会被这条「恶霸连接」死锁占满几十毫秒，同线程里其他几千条轻量 RPC 心跳全部饿死超时。

**生产修复**：给每次读循环加字节预算（例如单轮最多读 \`64KB\` 或 8 次 \`read\`）。达到上限就主动跳出，把这个 fd 放进应用层的 \`pending_read_queue\`，本轮 \`epoll_wait\` 其他就绪连接处理完后再以 \`timeout = 0\` 回来继续抽干。`,
  },
  {
    slug: 'perf-c2c-false-sharing',
    authorUsername: 'ebpf_fang',
    title: '用 `perf c2c` 十分钟定位多线程计数器的 False Sharing',
    createdAt: '2026-12-21T14:50:00.000Z',
    likeCount: 41,
    tags: ['Linux', 'Systems'],
    images: [
      {
        filename: 'seed-tech-perf-c2c-false-sharing-1.png',
        width: 800,
        height: 540,
        theme: 'dark',
        kind: 'terminal_card',
        tag: 'PERF C2C',
        title: 'Detecting HITM Cache-Line Contention on Linux',
        subtitle: 'Shared Data Cache Line Table pinpoints exact struct offset',
        data: {
          cmd: 'sudo perf c2c record -F 60000 -g -- ./bench && perf c2c report --stdio',
          lines: [
            'Addr: 0x55a8c012e040 | Rmt HITM: 412 | Lcl HITM: 18940',
            'Offset 0x00: worker_stats[0].req_count (metrics.cc:42)',
            'Offset 0x08: worker_stats[1].req_count (metrics.cc:42)',
            'OK -> alignas(64) struct WorkerStat: HITM 19352 -> 0',
          ],
          metrics: [
            { label: 'BEFORE HITM', value: '19,352', barPct: 96 },
            { label: 'AFTER HITM', value: '0', barPct: 0 },
            { label: 'QPS GAIN', value: '3.8x', barPct: 86 },
          ],
          footer: 'Pad hot per-thread counters to 64B (or 128B on prefetch-paired CPUs)',
        },
      },
    ],
    content: `多核压测 IPC 跌到 \`0.3\` 怀疑伪共享（False Sharing）？别盲猜，直接用 \`perf c2c\` 抓 **HITM** 指标：

\`\`\`bash
sudo perf c2c record -F 60000 -g -- ./bench
sudo perf c2c report --stdio -d lcl
\`\`\`

报告直接精确到冲突的缓存行偏移与源码行号，给热计数器补 \`alignas(64)\` 后扩展效率立刻恢复线性。`,
  },
  {
    slug: 'nccl-p2p-nvlink-env-trap',
    authorUsername: 'tensor_wu',
    title: '多机训练掉速排查：`NCCL_IB_HCA` 与 PCIe ACS 开关避坑',
    createdAt: '2026-12-17T11:20:00.000Z',
    likeCount: 31,
    tags: ['Distributed', 'CUDA'],
    content: `多机跑 \`all_reduce_perf\` 带宽只有标称 30%，优先查三项：

1. **\`NCCL_IB_HCA\` 显式绑高速口**：先 \`ibstat\` 确认活跃口再设 \`mlx5_0,mlx5_1,...\`，避免混进管理口；
2. **关 PCIe ACS**：\`lspci -vvv | grep ACSCtl\` 见 \`SrcValid+\` 说明 GPU P2P 被迫绕行 CPU；
3. **看 \`NCCL_DEBUG=INFO\`**：确认走 \`NET/IB\` + \`GDRDMA\` 而非回退 \`NET/Socket\`。`,
  },
  {
    slug: 'agent-json-structured-decoding',
    authorUsername: 'agent_lu',
    title: '结构化输出别只靠 Prompt：FSM 约束解码（Constrained Decoding）零解析失败',
    createdAt: '2026-12-14T09:00:00.000Z',
    likeCount: 36,
    tags: ['Agent', 'LLM', 'Compiler'],
    content: `在 System Prompt 里写十遍「必须只输出合法 JSON，禁止 Markdown 代码块」，小参数模型照样会在第 500 次调用时给你吐个 \`\`\`json 或漏掉右括号。

工业级解法（Outlines / xgrammar / llguidance）是把 JSON Schema 预先编译成确定性有限状态机（FSM）或下推自动机（CFG），在**每步采样前把非法 token 的 logits 直接掩成 \`-inf\`**。配合词表前缀树索引，单步掩码计算耗时低于 **50 微秒**，不仅 100% 杜绝 \`JSON.parse\` 异常，还能通过 Fast-Forward 跳过固定语法键名（如 \`"tool_name": "\`），反而把生成速度提快 15% 左右。`,
  },
  {
    slug: 'pytorch-cuda-allocator-expandable',
    authorUsername: 'lin_note',
    title: '显存没满却 OOM？设 `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`',
    createdAt: '2026-12-09T18:15:00.000Z',
    likeCount: 42,
    tags: ['PyTorch', 'CUDA'],
    content: `变长序列训练常报 \`58 GiB allocated; 14 GiB reserved but unallocated\` 却 OOM——本质是缓存分配器按大块切割产生虚拟地址碎片。

启动前加上：
\`\`\`bash
export PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True"
\`\`\`
它会改用 \`cuMemMap\` 把分散物理页拼成连续虚拟段，无需 \`empty_cache()\` 拖慢吞吐即可根治碎片 OOM。`,
  },
  {
    slug: 'transformer-pre-norm-qknorm',
    authorUsername: 'rope_tang',
    title: '大模型训练 Loss Spike 急救：为什么 QK-Norm 比单纯降学习率更治本',
    createdAt: '2026-12-03T13:40:00.000Z',
    likeCount: 39,
    tags: ['Transformer', 'LLM', 'Papers'],
    content: `训 7B+ 多模态或长上下文 Transformer 时，中后期经常毫无征兆地出现梯度范数飙升与 Loss Spike。拆开各层监控后，罪魁祸首大多是 **Attention Logits 熵塌缩（Entropy Collapse）**：某几个头的 \`||Q||\` 和 \`||K||\` 模长随训练不断漂移放大，点积超过 \`100\` 后 Softmax 退化成硬 one-hot，反向梯度瞬间爆炸。

相比被迫把全局学习率砍半拖慢收敛，在进入点积之前对每个头的 \`Q\` 和 \`K\` 各过一层轻量 **RMSNorm（QK-Norm）**，把点积方差牢牢锁死在 \`O(1)\` 量级。ViT-22B、Gemma-2 与 Qwen3 均验证：不到 0.5% 的额外计算，能把允许的最大稳定学习率提升 2 倍以上。`,
  },
  {
    slug: 'raft-pre-vote-network-partition',
    authorUsername: 'raft_gao',
    title: 'Raft 生产必开 Pre-Vote：防止孤立节点 Term 暴涨打断健康 Leader',
    createdAt: '2026-11-27T10:00:00.000Z',
    likeCount: 28,
    tags: ['Distributed', 'Systems'],
    content: `原生论文里的 Raft 有一个很隐蔽的运维事故场景：某台 Follower 因交换机故障单向断网 10 分钟，它收不到心跳就会每 300ms 自增一次 \`currentTerm\` 发起选举。等网络恢复时，这台日志早就落后的节点带着 \`term = 2000\` 的 \`RequestVote\` 杀回集群——健康 Leader 看到更高 Term 被迫退位，哪怕这个孤立节点最终因为日志太旧根本选不上，全集群也白白经历一次写中断与重新选主！

开启 **Pre-Vote（两阶段选举）** 后，超时节点先在不递增 \`currentTerm\` 的前提下发 \`PreVote(term+1)\`，只有拿到多数派确认「对方也没收到健康 Leader 心跳且我日志足够新」后，才真正递增 Term 进入正式选举。`,
  },
  {
    slug: 'bitmask-dp-subset-enumeration',
    authorUsername: 'ada_chen',
    title: '状压 DP 枚举子集别写 O(4^n)：`for (sub = mask; sub; sub = (sub-1)&mask)` 是 O(3^n)',
    createdAt: '2026-11-19T16:05:00.000Z',
    likeCount: 17,
    tags: ['Algorithms', 'Systems'],
    content: `状压 DP 枚举掩码 \`mask\` 的所有子集，暴力判 \`(sub & mask) == sub\` 是 \`O(4^n)\`，标准位运算能压到 \`O(3^n)\`：

\`\`\`cpp
for (int mask = 0; mask < (1 << n); ++mask)
    for (int sub = mask; sub > 0; sub = (sub - 1) & mask)
        dp[mask] = std::min(dp[mask], dp[sub] + dp[mask ^ sub]);
\`\`\`

每个元素仅有 3 种归属，总迭代严格为 \`3^n\`（\`n=15\` 仅 1400 万次）。`,
  },
  {
    slug: 'sse-streaming-markdown-agent-ui',
    authorUsername: 'web_su',
    title: 'SSE 流式渲染 Markdown 代码块与 Agent Tool Call 卡片的增量解析',
    createdAt: '2026-11-15T10:10:00.000Z',
    likeCount: 34,
    tags: ['Web', 'Agent', 'LLM'],
    content: `做 AI 对话与 Agent 面板时，每收到一个 SSE token 就把整篇 5000 字回复全量重新 \`parseMarkdown()\` + 替换 \`innerHTML\`，不仅 CPU 飙红、代码高亮闪烁，还会把用户正在选中的文本瞬间清空。

实战中两条改造就能把流式帧率稳在 60fps：
1. **已闭合块冻结缓存**：按顶层段落/围栏代码块（\`\`\`）切块，只有最后一个「正在生长的尾块」逐帧重解析，前面已闭合的 DOM 节点永不碰触；
2. **协议层解耦 Tool Call 与正文**：服务端 SSE 用具名事件区分 \`event: text_delta\`、\`event: tool_start\`、\`event: tool_result\`，不要让前端去正则硬抠正文里的 XML/JSON 工具标签。`,
  },
  {
    slug: 'agent-subagent-context-isolation',
    authorUsername: 'agent_lu',
    title: '多 Agent 编排别共用长上下文：只传结构化摘要比共享全量历史省 65% Token',
    createdAt: '2026-11-14T11:30:00.000Z',
    likeCount: 26,
    tags: ['Agent', 'LLM'],
    content: `很多多 Agent 框架习惯把主线程几十轮对话与工具日志原封不动塞进子 Agent，结果不仅账单翻倍，子 Agent 还容易被主线程早期已经推翻的错误假设带偏（Context Poisoning）。

更干净的工程范式是**沙箱化上下文隔离**：
- 派发子任务只给三样东西：**目标边界、必读文件清单、验收标准**；
- 要求子 Agent 在独立窗口内自由探索（翻 20 个文件、跑 5 轮 grep 都无所谓），最终只向主线程返回 \`<= 1500\` 字的**带行号证据表**与变更 diff。

主线程始终保持干净聚焦，复杂跨仓重构任务的整体 Token 消耗平均降 65%，且首轮一次过率更高。`,
  },
  {
    slug: 'bf16-vs-fp16-grad-scaler',
    authorUsername: 'quant_du',
    title: '切换 BF16 后记得关掉 `GradScaler`：动态范围与尾数精度的取舍',
    createdAt: '2026-10-30T15:20:00.000Z',
    likeCount: 11,
    tags: ['PyTorch', 'LLM'],
    content: `从 FP16 切到 A100/4090 的 BF16 时，务必关掉 \`GradScaler\`：

- **FP16**（5 指数 + 10 尾数）：最小正规数 \`6e-5\`，易梯度下溢，才需 Loss Scaling；
- **BF16**（8 指数 + 7 尾数）：指数范围与 FP32 一致（\`3.4e38\`），不存在下溢。

对 BF16 开 \`GradScaler\` 白耗每步全量 \`inf/nan\` 同步检查，请写 \`GradScaler(enabled=(dtype == torch.float16))\`。`,
  },
  {
    slug: 'git-worktree-parallel-builds',
    authorUsername: 'sys_han',
    title: '大仓库多分支并行编译：用 `git worktree` 共享对象库而不丢构建缓存',
    createdAt: '2026-10-06T09:30:00.000Z',
    likeCount: 7,
    tags: ['Linux', 'Systems'],
    content: `在 LLVM / PyTorch / Chromium 这种大仓上，每次 \`git checkout\` 切分支修一个紧急 Bug，都会把 \`mtime\` 改得面目全非，切回来又得触发 20 分钟增量重编。

直接用内置的 \`git worktree\` 开独立工作目录，共用同一份 \`.git/objects\` 却彻底隔离工作区与 \`build/\` 目录：
\`\`\`bash
git worktree add -b hotfix/kv-leak ../repo-hotfix main
# 修完合并后一键清理目录与引用
git worktree remove ../repo-hotfix
\`\`\`
配合 \`ccache\` 或 \`sccache\`，两个分支的 Ninja 编译缓存互不污染，切上下文只需 \`cd\` 一秒完成。`,
  },
];

export const SEED_FOLLOWS = [
  // Original 4 authors actively follow & are followed by the community
  ['tensor_wu', 'cuda_he'],
  ['tensor_wu', 'rope_tang'],
  ['tensor_wu', 'vllm_xu'],
  ['tensor_wu', 'quant_du'],
  ['tensor_wu', 'mlir_shen'],
  ['kernel_zhou', 'ebpf_fang'],
  ['kernel_zhou', 'sys_han'],
  ['kernel_zhou', 'raft_gao'],
  ['kernel_zhou', 'vllm_xu'],
  ['ada_chen', 'graph_qi'],
  ['ada_chen', 'mlir_shen'],
  ['ada_chen', 'rope_tang'],
  ['ada_chen', 'tensor_wu'],
  ['lin_note', 'mlir_shen'],
  ['lin_note', 'cuda_he'],
  ['lin_note', 'quant_du'],
  ['lin_note', 'tensor_wu'],
  // Cross-domain follow graph among the 11 new authors
  ['cuda_he', 'mlir_shen'],
  ['cuda_he', 'tensor_wu'],
  ['cuda_he', 'vllm_xu'],
  ['cuda_he', 'quant_du'],
  ['raft_gao', 'sys_han'],
  ['raft_gao', 'ebpf_fang'],
  ['raft_gao', 'kernel_zhou'],
  ['raft_gao', 'graph_qi'],
  ['mlir_shen', 'cuda_he'],
  ['mlir_shen', 'lin_note'],
  ['mlir_shen', 'ada_chen'],
  ['rope_tang', 'tensor_wu'],
  ['rope_tang', 'vllm_xu'],
  ['rope_tang', 'quant_du'],
  ['rope_tang', 'cuda_he'],
  ['agent_lu', 'vllm_xu'],
  ['agent_lu', 'web_su'],
  ['agent_lu', 'tensor_wu'],
  ['agent_lu', 'raft_gao'],
  ['ebpf_fang', 'sys_han'],
  ['ebpf_fang', 'kernel_zhou'],
  ['ebpf_fang', 'raft_gao'],
  ['vllm_xu', 'cuda_he'],
  ['vllm_xu', 'rope_tang'],
  ['vllm_xu', 'quant_du'],
  ['vllm_xu', 'kernel_zhou'],
  ['web_su', 'agent_lu'],
  ['web_su', 'cuda_he'],
  ['web_su', 'ada_chen'],
  ['graph_qi', 'ada_chen'],
  ['graph_qi', 'sys_han'],
  ['graph_qi', 'raft_gao'],
  ['quant_du', 'cuda_he'],
  ['quant_du', 'rope_tang'],
  ['quant_du', 'lin_note'],
  ['sys_han', 'ebpf_fang'],
  ['sys_han', 'kernel_zhou'],
];

export const SEED_BOOKMARK_FOLDERS = [
  { username: 'tensor_wu', name: 'LLM 推理优化' },
  { username: 'tensor_wu', name: '论文精读清单' },
  { username: 'kernel_zhou', name: 'Linux 性能调优' },
  { username: 'kernel_zhou', name: '分布式系统经典' },
  { username: 'ada_chen', name: '算法模板精选' },
  { username: 'lin_note', name: '编译器与 IR' },
  { username: 'cuda_he', name: 'CUDA 内核笔记' },
  { username: 'raft_gao', name: '存储与共识引擎' },
  { username: 'mlir_shen', name: 'MLIR 与 Triton' },
  { username: 'rope_tang', name: '长上下文与 Attention' },
  { username: 'agent_lu', name: 'Agent 工程实践' },
  { username: 'ebpf_fang', name: '可观测与排障' },
  { username: 'vllm_xu', name: '推理调度与 KV-Cache' },
  { username: 'web_su', name: 'WebGPU 与前端架构' },
  { username: 'graph_qi', name: '向量与图检索' },
  { username: 'quant_du', name: '量化与压缩' },
];

export const SEED_BOOKMARKS = [
  // tensor_wu (7)
  { username: 'tensor_wu', noteKey: 'flashattention-3-tma', folderName: 'LLM 推理优化' },
  { username: 'tensor_wu', noteKey: 'pagedattention-cow-prefix', folderName: 'LLM 推理优化' },
  { username: 'tensor_wu', noteKey: 'speculative-decoding-rejection', folderName: 'LLM 推理优化' },
  { username: 'tensor_wu', noteKey: 'deepseek-mla-kv-compression', folderName: '论文精读清单' },
  { username: 'tensor_wu', noteKey: 'rope-yarn-extrapolation', folderName: '论文精读清单' },
  { username: 'tensor_wu', noteKey: 'fp8-blockwise-scaling-training', folderName: '论文精读清单' },
  { username: 'tensor_wu', noteKey: 'orig:2', folderName: '默认收藏' },
  // kernel_zhou (7)
  { username: 'kernel_zhou', noteKey: 'ebpf-uprobes-p99-latency', folderName: 'Linux 性能调优' },
  { username: 'kernel_zhou', noteKey: 'io-uring-registered-buffer', folderName: 'Linux 性能调优' },
  { username: 'kernel_zhou', noteKey: 'linux-cfs-eevdf-scheduler', folderName: 'Linux 性能调优' },
  { username: 'kernel_zhou', noteKey: 'perf-c2c-false-sharing', folderName: 'Linux 性能调优' },
  { username: 'kernel_zhou', noteKey: 'raft-log-compaction-snapshot', folderName: '分布式系统经典' },
  { username: 'kernel_zhou', noteKey: 'lsm-tree-compaction-wa', folderName: '分布式系统经典' },
  { username: 'kernel_zhou', noteKey: 'pagedattention-cow-prefix', folderName: '默认收藏' },
  // ada_chen (5)
  { username: 'ada_chen', noteKey: 'hnsw-recall-qps-pareto', folderName: '算法模板精选' },
  { username: 'ada_chen', noteKey: 'graph-diskann-vamana-ssd', folderName: '算法模板精选' },
  { username: 'ada_chen', noteKey: 'consistent-hashing-bounded-loads', folderName: '算法模板精选' },
  { username: 'ada_chen', noteKey: 'orig:1', folderName: '默认收藏' },
  { username: 'ada_chen', noteKey: 'speculative-decoding-rejection', folderName: '默认收藏' },
  // lin_note (6)
  { username: 'lin_note', noteKey: 'mlir-linalg-to-gpu', folderName: '编译器与 IR' },
  { username: 'lin_note', noteKey: 'triton-fused-rmsnorm-kernel', folderName: '编译器与 IR' },
  { username: 'lin_note', noteKey: 'llvm-vectorization-alias-analysis', folderName: '编译器与 IR' },
  { username: 'lin_note', noteKey: 'flashattention-3-tma', folderName: '默认收藏' },
  { username: 'lin_note', noteKey: 'pytorch-fsdp2-dtensor-comm', folderName: '默认收藏' },
  { username: 'lin_note', noteKey: 'orig:6', folderName: '默认收藏' },
  // cuda_he (6)
  { username: 'cuda_he', noteKey: 'triton-fused-rmsnorm-kernel', folderName: 'CUDA 内核笔记' },
  { username: 'cuda_he', noteKey: 'mlir-linalg-to-gpu', folderName: 'CUDA 内核笔记' },
  { username: 'cuda_he', noteKey: 'fp8-blockwise-scaling-training', folderName: 'CUDA 内核笔记' },
  { username: 'cuda_he', noteKey: 'moe-routing-all-to-all', folderName: 'CUDA 内核笔记' },
  { username: 'cuda_he', noteKey: 'orig:5', folderName: '默认收藏' },
  { username: 'cuda_he', noteKey: 'orig:6', folderName: '默认收藏' },
  // raft_gao (5)
  { username: 'raft_gao', noteKey: 'io-uring-registered-buffer', folderName: '存储与共识引擎' },
  { username: 'raft_gao', noteKey: 'zero-copy-ring-buffer-cpp', folderName: '存储与共识引擎' },
  { username: 'raft_gao', noteKey: 'ebpf-uprobes-p99-latency', folderName: '存储与共识引擎' },
  { username: 'raft_gao', noteKey: 'orig:3', folderName: '默认收藏' },
  { username: 'raft_gao', noteKey: 'graph-diskann-vamana-ssd', folderName: '默认收藏' },
  // mlir_shen (5)
  { username: 'mlir_shen', noteKey: 'flashattention-3-tma', folderName: 'MLIR 与 Triton' },
  { username: 'mlir_shen', noteKey: 'cuda-smem-bank-conflict-swizzle', folderName: 'MLIR 与 Triton' },
  { username: 'mlir_shen', noteKey: 'orig:5', folderName: 'MLIR 与 Triton' },
  { username: 'mlir_shen', noteKey: 'tarjan-scc-dag-scheduling', folderName: '默认收藏' },
  { username: 'mlir_shen', noteKey: 'cuda-shfl-down-sync-mask', folderName: '默认收藏' },
  // rope_tang (5)
  { username: 'rope_tang', noteKey: 'orig:1', folderName: '长上下文与 Attention' },
  { username: 'rope_tang', noteKey: 'flashattention-3-tma', folderName: '长上下文与 Attention' },
  { username: 'rope_tang', noteKey: 'kv-cache-int4-group-quant', folderName: '长上下文与 Attention' },
  { username: 'rope_tang', noteKey: 'pagedattention-cow-prefix', folderName: '默认收藏' },
  { username: 'rope_tang', noteKey: 'moe-routing-all-to-all', folderName: '默认收藏' },
  // agent_lu (5)
  { username: 'agent_lu', noteKey: 'sse-streaming-markdown-agent-ui', folderName: 'Agent 工程实践' },
  { username: 'agent_lu', noteKey: 'pagedattention-cow-prefix', folderName: 'Agent 工程实践' },
  { username: 'agent_lu', noteKey: 'continuous-batching-chunked-prefill', folderName: 'Agent 工程实践' },
  { username: 'agent_lu', noteKey: 'raft-log-compaction-snapshot', folderName: '默认收藏' },
  { username: 'agent_lu', noteKey: 'orig:2', folderName: '默认收藏' },
  // ebpf_fang (5)
  { username: 'ebpf_fang', noteKey: 'io-uring-registered-buffer', folderName: '可观测与排障' },
  { username: 'ebpf_fang', noteKey: 'zero-copy-ring-buffer-cpp', folderName: '可观测与排障' },
  { username: 'ebpf_fang', noteKey: 'epoll-et-starvation-pitfall', folderName: '可观测与排障' },
  { username: 'ebpf_fang', noteKey: 'orig:3', folderName: '默认收藏' },
  { username: 'ebpf_fang', noteKey: 'lsm-tree-compaction-wa', folderName: '默认收藏' },
  // vllm_xu (6)
  { username: 'vllm_xu', noteKey: 'orig:2', folderName: '推理调度与 KV-Cache' },
  { username: 'vllm_xu', noteKey: 'deepseek-mla-kv-compression', folderName: '推理调度与 KV-Cache' },
  { username: 'vllm_xu', noteKey: 'kv-cache-int4-group-quant', folderName: '推理调度与 KV-Cache' },
  { username: 'vllm_xu', noteKey: 'sliding-window-sink-attention', folderName: '推理调度与 KV-Cache' },
  { username: 'vllm_xu', noteKey: 'flashattention-3-tma', folderName: '默认收藏' },
  { username: 'vllm_xu', noteKey: 'awq-salient-weight-channels', folderName: '默认收藏' },
  // web_su (4)
  { username: 'web_su', noteKey: 'mcp-tool-schema-context-budget', folderName: 'WebGPU 与前端架构' },
  { username: 'web_su', noteKey: 'tool-use-agent-fsm-idempotency', folderName: 'WebGPU 与前端架构' },
  { username: 'web_su', noteKey: 'cuda-smem-bank-conflict-swizzle', folderName: '默认收藏' },
  { username: 'web_su', noteKey: 'orig:4', folderName: '默认收藏' },
  // graph_qi (4)
  { username: 'graph_qi', noteKey: 'orig:4', folderName: '向量与图检索' },
  { username: 'graph_qi', noteKey: 'lsm-tree-compaction-wa', folderName: '向量与图检索' },
  { username: 'graph_qi', noteKey: 'io-uring-registered-buffer', folderName: '向量与图检索' },
  { username: 'graph_qi', noteKey: 'tarjan-scc-dag-scheduling', folderName: '默认收藏' },
  // quant_du (4)
  { username: 'quant_du', noteKey: 'flashattention-3-tma', folderName: '量化与压缩' },
  { username: 'quant_du', noteKey: 'deepseek-mla-kv-compression', folderName: '量化与压缩' },
  { username: 'quant_du', noteKey: 'transformer-pre-norm-qknorm', folderName: '默认收藏' },
  { username: 'quant_du', noteKey: 'pytorch-cuda-allocator-expandable', folderName: '默认收藏' },
  // sys_han (4)
  { username: 'sys_han', noteKey: 'ebpf-uprobes-p99-latency', folderName: '默认收藏' },
  { username: 'sys_han', noteKey: 'linux-cfs-eevdf-scheduler', folderName: '默认收藏' },
  { username: 'sys_han', noteKey: 'perf-c2c-false-sharing', folderName: '默认收藏' },
  { username: 'sys_han', noteKey: 'raft-log-compaction-snapshot', folderName: '默认收藏' },
];

export const SEED_COMMENTS = [
  // ---- orig:1 (2026-10-05T09:00:00.000Z, author: tensor_wu) ----
  {
    idKey: 'c001',
    noteKey: 'orig:1',
    authorUsername: 'rope_tang',
    replyToCommentKey: null,
    content: '补充一个数值细节：FP16 训练时 `masked_fill(mask == 0, -1e9)` 会下溢成 `-inf` 甚至触发 softmax 全 NaN，实际工程里推荐用 `torch.finfo(scores.dtype).min` 或 PyTorch `F.scaled_dot_product_attention(..., is_causal=True)`。',
    createdAt: '2026-10-05T11:20:00.000Z',
    likedBy: ['tensor_wu', 'cuda_he', 'quant_du'],
  },
  {
    idKey: 'c002',
    noteKey: 'orig:1',
    authorUsername: 'tensor_wu',
    replyToCommentKey: 'c001',
    content: '@rope_tang 精准提醒！FP16 最小有限值才 `-65504`，`-1e9` 在半精度下直接截断成 `-inf`，如果整行都被 mask 掉就会出 `0/0 = NaN`，正文示例主要是 FP32 教学推导。',
    createdAt: '2026-10-05T12:05:00.000Z',
    likedBy: ['rope_tang', 'lin_note'],
  },
  {
    idKey: 'c003',
    noteKey: 'orig:1',
    authorUsername: 'cuda_he',
    replyToCommentKey: 'c002',
    content: '@tensor_wu 在写自定义 FlashAttention kernel 时，对于全被 mask 的行（如 prefix padding），通常会在 `online_softmax` 归约后显式把 `l_i == 0` 的输出清零，避免 NaN 污染反向 `dQ/dK`。',
    createdAt: '2026-10-05T14:40:00.000Z',
    likedBy: ['tensor_wu', 'rope_tang'],
  },
  {
    idKey: 'c004',
    noteKey: 'orig:1',
    authorUsername: 'ada_chen',
    replyToCommentKey: null,
    content: '顺便提一句 `O(n^2 d)` 的推导：标准实现显存瓶颈其实是中间 `n×n` 的 attention matrix（`O(n^2)`），而 FlashAttention 通过在线 softmax 分块把显存压到 `O(n)`，计算量本身仍是 `O(n^2 d)`。',
    createdAt: '2026-10-06T08:30:00.000Z',
    likedBy: ['tensor_wu'],
  },

  // ---- orig:2 (2026-10-18T14:30:00.000Z, author: kernel_zhou) ----
  {
    idKey: 'c005',
    noteKey: 'orig:2',
    authorUsername: 'vllm_xu',
    replyToCommentKey: null,
    content: '实战里还要算上激活值与 CUDA Graph 捕获预留显存：A100-80G 跑 Llama-3-8B FP16 权重占 16GB，通常设 `gpu_memory_utilization=0.90` 后实际给 KV-Cache 的池子约 52GB，而不是 64GB。',
    createdAt: '2026-10-18T16:10:00.000Z',
    likedBy: ['kernel_zhou', 'quant_du', 'tensor_wu'],
  },
  {
    idKey: 'c006',
    noteKey: 'orig:2',
    authorUsername: 'quant_du',
    replyToCommentKey: 'c005',
    content: '@vllm_xu 没错，如果再打开 FP8 KV-Cache（`kv_cache_dtype="fp8"`），52GB 池子能直接把等效并发容量翻倍，且 H100 上配 FlashInfer 解码延迟还更低。',
    createdAt: '2026-10-18T17:25:00.000Z',
    likedBy: ['vllm_xu', 'kernel_zhou'],
  },
  {
    idKey: 'c007',
    noteKey: 'orig:2',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: 'c006',
    content: '@quant_du FP8 KV-Cache 在代码补全类长上下文上需要做一下 per-layer calibration scaling 吗？我们之前直接开 `e4m3` 无校准在 16K Needle-in-a-Haystack 上掉过约 1.5%。',
    createdAt: '2026-10-18T19:00:00.000Z',
    likedBy: ['quant_du'],
  },
  {
    idKey: 'c008',
    noteKey: 'orig:2',
    authorUsername: 'rope_tang',
    replyToCommentKey: null,
    content: '现在 DeepSeek MLA 已经走出了 MQA/GQA 之外的第三条路，把单 token KV 进一步压到 576 个标量，GQA-8 的显存账本正在被改写。',
    createdAt: '2026-10-19T10:15:00.000Z',
    likedBy: ['kernel_zhou', 'vllm_xu'],
  },

  // ---- orig:3 (2026-11-02T11:15:00.000Z, author: kernel_zhou) ----
  {
    idKey: 'c009',
    noteKey: 'orig:3',
    authorUsername: 'ebpf_fang',
    replyToCommentKey: null,
    content: '补充惊群问题：Linux 4.5+ 给 `epoll_ctl` 加了 `EPOLLEXCLUSIVE` 标志，如果不走 `SO_REUSEPORT` 多 listen fd，单个 listen fd 跨线程复用时务必带上这个 flag 避免一次新连接唤醒全部 worker。',
    createdAt: '2026-11-02T13:45:00.000Z',
    likedBy: ['kernel_zhou', 'sys_han'],
  },
  {
    idKey: 'c010',
    noteKey: 'orig:3',
    authorUsername: 'sys_han',
    replyToCommentKey: 'c009',
    content: '@ebpf_fang 需要注意 `EPOLLEXCLUSIVE` 有个限制：不能配合 `EPOLL_CTL_MOD` 动态修改，而且一个 fd 只能向单个 epoll 实例加一次，写连接池框架时别踩坑。',
    createdAt: '2026-11-02T15:10:00.000Z',
    likedBy: ['ebpf_fang', 'kernel_zhou'],
  },
  {
    idKey: 'c011',
    noteKey: 'orig:3',
    authorUsername: 'raft_gao',
    replyToCommentKey: null,
    content: 'Go 的 `netpoller` 底层在 Linux 上也是 `epoll` + `EPOLLET`，靠 runtime 把 `EAGAIN` 封装成 goroutine park/ready，写业务确实省心很多。',
    createdAt: '2026-11-03T09:20:00.000Z',
    likedBy: ['kernel_zhou'],
  },

  // ---- orig:4 (2026-11-16T08:20:00.000Z, author: ada_chen) ----
  {
    idKey: 'c012',
    noteKey: 'orig:4',
    authorUsername: 'graph_qi',
    replyToCommentKey: null,
    content: '单调栈里这个哨兵 `heights + [0]` 写法很干净；不过在竞赛或高频热路径里避免拷贝整个数组，把循环写成 `for i in range(n + 1): h = heights[i] if i < n else 0` 能省一次 `O(n)` 分配。',
    createdAt: '2026-11-16T10:05:00.000Z',
    likedBy: ['ada_chen'],
  },
  {
    idKey: 'c013',
    noteKey: 'orig:4',
    authorUsername: 'ada_chen',
    replyToCommentKey: 'c012',
    content: '@graph_qi 确实，C++ 里直接 `for (int i = 0; i <= n; ++i)` 加条件取值零拷贝；Python 面试手写时 `[0]` 哨兵可读性最好。',
    createdAt: '2026-11-16T11:30:00.000Z',
    likedBy: ['graph_qi'],
  },
  {
    idKey: 'c014',
    noteKey: 'orig:4',
    authorUsername: 'mlir_shen',
    replyToCommentKey: null,
    content: '单调栈的另一个隐藏工程应用是构建笛卡尔树（Cartesian Tree），`O(n)` 建完后配合欧拉序就能把任意静态区间最值查询（RMQ）转成 `±1 RMQ`。',
    createdAt: '2026-11-17T09:10:00.000Z',
    likedBy: ['ada_chen', 'graph_qi'],
  },

  // ---- orig:5 (2026-12-08T16:45:00.000Z, author: lin_note) ----
  {
    idKey: 'c015',
    noteKey: 'orig:5',
    authorUsername: 'mlir_shen',
    replyToCommentKey: null,
    content: '使用 `mode="reduce-overhead"` 底层会自动启用 CUDAGraphTrees，但如果输入 Tensor 地址在每次调用之间变化或者有 CPU scalar 依赖，录制失败时会悄悄退回普通模式，建议同时盯紧 `TORCH_LOGS=cudagraphs`。',
    createdAt: '2026-12-08T18:20:00.000Z',
    likedBy: ['lin_note', 'cuda_he'],
  },
  {
    idKey: 'c016',
    noteKey: 'orig:5',
    authorUsername: 'lin_note',
    replyToCommentKey: 'c015',
    content: '@mlir_shen 踩过一模一样的坑！训练阶段如果前一步输出还没被下一个 step 消费就被 CUDA Graph 复用显存，还会报 `overwritten by a subsequent run`，得调 `torch.compiler.cudagraph_mark_step_begin()`。',
    createdAt: '2026-12-08T19:05:00.000Z',
    likedBy: ['mlir_shen', 'tensor_wu'],
  },
  {
    idKey: 'c017',
    noteKey: 'orig:5',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: '如果想看 Inductor 最终生成的 Triton 源码，设置 `TORCH_COMPILE_DEBUG=1` 会把 `output_code.py` 直接落盘，对照看融合边界和 stride 推导非常直观。',
    createdAt: '2026-12-09T09:40:00.000Z',
    likedBy: ['lin_note', 'mlir_shen'],
  },

  // ---- orig:6 (2026-12-20T10:10:00.000Z, author: tensor_wu) ----
  {
    idKey: 'c018',
    noteKey: 'orig:6',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: '大规模集群（>= 128 卡）上 Ring AllReduce 的延迟项 `2(N-1) * alpha` 会变成瓶颈，所以 NCCL 在中小消息量会自动切到 Double Binary Tree（`O(log N)` 延迟），只有大张量且高带宽受限时才走 Ring。',
    createdAt: '2026-12-20T11:50:00.000Z',
    likedBy: ['tensor_wu', 'vllm_xu'],
  },
  {
    idKey: 'c019',
    noteKey: 'orig:6',
    authorUsername: 'tensor_wu',
    replyToCommentKey: 'c018',
    content: '@cuda_he 对，Hopper NVSwitch 4.0 集群里还可以开 NVLS（NVLink SHARP）硬件在网归约，单机内直接省掉一半 NVLink 往返流量。',
    createdAt: '2026-12-20T13:15:00.000Z',
    likedBy: ['cuda_he'],
  },
  {
    idKey: 'c020',
    noteKey: 'orig:6',
    authorUsername: 'ebpf_fang',
    replyToCommentKey: null,
    content: 'NUMA 亲和性这条太真实了：用 `nvidia-smi topo -m` 看过不少机器把 IB 网卡和 GPU0 插在两个不同 CPU Socket 上，跨 UPI/xGMI 总线直接把跨机 AllReduce 拖慢 40%。',
    createdAt: '2026-12-21T08:30:00.000Z',
    likedBy: ['tensor_wu', 'kernel_zhou'],
  },

  // ---- flashattention-3-tma (2026-12-30T11:20:00.000Z, author: cuda_he) ----
  {
    idKey: 'c021',
    noteKey: 'flashattention-3-tma',
    authorUsername: 'mlir_shen',
    replyToCommentKey: null,
    content: '关于 `setmaxnreg` 寄存器再分配，实测在 H100 上有个容易漏的点：Producer WG 降到 40 regs 后如果循环体里有复杂的 64-bit 地址算术，编译器会直接 spill 到 local memory，反而拖慢 TMA 发射节拍。',
    createdAt: '2026-12-30T12:45:00.000Z',
    likedBy: ['cuda_he', 'tensor_wu', 'lin_note'],
  },
  {
    idKey: 'c022',
    noteKey: 'flashattention-3-tma',
    authorUsername: 'cuda_he',
    replyToCommentKey: 'c021',
    content: '@mlir_shen 确实！所以 Producer 里千万别手算全局指针，只传 32-bit tile 坐标进 `cp.async.bulk.tensor`，所有 stride 和 boundary clamp 交给 TMA 硬件描述符算，实测能把 Producer 压在 32 regs 内零 spill。',
    createdAt: '2026-12-30T13:30:00.000Z',
    likedBy: ['mlir_shen', 'quant_du'],
  },
  {
    idKey: 'c023',
    noteKey: 'flashattention-3-tma',
    authorUsername: 'quant_du',
    replyToCommentKey: 'c022',
    content: '@cuda_he 问下 FP8 Incoherent Processing 的 Hadamard 变换：在线对 Q/K 乘 Walsh-Hadamard 矩阵（FWHT）大概会引入多少百分比的端到端延迟？head_dim=128 时能在寄存器里用 warp shuffle 做完吗？',
    createdAt: '2026-12-30T14:50:00.000Z',
    likedBy: ['cuda_he', 'rope_tang'],
  },
  {
    idKey: 'c024',
    noteKey: 'flashattention-3-tma',
    authorUsername: 'cuda_he',
    replyToCommentKey: 'c023',
    content: '@quant_du `d=128` 只需 7 轮蝶形加减，融合进 RoPE/QKV Epilogue 后靠 `__shfl_xor_sync` 全在寄存器里跑完，端到端额外耗时不到 1.5%，换来 2.6x 的 RMSE 下降非常划算。',
    createdAt: '2026-12-30T15:40:00.000Z',
    likedBy: ['quant_du', 'tensor_wu', 'vllm_xu'],
  },
  {
    idKey: 'c025',
    noteKey: 'flashattention-3-tma',
    authorUsername: 'vllm_xu',
    replyToCommentKey: null,
    content: '生产推理接入 FA-3 时记得留意 Causal + Sliding Window + VarLen 组合路径：非 64 倍数尾块在早期版本里触发过 `mbarrier` phase 翻转边界 bug，拉最新 commit 才彻底稳定。',
    createdAt: '2026-12-30T18:10:00.000Z',
    likedBy: ['cuda_he'],
  },

  // ---- pagedattention-cow-prefix (2026-12-28T15:10:00.000Z, author: vllm_xu) ----
  {
    idKey: 'c026',
    noteKey: 'pagedattention-cow-prefix',
    authorUsername: 'agent_lu',
    replyToCommentKey: null,
    content: '多轮 Agent 场景对 Automatic Prefix Caching 简直是刚需：系统提示词 + 20 个工具定义固定占 3.5K token，开启 APC 后多轮调用的 TTFT 从 620ms 直接掉到 45ms。',
    createdAt: '2026-12-28T16:30:00.000Z',
    likedBy: ['vllm_xu', 'kernel_zhou'],
  },
  {
    idKey: 'c027',
    noteKey: 'pagedattention-cow-prefix',
    authorUsername: 'vllm_xu',
    replyToCommentKey: 'c026',
    content: '@agent_lu 提醒一个常见翻车点：千万别在 System Prompt 第一行塞动态 `current_timestamp`，只要首块前 16 个 token 变了一个字符，后面整条链式哈希全军覆没，缓存命中率瞬间归零！',
    createdAt: '2026-12-28T17:15:00.000Z',
    likedBy: ['agent_lu', 'tensor_wu', 'rope_tang'],
  },
  {
    idKey: 'c028',
    noteKey: 'pagedattention-cow-prefix',
    authorUsername: 'agent_lu',
    replyToCommentKey: 'c027',
    content: '@vllm_xu 血泪教训！我们现在把动态时间、当前文件名全挪到最后一条 user message 末尾，System Prompt 按字节冻结，线上前缀命中率稳在 87% 以上。',
    createdAt: '2026-12-28T18:05:00.000Z',
    likedBy: ['vllm_xu'],
  },
  {
    idKey: 'c029',
    noteKey: 'pagedattention-cow-prefix',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: null,
    content: '关于 `block_size` 选型：16 对齐短前缀共享命中率高，但 H100 上跑 FlashAttention-3 PagedDecode 时，把 `block_size` 设成 64 或 128 对 TMA 突发传输更友好，内存内部碎片也才多不到 1%。',
    createdAt: '2026-12-29T09:10:00.000Z',
    likedBy: ['vllm_xu', 'cuda_he'],
  },

  // ---- mlir-linalg-to-gpu (2026-12-25T10:40:00.000Z, author: mlir_shen) ----
  {
    idKey: 'c030',
    noteKey: 'mlir-linalg-to-gpu',
    authorUsername: 'lin_note',
    replyToCommentKey: null,
    content: 'Transform Dialect 比早期把 tiling 参数硬编码在 C++ Pass 里舒服太多了，不过手写 `transform.named_sequence` 时一旦某个 Op 被前序 canonicalize 折叠掉了，`match` 返回空集就会直接报错中止。',
    createdAt: '2026-12-25T12:20:00.000Z',
    likedBy: ['mlir_shen'],
  },
  {
    idKey: 'c031',
    noteKey: 'mlir-linalg-to-gpu',
    authorUsername: 'mlir_shen',
    replyToCommentKey: 'c030',
    content: '@lin_note 可以用 `transform.alternatives` 或者在 matcher 后加 `transform.foreach` 做容错；更推荐在 IR 上先打自定义 attribute tag，按属性匹配比按 Op 名字脆弱度低得多。',
    createdAt: '2026-12-25T14:00:00.000Z',
    likedBy: ['lin_note', 'cuda_he'],
  },
  {
    idKey: 'c032',
    noteKey: 'mlir-linalg-to-gpu',
    authorUsername: 'cuda_he',
    replyToCommentKey: 'c031',
    content: '@mlir_shen 问下 MLIR 里的 `index-bitwidth=32` 在处理超过 2^31 元素的大 KV-Cache（比如 FP16 4GB 连续池）时会不会字节偏移溢出？',
    createdAt: '2026-12-25T16:15:00.000Z',
    likedBy: ['mlir_shen'],
  },
  {
    idKey: 'c033',
    noteKey: 'mlir-linalg-to-gpu',
    authorUsername: 'mlir_shen',
    replyToCommentKey: 'c032',
    content: '@cuda_he 会！超过 2GB 字节偏移的有符号 32-bit 索引直接回绕变负指针。大张量要么用 `index-bitwidth=64` 仅对块内局部循环做 `arith.index_cast` 窄化到 `i32`，要么用按层分块的 `memref` 数组避免单缓冲区超 2GB。',
    createdAt: '2026-12-25T17:45:00.000Z',
    likedBy: ['cuda_he', 'lin_note'],
  },

  // ---- raft-log-compaction-snapshot (2026-12-22T09:15:00.000Z, author: raft_gao) ----
  {
    idKey: 'c034',
    noteKey: 'raft-log-compaction-snapshot',
    authorUsername: 'sys_han',
    replyToCommentKey: null,
    content: '哨兵 `log[0]` 真是谁用谁真香！当年做 MIT 6.824 Lab 2D 时一开始没留 dummy entry，满屏都是 `if idx == lastIncludedIndex` 的 off-by-one bug，重构引入 `log[0]` 后直接删掉 120 行特判。',
    createdAt: '2026-12-22T11:30:00.000Z',
    likedBy: ['raft_gao', 'kernel_zhou'],
  },
  {
    idKey: 'c035',
    noteKey: 'raft-log-compaction-snapshot',
    authorUsername: 'raft_gao',
    replyToCommentKey: 'c034',
    content: '@sys_han 还有个 Go 切片特有的内存泄漏坑：截断日志如果只写 `rf.log = rf.log[cut:]`，底层 backing array 永远不会被 GC 回收！必须显式 `append([]LogEntry(nil), rf.log[cut:]...)` 拷贝到新数组。',
    createdAt: '2026-12-22T12:40:00.000Z',
    likedBy: ['sys_han', 'ebpf_fang', 'kernel_zhou'],
  },
  {
    idKey: 'c036',
    noteKey: 'raft-log-compaction-snapshot',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: 'c035',
    content: '@raft_gao 生产环境里如果单分片状态机有 10GB，一次 `InstallSnapshot` 传输可能耗掉几十秒，Leader 侧怎么防止快照传输期间把磁盘和网卡带宽打满影响正常写请求？',
    createdAt: '2026-12-22T15:00:00.000Z',
    likedBy: ['raft_gao'],
  },
  {
    idKey: 'c037',
    noteKey: 'raft-log-compaction-snapshot',
    authorUsername: 'raft_gao',
    replyToCommentKey: 'c036',
    content: '@kernel_zhou TiKV 的做法很经典：一是按 1MB chunk 流式发送 + token bucket 限速（如单节点 100MB/s 上限）；二是限制同时并发发往落后节点的快照数（`max_inflight_snapshots=2`），且底层利用 RocksDB Checkpoint 硬链接零拷贝生成只读快照视图。',
    createdAt: '2026-12-22T16:20:00.000Z',
    likedBy: ['kernel_zhou', 'sys_han'],
  },

  // ---- rope-yarn-extrapolation (2026-12-18T14:20:00.000Z, author: rope_tang) ----
  {
    idKey: 'c038',
    noteKey: 'rope-yarn-extrapolation',
    authorUsername: 'tensor_wu',
    replyToCommentKey: null,
    content: '实践里很多人把 YaRN 的 `mscale` 直接乘在 `cos` 和 `sin` 表上，这样前向算 `q_rot` 和 `k_rot` 时自动各乘了一次 `sqrt(1/t)`，完全不需要改 FlashAttention 里的 `softmax_scale` 参数。',
    createdAt: '2026-12-18T16:00:00.000Z',
    likedBy: ['rope_tang', 'vllm_xu'],
  },
  {
    idKey: 'c039',
    noteKey: 'rope-yarn-extrapolation',
    authorUsername: 'rope_tang',
    replyToCommentKey: 'c038',
    content: '@tensor_wu 对！HuggingFace `transformers` 的 `LlamaRotaryEmbedding` 就是直接把 `mscale` 融进 `cos/sin` 缓存表里的，但写自定义融合 RoPE kernel 时千万别把 `mscale` 再乘一遍变成 `1/t^2`。',
    createdAt: '2026-12-18T17:10:00.000Z',
    likedBy: ['tensor_wu', 'cuda_he'],
  },
  {
    idKey: 'c040',
    noteKey: 'rope-yarn-extrapolation',
    authorUsername: 'vllm_xu',
    replyToCommentKey: 'c039',
    content: '@rope_tang 动态 YaRN 有个在线部署痛点：同一个 Prefix Cache 块里缓存的 K 已经旋转过了，如果后来的超长请求把 `scale` 动态调大了，旧前缀块的旋转频率对不上，只能失效重算。所以线上我们还是固定用静态 YaRN 4x。',
    createdAt: '2026-12-18T19:30:00.000Z',
    likedBy: ['rope_tang', 'tensor_wu'],
  },
  {
    idKey: 'c041',
    noteKey: 'rope-yarn-extrapolation',
    authorUsername: 'lin_note',
    replyToCommentKey: null,
    content: 'Qwen2.5 和 Llama-3 预训练后期都把 `rope_theta` 从 `10000` 暴力拉到 `500000`–`1000000`（ABF，Adjusted Base Frequency），本质上也是拉长低频维度波长，让长上下文外推只需要极少步继续预训练。',
    createdAt: '2026-12-19T10:05:00.000Z',
    likedBy: ['rope_tang'],
  },

  // ---- speculative-decoding-rejection (2026-12-15T11:30:00.000Z, author: vllm_xu) ----
  {
    idKey: 'c042',
    noteKey: 'speculative-decoding-rejection',
    authorUsername: 'ada_chen',
    replyToCommentKey: null,
    content: '那个两行无损证明非常漂亮！补充一下：当温度 `T = 0`（贪心解码）时，规则直接退化为「逐位比对 `draft_tok == argmax(p)`，遇到第一个不等的就截断并换成 `argmax(p)`」，完全不需要算残差分布。',
    createdAt: '2026-12-15T13:15:00.000Z',
    likedBy: ['vllm_xu', 'rope_tang'],
  },
  {
    idKey: 'c043',
    noteKey: 'speculative-decoding-rejection',
    authorUsername: 'vllm_xu',
    replyToCommentKey: 'c042',
    content: '@ada_chen 对，而且在代码编辑 / 文档改写这类高度重合输入输出的任务里，甚至不用额外挂小模型，直接用 **Prompt Lookup / N-gram 草稿** 从原文里抄候选片段，零额外显存也能做到 2.1x 加速。',
    createdAt: '2026-12-15T14:40:00.000Z',
    likedBy: ['ada_chen', 'agent_lu'],
  },
  {
    idKey: 'c044',
    noteKey: 'speculative-decoding-rejection',
    authorUsername: 'agent_lu',
    replyToCommentKey: 'c043',
    content: '@vllm_xu 实测验证过！Agent 做整文件代码替换（full-file rewrite）时，用 N-gram Lookup + MTP（Multi-Token Prediction）头，输出速度能从 65 tok/s 拉到 190 tok/s，体验差别巨大。',
    createdAt: '2026-12-15T16:20:00.000Z',
    likedBy: ['vllm_xu'],
  },
  {
    idKey: 'c045',
    noteKey: 'speculative-decoding-rejection',
    authorUsername: 'quant_du',
    replyToCommentKey: null,
    content: '配草稿模型时注意词表必须 100% 同构（同一份 Tokenizer），否则字节级重对齐的开销和概率校准复杂到几乎不可维护；所以一般用同家族最小尺寸（如 70B 配 1B/3B）或直接训 EAGLE-2/3 特征预测头。',
    createdAt: '2026-12-16T09:00:00.000Z',
    likedBy: ['vllm_xu', 'tensor_wu'],
  },

  // ---- deepseek-mla-kv-compression (2026-12-12T16:00:00.000Z, author: rope_tang) ----
  {
    idKey: 'c046',
    noteKey: 'deepseek-mla-kv-compression',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: '矩阵吸收虽然把 KV 读取压到 576 维，但有一个硬件细节要注意：吸收后的 `q_absorbed` 维度变成了 `512`（常规 FlashAttention 是 128），直接套 FA-2 寄存器会炸，所以 FlashMLA 专门做了 Split-K 与 512/576 非对称 K/V head_dim 内核。',
    createdAt: '2026-12-12T17:45:00.000Z',
    likedBy: ['rope_tang', 'vllm_xu', 'tensor_wu'],
  },
  {
    idKey: 'c047',
    noteKey: 'deepseek-mla-kv-compression',
    authorUsername: 'rope_tang',
    replyToCommentKey: 'c046',
    content: '@cuda_he 非常到位！另一个细节点是张量并行（TP=8）下 `c_kv` 和 `k_r` 只有 1 份，必须在每张卡上复制存储（类似 MQA），不过因为本身就缩小了 56 倍，TP 复制后的单卡 KV 依然比 GQA-8 小一大截。',
    createdAt: '2026-12-12T18:50:00.000Z',
    likedBy: ['cuda_he', 'vllm_xu'],
  },
  {
    idKey: 'c048',
    noteKey: 'deepseek-mla-kv-compression',
    authorUsername: 'vllm_xu',
    replyToCommentKey: 'c047',
    content: '@rope_tang 所以线上部署 DeepSeek-V3 跑大并发 Decode 时，更推荐 Attention 走 **Data Parallel（DP）** 而不是 TP，每张卡独享不同请求的 KV 副本，同时把 MoE 层按 EP=64 铺开，避免无谓复制。',
    createdAt: '2026-12-12T20:10:00.000Z',
    likedBy: ['rope_tang', 'tensor_wu'],
  },
  {
    idKey: 'c049',
    noteKey: 'deepseek-mla-kv-compression',
    authorUsername: 'quant_du',
    replyToCommentKey: null,
    content: '顺便分享个实测：MLA 的 `c_kv` 因为已经经过一次低秩信息压缩，信息密度极高，再对 `c_kv` 激进压到 INT4 掉点比压 GQA 大得多，目前压到 FP8 E4M3 是最稳的平衡点。',
    createdAt: '2026-12-13T10:25:00.000Z',
    likedBy: ['rope_tang', 'vllm_xu'],
  },

  // ---- moe-routing-all-to-all (2026-12-06T13:25:00.000Z, author: tensor_wu) ----
  {
    idKey: 'c050',
    noteKey: 'moe-routing-all-to-all',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: '补充 DeepEP 的低延迟模式：Decode 阶段每个 token 的 All-to-All payload 只有几 KB，走标准 NCCL proxy 线程延迟高达 80–120us；换成 IBGDA 让 GPU warp 直接写 RDMA WQE，延迟能压到 15us 以内。',
    createdAt: '2026-12-06T15:10:00.000Z',
    likedBy: ['tensor_wu', 'vllm_xu'],
  },
  {
    idKey: 'c051',
    noteKey: 'moe-routing-all-to-all',
    authorUsername: 'tensor_wu',
    replyToCommentKey: 'c050',
    content: '@cuda_he 而且训练阶段（Prefill/大 batch）和高并发推理阶段最好切两套内核：大消息量走 NVLink+RDMA 带宽最优转发，小消息低延迟走全直连 IBGDA，一套内核很难通吃两种工况。',
    createdAt: '2026-12-06T16:40:00.000Z',
    likedBy: ['cuda_he'],
  },
  {
    idKey: 'c052',
    noteKey: 'moe-routing-all-to-all',
    authorUsername: 'vllm_xu',
    replyToCommentKey: null,
    content: '推理侧还有个 **EPLB（Expert Parallelism Load Balancer）** 技巧：线上热点专家分布会随业务时段漂移，每隔几分钟按统计负载给最热的 10% 专家在空闲卡上建冗余副本，能把 EP 尾延迟砍掉 30%。',
    createdAt: '2026-12-07T09:55:00.000Z',
    likedBy: ['tensor_wu', 'cuda_he'],
  },

  // ---- cuda-smem-bank-conflict-swizzle (2026-12-01T10:05:00.000Z, author: cuda_he) ----
  {
    idKey: 'c053',
    noteKey: 'cuda-smem-bank-conflict-swizzle',
    authorUsername: 'mlir_shen',
    replyToCommentKey: null,
    content: 'Triton 编译器现在会在 `triton_gpu.shared_encoding` 里自动推导 `vec` / `perPhase` / `maxPhase` 三个 Swizzle 参数，如果发现生成的 SASS 里还有 `LDS` bank conflict，通常是 tile 步长不是 2 的幂导致无法推导 XOR 掩码。',
    createdAt: '2026-12-01T11:45:00.000Z',
    likedBy: ['cuda_he', 'lin_note'],
  },
  {
    idKey: 'c054',
    noteKey: 'cuda-smem-bank-conflict-swizzle',
    authorUsername: 'cuda_he',
    replyToCommentKey: 'c053',
    content: '@mlir_shen 没错，CuTe 的 `Swizzle<B, M, S>` 也一样要求基维度是 2 的幂；像 `head_dim=96` 这种非 2 的幂维度，写内核时最好按 `64 + 32` 拆段或直接 pad 到 `128` 对齐 TMA 128B Swizzle。',
    createdAt: '2026-12-01T13:20:00.000Z',
    likedBy: ['mlir_shen'],
  },
  {
    idKey: 'c055',
    noteKey: 'cuda-smem-bank-conflict-swizzle',
    authorUsername: 'web_su',
    replyToCommentKey: null,
    content: '在 WebGPU WGSL 里写 `var<workgroup>` 分块转置时，这套 XOR Swizzle 同样在 Apple GPU 和 NVIDIA 桌面卡上直接生效，比 `+1` padding 省共享内存还不破坏 `vec4` 对齐！',
    createdAt: '2026-12-02T10:15:00.000Z',
    likedBy: ['cuda_he'],
  },

  // ---- continuous-batching-chunked-prefill (2026-11-26T15:50:00.000Z, author: vllm_xu) ----
  {
    idKey: 'c056',
    noteKey: 'continuous-batching-chunked-prefill',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: null,
    content: 'PD 分离在实际部署时的最大挑战是 KV 传输网络：8 卡 H100 跑 Llama-3-70B，单条 32K 请求的 FP16 KV 高达 10GB，如果没配 400Gbps IB/RoCE RDMA，光跨机传 KV 就会把 TTFT 拖到 300ms 以上。',
    createdAt: '2026-11-26T17:30:00.000Z',
    likedBy: ['vllm_xu', 'tensor_wu'],
  },
  {
    idKey: 'c057',
    noteKey: 'continuous-batching-chunked-prefill',
    authorUsername: 'vllm_xu',
    replyToCommentKey: 'c056',
    content: '@kernel_zhou 没错，所以 Mooncake 和 Nixl 都是按层流水线发送（Layer-wise Streaming Transfer）：第 0 层 Prefill 刚算完就通过 RDMA 异步推给 Decode 节点，不等全部 80 层算完再打包发。',
    createdAt: '2026-11-26T18:45:00.000Z',
    likedBy: ['kernel_zhou'],
  },
  {
    idKey: 'c058',
    noteKey: 'continuous-batching-chunked-prefill',
    authorUsername: 'agent_lu',
    replyToCommentKey: null,
    content: '对 Agent 流量来说，Chunked Prefill 搭配 Prefix Caching 简直是黄金组合——只有新增的几百 token 工具输出需要进 Prefill 预算，基本不会卡住正在解码的其他并发用户。',
    createdAt: '2026-11-27T10:15:00.000Z',
    likedBy: ['vllm_xu'],
  },

  // ---- ebpf-uprobes-p99-latency (2026-11-20T09:40:00.000Z, author: ebpf_fang) ----
  {
    idKey: 'c059',
    noteKey: 'ebpf-uprobes-p99-latency',
    authorUsername: 'sys_han',
    replyToCommentKey: null,
    content: '排查 CFS Quota 限流那个案例太经典了！Linux 5.14+ 可以调大 `cpu.max.burst` 允许容器把前几个周期未用完的配额攒成 burst 池，专门吸收短时 p99 流量尖峰，不用盲目翻倍 limit。',
    createdAt: '2026-11-20T11:20:00.000Z',
    likedBy: ['ebpf_fang', 'kernel_zhou'],
  },
  {
    idKey: 'c060',
    noteKey: 'ebpf-uprobes-p99-latency',
    authorUsername: 'ebpf_fang',
    replyToCommentKey: 'c059',
    content: '@sys_han `cpu.max.burst` 在 cgroup v2 下确实好用，不过注意很多托管 K8s 节点还没把 kubelet 的 `CPUManager` 与 burst 参数透传出来，需要通过 DaemonSet 或自定义 runtime hook 注入。',
    createdAt: '2026-11-20T13:05:00.000Z',
    likedBy: ['sys_han'],
  },
  {
    idKey: 'c061',
    noteKey: 'ebpf-uprobes-p99-latency',
    authorUsername: 'raft_gao',
    replyToCommentKey: null,
    content: '补充一下 Go 服务的栈追踪：如果目标程序带 `-gcflags="all=-l"` 或者保留了 `.gopclntab`，现在 `parca-agent` / `pyroscope` 的 eBPF unwinder 已经能在不挂 `uretprobe` 的前提下以 <1% CPU 持续采 Off-CPU 火焰图。',
    createdAt: '2026-11-21T09:30:00.000Z',
    likedBy: ['ebpf_fang'],
  },

  // ---- io-uring-registered-buffer (2026-11-12T14:15:00.000Z, author: sys_han) ----
  {
    idKey: 'c062',
    noteKey: 'io-uring-registered-buffer',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: null,
    content: '网络密集型场景别忘了 Linux 5.19+ 的 **Provided Buffer Ring (`IORING_REGISTER_PBUF_RING`) + Multishot Recv**：收包前不用为每条空闲连接预先挂一个 4KB buffer，内核有数据到达才从共享环里按需取块，十万长连接内存省 90%。',
    createdAt: '2026-11-12T16:10:00.000Z',
    likedBy: ['sys_han', 'ebpf_fang'],
  },
  {
    idKey: 'c063',
    noteKey: 'io-uring-registered-buffer',
    authorUsername: 'sys_han',
    replyToCommentKey: 'c062',
    content: '@kernel_zhou 非常关键的补充！而且配合 `IORING_RECVSEND_BUNDLE`（6.10+）还能一次 Multishot CQE 连续消费多块 buffer，把突发大包的小碎片合并回传，进一步压低 CQE 处理开销。',
    createdAt: '2026-11-12T17:40:00.000Z',
    likedBy: ['kernel_zhou'],
  },
  {
    idKey: 'c064',
    noteKey: 'io-uring-registered-buffer',
    authorUsername: 'graph_qi',
    replyToCommentKey: null,
    content: '我们在 DiskANN SSD 检索里把 `pread` 线程池换成 `io_uring` + `FIXED_FILE` + `SINGLE_ISSUER` 后，单核 4KB 并发 Beam Search 的 p99 从 9.4ms 压到了 4.1ms，效果立竿见影。',
    createdAt: '2026-11-13T10:20:00.000Z',
    likedBy: ['sys_han', 'raft_gao'],
  },

  // ---- hnsw-recall-qps-pareto (2026-11-05T11:00:00.000Z, author: graph_qi) ----
  {
    idKey: 'c065',
    noteKey: 'hnsw-recall-qps-pareto',
    authorUsername: 'ada_chen',
    replyToCommentKey: null,
    content: '启发式选边（Algorithm 4）在几何上非常接近相对邻域图（RNG, Relative Neighborhood Graph）的剪枝准则，它保证了在凸区域内贪心搜索不会陷入局部极小值，这也是 HNSW 比单纯 k-NN 图召回高一大截的数学根源。',
    createdAt: '2026-11-05T13:15:00.000Z',
    likedBy: ['graph_qi'],
  },
  {
    idKey: 'c066',
    noteKey: 'hnsw-recall-qps-pareto',
    authorUsername: 'graph_qi',
    replyToCommentKey: 'c065',
    content: '@ada_chen 对！不过纯 RNG 条件在极高维（1536d）空间会过于严苛导致出度不足，所以实践里一定要打开 `keepPrunedConnections=true`，把被剪掉但距离较近的边回填到 `M` 条，否则容易出现局部断链。',
    createdAt: '2026-11-05T15:00:00.000Z',
    likedBy: ['ada_chen'],
  },
  {
    idKey: 'c067',
    noteKey: 'hnsw-recall-qps-pareto',
    authorUsername: 'quant_du',
    replyToCommentKey: null,
    content: '如果内存吃紧，现在很流行 **Binary Quantization (BQ) / RaBitQ + Rerank**：1536 维向量压到 192 字节，用一条 `VPOPCNTDQ` 算汉明距离粗排 Top-100，再从 SSD/内存取原向量精排，内存砍 32x 的同时 Recall@10 还能保住 96%+。',
    createdAt: '2026-11-06T09:45:00.000Z',
    likedBy: ['graph_qi', 'ada_chen'],
  },

  // ---- lsm-tree-compaction-wa (2026-10-28T16:30:00.000Z, author: raft_gao) ----
  {
    idKey: 'c068',
    noteKey: 'lsm-tree-compaction-wa',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: null,
    content: 'RocksDB 线上还有个常被忽略的写抖动源：L0 文件数触发 `level0_slowdown_writes_trigger`（默认 20）时突然限速！通常把 `max_background_jobs` 配足，再开启 `level_compaction_dynamic_level_bytes=true`，写毛刺能平顺很多。',
    createdAt: '2026-10-28T18:15:00.000Z',
    likedBy: ['raft_gao', 'sys_han'],
  },
  {
    idKey: 'c069',
    noteKey: 'lsm-tree-compaction-wa',
    authorUsername: 'raft_gao',
    replyToCommentKey: 'c068',
    content: '@kernel_zhou 绝对同意！`level_compaction_dynamic_level_bytes` 强烈建议无脑开，它按最底层实际大小反推上层目标阈值，不仅把空间放大稳在 `1.11x`，还避免了小库时期数据挤在 L1/L2 导致的无效合并。',
    createdAt: '2026-10-28T19:30:00.000Z',
    likedBy: ['kernel_zhou'],
  },
  {
    idKey: 'c070',
    noteKey: 'lsm-tree-compaction-wa',
    authorUsername: 'ebpf_fang',
    replyToCommentKey: null,
    content: '用 `iostat -x` 监控真实写放大时，把底层 NVMe 写入扇区数除以应用 WAL 逻辑写入字节数，经常能抓出因 `target_file_size_base` 过小导致的元数据与索引块重复重写。',
    createdAt: '2026-10-29T10:00:00.000Z',
    likedBy: ['raft_gao'],
  },

  // ---- tool-use-agent-fsm-idempotency (2026-12-27T08:45:00.000Z, author: agent_lu) ----
  {
    idKey: 'c071',
    noteKey: 'tool-use-agent-fsm-idempotency',
    authorUsername: 'raft_gao',
    replyToCommentKey: null,
    content: '幂等键里混入 `step_seq` 有个边界值得斟酌：如果模型在 step 5 调工具超时，运行时回滚重试进了 step 6 发出语义完全相同的写请求，`step_seq` 变了就会导致幂等键不命中，建议改用语义去重键或给逻辑动作分配不变的 `action_id`。',
    createdAt: '2026-12-27T10:20:00.000Z',
    likedBy: ['agent_lu', 'web_su', 'sys_han'],
  },
  {
    idKey: 'c072',
    noteKey: 'tool-use-agent-fsm-idempotency',
    authorUsername: 'agent_lu',
    replyToCommentKey: 'c071',
    content: '@raft_gao 抓得太准了！同一步网络重试复用 `step_seq` 没问题，但跨步重试需要把 `step_seq` 换成逻辑意图 ID（或者在工具侧按 `(run_id, tool, canonical_args)` 做滑动窗口去重），我回头补进状态机规范里。',
    createdAt: '2026-12-27T11:35:00.000Z',
    likedBy: ['raft_gao'],
  },
  {
    idKey: 'c073',
    noteKey: 'tool-use-agent-fsm-idempotency',
    authorUsername: 'web_su',
    replyToCommentKey: 'c072',
    content: '@agent_lu 对 `EXTERNAL_COMMIT` 的人工审批挂起，前端交互上最稳的是给每条审批卡片绑定 `checkpoint_version` 乐观锁，防止用户在两个浏览器标签页里重复点批准导致两次提交。',
    createdAt: '2026-12-27T14:10:00.000Z',
    likedBy: ['agent_lu', 'raft_gao'],
  },
  {
    idKey: 'c074',
    noteKey: 'tool-use-agent-fsm-idempotency',
    authorUsername: 'vllm_xu',
    replyToCommentKey: null,
    content: '三层上下文压缩里要注意一点：千万不要原地改写已经进过 Prefix Cache 的历史消息！一旦改了前面某轮 tool result 的文本，整条 KV-Cache 就会从修改点之后全部失效。更划算的做法是攒满阈值后做一次整段 compaction 重置前缀。',
    createdAt: '2026-12-28T09:15:00.000Z',
    likedBy: ['agent_lu', 'tensor_wu'],
  },

  // ---- fp8-blockwise-scaling-training (2026-10-22T10:15:00.000Z, author: quant_du) ----
  {
    idKey: 'c075',
    noteKey: 'fp8-blockwise-scaling-training',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: 'Hopper FP8 WGMMA 14-bit 尾数累加器这个坑太隐蔽了！早期我们在 `K=8192` 的矩阵乘上怎么对都和 cuBLAS BF16 差 1.8%，最后写了个微基准测 `1.0 + 2^-15` 才抓到硬件内部截断，改成每 4 个 K-tile 提到 CUDA Core 做一次 `FFMA` 后误差瞬间归零。',
    createdAt: '2026-10-22T12:40:00.000Z',
    likedBy: ['quant_du', 'tensor_wu', 'mlir_shen'],
  },
  {
    idKey: 'c076',
    noteKey: 'fp8-blockwise-scaling-training',
    authorUsername: 'quant_du',
    replyToCommentKey: 'c075',
    content: '@cuda_he 对，这也是 DeepGEMM 开源内核能用不到 300 行 JIT CUDA 跑出比通用 cuBLASLt 更高精度和性能的秘诀之一——精确把控 promotion 频率，同时把 scaling factor 乘算藏进 Tensor Core 发射间隙里。',
    createdAt: '2026-10-22T14:15:00.000Z',
    likedBy: ['cuda_he'],
  },
  {
    idKey: 'c077',
    noteKey: 'fp8-blockwise-scaling-training',
    authorUsername: 'lin_note',
    replyToCommentKey: null,
    content: '补充一下 `torchao` 的 `Float8LinearConfig`：现在原生支持 `ScalingGranularity.AXISWISE` 搭配 `torch.compile`，可以自动把量化缩放算子融合进上一个激活层，单卡复现 FP8 训练成本低了很多。',
    createdAt: '2026-10-23T11:05:00.000Z',
    likedBy: ['quant_du'],
  },

  // ---- triton-fused-rmsnorm-kernel (2026-12-29T18:30:00.000Z, author: mlir_shen) ----
  {
    idKey: 'c078',
    noteKey: 'triton-fused-rmsnorm-kernel',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: '反向传播别忘了把 `rstd` 按行存下来（仅 `B*S` 个 FP32 标量，几乎零显存开销），不然 backward 里还要重新扫一遍 `h` 算方差；另外 `dW` 的跨行归约用两阶段 partial sum 比直接 `tl.atomic_add` 快 3 倍以上。',
    createdAt: '2026-12-29T19:50:00.000Z',
    likedBy: ['mlir_shen', 'lin_note'],
  },
  {
    idKey: 'c079',
    noteKey: 'triton-fused-rmsnorm-kernel',
    authorUsername: 'mlir_shen',
    replyToCommentKey: 'c078',
    content: '@cuda_he 确实！我们实测 `B*S=8192` 时所有 Program 争抢同一块 `dW` 做 `atomic_add` 会在 L2 cache 产生严重写串行，先按 SM 数量（如 128 块）写临时 partial buffer 再启一个极小的归约 kernel 最稳。',
    createdAt: '2026-12-29T21:10:00.000Z',
    likedBy: ['cuda_he'],
  },
  {
    idKey: 'c080',
    noteKey: 'triton-fused-rmsnorm-kernel',
    authorUsername: 'lin_note',
    replyToCommentKey: null,
    content: '如果是纯标准结构，PyTorch 2.5+ 的 `torch.compile` 已经能自动把 `Add + RMSNorm` 融成一个 Triton kernel，不过手写版的优势是可以顺带原地写回残差 `X` 省一块显存分配。',
    createdAt: '2026-12-30T09:20:00.000Z',
    likedBy: ['mlir_shen'],
  },

  // ---- webgpu-compute-shader-matmul (2026-12-26T14:00:00.000Z, author: web_su) ----
  {
    idKey: 'c081',
    noteKey: 'webgpu-compute-shader-matmul',
    authorUsername: 'cuda_he',
    replyToCommentKey: null,
    content: '浏览器端 decode（`M=1` GEMV）其实比大矩阵乘更关键：每个 workgroup 负责输出 4 行，128 线程沿 `K` 维并行读量化权重 + `subgroupAdd` 归约，在 M3 Pro 上能把 3B Q4 模型推到 55+ tok/s。',
    createdAt: '2026-12-26T16:15:00.000Z',
    likedBy: ['web_su', 'quant_du'],
  },
  {
    idKey: 'c082',
    noteKey: 'webgpu-compute-shader-matmul',
    authorUsername: 'web_su',
    replyToCommentKey: 'c081',
    content: '@cuda_he 说到点子上了！不过 Chrome 里 `subgroups` 特性在部分旧版 Windows D3D12 驱动上还没全量放开，工程上必须检查 `adapter.features.has("subgroups")` 并在不支持时回退到 `workgroup` 共享内存树形归约。',
    createdAt: '2026-12-26T17:40:00.000Z',
    likedBy: ['cuda_he'],
  },
  {
    idKey: 'c083',
    noteKey: 'webgpu-compute-shader-matmul',
    authorUsername: 'quant_du',
    replyToCommentKey: null,
    content: '在 WGSL 里把 8 个 4-bit 权重打包进 `u32` 时，推荐按交错位序排列（类似于 Marlin 的 bit-interleave），这样反量化只需两次位掩码加一次乘法就能直接还原出 `vec4<f16>`，省掉 6 条移位指令。',
    createdAt: '2026-12-27T11:00:00.000Z',
    likedBy: ['web_su'],
  },

  // ---- kv-cache-int4-group-quant (2026-12-23T19:20:00.000Z, author: quant_du) ----
  {
    idKey: 'c084',
    noteKey: 'kv-cache-int4-group-quant',
    authorUsername: 'vllm_xu',
    replyToCommentKey: null,
    content: '把 KIVI 接入 PagedAttention 时有个天然契合点：只要令 Residual Buffer 长度 `R` 等于或者整除物理块大小 `block_size=32`，每填满一个物理块就地把它压成 4-bit 紧凑块，完全不需要额外的跨块拼接逻辑。',
    createdAt: '2026-12-24T09:30:00.000Z',
    likedBy: ['quant_du', 'rope_tang'],
  },
  {
    idKey: 'c085',
    noteKey: 'kv-cache-int4-group-quant',
    authorUsername: 'quant_du',
    replyToCommentKey: 'c084',
    content: '@vllm_xu 非常巧妙！而且块满后再量化还能顺便复用同一块内存池，写个单独的 in-place quantize block kernel 就搞定了，不用维护两套块表。',
    createdAt: '2026-12-24T11:10:00.000Z',
    likedBy: ['vllm_xu'],
  },

  // ---- mcp-tool-schema-context-budget (2026-12-19T12:10:00.000Z, author: agent_lu) ----
  {
    idKey: 'c086',
    noteKey: 'mcp-tool-schema-context-budget',
    authorUsername: 'web_su',
    replyToCommentKey: null,
    content: '按字母序冻结 Tier-0 工具目录这点很细节——我们之前因为从 Map 迭代顺序随插件热加载漂移，导致每半小时 Prefix Cache 整体雪崩一次，固定排序后直接稳住了。',
    createdAt: '2026-12-19T14:30:00.000Z',
    likedBy: ['agent_lu'],
  },
  {
    idKey: 'c087',
    noteKey: 'mcp-tool-schema-context-budget',
    authorUsername: 'agent_lu',
    replyToCommentKey: 'c086',
    content: '@web_su 没错，把「静态前缀（System + 排序后的轻量工具目录）」与「动态注入（按需拉取的完整 Schema 放在最新 tool response 里）」严格分层，是兼顾低 Token 成本和高缓存命中率的唯一正解。',
    createdAt: '2026-12-19T16:00:00.000Z',
    likedBy: ['web_su'],
  },

  // ---- pytorch-fsdp2-dtensor-comm (2026-12-16T09:50:00.000Z, author: tensor_wu) ----
  {
    idKey: 'c088',
    noteKey: 'pytorch-fsdp2-dtensor-comm',
    authorUsername: 'lin_note',
    replyToCommentKey: null,
    content: '补充一个 `torch.distributed.checkpoint`（DCP）的爽点：FSDP2 保存的 DTensor checkpoint 支持弹性重切分（Resharding），8 卡训完直接 4 卡或 16 卡无缝续训，再也不用写离线脚本拼 `FlatParameter`。',
    createdAt: '2026-12-16T12:10:00.000Z',
    likedBy: ['tensor_wu'],
  },
  {
    idKey: 'c089',
    noteKey: 'pytorch-fsdp2-dtensor-comm',
    authorUsername: 'tensor_wu',
    replyToCommentKey: 'c088',
    content: '@lin_note 而且 DCP 支持异步后台落盘（`async_save`），把 DTensor 先拷到 CPU pinned memory 再后台写对象存储，千卡集群一次存盘卡顿从 45 秒压到了 1.8 秒。',
    createdAt: '2026-12-16T14:05:00.000Z',
    likedBy: ['lin_note'],
  },

  // ---- virtual-list-masonry-resize (2026-12-13T20:15:00.000Z, author: web_su) ----
  {
    idKey: 'c090',
    noteKey: 'virtual-list-masonry-resize',
    authorUsername: 'ada_chen',
    replyToCommentKey: null,
    content: '单列有序区间二分查窗口时，如果支持动态列数切换（比如窗口从 4 列缩到 2 列），记得记录当前视口最顶部的「锚点卡片 ID + 相对偏移」，重排完立刻把滚动条对齐回锚点，用户视角才不会飞走。',
    createdAt: '2026-12-14T09:40:00.000Z',
    likedBy: ['web_su'],
  },
  {
    idKey: 'c091',
    noteKey: 'virtual-list-masonry-resize',
    authorUsername: 'web_su',
    replyToCommentKey: 'c090',
    content: '@ada_chen Scroll Anchoring 是瀑布流 resize 的灵魂细节！我一般取 `scrollY + 80` 处命中第一张卡片做锚点，列宽变化后保持它在视口里的相对 Y 坐标不变。',
    createdAt: '2026-12-14T11:25:00.000Z',
    likedBy: ['ada_chen'],
  },

  // ---- linux-cfs-eevdf-scheduler (2026-12-10T10:30:00.000Z, author: ebpf_fang) ----
  {
    idKey: 'c092',
    noteKey: 'linux-cfs-eevdf-scheduler',
    authorUsername: 'sys_han',
    replyToCommentKey: null,
    content: 'Linux 6.12 还正式合并了 `sched_ext`（SCX），可以用 eBPF 直接编写并热替换自定义调度器；不过对绝大多数通用微服务来说，默认 EEVDF 已经足够扎实，不建议轻易手写调度策略。',
    createdAt: '2026-12-10T13:15:00.000Z',
    likedBy: ['ebpf_fang', 'kernel_zhou'],
  },
  {
    idKey: 'c093',
    noteKey: 'linux-cfs-eevdf-scheduler',
    authorUsername: 'ebpf_fang',
    replyToCommentKey: 'c092',
    content: '@sys_han 同意，EEVDF 把原来 CFS 那堆 `sched_latency` / `sched_min_granularity` 参数砍成单一清晰的 `base_slice_ns`，运维心智负担小太多了。',
    createdAt: '2026-12-10T15:00:00.000Z',
    likedBy: ['sys_han'],
  },

  // ---- zero-copy-ring-buffer-cpp (2026-12-04T15:00:00.000Z, author: sys_han) ----
  {
    idKey: 'c094',
    noteKey: 'zero-copy-ring-buffer-cpp',
    authorUsername: 'ebpf_fang',
    replyToCommentKey: null,
    content: '在 Intel 现代 CPU 上要注意硬件 L2 Spatial Prefetcher 会成对预取相邻两条 64B Cache Line，极致延迟场景里甚至需要用 `alignas(128)` 隔离 `head_` 和 `tail_` 才能完全消灭隐性伪共享。',
    createdAt: '2026-12-04T17:20:00.000Z',
    likedBy: ['sys_han'],
  },
  {
    idKey: 'c095',
    noteKey: 'zero-copy-ring-buffer-cpp',
    authorUsername: 'sys_han',
    replyToCommentKey: 'c094',
    content: '@ebpf_fang 精准！这也是为什么 Apple Silicon M 系列（128B 缓存行）和开启 Adjacent Cache Line Prefetch 的 Xeon 平台上，高性能库（比如 Folly `ProducerConsumerQueue`）都直接按 128 字节对齐热原子变量。',
    createdAt: '2026-12-04T18:45:00.000Z',
    likedBy: ['ebpf_fang'],
  },

  // ---- awq-salient-weight-channels (2026-11-29T11:45:00.000Z, author: quant_du) ----
  {
    idKey: 'c096',
    noteKey: 'awq-salient-weight-channels',
    authorUsername: 'vllm_xu',
    replyToCommentKey: null,
    content: '实测 AWQ + Marlin kernel 在 batch <= 16 时比 FP16 快 2.6x 左右；但一旦并发推到 batch >= 64 进入 Compute-Bound，INT4 实时反量化到 FP16 的指令开销会追上来，大并发场景直接上 FP8 W8A8 更稳。',
    createdAt: '2026-11-29T14:10:00.000Z',
    likedBy: ['quant_du', 'cuda_he'],
  },
  {
    idKey: 'c097',
    noteKey: 'awq-salient-weight-channels',
    authorUsername: 'quant_du',
    replyToCommentKey: 'c096',
    content: '@vllm_xu 非常准确的 Roofline 判断！W4A16 本质是显存带宽压缩方案（救小 batch Decode），而大 batch Prefill 或高并发吞吐优先 W8A8（FP8 或 SmoothQuant INT8）吃 2x Tensor Core 算力。',
    createdAt: '2026-11-29T16:00:00.000Z',
    likedBy: ['vllm_xu'],
  },

  // ---- sliding-window-sink-attention (2026-11-01T14:40:00.000Z, author: rope_tang) ----
  {
    idKey: 'c098',
    noteKey: 'sliding-window-sink-attention',
    authorUsername: 'tensor_wu',
    replyToCommentKey: null,
    content: '注意 StreamingLLM 的局限：它保证的是「无限生成不崩溃且语言流畅」，并不是「记住 10 万 token 之前的细节」——被踢出窗口的中间历史确实永久丢失了，做长文档精确检索还是得靠完整上下文或检索增强。',
    createdAt: '2026-11-01T17:05:00.000Z',
    likedBy: ['rope_tang'],
  },
  {
    idKey: 'c099',
    noteKey: 'sliding-window-sink-attention',
    authorUsername: 'rope_tang',
    replyToCommentKey: 'c098',
    content: '@tensor_wu 对，这也是后来 H2O / SnapKV 结合「Sink + 局部窗口 + 高累积注意力分数重型 token」做稀疏淘汰的原因，在显存受限时尽量保住关键历史事实。',
    createdAt: '2026-11-01T18:30:00.000Z',
    likedBy: ['tensor_wu'],
  },

  // ---- cuda-shfl-down-sync-mask (2026-12-30T08:15:00.000Z, author: cuda_he) ----
  {
    idKey: 'c100',
    noteKey: 'cuda-shfl-down-sync-mask',
    authorUsername: 'mlir_shen',
    replyToCommentKey: null,
    content: '补充一个 `nvcc` 调试利器：跑 `compute-sanitizer --tool synccheck ./a.out` 能直接抓出 Volta+ 架构上错误的 Warp Sync Mask 和发散同步死锁，比线上随机 hang 省一周时间。',
    createdAt: '2026-12-30T10:05:00.000Z',
    likedBy: ['cuda_he'],
  },
  {
    idKey: 'c101',
    noteKey: 'cuda-shfl-down-sync-mask',
    authorUsername: 'cuda_he',
    replyToCommentKey: 'c100',
    content: '@mlir_shen `compute-sanitizer --tool synccheck` 必须进 CI！很多在旧卡上凑巧不 hang 的 `0xffffffff` 写法，一换 Hopper 立刻被 `synccheck` 标红。',
    createdAt: '2026-12-30T10:45:00.000Z',
    likedBy: ['mlir_shen'],
  },

  // ---- vllm-chunked-prefill-tuning (2026-12-29T09:40:00.000Z, author: vllm_xu) ----
  {
    idKey: 'c102',
    noteKey: 'vllm-chunked-prefill-tuning',
    authorUsername: 'kernel_zhou',
    replyToCommentKey: null,
    content: '踩过一模一样的坑！我们把 `--max-num-batched-tokens` 从 512 调到 4096 后，Llama-3-70B 4xH100 节点的总输出吞吐立刻涨回 22%，同时 p99 ITL 还稳在 42ms 以内。',
    createdAt: '2026-12-29T12:15:00.000Z',
    likedBy: ['vllm_xu'],
  },

  // ---- perf-c2c-false-sharing (2026-12-21T14:50:00.000Z, author: ebpf_fang) ----
  {
    idKey: 'c103',
    noteKey: 'perf-c2c-false-sharing',
    authorUsername: 'sys_han',
    replyToCommentKey: null,
    content: '在云虚拟机里如果 PMU 没透传 PEBS 事件，`perf c2c` 会报不支持；遇到这种环境退一步用 `perf stat -e cache-misses,L1-dcache-load-misses` 配合单线程 vs 多线程线性度对比也能快速交叉验证。',
    createdAt: '2026-12-21T17:20:00.000Z',
    likedBy: ['ebpf_fang'],
  },

  // ---- pytorch-cuda-allocator-expandable (2026-12-09T18:15:00.000Z, author: lin_note) ----
  {
    idKey: 'c104',
    noteKey: 'pytorch-cuda-allocator-expandable',
    authorUsername: 'tensor_wu',
    replyToCommentKey: null,
    content: '亲测有效！长短混合 SFT 数据集上开 `expandable_segments:True` 后，70B LoRA 微调在 80G 卡上再也没出现过 reserved 15GB 却 OOM 的玄学崩溃。',
    createdAt: '2026-12-09T20:10:00.000Z',
    likedBy: ['lin_note', 'quant_du'],
  },
];

export const SEED_NOTIFICATIONS = [
  // ---- 14 aggregated note_like notifications (unique on recipient+note+type) ----
  { recipientUsername: 'tensor_wu', type: 'note_like', actorUsername: 'cuda_he', actorCount: 12, noteKey: 'orig:1', commentKey: null, isRead: 1, createdAt: '2026-10-06T09:00:00.000Z', updatedAt: '2026-12-28T10:00:00.000Z' },
  { recipientUsername: 'tensor_wu', type: 'note_like', actorUsername: 'vllm_xu', actorCount: 9, noteKey: 'moe-routing-all-to-all', commentKey: null, isRead: 0, createdAt: '2026-12-07T10:00:00.000Z', updatedAt: '2026-12-30T14:20:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'note_like', actorUsername: 'vllm_xu', actorCount: 8, noteKey: 'orig:2', commentKey: null, isRead: 1, createdAt: '2026-10-19T12:00:00.000Z', updatedAt: '2026-12-26T09:30:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'note_like', actorUsername: 'ebpf_fang', actorCount: 5, noteKey: 'epoll-et-starvation-pitfall', commentKey: null, isRead: 0, createdAt: '2026-12-25T08:00:00.000Z', updatedAt: '2026-12-29T16:40:00.000Z' },
  { recipientUsername: 'ada_chen', type: 'note_like', actorUsername: 'graph_qi', actorCount: 6, noteKey: 'orig:4', commentKey: null, isRead: 1, createdAt: '2026-11-17T10:00:00.000Z', updatedAt: '2026-12-22T11:10:00.000Z' },
  { recipientUsername: 'lin_note', type: 'note_like', actorUsername: 'mlir_shen', actorCount: 7, noteKey: 'orig:5', commentKey: null, isRead: 0, createdAt: '2026-12-09T11:00:00.000Z', updatedAt: '2026-12-29T20:15:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'note_like', actorUsername: 'tensor_wu', actorCount: 19, noteKey: 'flashattention-3-tma', commentKey: null, isRead: 0, createdAt: '2026-12-30T12:00:00.000Z', updatedAt: '2026-12-30T19:45:00.000Z' },
  { recipientUsername: 'vllm_xu', type: 'note_like', actorUsername: 'agent_lu', actorCount: 15, noteKey: 'pagedattention-cow-prefix', commentKey: null, isRead: 0, createdAt: '2026-12-28T16:00:00.000Z', updatedAt: '2026-12-30T11:10:00.000Z' },
  { recipientUsername: 'rope_tang', type: 'note_like', actorUsername: 'quant_du', actorCount: 17, noteKey: 'deepseek-mla-kv-compression', commentKey: null, isRead: 1, createdAt: '2026-12-13T09:00:00.000Z', updatedAt: '2026-12-29T15:20:00.000Z' },
  { recipientUsername: 'raft_gao', type: 'note_like', actorUsername: 'sys_han', actorCount: 11, noteKey: 'raft-log-compaction-snapshot', commentKey: null, isRead: 0, createdAt: '2026-12-22T12:00:00.000Z', updatedAt: '2026-12-29T09:50:00.000Z' },
  { recipientUsername: 'mlir_shen', type: 'note_like', actorUsername: 'cuda_he', actorCount: 10, noteKey: 'mlir-linalg-to-gpu', commentKey: null, isRead: 0, createdAt: '2026-12-25T13:00:00.000Z', updatedAt: '2026-12-30T08:30:00.000Z' },
  { recipientUsername: 'agent_lu', type: 'note_like', actorUsername: 'web_su', actorCount: 13, noteKey: 'tool-use-agent-fsm-idempotency', commentKey: null, isRead: 0, createdAt: '2026-12-27T11:00:00.000Z', updatedAt: '2026-12-30T12:15:00.000Z' },
  { recipientUsername: 'ebpf_fang', type: 'note_like', actorUsername: 'kernel_zhou', actorCount: 8, noteKey: 'ebpf-uprobes-p99-latency', commentKey: null, isRead: 1, createdAt: '2026-11-21T09:00:00.000Z', updatedAt: '2026-12-27T14:00:00.000Z' },
  { recipientUsername: 'quant_du', type: 'note_like', actorUsername: 'cuda_he', actorCount: 9, noteKey: 'fp8-blockwise-scaling-training', commentKey: null, isRead: 1, createdAt: '2026-10-23T10:00:00.000Z', updatedAt: '2026-12-24T18:30:00.000Z' },

  // ---- 12 note_bookmark notifications (matching SEED_BOOKMARKS, unique on recipient+note+actor+type) ----
  { recipientUsername: 'cuda_he', type: 'note_bookmark', actorUsername: 'tensor_wu', actorCount: 1, noteKey: 'flashattention-3-tma', commentKey: null, isRead: 0, createdAt: '2026-12-30T13:05:00.000Z', updatedAt: '2026-12-30T13:05:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'note_bookmark', actorUsername: 'mlir_shen', actorCount: 1, noteKey: 'flashattention-3-tma', commentKey: null, isRead: 0, createdAt: '2026-12-30T14:15:00.000Z', updatedAt: '2026-12-30T14:15:00.000Z' },
  { recipientUsername: 'vllm_xu', type: 'note_bookmark', actorUsername: 'tensor_wu', actorCount: 1, noteKey: 'pagedattention-cow-prefix', commentKey: null, isRead: 0, createdAt: '2026-12-28T17:40:00.000Z', updatedAt: '2026-12-28T17:40:00.000Z' },
  { recipientUsername: 'vllm_xu', type: 'note_bookmark', actorUsername: 'agent_lu', actorCount: 1, noteKey: 'pagedattention-cow-prefix', commentKey: null, isRead: 1, createdAt: '2026-12-28T18:20:00.000Z', updatedAt: '2026-12-28T18:20:00.000Z' },
  { recipientUsername: 'tensor_wu', type: 'note_bookmark', actorUsername: 'rope_tang', actorCount: 1, noteKey: 'orig:1', commentKey: null, isRead: 1, createdAt: '2026-10-06T10:15:00.000Z', updatedAt: '2026-10-06T10:15:00.000Z' },
  { recipientUsername: 'tensor_wu', type: 'note_bookmark', actorUsername: 'cuda_he', actorCount: 1, noteKey: 'moe-routing-all-to-all', commentKey: null, isRead: 0, createdAt: '2026-12-07T11:30:00.000Z', updatedAt: '2026-12-07T11:30:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'note_bookmark', actorUsername: 'vllm_xu', actorCount: 1, noteKey: 'orig:2', commentKey: null, isRead: 1, createdAt: '2026-10-19T14:20:00.000Z', updatedAt: '2026-10-19T14:20:00.000Z' },
  { recipientUsername: 'lin_note', type: 'note_bookmark', actorUsername: 'mlir_shen', actorCount: 1, noteKey: 'orig:5', commentKey: null, isRead: 1, createdAt: '2026-12-09T12:10:00.000Z', updatedAt: '2026-12-09T12:10:00.000Z' },
  { recipientUsername: 'rope_tang', type: 'note_bookmark', actorUsername: 'tensor_wu', actorCount: 1, noteKey: 'deepseek-mla-kv-compression', commentKey: null, isRead: 0, createdAt: '2026-12-13T15:00:00.000Z', updatedAt: '2026-12-13T15:00:00.000Z' },
  { recipientUsername: 'mlir_shen', type: 'note_bookmark', actorUsername: 'lin_note', actorCount: 1, noteKey: 'mlir-linalg-to-gpu', commentKey: null, isRead: 0, createdAt: '2026-12-25T15:10:00.000Z', updatedAt: '2026-12-25T15:10:00.000Z' },
  { recipientUsername: 'raft_gao', type: 'note_bookmark', actorUsername: 'kernel_zhou', actorCount: 1, noteKey: 'raft-log-compaction-snapshot', commentKey: null, isRead: 1, createdAt: '2026-12-23T09:10:00.000Z', updatedAt: '2026-12-23T09:10:00.000Z' },
  { recipientUsername: 'agent_lu', type: 'note_bookmark', actorUsername: 'web_su', actorCount: 1, noteKey: 'tool-use-agent-fsm-idempotency', commentKey: null, isRead: 0, createdAt: '2026-12-27T15:30:00.000Z', updatedAt: '2026-12-27T15:30:00.000Z' },

  // ---- 14 comment notifications (matching top-level SEED_COMMENTS) ----
  { recipientUsername: 'tensor_wu', type: 'comment', actorUsername: 'rope_tang', actorCount: 1, noteKey: 'orig:1', commentKey: 'c001', isRead: 1, createdAt: '2026-10-05T11:20:00.000Z', updatedAt: '2026-10-05T11:20:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'comment', actorUsername: 'vllm_xu', actorCount: 1, noteKey: 'orig:2', commentKey: 'c005', isRead: 1, createdAt: '2026-10-18T16:10:00.000Z', updatedAt: '2026-10-18T16:10:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'comment', actorUsername: 'ebpf_fang', actorCount: 1, noteKey: 'orig:3', commentKey: 'c009', isRead: 1, createdAt: '2026-11-02T13:45:00.000Z', updatedAt: '2026-11-02T13:45:00.000Z' },
  { recipientUsername: 'ada_chen', type: 'comment', actorUsername: 'graph_qi', actorCount: 1, noteKey: 'orig:4', commentKey: 'c012', isRead: 1, createdAt: '2026-11-16T10:05:00.000Z', updatedAt: '2026-11-16T10:05:00.000Z' },
  { recipientUsername: 'lin_note', type: 'comment', actorUsername: 'mlir_shen', actorCount: 1, noteKey: 'orig:5', commentKey: 'c015', isRead: 1, createdAt: '2026-12-08T18:20:00.000Z', updatedAt: '2026-12-08T18:20:00.000Z' },
  { recipientUsername: 'tensor_wu', type: 'comment', actorUsername: 'cuda_he', actorCount: 1, noteKey: 'orig:6', commentKey: 'c018', isRead: 0, createdAt: '2026-12-20T11:50:00.000Z', updatedAt: '2026-12-20T11:50:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'comment', actorUsername: 'mlir_shen', actorCount: 1, noteKey: 'flashattention-3-tma', commentKey: 'c021', isRead: 0, createdAt: '2026-12-30T12:45:00.000Z', updatedAt: '2026-12-30T12:45:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'comment', actorUsername: 'vllm_xu', actorCount: 1, noteKey: 'flashattention-3-tma', commentKey: 'c025', isRead: 0, createdAt: '2026-12-30T18:10:00.000Z', updatedAt: '2026-12-30T18:10:00.000Z' },
  { recipientUsername: 'vllm_xu', type: 'comment', actorUsername: 'agent_lu', actorCount: 1, noteKey: 'pagedattention-cow-prefix', commentKey: 'c026', isRead: 0, createdAt: '2026-12-28T16:30:00.000Z', updatedAt: '2026-12-28T16:30:00.000Z' },
  { recipientUsername: 'mlir_shen', type: 'comment', actorUsername: 'lin_note', actorCount: 1, noteKey: 'mlir-linalg-to-gpu', commentKey: 'c030', isRead: 1, createdAt: '2026-12-25T12:20:00.000Z', updatedAt: '2026-12-25T12:20:00.000Z' },
  { recipientUsername: 'raft_gao', type: 'comment', actorUsername: 'sys_han', actorCount: 1, noteKey: 'raft-log-compaction-snapshot', commentKey: 'c034', isRead: 1, createdAt: '2026-12-22T11:30:00.000Z', updatedAt: '2026-12-22T11:30:00.000Z' },
  { recipientUsername: 'agent_lu', type: 'comment', actorUsername: 'raft_gao', actorCount: 1, noteKey: 'tool-use-agent-fsm-idempotency', commentKey: 'c071', isRead: 0, createdAt: '2026-12-27T10:20:00.000Z', updatedAt: '2026-12-27T10:20:00.000Z' },
  { recipientUsername: 'web_su', type: 'comment', actorUsername: 'cuda_he', actorCount: 1, noteKey: 'webgpu-compute-shader-matmul', commentKey: 'c081', isRead: 0, createdAt: '2026-12-26T16:15:00.000Z', updatedAt: '2026-12-26T16:15:00.000Z' },
  { recipientUsername: 'lin_note', type: 'comment', actorUsername: 'tensor_wu', actorCount: 1, noteKey: 'pytorch-cuda-allocator-expandable', commentKey: 'c104', isRead: 0, createdAt: '2026-12-09T20:10:00.000Z', updatedAt: '2026-12-09T20:10:00.000Z' },

  // ---- 12 reply notifications (matching nested reply SEED_COMMENTS, incl 3rd-level) ----
  { recipientUsername: 'rope_tang', type: 'reply', actorUsername: 'tensor_wu', actorCount: 1, noteKey: 'orig:1', commentKey: 'c002', isRead: 1, createdAt: '2026-10-05T12:05:00.000Z', updatedAt: '2026-10-05T12:05:00.000Z' },
  { recipientUsername: 'tensor_wu', type: 'reply', actorUsername: 'cuda_he', actorCount: 1, noteKey: 'orig:1', commentKey: 'c003', isRead: 1, createdAt: '2026-10-05T14:40:00.000Z', updatedAt: '2026-10-05T14:40:00.000Z' },
  { recipientUsername: 'quant_du', type: 'reply', actorUsername: 'kernel_zhou', actorCount: 1, noteKey: 'orig:2', commentKey: 'c007', isRead: 1, createdAt: '2026-10-18T19:00:00.000Z', updatedAt: '2026-10-18T19:00:00.000Z' },
  { recipientUsername: 'mlir_shen', type: 'reply', actorUsername: 'lin_note', actorCount: 1, noteKey: 'orig:5', commentKey: 'c016', isRead: 1, createdAt: '2026-12-08T19:05:00.000Z', updatedAt: '2026-12-08T19:05:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'reply', actorUsername: 'quant_du', actorCount: 1, noteKey: 'flashattention-3-tma', commentKey: 'c023', isRead: 0, createdAt: '2026-12-30T14:50:00.000Z', updatedAt: '2026-12-30T14:50:00.000Z' },
  { recipientUsername: 'quant_du', type: 'reply', actorUsername: 'cuda_he', actorCount: 1, noteKey: 'flashattention-3-tma', commentKey: 'c024', isRead: 0, createdAt: '2026-12-30T15:40:00.000Z', updatedAt: '2026-12-30T15:40:00.000Z' },
  { recipientUsername: 'vllm_xu', type: 'reply', actorUsername: 'agent_lu', actorCount: 1, noteKey: 'pagedattention-cow-prefix', commentKey: 'c028', isRead: 0, createdAt: '2026-12-28T18:05:00.000Z', updatedAt: '2026-12-28T18:05:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'reply', actorUsername: 'mlir_shen', actorCount: 1, noteKey: 'mlir-linalg-to-gpu', commentKey: 'c033', isRead: 1, createdAt: '2026-12-25T17:45:00.000Z', updatedAt: '2026-12-25T17:45:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'reply', actorUsername: 'raft_gao', actorCount: 1, noteKey: 'raft-log-compaction-snapshot', commentKey: 'c037', isRead: 0, createdAt: '2026-12-22T16:20:00.000Z', updatedAt: '2026-12-22T16:20:00.000Z' },
  { recipientUsername: 'rope_tang', type: 'reply', actorUsername: 'vllm_xu', actorCount: 1, noteKey: 'rope-yarn-extrapolation', commentKey: 'c040', isRead: 0, createdAt: '2026-12-18T19:30:00.000Z', updatedAt: '2026-12-18T19:30:00.000Z' },
  { recipientUsername: 'agent_lu', type: 'reply', actorUsername: 'web_su', actorCount: 1, noteKey: 'tool-use-agent-fsm-idempotency', commentKey: 'c073', isRead: 0, createdAt: '2026-12-27T14:10:00.000Z', updatedAt: '2026-12-27T14:10:00.000Z' },
  { recipientUsername: 'ada_chen', type: 'reply', actorUsername: 'web_su', actorCount: 1, noteKey: 'virtual-list-masonry-resize', commentKey: 'c091', isRead: 0, createdAt: '2026-12-14T11:25:00.000Z', updatedAt: '2026-12-14T11:25:00.000Z' },

  // ---- 10 follow notifications (matching SEED_FOLLOWS, unique on recipient+actor+type) ----
  { recipientUsername: 'tensor_wu', type: 'follow', actorUsername: 'cuda_he', actorCount: 1, noteKey: null, commentKey: null, isRead: 0, createdAt: '2026-12-29T10:15:00.000Z', updatedAt: '2026-12-29T10:15:00.000Z' },
  { recipientUsername: 'tensor_wu', type: 'follow', actorUsername: 'rope_tang', actorCount: 1, noteKey: null, commentKey: null, isRead: 1, createdAt: '2026-12-14T08:30:00.000Z', updatedAt: '2026-12-14T08:30:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'follow', actorUsername: 'ebpf_fang', actorCount: 1, noteKey: null, commentKey: null, isRead: 0, createdAt: '2026-12-26T11:45:00.000Z', updatedAt: '2026-12-26T11:45:00.000Z' },
  { recipientUsername: 'kernel_zhou', type: 'follow', actorUsername: 'raft_gao', actorCount: 1, noteKey: null, commentKey: null, isRead: 1, createdAt: '2026-12-20T09:10:00.000Z', updatedAt: '2026-12-20T09:10:00.000Z' },
  { recipientUsername: 'ada_chen', type: 'follow', actorUsername: 'graph_qi', actorCount: 1, noteKey: null, commentKey: null, isRead: 0, createdAt: '2026-12-23T14:20:00.000Z', updatedAt: '2026-12-23T14:20:00.000Z' },
  { recipientUsername: 'lin_note', type: 'follow', actorUsername: 'mlir_shen', actorCount: 1, noteKey: null, commentKey: null, isRead: 0, createdAt: '2026-12-27T09:50:00.000Z', updatedAt: '2026-12-27T09:50:00.000Z' },
  { recipientUsername: 'cuda_he', type: 'follow', actorUsername: 'vllm_xu', actorCount: 1, noteKey: null, commentKey: null, isRead: 0, createdAt: '2026-12-30T09:00:00.000Z', updatedAt: '2026-12-30T09:00:00.000Z' },
  { recipientUsername: 'vllm_xu', type: 'follow', actorUsername: 'agent_lu', actorCount: 1, noteKey: null, commentKey: null, isRead: 1, createdAt: '2026-12-24T13:15:00.000Z', updatedAt: '2026-12-24T13:15:00.000Z' },
  { recipientUsername: 'graph_qi', type: 'follow', actorUsername: 'ada_chen', actorCount: 1, noteKey: null, commentKey: null, isRead: 1, createdAt: '2026-11-28T16:40:00.000Z', updatedAt: '2026-11-28T16:40:00.000Z' },
  { recipientUsername: 'sys_han', type: 'follow', actorUsername: 'kernel_zhou', actorCount: 1, noteKey: null, commentKey: null, isRead: 1, createdAt: '2026-11-18T11:05:00.000Z', updatedAt: '2026-11-18T11:05:00.000Z' },
];

// ============================================================================
// Wave 2 Demo Catalog (10 notes: 2 Threads + 3 Quote Notes + 2 Synthesis Notes)
// Appended idempotently without modifying ORIGINAL_SEED_NOTES or COMMUNITY_SEED_NOTES
// ============================================================================
export const WAVE2_SEED_NOTES = [
  // ---- Flagship 3-part Thread (vllm_xu) ----
  {
    slug: 'wave2-transformer-infer-part-1',
    title: 'Transformer 推理优化长线程（1/3）：Prefill 与 Decode 的算力与带宽临界点',
    authorUsername: 'vllm_xu',
    tags: ['LLM', 'GPU', 'Systems'],
    likeCount: 34,
    createdAt: '2026-12-30T10:00:00.000Z',
    threadKey: 'thread-transformer-inference-opt',
    threadPosition: 1,
    content: `在工程里做 LLM 推理优化，第一件事不是盲目改 Kernel，而是先用 Roofline 把 **Prefill（Compute-Bound）** 和 **Decode（Memory-Bandwidth-Bound）** 拆开算账。基础公式与 KV 显存推导可先对照 [[1]] 和 [[2]]。

## 1. 算术强度（Arithmetic Intensity）的硬件临界线

以 H100 SXM（FP16 Tensor Core 峰值约 $989\\text{ TFLOPS}$，HBM3 带宽约 $3.35\\text{ TB/s}$）为例，硬件拐点（Ridge Point）约为：

$$
I_{\\text{ridge}} = \\frac{989\\times 10^{12}}{3.35\\times 10^{12}} \\approx 295\\text{ FLOPs/Byte}
$$

- **Prefill 阶段**：一次并行处理 $B \\times S$ 个 token，矩阵乘 $W \\in \\mathbb{R}^{d \\times d}$ 的权重只需搬运一次，算术强度约为 $2BS$ 级别，很快超过 $I_{\\text{ridge}}$，核心瓶颈是 Tensor Core 利用率与 FlashAttention 流水线。
- **Decode 阶段**：每步每个请求仅生成 1 个 token，Linear 层相当于 GEMV；在 batch size $B=1$ 时算术强度接近 $1\\text{ FLOP/Byte}$（FP16 权重每 2 字节做 2 次 MAC），哪怕把批大小拉到 $B=64$，依然远低于 $295$，完全受制于 HBM3 带宽。

## 2. 生产观测的最小诊断清单

\`\`\`python
# 估算单卡 Decode 理论上限 (tokens/s)
def decode_bandwidth_ceiling(weight_gb: float, kv_gb: float, hbm_bw_gb_s: float, batch_size: int) -> float:
    bytes_per_step = (weight_gb + kv_gb)  # GB
    step_time_s = bytes_per_step / hbm_bw_gb_s
    return batch_size / step_time_s
\`\`\`

| 阶段 | 主导瓶颈 | 有效杠杆 | 无效折腾 |
| --- | --- | --- | --- |
| Prefill | 算力 + Attention IO | Chunked Prefill / FA3 / FP8 GEMM | 盲目缩小 batch |
| Decode | HBM 带宽 + KV 读取 | GQA / KV 量化 / 增大有效 Batch | 只做小幅算子融合 |

下一篇我们将顺着 [[2]] 的显存账本，拆解 KV-Cache 量化与 PagedAttention 碎片治理如何直接抬高 Decode 有效并发。`,
  },
  {
    slug: 'wave2-transformer-infer-part-2',
    title: 'Transformer 推理优化长线程（2/3）：KV-Cache 量化与 PagedAttention 碎片治理',
    authorUsername: 'vllm_xu',
    tags: ['LLM', 'Quantization', 'Systems'],
    likeCount: 31,
    createdAt: '2026-12-30T12:00:00.000Z',
    threadKey: 'thread-transformer-inference-opt',
    threadPosition: 2,
    content: `承接上一篇 [[Transformer 推理优化长线程（1/3）：Prefill 与 Decode 的算力与带宽临界点]]，Decode 阶段想把算术强度推向 Ridge Point，唯一的硬前提是 **单卡能塞下足够大的并发 Batch**。而真正卡住并发上限的，往往不是模型权重，而是 [[2]] 里拆解过的 KV-Cache 显存与分配碎片。

## 1. 为什么传统连续分配会浪费 60%+ 显存

按最大长度 \`max_model_len\` 预分配连续显存，会同时引入三类损耗：

1. **内部碎片**：实际生成长度服从长尾分布，短请求白占大段尾部空间；
2. **预留碎片**：为未来 token 预留的槽位在请求未结束前不可复借；
3. **外部碎片**：不同长度请求频繁进出导致空闲块无法拼成连续区间。

PagedAttention 把 KV 切分为固定 \`block_size=16\` 的物理页，并通过逻辑块表映射，将浪费压缩到每条序列平均半个 Block（< 4%），同时允许共享系统提示词前缀（参考 [[PagedAttention 块表设计与 Copy-on-Write 前缀共享实现拆解]]）。

## 2. KV-Cache FP8 / INT4 量化的精度护栏

- **Key 按 Channel 量化，Value 按 Token 量化**：Key 存在显著通道离群值（Outlier Channels），按 token 量化会导致注意力打分漂移；Value 则更敏感于局部语义 token 尖峰。
- **残差窗口（Residual Window）**：保留最近 $R=32$ 或 $64$ 个 token 为 FP16，既避开每步动态重算 scale，又把长文 Needle-in-a-Haystack 精度掉点控制在 0.5% 以内。

\`\`\`text
Block Table (block_size=16)
  Logical [0, 1, 2] -> Physical [42, 17, 88] (FP8 E4M3 KV + per-head scale)
  Residual Tail     -> Physical [91]         (FP16, len < 32)
\`\`\`

下一篇将继续讨论：当显存水位稳住后，如何用投机解码与 Continuous Batching 把 GPU 空泡压到极致。`,
  },
  {
    slug: 'wave2-transformer-infer-part-3',
    title: 'Transformer 推理优化长线程（3/3）：投机解码与 Continuous Batching 联合调度',
    authorUsername: 'vllm_xu',
    tags: ['LLM', 'Systems', 'GPU'],
    likeCount: 29,
    createdAt: '2026-12-30T14:00:00.000Z',
    threadKey: 'thread-transformer-inference-opt',
    threadPosition: 3,
    content: `在 [[Transformer 推理优化长线程（2/3）：KV-Cache 量化与 PagedAttention 碎片治理]] 解决“能放多少请求”之后，本篇是系列的收官篇：解决 **低并发低延迟** 与 **高并发高吞吐** 之间的调度冲突。

## 1. 投机解码（Speculative Decoding）的本质是“用多余算力换带宽”

当在线流量处于低峰（例如并发 $B \\le 8$）时，Decode 阶段有大量空闲 Tensor Core。投机解码用轻量 Draft 模型（或 Eagle / Medusa 头）一次猜测 $K$ 个 token，再交由 Target 模型一次前向并行验证：

- 目标模型验证 $K+1$ 个 token 时，**权重依然只从 HBM 读一次**；
- 只要平均接受长度 $\\tau > 1 + c_{\\text{draft}}$，单请求的 TPOT（Time Per Output Token）就能获得 $1.8\\times \\sim 2.6\\times$ 无损加速；
- 但当并发打满接近算力饱和区时，必须动态降级 $K \\to 0$，否则验证分支会挤占正常请求的算力预算。

## 2. Chunked Prefill + Continuous Batching 的预算闭环

把长 Prompt 切成固定 token 预算（例如 \`max_num_batched_tokens = 2048\`）的 Chunk，与当前 Decode 队列混批执行：

1. **隔离长尾阻塞**：不再出现一条 32K Prefill 把同卡所有 Decode 卡住 800ms 的“队头阻塞”；
2. **动态调度水位**：根据运行队列长度动态开关投机步长 $K$；
3. **显存抢占退避**：KV 使用率超过 92% 时优先 recompute 短前缀请求，而非整批 swap 到 Host 内存造成 PCIe 抖动。

至此，三条线索（算术强度 -> KV 空间治理 -> 混批与投机调度）构成完整的单机推理优化闭环。`,
  },

  // ---- 2-part Systems Thread (raft_gao) ----
  {
    slug: 'wave2-raft-pitfalls-part-1',
    title: 'Raft 生产排障长线程（1/2）：Lease Read 时钟漂移与线性一致性边界',
    authorUsername: 'raft_gao',
    tags: ['Systems', 'Distributed'],
    likeCount: 24,
    createdAt: '2026-12-30T15:30:00.000Z',
    threadKey: 'thread-raft-production-pitfalls',
    threadPosition: 1,
    content: `很多团队在 Raft 集群上线后，为了压低读延迟，会把 \`ReadIndex\` 升级成 \`Lease Read\`（租约读）——省略一轮心跳 quorum 确认。但如果没把时钟边界和网络事件循环算清楚，就会在灰度压测中偶发 **陈旧读（Stale Read）**。选举稳定性前提可先看 [[Raft 生产必开 Pre-Vote：防止孤立节点 Term 暴涨打断健康 Leader]]。

## 1. 为什么单靠 NTP 救不了 Lease Read

Lease Read 的安全不等式依赖单调时钟上界漂移率 $\\epsilon$：

$$
\\text{lease\\_duration} < \\frac{\\text{election\\_timeout}}{1 + \\epsilon}
$$

问题在于虚拟机热迁移、宿主机 CPU 过载或 GC STW 会让进程出现秒级停顿——此时本地 \`CLOCK_MONOTONIC\` 刚走完，远端多数派其实早已完成新一轮选主。

## 2. 事件循环阻塞与网络队列积压

在结合 [[3]] 的 \`epoll\` 网络层实现心跳调度时，如果把日志刷盘或大包序列化放在同一个 I/O 线程里，心跳回包会被误判延迟：

- **必须用独立 monotonic 计时点**：在发包前（而非收到多数派回包后）记录 \`lease_start\`；
- **把 \`CLOCK_MONOTONIC_RAW\` 与最大漂移因子显式写进配置**；
- **读路径降级开关**：一旦检测到最近 3 个心跳周期 RTT P99 超过 \`election_timeout / 4\`，自动回退到 \`ReadIndex\`。

下一篇我们继续拆解另一个高频故障源：大快照传输与磁盘 \`fsync\` 抢占导致的假死选主。`,
  },
  {
    slug: 'wave2-raft-pitfalls-part-2',
    title: 'Raft 生产排障长线程（2/2）：InstallSnapshot 尾延迟与磁盘 fsync 隔离',
    authorUsername: 'raft_gao',
    tags: ['Systems', 'Distributed', 'Linux'],
    likeCount: 22,
    createdAt: '2026-12-30T16:30:00.000Z',
    threadKey: 'thread-raft-production-pitfalls',
    threadPosition: 2,
    content: `接上一篇 [[Raft 生产排障长线程（1/2）：Lease Read 时钟漂移与线性一致性边界]]。线上最容易把健康集群拖入连锁切主的，往往不是网络彻底断开，而是 **Follower 追赶日志触发 \`InstallSnapshot\` 时打爆磁盘与网卡**（协议边界详见 [[Raft 日志压实（Log Compaction）与 InstallSnapshot RPC 边界处理]]）。

## 1. 一次大快照如何把 Leader 的 P99 拖垮

当落后节点触发全量快照同步时，常见连锁反应是：

1. Leader 从本地 NVMe 顺序读出数 GB 快照文件，污染 OS Page Cache；
2. 快照流以全速打满千兆/万兆网卡，挤占心跳包与 \`AppendEntries\`；
3. Follower 落盘快照并调用 \`fsync\` 时，内核脏页回写阻塞了同一块盘上的 Raft WAL 追加，导致 Follower 误以为心跳超时而发起新一轮选举。

## 2. 生产可用的四条隔离红线

| 维度 | 具体配置 | 目标 |
| --- | --- | --- |
| 磁盘 I/O | 快照读写使用 \`O_DIRECT\` + 限速 100MB/s | 不污染 WAL Page Cache |
| 网络带宽 | Snapshot 流走独立连接池并设令牌桶上限 | 保底心跳与 AppendEntries 延迟 |
| 线程模型 | 快照构建/应用与 Raft 状态机线程完全解耦 | 避免阻塞 \`Ready\` 处理循环 |
| 调度保障 | WAL 写线程配置更高 I/O 优先级（搭配 [[Linux 6.6 从 CFS 切换到 EEVDF：虚拟截止时间如何救活交互任务尾延迟]] 思路） | 压住 fsync 尾部毛刺 |

把心跳通道、WAL 落盘与快照流在资源层彻底隔离，Raft 集群的 P99 才能真正稳在毫秒级。`,
  },

  // ---- 3 Technical Quote Notes ----
  {
    slug: 'wave2-quote-attention-benchmark',
    title: '引用复盘：从标准自注意力推导到 Hopper FP8 在线 Softmax 误差预算',
    authorUsername: 'tensor_wu',
    tags: ['LLM', 'Papers', 'GPU'],
    likeCount: 27,
    createdAt: '2026-12-30T18:00:00.000Z',
    quoteNoteKey: 'orig:1',
    content: `重新回看我之前写的 [[1]]，标准公式里一句轻描淡写的 $\\text{softmax}(QK^T/\\sqrt{d_k})V$，到了 Hopper FP8 硬件上其实藏着最棘手的数值稳定性账本。

## 为什么直接上 FP8 E4M3 会炸长上下文精度

结合 [[FlashAttention-3 分块内存层级与 Hopper TMA/WGMMA 异步流水线]] 的实测，FP8 E4M3 只有 3 位尾数，当 $Q, K$ 中出现局部尖峰通道时，单纯按张量做单一缩放（per-tensor scaling）会导致大量小注意力权重下溢成 0。

- **Block Quantization + Incoherent Processing**：对 $Q, K$ 在 tile 粒度做随机正交旋转（Hadamard 变换）打散离群值，再量化到 FP8，能把 RMSE 从 ` + '`0.018`' + ` 压到 ` + '`0.006`' + `；
- **在线 Softmax 的累加器必须留在 FP32**：每次 rescale 统计量 $(m_i, l_i)$ 如果降到 BF16，在 64K 序列上会出现明显困惑度漂移；
- **结论**：标准自注意力推导给出的是代数等价性，而生产级注意力算子比拼的是 **有限字长下的误差分配策略**。`,
  },
  {
    slug: 'wave2-quote-kv-cache-budget',
    title: '引用补充：H100 上 GQA + INT4 KV-Cache 的实际带宽利用率拆解',
    authorUsername: 'cuda_he',
    tags: ['LLM', 'GPU', 'Quantization'],
    likeCount: 25,
    createdAt: '2026-12-30T19:00:00.000Z',
    quoteNoteKey: 'orig:2',
    content: `在 [[2]] 的显存容量公式之外，补一组我们在 H100 SXM 上用 Nsight Compute 实测的 **Decode 阶段真实 HBM3 有效带宽利用率** 数据。

## 容量减半不等于速度翻倍

很多方案把 KV 从 FP16 压到 INT4（参考 [[KV-Cache K 按 Channel、V 按 Token 量化：KIVI 论文的工程落地]]），理论读取字节数降为 $1/4$，但实测端到端 Decode 往往只有 $1.7\\times \\sim 2.2\\times$ 提速，核心损耗来自三处：

1. **反量化指令开销**：如果解包 4-bit + 乘 scale 没和 Warp 内点积完全交错隐藏，ALU 会反客为主；
2. **非对齐访存与短序列开销**：当 \`seq_len < 1024\` 且 batch 较小时，权重读取仍占大头，KV 压缩收益会被稀释；
3. **Group Scale 元数据放大**：\`group_size=32\` 时 FP16 scale+zero 带来约 12.5% 额外带宽。

| 配置（Llama-3-70B, GQA 8 KV-Heads, 16K ctx, B=32） | KV 显存 | 实测 HBM 有效利用率 | Decode 吞吐相对倍率 |
| --- | --- | --- | --- |
| FP16 KV Baseline | 160 GB (需 4 卡 TP) | 78% | 1.00x |
| FP8 E4M3 KV | 80 GB | 74% | 1.48x |
| INT4 KIVI (g=64, R=32) | 46 GB | 66% | 1.94x |

做 Kernel 选型时，务必同时看 **显存水位** 和 **Nsight DRAM Throughput**，别只看理论压缩比。`,
  },
  {
    slug: 'wave2-quote-flashattention3-agent',
    title: '引用实战：多轮 Agent 长上下文场景下 FlashAttention-3 Prefill 收益实测',
    authorUsername: 'agent_lu',
    tags: ['LLM', 'AI Agents', 'GPU'],
    likeCount: 23,
    createdAt: '2026-12-30T20:00:00.000Z',
    quoteNoteKey: 'flashattention-3-tma',
    content: `把 @cuda_he 的底层拆解搬到我们线上多轮代码 Agent 链路里压测了一周，结论很直接：**在工具调用轨迹超过 16K tokens 的场景下，FA3 搭配 Prefix Caching 能把首字延迟（TTFT）砍掉一半以上**。

## 真实 Agent 请求的分布特征

不同于单轮问答，多轮 Agent 具备两个极端特征：
- **前缀高度重合**：System Prompt + 工具 Schema + 前 $k-1$ 轮对话完全复用，配合 [[PagedAttention 块表设计与 Copy-on-Write 前缀共享实现拆解]] 命中率可达 78%~86%；
- **增量 Prefill 突发**：一次代码仓检索或长日志返回往往一次性注入 4K~12K 新 token，此时刚好落入 [[Transformer 推理优化长线程（1/3）：Prefill 与 Decode 的算力与带宽临界点]] 所说的 Compute-Bound 区间。

## 压测对比（H100 80GB, 24K 上下文，增量 4K）

- FlashAttention-2 (BF16)：Prefill TTFT P95 = **412 ms**
- FlashAttention-3 (BF16 + TMA 异步流水)：Prefill TTFT P95 = **278 ms**（-32.5%）
- FlashAttention-3 (FP8 + Prefix Cache 命中 80%)：增量 TTFT P95 = **116 ms**

对交互式 Coding Agent 而言，把每步思考前的等待从 400ms 压到 120ms 左右，用户体感差距非常明显。`,
  },

  // ---- 2 Bidirectional-Linked Synthesis Notes ----
  {
    slug: 'wave2-synth-attention-kv-map',
    title: 'LLM 长上下文注意力与 KV-Cache 演进知识图谱',
    authorUsername: 'rope_tang',
    tags: ['LLM', 'Papers'],
    likeCount: 33,
    createdAt: '2026-12-30T21:00:00.000Z',
    content: `把社区里关于长上下文注意力机制与 KV-Cache 压缩的核心笔记串成一张可跳转的知识地图，方便按“算法推导 -> 架构压缩 -> 硬件落盘”三条主线系统复习。

## 1. 数学基础与显存瓶颈
- 起点仍是 [[1]]：从 $O(N^2)$ 注意力矩阵到缩放点积的方差稳定；
- 显存瓶颈账本看 [[note-2]]：GQA 如何把 KV Head 数量从 64 压到 8，以及 PagedAttention 解决碎片问题；
- 架构侧的下一步是低秩潜在投影，见 [[DeepSeek MLA（Multi-Head Latent Attention）低秩 KV 压缩推导]]，通过矩阵吸收把解码阶段的 KV 缓存压到单潜在向量 $c_t^{KV}$。

## 2. 系统与量化协同
- 推理长线程第二篇 [[Transformer 推理优化长线程（2/3）：KV-Cache 量化与 PagedAttention 碎片治理]] 讲清了残差窗口与分块页表的配合；
- 至于这些算法改动最终如何通过编译器与融合算子落到 GPU 上，可与 @mlir_shen 的全景图对照阅读：[[编译栈与推理引擎协同：从 TorchDynamo 到 GPU Kernel 融合全景]]。

## 3. 选型速查表

| 优化方向 | 代表机制 | 显存降幅 | 是否需重训模型 |
| --- | --- | --- | --- |
| 注意力头共享 | GQA / MQA | 4x ~ 8x | 是（或 uptraining） |
| 低秩潜在压缩 | DeepSeek MLA | 10x+ | 是 |
| 后训练量化 | FP8 / KIVI INT4 | 2x ~ 4x | 否 |
| 页式内存治理 | PagedAttention | 消除 60% 碎片 | 否 |`,
  },
  {
    slug: 'wave2-synth-compiler-inference-map',
    title: '编译栈与推理引擎协同：从 TorchDynamo 到 GPU Kernel 融合全景',
    authorUsername: 'mlir_shen',
    tags: ['Systems', 'Compilers', 'LLM'],
    likeCount: 30,
    createdAt: '2026-12-30T22:00:00.000Z',
    content: `前端写完注意力与调度算法后，真正决定线上延迟上限的，往往是 **图捕获 -> 算子融合 -> CUDA Graph 发射** 这一段编译器流水线。本篇与 @rope_tang 的 [[LLM 长上下文注意力与 KV-Cache 演进知识图谱]] 互为上下游对照。

## 1. 从 Python 动态图到静态计算图
- 入口机制可回看 [[5]]：TorchDynamo 借助 PEP 523 Frame Evaluation 拦截字节码生成 FX Graph，再交由 Inductor 生成 Triton Kernel；
- 当模型结构涉及 [[1]] 中的标准自注意力与 [[note-2]] 的 paged KV 索引时，最大的痛点是 **动态 Shape 与变长序列** 导致的频繁 Recompile。

## 2. 推理引擎中的三层融合边界
1. **Pointwise / Epilogue 融合**：把 RMSNorm、RoPE、Residual Add 与量化 Scale 写回合并到一次 HBM 读写；
2. **自定义注意力内核**：Prefill 走 FlashAttention-3，Decode 走 Paged FlashDecoding，绕开通用编译器的局部次优排布；
3. **调度与发射解耦**：配合 [[Transformer 推理优化长线程（3/3）：投机解码与 Continuous Batching 联合调度]]，按离散 batch bucket（1, 2, 4, 8, 16, 32, 64）预捕获 CUDA Graph，把 Host 端 Python 发射开销从 2.5ms 压到 80us 以下。

把算法层的 KV 压缩和系统层的编译调度放在同一张图里审视，很多看似矛盾的指标就会立刻对齐。`,
  },
];

export const SEED_DM_CONVERSATIONS = [
  {
    key: 'dm-fa3-fp8-kv',
    participants: ['tensor_wu', 'vllm_xu'],
    topic: 'FlashAttention-3 WGMMA warp specialization + FP8 KV-Cache calibration',
    messages: [
      {
        senderUsername: 'tensor_wu',
        recipientUsername: 'vllm_xu',
        createdAt: '2026-12-30T14:12:00.000Z',
        readAt: '2026-12-30T14:18:00.000Z',
        body: '你们在 Hopper 上切 FlashAttention-3 的 WGMMA warp specialization 时，producer/consumer warp group 是按 1+2 还是 1+3 拆的？我在 32k prefill 上看 TMA async load 基本已经把 HBM 延迟藏住了。',
      },
      {
        senderUsername: 'vllm_xu',
        recipientUsername: 'tensor_wu',
        createdAt: '2026-12-30T14:25:00.000Z',
        readAt: '2026-12-30T14:31:00.000Z',
        body: '线上 32k batch=4 跑的 1 producer + 2 consumer，配 ping-pong softmax overlap，TTFT 直接降了 31%。不过最近接入 FP8 E4M3 KV-Cache 后，per-tensor static scale 在长程检索的 outlier channel 上还是有明显掉点。',
      },
      {
        senderUsername: 'tensor_wu',
        recipientUsername: 'vllm_xu',
        createdAt: '2026-12-30T14:40:00.000Z',
        readAt: '2026-12-30T14:46:00.000Z',
        body: '建议对 K 切到 per-head + 128-token block dynamic scale，把 RoPE 之后的通道幅度统计吸收进 calibration set；consumer warp 在 mbar.try_wait 之后顺手把 block scale 载入寄存器，实测几乎零额外开销。',
      },
      {
        senderUsername: 'vllm_xu',
        recipientUsername: 'tensor_wu',
        createdAt: '2026-12-30T16:05:00.000Z',
        readAt: '2026-12-30T16:12:00.000Z',
        body: '刚按这个方案跑完 200 条 ShareGPT + LongBench 校准，per-head block-128 scale 把 PPL 漂移从 +0.18 压到 +0.02 以内，Decode 阶段 KV HBM 带宽占用也降了 46%。',
      },
      {
        senderUsername: 'vllm_xu',
        recipientUsername: 'tensor_wu',
        createdAt: '2026-12-31T09:15:00.000Z',
        readAt: null,
        body: '我把 FP8 KV-Cache calibration 脚本和 Nsight Compute 的 sm__pipe_tensor_cycles_active 对比数据整理好了，你有空帮我复核一下 block_size=16 下 PagedAttention 的 TMA descriptor 对齐吗？',
      },
    ],
  },
  {
    key: 'dm-epoll-iouring-trace',
    participants: ['kernel_zhou', 'ebpf_fang'],
    topic: 'epoll EPOLLET tail latency vs io_uring registered buffers kernel trace',
    messages: [
      {
        senderUsername: 'kernel_zhou',
        recipientUsername: 'ebpf_fang',
        createdAt: '2026-12-30T11:20:00.000Z',
        readAt: '2026-12-30T11:26:00.000Z',
        body: '这周压测网关 64k 长连接，epoll EPOLLET 在 180k QPS 下 P999 从 1.8ms 抖到 14ms，怀疑是单次 read() drain 饥饿叠了 ep_poll_callback 的锁争用。',
      },
      {
        senderUsername: 'ebpf_fang',
        recipientUsername: 'kernel_zhou',
        createdAt: '2026-12-30T11:42:00.000Z',
        readAt: '2026-12-30T11:45:00.000Z',
        body: '我刚用 bpftrace 挂了 kprobe:ep_poll_callback 和 tracepoint:sched:sched_wakeup，火焰图里 22% 采样确实卡在 ep->wq.lock，另外软中断跨 NUMA 唤醒也拉长了尾延迟。',
      },
      {
        senderUsername: 'ebpf_fang',
        recipientUsername: 'kernel_zhou',
        createdAt: '2026-12-30T11:55:00.000Z',
        readAt: '2026-12-30T12:03:00.000Z',
        body: '同机切到 io_uring + IORING_SETUP_SQPOLL + IORING_REGISTER_BUFFERS（配合 multishot recv），把每包 syscall 和重复页锁定拿掉之后，P999 稳定压回了 2.1ms。',
      },
      {
        senderUsername: 'kernel_zhou',
        recipientUsername: 'ebpf_fang',
        createdAt: '2026-12-31T08:30:00.000Z',
        readAt: null,
        body: '收到，今晚我在测试机按这套 IORING_REGISTER_BUFFERS 固定缓冲池配置跑一轮 4k/64k 混合负载，跑完把 perf sched latency 和 eBPF 延迟直方图发你对照。',
      },
    ],
  },
  {
    key: 'dm-triton-inductor-swizzle',
    participants: ['cuda_he', 'lin_note'],
    topic: 'Triton fused RMSNorm vs TorchInductor PTX SMEM bank conflict swizzle',
    messages: [
      {
        senderUsername: 'lin_note',
        recipientUsername: 'cuda_he',
        createdAt: '2026-12-30T18:10:00.000Z',
        readAt: '2026-12-30T18:19:00.000Z',
        body: '昨天反汇编了 TorchInductor 生成的 fused RMSNorm + Residual Add PTX，hidden_size=4096 时单线程寄存器飙到 72 个，SM occupancy 直接掉到了 50% 以下。',
      },
      {
        senderUsername: 'cuda_he',
        recipientUsername: 'lin_note',
        createdAt: '2026-12-30T18:34:00.000Z',
        readAt: '2026-12-30T18:40:00.000Z',
        body: '看了你贴的 SASS，Inductor 对 bfloat16 归约块默认按线性 stride 写 SMEM，32-bank 在 ld.shared.b128 阶段触发了 4-way bank conflict；补上 smem_addr ^= (row & 0x7) << 4 的 XOR swizzle 就能消掉。',
      },
      {
        senderUsername: 'lin_note',
        recipientUsername: 'cuda_he',
        createdAt: '2026-12-30T19:15:00.000Z',
        readAt: '2026-12-30T19:22:00.000Z',
        body: '手写 Triton 版加了 tl.load(..., cache_modifier=".cg") 和显式 num_warps=8，H100 有效带宽从 1.82 TB/s 拉到 2.68 TB/s，比默认 Inductor 产物快了 1.38x。',
      },
      {
        senderUsername: 'cuda_he',
        recipientUsername: 'lin_note',
        createdAt: '2026-12-31T10:05:00.000Z',
        readAt: null,
        body: '漂亮，可以再补一版 warp_shuffle 两级归约省掉一半 __syncthreads() 的 PTX diff，回头把 ncu 里的 l1tex__data_bank_conflicts_pipe_lsu_mem_shared 指标一起放进你那篇编译栈笔记。',
      },
    ],
  },
];

export const WAVE4_SEED_NOTES = [
  {
    slug: 'wave4-flagship-tech-handbook',
    title: 'BlackNote 旗舰技术手册：Transformer 推理管线、RoPE 数学推导与系统基准',
    authorUsername: 'tensor_wu',
    tags: ['LLM', 'Transformer', 'Systems', 'CUDA', 'Papers'],
    likeCount: 118,
    createdAt: '2026-12-31T09:00:00.000Z',
    content: [
      '把 70B 级别大语言模型在长上下文（32K–128K）场景下稳定推上生产环境，核心从来不只是换一张更快的 GPU，而是把注意力算子、KV-Cache 显存布局与连续批处理调度做成一条端到端可控的推理管线。在中小集群预算下，通过 FP8 KV-Cache 与前缀复用，单卡成本约 $100 / 周（对比 $200 方案），即可支撑高吞吐在线服务。',
      '',
      '## 1. 主流推理加速方案系统基准对比',
      '',
      '下表汇总了 H100 SXM5 80GB（单机 8 卡、Llama-3-70B、32K 上下文）上的实测吞吐、显存压缩比与访存复杂度：',
      '',
      '| 优化方案 | Prefill / Decode 吞吐 | KV-Cache 显存节省 | 访存复杂度 |',
      '|:---|:---:|---:|---:|',
      '| FlashAttention-3 (FP8 Hopper) | 1.92x Prefill | 0%（权重无损） | $O(N^2 d / M)$ |',
      '| PagedAttention + Prefix Cache | 1.45x Decode | 62% 碎片回收 | $O(N d)$ |',
      '| DeepSeek MLA 低秩联合压缩 | 1.78x Decode | 93% 潜在压缩 | $O(N d_c)$ |',
      '| Speculative Decoding (Eagle-2) | 2.35x Decode | 0%（额外草稿头） | $O(k N d)$ |',
      '',
      '## 2. 注意力机制与 RoPE 频率数学推导',
      '',
      '标准缩放点积注意力在序列长度 $n$ 与隐藏维度 $d$ 下具有 $O(n^2 d)$ 的计算复杂度，反向传播梯度 $\\nabla_{\\theta} \\mathcal{L}$ 通过归一化后的注意力权重矩阵逐层回传：',
      '',
      '$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$',
      '',
      '旋转位置编码（RoPE）将绝对位置 $m$ 编码为复平面上的二维旋转矩阵，使 $q_m^T k_n$ 仅依赖相对位置偏移 $m - n$。其第 $i$ 组通道的角频率与加权聚合形式定义如下：',
      '',
      '$$\\theta_i = 10000^{-\\frac{2i}{d}}, \\quad \\sum_{i=1}^{d/2} \\alpha_i \\cdot \\mathbf{x}_i$$',
      '',
      '在长文本外推（YaRN / NTK-Aware Scaling）中，只需对低频维度平滑缩放 $\\theta_i$，无需重新从零预训练即可把有效窗口从 8K 扩展至 128K。',
      '',
      '## 3. 端到端推理数据流与调度时序',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Tokenizer] --> B[Prefill Engine]',
      '  B --> C[KV BlockManager]',
      '  C --> D[Decode Loop]',
      '  D --> E[Detokenizer]',
      '```',
      '',
      '多请求并发进入连续批处理（Continuous Batching）调度器后，Prefill 与 Decode 阶段通过块表按需分配物理显存页，并在每个 step 动态回收已完成序列的块槽位：',
      '',
      '```mermaid',
      'sequenceDiagram',
      '  participant Client',
      '  participant Sched as Scheduler',
      '  participant KV as KVManager',
      '  participant GPU',
      '  Client->>Sched: Submit prompt (32K tokens)',
      '  Sched->>KV: Allocate paged KV blocks',
      '  KV-->>Sched: Return physical block table',
      '  Sched->>GPU: Launch Prefill + FlashAttention-3',
      '  GPU-->>Sched: Emit first token logits',
      '  Sched-->>Client: Stream SSE token chunk',
      '```',
      '',
      '## 4. H100 推理上线工程清单',
      '',
      '- [x] 完成 FlashAttention-3 Hopper TMA 异步拷贝管线与 FP8 E4M3 量化校准',
      '- [x] 启用 PagedAttention（block_size=16）与跨会话 Radix Prefix Caching',
      '- [x] 压测 P99 TTFT < 180ms、单卡 Decode 吞吐稳定超过 2,400 tok/s',
      '- [ ] 接入 DeepSeek MLA 低秩 KV 投影权重与 Disaggregated Prefill-Decode 路由',
      '- [ ] 上线自适应 Speculative Decoding 草稿步长控制器与全链路 eBPF 尾延迟监控',
      '',
      '## 5. 核心参考实现（Python 调度与 CUDA Warp 归约）',
      '',
      '以下 Python 片段展示了带前缀哈希复用的 KV Block 分配器主循环：',
      '',
      '```python',
      'def allocate_kv_blocks(token_ids: list[int], block_size: int = 16) -> list[int]:',
      '    allocated: list[int] = []',
      '    prefix_hash = 0',
      '    for offset in range(0, len(token_ids), block_size):',
      '        chunk = tuple(token_ids[offset : offset + block_size])',
      '        prefix_hash = hash((prefix_hash, chunk))',
      '        block_id = prefix_hash & 0xFFFF',
      '        allocated.append(block_id)',
      '    return allocated',
      '```',
      '',
      '在 Softmax / RMSNorm 融合核函数中，使用 Warp Shuffle 指令可在寄存器内完成零共享内存开销的归约：',
      '',
      '```cuda',
      '__device__ __forceinline__ float warp_reduce_sum(float val) {',
      '  for (int offset = 16; offset > 0; offset >>= 1) {',
      '    val += __shfl_down_sync(0xffffffff, val, offset);',
      '  }',
      '  return val;',
      '}',
      '```',
      '',
      '欢迎结合 [[1]] 的数学基础推导与 [[2]] 的显存账本对照阅读，并在下方投票中选择你所在团队的 70B 推理主力方案。',
    ].join('\n'),
  },
];

export const SEED_POLLS = [
  {
    key: 'poll-flagship-kv-cache',
    noteKey: 'wave4-flagship-tech-handbook',
    question: '生产环境 70B 长上下文推理，你首选哪套 KV-Cache 优化组合？',
    options: [
      'GQA + FP8 KV-Cache',
      'DeepSeek MLA 低秩压缩',
      'PagedAttention + Prefix Caching',
      'StreamingLLM 滑窗淘汰',
    ],
    createdAt: '2026-12-31T09:05:00.000Z',
    expiresAt: '2027-02-15T00:00:00.000Z',
    votes: [
      { username: 'vllm_xu', optionIndex: 2, createdAt: '2026-12-31T09:12:00.000Z' },
      { username: 'cuda_he', optionIndex: 0, createdAt: '2026-12-31T09:18:00.000Z' },
      { username: 'rope_tang', optionIndex: 1, createdAt: '2026-12-31T09:24:00.000Z' },
      { username: 'quant_du', optionIndex: 0, createdAt: '2026-12-31T09:31:00.000Z' },
      { username: 'kernel_zhou', optionIndex: 2, createdAt: '2026-12-31T09:40:00.000Z' },
      { username: 'mlir_shen', optionIndex: 1, createdAt: '2026-12-31T09:48:00.000Z' },
      { username: 'agent_lu', optionIndex: 2, createdAt: '2026-12-31T09:55:00.000Z' },
      { username: 'ada_chen', optionIndex: 3, createdAt: '2026-12-31T10:02:00.000Z' },
    ],
  },
  {
    key: 'poll-gpu-kernel-stack',
    noteKey: 'orig:2',
    question: '手写自定义 GPU 算子时，你当前的主力方案是？',
    options: [
      'Triton DSL',
      'CUDA C++ / CUTLASS',
      'PyTorch torch.compile',
      'CuTe / ThunderKittens',
    ],
    createdAt: '2026-12-31T09:10:00.000Z',
    expiresAt: '2027-02-15T00:00:00.000Z',
    votes: [
      { username: 'tensor_wu', optionIndex: 0, createdAt: '2026-12-31T09:15:00.000Z' },
      { username: 'cuda_he', optionIndex: 1, createdAt: '2026-12-31T09:20:00.000Z' },
      { username: 'kernel_zhou', optionIndex: 1, createdAt: '2026-12-31T09:26:00.000Z' },
      { username: 'lin_note', optionIndex: 2, createdAt: '2026-12-31T09:33:00.000Z' },
      { username: 'mlir_shen', optionIndex: 0, createdAt: '2026-12-31T09:42:00.000Z' },
      { username: 'vllm_xu', optionIndex: 0, createdAt: '2026-12-31T09:49:00.000Z' },
      { username: 'quant_du', optionIndex: 3, createdAt: '2026-12-31T09:56:00.000Z' },
      { username: 'rope_tang', optionIndex: 0, createdAt: '2026-12-31T10:04:00.000Z' },
      { username: 'sys_han', optionIndex: 1, createdAt: '2026-12-31T10:12:00.000Z' },
    ],
  },
];

export const SEED_COMMUNITY_NOTES = [
  {
    key: 'cn-orig2-fp8-kv-cache',
    noteKey: 'orig:2',
    authorUsername: 'vllm_xu',
    body: '补充更新：在 vLLM v0.6+ 中启用 FP8 (E4M3) KV-Cache 量化后，单 token KV 显存占用可从约 128 KB 降至约 64 KB（降幅 ~50%）；此外 PagedAttention 默认物理块大小 block_size 为 16 tokens，核算页表与碎片率时建议同步更新至该口径。',
    sourceUrl: 'https://arxiv.org/abs/2309.06180',
    authorResponse: '感谢 @vllm_xu 补充实测口径！原文基线按 BF16 KV 核算，FP8 E4M3 显存减半与默认 block_size=16 已核实无误，推荐生产部署直接参考该配置。',
    createdAt: '2026-12-31T09:30:00.000Z',
    votes: [
      { username: 'tensor_wu', helpful: true, createdAt: '2026-12-31T09:45:00.000Z' },
      { username: 'ebpf_fang', helpful: true, createdAt: '2026-12-31T09:52:00.000Z' },
      { username: 'web_su', helpful: true, createdAt: '2026-12-31T10:01:00.000Z' },
    ],
  },
  {
    key: 'cn-orig1-flashattention-io',
    noteKey: 'orig:1',
    authorUsername: 'rope_tang',
    body: '工程补充：标准注意力将 N×N 权重矩阵写回 HBM 会产生 O(N²) 访存开销；FlashAttention 通过分块 tiling 与在线 softmax 将 HBM I/O 复杂度降至 O(N²d² / M)（M 为片上 SRAM 容量），且与精确注意力在数学上完全等价，并非近似算法。',
    sourceUrl: 'https://arxiv.org/abs/2205.14135',
    authorResponse: '感谢补充精确的 IO-aware 复杂度口径！正文推导聚焦标准公式定义，工程落地确实应以 FlashAttention 的分块精确等价计算为准。',
    createdAt: '2026-12-31T09:40:00.000Z',
    votes: [
      { username: 'cuda_he', helpful: true, createdAt: '2026-12-31T09:50:00.000Z' },
      { username: 'sys_han', helpful: true, createdAt: '2026-12-31T09:58:00.000Z' },
      { username: 'graph_qi', helpful: true, createdAt: '2026-12-31T10:06:00.000Z' },
    ],
  },
];

export const SEED_NOTE_REVISIONS = [
  {
    noteKey: 'wave4-flagship-tech-handbook',
    matchTitle: WAVE4_SEED_NOTES[0].title,
    authorUsername: 'tensor_wu',
    revisions: [
      {
        revisionNumber: 1,
        title: 'BlackNote 旗舰技术手册（初稿）：Transformer 推理管线与系统基准',
        tags: ['LLM', 'Transformer', 'Systems'],
        editorUsername: 'tensor_wu',
        createdAt: '2026-12-27T11:30:00.000Z',
        content: [
          '把 70B 级别大语言模型在长上下文场景下稳定推上生产环境，核心不只是换更快的 GPU，而是把注意力算子与 KV-Cache 显存布局做成可控的推理管线。',
          '',
          '## 1. 主流推理加速方案系统基准对比',
          '',
          '下表汇总了 H100 SXM5 80GB（单机 8 卡、Llama-3-70B、32K 上下文）上的初步吞吐与显存对比：',
          '',
          '| 优化方案 | Prefill / Decode 吞吐 | KV-Cache 显存节省 | 访存复杂度 |',
          '|:---|:---:|---:|---:|',
          '| FlashAttention-3 (FP8 Hopper) | 1.92x Prefill | 0%（权重无损） | $O(N^2 d / M)$ |',
          '| PagedAttention + Prefix Cache | 1.45x Decode | 62% 碎片回收 | $O(N d)$ |',
          '',
          '## 2. 注意力机制基础',
          '',
          '标准缩放点积注意力在序列长度 $n$ 与隐藏维度 $d$ 下具有 $O(n^2 d)$ 的计算复杂度：',
          '',
          '$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$',
          '',
          '后续将补充 RoPE 长上下文外推推导、端到端调度时序图以及 CUDA 归约参考实现。',
        ].join('\n'),
      },
      {
        revisionNumber: 2,
        title: 'BlackNote 旗舰技术手册：Transformer 推理管线与 RoPE 数学推导',
        tags: ['LLM', 'Transformer', 'Systems', 'Papers'],
        editorUsername: 'tensor_wu',
        createdAt: '2026-12-29T16:20:00.000Z',
        content: [
          '把 70B 级别大语言模型在长上下文（32K–128K）场景下稳定推上生产环境，核心从来不只是换一张更快的 GPU，而是把注意力算子、KV-Cache 显存布局与连续批处理调度做成一条端到端可控的推理管线。',
          '',
          '## 1. 主流推理加速方案系统基准对比',
          '',
          '下表汇总了 H100 SXM5 80GB（单机 8 卡、Llama-3-70B、32K 上下文）上的实测吞吐、显存压缩比与访存复杂度：',
          '',
          '| 优化方案 | Prefill / Decode 吞吐 | KV-Cache 显存节省 | 访存复杂度 |',
          '|:---|:---:|---:|---:|',
          '| FlashAttention-3 (FP8 Hopper) | 1.92x Prefill | 0%（权重无损） | $O(N^2 d / M)$ |',
          '| PagedAttention + Prefix Cache | 1.45x Decode | 62% 碎片回收 | $O(N d)$ |',
          '| DeepSeek MLA 低秩联合压缩 | 1.78x Decode | 93% 潜在压缩 | $O(N d_c)$ |',
          '',
          '## 2. 注意力机制与 RoPE 频率数学推导',
          '',
          '标准缩放点积注意力在序列长度 $n$ 与隐藏维度 $d$ 下具有 $O(n^2 d)$ 的计算复杂度，反向传播梯度 $\\nabla_{\\theta} \\mathcal{L}$ 通过归一化后的注意力权重矩阵逐层回传：',
          '',
          '$$\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$',
          '',
          '旋转位置编码（RoPE）将绝对位置 $m$ 编码为复平面上的二维旋转矩阵，使 $q_m^T k_n$ 仅依赖相对位置偏移 $m - n$。其第 $i$ 组通道的角频率与加权聚合形式定义如下：',
          '',
          '$$\\theta_i = 10000^{-\\frac{2i}{d}}, \\quad \\sum_{i=1}^{d/2} \\alpha_i \\cdot \\mathbf{x}_i$$',
          '',
          '在长文本外推（YaRN / NTK-Aware Scaling）中，只需对低频维度平滑缩放 $\\theta_i$，无需重新从零预训练即可把有效窗口从 8K 扩展至 128K。',
          '',
          '## 3. 端到端推理数据流',
          '',
          '```mermaid',
          'flowchart LR',
          '  A[Tokenizer] --> B[Prefill Engine]',
          '  B --> C[KV BlockManager]',
          '  C --> D[Decode Loop]',
          '  D --> E[Detokenizer]',
          '```',
          '',
          '欢迎结合 [[1]] 的数学基础推导与 [[2]] 的显存账本对照阅读。',
        ].join('\n'),
      },
      {
        revisionNumber: 3,
        editorUsername: 'tensor_wu',
        createdAt: '2026-12-31T09:00:00.000Z',
        useLiveNote: true,
      },
    ],
  },
  {
    noteKey: 'orig:1',
    matchTitle: ORIGINAL_SEED_NOTES[0].title,
    authorUsername: 'tensor_wu',
    revisions: [
      {
        revisionNumber: 1,
        title: '从零推导 Transformer 的自注意力机制（推导稿）',
        tags: ['LLM', 'Transformer'],
        editorUsername: 'tensor_wu',
        createdAt: '2026-10-03T10:15:00.000Z',
        content: `# 自注意力到底在算什么

给定输入序列 \`X ∈ R^{n×d}\`，通过三组线性投影得到 \`Q\`、\`K\`、\`V\`，缩放点积注意力定义为 \`softmax(QK^T / sqrt(d_k))V\`。

## 关键直觉

- \`Q\` 表示「我想查询什么」，\`K\` 表示「我能提供什么」，\`V\` 是真正被聚合的信息。
- 除以 \`sqrt(d_k)\` 是为了防止点积方差随维度增大，导致 softmax 饱和、梯度消失。
- 多头注意力让模型在不同子空间并行关注句法与位置关系。`,
      },
      {
        revisionNumber: 2,
        editorUsername: 'tensor_wu',
        createdAt: '2026-10-05T09:00:00.000Z',
        useLiveNote: true,
      },
    ],
  },
  {
    noteKey: 'orig:2',
    matchTitle: ORIGINAL_SEED_NOTES[1].title,
    authorUsername: 'kernel_zhou',
    revisions: [
      {
        revisionNumber: 1,
        title: 'KV-Cache 显存账本：MQA 与 GQA 分析',
        tags: ['LLM', 'KV-Cache'],
        editorUsername: 'kernel_zhou',
        createdAt: '2026-10-16T09:40:00.000Z',
        content: `# 解码阶段的显存瓶颈

自回归生成时每步只计算一个新 token，但如果不缓存历史 \`K\` / \`V\`，每步都要重算整个前缀，复杂度退化为 \`O(n^2)\`。

## 显存估算

- 单 token KV 大小：\`2 × layers × heads × head_dim × dtype_bytes\`。
- 以 \`Llama-3-8B\` 为例，\`32\` 层、\`8\` 个 KV 头、\`head_dim=128\`、\`fp16\`，每 token 约 \`128 KB\`。
- 并发 \`64\` 条 \`4096\` 长度请求，仅 KV 就超过 \`32 GB\`。

## 常用优化路线

- \`MQA\`：所有查询头共享一组 KV，显存最小但表达能力受损。
- \`GQA\`：把查询头分组，每组共享 KV，是当前主流折中方案。`,
      },
      {
        revisionNumber: 2,
        editorUsername: 'kernel_zhou',
        createdAt: '2026-10-18T14:30:00.000Z',
        useLiveNote: true,
      },
    ],
  },
];
