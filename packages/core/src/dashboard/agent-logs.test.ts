import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDashboardSource } from "./dashboard-data.js";

// Shapes taken from Claude Code 2.1 and Codex 0.180 logs.
const lines = (entries: unknown[]): string => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
const at = (second: number): string => `2026-12-01T10:00:0${second}.000Z`;

function withHomes(fn: (homes: { cwd: string; claude: string; codex: string }) => void): void {
  const root = mkdtempSync(join(tmpdir(), "relay-agents-"));
  const cwd = join(root, "my.project");
  const claude = join(root, "claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const codex = join(root, "codex", "sessions", "2026", "12", "01");
  for (const dir of [cwd, claude, codex]) mkdirSync(dir, { recursive: true });
  const before = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME };
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
  process.env.CODEX_HOME = join(root, "codex");
  try {
    fn({ cwd, claude, codex });
  } finally {
    for (const [name, value] of [["CLAUDE_CONFIG_DIR", before.claude], ["CODEX_HOME", before.codex]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const reply = (second: number, content: unknown, usage: object, id = "m1") =>
  ({ type: "assistant", timestamp: at(second), message: { id, model: "model-a", content: [content], usage } });

const claudeLog = [
  { type: "user", uuid: "u0", timestamp: at(0), message: { content: "<command-name>/clear</command-name>" } },
  { type: "user", isMeta: true, uuid: "x", timestamp: at(0), message: { content: "SECRET meta" } },
  { type: "user", uuid: "u1", timestamp: at(1), origin: { kind: "human" }, message: { content: "fix it<system-reminder>noise</system-reminder>" } },
  reply(2, { type: "text", text: "Looking." }, { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 10, output_tokens: 1 }),
  reply(3, { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }, { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 10, output_tokens: 7 }),
  { type: "user", uuid: "u2", timestamp: at(4), message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.ts" }] } },
  reply(5, { type: "text", text: "Done." }, { input_tokens: 0, cache_read_input_tokens: 100, output_tokens: 3 }, "m2")
];

test("Claude Code turns show the question, answer, tools and usage counted once per request", () => withHomes(({ cwd, claude }) => {
  writeFileSync(join(claude, "abc.jsonl"), lines(claudeLog) + "{half a line");
  const source = createDashboardSource({ cwd, agentLogs: true });
  const { activity, sessions } = source();
  assert.equal(activity.length, 1);
  assert.deepEqual({ ...activity[0], details: undefined }, {
    id: "claude|abc|u1", ts: at(1), type: "claude", session: "claude|abc", preview: "fix it", text_id: "claude|abc|u1",
    result: "model-a, 1 tool call", failed: false, duration_ms: 4000, input: { tokens: 200, measured: true }, reused_share: 0.9, details: undefined
  });
  assert.equal(sessions[0].source, "claude");
  assert.deepEqual(source.readText("claude|abc|u1")?.map((p) => p.text), ["fix it", "Looking.\n\nDone.", '1. Bash\n{"command":"ls"}\n\nResult:\na.ts']);
}));

test("Codex turns come only from this folder and skip the context Codex adds", () => withHomes(({ cwd, codex }) => {
  const item = (second: number, payload: object) => ({ timestamp: at(second), type: "response_item", payload });
  const count = (second: number, total: number) => ({ timestamp: at(second), type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: total }, last_token_usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5 } } } });
  const log = (folder: string) => lines([
    { timestamp: at(0), type: "session_meta", payload: { cwd: folder } },
    { timestamp: at(0), type: "turn_context", payload: { model: "model-b" } },
    item(0, { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] }),
    item(1, { type: "message", role: "user", content: [{ type: "input_text", text: "run it" }] }),
    item(2, { type: "function_call", name: "exec_command", arguments: "{}", call_id: "c1" }),
    item(3, { type: "function_call_output", call_id: "c1", output: "hi" }),
    count(3, 100), count(3, 100),
    item(4, { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }),
    count(4, 200)
  ]);
  writeFileSync(join(codex, "rollout-a.jsonl"), log(cwd));
  writeFileSync(join(codex, "rollout-b.jsonl"), log("/somewhere/else"));
  const { activity } = createDashboardSource({ cwd, agentLogs: true })();
  assert.equal(activity.length, 1);
  assert.equal(activity[0].preview, "run it");
  assert.equal(activity[0].result, "model-b, 1 tool call");
  assert.deepEqual([activity[0].input?.tokens, activity[0].reused_share, activity[0].duration_ms], [200, 0.8, 3000]);
}));

test("agent logs are left alone unless asked for, and new turns appear", () => withHomes(({ cwd, claude }) => {
  const path = join(claude, "abc.jsonl");
  writeFileSync(path, lines(claudeLog));
  assert.equal(createDashboardSource({ cwd })().activity.length, 0);
  let now = 0;
  const source = createDashboardSource({ cwd, agentLogs: true, now: () => now });
  assert.equal(source().activity.length, 1);
  appendFileSync(path, lines([{ type: "user", uuid: "u9", timestamp: at(6), message: { content: "next" } }, reply(7, { type: "text", text: "Yes." }, {}, "m9")]));
  now += 5_000;
  assert.deepEqual(source().activity.map((r) => r.preview), ["next", "fix it"]);
}));
