// Lets node:test and the scripts import the plugin's bundler-style TypeScript (extensionless
// relative imports) through Node's own type stripping. Only the plugin's own
// files are rewritten; dependencies resolve as usual.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    const fromPlugin = context.parentURL !== undefined && !context.parentURL.includes("/node_modules/");
    if (fromPlugin && (specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/.test(specifier)) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
