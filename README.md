# BlackNote

Minimalist monochrome CS & AI technical notes community — built with zero third-party runtime dependencies on Node.js 24 + SQLite FTS5, and engineered end-to-end by [Olympus4SWE](https://github.com/kyrie21z/Olympus4SWE).

![BlackNote FLIP Showcase](docs/media/blacknote_flip_highlight.gif)

[Watch full 64s 1080p showcase video (`docs/media/blacknote_showcase.mp4`)](docs/media/blacknote_showcase.mp4) · [View 2x Retina poster (`docs/media/blacknote_showcase_poster.png`)](docs/media/blacknote_showcase_poster.png)

---

## Core Capabilities

| Area | Highlights |
| --- | --- |
| **Zero-Dependency Runtime** | Pure Node.js 24 (`node:http`, `node:sqlite`, `node:test`) + Vanilla ESM frontend — no `npm install`, no bundler, single-file SQLite WAL database (`data/blacknote.db`). |
| **Curated CS & AI Corpus** | 65 realistic CS & AI technical notes with original monochrome architecture visuals (FlashAttention-3, PagedAttention, RoPE, MLA, Compiler Stack) and seeded revision histories. |
| **Editorial Motion & Responsive UI** | Strict Paper-White / Ink-Black dual themes, 60fps FLIP shared-element card expansion & reverse collapse, multi-image carousel, and zero-overflow `390×844` mobile two-column masonry. |
| **Three-Stream Discovery & FTS5 DSL** | Multi-signal `For You` feed with MMR author diversity (`For You` / `Latest` / `Popular`), SQLite FTS5 BM25 search, structured DSL (`from:@user`, `tag:CUDA`, `has:image`, `has:code`, `since:`), and live `@user` / `#tag` autocomplete. |
| **Knowledge Graph & Composition** | Multi-part `Thread` chains, single-level `Quote` notes, and `[[note]]` bidirectional wiki-links with backlinks and deep-links (`/?note=<id>`). |
| **Realtime Social & Consensus** | Server-Sent Events (`/api/events/stream`) with `Last-Event-ID` lossless replay and `BroadcastChannel` cross-tab sync, 1-on-1 Direct Messages with read receipts, interactive `Poll` voting, and bridging `Community Notes`. |
| **Offline Technical Rendering & Power Tools** | Pure-local GFM, LaTeX math, Mermaid SVG diagrams, line-numbered code blocks with copy, `Ctrl+K` / `Cmd+K` global command palette, and monochrome PNG knowledge card export. |
| **F16 · Immersive Zen Mode** | Distraction-free centered reading canvas (`Z` shortcut), sticky top reading progress bar with live percentage, and persistent `Aa` typography preferences (font size & line leading). |
| **F14 · Version History & Line-Level Diff** | Immutable revision timeline (`v1 → vN`), deterministic LCS line-level `+` / `-` diff viewer (`Compare Previous` / `Compare Current`), and author one-click rollback creating a new revision. |

---

## Built End-to-End by Olympus4SWE

BlackNote is the flagship real-world software engineering case study for [Olympus4SWE](https://github.com/kyrie21z/Olympus4SWE) — evolving continuously through standard `Issue → Branch → PR → CI` delivery with zero hand-patched production code.

### Delivery Provenance

| PR | Scope | Engineering Highlight |
| --- | --- | --- |
| [#2](https://github.com/kyrie21z/blacknote/pull/2) | `ci/add-github-actions-and-readme` | Established GitHub Actions CI (`npm run check` + `npm test` on Node 24) and baseline project structure. |
| [#4](https://github.com/kyrie21z/blacknote/pull/4) | `feat/wave4-polls-community-notes-markdown` | Shipped Wave 4: interactive Polls, bridging Community Notes, and zero-dependency offline GFM / LaTeX / Mermaid / line-numbered code rendering. |
| [#6](https://github.com/kyrie21z/blacknote/pull/6) | `feat/deep-link-and-agents-md` | Added canonical repository `AGENTS.md` and shareable note deep-links (`/?note=<id>`) with one-click copy-link action. |
| [#8](https://github.com/kyrie21z/blacknote/pull/8) | `feat/f16-zen-mode-reading-progress` | Delivered F16 Zen reading mode, sticky progress bar, and `Aa` typography preferences; developed concurrently with PR #10 and merged first to `main`. |
| [#10](https://github.com/kyrie21z/blacknote/pull/10) | `feat/f14-note-version-history-diff` | Delivered F14 version history timeline, LCS line-level Diff viewer, and rollback-as-new-revision. **Concurrent PR conflict resolution**: after PR #8 landed on overlapping UI/API files (`src/app.js`, `public/index.html`, `public/styles.css`, `public/app.js`), Olympus4SWE automatically rebased, resolved all 4-file semantic merge conflicts, and passed full CI green. |

### Verification Metrics

- **Automated Test Suite**: `288 / 288 PASS` across 32 built-in `node:test` suites (REST API, SQLite persistence, FTS5 search, SSE/DM, frontend DOM/VM, F16 Zen Mode, and F14 Version History).
- **Zero-Dependency Throughput**: Measured up to `772 RPS` with `P95 < 5ms` under zero-dependency Node.js 24 + SQLite WAL load (reproducible scripts under [`benchmarks/`](benchmarks/)).

---

## Quick Start

Requires **Node.js 24+** (uses built-in `node:sqlite` and `node:test`, zero `npm install` needed).

```bash
# Cold-start server (listens on http://127.0.0.1:3000 by default; set HOST/PORT to override)
node src/server.js
```

Run syntax checks and the full automated test suite:

```bash
npm run check && npm test
```

---

## Project Layout

```text
.
├── .github/workflows/ci.yml   # GitHub Actions CI (Node 24 check + test)
├── benchmarks/                # Reproducible API & Markdown performance benchmarks
├── docs/media/                # Showcase demo video, FLIP highlight GIF, and 2x poster
├── public/                    # Vanilla ESM frontend, HTML, and monochrome CSS
├── src/                       # Zero-dependency Node.js 24 server, SQLite FTS5, SSE, DM & revisions
└── tests/                     # 32 node:test suites (288 tests)
```
