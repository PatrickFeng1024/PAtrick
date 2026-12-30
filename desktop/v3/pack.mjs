import checksums from "electron/checksums.json" with { type: "json" };
import { packager } from "@electron/packager";
import { createReadStream } from "node:fs";
import { cp, mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { makeDiskImage, makeIcon, setFinderIcons } from "./mac-installer.mjs";
if (process.platform !== "darwin") throw Error("Mac build only");
const root = import.meta.dirname;
const temp = await mkdtemp(join(tmpdir(), "pat-mac-"));
const staging = join(temp, "source");
const out = join(root, "dist", "mac");
await mkdir(staging);
await mkdir(out, { recursive: true });
for (const name of [
  "index.html",
  "main.mjs",
  "writer.mjs",
  "agy-history.mjs",
  "preload.cjs",
  "ui.js",
  "ui.css",
  "patrick.png",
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
const icon = await makeIcon(join(staging, "patrick.png"), temp);
const privacy = {
  NSMicrophoneUsageDescription:
    "仅在你开启听写时使用麦克风，将语音转成草稿文字。",
  NSSpeechRecognitionUsageDescription:
    "仅在本机识别听写内容，识别结果由你确认后发送。",
};
// Use the manifest shipped by the lockfile-pinned dependency. @electron/get
// verifies the ZIP on cache hits too, without fetching a second manifest.
const archive = `electron-v${devDependencies.electron}-darwin-${process.arch}.zip`;
if (!/^[0-9a-f]{64}$/u.test(checksums[archive] ?? ""))
  throw Error("Missing checksum for the pinned Electron archive");
const [path] = await packager({
  download: { checksums },
  dir: staging,
  name: "PAtrick",
  appBundleId,
  icon,
  extendInfo: { ...privacy, CFBundleIconFile: "PAtrick.icns" },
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
const resources = join(bundle, "Contents", "Resources");
const iconFile = execFileSync(
  "plutil",
  [
    "-extract",
    "CFBundleIconFile",
    "raw",
    join(bundle, "Contents", "Info.plist"),
  ],
  { encoding: "utf8" },
).trim();
if (
  iconFile !== "PAtrick.icns" ||
  !(await readFile(icon)).equals(await readFile(join(resources, iconFile)))
)
  throw Error("Application icon does not match the sidebar mark");
await rm(join(resources, "electron.icns"), { force: true });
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
execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle]);
execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
if (process.arch === "arm64")
  execFileSync("codesign", ["--verify", "--strict", helper]);
const base = join(out, "PAtrick-" + version + "-mac-" + process.arch);
const zip = base + ".zip";
const dmg = base + ".dmg";
const installer = dmg + ".zip";
execFileSync("ditto", ["-c", "-k", "--keepParent", bundle, zip]);
await makeDiskImage(bundle, icon, temp, dmg);
setFinderIcons(icon, dmg);
// A plain HTTP download drops Finder metadata. Archive the disk image's
// resource fork as AppleDouble so Finder restores the custom installer icon.
execFileSync("ditto", [
  "-c",
  "-k",
  "--zlibCompressionLevel",
  "0",
  "--sequesterRsrc",
  dmg,
  installer,
]);
setFinderIcons(icon, zip, installer);
for (const file of [zip, dmg, installer]) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  await writeFile(
    file + ".sha256",
    hash.digest("hex") + "  " + basename(file) + "\n",
  );
}
await rm(temp, { recursive: true, force: true });
console.log("Local ad hoc test build", bundle);
