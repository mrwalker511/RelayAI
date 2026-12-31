import test from "node:test";
import assert from "node:assert/strict";
import { changedPrefixParts, hashPrefixParts, namePrefixParts } from "./prefix-parts.js";
import { buildStateLayer } from "./state-layer.js";

const state = (goal: string, files: string) =>
  buildStateLayer({ semanticStateJson: JSON.stringify({ current_goal: goal }, null, 2), fileIndex: files });

test("a change is traced to the part that caused it", () => {
  const base = hashPrefixParts({ projectRules: "r", domainContext: "t" }, state("g", "a.ts"));
  const changed = (input: Parameters<typeof hashPrefixParts>[0], layer: string) => changedPrefixParts(base, hashPrefixParts(input, layer));
  assert.deepEqual(changed({ projectRules: "r", domainContext: "t" }, state("g", "a.ts")), []);
  assert.deepEqual(changed({ projectRules: "r", domainContext: "t2" }, state("g", "a.ts")), ["domain_context"]);
  assert.deepEqual(changed({ projectRules: "r", domainContext: "t" }, state("g", "a.ts\nb.ts")), ["file_index"]);
  assert.deepEqual(changed({ projectRules: "r", domainContext: "t" }, state("\n\n## File Index\n\n", "a.ts")), ["semantic_state"]);
  assert.equal(namePrefixParts(["domain_context", "file_index"]), "trunk.md, project file list");
});

test("entries recorded without part hashes are unknown, not unchanged", () => {
  assert.equal(changedPrefixParts(undefined, {}), null);
});
