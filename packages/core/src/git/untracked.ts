import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** Limits that keep a stray data dump or un-ignored folder from flooding the prompt. */
export const UNTRACKED_MAX_FILES = 200;
export const UNTRACKED_MAX_FILE_BYTES = 256 * 1024;
export const UNTRACKED_MAX_TOTAL_BYTES = 1024 * 1024;

const ENV_TEMPLATE = /^\.env\.(example|sample|template)$/i;
const LIKELY_SECRET = [
  /^\.env(\..+)?$/i,
  /^\.(npmrc|netrc|pgpass|git-credentials)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^(credentials|secrets?|service[-_]account)(\..+)?$/i,
];

function isLikelySecret(path: string): boolean {
  const name = basename(path);
  return !ENV_TEMPLATE.test(name) && LIKELY_SECRET.some((pattern) => pattern.test(name));
}

/** Parses `git ls-files -z` output, dropping Relay's own workspace files. */
export function parseUntrackedPaths(output: string): string[] {
  return output
    .split("\0")
    .filter((path) => path && !path.split("/").includes(".relay"))
    .sort();
}

/**
 * Renders new files that git does not track yet as git-style patch sections.
 * `git diff` leaves them out, so without this a brand-new file is invisible.
 * Files whose content is withheld are still named, with the reason.
 */
export function renderUntrackedFiles(root: string, paths: string[]): string {
  let totalBytes = 0;
  const sections: string[] = [];

  for (const path of paths.slice(0, UNTRACKED_MAX_FILES)) {
    const omit = (reason: string) =>
      sections.push(`${patchHeader(path)}# relay: content omitted: ${reason}\n`);

    if (isLikelySecret(path)) {
      omit("may contain secrets");
      continue;
    }
    try {
      const stat = lstatSync(join(root, path));
      if (!stat.isFile()) {
        omit("not a regular file");
        continue;
      }
      if (stat.size > UNTRACKED_MAX_FILE_BYTES || totalBytes + stat.size > UNTRACKED_MAX_TOTAL_BYTES) {
        omit(`size limit (${stat.size} bytes)`);
        continue;
      }
      const content = readFileSync(join(root, path));
      if (content.includes(0)) {
        omit("binary file");
        continue;
      }
      totalBytes += content.length;
      sections.push(renderNewFile(path, content.toString("utf8")));
    } catch {
      omit("could not be read");
    }
  }

  const remaining = paths.length - UNTRACKED_MAX_FILES;
  if (remaining > 0) sections.push(`# relay: ${remaining} more new files not shown\n`);
  return sections.join("");
}

function patchHeader(path: string): string {
  // Escape control characters so an odd filename cannot forge patch lines.
  const safe = path.replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return `diff --git a/${safe} b/${safe}\nnew file mode 100644\n--- /dev/null\n+++ b/${safe}\n`;
}

function renderNewFile(path: string, text: string): string {
  if (!text) return patchHeader(path);
  const endsWithNewline = text.endsWith("\n");
  const lines = (endsWithNewline ? text.slice(0, -1) : text).split("\n");
  const body = lines.map((line) => `+${line}\n`).join("");
  return `${patchHeader(path)}@@ -0,0 +1,${lines.length} @@\n${body}` +
    (endsWithNewline ? "" : "\\ No newline at end of file\n");
}
