import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatUsage, readPackageVersion, runCli, VERSION } from "./cli.js";

function createBufferIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (message: string) => stdout.push(message),
      stderr: (message: string) => stderr.push(message),
    },
    getStdout: () => stdout.join(""),
    getStderr: () => stderr.join(""),
  };
}

describe("runCli", () => {
  it("prints usage and exits 0 when given no arguments", async () => {
    const buffer = createBufferIo();
    const exitCode = await runCli([], buffer.io);

    expect(exitCode).toBe(0);
    expect(buffer.getStdout()).toBe(`${formatUsage()}\n`);
    expect(buffer.getStderr()).toBe("");
  });

  it("prints usage and exits 0 for --help", async () => {
    const buffer = createBufferIo();
    const exitCode = await runCli(["--help"], buffer.io);

    expect(exitCode).toBe(0);
    expect(buffer.getStdout()).toBe(`${formatUsage()}\n`);
    expect(buffer.getStderr()).toBe("");
  });

  it("reads version from package.json and prints it for --version and -v", async () => {
    const pkgPath = resolve(import.meta.dirname, "..", "package.json");
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { version: string };

    expect(VERSION).toBe(pkg.version);

    for (const flag of ["--version", "-v"]) {
      const buffer = createBufferIo();
      const exitCode = await runCli([flag], buffer.io);

      expect(exitCode).toBe(0);
      expect(buffer.getStdout()).toBe(`${pkg.version}\n`);
      expect(buffer.getStderr()).toBe("");
    }
  });

  it("throws when package.json is missing a valid version", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "add-kit-cli-version-"));
    try {
      const missingPath = join(tempDir, "missing.json");
      await writeFile(missingPath, JSON.stringify({ name: "add-kit" }), "utf8");
      expect(() => readPackageVersion(missingPath)).toThrow(/Invalid or missing "version"/);

      const emptyPath = join(tempDir, "empty.json");
      await writeFile(emptyPath, JSON.stringify({ name: "add-kit", version: "   " }), "utf8");
      expect(() => readPackageVersion(emptyPath)).toThrow(/Invalid or missing "version"/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("runs doctor and fails gracefully when config file does not exist", async () => {
    const buffer = createBufferIo();
    const exitCode = await runCli(
      ["doctor", "--config", "/tmp/add-kit-missing-xyz.yaml"],
      buffer.io,
    );

    expect(exitCode).toBe(1);
    expect(buffer.getStdout()).toContain("[config]");
    expect(buffer.getStdout()).toContain("Doctor failed");
  });

  it("wires start command with --config flag and handles missing config cleanly", async () => {
    const missingBuf = createBufferIo();
    expect(await runCli(["start", "--config"], missingBuf.io)).toBe(1);
    expect(missingBuf.getStderr()).toContain("Missing value for --config");

    const notFoundBuf = createBufferIo();
    expect(
      await runCli(["start", "--config", "/tmp/add-kit-missing-xyz.yaml"], notFoundBuf.io),
    ).toBe(1);
    expect(notFoundBuf.getStderr()).toContain("Failed to start dispatcher");

    const okBuf = createBufferIo();
    let seenConfigPath = "";
    const exitCode = await runCli(["start", "--config=/custom/config.yaml"], okBuf.io, {
      startDispatcher: async (configPath) => {
        seenConfigPath = configPath;
      },
    });
    expect(exitCode).toBe(0);
    expect(seenConfigPath).toBe("/custom/config.yaml");
  });

  it("wires init command with positional path, --force, and error handling", async () => {
    const missingArgBuf = createBufferIo();
    expect(await runCli(["init"], missingArgBuf.io)).toBe(1);
    expect(missingArgBuf.getStderr()).toContain("Missing required <repo-path>");

    const badFlagBuf = createBufferIo();
    expect(await runCli(["init", "--unknown", "/tmp"], badFlagBuf.io)).toBe(1);
    expect(badFlagBuf.getStderr()).toContain("Unknown option for init: --unknown");

    const extraArgBuf = createBufferIo();
    expect(await runCli(["init", "/tmp/a", "/tmp/b"], extraArgBuf.io)).toBe(1);
    expect(extraArgBuf.getStderr()).toContain("Unexpected argument for init: /tmp/b");

    const missingDirBuf = createBufferIo();
    expect(await runCli(["init", "/tmp/add-kit-missing-init-dir-xyz"], missingDirBuf.io)).toBe(1);
    expect(missingDirBuf.getStderr()).toContain("Failed to initialize repository");

    const tempDir = await mkdtemp(join(tmpdir(), "add-kit-cli-init-"));
    try {
      const firstBuf = createBufferIo();
      expect(await runCli(["init", tempDir], firstBuf.io)).toBe(0);
      expect(firstBuf.getStdout()).toContain("Created (9):");

      const secondBuf = createBufferIo();
      expect(await runCli(["init", tempDir], secondBuf.io)).toBe(0);
      expect(secondBuf.getStdout()).toContain("Skipped existing (9");

      const forceBuf = createBufferIo();
      expect(await runCli(["init", "--force", tempDir], forceBuf.io)).toBe(0);
      expect(forceBuf.getStdout()).toContain("Overwritten (9):");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("writes an error to stderr and exits 1 for unknown commands", async () => {
    const buffer = createBufferIo();
    const exitCode = await runCli(["bogus"], buffer.io);

    expect(exitCode).toBe(1);
    expect(buffer.getStdout()).toBe("");
    expect(buffer.getStderr()).toContain("Unknown command: bogus");
    expect(buffer.getStderr()).toContain(formatUsage());
  });
});
