import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "../executor/index.js";
import type { GitOps } from "./types.js";

function scrubToken(message: string, token?: string): string {
  if (!token) {
    return message;
  }
  return message.split(token).join("[REDACTED]");
}

function isGitHubHttpRemote(remoteUrl: string): boolean {
  return /^https?:\/\/(?:[^@/]+@)?github\.com\//i.test(remoteUrl.trim());
}

function isGitHubSshRemote(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim();
  return /^git@github\.com:/i.test(trimmed) || /^ssh:\/\/git@github\.com\//i.test(trimmed);
}

function getGitHubRewriteArgs(remoteUrl: string): string[] {
  if (/^git@github\.com:/i.test(remoteUrl.trim())) {
    return ["-c", "url.https://github.com/.insteadOf=git@github.com:"];
  }
  if (/^ssh:\/\/git@github\.com\//i.test(remoteUrl.trim())) {
    return ["-c", "url.https://github.com/.insteadOf=ssh://git@github.com/"];
  }
  return [];
}

async function withAskPassEnv<T>(
  remoteUrl: string,
  token: string | undefined,
  fn: (argsPrefix: string[], env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const needsToken =
    Boolean(token) && (isGitHubHttpRemote(remoteUrl) || isGitHubSshRemote(remoteUrl));

  if (!needsToken || !token) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    };
    return fn([], env);
  }

  const tempDir = await mkdtemp(join("/tmp", "add-kit-askpass-"));
  const askpassPath = join(tempDir, "askpass.sh");
  await writeFile(
    askpassPath,
    `#!/bin/sh
case "$1" in
  *Username*|*username*) echo "x-access-token" ;;
  *) echo "$ADD_KIT_GIT_TOKEN" ;;
esac
`,
    { encoding: "utf8", mode: 0o700 },
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_ASKPASS: askpassPath,
    ADD_KIT_GIT_TOKEN: token,
  };
  const rewriteArgs = getGitHubRewriteArgs(remoteUrl);

  try {
    return await fn(rewriteArgs, env);
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function execGit(
  cwd: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; tokenToScrub?: string } = {},
): Promise<string> {
  const result = await runProcess("git", args, {
    cwd,
    env: options.env ?? { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    signal: options.signal,
  });
  if (result.aborted) {
    const error = new Error("git command aborted");
    error.name = "AbortError";
    throw error;
  }
  if (result.exitCode !== 0) {
    const rawDetail =
      result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
    const safeDetail = scrubToken(rawDetail, options.tokenToScrub);
    throw new Error(`git ${args[0] ?? ""} failed: ${safeDetail}`);
  }
  return result.stdout.trim();
}

export function createGitOps(): GitOps {
  const getRemoteUrl = (localRepoPath: string): Promise<string> =>
    execGit(localRepoPath, ["remote", "get-url", "origin"]);

  return {
    getRemoteUrl,

    async fetchOrigin(localRepoPath, token, signal) {
      const remoteUrl = await getRemoteUrl(localRepoPath);
      await withAskPassEnv(remoteUrl, token, async (prefix, env) => {
        await execGit(localRepoPath, [...prefix, "fetch", "--prune", "origin"], {
          env,
          signal,
          tokenToScrub: token,
        });
      });
    },

    async fetchPullRequestHead(localRepoPath, branchName, token, signal) {
      const remoteUrl = await getRemoteUrl(localRepoPath);
      await withAskPassEnv(remoteUrl, token, async (prefix, env) => {
        await execGit(
          localRepoPath,
          [
            ...prefix,
            "fetch",
            "origin",
            `+refs/heads/${branchName}:refs/remotes/origin/${branchName}`,
          ],
          { env, signal, tokenToScrub: token },
        );
      });
    },

    async pushBranch(worktreePath, branchName, token, signal) {
      const remoteUrl = await getRemoteUrl(worktreePath);
      await withAskPassEnv(remoteUrl, token, async (prefix, env) => {
        await execGit(
          worktreePath,
          [...prefix, "push", "-u", "origin", `HEAD:refs/heads/${branchName}`],
          { env, signal, tokenToScrub: token },
        );
      });
      return execGit(worktreePath, ["rev-parse", "HEAD"], { signal });
    },

    async readFileFromRef(localRepoPath, ref, filePath) {
      const result = await runProcess("git", ["show", `${ref}:${filePath}`], {
        cwd: localRepoPath,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      if (result.exitCode !== 0) {
        return null;
      }
      return result.stdout;
    },

    async countCommitsSince(worktreePath, baseRef) {
      const out = await execGit(worktreePath, ["rev-list", "--count", `${baseRef}..HEAD`]);
      const count = Number.parseInt(out, 10);
      if (!Number.isFinite(count) || count < 0) {
        throw new Error(`Invalid commit count from git rev-list: "${out}"`);
      }
      return count;
    },

    async getHeadSha(worktreePath) {
      return execGit(worktreePath, ["rev-parse", "HEAD"]);
    },
  };
}
