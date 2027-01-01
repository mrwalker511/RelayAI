# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- Dependabot: minor and patch updates now arrive as one weekly pull request; major updates stay separate
- README: rewritten with a shorter structure, a step-by-step quickstart, clearer benchmark context, and a known limitations section
- `pnpm run bench` now fails on an uninitialized workspace, an invalid config, or an empty corpus instead of printing numbers; counts every tracked source file (previously capped at 500 paths); and reports the commit and context mode. CI runs it as a smoke test.
- `docs/BENCHMARKS.md`: complete reproduction steps and additional caveats about what the figures do not show.

### Added
- `pnpm run bench:local`: compares models on your `llama-server`, with thinking on and off, by planted bugs found and time taken
- `LLAMA_THINKING` (`on` or `off`) controls thinking for the `llama.cpp` provider
- `pnpm run bench:live`: compares Claude Code with and without Relay on 20 fixed tasks, by cost, time, and correct answers
- `relay dashboard --agent-logs` shows recent Claude Code and Codex conversations from the project folder, with measured tokens and tool calls
- `recording` setting: keeps the question, answer, and full prompt of recent `relay ask` calls for the dashboard. Off by default
- The dashboard groups its list by session, with calls, failures, tokens, and cache reuse for each
- `relay ask --measure` with `llama.cpp` records the time spent reading the prompt and writing the answer. `relay savings` shows the split and estimates the time saved by reuse; the dashboard shows it per call
- `relay dashboard`: a live, read-only local web page showing status, context size by zone, health checks, cache reuse, call speed, tokens saved, and recent activity. Select a log line to see everything recorded about it, how it compares with the last successful call, and a **Copy for Claude** button
- Failed provider calls are logged with a fixed reason code, including calls that never started or timed out, which were previously missing from the audit log
- Prefix drift warnings name the part that changed, such as `trunk.md`, and health findings include a suggested fix
- `relay ask` records `duration_ms` for provider calls, and the MCP server records each tool call as an `mcp_call` audit event. The server now writes to `.relay/audit.log`; set `audit.enabled` to `false` to stop this
- Built-in `llama.cpp` provider: sends prompts to a running `llama-server`, streams the answer, and supports `--measure` and `relay gc run`
- First recorded benchmark results in `docs/BENCHMARKS.md` (and on the docs site): 89.3% measured cache hit rate and 72.7% measured cost savings over a live provider session with 100% prefix stability; 97.4–99.5% synthetic five-turn session reduction via `pnpm run bench`. Headline numbers now lead the README.

### Fixed
- `filterOutput` keeps lines such as `Error: x`, `TypeError: x`, and `error TS2322: x` when it shortens long output. Before, it could drop them unless they also said "failed"
- Prompt caching now works between separate `relay ask --provider claude` calls. Relay sends the stable part of the prompt as an added system prompt, which Claude Code marks for caching. Before, it arrived in the same block as the question and was paid for again on every new question. Needs a Claude Code version with `--append-system-prompt-file`
- `relay gc run` no longer starts itself again without end when it runs Claude in a project whose stop hook runs `relay gc run`. `gc run` and `session start` now do nothing inside an agent that Relay started
- Long-running processes no longer keep every text they have counted tokens for in memory
- Going over the confirmation limit is no longer reported as going over the warning limit
- Hierarchical context no longer loads the git notes for every diff. The `diff --git` header itself counted as a match; now only file paths and content do
- Closing the output early, as in `relay ask ... | head`, no longer records the call as a provider failure
- `relay ask --measure` with `llama.cpp` prints the plain answer as it streams instead of raw JSON
- `relay ask --measure` waits for all provider output before reading usage, so usage at the very end can no longer be missed
- False prefix drift warnings: `relay session start` ignored `context.hierarchical` and saved semantic state, and commands built the state layer in different ways. All of them now share one implementation, including `relay cache fingerprint`
- The MCP server and `relay doctor` ignored `RELAY_BASE_CONFIG`, so they could report different settings from the ones `relay ask` enforces. All three now share one config loader
- MCP token limits now show the values actually enforced for the configured model
- Session-start hooks regenerate the signature map before recording the session, so the new map no longer counts as drift
- `relay doctor` no longer reports built-in providers as "not configured", and checks the provider that `routing.gc` selects
- `docs/MCP.md`: corrected the Claude Code setup, which pointed to a settings file Claude Code does not read
- CI: restored the `tsx` specifier in `pnpm-lock.yaml` after the zod 4.6.7 merge reset it, so `pnpm install --frozen-lockfile` passes again
- Token counting no longer crashes on text such as `<|endoftext|>` or stalls on very long unbroken lines
- Session diffs now include new files that have not been added to git; previously they were silently missing from `relay ask`, `relay diff`, and the MCP tools. Likely secrets, binaries, and oversized files are named without their content
- MCP tools no longer report "no changes" when the diff is over 1 MB. If a diff cannot be read, the reason now appears in the payload, the `error` field, and `inspect_context_health`
- CI: applied the `@types/node` 26.6.4 update to both `package.json` and `pnpm-lock.yaml`. A merge from `main` into the Dependabot branch had dropped the manifest half, which broke `pnpm install --frozen-lockfile`
- CI: matched the `tsx` specifier in `package.json` to `pnpm-lock.yaml` so `pnpm install --frozen-lockfile` passes again
- CI: realigned `@types/node`, `tsx`, and `typescript` specifiers in `package.json` with `pnpm-lock.yaml` — a bad merge resolution on the July dependabot PRs dropped the manifest bumps and broke `pnpm install --frozen-lockfile`
- CI/publish: the `pnpm audit` step is temporarily non-blocking — npm retired the legacy audit endpoint on 2026-07-15 and every `pnpm audit` call now fails with HTTP 410 until pnpm migrates to the bulk advisory endpoint (pnpm/pnpm#11265)

## [0.1.1] — 2026-07-07

### Added
- `relay doctor` now prints a human-readable checklist (`✓` / `!` / `✗`) with inline fix hints instead of raw JSON. Use `--json` to restore machine-readable output.
- `relay savings` now shows cache hit rate %, an itemized cost breakdown (uncached input / cache reads / cache writes / output), savings percentage, and a note explaining why the projected figure is smaller than measured savings.
- npm publish provenance (`--provenance`) added to the publish workflow — each release is cryptographically linked to the GitHub Actions run that built it.
- Tests added for `context/static-block`, `context/state-layer`, `memory/semantic-state`, and `utils/fs` modules; extended coverage for `audit/savings` sessionId filtering and cost breakdown fields.

### Changed
- npm scope renamed from `@relay/*` to `@relay-cache/*` in the package manifests (`@relay` was unavailable). Publication to the npm registry is pending; Relay is installed from source. The `relay` command name is unchanged.

### Fixed
- TypeScript build: added `"types": ["node"]` to `tsconfig.base.json` so `node:*` imports resolve correctly
- CI: `pnpm install --frozen-lockfile` now enforced (was `--frozen-lockfile=false`)
- GC compaction: JSON extraction now handles markdown code fences from model output (`\`\`\`json ... \`\`\``)
- Output filtering: failure lines (`Error:`, `FAILED`, `AssertionError`) are now preserved unconditionally and never dropped by truncation
- Shell provider: user-configured `provider.commands` are validated for shell metacharacters before being passed to `spawn()`
- Git operations: silent failures now emit a warning to stderr before returning empty fallbacks
- Lockfile drift: `@types/node` version aligned between `package.json` and `pnpm-lock.yaml`

### Added (infrastructure)
- `LICENSE` file (MIT)
- `SECURITY.md` with vulnerability reporting policy
- `CONTRIBUTING.md` with dev setup and PR guidelines
- `.github/dependabot.yml` for weekly npm dependency updates
- CI: Node 20 added to test matrix (alongside Node 22)
- CI: `pnpm audit --audit-level=high` step added

## [0.1.0] — 2025-01-01

### Added
- Three-zone prompt payload construction (STATIC_BLOCK → STATE_LAYER → DYNAMIC_INPUT)
- Git delta prompting: only sends diffs after `relay session start`
- Session lifecycle: `relay session start` / `relay session end`
- Semantic state compaction: `relay gc run` / `relay gc preview`
- Cache diagnostics: `relay cache inspect` / `relay cache warm`
- Token budget inspection: `relay tokens inspect` / `relay tokens budget`
- Context inspection: `relay context inspect` / `relay context build`
- MCP server: `relay mcp` exposes read-only tools for agent integration
- Provider-neutral shell adapter with built-in defaults for Claude, OpenAI, Ollama, Aider
- Zod schema validation for all configuration
- Doctor command: `relay doctor`
- Hierarchical context loading
- Output filtering with success-line suppression and truncation
- Anomaly detection for prompt-loop prevention
