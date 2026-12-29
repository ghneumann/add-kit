import { parseRepoSlug } from "../config/index.js";
import type { RestOctokit } from "./auth.js";
import {
  type CheckRunSummary,
  type CreateCheckRunParams,
  type CreatePullRequestParams,
  type CreatePullRequestReviewParams,
  type GitHubActor,
  type IssueCommentEvent,
  type IssueThread,
  LIFECYCLE_REACTIONS,
  type LifecycleReactionStage,
  type PullRequestDetails,
  type PullRequestInlineComment,
  type PullRequestReviewSummary,
  type ReactionContent,
  type UpdatePullRequestParams,
  type WorkflowJobLog,
} from "./types.js";

const DEFAULT_MAX_LOG_CHARS_PER_JOB = 12_000;

function toActor(user: { login?: string; type?: string } | null | undefined): GitHubActor {
  return {
    login: user?.login ?? "",
    type: user?.type ?? null,
  };
}

export function extractIssueNumberFromUrl(issueUrl: string): number {
  const match = issueUrl.match(/\/issues\/(\d+)(?:$|[/?#])/);
  if (!match?.[1]) {
    throw new Error(`Unable to extract issue number from URL: "${issueUrl}"`);
  }
  return Number.parseInt(match[1], 10);
}

export async function addCommentReaction(
  octokit: RestOctokit,
  repoSlug: string,
  commentId: number,
  content: ReactionContent,
): Promise<void> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  await octokit.rest.reactions.createForIssueComment({
    owner,
    repo,
    comment_id: commentId,
    content,
  });
}

export async function setLifecycleReaction(
  octokit: RestOctokit,
  repoSlug: string,
  commentId: number,
  stage: LifecycleReactionStage,
): Promise<void> {
  await addCommentReaction(octokit, repoSlug, commentId, LIFECYCLE_REACTIONS[stage]);
}

export async function listRepoCommentsSince(
  octokit: RestOctokit,
  repoSlug: string,
  sinceIso: string,
): Promise<IssueCommentEvent[]> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const comments = await octokit.paginate(octokit.rest.issues.listCommentsForRepo, {
    owner,
    repo,
    since: sinceIso,
    sort: "updated",
    direction: "asc",
    per_page: 100,
  });

  return comments.map((comment) => ({
    id: comment.id,
    issueNumber: extractIssueNumberFromUrl(comment.issue_url),
    body: comment.body ?? "",
    author: toActor(comment.user),
    createdAt: comment.created_at,
    updatedAt: comment.updated_at,
    htmlUrl: comment.html_url,
  }));
}

export async function getIssueThread(
  octokit: RestOctokit,
  repoSlug: string,
  issueNumber: number,
): Promise<IssueThread> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const [{ data: issue }, comments] = await Promise.all([
    octokit.rest.issues.get({ owner, repo, issue_number: issueNumber }),
    octokit.paginate(octokit.rest.issues.listComments, {
      owner,
      repo,
      issue_number: issueNumber,
      per_page: 100,
    }),
  ]);

  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    state: issue.state,
    isPullRequest: Boolean(issue.pull_request),
    author: toActor(issue.user),
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    comments: comments.map((comment) => ({
      id: comment.id,
      body: comment.body ?? "",
      author: toActor(comment.user),
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
    })),
  };
}

export async function getPullRequestDetails(
  octokit: RestOctokit,
  repoSlug: string,
  prNumber: number,
): Promise<PullRequestDetails> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data: pr } = await octokit.rest.pulls.get({
    owner,
    repo,
    pull_number: prNumber,
  });

  return {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? "",
    state: pr.state,
    draft: Boolean(pr.draft),
    headRef: pr.head.ref,
    headSha: pr.head.sha,
    baseRef: pr.base.ref,
    author: toActor(pr.user),
    htmlUrl: pr.html_url,
  };
}

export async function listPullRequestReviewContext(
  octokit: RestOctokit,
  repoSlug: string,
  prNumber: number,
): Promise<{ reviews: PullRequestReviewSummary[]; inlineComments: PullRequestInlineComment[] }> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const [reviews, inlineComments] = await Promise.all([
    octokit.paginate(octokit.rest.pulls.listReviews, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    }),
    octokit.paginate(octokit.rest.pulls.listReviewComments, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    }),
  ]);

  return {
    reviews: reviews.map((review) => ({
      id: review.id,
      state: review.state,
      body: review.body ?? "",
      author: toActor(review.user),
      commitId: review.commit_id ?? null,
      submittedAt: review.submitted_at ?? null,
    })),
    inlineComments: inlineComments.map((comment) => ({
      id: comment.id,
      path: comment.path,
      line: comment.line ?? null,
      side: comment.side ?? null,
      body: comment.body ?? "",
      author: toActor(comment.user),
      createdAt: comment.created_at,
    })),
  };
}

export async function listCheckRunsForRef(
  octokit: RestOctokit,
  repoSlug: string,
  ref: string,
): Promise<CheckRunSummary[]> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.checks.listForRef({
    owner,
    repo,
    ref,
    per_page: 100,
  });

  return data.check_runs.map((run) => ({
    id: run.id,
    name: run.name,
    status: run.status,
    conclusion: run.conclusion ?? null,
    headSha: run.head_sha,
    htmlUrl: run.html_url ?? null,
  }));
}

function decodeLogPayload(data: unknown): string {
  if (typeof data === "string") {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new TextDecoder("utf-8").decode(new Uint8Array(data));
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder("utf-8").decode(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
  }
  return "";
}

function tailText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `...[truncated]...\n${text.slice(text.length - maxChars)}`;
}

const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

export async function getFailingWorkflowLogs(
  octokit: RestOctokit,
  repoSlug: string,
  headSha: string,
  options: { maxCharsPerJob?: number } = {},
): Promise<WorkflowJobLog[]> {
  const maxCharsPerJob = options.maxCharsPerJob ?? DEFAULT_MAX_LOG_CHARS_PER_JOB;
  const { owner, repo } = parseRepoSlug(repoSlug);

  const { data: runsData } = await octokit.rest.actions.listWorkflowRunsForRepo({
    owner,
    repo,
    head_sha: headSha,
    per_page: 20,
  });

  const failingRuns = runsData.workflow_runs.filter(
    (run) => run.conclusion !== null && FAILING_CONCLUSIONS.has(run.conclusion),
  );

  const logs: WorkflowJobLog[] = [];

  for (const run of failingRuns) {
    const { data: jobsData } = await octokit.rest.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: run.id,
      per_page: 100,
    });

    const failingJobs = jobsData.jobs.filter(
      (job) => job.conclusion !== null && FAILING_CONCLUSIONS.has(job.conclusion),
    );

    for (const job of failingJobs) {
      const response = await octokit.rest.actions.downloadJobLogsForWorkflowRun({
        owner,
        repo,
        job_id: job.id,
      });
      const text = decodeLogPayload(response.data);
      logs.push({
        runId: run.id,
        runName: run.name ?? `run-${run.id}`,
        jobId: job.id,
        jobName: job.name,
        conclusion: job.conclusion ?? null,
        logTail: tailText(text, maxCharsPerJob),
      });
    }
  }

  return logs;
}

function mapPullRequestDetails(pr: {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  draft?: boolean;
  head: { ref: string; sha: string };
  base: { ref: string };
  user?: { login?: string; type?: string } | null;
  html_url: string;
}): PullRequestDetails {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? "",
    state: pr.state,
    draft: Boolean(pr.draft),
    headRef: pr.head.ref,
    headSha: pr.head.sha,
    baseRef: pr.base.ref,
    author: toActor(pr.user),
    htmlUrl: pr.html_url,
  };
}

export async function getRepoDefaultBranch(
  octokit: RestOctokit,
  repoSlug: string,
): Promise<string> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.repos.get({ owner, repo });
  return data.default_branch;
}

export async function createIssueComment(
  octokit: RestOctokit,
  repoSlug: string,
  issueNumber: number,
  body: string,
): Promise<{ id: number; htmlUrl: string }> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body,
  });
  return { id: data.id, htmlUrl: data.html_url };
}

export async function listOpenPullRequests(
  octokit: RestOctokit,
  repoSlug: string,
): Promise<PullRequestDetails[]> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const prs = await octokit.paginate(octokit.rest.pulls.list, {
    owner,
    repo,
    state: "open",
    per_page: 100,
  });
  return prs.map(mapPullRequestDetails);
}

export async function findOpenPullRequestByHead(
  octokit: RestOctokit,
  repoSlug: string,
  headBranch: string,
): Promise<PullRequestDetails | null> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.pulls.list({
    owner,
    repo,
    state: "open",
    head: `${owner}:${headBranch}`,
    per_page: 10,
  });
  const first = data[0];
  return first ? mapPullRequestDetails(first) : null;
}

export async function createPullRequest(
  octokit: RestOctokit,
  repoSlug: string,
  params: CreatePullRequestParams,
): Promise<PullRequestDetails> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.pulls.create({
    owner,
    repo,
    title: params.title,
    body: params.body,
    head: params.head,
    base: params.base,
    draft: params.draft ?? false,
  });
  return mapPullRequestDetails(data);
}

export async function updatePullRequest(
  octokit: RestOctokit,
  repoSlug: string,
  prNumber: number,
  params: UpdatePullRequestParams,
): Promise<PullRequestDetails> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: prNumber,
    ...(params.title !== undefined ? { title: params.title } : {}),
    ...(params.body !== undefined ? { body: params.body } : {}),
  });
  return mapPullRequestDetails(data);
}

export async function createPullRequestReview(
  octokit: RestOctokit,
  repoSlug: string,
  prNumber: number,
  params: CreatePullRequestReviewParams,
): Promise<{ id: number; htmlUrl: string }> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const comments =
    params.comments && params.comments.length > 0
      ? params.comments.map((comment) => ({
          path: comment.path,
          line: comment.line,
          side: comment.side ?? "RIGHT",
          body: comment.body,
        }))
      : undefined;

  const { data } = await octokit.rest.pulls.createReview({
    owner,
    repo,
    pull_number: prNumber,
    commit_id: params.commitId,
    event: params.event,
    body: params.body,
    ...(comments ? { comments } : {}),
  });
  return { id: data.id, htmlUrl: data.html_url };
}

export async function createCheckRun(
  octokit: RestOctokit,
  repoSlug: string,
  params: CreateCheckRunParams,
): Promise<CheckRunSummary> {
  const { owner, repo } = parseRepoSlug(repoSlug);
  const { data } = await octokit.rest.checks.create({
    owner,
    repo,
    name: params.name,
    head_sha: params.headSha,
    status: params.status,
    conclusion: params.conclusion,
    output: {
      title: params.title,
      summary: params.summary,
      ...(params.text !== undefined ? { text: params.text } : {}),
    },
  });
  return {
    id: data.id,
    name: data.name,
    status: data.status,
    conclusion: data.conclusion ?? null,
    headSha: data.head_sha,
    htmlUrl: data.html_url ?? null,
  };
}
