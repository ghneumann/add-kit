export type CommandContext = "issue" | "pr";

export type CommandKind = "plan" | "implement" | "fix" | "review" | "cancel";

export type CommandTargetRole = "planner" | "implementer" | "reviewer" | null;

export interface AppSlugs {
  planner: string;
  implementer: string;
  reviewer: string;
}

export interface ParsedCommand {
  kind: CommandKind;
  role: CommandTargetRole;
  fresh: boolean;
  notes: string;
  rawTrigger: string;
}
