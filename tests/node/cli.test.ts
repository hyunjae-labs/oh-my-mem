import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const transport = vi.hoisted(() => ({ server: undefined as unknown }));
vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: class { constructor() { return transport.server as object; } },
}));
const model = vi.hoisted(() => ({ loads: false, asked: 0 }));
vi.mock("../../src/embedder/index.js", () => ({
  embedInOwnProcess: () => {},
  getEmbedder: async (preset: unknown) => {
    model.asked++;
    if (!model.loads) throw new Error("no model");
    return { preset, embedBatch: async (texts: string[]) => texts.map(() => new Float32Array(384).fill(0.1)) };
  },
}));

const { argv } = process;
let root: string;

beforeEach(() => {
  model.loads = false;
  model.asked = 0;
  root = mkdtempSync(join(tmpdir(), "omm-cli-test-"));
  vi.stubEnv("OMM_HOME", join(root, "home"));
  vi.stubEnv("OMM_TALKS_DB", join(root, "home", "talks.db"));
  vi.stubEnv("CLAUDE_PROJECTS_DIR", join(root, "projects"));
  vi.stubEnv("CODEX_SESSIONS_DIR", join(root, "codex"));
  vi.stubEnv("AGY_DIR", join(root, "agy"));
  vi.stubEnv("OMM_MODEL_DOWNLOAD", "1");
  mkdirSync(join(root, "home"));
  mkdirSync(join(root, "projects", "-w-app"), { recursive: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.resetModules();
});

afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const transcript = () =>
  writeFileSync(join(root, "projects", "-w-app", "s.jsonl"), JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "hello" } }) + "\n");

describe("the exit code of `oh-my-mem index`", () => {
  const run = async (...args: string[]) => {
    process.argv = [argv[0], "oh-my-mem", "index", ...args];
    await import("../../src/index.js");
    return process.exitCode ?? 0;
  };

  it("is 1 for a project that is not there", async () => {
    expect(await run("--project", "/nope")).toBe(1);
  });

  it("is 1 while another run holds the lock", async () => {
    writeFileSync(join(root, "home", "index.lock"), String(process.ppid));
    expect(await run()).toBe(1);
  });

  it("is 1 when the run ends with an error", async () => {
    transcript();
    expect(await run()).toBe(1); // the model does not load
  });

  it("is 0 when there is nothing to index, without loading the model", async () => {
    expect(await run()).toBe(0);
    expect(model.asked).toBe(0);
  });

  it("is 1 when config.json cannot be read", async () => {
    writeFileSync(join(root, "home", "config.json"), "{");
    expect(await run()).toBe(1);
  });

  it("is 0 otherwise", async () => {
    transcript();
    model.loads = true;
    expect(await run()).toBe(0);
    expect(model.asked).toBe(1);
  });

  it("refuses to download an uncached model without confirmation, and proceeds with --confirm-model-download", async () => {
    vi.stubEnv("OMM_MODEL_DOWNLOAD", "");
    vi.stubEnv("OMM_MODELS_DIR", join(root, "empty-models"));
    transcript();
    model.loads = true;
    expect(await run()).toBe(1);
    expect(model.asked).toBe(0);
    process.exitCode = undefined;
    vi.resetModules();
    expect(await run("--confirm-model-download")).toBe(0);
    expect(model.asked).toBe(1);
  });
});

it("the MCP tools refuse a limit or count that is not a positive whole number", async () => {
  const [end, server] = InMemoryTransport.createLinkedPair();
  transport.server = server;
  await (await import("../../src/server.js")).startServer("0.1.0");
  const client = new Client({ name: "test", version: "0" });
  await client.connect(end);
  try {
    for (const value of [2.5, -1, 0]) {
      for (const [name, args] of [
        ["search_past", { queries: ["x"], limit: value }],
        ["list_sessions", { limit: value }],
        ["read_past", { id: value }],
      ] as const) {
        const answer = await client.callTool({ name, arguments: args }).catch((err) => ({ isError: true, content: String(err) }));
        expect(answer.isError, `${name} ${value}`).toBe(true);
        expect(JSON.stringify(answer.content)).toMatch(/validation/i);
      }
    }
    expect((await client.callTool({ name: "list_sessions", arguments: { limit: 5 } })).isError).toBeFalsy();
  } finally {
    await client.close();
    (await import("../../src/db/index.js")).closeDb();
  }
});

it("the server has its six tools and answers in plain text", async () => {
  const [end, server] = InMemoryTransport.createLinkedPair();
  transport.server = server;
  await (await import("../../src/server.js")).startServer("0.1.0");
  const client = new Client({ name: "test", version: "0" });
  await client.connect(end);
  const call = async (name: string, args: Record<string, unknown>) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    return { text: (content as { text: string }[])[0].text, isError };
  };
  try {
    expect((await client.listTools()).tools.map(({ name }) => name).sort()).toEqual(
      ["index", "list_sessions", "manage_projects", "read_past", "search_past", "status"]);
    expect((await call("search_past", { queries: ["x"] })).text).toMatch(/^PAST CONVERSATIONS:\nNone are indexed yet/);
    expect(await call("search_past", { queries: ["x"], after: "soon" })).toMatchObject({ isError: true, text: expect.stringMatching(/after must be a date/) });
    expect(await call("read_past", { id: 1 })).toMatchObject({ isError: true, text: expect.stringMatching(/no passage #1/) });
  } finally {
    await client.close();
    (await import("../../src/db/index.js")).closeDb();
  }
});
