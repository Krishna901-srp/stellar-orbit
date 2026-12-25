// Bundles the desktop app's main process (desktop/main.ts and the Warden code it
// uses) into one file, desktop/dist/main.mjs. The packaged app then ships that
// file, web/, fixtures/ and the vault WASM, and no node_modules at all.
import { build } from "esbuild";

// --release (used by desktop:dist): minified, no source map. keepNames keeps
// function and class names, which some libraries and error messages rely on.
const release = process.argv.includes("--release");

await build({
  entryPoints: ["desktop/main.ts"],
  outfile: "desktop/dist/main.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["electron"],
  // The command-line entry points (`if (import.meta.main) …`) must never run inside the app.
  define: { "import.meta.main": "false" },
  // Some dependencies still call require(); give them one.
  banner: { js: "import { createRequire as __wardenRequire } from 'node:module'; const require = __wardenRequire(import.meta.url);" },
  minify: release,
  keepNames: true,
  sourcemap: release ? false : "linked",
  legalComments: "linked",
  logLevel: "warning",
});
console.log(`Built desktop/dist/main.mjs${release ? " (release)" : ""}`);
