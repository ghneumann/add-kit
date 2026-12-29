import { describe, expect, it } from "vitest";
import { formatUsage, runCli, VERSION } from "./cli.js";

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

  it("prints version and exits 0 for --version", async () => {
    const buffer = createBufferIo();
    const exitCode = await runCli(["--version"], buffer.io);

    expect(exitCode).toBe(0);
    expect(buffer.getStdout()).toBe(`${VERSION}\n`);
    expect(buffer.getStderr()).toBe("");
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

  it("writes an error to stderr and exits 1 for unknown commands", async () => {
    const buffer = createBufferIo();
    const exitCode = await runCli(["bogus"], buffer.io);

    expect(exitCode).toBe(1);
    expect(buffer.getStdout()).toBe("");
    expect(buffer.getStderr()).toContain("Unknown command: bogus");
    expect(buffer.getStderr()).toContain(formatUsage());
  });
});
