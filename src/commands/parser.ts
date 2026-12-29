import type {
  AppSlugs,
  CommandContext,
  CommandKind,
  CommandTargetRole,
  ParsedCommand,
} from "./types.js";

function splitFirstToken(text: string): { token: string; rest: string } | null {
  const match = text.match(/^[ \t]*(\S+)([\s\S]*)$/);
  if (!match?.[1]) {
    return null;
  }
  return {
    token: match[1],
    rest: match[2] ?? "",
  };
}

function parseFreshAndNotes(
  firstLineRest: string,
  remainingLines: string,
  allowFresh: boolean,
): { fresh: boolean; notes: string } {
  let fresh = false;
  let lineRest = firstLineRest.trimStart();

  if (allowFresh) {
    const freshMatch = lineRest.match(/^--fresh(?=$|[ \t])([\s\S]*)$/);
    if (freshMatch) {
      fresh = true;
      lineRest = (freshMatch[1] ?? "").trimStart();
    }
  }

  const combined = [lineRest.trimEnd(), remainingLines]
    .filter((part) => part.trim().length > 0)
    .join("\n")
    .trim();

  return { fresh, notes: combined };
}

function resolveSlashTrigger(
  token: string,
  context: CommandContext,
): { kind: CommandKind; role: CommandTargetRole; allowFresh: boolean } | null {
  if (token === "/cancel") {
    return { kind: "cancel", role: null, allowFresh: false };
  }
  if (context === "issue") {
    if (token === "/plan") {
      return { kind: "plan", role: "planner", allowFresh: true };
    }
    if (token === "/implement") {
      return { kind: "implement", role: "implementer", allowFresh: false };
    }
    return null;
  }
  if (token === "/fix") {
    return { kind: "fix", role: "implementer", allowFresh: true };
  }
  if (token === "/review") {
    return { kind: "review", role: "reviewer", allowFresh: false };
  }
  return null;
}

function normalizeMentionSlug(token: string): string | null {
  if (!token.startsWith("@")) {
    return null;
  }
  const withoutAt = token.slice(1).toLowerCase();
  if (withoutAt.length === 0) {
    return null;
  }
  return withoutAt.endsWith("[bot]") ? withoutAt.slice(0, -5) : withoutAt;
}

function resolveAliasTrigger(
  token: string,
  context: CommandContext,
  aliases: AppSlugs,
): { kind: CommandKind; role: CommandTargetRole; allowFresh: boolean } | null {
  const mentionSlug = normalizeMentionSlug(token);
  if (!mentionSlug) {
    return null;
  }

  const plannerSlug = aliases.planner.toLowerCase();
  const implementerSlug = aliases.implementer.toLowerCase();
  const reviewerSlug = aliases.reviewer.toLowerCase();

  if (context === "issue") {
    if (mentionSlug === plannerSlug) {
      return { kind: "plan", role: "planner", allowFresh: true };
    }
    if (mentionSlug === implementerSlug) {
      return { kind: "implement", role: "implementer", allowFresh: true };
    }
    return null;
  }

  if (mentionSlug === implementerSlug) {
    return { kind: "fix", role: "implementer", allowFresh: true };
  }
  if (mentionSlug === reviewerSlug) {
    return { kind: "review", role: "reviewer", allowFresh: false };
  }
  return null;
}

/**
 * Strictly parses line-1 commands and optional line-1 @<app-slug> aliases.
 * Leading blank lines, mid-prose mentions, blockquotes, and fenced code blocks return null.
 */
export function parseCommand(
  body: string,
  context: CommandContext,
  aliases?: AppSlugs,
): ParsedCommand | null {
  if (body.length === 0) {
    return null;
  }

  const lineBreakIndex = body.search(/\r?\n/);
  const firstLine = lineBreakIndex === -1 ? body : body.slice(0, lineBreakIndex);
  const remainingLines =
    lineBreakIndex === -1 ? "" : body.slice(lineBreakIndex).replace(/^\r?\n/, "");

  // Reject blank line 1, blockquotes, or fenced code blocks
  const trimmedHorizontal = firstLine.replace(/^[ \t]+/, "");
  if (
    trimmedHorizontal.length === 0 ||
    trimmedHorizontal.startsWith(">") ||
    trimmedHorizontal.startsWith("```")
  ) {
    return null;
  }

  const split = splitFirstToken(trimmedHorizontal);
  if (!split) {
    return null;
  }

  const match =
    resolveSlashTrigger(split.token, context) ??
    (aliases ? resolveAliasTrigger(split.token, context, aliases) : null);

  if (!match) {
    return null;
  }

  const { fresh, notes } = parseFreshAndNotes(split.rest, remainingLines, match.allowFresh);

  return {
    kind: match.kind,
    role: match.role,
    fresh,
    notes,
    rawTrigger: split.token,
  };
}
