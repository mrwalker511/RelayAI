import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatLocalReport, matchModel, signTest } from "./local.mjs";
import type { LocalCall } from "./local.mjs";
import { Workspace } from "./run.mjs";
import { gradeAnswer, REVIEW_TASKS } from "./tasks.mjs";

const QWEN = "Qwen/Qwen3-8B-GGUF:Q4_K_M";
const GEMMA = "ggml-org/gemma-4-E4B-it-GGUF:Q4_K_M";
const temp = mkdtempSync(join(tmpdir(), "relay-bench-local-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("all 12 reviews apply, show four functions, and accept only the one with the bug", () => {
  const workspace = new Workspace(join(temp, "project"), "plain");
  assert.equal(new Set(REVIEW_TASKS.map((task) => task.id)).size, 12);
  for (const task of REVIEW_TASKS) {
    workspace.prepare(task);
    const names = [task.bug, ...task.harmless].map((edit) => edit.inFunction);
    assert.equal(new Set(names).size, 4, task.id);
    assert.deepEqual(names.filter((name) => gradeAnswer(task, `ANSWER: ${name}`)), [task.bug.inFunction], task.id);
  }
});

test("part of a model name is enough when only one model matches", () => {
  assert.equal(matchModel("gemma4", [QWEN, GEMMA]), GEMMA);
  assert.equal(matchModel("qwen3", [QWEN, GEMMA]), QWEN);
  assert.throws(() => matchModel("gguf", [QWEN, GEMMA]), /several models/);
  assert.throws(() => matchModel("llama", [QWEN, GEMMA]), /No model matches "llama"/);
});

test("the sign test gives the known values", () => {
  assert.equal(signTest(0, 0), 1);
  assert.equal(signTest(3, 3), 1);
  assert.equal(signTest(5, 0), 0.0625);
  assert.equal(signTest(6, 0), 0.03125);
});

test("the report only calls a gap real when luck is an unlikely reason", () => {
  const made = (model: string, passes: number): LocalCall[] => Array.from({ length: 12 }, (_, i) => ({
    model, thinking: "on", task: `t${i}`, run: 0, passed: i < passes, failure: null, durationMs: 1000, promptMs: 1, outputMs: 1, outputTokens: 1, reply: ""
  }));
  const setups = ["a", "b", "c"].map((model) => ({ model, thinking: "on" }));
  const calls = [...made("a", 12), ...made("b", 9), ...made("c", 5)];
  const report = formatLocalReport(calls, setups, 36);
  assert.match(report, /b, thinking on did a little worse, but that could be luck/);
  assert.match(report, /c, thinking on did worse, and luck is an unlikely reason/);
  assert.match(formatLocalReport(calls, setups, 48), /do not compare the setups yet/);
});

test("a run compares models with thinking on and off, one loaded at a time, and resumes", async () => {
  const log: string[] = [];
  const loaded = new Set([GEMMA]);
  let broken = true;
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => { text += chunk; });
    req.on("end", () => {
      if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [QWEN, GEMMA].map((id) => ({ id, status: { value: loaded.has(id) ? "loaded" : "unloaded" } })) }));
        return;
      }
      const body = JSON.parse(text);
      if (req.url === "/models/unload?wait=1") {
        loaded.delete(body.model);
        log.push(`unload ${body.model}`);
        res.end('{"success":true}');
        return;
      }
      loaded.add(body.model);
      const thinking = body.chat_template_kwargs.enable_thinking;
      const prompt: string = body.messages[0].content;
      log.push(`${body.model} ${thinking} ${loaded.size}`);
      if (broken && body.model === GEMMA) {
        res.writeHead(500).end("crashed");
        return;
      }
      // Finds the bug in the first review only while thinking. Gemma never answers the second one.
      const second = prompt.includes("usage.inputTokens + usage.cachedInputTokens;");
      const answer = second && body.model === GEMMA ? "" : `ANSWER: ${thinking ? "isLikelySecret" : "renderNewFile"}`;
      const event = (data: object): string => `data: ${JSON.stringify(data)}\n\n`;
      res.end(event({ choices: [{ delta: answer ? { content: answer } : { reasoning_content: "hm" }, finish_reason: "stop" }] }) +
        event({ choices: [], usage: { prompt_tokens: 10, completion_tokens: thinking ? 900 : 9 }, timings: { prompt_ms: 5, predicted_ms: 50 } }) + "data: [DONE]\n\n");
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const results = join(temp, "local.jsonl");
  const bench = (...args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./local.mts", import.meta.url)), ...args], {
      env: { ...process.env, LLAMA_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` }
    });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    child.on("close", (code) => done({ code, out }));
  });
  try {
    assert.match((await bench()).out, /The server offers:\n  Qwen/);
    assert.match((await bench("--models", "qwen3,gemma4")).out, /48 calls[\s\S]*Nothing was sent/);
    assert.equal(log.length, 0);

    const args = ["--run", "--models", "qwen3,gemma4", "--limit", "2", "--results", results];
    const first = await bench(...args);
    assert.equal(first.code, 1, first.out);
    assert.match(first.out, /Stopped: [\s\S]*llama-server returned 500/);
    assert.match(first.out, /Only 4 of 8 calls are done/);

    // Gemma was loaded at the start, and Qwen before Gemma's turn.
    assert.deepEqual(log.filter((line) => line.startsWith("unload")), [`unload ${GEMMA}`, `unload ${QWEN}`]);

    broken = false;
    log.length = 0;
    const second = await bench(...args);
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /gemma-4-E4B-it-GGUF:Q4_K_M, thinking on \| 1 of 2 \| 1 \|/);
    assert.match(second.out, /gemma-4-E4B-it-GGUF:Q4_K_M, thinking off \| 0 of 2 \| 1 \|/);
    assert.match(second.out, /Qwen3-8B-GGUF:Q4_K_M, thinking on \| 1 of 2 \| 0 \|.*\| 900 \|/);
    // Each setup: one warm-up and two reviews, never with two models loaded.
    assert.deepEqual(log, [...Array(3).fill(`${GEMMA} true 1`), ...Array(3).fill(`${GEMMA} false 1`)]);
    assert.equal(readFileSync(results, "utf8").trim().split("\n").length, 1 + 8);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
