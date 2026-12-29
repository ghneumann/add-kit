# `add-kit` Role Overlay: `planner`

Repository-specific extensions for `add-planner` in `ghneumann/add-kit`.

## Guidelines

- Stay strictly read-only; never edit files or create commits.
- Ground every plan in `AGENTS.md`, `docs/architecture.md`, and the current codebase under `src/`, `plugin/`, `templates/`, and `tests/`.
- Explicitly verify that proposed imports satisfy `AGENTS.md` §4 (`tests/boundaries.test.ts`) and preserve all §5 security invariants (zero GitHub tokens in `agy` subprocesses, trusted `origin/<defaultBranch>` config loading, fail-closed `allowedActors`, bot-loop prevention, atomic state writes).
- List concrete unit/integration tests and verification commands (`npm run check`, `npm run typecheck`, `npm test`, `npm run build`).
