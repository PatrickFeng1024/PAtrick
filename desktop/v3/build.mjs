import localePlugin from "./locale.mjs";
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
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
for (const f of ["index.html"]) copyFileSync(f, "dist/" + f);
