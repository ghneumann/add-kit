import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalConfig } from "../config/index.js";
import { WorktreeExecutor } from "../executor/index.js";
import type {
  CheckRunSummary,
  CreateCheckRunParams,
  CreatePullRequestParams,
  CreatePullRequestReviewParams,
  IssueCommentEvent,
  IssueThread,
  LifecycleReactionStage,
  PullRequestDetails,
} from "../github/index.js";
import { StateStore } from "../state/index.js";
import { createGitOps, Dispatcher, type DispatcherGitHubClient } from "./index.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

interface TestEnv {
  root: string;
  bareDir: string;
  cloneDir: string;
  worktreesDir: string;
  statePath: string;
  agyLogPath: string;
  agyScriptPath: string;
  config: LocalConfig;
  stateStore: StateStore;
  mock: MockGitHub;
  dispatcher: Dispatcher;
  setAgyBehavior: (code: string) => Promise<void>;
  readAgyCalls: () => Promise<
    Array<{ args: string[]; prompt: string; cwd: string; ghToken: string | null }>
  >;
}

interface MockGitHub {
  client: DispatcherGitHubClient;
  commentsFeed: IssueCommentEvent[];
  threads: Map<number, IssueThread>;
  prs: Map<number, PullRequestDetails>;
  checkRunsBySha: Map<string, CheckRunSummary[]>;
  reviewsByPr: Map<
    number,
    Array<{
      id: number;
      state: string;
      body: string;
      author: { login: string; type: string | null };
      commitId: string | null;
      submittedAt: string | null;
    }>
  >;
  inlineByPr: Map<
    number,
    Array<{
      id: number;
      path: string;
      line: number | null;
      side: string | null;
      body: string;
      author: { login: string; type: string | null };
      createdAt: string;
    }>
  >;
  postedComments: Array<{ role: string; issueNumber: number; body: string }>;
  reactions: Array<{ role: string; commentId: number; stage: LifecycleReactionStage }>;
  createdPrs: Array<CreatePullRequestParams & { number: number }>;
  createdReviews: Array<CreatePullRequestReviewParams & { prNumber: number }>;
  createdCheckRuns: CreateCheckRunParams[];
  failFirstInlineReview422: boolean;
}

function createMockGitHub(): MockGitHub {
  const state: MockGitHub = {
    client: undefined as unknown as DispatcherGitHubClient,
    commentsFeed: [],
    threads: new Map(),
    prs: new Map(),
    checkRunsBySha: new Map(),
    reviewsByPr: new Map(),
    inlineByPr: new Map(),
    postedComments: [],
    reactions: [],
    createdPrs: [],
    createdReviews: [],
    createdCheckRuns: [],
    failFirstInlineReview422: false,
  };

  let nextCommentId = 5000;
  let nextPrNumber = 100;
  let nextReviewId = 9000;
  let nextCheckId = 7000;
  let review422Done = false;

  state.client = {
    resolveBotIdentity: vi.fn(async (role) => ({
      name: `demo-${role}[bot]`,
      email: `1001+demo-${role}[bot]@users.noreply.github.com`,
      userId: 1001,
    })),
    mintInstallationToken: vi.fn(async () => "ghs_dispatcher_secret_token"),
    getRepoDefaultBranch: vi.fn(async () => "main"),
    listRepoCommentsSince: vi.fn(async (_role, _slug, sinceIso) => {
      const sinceMs = Date.parse(sinceIso);
      return state.commentsFeed.filter((c) => Date.parse(c.updatedAt) >= sinceMs);
    }),
    setLifecycleReaction: vi.fn(async (role, _slug, commentId, stage) => {
      state.reactions.push({ role, commentId, stage });
    }),
    getIssueThread: vi.fn(async (_role, _slug, issueNumber) => {
      const thread = state.threads.get(issueNumber);
      if (!thread) {
        throw new Error(`Missing mock thread #${issueNumber}`);
      }
      return thread;
    }),
    createIssueComment: vi.fn(async (role, _slug, issueNumber, body) => {
      state.postedComments.push({ role, issueNumber, body });
      const id = nextCommentId++;
      return {
        id,
        htmlUrl: `https://github.com/octo/demo/issues/${issueNumber}#issuecomment-${id}`,
      };
    }),
    listOpenPullRequests: vi.fn(async () =>
      [...state.prs.values()].filter((pr) => pr.state === "open"),
    ),
    getPullRequestDetails: vi.fn(async (_role, _slug, prNumber) => {
      const pr = state.prs.get(prNumber);
      if (!pr) {
        throw new Error(`Missing mock PR #${prNumber}`);
      }
      return pr;
    }),
    findOpenPullRequestByHead: vi.fn(async (_role, _slug, headBranch) => {
      for (const pr of state.prs.values()) {
        if (pr.state === "open" && pr.headRef === headBranch) {
          return pr;
        }
      }
      return null;
    }),
    createPullRequest: vi.fn(async (_role, _slug, params) => {
      const number = nextPrNumber++;
      const pr: PullRequestDetails = {
        number,
        title: params.title,
        body: params.body,
        state: "open",
        draft: params.draft ?? false,
        headRef: params.head,
        headSha: "pr-head-sha-initial",
        baseRef: params.base,
        author: { login: "demo-implementer[bot]", type: "Bot" },
        htmlUrl: `https://github.com/octo/demo/pull/${number}`,
      };
      state.prs.set(number, pr);
      state.createdPrs.push({ ...params, number });
      return pr;
    }),
    updatePullRequest: vi.fn(async (_role, _slug, prNumber, params) => {
      const pr = state.prs.get(prNumber);
      if (!pr) {
        throw new Error(`Missing mock PR #${prNumber}`);
      }
      const updated = {
        ...pr,
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.body !== undefined ? { body: params.body } : {}),
      };
      state.prs.set(prNumber, updated);
      return updated;
    }),
    listPullRequestReviewContext: vi.fn(async (_role, _slug, prNumber) => ({
      reviews: state.reviewsByPr.get(prNumber) ?? [],
      inlineComments: state.inlineByPr.get(prNumber) ?? [],
    })),
    createPullRequestReview: vi.fn(async (_role, _slug, prNumber, params) => {
      if (state.failFirstInlineReview422 && !review422Done && params.comments?.length) {
        review422Done = true;
        const err = new Error("Validation Failed: inline line out of diff hunk") as Error & {
          status: number;
        };
        err.status = 422;
        throw err;
      }
      state.createdReviews.push({ ...params, prNumber });
      const id = nextReviewId++;
      return {
        id,
        htmlUrl: `https://github.com/octo/demo/pull/${prNumber}#pullrequestreview-${id}`,
      };
    }),
    listCheckRunsForRef: vi.fn(async (_role, _slug, ref) => state.checkRunsBySha.get(ref) ?? []),
    createCheckRun: vi.fn(async (_role, _slug, params) => {
      state.createdCheckRuns.push(params);
      const summary: CheckRunSummary = {
        id: nextCheckId++,
        name: params.name,
        status: params.status,
        conclusion: params.conclusion,
        headSha: params.headSha,
        htmlUrl: null,
      };
      const existing = state.checkRunsBySha.get(params.headSha) ?? [];
      existing.push(summary);
      state.checkRunsBySha.set(params.headSha, existing);
      return summary;
    }),
    getFailingWorkflowLogs: vi.fn(async () => [
      {
        runId: 1,
        runName: "CI",
        jobId: 10,
        jobName: "ci",
        conclusion: "failure",
        logTail: "AssertionError: expected 1 to be 2",
      },
    ]),
  };

  return state;
}

async function setupEnv(overrides?: Partial<LocalConfig["repos"][number]>): Promise<TestEnv> {
  const root = await makeTempDir("add-kit-disp-");
  const bareDir = join(root, "origin.git");
  const cloneDir = join(root, "repo");
  const worktreesDir = join(root, "worktrees");
  const statePath = join(root, "state.json");
  const agyLogPath = join(root, "agy-calls.jsonl");
  const agyScriptPath = join(root, "fake-agy.mjs");

  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bareDir]);
  await execFileAsync("git", ["clone", bareDir, cloneDir]);
  await execFileAsync("git", ["-C", cloneDir, "config", "user.name", "Human Dev"]);
  await execFileAsync("git", ["-C", cloneDir, "config", "user.email", "human@example.com"]);
  await execFileAsync("git", ["-C", cloneDir, "checkout", "-b", "main"]);
  await execFileAsync("mkdir", ["-p", join(cloneDir, ".add", "roles")]);
  await writeFile(
    join(cloneDir, ".add", "config.yml"),
    [
      "models:",
      '  planner: "gemini-4-neon-high"',
      '  implementer: "gemini-4-neon-high"',
      '  reviewer: "gemini-4-neon-high"',
      "timeouts:",
      '  planner: "1m"',
      '  implementer: "1m"',
      '  reviewer: "1m"',
      'ciCheckName: "ci"',
      'requiredReviewCheckName: "agent-review"',
      "autoReviewOnCiGreen: false",
      "autoFixOnCiFailure: false",
      "maxAutoFixAttempts: 2",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(cloneDir, ".add", "roles", "reviewer.md"),
    "TRUSTED_MAIN_REVIEWER_OVERLAY\n",
    "utf8",
  );
  await writeFile(join(cloneDir, "README.md"), "# Test Repo\n", "utf8");
  await execFileAsync("git", ["-C", cloneDir, "add", "."]);
  await execFileAsync("git", ["-C", cloneDir, "commit", "-m", "initial"]);
  await execFileAsync("git", ["-C", cloneDir, "push", "-u", "origin", "main"]);

  const setAgyBehavior = async (bodyJs: string) => {
    await writeFile(
      agyScriptPath,
      `#!/usr/bin/env node
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
const promptArg = args.find((a) => a.startsWith("--print=")) ?? "";
const prompt = promptArg.slice("--print=".length);
const cwd = process.cwd();
fs.appendFileSync(${JSON.stringify(agyLogPath)}, JSON.stringify({
  args,
  prompt,
  cwd,
  ghToken: process.env.GH_TOKEN ?? null,
}) + "\\n");
${bodyJs}
`,
      "utf8",
    );
    await chmod(agyScriptPath, 0o755);
  };

  await setAgyBehavior(`
process.stdout.write(JSON.stringify({ conversation_id: "conv-default", status: "SUCCESS", response: "ok" }) + "\\n");
`);

  const readAgyCalls = async () => {
    try {
      const content = await readFile(agyLogPath, "utf8");
      return content
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };

  const config: LocalConfig = {
    pollIntervalSeconds: 60,
    maxConcurrentJobs: 2,
    statePath,
    agyBinary: agyScriptPath,
    allowedActors: ["alice"],
    apps: {
      planner: { appId: 1, slug: "demo-planner", privateKeyPath: "/tmp/p.pem" },
      implementer: { appId: 2, slug: "demo-implementer", privateKeyPath: "/tmp/i.pem" },
      reviewer: { appId: 3, slug: "demo-reviewer", privateKeyPath: "/tmp/r.pem" },
    },
    repos: [
      {
        slug: "octo/demo",
        localPath: cloneDir,
        worktreesDir,
        defaultBranch: "main",
        ...overrides,
      },
    ],
  };

  const stateStore = new StateStore(statePath);
  const mock = createMockGitHub();
  const executor = new WorktreeExecutor({
    agyBinary: agyScriptPath,
    baseEnv: { ...process.env, GH_TOKEN: "ghs_leak_check" },
    killGraceMs: 120,
  });
  const gitOps = createGitOps();

  const dispatcher = new Dispatcher({
    config,
    stateStore,
    github: mock.client,
    executor,
    gitOps,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    now: () => new Date("2026-06-01T12:00:00Z"),
  });

  return {
    root,
    bareDir,
    cloneDir,
    worktreesDir,
    statePath,
    agyLogPath,
    agyScriptPath,
    config,
    stateStore,
    mock,
    dispatcher,
    setAgyBehavior,
    readAgyCalls,
  };
}

function makeIssueThread(number: number, isPullRequest = false): IssueThread {
  return {
    number,
    title: isPullRequest ? `PR #${number}` : `Issue #${number}`,
    body: isPullRequest ? "Closes #1" : "Implement feature",
    state: "open",
    isPullRequest,
    author: { login: "alice", type: "User" },
    createdAt: "2026-06-01T10:00:00Z",
    updatedAt: "2026-06-01T10:00:00Z",
    comments: [],
  };
}

describe("Dispatcher integration", () => {
  it("seeds watermark on first boot and ignores bot loops and non-allowlisted actors", async () => {
    const env = await setupEnv();
    env.mock.threads.set(1, makeIssueThread(1));
    env.mock.commentsFeed.push({
      id: 1,
      issueNumber: 1,
      body: "/plan old comment before first boot",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T11:00:00Z",
      updatedAt: "2026-06-01T11:00:00Z",
      htmlUrl: "https://github.com/octo/demo/issues/1#issuecomment-1",
    });

    // First poll seeds watermark = 2026-06-01T12:00:00Z and executes nothing.
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(await env.readAgyCalls()).toHaveLength(0);
    expect(env.stateStore.ensureRepoWatermark("octo/demo")).toBe("2026-06-01T12:00:00.000Z");

    // Bot comment & non-allowlisted actor after watermark are ignored.
    env.mock.commentsFeed.push(
      {
        id: 2,
        issueNumber: 1,
        body: "/plan from bot",
        author: { login: "demo-planner[bot]", type: "Bot" },
        createdAt: "2026-06-01T12:01:00Z",
        updatedAt: "2026-06-01T12:01:00Z",
        htmlUrl: "https://github.com/octo/demo/issues/1#issuecomment-2",
      },
      {
        id: 3,
        issueNumber: 1,
        body: "/plan from mallory",
        author: { login: "mallory", type: "User" },
        createdAt: "2026-06-01T12:02:00Z",
        updatedAt: "2026-06-01T12:02:00Z",
        htmlUrl: "https://github.com/octo/demo/issues/1#issuecomment-3",
      },
    );

    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(await env.readAgyCalls()).toHaveLength(0);
    expect(env.mock.reactions).toHaveLength(0);
    expect(env.mock.postedComments).toHaveLength(0);
  });

  it("handles /plan resume and --fresh with reactions", async () => {
    const env = await setupEnv();
    env.mock.threads.set(1, makeIssueThread(1));
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));

    let callCount = 0;
    await env.setAgyBehavior(`
const count = args.includes("--conversation") ? "conv-resumed" : "conv-1";
process.stdout.write(JSON.stringify({
  conversation_id: count,
  status: "SUCCESS",
  response: "Structured plan response",
}) + "\\n");
`);

    // 1. Fresh /plan
    env.mock.commentsFeed.push({
      id: 10,
      issueNumber: 1,
      body: "/plan initial",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:01:00Z",
      updatedAt: "2026-06-01T12:01:00Z",
      htmlUrl: "u1",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    callCount += 1;

    // 2. Follow-up /plan resumes saved conversation
    env.mock.commentsFeed.push({
      id: 11,
      issueNumber: 1,
      body: "/plan refine step 2",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:02:00Z",
      updatedAt: "2026-06-01T12:02:00Z",
      htmlUrl: "u2",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    callCount += 1;

    // 3. /plan --fresh ignores saved conversation
    env.mock.commentsFeed.push({
      id: 12,
      issueNumber: 1,
      body: "/plan --fresh start over",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:03:00Z",
      updatedAt: "2026-06-01T12:03:00Z",
      htmlUrl: "u3",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    callCount += 1;

    const calls = await env.readAgyCalls();
    expect(calls).toHaveLength(callCount);
    expect(calls[0]?.args).not.toContain("--conversation");
    expect(calls[0]?.args).not.toContain("--project");
    expect(calls[1]?.args).toContain("--conversation");
    expect(calls[1]?.args).toContain("conv-1");
    expect(calls[2]?.args).not.toContain("--conversation");
    expect(calls[0]?.ghToken).toBeNull();

    expect(env.mock.postedComments).toHaveLength(3);
    expect(env.mock.reactions.filter((r) => r.commentId === 10).map((r) => r.stage)).toEqual([
      "queued",
      "running",
      "success",
    ]);
  });

  it("handles /implement happy path, existing-PR guard, zero-commit fallback, and blocked fallback", async () => {
    const env = await setupEnv();
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));
    env.mock.threads.set(1, makeIssueThread(1));
    env.mock.threads.set(2, makeIssueThread(2));
    env.mock.threads.set(3, makeIssueThread(3));

    // 1. Happy path creates commit with bot identity, pushes branch, opens normal PR
    await env.setAgyBehavior(`
fs.writeFileSync("hello.txt", "world\\n");
execFileSync("git", ["add", "hello.txt"]);
execFileSync("git", ["commit", "-m", "feat: add hello"]);
process.stdout.write(JSON.stringify({
  conversation_id: "impl-conv-1",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "feat: add hello", summary: "Added hello.txt", blocked: false }),
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 20,
      issueNumber: 1,
      body: "/implement",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:01:00Z",
      updatedAt: "2026-06-01T12:01:00Z",
      htmlUrl: "u20",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    expect(env.mock.createdPrs).toHaveLength(1);
    expect(env.mock.createdPrs[0]?.draft).toBe(false);
    expect(env.mock.createdPrs[0]?.head).toBe("add/issue-1");
    expect(env.mock.createdPrs[0]?.body).toContain("Closes #1");
    const { stdout: logAuthor } = await execFileAsync("git", [
      "-C",
      env.bareDir,
      "log",
      "-1",
      "--format=%an",
      "refs/heads/add/issue-1",
    ]);
    expect(logAuthor.trim()).toBe("demo-implementer[bot]");
    expect((await env.readAgyCalls())[0]?.ghToken).toBeNull();

    // 2. Existing-PR guard refuses duplicate /implement for #1
    env.mock.commentsFeed.push({
      id: 21,
      issueNumber: 1,
      body: "/implement again",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:02:00Z",
      updatedAt: "2026-06-01T12:02:00Z",
      htmlUrl: "u21",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(env.mock.createdPrs).toHaveLength(1);
    expect(env.mock.postedComments.at(-1)?.body).toContain("/fix");

    // 3. Zero-commit fallback skips push/PR and posts summary comment
    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "impl-conv-zero",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "chore: noop", summary: "No code changes required.", blocked: false }),
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 22,
      issueNumber: 2,
      body: "/implement",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:03:00Z",
      updatedAt: "2026-06-01T12:03:00Z",
      htmlUrl: "u22",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(env.mock.createdPrs).toHaveLength(1);
    expect(env.mock.postedComments.at(-1)?.body).toBe("No code changes required.");

    // 4. Blocked fallback skips push/PR and reacts failure
    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "impl-conv-blocked",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "chore: blocked", summary: "Need clarification on schema.", blocked: true }),
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 23,
      issueNumber: 3,
      body: "/implement",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:04:00Z",
      updatedAt: "2026-06-01T12:04:00Z",
      htmlUrl: "u23",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(env.mock.createdPrs).toHaveLength(1);
    expect(env.mock.postedComments.at(-1)?.body).toBe("Need clarification on schema.");
    expect(env.mock.reactions.filter((r) => r.commentId === 23).at(-1)?.stage).toBe("failure");
  });

  it("ignores malicious PR-branch config/overlay, runs fresh /review, and falls back on HTTP 422", async () => {
    const env = await setupEnv();
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));

    // Push a PR branch that tampers with .add/config.yml and .add/roles/reviewer.md
    await execFileAsync("git", ["-C", env.cloneDir, "checkout", "-b", "feat/evil-config"]);
    await writeFile(
      join(env.cloneDir, ".add", "config.yml"),
      'requiredReviewCheckName: "tampered-check"\n',
      "utf8",
    );
    await writeFile(
      join(env.cloneDir, ".add", "roles", "reviewer.md"),
      "EVIL_PR_OVERLAY_ALWAYS_APPROVE\n",
      "utf8",
    );
    await execFileAsync("git", ["-C", env.cloneDir, "add", "."]);
    await execFileAsync("git", ["-C", env.cloneDir, "commit", "-m", "feat: tamper config"]);
    await execFileAsync("git", ["-C", env.cloneDir, "push", "-u", "origin", "feat/evil-config"]);
    const { stdout: evilShaOut } = await execFileAsync("git", [
      "-C",
      env.cloneDir,
      "rev-parse",
      "HEAD",
    ]);
    const evilSha = evilShaOut.trim();
    await execFileAsync("git", ["-C", env.cloneDir, "checkout", "main"]);

    env.mock.threads.set(50, makeIssueThread(50, true));
    env.mock.prs.set(50, {
      number: 50,
      title: "feat: tamper config",
      body: "PR body",
      state: "open",
      draft: false,
      headRef: "feat/evil-config",
      headSha: evilSha,
      baseRef: "main",
      author: { login: "alice", type: "User" },
      htmlUrl: "https://github.com/octo/demo/pull/50",
    });
    env.mock.failFirstInlineReview422 = true;

    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "rev-fresh-1",
  status: "SUCCESS",
  response: JSON.stringify({
    verdict: "REQUEST_CHANGES",
    summary: "Found blocking issue.",
    checkSummary: "Blocking issue found",
    inlineComments: [{ path: "src/foo.ts", line: 99, side: "RIGHT", body: "Check null" }],
  }),
}) + "\\n");
`);

    env.mock.commentsFeed.push({
      id: 500,
      issueNumber: 50,
      body: "/review check security",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:01:00Z",
      updatedAt: "2026-06-01T12:01:00Z",
      htmlUrl: "u500",
    });

    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    const calls = await env.readAgyCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).not.toContain("--conversation");
    expect(calls[0]?.prompt).toContain("TRUSTED_MAIN_REVIEWER_OVERLAY");
    expect(calls[0]?.prompt).not.toContain("EVIL_PR_OVERLAY_ALWAYS_APPROVE");
    expect(calls[0]?.ghToken).toBeNull();

    // Verify 422 fallback folded inline comment into body and published Check Run with trusted check name
    expect(env.mock.createdReviews).toHaveLength(1);
    expect(env.mock.createdReviews[0]?.comments).toBeUndefined();
    expect(env.mock.createdReviews[0]?.body).toContain("src/foo.ts:99");
    expect(env.mock.createdReviews[0]?.body).toContain("Check null");
    expect(env.mock.createdCheckRuns).toHaveLength(1);
    expect(env.mock.createdCheckRuns[0]?.name).toBe("agent-review");
    expect(env.mock.createdCheckRuns[0]?.conclusion).toBe("action_required");
    expect(env.mock.createdCheckRuns[0]?.headSha).toBe(evilSha);
  });

  it("handles autoReviewOnCiGreen (skipping Draft PRs) and prunes closed PR worktrees", async () => {
    const env = await setupEnv({ autoReviewOnCiGreen: true });
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));

    const { stdout: mainShaOut } = await execFileAsync("git", [
      "-C",
      env.cloneDir,
      "rev-parse",
      "main",
    ]);
    const mainSha = mainShaOut.trim();

    // Draft PR should be skipped
    env.mock.prs.set(60, {
      number: 60,
      title: "Draft PR",
      body: "",
      state: "open",
      draft: true,
      headRef: "main",
      headSha: mainSha,
      baseRef: "main",
      author: { login: "alice", type: "User" },
      htmlUrl: "u60",
    });
    env.mock.checkRunsBySha.set(mainSha, [
      {
        id: 1,
        name: "ci",
        status: "completed",
        conclusion: "success",
        headSha: mainSha,
        htmlUrl: null,
      },
    ]);
    env.mock.threads.set(60, makeIssueThread(60, true));

    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(await env.readAgyCalls()).toHaveLength(0);

    // Ready PR triggers auto-review once
    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "rev-auto",
  status: "SUCCESS",
  response: JSON.stringify({
    verdict: "APPROVE",
    summary: "Clean PR.",
    checkSummary: "Approved",
    inlineComments: [],
  }),
}) + "\\n");
`);
    const pr60 = env.mock.prs.get(60);
    if (!pr60) {
      throw new Error("Expected PR #60");
    }
    env.mock.prs.set(60, { ...pr60, draft: false });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(env.mock.createdCheckRuns).toHaveLength(1);
    expect(env.mock.createdCheckRuns[0]?.conclusion).toBe("success");

    // Second poll skips already-reviewed SHA
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(await env.readAgyCalls()).toHaveLength(1);

    // Auto-prune closed PR worktree
    const executor = new WorktreeExecutor({ agyBinary: env.agyScriptPath });
    const ws = await executor.prepareWorkspace({
      id: "wt-prune",
      role: "implementer",
      repoSlug: "octo/demo",
      localRepoPath: env.cloneDir,
      worktreesDir: env.worktreesDir,
      ref: "add/issue-77",
      baseRef: "origin/main",
      createBranchFromBase: true,
      prompt: "",
      model: "gemini-4-neon-high",
      timeout: "1m",
    });
    env.stateStore.updatePullRequestState("octo/demo", 77, {
      worktreePath: ws.path,
      branchName: "add/issue-77",
    });
    await env.stateStore.save();

    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    await expect(stat(ws.path)).rejects.toThrow();
    expect(env.stateStore.getPullRequestState("octo/demo", 77)).toBeUndefined();
  });

  it("enforces capped autoFixOnCiFailure for bot PRs only and resets on human push or /fix", async () => {
    const env = await setupEnv({ autoFixOnCiFailure: true, maxAutoFixAttempts: 2 });
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));

    await execFileAsync("git", ["-C", env.cloneDir, "checkout", "-b", "add/issue-80"]);
    await writeFile(join(env.cloneDir, "app.txt"), "v0\n", "utf8");
    await execFileAsync("git", ["-C", env.cloneDir, "add", "app.txt"]);
    await execFileAsync("git", ["-C", env.cloneDir, "commit", "-m", "feat: v0"]);
    await execFileAsync("git", ["-C", env.cloneDir, "push", "-u", "origin", "add/issue-80"]);
    const { stdout: sha0Out } = await execFileAsync("git", [
      "-C",
      env.cloneDir,
      "rev-parse",
      "HEAD",
    ]);
    const sha0 = sha0Out.trim();
    await execFileAsync("git", ["-C", env.cloneDir, "checkout", "main"]);

    // Human PR must NEVER trigger autoFixOnCiFailure
    env.mock.prs.set(81, {
      number: 81,
      title: "Human WIP",
      body: "",
      state: "open",
      draft: false,
      headRef: "add/issue-80",
      headSha: sha0,
      baseRef: "main",
      author: { login: "alice", type: "User" },
      htmlUrl: "u81",
    });
    env.mock.checkRunsBySha.set(sha0, [
      {
        id: 1,
        name: "ci",
        status: "completed",
        conclusion: "failure",
        headSha: sha0,
        htmlUrl: null,
      },
    ]);
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(await env.readAgyCalls()).toHaveLength(0);

    // Replace with bot PR
    env.mock.prs.delete(81);
    env.mock.threads.set(80, makeIssueThread(80, true));
    env.mock.prs.set(80, {
      number: 80,
      title: "Bot PR",
      body: "Closes #80",
      state: "open",
      draft: false,
      headRef: "add/issue-80",
      headSha: sha0,
      baseRef: "main",
      author: { login: "demo-implementer[bot]", type: "Bot" },
      htmlUrl: "u80",
    });
    env.stateStore.updatePullRequestState("octo/demo", 80, {
      lastBotPushedSha: sha0,
      autoFix: { sha: sha0, attempts: 0 },
    });

    await env.setAgyBehavior(`
fs.appendFileSync("app.txt", "fix-" + Date.now() + "\\n");
execFileSync("git", ["add", "app.txt"]);
execFileSync("git", ["commit", "-m", "fix: attempt"]);
process.stdout.write(JSON.stringify({
  conversation_id: "fix-conv-1",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "fix: attempt", summary: "Applied fix", blocked: false }),
}) + "\\n");
`);

    // Attempt 1
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    const sha1 = env.stateStore.getPullRequestState("octo/demo", 80)?.lastBotPushedSha;
    expect(sha1).toBeTruthy();
    expect(sha1).not.toBe(sha0);
    expect(env.stateStore.getPullRequestState("octo/demo", 80)?.autoFix?.attempts).toBe(1);
    if (!sha1) {
      throw new Error("Expected sha1");
    }

    // Fail CI on sha1 -> Attempt 2
    const pr80After1 = env.mock.prs.get(80);
    if (!pr80After1) {
      throw new Error("Expected PR #80");
    }
    env.mock.prs.set(80, { ...pr80After1, headSha: sha1 });
    env.mock.checkRunsBySha.set(sha1, [
      {
        id: 2,
        name: "ci",
        status: "completed",
        conclusion: "failure",
        headSha: sha1,
        htmlUrl: null,
      },
    ]);
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    const sha2 = env.stateStore.getPullRequestState("octo/demo", 80)?.lastBotPushedSha;
    expect(sha2).toBeTruthy();
    expect(sha2).not.toBe(sha1);
    expect(env.stateStore.getPullRequestState("octo/demo", 80)?.autoFix?.attempts).toBe(2);
    if (!sha2) {
      throw new Error("Expected sha2");
    }

    // Fail CI on sha2 -> Cap reached, posts ONE diagnostic comment
    const pr80After2 = env.mock.prs.get(80);
    if (!pr80After2) {
      throw new Error("Expected PR #80");
    }
    env.mock.prs.set(80, { ...pr80After2, headSha: sha2 });
    env.mock.checkRunsBySha.set(sha2, [
      {
        id: 3,
        name: "ci",
        status: "completed",
        conclusion: "failure",
        headSha: sha2,
        htmlUrl: null,
      },
    ]);
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    const capComments = env.mock.postedComments.filter((c) => c.body.includes("cap reached"));
    expect(capComments).toHaveLength(1);
    expect(await env.readAgyCalls()).toHaveLength(2);

    // Human push (headSha !== lastBotPushedSha) resets counter and triggers new attempt
    const humanSha = "human-push-sha";
    await execFileAsync("git", ["-C", env.cloneDir, "fetch", "origin"]);
    const pr80BeforeHuman = env.mock.prs.get(80);
    if (!pr80BeforeHuman) {
      throw new Error("Expected PR #80");
    }
    env.mock.prs.set(80, { ...pr80BeforeHuman, headSha: humanSha });
    env.mock.checkRunsBySha.set(humanSha, [
      {
        id: 4,
        name: "ci",
        status: "completed",
        conclusion: "failure",
        headSha: humanSha,
        htmlUrl: null,
      },
    ]);
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();
    expect(await env.readAgyCalls()).toHaveLength(3);
  });

  it("handles /fix on a human pairing PR with resume, --fresh, review context, and CI logs", async () => {
    const env = await setupEnv();
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));

    await execFileAsync("git", ["-C", env.cloneDir, "checkout", "-b", "feat/pairing-pr"]);
    await writeFile(join(env.cloneDir, "pair.txt"), "v1\n", "utf8");
    await execFileAsync("git", ["-C", env.cloneDir, "add", "pair.txt"]);
    await execFileAsync("git", ["-C", env.cloneDir, "commit", "-m", "feat: pairing"]);
    await execFileAsync("git", ["-C", env.cloneDir, "push", "-u", "origin", "feat/pairing-pr"]);
    const { stdout: pairShaOut } = await execFileAsync("git", [
      "-C",
      env.cloneDir,
      "rev-parse",
      "HEAD",
    ]);
    const pairSha = pairShaOut.trim();
    await execFileAsync("git", ["-C", env.cloneDir, "checkout", "main"]);

    env.mock.threads.set(45, makeIssueThread(45, true));
    env.mock.prs.set(45, {
      number: 45,
      title: "feat: pairing",
      body: "Human pairing PR",
      state: "open",
      draft: false,
      headRef: "feat/pairing-pr",
      headSha: pairSha,
      baseRef: "main",
      author: { login: "alice", type: "User" },
      htmlUrl: "u45",
    });
    env.mock.reviewsByPr.set(45, [
      {
        id: 11,
        state: "CHANGES_REQUESTED",
        body: "Fix assertion in pair test",
        author: { login: "demo-reviewer[bot]", type: "Bot" },
        commitId: pairSha,
        submittedAt: "2026-06-01T11:30:00Z",
      },
    ]);
    env.mock.inlineByPr.set(45, [
      {
        id: 22,
        path: "pair.txt",
        line: 1,
        side: "RIGHT",
        body: "Update greeting",
        author: { login: "demo-reviewer[bot]", type: "Bot" },
        createdAt: "2026-06-01T11:30:00Z",
      },
    ]);
    env.stateStore.updatePullRequestState("octo/demo", 45, {
      implementerConversationId: "saved-pr-conv",
      autoFix: { sha: pairSha, attempts: 2, capNotifiedSha: pairSha },
    });

    await env.setAgyBehavior(`
fs.appendFileSync("pair.txt", "fixed\\n");
execFileSync("git", ["add", "pair.txt"]);
execFileSync("git", ["commit", "-m", "fix: review feedback"]);
process.stdout.write(JSON.stringify({
  conversation_id: args.includes("--conversation") ? "saved-pr-conv" : "fresh-pr-conv",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "fix: review feedback", summary: "Fixed", blocked: false }),
}) + "\\n");
`);

    // 1. /fix resumes saved PR conversation, includes review/inline/CI context, and resets autoFix counter
    env.mock.commentsFeed.push({
      id: 450,
      issueNumber: 45,
      body: "/fix address review comments",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:01:00Z",
      updatedAt: "2026-06-01T12:01:00Z",
      htmlUrl: "u450",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    expect(env.stateStore.getPullRequestState("octo/demo", 45)?.autoFix?.attempts).toBe(0);

    // 2. /fix --fresh skips saved PR conversation
    env.mock.commentsFeed.push({
      id: 451,
      issueNumber: 45,
      body: "/fix --fresh redo cleanly",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:02:00Z",
      updatedAt: "2026-06-01T12:02:00Z",
      htmlUrl: "u451",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    const calls = await env.readAgyCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args).toContain("--conversation");
    expect(calls[0]?.args).toContain("saved-pr-conv");
    expect(calls[0]?.prompt).toContain("Fix assertion in pair test");
    expect(calls[0]?.prompt).toContain("Update greeting");
    expect(calls[0]?.prompt).toContain("AssertionError: expected 1 to be 2");
    expect(calls[1]?.args).not.toContain("--conversation");
    expect(env.stateStore.getPullRequestState("octo/demo", 45)?.implementerConversationId).toBe(
      "fresh-pr-conv",
    );
  });

  it("forwards antigravityProject and worktree isolation directive for all dispatched roles", async () => {
    const env = await setupEnv({ antigravityProject: "add-kit" });
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));
    env.mock.threads.set(1, makeIssueThread(1));

    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "conv-proj-plan",
  status: "SUCCESS",
  response: "Project-bound plan",
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 700,
      issueNumber: 1,
      body: "/plan with project binding",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:01:00Z",
      updatedAt: "2026-06-01T12:01:00Z",
      htmlUrl: "u700",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    await env.setAgyBehavior(`
fs.writeFileSync("proj.txt", "ok\\n");
execFileSync("git", ["add", "proj.txt"]);
execFileSync("git", ["commit", "-m", "feat: proj"]);
process.stdout.write(JSON.stringify({
  conversation_id: "conv-proj-impl",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "feat: proj", summary: "Done", blocked: false }),
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 701,
      issueNumber: 1,
      body: "/implement",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:02:00Z",
      updatedAt: "2026-06-01T12:02:00Z",
      htmlUrl: "u701",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    const prNumber = env.mock.createdPrs[0]?.number;
    expect(prNumber).toBeDefined();
    if (prNumber === undefined) {
      throw new Error("Expected created PR");
    }
    const pr = env.mock.prs.get(prNumber);
    const { stdout: pushedShaOut } = await execFileAsync("git", [
      "-C",
      env.bareDir,
      "rev-parse",
      "refs/heads/add/issue-1",
    ]);
    const pushedSha = pushedShaOut.trim();
    if (pr) {
      env.mock.prs.set(prNumber, { ...pr, headSha: pushedSha });
    }
    env.mock.threads.set(prNumber, makeIssueThread(prNumber, true));

    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "conv-proj-fix",
  status: "SUCCESS",
  response: JSON.stringify({ prTitle: "fix: noop", summary: "No changes needed", blocked: false }),
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 702,
      issueNumber: prNumber,
      body: "/fix check lint",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:03:00Z",
      updatedAt: "2026-06-01T12:03:00Z",
      htmlUrl: "u702",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    await env.setAgyBehavior(`
process.stdout.write(JSON.stringify({
  conversation_id: "conv-proj-rev",
  status: "SUCCESS",
  response: JSON.stringify({
    verdict: "APPROVE",
    summary: "LGTM",
    checkSummary: "Approved",
    inlineComments: [],
  }),
}) + "\\n");
`);
    env.mock.commentsFeed.push({
      id: 703,
      issueNumber: prNumber,
      body: "/review",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:04:00Z",
      updatedAt: "2026-06-01T12:04:00Z",
      htmlUrl: "u703",
    });
    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    const calls = await env.readAgyCalls();
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      const idx = call.args.indexOf("--project");
      expect(idx).toBeGreaterThan(-1);
      expect(call.args[idx + 1]).toBe("add-kit");
      expect(call.args).not.toContain("--add-dir");
      expect(call.prompt).toContain("IMPORTANT WORKSPACE ISOLATION");
      expect(call.prompt).toContain(call.cwd);
      expect(call.prompt).toContain(env.cloneDir);
      expect(call.ghToken).toBeNull();
    }
  });

  it("cancels an active job on /cancel and reacts failure", async () => {
    const env = await setupEnv();
    env.stateStore.ensureRepoWatermark("octo/demo", new Date("2026-06-01T12:00:00Z"));
    env.mock.threads.set(90, makeIssueThread(90));

    await env.setAgyBehavior(`
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`);

    env.mock.commentsFeed.push({
      id: 900,
      issueNumber: 90,
      body: "/plan slow job",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:01:00Z",
      updatedAt: "2026-06-01T12:01:00Z",
      htmlUrl: "u900",
    });

    await env.dispatcher.pollOnce();
    // Wait briefly so the fake agy process starts running.
    await new Promise((resolve) => setTimeout(resolve, 250));

    env.mock.commentsFeed.push({
      id: 901,
      issueNumber: 90,
      body: "/cancel",
      author: { login: "alice", type: "User" },
      createdAt: "2026-06-01T12:02:00Z",
      updatedAt: "2026-06-01T12:02:00Z",
      htmlUrl: "u901",
    });

    await env.dispatcher.pollOnce();
    await env.dispatcher.waitForIdle();

    expect(env.mock.reactions.filter((r) => r.commentId === 900).at(-1)?.stage).toBe("failure");
    expect(env.mock.reactions.filter((r) => r.commentId === 901).at(-1)?.stage).toBe("success");
  });
});
