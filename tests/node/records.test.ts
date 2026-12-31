import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../src/db/index.js";
import type { Db } from "../../src/db/sqlite.js";
import { Records, syncRecordVectors } from "../../src/search/records.js";
import { currentProject, projectRoot } from "../../src/utils/repo.js";
import { writeMemoryDb, type TestRecord } from "./helpers/memory-db.js";

// The vector of a text: "alpha" and "beta" are two directions, everything else a third one
const embedded = vi.hoisted(() => [] as string[]);
const model = vi.hoisted(() => ({ works: true }));
vi.mock("../../src/embedder/index.js", () => ({
  getEmbedder: async (preset: unknown) => ({
    preset,
    embedBatch: async (texts: string[]) => {
      if (!model.works) throw new Error("no model");
      embedded.push(...texts);
      return texts.map((text) => {
        const v = new Float32Array(384);
        v[/alpha/.test(text) ? 0 : /beta/.test(text) ? 1 : 2] = 1;
        return v;
      });
    },
  }),
}));

let home: string;
let db: Db;
let searchPast: typeof import("../../src/tools/search-past.js").searchPast;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "omm-records-")));
  vi.stubEnv("OMM_HOME", home);
  vi.stubEnv("CLAUDE_PROJECT_DIR", "");
  model.works = true;
  embedded.length = 0;
  db = openDb(":memory:");
  vi.resetModules(); // what was returned lately is kept in the module
  ({ searchPast } = await import("../../src/tools/search-past.js"));
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

const memory = (...records: TestRecord[]) => writeMemoryDb(join(home, "memory.db"), records);
/** The lines of notes and facts in the answer. */
const lines = async (params: Parameters<typeof searchPast>[1]) =>
  (await searchPast(db, params)).split("PAST CONVERSATIONS:")[0].split("\n").filter((line) => line.startsWith("- "));

it("scores by the formula of docs/DATA.md", () => {
  memory(
    { id: "fact:1", desc: "deploy server", proj: "/w/here" }, // len 6
    { id: "fact:2", desc: "deploy", proj: "/w/there" }, // len 3
    { id: "fact:3", desc: "cache" }, // len 3
  );
  const records = Records.open()!;
  const scores = Object.fromEntries(records.score("Deploy the server, deploy", "/w/here").map(({ record, score }) => [record.id, score]));
  records.close();
  // avg = 4; scale = ln(260) / ln(1 + 3.5/1.5) = 4.6186
  // idf(deploy) = ln(1 + 1.5/2.5) = 0.4700; idf(server) = ln(1 + 2.5/1.5) = 0.9808
  // fact:1: 4.6186 * (0.4700 + 0.9808) * 6.6 / (3 + 1.2 * (.25 + .75 * 6/4)) = 9.511
  // fact:2: 4.6186 * 0.4700 * 6.6 / (3 + 1.2 * (.25 + .75 * 3/4)) * 0.6 = 2.163
  expect(Object.keys(scores)).toEqual(["fact:1", "fact:2"]);
  expect(scores["fact:1"]).toBeCloseTo(9.511, 2);
  expect(scores["fact:2"]).toBeCloseTo(2.163, 2);
});

describe("notes and facts in the answer", () => {
  it("have their own lines, before the conversations", async () => {
    memory(
      { id: "shared/deploy", kind: "note", path: "shared/deploy.md", desc: "Before a deploy", text: "Run the tests.", date: "2026-01-02" },
      { id: "fact:1", desc: "The deploy key is in the vault", date: "2026-01-03" },
    );
    const answer = await searchPast(db, { queries: ["deploy"] });
    expect(answer.split("\n").slice(0, 5)).toEqual([
      "NOTES AND FACTS (a later one counts more):",
      "- NOTE shared/deploy.md: Before a deploy → Run the tests. (2026-01-02)",
      "- The deploy key is in the vault (2026-01-03)",
      "",
      "PAST CONVERSATIONS:",
    ]);
  });

  it("are found by meaning too, and by words when there is no model", async () => {
    memory({ id: "fact:1", desc: "alpha one" }, { id: "fact:2", desc: "beta two" }, { id: "fact:3", desc: "gamma three" });
    // "two" stands in fact:2 and means fact:1 most: first in one list and in the other
    expect((await lines({ queries: ["alpha-like two"] })).slice(0, 2).sort()).toEqual(["- alpha one", "- beta two"]);
    vi.resetModules();
    model.works = false;
    vi.spyOn(console, "error").mockImplementation(() => {});
    ({ searchPast } = await import("../../src/tools/search-past.js"));
    expect(await lines({ queries: ["two"] })).toEqual(["- beta two"]);
  });

  it("are six at most, and come back only after ten minutes or when nothing else is left", async () => {
    memory(...Array.from({ length: 8 }, (_, i) => ({ id: `fact:${i}`, desc: `deploy ${"x".repeat(i + 2)}` })));
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await lines({ queries: ["deploy"] });
    const second = await lines({ queries: ["deploy"] });
    expect(first).toHaveLength(6);
    expect(second).toHaveLength(2);
    expect(new Set([...first, ...second]).size).toBe(8);
    expect(await lines({ queries: ["deploy"] })).toEqual(first);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(await lines({ queries: ["deploy"] })).toEqual(first);
  });

  it("follow project, after and before, and are left out for a session or a branch", async () => {
    memory(
      { id: "fact:1", desc: "deploy shop", proj: "/w/my_shop", date: "2026-01-01" },
      { id: "fact:2", desc: "deploy blog", proj: "/w/blog", date: "2026-01-02" },
      { id: "fact:3", desc: "deploy everywhere", date: "2026-01-03" },
    );
    const queries = ["deploy"];
    expect(await lines({ queries, project: "my-shop" })).toEqual(["- deploy shop (2026-01-01)"]);
    expect(await lines({ queries, after: "2026-01-02", before: "2026-01-03" })).toEqual(["- deploy blog (2026-01-02)"]);
    expect(await lines({ queries, session: "s" })).toEqual([]);
    expect(await lines({ queries, branch: "main" })).toEqual([]);
  });

  it("have a note once that a worktree and the main checkout both hold", async () => {
    const note = { kind: "note" as const, title: "deploy", desc: "Before a deploy", proj: "/w/shop" };
    memory(
      { ...note, id: "/w/shop#deploy", path: "/w/shop/deploy.md", text: "Run the tests." },
      { ...note, id: "/w/tree#deploy", path: "/w/tree/deploy.md", text: "Run the tests of the server." },
      { ...note, id: "/w/blog#deploy", path: "/w/blog/deploy.md", proj: "/w/blog" },
      { id: "fact:1", desc: "Before a deploy" },
    );
    const found = await lines({ queries: ["deploy server"] });
    expect(found).toHaveLength(3);
    expect(found[0]).toContain("/w/tree/deploy.md");
    expect(found.join()).not.toContain("/w/shop/deploy.md");
  });

  it.each([
    ["no file", () => {}],
    ["no database", () => writeFileSync(join(home, "memory.db"), "not a database, but long enough to look like something")],
    ["no tables", () => openDb(join(home, "memory.db")).close()],
  ])("are left out with %s", async (_, prepare) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    prepare();
    expect(await searchPast(db, { queries: ["deploy"] })).toMatch(/^PAST CONVERSATIONS:/);
  });
});

describe("the vectors of notes and facts", () => {
  const sync = async (few = false) => {
    const { getEmbedder } = await import("../../src/embedder/index.js");
    const records = Records.open()!;
    try {
      await syncRecordVectors(db, records, () => getEmbedder(undefined as never), few);
    } finally {
      records.close();
    }
  };
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it("are made once, again after a change, and go with their record", async () => {
    memory({ id: "p#a", kind: "note", path: "a.md", desc: "alpha", text: "do it" }, { id: "fact:1", desc: "beta" });
    await sync();
    expect(embedded).toEqual(["passage: alpha: do it", "passage: beta"]);
    await sync();
    expect(embedded).toHaveLength(2);

    memory({ id: "fact:1", desc: "beta" }, { id: "p#a", kind: "note", path: "a.md", desc: "alpha", text: "do it twice" }); // other numbers, too
    await sync();
    expect(embedded.slice(2)).toEqual(["passage: alpha: do it twice"]);

    memory({ id: "fact:1", desc: "beta" });
    await sync();
    expect([count("record_vectors"), count("vec_records")]).toEqual([1, 1]);
  });

  it("are left to the index run when a search finds many missing", async () => {
    memory(...Array.from({ length: 65 }, (_, i) => ({ id: `fact:${i}`, desc: `number ${i}` })));
    await sync(true);
    expect(count("vec_records")).toBe(0);
    await sync();
    expect(count("vec_records")).toBe(65);
  });
});

it("projectRoot is the main checkout, also from a worktree or a subfolder", () => {
  const repo = join(home, "repo");
  mkdirSync(join(repo, "sub"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  git("init");
  git("commit", "--allow-empty", "-m", "x");
  git("worktree", "add", join(home, "tree"));
  for (const folder of [repo, join(repo, "sub"), join(home, "tree")]) expect(projectRoot(folder)).toBe(repo);
  mkdirSync(join(home, "plain"));
  expect(projectRoot(join(home, "plain"))).toBe(join(home, "plain"));
  expect(projectRoot("/not/there")).toBe("/not/there");

  expect(currentProject()).toBeNull();
  vi.stubEnv("CLAUDE_PROJECT_DIR", join(repo, "sub"));
  expect(currentProject()).toBe(repo);
  vi.stubEnv("CLAUDE_PROJECT_DIR", "/x/Claude/scratch-workspaces/one/two");
  expect(currentProject()).toBeNull();
});

it("a thread of a Claude project belongs to that project", () => {
  const folder = join(home, "Claude", "scratch-workspaces", "one");
  mkdirSync(join(folder, ".oh-my-mem"), { recursive: true });
  vi.stubEnv("CLAUDE_PROJECT_DIR", folder);
  expect(currentProject()).toBeNull();
  writeFileSync(join(folder, ".oh-my-mem", "claude_project"), "chan_01AAAAAAAAAAAAAAAAAAAAAA\n");
  expect(currentProject()).toBe("claude:chan_01AAAAAAAAAAAAAAAAAAAAAA");
  writeFileSync(join(folder, ".oh-my-mem", "claude_project"), "../elsewhere\n");
  expect(currentProject()).toBeNull();
});
