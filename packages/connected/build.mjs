import { build } from "esbuild";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));

// Bundle the CLI. The engine is TypeScript source in this workspace, so it goes inside.
// Everything else is installed from npm next to it.
const pkg = JSON.parse(readFileSync(at("./package.json"), "utf8"));
rmSync(at("./dist"), { recursive: true, force: true });
await build({
  absWorkingDir: at("."),
  entryPoints: ["src/bin.ts"],
  outdir: "dist",
  bundle: true,
  splitting: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: { js: "#!/usr/bin/env node" },
  external: Object.keys(pkg.dependencies).flatMap((d) => [d, `${d}/*`]),
  logLevel: "info",
});

// Ship the built extension too. The daemon also loads its checks from there.
execFileSync("pnpm", ["--filter", "@loupe/extension", "build"], { cwd: at("../../"), stdio: "inherit" });
cpSync(at("../extension/.output/chrome-mv3"), at("./dist/extension"), { recursive: true });

// npm shows the README that sits next to package.json.
cpSync(at("../../README.md"), at("./README.md"));
