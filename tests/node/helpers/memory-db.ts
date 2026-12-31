import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Db } from "../../../src/db/sqlite.js";
import { splitWords } from "../../../src/search/words.js";

export interface TestRecord {
  id: string;
  kind?: "note" | "fact";
  path?: string;
  title?: string;
  desc: string;
  text?: string;
  date?: string;
  proj?: string;
}

/** A memory.db as docs/DATA.md describes it; the words of `desc` weigh 3, those of `text` 1. */
export function writeMemoryDb(path: string, records: TestRecord[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Db(path);
  db.exec(`
    DROP TABLE IF EXISTS records; DROP TABLE IF EXISTS words;
    CREATE TABLE records (
      n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, path TEXT, title TEXT, desc TEXT NOT NULL,
      text TEXT, say TEXT, date TEXT, proj TEXT, src TEXT, hash TEXT, len INTEGER NOT NULL);
    CREATE TABLE words (word TEXT, n INTEGER, f INTEGER, PRIMARY KEY (word, n)) WITHOUT ROWID;`);
  records.forEach((record, i) => {
    const counts = new Map<string, number>();
    for (const word of splitWords(record.desc)) counts.set(word, (counts.get(word) ?? 0) + 3);
    for (const word of splitWords(record.text ?? "")) counts.set(word, (counts.get(word) ?? 0) + 1);
    const len = [...counts.values()].reduce((sum, f) => sum + f, 0);
    db.prepare("INSERT INTO records (n, id, kind, path, title, desc, text, date, proj, len) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      i + 1, record.id, record.kind ?? "fact", record.path ?? null, record.title ?? null, record.desc, record.text ?? null, record.date ?? null, record.proj ?? "", len);
    for (const [word, f] of counts) db.prepare("INSERT INTO words VALUES (?, ?, ?)").run(word, i + 1, f);
  });
  db.close();
}
