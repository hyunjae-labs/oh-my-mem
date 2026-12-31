import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { connect } from "node:net";
import { join } from "node:path";
import { DEFAULT_EMBEDDING_MODEL, EMBEDDING_PRESETS } from "../../src/config.js";
import { openDb } from "../../src/db/index.js";
import { setMeta } from "../../src/db/meta.js";
import { vectorBlob } from "../../src/db/queries.js";
import { Db } from "../../src/db/sqlite.js";
import { near, nearSteps, serveNear, socketPath, syncStepVectors } from "../../src/tools/near.js";

const model = vi.hoisted(() => ({ asked: [] as string[], vector: [1, 0] }));
const vector = (...first: number[]): Float32Array => Float32Array.from({ length: 384 }, (_, i) => first[i] ?? 0);
vi.mock("../../src/embedder/index.js", () => ({
  getEmbedder: async (preset: unknown) => ({
    preset,
    embed: async (text: string) => {
      model.asked.push(text);
      return vector(...model.vector);
    },
  }),
}));

let root: string;
let db: Db;

beforeEach(() => {
  model.asked = [];
  root = mkdtempSync(join(tmpdir(), "omm-near-test-"));
  vi.stubEnv("OMM_HOME", root);
  vi.stubEnv("OMM_MODELS_DIR", join(root, "models"));
  mkdirSync(join(root, "models", EMBEDDING_PRESETS[DEFAULT_EMBEDDING_MODEL].modelId), { recursive: true });
  db = openDb(join(root, "talks.db"));
  setMeta(db, "embedding_model", DEFAULT_EMBEDDING_MODEL);
  const add = (n: number, id: string, embedding: Float32Array): void => {
    db.prepare("INSERT INTO record_vectors (n, id, hash) VALUES (?, ?, '')").run(n, id);
    db.prepare("INSERT INTO vec_records (rowid, embedding) VALUES (?, ?)").run(BigInt(n), vectorBlob(embedding));
  };
  add(1, "shared/same", vector(1, 0));
  add(2, "fact:7", vector(3, 4)); // the length of a vector does not matter
  add(3, "shared/other", vector(0, 1));
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("near", () => {
  it("says how close every record is to a message", async () => {
    expect(await near(db, "deploy")).toEqual({ "shared/same": 1, "fact:7": 0.6, "shared/other": 0 });
    expect(model.asked).toEqual(["deploy"]);
  });

  it("does nothing without a message or conversations", async () => {
    expect(await near(db, " \n")).toEqual({});
    expect(await near(null, "deploy")).toEqual({});
    expect(model.asked).toEqual([]);
  });

  it("never downloads the model", async () => {
    rmSync(join(root, "models"), { recursive: true });
    expect(await near(db, "deploy")).toEqual({});
    expect(model.asked).toEqual([]);
  });

  it("is only for the model that the limits were made for", async () => {
    setMeta(db, "embedding_model", "e5-small");
    expect(await near(db, "deploy")).toEqual({});
    expect(model.asked).toEqual([]);
  });
});

describe("the steps of work of the notes", () => {
  const steps = new Map([["shared/a", Float32Array.from([1, 0, 0, 1])], ["shared/b", Float32Array.from([0.6, 0.8])]]);

  it("counts the closest step of each note", () => {
    expect(nearSteps(Float32Array.from([0, 1]), steps)).toEqual({ "shared/a": 1, "shared/b": 0.8 });
  });

  it("embeds each note's steps once, and again when they change", async () => {
    const embedder = { preset: EMBEDDING_PRESETS[DEFAULT_EMBEDDING_MODEL], embed: async () => vector(1), embedBatch: vi.fn(async (texts: string[]) => texts.map(() => vector(1))) };
    const memory = new Db(join(root, "memory.db"));
    memory.exec("CREATE TABLE records (id TEXT, kind TEXT, hash TEXT); CREATE TABLE cues (hash TEXT, data TEXT)");
    memory.prepare("INSERT INTO records VALUES ('shared/a', 'note', '0123456789abcdef x'), ('fact:1', 'fact', '')").run();
    memory.prepare("INSERT INTO cues VALUES ('0123456789abcdef', ?)").run(JSON.stringify({ steps: ["publish to npm", "npm에 올리기"] }));
    expect((await syncStepVectors(db, async () => embedder)).get("shared/a")).toHaveLength(768);
    await syncStepVectors(db, async () => embedder);
    expect(embedder.embedBatch).toHaveBeenCalledTimes(1);
    memory.prepare("UPDATE cues SET data = ?").run(JSON.stringify({ steps: ["publish"] }));
    memory.close();
    expect((await syncStepVectors(db, async () => embedder)).get("shared/a")).toHaveLength(384);
  });

  it.skipIf(process.platform === "win32")("answers on a socket until nobody asks", async () => {
    const ended = new Promise<void>((resolve) => void serveNear(db, 300, resolve));
    const ask = (request: unknown) => new Promise<unknown>((resolve, reject) => {
      const socket = connect(socketPath(), () => socket.write(JSON.stringify(request) + "\n"));
      let text = "";
      socket.setEncoding("utf-8").on("data", (part) => (text += part)).on("end", () => resolve(JSON.parse(text))).on("error", reject);
    });
    await vi.waitFor(() => ask({ kind: "step", text: "x" }), { timeout: 2000 });
    expect(await ask({ kind: "message", text: "deploy" })).toEqual({ "shared/same": 1, "fact:7": 0.6, "shared/other": 0 });
    await ended;
  });
});
