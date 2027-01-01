import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { textPart } from "../audit/recording.js";
import type { CallTextPart } from "../audit/recording.js";

/**
 * Reads the conversation logs that Claude Code and Codex keep on this machine. Neither
 * format is documented, so every field is checked and anything unfamiliar is skipped.
 */

export type AgentName = "claude" | "codex";

/** One question to an agent and everything it did to answer it. */
export interface AgentTurn {
  id: string;
  agent: AgentName;
  session: string;
  startedAt: string;
  endedAt: string;
  model: string;
  /** Started by a background event rather than by the user. */
  automatic: boolean;
  question: string;
  answers: string[];
  tools: Array<{ name: string; input: string; output: string }>;
  /** Summed over every model request in the turn. */
  usage: { fresh: number; cached: number; written: number; output: number };
}

interface LogFile {
  path: string;
  key: string;
  modified: number;
}

const FILES_PER_AGENT = 3;
/** Long sessions reach tens of megabytes; only their recent turns are shown. */
const TAIL_BYTES = 4_000_000;
const CODEX_DAYS = 7;
const TOOL_TEXT_CHARS = 2_000;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const string = (value: unknown): string => (typeof value === "string" ? value : "");
const amount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const asText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value) ? list(value).map((block) => string(block.text)).filter(Boolean).join("\n") : value === undefined ? "" : JSON.stringify(value);

function listDir(path: string): string[] {
  try { return readdirSync(path); } catch { return []; }
}

function newest(paths: string[]): LogFile[] {
  return paths.flatMap((path) => {
    try {
      const stat = statSync(path);
      return [{ path, key: `${stat.ino}:${stat.size}:${stat.mtimeMs}`, modified: stat.mtimeMs }];
    } catch {
      return [];
    }
  }).sort((a, b) => b.modified - a.modified);
}

function readRange(path: string, start: number, length: number): string {
  const file = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    return buffer.toString("utf8", 0, readSync(file, buffer, 0, length, start));
  } finally {
    closeSync(file);
  }
}

function readEntries(path: string): Json[] {
  const { size } = statSync(path);
  const start = Math.max(0, size - TAIL_BYTES);
  const lines = readRange(path, start, size - start).split("\n");
  if (start > 0) lines.shift();
  return lines.flatMap((line) => {
    try { return line ? [object(JSON.parse(line))] : []; } catch { return []; }
  });
}

function claudeFiles(cwds: string[]): LogFile[] {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  return newest(cwds.flatMap((cwd) => {
    const dir = join(root, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    return listDir(dir).filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
  })).slice(0, FILES_PER_AGENT);
}

function codexFolder(path: string): string {
  try {
    const meta = object(JSON.parse(readRange(path, 0, 1_000_000).split("\n", 1)[0]));
    return string(object(meta.payload).cwd);
  } catch {
    return "";
  }
}

/** Codex files every project's sessions together by date, so the folder is read from each file. */
function codexFiles(cwds: string[], folders: Map<string, string>): LogFile[] {
  const latest = (path: string): string[] => listDir(path).filter((name) => /^\d+$/.test(name)).sort().reverse().map((name) => join(path, name));
  const root = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
  const days: string[] = [];
  for (const year of latest(root)) for (const month of latest(year)) {
    if (days.length < CODEX_DAYS) days.push(...latest(month));
  }
  const files = days.slice(0, CODEX_DAYS).flatMap((day) => listDir(day).filter((name) => name.endsWith(".jsonl")).map((name) => join(day, name)));
  const found: LogFile[] = [];
  for (const file of newest(files)) {
    // The first line may still be half written, so an unknown folder is looked up again.
    const folder = folders.get(file.path) || codexFolder(file.path);
    folders.set(file.path, folder);
    if (cwds.includes(folder) && found.push(file) === FILES_PER_AGENT) break;
  }
  return found;
}

function newTurn(agent: AgentName, session: string, entry: Json, index: string, question: string, automatic = false): AgentTurn {
  const startedAt = string(entry.timestamp);
  return {
    id: [agent, session, index || startedAt].join("|"), agent, session, startedAt, endedAt: startedAt, model: "", automatic, question,
    answers: [], tools: [], usage: { fresh: 0, cached: 0, written: 0, output: 0 }
  };
}

const cutTool = (value: unknown): string => {
  const text = asText(value);
  return text.length > TOOL_TEXT_CHARS ? `${text.slice(0, TOOL_TEXT_CHARS)}\n[cut, ${text.length.toLocaleString("en-US")} characters in all]` : text;
};

/** The person's own words, without the notes Claude Code adds around them. */
function claudeQuestion(content: unknown): string {
  const text = asText(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (command) return `${command[1]} ${/<command-args>([^<]*)<\/command-args>/.exec(text)?.[1] ?? ""}`.trim();
  return text;
}

export function parseClaudeLog(entries: Json[], session: string): AgentTurn[] {
  const turns: AgentTurn[] = [];
  const counted = new Map<string, AgentTurn["usage"]>();
  let turn: AgentTurn | undefined;
  for (const entry of entries) {
    if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) continue;
    const message = object(entry.message);
    const blocks = list(message.content);
    if (entry.type === "user") {
      const results = blocks.filter((block) => block.type === "tool_result");
      for (const result of results) {
        const tool = turn?.tools.find((t) => t.output === string(result.tool_use_id));
        if (tool) tool.output = cutTool(result.content);
      }
      if (results.length === 0) {
        const question = claudeQuestion(message.content);
        if (!question || question.startsWith("[Request interrupted")) continue;
        const origin = string(object(entry.origin).kind);
        turn = newTurn("claude", session, entry, string(entry.uuid), question, origin !== "" && origin !== "human");
        turns.push(turn);
        continue;
      }
    } else if (entry.type !== "assistant") {
      continue;
    }
    if (!turn) continue;
    turn.endedAt = string(entry.timestamp) || turn.endedAt;
    if (entry.type !== "assistant") continue;
    if (string(message.model) !== "<synthetic>") turn.model = string(message.model) || turn.model;
    for (const block of blocks) {
      if (block.type === "text" && string(block.text).trim()) turn.answers.push(string(block.text));
      // The id holds the place of the result until it arrives.
      if (block.type === "tool_use") turn.tools.push({ name: string(block.name), input: cutTool(block.input), output: string(block.id) });
    }
    // One request is written as several lines that repeat its usage; the last one is complete.
    const usage = object(message.usage);
    const now = {
      fresh: amount(usage.input_tokens), cached: amount(usage.cache_read_input_tokens),
      written: amount(usage.cache_creation_input_tokens), output: amount(usage.output_tokens)
    };
    const id = string(message.id);
    const before = counted.get(id);
    for (const key of Object.keys(now) as Array<keyof typeof now>) turn.usage[key] += now[key] - (before?.[key] ?? 0);
    if (id) counted.set(id, now);
  }
  for (const { tools } of turns) for (const tool of tools) if (/^toolu_\w+$/.test(tool.output)) tool.output = "";
  return turns;
}

export function parseCodexLog(entries: Json[], session: string): AgentTurn[] {
  const turns: AgentTurn[] = [];
  let turn: AgentTurn | undefined;
  let model = "";
  let total = "";
  const calls = new Map<string, AgentTurn["tools"][number]>();
  for (const entry of entries) {
    const payload = object(entry.payload);
    const type = string(payload.type);
    if (entry.type === "turn_context") model = string(payload.model) || model;
    if (entry.type === "response_item" && type === "message" && payload.role === "user") {
      const question = asText(payload.content).trim();
      // Codex adds its own context as user messages, wrapped in a tag or headed AGENTS.md.
      if (!question || /^<[a-z_]+>/i.test(question) || question.startsWith("# AGENTS.md")) continue;
      turn = newTurn("codex", session, entry, "", question);
      turn.model = model;
      turns.push(turn);
      continue;
    }
    if (!turn) continue;
    if (entry.type === "response_item") {
      turn.endedAt = string(entry.timestamp) || turn.endedAt;
      if (type === "message" && payload.role === "assistant") {
        const answer = asText(payload.content);
        if (answer.trim()) turn.answers.push(answer);
      } else if (type.endsWith("_call_output")) {
        const call = calls.get(string(payload.call_id));
        if (call) call.output = cutTool(payload.output);
      } else if (type.endsWith("_call")) {
        const call = { name: string(payload.name) || type.replace(/_call$/, ""), input: cutTool(payload.arguments ?? payload.input ?? payload.action), output: "" };
        turn.tools.push(call);
        calls.set(string(payload.call_id), call);
      }
    } else if (entry.type === "event_msg" && type === "token_count") {
      const info = object(payload.info);
      // The same count can be reported twice; only a new running total is a new request.
      const running = JSON.stringify(info.total_token_usage);
      if (running === undefined || running === total) continue;
      total = running;
      const last = object(info.last_token_usage);
      const cached = amount(last.cached_input_tokens);
      const written = amount(last.cache_write_input_tokens);
      turn.usage.fresh += Math.max(0, amount(last.input_tokens) - cached - written);
      turn.usage.cached += cached;
      turn.usage.written += written;
      turn.usage.output += amount(last.output_tokens);
    }
  }
  return turns;
}

export function agentTurnText(turn: AgentTurn): CallTextPart[] {
  const steps = turn.tools.map((tool, i) => `${i + 1}. ${tool.name}\n${tool.input}${tool.output ? `\n\nResult:\n${tool.output}` : ""}`);
  return [
    textPart(turn.automatic ? "Background event" : "Question", turn.question),
    textPart("Answer", turn.answers.join("\n\n") || "No answer yet."),
    ...(steps.length > 0 ? [textPart("Tool calls", steps.join("\n\n"))] : [])
  ];
}

/** Recent turns of both agents in one project folder. Files are parsed again only when they change. */
export function createAgentLogReader(cwd: string): () => AgentTurn[] {
  let cwds = [cwd];
  try { cwds = [...new Set([cwd, realpathSync(cwd)])]; } catch { /* keep the folder as given */ }
  const folders = new Map<string, string>();
  let parsed = new Map<string, { key: string; turns: AgentTurn[] }>();

  return () => {
    const next: typeof parsed = new Map();
    const load = (files: LogFile[], parse: (entries: Json[], session: string) => AgentTurn[]): void => {
      for (const { path, key } of files) {
        const known = parsed.get(path);
        if (known?.key === key) { next.set(path, known); continue; }
        try {
          // Commands such as /clear never reach a model, so they are not calls.
          const turns = parse(readEntries(path), basename(path, ".jsonl"))
            .filter((turn) => !Number.isNaN(Date.parse(turn.startedAt)) && (turn.answers.length > 0 || turn.tools.length > 0 || turn.usage.output > 0));
          next.set(path, { key, turns });
        } catch {
          // The log was removed or cannot be read; the agent's other sessions still show.
        }
      }
    };
    load(claudeFiles(cwds), parseClaudeLog);
    load(codexFiles(cwds, folders), parseCodexLog);
    parsed = next;
    return [...parsed.values()].flatMap(({ turns }) => turns);
  };
}
