import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { RelayConfig } from "../config/relay-config.js";
import { adapterFailure, ProviderError } from "./failures.js";
import { providerEnv } from "./nested-call.js";
import type { ProviderAdapter, ProviderResult, SendPromptOptions } from "./provider.js";

const LLAMA_ADAPTER = fileURLToPath(new URL("./llama-adapter.js", import.meta.url));
/** Makes the bundled adapter write usage to file descriptor 3, leaving stdout as the plain answer. */
const REPORT_USAGE = "--report-usage";

const PROVIDER_DEFAULTS: Record<string, string[]> = {
  claude: ["claude"],
  openai: ["sgpt"],
  codex: ["codex", "exec", "-"],
  aider: ["aider", "--no-git"],
  llm: ["llm"],
  copilot: ["copilot", "-p", "{prompt}"],
  local: ["ollama", "run", "--nowordwrap", "qwen2.5-coder:7b"],
  "ollama-local": ["ollama", "run", "--nowordwrap", "qwen2.5-coder:7b"],
  "llama.cpp": [process.execPath, LLAMA_ADAPTER],
};

/** Providers whose command template injects the payload as an argv element instead of stdin. */
export const PROMPT_PLACEHOLDER = "{prompt}";

const DISALLOWED_GENERATION_MODELS = new Set([
  "nomic-embed-text",
  "mxbai-embed-large",
  "all-minilm",
]);

export function assertModelSupportsGeneration(model: string): void {
  if (DISALLOWED_GENERATION_MODELS.has(model.toLowerCase())) {
    throw new Error(
      `Model '${model}' does not support text generation. Configure routing.gc with a generative local model.`
    );
  }
}

/**
 * Claude options that rule out sending the prefix as an added system prompt: the
 * command sets its own, or it resumes a conversation, which keeps its old one.
 */
const CLAUDE_KEEPS_OWN_SYSTEM_PROMPT =
  /^(--(append-)?system-prompt|--continue$|--resume(=|$)|--from-pr(=|$)|-[cr]$)/;

/** Writes text to a private temporary file. The returned function removes it, as does Ctrl+C. */
function writeTempFile(text: string): { path: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "relay-"));
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  const remove = () => {
    for (const signal of signals) process.off(signal, onSignal);
    rmSync(dir, { recursive: true, force: true });
  };
  const onSignal = (signal: NodeJS.Signals) => {
    remove();
    process.kill(process.pid, signal);
  };
  for (const signal of signals) process.on(signal, onSignal);
  const path = join(dir, "stable-prefix.md");
  try {
    writeFileSync(path, text, { mode: 0o600 });
  } catch (error) {
    remove();
    throw error;
  }
  return { path, remove };
}

/** The reader of our own output left early, as in `relay ask ... | head`. The call still finishes. */
function ignoreClosedPipe(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") throw error;
}

export class ShellProvider implements ProviderAdapter {
  constructor(
    public name: string,
    public readonly command: string,
    private args: string[] = [],
    private timeoutMs: number = 300_000
  ) {}

  get commandLine(): string {
    return [this.command, ...this.args].join(" ");
  }

  get commandTemplate(): string[] {
    return [this.command, ...this.args];
  }

  /**
   * Returns a provider that emits machine-readable usage:
   *   - claude -> append ["--output-format","json"] unless already configured.
   *   - codex  -> ensure "--json" is present, inserted right AFTER the "exec"
   *               sub-command (so `codex exec --json -`, not after a trailing "-").
   *   - llama.cpp -> append "--report-usage" for the bundled adapter.
   * Any other provider is a no-op.
   */
  withMeasure(): ShellProvider {
    if (this.args[0] === LLAMA_ADAPTER) {
      if (this.args.includes(REPORT_USAGE)) return this;
      return new ShellProvider(this.name, this.command, [...this.args, REPORT_USAGE], this.timeoutMs);
    }
    const bin = basename(this.command);
    if (bin === "claude") {
      if (this.args.includes("--output-format")) return this;
      return new ShellProvider(this.name, this.command, [...this.args, "--output-format", "json"], this.timeoutMs);
    }
    if (bin === "codex") {
      if (this.args.includes("--json")) return this;
      const nextArgs = [...this.args];
      const execIdx = nextArgs.indexOf("exec");
      if (execIdx >= 0) nextArgs.splice(execIdx + 1, 0, "--json");
      else nextArgs.unshift("--json");
      return new ShellProvider(this.name, this.command, nextArgs, this.timeoutMs);
    }
    return this;
  }

  /**
   * Whether the stable prefix goes in the system prompt. Claude Code sends stdin as
   * one block that it never marks for caching, so a prefix left there is paid for
   * again on every new question. Its system prompt is marked.
   */
  get sendsPrefixSeparately(): boolean {
    return basename(this.command) === "claude"
      && !this.args.some((a) => a.includes(PROMPT_PLACEHOLDER) || CLAUDE_KEEPS_OWN_SYSTEM_PROMPT.test(a));
  }

  async sendPrompt(payload: string, opts: SendPromptOptions = {}): Promise<ProviderResult> {
    const { stablePrefix, ...rest } = opts;
    if (!stablePrefix || !this.sendsPrefixSeparately || !payload.startsWith(stablePrefix)) {
      return this.run(this.args, payload, rest);
    }
    // A file, because one command-line argument is limited to 128 KB on Linux.
    const file = writeTempFile(stablePrefix);
    try {
      const args = ["--append-system-prompt-file", file.path, ...this.args];
      return await this.run(args, payload.slice(stablePrefix.length).trimStart(), rest);
    } finally {
      file.remove();
    }
  }

  private async run(templateArgs: string[], payload: string, opts: SendPromptOptions): Promise<ProviderResult> {
    // Providers with a {prompt} placeholder receive the payload as an argv
    // element (no shell -> injection-safe); stdin is then left empty.
    const usesPlaceholder = templateArgs.some((a) => a.includes(PROMPT_PLACEHOLDER));
    const args = usesPlaceholder
      ? templateArgs.map((a) => a.split(PROMPT_PLACEHOLDER).join(payload))
      : templateArgs;
    const hasUsagePipe = this.args[0] === LLAMA_ADAPTER && this.args.includes(REPORT_USAGE);
    const usageInStdout = opts.capture === true && !hasUsagePipe;
    const copyStdout = usageInStdout || opts.onOutput !== undefined;
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, args, {
        env: providerEnv(),
        stdio: ["pipe", copyStdout ? "pipe" : "inherit", "inherit", ...(hasUsagePipe ? ["pipe" as const] : [])]
      });
      const chunks: Buffer[] = [];
      // Tee captured stdout: the user still sees it in real time, and we buffer
      // it so usage metadata can be parsed after the process exits.
      if (copyStdout && child.stdout) {
        if (!process.stdout.listeners("error").includes(ignoreClosedPipe)) process.stdout.on("error", ignoreClosedPipe);
        child.stdout.on("data", (chunk: Buffer) => {
          process.stdout.write(chunk);
          opts.onOutput?.(chunk);
          if (usageInStdout) chunks.push(chunk);
        });
      }
      if (hasUsagePipe) (child.stdio[3] as Readable | null)?.on("data", (chunk: Buffer) => chunks.push(chunk));
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGTERM");
        reject(new ProviderError(`Provider '${this.command}' timed out after ${this.timeoutMs / 1000}s.`, "timed_out"));
      }, this.timeoutMs);
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const stdin = child.stdin;
      if (!stdin) {
        finish(() => reject(new Error(`Provider '${this.command}' did not expose stdin.`)));
        return;
      }
      stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") finish(() => reject(err));
      });
      // When the prompt is delivered as an argv element, don't also pipe it to stdin.
      if (!usesPlaceholder) stdin.write(payload);
      stdin.end();
      // "exit" can fire before captured output is fully read; "close" cannot.
      child.on(opts.capture || copyStdout ? "close" : "exit", (code: number | null, signal: NodeJS.Signals | null) => {
        // SIGPIPE means the reader left early (e.g. `| head`), which is not a failure.
        if (signal === "SIGPIPE") code = 0;
        if (code === null) {
          finish(() => reject(new ProviderError(`Provider '${this.command}' was terminated by a signal before it could exit.`, "stopped")));
        } else {
          const failure = this.args[0] === LLAMA_ADAPTER ? adapterFailure(code) : undefined;
          const exitCode = failure ? 1 : code; // The adapter's own codes stay internal.
          finish(() => resolve({
            exitCode,
            ...(failure ? { failure } : {}),
            capturedOutput: opts.capture ? Buffer.concat(chunks).toString("utf8") : undefined
          }));
        }
      });
      child.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT")
          finish(() => reject(new ProviderError(`'${this.command}' not found in PATH.`, "command_not_found")));
        else finish(() => reject(err));
      });
    });
  }
}

const SHELL_METACHARACTERS = /[;&|><`$\\]/;

function validateProviderCommand(template: string[], providerName: string): void {
  if (template.length === 0) return;
  const [command, ...args] = template;
  if (SHELL_METACHARACTERS.test(command)) {
    throw new Error(
      `Provider '${providerName}' command contains forbidden shell characters: ${command}\n` +
      `Only simple command names and paths are allowed in provider.commands.`
    );
  }
  for (const arg of args) {
    if (typeof arg !== "string") {
      throw new Error(`Provider '${providerName}' command args must all be strings.`);
    }
  }
}

export function createShellProvider(name: string, config: RelayConfig): ShellProvider {
  const isBuiltin = name in PROVIDER_DEFAULTS && !config.provider.commands?.[name];
  const template = config.provider.commands?.[name] ?? PROVIDER_DEFAULTS[name];
  if (!template || template.length === 0) {
    const known = Object.keys(PROVIDER_DEFAULTS);
    throw new Error(
      `Unknown provider '${name}'. Built-in providers: ${known.join(", ")}. ` +
      `To add a custom provider, set provider.commands["${name}"] in .relay/config.json.`
    );
  }
  // Validate user-configured commands; built-in defaults are pre-vetted
  if (!isBuiltin) {
    validateProviderCommand(template, name);
  }
  const [command, ...args] = template;
  return new ShellProvider(name, command, args);
}

/**
 * Resolve a provider name requested on the command line. An omitted name and
 * the literal alias "default" both resolve to config.provider.default, unless
 * the user has explicitly configured a provider named "default".
 */
export function resolveProviderName(requested: string | undefined, config: RelayConfig): string {
  if (!requested) return config.provider.default;
  if (requested === "default" && !config.provider.commands?.["default"]) return config.provider.default;
  return requested;
}

export type RelayTask = "ask" | "gc" | "diff" | "summarize" | "default";

export function resolveProviderNameForTask(task: RelayTask, config: RelayConfig): string {
  return (task !== "default" && config.routing?.[task]) ? config.routing[task]! : config.provider.default;
}

export function createShellProviderForTask(task: RelayTask, config: RelayConfig): ShellProvider {
  const providerName = resolveProviderNameForTask(task, config);
  return createShellProvider(providerName, config);
}
