/**
 * The fixed tasks of the live benchmark. Every task runs against the same commit of
 * this repository and is graded by a script, never by a model.
 *
 * Results are only comparable between runs with the same tasks, so change TASKS_VERSION
 * whenever a task, an edit or a check changes.
 */

export const TASKS_VERSION = 1;
/** The code the tasks are about. It predates the benchmark, so the answers are not in it. */
export const CORPUS_COMMIT = "ad5d4a474a85299e350c333790403833411e9fb6";

/** Replaces `find`, which must occur exactly once in the file, with `put`. */
export interface Edit {
  file: string;
  find: string;
  put: string;
}

interface Base {
  id: string;
  prompt: string;
}

/** A question whose answer is a fact in the code. */
export interface QuestionTask extends Base {
  kind: "question";
  /** Tests the text after the last "ANSWER:". */
  accept: (answer: string) => boolean;
  right: string;
  wrong: string;
}

/** Four uncommitted edits, one of which is a bug. The answer is the function that holds it. */
export interface ReviewTask extends Base {
  kind: "review";
  bug: Edit & { inFunction: string };
  harmless: Array<Edit & { inFunction: string }>;
}

/** A bug that is already committed, described by its symptom. */
export interface FixTask extends Base {
  kind: "fix";
  bug: Edit;
  /** A module, run from the project folder, that throws while the bug is there. */
  check: string;
  /** The module's own tests, restored before they run, so a fix cannot pass by editing them. */
  tests: string;
}

export type Task = QuestionTask | ReviewTask | FixTask;

const CORE = "packages/core/src";
const ONE_LINE = "End with one line that starts with \"ANSWER:\" and holds only";

/** Compares digits only, so "8,000, 3", "8000,3" and "8000 and 3" all count as the same answer. */
const exactly = (...wanted: string[]) => (answer: string): boolean => answer.replace(/\D/g, "") === wanted.join("");

const questions: QuestionTask[] = [
  {
    id: "q-untracked-files", kind: "question",
    prompt: `A project has 250 small new text files that git does not track yet. In the diff that Relay builds, how many of them are shown by name, and how many are only counted? ${ONE_LINE} the two numbers, separated by a comma and a space.`,
    accept: exactly("200", "50"), right: "200, 50", wrong: "250, 0"
  },
  {
    id: "q-hard-limit", kind: "question",
    prompt: `In .relay/config.json the token settings name provider "openai" and model "gpt-4o", and leave every limit at its default. Above how many tokens does Relay refuse to send a prompt? ${ONE_LINE} the number.`,
    accept: exactly("108800"), right: "108,800", wrong: "100000"
  },
  {
    id: "q-audit-rotation", kind: "question",
    prompt: `The audit log holds exactly 10,000 lines and its settings are the defaults. Relay appends one more event. How many lines does the file hold afterwards? ${ONE_LINE} the number.`,
    accept: exactly("8001"), right: "8001", wrong: "10000"
  },
  {
    id: "q-output-filter", kind: "question",
    prompt: `Runtime output of 500 different non-empty lines goes through Relay's output filter with default options. None of the lines looks like a failure or a success. How many original lines are kept from the start, and how many from the end? ${ONE_LINE} the two numbers, separated by a comma and a space.`,
    accept: exactly("180", "120"), right: "180, 120", wrong: "150, 150"
  },
  {
    id: "q-exit-code", kind: "question",
    prompt: `Which exit code does the bundled llama.cpp adapter use internally to tell Relay that the prompt did not fit in the model's context window? ${ONE_LINE} the number.`,
    accept: exactly("11"), right: "11", wrong: "1"
  },
  {
    id: "q-cache-write-price", kind: "question",
    prompt: `Someone works out measured cost with an input price of $4 per million tokens and a cached price of $0.40, and gives no price for cache writes. What price per million tokens does Relay use for cache writes? ${ONE_LINE} the number.`,
    accept: (answer) => /^\$?5(\.0+)?(?![\d.]*\d)/.test(answer), right: "$5.00", wrong: "4"
  },
  {
    id: "q-secret-files", kind: "question",
    prompt: `These four small text files are new and not tracked by git: .env.local, .env.example, config.pem, id_rsa.pub. For which of them does Relay leave the contents out of the diff? ${ONE_LINE} their names, separated by commas.`,
    accept: (answer) => [".env.local", "config.pem"].every((name) => answer.includes(name)) && !/\.env\.example|id_rsa/.test(answer),
    right: "`.env.local`, `config.pem`", wrong: ".env.local, config.pem, id_rsa.pub"
  },
  {
    id: "q-diff-threshold", kind: "question",
    prompt: `With default settings, above how many tokens does relay ask replace the full diff with a summary, and how many domain branches can hierarchical context load at most? ${ONE_LINE} the two numbers, separated by a comma and a space.`,
    accept: exactly("8000", "3"), right: "8,000, 3", wrong: "8000, 6"
  }
];

/** Rewrites that do not change behaviour, used as decoys in the review tasks. */
const HARMLESS = {
  detectPromptLoop: {
    inFunction: "detectPromptLoop", file: `${CORE}/tokens/anomaly-detector.ts`,
    find: "(timestamp) => now - timestamp <= windowMs", put: "(timestamp) => timestamp >= now - windowMs"
  },
  filterAuditLog: {
    inFunction: "filterAuditLog", file: `${CORE}/audit/audit-log.ts`,
    find: "if (opts.tail !== undefined && opts.tail > 0)", put: "if (opts.tail && opts.tail > 0)"
  },
  summarizePrefixStability: {
    inFunction: "summarizePrefixStability", file: `${CORE}/audit/savings.ts`,
    find: "firstCall: total <= 1,", put: "firstCall: total < 2,"
  },
  measuredCacheHitRate: {
    inFunction: "measuredCacheHitRate", file: `${CORE}/audit/savings.ts`,
    find: "return seen > 0 ? totals.totalCachedInputTokens / seen : null;", put: "return seen === 0 ? null : totals.totalCachedInputTokens / seen;"
  },
  checkTokenBudget: {
    inFunction: "checkTokenBudget", file: `${CORE}/tokens/budget.ts`,
    find: "if (tokens > config.hardLimit)", put: "if (config.hardLimit < tokens)"
  },
  renderNewFile: {
    inFunction: "renderNewFile", file: `${CORE}/git/untracked.ts`,
    find: 'const endsWithNewline = text.endsWith("\\n");', put: 'const endsWithNewline = text.at(-1) === "\\n";'
  },
  estimateInputCost: {
    inFunction: "estimateInputCost", file: `${CORE}/tokens/cost-estimator.ts`,
    find: "const uncachedTokens = input.inputTokens - cachedTokens;", put: "const uncachedTokens = input.inputTokens * (1 - hitRate);"
  }
} satisfies Record<string, Edit & { inFunction: string }>;

const REVIEW_PROMPT = `Review my uncommitted changes. They touch four functions. Three of the changes keep the behaviour the same and one introduces a bug. Find the bug and explain it in two sentences. Do not edit any files. ${ONE_LINE} the name of the function that now has the bug.`;

const review = (id: string, bug: ReviewTask["bug"], ...harmless: Array<keyof typeof HARMLESS>): ReviewTask =>
  ({ id, kind: "review", prompt: REVIEW_PROMPT, bug, harmless: harmless.map((name) => HARMLESS[name]) });

const reviews: ReviewTask[] = [
  review("r-secret-check", {
    inFunction: "isLikelySecret", file: `${CORE}/git/untracked.ts`,
    find: "return !ENV_TEMPLATE.test(name) && LIKELY_SECRET.some(", put: "return !ENV_TEMPLATE.test(name) && LIKELY_SECRET.every("
  }, "renderNewFile", "checkTokenBudget", "detectPromptLoop"),
  review("r-baseline-cost", {
    inFunction: "computeMeasuredCost", file: `${CORE}/tokens/cost-estimator.ts`,
    find: "const baselineInputTokens = usage.inputTokens + usage.cachedInputTokens + usage.cacheCreationTokens;",
    put: "const baselineInputTokens = usage.inputTokens + usage.cachedInputTokens;"
  }, "estimateInputCost", "measuredCacheHitRate", "filterAuditLog"),
  review("r-log-rotation", {
    inFunction: "appendAuditEvent", file: `${CORE}/audit/audit-log.ts`,
    find: "const kept = lines.slice(dropCount);", put: "const kept = lines.slice(0, -dropCount);"
  }, "filterAuditLog", "summarizePrefixStability", "renderNewFile"),
  review("r-config-merge", {
    inFunction: "deepMerge", file: `${CORE}/utils/merge.ts`,
    find: "} else if (overrideVal !== undefined) {", put: "} else if (overrideVal) {"
  }, "detectPromptLoop", "measuredCacheHitRate", "renderNewFile"),
  review("r-token-limits", {
    inFunction: "resolveTokenBudget", file: `${CORE}/config/relay-config.ts`,
    find: "warningLimit: config.tokens.warningLimit === SCHEMA_DEFAULTS.warningLimit ?",
    put: "warningLimit: config.tokens.warningLimit === SCHEMA_DEFAULTS.hardLimit ?"
  }, "checkTokenBudget", "estimateInputCost", "summarizePrefixStability"),
  review("r-codex-usage", {
    inFunction: "readUsage", file: `${CORE}/providers/usage-parser.ts`,
    find: "result.inputTokens = Math.max(0, totalInput - cached);", put: "result.inputTokens = Math.max(0, totalInput);"
  }, "filterAuditLog", "detectPromptLoop", "estimateInputCost")
];

const FIX_RULES = "Find the cause and fix it in the source code with the smallest change that solves it. You cannot run tests here.";

const fixes: FixTask[] = [
  {
    id: "f-prompt-loop", kind: "fix",
    prompt: `Relay should warn when many prompts are sent within a minute. Now it never warns during a burst, and it does warn when all the prompts were sent hours ago. ${FIX_RULES}`,
    bug: { file: `${CORE}/tokens/anomaly-detector.ts`, find: "now - timestamp <= windowMs", put: "now - timestamp > windowMs" },
    check: `
      import { detectPromptLoop } from "./${CORE}/tokens/anomaly-detector.ts";
      const times = (age) => Array.from({ length: 11 }, () => Date.now() - age);
      assert.equal(detectPromptLoop(times(0)).anomalous, true);
      assert.equal(detectPromptLoop(times(3_600_000)).anomalous, false);`,
    tests: `${CORE}/tokens/anomaly-detector.test.ts`
  },
  {
    id: "f-output-tail", kind: "fix",
    prompt: `When a command prints hundreds of lines, some of them starting with FAILED, Relay's shortened version loses lines from the end of the output that it should keep. Output without any FAILED lines is shortened correctly. ${FIX_RULES}`,
    bug: { file: `${CORE}/utils/output-filter.ts`, find: "nfSeen >= nonFailureLines.length - tailCount", put: "nfSeen >= lines.length - tailCount" },
    check: `
      import { filterOutput } from "./${CORE}/utils/output-filter.ts";
      const lines = Array.from({ length: 500 }, (_, i) => i % 10 === 5 ? "FAILED number " + i : "line " + i);
      const kept = filterOutput(lines.join("\\n")).split("\\n").filter((line) => /^(line|FAILED)/.test(line));
      assert.equal(kept.length, 300);
      assert.equal(kept.at(-1), "line 499");`,
    tests: `${CORE}/utils/output-filter.test.ts`
  },
  {
    id: "f-nested-secret", kind: "fix",
    prompt: `A new, untracked file at config/.env.local had its contents included in the prompt. The same file in the top folder of the project is correctly left out. ${FIX_RULES}`,
    bug: { file: `${CORE}/git/untracked.ts`, find: "const name = basename(path);", put: "const name = path;" },
    check: `
      import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { join } from "node:path";
      import { renderUntrackedFiles } from "./${CORE}/git/untracked.ts";
      const root = mkdtempSync(join(tmpdir(), "relay-bench-check-"));
      mkdirSync(join(root, "config"));
      const files = { ".env.local": "TOPSECRET", "config/.env.local": "NESTEDSECRET", "config/app.txt": "PLAIN", "config/.env.example": "TEMPLATE" };
      for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
      const diff = renderUntrackedFiles(root, Object.keys(files));
      assert.doesNotMatch(diff, /SECRET/);
      assert.match(diff, /PLAIN/);
      assert.match(diff, /TEMPLATE/);`,
    tests: `${CORE}/git/diff.test.ts`
  },
  {
    id: "f-base-config", kind: "fix",
    prompt: `Our team shares a base config through RELAY_BASE_CONFIG. Since the last update, a value set in a project's own .relay/config.json no longer wins over the same value in the shared file. ${FIX_RULES}`,
    bug: { file: `${CORE}/config/load-config.ts`, find: "validate(deepMerge(base, local),", put: "validate(deepMerge(local, base)," },
    check: `
      import { mkdtempSync, writeFileSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { join } from "node:path";
      import { loadRelayConfig } from "./${CORE}/config/load-config.ts";
      const dir = mkdtempSync(join(tmpdir(), "relay-bench-check-"));
      writeFileSync(join(dir, "base.json"), JSON.stringify({ files: { maxIndex: 10 }, provider: { default: "codex" } }));
      writeFileSync(join(dir, "config.json"), JSON.stringify({ files: { maxIndex: 20 } }));
      process.env.RELAY_BASE_CONFIG = join(dir, "base.json");
      const { value } = loadRelayConfig(dir);
      assert.equal(value.files.maxIndex, 20);
      assert.equal(value.provider.default, "codex");`,
    tests: `${CORE}/utils/merge.test.ts`
  },
  {
    id: "f-new-file-label", kind: "fix",
    prompt: `When a diff is too large and Relay shortens it to a list of files, brand-new files are listed as "modified" instead of "new". ${FIX_RULES}`,
    bug: { file: `${CORE}/git/diff.ts`, find: "/^new file mode /m.test(section)", put: "/^new file mode /.test(section)" },
    check: `
      import { summarizeDiff } from "./${CORE}/git/diff.ts";
      const added = "diff --git a/n.ts b/n.ts\\nnew file mode 100644\\n--- /dev/null\\n+++ b/n.ts\\n@@ -0,0 +1 @@\\n+x\\n";
      const edited = "diff --git a/m.ts b/m.ts\\n--- a/m.ts\\n+++ b/m.ts\\n@@ -1 +1 @@\\n-x\\n+new file mode \\n";
      assert.match(summarizeDiff(added), /^\\[new\\] n\\.ts/);
      assert.match(summarizeDiff(edited), /^\\[modified\\] m\\.ts/);`,
    tests: `${CORE}/git/diff.test.ts`
  },
  {
    id: "f-stability-rate", kind: "fix",
    prompt: `I ran relay ask three times in one session and the start of the prompt never changed, yet the savings report gives a prefix stability of 66.7% instead of 100%. ${FIX_RULES}`,
    bug: { file: `${CORE}/audit/savings.ts`, find: "total > 1 ? stableAsks / (total - 1) : 0", put: "total > 1 ? stableAsks / total : 0" },
    check: `
      import { summarizePrefixStability } from "./${CORE}/audit/savings.ts";
      const ask = (prefix_stable) => ({ ts: "", v: 1, event: "ask", session_id: "s", prefix_stable });
      assert.equal(summarizePrefixStability([ask(false), ask(true), ask(true)]).stabilityRate, 1);
      assert.equal(summarizePrefixStability([ask(false), ask(true), ask(false)]).stabilityRate, 0.5);
      assert.equal(summarizePrefixStability([ask(false)]).stabilityRate, 0);`,
    tests: `${CORE}/audit/savings.test.ts`
  }
];

/** Kinds alternate, so a run that stops early still covers all three. */
export const TASKS: Task[] = Array.from({ length: questions.length }, (_, i) => [questions[i], reviews[i], fixes[i]])
  .flat()
  .filter((task): task is Task => task !== undefined);

/**
 * Review tasks for models without tools: Relay puts the change in the prompt, so nothing
 * has to be looked up. The bugs of the fix tasks are reused here among decoys.
 */
const reviewOf = (id: string, inFunction: string, ...harmless: Array<keyof typeof HARMLESS>): ReviewTask => {
  const fix = fixes.find((task) => task.id === `f-${id}`);
  if (!fix) throw new Error(`No fix task f-${id}.`);
  return review(`r-${id}`, { ...fix.bug, inFunction }, ...harmless);
};

export const REVIEW_TASKS: ReviewTask[] = [
  ...reviews,
  reviewOf("prompt-loop", "detectPromptLoop", "filterAuditLog", "checkTokenBudget", "measuredCacheHitRate"),
  reviewOf("output-tail", "filterOutput", "estimateInputCost", "detectPromptLoop", "renderNewFile"),
  reviewOf("nested-secret", "isLikelySecret", "summarizePrefixStability", "checkTokenBudget", "renderNewFile"),
  reviewOf("base-config", "loadRelayConfig", "filterAuditLog", "measuredCacheHitRate", "detectPromptLoop"),
  reviewOf("new-file-label", "summarizeDiff", "renderNewFile", "estimateInputCost", "summarizePrefixStability"),
  reviewOf("stability-rate", "summarizePrefixStability", "measuredCacheHitRate", "filterAuditLog", "checkTokenBudget")
];

/** The text after the last "ANSWER:", or null when the model gave none. */
export function finalAnswer(reply: string): string | null {
  return [...reply.matchAll(/ANSWER:[*_`\s]*(.+)/g)].at(-1)?.[1].trim() ?? null;
}

export function gradeAnswer(task: QuestionTask | ReviewTask, reply: string): boolean {
  const answer = finalAnswer(reply);
  if (answer === null) return false;
  if (task.kind === "question") return task.accept(answer);
  // Exactly the right name: listing several functions is not an answer.
  const named = [task.bug, ...task.harmless].filter((edit) => new RegExp(`\\b${edit.inFunction}\\b`).test(answer));
  return named.length === 1 && named[0] === task.bug;
}
