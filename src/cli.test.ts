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
  it("prints usage and exits 0 when given no arguments", () => {
    const buffer = createBufferIo();
    const exitCode = runCli([], buffer.io);

    expect(exitCode).toBe(0);
    expect(buffer.getStdout()).toBe(`${formatUsage()}\n`);
    expect(buffer.getStderr()).toBe("");
  });

  it("prints usage and exits 0 for --help", () => {
    const buffer = createBufferIo();
    const exitCode = runCli(["--help"], buffer.io);

    expect(exitCode).toBe(0);
    expect(buffer.getStdout()).toBe(`${formatUsage()}\n`);
    expect(buffer.getStderr()).toBe("");
  });

  it("prints version and exits 0 for --version", () => {
    const buffer = createBufferIo();
    const exitCode = runCli(["--version"], buffer.io);

    expect(exitCode).toBe(0);
    expect(buffer.getStdout()).toBe(`${VERSION}\n`);
    expect(buffer.getStderr()).toBe("");
  });

  it("writes an error to stderr and exits 1 for unknown commands", () => {
    const buffer = createBufferIo();
    const exitCode = runCli(["bogus"], buffer.io);

    expect(exitCode).toBe(1);
    expect(buffer.getStdout()).toBe("");
    expect(buffer.getStderr()).toContain("Unknown command: bogus");
    expect(buffer.getStderr()).toContain(formatUsage());
  });
});
