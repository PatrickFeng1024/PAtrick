import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { brandSource, makeIcon, verifyBrand } from "../mac-installer.mjs";

const master = readFileSync(brandSource);

test("the signed-off master is required before resizing", async (t) => {
  assert.equal(verifyBrand(master), master);
  assert.throws(() => verifyBrand(master.subarray(0, 25)), /PNG/);
  for (const offset of [0, 19, 23, 24, 25]) {
    const changed = Buffer.from(master);
    changed[offset] ^= 1;
    assert.throws(() => verifyBrand(changed), /RGBA/);
  }
  const dir = mkdtempSync(join(import.meta.dirname, "brand-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "altered.png");
  const changed = Buffer.from(master);
  changed[100] ^= 1;
  writeFileSync(file, changed);
  await assert.rejects(makeIcon(file, dir), /SHA-256/);
});

test(
  "macOS reads all ten sizes, including translucent edges, from the same PNG",
  {
    skip: process.platform !== "darwin",
  },
  async (t) => {
    const dir = mkdtempSync(join(import.meta.dirname, "brand-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const icon = await makeIcon(brandSource, dir);
    // Read native representations directly. Exporting 16/32 pt through iconutil
    // can change the RGB values of translucent pixels in the exported PNG.
    const samples = JSON.parse(
      execFileSync(
        "osascript",
        [
          "-l",
          "JavaScript",
          "-e",
          `ObjC.import("AppKit")
    function run([icon, set]) {
      const reps = $.NSImage.alloc.initWithContentsOfFile(icon).representations, result = [];
      function sample(rep, n) {
        return [[0,0], [n/2,0], [n/2,1], [n/2,n/2], [n-1,n-1]].map(([x,y]) => {
          const c = rep.colorAtXY(x,y).colorUsingColorSpace($.NSColorSpace.sRGBColorSpace);
          return [c.redComponent,c.greenComponent,c.blueComponent,c.alphaComponent].map(v => Math.round(v*255));
        });
      }
      for (let i = 0; i < reps.count; i++) {
        const r = reps.objectAtIndex(i), pt = Number(r.size.width), n = Number(r.pixelsWide);
        const filename = "/icon_" + pt + "x" + pt + (n === pt ? "" : "@2x") + ".png";
        const png = $.NSBitmapImageRep.imageRepWithData($.NSData.dataWithContentsOfFile(set + filename));
        if (Number(png.pixelsWide) !== n) throw Error(filename + " has width " + png.pixelsWide);
        result.push([pt, n, Number(r.pixelsHigh), sample(r, n), sample(png, n)]);
      }
      return JSON.stringify(result);
    }`,
          icon,
          join(dir, "PAtrick.iconset"),
        ],
        { encoding: "utf8" },
      ),
    );
    const sizes = [16, 32, 128, 256, 512].flatMap((pt) => [
      pt + "@1",
      pt + "@2",
    ]);
    assert.deepEqual(
      samples.map(([pt, n]) => pt + "@" + n / pt).sort(),
      sizes.sort(),
    );
    for (const [pt, width, height, actual, source] of samples) {
      assert.equal(width, height);
      assert.deepEqual(actual, source, pt + "pt, " + width + "px");
      assert.equal(actual[0][3], 0);
      assert.equal(actual[4][3], 0);
      const [, green, blue, alpha] = actual[3];
      assert.ok(green > 200 && blue < 125 && alpha > 225, "lime ribbon");
    }
  },
);
