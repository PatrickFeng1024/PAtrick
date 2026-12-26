import localePlugin from "./locale.mjs";
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
process.chdir(import.meta.dirname);
mkdirSync("dist", { recursive: true });
const common = {
  absWorkingDir: import.meta.dirname,
  bundle: true,
  outdir: "dist",
  logLevel: "warning",
};
await build({
  ...common,
  entryPoints: ["main.mjs", "writer.mjs", "agy-history.mjs"],
  platform: "node",
  target: "node24",
  format: "esm",
  external: ["electron"],
  outExtension: { ".js": ".mjs" },
  banner: {
    js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);const __dirname=import.meta.dirname;",
  },
});
await build({
  ...common,
  plugins: [localePlugin()],
  loader: { ".svg": "dataurl" },
  entryPoints: ["ui.jsx"],
  platform: "browser",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  minify: true,
});
await build({
  ...common,
  entryPoints: ["preload.mjs"],
  platform: "node",
  external: ["electron"],
  format: "cjs",
  outExtension: { ".js": ".cjs" },
});
copyFileSync("index.html", "dist/index.html");
// The development Electron binary has no PAtrick bundle icon.
if (process.platform === "darwin")
  execFileSync("sips", [
    "-s",
    "format",
    "png",
    "patrick.svg",
    "--out",
    "dist/patrick.png",
  ]);
