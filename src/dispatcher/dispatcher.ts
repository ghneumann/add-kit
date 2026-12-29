import {
  type AppSlugs,
  isAllowedActor,
  isBotAuthor,
  type ParsedCommand,
  parseCommand,
} from "../commands/index.js";
import {
  type DispatchedRole,
  type LocalRepoConfig,
  parseRepoConfig,
  type RepoConfig,
  resolveEffectiveAutoTriggers,
} from "../config/index.js";
import {
  getImplementerSchemaPath,
  getReviewerSchemaPath,
  ImplementerOutputSchema,
  type PreparedWorkspace,
  parseStructuredJson,
  ReviewerOutputSchema,
} from "../executor/index.js";
import type { CheckRunSummary, IssueCommentEvent } from "../github/index.js";
import {
  buildImplementerPrompt,
  buildPlannerPrompt,
  buildReviewerPrompt,
  type RoleIssueThread,
} from "../roles/index.js";
import { Semaphore, TargetMutex } from "../state/index.js";
import { publishReviewerOutput } from "./reviewer-publisher.js";
import type { DispatcherLogger, DispatcherOptions } from "./types.js";

const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

const defaultLogger: DispatcherLogger = {
  info: (msg) => process.stdout.write(`[add-kit] ${msg}\n`),
  warn: (msg) => process.stderr.write(`[add-kit] WARN: ${msg}\n`),
  error: (msg) => process.stderr.write(`[add-kit] ERROR: ${msg}\n`),
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function makeTargetKey(repoSlug: string, number: number): string {
  return `${repoSlug}#${number}`;
}

function extractLinkedIssueNumbers(text: string): number[] {
  const found = new Set<number>();
  const regex = /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;
  for (const match of text.matchAll(regex)) {
    const raw = match[1];
    if (raw) {
      found.add(Number.parseInt(raw, 10));
    }
  }
  return [...found];
}

function findCheckRun(
  checkRuns: readonly CheckRunSummary[],
  name: string,
): CheckRunSummary | undefined {
  return checkRuns.find((run) => run.name === name);
}

function hasAnyCheckRunNamed(checkRuns: readonly CheckRunSummary[], name: string): boolean {
  return checkRuns.some((run) => run.name === name);
}

interface TrustedRepoContext {
  defaultBranch: string;
  repoConfig: RepoConfig;
  roleOverlay: string | null;
}

export class Dispatcher {
  private readonly config: DispatcherOptions["config"];
  private readonly stateStore: DispatcherOptions["stateStore"];
  private readonly github: DispatcherOptions["github"];
  private readonly executor: DispatcherOptions["executor"];
  private readonly gitOps: DispatcherOptions["gitOps"];
  private readonly logger: DispatcherLogger;
  private readonly now: () => Date;
  private readonly appSlugs: AppSlugs;
  private readonly semaphore: Semaphore;
  private readonly targetMutex = new TargetMutex();
  private readonly activeControllers = new Map<string, Set<AbortController>>();
  private readonly inFlight = new Set<Promise<void>>();
  private stopped = false;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private stopResolve: (() => void) | undefined;
  private pollInProgress = false;

  constructor(options: DispatcherOptions) {
    this.config = options.config;
    this.stateStore = options.stateStore;
    this.github = options.github;
    this.executor = options.executor;
    this.gitOps = options.gitOps;
    this.logger = options.logger ?? defaultLogger;
    this.now = options.now ?? (() => new Date());
    this.appSlugs = {
      planner: this.config.apps.planner.slug,
      implementer: this.config.apps.implementer.slug,
      reviewer: this.config.apps.reviewer.slug,
    };
    this.semaphore = new Semaphore(this.config.maxConcurrentJobs);
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.stateStore.load();

    // Seed first-boot watermarks immediately so historical comments are never replayed.
    let seededAny = false;
    for (const repo of this.config.repos) {
      const existed = this.stateStore.getState().repos[repo.slug] !== undefined;
      this.stateStore.ensureRepoWatermark(repo.slug, this.now());
      if (!existed) {
        seededAny = true;
      }
    }
    if (seededAny) {
      await this.stateStore.save();
    }

    const done = new Promise<void>((resolve) => {
      this.stopResolve = resolve;
    });

    const scheduleNext = () => {
      if (this.stopped) {
        return;
      }
      this.pollTimer = setTimeout(() => {
        void tick();
      }, this.config.pollIntervalSeconds * 1_000);
    };

    const tick = async () => {
      if (this.stopped) {
        return;
      }
      try {
        await this.pollOnce();
      } catch (error) {
        this.logger.error(`Poll cycle error: ${formatError(error)}`);
      }
      scheduleNext();
    };

    await tick();
    await done;
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    if (this.pollTimer !== undefined) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }

    for (const controllers of this.activeControllers.values()) {
      for (const controller of controllers) {
        controller.abort();
      }
    }

    await this.waitForIdle();
    await this.stateStore.save();
    this.stopResolve?.();
    this.stopResolve = undefined;
  }

  async waitForIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  async pollOnce(): Promise<void> {
    if (this.pollInProgress || this.stopped) {
      return;
    }
    this.pollInProgress = true;
    try {
      for (const repo of this.config.repos) {
        if (this.stopped) {
          break;
        }
        try {
          await this.pollRepo(repo);
        } catch (error) {
          this.logger.error(`Failed polling ${repo.slug}: ${formatError(error)}`);
        }
      }
    } finally {
      this.pollInProgress = false;
    }
  }

  private trackTask(task: Promise<void>): void {
    this.inFlight.add(task);
    void task.finally(() => {
      this.inFlight.delete(task);
    });
  }

  private registerController(targetKey: string, controller: AbortController): () => void {
    let set = this.activeControllers.get(targetKey);
    if (!set) {
      set = new Set<AbortController>();
      this.activeControllers.set(targetKey, set);
    }
    set.add(controller);
    return () => {
      const current = this.activeControllers.get(targetKey);
      if (!current) {
        return;
      }
      current.delete(controller);
      if (current.size === 0) {
        this.activeControllers.delete(targetKey);
      }
    };
  }

  private cancelTarget(targetKey: string): boolean {
    const controllers = this.activeControllers.get(targetKey);
    if (!controllers || controllers.size === 0) {
      return false;
    }
    for (const controller of controllers) {
      controller.abort();
    }
    return true;
  }

  private scheduleJob(targetKey: string, fn: (signal: AbortSignal) => Promise<void>): void {
    const controller = new AbortController();
    const unregister = this.registerController(targetKey, controller);

    const task = (async () => {
      try {
        await this.targetMutex.runExclusive(
          targetKey,
          () => this.semaphore.run(() => fn(controller.signal), controller.signal),
          controller.signal,
        );
      } catch (error) {
        if (!isAbortError(error)) {
          this.logger.error(`Job error on ${targetKey}: ${formatError(error)}`);
        }
      } finally {
        unregister();
      }
    })();

    this.trackTask(task);
  }

  private async loadTrustedContext(
    repo: LocalRepoConfig,
    role: DispatchedRole,
    signal?: AbortSignal,
  ): Promise<TrustedRepoContext> {
    const defaultBranch =
      repo.defaultBranch ?? (await this.github.getRepoDefaultBranch("planner", repo.slug));
    const token = await this.github
      .mintInstallationToken("planner", repo.slug)
      .catch(() => undefined);
    await this.gitOps.fetchOrigin(repo.localPath, token, signal);

    const trustedRef = `origin/${defaultBranch}`;
    const rawConfig = await this.gitOps.readFileFromRef(
      repo.localPath,
      trustedRef,
      ".add/config.yml",
    );
    const repoConfig = parseRepoConfig(rawConfig ?? "");
    const roleOverlay = await this.gitOps.readFileFromRef(
      repo.localPath,
      trustedRef,
      `.add/roles/${role}.md`,
    );

    return { defaultBranch, repoConfig, roleOverlay };
  }

  private async pollRepo(repo: LocalRepoConfig): Promise<void> {
    const existed = this.stateStore.getState().repos[repo.slug] !== undefined;
    const watermark = this.stateStore.ensureRepoWatermark(repo.slug, this.now());
    if (!existed) {
      await this.stateStore.save();
      this.logger.info(`Seeded initial watermark for ${repo.slug} at ${watermark}`);
      return;
    }

    const comments = await this.github.listRepoCommentsSince("planner", repo.slug, watermark);
    let maxUpdatedAt = watermark;
    let stateDirty = false;

    for (const comment of comments) {
      if (Date.parse(comment.updatedAt) > Date.parse(maxUpdatedAt)) {
        maxUpdatedAt = comment.updatedAt;
      }

      if (this.stateStore.hasProcessedComment(repo.slug, comment.id)) {
        continue;
      }

      this.stateStore.markCommentProcessed(repo.slug, comment.id);
      stateDirty = true;

      if (isBotAuthor(comment.author)) {
        continue;
      }
      if (!isAllowedActor(comment.author.login, this.config.allowedActors)) {
        continue;
      }

      await this.handleCandidateComment(repo, comment);
    }

    if (Date.parse(maxUpdatedAt) > Date.parse(watermark)) {
      this.stateStore.advanceRepoWatermark(repo.slug, maxUpdatedAt);
      stateDirty = true;
    }
    if (stateDirty) {
      await this.stateStore.save();
    }

    await this.pollOpenPullRequests(repo);
  }

  private async handleCandidateComment(
    repo: LocalRepoConfig,
    comment: IssueCommentEvent,
  ): Promise<void> {
    const thread = await this.github.getIssueThread("planner", repo.slug, comment.issueNumber);
    const context = thread.isPullRequest ? "pr" : "issue";
    const parsed = parseCommand(comment.body, context, this.appSlugs);
    if (!parsed) {
      return;
    }

    const targetKey = makeTargetKey(repo.slug, comment.issueNumber);

    if (parsed.kind === "cancel") {
      const cancelled = this.cancelTarget(targetKey);
      await this.github.setLifecycleReaction(
        "planner",
        repo.slug,
        comment.id,
        cancelled ? "success" : "failure",
      );
      return;
    }

    const reactionRole: DispatchedRole = parsed.role ?? "planner";
    await this.github.setLifecycleReaction(reactionRole, repo.slug, comment.id, "queued");

    this.dispatchCommand(repo, comment, parsed, thread.number);
  }

  private dispatchCommand(
    repo: LocalRepoConfig,
    comment: IssueCommentEvent,
    command: ParsedCommand,
    targetNumber: number,
  ): void {
    const targetKey = makeTargetKey(repo.slug, targetNumber);

    if (command.kind === "plan") {
      this.scheduleJob(targetKey, (signal) =>
        this.runPlannerJob(repo, comment, command, targetNumber, signal),
      );
      return;
    }
    if (command.kind === "implement") {
      this.scheduleJob(targetKey, (signal) =>
        this.runImplementJob(repo, comment, command, targetNumber, signal),
      );
      return;
    }
    if (command.kind === "fix") {
      this.scheduleJob(targetKey, (signal) =>
        this.runFixJob(repo, comment, command, targetNumber, "fix", null, signal),
      );
      return;
    }
    if (command.kind === "review") {
      this.scheduleJob(targetKey, (signal) =>
        this.runReviewJob(
          repo,
          targetNumber,
          "command",
          comment.author.login,
          command.notes,
          comment.id,
          signal,
        ),
      );
    }
  }

  private async safeReact(
    role: DispatchedRole,
    repoSlug: string,
    commentId: number | undefined,
    stage: "running" | "success" | "failure",
  ): Promise<void> {
    if (commentId === undefined) {
      return;
    }
    await this.github
      .setLifecycleReaction(role, repoSlug, commentId, stage)
      .catch((error) =>
        this.logger.warn(`Failed setting reaction on ${commentId}: ${formatError(error)}`),
      );
  }

  private async runPlannerJob(
    repo: LocalRepoConfig,
    comment: IssueCommentEvent,
    command: ParsedCommand,
    issueNumber: number,
    signal: AbortSignal,
  ): Promise<void> {
    await this.safeReact("planner", repo.slug, comment.id, "running");
    let workspace: PreparedWorkspace | undefined;
    try {
      const [{ defaultBranch, repoConfig, roleOverlay }, issue] = await Promise.all([
        this.loadTrustedContext(repo, "planner", signal),
        this.github.getIssueThread("planner", repo.slug, issueNumber),
      ]);

      const savedConversationId = command.fresh
        ? undefined
        : this.stateStore.getPlannerConversationId(repo.slug, issueNumber);

      const prompt = buildPlannerPrompt({
        repoSlug: repo.slug,
        defaultBranch,
        repoConfig,
        roleOverlay,
        issue,
        actor: comment.author.login,
        notes: command.notes,
        resumed: Boolean(savedConversationId),
      });

      workspace = await this.executor.prepareWorkspace(
        {
          id: `plan-${issueNumber}-${comment.id}`,
          role: "planner",
          repoSlug: repo.slug,
          localRepoPath: repo.localPath,
          worktreesDir: repo.worktreesDir,
          ref: `origin/${defaultBranch}`,
          prompt,
          model: repoConfig.models.planner,
          timeout: repoConfig.timeouts.planner,
          resumeConversationId: savedConversationId,
        },
        signal,
      );

      const result = await this.executor.runAgent(
        {
          id: `plan-${issueNumber}-${comment.id}`,
          role: "planner",
          repoSlug: repo.slug,
          localRepoPath: repo.localPath,
          worktreesDir: repo.worktreesDir,
          ref: `origin/${defaultBranch}`,
          prompt,
          model: repoConfig.models.planner,
          timeout: repoConfig.timeouts.planner,
          resumeConversationId: savedConversationId,
        },
        workspace,
        signal,
      );

      this.stateStore.setPlannerConversationId(repo.slug, issueNumber, result.conversationId);
      await this.stateStore.save();

      await this.github.createIssueComment("planner", repo.slug, issueNumber, result.response);
      await this.safeReact("planner", repo.slug, comment.id, "success");
    } catch (error) {
      await this.safeReact("planner", repo.slug, comment.id, "failure");
      if (!isAbortError(error)) {
        await this.github
          .createIssueComment(
            "planner",
            repo.slug,
            issueNumber,
            `Failed to generate plan: ${formatError(error)}`,
          )
          .catch(() => undefined);
      }
      throw error;
    } finally {
      if (workspace) {
        await this.executor.cleanupWorkspace(workspace, "ephemeral-only").catch(() => undefined);
      }
    }
  }

  private async runImplementJob(
    repo: LocalRepoConfig,
    comment: IssueCommentEvent,
    command: ParsedCommand,
    issueNumber: number,
    signal: AbortSignal,
  ): Promise<void> {
    await this.safeReact("implementer", repo.slug, comment.id, "running");
    const branchName = `add/issue-${issueNumber}`;

    try {
      // Existing-PR guard (check GitHub open PRs + tracked state)
      const existingPr = await this.github.findOpenPullRequestByHead(
        "implementer",
        repo.slug,
        branchName,
      );
      if (existingPr) {
        await this.github.createIssueComment(
          "implementer",
          repo.slug,
          issueNumber,
          `An open PR already exists for #${issueNumber}: #${existingPr.number} (${existingPr.htmlUrl}). Use \`/fix\` on that PR to continue work.`,
        );
        await this.safeReact("implementer", repo.slug, comment.id, "success");
        return;
      }

      const trackedByIssue = this.stateStore.findPullRequestByIssue(repo.slug, issueNumber);
      if (trackedByIssue) {
        const trackedPr = await this.github
          .getPullRequestDetails("implementer", repo.slug, trackedByIssue.prNumber)
          .catch(() => null);
        if (trackedPr && trackedPr.state === "open") {
          await this.github.createIssueComment(
            "implementer",
            repo.slug,
            issueNumber,
            `An open PR already exists for #${issueNumber}: #${trackedPr.number} (${trackedPr.htmlUrl}). Use \`/fix\` on that PR to continue work.`,
          );
          await this.safeReact("implementer", repo.slug, comment.id, "success");
          return;
        }
      }

      const [{ defaultBranch, repoConfig, roleOverlay }, issue, botIdentity] = await Promise.all([
        this.loadTrustedContext(repo, "implementer", signal),
        this.github.getIssueThread("implementer", repo.slug, issueNumber),
        this.github.resolveBotIdentity("implementer", repo.slug),
      ]);

      const prompt = buildImplementerPrompt({
        repoSlug: repo.slug,
        defaultBranch,
        repoConfig,
        roleOverlay,
        mode: "implement",
        branchName,
        actor: comment.author.login,
        notes: command.notes,
        resumed: false,
        issue,
      });

      const job = {
        id: `impl-${issueNumber}-${comment.id}`,
        role: "implementer" as const,
        repoSlug: repo.slug,
        localRepoPath: repo.localPath,
        worktreesDir: repo.worktreesDir,
        ref: branchName,
        baseRef: `origin/${defaultBranch}`,
        createBranchFromBase: true,
        setupCommands: repoConfig.setup,
        gitIdentity: { name: botIdentity.name, email: botIdentity.email },
        prompt,
        model: repoConfig.models.implementer,
        timeout: repoConfig.timeouts.implementer,
        jsonSchemaPath: getImplementerSchemaPath(),
      };

      const workspace = await this.executor.prepareWorkspace(job, signal);
      const result = await this.executor.runAgent(job, workspace, signal);
      const output = parseStructuredJson(result.response, ImplementerOutputSchema);
      const commitCount = await this.gitOps.countCommitsSince(
        workspace.path,
        workspace.baseCommitSha,
      );

      if (commitCount === 0 || output.blocked) {
        await this.github.createIssueComment("implementer", repo.slug, issueNumber, output.summary);
        await this.executor.pruneWorktree(repo.localPath, workspace.path).catch(() => undefined);
        await this.safeReact(
          "implementer",
          repo.slug,
          comment.id,
          output.blocked ? "failure" : "success",
        );
        return;
      }

      const token = await this.github.mintInstallationToken("implementer", repo.slug);
      const pushedSha = await this.gitOps.pushBranch(workspace.path, branchName, token, signal);

      const prBody = output.summary.includes(`Closes #${issueNumber}`)
        ? output.summary
        : `${output.summary.trim()}\n\nCloses #${issueNumber}`;

      const pr = await this.github.createPullRequest("implementer", repo.slug, {
        title: output.prTitle,
        body: prBody,
        head: branchName,
        base: defaultBranch,
        draft: false,
      });

      this.stateStore.updatePullRequestState(repo.slug, pr.number, {
        implementerConversationId: result.conversationId,
        worktreePath: workspace.path,
        branchName,
        issueNumber,
        lastBotPushedSha: pushedSha,
        autoFix: { sha: pushedSha, attempts: 0 },
      });
      await this.stateStore.save();

      await this.safeReact("implementer", repo.slug, comment.id, "success");
    } catch (error) {
      await this.safeReact("implementer", repo.slug, comment.id, "failure");
      if (!isAbortError(error)) {
        await this.github
          .createIssueComment(
            "implementer",
            repo.slug,
            issueNumber,
            `Failed to implement #${issueNumber}: ${formatError(error)}`,
          )
          .catch(() => undefined);
      }
      throw error;
    }
  }

  private async runFixJob(
    repo: LocalRepoConfig,
    comment: IssueCommentEvent | null,
    command: ParsedCommand | null,
    prNumber: number,
    mode: "fix" | "auto-fix",
    autoFixMeta: { attempt: number; maxAttempts: number; headSha: string } | null,
    signal: AbortSignal,
  ): Promise<void> {
    await this.safeReact("implementer", repo.slug, comment?.id, "running");

    try {
      const [{ defaultBranch, repoConfig, roleOverlay }, pr, prThread, reviewContext, botIdentity] =
        await Promise.all([
          this.loadTrustedContext(repo, "implementer", signal),
          this.github.getPullRequestDetails("implementer", repo.slug, prNumber),
          this.github.getIssueThread("implementer", repo.slug, prNumber),
          this.github.listPullRequestReviewContext("implementer", repo.slug, prNumber),
          this.github.resolveBotIdentity("implementer", repo.slug),
        ]);

      const readToken = await this.github
        .mintInstallationToken("implementer", repo.slug)
        .catch(() => undefined);
      await this.gitOps.fetchPullRequestHead(repo.localPath, pr.headRef, readToken, signal);

      const failingLogs = await this.github
        .getFailingWorkflowLogs("implementer", repo.slug, pr.headSha)
        .catch(() => []);

      const existingState = this.stateStore.getPullRequestState(repo.slug, prNumber);
      const savedConversationId =
        command?.fresh === true ? undefined : existingState?.implementerConversationId;

      if (mode === "fix") {
        // Human /fix resets the auto-fix counter for the PR.
        this.stateStore.updatePullRequestState(repo.slug, prNumber, {
          autoFix: { sha: pr.headSha, attempts: 0 },
        });
        await this.stateStore.save();
      }

      const prompt = buildImplementerPrompt({
        repoSlug: repo.slug,
        defaultBranch,
        repoConfig,
        roleOverlay,
        mode,
        branchName: pr.headRef,
        actor: comment?.author.login ?? null,
        notes: command?.notes ?? "",
        resumed: Boolean(savedConversationId),
        pullRequest: pr,
        prComments: prThread.comments,
        reviews: reviewContext.reviews,
        inlineComments: reviewContext.inlineComments,
        failingLogs,
        autoFixAttempt: autoFixMeta?.attempt,
        maxAutoFixAttempts: autoFixMeta?.maxAttempts,
      });

      const job = {
        id: `${mode}-${prNumber}-${comment?.id ?? Date.now()}`,
        role: "implementer" as const,
        repoSlug: repo.slug,
        localRepoPath: repo.localPath,
        worktreesDir: repo.worktreesDir,
        ref: pr.headRef,
        existingWorktreePath: existingState?.worktreePath,
        setupCommands: repoConfig.setup,
        gitIdentity: { name: botIdentity.name, email: botIdentity.email },
        prompt,
        model: repoConfig.models.implementer,
        timeout: repoConfig.timeouts.implementer,
        jsonSchemaPath: getImplementerSchemaPath(),
        resumeConversationId: savedConversationId,
      };

      const workspace = await this.executor.prepareWorkspace(job, signal);
      const result = await this.executor.runAgent(job, workspace, signal);
      const output = parseStructuredJson(result.response, ImplementerOutputSchema);
      const commitCount = await this.gitOps.countCommitsSince(
        workspace.path,
        workspace.baseCommitSha,
      );

      this.stateStore.updatePullRequestState(repo.slug, prNumber, {
        implementerConversationId: result.conversationId,
        worktreePath: workspace.path,
        branchName: pr.headRef,
      });

      if (commitCount === 0 || output.blocked) {
        await this.stateStore.save();
        await this.github.createIssueComment("implementer", repo.slug, prNumber, output.summary);
        await this.safeReact(
          "implementer",
          repo.slug,
          comment?.id,
          output.blocked ? "failure" : "success",
        );
        return;
      }

      const pushToken = await this.github.mintInstallationToken("implementer", repo.slug);
      const pushedSha = await this.gitOps.pushBranch(workspace.path, pr.headRef, pushToken, signal);

      this.stateStore.updatePullRequestState(repo.slug, prNumber, {
        lastBotPushedSha: pushedSha,
        autoFix:
          mode === "auto-fix" && autoFixMeta
            ? {
                // Keep the attempted failing SHA so a subsequent failure on `pushedSha`
                // can trigger the next retry up to maxAutoFixAttempts, while errors/blocks
                // on the same failing SHA do not loop endlessly.
                sha: autoFixMeta.headSha,
                attempts: autoFixMeta.attempt,
              }
            : {
                sha: pushedSha,
                attempts: 0,
              },
      });
      await this.stateStore.save();

      await this.safeReact("implementer", repo.slug, comment?.id, "success");
    } catch (error) {
      await this.safeReact("implementer", repo.slug, comment?.id, "failure");
      if (!isAbortError(error)) {
        await this.github
          .createIssueComment(
            "implementer",
            repo.slug,
            prNumber,
            `Failed to apply ${mode} on PR #${prNumber}: ${formatError(error)}`,
          )
          .catch(() => undefined);
      }
      throw error;
    }
  }

  private async runReviewJob(
    repo: LocalRepoConfig,
    prNumber: number,
    trigger: "command" | "auto-ci-green",
    actor: string | null,
    focus: string,
    commentId: number | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    await this.safeReact("reviewer", repo.slug, commentId, "running");
    let workspace: PreparedWorkspace | undefined;

    try {
      const [{ defaultBranch, repoConfig, roleOverlay }, pr, prThread] = await Promise.all([
        this.loadTrustedContext(repo, "reviewer", signal),
        this.github.getPullRequestDetails("reviewer", repo.slug, prNumber),
        this.github.getIssueThread("reviewer", repo.slug, prNumber),
      ]);

      const readToken = await this.github
        .mintInstallationToken("reviewer", repo.slug)
        .catch(() => undefined);
      await this.gitOps.fetchPullRequestHead(repo.localPath, pr.headRef, readToken, signal);

      const [checkRuns, failingLogs] = await Promise.all([
        this.github.listCheckRunsForRef("reviewer", repo.slug, pr.headSha).catch(() => []),
        this.github.getFailingWorkflowLogs("reviewer", repo.slug, pr.headSha).catch(() => []),
      ]);

      const linkedNumbers = new Set<number>(extractLinkedIssueNumbers(pr.body));
      const trackedIssue = this.stateStore.getPullRequestState(repo.slug, prNumber)?.issueNumber;
      if (trackedIssue !== undefined) {
        linkedNumbers.add(trackedIssue);
      }

      const linkedIssues: RoleIssueThread[] = [];
      for (const issueNumber of linkedNumbers) {
        const issue = await this.github
          .getIssueThread("reviewer", repo.slug, issueNumber)
          .catch(() => null);
        if (issue) {
          linkedIssues.push(issue);
        }
      }

      const prompt = buildReviewerPrompt({
        repoSlug: repo.slug,
        defaultBranch,
        repoConfig,
        roleOverlay,
        pullRequest: pr,
        prComments: prThread.comments,
        linkedIssues,
        checkRuns,
        failingLogs,
        actor,
        focus,
        trigger,
      });

      const job = {
        id: `review-${prNumber}-${commentId ?? Date.now()}`,
        role: "reviewer" as const,
        repoSlug: repo.slug,
        localRepoPath: repo.localPath,
        worktreesDir: repo.worktreesDir,
        ref: pr.headSha,
        prompt,
        model: repoConfig.models.reviewer,
        timeout: repoConfig.timeouts.reviewer,
        jsonSchemaPath: getReviewerSchemaPath(),
        // Reviewer is ALWAYS fresh to avoid confirmation bias.
      };

      workspace = await this.executor.prepareWorkspace(job, signal);
      const result = await this.executor.runAgent(job, workspace, signal);
      const output = parseStructuredJson(result.response, ReviewerOutputSchema);

      await publishReviewerOutput(
        this.github,
        repo.slug,
        prNumber,
        pr.headSha,
        repoConfig.requiredReviewCheckName,
        output,
      );

      this.stateStore.updatePullRequestState(repo.slug, prNumber, {
        lastReviewedSha: pr.headSha,
      });
      await this.stateStore.save();

      await this.safeReact("reviewer", repo.slug, commentId, "success");
    } catch (error) {
      await this.safeReact("reviewer", repo.slug, commentId, "failure");
      if (!isAbortError(error)) {
        await this.github
          .createIssueComment(
            "reviewer",
            repo.slug,
            prNumber,
            `Failed to review PR #${prNumber}: ${formatError(error)}`,
          )
          .catch(() => undefined);
      }
      throw error;
    } finally {
      if (workspace) {
        await this.executor.cleanupWorkspace(workspace, "ephemeral-only").catch(() => undefined);
      }
    }
  }

  private async pollOpenPullRequests(repo: LocalRepoConfig): Promise<void> {
    const openPrs = await this.github.listOpenPullRequests("planner", repo.slug);
    const openNumbers = new Set(openPrs.map((pr) => pr.number));

    // Auto-prune warm worktrees for merged/closed PRs
    const repoState = this.stateStore.getState().repos[repo.slug];
    if (repoState) {
      let pruned = false;
      for (const [key, prState] of Object.entries(repoState.pullRequests)) {
        const prNumber = Number.parseInt(key, 10);
        if (openNumbers.has(prNumber)) {
          continue;
        }
        if (prState.worktreePath) {
          await this.executor
            .pruneWorktree(repo.localPath, prState.worktreePath)
            .catch(() => undefined);
        }
        this.stateStore.deletePullRequestState(repo.slug, prNumber);
        pruned = true;
      }
      if (pruned) {
        await this.stateStore.save();
      }
    }

    if (openPrs.length === 0) {
      return;
    }

    const { repoConfig } = await this.loadTrustedContext(repo, "reviewer");
    const effective = resolveEffectiveAutoTriggers(repoConfig, repo);
    if (!effective.autoReviewOnCiGreen && !effective.autoFixOnCiFailure) {
      return;
    }

    const implementerLogin = `${this.config.apps.implementer.slug}[bot]`.toLowerCase();

    for (const pr of openPrs) {
      const targetKey = makeTargetKey(repo.slug, pr.number);
      const prState = this.stateStore.getPullRequestState(repo.slug, pr.number);

      // Reset auto-fix attempts when a human pushes a new commit (headSha !== lastBotPushedSha)
      if (
        prState?.lastBotPushedSha &&
        pr.headSha !== prState.lastBotPushedSha &&
        prState.autoFix &&
        prState.autoFix.attempts > 0
      ) {
        this.stateStore.updatePullRequestState(repo.slug, pr.number, {
          autoFix: { sha: pr.headSha, attempts: 0 },
        });
        await this.stateStore.save();
      }

      if (this.targetMutex.isLocked(targetKey)) {
        continue;
      }

      const checkRuns = await this.github
        .listCheckRunsForRef("reviewer", repo.slug, pr.headSha)
        .catch(() => []);
      const ciCheck = findCheckRun(checkRuns, repoConfig.ciCheckName);

      // 1. autoReviewOnCiGreen (strictly skip Draft PRs)
      if (
        effective.autoReviewOnCiGreen &&
        !pr.draft &&
        ciCheck?.status === "completed" &&
        ciCheck.conclusion === "success" &&
        !hasAnyCheckRunNamed(checkRuns, repoConfig.requiredReviewCheckName) &&
        prState?.lastReviewedSha !== pr.headSha
      ) {
        this.scheduleJob(targetKey, (signal) =>
          this.runReviewJob(repo, pr.number, "auto-ci-green", null, "", undefined, signal),
        );
        continue;
      }

      // 2. Capped autoFixOnCiFailure (strictly implementer[bot]-authored PRs only)
      const isBotPr = pr.author.login.toLowerCase() === implementerLogin;
      if (
        effective.autoFixOnCiFailure &&
        isBotPr &&
        ciCheck?.status === "completed" &&
        ciCheck.conclusion !== null &&
        FAILING_CONCLUSIONS.has(ciCheck.conclusion)
      ) {
        const refreshedState = this.stateStore.getPullRequestState(repo.slug, pr.number);
        const currentAttempts = refreshedState?.autoFix?.attempts ?? 0;

        if (currentAttempts < effective.maxAutoFixAttempts) {
          if (refreshedState?.autoFix?.sha === pr.headSha && currentAttempts > 0) {
            // Already attempted auto-fix on this exact failing SHA.
            continue;
          }
          const nextAttempt = currentAttempts + 1;
          this.stateStore.updatePullRequestState(repo.slug, pr.number, {
            autoFix: { sha: pr.headSha, attempts: nextAttempt },
          });
          await this.stateStore.save();

          this.scheduleJob(targetKey, (signal) =>
            this.runFixJob(
              repo,
              null,
              null,
              pr.number,
              "auto-fix",
              {
                attempt: nextAttempt,
                maxAttempts: effective.maxAutoFixAttempts,
                headSha: pr.headSha,
              },
              signal,
            ),
          );
        } else if (refreshedState?.autoFix?.capNotifiedSha !== pr.headSha) {
          this.stateStore.updatePullRequestState(repo.slug, pr.number, {
            autoFix: {
              sha: pr.headSha,
              attempts: currentAttempts,
              capNotifiedSha: pr.headSha,
            },
          });
          await this.stateStore.save();
          await this.github
            .createIssueComment(
              "implementer",
              repo.slug,
              pr.number,
              `Automated CI fix cap reached (${currentAttempts}/${effective.maxAutoFixAttempts}) on \`${pr.headSha.slice(0, 7)}\`. Stopping auto-fix until human intervention (push a commit or post \`/fix\`).`,
            )
            .catch(() => undefined);
        }
      }
    }
  }
}
