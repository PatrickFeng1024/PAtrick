// Verify Orca 1:1 chat & composer parity in headless Chromium using the shipped
// React bundle in memory (zero network, profile data, or external processes).
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import localePlugin from "../locale.mjs";

test(
  "desktop/v3 chat & composer match Orca UI details and interactions while preserving PAtrick exceptions",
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
      viewport: { width: 1200, height: 800 },
      colorScheme: "dark",
      offline: true,
    });
    await page.route("**/*", (route) => route.abort());
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => {
      crypto.randomUUID ??= () => String(Math.random());
      const now = Date.now();
      const work = {
        id: "parity",
        rev: 1,
        generation: 1,
        agent: "Codex",
        model: "gpt-5.4",
        native: true,
        nativeVersion: 2,
        status: "waiting",
        phase: "chat",
        dispatch: "settled",
        permission: "confirm",
        projectId: null,
        goal: "Orca parity check",
        roots: ["/demo/orca-parity"],
        branch: "main",
        queue: [],
        tools: [
          { id: "t1", title: "Read file A", status: "completed", detail: "ok" },
          { id: "t2", title: "Run tests", status: "completed" },
        ],
        messages: [
          { id: "u1", by: "你", to: "Codex", text: "ok", native: true, at: now },
          {
            id: "a1",
            by: "Codex",
            to: "你",
            text: "```ts\nconst x = 1;\n```\n\n```\nplain block\n```",
            native: true,
            at: now + 1000,
          },
          {
            id: "p1",
            by: "PAtrick",
            to: "Codex",
            text: "按默认标准继续",
            native: true,
            automatic: true,
            at: now + 2000,
          },
          {
            id: "u2",
            by: "你",
            to: "Codex",
            text: "second turn\n" + Array.from({ length: 40 }, (_, i) => "pad " + i).join("\n"),
            native: true,
            at: now + 3000,
          },
          {
            id: "a2",
            by: "Codex",
            to: "你",
            text: "Latest settled response",
            native: true,
            at: now + 4000,
          },
        ],
        usage: { used: 600, limit: 1000, estimated: true },
        capabilities: { steer: true, attachments: true, modes: ["plan", "build"] },
      };
      const data = {
        seq: 1,
        caps: { platform: "darwin" },
        settings: { rev: 1, onboarded: true, agents: ["Codex"] },
        projects: [],
        works: [work],
        quota: {
          Codex: {
            available: true,
            at: now,
            models: ["gpt-5.4"],
            capabilities: { steer: true, attachments: true, modes: ["plan", "build"] },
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
      globalThis.parity = { calls: [], update, work, data };
      globalThis.patrick = {
        snapshot: async () => structuredClone(data),
        subscribe: (h) => {
          handlers.add(h);
          return () => handlers.delete(h);
        },
        async chat(d) {
          globalThis.parity.calls.push(d);
          if (d.action === "answer") await update({ request: null });
          return { generation: work.generation };
        },
        markComplete: async () => ({}),
      };
    });
    const output = (ext) =>
      result.outputFiles.find((f) => f.path.endsWith(ext)).text;
    await page.addStyleTag({ content: output("ui.css") });
    await page.addScriptTag({ content: output("ui.js") });

    await page.locator("nav .work").first().click();
    const field = page.locator(".composer textarea");
    await field.waitFor();
    await field.evaluate((el) => {
      globalThis.origEditor = el;
    });

    // 1. Dark tokens, shrink-wrapped user bubble, monochrome primary button, constant composer border.
    const darkMetrics = await page.evaluate(() => {
      const doc = globalThis.document;
      const bubble = doc.querySelector(".chat-message.outgoing.user .message-body");
      const primary = doc.querySelector(".dock-primary");
      const composer = doc.querySelector(".composer");
      const bRect = bubble.getBoundingClientRect();
      const cBorderBefore = globalThis.getComputedStyle(composer).borderColor;
      doc.querySelector(".composer textarea").focus();
      const cBorderAfter = globalThis.getComputedStyle(composer).borderColor;
      return {
        bubbleBg: globalThis.getComputedStyle(bubble).backgroundColor,
        bubbleWidth: bRect.width,
        primaryBg: globalThis.getComputedStyle(primary).backgroundColor,
        borderConstant: cBorderBefore === cBorderAfter,
        borderRadius: globalThis.getComputedStyle(composer).borderRadius,
      };
    });
    assert.equal(darkMetrics.bubbleBg, "rgb(33, 33, 33)");
    assert.ok(darkMetrics.bubbleWidth < 120, "Short 'ok' bubble must shrink-wrap: " + darkMetrics.bubbleWidth);
    assert.notEqual(darkMetrics.primaryBg, "rgb(214, 252, 128)");
    assert.equal(darkMetrics.borderConstant, true);
    assert.equal(darkMetrics.borderRadius, "16px");

    // Light mode user bubble.
    await page.emulateMedia({ colorScheme: "light" });
    const lightBubbleBg = await page
      .locator(".chat-message.outgoing.user .message-body")
      .first()
      .evaluate((el) => globalThis.getComputedStyle(el).backgroundColor);
    assert.equal(lightBubbleBg, "rgb(240, 240, 240)");
    await page.emulateMedia({ colorScheme: "dark" });

    // 2. Preserved PAtrick auto-reply badge.
    await page.locator(".chat-message.outgoing.automatic").waitFor();
    assert.match(
      await page.locator(".chat-message.outgoing.automatic .message-author").innerText(),
      /PAtrick 代答/,
    );

    // 3. Latest settled assistant row shows tools at rest; older incoming row hides them.
    const incoming = page.locator(".chat-message.incoming");
    await page.mouse.move(2, 2);
    assert.equal(await incoming.last().locator(".message-tools").isVisible(), true);
    assert.equal(await incoming.first().locator(".message-tools").isVisible(), false);

    // 4. Tagged vs untagged code block + wrap toggle.
    assert.equal(await incoming.first().locator(".message-code.has-lang .code-head").count(), 1);
    assert.equal(await incoming.first().locator(".message-code.no-lang .code-head").count(), 0);
    const wrapBtn = incoming.first().getByRole("button", { name: "切换自动换行", exact: true });
    assert.equal(await wrapBtn.getAttribute("aria-pressed"), "false");
    await wrapBtn.click();
    assert.equal(await wrapBtn.getAttribute("aria-pressed"), "true");
    assert.equal(
      await incoming.first().locator(".message-code.has-lang pre").getAttribute("data-wrap"),
      "true",
    );

    // 5. Collapsible ToolRun.
    const toolTrigger = page.locator(".tool-run-trigger");
    assert.equal(await toolTrigger.getAttribute("data-native-chat-tool-run-state"), "settled");
    assert.equal(await page.locator(".tool-run-members").count(), 0);
    await toolTrigger.click();
    assert.equal(await page.locator(".tool-run-members").count(), 1);
    assert.match(await page.locator(".tool-run-members").innerText(), /Read file A/);

    // 6. Right-edge MessageRail & focus-preserving frosted .chat-latest circle.
    const rail = page.locator('.chat-rail[role="toolbar"]');
    assert.equal(await rail.locator("button.rail-tick").count(), 2);
    await field.focus();
    const scrollEl = page.locator(".chat-scroll");
    await scrollEl.evaluate((el) => (el.scrollTop = 0));
    const latestBtn = page.getByRole("button", { name: "回到底部", exact: true });
    await latestBtn.waitFor();
    assert.equal((await latestBtn.boundingBox()).width, 32);
    await latestBtn.click();
    assert.equal(await field.evaluate((el) => el === globalThis.document.activeElement), true);

    // 7. 3-stage toolbar collapse (full -> compact -> Ellipsis overflow).
    await page.setViewportSize({ width: 420, height: 800 });
    await page.waitForTimeout(160);
    assert.equal(await page.locator(".dock-row").getAttribute("data-compact"), "true");
    await page.setViewportSize({ width: 300, height: 800 });
    await page.waitForTimeout(160);
    assert.ok((await page.locator(".dock-row [data-folded]").count()) >= 1);
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForTimeout(160);

    // 8. Live Meta steer chord preview (150ms) & Meta+Shift+Enter steer-head.
    await page.evaluate(() =>
      globalThis.parity.update({
        status: "active",
        queue: [{ id: "q1", text: "first\nsecond line for expand toggle", rev: 1 }],
      }),
    );
    await page.locator(".chat-queue .queued-item").waitFor();
    const expandBtn = page.getByRole("button", { name: "展开排队消息", exact: true });
    await expandBtn.click();
    assert.equal(
      await page.getByRole("button", { name: "收起排队消息", exact: true }).getAttribute("aria-expanded"),
      "true",
    );

    await field.focus();
    await field.dispatchEvent("keydown", { key: "Meta", code: "MetaLeft", metaKey: true });
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".dock-primary").getAttribute("data-mode"), "steer-queued");
    assert.equal(
      await page.locator(".chat-queue .queued-item").first().getAttribute("data-steer-preview"),
      "true",
    );
    await field.dispatchEvent("keyup", { key: "Meta", code: "MetaLeft" });
    await page.waitForTimeout(50);
    assert.equal(await page.locator(".dock-primary").getAttribute("data-mode"), "stop");

    await field.press("Meta+Shift+Enter");
    await page.waitForFunction(() =>
      globalThis.parity.calls.some((c) => c.action === "sendNow" && c.queueId === "q1"),
    );

    // 9. Orca QuestionCard dock replacement (1-9 digit shortcut, Recommended badge, PromptStrip collapse)
    //    while preserving .composer textarea DOM identity.
    await page.evaluate(() =>
      globalThis.parity.update({
        queue: [],
        request: {
          id: "rq",
          kind: "question",
          revision: 1,
          title: "Pick output mode",
          allowText: false,
          options: [
            { id: "fast", label: "Fast (Recommended)" },
            { id: "full", label: "Full" },
          ],
        },
      }),
    );
    await page.locator(".composer[data-dock-hidden='true']").waitFor();
    assert.match(await page.locator(".option-recommended").innerText(), /推荐/);
    await page.getByRole("button", { name: "收起请求", exact: true }).click();
    await page.locator(".native-request.prompt-strip").waitFor();
    assert.equal(await page.locator(".composer[data-dock-hidden='true']").count(), 0);
    await page.getByRole("button", { name: "展开请求", exact: true }).click();
    await page.locator(".composer[data-dock-hidden='true']").waitFor();
    await page.keyboard.press("2");
    await page.waitForFunction(() =>
      globalThis.parity.calls.some((c) => c.action === "answer" && c.optionId === "full"),
    );
    assert.equal(await field.evaluate((el) => el === globalThis.origEditor), true);

    assert.deepEqual(errors, []);
  },
);
