export interface GitHubCache {
  getInstallationId(appSlug: string, repoSlug: string): number | undefined;
  setInstallationId(appSlug: string, repoSlug: string, installationId: number): void;
  getBotUserId(appSlug: string): number | undefined;
  setBotUserId(appSlug: string, userId: number): void;
}

export type ReactionContent =
  "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes";

export type LifecycleReactionStage = "queued" | "running" | "success" | "failure";

export const LIFECYCLE_REACTIONS: Record<LifecycleReactionStage, ReactionContent> = {
  queued: "eyes",
  running: "rocket",
  success: "+1",
  failure: "-1",
};

export interface BotGitIdentity {
  name: string;
  email: string;
  userId: number;
}

export interface GitHubActor {
  login: string;
  type: string | null;
}

export interface IssueCommentEvent {
  id: number;
  issueNumber: number;
  body: string;
  author: GitHubActor;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

export interface ThreadComment {
  id: number;
  body: string;
  author: GitHubActor;
  createdAt: string;
  updatedAt: string;
}

export interface IssueThread {
  number: number;
  title: string;
  body: string;
  state: string;
  isPullRequest: boolean;
  author: GitHubActor;
  createdAt: string;
  updatedAt: string;
  comments: ThreadComment[];
}

export interface PullRequestDetails {
  number: number;
  title: string;
  body: string;
  state: string;
  draft: boolean;
  headRef: string;
  headSha: string;
  baseRef: string;
  author: GitHubActor;
  htmlUrl: string;
}

export interface PullRequestReviewSummary {
  id: number;
  state: string;
  body: string;
  author: GitHubActor;
  commitId: string | null;
  submittedAt: string | null;
}

export interface PullRequestInlineComment {
  id: number;
  path: string;
  line: number | null;
  side: string | null;
  body: string;
  author: GitHubActor;
  createdAt: string;
}

export interface CheckRunSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  headSha: string;
  htmlUrl: string | null;
}

export interface WorkflowJobLog {
  runId: number;
  runName: string;
  jobId: number;
  jobName: string;
  conclusion: string | null;
  logTail: string;
}

export interface RepoAccessInfo {
  installationId: number;
  fullName: string;
  defaultBranch: string;
}

export interface CreatePullRequestParams {
  title: string;
  body: string;
  head: string;
  base: string;
  draft?: boolean;
}

export interface UpdatePullRequestParams {
  title?: string;
  body?: string;
}

export interface ReviewInlineCommentInput {
  path: string;
  line: number;
  side?: "LEFT" | "RIGHT";
  body: string;
}

export interface CreatePullRequestReviewParams {
  commitId: string;
  event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  body: string;
  comments?: ReviewInlineCommentInput[];
}

export interface CreateCheckRunParams {
  name: string;
  headSha: string;
  status: "completed";
  conclusion: "success" | "action_required" | "failure";
  title: string;
  summary: string;
  text?: string;
}
