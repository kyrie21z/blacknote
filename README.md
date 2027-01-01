# BlackNote

[![CI](https://github.com/kyrie21z/blacknote/actions/workflows/ci.yml/badge.svg)](https://github.com/kyrie21z/blacknote/actions/workflows/ci.yml)

**BlackNote** is a minimalist monochrome CS & AI technical notes community built end-to-end by [Olympus4SWE](https://github.com/kyrie21z/Olympus4SWE).

It combines a strict grayscale editorial reading aesthetic with a zero-dependency Node.js 24 full-stack architecture (`node:http`, `node:sqlite` with FTS5, `node:test`, and vanilla ESM frontend).

---

## Architecture Highlights

- **Zero External Dependencies**: Runs directly on Node.js 24 without `npm install` or third-party runtime packages.
- **Embedded SQLite + FTS5**: Single-file persistence (`data/blacknote.db`) via built-in `node:sqlite` with WAL mode, BM25 full-text search, and automatic schema/seed migrations.
- **Monochrome Editorial Frontend**: Strict grayscale dual-theme (Light / Dark) design system with FLIP shared-element transitions, keyboard-first navigation, and zero build step.

## Features

- **Technical Notes & Markdown**: GFM tables, safe HTML rendering, code blocks with one-click copy, reading time estimates, floating TOC outline, multi-image upload carousel, and draft/edit/delete workflows.
- **Knowledge Graph & Composition**: Multi-part Threads, single-level Quote Notes, and `[[note]]` wiki-style bi-directional references with backlinks.
- **Search & Discovery**:
  - SQLite FTS5 + BM25 weighted ranking (`Title > Tag > Content`) with CJK & code-symbol hybrid recall.
  - Structured Search DSL (`from:@user`, `tag:name`, `has:image`, `has:code`, `since:YYYY-MM-DD`, `"exact phrase"`).
  - Real-time `@user` / `#tag` autocomplete and multi-signal `For You` feed with MMR author diversity.
- **Community & Realtime**:
  - Custom bookmark folders, author profiles & follow relationships, nested comments, and in-app notifications.
  - Server-Sent Events (`/api/events/stream`) realtime push with `Last-Event-ID` lossless replay and `BroadcastChannel` cross-tab sync.
  - 1-on-1 Direct Messages with read receipts and bidirectional block controls.
- **Power-User Tools**: Global `Ctrl+K` / `Cmd+K` command palette, monochrome knowledge card export, and keyboard shortcuts.

## Quick Start

### Prerequisites

- **Node.js 24+** (`node:sqlite` and `node:test` built-in)

### Run Locally

```bash
node src/server.js
```

Or via npm script:

```bash
npm start
```

By default, BlackNote listens on `http://127.0.0.1:3000` (override with `HOST` and `PORT` environment variables) and initializes a seeded CS & AI technical notes database automatically on first launch.

### Syntax Check & Tests

```bash
npm run check
npm test
```

## Project Structure

```text
.
├── .github/workflows/ci.yml   # GitHub Actions CI (Node 24 check + test)
├── public/                    # Vanilla ESM frontend, HTML & strict monochrome CSS
├── src/                       # Zero-dependency Node.js 24 HTTP server, SQLite DB, FTS5, SSE & DM
├── tests/                     # Built-in node:test unit, API, and frontend VM suites
└── benchmarks/                # Reproducible API and Markdown performance benchmarks
```

## Demo & Screenshots

> _Placeholder — interactive demo video and light/dark monochrome workbench screenshots will be added in a follow-up PR upon Wave 4 completion._

<!--
| Light Mode | Dark Mode |
| --- | --- |
| ![BlackNote Light](docs/assets/blacknote-light.png) | ![BlackNote Dark](docs/assets/blacknote-dark.png) |
-->

---

Built end-to-end by **Olympus4SWE**.
