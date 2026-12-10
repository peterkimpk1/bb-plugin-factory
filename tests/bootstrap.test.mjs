// The setup command's checks and its second run, against a fake bb, gh and
// git that answer the way BB 0.50 and gh 2.100 do. Nothing here starts BB or
// reaches GitHub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { atLeast, githubRepository, gitSource, parseDefaults, redact, setup } from "../setup/bootstrap.mjs";

const DEFAULTS_JSON = JSON.parse(readFileSync(new URL("../setup/defaults.json", import.meta.url), "utf8"));
const DEFAULTS = parseDefaults(DEFAULTS_JSON);
const ROUTING = readFileSync(new URL("../setup/registry.json", import.meta.url), "utf8");
const HOME = "/Users/alice";
const ROUTING_PATH = `${HOME}/.config/bb-factory/registry.json`;
const FACTORY = "peterkimpk1/bb-plugin-factory";
const DISCORD = "peterkimpk1/bb-plugin-discord-notifications";
const SECRET_KEYS = ["discordBotToken", "webhookUrl", "typesafeApiKey", "channelWebhooks"];

/** Each plugin's declared settings, as `bb plugin config <id> --json` shows them. */
const SCHEMAS = {
  "factory-views": {
    windowDays: { type: "number", label: "Days of runs to index", default: 14 },
    projectCommands: { type: "string", label: "Project commands", default: "[]" },
  },
  "discord-notifications": {
    webhookUrl: { type: "string", label: "Discord webhook URL", secret: true },
    enabled: { type: "boolean", label: "Send Discord notifications", default: true },
    notifyStops: { type: "boolean", label: "Notify when a thread completes or stops", default: true },
    learningMode: { type: "select", label: "Learning", options: ["off", "propose", "apply"], default: "propose" },
    registryPath: { type: "string", label: "Routing registry path", default: "" },
    typesafeApiKey: { type: "string", label: "TypeSafe API key for Jev", secret: true },
    discordBotToken: { type: "string", label: "Discord bot token", secret: true },
  },
};
const IDS = { [FACTORY]: "factory-views", [DISCORD]: "discord-notifications" };
/** Stack commands the rest of the setup never runs. */
const STACK_ONLY = ["brew", "supabase", "psql", "deno", "jq", "docker"];
const existsIn = (world) => (path) => (path === "/opt/homebrew/bin/brew" ? world.brewOnDisk : !world.missingApps.has(path));

function newWorld(changes = {}) {
  return {
    // The Mac: null for a computer without sw_vers, that is not a Mac.
    mac: { version: "26.5.2", arm64: true },
    nodeVersion: "25.2.0",
    missingCommands: new Set(),
    missingApps: new Set(),
    brewOnDisk: false,
    bbCli: true,
    bbVersion: "0.50.1",
    bbLatest: "0.50.1",
    bbRunning: true,
    gh: true,
    ghSignedIn: true,
    login: "alice",
    readable: new Set([FACTORY, DISCORD]),
    gitSignedIn: false,
    installed: new Map(),
    values: { "factory-views": {}, "discord-notifications": {} },
    secretsSet: new Set(),
    installFails: new Map(),
    // Plugin id → the commit BB's update check offers, as `bb plugin outdated --json` labels it.
    updates: new Map(),
    updateFails: new Map(),
    claude: { status: "ok", accountEmail: "alice@example.com", planLabel: "Max" },
    // The Codex CLI: null when it is not installed.
    codex: { version: "0.173.0", signedIn: true },
    bot: { state: "off", reason: "No bot token is set", user: null, channels: 0 },
    registry: "Set registryPath to the routing registry.json",
    jevConfigured: true,
    messages: 0,
    // The person's files: path → text.
    files: new Map(),
    projects: [],
    // Whether npi-manager's main branch has the machine check script.
    machineCheckOnMain: true,
    calls: [],
    ...changes,
  };
}

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const fail = (stderr, stdout = "") => ({ code: 1, stdout, stderr });
const json = (value) => ok(`${JSON.stringify(value, null, 2)}\n`);

function fakeRun(world) {
  return (command, args) => {
    world.calls.push([command, ...args]);
    const line = args.join(" ");
    const missing = { missing: true, code: null, stdout: "", stderr: "" };
    if (command === "sw_vers") return world.mac === null ? missing : ok(`${world.mac.version}\n`);
    if (command === "sysctl") return world.mac?.arm64 ? ok("1\n") : fail("sysctl: unknown oid 'hw.optional.arm64'");
    if (line === "--version" && world.missingCommands.has(command)) return missing;
    if (line === "--version" && command === "node") return ok(`v${world.nodeVersion}\n`);
    if (command === "codex") {
      if (world.codex === null) return missing;
      if (line === "--version") return ok(`codex-cli ${world.codex.version}\n`);
      if (line === "login status") return world.codex.signedIn ? ok("Logged in using ChatGPT\n") : fail("Not logged in");
    }
    if (line === "--version" && STACK_ONLY.includes(command)) return ok(`${command} 1.0.0\n`);
    if (command === "bb") {
      if (!world.bbCli) return { missing: true, code: null, stdout: "", stderr: "" };
      if (line === "--version") return ok(`${world.bbVersion}\n`);
      if (!world.bbRunning) return fail("bb did not respond at http://127.0.0.1:38886 after 3 attempts");
      if (line === "settings version --json") {
        return json({ currentVersion: world.bbVersion, latestVersion: world.bbLatest, updateAvailable: world.bbLatest !== world.bbVersion, installKind: "npm" });
      }
      if (line === "plugin list --json") {
        return json({ plugins: [...world.installed.values()] });
      }
      if (args[0] === "plugin" && args[1] === "install") {
        const repository = /github\.com\/(.+)\.git@/.exec(args[2])?.[1];
        const id = IDS[repository];
        if (world.installFails.has(id)) return fail("", JSON.stringify({ ok: false, error: { code: "install_failed", message: world.installFails.get(id) } }));
        world.installed.set(id, { id, status: "running", source: args[2], sourceDisplay: args[2] });
        return json({ ok: true });
      }
      if (line === "plugin outdated --json") {
        return json([...world.installed.values()].map(({ id }) => (world.updates.has(id)
          ? { id, outcome: "update-available", installed: { label: "d226ba5" }, candidate: { label: world.updates.get(id) } }
          : { id, outcome: "current", installed: { label: "8f6aacd" } })));
      }
      if (args[0] === "plugin" && args[1] === "update") {
        const id = args[2];
        if (world.updateFails.has(id)) return fail(world.updateFails.get(id));
        world.updates.delete(id);
        return ok(`Updated ${id}\n`);
      }
      if (args[0] === "plugin" && args[1] === "config") {
        const id = args[2];
        const schema = SCHEMAS[id];
        if (args.length === 4 && args[3] === "--json") {
          const values = {};
          for (const [key, spec] of Object.entries(schema)) {
            values[key] = spec.secret ? { set: world.secretsSet.has(key) } : (world.values[id][key] ?? spec.default);
          }
          return json({ ok: true, schema, values });
        }
        if (args[3] === "set") {
          const [, , , , key, raw] = args;
          const spec = schema[key];
          if (spec === undefined) return fail(`Unknown setting ${key}`);
          world.values[id][key] = spec.type === "number" ? Number(raw) : spec.type === "boolean" ? raw === "true" : raw;
          return ok();
        }
      }
      if (line === "settings usage --refresh --json") return json({ codex: { status: "unauthenticated" }, "claude-code": world.claude });
      if (line === "discord-notifications status --json") {
        return json({ enabled: true, configured: false, intake: { bot: world.bot, channels: world.bot.channels, registry: world.registry, jevConfigured: world.jevConfigured, messages: world.messages } });
      }
      if (line === "project list --json") return json(world.projects);
    }
    if (command === "gh") {
      if (!world.gh) return { missing: true, code: null, stdout: "", stderr: "" };
      if (line === "--version") return ok("gh version 2.100.0 (2026-09-03)\n");
      if (line === "auth status --hostname github.com") return world.ghSignedIn ? ok() : fail("You are not logged into any GitHub hosts. To log in, run: gh auth login");
      if (line === "api user --jq .login") return ok(`${world.login}\n`);
      if (line === "api -H Accept: application/vnd.github.raw repos/peterkimpk1/NPI-manager/contents/package.json") {
        if (!world.readable.has("peterkimpk1/NPI-manager")) return fail("gh: Not Found (HTTP 404)");
        return json({ name: "npi-manager", scripts: { "machine:status": "node scripts/dev/machine.mjs status", ...(world.machineCheckOnMain ? { "machine:preflight": "node scripts/dev/machine-preflight.mjs" } : {}) } });
      }
      if (args[0] === "api" && args[1].startsWith("repos/")) {
        const repository = args[1].slice("repos/".length);
        if (world.githubDown) return fail("error connecting to api.github.com");
        return world.readable.has(repository) ? ok(`${repository}\n`) : fail("gh: Not Found (HTTP 404)");
      }
      if (line === "auth setup-git --hostname github.com") {
        world.gitSignedIn = true;
        return ok();
      }
    }
    if (command === "git") {
      if (line === "--version") return ok("git version 2.50.1\n");
      if (args[0] === "ls-remote") return world.gitSignedIn ? ok("abc123\trefs/heads/main\n") : { code: 128, stdout: "", stderr: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" };
    }
    throw new Error(`unexpected command: ${command} ${line}`);
  };
}

/** The person's home folder, held in the world so a second run sees what the first wrote. */
function fakeDisk(world) {
  return {
    home: HOME,
    read: (path) => world.files.get(path) ?? null,
    write: (path, text) => void world.files.set(path, text),
  };
}

function runSetup(world, defaults = DEFAULTS, routingText = ROUTING) {
  const lines = [];
  const code = setup({ defaults, routingText, disk: fakeDisk(world), run: fakeRun(world), exists: existsIn(world), print: (line) => lines.push(line) });
  const output = lines.join("\n");
  const next = lines.filter((line) => line.startsWith("Next: "));
  assert.equal(next.length, 1, `exactly one next step:\n${output}`);
  return { code, output, next: next[0], calls: world.calls.splice(0) };
}

const installs = (calls) => calls.filter((call) => call[0] === "bb" && call[1] === "plugin" && call[2] === "install");
const updates = (calls) => calls.filter((call) => call[0] === "bb" && call[1] === "plugin" && call[2] === "update");
const writes = (calls) => calls.filter((call) => call[0] === "bb" && call[1] === "plugin" && call[2] === "config" && call[4] === "set");

test("a first run on a new BB installs both plugins from GitHub, writes the repository's settings through BB, and names one next step", () => {
  const world = newWorld();
  const first = runSetup(world);

  assert.equal(first.code, 0, first.output);
  assert.deepEqual(
    installs(first.calls).map((call) => call.slice(3)),
    [
      ["git:https://github.com/peterkimpk1/bb-plugin-factory.git@main", "--yes", "--json"],
      ["git:https://github.com/peterkimpk1/bb-plugin-discord-notifications.git@main", "--yes", "--json"],
    ],
  );
  // windowDays and learningMode already equal the plugin defaults; notifyStops differs, and registryPath points at the copied routing file.
  assert.deepEqual(writes(first.calls).map((call) => call.slice(3)), [
    ["discord-notifications", "set", "notifyStops", "false"],
    ["discord-notifications", "set", "registryPath", ROUTING_PATH],
  ]);
  assert.equal(world.files.get(ROUTING_PATH), ROUTING, "the routing file is copied byte for byte");
  assert.equal(world.values["discord-notifications"].notifyStops, false);
  assert.ok(first.calls.some((call) => call.join(" ") === "gh auth setup-git --hostname github.com"), "git learns to use the gh sign-in");
  assert.match(first.output, /^✓ This Mac is on the Factory's stack: macOS 26\.5\.2 on Apple silicon, Node\.js 25\.2\.0, and all 12 apps and commands\.\n✓ BB 0\.50\.1 is running\./m);
  assert.match(first.output, /✓ Signed in to GitHub as alice\. You can open both repositories\./);
  assert.match(first.output, /✓ Factory installed\./);
  assert.match(first.output, /✓ Discord Notifications installed\./);
  assert.match(first.output, /✓ Claude Code is signed in as alice@example\.com \(Max\)\./);
  assert.match(first.output, /✓ Routing file copied to ~\/\.config\/bb-factory\/registry\.json \(routing v2, 4 seats\)\./);
  assert.match(first.output, /\nThis Mac is on the setup, Parts 1 to 7 of the Factory setup guide\. Part 8, runs on npi-manager, comes after it\.$/);
  assert.equal(first.next, "Next: Create your own Discord bot and give BB its token");
  assert.match(first.output, /Paste the token only into BB: Settings → Discord Notifications → Discord bot token\./);
});

test("a second run installs nothing, writes nothing, and names the same next step", () => {
  const world = newWorld();
  const first = runSetup(world);
  const second = runSetup(world);

  assert.equal(second.code, 0, second.output);
  assert.deepEqual(installs(second.calls), []);
  assert.deepEqual(writes(second.calls), []);
  assert.ok(!second.calls.some((call) => call.join(" ").startsWith("gh auth setup-git")), "git already uses the sign-in");
  assert.match(second.output, /✓ Factory was already installed\./);
  assert.match(second.output, /✓ Discord Notifications was already installed\./);
  assert.match(second.output, /✓ Discord Notifications settings: 3 settings already as the repository sets them\./);
  assert.match(second.output, /✓ Routing file is up to date \(routing v2, 4 seats\)\./);
  assert.equal(second.next, first.next);
});


test("a later run applies the update BB found for a plugin and leaves the current one alone", () => {
  const world = newWorld();
  runSetup(world);
  world.updates.set("factory-views", "65960e8");
  const later = runSetup(world);
  assert.equal(later.code, 0);
  assert.deepEqual(updates(later.calls), [["bb", "plugin", "update", "factory-views", "--yes"]]);
  assert.deepEqual(installs(later.calls), []);
  assert.match(later.output, /Updating Factory from d226ba5 to 65960e8\. This can take a few minutes\.\n✓ Factory updated to 65960e8\./);
  assert.match(later.output, /✓ Discord Notifications was already installed\./);
  const after = runSetup(world);
  assert.deepEqual(updates(after.calls), []);
  assert.match(after.output, /✓ Factory was already installed\./);
});

test("a failed update says the plugin keeps the version it had, and the run goes on", () => {
  const world = newWorld();
  runSetup(world);
  world.updates.set("discord-notifications", "9a1b2c3");
  world.updateFails.set("discord-notifications", "Build failed: npm ci exited with 1");
  const result = runSetup(world);
  assert.equal(result.code, 0);
  assert.match(result.output, /✗ Discord Notifications did not update: Build failed: npm ci exited with 1\. It keeps the version it had\./);
  assert.match(result.output, /✓ Factory was already installed\./);
  assert.equal(result.next, "Next: Run the setup command again");
  assert.match(result.output, /✓ Claude Code is signed in/);
});

test("when BB cannot check for updates, an installed plugin is still reported as installed", () => {
  const world = newWorld();
  runSetup(world);
  const run = fakeRun(world);
  const lines = [];
  setup({ defaults: DEFAULTS, routingText: ROUTING, disk: fakeDisk(world), run: (command, args, options) => (args.join(" ") === "plugin outdated --json" ? fail("bb did not respond") : run(command, args, options)), exists: existsIn(world), print: (line) => lines.push(line) });
  assert.match(lines.join("\n"), /✓ Factory was already installed\. BB could not check it for updates this time\./);
  assert.deepEqual(updates(world.calls.splice(0)), []);
});
test("a setting the person changed is kept; one still at the plugin's own default gets the repository's value", () => {
  const world = newWorld();
  runSetup(world);
  world.values["discord-notifications"].learningMode = "off";
  world.values["discord-notifications"].notifyStops = true;
  const again = runSetup(world);

  assert.deepEqual(writes(again.calls).map((call) => call.slice(3)), [["discord-notifications", "set", "notifyStops", "false"]]);
  assert.equal(world.values["discord-notifications"].learningMode, "off");
  assert.match(again.output, /kept your learningMode \(yours: "off"; the repository's: "propose"\)/);
});

test("a computer outside the stack stops at the first check and is told so plainly", () => {
  for (const [change, problem, next] of [
    [{ mac: null }, "✗ This computer is outside the Factory's stack: it is not a Mac.", "Next: Use a Mac with Apple silicon"],
    [{ mac: { version: "15.7.1", arm64: false } }, "✗ This Mac is outside the Factory's stack: it has an Intel chip.", "Next: Use a Mac with Apple silicon"],
    [{ mac: { version: "13.7.4", arm64: true } }, "✗ This Mac runs macOS 13.7.4, and the Factory's stack needs macOS 14 or newer.", "Next: Update macOS"],
  ]) {
    const result = runSetup(newWorld(change));
    assert.equal(result.code, 1);
    assert.ok(result.output.includes(`\n${problem}\n`), result.output);
    assert.equal(result.next, next);
    assert.deepEqual(result.calls.filter((call) => !["sw_vers", "sysctl"].includes(call[0])), [], "nothing else is asked");
  }
  const intel = runSetup(newWorld({ mac: { version: "15.7.1", arm64: false } }));
  assert.match(intel.output, /a Mac with Apple silicon \(M1 or newer\) on macOS 14 or newer, set up like Peter's/);
});

test("a Mac missing parts of the stack is told every missing part and the Homebrew lines that add them", () => {
  const world = newWorld({
    nodeVersion: "20.11.1",
    missingCommands: new Set(["supabase", "psql", "deno", "docker"]),
    missingApps: new Set(["/Applications/Docker.app", "/Applications/Google Chrome.app"]),
  });
  const result = runSetup(world);
  assert.equal(result.code, 1);
  assert.match(result.output, /✗ This Mac is outside the Factory's stack\. Missing: Docker Desktop, Google Chrome, Node\.js 22 or newer \(this Mac has v20\.11\.1\), Supabase CLI, PostgreSQL client, Deno and the docker command\./);
  assert.equal(result.next, "Next: Install what is missing from the stack");
  const detail = result.output.split("Next: Install what is missing from the stack\n")[1].split("\n");
  assert.deepEqual(detail, [
    "  In Terminal, run: brew install node supabase/tap/supabase postgresql@17 deno",
    "  Then run: brew link --force postgresql@17",
    "  In Terminal, run: brew install --cask docker-desktop google-chrome",
    "  Open Docker Desktop once and accept its terms. That adds the docker command.",
    "  “What you need before you start” in the Factory setup guide lists the whole stack.",
    "  Then run the setup command again.",
    "",
    "This Mac is on the setup, Parts 1 to 7 of the Factory setup guide. Part 8, runs on npi-manager, comes after it.",
  ]);
  assert.ok(!result.calls.some((call) => call[0] === "bb"), "BB is not asked until the Mac is on the stack");
});

test("Homebrew missing sends the person to the guide, and Homebrew off the PATH says so", () => {
  const notInstalled = runSetup(newWorld({ missingCommands: new Set(["brew", "git"]) }));
  assert.match(notInstalled.output, /Missing: Homebrew and git\./);
  assert.match(notInstalled.output, /\n  Follow “Install Homebrew” in the Factory setup guide\.\n/);
  const offPath = runSetup(newWorld({ missingCommands: new Set(["brew"]), brewOnDisk: true }));
  assert.match(offPath.output, /Homebrew is installed, but Terminal cannot find it\. Do the last part of “Install Homebrew” in the Factory setup guide\./);
});

test("the stack in defaults.json says how each part is installed", () => {
  assert.equal(DEFAULTS.stack.macos, 14);
  assert.deepEqual(DEFAULTS.stack.apps.map((app) => app.name), ["BB", "Docker Desktop", "Google Chrome"]);
  assert.deepEqual(DEFAULTS.stack.commands.map((entry) => entry.command), ["brew", "git", "gh", "node", "supabase", "psql", "deno", "jq", "docker"]);
  const broken = structuredClone(DEFAULTS_JSON);
  delete broken.stack.commands[2].formula;
  assert.throws(() => parseDefaults(broken), /stack\.commands\[2\] must say how it is installed/);
});

test("without a working BB it stops before installing anything, and says what to do", () => {
  for (const [change, next, detail] of [
    [{ bbCli: false }, "Next: Install the bb command", /Settings → General → Command line/],
    [{ bbRunning: false }, "Next: Open BB", /Open the BB app/],
    [{ bbVersion: "0.46.9", bbLatest: "0.50.1" }, "Next: Update BB", /needs 0\.47\.0 or newer/],
  ]) {
    const result = runSetup(newWorld(change));
    assert.equal(result.code, 1);
    assert.equal(result.next, next);
    assert.match(result.output, detail);
    assert.deepEqual(installs(result.calls), []);
    assert.ok(!result.calls.some((call) => call[0] === "gh" && call[1] !== "--version"), "GitHub is not asked before BB answers");
  }
});

test("a newer BB is mentioned but does not stop the setup", () => {
  const result = runSetup(newWorld({ bbLatest: "0.51.0" }));
  assert.equal(result.code, 0);
  assert.match(result.output, /✓ BB 0\.50\.1 is running\. BB 0\.51\.0 is available in Settings → Updates\./);
});

test("without GitHub access it stops and names what is missing", () => {
  const signedOut = runSetup(newWorld({ ghSignedIn: false }));
  assert.equal(signedOut.next, "Next: Sign in to GitHub");
  assert.match(signedOut.output, /gh auth login/);

  const noGh = runSetup(newWorld({ gh: false }));
  assert.equal(noGh.next, "Next: Install what is missing from the stack");
  assert.match(noGh.output, /✗ This Mac is outside the Factory's stack\. Missing: GitHub CLI\.\n/);
  assert.match(noGh.output, /In Terminal, run: brew install gh\n/);

  const closed = runSetup(newWorld({ readable: new Set([FACTORY]) }));
  assert.equal(closed.code, 1);
  assert.equal(closed.next, "Next: Ask Peter for access");
  assert.match(closed.output, /✗ Your GitHub account alice cannot open peterkimpk1\/bb-plugin-discord-notifications\./);
  assert.match(closed.output, /Send Peter your GitHub user name \(alice\)/);
  for (const result of [signedOut, noGh, closed]) assert.deepEqual(installs(result.calls), []);
});

test("git that still cannot use the GitHub sign-in after gh auth setup-git stops the setup", () => {
  const world = newWorld();
  const run = fakeRun(world);
  const stubborn = (command, args, options) => {
    if (command === "gh" && args[0] === "auth" && args[1] === "setup-git") {
      world.calls.push([command, ...args]);
      return ok();
    }
    return run(command, args, options);
  };
  const lines = [];
  const code = setup({ defaults: DEFAULTS, routingText: ROUTING, disk: fakeDisk(world), run: stubborn, exists: existsIn(world), print: (line) => lines.push(line) });
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /✗ Git cannot download peterkimpk1\/bb-plugin-factory \(main\) and peterkimpk1\/bb-plugin-discord-notifications \(main\)\./);
  assert.ok(lines.includes("Next: Let git use your GitHub sign-in"));
  assert.equal(world.calls.filter((call) => call[1] === "auth" && call[2] === "setup-git").length, 1);
  assert.deepEqual(installs(world.calls), []);
});

test("a failed install is reported in plain words, the other plugin still installs, and the run ends with code 1", () => {
  const world = newWorld({ installFails: new Map([["discord-notifications", "Build failed: npm ci exited with 1"]]) });
  const result = runSetup(world);
  assert.equal(result.code, 1);
  assert.match(result.output, /✓ Factory installed\./);
  assert.match(result.output, /✗ Discord Notifications did not install: Build failed: npm ci exited with 1/);
  assert.equal(result.next, "Next: Run the setup command again");
  assert.deepEqual(writes(result.calls), [], "settings wait until every plugin is in");
});

test("a plugin that is installed but turned off is named, with where to turn it on", () => {
  const world = newWorld();
  runSetup(world);
  world.installed.get("factory-views").status = "disabled";
  const result = runSetup(world);
  assert.match(result.output, /✗ Factory is installed but disabled\./);
  assert.equal(result.next, "Next: Check Factory in BB");
  assert.match(result.output, /Settings → Installed plugins, find Factory and turn it on/);
});

test("the Claude login, as BB reports it, decides the next step before the Discord bot", () => {
  for (const [claude, next, detail] of [
    [{ status: "unauthenticated" }, "Next: Sign in to Claude Code", /Settings → General and choose Show setup guide\.\n  Next to Claude Code, choose Sign in/],
    [{ status: "not_installed" }, "Next: Install Claude Code", /Settings → General and choose Show setup guide\.\n  Next to Claude Code, choose Install\./],
    [{ status: "error", message: "Claude Code could not read this account's plan usage." }, "Next: Check Claude Code in BB", /could not read this account's plan usage/],
  ]) {
    const result = runSetup(newWorld({ claude }));
    assert.equal(result.code, 0);
    assert.equal(result.next, next);
    assert.match(result.output, detail);
  }
});

test("the Discord bot's state picks the step after the token: the channel, then a first message", () => {
  const noChannel = runSetup(newWorld({ bot: { state: "ready", reason: null, user: "alice-factory", channels: 0 } }));
  assert.equal(noChannel.next, "Next: Add your Discord channel in BB");
  assert.match(noChannel.output, /✗ Your bot alice-factory is connected but reads no channel yet\./);

  const ready = runSetup(newWorld({ registry: "v2 with 4 seats", bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } }));
  assert.equal(ready.next, "Next: Send your bot a first message");
  assert.match(ready.output, /✓ Your bot alice-factory is connected and reads 1 channel\./);
  assert.match(ready.output, /send: fix the typo on the login page #dry\n/);

  // A bot that cannot read its routing file answers "No route" and records nothing, so it is a step, not a loop.
  const unrouted = runSetup(newWorld({ registry: "Routing registry: ENOENT: no such file", bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } }));
  assert.match(unrouted.output, /✗ Your bot alice-factory cannot read its routing file: Routing registry: ENOENT: no such file\./);
  assert.equal(unrouted.next, "Next: Fix the routing file");
  assert.match(unrouted.output, /If you edited ~\/\.config\/bb-factory\/registry\.json, delete it\./);

  const intent = runSetup(newWorld({ bot: { state: "stopped", reason: "The Message Content intent is not enabled for this bot in the Discord developer portal (close 4014)", user: null, channels: 1 } }));
  assert.equal(intent.next, "Next: Fix your Discord bot");
  assert.match(intent.output, /Message Content intent is not enabled/);
});

test("the routing file: a later run updates a copy nobody changed, keeps one the person edited, and says which", () => {
  const world = newWorld();
  runSetup(world);
  const newer = ROUTING.replace('"version": 2', '"version": 3');
  assert.notEqual(newer, ROUTING);

  const updated = runSetup(world, DEFAULTS, newer);
  assert.match(updated.output, /✓ Routing file updated to the repository's \(routing v3, 4 seats\)\./);
  assert.equal(world.files.get(ROUTING_PATH), newer);

  const edited = newer.replace('"effort": "high"', '"effort": "xhigh"');
  assert.notEqual(edited, newer);
  world.files.set(ROUTING_PATH, edited);
  const kept = runSetup(world, DEFAULTS, newer.replace('"version": 3', '"version": 4'));
  assert.match(kept.output, /✓ Kept your edited routing file at ~\/\.config\/bb-factory\/registry\.json; the repository's \(routing v4, 4 seats\) is different\. To use the repository's, delete yours and run the setup again\./);
  assert.equal(world.files.get(ROUTING_PATH), edited, "never overwritten silently");
  assert.deepEqual(writes(kept.calls), []);
});

test("a copy that already matches is left alone, and a routing path the person chose is kept", () => {
  const world = newWorld();
  world.files.set(ROUTING_PATH, ROUTING);
  world.values["discord-notifications"].registryPath = "/Users/alice/routing/mine.json";
  const result = runSetup(world);
  assert.match(result.output, /✓ Routing file is up to date \(routing v2, 4 seats\)\./);
  assert.match(result.output, /kept your registryPath \(yours: "\/Users\/alice\/routing\/mine\.json"; the repository's: "\/Users\/alice\/\.config\/bb-factory\/registry\.json"\)/);
  assert.equal(world.values["discord-notifications"].registryPath, "/Users/alice/routing/mine.json");
});

test("without the routing file the setup says so, sets no routing path, and still checks the rest", () => {
  const world = newWorld();
  const result = runSetup(world, DEFAULTS, null);
  assert.match(result.output, /✗ The setup's routing file \(setup\/registry\.json\) is missing or damaged\./);
  assert.ok(!writes(result.calls).some((call) => call[5] === "registryPath"));
  assert.equal(world.files.size, 0);
  assert.match(result.output, /✓ Claude Code is signed in/);
  assert.equal(result.next, "Next: Run the setup command again");
});

test("a missing Jev key is a note with where to paste Peter's key, never a step that holds the person up", () => {
  const world = newWorld({ jevConfigured: false, registry: "v2 with 4 seats", bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } });
  const result = runSetup(world);
  assert.match(result.output, /\n• The Jev key is not set, so your bot routes only a message that names its kind of work, such as #ui\. Peter sends you the key himself; paste it only into BB: Settings → Discord Notifications → TypeSafe API key for Jev\.\n/);
  assert.equal(result.next, "Next: Send your bot a first message");
  assert.match(result.output, /send: fix the typo on the login page #ui #dry\n/, "without Jev the first message names its kind of work");
  assert.doesNotMatch(runSetup(newWorld({ registry: "v2 with 4 seats", bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } })).output, /Jev key/);
});

const answered = (changes = {}) => newWorld({ registry: "v2 with 4 seats", messages: 2, bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 }, ...changes });
const NPI = { name: "npi-manager", gitRemoteUrl: "https://github.com/peterkimpk1/NPI-manager.git" };

test("once the bot has answered, the setup is done and the next steps are Part 8's: access, the project, Codex, the machine check", () => {
  const noAccess = runSetup(answered());
  assert.match(noAccess.output, /✓ Your bot alice-factory is connected and reads 1 channel, and has read 2 messages there\./);
  assert.match(noAccess.output, /✗ Your GitHub account cannot open peterkimpk1\/NPI-manager yet\./);
  assert.equal(noAccess.next, "Next: Part 8, when Peter says so: Ask Peter for access to npi-manager");
  assert.match(noAccess.output, /\nThis Mac is past the setup and on Part 8 of the Factory setup guide: runs on npi-manager\. Start it when Peter says so\.$/);

  const readable = new Set([FACTORY, DISCORD, "peterkimpk1/NPI-manager"]);
  const noProject = runSetup(answered({ readable }));
  assert.equal(noProject.next, "Next: Part 8, when Peter says so: Add npi-manager to BB");
  assert.match(noProject.output, /In Terminal, run: gh repo clone peterkimpk1\/NPI-manager ~\/Projects\/npi-manager\n  In BB, open Settings → Projects → Add a project/);

  const noCodex = runSetup(answered({ readable, projects: [NPI], codex: null }));
  assert.match(noCodex.output, /✓ You can open peterkimpk1\/NPI-manager, and npi-manager is a project in your BB\./);
  assert.equal(noCodex.next, "Next: Part 8, when Peter says so: Install the Codex CLI and sign in");
  assert.match(noCodex.output, /\n  In Terminal, run: npm install -g @openai\/codex@0\.173\.0\n  In Terminal, run: codex login\n/);

  const signedOut = runSetup(answered({ readable, projects: [NPI], codex: { version: "0.173.0", signedIn: false } }));
  assert.equal(signedOut.next, "Next: Part 8, when Peter says so: Sign in to Codex");
  assert.doesNotMatch(signedOut.output, /npm install/);

  const ready = runSetup(answered({ readable, projects: [{ ...NPI, name: "NPI" }] }));
  assert.match(ready.output, /✓ Codex CLI 0\.173\.0 is signed in\./);
  assert.match(ready.output, /✓ npi-manager's machine check \(npm run machine:preflight\) is ready\./);
  assert.equal(ready.next, "Next: Part 8, when Peter says so: Check this Mac for runs");
  assert.match(ready.output, /In BB, start a new thread in NPI, in a new worktree, and send: Run npm run machine:preflight and tell me what it says\./);

  const other = runSetup(answered({ readable, projects: [NPI], codex: { version: "0.172.0", signedIn: true } }));
  assert.match(other.output, /• This setup was written for Codex CLI 0\.173\.0\. The machine check says whether npi-manager accepts 0\.172\.0/);
  assert.equal(other.next, "Next: Part 8, when Peter says so: Check this Mac for runs");

  // Until the machine check is on npi-manager's main branch, Part 8 waits for Peter instead of sending the person to a script that is not there.
  const early = runSetup(answered({ readable, projects: [NPI], machineCheckOnMain: false }));
  assert.match(early.output, /✗ npi-manager's machine check \(npm run machine:preflight\) is not in its main branch yet\./);
  assert.equal(early.next, "Next: Part 8, when Peter says so: Wait for Peter to say the machine check is ready");
  assert.doesNotMatch(early.output, /send: Run npm run machine:preflight/);
});

test("a Codex CLI that prints no version is named in one line, never its raw output", () => {
  const world = answered({ readable: new Set([FACTORY, DISCORD, "peterkimpk1/NPI-manager"]), projects: [NPI], codex: { version: "dev build\nline two", signedIn: true } });
  const result = runSetup(world);
  assert.match(result.output, /✓ Codex CLI codex-cli dev build is signed in\./);
  assert.doesNotMatch(result.output, /line two/);
});

test("Part 8 waits for the setup: nothing about npi-manager is asked while a setup step is open", () => {
  for (const world of [answered({ claude: { status: "unauthenticated" } }), newWorld({ registry: "v2 with 4 seats", bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } })]) {
    const result = runSetup(world);
    assert.ok(!result.calls.some((call) => call.join(" ").includes("NPI-manager") || call[0] === "codex" || call.join(" ") === "bb project list --json"), result.output);
    assert.match(result.output, /This Mac is on the setup, Parts 1 to 7/);
  }
});

test("a project's GitHub remote is recognised however it is written", () => {
  for (const url of ["https://github.com/peterkimpk1/NPI-manager.git", "git@github.com:peterkimpk1/NPI-manager.git", "https://github.com/PeterKimPK1/npi-manager/", "ssh://git@github.com/peterkimpk1/NPI-manager"]) {
    assert.equal(githubRepository(url), "peterkimpk1/npi-manager", url);
  }
  assert.equal(githubRepository("https://gitlab.com/peterkimpk1/NPI-manager.git"), null);
  assert.equal(githubRepository(null), null);
});

test("the defaults' routing file and project are checked when read", () => {
  assert.deepEqual(DEFAULTS.routing, { file: "registry.json", installTo: ".config/bb-factory/registry.json", plugin: "discord-notifications", setting: "registryPath" });
  for (const [change, error] of [
    [{ installTo: "../elsewhere/registry.json" }, /routing\.installTo must be a path under the home folder/],
    [{ installTo: "/etc/registry.json" }, /routing\.installTo must be a path under the home folder/],
    [{ file: "../server.ts" }, /routing\.file must be a \.json file name in setup\//],
    [{ plugin: "trail" }, /routing\.plugin must be one of the plugins/],
    [{ setting: "typesafeApiKey" }, /routing\.setting must name a plain setting/],
  ]) {
    assert.throws(() => parseDefaults({ ...DEFAULTS_JSON, routing: { ...DEFAULTS_JSON.routing, ...change } }), error);
  }
  assert.throws(() => parseDefaults({ ...DEFAULTS_JSON, project: { ...DEFAULTS_JSON.project, codex: "latest" } }), /project\.codex must be the Codex CLI version/);
  const registry = JSON.parse(ROUTING);
  assert.ok(Object.keys(registry.seats).length > 0 && registry.work !== undefined, "the routing file is a routing registry");
});

test("the routing file is the four-bucket registry (NM-3756): four work types, Neon seats with Claude fallbacks, no effort floor", () => {
  const registry = JSON.parse(ROUTING);
  assert.equal(registry.version, 2);
  assert.match(registry.source, /NM-3756/);
  assert.equal(registry.effortFloor, undefined, "every effort level is allowed");
  assert.deepEqual(registry.work, { ui: ["ui-author"], "complex-backend": ["hard-backend"], "long-horizon": ["lead"], general: ["general"] });
  assert.equal(registry.questionWork, "general");
  const seat = (name) => {
    const { provider, model, effort, effortMode, fallbacks } = registry.seats[name];
    return { provider, model, effort, effortMode, fallbacks: fallbacks?.map((f) => `${f.provider} ${f.model} ${f.effort}`) };
  };
  assert.deepEqual(Object.keys(registry.seats), ["ui-author", "hard-backend", "lead", "general"]);
  const opus = { provider: "claude-code", model: "claude-opus-5-5", effort: "high", effortMode: undefined, fallbacks: undefined };
  assert.deepEqual(seat("ui-author"), opus);
  assert.deepEqual(seat("general"), opus);
  const neon = { provider: "acp-antigravity", model: "gemini-4-neon-high", effort: "medium", effortMode: "model-default" };
  assert.deepEqual(seat("hard-backend"), { ...neon, fallbacks: ["claude-code claude-opus-5-5 high"] });
  assert.deepEqual(seat("lead"), { ...neon, fallbacks: ["claude-code claude-fable-5-2 high"] });
  for (const [name, { pool }] of Object.entries(registry.seats)) assert.ok(registry.pools[pool], `seat ${name} draws from a named pool`);
});

test("it never passes a secret setting to BB and never prints a credential", () => {
  const leaked = "ghp_0123456789abcdefghijABCDEFGHIJ012345";
  const botToken = "MTIzNDU2Nzg5MDEyMzQ1Njc4.GaBcDe.abcdefghijklmnopqrstuvwxyz0123456789AB";
  const world = newWorld({
    secretsSet: new Set(["discordBotToken"]),
    installFails: new Map([["factory-views", `fatal: Authentication failed for 'https://x-access-token:${leaked}@github.com/peterkimpk1/bb-plugin-factory.git/' (${botToken})`]]),
  });
  const result = runSetup(world);
  assert.ok(!result.output.includes(leaked));
  assert.ok(!result.output.includes(botToken));
  assert.match(result.output, /https:\/\/\[hidden\]@github\.com/);
  for (const call of world.calls.concat(result.calls)) for (const key of SECRET_KEYS) assert.ok(!(call[4] === "set" && call[5] === key), `set ${key}`);

  assert.throws(() => parseDefaults({ ...DEFAULTS_JSON, plugins: [{ ...DEFAULTS_JSON.plugins[1], settings: { discordBotToken: "x" } }] }), /looks like a credential/);
  assert.equal(redact("token ghs_abcdefghijklmnopqrstuvwxyz and sk-ant-abcdefghijklmnopqrstuvwx"), "token [hidden] and [hidden]");
});

test("the defaults: the minimum BB covers the Factory's own engines, and --ref moves only the Factory", () => {
  const engines = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines.bb;
  const floor = /^>=\s*(\d+)\.(\d+)(?:\.(\d+))?$/.exec(engines);
  assert.ok(floor, `engines.bb is a lower bound: ${engines}`);
  assert.ok(atLeast(DEFAULTS.minimumVersion, `${floor[1]}.${floor[2]}.${floor[3] ?? 0}`));
  assert.deepEqual(DEFAULTS.plugins.map((plugin) => plugin.id), ["factory-views", "discord-notifications"]);

  const branch = parseDefaults(DEFAULTS_JSON, "feat/NM-3456-bootstrap");
  assert.deepEqual(branch.plugins.map(gitSource), [
    "git:https://github.com/peterkimpk1/bb-plugin-factory.git@feat/NM-3456-bootstrap",
    "git:https://github.com/peterkimpk1/bb-plugin-discord-notifications.git@main",
  ]);
});

test("the setup starts when Node is given its path through a symlink or with a doubled slash, as macOS's $TMPDIR gives it", () => {
  const source = fileURLToPath(new URL("../setup/bootstrap.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "factory-setup-start-"));
  try {
    mkdirSync(join(dir, "real"));
    copyFileSync(source, join(dir, "real", "bootstrap.mjs"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
    for (const path of [join(dir, "real", "bootstrap.mjs"), `${dir}//real/bootstrap.mjs`, join(dir, "link", "bootstrap.mjs")]) {
      // --ref without a branch is refused by main() before it reads anything.
      const result = spawnSync(process.execPath, [path, "--ref"], { encoding: "utf8" });
      assert.equal(result.status, 2, `main() ran for ${path}`);
      assert.match(result.stderr, /--ref needs a branch name\./);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the shell entry stops off the stack and explains a missing gh or Node.js in plain words", (t) => {
  if (existsSync("/usr/bin/node") || existsSync("/bin/node") || existsSync("/usr/bin/gh")) {
    t.skip("this machine has node or gh in /usr/bin");
    return;
  }
  const script = fileURLToPath(new URL("../setup/bootstrap.sh", import.meta.url));
  const bin = mkdtempSync(join(tmpdir(), "factory-setup-test-"));
  try {
    const noGh = spawnSync("/bin/sh", [script], { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: bin } });
    assert.equal(noGh.status, 1);
    assert.match(noGh.stderr, /This Mac is outside the Factory's stack: the GitHub CLI \(gh\) is not installed\. Follow “What you need before you start”/);

    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "gh"), 0o755);
    const noNode = spawnSync("/bin/sh", [script], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: bin } });
    assert.equal(noNode.status, 1);
    assert.match(noNode.stderr, /This Mac is outside the Factory's stack: Node\.js is not installed/);

    writeFileSync(join(bin, "sysctl"), "#!/bin/sh\necho 'sysctl: unknown oid' >&2\nexit 1\n");
    chmodSync(join(bin, "sysctl"), 0o755);
    const intel = spawnSync("/bin/sh", [script], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: bin } });
    assert.equal(intel.status, 1);
    assert.match(intel.stderr, /This computer is outside the Factory's stack: the setup runs only on a Mac with Apple silicon \(M1 or newer\)/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
