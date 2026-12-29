import type { DispatchedRole } from "../config/index.js";

export type WorkspaceKind = "ephemeral" | "persistent";

export type CleanupPolicy = "always" | "ephemeral-only" | "never";

export interface GitIdentity {
  name: string;
  email: string;
}

export interface ExecutorJob {
  id: string;
  role: DispatchedRole;
  repoSlug: string;
  localRepoPath: string;
  worktreesDir: string;
  /** Branch name (for persistent implementer worktrees) or commit/ref SHA (for ephemeral). */
  ref: string;
  /** Base ref used when creating a brand-new branch for `/implement` (e.g. `origin/main`). */
  baseRef?: string;
  createBranchFromBase?: boolean;
  existingWorktreePath?: string;
  setupCommands?: readonly string[];
  gitIdentity?: GitIdentity;
  prompt: string;
  model: string;
  timeout: string;
  antigravityProject?: string;
  effort?: string;
  jsonSchemaPath?: string;
  resumeConversationId?: string;
}

export interface PreparedWorkspace {
  kind: WorkspaceKind;
  path: string;
  localRepoPath: string;
  branchName?: string;
  baseCommitSha: string;
  isNew: boolean;
}

export interface AgentRunResult {
  conversationId: string;
  status: string;
  response: string;
  durationSeconds?: number;
  numTurns?: number;
  resumedFallback: boolean;
}

export interface Executor {
  prepareWorkspace(job: ExecutorJob, signal?: AbortSignal): Promise<PreparedWorkspace>;
  runAgent(
    job: ExecutorJob,
    workspace: PreparedWorkspace,
    signal?: AbortSignal,
  ): Promise<AgentRunResult>;
  cleanupWorkspace(workspace: PreparedWorkspace, policy: CleanupPolicy): Promise<void>;
  pruneWorktree(localRepoPath: string, worktreePath: string): Promise<void>;
}
