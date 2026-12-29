import { describe, expect, it } from "vitest";
import { type AppSlugs, isAllowedActor, isBotAuthor, parseCommand } from "./index.js";

const ALIASES: AppSlugs = {
  planner: "acme-planner",
  implementer: "acme-implementer",
  reviewer: "acme-reviewer",
};

describe("parseCommand slash commands", () => {
  it("parses all issue and PR slash commands with flags and multiline notes", () => {
    expect(parseCommand("/plan focus on security\nInclude rollback steps", "issue")).toEqual({
      kind: "plan",
      role: "planner",
      fresh: false,
      notes: "focus on security\nInclude rollback steps",
      rawTrigger: "/plan",
    });

    expect(parseCommand("  \t/plan --fresh start over", "issue")).toEqual({
      kind: "plan",
      role: "planner",
      fresh: true,
      notes: "start over",
      rawTrigger: "/plan",
    });

    expect(parseCommand("/implement ship it", "issue")).toEqual({
      kind: "implement",
      role: "implementer",
      fresh: false,
      notes: "ship it",
      rawTrigger: "/implement",
    });

    expect(parseCommand("/fix --fresh rerun with new approach", "pr")).toEqual({
      kind: "fix",
      role: "implementer",
      fresh: true,
      notes: "rerun with new approach",
      rawTrigger: "/fix",
    });

    expect(parseCommand("/review check error handling", "pr")).toEqual({
      kind: "review",
      role: "reviewer",
      fresh: false,
      notes: "check error handling",
      rawTrigger: "/review",
    });

    expect(parseCommand("/cancel", "issue")).toEqual({
      kind: "cancel",
      role: null,
      fresh: false,
      notes: "",
      rawTrigger: "/cancel",
    });

    expect(parseCommand("/cancel", "pr")).toEqual({
      kind: "cancel",
      role: null,
      fresh: false,
      notes: "",
      rawTrigger: "/cancel",
    });
  });

  it("rejects commands in the wrong context", () => {
    expect(parseCommand("/plan", "pr")).toBeNull();
    expect(parseCommand("/implement", "pr")).toBeNull();
    expect(parseCommand("/fix", "issue")).toBeNull();
    expect(parseCommand("/review", "issue")).toBeNull();
  });

  it("rejects non-line-1 commands, blockquotes, fenced code blocks, and partial tokens", () => {
    expect(parseCommand("", "issue")).toBeNull();
    expect(parseCommand("\n/plan", "issue")).toBeNull();
    expect(parseCommand("Please run /plan on this", "issue")).toBeNull();
    expect(parseCommand("> /plan", "issue")).toBeNull();
    expect(parseCommand("```\n/plan\n```", "issue")).toBeNull();
    expect(parseCommand("```/plan```", "issue")).toBeNull();
    expect(parseCommand("/planning", "issue")).toBeNull();
    expect(parseCommand("/implements", "issue")).toBeNull();
    expect(parseCommand("/reviewer", "pr")).toBeNull();
  });

  it("does not treat --fresh mid-sentence as a flag", () => {
    expect(parseCommand("/plan keep it --fresh", "issue")).toEqual({
      kind: "plan",
      role: "planner",
      fresh: false,
      notes: "keep it --fresh",
      rawTrigger: "/plan",
    });
  });
});

describe("parseCommand @alias triggers", () => {
  it("maps @slug and @slug[bot] aliases case-insensitively with context sensitivity", () => {
    expect(parseCommand("@acme-planner --fresh rethink schema", "issue", ALIASES)).toEqual({
      kind: "plan",
      role: "planner",
      fresh: true,
      notes: "rethink schema",
      rawTrigger: "@acme-planner",
    });

    expect(parseCommand("@ACME-IMPLEMENTER[bot] --fresh build it", "issue", ALIASES)).toEqual({
      kind: "implement",
      role: "implementer",
      fresh: true,
      notes: "build it",
      rawTrigger: "@ACME-IMPLEMENTER[bot]",
    });

    expect(parseCommand("@acme-implementer[bot] --fresh fix CI", "pr", ALIASES)).toEqual({
      kind: "fix",
      role: "implementer",
      fresh: true,
      notes: "fix CI",
      rawTrigger: "@acme-implementer[bot]",
    });

    expect(parseCommand("@acme-reviewer focus on auth", "pr", ALIASES)).toEqual({
      kind: "review",
      role: "reviewer",
      fresh: false,
      notes: "focus on auth",
      rawTrigger: "@acme-reviewer",
    });
  });

  it("rejects mismatched aliases, partial slug matches, and wrong contexts", () => {
    expect(parseCommand("@acme-planner-other", "issue", ALIASES)).toBeNull();
    expect(parseCommand("@acme-planner", "pr", ALIASES)).toBeNull();
    expect(parseCommand("@acme-reviewer", "issue", ALIASES)).toBeNull();
    expect(parseCommand("@acme-planner", "issue")).toBeNull();
  });
});

describe("guards", () => {
  it("detects bot authors by type or [bot] suffix", () => {
    expect(isBotAuthor({ login: "acme-planner[bot]", type: "Bot" })).toBe(true);
    expect(isBotAuthor({ login: "dependabot[BOT]" })).toBe(true);
    expect(isBotAuthor({ login: "custom-service", type: "Bot" })).toBe(true);
    expect(isBotAuthor({ login: "octocat", type: "User" })).toBe(false);
  });

  it("fails closed on actor allowlist checks", () => {
    expect(isAllowedActor("ghneumann", ["ghneumann"])).toBe(true);
    expect(isAllowedActor("GHNeumann", ["ghneumann"])).toBe(true);
    expect(isAllowedActor("stranger", ["ghneumann"])).toBe(false);
    expect(isAllowedActor("", ["ghneumann"])).toBe(false);
    expect(isAllowedActor("   ", ["ghneumann"])).toBe(false);
    expect(isAllowedActor("ghneumann", [])).toBe(false);
  });
});
