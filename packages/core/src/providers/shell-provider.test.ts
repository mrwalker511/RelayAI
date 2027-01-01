import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createShellProvider, resolveProviderName, ShellProvider } from "./shell-provider.js";
import type { RelayConfig } from "../config/relay-config.js";

const baseConfig: RelayConfig = {
  provider: { default: "default" },
  routing: {},
  gc: {
    enabled: true,
    historyTokenLimit: 12000,
    targetSummaryTokens: 500,
    preserveErrors: true,
    preserveDecisions: true,
    preserveCodeChanges: true,
  },
  tokens: {
    provider: "generic",
    model: "default",
    hardLimit: 100000,
    warningLimit: 50000,
    requireConfirmationAbove: 75000,
  },
  files: { maxIndex: 200 },
  context: { hierarchical: false, contextDir: ".relay/context", maxBranches: 3 },
  filter: { enabled: true, maxLines: 300, maxSuccessOccurrences: 3, dedupConsecutive: true, collapseBlankLines: true },
  audit: { enabled: true, maxLines: 10000 },
  recording: { enabled: false, maxCalls: 50 },
};

test("createShellProvider resolves a configured provider command", () => {
  const provider = createShellProvider("local-llm", {
    ...baseConfig,
    provider: {
      default: "local-llm",
      commands: {
        "local-llm": ["llm", "--model", "dev"],
      },
    },
  });

  assert.equal(provider.name, "local-llm");
  assert.equal(provider.commandLine, "llm --model dev");
});

test("createShellProvider rejects unknown providers not in built-in defaults or config", () => {
  assert.throws(() => createShellProvider("missing", baseConfig), /Unknown provider 'missing'/);
});

test("createShellProvider resolves claude from built-in defaults", () => {
  const provider = createShellProvider("claude", baseConfig);
  assert.equal(provider.name, "claude");
  assert.equal(provider.commandLine, "claude");
});

test("createShellProvider error message lists built-in provider names", () => {
  assert.throws(() => createShellProvider("missing", baseConfig), /Built-in providers: claude, openai/);
});

test("ShellProvider.sendPrompt pipes payload to stdin and returns exit code 0", async () => {
  // cat reads stdin and exits 0 — verifies payload is written without hanging
  const provider = new ShellProvider("cat", "cat", []);
  const result = await provider.sendPrompt("hello relay");
  assert.equal(result.exitCode, 0);
});

test("ShellProvider.sendPrompt returns non-zero exit code from process", async () => {
  const provider = new ShellProvider("false", "/bin/sh", ["-c", "cat >/dev/null; exit 42"]);
  const result = await provider.sendPrompt("test payload");
  assert.equal(result.exitCode, 42);
});

test("ShellProvider.sendPrompt captures stdout when capture is enabled", async () => {
  const provider = new ShellProvider("printer", "/bin/sh", ["-c", "cat >/dev/null; printf 'hello-out'"]);
  const result = await provider.sendPrompt("x", { capture: true });
  assert.equal(result.exitCode, 0);
  assert.equal(result.capturedOutput, "hello-out");
});

test("ShellProvider.sendPrompt does not capture stdout by default", async () => {
  const provider = new ShellProvider("printer", "/bin/sh", ["-c", "cat >/dev/null; printf 'hi'"]);
  const result = await provider.sendPrompt("x");
  assert.equal(result.capturedOutput, undefined);
});

test("withMeasure: claude appends json, codex inserts --json after exec, others are no-ops", () => {
  const claude = new ShellProvider("claude", "claude", []);
  assert.equal(claude.withMeasure().commandLine, "claude --output-format json");
  // already configured → unchanged
  const preset = new ShellProvider("claude", "claude", ["--output-format", "stream-json"]);
  assert.equal(preset.withMeasure().commandLine, "claude --output-format stream-json");

  // codex → --json inserted right after exec, idempotent
  const codex = new ShellProvider("codex", "codex", ["exec", "-"]);
  assert.equal(codex.withMeasure().commandLine, "codex exec --json -");
  assert.equal(codex.withMeasure().withMeasure().commandLine, "codex exec --json -");
  const codexPreset = new ShellProvider("codex", "codex", ["exec", "--json", "-"]);
  assert.equal(codexPreset.withMeasure().commandLine, "codex exec --json -");

  // non-claude/codex → unchanged
  const other = new ShellProvider("llm", "llm", ["--model", "dev"]);
  assert.equal(other.withMeasure().commandLine, "llm --model dev");
});

test("ShellProvider delivers {prompt} as a substituted argv element, not via stdin", async () => {
  // printf %s "<payload>" — the payload arrives as an argument, printed verbatim;
  // printf never reads stdin, so this also proves stdin delivery was not required.
  const provider = new ShellProvider("printf", "printf", ["%s", "{prompt}"]);
  const payload = "hello relay placeholder";
  const result = await provider.sendPrompt(payload, { capture: true });
  assert.equal(result.exitCode, 0);
  assert.equal(result.capturedOutput, payload);
});

test("ShellProvider treats a provider stopped by a closed pipe as finished, not failed", async () => {
  const stoppedBy = (signal: string) =>
    new ShellProvider("sh", "sh", ["-c", `kill -${signal} $$`]).sendPrompt("");
  assert.equal((await stoppedBy("PIPE").catch(() => ({ exitCode: -1 }))).exitCode, 0);
  await assert.rejects(() => stoppedBy("TERM"), /terminated by a signal/);
});

test("ShellProvider.sendPrompt rejects when command is not found", async () => {
  const provider = new ShellProvider("nonexistent", "relay-nonexistent-command-xyz", []);
  await assert.rejects(() => provider.sendPrompt("test"), /not found in PATH/);
});

test("createShellProvider rejects user-configured command with shell metacharacters", () => {
  assert.throws(
    () => createShellProvider("evil", {
      ...baseConfig,
      provider: {
        default: "evil",
        commands: { evil: ["sh; rm -rf /"] },
      },
    }),
    /forbidden shell characters/
  );
});

test("createShellProvider rejects user-configured command with pipe character", () => {
  assert.throws(
    () => createShellProvider("piped", {
      ...baseConfig,
      provider: {
        default: "piped",
        commands: { piped: ["cmd | malicious"] },
      },
    }),
    /forbidden shell characters/
  );
});

test("createShellProvider allows user-configured command without metacharacters", () => {
  const provider = createShellProvider("safe", {
    ...baseConfig,
    provider: {
      default: "safe",
      commands: { safe: ["my-llm-cli", "--model", "fast"] },
    },
  });
  assert.equal(provider.name, "safe");
  assert.equal(provider.commandLine, "my-llm-cli --model fast");
});

test("createShellProvider does not validate built-in defaults for metacharacters", () => {
  // Built-in defaults like "ollama" with args are pre-vetted — must not throw
  const provider = createShellProvider("local", baseConfig);
  assert.equal(provider.name, "local");
});

test("resolveProviderName falls back to config default when no name is requested", () => {
  const config = {
    ...baseConfig,
    provider: { default: "local-llm", commands: { "local-llm": ["llm"] } },
  };
  assert.equal(resolveProviderName(undefined, config), "local-llm");
});

test("resolveProviderName treats 'default' as an alias for the configured default", () => {
  const config = {
    ...baseConfig,
    provider: { default: "local-llm", commands: { "local-llm": ["llm"] } },
  };
  assert.equal(resolveProviderName("default", config), "local-llm");
});

test("resolveProviderName keeps a provider literally named 'default' when one is configured", () => {
  const config = {
    ...baseConfig,
    provider: { default: "local-llm", commands: { "local-llm": ["llm"], default: ["other-cli"] } },
  };
  assert.equal(resolveProviderName("default", config), "default");
});

test("resolveProviderName passes explicit provider names through unchanged", () => {
  assert.equal(resolveProviderName("claude", baseConfig), "claude");
});

test("onOutput receives the whole answer even when the reader of our output leaves early", () => {
  const module = JSON.stringify(new URL("./shell-provider.js", import.meta.url).href);
  const answer = "for (let i = 0; i < 20; i++) setTimeout(() => console.log('x'.repeat(999)), i * 15)";
  const script = `
    const { ShellProvider } = await import(${module});
    let size = 0;
    const result = await new ShellProvider("p", process.execPath, ["-e", ${JSON.stringify(answer)}]).sendPrompt("", { onOutput: (c) => { size += c.length; } });
    process.stderr.write(JSON.stringify([result.exitCode, size]));`;
  const run = spawnSync("sh", ["-c", '"$0" --input-type=module -e "$1" | head -c 1', process.execPath, script], { encoding: "utf8" });
  assert.equal(run.stdout, "x");
  assert.equal(run.stderr, "[0,20000]");
});

/** A stand-in `claude` that reports how it was called, and the directory it lives in. */
function fakeClaude(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-fake-claude-"));
  const path = join(dir, "claude");
  writeFileSync(path, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const at = args.indexOf("--append-system-prompt-file");
const file = at < 0 ? null : args[at + 1];
console.log(JSON.stringify({ args, file, system: file && fs.readFileSync(file, "utf8"), stdin: fs.readFileSync(0, "utf8") }));
if (args.includes("--fail")) process.exit(3);
`, { mode: 0o755 });
  return path;
}

const PREFIX = "<STATIC_BLOCK>\nrules\n</STATIC_BLOCK>";
const callClaude = async (args: string[], question = "q1") => {
  const result = await new ShellProvider("claude", fakeClaude(), args)
    .sendPrompt(`${PREFIX}\n\n${question}`, { capture: true, stablePrefix: PREFIX });
  return { ...JSON.parse(result.capturedOutput!), exitCode: result.exitCode };
};

test("claude gets the stable prefix as a system prompt and only the rest on stdin", async () => {
  const first = await callClaude(["--model", "m"]);
  const second = await callClaude(["--model", "m"], "q2");
  assert.equal(first.system, PREFIX);
  assert.equal(second.system, first.system);
  assert.deepEqual([first.stdin, second.stdin], ["q1", "q2"]);
  assert.deepEqual(first.args.slice(2), ["--model", "m"]);
});

test("the stable prefix file is removed after success and after failure", async () => {
  for (const args of [[], ["--fail"]]) {
    const call = await callClaude(args);
    assert.equal(call.exitCode, args.length ? 3 : 0);
    assert.equal(existsSync(call.file), false);
  }
});

test("claude keeps the whole prompt on stdin when a system prompt would be lost or clash", async () => {
  for (const args of [["--continue"], ["-c"], ["-r", "id"], ["--resume=id"], ["--system-prompt", "x"], ["--append-system-prompt=x"]]) {
    const call = await callClaude(args);
    assert.equal(call.file, null, args.join(" "));
    assert.equal(call.stdin, `${PREFIX}\n\nq1`, args.join(" "));
  }
});

test("other providers still receive the whole prompt on stdin", async () => {
  const result = await new ShellProvider("cat", "cat").sendPrompt(`${PREFIX}\n\nq1`, { capture: true, stablePrefix: PREFIX });
  assert.equal(result.capturedOutput, `${PREFIX}\n\nq1`);
});
