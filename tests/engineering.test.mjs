// The factory score contract (FV-9, NM-3446) as the Engineering tab reads it
// (FV-11, NM-3448): `npm run --silent factory:score -- --json` prints one
// version 1 document. The plugin validates it, redacts and bounds its text,
// and computes nothing.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { ENGINEERING_COMMAND_EXAMPLE, parseEngineering, splitProposals } = await import("../src/engineering.ts");

const FIXTURE = readFileSync(new URL("../src/fixtures/engineering-v1.json", import.meta.url), "utf8");
/** What FV-9's runner printed for its own test fixtures, byte for byte. */
const FV9_OUTPUT = readFileSync(new URL("./fixtures/factory-score-fv9.json", import.meta.url), "utf8");
const doc = () => JSON.parse(FIXTURE);
const parse = (value) => parseEngineering(typeof value === "string" ? value : JSON.stringify(value));
const scorer = (report, id) => report.scorers.find((entry) => entry.id === id);
const proposal = (report, id) => report.proposals.find((entry) => entry.id === id);

test("the example command is factory:score's JSON report, with npm's banner kept out", () => {
  assert.equal(ENGINEERING_COMMAND_EXAMPLE, "npm run --silent factory:score -- --json");
});

test("the fixture parses: a fired rule with its trend and evidence, a quiet rule, and proposals at every stage", () => {
  const parsed = parse(FIXTURE);
  assert.equal(parsed.ok, true, parsed.error);
  const { report } = parsed;
  assert.equal(report.version, 1);
  assert.equal(report.firedCount, 2);
  assert.deepEqual(report.scorers.map((entry) => entry.id), ["debt-ratchets", "repeat-test-failures", "review-churn"]);

  const fired = scorer(report, "repeat-test-failures");
  assert.equal(fired.status, "fired");
  assert.equal(fired.currentValue, 2);
  assert.deepEqual(fired.threshold, { metric: "repeatTests", op: ">=", value: 1 });
  assert.equal(fired.allowedChangeClass, "fix");
  assert.equal(fired.trend.points.length, 15);
  assert.equal(fired.trend.points.reduce((sum, point) => sum + point.value, 0), 8);
  assert.deepEqual(fired.evidence.map((row) => [row.kind, row.file]), [
    ["test", "__tests__/inventory/count-refresh.test.ts"],
    ["test", "__tests__/db/supplier-import.db.test.ts"],
  ]);

  const quiet = scorer(report, "debt-ratchets");
  assert.equal(quiet.status, "quiet");
  assert.equal(quiet.currentValue, 0);
  assert.deepEqual(quiet.evidence, []);
  assert.equal(scorer(report, "review-churn").allowedChangeClass, "rule_change");

  const open = proposal(report, "P-7");
  assert.equal(open.status, "open");
  assert.equal(open.ruleId, "repeat-test-failures");
  assert.equal(open.before, null);
  assert.equal(open.evidence.reason, "not shipped");

  const moved = proposal(report, "P-4");
  assert.equal(moved.status, "moved");
  assert.deepEqual([moved.before, moved.after, moved.evidence.delta], [3, 0, 3]);

  const failed = proposal(report, "P-5");
  assert.equal(failed.status, "failed_recheck");
  assert.deepEqual([failed.before, failed.after, failed.evidence.delta], [2, 2, 0]);
  assert.equal(failed.recheckBy, "2026-12-03T15:00:00.000Z");

  const { open: opened, shipped } = splitProposals(report.proposals);
  assert.deepEqual(opened.map((entry) => entry.id), ["P-7"]);
  assert.deepEqual(shipped.map((entry) => entry.id), ["P-4", "P-5", "P-6"], "every shipped stage, in the report's order");
});

test("FV-9's own runner output, and the fixture, parse to exactly what was printed", () => {
  for (const [name, text] of [["FV-9 output", FV9_OUTPUT], ["fixture", FIXTURE]]) {
    const parsed = parse(text);
    assert.equal(parsed.ok, true, `${name}: ${parsed.error}`);
    assert.deepEqual(parsed.report, JSON.parse(text), `${name}: nothing to redact or bound, so nothing changes`);
  }
  const fv9 = parse(FV9_OUTPUT).report;
  assert.equal(fv9.firedCount, 3);
  assert.equal(proposal(fv9, "P-2").status, "failed_recheck");
  assert.equal(proposal(fv9, "P-4").status, "open");
});

test("a scorer whose input is unavailable parses with no value, no metrics and no trend", () => {
  const draft = doc();
  Object.assign(draft.scorers[1], {
    status: "unavailable",
    currentValue: null,
    metrics: null,
    trend: { bucket: "day", measure: null, points: [] },
    evidence: [],
    notes: ["Needs verifyFailures, which is unavailable."],
  });
  draft.coverage.inputs.verifyFailures = "unavailable";
  draft.coverage.notes = ["verifyFailures: verify:failures exited with 1"];
  const parsed = parse(draft);
  assert.equal(parsed.ok, true, parsed.error);
  const entry = scorer(parsed.report, "repeat-test-failures");
  assert.equal(entry.status, "unavailable");
  assert.equal(entry.currentValue, null);
  assert.equal(entry.metrics, null);
  assert.deepEqual(entry.trend.points, []);
  assert.deepEqual(entry.notes, ["Needs verifyFailures, which is unavailable."]);
  assert.equal(parsed.report.coverage.inputs.verifyFailures, "unavailable");
});

test("npm's banner, the text report and other non-JSON output are refused with a fix", () => {
  const banner = parse(`\n> npi-manager@0.1.0 factory:score\n> node scripts/dev/factory-score.mjs --json\n\n${FIXTURE}`);
  assert.equal(banner.ok, false);
  assert.match(banner.error, /npm's banner/);
  assert.ok(banner.error.includes(ENGINEERING_COMMAND_EXAMPLE), banner.error);

  const text = parse("Factory score at 2026-12-10T14:00:00.000Z: 2 of 3 rule(s) fired.\n  fired       review-churn: 2 (threshold 1)\n");
  assert.equal(text.ok, false);
  assert.match(text.error, /--json/);

  for (const junk of ["", "npm ERR! missing script: factory:score", "{\"version\": 1,"]) {
    const parsed = parse(junk);
    assert.equal(parsed.ok, false, JSON.stringify(junk));
    assert.match(parsed.error, /did not print one JSON document/);
  }
});

test("a document that breaks the version 1 contract is refused, naming where", () => {
  const cases = [
    [(draft) => (draft.version = 2), /version/],
    [(draft) => delete draft.generatedAt, /generatedAt/],
    [(draft) => delete draft.scorers, /scorers/],
    [(draft) => (draft.scorers[0].status = "exploded"), /scorers\.0\.status/],
    [(draft) => delete draft.scorers[1].id, /scorers\.1\.id/],
    [(draft) => (draft.proposals[0].status = "merged"), /proposals\.0\.status/],
    [(draft) => delete draft.proposals[2].ruleId, /proposals\.2\.ruleId/],
    [(draft) => (draft.scorers[2].id = draft.scorers[0].id), /scorers.*appears twice/],
    [(draft) => (draft.proposals[1].id = draft.proposals[0].id), /proposals.*appears twice/],
  ];
  for (const [breakIt, where] of cases) {
    const draft = doc();
    breakIt(draft);
    const parsed = parse(draft);
    assert.equal(parsed.ok, false, `${breakIt} was accepted`);
    assert.match(parsed.error, /contract version 1/);
    assert.match(parsed.error, where);
  }
  for (const value of ["[]", "null", "42", "\"factory\""]) {
    const parsed = parse(value);
    assert.equal(parsed.ok, false, value);
    assert.match(parsed.error, /contract version 1/);
  }
});

test("display fields that are damaged fall back, and fields the contract does not name are kept out", () => {
  const draft = doc();
  const fired = draft.scorers[1];
  fired.allowedChangeClass = "weaken-the-test";
  fired.allowedChanges = "fix-test";
  fired.notes = "not a list";
  fired.trend.points.push({ day: "not a day", value: 3 }, { day: "2026-12-11", value: "lots" }, { day: "2026-12-12", value: Number.MAX_VALUE * 10 });
  fired.extraFromFv9 = { nested: true };
  draft.proposals[0].pullRequest = { url: "nope" };
  draft.proposals[0].shippedAt = "yesterday";
  draft.coverage = "partial";
  const parsed = parse(draft);
  assert.equal(parsed.ok, true, parsed.error);
  const entry = scorer(parsed.report, "repeat-test-failures");
  assert.equal(entry.allowedChangeClass, null, "an unknown change class never reads as fix or rule change");
  assert.deepEqual(entry.allowedChanges, []);
  assert.deepEqual(entry.notes, []);
  assert.equal(entry.trend.points.length, 15, "bad points are dropped");
  assert.equal("extraFromFv9" in entry, false);
  const moved = proposal(parsed.report, "P-4");
  assert.equal(moved.pullRequest, null);
  assert.equal(moved.shippedAt, null);
  assert.deepEqual(parsed.report.coverage, { rules: null, inputs: {}, notes: [] });
});

test("credentials in any text are redacted and long text and lists are bounded, with what was left out said", () => {
  const draft = doc();
  const churn = draft.scorers[2];
  churn.evidence[0].titles.push("Leaked ghp_abcdefghijklmnopqrstuvwxyz0123 in the CI log");
  churn.evidence[1].branch = "feat/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwZXRlciJ9.c2lnbmF0dXJlc2lnbmF0dXJl";
  churn.notes.push("Store read with token=supersecretvalue123 failed");
  churn.evidence[1].sessions = Array.from({ length: 50 }, (_, index) => `session-${index}`);
  churn.evidence[0].nested = { password: "hunter2hunter2" };
  Object.defineProperty(churn.evidence[0], "__proto__", { value: "polluted", enumerable: true });
  draft.proposals[2].title = "Route with Bearer abcdefghijklmnop0123456789 attached";
  draft.proposals[2].evidence.reason = "sk-ant-api03-abcdefghijklmnopqrstuvwx leaked";
  draft.scorers[0].name = "D".repeat(5_000);
  draft.scorers[1].evidence = Array.from({ length: 250 }, (_, index) => ({ kind: "test", file: `__tests__/t${index}.test.ts`, name: `case ${index}`, heads: 3 }));

  const parsed = parse(draft);
  assert.equal(parsed.ok, true, parsed.error);
  const text = JSON.stringify(parsed.report);
  for (const secret of ["ghp_abcdefghijklmnopqrstuvwxyz0123", "eyJhbGciOiJIUzI1NiJ9", "supersecretvalue123", "abcdefghijklmnop0123456789", "sk-ant-api03", "hunter2hunter2", "polluted"]) {
    assert.equal(text.includes(secret), false, `${secret} survived`);
  }
  assert.ok(text.includes("[redacted]"));

  const report = parsed.report;
  assert.ok(scorer(report, "debt-ratchets").name.length <= 200, "a long name is cut");
  assert.ok(scorer(report, "debt-ratchets").name.endsWith("…"));
  const sessions = scorer(report, "review-churn").evidence[1].sessions;
  assert.equal(sessions.length, 21);
  assert.equal(sessions.at(-1), "…and 30 more");
  assert.equal("nested" in scorer(report, "review-churn").evidence[0], false, "nested objects are not evidence fields");
  const repeat = scorer(report, "repeat-test-failures");
  assert.equal(repeat.evidence.length, 100);
  assert.ok(repeat.notes.includes("150 more evidence rows were left out."), repeat.notes.join(" | "));

  // The bounded copy is what the server stores; reading it again changes nothing.
  assert.deepEqual(parse(text).report, report);
});
