import { execFileSync } from "node:child_process";
import { copyFile, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";

// Keep both Retina and non-Retina representations, even at equal pixel sizes.
export async function makeIcon(svg, dir) {
  const set = join(dir, "PAtrick.iconset");
  const icon = join(dir, "PAtrick.icns");
  await mkdir(set);
  for (const pt of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(pt * scale);
      const name = `icon_${pt}x${pt}${scale === 2 ? "@2x" : ""}.png`;
      execFileSync("sips", [
        "-s",
        "format",
        "png",
        "-z",
        pixels,
        pixels,
        svg,
        "--out",
        join(set, name),
      ]);
    }
  }
  execFileSync("iconutil", ["-c", "icns", "-o", icon, set]);
  return icon;
}

export async function makeDiskImage(bundle, icon, dir, out) {
  const disk = join(dir, "installer.sparseimage");
  const mount = join(dir, "mount");
  execFileSync("hdiutil", [
    "create",
    "-quiet",
    "-size",
    "640m",
    "-type",
    "SPARSE",
    "-fs",
    "HFS+",
    "-volname",
    "PAtrick",
    disk,
  ]);
  execFileSync("hdiutil", [
    "attach",
    "-quiet",
    "-nobrowse",
    "-noautoopen",
    "-mountpoint",
    mount,
    disk,
  ]);
  try {
    execFileSync("ditto", [bundle, join(mount, "PAtrick.app")]);
    await symlink("/Applications", join(mount, "Applications"));
    // Set the custom-icon bit on the volume itself. Copying a source folder
    // into a new image loses that folder's Finder flags.
    await copyFile(icon, join(mount, ".VolumeIcon.icns"));
    execFileSync("SetFile", ["-a", "C", mount]);
    execFileSync("codesign", [
      "--verify",
      "--deep",
      "--strict",
      join(mount, "PAtrick.app"),
    ]);
  } finally {
    execFileSync("hdiutil", ["detach", "-quiet", mount]);
  }
  execFileSync("hdiutil", [
    "convert",
    "-quiet",
    disk,
    "-format",
    "UDZO",
    "-ov",
    "-o",
    out,
  ]);
  execFileSync("hdiutil", ["verify", "-quiet", out]);
}

// Finder stores custom *file* icons in extended attributes. The signed app
// and the mounted volume above carry their own icons inside the download.
export function setFinderIcons(icon, ...files) {
  execFileSync("swift", [
    "-e",
    `import AppKit
    let icon = NSImage(contentsOfFile: CommandLine.arguments[1])!
    for file in CommandLine.arguments.dropFirst(2) {
      guard NSWorkspace.shared.setIcon(icon, forFile: file, options: []) else {
        fatalError("Could not assign a Finder icon to " + file)
      }
    }`,
    icon,
    ...files,
  ]);
}
