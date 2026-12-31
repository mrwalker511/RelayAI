import type { AuditEvent } from "../audit/audit-log.js";
import {
  computeMeasuredSavings,
  DEFAULT_CACHED_PRICE_RATIO,
  inputTokenSum,
  isUsageEvent,
  measuredCacheHitRate
} from "../audit/savings.js";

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
const seconds = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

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

/** One-line result for the activity list. */
export function describeEvent(e: AuditEvent): { result: string; failed: boolean } {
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
      if (isUsageEvent(e)) {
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
      if (isUsageEvent(e)) {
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

/**
 * Everything recorded about one event, grouped for reading. Fields are named one by
 * one: an entry can hold values that must not reach the browser, so an unknown field
 * is never passed through. Fields the entry lacks are left out, not shown as zero.
 */
export function eventDetails(e: AuditEvent, inputCostPerMillion?: number): EventDetailGroup[] {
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

  add("Call", [
    ["Tool", text(e.tool)],
    ["Provider", text(e.provider)],
    ["Model", text(e.model) || (e.event === "ask" && e.provider ? "Provider default" : undefined)],
    ["Route", ROUTES[text(e.route)]],
    ["Outcome", e.event === "mcp_call" || e.event === "gc_run"
      ? (e.ok === true ? "Succeeded" : e.ok === false ? "Failed" : undefined)
      : exitCode === undefined ? undefined : exitCode === 0 ? "Succeeded" : `Failed with exit code ${exitCode}`],
    ["Duration", ms === undefined ? undefined : seconds(ms)],
    ["Your prompt", finite(e.prompt_chars) === undefined ? undefined : `${tokens(e.prompt_chars)} characters, text not logged`]
  ]);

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
    ["Same as the call before", typeof e.prefix_stable === "boolean" ? (e.prefix_stable ? "Yes" : "No, or first call") : undefined],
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
