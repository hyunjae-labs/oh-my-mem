import { spawn } from "node:child_process";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isStale } from "./utils/process.js";
const LONGEST_INSTALL_MS = 15 * 60_000;
/**
 * Installs the packages of the plugin when Claude Code did not, or was cut off in it.
 * npm writes node_modules/.package-lock.json last, so with it they are complete.
 */
export async function installPackages(root) {
    const done = () => existsSync(join(root, "node_modules", ".package-lock.json"));
    // Installed from npm itself: the packages are next to this one
    if (root.includes(`${sep}node_modules${sep}`))
        return;
    const lock = join(root, ".installing");
    try {
        while (!done()) {
            if (!take(lock)) {
                await sleep(500); // another session installs them
                continue;
            }
            try {
                if (!done())
                    await npmCi(root, lock);
                return;
            }
            finally {
                rmSync(lock, { force: true });
            }
        }
    }
    catch (err) {
        // Not the end: another tool may have installed them
        console.error(`[oh-my-mem] Cannot install its packages: ${err instanceof Error ? err.message : err}`);
    }
}
function take(lock) {
    try {
        writeFileSync(lock, String(process.pid), { flag: "wx" });
        return true;
    }
    catch (err) {
        if (err.code !== "EEXIST")
            throw err;
    }
    const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > LONGEST_INSTALL_MS || isStale(lock))
        rmSync(lock, { force: true });
    return false;
}
function npmCi(root, lock) {
    console.error("[oh-my-mem] Installing its packages, once. This can take a minute.");
    return new Promise((resolve, reject) => {
        const npm = spawn("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
            cwd: root,
            stdio: ["ignore", 2, 2], // stdout carries MCP
            shell: process.platform === "win32", // npm is a .cmd file there
            windowsHide: true,
            detached: process.platform !== "win32", // goes on when Claude Code gives up on this server
        });
        // From now on the lock is as old as npm, which can outlive this process
        if (npm.pid)
            writeFileSync(lock, String(npm.pid));
        npm.on("error", reject);
        npm.on("exit", (code, signal) => (code === 0 ? resolve() : reject(new Error(`npm ci ended with ${signal ?? `code ${code}`}`))));
    });
}
