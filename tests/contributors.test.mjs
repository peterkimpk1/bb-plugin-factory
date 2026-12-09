// Contributors (NM-3477): one row per person, keyed by GitHub login, with
// their Discord requests joined only through the Discord plugin's explicit
// githubLogin. Missing sources read as unavailable, never as empty.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { buildContributors, discordFallbackName, groupPrs, personLine, readyForReview } = await import("../src/contributors.ts");

const NOW = Date.parse("2026-12-09T17:00:00.000Z");
const MIN = 60_000;

function ghPr(number, author, overrides = {}) {
  return { repo: "acme/web", number, title: `PR ${number}`, url: `https://github.com/acme/web/pull/${number}`, state: "open", review: "none", checks: "passing", author, createdAt: NOW - 60 * MIN, updatedAt: NOW - number * MIN, endedAt: null, inWindow: true, ...overrides };
}
function ghIssue(number, author, overrides = {}) {
  return { repo: "acme/web", number, title: `Issue ${number}`, url: `https://github.com/acme/web/issues/${number}`, state: "open", author, createdAt: NOW - 60 * MIN, updatedAt: NOW - number * MIN, inWindow: true, ...overrides };
}
function thread(threadId, authorId, overrides = {}) {
  return { threadId, guildId: "900000000000000001", channelId: "800000000000000001", authorId, authorName: null, githubLogin: null, request: `Request ${threadId}`, state: "replied", openQuestion: null, runThreadId: null, taskKey: null, createdAt: NOW - 30 * MIN, ...overrides };
}
const okGithub = (prs, issues = [], extra = {}) => ({ state: "ok", readAt: NOW - MIN, reason: null, repos: ["acme/web"], windowDays: 30, truncated: [], viewer: "owner", prs, issues, ...extra });
const okDiscord = (threads) => ({ state: "ok", readAt: NOW - MIN, reason: null, threads });
const DOWN = { state: "unavailable", readAt: null, reason: "gh exited with 1" };

function build(overrides = {}) {
  return buildContributors({ now: NOW, github: okGithub([]), discord: okDiscord([]), runs: [], runOfPr: new Map(), rootOf: new Map(), openPrLimit: 5, owner: { logins: ["owner"], from: "setting" }, readAt: NOW - MIN, ...overrides });
}

test("a collaborator with open, merged and closed pull requests shows each group", () => {
  const view = build({ github: okGithub([ghPr(1, "avery"), ghPr(2, "avery", { state: "draft" }), ghPr(3, "avery", { state: "merged" }), ghPr(4, "avery", { state: "closed" })]) });
  const [avery] = view.people;
  assert.equal(avery.id, "avery");
  const groups = groupPrs(avery.prs);
  assert.deepEqual(groups.map((group) => [group.label, group.prs.map((entry) => entry.number)]), [
    ["Open", [1, 2]],
    ["Merged", [3]],
    ["Closed", [4]],
  ]);
  assert.equal(avery.openPrs, 2);
});

test("a pull request with no run summary says the summary is missing; one with a run on this BB links it", () => {
  const runs = [{ rootId: "thr_run0000001", title: "Add CSV export", status: "running" }];
  const view = build({ github: okGithub([ghPr(1, "avery"), ghPr(2, "avery")]), runs, runOfPr: new Map([["https://github.com/acme/web/pull/1", "thr_run0000001"]]) });
  const [avery] = view.people;
  const byNumber = new Map(avery.prs.map((entry) => [entry.number, entry]));
  assert.deepEqual(byNumber.get(1).run, { rootId: "thr_run0000001", title: "Add CSV export", status: "running" });
  assert.equal(byNumber.get(1).summary, "run");
  assert.equal(byNumber.get(2).run, null);
  assert.equal(byNumber.get(2).summary, "missing");
});

test("GitHub being unavailable shows the tab as unavailable, never as empty", () => {
  const view = build({ github: { ...DOWN, repos: ["acme/web"], windowDays: 30, truncated: [], viewer: null, prs: [], issues: [] }, discord: okDiscord([thread("t1", "1001", { githubLogin: "sam" })]) });
  assert.equal(view.github.state, "unavailable");
  assert.equal(view.github.reason, "gh exited with 1");
  const [sam] = view.people;
  assert.equal(sam.githubLogin, "sam");
  assert.equal(sam.openPrs, null, "an unknown count is null, not 0");
  assert.match(personLine(sam, view), /GitHub unavailable/);
  assert.doesNotMatch(personLine(sam, view), /No GitHub activity/);
});

test("a Discord author with no GitHub login gets a row of their own, named or 'Discord user' and the last four digits", () => {
  const view = build({ discord: okDiscord([thread("t1", "100000000000004321"), thread("t2", "100000000000009999", { authorName: "Rowan K." })]) });
  const rows = new Map(view.people.map((person) => [person.id, person]));
  assert.equal(rows.get("discord:100000000000004321").name, "Discord user 4321");
  assert.equal(rows.get("discord:100000000000004321").githubLogin, null);
  assert.deepEqual(rows.get("discord:100000000000004321").discord, { authorId: "100000000000004321", linked: false });
  assert.equal(rows.get("discord:100000000000009999").name, "Rowan K.");
  assert.equal(discordFallbackName("12"), "Discord user 12");
});

test("Discord joins GitHub only through the explicit githubLogin, never by a matching name", () => {
  const view = build({
    github: okGithub([ghPr(7, "avery-lane"), ghPr(8, "jordan")]),
    discord: okDiscord([
      thread("t1", "1001", { authorName: "Avery Lane", githubLogin: "Avery-Lane" }),
      thread("t2", "1002", { authorName: "jordan" }),
    ]),
  });
  const rows = new Map(view.people.map((person) => [person.id, person]));
  const avery = rows.get("avery-lane");
  assert.equal(avery.name, "Avery Lane");
  assert.deepEqual(avery.discord, { authorId: "1001", linked: true });
  assert.deepEqual(avery.threads.map((entry) => entry.threadId), ["t1"]);
  assert.deepEqual(avery.prs.map((entry) => entry.number), [7]);
  // "jordan" on Discord has no githubLogin: two rows, never merged by name.
  assert.equal(rows.get("jordan").discord, null);
  assert.equal(rows.get("jordan").threads.length, 0);
  assert.equal(rows.get("discord:1002").githubLogin, null);
});

test("the owner is left out: their GitHub login and any Discord thread mapped to it", () => {
  const view = build({ github: okGithub([ghPr(1, "owner"), ghPr(2, "avery")], [ghIssue(3, "owner")]), discord: okDiscord([thread("t1", "1001", { githubLogin: "owner" })]) });
  assert.deepEqual(view.people.map((person) => person.id), ["avery"]);
});

test("the owner is whoever the owner setting names, not the account gh is signed in as", () => {
  const view = build({
    github: okGithub([ghPr(1, "peter-kim"), ghPr(2, "service-bot"), ghPr(3, "avery")], [], { viewer: "service-bot" }),
    owner: { logins: ["peter-kim"], from: "setting" },
  });
  assert.deepEqual(view.people.map((person) => person.id).sort(), ["avery", "service-bot"]);
  assert.deepEqual(view.owner, { logins: ["peter-kim"], from: "setting" });
});

test("every pull request a local run made links to it, not just the one its summary shows", () => {
  const runs = [{ rootId: "thr_run0000001", title: "Add CSV export", status: "running" }];
  const runOfPr = new Map([["https://github.com/acme/web/pull/41", "thr_run0000001"], ["https://github.com/acme/web/pull/42", "thr_run0000001"]]);
  const [avery] = build({ github: okGithub([ghPr(41, "avery"), ghPr(42, "avery")]), runs, runOfPr }).people;
  assert.deepEqual(avery.prs.map((entry) => [entry.number, entry.summary, entry.run?.rootId]), [[41, "run", "thr_run0000001"], [42, "run", "thr_run0000001"]]);
});

test("an open pull request last updated before the window still counts toward the open count and the flag", () => {
  const prs = [1, 2, 3, 4, 5].map((number) => ghPr(number, "sam")).concat(ghPr(6, "sam", { inWindow: false, updatedAt: NOW - 60 * 24 * 60 * MIN }));
  const [sam] = build({ github: okGithub(prs) }).people;
  assert.equal(sam.openPrs, 6);
  assert.equal(sam.overLimit, true);
  assert.ok(sam.lastActiveAt >= NOW - 5 * MIN, "activity goes by what is in the window");
});

test("Discord partly answering keeps its requests and says so", () => {
  const view = build({ discord: { state: "partial", readAt: NOW - MIN, reason: "Which runs Discord started is unavailable", threads: [thread("t1", "1001", { githubLogin: "sam" })] } });
  assert.equal(view.discord.state, "partial");
  assert.equal(view.people[0].threads.length, 1);
});

test("the open-PR flag appears above the limit, not at it", () => {
  const five = build({ github: okGithub([1, 2, 3, 4, 5].map((n) => ghPr(n, "jordan"))) });
  assert.equal(five.people[0].overLimit, false);
  const six = build({ github: okGithub([1, 2, 3, 4, 5, 6].map((n) => ghPr(n, "jordan"))) });
  assert.equal(six.people[0].overLimit, true);
  assert.equal(six.openPrLimit, 5);
});

test("a ready PR with passing checks waits on the owner; a draft, failing or changes-requested one does not", () => {
  assert.equal(readyForReview(ghPr(1, "a")), true);
  assert.equal(readyForReview(ghPr(1, "a", { checks: "none" })), true);
  assert.equal(readyForReview(ghPr(1, "a", { state: "draft" })), false);
  assert.equal(readyForReview(ghPr(1, "a", { checks: "failing" })), false);
  assert.equal(readyForReview(ghPr(1, "a", { checks: "pending" })), false);
  assert.equal(readyForReview(ghPr(1, "a", { review: "changes_requested" })), false);
  assert.equal(readyForReview(ghPr(1, "a", { state: "merged" })), false);
});

test("people who need the owner come first, then the most recently active", () => {
  const view = build({
    github: okGithub([ghPr(50, "quiet", { checks: "failing" }), ghPr(40, "ready")]),
    discord: okDiscord([thread("t1", "1001", { createdAt: NOW - MIN })]),
  });
  assert.deepEqual(view.people.map((person) => person.id), ["ready", "discord:1001", "quiet"]);
  assert.equal(view.people[0].needsYou, 1);
});

test("a Discord request names its thread link, its run on this BB, and its open question", () => {
  const runs = [{ rootId: "thr_root000001", title: "Add dark mode", status: "running", pr: null, terminalPrs: [] }];
  const rootOf = new Map([["thr_child00001", "thr_root000001"]]);
  const view = build({
    runs,
    rootOf,
    discord: okDiscord([
      thread("700000000000000001", "1001", { state: "started", runThreadId: "thr_child00001" }),
      thread("700000000000000002", "1001", { state: "asked", openQuestion: "Pick one: feature, bug-fix", guildId: null, createdAt: NOW - 90 * MIN }),
    ]),
  });
  const [person] = view.people;
  const [started, asked] = person.threads;
  assert.equal(started.url, "https://discord.com/channels/900000000000000001/700000000000000001");
  assert.deepEqual(started.run, { rootId: "thr_root000001", title: "Add dark mode", status: "running" });
  assert.equal(asked.url, null, "no guild, no link");
  assert.equal(asked.openQuestion, "Pick one: feature, bug-fix");
  assert.match(personLine(person, view), /1 run working from Discord/);
  assert.match(personLine(person, view), /Asked them a question in Discord/);
});

test("the Discord plugin being unavailable keeps GitHub people and drops Discord-only rows, saying so", () => {
  const view = build({ github: okGithub([ghPr(1, "avery")]), discord: { state: "unavailable", readAt: null, reason: "The bot is off" } });
  assert.equal(view.discord.state, "unavailable");
  assert.deepEqual(view.people.map((person) => person.id), ["avery"]);
  assert.equal(view.people[0].threads.length, 0);
});

test("a mapped person with no GitHub activity in the window says so", () => {
  const view = build({ discord: okDiscord([thread("t1", "1001", { githubLogin: "sam", authorName: "Sam" })]) });
  const [sam] = view.people;
  assert.equal(sam.openPrs, 0);
  assert.match(personLine(sam, view), /No GitHub activity in 30 days/);
});
