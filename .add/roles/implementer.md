# `add-kit` Role Overlay: `implementer`

Repository-specific extensions for `add-implementer` in `ghneumann/add-kit`.

## Guidelines

- Strictly obey `AGENTS.md` §4 module dependency boundaries (`tests/boundaries.test.ts`) and §5 security invariants.
- Keep ESM `.js` import extensions on all relative TypeScript imports (`NodeNext` / ESM build) and satisfy Biome (`npm run check`) and strict `tsc` (`npm run typecheck`).
- Add or update Vitest unit/integration tests for every behavioral change and edge case.
- Run `npm run check`, `npm run typecheck`, `npm test`, and `npm run build` before committing. If `plugin/` was modified, also validate with `agy plugin validate --strict plugin`.
- Never attempt to push branches or call GitHub APIs; commit locally and return the strict JSON matching `implementer-output.json`.
