# `add-kit` Architecture Specification

Authoritative design specification for **`add-kit`**, a reusable Agent-Driven Development (ADD) toolkit built around explicit GitHub-driven orchestration, distinct per-role GitHub Apps, and local execution via the Antigravity CLI (`agy`).

---

## 1. Core Principles

1. **GitHub is the durable state machine and audit log.** Issues, Pull Requests, comments, and Check Runs hold workflow state. Chat sessions are short-lived and disposable—closing a chat never loses project context.
2. **Deterministic routing, bounded LLM reasoning.** A lightweight TypeScript dispatcher daemon handles polling, allowlists, deduplication, locks, `git worktree` isolation, and GitHub Check Runs. LLMs only plan, implement, and review inside bounded headless sessions.
3. **Distinct GitHub Apps per dispatched role.** Separate Apps (`planner`, `implementer`, `reviewer`) provide clear `[bot]` attribution, enforce mechanical least-privilege permissions, and prevent self-review deadlocks (`reviewer[bot]` submits formal `APPROVE` / `REQUEST_CHANGES` reviews and Check Runs on `implementer[bot]` or human PRs).
4. **Local Pro-plan execution (zero API keys).** Agents run via the **Antigravity CLI (`agy`)** authenticated against a **Google AI Pro** subscription on the local machine—no Gemini API keys required—while remaining portable to a Linux server later.
5. **Multi-repository from day one.** One local daemon and one set of 3 GitHub Apps serve any number of repositories, each customized through `.add/config.yml` and optional `.add/roles/*.md` overlays.
6. **Five explicit roles.** Every interaction maps cleanly to one of 5 named roles: **`architect`**, **`pairing`**, **`planner`**, **`implementer`**, and **`reviewer`**.

---

## 2. System Architecture & Repository Layout

```mermaid
flowchart TB
  subgraph Human["Human (Two Clear Interfaces)"]
    App["Antigravity App Project<br/>(Disposable chats: architect / pairing)"]
    GHUI["GitHub Issues & PRs<br/>(Slash commands & Final Merge)"]
  end

  subgraph GitHub["GitHub (Control Plane & Audit Log)"]
    Threads["Issues + PRs + Comments"]
    CI["GitHub Actions: ci<br/>(check, typecheck, test, build)"]
    Checks["Required Checks on main:<br/>ci + agent-review"]
  end

  subgraph Local["Local Machine (Later: Linux Server)"]
    Daemon["add-kit Dispatcher<br/>(Poll, allowedActors, locks, setup,<br/>git push & all GitHub App tokens)"]
    Plan["agy -p (planner)<br/>--mode plan · no GH_TOKEN<br/>(ephemeral worktree)"]
    Impl["agy -p (implementer)<br/>--mode auto --sandbox · no GH_TOKEN<br/>(warm worktree, local commits)"]
    Rev["agy -p (reviewer)<br/>--mode plan + --json-schema · no GH_TOKEN<br/>(fresh ephemeral worktree)"]
  end

  App -->|"ADRs / Issues /<br/>pairing Draft or Ready PR"| Threads
  GHUI -->|"/plan, /implement, /fix, /review, /cancel"| Threads
  Daemon <-->|"Poll events (no open ports)<br/>+ 👀/🚀/✅/❌ reactions"| Threads
  Daemon <-->|"Prompt / Markdown"| Plan
  Daemon <-->|"Prompt / local commits + JSON"| Impl
  Daemon <-->|"Prompt / strict JSON"| Rev
  Daemon -->|"Plan comment (planner[bot])"| Threads
  Daemon -->|"Push branch & PR (implementer[bot])"| Threads
  Daemon -->|"PR Review + agent-review Check Run<br/>(reviewer[bot])"| Checks
  Threads --> CI --> Checks
  Checks -->|"Green → Human squash-merges"| GHUI
```

### Target Directory Structure

```text
add-kit/
├── AGENTS.md                        # Repo guardrails + 5-row Role Directory
├── README.md                        # Overview & quickstart
├── package.json                     # Node 22, TypeScript ESM, Biome, Vitest
├── tsconfig.json
├── biome.json
├── vitest.config.ts
├── docs/
│   ├── architecture.md              # This authoritative specification
│   └── roadmap.md                   # Ordered implementation milestones (M0–M4)
├── src/                             # Dispatcher daemon & CLI
│   ├── cli.ts                       # `add-kit start | doctor | init`
│   ├── config/                      # Zod schemas & loaders (local YAML + .add/config.yml)
│   ├── commands/                    # Pure line-1 slash/@alias command parser
│   ├── state/                       # Atomic local state store, watermarks, locks, retries
│   ├── github/                      # 3-App Octokit auth, bot identity cache, API wrappers
│   ├── executor/                    # Executor interface, WorktreeExecutor, agy runner, JSON schemas
│   ├── roles/                       # Prompt assembly from event context + repo metadata
│   └── dispatcher/                  # Polling loop, auto-triggers, review/check publisher
├── plugin/                          # Global Antigravity Plugin (~/.gemini/config/plugins/add-kit/)
│   ├── plugin.json
│   └── skills/
│       ├── add-architect/SKILL.md
│       ├── add-pairing/SKILL.md
│       ├── add-planner/SKILL.md
│       ├── add-implementer/SKILL.md
│       └── add-reviewer/SKILL.md
└── templates/                       # Starter files copied into consumer repos
    ├── .add/
    │   ├── config.yml
    │   └── roles/
    │       ├── architect.md
    │       ├── pairing.md
    │       ├── planner.md
    │       ├── implementer.md
    │       └── reviewer.md
    ├── .github/
    │   ├── ISSUE_TEMPLATE/task.yml
    │   └── pull_request_template.md
    └── AGENTS.role-table.md
```

---

## 3. Roles & 2-Layer Customization Model

### Interactive Roles (Antigravity App — No GitHub App)

Configure **one Antigravity App Project per repository**, pointed at the repository's main checkout (e.g., `/path/to/repos/<project>`). Each project keeps isolated settings, permissions, sandbox rules, and automatic discovery of `AGENTS.md` and `.add/`.

| Role | Purpose | Key Rules |
| :--- | :--- | :--- |
| **`architect`** | Design discussions, updating architecture docs, authoring ADRs, and creating/grooming GitHub Issues. | Does **not** run background jobs or track PR execution in chat—once an Issue exists, close the chat and control execution from GitHub. |
| **`pairing`** | Interactive local implementation and UI/UX polish guided by live dev-server feedback on a local branch. | Work through a small focused list (roughly 3–6 items); stop and open a PR once done or when uncovering a cross-layer/domain change. When a cross-layer idea surfaces mid-pairing, file a structured GitHub Issue without editing unrelated code, ship the current PR cleanly, and dispatch `/implement` later. Use **Draft PRs** for human WIP, or Ready PRs when done. Include a **mandatory git commit trailer**: `Co-authored-by: Antigravity <antigravity@google.com>` (configurable per repo). |

### Dispatched Roles (GitHub Apps — Headless `agy -p`)

| Role | App Identity | `agy` Mode | Session Behavior | Responsibilities |
| :--- | :--- | :--- | :--- | :--- |
| **`planner`** | `<prefix>-planner[bot]` | `--mode plan` (read-only, no `GH_TOKEN`) | **Resumes** Issue's saved `conversation_id` on follow-up `/plan` (unless `--fresh`). | Reads the repo, `AGENTS.md`, ADRs, and full Issue thread; returns a structured Markdown plan. The **dispatcher** posts the comment as `planner[bot]`. Never modifies code. |
| **`implementer`** | `<prefix>-implementer[bot]` | `--mode auto --sandbox` (write in worktree, no `GH_TOKEN`) | **Resumes** PR's saved `conversation_id` on `/fix` (falls back to fresh if unavailable or `--fresh` passed). | Handles `/implement` on Issues, `/fix` on PRs (including human `pairing` PRs), and capped `autoFixOnCiFailure` (bot-authored PRs only). Reads the full Issue body + comment history (any `planner[bot]` plan and newer human notes supersede earlier context) with no rigid plan-marker gates. Edits, runs verification, commits locally (using the bot git author identity), and returns structured JSON (`{ prTitle, summary, blocked }`). The **dispatcher** pushes the branch and opens/updates the normal (non-draft) PR linking `Closes #N` as `implementer[bot]`. |
| **`reviewer`** | `<prefix>-reviewer[bot]` | `--mode plan` + `--json-schema` (read-only, no `GH_TOKEN`) | **Always fresh** (never resumes—avoids confirmation bias). | Audits PR diff, linked Issue, CI status, `AGENTS.md` invariants, ADRs, security rules, and tests. Emits strict JSON consumed by the **dispatcher** to deterministically publish **both** a formal GitHub PR Review (`APPROVE` or `REQUEST_CHANGES` + inline comments) **and** a Check Run (`agent-review`) bound to the PR head SHA as `reviewer[bot]`. |

### 2-Layer Customization Contract

Both interactive Antigravity App chats and headless `agy -p` dispatcher runs consume the same role definitions:

1. **Layer 1 — Global Antigravity Plugin (`plugin/`)**:
   - Installed/symlinked once at `~/.gemini/config/plugins/add-kit/` and validated with `agy plugin validate --strict plugin`.
   - Defines the 5 base skills (`add-architect`, `add-pairing`, `add-planner`, `add-implementer`, `add-reviewer`).
   - Every base `SKILL.md` mandates reading `AGENTS.md`, `.add/config.yml` (if present), and `.add/roles/<role>.md` (if present) before acting.
2. **Layer 2 — Per-Repo Overlay (inside each consumer repository)**:
   - `AGENTS.md` — Always-on project invariants plus a standard 5-row Role Directory pointing to `.add/roles/<role>.md` (tool-agnostic fallback for any client).
   - `.add/config.yml` — Models, timeouts, verification commands, CI/review check names, and co-author trailer.
   - `.add/roles/<role>.md` — Optional repo-specific extensions for any of the 5 roles (interactive *or* dispatched).
   - **Full-override escape hatch**: Because Antigravity prioritizes workspace `.agents/skills/` over global plugins, a repo can add `.agents/skills/add-<role>/SKILL.md` to completely replace a base role.

### Commit Provenance Rules

| Session Type | Git Commit Author | Trailer |
| :--- | :--- | :--- |
| Solo human edit | Human user | *(none)* |
| Interactive `pairing` | Human user | `Co-authored-by: Antigravity <antigravity@google.com>` (configurable) |
| Dispatched `implementer` | `<slug>[bot]` (`<bot-user-id>+<slug>[bot]@users.noreply.github.com`) | Optional `Triggered-by: @<actor>` |

---

## 4. GitHub Apps & Security Model

### GitHub App Setup & Repository Permissions

Create all 3 Apps once under your GitHub account with **Webhooks disabled** (unchecked `Active`), **Callback URL blank**, and **Only on this account**. Install them only on opted-in repositories.

| Repository Permission | `planner` | `implementer` | `reviewer` | Rationale |
| :--- | :---: | :---: | :---: | :--- |
| **Actions** | No access | Read-only | Read-only | Read failing CI logs for `/fix`, auto-fix, and review context |
| **Checks** | No access | Read-only | **Read and write** | `reviewer` publishes the `agent-review` Check Run on the head SHA |
| **Contents** | Read-only | **Read and write** | Read-only | Mechanically blocks `planner` and `reviewer` from ever pushing code |
| **Issues** | **Read and write** | **Read and write** | **Read and write** | Comments, labels, and 👀/🚀/✅/❌ reactions on Issues & PR comment threads |
| **Pull requests** | Read-only | **Read and write** | **Read and write** | `implementer` opens/updates PRs; `reviewer` submits formal Reviews + inline comments |
| **Workflows** | No access | **No access** | No access | Prevents `implementer` from altering `.github/workflows/ci.yml` |

`Metadata: Read-only` is enabled automatically. Leave Organization and Account permissions at **No access**.

### Bot Git Identity

For every commit created by `implementer[bot]`:
- `user.name = "<slug>[bot]"`
- `user.email = "<bot-user-id>+<slug>[bot]@users.noreply.github.com"`
- `<bot-user-id>` is the numeric **user** ID from `GET /users/<slug>[bot]` (not the GitHub App ID). Resolve once via Octokit and cache in local state.

### Security Invariants

- **Zero GitHub credentials in `agy` subprocesses.** Installation tokens and `GH_TOKEN` remain strictly inside the dispatcher process. No `agy` invocation ever receives GitHub credentials; the dispatcher performs all `git push`, PR creation/updates, comments, formal Reviews, and Check Runs after the agent finishes.
- **Trusted config ref (`origin/<defaultBranch>`).** Always load `.add/config.yml` and `.add/roles/*.md` from the repository's default branch (`origin/<defaultBranch>`), never from an unmerged PR branch, so a PR cannot tamper with `setup`, `verification`, or `requiredReviewCheckName`.
- **No self-hosted GitHub Actions runners on public repos.** Public repos combined with self-hosted runners expose the host to untrusted fork/PR execution. Polling from the local daemon avoids inbound exposure entirely.
- **Local allowlist (`allowedActors`).** Stored strictly outside git (in `~/.config/add-kit/config.yaml`). Comments from any non-allowlisted author are silently ignored.
- **No bot-to-bot trigger loops.** Ignore all comments authored by bots (`user.type === "Bot"` or login ending in `[bot]`).
- **Watermark & deduplication.** Persist processed `comment_id`s and per-repo watermarks locally so restarts never replay old commands.
- **Private key hygiene.** Never commit `.pem` files or log private keys / installation tokens. Fail fast or warn if any `.pem` file has group/world permissions (expected `0600` inside a `0700` directory).
- **Human merge authority.** Bots never push directly to `main` and never merge PRs.
- **Branch protection / ruleset on `main`.** Require Pull Requests, require status checks **`ci`** and **`agent-review`** (strict up-to-date), and require linear history (squash merge). Reserve **Draft PRs** strictly for human WIP (`pairing`); `implementer[bot]` opens normal PRs directly because required checks guard merges.

---

## 5. Command Grammar, Reactions & Auto-Triggers

### Strict Line-1 Command Parsing

Commands are only recognized at the **start of line 1** (ignoring leading horizontal whitespace; never matched mid-paragraph, inside fenced code blocks, or inside `>` blockquotes).

| Context | Command | Target Role | Behavior |
| :--- | :--- | :--- | :--- |
| Issue | `/plan [--fresh] [notes]` | `planner` | Posts/updates plan comment. Resumes saved Issue conversation unless `--fresh`. |
| Issue | `/implement [notes]` | `implementer` | Creates worktree + branch from latest `main`, implements Issue from full thread, runs verification, opens normal PR (`Closes #N`). |
| PR | `/fix [--fresh] [notes]` | `implementer` | Reads failing CI logs, review comments, and notes; pushes fixes to PR branch. Resumes saved PR conversation unless `--fresh`. Works on `pairing` PRs too. |
| PR | `/review [focus]` | `reviewer` | Fresh read-only audit of PR diff + CI. Publishes formal PR Review + `agent-review` Check Run. |
| Issue / PR | `/cancel` | Dispatcher | Kills active local job for that target (`SIGTERM`, then `SIGKILL` after grace period). |

**Optional line-1 `@<app-slug>` aliases** (with or without `[bot]` suffix) map to the same commands:
- `@<planner-slug> [--fresh] [notes]` → `/plan`
- `@<implementer-slug> [--fresh] [notes]` → `/implement` (on Issue) or `/fix` (on PR)
- `@<reviewer-slug> [focus]` → `/review`

### Reaction Lifecycle

When a valid command from an allowlisted actor is accepted, the dispatcher manages reactions on that comment:
1. 👀 — Queued / accepted
2. 🚀 — Actively executing
3. ✅ — Completed successfully
4. ❌ — Failed, timed out, or cancelled (with concise diagnostic comment when appropriate)

### Polling & First-Boot Watermark

- Poll `GET /repos/{owner}/{repo}/issues/comments?since=<watermark>&sort=updated&direction=asc` once per repo per interval; this endpoint covers both Issue comments and PR top-level comments in a single request.
- **First boot**: When no watermark exists for a repo in local state, initialize `watermark = now` (ISO 8601) without executing historical comments.
- Commands are parsed from Issue and PR top-level comments only. When executing `/fix`, the dispatcher additionally fetches PR inline review comments (`pulls.listReviewComments`) and submitted review bodies (`pulls.listReviews`) to include in `implementer`'s prompt.

### Branch Naming & `/implement` Edge Cases

- **Branch naming**: `/implement` creates branch `add/issue-<N>` from the latest `origin/<defaultBranch>`.
- **Existing open PR**: If an open PR already exists for Issue `#N` (head branch `add/issue-<N>` or previously tracked in state), `/implement` refuses to start a duplicate run and posts a concise comment linking the existing PR and pointing to `/fix`.
- **Zero commits or blocked**: Before pushing, the dispatcher checks `git rev-list <base>..HEAD --count`. If `0` new commits were created (or `implementer` returned `blocked: true`), the dispatcher skips `git push` and PR creation and posts `implementer`'s `summary` as a comment on the Issue or PR instead.

### Optional Per-Repo Auto-Triggers

Optional defaults for `autoReviewOnCiGreen`, `autoFixOnCiFailure`, and `maxAutoFixAttempts` may be set in `.add/config.yml` (defaulting to `false`, `false`, and `2`), and are **overridden locally** by `~/.config/add-kit/config.yaml`.

- **`autoReviewOnCiGreen`** (`boolean`, default `false`):
  - Watches open, **non-draft** PRs.
  - When `ciCheckName` (e.g., `ci`) concludes `success` on the current head SHA and no `requiredReviewCheckName` (e.g., `agent-review`) Check Run exists for that SHA yet (and no review is running), automatically dispatches `reviewer`.
  - Draft PRs are skipped until marked Ready or explicitly invoked via `/review`.
- **`autoFixOnCiFailure`** (`boolean`, default `false`) & **`maxAutoFixAttempts`** (`number`, default `2`):
  - Applies strictly to open PRs **authored by `<implementer-slug>[bot]`** (never silently pushes to human `pairing` PRs).
  - When `ciCheckName` fails on the current head SHA, `autoFixAttempts < maxAutoFixAttempts`, and no job is locked on that PR, dispatches `implementer` with failing CI logs.
  - Counter resets when a human posts `/fix` **or** when the PR head SHA differs from `lastBotPushedSha` (indicating a human push).
  - When the cap is reached, `implementer[bot]` posts one concise diagnostic comment and stops until human intervention.

---

## 6. Antigravity CLI (`agy`) Execution Contract

Verified against `agy` `1.6.4` authenticated with a Google AI Pro account:

### Relevant Flags

| Flag | Purpose in `add-kit` |
| :--- | :--- |
| `-p`, `--print` | Non-interactive headless prompt execution |
| `--output-format json` | Returns structured JSON with `conversation_id`, `status`, `response`, timing, and token usage |
| `--conversation <id>` (aliases `-r`, `--resume`) | Resumes saved conversation for `implementer` (`/fix`) and `planner` (follow-up `/plan`) |
| `--mode plan --sandbox --settings '{"permissions":{"allow":["command(*)"]}}'` | Read-only mode for headless `planner` and `reviewer` runs, allowing sandboxed inspection commands (`git status/diff/log`, `grep`, etc.) without auto-denying them |
| `--mode auto --sandbox --settings '{"permissions":{"allow":["command(*)"]}}'` | Autonomous execution with OS-level terminal sandbox (`nsjail` on Linux) for `implementer`, allowing sandboxed commands without headless permission-prompt denials |
| `--json-schema <path>` | Enforces strict structured JSON output for `reviewer` |
| `--print-timeout <duration>` | Built-in per-job timeout guard (e.g., `20m`) |
| `--project <name-or-id>` | Optional per-repo binding from local `repos[].antigravityProject` so dispatched runs group under that Antigravity Project and inherit project settings; `agy` automatically includes the sibling worktree `cwd` without `--add-dir`, and `add-kit` prepends an explicit worktree-isolation directive since the Project's root may also appear in Active Workspaces |
| `--model <id>` | Selects model per role |
| `--effort <level>` | Optional reasoning effort (`none\|low\|medium\|high\|xhigh\|max`) |
| `agy plugin validate --strict <dir>` | Validates `plugin/` manifest and skills |

### JSON Output Shape

```json
{
  "conversation_id": "00000000-0000-0000-0000-000000000000",
  "status": "SUCCESS",
  "response": "...",
  "duration_seconds": 5.55,
  "num_turns": 1,
  "usage": {
    "input_tokens": 27180,
    "output_tokens": 89,
    "thinking_tokens": 48,
    "cache_read_tokens": 22646,
    "total_tokens": 27269
  }
}
```

### Supported Google AI Pro Model IDs

- `gemini-4-neon-low`, `gemini-4-neon-medium`, `gemini-4-neon-high`, `gemini-4-neon-xhigh`
- `gemini-4-carbon-low`, `gemini-4-carbon-medium`, `gemini-4-carbon-high`
- `gemini-4-hydrogen-low`, `gemini-4-hydrogen-medium`, `gemini-4-hydrogen-high`, `gemini-4-hydrogen-xhigh`
- `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator`
- `claude-opus-5-5-low`, `claude-opus-5-5-medium`, `claude-opus-5-5-high`
- `claude-sonnet-5-5-low`, `claude-sonnet-5-5-medium`, `claude-sonnet-5-5-high`

### Implementer Structured Output Schema (`--json-schema`)

The `implementer` role emits strict JSON matching this contract (stored as `src/executor/schemas/implementer-output.json`):

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["prTitle", "summary", "blocked"],
  "properties": {
    "prTitle": {
      "type": "string",
      "description": "Concise Conventional Commit style PR title."
    },
    "summary": {
      "type": "string",
      "description": "Markdown PR body or diagnostic explanation when blocked / no commits made."
    },
    "blocked": {
      "type": "boolean",
      "description": "True if implementation could not proceed cleanly and requires human input."
    }
  }
}
```

After `implementer` exits successfully, the dispatcher checks `git rev-list <base>..HEAD --count`:
- If `count === 0` or `blocked === true`: skip `git push` and PR creation; post `summary` as a comment on the Issue or PR.
- If `count > 0` and `blocked === false`: push the branch with the `implementer[bot]` token, record `lastBotPushedSha`, and open a normal PR (`Closes #N`) or update the existing PR.

### Reviewer Structured Output Schema (`--json-schema`)

The `reviewer` role emits strict JSON matching this contract (stored as `src/executor/schemas/reviewer-output.json`):

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["verdict", "summary", "checkSummary", "inlineComments"],
  "properties": {
    "verdict": {
      "type": "string",
      "enum": ["APPROVE", "REQUEST_CHANGES"]
    },
    "summary": {
      "type": "string",
      "description": "Concise markdown review summary (checklist status, blocking findings, non-blocking notes)."
    },
    "checkSummary": {
      "type": "string",
      "description": "One-line summary for the GitHub agent-review Check Run."
    },
    "inlineComments": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["path", "line", "body"],
        "properties": {
          "path": { "type": "string" },
          "line": { "type": "integer", "minimum": 1 },
          "side": { "type": "string", "enum": ["LEFT", "RIGHT"], "default": "RIGHT" },
          "body": { "type": "string" }
        }
      }
    }
  }
}
```

**Deterministic publishing contract (with HTTP `422` fallback):**
1. Submit a formal PR Review via `pulls.createReview` on the exact `commit_id` (head SHA) with `event: verdict`, `body: summary`, and `comments: inlineComments`.
2. If GitHub rejects inline comments with HTTP `422` (e.g., a line outside the diff hunk), retry `pulls.createReview` **without** inline comments, appending any dropped findings into the review `body` under a formatted fallback section so no finding is lost.
3. Publish Check Run `agent-review` on the exact head SHA:
   - `APPROVE` → `status: "completed"`, `conclusion: "success"`
   - `REQUEST_CHANGES` → `status: "completed"`, `conclusion: "action_required"` (or `"failure"` if CI/blocking invariant violation)
   - `output: { title, summary: checkSummary }`

---

## 7. Workspace Isolation, Pluggable `Executor` & Local State

### Pluggable `Executor` Interface

Define a clean interface in `src/executor/types.ts`:
- `prepareWorkspace(job)` → returns workspace path & metadata
- `runAgent(job, workspace, signal)` → runs `agy -p`, returns parsed JSON result + `conversation_id`
- `cleanupWorkspace(workspace, policy)` → removes ephemeral worktrees or prunes closed-PR worktrees

- **Default (`WorktreeExecutor`)**: Uses sibling `git worktree` checkouts + `agy --sandbox` (`nsjail`). Fast startup while reusing local caches and host keyring Pro-plan OAuth.
- **Future extension (`ContainerExecutor`)**: Can be added later for heterogeneous OS toolchains, hardcoded-port isolation, or multi-user servers without modifying dispatcher logic.

### Worktree Lifecycle & Setup

- Each repo's `worktreesDir` MUST be a sibling directory outside the main checkout used by the repo's Antigravity App Project.
- **`planner` & `reviewer`**: Ephemeral detached read-only worktrees pinned to the target SHA, removed immediately after the job completes.
- **`implementer` (`/implement` / `/fix`)**: One persistent worktree per open PR (keeps dependency and build caches warm for fast `/fix` turns). When a new `implementer` worktree is created, `WorktreeExecutor` runs the repo's configured `setup` commands (e.g., `["npm ci"]`) **once outside the sandbox** before launching `agy --sandbox` (which may restrict network access). When the poller sees the PR is merged or closed, it automatically runs `git worktree remove` and prunes the entry from local state.

### Concurrency, Locking & Cancellation

- Global semaphore bounded by `maxConcurrentJobs` (default `2`) to protect local CPU/RAM and Google AI Pro quota windows.
- Strict per-target mutex keyed by `<owner>/<repo>#<number>` so two jobs never collide on the same Issue or PR.
- `/cancel` triggers an `AbortController` that sends `SIGTERM` to the `agy` subprocess group, escalating to `SIGKILL` after a grace timeout, then updates the comment reaction to ❌.

### Atomic Local State Store

Persist dispatcher state atomically (write temp file → `rename`) at **`~/.local/state/add-kit/state.json`**:
- Per-repo comment watermark timestamp (initialized to `now` on first boot) + bounded set of processed `comment_id`s
- `repo#issue -> plannerConversationId`
- `repo#pr -> implementerConversationId`
- `repo#pr -> worktreePath` and branch name
- `repo#pr -> lastBotPushedSha` (used to detect human pushes)
- `repo#pr -> { sha, attempts }` for `autoFixOnCiFailure`
- `repo#pr -> lastReviewedSha` for `autoReviewOnCiGreen`
- Cached GitHub App bot user IDs (`slug -> botUserId`) and installation IDs (`appSlug:repoSlug -> installationId`)

---

## 8. Configuration Schemas

### Local Dispatcher Config (`~/.config/add-kit/config.yaml`)

Holds secret key paths and machine-specific settings (never committed to git):

```yaml
pollIntervalSeconds: 15
maxConcurrentJobs: 2
statePath: "~/.local/state/add-kit/state.json"
agyBinary: "~/.local/bin/agy"
allowedActors:
  - "<your-github-username>"

apps:
  planner:
    appId: 1234567
    slug: "<prefix>-planner"
    privateKeyPath: "~/.config/add-kit/keys/planner.pem"
  implementer:
    appId: 1234568
    slug: "<prefix>-implementer"
    privateKeyPath: "~/.config/add-kit/keys/implementer.pem"
  reviewer:
    appId: 1234569
    slug: "<prefix>-reviewer"
    privateKeyPath: "~/.config/add-kit/keys/reviewer.pem"

repos:
  - slug: "<owner>/<repo>"
    localPath: "/path/to/repos/<repo>"
    worktreesDir: "/path/to/worktrees/<repo>"
    # Optional: bind dispatched runs to an Antigravity Project (or a dedicated
    # dispatcher Project rooted at worktreesDir if hard separation from localPath is preferred)
    antigravityProject: "<project-name-or-id>"
    autoReviewOnCiGreen: true
    autoFixOnCiFailure: true
    maxAutoFixAttempts: 2
```

Onboarding another project requires only installing the 3 GitHub Apps on that repo and appending an entry under `repos:`.

### Per-Repo Config (`.add/config.yml`)

Checked into each consumer repository (zero secrets). The dispatcher always loads this file from `origin/<defaultBranch>`, never from an unmerged PR branch:

```yaml
models:
  planner: "gemini-4-neon-high"
  implementer: "gemini-pro-orchestrator-neon"
  reviewer: "gemini-4-neon-high"

timeouts:
  planner: "10m"
  implementer: "25m"
  reviewer: "10m"

setup:
  - "npm ci"

verification:
  - "npm run check"
  - "npm run typecheck"
  - "npm test"
  - "npm run build"

ciCheckName: "ci"
requiredReviewCheckName: "agent-review"
coAuthorTrailer: "Co-authored-by: Antigravity <antigravity@google.com>"

# Optional repo defaults (overridden locally by ~/.config/add-kit/config.yaml)
autoReviewOnCiGreen: false
autoFixOnCiFailure: false
maxAutoFixAttempts: 2
```
