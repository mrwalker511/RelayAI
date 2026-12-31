import { sha256 } from "./prefix-hash.js";
import type { StaticBlockInput } from "./static-block.js";

/** The pieces that make up the cacheable prefix, named as a person would look for them. */
export const PREFIX_PARTS = {
  project_rules: "project-rules.md",
  architecture_notes: "architecture-notes.md",
  source_snapshot: "code map",
  domain_context: "trunk.md",
  semantic_state: "saved memory",
  file_index: "project file list"
} as const;

export type PrefixPart = keyof typeof PREFIX_PARTS;
export type PrefixPartHashes = Partial<Record<PrefixPart, string>>;

const FILE_INDEX_HEADING = "\n\n## File Index\n\n";

/** One short hash per part, so a later change can be traced to the part that caused it. */
export function hashPrefixParts(input: StaticBlockInput, stateLayer: string): PrefixPartHashes {
  const short = (value: string | undefined): string => sha256(value ?? "").slice(0, 16);
  // The state JSON escapes its newlines, so the first heading is always the real one.
  const split = stateLayer.indexOf(FILE_INDEX_HEADING);
  return {
    project_rules: short(input.projectRules),
    architecture_notes: short(input.architectureNotes),
    ...(input.domainContext ? { domain_context: short(input.domainContext) } : { source_snapshot: short(input.sourceSnapshot) }),
    semantic_state: short(stateLayer.slice(0, split)),
    file_index: short(stateLayer.slice(split))
  };
}

/** Parts that differ, or null when either side was recorded without part hashes. */
export function changedPrefixParts(before: unknown, after: unknown): PrefixPart[] | null {
  if (typeof before !== "object" || before === null || typeof after !== "object" || after === null) return null;
  const [a, b] = [before as PrefixPartHashes, after as PrefixPartHashes];
  return (Object.keys(PREFIX_PARTS) as PrefixPart[]).filter((part) => a[part] !== b[part]);
}

export const namePrefixParts = (parts: PrefixPart[]): string => parts.map((part) => PREFIX_PARTS[part]).join(", ");
