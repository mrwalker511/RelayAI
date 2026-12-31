// The page is a TypeScript module because the npm package ships only .js and .d.ts files.
// Values from the server are written with textContent, never as HTML.

import { DEFAULT_CACHED_PRICE_RATIO } from "@relay-cache/core";

// Sizes are in rem and the root size follows the window, so the page keeps its
// proportions on any wide screen. 1rem is 16px at 1920x1080.
const DASHBOARD_STYLE = `
:root {
  color-scheme: light;
  --ink: #101b4b; --ink-2: #56607f; --line: #e3e8f1; --blue: #2740d9;
  --static: #2740d9; --state: #0e9bb8; --dynamic: #8a5cf0;
  --good: #0c7a43; --warn: #9a5b00; --bad: #c4242b;
  --shadow: 0 .4rem 2rem rgba(38, 56, 110, .07);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
[hidden] { display: none !important; }
html { font-size: clamp(9px, min(calc(100vw / 120), calc(100vh / 67.5)), 32px); }
html, body { height: 100%; }
body { color: var(--ink); font: 1.35rem/1.4 "DM Sans", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
  background: linear-gradient(150deg, #f4f6f9, #e4e9f0); }
button { font: inherit; color: inherit; background: none; border: 0; text-align: left; cursor: pointer; }
:focus-visible { outline: .2rem solid var(--blue); outline-offset: .2rem; }
main { height: 100%; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
body.open main { grid-template-columns: minmax(0, 1fr) 36rem; }
#page { display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto; gap: 2.2rem; padding: 2.8rem 3.4rem 1.8rem; min-height: 0; }
h2 { font-size: 1.35rem; font-weight: 600; color: var(--ink-2); }
.sub { color: var(--ink-2); }
.card { background: #fff; border-radius: 1.8rem; box-shadow: var(--shadow); min-width: 0; }
.icon { width: 1.9rem; height: 1.9rem; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.action { display: inline-flex; align-items: center; gap: .7rem; padding: .65rem 1.4rem; border-radius: 9rem; background: #fff; box-shadow: var(--shadow); font-weight: 600; white-space: nowrap; }
.action:hover { color: var(--blue); }
.primary { background: var(--blue); color: #fff; }
.primary:hover { background: #1b2fb0; color: #fff; }
code { font: 1.2rem ui-monospace, Consolas, monospace; }

#status { display: flex; align-items: center; gap: 1.6rem; min-height: 6.4rem; }
#mark { width: 5.2rem; height: 5.2rem; padding: 1.1rem; border-radius: 50%; color: #fff; background: var(--ink-2); stroke-width: 2.8; }
#status[data-level="healthy"] #mark { background: var(--good); }
#status[data-level="warning"] #mark { background: var(--warn); border-radius: 1.4rem; }
#status[data-level="problem"] #mark, #status[data-level="disconnected"] #mark { background: var(--bad); border-radius: .5rem; }
#words { min-width: 0; margin-right: auto; }
h1 { font-size: 2.3rem; line-height: 1.25; font-weight: 700; letter-spacing: -.015em; }
#advice { font-size: 1.45rem; color: var(--ink-2); }
#fix { display: flex; }
#actions { display: flex; align-items: center; gap: 1rem; flex: none; }

#metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 2.2rem; }
.metric { padding: 1.8rem 2.2rem; min-height: 16.4rem; }
.metric > div { display: contents; }
.value { display: flex; align-items: center; gap: 1.8rem; height: 7rem; }
.value b { font-size: 4.6rem; line-height: 1.1; font-weight: 700; letter-spacing: -.03em; white-space: nowrap; }
.value svg { flex: 1; min-width: 0; height: 4.8rem; overflow: visible; }
.line { fill: none; stroke: var(--blue); stroke-width: 2.5; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.metric p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.metric .hint { white-space: normal; margin-top: .8rem; font-size: 1.5rem; }
.flag { white-space: nowrap; }
#context .value { height: 5.6rem; }
#context .value .sub { white-space: nowrap; }
.track { position: relative; height: 1rem; margin: .4rem 0 .8rem; border-radius: 9rem; background: #e9edf4; }
.fill { display: flex; gap: .15rem; height: 100%; border-radius: 9rem; overflow: hidden; }
.fill span { height: 100%; min-width: .35rem; }
.tick { position: absolute; top: -.35rem; bottom: -.35rem; width: .2rem; background: var(--ink); }
.legend { display: flex; flex-wrap: wrap; gap: 0 1.6rem; }
.key { white-space: nowrap; }
.key::before { content: ""; display: inline-block; width: .9rem; height: .9rem; border-radius: 50%; margin-right: .5rem; background: var(--c); }

#log { display: flex; flex-direction: column; min-height: 0; padding: 1.4rem 1.2rem .6rem; }
.cols { display: grid; grid-template-columns: 9.8rem 12rem minmax(0, 1fr) 9rem 8rem 8rem; gap: 1.2rem; align-items: center; width: 100%; padding: .8rem 1rem; }
#columns { color: var(--ink-2); font-size: 1.15rem; padding-bottom: .5rem; }
.cols > :nth-child(n + 4) { text-align: right; font-variant-numeric: tabular-nums; }
.cols > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#rows { overflow-y: auto; min-height: 0; list-style: none; }
#rows li { border-top: .1rem solid var(--line); }
#rows .session { position: sticky; top: 0; z-index: 1; display: flex; gap: 1.4rem; align-items: baseline; padding: 1.1rem 1rem .7rem; background: #fff; }
.session b { font-size: 1.4rem; }
.row { border-radius: .9rem; }
.row:hover { background: #f1f4fb; }
.row:focus-visible { outline-offset: -.2rem; }
.row > :first-child { color: var(--ink-2); font-variant-numeric: tabular-nums; }
.row > :nth-child(2) { font-weight: 600; }
.row.failed > :nth-child(3) { color: var(--bad); font-weight: 600; }
.row[aria-pressed="true"] { background: #e6ebfc; box-shadow: inset .4rem 0 var(--blue); }
#activity-empty { padding: 1rem; font-size: 1.5rem; }
footer { display: flex; justify-content: space-between; gap: 2rem; color: var(--ink-2); }

#detail { display: flex; flex-direction: column; min-height: 0; background: #fff; box-shadow: var(--shadow); padding: 2.8rem 2.4rem 1.6rem; }
#detail header { display: flex; align-items: flex-start; gap: 1rem; }
#detail header > div { margin-right: auto; min-width: 0; }
#detail-title { font-size: 1.9rem; line-height: 1.25; font-weight: 700; color: var(--ink); }
#close { width: 3.4rem; height: 3.4rem; border-radius: 50%; background: #eef1f7; display: grid; place-items: center; flex: none; }
#copy-detail, #copy-status { min-width: 16.6rem; justify-content: center; }
body.open .metric p { white-space: normal; }
body.open .cols { grid-template-columns: 9.8rem 8.4rem minmax(0, 1fr) 8.4rem 5.4rem 6.4rem; gap: 1rem; }
body.open .row > :nth-child(3) { white-space: normal; }
#updated { white-space: nowrap; }
#detail .primary { box-shadow: none; }
#detail-body { overflow-y: auto; min-height: 0; }
.group { padding: 1.2rem 0; border-top: .1rem solid var(--line); }
.group h3 { font-size: 1.35rem; margin-bottom: .4rem; }
.group h3 small { font-size: 1.15rem; font-weight: 400; color: var(--ink-2); margin-left: .6rem; }
.facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .35rem 1.6rem; }
.facts dt { color: var(--ink-2); }
.facts dd { text-align: right; font-weight: 600; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.facts .long { grid-column: 1 / -1; text-align: left; font-weight: 400; }
.facts .hash { font: 1.05rem/1.4 ui-monospace, Consolas, monospace; }
.text { padding: 1.2rem 0; border-top: .1rem solid var(--line); }
.text summary { font-weight: 600; cursor: pointer; }
.text summary small { font-size: 1.15rem; font-weight: 400; color: var(--ink-2); margin-left: .6rem; }
.text pre { margin-top: .8rem; padding: 1rem 1.2rem; max-height: 34rem; overflow: auto; border-radius: .9rem; background: #f4f6fa; white-space: pre-wrap; overflow-wrap: anywhere; font: 1.2rem/1.5 ui-monospace, Consolas, monospace; }
.text .prose { font: inherit; }
#copies { display: flex; flex-wrap: wrap; gap: .8rem; margin: 1.4rem 0; }
#copies .action { padding: .65rem 1rem; }
#copies #copy-detail { min-width: 15.6rem; }
#copy-text { background: #eef1f7; box-shadow: none; }
.group .action { background: #eef1f7; box-shadow: none; margin-top: .7rem; }

body.stale #metrics, body.stale #log, body.stale footer, body.stale #detail { opacity: .45; }
@media (max-width: 1000px) {
  html { font-size: 11px; } html, body, main { height: auto; }
  main, body.open main, #metrics { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; }
  #page { padding: 1.6rem; grid-template-rows: none; } #status, footer { flex-wrap: wrap; } .metric { min-height: 0; }
  #detail { position: fixed; inset: 0; z-index: 1; }
  .cols, body.open .cols { grid-template-columns: 9.8rem minmax(0, 1fr) 7rem; gap: .2rem 1rem; }
  .cols > :nth-child(3) { grid-column: 1 / -1; grid-row: 2; } .cols > :nth-child(4), .cols > :nth-child(5) { display: none; } #columns { display: none; }
}
@media (forced-colors: active) { .card, .action, .row[aria-pressed="true"] { border: .2rem solid; } .fill span { forced-color-adjust: none; } }
`;

const CACHED_PERCENT = Math.round(DEFAULT_CACHED_PRICE_RATIO * 100);

export const DASHBOARD_SCRIPT = `
"use strict";
const POLL_MS = 2000;
const MARKS = {
  healthy: "M5 13l4 4L19 7",
  warning: "M12 5v9M12 18.500v.01",
  problem: "M6 6l12 12M18 6L6 18",
  disconnected: "M4 4l16 16M9 7l2-2a5 5 0 017 7l-2 2M15 17l-2 2a5 5 0 01-7-7l2-2"
};
const LEVEL_NAMES = { healthy: "Healthy", warning: "Warning", problem: "Problem", disconnected: "Disconnected" };
const CHECKS = { config: "Config", token_budget: "Token budget", git_delta: "Git", session: "Session", prefix: "Stable part", semantic_state: "Saved memory" };
const CHECK_STATUS = { ok: "OK", warning: "Needs attention", error: "Problem" };
const TYPES = {
  ask: "Prompt", mcp_call: "Agent call", usage: "Usage added", gc_run: "Cleanup", session_start: "Session", session_end: "Session",
  claude: "Claude Code", codex: "Codex", anomaly: "Call burst", budget_warning: "Large prompt", budget_blocked: "Blocked"
};
const byId = (id) => document.getElementById(id);
const SVG = byId("mark").namespaceURI;
const number = (n) => n.toLocaleString("en-US");
const percent = (share) => Math.floor(share * 100) + "%";
const duration = (ms) => ms < 1000 ? Math.round(ms) + " ms" : ms < 60000 ? (ms / 1000).toFixed(1) + " s" : Math.floor(ms / 60000) + "m " + Math.floor(ms / 1000) % 60 + "s";
const SOURCES = { relay: "Relay session", claude: "Claude Code session", codex: "Codex session" };
const when = (ts) => {
  const date = new Date(ts);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : date.toLocaleDateString() + ", " + time;
};
const clock = (ts) => new Date(ts).toLocaleTimeString();
const plural = (n, word) => number(n) + " " + word + (n === 1 ? "" : "s");
let lastUpdate = null;
let latest = null;
let selected = null;
let shown = null;
let callText = null;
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

async function copy(text, button) {
  let copied = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el("textarea", text);
    document.body.append(area);
    area.select();
    copied = document.execCommand("copy");
    area.remove();
    button.focus();
  }
  const label = button.querySelector("[data-label]");
  if (!label.dataset.original) label.dataset.original = label.textContent;
  label.textContent = copied ? "Copied" : "Copy failed";
  setTimeout(() => { label.textContent = label.dataset.original; }, 1600);
}

function copyButton(command) {
  const button = el("button", undefined, "action");
  button.type = "button";
  button.title = "Copy this command";
  const label = el("code", command);
  label.dataset.label = "";
  button.append(byId("copy-status").querySelector("svg").cloneNode(true), label);
  button.addEventListener("click", () => copy(command, button));
  return button;
}

// Plain text a person can paste into Claude Code without explaining anything else.
function report(title, groups) {
  const lines = ["Relay dashboard report: " + title, ""];
  for (const group of groups) {
    lines.push("## " + group.title + (group.basis ? " (" + group.basis + ")" : ""));
    for (const row of group.rows) lines.push("- " + row.label + ": " + row.value);
    lines.push("");
  }
  return lines.join("\\n");
}

function statusGroups() {
  const { status, checks, context } = latest;
  const rows = [["Level", LEVEL_NAMES[status.level]], ["Reason", status.reason], ["Suggested fix", status.advice], ["Command", status.command]];
  const groups = [
    { title: "Status", rows: rows.filter((r) => r[1]).map(([label, value]) => ({ label, value })) },
    { title: "Health checks", rows: checks.map((c) => ({ label: CHECKS[c.id], value: CHECK_STATUS[c.status] + ". " + c.summary })) }
  ];
  if (context) {
    groups.push({ title: "Context", basis: "estimated", rows: [
      { label: "Total tokens", value: number(context.total) },
      { label: "Static block, state layer, dynamic input", value: [context.zones.static_block, context.zones.state_layer, context.zones.dynamic_input].map(number).join(", ") },
      { label: "Limits (warning, confirm, hard)", value: [context.limits.warning, context.limits.confirm, context.limits.hard].map(number).join(", ") }] });
  }
  return groups.filter((g) => g.rows.length > 0);
}

function copyProblem(button) {
  const groups = statusGroups();
  const failed = latest.activity.find((row) => row.failed);
  if (failed) {
    groups.push({ title: "Latest failure", rows: [{ label: "Time", value: failed.ts }, { label: "Type", value: TYPES[failed.type] || failed.type }, { label: "Result", value: failed.result }] },
      ...failed.details);
  }
  copy(report(latest.status.reason, groups), button);
}

function renderStatus(status) {
  byId("status").dataset.level = status.level;
  byId("mark-path").setAttribute("d", MARKS[status.level]);
  byId("mark").setAttribute("aria-label", LEVEL_NAMES[status.level]);
  byId("reason").textContent = status.reason;
  byId("advice").textContent = status.advice || "";
  byId("fix").replaceChildren(...(status.command ? [copyButton(status.command)] : []));
  byId("copy-status").hidden = status.level !== "warning" && status.level !== "problem";
}

function renderChecks(checks) {
  const wrong = checks.filter((c) => c.status !== "ok").length;
  byId("checks").hidden = checks.length === 0;
  byId("checks-label").textContent = wrong === 0 ? plural(checks.length, "check") + " passed" : wrong + " of " + checks.length + " checks need attention";
}

// points: [{ value, label, failed }], oldest first.
function trend(points, name, high) {
  if (points.length < 2) return [];
  const top = high || Math.max(...points.map((p) => p.value), 1);
  const x = (i) => 4 + i * 292 / (points.length - 1);
  const y = (v) => 44 - v / top * 40;
  const chart = svg("svg", { viewBox: "0 0 300 48", preserveAspectRatio: "none", role: "img",
    "aria-label": name + ", oldest first: " + points.map((p) => p.label).join(", ") });
  chart.append(svg("path", { class: "line", d: points.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p.value).toFixed(1)).join("") }));
  const step = 292 / (points.length - 1);
  points.forEach((point, i) => {
    if (point.failed) {
      // A tiny round stroke stays a circle when the chart is stretched.
      const dot = svg("path", { class: "line", d: "M" + x(i) + " " + y(point.value) + "h.01" });
      dot.style.strokeWidth = ".8rem";
      dot.style.stroke = "var(--bad)";
      chart.append(dot);
    }
    const hit = svg("rect", { x: x(i) - step / 2, y: 0, width: step, height: 48, fill: "transparent" });
    hit.append(svg("title", {}, point.label));
    chart.append(hit);
  });
  return [chart];
}

function metric(id, value, chart, lines) {
  const row = el("div", undefined, "value");
  row.append(el("b", value), ...chart);
  byId(id + "-body").replaceChildren(row, ...lines.map((line) => {
    const node = el("p", line, "sub");
    node.title = line;
    return node;
  }));
}

function renderSpeed(speed) {
  if (!speed) return byId("speed-body").replaceChildren(hint("No timed calls yet. Run relay ask with --provider."));
  const calls = speed.recent;
  // A call that failed fast is not a fast call, so failures only mark the line.
  const answered = calls.filter((c) => !c.failed);
  if (answered.length === 0) return byId("speed-body").replaceChildren(hint("No successful timed calls yet."));
  const last = answered[answered.length - 1];
  const before = answered[answered.length - 2];
  const middle = answered.map((c) => c.ms).sort((a, b) => a - b)[Math.floor(answered.length / 2)];
  const change = before ? last.ms - before.ms : 0;
  metric("speed", duration(last.ms),
    trend(calls.map((c) => ({ value: c.ms, failed: c.failed, label: clock(c.ts) + ": " + duration(c.ms) + (c.failed ? " (failed)" : "") })), "Call durations"),
    [!before ? "Last successful call" : change === 0 ? "Same as before" : duration(Math.abs(change)) + (change > 0 ? " slower" : " faster") + " than before",
      answered.length > 1 ? "Typically " + duration(middle) : "Measured"]);
}

function renderCache(cache) {
  const m = cache.measured;
  const stable = {
    unchanged: "Stable part unchanged",
    changed: "Stable part changed" + (cache.changed_parts ? ": " + cache.changed_parts : ""),
    first_call: "First call of the session"
  }[cache.stable_part];
  if (!m) return byId("cache-body").replaceChildren(hint("Not measured yet. Run relay ask with --measure."), ...(stable ? [el("p", stable, "sub")] : []));
  metric("cache", percent(m.last_call_share),
    trend(m.recent.map((r) => ({ value: r.share, label: clock(r.ts) + ": " + percent(r.share) + " reused" })), "Share of input reused", 1),
    [percent(m.overall_share) + " across " + plural(m.calls, "measured call"), stable || ""]);
}

function renderContext(context) {
  const body = byId("context-body");
  if (!context) return body.replaceChildren(hint("Nothing to show yet. Run relay init."));
  const { warning, confirm, hard } = context.limits;
  const scale = Math.max(hard, context.total);
  const value = el("div", undefined, "value");
  value.append(el("b", number(context.total)), el("span", "of " + number(hard), "sub"));
  const track = el("div", undefined, "track");
  const fill = el("div", undefined, "fill");
  const legend = el("div", undefined, "legend sub");
  for (const [name, tokens, color] of [["Static", context.zones.static_block, "var(--static)"], ["State", context.zones.state_layer, "var(--state)"], ["Dynamic", context.zones.dynamic_input, "var(--dynamic)"]]) {
    const part = el("span");
    part.style.width = tokens / scale * 100 + "%";
    part.style.background = color;
    part.title = name + ": " + number(tokens) + " tokens";
    fill.append(part);
    const key = el("span", name + " " + number(tokens), "key");
    key.style.setProperty("--c", color);
    legend.append(key);
  }
  track.append(fill);
  for (const [name, limit] of [["Warning", warning], ["Confirm", confirm]]) {
    const tick = el("span", undefined, "tick");
    tick.style.left = limit / scale * 100 + "%";
    tick.title = name + " at " + number(limit);
    track.append(tick);
  }
  body.replaceChildren(value, track, legend, el("p", "Estimated. Warns at " + number(warning) + ", asks at " + number(confirm), "sub"));
}

function renderSavings({ savings, price }) {
  let line = "";
  if (savings) {
    line = number(savings.reused_tokens) + " tokens reused over " + plural(savings.calls, "measured call");
    if (savings.cost) {
      const saved = savings.cost.saved;
      line += ". About " + (saved < 0 ? "-$" : "$") + Math.abs(saved).toFixed(4) + " saved, estimated at $" + price + " per million tokens (cached at ${CACHED_PERCENT}%).";
    }
  }
  byId("savings").textContent = line;
}

function sessionHeader(session) {
  const item = el("li", undefined, "session");
  const facts = [session.calls > 0 ? plural(session.calls, "call") : "No calls yet"];
  if (session.failed > 0) facts.push(session.failed + " failed");
  if (session.input_tokens !== null) facts.push(number(session.input_tokens) + " input tokens, " + percent(session.reused_share) + " reused");
  item.append(el("b", session.source === "none" ? "Outside a session" : SOURCES[session.source] + " from " + when(session.started)), el("span", facts.join(" · "), "sub"));
  return item;
}

function renderActivity({ activity: rows, sessions }) {
  const list = byId("rows");
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.entry : undefined;
  const { scrollTop, scrollHeight } = list;
  byId("activity-empty").hidden = rows.length > 0;
  byId("columns").hidden = rows.length === 0;
  list.replaceChildren(...rows.flatMap((row, i) => {
    const item = el("li");
    const button = el("button", undefined, "row cols" + (row.failed ? " failed" : ""));
    button.type = "button";
    button.dataset.entry = row.id;
    const cells = [clock(row.ts), TYPES[row.type] || row.type, row.failed ? "✗ " + row.result : row.preview || row.result,
      row.input ? (row.input.measured ? "" : "~") + number(row.input.tokens) : "",
      row.reused_share === null ? "" : percent(row.reused_share), row.duration_ms === null ? "" : duration(row.duration_ms)];
    button.append(...cells.map((cell) => el("span", cell)));
    button.children[2].title = cells[2];
    button.addEventListener("click", () => select({ kind: "entry", id: row.id }));
    item.append(button);
    const starts = i === 0 || rows[i - 1].session !== row.session;
    return starts ? [sessionHeader(sessions.find((s) => s.key === row.session)), item] : [item];
  }));
  // New lines arrive on top; hold the reader's place if they have scrolled down.
  if (scrollTop > 0) list.scrollTop = scrollTop + list.scrollHeight - scrollHeight;
  if (focused) {
    const again = entryButton(focused);
    if (again) again.focus({ preventScroll: true });
  }
  markSelected();
}

const entryButton = (id) => [...byId("rows").querySelectorAll("button")].find((b) => b.dataset.entry === id);

function markSelected() {
  const chosen = selected && selected.kind === "entry" ? selected.id : null;
  for (const button of byId("rows").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.entry === chosen));
  byId("checks").setAttribute("aria-expanded", String(Boolean(selected && selected.kind === "checks")));
}

// Choosing the open line again closes the panel.
function select(target) {
  const same = selected && target && selected.kind === target.kind && selected.id === target.id;
  const previous = selected;
  selected = same ? null : target;
  byId("detail").hidden = !selected;
  document.body.classList.toggle("open", Boolean(selected));
  delete drawn.detail;
  callText = null;
  renderSelected();
  markSelected();
  if (selected) byId("detail-body").scrollTop = 0;
  else if (previous) {
    const source = previous.kind === "checks" ? byId("checks") : entryButton(previous.id);
    if (source) source.focus({ preventScroll: true });
  }
}

function renderSelected() {
  if (!selected || !latest) return;
  if (selected.kind === "checks") {
    draw("detail", { checks: latest.checks, context: latest.context }, () => showDetail("Health checks", "", latest.checks.map((c) => ({
      title: CHECKS[c.id], basis: CHECK_STATUS[c.status], command: c.command,
      rows: [{ label: "", value: c.summary + (c.advice ? " " + c.advice : "") }]
    })), () => report("health checks", statusGroups())));
    return;
  }
  const row = latest.activity.find((r) => r.id === selected.id);
  // An entry that has left the list stays open as last seen.
  if (!row) return;
  if (row.text_id && !callText) loadText(row.text_id);
  draw("detail", { row, callText, recording: latest.recording_enabled }, () => {
    const title = (TYPES[row.type] || row.type) + (row.failed ? " failed" : "");
    showDetail(title, new Date(row.ts).toLocaleString(), row.details,
      () => report(title + ", " + row.ts, row.details), textSections(row));
  });
}

async function loadText(id) {
  const mine = callText = { state: "loading", parts: [] };
  try {
    const response = await fetch("/api/text?id=" + encodeURIComponent(id), { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (response.ok) mine.parts = (await response.json()).parts;
    mine.state = response.ok ? "ready" : "gone";
  } catch {
    mine.state = "gone";
  }
  if (callText === mine) renderSelected();
}

const cutNote = (part) => number(part.chars) + " characters" + (part.text.length < part.chars ? ", first " + number(part.text.length) + " kept" : "");

// The question and answer are open; the long parts wait for a click.
function textSections(row) {
  if (!row.text_id) {
    if (row.type !== "ask" && row.type !== "budget_blocked") return [];
    return [el("p", latest.recording_enabled
      ? "No text was kept for this call."
      : "The text of this call was not kept. To keep future ones, set recording.enabled to true in .relay/config.json.", "group sub")];
  }
  if (!callText || callText.state === "loading") return [el("p", "Loading the text", "group sub")];
  if (callText.state === "gone") return [el("p", "The text of this call is no longer available.", "group sub")];
  return callText.parts.map((part) => {
    const box = el("details", undefined, "text");
    box.open = part.title === "Question" || part.title === "Answer";
    const heading = el("summary", part.title);
    heading.append(el("small", cutNote(part)));
    const body = el("pre", part.text);
    body.tabIndex = 0;
    if (box.open) body.className = "prose";
    box.append(heading, body);
    return box;
  });
}

function showDetail(title, when, groups, text, sections = []) {
  shown = text;
  byId("copy-text").hidden = !callText || callText.parts.length === 0;
  byId("detail-title").textContent = title;
  byId("detail-when").textContent = when;
  byId("detail-body").replaceChildren(...sections, ...groups.map((group) => {
    const box = el("section", undefined, "group");
    const heading = el("h3", group.title);
    if (group.basis) heading.append(el("small", group.basis));
    const list = el("dl", undefined, "facts");
    for (const { label, value } of group.rows) {
      const hash = /^[0-9a-f]{30,}$/.test(value);
      const long = hash || value.length > 34;
      const term = el("dt", label);
      if (long) term.style.gridColumn = "1 / -1";
      if (!label) term.hidden = true;
      list.append(term, el("dd", value, (long || !label ? "long" : "") + (hash ? " hash" : "")));
    }
    box.append(heading, list);
    if (group.command) box.append(copyButton(group.command));
    return box;
  }));
}

byId("close").addEventListener("click", () => select(null));
byId("checks").addEventListener("click", () => select({ kind: "checks", id: "checks" }));
byId("copy-status").addEventListener("click", (event) => copyProblem(event.currentTarget));
byId("copy-detail").addEventListener("click", (event) => copy(shown(), event.currentTarget));
byId("copy-text").addEventListener("click", (event) => copy(
  shown() + callText.parts.map((part) => "\\n## " + part.title + " (" + cutNote(part) + ")\\n\\n" + part.text + "\\n").join(""), event.currentTarget));
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && selected) select(null); });

async function poll() {
  try {
    const response = await fetch("/api/data", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("status " + response.status);
    const data = await response.json();
    latest = data;
    document.body.classList.remove("stale");
    draw("status", data.status, renderStatus);
    draw("checks", data.checks, renderChecks);
    draw("speed", data.speed, renderSpeed);
    draw("cache", data.cache, renderCache);
    draw("context", data.context, renderContext);
    draw("savings", { savings: data.savings, price: data.price_per_million }, renderSavings);
    draw("activity", { activity: data.activity, sessions: data.sessions }, renderActivity);
    renderSelected();
    lastUpdate = new Date();
    byId("updated").textContent = "Updated " + lastUpdate.toLocaleTimeString();
  } catch (error) {
    document.body.classList.add("stale");
    draw("status", { level: "disconnected", reason: "Disconnected from relay dashboard.",
      advice: (lastUpdate ? "Last update at " + lastUpdate.toLocaleTimeString() + ". " : "") + "Start it again in your terminal.", command: "relay dashboard" }, renderStatus);
    byId("updated").textContent = "";
  }
  setTimeout(poll, POLL_MS);
}
poll();
`;

const COPY_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9h11v11H9zM5 15H4V4h11v1"/></svg>`;

const metric = (id: string, title: string): string =>
  `<section id="${id}" class="card metric" aria-labelledby="${id}-title"><h2 id="${id}-title">${title}</h2><div id="${id}-body"></div></section>`;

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
<div id="page">
<header id="status">
<svg id="mark" class="icon" viewBox="0 0 24 24" role="img" aria-label="Loading"><path id="mark-path" d=""/></svg>
<div id="words" role="status"><h1 id="reason">Loading</h1><p id="advice"></p></div>
<div id="actions"><span id="fix"></span>
<button id="copy-status" type="button" class="action primary" hidden>${COPY_ICON}<span data-label>Copy for Claude</span></button>
<button id="checks" type="button" class="action" aria-expanded="false" hidden><span id="checks-label"></span></button></div>
</header>
<div id="metrics">
${metric("speed", "Speed")}
${metric("cache", "Cache reuse")}
${metric("context", "Context")}
</div>
<section id="log" class="card" aria-label="Activity">
<div id="columns" class="cols" hidden><span>Time</span><span>Activity</span><span>Result</span><span>Input tokens</span><span>Reused</span><span>Took</span></div>
<p id="activity-empty" hidden>No activity yet. Run relay session start, then relay ask.</p>
<ul id="rows"></ul>
</section>
<footer><span id="savings"></span><span id="updated"></span></footer>
</div>
<aside id="detail" aria-labelledby="detail-title" hidden>
<header><div><h2 id="detail-title"></h2><p id="detail-when" class="sub"></p></div>
<button id="close" type="button" aria-label="Close details"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></header>
<div id="copies"><button id="copy-detail" type="button" class="action primary">${COPY_ICON}<span data-label>Copy for Claude</span></button>
<button id="copy-text" type="button" class="action" hidden>${COPY_ICON}<span data-label>Copy with text</span></button></div>
<div id="detail-body" tabindex="0" role="region" aria-label="Details"></div>
</aside>
</main>
<script>${DASHBOARD_SCRIPT}</script>
</body>
</html>
`;
