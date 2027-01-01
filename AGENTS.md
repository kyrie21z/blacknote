# AGENTS.md — BlackNote Engineering Guide

## 1. Project Overview & Brand

- **Repository**: `https://github.com/kyrie21z/blacknote.git` — a minimalist monochrome CS & AI technical notes community built end-to-end on Node.js 24 with zero third-party runtime dependencies.
- **External Brand Name**: Always use **BlackNote** in user-facing UI, copy, documentation, and PR/issue text. Preserve internal compatibility identifiers such as `"name": "blacknote-v2"` in `package.json`, and never surface `BlackNote v2` or `blacknote-v2` externally.
- **Repository Layout**:
  - `src/` — Node.js 24 ESM HTTP server (`src/server.js`, `src/app.js`), SQLite/FTS5 storage (`src/db.js`), auth, search, Markdown, SSE realtime, DM, and shared browser-safe modules.
  - `public/` — Native frontend (`public/index.html`, `public/styles.css`, `public/app.js`).
  - `tests/` — Built-in `node:test` unit, API, and frontend VM test suites (`tests/*.test.js`).
  - `benchmarks/` — Reproducible Markdown and API hot-path benchmarks (`benchmarks/markdown-bench.js`, `benchmarks/api-bench.js`) with baselines (`benchmarks/*-baseline.json`).
  - `.github/workflows/ci.yml` — GitHub Actions CI (`CI` workflow, `Syntax Check & Test Suite` job on Node.js 24).
- **Local Server**: Start with `npm start` (`node src/server.js`); defaults to `http://127.0.0.1:3000` (configurable via `HOST` and `PORT`).

## 2. Zero Third-Party Runtime Dependencies (Iron Rule)

- `package.json` MUST remain free of `dependencies`, `devDependencies`, and `optionalDependencies`.
- Run directly with Node.js 24 built-ins — never run `npm install`, never create or commit `node_modules/`, and never reference external CDN scripts, fonts, or stylesheets in `public/`.
- Build every backend, Markdown, LaTeX, Mermaid SVG, diagram PNG, search, and UI capability strictly from Node.js built-in modules (`node:*`) and native Web APIs.

## 3. Architecture & Technology Stack Constraints

### Backend & Persistence
- **Runtime**: Node.js 24 ESM (`"type": "module"`) with native `node:http`.
- **Database**: Built-in `node:sqlite` (`DatabaseSync`) with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and SQLite FTS5 full-text search (`src/db.js`). Default runtime DB lives at `data/blacknote.db`.
- **Schema & Seed Migrations**: All SQLite schema changes and seed routines MUST be strictly idempotent and lossless across repeated startups and existing user databases.

### Frontend & Browser-Shared Modules
- **Frontend**: Pure native HTML, CSS, and ES modules (`public/index.html`, `public/styles.css`, `public/app.js`) — no bundler, transpiler, or UI framework.
- **Zero-Import `/shared/*.js` Contract**: Browser-shared modules served by `src/app.js` under `/shared/*.js`:
  - `/shared/markdown.js` → `src/markdown.js`
  - `/shared/card-export.js` → `src/card-export.js`
  - `/shared/command-palette.js` → `src/command-palette.js`
  - `/shared/motion.js` → `src/motion.js`
  MUST remain zero-import pure ESM: no `node:*` imports and no `import ... from` statements (enforced by `tests/api.test.js`). When adding a new shared module, expose its `/shared/<name>.js` route in `src/app.js`, keep it zero-import, and add it to `package.json` `scripts.check`.

### Security & Input Resilience
- **Parameterized SQL Only**: Bind every dynamic query parameter through prepared statements; never interpolate user or request input into SQL strings.
- **Strict XSS Escaping**: Escape all untrusted HTML/text across Markdown rendering, code blocks, metadata, comments, notifications, tooltips, and DMs.
- **Safe URL Protocol Validation**: Allow only `http:` and `https:` URLs in rendered links, embeds, and user-provided references; reject `javascript:` and untrusted schemes.
- **CJK IME Composition Safety**: Guard keyboard shortcuts and Enter/submit handlers with `event.isComposing || event.keyCode === 229` so IME candidate selection never prematurely submits or fires shortcuts.

## 4. Visual & Responsive Design Red Lines

- **Monochrome Editorial Grayscale Dual Theme**: Preserve the Paper-White / Ink-Black grayscale palette defined on `[data-theme="light"]` and `[data-theme="dark"]` in `public/styles.css`:

| Token | `[data-theme="light"]` | `[data-theme="dark"]` | Role |
| --- | --- | --- | --- |
| `--white` | `#FFFFFF` | `#121212` | Primary canvas background |
| `--paper` | `#FAFAFA` | `#181818` | Secondary editorial surface |
| `--surface` | `#F4F4F4` | `#222222` | Elevated / muted container |
| `--line` | `#E5E5E5` | `#343434` | Hairline borders & dividers |
| `--muted` | `#737373` | `#A6A6A6` | Secondary / meta text |
| `--ink` | `#262626` | `#E5E5E5` | Body copy |
| `--black` | `#0A0A0A` | `#F5F5F5` | Primary ink, headings, active controls |

- **Strict Grayscale Rule**: Every `#hex` literal in `public/styles.css` MUST be pure grayscale (`R === G === B`). Prefer semantic CSS custom properties above over raw hex literals.
- **Mobile `390×844` Zero Horizontal Overflow**: At a `390×844` viewport, the document MUST have zero horizontal overflow (`scrollWidth <= clientWidth`). Wide tables, Mermaid/SVG diagrams, LaTeX blocks, and code blocks must scroll inside bounded containers.
- **Reduced Motion**: Respect `@media (prefers-reduced-motion: reduce)` by disabling or minimizing non-essential transitions and FLIP/keyframe animations.

## 5. Verification & Quality Gates

Run both gates locally before opening or updating any PR:

```bash
npm run check
npm test
```

- **Targeted Iteration**: Run a single suite with `node --test tests/<suite>.test.js`, then run full `npm test` (`node --test tests/*.test.js`) before pushing.
- **Synchronize `package.json` `scripts.check`**: Whenever adding a new `src/<file>.js` module, add `node --check src/<file>.js` to `scripts.check` in `package.json` in the same PR.
- **Isolated Test Storage**: Tests MUST use `:memory:` SQLite databases or temporary directories (`node:os` `tmpdir()`), clean up created temp files, and NEVER mutate or depend on `data/blacknote.db`.
- **Hot-Path Performance Guard**: When modifying Markdown rendering, FTS5/search, or core API hot paths, run both benchmarks and verify no regressions against `benchmarks/*-baseline.json`:
  ```bash
  node benchmarks/markdown-bench.js
  node benchmarks/api-bench.js
  ```

## 6. Mandatory GitHub Delivery Workflow (`1 Issue = 1 PR + CI`)

Follow this exact sequence for every change:

1. **GitHub Issue**: Create or reference a GitHub Issue defining scope and acceptance criteria.
2. **Feature Branch**: Branch off up-to-date `origin/main` using a clear prefix (`feat/...`, `fix/...`, `docs/...`, `refactor/...`, `test/...`).
3. **Pull Request**: Open a ready-for-review PR targeting `main` whose body includes:
   - `Closes #<issue-id>`
   - Concise summary of changes
   - Verification evidence (`npm run check`, `npm test`, and benchmark results when hot paths changed)
4. **CI Green Gate**: Confirm `.github/workflows/ci.yml` — workflow `CI`, job **`Syntax Check & Test Suite`** on Node.js 24 (`npm run check` + `npm test`) — passes completely.
5. **Squash Merge**: Merge via Squash Merge only after CI is green.

### Repository Hygiene Guardrails
- **Never commit or push directly to `main`**; every change lands through an Issue-linked PR.
- **Never commit runtime state or local artifacts**: keep `data/` (`data/blacknote.db`, `data/blacknote.db-wal`, `data/blacknote.db-shm`, `data/uploads/`), `*.db*`, `node_modules/`, `.olympus/`, and temporary scratch files out of Git (see `.gitignore`).

### Pre-PR Completion Checklist
- [ ] External copy uses **BlackNote** only; `package.json` has zero dependency fields.
- [ ] Any new `src/*.js` module is included in `package.json` `scripts.check`, and `/shared/*.js` modules remain zero-import ESM.
- [ ] `public/styles.css` uses pure grayscale (`R === G === B`) / semantic tokens, respects `prefers-reduced-motion: reduce`, and keeps `390×844` overflow-free.
- [ ] `npm run check` and full `npm test` pass cleanly with no `data/` mutations or untracked local artifacts.
