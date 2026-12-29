import type { RepoConfig } from "../config/index.js";
import type {
  ImplementerPromptInput,
  PlannerPromptInput,
  ReviewerPromptInput,
  RoleCheckRun,
  RoleComment,
  RoleIssueThread,
  RolePullRequestInlineComment,
  RolePullRequestReview,
  RoleWorkflowJobLog,
} from "./types.js";

function formatConfigSummary(config: RepoConfig, defaultBranch: string): string {
  const verification =
    config.verification.length > 0
      ? config.verification.map((cmd) => `  - \`${cmd}\``).join("\n")
      : "  - (none configured)";

  return [
    `- Default branch (trusted config ref): \`origin/${defaultBranch}\``,
    `- CI check name: \`${config.ciCheckName}\``,
    `- Required review check name: \`${config.requiredReviewCheckName}\``,
    "- Verification commands:",
    verification,
  ].join("\n");
}

function formatRoleOverlaySection(role: string, overlay: string | null): string[] {
  const trimmed = overlay?.trim();
  if (!trimmed) {
    return [];
  }
  return [
    `## Repository Role Overlay (\`.add/roles/${role}.md\` from default branch)`,
    "",
    trimmed,
    "",
  ];
}

function formatComments(comments: readonly RoleComment[]): string {
  if (comments.length === 0) {
    return "_No comments._";
  }
  return comments
    .map((comment) => {
      const author = comment.author.login || "unknown";
      return [
        `### Comment #${comment.id} by @${author} (${comment.createdAt})`,
        "",
        comment.body.trim() || "_(empty)_",
      ].join("\n");
    })
    .join("\n\n");
}

function formatIssueThread(issue: RoleIssueThread): string {
  return [
    `### Issue #${issue.number}: ${issue.title}`,
    `- Author: @${issue.author.login || "unknown"}`,
    `- State: ${issue.state}`,
    `- Created: ${issue.createdAt}`,
    "",
    issue.body.trim() || "_(empty description)_",
    "",
    "#### Issue Comments",
    "",
    formatComments(issue.comments),
  ].join("\n");
}

function formatReviews(reviews: readonly RolePullRequestReview[]): string {
  if (reviews.length === 0) {
    return "_No submitted reviews._";
  }
  return reviews
    .map((review) => {
      const author = review.author.login || "unknown";
      const commit = review.commitId ? ` (commit \`${review.commitId}\`)` : "";
      return [
        `### Review #${review.id} — ${review.state} by @${author}${commit}`,
        "",
        review.body.trim() || "_(no review body)_",
      ].join("\n");
    })
    .join("\n\n");
}

function formatInlineComments(comments: readonly RolePullRequestInlineComment[]): string {
  if (comments.length === 0) {
    return "_No inline review comments._";
  }
  return comments
    .map((comment) => {
      const author = comment.author.login || "unknown";
      const lineText = comment.line !== null ? `:${comment.line}` : "";
      const sideText = comment.side ? ` (${comment.side})` : "";
      return `- \`${comment.path}${lineText}\`${sideText} — @${author}: ${comment.body.trim() || "_(empty)_"}`;
    })
    .join("\n");
}

function formatCheckRuns(checkRuns: readonly RoleCheckRun[]): string {
  if (checkRuns.length === 0) {
    return "_No check runs reported for this head SHA._";
  }
  return checkRuns
    .map((run) => {
      const conclusion = run.conclusion ?? "pending";
      return `- \`${run.name}\`: status=\`${run.status}\`, conclusion=\`${conclusion}\``;
    })
    .join("\n");
}

function formatFailingLogs(logs: readonly RoleWorkflowJobLog[]): string {
  if (logs.length === 0) {
    return "_No failing workflow logs available._";
  }
  return logs
    .map((log) =>
      [
        `### Failing Job: ${log.runName} / ${log.jobName} (${log.conclusion ?? "failure"})`,
        "```text",
        log.logTail.trim() || "(empty log)",
        "```",
      ].join("\n"),
    )
    .join("\n\n");
}

export function buildPlannerPrompt(input: PlannerPromptInput): string {
  const sections: string[] = [
    "# ADD Role: `planner` (Read-Only Planning Session)",
    "",
    `You are acting in the \`add-planner\` role for repository \`${input.repoSlug}\`, planning Issue #${input.issue.number}.`,
    "",
    "## Mandatory Guardrails",
    "- Read `AGENTS.md` (if present) and inspect real files, exports, configs, and tests before making claims.",
    "- **Strictly read-only**: Do NOT create, edit, move, or delete any file, and do NOT run mutating commands.",
    "- **Zero GitHub credentials**: Do NOT run `git push`, `gh`, or GitHub API calls. Return your Markdown plan directly; the dispatcher posts it as `planner[bot]`.",
    input.resumed
      ? "- **Resumed session**: Incorporate the latest human feedback and update the plan cleanly (restate the updated concise plan in full if clearer)."
      : "- **Fresh session**: Produce a complete, self-contained plan grounded in the current Issue thread and repository state.",
    "",
    "## Trusted Repository Configuration",
    formatConfigSummary(input.repoConfig, input.defaultBranch),
    "",
    ...formatRoleOverlaySection("planner", input.roleOverlay),
    "## Trigger",
    `- Requested by: @${input.actor}`,
    `- Session mode: ${input.resumed ? "resumed" : "fresh"}`,
    ...(input.notes.trim() ? [`- Command notes: ${input.notes.trim()}`] : []),
    "",
    "## Issue Thread (Full Context)",
    formatIssueThread(input.issue),
    "",
    "## Required Output Format (Markdown)",
    "Return a concise, well-structured Markdown plan with these sections:",
    "1. **Goal & Constraints**",
    "2. **Affected Files & Module Boundaries**",
    "3. **Ordered Implementation Steps**",
    "4. **Verification Plan**",
    "5. **Risks / Open Questions**",
  ];

  return sections.join("\n");
}

export function buildImplementerPrompt(input: ImplementerPromptInput): string {
  const modeLabel =
    input.mode === "implement"
      ? "Issue Implementation (`/implement`)"
      : input.mode === "fix"
        ? "Pull Request Fix (`/fix`)"
        : `Automated CI Failure Fix (${input.autoFixAttempt ?? 1}/${input.maxAutoFixAttempts ?? 2})`;

  const sections: string[] = [
    "# ADD Role: `implementer` (Isolated Worktree Execution)",
    "",
    `You are acting in the \`add-implementer\` role for repository \`${input.repoSlug}\` on branch \`${input.branchName}\`.`,
    `Task mode: **${modeLabel}** (${input.resumed ? "resumed session" : "fresh session"}).`,
    "",
    "## Mandatory Guardrails & Zero-Credential Contract",
    "- Read `AGENTS.md` (if present) before editing code and strictly follow module dependency boundaries and security invariants.",
    "- **Zero GitHub credentials**: Do NOT run `git push`, `gh`, or GitHub API calls. All pushes and PR creation/updates happen in the dispatcher after you finish.",
    "- **Preserve bot git identity**: Commit locally using the pre-configured worktree git author identity. Do NOT override `user.name` or `user.email`.",
    ...(input.actor
      ? [`- Optionally include commit trailer: \`Triggered-by: @${input.actor}\`.`]
      : []),
    "- Never read, print, commit, or log `.pem` keys, tokens, or secrets.",
    "- Do NOT modify `.github/workflows/` unless explicitly authorized in the Issue/human notes and allowed by repo invariants.",
    "- Run all configured verification commands before committing. Fix any lint, format, type, test, or build failure you introduce.",
    '- If you cannot proceed cleanly (ambiguity, missing requirement, forbidden invariant, or environment block): make **zero** new commits, leave the working tree clean, set `"blocked": true`, and explain clearly in `"summary"`.',
    "",
    "## Trusted Repository Configuration",
    formatConfigSummary(input.repoConfig, input.defaultBranch),
    "",
    ...formatRoleOverlaySection("implementer", input.roleOverlay),
    "## Trigger",
    ...(input.actor
      ? [`- Triggered by: @${input.actor}`]
      : ["- Triggered by: dispatcher auto-fix"]),
    ...(input.notes.trim() ? [`- Command notes: ${input.notes.trim()}`] : []),
    "",
  ];

  if (input.issue) {
    sections.push("## Linked Issue Thread (Full Context)", formatIssueThread(input.issue), "");
  }

  if (input.pullRequest) {
    const pr = input.pullRequest;
    sections.push(
      "## Pull Request Context",
      `- PR #${pr.number}: ${pr.title}`,
      `- Author: @${pr.author.login || "unknown"}`,
      `- Head: \`${pr.headRef}\` (\`${pr.headSha}\`) → Base: \`${pr.baseRef}\``,
      `- Draft: ${pr.draft ? "yes" : "no"}`,
      "",
      pr.body.trim() || "_(empty PR description)_",
      "",
      "### PR Top-Level Comments",
      "",
      formatComments(input.prComments ?? []),
      "",
    );
  }

  if (input.reviews && input.reviews.length > 0) {
    sections.push("## Submitted PR Reviews", "", formatReviews(input.reviews), "");
  }

  if (input.inlineComments && input.inlineComments.length > 0) {
    sections.push("## Inline Review Comments", "", formatInlineComments(input.inlineComments), "");
  }

  if (input.failingLogs && input.failingLogs.length > 0) {
    sections.push("## Failing CI Logs", "", formatFailingLogs(input.failingLogs), "");
  }

  sections.push(
    "## Required Strict JSON Output",
    "Return **only** a JSON object matching `implementer-output.json` (`additionalProperties: false`):",
    "```json",
    "{",
    '  "prTitle": "feat: concise Conventional Commit style PR title",',
    '  "summary": "Markdown PR body describing changes and verification, or diagnostic explanation when blocked / zero commits made.",',
    '  "blocked": false',
    "}",
    "```",
  );

  return sections.join("\n");
}

export function buildReviewerPrompt(input: ReviewerPromptInput): string {
  const pr = input.pullRequest;
  const triggerLine =
    input.trigger === "auto-ci-green"
      ? `Automatic review on green \`${input.repoConfig.ciCheckName}\` check`
      : `Manual \`/review\` requested by @${input.actor ?? "unknown"}`;

  const sections: string[] = [
    "# ADD Role: `reviewer` (Fresh Read-Only Audit)",
    "",
    `You are acting in the \`add-reviewer\` role for repository \`${input.repoSlug}\`, reviewing PR #${pr.number} at head SHA \`${pr.headSha}\`.`,
    "",
    "## Mandatory Guardrails",
    "- Read `AGENTS.md` (if present) before auditing the diff.",
    "- **Always fresh & strictly read-only**: Do NOT modify, create, or delete any file, and do NOT make git commits.",
    "- **Zero GitHub credentials**: Do NOT run `git push`, `gh`, or GitHub API calls. The dispatcher publishes your formal PR Review and the `agent-review` Check Run bound to the exact head SHA.",
    `- Inspect the exact diff against \`origin/${pr.baseRef}...${pr.headSha}\` (using read-only git commands like \`git diff\`, \`git log\`, and file reads).`,
    "",
    "## Trusted Repository Configuration",
    formatConfigSummary(input.repoConfig, input.defaultBranch),
    "",
    ...formatRoleOverlaySection("reviewer", input.roleOverlay),
    "## Trigger",
    `- ${triggerLine}`,
    ...(input.focus.trim() ? [`- Requested focus: ${input.focus.trim()}`] : []),
    "",
    "## Pull Request Details",
    `- PR #${pr.number}: ${pr.title}`,
    `- Author: @${pr.author.login || "unknown"}`,
    `- Head: \`${pr.headRef}\` (\`${pr.headSha}\`) → Base: \`${pr.baseRef}\``,
    `- Draft: ${pr.draft ? "yes" : "no"}`,
    "",
    pr.body.trim() || "_(empty PR description)_",
    "",
    "### PR Comments",
    "",
    formatComments(input.prComments),
    "",
  ];

  if (input.linkedIssues.length > 0) {
    sections.push(
      "## Linked Issue(s)",
      "",
      input.linkedIssues.map(formatIssueThread).join("\n\n---\n\n"),
      "",
    );
  }

  sections.push("## Check Runs on Head SHA", formatCheckRuns(input.checkRuns), "");

  if (input.failingLogs.length > 0) {
    sections.push("## Failing CI Logs", "", formatFailingLogs(input.failingLogs), "");
  }

  sections.push(
    "## Audit Checklist",
    "1. **Correctness & scope** — Satisfies linked Issue / requirements without unintended side effects or churn.",
    "2. **Architecture & module boundaries** — Respects `docs/architecture.md` (if present) and `AGENTS.md` acyclic import rules.",
    "3. **Security invariants** — No leaked credentials/keys, fail-closed auth/allowlist, trusted config ref, no bot loops, atomic state writes, no unauthorized `.github/workflows/` edits.",
    "4. **Tests & CI status** — Meaningful tests covering changed behavior and edge cases; CI green.",
    "5. **Diff hygiene** — No dead code, swallowed errors, brittle assumptions, or style inconsistencies.",
    "",
    "## Verdict Policy",
    "- `APPROVE`: Only when zero blocking defects, security/invariant violations, missing required tests, or unresolved CI failures remain.",
    "- `REQUEST_CHANGES`: When any blocking defect, invariant violation, security issue, missing required test, or unresolved CI failure is present.",
    "",
    "## Required Strict JSON Output",
    "Return **only** a JSON object matching `reviewer-output.json` (`additionalProperties: false`):",
    "```json",
    "{",
    '  "verdict": "APPROVE",',
    '  "summary": "Concise markdown review summary covering checklist status, blocking findings, and non-blocking notes.",',
    '  "checkSummary": "One-line summary for the GitHub agent-review Check Run.",',
    '  "inlineComments": [',
    "    {",
    '      "path": "src/example.ts",',
    '      "line": 42,',
    '      "side": "RIGHT",',
    '      "body": "Specific, actionable finding tied to this line in the diff."',
    "    }",
    "  ]",
    "}",
    "```",
  );

  return sections.join("\n");
}
