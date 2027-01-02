import { readFileSync } from "node:fs";
import { CONFIG, EMBEDDING_PRESETS, isEmbeddingPreset, loadUserConfig, resolveRequestedEmbeddingModel } from "./config.js";
import { closeDb, getDb, openTalks } from "./db/index.js";
import { fillTalkWords } from "./db/queries.js";
import { importLore } from "./tools/import-lore.js";
import { near, serveNear } from "./tools/near.js";
import { acquireLock, getIndexProgress, handleIndex, releaseLock, waitForIndexComplete } from "./tools/index-tool.js";
import { reembed } from "./tools/reembed.js";
import { searchPast } from "./tools/search-past.js";
import { handleStatus } from "./tools/status.js";
const USAGE = `Usage: oh-my-mem [command]     without a command: the MCP server
  index [--background] [--confirm-model-download] [--project <name>] [--mode rebuild]
  search <words...>
  status
  reembed [--model <${Object.keys(EMBEDDING_PRESETS).join("|")}>]
  import-lore [--from <path of lore.db>]
  --version`;
/**
 * Runs a command and sets process.exitCode. The process then ends on its own: once
 * onnxruntime is loaded, process.exit() aborts in its teardown.
 */
export async function runCommand(args) {
    const [command, ...rest] = args;
    let serving = false;
    const option = (name) => {
        const at = rest.indexOf(name);
        if (at === -1)
            return undefined;
        if (!rest[at + 1])
            throw new Error(`${name} needs a value\n${USAGE}`);
        return rest[at + 1];
    };
    try {
        switch (command) {
            case "index":
                return await index(option("--project"), option("--mode"), rest.includes("--confirm-model-download") || rest.includes("--yes"));
            case "search":
                console.log(await searchPast(openTalks(), { queries: [rest.join(" ")] }));
                return;
            case "near": { // for the hooks: the message comes on stdin
                const found = JSON.stringify(await near(openTalks(), readFileSync(0, "utf-8")));
                // The hook waits, and ending normally takes longer once onnxruntime is loaded
                process.stdout.write(found, () => process.kill(process.pid, "SIGKILL"));
                return;
            }
            case "serve-near": // for the hooks: started by the first of them, ends by itself
                await serveNear(openTalks());
                serving = true;
                return;
            case "status":
                console.log(JSON.stringify(JSON.parse(handleStatus(openTalks()).content[0].text), null, 2));
                return;
            case "reembed":
                return await reembedAll(option("--model"));
            case "import-lore":
                return await importAll(option("--from"));
            default:
                throw new Error(`Unknown command: ${command}\n${USAGE}`);
        }
    }
    finally {
        if (!serving)
            closeDb();
    }
}
async function index(project, mode, confirmModelDownload = false) {
    if (mode !== undefined && mode !== "rebuild")
        throw new Error(`Unknown mode: ${mode}\n${USAGE}`);
    const result = JSON.parse((await handleIndex(openTalks(), { mode, project, ...(confirmModelDownload ? { confirm_model_download: true } : {}) }))
        .content[0].text);
    console.error(`oh-my-mem: ${result.message}`);
    if (result.status !== "started") {
        process.exitCode = 1;
        return;
    }
    await waitForIndexComplete(Number.POSITIVE_INFINITY);
    const { sessionsIndexed, sessionsSkipped, chunksCreated, error } = getIndexProgress();
    console.error(`oh-my-mem: done, ${sessionsIndexed} sessions indexed, ${sessionsSkipped} skipped, ${chunksCreated} passages`);
    if (error)
        throw new Error(error);
}
async function reembedAll(model) {
    if (!model) {
        loadUserConfig(); // embedding_model may be in it: do not take the default for hours of work
        model = resolveRequestedEmbeddingModel();
    }
    if (!isEmbeddingPreset(model))
        throw new Error(`Unknown model "${model}"\n${USAGE}`);
    const db = openTalks();
    if (!db)
        throw new Error("There is nothing to embed again yet: run `oh-my-mem index` first");
    await withLock(async () => {
        try {
            const { backupPath } = await reembed(db, { model, dbPath: CONFIG.dbPath });
            if (backupPath)
                console.log(`reembed: backup kept at ${backupPath}`);
        }
        catch (err) {
            throw new Error(`reembed failed: ${err instanceof Error ? err.message : err}\n` +
                "The previous index is still in place; run the same command again to go on.");
        }
    });
}
async function importAll(from) {
    await withLock(async () => {
        const { sessions, chunks, vectors } = await importLore(from);
        console.log(`Imported ${sessions} sessions, ${chunks} passages and ${vectors} vectors into ${CONFIG.dbPath}. Building the word index...`);
        await fillTalkWords(getDb(CONFIG.dbPath));
        console.log("Done.");
    });
}
async function withLock(run) {
    if (!acquireLock(CONFIG.home))
        throw new Error("Another indexing run is going on; try again when it has finished.");
    try {
        await run();
    }
    finally {
        releaseLock(CONFIG.home);
    }
}
