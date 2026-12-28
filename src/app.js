import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, runInTransaction } from './db.js';
import { seedIfEmpty, PRESET_TAGS, RECOMMENDED_TAGS } from './seed.js';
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
import { validateAuthInput, validateNoteInput } from './validation.js';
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

function formatNote(row, tagsForNote, liked) {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    content: row.content,
    authorUsername: row.author_username,
    tags: tagsForNote,
    likeCount: row.like_count,
    liked,
    createdAt: row.created_at,
  };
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

export function createApp({ dbPath, publicDir } = {}) {
  const db = openDatabase(dbPath);
  seedIfEmpty(db);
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
  const insertTag = db.prepare(
    'INSERT INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
  );

  function getAllTagsByNote() {
    const map = new Map();
    for (const row of selectNoteTags.all()) {
      if (!map.has(row.note_id)) map.set(row.note_id, []);
      map.get(row.note_id).push(row.tag);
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
        const likedSet = new Set(selectLikesByActor.all(actorKey).map((r) => r.note_id));

        if (sort === 'relevant' && q) {
          const parsedQuery = parseQuery(q);
          if (parsedQuery.tokens.length === 0) {
            const sql = `SELECT n.* FROM notes n${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY n.created_at DESC, n.id DESC`;
            const rows = db.prepare(sql).all(...params);
            const notes = rows.map((row) =>
              formatNote(row, tagsByNote.get(row.id) || [], likedSet.has(row.id))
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
            formatNote(note, note.tags, likedSet.has(note.id))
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
          formatNote(row, tagsByNote.get(row.id) || [], likedSet.has(row.id))
        );
        sendJson(res, 200, { notes, total: notes.length, sort, tag, q }, newCookies);
        return;
      }

      const noteIdMatch = /^\/api\/notes\/(\d+)$/.exec(pathname);
      if (method === 'GET' && noteIdMatch) {
        const id = Number(noteIdMatch[1]);
        if (!Number.isSafeInteger(id) || id <= 0) {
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
        sendJson(
          res,
          200,
          { note: formatNote(row, tagsByNote.get(id) || [], liked) },
          newCookies
        );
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
        const { title, content, tags } = validation.data;
        const summary = extractPlainSummary(content);
        const createdAt = new Date().toISOString();

        const noteId = runInTransaction(db, () => {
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
          return id;
        });

        const row = selectNoteById.get(noteId);
        sendJson(
          res,
          201,
          { note: formatNote(row, tags, false) },
          newCookies
        );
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

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: '接口不存在' }, newCookies);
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
