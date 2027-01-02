import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";

// ── Embedding model presets ───────────────────────────────────────────────

export interface EmbeddingPreset {
  /** Preset name (stored in the DB meta table and accepted by OMM_EMBED_MODEL). */
  name: string;
  /** Hugging Face model id loaded by transformers.js. */
  modelId: string;
  /** ONNX weight variant. */
  dtype: "fp32" | "q8";
  /** Pooling strategy (must match the model's sentence-transformers config). */
  pooling: "mean" | "cls";
  /** Prefix prepended to search queries before embedding. */
  queryPrefix: string;
  /** Prefix prepended to stored chunks before embedding. */
  passagePrefix: string;
  /** Embedding dimension (declared in the vec0 table). */
  dimensions: number;
  /** Max tokens the model reads; longer inputs are truncated by the tokenizer. */
  maxTokens: number;
  /** Target chunk size in estimated tokens (see estimateTokens). */
  chunkTokens: number;
  /** Texts per forward pass during indexing. */
  batchSize: number;
}

export const EMBEDDING_PRESETS: Record<string, EmbeddingPreset> = {
  // Model of lore <= 0.3.x, still in databases imported from it. Settings are kept exactly as before.
  // Note: chunks (~1000 estimated tokens) are longer than the 512 tokens it reads.
  "e5-small": {
    name: "e5-small",
    modelId: "Xenova/multilingual-e5-small",
    dtype: "q8",
    pooling: "mean",
    queryPrefix: "query: ",
    passagePrefix: "passage: ",
    dimensions: 384,
    maxTokens: 512,
    chunkTokens: 1000,
    batchSize: 32,
  },
  // IBM Granite Embedding 97M multilingual R2 (ONNX export). The q8 export is
  // broken, so fp32 is used. Uses CLS pooling and no prefixes. Reads 2048 tokens,
  // which at batch size > 1 needs a lot of memory, so it embeds one text at a time.
  "granite-97m-r2": {
    name: "granite-97m-r2",
    modelId: "philipp-zettl/granite-embedding-97m-multilingual-r2-ONNX",
    dtype: "fp32",
    pooling: "cls",
    queryPrefix: "",
    passagePrefix: "",
    dimensions: 384,
    maxTokens: 2048,
    chunkTokens: 1000,
    batchSize: 1,
  },
};

/** Model used for new databases when nothing else is configured. */
export const DEFAULT_EMBEDDING_MODEL = "granite-97m-r2";
/** Model that built every database that has no embedding_model meta key. */
export const LEGACY_EMBEDDING_MODEL = "e5-small";

export function isEmbeddingPreset(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(EMBEDDING_PRESETS, name);
}

export function getEmbeddingPreset(name: string): EmbeddingPreset {
  if (!isEmbeddingPreset(name)) {
    throw new Error(
      `Unknown embedding model "${name}". Available: ${Object.keys(EMBEDDING_PRESETS).join(", ")}`
    );
  }
  return EMBEDDING_PRESETS[name];
}

/**
 * The model the user asks for: OMM_EMBED_MODEL env, then `embedding_model`
 * in ~/.oh-my-mem/config.json, then DEFAULT_EMBEDDING_MODEL. Unknown names are
 * reported on stderr and ignored, and so is a config.json that cannot be read:
 * search must go on without it.
 */
export function resolveRequestedEmbeddingModel(): string {
  const fromEnv = process.env.OMM_EMBED_MODEL?.trim();
  if (fromEnv) {
    if (isEmbeddingPreset(fromEnv)) return fromEnv;
    console.error(
      `[oh-my-mem] Ignoring unknown OMM_EMBED_MODEL="${fromEnv}". Available: ${Object.keys(EMBEDDING_PRESETS).join(", ")}`
    );
  }
  let fromConfig: string | undefined;
  try {
    fromConfig = loadUserConfig().embedding_model?.trim();
  } catch (err) {
    console.error(`[oh-my-mem] ${err instanceof Error ? err.message : err}`);
  }
  if (fromConfig) {
    if (isEmbeddingPreset(fromConfig)) return fromConfig;
    console.error(
      `[oh-my-mem] Ignoring unknown embedding_model="${fromConfig}" in config.json. Available: ${Object.keys(EMBEDDING_PRESETS).join(", ")}`
    );
  }
  return DEFAULT_EMBEDDING_MODEL;
}

/** A path from the settings, where "~" is not replaced by a shell. */
function withHome(path: string | undefined): string | undefined {
  return path?.replace(/^~(?=$|[\\/])/, homedir());
}

export const CONFIG = {
  get home() { return withHome(process.env.OMM_HOME) || join(homedir(), ".oh-my-mem"); },
  get dbPath() { return withHome(process.env.OMM_TALKS_DB) || join(this.home, "talks.db"); },
  /** Written by the Python half; see docs/DATA.md. */
  get memoryDb() { return join(this.home, "memory.db"); },
  /** Outside the plugin folder, which is a new one after every update. */
  get modelsDir() { return withHome(process.env.OMM_MODELS_DIR) || join(this.home, "models"); },
  /** The database of lore, the plugin that this one takes the place of. */
  get loreDb() { return process.env.LORE_DB || join(process.env.LORE_DIR || join(homedir(), ".lore"), "lore.db"); },
  get claudeProjectsDir() { return process.env.CLAUDE_PROJECTS_DIR || join(homedir(), ".claude", "projects"); },
  get codexSessionsDir() {
    return process.env.CODEX_SESSIONS_DIR || join(homedir(), ".codex", "sessions");
  },
  /** Google Antigravity CLI (agy) data directory (holds conversations/*.db). */
  get agyDir() {
    return process.env.AGY_DIR || join(homedir(), ".gemini", "antigravity-cli");
  },
  /** Upper bound for chunk size; presets may use a smaller chunkTokens. */
  maxChunkTokens: 1000,
  shortTurnThreshold: 50,
} as const;

// ── User config (persisted in ~/.oh-my-mem/config.json) ───────────────────────

export interface UserConfig {
  excluded_projects: string[];
  /** Embedding preset for new databases and for `oh-my-mem reembed`. */
  embedding_model?: string;
  /** Explicit user opt-in to download the ~400 MB Hugging Face embedding model. */
  model_download?: boolean;
  /** Explicit user opt-in for detached background model calls. */
  background_calls?: boolean;
}

const DEFAULT_USER_CONFIG: UserConfig = {
  excluded_projects: [],
};

function getConfigPath(): string {
  return join(CONFIG.home, "config.json");
}

function parseBoolFlag(value: string | undefined): boolean | undefined {
  const text = value?.trim().toLowerCase();
  if (text === "1" || text === "true" || text === "yes" || text === "on") return true;
  if (text === "0" || text === "false" || text === "no" || text === "off") return false;
  return undefined;
}

/** Whether the user has explicitly opted into downloading the ~400 MB embedding model. */
export function isModelDownloadAllowed(): boolean {
  const fromEnv =
    parseBoolFlag(process.env.OMM_MODEL_DOWNLOAD) ??
    parseBoolFlag(process.env.CLAUDE_PLUGIN_OPTION_MODEL_DOWNLOAD);
  if (fromEnv !== undefined) return fromEnv;
  try {
    return loadUserConfig().model_download === true;
  } catch {
    return false;
  }
}

/** Whether the preset's ONNX model files are already present on disk (no network download needed). */
export function isModelCached(preset: EmbeddingPreset): boolean {
  const dir = join(CONFIG.modelsDir, preset.modelId);
  const onnxDir = join(dir, "onnx");
  if (!existsSync(join(dir, "config.json")) || !existsSync(onnxDir)) return false;
  try {
    return readdirSync(onnxDir, { recursive: true, encoding: "utf-8" }).some((name) => name.endsWith(".onnx"));
  } catch {
    return false;
  }
}

/**
 * Throws when config.json is there but cannot be read: taking that for "nothing is
 * excluded" would index the excluded projects, and the next save would lose the list.
 */
export function loadUserConfig(): UserConfig {
  try {
    const raw = readFileSync(getConfigPath(), "utf-8");
    const parsed = JSON.parse(raw);
    const excluded = parsed.excluded_projects ?? [];
    if (!Array.isArray(excluded)) throw new Error("excluded_projects is not a list");
    const config: UserConfig = { excluded_projects: excluded };
    if (typeof parsed.embedding_model === "string") {
      config.embedding_model = parsed.embedding_model;
    }
    if (typeof parsed.model_download === "boolean") {
      config.model_download = parsed.model_download;
    }
    if (typeof parsed.background_calls === "boolean") {
      config.background_calls = parsed.background_calls;
    }
    return config;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_USER_CONFIG, excluded_projects: [] };
    throw new Error(`Cannot read ${getConfigPath()}: ${err instanceof Error ? err.message : err}. Correct the file and try again.`);
  }
}

export function saveUserConfig(config: UserConfig): void {
  const dir = CONFIG.home;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Written next to it and renamed, so that a crash cannot leave half a file
  let path = getConfigPath();
  try { path = realpathSync(path); } catch { /* not there yet */ }
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}
