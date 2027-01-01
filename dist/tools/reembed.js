import { rmSync } from "node:fs";
import { getEmbeddingPreset, resolveRequestedEmbeddingModel } from "../config.js";
import { REEMBED_TABLE, vecTableDimensions, vecTableSql } from "../db/schema.js";
import { getMeta, setMeta, deleteMeta, META_EMBEDDING_MODEL, getDbEmbeddingPreset } from "../db/meta.js";
import { vectorBlob } from "../db/queries.js";
/** Meta key naming the model the staging table is being built for. */
export const META_REEMBED_TARGET = "reembed_target";
/** Meta key with the path of the backup made by a run that has not finished. */
export const META_REEMBED_BACKUP = "reembed_backup";
function timestamp(d = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function formatDuration(ms) {
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0)
        return `${h}h${String(m).padStart(2, "0")}m`;
    if (m > 0)
        return `${m}m${String(sec).padStart(2, "0")}s`;
    return `${sec}s`;
}
/**
 * Re-embed every row of `chunks` from `chunks.content` with another model.
 *
 * - Backs up the DB first (SQLite online backup, so WAL contents are included).
 *   The backup takes the place of the one of an interrupted run: the vectors are
 *   still the old ones, and conversations may have been indexed since.
 * - Writes vectors into a staging vec0 table, one transaction per page, so an
 *   interruption leaves the live `vec_chunks` untouched and search keeps working
 *   with the old model. Re-running with the same target resumes from the rows
 *   already in the staging table.
 * - Swaps the staging table in and records the new model in `meta` in a single
 *   transaction.
 *
 * Sessions and chunks are never deleted and JSONL files are never read.
 * The caller should hold the index lock so no indexing runs concurrently;
 * chunks added anyway are caught up before the swap.
 */
export async function reembed(db, opts) {
    const started = Date.now();
    const log = opts.log ?? ((line) => console.log(line));
    const pageSize = opts.pageSize ?? 256;
    const progressIntervalMs = opts.progressIntervalMs ?? 10_000;
    const target = getEmbeddingPreset(opts.model ?? resolveRequestedEmbeddingModel());
    // Only the name: the model may be one that this version does not know
    const previous = getMeta(db, META_EMBEDDING_MODEL) ?? getDbEmbeddingPreset(db, { warnOnMismatch: false }).name;
    // 1. Backup
    let backupPath = null;
    if (opts.dbPath && opts.dbPath !== ":memory:") {
        const backupPrefix = `${opts.dbPath}.bak-reembed-`;
        const unfinishedBackup = getMeta(db, META_REEMBED_BACKUP);
        backupPath = backupPrefix + timestamp();
        log(`reembed: backing up DB to ${backupPath}`);
        await db.backup(backupPath);
        setMeta(db, META_REEMBED_BACKUP, backupPath);
        if (unfinishedBackup?.startsWith(backupPrefix) && unfinishedBackup !== backupPath) {
            rmSync(unfinishedBackup, { force: true });
            log(`reembed: removed the backup of the interrupted run, ${unfinishedBackup}`);
        }
    }
    // 2. Staging table: resume if it was being built for the same model
    const stagingTarget = getMeta(db, META_REEMBED_TARGET);
    const stagingDimensions = vecTableDimensions(db, REEMBED_TABLE);
    const canResume = stagingTarget === target.name && stagingDimensions === target.dimensions;
    if (!canResume) {
        db.transaction(() => {
            db.exec(`DROP TABLE IF EXISTS ${REEMBED_TABLE}`);
            db.exec(vecTableSql(REEMBED_TABLE, target.dimensions));
            setMeta(db, META_REEMBED_TARGET, target.name);
        })();
    }
    const done = new Set(db.prepare(`SELECT rowid FROM ${REEMBED_TABLE}`).all().map((r) => Number(r.rowid)));
    const resumed = done.size;
    const total = db.prepare("SELECT COUNT(*) AS c FROM chunks").get().c;
    log(`reembed: ${previous} -> ${target.name} (${target.modelId}, ${target.dtype}, ${target.pooling} pooling, ` +
        `${target.dimensions}d, max ${target.maxTokens} tokens, batch ${target.batchSize})`);
    log(`reembed: ${total} chunks${resumed > 0 ? `, resuming with ${resumed} already embedded` : ""}`);
    const embedder = await (opts.getEmbedder ?? (await import("../embedder/index.js")).getEmbedder)(target);
    const insertVec = db.prepare(`INSERT INTO ${REEMBED_TABLE} (rowid, embedding) VALUES (?, ?)`);
    const pageStmt = db.prepare("SELECT id, content FROM chunks WHERE id > ? ORDER BY id LIMIT ?");
    let embeddedThisRun = 0;
    let lastLog = 0;
    const loopStart = Date.now();
    let lastLoggedCount = -1;
    const report = (force = false) => {
        const now = Date.now();
        const doneCount = done.size;
        if (doneCount === lastLoggedCount)
            return;
        if (!force && now - lastLog < progressIntervalMs)
            return;
        lastLog = now;
        lastLoggedCount = doneCount;
        const elapsed = now - loopStart;
        const rate = embeddedThisRun > 0 ? elapsed / embeddedThisRun : 0;
        const remaining = Math.max(total - doneCount, 0);
        const eta = rate > 0 ? formatDuration(remaining * rate) : "calculating...";
        const pct = total > 0 ? ((doneCount / total) * 100).toFixed(1) : "100.0";
        log(`reembed: ${doneCount}/${total} (${pct}%) elapsed ${formatDuration(elapsed)} ETA ${eta}`);
    };
    const embedRows = async (rows) => {
        for (let i = 0; i < rows.length; i += target.batchSize) {
            const batch = rows.slice(i, i + target.batchSize);
            const vectors = await embedder.embedBatch(batch.map((r) => target.passagePrefix + r.content));
            db.transaction(() => {
                batch.forEach((r, j) => {
                    const vec = vectors[j];
                    if (vec.length !== target.dimensions) {
                        throw new Error(`Embedding has ${vec.length} dimensions, expected ${target.dimensions}`);
                    }
                    insertVec.run(BigInt(r.id), vectorBlob(vec));
                    done.add(r.id);
                });
            })();
            embeddedThisRun += batch.length;
            report();
        }
    };
    // 3. Main pass over chunks, in id order
    let lastId = 0;
    for (;;) {
        const page = pageStmt.all(lastId, pageSize);
        if (page.length === 0)
            break;
        lastId = page[page.length - 1].id;
        const todo = page.filter((r) => !done.has(r.id));
        if (todo.length > 0)
            await embedRows(todo);
    }
    // 4. Swap. Catch up on chunks added meanwhile (if any), then swap atomically.
    const missingStmt = db.prepare(`SELECT c.id, c.content FROM chunks c WHERE c.id NOT IN (SELECT rowid FROM ${REEMBED_TABLE}) ORDER BY c.id`);
    for (let attempt = 0;; attempt++) {
        const missing = missingStmt.all();
        if (missing.length > 0) {
            if (attempt >= 5)
                throw new Error(`reembed: ${missing.length} chunks still missing after catch-up; re-run reembed`);
            log(`reembed: embedding ${missing.length} chunks added during the run`);
            await embedRows(missing);
            continue;
        }
        const swapped = db.transaction(() => {
            // Re-check inside the write transaction: nothing can be added from here on.
            if (missingStmt.all().length > 0)
                return false;
            // Drop vectors of chunks deleted during the run
            db.exec(`DELETE FROM ${REEMBED_TABLE} WHERE rowid NOT IN (SELECT id FROM chunks)`);
            db.exec("DROP TABLE IF EXISTS vec_chunks");
            db.exec(vecTableSql("vec_chunks", target.dimensions));
            db.exec(`INSERT INTO vec_chunks (rowid, embedding) SELECT rowid, embedding FROM ${REEMBED_TABLE}`);
            db.exec(`DROP TABLE ${REEMBED_TABLE}`);
            // Notes and facts are few: the next index run embeds them again
            db.exec("DROP TABLE IF EXISTS vec_records; DELETE FROM record_vectors");
            db.exec(vecTableSql("vec_records", target.dimensions));
            setMeta(db, META_EMBEDDING_MODEL, target.name);
            deleteMeta(db, META_REEMBED_TARGET);
            deleteMeta(db, META_REEMBED_BACKUP);
            return true;
        })();
        if (swapped)
            break;
    }
    report(true);
    const durationMs = Date.now() - started;
    log(`reembed: done — ${total} chunks now use ${target.name} (${embeddedThisRun} embedded this run) in ${formatDuration(durationMs)}`);
    return {
        model: target.name,
        previousModel: previous,
        total,
        embedded: embeddedThisRun,
        resumed,
        backupPath,
        durationMs,
    };
}
