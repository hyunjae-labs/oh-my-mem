import { existsSync, openSync, closeSync, readSync, unlinkSync, readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Db } from "../db/sqlite.js";
import { CONFIG, isModelCached, isModelDownloadAllowed, loadUserConfig, saveUserConfig } from "../config.js";
import {
  upsertProject,
  upsertSession,
  insertChunkWithVector,
  updateSessionMetadata,
  deleteSessionChunks,
  fillTalkWords,
} from "../db/queries.js";
import type { SessionRow } from "../db/queries.js";
import { parseLine, parseCodexLine } from "../indexer/parser.js";
import type { ParsedRecord } from "../indexer/parser.js";
import { groupIntoLogicalTurns, chunkTurns } from "../indexer/chunker.js";
import { getEmbedder } from "../embedder/index.js";
import type { Embedder } from "../embedder/index.js";
import type { EmbeddingPreset } from "../config.js";
import { getDb } from "../db/index.js";
import { getDbEmbeddingPreset } from "../db/meta.js";
import { Records, syncRecordVectors } from "../search/records.js";
import { importLore } from "./import-lore.js";
import { scanProjects, scanSessions, needsReindex, scanCodexProjectsAndSessions } from "../indexer/scanner.js";
import type { SessionInfo } from "../indexer/scanner.js";
import { scanAgyProjectsAndSessions, readAgyConversation, agyStepCount } from "../indexer/agy.js";

import { claudeDirName } from "../utils/path.js";
import { isStale } from "../utils/process.js";
import { toolResult } from "./helpers.js";

// ── Background indexing state ────────────────────────────────────────────────

export interface SkipReasons {
  no_parseable_content: number;
  empty_file: number;
  read_error: number;
  no_chunks_after_processing: number;
}

export interface IndexProgress {
  running: boolean;
  sessionsScanned: number;
  sessionsIndexed: number;
  sessionsSkipped: number;
  sessionsTotal: number;
  chunksCreated: number;
  currentProject: string;
  currentSessionChunks: number;  // chunks in current session being processed
  currentSessionTotal: number;   // total chunks to embed for current session
  startedAt: number;
  completedAt: number | null;
  error: string | null;
  skipReasons: SkipReasons;
}

const progress: IndexProgress = {
  running: false,
  sessionsScanned: 0,
  sessionsIndexed: 0,
  sessionsSkipped: 0,
  sessionsTotal: 0,
  chunksCreated: 0,
  currentProject: "",
  currentSessionChunks: 0,
  currentSessionTotal: 0,
  startedAt: 0,
  completedAt: null,
  error: null,
  skipReasons: { no_parseable_content: 0, empty_file: 0, read_error: 0, no_chunks_after_processing: 0 },
};

export function getIndexProgress(): IndexProgress {
  return { ...progress };
}

/** Wait for background indexing to complete (for testing only) */
export async function waitForIndexComplete(timeoutMs = 60000): Promise<void> {
  const start = Date.now();
  while (progress.running && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 100));
  }
}

// ── Advisory lock (PID-based) ────────────────────────────────────────────────

export function acquireLock(home: string): boolean {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const lockPath = join(home, "index.lock");
  if (isStale(lockPath)) {
    // Several processes can find the same stale lock. They take turns, so that none
    // removes the lock that another has just taken. SQLite holds the turn because
    // the system ends it with the process: it cannot become stale itself.
    const turn = new Db(join(home, "index.lock.takeover"));
    try {
      turn.exec("BEGIN EXCLUSIVE");
      if (isStale(lockPath)) unlinkSync(lockPath);
    } finally {
      turn.close();
    }
  }
  try {
    writeFileSync(lockPath, String(process.pid), { flag: "wx" });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

export function releaseLock(home: string): void {
  const lockPath = join(home, "index.lock");
  try {
    // Only remove our own lock: another process (e.g. a long `oh-my-mem reembed`)
    // may hold it while this one exits.
    if (readFileSync(lockPath, "utf-8").trim() !== String(process.pid)) return;
    unlinkSync(lockPath);
  } catch { /* ignore */ }
}

// Clean up lock on exit
process.on("exit", () => releaseLock(CONFIG.home));
process.on("SIGINT", () => { releaseLock(CONFIG.home); process.exit(130); });
process.on("SIGTERM", () => { releaseLock(CONFIG.home); process.exit(143); });

// ── JSONL reading ────────────────────────────────────────────────────────────

const READ_SIZE = 16 * 1024 * 1024;

/**
 * Parse the complete lines of a transcript from `offset` on. `nextOffset` is where
 * the last of them ends: a line that is still being written has no newline yet and
 * is left for the next run. Reads piece by piece, because a transcript can be
 * larger than the longest string Node can hold (512 MB).
 */
function readJsonl(
  filePath: string,
  offset: number,
  parse: (line: string) => ParsedRecord | null,
): { records: ParsedRecord[]; nextOffset: number } {
  const records: ParsedRecord[] = [];
  const buffer = Buffer.allocUnsafe(READ_SIZE);
  let unfinished = Buffer.alloc(0); // what follows the last newline so far
  const fd = openSync(filePath, "r");
  try {
    for (;;) {
      const length = readSync(fd, buffer, 0, READ_SIZE, offset + unfinished.length);
      if (length === 0) return { records, nextOffset: offset };
      const data = Buffer.concat([unfinished, buffer.subarray(0, length)]);
      const end = data.lastIndexOf("\n") + 1;
      for (const line of data.toString("utf-8", 0, end).split("\n")) {
        const record = line ? parse(line) : null;
        if (record) records.push(record);
      }
      offset += end;
      unfinished = data.subarray(end);
    }
  } finally {
    closeSync(fd);
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

let cancelRequested = false;

export interface IndexParams {
  mode?: "rebuild" | "cancel";
  project?: string;
  confirm_model_download?: boolean;
}

/** `db` is null while the conversations of lore wait to be imported: they are, before anything is indexed. */
export async function handleIndex(
  db: Db | null,
  params: IndexParams
): Promise<{ content: Array<{ type: string; text: string }> }> {

  // Cancel running indexing
  if (params.mode === "cancel") {
    if (!progress.running) {
      return toolResult({ status: "ok", message: "No indexing in progress." });
    }
    cancelRequested = true;
    return toolResult({ status: "ok", message: "Cancellation requested. Indexing will stop after current session completes." });
  }

  if (progress.running) {
    return toolResult({
      status: "already_running",
      ...getIndexProgress(),
      elapsed_ms: Date.now() - progress.startedAt,
      message: `Indexing in progress: ${progress.sessionsIndexed + progress.sessionsSkipped}/${progress.sessionsTotal} sessions. Use status to check progress. You can search meanwhile.`,
    });
  }

  const home = CONFIG.home;
  const projectsBaseDir = CONFIG.claudeProjectsDir;

  if (!acquireLock(home)) {
    return toolResult({
      status: "locked",
      message: "Another indexing process is running, e.g. the one that starts when a session ends. Try again when it has finished.",
    });
  }

  // Determine which projects to index (opt-out model):
  // - All projects are indexed by default unless excluded
  // - params.project → index that specific project (even if excluded)
  // - No params → index all non-excluded projects
  const allProjects = scanProjects(projectsBaseDir);
  let userConfig: ReturnType<typeof loadUserConfig>;
  try {
    // Before the settings are read: it can bring some
    if (!db) {
      if (!existsSync(CONFIG.dbPath)) await importLore();
      db = getDb(CONFIG.dbPath);
    }
    userConfig = loadUserConfig();
    if (params.confirm_model_download === true && userConfig.model_download !== true) {
      userConfig = { ...userConfig, model_download: true };
      saveUserConfig(userConfig);
    }
    const preset = getDbEmbeddingPreset(db, { warnOnMismatch: false });
    if (!isModelCached(preset) && !isModelDownloadAllowed()) {
      releaseLock(home);
      return toolResult({
        status: "confirmation_required",
        model: preset.modelId,
        approx_size_mb: 400,
        message:
          "Indexing requires a one-time ~400 MB embedding model download from Hugging Face. Ask the user for explicit confirmation first, then call index with confirm_model_download: true (or pass --confirm-model-download on the CLI).",
      });
    }
  } catch (err) {
    releaseLock(home);
    throw err;
  }
  const excludedSet = new Set(userConfig.excluded_projects);

  // Codex and agy conversations are grouped into virtual projects
  const codexProjectSessions = scanCodexProjectsAndSessions(CONFIG.codexSessionsDir);
  const agyProjectSessions = scanAgyProjectsAndSessions(CONFIG.agyDir);

  let projectsToIndex: typeof allProjects;
  // A Codex/agy virtual project explicitly requested with params.project
  let explicitVirtual: { project: typeof allProjects[0]; sessions: SessionInfo[] } | undefined;

  if (params.project) {
    const dirName = claudeDirName(params.project);
    const matches = (p: { dirName: string }) => p.dirName === dirName || p.dirName === params.project;
    const found = allProjects.find(matches);
    explicitVirtual = found
      ? undefined
      : [...codexProjectSessions, ...agyProjectSessions].find((vp) => matches(vp.project));
    if (!found && !explicitVirtual) {
      releaseLock(home);
      return toolResult({
        status: "not_found",
        message: `Project not found: ${params.project}`,
      });
    }
    // User explicitly asked for this project — index it even if excluded
    projectsToIndex = found ? [found] : [];
  } else {
    projectsToIndex = allProjects.filter((p) => !excludedSet.has(p.dirName));
  }

  let totalSessions = 0;
  const projectSessions: Array<{ project: typeof allProjects[0]; sessions: ReturnType<typeof scanSessions> }> = [];
  for (const project of projectsToIndex) {
    const sessions = scanSessions(project.dirPath);
    totalSessions += sessions.length;
    projectSessions.push({ project, sessions });
  }

  if (explicitVirtual) {
    totalSessions += explicitVirtual.sessions.length;
    projectSessions.push(explicitVirtual);
  }

  // Scan Codex sessions and add to pipeline (opt-out model applies)
  const codexToIndex = params.project
    ? []
    : codexProjectSessions.filter((cp) => !excludedSet.has(cp.project.dirName));
  for (const { project, sessions } of codexToIndex) {
    totalSessions += sessions.length;
    projectSessions.push({ project, sessions });
  }

  // Add Google Antigravity CLI (agy) conversations (opt-out model applies)
  const agyToIndex = params.project
    ? []
    : agyProjectSessions.filter((ap) => !excludedSet.has(ap.project.dirName));
  for (const { project, sessions } of agyToIndex) {
    totalSessions += sessions.length;
    projectSessions.push({ project, sessions });
  }

  // Reset progress
  cancelRequested = false;
  progress.running = true;
  progress.sessionsScanned = 0;
  progress.sessionsIndexed = 0;
  progress.sessionsSkipped = 0;
  progress.sessionsTotal = totalSessions;
  progress.chunksCreated = 0;
  progress.currentProject = "";
  progress.startedAt = Date.now();
  progress.completedAt = null;
  progress.error = null;
  progress.skipReasons = { no_parseable_content: 0, empty_file: 0, read_error: 0, no_chunks_after_processing: 0 };

  // Return immediately, run indexing in background
  runIndexInBackground(db, params, projectSessions, home).catch((err) => {
    progress.error = String(err);
    progress.running = false;
    releaseLock(home);
  });

  return toolResult({
    status: "started",
    sessions_found: totalSessions,
    projects_found: projectSessions.length,
    message: `Indexing started for ${totalSessions} sessions across ${projectSessions.length} projects. Use status to check progress. You can search while indexing proceeds.`,
  });
}

// ── Indexing one conversation ────────────────────────────────────────────────

function fileSize(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

type LoadModel = () => Promise<Embedder>;

/**
 * Bring one conversation up to date with its transcript.
 *
 * All of it is written in one transaction at the end. A run that fails or is
 * killed before that leaves the conversation as it was, and the next run tries it
 * again. Stored content only goes when newly read content takes its place.
 */
async function indexSession(
  db: Db,
  preset: EmbeddingPreset,
  loadModel: LoadModel,
  projectId: number,
  sessionInfo: SessionInfo,
  rebuild: boolean,
): Promise<void> {
  // Runs of lore 0.5.3 and earlier that stopped midway left rows without indexed_at:
  // those conversations count as new.
  const existing = db
    .prepare("SELECT * FROM sessions WHERE session_id = ? AND indexed_at IS NOT NULL")
    .get(sessionInfo.sessionId) as SessionRow | undefined;
  const existingOffset = existing?.indexed_offset ?? 0;

  // The transcript has another path than last time
  const moved = existing !== undefined && existing.jsonl_path !== sessionInfo.jsonlPath;
  if (moved) {
    // Two files with the same session id, e.g. in a copied folder: the longer one
    // is indexed, because it holds more of the conversation
    const otherSize = fileSize(existing.jsonl_path);
    if (otherSize !== null && otherSize >= sessionInfo.size) {
      progress.sessionsSkipped++;
      return;
    }
  }
  // Same size: the same file under a new name. Otherwise the stored offset may
  // belong to other content.
  const sameContent = !moved || sessionInfo.size === existing.jsonl_size;
  if (existing && sameContent && (moved || existing.project_id !== projectId)) {
    db.prepare("UPDATE sessions SET project_id = ?, jsonl_path = ? WHERE id = ?")
      .run(projectId, sessionInfo.jsonlPath, existing.id);
  }

  let strategy = rebuild || !sameContent
    ? "rebuild"
    : needsReindex(sessionInfo, existing?.jsonl_size ?? null, existing?.jsonl_mtime ?? null, existingOffset);

  if (strategy === "skip") {
    progress.sessionsSkipped++;
    return;
  }

  // agy conversations are SQLite files: the offset is a step index, not a byte
  // offset, and size/mtime also change when the file is only opened (WAL).
  // Compare step counts: unchanged → just record the new size/mtime; fewer
  // steps than indexed (e.g. `agy conversations compact`) → index again.
  const isAgy = sessionInfo.format === "agy";
  if (isAgy && strategy === "append" && existing) {
    const steps = agyStepCount(sessionInfo.jsonlPath);
    if (steps !== null && steps === existingOffset) {
      updateSessionMetadata(db, {
        session_id: existing.id,
        indexed_offset: existingOffset,
        indexed_at: existing.indexed_at ?? new Date().toISOString(),
        jsonl_size: sessionInfo.size,
        jsonl_mtime: sessionInfo.mtime,
      });
      progress.sessionsSkipped++;
      return;
    }
    if (steps !== null && steps < existingOffset) strategy = "rebuild";
  }

  // The row to append to; undefined when the whole transcript is read
  const appendTo = strategy === "append" ? existing : undefined;
  const readOffset = appendTo ? existingOffset : 0;

  let records: ParsedRecord[];
  let nextOffset: number;
  try {
    ({ records, nextOffset } = isAgy
      ? readAgyConversation(sessionInfo.jsonlPath, readOffset)
      : readJsonl(sessionInfo.jsonlPath, readOffset, sessionInfo.format === "codex" ? parseCodexLine : parseLine));
  } catch {
    progress.sessionsSkipped++;
    progress.skipReasons.read_error++;
    return;
  }

  // Extract metadata
  let intent: string | null = null;
  let branch: string | null = null;
  let model: string | null = null;
  let startedAt: string | null = null;
  let endedAt: string | null = null;

  for (const record of records) {
    if (record.timestamp) {
      if (!startedAt) startedAt = record.timestamp;
      endedAt = record.timestamp;
    }
    if (intent === null && record.type === "user" && !record.isToolResult && record.text) {
      intent = record.text.slice(0, 200);
    }
    if (branch === null && record.gitBranch) branch = record.gitBranch;
    if (model === null && record.model) model = record.model;
  }

  const turns = groupIntoLogicalTurns(records);
  // An appended segment that goes on with an answer (after the results of a tool
  // call, if it starts with some) continues the last indexed turn.
  const continues = records.find((record) => !record.isToolResult)?.type === "assistant";
  const indexedTurns = appendTo?.turn_count ?? 0;
  const firstTurn = continues && indexedTurns > 0 ? indexedTurns - 1 : indexedTurns;
  const chunks = chunkTurns(turns, Math.min(CONFIG.maxChunkTokens, preset.chunkTokens), CONFIG.shortTurnThreshold);

  progress.currentSessionChunks = 0;
  progress.currentSessionTotal = chunks.length;
  const embeddings = chunks.length === 0 ? [] : await (await loadModel()).embedBatch(
    chunks.map((chunk) => preset.passagePrefix + chunk.content),
    (done) => { progress.currentSessionChunks = done; },
  );

  const position = {
    indexed_offset: nextOffset,
    indexed_at: new Date().toISOString(),
    jsonl_size: sessionInfo.size,
    jsonl_mtime: sessionInfo.mtime,
  };
  db.transaction(() => {
    const sessionDbId = upsertSession(db, {
      project_id: projectId,
      session_id: sessionInfo.sessionId,
      jsonl_path: sessionInfo.jsonlPath,
      turn_count: existing?.turn_count, // upsert would reset it
    });

    // Nothing to store (e.g. only tool results): remember how far we read. Going
    // back without new content would store the same messages twice later.
    if (chunks.length === 0) {
      if (nextOffset >= existingOffset) updateSessionMetadata(db, { session_id: sessionDbId, ...position });
      return;
    }

    if (!appendTo) deleteSessionChunks(db, sessionDbId);
    const { firstIndex } = db
      .prepare("SELECT COALESCE(MAX(chunk_index) + 1, 0) AS firstIndex FROM chunks WHERE session_id = ?")
      .get(sessionDbId) as { firstIndex: number };
    chunks.forEach((chunk, i) => {
      insertChunkWithVector(db, {
        session_id: sessionDbId,
        chunk_index: firstIndex + i,
        role: chunk.role,
        content: chunk.content,
        timestamp: chunk.timestamp || null,
        turn_start: firstTurn + chunk.turnStart,
        turn_end: firstTurn + chunk.turnEnd,
        token_count: chunk.tokenCount,
        embedding: embeddings[i],
      });
    });

    updateSessionMetadata(db, {
      session_id: sessionDbId,
      ...position,
      turn_count: firstTurn + turns.length,
      // On append keep the session's original start and opening request
      started_at: appendTo?.started_at ?? startedAt,
      ended_at: endedAt,
      branch,
      model,
      intent: appendTo?.intent ?? intent,
    });
  })();

  if (chunks.length > 0) {
    progress.sessionsIndexed++;
    progress.chunksCreated += chunks.length;
  } else {
    progress.sessionsSkipped++;
    progress.skipReasons[
      nextOffset === readOffset ? "empty_file" : records.length === 0 ? "no_parseable_content" : "no_chunks_after_processing"
    ]++;
  }
}

/** Vectors of new notes and facts. memory.db belongs to the Python half: trouble with it does not stop the run. */
async function indexRecords(db: Db, loadModel: LoadModel): Promise<void> {
  const records = Records.open();
  if (!records) return;
  try {
    await syncRecordVectors(db, records, loadModel);
  } catch (err) {
    progress.error = `notes and facts: ${err instanceof Error ? err.message : err}`;
  } finally {
    records.close();
  }
}

// ── Background indexing ──────────────────────────────────────────────────────

async function runIndexInBackground(
  db: Db,
  params: IndexParams,
  projectSessions: Array<{ project: { dirName: string; dirPath: string; name: string }; sessions: SessionInfo[] }>,
  home: string,
): Promise<void> {
  try {
    // Always embed with the model this DB was built with; switching models
    // goes through `oh-my-mem reembed`.
    const preset = getDbEmbeddingPreset(db);
    await fillTalkWords(db);
    // Loaded by the first text that needs it: most runs find nothing new
    let model: Promise<Embedder> | undefined;
    let modelFailed = false;
    const loadModel: LoadModel = () =>
      (model ??= getEmbedder(preset).catch((err) => {
        modelFailed = true;
        throw err;
      }));
    await indexRecords(db, loadModel);

    for (const { project, sessions } of projectSessions) {
      progress.currentProject = project.name;

      const projectId = upsertProject(db, {
        dir_name: project.dirName,
        path: project.dirPath,
        name: project.name,
      });

      for (const sessionInfo of sessions) {
        // Check for cancellation between sessions
        if (cancelRequested) {
          progress.error = "Cancelled by user";
          return;
        }
        progress.sessionsScanned++;

        try {
          await indexSession(db, preset, loadModel, projectId, sessionInfo, params.mode === "rebuild");
        } catch (err) {
          if (modelFailed) throw err; // no other conversation can be embedded either
          // One conversation that fails must not keep the others out of the index
          progress.sessionsSkipped++;
          progress.error = `${sessionInfo.sessionId}: ${err instanceof Error ? err.message : err}`;
        }
      }
    }
  } finally {
    progress.running = false;
    progress.completedAt = Date.now();
    releaseLock(home);
  }
}
