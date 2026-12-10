// A contributor's GitHub-only pull request, traced in Factory (NM-3732): its
// head SHA, hosted checks, published verification receipts and screenshots,
// read by the background pass and parsed here. A contributor's receipt is
// information they produced on their own machine; the owner's qualification
// is a separate receipt at the exact head. Untrusted comment text never
// reaches a page except as validated hex, a known status word, a safe link or
// clipped, redacted alt text.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const { buildContributorPr, contributorReceipt, detailCandidates, imageHref, linkHref, ownerQualification, parseReceiptComment, screenshotsIn, shortSha, checkSummary } = await import("../src/pr-detail.ts");
const { parseGithubDetail } = await import("../src/github.ts");

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const MIN = 60_000;
const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const DIGEST = "c".repeat(64);
const PUBLIC = "d".repeat(64);

/** A receipt comment as `npm run verify:attach-pr` publishes it. */
function receiptBody({ status = "satisfied", head = HEAD, receipt = DIGEST, publicReceipt = PUBLIC } = {}) {
  return [
    "<!-- npi-verification-receipt -->",
    "## Verification receipt",
    "",
    `- Status: **${status}**`,
    `- Verified HEAD: \`${head}\``,
    `- Planned base: \`${"e".repeat(40)}\``,
    `- Policy: \`${"f".repeat(64)}\``,
    `- Receipt: \`${receipt}\``,
    "- Sealing host: avery-laptop (MARKER-host)",
    `- Public receipt: \`${publicReceipt}\``,
    "",
    "<details>",
    "<summary>Sanitized canonical receipt</summary>",
    "",
    "```json",
    '{"note":"![not a screenshot](https://github.com/user-attachments/assets/inside-code)"}',
    "```",
    "</details>",
  ].join("\n");
}

test("a published receipt comment reads its status, verified head and digests; nothing else from the comment", () => {
  const parsed = parseReceiptComment(receiptBody());
  assert.deepEqual(parsed, { readable: true, status: "satisfied", headSha: HEAD, receiptSha256: DIGEST, publicReceiptSha256: PUBLIC });
  assert.ok(!JSON.stringify(parsed).includes("MARKER"), "the sealing host's free text is not kept");
  assert.equal(parseReceiptComment("Looks good to me"), null, "a comment without the marker is not a receipt");
  assert.equal(parseReceiptComment(receiptBody({ status: "incomplete" })).status, "incomplete");
});

test("a receipt comment missing its status, head or digest, or carrying malformed ones, is unreadable rather than guessed", () => {
  for (const body of [
    receiptBody({ head: "not-a-sha" }),
    receiptBody({ receipt: "1234" }),
    receiptBody({ status: "<script>" }),
    "<!-- npi-verification-receipt -->\n## Verification receipt\nsomething went wrong",
  ]) {
    const parsed = parseReceiptComment(body);
    assert.equal(parsed.readable, false, body.slice(0, 80));
  }
  assert.equal(parseReceiptComment(receiptBody({ head: "not-a-sha" })).headSha, null);
});

test("screenshots: Markdown and HTML images on GitHub's attachment hosts, never other schemes or hosts, never inside code", () => {
  const body = [
    "Before and after:",
    "![Order form, lead times shown](https://github.com/user-attachments/assets/1f2e3d4c-aaaa-bbbb-cccc-000000000001)",
    '<img width="640" alt="Invoice totals" src="https://github.com/user-attachments/assets/1f2e3d4c-aaaa-bbbb-cccc-000000000002" />',
    "![old style](https://user-images.githubusercontent.com/123/456-abc.png)",
    "![private](https://private-user-images.githubusercontent.com/123/456.png?jwt=abc)",
    "![repo asset](https://github.com/acme/web/assets/123/0f0f0f0f-0000-0000-0000-000000000003)",
    "![js](javascript:alert(1))",
    "![http](http://github.com/user-attachments/assets/plain-http)",
    "![data](data:image/png;base64,AAAA)",
    "![tracker](https://evil.example/pixel.png)",
    "![lookalike](https://github.com.evil.example/user-attachments/assets/x)",
    "![creds](https://user:pass@github.com/user-attachments/assets/x)",
    "![port](https://github.com:8443/user-attachments/assets/x)",
    "![not an asset](https://github.com/acme/web/pull/1)",
    "```",
    "![in a fence](https://github.com/user-attachments/assets/fenced)",
    "```",
  ].join("\n");
  assert.deepEqual(screenshotsIn(body).map((shot) => [shot.alt, shot.url]), [
    ["Order form, lead times shown", "https://github.com/user-attachments/assets/1f2e3d4c-aaaa-bbbb-cccc-000000000001"],
    ["Invoice totals", "https://github.com/user-attachments/assets/1f2e3d4c-aaaa-bbbb-cccc-000000000002"],
    ["old style", "https://user-images.githubusercontent.com/123/456-abc.png"],
    ["private", "https://private-user-images.githubusercontent.com/123/456.png?jwt=abc"],
    ["repo asset", "https://github.com/acme/web/assets/123/0f0f0f0f-0000-0000-0000-000000000003"],
  ]);
});

test("alt text is clipped, flattened and redacted; an image with none is still listed", () => {
  const long = "x".repeat(400);
  const [clipped] = screenshotsIn(`![${long}](https://github.com/user-attachments/assets/one)`);
  assert.ok(clipped.alt.length <= 120);
  const [token] = screenshotsIn("![token ghp_abcdefghijklmnopqrstuvwxyz0123](https://github.com/user-attachments/assets/two)");
  assert.doesNotMatch(token.alt, /ghp_/);
  const [none] = screenshotsIn("![](https://github.com/user-attachments/assets/three)");
  assert.equal(none.alt, "");
  const [html] = screenshotsIn('<img src="https://github.com/user-attachments/assets/four">');
  assert.equal(html.alt, "");
});

test("only safe https links become check and comment links", () => {
  assert.equal(linkHref("https://github.com/acme/web/actions/runs/1/job/2"), "https://github.com/acme/web/actions/runs/1/job/2");
  assert.equal(linkHref("https://ci.example.dev/build/9"), "https://ci.example.dev/build/9");
  for (const url of ["http://ci.example.dev/build/9", "javascript:alert(1)", "https://user:pw@ci.example.dev/", "https://ci.example.dev:8443/x", "//ci.example.dev/x", "", null, `https://ci.example.dev/${"x".repeat(3000)}`]) {
    assert.equal(linkHref(url), null, String(url).slice(0, 40));
  }
  assert.equal(imageHref("https://github.com/user-attachments/assets/x"), "https://github.com/user-attachments/assets/x");
  assert.equal(imageHref("https://ci.example.dev/x.png"), null, "an image must be on GitHub's attachment hosts");
});

// ---------- GitHub's detail reply ----------

const checkRun = (name, status, conclusion, url = `https://github.com/acme/web/actions/runs/1/job/${name.length}`) => ({ __typename: "CheckRun", name, status, conclusion, detailsUrl: url, completedAt: "2026-12-10T11:00:00Z" });
const statusContext = (context, state, url) => ({ __typename: "StatusContext", context, state, targetUrl: url, createdAt: "2026-12-10T11:30:00Z" });
const comment = (login, body, minutesAgo, extra = {}) => ({ url: `https://github.com/acme/web/pull/2868#issuecomment-${minutesAgo}`, createdAt: new Date(NOW - minutesAgo * MIN).toISOString(), updatedAt: new Date(NOW - minutesAgo * MIN).toISOString(), author: { __typename: "User", login }, body, ...extra });

function detailReply(overrides = {}) {
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          number: 2868,
          url: "https://github.com/acme/web/pull/2868",
          headRefOid: HEAD,
          body: "Rounds totals.\n\n![Invoice page](https://github.com/user-attachments/assets/desc-1)",
          commits: {
            nodes: [
              {
                commit: {
                  oid: HEAD,
                  statusCheckRollup: {
                    state: "FAILURE",
                    contexts: {
                      totalCount: 7,
                      nodes: [
                        checkRun("typecheck", "COMPLETED", "SUCCESS"),
                        checkRun("unit", "COMPLETED", "FAILURE"),
                        checkRun("e2e", "IN_PROGRESS", null),
                        checkRun("lint", "COMPLETED", "SKIPPED"),
                        checkRun("evil", "COMPLETED", "SUCCESS", "javascript:alert(1)"),
                        statusContext("vercel", "SUCCESS", "https://vercel.example.com/deploy/1"),
                        statusContext("ci/legacy", "PENDING", null),
                      ],
                    },
                  },
                },
              },
            ],
          },
          comments: {
            totalCount: 41,
            nodes: [
              comment("avery-lane", receiptBody({ head: OLD }), 300),
              comment("Peter-Kim", receiptBody({ status: "satisfied" }), 20),
              comment("avery-lane", `${receiptBody()}\n\n![After](https://github.com/user-attachments/assets/comment-1)`, 60),
              comment("random-person", receiptBody(), 10),
              comment("avery-lane", "<!-- npi-verification-receipt -->\nbroken", 5),
              comment("avery-lane", "Thanks!", 2),
            ],
          },
          ...overrides,
        },
      },
    },
  });
}

test("the detail read takes the head SHA, every check run and status context with a safe link, receipts and screenshots", () => {
  const parsed = parseGithubDetail(detailReply());
  assert.equal(parsed.ok, true);
  const { read } = parsed;
  assert.equal(read.headSha, HEAD);
  assert.equal(read.checksTotal, 7);
  assert.deepEqual(read.checks.map((check) => [check.name, check.kind, check.outcome, check.state]), [
    ["unit", "check_run", "failing", "failure"],
    ["ci/legacy", "status", "pending", "pending"],
    ["e2e", "check_run", "pending", "in progress"],
    ["evil", "check_run", "passing", "success"],
    ["typecheck", "check_run", "passing", "success"],
    ["vercel", "status", "passing", "success"],
    ["lint", "check_run", "skipped", "skipped"],
  ]);
  assert.equal(read.checks.find((check) => check.name === "evil").url, null, "a javascript: link is dropped");
  assert.equal(read.checks.find((check) => check.name === "vercel").url, "https://vercel.example.com/deploy/1");
  assert.equal(read.commentsRead, 6);
  assert.equal(read.commentsTotal, 41);
  // Newest first, each with who posted it; the comment text itself is not kept.
  assert.deepEqual(read.receipts.map((receipt) => [receipt.author, receipt.readable, receipt.headSha === HEAD]), [
    ["avery-lane", false, false],
    ["random-person", true, true],
    ["peter-kim", true, true],
    ["avery-lane", true, true],
    ["avery-lane", true, false],
  ]);
  assert.deepEqual(read.screenshots.map((shot) => [shot.from, shot.alt, shot.author]), [
    ["description", "Invoice page", null],
    ["comment", "After", "avery-lane"],
  ]);
  assert.equal(read.screenshots[1].sourceUrl, "https://github.com/acme/web/pull/2868#issuecomment-60");
});

test("a detail reply that is not the expected shape, has no pull request, or carries errors is a failed read with a fixed reason", () => {
  assert.equal(parseGithubDetail("").ok, false);
  assert.equal(parseGithubDetail("{}").failure, "failed");
  assert.equal(parseGithubDetail(JSON.stringify({ data: { repository: { pullRequest: null } } })).failure, "failed");
  const limited = parseGithubDetail(JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "slow down MARKER-1" }] }));
  assert.equal(limited.failure, "rate_limited");
  assert.ok(!("reason" in limited));
});

test("a malformed check, comment or head is dropped, never guessed; no checks at all reads as none", () => {
  const parsed = parseGithubDetail(detailReply({
    headRefOid: "zzz",
    commits: { nodes: [{ commit: { oid: "zzz", statusCheckRollup: null } }] },
    comments: { totalCount: 2, nodes: [{ url: 5, body: null }, comment("avery-lane", "hi", 3, { author: null })] },
  }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.read.headSha, null);
  assert.deepEqual(parsed.read.checks, []);
  assert.equal(parsed.read.checksTotal, 0);
  assert.deepEqual(parsed.read.receipts, []);
});

test("receipts, screenshots and checks are bounded however many GitHub returns", () => {
  const many = Array.from({ length: 30 }, (_, index) => comment("avery-lane", `${receiptBody()}\n![s${index}](https://github.com/user-attachments/assets/s${index})`, 100 - index));
  const checks = Array.from({ length: 80 }, (_, index) => checkRun(`job-${index}`, "COMPLETED", "SUCCESS"));
  const parsed = parseGithubDetail(detailReply({ comments: { totalCount: 30, nodes: many }, commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 80, nodes: checks } } } }] } }));
  assert.ok(parsed.read.receipts.length <= 8);
  assert.ok(parsed.read.screenshots.length <= 12);
  assert.ok(parsed.read.checks.length <= 50);
  assert.equal(parsed.read.checksTotal, 80);
});

// ---------- which pull requests are read, and the page's view ----------

const pr = (number, author, overrides = {}) => ({ repo: "acme/web", number, title: `PR ${number}`, url: `https://github.com/acme/web/pull/${number}`, state: "draft", review: "none", checks: "failing", author, headSha: HEAD, createdAt: NOW - 90 * MIN, updatedAt: NOW - number * MIN, endedAt: null, inWindow: true, ...overrides });

test("detail is read for open GitHub-only pull requests by contributors, most recently updated first, up to a limit", () => {
  const prs = [pr(5, "avery-lane"), pr(1, "avery-lane", { state: "open" }), pr(2, "peter-kim"), pr(3, "avery-lane", { state: "merged" }), pr(4, "jordan"), pr(6, "jordan")];
  const picked = detailCandidates(prs, { owners: ["peter-kim"], runOfPr: new Map([["https://github.com/acme/web/pull/4", "thr_x"]]), limit: 2 });
  assert.deepEqual(picked.map((entry) => entry.number), [1, 5]);
});

function contributorsView(prs) {
  return {
    now: NOW,
    people: [{ id: "avery-lane", name: "Avery Lane", githubLogin: "avery-lane", discord: null, threads: [], prs: prs.map((entry) => ({ ...entry, run: null, summary: "missing" })), issues: [], openPrs: prs.length, overLimit: false, needsYou: 0, lastActiveAt: NOW }],
    github: { state: "ok", readAt: NOW - 4 * MIN, reason: null, repos: ["acme/web"], windowDays: 30, truncated: [] },
    discord: { state: "ok", readAt: NOW, reason: null },
    openPrLimit: 5,
    owner: { logins: ["peter-kim"], from: "setting" },
    readAt: NOW - 2 * MIN,
  };
}

test("the page's view classifies each receipt by who posted it and whether it is for the current head", () => {
  const read = parseGithubDetail(detailReply()).read;
  const view = buildContributorPr({ now: NOW, contributors: contributorsView([pr(2868, "avery-lane")]), details: new Map([["https://github.com/acme/web/pull/2868", { readAt: NOW - 4 * MIN, detail: read, failure: null }]]), personId: "avery-lane", repo: "acme/web", number: 2868 });
  assert.equal(view.pr.number, 2868);
  assert.deepEqual(view.person, { id: "avery-lane", name: "Avery Lane", githubLogin: "avery-lane" });
  assert.equal(view.detail.readAt, NOW - 4 * MIN);
  assert.equal(view.detailNote, null);
  assert.deepEqual(view.detail.receipts.map((receipt) => [receipt.author, receipt.source, receipt.head]), [
    ["avery-lane", "contributor", "unknown"],
    ["random-person", "other", "current"],
    ["peter-kim", "owner", "current"],
    ["avery-lane", "contributor", "current"],
    ["avery-lane", "contributor", "stale"],
  ]);
  const mine = contributorReceipt(view.detail);
  assert.equal(mine.state, "current");
  assert.equal(mine.receipt.status, "satisfied");
  assert.equal(ownerQualification(view.detail).state, "qualified");
});

test("a contributor receipt only for an older head is stale; none is missing; only an unreadable one is unreadable", () => {
  const at = (receipts) => ({ readAt: NOW, headSha: HEAD, checks: [], checksTotal: 0, screenshots: [], commentsRead: 0, commentsTotal: 0, receipts });
  const receipt = (source, head, extra = {}) => ({ url: null, author: source === "owner" ? "peter-kim" : "avery-lane", authorIsBot: false, at: NOW, readable: true, status: "satisfied", headSha: head === "current" ? HEAD : OLD, receiptSha256: DIGEST, publicReceiptSha256: null, source, head, ...extra });
  assert.equal(contributorReceipt(at([receipt("contributor", "stale")])).state, "stale");
  assert.equal(contributorReceipt(at([])).state, "missing");
  assert.equal(contributorReceipt(at([receipt("other", "current")])).state, "missing", "someone else's receipt is not the contributor's");
  assert.equal(contributorReceipt(at([receipt("contributor", "unknown", { readable: false, status: null, headSha: null })])).state, "unreadable");
  assert.equal(ownerQualification(at([receipt("contributor", "current")])).state, "none", "a contributor's receipt is never the owner's qualification");
  assert.equal(ownerQualification(at([receipt("owner", "stale")])).state, "stale");
  assert.equal(ownerQualification(at([receipt("owner", "current", { status: "incomplete" })])).state, "not_satisfied");
});

test("a pull request with no detail read says why; one not on Contributors is null", () => {
  const view = (prs, details = new Map()) => buildContributorPr({ now: NOW, contributors: contributorsView(prs), details, personId: "avery-lane", repo: "acme/web", number: 7 });
  assert.match(view([pr(7, "avery-lane", { state: "merged" })]).detailNote, /open pull requests/);
  assert.match(view([pr(7, "avery-lane")]).detailNote, /Not read yet/);
  const failed = view([pr(7, "avery-lane")], new Map([["https://github.com/acme/web/pull/7", { readAt: null, detail: null, failure: "rate_limited" }]]));
  assert.equal(failed.detail, null);
  assert.match(failed.detailNote, /rate limit/);
  const missing = view([]);
  assert.equal(missing.pr, null);
  assert.equal(missing.detail, null);
  const stranger = buildContributorPr({ now: NOW, contributors: contributorsView([pr(7, "avery-lane")]), details: new Map(), personId: "someone-else", repo: "acme/web", number: 7 });
  assert.equal(stranger.pr, null, "a pull request is found only under its own author");
});

test("helpers the page uses: the short SHA and the checks summary", () => {
  assert.equal(shortSha(HEAD), "aaaaaaa");
  assert.equal(shortSha(null), null);
  const read = parseGithubDetail(detailReply()).read;
  assert.equal(checkSummary(read.checks), "1 failing · 2 running · 3 passing · 1 skipped");
  assert.equal(checkSummary([]), "No hosted checks");
});
