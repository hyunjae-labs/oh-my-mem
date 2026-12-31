import * as sqliteVec from "sqlite-vec";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Db } from "./sqlite.js";
import { SCHEMA_SQL, TALK_WORDS_SQL, vecTableDimensions, vecTableSql } from "./schema.js";
import { CONFIG, getEmbeddingPreset, resolveRequestedEmbeddingModel } from "../config.js";
let db = null;
/** The database of this process, opened by the first call. */
export function getDb(dbPath) {
    return (db ??= openDb(dbPath));
}
/** Opens a talks.db, and makes what is not there yet. */
export function openDb(dbPath) {
    if (dbPath !== ":memory:") {
        mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    const opened = new Db(dbPath);
    try {
        sqliteVec.load(opened);
        whileLocked(() => opened.pragma("journal_mode = WAL"));
        opened.pragma("synchronous = NORMAL");
        opened.pragma("cache_size = -65536");
        opened.pragma("mmap_size = 268435456");
        opened.exec(SCHEMA_SQL);
        // Only creates vec_chunks for a new DB; an existing table keeps its dimension.
        opened.exec(vecTableSql("vec_chunks", getEmbeddingPreset(resolveRequestedEmbeddingModel()).dimensions));
        opened.exec(vecTableSql("vec_records", vecTableDimensions(opened, "vec_chunks")));
        opened.exec(TALK_WORDS_SQL);
    }
    catch (err) {
        opened.close();
        throw err;
    }
    return opened;
}
/** For the change to WAL, which fails at once, whatever the timeout, when several processes open a new file. */
function whileLocked(run) {
    const end = Date.now() + 5000;
    for (;;) {
        try {
            return run();
        }
        catch (err) {
            const busy = (err.errcode ?? 0) % 256 === 5; // SQLITE_BUSY
            if (!busy || Date.now() > end)
                throw err;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + Math.random() * 30); // sleeps
        }
    }
}
/**
 * The database for the tools, or null while conversations of lore wait to be
 * imported: creating an empty one would take the place of the import.
 */
export function openTalks() {
    return db ?? (importPending() ? null : getDb(CONFIG.dbPath));
}
export function importPending() {
    return !existsSync(CONFIG.dbPath) && existsSync(CONFIG.loreDb);
}
/** Used by CLI index subcommand for clean shutdown */
export function closeDb() {
    if (db) {
        db.close();
        db = null;
    }
}
