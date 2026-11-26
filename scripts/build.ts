#!/usr/bin/env bun
/**
 * Workspace build script for bundling self-contained Antigravity plugins using `Bun.build`.
 *
 * Every plugin script is bundled into a standalone, zero-external-dependency
 * Node.js ESM module under `plugins/<name>/scripts/*.mjs` with mode 0755 so
 * that `agy plugin install ./plugins/<name>` works on Node.js 20+ without
 * `node_modules` or Bun installed on the user's machine.
 */

import { chmod, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const PLUGIN_TARGETS = [
  {
    plugin: "jev-judge",
    entries: [
      { input: "src/pretool-judge.ts", output: "scripts/pretool-judge.mjs" },
      { input: "src/stop-judge.ts", output: "scripts/stop-judge.mjs" },
    ],
  },
];

async function main() {
  for (const target of PLUGIN_TARGETS) {
    const pluginDir = path.join(repoRoot, "plugins", target.plugin);
    const outDir = path.join(pluginDir, "scripts");
    await mkdir(outDir, { recursive: true });

    for (const entry of target.entries) {
      const entryPoint = path.join(pluginDir, entry.input);
      const outfile = path.join(pluginDir, entry.output);
      const naming = path.basename(outfile);

      const startedAt = performance.now();
      const result = await Bun.build({
        entrypoints: [entryPoint],
        outdir: path.dirname(outfile),
        naming,
        target: "node",
        format: "esm",
        minify: true,
        sourcemap: "none",
        packages: "bundle",
        banner: "#!/usr/bin/env node",
      });

      if (!result.success) {
        for (const log of result.logs) {
          console.error(log);
        }
        throw new Error(`Bun.build failed for ${entry.input}`);
      }

      await chmod(outfile, 0o755);
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const sizeKb = ((result.outputs[0]?.size ?? 0) / 1024).toFixed(1);
      console.log(`Built ${path.relative(repoRoot, outfile)} (${sizeKb}kb, 0755) in ${elapsedMs}ms`);
    }

    const builtFiles = await readdir(outDir);
    if (builtFiles.length === 0) {
      throw new Error(`No output files built for plugin ${target.plugin}`);
    }
  }
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exit(1);
});
