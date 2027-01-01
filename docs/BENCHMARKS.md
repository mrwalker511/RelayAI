# Benchmarks

First recorded benchmark results for Relay, produced with the repository's own
tooling on 2026-07-16. Two tiers: a **synthetic** benchmark anyone can re-run in
seconds with no API key, and a **live measured** run against a real provider
with real billed token counts.

Target repository for both tiers: RelayAI itself at commit `cea85eb`
(107 tracked source files, ~148,600 tokens when naively concatenated).
Prompts: the five fixed prompts from [`bench-prompts.md`](bench-prompts.md).

---

## Headline results

| Metric | Result |
| --- | --- |
| Measured cache hit rate (live provider, 7 calls) | **89.3%** |
| Measured cost vs the same calls uncached | **$1.46 vs $5.34 — 72.7% saved** |
| Prefix-hash stability across all bench turns | **100%** (both tiers) |
| Synthetic 5-turn session vs naive baseline | **97.4–99.5% fewer effective input tokens** |

---

## Tier 1 — Synthetic (no API key, reproducible)

Runs the five bench prompts through Relay's payload assembly and models a
five-turn session. The baseline is the naive strategy: concatenate every
tracked source file into every call and pay full input price each time.
Relay pays full price on turn 1, then the cache-eligible prefix
(`STATIC_BLOCK` + `STATE_LAYER`) at 0.1× (Anthropic's cache-read ratio) on
turns 2–5, with only `DYNAMIC_INPUT` at full price.

To reproduce the tables below, use the pinned commit. Later commits change the
corpus and the zone contents, so their numbers will differ.

```bash
git checkout cea85eb
pnpm install --frozen-lockfile && pnpm build
alias relay="node $PWD/packages/cli/dist/index.js"
relay init && relay session start

# Mode A: hierarchical context
relay context build
# set "context.hierarchical": true in .relay/config.json
pnpm run bench

# Mode B: sigmap snapshot
# set "context.hierarchical": false in .relay/config.json
pnpm sigmap
pnpm run bench
```

Start from a checkout with no existing `.relay/` directory: leftover session
history or memory changes the zone sizes.

### Mode A — hierarchical context (`context.hierarchical: true`)

Trunk summary in `STATIC_BLOCK`; prompt-selected domain branches ride in
`DYNAMIC_INPUT` so they never bust the prefix.

| Turn | STATIC | STATE | DYNAMIC | Relay total | Baseline |
| --- | --- | --- | --- | --- | --- |
| 1 | 435 | 1,022 | 37 | 1,494 | 148,588 |
| 2 | 435 | 1,022 | 44 | 1,501 | 148,595 |
| 3 | 435 | 1,022 | 45 | 1,502 | 148,596 |
| 4 | 435 | 1,022 | 41 | 1,498 | 148,592 |
| 5 | 435 | 1,022 | 1,482 | 2,939 | 148,596 |

Prefix stable across all 5 turns: **yes**.
Five-turn session: baseline **742,967** vs Relay **3,689** effective
full-price tokens — **99.5% less**.

### Mode B — sigmap snapshot (`context.hierarchical: false` + `pnpm sigmap`)

The full structural signature map (33 modules, ~50 KB) sits in
`STATIC_BLOCK`, giving the model deep codebase context that is paid for
once and then read from cache.

| Turn | STATIC | STATE | DYNAMIC | Relay total | Baseline |
| --- | --- | --- | --- | --- | --- |
| 1 | 12,849 | 1,022 | 37 | 13,908 | 148,588 |
| 2 | 12,849 | 1,022 | 44 | 13,915 | 148,595 |
| 3 | 12,849 | 1,022 | 45 | 13,916 | 148,596 |
| 4 | 12,849 | 1,022 | 41 | 13,912 | 148,592 |
| 5 | 12,849 | 1,022 | 45 | 13,916 | 148,596 |

Prefix stable across all 5 turns: **yes**.
Five-turn session: baseline **742,967** vs Relay **19,631** effective
full-price tokens — **97.4% less**.

---

## Tier 2 — Live measured (real provider, real billed tokens)

The flow from the [testing plan](TESTING_PLAN.md): a Relay session in Mode B
(12,849-token stable static block), one warm-up call plus the five bench
prompts sent through `relay ask --provider claude --measure`, usage captured
from the provider's JSON envelope into the audit ledger, then read back with
`relay savings` at Claude Sonnet pricing ($3/M input, $0.30/M cache read,
$15/M output).

Provider: Claude Code CLI in headless mode (agentic — the model reads files
with tools, so each turn makes several API iterations; every iteration
re-reads the conversation prefix, which is exactly where a stable cached
prefix pays off).

```text
MEASURED (from recorded provider usage)
  calls with usage:     7
  cache hit rate:       89.3%
  input / cache-read:   301 / 1,486,755 tokens
  cache-write / output: 177,600 / 23,032 tokens

  cost breakdown:
    uncached input:     $0.0009
    cache reads:        $0.4460
    cache writes:       $0.6660
    output:             $0.3455
    actual total:       $1.4584
    baseline (no cache):$5.3394
    saved:              $3.8810  (72.7%)

PROJECTED FROM HISTORY (Relay zone estimator)
  prefix-stability:     100.0% over 7 ask(s)
  avg zones (S/St/D):  12849 / 1003 / 39 tokens
```

**Reading the numbers:** across the session the provider billed 1.49M tokens
as cache reads at 0.1× price and only 301 tokens as full-price input — an
89.3% hit rate. The identical work with caching disabled would have cost
$5.34; it actually cost $1.46. Relay's prefix was identical in
every call, but see the caveats below: at the time, that most likely did not let
Claude reuse it between separate questions.

---

## With and without Relay

`pnpm run bench:live` answers the question the two tiers above cannot: does Relay
beat plain Claude Code? It has not been run on a real account yet, so there are no
results here.

It gives 20 fixed tasks to both sides: 8 questions about this codebase, 6 reviews of
changes with one planted bug, and 6 planted bugs to fix. Scripts grade every answer.
Both sides use the same model, tools, permissions, and starting files, and both read
the project's `AGENTS.md`. Personal settings, hooks, memory, and MCP servers are left out.

```bash
pnpm build
pnpm run bench:live                      # print the plan, send nothing
pnpm run bench:live -- --run --limit 3   # short trial, no verdict
pnpm run bench:live -- --run             # the full comparison
```

`--run` makes real calls on your Claude account: 40 for the full comparison, plus one
warm-up call. Costs are the list-price figures Claude Code reports, also on a subscription.

| Option | Default | Meaning |
| --- | --- | --- |
| `--model` | `sonnet` | Claude model for both sides |
| `--context` | `hierarchical` | What Relay puts in its static block: `hierarchical`, `sigmap`, or `none` |
| `--repeat` | `1` | Times to run each task. More repeats give a clearer answer and cost more |
| `--limit` | `20` | Run only the first tasks |
| `--max-cost` | `10` | Start no new task once this many dollars are spent. The tasks already running can go over it |
| `--results` | new file in `.relay/bench/` | Where calls are saved. Name an existing file to continue it |

### The rules, fixed before the first run

- **Worth it:** Relay is at least 10% cheaper, the likely range is entirely above zero,
  and it fails at most 5% of tasks more than plain Claude.
- **Not worth it:** even the best end of the likely range is below 10%, or Relay fails more than that.
- **Unclear:** anything else, or an unfinished run.

The likely range is a 95% bootstrap interval: the saving is worked out again 4,000 times
from random draws of the tasks, which shows how much it depends on a few of them.

### What it does not show

- The tasks are about Relay's own code, and its hierarchical context topics were written
  for this repository. That favours Relay, so a loss here means more than a win.
- Each task is a single question. Long conversations, where Claude Code already reuses
  its own history, are not covered.
- Twenty tasks can show a large difference, not a small one.

---

## Comparing local models

`pnpm run bench:local` shows which model on your `llama-server` reviews code best, and
what thinking costs in time. Each setup gets the same 12 changes with one planted bug
among three harmless edits, and has to name the function with the bug. Relay puts the
change in the prompt, so the models need no tools.

```bash
pnpm build
pnpm run bench:local                                     # list your server's models
pnpm run bench:local -- --models qwen3,gemma4            # print the plan, send nothing
pnpm run bench:local -- --models qwen3,gemma4 --run      # run it
```

Set `LLAMA_API_URL` first if the server is not on port 8080. Part of a model's name is
enough when only one model matches.

| Option | Default | Meaning |
| --- | --- | --- |
| `--models` | none | Models to compare, separated by commas |
| `--thinking` | `on,off` | Test with thinking `on`, `off`, or both |
| `--repeat` | `1` | Times to run each review |
| `--limit` | `12` | Run only the first reviews |
| `--results` | new file in `.relay/bench/` | Where calls are saved. Name an existing file to continue it |

- **One model at a time.** On a server that manages several models, the run unloads the
  other models in the test first, so they do not compete for the graphics card.
- **One warm-up call per setup** loads the model and is not counted.
- **No answer counts as a missed bug.** That includes Relay's limit of 5 minutes per call.
- **Guessing finds about 3 of 12.** Each change touches four functions.
- **The report says when a gap could be luck.** With 12 reviews, a setup must be ahead on
  at least 6 and behind on none before luck becomes an unlikely reason.
- A model that ignores the thinking switch writes about as many tokens either way.

---

## Caveats — read before quoting

- **No control run without Relay.** The measured 72.7% compares the billed
  calls with the same tokens priced as if nothing were cached. The provider CLI
  does its own prompt caching, so this is not the saving Relay adds on top.
- **Measured before the Claude caching fix.** In this run Relay sent its prefix and
  the question to Claude together. A later check of Claude Code 2.1.358 showed they
  travel as one block, which cannot be reused when the question changes. The cache
  hits most likely came from reuse inside each call and from Claude Code's own
  prompt, so the 89.3% is not evidence for Relay. The run has not been repeated
  since the fix.
- **Tier 1 assumes a 100% cache hit on turns 2–5** and ignores the cache-write
  surcharge and output tokens. It is a model, not a bill.
- **Tier 2 cannot be re-derived from this repository.** The audit ledger from
  that run is not committed; only the report above is recorded.
- **The synthetic baseline is deliberately naive.** Real coding agents don't
  concatenate the whole repo; they read files selectively. The synthetic
  comparison isolates what Relay's *assembly strategy* saves versus
  brute-force context stuffing, not versus a tuned agent.
- **The measured run includes provider overhead.** The Claude Code CLI adds
  its own system prompt and tool definitions to every call; those tokens are
  in the measured totals (and also benefit from the stable prefix). The
  measured 72.7% is savings from caching on the session as a whole, with
  Relay keeping its share of the prefix 100% stable.
- **Token counts are estimator-based in Tier 1** (js-tiktoken via
  `estimateTokens`); provider tokenizers will differ by a few percent.
- **Single repository, single session.** These are first numbers, not a
  study: one target repo (~4,500 LOC), five fixed prompts, one live session.
  Re-run `pnpm run bench` on your own repos — results scale with repo size.
