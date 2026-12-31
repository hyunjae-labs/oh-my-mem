import { spawn } from "node:child_process";

/**
 * Another process that holds the exclusive lock of a database for `ms`. Resolves when
 * it has it, to a promise that resolves when the process has ended.
 */
export async function holdExclusive(path: string, ms: number): Promise<{ ended: Promise<void> }> {
  const child = spawn(process.execPath, ["-e", `
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
    db.exec("BEGIN EXCLUSIVE");
    console.log("locked");
    setTimeout(() => db.close(), ${ms});
  `, path], { stdio: ["ignore", "pipe", "ignore"] });
  const ended = new Promise<void>((resolve) => child.on("close", () => resolve()));
  await new Promise((resolve) => child.stdout.once("data", resolve));
  return { ended };
}
