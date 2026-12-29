import { describe, expect, it } from "vitest";
import { RepoConfigSchema } from "../config/index.js";
import {
  buildImplementerPrompt,
  buildPlannerPrompt,
  buildReviewerPrompt,
  type RoleIssueThread,
  type RolePullRequest,
} from "./index.js";

const repoConfig = RepoConfigSchema.parse({
  verification: ["npm run check", "npm test"],
  ciCheckName: "ci",
  requiredReviewCheckName: "agent-review",
});

const sampleIssue: RoleIssueThread = {
  number: 42,
  title: "Add health check",
  body: "Expose a /health endpoint.",
  state: "open",
  author: { login: "alice", type: "User" },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T01:00:00Z",
  comments: [
    {
      id: 10,
      body: "Include version in JSON payload.",
      author: { login: "alice", type: "User" },
      createdAt: "2026-01-01T01:00:00Z",
      updatedAt: "2026-01-01T01:00:00Z",
    },
  ],
};

const samplePr: RolePullRequest = {
  number: 7,
  title: "feat: add health check",
  body: "Closes #42",
  state: "open",
  draft: false,
  headRef: "add/issue-42",
  headSha: "deadbeef1234",
  baseRef: "main",
  author: { login: "demo-implementer[bot]", type: "Bot" },
  htmlUrl: "https://github.com/octo/demo/pull/7",
};

describe("role prompt builders", () => {
  it("builds fresh and resumed planner prompts with overlays and full issue thread", () => {
    const freshPrompt = buildPlannerPrompt({
      repoSlug: "octo/demo",
      defaultBranch: "main",
      repoConfig,
      roleOverlay: "Prefer minimal diffs.",
      issue: sampleIssue,
      actor: "alice",
      notes: "Focus on API surface",
      resumed: false,
    });

    expect(freshPrompt).toContain("Strictly read-only");
    expect(freshPrompt).toContain("Fresh session");
    expect(freshPrompt).toContain("Prefer minimal diffs.");
    expect(freshPrompt).toContain("Issue #42: Add health check");
    expect(freshPrompt).toContain("Include version in JSON payload.");
    expect(freshPrompt).toContain("Focus on API surface");
    expect(freshPrompt).toContain("npm run check");

    const resumedPrompt = buildPlannerPrompt({
      repoSlug: "octo/demo",
      defaultBranch: "main",
      repoConfig,
      roleOverlay: null,
      issue: sampleIssue,
      actor: "alice",
      notes: "Also add unit test plan",
      resumed: true,
    });

    expect(resumedPrompt).toContain("Resumed session");
    expect(resumedPrompt).not.toContain("Repository Role Overlay");
  });

  it("builds implementer prompts for implement, fix, and auto-fix modes", () => {
    const implPrompt = buildImplementerPrompt({
      repoSlug: "octo/demo",
      defaultBranch: "main",
      repoConfig,
      roleOverlay: "Follow ESM imports.",
      mode: "implement",
      branchName: "add/issue-42",
      actor: "alice",
      notes: "Keep it simple",
      resumed: false,
      issue: sampleIssue,
    });

    expect(implPrompt).toContain("Issue Implementation (`/implement`)");
    expect(implPrompt).toContain("Zero GitHub credentials");
    expect(implPrompt).toContain("Triggered-by: @alice");
    expect(implPrompt).toContain("Follow ESM imports.");
    expect(implPrompt).toContain("implementer-output.json");

    const fixPrompt = buildImplementerPrompt({
      repoSlug: "octo/demo",
      defaultBranch: "main",
      repoConfig,
      roleOverlay: null,
      mode: "auto-fix",
      branchName: "add/issue-42",
      actor: null,
      notes: "",
      resumed: true,
      pullRequest: samplePr,
      prComments: sampleIssue.comments,
      reviews: [
        {
          id: 5,
          state: "CHANGES_REQUESTED",
          body: "Missing assertion",
          author: { login: "demo-reviewer[bot]", type: "Bot" },
          commitId: "deadbeef1234",
          submittedAt: "2026-01-01T02:00:00Z",
        },
      ],
      inlineComments: [
        {
          id: 9,
          path: "src/health.ts",
          line: 14,
          side: "RIGHT",
          body: "Return status ok",
          author: { login: "demo-reviewer[bot]", type: "Bot" },
          createdAt: "2026-01-01T02:00:00Z",
        },
      ],
      failingLogs: [
        {
          runId: 100,
          runName: "CI",
          jobId: 200,
          jobName: "ci",
          conclusion: "failure",
          logTail: "FAIL src/health.test.ts",
        },
      ],
      autoFixAttempt: 2,
      maxAutoFixAttempts: 2,
    });

    expect(fixPrompt).toContain("Automated CI Failure Fix (2/2)");
    expect(fixPrompt).toContain("resumed session");
    expect(fixPrompt).toContain("Missing assertion");
    expect(fixPrompt).toContain("src/health.ts:14");
    expect(fixPrompt).toContain("FAIL src/health.test.ts");
    expect(fixPrompt).not.toContain("Triggered-by:");
  });

  it("builds fresh reviewer prompt with check runs, linked issues, and strict JSON schema", () => {
    const prompt = buildReviewerPrompt({
      repoSlug: "octo/demo",
      defaultBranch: "main",
      repoConfig,
      roleOverlay: "Audit security carefully.",
      pullRequest: samplePr,
      prComments: [],
      linkedIssues: [sampleIssue],
      checkRuns: [
        {
          id: 1,
          name: "ci",
          status: "completed",
          conclusion: "success",
          headSha: "deadbeef1234",
          htmlUrl: null,
        },
      ],
      failingLogs: [],
      actor: null,
      focus: "Security",
      trigger: "auto-ci-green",
    });

    expect(prompt).toContain("Always fresh & strictly read-only");
    expect(prompt).toContain("Automatic review on green `ci` check");
    expect(prompt).toContain("Audit security carefully.");
    expect(prompt).toContain("Requested focus: Security");
    expect(prompt).toContain("Issue #42: Add health check");
    expect(prompt).toContain("`ci`: status=`completed`, conclusion=`success`");
    expect(prompt).toContain("reviewer-output.json");
  });
});
