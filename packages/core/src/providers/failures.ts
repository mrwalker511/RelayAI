/**
 * Why a provider call failed, as a fixed set of codes. Only the code is logged:
 * a provider's own error text can quote the prompt, so it never reaches the log.
 */
export const PROVIDER_FAILURES = {
  unreachable: {
    summary: "llama-server could not be reached.",
    advice: "Start llama-server, and check that LLAMA_API_URL has the right port."
  },
  context_too_large: {
    summary: "The prompt did not fit in the model's context window.",
    advice: "Restart llama-server with a larger -c value, or lower the token limits in .relay/config.json."
  },
  server_error: {
    summary: "llama-server returned an error.",
    advice: "Read the error in the terminal that ran relay ask."
  },
  incomplete_answer: {
    summary: "llama-server stopped before finishing its answer.",
    advice: "Check whether llama-server crashed or ran out of memory."
  },
  empty_answer: {
    summary: "The model returned no answer.",
    advice: "Try again, or check that the model suits chat prompts."
  },
  timed_out: {
    summary: "The provider took too long to answer.",
    advice: "Check that the provider is running and not overloaded."
  },
  command_not_found: {
    summary: "The provider's command is not installed or not on PATH.",
    advice: "Run relay doctor."
  },
  stopped: {
    summary: "The provider was stopped before it finished.",
    advice: "Try again. If you did not stop it, check that the computer has enough memory."
  }
} as const;

export type ProviderFailure = keyof typeof PROVIDER_FAILURES;

export function isProviderFailure(value: unknown): value is ProviderFailure {
  return typeof value === "string" && Object.hasOwn(PROVIDER_FAILURES, value);
}

/** A provider that could not run to completion, so it has no exit code. */
export class ProviderError extends Error {
  constructor(message: string, readonly failure: ProviderFailure) {
    super(message);
  }
}

/** Exit codes by which the bundled llama.cpp adapter tells Relay why it failed. */
export const ADAPTER_EXIT_CODES = {
  unreachable: 10,
  context_too_large: 11,
  server_error: 12,
  incomplete_answer: 13,
  empty_answer: 14
} as const satisfies Partial<Record<ProviderFailure, number>>;

export function adapterFailure(exitCode: number): ProviderFailure | undefined {
  return (Object.keys(ADAPTER_EXIT_CODES) as Array<keyof typeof ADAPTER_EXIT_CODES>)
    .find((failure) => ADAPTER_EXIT_CODES[failure] === exitCode);
}
