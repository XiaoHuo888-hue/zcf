# Code-tool plugin architecture refactor

## Goal

Replace Claude Code / Codex branching in the core CLI flows with a conservative,
built-in adapter registry. Preserve current behavior, avoid command/adapter cycles,
and prove extensibility with a minimal Gemini CLI vertical slice.

## Constraints

- Base all work on the current `origin/main` state in this worktree.
- Do not merge into `main`, commit, or push.
- Do not restore the reverted external adapter loader, OpenCode implementation, or
  generic template engine.
- Keep `~/.ufomiao/zcf/config.toml` backward compatible.
- Preserve current Claude Code and Codex behavior and localization.

## Evidence reviewed

- PR #396 / commit `a46e504` and ADR 001 from the Phase 1 branch.
- Reverted commits `fd3a293` and `ccdafeb`, used only to identify failed boundaries.
- Current `origin/main` command, configuration, installer, scheduler, and tests.
- PR #396 review findings:
  - ADR must be English.
  - Backup paths must use cross-platform path helpers.
  - User-visible strings must use i18n.
  - Registry registration must be atomic and reject id/alias collisions.

## Conflict resolution

`git merge-tree` reports content conflicts only in:

- `src/commands/init.ts`
- `tests/unit/commands/init.test.ts`

All Phase 1 changes will be reapplied manually against current `main`; the old commit
will not be cherry-picked.

## Phases

### Phase 1: Registry and compatibility boundary

- [x] Define adapter metadata, capabilities, lifecycle contracts, and registry.
- [x] Register built-in adapters exactly once without hidden import side effects.
- [x] Centralize canonical ids, aliases, banners, paths, and skills-agent mappings.
- [x] Add atomic registration and collision tests.
- [x] Route existing entry points through registry without changing behavior.

### Phase 2: Lifecycle ownership

- [x] Move Claude-specific init/update/uninstall orchestration behind its adapter.
- [x] Keep reusable low-level utilities below adapters.
- [x] Route init, update, uninstall, configuration switching, installer access, and
      tool update scheduling through capabilities rather than tool-name branches.
- [x] Prevent adapter -> command -> adapter dependencies.

### Phase 3: Domain data

- [x] Define a provider profile model independent of Claude JSON and Codex TOML.
- [x] Add explicit per-adapter serialization/deserialization boundaries.
- [x] Preserve existing provider configuration and switching behavior.

### Phase 4: Skills and templates

- [x] Make template roots and skills CLI agent ids adapter metadata.
- [x] Keep the existing `npx skills` installation path from current `main`.
- [x] Remove duplicated command/skill mapping constants.

### Phase 5: Third-tool proof

- [x] Add a minimal Gemini adapter and templates supported by the shared lifecycle.
- [x] Verify registration, alias resolution, detection, init/update/uninstall,
      configuration capability handling, and skills/template routing.
- [x] Confirm no Gemini-specific branches are added outside its adapter/registration.

## Validation

- [x] Registry and adapter unit tests.
- [x] Command-level regression tests for each migrated lifecycle.
- [x] Provider serialization tests.
- [x] Gemini vertical integration test.
- [x] `pnpm typecheck`.
- [x] Relevant Vitest suites, then complete test run.
- [x] `pnpm build`.
- [x] CLI smoke tests from built output.

## Current status

All phases are implemented in the isolated worktree. Final validation:

- `pnpm lint`
- `pnpm typecheck`
- `npm_config_cache=/tmp/zcf-npm-cache pnpm test:run` (2501/2501 tests)
- `pnpm build`
- built CLI version/help/init-help/update-help smoke tests

The temporary npm cache override avoids an unrelated root-owned `~/.npm` cache.
No merge into `main` was performed.

## Test-environment safety follow-up

The test audit found four classes of user-level paths:

- Claude Code, Codex, Gemini, and ZCF configuration paths derived from `homedir()`.
- CLI subprocesses that inherit the parent environment.
- npm pack/build subprocesses and mocked global npm installation commands.
- mocked Homebrew detection/update commands plus Homebrew cache/temp paths.

Vitest now creates a temporary virtual home before worker modules load and explicitly
sets `HOME`, `USERPROFILE`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, XDG directories, npm
prefix/cache/userconfig, and Homebrew cache/temp variables. The integration regression
test verifies every built-in adapter path and package-manager directory is contained
inside that temporary home. The original Codex workflow test now reports backups under
the temporary directory instead of the real `~/.codex`.
