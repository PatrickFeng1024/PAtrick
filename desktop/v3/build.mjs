import localePlugin from "./locale.mjs";
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { brandSource, verifyBrand } from "./mac-installer.mjs";
process.chdir(import.meta.dirname);
const {
  values: { outdir },
} = parseArgs({
  options: { outdir: { type: "string", default: "dist" } },
});
const icon = verifyBrand(readFileSync(brandSource));
mkdirSync(outdir, { recursive: true });
const common = {
  absWorkingDir: import.meta.dirname,
  bundle: true,
  outdir,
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
copyFileSync("index.html", join(outdir, "index.html"));
writeFileSync(join(outdir, "patrick.png"), icon);
