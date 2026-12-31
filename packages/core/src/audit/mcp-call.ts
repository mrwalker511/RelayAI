import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendAuditEvent } from "./audit-log.js";
import { RelayConfigSchema } from "../config/relay-config.js";
import type { RelayConfig } from "../config/relay-config.js";
import { readOptional } from "../utils/fs.js";
import { deepMerge } from "../utils/merge.js";

/**
 * Audit settings as the CLI would see them (RELAY_BASE_CONFIG, then local config).
 * Throws when a config file cannot be parsed, because it may be the one that turns auditing off.
 */
export function readAuditSettings(relayDir: string): RelayConfig["audit"] {
  const read = (path: string | undefined): Record<string, unknown> => {
    const text = path ? readOptional(path, "") : "";
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  };
  const merged = deepMerge(read(process.env["RELAY_BASE_CONFIG"]), read(join(relayDir, "config.json")));
  return RelayConfigSchema.parse(merged).audit;
}

export interface McpCallRecord {
  tool: string;
  ok: boolean;
  durationMs: number;
  /** Omit when the call failed before the session was read. */
  sessionId?: string | null;
  zoneTokens?: { static_block: number; state_layer: number; dynamic_input: number };
}

function readSessionId(relayDir: string): string | null {
  try {
    const id = (JSON.parse(readOptional(join(relayDir, "session.json"), "{}")) as { session_id?: unknown }).session_id;
    return typeof id === "string" ? id : null;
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
    const audit = readAuditSettings(relayDir);
    if (!audit.enabled) return;
    appendAuditEvent(
      join(relayDir, "audit.log"),
      {
        event: "mcp_call",
        session_id: call.sessionId !== undefined ? call.sessionId : readSessionId(relayDir),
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
