import { join } from "node:path";
import { readOptional } from "../utils/fs.js";
import { deepMerge } from "../utils/merge.js";
import { DEFAULT_RELAY_CONFIG, RelayConfigSchema, type RelayConfig } from "./relay-config.js";

export interface LoadedRelayConfig {
  valid: boolean;
  path: string;
  /** Why the config was rejected; null when valid. `value` then holds the defaults. */
  error: string | null;
  /** A problem that did not stop loading, such as a missing base config file. */
  warning: string | null;
  value: RelayConfig;
}

function parseJson(text: string, label: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

function validate(raw: unknown, label: string): RelayConfig {
  const result = RelayConfigSchema.safeParse(raw);
  if (!result.success) throw new Error(`${label} is invalid: ${result.error.message}`);
  return result.data;
}

/**
 * Loads `.relay/config.json`, merged over the optional RELAY_BASE_CONFIG file.
 * Every command and the MCP server must use this so they enforce the same
 * settings. It never throws or exits; callers decide how to report `error`.
 */
export function loadRelayConfig(relayDir: string): LoadedRelayConfig {
  const path = join(relayDir, "config.json");
  let warning: string | null = null;

  try {
    let base: Record<string, unknown> | undefined;
    const basePath = process.env["RELAY_BASE_CONFIG"];
    if (basePath) {
      const baseText = readOptional(basePath);
      if (baseText) {
        const label = `RELAY_BASE_CONFIG file ${basePath}`;
        base = parseJson(baseText, label);
        validate(base, label);
      } else {
        warning = `RELAY_BASE_CONFIG file not found: ${basePath}`;
      }
    }

    const localText = readOptional(path);
    const local = localText ? parseJson(localText, ".relay/config.json") : {};
    const value = base
      ? validate(deepMerge(base, local), "merged config")
      : validate(local, ".relay/config.json");
    return { valid: true, path, error: null, warning, value };
  } catch (error) {
    return { valid: false, path, error: (error as Error).message, warning, value: DEFAULT_RELAY_CONFIG };
  }
}
