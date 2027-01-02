/**
 * Integration test: exercises the full pipeline with real embeddings.
 *
 * - Creates temp directories with realistic Claude Code JSONL files
 * - Calls handleIndex → verifies sessions and chunks are created
 * - Calls searchPast and opens a passage it found with readPast
 * - Calls handleListSessions → verifies session metadata
 *
 * Timeout: 60 000 ms (model loading + embedding)
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
} from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Db } from "../../src/db/sqlite.js";
import { openDb } from "../../src/db/index.js";
import { handleIndex, waitForIndexComplete } from "../../src/tools/index-tool.js";
import { saveUserConfig } from "../../src/config.js";
import { searchPast } from "../../src/tools/search-past.js";
import { readPast } from "../../src/tools/read-past.js";
import { handleListSessions } from "../../src/tools/list-sessions.js";

// ── helpers ─────────────────────────────────────────────────────────────────

const makeDb = () => openDb(":memory:");

/** Produce a realistic multi-turn JSONL with tool use */
function realisticJsonl(sessionId: string): string {
  const lines: object[] = [
    // Turn 1 – user asks about authentication
    {
      type: "user",
      sessionId,
      timestamp: "2024-05-01T09:00:00.000Z",
      gitBranch: "feature/auth",
      message: {
        role: "user",
        content:
          "How do I implement JWT authentication in a Node.js Express app?",
      },
    },
    // Turn 2 – assistant responds
    {
      type: "assistant",
      sessionId,
      timestamp: "2024-05-01T09:00:04.000Z",
      message: {
        role: "assistant",
        model: "claude-3-5-sonnet-20241022",
        content: [
          {
            type: "text",
            text: "To implement JWT authentication in Express, install jsonwebtoken and express-jwt. " +
              "Create a middleware that verifies the token on protected routes. " +
              "Use jwt.sign() to create tokens on login and jwt.verify() to validate them.",
          },
        ],
      },
    },
    // Turn 3 – user follows up with tool use
    {
      type: "user",
      sessionId,
      timestamp: "2024-05-01T09:01:00.000Z",
      gitBranch: "feature/auth",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_01ABCDEF",
            content: "File created: src/middleware/auth.ts",
          },
          {
            type: "text",
            text: "What about refresh tokens? Should I store them in the database?",
          },
        ],
      },
    },
    // Turn 4 – assistant explains refresh token strategy
    {
      type: "assistant",
      sessionId,
      timestamp: "2024-05-01T09:01:05.000Z",
      message: {
        role: "assistant",
        model: "claude-3-5-sonnet-20241022",
        content: [
          {
            type: "tool_use",
            id: "toolu_01ABCDEF",
            name: "Write",
            input: { path: "src/middleware/auth.ts", content: "// auth middleware" },
          },
          {
            type: "text",
            text: "Yes, refresh tokens should be stored securely in the database with " +
              "a hashed version. This allows token revocation. Short-lived access tokens " +
              "(15 min) and longer-lived refresh tokens (7 days) is a common strategy.",
          },
        ],
      },
    },
    // Turn 5 – user asks about database setup
    {
      type: "user",
      sessionId,
      timestamp: "2024-05-01T09:02:00.000Z",
      gitBranch: "feature/auth",
      message: {
        role: "user",
        content: "How should I set up the PostgreSQL schema for refresh tokens?",
      },
    },
    // Turn 6 – assistant provides SQL schema
    {
      type: "assistant",
      sessionId,
      timestamp: "2024-05-01T09:02:06.000Z",
      message: {
        role: "assistant",
        model: "claude-3-5-sonnet-20241022",
        content: [
          {
            type: "text",
            text: "CREATE TABLE refresh_tokens (\n" +
              "  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),\n" +
              "  user_id UUID NOT NULL REFERENCES users(id),\n" +
              "  token_hash TEXT NOT NULL UNIQUE,\n" +
              "  expires_at TIMESTAMPTZ NOT NULL,\n" +
              "  created_at TIMESTAMPTZ DEFAULT NOW()\n" +
              ");\n" +
              "Use an index on user_id for fast lookups during refresh.",
          },
        ],
      },
    },
  ];

  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

// ── global setup / teardown ──────────────────────────────────────────────────

let tempDir: string;
let projectsDir: string;
let home: string;
let db: Db;

const SESSION_ID = "integ-aaaa-bbbb-cccc-dddd-000000000001";
const PROJECT_DIR_NAME = "-Users-integ-jwtapp";

beforeAll(() => {
  const ts = Date.now();
  tempDir = join(tmpdir(), `omm-integration-${ts}`);
  projectsDir = join(tempDir, "projects");
  home = join(tempDir, "home");

  mkdirSync(projectsDir, { recursive: true });
  mkdirSync(home, { recursive: true });

  process.env.CLAUDE_PROJECTS_DIR = projectsDir;
  process.env.OMM_HOME = home;
  // Isolate codex sessions so tests never index real user data
  const codexEmpty = join(tempDir, "codex-empty");
  mkdirSync(codexEmpty, { recursive: true });
  process.env.CODEX_SESSIONS_DIR = codexEmpty;
  // Same for agy (Google Antigravity CLI) conversations
  process.env.AGY_DIR = join(tempDir, "agy-empty");

  // Create a project dir with one realistic JSONL session
  const projectPath = join(projectsDir, PROJECT_DIR_NAME);
  mkdirSync(projectPath, { recursive: true });
  writeFileSync(join(projectPath, `${SESSION_ID}.jsonl`), realisticJsonl(SESSION_ID));

  // No exclusions — project is indexed by default (opt-out model)
  process.env.OMM_MODEL_DOWNLOAD = "1";
  saveUserConfig({ excluded_projects: [] });

  db = makeDb();
});

afterAll(() => {
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
  delete process.env.CLAUDE_PROJECTS_DIR;
  delete process.env.OMM_HOME;
  delete process.env.CODEX_SESSIONS_DIR;
  delete process.env.AGY_DIR;
  delete process.env.OMM_MODEL_DOWNLOAD;
});

// ── tests ────────────────────────────────────────────────────────────────────

describe("the full pipeline", () => {
  it(
    "handleIndex: creates sessions and chunks from JSONL files",
    async () => {
      const response = await handleIndex(db, {});
      const result = JSON.parse(response.content[0].text);
      expect(result.status).toBe("started");

      await waitForIndexComplete(60000);

      // Session row should exist and be marked as indexed
      const session = db
        .prepare("SELECT * FROM sessions WHERE session_id = ?")
        .get(SESSION_ID) as any;

      expect(session).toBeDefined();
      expect(session.indexed_at).not.toBeNull();
      expect(session.branch).toBe("feature/auth");
      expect(session.model).toBe("claude-3-5-sonnet-20241022");
      // Intent should be extracted from the first user message
      expect(session.intent).toBeTruthy();

      // At least one chunk must exist for this session
      const chunks = db
        .prepare("SELECT * FROM chunks WHERE session_id = ?")
        .all(session.id) as any[];
      expect(chunks.length).toBeGreaterThanOrEqual(1);

      // Vectors should exist (one per chunk)
      const vecCount = db
        .prepare("SELECT COUNT(*) as count FROM vec_chunks")
        .get() as { count: number };
      expect(vecCount.count).toBe(chunks.length);
    },
    60000
  );

  it("finds the conversation by its words and its meaning, and opens it", async () => {
    const answer = await searchPast(db, { queries: ["JWT refresh tokens", "log in and stay signed in"] });
    expect(answer).not.toContain("by words only");
    const id = Number(answer.match(/^#(\d+) 2024-05-01 -Users-integ-jwtapp \| User: How do I implement JWT/m)?.[1]);
    expect(id).toBeGreaterThan(0);

    const passage = readPast(db, { id, around: 1 });
    expect(passage).toContain(`Session ${SESSION_ID} in `);
    expect(passage).toContain(PROJECT_DIR_NAME);
    expect(passage).toContain("Use an index on user_id for fast lookups during refresh.");
  }, 30000);

  it(
    "handleListSessions: returns session metadata including indexed status",
    async () => {
      const response = await handleListSessions(db, {});

      expect(response.content).toHaveLength(1);
      expect(response.content[0].type).toBe("text");

      const parsed = JSON.parse(response.content[0].text);

      expect(Array.isArray(parsed.sessions)).toBe(true);
      expect(parsed.sessions.length).toBeGreaterThanOrEqual(1);
      expect(typeof parsed.total_sessions).toBe("number");
      expect(typeof parsed.total_indexed).toBe("number");
      expect(parsed.total_indexed).toBeGreaterThanOrEqual(1);

      // Find our seeded session
      const s = parsed.sessions.find(
        (sess: any) => sess.session_id === SESSION_ID
      );
      expect(s).toBeDefined();
      expect(typeof s.session_id).toBe("string");
      expect(typeof s.project).toBe("string");
      expect(typeof s.project_name).toBe("string");
      expect(typeof s.branch).toBe("string");
      expect(s.branch).toBe("feature/auth");
      expect(typeof s.model).toBe("string");
      expect(typeof s.indexed).toBe("boolean");
      expect(s.indexed).toBe(true);
      expect(typeof s.chunk_count).toBe("number");
      expect(s.chunk_count).toBeGreaterThanOrEqual(1);

    },
    10000
  );
});
