// Per-person workload (FV-67, NM-3935): counted from the same run list and
// GitHub read the Runs page shows, a source that did not answer named and its
// count unknown, and a collaborator with no run here not visible, never idle.
import "./tsx.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { DEMO_PEOPLE, demoContributors, demoRunsList, demoWorkload } = await import("../demo/world.ts");
const { buildFeed, filterFeed } = await import("../src/ui/feed.ts");
const { buildWorkload } = await import("../src/workload.ts");
const { rpcContract } = await import("../src/contract.ts");

const OPEN = ["running", "waiting", "blocked"];
const ALL = { who: "all", status: null, query: "", range: null };

test("counts match the Runs page for the same people and moment on the demo world", () => {
  const rows = buildFeed(demoRunsList().runs, demoContributors());
  const view = demoWorkload();
  const byId = new Map(view.people.map((person) => [person.id, person]));
  assert.deepEqual(view.unavailable, []);

  // The owner: what Mine shows, by status.
  const owner = byId.get("100000000000000001");
  const mine = (status) => filterFeed(rows, { ...ALL, who: "mine", status }).filter((row) => row.kind === "run");
  assert.equal(owner.runs.seen, "all");
  assert.equal(owner.runs.open, OPEN.reduce((sum, status) => sum + mine(status).length, 0));
  assert.equal(owner.runs.waiting, mine("waiting").length);
  assert.ok(owner.runs.open > 0 && owner.runs.waiting > 0, "the demo owner has open runs and one waiting");
  assert.deepEqual(new Set(owner.runs.items.map((run) => run.rootId)), new Set(OPEN.flatMap((status) => mine(status).map((row) => row.run.rootId))));
  for (const run of owner.runs.items) assert.equal(run.lastMovedAt, rows.find((row) => row.key === `run:${run.rootId}`).at, "each run's last move is the Runs page's");

  // Avery: the runs the Runs page lists as theirs from Discord.
  const avery = byId.get("100000000000001111");
  const averyRows = filterFeed(rows, { ...ALL, query: "avery-lane" }).filter((row) => row.kind === "run");
  assert.equal(avery.runs.seen, "here");
  assert.equal(avery.runs.open, averyRows.filter((row) => OPEN.includes(row.status)).length);
  assert.equal(avery.runs.waiting, averyRows.filter((row) => row.status === "waiting").length);

  // Open pull requests, drafts included: Contributors' count for each collaborator.
  const people = new Map(demoContributors().people.map((person) => [person.githubLogin, person]));
  for (const id of ["100000000000001111", "100000000000002222"]) {
    const person = byId.get(id);
    assert.equal(person.prs.draft + person.prs.ready, people.get(person.githubLogin).openPrs, person.name);
  }
  const jordan = byId.get("100000000000002222");
  assert.deepEqual([jordan.prs.ready, jordan.prs.draft], [3, 1]);
  assert.equal(jordan.lastMovedAt, Math.max(...jordan.prs.items.map((pr) => pr.lastMovedAt)));
  // The owner's own pull request, which Contributors leaves out.
  assert.deepEqual(owner.prs.items.map((pr) => pr.number), [2880]);
});

test("a collaborator with no run here is not visible, never idle, and one with no GitHub login has no pull request count", () => {
  const view = demoWorkload();
  const jordan = view.people.find((person) => person.name === "Jordan Reyes");
  assert.equal(jordan.runs.seen, "not-visible");
  assert.equal(jordan.runs.open, null);
  assert.equal(jordan.runs.waiting, null);
  const riley = view.people.find((person) => person.name === "Riley Chen");
  assert.equal(riley.runs.seen, "not-visible");
  assert.deepEqual([riley.prs.draft, riley.prs.ready, riley.prs.why], [null, null, "no-login"]);
  assert.equal(riley.lastMovedAt, null);
});

test("an unavailable source is named and its count is unknown, not zero", () => {
  const github = demoWorkload(DEMO_PEOPLE, "github-down");
  assert.ok(github.unavailable.some((name) => name.startsWith("GitHub")), github.unavailable.join(", "));
  for (const person of github.people) assert.deepEqual([person.prs.draft, person.prs.ready, person.prs.why], [null, null, "unavailable"], person.name);
  assert.equal(github.people[0].runs.seen, "all", "runs still count");

  const discord = demoWorkload(DEMO_PEOPLE, "discord-down");
  assert.ok(discord.unavailable.includes("Who asked for Discord's runs"));
  for (const person of discord.people) assert.deepEqual([person.runs.seen, person.runs.open, person.runs.waiting], ["unknown", null, null], person.name);
  assert.notEqual(discord.people[0].prs.ready, null, "pull requests still count");

  const loading = buildWorkload({
    now: 1,
    people: DEMO_PEOPLE,
    runs: null,
    requestersKnown: true,
    github: { state: "ok", reason: null, prs: [], truncated: ["example/npi-manager"] },
    ownerLogins: [],
    unavailable: ["Thread events"],
  });
  assert.deepEqual(loading.unavailable, ["Thread events", "Run index (still loading)", "GitHub pull requests past the first 100 in example/npi-manager"]);
  for (const person of loading.people) assert.equal(person.runs.open, null);
});

test("a run asked for by an older start record with no Discord id is still matched by GitHub login", () => {
  const run = demoRunsList().runs.find((entry) => entry.requestedBy?.githubLogin === "avery-lane");
  const legacy = { ...run, requestedBy: { name: "Avery Lane", githubLogin: "avery-lane", via: "discord" } };
  const view = buildWorkload({ now: 1, people: DEMO_PEOPLE.slice(1, 2), runs: [legacy], requestersKnown: true, github: { state: "off", reason: null, prs: [], truncated: [] }, ownerLogins: [], unavailable: [] });
  assert.equal(view.people[0].runs.seen, "here");
});

test("the RPC takes only well-formed people and at most 200 of them", () => {
  const input = rpcContract.workload_get.input;
  assert.ok(input.safeParse({ people: DEMO_PEOPLE }).success);
  assert.ok(!input.safeParse({ people: [{ ...DEMO_PEOPLE[0], id: "not-an-id" }] }).success);
  assert.ok(!input.safeParse({ people: [{ ...DEMO_PEOPLE[0], githubLogin: "../etc" }] }).success);
  assert.ok(!input.safeParse({ people: Array.from({ length: 201 }, () => DEMO_PEOPLE[0]) }).success);
  assert.ok(rpcContract.workload_get.output.safeParse(demoWorkload()).success);
});
