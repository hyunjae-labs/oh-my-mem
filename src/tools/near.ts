import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { CONFIG, DEFAULT_EMBEDDING_MODEL, type EmbeddingPreset } from "../config.js";
import { getDbEmbeddingPreset } from "../db/meta.js";
import { vectorBlob } from "../db/queries.js";
import { Db } from "../db/sqlite.js";
import { getEmbedder, type Embedder } from "../embedder/index.js";

/** What a hook asks: a message is compared with every note and fact, a step of work with the steps noted for each note. */
export interface NearRequest {
  kind: "message" | "step";
  text: string;
}

const IDLE_MS = 10 * 60_000;

/** The preset of the database, or null when hooks cannot use it: the limits in hooks/ are made for the default model, and a hook never waits for a download. */
function readyPreset(db: Db): EmbeddingPreset | null {
  const preset = getDbEmbeddingPreset(db, { warnOnMismatch: false });
  return preset.name === DEFAULT_EMBEDDING_MODEL && existsSync(join(CONFIG.modelsDir, preset.modelId)) ? preset : null;
}

/** How close each note and fact is to a message in meaning: {"<id>": cosine}. A record without a vector yet is left out. */
export async function near(db: Db | null, message: string): Promise<Record<string, number>> {
  const preset = db && message.trim() ? readyPreset(db) : null;
  if (!db || !preset) return {};
  return nearRecords(db, await (await getEmbedder(preset)).embed(preset.queryPrefix + message));
}

function nearRecords(db: Db, vector: Float32Array): Record<string, number> {
  const rows = db.prepare(
    `SELECT r.id AS id, vec_distance_cosine(v.embedding, ?) AS distance
     FROM vec_records v JOIN record_vectors r ON r.n = v.rowid`
  ).all(vectorBlob(vector)) as { id: string; distance: number }[];
  return Object.fromEntries(rows.map(({ id, distance }) => [id, Number((1 - distance).toFixed(4))]));
}

/** The steps of work that Python noted for each note (`cues` of memory.db). */
function readSteps(): Map<string, string[]> {
  const steps = new Map<string, string[]>();
  if (!existsSync(CONFIG.memoryDb)) return steps;
  const memory = new Db(CONFIG.memoryDb, { readOnly: true });
  try {
    memory.pragma("busy_timeout = 1000");
    const rows = memory.prepare("SELECT r.id AS id, c.data AS data FROM records r JOIN cues c ON c.hash = substr(r.hash, 1, 16) WHERE r.kind = 'note'").all() as { id: string; data: string }[];
    for (const { id, data } of rows) {
      const found = (JSON.parse(data) as { steps?: string[] }).steps ?? [];
      if (found.length > 0) steps.set(id, found);
    }
  } finally {
    memory.close();
  }
  return steps;
}

/** Brings the vectors of those steps up to date in talks.db, and returns them by note. */
export async function syncStepVectors(db: Db, embedder: () => Promise<Embedder>): Promise<Map<string, Float32Array>> {
  db.exec("CREATE TABLE IF NOT EXISTS step_vectors (id TEXT PRIMARY KEY, hash TEXT NOT NULL, vectors BLOB NOT NULL)");
  const steps = readSteps();
  const kept = new Map<string, Float32Array>();
  for (const { id, hash, vectors } of db.prepare("SELECT id, hash, vectors FROM step_vectors").all() as { id: string; hash: string; vectors: Uint8Array }[]) {
    if (steps.has(id) && hash === hashOf(steps.get(id)!)) kept.set(id, new Float32Array(new Uint8Array(vectors).buffer));
    else db.prepare("DELETE FROM step_vectors WHERE id = ?").run(id);
  }
  for (const [id, texts] of steps) {
    if (kept.has(id)) continue;
    const { preset, embedBatch } = await embedder();
    const vectors = await embedBatch(texts.map((text) => preset.passagePrefix + text));
    const all = new Float32Array(vectors.length * preset.dimensions);
    vectors.forEach((vector, i) => all.set(vector, i * preset.dimensions));
    db.prepare("INSERT OR REPLACE INTO step_vectors (id, hash, vectors) VALUES (?, ?, ?)").run(id, hashOf(texts), new Uint8Array(all.buffer));
    kept.set(id, all);
  }
  return kept;
}

const hashOf = (texts: string[]): string => createHash("sha1").update(JSON.stringify(texts)).digest("hex");

/** For each note, how close a step of work is to the closest of its steps. */
export function nearSteps(vector: Float32Array, steps: Map<string, Float32Array>): Record<string, number> {
  const size = vector.length;
  const out: Record<string, number> = {};
  for (const [id, all] of steps) {
    let best = -1;
    for (let at = 0; at < all.length; at += size) {
      let sum = 0;
      for (let i = 0; i < size; i++) sum += all[at + i] * vector[i];
      if (sum > best) best = sum;
    }
    out[id] = Number(best.toFixed(4));
  }
  return out;
}

/** Where the hooks reach the process below. */
export function socketPath(): string {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\oh-my-mem-${createHash("sha1").update(CONFIG.home).digest("hex").slice(0, 12)}`
    : join(CONFIG.home, "near.sock");
}

/**
 * Keeps the model loaded while somebody works, and answers the hooks: one line of
 * JSON in (NearRequest), one out. Ends after ten quiet minutes, as the model takes
 * 1 to 2 GB. A second one finds the socket in use and ends at once.
 */
export async function serveNear(db: Db | null, idleMs = IDLE_MS, end: () => void = () => process.kill(process.pid, "SIGKILL")): Promise<void> {
  const preset = db && readyPreset(db);
  if (!db || !preset) return;
  const path = socketPath();
  if (await answers(path)) return;
  if (process.platform !== "win32") rmSync(path, { force: true });
  const embedder = await getEmbedder(preset);
  let steps = await syncStepVectors(db, async () => embedder);
  let seen = Date.now();
  let timer = setTimeout(end, idleMs);
  const server = createServer((socket) => {
    let text = "";
    socket.setEncoding("utf-8").on("error", () => {}).on("data", (part) => {
      text += part;
      if (!text.endsWith("\n")) return;
      clearTimeout(timer);
      timer = setTimeout(end, idleMs);
      void answer(text).catch(() => ({})).then((found) => socket.end(JSON.stringify(found)));
    });
  });
  const answer = async (line: string): Promise<Record<string, number>> => {
    const { kind, text } = JSON.parse(line) as NearRequest;
    const vector = await embedder.embed(preset.queryPrefix + text);
    if (kind === "message") return nearRecords(db, vector);
    if (Date.now() - seen > 60_000) {
      seen = Date.now();
      steps = await syncStepVectors(db, async () => embedder);
    }
    return nearSteps(vector, steps);
  };
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
}

/** Whether somebody listens on a socket. */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => { socket.destroy(); resolve(true); }).once("error", () => resolve(false));
  });
}
