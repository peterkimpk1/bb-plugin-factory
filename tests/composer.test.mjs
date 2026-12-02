// The message box: the only thing the plugin sends. On a fake host: a submit
// sends once to the thread on screen, a double submit sends once, a changed
// selection never redirects a draft, a failed or unknown send keeps the draft
// and says so, and nothing else in the plugin can reach the send.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const { createComposer, sameMessage, sendFailure, sendTarget } = await import("../src/ui/composer.ts");

/** A fake host send: records each call and answers when the test says. */
function fakeSend() {
  const calls = [];
  const send = (args) =>
    new Promise((resolve, reject) => {
      calls.push({ ...args, resolve, reject });
    });
  return { calls, send };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
function composerWith(send, options = {}) {
  let key = 0;
  return createComposer({ send, newKey: () => `key-${++key}`, now: () => 1_000, ...options });
}

test("a submit sends the draft once, to the thread it was typed for, as typed", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send);
  composer.edit("thr_lead", "Coordinate the merge queue", "  Merge #2871 when green.\nThen tell me.  ");
  const done = composer.submit("thr_lead");
  assert.deepEqual(host.calls.map(({ threadId, text, key }) => ({ threadId, text, key })), [{ threadId: "thr_lead", text: "Merge #2871 when green.\nThen tell me.", key: "key-1" }]);
  assert.equal(composer.draft("thr_lead").state.kind, "sending");
  assert.deepEqual(composer.outgoing("thr_lead").map((entry) => entry.state), ["sending"]);
  host.calls[0].resolve({ delivery: "queued" });
  await done;
  assert.equal(composer.draft("thr_lead"), null, "the box clears once BB has it");
  assert.deepEqual(composer.outgoing("thr_lead").map((entry) => entry.state), ["queued"], "BB said it queued, and the row says so");
});

test("a double submit, or a submit while sending, sends once", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send);
  composer.edit("thr_lead", "Lead", "Ship it.");
  const first = composer.submit("thr_lead");
  const second = composer.submit("thr_lead");
  composer.edit("thr_lead", "Lead", "Ship it twice.");
  assert.equal(host.calls.length, 1);
  assert.equal(composer.draft("thr_lead").text, "Ship it.", "the box is locked while it sends");
  host.calls[0].resolve({ delivery: "sent" });
  await Promise.all([first, second]);
  assert.equal(host.calls.length, 1);
});

test("the box says where a message goes: the selected agent, its model and its permission mode", () => {
  const agents = {
    thr_lead: { threadId: "thr_lead", title: "Lead", model: "claude-opus-5-5", permission: "full" },
    thr_build: { threadId: "thr_build", title: "Build: import errors", model: "gpt-6.2-sol", permission: "accept-edits" },
    thr_new: { threadId: "thr_new", title: "Fresh agent", model: null, permission: null },
  };
  assert.equal(sendTarget(agents.thr_lead), "Sends to Lead · Opus 5.5 · Full access");
  // Choosing another agent changes the label with it.
  assert.equal(sendTarget(agents.thr_build), "Sends to Build: import errors · GPT-6.2 Sol · Accept edits");
  // What the index does not know is said, not left out or guessed.
  assert.equal(sendTarget(agents.thr_new), "Sends to Fresh agent · model unknown · permission unknown");
});

test("the index keeps each agent's latest permission mode for that label", async () => {
  const { deriveActivity, slimEvent } = await import("../src/events.ts");
  const request = (seq, permissionMode) => ({ seq, type: "client/turn/requested", createdAt: seq, data: { initiator: "user", input: [{ type: "text", text: "go" }], execution: { model: "claude-opus-5-5", permissionMode } } });
  const slim = [request(1, "accept-edits"), request(2, "full"), request(3, undefined)].map((event) => slimEvent(event, { hasParent: false }));
  assert.equal(deriveActivity("thr_lead", slim, true).permission, "full");
  assert.equal(deriveActivity("thr_lead", [slim[2]], true).permission, null);
});

test("an empty or whitespace message does not send", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send);
  await composer.submit("thr_lead");
  composer.edit("thr_lead", "Lead", " \n\t ");
  await composer.submit("thr_lead");
  assert.equal(host.calls.length, 0);
});

test("a changed selection never redirects a draft", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send);
  composer.edit("thr_lead", "Lead", "For the lead.");
  // The person picks another agent: that agent's box is its own, empty.
  assert.equal(composer.draft("thr_build"), null);
  composer.edit("thr_build", "Build", "For the builder.");
  const sending = composer.submit("thr_build");
  assert.deepEqual(host.calls.map((call) => [call.threadId, call.text]), [["thr_build", "For the builder."]]);
  host.calls[0].resolve({ delivery: "sent" });
  await sending;
  // Back on the lead: its draft waited there, under the title it was typed for.
  assert.deepEqual({ ...composer.draft("thr_lead"), state: composer.draft("thr_lead").state.kind }, { threadId: "thr_lead", title: "Lead", text: "For the lead.", state: "editing" });
  // A rename of the agent while typing does not change where the draft goes or what it says it is for.
  composer.edit("thr_lead", "Lead (renamed)", "For the lead, still.");
  assert.equal(composer.draft("thr_lead").title, "Lead");
});

test("a send BB refuses keeps the draft and says why", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send);
  composer.edit("thr_archived", "Old work", "Are you there?");
  const done = composer.submit("thr_archived");
  host.calls[0].reject(Object.assign(new Error("Thread is archived"), { status: 409 }));
  await done;
  const draft = composer.draft("thr_archived");
  assert.deepEqual(draft.state, { kind: "failed", error: "Thread is archived" });
  assert.equal(draft.text, "Are you there?");
  assert.deepEqual(composer.outgoing("thr_archived"), [], "nothing claims it was sent");
});

test("an unknown outcome keeps the draft, says so, and is never resent by itself", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send);
  composer.edit("thr_lead", "Lead", "Hello?");
  const done = composer.submit("thr_lead");
  host.calls[0].reject(new TypeError("fetch failed"));
  await done;
  assert.deepEqual(composer.draft("thr_lead").state, { kind: "unknown", key: "key-1", error: "fetch failed" });
  assert.deepEqual(composer.outgoing("thr_lead").map((entry) => entry.state), ["unknown"]);
  await tick();
  assert.equal(host.calls.length, 1, "no resend");

  // The index shows it arrived after all: the row gives way and the draft clears.
  composer.reconcile("thr_lead", [{ at: 1_500, fromPeter: true, text: "Hello?", cut: false }]);
  assert.equal(composer.draft("thr_lead"), null);
  assert.deepEqual(composer.outgoing("thr_lead"), []);
});

test("a send with no answer in time reads as unknown, and a late answer still lands", async () => {
  const host = fakeSend();
  const composer = composerWith(host.send, { timeoutMs: 5 });
  composer.edit("thr_lead", "Lead", "Status?");
  await composer.submit("thr_lead");
  assert.equal(composer.draft("thr_lead").state.kind, "unknown");
  assert.deepEqual(composer.outgoing("thr_lead").map((entry) => entry.state), ["unknown"]);
  host.calls[0].resolve({ delivery: "sent" });
  await tick();
  assert.equal(composer.draft("thr_lead"), null, "BB answered after all: it has the message");
  assert.deepEqual(composer.outgoing("thr_lead").map((entry) => entry.state), ["sent"]);
  assert.equal(host.calls.length, 1);
});

test("an answered error is a failure; no answer is unknown", () => {
  assert.equal(sendFailure(Object.assign(new Error("Thread not found"), { status: 404 })).kind, "failed");
  assert.equal(sendFailure(Object.assign(new Error("Machine is disconnected"), { code: "conflict" })).kind, "failed");
  assert.equal(sendFailure(new TypeError("Failed to fetch")).kind, "unknown");
  assert.equal(sendFailure(Object.assign(new Error("aborted"), { name: "AbortError" })).kind, "unknown");
  assert.equal(sendFailure(new Error("socket hang up: connection reset")).kind, "unknown");
  assert.equal(sendFailure("odd").kind, "unknown");
});

test("an indexed message matches an outgoing one only when it is the person's, as recent and the same text", () => {
  const sent = { text: "Merge it.", at: 10 * 60_000 };
  assert.equal(sameMessage(sent, { at: sent.at + 5_000, fromPeter: true, text: "Merge it.", cut: false }), true);
  assert.equal(sameMessage(sent, { at: sent.at + 5_000, fromPeter: false, text: "Merge it.", cut: false }), false);
  assert.equal(sameMessage(sent, { at: sent.at - 10 * 60_000, fromPeter: true, text: "Merge it.", cut: false }), false);
  assert.equal(sameMessage(sent, { at: sent.at, fromPeter: true, text: "Merge it now.", cut: false }), false);
});

test("nothing else in the plugin can reach the send", () => {
  const root = new URL("..", import.meta.url).pathname;
  const files = ["app.tsx", "server.ts", ...walk(join(root, "src")).map((path) => path.slice(root.length))];
  const sources = Object.fromEntries(files.map((file) => [file, readFileSync(join(root, file), "utf8")]));
  const callers = (pattern) => Object.entries(sources).filter(([, text]) => pattern.test(text)).map(([file]) => file).sort();
  // BB's thread send appears once, in app.tsx, behind the host's sendMessage.
  assert.deepEqual(callers(/threads\.send\b/), ["app.tsx"]);
  assert.equal((sources["app.tsx"].match(/threads\.send\(/g) ?? []).length, 1);
  // The only other send call is the composer's own call of the send it was given.
  assert.deepEqual(callers(/\.send\(/), ["app.tsx", "src/ui/composer.ts"]);
  assert.equal((sources["src/ui/composer.ts"].match(/\.send\(/g) ?? []).length, 1);
  // Only the composer calls sendMessage; the summary pane hands it to the composer and nothing else.
  assert.deepEqual(callers(/\bsendMessage\b/), ["app.tsx", "src/ui/host.tsx", "src/ui/summary-pane.tsx"].sort());
  assert.match(sources["src/ui/summary-pane.tsx"], /createComposer\(\{ send: host\.sendMessage,/);
  assert.equal((sources["src/ui/summary-pane.tsx"].match(/sendMessage/g) ?? []).length, 1);
  // The server makes no send of any kind, and no page embeds BB's thread view.
  assert.doesNotMatch(sources["server.ts"], /\.send\(|spawn\(|\.message\(/);
  assert.deepEqual(callers(/ThreadChat|ThreadView/), []);
});

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(directory, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [join(directory, entry.name)] : [],
  );
}
