// The run page's conversation pane: it never holds up the timeline. It mounts
// after the first paint and only on screen, one thread at a time, and its
// failures stay inside the pane.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { ConversationBoundary, PANE_START, mountedThread, paneReducer } = await import("../src/ui/conversation.ts");

/** Plays events through the pane's rules and logs each change of the mounted conversation. */
function play(steps) {
  let state = PANE_START;
  const log = [mountedThread(state, steps[0].selected)];
  for (const { event, selected } of steps) {
    if (event !== null) state = paneReducer(state, event);
    const mounted = mountedThread(state, selected);
    if (mounted !== log.at(-1)) log.push(mounted);
  }
  return log;
}

test("the conversation mounts after the first paint, only on screen, and one agent's at a time", () => {
  const log = play([
    { event: null, selected: "thr_lead" },
    // The pane is on screen before the first paint is done: still nothing mounted.
    { event: { type: "on-screen", onScreen: true }, selected: "thr_lead" },
    { event: { type: "painted" }, selected: "thr_lead" },
    // Choosing another agent replaces the conversation; the earlier one is not kept.
    { event: null, selected: "thr_build" },
    // Off screen (a narrow panel hides the wide pane): unmounted; back on screen: mounted again.
    { event: { type: "on-screen", onScreen: false }, selected: "thr_build" },
    { event: { type: "on-screen", onScreen: true }, selected: "thr_build" },
  ]);
  assert.deepEqual(log, [null, "thr_lead", "thr_build", null, "thr_build"], "the first paint has no conversation, and at most one is ever mounted");
});

test("on a narrow panel the conversation mounts only once its tab is on screen", () => {
  // The Conversation tab is not chosen: the pane is painted but never on screen.
  assert.deepEqual(play([{ event: null, selected: "thr_lead" }, { event: { type: "painted" }, selected: "thr_lead" }]), [null]);
  // Choosing the tab mounts a fresh pane, which waits for its own first paint.
  assert.deepEqual(
    play([
      { event: null, selected: "thr_lead" },
      { event: { type: "on-screen", onScreen: true }, selected: "thr_lead" },
      { event: { type: "painted" }, selected: "thr_lead" },
    ]),
    [null, "thr_lead"],
  );
});

test("repeated events leave the pane's state as it was, so they cause no extra render", () => {
  const painted = paneReducer(PANE_START, { type: "painted" });
  assert.equal(paneReducer(painted, { type: "painted" }), painted);
  assert.equal(paneReducer(painted, { type: "on-screen", onScreen: false }), painted);
});

test("a conversation that fails shows its error inside the pane, not the conversation, and can be retried", () => {
  const fallback = (error, retry) => ({ failed: error.message, retry });
  const boundary = new ConversationBoundary({ children: "conversation", fallback });
  assert.equal(boundary.render(), "conversation");

  boundary.state = ConversationBoundary.getDerivedStateFromError(new Error("HTTP 503 reading the thread"));
  const shown = boundary.render();
  assert.deepEqual(shown, { failed: "HTTP 503 reading the thread", retry: boundary.retry }, "the pane shows the failure, not the conversation");

  // Something thrown that is not an Error still reads as one.
  assert.equal(ConversationBoundary.getDerivedStateFromError("timeout").error.message, "timeout");

  // Retry clears the error, so the conversation mounts again.
  const requested = [];
  boundary.setState = (next) => requested.push(next);
  shown.retry();
  assert.deepEqual(requested, [{ error: null }]);
});
