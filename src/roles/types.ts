import type { RepoConfig } from "../config/index.js";

export interface RoleActor {
  login: string;
  type: string | null;
}

export interface RoleComment {
  id: number;
  body: string;
  author: RoleActor;
  createdAt: string;
  updatedAt: string;
}

export interface RoleIssueThread {
  number: number;
  title: string;
  body: string;
  state: string;
  author: RoleActor;
  createdAt: string;
  updatedAt: string;
  comments: RoleComment[];
}

export interface RolePullRequest {
  number: number;
  title: string;
  body: string;
  state: string;
  draft: boolean;
  headRef: string;
  headSha: string;
  baseRef: string;
  author: RoleActor;
  htmlUrl: string;
}

export interface RolePullRequestReview {
  id: number;
  state: string;
  body: string;
  author: RoleActor;
  commitId: string | null;
  submittedAt: string | null;
}

export interface RolePullRequestInlineComment {
  id: number;
  path: string;
  line: number | null;
  side: string | null;
  body: string;
  author: RoleActor;
  createdAt: string;
}

export interface RoleCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  headSha: string;
  htmlUrl: string | null;
}

export interface RoleWorkflowJobLog {
  runId: number;
  runName: string;
  jobId: number;
  jobName: string;
  conclusion: string | null;
  logTail: string;
}

export interface PlannerPromptInput {
  repoSlug: string;
  defaultBranch: string;
  repoConfig: RepoConfig;
  roleOverlay: string | null;
  issue: RoleIssueThread;
  actor: string;
  notes: string;
  resumed: boolean;
}

export type ImplementerMode = "implement" | "fix" | "auto-fix";

export interface ImplementerPromptInput {
  repoSlug: string;
  defaultBranch: string;
  repoConfig: RepoConfig;
  roleOverlay: string | null;
  mode: ImplementerMode;
  branchName: string;
  actor: string | null;
  notes: string;
  resumed: boolean;
  issue?: RoleIssueThread;
  pullRequest?: RolePullRequest;
  prComments?: RoleComment[];
  reviews?: RolePullRequestReview[];
  inlineComments?: RolePullRequestInlineComment[];
  failingLogs?: RoleWorkflowJobLog[];
  autoFixAttempt?: number;
  maxAutoFixAttempts?: number;
}

export interface ReviewerPromptInput {
  repoSlug: string;
  defaultBranch: string;
  repoConfig: RepoConfig;
  roleOverlay: string | null;
  pullRequest: RolePullRequest;
  prComments: RoleComment[];
  linkedIssues: RoleIssueThread[];
  checkRuns: RoleCheckRun[];
  failingLogs: RoleWorkflowJobLog[];
  actor: string | null;
  focus: string;
  trigger: "command" | "auto-ci-green";
}
