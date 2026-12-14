// The index's own migrations, on a real SQLite file in memory.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { STORE_MIGRATIONS, createStore } = await import("../src/store.ts");

test("a turn stored as Peter's before the rename reads as yours, and message text is left alone", () => {
  const db = new Database(":memory:");
  for (const migration of STORE_MIGRATIONS.slice(0, 2)) db.exec(migration);
  const insert = db.prepare("INSERT INTO thread_events (thread_id, seq, payload) VALUES (?, ?, ?)");
  insert.run("thr_a", 1, JSON.stringify({ seq: 1, type: "request", requester: "peter", text: 'He wrote "requester":"peter" here' }));
  insert.run("thr_a", 2, JSON.stringify({ seq: 2, type: "request", requester: "agent", text: "Build it" }));

  for (const migration of STORE_MIGRATIONS.slice(2)) db.exec(migration);

  const rows = db.prepare("SELECT payload FROM thread_events ORDER BY seq").all().map((row) => JSON.parse(row.payload));
  assert.deepEqual(
    rows.map((row) => [row.requester, row.text]),
    [
      ["you", 'He wrote "requester":"peter" here'],
      ["agent", "Build it"],
    ],
  );
  db.close();
});

test("token usage: every thread is read again for its latest token usage, and stored events stay", () => {
  const db = new Database(":memory:");
  const before = 4;
  for (const migration of STORE_MIGRATIONS.slice(0, before)) db.exec(migration);
  db.prepare("INSERT INTO thread_events (thread_id, seq, payload) VALUES (?, ?, ?)").run("thr_a", 4, JSON.stringify({ seq: 4, type: "turn-completed", outcome: "completed", error: null }));
  db.prepare("INSERT INTO thread_cursors (thread_id, last_seq, read_updated_at) VALUES (?, ?, ?)").run("thr_a", 900, 1234);

  db.exec(STORE_MIGRATIONS[before]);

  assert.deepEqual(db.prepare("SELECT last_seq, read_updated_at FROM thread_cursors").get(), { last_seq: 0, read_updated_at: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM thread_events").get().n, 1);
  db.close();
});

test("the index asks BB for token usage events", async () => {
  const { INDEXED_EVENT_TYPES } = await import("../src/events.ts");
  assert.ok(INDEXED_EVENT_TYPES.includes("thread/tokenUsage/updated"));
});

test("date ranges: the fixed 7-day metrics result becomes the 7-day range's, other commands take none, and old ranges are pruned", () => {
  const db = new Database(":memory:");
  const before = 5;
  for (const migration of STORE_MIGRATIONS.slice(0, before)) db.exec(migration);
  const insert = db.prepare("INSERT INTO command_results (project_id, kind, host_id, ran_at, ok, duration_ms, error, output) VALUES (?, ?, ?, ?, 1, 10, NULL, ?)");
  insert.run("proj_npi", "metrics", "host_mini", 1000, "{}");
  insert.run("proj_npi", "engineering", "host_mini", 1000, "{}");
  for (const migration of STORE_MIGRATIONS.slice(before)) db.exec(migration);
  const store = createStore(db);
  assert.equal(store.commandResults("proj_npi", "metrics", "7d").length, 1);
  assert.equal(store.commandResults("proj_npi", "metrics").length, 0);
  assert.equal(store.commandResults("proj_npi", "engineering").length, 1);

  const now = Date.now();
  const put = (rangeKey, ranAt) => store.putCommandResult({ projectId: "proj_npi", kind: "metrics", rangeKey, hostId: "host_mini", ranAt, ok: true, durationMs: 1, error: null, output: "{}" });
  put("30d", now - 3 * 86_400_000);
  put("14d", now);
  store.prune(0, "7d");
  assert.equal(store.commandResults("proj_npi", "metrics", "30d").length, 0, "a range no one asked for in two days is dropped");
  assert.equal(store.commandResults("proj_npi", "metrics", "14d").length, 1);
  assert.equal(store.commandResults("proj_npi", "metrics", "7d").length, 1, "the default range stays however old");
  db.close();
});
