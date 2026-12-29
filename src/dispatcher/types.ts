import type { DispatchedRole, LocalConfig } from "../config/index.js";
import type { Executor } from "../executor/index.js";
import type {
  BotGitIdentity,
  CheckRunSummary,
  CreateCheckRunParams,
  CreatePullRequestParams,
  CreatePullRequestReviewParams,
  IssueCommentEvent,
  IssueThread,
  LifecycleReactionStage,
  PullRequestDetails,
  PullRequestInlineComment,
  PullRequestReviewSummary,
  UpdatePullRequestParams,
  WorkflowJobLog,
} from "../github/index.js";
import type { StateStore } from "../state/index.js";

export interface DispatcherGitHubClient {
  resolveBotIdentity(role: DispatchedRole, repoSlug: string): Promise<BotGitIdentity>;
  mintInstallationToken(role: DispatchedRole, repoSlug: string): Promise<string>;
  getRepoDefaultBranch(role: DispatchedRole, repoSlug: string): Promise<string>;
  listRepoCommentsSince(
    role: DispatchedRole,
    repoSlug: string,
    sinceIso: string,
  ): Promise<IssueCommentEvent[]>;
  setLifecycleReaction(
    role: DispatchedRole,
    repoSlug: string,
    commentId: number,
    stage: LifecycleReactionStage,
  ): Promise<void>;
  getIssueThread(role: DispatchedRole, repoSlug: string, issueNumber: number): Promise<IssueThread>;
  createIssueComment(
    role: DispatchedRole,
    repoSlug: string,
    issueNumber: number,
    body: string,
  ): Promise<{ id: number; htmlUrl: string }>;
  listOpenPullRequests(role: DispatchedRole, repoSlug: string): Promise<PullRequestDetails[]>;
  getPullRequestDetails(
    role: DispatchedRole,
    repoSlug: string,
    prNumber: number,
  ): Promise<PullRequestDetails>;
  findOpenPullRequestByHead(
    role: DispatchedRole,
    repoSlug: string,
    headBranch: string,
  ): Promise<PullRequestDetails | null>;
  createPullRequest(
    role: DispatchedRole,
    repoSlug: string,
    params: CreatePullRequestParams,
  ): Promise<PullRequestDetails>;
  updatePullRequest(
    role: DispatchedRole,
    repoSlug: string,
    prNumber: number,
    params: UpdatePullRequestParams,
  ): Promise<PullRequestDetails>;
  listPullRequestReviewContext(
    role: DispatchedRole,
    repoSlug: string,
    prNumber: number,
  ): Promise<{ reviews: PullRequestReviewSummary[]; inlineComments: PullRequestInlineComment[] }>;
  createPullRequestReview(
    role: DispatchedRole,
    repoSlug: string,
    prNumber: number,
    params: CreatePullRequestReviewParams,
  ): Promise<{ id: number; htmlUrl: string }>;
  listCheckRunsForRef(
    role: DispatchedRole,
    repoSlug: string,
    ref: string,
  ): Promise<CheckRunSummary[]>;
  createCheckRun(
    role: DispatchedRole,
    repoSlug: string,
    params: CreateCheckRunParams,
  ): Promise<CheckRunSummary>;
  getFailingWorkflowLogs(
    role: DispatchedRole,
    repoSlug: string,
    headSha: string,
  ): Promise<WorkflowJobLog[]>;
}

export interface GitOps {
  getRemoteUrl(localRepoPath: string): Promise<string>;
  fetchOrigin(localRepoPath: string, token?: string, signal?: AbortSignal): Promise<void>;
  fetchPullRequestHead(
    localRepoPath: string,
    branchName: string,
    token?: string,
    signal?: AbortSignal,
  ): Promise<void>;
  pushBranch(
    worktreePath: string,
    branchName: string,
    token?: string,
    signal?: AbortSignal,
  ): Promise<string>;
  readFileFromRef(localRepoPath: string, ref: string, filePath: string): Promise<string | null>;
  countCommitsSince(worktreePath: string, baseRef: string): Promise<number>;
  getHeadSha(worktreePath: string): Promise<string>;
}

export interface DispatcherLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface DispatcherOptions {
  config: LocalConfig;
  stateStore: StateStore;
  github: DispatcherGitHubClient;
  executor: Executor;
  gitOps: GitOps;
  logger?: DispatcherLogger;
  now?: () => Date;
}
