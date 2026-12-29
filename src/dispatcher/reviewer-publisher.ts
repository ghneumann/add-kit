import type { ReviewerInlineComment, ReviewerOutput } from "../executor/index.js";
import type { DispatcherGitHubClient } from "./types.js";

function isHttp422Error(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const record = error as { status?: unknown; response?: { status?: unknown } };
  return record.status === 422 || record.response?.status === 422;
}

function formatFallbackBody(
  body: string,
  inlineComments: readonly ReviewerInlineComment[],
): string {
  const formatted = inlineComments.map((comment) => {
    const side = comment.side ?? "RIGHT";
    return `- **\`${comment.path}:${comment.line}\` (${side})**: ${comment.body}`;
  });
  return [
    body.trim(),
    "",
    "### Inline Findings (Fallback — could not attach to diff hunk)",
    "",
    ...formatted,
  ].join("\n");
}

export interface PublishReviewResult {
  reviewId: number;
  usedInlineFallback: boolean;
  conclusion: "success" | "action_required";
}

/**
 * Deterministically publishes both a formal PR Review (with HTTP 422 inline comment fallback)
 * and the `agent-review` Check Run bound to the exact head SHA.
 */
export async function publishReviewerOutput(
  github: DispatcherGitHubClient,
  repoSlug: string,
  prNumber: number,
  headSha: string,
  checkName: string,
  output: ReviewerOutput,
): Promise<PublishReviewResult> {
  let usedInlineFallback = false;
  let reviewId: number;

  try {
    const review = await github.createPullRequestReview("reviewer", repoSlug, prNumber, {
      commitId: headSha,
      event: output.verdict,
      body: output.summary,
      comments: output.inlineComments.map((comment) => ({
        path: comment.path,
        line: comment.line,
        side: comment.side ?? "RIGHT",
        body: comment.body,
      })),
    });
    reviewId = review.id;
  } catch (error) {
    if (!isHttp422Error(error) || output.inlineComments.length === 0) {
      throw error;
    }
    usedInlineFallback = true;
    const fallbackBody = formatFallbackBody(output.summary, output.inlineComments);
    const review = await github.createPullRequestReview("reviewer", repoSlug, prNumber, {
      commitId: headSha,
      event: output.verdict,
      body: fallbackBody,
    });
    reviewId = review.id;
  }

  const conclusion = output.verdict === "APPROVE" ? "success" : "action_required";
  await github.createCheckRun("reviewer", repoSlug, {
    name: checkName,
    headSha,
    status: "completed",
    conclusion,
    title: `Agent Review: ${output.verdict}`,
    summary: output.checkSummary || output.verdict,
    text: output.summary,
  });

  return { reviewId, usedInlineFallback, conclusion };
}
