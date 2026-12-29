# Repo Role Overlay: `reviewer`

Repository-specific extensions for the global `add-reviewer` skill.

## Review Checklist

- Verify adherence to `AGENTS.md` module boundaries, security invariants, and project architecture.
- Check edge cases, error handling, and test coverage for new or modified behavior.
- Confirm CI status and that no secrets, credentials, or unintended files were introduced.
- Keep inline comments actionable and anchored to lines present in the PR diff; return strict JSON matching `reviewer-output.json`.
