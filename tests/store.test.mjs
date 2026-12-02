// The index's own migrations, on a real SQLite file in memory.
import "./resolve.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { STORE_MIGRATIONS } = await import("../src/store.ts");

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
