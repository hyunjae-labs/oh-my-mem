import type { Db } from "./sqlite.js";
import {
  getEmbeddingPreset,
  isEmbeddingPreset,
  resolveRequestedEmbeddingModel,
  LEGACY_EMBEDDING_MODEL,
  type EmbeddingPreset,
} from "../config.js";

export const META_EMBEDDING_MODEL = "embedding_model";

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, value);
}

export function deleteMeta(db: Db, key: string): void {
  db.prepare("DELETE FROM meta WHERE key = ?").run(key);
}

const warnedMismatch = new Set<string>();

/**
 * The embedding preset this DB's vectors were built with. Search and
 * incremental indexing must use it, whatever the config asks for.
 *
 * - meta key present → that model
 * - no key, DB already has chunks → built by lore <= 0.3.x → e5-small
 * - no key, empty DB → a new install: adopt the requested model
 *
 * The answer is written back to the meta table. If the requested model differs
 * from the DB's model, a one-time hint to run `oh-my-mem reembed` goes to stderr.
 */
export function getDbEmbeddingPreset(
  db: Db,
  opts: { warnOnMismatch?: boolean } = {}
): EmbeddingPreset {
  const requested = resolveRequestedEmbeddingModel();
  let stored = getMeta(db, META_EMBEDDING_MODEL);

  if (stored === null) {
    const hasChunks = db.prepare("SELECT 1 FROM chunks LIMIT 1").get() !== undefined;
    stored = hasChunks ? LEGACY_EMBEDDING_MODEL : requested;
    setMeta(db, META_EMBEDDING_MODEL, stored);
  }

  if (!isEmbeddingPreset(stored)) {
    throw new Error(
      `This database was built with unknown embedding model "${stored}". ` +
      `Update oh-my-mem, or run \`oh-my-mem reembed --model ${requested}\`.`
    );
  }

  if (stored !== requested && opts.warnOnMismatch !== false) {
    const key = `${stored}->${requested}`;
    if (!warnedMismatch.has(key)) {
      warnedMismatch.add(key);
      console.error(
        `[oh-my-mem] Embedding model "${requested}" is configured, but this DB was built with "${stored}". ` +
        `Still using "${stored}". To switch, run: oh-my-mem reembed --model ${requested}`
      );
    }
  }

  return getEmbeddingPreset(stored);
}
