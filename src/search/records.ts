import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { CONFIG } from "../config.js";
import { Db } from "../db/sqlite.js";
import { getDbEmbeddingPreset } from "../db/meta.js";
import { vectorBlob } from "../db/queries.js";
import type { Embedder } from "../embedder/index.js";
import { currentProject, projectRoot } from "../utils/repo.js";
import { RANK_OFFSET } from "./talks.js";
import { splitWords } from "./words.js";

/** A note or a fact; the columns of `records` are described in docs/DATA.md. */
interface MemoryRecord {
  n: number;
  id: string;
  kind: "note" | "fact";
  path: string | null;
  title: string | null;
  desc: string;
  text: string | null;
  date: string | null;
  proj: string | null;
  len: number;
}

const DEPTH = 150;
const EMBEDDED_LENGTH = 900;
const LINE_LENGTH = 420;
const OTHER_PROJECT = 0.6;
const SEVERAL = 64;

export interface RecordFilter {
  project?: string;
  after?: string;
  before?: string;
}

/** The notes and facts of memory.db, as they are now. Null when it cannot be read: it is not there yet, or locked. */
export class Records {
  private constructor(private readonly db: Db, readonly all: MemoryRecord[]) {}

  static open(): Records | null {
    if (!existsSync(CONFIG.memoryDb)) return null;
    let db: Db | undefined;
    try {
      db = new Db(CONFIG.memoryDb, { readOnly: true });
      db.pragma("busy_timeout = 1000");
      return new Records(db, db.prepare("SELECT n, id, kind, path, title, desc, text, date, proj, len FROM records").all() as MemoryRecord[]);
    } catch (err) {
      db?.close();
      console.error(`[oh-my-mem] Notes and facts cannot be read: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }

  close(): void {
    this.db.close();
  }

  /** The scores of docs/DATA.md for one query, best first. `here` is the root of this project, if there is one. */
  score(query: string, here: string | null): { record: MemoryRecord; score: number }[] {
    const total = this.all.length;
    if (total === 0) return [];
    const average = this.all.reduce((sum, record) => sum + record.len, 0) / total;
    const scale = Math.log(1 + 388.5 / 1.5) / Math.log(1 + (Math.max(4, total) - 0.5) / 1.5);
    const byNumber = new Map(this.all.map((record) => [record.n, record]));
    const scores = new Map<MemoryRecord, number>();
    const get = this.db.prepare("SELECT n, f FROM words WHERE word = ?");
    for (const word of new Set(splitWords(query))) {
      const rows = get.all(word) as { n: number; f: number }[];
      const weight = scale * Math.log(1 + (total - rows.length + 0.5) / (rows.length + 0.5));
      for (const { n, f } of rows) {
        const record = byNumber.get(n);
        if (!record) continue;
        const share = record.proj && here && record.proj !== here ? OTHER_PROJECT : 1;
        const score = (share * weight * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * record.len) / average));
        scores.set(record, (scores.get(record) ?? 0) + score);
      }
    }
    return [...scores].map(([record, score]) => ({ record, score })).sort((a, b) => b.score - a.score);
  }

  /** By the words and by the meaning of every query, each with the same weight. */
  find(queries: string[], meanings: Float32Array[], talks: Db | null, filter: RecordFilter): MemoryRecord[] {
    const allowed = new Map(this.all.filter((record) => matches(record, filter)).map((record) => [record.id, record]));
    const here = currentProject();
    const scores = new Map<MemoryRecord, number>();
    const add = (records: MemoryRecord[]): void =>
      records.slice(0, DEPTH).forEach((record, rank) => {
        scores.set(record, (scores.get(record) ?? 0) + 1 / (RANK_OFFSET + rank));
      });

    for (const query of queries) {
      add(this.score(query, here).map(({ record }) => record).filter((record) => allowed.has(record.id)));
    }
    if (talks && meanings.length > 0) {
      const nearest = talks.prepare(
        `SELECT r.id FROM vec_records v JOIN record_vectors r ON r.n = v.rowid
         WHERE v.embedding MATCH ? AND v.k = ${DEPTH}
           AND v.rowid IN (SELECT n FROM record_vectors WHERE id IN (SELECT value FROM json_each(?)))
         ORDER BY v.distance`
      );
      const ids = JSON.stringify([...allowed.keys()]);
      for (const meaning of meanings) {
        add((nearest.all(vectorBlob(meaning), ids) as { id: string }[]).map(({ id }) => allowed.get(id)!));
      }
    }
    const best = new Map<string, MemoryRecord>();
    for (const [record] of [...scores].sort((a, b) => b[1] - a[1])) {
      if (!best.has(recordKey(record))) best.set(recordKey(record), record);
    }
    return [...best.values()];
  }
}

function matches(record: MemoryRecord, { project, after, before }: RecordFilter): boolean {
  if (project) {
    const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const named = letters(record.proj ?? "").includes(letters(project));
    if (!record.proj || (!named && !(isAbsolute(project) && projectRoot(project) === record.proj))) return false;
  }
  if (after && !(record.date && record.date >= after.slice(0, 10))) return false;
  if (before && !(record.date && `${record.date}T00:00:00.000Z` < before)) return false;
  return true;
}

/** The same for copies of a note, e.g. in a worktree and in the main checkout. */
export function recordKey({ kind, id, proj, title, desc }: MemoryRecord): string {
  return kind === "note" ? JSON.stringify([proj, title, desc]) : id;
}

export function recordLine(record: MemoryRecord): string {
  const date = record.date ? ` (${record.date})` : "";
  if (record.kind === "fact") return `- ${record.desc}${date}`;
  return `- NOTE ${record.path}: ${`${record.desc} → ${record.text ?? ""}`.slice(0, LINE_LENGTH)}${date}`;
}

/**
 * Brings the vectors of the records up to date with memory.db. With `few`, as a
 * search does, it leaves the work to the next index run when many are missing.
 */
export async function syncRecordVectors(
  talks: Db,
  records: Records,
  getEmbedder: () => Promise<Embedder>,
  few = false,
): Promise<void> {
  const wanted = new Map(
    records.all.map(({ id, kind, desc, text }) => {
      const embedded = (kind === "note" ? `${desc}: ${text ?? ""}` : desc).slice(0, EMBEDDED_LENGTH);
      return [id, { id, text: embedded, hash: createHash("sha1").update(embedded).digest("hex") }];
    })
  );
  const stored = talks.prepare("SELECT n, id, hash FROM record_vectors").all() as { n: number; id: string; hash: string }[];
  const old = stored.filter(({ id, hash }) => wanted.get(id)?.hash !== hash);
  for (const { id, hash } of stored) if (wanted.get(id)?.hash === hash) wanted.delete(id);
  const missing = [...wanted.values()];

  const remove = (id: string): void => {
    talks.prepare("DELETE FROM vec_records WHERE rowid IN (SELECT n FROM record_vectors WHERE id = ?)").run(id);
    talks.prepare("DELETE FROM record_vectors WHERE id = ?").run(id);
  };
  if (old.length > 0) talks.transaction(() => old.forEach(({ id }) => remove(id)))();
  if (missing.length === 0 || (few && missing.length > SEVERAL)) return;

  const preset = getDbEmbeddingPreset(talks);
  const embedder = await getEmbedder();
  for (let i = 0; i < missing.length; i += SEVERAL) {
    const page = missing.slice(i, i + SEVERAL);
    const vectors = await embedder.embedBatch(page.map(({ text }) => preset.passagePrefix + text));
    talks.transaction(() =>
      page.forEach(({ id, hash }, j) => {
        remove(id); // another session may have been faster
        const { lastInsertRowid } = talks.prepare("INSERT INTO record_vectors (id, hash) VALUES (?, ?)").run(id, hash);
        talks.prepare("INSERT INTO vec_records (rowid, embedding) VALUES (?, ?)").run(BigInt(lastInsertRowid), vectorBlob(vectors[j]));
      })
    )();
  }
}
