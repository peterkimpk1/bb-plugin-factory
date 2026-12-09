// The panel's routes: Contributors replaces Coordinators (NM-3477) and has a
// page per person, keyed by GitHub login or by Discord id for an unlinked author.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { parseRoute, routePath } = await import("../src/ui/routes.ts");

test("Contributors and a person's page round-trip through the sub-path", () => {
  assert.deepEqual(parseRoute("contributors"), { page: "contributors", personId: null });
  assert.deepEqual(parseRoute("contributors/avery-lane"), { page: "contributors", personId: "avery-lane" });
  assert.deepEqual(parseRoute("contributors/discord%3A100000000000004321"), { page: "contributors", personId: "discord:100000000000004321" });
  for (const route of [{ page: "contributors", personId: null }, { page: "contributors", personId: "avery-lane" }, { page: "contributors", personId: "discord:100000000000004321" }]) {
    assert.deepEqual(parseRoute(routePath(route)), route);
  }
});

test("the existing routes are unchanged", () => {
  assert.deepEqual(parseRoute(""), { page: "runs", view: "all" });
  assert.deepEqual(parseRoute("runs/needs-you"), { page: "runs", view: "needs-you" });
  assert.deepEqual(parseRoute("runs/thr_abc"), { page: "run", rootId: "thr_abc", threadId: null });
  assert.deepEqual(parseRoute("dashboard/proj_x"), { page: "dashboard", projectId: "proj_x" });
});
