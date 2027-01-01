import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createDashboardSource } from "@relay-cache/core";
import type { CallTextPart, DashboardData } from "@relay-cache/core";
import { InvalidArgumentError } from "commander";
import type { Command } from "commander";
import { DASHBOARD_PAGE, DASHBOARD_SCRIPT } from "./dashboard-page.js";

export const DEFAULT_DASHBOARD_PORT = 4777;
const HOST = "127.0.0.1";

const hash = (content: string): string => `'sha256-${createHash("sha256").update(content).digest("base64")}'`;
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  `script-src ${hash(DASHBOARD_SCRIPT)}`,
  "style-src 'unsafe-inline'",
  "img-src data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'"
].join("; ");

/** Read-only server for the page, its data, and the text of one call at a time. */
export function createDashboardServer(read: () => DashboardData, readText: (id: string) => CallTextPart[] | null = () => null): Server {
  const server = createServer((request, response) => {
    const send = (status: number, type: string, body: string): void => {
      response.writeHead(status, {
        "Content-Type": `${type}; charset=utf-8`,
        "Cache-Control": "no-store",
        "Content-Security-Policy": CONTENT_SECURITY_POLICY,
        "X-Content-Type-Options": "nosniff"
      });
      response.end(body);
    };

    // A page on another site can reach 127.0.0.1 through its own domain name, so check Host.
    const { port } = server.address() as AddressInfo;
    const host = request.headers.host?.toLowerCase();
    const allowed = ["127.0.0.1", "localhost"].flatMap((name) => (port === 80 ? [name, `${name}:80`] : [`${name}:${port}`]));
    if (!host || !allowed.includes(host)) return send(403, "text/plain", "Forbidden host.\n");
    if (request.method !== "GET") return send(405, "text/plain", "Only GET is allowed.\n");

    const [path, query] = (request.url ?? "/").split("?");
    if (path === "/") return send(200, "text/html", DASHBOARD_PAGE);
    if (path === "/api/data") {
      try {
        return send(200, "application/json", JSON.stringify(read()));
      } catch (error) {
        process.stderr.write(`[relay] dashboard: ${(error as Error).message}\n`);
        return send(500, "text/plain", "Could not read Relay data.\n");
      }
    }
    if (path === "/api/text") {
      const parts = readText(new URLSearchParams(query).get("id") ?? "");
      if (parts) return send(200, "application/json", JSON.stringify({ parts }));
    }
    return send(404, "text/plain", "Not found.\n");
  });
  return server;
}

/** Listen on loopback only. Rejects with a readable message when the port is taken. */
export function listenDashboard(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "EADDRINUSE"
        ? new Error(`Port ${port} is already in use. Choose another with --port, for example: relay dashboard --port ${port < 65535 ? port + 1 : port - 1}`)
        : error);
    });
    server.listen(port, HOST, () => resolve((server.address() as AddressInfo).port));
  });
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new InvalidArgumentError("must be a whole number from 1 to 65535");
  }
  return port;
}

function parsePrice(value: string): number {
  const price = Number(value);
  if (!value.trim() || !Number.isFinite(price) || price < 0) {
    throw new InvalidArgumentError("must be a non-negative number");
  }
  return price;
}

export function registerDashboardCommand(program: Command): void {
  program
    .command("dashboard")
    .description("Serve a live, read-only status page on this machine.")
    .option("--port <n>", "Port to listen on", parsePort, DEFAULT_DASHBOARD_PORT)
    .option("--input-cost-per-million <n>", "Show estimated dollar savings at this input token price", parsePrice)
    .option("--agent-logs", "Also show this folder's Claude Code and Codex conversations")
    .action(async (options: { port: number; inputCostPerMillion?: number; agentLogs?: boolean }) => {
      const source = createDashboardSource({
        cwd: process.cwd(),
        inputCostPerMillion: options.inputCostPerMillion,
        agentLogs: options.agentLogs
      });
      const server = createDashboardServer(source, source.readText);
      try {
        const port = await listenDashboard(server, options.port);
        console.log(`Relay dashboard: http://localhost:${port}`);
        if (options.agentLogs) {
          const found = source().sessions.filter(({ source: kind }) => kind === "claude" || kind === "codex").length;
          console.log(found > 0
            ? `Showing ${found} recent Claude Code or Codex ${found === 1 ? "session" : "sessions"} from this folder.`
            : "No recent Claude Code or Codex sessions found for this folder. They will appear once there are some.");
        }
        console.log("Press Ctrl+C to stop.");
      } catch (error) {
        process.stderr.write(`Error: ${(error as Error).message}\n`);
        process.exitCode = 1;
      }
    });
}
