#!/usr/bin/env node
// Sets up the Factory in a person's own BB. It first checks that the Mac is on
// the one stack the Factory supports (setup/defaults.json `stack`: a Mac with
// Apple silicon set up like Peter's), then checks BB, GitHub and git,
// installs the Factory and Discord Notifications plugins from their GitHub
// repositories, copies the routing file and writes the settings this
// repository gives them through BB's own settings command, and checks the
// Claude login and the Discord bot through BB. Once that setup is done it
// checks what runs on npi-manager need: the repository, the project in BB and
// the Codex CLI that reviews each run. It prints what is done, the one thing
// to do next, and last, which part of the guide this Mac is on.
// Running it again only does what is not done yet.
//
// It never asks for, reads, prints or stores a password or a token. BB
// reports a secret setting to it as set or not set, never its value; the Jev
// key Peter sends a person is one of those.
//
// A person runs it through setup/bootstrap.sh (docs/collaborator-setup.md).
// From a clone: node setup/bootstrap.mjs [--ref <branch>]. --ref installs
// the Factory from that branch; the other plugins keep their own ref.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const GUIDE = "the Factory setup guide";
const COMMAND_TIMEOUT_MS = 2 * 60_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;
/** Setting names that look like credentials. The repository never sets one. */
const CREDENTIAL_NAME = /token|secret|password|webhook|api.?key/i;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
const SETUP_FILE = /^[\w-]+\.json$/;
/** A relative path under the home folder: plain names, none of them "." or "..". */
const underHome = (path) => typeof path === "string" && path.split("/").every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..");

// ---------- the repository's defaults ----------

/**
 * Reads setup/defaults.json. `ref` replaces the ref of the plugin that lives
 * in the same repository as this setup.
 */
export function parseDefaults(value, ref = null) {
  const fail = (why) => {
    throw new Error(`setup/defaults.json: ${why}`);
  };
  if (!isObject(value)) fail("is not an object");
  if (typeof value.repository !== "string" || !REPOSITORY.test(value.repository)) fail("repository must be owner/name");
  const minimumVersion = value.bb?.minimumVersion;
  if (parseVersion(minimumVersion) === null) fail("bb.minimumVersion must be a version such as 0.47.0");
  const stack = parseStack(value.stack, fail);
  if (!Array.isArray(value.plugins) || value.plugins.length === 0) fail("plugins must list at least one plugin");
  const plugins = value.plugins.map((plugin, index) => {
    const at = `plugins[${index}]`;
    if (!isObject(plugin)) fail(`${at} is not an object`);
    for (const key of ["id", "name", "repository", "ref"]) {
      if (typeof plugin[key] !== "string" || plugin[key] === "") fail(`${at}.${key} must be text`);
    }
    if (!REPOSITORY.test(plugin.repository)) fail(`${at}.repository must be owner/name`);
    const settings = plugin.settings ?? {};
    if (!isObject(settings)) fail(`${at}.settings must be an object`);
    for (const [key, setting] of Object.entries(settings)) {
      if (CREDENTIAL_NAME.test(key)) fail(`${at}.settings.${key} looks like a credential, and the repository never sets one`);
      if (!["string", "number", "boolean"].includes(typeof setting)) fail(`${at}.settings.${key} must be text, a number or true/false`);
    }
    const ownRef = ref !== null && plugin.repository === value.repository ? ref : plugin.ref;
    return { id: plugin.id, name: plugin.name, repository: plugin.repository, ref: ownRef, settings };
  });
  const routing = parseRouting(value.routing, plugins, fail);
  const project = parseProject(value.project, fail);
  return { repository: value.repository, minimumVersion, stack, plugins, routing, project };
}

/**
 * The routing file: a file in setup/ that the setup copies to a path under
 * the person's home, and the plugin setting that points at the copy.
 */
function parseRouting(routing, plugins, fail) {
  if (routing === undefined) return null;
  if (!isObject(routing)) fail("routing is not an object");
  if (typeof routing.file !== "string" || !SETUP_FILE.test(routing.file)) fail("routing.file must be a .json file name in setup/");
  if (!underHome(routing.installTo)) fail("routing.installTo must be a path under the home folder");
  if (!plugins.some((plugin) => plugin.id === routing.plugin)) fail("routing.plugin must be one of the plugins");
  if (typeof routing.setting !== "string" || routing.setting === "" || CREDENTIAL_NAME.test(routing.setting)) fail("routing.setting must name a plain setting");
  return { file: routing.file, installTo: routing.installTo, plugin: routing.plugin, setting: routing.setting };
}

/** The repository a person's runs work on, for the part of the guide after the setup. */
function parseProject(project, fail) {
  if (project === undefined) return null;
  if (!isObject(project)) fail("project is not an object");
  for (const key of ["name", "repository", "preflight"]) {
    if (typeof project[key] !== "string" || project[key] === "") fail(`project.${key} must be text`);
  }
  if (!REPOSITORY.test(project.repository)) fail("project.repository must be owner/name");
  if (parseVersion(project.codex) === null) fail("project.codex must be the Codex CLI version the project's review admits, such as 0.173.0");
  return { name: project.name, repository: project.repository, preflight: project.preflight, codex: project.codex };
}

/**
 * The one stack the Factory is set up on: a macOS version floor, apps that
 * must be in /Applications, and commands that must answer `--version`. Each
 * says how it is installed: a Homebrew formula or cask, a section of the
 * guide, or an app to open once.
 */
function parseStack(stack, fail) {
  if (!isObject(stack)) fail("stack is missing");
  if (!Number.isInteger(stack.macos)) fail("stack.macos must be a macOS major version such as 14");
  const text = (entry, at, key, optional = false) => {
    if (entry[key] === undefined && optional) return undefined;
    if (typeof entry[key] !== "string" || entry[key] === "") fail(`${at}.${key} must be text`);
    return entry[key];
  };
  const list = (key) => {
    if (!Array.isArray(stack[key]) || stack[key].length === 0) fail(`stack.${key} must list at least one`);
    return stack[key].map((entry, index) => {
      const at = `stack.${key}[${index}]`;
      if (!isObject(entry)) fail(`${at} is not an object`);
      const how = ["formula", "cask", "guide", "openApp"].filter((way) => entry[way] !== undefined);
      if (how.length !== 1) fail(`${at} must say how it is installed: one of formula, cask, guide or openApp`);
      return {
        name: text(entry, at, "name"),
        path: key === "apps" ? text(entry, at, "path") : undefined,
        command: key === "commands" ? text(entry, at, "command") : undefined,
        formula: text(entry, at, "formula", true),
        cask: text(entry, at, "cask", true),
        guide: text(entry, at, "guide", true),
        openApp: text(entry, at, "openApp", true),
        link: entry.link === true,
        minimumMajor: Number.isInteger(entry.minimumMajor) ? entry.minimumMajor : null,
      };
    });
  };
  return { macos: stack.macos, apps: list("apps"), commands: list("commands") };
}

export function gitSource(plugin) {
  return `git:https://github.com/${plugin.repository}.git@${plugin.ref}`;
}

// ---------- small helpers ----------

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(typeof text === "string" ? text.trim() : "");
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function atLeast(version, minimum) {
  const have = parseVersion(version);
  const need = parseVersion(minimum);
  if (have === null || need === null) return false;
  for (let part = 0; part < 3; part += 1) if (have[part] !== need[part]) return have[part] > need[part];
  return true;
}

const SECRET_SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\b[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
];
/** Anything shaped like a credential, in text a command printed, before it is shown. */
export function redact(text) {
  let out = String(text);
  for (const shape of SECRET_SHAPES) out = out.replace(shape, "[hidden]");
  return out.replace(/(https?:\/\/)[^\s/@]+@/g, "$1[hidden]@");
}

function parseJson(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function firstLine(text) {
  return redact(String(text ?? "").trim().split("\n").find((line) => line.trim() !== "") ?? "");
}

/** What a failed command said, in one line. */
function failure(result) {
  if (result.missing) return "the command is not installed";
  const message = parseJson(result)?.error?.message;
  return typeof message === "string" && message !== "" ? firstLine(message) : firstLine(result.stderr) || firstLine(result.stdout) || `it stopped with code ${result.code}`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const every = (count, one, many) => (count === 1 ? `the ${one}` : count === 2 ? `both ${many}` : `all ${count} ${many}`);
const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** Runs one command and returns its output. Nothing it prints reaches the person unfiltered. */
export function systemRun(command, args, { timeoutMs = COMMAND_TIMEOUT_MS, env = {} } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error?.code === "ENOENT") return { missing: true, code: null, stdout: "", stderr: "" };
  if (result.error) return { code: null, stdout: result.stdout ?? "", stderr: String(result.error.message) };
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

// ---------- the checks ----------
// Each returns { done } or { problem, next: { title, detail } }. A problem
// whose `stop` is true ends the run: nothing after it can work.

function stop(problem, title, detail) {
  return { problem, stop: true, next: { title, detail } };
}
function todo(problem, title, detail) {
  return { problem, stop: false, next: { title, detail } };
}

const STACK_GUIDE = `“What you need before you start” in ${GUIDE} lists the whole stack.`;
const and = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * The one early check: is this a Mac with Apple silicon, on the macOS floor,
 * with every app and command of the stack? A machine outside the stack stops
 * here, told plainly what is missing and how to get it.
 */
function checkStack(run, exists, stack) {
  const outside = (why, title, detail) => stop(`This ${why}`, title, detail);
  const appleSilicon = `a Mac with Apple silicon (M1 or newer) on macOS ${stack.macos} or newer, set up like Peter's`;
  const version = run("sw_vers", ["-productVersion"]);
  if (version.missing || version.code !== 0) {
    return outside("computer is outside the Factory's stack: it is not a Mac.", "Use a Mac with Apple silicon", [`The Factory is set up one way only: ${appleSilicon}.`, "Ask Peter before you go further."]);
  }
  if (run("sysctl", ["-n", "hw.optional.arm64"]).stdout?.trim() !== "1") {
    return outside("Mac is outside the Factory's stack: it has an Intel chip.", "Use a Mac with Apple silicon", [`The Factory is set up one way only: ${appleSilicon}.`, "Ask Peter before you go further."]);
  }
  const macos = version.stdout.trim();
  if (Number.parseInt(macos, 10) < stack.macos) {
    return outside(`Mac runs macOS ${macos}, and the Factory's stack needs macOS ${stack.macos} or newer.`, "Update macOS", [
      "Apple menu → System Settings → General → Software Update.",
      "Then run the setup command again.",
    ]);
  }

  const missing = [];
  for (const app of stack.apps) if (!exists(app.path)) missing.push({ ...app, label: app.name });
  let node = null;
  for (const entry of stack.commands) {
    const result = run(entry.command, ["--version"]);
    if (result.missing || result.code !== 0) {
      missing.push({ ...entry, label: entry.name });
      continue;
    }
    if (entry.minimumMajor !== null) {
      const have = parseVersion(result.stdout);
      if (entry.command === "node") node = result.stdout.trim().replace(/^v/, "");
      if (have === null || have[0] < entry.minimumMajor) missing.push({ ...entry, label: `${entry.name} ${entry.minimumMajor} or newer (this Mac has ${result.stdout.trim()})` });
    }
  }
  if (missing.length === 0) {
    const nodeNote = node === null ? "" : `, Node.js ${node}`;
    return { done: `This Mac is on the Factory's stack: macOS ${macos} on Apple silicon${nodeNote}, and all ${stack.apps.length + stack.commands.length} apps and commands.` };
  }

  const detail = [];
  const guides = [...new Set(missing.filter((entry) => entry.guide !== undefined).map((entry) => entry.guide))];
  const homebrewOffPath = missing.some((entry) => entry.command === "brew") && exists("/opt/homebrew/bin/brew");
  for (const guide of guides) {
    detail.push(guide === "Install Homebrew" && homebrewOffPath
      ? `Homebrew is installed, but Terminal cannot find it. Do the last part of “Install Homebrew” in ${GUIDE}.`
      : `Follow “${guide}” in ${GUIDE}.`);
  }
  const formulas = missing.filter((entry) => entry.formula !== undefined);
  if (formulas.length > 0) detail.push(`In Terminal, run: brew install ${formulas.map((entry) => entry.formula).join(" ")}`);
  for (const entry of formulas.filter((entry) => entry.link)) detail.push(`Then run: brew link --force ${entry.formula}`);
  const casks = missing.filter((entry) => entry.cask !== undefined);
  if (casks.length > 0) detail.push(`In Terminal, run: brew install --cask ${casks.map((entry) => entry.cask).join(" ")}`);
  for (const app of new Set(missing.filter((entry) => entry.openApp !== undefined).map((entry) => entry.openApp))) {
    const commands = missing.filter((entry) => entry.openApp === app).map((entry) => entry.command);
    detail.push(`Open ${app} once and accept its terms. That adds the ${and(commands)} command${commands.length === 1 ? "" : "s"}.`);
  }
  detail.push(STACK_GUIDE, "Then run the setup command again.");
  return outside(`Mac is outside the Factory's stack. Missing: ${and(missing.map((entry) => entry.label))}.`, "Install what is missing from the stack", detail);
}

function checkBb(run, minimumVersion) {
  const cli = run("bb", ["--version"]);
  if (cli.missing) {
    return stop("The bb command is not installed.", "Install the bb command", [
      "In BB, open Settings → General → Command line and choose Install.",
      "Then open a new Terminal window and run the setup command again.",
    ]);
  }
  const version = run("bb", ["settings", "version", "--json"]);
  const info = version.code === 0 ? parseJson(version) : null;
  if (info === null || typeof info.currentVersion !== "string") {
    return stop("BB is not answering.", "Open BB", ["Open the BB app and wait until its window shows.", "Then run the setup command again."]);
  }
  if (!atLeast(info.currentVersion, minimumVersion)) {
    return stop(`This BB is ${info.currentVersion}; the Factory needs ${minimumVersion} or newer.`, "Update BB", ["In BB, open Settings → Updates and choose Update.", "Then run the setup command again."]);
  }
  const newer = info.updateAvailable === true && typeof info.latestVersion === "string" ? ` BB ${info.latestVersion} is available in Settings → Updates.` : "";
  return { done: `BB ${info.currentVersion} is running.${newer}` };
}

function checkGitHub(run, repositories) {
  if (run("gh", ["--version"]).missing) {
    return stop("The GitHub command (gh) is not installed.", "Install what is missing from the stack", ["In Terminal, run: brew install gh", STACK_GUIDE, "Then run the setup command again."]);
  }
  if (run("gh", ["auth", "status", "--hostname", "github.com"]).code !== 0) {
    return stop("You are not signed in to GitHub in Terminal.", "Sign in to GitHub", [
      "In Terminal, run: gh auth login",
      "Choose GitHub.com, then HTTPS, then sign in with your browser.",
      "Then run the setup command again.",
    ]);
  }
  const user = run("gh", ["api", "user", "--jq", ".login"]);
  const login = user.code === 0 ? user.stdout.trim() : "";
  const unreachable = [];
  const closed = [];
  for (const repository of repositories) {
    const read = run("gh", ["api", `repos/${repository}`, "--jq", ".full_name"]);
    if (read.code === 0) continue;
    if (/HTTP 404|Not Found/i.test(read.stderr)) closed.push(repository);
    else unreachable.push(`${repository}: ${failure(read)}`);
  }
  if (closed.length > 0) {
    return stop(`Your GitHub account${login ? ` ${login}` : ""} cannot open ${closed.join(" and ")}.`, "Ask Peter for access", [
      `Send Peter your GitHub user name${login ? ` (${login})` : ""} and ask for access to ${closed.join(" and ")}.`,
      "Accept the invitation GitHub emails you (or open github.com/notifications).",
      "Then run the setup command again.",
    ]);
  }
  if (unreachable.length > 0) {
    return stop("GitHub did not answer.", "Check your internet connection", [...unreachable, "Then run the setup command again."]);
  }
  return { done: `Signed in to GitHub${login ? ` as ${login}` : ""}. You can open ${every(repositories.length, "repository", "repositories")}.` };
}

/** BB downloads each plugin with git, so git itself must be able to use the GitHub sign-in. */
function checkGit(run, plugins) {
  const env = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const unreadable = () =>
    plugins.filter((plugin) => run("git", ["ls-remote", "--exit-code", `https://github.com/${plugin.repository}.git`, `refs/heads/${plugin.ref}`], { env }).code !== 0);
  if (run("git", ["--version"]).code !== 0) {
    return stop("Git is not ready on this Mac.", "Install the developer tools", [
      "If macOS offered to install the command line developer tools, choose Install and wait for it to finish.",
      "Otherwise, in Terminal, run: xcode-select --install",
      "Then run the setup command again.",
    ]);
  }
  let missing = unreadable();
  let note = "";
  if (missing.length > 0) {
    // gh writes git's credential helper for github.com; the token stays in gh's own store.
    if (run("gh", ["auth", "setup-git", "--hostname", "github.com"]).code === 0) {
      note = " Git now uses your GitHub sign-in.";
      missing = unreadable();
    }
  }
  if (missing.length > 0) {
    return stop(`Git cannot download ${missing.map((plugin) => `${plugin.repository} (${plugin.ref})`).join(" and ")}.`, "Let git use your GitHub sign-in", [
      "In Terminal, run: gh auth setup-git",
      "Then run the setup command again. If it still fails, send Peter the lines above.",
    ]);
  }
  return { done: `Git can download ${every(plugins.length, "plugin", "plugins")}.${note}` };
}

function listPlugins(run) {
  const result = run("bb", ["plugin", "list", "--json"]);
  const plugins = result.code === 0 ? parseJson(result)?.plugins : null;
  return Array.isArray(plugins) ? plugins : null;
}

function notRunning(plugin, installed) {
  const why = installed.statusDetail ? ` (${firstLine(installed.statusDetail)})` : "";
  const fix = installed.status === "disabled" ? `In BB, open Settings → Installed plugins, find ${plugin.name} and turn it on.` : `In BB, open Settings → Installed plugins, find ${plugin.name} and open it to read what it says.`;
  return todo(`${plugin.name} is installed but ${installed.status}${why}.`, `Check ${plugin.name} in BB`, [fix, "Then run the setup command again."]);
}

/** BB's own update check for its installed plugins, or null when BB could not run it. */
function outdatedPlugins(run) {
  const result = run("bb", ["plugin", "outdated", "--json"], { timeoutMs: 3 * 60_000 });
  const entries = result.code === 0 ? parseJson(result) : null;
  return Array.isArray(entries) ? entries : null;
}

/** Applies the update BB found for an installed plugin. A failed update leaves the version it had. */
function updatePlugin(run, plugin, update, say) {
  const label = (side) => (typeof update[side]?.label === "string" ? update[side].label : "the newest version");
  say(`  Updating ${plugin.name} from ${label("installed")} to ${label("candidate")}. This can take a few minutes.`);
  const result = run("bb", ["plugin", "update", plugin.id, "--yes"], { timeoutMs: INSTALL_TIMEOUT_MS });
  const again = ["If it fails the same way, send Peter the lines above."];
  if (result.code !== 0) return todo(`${plugin.name} did not update: ${failure(result)}. It keeps the version it had.`, "Run the setup command again", again);
  const after = (listPlugins(run) ?? []).find((entry) => entry.id === plugin.id);
  if (after === undefined) return todo(`BB no longer lists ${plugin.name} after updating it.`, "Run the setup command again", again);
  if (after.status !== "running") return notRunning(plugin, after);
  return { done: `${plugin.name} updated to ${label("candidate")}.` };
}

/**
 * Installs each plugin that is not installed and updates each one BB has an
 * update for, showing each outcome as it comes. Returns them in order.
 */
function installPlugins(run, plugins, say, show) {
  const before = listPlugins(run);
  if (before === null) return [show(stop("BB did not list its plugins.", "Open BB", ["Open the BB app and wait until its window shows.", "Then run the setup command again."]))];
  const outcomes = [];
  const add = (outcome) => outcomes.push(show(outcome));
  let updates;
  for (const plugin of plugins) {
    const installed = before.find((entry) => entry.id === plugin.id);
    if (installed !== undefined) {
      if (installed.status !== "running") {
        add({ ...notRunning(plugin, installed), plugin });
        continue;
      }
      updates ??= outdatedPlugins(run);
      const update = updates?.find((entry) => entry?.id === plugin.id && entry.outcome === "update-available");
      if (update !== undefined) {
        add({ ...updatePlugin(run, plugin, update, say), plugin });
        continue;
      }
      const from = installed.source === gitSource(plugin) ? "" : ` (from ${installed.sourceDisplay ?? installed.source})`;
      const unchecked = updates === null ? " BB could not check it for updates this time." : "";
      add({ done: `${plugin.name} was already installed${from}.${unchecked}`, plugin });
      continue;
    }
    say(`  Installing ${plugin.name} from github.com/${plugin.repository} (${plugin.ref}). This can take a few minutes.`);
    const result = run("bb", ["plugin", "install", gitSource(plugin), "--yes", "--json"], { timeoutMs: INSTALL_TIMEOUT_MS });
    if (result.code !== 0) {
      add({ ...stop(`${plugin.name} did not install: ${failure(result)}`, "Run the setup command again", ["If it fails the same way, send Peter the lines above."]), plugin });
      continue;
    }
    const after = (listPlugins(run) ?? []).find((entry) => entry.id === plugin.id);
    if (after === undefined) add({ ...stop(`${plugin.name} installed, but BB does not list it as ${plugin.id}.`, "Send Peter the lines above", []), plugin });
    else if (after.status !== "running") add({ ...notRunning(plugin, after), plugin });
    else add({ done: `${plugin.name} installed.`, plugin });
  }
  return outcomes;
}

/**
 * Writes the repository's settings through `bb plugin config`. A setting is
 * written only while it still has the plugin's own default, so a value the
 * person chose is kept.
 */
function applySettings(run, plugin) {
  const keys = Object.keys(plugin.settings);
  if (keys.length === 0) return { done: `${plugin.name} needs no settings from the repository.` };
  const config = run("bb", ["plugin", "config", plugin.id, "--json"]);
  const parsed = config.code === 0 ? parseJson(config) : null;
  if (!isObject(parsed?.schema) || !isObject(parsed?.values)) {
    return todo(`BB did not show ${plugin.name}'s settings: ${failure(config)}`, "Run the setup command again", ["If it fails the same way, send Peter the lines above."]);
  }
  const written = [];
  const already = [];
  const kept = [];
  const skipped = [];
  for (const key of keys) {
    const want = plugin.settings[key];
    const spec = parsed.schema[key];
    if (!isObject(spec) || spec.secret === true) {
      skipped.push(key);
      continue;
    }
    const current = parsed.values[key];
    if (sameValue(current, want)) {
      already.push(key);
      continue;
    }
    if (current !== undefined && !sameValue(current, spec.default)) {
      kept.push(`${key} (yours: ${JSON.stringify(current)}; the repository's: ${JSON.stringify(want)})`);
      continue;
    }
    const set = run("bb", ["plugin", "config", plugin.id, "set", key, String(want)]);
    if (set.code !== 0) return todo(`BB did not save ${plugin.name}'s setting ${key}: ${failure(set)}`, "Run the setup command again", ["If it fails the same way, send Peter the lines above."]);
    written.push(`${key} = ${JSON.stringify(want)}`);
  }
  const parts = [];
  if (written.length > 0) parts.push(`set ${written.join(", ")}`);
  if (already.length > 0) parts.push(`${plural(already.length, "setting")} already as the repository sets ${already.length === 1 ? "it" : "them"}`);
  if (kept.length > 0) parts.push(`kept your ${kept.join(", ")}`);
  if (skipped.length > 0) parts.push(`skipped ${skipped.join(", ")}: this version of ${plugin.name} has no such setting`);
  return { done: `${plugin.name} settings: ${parts.join("; ")}.` };
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Copies the repository's routing file to the person's home. Beside it, a
 * `.sha256` file records the copy the setup wrote last, so a later run can
 * tell the repository's newer version from the person's own edit: it updates
 * a copy nobody changed and keeps one the person edited, saying so.
 * Returns the outcome and, unless the copy failed, the path to point at.
 */
export function installRouting(disk, routing, text) {
  const target = join(disk.home, routing.installTo);
  const shown = `~/${routing.installTo}`;
  const again = ["Then run the setup command again. If it fails the same way, send Peter the lines above."];
  let registry = null;
  try {
    registry = text === null ? null : JSON.parse(text);
  } catch {
    // Reported below.
  }
  if (!isObject(registry) || !isObject(registry.seats)) return todo(`The setup's routing file (setup/${routing.file}) is missing or damaged.`, "Run the setup command again", again);
  const summary = `routing v${registry.version}, ${plural(Object.keys(registry.seats).length, "seat")}`;
  const want = sha256(text);
  const mark = `${target}.sha256`;
  try {
    const have = disk.read(target);
    const wrote = disk.read(mark)?.trim() ?? null;
    const write = () => {
      disk.write(target, text);
      disk.write(mark, `${want}\n`);
    };
    if (have === null) {
      write();
      return { done: `Routing file copied to ${shown} (${summary}).`, path: target };
    }
    const current = sha256(have);
    if (current === want) {
      if (wrote !== want) disk.write(mark, `${want}\n`);
      return { done: `Routing file is up to date (${summary}).`, path: target };
    }
    if (current === wrote) {
      write();
      return { done: `Routing file updated to the repository's (${summary}).`, path: target };
    }
    return { done: `Kept your edited routing file at ${shown}; the repository's (${summary}) is different. To use the repository's, delete yours and run the setup again.`, path: target };
  } catch (error) {
    return todo(`The routing file could not be copied to ${shown}: ${firstLine(error.message)}`, "Run the setup command again", again);
  }
}

/** The person's files, for the routing file. Writes go through a temporary file and a rename. */
export const systemDisk = {
  home: homedir(),
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  },
  write(path, text) {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, text);
    renameSync(temporary, path);
  },
};

// BB installs Claude Code and signs it in from its setup guide; Settings →
// Providers only orders and turns providers on or off.
const SETUP_GUIDE = "In BB, open Settings → General and choose Show setup guide.";

function checkClaude(run) {
  const usage = run("bb", ["settings", "usage", "--refresh", "--json"], { timeoutMs: 3 * 60_000 });
  if (usage.code !== 0) return todo(`BB could not check the Claude login: ${failure(usage)}`, "Check Claude Code in BB", [SETUP_GUIDE, "Look at what it says next to Claude Code.", "Then run the setup command again."]);
  const claude = parseJson(usage)?.["claude-code"];
  if (!isObject(claude)) return todo("BB does not list Claude Code.", "Turn on Claude Code in BB", ["In BB, open Settings → Providers, open the menu next to Claude Code and turn it on.", "Then run the setup command again."]);
  switch (claude.status) {
    case "ok": {
      const who = typeof claude.accountEmail === "string" ? ` as ${claude.accountEmail}` : "";
      const plan = typeof claude.planLabel === "string" ? ` (${claude.planLabel})` : "";
      return { done: `Claude Code is signed in${who}${plan}.` };
    }
    case "unauthenticated":
      return todo("Claude Code is installed but not signed in.", "Sign in to Claude Code", [
        SETUP_GUIDE,
        "Next to Claude Code, choose Sign in, and sign in with your own Claude account.",
        "Then run the setup command again.",
      ]);
    case "not_installed":
      return todo("Claude Code is not installed.", "Install Claude Code", [
        SETUP_GUIDE,
        "Next to Claude Code, choose Install. When it shows Sign in, choose that and sign in with your own Claude account.",
        "Then run the setup command again.",
      ]);
    default:
      return todo(`BB could not read the Claude login${typeof claude.message === "string" ? `: ${firstLine(claude.message)}` : "."}`, "Check Claude Code in BB", [
        SETUP_GUIDE,
        "Look at what it says next to Claude Code.",
        "Then run the setup command again.",
      ]);
  }
}

/** The first message. Without the Jev key the bot routes only a message that names its kind of work. */
const firstMessage = (jev) => [
  `In your Discord channel, send: fix the typo on the login page ${jev ? "" : "#ui-small "}#dry`,
  "Your bot replies in a thread under your message. The reply is a dry run: it starts nothing.",
];

function checkDiscord(run) {
  const status = run("bb", ["discord-notifications", "status", "--json"]);
  const intake = status.code === 0 ? parseJson(status)?.intake : null;
  const bot = intake?.bot;
  if (!isObject(bot)) return todo(`BB could not read the Discord bot's status: ${failure(status)}`, "Check Discord Notifications in BB", ["In BB, open Settings → Discord Notifications.", "Then run the setup command again."]);
  switch (bot.state) {
    case "off":
      return todo("Your Discord bot is not set up yet.", "Create your own Discord bot and give BB its token", [
        `Follow “Create your Discord bot” in ${GUIDE}.`,
        "Paste the token only into BB: Settings → Discord Notifications → Discord bot token.",
        "Never paste it into Terminal, a chat or a message.",
      ]);
    case "connecting":
      return todo("Your Discord bot is connecting.", "Wait a minute, then run the setup command again", []);
    case "ready": {
      const name = typeof bot.user === "string" ? ` ${bot.user}` : "";
      // BB says only whether the key is set, never the key.
      const jev = intake.jevConfigured === false ? { note: JEV_NOTE } : {};
      if (!bot.channels) {
        return { ...todo(`Your bot${name} is connected but reads no channel yet.`, "Add your Discord channel in BB", [`Follow “Add your channel” in ${GUIDE}.`, "Then run the setup command again."]), ...jev };
      }
      // The setup copies the routing file; a bot that cannot read it answers "No route" and records nothing.
      if (typeof intake.registry !== "string" || !/^v\d+ /.test(intake.registry)) {
        return { ...todo(`Your bot${name} cannot read its routing file: ${firstLine(intake.registry ?? "BB did not say why")}.`, "Fix the routing file", [
          "If you edited ~/.config/bb-factory/registry.json, delete it. The setup command copies the repository's again.",
          "If you set Routing registry path yourself in Settings → Discord Notifications, empty that box.",
          "Then run the setup command again.",
        ]), ...jev };
      }
      const reads = `Your bot${name} is connected and reads ${plural(bot.channels, "channel")}`;
      if (typeof intake.messages === "number" && intake.messages > 0) {
        return { done: `${reads}, and has read ${plural(intake.messages, "message")} there.`, answered: true, ...jev };
      }
      return { done: `${reads}.`, ...jev, last: { title: "Send your bot a first message", detail: firstMessage(intake.jevConfigured !== false) } };
    }
    default:
      return todo(`Your Discord bot is not connected: ${firstLine(bot.reason ?? bot.state)}.`, "Fix your Discord bot", [`See “If your bot does not answer” in ${GUIDE}.`, "Then run the setup command again."]);
  }
}

const JEV_NOTE = "The Jev key is not set, so your bot routes only a message that names its kind of work, such as #ui-small. Peter sends you the key himself; paste it only into BB: Settings → Discord Notifications → TypeSafe API key for Jev.";

/** owner/name of a GitHub remote URL, in lower case, or null. */
export function githubRepository(url) {
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(typeof url === "string" ? url.trim() : "")?.[1]?.toLowerCase() ?? null;
}

/**
 * What runs need from the setup's side, checked only once the setup is done:
 * access to the project's repository, and the project in BB. The machine
 * check itself is the project's own command, run from a BB thread.
 */
function checkProject(run, project) {
  const again = "Then run the setup command again.";
  const access = run("gh", ["api", `repos/${project.repository}`, "--jq", ".full_name"]);
  if (access.code !== 0) {
    if (/HTTP 404|Not Found/i.test(access.stderr)) {
      return todo(`Your GitHub account cannot open ${project.repository} yet.`, `Ask Peter for access to ${project.name}`, [
        `Send Peter your GitHub user name and ask for access to ${project.repository}.`,
        "Accept the invitation GitHub emails you (or open github.com/notifications).",
        again,
      ]);
    }
    return todo(`GitHub did not answer about ${project.repository}: ${failure(access)}`, "Check your internet connection", [again]);
  }
  const list = run("bb", ["project", "list", "--json"]);
  const listed = list.code === 0 ? parseJson(list) : null;
  const projects = Array.isArray(listed) ? listed : Array.isArray(listed?.projects) ? listed.projects : null;
  if (projects === null) return todo(`BB did not list its projects: ${failure(list)}`, "Run the setup command again", ["If it fails the same way, send Peter the lines above."]);
  const found = projects.find((entry) => githubRepository(entry?.gitRemoteUrl) === project.repository.toLowerCase());
  if (found === undefined) {
    return todo(`${project.name} is not in your BB yet.`, `Add ${project.name} to BB`, [
      `In Terminal, run: gh repo clone ${project.repository} ~/Projects/${project.name}`,
      `In BB, open Settings → Projects → Add a project, and choose the ${project.name} folder inside Projects in your home folder.`,
      again,
    ]);
  }
  const name = typeof found.name === "string" ? found.name : project.name;
  return { done: `You can open ${project.repository}, and ${name} is a project in your BB.`, projectName: name };
}

/**
 * Every run on the project ends with a Codex review, so runs need the Codex
 * CLI signed in with the person's own ChatGPT account. The project's machine
 * check decides whether the installed version is one its review admits.
 */
function checkCodex(run, project) {
  const install = `In Terminal, run: npm install -g @openai/codex@${project.codex}`;
  const version = run("codex", ["--version"]);
  if (version.missing || version.code !== 0) {
    return todo("The Codex CLI is not installed. Runs need it for their review.", "Install the Codex CLI and sign in", [install, ...CODEX_SIGN_IN]);
  }
  const have = /(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1] ?? (firstLine(version.stdout) || "of an unknown version");
  if (run("codex", ["login", "status"]).code !== 0) {
    return todo(`Codex CLI ${have} is not signed in.`, "Sign in to Codex", CODEX_SIGN_IN);
  }
  const note = have === project.codex ? {} : { note: `This setup was written for Codex CLI ${project.codex}. The machine check says whether ${project.name} accepts ${have}; if it does not: ${install.replace(/^In Terminal, run: /, "")}` };
  return { done: `Codex CLI ${have} is signed in.`, ...note };
}

/**
 * The machine check is the project's own npm script. Until it is on the
 * project's main branch, a thread asked to run it finds nothing, so Part 8
 * waits for Peter instead of sending the person there.
 */
function checkMachineCheck(run, project) {
  const script = /^npm run (\S+)$/.exec(project.preflight)?.[1] ?? null;
  const read = run("gh", ["api", "-H", "Accept: application/vnd.github.raw", `repos/${project.repository}/contents/package.json`]);
  let scripts = null;
  try {
    scripts = read.code === 0 ? JSON.parse(read.stdout)?.scripts : null;
  } catch {
    // Reported below.
  }
  if (isObject(scripts) && script !== null && typeof scripts[script] === "string") return { done: `${project.name}'s machine check (${project.preflight}) is ready.` };
  const why = read.code !== 0 ? `could not be checked: ${failure(read)}` : "is not in its main branch yet";
  return todo(`${project.name}'s machine check (${project.preflight}) ${why}.`, "Wait for Peter to say the machine check is ready", ["Peter tells you when it is. Then run the setup command again."]);
}

const CODEX_SIGN_IN = [
  "In Terminal, run: codex login",
  "It opens your browser. Sign in there with your ChatGPT account; Peter tells you which account to use.",
  "Then run the setup command again.",
];

// ---------- the run ----------

/**
 * Runs the setup. Returns the process exit code: 0 unless a step failed or
 * could not start. `routingText` is the repository's routing file, as the
 * setup downloaded it; `disk` is where it goes.
 */
export function setup({ defaults, routingText = null, disk = systemDisk, run = systemRun, exists = existsSync, print = (line) => console.log(line) }) {
  print("Setting up the Factory in your BB.");
  print("");
  let next = null;
  let setupDone = false;
  const show = (outcome) => {
    if ("done" in outcome) print(`✓ ${outcome.done}`);
    else {
      print(`✗ ${outcome.problem}`);
      next ??= outcome.next;
    }
    if (typeof outcome.note === "string") print(`• ${outcome.note}`);
    return outcome;
  };
  const finish = (code) => {
    print("");
    const last = next ?? { title: "Nothing. The Factory is set up in your BB.", detail: [] };
    print(`Next: ${last.title}`);
    for (const line of last.detail) print(`  ${line}`);
    if (code === 0) {
      print("");
      print("You can run the setup command again at any time. It only does what is not done yet, and brings both plugins up to date.");
    }
    if (defaults.project !== null) {
      print("");
      print(setupDone
        ? `This Mac is past the setup and on Part 8 of ${GUIDE}: runs on ${defaults.project.name}. Start it when Peter says so.`
        : `This Mac is on the setup, Parts 1 to 7 of ${GUIDE}. Part 8, runs on ${defaults.project.name}, comes after it.`);
    }
    return code;
  };

  if (show(checkStack(run, exists, defaults.stack)).stop) return finish(1);
  if (show(checkBb(run, defaults.minimumVersion)).stop) return finish(1);
  const repositories = [...new Set(defaults.plugins.map((plugin) => plugin.repository))];
  if (show(checkGitHub(run, repositories)).stop) return finish(1);
  if (show(checkGit(run, defaults.plugins)).stop) return finish(1);

  const installs = installPlugins(run, defaults.plugins, print, show);
  if (installs.some((outcome) => outcome.stop)) return finish(1);
  // The routing file goes in before the settings, so the setting never points at nothing.
  const routing = defaults.routing === null ? null : show(installRouting(disk, defaults.routing, routingText));
  for (const outcome of installs) {
    if (!("done" in outcome)) continue;
    const plugin = routing?.path !== undefined && outcome.plugin.id === defaults.routing.plugin
      ? { ...outcome.plugin, settings: { ...outcome.plugin.settings, [defaults.routing.setting]: routing.path } }
      : outcome.plugin;
    show(applySettings(run, plugin));
  }

  show(checkClaude(run));
  const discord = installs.find((outcome) => outcome.plugin.id === "discord-notifications" && "done" in outcome);
  if (discord !== undefined) {
    const bot = show(checkDiscord(run));
    if ("last" in bot) next ??= bot.last;
    setupDone = next === null && bot.answered === true;
  }
  if (setupDone && defaults.project !== null) {
    // Part 8 starts when Peter says so; its steps say that in the next step itself.
    const part8 = (outcome) => show("next" in outcome ? { ...outcome, next: { ...outcome.next, title: `Part 8, when Peter says so: ${outcome.next.title}` } } : outcome);
    const project = part8(checkProject(run, defaults.project));
    if ("done" in project && "done" in part8(checkCodex(run, defaults.project))) part8(checkMachineCheck(run, defaults.project));
    next ??= {
      title: "Part 8, when Peter says so: Check this Mac for runs",
      detail: [
        `In BB, start a new thread in ${project.projectName ?? defaults.project.name}, in a new worktree, and send: Run ${defaults.project.preflight} and tell me what it says.`,
        `Then follow “Check this Mac for runs” in ${GUIDE}.`,
      ],
    };
  }
  return finish(0);
}

export function main(argv = process.argv.slice(2), { defaultsUrl = new URL("./defaults.json", import.meta.url) } = {}) {
  const refAt = argv.indexOf("--ref");
  const ref = refAt === -1 ? null : (argv[refAt + 1] ?? null);
  if (refAt !== -1 && (ref === null || !/^[\w./-]+$/.test(ref))) {
    console.error("--ref needs a branch name.");
    return 2;
  }
  let defaults;
  try {
    defaults = parseDefaults(JSON.parse(readFileSync(defaultsUrl, "utf8")), ref);
  } catch (error) {
    console.error(`The setup files are damaged: ${error.message}. Send Peter this line.`);
    return 1;
  }
  // A missing routing file is reported as a step, so the rest of the setup still runs.
  let routingText = null;
  try {
    routingText = defaults.routing === null ? null : systemDisk.read(fileURLToPath(new URL(`./${defaults.routing.file}`, defaultsUrl)));
  } catch {
    // Reported as a missing routing file.
  }
  return setup({ defaults, routingText });
}

/**
 * Whether Node was started on this file. Node names the module by its real
 * path, while argv keeps the path as typed: on macOS the setup runs from
 * $TMPDIR, which is under the /var symlink and ends in a slash.
 */
function startedDirectly() {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedDirectly()) process.exitCode = main();
