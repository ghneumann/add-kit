import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundPromptBytes,
  buildAgyArgs,
  buildSanitizedEnv,
  type ExecutorJob,
  getImplementerSchemaPath,
  getReviewerSchemaPath,
  ImplementerOutputSchema,
  parseStructuredJson,
  ReviewerOutputSchema,
  runAgy,
  runProcess,
  WorktreeExecutor,
} from "./index.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createTempRepoWithOrigin() {
  const root = await makeTempDir("add-kit-exec-repo-");
  const bareDir = join(root, "origin.git");
  const cloneDir = join(root, "checkout");
  const worktreesDir = join(root, "worktrees");

  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bareDir]);
  await execFileAsync("git", ["clone", bareDir, cloneDir]);
  await execFileAsync("git", ["-C", cloneDir, "config", "user.name", "Human Dev"]);
  await execFileAsync("git", ["-C", cloneDir, "config", "user.email", "human@example.com"]);
  await writeFile(join(cloneDir, ".gitignore"), "node_modules/\n", "utf8");
  await writeFile(join(cloneDir, "README.md"), "# Demo\n", "utf8");
  await execFileAsync("git", ["-C", cloneDir, "add", "."]);
  await execFileAsync("git", ["-C", cloneDir, "commit", "-m", "initial"]);
  await execFileAsync("git", ["-C", cloneDir, "push", "-u", "origin", "main"]);

  return { root, bareDir, cloneDir, worktreesDir };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe("executor helpers", () => {
  it("strips GitHub credentials, private keys, and askpass helpers from subprocess env", () => {
    const env = buildSanitizedEnv(
      {
        PATH: "/usr/bin:/bin",
        HOME: "/home/dev",
        GH_TOKEN: "ghs_secret",
        GITHUB_TOKEN: "ghp_secret",
        GH_ENTERPRISE_TOKEN: "ghe_secret",
        GITHUB_CUSTOM_TOKEN: "secret",
        MY_PRIVATE_KEY: "pem",
        GIT_ASKPASS: "/tmp/askpass.sh",
        ADD_KIT_GIT_TOKEN: "tok",
        KEEP_ME: "yes",
      },
      {
        GH_TOKEN: "sneaky",
        GIT_AUTHOR_NAME: "bot[bot]",
      },
    );

    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.KEEP_ME).toBe("yes");
    expect(env.GIT_AUTHOR_NAME).toBe("bot[bot]");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GCM_INTERACTIVE).toBe("never");
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GH_ENTERPRISE_TOKEN).toBeUndefined();
    expect(env.GITHUB_CUSTOM_TOKEN).toBeUndefined();
    expect(env.MY_PRIVATE_KEY).toBeUndefined();
    expect(env.GIT_ASKPASS).toBeUndefined();
    expect(env.ADD_KIT_GIT_TOKEN).toBeUndefined();
  });

  it("parses structured JSON outputs and locates schema files", async () => {
    const implPath = getImplementerSchemaPath();
    const revPath = getReviewerSchemaPath();
    expect((await stat(implPath)).isFile()).toBe(true);
    expect((await stat(revPath)).isFile()).toBe(true);

    const impl = parseStructuredJson(
      '```json\n{"prTitle":"feat: ok","summary":"done","blocked":false}\n```',
      ImplementerOutputSchema,
    );
    expect(impl).toEqual({ prTitle: "feat: ok", summary: "done", blocked: false });

    const rev = parseStructuredJson(
      '{"verdict":"APPROVE","summary":"lgtm","checkSummary":"Approved","inlineComments":[]}',
      ReviewerOutputSchema,
    );
    expect(rev.verdict).toBe("APPROVE");

    expect(() =>
      parseStructuredJson(
        '{"prTitle":"feat: ok","summary":"done","blocked":false,"extra":true}',
        ImplementerOutputSchema,
      ),
    ).toThrow(/Failed to parse structured JSON output/);
  });

  it("builds expected agy CLI arguments per role", () => {
    const baseJob: ExecutorJob = {
      id: "job-1",
      role: "planner",
      repoSlug: "octo/demo",
      localRepoPath: "/repo",
      worktreesDir: "/wt",
      ref: "origin/main",
      prompt: "hello",
      model: "gemini-4-neon-high",
      timeout: "10m",
      resumeConversationId: "conv-123",
    };

    expect(buildAgyArgs(baseJob, true)).toEqual([
      "--output-format",
      "json",
      "--model",
      "gemini-4-neon-high",
      "--print-timeout",
      "10m",
      "--mode",
      "plan",
      "--sandbox",
      "--settings",
      '{"permissions":{"allow":["command(*)"]}}',
      "--conversation",
      "conv-123",
      "--print=hello",
    ]);

    expect(
      buildAgyArgs(
        {
          ...baseJob,
          role: "reviewer",
          jsonSchemaPath: "/reviewer-schema.json",
        },
        false,
      ),
    ).toEqual([
      "--output-format",
      "json",
      "--model",
      "gemini-4-neon-high",
      "--print-timeout",
      "10m",
      "--mode",
      "plan",
      "--sandbox",
      "--settings",
      '{"permissions":{"allow":["command(*)"]}}',
      "--json-schema",
      "/reviewer-schema.json",
      "--print=hello",
    ]);

    expect(
      buildAgyArgs(
        {
          ...baseJob,
          role: "implementer",
          jsonSchemaPath: "/schema.json",
          antigravityProject: "add-kit",
          effort: "high",
        },
        false,
        "- leading dash\nline 2",
      ),
    ).toEqual([
      "--output-format",
      "json",
      "--model",
      "gemini-4-neon-high",
      "--print-timeout",
      "10m",
      "--mode",
      "auto",
      "--sandbox",
      "--settings",
      '{"permissions":{"allow":["command(*)"]}}',
      "--json-schema",
      "/schema.json",
      "--project",
      "add-kit",
      "--effort",
      "high",
      "--print=- leading dash\nline 2",
    ]);

    const hugePrompt = "é".repeat(70_000);
    const bounded = boundPromptBytes(hugePrompt);
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(110_000);
    expect(bounded).toContain("prompt truncated");
  });
});

describe("runAgy and process cancellation", () => {
  it("invokes fake agy without GH_TOKEN, passes prompt via --print=, closes stdin, and falls back when resume fails", async () => {
    const dir = await makeTempDir("add-kit-fake-agy-");
    const logFile = join(dir, "invocations.jsonl");
    const agyScript = join(dir, "fake-agy.mjs");

    await writeFile(
      agyScript,
      `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
const promptArg = args.find((a) => a.startsWith("--print=")) ?? "";
const prompt = promptArg.slice("--print=".length);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  args,
  prompt,
  stdin,
  ghToken: process.env.GH_TOKEN ?? null,
  githubToken: process.env.GITHUB_TOKEN ?? null,
  authorName: process.env.GIT_AUTHOR_NAME ?? null,
}) + "\\n");
if (args.includes("--conversation")) {
  process.stderr.write("conversation not found\\n");
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  conversation_id: "conv-fresh-99",
  status: "SUCCESS",
  response: "Plan output",
  duration_seconds: 1.2,
  num_turns: 1,
}) + "\\n");
`,
      "utf8",
    );
    await chmod(agyScript, 0o755);

    const job: ExecutorJob = {
      id: "plan-1",
      role: "planner",
      repoSlug: "octo/demo",
      localRepoPath: dir,
      worktreesDir: dir,
      ref: "origin/main",
      prompt: "Create a plan for #12",
      model: "gemini-4-neon-high",
      timeout: "1m",
      resumeConversationId: "stale-conv-id",
    };

    const result = await runAgy(
      job,
      { kind: "ephemeral", path: dir, localRepoPath: dir, baseCommitSha: "abc", isNew: true },
      undefined,
      {
        agyBinary: agyScript,
        baseEnv: {
          ...process.env,
          GIT_AUTHOR_NAME: undefined,
          GH_TOKEN: "ghs_must_not_leak",
          GITHUB_TOKEN: "ghp_must_not_leak",
        },
      },
    );

    expect(result.conversationId).toBe("conv-fresh-99");
    expect(result.response).toBe("Plan output");
    expect(result.resumedFallback).toBe(true);

    const lines = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[0].args).toContain("--conversation");
    expect(lines[0].args).not.toContain("-p");
    expect(lines[1].args).not.toContain("--conversation");
    expect(lines[0].prompt).toBe("Create a plan for #12");
    expect(lines[0].stdin).toBe("");
    expect(lines[0].ghToken).toBeNull();
    expect(lines[0].githubToken).toBeNull();
    expect(lines[0].authorName).toBeNull();
  });

  it("passes --project and prepends worktree isolation directive when antigravityProject is set", async () => {
    const dir = await makeTempDir("add-kit-project-agy-");
    const localRepoDir = join(dir, "main-checkout");
    const worktreeDir = join(dir, "sibling-wt");
    await mkdir(localRepoDir, { recursive: true });
    await mkdir(worktreeDir, { recursive: true });
    const logFile = join(dir, "invocation.json");
    const agyScript = join(dir, "fake-agy.mjs");

    await writeFile(
      agyScript,
      `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
const promptArg = args.find((a) => a.startsWith("--print=")) ?? "";
const prompt = promptArg.slice("--print=".length);
fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  args,
  prompt,
  stdin,
  ghToken: process.env.GH_TOKEN ?? null,
}));
process.stdout.write(JSON.stringify({
  conversation_id: "conv-proj-1",
  status: "SUCCESS",
  response: "ok",
}) + "\\n");
`,
      "utf8",
    );
    await chmod(agyScript, 0o755);

    const job: ExecutorJob = {
      id: "plan-proj-1",
      role: "planner",
      repoSlug: "octo/demo",
      localRepoPath: localRepoDir,
      worktreesDir: dir,
      ref: "origin/main",
      prompt: "Original prompt body",
      model: "gemini-4-neon-high",
      timeout: "1m",
      antigravityProject: "add-kit",
    };

    const result = await runAgy(
      job,
      {
        kind: "ephemeral",
        path: worktreeDir,
        localRepoPath: localRepoDir,
        baseCommitSha: "abc",
        isNew: true,
      },
      undefined,
      {
        agyBinary: agyScript,
        baseEnv: {
          ...process.env,
          GH_TOKEN: "ghs_must_not_leak",
        },
      },
    );

    expect(result.conversationId).toBe("conv-proj-1");
    const captured = JSON.parse(await readFile(logFile, "utf8"));
    const projectIndex = captured.args.indexOf("--project");
    expect(projectIndex).toBeGreaterThan(-1);
    expect(captured.args[projectIndex + 1]).toBe("add-kit");
    expect(captured.args).not.toContain("--add-dir");
    expect(captured.args).not.toContain("-p");
    expect(captured.ghToken).toBeNull();
    expect(captured.stdin).toBe("");
    expect(captured.prompt).toContain("IMPORTANT WORKSPACE ISOLATION");
    expect(captured.prompt).toContain(worktreeDir);
    expect(captured.prompt).toContain(localRepoDir);
    expect(captured.prompt).toContain("Original prompt body");
  });

  it("rejects empty responses and surfaces denied headless permissions", async () => {
    const dir = await makeTempDir("add-kit-empty-agy-");
    const deniedScript = join(dir, "denied-agy.mjs");
    const emptyScript = join(dir, "empty-agy.mjs");

    await writeFile(
      deniedScript,
      `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  conversation_id: "conv-denied",
  status: "SUCCESS",
  response: "",
  num_turns: 1,
  denied_actions: [{ action: "command", display_name: "Bash" }],
}) + "\\n");
`,
      "utf8",
    );
    await writeFile(
      emptyScript,
      `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  conversation_id: "conv-empty",
  status: "SUCCESS",
  response: "   ",
  num_turns: 1,
}) + "\\n");
`,
      "utf8",
    );
    await chmod(deniedScript, 0o755);
    await chmod(emptyScript, 0o755);

    const job: ExecutorJob = {
      id: "plan-empty",
      role: "planner",
      repoSlug: "octo/demo",
      localRepoPath: dir,
      worktreesDir: dir,
      ref: "origin/main",
      prompt: "Plan",
      model: "gemini-4-neon-high",
      timeout: "1m",
    };
    const ws = {
      kind: "ephemeral" as const,
      path: dir,
      localRepoPath: dir,
      baseCommitSha: "abc",
      isNew: true,
    };

    await expect(runAgy(job, ws, undefined, { agyBinary: deniedScript })).rejects.toThrow(
      /denied headless permissions.*Bash \(command\)/,
    );
    await expect(runAgy(job, ws, undefined, { agyBinary: emptyScript })).rejects.toThrow(
      /empty response/,
    );
  });

  it("escalates SIGTERM to SIGKILL on AbortController cancellation", async () => {
    const dir = await makeTempDir("add-kit-cancel-");
    const markerFile = join(dir, "got-sigterm");
    const scriptPath = join(dir, "stubborn.mjs");

    await writeFile(
      scriptPath,
      `#!/usr/bin/env node
import fs from "node:fs";
process.on("SIGTERM", () => {
  fs.writeFileSync(${JSON.stringify(markerFile)}, "yes");
});
process.stdout.write("READY\\n");
setInterval(() => {}, 1000);
`,
      "utf8",
    );
    await chmod(scriptPath, 0o755);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 150);

    try {
      const result = await runProcess(scriptPath, [], {
        signal: controller.signal,
        killGraceMs: 120,
      });
      expect(result.aborted).toBe(true);
      expect(result.signal).toBe("SIGKILL");
      expect(await readFile(markerFile, "utf8")).toBe("yes");
    } finally {
      clearTimeout(timer);
    }
  });
});

describe("WorktreeExecutor", () => {
  it("isolates ephemeral worktrees and runs setup once on warm persistent worktrees without mutating main git config", async () => {
    const { cloneDir, worktreesDir } = await createTempRepoWithOrigin();
    const executor = new WorktreeExecutor({ agyBinary: "agy" });

    // 1. Ephemeral planner worktree (no setup commands run, removed on ephemeral-only cleanup)
    const plannerWs = await executor.prepareWorkspace({
      id: "plan-1",
      role: "planner",
      repoSlug: "octo/demo",
      localRepoPath: cloneDir,
      worktreesDir,
      ref: "origin/main",
      setupCommands: ["echo should-not-run > setup-count.txt"],
      prompt: "",
      model: "gemini-4-neon-high",
      timeout: "1m",
    });

    expect(plannerWs.kind).toBe("ephemeral");
    await expect(stat(join(plannerWs.path, "setup-count.txt"))).rejects.toThrow();
    await executor.cleanupWorkspace(plannerWs, "ephemeral-only");
    await expect(stat(plannerWs.path)).rejects.toThrow();

    // 2. New persistent implementer worktree runs setup once and sets worktree-local git identity
    const implWs1 = await executor.prepareWorkspace({
      id: "impl-1",
      role: "implementer",
      repoSlug: "octo/demo",
      localRepoPath: cloneDir,
      worktreesDir,
      ref: "add/issue-9",
      baseRef: "origin/main",
      createBranchFromBase: true,
      setupCommands: [
        "mkdir -p node_modules && echo cached > node_modules/marker && echo run >> node_modules/setup.log",
      ],
      gitIdentity: {
        name: "demo-implementer[bot]",
        email: "123+demo-implementer[bot]@users.noreply.github.com",
      },
      prompt: "",
      model: "gemini-4-neon-high",
      timeout: "1m",
    });

    expect(implWs1.kind).toBe("persistent");
    expect(implWs1.isNew).toBe(true);
    expect(await readFile(join(implWs1.path, "node_modules", "setup.log"), "utf8")).toBe("run\n");

    // Verify worktree git identity is bot, while main checkout stays Human Dev
    const { stdout: wtName } = await execFileAsync("git", [
      "-C",
      implWs1.path,
      "config",
      "user.name",
    ]);
    const { stdout: mainName } = await execFileAsync("git", [
      "-C",
      cloneDir,
      "config",
      "user.name",
    ]);
    expect(wtName.trim()).toBe("demo-implementer[bot]");
    expect(mainName.trim()).toBe("Human Dev");

    // Commit and push branch so reuse can reset to origin/add/issue-9
    await writeFile(join(implWs1.path, "feature.txt"), "v1\n", "utf8");
    await execFileAsync("git", ["-C", implWs1.path, "add", "feature.txt"]);
    await execFileAsync("git", ["-C", implWs1.path, "commit", "-m", "feat: v1"]);
    await execFileAsync("git", ["-C", implWs1.path, "push", "-u", "origin", "add/issue-9"]);

    // ephemeral-only cleanup keeps persistent worktree warm
    await executor.cleanupWorkspace(implWs1, "ephemeral-only");
    expect((await stat(implWs1.path)).isDirectory()).toBe(true);

    // Dirty tracked file should be reset, gitignored cache preserved, setup NOT re-run
    await writeFile(join(implWs1.path, "feature.txt"), "dirty\n", "utf8");
    const implWs2 = await executor.prepareWorkspace({
      id: "fix-1",
      role: "implementer",
      repoSlug: "octo/demo",
      localRepoPath: cloneDir,
      worktreesDir,
      ref: "add/issue-9",
      existingWorktreePath: implWs1.path,
      setupCommands: ["echo run >> node_modules/setup.log"],
      gitIdentity: {
        name: "demo-implementer[bot]",
        email: "123+demo-implementer[bot]@users.noreply.github.com",
      },
      prompt: "",
      model: "gemini-4-neon-high",
      timeout: "1m",
    });

    expect(implWs2.isNew).toBe(false);
    expect(await readFile(join(implWs2.path, "feature.txt"), "utf8")).toBe("v1\n");
    expect(await readFile(join(implWs2.path, "node_modules", "marker"), "utf8")).toBe("cached\n");
    expect(await readFile(join(implWs2.path, "node_modules", "setup.log"), "utf8")).toBe("run\n");

    // 3. Prune removes persistent worktree cleanly
    await mkdir(join(worktreesDir, "keep-parent"), { recursive: true });
    await executor.pruneWorktree(cloneDir, implWs2.path);
    await expect(stat(implWs2.path)).rejects.toThrow();
  });
});
