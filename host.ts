// Host worker: runs a project's configured metrics, verification or
// engineering command in the project checkout and returns its output, and
// runs the Contributors view's two fixed GitHub reads (`gh api graphql`, a
// query, never a mutation) with arguments built from a validated repository
// and day or pull request number, never a shell. It runs nothing else.
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { githubArgs, githubDetailArgs } from "./src/github";
import { COMMAND_OUTPUT_MAX, GITHUB_OUTPUT_MAX, GITHUB_TIMEOUT_MS, hostContract } from "./src/host-contract";

/** The daemon's PATH may miss user installs; the command usually needs node and npm. */
function commandPath(): string {
  const extra = [dirname(process.execPath), join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  return [...new Set([...(process.env.PATH ?? "").split(":").filter(Boolean), ...extra])].join(":");
}

/** Runs gh with arguments from src/github.ts's builders, never a shell, and returns what it printed, capped. */
function runGh(args: string[], signal: AbortSignal): Promise<{ code: number | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn("gh", args, {
      env: { ...process.env, PATH: commandPath(), NO_COLOR: "1", GH_PROMPT_DISABLED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      signal,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > GITHUB_OUTPUT_MAX) child.kill("SIGTERM");
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4_000);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, GITHUB_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.slice(0, GITHUB_OUTPUT_MAX), stderr, durationMs: Date.now() - started, timedOut });
    });
  });
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    run_command: ({ cwd, command, timeoutMs }, ctx) => {
      if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
        throw new Error(`The project checkout ${cwd} is not a directory on this machine.`);
      }
      return new Promise((resolve, reject) => {
        const started = Date.now();
        const child = spawn("/bin/sh", ["-c", command], {
          cwd,
          env: { ...process.env, PATH: commandPath(), NO_COLOR: "1" },
          stdio: ["ignore", "pipe", "pipe"],
          signal: ctx.signal,
        });
        let stdout = "";
        let stderr = "";
        let truncated = false;
        let timedOut = false;
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          if (stdout.length + chunk.length > COMMAND_OUTPUT_MAX) {
            truncated = true;
            stdout += chunk.slice(0, Math.max(0, COMMAND_OUTPUT_MAX - stdout.length));
            child.kill("SIGTERM");
          } else {
            stdout += chunk;
          }
        });
        child.stderr.on("data", (chunk: string) => {
          stderr = (stderr + chunk).slice(-20_000);
        });
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
        }, timeoutMs);
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr, durationMs: Date.now() - started, truncated, timedOut });
        });
      });
    },
    github_search: ({ repo, since }, ctx) => runGh(githubArgs(repo, since), ctx.signal),
    github_pr_detail: ({ repo, number }, ctx) => runGh(githubDetailArgs(repo, number), ctx.signal),
  },
});
