#!/usr/bin/env node
// The Factory pages' p95 harness (NM-3480). It drives a headless Chrome that
// BB's browser automation runs on the machine serving BB, loads the BB web app
// from that server, and times each page from the click or the navigation to
// the frame that paints its content. Every sample carries the head it ran
// against: the plugin checkout's commit and the bundle hash BB served, read
// before and after each batch, and the bundle the page itself loaded.
//
//   node perf/harness.mjs --config <file> --out <file.json> [--start-load 13] [--load-wait 60] [--max-minutes 100] [--samples 20]
//     [--phases nav,live] [--live-seconds 100] [--max-docs 6] [--max-load 15]
//     [--label text] [--resume]
//
// Every batch reads the serving machine's load1 before and after. Over
// --max-load it waits before a batch, and drops a batch that ends over it.
//   node perf/harness.mjs --report <file.json> [<file.json>]
//   node perf/harness.mjs --compare <before.json> <after.json>
//
// The config names the browser session and the machine it runs on
// (browserMachine, default machine), the machine serving BB (machine: its load
// and the plugin checkout's head are read there), the BB web app's origin as
// the browser reaches it, the path's name for the notes (mini),
// and the two runs. It stays out of the repository: it holds addresses that
// belong to one environment.
//
// Read-only: the harness clicks pages, tabs, the agent picker and BB's Home,
// and goes back. It never types, never sends, never presses Refresh, and
// never opens a thread.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);
const PLUGIN = "factory-views";

const TARGETS = {
  // Floors: the same session's cost of a frame with no work behind it, on each
  // page, and of BB's own navigation to Home (which unmounts the plugin).
  "floor.frame.runs": null,
  "floor.frame.run": null,
  "floor.home": null,
  "runs.firstOpen": 300,
  "runs.return": 100,
  "runs.filter": 100,
  "runs.live": 50,
  "runs.quiet": null,
  "dashboard.firstOpen": null,
  "dashboard.return": null,
};
for (const name of ["coordinator", "forecast"]) {
  Object.assign(TARGETS, {
    [`${name}.firstOpen`]: 300,
    [`${name}.returnBack`]: 100,
    [`${name}.returnFromList`]: 100,
    [`${name}.agent`]: 100,
    [`${name}.tab`]: 100,
    [`${name}.live`]: 50,
    [`${name}.quiet`]: null,
    [`${name}.cold`]: null,
  });
}

// Which path a run measured, named by the config's "path". The clock: it starts
// in the page at the click (or history.back()) and stops in the task after the
// next animation frame that follows the content's DOM, the frame that paints it.
const PATH_NOTES = {
  mini: {
    measured: "Headless Chrome on the Mac mini that serves BB, through BB's browser automation, loading the BB web app from that server's loopback address at 1440x900.",
    leavesOut: [
      "The relay hop between Peter's MacBook Pro and the mini (peter.getbb.app): its round trip and bandwidth add to every RPC and to the change signal. The harness prints each call's server and transfer times so that hop can be added per call.",
      "A display's frame rate: headless Chrome on macOS throttles its frames (7 to 15 a second on an idle page, a blank one included, on the mini and on a MacBook Pro alike), so its paint time carries a frame wait a display does not have. The harness also records the content's DOM time and its frame's main-thread rendering, which do not depend on that.",
      "The MacBook Pro's CPU: script, style and layout run on the mini, which also serves BB and runs agents.",
      "A desktop window: this is the web app in Chrome, not BB's desktop shell.",
      "BB's own app boot before the first click: first opens start from a loaded app.",
    ],
  },
};

function args(argv) {
  const out = { samples: 20, phases: "nav,live", liveSeconds: 100, label: "", maxDocs: 6, maxLoad: 15, loadWaitSeconds: 300 };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === "--config") out.config = value;
    else if (key === "--out") out.out = value;
    else if (key === "--samples") out.samples = Number(value);
    else if (key === "--phases") out.phases = value;
    else if (key === "--live-seconds") out.liveSeconds = Number(value);
    else if (key === "--label") out.label = value;
    else if (key === "--max-load") out.maxLoad = Number(value);
    else if (key === "--start-load") out.startLoad = Number(value);
    else if (key === "--load-wait") out.loadWaitSeconds = Number(value);
    else if (key === "--max-minutes") out.maxMinutes = Number(value);
    else if (key === "--max-docs") out.maxDocs = Number(value);
    else if (key === "--resume") {
      out.resume = true;
      continue;
    }
    else if (key === "--report") {
      out.report = argv.slice(index + 1);
      break;
    } else if (key === "--compare") {
      out.compare = argv.slice(index + 1);
      break;
    } else throw new Error(`unknown argument ${key}`);
    index += 1;
  }
  return out;
}

async function bb(argv, { attempts = 6 } = {}) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const { stdout } = await run("bb", argv, { maxBuffer: 64 * 1024 * 1024 });
      return stdout;
    } catch (error) {
      last = error;
      const text = `${error.stdout ?? ""}${error.stderr ?? ""}`;
      // BB's server or the automation plugin restarting: wait and retry.
      if (!/server_unreachable|did not respond|unknown command|ECONNRESET|ECONNREFUSED|socket hang up|plugin_unavailable|session busy|offline|no tunnel|http_50[234]|HTTP 50[234]/i.test(text)) throw new Error(`bb ${argv[0]} ${argv[1]} failed: ${text.slice(0, 600)}`);
      await new Promise((resolve) => setTimeout(resolve, 5000 * (attempt + 1)));
    }
  }
  throw last;
}

async function readRemote(config, path) {
  const file = JSON.parse(await bb(["file", "read", path, "--host", config.machine, "--json"]));
  return String(file.content);
}

/** The head on the serving machine: the checkout's commit and the bundle BB serves. */
async function head(config) {
  let commit = (await readRemote(config, `${config.checkout}/.git/HEAD`)).trim();
  if (commit.startsWith("ref: ")) {
    const ref = commit.slice(5);
    try {
      commit = (await readRemote(config, `${config.checkout}/.git/${ref}`)).trim();
    } catch {
      const packed = await readRemote(config, `${config.checkout}/.git/packed-refs`);
      commit = packed.split("\n").find((line) => line.endsWith(` ${ref}`))?.split(" ")[0] ?? "unknown";
    }
  }
  const plugins = JSON.parse(await bb(["plugin", "list", "--json"]));
  const plugin = (Array.isArray(plugins) ? plugins : (plugins.plugins ?? [])).find((entry) => entry.id === PLUGIN);
  return { commit, bundle: plugin?.app?.bundle?.hash ?? null, status: plugin?.status ?? null };
}

/** The serving machine's one-minute load average, from a single sysctl. */
async function load1(config) {
  const text = await bb(["terminal", "run", "--machine", config.machine, "--timeout", "30s", "--title", "perf load check", "--", "sysctl", "-n", "vm.loadavg"]);
  const value = Number(/\{\s*([\d.]+)/.exec(text)?.[1]);
  if (!Number.isFinite(value)) throw new Error(`no load average in ${text.slice(0, 200)}`);
  return value;
}

async function rpc(method, input) {
  const file = `/tmp/fv-harness-${process.pid}.json`;
  writeFileSync(file, JSON.stringify(input));
  const answer = JSON.parse(await bb(["plugin", "rpc", "call", PLUGIN, method, "--input-file", file, "--json"]));
  return answer.result ?? answer;
}

/** Titles from the server, so the harness finds rows and options by what the page shows. */
async function resolveRuns(config) {
  const runs = {};
  for (const [name, entry] of Object.entries(config.runs)) {
    const detail = await rpc("run_detail", { rootId: entry.rootId });
    const agent = detail.agents.find((row) => row.threadId === entry.agent);
    if (agent === undefined) throw new Error(`${entry.agent} is not in ${entry.rootId}'s current span`);
    runs[name] = { rootId: entry.rootId, title: detail.summary.title, agentId: entry.agent, agentTitle: agent.title };
  }
  return runs;
}

// ---------------------------------------------------------------------------
// In the page. Installed before BB's own scripts in every document, so it sees
// the realtime socket, the RPC fetches and every long frame from the start.
function pageInit() {
  if (window.__fv) return;
  const now = () => performance.now();
  const cap = (list, size) => {
    if (list.length > size) list.splice(0, list.length - size);
  };
  const P = (window.__fv = { sig: [], lo: [], rpc: [], parses: [], windows: [], mut: { last: 0 }, exported: 0, renderTimes: [] });

  // Renders of the timeline, from React's DevTools hook (installed before BB
  // boots, so it works on any build of the plugin). After each commit, the
  // component that holds [data-timeline=scroll] rendered in it when either of
  // its two fibers carries a hook list not seen before: a render builds a new
  // list, a bailout copies the old one.
  const seenHooks = new WeakSet();
  const timelineCommit = () => {
    const element = document.querySelector("[data-timeline=scroll]");
    if (element === null) return;
    const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
    let fiber = key === undefined ? null : element[key];
    while (fiber && typeof fiber.type !== "function") fiber = fiber.return;
    if (!fiber) return;
    let rendered = false;
    for (const candidate of [fiber, fiber.alternate]) {
      const hooks = candidate?.memoizedState;
      if (hooks !== null && typeof hooks === "object" && !seenHooks.has(hooks)) {
        seenHooks.add(hooks);
        rendered = true;
      }
    }
    if (rendered) {
      P.renderTimes.push(now());
      cap(P.renderTimes, 2000);
    }
  };
  if (window.__REACT_DEVTOOLS_GLOBAL_HOOK__ === undefined) {
    let renderer = 0;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject(internals) {
        renderer += 1;
        this.renderers.set(renderer, internals);
        return renderer;
      },
      onScheduleFiberRoot() {},
      onCommitFiberRoot() {
        try {
          timelineCommit();
        } catch {}
      },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      checkDCE() {},
    };
    P.hook = "installed";
  } else P.hook = "already present";
  const rendersIn = (from, to) => P.renderTimes.filter((t) => t >= from && t <= to).length;

  // The change signal: BB's realtime frames for this plugin's channel.
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (!this.__fv) {
      this.__fv = true;
      this.addEventListener("message", (event) => {
        if (typeof event.data === "string" && event.data.includes("factory-changed") && event.data.includes("factory-views")) P.onSignal(event.timeStamp > 0 ? event.timeStamp : now(), event.data);
      });
    }
    return send.call(this, data);
  };

  // Long animation frames: anything over 50 ms, with the scripts that ran in it.
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        P.lo.push({
          s: entry.startTime,
          d: entry.duration,
          b: entry.blockingDuration,
          r: entry.renderStart,
          sl: entry.styleAndLayoutStart,
          sc: entry.scripts.slice(0, 6).map((script) => ({
            u: String(script.sourceURL || "").replace(location.origin, "").slice(-64),
            f: String(script.sourceFunctionName || "").slice(0, 40),
            i: String(script.invoker || "").slice(0, 64),
            d: Math.round(script.duration),
            l: Math.round(script.forcedStyleAndLayoutDuration || 0),
          })),
        });
      }
      cap(P.lo, 800);
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}

  // The plugin's RPC calls: start, headers, body read (and parse, for json()).
  const fetch0 = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url;
    if (typeof url !== "string" || !url.includes("/plugins/factory-views/rpc/")) return fetch0.apply(this, arguments);
    const rec = { m: url.split("/rpc/")[1].split(/[?#]/)[0], url, t0: now(), body: init && typeof init.body === "string" ? init.body.slice(0, 200) : null };
    P.rpc.push(rec);
    cap(P.rpc, 500);
    return fetch0.apply(this, arguments).then(
      (response) => {
        rec.th = now();
        rec.st = response.status;
        for (const kind of ["json", "text", "arrayBuffer"]) {
          const read = response[kind];
          response[kind] = function () {
            rec.bs = now();
            rec.bk = kind;
            return read.call(this).then((value) => {
              rec.be = now();
              return value;
            });
          };
        }
        return response;
      },
      (error) => {
        rec.err = String(error);
        rec.be = now();
        throw error;
      },
    );
  };
  const parse0 = JSON.parse;
  JSON.parse = function (text) {
    if (typeof text !== "string" || text.length < 20000) return parse0.apply(this, arguments);
    const start = now();
    try {
      return parse0.apply(this, arguments);
    } finally {
      P.parses.push({ t: start, d: now() - start, n: text.length });
      cap(P.parses, 200);
    }
  };

  P.marks = {};
  // When BB mounts the plugin's panel: once per document (mount), and each time it appears again (navAt).
  let navPresent = false;
  const watch = new MutationObserver(() => {
    P.mut.last = now();
    const present = document.querySelector('nav[aria-label="Factory"]') !== null;
    if (present && !navPresent) P.marks.navAt = now();
    navPresent = present;
    if (P.marks.mount === undefined && present) P.marks.mount = now();
  });
  const startWatch = () => watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  if (document.documentElement) startWatch();
  else document.addEventListener("readystatechange", startWatch, { once: true });

  const q = (selector, root = document) => root.querySelector(selector);
  const qa = (selector, root = document) => [...root.querySelectorAll(selector)];
  const factoryNav = () => q('nav[aria-label="Factory"]');
  const current = () => factoryNav()?.querySelector('[aria-current="page"]')?.textContent ?? null;
  const visible = (element) => element !== null && element.getClientRects().length > 0;

  P.scrolls = () => {
    const out = {};
    const timeline = q("[data-timeline=scroll]");
    if (timeline) out.timeline = Math.round(timeline.scrollTop);
    const conversation = q("[data-conversation=summary] > div");
    if (conversation) out.conversation = Math.round(conversation.scrollTop);
    const page = factoryNav()?.nextElementSibling;
    if (page) out.page = Math.round(page.scrollTop);
    return out;
  };

  // What the reader sees: in each scrolling area, the first item at or below
  // the top of its view, and where it sits on screen. A jump is that item
  // moving on screen while nobody scrolled; scrollTop alone misses content
  // that moves under an unchanged scrollTop.
  const SCROLLERS = {
    timeline: { area: () => q("[data-timeline=scroll]"), items: "[data-block]", id: (element) => element.getAttribute("data-block") },
    conversation: { area: () => q("[data-conversation=summary] > div"), items: "[data-row]", id: null },
    page: { area: () => factoryNav()?.nextElementSibling ?? null, items: "ul > li", id: null },
  };
  P.anchors = () => {
    const out = {};
    for (const [name, scroller] of Object.entries(SCROLLERS)) {
      const area = scroller.area();
      if (area === null || area.scrollHeight <= area.clientHeight) continue;
      const top = area.getBoundingClientRect().top;
      let best = null;
      for (const element of area.querySelectorAll(scroller.items)) {
        const at = element.getBoundingClientRect().top - top;
        if (at >= 0 && (best === null || at < best.at)) best = { element, at };
      }
      if (best !== null) out[name] = { element: best.element, id: scroller.id?.(best.element) ?? null, at: best.at, area };
    }
    return out;
  };
  P.anchorMoves = (before) => {
    const out = {};
    for (const [name, anchor] of Object.entries(before)) {
      const area = SCROLLERS[name].area();
      if (area === null) continue;
      const element = anchor.element.isConnected ? anchor.element : anchor.id !== null ? area.querySelector(`[data-block="${anchor.id}"]`) : null;
      if (element === null) {
        out[name] = null;
        continue;
      }
      out[name] = Math.round(element.getBoundingClientRect().top - area.getBoundingClientRect().top - anchor.at);
    }
    return out;
  };

  // What "painted" means for each page: its content, not its spinner.
  P.conditions = {
    // The Runs list, or its Coordinators tab (kept from the last visit), drawn.
    runs: () =>
      current() === "Runs" &&
      (qa("ul > li", factoryNav().nextElementSibling).length >= 10 ||
        (qa('[role=tab][aria-selected="true"]').some((tab) => tab.textContent.startsWith("Coordinators")) && qa("ul > li", factoryNav().nextElementSibling).length >= 1)),
    run: ({ title, threadId }) => {
      const heading = q("h1", factoryNav()?.nextElementSibling ?? document.createElement("div"));
      if (heading === null || heading.textContent !== title) return false;
      if (q("[data-timeline=scroll] [data-block]") === null) return false;
      const pane = q("[data-conversation=summary]");
      return pane !== null && q(`[data-target="${threadId}"]`, pane) !== null && q("[data-row]", pane) !== null;
    },
    tab: ({ name }) => {
      const selected = qa('[role=tab][aria-selected="true"]').filter(visible);
      if (!selected.some((tab) => tab.textContent.startsWith(name))) return false;
      if (name === "Timeline") return q("[data-timeline=scroll] [data-block]") !== null;
      if (name === "Agents") return qa("ul > li > button").some((button) => button.textContent.includes("last active"));
      return true;
    },
    filter: ({ label, pressed }) => qa("button[aria-pressed]").some((chip) => chip.textContent.startsWith(label) && chip.getAttribute("aria-pressed") === String(pressed)),
    dashboard: () => current() === "Dashboard" && qa("[role=tab]").some((tab) => tab.textContent === "Productivity"),
    away: () => factoryNav() === null,
  };

  // What starts each measurement: the element a person clicks, or Back.
  P.triggers = {
    rail: ({ label }) => qa(`[aria-label="${label}"]`).find(visible) ?? null,
    nav: ({ label }) => qa("button", factoryNav() ?? document.createElement("div")).find((button) => button.textContent === label) ?? null,
    row: ({ title }) =>
      qa("ul > li button", factoryNav()?.nextElementSibling ?? document.createElement("div")).find((button) => button.querySelector("span span")?.textContent === title) ?? null,
    tab: ({ name }) => qa("[role=tab]").filter(visible).find((tab) => tab.textContent.startsWith(name)) ?? null,
    filter: ({ label }) => qa("button[aria-pressed]").find((chip) => chip.textContent.startsWith(label)) ?? null,
    home: () => qa('[aria-label="Home"]').find(visible) ?? null,
  };

  /** The floor on this page: a change with no work behind it (an invisible outline) to the frame that paints it, timed like content. */
  P.frameFloor = async () => {
    const start = now();
    document.body.style.outline = document.body.style.outline === "" ? "1px solid transparent" : "";
    const paint = await P.paintAfter();
    return { ms: Math.round((paint - start) * 10) / 10, startAt: start, calls: [], renders: 0 };
  };

  /** After a sample settles (no call in flight, the DOM quiet): its timeline renders and calls since the trigger, the reconcile included. */
  P.settled = (from) => ({ rendersSettled: rendersIn(from, now()), callsSettled: P.rpc.filter((rec) => rec.t0 >= from - 1).length, settledAt: Math.round(now() - from) });

  // Resolves after the next frame's rendering. P.lastRaf is when that frame's
  // rendering began (its animation-frame callbacks run before style, layout and
  // paint), so paint minus lastRaf is the frame's main-thread rendering work, and
  // lastRaf minus the content time is the wait for a frame, which headless Chrome
  // on macOS throttles (to 7 to 15 frames a second, even on a blank page).
  P.paintAfter = () =>
    new Promise((resolve) =>
      requestAnimationFrame(() => {
        P.lastRaf = now();
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve(now());
        channel.port2.postMessage(0);
      }),
    );

  /** Resolves at the paint after `condition` first holds, with the first mutation and the first spinner on the way. */
  P.until = (condition, timeoutMs) =>
    new Promise((resolve) => {
      let done = false;
      let first = null;
      let spinner = null;
      const finish = (ok) => {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        if (!ok) return resolve({ ok: false, first, spinner });
        const met = now();
        P.paintAfter().then((paint) => resolve({ ok: true, met, raf: P.lastRaf, paint, first, spinner }));
      };
      const check = (records) => {
        if (records !== undefined) {
          if (first === null) first = now();
          if (spinner === null)
            for (const record of records)
              for (const node of record.addedNodes)
                if (node.nodeType === 1 && /^Reading (the run|runs|the dashboard)/.test(node.textContent ?? "")) spinner = now();
        }
        try {
          if (condition()) finish(true);
        } catch {}
      };
      const observer = new MutationObserver(check);
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      const timer = setTimeout(() => finish(false), timeoutMs);
      check();
    });

  const bodyBytes = (rec) => {
    const entry = performance.getEntriesByName(new URL(rec.url, location.href).href).find((item) => Math.abs(item.startTime - rec.t0) < 50);
    return entry === undefined ? {} : { bytes: entry.decodedBodySize, transfer: entry.transferSize, ttfb: Math.round(entry.responseStart - entry.requestStart), download: Math.round(entry.responseEnd - entry.responseStart) };
  };
  const callsIn = (from, to) =>
    P.rpc
      .filter((rec) => rec.t0 >= from - 1 && rec.t0 <= to)
      .map((rec) => ({
        m: rec.m,
        at: Math.round(rec.t0 - from),
        headers: rec.th === undefined ? null : Math.round(rec.th - from),
        readStart: rec.bs === undefined ? null : Math.round(rec.bs - from),
        readEnd: rec.be === undefined ? null : Math.round(rec.be - from),
        body: rec.body,
        ...bodyBytes(rec),
      }));
  const framesIn = (from, to) => P.lo.filter((frame) => frame.s + frame.d >= from && frame.s <= to);
  // A frame blocks input when a task in it runs over 50 ms; blockingDuration is
  // that excess (plus the frame's rendering), so a blocked frame held the main
  // thread for 50 ms more than it. 0 when nothing ran over 50 ms.
  const blockedMs = (frame) => (frame.b > 0 ? frame.b + 50 : 0);
  const frameSummary = (frames, from) => ({
    n: frames.length,
    max: Math.round(Math.max(0, ...frames.map((frame) => frame.d))),
    blocked: Math.round(Math.max(0, ...frames.map(blockedMs))),
    blocking: Math.round(frames.reduce((sum, frame) => sum + frame.b, 0)),
    detail: frames.slice(0, 8).map((frame) => ({ at: Math.round(frame.s - from), d: Math.round(frame.d), b: Math.round(frame.b), render: Math.round(frame.r - frame.s), scripts: frame.sc })),
  });

  /** One measured action: find the trigger, start the clock, trigger, wait for the paint. */
  P.act = async (spec) => {
    const timeoutMs = spec.timeoutMs ?? 15000;
    const condition = () => P.conditions[spec.until.kind](spec.until);
    if (condition()) return { error: "already painted before the trigger" };
    let start;
    let waiting;
    if (spec.trigger.kind === "back") {
      start = now();
      waiting = P.until(condition, timeoutMs);
      history.back();
    } else {
      const element = P.triggers[spec.trigger.kind](spec.trigger);
      if (element === null) return { error: `no ${spec.trigger.kind} trigger ${JSON.stringify(spec.trigger)}` };
      start = now();
      waiting = P.until(condition, timeoutMs);
      element.click();
    }
    const result = await waiting;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const end = result.ok ? result.paint : now();
    const rel = (value) => (value === null || value === undefined ? null : Math.round((value - start) * 10) / 10);
    return {
      ms: result.ok ? rel(result.paint) : null,
      met: rel(result.met),
      raf: rel(result.raf),
      mounted: P.marks.navAt !== undefined && P.marks.navAt >= start ? rel(P.marks.navAt) : null,
      first: rel(result.first),
      spinner: rel(result.spinner),
      timeout: !result.ok,
      startAt: start,
      renders: rendersIn(start, end),
      calls: callsIn(start, end),
      parses: P.parses.filter((parse) => parse.t >= start && parse.t <= end).map((parse) => ({ at: rel(parse.t), d: Math.round(parse.d), n: parse.n })),
      frames: frameSummary(framesIn(start, end), start),
      signals: P.sig.filter((t) => t >= start - 2000 && t <= end).length,
    };
  };

  /** A document opened at the page: from navigation start (0) to its content's paint, with BB's boot and the plugin's mount on the way. */
  P.cold = async (until) => {
    const result = await P.until(() => P.conditions[until.kind](until), 30000);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const end = result.ok ? result.paint : now();
    const nav = performance.getEntriesByType("navigation")[0];
    const bundle = performance.getEntriesByType("resource").filter((entry) => /plugin-app-assets\/[^/]+\/app\.js/.test(entry.name));
    const r = (value) => (value === null || value === undefined ? null : Math.round(value));
    return {
      ms: result.ok ? r(result.paint) : null,
      met: r(result.met),
      raf: r(result.raf),
      timeout: !result.ok,
      html: r(nav?.responseEnd),
      domContentLoaded: r(nav?.domContentLoadedEventEnd),
      pluginBundles: bundle.length,
      pluginBundlesEnd: r(Math.max(0, ...bundle.map((entry) => entry.responseEnd))),
      mount: r(P.marks.mount),
      renders: rendersIn(0, end),
      calls: callsIn(0, end),
      parses: P.parses.filter((parse) => parse.t <= end).map((parse) => ({ at: r(parse.t), d: Math.round(parse.d), n: parse.n })),
      frames: frameSummary(framesIn(0, end), 0),
      signals: P.sig.filter((t) => t <= end).length,
    };
  };

  /** The page settles: no RPC in flight, and no DOM change for `quietMs`. */
  P.idle = async ({ quietMs = 400, maxMs = 5000 } = {}) => {
    const start = now();
    while (now() - start < maxMs) {
      const busy = P.rpc.some((rec) => rec.be === undefined && now() - rec.t0 < 10000);
      if (!busy && now() - P.mut.last >= quietMs) return Math.round(now() - start);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };

  P.clicks = {
    open: ({ label }) => {
      const element = qa(`[aria-label="${label}"]`).find(visible);
      if (!element) return false;
      element.click();
      return true;
    },
    option: ({ title }) => {
      const option = qa('[role=listbox][aria-label="Agents in this run"] [role=option]').find((item) => item.textContent.includes(title));
      return option ?? null;
    },
  };

  /** An agent switch: open the picker, then time the click on the agent from the option to the paint. */
  P.agent = async ({ runTitle, title, threadId, timeoutMs = 15000 }) => {
    const trigger = q('button[aria-label="Choose the agent to show"]');
    if (trigger === null) return { error: "no agent picker" };
    trigger.click();
    const deadline = now() + 3000;
    let option = null;
    while (option === null && now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      option = P.clicks.option({ title });
    }
    if (option === null) return { error: `no option ${title}` };
    await P.paintAfter();
    const condition = () => P.conditions.run({ title: runTitle, threadId });
    const start = now();
    const waiting = P.until(condition, timeoutMs);
    option.click();
    const result = await waiting;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const end = result.ok ? result.paint : now();
    const rel = (value) => (value === null || value === undefined ? null : Math.round((value - start) * 10) / 10);
    return {
      ms: result.ok ? rel(result.paint) : null,
      met: rel(result.met),
      raf: rel(result.raf),
      first: rel(result.first),
      timeout: !result.ok,
      startAt: start,
      renders: rendersIn(start, end),
      calls: callsIn(start, end),
      frames: frameSummary(framesIn(start, end), start),
      signals: P.sig.filter((t) => t >= start - 2000 && t <= end).length,
    };
  };

  // A live update: from the change signal to the frame after the refetch settles.
  P.onSignal = (t, data) => {
    P.sig.push(t);
    cap(P.sig, 400);
    const update = { t, version: (data.match(/"version":(\d+)/) || [])[1] ?? null, before: P.scrolls(), route: location.pathname, closed: false };
    const anchors = P.anchors();
    P.windows.push(update);
    cap(P.windows, 300);
    const started = now();
    const poll = () => {
      const calls = P.rpc.filter((rec) => rec.t0 >= t - 1 && rec.t0 <= t + 1500);
      const settled = calls.length > 0 && calls.every((rec) => rec.be !== undefined);
      if (!settled && now() - started < (calls.length > 0 ? 15000 : 1500)) return void setTimeout(poll, 50);
      const end = (calls.length > 0 ? Math.max(...calls.map((rec) => rec.be ?? now())) : t) + 500;
      setTimeout(() => {
        update.after = P.scrolls();
        update.moved = P.anchorMoves(anchors);
        update.calls = callsIn(t, end);
        update.renders = rendersIn(t, end);
        update.end = Math.round(end - t);
        setTimeout(() => {
          const frames = framesIn(t, end);
          update.frames = frameSummary(frames, t);
          const keys = new Set([...Object.keys(update.before), ...Object.keys(update.after)]);
          update.scrollTopChange = Math.max(0, ...[...keys].map((key) => Math.abs((update.after[key] ?? 0) - (update.before[key] ?? 0))));
          update.jump = Math.max(0, ...Object.values(update.moved).filter((value) => value !== null).map(Math.abs));
          update.closed = true;
        }, 300);
      }, Math.max(0, end - now()));
    };
    setTimeout(poll, 50);
  };

  // The control: windows of the same length with no signal within 3 s, so the
  // background (BB's own UI, this machine's load) shows beside the updates.
  P.quiet = [];
  P.startQuiet = () => {
    if (P.quietTimer) return;
    P.quietTimer = setInterval(() => {
      const t = now();
      if (P.sig.some((s) => Math.abs(s - t) < 3000) || P.rpc.some((rec) => rec.be === undefined)) return;
      const end = t + 800;
      setTimeout(() => {
        if (P.sig.some((s) => s >= t - 3000 && s <= end + 500)) return;
        setTimeout(() => {
          P.quiet.push({ t, route: location.pathname, frames: frameSummary(framesIn(t, end), t) });
          cap(P.quiet, 200);
        }, 300);
      }, 800);
    }, 2500);
  };
  P.takeQuiet = () => P.quiet.splice(0, P.quiet.length);

  P.takeWindows = () => {
    const ready = P.windows.filter((update) => update.closed && !update.taken);
    for (const update of ready) update.taken = true;
    return ready.map(({ taken, closed, ...rest }) => rest);
  };

  /** For a live run: scroll away from both ends so a jump would show. */
  P.scrollForLive = () => {
    const timeline = q("[data-timeline=scroll]");
    if (timeline) timeline.scrollTop = Math.max(200, Math.floor((timeline.scrollHeight - timeline.clientHeight) / 2));
    const conversation = q("[data-conversation=summary] > div");
    if (conversation) conversation.scrollTop = Math.max(0, conversation.scrollHeight - conversation.clientHeight - 300);
    const page = factoryNav()?.nextElementSibling;
    if (page && page.scrollHeight > page.clientHeight) page.scrollTop = 600;
    return P.scrolls();
  };

  P.bundleLoaded = (hash) => performance.getEntriesByType("resource").some((entry) => entry.name.includes(`/plugin-app-assets/${hash}/app.js`));
}

// ---------------------------------------------------------------------------
// Page scripts, one per batch. They run in BB's browser automation (Puppeteer
// style), at most 120 s each, so a combination's samples span many batches.
function pageScript(spec) {
  return `
const SPEC = ${JSON.stringify(spec)};
const INIT = ${JSON.stringify(`(${pageInit.toString()})()`)};
const p = await browser.getPage("perf");
await p.setViewport(SPEC.viewport);
const registered = await p.evaluateOnNewDocument(INIT);
const began = Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = { docs: [], live: null };
const ev = (fn, arg) => p.evaluate(fn, arg);
const act = (spec) => ev((spec) => window.__fv.act(spec), spec);
const idle = (quietMs = 400, maxMs = 5000) => ev((o) => window.__fv.idle(o), { quietMs, maxMs });
const until = (kind, extra = {}, timeoutMs = 20000) => ev((o) => window.__fv.until(() => window.__fv.conditions[o.kind](o), o.timeoutMs).then((r) => r.ok), { kind, ...extra, timeoutMs });
// Main-thread time does not depend on the compositor: Chrome's own counters,
// read before the action's call and after it returns (150 ms past the paint).
let cdp = null;
try {
  cdp = await p.createCDPSession();
  await cdp.send("Performance.enable");
} catch {
  cdp = null;
}
const counters = async () => {
  if (cdp === null) return null;
  try {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Object.fromEntries(metrics.map((metric) => [metric.name, metric.value]));
  } catch {
    return null;
  }
};
const timed = async (action) => {
  const a = await counters();
  const result = await action();
  const b = await counters();
  const ms = (name) => Math.round(((b[name] ?? 0) - (a[name] ?? 0)) * 1000);
  if (a !== null && b !== null && result !== null && typeof result === "object") result.main = { task: ms("TaskDuration"), script: ms("ScriptDuration"), layout: ms("LayoutDuration"), style: ms("RecalcStyleDuration") };
  return result;
};
async function fresh(path) {
  if (!p.url().startsWith(SPEC.base)) await p.goto(SPEC.base + "/", { waitUntil: "domcontentloaded" });
  // A first open is the first in this browser session: no plugin cache from before.
  await ev(() => {
    try { sessionStorage.clear(); } catch {}
    try { for (const key of Object.keys(localStorage)) if (/factory/i.test(key)) localStorage.removeItem(key); } catch {}
  });
  await p.goto("about:blank");
  await p.goto(SPEC.base + path, { waitUntil: "domcontentloaded" });
}
const left = () => SPEC.budgetMs - (Date.now() - began);
try {
  if (SPEC.kind === "live") {
    const here = await ev(() => location.pathname).catch(() => "");
    const reuse = await ev(() => !!window.__fv).catch(() => false);
    if (!reuse || here !== SPEC.path) {
      await fresh(SPEC.path);
      const ok = await until(SPEC.ready.kind, SPEC.ready);
      await idle(800, 8000);
      out.setup = { ok, scrolls: await ev(() => window.__fv.scrollForLive()) };
      await idle(800, 4000);
    }
    out.bundleLoaded = await ev((h) => window.__fv.bundleLoaded(h), SPEC.bundle);
    await ev(() => window.__fv.startQuiet());
    // The page stays open between batches; only what starts inside this
    // batch, between its two load and head checks, is this batch's.
    const startAt = await ev(() => {
      window.__fv.takeWindows();
      window.__fv.takeQuiet();
      return performance.now();
    });
    const stop = Date.now() + SPEC.liveMs;
    while (Date.now() < stop) await sleep(1000);
    await sleep(1500);
    out.live = (await ev(() => window.__fv.takeWindows())).filter((update) => update.t >= startAt);
    out.quiet = (await ev(() => window.__fv.takeQuiet())).filter((window) => window.t >= startAt);
    out.route = await ev(() => location.pathname);
  } else {
    while (left() > SPEC.docMs && out.docs.length < SPEC.maxDocs) {
      const doc = { kind: SPEC.kind, samples: [], notes: [] };
      out.docs.push(doc);
      const take = async (combo, result) => {
        await idle();
        if (result && result.startAt !== undefined) Object.assign(result, await ev((from) => window.__fv.settled(from), result.startAt));
        doc.samples.push({ combo, ...result });
        doc.notes.push(combo + ":" + (result.ms ?? result.error ?? "timeout") + "@" + (Date.now() - began));
      };
      const step = (spec) => timed(() => act(spec));
      // Two floor samples on the page in view: the frame a change with no work behind it waits for.
      const floors = async (combo) => { for (let i = 0; i < 2; i += 1) await take(combo, await timed(() => ev(() => window.__fv.frameFloor()))); };
      try {
      if (SPEC.kind === "runs") {
        await fresh("/");
        await until("away", {}, 20000);
        await ev(() => new Promise((resolve) => { const t = setInterval(() => { if (document.querySelector('[aria-label="Factory"]')) { clearInterval(t); resolve(); } }, 50); }));
        await idle(800, 8000);
        doc.bundleLoaded = await ev((h) => window.__fv.bundleLoaded(h), SPEC.bundle);
        doc.hook = await ev(() => window.__fv.hook);
        await take("runs.firstOpen", await step({ trigger: { kind: "rail", label: "Factory" }, until: { kind: "runs" } }));
        await floors("floor.frame.runs");
        await take("runs.filter", await step({ trigger: { kind: "filter", label: "Running" }, until: { kind: "filter", label: "Running", pressed: true } }));
        await take("runs.filter", await step({ trigger: { kind: "filter", label: "Running" }, until: { kind: "filter", label: "Running", pressed: false } }));
        await take("dashboard.firstOpen", await step({ trigger: { kind: "nav", label: "Dashboard" }, until: { kind: "dashboard" } }));
        await take("runs.return", await step({ trigger: { kind: "nav", label: "Runs" }, until: { kind: "runs" } }));
        await take("dashboard.return", await step({ trigger: { kind: "nav", label: "Dashboard" }, until: { kind: "dashboard" } }));
      } else {
        const run = SPEC.run;
        const name = SPEC.kind;
        const atRoot = { kind: "run", title: run.title, threadId: run.rootId };
        await fresh("/plugins/factory-views/factory");
        await until("runs");
        await idle(800, 8000);
        doc.bundleLoaded = await ev((h) => window.__fv.bundleLoaded(h), SPEC.bundle);
        doc.hook = await ev(() => window.__fv.hook);
        // A standing coordinator lists on its own tab: show it, untimed, before the timed click.
        if (!(await ev((title) => window.__fv.triggers.row({ title }) !== null, run.title))) {
          await ev(() => window.__fv.triggers.tab({ name: "Coordinators" })?.click());
          await ev((title) => window.__fv.until(() => window.__fv.triggers.row({ title }) !== null, 8000), run.title);
          await idle(400, 4000);
        }
        await take(name + ".firstOpen", await step({ trigger: { kind: "row", title: run.title }, until: atRoot }));
        await idle(600, 4000);
        await floors("floor.frame.run");
        await take(name + ".tab", await step({ trigger: { kind: "tab", name: "Agents" }, until: { kind: "tab", name: "Agents" } }));
        await take(name + ".tab", await step({ trigger: { kind: "tab", name: "Timeline" }, until: { kind: "tab", name: "Timeline" } }));
        await take(name + ".agent", await timed(() => ev((o) => window.__fv.agent(o), { runTitle: run.title, title: run.agentTitle, threadId: run.agentId })));
        await take(name + ".agent", await timed(() => ev((o) => window.__fv.agent(o), { runTitle: run.title, title: run.title, threadId: run.rootId })));
        // The navigation floor: the same click to a BB page with no plugin work (Home), to the frame after the plugin has gone.
        const home = await step({ trigger: { kind: "home" }, until: { kind: "away" } });
        if (typeof home.ms === "number") {
          await take("floor.home", home);
          await idle(600, 4000);
          await take(name + ".returnBack", await step({ trigger: { kind: "back" }, until: atRoot }));
        } else doc.notes.push("could not leave for Home: " + (home.error ?? "timeout"));
        await take("runs.return", await step({ trigger: { kind: "nav", label: "Runs" }, until: { kind: "runs" } }));
        await take(name + ".returnFromList", await step({ trigger: { kind: "row", title: run.title }, until: atRoot }));
        if (SPEC.cold) {
          await fresh("/plugins/factory-views/factory/runs/" + run.rootId);
          const cold = await ev((o) => window.__fv.cold(o), atRoot);
          doc.samples.push({ combo: name + ".cold", ...cold });
          doc.notes.push(name + ".cold:" + cold.ms + "@" + (Date.now() - began));
        }
      }
      } catch (error) {
        doc.notes.push("error@" + (Date.now() - began) + ": " + String(error).slice(0, 300));
        break;
      }
    }
  }
} finally {
  await p.removeScriptToEvaluateOnNewDocument(registered.identifier);
  if (cdp !== null) await cdp.detach().catch(() => {});
}
out.ms = Date.now() - began;
// Compact, and under the browser tool's 160,000-character answer: past that,
// the per-frame detail goes (the summaries keep each frame's numbers).
let answer = JSON.stringify(out);
if (answer.length > 150000) {
  const strip = (value) => {
    if (Array.isArray(value)) value.forEach(strip);
    else if (value !== null && typeof value === "object") {
      if (value.frames && typeof value.frames === "object" && "detail" in value.frames) delete value.frames.detail;
      Object.values(value).forEach(strip);
    }
  };
  strip(out);
  out.trimmed = true;
  answer = JSON.stringify(out);
}
return answer;
`;
}

async function batch(config, spec) {
  const text = await bb(["browser-automation", "run", config.session, "--script", pageScript(spec), "--timeout", "120s", "--json"]);
  const answer = JSON.parse(text);
  if (answer.ok === false) throw new Error(JSON.stringify(answer.error));
  return JSON.parse(answer.text);
}

// ---------------------------------------------------------------------------
function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

/** The floor a combination is read against: a frame with no work behind it, on the same page, in the same session. */
function floorOf(combo) {
  if (combo.startsWith("floor.") || /\.(live|quiet|cold)$/.test(combo)) return null;
  return combo.startsWith("runs.") || combo.startsWith("dashboard.") ? "floor.frame.runs" : "floor.frame.run";
}
// On a path whose frames are slow, a return or a switch is held to the cost above
// its floor: at most one 60 Hz frame. A return also paints with no round trip
// before it and renders the timeline once.
const ONE_FRAME_MS = 16.7;
const isReturn = (combo) => /\.(return|returnBack|returnFromList)$/.test(combo);
const isSwitch = (combo) => /\.(agent|tab|filter)$/.test(combo);
/**
 * Headless Chrome throttles frames, so its paint time is not a display's. What
 * carries over: the content's DOM (met), then its frame's main-thread rendering
 * (paint minus the frame's start), then at most one 60 Hz vsync on a real display.
 */
const displayEstimate = (sample) => {
  if (typeof sample.met !== "number") return undefined;
  const render = typeof sample.raf === "number" && typeof sample.ms === "number" ? Math.max(0, sample.ms - sample.raf) : 0;
  return sample.met + render + ONE_FRAME_MS;
};
const numbers = (list, pick) => list.map(pick).filter((value) => typeof value === "number" && Number.isFinite(value));
const most = (values) => (values.length === 0 ? null : Math.max(...values));
/**
 * The calls a sample waited on: those whose answer was read before its content
 * reached the DOM. A page painted from its cache starts its reconcile call at
 * mount too, but paints before that answer lands. A live row counts every call
 * in the update's window.
 */
const waitedOn = (combo, sample) => {
  const calls = sample.calls ?? [];
  if (combo.endsWith(".live")) return calls;
  const content = typeof sample.met === "number" ? sample.met : sample.ms;
  return calls.filter((call) => typeof content !== "number" || (typeof call.readEnd === "number" && call.readEnd <= content));
};

function summarize(samples) {
  const groups = new Map();
  for (const sample of samples) {
    if (!groups.has(sample.combo)) groups.set(sample.combo, []);
    groups.get(sample.combo).push(sample);
  }
  const rows = [];
  for (const [combo, list] of groups) {
    const values = list.map((sample) => (sample.ms === null ? Number.POSITIVE_INFINITY : sample.ms));
    const target = TARGETS[combo] ?? null;
    const p95 = percentile(values, 0.95);
    rows.push({
      combo,
      n: list.length,
      p50: percentile(values, 0.5),
      p95,
      max: Math.max(...values),
      target,
      under: target === null ? null : p95 < target,
      timeouts: list.filter((sample) => sample.ms === null).length,
      jumps: combo.endsWith(".live") ? list.filter((sample) => sample.jump >= 2).length : undefined,
      content50: percentile(numbers(list, (sample) => sample.met), 0.5),
      content95: percentile(numbers(list, (sample) => sample.met), 0.95),
      render95: percentile(numbers(list, (sample) => (typeof sample.raf === "number" && typeof sample.ms === "number" ? sample.ms - sample.raf : undefined)), 0.95),
      display50: percentile(numbers(list, displayEstimate), 0.5),
      display95: percentile(numbers(list, displayEstimate), 0.95),
      mounted50: percentile(numbers(list, (sample) => sample.mounted), 0.5),
      roundTrips: percentile(numbers(list, (sample) => waitedOn(combo, sample).length), 0.95),
      kb: percentile(numbers(list, (sample) => waitedOn(combo, sample).reduce((sum, call) => sum + (call.transfer || call.bytes || 0), 0) / 1024), 0.5),
      main: percentile(numbers(list, (sample) => sample.main?.task), 0.95),
      script: percentile(numbers(list, (sample) => sample.main?.script), 0.95),
      layout: percentile(numbers(list, (sample) => (sample.main ? sample.main.layout + sample.main.style : undefined)), 0.95),
      renders: percentile(numbers(list, (sample) => sample.renders), 0.5),
      rendersMax: most(numbers(list, (sample) => sample.renders)),
      rendersSettled: most(numbers(list, (sample) => sample.rendersSettled)),
      heads: [...new Set(list.map((sample) => `${sample.head.commit.slice(0, 7)}/${sample.head.bundle}`))],
      load1: list.some((sample) => sample.load1 !== undefined) ? [Math.min(...list.map((sample) => sample.load1)), Math.max(...list.map((sample) => sample.load1))] : null,
    });
  }
  for (const row of rows) row.displayUnder = row.target === null || row.combo.endsWith(".live") || row.display95 === null ? null : row.display95 < row.target;
  const byCombo = new Map(rows.map((row) => [row.combo, row]));
  for (const row of rows) {
    const floor = byCombo.get(floorOf(row.combo) ?? "");
    if (floor === undefined) {
      row.pathMet = row.combo.endsWith(".live") ? row.under && !row.jumps : null;
      continue;
    }
    row.floor = floor.combo;
    row.floorP50 = floor.p50;
    row.floorP95 = floor.p95;
    row.aboveP50 = row.p50 - floor.p50;
    row.aboveP95 = row.p95 - floor.p95;
    if (isReturn(row.combo)) row.pathMet = row.aboveP95 <= ONE_FRAME_MS && row.roundTrips === 0 && (row.rendersMax ?? 0) <= 1;
    else if (isSwitch(row.combo)) row.pathMet = row.aboveP95 <= ONE_FRAME_MS;
    else row.pathMet = null;
  }
  const order = Object.keys(TARGETS);
  return rows.sort((left, right) => order.indexOf(left.combo) - order.indexOf(right.combo));
}

const fmt = (value) => (value === null || value === undefined ? "-" : value === Number.POSITIVE_INFINITY ? "timeout" : String(Math.round(value)));

function printTable(rows, title) {
  console.log(`\n${title}`);
  console.log(["combination".padEnd(26), "n".padStart(4), "p50".padStart(6), "p95".padStart(6), "max".padStart(6), "target".padStart(7), "dom95".padStart(6), "est95".padStart(7), "floor".padStart(6), "above".padStart(6), "rt".padStart(4), "KB".padStart(5), "main".padStart(6), " renders", "  head"].join(""));
  for (const row of rows) {
    const flag = row.under === null ? " " : row.under ? " " : "*";
    const renders = row.rendersMax === null ? "-" : `${fmt(row.renders)}/${fmt(row.rendersMax)}/${fmt(row.rendersSettled)}`;
    const extra = (row.jumps === undefined ? "" : `  jumps ${row.jumps}`) + (row.load1 === null ? "" : `  load1 ${row.load1[0]}-${row.load1[1]}`);
    console.log([row.combo.padEnd(26), String(row.n).padStart(4), fmt(row.p50).padStart(6), fmt(row.p95).padStart(6), fmt(row.max).padStart(6), (fmt(row.target) + flag).padStart(7), fmt(row.content95).padStart(6), (fmt(row.display95) + (row.displayUnder === false ? "*" : " ")).padStart(7), fmt(row.floorP95).padStart(6), fmt(row.aboveP95).padStart(6), fmt(row.roundTrips).padStart(4), fmt(row.kb).padStart(5), fmt(row.main).padStart(6), ` ${renders.padEnd(8)}`, `  ${row.heads.join(",")}${row.timeouts ? `  timeouts ${row.timeouts}` : ""}${extra}`].join(""));
  }
  console.log("* over target. dom95: p95 from the trigger to the content in the DOM. est95: p95 of that plus its frame's main-thread rendering plus one 60 Hz frame, the paint on a real display (headless Chrome throttles its own frames). floor: p95 of the same page's frame with no work behind it; above: p95 minus that floor. rt: p95 of round trips whose answer was read before the content reached the DOM (a live row: every call per update). KB: p50 of their bytes. main: p95 of main-thread task time from the trigger to 150 ms past the paint. renders: timeline renders to the paint, p50/max, then max to settle (the reconcile included; a live row: per update). live rows: the longest stretch an update held the main thread (a task over 50 ms with its frame's rendering), 0 when none did; quiet rows are the same measure with no update. cold rows run from navigation start in a fresh document.");
}

/** Before and after, as Markdown: the absolute p95 against the task's targets, then the numbers that do not depend on the path's frame rate. */
function printComparison(beforeFile, afterFile) {
  const load = (file) => JSON.parse(readFileSync(file, "utf8"));
  const before = load(beforeFile);
  const after = load(afterFile);
  const was = new Map(summarize(before.samples).map((row) => [row.combo, row]));
  const now = summarize(after.samples);
  const heads = (rows) => [...new Set(rows.flatMap((row) => row.heads))].join(", ");
  const change = (old, value) => (Number.isFinite(old) && Number.isFinite(value) && old > 0 ? `${Math.round(((value - old) / old) * 100)}%` : "-");
  const pair = (old, value) => `${fmt(old)} / ${fmt(value)}`;
  const loads = (data) => {
    const values = data.samples.map((sample) => sample.load1).filter((value) => typeof value === "number");
    return values.length === 0 ? "-" : `${Math.min(...values)} to ${Math.max(...values)}`;
  };
  console.log(`Before: ${before.label || beforeFile} (${heads([...was.values()])}; load1 ${loads(before)}). After: ${after.label || afterFile} (${heads(now)}; load1 ${loads(after)}).\n`);
  console.log("| Combination | Target p95 | Before p50 / p95 | After p50 / p95 | p95 change | Met |");
  console.log("|---|---|---|---|---|---|");
  for (const row of now) {
    const old = was.get(row.combo);
    const jumps = row.jumps === undefined ? "" : ` (jumps ${old?.jumps ?? "-"} to ${row.jumps}, max ${fmt(row.max)})`;
    const met = (row.target === null ? "" : row.under && !row.jumps ? "yes" : "no") + jumps;
    console.log(`| ${row.combo} | ${fmt(row.target)} | ${old ? pair(old.p50, old.p95) : "-"} | ${pair(row.p50, row.p95)} | ${old ? change(old.p95, row.p95) : "-"} | ${met} |`);
  }
  console.log("\nWithout headless Chrome's frame throttle: content in the DOM, and the estimated paint on a 60 Hz display (content, its frame's main-thread rendering, one vsync).\n");
  console.log("| Combination | Target p95 | Content in DOM p50 / p95, before | after | Est. display paint p95, before / after | Met (est.) | Main thread p95 ms, before / after | Round trips waited on p95, before / after | Timeline renders: to paint max, to settle max, before / after | Floor p95 / above floor p95, after |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const row of now) {
    if (row.combo.startsWith("floor.") || row.combo.endsWith(".quiet")) continue;
    const old = was.get(row.combo) ?? {};
    const renders = (r) => (r?.rendersMax === null || r?.rendersMax === undefined ? "-" : `${fmt(r.rendersMax)}, ${fmt(r.rendersSettled)}`);
    const met = row.displayUnder === null || row.displayUnder === undefined ? "" : row.displayUnder ? "yes" : "no";
    console.log(`| ${row.combo} | ${fmt(row.target)} | ${pair(old.content50, old.content95)} | ${pair(row.content50, row.content95)} | ${pair(old.display95, row.display95)} | ${met} | ${pair(old.main, row.main)} | ${pair(old.roundTrips, row.roundTrips)} | ${renders(old)} / ${renders(row)} | ${pair(row.floorP95, row.aboveP95)} |`);
  }
  // The loop's stall measure: across the targeted combinations still over target before,
  // the geometric mean of after/before (a live p95 of 0 counts as 1 ms). Printed for the
  // absolute p95, for the cost above the floor, and for main-thread time.
  const stall = (pick, overBefore) => {
    const ratios = now
      .filter((row) => row.target !== null && was.get(row.combo) && overBefore(was.get(row.combo)))
      .map((row) => [pick(was.get(row.combo)), pick(row)])
      .filter(([old, value]) => Number.isFinite(old) && Number.isFinite(value))
      .map(([old, value]) => Math.max(value, 1) / Math.max(old, 1));
    if (ratios.length === 0) return null;
    return { n: ratios.length, change: Math.round((Math.exp(ratios.reduce((sum, ratio) => sum + Math.log(ratio), 0) / ratios.length) - 1) * 1000) / 10 };
  };
  const absolute = stall((row) => row.p95, (row) => !row.under);
  const above = stall((row) => row.aboveP95, (row) => row.pathMet === false);
  const display = stall((row) => row.display95, (row) => row.displayUnder === false);
  const main = stall((row) => row.main, (row) => !row.under);
  console.log("");
  if (absolute !== null) console.log(`Over-target combinations before: ${absolute.n}. Geometric mean p95 change: ${absolute.change}%. Met after: ${now.filter((row) => row.under === true).length} of ${now.filter((row) => row.target !== null).length} targeted.`);
  if (above !== null) console.log(`Over the path target before: ${above.n}. Geometric mean change of the cost above the floor: ${above.change}%. Met on this path after: ${now.filter((row) => row.pathMet === true).length} of ${now.filter((row) => row.pathMet !== null && row.pathMet !== undefined).length}.`);
  if (display !== null) console.log(`Over target before on the display estimate: ${display.n}. Geometric mean change of its p95: ${display.change}%. Met after: ${now.filter((row) => row.displayUnder === true).length} of ${now.filter((row) => row.displayUnder !== null && row.displayUnder !== undefined).length}.`);
  if (main !== null) console.log(`Main-thread p95 change across the ${main.n} over-target combinations: ${main.change}%.`);
}

async function main() {
  const options = args(process.argv.slice(2));
  if (options.compare) {
    printComparison(options.compare[0], options.compare[1]);
    return;
  }
  if (options.report) {
    for (const file of options.report) {
      const data = JSON.parse(readFileSync(file, "utf8"));
      printTable(summarize(data.samples), `${file} (${data.label || ""})`);
    }
    return;
  }
  const config = JSON.parse(readFileSync(options.config, "utf8"));
  const phases = new Set(options.phases.split(","));
  const runs = await resolveRuns(config);
  // --resume carries on into --out: a batch lost to a dropped connection costs only that batch.
  const result = options.resume
    ? JSON.parse(readFileSync(options.out, "utf8"))
    : { label: options.label, startedAt: new Date().toISOString(), path: { name: config.path ?? "mini", ...PATH_NOTES[config.path ?? "mini"] }, viewport: config.viewport, runs, targets: TARGETS, samples: [], heads: [], batches: [] };
  const save = () => writeFileSync(options.out, JSON.stringify(result, null, 1));
  const counts = () => {
    const map = new Map();
    for (const sample of result.samples) map.set(sample.combo, (map.get(sample.combo) ?? 0) + 1);
    return map;
  };
  const startedRun = Date.now();
  // Stops between batches, never inside one (a cancelled run ends the browser session); --resume carries on.
  const stopIfLate = () => {
    if (options.maxMinutes === undefined || Date.now() - startedRun <= options.maxMinutes * 60_000) return;
    save();
    console.log(`stopped after ${options.maxMinutes} minutes, between batches; rerun with --resume`);
    process.exit(2);
  };
  const withHead = async (spec, collect) => {
    stopIfLate();
    // The serving machine runs BB and agents: no sample while it is over its load cap.
    // A batch starts only under --start-load, leaving room for the load it adds itself.
    const startLoad = Math.min(options.startLoad ?? options.maxLoad, options.maxLoad);
    let loadBefore = await load1(config);
    while (loadBefore > startLoad) {
      console.log(`  load1 ${loadBefore} over ${startLoad}; waiting`);
      // Keeps the idle browser session from expiring while it waits (a listing renews it).
      await bb(["browser-automation", "pages", config.session, "--json"], { attempts: 1 }).catch(() => null);
      await new Promise((resolve) => setTimeout(resolve, options.loadWaitSeconds * 1000));
      stopIfLate();
      loadBefore = await load1(config);
    }
    const before = await head(config);
    let data;
    try {
      data = await batch(config, { ...spec, bundle: before.bundle });
    } catch (cause) {
      const message = String(cause?.message ?? cause);
      console.log(`  batch failed (${message.slice(0, 200)}); dropped`);
      result.batches.push({ kind: spec.kind, failed: message.slice(0, 500), load1: [loadBefore, null], kept: false });
      // A cancelled or expired browser session takes no more runs: open another on the same machine.
      if (/session_unavailable|Open a new session|Session stopped or expired/.test(message)) {
        const opened = JSON.parse(await bb(["browser-automation", "open", "--backend", "local", "--headless", "--machine", config.browserMachine ?? config.machine, "--json"]));
        console.log(`  opened browser session ${opened.id} in place of ${config.session}`);
        result.sessions = [...(result.sessions ?? []), { at: new Date().toISOString(), replaced: config.session, by: opened.id }];
        config.session = opened.id;
        writeFileSync(options.config, JSON.stringify(config, null, 2));
      }
      return save();
    }
    const after = await head(config);
    const loadAfter = await load1(config);
    const same = before.commit === after.commit && before.bundle === after.bundle;
    const calm = loadAfter <= options.maxLoad;
    result.heads.push({ at: new Date().toISOString(), before, after, load1: [loadBefore, loadAfter] });
    result.batches.push({ kind: spec.kind, ms: data.ms, same, load1: [loadBefore, loadAfter], kept: same && calm, notes: (data.docs ?? []).map((doc) => doc.notes), setup: data.setup ?? null, bundleLoaded: data.bundleLoaded ?? null });
    if (!same) {
      console.log(`  head changed during the batch (${before.commit.slice(0, 7)}/${before.bundle} -> ${after.commit.slice(0, 7)}/${after.bundle}); dropped`);
      return save();
    }
    if (!calm) {
      console.log(`  load1 rose to ${loadAfter} during the batch; dropped`);
      return save();
    }
    collect(data, { ...before, load1: Math.max(loadBefore, loadAfter) });
    save();
  };

  if (phases.has("nav")) {
    const kinds = ["runs", "coordinator", "forecast"];
    const needed = (kind) => {
      const map = counts();
      const combos = kind === "runs" ? ["runs.firstOpen", "dashboard.firstOpen"] : [`${kind}.firstOpen`, `${kind}.returnBack`, `${kind}.returnFromList`];
      return combos.some((combo) => (map.get(combo) ?? 0) < options.samples);
    };
    for (let round = 0; kinds.some(needed) && round < 40; round += 1) {
      for (const kind of kinds) {
        if (!needed(kind)) continue;
        const spec = { kind, base: config.base, viewport: config.viewport, budgetMs: 95_000, docMs: 30_000, maxDocs: options.maxDocs, run: runs[kind] ?? null, cold: true };
        await withHead(spec, (data, at) => {
          for (const doc of data.docs) for (const sample of doc.samples) result.samples.push({ ...sample, head: { commit: at.commit, bundle: at.bundle, loaded: doc.bundleLoaded ?? null }, load1: at.load1, at: new Date().toISOString() });
        });
        const map = counts();
        console.log(`round ${round} ${kind}: ${[...map].map(([combo, count]) => `${combo}=${count}`).join(" ")}`);
      }
    }
  }

  if (phases.has("live")) {
    const pages = [
      { combo: "runs.live", path: "/plugins/factory-views/factory", ready: { kind: "runs" } },
      { combo: "coordinator.live", path: `/plugins/factory-views/factory/runs/${runs.coordinator.rootId}`, ready: { kind: "run", title: runs.coordinator.title, threadId: runs.coordinator.rootId } },
      { combo: "forecast.live", path: `/plugins/factory-views/factory/runs/${runs.forecast.rootId}`, ready: { kind: "run", title: runs.forecast.title, threadId: runs.forecast.rootId } },
    ];
    for (const page of pages) {
      for (let round = 0; (counts().get(page.combo) ?? 0) < options.samples && round < 30; round += 1) {
        const spec = { kind: "live", base: config.base, viewport: config.viewport, path: page.path, ready: page.ready, liveMs: options.liveSeconds * 1000, budgetMs: 110_000 };
        await withHead(spec, (data, at) => {
          for (const update of data.live ?? []) {
            if (update.route !== page.path) continue;
            result.samples.push({ combo: page.combo, ms: update.frames.blocked, longestFrame: update.frames.max, blocking: update.frames.blocking, jump: update.jump, renders: update.renders, moved: update.moved, scrollTopChange: update.scrollTopChange, before: update.before, after: update.after, calls: update.calls, frames: update.frames, version: update.version, end: update.end, head: { commit: at.commit, bundle: at.bundle, loaded: data.bundleLoaded }, load1: at.load1, at: new Date().toISOString() });
          }
          for (const window of data.quiet ?? []) {
            if (window.route !== page.path) continue;
            result.samples.push({ combo: page.combo.replace(".live", ".quiet"), ms: window.frames.blocked, longestFrame: window.frames.max, frames: window.frames, head: { commit: at.commit, bundle: at.bundle, loaded: data.bundleLoaded }, load1: at.load1, at: new Date().toISOString() });
          }
        });
        console.log(`live ${page.combo}: ${counts().get(page.combo) ?? 0}`);
      }
    }
  }

  result.summary = summarize(result.samples);
  result.finishedAt = new Date().toISOString();
  save();
  printTable(result.summary, `${options.label} ${result.startedAt}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
