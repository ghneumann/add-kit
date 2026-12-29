import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkPrivateKeyPermissions,
  expandTilde,
  loadLocalConfig,
  loadRepoConfigFile,
  parseDurationMs,
  parseRepoConfig,
  parseRepoSlug,
  resolveEffectiveAutoTriggers,
} from "./index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "add-kit-config-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("config paths and permissions", () => {
  it("expands tilde paths using provided homeDir", () => {
    expect(expandTilde("~", "/home/alice")).toBe("/home/alice");
    expect(expandTilde("~/.config/add-kit/config.yaml", "/home/alice")).toBe(
      "/home/alice/.config/add-kit/config.yaml",
    );
    expect(expandTilde("/etc/add-kit.yaml", "/home/alice")).toBe("/etc/add-kit.yaml");
    expect(expandTilde("~other/file", "/home/alice")).toBe("~other/file");
  });

  it("validates private key permissions without reading file contents", async () => {
    const dir = await makeTempDir();
    const secureKey = join(dir, "secure.pem");
    const looseKey = join(dir, "loose.pem");
    const missingKey = join(dir, "missing.pem");

    await writeFile(secureKey, "DO_NOT_READ_SECRET", { mode: 0o600 });
    await chmod(secureKey, 0o600);
    await writeFile(looseKey, "DO_NOT_READ_SECRET", { mode: 0o644 });
    await chmod(looseKey, 0o644);

    const secureCheck = await checkPrivateKeyPermissions(secureKey);
    expect(secureCheck.ok).toBe(true);
    expect(secureCheck.mode).toBe(0o600);

    const looseCheck = await checkPrivateKeyPermissions(looseKey);
    expect(looseCheck.ok).toBe(false);
    expect(looseCheck.mode).toBe(0o644);
    expect(looseCheck.reason).toContain("0644");
    expect(looseCheck.reason).not.toContain("DO_NOT_READ_SECRET");

    const missingCheck = await checkPrivateKeyPermissions(missingKey);
    expect(missingCheck.ok).toBe(false);
    expect(missingCheck.reason).toContain("does not exist");
  });
});

describe("loadLocalConfig", () => {
  function baseConfigYaml(
    overrides: { worktreesDir?: string; duplicateRepo?: boolean; antigravityProject?: string } = {},
  ) {
    const worktreesDir = overrides.worktreesDir ?? "~/worktrees/demo";
    const projectLine =
      overrides.antigravityProject !== undefined
        ? `\n    antigravityProject: ${JSON.stringify(overrides.antigravityProject)}`
        : "";
    const extraRepo = overrides.duplicateRepo
      ? `
  - slug: "octo/demo"
    localPath: "~/repos/demo-2"
    worktreesDir: "~/worktrees/demo-2"`
      : "";

    return `
pollIntervalSeconds: 20
maxConcurrentJobs: 3
allowedActors:
  - "octocat"
apps:
  planner:
    appId: 101
    slug: "demo-planner"
    privateKeyPath: "~/.config/add-kit/keys/planner.pem"
  implementer:
    appId: 102
    slug: "demo-implementer"
    privateKeyPath: "~/.config/add-kit/keys/implementer.pem"
  reviewer:
    appId: 103
    slug: "demo-reviewer"
    privateKeyPath: "~/.config/add-kit/keys/reviewer.pem"
repos:
  - slug: "octo/demo"
    localPath: "~/repos/demo"
    worktreesDir: "${worktreesDir}"${projectLine}
    autoReviewOnCiGreen: true
${extraRepo}
`;
  }

  it("parses valid config and expands tilde paths", async () => {
    const dir = await makeTempDir();
    const configPath = join(dir, "config.yaml");
    await writeFile(configPath, baseConfigYaml(), "utf8");

    const config = await loadLocalConfig(configPath, { homeDir: dir });

    expect(config.pollIntervalSeconds).toBe(20);
    expect(config.maxConcurrentJobs).toBe(3);
    expect(config.statePath).toBe(join(dir, ".local/state/add-kit/state.json"));
    expect(config.agyBinary).toBe(join(dir, ".local/bin/agy"));
    expect(config.apps.planner.privateKeyPath).toBe(join(dir, ".config/add-kit/keys/planner.pem"));
    expect(config.repos[0]?.worktreesDir).toBe(join(dir, "worktrees/demo"));
    expect(config.repos[0]?.antigravityProject).toBeUndefined();
  });

  it("parses optional antigravityProject and rejects empty or whitespace strings", async () => {
    const dir = await makeTempDir();
    const validPath = join(dir, "valid-project.yaml");
    await writeFile(validPath, baseConfigYaml({ antigravityProject: "add-kit" }), "utf8");
    const validConfig = await loadLocalConfig(validPath, { homeDir: dir });
    expect(validConfig.repos[0]?.antigravityProject).toBe("add-kit");

    const emptyPath = join(dir, "empty-project.yaml");
    await writeFile(emptyPath, baseConfigYaml({ antigravityProject: "" }), "utf8");
    await expect(loadLocalConfig(emptyPath, { homeDir: dir })).rejects.toThrow();

    const whitespacePath = join(dir, "whitespace-project.yaml");
    await writeFile(whitespacePath, baseConfigYaml({ antigravityProject: "   " }), "utf8");
    await expect(loadLocalConfig(whitespacePath, { homeDir: dir })).rejects.toThrow();
  });

  it("rejects duplicate repository slugs", async () => {
    const dir = await makeTempDir();
    const configPath = join(dir, "config.yaml");
    await writeFile(configPath, baseConfigYaml({ duplicateRepo: true }), "utf8");

    await expect(loadLocalConfig(configPath, { homeDir: dir })).rejects.toThrow(
      /Duplicate repository slug/,
    );
  });

  it("rejects worktreesDir inside localPath", async () => {
    const dir = await makeTempDir();
    const configPath = join(dir, "config.yaml");
    await writeFile(configPath, baseConfigYaml({ worktreesDir: "~/repos/demo/wt" }), "utf8");

    await expect(loadLocalConfig(configPath, { homeDir: dir })).rejects.toThrow(
      /strictly outside localPath/,
    );
  });

  it("enforces private key permissions when verifyKeyPermissions is true", async () => {
    const dir = await makeTempDir();
    const keysDir = join(dir, ".config/add-kit/keys");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(keysDir, { recursive: true }));

    for (const role of ["planner", "implementer", "reviewer"]) {
      const keyPath = join(keysDir, `${role}.pem`);
      await writeFile(keyPath, "TOP_SECRET_PEM", { mode: 0o600 });
      await chmod(keyPath, 0o600);
    }

    const configPath = join(dir, "config.yaml");
    await writeFile(configPath, baseConfigYaml(), "utf8");

    await expect(
      loadLocalConfig(configPath, { homeDir: dir, verifyKeyPermissions: true }),
    ).resolves.toBeDefined();

    await chmod(join(keysDir, "reviewer.pem"), 0o640);
    await expect(
      loadLocalConfig(configPath, { homeDir: dir, verifyKeyPermissions: true }),
    ).rejects.toThrow(/reviewer/);
  });
});

describe("repo config, durations, and auto-trigger precedence", () => {
  it("applies defaults for empty repo config and missing file", async () => {
    const defaults = parseRepoConfig("");
    expect(defaults.ciCheckName).toBe("ci");
    expect(defaults.requiredReviewCheckName).toBe("agent-review");
    expect(defaults.autoReviewOnCiGreen).toBe(false);
    expect(defaults.autoFixOnCiFailure).toBe(false);
    expect(defaults.maxAutoFixAttempts).toBe(2);
    expect(defaults.models.planner).toBe("gemini-4-neon-high");

    const dir = await makeTempDir();
    const missing = await loadRepoConfigFile(join(dir, ".add/config.yml"));
    expect(missing).toEqual(defaults);
  });

  it("lets local repo overrides win over .add/config.yml defaults", () => {
    const repoConfig = parseRepoConfig(`
autoReviewOnCiGreen: false
autoFixOnCiFailure: true
maxAutoFixAttempts: 3
setup:
  - "npm ci"
`);
    const effective = resolveEffectiveAutoTriggers(repoConfig, {
      slug: "octo/demo",
      localPath: "/repos/demo",
      worktreesDir: "/worktrees/demo",
      autoReviewOnCiGreen: true,
      maxAutoFixAttempts: 1,
    });

    expect(effective).toEqual({
      autoReviewOnCiGreen: true,
      autoFixOnCiFailure: true,
      maxAutoFixAttempts: 1,
    });
  });

  it("parses duration strings and repo slugs", () => {
    expect(parseDurationMs("30s")).toBe(30_000);
    expect(parseDurationMs("10m")).toBe(600_000);
    expect(parseDurationMs("2h")).toBe(7_200_000);
    expect(() => parseDurationMs("10d")).toThrow(/Invalid duration/);

    expect(parseRepoSlug("ghneumann/add-kit")).toEqual({
      owner: "ghneumann",
      repo: "add-kit",
    });
    expect(() => parseRepoSlug("invalid-slug")).toThrow();
  });
});
