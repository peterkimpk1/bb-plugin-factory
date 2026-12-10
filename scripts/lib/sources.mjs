// Where scripts/factory-spending.mjs reads from on disk, all read only: the
// Factory plugin's SQLite store and Claude Code session transcripts, found
// the way Burn finds them (<projects dir>/<project>/<session id>.jsonl and its
// subagents/agent-*.jsonl files).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DAY = 86_400_000;
const SAFE_ID = /^[a-zA-Z0-9_-]+$/;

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

/** Claude Code's projects directory, as Burn resolves it. */
export function defaultClaudeProjects(env = process.env) {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
}

function subagentFiles(dir) {
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return names.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return subagentFiles(path);
    return entry.isFile() && entry.name.startsWith("agent-") && entry.name.endsWith(".jsonl") ? [path] : [];
  });
}

/** A session's transcript files, or null when no project directory holds it. */
export function sessionFiles(projectsDir, sessionId) {
  if (!SAFE_ID.test(sessionId)) return null;
  let projects;
  try {
    projects = readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return null;
  }
  const files = [];
  for (const project of projects) {
    const main = join(projectsDir, project.name, `${sessionId}.jsonl`);
    if (!existsSync(main) || !statSync(main).isFile()) continue;
    files.push({ content: readFileSync(main, "utf8"), subagent: false });
    for (const path of subagentFiles(join(projectsDir, project.name, sessionId, "subagents"))) files.push({ content: readFileSync(path, "utf8"), subagent: true });
  }
  return files.length === 0 ? null : files;
}
