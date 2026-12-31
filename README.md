# Relay

[![CI](https://github.com/mrwalker511/RelayAI/actions/workflows/ci.yml/badge.svg)](https://github.com/mrwalker511/RelayAI/actions/workflows/ci.yml)
[![Node.js ≥ 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> Local-first context and prompt-cache optimizer for coding agents and model CLIs.

AI providers charge less for prompt text they have seen recently, but only when the start of the prompt is identical each time. This is called prompt caching. Relay builds your prompts so the stable parts always come first and the changing parts come last, which gives the cache the best chance to work.

Relay is not a model or a coding agent. It prepares the context, then hands it to the tool you already use, such as Claude, Codex, or a local model through llama.cpp.

**What you get**

- **Cache-friendly prompts:** project rules and file lists stay in a fixed order at the start of every prompt.
- **Smaller follow-ups:** Relay sends what changed since your session started instead of the whole repository.
- **Token guardrails:** local token estimates, with a warning, a confirmation step, and a hard limit.
- **Session memory:** long history can be compacted into a short, structured summary.
- **Agent support:** a read-only MCP server lets agents request the same context directly.

## Install

You need Node.js 20 or later, git, and pnpm 9 (`npm install -g pnpm@9`). Relay is not on npm yet, so install it from source:

```bash
git clone https://github.com/mrwalker511/RelayAI.git
cd RelayAI
pnpm install
pnpm build
cd packages/cli
pnpm link --global
relay --help
```

If linking fails with `Unable to find the global bin directory`, run `pnpm setup`, restart your shell, and run `pnpm link --global` again. For other setup problems, see the [installation guide](docs/USER_INSTALLATION_GUIDE.md).

## Quickstart

**1. Set up Relay in your project.** Run this inside any git repository with at least one commit:

```bash
relay init
relay session start
relay doctor
```

`init` creates a local `.relay/` folder, `session start` records the current commit as the baseline, and `doctor` checks the setup. Warnings about a missing provider are expected until step 4.

**2. Describe your project.** Fill in these two files. Relay includes them in every prompt:

- `.relay/memory/project-rules.md`: coding conventions and rules
- `.relay/memory/architecture-notes.md`: key design decisions

Then run `relay session start` again so the baseline includes them.

**3. Preview a prompt.** This prints exactly what would be sent. Nothing leaves your machine:

```bash
relay ask "Review my current changes"
```

**4. Send it to a provider.** The provider's CLI must be installed and signed in:

```bash
relay ask "Review my current changes" --provider claude
```

Built-in providers are `claude`, `codex`, `openai`, `copilot`, `aider`, `llm`, `llama.cpp` (a running `llama-server`), and `local` (Ollama). To choose a default or add your own, see [provider setup](docs/PROVIDER_ADAPTERS.md).

## How it works

Every prompt has three zones, always in the same order:

```
┌──────────────────────────────────────────────┐
│ STATIC_BLOCK    project rules, architecture  │  stable
│                 notes, source snapshot       │
├──────────────────────────────────────────────┤
│ STATE_LAYER     session memory, file index   │  stable
├──────────────────────────────────────────────┤
│ DYNAMIC_INPUT   your prompt, git diff        │  changes every call
└──────────────────────────────────────────────┘
                       │
                       ▼
                 provider CLI
```

The first two zones form the part a provider can cache. They change only when your rules, memory, or file list change. See [Architecture](docs/ARCHITECTURE.md) for details.

## Common commands

| Command | What it does |
| --- | --- |
| `relay session start` | Start a session from the current commit |
| `relay ask "<prompt>"` | Print the assembled prompt |
| `relay ask "<prompt>" --provider <name>` | Send the prompt to a provider |
| `relay ask "<prompt>" --provider <name> --measure` | Send it and record the provider's reported token usage |
| `relay diff` | Show changes since the session started |
| `relay dashboard` | Watch status, cache reuse, speed, and activity on a local web page |
| `relay tokens inspect` | Show token counts for each zone |
| `relay cache inspect` | Check whether the cacheable part is stable |
| `relay savings --input-cost-per-million <price>` | Report measured and projected savings |
| `relay gc preview` | Preview the compacted session memory |
| `relay gc run` | Compact session memory |

The `gc` commands send your session history to the configured model, so set a default provider or a `gc.command` first. See the [command reference](docs/COMMANDS.md) and [configuration reference](docs/CONFIGURATION.md) for everything else.

## Use Relay with a coding agent

Relay includes a server with read-only tools for MCP (Model Context Protocol), a standard way for agents to call outside tools. Your agent starts it with:

```bash
relay mcp
```

It gives the agent tools for the project context, git changes, session memory, and token budget. Each tool call is noted in the local activity log. See the [MCP guide](docs/MCP.md) for setup and the full tool list.

## Benchmarks

| Test | Result | Compared with |
| --- | --- | --- |
| Live provider, 7 calls | 72.7% lower cost, 89.3% cache hit rate | The same calls priced with no caching |
| Synthetic, 5 turns | 97.4% to 99.5% fewer effective input tokens | Resending the whole repository every turn |

These are early results from one repository. The live test had no control run without Relay, and the provider CLI does its own caching, so 72.7% is **not** the saving Relay adds on its own. See [Benchmarks](docs/BENCHMARKS.md) for the method and all caveats.

To run the synthetic test yourself, with no account or API key, run this from the RelayAI folder:

```bash
relay init
relay session start
pnpm run bench
```

## Known limitations

- **Large changes are summarized.** Above about 8,000 tokens, prompts list the changed files and line counts instead of the full diff. Use `relay ask --diff-mode full` to send everything.
- **Some new files are named but not included**, such as likely secrets, binaries, and files over 256 KB. See [`relay diff`](docs/COMMANDS.md) for the rules. Files git already tracks are not filtered this way.
- **Session history stores your prompts, not the model's replies**, which limits what `relay gc run` can summarize.

## Documentation

| Guide | Read it for |
| --- | --- |
| [Installation guide](docs/USER_INSTALLATION_GUIDE.md) | Full setup, daily workflow, troubleshooting |
| [Walkthrough](docs/WALKTHROUGH.md) | A worked example with real token counts (needs a Codex account) |
| [Commands](docs/COMMANDS.md) | Every command and option |
| [Configuration](docs/CONFIGURATION.md) | Every setting in `.relay/config.json` |
| [Providers](docs/PROVIDER_ADAPTERS.md) | Connecting a model or agent CLI |
| [MCP](docs/MCP.md) | Connecting an agent directly |
| [Architecture](docs/ARCHITECTURE.md) | How Relay is built |

## Development

```bash
pnpm install     # install dependencies
pnpm build       # compile all packages
pnpm test        # build, then run all tests
pnpm run ci      # build, type-check, test, and check packaging
pnpm dev --help  # run the CLI from source
```

The code is split into `packages/core` (the context engine) and `packages/cli` (the `relay` command and MCP server). See [Getting started](docs/GETTING_STARTED.md) for local development, [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE)
