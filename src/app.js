import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, runInTransaction } from './db.js';
import { seedIfEmpty, ensureSeedRevisions, PRESET_TAGS, RECOMMENDED_TAGS } from './seed.js';
import {
  recordNoteRevision,
  ensureBaselineRevisionForNote,
  hydrateRevisionCountsByNoteIds,
  listNoteRevisions,
  getRevisionDiff,
  rollbackNoteToRevision,
} from './revisions.js';
import {
  resolveUploadsDir,
  ensureUploadsDir,
  validateAndInspectImage,
  parseMultipartImages,
  safeUnlinkUpload,
  resolveSafeUploadPath,
} from './images.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  getSessionUser,
  deleteSession,
  parseCookies,
  SESSION_COOKIE,
  VISITOR_COOKIE,
  sessionCookie,
  expiredSessionCookie,
  ensureVisitorId,
} from './auth.js';
import {
  validateAuthInput,
  validateNoteInput,
  validateCommentInput,
  validateBookmarkFolderInput,
  validateBookmarkUpdateInput,
} from './validation.js';
import { extractPlainSummary } from './markdown.js';
import {
  escapeLike,
  parseQuery,
  scoreNote,
  parseSearchDsl,
  syncNoteFts,
  deleteNoteFts,
  ensureNotesFtsSynced,
  searchNotesHybrid,
} from './search.js';
import { rankForYouNotes } from './recommend.js';
import { createRealtimeHub } from './realtime.js';
import {
  getBlockRelation,
  setUserBlock,
  getTotalDmUnread,
  listConversations,
  getConversationMessages,
  getMessageByIdAuthorized,
  sendDirectMessage,
  markConversationRead,
} from './dm.js';
import {
  syncNoteLinks,
  wouldCreateQuoteCycle,
  resolveThreadAssignment,
  getNoteGraphContext,
  QUOTE_TOMBSTONE_TEXT,
} from './links.js';
import {
  createPollForNote,
  hydratePollsByNoteIds,
  voteOnNotePoll,
  createCommunityNote,
  voteCommunityNote,
  respondToCommunityNote,
  deleteCommunityNote,
  hydrateCommunityNoteSummaryByNoteIds,
  getCommunityNotesForDetail,
} from './consensus.js';

const MAX_BODY_BYTES = 256 * 1024;
const SHARED_MARKDOWN_PATH = fileURLToPath(new URL('./markdown.js', import.meta.url));
const SHARED_CARD_EXPORT_PATH = fileURLToPath(new URL('./card-export.js', import.meta.url));
const SHARED_COMMAND_PALETTE_PATH = fileURLToPath(new URL('./command-palette.js', import.meta.url));
const SHARED_MOTION_PATH = fileURLToPath(new URL('./motion.js', import.meta.url));
const PRESET_BY_NORM = new Map(PRESET_TAGS.map((tag) => [tag.toLowerCase(), tag]));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, payload, cookies = []) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (cookies.length) headers['Set-Cookie'] = cookies;
  res.writeHead(status, headers);
  if (res.req?.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        resolve({ ok: false, status: 413, error: '请求体过大' });
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({ ok: true, data: {} });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve({ ok: true, data: parsed && typeof parsed === 'object' ? parsed : {} });
      } catch {
        resolve({ ok: false, status: 400, error: '请求体不是有效的 JSON' });
      }
    });

    req.on('error', () => {
      resolve({ ok: false, status: 400, error: '读取请求体失败' });
    });
  });
}

const DEFAULT_BOOKMARK_FOLDER_NAME = '默认收藏';
const DEFAULT_BOOKMARK_FOLDER_NAME_NORM = DEFAULT_BOOKMARK_FOLDER_NAME.toLowerCase();

function isUniqueConstraintError(err) {
  return (
    err &&
    typeof err.message === 'string' &&
    err.message.includes('UNIQUE constraint failed')
  );
}

function formatBookmarkFolder(row, noteCount = row.note_count ?? 0) {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.is_default === 1,
    noteCount,
    createdAt: row.created_at,
  };
}

function truncateExcerpt(text, maxLength = 80) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  const chars = Array.from(normalized);
  if (chars.length <= maxLength) return normalized;
  return `${chars.slice(0, maxLength - 1).join('')}…`;
}

function buildNotificationMessage(row) {
  const username = row.actor_username || '用户';
  const noteTitle = row.note_title || '';
  switch (row.type) {
    case 'note_like':
      return row.actor_count > 1
        ? `${username} 等 ${row.actor_count} 人点赞了你的笔记《${noteTitle}》`
        : `${username} 点赞了你的笔记《${noteTitle}》`;
    case 'note_bookmark':
      return `${username} 收藏了你的笔记《${noteTitle}》`;
    case 'comment':
      return `${username} 评论了你的笔记《${noteTitle}》`;
    case 'reply':
      return `${username} 回复了你的评论`;
    case 'follow':
      return `${username} 关注了你`;
    default:
      return `${username} 有新的互动`;
  }
}

function formatNotification(row) {
  return {
    id: row.id,
    type: row.type,
    actor: { id: row.actor_id, username: row.actor_username },
    actorCount: row.actor_count,
    noteId: row.note_id ?? null,
    noteTitle: row.note_title ?? null,
    commentId: row.comment_id ?? null,
    commentRootId: row.comment_root_id ?? null,
    commentExcerpt: row.comment_content ? truncateExcerpt(row.comment_content, 80) : null,
    message: buildNotificationMessage(row),
    isRead: row.is_read === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatImage(row) {
  return {
    id: row.id,
    url: row.url,
    filename: row.filename,
    mimeType: row.mime_type,
    size: row.size_bytes,
    width: row.width,
    height: row.height,
    position: row.position,
    isSeed: Boolean(row.is_seed),
    createdAt: row.created_at,
  };
}

export function computeReadingMeta(content) {
  if (typeof content !== 'string' || !content.trim()) {
    return { char_count: 0, word_count: 0, estimated_minutes: 1 };
  }
  let text = content.replace(/\r\n?/g, '\n');
  // Strip fenced code delimiter lines (```lang / ~~~lang) while keeping readable code body
  text = text.replace(/^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/gm, '');
  // Unwrap Markdown images and links, preserving readable alt/label text
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Strip horizontal rules and table delimiter rows
  text = text.replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, '');
  text = text.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm, '');
  // Strip heading, blockquote, and list markers at line start
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
  text = text.replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, '');
  text = text.replace(/^[ \t]{0,3}(?:[-*+]|\d+[.)])[ \t]+/gm, '');
  // Strip inline formatting punctuation (backticks, bold/italic/strikethrough, table pipes)
  text = text.replace(/`+/g, '');
  text = text.replace(/(\*\*|__|~~|\*)/g, '');
  text = text.replace(/(^|[^\w])_+|_+([^\w]|$)/g, '$1$2');
  text = text.replace(/\|/g, ' ');

  const charCount = text.replace(/\s+/g, '').length;
  const cjkMatches = text.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = text.replace(/[\u3400-\u9FFF\uF900-\uFAFF]/g, ' ');
  const latinMatches = nonCjk.match(/[A-Za-z0-9_+#.-]+/g);
  const latinCount = latinMatches
    ? latinMatches.reduce((acc, token) => acc + (/[A-Za-z0-9]/.test(token) ? 1 : 0), 0)
    : 0;
  const wordCount = cjkCount + latinCount;
  const estimatedMinutes = Math.max(1, Math.ceil(wordCount / 300));

  return {
    char_count: charCount,
    word_count: wordCount,
    estimated_minutes: estimatedMinutes,
  };
}

function formatNote(
  row,
  tagsForNote,
  liked,
  commentCount = 0,
  bookmarkInfo = null,
  sessionUser = null,
  images = [],
  linkMeta = null
) {
  const bookmarkCount = bookmarkInfo ? bookmarkInfo.count : 0;
  const bookmarkedFolderIds = bookmarkInfo ? bookmarkInfo.folderIds : [];
  const bookmarked = bookmarkInfo ? Boolean(bookmarkInfo.bookmarked) : false;
  const canManage = Boolean(sessionUser && sessionUser.id === row.author_id);
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    content: row.content,
    reading_meta: computeReadingMeta(row.content),
    authorId: row.author_id,
    authorUsername: row.author_username,
    tags: tagsForNote,
    likeCount: row.like_count,
    liked,
    commentCount,
    bookmarkCount,
    bookmarked,
    bookmarkedFolderIds,
    images,
    coverImage: images[0] || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
    canEdit: canManage,
    canDelete: canManage,
    threadId: row.thread_id ?? null,
    threadPosition: row.thread_position ?? null,
    threadCount: linkMeta ? linkMeta.threadCount : 0,
    quoteOfNoteId: row.quote_of_note_id ?? null,
    quoteCount: linkMeta ? linkMeta.quoteCount : 0,
    quotedNote: linkMeta ? linkMeta.quotedNote : null,
    poll: linkMeta ? (linkMeta.poll ?? null) : null,
    communityNoteSummary: linkMeta?.communityNoteSummary ?? {
      publishedCount: 0,
      topPublishedNote: null,
    },
    revisionCount: linkMeta ? Math.max(1, Number(linkMeta.revisionCount) || 1) : 1,
  };
}

function formatComment(row, liked, canDelete, includeReplies = false) {
  const formatted = {
    id: row.id,
    noteId: row.note_id,
    parentId: row.parent_id,
    rootId: row.root_id,
    authorId: row.author_id,
    authorUsername: row.author_username,
    replyToUserId: row.reply_to_user_id,
    replyToUsername: row.reply_to_username,
    content: row.content,
    likeCount: row.like_count,
    liked: Boolean(liked),
    canDelete: Boolean(canDelete),
    createdAt: row.created_at,
  };
  if (includeReplies) formatted.replies = [];
  return formatted;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function parsePositiveId(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parsePagination(url) {
  const rawLimit = url.searchParams.get('limit');
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== null && rawLimit !== '') {
    if (!/^\d+$/.test(rawLimit)) {
      return { ok: false, status: 400, error: '每页数量参数无效，请输入正整数' };
    }
    const parsedLimit = Number(rawLimit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
      return { ok: false, status: 400, error: '每页数量参数无效，请输入正整数' };
    }
    limit = Math.min(parsedLimit, MAX_LIMIT);
  }

  const rawOffset = url.searchParams.get('offset');
  let offset = 0;
  if (rawOffset !== null && rawOffset !== '') {
    if (!/^\d+$/.test(rawOffset)) {
      return { ok: false, status: 400, error: '分页偏移参数无效，请输入非负整数' };
    }
    const parsedOffset = Number(rawOffset);
    if (!Number.isSafeInteger(parsedOffset) || parsedOffset < 0) {
      return { ok: false, status: 400, error: '分页偏移参数无效，请输入非负整数' };
    }
    offset = parsedOffset;
  }

  return { ok: true, limit, offset };
}

function serveStaticFile(res, filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath);
  } catch {
    sendJson(res, 404, { error: '资源不存在' });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  if (res.req?.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(content);
}

export function createApp({ dbPath, publicDir, uploadsDir } = {}) {
  const db = openDatabase(dbPath);
  const resolvedUploadsDir = ensureUploadsDir(resolveUploadsDir(dbPath, uploadsDir));
  seedIfEmpty(db, { uploadsDir: resolvedUploadsDir });
  ensureSeedRevisions(db);
  ensureNotesFtsSynced(db);
  const realtimeHub = createRealtimeHub();
  const staticRoot = path.resolve(publicDir || path.join(process.cwd(), 'public'));

  const selectNoteById = db.prepare('SELECT * FROM notes WHERE id = ?');
  const selectTagsForNote = db.prepare(
    'SELECT tag FROM note_tags WHERE note_id = ? ORDER BY position ASC'
  );
  const selectUserById = db.prepare(
    'SELECT id, username, bio, created_at FROM users WHERE id = ?'
  );
  const selectFollowRow = db.prepare(
    'SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?'
  );
  const insertFollow = db.prepare(
    'INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
  );
  const deleteFollow = db.prepare(
    'DELETE FROM follows WHERE follower_id = ? AND following_id = ?'
  );
  const selectFollowerCountByUser = db.prepare(
    'SELECT COUNT(*) AS count FROM follows WHERE following_id = ?'
  );
  const selectFollowingCountByUser = db.prepare(
    'SELECT COUNT(*) AS count FROM follows WHERE follower_id = ?'
  );
  const selectAuthorPostCount = db.prepare(
    'SELECT COUNT(*) AS count FROM notes WHERE author_id = ?'
  );
  const selectAuthorLikeReceivedCount = db.prepare(
    'SELECT COALESCE(SUM(like_count), 0) AS count FROM notes WHERE author_id = ?'
  );
  const selectUserLikeGivenCount = db.prepare(
    `SELECT COUNT(*) AS count
     FROM note_likes nl
     JOIN notes n ON n.id = nl.note_id
     WHERE nl.actor_key = ?`
  );
  const selectPostsByAuthorPage = db.prepare(
    `SELECT n.*
     FROM notes n
     WHERE n.author_id = ?
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT ? OFFSET ?`
  );
  const selectLikesByActorPage = db.prepare(
    `SELECT n.*
     FROM note_likes nl
     JOIN notes n ON n.id = nl.note_id
     WHERE nl.actor_key = ?
     ORDER BY nl.created_at DESC, n.id DESC
     LIMIT ? OFFSET ?`
  );
  const selectBookmarksByUserPage = db.prepare(
    `SELECT n.*
     FROM note_bookmarks nb
     JOIN notes n ON n.id = nb.note_id
     WHERE nb.user_id = ?
     GROUP BY n.id
     ORDER BY MAX(nb.created_at) DESC, n.id DESC
     LIMIT ? OFFSET ?`
  );
  const selectNoteLike = db.prepare(
    'SELECT 1 FROM note_likes WHERE note_id = ? AND actor_key = ?'
  );
  const insertNote = db.prepare(
    `INSERT INTO notes (
       title, content, summary, author_id, author_username, like_count,
       created_at, thread_id, thread_position, quote_of_note_id
     ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
  );
  const updateNote = db.prepare(
    'UPDATE notes SET title = ?, content = ?, summary = ?, updated_at = ?, quote_of_note_id = ? WHERE id = ?'
  );
  const selectThreadNotesByThreadId = db.prepare(
    `SELECT id, title, thread_position, created_at, author_username
     FROM notes
     WHERE thread_id = ?
     ORDER BY thread_position ASC, id ASC`
  );
  const selectNoteRefById = db.prepare(
    'SELECT id, title, author_username FROM notes WHERE id = ? LIMIT 1'
  );
  const selectNoteRefByTitle = db.prepare(
    'SELECT id, title, author_username FROM notes WHERE LOWER(TRIM(title)) = LOWER(?) ORDER BY id ASC LIMIT 1'
  );
  const selectUserThreadNotes = db.prepare(
    `SELECT id, title, thread_id, thread_position, created_at
     FROM notes
     WHERE author_id = ? AND thread_id IS NOT NULL
     ORDER BY thread_id ASC, thread_position ASC, id ASC`
  );
  const selectUserRecentNotes = db.prepare(
    `SELECT id, title, thread_id, thread_position, created_at
     FROM notes
     WHERE author_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 20`
  );
  const deleteNoteById = db.prepare('DELETE FROM notes WHERE id = ?');
  const deleteTagsByNote = db.prepare('DELETE FROM note_tags WHERE note_id = ?');
  const insertTag = db.prepare(
    'INSERT INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
  );
  const selectCommentCountForNote = db.prepare(
    'SELECT COUNT(*) AS count FROM comments WHERE note_id = ?'
  );
  const selectCommentById = db.prepare('SELECT * FROM comments WHERE id = ?');
  const selectTopCommentsByNote = db.prepare(
    `SELECT * FROM comments
     WHERE note_id = ? AND root_id IS NULL
     ORDER BY created_at DESC, id DESC`
  );
  const selectRepliesByNote = db.prepare(
    `SELECT * FROM comments
     WHERE note_id = ? AND root_id IS NOT NULL
     ORDER BY created_at ASC, id ASC`
  );
  const selectCommentLikesForNoteUser = db.prepare(
    `SELECT cl.comment_id
     FROM comment_likes cl
     JOIN comments c ON c.id = cl.comment_id
     WHERE c.note_id = ? AND cl.user_id = ?`
  );
  const selectCommentLike = db.prepare(
    'SELECT 1 FROM comment_likes WHERE comment_id = ? AND user_id = ?'
  );
  const insertComment = db.prepare(
    `INSERT INTO comments (
       note_id, parent_id, root_id, reply_to_user_id, reply_to_username,
       author_id, author_username, content, like_count, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  );
  const insertCommentLike = db.prepare(
    'INSERT INTO comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)'
  );
  const deleteCommentLike = db.prepare(
    'DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?'
  );
  const incrementCommentLike = db.prepare(
    'UPDATE comments SET like_count = like_count + 1 WHERE id = ?'
  );
  const decrementCommentLike = db.prepare(
    'UPDATE comments SET like_count = MAX(0, like_count - 1) WHERE id = ?'
  );
  const selectReplyCountByRoot = db.prepare(
    'SELECT COUNT(*) AS count FROM comments WHERE root_id = ?'
  );
  const deleteCommentById = db.prepare('DELETE FROM comments WHERE id = ?');

  const selectDefaultBookmarkFolder = db.prepare(
    'SELECT * FROM bookmark_folders WHERE user_id = ? AND is_default = 1'
  );
  const insertDefaultBookmarkFolder = db.prepare(
    `INSERT OR IGNORE INTO bookmark_folders (user_id, name, name_norm, is_default, created_at)
     VALUES (?, ?, ?, 1, ?)`
  );
  const promoteDefaultBookmarkFolder = db.prepare(
    `UPDATE bookmark_folders
     SET is_default = 1
     WHERE user_id = ?
       AND name_norm = ?
       AND is_default = 0
       AND NOT EXISTS (
         SELECT 1 FROM bookmark_folders WHERE user_id = ? AND is_default = 1
       )`
  );
  const selectBookmarkFoldersByUser = db.prepare(
    `SELECT bf.id, bf.name, bf.is_default, bf.created_at, COUNT(nb.note_id) AS note_count
     FROM bookmark_folders bf
     LEFT JOIN note_bookmarks nb ON nb.folder_id = bf.id AND nb.user_id = bf.user_id
     WHERE bf.user_id = ?
     GROUP BY bf.id
     ORDER BY bf.is_default DESC, bf.created_at ASC, bf.id ASC`
  );
  const selectTotalBookmarkedByUser = db.prepare(
    'SELECT COUNT(DISTINCT note_id) AS count FROM note_bookmarks WHERE user_id = ?'
  );
  const selectBookmarkFolderById = db.prepare(
    'SELECT * FROM bookmark_folders WHERE id = ?'
  );
  const selectBookmarkFolderByUserAndNorm = db.prepare(
    'SELECT id FROM bookmark_folders WHERE user_id = ? AND name_norm = ?'
  );
  const selectBookmarkFolderByUserAndNormExcluding = db.prepare(
    'SELECT id FROM bookmark_folders WHERE user_id = ? AND name_norm = ? AND id != ?'
  );
  const insertBookmarkFolder = db.prepare(
    `INSERT INTO bookmark_folders (user_id, name, name_norm, is_default, created_at)
     VALUES (?, ?, ?, 0, ?)`
  );
  const updateBookmarkFolderName = db.prepare(
    'UPDATE bookmark_folders SET name = ?, name_norm = ? WHERE id = ? AND user_id = ?'
  );
  const selectBookmarkCountByFolder = db.prepare(
    'SELECT COUNT(*) AS count FROM note_bookmarks WHERE folder_id = ?'
  );
  const deleteBookmarkFolderById = db.prepare(
    'DELETE FROM bookmark_folders WHERE id = ? AND user_id = ?'
  );
  const selectBookmarkCountForNote = db.prepare(
    'SELECT COUNT(DISTINCT user_id) AS count FROM note_bookmarks WHERE note_id = ?'
  );
  const selectUserBookmarkFoldersForNote = db.prepare(
    'SELECT folder_id FROM note_bookmarks WHERE note_id = ? AND user_id = ? ORDER BY folder_id ASC'
  );
  const insertNoteBookmark = db.prepare(
    'INSERT OR IGNORE INTO note_bookmarks (note_id, user_id, folder_id, created_at) VALUES (?, ?, ?, ?)'
  );
  const deleteUserBookmarksForNote = db.prepare(
    'DELETE FROM note_bookmarks WHERE note_id = ? AND user_id = ?'
  );
  const deleteUserBookmarkForNoteFolder = db.prepare(
    'DELETE FROM note_bookmarks WHERE note_id = ? AND user_id = ? AND folder_id = ?'
  );

  const selectImagesByNote = db.prepare(
    'SELECT * FROM note_images WHERE note_id = ? ORDER BY position ASC, id ASC'
  );
  const selectImageById = db.prepare('SELECT * FROM note_images WHERE id = ?');
  const insertNoteImage = db.prepare(
    `INSERT INTO note_images (
       note_id, uploader_id, filename, url, mime_type, size_bytes,
       width, height, position, is_seed, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  );
  const bindImageToNote = db.prepare(
    'UPDATE note_images SET note_id = ?, position = ? WHERE id = ?'
  );
  const deleteImageById = db.prepare('DELETE FROM note_images WHERE id = ?');
  const selectImageRefsByFilename = db.prepare(
    'SELECT COUNT(*) AS count FROM note_images WHERE filename = ?'
  );
  const selectImageFilesByNote = db.prepare(
    'SELECT filename, is_seed FROM note_images WHERE note_id = ?'
  );

  const selectLoggedInNoteLikers = db.prepare(
    `SELECT u.id, u.username, nl.created_at
     FROM note_likes nl
     JOIN users u ON nl.actor_key = 'user:' || u.id
     WHERE nl.note_id = ? AND u.id != ?
     ORDER BY nl.created_at DESC, u.id DESC`
  );
  const upsertNoteLikeNotification = db.prepare(
    `INSERT INTO notifications (
       recipient_id, type, actor_id, actor_username, actor_count,
       note_id, comment_id, is_read, created_at, updated_at
     ) VALUES (?, 'note_like', ?, ?, ?, ?, NULL, 0, ?, ?)
     ON CONFLICT(recipient_id, note_id, type) WHERE type = 'note_like'
     DO UPDATE SET
       actor_id = excluded.actor_id,
       actor_username = excluded.actor_username,
       actor_count = excluded.actor_count,
       is_read = 0,
       updated_at = excluded.updated_at`
  );
  const updateNoteLikeNotificationOnUnlike = db.prepare(
    `UPDATE notifications
     SET actor_id = ?, actor_username = ?, actor_count = ?, updated_at = ?
     WHERE recipient_id = ? AND note_id = ? AND type = 'note_like'`
  );
  const deleteNoteLikeNotification = db.prepare(
    `DELETE FROM notifications
     WHERE recipient_id = ? AND note_id = ? AND type = 'note_like'`
  );
  const upsertNoteBookmarkNotification = db.prepare(
    `INSERT INTO notifications (
       recipient_id, type, actor_id, actor_username, actor_count,
       note_id, comment_id, is_read, created_at, updated_at
     ) VALUES (?, 'note_bookmark', ?, ?, 1, ?, NULL, 0, ?, ?)
     ON CONFLICT(recipient_id, note_id, actor_id, type) WHERE type = 'note_bookmark'
     DO UPDATE SET
       actor_username = excluded.actor_username,
       is_read = 0,
       updated_at = excluded.updated_at`
  );
  const deleteNoteBookmarkNotification = db.prepare(
    `DELETE FROM notifications
     WHERE recipient_id = ? AND note_id = ? AND actor_id = ? AND type = 'note_bookmark'`
  );
  const selectNoteIdsInBookmarkFolder = db.prepare(
    `SELECT nb.note_id, n.author_id
     FROM note_bookmarks nb
     JOIN notes n ON n.id = nb.note_id
     WHERE nb.folder_id = ? AND nb.user_id = ?`
  );
  const insertCommentNotification = db.prepare(
    `INSERT INTO notifications (
       recipient_id, type, actor_id, actor_username, actor_count,
       note_id, comment_id, is_read, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, ?)`
  );
  const upsertFollowNotification = db.prepare(
    `INSERT INTO notifications (
       recipient_id, type, actor_id, actor_username, actor_count,
       note_id, comment_id, is_read, created_at, updated_at
     ) VALUES (?, 'follow', ?, ?, 1, NULL, NULL, 0, ?, ?)
     ON CONFLICT(recipient_id, actor_id, type) WHERE type = 'follow'
     DO UPDATE SET
       actor_username = excluded.actor_username,
       is_read = 0,
       updated_at = excluded.updated_at`
  );
  const deleteFollowNotification = db.prepare(
    `DELETE FROM notifications
     WHERE recipient_id = ? AND actor_id = ? AND type = 'follow'`
  );
  const selectUnreadNotificationCount = db.prepare(
    'SELECT COUNT(*) AS count FROM notifications WHERE recipient_id = ? AND is_read = 0'
  );
  const selectTotalNotificationCount = db.prepare(
    'SELECT COUNT(*) AS count FROM notifications WHERE recipient_id = ?'
  );
  const selectNotificationsAllPage = db.prepare(
    `SELECT n.*, no.title AS note_title, c.content AS comment_content, COALESCE(c.root_id, c.id) AS comment_root_id
     FROM notifications n
     LEFT JOIN notes no ON no.id = n.note_id
     LEFT JOIN comments c ON c.id = n.comment_id
     WHERE n.recipient_id = ?
     ORDER BY n.updated_at DESC, n.id DESC
     LIMIT ? OFFSET ?`
  );
  const selectNotificationsUnreadPage = db.prepare(
    `SELECT n.*, no.title AS note_title, c.content AS comment_content, COALESCE(c.root_id, c.id) AS comment_root_id
     FROM notifications n
     LEFT JOIN notes no ON no.id = n.note_id
     LEFT JOIN comments c ON c.id = n.comment_id
     WHERE n.recipient_id = ? AND n.is_read = 0
     ORDER BY n.updated_at DESC, n.id DESC
     LIMIT ? OFFSET ?`
  );
  const markAllNotificationsRead = db.prepare(
    'UPDATE notifications SET is_read = 1 WHERE recipient_id = ? AND is_read = 0'
  );
  const markNotificationRead = db.prepare(
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_id = ?'
  );
  const selectNotificationExistsForRecipient = db.prepare(
    'SELECT 1 FROM notifications WHERE id = ? AND recipient_id = ?'
  );
  const selectNotificationByIdEnriched = db.prepare(
    `SELECT n.*, no.title AS note_title, c.content AS comment_content, COALESCE(c.root_id, c.id) AS comment_root_id
     FROM notifications n
     LEFT JOIN notes no ON no.id = n.note_id
     LEFT JOIN comments c ON c.id = n.comment_id
     WHERE n.id = ?
     LIMIT 1`
  );
  const selectNoteLikeNotificationEnriched = db.prepare(
    `SELECT n.*, no.title AS note_title, NULL AS comment_content, NULL AS comment_root_id
     FROM notifications n
     LEFT JOIN notes no ON no.id = n.note_id
     WHERE n.recipient_id = ? AND n.note_id = ? AND n.type = 'note_like'
     LIMIT 1`
  );
  const selectNoteBookmarkNotificationEnriched = db.prepare(
    `SELECT n.*, no.title AS note_title, NULL AS comment_content, NULL AS comment_root_id
     FROM notifications n
     LEFT JOIN notes no ON no.id = n.note_id
     WHERE n.recipient_id = ? AND n.note_id = ? AND n.actor_id = ? AND n.type = 'note_bookmark'
     LIMIT 1`
  );
  const selectFollowNotificationEnriched = db.prepare(
    `SELECT n.*, NULL AS note_title, NULL AS comment_content, NULL AS comment_root_id
     FROM notifications n
     WHERE n.recipient_id = ? AND n.actor_id = ? AND n.type = 'follow'
     LIMIT 1`
  );
  const selectCommentNotificationRecipients = db.prepare(
    'SELECT DISTINCT recipient_id FROM notifications WHERE comment_id = ?'
  );
  const selectRootCommentNotificationRecipients = db.prepare(
    `SELECT DISTINCT recipient_id
     FROM notifications
     WHERE comment_id = ?
        OR comment_id IN (SELECT id FROM comments WHERE root_id = ?)`
  );
  const selectSuggestUsersAll = db.prepare(
    `SELECT u.id, u.username, u.bio, COUNT(n.id) AS post_count
     FROM users u
     LEFT JOIN notes n ON n.author_id = u.id
     GROUP BY u.id
     ORDER BY post_count DESC, LOWER(u.username) ASC, u.id ASC
     LIMIT ?`
  );
  const selectSuggestUsersFiltered = db.prepare(
    `SELECT u.id, u.username, u.bio, COUNT(n.id) AS post_count
     FROM users u
     LEFT JOIN notes n ON n.author_id = u.id
     WHERE LOWER(u.username) LIKE ? ESCAPE '\\'
     GROUP BY u.id
     ORDER BY
       CASE WHEN LOWER(u.username) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END ASC,
       post_count DESC,
       LOWER(u.username) ASC,
       u.id ASC
     LIMIT ?`
  );
  const selectSuggestTagsAll = db.prepare(
    `SELECT tag_norm, MIN(tag) AS name, COUNT(*) AS count
     FROM note_tags
     GROUP BY tag_norm
     ORDER BY count DESC, LOWER(name) ASC, name ASC`
  );
  const selectSuggestTagsFiltered = db.prepare(
    `SELECT tag_norm, MIN(tag) AS name, COUNT(*) AS count
     FROM note_tags
     WHERE tag_norm LIKE ? ESCAPE '\\'
     GROUP BY tag_norm
     ORDER BY
       CASE WHEN tag_norm LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END ASC,
       count DESC,
       LOWER(name) ASC,
       name ASC`
  );

  function parseSuggestLimit(reqUrl) {
    const raw = reqUrl.searchParams.get('limit');
    if (raw === null || raw === '') return 8;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return 8;
    return Math.min(12, Math.max(1, parsed));
  }

  function emitUnreadSync(userId, reason, extra = {}) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid <= 0) return;
    const notificationUnreadCount = Math.max(
      0,
      Number(selectUnreadNotificationCount.get(uid)?.count ?? 0)
    );
    const dmUnreadCount = getTotalDmUnread(db, uid);
    realtimeHub.publishToUser(uid, 'unread_sync', {
      notificationUnreadCount,
      dmUnreadCount,
      reason,
      ...extra,
    });
  }

  function emitNotificationEvent(recipientId, notificationRow, reason = 'notification') {
    const uid = Number(recipientId);
    if (!Number.isSafeInteger(uid) || uid <= 0 || !notificationRow) return;
    const notification =
      typeof notificationRow.isRead === 'boolean' && typeof notificationRow.message === 'string'
        ? notificationRow
        : formatNotification(notificationRow);
    const unreadCount = Math.max(
      0,
      Number(selectUnreadNotificationCount.get(uid)?.count ?? 0)
    );
    realtimeHub.publishToUser(uid, 'notification', {
      notification,
      unreadCount,
    });
    const dmUnreadCount = getTotalDmUnread(db, uid);
    realtimeHub.publishToUser(uid, 'unread_sync', {
      notificationUnreadCount: unreadCount,
      dmUnreadCount,
      reason,
    });
  }

  function syncNoteLikeNotification(noteId, authorId, { isNewLike, actorId, actorUsername, now } = {}) {
    const likers = selectLoggedInNoteLikers.all(noteId, authorId);
    if (likers.length === 0) {
      deleteNoteLikeNotification.run(authorId, noteId);
      return;
    }
    const latest = isNewLike && actorId != null
      ? { id: actorId, username: actorUsername, created_at: now }
      : likers[0];
    if (isNewLike) {
      upsertNoteLikeNotification.run(
        authorId,
        latest.id,
        latest.username,
        likers.length,
        noteId,
        now,
        now
      );
    } else {
      updateNoteLikeNotificationOnUnlike.run(
        latest.id,
        latest.username,
        likers.length,
        latest.created_at,
        authorId,
        noteId
      );
    }
  }

  function getTagsForNoteIds(noteIds) {
    const map = new Map();
    if (!noteIds || noteIds.length === 0) return map;
    const CHUNK_SIZE = 500;
    for (let i = 0; i < noteIds.length; i += CHUNK_SIZE) {
      const chunk = noteIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders}) ORDER BY note_id, position ASC`
        )
        .all(...chunk);
      for (const row of rows) {
        if (!map.has(row.note_id)) map.set(row.note_id, []);
        map.get(row.note_id).push(row.tag);
      }
    }
    return map;
  }

  function hydrateNotes(rows, sessionUser, actorKey) {
    if (!rows || rows.length === 0) return [];
    const noteIds = [...new Set(rows.map((r) => r.id))];
    const CHUNK_SIZE = 500;
    const tagsByNote = new Map();
    const imagesByNote = new Map();
    const commentCountsByNote = new Map();
    const bookmarkCountsByNote = new Map();
    const userFoldersByNote = new Map();
    const likedSet = new Set();
    const quoteCountsByNote = new Map();
    const threadCountsByThread = new Map();
    const quotedRowById = new Map();
    const quotedTagsByNote = new Map();

    for (let i = 0; i < noteIds.length; i += CHUNK_SIZE) {
      const chunk = noteIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');

      for (const row of db
        .prepare(
          `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders}) ORDER BY note_id, position ASC`
        )
        .all(...chunk)) {
        if (!tagsByNote.has(row.note_id)) tagsByNote.set(row.note_id, []);
        tagsByNote.get(row.note_id).push(row.tag);
      }

      for (const row of db
        .prepare(
          `SELECT * FROM note_images WHERE note_id IN (${placeholders}) ORDER BY note_id, position ASC, id ASC`
        )
        .all(...chunk)) {
        if (!imagesByNote.has(row.note_id)) imagesByNote.set(row.note_id, []);
        imagesByNote.get(row.note_id).push(formatImage(row));
      }

      for (const row of db
        .prepare(
          `SELECT note_id, COUNT(*) AS count FROM comments WHERE note_id IN (${placeholders}) GROUP BY note_id`
        )
        .all(...chunk)) {
        commentCountsByNote.set(row.note_id, row.count);
      }

      for (const row of db
        .prepare(
          `SELECT note_id, COUNT(DISTINCT user_id) AS count FROM note_bookmarks WHERE note_id IN (${placeholders}) GROUP BY note_id`
        )
        .all(...chunk)) {
        bookmarkCountsByNote.set(row.note_id, row.count);
      }

      if (sessionUser) {
        for (const row of db
          .prepare(
            `SELECT note_id, folder_id FROM note_bookmarks WHERE user_id = ? AND note_id IN (${placeholders}) ORDER BY note_id, folder_id ASC`
          )
          .all(sessionUser.id, ...chunk)) {
          if (!userFoldersByNote.has(row.note_id)) userFoldersByNote.set(row.note_id, []);
          userFoldersByNote.get(row.note_id).push(row.folder_id);
        }
      }

      for (const row of db
        .prepare(
          `SELECT note_id FROM note_likes WHERE actor_key = ? AND note_id IN (${placeholders})`
        )
        .all(actorKey, ...chunk)) {
        likedSet.add(row.note_id);
      }

      for (const row of db
        .prepare(
          `SELECT quote_of_note_id, COUNT(*) AS count FROM notes WHERE quote_of_note_id IN (${placeholders}) GROUP BY quote_of_note_id`
        )
        .all(...chunk)) {
        quoteCountsByNote.set(row.quote_of_note_id, Number(row.count));
      }
    }

    const threadIds = [
      ...new Set(
        rows
          .map((r) => r.thread_id)
          .filter((id) => id !== null && id !== undefined)
      ),
    ];
    for (let i = 0; i < threadIds.length; i += CHUNK_SIZE) {
      const chunk = threadIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      for (const row of db
        .prepare(
          `SELECT thread_id, COUNT(*) AS count FROM notes WHERE thread_id IN (${placeholders}) GROUP BY thread_id`
        )
        .all(...chunk)) {
        threadCountsByThread.set(row.thread_id, Number(row.count));
      }
    }

    const quotedIds = [
      ...new Set(
        rows
          .map((r) => r.quote_of_note_id)
          .filter((id) => id !== null && id !== undefined)
      ),
    ];
    for (let i = 0; i < quotedIds.length; i += CHUNK_SIZE) {
      const chunk = quotedIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      for (const row of db
        .prepare(
          `SELECT id, title, summary, author_id, author_username, created_at, quote_of_note_id
           FROM notes
           WHERE id IN (${placeholders})`
        )
        .all(...chunk)) {
        quotedRowById.set(row.id, row);
      }
      for (const row of db
        .prepare(
          `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders}) ORDER BY note_id, position ASC`
        )
        .all(...chunk)) {
        if (!quotedTagsByNote.has(row.note_id)) quotedTagsByNote.set(row.note_id, []);
        quotedTagsByNote.get(row.note_id).push(row.tag);
      }
    }

    const pollsByNoteId = hydratePollsByNoteIds(db, noteIds, sessionUser?.id ?? null);
    const cnSummaryByNoteId = hydrateCommunityNoteSummaryByNoteIds(db, noteIds);
    const revisionCountsByNoteId = hydrateRevisionCountsByNoteIds(db, noteIds);

    return rows.map((row) => {
      const threadCount =
        row.thread_id !== null && row.thread_id !== undefined
          ? threadCountsByThread.get(row.thread_id) || 0
          : 0;
      const quoteCount = quoteCountsByNote.get(row.id) || 0;
      let quotedNote = null;
      if (row.quote_of_note_id !== null && row.quote_of_note_id !== undefined) {
        const target = quotedRowById.get(row.quote_of_note_id);
        if (!target) {
          quotedNote = {
            id: Number(row.quote_of_note_id),
            deleted: true,
            tombstoneText: QUOTE_TOMBSTONE_TEXT,
          };
        } else {
          quotedNote = {
            id: Number(target.id),
            title: target.title,
            summary: target.summary,
            authorId: target.author_id,
            authorUsername: target.author_username,
            createdAt: target.created_at,
            tags: quotedTagsByNote.get(target.id) || [],
            deleted: false,
            hasNestedQuote: Boolean(target.quote_of_note_id),
          };
        }
      }

      return formatNote(
        row,
        tagsByNote.get(row.id) || [],
        likedSet.has(row.id),
        commentCountsByNote.get(row.id) || 0,
        buildBookmarkInfo(row.id, bookmarkCountsByNote, userFoldersByNote),
        sessionUser,
        imagesByNote.get(row.id) || [],
        {
          threadCount,
          quoteCount,
          quotedNote,
          poll: pollsByNoteId.get(row.id) ?? null,
          communityNoteSummary: cnSummaryByNoteId.get(row.id) ?? {
            publishedCount: 0,
            topPublishedNote: null,
          },
          revisionCount: Math.max(1, revisionCountsByNoteId.get(row.id) || 1),
        }
      );
    });
  }

  function hydrateSingleNoteDetail(row, sessionUser, actorKey) {
    const hydrated = hydrateNotes([row], sessionUser, actorKey)[0];
    const threadNotes = hydrated.threadId
      ? selectThreadNotesByThreadId.all(hydrated.threadId).map((r) => ({
          id: Number(r.id),
          title: r.title,
          threadPosition: r.thread_position,
          createdAt: r.created_at,
          authorUsername: r.author_username,
        }))
      : [];
    const graphContext = getNoteGraphContext(db, hydrated.id);
    const communityNotes = getCommunityNotesForDetail(
      db,
      hydrated.id,
      sessionUser?.id ?? null
    );
    return {
      ...hydrated,
      threadNotes,
      references: graphContext.references,
      backlinks: graphContext.backlinks,
      linkGraph: graphContext.graph,
      communityNotes,
    };
  }

  function getImagesForNote(noteId) {
    return selectImagesByNote.all(noteId).map(formatImage);
  }

  function cleanupUnreferencedFiles(records) {
    if (!records || records.length === 0) return;
    const seen = new Set();
    for (const rec of records) {
      if (!rec || rec.is_seed === 1 || !rec.filename) continue;
      if (seen.has(rec.filename)) continue;
      seen.add(rec.filename);
      const refs = selectImageRefsByFilename.get(rec.filename).count;
      if (refs === 0) {
        safeUnlinkUpload(resolvedUploadsDir, rec.filename);
      }
    }
  }

  function ensureDefaultBookmarkFolder(userId) {
    let folder = selectDefaultBookmarkFolder.get(userId);
    if (folder) return folder;
    insertDefaultBookmarkFolder.run(
      userId,
      DEFAULT_BOOKMARK_FOLDER_NAME,
      DEFAULT_BOOKMARK_FOLDER_NAME_NORM,
      new Date().toISOString()
    );
    folder = selectDefaultBookmarkFolder.get(userId);
    if (folder) return folder;
    promoteDefaultBookmarkFolder.run(userId, DEFAULT_BOOKMARK_FOLDER_NAME_NORM, userId);
    folder = selectDefaultBookmarkFolder.get(userId);
    if (!folder) {
      throw new Error(`Failed to ensure default bookmark folder for user ${userId}`);
    }
    return folder;
  }

  function getBookmarkStateForNoteUser(noteId, userId) {
    const bookmarkCount = selectBookmarkCountForNote.get(noteId).count;
    const folderIds = userId
      ? selectUserBookmarkFoldersForNote.all(noteId, userId).map((r) => r.folder_id)
      : [];
    return {
      noteId,
      bookmarked: folderIds.length > 0,
      bookmarkCount,
      folderIds,
    };
  }

  function buildBookmarkInfo(noteId, bookmarkCountsByNote, userFoldersByNote) {
    const folderIds = userFoldersByNote.get(noteId) || [];
    return {
      count: bookmarkCountsByNote.get(noteId) || 0,
      bookmarked: folderIds.length > 0,
      folderIds,
    };
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: '无效的请求地址' });
      return;
    }
    const pathname = url.pathname;
    const cookies = parseCookies(req.headers.cookie);
    const newCookies = [];
    const sessionUser = getSessionUser(db, cookies[SESSION_COOKIE]);

    const ensureVisitor = () => ensureVisitorId(cookies[VISITOR_COOKIE], newCookies);

    try {
      if (method === 'GET' && pathname === '/shared/markdown.js') {
        serveStaticFile(res, SHARED_MARKDOWN_PATH);
        return;
      }

      if (method === 'GET' && pathname === '/shared/card-export.js') {
        serveStaticFile(res, SHARED_CARD_EXPORT_PATH);
        return;
      }

      if (method === 'GET' && pathname === '/shared/command-palette.js') {
        serveStaticFile(res, SHARED_COMMAND_PALETTE_PATH);
        return;
      }

      if (method === 'GET' && pathname === '/shared/motion.js') {
        serveStaticFile(res, SHARED_MOTION_PATH);
        return;
      }

      if ((method === 'GET' || method === 'HEAD') && pathname === '/api/health') {
        sendJson(res, 200, { ok: true }, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        ensureVisitor();
        sendJson(
          res,
          200,
          { authenticated: Boolean(sessionUser), user: sessionUser || null },
          newCookies
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateAuthInput(body.data, 'register');
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { username, password } = validation.data;
        const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
        if (existing) {
          sendJson(
            res,
            409,
            { error: '该用户名已被注册', errors: { username: '该用户名已被注册' } },
            newCookies
          );
          return;
        }
        const info = db
          .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
          .run(username, hashPassword(password), new Date().toISOString());
        const userId = Number(info.lastInsertRowid);
        const session = createSession(db, userId);
        newCookies.push(sessionCookie(session.token));
        ensureVisitor();
        sendJson(res, 201, { user: { id: userId, username } }, newCookies);
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateAuthInput(body.data, 'login');
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { username, password } = validation.data;
        const user = db
          .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
          .get(username);
        if (!user || !verifyPassword(password, user.password_hash)) {
          sendJson(res, 401, { error: '用户名或密码错误' }, newCookies);
          return;
        }
        const session = createSession(db, user.id);
        newCookies.push(sessionCookie(session.token));
        sendJson(res, 200, { user: { id: user.id, username: user.username } }, newCookies);
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const sessionToken = cookies[SESSION_COOKIE];
        if (sessionToken) {
          realtimeHub.disconnectSession(sessionToken);
        }
        deleteSession(db, sessionToken);
        newCookies.push(expiredSessionCookie());
        sendJson(res, 200, { ok: true }, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/events/stream') {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后建立实时通知连接' }, newCookies);
          return;
        }
        realtimeHub.subscribe(req, res, {
          userId: sessionUser.id,
          sessionToken: cookies[SESSION_COOKIE] || null,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/suggest/users') {
        const rawQ = String(url.searchParams.get('q') || '').trim().replace(/^@+/, '');
        const limit = parseSuggestLimit(url);
        let rows;
        if (!rawQ) {
          rows = selectSuggestUsersAll.all(limit);
        } else {
          const escaped = escapeLike(rawQ.toLowerCase());
          rows = selectSuggestUsersFiltered.all(`%${escaped}%`, `${escaped}%`, limit);
        }
        const users = rows.map((row) => ({
          id: Number(row.id),
          username: row.username,
          bio: row.bio ?? null,
          postCount: Number(row.post_count ?? 0),
        }));
        sendJson(res, 200, { users, q: rawQ }, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/suggest/tags') {
        const rawQ = String(url.searchParams.get('q') || '').trim().replace(/^#+/, '');
        const limit = parseSuggestLimit(url);
        const qLower = rawQ.toLowerCase();
        let rows;
        if (!rawQ) {
          rows = selectSuggestTagsAll.all();
        } else {
          const escaped = escapeLike(qLower);
          rows = selectSuggestTagsFiltered.all(`%${escaped}%`, `${escaped}%`);
        }

        const tagMap = new Map();
        for (const row of rows) {
          tagMap.set(row.tag_norm, {
            name: PRESET_BY_NORM.get(row.tag_norm) || row.name,
            count: Number(row.count ?? 0),
            norm: row.tag_norm,
          });
        }
        for (const presetOrRec of [...PRESET_TAGS, ...RECOMMENDED_TAGS]) {
          const norm = presetOrRec.toLowerCase();
          if (tagMap.has(norm)) continue;
          if (!qLower || norm.includes(qLower)) {
            tagMap.set(norm, {
              name: PRESET_BY_NORM.get(norm) || presetOrRec,
              count: 0,
              norm,
            });
          }
        }

        const sortedTags = Array.from(tagMap.values()).sort((a, b) => {
          if (qLower) {
            const aPrefix = a.norm.startsWith(qLower) ? 0 : 1;
            const bPrefix = b.norm.startsWith(qLower) ? 0 : 1;
            if (aPrefix !== bPrefix) return aPrefix - bPrefix;
          }
          if (b.count !== a.count) return b.count - a.count;
          const cmpLower = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
          if (cmpLower !== 0) return cmpLower;
          return a.name.localeCompare(b.name);
        });

        const tags = sortedTags.slice(0, limit).map(({ name, count }) => ({ name, count }));
        sendJson(res, 200, { tags, q: rawQ }, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/dm/conversations') {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看私信' }, newCookies);
          return;
        }
        const data = listConversations(db, sessionUser.id);
        sendJson(res, 200, data, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/dm/unread-count') {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看私信' }, newCookies);
          return;
        }
        const unreadCount = getTotalDmUnread(db, sessionUser.id);
        sendJson(res, 200, { unreadCount }, newCookies);
        return;
      }

      const dmConvMessagesMatch = /^\/api\/dm\/conversations\/([^/]+)\/messages$/.exec(pathname);
      if (method === 'GET' && dmConvMessagesMatch) {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看私信' }, newCookies);
          return;
        }
        const targetUserId = parsePositiveId(dmConvMessagesMatch[1]);
        if (!targetUserId) {
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        const opts = {};
        if (url.searchParams.has('limit')) {
          opts.limit = url.searchParams.get('limit');
        }
        if (url.searchParams.has('beforeId')) {
          opts.beforeId = url.searchParams.get('beforeId');
        }
        const result = getConversationMessages(db, sessionUser.id, targetUserId, opts);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(
          res,
          200,
          {
            peer: result.peer,
            messages: result.messages,
            hasMore: result.hasMore,
            isBlockedByMe: result.isBlockedByMe,
            hasBlockedMe: result.hasBlockedMe,
            unreadCount: result.unreadCount,
          },
          newCookies
        );
        return;
      }

      if (method === 'POST' && dmConvMessagesMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再发送私信' }, newCookies);
          return;
        }
        const targetUserId = parsePositiveId(dmConvMessagesMatch[1]);
        if (!targetUserId) {
          req.resume();
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const result = sendDirectMessage(db, {
          senderId: sessionUser.id,
          recipientId: targetUserId,
          body: body.data?.body,
          clientMsgId: body.data?.clientMsgId ?? null,
        });
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        if (!result.deduped) {
          realtimeHub.publishToUser(targetUserId, 'dm', {
            message: result.message,
            peer: { id: sessionUser.id, username: sessionUser.username },
            unreadCount: result.recipientUnreadCount,
          });
          emitUnreadSync(targetUserId, 'dm_received', {
            peerId: sessionUser.id,
            messageId: result.message.id,
          });
          emitUnreadSync(sessionUser.id, 'dm_sent', {
            peerId: targetUserId,
            messageId: result.message.id,
          });
        }
        sendJson(
          res,
          result.deduped ? 200 : 201,
          {
            message: result.message,
            deduped: result.deduped,
            unreadCount: result.senderTotalUnread,
          },
          newCookies
        );
        return;
      }

      const dmConvReadMatch = /^\/api\/dm\/conversations\/([^/]+)\/read$/.exec(pathname);
      if (method === 'POST' && dmConvReadMatch) {
        req.resume();
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再操作私信' }, newCookies);
          return;
        }
        const targetUserId = parsePositiveId(dmConvReadMatch[1]);
        if (!targetUserId) {
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        const result = markConversationRead(db, sessionUser.id, targetUserId);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        emitUnreadSync(sessionUser.id, 'dm_read', {
          peerId: targetUserId,
          readAt: result.readAt,
        });
        if (result.updatedCount > 0) {
          emitUnreadSync(targetUserId, 'dm_read', {
            peerId: sessionUser.id,
            readAt: result.readAt,
          });
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            updatedCount: result.updatedCount,
            readAt: result.readAt,
            totalUnread: result.totalUnread,
          },
          newCookies
        );
        return;
      }

      const dmMessageIdMatch = /^\/api\/dm\/messages\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && dmMessageIdMatch) {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看私信' }, newCookies);
          return;
        }
        const result = getMessageByIdAuthorized(db, dmMessageIdMatch[1], sessionUser.id);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(res, 200, { message: result.message }, newCookies);
        return;
      }

      const userBlockMatch = /^\/api\/users\/([^/]+)\/block$/.exec(pathname);
      if ((method === 'POST' || method === 'DELETE') && userBlockMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再操作拉黑设置' }, newCookies);
          return;
        }
        const targetUserId = parsePositiveId(userBlockMatch[1]);
        if (!targetUserId) {
          req.resume();
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        let shouldBlock = method === 'POST';
        if (method === 'POST') {
          const body = await readJsonBody(req);
          if (!body.ok) {
            sendJson(res, body.status, { error: body.error }, newCookies);
            return;
          }
          if (typeof body.data?.blocked === 'boolean') {
            shouldBlock = body.data.blocked;
          }
        } else {
          req.resume();
        }
        const result = setUserBlock(db, sessionUser.id, targetUserId, shouldBlock);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            blocked: result.blocked,
            targetUser: result.targetUser,
          },
          newCookies
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/tags') {
        const rows = db
          .prepare(
            `SELECT tag_norm, MIN(tag) AS name, COUNT(*) AS count
             FROM note_tags GROUP BY tag_norm
             ORDER BY count DESC, name COLLATE NOCASE ASC, name ASC`
          )
          .all();
        const presetSet = new Set(PRESET_TAGS.map((t) => t.toLowerCase()));
        const normalizedRows = new Map(
          rows.map((row) => [
            row.tag_norm,
            {
              name: PRESET_BY_NORM.get(row.tag_norm) || row.name,
              count: row.count,
              isPreset: presetSet.has(row.tag_norm),
            },
          ])
        );
        const presetEntries = PRESET_TAGS.map((tag) =>
          normalizedRows.get(tag.toLowerCase()) || { name: tag, count: 0, isPreset: true }
        );
        const otherEntries = rows
          .filter((row) => !presetSet.has(row.tag_norm))
          .map((row) => normalizedRows.get(row.tag_norm));
        const hotTags = rows
          .filter((row) => row.count > 0)
          .slice(0, 10)
          .map((row) => normalizedRows.get(row.tag_norm));
        sendJson(
          res,
          200,
          {
            presetTags: PRESET_TAGS,
            recommendedTags: RECOMMENDED_TAGS,
            tags: [...presetEntries, ...otherEntries],
            hotTags,
          },
          newCookies
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/users/me/threads') {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录' }, newCookies);
          return;
        }
        const threadRows = selectUserThreadNotes.all(sessionUser.id);
        const byThread = new Map();
        for (const row of threadRows) {
          const tid = Number(row.thread_id);
          if (!byThread.has(tid)) byThread.set(tid, []);
          byThread.get(tid).push(row);
        }
        const threads = [];
        for (const [threadId, items] of byThread.entries()) {
          if (items.length < 2) continue;
          const root = items[0];
          let latestCreatedAt = root.created_at;
          for (const item of items) {
            if (item.created_at > latestCreatedAt) latestCreatedAt = item.created_at;
          }
          threads.push({
            threadId,
            rootNoteId: Number(root.id),
            rootTitle: root.title,
            count: items.length,
            latestCreatedAt,
          });
        }
        threads.sort((a, b) => {
          if (b.latestCreatedAt !== a.latestCreatedAt) {
            return b.latestCreatedAt.localeCompare(a.latestCreatedAt);
          }
          return b.threadId - a.threadId;
        });

        const recentNotes = selectUserRecentNotes.all(sessionUser.id).map((r) => ({
          id: Number(r.id),
          title: r.title,
          threadId: r.thread_id ?? null,
          threadPosition: r.thread_position ?? null,
          createdAt: r.created_at,
        }));

        sendJson(res, 200, { threads, recentNotes }, newCookies);
        return;
      }

      const userFollowMatch = /^\/api\/users\/([^/]+)\/follow$/.exec(pathname);
      if ((method === 'POST' || method === 'DELETE') && userFollowMatch) {
        req.resume();
        if (!sessionUser) {
          sendJson(
            res,
            401,
            { error: method === 'POST' ? '请先登录后再关注作者' : '请先登录后再取消关注' },
            newCookies
          );
          return;
        }
        const targetUserId = parsePositiveId(userFollowMatch[1]);
        if (!targetUserId) {
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        const targetUser = selectUserById.get(targetUserId);
        if (!targetUser) {
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        if (sessionUser.id === targetUserId) {
          sendJson(
            res,
            400,
            { error: method === 'POST' ? '不能关注自己' : '不能取消关注自己' },
            newCookies
          );
          return;
        }
        const now = new Date().toISOString();
        let followNotifRow = null;
        let followNotifRetracted = false;
        runInTransaction(db, () => {
          if (method === 'POST') {
            const info = insertFollow.run(sessionUser.id, targetUserId, now);
            if (info.changes > 0 && sessionUser.id !== targetUserId) {
              upsertFollowNotification.run(
                targetUserId,
                sessionUser.id,
                sessionUser.username,
                now,
                now
              );
              followNotifRow = selectFollowNotificationEnriched.get(
                targetUserId,
                sessionUser.id
              );
            }
          } else {
            deleteFollow.run(sessionUser.id, targetUserId);
            const delInfo = deleteFollowNotification.run(targetUserId, sessionUser.id);
            followNotifRetracted = Number(delInfo.changes) > 0;
          }
        });
        if (followNotifRow) {
          emitNotificationEvent(targetUserId, followNotifRow, 'follow');
        } else if (followNotifRetracted) {
          emitUnreadSync(targetUserId, 'unfollow');
        }
        const followerCount = selectFollowerCountByUser.get(targetUserId).count;
        const followingCount = selectFollowingCountByUser.get(targetUserId).count;
        const actorFollowingCount = selectFollowingCountByUser.get(sessionUser.id).count;
        sendJson(
          res,
          200,
          {
            ok: true,
            userId: targetUserId,
            isFollowing: method === 'POST',
            followerCount,
            followingCount,
            actorFollowingCount,
          },
          newCookies
        );
        return;
      }

      const userProfileMatch = /^\/api\/users\/([^/]+)\/profile$/.exec(pathname);
      if (method === 'GET' && userProfileMatch) {
        const targetUserId = parsePositiveId(userProfileMatch[1]);
        if (!targetUserId) {
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        const targetUser = selectUserById.get(targetUserId);
        if (!targetUser) {
          sendJson(res, 404, { error: '用户不存在' }, newCookies);
          return;
        }
        const tab = String(url.searchParams.get('tab') || 'posts').trim().toLowerCase();
        if (tab !== 'posts' && tab !== 'bookmarks' && tab !== 'likes') {
          sendJson(res, 400, { error: '不支持的主页分类' }, newCookies);
          return;
        }
        const pagination = parsePagination(url);
        if (!pagination.ok) {
          sendJson(res, pagination.status, { error: pagination.error }, newCookies);
          return;
        }
        const { limit, offset } = pagination;
        const isSelf = Boolean(sessionUser && sessionUser.id === targetUser.id);
        if (tab === 'bookmarks' && !isSelf) {
          sendJson(res, 403, { error: '仅本人可查看收藏列表' }, newCookies);
          return;
        }
        const actorKey = sessionUser
          ? `user:${sessionUser.id}`
          : `visitor:${ensureVisitor()}`;

        const followingCount = selectFollowingCountByUser.get(targetUser.id).count;
        const followerCount = selectFollowerCountByUser.get(targetUser.id).count;
        const likeReceivedCount = selectAuthorLikeReceivedCount.get(targetUser.id).count;
        const postCount = selectAuthorPostCount.get(targetUser.id).count;
        const targetActorKey = `user:${targetUser.id}`;
        const likeGivenCount = selectUserLikeGivenCount.get(targetActorKey).count;
        const bookmarkCount = isSelf
          ? selectTotalBookmarkedByUser.get(targetUser.id).count
          : null;
        const isFollowing = Boolean(
          sessionUser && !isSelf && selectFollowRow.get(sessionUser.id, targetUser.id)
        );
        const blockRelation =
          sessionUser && !isSelf
            ? getBlockRelation(db, sessionUser.id, targetUser.id)
            : { blockedByA: false, blockedByB: false, anyBlocked: false };

        let total;
        let rows;
        if (tab === 'posts') {
          total = postCount;
          rows = selectPostsByAuthorPage.all(targetUser.id, limit, offset);
        } else if (tab === 'likes') {
          total = likeGivenCount;
          rows = selectLikesByActorPage.all(targetActorKey, limit, offset);
        } else {
          total = bookmarkCount;
          rows = selectBookmarksByUserPage.all(targetUser.id, limit, offset);
        }

        const notes = hydrateNotes(rows, sessionUser, actorKey);
        const hasMore = offset + notes.length < total;
        const nextOffset = hasMore ? offset + notes.length : null;

        sendJson(
          res,
          200,
          {
            profile: {
              id: targetUser.id,
              username: targetUser.username,
              createdAt: targetUser.created_at,
              bio: targetUser.bio ?? null,
              isSelf,
              isFollowing,
              isBlockedByMe: blockRelation.blockedByA,
              hasBlockedMe: blockRelation.blockedByB,
              stats: {
                followingCount,
                followerCount,
                likeReceivedCount,
                postCount,
                likeGivenCount,
                bookmarkCount,
              },
            },
            tab,
            notes,
            total,
            limit,
            offset,
            hasMore,
            nextOffset,
          },
          newCookies
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/notes') {
        const pagination = parsePagination(url);
        if (!pagination.ok) {
          sendJson(res, pagination.status, { error: pagination.error }, newCookies);
          return;
        }
        const { limit, offset } = pagination;
        const hasRound2Params =
          url.searchParams.has('feed') ||
          url.searchParams.has('limit') ||
          url.searchParams.has('offset');

        const rawFeed = String(url.searchParams.get('feed') || 'discover').trim().toLowerCase();
        const feed = rawFeed === 'following' ? 'following' : 'discover';
        if (feed === 'following' && !sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看关注动态' }, newCookies);
          return;
        }

        const rawSort = String(url.searchParams.get('sort') || 'latest').trim().toLowerCase();
        const sort =
          rawSort === 'popular' ||
          rawSort === 'hot' ||
          rawSort === 'relevant' ||
          rawSort === 'for_you'
            ? rawSort
            : 'latest';
        const tag = String(url.searchParams.get('tag') || '').trim().replace(/\s+/g, ' ');
        const q = String(url.searchParams.get('q') || '').trim();
        const actorKey = sessionUser
          ? `user:${sessionUser.id}`
          : `visitor:${ensureVisitor()}`;

        const baseWhereClauses = [];
        const baseParams = [];
        let followingCount = 0;
        if (feed === 'following') {
          followingCount = selectFollowingCountByUser.get(sessionUser.id).count;
          baseWhereClauses.push(
            'EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.following_id = n.author_id) AND n.author_id != ?'
          );
          baseParams.push(sessionUser.id, sessionUser.id);
        }
        const tagNorm = tag ? tag.toLowerCase() : '';

        const sendNotesResponse = (notes, total) => {
          if (sort === 'relevant' && !hasRound2Params) {
            sendJson(res, 200, { notes, total, sort, tag, q }, newCookies);
            return;
          }
          const hasMore = offset + notes.length < total;
          const nextOffset = hasMore ? offset + notes.length : null;
          const payload = {
            notes,
            total,
            limit,
            offset,
            hasMore,
            nextOffset,
            feed,
            sort,
            tag,
            q,
          };
          if (feed === 'following') payload.followingCount = followingCount;
          sendJson(res, 200, payload, newCookies);
        };

        if (q) {
          const parsedDsl = parseSearchDsl(q);
          const isDegeneratePunctOnly =
            !parsedDsl.hasDsl &&
            parsedDsl.phrases.length === 0 &&
            parseQuery(parsedDsl.textQuery).tokens.length === 0;

          if (sort === 'relevant' && isDegeneratePunctOnly) {
            const where = [...baseWhereClauses];
            const params = [...baseParams];
            if (tagNorm) {
              where.push(
                'EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_norm = ?)'
              );
              params.push(tagNorm);
            }
            const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
            const total = db
              .prepare(`SELECT COUNT(*) AS count FROM notes n${whereSql}`)
              .get(...params).count;
            const rows = db
              .prepare(
                `SELECT n.* FROM notes n${whereSql} ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`
              )
              .all(...params, limit, offset);
            const notes = hydrateNotes(rows, sessionUser, actorKey);
            sendNotesResponse(notes, total);
            return;
          }

          const hybrid = searchNotesHybrid(db, {
            rawQuery: q,
            baseWhereClauses,
            baseParams,
            explicitTag: tagNorm || null,
            sort: sort === 'for_you' ? 'latest' : sort,
            hydrateTagsFn: getTagsForNoteIds,
          });

          let candidateRows = hybrid.rows;
          if (sort === 'relevant' && hybrid.scored.length > 1) {
            const parsedText = parsedDsl.textQuery ? parseQuery(parsedDsl.textQuery) : null;
            let maxBm25 = 0;
            for (const item of hybrid.scored) {
              if (item.bm25Score > maxBm25) maxBm25 = item.bm25Score;
            }
            const bm25TierOf = (bm25) => {
              if (!(maxBm25 > 0) || !(bm25 > 0)) return -999;
              return Math.round(Math.log2(bm25 / maxBm25));
            };
            const decorated = hybrid.scored.map((item) => {
              const baseScore =
                parsedText && parsedText.tokens.length > 0
                  ? scoreNote(item.note, parsedText).score
                  : 0;
              const coreScore =
                Math.round(
                  (baseScore +
                    (item.codeSymbolBoost || 0) +
                    (item.phraseBonus || 0) +
                    (item.cjkBigramScore || 0)) *
                    1e6
                ) / 1e6;
              return {
                note: item.note,
                coreScore,
                bm25Tier: bm25TierOf(item.bm25Score || 0),
              };
            });
            decorated.sort((a, b) => {
              if (b.coreScore !== a.coreScore) return b.coreScore - a.coreScore;
              if (b.bm25Tier !== a.bm25Tier) return b.bm25Tier - a.bm25Tier;
              const likeDiff = (b.note.like_count ?? 0) - (a.note.like_count ?? 0);
              if (likeDiff !== 0) return likeDiff;
              const timeA = String(a.note.created_at ?? '');
              const timeB = String(b.note.created_at ?? '');
              if (timeB !== timeA) return timeB < timeA ? -1 : 1;
              return (b.note.id ?? 0) - (a.note.id ?? 0);
            });
            candidateRows = decorated.map((entry) => entry.note);
          } else if (
            sort !== 'relevant' &&
            !parsedDsl.hasDsl &&
            parsedDsl.phrases.length === 0 &&
            candidateRows.length > 0
          ) {
            const needle = q.normalize('NFC').toLowerCase();
            candidateRows = candidateRows.filter((row) => {
              const title = String(row.title ?? '').normalize('NFC').toLowerCase();
              if (title.includes(needle)) return true;
              const content = String(row.content ?? '').normalize('NFC').toLowerCase();
              if (content.includes(needle)) return true;
              const tags = Array.isArray(row.tags) ? row.tags : [];
              return tags.some((t) => String(t).normalize('NFC').toLowerCase().includes(needle));
            });
          }

          if (sort === 'for_you') {
            const ranked = rankForYouNotes(db, {
              candidateRows,
              userId: sessionUser?.id ?? null,
              limit,
              offset,
            });
            const hydrated = hydrateNotes(ranked.rows, sessionUser, actorKey);
            const notes = hydrated.map((n) => {
              const reason = ranked.reasonByNoteId.get(n.id) || '精选推荐';
              return {
                ...n,
                recommendReason: reason,
                recommend_reason: reason,
              };
            });
            sendNotesResponse(notes, ranked.total);
            return;
          }

          const pageRows = candidateRows.slice(offset, offset + limit);
          const notes = hydrateNotes(pageRows, sessionUser, actorKey);
          sendNotesResponse(notes, candidateRows.length);
          return;
        }

        const where = [...baseWhereClauses];
        const params = [...baseParams];
        if (tagNorm) {
          where.push(
            'EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_norm = ?)'
          );
          params.push(tagNorm);
        }

        if (sort === 'for_you') {
          const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
          const candidateRows = db
            .prepare(`SELECT n.* FROM notes n${whereSql} ORDER BY n.created_at DESC, n.id DESC`)
            .all(...params);
          const ranked = rankForYouNotes(db, {
            candidateRows,
            userId: sessionUser?.id ?? null,
            limit,
            offset,
          });
          const hydrated = hydrateNotes(ranked.rows, sessionUser, actorKey);
          const notes = hydrated.map((n) => {
            const reason = ranked.reasonByNoteId.get(n.id) || '精选推荐';
            return {
              ...n,
              recommendReason: reason,
              recommend_reason: reason,
            };
          });
          sendNotesResponse(notes, ranked.total);
          return;
        }

        const orderBy =
          sort === 'popular' || sort === 'hot'
            ? 'n.like_count DESC, n.created_at DESC, n.id DESC'
            : 'n.created_at DESC, n.id DESC';
        const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
        const total = db
          .prepare(`SELECT COUNT(*) AS count FROM notes n${whereSql}`)
          .get(...params).count;
        const rows = db
          .prepare(`SELECT n.* FROM notes n${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
          .all(...params, limit, offset);
        const notes = hydrateNotes(rows, sessionUser, actorKey);
        sendNotesResponse(notes, total);
        return;
      }

      const noteCommentsMatch = /^\/api\/notes\/([^/]+)\/comments$/.exec(pathname);
      if (method === 'GET' && noteCommentsMatch) {
        const noteId = parsePositiveId(noteCommentsMatch[1]);
        if (!noteId) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const note = selectNoteById.get(noteId);
        if (!note) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const likedSet = sessionUser
          ? new Set(
              selectCommentLikesForNoteUser
                .all(noteId, sessionUser.id)
                .map((r) => r.comment_id)
            )
          : new Set();
        const canDeleteRow = (row) =>
          Boolean(
            sessionUser &&
              (sessionUser.id === row.author_id || sessionUser.id === note.author_id)
          );

        const topRows = selectTopCommentsByNote.all(noteId);
        const replyRows = selectRepliesByNote.all(noteId);
        const topById = new Map();
        const comments = topRows.map((row) => {
          const formatted = formatComment(
            row,
            likedSet.has(row.id),
            canDeleteRow(row),
            true
          );
          topById.set(row.id, formatted);
          return formatted;
        });
        for (const row of replyRows) {
          const top = topById.get(row.root_id);
          if (!top) continue;
          top.replies.push(
            formatComment(row, likedSet.has(row.id), canDeleteRow(row), false)
          );
        }
        const commentCount = topRows.length + replyRows.length;
        sendJson(res, 200, { noteId, commentCount, comments }, newCookies);
        return;
      }

      if (method === 'POST' && noteCommentsMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再发表评论' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(noteCommentsMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const existingNote = selectNoteById.get(noteId);
        if (!existingNote) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateCommentInput(body.data);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { content, parentId } = validation.data;
        const createdAt = new Date().toISOString();

        const result = runInTransaction(db, () => {
          const note = selectNoteById.get(noteId);
          if (!note) return { status: 404, payload: { error: '笔记不存在' } };

          let rootId = null;
          let replyToUserId = null;
          let replyToUsername = null;
          if (parentId !== null) {
            const parent = selectCommentById.get(parentId);
            if (!parent) {
              return { status: 404, payload: { error: '要回复的评论不存在' } };
            }
            if (parent.note_id !== noteId) {
              return { status: 400, payload: { error: '回复目标不属于当前笔记' } };
            }
            rootId = parent.root_id ?? parent.id;
            replyToUserId = parent.author_id;
            replyToUsername = parent.author_username;
          }

          const info = insertComment.run(
            noteId,
            parentId,
            rootId,
            replyToUserId,
            replyToUsername,
            sessionUser.id,
            sessionUser.username,
            content,
            createdAt
          );
          const commentId = Number(info.lastInsertRowid);
          let notifRow = null;
          let notifRecipientId = null;
          let notifReason = null;
          if (parentId === null) {
            if (note.author_id !== sessionUser.id) {
              const notifInfo = insertCommentNotification.run(
                note.author_id,
                'comment',
                sessionUser.id,
                sessionUser.username,
                noteId,
                commentId,
                createdAt,
                createdAt
              );
              notifRecipientId = note.author_id;
              notifReason = 'comment';
              notifRow = selectNotificationByIdEnriched.get(Number(notifInfo.lastInsertRowid));
            }
          } else if (replyToUserId !== null && replyToUserId !== sessionUser.id) {
            const notifInfo = insertCommentNotification.run(
              replyToUserId,
              'reply',
              sessionUser.id,
              sessionUser.username,
              noteId,
              commentId,
              createdAt,
              createdAt
            );
            notifRecipientId = replyToUserId;
            notifReason = 'reply';
            notifRow = selectNotificationByIdEnriched.get(Number(notifInfo.lastInsertRowid));
          }
          const row = selectCommentById.get(commentId);
          const commentCount = selectCommentCountForNote.get(noteId).count;
          const comment = formatComment(row, false, true, rootId === null);
          return {
            status: 201,
            payload: { comment, commentCount },
            notifRow,
            notifRecipientId,
            notifReason,
          };
        });

        if (result.notifRow && result.notifRecipientId) {
          emitNotificationEvent(result.notifRecipientId, result.notifRow, result.notifReason);
        }
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/bookmarks/folders') {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再查看收藏夹' }, newCookies);
          return;
        }
        ensureDefaultBookmarkFolder(sessionUser.id);
        const folders = selectBookmarkFoldersByUser
          .all(sessionUser.id)
          .map((row) => formatBookmarkFolder(row));
        const totalBookmarked = selectTotalBookmarkedByUser.get(sessionUser.id).count;
        sendJson(res, 200, { folders, totalBookmarked }, newCookies);
        return;
      }

      if (method === 'POST' && pathname === '/api/bookmarks/folders') {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再创建收藏夹' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateBookmarkFolderInput(body.data);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { name } = validation.data;
        const nameNorm = name.toLowerCase();
        const createdAt = new Date().toISOString();
        let result;
        try {
          result = runInTransaction(db, () => {
            ensureDefaultBookmarkFolder(sessionUser.id);
            if (nameNorm === DEFAULT_BOOKMARK_FOLDER_NAME_NORM) {
              return {
                status: 409,
                payload: { error: '收藏夹名称已存在', errors: { name: '收藏夹名称已存在' } },
              };
            }
            const existing = selectBookmarkFolderByUserAndNorm.get(sessionUser.id, nameNorm);
            if (existing) {
              return {
                status: 409,
                payload: { error: '收藏夹名称已存在', errors: { name: '收藏夹名称已存在' } },
              };
            }
            const info = insertBookmarkFolder.run(sessionUser.id, name, nameNorm, createdAt);
            const row = selectBookmarkFolderById.get(Number(info.lastInsertRowid));
            return {
              status: 201,
              payload: { folder: formatBookmarkFolder(row, 0) },
            };
          });
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            sendJson(
              res,
              409,
              { error: '收藏夹名称已存在', errors: { name: '收藏夹名称已存在' } },
              newCookies
            );
            return;
          }
          throw err;
        }
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      const bookmarkFolderIdMatch = /^\/api\/bookmarks\/folders\/([^/]+)$/.exec(pathname);
      if (method === 'PATCH' && bookmarkFolderIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再修改收藏夹' }, newCookies);
          return;
        }
        const folderId = parsePositiveId(bookmarkFolderIdMatch[1]);
        if (!folderId) {
          req.resume();
          sendJson(res, 404, { error: '收藏夹不存在' }, newCookies);
          return;
        }
        const existingFolder = selectBookmarkFolderById.get(folderId);
        if (!existingFolder || existingFolder.user_id !== sessionUser.id) {
          req.resume();
          sendJson(res, 404, { error: '收藏夹不存在' }, newCookies);
          return;
        }
        if (existingFolder.is_default === 1) {
          req.resume();
          sendJson(res, 400, { error: '默认收藏夹不可重命名' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateBookmarkFolderInput(body.data);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { name } = validation.data;
        const nameNorm = name.toLowerCase();
        let result;
        try {
          result = runInTransaction(db, () => {
            const currentFolder = selectBookmarkFolderById.get(folderId);
            if (!currentFolder || currentFolder.user_id !== sessionUser.id) {
              return { status: 404, payload: { error: '收藏夹不存在' } };
            }
            ensureDefaultBookmarkFolder(sessionUser.id);
            const refreshedFolder = selectBookmarkFolderById.get(folderId);
            if (refreshedFolder.is_default === 1) {
              return { status: 400, payload: { error: '默认收藏夹不可重命名' } };
            }
            if (nameNorm === DEFAULT_BOOKMARK_FOLDER_NAME_NORM) {
              return {
                status: 409,
                payload: { error: '收藏夹名称已存在', errors: { name: '收藏夹名称已存在' } },
              };
            }
            const duplicate = selectBookmarkFolderByUserAndNormExcluding.get(
              sessionUser.id,
              nameNorm,
              folderId
            );
            if (duplicate) {
              return {
                status: 409,
                payload: { error: '收藏夹名称已存在', errors: { name: '收藏夹名称已存在' } },
              };
            }
            updateBookmarkFolderName.run(name, nameNorm, folderId, sessionUser.id);
            const updatedRow = selectBookmarkFolderById.get(folderId);
            const noteCount = selectBookmarkCountByFolder.get(folderId).count;
            return {
              status: 200,
              payload: { folder: formatBookmarkFolder(updatedRow, noteCount) },
            };
          });
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            sendJson(
              res,
              409,
              { error: '收藏夹名称已存在', errors: { name: '收藏夹名称已存在' } },
              newCookies
            );
            return;
          }
          throw err;
        }
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'DELETE' && bookmarkFolderIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再删除收藏夹' }, newCookies);
          return;
        }
        const folderId = parsePositiveId(bookmarkFolderIdMatch[1]);
        if (!folderId) {
          req.resume();
          sendJson(res, 404, { error: '收藏夹不存在' }, newCookies);
          return;
        }
        const result = runInTransaction(db, () => {
          const folder = selectBookmarkFolderById.get(folderId);
          if (!folder || folder.user_id !== sessionUser.id) {
            return { status: 404, payload: { error: '收藏夹不存在' } };
          }
          if (folder.is_default === 1) {
            return { status: 400, payload: { error: '默认收藏夹不可删除' } };
          }
          const deletedBookmarkCount = selectBookmarkCountByFolder.get(folderId).count;
          const affectedNotes = selectNoteIdsInBookmarkFolder.all(folderId, sessionUser.id);
          deleteBookmarkFolderById.run(folderId, sessionUser.id);
          const retractedAuthorIds = new Set();
          for (const item of affectedNotes) {
            if (item.author_id === sessionUser.id) continue;
            const remaining = selectUserBookmarkFoldersForNote.all(item.note_id, sessionUser.id).length;
            if (remaining === 0) {
              const delInfo = deleteNoteBookmarkNotification.run(
                item.author_id,
                item.note_id,
                sessionUser.id
              );
              if (Number(delInfo.changes) > 0) {
                retractedAuthorIds.add(item.author_id);
              }
            }
          }
          return {
            status: 200,
            payload: { ok: true, folderId, deletedBookmarkCount },
            retractedAuthorIds: Array.from(retractedAuthorIds),
          };
        });
        if (result.retractedAuthorIds?.length) {
          for (const authorId of result.retractedAuthorIds) {
            emitUnreadSync(authorId, 'bookmark_retracted');
          }
        }
        req.resume();
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/bookmarks') {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再查看收藏' }, newCookies);
          return;
        }
        const rawFolderId = String(url.searchParams.get('folderId') || '').trim();
        let folderId = null;
        if (rawFolderId && rawFolderId !== 'all') {
          const parsed = parsePositiveId(rawFolderId);
          if (!parsed) {
            sendJson(res, 404, { error: '收藏夹不存在' }, newCookies);
            return;
          }
          const folder = selectBookmarkFolderById.get(parsed);
          if (!folder || folder.user_id !== sessionUser.id) {
            sendJson(res, 404, { error: '收藏夹不存在' }, newCookies);
            return;
          }
          folderId = parsed;
        }
        const q = String(url.searchParams.get('q') || '').trim();
        const tag = String(url.searchParams.get('tag') || '').trim().replace(/\s+/g, ' ');
        const tagNorm = tag.toLowerCase();

        const where = ['nb.user_id = ?'];
        const params = [sessionUser.id];
        if (folderId !== null) {
          where.push('nb.folder_id = ?');
          params.push(folderId);
        }
        if (tagNorm) {
          where.push(
            'EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_norm = ?)'
          );
          params.push(tagNorm);
        }
        if (q) {
          const needle = `%${escapeLike(q.toLowerCase())}%`;
          where.push(
            `(LOWER(n.title) LIKE ? ESCAPE '\\' OR LOWER(n.content) LIKE ? ESCAPE '\\' OR
              EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND LOWER(nt.tag) LIKE ? ESCAPE '\\'))`
          );
          params.push(needle, needle, needle);
        }

        const sql = `
          SELECT n.*, MAX(nb.created_at) AS bookmarked_at
          FROM note_bookmarks nb
          JOIN notes n ON n.id = nb.note_id
          WHERE ${where.join(' AND ')}
          GROUP BY n.id
          ORDER BY MAX(nb.created_at) DESC, n.id DESC
        `;
        const rows = db.prepare(sql).all(...params);
        const hydrated = hydrateNotes(rows, sessionUser, `user:${sessionUser.id}`);
        const notes = hydrated.map((note, idx) => ({
          ...note,
          bookmarkedAt: rows[idx].bookmarked_at,
        }));

        sendJson(
          res,
          200,
          { notes, total: notes.length, folderId: folderId || null, q, tag },
          newCookies
        );
        return;
      }

      const noteBookmarkMatch = /^\/api\/notes\/([^/]+)\/bookmark$/.exec(pathname);
      if (method === 'POST' && noteBookmarkMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再收藏笔记' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(noteBookmarkMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const existingNote = selectNoteById.get(noteId);
        if (!existingNote) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateBookmarkUpdateInput(body.data);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { mode, folderIds } = validation.data;
        const createdAt = new Date().toISOString();

        const result = runInTransaction(db, () => {
          const note = selectNoteById.get(noteId);
          if (!note) return { status: 404, payload: { error: '笔记不存在' } };

          const hadBookmarks = selectUserBookmarkFoldersForNote.all(noteId, sessionUser.id).length > 0;
          if (mode === 'toggle') {
            if (hadBookmarks) {
              deleteUserBookmarksForNote.run(noteId, sessionUser.id);
            } else {
              const defaultFolder = ensureDefaultBookmarkFolder(sessionUser.id);
              insertNoteBookmark.run(noteId, sessionUser.id, defaultFolder.id, createdAt);
            }
          } else {
            for (const fid of folderIds) {
              const folder = selectBookmarkFolderById.get(fid);
              if (!folder || folder.user_id !== sessionUser.id) {
                return { status: 404, payload: { error: '收藏夹不存在' } };
              }
            }
            deleteUserBookmarksForNote.run(noteId, sessionUser.id);
            for (const fid of folderIds) {
              insertNoteBookmark.run(noteId, sessionUser.id, fid, createdAt);
            }
          }
          const hasBookmarks = selectUserBookmarkFoldersForNote.all(noteId, sessionUser.id).length > 0;
          let bookmarkNotifRow = null;
          let retractedRecipientId = null;
          if (note.author_id !== sessionUser.id) {
            if (!hadBookmarks && hasBookmarks) {
              upsertNoteBookmarkNotification.run(
                note.author_id,
                sessionUser.id,
                sessionUser.username,
                noteId,
                createdAt,
                createdAt
              );
              bookmarkNotifRow = selectNoteBookmarkNotificationEnriched.get(
                note.author_id,
                noteId,
                sessionUser.id
              );
            } else if (hadBookmarks && !hasBookmarks) {
              const delInfo = deleteNoteBookmarkNotification.run(
                note.author_id,
                noteId,
                sessionUser.id
              );
              if (Number(delInfo.changes) > 0) {
                retractedRecipientId = note.author_id;
              }
            }
          }

          return {
            status: 200,
            payload: getBookmarkStateForNoteUser(noteId, sessionUser.id),
            bookmarkNotifRow,
            retractedRecipientId,
          };
        });

        if (result.bookmarkNotifRow) {
          emitNotificationEvent(
            result.bookmarkNotifRow.recipient_id,
            result.bookmarkNotifRow,
            'note_bookmark'
          );
        } else if (result.retractedRecipientId) {
          emitUnreadSync(result.retractedRecipientId, 'bookmark_retracted');
        }
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'DELETE' && noteBookmarkMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再取消收藏' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(noteBookmarkMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const rawFolderId = String(url.searchParams.get('folderId') || '').trim();
        const result = runInTransaction(db, () => {
          const note = selectNoteById.get(noteId);
          if (!note) return { status: 404, payload: { error: '笔记不存在' } };

          const hadBookmarks = selectUserBookmarkFoldersForNote.all(noteId, sessionUser.id).length > 0;
          if (rawFolderId) {
            const folderId = parsePositiveId(rawFolderId);
            if (!folderId) return { status: 404, payload: { error: '收藏夹不存在' } };
            const folder = selectBookmarkFolderById.get(folderId);
            if (!folder || folder.user_id !== sessionUser.id) {
              return { status: 404, payload: { error: '收藏夹不存在' } };
            }
            deleteUserBookmarkForNoteFolder.run(noteId, sessionUser.id, folderId);
          } else {
            deleteUserBookmarksForNote.run(noteId, sessionUser.id);
          }
          const hasBookmarks = selectUserBookmarkFoldersForNote.all(noteId, sessionUser.id).length > 0;
          let retractedRecipientId = null;
          if (hadBookmarks && !hasBookmarks && note.author_id !== sessionUser.id) {
            const delInfo = deleteNoteBookmarkNotification.run(
              note.author_id,
              noteId,
              sessionUser.id
            );
            if (Number(delInfo.changes) > 0) {
              retractedRecipientId = note.author_id;
            }
          }

          return {
            status: 200,
            payload: getBookmarkStateForNoteUser(noteId, sessionUser.id),
            retractedRecipientId,
          };
        });
        if (result.retractedRecipientId) {
          emitUnreadSync(result.retractedRecipientId, 'bookmark_retracted');
        }
        req.resume();
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'POST' && pathname === '/api/uploads') {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再上传图片' }, newCookies);
          return;
        }
        const parsed = await parseMultipartImages(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { error: parsed.error }, newCookies);
          return;
        }

        const validated = [];
        for (const file of parsed.files) {
          const check = validateAndInspectImage(file.buffer, {
            declaredMime: file.declaredMime,
            originalFilename: file.originalFilename,
          });
          if (!check.ok) {
            sendJson(res, check.status, { error: check.error }, newCookies);
            return;
          }
          validated.push({ buffer: file.buffer, info: check });
        }

        const createdAt = new Date().toISOString();
        const writtenFiles = [];
        let insertedRows;
        try {
          const prepared = validated.map(({ buffer, info }) => {
            const filename = `${crypto.randomUUID()}${info.ext}`;
            const filePath = path.join(resolvedUploadsDir, filename);
            fs.writeFileSync(filePath, buffer, { flag: 'wx' });
            writtenFiles.push(filename);
            return { filename, url: `/uploads/${filename}`, info };
          });

          insertedRows = runInTransaction(db, () => {
            const rows = [];
            for (const item of prepared) {
              const info = insertNoteImage.run(
                null,
                sessionUser.id,
                item.filename,
                item.url,
                item.info.mimeType,
                item.info.size,
                item.info.width,
                item.info.height,
                0,
                createdAt
              );
              rows.push(selectImageById.get(Number(info.lastInsertRowid)));
            }
            return rows;
          });
        } catch (err) {
          for (const filename of writtenFiles) {
            safeUnlinkUpload(resolvedUploadsDir, filename);
          }
          throw err;
        }

        sendJson(
          res,
          201,
          { images: insertedRows.map(formatImage) },
          newCookies
        );
        return;
      }

      const uploadIdMatch = /^\/api\/uploads\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && uploadIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再删除图片' }, newCookies);
          return;
        }
        const imageId = parsePositiveId(uploadIdMatch[1]);
        if (!imageId) {
          req.resume();
          sendJson(res, 404, { error: '图片不存在' }, newCookies);
          return;
        }
        const result = runInTransaction(db, () => {
          const row = selectImageById.get(imageId);
          if (!row) {
            return { status: 404, payload: { error: '图片不存在' }, cleanup: [] };
          }
          if (row.is_seed === 1) {
            return { status: 403, payload: { error: '系统示例图片不可删除' }, cleanup: [] };
          }
          if (row.note_id !== null) {
            return {
              status: 409,
              payload: { error: '已绑定笔记的图片请通过编辑笔记移除' },
              cleanup: [],
            };
          }
          if (row.uploader_id !== sessionUser.id) {
            return {
              status: 403,
              payload: { error: '无权删除其他账号上传的图片' },
              cleanup: [],
            };
          }
          deleteImageById.run(imageId);
          return {
            status: 200,
            payload: { ok: true, id: imageId },
            cleanup: [{ filename: row.filename, is_seed: row.is_seed }],
          };
        });
        cleanupUnreferencedFiles(result.cleanup);
        req.resume();
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/notes/resolve-ref') {
        const ref = String(url.searchParams.get('ref') || '').trim();
        const kind = String(url.searchParams.get('kind') || '').trim().toLowerCase();
        if (!ref) {
          sendJson(res, 400, { error: '请提供有效的引用参数 ref' }, newCookies);
          return;
        }

        const parseRefId = (rawRef) => {
          const m = /^(?:note-|#)?([1-9]\d*)$/i.exec(rawRef);
          if (!m) return null;
          const num = Number(m[1]);
          return Number.isSafeInteger(num) && num > 0 ? num : null;
        };

        let found = null;
        if (kind === 'id') {
          const targetId = parseRefId(ref);
          if (targetId !== null) {
            found = selectNoteRefById.get(targetId) || null;
          }
        } else if (kind === 'title') {
          found = selectNoteRefByTitle.get(ref) || null;
        } else {
          const targetId = parseRefId(ref);
          if (targetId !== null) {
            found = selectNoteRefById.get(targetId) || null;
          }
          if (!found) {
            found = selectNoteRefByTitle.get(ref) || null;
          }
        }

        if (!found) {
          sendJson(res, 404, { error: '未找到对应引用笔记' }, newCookies);
          return;
        }

        sendJson(
          res,
          200,
          {
            note: {
              id: Number(found.id),
              title: found.title,
              authorUsername: found.author_username,
            },
          },
          newCookies
        );
        return;
      }

      const revisionsListMatch = /^\/api\/notes\/([^/]+)\/revisions$/.exec(pathname);
      if (method === 'GET' && revisionsListMatch) {
        const noteId = parsePositiveId(revisionsListMatch[1]);
        if (!noteId) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const noteRow = selectNoteById.get(noteId);
        if (!noteRow) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const payload = listNoteRevisions(db, noteId);
        if (!payload) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const canRollback = Boolean(
          sessionUser && Number(sessionUser.id) === Number(noteRow.author_id)
        );
        sendJson(res, 200, { ...payload, canRollback }, newCookies);
        return;
      }

      const revisionDiffMatch = /^\/api\/notes\/([^/]+)\/revisions\/([^/]+)\/diff$/.exec(pathname);
      if (method === 'GET' && revisionDiffMatch) {
        const noteId = parsePositiveId(revisionDiffMatch[1]);
        const revId = parsePositiveId(revisionDiffMatch[2]);
        if (!noteId) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        if (!revId) {
          sendJson(res, 404, { error: '历史版本不存在' }, newCookies);
          return;
        }
        const compareParam = url.searchParams.get('compare') === 'current' ? 'current' : 'prev';
        const result = getRevisionDiff(db, noteId, revId, { compare: compareParam });
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(res, 200, result, newCookies);
        return;
      }

      const revisionRollbackMatch = /^\/api\/notes\/([^/]+)\/revisions\/([^/]+)\/rollback$/.exec(
        pathname
      );
      if (method === 'POST' && revisionRollbackMatch) {
        req.resume();
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再回滚历史版本' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(revisionRollbackMatch[1]);
        const revId = parsePositiveId(revisionRollbackMatch[2]);
        if (!noteId) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        if (!revId) {
          sendJson(res, 404, { error: '历史版本不存在' }, newCookies);
          return;
        }
        const result = rollbackNoteToRevision(db, {
          noteId,
          revId,
          userId: sessionUser.id,
          nowIso: new Date().toISOString(),
        });
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        const updatedRow = selectNoteById.get(noteId);
        const actorKey = `user:${sessionUser.id}`;
        const note = hydrateSingleNoteDetail(updatedRow, sessionUser, actorKey);
        sendJson(
          res,
          200,
          {
            note,
            revision: result.revision,
            rolledBackFromRevisionNumber: result.rolledBackFromRevisionNumber,
            totalRevisions: result.totalRevisions,
          },
          newCookies
        );
        return;
      }

      const noteIdMatch = /^\/api\/notes\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && noteIdMatch) {
        const id = parsePositiveId(noteIdMatch[1]);
        if (!id) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const row = selectNoteById.get(id);
        if (!row) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const actorKey = sessionUser
          ? `user:${sessionUser.id}`
          : `visitor:${ensureVisitor()}`;
        sendJson(
          res,
          200,
          { note: hydrateSingleNoteDetail(row, sessionUser, actorKey) },
          newCookies
        );
        return;
      }

      if (method === 'PUT' && noteIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再编辑笔记' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(noteIdMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const existing = selectNoteById.get(noteId);
        if (!existing) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        if (sessionUser.id !== existing.author_id) {
          req.resume();
          sendJson(res, 403, { error: '无权编辑该笔记' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateNoteInput(body.data);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const { title, content, tags, imageIds, quoteOfNoteId } = validation.data;
        const hasQuoteOfNoteId =
          Object.prototype.hasOwnProperty.call(body.data, 'quoteOfNoteId') &&
          body.data.quoteOfNoteId !== undefined;
        const summary = extractPlainSummary(content);
        const updatedAt = new Date().toISOString();

        const result = runInTransaction(db, () => {
          const current = selectNoteById.get(noteId);
          if (!current) return { status: 404, payload: { error: '笔记不存在' }, cleanup: [] };
          if (sessionUser.id !== current.author_id) {
            return { status: 403, payload: { error: '无权编辑该笔记' }, cleanup: [] };
          }

          let nextQuoteOfNoteId = current.quote_of_note_id ?? null;
          if (hasQuoteOfNoteId) {
            if (quoteOfNoteId !== null) {
              if (!selectNoteById.get(quoteOfNoteId)) {
                return {
                  status: 404,
                  payload: { error: '引用的原笔记不存在' },
                  cleanup: [],
                };
              }
              if (wouldCreateQuoteCycle(db, noteId, quoteOfNoteId)) {
                return {
                  status: 400,
                  payload: { error: '不能引用当前笔记或形成循环引用' },
                  cleanup: [],
                };
              }
            }
            nextQuoteOfNoteId = quoteOfNoteId;
          }

          let removedFiles = [];
          if (imageIds !== undefined) {
            const currentImages = selectImagesByNote.all(noteId);
            for (const imageId of imageIds) {
              const imgRow = selectImageById.get(imageId);
              if (!imgRow) {
                return {
                  status: 400,
                  payload: {
                    error: '图片不存在或已失效',
                    errors: { imageIds: '图片不存在或已失效' },
                  },
                  cleanup: [],
                };
              }
              if (imgRow.note_id === noteId) continue;
              if (imgRow.is_seed === 1) {
                return {
                  status: 403,
                  payload: { error: '无权绑定系统示例图片' },
                  cleanup: [],
                };
              }
              if (imgRow.note_id !== null) {
                return {
                  status: 409,
                  payload: { error: '图片已绑定其他笔记' },
                  cleanup: [],
                };
              }
              if (imgRow.uploader_id !== sessionUser.id) {
                return {
                  status: 403,
                  payload: { error: '无权绑定其他账号上传的图片' },
                  cleanup: [],
                };
              }
            }

            const keepSet = new Set(imageIds);
            const removedRows = currentImages.filter((r) => !keepSet.has(r.id));
            removedFiles = removedRows.map((r) => ({
              filename: r.filename,
              is_seed: r.is_seed,
            }));
            for (const r of removedRows) {
              deleteImageById.run(r.id);
            }
            imageIds.forEach((imageId, position) => {
              bindImageToNote.run(noteId, position, imageId);
            });
          }

          ensureBaselineRevisionForNote(db, noteId);
          updateNote.run(title, content, summary, updatedAt, nextQuoteOfNoteId, noteId);
          deleteTagsByNote.run(noteId);
          tags.forEach((tag, position) => {
            insertTag.run(noteId, tag, tag.toLowerCase(), position);
          });
          syncNoteLinks(db, noteId, content, updatedAt);
          syncNoteFts(db, noteId);
          recordNoteRevision(db, {
            noteId,
            title,
            content,
            tags,
            summary,
            editorUserId: sessionUser.id,
            createdAt: updatedAt,
          });

          const updatedRow = selectNoteById.get(noteId);
          const actorKey = `user:${sessionUser.id}`;
          return {
            status: 200,
            cleanup: removedFiles,
            payload: {
              note: hydrateSingleNoteDetail(updatedRow, sessionUser, actorKey),
            },
          };
        });

        cleanupUnreferencedFiles(result.cleanup);
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'DELETE' && noteIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再删除笔记' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(noteIdMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const existing = selectNoteById.get(noteId);
        if (!existing) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        if (sessionUser.id !== existing.author_id) {
          req.resume();
          sendJson(res, 403, { error: '无权删除该笔记' }, newCookies);
          return;
        }

        const result = runInTransaction(db, () => {
          const current = selectNoteById.get(noteId);
          if (!current) return { status: 404, payload: { error: '笔记不存在' }, cleanup: [] };
          if (sessionUser.id !== current.author_id) {
            return { status: 403, payload: { error: '无权删除该笔记' }, cleanup: [] };
          }
          const imageFiles = selectImageFilesByNote.all(noteId);
          deleteNoteById.run(noteId);
          deleteNoteFts(db, noteId);
          return { status: 200, payload: { ok: true, noteId }, cleanup: imageFiles };
        });

        cleanupUnreferencedFiles(result.cleanup);
        req.resume();
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      if (method === 'POST' && pathname === '/api/notes') {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再发布笔记' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const validation = validateNoteInput(body.data);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error, errors: validation.errors }, newCookies);
          return;
        }
        const {
          title,
          content,
          tags,
          imageIds,
          threadId,
          continueFromNoteId,
          quoteOfNoteId,
          poll,
        } = validation.data;
        const summary = extractPlainSummary(content);
        const createdAt = new Date().toISOString();

        const result = runInTransaction(db, () => {
          if (imageIds && imageIds.length > 0) {
            for (const imageId of imageIds) {
              const imgRow = selectImageById.get(imageId);
              if (!imgRow) {
                return {
                  status: 400,
                  payload: {
                    error: '图片不存在或已失效',
                    errors: { imageIds: '图片不存在或已失效' },
                  },
                };
              }
              if (imgRow.is_seed === 1) {
                return { status: 403, payload: { error: '无权绑定系统示例图片' } };
              }
              if (imgRow.uploader_id !== sessionUser.id) {
                return { status: 403, payload: { error: '无权绑定其他账号上传的图片' } };
              }
              if (imgRow.note_id !== null) {
                return { status: 409, payload: { error: '图片已绑定其他笔记' } };
              }
            }
          }

          if (quoteOfNoteId !== null) {
            const quotedTarget = selectNoteById.get(quoteOfNoteId);
            if (!quotedTarget) {
              return { status: 404, payload: { error: '引用的原笔记不存在' } };
            }
          }

          const threadAssignment = resolveThreadAssignment(db, {
            authorId: sessionUser.id,
            threadId,
            continueFromNoteId,
          });
          if (!threadAssignment.ok) {
            return {
              status: threadAssignment.status,
              payload: { error: threadAssignment.error },
            };
          }

          const info = insertNote.run(
            title,
            content,
            summary,
            sessionUser.id,
            sessionUser.username,
            createdAt,
            threadAssignment.threadId,
            threadAssignment.threadPosition,
            quoteOfNoteId
          );
          const id = Number(info.lastInsertRowid);
          tags.forEach((tag, position) => {
            insertTag.run(id, tag, tag.toLowerCase(), position);
          });
          if (imageIds && imageIds.length > 0) {
            imageIds.forEach((imageId, position) => {
              bindImageToNote.run(id, position, imageId);
            });
          }
          if (poll) {
            createPollForNote(db, id, poll, createdAt);
          }
          syncNoteLinks(db, id, content, createdAt);
          syncNoteFts(db, id);
          recordNoteRevision(db, {
            noteId: id,
            title,
            content,
            tags,
            summary,
            editorUserId: sessionUser.id,
            createdAt,
          });

          const row = selectNoteById.get(id);
          const actorKey = `user:${sessionUser.id}`;
          return {
            status: 201,
            payload: { note: hydrateSingleNoteDetail(row, sessionUser, actorKey) },
          };
        });

        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      const likeMatch = /^\/api\/notes\/(\d+)\/like$/.exec(pathname);
      if (method === 'POST' && likeMatch) {
        const noteId = Number(likeMatch[1]);
        if (!Number.isSafeInteger(noteId) || noteId <= 0) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const actorKey = sessionUser
          ? `user:${sessionUser.id}`
          : `visitor:${ensureVisitor()}`;
        const createdAt = new Date().toISOString();

        const result = runInTransaction(db, () => {
          const note = db.prepare('SELECT id, author_id FROM notes WHERE id = ?').get(noteId);
          if (!note) return null;
          const existing = db
            .prepare('SELECT 1 FROM note_likes WHERE note_id = ? AND actor_key = ?')
            .get(noteId, actorKey);
          let liked;
          if (existing) {
            db.prepare('DELETE FROM note_likes WHERE note_id = ? AND actor_key = ?').run(
              noteId,
              actorKey
            );
            db.prepare('UPDATE notes SET like_count = MAX(0, like_count - 1) WHERE id = ?').run(
              noteId
            );
            liked = false;
          } else {
            db.prepare(
              'INSERT INTO note_likes (note_id, actor_key, created_at) VALUES (?, ?, ?)'
            ).run(noteId, actorKey, createdAt);
            db.prepare('UPDATE notes SET like_count = like_count + 1 WHERE id = ?').run(noteId);
            liked = true;
          }
          let likeNotifRow = null;
          let unlikeRecipientId = null;
          if (sessionUser && note.author_id !== sessionUser.id) {
            syncNoteLikeNotification(noteId, note.author_id, {
              isNewLike: liked,
              actorId: sessionUser.id,
              actorUsername: sessionUser.username,
              now: createdAt,
            });
            if (liked) {
              likeNotifRow = selectNoteLikeNotificationEnriched.get(note.author_id, noteId);
            } else {
              unlikeRecipientId = note.author_id;
            }
          }
          const updated = db.prepare('SELECT like_count FROM notes WHERE id = ?').get(noteId);
          return {
            payload: { noteId, liked, likeCount: updated.like_count },
            likeNotifRow,
            unlikeRecipientId,
          };
        });

        if (!result) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        if (result.likeNotifRow) {
          emitNotificationEvent(result.likeNotifRow.recipient_id, result.likeNotifRow, 'note_like');
        } else if (result.unlikeRecipientId) {
          emitUnreadSync(result.unlikeRecipientId, 'note_unlike');
        }
        sendJson(res, 200, result.payload, newCookies);
        return;
      }

      const commentLikeMatch = /^\/api\/comments\/([^/]+)\/like$/.exec(pathname);
      if (method === 'POST' && commentLikeMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再点赞评论' }, newCookies);
          return;
        }
        const commentId = parsePositiveId(commentLikeMatch[1]);
        if (!commentId) {
          req.resume();
          sendJson(res, 404, { error: '评论不存在' }, newCookies);
          return;
        }
        const createdAt = new Date().toISOString();
        const result = runInTransaction(db, () => {
          const comment = selectCommentById.get(commentId);
          if (!comment) return null;
          const existing = selectCommentLike.get(commentId, sessionUser.id);
          let liked;
          if (existing) {
            deleteCommentLike.run(commentId, sessionUser.id);
            decrementCommentLike.run(commentId);
            liked = false;
          } else {
            insertCommentLike.run(commentId, sessionUser.id, createdAt);
            incrementCommentLike.run(commentId);
            liked = true;
          }
          const updated = selectCommentById.get(commentId);
          return {
            commentId,
            noteId: comment.note_id,
            liked,
            likeCount: updated.like_count,
          };
        });
        if (!result) {
          req.resume();
          sendJson(res, 404, { error: '评论不存在' }, newCookies);
          return;
        }
        sendJson(res, 200, result, newCookies);
        return;
      }

      const commentIdMatch = /^\/api\/comments\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && commentIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再删除评论' }, newCookies);
          return;
        }
        const commentId = parsePositiveId(commentIdMatch[1]);
        if (!commentId) {
          req.resume();
          sendJson(res, 404, { error: '评论不存在' }, newCookies);
          return;
        }
        const result = runInTransaction(db, () => {
          const comment = selectCommentById.get(commentId);
          if (!comment) return { status: 404, payload: { error: '评论不存在' } };
          const note = selectNoteById.get(comment.note_id);
          if (
            !note ||
            (sessionUser.id !== comment.author_id && sessionUser.id !== note.author_id)
          ) {
            return { status: 403, payload: { error: '无权删除该评论' } };
          }
          const deletedCount =
            comment.root_id === null
              ? 1 + selectReplyCountByRoot.get(comment.id).count
              : 1;
          const affectedRecipients = (
            comment.root_id === null
              ? selectRootCommentNotificationRecipients.all(comment.id, comment.id)
              : selectCommentNotificationRecipients.all(comment.id)
          ).map((r) => Number(r.recipient_id));
          deleteCommentById.run(comment.id);
          const commentCount = selectCommentCountForNote.get(comment.note_id).count;
          return {
            status: 200,
            payload: {
              ok: true,
              commentId: comment.id,
              noteId: comment.note_id,
              deletedCount,
              commentCount,
            },
            affectedRecipients,
          };
        });
        if (result.affectedRecipients?.length) {
          for (const recipientId of result.affectedRecipients) {
            emitUnreadSync(recipientId, 'comment_deleted');
          }
        }
        req.resume();
        sendJson(res, result.status, result.payload, newCookies);
        return;
      }

      const notePollVoteMatch = /^\/api\/notes\/([^/]+)\/poll\/vote$/.exec(pathname);
      if (method === 'POST' && notePollVoteMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再投票' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(notePollVoteMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '该笔记未附带投票' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const result = voteOnNotePoll(db, {
          noteId,
          optionId: body.data?.optionId,
          userId: sessionUser.id,
        });
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(res, 200, { poll: result.poll }, newCookies);
        return;
      }

      const noteCommunityNotesMatch = /^\/api\/notes\/([^/]+)\/community-notes$/.exec(pathname);
      if (method === 'GET' && noteCommunityNotesMatch) {
        const noteId = parsePositiveId(noteCommunityNotesMatch[1]);
        if (!noteId || !selectNoteById.get(noteId)) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        sendJson(
          res,
          200,
          getCommunityNotesForDetail(db, noteId, sessionUser?.id ?? null),
          newCookies
        );
        return;
      }

      if (method === 'POST' && noteCommunityNotesMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再提交社区勘误附注' }, newCookies);
          return;
        }
        const noteId = parsePositiveId(noteCommunityNotesMatch[1]);
        if (!noteId) {
          req.resume();
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const result = createCommunityNote(db, {
          noteId,
          authorId: sessionUser.id,
          body: body.data?.body,
          sourceUrl: body.data?.sourceUrl,
        });
        if (!result.ok) {
          const payload = result.fieldErrors
            ? { error: result.error, errors: result.fieldErrors }
            : { error: result.error };
          sendJson(res, result.status, payload, newCookies);
          return;
        }
        sendJson(
          res,
          201,
          {
            communityNote: result.communityNote,
            communityNotes: getCommunityNotesForDetail(db, noteId, sessionUser.id),
          },
          newCookies
        );
        return;
      }

      const communityNoteVoteMatch = /^\/api\/community-notes\/([^/]+)\/vote$/.exec(pathname);
      if (method === 'POST' && communityNoteVoteMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再参与评分' }, newCookies);
          return;
        }
        const communityNoteId = parsePositiveId(communityNoteVoteMatch[1]);
        if (!communityNoteId) {
          req.resume();
          sendJson(res, 404, { error: '社区勘误附注不存在' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const result = voteCommunityNote(db, {
          communityNoteId,
          userId: sessionUser.id,
          helpful: body.data?.helpful,
        });
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(
          res,
          200,
          {
            communityNote: result.communityNote,
            communityNotes: getCommunityNotesForDetail(
              db,
              result.communityNote.noteId,
              sessionUser.id
            ),
          },
          newCookies
        );
        return;
      }

      const communityNoteRespondMatch = /^\/api\/community-notes\/([^/]+)\/respond$/.exec(pathname);
      if (method === 'POST' && communityNoteRespondMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再提交作者回应' }, newCookies);
          return;
        }
        const communityNoteId = parsePositiveId(communityNoteRespondMatch[1]);
        if (!communityNoteId) {
          req.resume();
          sendJson(res, 404, { error: '社区勘误附注不存在' }, newCookies);
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error }, newCookies);
          return;
        }
        const result = respondToCommunityNote(db, {
          communityNoteId,
          userId: sessionUser.id,
          response: body.data?.response,
        });
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(
          res,
          200,
          {
            communityNote: result.communityNote,
            communityNotes: getCommunityNotesForDetail(
              db,
              result.communityNote.noteId,
              sessionUser.id
            ),
          },
          newCookies
        );
        return;
      }

      const communityNoteIdMatch = /^\/api\/community-notes\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && communityNoteIdMatch) {
        if (!sessionUser) {
          req.resume();
          sendJson(res, 401, { error: '请先登录后再操作' }, newCookies);
          return;
        }
        const communityNoteId = parsePositiveId(communityNoteIdMatch[1]);
        if (!communityNoteId) {
          req.resume();
          sendJson(res, 404, { error: '社区勘误附注不存在' }, newCookies);
          return;
        }
        const result = deleteCommunityNote(db, {
          communityNoteId,
          userId: sessionUser.id,
        });
        req.resume();
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error }, newCookies);
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            id: result.id,
            noteId: result.noteId,
            communityNotes: getCommunityNotesForDetail(db, result.noteId, sessionUser.id),
          },
          newCookies
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/notifications/unread-count') {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看通知' }, newCookies);
          return;
        }
        const unreadCount = selectUnreadNotificationCount.get(sessionUser.id).count;
        sendJson(res, 200, { unreadCount }, newCookies);
        return;
      }

      if (method === 'GET' && pathname === '/api/notifications') {
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再查看通知' }, newCookies);
          return;
        }
        const rawFilter = url.searchParams.get('filter');
        const filter =
          rawFilter === null || rawFilter === ''
            ? 'all'
            : String(rawFilter).trim().toLowerCase();
        if (filter !== 'all' && filter !== 'unread') {
          sendJson(res, 400, { error: '无效的通知筛选参数' }, newCookies);
          return;
        }
        const pagination = parsePagination(url);
        if (!pagination.ok) {
          sendJson(res, pagination.status, { error: pagination.error }, newCookies);
          return;
        }
        const { limit, offset } = pagination;
        const unreadCount = selectUnreadNotificationCount.get(sessionUser.id).count;
        const total =
          filter === 'unread'
            ? unreadCount
            : selectTotalNotificationCount.get(sessionUser.id).count;
        const rows = (
          filter === 'unread'
            ? selectNotificationsUnreadPage
            : selectNotificationsAllPage
        ).all(sessionUser.id, limit, offset);
        const notifications = rows.map(formatNotification);
        const hasMore = offset + notifications.length < total;
        sendJson(
          res,
          200,
          { notifications, total, unreadCount, hasMore, limit, offset, filter },
          newCookies
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/notifications/read-all') {
        req.resume();
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再操作通知' }, newCookies);
          return;
        }
        const info = markAllNotificationsRead.run(sessionUser.id);
        emitUnreadSync(sessionUser.id, 'notifications_read_all');
        sendJson(
          res,
          200,
          { ok: true, updatedCount: Number(info.changes), unreadCount: 0 },
          newCookies
        );
        return;
      }

      const notificationReadMatch = /^\/api\/notifications\/([^/]+)\/read$/.exec(pathname);
      if (method === 'POST' && notificationReadMatch) {
        req.resume();
        if (!sessionUser) {
          sendJson(res, 401, { error: '请先登录后再操作通知' }, newCookies);
          return;
        }
        const notificationId = parsePositiveId(notificationReadMatch[1]);
        if (!notificationId) {
          sendJson(res, 404, { error: '通知不存在' }, newCookies);
          return;
        }
        const result = runInTransaction(db, () => {
          const exists = selectNotificationExistsForRecipient.get(
            notificationId,
            sessionUser.id
          );
          if (!exists) return null;
          markNotificationRead.run(notificationId, sessionUser.id);
          const unreadCount = Math.max(
            0,
            selectUnreadNotificationCount.get(sessionUser.id).count
          );
          return { ok: true, id: notificationId, isRead: true, unreadCount };
        });
        if (!result) {
          sendJson(res, 404, { error: '通知不存在' }, newCookies);
          return;
        }
        emitUnreadSync(sessionUser.id, 'notification_read', { notificationId });
        sendJson(res, 200, result, newCookies);
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: '接口不存在' }, newCookies);
        return;
      }

      const rawReqPath = (req.url || '/').split('?')[0];
      if (
        pathname === '/uploads' ||
        pathname.startsWith('/uploads/') ||
        rawReqPath.startsWith('/uploads/')
      ) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: '不支持的请求方法' });
          return;
        }
        const targetPath = pathname.startsWith('/uploads/') ? pathname : rawReqPath;
        const resolved = resolveSafeUploadPath(resolvedUploadsDir, targetPath);
        if (!resolved.ok) {
          sendJson(res, resolved.status, { error: resolved.error });
          return;
        }
        let content;
        try {
          content = fs.readFileSync(resolved.filePath);
        } catch {
          sendJson(res, 404, { error: '图片不存在' });
          return;
        }
        const ext = path.extname(resolved.filename).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=86400',
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        res.end(content);
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: '不支持的请求方法' }, newCookies);
        return;
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch {
        sendJson(res, 400, { error: '无效的请求地址' });
        return;
      }
      if (decodedPath.includes('\0')) {
        sendJson(res, 400, { error: '无效的请求地址' });
        return;
      }
      const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
      const filePath = path.resolve(staticRoot, rel);
      if (filePath !== staticRoot && !filePath.startsWith(`${staticRoot}${path.sep}`)) {
        sendJson(res, 403, { error: '禁止访问' });
        return;
      }
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch {
        sendJson(res, 404, { error: '资源不存在' });
        return;
      }
      if (!stat.isFile()) {
        sendJson(res, 404, { error: '资源不存在' });
        return;
      }
      serveStaticFile(res, filePath);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: '服务器内部错误' });
      } else {
        res.end();
      }
      console.error('[blacknote] request error:', err);
    }
  });

  return {
    server,
    db,
    realtimeHub,
    async close() {
      realtimeHub.close();
      if (server.listening) {
        await new Promise((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      }
      db.close();
    },
  };
}
