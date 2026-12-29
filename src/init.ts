import { access, copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHomePath } from "./config/index.js";

export const REPO_TEMPLATE_FILES = [
  ".add/config.yml",
  ".add/roles/architect.md",
  ".add/roles/pairing.md",
  ".add/roles/planner.md",
  ".add/roles/implementer.md",
  ".add/roles/reviewer.md",
  ".github/ISSUE_TEMPLATE/task.yml",
  ".github/pull_request_template.md",
  "AGENTS.role-table.md",
] as const;

export interface RunInitOptions {
  repoPath: string;
  force?: boolean;
  templatesDir?: string;
}

export interface InitResult {
  targetDir: string;
  created: string[];
  overwritten: string[];
  skipped: string[];
}

export function resolveDefaultTemplatesDir(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return resolve(currentDir, "..", "templates");
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function assertDirectory(dirPath: string, label: string): Promise<void> {
  let stats: Awaited<ReturnType<typeof stat>>;
  try {
    stats = await stat(dirPath);
  } catch {
    throw new Error(`${label} does not exist: ${dirPath}`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`${label} is not a directory: ${dirPath}`);
  }
}

export async function runInit(options: RunInitOptions): Promise<InitResult> {
  const rawRepoPath = options.repoPath.trim();
  if (!rawRepoPath) {
    throw new Error("Repository path is required.");
  }

  const targetDir = resolveHomePath(rawRepoPath);
  await assertDirectory(targetDir, "Target repository path");

  const templatesDir = options.templatesDir
    ? resolve(options.templatesDir)
    : resolveDefaultTemplatesDir();
  await assertDirectory(templatesDir, "Templates directory");

  const force = options.force ?? false;
  const created: string[] = [];
  const overwritten: string[] = [];
  const skipped: string[] = [];

  for (const relPath of REPO_TEMPLATE_FILES) {
    const srcPath = join(templatesDir, relPath);
    const destPath = join(targetDir, relPath);
    const exists = await pathExists(destPath);

    if (exists && !force) {
      skipped.push(relPath);
      continue;
    }

    await mkdir(dirname(destPath), { recursive: true });
    await copyFile(srcPath, destPath);

    if (exists) {
      overwritten.push(relPath);
    } else {
      created.push(relPath);
    }
  }

  return { targetDir, created, overwritten, skipped };
}

export function formatInitReport(result: InitResult): string {
  const lines: string[] = [`Initialized add-kit starter templates in ${result.targetDir}`];

  if (result.created.length > 0) {
    lines.push("", `Created (${result.created.length}):`);
    for (const file of result.created) {
      lines.push(`  + ${file}`);
    }
  }

  if (result.overwritten.length > 0) {
    lines.push("", `Overwritten (${result.overwritten.length}):`);
    for (const file of result.overwritten) {
      lines.push(`  ~ ${file}`);
    }
  }

  if (result.skipped.length > 0) {
    lines.push("", `Skipped existing (${result.skipped.length}, pass --force to overwrite):`);
    for (const file of result.skipped) {
      lines.push(`  - ${file}`);
    }
  }

  lines.push(
    "",
    "Next steps:",
    "  1. Review .add/config.yml (setup, verification, check names) and customize .add/roles/*.md.",
    "  2. Merge AGENTS.role-table.md into your repository's AGENTS.md (then delete AGENTS.role-table.md).",
    "  3. Commit and merge these files to your default branch (loaded from origin/<defaultBranch>).",
    "  4. Install your 3 GitHub Apps on the repo, add it to ~/.config/add-kit/config.yaml, and run `add-kit doctor`.",
  );

  return lines.join("\n");
}
