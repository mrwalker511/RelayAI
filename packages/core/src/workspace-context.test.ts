import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { readRelayWorkspace, summarizeContextHealth } from "./workspace-context.js";

function tempWorkspace(): string {
  return mkdtempSync(join(tmpdir(), "relay-workspace-context-test-"));
}

function tempGitWorkspace(): string {
  const cwd = tempWorkspace();
  spawnSync("git", ["init"], { cwd, encoding: "utf8" });
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src", "app.ts"), "export const app = true;\n");
  spawnSync("git", ["add", "src/app.ts"], { cwd, encoding: "utf8" });
  return cwd;
}

test("readRelayWorkspace falls back cleanly without Relay files", () => {
  const snapshot = readRelayWorkspace({ cwd: tempWorkspace(), prompt: "inspect" });

  assert.equal(snapshot.config.valid, true);
  assert.equal(snapshot.session.exists, false);
  assert.equal(snapshot.session.base_git_sha, null);
  assert.equal(snapshot.git.base_ref, "HEAD");
  assert.equal(snapshot.state.exists, false);
  assert.equal(snapshot.state.valid_json, true);
  assert.equal(snapshot.budget.status, "ok");
});

test("readRelayWorkspace uses configured token limits", () => {
  const cwd = tempWorkspace();
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({
    tokens: {
      warningLimit: 10,
      requireConfirmationAbove: 20,
      hardLimit: 30
    }
  }));

  const snapshot = readRelayWorkspace({ cwd, prompt: "inspect" });

  assert.equal(snapshot.budget.warning_limit, 10);
  assert.equal(snapshot.budget.confirmation_threshold, 20);
  assert.equal(snapshot.budget.hard_limit, 30);
});

test("summarizeContextHealth reports corrupted session", () => {
  const cwd = tempGitWorkspace();
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  writeFileSync(join(cwd, ".relay", "session.json"), "{");

  const health = summarizeContextHealth(readRelayWorkspace({ cwd }));

  assert.equal(health.status, "error");
  assert.equal(health.findings.find((finding) => finding.id === "session")?.status, "error");
});

test("readRelayWorkspace respects files.maxIndex config for included_paths", () => {
  const cwd = tempGitWorkspace();
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({ files: { maxIndex: 1 } }));

  const snapshot = readRelayWorkspace({ cwd });

  assert.ok(snapshot.files.included_path_count <= 1);
  assert.ok(snapshot.files.tracked_path_count >= snapshot.files.included_path_count);
});

test("readRelayWorkspace reads semantic state from memory directory", () => {
  const cwd = tempGitWorkspace();
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  writeFileSync(join(cwd, ".relay", "memory", "semantic-state.json"), JSON.stringify({
    active_target: "src/app.ts",
    current_goal: "verify file reading",
    runtime_errors: [],
    verified_hypotheses: [],
    rejected_hypotheses: [],
    next_actions: [],
    code_changes: []
  }));

  const snapshot = readRelayWorkspace({ cwd });

  assert.equal(snapshot.state.exists, true);
  assert.equal(snapshot.state.valid_json, true);
  assert.equal(snapshot.state.parsed?.current_goal, "verify file reading");
  assert.equal(snapshot.state.parsed?.active_target, "src/app.ts");
});

test("readRelayWorkspace zone_tokens.total is a positive number for a prompt", () => {
  const snapshot = readRelayWorkspace({ cwd: tempWorkspace(), prompt: "hello" });

  assert.ok(snapshot.zone_tokens.total > 0);
  assert.ok(snapshot.zone_tokens.static_block >= 0);
  assert.ok(snapshot.zone_tokens.dynamic_input > 0);
});

test("readRelayWorkspace returns zones with non-empty dynamicInput for a prompt", () => {
  const snapshot = readRelayWorkspace({ cwd: tempWorkspace(), prompt: "test prompt" });

  assert.ok(typeof snapshot.zones.staticBlock === "string");
  assert.ok(typeof snapshot.zones.stateLayer === "string");
  assert.ok(typeof snapshot.zones.dynamicInput === "string");
  assert.ok(snapshot.zones.dynamicInput.includes("test prompt"));
});

test("hierarchical context keeps the static-block prefix stable across different prompts", () => {
  const cwd = tempGitWorkspace();
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  mkdirSync(join(cwd, ".relay", "context", "branches"), { recursive: true });
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({
    context: { hierarchical: true, contextDir: ".relay/context", maxBranches: 3 }
  }));
  writeFileSync(join(cwd, ".relay", "context", "trunk.md"), "# Project Trunk Map\nStable high-level overview.");
  writeFileSync(join(cwd, ".relay", "context", "branches", "tokens.md"), "# Token Budget Branch");
  writeFileSync(join(cwd, ".relay", "context", "branches", "git.md"), "# Git Delta Branch");

  const tokenPrompt = readRelayWorkspace({ cwd, prompt: "how does the token budget and cache limit work?" });
  const gitPrompt = readRelayWorkspace({ cwd, prompt: "explain the git diff and commit delta handling" });

  // The cacheable prefix (static block) must NOT change between prompts.
  assert.equal(tokenPrompt.zones.staticBlock, gitPrompt.zones.staticBlock);
  assert.equal(
    tokenPrompt.prefix.current_zone_hashes.static_block,
    gitPrompt.prefix.current_zone_hashes.static_block
  );

  // Stable trunk lives in the static block; volatile branches do not.
  assert.ok(tokenPrompt.zones.staticBlock.includes("Stable high-level overview."));
  assert.ok(!tokenPrompt.zones.staticBlock.includes("## Branch:"));

  // Prompt-selected branches land in the dynamic input instead.
  assert.ok(tokenPrompt.zones.dynamicInput.includes("## Branch: tokens"));
  assert.ok(gitPrompt.zones.dynamicInput.includes("## Branch: git"));
});

test("summarizeContextHealth returns ok for a valid initialized workspace", () => {
  const cwd = tempGitWorkspace();
  mkdirSync(join(cwd, ".relay", "memory"), { recursive: true });
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({}));

  const health = summarizeContextHealth(readRelayWorkspace({ cwd }));

  assert.equal(health.findings.find(f => f.id === "config")?.status, "ok");
  assert.equal(health.findings.find(f => f.id === "token_budget")?.status, "ok");
});

function commitAll(cwd: string): void {
  const identity = ["-c", "user.email=relay@example.test", "-c", "user.name=Relay Test", "-c", "commit.gpgsign=false"];
  const result = spawnSync("git", [...identity, "commit", "-am", "init"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

test("readRelayWorkspace reports diffs larger than 1 MB", () => {
  const cwd = tempGitWorkspace();
  commitAll(cwd);
  const lines = Array.from({ length: 40_000 }, (_, i) => `export const value${i} = ${i};`);
  writeFileSync(join(cwd, "src", "app.ts"), lines.join("\n"));

  const snapshot = readRelayWorkspace({ cwd });

  assert.ok(snapshot.git.diff.length > 1024 * 1024);
  assert.equal(snapshot.git.diff_present, true);
  assert.equal(snapshot.git.error, null);
  assert.match(snapshot.zones.dynamicInput, /\[modified\] src\/app\.ts/);
});

test("readRelayWorkspace includes new untracked files", () => {
  const cwd = tempGitWorkspace();
  commitAll(cwd);
  writeFileSync(join(cwd, "src", "new.ts"), "export const brandNew = true;\n");

  assert.match(readRelayWorkspace({ cwd }).zones.dynamicInput, /\+export const brandNew = true;/);
});

test("a diff that cannot be read is reported instead of looking like no changes", () => {
  const cwd = tempGitWorkspace();
  commitAll(cwd);
  mkdirSync(join(cwd, ".relay"));
  writeFileSync(join(cwd, ".relay", "session.json"), JSON.stringify({ base_git_sha: "missing-sha" }));

  const snapshot = readRelayWorkspace({ cwd });

  assert.match(snapshot.git.error ?? "", /Unable to read git diff/);
  assert.match(snapshot.zones.dynamicInput, /Unable to read git diff/);
  const finding = summarizeContextHealth(snapshot).findings.find((f) => f.id === "git_delta");
  assert.equal(finding?.status, "warning");
  assert.match(finding?.message ?? "", /Unable to read git diff/);
});

test("readRelayWorkspace applies RELAY_BASE_CONFIG and local overrides", () => {
  const cwd = tempWorkspace();
  mkdirSync(join(cwd, ".relay"));
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({ tokens: { hardLimit: 900 } }));
  const basePath = join(cwd, "base.json");
  writeFileSync(basePath, JSON.stringify({ tokens: { warningLimit: 100, requireConfirmationAbove: 200, hardLimit: 300 } }));

  const previous = process.env["RELAY_BASE_CONFIG"];
  try {
    process.env["RELAY_BASE_CONFIG"] = basePath;
    const { budget } = readRelayWorkspace({ cwd });
    assert.deepEqual([budget.warning_limit, budget.confirmation_threshold, budget.hard_limit], [100, 200, 900]);

    writeFileSync(basePath, "{ nope");
    const broken = readRelayWorkspace({ cwd }).config;
    assert.equal(broken.valid, false);
    assert.match(broken.error ?? "", /RELAY_BASE_CONFIG file .* is not valid JSON/);

    process.env["RELAY_BASE_CONFIG"] = join(cwd, "missing.json");
    writeFileSync(join(cwd, ".relay", "config.json"), "{}");
    const missing = readRelayWorkspace({ cwd }).config;
    assert.equal(missing.valid, true);
    assert.match(missing.warning ?? "", /file not found/);
  } finally {
    if (previous === undefined) delete process.env["RELAY_BASE_CONFIG"];
    else process.env["RELAY_BASE_CONFIG"] = previous;
  }
});

test("readRelayWorkspace reports the limits it enforces for the configured model", () => {
  const cwd = tempWorkspace();
  mkdirSync(join(cwd, ".relay"));
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({ tokens: { provider: "llama.cpp", model: "qwen3" } }));

  const { budget } = readRelayWorkspace({ cwd });

  assert.deepEqual([budget.warning_limit, budget.confirmation_threshold, budget.hard_limit], [64000, 89600, 108800]);
});

test("each problem comes with its own limit and a way to fix it", () => {
  const cwd = tempWorkspace();
  mkdirSync(join(cwd, ".relay"));
  writeFileSync(join(cwd, ".relay", "config.json"), JSON.stringify({ tokens: { warningLimit: 5, requireConfirmationAbove: 10, hardLimit: 90000 } }));
  const { findings } = summarizeContextHealth(readRelayWorkspace({ cwd }));
  assert.match(findings.find((f) => f.id === "token_budget")?.summary ?? "", /confirmation limit of 10 tokens/);
  for (const f of findings.filter((f) => f.status !== "ok")) assert.ok(f.advice, f.id);
});
