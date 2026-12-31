import type { DatabaseSync, StatementSync } from "node:sqlite";

// node:sqlite says on every start that it is experimental. Only that warning is
// dropped, and it must be in place before the module is loaded.
const emitWarning = process.emitWarning;
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (/SQLite is an experimental feature/.test(String(warning))) return;
  (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
}) as typeof process.emitWarning;

const sqlite = process.getBuiltinModule("node:sqlite");

export interface Statement {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run(...params: any[]): { changes: number; lastInsertRowid: number };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(...params: any[]): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  all(...params: any[]): unknown[];
}

/** The few things of a SQLite connection that the code uses, over node:sqlite. */
export class Db {
  readonly raw: DatabaseSync;
  private depth = 0;

  constructor(path: string | URL, options: { readOnly?: boolean } = {}) {
    this.raw = new sqlite.DatabaseSync(path, { readOnly: options.readOnly ?? false, allowExtension: true });
    this.raw.exec("PRAGMA busy_timeout = 5000"); // on its own it does not wait for other processes at all
  }

  loadExtension(path: string): void {
    this.raw.loadExtension(path);
  }

  prepare(sql: string): Statement {
    const statement: StatementSync = this.raw.prepare(sql);
    const run = statement.run.bind(statement);
    // A delete from an FTS5 table leaves the id of a row of its own behind, which is above 2^53.
    // node:sqlite throws when it has to return that as a number, though the delete was done.
    statement.run = ((...params: Parameters<StatementSync["run"]>) => {
      statement.setReadBigInts(true);
      try {
        const { changes, lastInsertRowid } = run(...params);
        return { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) };
      } finally {
        statement.setReadBigInts(false);
      }
    }) as StatementSync["run"];
    return statement as unknown as Statement;
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  pragma(text: string): unknown[] {
    return this.prepare(`PRAGMA ${text}`).all();
  }

  /**
   * `fn` as one transaction; inside another one it becomes a savepoint of it. It takes
   * the write lock first: one that reads and then writes would fail, without any wait,
   * when another process has written in between.
   */
  transaction<A extends unknown[], T>(fn: (...args: A) => T): (...args: A) => T {
    return (...args) => {
      const name = `s${this.depth}`;
      const nested = this.depth > 0;
      this.exec(nested ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
      this.depth++;
      try {
        const result = fn(...args);
        this.exec(nested ? `RELEASE ${name}` : "COMMIT");
        return result;
      } catch (err) {
        try {
          this.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
        } catch { /* SQLite has already ended it after some errors, e.g. a full disk */ }
        throw err;
      } finally {
        this.depth--;
      }
    };
  }

  /** A consistent copy, also while other processes write. In one step: they would make smaller ones start again. */
  async backup(path: string): Promise<void> {
    await sqlite.backup(this.raw, path, { rate: 0x7fffffff });
  }

  close(): void {
    this.raw.close();
  }
}
