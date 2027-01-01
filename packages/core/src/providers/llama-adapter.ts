/**
 * Runs as its own process for the built-in "llama.cpp" provider: reads the
 * Relay payload from stdin, sends it to a running llama-server, and streams the
 * answer to stdout. With --report-usage it also writes token usage as JSON to
 * file descriptor 3, a private pipe that `relay ask --measure` reads.
 *
 * Environment: LLAMA_API_URL (default http://localhost:8080), and optionally
 * LLAMA_API_KEY, LLAMA_MODEL and LLAMA_THINKING ("on" or "off").
 */
import { writeSync } from "node:fs";
import { ADAPTER_EXIT_CODES } from "./failures.js";

const USAGE_FD = 3;

class AdapterError extends Error {
  constructor(message: string, readonly failure: keyof typeof ADAPTER_EXIT_CODES) {
    super(message);
  }
}

const TOO_LARGE = /exceeds?\b.*\bcontext|context (size|window|length)/i;

interface StreamEvent {
  error?: { message?: string };
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  } | null;
  /** llama-server's own clock: reading the prompt, then writing the answer. */
  timings?: { prompt_ms?: number; predicted_ms?: number };
}

async function readStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

/** Yields the JSON events of a server-sent-event stream. */
async function* readEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<StreamEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const data = /^data:\s*(.+?)\s*$/.exec(line)?.[1];
      if (data && data !== "[DONE]") yield JSON.parse(data) as StreamEvent;
    }
  }
}

/** Asks the model's chat template to think first, or not to. Unset leaves the server's choice. */
function thinkingOption(): object {
  const setting = process.env.LLAMA_THINKING;
  if (!setting) return {};
  if (setting !== "on" && setting !== "off") throw new Error(`LLAMA_THINKING must be "on" or "off", not "${setting}".`);
  return { chat_template_kwargs: { enable_thinking: setting === "on" } };
}

async function connect(url: string, payload: string): Promise<Response> {
  const { LLAMA_API_KEY: apiKey, LLAMA_MODEL: model } = process.env;
  const thinking = thinkingOption();
  try {
    return await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        ...(model ? { model } : {}),
        ...thinking,
        messages: [{ role: "user", content: payload }],
        stream: true,
        stream_options: { include_usage: true },
        // Reuse the server's work on the stable prefix from the previous call.
        cache_prompt: true,
      }),
    });
  } catch (error) {
    const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
    throw new AdapterError(
      `Could not reach llama-server at ${url} (${cause?.code ?? cause?.message ?? message}). ` +
      "Start it with `llama-server -m <model.gguf>`, or set LLAMA_API_URL.",
      "unreachable"
    );
  }
}

async function main(): Promise<void> {
  const reportUsage = process.argv.includes("--report-usage");
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    // The reader left early (e.g. `| head`), which is not a failure. Stop here,
    // unless usage was asked for: the server only sends that at the end.
    if (!reportUsage) process.exit(0);
  });

  const url = (process.env.LLAMA_API_URL || "http://localhost:8080").replace(/\/+$/, "");
  const response = await connect(url, await readStdin());

  if (!response.ok || !response.body) {
    const text = await response.text();
    let detail = text;
    try {
      detail = (JSON.parse(text) as StreamEvent).error?.message ?? text;
    } catch {
      // Not JSON; show the raw body.
    }
    throw new AdapterError(
      `llama-server returned ${response.status}: ${detail.slice(0, 500)}`,
      TOO_LARGE.test(detail) ? "context_too_large" : "server_error"
    );
  }

  let content = "";
  let sawReasoning = false;
  let finishReason: string | null = null;
  let usage: StreamEvent["usage"];
  let timings: StreamEvent["timings"];
  for await (const event of readEvents(response.body)) {
    if (event.error) {
      const detail = event.error.message ?? "unknown error";
      throw new AdapterError(`llama-server failed: ${detail}`, TOO_LARGE.test(detail) ? "context_too_large" : "server_error");
    }
    const choice = event.choices?.[0];
    const text = choice?.delta?.content ?? "";
    if (text) process.stdout.write(text);
    content += text;
    if (choice?.delta?.reasoning_content) sawReasoning = true;
    finishReason = choice?.finish_reason ?? finishReason;
    usage = event.usage ?? usage;
    timings = event.timings ?? timings;
  }

  if (content && !content.endsWith("\n")) process.stdout.write("\n");
  if (reportUsage && usage) {
    writeSync(USAGE_FD, JSON.stringify({
      // Same field names as Codex, whose input_tokens also include cached ones.
      usage: {
        input_tokens: usage.prompt_tokens ?? 0,
        cached_input_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
        output_tokens: usage.completion_tokens ?? 0,
        prompt_ms: timings?.prompt_ms,
        output_ms: timings?.predicted_ms,
      },
    }));
  }

  if (!finishReason) throw new AdapterError("llama-server closed the connection before finishing its answer.", "incomplete_answer");
  if (finishReason === "length") {
    process.stderr.write("[relay] Warning: the answer was cut off by the server's context or output limit.\n");
  }
  if (!content) {
    throw new AdapterError(`llama-server returned ${sawReasoning ? "reasoning but no answer" : "an empty answer"}.`, "empty_answer");
  }
}

main().catch((error: Error & { cause?: { code?: string } }) => {
  process.stderr.write(`[relay] ${error.message}\n`);
  // Not process.exit(): that could cut off output still being written.
  // A dropped connection surfaces here as a plain TypeError from the stream.
  process.exitCode = error instanceof AdapterError
    ? ADAPTER_EXIT_CODES[error.failure]
    : error.cause?.code ? ADAPTER_EXIT_CODES.incomplete_answer : 1;
});
