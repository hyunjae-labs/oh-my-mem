import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openDb } from "../../src/db/index.js";
import { Db } from "../../src/db/sqlite.js";
import { holdExclusive } from "./helpers/other-process.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "omm-sqlite-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("every connection waits for other processes", () => {
  const db = new Db(":memory:");
  expect(db.pragma("busy_timeout")).toEqual([{ timeout: 5000 }]);
  db.close();
});

it("a statement may leave a row id behind that is no safe number, as deletes from FTS5 do", () => {
  const db = new Db(":memory:");
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
  expect(db.prepare("INSERT INTO t VALUES (?)").run(2n ** 53n + 2n).changes).toBe(1);
  const insert = db.prepare("INSERT INTO t VALUES (?) RETURNING id");
  expect(insert.run(7)).toEqual({ changes: 1, lastInsertRowid: 7 });
  expect(insert.get(8)).toEqual({ id: 8 }); // still a number
  db.close();
});

describe("a transaction", () => {
  it("keeps other writers out from its first read on", () => {
    const [one, two] = [openDb(join(dir, "a.db")), openDb(join(dir, "a.db"))];
    two.pragma("busy_timeout = 0");
    const add = (db: Db) => db.exec("INSERT INTO meta VALUES (hex(randomblob(4)), 'x')");
    one.transaction(() => {
      one.prepare("SELECT COUNT(*) FROM meta").get();
      expect(() => add(two)).toThrow(/locked/);
      add(one);
    })();
    add(two);
    expect(one.prepare("SELECT COUNT(*) AS n FROM meta").get()).toEqual({ n: 2 });
    one.close();
    two.close();
  });

  it("is undone after an error, on every version of Node, and so is an inner one alone", () => {
    const db = new Db(":memory:");
    // Node 23 has no isTransaction
    const raw = new Proxy(db.raw, {
      get: (target, name) => {
        const value = name === "isTransaction" ? undefined : Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    Object.defineProperty(db, "raw", { value: raw });
    db.exec("CREATE TABLE t (n)");
    const insert = (n: number, fail = false) => db.transaction(() => {
      db.exec(`INSERT INTO t VALUES (${n})`);
      if (fail) throw new Error("no");
    })();
    expect(() => insert(1, true)).toThrow("no");
    db.transaction(() => {
      insert(2);
      expect(() => insert(3, true)).toThrow("no");
    })();
    expect(db.prepare("SELECT n FROM t").all()).toEqual([{ n: 2 }]);
    // Already ended by SQLite: the first error is the one that is told
    expect(() => db.transaction(() => { db.exec("ROLLBACK"); throw new Error("disk full"); })()).toThrow("disk full");
    db.close();
  });
});

describe("a new talks.db", () => {
  it("is opened while another process holds it for a moment", async () => {
    const holder = await holdExclusive(join(dir, "a.db"), 500);
    const db = openDb(join(dir, "a.db"));
    expect(db.pragma("journal_mode")).toEqual([{ journal_mode: "wal" }]);
    db.close();
    await holder.ended;
  });

  it("can be opened by several processes at once", async () => {
    const module = pathToFileURL(join(import.meta.dirname, "..", "..", "dist", "db", "index.js")).href;
    const start = Date.now() + 700;
    for (let round = 0; round < 2; round++) {
      const errors = await Promise.all(Array.from({ length: 4 }, () => new Promise<string>((resolve) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", `
          const { openDb } = await import(${JSON.stringify(module)});
          while (Date.now() < ${start + round * 1500}) {}
          openDb(${JSON.stringify(join(dir, `new${round}.db`))}).close();
        `], { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (data) => (stderr += data));
        child.on("close", () => resolve(stderr));
      })));
      expect(errors).toEqual(["", "", "", ""]);
    }
  }, 20_000);
});
