/* global window, document, Image, getComputedStyle */
// Run with node test/desktop-brand.mjs and a local Playwright Chromium.
// Only the synthetic fixture is opened. No Electron main process, IPC or account.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { brandSource } from "../mac-installer.mjs";

const root = join(import.meta.dirname, "..");
const fixture = `
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import "./ui.css";
  import Brand, { StartupIcon } from "./Brand.jsx";
  const root = createRoot(document.getElementById("root"));
  window.actions = 0;
  window.show = work => flushSync(() => root.render(
    <div className="shell">
      <aside data-platform="darwin" onClick={() => window.actions++}>
        <Brand work={work}/>
        <div className="line"><button id="next">新建项目</button></div>
      </aside>
      <main><StartupIcon/><textarea defaultValue="草稿" /></main>
    </div>));
  window.show({id:"A", generation:1, rev:1, status:"active"});
  window.motion = () => document.getAnimations().map(a => a.effect.getTiming().duration);
  window.closeFixture = () => root.unmount();
`;

test("offline build, sidebar interactions and first authorization", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, "brand-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, ["build.mjs", "--outdir", dir], { cwd: root });
  const bundled = readFileSync(join(dir, "patrick.png"));
  assert.ok(bundled.equals(readFileSync(brandSource)));
  const html = readFileSync(join(dir, "index.html"), "utf8");
  writeFileSync(join(dir, "fixture.html"), html.replaceAll("ui.", "fixture."));
  await build({
    absWorkingDir: root,
    stdin: { contents: fixture, resolveDir: root, loader: "jsx" },
    outfile: join(dir, "fixture.js"),
    bundle: true,
    jsx: "automatic",
    loader: { ".svg": "dataurl" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({
    args: ["--disable-background-networking"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    offline: true,
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (req) => {
    if (!req.url().startsWith(pathToFileURL(dir + "/").href))
      errors.push(req.url());
  });
  await page.goto(pathToFileURL(join(dir, "fixture.html")).href);
  const button = page.getByRole("button", { name: "重播流光" });
  const motion = () => page.evaluate(() => window.motion());
  const settle = () =>
    page.evaluate(async () => {
      await Promise.all(document.getAnimations().map((a) => a.finished));
    });
  const mark = () =>
    page
      .locator(".patrick-marker svg")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.firstElementChild.getAttribute("fill")),
      );
  const show = (work) =>
    page.evaluate((w) => {
      window.show(w);
      return window.motion();
    }, work);
  const active = { id: "A", status: "active", generation: 2, rev: 4 };
  const waiting = {
    ...active,
    status: "waiting",
    rev: 5,
    question: { id: "q" },
  };
  const done = { ...active, status: "done", rev: 8, verdict: { passed: true } };

  await t.test(
    "full canvas, layout, transparency and lime detail at small sizes",
    async () => {
      await button.waitFor();
      assert.deepEqual(await motion(), []);
      const box = await button.boundingBox();
      assert.ok(box.y >= 36, "leave the macOS window controls clear");
      assert.equal(box.width, 49);
      assert.equal(box.height, 49);
      const logo = await button.screenshot();
      const pixels = await page.evaluate(async (png) => {
        const sample = new Image();
        sample.src = "data:image/png;base64," + png;
        await sample.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 49;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(sample, 0, 0, 49, 49);
        return [
          [5, 24],
          [44, 24],
          [24, 4],
          [24, 45],
          [25, 18],
          [25, 12],
        ].map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
      }, logo.toString("base64"));
      const surface = await page
        .locator("aside")
        .evaluate((el) =>
          getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number),
        );
      const ink = pixels.pop();
      assert.ok(ink[1] > 200 && ink[2] < 140, "retain the lime ribbon");
      for (const pixel of pixels)
        assert.deepEqual(
          pixel,
          [...surface.slice(0, 3), 255],
          "sidebar visible on all four sides and through P",
        );
      assert.equal(await page.locator("main img").count(), 1);
      assert.equal(await page.locator("main button").count(), 0);
      const [images, sizes] = await page.evaluate(async (png) => {
        const images = [...document.images];
        // Chromium treats file: images as opaque origins. Decode the same
        // bundled bytes separately for pixel sampling without changing CSP.
        const sample = new Image();
        sample.src = "data:image/png;base64," + png;
        await Promise.all([...images, sample].map((i) => i.decode()));
        const sizes = [16, 32, 48, 49, 50, 64, 98, 100, 128].map((n) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = n;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(sample, 0, 0, n, n);
          const { data } = ctx.getImageData(0, 0, n, n);
          let coverage = 0;
          for (let i = 3; i < data.length; i += 4) coverage += data[i] / 255;
          const mid = (Math.floor(n / 2) * n + Math.floor(n / 2)) * 4;
          return [
            n,
            coverage / n / n,
            data[3],
            data.at(-1),
            data[mid + 1],
            data[mid + 2],
          ];
        });
        return [
          images.map((i) => [
            i.getAttribute("src"),
            i.width,
            i.height,
            i.naturalWidth,
            getComputedStyle(i).objectFit,
            i.draggable,
          ]),
          sizes,
        ];
      }, bundled.toString("base64"));
      assert.deepEqual(
        images,
        [49, 50].map((n) => ["./patrick.png", n, n, 1254, "contain", false]),
      );
      for (const [n, alpha, a, b, green, blue] of sizes)
        assert.ok(
          a === 0 &&
            b === 0 &&
            alpha > 0.77 &&
            alpha < 0.85 &&
            green > 200 &&
            blue < 125,
          n + "px",
        );
    },
  );

  await t.test(
    "one sweep per live execution, no replays or stale badges",
    async () => {
      await show({ ...active, generation: 1, rev: 2, status: "paused" });
      assert.deepEqual(await show({ ...active, generation: 1, rev: 3 }), []);
      assert.deepEqual(await show(active), [480]);
      assert.ok(
        await page.evaluate((work) => {
          const [first] = document.getAnimations();
          for (let i = 0; i < 50; i++)
            window.show({ ...work, seq: i, progress: i });
          return document.getAnimations()[0] === first;
        }, active),
      );
      await settle();
      assert.deepEqual(await show(active), []);
      assert.deepEqual(await show({ ...waiting, request: { id: "a" } }), [160]);
      assert.deepEqual(await mark(), ["#ffca83"]);
      const icon = await button.boundingBox();
      assert.deepEqual(await page.locator(".patrick-badge").boundingBox(), {
        x: icon.x + 33,
        y: icon.y + 33,
        width: 13,
        height: 13,
      });
      await show(waiting);
      assert.deepEqual(await mark(), ["#ffca83"]);
      assert.deepEqual(await show({ ...active, rev: 6 }), []);
      await show(waiting);
      await show({ ...waiting, rev: 7, generation: 1 });
      assert.deepEqual(await mark(), []);
      assert.deepEqual(await show({ ...done, rev: 7, verdict: undefined }), []);
      assert.deepEqual(await mark(), []);
      assert.deepEqual(await show(done), [240]);
      assert.deepEqual(await mark(), ["#d6fc80"]);
      assert.deepEqual(
        await show({ ...waiting, id: "B", status: "paused" }),
        [],
      );
      assert.deepEqual(await mark(), ["#ffca83"]);
      assert.deepEqual(await show(done), []);
      assert.deepEqual(await mark(), ["#d6fc80"]);
      await show({ ...done, rev: 9, status: "active", generation: 3 });
      assert.deepEqual(await mark(), []);
      assert.deepEqual(
        await show({ ...waiting, rev: 10, generation: 3, uncertain: true }),
        [],
      );
      assert.deepEqual(await mark(), []);
      await show(undefined);
      assert.deepEqual(
        await show({ ...active, status: "waiting", request: { id: "p" } }),
        [],
      );
      assert.deepEqual(await mark(), ["#ffca83"]);
      assert.deepEqual(await show({ ...active, rev: 5 }), []);
      assert.deepEqual(await mark(), []);
      await show({ ...waiting, rev: 6, dispatch: "unknown" });
      assert.deepEqual(await mark(), []);
      await show(undefined);
      assert.deepEqual(await show({ ...active, request: { id: "r" } }), []);
      assert.deepEqual(await mark(), ["#ffca83"]);
    },
  );

  await t.test(
    "pointer cancellation, keyboard repeat and manual replay keep the decision",
    async () => {
      await button.hover();
      assert.deepEqual(await motion(), [140]);
      await settle();
      await page.mouse.down();
      assert.deepEqual(await motion(), [80]);
      await settle();
      await page.mouse.move(160, 120);
      assert.deepEqual(await motion(), [120]);
      // Even returning inside before release must not reactivate the gesture.
      const { x, y, width, height } = await button.boundingBox();
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.up();
      await settle();
      assert.deepEqual(await motion(), []);
      await button.click();
      assert.deepEqual(await motion(), [480]);
      await button.click();
      assert.deepEqual(await motion(), [480]);
      await settle();
      await page.keyboard.down("Enter");
      await settle();
      await page.keyboard.down("Enter");
      assert.deepEqual(await motion(), []);
      await page.keyboard.up("Enter");
      await page.keyboard.press("Space");
      assert.deepEqual(await motion(), [480]);
      assert.deepEqual(await mark(), ["#ffca83"]);
      assert.equal(await page.evaluate(() => window.actions), 0);
      assert.equal(await page.locator("textarea").inputValue(), "草稿");
    },
  );

  await t.test(
    "motion preference, focus transfer, hide and unmount interrupt playback",
    async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await button.waitFor({ state: "detached" });
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "next",
      );
      assert.deepEqual(await show(done), []);
      assert.deepEqual(await mark(), ["#d6fc80"]);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await button.waitFor();
      assert.deepEqual(await motion(), []);
      await page.setViewportSize({ width: 720, height: 620 });
      await page.locator("aside").waitFor({ state: "hidden" });
      assert.deepEqual(await show({ ...active, rev: 9, generation: 3 }), []);
      await page.setViewportSize({ width: 1280, height: 720 });
      await button.waitFor();
      assert.deepEqual(await motion(), []);
      await button.click();
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      assert.deepEqual(await motion(), []);
      await button.click();
      await page.evaluate(() => window.closeFixture());
      assert.deepEqual(await motion(), []);
    },
  );
  assert.deepEqual(errors, []);
});
