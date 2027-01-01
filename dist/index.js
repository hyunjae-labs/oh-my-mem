#!/usr/bin/env node
// Imports nothing but Node's own modules: the packages may not be installed yet.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPackages } from "./install.js";
const script = fileURLToPath(import.meta.url);
const root = join(dirname(script), "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
const args = process.argv.slice(2);
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 16)) {
    console.error(`oh-my-mem needs Node.js 22.16 or newer; this is ${process.versions.node}`);
    process.exit(1);
}
if (args.length === 0 && process.stdin.isTTY) {
    // Typed by a person: a server would only wait for a program
    console.log(`oh-my-mem ${version}: long-term memory for Claude Code. Install the plugin in Claude Code:

  /plugin marketplace add hyunjae-labs/clauder
  /plugin install oh-my-mem@clauder

Without a terminal this command is the search server, for tools that speak MCP.`);
}
else if (args[0] === "--version") {
    console.log(`oh-my-mem ${version}`);
}
else if (args[0] === "index" && args.includes("--background")) {
    // For hooks, which must not wait for the run
    const rest = args.filter((arg) => arg !== "--background");
    spawn(process.execPath, [script, ...rest], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
else {
    try {
        await installPackages(root);
        if (args.length === 0)
            await (await import("./server.js")).startServer(version);
        else
            await (await import("./cli.js")).runCommand(args);
    }
    catch (err) {
        console.error(`oh-my-mem: ${err instanceof Error ? err.message : err}`);
        process.exitCode = 1;
    }
}
