// Run with node test/desktop-v33.mjs. The real renderer runs entirely in memory
// against synthetic snapshots and a small fake preload API, with networking off.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import localePlugin from "../locale.mjs";

function installFixture() {
  crypto.randomUUID ??= () => "draft";
  const providers = ["Codex", "Antigravity"].map((agent) => ({
    agent,
    models: [{ model: "synthetic" }],
    plan: {
      agent,
      accountRef: "demo-" + agent,
      extractModel: "synthetic",
      verifyModel: "synthetic",
      effort: {},
      allowPrevious: true,
    },
  }));
  const at = 1700000000000;
  const stats = {
    batchId: "history",
    processorPlan: providers[0].plan,
    state: "partial",
    createdAt: at,
    total: 13,
    processed: 10,
    located: 13,
    analyzed: 11,
    verified: 10,
    noVerification: 1,
    pending: 3,
    failed: 0,
    skipped: 0,
    input: { raw: 12, aliases: 1, unique: 11, unauthorized: 2, damaged: 1 },
    events: { reviewed: 9, queued: 0, pending: 2, failed: 0 },
    candidates: {
      created: 3,
      updated: 1,
      merged: 0,
      conflict: 1,
      unchanged: 1,
    },
    caseOnly: 3,
    rev: 1,
    learningBreakdown: {
      inputs: 8,
      localOnly: 1,
      proposals: 10,
      caseOnly: 2,
      unverified: 1,
      active: 4,
      emerging: 1,
      unchanged: 2,
      pending: 1,
      reasons: {
        once: 1,
        privacy: 1,
        scope: 1,
        unverified: 1,
        independence: 1,
        unchanged: 2,
      },
    },
  };
  const live = {
    ...stats,
    batchId: "live",
    liveWorkId: "a",
    caseOnly: 1,
    learningBreakdown: {
      ...stats.learningBreakdown,
      caseOnly: 0,
      proposals: 8,
      reasons: { unverified: 1 },
    },
  };
  const history = {
    batchId: stats.batchId,
    processorPlan: stats.processorPlan,
    sources: ["Codex"],
    snapshotId: "snapshot",
    cutoff: at,
    selectedCount: stats.total,
    state: "partial",
    progress: stats,
  };
  const data = {
    seq: 1,
    settings: { rev: 1, onboarded: false, language: "zh", agents: ["Codex"] },
    caps: { platform: "darwin" },
    projects: [],
    jobs: [],
    quota: {},
    works: ["a", "b"].map((id) => ({
      id,
      goal: "Task " + id,
      status: "done",
      agent: "Codex",
      rev: 2,
    })),
    historyBatches: [history],
    learningBatches: [stats, live],
  };
  const handlers = new Set();
  const fixture = (globalThis.fixture = {
    calls: [],
    data,
    nextRead: "ok",
    async update() {
      data.seq++;
      await Promise.all([...handlers].map((h) => h({})));
    },
  });
  globalThis.patrick = {
    snapshot: async () => structuredClone(data),
    subscribe(h) {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    async preferences() {
      data.settings.onboarded = true;
    },
    async historyRange(d) {
      fixture.calls.push(d);
      if (d.action === "revoke" && d.confirm) {
        history.state = "revoked";
        return;
      }
      if (d.action !== "preview") throw Error("Unexpected history action");
      return {
        snapshotId: "preview",
        cutoff: at,
        total: 105,
        sources: ["Codex"],
        defaultRange: "50",
        ranges: ["50", "100", "all"].map((rangeKind) => ({
          rangeKind,
          count: Number(rangeKind) || 105,
          archived: 8,
          bySource: { Codex: 105 },
          processed: 0,
          changed: 0,
          added: 50,
          unavailable: 0,
        })),
      };
    },
    async learningProviders() {
      return structuredClone(providers);
    },
    async workStudy(d) {
      fixture.calls.push(d);
    },
    async learningTask(d) {
      fixture.calls.push(d);
      if (d.action === "impact") return { affected: 2 };
      if (d.action !== "cases") throw Error("Unexpected learning action");
      const mode = fixture.nextRead;
      fixture.nextRead = "ok";
      if (mode === "error") throw Error("PRIVATE-ERROR");
      if (mode === "wait")
        await new Promise((resolve) => {
          fixture.release = resolve;
        });
      if (mode === "empty") return { total: 0, next: null, rows: [] };
      if (d.batchId === "live")
        return {
          total: 1,
          next: null,
          rows: [{ text: "PRIVATE-LIVE", reason: "unverified", at }],
        };
      if (d.offset === 2)
        return {
          total: 3,
          next: null,
          rows: [{ text: "PRIVATE-LAST", reason: "unverified", at }],
        };
      return {
        total: 3,
        next: 2,
        rows: [
          {
            text:
              mode === "wait" ? "PRIVATE-LATE" : "PRIVATE-FIRST <img>\n设置",
            reason: "once",
            at,
          },
          { text: "PRIVATE-LONG" + "x".repeat(500), reason: "scope", at },
        ],
      };
    },
  };
}

test("V3.3 offline learning UI", { timeout: 45000 }, async (t) => {
  const bundle = await build({
    absWorkingDir: join(import.meta.dirname, ".."),
    entryPoints: ["ui.jsx"],
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    plugins: [localePlugin()],
    loader: { ".svg": "dataurl" },
    outdir: "dist",
    write: false,
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const home = await mkdtemp(join(tmpdir(), "patrick-v33-view-"));
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  browser = await chromium.launch({
    executablePath: chromium.executablePath(),
    headless: true,
    env: { HOME: home, USERPROFILE: home, TMPDIR: home },
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--use-mock-keychain",
      "--password-store=basic",
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    offline: true,
    reducedMotion: "reduce",
  });
  await page.route("**/*", (route) => route.abort());
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.setContent('<div id="root"></div>');
  await page.evaluate(installFixture);
  const output = (ext) =>
    bundle.outputFiles.find((f) => f.path.endsWith(ext)).text;
  await page.addStyleTag({ content: output("ui.css") });
  await page.addScriptTag({ content: output("ui.js") });
  const button = (name, within = page) =>
    within.getByRole("button", { name, exact: true });
  const readCalls = () =>
    page.evaluate(() =>
      globalThis.fixture.calls.filter((c) => c.action === "cases"),
    );
  const next = (mode) =>
    page.evaluate((mode) => {
      globalThis.fixture.nextRead = mode;
    }, mode);
  const release = () =>
    page.evaluate(async () => {
      globalThis.fixture.release();
      await new Promise((resolve) =>
        globalThis.requestAnimationFrame(() =>
          globalThis.requestAnimationFrame(resolve),
        ),
      );
    });
  const cleared = async () => {
    await page.locator(".range-case").first().waitFor({ state: "detached" });
    assert.doesNotMatch(await page.locator("body").textContent(), /PRIVATE-/);
  };
  const fits = async () => {
    const bad = await page
      .locator(
        ".lr-scroll, .range-flow, .range-panel, .range-cases, .range-metrics",
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.className),
      );
    assert.deepEqual(bad, []);
  };
  const pane = page.locator(".lr-pane");
  const group = page.getByRole("group", { name: "从会话历史学习" });
  const progress = pane
    .locator("summary")
    .filter({ hasText: /查看进程|View progress/ });
  const history = progress.last();
  const live = progress.first();
  const original = pane.locator("blockquote").first();

  await t.test(
    "existing setup selectors and privacy before online or local access",
    async () => {
      await group.getByText(/临时代号.*主动发送.*原文/).waitFor();
      assert.equal(await group.locator("input:checked").count(), 0);
      await button("导入文件与旧版来源").click();
      await pane.getByText(/临时代号.*主动发送/).waitFor();
      assert.equal(await pane.getByRole("checkbox").count(), 3);
      await button("返回会话范围").click();
      await group.getByRole("checkbox", { name: /Codex/ }).check();
      await button("允许统计会话").click();
      await group.getByText("最近 50 个", { exact: true }).waitFor();
      assert.equal(await group.getByRole("radio").count(), 3);
      await button("下一步").click();
      await button("返回").click();
      await button("下一步").click();
      await button("允许读取并在本机整理").waitFor();
      await button("查看可用于在线分析的智能体").click();
      await group.getByRole("radio", { name: /Codex/ }).check();
      await group.getByText(/临时代号.*主动发送/).waitFor();
      assert.equal(
        await group.getByRole("checkbox", { name: /旧证据/ }).isChecked(),
        false,
      );
      await button("稍后再说").click();
      await button("设置").click();
      await button("学习", page.locator(".tabs")).click();
      await group.getByText(/临时代号.*主动发送/).waitFor();
      assert.equal(await progress.count(), 2);
      assert.deepEqual(await readCalls(), []);
    },
  );
  await t.test(
    "work evidence requires separate opt-in, reset on task or processor change",
    async () => {
      const summary = pane.locator("summary").filter({ hasText: "持续学习" });
      await summary.press("Enter");
      const work = page.getByLabel("选择要学习的工作");
      await work.selectOption("a");
      await button("检查处理端").click();
      const processor = (name) =>
        pane.getByRole("radio", { name: new RegExp(name) });
      const previous = pane.getByRole("checkbox", { name: /旧证据/ });
      await processor("Codex").check();
      assert.equal(await previous.isChecked(), false);
      await pane
        .getByText(/同一处理端、同一账号和相同用途.*原授权仍有效/)
        .waitFor();
      await previous.press("Space");
      await processor("Antigravity").check();
      assert.equal(await previous.isChecked(), false);
      await previous.check();
      await work.selectOption("b");
      await processor("Codex").check();
      assert.equal(await previous.isChecked(), false);
      await button("允许分析这项工作").click();
      await work.selectOption("a");
      await processor("Codex").check();
      await previous.check();
      await button("允许分析这项工作").click();
      assert.deepEqual(
        await page.evaluate(() =>
          globalThis.fixture.calls
            .filter((c) => c.action === "enroll")
            .map((c) => [c.workId, c.processorPlan.allowPrevious]),
        ),
        [
          ["b", false],
          ["a", true],
        ],
      );
      await summary.press("Enter");
    },
  );
  await t.test(
    "only explicit reads, separate counts, keyboard paging, safe text and close",
    async () => {
      await history.press("Enter");
      await button("仅作案例").waitFor();
      const expanded = pane.locator("details[name][open]");
      await expanded.getByText("事件与写入明细", { exact: true }).click();
      await expanded.getByText(/原始事件 12.*唯一事件 11/).waitFor();
      assert.doesNotMatch(await expanded.innerText(), /仅作案例 3/);
      assert.deepEqual(await readCalls(), []);
      assert.deepEqual(
        await expanded.locator(".range-metrics dd").allTextContents(),
        ["8", "1", "1", "10", "2", "1", "4", "2", "1"],
      );
      await button("仅作案例").press("Space");
      await original.waitFor();
      assert.equal(await original.textContent(), "PRIVATE-FIRST <img>\n设置");
      assert.equal(await original.locator("img").count(), 0);
      await pane.getByText(/若以后也适用/).waitFor();
      assert.equal(await button("上一页").isDisabled(), true);
      await fits();
      await button("下一页").press("Enter");
      await pane.getByText("PRIVATE-LAST").waitFor();
      assert.doesNotMatch(await pane.textContent(), /PRIVATE-FIRST/);
      assert.equal(await button("下一页").isDisabled(), true);
      await button("上一页").click();
      await pane.getByText(/PRIVATE-FIRST/).waitFor();
      assert.deepEqual(
        await readCalls(),
        [0, 2, 0].map((offset) => ({
          action: "cases",
          batchId: "history",
          offset,
        })),
      );
      await page.keyboard.press("Escape");
      await cleared();
      assert.equal(
        await button("仅作案例").evaluate(
          (b) => b === b.ownerDocument.activeElement,
        ),
        true,
      );
    },
  );
  await t.test(
    "discard on page failure, collapse, batch switch, close and delayed responses",
    async () => {
      await button("仅作案例").click();
      await next("error");
      await button("下一页").click();
      await pane
        .getByRole("alert")
        .filter({ hasText: "无法读取案例" })
        .waitFor();
      await cleared();
      await button("关闭案例").click();
      await next("empty");
      await button("仅作案例").click();
      await pane.getByText("暂无可查看的案例。").waitFor();
      await button("关闭案例").click();
      await next("wait");
      await button("仅作案例").click();
      await button("关闭案例").click();
      await button("仅作案例").click();
      await original.waitFor();
      await release();
      assert.match(await original.textContent(), /PRIVATE-FIRST/);
      await history.press("Space");
      await cleared();
      await history.press("Enter");
      await next("wait");
      await button("仅作案例").click();
      await live.press("Enter");
      await pane.locator(".range-cases").waitFor({ state: "detached" });
      await button("仅作案例").click();
      await pane.getByText("PRIVATE-LIVE").waitFor();
      await release();
      assert.equal(await original.textContent(), "PRIVATE-LIVE");
      assert.deepEqual((await readCalls()).at(-1), {
        action: "cases",
        batchId: "live",
        offset: 0,
      });
      await history.press("Enter");
      await cleared();
    },
  );
  await t.test(
    "updated rules require fresh authorization but keep the history scope action",
    async () => {
      const card = pane
        .locator("fieldset.range-batch")
        .filter({ has: button("查看或扩大范围") });
      await button("重试待补", card).waitFor();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches.find((b) => b.batchId === "history").reason =
          "protocol";
        await f.update();
      });
      await card
        .getByText("学习规则已更新，请重新选择范围并授权", { exact: true })
        .waitFor();
      assert.equal(await button("重试待补", card).count(), 0);
      assert.equal(await button("重试待补").count(), 1);
      await button("查看或扩大范围", card).click();
      await group.getByRole("radio", { name: /最近 100 个/ }).check();
      await button("返回").click();
      assert.deepEqual(
        await page.evaluate(() => globalThis.fixture.calls.at(-1)),
        {
          action: "preview",
          snapshotId: "snapshot",
          processorPlan: null,
          relearn: false,
        },
      );
    },
  );
  await t.test(
    "narrow English view, reduced motion, revocation during a read",
    async () => {
      await page.setViewportSize({ width: 360, height: 700 });
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.settings.language = "en";
        await f.update();
      });
      await pane.getByText(/temporary aliases.*exactly as written/).waitFor();
      await pane
        .getByText(/Learning rules have changed.*renew authorization/)
        .waitFor();
      await button("View or expand scope").waitFor();
      await button("Cases only").click();
      await original.waitFor();
      assert.match(await original.textContent(), /设置/);
      await pane.getByText(/If this should apply again/).waitFor();
      assert.equal(
        await pane.evaluate((el) => el.getAnimations({ subtree: true }).length),
        0,
      );
      await fits();
      await button("Close cases").click();
      await cleared();
      assert.doesNotMatch(await pane.innerText(), /\p{Script=Han}/u);
      await next("wait");
      await button("Cases only").click();
      await button("Revoke batch").last().click();
      await button("Confirm revocation").click();
      await pane.getByText("Revoked", { exact: true }).waitFor();
      await release();
      await cleared();
      assert.equal(await button("Cases only").count(), 0);
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify(globalThis.fixture.data)),
        /PRIVATE-/,
      );
    },
  );
  await t.test(
    "an external revocation drops displayed text before the counts refresh",
    async () => {
      await live.press("Enter");
      await button("Cases only").click();
      await pane.getByText("PRIVATE-LIVE").waitFor();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches.find((b) => b.batchId === "live").state =
          "revoking";
        await f.update();
      });
      await pane.getByText("Revoking", { exact: true }).waitFor();
      await cleared();
      assert.equal(await button("Cases only").count(), 0);
      await button("Import files and legacy sources").click();
      await button("Back to chat selection").waitFor();
      assert.doesNotMatch(await pane.innerText(), /\p{Script=Han}/u);
    },
  );
  assert.deepEqual(errors, []);
});
