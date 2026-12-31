import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseUntrackedPaths, renderUntrackedFiles } from "./untracked.js";

const execFileP = promisify(execFile);

// Node's default is 1 MB, which makes git calls fail on large changes.
export const GIT_MAX_BUFFER = 50 * 1024 * 1024;

const SHOW_ROOT = ["rev-parse", "--show-toplevel"];
const LIST_UNTRACKED = ["ls-files", "--others", "--exclude-standard", "-z"];

const DIFF_SKIP_PATTERNS = [
  /^diff --git .+\.(lock|snap|map|min\.js|d\.ts) /m,
  /^diff --git .+dist\//m,
  /^diff --git .+node_modules\//m,
];

export function summarizeDiff(diff: string): string {
  if (!diff.trim()) return "No git diff.";

  const fileSections = diff.split(/^(?=diff --git )/m).filter(Boolean);
  const lines: string[] = [];

  for (const section of fileSections) {
    if (DIFF_SKIP_PATTERNS.some((p) => p.test(section))) continue;

    const fileMatch = section.match(/^diff --git a\/.+ b\/(.+)$/m);
    const fileName = fileMatch?.[1] ?? "unknown";
    const additions = (section.match(/^\+[^+]/gm) ?? []).length;
    const deletions = (section.match(/^-[^-]/gm) ?? []).length;
    const hunkHeaders = section.match(/^@@.+@@.*/gm) ?? [];

    const status = /^new file mode /m.test(section) ? "new" : "modified";
    const omitted = section.match(/^# relay: (content omitted: .+)$/m)?.[1];
    if (omitted) {
      lines.push(`[${status}] ${fileName} (${omitted})`);
      continue;
    }

    lines.push(
      `[${status}] ${fileName} — +${additions}/-${deletions} lines` +
        (hunkHeaders.length > 0 ? ` (${hunkHeaders.join("; ")})` : "")
    );
  }

  const notShown = diff.match(/^# relay: (\d+ more new files not shown)$/m)?.[1];
  if (notShown) lines.push(notShown);

  return lines.length > 0 ? lines.join("\n") : "No relevant diff.";
}

function runGit(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"]
  });
}

async function runGitAsync(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileP("git", args, { cwd, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
  return stdout;
}

/** Changes since baseRef, including new files that have not been `git add`ed. */
export function getGitDiffSince(baseRef = "HEAD", cwd = process.cwd()): string {
  try {
    const diff = runGit(["diff", baseRef], cwd);
    const root = runGit(SHOW_ROOT, cwd).trim();
    return diff + renderUntrackedFiles(root, parseUntrackedPaths(runGit(LIST_UNTRACKED, root)));
  } catch (error) {
    throw new Error(`Unable to read git diff: ${String(error)}`);
  }
}

export function getStagedDiff(cwd = process.cwd()): string {
  try {
    return runGit(["diff", "--cached"], cwd);
  } catch (error) {
    throw new Error(`Unable to read staged git diff: ${String(error)}`);
  }
}

/** Async variant of getGitDiffSince; returns identical output. */
export async function getGitDiffSinceAsync(baseRef = "HEAD", cwd = process.cwd()): Promise<string> {
  try {
    const [diff, root] = await Promise.all([
      runGitAsync(["diff", baseRef], cwd),
      runGitAsync(SHOW_ROOT, cwd).then((out) => out.trim()),
    ]);
    return diff + renderUntrackedFiles(root, parseUntrackedPaths(await runGitAsync(LIST_UNTRACKED, root)));
  } catch (error) {
    throw new Error(`Unable to read git diff: ${String(error)}`);
  }
}

export async function getStagedDiffAsync(cwd = process.cwd()): Promise<string> {
  try {
    return await runGitAsync(["diff", "--cached"], cwd);
  } catch (error) {
    throw new Error(`Unable to read staged git diff: ${String(error)}`);
  }
}
