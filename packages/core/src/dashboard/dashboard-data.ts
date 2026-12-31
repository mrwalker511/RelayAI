import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { readAuditLog } from "../audit/audit-log.js";
import type { AuditEvent } from "../audit/audit-log.js";
import { readAuditSettings } from "../audit/mcp-call.js";
import { computeMeasuredSavings, measuredCacheHitRate, summarizePrefixStability } from "../audit/savings.js";
import { resolveTokenBudget } from "../config/relay-config.js";
import { readRelayWorkspace, summarizeContextHealth } from "../workspace-context.js";
import type { RelayWorkspaceSnapshot } from "../workspace-context.js";

const CONTEXT_REFRESH_MS = 10_000;
const ANOMALY_WINDOW_MS = 10 * 60_000;
const TREND_CALLS = 20;
const ACTIVITY_ROWS = 8;
/** Cache reads as a share of the input price, the same default `relay savings` uses. */
const CACHED_PRICE_RATIO = 0.1;

export type StatusLevel = "healthy" | "warning" | "problem";

/**
 * Everything the dashboard page receives. Fields are picked one by one so that
 * diffs, prompts, file contents and semantic state can never reach the browser.
 */
export interface DashboardData {
  status: { level: StatusLevel; reason: string };
  /** Estimated by Relay's tokenizer from the workspace as it is now. */
  context: null | {
    zones: { static_block: number; state_layer: number; dynamic_input: number };
    total: number;
    limits: { warning: number; confirm: number; hard: number };
    budget_status: RelayWorkspaceSnapshot["budget"]["status"];
  };
  cache: {
    /** From provider-reported usage; null until a call records it. */
    measured: null | { last_call_share: number; last_call_at: string; overall_share: number; calls: number };
    stable_part: "unchanged" | "changed" | "first_call" | null;
  };
  speed: null | { recent: Array<{ ts: string; ms: number; failed: boolean }> };
  savings: null | {
    reused_tokens: number;
    calls: number;
    cost: null | { saved: number; price_per_million: number };
  };
  price_per_million: number | null;
  activity: Array<{ ts: string; type: string; result: string; failed: boolean }>;
}

export interface DashboardOptions {
  cwd: string;
  inputCostPerMillion?: number;
  now?: () => number;
  readWorkspace?: typeof readRelayWorkspace;
}

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown, max = 60): string => (typeof value === "string" ? value.slice(0, max) : "");
const count = (n: number): string => n.toLocaleString("en-US");
const seconds = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Damaged or hand-edited lines can parse as JSON without being events. */
function isEvent(value: unknown): value is AuditEvent {
  const e = value as Partial<AuditEvent> | null;
  return typeof e === "object" && e !== null && typeof e.event === "string" && typeof e.ts === "string";
}

const hasUsage = (e: AuditEvent): boolean =>
  (e.event === "ask" || e.event === "usage") && e.usage_source !== undefined && finite(e.usage_input_tokens) !== undefined;

const askFailed = (e: AuditEvent): boolean => (finite(e.provider_exit_code) ?? 0) !== 0;

/** `Array.prototype.findLast` is newer than the ES2022 library this package targets. */
function findLast(events: AuditEvent[], match: (e: AuditEvent) => boolean): AuditEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (match(events[i])) return events[i];
  }
  return undefined;
}

function promptTokens(e: AuditEvent): number {
  return (finite(e.usage_input_tokens) ?? 0)
    + (finite(e.usage_cached_input_tokens) ?? 0)
    + (finite(e.usage_cache_creation_tokens) ?? 0);
}

function describeEvent(e: AuditEvent): { result: string; failed: boolean } {
  const parts: string[] = [];
  let failed = false;
  const ms = finite(e.duration_ms);
  switch (e.event) {
    case "ask": {
      failed = askFailed(e);
      parts.push(text(e.provider) || "printed payload");
      if (e.route === "dry-run") parts.push("dry run");
      if (failed) parts.push(`failed (exit ${finite(e.provider_exit_code)})`);
      if (ms !== undefined) parts.push(seconds(ms));
      if (hasUsage(e)) {
        parts.push(`measured: ${count(promptTokens(e))} in, ${count(finite(e.usage_cached_input_tokens) ?? 0)} reused`);
      } else if (finite(e.budget_tokens) !== undefined) {
        parts.push(`estimated: ${count(finite(e.budget_tokens)!)} tokens`);
      }
      break;
    }
    case "mcp_call":
      failed = e.ok === false;
      parts.push(text(e.tool), failed ? "failed" : "ok");
      if (ms !== undefined) parts.push(seconds(ms));
      break;
    case "usage":
      if (hasUsage(e)) {
        parts.push(`measured, entered by hand: ${count(promptTokens(e))} in, ${count(finite(e.usage_cached_input_tokens) ?? 0)} reused`);
      }
      break;
    case "gc_run": {
      const before = finite(e.original_approx_tokens);
      const after = finite(e.compacted_approx_tokens);
      if (before !== undefined && after !== undefined) parts.push(`estimated: ${count(before)} to ${count(after)} tokens`);
      break;
    }
    case "session_start": parts.push("session started"); break;
    case "session_end": parts.push("session ended"); break;
    case "anomaly": parts.push("unusually many calls in one minute"); break;
    case "budget_warning": parts.push("over the warning limit"); break;
    case "budget_blocked": failed = true; parts.push("blocked: over the hard limit"); break;
  }
  return { result: parts.filter(Boolean).join(" · "), failed };
}

interface Workspace {
  /** Null when `.relay/` is missing or the workspace could not be read. */
  snapshot: RelayWorkspaceSnapshot | null;
  initialized: boolean;
  auditEnabled: boolean;
}

/** One plain sentence per health finding. Raw error text is not used: it can quote file contents. */
function healthSentence(id: string, status: string, snapshot: RelayWorkspaceSnapshot, hardLimit: number, warningLimit: number): string {
  switch (id) {
    case "config": return ".relay/config.json is invalid, so Relay is using default settings.";
    case "session": return status === "error"
      ? ".relay/session.json cannot be read, so run relay session start."
      : "No Relay session is active, so run relay session start.";
    case "semantic_state": return status === "error"
      ? "The saved memory file is not valid JSON, so run relay gc restore."
      : "There is no saved memory file, so Relay is using empty memory.";
    case "prefix": return "The stable part of the prompt has changed since the session started.";
    case "token_budget": return status === "error"
      ? `The context is over the hard limit of ${count(hardLimit)} tokens, so run relay gc run.`
      : `The context is over the warning limit of ${count(warningLimit)} tokens.`;
    case "git_delta": return snapshot.git.error
      ? "Relay could not read the git diff."
      : "The git diff since the session started is very large.";
    default: return "A context health check needs attention.";
  }
}

const HEALTH_ORDER = ["config", "token_budget", "git_delta", "session", "prefix", "semantic_state"];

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
    const limits = resolveTokenBudget(snapshot.config.value);
    const findings = summarizeContextHealth(snapshot).findings
      .filter((f) => f.status !== "ok")
      .sort((a, b) => HEALTH_ORDER.indexOf(a.id) - HEALTH_ORDER.indexOf(b.id));
    for (const f of findings) {
      (f.status === "error" ? problems : warnings)
        .push(healthSentence(f.id, f.status, snapshot, limits.hardLimit, limits.warningLimit));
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
    cachedInputCostPerMillion: (price ?? 0) * CACHED_PRICE_RATIO
  };
  const asks = events.filter((e) => e.event === "ask");

  const withUsage = events.filter(hasUsage);
  const totals = computeMeasuredSavings(withUsage, pricing);
  const overallShare = measuredCacheHitRate(totals);
  const last = withUsage.at(-1);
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
    const limits = resolveTokenBudget(snapshot.config.value);
    const { static_block, state_layer, dynamic_input, total } = snapshot.zone_tokens;
    context = {
      zones: { static_block, state_layer, dynamic_input },
      total,
      limits: { warning: limits.warningLimit, confirm: limits.requireConfirmationAbove, hard: limits.hardLimit },
      budget_status: snapshot.budget.status
    };
  }

  return {
    status: buildStatus(events, workspace, options.logError ?? false, options.now),
    context,
    cache: {
      measured: last && lastShare !== null && overallShare !== null
        ? { last_call_share: lastShare, last_call_at: last.ts, overall_share: overallShare, calls: totals.callsWithUsage }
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
      .map((e) => ({ ts: e.ts, type: text(e.event, 30), ...describeEvent(e) }))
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
      try { auditEnabled = readAuditSettings(relayDir).enabled; } catch { /* reported by the config health check */ }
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
