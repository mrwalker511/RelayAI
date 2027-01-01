#!/usr/bin/env tsx
/**
 * pnpm run bench:live -- [--run] [--model sonnet] [--context hierarchical|sigmap|none]
 *                        [--repeat 1] [--limit 20] [--max-cost 10] [--results file.jsonl]
 *
 * Runs the same tasks through plain Claude Code and through `relay ask`, and compares
 * cost, time and correct answers. Without --run it only prints the plan. With --run it
 * makes real calls on your Claude account. See docs/BENCHMARKS.md.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseProviderUsage } from "../../packages/core/dist/index.js";
import { CORPUS_COMMIT, gradeAnswer, TASKS, TASKS_VERSION } from "./tasks.mjs";
import type { Edit, FixTask, Task } from "./tasks.mjs";
import { buildReport, formatReport } from "./verdict.mjs";
import type { Call, Side } from "./verdict.mjs";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const RELAY = join(REPO, "packages/cli/dist/index.js");
const CONTEXTS = ["hierarchical", "sigmap", "none"];
const CALL_TIMEOUT_MS = 310_000; // Just above Relay's own limit of 300 seconds.
const READ_ONLY = ["git diff", "git status", "git log", "git show", "ls", "cat", "head", "tail", "grep", "rg", "wc"];

/**
 * Both sides get these options. They keep the project's own instructions but leave out
 * personal settings, hooks, memory and MCP servers, so results do not depend on them.
 */
const claudeArgs = (model: string): string[] => [
  "--model", model, "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence",
  "--permission-mode", "acceptEdits", "--max-budget-usd", "2",
  "--tools", "Bash,Read,Edit,Write,Grep,Glob",
  "--allowedTools", ["Read", "Edit", "Write", "Grep", "Glob", ...READ_ONLY.map((command) => `Bash(${command}:*)`)].join(","),
  "-p"
];

export function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  for (const name of ["CLAUDECODE", "RELAY_INSIDE_CALL", "RELAY_BASE_CONFIG"]) delete env[name];
  return env;
}

export const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const relay = (cwd: string, ...args: string[]): string => execFileSync(process.execPath, [RELAY, ...args], { cwd, env: childEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function applyEdit(project: string, { file, find, put }: Edit): void {
  const path = join(project, file);
  const parts = readFileSync(path, "utf8").split(find);
  if (parts.length !== 2) throw new Error(`Expected exactly one match in ${file}, found ${parts.length - 1}: ${find}`);
  writeFileSync(path, parts.join(put));
}

/** One side's copy of the corpus: a fresh repository with a single commit. */
export class Workspace {
  private readonly base: string;

  constructor(readonly project: string, readonly side: Side, private readonly context = "none", model = "sonnet") {
    mkdirSync(project, { recursive: true });
    if (spawnSync("git", ["cat-file", "-e", `${CORPUS_COMMIT}^{commit}`], { cwd: REPO }).status !== 0) {
      git(REPO, "fetch", "-q", "--depth", "1", "origin", CORPUS_COMMIT);
    }
    const archive = execFileSync("git", ["archive", CORPUS_COMMIT], { cwd: REPO, maxBuffer: 2 ** 28 });
    execFileSync("tar", ["x", "-C", project], { input: archive });
    // The project's hooks start Relay, which would also run on the side without it.
    for (const dir of [".claude", ".codex"]) rmSync(join(project, dir), { recursive: true, force: true });
    git(project, "init", "-q");
    for (const [key, value] of [["user.name", "bench"], ["user.email", "bench@example.com"], ["commit.gpgsign", "false"]]) git(project, "config", key, value);
    git(project, "add", "-A");
    git(project, "commit", "-qm", "base");
    this.base = git(project, "rev-parse", "HEAD");
    if (side === "relay") this.setUpRelay(model);
  }

  private setUpRelay(model: string): void {
    relay(this.project, "init");
    if (this.context === "hierarchical") relay(this.project, "context", "build");
    const path = join(this.project, ".relay/config.json");
    const config = JSON.parse(readFileSync(path, "utf8"));
    config.context = { ...config.context, hierarchical: this.context === "hierarchical" };
    config.provider = { default: "claude", commands: { claude: ["claude", ...claudeArgs(model)] } };
    writeFileSync(path, JSON.stringify(config, null, 2));
    if (this.context === "sigmap") {
      execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), join(REPO, "scripts/gen-sigmap.ts")], { cwd: this.project, stdio: "ignore" });
    }
  }

  /** Puts the project in the task's starting state. */
  prepare(task: Task): void {
    git(this.project, "reset", "-q", "--hard", this.base);
    git(this.project, "clean", "-fdq");
    if (task.kind === "review") for (const edit of [task.bug, ...task.harmless]) applyEdit(this.project, edit);
    if (task.kind === "fix") {
      applyEdit(this.project, task.bug);
      // Part of the only commit, so the history does not give the bug away.
      git(this.project, "commit", "-qa", "--amend", "--no-edit");
    }
    if (this.side === "relay") relay(this.project, "session", "start");
  }

  /** Whether the symptom is gone and the module's original tests still pass. */
  fixWorks(task: FixTask): boolean {
    const modules = join(this.project, "packages/core/node_modules");
    const check = join(this.project, "relay-bench-check.mts");
    const node = (...args: string[]): boolean =>
      spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), ...args], {
        cwd: this.project, stdio: "ignore", timeout: 60_000,
        env: { ...process.env, TMPDIR: dirname(this.project) } // Removed together with the workspace.
      }).status === 0;
    symlinkSync(join(REPO, "packages/core/node_modules"), modules);
    try {
      git(this.project, "checkout", "-q", this.base, "--", task.tests);
      writeFileSync(check, `import assert from "node:assert/strict";\n${task.check}\n`);
      return node(check) && node("--test", join(this.project, task.tests));
    } finally {
      rmSync(check, { force: true });
      rmSync(modules, { force: true });
    }
  }
}

interface Outcome {
  stdout: string;
  stderr: string;
  durationMs: number;
}

export function start(command: string, args: string[], cwd: string, input: string, env: NodeJS.ProcessEnv = {}): Promise<Outcome> {
  return new Promise((done, fail) => {
    const startedAt = performance.now();
    const child = spawn(command, args, { cwd, env: { ...childEnv(), ...env }, stdio: ["pipe", "pipe", "pipe"], timeout: CALL_TIMEOUT_MS });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
    child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
    child.stdin.on("error", () => {}); // The exit says why it stopped reading.
    child.on("error", fail);
    child.on("close", () => done({ stdout, stderr, durationMs: Math.round(performance.now() - startedAt) }));
    child.stdin.end(input);
  });
}

type Answered = Omit<Call, "task" | "kind" | "side" | "run" | "passed"> & { text: string };

/** Sends one prompt. Throws when Claude gave no usable result, for example at a usage limit. */
async function ask(workspace: Workspace, prompt: string, model: string): Promise<Answered> {
  const { stdout, stderr, durationMs } = workspace.side === "relay"
    ? await start(process.execPath, [RELAY, "ask", prompt, "--provider", "claude", "--measure"], workspace.project, "")
    : await start("claude", [...claudeArgs(model), "--output-format", "json"], workspace.project, prompt);
  let envelope: Record<string, unknown> = {};
  try { envelope = JSON.parse(stdout); } catch { /* Reported below. */ }
  const usage = parseProviderUsage("claude", stdout);
  // Running out of its own budget is a failed task. Any other error says nothing about the task.
  const finished = envelope.is_error === false || envelope.subtype === "error_max_budget_usd";
  if (!finished || !usage || typeof envelope.total_cost_usd !== "number") {
    throw new Error(String(envelope.result ?? (`${stdout}\n${stderr}`.trim().slice(-400) || "Claude printed nothing.")));
  }
  const text = typeof envelope.result === "string" ? envelope.result : "";
  return {
    text, reply: text.slice(-600), durationMs, costUsd: envelope.total_cost_usd,
    turns: typeof envelope.num_turns === "number" ? envelope.num_turns : 0,
    fresh: usage.inputTokens ?? 0, cached: usage.cachedInputTokens ?? 0,
    written: usage.cacheCreationTokens ?? 0, output: usage.outputTokens ?? 0,
    model: Object.keys(envelope.modelUsage ?? {}).join("+")
  };
}

interface Settings {
  tasksVersion: number;
  model: string;
  context: string;
  claude: string;
  relay: string;
}

/** Opens a results file, or starts a new one. Its first line holds the settings, which must not change. */
export function readResults<T, S extends object>(path: string, settings: S): T[] {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ settings })}\n`);
    return [];
  }
  const [first, ...rest] = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const changed = (Object.keys(settings) as Array<keyof S & string>).filter((key) => first.settings?.[key] !== settings[key]);
  if (changed.length > 0) {
    throw new Error(`${path} was made with different settings (${changed.map((key) => `${key}: ${first.settings?.[key]}, now ${settings[key]}`).join("; ")}). Start a new file.`);
  }
  return rest;
}

export function positive(name: string, text: string, whole = true): number {
  const value = Number(text);
  if (!(value > 0) || (whole && !Number.isInteger(value))) throw new Error(`--${name} needs a ${whole ? "whole " : ""}number above 0.`);
  return value;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      run: { type: "boolean", default: false }, model: { type: "string", default: "sonnet" },
      context: { type: "string", default: "hierarchical" }, repeat: { type: "string", default: "1" },
      limit: { type: "string", default: String(TASKS.length) }, "max-cost": { type: "string", default: "10" },
      results: { type: "string" }
    }
  });
  const { model, context } = values;
  if (!CONTEXTS.includes(context)) throw new Error(`--context must be one of: ${CONTEXTS.join(", ")}.`);
  const repeat = positive("repeat", values.repeat);
  const maxCost = positive("max-cost", values["max-cost"], false);
  const tasks = TASKS.slice(0, positive("limit", values.limit));
  const plan = Array.from({ length: repeat }, (_, run) => tasks.map((task) => ({ task, run }))).flat();

  console.log(`${tasks.length} tasks, ${repeat} time(s) each, with and without Relay: ${plan.length * 2} calls.`);
  console.log(`Model: ${model}. Relay context: ${context}. Stops before a new task once $${maxCost} is spent.`);
  if (!values.run) {
    for (const task of tasks) console.log(`\n[${task.id}] ${task.prompt}`);
    console.log("\nNothing was sent. Add --run to start. It makes real calls on your Claude account.");
    return;
  }

  if (!existsSync(RELAY)) throw new Error("Relay is not built. Run: pnpm build");
  const version = spawnSync("claude", ["--version"], { encoding: "utf8", env: childEnv() });
  if (version.status !== 0) throw new Error("The claude command was not found or does not work.");
  const settings: Settings = {
    tasksVersion: TASKS_VERSION, model, context, claude: version.stdout.trim(),
    relay: git(REPO, "rev-parse", "--short", "HEAD") + (git(REPO, "status", "--porcelain", "--", "packages") ? " with local changes" : "")
  };
  const path = resolve(values.results ?? join(REPO, ".relay/bench", `live-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`));
  const calls = readResults<Call, Settings>(path, settings);
  const resume = `pnpm run bench:live -- --run --model ${model} --context ${context} --repeat ${repeat} --limit ${tasks.length} --max-cost ${maxCost} --results ${path}`;
  console.log(`Results: ${path}\n`);

  const temp = mkdtempSync(join(tmpdir(), "relay-bench-"));
  process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      console.log(`\nStopped. To continue:\n${resume}`);
      process.exit(130);
    });
  }
  const workspaces: Record<Side, Workspace> = {
    plain: new Workspace(join(temp, "a/project"), "plain"),
    relay: new Workspace(join(temp, "b/project"), "relay", context, model)
  };

  const todo = plan.map(({ task, run }, index) => {
    const order: Side[] = index % 2 === 0 ? ["plain", "relay"] : ["relay", "plain"]; // Going second can help, so take turns.
    return { task, run, sides: order.filter((side) => !calls.some((call) => call.task === task.id && call.run === run && call.side === side)) };
  }).filter(({ sides }) => sides.length > 0);

  let spent = calls.reduce((sum, call) => sum + call.costUsd, 0);
  try {
    if (todo.length > 0) {
      // Claude Code's own text is cached by whichever call comes first. Pay for that outside the comparison.
      const warmUp = await ask(workspaces.plain, "Reply with the single word: ready", model);
      spent += warmUp.costUsd;
      console.log(`Warm-up call, not counted: $${warmUp.costUsd.toFixed(4)}`);
    }
    for (const { task, run, sides } of todo) {
      if (spent >= maxCost) {
        console.log(`\nReached the $${maxCost} limit. To continue, raise --max-cost:\n${resume}`);
        break;
      }
      for (const side of sides) {
        workspaces[side].prepare(task);
        const { text, ...measured } = await ask(workspaces[side], task.prompt, model);
        const passed = task.kind === "fix" ? workspaces[side].fixWorks(task) : gradeAnswer(task, text);
        const call: Call = { task: task.id, kind: task.kind, side, run, passed, ...measured };
        calls.push(call);
        appendFileSync(path, `${JSON.stringify(call)}\n`);
        spent += call.costUsd;
        console.log(`${task.id.padEnd(20)} ${side.padEnd(5)} ${passed ? "pass" : "FAIL"}  $${call.costUsd.toFixed(4)}  ${(call.durationMs / 1000).toFixed(1)}s  total $${spent.toFixed(2)}`);
      }
    }
  } catch (error) {
    console.error(`\nStopped: ${(error as Error).message}\nFinished calls are saved. To continue:\n${resume}`);
    process.exitCode = 1;
  }

  const wanted = new Set(plan.map(({ task, run }) => `${task.id}#${run}`));
  // Judged against the full set, so a short trial run never gets a verdict.
  const report = buildReport(calls.filter((call) => wanted.has(`${call.task}#${call.run}`)), TASKS.length * repeat);
  if (report) console.log(`\n${formatReport(report)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`Error: ${(error as Error).message}`);
    process.exit(1);
  });
}
