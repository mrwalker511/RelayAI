import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { readAuditLog } from "../audit/audit-log.js";
import type { AuditEvent } from "../audit/audit-log.js";
import {
  computeMeasuredSavings,
  DEFAULT_CACHED_PRICE_RATIO,
  isUsageEvent,
  measuredCacheHitRate,
  summarizePrefixStability
} from "../audit/savings.js";
import { loadRelayConfig } from "../config/load-config.js";
import { readRelayWorkspace, summarizeContextHealth } from "../workspace-context.js";
import type { HealthFindingId, HealthStatus, RelayWorkspaceSnapshot } from "../workspace-context.js";
import { askFailed, describeEvent, eventDetails, finite, text } from "./event-details.js";
import type { EventDetailGroup } from "./event-details.js";

const CONTEXT_REFRESH_MS = 10_000;
const ANOMALY_WINDOW_MS = 10 * 60_000;
const TREND_CALLS = 20;
const ACTIVITY_ROWS = 50;

export type StatusLevel = "healthy" | "warning" | "problem";

/**
 * Everything the dashboard page receives. Fields are picked one by one so that
 * diffs, prompts, file contents and semantic state can never reach the browser.
 */
export interface DashboardData {
  status: { level: StatusLevel; reason: string };
  /** One entry per health check; empty when the workspace could not be read. */
  checks: Array<{ id: HealthFindingId; status: HealthStatus; summary: string }>;
  /** Estimated by Relay's tokenizer from the workspace as it is now. */
  context: null | {
    zones: { static_block: number; state_layer: number; dynamic_input: number };
    total: number;
    limits: { warning: number; confirm: number; hard: number };
    budget_status: RelayWorkspaceSnapshot["budget"]["status"];
    /** Zones that no longer match the start of the session. */
    changed_zones: Array<"static_block" | "state_layer">;
    /** Relay's estimate of each recent prompt, oldest first. */
    recent: Array<{ ts: string; tokens: number }>;
  };
  cache: {
    /** From provider-reported usage; null until a call records it. */
    measured: null | { last_call_share: number; last_call_at: string; overall_share: number; calls: number; recent: Array<{ ts: string; share: number }> };
    stable_part: "unchanged" | "changed" | "first_call" | null;
  };
  speed: null | { recent: Array<{ ts: string; ms: number; failed: boolean }> };
  savings: null | {
    reused_tokens: number;
    calls: number;
    cost: null | { saved: number; price_per_million: number };
  };
  price_per_million: number | null;
  activity: Array<{ id: string; ts: string; type: string; result: string; failed: boolean; details: EventDetailGroup[] }>;
}

export interface DashboardOptions {
  cwd: string;
  inputCostPerMillion?: number;
  now?: () => number;
  readWorkspace?: typeof readRelayWorkspace;
}

/** Damaged or hand-edited lines can parse as JSON without being events. */
function isEvent(value: unknown): value is AuditEvent {
  const e = value as Partial<AuditEvent> | null;
  return typeof e === "object" && e !== null && typeof e.event === "string" && typeof e.ts === "string";
}

/** `Array.prototype.findLast` is newer than the ES2022 library this package targets. */
function findLast(events: AuditEvent[], match: (e: AuditEvent) => boolean): AuditEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (match(events[i])) return events[i];
  }
  return undefined;
}

interface Workspace {
  /** Null when `.relay/` is missing or the workspace could not be read. */
  snapshot: RelayWorkspaceSnapshot | null;
  initialized: boolean;
  auditEnabled: boolean;
}

function buildStatus(events: AuditEvent[], workspace: Workspace, logError: boolean, now: number): DashboardData["status"] {
  const problems: string[] = [];
  const warnings: string[] = [];
  const { snapshot } = workspace;

  if (logError) problems.push("The activity log .relay/audit.log cannot be read.");
  const lastCall = findLast(events, (e) => e.event === "ask" && finite(e.provider_exit_code) !== undefined);
  if (lastCall && askFailed(lastCall)) {
    problems.push(`The last call to ${text(lastCall.provider) || "the provider"} failed with exit code ${finite(lastCall.provider_exit_code)}.`);
  }
  const lastPrompt = findLast(events, (e) => e.event === "ask" || e.event === "budget_blocked");
  if (lastPrompt?.event === "budget_blocked") problems.push("The last prompt was blocked because it was over the hard limit.");

  if (!workspace.initialized) {
    warnings.push("Relay is not set up in this folder, so run relay init.");
  } else if (!snapshot) {
    problems.push("Relay could not read the project context. Run relay doctor.");
  } else {
    for (const f of summarizeContextHealth(snapshot).findings) {
      if (f.status !== "ok") (f.status === "error" ? problems : warnings).push(f.summary);
    }
  }

  const lastMcp = findLast(events, (e) => e.event === "mcp_call");
  if (lastMcp?.ok === false) warnings.unshift(`The last MCP tool call, ${text(lastMcp.tool)}, failed.`);
  const lastAnomaly = findLast(events, (e) => e.event === "anomaly");
  if (lastAnomaly && now - Date.parse(lastAnomaly.ts) < ANOMALY_WINDOW_MS) {
    warnings.unshift("Relay saw unusually many calls in one minute, which can mean a loop.");
  }
  if (workspace.initialized && !workspace.auditEnabled) {
    warnings.unshift("Audit logging is off, so new calls will not show here.");
  }

  if (problems.length > 0) return { level: "problem", reason: problems[0] };
  if (warnings.length > 0) return { level: "warning", reason: warnings[0] };
  return { level: "healthy", reason: "Context is within its limits and nothing needs attention." };
}

export function buildDashboardData(
  events: AuditEvent[],
  workspace: Workspace,
  options: { inputCostPerMillion?: number; logError?: boolean; now: number }
): DashboardData {
  const price = options.inputCostPerMillion;
  const pricing = {
    inputCostPerMillion: price ?? 0,
    cachedInputCostPerMillion: (price ?? 0) * DEFAULT_CACHED_PRICE_RATIO
  };
  const asks = events.filter((e) => e.event === "ask");

  const withUsage = events.filter(isUsageEvent);
  const totals = computeMeasuredSavings(withUsage, pricing);
  const overallShare = measuredCacheHitRate(totals);
  const last = withUsage.at(-1);
  const shares = withUsage.slice(-TREND_CALLS).flatMap((e) => {
    const share = measuredCacheHitRate(computeMeasuredSavings([e], pricing));
    return share === null ? [] : [{ ts: e.ts, share }];
  });
  const lastShare = last ? measuredCacheHitRate(computeMeasuredSavings([last], pricing)) : null;

  const lastAsk = asks.at(-1);
  let stablePart: DashboardData["cache"]["stable_part"] = null;
  if (lastAsk && typeof lastAsk.prefix_stable === "boolean") {
    const sessionAsks = asks.filter((e) => (e.session_id ?? null) === (lastAsk.session_id ?? null));
    stablePart = summarizePrefixStability(sessionAsks).firstCall
      ? "first_call"
      : lastAsk.prefix_stable ? "unchanged" : "changed";
  }

  const recent = asks
    .filter((e) => finite(e.duration_ms) !== undefined)
    .slice(-TREND_CALLS)
    .map((e) => ({ ts: e.ts, ms: finite(e.duration_ms)!, failed: askFailed(e) }));

  const { snapshot } = workspace;
  let context: DashboardData["context"] = null;
  if (snapshot) {
    const { warning_limit, confirmation_threshold, hard_limit, status } = snapshot.budget;
    const { static_block, state_layer, dynamic_input, total } = snapshot.zone_tokens;
    context = {
      zones: { static_block, state_layer, dynamic_input },
      total,
      limits: { warning: warning_limit, confirm: confirmation_threshold, hard: hard_limit },
      budget_status: status,
      changed_zones: snapshot.prefix.changed_zones,
      recent: asks.filter((e) => finite(e.budget_tokens) !== undefined).slice(-TREND_CALLS)
        .map((e) => ({ ts: e.ts, tokens: finite(e.budget_tokens)! }))
    };
  }

  return {
    status: buildStatus(events, workspace, options.logError ?? false, options.now),
    checks: snapshot ? summarizeContextHealth(snapshot).findings.map(({ id, status, summary }) => ({ id, status, summary })) : [],
    context,
    cache: {
      measured: last && lastShare !== null && overallShare !== null
        ? { last_call_share: lastShare, last_call_at: last.ts, overall_share: overallShare, calls: totals.callsWithUsage, recent: shares }
        : null,
      stable_part: stablePart
    },
    speed: recent.length > 0 ? { recent } : null,
    savings: totals.callsWithUsage > 0
      ? {
        reused_tokens: totals.totalCachedInputTokens,
        calls: totals.callsWithUsage,
        cost: price === undefined ? null : { saved: totals.savings, price_per_million: price }
      }
      : null,
    price_per_million: price ?? null,
    activity: events.slice(-ACTIVITY_ROWS).reverse()
      .map((e) => ({
        // Stable across polls, so the page can keep an entry open while new ones arrive.
        id: [e.ts, text(e.event, 30), text(e.session_id)].join("|"),
        ts: e.ts,
        type: text(e.event, 30),
        ...describeEvent(e),
        details: eventDetails(e, price)
      }))
  };
}

/**
 * Stateful reader for a polling server. The log is reparsed only when it changes and the
 * git-based context at most every 10 seconds. File watching is avoided: it misses changes on /mnt/c.
 */
export function createDashboardSource(options: DashboardOptions): () => DashboardData {
  const { cwd, inputCostPerMillion } = options;
  const now = options.now ?? Date.now;
  const readWorkspace = options.readWorkspace ?? readRelayWorkspace;
  const relayDir = join(cwd, ".relay");
  const logPath = join(relayDir, "audit.log");

  let logKey = "";
  let events: AuditEvent[] = [];
  let logError = false;
  let workspace: Workspace | null = null;
  let workspaceReadAt = 0;

  function refreshLog(): void {
    let key = "missing";
    try {
      const stat = statSync(logPath);
      key = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    } catch {
      // No log yet.
    }
    if (key === logKey) return;
    try {
      events = readAuditLog(logPath).filter(isEvent);
      logError = false;
      logKey = key;
    } catch {
      events = [];
      logError = true;
      logKey = "";
    }
  }

  function loadWorkspace(): Workspace {
    const initialized = existsSync(relayDir);
    let auditEnabled = true;
    let snapshot: RelayWorkspaceSnapshot | null = null;
    if (initialized) {
      // An invalid config loads as the defaults and is reported by the config health check.
      auditEnabled = loadRelayConfig(relayDir).value.audit.enabled;
      try { snapshot = readWorkspace({ cwd }); } catch { /* reported as a problem */ }
    }
    return { snapshot, initialized, auditEnabled };
  }

  return () => {
    refreshLog();
    if (!workspace || now() - workspaceReadAt >= CONTEXT_REFRESH_MS) {
      workspace = loadWorkspace();
      workspaceReadAt = now();
    }
    return buildDashboardData(events, workspace, { inputCostPerMillion, logError, now: now() });
  };
}
