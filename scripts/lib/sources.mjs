// Where scripts/factory-spending.mjs reads from on disk, read only: the
// Factory plugin's SQLite store. Claude Code's transcripts are found by
// src/spending-store.ts, which the host worker shares.
import { existsSync } from "node:fs";

const DAY = 86_400_000;

/** "7d" counts back from now; anything else is a time. */
export function windowBound(value, now) {
  const days = /^(\d+)d$/.exec(value ?? "");
  if (days !== null) return new Date(now - Number(days[1]) * DAY).toISOString();
  const at = Date.parse(value);
  if (!Number.isFinite(at)) throw new Error(`${value} is not a time or a number of days such as 7d.`);
  return new Date(at).toISOString();
}

/** The store's threads and spending events, through node:sqlite opened read only. */
export async function readStore(path, readLedger) {
  if (!existsSync(path)) throw new Error(`No Factory store at ${path}.`);
  process.removeAllListeners("warning"); // node:sqlite's experimental notice is not the script's output
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return readLedger(db);
  } finally {
    db.close();
  }
}
