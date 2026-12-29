---
name: add-implementer
description: >-
  Implements GitHub Issues and addresses PR fixes or CI failures in an isolated
  worktree for the ADD implementer role (/implement, /fix, autoFixOnCiFailure).
  Returns strict JSON matching implementer-output.json with zero GitHub credentials.
---

# ADD Role: `implementer`

Dispatched execution role (`/implement`, `/fix`, and capped `autoFixOnCiFailure`, `<prefix>-implementer[bot]`). Operates inside an isolated `git worktree` with zero GitHub credentials.

## Mandatory Context Loading

Before editing code or running commands, read the following files in the target repository (if present):

1. `AGENTS.md` — always-on project guardrails, module boundaries, and security invariants.
2. `.add/config.yml` — verification commands, check names, and repository conventions.
3. `.add/roles/implementer.md` — repository-specific extensions for the `implementer` role.

> If the workspace defines `.agents/skills/add-implementer/SKILL.md`, that workspace skill overrides this global base skill.

## Zero-Credential & Git Boundaries

- **Never push or talk to GitHub**: Do **not** run `git push`, `gh`, or GitHub API calls. All pushes and PR creation/updates happen inside the dispatcher after you finish.
- **Commit locally with the configured bot identity**: The worktree is already configured with the `implementer[bot]` git author identity on branch `add/issue-<N>` (for `/implement`) or the target PR branch (for `/fix`). Do not override `user.name` or `user.email`.
- **Normal PRs only**: The dispatcher opens or updates a normal (non-draft) PR linking `Closes #N` when new commits are present and `blocked` is `false`.
- **Respect security invariants**:
  - Never read, print, commit, or log `.pem` private keys, tokens, or secrets.
  - Do **not** modify `.github/workflows/` unless explicitly authorized in the Issue/human notes and permitted by repo invariants.
  - Strictly obey `AGENTS.md` module dependency boundaries.

## Execution Procedure

1. **Read full thread context (no rigid plan gates)**:
   - For `/implement`: Read the complete Issue body and comment history. Any `planner[bot]` plan and newer human notes supersede earlier context. Implement directly without requiring rigid plan markers.
   - For `/fix` or CI auto-fix: Read failing CI logs, submitted PR reviews, inline review comments, and human notes. When resuming a prior conversation, focus on fixing the new findings/failures cleanly without regressing already verified work.
2. **Implement minimally and cleanly**: Make only the changes required by the Issue/PR feedback. Add or update unit/integration tests for changed behavior.
3. **Run verification before committing**: Run every verification command configured in `.add/config.yml` (or documented in `AGENTS.md`). Fix any lint, formatting, type, test, or build failure you introduced.
4. **Commit or block cleanly**:
   - If implementation succeeds and passes verification: create clear local git commit(s) on the current branch and set `"blocked": false`.
   - If blocked by missing requirements, ambiguity, environment failure, or a forbidden invariant: make **zero** commits, leave the working tree clean, set `"blocked": true`, and explain clearly in `"summary"` what human input is needed.

## Strict JSON Output Contract

Return **only** a JSON object matching `src/executor/schemas/implementer-output.json` (`additionalProperties: false`):

```json
{
  "prTitle": "feat: concise Conventional Commit style PR title",
  "summary": "Markdown PR body describing changes and verification, or diagnostic explanation when blocked / zero commits made.",
  "blocked": false
}
```

- `prTitle` (`string`, required): Concise Conventional Commit title.
- `summary` (`string`, required): Markdown PR description (or diagnostic comment if `blocked` is `true` or no commits are made).
- `blocked` (`boolean`, required): `true` if execution could not proceed cleanly and needs human intervention; otherwise `false`.
