import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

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
      created_at TEXT NOT NULL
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
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS comment_likes (
      comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (comment_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_notes_created ON notes(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_popular ON notes(like_count DESC, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_norm, note_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_comments_note_created ON comments(note_id, created_at ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);
    CREATE INDEX IF NOT EXISTS idx_comments_root ON comments(root_id);
  `);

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
