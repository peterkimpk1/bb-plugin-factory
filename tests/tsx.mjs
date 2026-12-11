// Lets node:test render the pages: .tsx files are compiled with the
// TypeScript compiler the typecheck already uses (JSX only, no type check),
// `@/` resolves to the plugin root as in tsconfig.json, and the plugin's own
// JSON imports load as modules, as the bundler loads them. Plain .ts still
// goes through Node's type stripping.
import { createRequire, registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../", import.meta.url);
const ts = createRequire(ROOT)("typescript");
const COMPILER = { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };

const own = (url) => url !== undefined && url.startsWith(ROOT.href) && !url.includes("/node_modules/");

function firstOf(candidates, context, next) {
  let failure;
  for (const candidate of candidates) {
    try {
      return next(candidate, context);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

registerHooks({
  resolve(specifier, context, next) {
    if (!own(context.parentURL)) return next(specifier, context);
    const local = specifier.startsWith("@/") ? new URL(specifier.slice(2), ROOT).href : specifier;
    const relative = local.startsWith("./") || local.startsWith("../") || local.startsWith(ROOT.href);
    if (relative && !/\.[a-z]+$/.test(local)) return firstOf([`${local}.ts`, `${local}.tsx`, `${local}/index.ts`], context, next);
    if (relative && local.endsWith(".js")) return firstOf([local.replace(/\.js$/, ".ts"), local.replace(/\.js$/, ".tsx"), local], context, next);
    return next(local, context);
  },
  load(url, context, next) {
    if (!own(url)) return next(url, context);
    if (url.endsWith(".tsx")) {
      const fileName = fileURLToPath(url);
      const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), { compilerOptions: COMPILER, fileName });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    if (url.endsWith(".json")) return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
    return next(url, context);
  },
});
