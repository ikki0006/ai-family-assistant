# Repository instructions

- Architecture decisions live in `docs/adr/`. Read the relevant ADR before changing a layer boundary.
- Use pnpm. Do not create npm or Yarn lockfiles.
- Use `src/presentation/router` for HTTP handlers.
- Application code must not depend on framework, runtime, or AI SDK types. DB access belongs in repositories. Recurrence rules live in domain/reminders (ADR-0015); see ADR-0005 for the planned inferred database types.
- Put layer-independent shared definitions in `src/core`. Core must not depend on other layers or external packages. Future domain code may depend on core; application may depend on domain and core.
- Wire concrete implementations in `src/bootstrap` using explicit dependency injection.
- Implement small vertical slices. The current slice is seven-day conversation memory with Agents Sessions, contextual Gemini replies through AI Gateway, and scheduled garbage reminders for one allowed family group. All inference must use the budget-controlled AI Gateway. D1 stores deduplication IDs and collection configuration; never commit household schedule data or addresses. Conversation models live in application/conversation; default prompts live in application/prompts. Sessions and runtime dependencies remain in adapters/bootstrap. Background memory organization and D1 long-term facts follow ADR-0019. Keep answers independent of compaction; memory facts require user-message provenance.
- Use `pnpm check` for read-only checks and `pnpm fix` for explicit fixes.
- Before delivering executable changes, run `pnpm verify` when dependencies are available and report any unavailable checks.
- Keep real conversations, credentials, Terraform state, and local environment files out of Git.

## Self-review for Codex and improvement generation

- In local Codex sessions, review the actual diff before delivery without waiting for a separate request. Include staged changes and relevant new files. Preserve unrelated edits. Compare behavior to the request, callers and tests. Fix concrete findings, rerun affected checks and review the resulting changes.
- For LLM changes, inspect explicit and inferred requests, Decisions routing, thread isolation, recipient confidence thresholds, family handoff within the same group, independent LINE confirmation for deletion or overwrite, unsend before commit, target versions, user-message provenance and LINE/MCP identity boundaries (ADR-0031 through 0035). Keep personal balances and execution approval out of model tools. Check malformed outputs, timeouts and Gateway budgets.
- Use synthetic regression cases with observable outcomes. Distinguish mocked checks from actual model evaluations. Report findings fixed, remaining issues and checks run. Local review uses the current session without triggering Actions or extra API calls. Actions uses the bounded loop in docs/improvements.md.
