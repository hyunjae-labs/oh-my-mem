import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
const IDLE_MS = 5 * 60_000;
/** A batch takes seconds even on a slow computer; after this long the process hangs. */
const SILENCE_MS = 2 * 60_000;
/**
 * Runs the embedding model in a child process that is ended when nothing was
 * embedded for a while, and started again by the next request.
 *
 * The MCP server lives as long as its Claude Code session, often for days, and
 * the loaded model takes 0.8 GB or more. Ending the process is the only way to
 * give that back: after pipeline.dispose() the memory stays with the process.
 */
export class EmbedderProcess {
    script;
    idleMs;
    silenceMs;
    child = null;
    pending = new Map();
    /** Presets whose model the current process has loaded. */
    loaded = new Set();
    lastId = 0;
    timer;
    constructor(script, idleMs = IDLE_MS, silenceMs = SILENCE_MS) {
        this.script = script;
        this.idleMs = idleMs;
        this.silenceMs = silenceMs;
    }
    /** Rejects when the model cannot be loaded, as the in-process embedder does. */
    async getEmbedder(preset) {
        await this.request(preset, []);
        return {
            preset,
            embed: async (text) => (await this.request(preset, [text]))[0],
            embedBatch: (texts, onProgress) => this.request(preset, texts, onProgress),
        };
    }
    request(preset, texts, onProgress) {
        return new Promise((resolve, reject) => {
            const message = { id: ++this.lastId, preset: preset.name, texts };
            this.send({ message, retried: false, resolve, reject, onProgress });
        });
    }
    send(request) {
        const { message } = request;
        let child;
        try {
            child = this.child ??= this.start();
        }
        catch (err) {
            request.reject(err instanceof Error ? err : new Error(String(err)));
            return;
        }
        this.pending.set(message.id, request);
        // Another request does not put off the limit for one that is already waiting
        if (this.pending.size === 1 || !this.loaded.has(message.preset))
            this.resetTimer(child);
        child.send(message, (err) => {
            if (err)
                this.failed(child, err.message);
        });
    }
    start() {
        const options = {
            serialization: "advanced", // passes Float32Array as it is
            // The server's stdout carries the MCP protocol, so nothing else may write to it
            stdio: ["ignore", "ignore", "inherit", "ipc"],
            execArgv: [],
            windowsHide: true,
        };
        const child = fork(fileURLToPath(this.script), options);
        child.on("message", (reply) => this.receive(child, reply));
        child.on("error", (err) => this.failed(child, err.message));
        child.on("exit", (code, signal) => this.failed(child, `it ended with ${signal ?? `code ${code}`}`));
        return child;
    }
    receive(child, reply) {
        const request = this.pending.get(reply.id);
        if (this.child !== child || !request)
            return;
        if (!("error" in reply))
            this.loaded.add(request.message.preset);
        if (!("done" in reply))
            this.pending.delete(reply.id);
        this.resetTimer(child);
        if ("done" in reply)
            request.onProgress?.(reply.done);
        else if ("error" in reply)
            request.reject(new Error(reply.error));
        // They arrive as views into one larger buffer. Copied, since callers store vector.buffer.
        else
            request.resolve(reply.vectors.map((vector) => new Float32Array(vector)));
    }
    /** The process ended by itself, or hangs. What waits for it is sent to a new one, once. */
    failed(child, reason) {
        if (this.child !== child)
            return; // stopped already
        this.stop(child);
        const waiting = [...this.pending.values()];
        this.pending.clear();
        for (const request of waiting) {
            if (request.retried)
                request.reject(new Error(`The embedding process failed: ${reason}`));
            else
                this.send({ ...request, retried: true });
        }
    }
    stop(child) {
        clearTimeout(this.timer);
        this.child = null;
        this.loaded.clear();
        child.kill("SIGKILL"); // it holds no state, and a normal exit aborts in onnxruntime's teardown
    }
    resetTimer(child) {
        clearTimeout(this.timer);
        if (this.pending.size === 0) {
            // At rest the process must not keep the server alive
            child.unref();
            child.channel?.unref();
            this.timer = setTimeout(() => this.stop(child), this.idleMs).unref();
            return;
        }
        child.ref();
        child.channel?.ref();
        // No limit while a model is loaded: the first time it is downloaded, without a word from the process
        if ([...this.pending.values()].every(({ message }) => this.loaded.has(message.preset))) {
            this.timer = setTimeout(() => this.failed(child, `no answer for ${this.silenceMs / 1000} s`), this.silenceMs);
        }
    }
}
