import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { getGitDiffSince, getGitDiffSinceAsync, getStagedDiff, getStagedDiffAsync, summarizeDiff } from "./diff.js";
import { UNTRACKED_MAX_FILES, UNTRACKED_MAX_FILE_BYTES } from "./untracked.js";

function makeTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-diff-test-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "relay@example.test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Relay Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "file.ts"), "export const x = 1;\n");
  execFileSync("git", ["add", "file.ts"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

test("getGitDiffSince returns empty string when nothing changed since HEAD", () => {
  const dir = makeTempGitRepo();
  try {
    const diff = getGitDiffSince("HEAD", dir);
    assert.equal(diff.trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getGitDiffSince returns diff content after modifying a tracked file", () => {
  const dir = makeTempGitRepo();
  try {
    const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    writeFileSync(join(dir, "file.ts"), "export const x = 2;\n");
    const diff = getGitDiffSince(baseSha, dir);
    assert.match(diff, /file\.ts/);
    assert.match(diff, /\+export const x = 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getGitDiffSince throws on invalid ref", () => {
  const dir = makeTempGitRepo();
  try {
    assert.throws(() => getGitDiffSince("invalid-sha-xyz", dir), /Unable to read git diff/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getStagedDiff returns empty string when nothing is staged", () => {
  const dir = makeTempGitRepo();
  try {
    const diff = getStagedDiff(dir);
    assert.equal(diff.trim(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getStagedDiff returns staged content after git add", () => {
  const dir = makeTempGitRepo();
  try {
    writeFileSync(join(dir, "file.ts"), "export const x = 99;\n");
    execFileSync("git", ["add", "file.ts"], { cwd: dir, stdio: "ignore" });
    const diff = getStagedDiff(dir);
    assert.match(diff, /file\.ts/);
    assert.match(diff, /\+export const x = 99/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getGitDiffSinceAsync returns same result as sync version", async () => {
  const dir = makeTempGitRepo();
  try {
    const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    writeFileSync(join(dir, "file.ts"), "export const x = 42;\n");
    const [sync, async_] = await Promise.all([
      Promise.resolve(getGitDiffSince(baseSha, dir)),
      getGitDiffSinceAsync(baseSha, dir),
    ]);
    assert.equal(sync, async_);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getStagedDiffAsync returns same result as sync version", async () => {
  const dir = makeTempGitRepo();
  try {
    writeFileSync(join(dir, "file.ts"), "export const x = 99;\n");
    execFileSync("git", ["add", "file.ts"], { cwd: dir, stdio: "ignore" });
    const [sync, async_] = await Promise.all([
      Promise.resolve(getStagedDiff(dir)),
      getStagedDiffAsync(dir),
    ]);
    assert.equal(sync, async_);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeDiff returns no-diff message for empty input", () => {
  assert.equal(summarizeDiff(""), "No git diff.");
  assert.equal(summarizeDiff("   "), "No git diff.");
});

test("summarizeDiff summarizes a standard diff", () => {
  const diff = [
    "diff --git a/src/index.ts b/src/index.ts",
    "index abc..def 100644",
    "--- a/src/index.ts",
    "+++ b/src/index.ts",
    "@@ -1,2 +1,3 @@",
    " const x = 1;",
    "+const y = 2;",
  ].join("\n");
  const summary = summarizeDiff(diff);
  assert.match(summary, /src\/index\.ts/);
  assert.match(summary, /\+1\/-0/);
});

test("summarizeDiff skips lock and dist files", () => {
  const diff = [
    "diff --git a/yarn.lock b/yarn.lock",
    "index abc..def 100644",
    "--- a/yarn.lock",
    "+++ b/yarn.lock",
    "@@ -1 +1 @@",
    "+added line",
    "diff --git a/dist/index.js b/dist/index.js",
    "index abc..def 100644",
    "+added dist line",
  ].join("\n");
  const summary = summarizeDiff(diff);
  assert.equal(summary, "No relevant diff.");
});

test("session diff includes new untracked files, sync and async alike", async () => {
  const dir = makeTempGitRepo();
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "new file.ts"), "export const a = 1;\nexport const b = 2;");
    writeFileSync(join(dir, "empty.ts"), "");
    // From a subdirectory, paths must stay relative to the repository root.
    const diff = getGitDiffSince("HEAD", join(dir, "src"));
    assert.match(diff, /^diff --git a\/src\/new file\.ts b\/src\/new file\.ts$/m);
    assert.match(diff, /^\+export const b = 2;$/m);
    assert.match(diff, /empty\.ts/);
    assert.equal(await getGitDiffSinceAsync("HEAD", join(dir, "src")), diff);
    assert.match(summarizeDiff(diff), /\[new\] src\/new file\.ts .*\+2\/-0/);

    // The rendered patch must be one git itself accepts.
    const target = makeTempGitRepo();
    try {
      execFileSync("git", ["apply", "--check", "-"], { cwd: target, input: diff, stdio: ["pipe", "ignore", "pipe"] });
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session diff skips ignored files and Relay's own workspace", () => {
  const dir = makeTempGitRepo();
  try {
    writeFileSync(join(dir, ".git", "info", "exclude"), "ignored.ts\n");
    writeFileSync(join(dir, "ignored.ts"), "ignored\n");
    mkdirSync(join(dir, ".relay"));
    writeFileSync(join(dir, ".relay", "config.json"), "{}\n");
    assert.equal(getGitDiffSince("HEAD", dir), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session diff names but withholds secrets, binaries, large files and symlinks", () => {
  const dir = makeTempGitRepo();
  try {
    writeFileSync(join(dir, ".env.local"), "TOKEN=do-not-send\n");
    writeFileSync(join(dir, ".env.example"), "TOKEN=placeholder\n");
    writeFileSync(join(dir, "server.pem"), "do-not-send\n");
    writeFileSync(join(dir, "image.bin"), Buffer.from([1, 0, 2]));
    writeFileSync(join(dir, "large.txt"), "x".repeat(UNTRACKED_MAX_FILE_BYTES + 1));
    symlinkSync(join(dir, ".env.local"), join(dir, "link.txt"));
    const diff = getGitDiffSince("HEAD", dir);
    assert.doesNotMatch(diff, /do-not-send/);
    assert.match(diff, /\+TOKEN=placeholder/);
    assert.ok(diff.length < 2000);

    const summary = summarizeDiff(diff);
    assert.match(summary, /\.env\.local \(content omitted: may contain secrets\)/);
    assert.match(summary, /server\.pem \(content omitted: may contain secrets\)/);
    assert.match(summary, /image\.bin \(content omitted: binary file\)/);
    assert.match(summary, /large\.txt \(content omitted: size limit/);
    assert.match(summary, /link\.txt \(content omitted: not a regular file\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session diff caps the number of new files and says how many are left out", () => {
  const dir = makeTempGitRepo();
  try {
    for (let i = 0; i < UNTRACKED_MAX_FILES + 3; i++) writeFileSync(join(dir, `n${i}.txt`), "x\n");
    const diff = getGitDiffSince("HEAD", dir);
    assert.equal(diff.match(/^diff --git /gm)?.length, UNTRACKED_MAX_FILES);
    assert.match(summarizeDiff(diff), /3 more new files not shown/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
