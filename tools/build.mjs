// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

// Bundles the extension and the CLI with esbuild. `--minify` for releases.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
await build({
  entryPoints: ["src/extension.ts", "src/cli.ts"],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  mainFields: ["module", "main"],
  external: ["vscode"],
  outdir: "out",
  sourcemap: true,
  minify: process.argv.includes("--minify"),
  banner: { js: "/* Lockkeeper by Nujtech. Apache-2.0. */" },
  define: { __LOCKKEEPER_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "info",
});
