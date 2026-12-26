import { packager } from "@electron/packager";
import { cp, mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
if (process.platform !== "darwin") throw Error("Mac build only");
const root = import.meta.dirname;
const staging = await mkdtemp(join(tmpdir(), "pat-mac-"));
const out = join(root, "dist", "mac");
await mkdir(out, { recursive: true });
for (const name of [
  "index.html",
  "main.mjs",
  "writer.mjs",
  "agy-history.mjs",
  "preload.cjs",
  "ui.js",
  "ui.css",
])
  await cp(join(root, "dist", name), join(staging, name));
const { version, devDependencies } = JSON.parse(
  await readFile(join(root, "package.json")),
);
await writeFile(
  join(staging, "package.json"),
  JSON.stringify({
    name: "patrick-desktop",
    productName: "PAtrick",
    version,
    main: "main.mjs",
    type: "module",
  }),
);
const [path] = await packager({
  dir: staging,
  name: "PAtrick",
  appBundleId: "com.patrick.local.desktop",
  platform: "darwin",
  arch: process.arch,
  out,
  asar: true,
  overwrite: true,
  prune: false,
  electronVersion: devDependencies.electron,
  appCategoryType: "public.app-category.productivity",
});
await rm(staging, { recursive: true, force: true });
const bundle = join(path, "PAtrick.app");
execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle]);
execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
const zip = join(out, "PAtrick-" + version + "-mac-" + process.arch + ".zip");
execFileSync("ditto", ["-c", "-k", "--keepParent", bundle, zip]);
await writeFile(
  zip + ".sha256",
  createHash("sha256")
    .update(await readFile(zip))
    .digest("hex") +
    "  " +
    zip.split("/").pop() +
    "\n",
);
console.log("Local ad hoc test build", bundle);
