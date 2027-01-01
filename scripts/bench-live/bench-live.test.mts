import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Workspace } from "./run.mjs";
import { gradeAnswer, TASKS } from "./tasks.mjs";
import type { FixTask } from "./tasks.mjs";
import { buildReport } from "./verdict.mjs";
import type { Call, Side } from "./verdict.mjs";

const temp = mkdtempSync(join(tmpdir(), "relay-bench-test-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("there are 20 tasks with unique ids", () => {
  assert.equal(TASKS.length, 20);
  assert.equal(new Set(TASKS.map((task) => task.id)).size, 20);
});

test("answers are graded from the last ANSWER line only", () => {
  for (const task of TASKS) {
    if (task.kind === "question") {
      assert.ok(gradeAnswer(task, `Because.\n\n**ANSWER:** ${task.right}`), task.id);
      assert.ok(!gradeAnswer(task, `ANSWER: ${task.right}\nNo wait.\nANSWER: ${task.wrong}`), task.id);
      assert.ok(!gradeAnswer(task, task.right), task.id);
    } else if (task.kind === "review") {
      assert.ok(gradeAnswer(task, `ANSWER: \`${task.bug.inFunction}()\``), task.id);
      assert.ok(!gradeAnswer(task, `ANSWER: ${task.harmless[0].inFunction}`), task.id);
      assert.ok(!gradeAnswer(task, `ANSWER: ${task.bug.inFunction} or ${task.harmless[0].inFunction}`), task.id);
    }
  }
});

test("every edit applies, and every fix task fails with its bug and passes without it", () => {
  const workspace = new Workspace(join(temp, "project"), "plain");
  for (const task of TASKS) {
    workspace.prepare(task);
    if (task.kind !== "fix") continue;
    assert.equal(workspace.fixWorks(task), false, `${task.id} passes with the bug`);
    const undone: FixTask = { ...task, bug: { ...task.bug, put: task.bug.find } };
    workspace.prepare(undone);
    assert.equal(workspace.fixWorks(undone), true, `${task.id} fails without the bug`);
  }
});

const pair = (task: string, relayCost: number, relayPassed = true): Call[] =>
  (["plain", "relay"] as Side[]).map((side) => ({
    task, kind: "question", side, run: 0, passed: side === "plain" || relayPassed, costUsd: side === "plain" ? 1 : relayCost,
    durationMs: 1000, turns: 1, fresh: 10, cached: 90, written: 0, output: 1, model: "m", reply: ""
  }));
const verdict = (cost: (i: number) => number, failures = 0, expected = 20) =>
  buildReport(Array.from({ length: 20 }, (_, i) => pair(`t${i}`, cost(i), i >= failures)).flat(), expected)!;

test("the verdict follows the fixed rules", () => {
  assert.equal(verdict(() => 0.7).verdict, "worth it");
  assert.ok(Math.abs(verdict(() => 0.7).costSaving.value - 0.3) < 1e-9);
  assert.equal(verdict(() => 1.1).verdict, "not worth it");
  assert.equal(verdict(() => 0.95).verdict, "not worth it");
  assert.equal(verdict((i) => (i % 2 ? 0.1 : 1.7)).verdict, "unclear");
  // One extra failure in 20 is allowed, two are not, however cheap Relay is.
  assert.equal(verdict(() => 0.7, 1).verdict, "worth it");
  assert.equal(verdict(() => 0.7, 2).verdict, "not worth it");
  assert.equal(verdict(() => 0.7, 0, 40).verdict, "unclear");
});

test("a call without its partner is left out", () => {
  const calls = [...pair("a", 0.5), pair("b", 0.5)[0]];
  assert.equal(buildReport(calls, 2)!.pairs, 1);
  assert.equal(buildReport([pair("b", 0.5)[0]], 1), null);
});

/** A stand-in `claude` that answers the first task and logs what it was given. */
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (fake)"); process.exit(0); }
const stdin = fs.readFileSync(0, "utf8");
const at = args.indexOf("--append-system-prompt-file");
const system = at < 0 ? "" : fs.readFileSync(args[at + 1], "utf8");
const shared = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ shared, stdin, system, cwd: process.cwd() }) + "\\n");
if (process.env.FAKE_LIMIT && fs.readFileSync(process.env.FAKE_LOG, "utf8").trim().split("\\n").length > Number(process.env.FAKE_LIMIT)) {
  console.log(JSON.stringify({ is_error: true, subtype: "success", result: "Usage limit reached", total_cost_usd: 0, usage: { input_tokens: 0 } }));
  process.exit(1);
}
console.log(JSON.stringify({ is_error: false, subtype: "success", result: "ANSWER: 200, 50", num_turns: 2, total_cost_usd: system ? 0.01 : 0.02,
  usage: { input_tokens: 1, cache_read_input_tokens: 8, cache_creation_input_tokens: 1, output_tokens: 1 }, modelUsage: { fake: {} } }));
`;

function bench(name: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const log = join(temp, `${name}.log`);
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./run.mts", import.meta.url)), ...args], {
    encoding: "utf8", env: { ...process.env, PATH: `${temp}${delimiter}${process.env.PATH}`, FAKE_LOG: log, ...env }
  });
  const sent = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { ...result, sent };
}

test("a live run treats both sides alike, and resumes after an interruption", () => {
  writeFileSync(join(temp, "claude"), FAKE_CLAUDE, { mode: 0o755 });
  const results = join(temp, "results.jsonl");
  const args = ["--run", "--limit", "2", "--results", results];

  // The limit hits on the fourth call: warm-up, both sides of task one, then task two.
  const first = bench("first", { FAKE_LIMIT: "3" }, ...args);
  assert.equal(first.status, 1, first.stdout + first.stderr);
  assert.match(first.stderr, /Usage limit reached/);
  assert.match(first.stdout, /Only 1 of 20 task pairs are done/);

  const second = bench("second", {}, ...args);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, /Tasks passed \| 1 of 2 \| 1 of 2/);
  assert.match(second.stdout, /Cost saved by Relay: 50\.0%/);
  assert.equal(readFileSync(results, "utf8").trim().split("\n").length, 1 + 4);

  const [, plain, relay] = first.sent();
  assert.deepEqual(relay.shared, plain.shared);
  assert.equal(plain.stdin, TASKS[0].prompt);
  assert.equal(plain.system, "");
  assert.ok(relay.stdin.includes(TASKS[0].prompt));
  assert.match(relay.system, /<STATIC_BLOCK>/);
  assert.equal(plain.cwd.length, relay.cwd.length);

  const other = bench("other", {}, ...args, "--model", "opus");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /different settings \(model: sonnet, now opus\)/);
});

test("without --run nothing is sent, and the spending limit stops a run", () => {
  const plan = bench("plan", {}, "--limit", "1");
  assert.match(plan.stdout, /Nothing was sent/);
  assert.throws(plan.sent);

  const capped = bench("capped", {}, "--run", "--max-cost", "0.03", "--results", join(temp, "capped.jsonl"));
  assert.match(capped.stdout, /Reached the \$0\.03 limit/);
  assert.equal(capped.sent().length, 3);
});
