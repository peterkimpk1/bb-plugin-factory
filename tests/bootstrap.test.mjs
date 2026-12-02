// The setup command's checks and its second run, against a fake bb, gh and
// git that answer the way BB 0.50 and gh 2.100 do. Nothing here starts BB or
// reaches GitHub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { atLeast, gitSource, parseDefaults, redact, setup } from "../setup/bootstrap.mjs";

const DEFAULTS_JSON = JSON.parse(readFileSync(new URL("../setup/defaults.json", import.meta.url), "utf8"));
const DEFAULTS = parseDefaults(DEFAULTS_JSON);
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
    typesafeApiKey: { type: "string", label: "TypeSafe API key for Jev", secret: true },
    discordBotToken: { type: "string", label: "Discord bot token", secret: true },
  },
};
const IDS = { [FACTORY]: "factory-views", [DISCORD]: "discord-notifications" };

function newWorld(changes = {}) {
  return {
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
    bot: { state: "off", reason: "No bot token is set", user: null, channels: 0 },
    registry: "Set registryPath to the routing registry.json",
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
        return json({ enabled: true, configured: false, intake: { bot: world.bot, channels: world.bot.channels, registry: world.registry } });
      }
    }
    if (command === "gh") {
      if (!world.gh) return { missing: true, code: null, stdout: "", stderr: "" };
      if (line === "--version") return ok("gh version 2.100.0 (2026-09-03)\n");
      if (line === "auth status --hostname github.com") return world.ghSignedIn ? ok() : fail("You are not logged into any GitHub hosts. To log in, run: gh auth login");
      if (line === "api user --jq .login") return ok(`${world.login}\n`);
      if (args[0] === "api" && args[1].startsWith("repos/")) {
        const repository = args[1].slice("repos/".length);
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

function runSetup(world, defaults = DEFAULTS) {
  const lines = [];
  const code = setup({ defaults, run: fakeRun(world), print: (line) => lines.push(line) });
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
  // windowDays and learningMode already equal the plugin defaults; only notifyStops differs.
  assert.deepEqual(writes(first.calls).map((call) => call.slice(3)), [["discord-notifications", "set", "notifyStops", "false"]]);
  assert.equal(world.values["discord-notifications"].notifyStops, false);
  assert.ok(first.calls.some((call) => call.join(" ") === "gh auth setup-git --hostname github.com"), "git learns to use the gh sign-in");
  assert.match(first.output, /✓ BB 0\.50\.1 is running\./);
  assert.match(first.output, /✓ Signed in to GitHub as alice\. You can open both repositories\./);
  assert.match(first.output, /✓ Factory installed\./);
  assert.match(first.output, /✓ Discord Notifications installed\./);
  assert.match(first.output, /✓ Claude Code is signed in as alice@example\.com \(Max\)\./);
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
  assert.match(second.output, /✓ Discord Notifications settings: 2 settings already as the repository sets them\./);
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
  setup({ defaults: DEFAULTS, run: (command, args, options) => (args.join(" ") === "plugin outdated --json" ? fail("bb did not respond") : run(command, args, options)), print: (line) => lines.push(line) });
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
    assert.ok(!result.calls.some((call) => call[0] === "gh"), "GitHub is not asked before BB answers");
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
  assert.equal(noGh.next, "Next: Install the GitHub command");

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
  const code = setup({ defaults: DEFAULTS, run: stubborn, print: (line) => lines.push(line) });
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

  const ready = runSetup(newWorld({ bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } }));
  assert.equal(ready.next, "Next: Send your bot a first message");
  assert.match(ready.output, /✓ Your bot alice-factory is connected and reads 1 channel\./);
  assert.match(ready.output, /the reply says “No route”/);

  const routed = runSetup(newWorld({ registry: "v3 with 6 seats", bot: { state: "ready", reason: null, user: "alice-factory", channels: 1 } }));
  assert.doesNotMatch(routed.output, /No route/);

  const intent = runSetup(newWorld({ bot: { state: "stopped", reason: "The Message Content intent is not enabled for this bot in the Discord developer portal (close 4014)", user: null, channels: 1 } }));
  assert.equal(intent.next, "Next: Fix your Discord bot");
  assert.match(intent.output, /Message Content intent is not enabled/);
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

test("the shell entry explains a missing gh or Node.js in plain words", (t) => {
  if (existsSync("/usr/bin/node") || existsSync("/bin/node") || existsSync("/usr/bin/gh")) {
    t.skip("this machine has node or gh in /usr/bin");
    return;
  }
  const script = fileURLToPath(new URL("../setup/bootstrap.sh", import.meta.url));
  const bin = mkdtempSync(join(tmpdir(), "factory-setup-test-"));
  try {
    const noGh = spawnSync("/bin/sh", [script], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: bin } });
    assert.equal(noGh.status, 1);
    assert.match(noGh.stderr, /The GitHub command \(gh\) is not installed/);

    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "gh"), 0o755);
    const noNode = spawnSync("/bin/sh", [script], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: bin } });
    assert.equal(noNode.status, 1);
    assert.match(noNode.stderr, /Node\.js is not installed/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
