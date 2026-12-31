import type { Db } from "./sqlite.js";
import { splitTalk } from "../search/words.js";
import { REEMBED_TABLE, vecTableDimensions } from "./schema.js";

export interface SessionRow {
  id: number;
  project_id: number;
  session_id: string;
  started_at: string | null;
  ended_at: string | null;
  branch: string | null;
  model: string | null;
  intent: string | null;
  turn_count: number;
  jsonl_path: string;
  jsonl_size: number | null;
  jsonl_mtime: number | null;
  indexed_offset: number;
  indexed_at: string | null;
}

export function upsertProject(
  db: Db,
  params: { dir_name: string; path: string; name: string }
): number {
  const stmt = db.prepare(`
    INSERT INTO projects (dir_name, path, name)
    VALUES (@dir_name, @path, @name)
    ON CONFLICT(dir_name) DO UPDATE SET
      path = excluded.path,
      name = excluded.name
    RETURNING id
  `);
  const row = stmt.get(params) as { id: number };
  return row.id;
}

export function upsertSession(
  db: Db,
  params: {
    project_id: number;
    session_id: string;
    started_at?: string | null;
    ended_at?: string | null;
    branch?: string | null;
    model?: string | null;
    intent?: string | null;
    turn_count?: number;
    jsonl_path: string;
    jsonl_size?: number | null;
    jsonl_mtime?: number | null;
  }
): number {
  const stmt = db.prepare(`
    INSERT INTO sessions (
      project_id, session_id, started_at, ended_at, branch, model, intent,
      turn_count, jsonl_path, jsonl_size, jsonl_mtime
    ) VALUES (
      @project_id, @session_id, @started_at, @ended_at, @branch, @model, @intent,
      @turn_count, @jsonl_path, @jsonl_size, @jsonl_mtime
    )
    ON CONFLICT(session_id) DO UPDATE SET
      project_id = excluded.project_id,
      started_at = COALESCE(excluded.started_at, sessions.started_at),
      ended_at = COALESCE(excluded.ended_at, sessions.ended_at),
      branch = COALESCE(excluded.branch, sessions.branch),
      model = COALESCE(excluded.model, sessions.model),
      intent = COALESCE(excluded.intent, sessions.intent),
      turn_count = COALESCE(excluded.turn_count, sessions.turn_count),
      jsonl_path = excluded.jsonl_path,
      jsonl_size = COALESCE(excluded.jsonl_size, sessions.jsonl_size),
      jsonl_mtime = COALESCE(excluded.jsonl_mtime, sessions.jsonl_mtime)
    RETURNING id
  `);
  const row = stmt.get({
    project_id: params.project_id,
    session_id: params.session_id,
    started_at: params.started_at ?? null,
    ended_at: params.ended_at ?? null,
    branch: params.branch ?? null,
    model: params.model ?? null,
    intent: params.intent ?? null,
    turn_count: params.turn_count ?? 0,
    jsonl_path: params.jsonl_path,
    jsonl_size: params.jsonl_size ?? null,
    jsonl_mtime: params.jsonl_mtime ?? null,
  }) as { id: number };
  return row.id;
}

/** The bytes of a vector, as sqlite-vec takes them. */
export function vectorBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function insertChunkWithVector(
  db: Db,
  params: {
    session_id: number;
    chunk_index: number;
    role: string;
    content: string;
    timestamp?: string | null;
    turn_start?: number | null;
    turn_end?: number | null;
    token_count?: number | null;
    embedding: Float32Array;
  }
): number {
  const insertChunk = db.prepare(`
    INSERT INTO chunks (session_id, chunk_index, role, content, timestamp, turn_start, turn_end, token_count)
    VALUES (@session_id, @chunk_index, @role, @content, @timestamp, @turn_start, @turn_end, @token_count)
  `);

  const insertVec = db.prepare(`
    INSERT INTO vec_chunks (rowid, embedding)
    VALUES (?, ?)
  `);
  const insertWords = db.prepare("INSERT INTO talk_words (rowid, t) VALUES (?, ?)");

  const transaction = db.transaction(() => {
    const result = insertChunk.run({
      session_id: params.session_id,
      chunk_index: params.chunk_index,
      role: params.role,
      content: params.content,
      timestamp: params.timestamp ?? null,
      turn_start: params.turn_start ?? null,
      turn_end: params.turn_end ?? null,
      token_count: params.token_count ?? null,
    });
    const chunkId = result.lastInsertRowid;
    insertVec.run(BigInt(chunkId), vectorBlob(params.embedding)); // sqlite-vec takes only BigInt
    insertWords.run(chunkId, splitTalk(params.content).join(" "));
    return chunkId;
  });

  return transaction();
}

export function updateSessionMetadata(
  db: Db,
  params: {
    session_id: number;
    indexed_offset: number;
    indexed_at: string;
    turn_count?: number;
    started_at?: string | null;
    ended_at?: string | null;
    branch?: string | null;
    model?: string | null;
    intent?: string | null;
    jsonl_size?: number | null;
    jsonl_mtime?: number | null;
  }
): void {
  db.prepare(`
    UPDATE sessions SET
      indexed_offset = @indexed_offset,
      indexed_at = @indexed_at,
      turn_count = COALESCE(@turn_count, turn_count),
      started_at = COALESCE(@started_at, started_at),
      ended_at = COALESCE(@ended_at, ended_at),
      branch = COALESCE(@branch, branch),
      model = COALESCE(@model, model),
      intent = COALESCE(@intent, intent),
      jsonl_size = COALESCE(@jsonl_size, jsonl_size),
      jsonl_mtime = COALESCE(@jsonl_mtime, jsonl_mtime)
    WHERE id = @session_id
  `).run({
    session_id: params.session_id,
    indexed_offset: params.indexed_offset,
    indexed_at: params.indexed_at,
    turn_count: params.turn_count ?? null,
    started_at: params.started_at ?? null,
    ended_at: params.ended_at ?? null,
    branch: params.branch ?? null,
    model: params.model ?? null,
    intent: params.intent ?? null,
    jsonl_size: params.jsonl_size ?? null,
    jsonl_mtime: params.jsonl_mtime ?? null,
  });
}

export function deleteProjectData(db: Db, dirName: string): number {
  const project = db.prepare("SELECT id FROM projects WHERE dir_name = ?").get(dirName) as { id: number } | undefined;
  if (!project) return 0;
  const sessions = db.prepare("SELECT id FROM sessions WHERE project_id = ?").all(project.id) as { id: number }[];
  for (const session of sessions) {
    deleteSessionChunks(db, session.id);
  }
  db.prepare("DELETE FROM sessions WHERE project_id = ?").run(project.id);
  db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
  return sessions.length;
}

export function getIndexedSessionCount(db: Db): number {
  const row = db
    .prepare("SELECT COUNT(*) as count FROM sessions WHERE indexed_at IS NOT NULL")
    .get() as { count: number };
  return row.count;
}

export function deleteSessionChunks(db: Db, sessionId: number): void {
  db.transaction(() => {
    const ids = JSON.stringify(
      (db.prepare("SELECT id FROM chunks WHERE session_id = ?").all(sessionId) as { id: number }[]).map((row) => row.id)
    );
    // SQLite gives the ids of deleted chunks to new ones: a vector left behind by
    // an interrupted reembed would be taken for the vector of the new chunk.
    const tables = ["vec_chunks", "talk_words"];
    if (vecTableDimensions(db, REEMBED_TABLE) !== null) tables.push(REEMBED_TABLE);
    for (const table of tables) {
      db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?))`).run(ids);
    }
    db.prepare("DELETE FROM chunks WHERE session_id = ?").run(sessionId);
  })();
}

const FILL_BATCH = 200;

/**
 * Adds the chunks that are not in the word index, newest first: all of them after
 * an import from lore, none otherwise. In batches, so that a run that is ended goes
 * on where it was and searches in this process are answered in between.
 */
export async function fillTalkWords(db: Db): Promise<number> {
  const missing = (
    db.prepare("SELECT id FROM chunks WHERE id NOT IN (SELECT rowid FROM talk_words) ORDER BY id DESC").all() as { id: number }[]
  ).map((row) => row.id);
  if (missing.length === 0) return 0;

  const content = db.prepare("SELECT content FROM chunks WHERE id = ?");
  const insert = db.prepare("INSERT INTO talk_words (rowid, t) VALUES (?, ?)");
  for (let i = 0; i < missing.length; i += FILL_BATCH) {
    db.transaction(() => {
      for (const id of missing.slice(i, i + FILL_BATCH)) {
        const row = content.get(id) as { content: string } | undefined;
        if (row) insert.run(id, splitTalk(row.content).join(" "));
      }
    })();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return missing.length;
}
