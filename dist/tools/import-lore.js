import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as sqliteVec from "sqlite-vec";
import { CONFIG, loadUserConfig, saveUserConfig } from "../config.js";
import { Db } from "../db/sqlite.js";
export function countTalks(db) {
    const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    return { sessions: count("sessions"), chunks: count("chunks"), vectors: count("vec_chunks") };
}
/** What SQLite keeps beside a database and reads again when it opens it. */
const BESIDE = ["-wal", "-shm", "-journal"];
/**
 * Makes talks.db from the database of lore, with the same ids, and takes over
 * the settings that are only in lore. The caller holds the index lock, and the
 * next index run builds the word index.
 *
 * Nothing in lore's folder is changed. talks.db appears under its name only when it
 * is whole, so a run that is ended midway is simply done again.
 */
export async function importLore(source = CONFIG.loreDb) {
    const target = CONFIG.dbPath;
    if (existsSync(target))
        throw new Error(alreadyThere(target));
    if (!existsSync(source))
        throw new Error(`There is no database at ${source}`);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    moveLeftovers(target); // before the long part, as it can refuse
    importSettings(join(dirname(source), "config.json"));
    const unfinished = `${basename(target)}.import`;
    const temp = join(dirname(target), unfinished);
    const clear = () => {
        for (const name of readdirSync(dirname(target)))
            if (name.startsWith(unfinished))
                rmSync(join(dirname(target), name));
    };
    clear();
    try {
        const lore = new Db(source, { readOnly: true });
        try {
            await lore.backup(temp);
        }
        finally {
            lore.close();
        }
        const copy = new Db(temp);
        let counts;
        try {
            sqliteVec.load(copy);
            copy.exec(`
        DROP TRIGGER IF EXISTS chunks_ai;
        DROP TRIGGER IF EXISTS chunks_ad;
        DROP TRIGGER IF EXISTS chunks_au;
        DROP TABLE IF EXISTS chunks_fts;
      `);
            counts = countTalks(copy);
            copy.pragma("wal_checkpoint(TRUNCATE)");
        }
        finally {
            copy.close();
        }
        moveLeftovers(target);
        place(temp, target);
        verify(target, counts);
        return counts;
    }
    finally {
        clear();
    }
}
function alreadyThere(target) {
    return `${target} is there already. To import from lore, close the sessions that use it and move ${target}, ${target}-wal and ${target}-shm away together.`;
}
/**
 * When only talks.db was deleted or moved away, SQLite would write what is left of it
 * into the new one. A process that still has it open would later delete the files of
 * the new one, so then nothing is done.
 */
function moveLeftovers(target) {
    const left = BESIDE.map((end) => target + end).filter((path) => existsSync(path));
    if (left.length === 0)
        return;
    const refusal = `${left.join(" and ")} belong to an earlier ${target} that may still be in use. ` +
        `Close the other Claude Code sessions and try again, or move ${target}, ${target}-wal and ${target}-shm away together.`;
    if (areOpen(left))
        throw new Error(refusal);
    const aside = `${target}.old-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
    for (const path of left) {
        try {
            renameSync(path, aside + path.slice(target.length));
        }
        catch (err) {
            throw new Error(`${refusal} (${err instanceof Error ? err.message : err})`); // Windows: they are open
        }
    }
}
/** Whether a process has one of the files open. Also true when that cannot be found out. */
function areOpen(paths) {
    if (process.platform === "win32")
        return false; // there an open file cannot be renamed
    try {
        execFileSync("lsof", ["-t", "--", ...paths], { stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
        return true;
    }
    catch (err) {
        // It ends with 1 when it lists nothing, or not all of the files
        const { status, stdout } = err;
        if (status === 1)
            return String(stdout).trim() !== "";
    }
    try {
        const real = paths.map((path) => realpathSync(path));
        return readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).some((pid) => {
            try {
                return readdirSync(`/proc/${pid}/fd`).some((fd) => {
                    try {
                        return real.includes(readlinkSync(`/proc/${pid}/fd/${fd}`));
                    }
                    catch {
                        return false; // closed meanwhile
                    }
                });
            }
            catch {
                return false; // ended, or of another user
            }
        });
    }
    catch {
        return true;
    }
}
/** Gives the finished copy its name, but never in the place of another database. */
function place(temp, target) {
    try {
        linkSync(temp, target); // unlike a rename, fails when the target is there
    }
    catch (err) {
        if (existsSync(target))
            throw new Error(alreadyThere(target));
        renameSync(temp, target); // a disk without hard links
    }
}
/** Opens the database under its name, as every later run does, and removes it when it does not hold what was copied. */
function verify(target, expected) {
    let found;
    try {
        const db = new Db(target);
        try {
            sqliteVec.load(db);
            found = JSON.stringify(countTalks(db));
        }
        finally {
            db.close();
        }
    }
    catch (err) {
        found = err instanceof Error ? err.message : String(err);
    }
    if (found === JSON.stringify(expected))
        return;
    for (const end of ["", ...BESIDE])
        rmSync(target + end, { force: true });
    throw new Error(`The copy of lore's database was not whole and is removed: ${found} instead of ${JSON.stringify(expected)}. Try again.`);
}
/** Projects that either of the two leaves out stay left out. */
function importSettings(path) {
    if (!existsSync(path))
        return;
    let lore;
    try {
        lore = JSON.parse(readFileSync(path, "utf-8"));
        if (!Array.isArray(lore.excluded_projects ?? []))
            throw new Error("excluded_projects is not a list");
    }
    catch (err) {
        // Not ignored: the projects that lore leaves out would be indexed
        throw new Error(`Cannot read ${path}: ${err instanceof Error ? err.message : err}. Correct the file and try again.`);
    }
    const own = loadUserConfig();
    const embedding_model = own.embedding_model ?? lore.embedding_model;
    saveUserConfig({
        ...own,
        excluded_projects: [...new Set([...own.excluded_projects, ...(lore.excluded_projects ?? [])])],
        ...(embedding_model && { embedding_model }),
    });
}
