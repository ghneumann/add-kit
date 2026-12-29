import {
  createCheckRun,
  createIssueComment,
  createPullRequest,
  createPullRequestReview,
  findOpenPullRequestByHead,
  type GitHubAppManager,
  getFailingWorkflowLogs,
  getIssueThread,
  getPullRequestDetails,
  getRepoDefaultBranch,
  listCheckRunsForRef,
  listOpenPullRequests,
  listPullRequestReviewContext,
  listRepoCommentsSince,
  setLifecycleReaction,
  updatePullRequest,
} from "../github/index.js";
import type { DispatcherGitHubClient } from "./types.js";

export function createDispatcherGitHubClient(manager: GitHubAppManager): DispatcherGitHubClient {
  return {
    resolveBotIdentity: (role, repoSlug) => manager.resolveBotIdentity(role, repoSlug),

    mintInstallationToken: (role, repoSlug) => manager.mintInstallationToken(role, repoSlug),

    async getRepoDefaultBranch(role, repoSlug) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return getRepoDefaultBranch(octokit, repoSlug);
    },

    async listRepoCommentsSince(role, repoSlug, sinceIso) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return listRepoCommentsSince(octokit, repoSlug, sinceIso);
    },

    async setLifecycleReaction(role, repoSlug, commentId, stage) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      await setLifecycleReaction(octokit, repoSlug, commentId, stage);
    },

    async getIssueThread(role, repoSlug, issueNumber) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return getIssueThread(octokit, repoSlug, issueNumber);
    },

    async createIssueComment(role, repoSlug, issueNumber, body) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return createIssueComment(octokit, repoSlug, issueNumber, body);
    },

    async listOpenPullRequests(role, repoSlug) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return listOpenPullRequests(octokit, repoSlug);
    },

    async getPullRequestDetails(role, repoSlug, prNumber) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return getPullRequestDetails(octokit, repoSlug, prNumber);
    },

    async findOpenPullRequestByHead(role, repoSlug, headBranch) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return findOpenPullRequestByHead(octokit, repoSlug, headBranch);
    },

    async createPullRequest(role, repoSlug, params) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return createPullRequest(octokit, repoSlug, params);
    },

    async updatePullRequest(role, repoSlug, prNumber, params) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return updatePullRequest(octokit, repoSlug, prNumber, params);
    },

    async listPullRequestReviewContext(role, repoSlug, prNumber) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return listPullRequestReviewContext(octokit, repoSlug, prNumber);
    },

    async createPullRequestReview(role, repoSlug, prNumber, params) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return createPullRequestReview(octokit, repoSlug, prNumber, params);
    },

    async listCheckRunsForRef(role, repoSlug, ref) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return listCheckRunsForRef(octokit, repoSlug, ref);
    },

    async createCheckRun(role, repoSlug, params) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return createCheckRun(octokit, repoSlug, params);
    },

    async getFailingWorkflowLogs(role, repoSlug, headSha) {
      const octokit = await manager.getInstallationOctokit(role, repoSlug);
      return getFailingWorkflowLogs(octokit, repoSlug, headSha);
    },
  };
}
