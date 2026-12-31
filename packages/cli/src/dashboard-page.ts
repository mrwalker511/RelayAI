// The page is a TypeScript module because the npm package ships only .js and .d.ts files.
// Values from the server are written with textContent, never as HTML.

import { DEFAULT_CACHED_PRICE_RATIO } from "@relay-cache/core";

// Sizes are in rem and the root size follows the window, so the page keeps its
// proportions on any wide screen. 1rem is 16px at 1920x1080.
const DASHBOARD_STYLE = `
:root {
  color-scheme: light;
  --ink: #101b4b; --ink-2: #56607f; --line: #d9dfea; --card: #f7f9fc; --raised: #ffffff;
  --blue: #2740d9; --static: #2740d9; --state: #0e9bb8; --dynamic: #8a5cf0;
  --good: #0c7a43; --warn: #9a5b00; --bad: #c4242b; --warn-fill: #f5a524; --bad-fill: #dc3038;
  --shadow: 0 .6rem 1.8rem rgba(38, 56, 110, .10);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html { font-size: clamp(9px, min(calc(100vw / 120), calc(100vh / 67.5)), 32px); }
html, body { height: 100%; }
body { color: var(--ink); font: 1.25rem/1.35 "DM Sans", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
  background: radial-gradient(circle at 55% 0, #fff 0, transparent 45%), linear-gradient(135deg, #eaeef3, #dfe4eb); }
button { font: inherit; color: inherit; background: none; border: 0; text-align: left; cursor: pointer; }
:focus-visible { outline: .2rem solid var(--blue); outline-offset: .15rem; }
main { height: 100%; display: grid; gap: 1.4rem; padding: 1.8rem 1.8rem 1.8rem 1.4rem;
  grid-template-columns: 6.6rem minmax(0, 1fr) 33rem; grid-template-rows: auto minmax(0, 1fr); }
h1 { font-size: 3rem; line-height: 1.15; font-weight: 700; letter-spacing: -.02em; }
h2 { font-size: 1.5rem; font-weight: 700; }
.head h2 { white-space: nowrap; }
.sub { color: var(--ink-2); }
.card { background: var(--card); border: .1rem solid var(--line); border-radius: 1.6rem; padding: 1.3rem 1.5rem; min-width: 0; }
.head { display: flex; align-items: center; gap: .9rem; }
.tag { margin-left: auto; font-size: 1.05rem; color: var(--ink-2); border: .1rem solid #b9c2d6; border-radius: 9rem; padding: 0 .8rem; white-space: nowrap; }
.icon { width: 2.6rem; height: 2.6rem; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }

#rail { grid-row: 1 / -1; display: flex; flex-direction: column; align-items: center; gap: 3.4rem; }
#logo { width: 4.6rem; height: 8.4rem; border-radius: 2.3rem; color: #fff; display: grid; place-items: center;
  background: linear-gradient(170deg, #1b2fc4 15%, #3f6cf0 60%, #5fd0f5); box-shadow: var(--shadow); }
#checks { position: relative; list-style: none; display: flex; flex-direction: column; gap: 1.1rem; }
#checks::before { content: ""; position: absolute; left: 50%; top: 2rem; bottom: 4rem; width: 1rem; margin-left: -.5rem; background: #fff; }
#checks button { position: relative; display: block; text-align: center; font-size: 1.05rem; width: 6.6rem; }
.node { position: relative; display: grid; place-items: center; width: 4.6rem; height: 4.6rem; margin: 0 auto; border-radius: 50%;
  background: #fff; box-shadow: var(--shadow); border: .25rem solid #fff; }
#checks button > span:last-child { display: block; background: #e8ecf2; border-radius: .5rem; margin-top: .2rem; }
[data-status="warning"] .node { border-color: var(--warn-fill); }
[data-status="error"] .node { background: var(--bad-fill); border-color: var(--bad-fill); color: #fff; }
[aria-pressed="true"] .node { background: var(--blue); color: #fff; }
.badge { position: absolute; top: -.6rem; right: -.6rem; width: 1.8rem; height: 1.8rem; border-radius: 50%; background: var(--ink); color: #fff; font-weight: 700; line-height: 1.8rem; text-align: center; }

#status { grid-column: 2 / -1; display: flex; align-items: center; gap: 1.4rem; min-height: 6.4rem; }
#mark { width: 5.4rem; height: 5.4rem; padding: 1rem; border-radius: 50%; color: #fff; background: var(--ink-2); stroke-width: 2.8; }
#status[data-level="healthy"] #mark { background: var(--good); }
#status[data-level="warning"] #mark { background: var(--warn); border-radius: 1.4rem; }
#status[data-level="problem"] #mark, #status[data-level="disconnected"] #mark { background: var(--bad); border-radius: .5rem; }
#reason { font-size: 1.7rem; color: var(--ink-2); }
#updated { margin-left: auto; padding: .7rem 1.6rem; border: .1rem solid #c5cddd; border-radius: 9rem; white-space: nowrap; }
#updated:empty { display: none; }

#left { display: grid; gap: 1.4rem; min-height: 0; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: auto minmax(0, 1fr) auto; }
.metric { display: flex; flex-direction: column; gap: 1rem; }
.metric p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#cache { background: var(--raised); box-shadow: var(--shadow); }
.metric .icon { color: var(--blue); }
.plot { display: flex; height: 8.4rem; background: #edf1f6; border-radius: 1.3rem; padding: .5rem; }
.plot svg { flex: 1; min-width: 0; height: 100%; overflow: visible; }
.pill { display: grid; place-content: center; justify-items: center; min-width: 9rem; padding: 0 1rem; background: #fff; border-radius: 1rem; box-shadow: var(--shadow); font-size: 2.4rem; font-weight: 700; line-height: 1.1; }
.pill small { font-size: 1.1rem; font-weight: 400; color: var(--ink-2); }
.line { fill: none; stroke: var(--ink); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.hint { font-size: 1.4rem; padding: .6rem; align-self: center; white-space: normal !important; }
.flag { white-space: nowrap; }

#middle { grid-column: 1 / -1; display: grid; grid-template-columns: 22rem minmax(0, 1fr); gap: 1.4rem; min-height: 0; }
#gauge { display: flex; flex-direction: column; min-height: 0; }
#gauge-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
#gauge-body svg { flex: 1; min-height: 0; width: 100%; }
#gauge-body text { fill: var(--ink); text-anchor: middle; }
.facts { display: grid; grid-template-columns: 1fr auto; gap: .1rem 0; }
.facts dt { color: var(--ink-2); }
.facts dd { padding-left: 1rem; font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
#log { display: flex; flex-direction: column; min-height: 0; padding: 1.3rem .8rem .8rem; }
#log .head { padding: 0 .8rem .6rem; }
#rows { overflow-y: auto; min-height: 0; list-style: none; }
.row { display: grid; grid-template-columns: 8rem 8.8rem minmax(0, 1fr) .8rem; gap: .7rem; align-items: center; width: 100%; padding: .62rem .8rem; border-radius: 1rem; }
.row:hover { background: #e9eef8; }
.row:focus-visible { outline-offset: -.2rem; }
.row[aria-pressed="true"] { background: var(--blue); color: #fff; }
.row > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row > :first-child { font-variant-numeric: tabular-nums; }
.row .type { font-weight: 600; }
.row .result { font-size: 1.15rem; }

#savings { grid-column: 1 / -1; display: flex; align-items: center; gap: 2rem; padding: 1.7rem 2.2rem; border-radius: 1.6rem; color: #fff; min-height: 9.4rem;
  background: radial-gradient(circle at 0 130%, #35a9dc 0, transparent 28%), linear-gradient(100deg, #2f55d8, #2740d9 45%, #4a5be6); }
#savings h2 { font-size: 2.3rem; line-height: 1.2; }
#savings-body { display: contents; }
#savings .pill { margin-left: auto; color: var(--ink); height: 5.6rem; min-width: 13rem; }
#savings .tag { margin: 0; color: #fff; border-color: #fff; }

#side { display: flex; flex-direction: column; min-height: 0; padding: 1.5rem; }
#stack { display: flex; flex-direction: column; min-height: 0; flex: 1; }
#stack[hidden], #detail[hidden] { display: none; }
#stack-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
#stack-body svg { flex: 1; min-height: 0; width: 100%; }
#stack-body text { fill: var(--ink); }
#stack-body .soft { fill: var(--ink-2); }
#stable { display: flex; align-items: center; gap: 1.2rem; background: var(--raised); border-radius: 1.4rem; box-shadow: var(--shadow); padding: 1.1rem 1.3rem; }
#stable .icon { width: 4.4rem; height: 4.4rem; padding: .9rem; border-radius: 1.1rem; background: #edf1f6; color: var(--blue); }
#stable[data-state="changed"] .icon { background: var(--warn); color: #fff; }
#detail { display: flex; flex-direction: column; min-height: 0; flex: 1; }
#close { margin-left: auto; width: 3.4rem; height: 3.4rem; border-radius: 50%; background: #fff; box-shadow: var(--shadow); display: grid; place-items: center; flex: none; }
#close .icon { width: 1.8rem; height: 1.8rem; }
#detail-result { font-size: 1.35rem; margin: .4rem 0 1rem; overflow-wrap: anywhere; }
#detail-body { overflow-y: auto; min-height: 0; display: grid; gap: 1rem; align-content: start; padding: 0 .2rem .4rem 0; }
.group { background: var(--raised); border-radius: 1.2rem; padding: 1rem 1.2rem; }
.group h3 { font-size: 1.25rem; display: flex; margin-bottom: .3rem; }
.group h3 .tag { font-weight: 400; }
.group .facts > * { border-top: .1rem solid #e8ecf3; padding-top: .3rem; padding-bottom: .3rem; overflow-wrap: anywhere; }
.group .long { grid-column: 1 / -1; text-align: left; font: 1.05rem/1.4 ui-monospace, Consolas, monospace; border: 0; padding-top: 0; padding-left: 0; }

body.stale #left, body.stale #side, body.stale #rail { opacity: .45; }
@media (max-width: 1000px) {
  html { font-size: 12px; } html, body, main { height: auto; }
  main, #middle, #left { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; }
  #rail, #checks { flex-direction: row; flex-wrap: wrap; } #rail { grid-row: auto; gap: 1rem; } #checks::before { display: none; }
  #status, #middle, #savings { grid-column: auto; } #status { flex-wrap: wrap; }
  #rows { max-height: 40rem; } #gauge-body svg { height: 22rem; flex: none; } #stack-body svg { height: 52rem; flex: none; }
}
@media (forced-colors: active) { .node, .pill, .row[aria-pressed="true"] { border: .2rem solid; } }
`;

const CACHED_PERCENT = Math.round(DEFAULT_CACHED_PRICE_RATIO * 100);

export const DASHBOARD_SCRIPT = `
"use strict";
const POLL_MS = 2000;
const LEVELS = {
  healthy: ["Healthy", "M5 13l4 4L19 7"],
  warning: ["Warning", "M12 5v9M12 18.500v.01"],
  problem: ["Problem", "M6 6l12 12M18 6L6 18"],
  disconnected: ["Disconnected", "M4 4l16 16M9 7l2-2a5 5 0 017 7l-2 2M15 17l-2 2a5 5 0 01-7-7l2-2"]
};
const CHECKS = {
  config: ["Config", "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4"],
  token_budget: ["Budget", "M4 17a8 8 0 1116 0M12 17l4-5"],
  git_delta: ["Git", "M7 8v8M7 8a2 2 0 100-4 2 2 0 000 4zM7 20a2 2 0 100-4 2 2 0 000 4zM17 8a2 2 0 100-4 2 2 0 000 4zM17 8c0 4-10 3-10 8"],
  session: ["Session", "M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z"],
  prefix: ["Prefix", "M7 11V8a5 5 0 0110 0v3M5 11h14v9H5z"],
  semantic_state: ["Memory", "M5 6c0-4 14-4 14 0s-14 4-14 0v12c0 4 14 4 14 0V6M5 12c0 4 14 4 14 0"]
};
const CHECK_STATUS = { ok: "OK", warning: "Needs attention", error: "Problem" };
const TYPES = {
  ask: "Prompt", mcp_call: "Agent call", usage: "Usage added", gc_run: "Cleanup", session_start: "New session",
  session_end: "Session end", anomaly: "Call burst", budget_warning: "Large prompt", budget_blocked: "Blocked prompt"
};
const byId = (id) => document.getElementById(id);
const SVG = byId("mark").namespaceURI;
const number = (n) => n.toLocaleString("en-US");
const percent = (share) => Math.floor(share * 100) + "%";
const duration = (ms) => ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s";
const clock = (ts) => new Date(ts).toLocaleTimeString();
const plural = (n, word) => number(n) + " " + word + (n === 1 ? "" : "s");
let lastUpdate = null;
let latest = null;
let selected = null;
const drawn = {};

function el(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function svg(tag, attributes, content) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (content !== undefined) node.textContent = content;
  return node;
}

function icon(path) {
  const node = svg("svg", { viewBox: "0 0 24 24", class: "icon", "aria-hidden": "true" });
  node.append(svg("path", { d: path }));
  return node;
}

// Redraw only when the data changed, so hover, focus and scroll survive each poll.
function draw(name, data, render) {
  const key = JSON.stringify(data === undefined ? null : data);
  if (drawn[name] === key) return;
  render(data);
  drawn[name] = key;
}

// Keeps a flag such as --measure from breaking across two lines.
function hint(text) {
  const node = el("p", undefined, "hint");
  for (const part of text.split(/(--[a-z]+[.]?)/)) node.append(part.startsWith("--") ? el("span", part, "flag") : part);
  return node;
}

function facts(rows) {
  const list = el("dl", undefined, "facts");
  for (const [label, value] of rows) {
    const long = /^[0-9a-f]{30,}$/.test(value); // hashes get their own line
    const term = el("dt", label);
    if (long) term.style.gridColumn = "1 / -1";
    list.append(term, el("dd", value, long ? "long" : ""));
  }
  return list;
}

function setStatus(level, reason) {
  byId("status").dataset.level = level;
  byId("mark-path").setAttribute("d", LEVELS[level][1]);
  if (byId("level").textContent !== LEVELS[level][0]) byId("level").textContent = LEVELS[level][0];
  if (byId("reason").textContent !== reason) byId("reason").textContent = reason;
}

// points: [{ value, label, failed }], oldest first.
function metric(id, points, value, unit, note, empty, bounds) {
  const plot = el("div", undefined, "plot");
  if (points.length === 0) {
    plot.append(hint(empty));
    byId(id + "-body").replaceChildren(el("p", note, "sub"), plot);
    return;
  }
  const values = points.map((p) => p.value);
  const [low, high] = bounds || [0, Math.max(...values, 1)];
  const x = (i) => points.length === 1 ? 150 : 10 + i * 280 / (points.length - 1);
  const y = (v) => 72 - (v - low) / (high - low) * 60;
  const chart = svg("svg", { viewBox: "0 0 300 84", preserveAspectRatio: "none", role: "img",
    "aria-label": note + ", oldest first: " + points.map((p) => p.label).join(", ") });
  chart.append(svg("path", { class: "line", d: points.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p.value).toFixed(1)).join("") }));
  points.forEach((point, i) => {
    // A zero-length round stroke stays a circle when the chart is stretched.
    if (i === points.length - 1 || point.failed) {
      const dot = svg("path", { class: "line", d: "M" + x(i) + " " + y(point.value) + "h.01" });
      dot.style.strokeWidth = ".7rem";
      dot.style.stroke = point.failed ? "var(--bad-fill)" : "var(--blue)";
      chart.append(dot);
    }
    const step = 280 / Math.max(points.length - 1, 1);
    const hit = svg("rect", { x: x(i) - step / 2, y: 0, width: step, height: 84, fill: "transparent" });
    hit.append(svg("title", {}, point.label));
    chart.append(hit);
  });
  const pill = el("div", value, "pill");
  pill.append(el("small", unit));
  plot.append(chart, pill);
  byId(id + "-body").replaceChildren(el("p", note, "sub"), plot);
}

function renderCache(cache) {
  const m = cache.measured;
  metric("cache", m ? m.recent.map((r) => ({ value: r.share, label: clock(r.ts) + ": " + percent(r.share) + " reused" })) : [],
    m ? percent(m.last_call_share) : "", "last call", m ? percent(m.overall_share) + " over " + plural(m.calls, "call") : "Input tokens reused",
    "Run relay ask with --measure.", [0, 1]);
}

function renderSpeed(speed) {
  const calls = speed ? speed.recent : [];
  const last = calls[calls.length - 1];
  metric("speed", calls.map((c) => ({ value: c.ms, failed: c.failed, label: clock(c.ts) + ": " + duration(c.ms) + (c.failed ? " (failed)" : "") })),
    last ? duration(last.ms) : "", last && last.failed ? "✗ failed" : "last call",
    last ? "Slowest of last " + calls.length + ": " + duration(Math.max(...calls.map((c) => c.ms))) : "Time per call",
    "Run relay ask with --provider.");
}

function renderSize(recent) {
  const last = recent[recent.length - 1];
  metric("size", recent.map((r) => ({ value: r.tokens, label: clock(r.ts) + ": " + number(r.tokens) + " tokens" })),
    last ? number(last.tokens) : "", "tokens", last ? "Largest of last " + recent.length + ": " + number(Math.max(...recent.map((r) => r.tokens))) : "Tokens per prompt",
    "Run relay ask to see a trend.");
}

function renderGauge(context) {
  const body = byId("gauge-body");
  if (!context) {
    body.replaceChildren(hint("No context to show. Run relay init, then relay doctor."));
    return;
  }
  const { warning, confirm, hard } = context.limits;
  const scale = Math.max(hard, context.total);
  const at = (share, radius) => {
    const angle = (150 + share * 240) * Math.PI / 180;
    return (150 + radius * Math.cos(angle)).toFixed(2) + " " + (140 + radius * Math.sin(angle)).toFixed(2);
  };
  const arc = (share, radius) => "M" + at(0, radius) + "A" + radius + " " + radius + " 0 " + (share * 240 > 180 ? 1 : 0) + " 1 " + at(share, radius);
  const chart = svg("svg", { viewBox: "20 8 260 210", role: "img", "aria-label": number(context.total) + " tokens. Warning at " + number(warning)
    + ", confirm at " + number(confirm) + ", hard limit " + number(hard) + "." });
  const stroke = (share, radius, color, width) => svg("path", { d: arc(share, radius), fill: "none", stroke: color, "stroke-width": width, "stroke-linecap": "round" });
  const color = context.total >= hard ? "var(--bad-fill)" : context.total >= warning ? "var(--warn-fill)" : "var(--blue)";
  chart.append(stroke(1, 118, "#dfe5ee", 7), stroke(1, 96, "#e9edf4", 14), stroke(Math.max(context.total / scale, .004), 118, color, 7));
  for (const [name, value] of [["Warning", warning], ["Confirm", confirm]]) {
    const tick = svg("path", { d: "M" + at(value / scale, 109) + "L" + at(value / scale, 127), stroke: "var(--ink)", "stroke-width": 3 });
    tick.append(svg("title", {}, name + " at " + number(value)));
    chart.append(tick);
  }
  chart.append(svg("text", { x: 150, y: 148, "font-size": 40, "font-weight": 700 }, number(context.total)),
    svg("text", { x: 150, y: 172, "font-size": 16 }, "tokens"));
  body.replaceChildren(chart, facts([["Warning at", number(warning)], ["Confirm at", number(confirm)], ["Hard limit", number(hard)]]));
}

const ZONES = [
  ["dynamic_input", "Dynamic input", "Prompt, git diff, output", "var(--dynamic)", "#b79bf7", "#6d40d6"],
  ["state_layer", "State layer", "Memory and file list", "var(--state)", "#6cc7da", "#0a7890"],
  ["static_block", "Static block", "Rules and architecture", "var(--static)", "#7386f0", "#1a2ca3"]
];

// The prompt as three slabs. Slab height follows its share of the tokens, with a minimum so none disappears.
function renderStack({ context, checks }) {
  const body = byId("stack-body");
  if (!context) {
    body.replaceChildren(hint("No context to show. Run relay init, then relay doctor."));
    return;
  }
  const bad = (id) => checks.some((c) => c.id === id && c.status !== "ok");
  const notes = {
    dynamic_input: bad("git_delta") ? "Check the git diff" : null,
    state_layer: context.changed_zones.includes("state_layer") ? "Changed since start" : bad("semantic_state") ? "Check saved memory" : null,
    static_block: context.changed_zones.includes("static_block") ? "Changed since start" : null
  };
  const W = 130, H = 62, GAP = 62, ROOM = 210, MIN = 14;
  const total = Math.max(context.total, 1);
  const height = (id) => MIN + (ROOM - 3 * MIN) * context.zones[id] / total;
  const chart = svg("svg", { viewBox: "0 0 520 " + (2 * H + 2 * GAP + ROOM + 50), role: "img",
    "aria-label": ZONES.map((z) => z[1] + " " + number(context.zones[z[0]]) + " tokens" + (notes[z[0]] ? ", " + notes[z[0]] : "")).join("; ") });
  const slabs = [];
  let top = 20;
  for (const [id, name, what, color, light, dark] of ZONES) {
    const tall = height(id), cx = 150, y = top;
    const slab = svg("g", {});
    const face = (d, fill) => slab.append(svg("path", { d, fill, stroke: "#fff", "stroke-width": 1.5, "stroke-linejoin": "round" }));
    face("M" + (cx - W) + " " + (y + H) + "l" + W + " " + H + "v" + tall + "l-" + W + " -" + H + "z", color);
    face("M" + (cx + W) + " " + (y + H) + "l-" + W + " " + H + "v" + tall + "l" + W + " -" + H + "z", dark);
    face("M" + cx + " " + y + "l" + W + " " + H + "l-" + W + " " + H + "l-" + W + " -" + H + "z", light);
    slab.append(svg("title", {}, name + ": " + number(context.zones[id]) + " tokens"));
    // Labels sit beside the right-hand corner of each slab.
    const mid = y + H + tall / 2;
    const label = svg("g", {});
    label.append(svg("path", { d: "M" + (cx + W + 4) + " " + mid + "h26", stroke: "#8d97b3", "stroke-width": 1.5 }),
      svg("text", { x: 318, y: mid - 14, "font-size": 22, "font-weight": 700 }, name),
      svg("text", { x: 318, y: mid + 11, "font-size": 20 }, number(context.zones[id]) + " tokens"),
      svg("text", { x: 318, y: mid + 33, "font-size": 17, class: "soft" }, what));
    if (notes[id]) {
      // On the front face, where the slab above cannot cover it.
      const spot = { cx: cx - W / 2, cy: y + H * 1.5 + tall / 2 };
      label.append(svg("circle", { ...spot, r: 20, fill: "#fff", opacity: .55 }), svg("circle", { ...spot, r: 12, fill: "#fff" }),
        svg("circle", { ...spot, r: 7, fill: "var(--bad-fill)" }),
        svg("circle", { cx: 325, cy: mid + 51, r: 5, fill: "var(--bad-fill)" }),
        svg("text", { x: 336, y: mid + 57, "font-size": 17, "font-weight": 700 }, notes[id]));
    }
    slabs.unshift(slab);
    slabs.push(label);
    top += tall + GAP;
  }
  // Lower slabs are drawn first so upper ones overlap them.
  chart.append(...slabs);
  body.replaceChildren(chart);
}

function renderStable(state) {
  const [title, note] = {
    unchanged: ["Stable part unchanged", "Same as the call before, so it can be reused"],
    changed: ["⚠ Stable part changed", "The model had to read it again"],
    first_call: ["First call of the session", "Nothing to compare yet"]
  }[state] || ["Stable part", "Run relay ask to compare"];
  byId("stable").dataset.state = state || "";
  byId("stable-title").textContent = title;
  byId("stable-note").textContent = note;
}

function renderSavings({ savings, price }) {
  const body = byId("savings-body");
  const words = el("div");
  const pill = el("div", undefined, "pill");
  if (!savings) {
    words.append(el("h2", "No savings measured yet"), el("p", "Run relay ask with --measure to see how many tokens your model reused."));
    body.replaceChildren(words);
    return;
  }
  words.append(el("h2", number(savings.reused_tokens) + " tokens reused"));
  if (savings.cost) {
    const saved = savings.cost.saved;
    words.append(el("p", (saved < 0 ? "-$" : "$") + Math.abs(saved).toFixed(4) + " saved, estimated at $" + price + " per million tokens (cached at ${CACHED_PERCENT}%)"));
  } else {
    words.append(el("p", "Input your model did not have to read again"));
  }
  pill.append(number(savings.calls), el("small", savings.calls === 1 ? "measured call" : "measured calls"));
  body.replaceChildren(words, el("span", "measured", "tag"), pill);
}

function renderChecks(checks) {
  const list = byId("checks");
  if (list.children.length === 0) {
    for (const [id, [name, path]] of Object.entries(CHECKS)) {
      const item = el("li");
      const button = el("button");
      const node = el("span", undefined, "node");
      node.append(icon(path));
      button.type = "button";
      button.dataset.check = id;
      button.append(node, el("span", name));
      button.addEventListener("click", () => select({ kind: "check", id }));
      item.append(button);
      list.append(item);
    }
  }
  for (const button of list.querySelectorAll("button")) {
    const check = checks.find((c) => c.id === button.dataset.check);
    const status = check ? check.status : "unknown";
    button.dataset.status = status;
    button.title = check ? check.summary : "Not checked";
    button.setAttribute("aria-label", CHECKS[button.dataset.check][0] + " check: " + (check ? CHECK_STATUS[status] : "not checked"));
    const node = button.querySelector(".node");
    const old = node.querySelector(".badge");
    if (old) old.remove();
    if (status === "warning" || status === "error") node.append(el("span", "!", "badge"));
  }
}

function renderActivity(rows) {
  const list = byId("rows");
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.entry : undefined;
  const { scrollTop, scrollHeight } = list;
  byId("activity-empty").hidden = rows.length > 0;
  list.replaceChildren(...rows.map((row) => {
    const item = el("li");
    const button = el("button", undefined, "row");
    button.type = "button";
    button.dataset.entry = row.id;
    button.append(el("span", clock(row.ts)), el("span", TYPES[row.type] || row.type, "type"), el("span", (row.failed ? "✗ " : "") + row.result, "result"), el("span", "›"));
    button.addEventListener("click", () => select({ kind: "entry", id: row.id }));
    item.append(button);
    return item;
  }));
  // New lines arrive on top; hold the reader's place if they have scrolled down.
  if (scrollTop > 0) list.scrollTop = scrollTop + list.scrollHeight - scrollHeight;
  if (focused) {
    const again = [...list.querySelectorAll("button")].find((b) => b.dataset.entry === focused);
    if (again) again.focus({ preventScroll: true });
  }
  markSelected();
}

const sourceButton = (target) => target && [...document.querySelectorAll("[data-entry], [data-check]")]
  .find((b) => (target.kind === "entry" ? b.dataset.entry : b.dataset.check) === target.id);

function markSelected() {
  const chosen = sourceButton(selected);
  for (const button of document.querySelectorAll("[data-entry], [data-check]")) button.setAttribute("aria-pressed", String(button === chosen));
}

// The live view and the details share the side panel. Choosing the same line again closes it.
function select(target) {
  const same = selected && target && selected.kind === target.kind && selected.id === target.id;
  const previous = selected;
  selected = same ? null : target;
  byId("stack").hidden = Boolean(selected);
  byId("detail").hidden = !selected;
  delete drawn.detail;
  renderSelected();
  markSelected();
  if (selected) byId("detail-body").scrollTop = 0;
  else {
    const source = sourceButton(previous);
    if (source) source.focus({ preventScroll: true });
  }
}

function renderSelected() {
  if (!selected || !latest) return;
  if (selected.kind === "check") {
    const check = latest.checks.find((c) => c.id === selected.id);
    draw("detail", { selected, check }, () => {
      const [name, path] = CHECKS[selected.id];
      showDetail(name + " check", path, check ? check.summary : "Relay could not run this check.",
        [{ title: "Result", rows: [{ label: "Status", value: check ? CHECK_STATUS[check.status] : "Not checked" }] }]);
    });
    return;
  }
  const row = latest.activity.find((r) => r.id === selected.id);
  // An entry that has left the list stays open as last seen.
  if (!row) return;
  draw("detail", row, () => showDetail(TYPES[row.type] || row.type, "M6 4h12v16H6zM9 9h6M9 13h6",
    (row.failed ? "✗ " : "") + new Date(row.ts).toLocaleString(), row.details));
}

function showDetail(title, path, result, groups) {
  byId("detail-icon").setAttribute("d", path);
  byId("detail-title").textContent = title;
  byId("detail-result").textContent = result;
  byId("detail-body").replaceChildren(...groups.map((group) => {
    const box = el("section", undefined, "group");
    const heading = el("h3", group.title);
    if (group.basis) heading.append(el("span", group.basis, "tag"));
    box.append(heading, facts(group.rows.map((r) => [r.label, r.value])));
    return box;
  }));
}

byId("close").addEventListener("click", () => select(null));
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && selected) select(null); });

async function poll() {
  try {
    const response = await fetch("/api/data", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("status " + response.status);
    const data = await response.json();
    latest = data;
    document.body.classList.remove("stale");
    setStatus(data.status.level, data.status.reason);
    draw("checks", data.checks, renderChecks);
    draw("cache", data.cache, renderCache);
    draw("speed", data.speed, renderSpeed);
    draw("size", data.context ? data.context.recent : [], renderSize);
    draw("gauge", data.context, renderGauge);
    draw("stack", { context: data.context, checks: data.checks }, renderStack);
    draw("stable", data.cache.stable_part, renderStable);
    draw("savings", { savings: data.savings, price: data.price_per_million }, renderSavings);
    draw("activity", data.activity, renderActivity);
    renderSelected();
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

const icon = (path: string): string => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;

function metric(id: string, title: string, basis: string, path: string): string {
  return `<section id="${id}" class="card metric" aria-labelledby="${id}-title">
<div class="head">${icon(path)}<h2 id="${id}-title">${title}</h2><span class="tag">${basis}</span></div><div id="${id}-body"></div></section>`;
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
<nav id="rail" aria-label="Health checks">
<div id="logo">${icon("M12 3v9h9M3 17h4l2-4 3 8 3-6 1 2h5")}</div>
<ul id="checks"></ul>
</nav>
<header id="status" role="status">
<svg id="mark" class="icon" viewBox="0 0 24 24" aria-hidden="true"><path id="mark-path" d=""/></svg>
<div><h1 id="level">Loading</h1><p id="reason"></p></div>
<p id="updated" aria-live="off"></p>
</header>
<div id="left">
${metric("cache", "Cache reuse", "measured", "M4 12a8 8 0 0114-5l2 2M20 4v5h-5M20 12a8 8 0 01-14 5l-2-2M4 20v-5h5")}
${metric("speed", "Speed", "measured", "M13 3L5 14h6l-1 7 8-11h-6z")}
${metric("size", "Prompt size", "estimated", "M4 6h16M4 12h11M4 18h7")}
<div id="middle">
<section id="gauge" class="card" aria-labelledby="gauge-title"><div class="head"><h2 id="gauge-title">Context now</h2><span class="tag">estimated</span></div><div id="gauge-body"></div></section>
<section id="log" class="card" aria-labelledby="log-title"><div class="head"><h2 id="log-title">Activity</h2><span class="sub">Select a line for details</span></div>
<p id="activity-empty" class="hint" hidden>No activity yet. Run relay session start, then relay ask.</p>
<ul id="rows"></ul></section>
</div>
<section id="savings" aria-label="Savings"><div id="savings-body"></div></section>
</div>
<aside id="side" class="card" aria-label="Prompt layers and details">
<div id="stack"><div class="head"><h2>Your next prompt</h2><span class="tag">estimated</span></div>
<div id="stack-body"></div>
<div id="stable">${icon("M7 11V8a5 5 0 0110 0v3M5 11h14v9H5z")}<div><h2 id="stable-title"></h2><p id="stable-note" class="sub"></p></div></div></div>
<div id="detail" role="region" aria-labelledby="detail-title" aria-live="polite" hidden>
<div class="head"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path id="detail-icon" d=""/></svg><h2 id="detail-title"></h2>
<button id="close" type="button" aria-label="Close details">${icon("M6 6l12 12M18 6L6 18")}</button></div>
<p id="detail-result" class="sub"></p><div id="detail-body" tabindex="0" aria-label="Details"></div></div>
</aside>
</main>
<script>${DASHBOARD_SCRIPT}</script>
</body>
</html>
`;
