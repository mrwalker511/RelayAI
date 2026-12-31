import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAuditLog } from "./audit-log.js";
import { recordMcpCall } from "./mcp-call.js";

const call = { tool: "get_git_delta", ok: true, durationMs: 12.4 };

function workspace(config?: string): { cwd: string; log: string } {
  const cwd = mkdtempSync(join(tmpdir(), "relay-mcp-call-"));
  mkdirSync(join(cwd, ".relay"));
  if (config !== undefined) writeFileSync(join(cwd, ".relay", "config.json"), config);
  return { cwd, log: join(cwd, ".relay", "audit.log") };
}

test("recordMcpCall logs the call with the session id from disk", () => {
  const { cwd, log } = workspace();
  writeFileSync(join(cwd, ".relay", "session.json"), JSON.stringify({ session_id: "s9" }));
  recordMcpCall(cwd, call);
  const [event] = readAuditLog(log);
  assert.equal(event.event, "mcp_call");
  assert.equal(event.session_id, "s9");
  assert.equal(event.duration_ms, 12);
  assert.equal(event.ok, true);
});

test("recordMcpCall respects audit settings and never creates .relay", () => {
  const off = workspace(JSON.stringify({ audit: { enabled: false } }));
  recordMcpCall(off.cwd, call);
  assert.equal(existsSync(off.log), false);

  const broken = workspace("{");
  recordMcpCall(broken.cwd, call);
  assert.equal(existsSync(broken.log), false);

  const short = workspace(JSON.stringify({ audit: { maxLines: 5 } }));
  for (let i = 0; i < 9; i++) recordMcpCall(short.cwd, call);
  assert.ok(readAuditLog(short.log).length <= 5);

  const bare = mkdtempSync(join(tmpdir(), "relay-mcp-bare-"));
  recordMcpCall(bare, call);
  assert.equal(existsSync(join(bare, ".relay")), false);
});

test("recordMcpCall does not throw or write to stdout when logging fails", (t) => {
  const { cwd, log } = workspace();
  mkdirSync(log);
  const stdout = t.mock.method(process.stdout, "write");
  const stderr = t.mock.method(process.stderr, "write", () => true);
  assert.doesNotThrow(() => recordMcpCall(cwd, call));
  assert.equal(stdout.mock.callCount(), 0);
  assert.equal(stderr.mock.callCount(), 1);
});
