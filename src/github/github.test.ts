import { describe, expect, it, vi } from "vitest";
import {
  extractIssueNumberFromUrl,
  GitHubAppManager,
  type GitHubCache,
  getFailingWorkflowLogs,
  getIssueThread,
  listCheckRunsForRef,
  listRepoCommentsSince,
  type RestOctokit,
  setLifecycleReaction,
} from "./index.js";

function createMemoryCache(): GitHubCache {
  const installations = new Map<string, number>();
  const bots = new Map<string, number>();
  return {
    getInstallationId: (appSlug, repoSlug) => installations.get(`${appSlug}:${repoSlug}`),
    setInstallationId: (appSlug, repoSlug, id) => {
      installations.set(`${appSlug}:${repoSlug}`, id);
    },
    getBotUserId: (appSlug) => bots.get(appSlug),
    setBotUserId: (appSlug, id) => {
      bots.set(appSlug, id);
    },
  };
}

describe("GitHubAppManager", () => {
  it("caches installation IDs, resolves bot identity via public client, mints tokens, and verifies repo access", async () => {
    const cache = createMemoryCache();
    const getAuthenticated = vi.fn().mockResolvedValue({ data: { slug: "demo-planner" } });
    const getRepoInstallation = vi.fn().mockResolvedValue({ data: { id: 7001 } });
    const createInstallationAccessToken = vi
      .fn()
      .mockResolvedValue({ data: { token: "ghs_secret_token_value" } });
    const appUsersGetByUsername = vi.fn(() => {
      throw new Error("App-JWT client must not call users.getByUsername");
    });
    const publicUsersGetByUsername = vi.fn().mockResolvedValue({ data: { id: 424242 } });
    const reposGet = vi
      .fn()
      .mockResolvedValue({ data: { full_name: "octo/demo", default_branch: "main" } });

    const installationOctokit = {
      rest: {
        repos: { get: reposGet },
      },
    } as unknown as RestOctokit;

    const appOctokit = {
      rest: {
        apps: { getAuthenticated, getRepoInstallation, createInstallationAccessToken },
        users: { getByUsername: appUsersGetByUsername },
      },
    } as unknown as RestOctokit;

    const publicOctokit = {
      rest: {
        users: { getByUsername: publicUsersGetByUsername },
      },
    } as unknown as RestOctokit;

    const readKeyFile = vi.fn().mockResolvedValue("FAKE_PEM_CONTENT");
    const appFactory = vi.fn().mockReturnValue({
      octokit: appOctokit,
      getInstallationOctokit: vi.fn().mockResolvedValue(installationOctokit),
    });

    const manager = new GitHubAppManager({
      apps: {
        planner: { appId: 1, slug: "demo-planner", privateKeyPath: "/k/planner.pem" },
        implementer: { appId: 2, slug: "demo-implementer", privateKeyPath: "/k/impl.pem" },
        reviewer: { appId: 3, slug: "demo-reviewer", privateKeyPath: "/k/rev.pem" },
      },
      cache,
      appFactory,
      publicOctokit,
      readKeyFile,
    });

    const identity1 = await manager.resolveBotIdentity("planner");
    const identity2 = await manager.resolveBotIdentity("planner");
    expect(identity1).toEqual({
      name: "demo-planner[bot]",
      email: "424242+demo-planner[bot]@users.noreply.github.com",
      userId: 424242,
    });
    expect(identity2).toEqual(identity1);
    expect(publicUsersGetByUsername).toHaveBeenCalledTimes(1);
    expect(appUsersGetByUsername).not.toHaveBeenCalled();

    const access = await manager.verifyRepoAccess("planner", "octo/demo");
    expect(access).toEqual({
      installationId: 7001,
      fullName: "octo/demo",
      defaultBranch: "main",
    });
    expect(getRepoInstallation).toHaveBeenCalledTimes(1);
    expect(createInstallationAccessToken).toHaveBeenCalledWith({
      installation_id: 7001,
      repositories: ["demo"],
    });

    const token = await manager.mintInstallationToken("planner", "octo/demo");
    expect(token).toBe("ghs_secret_token_value");
    // Second call uses cached installation ID
    expect(getRepoInstallation).toHaveBeenCalledTimes(1);
  });

  it("rejects mismatched app slug and uses installation client when repoSlug is provided", async () => {
    const getAuthenticated = vi.fn().mockResolvedValue({ data: { slug: "wrong-slug" } });
    const getAuthenticatedImpl = vi.fn().mockResolvedValue({ data: { slug: "demo-implementer" } });
    const installUsersGetByUsername = vi.fn().mockResolvedValue({ data: { id: 9001 } });
    const publicUsersGetByUsername = vi.fn();

    const manager = new GitHubAppManager({
      apps: {
        planner: { appId: 1, slug: "demo-planner", privateKeyPath: "/k/planner.pem" },
        implementer: { appId: 2, slug: "demo-implementer", privateKeyPath: "/k/impl.pem" },
        reviewer: { appId: 3, slug: "demo-reviewer", privateKeyPath: "/k/rev.pem" },
      },
      publicOctokit: {
        rest: { users: { getByUsername: publicUsersGetByUsername } },
      } as unknown as RestOctokit,
      readKeyFile: vi.fn().mockResolvedValue("FAKE_PEM_CONTENT"),
      appFactory: ({ appId }) => ({
        octokit: {
          rest: {
            apps: {
              getAuthenticated: appId === 1 ? getAuthenticated : getAuthenticatedImpl,
              getRepoInstallation: vi.fn().mockResolvedValue({ data: { id: 55 } }),
            },
          },
        } as unknown as RestOctokit,
        getInstallationOctokit: vi.fn().mockResolvedValue({
          rest: { users: { getByUsername: installUsersGetByUsername } },
        } as unknown as RestOctokit),
      }),
    });

    await expect(manager.resolveBotIdentity("planner")).rejects.toThrow(/App slug mismatch/);

    const implIdentity = await manager.resolveBotIdentity("implementer", "octo/demo");
    expect(implIdentity).toEqual({
      name: "demo-implementer[bot]",
      email: "9001+demo-implementer[bot]@users.noreply.github.com",
      userId: 9001,
    });
    expect(installUsersGetByUsername).toHaveBeenCalledTimes(1);
    expect(publicUsersGetByUsername).not.toHaveBeenCalled();
  });
});

describe("github api helpers", () => {
  it("extracts issue numbers from GitHub issue URLs", () => {
    expect(extractIssueNumberFromUrl("https://api.github.com/repos/octo/demo/issues/42")).toBe(42);
    expect(() => extractIssueNumberFromUrl("https://api.github.com/repos/octo/demo")).toThrow();
  });

  it("maps lifecycle reactions cleanly", async () => {
    const createForIssueComment = vi.fn().mockResolvedValue({});
    const octokit = {
      rest: { reactions: { createForIssueComment } },
    } as unknown as RestOctokit;

    await setLifecycleReaction(octokit, "octo/demo", 99, "queued");
    await setLifecycleReaction(octokit, "octo/demo", 99, "running");
    await setLifecycleReaction(octokit, "octo/demo", 99, "success");
    await setLifecycleReaction(octokit, "octo/demo", 99, "failure");

    expect(createForIssueComment.mock.calls.map((c) => c[0].content)).toEqual([
      "eyes",
      "rocket",
      "+1",
      "-1",
    ]);
  });

  it("fetches repo comments, issue threads, and check runs", async () => {
    const paginate = vi.fn().mockResolvedValue([
      {
        id: 101,
        issue_url: "https://api.github.com/repos/octo/demo/issues/12",
        body: "/plan",
        user: { login: "alice", type: "User" },
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        html_url: "https://github.com/octo/demo/issues/12#issuecomment-101",
      },
    ]);

    const octokit = {
      paginate,
      rest: {
        issues: {
          listCommentsForRepo: vi.fn(),
          listComments: vi.fn(),
          get: vi.fn().mockResolvedValue({
            data: {
              number: 12,
              title: "Add feature",
              body: "Details",
              state: "open",
              pull_request: undefined,
              user: { login: "alice", type: "User" },
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            },
          }),
        },
        checks: {
          listForRef: vi.fn().mockResolvedValue({
            data: {
              check_runs: [
                {
                  id: 5,
                  name: "ci",
                  status: "completed",
                  conclusion: "success",
                  head_sha: "deadbeef",
                  html_url: "https://github.com/octo/demo/runs/5",
                },
              ],
            },
          }),
        },
      },
    } as unknown as RestOctokit;

    const comments = await listRepoCommentsSince(octokit, "octo/demo", "2026-01-01T00:00:00Z");
    expect(comments[0]?.issueNumber).toBe(12);
    expect(comments[0]?.author).toEqual({ login: "alice", type: "User" });

    const thread = await getIssueThread(octokit, "octo/demo", 12);
    expect(thread.isPullRequest).toBe(false);
    expect(thread.comments).toHaveLength(1);

    const checks = await listCheckRunsForRef(octokit, "octo/demo", "deadbeef");
    expect(checks[0]).toEqual({
      id: 5,
      name: "ci",
      status: "completed",
      conclusion: "success",
      headSha: "deadbeef",
      htmlUrl: "https://github.com/octo/demo/runs/5",
    });
  });

  it("collects and tail-truncates failing workflow job logs", async () => {
    const longLog = `${"a".repeat(50)}FINAL_ERROR_LINE`;
    const octokit = {
      rest: {
        actions: {
          listWorkflowRunsForRepo: vi.fn().mockResolvedValue({
            data: {
              workflow_runs: [
                { id: 1, name: "CI", conclusion: "failure" },
                { id: 2, name: "Lint", conclusion: "success" },
              ],
            },
          }),
          listJobsForWorkflowRun: vi.fn().mockResolvedValue({
            data: {
              jobs: [
                { id: 10, name: "ci", conclusion: "failure" },
                { id: 11, name: "skipped-job", conclusion: "skipped" },
              ],
            },
          }),
          downloadJobLogsForWorkflowRun: vi.fn().mockResolvedValue({ data: longLog }),
        },
      },
    } as unknown as RestOctokit;

    const logs = await getFailingWorkflowLogs(octokit, "octo/demo", "deadbeef", {
      maxCharsPerJob: 20,
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.jobName).toBe("ci");
    expect(logs[0]?.logTail).toContain("[truncated]");
    expect(logs[0]?.logTail).toContain("FINAL_ERROR_LINE");
  });
});
