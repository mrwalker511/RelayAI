import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable } from "node:stream";
import { DEFAULT_RELAY_CONFIG } from "../config/relay-config.js";
import { ADAPTER_EXIT_CODES } from "./failures.js";
import { createShellProvider } from "./shell-provider.js";
import { parseProviderUsage } from "./usage-parser.js";

interface Run { code: number | null; stdout: string; stderr: string; usage: string }

/** Runs the built-in provider's real command against the given URL. */
function runAdapter(url: string, payload: string, measure = false, env: NodeJS.ProcessEnv = {}, closeEarly = false): Promise<Run> {
  const builtin = createShellProvider("llama.cpp", DEFAULT_RELAY_CONFIG);
  const [command, ...args] = (measure ? builtin.withMeasure() : builtin).commandTemplate;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, LLAMA_API_URL: url, ...env },
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let usage = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      if (closeEarly) child.stdout.destroy();
    });
    (child.stdio[3] as Readable).setEncoding("utf8").on("data", (chunk) => { usage += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, usage }));
    child.stdin.end(payload);
  });
}

async function withServer(
  respond: (res: ServerResponse) => void,
  check: (url: string, seen: { req?: IncomingMessage; body?: Record<string, unknown> }) => Promise<void>
): Promise<void> {
  const seen: { req?: IncomingMessage; body?: Record<string, unknown> } = {};
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen.req = req;
      seen.body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      respond(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await check(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const delta = (fields: object, finish: string | null = null) => sse({ choices: [{ delta: fields, finish_reason: finish }] });
const ANSWER =
  delta({ role: "assistant", content: null }) + delta({ content: "Héllo " }) + delta({ content: "wörld" }) + delta({}, "stop") +
  sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 80 } }, timings: { prompt_ms: 12.5, predicted_ms: 40 } }) +
  "data: [DONE]\n\n";

test("llama.cpp provider sends the payload as a chat message and streams the answer", async () => {
  // Split inside a multi-byte character to prove chunk boundaries are handled.
  const bytes = Buffer.from(ANSWER);
  const cut = bytes.indexOf(0xc3) + 1;
  await withServer((res) => {
    res.write(bytes.subarray(0, cut));
    setTimeout(() => res.end(bytes.subarray(cut)), 20);
  }, async (url, seen) => {
    const result = await runAdapter(url, "päyload", false, { LLAMA_API_KEY: "test-key", LLAMA_MODEL: "m1" });
    assert.deepEqual(result, { code: 0, stdout: "Héllo wörld\n", stderr: "", usage: "" });
    assert.equal(seen.req?.url, "/v1/chat/completions");
    assert.equal(seen.req?.headers.authorization, "Bearer test-key");
    assert.deepEqual(seen.body?.messages, [{ role: "user", content: "päyload" }]);
    assert.equal(seen.body?.model, "m1");
  });
});

test("llama.cpp provider still prints the plain answer when measured", async () => {
  await withServer((res) => res.end(ANSWER), async (url) => {
    const { code, stdout, usage } = await runAdapter(url, "x", true);
    assert.equal(code, 0);
    assert.equal(stdout, "Héllo wörld\n");
    assert.deepEqual(parseProviderUsage("llama.cpp", usage), { inputTokens: 20, cachedInputTokens: 80, outputTokens: 5, promptMs: 12.5, outputMs: 40 });
  });
});

test("llama.cpp provider exits cleanly when its reader leaves early, and still reports usage when measured", async () => {
  const respond = (res: ServerResponse) => {
    res.write(delta({ content: "first" }));
    setTimeout(() => res.write(delta({ content: "second" })), 100);
    setTimeout(() => res.end(ANSWER), 200);
  };
  await withServer(respond, async (url) => {
    const plain = await runAdapter(url, "x", false, {}, true);
    assert.deepEqual(plain, { code: 0, stdout: "first", stderr: "", usage: "" });
    const measured = await runAdapter(url, "x", true, {}, true);
    assert.equal(measured.code, 0);
    assert.equal(measured.stderr, "");
    assert.equal(parseProviderUsage("llama.cpp", measured.usage)?.outputTokens, 5);
  });
});

test("llama.cpp provider explains server failures and exits non-zero", async () => {
  const cases: Array<[(res: ServerResponse) => void, RegExp, keyof typeof ADAPTER_EXIT_CODES]> = [
    [(res) => res.writeHead(400).end(JSON.stringify({ error: { message: "request exceeds the available context size" } })), /returned 400: request exceeds/, "context_too_large"],
    [(res) => res.end(delta({ content: "part" }) + sse({ error: { message: "out of memory" } })), /failed: out of memory/, "server_error"],
    [(res) => res.end(delta({ content: "part" })), /before finishing/, "incomplete_answer"],
    [(res) => res.end(delta({ reasoning_content: "hmm" }) + delta({}, "stop")), /reasoning but no answer/, "empty_answer"],
  ];
  for (const [respond, expected, failure] of cases) {
    await withServer(respond, async (url) => {
      const { code, stderr } = await runAdapter(url, "x");
      assert.equal(code, ADAPTER_EXIT_CODES[failure]);
      assert.match(stderr, expected);
    });
  }
});

test("llama.cpp provider warns when the answer is cut off", async () => {
  await withServer((res) => res.end(delta({ content: "part" }, "length")), async (url) => {
    const { code, stderr } = await runAdapter(url, "x");
    assert.equal(code, 0);
    assert.match(stderr, /cut off/);
  });
});

test("llama.cpp provider says how to start the server when it is not running", async () => {
  let closedUrl = "";
  await withServer((res) => res.end(), async (url) => { closedUrl = url; });
  const { code, stderr } = await runAdapter(closedUrl, "x");
  assert.equal(code, ADAPTER_EXIT_CODES.unreachable);
  assert.match(stderr, /Could not reach llama-server .*ECONNREFUSED.*Start it with/);
});

test("a llama.cpp failure reaches the caller as a reason and exit code 1", async () => {
  const previous = process.env.LLAMA_API_URL;
  process.env.LLAMA_API_URL = "http://127.0.0.1:1";
  try {
    assert.deepEqual(await createShellProvider("llama.cpp", DEFAULT_RELAY_CONFIG).sendPrompt("x"), {
      exitCode: 1, failure: "unreachable", capturedOutput: undefined
    });
  } finally {
    if (previous === undefined) delete process.env.LLAMA_API_URL;
    else process.env.LLAMA_API_URL = previous;
  }
});

test("LLAMA_THINKING turns the model's thinking on or off, and is left out when unset", async () => {
  const sent = async (setting: string) => {
    let result: Run | undefined;
    let options: unknown;
    await withServer((res) => res.end(ANSWER), async (url, seen) => {
      result = await runAdapter(url, "x", false, { LLAMA_THINKING: setting });
      options = seen.body?.chat_template_kwargs;
    });
    return { options, ...result! };
  };
  assert.deepEqual((await sent("on")).options, { enable_thinking: true });
  assert.deepEqual((await sent("off")).options, { enable_thinking: false });
  assert.equal((await sent("")).options, undefined);
  const wrong = await sent("no");
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /must be "on" or "off"/);
});
