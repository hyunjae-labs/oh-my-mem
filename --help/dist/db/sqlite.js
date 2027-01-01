// node:sqlite says on every start that it is experimental. Only that warning is
// dropped, and it must be in place before the module is loaded.
const emitWarning = process.emitWarning;
process.emitWarning = ((warning, ...rest) => {
    if (/SQLite is an experimental feature/.test(String(warning)))
        return;
    emitWarning.call(process, warning, ...rest);
});
const sqlite = process.getBuiltinModule("node:sqlite");
/** The few things of a SQLite connection that the code uses, over node:sqlite. */
export class Db {
    raw;
    depth = 0;
    constructor(path, options = {}) {
        this.raw = new sqlite.DatabaseSync(path, { readOnly: options.readOnly ?? false, allowExtension: true });
        this.raw.exec("PRAGMA busy_timeout = 5000"); // on its own it does not wait for other processes at all
    }
    loadExtension(path) {
        this.raw.loadExtension(path);
    }
    prepare(sql) {
        const statement = this.raw.prepare(sql);
        const run = statement.run.bind(statement);
        // A delete from an FTS5 table leaves the id of a row of its own behind, which is above 2^53.
        // node:sqlite throws when it has to return that as a number, though the delete was done.
        statement.run = ((...params) => {
            statement.setReadBigInts(true);
            try {
                const { changes, lastInsertRowid } = run(...params);
                return { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) };
            }
            finally {
                statement.setReadBigInts(false);
            }
        });
        return statement;
    }
    exec(sql) {
        this.raw.exec(sql);
    }
    pragma(text) {
        return this.prepare(`PRAGMA ${text}`).all();
    }
    /**
     * `fn` as one transaction; inside another one it becomes a savepoint of it. It takes
     * the write lock first: one that reads and then writes would fail, without any wait,
     * when another process has written in between.
     */
    transaction(fn) {
        return (...args) => {
            const name = `s${this.depth}`;
            const nested = this.depth > 0;
            this.exec(nested ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
            this.depth++;
            try {
                const result = fn(...args);
                this.exec(nested ? `RELEASE ${name}` : "COMMIT");
                return result;
            }
            catch (err) {
                try {
                    this.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
                }
                catch { /* SQLite has already ended it after some errors, e.g. a full disk */ }
                throw err;
            }
            finally {
                this.depth--;
            }
        };
    }
    /** A consistent copy, also while other processes write. In one step: they would make smaller ones start again. */
    async backup(path) {
        await sqlite.backup(this.raw, path, { rate: 0x7fffffff });
    }
    close() {
        this.raw.close();
    }
}
