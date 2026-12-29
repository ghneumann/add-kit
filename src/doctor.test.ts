import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalConfig } from "./config/index.js";
import { formatDoctorReport, runDoctor } from "./doctor.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "add-kit-doctor-test-"));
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

async function makeFixtureConfig(dir: string, keyMode = 0o600): Promise<LocalConfig> {
  const keysDir = join(dir, "keys");
  const repoDir = join(dir, "repos/demo");
  await mkdir(keysDir, { recursive: true });
  await mkdir(repoDir, { recursive: true });

  for (const role of ["planner", "implementer", "reviewer"]) {
    const keyPath = join(keysDir, `${role}.pem`);
    await writeFile(keyPath, `SECRET_PEM_BODY_${role.toUpperCase()}`, { mode: keyMode });
    await chmod(keyPath, keyMode);
  }

  return {
    pollIntervalSeconds: 15,
    maxConcurrentJobs: 2,
    statePath: join(dir, "state.json"),
    agyBinary: "/usr/bin/agy",
    allowedActors: ["ghneumann"],
    apps: {
      planner: { appId: 1, slug: "demo-planner", privateKeyPath: join(keysDir, "planner.pem") },
      implementer: {
        appId: 2,
        slug: "demo-implementer",
        privateKeyPath: join(keysDir, "implementer.pem"),
      },
      reviewer: { appId: 3, slug: "demo-reviewer", privateKeyPath: join(keysDir, "reviewer.pem") },
    },
    repos: [
      {
        slug: "octo/demo",
        localPath: repoDir,
        worktreesDir: join(dir, "worktrees/demo"),
      },
    ],
  };
}

describe("runDoctor", () => {
  it("reports all checks passing and never leaks key contents or tokens", async () => {
    const dir = await makeTempDir();
    const config = await makeFixtureConfig(dir, 0o600);

    const report = await runDoctor(
      { configPath: join(dir, "config.yaml") },
      {
        loadConfig: vi.fn().mockResolvedValue(config),
        getAgyVersion: vi.fn().mockResolvedValue("1.6.4"),
        loadStateCache: vi.fn().mockResolvedValue(undefined),
        createGitHubClient: () => ({
          resolveBotIdentity: vi.fn(async (role) => ({
            name: `demo-${role}[bot]`,
            email: `100+demo-${role}[bot]@users.noreply.github.com`,
            userId: 100,
          })),
          verifyRepoAccess: vi.fn(async () => ({
            installationId: 77,
            fullName: "octo/demo",
            defaultBranch: "main",
          })),
        }),
      },
    );

    const output = formatDoctorReport(report);
    expect(report.ok).toBe(true);
    expect(output).toContain("Doctor passed");
    expect(output).not.toContain("SECRET_PEM_BODY");
    expect(output).not.toContain("ghs_");
  });

  it("fails on loose .pem permissions, missing agy binary, and repo access errors", async () => {
    const dir = await makeTempDir();
    const config = await makeFixtureConfig(dir, 0o600);
    await chmod(config.apps.implementer.privateKeyPath, 0o644);

    const report = await runDoctor(
      { configPath: join(dir, "config.yaml") },
      {
        loadConfig: vi.fn().mockResolvedValue(config),
        getAgyVersion: vi.fn().mockRejectedValue(new Error("ENOENT")),
        loadStateCache: vi.fn().mockResolvedValue(undefined),
        createGitHubClient: () => ({
          resolveBotIdentity: vi.fn(async (role) => ({
            name: `demo-${role}[bot]`,
            email: `100+demo-${role}[bot]@users.noreply.github.com`,
            userId: 100,
          })),
          verifyRepoAccess: vi.fn(async (role) => {
            if (role === "reviewer") {
              throw new Error("HTTP 404 Not Found");
            }
            return { installationId: 77, fullName: "octo/demo", defaultBranch: "main" };
          }),
        }),
      },
    );

    const output = formatDoctorReport(report);
    expect(report.ok).toBe(false);
    expect(output).toContain("✗ [agy]");
    expect(output).toContain("✗ [key:implementer]");
    expect(output).toContain("0644");
    expect(output).toContain("✗ [repo-access:octo/demo:reviewer]");
    expect(output).not.toContain("SECRET_PEM_BODY");
  });
});
