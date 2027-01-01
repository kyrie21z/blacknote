import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { ensureNotesFtsSchema } from './search.js';

export function resolveDbPath(dbPath) {
  return dbPath || process.env.BLACKNOTE_DB_PATH || path.join(process.cwd(), 'data', 'blacknote.db');
}

export function openDatabase(dbPath) {
  const resolved = resolveDbPath(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      bio TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      summary TEXT NOT NULL,
      author_id INTEGER NOT NULL REFERENCES users(id),
      author_username TEXT NOT NULL,
      like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT,
      thread_id INTEGER,
      thread_position INTEGER,
      quote_of_note_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS note_links (
      source_note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      target_note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      raw_ref TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_note_id, target_note_id),
      CHECK (source_note_id != target_note_id)
    );

    CREATE TABLE IF NOT EXISTS note_tags (
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      tag_norm TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (note_id, tag_norm)
    );

    CREATE TABLE IF NOT EXISTS note_likes (
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      actor_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (note_id, actor_key)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      parent_id INTEGER REFERENCES comments(id) ON DELETE SET NULL,
      root_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
      reply_to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reply_to_username TEXT,
      author_id INTEGER NOT NULL REFERENCES users(id),
      author_username TEXT NOT NULL,
      content TEXT NOT NULL,
      like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT,
      thread_id INTEGER,
      thread_position INTEGER,
      quote_of_note_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS note_links (
      source_note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      target_note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      raw_ref TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_note_id, target_note_id),
      CHECK (source_note_id != target_note_id)
    );

    CREATE TABLE IF NOT EXISTS comment_likes (
      comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (comment_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS bookmark_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      name_norm TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
      created_at TEXT NOT NULL,
      UNIQUE (user_id, name_norm)
    );

    CREATE TABLE IF NOT EXISTS note_bookmarks (
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      folder_id INTEGER NOT NULL REFERENCES bookmark_folders(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (note_id, user_id, folder_id)
    );

    CREATE TABLE IF NOT EXISTS note_images (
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

    CREATE TABLE IF NOT EXISTS follows (
      follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, following_id),
      CHECK (follower_id != following_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('note_like', 'note_bookmark', 'comment', 'reply', 'follow')),
      actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_username TEXT NOT NULL,
      actor_count INTEGER NOT NULL DEFAULT 1 CHECK (actor_count >= 1),
      note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE,
      comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
      is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dm_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      client_msg_id TEXT,
      read_at TEXT,
      created_at TEXT NOT NULL,
      CHECK (sender_id != recipient_id)
    );

    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id != blocked_id)
    );

    CREATE INDEX IF NOT EXISTS idx_notes_created ON notes(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_popular ON notes(like_count DESC, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_author_created ON notes(author_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_note_likes_actor ON note_likes(actor_key, created_at DESC, note_id DESC);
    CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_norm, note_id);
    CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id, follower_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_comments_note_created ON comments(note_id, created_at ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);
    CREATE INDEX IF NOT EXISTS idx_comments_root ON comments(root_id);
    CREATE INDEX IF NOT EXISTS idx_bookmark_folders_user ON bookmark_folders(user_id, is_default DESC, created_at ASC, id ASC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmark_folders_default_per_user ON bookmark_folders(user_id) WHERE is_default = 1;
    CREATE INDEX IF NOT EXISTS idx_note_bookmarks_note ON note_bookmarks(note_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_note_bookmarks_user_folder ON note_bookmarks(user_id, folder_id, created_at DESC, note_id DESC);
    CREATE INDEX IF NOT EXISTS idx_note_bookmarks_user_created ON note_bookmarks(user_id, created_at DESC, note_id DESC);
    CREATE INDEX IF NOT EXISTS idx_note_images_note_pos ON note_images(note_id, position ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_note_images_filename ON note_images(filename);
    CREATE INDEX IF NOT EXISTS idx_note_images_uploader ON note_images(uploader_id, note_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient_time
      ON notifications(recipient_id, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient_read_time
      ON notifications(recipient_id, is_read, updated_at DESC, id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_note_like_agg
      ON notifications(recipient_id, note_id, type) WHERE type = 'note_like';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_note_bookmark_dedupe
      ON notifications(recipient_id, note_id, actor_id, type) WHERE type = 'note_bookmark';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_follow_dedupe
      ON notifications(recipient_id, actor_id, type) WHERE type = 'follow';
  `);

  const noteColumns = db.prepare('PRAGMA table_info(notes)').all();
  if (!noteColumns.some((col) => col.name === 'updated_at')) {
    db.exec('ALTER TABLE notes ADD COLUMN updated_at TEXT');
  }
  if (!noteColumns.some((col) => col.name === 'thread_id')) {
    db.exec('ALTER TABLE notes ADD COLUMN thread_id INTEGER');
  }
  if (!noteColumns.some((col) => col.name === 'thread_position')) {
    db.exec('ALTER TABLE notes ADD COLUMN thread_position INTEGER');
  }
  if (!noteColumns.some((col) => col.name === 'quote_of_note_id')) {
    db.exec('ALTER TABLE notes ADD COLUMN quote_of_note_id INTEGER');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_notes_thread ON notes(thread_id, thread_position ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_notes_quote_of ON notes(quote_of_note_id);
    CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_note_id, source_note_id);
  `);

  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((col) => col.name === 'bio')) {
    db.exec('ALTER TABLE users ADD COLUMN bio TEXT');
  }

  const dmColumns = db.prepare('PRAGMA table_info(dm_messages)').all();
  if (!dmColumns.some((col) => col.name === 'client_msg_id')) {
    db.exec('ALTER TABLE dm_messages ADD COLUMN client_msg_id TEXT');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dm_pair_time ON dm_messages(sender_id, recipient_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_dm_recipient_unread ON dm_messages(recipient_id, read_at, created_at DESC, id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dm_sender_client_msg ON dm_messages(sender_id, client_msg_id) WHERE client_msg_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id, blocker_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS note_polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id INTEGER NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS note_poll_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL REFERENCES note_polls(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS note_poll_votes (
      poll_id INTEGER NOT NULL REFERENCES note_polls(id) ON DELETE CASCADE,
      option_id INTEGER NOT NULL REFERENCES note_poll_options(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE (poll_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS community_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      source_url TEXT,
      status TEXT NOT NULL DEFAULT 'needs_more_ratings' CHECK (status IN ('needs_more_ratings', 'published')),
      author_response TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS community_note_votes (
      community_note_id INTEGER NOT NULL REFERENCES community_notes(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      helpful INTEGER NOT NULL CHECK (helpful IN (0, 1)),
      created_at TEXT NOT NULL,
      UNIQUE (community_note_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_note_poll_options_poll ON note_poll_options(poll_id, position ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_note_poll_votes_poll_opt ON note_poll_votes(poll_id, option_id);
    CREATE INDEX IF NOT EXISTS idx_community_notes_note_status ON community_notes(note_id, status, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_community_note_votes_cn ON community_note_votes(community_note_id, helpful);

    CREATE TABLE IF NOT EXISTS note_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      editor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      UNIQUE (note_id, revision_number)
    );

    CREATE INDEX IF NOT EXISTS idx_note_revisions_note_rev
      ON note_revisions(note_id, revision_number DESC, id DESC);
  `);

  ensureNotesFtsSchema(db);

  return db;
}

export function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failures.
    }
    throw err;
  }
}
