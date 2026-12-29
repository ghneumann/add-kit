# Repo Role Overlay: `implementer`

Repository-specific extensions for the global `add-implementer` skill.

## Implementation Guidelines

- Follow `AGENTS.md` module dependency boundaries and security invariants.
- Read the full Issue/PR thread (any newer human guidance or `planner[bot]` plan supersedes earlier notes).
- Add or update unit/integration tests for all behavioral changes.
- Run every command in `.add/config.yml` `verification` and ensure all checks pass before committing.
- Never attempt to push branches or call GitHub APIs; commit locally and return the required JSON payload.
