import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const home = mkdtempSync(join(tmpdir(), "omm-test-home-"));

export default defineConfig({
  test: {
    include: ["tests/node/**/*.test.ts"],
    maxWorkers: 3,
    env: {
      // No test may reach the real ~/.oh-my-mem, ~/.lore or conversations
      HOME: home,
      USERPROFILE: home,
      // Tests that index with the real embedder use the small legacy model so
      // they stay fast and do not download the larger default model.
      OMM_EMBED_MODEL: "e5-small",
      OMM_MODELS_DIR: join(import.meta.dirname, "node_modules", ".cache", "models"),
    },
    globalSetup: "tests/node/helpers/remove-home.ts",
    provide: { home },
  },
});
