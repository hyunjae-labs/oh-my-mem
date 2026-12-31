import { afterEach, beforeEach, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dirname, "..", "..");
let dir: string;
let plugin: string;

beforeEach(() => {
  // A plugin folder with only what git has, and an npm that notes how it is called
  dir = mkdtempSync(join(tmpdir(), "omm-install-"));
  plugin = join(dir, "plugin");
  mkdirSync(plugin);
  for (const name of ["dist", "package.json", "package-lock.json"]) cpSync(join(repo, name), join(plugin, name), { recursive: true });
  mkdirSync(join(dir, "bin"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function npm(script: string): void {
  const path = join(dir, "bin", "npm");
  writeFileSync(path, `#!/bin/sh\necho "$*" >> "${dir}/calls"\necho "npm talks"\n${script}\n`);
  chmodSync(path, 0o755);
}

const status = () =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [join(plugin, "dist", "index.js"), "status"], {
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, OMM_HOME: join(dir, "home") },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });

const calls = () => readFileSync(join(dir, "calls"), "utf-8").trim().split("\n");

it.skipIf(process.platform === "win32")("missing packages are installed once, by one of two sessions, and stdout stays clean", async () => {
  npm(`sleep 1; ln -s "${join(repo, "node_modules")}" node_modules`);
  const results = await Promise.all([status(), status()]);
  for (const { code, stdout } of results) {
    expect(JSON.parse(stdout).db.total_chunks).toBe(0);
    expect(code).toBe(0);
  }
  expect(calls()).toEqual(["ci --omit=dev --ignore-scripts --no-audit --no-fund"]);
  expect(results.map(({ stderr }) => stderr).join("")).toContain("npm talks");
  expect(existsSync(join(plugin, ".installing"))).toBe(false);

  expect((await status()).code).toBe(0);
  expect(calls()).toHaveLength(1);
}, 30_000);

it.skipIf(process.platform === "win32")("a failed install says so and lets the next session try again", async () => {
  npm("exit 1");
  writeFileSync(join(plugin, ".installing"), "999999"); // left by a session that is gone
  const { code, stdout, stderr } = await status();
  expect(code).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("Cannot install its packages: npm ci ended with code 1");
  await status();
  expect(calls()).toHaveLength(2);
}, 30_000);

it.skipIf(process.platform === "win32").each([
  ["its number belongs to a process that started later", () => String(process.pid), 5 * 60_000 + process.uptime() * 1000],
  ["it is older than any install takes", () => String(process.ppid), 16 * 60_000],
])("the lock of an earlier install does not hold when %s", async (_, owner, age) => {
  npm(`ln -s "${join(repo, "node_modules")}" node_modules`);
  const lock = join(plugin, ".installing");
  writeFileSync(lock, owner());
  utimesSync(lock, new Date(Date.now() - age), new Date(Date.now() - age));
  expect((await status()).code).toBe(0);
  expect(calls()).toHaveLength(1);
}, 15_000);
