#!/usr/bin/env node
/**
 * Workspace build script for bundling self-contained Antigravity plugins.
 *
 * Every plugin script is bundled into a standalone, zero-external-dependency
 * Node.js ESM module under `plugins/<name>/scripts/*.mjs` with mode 0755 so
 * that `agy plugin install ./plugins/<name>` works without node_modules.
 */

import { chmod, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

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

      await build({
        entryPoints: [entryPoint],
        outfile,
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node20",
        minify: true,
        sourcemap: false,
        packages: "bundle",
        banner: {
          js: "#!/usr/bin/env node",
        },
        tsconfig: path.join(repoRoot, "tsconfig.json"),
        logLevel: "info",
      });

      await chmod(outfile, 0o755);
      console.log(`Built ${path.relative(repoRoot, outfile)} (0755)`);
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
