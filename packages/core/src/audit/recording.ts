import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RelayConfig } from "../config/relay-config.js";

/** One labelled piece of a call's text. `chars` is the length before any cut. */
export interface CallTextPart {
  title: string;
  text: string;
  chars: number;
}

const MAX_PART_CHARS = 200_000;
/** Starts with a fixed-width time, so names sort by age. */
const RECORDING_FILE = /^([0-9a-z]{8}-[0-9a-f]{12})\.json$/;

export function textPart(title: string, text: string, limit = MAX_PART_CHARS): CallTextPart {
  return { title, text: text.slice(0, limit), chars: text.length };
}

const recordingsDir = (relayDir: string): string => join(relayDir, "recordings");

/**
 * Save a call's text when the user has turned recording on, and return the field that
 * links the audit event to it. Never throws: a failed recording must not fail the call.
 */
export function saveRecording(relayDir: string, config: RelayConfig, parts: CallTextPart[]): { recording_id?: string } {
  if (!config.recording.enabled || !config.audit.enabled) return {};
  try {
    const dir = recordingsDir(relayDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Keeps the text out of git, and so out of Relay's own diffs, whatever the project ignores.
    if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*\n");
    const id = `${Date.now().toString(36).padStart(8, "0")}-${randomBytes(6).toString("hex")}`;
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ parts }), { mode: 0o600, flag: "wx" });
    const saved = readdirSync(dir).filter((name) => RECORDING_FILE.test(name)).sort();
    for (const name of saved.slice(0, -config.recording.maxCalls)) rmSync(join(dir, name), { force: true });
    return { recording_id: id };
  } catch (error) {
    process.stderr.write(`[relay] Warning: could not record this call: ${(error as Error).message}\n`);
    return {};
  }
}

/** The saved text, or null when the id is not one of ours or the file is gone. */
export function readRecording(relayDir: string, id: unknown): CallTextPart[] | null {
  if (typeof id !== "string" || !RECORDING_FILE.test(`${id}.json`)) return null;
  try {
    const { parts } = JSON.parse(readFileSync(join(recordingsDir(relayDir), `${id}.json`), "utf8")) as { parts: CallTextPart[] };
    return Array.isArray(parts) ? parts : null;
  } catch {
    return null;
  }
}
