import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sqliteVec from "sqlite-vec";
import { CONFIG, loadUserConfig } from "../../src/config.js";
import { closeDb, getDb, openDb, openTalks } from "../../src/db/index.js";
import { insertChunkWithVector, upsertProject, upsertSession } from "../../src/db/queries.js";
import { SCHEMA_SQL, TALK_WORDS_SQL, vecTableSql } from "../../src/db/schema.js";
import { Db } from "../../src/db/sqlite.js";
import { TalkSearch } from "../../src/search/talks.js";
import { countTalks, importLore } from "../../src/tools/import-lore.js";
import { getIndexProgress, handleIndex, waitForIndexComplete } from "../../src/tools/index-tool.js";
import { searchPast } from "../../src/tools/search-past.js";

vi.mock("../../src/embedder/index.js", () => ({
  getEmbedder: async (preset: unknown) => ({
    preset, embedBatch: async (texts: string[]) => texts.map(() => new Float32Array(384).fill(0.1)),
  }),
}));

const afterLink = vi.hoisted(() => ({ run: () => {} }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, linkSync: (...args: Parameters<typeof fs.linkSync>) => { fs.linkSync(...args); afterLink.run(); } };
});

let root: string;
let lore: Db;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omm-import-"));
  vi.stubEnv("OMM_HOME", join(root, "new"));
  vi.stubEnv("LORE_DB", join(root, "lore", "lore.db"));
  vi.stubEnv("CLAUDE_PROJECTS_DIR", join(root, "projects"));
  vi.stubEnv("CODEX_SESSIONS_DIR", join(root, "none"));
  vi.stubEnv("AGY_DIR", join(root, "none"));
  vi.stubEnv("OMM_MODEL_DOWNLOAD", "1");
  mkdirSync(join(root, "lore"));
  writeFileSync(join(root, "lore", "config.json"), JSON.stringify({ indexed_projects: ["-old"], excluded_projects: ["-w-secret"], embedding_model: "e5-small" }));
  lore = loreDb(join(root, "lore", "lore.db"));
});

afterEach(() => {
  closeDb();
  lore.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** A database of lore 0.5, still open, with its newest rows in the WAL. */
function loreDb(path: string): Db {
  const db = new Db(path);
  sqliteVec.load(db);
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA_SQL + vecTableSql("vec_chunks", 384) + ";" + TALK_WORDS_SQL);
  const project_id = upsertProject(db, { dir_name: "-w-app", path: "/w/app", name: "/w/app" });
  for (const session_id of ["a", "b"]) {
    const session = upsertSession(db, { project_id, session_id, jsonl_path: `/gone/${session_id}.jsonl` });
    for (let i = 0; i < 3; i++) {
      insertChunkWithVector(db, { session_id: session, chunk_index: i, role: "turn", content: `redis ${session_id}${i}`, embedding: new Float32Array(384).fill(0.1) });
    }
  }
  db.exec("DELETE FROM chunks WHERE id = 2; DELETE FROM vec_chunks WHERE rowid = 2"); // a gap in the ids
  db.exec(`
    DROP TABLE talk_words; DROP TABLE record_vectors;
    CREATE VIRTUAL TABLE chunks_fts USING fts5(content, content=chunks, content_rowid=id);
    INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild');
    CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN INSERT INTO chunks_fts(rowid, content) VALUES (new.id, new.content); END;
    CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN INSERT INTO chunks_fts(chunks_fts, rowid, content) VALUES ('delete', old.id, old.content); END;
    CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN INSERT INTO chunks_fts(chunks_fts, rowid, content) VALUES ('delete', old.id, old.content); END;
    INSERT INTO meta VALUES ('embedding_model', 'granite-97m-r2');`);
  return db;
}

const hash = () =>
  ["lore.db", "lore.db-wal", "config.json"].map((name) => createHash("sha256").update(readFileSync(join(root, "lore", name))).digest("hex"));

/** An index run as the server and the CLI start it. */
async function index(): Promise<void> {
  await handleIndex(openTalks(), {});
  await waitForIndexComplete();
}

it("the first index run takes over what lore has, and changes nothing there", async () => {
  mkdirSync(join(root, "projects", "-w-secret"), { recursive: true });
  writeFileSync(join(root, "projects", "-w-secret", "s.jsonl"),
    JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "redis password" } }) + "\n");
  const before = hash();

  expect(openTalks()).toBeNull();
  expect(await searchPast(null, { queries: ["redis"] })).toContain("None are indexed yet");
  expect(existsSync(CONFIG.dbPath)).toBe(false); // the search made no empty one

  await index();
  expect(getIndexProgress().error).toBeNull();
  const db = getDb(CONFIG.dbPath);
  expect(countTalks(db)).toEqual({ sessions: 2, chunks: 5, vectors: 5 }); // and not the excluded project
  const rows = (table: string) => (source: Db) => source.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  for (const read of [rows("sessions"), rows("chunks")]) expect(read(db)).toEqual(read(lore));
  expect(db.prepare("SELECT rowid, embedding FROM vec_chunks").all()).toEqual(lore.prepare("SELECT rowid, embedding FROM vec_chunks").all());

  expect(new TalkSearch(db).find(["b2"], [], 10)).toEqual([6]);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'chunks_%'").all()).toEqual([]);
  expect(loadUserConfig()).toEqual({ excluded_projects: ["-w-secret"], embedding_model: "e5-small" });
  expect(hash()).toEqual(before);
  expect(readdirSync(join(root, "new")).filter((name) => name.includes("import"))).toEqual([]);
});

describe("importLore", () => {
  it("leaves out the projects that either of the two leaves out", async () => {
    mkdirSync(join(root, "new"));
    writeFileSync(join(root, "new", "config.json"), '{"excluded_projects":["-mine"]}');
    await importLore();
    expect(loadUserConfig()).toEqual({ excluded_projects: ["-mine", "-w-secret"], embedding_model: "e5-small" });
  });

  it("takes the list of lore when the settings have none", async () => {
    mkdirSync(join(root, "new"));
    writeFileSync(join(root, "new", "config.json"), '{"embedding_model":"granite-97m-r2"}');
    await importLore();
    expect(loadUserConfig()).toEqual({ excluded_projects: ["-w-secret"], embedding_model: "granite-97m-r2" });
  });

  /** An earlier talks.db with other content, all of it in the WAL. */
  function earlier(): Db {
    const db = openDb(CONFIG.dbPath);
    db.pragma("wal_autocheckpoint = 0");
    const project_id = upsertProject(db, { dir_name: "-old", path: "/old", name: "/old" });
    for (let i = 0; i < 50; i++) upsertSession(db, { project_id, session_id: `old${i}`, jsonl_path: `/old/${i}` });
    return db;
  }

  it("does not mix what is left of an earlier talks.db into the new one", async () => {
    const old = earlier();
    const left = ["-wal", "-shm"].map((end) => [CONFIG.dbPath + end, readFileSync(CONFIG.dbPath + end)] as const);
    old.close();
    rmSync(CONFIG.dbPath);
    for (const [path, data] of left) writeFileSync(path, data);

    await index();
    expect(getIndexProgress().error).toBeNull();
    expect(countTalks(getDb(CONFIG.dbPath))).toEqual({ sessions: 2, chunks: 5, vectors: 5 });
    const aside = readdirSync(join(root, "new")).filter((name) => name.includes(".old-")).sort();
    expect(aside).toEqual([expect.stringMatching(/^talks\.db\.old-\d{14}-shm$/), expect.stringMatching(/^talks\.db\.old-\d{14}-wal$/)]);
    expect(readFileSync(join(root, "new", aside[1])).equals(left[0][1])).toBe(true);
  });

  it.skipIf(process.platform === "win32")("refuses while a process still has the earlier talks.db open", async () => {
    const old = earlier();
    try {
      rmSync(CONFIG.dbPath);
      const error = await importLore().catch((err) => String(err));
      for (const end of ["", "-wal", "-shm"]) expect(error).toContain(`${CONFIG.dbPath}${end}`);
      expect(existsSync(`${CONFIG.dbPath}-wal`)).toBe(true);
      expect(existsSync(CONFIG.dbPath)).toBe(false);
    } finally {
      old.close();
    }
  });

  it("removes a copy that does not hold what lore has", async () => {
    const old = earlier();
    const wal = readFileSync(`${CONFIG.dbPath}-wal`);
    old.close();
    rmSync(CONFIG.dbPath);
    // Comes back at the last moment
    afterLink.run = () => writeFileSync(`${CONFIG.dbPath}-wal`, wal);
    try {
      await expect(handleIndex(openTalks(), {})).rejects.toThrow(/was not whole and is removed/);
    } finally {
      afterLink.run = () => {};
    }
    expect(readdirSync(join(root, "new")).filter((name) => name.startsWith("talks.db"))).toEqual([]);
    expect(openTalks()).toBeNull();
  });

  it("never takes the place of a talks.db that appears while it copies", async () => {
    const { backup } = Db.prototype;
    vi.spyOn(Db.prototype, "backup").mockImplementationOnce(async function (this: Db, path) {
      await backup.call(this, path);
      writeFileSync(CONFIG.dbPath, "mine");
    });
    await expect(importLore()).rejects.toThrow(/is there already/);
    expect(readFileSync(CONFIG.dbPath, "utf-8")).toBe("mine");
  });

  it("refuses to replace a database, and to import one that is not there", async () => {
    await expect(importLore(join(root, "nothing.db"))).rejects.toThrow("no database at");
    getDb(CONFIG.dbPath);
    await expect(importLore()).rejects.toThrow("is there already");
  });

  it("leaves no database behind when it fails midway, and works the next time", async () => {
    const backup = vi.spyOn(Db.prototype, "backup").mockImplementationOnce(async (path) => {
      writeFileSync(path, "half of it");
      throw new Error("disk full");
    });
    await expect(importLore()).rejects.toThrow("disk full");
    expect(readdirSync(join(root, "new"))).toEqual(["config.json"]);
    backup.mockRestore();

    // What a run leaves that is killed while it copies
    for (const end of ["", "-wal", "-journal"]) writeFileSync(`${CONFIG.dbPath}.import${end}`, "half of it");
    expect(openTalks()).toBeNull();
    expect(await importLore()).toEqual({ sessions: 2, chunks: 5, vectors: 5 });
    expect(readdirSync(join(root, "new")).sort()).toEqual(["config.json", "talks.db"]);
  });

  it("stops when the settings of lore cannot be read: they say what must not be indexed", async () => {
    writeFileSync(join(root, "lore", "config.json"), "{");
    await expect(handleIndex(openTalks(), {})).rejects.toThrow("Cannot read");
    expect(readdirSync(join(root, "new"))).toEqual(["index.lock.takeover"].filter((name) => existsSync(join(root, "new", name))));
  });
});
