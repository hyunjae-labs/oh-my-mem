import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBEDDING_PRESETS } from "../../src/config.js";
import { cleanText, embedAll, getEmbedder, ModelDownloadNotConfirmedError, resolveDevice, type DeviceProbe } from "../../src/embedder/index.js";

beforeAll(() => {
  process.env.OMM_MODEL_DOWNLOAD = "1";
});

afterAll(() => {
  delete process.env.OMM_MODEL_DOWNLOAD;
});

describe("Embedder", () => {
  it("embeds a single text and returns 384d vector", async () => {
    const embedder = await getEmbedder(EMBEDDING_PRESETS["e5-small"]);
    const result = await embedder.embed("passage: Hello world");
    expect(result).toBeInstanceOf(Float32Array);
    expect(result.length).toBe(384);
  }, 60000);

  it("embeds a batch of texts", async () => {
    const embedder = await getEmbedder(EMBEDDING_PRESETS["e5-small"]);
    const results = await embedder.embedBatch([
      "passage: First text",
      "passage: Second text"
    ]);
    expect(results.length).toBe(2);
    expect(results[0].length).toBe(384);
    expect(results[1].length).toBe(384);
  }, 60000);

  it("produces different vectors for different semantic content", async () => {
    const embedder = await getEmbedder(EMBEDDING_PRESETS["e5-small"]);
    const a = await embedder.embed("query: authentication middleware");
    const b = await embedder.embed("query: banana bread recipe");
    // Cosine similarity should be low for unrelated content
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i]; normA += a[i] * a[i]; normB += b[i] * b[i];
    }
    const similarity = dot / (Math.sqrt(normA) * Math.sqrt(normB));
    expect(similarity).toBeLessThan(0.8);
  }, 60000);

  it("produces similar vectors for related content", async () => {
    const embedder = await getEmbedder(EMBEDDING_PRESETS["e5-small"]);
    const a = await embedder.embed("query: fix authentication bug");
    const b = await embedder.embed("query: repair auth issue");
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i]; normA += a[i] * a[i]; normB += b[i] * b[i];
    }
    const similarity = dot / (Math.sqrt(normA) * Math.sqrt(normB));
    expect(similarity).toBeGreaterThan(0.7);
  }, 60000);
});

describe("text that a tokenizer cannot read", () => {
  it("loses its control characters and half characters, and nothing else", () => {
    expect(cleanText("a\x00b\x0bc\x1b[0m\x7f\td\ne\ud83d")).toBe("a b c [0m \td\ne\ufffd");
    expect(cleanText("한글 😀 é")).toBe("한글 😀 é");
  });

  it("is embedded, alone and in a batch", async () => {
    const embedder = await getEmbedder(EMBEDDING_PRESETS["e5-small"]);
    const [bad, good] = await embedder.embedBatch(["passage: a\x0bb \ud83d", "passage: a b"]);
    expect(bad).toHaveLength(384);
    expect(good).toHaveLength(384);
    expect([...(await embedder.embed("query: \x0b"))].every(Number.isFinite)).toBe(true);
  }, 60000);

  const run = async (texts: string[]) => {
    if (texts.includes("bad")) throw new Error("Cannot convert undefined to a BigInt");
    return texts.map((text) => new Float32Array([text.trim().length]));
  };

  it("does not take the others of its batch with it", async () => {
    expect(await embedAll(run, ["one", "bad", "three"])).toEqual([3, 0, 5].map((n) => new Float32Array([n])));
  });

  it("is not blamed when the model itself fails", async () => {
    await expect(embedAll(async () => { throw new Error("no memory"); }, ["one", "two"])).rejects.toThrow("no memory");
  });
});

describe("resolveDevice", () => {
  const linux = (hasNvidiaDriver: boolean, hasCudaLibs: boolean): DeviceProbe => ({
    platform: "linux", arch: "x64", hasNvidiaDriver, hasCudaLibs,
  });

  it("uses CPU on Linux without an NVIDIA driver (no CUDA attempt)", () => {
    expect(resolveDevice(undefined, linux(false, false))).toEqual({ device: "cpu" });
    expect(resolveDevice("auto", linux(false, false))).toEqual({ device: "cpu" });
  });

  it("uses CPU with a hint when the driver is there but CUDA libraries are missing", () => {
    const r = resolveDevice(undefined, linux(true, false));
    expect(r.device).toBe("cpu");
    expect(r.warning).toContain("OMM_DEVICE=cuda");
  });

  it("uses CUDA when driver and libraries are present", () => {
    expect(resolveDevice(undefined, linux(true, true))).toEqual({ device: "cuda" });
  });

  it("uses CPU on macOS", () => {
    expect(resolveDevice(undefined, { platform: "darwin", arch: "arm64", hasNvidiaDriver: false, hasCudaLibs: false }))
      .toEqual({ device: "cpu" });
  });

  it("honours an explicit OMM_DEVICE", () => {
    expect(resolveDevice("cuda", linux(false, false))).toEqual({ device: "cuda" });
    expect(resolveDevice(" CPU ", linux(true, true))).toEqual({ device: "cpu" });
  });

  it("blocks remote download when model is not cached and user has not opted in", async () => {
    const emptyModels = mkdtempSync(join(tmpdir(), "omm-empty-models-"));
    const prevDownload = process.env.OMM_MODEL_DOWNLOAD;
    const prevModels = process.env.OMM_MODELS_DIR;
    try {
      process.env.OMM_MODEL_DOWNLOAD = "0";
      process.env.OMM_MODELS_DIR = emptyModels;
      await expect(getEmbedder({ ...EMBEDDING_PRESETS["e5-small"], name: "uncached-e5-test" })).rejects.toBeInstanceOf(
        ModelDownloadNotConfirmedError
      );
    } finally {
      if (prevDownload === undefined) delete process.env.OMM_MODEL_DOWNLOAD;
      else process.env.OMM_MODEL_DOWNLOAD = prevDownload;
      if (prevModels === undefined) delete process.env.OMM_MODELS_DIR;
      else process.env.OMM_MODELS_DIR = prevModels;
      rmSync(emptyModels, { recursive: true, force: true });
    }
  });
});
