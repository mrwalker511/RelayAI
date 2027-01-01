const INSIDE_RELAY_CALL = "RELAY_INSIDE_CALL";

/**
 * Environment for a tool that Relay starts. Agent hooks may run Relay again inside
 * it. Without this mark, a stop hook that runs `relay gc run` would start the agent
 * again, and so on without end.
 */
export function providerEnv(): NodeJS.ProcessEnv {
  return { ...process.env, [INSIDE_RELAY_CALL]: "1" };
}

/** True when this process runs inside an agent that Relay itself started. */
export function isInsideRelayCall(): boolean {
  return process.env[INSIDE_RELAY_CALL] === "1";
}
