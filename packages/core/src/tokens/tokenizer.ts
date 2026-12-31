import { getEncoding } from "js-tiktoken";

export interface TokenEstimate {
  tokens: number;
  tokenizer: string;
}

export interface TokenEstimateOptions {
  provider?: string;
  model?: string;
  /** Overrides the provider-derived correction factor when set. */
  correctionFactor?: number;
}

type EncodingName = "cl100k_base" | "o200k_base";

/**
 * Claude does not publish an offline tokenizer, and `@anthropic-ai/sdk`'s
 * `countTokens` is a network call that this offline-first tool must not make.
 * `cl100k_base` is the closest widely-available proxy, but Claude's tokenizer
 * empirically emits modestly MORE tokens than GPT for the same English/code
 * text — observed in the ~10-20% range depending on content. We multiply the
 * base count by 1.15 (mid-band, deliberately slightly conservative) so budget
 * checks fail safe (warn/block a little early rather than silently overrun a
 * real context window). This is an estimate, not ground truth, so it is
 * overridable via `opts.correctionFactor` or the RELAY_CLAUDE_TOKEN_FACTOR env var.
 */
export const CLAUDE_TOKEN_CORRECTION_FACTOR = 1.15;

const _encoders = new Map<EncodingName, ReturnType<typeof getEncoding> | null>();
const _tokenCache = new Map<string, Map<string, TokenEstimate>>();
/** Bounds the cache for long-running processes (dashboard, MCP server), where every edit is a new text. */
const MAX_CACHED_CHARS = 8_000_000;
let _cachedChars = 0;

function getEncoder(name: EncodingName): ReturnType<typeof getEncoding> | null {
  if (!_encoders.has(name)) {
    try {
      _encoders.set(name, getEncoding(name));
    } catch {
      _encoders.set(name, null);
    }
  }
  return _encoders.get(name) ?? null;
}

function isNewerOpenAiModel(model: string): boolean {
  // gpt-5 covers gpt-5 and gpt-5-codex (Codex CLI's default family).
  return /^(gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4)/.test(model);
}

function isClaudeModel(model: string): boolean {
  return /^claude/.test(model);
}

function selectEncoding(provider: string, model: string): EncodingName {
  if ((provider === "openai" || provider === "copilot") && isNewerOpenAiModel(model)) {
    return "o200k_base";
  }
  return "cl100k_base";
}

function resolveClaudeFactor(opts: TokenEstimateOptions): number {
  if (typeof opts.correctionFactor === "number") return opts.correctionFactor;
  const fromEnv = Number(process.env.RELAY_CLAUDE_TOKEN_FACTOR);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return CLAUDE_TOKEN_CORRECTION_FACTOR;
}

// The encoder slows down quadratically on unbroken runs of one character class
// (minified data, long separators), so those runs are counted in slices.
const RUN_SLICE = 50;
const LONG_RUN = /\p{L}{501,}|\s{501,}|[^\s\p{L}\p{N}]{501,}/gu;

function countTokens(enc: ReturnType<typeof getEncoding>, text: string): number {
  // Empty special-token lists: text such as "<|endoftext|>" is counted as plain
  // text. By default the encoder throws on it.
  const count = (part: string) => (part ? enc.encode(part, [], []).length : 0);

  let total = 0;
  let last = 0;
  for (const match of text.matchAll(LONG_RUN)) {
    total += count(text.slice(last, match.index));
    for (let i = 0; i < match[0].length; i += RUN_SLICE) total += count(match[0].slice(i, i + RUN_SLICE));
    last = match.index + match[0].length;
  }
  return total + count(text.slice(last));
}

export function estimateTokens(text: string, opts: TokenEstimateOptions = {}): TokenEstimate {
  const provider = (opts.provider ?? "").toLowerCase();
  const model = (opts.model ?? "").toLowerCase();
  const encodingName = selectEncoding(provider, model);

  const claudeRequested =
    provider === "anthropic" || (provider === "copilot" && isClaudeModel(model));
  const factor = claudeRequested ? resolveClaudeFactor(opts) : 1;

  // Cache lookup — keyed by encoding+factor in outer map, text in inner map.
  // Avoids re-encoding the same large text (e.g. git diffs) within a single invocation.
  const outerKey = `${encodingName}:${factor}`;
  if (_cachedChars > MAX_CACHED_CHARS) {
    _tokenCache.clear();
    _cachedChars = 0;
  }
  let innerCache = _tokenCache.get(outerKey);
  if (!innerCache) {
    innerCache = new Map();
    _tokenCache.set(outerKey, innerCache);
  }
  const cached = innerCache.get(text);
  if (cached !== undefined) return cached;

  const enc = getEncoder(encodingName);
  let result: TokenEstimate;

  if (!enc) {
    result = { tokens: Math.ceil(text.length / 4), tokenizer: "char_div_4_fallback" };
  } else {
    const baseTokens = countTokens(enc, text);
    // Claude (native Anthropic, or a Claude model routed through Copilot) is
    // estimated from the base encoding with an empirical correction factor.
    if (claudeRequested && factor !== 1) {
      result = { tokens: Math.ceil(baseTokens * factor), tokenizer: `${encodingName}*claude_factor` };
    } else {
      result = { tokens: baseTokens, tokenizer: encodingName };
    }
  }

  innerCache.set(text, result);
  _cachedChars += text.length;
  return result;
}
