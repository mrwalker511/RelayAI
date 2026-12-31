import { execFileSync } from "node:child_process";
import type { PrefixPartHashes } from "../context/prefix-parts.js";

export interface SessionSnapshot {
  session_id: string;
  base_git_sha: string;
  prefix_hash?: string;
  static_block_hash?: string;
  state_layer_hash?: string;
  prefix_parts?: PrefixPartHashes;
  tracked_paths: string[];
  created_at: string;
}

export function getCurrentGitSha(cwd = process.cwd()): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"]
    }).trim();
    return sha;
  } catch (err) {
    const msg = (err as Error).message ?? "";
    if (msg.includes("ambiguous argument") || msg.includes("unknown revision")) {
      process.stderr.write("[relay] Warning: no commits yet — base SHA will be recorded on first commit.\n");
    } else {
      process.stderr.write(`[relay] Warning: could not resolve git HEAD: ${msg}\n`);
    }
    return "";
  }
}

export interface SessionPrefixHashes {
  prefixHash?: string;
  staticBlockHash?: string;
  stateLayerHash?: string;
  parts?: PrefixPartHashes;
}

export function createSessionSnapshot(
  trackedPaths: string[],
  prefixHashes: string | SessionPrefixHashes = {}
): SessionSnapshot {
  const hashes = typeof prefixHashes === "string" ? { prefixHash: prefixHashes } : prefixHashes;

  return {
    session_id: `sess_${Date.now().toString(36)}`,
    base_git_sha: getCurrentGitSha(),
    prefix_hash: hashes.prefixHash,
    static_block_hash: hashes.staticBlockHash,
    state_layer_hash: hashes.stateLayerHash,
    prefix_parts: hashes.parts,
    tracked_paths: trackedPaths,
    created_at: new Date().toISOString()
  };
}
