#!/usr/bin/env tsx
/**
 * pnpm run bench:local -- --models qwen3,gemma4 [--run] [--thinking on,off]
 *                         [--repeat 1] [--limit 12] [--results file.jsonl]
 *
 * Gives the same code reviews to models on your llama-server, with thinking on and off,
 * and compares how many planted bugs each finds and how long it takes. Without --run it
 * only prints the plan. Nothing leaves your network. See docs/BENCHMARKS.md.
 */

import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readAuditLog } from "../../packages/core/dist/index.js";
import { git, positive, readResults, RELAY, REPO, start, Workspace } from "./run.mjs";
import { gradeAnswer, REVIEW_TASKS, TASKS_VERSION } from "./tasks.mjs";

const URL_BASE = (process.env.LLAMA_API_URL || "http://localhost:8080").replace(/\/+$/, "");
/** Outcomes that say something about the model. Any other failure stops the run. */
const MODEL_FAILURES = ["empty_answer", "timed_out", "context_too_large"];

interface Setup {
  model: string;
  thinking: string;
}

export interface LocalCall extends Setup {
  task: string;
  run: number;
  passed: boolean;
  /** Why there was no answer, such as "timed_out". Null when the model answered. */
  failure: string | null;
  durationMs: number;
  /** Null when the call did not finish, so the server never reported them. */
  promptMs: number | null;
  outputMs: number | null;
  outputTokens: number | null;
  reply: string;
}

interface ServerModel {
  id: string;
  /** Only a server that can load and unload models reports this. */
  status?: { value?: string };
}

async function server<T>(path: string, body?: object): Promise<T> {
  const key = process.env.LLAMA_API_KEY;
  let response: Response;
  try {
    response = await fetch(`${URL_BASE}${path}`, {
      method: body ? "POST" : "GET", signal: AbortSignal.timeout(60_000),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  } catch (error) {
    throw new Error(`Could not reach llama-server at ${URL_BASE} (${(error as Error).message}). Start it, or set LLAMA_API_URL.`);
  }
  if (!response.ok) throw new Error(`llama-server answered ${response.status} to ${path}: ${(await response.text()).slice(0, 300)}`);
  return await response.json() as T;
}

const listModels = async (): Promise<ServerModel[]> => (await server<{ data: ServerModel[] }>("/v1/models")).data;

/** Finds the one model whose name contains the text, ignoring case and punctuation. */
export function matchModel(wanted: string, ids: string[]): string {
  const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const exact = ids.filter((id) => id === wanted);
  const found = exact.length > 0 ? exact : ids.filter((id) => plain(wanted) !== "" && plain(id).includes(plain(wanted)));
  if (found.length === 1) return found[0];
  const list = (found.length > 1 ? found : ids).map((id) => `\n  ${id}`).join("");
  throw new Error(found.length > 1 ? `"${wanted}" matches several models. Use more of the name:${list}` : `No model matches "${wanted}". The server offers:${list}`);
}

/** Two models at once may not fit on the graphics card, which would slow the second one down. */
async function unloadOthers(model: string, tested: string[]): Promise<void> {
  for (const { id, status } of await listModels()) {
    if (id !== model && tested.includes(id) && status?.value === "loaded") await server("/models/unload?wait=1", { model: id });
  }
}

async function ask(workspace: Workspace, prompt: string, { model, thinking }: Setup): Promise<Omit<LocalCall, "task" | "run" | "passed"> & { text: string }> {
  const { stdout, stderr, durationMs } = await start(
    process.execPath, [RELAY, "ask", prompt, "--provider", "llama.cpp", "--measure"], workspace.project, "",
    { LLAMA_API_URL: URL_BASE, LLAMA_MODEL: model, LLAMA_THINKING: thinking }
  );
  const event = readAuditLog(join(workspace.project, ".relay/audit.log")).filter((e) => e.event === "ask").at(-1);
  const failure = event?.provider_exit_code === 0 ? null : String(event?.provider_failure ?? "unknown");
  if (failure !== null && !MODEL_FAILURES.includes(failure)) throw new Error(stderr.trim().slice(-500) || `relay ask failed: ${failure}`);
  const amount = (key: string): number | null => (typeof event?.[key] === "number" ? event[key] : null);
  return {
    model, thinking, failure, durationMs, text: failure === null ? stdout : "", reply: stdout.slice(-600),
    promptMs: amount("usage_prompt_ms"), outputMs: amount("usage_output_ms"), outputTokens: amount("usage_output_tokens")
  };
}

/** How likely a split at least this uneven is by luck alone, if both sides were equally good. */
export function signTest(wins: number, losses: number): number {
  const n = wins + losses;
  let ways = 1;
  let total = 0;
  for (let k = 0; k <= Math.min(wins, losses); k++) {
    total += ways;
    ways = ways * (n - k) / (k + 1);
  }
  return Math.min(1, 2 * total / 2 ** n);
}

const name = ({ model, thinking }: Setup): string => `${model}, thinking ${thinking}`;

export function formatLocalReport(calls: LocalCall[], setups: Setup[], expected: number): string {
  const rows = setups.map((setup) => {
    const own = calls.filter((call) => name(call) === name(setup));
    const average = (read: (call: LocalCall) => number | null): number | null => {
      const values = own.map(read).filter((value) => value !== null);
      return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    return {
      label: name(setup), own, found: own.filter((call) => call.passed).length,
      noAnswer: own.filter((call) => call.failure !== null).length,
      time: average((c) => c.durationMs) ?? 0, reading: average((c) => c.promptMs), writing: average((c) => c.outputMs), tokens: average((c) => c.outputTokens)
    };
  }).filter((row) => row.own.length > 0).sort((a, b) => b.found / b.own.length - a.found / a.own.length || a.time - b.time);
  if (rows.length === 0) return "No finished calls yet.";

  const seconds = (ms: number | null): string => (ms === null ? "unknown" : `${(ms / 1000).toFixed(1)}s`);
  const lines = [
    "| Setup | Bugs found | No answer | Average time | Reading | Writing | Tokens written |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${r.label} | ${r.found} of ${r.own.length} | ${r.noAnswer} | ${seconds(r.time)} | ${seconds(r.reading)} | ${seconds(r.writing)} | ${r.tokens === null ? "unknown" : Math.round(r.tokens)} |`),
    ""
  ];
  if (calls.length < expected) return [...lines, `Only ${calls.length} of ${expected} calls are done, so do not compare the setups yet.`].join("\n");

  const [best, ...others] = rows;
  const score = (own: LocalCall[], task: string): number => own.filter((call) => call.task === task && call.passed).length;
  const tasks = [...new Set(calls.map((call) => call.task))];
  lines.push(`Most bugs found: ${best.label}.`);
  for (const other of others) {
    const gaps = tasks.map((task) => score(best.own, task) - score(other.own, task));
    const wins = gaps.filter((gap) => gap > 0).length;
    const losses = gaps.filter((gap) => gap < 0).length;
    const quality = wins === losses ? "did equally well" : signTest(wins, losses) < 0.05 ? "did worse, and luck is an unlikely reason" : "did a little worse, but that could be luck";
    lines.push(`- ${other.label} ${quality} (ahead on ${losses} tasks, behind on ${wins}). Its average time was ${(other.time / best.time).toFixed(1)}x as long.`);
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      run: { type: "boolean", default: false }, models: { type: "string" }, thinking: { type: "string", default: "on,off" },
      repeat: { type: "string", default: "1" }, limit: { type: "string", default: String(REVIEW_TASKS.length) }, results: { type: "string" }
    }
  });
  const split = (text: string): string[] => [...new Set(text.split(",").map((part) => part.trim()).filter(Boolean))];
  const ids = (await listModels()).map((model) => model.id);
  if (!values.models) throw new Error(`Choose models with --models, separated by commas. Part of a name is enough. The server offers:${ids.map((id) => `\n  ${id}`).join("")}`);
  const models = [...new Set(split(values.models).map((wanted) => matchModel(wanted, ids)))];
  const modes = split(values.thinking);
  if (modes.length === 0 || modes.some((mode) => mode !== "on" && mode !== "off")) throw new Error("--thinking must be on, off, or on,off.");
  const repeat = positive("repeat", values.repeat);
  const tasks = REVIEW_TASKS.slice(0, positive("limit", values.limit));
  const setups: Setup[] = models.flatMap((model) => modes.map((thinking) => ({ model, thinking })));
  const expected = setups.length * tasks.length * repeat;

  console.log(`${tasks.length} code reviews, ${repeat} time(s) each, for ${setups.length} setups: ${expected} calls.`);
  for (const setup of setups) console.log(`  ${name(setup)}`);
  if (!values.run) {
    console.log("\nNothing was sent to a model. Add --run to start.");
    return;
  }

  if (!existsSync(RELAY)) throw new Error("Relay is not built. Run: pnpm build");
  const settings = {
    kind: "local", tasksVersion: TASKS_VERSION,
    relay: git(REPO, "rev-parse", "--short", "HEAD") + (git(REPO, "status", "--porcelain", "--", "packages") ? " with local changes" : "")
  };
  const path = resolve(values.results ?? join(REPO, ".relay/bench", `local-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`));
  const calls = readResults<LocalCall, typeof settings>(path, settings);
  const resume = `pnpm run bench:local -- --run --models "${models.join(",")}" --thinking ${modes.join(",")} --repeat ${repeat} --limit ${tasks.length} --results "${path}"`;
  console.log(`Results: ${path}`);

  const temp = mkdtempSync(join(tmpdir(), "relay-bench-"));
  process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      console.log(`\nStopped. To continue:\n${resume}`);
      process.exit(130);
    });
  }

  const wanted = tasks.flatMap((task) => Array.from({ length: repeat }, (_, run) => ({ task, run })));
  const isDone = (setup: Setup, task: string, run: number): boolean => calls.some((call) => name(call) === name(setup) && call.task === task && call.run === run);
  try {
    const workspace = new Workspace(join(temp, "project"), "relay", "hierarchical");
    // One setup at a time: switching between them would throw away the server's cached prompt.
    for (const setup of setups) {
      const todo = wanted.filter(({ task, run }) => !isDone(setup, task.id, run));
      if (todo.length === 0) continue;
      console.log(`\n${name(setup)}`);
      await unloadOthers(setup.model, models);
      workspace.prepare(todo[0].task);
      const warmUp = await ask(workspace, "Reply with the single word: ready", setup);
      console.log(`  warm-up, not counted  ${(warmUp.durationMs / 1000).toFixed(1)}s`);
      for (const { task, run } of todo) {
        workspace.prepare(task);
        const { text, ...measured } = await ask(workspace, task.prompt, setup);
        const call: LocalCall = { task: task.id, run, passed: gradeAnswer(task, text), ...measured };
        calls.push(call);
        appendFileSync(path, `${JSON.stringify(call)}\n`);
        console.log(`  ${task.id.padEnd(18)} ${call.passed ? "found " : "MISSED"}  ${(call.durationMs / 1000).toFixed(1)}s${call.failure ? `  (${call.failure})` : ""}`);
      }
    }
  } catch (error) {
    console.error(`\nStopped: ${(error as Error).message}\nFinished calls are saved. To continue:\n${resume}`);
    process.exitCode = 1;
  }
  const finished = calls.filter((call) => setups.some((setup) => name(setup) === name(call)) && wanted.some(({ task, run }) => task.id === call.task && run === call.run));
  console.log(`\n${formatLocalReport(finished, setups, expected)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`Error: ${(error as Error).message}`);
    process.exit(1);
  });
}
