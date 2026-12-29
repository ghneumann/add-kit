import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createEmptyState,
  type DispatcherState,
  DispatcherStateSchema,
  type PullRequestState,
  type RepoState,
} from "./schema.js";

export const DEFAULT_MAX_PROCESSED_COMMENTS = 1_000;

export class StateStore {
  private readonly statePath: string;
  private state: DispatcherState = createEmptyState();
  private saveQueue: Promise<void> = Promise.resolve();

  constructor(statePath: string) {
    this.statePath = statePath;
  }

  async load(): Promise<DispatcherState> {
    try {
      const raw = await readFile(this.statePath, "utf8");
      const parsedJson: unknown = JSON.parse(raw);
      this.state = DispatcherStateSchema.parse(parsedJson);
      return this.state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.state = createEmptyState();
        return this.state;
      }
      throw error;
    }
  }

  /**
   * Serializes writes and persists atomically via temp file + rename.
   */
  save(): Promise<void> {
    const task = async (): Promise<void> => {
      const dir = dirname(this.statePath);
      await mkdir(dir, { recursive: true, mode: 0o700 });

      const tmpPath = `${this.statePath}.${process.pid}.${randomUUID()}.tmp`;
      const payload = `${JSON.stringify(this.state, null, 2)}\n`;

      try {
        await writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
        await rename(tmpPath, this.statePath);
      } catch (error) {
        await unlink(tmpPath).catch(() => undefined);
        throw error;
      }
    };

    const next = this.saveQueue.then(task, task);
    this.saveQueue = next.catch(() => undefined);
    return next;
  }

  getState(): DispatcherState {
    return this.state;
  }

  private getOrCreateRepo(repoSlug: string, nowIso: string = new Date().toISOString()): RepoState {
    const existing = this.state.repos[repoSlug];
    if (existing) {
      return existing;
    }
    const created: RepoState = {
      commentWatermark: nowIso,
      processedCommentIds: [],
      issues: {},
      pullRequests: {},
    };
    this.state.repos[repoSlug] = created;
    return created;
  }

  /**
   * Returns existing watermark for repo, or seeds it to `now` on first boot
   * so historical comments are never replayed.
   */
  ensureRepoWatermark(repoSlug: string, now: Date = new Date()): string {
    return this.getOrCreateRepo(repoSlug, now.toISOString()).commentWatermark;
  }

  /**
   * Advances the repo comment watermark strictly forward.
   */
  advanceRepoWatermark(repoSlug: string, isoTimestamp: string): string {
    const repo = this.getOrCreateRepo(repoSlug, isoTimestamp);
    const currentMs = Date.parse(repo.commentWatermark);
    const candidateMs = Date.parse(isoTimestamp);
    if (!Number.isFinite(candidateMs)) {
      throw new Error(`Invalid ISO timestamp for watermark: "${isoTimestamp}"`);
    }
    if (!Number.isFinite(currentMs) || candidateMs > currentMs) {
      repo.commentWatermark = isoTimestamp;
    }
    return repo.commentWatermark;
  }

  hasProcessedComment(repoSlug: string, commentId: number): boolean {
    const repo = this.state.repos[repoSlug];
    if (!repo) {
      return false;
    }
    return repo.processedCommentIds.includes(commentId);
  }

  markCommentProcessed(
    repoSlug: string,
    commentId: number,
    maxIds: number = DEFAULT_MAX_PROCESSED_COMMENTS,
  ): void {
    const repo = this.getOrCreateRepo(repoSlug);
    if (!repo.processedCommentIds.includes(commentId)) {
      repo.processedCommentIds.push(commentId);
    }
    if (repo.processedCommentIds.length > maxIds) {
      repo.processedCommentIds.splice(0, repo.processedCommentIds.length - maxIds);
    }
  }

  getPlannerConversationId(repoSlug: string, issueNumber: number): string | undefined {
    return this.state.repos[repoSlug]?.issues[String(issueNumber)]?.plannerConversationId;
  }

  setPlannerConversationId(repoSlug: string, issueNumber: number, conversationId: string): void {
    const repo = this.getOrCreateRepo(repoSlug);
    const key = String(issueNumber);
    const existing = repo.issues[key] ?? {};
    repo.issues[key] = { ...existing, plannerConversationId: conversationId };
  }

  getPullRequestState(repoSlug: string, prNumber: number): PullRequestState | undefined {
    return this.state.repos[repoSlug]?.pullRequests[String(prNumber)];
  }

  updatePullRequestState(
    repoSlug: string,
    prNumber: number,
    patch: Partial<PullRequestState>,
  ): PullRequestState {
    const repo = this.getOrCreateRepo(repoSlug);
    const key = String(prNumber);
    const updated: PullRequestState = {
      ...(repo.pullRequests[key] ?? {}),
      ...patch,
    };
    repo.pullRequests[key] = updated;
    return updated;
  }

  deletePullRequestState(repoSlug: string, prNumber: number): void {
    const repo = this.state.repos[repoSlug];
    if (!repo) {
      return;
    }
    delete repo.pullRequests[String(prNumber)];
  }

  findPullRequestByIssue(
    repoSlug: string,
    issueNumber: number,
  ): { prNumber: number; state: PullRequestState } | undefined {
    const repo = this.state.repos[repoSlug];
    if (!repo) {
      return undefined;
    }
    for (const [key, prState] of Object.entries(repo.pullRequests)) {
      if (prState.issueNumber === issueNumber) {
        return { prNumber: Number.parseInt(key, 10), state: prState };
      }
    }
    return undefined;
  }

  findPullRequestByBranch(
    repoSlug: string,
    branchName: string,
  ): { prNumber: number; state: PullRequestState } | undefined {
    const repo = this.state.repos[repoSlug];
    if (!repo) {
      return undefined;
    }
    for (const [key, prState] of Object.entries(repo.pullRequests)) {
      if (prState.branchName === branchName) {
        return { prNumber: Number.parseInt(key, 10), state: prState };
      }
    }
    return undefined;
  }

  getBotUserId(slug: string): number | undefined {
    return this.state.botUserIds[slug];
  }

  setBotUserId(slug: string, userId: number): void {
    this.state.botUserIds[slug] = userId;
  }

  getInstallationId(appSlug: string, repoSlug: string): number | undefined {
    return this.state.installationIds[`${appSlug}:${repoSlug}`];
  }

  setInstallationId(appSlug: string, repoSlug: string, installationId: number): void {
    this.state.installationIds[`${appSlug}:${repoSlug}`] = installationId;
  }
}
