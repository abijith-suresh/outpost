import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** Holds the fixture repositories that tests copy. */
    templates: string;
  }
}

export default function setup(project: TestProject) {
  const templates = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "outpost-templates-")));
  project.provide("templates", templates);
  return () => rmSync(templates, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
