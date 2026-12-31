import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { appendAuditEvent } from "../audit/audit-log.js";
import { readRelayWorkspace } from "../workspace-context.js";
import { saveRecording, textPart } from "../audit/recording.js";
import { DEFAULT_RELAY_CONFIG } from "../config/relay-config.js";
import { createDashboardSource } from "./dashboard-data.js";

function workspace(): { cwd: string; log: string } {
  const cwd = mkdtempSync(join(tmpdir(), "relay-dashboard-"));
  spawnSync("git", ["init"], { cwd });
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  return { cwd, log: join(cwd, ".relay", "audit.log") };
}

const line = (fields: Record<string, unknown>): string =>
  JSON.stringify({ ts: "2026-12-01T10:00:00.000Z", v: 1, session_id: "s1", ...fields }) + "\n";

test("dashboard shows no numbers, not zeros, for an empty log", () => {
  const { cwd } = workspace();
  const data = createDashboardSource({ cwd, inputCostPerMillion: 3 })();
  assert.equal(data.cache.measured, null);
  assert.equal(data.cache.stable_part, null);
  assert.equal(data.speed, null);
  assert.equal(data.savings, null);
  assert.deepEqual(data.activity, []);
  assert.ok(data.context && data.context.total > 0);
});

test("dashboard does not create .relay and says how to set it up", () => {
  const cwd = mkdtempSync(join(tmpdir(), "relay-dashboard-bare-"));
  const data = createDashboardSource({ cwd })();
  assert.equal(data.status.level, "warning");
  assert.equal(data.status.command, "relay init");
  assert.equal(data.context, null);
  assert.equal(spawnSync("test", ["-e", join(cwd, ".relay")]).status, 1);
});

test("dashboard skips damaged lines and lines that are not events", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, `not json\nnull\n42\n[]\n{"event":"ask"}\n{"truncated":\n${line({ event: "session_start" })}`);
  const data = createDashboardSource({ cwd })();
  assert.deepEqual(data.activity.map((a) => a.type), ["session_start"]);
});

test("dashboard reads old entries that lack the newer fields", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({ event: "ask", provider: "claude", budget_tokens: 1200 }) + line({ event: "gc_run" }));
  const data = createDashboardSource({ cwd })();
  assert.equal(data.speed, null);
  assert.equal(data.cache.stable_part, null);
  assert.equal(data.savings, null);
  assert.equal(data.activity[1].result, "claude");
  assert.deepEqual(data.activity[1].input, { tokens: 1200, measured: false });
  assert.equal(data.activity[1].reused_share, null);
});

test("dashboard keeps measured figures empty for calls without usage", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({ event: "ask", provider: "llama.cpp", provider_exit_code: 0, duration_ms: 2500, prefix_stable: false }));
  const data = createDashboardSource({ cwd })();
  assert.equal(data.cache.measured, null);
  assert.equal(data.savings, null);
  assert.equal(data.cache.stable_part, "first_call");
  assert.deepEqual(data.speed?.recent.map((c) => c.ms), [2500]);
});

test("dashboard reports measured reuse, stability and a failed call", () => {
  const { cwd, log } = workspace();
  const usage = { usage_source: "provider", usage_output_tokens: 10, prefix_stable: true, duration_ms: 1500 };
  writeFileSync(log,
    line({ event: "ask", provider: "llama.cpp", usage_input_tokens: 1000, usage_cached_input_tokens: 0, ...usage })
    + line({ event: "ask", provider: "llama.cpp", usage_input_tokens: 100, usage_cached_input_tokens: 900, ...usage })
    + line({ event: "ask", provider: "llama.cpp", provider_exit_code: 1 }));
  const data = createDashboardSource({ cwd, inputCostPerMillion: 10 })();
  assert.equal(data.cache.measured?.last_call_share, 0.9);
  assert.equal(data.cache.measured?.overall_share, 0.45);
  assert.equal(data.savings?.reused_tokens, 900);
  assert.equal(data.savings?.cost?.price_per_million, 10);
  assert.equal(data.status.level, "problem");
  assert.equal(data.status.reason, "The last call to llama.cpp failed with exit code 1.");
});

test("dashboard follows the log through rotation", () => {
  const { cwd, log } = workspace();
  const read = createDashboardSource({ cwd });
  for (let i = 0; i < 5; i++) appendAuditEvent(log, { event: "ask", session_id: "s1", budget_tokens: i }, 5);
  assert.equal(read().activity.length, 5);
  appendAuditEvent(log, { event: "session_end", session_id: "s1" }, 5);
  const data = read();
  assert.equal(data.activity.length, 5);
  assert.equal(data.activity[0].type, "session_end");
});

test("dashboard rereads the git context at most every 10 seconds", () => {
  const { cwd, log } = workspace();
  let time = 0;
  let reads = 0;
  const read = createDashboardSource({ cwd, now: () => time, readWorkspace: (o) => { reads++; return readRelayWorkspace(o); } });
  read();
  appendFileSync(log, line({ event: "session_start" }));
  time = 9_999;
  assert.equal(read().activity.length, 1);
  assert.equal(reads, 1);
  time = 10_000;
  read();
  assert.equal(reads, 2);
});

test("dashboard data never includes prompts, diffs, files or memory", () => {
  const { cwd, log } = workspace();
  writeFileSync(join(cwd, "app.ts"), "const SECRET_FILE_TEXT = 1;\n");
  writeFileSync(join(cwd, ".relay", "memory", "semantic-state.json"), "SECRET_STATE_TEXT {");
  writeFileSync(log, line({ event: "ask", prompt: "SECRET_PROMPT_TEXT", diff: "SECRET_DIFF_TEXT" }) + line({ event: "gc_run", command: "SECRET_COMMAND" }));
  const data = createDashboardSource({ cwd })();
  assert.doesNotMatch(JSON.stringify(data), /SECRET_/);
});

const detail = (groups: Array<{ title: string; rows: Array<{ label: string; value: string }> }>, title: string) =>
  Object.fromEntries(groups.find((g) => g.title === title)?.rows.map((r) => [r.label, r.value]) ?? []);

test("dashboard groups the details of a measured call", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({
    event: "ask", route: "provider", provider: "llama.cpp", model: null, provider_exit_code: 0, duration_ms: 1500, prompt_chars: 42,
    usage_source: "provider", usage_input_tokens: 100, usage_cached_input_tokens: 900, usage_cache_creation_tokens: 0, usage_output_tokens: 12,
    static_block_tokens: 435, state_layer_tokens: 500, dynamic_input_tokens: 65, budget_tokens: 1000, budget_status: "ok",
    prefix_stable: true, prefix_hash: "a".repeat(64)
  }));
  const { id, details } = createDashboardSource({ cwd, inputCostPerMillion: 10 })().activity[0];
  assert.match(id, /ask/);
  assert.deepEqual(detail(details, "Call"), {
    Provider: "llama.cpp", Model: "Provider default", Route: "Sent to a provider", Outcome: "Succeeded", Duration: "1.5 s",
    "Your prompt": "42 characters"
  });
  assert.deepEqual(detail(details, "Tokens used"), {
    "Input, total": "1,000", "Reused from cache": "900", "Newly read": "100", Answer: "12", "Share reused": "90%"
  });
  assert.equal(detail(details, "Cost")["Saved at $10 per million"], "$0.0081");
  assert.equal(detail(details, "Context").Total, "1,000");
  assert.equal(detail(details, "Stable part")["Prefix hash"], "a".repeat(64));
  assert.equal(details.find((g) => g.title === "Tokens used")?.basis, "measured");
});

test("dashboard details leave out what an entry does not record", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({ event: "mcp_call", tool: "get_token_budget", ok: false, duration_ms: 20 }) + line({ event: "session_end" }));
  const [ended, call] = createDashboardSource({ cwd })().activity;
  assert.deepEqual(ended.details.map((g) => g.title), ["Session"]);
  assert.deepEqual(call.details.map((g) => g.title), ["Call", "Session"]);
  assert.equal(detail(call.details, "Call").Outcome, "Failed");
});

test("dashboard reports each health check and the recent trend", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({ event: "ask", budget_tokens: 10 })
    + line({ event: "ask", budget_tokens: 20, usage_source: "provider", usage_input_tokens: 5, usage_cached_input_tokens: 15 }));
  const data = createDashboardSource({ cwd })();
  assert.deepEqual(data.checks.map((c) => c.id), ["config", "token_budget", "git_delta", "session", "prefix", "semantic_state"]);
  assert.deepEqual(data.cache.measured?.recent.map((r) => r.share), [0.75]);
});

test("a call's details show reading and writing time only when recorded", () => {
  const { cwd, log } = workspace();
  const usage = { event: "ask", provider: "llama.cpp", usage_source: "provider", usage_input_tokens: 100 };
  writeFileSync(log, line(usage) + line({ ...usage, usage_prompt_ms: 250, usage_output_ms: 4500 }));
  const times = createDashboardSource({ cwd })().activity.map((a) => a.details.find((g) => g.title === "Time in the model")?.rows);
  assert.deepEqual(times, [
    [{ label: "Reading the prompt", value: "250 ms" }, { label: "Writing the answer", value: "4.5 s" }],
    undefined
  ]);
});

test("dashboard explains why a call failed and what to try", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({ event: "ask", provider: "llama.cpp", provider_exit_code: 1, provider_failure: "unreachable" }));
  const data = createDashboardSource({ cwd })();
  assert.equal(data.status.level, "problem");
  assert.match(data.status.reason, /llama-server could not be reached/);
  assert.match(data.status.advice ?? "", /LLAMA_API_URL/);
  assert.match(detail(data.activity[0].details, "What went wrong")["Try this"], /LLAMA_API_URL/);
});

test("dashboard ignores a failure reason it does not know", () => {
  const { cwd, log } = workspace();
  writeFileSync(log, line({ event: "ask", provider: "x", provider_exit_code: 3, provider_failure: "SECRET_TEXT" }));
  const data = createDashboardSource({ cwd })();
  assert.doesNotMatch(JSON.stringify(data), /SECRET/);
  assert.equal(data.activity[0].result, "x failed with exit code 3");
});

test("dashboard compares a call with the one before it in the same session and names what changed", () => {
  const { cwd, log } = workspace();
  const parts = { project_rules: "a", domain_context: "b", semantic_state: "c", file_index: "d" };
  const call = { event: "ask", usage_source: "provider", prefix_stable: true };
  writeFileSync(log,
    line({ ...call, duration_ms: 1000, usage_input_tokens: 100, dynamic_input_tokens: 50, prefix_parts: parts })
    + line({ ...call, session_id: "other", duration_ms: 9000, usage_input_tokens: 1, prefix_parts: {} })
    + line({ ...call, duration_ms: 3100, usage_input_tokens: 1000, dynamic_input_tokens: 50, prefix_stable: false, prefix_parts: { ...parts, domain_context: "x" } }));
  const data = createDashboardSource({ cwd })();
  assert.deepEqual(detail(data.activity[0].details, "Compared with the last successful call"), {
    Time: "2.1 s slower", "Newly read tokens": "900 more", "Prompt, diff and output": "The same", "Stable part": "Changed: trunk.md"
  });
  assert.equal(data.activity[2].details.some((g) => g.title.startsWith("Compared")), false);
  assert.equal(data.cache.stable_part, "changed");
  assert.equal(data.cache.changed_parts, "trunk.md");
});

test("dashboard does not compare a call with one that failed", () => {
  const { cwd, log } = workspace();
  const call = { event: "ask", provider: "p" };
  writeFileSync(log,
    line({ ...call, provider_exit_code: 0, duration_ms: 2000 })
    + line({ ...call, provider_exit_code: 1, duration_ms: 10 })
    + line({ ...call, provider_exit_code: 0, duration_ms: 3000 }));
  const { activity } = createDashboardSource({ cwd })();
  assert.equal(detail(activity[0].details, "Compared with the last successful call").Time, "1.0 s slower");
});

test("dashboard groups calls by session, newest first, and leaves out sessions without calls", () => {
  const { cwd, log } = workspace();
  const at = (minute: number) => ({ ts: `2026-12-01T10:0${minute}:00.000Z` });
  writeFileSync(log,
    line({ ...at(0), event: "session_start", session_id: "empty" })
    + line({ ...at(1), event: "session_start" })
    + line({ ...at(2), event: "ask", provider: "p", provider_exit_code: 0, usage_source: "provider", usage_input_tokens: 25, usage_cached_input_tokens: 75 })
    + line({ ...at(3), event: "mcp_call", tool: "t", ok: true, session_id: "s2" })
    + line({ ...at(4), event: "ask", provider: "p", provider_exit_code: 1 }));
  const { activity, sessions } = createDashboardSource({ cwd })();
  assert.deepEqual(activity.map((r) => [r.session, r.type]), [["s1", "ask"], ["s1", "ask"], ["s1", "session_start"], ["s2", "mcp_call"]]);
  assert.deepEqual(sessions[0], {
    key: "s1", source: "relay", started: "2026-12-01T10:01:00.000Z", calls: 2, failed: 1, input_tokens: 100, reused_share: 0.75
  });
});

test("dashboard offers a recorded call's text by id and nothing else", () => {
  const { cwd, log } = workspace();
  const relayDir = join(cwd, ".relay");
  const config = { ...DEFAULT_RELAY_CONFIG, recording: { enabled: true, maxCalls: 5 } };
  const saved = saveRecording(relayDir, config, [textPart("Question", "why  is it\nslow?"), textPart("Answer", "because")]);
  writeFileSync(log, line({ event: "ask", provider: "p", ...saved }) + line({ event: "ask", provider: "p", recording_id: "../../config" }));
  const source = createDashboardSource({ cwd });
  const [bad, good] = source().activity;
  assert.equal(good.preview, "why is it slow?");
  assert.equal(source.readText(good.text_id!)?.[1].text, "because");
  assert.equal(bad.text_id, null);
  assert.equal(source.readText("../config"), null);
  rmSync(join(relayDir, "recordings"), { recursive: true });
  assert.equal(source().activity[1].text_id, null);
});
