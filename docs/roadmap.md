# `add-kit` Implementation Roadmap

Ordered milestones for building and validating **`add-kit`**.

---

## Milestone 0 — Repository Scaffold
- **Deliverables**:
  - `package.json` (ESM, Node 22+, scripts: `check`, `typecheck`, `test`, `build`, `dev`)
  - `tsconfig.json` (strict TypeScript config matching `AGENTS.md`)
  - `biome.json` (formatting + lint rules)
  - `vitest.config.ts`
  - `.github/workflows/ci.yml` running `npm ci`, `check`, `typecheck`, `test`, `build`, and plugin manifest validation
- **Verification**:
  - `npm run check && npm run typecheck && npm test && npm run build` exits `0`.

## Milestone 1 — Global Antigravity Plugin
- **Deliverables**:
  - `plugin/plugin.json`
  - 5 base role skills:
    - `plugin/skills/add-architect/SKILL.md`
    - `plugin/skills/add-pairing/SKILL.md` (focused list / cross-layer Issue capture, Draft PR for WIP, and mandatory `Co-authored-by:` trailer)
    - `plugin/skills/add-planner/SKILL.md` (read-only planning, no code edits)
    - `plugin/skills/add-implementer/SKILL.md` (thread-driven implementation, verification, normal PRs, resume-friendly `/fix` workflow)
    - `plugin/skills/add-reviewer/SKILL.md` (fresh read-only audit, strict JSON output contract)
  - Every `SKILL.md` begins by checking `AGENTS.md`, `.add/config.yml`, and `.add/roles/<role>.md`.
  - Documented install/symlink step to `~/.gemini/config/plugins/add-kit/`.
- **Verification**:
  - `agy plugin validate --strict plugin` exits `0`.
  - Opening a fresh chat in Antigravity App discovers all 5 skills.

## Milestone 2 — Dispatcher Core (`config`, `commands`, `state`, `github`)
- **Deliverables**:
  - `src/config/`: Zod schemas & loaders for `~/.config/add-kit/config.yaml` (tilde expansion, permission check on `.pem` files) and per-repo `.add/config.yml` (including `setup` commands and optional auto-trigger defaults overridden by local config).
  - `src/commands/`: Pure line-1 parser for `/plan`, `/implement`, `/fix`, `/review`, `/cancel`, `--fresh`, and optional `@<app-slug>` aliases (ignoring mid-prose, blockquotes, and fenced code blocks) with unit tests.
  - `src/state/`: Atomic JSON state store (`~/.local/state/add-kit/state.json`, write temp → `rename`) tracking comment watermarks (initialized to `now` on first boot), processed `comment_id`s, `conversation_id`s, open-PR worktrees, `lastBotPushedSha`, `autoFixAttempts`, `lastReviewedSha`, and cached bot user IDs; plus per-target mutex and concurrency semaphore with unit tests.
  - `src/github/`: 3-App `@octokit/app` installation auth manager, bot user ID resolver (`GET /users/<slug>[bot]`), reaction helpers, Issue/PR thread fetchers, CI status/log fetchers, and `add-kit doctor` CLI command.
- **Verification**:
  - Unit tests pass for `config`, `commands`, and `state`.
  - `add-kit doctor` verifies all 3 GitHub Apps can mint installation tokens and access configured repositories, and confirms `agy --version` and key file permissions (`0600`).

## Milestone 3 — Execution Engine & Polling Loop (`roles`, `executor`, `dispatcher`)
- **Deliverables**:
  - `src/roles/`: Prompt builders assembling full Issue/PR thread history, CI failure logs, inline review threads, command notes, and repo role instructions.
  - `src/executor/`:
    - `Executor` interface (`prepareWorkspace`, `runAgent`, `cleanupWorkspace`)
    - `WorktreeExecutor` (ephemeral detached worktrees for `planner`/`reviewer`; warm persistent worktrees on `add/issue-<N>` in sibling `worktreesDir` for open PRs; runs repo `setup` once outside the sandbox on new `implementer` worktrees; auto-pruning on merged/closed PRs)
    - `agy` runner invoking `-p --output-format json`, `--conversation` resume, `--mode plan` vs `--mode auto --sandbox`, `--json-schema`, `--print-timeout`, and `AbortController` `SIGTERM`→`SIGKILL` cancellation (with zero `GH_TOKEN` passed to subprocesses)
    - `src/executor/schemas/implementer-output.json` and `src/executor/schemas/reviewer-output.json`
  - `src/dispatcher/`:
    - Multi-repo polling loop (`issues/comments?since=<watermark>` + first-boot `now` seed) with 👀 → 🚀 → ✅/❌ reactions, bot-comment filtering, and `allowedActors` guard
    - Loads `.add/config.yml` and `.add/roles/*.md` strictly from `origin/<defaultBranch>`
    - Dispatcher-side `git push` and PR creation/updates for `implementer` (existing-PR guard refusing duplicate `/implement`, zero-commit / `blocked` comment fallback, `lastBotPushedSha` tracking)
    - Deterministic reviewer publisher: formal PR Review (`APPROVE` / `REQUEST_CHANGES` + inline comments with HTTP `422` fallback into body) **+** `agent-review` Check Run on head SHA
    - `autoReviewOnCiGreen` (skips Draft PRs)
    - Capped `autoFixOnCiFailure` (bot PRs only, resets on human `/fix` or when head SHA differs from `lastBotPushedSha`, posts diagnostic comment at cap)
    - `/cancel` handling and graceful shutdown (`SIGINT`/`SIGTERM`)
  - Integration tests with mocked GitHub API and fake `agy` executable covering happy path, `--fresh`, 422 inline fallback, Draft skip, auto-fix cap & human-push reset, existing-PR guard, zero-commit / `blocked` fallback, bot-loop guard, non-allowlisted actor rejection, and `/cancel`.
- **Verification**:
  - `npm run check && npm run typecheck && npm test && npm run build` exits `0`.

## Milestone 4 — Starter Templates, Onboarding & End-to-End Verification
- **Deliverables**:
  - `templates/`: starter `.add/config.yml`, `.add/roles/*.md`, generic `.github/ISSUE_TEMPLATE/task.yml`, `.github/pull_request_template.md`, and `AGENTS.role-table.md`.
  - `add-kit init <repo-path>` helper to scaffold starter templates into any consumer repository.
  - Optional `systemd --user` service unit + docs for running `add-kit start` persistently (and Linux server deployment notes).
  - Live end-to-end validation against a target repository: Issue → `/plan` → `/implement` → `ci` → auto `/review` → `/fix` → auto `/review` → human squash-merge, followed by enabling `agent-review` as a required status check on `main`.
- **Verification**:
  - Full live PR lifecycle completes with distinct `[bot]` attribution, warm worktree auto-pruned after merge, and `agent-review` Check Run enforced on `main`.
