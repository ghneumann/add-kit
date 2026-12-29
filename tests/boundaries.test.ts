import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = resolve(import.meta.dirname, "..", "src");

interface LayerRule {
  dir: string;
  allowExternal: readonly string[];
  allowSiblingDirs: readonly string[];
  allowRelativeOnly: boolean;
}

const LAYER_RULES: readonly LayerRule[] = [
  {
    dir: "config",
    allowExternal: ["zod", "yaml", "node:fs/promises", "node:path", "node:os"],
    allowSiblingDirs: [],
    allowRelativeOnly: false,
  },
  {
    dir: "commands",
    allowExternal: [],
    allowSiblingDirs: [],
    allowRelativeOnly: true,
  },
  {
    dir: "state",
    allowExternal: ["zod", "node:fs/promises", "node:path", "node:crypto"],
    allowSiblingDirs: [],
    allowRelativeOnly: false,
  },
  {
    dir: "roles",
    allowExternal: [],
    allowSiblingDirs: ["config", "commands"],
    allowRelativeOnly: false,
  },
  {
    dir: "github",
    allowExternal: ["@octokit/app", "@octokit/rest", "node:fs/promises"],
    allowSiblingDirs: ["config"],
    allowRelativeOnly: false,
  },
  {
    dir: "executor",
    allowExternal: ["zod", "node:child_process", "node:fs/promises", "node:path"],
    allowSiblingDirs: ["config", "roles"],
    allowRelativeOnly: false,
  },
  {
    dir: "dispatcher",
    allowExternal: ["node:child_process", "node:fs/promises", "node:path"],
    allowSiblingDirs: ["config", "commands", "state", "roles", "github", "executor"],
    allowRelativeOnly: false,
  },
];

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  for (const match of source.matchAll(regex)) {
    if (match[1]) {
      specs.push(match[1]);
    }
  }
  return specs;
}

describe("module dependency boundaries (AGENTS.md §4)", () => {
  for (const rule of LAYER_RULES) {
    it(`enforces allowed imports in src/${rule.dir}`, async () => {
      const layerPath = resolve(SRC_DIR, rule.dir);
      const entries = await readdir(layerPath);
      const sourceFiles = entries.filter(
        (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
      );
      expect(sourceFiles.length).toBeGreaterThan(0);

      for (const file of sourceFiles) {
        const content = await readFile(resolve(layerPath, file), "utf8");
        const specs = extractImportSpecifiers(content);

        for (const spec of specs) {
          if (spec.startsWith("./")) {
            continue;
          }
          if (spec.startsWith("../")) {
            expect(
              rule.allowRelativeOnly,
              `${rule.dir}/${file} forbids sibling import ${spec}`,
            ).toBe(false);
            const targetDir = spec.slice(3).split("/")[0] ?? "";
            expect(
              rule.allowSiblingDirs,
              `${rule.dir}/${file} may not import sibling layer "${targetDir}" (${spec})`,
            ).toContain(targetDir);
            continue;
          }

          expect(
            rule.allowExternal,
            `${rule.dir}/${file} has forbidden external/node import "${spec}"`,
          ).toContain(spec);
        }
      }
    });
  }
});
