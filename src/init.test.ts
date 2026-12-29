import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseRepoConfig } from "./config/index.js";
import {
  formatInitReport,
  REPO_TEMPLATE_FILES,
  resolveDefaultTemplatesDir,
  runInit,
} from "./init.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "add-kit-init-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("starter templates & runInit", () => {
  it("validates both templates/.add/config.yml and dogfooded .add/config.yml against parseRepoConfig", async () => {
    const templatesDir = resolveDefaultTemplatesDir();
    const rawTemplateConfig = await readFile(join(templatesDir, ".add/config.yml"), "utf8");
    const parsedTemplate = parseRepoConfig(rawTemplateConfig);

    expect(parsedTemplate.ciCheckName).toBe("ci");
    expect(parsedTemplate.requiredReviewCheckName).toBe("agent-review");
    expect(parsedTemplate.setup).toEqual(["npm ci"]);
    expect(parsedTemplate.verification).toEqual([
      "npm run check",
      "npm run typecheck",
      "npm test",
      "npm run build",
    ]);
    expect(parsedTemplate.autoReviewOnCiGreen).toBe(false);
    expect(parsedTemplate.autoFixOnCiFailure).toBe(false);
    expect(parsedTemplate.maxAutoFixAttempts).toBe(2);

    const repoConfigPath = join(templatesDir, "..", ".add/config.yml");
    const rawRepoConfig = await readFile(repoConfigPath, "utf8");
    const parsedRepo = parseRepoConfig(rawRepoConfig);
    expect(parsedRepo.ciCheckName).toBe("ci");
    expect(parsedRepo.requiredReviewCheckName).toBe("agent-review");
    expect(parsedRepo.setup).toEqual(["npm ci"]);
  });

  it("scaffolds all repo template files into a fresh directory", async () => {
    const targetDir = await makeTempDir();
    const result = await runInit({ repoPath: targetDir });

    expect(result.targetDir).toBe(targetDir);
    expect(result.created).toEqual([...REPO_TEMPLATE_FILES]);
    expect(result.overwritten).toEqual([]);
    expect(result.skipped).toEqual([]);

    const copiedConfig = await readFile(join(targetDir, ".add/config.yml"), "utf8");
    expect(parseRepoConfig(copiedConfig).ciCheckName).toBe("ci");

    const roleTable = await readFile(join(targetDir, "AGENTS.role-table.md"), "utf8");
    expect(roleTable).toContain(".add/roles/implementer.md");

    const report = formatInitReport(result);
    expect(report).toContain(`Created (${REPO_TEMPLATE_FILES.length}):`);
    expect(report).toContain("Next steps:");
  });

  it("skips existing files by default without overwriting custom content", async () => {
    const targetDir = await makeTempDir();
    const first = await runInit({ repoPath: targetDir });
    expect(first.created).toHaveLength(REPO_TEMPLATE_FILES.length);

    const customConfigPath = join(targetDir, ".add/config.yml");
    await writeFile(customConfigPath, "ciCheckName: custom-ci\n", "utf8");

    const second = await runInit({ repoPath: targetDir });
    expect(second.created).toEqual([]);
    expect(second.overwritten).toEqual([]);
    expect(second.skipped).toEqual([...REPO_TEMPLATE_FILES]);

    expect(await readFile(customConfigPath, "utf8")).toBe("ciCheckName: custom-ci\n");
    expect(formatInitReport(second)).toContain("pass --force to overwrite");
  });

  it("overwrites existing files when force is true", async () => {
    const targetDir = await makeTempDir();
    await runInit({ repoPath: targetDir });

    const customConfigPath = join(targetDir, ".add/config.yml");
    await writeFile(customConfigPath, "ciCheckName: custom-ci\n", "utf8");

    const forced = await runInit({ repoPath: targetDir, force: true });
    expect(forced.created).toEqual([]);
    expect(forced.overwritten).toEqual([...REPO_TEMPLATE_FILES]);
    expect(forced.skipped).toEqual([]);

    const restored = await readFile(customConfigPath, "utf8");
    expect(parseRepoConfig(restored).ciCheckName).toBe("ci");
    expect(formatInitReport(forced)).toContain(`Overwritten (${REPO_TEMPLATE_FILES.length}):`);
  });

  it("throws clear errors for missing, blank, or non-directory paths", async () => {
    await expect(runInit({ repoPath: "   " })).rejects.toThrow("Repository path is required");

    const missingPath = join(tmpdir(), "add-kit-definitely-missing-dir-xyz");
    await expect(runInit({ repoPath: missingPath })).rejects.toThrow(
      "Target repository path does not exist",
    );

    const tempDir = await makeTempDir();
    const filePath = join(tempDir, "not-a-dir.txt");
    await writeFile(filePath, "hello", "utf8");
    await expect(runInit({ repoPath: filePath })).rejects.toThrow(
      "Target repository path is not a directory",
    );
  });
});
