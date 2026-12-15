#!/usr/bin/env node
/**
 * Bundles React + ReactDOM + Sucrase into a single self-contained static file
 * (`public/sandbox-runtime.js`) that is injected into opaque-origin JSX iframes
 * so interactive visualizations work offline under `default-src 'none'`.
 */
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

await build({
  entryPoints: [join(root, "lib", "sandbox-runtime-entry.ts")],
  outfile: join(root, "public", "sandbox-runtime.js"),
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: ["es2020"],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

console.log("Built dashboard/public/sandbox-runtime.js");
