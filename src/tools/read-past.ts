import type { Db } from "../db/sqlite.js";
import { UNTRUSTED_HISTORICAL_DATA_NOTE } from "./search-past.js";

interface Row {
  id: number;
  timestamp: string | null;
  content: string;
}

/** The answer of the read_past tool: a passage whole, with `around` passages on each side. */
export function readPast(db: Db, { id, around = 0 }: { id: number; around?: number }): string {
  const passage = db
    .prepare(
      `SELECT c.session_id, c.chunk_index, s.session_id AS session, p.name AS project FROM chunks c
       JOIN sessions s ON s.id = c.session_id JOIN projects p ON p.id = s.project_id WHERE c.id = ?`
    )
    .get(id) as { session_id: number; chunk_index: number; session: string; project: string } | undefined;
  if (!passage) throw new Error(`There is no passage #${id}. A conversation that was indexed again has new ids: search again.`);

  const { session_id, chunk_index } = passage;
  const rows = db
    .prepare("SELECT id, timestamp, content FROM chunks WHERE session_id = ? AND chunk_index BETWEEN ? AND ? ORDER BY chunk_index")
    .all(session_id, chunk_index - around, chunk_index + around) as Row[];
  return [
    `Session ${passage.session} in ${passage.project}`,
    UNTRUSTED_HISTORICAL_DATA_NOTE,
    ...rows.map((row) => `#${row.id} ${(row.timestamp ?? "").slice(0, 16)}\n${row.content}`),
  ].join("\n\n");
}
