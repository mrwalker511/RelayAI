/** Turns benchmark calls into a verdict. The rules below were fixed before the first live run. */

export type Side = "plain" | "relay";

export interface Call {
  task: string;
  kind: string;
  side: Side;
  run: number;
  passed: boolean;
  costUsd: number;
  durationMs: number;
  turns: number;
  fresh: number;
  cached: number;
  written: number;
  output: number;
  model: string;
  /** The end of the model's reply, to check the grading by hand. */
  reply: string;
}

/** Relay must be at least this much cheaper to be worth installing. */
export const MIN_SAVING = 0.1;
/** Relay may fail at most this share of calls more than plain Claude. */
export const MAX_EXTRA_FAILURES = 0.05;

export interface Interval {
  value: number;
  low: number;
  high: number;
}

export interface Report {
  /** Calls per side. Only calls that have a partner on the other side count. */
  pairs: number;
  sides: Record<Side, { passed: number; costUsd: number; durationMs: number; turns: number; reused: number }>;
  costSaving: Interval;
  timeSaving: Interval;
  verdict: "worth it" | "not worth it" | "unclear";
  reason: string;
}

/** Repeatable random numbers, so the same results always give the same report. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

type Pair = Record<Side, Call>;

/**
 * The share Relay saves, with a 95% range from drawing whole tasks again and again.
 * Repeats of a task stay together, because they are not independent evidence.
 */
function saving(pairs: Pair[], key: "costUsd" | "durationMs"): Interval {
  const byTask = new Map<string, { plain: number; relay: number }>();
  for (const pair of pairs) {
    const sums = byTask.get(pair.plain.task) ?? { plain: 0, relay: 0 };
    byTask.set(pair.plain.task, { plain: sums.plain + pair.plain[key], relay: sums.relay + pair.relay[key] });
  }
  const tasks = [...byTask.values()];
  const share = (sample: typeof tasks): number => {
    const plain = sample.reduce((sum, t) => sum + t.plain, 0);
    return plain > 0 ? 1 - sample.reduce((sum, t) => sum + t.relay, 0) / plain : 0;
  };
  const random = seeded(1);
  const draws = Array.from({ length: 4000 }, () => share(tasks.map(() => tasks[Math.floor(random() * tasks.length)]))).sort((a, b) => a - b);
  return { value: share(tasks), low: draws[Math.floor(draws.length * 0.025)], high: draws[Math.floor(draws.length * 0.975)] };
}

const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;

export function buildReport(calls: Call[], expectedPairs: number): Report | null {
  const found = new Map<string, Partial<Pair>>();
  for (const call of calls) {
    const key = `${call.task}#${call.run}`;
    found.set(key, { ...found.get(key), [call.side]: call });
  }
  const pairs = [...found.values()].filter((pair): pair is Pair => pair.plain !== undefined && pair.relay !== undefined);
  if (pairs.length === 0) return null;

  const total = (side: Side): Report["sides"][Side] => {
    const sum = (read: (call: Call) => number): number => pairs.reduce((all, pair) => all + read(pair[side]), 0);
    const input = sum((c) => c.fresh + c.cached + c.written);
    return {
      passed: sum((c) => Number(c.passed)), costUsd: sum((c) => c.costUsd), durationMs: sum((c) => c.durationMs),
      turns: sum((c) => c.turns), reused: input > 0 ? sum((c) => c.cached) / input : 0
    };
  };
  const sides = { plain: total("plain"), relay: total("relay") };
  const costSaving = saving(pairs, "costUsd");
  const report = { pairs: pairs.length, sides, costSaving, timeSaving: saving(pairs, "durationMs") };

  const extraFailures = (sides.plain.passed - sides.relay.passed) / pairs.length;
  const decide = (): Pick<Report, "verdict" | "reason"> => {
    if (pairs.length < expectedPairs) {
      return { verdict: "unclear", reason: `Only ${pairs.length} of ${expectedPairs} task pairs are done. A verdict needs all of them.` };
    }
    if (extraFailures > MAX_EXTRA_FAILURES) {
      return { verdict: "not worth it", reason: `Relay got ${sides.plain.passed - sides.relay.passed} more tasks wrong than plain Claude, which is above the ${percent(MAX_EXTRA_FAILURES)} allowed.` };
    }
    if (costSaving.high < MIN_SAVING) {
      return { verdict: "not worth it", reason: `Even the best case, ${percent(costSaving.high)} cheaper, is below the ${percent(MIN_SAVING)} target.` };
    }
    if (costSaving.value >= MIN_SAVING && costSaving.low > 0) {
      return { verdict: "worth it", reason: `Relay was ${percent(costSaving.value)} cheaper and answers were about as good.` };
    }
    return { verdict: "unclear", reason: "The results vary too much between tasks to tell. Run it again with a higher --repeat." };
  };
  return { ...report, ...decide() };
}

export function formatReport(report: Report): string {
  const { plain, relay } = report.sides;
  const n = report.pairs;
  const range = (i: Interval): string => `${percent(i.value)} (likely between ${percent(i.low)} and ${percent(i.high)})`;
  const row = (label: string, read: (side: Report["sides"][Side]) => string): string => `| ${label} | ${read(plain)} | ${read(relay)} |`;
  return [
    "| | Plain Claude | With Relay |",
    "| --- | --- | --- |",
    row("Tasks passed", (s) => `${s.passed} of ${n}`),
    row("Total cost", (s) => `$${s.costUsd.toFixed(4)}`),
    row("Average time", (s) => `${(s.durationMs / n / 1000).toFixed(1)}s`),
    row("Average steps", (s) => (s.turns / n).toFixed(1)),
    row("Input reused from cache", (s) => percent(s.reused)),
    "",
    `Cost saved by Relay: ${range(report.costSaving)}`,
    `Time saved by Relay: ${range(report.timeSaving)}`,
    "",
    `Verdict: ${report.verdict}. ${report.reason}`
  ].join("\n");
}
