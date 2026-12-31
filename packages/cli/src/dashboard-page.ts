// The page is a TypeScript module because the npm package ships only .js and .d.ts files.
// Values from the server are written with textContent, never as HTML.

import { DEFAULT_CACHED_PRICE_RATIO } from "@relay-cache/core";

const DASHBOARD_STYLE = `
:root {
  color-scheme: dark;
  --page: #0b0b0b; --card: #191919; --line: #303030; --ink: #efefef; --ink-2: #b0b0b0;
  --static: #338ced; --state: #e76624; --dynamic: #00a888;
  --good: #0aac23; --warn: #fbb315; --bad: #dc3c3d;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { height: 100%; }
body { background: var(--page); color: var(--ink); font: 22px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { height: 100%; min-height: 860px; display: grid; gap: 14px; padding: 16px;
  grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: auto auto auto minmax(0, 1fr); }
section { background: var(--card); border: 2px solid var(--line); border-radius: 10px; padding: 14px 22px; min-width: 0; }
section:focus-visible { outline: 4px solid var(--ink); outline-offset: 2px; }
.wide { grid-column: 1 / -1; }
h2 { font-size: 22px; font-weight: 600; color: var(--ink-2); display: flex; justify-content: space-between; gap: 12px; }
.tag { font-size: 18px; font-weight: 400; border: 1px solid var(--ink-2); border-radius: 999px; padding: 0 12px; white-space: nowrap; }
.flag { white-space: nowrap; }
.big { font-size: 72px; font-weight: 700; line-height: 1.15; }
.sub { color: var(--ink-2); }
.hint { font-size: 30px; padding: 14px 0; }
.money { border-top: 2px dashed var(--line); margin-top: 6px; padding-top: 4px; }
#status { display: flex; align-items: center; gap: 30px; border-width: 4px; }
#status[data-level="healthy"] { border-color: var(--good); }
#status[data-level="warning"] { border-color: var(--warn); border-style: dashed; }
#status[data-level="problem"], #status[data-level="disconnected"] { border-color: var(--bad); border-style: double; border-width: 10px; }
#mark { width: 92px; height: 92px; flex: none; }
#status[data-level="healthy"] #mark { color: var(--good); }
#status[data-level="warning"] #mark { color: var(--warn); }
#status[data-level="problem"] #mark, #status[data-level="disconnected"] #mark { color: var(--bad); }
#level { font-size: 58px; font-weight: 700; line-height: 1.1; }
#reason { font-size: 32px; }
#updated { margin-left: auto; font-size: 18px; color: var(--ink-2); white-space: nowrap; align-self: flex-start; }
.track { position: relative; margin: 40px 0 8px; height: 46px; background: #262626; border-radius: 6px; }
.fill { display: flex; gap: 2px; height: 100%; }
.seg { height: 100%; min-width: 3px; transition: width .4s; }
.limit { position: absolute; top: -34px; bottom: -4px; border-right: 3px dashed var(--ink); }
.limit span { position: absolute; top: 0; right: 8px; font-size: 19px; white-space: nowrap; }
.legend { display: flex; flex-wrap: wrap; gap: 8px 34px; align-items: baseline; }
.legend b { font-size: 34px; }
.key::before { content: ""; display: inline-block; width: 18px; height: 18px; border-radius: 4px; margin-right: 10px; background: var(--c); }
.trend { display: flex; align-items: flex-end; gap: 3px; height: 62px; margin-top: 6px; border-bottom: 1px solid #474747; }
.trend div { flex: 1; max-width: 24px; background: var(--static); border-radius: 4px 4px 0 0; min-height: 3px; }
.trend div.failed { background: repeating-linear-gradient(45deg, var(--bad) 0 4px, var(--card) 4px 7px); }
#activity { display: flex; flex-direction: column; overflow: hidden; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th { text-align: left; font-size: 18px; font-weight: 400; color: var(--ink-2); }
td { border-top: 1px solid var(--line); padding: 3px 12px 3px 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
th:nth-child(1) { width: 170px; }
th:nth-child(2) { width: 220px; }
body.stale section:not(#status) { opacity: .45; }
@media (max-width: 1100px) { main { grid-template-columns: 1fr; grid-template-rows: none; height: auto; } }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;

const CACHED_PERCENT = Math.round(DEFAULT_CACHED_PRICE_RATIO * 100);

export const DASHBOARD_SCRIPT = `
"use strict";
const POLL_MS = 2000;
const LEVELS = {
  healthy: ["Healthy", "M5 13l4 4L19 7"],
  warning: ["Warning", "M12 4L2 21h20L12 4zM12 10v5M12 18v.5"],
  problem: ["Problem", "M6 6l12 12M18 6L6 18"],
  disconnected: ["Disconnected", "M4 4l16 16M9 7l2-2a5 5 0 017 7l-2 2M15 17l-2 2a5 5 0 01-7-7l2-2"]
};
const byId = (id) => document.getElementById(id);
const number = (n) => n.toLocaleString("en-US");
const percent = (share) => Math.floor(share * 100) + "%";
const duration = (ms) => ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s";
const clock = (ts) => new Date(ts).toLocaleTimeString();
let lastUpdate = null;

function el(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

// Keeps a flag such as --measure from breaking across two lines.
function hint(text) {
  const node = el("p", undefined, "hint");
  for (const part of text.split(/(--[a-z]+[.]?)/)) node.append(part.startsWith("--") ? el("span", part, "flag") : part);
  return node;
}

function setStatus(level, reason) {
  byId("status").dataset.level = level;
  byId("mark-path").setAttribute("d", LEVELS[level][1]);
  if (byId("level").textContent !== LEVELS[level][0]) byId("level").textContent = LEVELS[level][0];
  if (byId("reason").textContent !== reason) byId("reason").textContent = reason;
}

function renderContext(context) {
  const body = byId("context-body");
  if (!context) {
    body.replaceChildren(el("p", "No context to show. Run relay init, then relay doctor.", "hint"));
    return;
  }
  const zones = [
    ["Static block", context.zones.static_block, "var(--static)"],
    ["State layer", context.zones.state_layer, "var(--state)"],
    ["Dynamic input", context.zones.dynamic_input, "var(--dynamic)"]
  ];
  const limits = context.limits;
  const scale = Math.max(limits.hard, context.total);
  const track = el("div", undefined, "track");
  const fill = el("div", undefined, "fill");
  const legend = el("div", undefined, "legend");
  const total = el("span");
  total.append(el("b", number(context.total)), " tokens of " + number(limits.hard));
  legend.append(total);
  for (const [name, tokens, color] of zones) {
    const segment = el("div", undefined, "seg");
    segment.style.width = (tokens / scale * 100) + "%";
    segment.style.background = color;
    segment.title = name + ": " + number(tokens) + " tokens";
    fill.append(segment);
    const key = el("span", name + " " + number(tokens), "key");
    key.style.setProperty("--c", color);
    legend.append(key);
  }
  track.append(fill);
  for (const [name, value] of [["warning", limits.warning], ["confirm", limits.confirm], ["hard", limits.hard]]) {
    const marker = el("div", undefined, "limit");
    marker.style.left = "0";
    marker.style.width = (value / scale * 100) + "%";
    marker.append(el("span", name + " " + number(value)));
    track.append(marker);
  }
  track.setAttribute("role", "img");
  track.setAttribute("aria-label", zones.map((z) => z[0] + " " + number(z[1])).join(", ") + " tokens. Warning at "
    + number(limits.warning) + ", confirm at " + number(limits.confirm) + ", hard limit " + number(limits.hard) + ".");
  body.replaceChildren(track, legend);
}

function renderCache(cache) {
  const body = byId("cache-body");
  const nodes = [];
  if (cache.measured) {
    const m = cache.measured;
    nodes.push(el("div", percent(m.last_call_share), "big"));
    nodes.push(el("p", "of input tokens reused, call at " + clock(m.last_call_at)));
    nodes.push(el("p", percent(m.overall_share) + " across " + number(m.calls) + " measured call(s)", "sub"));
  } else {
    nodes.push(hint("No usage yet. Run relay ask with --measure."));
  }
  const stable = {
    unchanged: "✓ Stable part unchanged since the call before",
    changed: "⚠ Stable part changed since the call before",
    first_call: "First call of the session, nothing to compare"
  }[cache.stable_part];
  nodes.push(el("p", stable || "Stable part: run relay ask to compare."));
  body.replaceChildren(...nodes);
}

function renderSpeed(speed) {
  const body = byId("speed-body");
  if (!speed) {
    body.replaceChildren(hint("No timed calls yet. Run relay ask with --provider."));
    return;
  }
  const calls = speed.recent;
  const last = calls[calls.length - 1];
  const max = Math.max(...calls.map((c) => c.ms), 1);
  const trend = el("div", undefined, "trend");
  for (const call of calls) {
    const bar = el("div", undefined, call.failed ? "failed" : "");
    bar.style.height = (call.ms / max * 100) + "%";
    bar.title = clock(call.ts) + ": " + duration(call.ms) + (call.failed ? " (failed)" : "");
    trend.append(bar);
  }
  trend.setAttribute("role", "img");
  trend.setAttribute("aria-label", "Recent call durations, oldest first: " + calls.map((c) => duration(c.ms)).join(", "));
  body.replaceChildren(
    el("div", duration(last.ms), "big"),
    el("p", "last call, at " + clock(last.ts) + (last.failed ? ", failed" : "")),
    trend,
    el("p", "Last " + calls.length + " call(s), tallest is " + duration(max), "sub")
  );
}

function renderSavings(savings, price) {
  const body = byId("savings-body");
  if (!savings) {
    body.replaceChildren(hint("No usage yet. Run relay ask with --measure."));
    return;
  }
  const nodes = [
    el("div", number(savings.reused_tokens), "big"),
    el("p", "tokens reused across " + number(savings.calls) + " measured call(s)")
  ];
  if (savings.cost) {
    const saved = savings.cost.saved;
    const money = el("div", undefined, "money");
    money.append(
      el("p", (saved < 0 ? "-$" : "$") + Math.abs(saved).toFixed(4) + " saved"),
      el("p", "estimated at $" + price + " per million tokens (cached at ${CACHED_PERCENT}%)", "sub"));
    nodes.push(money);
  }
  body.replaceChildren(...nodes);
}

function renderActivity(rows) {
  const body = byId("activity-rows");
  byId("activity-empty").hidden = rows.length > 0;
  body.replaceChildren(...rows.map((row) => {
    const tr = el("tr");
    const result = el("td", (row.failed ? "✗ " : "") + row.result);
    result.title = row.result;
    tr.append(el("td", clock(row.ts)), el("td", row.type), result);
    return tr;
  }));
}

async function poll() {
  try {
    const response = await fetch("/api/data", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("status " + response.status);
    const data = await response.json();
    document.body.classList.remove("stale");
    setStatus(data.status.level, data.status.reason);
    renderContext(data.context);
    renderCache(data.cache);
    renderSpeed(data.speed);
    renderSavings(data.savings, data.price_per_million);
    renderActivity(data.activity);
    lastUpdate = new Date();
    byId("updated").textContent = "Updated " + lastUpdate.toLocaleTimeString();
  } catch (error) {
    document.body.classList.add("stale");
    setStatus("disconnected", lastUpdate
      ? "No answer from relay dashboard. Last update at " + lastUpdate.toLocaleTimeString() + "."
      : "No answer from relay dashboard yet.");
    byId("updated").textContent = "";
  }
  setTimeout(poll, POLL_MS);
}
poll();
`;

function card(id: string, title: string, tag: string, body = `<div id="${id}-body"></div>`, className = ""): string {
  return `<section id="${id}" tabindex="0" aria-labelledby="${id}-title"${className ? ` class="${className}"` : ""}>
<h2><span id="${id}-title">${title}</span>${tag ? `<span class="tag">${tag}</span>` : ""}</h2>${body}</section>`;
}

export const DASHBOARD_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Relay dashboard</title>
<link rel="icon" href="data:,">
<style>${DASHBOARD_STYLE}</style>
</head>
<body>
<main>
<section id="status" class="wide" tabindex="0" role="status" aria-label="Status">
<svg id="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path id="mark-path" d=""/></svg>
<div><h1 id="level">Loading</h1><p id="reason"></p></div>
<p id="updated" aria-live="off"></p>
</section>
${card("context", "Context now, before your next prompt", "estimated", undefined, "wide")}
${card("cache", "Cache", "measured")}
${card("speed", "Speed", "measured")}
${card("savings", "Savings", "measured")}
${card("activity", "Recent activity", "", `<table><thead><tr><th>Time</th><th>Type</th><th>Result</th></tr></thead><tbody id="activity-rows"></tbody></table>
<p id="activity-empty" class="hint">No activity yet. Run relay session start, then relay ask.</p>`, "wide")}
</main>
<script>${DASHBOARD_SCRIPT}</script>
</body>
</html>
`;
