import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import {
  checkPrivateKeyPermissions,
  DEFAULT_LOCAL_CONFIG_PATH,
  type DispatchedRole,
  formatOctalMode,
  type LocalConfig,
  loadLocalConfig,
  resolveHomePath,
} from "./config/index.js";
import {
  type BotGitIdentity,
  GitHubAppManager,
  type GitHubCache,
  type RepoAccessInfo,
} from "./github/index.js";
import { StateStore } from "./state/index.js";

const execFileAsync = promisify(execFile);
const DISPATCHED_ROLES: readonly DispatchedRole[] = ["planner", "implementer", "reviewer"];

export interface DoctorCheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheckResult[];
}

export interface DoctorGitHubClient {
  resolveBotIdentity(role: DispatchedRole): Promise<BotGitIdentity>;
  verifyRepoAccess(role: DispatchedRole, repoSlug: string): Promise<RepoAccessInfo>;
}

export interface DoctorDeps {
  loadConfig: (configPath: string) => Promise<LocalConfig>;
  checkKeyPermissions: typeof checkPrivateKeyPermissions;
  checkDirectory: (dirPath: string) => Promise<boolean>;
  getAgyVersion: (agyBinary: string) => Promise<string>;
  createGitHubClient: (config: LocalConfig, cache?: GitHubCache) => DoctorGitHubClient;
  loadStateCache: (statePath: string) => Promise<GitHubCache | undefined>;
}

async function defaultCheckDirectory(dirPath: string): Promise<boolean> {
  try {
    const dirStat = await stat(dirPath);
    return dirStat.isDirectory();
  } catch {
    return false;
  }
}

async function defaultGetAgyVersion(agyBinary: string): Promise<string> {
  const { stdout } = await execFileAsync(agyBinary, ["--version"], {
    timeout: 10_000,
  });
  const version = stdout.trim();
  if (!version) {
    throw new Error("Empty output from agy --version");
  }
  return version;
}

async function defaultLoadStateCache(statePath: string): Promise<GitHubCache | undefined> {
  try {
    const store = new StateStore(statePath);
    await store.load();
    return store;
  } catch {
    return undefined;
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

const defaultDeps: DoctorDeps = {
  loadConfig: (configPath: string) => loadLocalConfig(configPath, { verifyKeyPermissions: false }),
  checkKeyPermissions: checkPrivateKeyPermissions,
  checkDirectory: defaultCheckDirectory,
  getAgyVersion: defaultGetAgyVersion,
  createGitHubClient: (config, cache) => new GitHubAppManager({ apps: config.apps, cache }),
  loadStateCache: defaultLoadStateCache,
};

export interface RunDoctorOptions {
  configPath?: string;
}

export async function runDoctor(
  options: RunDoctorOptions = {},
  overrides: Partial<DoctorDeps> = {},
): Promise<DoctorReport> {
  const deps: DoctorDeps = { ...defaultDeps, ...overrides };
  const checks: DoctorCheckResult[] = [];
  const configPath = options.configPath ?? DEFAULT_LOCAL_CONFIG_PATH;
  const displayConfigPath = resolveHomePath(configPath);

  let config: LocalConfig;
  try {
    config = await deps.loadConfig(configPath);
    checks.push({
      name: "config",
      ok: true,
      detail: `Loaded ${displayConfigPath} (${config.repos.length} repo(s), ${config.allowedActors.length} allowed actor(s))`,
    });
  } catch (error) {
    checks.push({
      name: "config",
      ok: false,
      detail: `Failed to load ${displayConfigPath}: ${getErrorMessage(error)}`,
    });
    return { ok: false, checks };
  }

  try {
    const version = await deps.getAgyVersion(config.agyBinary);
    checks.push({
      name: "agy",
      ok: true,
      detail: `${config.agyBinary} (${version})`,
    });
  } catch (error) {
    checks.push({
      name: "agy",
      ok: false,
      detail: `Failed to run ${config.agyBinary} --version: ${getErrorMessage(error)}`,
    });
  }

  const keyOkByRole = new Map<DispatchedRole, boolean>();
  for (const role of DISPATCHED_ROLES) {
    const keyPath = config.apps[role].privateKeyPath;
    const permCheck = await deps.checkKeyPermissions(keyPath);
    keyOkByRole.set(role, permCheck.ok);
    if (permCheck.ok) {
      const modeText = permCheck.mode !== undefined ? formatOctalMode(permCheck.mode) : "ok";
      checks.push({
        name: `key:${role}`,
        ok: true,
        detail: `${permCheck.path} (${modeText})`,
      });
    } else {
      checks.push({
        name: `key:${role}`,
        ok: false,
        detail: `${permCheck.path}: ${permCheck.reason ?? "Invalid permissions"}`,
      });
    }
  }

  const cache = await deps.loadStateCache(config.statePath);
  const github = deps.createGitHubClient(config, cache);

  for (const role of DISPATCHED_ROLES) {
    if (!keyOkByRole.get(role)) {
      checks.push({
        name: `bot:${role}`,
        ok: false,
        detail: `Skipped (private key check failed for ${role})`,
      });
      continue;
    }

    try {
      const identity = await github.resolveBotIdentity(role);
      checks.push({
        name: `bot:${role}`,
        ok: true,
        detail: `${identity.name} (user id ${identity.userId})`,
      });
    } catch (error) {
      checks.push({
        name: `bot:${role}`,
        ok: false,
        detail: `Failed to resolve ${config.apps[role].slug}[bot]: ${getErrorMessage(error)}`,
      });
    }
  }

  for (const repo of config.repos) {
    const localExists = await deps.checkDirectory(repo.localPath);
    checks.push({
      name: `repo-path:${repo.slug}`,
      ok: localExists,
      detail: localExists ? repo.localPath : `Local checkout not found: ${repo.localPath}`,
    });

    for (const role of DISPATCHED_ROLES) {
      if (!keyOkByRole.get(role)) {
        checks.push({
          name: `repo-access:${repo.slug}:${role}`,
          ok: false,
          detail: `Skipped (private key check failed for ${role})`,
        });
        continue;
      }

      try {
        const access = await github.verifyRepoAccess(role, repo.slug);
        checks.push({
          name: `repo-access:${repo.slug}:${role}`,
          ok: true,
          detail: `${access.fullName} (default branch: ${access.defaultBranch}, installation ${access.installationId})`,
        });
      } catch (error) {
        checks.push({
          name: `repo-access:${repo.slug}:${role}`,
          ok: false,
          detail: `Failed for ${role}: ${getErrorMessage(error)}`,
        });
      }
    }
  }

  const ok = checks.every((check) => check.ok);
  return { ok, checks };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = report.checks.map(
    (check) => `${check.ok ? "✓" : "✗"} [${check.name}] ${check.detail}`,
  );
  const passed = report.checks.filter((check) => check.ok).length;
  const failed = report.checks.length - passed;
  lines.push("");
  lines.push(
    report.ok
      ? `Doctor passed (${passed}/${report.checks.length} checks).`
      : `Doctor failed (${failed} failed, ${passed} passed).`,
  );
  return lines.join("\n");
}
