// The contract between the server and the host worker. The worker runs three
// things: a project's configured read-only command (metrics, verification
// rows or the factory score) in that project's checkout on the machine that
// holds it, the Contributors view's two fixed GitHub reads through `gh`
// (src/github.ts), and the Spending tab's read of the plugin's own store on
// the BB server host (src/spending-store.ts).
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { REPO_PATTERN } from "./github";

/** The most stdout the worker returns; a metrics document or 14 days of rows fit well inside it. */
export const COMMAND_OUTPUT_MAX = 8 * 1024 * 1024;
export const COMMAND_TIMEOUT_MAX_MS = 10 * 60_000;
/** The most a GitHub read may print: 200 search results with their fields fit well inside it. */
export const GITHUB_OUTPUT_MAX = 4 * 1024 * 1024;
export const GITHUB_TIMEOUT_MS = 60_000;

const ghResult = z.object({
  code: z.number().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number(),
  timedOut: z.boolean(),
});

const PROJECT_ID = /^proj_[a-z0-9]+$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * A project command's environment: the worker's own, with node and npm on the
 * PATH, no colour, and the BB project it runs for as BB_PROJECT_ID. A command
 * such as metrics:factory reads that instead of matching the checkout's git
 * remote to a project, which fails once a repository moves.
 */
export function commandEnv(base: NodeJS.ProcessEnv, projectId: string, path?: string): NodeJS.ProcessEnv {
  return { ...base, ...(path === undefined ? {} : { PATH: path }), NO_COLOR: "1", BB_PROJECT_ID: projectId };
}

export const hostContract = defineRpcContract({
  run_command: {
    input: z.object({
      cwd: z.string().min(1).max(4096),
      command: z.string().min(1).max(4000),
      timeoutMs: z.number().int().min(1000).max(COMMAND_TIMEOUT_MAX_MS),
      projectId: z.string().regex(PROJECT_ID),
    }),
    output: z.object({
      code: z.number().nullable(),
      stdout: z.string(),
      stderr: z.string(),
      durationMs: z.number(),
      truncated: z.boolean(),
      timedOut: z.boolean(),
    }),
  },
  /** One repository's pull requests and issues updated since `since`, through gh's GraphQL API. Reads only. */
  github_search: {
    input: z.object({
      repo: z.string().regex(REPO_PATTERN),
      since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    output: ghResult,
  },
  /**
   * The spending section for one project's threads over a window, read only
   * from the plugin's store and Claude Code's transcripts. Only the BB server
   * host holds the store; any other machine answers `local: false`.
   */
  spending: {
    input: z.object({
      projectId: z.string().regex(PROJECT_ID),
      since: z.string().regex(ISO_TIME),
      until: z.string().regex(ISO_TIME),
      mergedPrs: z.number().int().nonnegative().nullable(),
    }),
    output: z.object({
      local: z.boolean(),
      /** The section as JSON, or null when this machine holds no store or the read failed. */
      spending: z.string().max(COMMAND_OUTPUT_MAX).nullable(),
      error: z.string().max(400).nullable(),
      durationMs: z.number(),
    }),
  },
  /** One pull request's head checks, description and latest comments, through gh's GraphQL API. Reads only. */
  github_pr_detail: {
    input: z.object({
      repo: z.string().regex(REPO_PATTERN),
      number: z.number().int().positive().max(999_999_999),
    }),
    output: ghResult,
  },
});
