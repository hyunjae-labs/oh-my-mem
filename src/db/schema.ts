import type { Db } from "./sqlite.js";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  dir_name TEXT UNIQUE NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_indexed_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  session_id TEXT UNIQUE NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  branch TEXT,
  model TEXT,
  intent TEXT,
  turn_count INTEGER DEFAULT 0,
  jsonl_path TEXT NOT NULL,
  jsonl_size INTEGER,
  jsonl_mtime REAL,
  indexed_offset INTEGER DEFAULT 0,
  indexed_at TEXT
);

CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  chunk_index INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  timestamp TEXT,
  turn_start INTEGER,
  turn_end INTEGER,
  token_count INTEGER
);

-- Small key/value store for DB-level settings (e.g. embedding_model)
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- What each row of vec_records was made from. By id: Python gives records new
-- numbers when it builds memory.db again.
CREATE TABLE IF NOT EXISTS record_vectors (
  n INTEGER PRIMARY KEY,
  id TEXT UNIQUE NOT NULL,
  hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chunks_session ON chunks(session_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
CREATE INDEX IF NOT EXISTS idx_sessions_session_id ON sessions(session_id);
`;

/** vec0 table DDL. The embedding dimension is fixed at creation time. */
export function vecTableSql(table: string, dimensions: number): string {
  return `CREATE VIRTUAL TABLE IF NOT EXISTS ${table} USING vec0(embedding FLOAT[${dimensions}])`;
}

/** Dimension declared in a vec0 table's CREATE statement, or null when there is no such table. */
export function vecTableDimensions(db: Db, table: string): number | null {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table) as { sql: string } | undefined;
  const match = row?.sql.match(/FLOAT\[(\d+)\]/i);
  return match ? Number(match[1]) : null;
}

/** Staging vec table filled during a re-embed and swapped in at the end. */
export const REEMBED_TABLE = "vec_chunks_reembed";

/**
 * Word index of the chunks. FTS5 only stores the index: the text is the split form
 * of the chunk (search/words.ts), so there are no triggers and the code that adds
 * or deletes chunks keeps it in step.
 */
export const TALK_WORDS_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS talk_words USING fts5(
  t, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 tokenchars '_'"
)`;
