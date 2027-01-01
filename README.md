# BlackNote

<p align="center">
  <img src="docs/media/blacknote-hero-banner.png" width="100%" alt="BlackNote — 极简黑白 CS · AI 技术笔记社区" />
</p>

<p align="center">
  <strong>Node.js 24 零第三方运行时依赖 + SQLite WAL / FTS5 + 原生 ESM 前端</strong><br />
  由 <a href="https://github.com/kyrie21z/Olympus4SWE">Olympus4SWE</a> 端到端持续演进构建的极简黑白 CS · AI 技术笔记社区。
</p>

<p align="center">
  <a href="#核心体验">核心体验</a> ·
  <a href="#由-olympus4swe-端到端构建">由 Olympus4SWE 端到端构建</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#技术架构与目录">技术架构与目录</a>
</p>

<p align="center">
  <img src="docs/media/blacknote_flip_highlight.gif" width="100%" alt="BlackNote FLIP 共享元素动效演示" />
</p>

<p align="center">
  <a href="docs/media/blacknote_showcase.mp4">观看 64s 1080p 实机演示视频 (<code>docs/media/blacknote_showcase.mp4</code>)</a> ·
  <a href="docs/media/blacknote_showcase_poster.png">查看 2x Retina 封面海报 (<code>docs/media/blacknote_showcase_poster.png</code>)</a>
</p>

---

## 核心体验

<table>
  <tr>
    <td width="34%" valign="middle">
      <h3>黑白双主题瀑布流与 FLIP 动效</h3>
      <p>内置 65 篇 CS · AI 技术笔记与原创黑白架构图，严格遵循纸白 / 墨黑双主题灰度规范与移动端 <code>390×844</code> 零横向溢出布局。</p>
      <p>支持 60fps FLIP 共享元素展开与反向收起、多图轮播，以及「为你推荐 / 最新 / 热门」三流发现、Thread 串联、Quote 引用与 <code>[[笔记]]</code> 双向链接。</p>
    </td>
    <td width="66%" valign="middle">
      <img src="docs/media/feature-home-masonry.png" width="100%" alt="BlackNote 纸白浅色主题瀑布流、三流切换与原创黑白技术架构图" />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="66%" valign="middle">
      <img src="docs/media/feature-dark-tech-search.png" width="100%" alt="BlackNote 墨黑深色主题离线 Mermaid 时序图与 GFM 技术渲染" />
    </td>
    <td width="34%" valign="middle">
      <h3>墨黑模式离线渲染与 FTS5 检索</h3>
      <p>纯本地零 CDN 实现 GFM 表格与任务清单、LaTeX 公式、Mermaid SVG 流程图与时序图、带行号代码块一键复制，并集成互动技术投票 Poll 与 Community Notes 跨视角勘误。</p>
      <p>内置 SQLite FTS5 BM25 检索与 X 式筛选语法（<code>from:@user</code>、<code>tag:CUDA</code>、<code>has:image</code>、<code>has:code</code>、<code>since:</code>）、<code>Ctrl+K</code> 全局命令面板、SSE 实时推送与 1:1 私信。</p>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="34%" valign="middle">
      <h3>F16 禅模式与阅读排版</h3>
      <p>点击「禅模式」或按 <code>Z</code> 键切换居中无干扰阅读画布，顶部吸顶展示 <code>0%–100%</code> 实时阅读进度条及服务端 <code>reading_meta</code> 字数与时长估算。</p>
      <p>支持 <code>Aa 排版</code> 浮层调节字号（小 / 中 / 大）与行距（紧凑 / 标准 / 宽松），偏好写入 <code>localStorage</code> 跨会话持久记忆，并遵循 <code>Esc</code> 分层关闭快捷键。</p>
    </td>
    <td width="66%" valign="middle">
      <img src="docs/media/feature-f16-zen-mode.png" width="100%" alt="BlackNote F16 禅模式居中阅读画布、顶部阅读进度条与 Aa 排版浮层" />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="66%" valign="middle">
      <img src="docs/media/feature-f14-version-diff.png" width="100%" alt="BlackNote F14 版本历史时间线、LCS 行级 Diff 与作者一键回滚" />
    </td>
    <td width="34%" valign="middle">
      <h3>F14 版本历史与行级 Diff</h3>
      <p>每次笔记创建、编辑与回滚均写入不可变修订时间线（<code>v1 → vN</code>），支持零依赖 LCS 行级 <code>+</code> / <code>-</code> 差异高亮及「对比上一版 / 对比当前版」切换。</p>
      <p>作者可在任意历史版本一键回滚并自动生成 <code>v+1</code> 新修订，同时原子同步 FTS5 全文索引与双向链接关系。</p>
    </td>
  </tr>
</table>

---

## 由 Olympus4SWE 端到端构建

BlackNote 是 [Olympus4SWE](https://github.com/kyrie21z/Olympus4SWE)（[v1.0.0 Release](https://github.com/kyrie21z/Olympus4SWE/releases/tag/v1.0.0)）的长期真实软件工程验证案例。仓库全流程严格执行 GitHub `Issue → Feature Branch → PR → CI` 交付规范，生产代码零人工手改。

### PR 演进记录

| PR | 主题范围 | 工程亮点 |
| --- | --- | --- |
| [#2](https://github.com/kyrie21z/blacknote/pull/2) | `ci/add-github-actions-and-readme` | 建立 GitHub Actions CI（Node.js 24 `npm run check` + `npm test`）与仓库基础工程结构。 |
| [#4](https://github.com/kyrie21z/blacknote/pull/4) | `feat/wave4-polls-community-notes-markdown` | 交付 Wave 4：互动技术投票 Poll、Community Notes 跨视角勘误与零依赖离线 GFM / LaTeX / Mermaid / 行号代码块渲染。 |
| [#6](https://github.com/kyrie21z/blacknote/pull/6) | `feat/deep-link-and-agents-md` | 落地仓库工程约束文件 `AGENTS.md` 与可分享笔记深链（`/?note=<id>`）及一键复制链接。 |
| [#8](https://github.com/kyrie21z/blacknote/pull/8) | `feat/f16-zen-mode-reading-progress` | 交付 F16 禅模式、顶部吸顶阅读进度条与 `Aa` 排版偏好记忆；与 PR #10 并发开发并率先合入 `main`。 |
| [#10](https://github.com/kyrie21z/blacknote/pull/10) | `feat/f14-note-version-history-diff` | 交付 F14 版本历史时间线、LCS 行级 Diff 与回滚生成新版本。**并发 PR 自动解冲突**：在 PR #8 先行合并并修改 4 个重叠核心文件（`src/app.js`、`public/index.html`、`public/styles.css`、`public/app.js`）后，自动探测冲突、完成 rebase/merge 语义合解并通过 CI 全绿验收。 |
| [#12](https://github.com/kyrie21z/blacknote/pull/12) | `docs/readme-showcase-media` | 补齐实机演示视频、FLIP 动效 GIF、2x Retina 封面海报与 Olympus4SWE 交付溯源文档。 |

### 验证指标

- **自动化测试**：`288 / 288` 全部通过（覆盖 **33** 个内置 `node:test` 套件，涵盖 REST API、SQLite 持久化、FTS5 检索、SSE / 私信、前端 DOM/VM、F16 禅模式与 F14 版本历史）。
- **零依赖吞吐基准**：实测 `772 RPS` / `P95 < 5 ms`（纯 Node.js 24 + SQLite WAL 负载，可复现压测脚本见 [`benchmarks/`](benchmarks/)）。
- **独立视觉取证**：多轮 Argus + `olympus vision-qa` 三视口（亮色 `1440×900`、暗色 `1440×900`、移动端 `390×844`）零控制台报错、零破图、零横向溢出实机取证。

---

## 快速开始

仅需 **Node.js 24+**（内置 `node:sqlite` 与 `node:test`，无需执行 `npm install`）：

```bash
# 冷启动本地服务（默认监听 http://127.0.0.1:3000，可通过 HOST / PORT 环境变量覆盖）
node src/server.js
```

运行语法检查与全量自动化测试：

```bash
npm run check && npm test
```

---

## 技术架构与目录

- **运行时与服务层**：Node.js 24 ESM（`"type": "module"`）+ 原生 `node:http`，零外部运行时依赖。
- **存储与检索**：内置 `node:sqlite`（`DatabaseSync` + `WAL` + `foreign_keys = ON`）与 SQLite FTS5 全文检索；默认运行数据库位于 `data/blacknote.db`。
- **原生前端与共享模块**：纯 HTML / CSS / ESM（无构建器、无框架、无外部 CDN），`/shared/*.js` 保持零导入纯 ESM 契约，前后端复用同一套 Markdown、卡片导出、命令面板与动效模块。

```text
.
├── .github/workflows/ci.yml   # GitHub Actions CI（Node.js 24 语法检查与测试门禁）
├── AGENTS.md                  # 仓库架构约束、视觉红线与交付规范
├── benchmarks/                # 可复现 API 与 Markdown 热路径性能基准及基线
├── docs/media/                # 品牌横幅、特性截图、FLIP 动效 GIF、1080p 演示视频与海报
├── public/                    # 原生 ESM 前端、HTML 与黑白双主题 CSS
├── src/                       # 零依赖 Node.js 24 服务端、SQLite FTS5、SSE、私信、Diff 与共享模块
└── tests/                     # 33 个内置 node:test 测试套件（288 项自动化测试）
```
