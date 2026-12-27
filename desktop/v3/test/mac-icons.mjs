// Run against the release files, including after a download without xattrs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { extractFile } from "@electron/asar";
import { brandSource, verifyBrand } from "../mac-installer.mjs";
import pkg from "../package.json" with { type: "json" };

const run = (tool, ...args) =>
  execFileSync(tool, args, { encoding: "utf8" }).trim();
const out = resolve(
  process.argv[2] ?? join(import.meta.dirname, "../dist/mac"),
);
const base = join(out, `PAtrick-${pkg.version}-mac-${process.arch}`);
const home = mkdtempSync(join(tmpdir(), "patrick-installer-"));
const volume = join(home, "volume");
const installed = join(home, "Applications/PAtrick.app");
const unzipped = join(home, "PAtrick.app");
const dmg = join(home, basename(base) + ".dmg");
let mounted = false;
try {
  run("ditto", "-x", "-k", base + ".dmg.zip", home);
  run("cmp", base + ".dmg", dmg);
  assert.equal(run("GetFileInfo", "-aC", dmg), "1");
  assert.match(run("xattr", dmg), /^com\.apple\.ResourceFork$/m);
  run("ditto", "-x", "-k", base + ".zip", home);
  run(
    "hdiutil",
    "attach",
    "-quiet",
    "-readonly",
    "-nobrowse",
    "-noautoopen",
    "-mountpoint",
    volume,
    dmg,
  );
  mounted = true;
  assert.equal(run("GetFileInfo", "-aC", volume), "1");
  assert.equal(readlinkSync(join(volume, "Applications")), "/Applications");
  run("ditto", join(volume, "PAtrick.app"), installed);
  const volumeIcon = join(volume, ".VolumeIcon.icns");
  for (const app of [installed, unzipped]) {
    run("codesign", "--verify", "--strict", "--deep", app);
    const plist = join(app, "Contents/Info.plist");
    const file = run("plutil", "-extract", "CFBundleIconFile", "raw", plist);
    assert.equal(file, "PAtrick.icns");
    run("cmp", volumeIcon, join(app, "Contents/Resources", file));
  }
  const asar = "Contents/Resources/app.asar";
  run("cmp", join(installed, asar), join(unzipped, asar));
  const master = verifyBrand(readFileSync(brandSource));
  assert.ok(extractFile(join(installed, asar), "patrick.png").equals(master));
  const set = join(home, "release.iconset");
  run("iconutil", "-c", "iconset", "-o", set, volumeIcon);
  for (const pt of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const png = readFileSync(
        join(set, `icon_${pt}x${pt}${scale === 2 ? "@2x" : ""}.png`),
      );
      assert.equal(png.readUInt32BE(16), pt * scale);
      assert.equal(png.readUInt32BE(20), pt * scale);
      assert.equal(png[25], 6, "expected RGBA");
    }
  }
  console.log(
    "PASS installer Finder metadata, volume, app copy, ZIP, signatures, original PNG and all 10 icon sizes",
  );
} finally {
  if (mounted) run("hdiutil", "detach", "-quiet", volume);
  rmSync(home, { force: true, recursive: true });
}
