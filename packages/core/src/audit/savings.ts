import type { AuditEvent } from "./audit-log.js";
import { filterAuditLog } from "./audit-log.js";
import {
  computeMeasuredCost,
  estimateZoneAwareInputCost
} from "../tokens/cost-estimator.js";
import type { MeasuredPricing, ZoneAwareCostEstimate } from "../tokens/cost-estimator.js";

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Cache reads as a share of the input price, when no cached price is given. */
export const DEFAULT_CACHED_PRICE_RATIO = 0.1;

/** An event that carries token usage reported by a provider or entered by hand. */
export function isUsageEvent(e: AuditEvent): boolean {
  return (e.event === "ask" || e.event === "usage")
    && e.usage_source !== undefined
    && asNumber(e.usage_input_tokens) !== undefined;
}

/** All input tokens of a call: uncached, cache reads and cache writes. Missing counts are zero. */
export function inputTokenSum(input: unknown, cached: unknown, cacheCreation: unknown): number {
  return (asNumber(input) ?? 0) + (asNumber(cached) ?? 0) + (asNumber(cacheCreation) ?? 0);
}

export interface PrefixStabilitySummary {
  asks: number;
  stableAsks: number;
  firstCall: boolean;
  /** stableAsks / (asks - 1); 0 when there is at most one ask. */
  stabilityRate: number;
}

export function summarizePrefixStability(events: AuditEvent[], sessionId?: string): PrefixStabilitySummary {
  const asks = filterAuditLog(events, { event: "ask", session_id: sessionId });
  const total = asks.length;
  const stableAsks = asks.filter((e) => e.prefix_stable === true).length;
  return {
    asks: total,
    stableAsks,
    firstCall: total <= 1,
    stabilityRate: total > 1 ? stableAsks / (total - 1) : 0
  };
}

export interface MeasuredSavingsResult {
  callsWithUsage: number;
  totalInputTokens: number;
  totalCachedInputTokens: number;
  totalCacheCreationTokens: number;
  totalOutputTokens: number;
  actualCost: number;
  baselineCost: number;
  savings: number;
  inputCost: number;
  cachedReadCost: number;
  cacheCreationCost: number;
  outputCost: number;
}

/**
 * Aggregate recorded provider/manual usage into MEASURED cost and savings.
 * Summing tokens then costing is equivalent to costing per call then summing
 * (cost is linear in tokens), so the aggregate is exact.
 */
export function computeMeasuredSavings(
  events: AuditEvent[],
  pricing: MeasuredPricing,
  sessionId?: string
): MeasuredSavingsResult {
  const candidates = events.filter((e) => (!sessionId || e.session_id === sessionId) && isUsageEvent(e));

  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalCacheCreationTokens = 0;
  let totalOutputTokens = 0;
  for (const e of candidates) {
    totalInputTokens += asNumber(e.usage_input_tokens) ?? 0;
    totalCachedInputTokens += asNumber(e.usage_cached_input_tokens) ?? 0;
    totalCacheCreationTokens += asNumber(e.usage_cache_creation_tokens) ?? 0;
    totalOutputTokens += asNumber(e.usage_output_tokens) ?? 0;
  }

  const cost = computeMeasuredCost(
    {
      inputTokens: totalInputTokens,
      cachedInputTokens: totalCachedInputTokens,
      cacheCreationTokens: totalCacheCreationTokens,
      outputTokens: totalOutputTokens
    },
    pricing
  );

  return {
    callsWithUsage: candidates.length,
    totalInputTokens,
    totalCachedInputTokens,
    totalCacheCreationTokens,
    totalOutputTokens,
    actualCost: cost.actualCost,
    baselineCost: cost.baselineCost,
    savings: cost.savings,
    inputCost: cost.inputCost,
    cachedReadCost: cost.cachedReadCost,
    cacheCreationCost: cost.cacheCreationCost,
    outputCost: cost.outputCost
  };
}

/** Share of all input tokens served from cache, or null when no input tokens were recorded. */
export function measuredCacheHitRate(
  totals: Pick<MeasuredSavingsResult, "totalInputTokens" | "totalCachedInputTokens" | "totalCacheCreationTokens">
): number | null {
  const seen = inputTokenSum(totals.totalInputTokens, totals.totalCachedInputTokens, totals.totalCacheCreationTokens);
  return seen > 0 ? totals.totalCachedInputTokens / seen : null;
}

/** Below this many new tokens, reading time is mostly fixed overhead and says little about speed. */
export const MIN_TOKENS_FOR_READ_SPEED = 100;

export interface TimingSummary {
  calls: number;
  avgPromptMs: number;
  avgOutputMs: number;
  /** Reading the prompt as a share of reading plus writing. */
  promptShare: number;
  outputTokensPerSecond: number | null;
  /** Null until a call has read enough new tokens to measure the speed. */
  promptTokensPerSecond: number | null;
  /** ESTIMATE: reused tokens at the measured reading speed. Null when that speed is unknown. */
  estimatedMsSaved: number | null;
}

/** Splits provider time into reading the prompt and writing the answer, or null when no call reported it. */
export function summarizeTimings(events: AuditEvent[], sessionId?: string): TimingSummary | null {
  const timed = events.filter((e) => (!sessionId || e.session_id === sessionId) && isUsageEvent(e)
    && asNumber(e.usage_prompt_ms) !== undefined && asNumber(e.usage_output_ms) !== undefined);
  if (timed.length === 0) return null;
  const sum = (list: AuditEvent[], key: string): number => list.reduce((total, e) => total + (asNumber(e[key]) ?? 0), 0);
  const perSecond = (tokens: number, ms: number): number | null => (tokens > 0 && ms > 0 ? tokens / ms * 1000 : null);

  const promptMs = sum(timed, "usage_prompt_ms");
  const outputMs = sum(timed, "usage_output_ms");
  const reads = timed.filter((e) => (asNumber(e.usage_input_tokens) ?? 0) >= MIN_TOKENS_FOR_READ_SPEED);
  const promptTokensPerSecond = perSecond(sum(reads, "usage_input_tokens"), sum(reads, "usage_prompt_ms"));
  return {
    calls: timed.length,
    avgPromptMs: promptMs / timed.length,
    avgOutputMs: outputMs / timed.length,
    promptShare: promptMs + outputMs > 0 ? promptMs / (promptMs + outputMs) : 0,
    outputTokensPerSecond: perSecond(sum(timed, "usage_output_tokens"), outputMs),
    promptTokensPerSecond,
    estimatedMsSaved: promptTokensPerSecond === null ? null : sum(timed, "usage_cached_input_tokens") / promptTokensPerSecond * 1000
  };
}

export interface ProjectedSavingsResult {
  stabilityRate: number;
  callsWithZoneTokens: number;
  avgStaticBlockTokens: number;
  avgStateLayerTokens: number;
  avgDynamicInputTokens: number;
  estimate: ZoneAwareCostEstimate;
}

/**
 * Project per-call savings from history: average the recorded zone tokens and
 * feed the MEASURED prefix-stability rate into the zone estimator as the cache
 * hit rate. This is explicitly a projection, not a measurement.
 */
export function projectSavingsFromHistory(
  events: AuditEvent[],
  pricing: { inputCostPerMillion: number; cachedInputCostPerMillion?: number },
  sessionId?: string
): ProjectedSavingsResult {
  const stability = summarizePrefixStability(events, sessionId);
  const asks = filterAuditLog(events, { event: "ask", session_id: sessionId }).filter(
    (e) => asNumber(e.static_block_tokens) !== undefined
  );

  const n = asks.length;
  const avg = (key: string): number =>
    n === 0 ? 0 : Math.round(asks.reduce((sum, e) => sum + (asNumber(e[key]) ?? 0), 0) / n);

  const avgStaticBlockTokens = avg("static_block_tokens");
  const avgStateLayerTokens = avg("state_layer_tokens");
  const avgDynamicInputTokens = avg("dynamic_input_tokens");

  const estimate = estimateZoneAwareInputCost({
    staticBlockTokens: avgStaticBlockTokens,
    stateLayerTokens: avgStateLayerTokens,
    dynamicInputTokens: avgDynamicInputTokens,
    inputCostPerMillion: pricing.inputCostPerMillion,
    cachedInputCostPerMillion: pricing.cachedInputCostPerMillion,
    expectedCacheHitRate: stability.stabilityRate
  });

  return {
    stabilityRate: stability.stabilityRate,
    callsWithZoneTokens: n,
    avgStaticBlockTokens,
    avgStateLayerTokens,
    avgDynamicInputTokens,
    estimate
  };
}
