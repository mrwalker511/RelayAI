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
import { readRecording } from "../audit/recording.js";
import type { CallTextPart } from "../audit/recording.js";
import { loadRelayConfig } from "../config/load-config.js";
import { readRelayWorkspace, summarizeContextHealth } from "../workspace-context.js";
import type { HealthFinding, RelayWorkspaceSnapshot } from "../workspace-context.js";
import { changedPrefixParts, namePrefixParts } from "../context/prefix-parts.js";
import { agentTurnText, createAgentLogReader } from "./agent-logs.js";
import type { AgentTurn } from "./agent-logs.js";
import { askFailed, describeEvent, describeTurn, eventDetails, failureOf, finite, text, turnDetails } from "./event-details.js";
import type { EventDetailGroup, EventSummary } from "./event-details.js";

const CONTEXT_REFRESH_MS = 10_000;
const ANOMALY_WINDOW_MS = 10 * 60_000;
const TREND_CALLS = 20;
const ACTIVITY_ROWS = 50;
const AGENT_REFRESH_MS = 4_000;
const PREVIEW_CHARS = 160;

export type StatusLevel = "healthy" | "warning" | "problem";

interface Issue {
  reason: string;
  advice?: string;
  command?: string;
}

interface ActivityRow extends EventSummary {
  id: string;
  ts: string;
  type: string;
  /** Matches `sessions[].key`. */
  session: string;
  /** Start of the question. Null unless the user chose to record calls or show agent logs. */
  preview: string | null;
  /** Pass to `readText` for the full text; null when none was kept. */
  text_id: string | null;
  details: EventDetailGroup[];
}

export interface SessionSummary {
  key: string;
  source: "relay" | "claude" | "codex" | "none";
  started: string;
  calls: number;
  failed: number;
  /** Measured input over the session's calls; null when none was reported. */
  input_tokens: number | null;
  reused_share: number | null;
}

/**
 * Everything the dashboard page polls for. Fields are picked one by one so that diffs, file
 * contents and semantic state never reach the browser this way. Questions and answers do so only
 * through `preview` and `readText`, and only when recording or agent logs are turned on.
 */
export interface DashboardData {
  status: { level: StatusLevel } & Issue;
  /** One entry per health check; empty when the workspace could not be read. */
  checks: Array<Pick<HealthFinding, "id" | "status" | "summary" | "advice" | "command">>;
  /** Estimated by Relay's tokenizer from the workspace as it is now. */
  context: null | {
    zones: { static_block: number; state_layer: number; dynamic_input: number };
    total: number;
    limits: { warning: number; confirm: number; hard: number };
    budget_status: RelayWorkspaceSnapshot["budget"]["status"];
  };
  cache: {
    /** From provider-reported usage; null until a call records it. */
    measured: null | { last_call_share: number; last_call_at: string; overall_share: number; calls: number; recent: Array<{ ts: string; share: number }> };
    stable_part: "unchanged" | "changed" | "first_call" | null;
    /** Names of the parts that changed since the call before, when recorded. */
    changed_parts: string | null;
  };
  speed: null | { recent: Array<{ ts: string; ms: number; failed: boolean }> };
  savings: null | {
    reused_tokens: number;
    calls: number;
    cost: null | { saved: number; price_per_million: number };
  };
  price_per_million: number | null;
  recording_enabled: boolean;
  /** Rows are grouped by session; the session with the latest activity comes first. */
  activity: ActivityRow[];
  sessions: SessionSummary[];
}

export interface DashboardOptions {
  cwd: string;
  inputCostPerMillion?: number;
  now?: () => number;
  readWorkspace?: typeof readRelayWorkspace;
  /** Also show this folder's Claude Code and Codex conversations. */
  agentLogs?: boolean;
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
  recordingEnabled: boolean;
}

function buildStatus(events: AuditEvent[], workspace: Workspace, logError: boolean, now: number): DashboardData["status"] {
  const problems: Issue[] = [];
  const warnings: Issue[] = [];
  const { snapshot } = workspace;

  if (logError) problems.push({ reason: "The activity log .relay/audit.log cannot be read.", advice: "Check the file's permissions." });
  const lastCall = findLast(events, (e) => e.event === "ask" && finite(e.provider_exit_code) !== undefined);
  if (lastCall && askFailed(lastCall)) {
    const failure = failureOf(lastCall);
    problems.push(failure
      ? { reason: `The last call failed. ${failure.summary}`, advice: failure.advice }
      : {
        reason: `The last call to ${text(lastCall.provider) || "the provider"} failed with exit code ${finite(lastCall.provider_exit_code)}.`,
        advice: "Read the error in the terminal that ran relay ask."
      });
  }
  const lastPrompt = findLast(events, (e) => e.event === "ask" || e.event === "budget_blocked");
  if (lastPrompt?.event === "budget_blocked") {
    problems.push({
      reason: "The last prompt was not sent because it was over the hard limit.",
      advice: "Compact the session history, or commit your work and start a new session.",
      command: "relay gc run"
    });
  }

  if (!workspace.initialized) {
    warnings.push({ reason: "Relay is not set up in this folder.", advice: "Run relay init in the project folder.", command: "relay init" });
  } else if (!snapshot) {
    problems.push({ reason: "Relay could not read the project context.", advice: "See what is wrong.", command: "relay doctor" });
  } else {
    for (const { status, summary, advice, command } of summarizeContextHealth(snapshot).findings) {
      if (status !== "ok") (status === "error" ? problems : warnings).push({ reason: summary, advice, command });
    }
  }

  const lastMcp = findLast(events, (e) => e.event === "mcp_call");
  if (lastMcp?.ok === false) {
    warnings.unshift({ reason: `The last agent call, ${text(lastMcp.tool)}, failed.`, advice: "Check the workspace.", command: "relay doctor" });
  }
  const lastAnomaly = findLast(events, (e) => e.event === "anomaly");
  if (lastAnomaly && now - Date.parse(lastAnomaly.ts) < ANOMALY_WINDOW_MS) {
    warnings.unshift({ reason: "Relay saw unusually many calls in one minute.", advice: "Check that no script or agent is stuck in a loop." });
  }
  if (workspace.initialized && !workspace.auditEnabled) {
    warnings.unshift({ reason: "Audit logging is off, so new calls will not show here.", advice: "Set audit.enabled to true in .relay/config.json." });
  }

  if (problems.length > 0) return { level: "problem", ...problems[0] };
  if (warnings.length > 0) return { level: "warning", ...warnings[0] };
  return { level: "healthy", reason: "Nothing needs your attention." };
}

/** The last prompt before each one, in its own session, that did not fail. */
function previousAsks(asks: AuditEvent[]): Map<AuditEvent, AuditEvent> {
  const latest = new Map<string, AuditEvent>();
  const previous = new Map<AuditEvent, AuditEvent>();
  for (const ask of asks) {
    const session = text(ask.session_id);
    const before = latest.get(session);
    if (before) previous.set(ask, before);
    if (!askFailed(ask)) latest.set(session, ask);
  }
  return previous;
}

const NO_SESSION = "none";
const CALLS = new Set(["ask", "mcp_call", "budget_blocked"]);
const preview = (question: string): string => question.replace(/\s+/g, " ").slice(0, PREVIEW_CHARS);

function summarizeSession(key: string, source: SessionSummary["source"], started: string, calls: EventSummary[]): SessionSummary {
  const measured = calls.flatMap(({ input, reused_share }) => (input?.measured ? [{ tokens: input.tokens, reused: (reused_share ?? 0) * input.tokens }] : []));
  const total = measured.reduce((sum, call) => sum + call.tokens, 0);
  return {
    key, source, started,
    calls: calls.length,
    failed: calls.filter((call) => call.failed).length,
    input_tokens: total > 0 ? total : null,
    reused_share: total > 0 ? measured.reduce((sum, call) => sum + call.reused, 0) / total : null
  };
}

function buildActivity(
  events: AuditEvent[],
  turns: AgentTurn[],
  questionOf: (recordingId: unknown) => string | null,
  details: (e: AuditEvent) => EventDetailGroup[]
): Pick<DashboardData, "activity" | "sessions"> {
  const sessionOf = (e: AuditEvent): string => text(e.session_id) || NO_SESSION;
  const turnSession = (turn: AgentTurn): string => `${turn.agent}|${turn.session}`;
  // Hooks start a session each time an agent opens, so most sessions hold no calls. Leave those out.
  const current = events.at(-1);
  const busy = new Set(events.filter((e) => !e.event.startsWith("session_")).map(sessionOf));
  if (current) busy.add(sessionOf(current));
  const newest = [
    ...events.filter((e) => busy.has(sessionOf(e))).slice(-ACTIVITY_ROWS).reverse().map((e) => ({ ts: e.ts, session: sessionOf(e), row: (): ActivityRow => {
      const question = questionOf(e.recording_id);
      return {
        // Stable across polls, so the page can keep an entry open while new ones arrive.
        id: [e.ts, text(e.event, 30), text(e.session_id)].join("|"),
        ts: e.ts, type: text(e.event, 30), session: sessionOf(e),
        preview: question === null ? null : preview(question),
        text_id: question === null ? null : text(e.recording_id),
        ...describeEvent(e), details: details(e)
      };
    } })),
    ...turns.map((turn) => ({ ts: turn.startedAt, session: turnSession(turn), row: (): ActivityRow => ({
      id: turn.id, ts: turn.startedAt, type: turn.agent, session: turnSession(turn),
      preview: turn.automatic ? null : preview(turn.question), text_id: turn.id,
      ...describeTurn(turn), details: turnDetails(turn)
    }) }))
  ].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, ACTIVITY_ROWS);

  const keys = [...new Set(newest.map((entry) => entry.session))];
  return {
    activity: keys.flatMap((key) => newest.filter((entry) => entry.session === key).map((entry) => entry.row())),
    sessions: keys.map((key) => {
      const own = turns.filter((turn) => turnSession(turn) === key);
      if (own.length > 0) return summarizeSession(key, own[0].agent, own[0].startedAt, own.map(describeTurn));
      const inSession = events.filter((e) => sessionOf(e) === key);
      return summarizeSession(key, key === NO_SESSION ? "none" : "relay", inSession[0].ts, inSession.filter((e) => CALLS.has(e.event)).map(describeEvent));
    })
  };
}

export function buildDashboardData(
  events: AuditEvent[],
  workspace: Workspace,
  options: { inputCostPerMillion?: number; logError?: boolean; now: number; turns?: AgentTurn[]; questionOf?: (recordingId: unknown) => string | null }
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

  const previous = previousAsks(asks);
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
      budget_status: status
    };
  }

  return {
    status: buildStatus(events, workspace, options.logError ?? false, options.now),
    checks: snapshot ? summarizeContextHealth(snapshot).findings.map(({ id, status, summary, advice, command }) => ({ id, status, summary, advice, command })) : [],
    context,
    cache: {
      measured: last && lastShare !== null && overallShare !== null
        ? { last_call_share: lastShare, last_call_at: last.ts, overall_share: overallShare, calls: totals.callsWithUsage, recent: shares }
        : null,
      stable_part: stablePart,
      changed_parts: stablePart === "changed" && lastAsk
        ? namePrefixParts(changedPrefixParts(previous.get(lastAsk)?.prefix_parts, lastAsk.prefix_parts) ?? []) || null
        : null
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
    recording_enabled: workspace.recordingEnabled,
    ...buildActivity(events, options.turns ?? [], options.questionOf ?? (() => null), (e) => eventDetails(e, previous.get(e), price))
  };
}

export interface DashboardSource {
  (): DashboardData;
  /** The full text behind a row's `text_id`, or null when it is unknown or gone. */
  readText(id: string): CallTextPart[] | null;
}

/**
 * Stateful reader for a polling server. The log is reparsed only when it changes and the
 * git-based context at most every 10 seconds. File watching is avoided: it misses changes on /mnt/c.
 */
export function createDashboardSource(options: DashboardOptions): DashboardSource {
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
  const readAgentLogs = options.agentLogs ? createAgentLogReader(cwd) : () => [];
  let turns: AgentTurn[] = [];
  let turnsReadAt = -Infinity;
  const questions = new Map<string, string>();

  /** Each file is parsed once; after that only its existence is checked. */
  function questionOf(id: unknown): string | null {
    if (typeof id !== "string") return null;
    const known = questions.get(id);
    if (known !== undefined && existsSync(join(relayDir, "recordings", `${id}.json`))) return known;
    questions.delete(id);
    const parts = readRecording(relayDir, id);
    if (!parts) return null;
    const question = preview(text(parts.find((part) => part.title === "Question")?.text, 1_000));
    questions.set(id, question);
    return question;
  }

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
    let recordingEnabled = false;
    let snapshot: RelayWorkspaceSnapshot | null = null;
    if (initialized) {
      // An invalid config loads as the defaults and is reported by the config health check.
      const { audit, recording } = loadRelayConfig(relayDir).value;
      auditEnabled = audit.enabled;
      recordingEnabled = audit.enabled && recording.enabled;
      try { snapshot = readWorkspace({ cwd }); } catch { /* reported as a problem */ }
    }
    return { snapshot, initialized, auditEnabled, recordingEnabled };
  }

  const read = (): DashboardData => {
    refreshLog();
    if (!workspace || now() - workspaceReadAt >= CONTEXT_REFRESH_MS) {
      workspace = loadWorkspace();
      workspaceReadAt = now();
    }
    if (now() - turnsReadAt >= AGENT_REFRESH_MS) {
      turns = readAgentLogs();
      turnsReadAt = now();
    }
    return buildDashboardData(events, workspace, { inputCostPerMillion, logError, now: now(), turns, questionOf });
  };
  return Object.assign(read, {
    readText(id: string): CallTextPart[] | null {
      const turn = turns.find((t) => t.id === id);
      return turn ? agentTurnText(turn) : readRecording(relayDir, id);
    }
  });
}
