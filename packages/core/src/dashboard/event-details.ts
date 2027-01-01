import type { AuditEvent } from "../audit/audit-log.js";
import {
  computeMeasuredSavings,
  DEFAULT_CACHED_PRICE_RATIO,
  inputTokenSum,
  isUsageEvent,
  measuredCacheHitRate
} from "../audit/savings.js";
import type { AgentTurn } from "./agent-logs.js";
import { changedPrefixParts, namePrefixParts } from "../context/prefix-parts.js";
import { isProviderFailure, PROVIDER_FAILURES } from "../providers/failures.js";

export interface EventDetailGroup {
  title: string;
  basis?: "measured" | "estimated" | "entered by hand";
  rows: Array<{ label: string; value: string }>;
}

export const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
export const text = (value: unknown, max = 60): string => (typeof value === "string" ? value.slice(0, max) : "");
export const askFailed = (e: AuditEvent): boolean => (finite(e.provider_exit_code) ?? 0) !== 0;

const count = (n: number): string => n.toLocaleString("en-US");
const seconds = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`);

const promptTokens = (e: AuditEvent): number =>
  inputTokenSum(e.usage_input_tokens, e.usage_cached_input_tokens, e.usage_cache_creation_tokens);

const ROUTES: Record<string, string> = {
  provider: "Sent to a provider",
  "dry-run": "Dry run, nothing sent",
  stdout: "Printed, nothing sent"
};

const BUDGET_STATUS: Record<string, string> = {
  ok: "Within limits",
  warning: "Over the warning limit",
  requires_confirmation: "Over the confirmation limit",
  blocked: "Over the hard limit"
};

/** Why a call failed and what to do, when Relay recorded a reason. */
export function failureOf(e: AuditEvent): { summary: string; advice: string } | undefined {
  return askFailed(e) && isProviderFailure(e.provider_failure) ? PROVIDER_FAILURES[e.provider_failure] : undefined;
}

export interface EventSummary {
  result: string;
  failed: boolean;
  duration_ms: number | null;
  /** Reported by the provider when `measured`, otherwise Relay's estimate. */
  input: { tokens: number; measured: boolean } | null;
  reused_share: number | null;
}

/** The columns of the activity list. */
export function describeEvent(e: AuditEvent): EventSummary {
  let result = "";
  let failed = false;
  switch (e.event) {
    case "ask":
      failed = askFailed(e);
      result = failed
        ? failureOf(e)?.summary ?? `${text(e.provider) || "The provider"} failed with exit code ${finite(e.provider_exit_code)}`
        : e.route === "dry-run" ? `Dry run for ${text(e.provider) || "a provider"}` : text(e.provider) || "Printed, not sent";
      break;
    case "mcp_call":
      failed = e.ok === false;
      result = text(e.tool) + (failed ? " failed" : "");
      break;
    case "usage": result = "Entered by hand"; break;
    case "gc_run": {
      const before = finite(e.original_approx_tokens);
      const after = finite(e.compacted_approx_tokens);
      if (before !== undefined && after !== undefined) result = `About ${count(before)} tokens reduced to ${count(after)}`;
      break;
    }
    case "session_start": result = "Session started"; break;
    case "session_end": result = "Session ended"; break;
    case "anomaly": result = "Unusually many calls in one minute"; break;
    case "budget_warning": result = "Over the warning limit"; break;
    case "budget_blocked": failed = true; result = "Not sent: over the hard limit"; break;
  }
  const estimated = finite(e.budget_tokens);
  return {
    result,
    failed,
    duration_ms: finite(e.duration_ms) ?? null,
    input: isUsageEvent(e)
      ? { tokens: promptTokens(e), measured: true }
      : estimated === undefined ? null : { tokens: estimated, measured: false },
    reused_share: isUsageEvent(e) && promptTokens(e) > 0 ? (finite(e.usage_cached_input_tokens) ?? 0) / promptTokens(e) : null
  };
}

const turnInput = ({ usage }: AgentTurn): number => usage.fresh + usage.cached + usage.written;

export function describeTurn(turn: AgentTurn): EventSummary {
  const tokens = turnInput(turn);
  const tools = turn.tools.length;
  return {
    result: [turn.automatic ? "Background event" : "", turn.model, tools > 0 ? `${count(tools)} tool ${tools === 1 ? "call" : "calls"}` : ""].filter(Boolean).join(", "),
    failed: false,
    duration_ms: Math.max(0, Date.parse(turn.endedAt) - Date.parse(turn.startedAt)) || null,
    input: tokens > 0 ? { tokens, measured: true } : null,
    reused_share: tokens > 0 ? turn.usage.cached / tokens : null
  };
}

export function turnDetails(turn: AgentTurn): EventDetailGroup[] {
  const { usage, tools } = turn;
  const used = new Map<string, number>();
  for (const { name } of tools) used.set(name, (used.get(name) ?? 0) + 1);
  const { duration_ms, reused_share } = describeTurn(turn);
  const groups: EventDetailGroup[] = [{
    title: "Call",
    rows: [
      { label: "Agent", value: turn.agent === "claude" ? "Claude Code" : "Codex" },
      { label: "Model", value: turn.model || "Not reported" },
      { label: "Question to last reply", value: duration_ms === null ? "Not known" : seconds(duration_ms) }
    ]
  }];
  if (reused_share !== null) {
    groups.push({
      title: "Tokens used, all steps", basis: "measured",
      rows: [
        { label: "Input, total", value: count(turnInput(turn)) },
        { label: "Reused from cache", value: count(usage.cached) },
        { label: "Saved to cache", value: count(usage.written) },
        { label: "Other new input", value: count(usage.fresh) },
        { label: "Answer", value: count(usage.output) },
        { label: "Share reused", value: `${Math.floor(reused_share * 100)}%` }
      ]
    });
  }
  if (used.size > 0) {
    groups.push({ title: "Tools used", rows: [...used].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label: label.slice(0, 80), value: count(n) })) });
  }
  return groups;
}

const difference = (now: number, before: number, more: string, less: string, show: (n: number) => string): string =>
  now === before ? "The same" : `${show(Math.abs(now - before))} ${now > before ? more : less}`;

/** How a call differs from the last one that worked in the same session. */
function comparison(e: AuditEvent, before: AuditEvent): Array<[string, string | undefined]> {
  const both = (field: string): [number, number] | undefined => {
    const [now, then] = [finite(e[field]), finite(before[field])];
    return now === undefined || then === undefined ? undefined : [now, then];
  };
  const time = both("duration_ms");
  const fresh = isUsageEvent(e) && isUsageEvent(before) ? both("usage_input_tokens") : undefined;
  const dynamic = both("dynamic_input_tokens");
  const parts = changedPrefixParts(before.prefix_parts, e.prefix_parts);
  return [
    ["Time", askFailed(e) ? undefined : time && difference(...time, "slower", "faster", seconds)],
    ["Newly read tokens", fresh && difference(...fresh, "more", "fewer", count)],
    ["Prompt, diff and output", dynamic && difference(...dynamic, "more tokens (estimated)", "fewer tokens (estimated)", count)],
    ["Stable part", parts ? (parts.length > 0 ? `Changed: ${namePrefixParts(parts)}` : "Unchanged") : undefined]
  ];
}

/**
 * Everything recorded about one event, grouped for reading. Fields are named one by
 * one: an entry can hold values that must not reach the browser, so an unknown field
 * is never passed through. Fields the entry lacks are left out, not shown as zero.
 */
export function eventDetails(e: AuditEvent, previous?: AuditEvent, inputCostPerMillion?: number): EventDetailGroup[] {
  const groups: EventDetailGroup[] = [];
  const add = (title: string, rows: Array<[string, string | undefined]>, basis?: EventDetailGroup["basis"]): void => {
    const present = rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
    if (present.length > 0) groups.push({ title, ...(basis ? { basis } : {}), rows: present });
  };
  const tokens = (value: unknown): string | undefined => {
    const n = finite(value);
    return n === undefined ? undefined : count(n);
  };
  const ms = finite(e.duration_ms);
  const exitCode = finite(e.provider_exit_code);

  const failure = failureOf(e);
  add("What went wrong", failure ? [["Reason", failure.summary], ["Try this", failure.advice]] : []);

  add("Call", [
    ["Tool", text(e.tool)],
    ["Provider", text(e.provider)],
    ["Model", text(e.model) || (e.event === "ask" && e.provider ? "Provider default" : undefined)],
    ["Route", ROUTES[text(e.route)]],
    ["Outcome", e.event === "mcp_call" || e.event === "gc_run"
      ? (e.ok === true ? "Succeeded" : e.ok === false ? "Failed" : undefined)
      : exitCode === undefined ? undefined : exitCode === 0 ? "Succeeded" : `Failed with exit code ${exitCode}`],
    ["Duration", ms === undefined ? undefined : seconds(ms)],
    ["Your prompt", finite(e.prompt_chars) === undefined ? undefined : `${tokens(e.prompt_chars)} characters`]
  ]);

  add("Compared with the last successful call", previous ? comparison(e, previous) : []);

  if (isUsageEvent(e)) {
    const usage = computeMeasuredSavings([e], {
      inputCostPerMillion: inputCostPerMillion ?? 0,
      cachedInputCostPerMillion: (inputCostPerMillion ?? 0) * DEFAULT_CACHED_PRICE_RATIO
    });
    const share = measuredCacheHitRate(usage);
    add("Tokens used", [
      ["Input, total", count(promptTokens(e))],
      ["Reused from cache", tokens(e.usage_cached_input_tokens)],
      ["Newly read", tokens(e.usage_input_tokens)],
      ["Written to cache", finite(e.usage_cache_creation_tokens) ? tokens(e.usage_cache_creation_tokens) : undefined],
      ["Answer", tokens(e.usage_output_tokens)],
      ["Share reused", share === null ? undefined : `${Math.floor(share * 100)}%`]
    ], e.usage_source === "manual" ? "entered by hand" : "measured");
    const promptMs = finite(e.usage_prompt_ms);
    const outputMs = finite(e.usage_output_ms);
    add("Time in the model", [
      ["Reading the prompt", promptMs === undefined ? undefined : seconds(promptMs)],
      ["Writing the answer", outputMs === undefined ? undefined : seconds(outputMs)]
    ], "measured");
    if (inputCostPerMillion !== undefined) {
      const amount = `${usage.savings < 0 ? "-" : ""}$${Math.abs(usage.savings).toFixed(4)}`;
      add("Cost", [[`Saved at $${inputCostPerMillion} per million`, amount]], "estimated");
    }
  }

  add("Context", [
    ["Static block", tokens(e.static_block_tokens)],
    ["State layer", tokens(e.state_layer_tokens)],
    ["Dynamic input", tokens(e.dynamic_input_tokens)],
    ["Total", tokens(e.budget_tokens)],
    ["Warning limit", tokens(e.warning_limit)],
    ["Hard limit", tokens(e.hard_limit)],
    ["Budget", BUDGET_STATUS[text(e.budget_status)]],
    ["Counted with", text(e.tokenizer)]
  ], "estimated");

  add("Memory cleanup", [
    ["Before", tokens(e.original_approx_tokens)],
    ["After", tokens(e.compacted_approx_tokens)]
  ], "estimated");

  add("Burst", [
    ["Calls", tokens(e.event_count)],
    ["Within", finite(e.window_ms) === undefined ? undefined : seconds(finite(e.window_ms)!)]
  ]);

  add("Stable part", [
    ["Same as the call before", typeof e.prefix_stable === "boolean" ? (e.prefix_stable ? "Yes" : previous ? "No" : "No, or first call") : undefined],
    ["Prefix hash", text(e.prefix_hash, 64)],
    ["Static block hash", text(e.static_block_hash, 64)],
    ["State layer hash", text(e.state_layer_hash, 64)]
  ]);

  add("Session", [
    ["Session ID", text(e.session_id) || "None"],
    ["Started from commit", text(e.base_git_sha, 40)],
    ["Tracked files", tokens(e.tracked_path_count)],
    ["Memory reset", typeof e.reset_memory === "boolean" ? (e.reset_memory ? "Yes" : "No") : undefined]
  ]);

  return groups;
}
