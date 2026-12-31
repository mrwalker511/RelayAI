import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { Server } from "node:http";
import type { DashboardData } from "@relay-cache/core";
import { createDashboardServer, listenDashboard } from "./dashboard.js";
import { DASHBOARD_SCRIPT } from "./dashboard-page.js";

const data = { activity: [] } as unknown as DashboardData;

async function withServer(fn: (port: number, server: Server) => Promise<void>): Promise<void> {
  const server = createDashboardServer(() => data);
  const port = await listenDashboard(server, 0);
  try {
    await fn(port, server);
  } finally {
    server.close();
  }
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = "GET") {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("dashboard serves the page and the data on loopback without CORS headers", () => withServer(async (port, server) => {
  assert.equal((server.address() as { address: string }).address, "127.0.0.1");
  const page = await get(port, "/");
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.body, /https?:\/\//);
  const json = await get(port, "/api/data", { host: `localhost:${port}` });
  assert.deepEqual(JSON.parse(json.body), data);
  assert.equal(json.headers["access-control-allow-origin"], undefined);
  assert.equal((await get(port, "/other")).status, 404);
}));

test("dashboard rejects other hosts and wrong ports", () => withServer(async (port) => {
  for (const host of [`evil.example:${port}`, "localhost", `127.0.0.1:${port + 1}`, `localhost.evil.example:${port}`]) {
    const response = await get(port, "/api/data", { host });
    assert.equal(response.status, 403, host);
    assert.doesNotMatch(response.body, /activity/);
  }
}));

test("dashboard allows only GET", () => withServer(async (port) => {
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "HEAD"]) {
    assert.equal((await get(port, "/api/data", {}, method)).status, 405, method);
  }
}));

test("dashboard explains a taken port and suggests --port", () => withServer(async (port) => {
  await assert.rejects(listenDashboard(createDashboardServer(() => data), port), /already in use.*--port/);
}));

test("dashboard script parses and never writes HTML", () => {
  assert.doesNotThrow(() => new Function(DASHBOARD_SCRIPT));
  assert.doesNotMatch(DASHBOARD_SCRIPT, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test("dashboard serves the text of one call by id, to allowed hosts only", async () => {
  const server = createDashboardServer(() => data, (id) => (id === "a|b" ? [{ title: "Question", text: "hi", chars: 2 }] : null));
  const port = await listenDashboard(server, 0);
  try {
    assert.equal(JSON.parse((await get(port, "/api/text?id=a%7Cb")).body).parts[0].text, "hi");
    assert.equal((await get(port, "/api/text?id=other")).status, 404);
    assert.equal((await get(port, "/api/text")).status, 404);
    assert.equal((await get(port, "/api/text?id=a%7Cb", { host: `evil.example:${port}` })).status, 403);
  } finally {
    server.close();
  }
});
