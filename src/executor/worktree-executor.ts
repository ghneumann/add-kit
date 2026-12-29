import { mkdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { runAgy } from "./agy-runner.js";
import { buildSanitizedEnv } from "./env.js";
import { runProcess } from "./process.js";
import type {
  AgentRunResult,
  CleanupPolicy,
  Executor,
  ExecutorJob,
  PreparedWorkspace,
} from "./types.js";

export interface WorktreeExecutorOptions {
  agyBinary: string;
  baseEnv?: NodeJS.ProcessEnv;
  killGraceMs?: number;
  safetyTimeoutBufferMs?: number;
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "work";
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function execGit(
  args: readonly string[],
  options: { cwd?: string; signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const result = await runProcess("git", args, {
    cwd: options.cwd,
    env: options.env ?? buildSanitizedEnv(),
    signal: options.signal,
  });
  if (result.aborted) {
    const error = new Error("git command aborted");
    error.name = "AbortError";
    throw error;
  }
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
  return result.stdout.trim();
}

export class WorktreeExecutor implements Executor {
  private readonly agyBinary: string;
  private readonly baseEnv?: NodeJS.ProcessEnv;
  private readonly killGraceMs?: number;
  private readonly safetyTimeoutBufferMs?: number;

  constructor(options: WorktreeExecutorOptions) {
    this.agyBinary = options.agyBinary;
    this.baseEnv = options.baseEnv;
    this.killGraceMs = options.killGraceMs;
    this.safetyTimeoutBufferMs = options.safetyTimeoutBufferMs;
  }

  async prepareWorkspace(job: ExecutorJob, signal?: AbortSignal): Promise<PreparedWorkspace> {
    await mkdir(job.worktreesDir, { recursive: true });

    if (job.role !== "implementer") {
      const dirName = `${sanitizeSegment(job.role)}-${sanitizeSegment(job.id)}-${Date.now()}`;
      const worktreePath = resolve(job.worktreesDir, dirName);
      await execGit(
        ["-C", job.localRepoPath, "worktree", "add", "--detach", worktreePath, job.ref],
        {
          signal,
        },
      );
      const baseCommitSha = await execGit(["-C", worktreePath, "rev-parse", "HEAD"], { signal });
      return {
        kind: "ephemeral",
        path: worktreePath,
        localRepoPath: job.localRepoPath,
        baseCommitSha,
        isNew: true,
      };
    }

    const branchName = job.ref;
    const defaultWorktreePath = resolve(job.worktreesDir, sanitizeSegment(branchName));
    const worktreePath = job.existingWorktreePath
      ? resolve(job.existingWorktreePath)
      : defaultWorktreePath;

    let isNew = true;
    const exists = await pathExists(worktreePath);

    if (exists && !job.createBranchFromBase) {
      isNew = false;
      const targetRef = `origin/${branchName}`;
      await execGit(["-C", worktreePath, "checkout", "-B", branchName, targetRef], { signal });
      await execGit(["-C", worktreePath, "reset", "--hard", targetRef], { signal });
    } else {
      if (exists) {
        await this.pruneWorktree(job.localRepoPath, worktreePath);
      }
      const startPoint = job.createBranchFromBase
        ? (job.baseRef ?? "origin/main")
        : `origin/${branchName}`;
      await execGit(
        ["-C", job.localRepoPath, "worktree", "add", "-B", branchName, worktreePath, startPoint],
        { signal },
      );
    }

    if (job.gitIdentity) {
      await execGit(["-C", job.localRepoPath, "config", "extensions.worktreeConfig", "true"], {
        signal,
      });
      await execGit(
        ["-C", worktreePath, "config", "--worktree", "user.name", job.gitIdentity.name],
        { signal },
      );
      await execGit(
        ["-C", worktreePath, "config", "--worktree", "user.email", job.gitIdentity.email],
        { signal },
      );
    }

    if (isNew && job.setupCommands && job.setupCommands.length > 0) {
      const setupEnv = buildSanitizedEnv(this.baseEnv);
      for (const command of job.setupCommands) {
        const result = await runProcess("/bin/sh", ["-lc", command], {
          cwd: worktreePath,
          env: setupEnv,
          signal,
          killGraceMs: this.killGraceMs,
        });
        if (result.aborted) {
          const error = new Error(`Setup command aborted: ${command}`);
          error.name = "AbortError";
          throw error;
        }
        if (result.exitCode !== 0) {
          const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`;
          throw new Error(`Setup command failed ("${command}"): ${detail.slice(0, 600)}`);
        }
      }
    }

    const baseCommitSha = await execGit(["-C", worktreePath, "rev-parse", "HEAD"], { signal });

    return {
      kind: "persistent",
      path: worktreePath,
      localRepoPath: job.localRepoPath,
      branchName,
      baseCommitSha,
      isNew,
    };
  }

  runAgent(
    job: ExecutorJob,
    workspace: PreparedWorkspace,
    signal?: AbortSignal,
  ): Promise<AgentRunResult> {
    return runAgy(job, workspace, signal, {
      agyBinary: this.agyBinary,
      baseEnv: this.baseEnv,
      killGraceMs: this.killGraceMs,
      safetyTimeoutBufferMs: this.safetyTimeoutBufferMs,
    });
  }

  async cleanupWorkspace(workspace: PreparedWorkspace, policy: CleanupPolicy): Promise<void> {
    if (policy === "never") {
      return;
    }
    if (policy === "ephemeral-only" && workspace.kind !== "ephemeral") {
      return;
    }
    await this.pruneWorktree(workspace.localRepoPath, workspace.path);
  }

  async pruneWorktree(localRepoPath: string, worktreePath: string): Promise<void> {
    const resolvedPath = resolve(worktreePath);
    try {
      await execGit(["-C", localRepoPath, "worktree", "remove", "--force", resolvedPath]);
    } catch {
      await rm(resolvedPath, { recursive: true, force: true }).catch(() => undefined);
    }
    await execGit(["-C", localRepoPath, "worktree", "prune"]).catch(() => undefined);
  }
}
