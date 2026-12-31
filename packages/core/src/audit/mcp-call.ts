import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendAuditEvent } from "./audit-log.js";
import { loadRelayConfig } from "../config/load-config.js";
import { readOptional } from "../utils/fs.js";

export interface McpCallRecord {
  tool: string;
  ok: boolean;
  durationMs: number;
  /** As read from session.json; omit when the call failed before the session was read. */
  sessionId?: unknown;
  zoneTokens?: { static_block: number; state_layer: number; dynamic_input: number };
}

function readSessionId(relayDir: string): unknown {
  try {
    return (JSON.parse(readOptional(join(relayDir, "session.json"), "{}")) as { session_id?: unknown }).session_id;
  } catch {
    return null;
  }
}

/**
 * Append an `mcp_call` event. Never throws, never writes to stdout (it carries the
 * MCP protocol) and never creates `.relay/`.
 */
export function recordMcpCall(cwd: string, call: McpCallRecord): void {
  try {
    const relayDir = join(cwd, ".relay");
    if (!existsSync(relayDir)) return;
    const config = loadRelayConfig(relayDir);
    // A config that cannot be loaded may be the one that turns auditing off, so log nothing.
    if (!config.valid) {
      process.stderr.write(`[relay-mcp] audit log skipped: ${config.error}\n`);
      return;
    }
    const { audit } = config.value;
    if (!audit.enabled) return;
    const sessionId = call.sessionId === undefined ? readSessionId(relayDir) : call.sessionId;
    appendAuditEvent(
      join(relayDir, "audit.log"),
      {
        event: "mcp_call",
        session_id: typeof sessionId === "string" ? sessionId : null,
        tool: call.tool,
        duration_ms: Math.round(call.durationMs),
        ok: call.ok,
        ...(call.zoneTokens ? {
          static_block_tokens: call.zoneTokens.static_block,
          state_layer_tokens: call.zoneTokens.state_layer,
          dynamic_input_tokens: call.zoneTokens.dynamic_input
        } : {})
      },
      audit.maxLines
    );
  } catch (error) {
    process.stderr.write(`[relay-mcp] could not write to audit log: ${(error as Error).message}\n`);
  }
}
