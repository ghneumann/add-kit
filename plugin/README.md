# ADD Kit Plugin

Global Antigravity plugin providing the 5 base role skills for Agent-Driven Development (ADD) workflows:

| Skill | Role | Surface |
| :--- | :--- | :--- |
| `add-architect` | `architect` | Interactive (Antigravity App) |
| `add-pairing` | `pairing` | Interactive (Antigravity App) |
| `add-planner` | `planner` | Dispatched (`/plan`, read-only) |
| `add-implementer` | `implementer` | Dispatched (`/implement`, `/fix`, auto-fix) |
| `add-reviewer` | `reviewer` | Dispatched (`/review`, fresh read-only) |

## 2-Layer Customization Model

1. **Global base skills (this plugin)** — Shared procedures installed once at `~/.gemini/config/plugins/add-kit/`.
2. **Per-repository overlay** — Every skill begins by reading `AGENTS.md`, `.add/config.yml`, and `.add/roles/<role>.md` (when present) from the target repository. A repository may completely replace any role by adding `.agents/skills/add-<role>/SKILL.md`.

## Installation & Validation

```bash
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/plugin" ~/.gemini/config/plugins/add-kit
agy plugin validate --strict plugin
```
