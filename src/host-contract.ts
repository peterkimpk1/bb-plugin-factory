// The contract between the server and the host worker. The worker runs one
// thing: a project's configured read-only command (metrics or verification
// rows) in that project's checkout on the machine that holds it.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** The most stdout the worker returns; a metrics document or 14 days of rows fit well inside it. */
export const COMMAND_OUTPUT_MAX = 8 * 1024 * 1024;
export const COMMAND_TIMEOUT_MAX_MS = 10 * 60_000;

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
});
