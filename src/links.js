export const MAX_NOTE_REF_LENGTH = 120;
export const QUOTE_TOMBSTONE_TEXT = '原笔记已被作者删除';

const ID_REF_RE = /^(?:note[-:]|#)?([1-9]\d*)$/i;
const WIKILINK_RE = /\[\[([^\[\]\r\n]+)\]\]/g;
const FENCE_OPEN_RE = /^(?: {0,3}>)* {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^(?: {0,3}>)* {0,3}(`{3,}|~{3,})[ \t]*$/;
const SQL_BATCH_SIZE = 500;

function toPositiveInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function stripFencedCodeBlocks(markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const kept = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(FENCE_OPEN_RE);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2] || '';
        if (marker[0] === '~' || !info.includes('`')) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          kept.push('');
          continue;
        }
      }
      kept.push(line);
      continue;
    }

    const closeMatch = line.match(FENCE_CLOSE_RE);
    if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
      inFence = false;
      fenceChar = '';
      fenceLen = 0;
      kept.push('');
    }
  }

  return kept.join('\n');
}

function stripInlineCodeSpansInParagraph(paragraph) {
  let out = '';
  let i = 0;
  const len = paragraph.length;

  while (i < len) {
    const ch = paragraph[i];

    if (ch === '\\' && i + 1 < len) {
      const next = paragraph[i + 1];
      if (next === '`' || next === '\\') {
        out += ch + next;
        i += 2;
        continue;
      }
    }

    if (ch === '`') {
      let openLen = 1;
      while (i + openLen < len && paragraph[i + openLen] === '`') {
        openLen += 1;
      }

      let j = i + openLen;
      let closePos = -1;
      while (j < len) {
        if (paragraph[j] === '`') {
          let runLen = 1;
          while (j + runLen < len && paragraph[j + runLen] === '`') {
            runLen += 1;
          }
          if (runLen === openLen) {
            closePos = j + runLen;
            break;
          }
          j += runLen;
        } else {
          j += 1;
        }
      }

      if (closePos !== -1) {
        out += ' ';
        i = closePos;
      } else {
        out += paragraph.slice(i, i + openLen);
        i += openLen;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function stripMarkdownCode(markdown) {
  const withoutFences = stripFencedCodeBlocks(markdown);
  const paragraphs = withoutFences.split(/\n[ \t]*\n/);
  return paragraphs.map(stripInlineCodeSpansInParagraph).join('\n\n');
}

function isEscapedAt(text, index) {
  let slashCount = 0;
  let pos = index - 1;
  while (pos >= 0 && text[pos] === '\\') {
    slashCount += 1;
    pos -= 1;
  }
  return slashCount % 2 === 1;
}

export function extractNoteRefs(markdownContent) {
  if (typeof markdownContent !== 'string' || !markdownContent) {
    return [];
  }

  const sanitized = stripMarkdownCode(markdownContent);
  const refs = [];
  const seen = new Set();

  WIKILINK_RE.lastIndex = 0;
  let match;
  while ((match = WIKILINK_RE.exec(sanitized)) !== null) {
    if (isEscapedAt(sanitized, match.index)) {
      continue;
    }

    const inner = match[1];
    if (!inner || /[\[\]\r\n]/.test(inner)) {
      continue;
    }

    const pipeIndex = inner.indexOf('|');
    const rawTarget = (pipeIndex === -1 ? inner : inner.slice(0, pipeIndex)).trim();
    const rawLabel = pipeIndex === -1 ? '' : inner.slice(pipeIndex + 1).trim();

    if (!rawTarget || rawTarget.length > MAX_NOTE_REF_LENGTH) {
      continue;
    }
    if (rawLabel.length > MAX_NOTE_REF_LENGTH) {
      continue;
    }

    const label = rawLabel ? rawLabel : null;
    const idMatch = rawTarget.match(ID_REF_RE);
    if (idMatch) {
      const id = toPositiveInt(idMatch[1]);
      if (id !== null) {
        const key = `id:${id}`;
        if (!seen.has(key)) {
          seen.add(key);
          refs.push({ kind: 'id', id, raw: rawTarget, label });
        }
        continue;
      }
    }

    const key = `title:${rawTarget.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push({ kind: 'title', title: rawTarget, raw: rawTarget, label });
    }
  }

  return refs;
}

function chunkArray(items, chunkSize) {
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export function resolveNoteRefs(db, refs, { excludeNoteId = null } = {}) {
  if (!db || !Array.isArray(refs) || refs.length === 0) {
    return [];
  }

  const excludedId = toPositiveInt(excludeNoteId);
  const idSet = new Set();
  const titleSet = new Set();

  for (const ref of refs) {
    if (!ref || typeof ref !== 'object') continue;
    if (ref.kind === 'id') {
      const id = toPositiveInt(ref.id);
      if (id !== null && id !== excludedId) {
        idSet.add(id);
      }
    } else if (ref.kind === 'title' && typeof ref.title === 'string') {
      const norm = ref.title.trim().toLowerCase();
      if (norm) {
        titleSet.add(norm);
      }
    }
  }

  const byId = new Map();
  if (idSet.size > 0) {
    for (const batch of chunkArray([...idSet], SQL_BATCH_SIZE)) {
      const placeholders = batch.map(() => '?').join(', ');
      const rows = db
        .prepare(`SELECT id, title, author_username FROM notes WHERE id IN (${placeholders})`)
        .all(...batch);
      for (const row of rows) {
        const rowId = toPositiveInt(row.id);
        if (rowId === null || rowId === excludedId) continue;
        byId.set(rowId, row);
      }
    }
  }

  const byTitle = new Map();
  if (titleSet.size > 0) {
    for (const batch of chunkArray([...titleSet], SQL_BATCH_SIZE)) {
      const placeholders = batch.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT id, title, author_username
           FROM notes
           WHERE LOWER(TRIM(title)) IN (${placeholders})
           ORDER BY id ASC`
        )
        .all(...batch);
      for (const row of rows) {
        const rowId = toPositiveInt(row.id);
        if (rowId === null || rowId === excludedId) continue;
        const normTitle = String(row.title ?? '').trim().toLowerCase();
        if (normTitle && !byTitle.has(normTitle)) {
          byTitle.set(normTitle, row);
        }
      }
    }
  }

  const resolved = [];
  const seenTargets = new Set();

  for (const ref of refs) {
    if (!ref || typeof ref !== 'object') continue;

    let row = null;
    if (ref.kind === 'id') {
      const id = toPositiveInt(ref.id);
      if (id !== null) {
        row = byId.get(id) || null;
      }
    } else if (ref.kind === 'title' && typeof ref.title === 'string') {
      const norm = ref.title.trim().toLowerCase();
      if (norm) {
        row = byTitle.get(norm) || null;
      }
    }

    if (!row) continue;

    const targetNoteId = toPositiveInt(row.id);
    if (targetNoteId === null || targetNoteId === excludedId) continue;
    if (seenTargets.has(targetNoteId)) continue;
    seenTargets.add(targetNoteId);

    const rawRef = String(
      ref.raw !== undefined && ref.raw !== null
        ? ref.raw
        : ref.kind === 'id'
          ? ref.id
          : ref.title ?? ''
    ).trim();

    resolved.push({
      targetNoteId,
      rawRef,
      title: String(row.title ?? ''),
      authorUsername: String(row.author_username ?? ''),
    });
  }

  return resolved;
}

export function syncNoteLinks(db, sourceNoteId, content, nowIso = new Date().toISOString()) {
  const sourceId = toPositiveInt(sourceNoteId);
  if (!db || sourceId === null) {
    return [];
  }

  db.prepare('DELETE FROM note_links WHERE source_note_id = ?').run(sourceId);

  const refs = extractNoteRefs(content);
  if (refs.length === 0) {
    return [];
  }

  const resolved = resolveNoteRefs(db, refs, { excludeNoteId: sourceId });
  if (resolved.length === 0) {
    return [];
  }

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO note_links (source_note_id, target_note_id, raw_ref, created_at)
    VALUES (?, ?, ?, ?)
  `);

  const inserted = [];
  for (const item of resolved) {
    if (item.targetNoteId === sourceId) continue;
    const result = insertStmt.run(sourceId, item.targetNoteId, item.rawRef, nowIso);
    if (result && Number(result.changes) > 0) {
      inserted.push({ targetNoteId: item.targetNoteId, rawRef: item.rawRef });
    }
  }

  return inserted;
}

export function wouldCreateQuoteCycle(db, sourceNoteId, quoteOfNoteId, maxHops = 32) {
  const targetId = toPositiveInt(quoteOfNoteId);
  if (!db || targetId === null) {
    return true;
  }

  const hasSource = sourceNoteId !== null && sourceNoteId !== undefined && sourceNoteId !== '';
  const sourceId = hasSource ? toPositiveInt(sourceNoteId) : null;
  if (hasSource && sourceId === null) {
    return true;
  }
  if (hasSource && targetId === sourceId) {
    return true;
  }

  const limit = Number.isInteger(maxHops) && maxHops > 0 ? maxHops : 32;
  const lookupStmt = db.prepare('SELECT quote_of_note_id FROM notes WHERE id = ?');
  const visited = new Set();
  let currentId = targetId;
  let hops = 0;

  while (currentId !== null) {
    if (hasSource && currentId === sourceId) {
      return true;
    }
    if (visited.has(currentId)) {
      return true;
    }
    if (hops >= limit) {
      return true;
    }

    visited.add(currentId);
    const row = lookupStmt.get(currentId);
    if (!row || row.quote_of_note_id === null || row.quote_of_note_id === undefined) {
      break;
    }

    const nextId = toPositiveInt(row.quote_of_note_id);
    if (nextId === null) {
      break;
    }

    currentId = nextId;
    hops += 1;
  }

  return false;
}

export function resolveThreadAssignment(db, { authorId, threadId = null, continueFromNoteId = null } = {}) {
  const cleanAuthorId = toPositiveInt(authorId);
  if (!db || cleanAuthorId === null) {
    return { ok: false, status: 401, error: '请先登录' };
  }

  const hasContinue = continueFromNoteId !== null && continueFromNoteId !== undefined && continueFromNoteId !== '';
  const hasThreadId = threadId !== null && threadId !== undefined && threadId !== '';

  if (!hasContinue && !hasThreadId) {
    return { ok: true, threadId: null, threadPosition: null };
  }

  const statsStmt = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN author_id != ? THEN 1 ELSE 0 END) AS foreign_count,
      MAX(COALESCE(thread_position, 0)) AS max_pos
    FROM notes
    WHERE thread_id = ?
  `);

  if (hasContinue) {
    const baseId = toPositiveInt(continueFromNoteId);
    if (baseId === null) {
      return { ok: false, status: 400, error: '无效的续写源笔记 ID' };
    }

    const baseNote = db
      .prepare('SELECT id, author_id, thread_id, thread_position FROM notes WHERE id = ?')
      .get(baseId);

    if (!baseNote) {
      return { ok: false, status: 404, error: '续写目标笔记不存在' };
    }

    if (Number(baseNote.author_id) !== cleanAuthorId) {
      return { ok: false, status: 403, error: '仅可续写自己的长线程笔记' };
    }

    let resolvedThreadId = toPositiveInt(baseNote.thread_id);
    if (resolvedThreadId === null) {
      resolvedThreadId = Number(baseNote.id);
      db.prepare('UPDATE notes SET thread_id = ?, thread_position = 1 WHERE id = ? AND thread_id IS NULL').run(
        resolvedThreadId,
        resolvedThreadId
      );
    }

    if (hasThreadId) {
      const explicitThreadId = toPositiveInt(threadId);
      if (explicitThreadId === null || explicitThreadId !== resolvedThreadId) {
        return { ok: false, status: 400, error: '线程 ID 与续写源笔记不匹配' };
      }
    }

    const stats = statsStmt.get(cleanAuthorId, resolvedThreadId);
    if (Number(stats?.foreign_count || 0) > 0) {
      return { ok: false, status: 403, error: '仅可续写自己的长线程笔记' };
    }

    const basePos = Math.max(1, Number(stats?.max_pos || 0), Number(stats?.total || 0));
    return {
      ok: true,
      threadId: resolvedThreadId,
      threadPosition: basePos + 1,
    };
  }

  const explicitThreadId = toPositiveInt(threadId);
  if (explicitThreadId === null) {
    return { ok: false, status: 400, error: '无效的线程 ID' };
  }

  const stats = statsStmt.get(cleanAuthorId, explicitThreadId);
  if (Number(stats?.total || 0) === 0) {
    return { ok: false, status: 404, error: '目标线程不存在' };
  }

  if (Number(stats?.foreign_count || 0) > 0) {
    return { ok: false, status: 403, error: '仅可续写自己的长线程笔记' };
  }

  const maxPos = Math.max(Number(stats?.max_pos || 0), Number(stats?.total || 0));
  return {
    ok: true,
    threadId: explicitThreadId,
    threadPosition: maxPos + 1,
  };
}

function truncateVisualTitle(title, maxUnits) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  let units = 0;
  let result = '';
  for (const ch of clean) {
    const code = ch.codePointAt(0) || 0;
    const width = code > 0x2e7f ? 2 : 1;
    if (units + width > maxUnits) {
      return `${result.trimEnd()}…`;
    }
    result += ch;
    units += width;
  }

  return result;
}

function normalizeCap(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  return Number.isInteger(num) && num >= 0 ? num : fallback;
}

export function buildLocalLinkGraph(centerNote, references = [], backlinks = [], options = {}) {
  const maxBacklinks = normalizeCap(options.maxBacklinks, 6);
  const maxReferences = normalizeCap(options.maxReferences, 6);
  const maxMutual = normalizeCap(options.maxMutual, 4);

  const padX = 24;
  const padY = 24;
  const nodeW = 176;
  const nodeH = 38;
  const centerW = 200;
  const centerH = 46;
  const rowGap = 14;
  const mutualGapX = 16;
  const mutualGapY = 28;
  const baseWidth = Math.max(640, normalizeCap(options.width, 760));
  const minHeight = 140;

  const centerId = toPositiveInt(centerNote?.id);
  if (centerId === null) {
    return {
      width: baseWidth,
      height: minHeight,
      nodes: [],
      edges: [],
      hasLinks: false,
    };
  }

  const centerTitle = String(centerNote.title ?? '').trim() || `#${centerId}`;

  const visited = new Map();
  visited.set(centerId, {
    id: centerId,
    title: centerTitle,
    role: 'center',
    relation: 'center',
    hasOut: false,
    hasIn: false,
  });

  if (Array.isArray(references)) {
    for (const item of references) {
      const id = toPositiveInt(item?.id);
      if (id === null || id === centerId) continue;

      const existing = visited.get(id);
      if (!existing) {
        visited.set(id, {
          id,
          title: String(item.title ?? '').trim() || `#${id}`,
          role: 'reference',
          relation: 'reference',
          hasOut: true,
          hasIn: false,
        });
      } else if (existing.role !== 'center') {
        existing.hasOut = true;
        if (existing.hasIn) {
          existing.role = 'mutual';
          existing.relation = 'mutual';
        }
      }
    }
  }

  if (Array.isArray(backlinks)) {
    for (const item of backlinks) {
      const id = toPositiveInt(item?.id);
      if (id === null || id === centerId) continue;

      const existing = visited.get(id);
      if (!existing) {
        visited.set(id, {
          id,
          title: String(item.title ?? '').trim() || `#${id}`,
          role: 'backlink',
          relation: 'backlink',
          hasOut: false,
          hasIn: true,
        });
      } else if (existing.role !== 'center') {
        existing.hasIn = true;
        if (existing.hasOut) {
          existing.role = 'mutual';
          existing.relation = 'mutual';
        }
      }
    }
  }

  const backlinkList = [];
  const referenceList = [];
  const mutualList = [];

  for (const entry of visited.values()) {
    if (entry.role === 'backlink') backlinkList.push(entry);
    else if (entry.role === 'reference') referenceList.push(entry);
    else if (entry.role === 'mutual') mutualList.push(entry);
  }

  const hasLinks = backlinkList.length + referenceList.length + mutualList.length > 0;

  const displayedBacklinks = backlinkList.slice(0, maxBacklinks);
  const displayedReferences = referenceList.slice(0, maxReferences);
  const displayedMutual = mutualList.slice(0, maxMutual);

  const topCount = Math.ceil(displayedMutual.length / 2);
  const topMutual = displayedMutual.slice(0, topCount);
  const bottomMutual = displayedMutual.slice(topCount);

  const maxMutualRowCount = Math.max(topMutual.length, bottomMutual.length);
  const mutualRowWidth =
    maxMutualRowCount > 0 ? maxMutualRowCount * nodeW + (maxMutualRowCount - 1) * mutualGapX : 0;
  const width = Math.max(baseWidth, mutualRowWidth + padX * 2);

  const topBandH = topMutual.length > 0 ? nodeH + mutualGapY : 0;
  const bottomBandH = bottomMutual.length > 0 ? nodeH + mutualGapY : 0;

  const maxSideRows = Math.max(displayedBacklinks.length, displayedReferences.length, 1);
  const sideStackH = maxSideRows * nodeH + (maxSideRows - 1) * rowGap;
  const middleBandH = Math.max(centerH, sideStackH);

  const contentHeight = padY + topBandH + middleBandH + bottomBandH + padY;
  const height = Math.max(minHeight, contentHeight);
  const verticalShift = Math.round((height - contentHeight) / 2);

  const middleTopY = padY + verticalShift + topBandH;
  const centerX = Math.round((width - centerW) / 2);
  const centerY = Math.round(middleTopY + (middleBandH - centerH) / 2);

  const leftX = padX;
  const rightX = width - padX - nodeW;

  const nodes = [
    {
      id: centerId,
      title: centerTitle,
      shortTitle: truncateVisualTitle(centerTitle, 18),
      role: 'center',
      relation: 'center',
      x: centerX,
      y: centerY,
      w: centerW,
      h: centerH,
    },
  ];
  const edges = [];

  if (displayedBacklinks.length > 0) {
    const stackH = displayedBacklinks.length * nodeH + (displayedBacklinks.length - 1) * rowGap;
    const startY = Math.round(middleTopY + (middleBandH - stackH) / 2);
    displayedBacklinks.forEach((item, index) => {
      nodes.push({
        id: item.id,
        title: item.title,
        shortTitle: truncateVisualTitle(item.title, 16),
        role: 'backlink',
        relation: 'backlink',
        x: leftX,
        y: startY + index * (nodeH + rowGap),
        w: nodeW,
        h: nodeH,
      });
      edges.push({
        fromId: item.id,
        toId: centerId,
        direction: 'in',
      });
    });
  }

  if (topMutual.length > 0) {
    const rowW = topMutual.length * nodeW + (topMutual.length - 1) * mutualGapX;
    const startX = Math.round((width - rowW) / 2);
    const y = padY + verticalShift;
    topMutual.forEach((item, index) => {
      nodes.push({
        id: item.id,
        title: item.title,
        shortTitle: truncateVisualTitle(item.title, 16),
        role: 'mutual',
        relation: 'mutual',
        x: startX + index * (nodeW + mutualGapX),
        y,
        w: nodeW,
        h: nodeH,
      });
      edges.push({
        fromId: centerId,
        toId: item.id,
        direction: 'mutual',
      });
    });
  }

  if (bottomMutual.length > 0) {
    const rowW = bottomMutual.length * nodeW + (bottomMutual.length - 1) * mutualGapX;
    const startX = Math.round((width - rowW) / 2);
    const y = middleTopY + middleBandH + mutualGapY;
    bottomMutual.forEach((item, index) => {
      nodes.push({
        id: item.id,
        title: item.title,
        shortTitle: truncateVisualTitle(item.title, 16),
        role: 'mutual',
        relation: 'mutual',
        x: startX + index * (nodeW + mutualGapX),
        y,
        w: nodeW,
        h: nodeH,
      });
      edges.push({
        fromId: centerId,
        toId: item.id,
        direction: 'mutual',
      });
    });
  }

  if (displayedReferences.length > 0) {
    const stackH = displayedReferences.length * nodeH + (displayedReferences.length - 1) * rowGap;
    const startY = Math.round(middleTopY + (middleBandH - stackH) / 2);
    displayedReferences.forEach((item, index) => {
      nodes.push({
        id: item.id,
        title: item.title,
        shortTitle: truncateVisualTitle(item.title, 16),
        role: 'reference',
        relation: 'reference',
        x: rightX,
        y: startY + index * (nodeH + rowGap),
        w: nodeW,
        h: nodeH,
      });
      edges.push({
        fromId: centerId,
        toId: item.id,
        direction: 'out',
      });
    });
  }

  return {
    width,
    height,
    nodes,
    edges,
    hasLinks,
  };
}

export function getNoteGraphContext(db, noteId) {
  const cleanId = toPositiveInt(noteId);
  if (!db || cleanId === null) {
    return {
      references: [],
      backlinks: [],
      graph: buildLocalLinkGraph(null, [], []),
    };
  }

  const centerRow = db
    .prepare('SELECT id, title, author_username FROM notes WHERE id = ?')
    .get(cleanId);

  if (!centerRow) {
    return {
      references: [],
      backlinks: [],
      graph: buildLocalLinkGraph(null, [], []),
    };
  }

  const centerNote = {
    id: Number(centerRow.id),
    title: String(centerRow.title ?? ''),
    authorUsername: String(centerRow.author_username ?? ''),
  };

  const refRows = db
    .prepare(
      `SELECT
         n.id AS id,
         n.title AS title,
         n.author_username AS author_username,
         nl.raw_ref AS raw_ref,
         nl.created_at AS created_at
       FROM note_links nl
       INNER JOIN notes n ON n.id = nl.target_note_id
       WHERE nl.source_note_id = ?
         AND nl.target_note_id != ?
       ORDER BY nl.created_at ASC, nl.target_note_id ASC`
    )
    .all(cleanId, cleanId);

  const references = refRows.map((row) => ({
    id: Number(row.id),
    title: String(row.title ?? ''),
    authorUsername: String(row.author_username ?? ''),
    rawRef: String(row.raw_ref ?? ''),
    createdAt: String(row.created_at ?? ''),
  }));

  const backlinkRows = db
    .prepare(
      `SELECT
         n.id AS id,
         n.title AS title,
         n.author_username AS author_username,
         nl.raw_ref AS raw_ref,
         n.created_at AS created_at
       FROM note_links nl
       INNER JOIN notes n ON n.id = nl.source_note_id
       WHERE nl.target_note_id = ?
         AND nl.source_note_id != ?
       ORDER BY n.created_at DESC, nl.source_note_id DESC`
    )
    .all(cleanId, cleanId);

  const backlinks = backlinkRows.map((row) => ({
    id: Number(row.id),
    title: String(row.title ?? ''),
    authorUsername: String(row.author_username ?? ''),
    rawRef: String(row.raw_ref ?? ''),
    createdAt: String(row.created_at ?? ''),
  }));

  const graph = buildLocalLinkGraph(centerNote, references, backlinks);

  return {
    references,
    backlinks,
    graph,
  };
}
