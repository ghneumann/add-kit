import { readFile } from "node:fs/promises";
import { App } from "@octokit/app";
import { Octokit } from "@octokit/rest";
import { type DispatchedRole, type LocalConfig, parseRepoSlug } from "../config/index.js";
import type { BotGitIdentity, GitHubCache, RepoAccessInfo } from "./types.js";

export type RestOctokit = Octokit;

export interface GitHubAppInstance {
  octokit: RestOctokit;
  getInstallationOctokit: (installationId: number) => Promise<RestOctokit>;
}

export type AppFactory = (options: { appId: number; privateKey: string }) => GitHubAppInstance;

const silentLog = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const SilentOctokit = Octokit.defaults({ log: silentLog });

function defaultAppFactory(options: { appId: number; privateKey: string }): GitHubAppInstance {
  const app = new App({
    appId: options.appId,
    privateKey: options.privateKey,
    Octokit: SilentOctokit,
    log: silentLog,
  });
  return {
    octokit: app.octokit,
    getInstallationOctokit: (installationId: number) => app.getInstallationOctokit(installationId),
  };
}

export interface GitHubAppManagerOptions {
  apps: LocalConfig["apps"];
  cache?: GitHubCache;
  appFactory?: AppFactory;
  publicOctokit?: RestOctokit;
  readKeyFile?: (path: string) => Promise<string>;
}

/**
 * Manages installation-scoped Octokit clients, installation tokens, and bot identities
 * for the 3 dispatched GitHub Apps (planner, implementer, reviewer).
 *
 * Security invariant: Never logs or embeds private key contents or installation tokens.
 */
export class GitHubAppManager {
  private readonly appsConfig: LocalConfig["apps"];
  private readonly cache?: GitHubCache;
  private readonly appFactory: AppFactory;
  private readonly publicOctokit: RestOctokit;
  private readonly readKeyFile: (path: string) => Promise<string>;
  private readonly appInstances = new Map<DispatchedRole, GitHubAppInstance>();

  constructor(options: GitHubAppManagerOptions) {
    this.appsConfig = options.apps;
    this.cache = options.cache;
    this.appFactory = options.appFactory ?? defaultAppFactory;
    this.publicOctokit = options.publicOctokit ?? new SilentOctokit();
    this.readKeyFile = options.readKeyFile ?? ((filePath: string) => readFile(filePath, "utf8"));
  }

  async getApp(role: DispatchedRole): Promise<GitHubAppInstance> {
    const cached = this.appInstances.get(role);
    if (cached) {
      return cached;
    }

    const appConfig = this.appsConfig[role];
    const privateKey = await this.readKeyFile(appConfig.privateKeyPath);
    const instance = this.appFactory({
      appId: appConfig.appId,
      privateKey,
    });
    this.appInstances.set(role, instance);
    return instance;
  }

  async resolveInstallationId(role: DispatchedRole, repoSlug: string): Promise<number> {
    const appSlug = this.appsConfig[role].slug;
    const cached = this.cache?.getInstallationId(appSlug, repoSlug);
    if (cached !== undefined) {
      return cached;
    }

    const { owner, repo } = parseRepoSlug(repoSlug);
    const app = await this.getApp(role);
    const { data } = await app.octokit.rest.apps.getRepoInstallation({ owner, repo });
    this.cache?.setInstallationId(appSlug, repoSlug, data.id);
    return data.id;
  }

  async getInstallationOctokit(role: DispatchedRole, repoSlug: string): Promise<RestOctokit> {
    const installationId = await this.resolveInstallationId(role, repoSlug);
    const app = await this.getApp(role);
    return app.getInstallationOctokit(installationId);
  }

  async mintInstallationToken(role: DispatchedRole, repoSlug: string): Promise<string> {
    const installationId = await this.resolveInstallationId(role, repoSlug);
    const { repo } = parseRepoSlug(repoSlug);
    const app = await this.getApp(role);
    const { data } = await app.octokit.rest.apps.createInstallationAccessToken({
      installation_id: installationId,
      repositories: [repo],
    });
    return data.token;
  }

  async resolveBotIdentity(role: DispatchedRole, repoSlug?: string): Promise<BotGitIdentity> {
    const slug = this.appsConfig[role].slug;
    const login = `${slug}[bot]`;

    const app = await this.getApp(role);
    const { data: appMeta } = await app.octokit.rest.apps.getAuthenticated();
    if (appMeta?.slug && appMeta.slug.toLowerCase() !== slug.toLowerCase()) {
      throw new Error(
        `App slug mismatch for role "${role}": configured "${slug}", authenticated as "${appMeta.slug}"`,
      );
    }

    const cachedId = this.cache?.getBotUserId(slug);
    if (cachedId !== undefined) {
      return {
        name: login,
        email: `${cachedId}+${login}@users.noreply.github.com`,
        userId: cachedId,
      };
    }

    const userClient = repoSlug
      ? await this.getInstallationOctokit(role, repoSlug)
      : this.publicOctokit;
    const { data } = await userClient.rest.users.getByUsername({ username: login });
    this.cache?.setBotUserId(slug, data.id);

    return {
      name: login,
      email: `${data.id}+${login}@users.noreply.github.com`,
      userId: data.id,
    };
  }

  async verifyRepoAccess(role: DispatchedRole, repoSlug: string): Promise<RepoAccessInfo> {
    const installationId = await this.resolveInstallationId(role, repoSlug);
    // Confirm the App can mint an installation token without exposing it.
    const token = await this.mintInstallationToken(role, repoSlug);
    if (!token) {
      throw new Error(`Received empty installation token for role "${role}" on "${repoSlug}"`);
    }

    const { owner, repo } = parseRepoSlug(repoSlug);
    const octokit = await this.getInstallationOctokit(role, repoSlug);
    const { data } = await octokit.rest.repos.get({ owner, repo });

    return {
      installationId,
      fullName: data.full_name,
      defaultBranch: data.default_branch,
    };
  }
}
