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
const appBundleId = "com.patrick.local.desktop";
const privacy = {
  NSMicrophoneUsageDescription:
    "仅在你开启听写时使用麦克风，将语音转成草稿文字。",
  NSSpeechRecognitionUsageDescription:
    "仅在本机识别听写内容，识别结果由你确认后发送。",
};
const [path] = await packager({
  dir: staging,
  name: "PAtrick",
  appBundleId,
  extendInfo: privacy,
  platform: "darwin",
  arch: process.arch,
  out,
  asar: true,
  overwrite: true,
  prune: false,
  electronVersion: devDependencies.electron,
  appCategoryType: "public.app-category.productivity",
});
const bundle = join(path, "PAtrick.app");
const helper = join(bundle, "Contents", "Helpers", "PAtrickDictation");
if (process.arch === "arm64") {
  await mkdir(join(bundle, "Contents", "Helpers"), { recursive: true });
  // Include usage descriptions in both the responsible app and the CLI's Mach-O.
  const plist = join(staging, "Dictation.plist");
  const id = appBundleId + ".dictation";
  await writeFile(
    plist,
    JSON.stringify({
      CFBundleIdentifier: id,
      CFBundleName: "PAtrick",
      CFBundleExecutable: "PAtrickDictation",
      ...privacy,
    }),
  );
  execFileSync("plutil", ["-convert", "xml1", plist]);
  execFileSync("xcrun", [
    "swiftc",
    "-O",
    "-target",
    "arm64-apple-macosx13.0",
    join(root, "Dictation.swift"),
    "-o",
    helper,
    "-Xlinker",
    "-sectcreate",
    "-Xlinker",
    "__TEXT",
    "-Xlinker",
    "__info_plist",
    "-Xlinker",
    plist,
  ]);
  execFileSync("codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    id,
    helper,
  ]);
}
await rm(staging, { recursive: true, force: true });
execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle]);
execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
if (process.arch === "arm64")
  execFileSync("codesign", ["--verify", "--strict", helper]);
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
