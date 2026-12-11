// The contract between the server and the host worker. The worker runs two
// things: a project's configured read-only command (metrics, verification
// rows or the factory score) in that project's checkout on the machine that
// holds it, and the Contributors view's two fixed GitHub reads through `gh`
// (src/github.ts).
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

export const hostContract = defineRpcContract({
  run_command: {
    input: z.object({
      cwd: z.string().min(1).max(4096),
      command: z.string().min(1).max(4000),
      timeoutMs: z.number().int().min(1000).max(COMMAND_TIMEOUT_MAX_MS),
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
  /** One pull request's head checks, description and latest comments, through gh's GraphQL API. Reads only. */
  github_pr_detail: {
    input: z.object({
      repo: z.string().regex(REPO_PATTERN),
      number: z.number().int().positive().max(999_999_999),
    }),
    output: ghResult,
  },
});
