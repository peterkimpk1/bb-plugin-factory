// Builds demo/dist/factory-views-demo.html: one self-contained file with the
// plugin's pages on synthetic data. Needs `bb plugin build` first (for
// dist/app.css), esbuild, and lucide-react for the icon stand-in:
//
//   DEMO_DEPS=/path/with/node_modules ESBUILD=/path/to/esbuild/lib/main.js node demo/build.mjs
//
// DEMO_DEPS holds lucide-react; ESBUILD points at esbuild's JS API.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const deps = process.env.DEMO_DEPS;
if (deps === undefined || process.env.ESBUILD === undefined) throw new Error("Set DEMO_DEPS and ESBUILD; see the header of demo/build.mjs.");
const esbuild = createRequire(import.meta.url)(process.env.ESBUILD);

const result = await esbuild.build({
  entryPoints: [join(here, "main.tsx")],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', __BB_PLUGIN_ID__: '"factory-views"' },
  alias: {
    "@get-bb/plugin-sdk/app": join(here, "sdk-shim.tsx"),
    react: join(root, "node_modules/react"),
    "react-dom": join(root, "node_modules/react-dom"),
  },
  nodePaths: [join(root, "node_modules"), join(deps, "node_modules")],
  tsconfig: join(root, "tsconfig.json"),
  logLevel: "warning",
});
const js = result.outputFiles[0].text.replaceAll("</script", "<\\/script");
// The layer order puts the demo's base reset under the plugin's utilities, as in BB.
const css = "@layer properties, theme, base, utilities;\n" + readFileSync(join(root, "dist/app.css"), "utf8") + "\n" + readFileSync(join(here, "theme.css"), "utf8");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory views demo</title>
<style>${css}</style>
</head>
<body>
<div id="root" data-bb-plugin="factory-views"></div>
<script>${js}</script>
</body>
</html>
`;
mkdirSync(join(here, "dist"), { recursive: true });
const out = join(here, "dist/factory-views-demo.html");
writeFileSync(out, html);
console.log(`${out} (${Math.round(html.length / 1024)} KB)`);
