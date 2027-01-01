import { runInTransaction } from './db.js';
import { extractPlainSummary } from './markdown.js';
import { syncNoteLinks } from './links.js';
import { syncNoteFts } from './search.js';

const MAX_LCS_CELLS = 250000;
const HYDRATE_CHUNK_SIZE = 400;

function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function splitLinesForDiff(text) {
  const normalized = normalizeNewlines(text);
  if (normalized.length === 0) return [];
  return normalized.split('\n');
}

function parseTagsJson(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((t) => String(t).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function normalizeTagList(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of tags) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function formatRevisionRow(row, fallbackUsername = null) {
  if (!row) return null;
  return {
    id: Number(row.id),
    noteId: Number(row.note_id),
    revisionNumber: Number(row.revision_number),
    title: row.title,
    content: row.content,
    tags: parseTagsJson(row.tags_json),
    summary: row.summary || '',
    editorUserId: row.editor_user_id != null ? Number(row.editor_user_id) : null,
    editorUsername: row.editor_username || fallbackUsername || null,
    createdAt: row.created_at,
  };
}

/**
 * Pure zero-dependency deterministic line-level diff engine.
 * Trims common prefix/suffix first, runs bottom-up LCS DP on the middle slice,
 * and falls back safely to linear remove/add when m * n > 250000 to avoid OOM.
 */
export function computeLineDiff(oldText, newText, { contextLines = 3 } = {}) {
  const oldLines = splitLinesForDiff(oldText);
  const newLines = splitLinesForDiff(newText);

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(oldLines.length - prefix, newLines.length - prefix);
  while (
    suffix < maxSuffix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const rawOps = [];
  for (let i = 0; i < prefix; i += 1) {
    rawOps.push({ type: 'equal', text: oldLines[i] });
  }

  const oldMidStart = prefix;
  const oldMidEnd = oldLines.length - suffix;
  const newMidStart = prefix;
  const newMidEnd = newLines.length - suffix;
  const m = oldMidEnd - oldMidStart;
  const n = newMidEnd - newMidStart;

  if (m === 0 && n > 0) {
    for (let j = newMidStart; j < newMidEnd; j += 1) {
      rawOps.push({ type: 'add', text: newLines[j] });
    }
  } else if (n === 0 && m > 0) {
    for (let i = oldMidStart; i < oldMidEnd; i += 1) {
      rawOps.push({ type: 'remove', text: oldLines[i] });
    }
  } else if (m > 0 && n > 0) {
    if (m * n <= MAX_LCS_CELLS) {
      const stride = n + 1;
      const dp = new Int32Array((m + 1) * stride);
      for (let i = m - 1; i >= 0; i -= 1) {
        const oldLine = oldLines[oldMidStart + i];
        const rowOffset = i * stride;
        const nextRowOffset = (i + 1) * stride;
        for (let j = n - 1; j >= 0; j -= 1) {
          if (oldLine === newLines[newMidStart + j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldLines[oldMidStart + i] === newLines[newMidStart + j]) {
          rawOps.push({ type: 'equal', text: oldLines[oldMidStart + i] });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
          rawOps.push({ type: 'remove', text: oldLines[oldMidStart + i] });
          i += 1;
        } else {
          rawOps.push({ type: 'add', text: newLines[newMidStart + j] });
          j += 1;
        }
      }
      while (i < m) {
        rawOps.push({ type: 'remove', text: oldLines[oldMidStart + i] });
        i += 1;
      }
      while (j < n) {
        rawOps.push({ type: 'add', text: newLines[newMidStart + j] });
        j += 1;
      }
    } else {
      // Safe O(m + n) linear fallback for huge diffs so memory stays bounded
      for (let i = oldMidStart; i < oldMidEnd; i += 1) {
        rawOps.push({ type: 'remove', text: oldLines[i] });
      }
      for (let j = newMidStart; j < newMidEnd; j += 1) {
        rawOps.push({ type: 'add', text: newLines[j] });
      }
    }
  }

  for (let i = oldLines.length - suffix; i < oldLines.length; i += 1) {
    rawOps.push({ type: 'equal', text: oldLines[i] });
  }

  let oldLineNo = 1;
  let newLineNo = 1;
  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;

  const lines = rawOps.map((op) => {
    if (op.type === 'equal') {
      unchangedLines += 1;
      return {
        type: 'equal',
        text: op.text,
        oldLine: oldLineNo++,
        newLine: newLineNo++,
      };
    }
    if (op.type === 'remove') {
      removedLines += 1;
      return {
        type: 'remove',
        text: op.text,
        oldLine: oldLineNo++,
        newLine: null,
      };
    }
    addedLines += 1;
    return {
      type: 'add',
      text: op.text,
      oldLine: null,
      newLine: newLineNo++,
    };
  });

  const ctx = Math.max(0, Number.isFinite(Number(contextLines)) ? Math.floor(Number(contextLines)) : 3);
  const changedIndices = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].type !== 'equal') changedIndices.push(i);
  }

  const hunks = [];
  if (changedIndices.length > 0) {
    const ranges = [];
    for (const idx of changedIndices) {
      const start = Math.max(0, idx - ctx);
      const end = Math.min(lines.length - 1, idx + ctx);
      if (ranges.length === 0 || start > ranges[ranges.length - 1][1] + 1) {
        ranges.push([start, end]);
      } else {
        ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], end);
      }
    }

    for (const [start, end] of ranges) {
      const hunkLines = lines.slice(start, end + 1);
      let oldCount = 0;
      let newCount = 0;
      let firstOld = null;
      let firstNew = null;
      for (const entry of hunkLines) {
        if (entry.oldLine !== null) {
          if (firstOld === null) firstOld = entry.oldLine;
          oldCount += 1;
        }
        if (entry.newLine !== null) {
          if (firstNew === null) firstNew = entry.newLine;
          newCount += 1;
        }
      }
      if (firstOld === null) {
        let prevOld = 0;
        for (let k = start - 1; k >= 0; k -= 1) {
          if (lines[k].oldLine !== null) {
            prevOld = lines[k].oldLine;
            break;
          }
        }
        firstOld = prevOld;
      }
      if (firstNew === null) {
        let prevNew = 0;
        for (let k = start - 1; k >= 0; k -= 1) {
          if (lines[k].newLine !== null) {
            prevNew = lines[k].newLine;
            break;
          }
        }
        firstNew = prevNew;
      }

      hunks.push({
        oldStart: firstOld,
        oldLines: oldCount,
        newStart: firstNew,
        newLines: newCount,
        lines: hunkLines,
      });
    }
  }

  return {
    lines,
    hunks,
    added_lines: addedLines,
    removed_lines: removedLines,
    unchanged_lines: unchangedLines,
    changed: addedLines > 0 || removedLines > 0,
  };
}

export function recordNoteRevision(
  db,
  { noteId, title, content, tags, summary, editorUserId, createdAt }
) {
  const id = Number(noteId);
  const normalizedTags = normalizeTagList(tags);
  const tagsJson = JSON.stringify(normalizedTags);
  const revSummary =
    typeof summary === 'string' && summary.length > 0
      ? summary
      : extractPlainSummary(content || '');
  const timestamp = createdAt || new Date().toISOString();
  const editorId =
    editorUserId !== null && editorUserId !== undefined && Number.isFinite(Number(editorUserId))
      ? Number(editorUserId)
      : null;

  const nextRow = db
    .prepare(
      'SELECT COALESCE(MAX(revision_number), 0) + 1 AS next_rev FROM note_revisions WHERE note_id = ?'
    )
    .get(id);
  const revisionNumber = Number(nextRow?.next_rev || 1);

  const info = db
    .prepare(
      `INSERT INTO note_revisions
         (note_id, revision_number, title, content, tags_json, summary, editor_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, revisionNumber, String(title ?? ''), String(content ?? ''), tagsJson, revSummary, editorId, timestamp);

  const inserted = db
    .prepare(
      `SELECT r.*, u.username AS editor_username
       FROM note_revisions r
       LEFT JOIN users u ON u.id = r.editor_user_id
       WHERE r.id = ?`
    )
    .get(Number(info.lastInsertRowid));

  return formatRevisionRow(inserted);
}

export function ensureBaselineRevisionForNote(db, noteId) {
  const id = Number(noteId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;

  const existing = db
    .prepare('SELECT id FROM note_revisions WHERE note_id = ? LIMIT 1')
    .get(id);
  if (existing) return null;

  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
  if (!note) return null;

  const tags = db
    .prepare('SELECT tag FROM note_tags WHERE note_id = ? ORDER BY position ASC')
    .all(id)
    .map((r) => r.tag);

  db.prepare(
    `INSERT OR IGNORE INTO note_revisions
       (note_id, revision_number, title, content, tags_json, summary, editor_user_id, created_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    note.title,
    note.content,
    JSON.stringify(normalizeTagList(tags)),
    note.summary || extractPlainSummary(note.content || ''),
    note.author_id ?? null,
    note.created_at
  );

  const created = db
    .prepare(
      `SELECT r.*, u.username AS editor_username
       FROM note_revisions r
       LEFT JOIN users u ON u.id = r.editor_user_id
       WHERE r.note_id = ? AND r.revision_number = 1`
    )
    .get(id);

  return formatRevisionRow(created, note.author_username);
}

export function hydrateRevisionCountsByNoteIds(db, noteIds) {
  const map = new Map();
  const uniqueIds = [
    ...new Set(
      (noteIds || [])
        .map((id) => Number(id))
        .filter((id) => Number.isSafeInteger(id) && id > 0)
    ),
  ];
  for (const id of uniqueIds) {
    map.set(id, 1);
  }
  if (uniqueIds.length === 0) return map;

  for (let i = 0; i < uniqueIds.length; i += HYDRATE_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + HYDRATE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT note_id, COUNT(*) AS count
         FROM note_revisions
         WHERE note_id IN (${placeholders})
         GROUP BY note_id`
      )
      .all(...chunk);
    for (const row of rows) {
      map.set(Number(row.note_id), Math.max(1, Number(row.count)));
    }
  }
  return map;
}

export function listNoteRevisions(db, noteId) {
  const id = Number(noteId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;

  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
  if (!note) return null;

  ensureBaselineRevisionForNote(db, id);

  const rows = db
    .prepare(
      `SELECT r.*, u.username AS editor_username
       FROM note_revisions r
       LEFT JOIN users u ON u.id = r.editor_user_id
       WHERE r.note_id = ?
       ORDER BY r.revision_number ASC, r.id ASC`
    )
    .all(id);

  const currentRevisionNumber =
    rows.length > 0 ? Number(rows[rows.length - 1].revision_number) : 1;

  const itemsAsc = rows.map((row, index) => {
    const prevContent = index === 0 ? '' : rows[index - 1].content;
    const vsPrev = computeLineDiff(prevContent, row.content, { contextLines: 0 });
    const vsCurrent = computeLineDiff(row.content, note.content, { contextLines: 0 });
    const revNum = Number(row.revision_number);

    return {
      id: Number(row.id),
      noteId: Number(row.note_id),
      revisionNumber: revNum,
      title: row.title,
      summary: row.summary || '',
      tags: parseTagsJson(row.tags_json),
      editorUserId: row.editor_user_id != null ? Number(row.editor_user_id) : null,
      editorUsername: row.editor_username || note.author_username || null,
      createdAt: row.created_at,
      isCurrent: revNum === currentRevisionNumber,
      added_lines: vsPrev.added_lines,
      removed_lines: vsPrev.removed_lines,
      vsCurrentAddedLines: vsCurrent.added_lines,
      vsCurrentRemovedLines: vsCurrent.removed_lines,
      vsCurrent: {
        added_lines: vsCurrent.added_lines,
        removed_lines: vsCurrent.removed_lines,
        changed: vsCurrent.changed,
      },
    };
  });

  const revisions = itemsAsc.slice().reverse();

  return {
    noteId: Number(note.id),
    currentRevisionNumber,
    totalRevisions: revisions.length,
    revisions,
  };
}

function buildTagsDiff(beforeTags, afterTags) {
  const before = normalizeTagList(beforeTags);
  const after = normalizeTagList(afterTags);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const added = after.filter((t) => !beforeSet.has(t));
  const removed = before.filter((t) => !afterSet.has(t));
  const changed =
    before.length !== after.length ||
    before.some((tag, idx) => tag !== after[idx]);
  return {
    changed,
    before,
    after,
    added,
    removed,
  };
}

export function getRevisionDiff(db, noteId, revId, { compare = 'prev' } = {}) {
  const nId = Number(noteId);
  const rId = Number(revId);
  if (!Number.isSafeInteger(nId) || nId <= 0) {
    return { ok: false, status: 404, error: '笔记不存在' };
  }
  if (!Number.isSafeInteger(rId) || rId <= 0) {
    return { ok: false, status: 404, error: '历史版本不存在' };
  }

  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(nId);
  if (!note) {
    return { ok: false, status: 404, error: '笔记不存在' };
  }

  ensureBaselineRevisionForNote(db, nId);

  const targetRow = db
    .prepare(
      `SELECT r.*, u.username AS editor_username
       FROM note_revisions r
       LEFT JOIN users u ON u.id = r.editor_user_id
       WHERE r.id = ? AND r.note_id = ?`
    )
    .get(rId, nId);

  if (!targetRow) {
    return { ok: false, status: 404, error: '历史版本不存在' };
  }

  const compareTarget = compare === 'current' ? 'current' : 'prev';
  const targetRevision = formatRevisionRow(targetRow, note.author_username);

  let baseRevision = null;
  let beforeTitle = '';
  let afterTitle = targetRevision.title;
  let beforeTags = [];
  let afterTags = targetRevision.tags;
  let beforeContent = '';
  let afterContent = targetRevision.content;

  if (compareTarget === 'current') {
    const currentTags = db
      .prepare('SELECT tag FROM note_tags WHERE note_id = ? ORDER BY position ASC')
      .all(nId)
      .map((r) => r.tag);
    const latestRow = db
      .prepare(
        `SELECT r.*, u.username AS editor_username
         FROM note_revisions r
         LEFT JOIN users u ON u.id = r.editor_user_id
         WHERE r.note_id = ?
         ORDER BY r.revision_number DESC, r.id DESC
         LIMIT 1`
      )
      .get(nId);

    baseRevision = latestRow
      ? {
          ...formatRevisionRow(latestRow, note.author_username),
          title: note.title,
          content: note.content,
          tags: normalizeTagList(currentTags),
          summary: note.summary || '',
        }
      : {
          id: null,
          noteId: Number(note.id),
          revisionNumber: 1,
          title: note.title,
          content: note.content,
          tags: normalizeTagList(currentTags),
          summary: note.summary || '',
          editorUserId: note.author_id ?? null,
          editorUsername: note.author_username || null,
          createdAt: note.updated_at || note.created_at,
        };

    beforeTitle = targetRevision.title;
    afterTitle = note.title;
    beforeTags = targetRevision.tags;
    afterTags = normalizeTagList(currentTags);
    beforeContent = targetRevision.content;
    afterContent = note.content;
  } else {
    const prevRow = db
      .prepare(
        `SELECT r.*, u.username AS editor_username
         FROM note_revisions r
         LEFT JOIN users u ON u.id = r.editor_user_id
         WHERE r.note_id = ? AND r.revision_number < ?
         ORDER BY r.revision_number DESC, r.id DESC
         LIMIT 1`
      )
      .get(nId, targetRevision.revisionNumber);

    if (prevRow) {
      baseRevision = formatRevisionRow(prevRow, note.author_username);
      beforeTitle = baseRevision.title;
      beforeTags = baseRevision.tags;
      beforeContent = baseRevision.content;
    }
  }

  const diff = computeLineDiff(beforeContent, afterContent);
  const titleDiff = {
    changed: beforeTitle !== afterTitle,
    before: beforeTitle,
    after: afterTitle,
  };
  const tagsDiff = buildTagsDiff(beforeTags, afterTags);

  return {
    ok: true,
    noteId: Number(note.id),
    compareTarget,
    revision: targetRevision,
    baseRevision,
    titleDiff,
    tagsDiff,
    diff,
    added_lines: diff.added_lines,
    removed_lines: diff.removed_lines,
  };
}

export function rollbackNoteToRevision(db, { noteId, revId, userId, nowIso }) {
  const nId = Number(noteId);
  const rId = Number(revId);
  if (!Number.isSafeInteger(nId) || nId <= 0) {
    return { ok: false, status: 404, error: '笔记不存在' };
  }
  if (!Number.isSafeInteger(rId) || rId <= 0) {
    return { ok: false, status: 404, error: '历史版本不存在' };
  }

  const timestamp = nowIso || new Date().toISOString();

  return runInTransaction(db, () => {
    const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(nId);
    if (!note) {
      return { ok: false, status: 404, error: '笔记不存在' };
    }
    if (Number(note.author_id) !== Number(userId)) {
      return { ok: false, status: 403, error: '仅笔记作者可回滚历史版本' };
    }

    ensureBaselineRevisionForNote(db, nId);

    const rev = db
      .prepare('SELECT * FROM note_revisions WHERE id = ? AND note_id = ?')
      .get(rId, nId);
    if (!rev) {
      return { ok: false, status: 404, error: '历史版本不存在' };
    }

    const tags = parseTagsJson(rev.tags_json);
    const summary = extractPlainSummary(rev.content || '');

    db.prepare(
      'UPDATE notes SET title = ?, content = ?, summary = ?, updated_at = ? WHERE id = ?'
    ).run(rev.title, rev.content, summary, timestamp, nId);

    db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(nId);
    const insertTag = db.prepare(
      'INSERT OR IGNORE INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
    );
    tags.forEach((tag, position) => {
      insertTag.run(nId, tag, tag.toLowerCase(), position);
    });

    syncNoteLinks(db, nId, rev.content || '', timestamp);
    syncNoteFts(db, nId);

    const newRev = recordNoteRevision(db, {
      noteId: nId,
      title: rev.title,
      content: rev.content,
      tags,
      summary,
      editorUserId: Number(userId),
      createdAt: timestamp,
    });

    return {
      ok: true,
      revision: newRev,
      rolledBackFromRevisionNumber: Number(rev.revision_number),
      totalRevisions: newRev.revisionNumber,
    };
  });
}
