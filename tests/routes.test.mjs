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

test("a contributor's pull request has its own page under the person, and round-trips", () => {
  const route = { page: "contributor-pr", personId: "avery-lane", repo: "acme/web", number: 2868 };
  assert.equal(routePath(route), "contributors/avery-lane/pr/acme/web/2868");
  assert.deepEqual(parseRoute("contributors/avery-lane/pr/acme/web/2868"), route);
  assert.deepEqual(parseRoute("contributors/avery-lane/pr/Acme/Web/2868"), route, "repositories are lowercased, as the read stores them");
  const discord = { page: "contributor-pr", personId: "discord:100000000000004321", repo: "acme/web.site", number: 7 };
  assert.deepEqual(parseRoute(routePath(discord)), discord);
  for (const bad of ["contributors/avery-lane/pr/acme/web/0", "contributors/avery-lane/pr/acme/web/x", "contributors/avery-lane/pr/acme/web", "contributors/avery-lane/pr/ac;me/web/1", "contributors/avery-lane/pr/acme/web/99999999999"]) {
    assert.deepEqual(parseRoute(bad), { page: "contributors", personId: "avery-lane" }, bad);
  }
});

test("Engineering has its own bookmarkable page, with or without a project, and round-trips", () => {
  assert.deepEqual(parseRoute("engineering"), { page: "engineering", projectId: null });
  assert.deepEqual(parseRoute("engineering/proj_x"), { page: "engineering", projectId: "proj_x" });
  assert.equal(routePath({ page: "engineering", projectId: null }), "engineering");
  assert.equal(routePath({ page: "engineering", projectId: "proj_x" }), "engineering/proj_x");
  for (const route of [{ page: "engineering", projectId: null }, { page: "engineering", projectId: "proj_x" }]) {
    assert.deepEqual(parseRoute(routePath(route)), route);
  }
  assert.deepEqual(parseRoute("dashboard"), { page: "dashboard", projectId: null }, "the dashboard keeps its own route");
});
