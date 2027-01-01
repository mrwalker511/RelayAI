import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RELAY_CONFIG } from "../config/relay-config.js";
import { readRecording, saveRecording, textPart } from "./recording.js";

const on = { ...DEFAULT_RELAY_CONFIG, recording: { enabled: true, maxCalls: 2 } };
const relayDir = (): string => {
  const cwd = mkdtempSync(join(tmpdir(), "relay-recording-"));
  mkdirSync(join(cwd, ".relay"));
  return join(cwd, ".relay");
};

test("nothing is recorded by default, or when the audit log is off", () => {
  const dir = relayDir();
  assert.deepEqual(saveRecording(dir, DEFAULT_RELAY_CONFIG, [textPart("Question", "x")]), {});
  assert.deepEqual(saveRecording(dir, { ...on, audit: { enabled: false, maxLines: 10 } }, [textPart("Question", "x")]), {});
  assert.equal(existsSync(join(dir, "recordings")), false);
});

test("a recording is private, ignored by git, cut when long, and removed when newer ones replace it", () => {
  const dir = relayDir();
  const first = saveRecording(dir, on, [textPart("Question", "one")]).recording_id;
  const path = join(dir, "recordings", `${first}.json`);
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  spawnSync("git", ["init"], { cwd: join(dir, "..") });
  const status = spawnSync("git", ["status", "--porcelain", "-uall"], { cwd: join(dir, ".."), encoding: "utf8" });
  assert.equal(status.stdout, "");
  // File names sort by time; make sure the later ones are later.
  const until = Date.now() + 2;
  while (Date.now() < until);
  saveRecording(dir, on, [textPart("Question", "two")]);
  const last = saveRecording(dir, on, [textPart("Question", "a".repeat(200_005))]).recording_id;
  assert.equal(readRecording(dir, first), null);
  assert.equal(readdirSync(join(dir, "recordings")).filter((name) => name.endsWith(".json")).length, 2);
  const part = readRecording(dir, last)?.[0];
  assert.deepEqual([part?.text.length, part?.chars], [200_000, 200_005]);
});

test("only recording ids can be read", () => {
  const dir = relayDir();
  writeFileSync(join(dir, "config.json"), JSON.stringify({ parts: [] }));
  for (const id of ["../config", "", undefined, 5, "aaaaaaaa-bbbbbbbbbbbb/../../config"]) assert.equal(readRecording(dir, id), null);
});
