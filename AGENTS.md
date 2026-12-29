# AGENTS.md

Mandatory guardrails for all agents and human contributors working on **`add-kit`**. Read this file before planning, editing, or reviewing code.

## 1. Authoritative Sources

1. [`docs/architecture.md`](./docs/architecture.md) — Complete ADD specification, `agy` CLI contract, GitHub App permissions, command grammar, and configuration schemas.
2. [`docs/roadmap.md`](./docs/roadmap.md) — Ordered implementation milestones (`M0`–`M4`) and verification gates.

Do not contradict `docs/architecture.md` without recording the decision with human approval.

## 2. Tech Stack & Tooling

- **Runtime**: Node.js 22+ (ESM TypeScript, strict mode)
- **Key dependencies**: `zod`, `@octokit/app`, `@octokit/rest`, `yaml`
- **Lint & format**: Biome (`biome.json`)
- **Tests**: Vitest
- **Plugin validation**: `agy plugin validate --strict plugin`

## 3. Standard Commands

*(Available once Milestone 0 is scaffolded.)*

```bash
npm run check                          # Biome lint + format check
npm run typecheck                      # TypeScript tsc --noEmit
npm test                               # Vitest unit & integration tests
npm run build                          # Production build to dist/
agy plugin validate --strict plugin    # Validate global Antigravity plugin
```

## 4. Module Dependency Boundaries

Keep `src/` strictly acyclic:

| Layer | Allowed Imports | Forbidden Imports |
| :--- | :--- | :--- |
| `src/config` | `zod`, `yaml`, `node:fs/promises`, `node:path`, `node:os` | `@octokit/*`, `node:child_process`, `src/github`, `src/executor`, `src/dispatcher` |
| `src/commands` | *(pure TypeScript only)* | Node I/O, `@octokit/*`, `node:child_process`, sibling runtime layers |
| `src/state` | `zod`, `node:fs/promises`, `node:path`, `node:crypto` | `@octokit/*`, `node:child_process`, `src/github`, `src/executor`, `src/dispatcher` |
| `src/roles` | `src/config`, `src/commands` | `@octokit/*`, `node:child_process`, `src/dispatcher` |
| `src/github` | `@octokit/app`, `@octokit/rest`, `src/config`, `node:fs/promises` | `node:child_process`, `src/executor`, `src/dispatcher` |
| `src/executor` | `zod`, `node:child_process`, `node:fs/promises`, `node:path`, `src/config`, `src/roles` | `@octokit/*`, `src/github`, `src/dispatcher` |
| `src/dispatcher` | All layers above | — |
| `src/cli.ts` | All layers above | — |

## 5. Security Invariants

- **Never read, print, commit, or log `.pem` private key contents or GitHub installation tokens.**
- **No GitHub tokens in agent subprocesses**: Never pass `GH_TOKEN` or installation tokens to `agy`; all `git push`, PR creation/updates, comments, reviews, and Check Runs happen inside the dispatcher.
- **Trusted config ref**: Always read `.add/config.yml` and `.add/roles/*.md` from `origin/<defaultBranch>`, never from an unmerged PR head branch.
- **Fail closed on actor authorization**: Ignore any command from a user not in `allowedActors` (loaded strictly from local config outside git).
- **Prevent bot loops**: Ignore all comments authored by bots (`user.type === "Bot"` or login ending in `[bot]`).
- **Verify key file permissions**: Check that `.pem` files are not group/world readable (`mode & 0o077 === 0`) when running `start` or `doctor`.
- **Atomic state writes**: Write local state to a temporary file and `rename` atomically into place.
- **No direct pushes to `main`**: Work on feature branches and merge via PR with green CI.

## 6. Role Directory

When starting an interactive or dispatched session, read the matching role overlay under `.add/roles/` if present (in addition to this file and `.add/config.yml`):

| Role | Surface | Project Extension | Purpose |
| :--- | :--- | :--- | :--- |
| `architect` | Interactive (Antigravity App) | `.add/roles/architect.md` | Design specs, ADRs, Issue creation/grooming |
| `pairing` | Interactive (Antigravity App) | `.add/roles/pairing.md` | Live local implementation (`Co-authored-by:` required) |
| `planner` | Dispatched (`/plan`) | `.add/roles/planner.md` | Read-only Issue planning comments |
| `implementer` | Dispatched (`/implement`, `/fix`) | `.add/roles/implementer.md` | Worktree execution, tests, PRs & fixes |
| `reviewer` | Dispatched (`/review`) | `.add/roles/reviewer.md` | Fresh read-only PR Review + `agent-review` Check Run |
