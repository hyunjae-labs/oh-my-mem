import { rmSync } from "node:fs";
import type { TestProject } from "vitest/node";

export default function setup(project: TestProject): () => void {
  const home = project.getProvidedContext().home as string;
  return () => rmSync(home, { recursive: true, force: true });
}

declare module "vitest" {
  export interface ProvidedContext {
    home: string;
  }
}
