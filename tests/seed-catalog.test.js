import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { extractPlainSummary } from '../src/markdown.js';
import { generateEditorialPng } from '../src/images.js';
import {
  seedIfEmpty,
  seedCommunityCatalog,
  MAIN_CS_TAGS,
  ORIGINAL_SEED_NOTES,
} from '../src/seed.js';
import {
  ORIGINAL_SEED_AUTHORS,
  ORIGINAL_SEED_NOTE_IMAGES,
} from '../src/seed-catalog.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const LOREM_RE = /\b(lorem\s+ipsum|dolor\s+sit\s+amet|consectetur\s+adipiscing)\b/i;

function makeTempDir(prefix = 'bn-seed-cat-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getTableCounts(db) {
  const tables = [
    'users',
    'notes',
    'note_tags',
    'note_images',
    'note_likes',
    'follows',
    'bookmark_folders',
    'note_bookmarks',
    'comments',
    'comment_likes',
    'notifications',
  ];
  const counts = {};
  for (const table of tables) {
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
  }
  return counts;
}

function buildLegacySixNoteDb(dbPath, uploadsDir) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = new DatabaseSync(dbPath);
  try {
    // Legacy schema intentionally omits `bio` on `users` to verify openDatabase migration too.
    db.exec(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        summary TEXT NOT NULL,
        author_id INTEGER NOT NULL REFERENCES users(id),
        author_username TEXT NOT NULL,
        like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT
      );

      CREATE TABLE note_tags (
        note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        tag_norm TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (note_id, tag_norm)
      );

      CREATE TABLE note_likes (
        note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        actor_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (note_id, actor_key)
      );

      CREATE TABLE note_images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE,
        uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        filename TEXT NOT NULL,
        url TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        position INTEGER NOT NULL DEFAULT 0,
        is_seed INTEGER NOT NULL DEFAULT 0 CHECK (is_seed IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE TABLE bookmark_folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        name_norm TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (user_id, name_norm)
      );
    `);

    const seedHash = hashPassword('blacknote123');
    const kyrieHash = hashPassword('kyrie-pass-123');
    const legacyTs = '2026-10-01T00:00:00.000Z';

    const insertUser = db.prepare(
      'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
    );
    const authorIds = [];
    for (const author of ORIGINAL_SEED_AUTHORS) {
      const info = insertUser.run(author.username, seedHash, legacyTs);
      authorIds.push(Number(info.lastInsertRowid));
    }

    const kyrieInfo = insertUser.run('kyrie', kyrieHash, '2026-12-21T08:00:00.000Z');
    const kyrieId = Number(kyrieInfo.lastInsertRowid);
    const folderInfo = db
      .prepare(
        'INSERT INTO bookmark_folders (user_id, name, name_norm, is_default, created_at) VALUES (?, ?, ?, 1, ?)'
      )
      .run(kyrieId, '默认收藏', '默认收藏', '2026-12-21T08:00:05.000Z');
    const kyrieFolderId = Number(folderInfo.lastInsertRowid);

    const insertNote = db.prepare(
      'INSERT INTO notes (title, content, summary, author_id, author_username, like_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const insertTag = db.prepare(
      'INSERT INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
    );
    const insertLike = db.prepare(
      'INSERT INTO note_likes (note_id, actor_key, created_at) VALUES (?, ?, ?)'
    );
    const insertImage = db.prepare(
      `INSERT INTO note_images
        (note_id, uploader_id, filename, url, mime_type, size_bytes, width, height, position, is_seed, created_at)
       VALUES (?, ?, ?, ?, 'image/png', ?, ?, ?, ?, 1, ?)`
    );

    ORIGINAL_SEED_NOTES.forEach((note, idx) => {
      const authorId = authorIds[note.authorIndex];
      const authorUsername = ORIGINAL_SEED_AUTHORS[note.authorIndex].username;
      // Simulate real user activity on legacy note 6: 9 seed likes + 1 like from kyrie -> like_count = 10
      const extraKyrieLike = idx === 5 ? 1 : 0;
      const likeCount = note.likeCount + extraKyrieLike;
      const info = insertNote.run(
        note.title,
        note.content,
        extractPlainSummary(note.content),
        authorId,
        authorUsername,
        likeCount,
        note.createdAt
      );
      const noteId = Number(info.lastInsertRowid);

      note.tags.forEach((tag, pos) => {
        insertTag.run(noteId, tag, tag.toLowerCase(), pos);
      });
      for (let k = 1; k <= note.likeCount; k += 1) {
        insertLike.run(noteId, `seed:${k}`, note.createdAt);
      }
      if (extraKyrieLike) {
        insertLike.run(noteId, `user:${kyrieId}`, '2026-12-21T08:05:00.000Z');
      }

      const specs = ORIGINAL_SEED_NOTE_IMAGES[idx] || [];
      specs.forEach((spec, pos) => {
        const buf = generateEditorialPng({
          width: spec.width,
          height: spec.height,
          variant: spec.variant,
        });
        fs.writeFileSync(path.join(uploadsDir, spec.filename), buf);
        insertImage.run(
          noteId,
          authorId,
          spec.filename,
          `/uploads/${spec.filename}`,
          buf.length,
          spec.width,
          spec.height,
          pos,
          note.createdAt
        );
      });
    });

    return { kyrieId, kyrieFolderId };
  } finally {
    db.close();
  }
}

test('cold-start seeding meets scale, tag coverage, social density, and content quality guarantees', (t) => {
  const dir = makeTempDir('bn-seed-scale-');
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase(dbPath);
  t.after(() => db.close());

  const res = seedIfEmpty(db, { uploadsDir });
  assert.deepEqual(res, { seeded: true });

  const users = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
  const notes = db.prepare('SELECT * FROM notes ORDER BY id ASC').all();
  const images = db.prepare('SELECT * FROM note_images ORDER BY id ASC').all();
  const comments = db.prepare('SELECT * FROM comments ORDER BY id ASC').all();
  const counts = getTableCounts(db);

  // Scale bounds + exact catalog assertions
  assert.ok(notes.length >= 62 && notes.length <= 66);
  assert.equal(notes.length, 64);
  assert.ok(users.length >= 14);
  assert.equal(users.length, 15);
  for (const user of users) {
    assert.ok(typeof user.bio === 'string' && user.bio.trim().length > 0, `empty bio for ${user.username}`);
    assert.equal(LOREM_RE.test(user.bio), false, `lorem ipsum in bio for ${user.username}`);
  }

  // Illustrated & multi-image note coverage
  const imageCountByNote = new Map();
  for (const img of images) {
    imageCountByNote.set(img.note_id, (imageCountByNote.get(img.note_id) || 0) + 1);
    assert.equal(img.is_seed, 1);
    assert.ok(fs.existsSync(path.join(uploadsDir, img.filename)), `missing file ${img.filename}`);
  }
  const illustratedNotes = imageCountByNote.size;
  const multiImageCounts = Array.from(imageCountByNote.values()).filter((c) => c >= 2);
  assert.ok(illustratedNotes >= 22);
  assert.equal(illustratedNotes, 24);
  assert.ok(multiImageCounts.length >= 8);
  assert.equal(multiImageCounts.length, 10);
  assert.ok(multiImageCounts.every((c) => c >= 2 && c <= 3));
  assert.equal(images.length, 39);

  // All 13 main CS·AI tags covered with >= 5 notes each
  const expectedMainTags = [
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
  assert.deepEqual(MAIN_CS_TAGS, expectedMainTags);
  const tagCounts = new Map(
    db
      .prepare('SELECT tag_norm, COUNT(*) AS c FROM note_tags GROUP BY tag_norm')
      .all()
      .map((r) => [r.tag_norm, Number(r.c)])
  );
  for (const tag of expectedMainTags) {
    const c = tagCounts.get(tag.toLowerCase()) || 0;
    assert.ok(c >= 5, `tag "${tag}" has only ${c} notes (expected >= 5)`);
  }

  // Comments (including nested replies), likes, follows, folders, bookmarks, notifications
  assert.ok(comments.length >= 90);
  assert.equal(comments.length, 104);
  const nestedReplies = comments.filter(
    (c) => c.parent_id !== null && c.root_id !== null && typeof c.reply_to_username === 'string' && c.reply_to_username.length > 0
  );
  assert.ok(nestedReplies.length > 0);
  assert.ok(counts.comment_likes > 0);
  assert.ok(counts.follows > 0);
  assert.ok(counts.bookmark_folders >= 8);
  assert.ok(counts.note_bookmarks > 0);
  assert.ok(counts.notifications > 0);

  // Content hygiene & integrity: zero lorem ipsum, zero duplicate titles/filenames, like_count parity
  const titleSet = new Set();
  const likeCountByNote = new Map(
    db
      .prepare('SELECT note_id, COUNT(*) AS c FROM note_likes GROUP BY note_id')
      .all()
      .map((r) => [r.note_id, Number(r.c)])
  );
  for (const note of notes) {
    assert.equal(LOREM_RE.test(note.title), false, `lorem in title of note ${note.id}`);
    assert.equal(LOREM_RE.test(note.content), false, `lorem in content of note ${note.id}`);
    assert.equal(titleSet.has(note.title), false, `duplicate title: ${note.title}`);
    titleSet.add(note.title);
    assert.equal(
      note.like_count,
      likeCountByNote.get(note.id) || 0,
      `like_count mismatch on note ${note.id}`
    );
  }
  for (const comment of comments) {
    assert.equal(LOREM_RE.test(comment.content), false, `lorem in comment ${comment.id}`);
  }

  const filenameSet = new Set(images.map((i) => i.filename));
  assert.equal(filenameSet.size, images.length);
});

test('seeding is strictly idempotent across repeated calls and after deleting a note', (t) => {
  const dir = makeTempDir('bn-seed-idemp-');
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase(dbPath);
  t.after(() => db.close());

  assert.deepEqual(seedIfEmpty(db, { uploadsDir }), { seeded: true });
  const initialCounts = getTableCounts(db);

  // Repeated seedIfEmpty + seedCommunityCatalog calls insert zero duplicates
  assert.deepEqual(seedIfEmpty(db, { uploadsDir }), { seeded: false });
  const repeatCatalog1 = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(repeatCatalog1.seeded, false);
  const repeatCatalog2 = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(repeatCatalog2.seeded, false);
  assert.deepEqual(getTableCounts(db), initialCounts);

  // Deleting a note must NOT trigger seedIfEmpty to reseed
  const lastNoteId = db.prepare('SELECT MAX(id) AS id FROM notes').get().id;
  db.prepare('DELETE FROM notes WHERE id = ?').run(lastNoteId);
  const afterDeleteNotes = db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  assert.equal(afterDeleteNotes, initialCounts.notes - 1);

  assert.deepEqual(seedIfEmpty(db, { uploadsDir }), { seeded: false });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, afterDeleteNotes);
});

test('lossless legacy 6-note DB upgrade preserves original notes, user data, and upgrades idempotently', (t) => {
  const dir = makeTempDir('bn-seed-legacy-');
  const dbPath = path.join(dir, 'blacknote.db');
  const uploadsDir = path.join(dir, 'uploads');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { kyrieId, kyrieFolderId } = buildLegacySixNoteDb(dbPath, uploadsDir);

  // Snapshot original 6 notes and 7 images before migration
  const beforeDb = new DatabaseSync(dbPath);
  const origNotesBefore = beforeDb
    .prepare('SELECT id, title, content, created_at, like_count FROM notes ORDER BY id ASC')
    .all();
  const origImagesBefore = beforeDb
    .prepare('SELECT id, note_id, filename, width, height, position FROM note_images ORDER BY id ASC')
    .all();
  beforeDb.close();
  assert.equal(origNotesBefore.length, 6);
  assert.equal(origNotesBefore[5].like_count, 10);
  assert.equal(origImagesBefore.length, 7);

  // Open via openDatabase (migrates missing users.bio column) and upgrade via seedCommunityCatalog
  const db = openDatabase(dbPath);
  t.after(() => db.close());

  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(userCols.includes('bio'));

  const firstUpgrade = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(firstUpgrade.seeded, true);

  const countsAfterFirst = getTableCounts(db);
  assert.equal(countsAfterFirst.notes, 64);
  assert.equal(countsAfterFirst.users, 16); // 15 seeded authors + legacy user kyrie
  assert.equal(countsAfterFirst.comments, 104);
  assert.equal(countsAfterFirst.follows, 54);
  assert.equal(countsAfterFirst.note_images, 39);
  assert.ok(countsAfterFirst.comment_likes > 0);
  assert.ok(countsAfterFirst.note_bookmarks > 0);
  assert.ok(countsAfterFirst.notifications > 0);

  // Original notes 1..6 and 7 original images preserved verbatim
  const origNotesAfter = db
    .prepare('SELECT id, title, content, created_at, like_count FROM notes WHERE id <= 6 ORDER BY id ASC')
    .all();
  assert.deepEqual(origNotesAfter, origNotesBefore);
  assert.equal(origNotesAfter[5].like_count, 10);

  const origImagesAfter = db
    .prepare('SELECT id, note_id, filename, width, height, position FROM note_images WHERE note_id <= 6 ORDER BY id ASC')
    .all();
  assert.deepEqual(origImagesAfter, origImagesBefore);

  // Legacy user kyrie and default bookmark folder untouched; kyrie.bio stays null
  const kyrie = db.prepare('SELECT id, username, bio FROM users WHERE id = ?').get(kyrieId);
  assert.equal(kyrie.username, 'kyrie');
  assert.equal(kyrie.bio, null);
  const kyrieFolder = db
    .prepare('SELECT id, user_id, name, is_default FROM bookmark_folders WHERE id = ?')
    .get(kyrieFolderId);
  assert.deepEqual({ ...kyrieFolder }, {
    id: kyrieFolderId,
    user_id: kyrieId,
    name: '默认收藏',
    is_default: 1,
  });

  // Seeded legacy authors got bio backfilled
  const tensorWu = db.prepare("SELECT bio FROM users WHERE username = 'tensor_wu'").get();
  assert.ok(typeof tensorWu.bio === 'string' && tensorWu.bio.trim().length > 0);

  // Second call to seedCommunityCatalog is a strict no-op
  const secondUpgrade = seedCommunityCatalog(db, { uploadsDir });
  assert.equal(secondUpgrade.seeded, false);
  assert.deepEqual(getTableCounts(db), countsAfterFirst);
  assert.deepEqual(seedIfEmpty(db, { uploadsDir }), { seeded: false });
});

test('HTTP end-to-end verification at 64-note scale (assets, pagination, tags, search, profiles, following, threads)', async (t) => {
  const dir = makeTempDir('bn-seed-http-');
  const dbPath = path.join(dir, 'data', 'blacknote.db');
  const uploadsDir = path.join(dir, 'data', 'uploads');
  const app = createApp({ dbPath, uploadsDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 1. All 39 /uploads/seed-*.png assets return 200, image/png, valid PNG magic bytes
  const seedImages = app.db
    .prepare('SELECT id, note_id, filename, url FROM note_images WHERE is_seed = 1 ORDER BY id ASC')
    .all();
  assert.equal(seedImages.length, 39);
  for (const img of seedImages) {
    assert.match(img.url, /^\/uploads\/seed-.*\.png$/);
    const res = await fetch(`${base}${img.url}`);
    assert.equal(res.status, 200, img.url);
    assert.equal(res.headers.get('content-type'), 'image/png', img.url);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(buf.subarray(0, 4), PNG_MAGIC, `invalid PNG magic for ${img.url}`);
  }

  // 2. Pagination across offset=0, 20, 40, 60 walks all 64 unique notes with accurate hasMore/nextOffset
  const p1 = await (await fetch(`${base}/api/notes?limit=20&offset=0`)).json();
  const p2 = await (await fetch(`${base}/api/notes?limit=20&offset=20`)).json();
  const p3 = await (await fetch(`${base}/api/notes?limit=20&offset=40`)).json();
  const p4 = await (await fetch(`${base}/api/notes?limit=20&offset=60`)).json();
  assert.equal(p1.total, 64);
  assert.equal(p1.notes.length, 20);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextOffset, 20);

  assert.equal(p2.notes.length, 20);
  assert.equal(p2.hasMore, true);
  assert.equal(p2.nextOffset, 40);

  assert.equal(p3.notes.length, 20);
  assert.equal(p3.hasMore, true);
  assert.equal(p3.nextOffset, 60);

  assert.equal(p4.notes.length, 4);
  assert.equal(p4.hasMore, false);
  assert.equal(p4.nextOffset, null);

  const allPagedIds = new Set([
    ...p1.notes.map((n) => n.id),
    ...p2.notes.map((n) => n.id),
    ...p3.notes.map((n) => n.id),
    ...p4.notes.map((n) => n.id),
  ]);
  assert.equal(allPagedIds.size, 64);

  // 3. Tag filtering across all 13 main CS·AI tags returns non-empty matching notes
  for (const tag of MAIN_CS_TAGS) {
    const res = await fetch(`${base}/api/notes?tag=${encodeURIComponent(tag)}&limit=50`);
    assert.equal(res.status, 200, tag);
    const body = await res.json();
    assert.ok(body.total >= 5, `tag ${tag} returned total=${body.total}`);
    assert.equal(body.notes.length, body.total);
    assert.ok(
      body.notes.every((n) => n.tags.some((tName) => tName.toLowerCase() === tag.toLowerCase())),
      `tag filter mismatch for ${tag}`
    );
  }

  // 4. Search queries return relevant top results
  for (const [q, expectedTitleSubstr] of [
    ['FlashAttention', 'FlashAttention'],
    ['KV-Cache 显存', 'KV-Cache'],
    ['epoll 高并发', 'epoll'],
    ['Raft', 'Raft'],
  ]) {
    const res = await fetch(`${base}/api/notes?sort=relevant&q=${encodeURIComponent(q)}`);
    assert.equal(res.status, 200, q);
    const body = await res.json();
    assert.ok(body.notes.length > 0, `no search results for ${q}`);
    assert.ok(
      body.notes[0].title.toLowerCase().includes(expectedTitleSubstr.toLowerCase()),
      `unexpected top result "${body.notes[0].title}" for "${q}"`
    );
  }

  // 5. Seeded author profile returns non-empty bio and accurate stats
  const tensorRow = app.db.prepare("SELECT id FROM users WHERE username = 'tensor_wu'").get();
  const profileRes = await fetch(`${base}/api/users/${tensorRow.id}/profile`);
  assert.equal(profileRes.status, 200);
  const { profile } = await profileRes.json();
  assert.equal(profile.username, 'tensor_wu');
  assert.ok(typeof profile.bio === 'string' && profile.bio.trim().length > 0);
  const expectedPostCount = app.db
    .prepare('SELECT COUNT(*) AS c FROM notes WHERE author_id = ?')
    .get(tensorRow.id).c;
  const expectedFollowerCount = app.db
    .prepare('SELECT COUNT(*) AS c FROM follows WHERE following_id = ?')
    .get(tensorRow.id).c;
  const expectedFollowingCount = app.db
    .prepare('SELECT COUNT(*) AS c FROM follows WHERE follower_id = ?')
    .get(tensorRow.id).c;
  assert.equal(profile.stats.postCount, expectedPostCount);
  assert.equal(profile.stats.followerCount, expectedFollowerCount);
  assert.equal(profile.stats.followingCount, expectedFollowingCount);
  assert.ok(profile.stats.postCount > 0);
  assert.ok(profile.stats.followingCount > 0);
  assert.ok(profile.stats.likeReceivedCount > 0);

  // 6. Seeded author login (tensor_wu / blacknote123) -> following feed returns followed authors' notes
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tensor_wu', password: 'blacknote123' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  assert.ok(cookie.includes('bn_session='));

  const followingRes = await fetch(`${base}/api/notes?feed=following&limit=50`, {
    headers: { Cookie: cookie },
  });
  assert.equal(followingRes.status, 200);
  const followingBody = await followingRes.json();
  assert.ok(followingBody.total > 0);
  const followedAuthorIds = new Set(
    app.db
      .prepare('SELECT following_id FROM follows WHERE follower_id = ?')
      .all(tensorRow.id)
      .map((r) => r.following_id)
  );
  assert.ok(followingBody.notes.every((n) => followedAuthorIds.has(n.authorId)));

  // 7. Multi-image note detail returns ordered images (2-3) and threaded comments with nested replies
  const richNoteRow = app.db
    .prepare(
      `SELECT n.id
       FROM notes n
       WHERE (SELECT COUNT(*) FROM note_images ni WHERE ni.note_id = n.id) BETWEEN 2 AND 3
         AND EXISTS (SELECT 1 FROM comments c WHERE c.note_id = n.id AND c.parent_id IS NOT NULL)
       ORDER BY n.id ASC
       LIMIT 1`
    )
    .get();
  assert.ok(richNoteRow, 'expected at least one multi-image note with threaded replies');

  const detailRes = await fetch(`${base}/api/notes/${richNoteRow.id}`);
  assert.equal(detailRes.status, 200);
  const detailNote = (await detailRes.json()).note;
  assert.ok(detailNote.images.length >= 2 && detailNote.images.length <= 3);
  for (let i = 0; i < detailNote.images.length; i += 1) {
    assert.equal(detailNote.images[i].position, i);
  }

  const commentsRes = await fetch(`${base}/api/notes/${richNoteRow.id}/comments`);
  assert.equal(commentsRes.status, 200);
  const commentsBody = await commentsRes.json();
  assert.ok(commentsBody.commentCount > 0);
  assert.ok(commentsBody.comments.length > 0);
  const withReplies = commentsBody.comments.filter((c) => Array.isArray(c.replies) && c.replies.length > 0);
  assert.ok(withReplies.length > 0, 'expected threaded replies on multi-image note');
  const firstReply = withReplies[0].replies[0];
  assert.equal(firstReply.rootId, withReplies[0].id);
  assert.ok(firstReply.parentId !== null);
  assert.ok(typeof firstReply.replyToUsername === 'string' && firstReply.replyToUsername.length > 0);
});
