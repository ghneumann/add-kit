import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const PLUGIN_DIR = resolve(import.meta.dirname, "..", "plugin");
const EXPECTED_ROLES = ["architect", "pairing", "planner", "implementer", "reviewer"] as const;

interface PluginManifest {
  name?: unknown;
  description?: unknown;
  suggestedPrompts?: unknown;
}

interface SkillFrontmatter {
  name?: unknown;
  description?: unknown;
}

function splitFrontmatter(markdown: string): { frontmatter: SkillFrontmatter; body: string } {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match || match[1] === undefined || match[2] === undefined) {
    throw new Error("SKILL.md is missing valid YAML frontmatter delimited by ---");
  }
  const parsed = parseYaml(match[1]);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("SKILL.md frontmatter must parse to a YAML object");
  }
  return {
    frontmatter: parsed as SkillFrontmatter,
    body: match[2],
  };
}

describe("global Antigravity plugin", () => {
  it("has a valid plugin.json manifest", async () => {
    const raw = await readFile(resolve(PLUGIN_DIR, "plugin.json"), "utf8");
    const manifest = JSON.parse(raw) as PluginManifest;

    expect(manifest.name).toBe("add-kit");
    expect(typeof manifest.description).toBe("string");
    expect((manifest.description as string).trim().length).toBeGreaterThan(0);

    if (manifest.suggestedPrompts !== undefined) {
      expect(Array.isArray(manifest.suggestedPrompts)).toBe(true);
      expect((manifest.suggestedPrompts as unknown[]).length).toBeLessThanOrEqual(3);
    }
  });

  for (const role of EXPECTED_ROLES) {
    const skillName = `add-${role}`;

    it(`defines ${skillName}/SKILL.md with valid frontmatter and mandatory context loading`, async () => {
      const skillPath = resolve(PLUGIN_DIR, "skills", skillName, "SKILL.md");
      const content = await readFile(skillPath, "utf8");
      const { frontmatter, body } = splitFrontmatter(content);

      expect(frontmatter.name).toBe(skillName);
      expect(typeof frontmatter.description).toBe("string");
      expect((frontmatter.description as string).trim().length).toBeGreaterThan(0);

      expect(body).toContain("AGENTS.md");
      expect(body).toContain(".add/config.yml");
      expect(body).toContain(`.add/roles/${role}.md`);
    });
  }
});
