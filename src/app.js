import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, runInTransaction } from './db.js';
import { seedIfEmpty, PRESET_TAGS, RECOMMENDED_TAGS } from './seed.js';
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
import { escapeLike, parseQuery, buildSqlLikeFilter, rankNotes } from './search.js';

const MAX_BODY_BYTES = 256 * 1024;
const SHARED_MARKDOWN_PATH = fileURLToPath(new URL('./markdown.js', import.meta.url));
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

function formatNote(row, tagsForNote, liked, commentCount = 0, bookmarkInfo = null, sessionUser = null, images = []) {
  const bookmarkCount = bookmarkInfo ? bookmarkInfo.count : 0;
  const bookmarkedFolderIds = bookmarkInfo ? bookmarkInfo.folderIds : [];
  const bookmarked = bookmarkInfo ? Boolean(bookmarkInfo.bookmarked) : false;
  const canManage = Boolean(sessionUser && sessionUser.id === row.author_id);
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    content: row.content,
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

function parsePositiveId(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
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
  const staticRoot = path.resolve(publicDir || path.join(process.cwd(), 'public'));

  const selectNoteById = db.prepare('SELECT * FROM notes WHERE id = ?');
  const selectNoteTags = db.prepare(
    'SELECT note_id, tag FROM note_tags ORDER BY note_id, position ASC'
  );
  const selectLikesByActor = db.prepare('SELECT note_id FROM note_likes WHERE actor_key = ?');
  const selectNoteLike = db.prepare(
    'SELECT 1 FROM note_likes WHERE note_id = ? AND actor_key = ?'
  );
  const insertNote = db.prepare(
    `INSERT INTO notes (title, content, summary, author_id, author_username, like_count, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`
  );
  const updateNote = db.prepare(
    'UPDATE notes SET title = ?, content = ?, summary = ?, updated_at = ? WHERE id = ?'
  );
  const deleteNoteById = db.prepare('DELETE FROM notes WHERE id = ?');
  const deleteTagsByNote = db.prepare('DELETE FROM note_tags WHERE note_id = ?');
  const insertTag = db.prepare(
    'INSERT INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
  );
  const selectCommentCountsByNote = db.prepare(
    'SELECT note_id, COUNT(*) AS count FROM comments GROUP BY note_id'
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
  const selectBookmarkCountsByNote = db.prepare(
    'SELECT note_id, COUNT(DISTINCT user_id) AS count FROM note_bookmarks GROUP BY note_id'
  );
  const selectBookmarkCountForNote = db.prepare(
    'SELECT COUNT(DISTINCT user_id) AS count FROM note_bookmarks WHERE note_id = ?'
  );
  const selectUserBookmarksAll = db.prepare(
    'SELECT note_id, folder_id FROM note_bookmarks WHERE user_id = ? ORDER BY note_id, folder_id ASC'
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

  const selectAllNoteImages = db.prepare(
    'SELECT * FROM note_images WHERE note_id IS NOT NULL ORDER BY note_id ASC, position ASC, id ASC'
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

  function getAllImagesByNote() {
    const map = new Map();
    for (const row of selectAllNoteImages.all()) {
      if (!map.has(row.note_id)) map.set(row.note_id, []);
      map.get(row.note_id).push(formatImage(row));
    }
    return map;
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

  function getAllBookmarkCountsByNote() {
    const map = new Map();
    for (const row of selectBookmarkCountsByNote.all()) {
      map.set(row.note_id, row.count);
    }
    return map;
  }

  function getUserBookmarkFoldersByNote(userId) {
    const map = new Map();
    if (!userId) return map;
    for (const row of selectUserBookmarksAll.all(userId)) {
      if (!map.has(row.note_id)) map.set(row.note_id, []);
      map.get(row.note_id).push(row.folder_id);
    }
    return map;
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

  function getAllTagsByNote() {
    const map = new Map();
    for (const row of selectNoteTags.all()) {
      if (!map.has(row.note_id)) map.set(row.note_id, []);
      map.get(row.note_id).push(row.tag);
    }
    return map;
  }

  function getAllCommentCountsByNote() {
    const map = new Map();
    for (const row of selectCommentCountsByNote.all()) {
      map.set(row.note_id, row.count);
    }
    return map;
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
        deleteSession(db, cookies[SESSION_COOKIE]);
        newCookies.push(expiredSessionCookie());
        sendJson(res, 200, { ok: true }, newCookies);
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
        sendJson(
          res,
          200,
          {
            presetTags: PRESET_TAGS,
            recommendedTags: RECOMMENDED_TAGS,
            tags: [...presetEntries, ...otherEntries],
          },
          newCookies
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/notes') {
        const rawSort = String(url.searchParams.get('sort') || 'latest').trim().toLowerCase();
        const sort =
          rawSort === 'popular' || rawSort === 'hot' || rawSort === 'relevant'
            ? rawSort
            : 'latest';
        const tag = String(url.searchParams.get('tag') || '').trim().replace(/\s+/g, ' ');
        const q = String(url.searchParams.get('q') || '').trim();
        const actorKey = sessionUser
          ? `user:${sessionUser.id}`
          : `visitor:${ensureVisitor()}`;

        const where = [];
        const params = [];
        if (tag) {
          where.push(
            'EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_norm = ?)'
          );
          params.push(tag.toLowerCase());
        }

        const tagsByNote = getAllTagsByNote();
        const imagesByNote = getAllImagesByNote();
        const commentCountsByNote = getAllCommentCountsByNote();
        const bookmarkCountsByNote = getAllBookmarkCountsByNote();
        const userFoldersByNote = getUserBookmarkFoldersByNote(sessionUser?.id);
        const likedSet = new Set(selectLikesByActor.all(actorKey).map((r) => r.note_id));

        if (sort === 'relevant' && q) {
          const parsedQuery = parseQuery(q);
          if (parsedQuery.tokens.length === 0) {
            const sql = `SELECT n.* FROM notes n${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY n.created_at DESC, n.id DESC`;
            const rows = db.prepare(sql).all(...params);
            const notes = rows.map((row) =>
              formatNote(
                row,
                tagsByNote.get(row.id) || [],
                likedSet.has(row.id),
                commentCountsByNote.get(row.id) || 0,
                buildBookmarkInfo(row.id, bookmarkCountsByNote, userFoldersByNote),
                sessionUser,
                imagesByNote.get(row.id) || []
              )
            );
            sendJson(res, 200, { notes, total: notes.length, sort, tag, q }, newCookies);
            return;
          }

          const likeFilter = buildSqlLikeFilter(parsedQuery.tokens);
          if (likeFilter.canPreFilter) {
            where.push(likeFilter.clause);
            params.push(...likeFilter.params);
          }

          const sql = `SELECT n.* FROM notes n${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY n.created_at DESC, n.id DESC`;
          const rows = db.prepare(sql).all(...params);
          const candidates = rows.map((row) => ({
            ...row,
            tags: tagsByNote.get(row.id) || [],
          }));
          const ranked = rankNotes(candidates, q);
          const notes = ranked.map(({ note }) =>
            formatNote(
              note,
              note.tags,
              likedSet.has(note.id),
              commentCountsByNote.get(note.id) || 0,
              buildBookmarkInfo(note.id, bookmarkCountsByNote, userFoldersByNote),
              sessionUser,
              imagesByNote.get(note.id) || []
            )
          );
          sendJson(res, 200, { notes, total: notes.length, sort, tag, q }, newCookies);
          return;
        }

        if (q) {
          const needle = `%${escapeLike(q.toLowerCase())}%`;
          where.push(
            `(LOWER(n.title) LIKE ? ESCAPE '\\' OR LOWER(n.content) LIKE ? ESCAPE '\\' OR
              EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND LOWER(nt.tag) LIKE ? ESCAPE '\\'))`
          );
          params.push(needle, needle, needle);
        }
        const orderBy =
          sort === 'popular' || sort === 'hot'
            ? 'n.like_count DESC, n.created_at DESC, n.id DESC'
            : 'n.created_at DESC, n.id DESC';
        const sql = `SELECT n.* FROM notes n${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${orderBy}`;
        const rows = db.prepare(sql).all(...params);
        const notes = rows.map((row) =>
          formatNote(
            row,
            tagsByNote.get(row.id) || [],
            likedSet.has(row.id),
            commentCountsByNote.get(row.id) || 0,
            buildBookmarkInfo(row.id, bookmarkCountsByNote, userFoldersByNote),
            sessionUser,
            imagesByNote.get(row.id) || []
          )
        );
        sendJson(res, 200, { notes, total: notes.length, sort, tag, q }, newCookies);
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
          const row = selectCommentById.get(commentId);
          const commentCount = selectCommentCountForNote.get(noteId).count;
          const comment = formatComment(row, false, true, rootId === null);
          return { status: 201, payload: { comment, commentCount } };
        });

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
          deleteBookmarkFolderById.run(folderId, sessionUser.id);
          return {
            status: 200,
            payload: { ok: true, folderId, deletedBookmarkCount },
          };
        });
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
        const tagsByNote = getAllTagsByNote();
        const imagesByNote = getAllImagesByNote();
        const commentCountsByNote = getAllCommentCountsByNote();
        const bookmarkCountsByNote = getAllBookmarkCountsByNote();
        const userFoldersByNote = getUserBookmarkFoldersByNote(sessionUser.id);
        const likedSet = new Set(
          selectLikesByActor.all(`user:${sessionUser.id}`).map((r) => r.note_id)
        );

        const notes = rows.map((row) => ({
          ...formatNote(
            row,
            tagsByNote.get(row.id) || [],
            likedSet.has(row.id),
            commentCountsByNote.get(row.id) || 0,
            buildBookmarkInfo(row.id, bookmarkCountsByNote, userFoldersByNote),
            sessionUser,
            imagesByNote.get(row.id) || []
          ),
          bookmarkedAt: row.bookmarked_at,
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

          if (mode === 'toggle') {
            const currentFolders = selectUserBookmarkFoldersForNote.all(noteId, sessionUser.id);
            if (currentFolders.length > 0) {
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

          return {
            status: 200,
            payload: getBookmarkStateForNoteUser(noteId, sessionUser.id),
          };
        });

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

          return {
            status: 200,
            payload: getBookmarkStateForNoteUser(noteId, sessionUser.id),
          };
        });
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
        const liked = Boolean(selectNoteLike.get(id, actorKey));
        const tagsByNote = getAllTagsByNote();
        const images = getImagesForNote(id);
        const commentCount = selectCommentCountForNote.get(id).count;
        const bookmarkState = getBookmarkStateForNoteUser(id, sessionUser?.id);
        sendJson(
          res,
          200,
          {
            note: formatNote(
              row,
              tagsByNote.get(id) || [],
              liked,
              commentCount,
              {
                count: bookmarkState.bookmarkCount,
                bookmarked: bookmarkState.bookmarked,
                folderIds: bookmarkState.folderIds,
              },
              sessionUser,
              images
            ),
          },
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
        const { title, content, tags, imageIds } = validation.data;
        const summary = extractPlainSummary(content);
        const updatedAt = new Date().toISOString();

        const result = runInTransaction(db, () => {
          const current = selectNoteById.get(noteId);
          if (!current) return { status: 404, payload: { error: '笔记不存在' }, cleanup: [] };
          if (sessionUser.id !== current.author_id) {
            return { status: 403, payload: { error: '无权编辑该笔记' }, cleanup: [] };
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

          updateNote.run(title, content, summary, updatedAt, noteId);
          deleteTagsByNote.run(noteId);
          tags.forEach((tag, position) => {
            insertTag.run(noteId, tag, tag.toLowerCase(), position);
          });
          const updatedRow = selectNoteById.get(noteId);
          const actorKey = `user:${sessionUser.id}`;
          const liked = Boolean(selectNoteLike.get(noteId, actorKey));
          const commentCount = selectCommentCountForNote.get(noteId).count;
          const bookmarkState = getBookmarkStateForNoteUser(noteId, sessionUser.id);
          const images = getImagesForNote(noteId);
          return {
            status: 200,
            cleanup: removedFiles,
            payload: {
              note: formatNote(
                updatedRow,
                tags,
                liked,
                commentCount,
                {
                  count: bookmarkState.bookmarkCount,
                  bookmarked: bookmarkState.bookmarked,
                  folderIds: bookmarkState.folderIds,
                },
                sessionUser,
                images
              ),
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
        const { title, content, tags, imageIds } = validation.data;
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

          const info = insertNote.run(
            title,
            content,
            summary,
            sessionUser.id,
            sessionUser.username,
            createdAt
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
          const row = selectNoteById.get(id);
          const images = getImagesForNote(id);
          return {
            status: 201,
            payload: { note: formatNote(row, tags, false, 0, null, sessionUser, images) },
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
          const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId);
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
          const updated = db.prepare('SELECT like_count FROM notes WHERE id = ?').get(noteId);
          return { noteId, liked, likeCount: updated.like_count };
        });

        if (!result) {
          sendJson(res, 404, { error: '笔记不存在' }, newCookies);
          return;
        }
        sendJson(res, 200, result, newCookies);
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
          };
        });
        req.resume();
        sendJson(res, result.status, result.payload, newCookies);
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
    async close() {
      if (server.listening) {
        await new Promise((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      }
      db.close();
    },
  };
}
