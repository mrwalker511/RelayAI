import type { ProviderFailure } from "./failures.js";

export interface ProviderResult {
  exitCode: number;
  /** Why the call failed, when the provider is able to say. */
  failure?: ProviderFailure;
  /**
   * Text to parse usage from, present only when sendPrompt was called with
   * { capture: true }: the provider's stdout, or its separate usage report.
   */
  capturedOutput?: string;
}

export interface SendPromptOptions {
  /** Capture the provider's usage metadata. The user still sees its stdout in real time. */
  capture?: boolean;
  /** Receives a copy of the provider's stdout. The user still sees it in real time. */
  onOutput?: (chunk: Buffer) => void;
  /**
   * The unchanging start of the payload. A provider that only caches whole blocks
   * can send it separately, so a new question does not change the cached block.
   */
  stablePrefix?: string;
}

export interface ProviderAdapter {
  name: string;
  sendPrompt(payload: string, opts?: SendPromptOptions): Promise<ProviderResult>;
}
