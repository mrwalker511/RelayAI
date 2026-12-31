import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadRelayConfig } from "./config/load-config.js";
import type { LoadedRelayConfig } from "./config/load-config.js";
import { resolveTokenBudget } from "./config/relay-config.js";
import type { RelayConfig } from "./config/relay-config.js";
import { loadHierarchicalContext, renderBranchSections } from "./context/hierarchical-loader.js";
import { buildDynamicInput } from "./context/dynamic-input.js";
import { buildPromptPayload } from "./context/payload-builder.js";
import { getPrefixHash } from "./context/prefix-hash.js";
import { buildStateLayer } from "./context/state-layer.js";
import { buildStaticBlock } from "./context/static-block.js";
import type { PromptZones } from "./context/zones.js";
import { getGitDiffSince } from "./git/diff.js";
import { buildPrioritizedFileIndex, listTrackedFiles } from "./git/tracked-files.js";
import { createEmptySemanticState, serializeSemanticState, trimSemanticState } from "./memory/semantic-state.js";
import type { SemanticState } from "./memory/semantic-state.js";
import { checkTokenBudget, inspectZoneTokens } from "./tokens/budget.js";
import { estimateTokens } from "./tokens/tokenizer.js";
import { readOptional } from "./utils/fs.js";

export interface RelayWorkspaceOptions {
  cwd?: string;
  prompt?: string;
}

export interface RelayWorkspaceSnapshot {
  cwd: string;
  relay_dir: string;
  config: LoadedRelayConfig;
  session: {
    exists: boolean;
    path: string;
    valid: boolean;
    error: string | null;
    data: Record<string, unknown>;
    session_id: unknown;
    base_git_sha: string | null;
    prefix_hash: string | null;
    static_block_hash: string | null;
    state_layer_hash: string | null;
    created_at: unknown;
    tracked_path_count: number;
  };
  state: {
    semantic_state_path: string;
    exists: boolean;
    valid_json: boolean;
    error: string | null;
    json: string;
    parsed: SemanticState | null;
  };
  git: {
    base_ref: string;
    diff: string;
    diff_present: boolean;
    diff_tokens: number;
    /** Why the diff could not be read; null when it was read successfully. */
    error: string | null;
  };
  files: {
    tracked_paths: string[];
    included_paths: string[];
    tracked_path_count: number;
    included_path_count: number;
  };
  zones: PromptZones;
  payload: string;
  prefix: {
    current_hash: string;
    session_hash: string | null;
    matches_session: boolean | null;
    current_zone_hashes: {
      static_block: string;
      state_layer: string;
    };
    session_zone_hashes: {
      static_block: string | null;
      state_layer: string | null;
    };
    changed_zones: Array<"static_block" | "state_layer">;
    drift_reasons: string[];
  };
  zone_tokens: {
    static_block: number;
    state_layer: number;
    dynamic_input: number;
    total: number;
  };
  budget: {
    tokens: number;
    status: "ok" | "warning" | "requires_confirmation" | "blocked";
    message: string;
    warning_limit: number;
    confirmation_threshold: number;
    hard_limit: number;
  };
}

function parseJsonObject(text: string): { valid: boolean; data: Record<string, unknown>; error: string | null } {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { valid: true, data: parsed as Record<string, unknown>, error: null };
    }
    return { valid: false, data: {}, error: "JSON value is not an object." };
  } catch (error) {
    return { valid: false, data: {}, error: (error as Error).message };
  }
}

function readSemanticState(statePath: string): RelayWorkspaceSnapshot["state"] {
  const fallback = serializeSemanticState(createEmptySemanticState());
  const exists = existsSync(statePath);
  const json = readOptional(statePath, fallback);

  try {
    return {
      semantic_state_path: statePath,
      exists,
      valid_json: true,
      error: null,
      json,
      parsed: JSON.parse(json) as SemanticState
    };
  } catch (error) {
    return {
      semantic_state_path: statePath,
      exists,
      valid_json: false,
      error: (error as Error).message,
      json,
      parsed: null
    };
  }
}

function readSession(sessionPath: string): RelayWorkspaceSnapshot["session"] {
  const exists = existsSync(sessionPath);
  const parsed = parseJsonObject(readOptional(sessionPath, "{}"));
  const data = parsed.data;
  const trackedPaths = Array.isArray(data.tracked_paths) ? data.tracked_paths : [];

  return {
    exists,
    path: sessionPath,
    valid: parsed.valid,
    error: parsed.error,
    data,
    session_id: data.session_id ?? null,
    base_git_sha: typeof data.base_git_sha === "string" ? data.base_git_sha : null,
    prefix_hash: typeof data.prefix_hash === "string" ? data.prefix_hash : null,
    static_block_hash: typeof data.static_block_hash === "string" ? data.static_block_hash : null,
    state_layer_hash: typeof data.state_layer_hash === "string" ? data.state_layer_hash : null,
    created_at: data.created_at ?? null,
    tracked_path_count: trackedPaths.length
  };
}

function buildPrefixReport(
  staticBlock: string,
  stateLayer: string,
  session: RelayWorkspaceSnapshot["session"]
): RelayWorkspaceSnapshot["prefix"] {
  const currentHash = getPrefixHash(staticBlock, stateLayer);
  const staticBlockHash = getPrefixHash(staticBlock, "");
  const stateLayerHash = getPrefixHash(stateLayer, "");
  const changedZones: Array<"static_block" | "state_layer"> = [];

  if (session.static_block_hash && session.static_block_hash !== staticBlockHash) {
    changedZones.push("static_block");
  }
  if (session.state_layer_hash && session.state_layer_hash !== stateLayerHash) {
    changedZones.push("state_layer");
  }

  const matchesSession = session.prefix_hash ? currentHash === session.prefix_hash : null;
  return {
    current_hash: currentHash,
    session_hash: session.prefix_hash,
    matches_session: matchesSession,
    current_zone_hashes: {
      static_block: staticBlockHash,
      state_layer: stateLayerHash
    },
    session_zone_hashes: {
      static_block: session.static_block_hash,
      state_layer: session.state_layer_hash
    },
    changed_zones: changedZones,
    drift_reasons: matchesSession === false
      ? changedZones.length > 0 ? changedZones.map((zone) => `${zone}_prefix_changed`) : ["static_or_state_prefix_changed"]
      : []
  };
}

function resolveStateLayerInputs(
  cwd: string,
  config: RelayConfig,
  state: SemanticState | null
): { semanticStateJson: string; fileIndex: string[] } {
  const priorityPaths = [
    ...(state?.code_changes ?? []),
    ...(state?.next_actions ?? []),
  ].join(" ").match(/[\w./\\-]+\.[a-z]+/g) ?? [];
  return {
    semanticStateJson: serializeSemanticState(state ? trimSemanticState(state, { cwd }) : createEmptySemanticState()),
    fileIndex: buildPrioritizedFileIndex(cwd, { limit: config.files.maxIndex, priorityPaths })
  };
}

/**
 * Builds STATE_LAYER from the workspace. Every command must use this: the state
 * layer is part of the cached prefix, so building it in two different ways
 * looks like prefix drift.
 */
export function readStateLayer(cwd: string, config: RelayConfig): string {
  const { parsed } = readSemanticState(join(cwd, ".relay", "memory", "semantic-state.json"));
  const { semanticStateJson, fileIndex } = resolveStateLayerInputs(cwd, config, parsed);
  return buildStateLayer({ semanticStateJson, fileIndex: fileIndex.join("\n") });
}

export function readRelayWorkspace(options: RelayWorkspaceOptions = {}): RelayWorkspaceSnapshot {
  const cwd = options.cwd ?? process.cwd();
  const prompt = options.prompt ?? "(inspect)";
  const relayDir = join(cwd, ".relay");
  const config = loadRelayConfig(relayDir);
  const state = readSemanticState(join(relayDir, "memory", "semantic-state.json"));
  const session = readSession(join(relayDir, "session.json"));
  const baseRef = (session.base_git_sha && session.base_git_sha !== "unknown") ? session.base_git_sha : "HEAD";
  const trackedPaths = listTrackedFiles(cwd);
  const { semanticStateJson, fileIndex: includedPaths } = resolveStateLayerInputs(cwd, config.value, state.parsed);
  let gitDiff = "";
  let gitError: string | null = null;
  try {
    gitDiff = getGitDiffSince(baseRef, cwd);
  } catch (error) {
    // Proceed without a diff, but report it: a failed read must not look like "no changes".
    gitError = (error as Error).message.replace(/\s+/g, " ").slice(0, 300);
  }
  const sourceSnapshotRaw = readOptional(join(relayDir, "memory", "source-snapshot.md")) || undefined;
  const sigemapPath = join(relayDir, "sigmap.md");
  const sourceSnapshot =
    sourceSnapshotRaw && !sourceSnapshotRaw.includes("Paste stable key source files here")
      ? sourceSnapshotRaw
      : existsSync(sigemapPath) ? readOptional(sigemapPath) : sourceSnapshotRaw;

  const tokenizerOptions = { provider: config.value.tokens.provider, model: config.value.tokens.model };

  // The trunk is stable and belongs in the cacheable STATIC_BLOCK; the
  // prompt-selected branches are volatile and go into DYNAMIC_INPUT so they
  // never bust the cached prefix.
  let domainContext: string | undefined;
  let relevantContext: string | undefined;
  if (config.value.context.hierarchical) {
    const contextDir = join(cwd, config.value.context.contextDir);
    const hc = loadHierarchicalContext({ contextDir, prompt, gitDiff, maxBranches: config.value.context.maxBranches });
    domainContext = hc.trunk;
    relevantContext = renderBranchSections(hc.branches) || undefined;
  }

  const zones = {
    staticBlock: buildStaticBlock({
      projectRules: readOptional(join(relayDir, "memory", "project-rules.md")) || undefined,
      architectureNotes: readOptional(join(relayDir, "memory", "architecture-notes.md")) || undefined,
      sourceSnapshot,
      domainContext,
    }),
    stateLayer: buildStateLayer({ semanticStateJson, fileIndex: includedPaths.join("\n") }),
    dynamicInput: buildDynamicInput({ prompt, gitDiff: gitError ?? gitDiff, relevantContext, tokenizerOptions })
  };
  const payload = buildPromptPayload(zones);
  const zoneTokens = inspectZoneTokens(zones, tokenizerOptions);
  const resolvedTokens = resolveTokenBudget(config.value);
  const budget = checkTokenBudget(payload, resolvedTokens, tokenizerOptions);

  return {
    cwd,
    relay_dir: relayDir,
    config,
    session,
    state,
    git: {
      base_ref: baseRef,
      diff: gitDiff,
      diff_present: gitDiff.trim().length > 0,
      diff_tokens: estimateTokens(gitDiff, tokenizerOptions).tokens,
      error: gitError
    },
    files: {
      tracked_paths: trackedPaths,
      included_paths: includedPaths,
      tracked_path_count: trackedPaths.length,
      included_path_count: includedPaths.length
    },
    zones,
    payload,
    prefix: buildPrefixReport(zones.staticBlock, zones.stateLayer, session),
    zone_tokens: {
      static_block: zoneTokens.staticBlock,
      state_layer: zoneTokens.stateLayer,
      dynamic_input: zoneTokens.dynamicInput,
      total: zoneTokens.total
    },
    budget: {
      tokens: budget.tokens,
      status: budget.status,
      message: budget.message,
      warning_limit: resolvedTokens.warningLimit,
      confirmation_threshold: resolvedTokens.requireConfirmationAbove,
      hard_limit: resolvedTokens.hardLimit
    }
  };
}

export type HealthStatus = "ok" | "warning" | "error";

export type HealthFindingId = "config" | "token_budget" | "git_delta" | "session" | "prefix" | "semantic_state";

export interface HealthFinding {
  id: HealthFindingId;
  status: HealthStatus;
  message: string;
  /** Safe to show in a browser: never quotes raw error text, which can contain file contents. */
  summary: string;
}

/** Findings come back in priority order, most important first. */
export function summarizeContextHealth(snapshot: RelayWorkspaceSnapshot): {
  status: HealthStatus;
  findings: HealthFinding[];
} {
  const { config, session, state, prefix, budget, git } = snapshot;
  const finding = (id: HealthFindingId, status: HealthStatus, message: string, summary = message): HealthFinding =>
    ({ id, status, message, summary });
  const limit = (n: number): string => n.toLocaleString("en-US");

  const findings: HealthFinding[] = [
    config.valid
      ? finding("config", "ok", ".relay/config.json is valid or defaults are in use.")
      : finding("config", "error", config.error ?? ".relay/config.json is invalid.",
        ".relay/config.json is invalid, so Relay is using default settings."),
    budget.status === "blocked"
      ? finding("token_budget", "error", budget.message,
        `The context is over the hard limit of ${limit(budget.hard_limit)} tokens, so run relay gc run.`)
      : budget.status === "warning" || budget.status === "requires_confirmation"
        ? finding("token_budget", "warning", budget.message,
          `The context is over the warning limit of ${limit(budget.warning_limit)} tokens.`)
        : finding("token_budget", "ok", budget.message),
    git.error
      ? finding("git_delta", "warning", git.error, "Relay could not read the git diff.")
      : git.diff_tokens > 20000
        ? finding("git_delta", "warning", `Git delta is large (${git.diff_tokens.toLocaleString()} estimated tokens).`,
          "The git diff since the session started is very large.")
        : finding("git_delta", "ok", git.diff_present ? "Git delta is present." : "No git delta is present."),
    !session.exists
      ? finding("session", "warning", "No active Relay session found; git diff falls back to HEAD.",
        "No Relay session is active, so run relay session start.")
      : session.valid
        ? finding("session", "ok", "Relay session metadata is readable.")
        : finding("session", "error", session.error ?? ".relay/session.json is invalid.",
          ".relay/session.json cannot be read, so run relay session start."),
    prefix.matches_session === false
      ? finding("prefix", "warning", `Prefix drift detected: ${prefix.drift_reasons.join(", ") || "prefix changed"}.`,
        "The stable part of the prompt has changed since the session started.")
      : finding("prefix", "ok", "Prefix hash is stable for the available session metadata."),
    !state.exists
      ? finding("semantic_state", "warning", "No semantic state file found; empty state is used.",
        "There is no saved memory file, so Relay is using empty memory.")
      : state.valid_json
        ? finding("semantic_state", "ok", "Semantic state is readable.")
        : finding("semantic_state", "error", state.error ?? "Semantic state is invalid JSON.",
          "The saved memory file is not valid JSON, so run relay gc restore.")
  ];

  const status = findings.some((f) => f.status === "error")
    ? "error"
    : findings.some((f) => f.status === "warning") ? "warning" : "ok";
  return { status, findings };
}
