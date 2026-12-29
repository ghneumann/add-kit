# `add-kit`

Reusable toolkit for **Agent-Driven Development (ADD)**: a GitHub-driven multi-agent workflow powered by **3 distinct GitHub Apps**, a lightweight **multi-repo polling dispatcher**, and the **Antigravity CLI (`agy`)** running on a **Google AI Pro** subscription without API keys.

## Components

1. **Dispatcher Daemon (`src/`)** — Polls configured GitHub repositories for explicit line-1 commands (`/plan`, `/implement`, `/fix`, `/review`, `/cancel`), enforces a local `allowedActors` allowlist, isolates execution in sibling `git worktree` checkouts, invokes `agy -p` with session resume and `--sandbox`, and publishes formal PR Reviews alongside an `agent-review` Check Run.
2. **Global Antigravity Plugin (`plugin/`)** — Shared base skills for all 5 roles across both interactive Antigravity App chats and headless `agy -p` runs.
3. **Starter Templates (`templates/`)** — Drop-in `.add/config.yml`, `.add/roles/*.md`, generic Issue/PR templates, and an `AGENTS.md` role-table snippet for onboarding repositories.

## Roles

| Role | Surface | Identity | Purpose |
| :--- | :--- | :--- | :--- |
| **`architect`** | Interactive (Antigravity App) | Human | Design discussions, architecture specs, ADRs, and Issue creation/grooming |
| **`pairing`** | Interactive (Antigravity App) | Human + `Co-authored-by:` | Live local implementation and UI/UX polish |
| **`planner`** | Dispatched (`/plan`) | `<prefix>-planner[bot]` | Read-only Issue analysis and implementation plan comments |
| **`implementer`** | Dispatched (`/implement`, `/fix`) | `<prefix>-implementer[bot]` | Worktree execution, verification, PRs, and fixes |
| **`reviewer`** | Dispatched (`/review`) | `<prefix>-reviewer[bot]` | Fresh read-only PR audit, formal Review, and `agent-review` Check Run |

## Prerequisites

- **Node.js 22+**
- **Antigravity CLI (`agy`)** installed and signed in with a Google AI Pro account
- **3 GitHub Apps** created under your account (`planner`, `implementer`, `reviewer`) with webhooks disabled and private keys stored outside version control (see [`docs/architecture.md`](./docs/architecture.md))

## Installing the Global Antigravity Plugin

Symlink `plugin/` into your global Antigravity plugins directory and validate the manifest strictly:

```bash
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/plugin" ~/.gemini/config/plugins/add-kit
agy plugin validate --strict plugin
```

Open a fresh Antigravity App chat to confirm all 5 base role skills (`add-architect`, `add-pairing`, `add-planner`, `add-implementer`, `add-reviewer`) are discovered.

## Documentation

- [`AGENTS.md`](./AGENTS.md) — Guardrails, module boundaries, security invariants, and role directory.
- [`docs/architecture.md`](./docs/architecture.md) — Complete specification: architecture, roles, GitHub App permissions, command grammar, `agy` contract, and configuration schemas.
- [`docs/roadmap.md`](./docs/roadmap.md) — Ordered implementation milestones (`M0`–`M4`).

## Status

- **Milestone 0** — Repository scaffold & CI (`main`).
- **Milestone 1** — Global Antigravity plugin & 5 base role skills (`main`).
- **Milestone 2** — Dispatcher core (`config`, `commands`, `state`, `github`, `add-kit doctor`).
- Next: **Milestone 3** — Execution engine & polling loop (`roles`, `executor`, `dispatcher`).
