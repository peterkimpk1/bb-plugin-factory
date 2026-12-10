// What every Factory script shares: read one JSON document from --input or
// stdin, print one JSON document on stdout, and on failure print a message on
// stderr and exit 1 with nothing on stdout. The plugin's TypeScript loads
// through the resolve hook, so a script imports it after this module.
import "./resolve.mjs";
import { readFileSync } from "node:fs";

/** The input document: the file named by --input, or stdin when it is "-" or left out. */
export function readInput(path) {
  const text = readFileSync(path === undefined || path === "-" ? 0 : path, "utf8");
  return JSON.parse(text);
}

/** Runs `work` and prints its result, or reports its failure as `name failed: ...`. */
export async function main(name, work) {
  try {
    const result = await work();
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${name} failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
