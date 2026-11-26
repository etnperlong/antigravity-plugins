#!/usr/bin/env bun
/**
 * Workspace build script for bundling self-contained Antigravity plugins using `Bun.build`.
 *
 * Every plugin script is bundled into a standalone, zero-external-dependency
 * Node.js ESM module under `plugins/<name>/scripts/*.mjs` with mode 0755 so
 * that `agy plugin install ./plugins/<name>` works on Node.js 22+ without
 * `node_modules` or Bun installed on the user's machine.
 */

import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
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
      { input: "src/judge-mcp.ts", output: "scripts/judge-mcp.mjs" },
    ],
  },
];

async function writeThirdPartyNotices(pluginDir: string, packages: Map<string, string>) {
  if (!packages.size) return;
  const sections = [];
  for (const [dir, name] of [...packages].sort(([, a], [, b]) => a.localeCompare(b, "en"))) {
    const files = await readdir(dir);
    const notices = files.filter((file) => /^(?:licen[sc]e|copying|notice)(?:[.-].*)?$/i.test(file)).sort();
    if (!notices.length) throw new Error("Missing license notice for bundled dependency " + name);
    const contents = await Promise.all(notices.map((file) => readFile(path.join(dir, file), "utf8")));
    sections.push(name + "\n" + contents.map((text) => text.trimEnd()).join("\n\n"));
  }
  await writeFile(path.join(pluginDir, "THIRD_PARTY_NOTICES.txt"), sections.join("\n\n") + "\n");
}

async function main() {
  for (const target of PLUGIN_TARGETS) {
    const pluginDir = path.join(repoRoot, "plugins", target.plugin);
    const outDir = path.join(pluginDir, "scripts");
    await mkdir(outDir, { recursive: true });
    const packages = new Map<string, string>();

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
        metafile: true,
        banner: "#!/usr/bin/env node",
      });

      if (!result.success) {
        for (const log of result.logs) {
          console.error(log);
        }
        throw new Error(`Bun.build failed for ${entry.input}`);
      }

      if (!result.metafile) throw new Error("Bun did not return dependency metadata");
      for (const output of Object.values(result.metafile.outputs)) {
        for (const [file, info] of Object.entries(output.inputs)) {
          if (!info.bytesInOutput) continue;
          const filename = path.resolve(file).split(path.sep).join("/");
          const marker = "/node_modules/";
          const start = filename.lastIndexOf(marker);
          if (start < 0) continue;
          const parts = filename.slice(start + marker.length).split("/", 2);
          const name = parts[0]?.startsWith("@") ? parts.join("/") : parts[0];
          if (name) packages.set(filename.slice(0, start + marker.length + name.length), name);
        }
      }

      await chmod(outfile, 0o755);
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const sizeKb = ((result.outputs[0]?.size ?? 0) / 1024).toFixed(1);
      console.log(`Built ${path.relative(repoRoot, outfile)} (${sizeKb}kb, 0755) in ${elapsedMs}ms`);
    }
    await writeThirdPartyNotices(pluginDir, packages);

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
