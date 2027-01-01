import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.js';
import { extractPlainSummary } from './markdown.js';
import { runInTransaction } from './db.js';
import { syncNoteLinks } from './links.js';
import { recomputeCommunityNoteStatus } from './consensus.js';
import { ensureNotesFtsSynced } from './search.js';
import { ensureUploadsDir, generateEditorialPng } from './images.js';
import { renderTechDiagramPng } from './seed-assets.js';
import {
  PRESET_TAGS,
  RECOMMENDED_TAGS,
  MAIN_CS_TAGS,
  SEED_AUTHORS,
  ORIGINAL_SEED_NOTES,
  ORIGINAL_SEED_NOTE_IMAGES,
  COMMUNITY_SEED_NOTES,
  WAVE2_SEED_NOTES,
  WAVE4_SEED_NOTES,
  SEED_FOLLOWS,
  SEED_BOOKMARK_FOLDERS,
  SEED_BOOKMARKS,
  SEED_COMMENTS,
  SEED_NOTIFICATIONS,
  SEED_DM_CONVERSATIONS,
  SEED_POLLS,
  SEED_COMMUNITY_NOTES,
  SEED_NOTE_REVISIONS,
} from './seed-catalog.js';

export {
  PRESET_TAGS,
  RECOMMENDED_TAGS,
  MAIN_CS_TAGS,
  SEED_AUTHORS,
  ORIGINAL_SEED_NOTES,
  COMMUNITY_SEED_NOTES,
  WAVE2_SEED_NOTES,
  WAVE4_SEED_NOTES,
  SEED_DM_CONVERSATIONS,
  SEED_POLLS,
  SEED_COMMUNITY_NOTES,
  SEED_NOTE_REVISIONS,
};

const DEFAULT_BOOKMARK_FOLDER_NAME = '默认收藏';
const PASSWORD_HASH_CACHE = new Map();
const SEED_IMAGE_BUFFER_CACHE = new Map();

function getSeedPasswordHash(password) {
  let cached = PASSWORD_HASH_CACHE.get(password);
  if (!cached) {
    cached = hashPassword(password);
    PASSWORD_HASH_CACHE.set(password, cached);
  }
  return cached;
}

function getOriginalSeedImageBuffer(spec) {
  const key = `orig:${spec.filename}:${spec.width}x${spec.height}:${spec.variant}`;
  let cached = SEED_IMAGE_BUFFER_CACHE.get(key);
  if (!cached) {
    cached = generateEditorialPng({
      width: spec.width,
      height: spec.height,
      variant: spec.variant,
    });
    SEED_IMAGE_BUFFER_CACHE.set(key, cached);
  }
  return cached;
}

function getCommunitySeedImageBuffer(spec) {
  const key = `comm:${spec.filename}`;
  let cached = SEED_IMAGE_BUFFER_CACHE.get(key);
  if (!cached) {
    cached = renderTechDiagramPng(spec);
    SEED_IMAGE_BUFFER_CACHE.set(key, cached);
  }
  return cached;
}

function resolveSeedUploadsDir(db, options = {}) {
  if (options.uploadsDir) return path.resolve(options.uploadsDir);
  if (process.env.BLACKNOTE_UPLOADS_DIR) {
    return path.resolve(process.env.BLACKNOTE_UPLOADS_DIR);
  }
  const dbList = db.prepare('PRAGMA database_list').all();
  const mainEntry = dbList.find((item) => item.name === 'main');
  if (mainEntry && mainEntry.file) {
    return path.join(path.dirname(mainEntry.file), 'uploads');
  }
  return path.join(process.cwd(), 'data', 'uploads');
}

export function seedCommunityCatalog(db, options = {}) {
  const uploadsDir = ensureUploadsDir(resolveSeedUploadsDir(db, options));
  const createdFiles = [];
  const overwrittenFiles = [];

  const ensureSeedImageFile = (filename, buffer) => {
    const filePath = path.join(uploadsDir, filename);
    let existed = false;
    let needsWrite = true;
    try {
      const stat = fs.statSync(filePath);
      existed = true;
      if (stat.size === buffer.length) {
        needsWrite = false;
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    if (needsWrite) {
      if (existed) {
        overwrittenFiles.push({
          filePath,
          previousBuffer: fs.readFileSync(filePath),
        });
      } else {
        createdFiles.push(filePath);
      }
      fs.writeFileSync(filePath, buffer);
    }
    return filePath;
  };

  const now = new Date().toISOString();

  const selectUserByLowerName = db.prepare(
    'SELECT id, username, bio FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1'
  );
  const insertUser = db.prepare(
    'INSERT INTO users (username, password_hash, bio, created_at) VALUES (?, ?, ?, ?)'
  );
  const backfillUserBio = db.prepare(
    'UPDATE users SET bio = ? WHERE id = ? AND bio IS NULL'
  );

  const selectNoteByTitleAndAuthor = db.prepare(
    'SELECT id, author_id, created_at, thread_id, thread_position, quote_of_note_id FROM notes WHERE title = ? AND LOWER(author_username) = LOWER(?) LIMIT 1'
  );
  const insertNote = db.prepare(
    `INSERT INTO notes (title, content, summary, author_id, author_username, like_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const insertWave2Note = db.prepare(
    `INSERT INTO notes (
       title, content, summary, author_id, author_username, like_count,
       created_at, thread_id, thread_position, quote_of_note_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const updateNoteThreadMeta = db.prepare(
    'UPDATE notes SET thread_id = ?, thread_position = ? WHERE id = ? AND thread_id IS NULL'
  );
  const updateNoteQuoteMeta = db.prepare(
    'UPDATE notes SET quote_of_note_id = ? WHERE id = ? AND quote_of_note_id IS NULL'
  );
  const selectNoteLinksBySource = db.prepare(
    'SELECT target_note_id, raw_ref FROM note_links WHERE source_note_id = ? ORDER BY target_note_id ASC'
  );
  const selectNoteContentForLinks = db.prepare(
    'SELECT id, content, created_at FROM notes WHERE id = ? LIMIT 1'
  );
  const insertTag = db.prepare(
    'INSERT OR IGNORE INTO note_tags (note_id, tag, tag_norm, position) VALUES (?, ?, ?, ?)'
  );
  const insertLike = db.prepare(
    'INSERT OR IGNORE INTO note_likes (note_id, actor_key, created_at) VALUES (?, ?, ?)'
  );
  const selectImageCountForNote = db.prepare(
    'SELECT COUNT(*) AS count FROM note_images WHERE note_id = ?'
  );
  const selectImageByNoteAndFilename = db.prepare(
    'SELECT 1 FROM note_images WHERE note_id = ? AND filename = ? LIMIT 1'
  );
  const insertImage = db.prepare(
    `INSERT INTO note_images (
       note_id, uploader_id, filename, url, mime_type, size_bytes,
       width, height, position, is_seed, created_at
     ) VALUES (?, ?, ?, ?, 'image/png', ?, ?, ?, ?, 1, ?)`
  );

  const insertFollow = db.prepare(
    'INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)'
  );

  const insertDefaultFolder = db.prepare(
    `INSERT OR IGNORE INTO bookmark_folders (user_id, name, name_norm, is_default, created_at)
     VALUES (?, ?, ?, 1, ?)`
  );
  const insertCustomFolder = db.prepare(
    `INSERT OR IGNORE INTO bookmark_folders (user_id, name, name_norm, is_default, created_at)
     VALUES (?, ?, ?, 0, ?)`
  );
  const selectFolderByUserAndNorm = db.prepare(
    'SELECT id FROM bookmark_folders WHERE user_id = ? AND name_norm = ? LIMIT 1'
  );
  const selectDefaultFolderByUser = db.prepare(
    'SELECT id FROM bookmark_folders WHERE user_id = ? AND is_default = 1 LIMIT 1'
  );
  const insertBookmark = db.prepare(
    'INSERT OR IGNORE INTO note_bookmarks (note_id, user_id, folder_id, created_at) VALUES (?, ?, ?, ?)'
  );

  const selectCommentByMatch = db.prepare(
    `SELECT id, root_id, author_id, author_username
     FROM comments
     WHERE note_id = ? AND author_id = ? AND content = ?
     LIMIT 1`
  );
  const insertComment = db.prepare(
    `INSERT INTO comments (
       note_id, parent_id, root_id, reply_to_user_id, reply_to_username,
       author_id, author_username, content, like_count, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  );
  const insertCommentLike = db.prepare(
    'INSERT OR IGNORE INTO comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)'
  );
  const syncCommentLikeCount = db.prepare(
    `UPDATE comments
     SET like_count = (SELECT COUNT(*) FROM comment_likes WHERE comment_id = ?)
     WHERE id = ?
       AND like_count != (SELECT COUNT(*) FROM comment_likes WHERE comment_id = ?)`
  );

  const selectNotifNoteLike = db.prepare(
    `SELECT 1 FROM notifications
     WHERE recipient_id = ? AND note_id = ? AND type = 'note_like'
     LIMIT 1`
  );
  const selectNotifNoteBookmark = db.prepare(
    `SELECT 1 FROM notifications
     WHERE recipient_id = ? AND note_id = ? AND actor_id = ? AND type = 'note_bookmark'
     LIMIT 1`
  );
  const selectNotifFollow = db.prepare(
    `SELECT 1 FROM notifications
     WHERE recipient_id = ? AND actor_id = ? AND type = 'follow'
     LIMIT 1`
  );
  const selectNotifCommentOrReply = db.prepare(
    `SELECT 1 FROM notifications
     WHERE recipient_id = ? AND type = ? AND actor_id = ? AND note_id IS ? AND comment_id IS ?
     LIMIT 1`
  );
  const insertNotification = db.prepare(
    `INSERT OR IGNORE INTO notifications (
       recipient_id, type, actor_id, actor_username, actor_count,
       note_id, comment_id, is_read, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const selectDmByMatch = db.prepare(
    `SELECT 1 FROM dm_messages
     WHERE sender_id = ? AND recipient_id = ? AND body = ?
     LIMIT 1`
  );
  const insertDmMessage = db.prepare(
    `INSERT INTO dm_messages (sender_id, recipient_id, body, client_msg_id, read_at, created_at)
     VALUES (?, ?, ?, NULL, ?, ?)`
  );
  const selectPollByNoteId = db.prepare(
    'SELECT id FROM note_polls WHERE note_id = ? LIMIT 1'
  );
  const insertPoll = db.prepare(
    `INSERT INTO note_polls (note_id, question, expires_at, created_at)
     VALUES (?, ?, ?, ?)`
  );
  const insertPollOption = db.prepare(
    `INSERT INTO note_poll_options (poll_id, position, label)
     VALUES (?, ?, ?)`
  );
  const selectPollOptionsByPollId = db.prepare(
    'SELECT id, position, label FROM note_poll_options WHERE poll_id = ? ORDER BY position ASC, id ASC'
  );
  const insertPollVote = db.prepare(
    `INSERT OR IGNORE INTO note_poll_votes (poll_id, option_id, user_id, created_at)
     VALUES (?, ?, ?, ?)`
  );
  const selectCommunityNoteByMatch = db.prepare(
    `SELECT id, author_response
     FROM community_notes
     WHERE note_id = ? AND author_id = ? AND body = ?
     LIMIT 1`
  );
  const insertCommunityNoteRow = db.prepare(
    `INSERT INTO community_notes (note_id, author_id, body, source_url, status, author_response, created_at)
     VALUES (?, ?, ?, ?, 'needs_more_ratings', ?, ?)`
  );
  const backfillCommunityNoteResponse = db.prepare(
    'UPDATE community_notes SET author_response = ? WHERE id = ? AND author_response IS NULL'
  );
  const insertCommunityNoteVote = db.prepare(
    `INSERT OR IGNORE INTO community_note_votes (community_note_id, user_id, helpful, created_at)
     VALUES (?, ?, ?, ?)`
  );

  const inserted = {
    users: 0,
    notes: 0,
    images: 0,
    follows: 0,
    folders: 0,
    bookmarks: 0,
    comments: 0,
    commentLikes: 0,
    notifications: 0,
    dmMessages: 0,
    polls: 0,
    pollVotes: 0,
    communityNotes: 0,
    communityNoteVotes: 0,
  };

  try {
    runInTransaction(db, () => {
      // 1. Ensure all 15 seeded authors exist (never overwrite password or non-null bio)
      const authorByLower = new Map();
      const allSeedAuthorIds = [];
      for (const author of SEED_AUTHORS) {
        const lower = author.username.toLowerCase();
        const existing = selectUserByLowerName.get(author.username);
        if (existing) {
          if ((existing.bio === null || existing.bio === undefined) && author.bio) {
            backfillUserBio.run(author.bio, existing.id);
          }
          const rec = { id: Number(existing.id), username: existing.username };
          authorByLower.set(lower, rec);
          allSeedAuthorIds.push(rec.id);
        } else {
          const info = insertUser.run(
            author.username,
            getSeedPasswordHash(author.password),
            author.bio ?? null,
            now
          );
          const rec = { id: Number(info.lastInsertRowid), username: author.username };
          inserted.users += 1;
          authorByLower.set(lower, rec);
          allSeedAuthorIds.push(rec.id);
        }
      }

      const noteByKey = new Map();

      // 2. Ensure original 6 classic notes FIRST (preserve existing legacy records losslessly)
      ORIGINAL_SEED_NOTES.forEach((note, noteIndex) => {
        const seedAuthor = SEED_AUTHORS[note.authorIndex];
        const authorInfo = authorByLower.get(seedAuthor.username.toLowerCase());
        const existing = selectNoteByTitleAndAuthor.get(note.title, authorInfo.username);
        const origSpecs = ORIGINAL_SEED_NOTE_IMAGES[noteIndex] || [];

        if (existing) {
          const noteId = Number(existing.id);
          const imgCount = Number(selectImageCountForNote.get(noteId).count);
          if (imgCount === 0 && origSpecs.length > 0) {
            origSpecs.forEach((spec, position) => {
              const buffer = getOriginalSeedImageBuffer(spec);
              ensureSeedImageFile(spec.filename, buffer);
              insertImage.run(
                noteId,
                existing.author_id,
                spec.filename,
                `/uploads/${spec.filename}`,
                buffer.length,
                spec.width,
                spec.height,
                position,
                existing.created_at
              );
              inserted.images += 1;
            });
          }
          noteByKey.set(`orig:${noteIndex + 1}`, {
            id: noteId,
            createdAt: existing.created_at,
          });
          return;
        }

        const summary = extractPlainSummary(note.content);
        const info = insertNote.run(
          note.title,
          note.content,
          summary,
          authorInfo.id,
          authorInfo.username,
          note.likeCount,
          note.createdAt
        );
        const noteId = Number(info.lastInsertRowid);
        inserted.notes += 1;

        note.tags.forEach((tag, position) => {
          insertTag.run(noteId, tag, tag.toLowerCase(), position);
        });

        for (let k = 1; k <= note.likeCount; k += 1) {
          insertLike.run(noteId, `seed:${k}`, note.createdAt);
        }

        origSpecs.forEach((spec, position) => {
          const buffer = getOriginalSeedImageBuffer(spec);
          ensureSeedImageFile(spec.filename, buffer);
          insertImage.run(
            noteId,
            authorInfo.id,
            spec.filename,
            `/uploads/${spec.filename}`,
            buffer.length,
            spec.width,
            spec.height,
            position,
            note.createdAt
          );
          inserted.images += 1;
        });

        noteByKey.set(`orig:${noteIndex + 1}`, {
          id: noteId,
          createdAt: note.createdAt,
        });
      });

      // 3. Ensure all 48 community seed notes
      COMMUNITY_SEED_NOTES.forEach((note, noteIndex) => {
        const authorInfo = authorByLower.get(note.authorUsername.toLowerCase());
        const existing = selectNoteByTitleAndAuthor.get(note.title, authorInfo.username);

        let noteId;
        let noteAuthorId;
        let noteCreatedAt;

        if (existing) {
          noteId = Number(existing.id);
          noteAuthorId = Number(existing.author_id);
          noteCreatedAt = existing.created_at;
        } else {
          const summary = extractPlainSummary(note.content);
          const info = insertNote.run(
            note.title,
            note.content,
            summary,
            authorInfo.id,
            authorInfo.username,
            note.likeCount,
            note.createdAt
          );
          noteId = Number(info.lastInsertRowid);
          noteAuthorId = authorInfo.id;
          noteCreatedAt = note.createdAt;
          inserted.notes += 1;

          note.tags.forEach((tag, position) => {
            insertTag.run(noteId, tag, tag.toLowerCase(), position);
          });

          const otherAuthorIds = allSeedAuthorIds.filter((id) => id !== authorInfo.id);
          const userLikeCount = Math.min(
            otherAuthorIds.length,
            note.likeCount,
            Math.max(1, Math.min(6, Math.floor(note.likeCount / 8) + 2))
          );
          const start = otherAuthorIds.length > 0 ? (noteIndex * 5) % otherAuthorIds.length : 0;
          for (let j = 0; j < userLikeCount; j += 1) {
            const likerId = otherAuthorIds[(start + j) % otherAuthorIds.length];
            insertLike.run(noteId, `user:${likerId}`, note.createdAt);
          }
          const seedLikeCount = note.likeCount - userLikeCount;
          for (let k = 1; k <= seedLikeCount; k += 1) {
            insertLike.run(noteId, `seed:${k}`, note.createdAt);
          }
        }

        const images = Array.isArray(note.images) ? note.images : [];
        images.forEach((imgSpec, position) => {
          const buffer = getCommunitySeedImageBuffer(imgSpec);
          ensureSeedImageFile(imgSpec.filename, buffer);
          const imgExists = selectImageByNoteAndFilename.get(noteId, imgSpec.filename);
          if (!imgExists) {
            insertImage.run(
              noteId,
              noteAuthorId,
              imgSpec.filename,
              `/uploads/${imgSpec.filename}`,
              buffer.length,
              imgSpec.width,
              imgSpec.height,
              position,
              noteCreatedAt
            );
            inserted.images += 1;
          }
        });

        noteByKey.set(note.slug, {
          id: noteId,
          createdAt: noteCreatedAt,
        });
      });

      // 3b. Ensure Wave 2 seed notes (threads, quote notes, bidirectional synthesis notes)
      const threadRootIdByKey = new Map();
      WAVE2_SEED_NOTES.forEach((note, wave2Index) => {
        const authorInfo = authorByLower.get(note.authorUsername.toLowerCase());
        if (!authorInfo) return;
        const existing = selectNoteByTitleAndAuthor.get(note.title, authorInfo.username);
        const quoteOfNoteId = note.quoteNoteKey
          ? (noteByKey.get(note.quoteNoteKey)?.id ?? null)
          : null;
        const hasThread = Boolean(note.threadKey && note.threadPosition);
        const resolvedThreadId = hasThread
          ? (threadRootIdByKey.get(note.threadKey) ?? null)
          : null;

        let noteId;
        let noteCreatedAt;

        if (existing) {
          noteId = Number(existing.id);
          noteCreatedAt = existing.created_at;
          if (hasThread) {
            const rootId = resolvedThreadId ?? noteId;
            if (!threadRootIdByKey.has(note.threadKey)) {
              threadRootIdByKey.set(note.threadKey, existing.thread_id ? Number(existing.thread_id) : rootId);
            }
            const targetThreadId = threadRootIdByKey.get(note.threadKey);
            if (existing.thread_id === null || existing.thread_id === undefined) {
              updateNoteThreadMeta.run(targetThreadId, note.threadPosition, noteId);
            }
          }
          if (
            quoteOfNoteId !== null &&
            (existing.quote_of_note_id === null || existing.quote_of_note_id === undefined)
          ) {
            updateNoteQuoteMeta.run(quoteOfNoteId, noteId);
          }
        } else {
          const summary = extractPlainSummary(note.content);
          const info = insertWave2Note.run(
            note.title,
            note.content,
            summary,
            authorInfo.id,
            authorInfo.username,
            note.likeCount,
            note.createdAt,
            resolvedThreadId,
            hasThread ? note.threadPosition : null,
            quoteOfNoteId
          );
          noteId = Number(info.lastInsertRowid);
          noteCreatedAt = note.createdAt;
          inserted.notes += 1;

          if (hasThread && !threadRootIdByKey.has(note.threadKey)) {
            threadRootIdByKey.set(note.threadKey, noteId);
            updateNoteThreadMeta.run(noteId, note.threadPosition, noteId);
          }

          note.tags.forEach((tag, position) => {
            insertTag.run(noteId, tag, tag.toLowerCase(), position);
          });

          const otherAuthorIds = allSeedAuthorIds.filter((id) => id !== authorInfo.id);
          const userLikeCount = Math.min(
            otherAuthorIds.length,
            note.likeCount,
            Math.max(1, Math.min(6, Math.floor(note.likeCount / 8) + 2))
          );
          const start =
            otherAuthorIds.length > 0
              ? ((COMMUNITY_SEED_NOTES.length + wave2Index) * 5) % otherAuthorIds.length
              : 0;
          for (let j = 0; j < userLikeCount; j += 1) {
            const likerId = otherAuthorIds[(start + j) % otherAuthorIds.length];
            insertLike.run(noteId, `user:${likerId}`, note.createdAt);
          }
          const seedLikeCount = note.likeCount - userLikeCount;
          for (let k = 1; k <= seedLikeCount; k += 1) {
            insertLike.run(noteId, `seed:${k}`, note.createdAt);
          }
        }

        noteByKey.set(note.slug, {
          id: noteId,
          createdAt: noteCreatedAt,
        });
      });

      // 3b2. Ensure Wave 4 flagship seed notes idempotently (preserving all 64 existing notes untouched)
      WAVE4_SEED_NOTES.forEach((note, wave4Index) => {
        const authorInfo = authorByLower.get(note.authorUsername.toLowerCase());
        if (!authorInfo) return;
        const existing = selectNoteByTitleAndAuthor.get(note.title, authorInfo.username);

        let noteId;
        let noteCreatedAt;

        if (existing) {
          noteId = Number(existing.id);
          noteCreatedAt = existing.created_at;
        } else {
          const summary = extractPlainSummary(note.content);
          const info = insertNote.run(
            note.title,
            note.content,
            summary,
            authorInfo.id,
            authorInfo.username,
            note.likeCount,
            note.createdAt
          );
          noteId = Number(info.lastInsertRowid);
          noteCreatedAt = note.createdAt;
          inserted.notes += 1;

          note.tags.forEach((tag, position) => {
            insertTag.run(noteId, tag, tag.toLowerCase(), position);
          });

          const otherAuthorIds = allSeedAuthorIds.filter((id) => id !== authorInfo.id);
          const userLikeCount = Math.min(
            otherAuthorIds.length,
            note.likeCount,
            Math.max(1, Math.min(8, Math.floor(note.likeCount / 12) + 2))
          );
          const start =
            otherAuthorIds.length > 0
              ? ((COMMUNITY_SEED_NOTES.length + WAVE2_SEED_NOTES.length + wave4Index) * 3) %
                otherAuthorIds.length
              : 0;
          for (let j = 0; j < userLikeCount; j += 1) {
            const likerId = otherAuthorIds[(start + j) % otherAuthorIds.length];
            insertLike.run(noteId, `user:${likerId}`, note.createdAt);
          }
          const seedLikeCount = note.likeCount - userLikeCount;
          for (let k = 1; k <= seedLikeCount; k += 1) {
            insertLike.run(noteId, `seed:${k}`, note.createdAt);
          }
        }

        noteByKey.set(note.slug, {
          id: noteId,
          createdAt: noteCreatedAt,
        });
      });

      // 3c. Sync bidirectional [[...]] links for all seeded notes idempotently
      for (const rec of noteByKey.values()) {
        const noteRow = selectNoteContentForLinks.get(rec.id);
        if (!noteRow) continue;
        const before = selectNoteLinksBySource.all(noteRow.id);
        const beforeSig = before.map((r) => `${r.target_note_id}:${r.raw_ref}`).join('|');
        syncNoteLinks(db, noteRow.id, noteRow.content, noteRow.created_at);
        const after = selectNoteLinksBySource.all(noteRow.id);
        const afterSig = after.map((r) => `${r.target_note_id}:${r.raw_ref}`).join('|');
        if (beforeSig !== afterSig) {
          inserted.links = (inserted.links || 0) + after.length;
        }
      }

      // 4. Ensure SEED_FOLLOWS
      for (const [followerUsername, followingUsername] of SEED_FOLLOWS) {
        const follower = authorByLower.get(followerUsername.toLowerCase());
        const following = authorByLower.get(followingUsername.toLowerCase());
        if (!follower || !following || follower.id === following.id) continue;
        const info = insertFollow.run(follower.id, following.id, now);
        if (Number(info.changes) > 0) inserted.follows += 1;
      }

      // 5. Ensure SEED_BOOKMARK_FOLDERS (including default folder for referenced users)
      const bookmarkUserSet = new Set();
      for (const folder of SEED_BOOKMARK_FOLDERS) {
        bookmarkUserSet.add(folder.username.toLowerCase());
      }
      for (const bm of SEED_BOOKMARKS) {
        bookmarkUserSet.add(bm.username.toLowerCase());
      }
      for (const lowerUsername of bookmarkUserSet) {
        const user = authorByLower.get(lowerUsername);
        if (!user) continue;
        const info = insertDefaultFolder.run(
          user.id,
          DEFAULT_BOOKMARK_FOLDER_NAME,
          DEFAULT_BOOKMARK_FOLDER_NAME.toLowerCase(),
          now
        );
        if (Number(info.changes) > 0) inserted.folders += 1;
      }
      for (const folder of SEED_BOOKMARK_FOLDERS) {
        const user = authorByLower.get(folder.username.toLowerCase());
        if (!user) continue;
        const name = String(folder.name).trim();
        if (!name) continue;
        const info = insertCustomFolder.run(user.id, name, name.toLowerCase(), now);
        if (Number(info.changes) > 0) inserted.folders += 1;
      }

      // 6. Ensure SEED_BOOKMARKS
      for (const bm of SEED_BOOKMARKS) {
        const user = authorByLower.get(bm.username.toLowerCase());
        const noteInfo = noteByKey.get(bm.noteKey);
        if (!user || !noteInfo) continue;
        const folderName = String(bm.folderName || DEFAULT_BOOKMARK_FOLDER_NAME).trim();
        let folderRow = selectFolderByUserAndNorm.get(user.id, folderName.toLowerCase());
        if (!folderRow && folderName === DEFAULT_BOOKMARK_FOLDER_NAME) {
          folderRow = selectDefaultFolderByUser.get(user.id);
        }
        if (!folderRow) continue;
        const info = insertBookmark.run(noteInfo.id, user.id, folderRow.id, noteInfo.createdAt || now);
        if (Number(info.changes) > 0) inserted.bookmarks += 1;
      }

      // 7. Ensure SEED_COMMENTS in array order + comment_likes
      const commentByKey = new Map();
      for (const comment of SEED_COMMENTS) {
        const noteInfo = noteByKey.get(comment.noteKey);
        const author = authorByLower.get(comment.authorUsername.toLowerCase());
        if (!noteInfo || !author) continue;

        const existing = selectCommentByMatch.get(noteInfo.id, author.id, comment.content);
        let commentRec;

        if (existing) {
          commentRec = {
            id: Number(existing.id),
            root_id: existing.root_id === null ? null : Number(existing.root_id),
            author_id: Number(existing.author_id),
            author_username: existing.author_username,
          };
        } else {
          let parentId = null;
          let rootId = null;
          let replyToUserId = null;
          let replyToUsername = null;
          if (comment.replyToCommentKey) {
            const parent = commentByKey.get(comment.replyToCommentKey);
            if (parent) {
              parentId = parent.id;
              rootId = parent.root_id ?? parent.id;
              replyToUserId = parent.author_id;
              replyToUsername = parent.author_username;
            }
          }
          const info = insertComment.run(
            noteInfo.id,
            parentId,
            rootId,
            replyToUserId,
            replyToUsername,
            author.id,
            author.username,
            comment.content,
            comment.createdAt
          );
          const commentId = Number(info.lastInsertRowid);
          inserted.comments += 1;
          commentRec = {
            id: commentId,
            root_id: rootId,
            author_id: author.id,
            author_username: author.username,
          };
        }

        commentByKey.set(comment.idKey, commentRec);

        const likedBy = Array.isArray(comment.likedBy) ? comment.likedBy : [];
        for (const likerUsername of likedBy) {
          const liker = authorByLower.get(likerUsername.toLowerCase());
          if (!liker) continue;
          const likeInfo = insertCommentLike.run(commentRec.id, liker.id, comment.createdAt);
          if (Number(likeInfo.changes) > 0) inserted.commentLikes += 1;
        }
        syncCommentLikeCount.run(commentRec.id, commentRec.id, commentRec.id);
      }

      // 8. Ensure SEED_NOTIFICATIONS idempotently
      for (const notif of SEED_NOTIFICATIONS) {
        const recipient = authorByLower.get(notif.recipientUsername.toLowerCase());
        const actor = authorByLower.get(notif.actorUsername.toLowerCase());
        if (!recipient || !actor) continue;
        const noteId = notif.noteKey ? (noteByKey.get(notif.noteKey)?.id ?? null) : null;
        const commentId = notif.commentKey ? (commentByKey.get(notif.commentKey)?.id ?? null) : null;
        if (notif.noteKey && noteId === null) continue;
        if (notif.commentKey && commentId === null) continue;

        let exists = null;
        if (notif.type === 'note_like') {
          exists = selectNotifNoteLike.get(recipient.id, noteId);
        } else if (notif.type === 'note_bookmark') {
          exists = selectNotifNoteBookmark.get(recipient.id, noteId, actor.id);
        } else if (notif.type === 'follow') {
          exists = selectNotifFollow.get(recipient.id, actor.id);
        } else {
          exists = selectNotifCommentOrReply.get(
            recipient.id,
            notif.type,
            actor.id,
            noteId,
            commentId
          );
        }
        if (exists) continue;

        const info = insertNotification.run(
          recipient.id,
          notif.type,
          actor.id,
          actor.username,
          Math.max(1, Number(notif.actorCount) || 1),
          noteId,
          commentId,
          notif.isRead ? 1 : 0,
          notif.createdAt,
          notif.updatedAt || notif.createdAt
        );
        if (Number(info.changes) > 0) inserted.notifications += 1;
      }

      // 9. Ensure SEED_DM_CONVERSATIONS idempotently
      for (const conv of SEED_DM_CONVERSATIONS) {
        for (const msg of conv.messages || []) {
          const sender = authorByLower.get(String(msg.senderUsername || '').toLowerCase());
          const recipient = authorByLower.get(String(msg.recipientUsername || '').toLowerCase());
          if (!sender || !recipient || sender.id === recipient.id) continue;
          const exists = selectDmByMatch.get(sender.id, recipient.id, msg.body);
          if (exists) continue;
          const info = insertDmMessage.run(
            sender.id,
            recipient.id,
            msg.body,
            msg.readAt ?? null,
            msg.createdAt
          );
          if (Number(info.changes) > 0) inserted.dmMessages += 1;
        }
      }

      // 10. Ensure SEED_POLLS and poll votes idempotently
      for (const pollSpec of SEED_POLLS) {
        const noteInfo = noteByKey.get(pollSpec.noteKey);
        if (!noteInfo) continue;

        let pollRow = selectPollByNoteId.get(noteInfo.id);
        let pollId;
        if (pollRow) {
          pollId = Number(pollRow.id);
        } else {
          const info = insertPoll.run(
            noteInfo.id,
            pollSpec.question,
            pollSpec.expiresAt,
            pollSpec.createdAt || now
          );
          pollId = Number(info.lastInsertRowid);
          inserted.polls += 1;
          (pollSpec.options || []).forEach((label, position) => {
            insertPollOption.run(pollId, position, String(label).trim());
          });
        }

        const optionRows = selectPollOptionsByPollId.all(pollId);
        for (const vote of pollSpec.votes || []) {
          const voter = authorByLower.get(String(vote.username || '').toLowerCase());
          const opt = optionRows[vote.optionIndex];
          if (!voter || !opt) continue;
          const info = insertPollVote.run(
            pollId,
            Number(opt.id),
            voter.id,
            vote.createdAt || pollSpec.createdAt || now
          );
          if (Number(info.changes) > 0) inserted.pollVotes += 1;
        }
      }

      // 11. Ensure SEED_COMMUNITY_NOTES and cross-cluster votes idempotently,
      //     computing status via the real Bridging algorithm (never hardcoded!)
      for (const cnSpec of SEED_COMMUNITY_NOTES) {
        const noteInfo = noteByKey.get(cnSpec.noteKey);
        const author = authorByLower.get(String(cnSpec.authorUsername || '').toLowerCase());
        if (!noteInfo || !author) continue;

        const existing = selectCommunityNoteByMatch.get(noteInfo.id, author.id, cnSpec.body);
        let cnId;
        if (existing) {
          cnId = Number(existing.id);
          if (existing.author_response === null && cnSpec.authorResponse) {
            backfillCommunityNoteResponse.run(cnSpec.authorResponse, cnId);
          }
        } else {
          const info = insertCommunityNoteRow.run(
            noteInfo.id,
            author.id,
            cnSpec.body,
            cnSpec.sourceUrl ?? null,
            cnSpec.authorResponse ?? null,
            cnSpec.createdAt || now
          );
          cnId = Number(info.lastInsertRowid);
          inserted.communityNotes += 1;
        }

        for (const vote of cnSpec.votes || []) {
          const voter = authorByLower.get(String(vote.username || '').toLowerCase());
          if (!voter) continue;
          const info = insertCommunityNoteVote.run(
            cnId,
            voter.id,
            vote.helpful ? 1 : 0,
            vote.createdAt || cnSpec.createdAt || now
          );
          if (Number(info.changes) > 0) inserted.communityNoteVotes += 1;
        }

        recomputeCommunityNoteStatus(db, cnId);
      }
    });

    ensureNotesFtsSynced(db);
    const revSeed = ensureSeedRevisions(db);
    inserted.noteRevisions = revSeed.inserted;
  } catch (err) {
    for (const filePath of createdFiles) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore rollback cleanup errors.
      }
    }
    for (const { filePath, previousBuffer } of overwrittenFiles) {
      try {
        fs.writeFileSync(filePath, previousBuffer);
      } catch {
        // Ignore rollback restore errors.
      }
    }
    throw err;
  }

  const totalInserted = Object.values(inserted).reduce((sum, count) => sum + count, 0);
  return { seeded: totalInserted > 0, inserted };
}

export function ensureSeedRevisions(db, options = {}) {
  const noteByKey = options?.noteByKey instanceof Map ? options.noteByKey : null;
  const selectUserByLower = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1');
  const selectNoteById = db.prepare('SELECT * FROM notes WHERE id = ?');
  const selectNoteByTitleAuthor = db.prepare(
    'SELECT * FROM notes WHERE title = ? AND author_id = ? ORDER BY id ASC LIMIT 1'
  );
  const selectTagsByNoteId = db.prepare(
    'SELECT tag FROM note_tags WHERE note_id = ? ORDER BY position ASC'
  );
  const countRevisionsByNote = db.prepare(
    'SELECT COUNT(*) AS count FROM note_revisions WHERE note_id = ?'
  );
  const insertRevision = db.prepare(
    `INSERT OR IGNORE INTO note_revisions
       (note_id, revision_number, title, content, tags_json, summary, editor_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let insertedCount = 0;

  runInTransaction(db, () => {
    for (const spec of SEED_NOTE_REVISIONS) {
      let note = null;
      const mapped = noteByKey ? noteByKey.get(spec.noteKey) : null;
      if (mapped && mapped.id) {
        note = selectNoteById.get(Number(mapped.id));
      }
      if (!note) {
        const author = selectUserByLower.get(spec.authorUsername);
        if (!author) continue;
        note = selectNoteByTitleAuthor.get(spec.matchTitle, Number(author.id));
      }
      if (!note) continue;

      const existingCount = Number(countRevisionsByNote.get(note.id)?.count || 0);
      if (existingCount > 0) continue;

      const liveTags = selectTagsByNoteId.all(note.id).map((r) => r.tag);

      for (const rev of spec.revisions || []) {
        const editorRow = rev.editorUsername ? selectUserByLower.get(rev.editorUsername) : null;
        const editorUserId = editorRow ? Number(editorRow.id) : (note.author_id ?? null);
        const title = rev.useLiveNote ? note.title : rev.title;
        const content = rev.useLiveNote ? note.content : rev.content;
        const tags = rev.useLiveNote ? liveTags : (rev.tags || []);
        const summary = rev.useLiveNote
          ? (note.summary || extractPlainSummary(note.content || ''))
          : extractPlainSummary(content || '');
        const createdAt = rev.useLiveNote
          ? (rev.createdAt || note.created_at)
          : (rev.createdAt || note.created_at);

        const info = insertRevision.run(
          note.id,
          Number(rev.revisionNumber),
          title,
          content,
          JSON.stringify(tags),
          summary,
          editorUserId,
          createdAt
        );
        if (Number(info.changes) > 0) insertedCount += 1;
      }
    }
  });

  return { seeded: insertedCount > 0, inserted: insertedCount };
}

const COMMUNITY_TITLE_PLACEHOLDERS = COMMUNITY_SEED_NOTES.map(() => '?').join(', ');
const COMMUNITY_TITLES = COMMUNITY_SEED_NOTES.map((note) => note.title);
const WAVE2_TITLE_PLACEHOLDERS = WAVE2_SEED_NOTES.map(() => '?').join(', ');
const WAVE2_TITLES = WAVE2_SEED_NOTES.map((note) => note.title);
const WAVE4_TITLE_PLACEHOLDERS = WAVE4_SEED_NOTES.map(() => '?').join(', ');
const WAVE4_TITLES = WAVE4_SEED_NOTES.map((note) => note.title);
const PRE_WAVE2_TOTAL_NOTES = ORIGINAL_SEED_NOTES.length + COMMUNITY_SEED_NOTES.length;
const PRE_WAVE4_TOTAL_NOTES = PRE_WAVE2_TOTAL_NOTES + WAVE2_SEED_NOTES.length;

export function seedIfEmpty(db, options = {}) {
  const row = db
    .prepare(
      'SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM notes) AS notes, (SELECT COUNT(*) FROM note_likes) AS likes'
    )
    .get();
  const total = Number(row.users) + Number(row.notes) + Number(row.likes);
  if (total === 0) {
    seedCommunityCatalog(db, options);
    return { seeded: true };
  }

  // Upgrade un-upgraded legacy 6-note, 54-note pre-Wave-2, or 64-note pre-Wave-4 seed DB losslessly
  const noteCount = Number(row.notes);
  if (noteCount > 0 && noteCount <= PRE_WAVE4_TOTAL_NOTES) {
    const hasTensorWu = db
      .prepare("SELECT 1 FROM users WHERE LOWER(username) = 'tensor_wu' LIMIT 1")
      .get();
    if (hasTensorWu) {
      if (noteCount <= ORIGINAL_SEED_NOTES.length) {
        const communityMatches = db
          .prepare(
            `SELECT COUNT(*) AS count FROM notes WHERE title IN (${COMMUNITY_TITLE_PLACEHOLDERS})`
          )
          .get(...COMMUNITY_TITLES);
        if (Number(communityMatches.count) === 0) {
          seedCommunityCatalog(db, options);
          return { seeded: true };
        }
      }

      if (noteCount <= PRE_WAVE2_TOTAL_NOTES) {
        const wave2Matches = db
          .prepare(
            `SELECT COUNT(*) AS count FROM notes WHERE title IN (${WAVE2_TITLE_PLACEHOLDERS})`
          )
          .get(...WAVE2_TITLES);
        if (Number(wave2Matches.count) === 0) {
          seedCommunityCatalog(db, options);
          return { seeded: true };
        }
      }

      const wave4Matches = db
        .prepare(
          `SELECT COUNT(*) AS count FROM notes WHERE title IN (${WAVE4_TITLE_PLACEHOLDERS})`
        )
        .get(...WAVE4_TITLES);
      const wave4Artifacts = db
        .prepare(
          'SELECT (SELECT COUNT(*) FROM note_polls) + (SELECT COUNT(*) FROM community_notes) AS count'
        )
        .get();
      if (Number(wave4Matches.count) === 0 && Number(wave4Artifacts.count) === 0) {
        seedCommunityCatalog(db, options);
        return { seeded: true };
      }
    }
  }

  return { seeded: false };
}
