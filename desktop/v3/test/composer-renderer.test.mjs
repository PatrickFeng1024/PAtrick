// Exercise the shipped React tree entirely in memory. No navigation, real IPC,
// microphone, filesystem picker, profile data or account is involved.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import localePlugin from "../locale.mjs";

test(
  "V3.2 renderer keeps the original editor across narrow toolbars, questions, menus and streaming",
  {
    skip: !existsSync(chromium.executablePath()),
    timeout: 45000,
  },
  async (t) => {
    const result = await build({
      absWorkingDir: join(import.meta.dirname, ".."),
      entryPoints: ["ui.jsx"],
      bundle: true,
      jsx: "automatic",
      platform: "browser",
      loader: { ".svg": "dataurl" },
      plugins: [localePlugin()],
      outdir: "dist",
      write: false,
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const browser = await chromium.launch({
      headless: true,
      args: [
        "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      colorScheme: "dark",
      offline: true,
    });
    await page.route("**/*", (route) => route.abort());
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => {
      crypto.randomUUID ??= () => String(Math.random());
      const work = {
        id: "demo",
        rev: 1,
        generation: 3,
        agent: "Codex",
        model: "Orion",
        native: true,
        nativeVersion: 2,
        status: "active",
        phase: "chat",
        dispatch: "accepted",
        permission: "confirm",
        projectId: null,
        goal: "合成工作",
        messages: [
          { id: "one", by: "你", to: "Codex", text: "合成工作", native: true },
          {
            id: "two",
            by: "Codex",
            to: "你",
            text: "选择一种方式？",
            native: true,
          },
        ],
        roots: ["/demo"],
        queue: [],
        usage: { used: 600, limit: 1200, estimated: true },
        capabilities: { steer: true, attachments: true },
      };
      const data = {
        historyBatches: [{ state: "queued" }],
        seq: 1,
        caps: { platform: "darwin" },
        settings: { rev: 1, onboarded: true, agents: ["Codex", "Antigravity"] },
        projects: [],
        works: [work],
        quota: {
          Codex: { available: true, at: Date.now(), models: ["Orion"] },
          Antigravity: {
            available: true,
            at: Date.now(),
            models: [
              {
                id: "Carbon",
                efforts: ["low", "medium", "high"],
                defaultEffort: "medium",
              },
            ],
            capabilities: { attachments: true },
          },
        },
      };
      const handlers = new Set();
      const update = async (patch) => {
        Object.assign(work, patch);
        work.rev++;
        data.seq++;
        await Promise.all([...handlers].map((h) => h({})));
      };
      globalThis.fixture = { calls: [], update, work, data };
      globalThis.patrick = {
        snapshot: async () => structuredClone(data),
        subscribe: (h) => {
          handlers.add(h);
          return () => handlers.delete(h);
        },
        async chat(d) {
          globalThis.fixture.calls.push(d);
          if (d.action === "answer") await update({ request: null });
          return { generation: 3 };
        },
        async attachments(d) {
          if (d.action === "pick")
            return [
              { name: "原稿.md", text: "附件", ref: "file", digest: "hash" },
            ];
          return [];
        },
        async dictate(d) {
          if (d.action === "start")
            return new Promise((resolve) => {
              globalThis.fixture.finish = resolve;
            });
          globalThis.fixture.finish(d.action === "finish" ? "语音" : "");
        },
      };
    });
    const output = (ext) =>
      result.outputFiles.find((f) => f.path.endsWith(ext)).text;
    await page.addStyleTag({ content: output("ui.css") });
    await page.addScriptTag({ content: output("ui.js") });
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const field = page.locator(".composer textarea");
    const patch = async (d) =>
      page.evaluate((d) => globalThis.fixture.update(d), d);
    const models = page.locator(".models-trigger");
    await page.locator("nav .work").first().click();
    assert.equal(await page.locator("header .learn").count(), 0);
    await page.evaluate(() => {
      globalThis.fixture.data.historyBatches[0].state = "running";
      return globalThis.fixture.update({});
    });
    assert.equal(
      await page.locator("header .learn").innerText(),
      "PAtrick学习中",
    );
    await field.fill("待发送  内容");
    await field.evaluate((el) => {
      globalThis.original = el;
      el.setSelectionRange(3, 3);
    });
    const identity = () => field.evaluate((el) => el === globalThis.original);
    for (const width of [720, 390, 320])
      for (const colorScheme of ["dark", "light"]) {
        await page.setViewportSize({ width, height: 610 });
        await page.emulateMedia({ colorScheme });
        await models.click();
        await page.locator(".model-search input").waitFor();
        const bounds = await page.evaluate(() => {
          const box = (s) =>
            globalThis.document.querySelector(s).getBoundingClientRect();
          const panel = box(".dock-pop"),
            send = box(".dock-primary");
          return [
            panel.left,
            panel.right,
            panel.top,
            send.right,
            send.bottom,
            globalThis.document.documentElement.scrollWidth,
          ];
        });
        assert.ok(
          bounds[0] >= 7 &&
            bounds[1] <= width - 7 &&
            bounds[2] >= 7 &&
            bounds[3] <= width &&
            bounds[4] <= 610 &&
            bounds[5] <= width,
          JSON.stringify(bounds),
        );
        assert.ok(
          await page
            .locator(".model-search input")
            .evaluate((el) => el === globalThis.document.activeElement),
        );
        await page.keyboard.press("Escape");
        assert.equal(await field.evaluate((el) => el.selectionStart), 3);
        assert.ok(await identity());
      }
    await page.setViewportSize({ width: 1280, height: 820 });
    await models.click();
    await btn("Antigravity").click();
    assert.equal(await page.locator(".next-choice").count(), 0);
    await page.locator('[data-model="Carbon"]').click();
    await page.locator(".model-param input").press("ArrowRight");
    await page.keyboard.press("Escape");
    assert.match(
      await page.locator(".next-choice").innerText(),
      /Carbon.*high/,
    );
    await btn("添加附件").click();
    await btn("原稿.md").waitFor();
    const q = {
      kind: "question",
      revision: 2,
      id: "q",
      title: "何时开始？",
      options: [],
      allowText: true,
    };
    await patch({ request: q });
    await btn("取消请求").waitFor();
    assert.ok(await identity());
    assert.equal(await field.inputValue(), "");
    await field.fill("  明天  ");
    await field.press("Enter");
    await btn("原稿.md").waitFor();
    assert.equal(await field.inputValue(), "待发送  内容");
    const [answer] = await page.evaluate(() => globalThis.fixture.calls);
    assert.equal(answer.action, "answer");
    assert.equal(answer.text, "  明天  ");
    assert.equal(answer.revision, 2);
    assert.ok(!answer.attachments && !answer.manual);
    await btn("移除 原稿.md").click();
    await btn("取消切换").click();
    await btn("语音输入").click();
    await btn("结束听写").click();
    await page.waitForFunction(() =>
      globalThis.document
        .querySelector(".composer textarea")
        .value.includes("语音"),
    );
    assert.equal(await page.evaluate(() => globalThis.fixture.calls.length), 1);
    await patch({
      request: {
        ...q,
        id: "tool",
        kind: "permission",
        options: [{ id: "one", label: "仅此次" }],
      },
    });
    await btn("仅此次").waitFor();
    await field.press("Enter");
    assert.equal(await page.evaluate(() => globalThis.fixture.calls.length), 1);
    await btn("仅此次").click();
    await patch({
      request: {
        ...q,
        id: "form",
        complex: true,
        fields: [
          {
            name: "copies",
            title: "份数",
            type: "integer",
            required: true,
            minimum: 1,
            maximum: 3,
            options: [],
          },
        ],
      },
    });
    await page.getByLabel("份数").fill("3");
    await btn("提交全部回答").click();
    assert.deepEqual(
      await page.evaluate(() => globalThis.fixture.calls.at(-1).values),
      { copies: 3 },
    );
    assert.deepEqual(errors, []);
  },
);
