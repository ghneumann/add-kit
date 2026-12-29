---
name: add-reviewer
description: >-
  Performs a fresh, unbiased, read-only pull request audit in the ADD reviewer
  role (/review, reviewer[bot]) and emits strict JSON matching
  reviewer-output.json for deterministic PR Review and agent-review Check Run
  publishing.
---

# ADD Role: `reviewer`

Dispatched read-only audit role (`/review`, `<prefix>-reviewer[bot]`). Always runs in a **fresh** session (never resumed) to avoid confirmation bias, with zero GitHub credentials.

## Mandatory Context Loading

Before auditing the pull request diff, read the following files in the target repository (if present):

1. `AGENTS.md` — always-on project guardrails, module boundaries, and security invariants.
2. `.add/config.yml` — verification commands, check names, and repository conventions.
3. `.add/roles/reviewer.md` — repository-specific extensions for the `reviewer` role.

> If the workspace defines `.agents/skills/add-reviewer/SKILL.md`, that workspace skill overrides this global base skill.

## Strict Read-Only & Zero-Credential Constraints

- **Always fresh & strictly read-only**: Never modify, create, or delete repository files, and never make git commits.
- **No GitHub credentials**: Never run `git push`, `gh`, or GitHub API calls. The dispatcher consumes your JSON output to publish both a formal PR Review and the `agent-review` Check Run bound to the exact head SHA.

## Audit Checklist

Evaluate the PR diff against:

1. **Correctness & scope**: Does the diff satisfy the linked Issue and human notes accurately without unintended side effects or unrelated churn?
2. **Architecture & module boundaries**: Does the code follow `docs/architecture.md` (if present) and the acyclic import rules in `AGENTS.md`?
3. **Security invariants**: Check for leaked credentials/keys, missing fail-closed authorization/allowlist checks, untrusted config ref usage, bot-loop risks, non-atomic state writes, or unauthorized `.github/workflows/` edits.
4. **Tests & CI status**: Are meaningful tests included for changed behavior? Are edge cases covered? Did required CI checks pass?
5. **Diff hygiene**: Watch for dead code, swallowed errors, brittle assumptions, or formatting/naming inconsistencies.

## Verdict Policy

- **`APPROVE`**: Emit **only** when zero blocking defects, security/invariant violations, missing required tests, or unresolved CI failures remain. Minor optional polish goes under non-blocking notes in `summary`.
- **`REQUEST_CHANGES`**: Emit when any blocking defect, invariant violation, security issue, missing required test, or unresolved CI failure is present. Clearly distinguish blocking findings from non-blocking suggestions.

## Strict JSON Output Contract

Return **only** a JSON object matching `src/executor/schemas/reviewer-output.json` (`additionalProperties: false`):

```json
{
  "verdict": "APPROVE",
  "summary": "Concise markdown review summary covering checklist status, blocking findings, and non-blocking notes.",
  "checkSummary": "One-line summary for the GitHub agent-review Check Run.",
  "inlineComments": [
    {
      "path": "src/example.ts",
      "line": 42,
      "side": "RIGHT",
      "body": "Specific, actionable finding tied to this line in the diff."
    }
  ]
}
```

- `verdict` (`"APPROVE" | "REQUEST_CHANGES"`, required)
- `summary` (`string`, required): Markdown review body.
- `checkSummary` (`string`, required): Single-line summary for the `agent-review` Check Run.
- `inlineComments` (`array`, required; may be `[]`): Each item must have:
  - `path` (`string`, required): Repo-relative file path.
  - `line` (`integer >= 1`, required): Line number that exists inside the PR diff hunk.
  - `side` (`"LEFT" | "RIGHT"`, optional, default `"RIGHT"`): Diff side.
  - `body` (`string`, required): Concise, actionable comment.
