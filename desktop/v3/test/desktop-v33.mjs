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
    caseOnly: 9,
    rev: 1,
    learningBreakdown: {
      inputs: 8,
      localOnly: 3,
      untrusted: 1,
      privacy: 2,
      proposals: 16,
      caseOnly: 8,
      readableCases: 9,
      unverified: 1,
      active: 4,
      emerging: 1,
      unchanged: 2,
      pending: 1,
      reasons: {
        once: 1,
        typeDisagreement: 2,
        notSupported: 2,
        contextUnclear: 1,
        previousProtocol: 1,
        awaitingProject: 1,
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
      readableCases: 1,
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
    lateReads: 0,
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
          reanalyze: d.processorPlan && rangeKind !== "50" ? 4 : 0,
          unknown: rangeKind === "100" ? 2 : 0,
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
      if (["retry", "retryAuth"].includes(d.action)) return true;
      if (d.action !== "cases") throw Error("Unexpected learning action");
      const mode = fixture.nextRead;
      fixture.nextRead = "ok";
      if (mode === "error") throw Error("PRIVATE-ERROR");
      if (mode === "wait") {
        await new Promise((resolve) => {
          fixture.release = resolve;
        });
        return {
          total: 1,
          next: null,
          rows: [
            {
              reason: "once",
              get text() {
                fixture.lateReads++;
                return "PRIVATE-LATE";
              },
            },
          ],
        };
      }
      if (mode === "empty") return { total: 0, next: null, rows: [] };
      if (mode === "unavailable" || mode === "notSupported")
        return { total: 1, next: null, rows: [{ reason: mode }] };
      if (mode === "restricted")
        return {
          total: 8,
          next: null,
          rows: [
            { text: "HIDDEN-AUTHOR", reason: "author" },
            { text: "HIDDEN-PRIVACY", reason: "privacy" },
            { text: "HIDDEN-UNTRUSTED", reason: "once", trusted: false },
            { text: "HIDDEN-WITHHELD", reason: "unverified", withheld: true },
            { text: "HIDDEN-MAIL@example.invalid", reason: "unverified" },
            { text: "HIDDEN-FOLDER /synthetic/folder", reason: "unverified" },
            { text: "HIDDEN-PHONE 130 0000 0000", reason: "unverified" },
            { text: "SAFE-SIBLING A/B", reason: "unverified", at },
          ],
        };
      if (d.batchId === "live")
        return {
          total: 1,
          next: null,
          rows: [{ text: "PRIVATE-LIVE", reason: "unverified", at }],
        };
      if (d.offset === 8)
        return {
          total: 9,
          next: null,
          rows: [{ text: "PRIVATE-LAST", reason: "unverified", at }],
        };
      return {
        total: 9,
        next: 8,
        rows: [
          { text: "PRIVATE-FIRST <img>\n设置", reason: "once", at },
          { reason: "unavailable" },
          { text: "PRIVATE-FACT", reason: "typeDisagreement", at },
          { reason: "unavailable", text: "HIDDEN-FORGED", at },
          { text: "PRIVATE-RULE", reason: "notSupported", at },
          {
            reason: "unavailable",
            get text() {
              throw Error("A placeholder must never be read");
            },
          },
          {
            text: "PRIVATE-SECOND",
            reason: "contextUnclear",
            occurrence: 2,
            at,
          },
          {
            text: "PRIVATE-LONG" + "x".repeat(500),
            reason: "awaitingProject",
            at,
          },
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
  const release = async () => {
    await page.evaluate(async () => {
      globalThis.fixture.release();
      await new Promise((resolve) =>
        globalThis.requestAnimationFrame(() =>
          globalThis.requestAnimationFrame(resolve),
        ),
      );
    });
    assert.equal(await page.evaluate(() => globalThis.fixture.lateReads), 0);
  };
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
  const focused = async (locator) =>
    assert.equal(
      await locator.evaluate((el) => el === el.ownerDocument.activeElement),
      true,
    );

  await t.test(
    "existing setup selectors and privacy before online or local access",
    async () => {
      await group.getByText(/临时代号.*主动发送.*原文/).waitFor();
      await group
        .getByText(/保存相同工作目录.*只在本机核对.*不会再次在线分析/)
        .waitFor();
      assert.equal(await group.locator("input:checked").count(), 0);
      await button("导入文件与旧版来源").click();
      await pane.getByText(/临时代号.*主动发送/).waitFor();
      assert.equal(await pane.getByRole("checkbox").count(), 3);
      await button("返回会话范围").click();
      await group.getByRole("checkbox", { name: /Codex/ }).check();
      await button("允许统计会话").click();
      await group.getByText("最近 50 个", { exact: true }).waitFor();
      assert.equal(await group.getByRole("radio").count(), 3);
      assert.doesNotMatch(
        await group.locator(".range-option").first().innerText(),
        /需重新分析|送达不明/,
      );
      await group.getByRole("radio", { name: /最近 50 个/ }).press("ArrowDown");
      await group
        .getByRole("radio", {
          name: /最近 100 个.*送达不明，不重发 2/,
          checked: true,
        })
        .waitFor();
      await button("下一步").click();
      assert.doesNotMatch(await group.innerText(), /需重新分析|已撤回的会话/);
      await button("返回").click();
      await button("下一步").click();
      await button("允许读取并在本机整理").waitFor();
      await button("查看可用于在线分析的智能体").click();
      await group.getByRole("radio", { name: /Codex/ }).check();
      await group.getByText(/临时代号.*主动发送/).waitFor();
      await group.getByText(/保存相同工作目录.*只在本机核对/).waitFor();
      await group.getByText(/升级后需重新分析 4.*送达不明，不重发 2/).waitFor();
      await button("返回").click();
      await group.getByRole("radio", { name: /全部 105 个/ }).press("Space");
      await button("下一步").press("Enter");
      await group.getByRole("radio", { name: /Codex/ }).check();
      await group.getByText(/升级后需重新分析 4/).waitFor();
      assert.doesNotMatch(await group.innerText(), /送达不明/);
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
    "review outcomes and unavailable positions survive keyboard paging without exposing hidden text",
    async () => {
      await history.press("Enter");
      await button("仅作案例").waitFor();
      const expanded = pane.locator("details[name][open]");
      await expanded.getByText("作者未核实 1").waitFor();
      await expanded.getByText("隐私保留 2").waitFor();
      await expanded.getByText("待关联项目", { exact: true }).waitFor();
      await expanded.getByText("事件与写入明细", { exact: true }).click();
      await expanded.getByText(/原始事件 12.*唯一事件 11/).waitFor();
      assert.doesNotMatch(await expanded.innerText(), /仅作案例 9/);
      const reasons = expanded.locator(".range-reasons");
      for (const [why, count] of [
        ["复核分类不一致", "2"],
        ["复核未确认", "2"],
        ["适用条件待核实", "1"],
        ["旧依据需重新核对", "1"],
      ])
        assert.equal(
          await reasons
            .locator("div")
            .filter({ hasText: why })
            .locator("dd")
            .innerText(),
          count,
        );
      assert.equal(await reasons.getByText("原文暂不可核对").count(), 0);
      assert.deepEqual(await readCalls(), []);
      assert.deepEqual(
        await expanded.locator(".range-metrics dd").allTextContents(),
        ["8", "3", "1", "16", "8", "1", "4", "2", "1"],
      );
      await button("仅作案例").press("Space");
      await original.waitFor();
      await focused(button("关闭案例"));
      const cases = pane.getByRole("region", { name: "案例原话" });
      assert.equal(await cases.getByRole("status").innerText(), "1–8 / 9");
      const rows = cases.locator(".range-case");
      assert.deepEqual(await rows.locator("b").allTextContents(), [
        "仅限本次",
        "原文暂不可核对",
        "复核分类不一致",
        "原文暂不可核对",
        "复核未确认",
        "原文暂不可核对",
        "适用条件待核实",
        "待关联项目",
      ]);
      for (const i of [1, 3, 5])
        assert.equal(await rows.nth(i).textContent(), "原文暂不可核对");
      assert.match(await rows.nth(2).innerText(), /PRIVATE-FACT.*项目现状/s);
      assert.match(await rows.nth(4).innerText(), /PRIVATE-RULE.*适用条件/s);
      assert.match(
        await rows.nth(6).innerText(),
        /相同原话出现次序 2.*PRIVATE-SECOND.*前提和例外/s,
      );
      assert.doesNotMatch(await pane.textContent(), /HIDDEN-FORGED/);
      assert.equal(await original.textContent(), "PRIVATE-FIRST <img>\n设置");
      assert.equal(await original.locator("img").count(), 0);
      await pane.getByText(/若以后也适用/).waitFor();
      await pane.locator(".range-case").getByText("待关联项目").waitFor();
      await pane
        .locator(".range-case")
        .getByText(/保存相同工作目录.*只在本机核对/)
        .waitFor();
      await expanded.getByText(/若原授权已过期.*重新选择范围/).waitFor();
      assert.equal(await button("上一页").isDisabled(), true);
      await fits();
      await page.keyboard.press("Tab");
      await focused(button("下一页"));
      await page.keyboard.press("Enter");
      await pane.getByText("PRIVATE-LAST").waitFor();
      await focused(button("关闭案例"));
      assert.equal(await cases.getByRole("status").innerText(), "9–9 / 9");
      assert.doesNotMatch(await pane.textContent(), /PRIVATE-FIRST/);
      assert.equal(await button("下一页").isDisabled(), true);
      await button("上一页").click();
      await pane.getByText(/PRIVATE-FIRST/).waitFor();
      assert.deepEqual(
        await readCalls(),
        [0, 8, 0].map((offset) => ({
          action: "cases",
          batchId: "history",
          offset,
        })),
      );
      await page.keyboard.press("Escape");
      await cleared();
      await focused(button("仅作案例"));
    },
  );
  await t.test(
    "restricted rows stay hidden, safe siblings remain readable and grant expiry clears an open page",
    async () => {
      await next("restricted");
      await button("仅作案例").press("Enter");
      await pane.getByText("SAFE-SIBLING A/B").waitFor();
      assert.deepEqual(await pane.locator("blockquote").allTextContents(), [
        "SAFE-SIBLING A/B",
      ]);
      assert.doesNotMatch(await pane.textContent(), /HIDDEN-/);
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches[0].reasonCode = "grant";
        await f.update();
      });
      await pane.getByText(/原授权已过期或失效.*重新选择范围/).waitFor();
      await cleared();
      await focused(history);
      assert.equal(await button("仅作案例").count(), 0);
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        delete f.data.learningBatches[0].reasonCode;
        f.data.learningBatches[0].learningBreakdown.readableCases = 0;
        await f.update();
      });
      await pane.getByText(/原授权已过期或失效/).waitFor({ state: "detached" });
      assert.equal(await button("仅作案例").count(), 0);
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches[0].learningBreakdown.readableCases = 9;
        await f.update();
      });
      await button("仅作案例").waitFor();
      await cleared();
      assert.equal(
        await button("仅作案例").getAttribute("aria-expanded"),
        "false",
      );
    },
  );
  await t.test(
    "losing eligibility or revoking the batch clears the page even after access returns",
    async () => {
      const trigger = button("仅作案例");
      const before = await page.evaluate(() => globalThis.fixture.calls.length);
      const access = (kind, allowed) =>
        page.evaluate(
          async ({ kind, allowed }) => {
            const f = globalThis.fixture;
            if (kind === "counts")
              f.data.learningBatches[0].learningBreakdown.readableCases =
                allowed ? 9 : 0;
            else
              f.data.historyBatches[0].state = allowed ? "partial" : "revoked";
            await f.update();
          },
          { kind, allowed },
        );
      for (const kind of ["counts", "revocation"]) {
        await trigger.press("Enter");
        await original.waitFor();
        if (kind === "counts") await live.focus();
        await access(kind, false);
        await trigger.waitFor({ state: "detached" });
        await cleared();
        await focused(kind === "counts" ? live : history);
        await access(kind, true);
        await trigger.waitFor();
        assert.equal(await trigger.getAttribute("aria-expanded"), "false");
        await cleared();

        await next("wait");
        await trigger.press("Space");
        await pane.getByText("正在本机核对原话…").waitFor();
        await access(kind, false);
        await trigger.waitFor({ state: "detached" });
        await focused(history);
        await access(kind, true);
        await trigger.waitFor();
        await release();
        await cleared();
        assert.equal(await trigger.getAttribute("aria-expanded"), "false");
        assert.equal(await pane.locator(".range-cases").count(), 0);
      }
      // A new revision may arrive without an intermediate revoked snapshot.
      await trigger.press("Enter");
      await original.waitFor();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches[0].rev++;
        await f.update();
      });
      await cleared();
      await focused(history);
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      assert.deepEqual(
        await page.evaluate(
          (start) => globalThis.fixture.calls.slice(start),
          before,
        ),
        Array(5).fill({ action: "cases", batchId: "history", offset: 0 }),
      );
    },
  );
  await t.test(
    "an entirely unavailable page or a missing ordinary quote uses the existing read error",
    async () => {
      for (const mode of ["unavailable", "notSupported"]) {
        await next(mode);
        await button("仅作案例").press("Enter");
        await pane
          .getByRole("alert")
          .filter({ hasText: "无法读取案例" })
          .waitFor();
        await cleared();
        await focused(button("关闭案例"));
        await page.keyboard.press("Escape");
        await focused(button("仅作案例"));
      }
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
    "only a delivery warning can authorize another send from the original task",
    async () => {
      const card = pane
        .locator("fieldset.range-batch")
        .filter({ hasText: "Task a" });
      for (const reason of ["transient", "unknown"]) {
        await page.evaluate(async (reason) => {
          const f = globalThis.fixture;
          f.data.learningBatches.find((b) => b.batchId === "live").reason =
            reason;
          await f.update();
        }, reason);
        await card
          .getByText(reason === "unknown" ? /送达不明.*原任务/ : "等待重试")
          .waitFor();
        await button("重试待补", card).press("Space");
        const warning = await card.getByRole("alert").innerText();
        assert.equal(
          warning.includes("可能重复消耗额度"),
          reason === "unknown",
        );
        await button("确认重试", card).press("Enter");
        await button("重试待补", card).waitFor();
      }
      assert.deepEqual(
        await page.evaluate(() =>
          globalThis.fixture.calls.filter((c) => c.action === "retry"),
        ),
        [false, true].map((confirm) => ({
          batchId: "live",
          action: "retry",
          confirm,
        })),
      );
    },
  );
  await t.test(
    "an exhausted pre-login failure has an isolated retry action",
    async () => {
      const card = pane
        .locator("fieldset.range-batch")
        .filter({ hasText: "Task a" });
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches.find((b) => b.batchId === "live").reason =
          "authTimeout";
        await f.update();
      });
      await card.getByText("登录核验未完成，请检查登录后重试").waitFor();
      assert.equal(await button("重试待补", card).count(), 0);
      await button("重试登录异常页", card).press("Enter");
      await page.waitForFunction(() =>
        globalThis.fixture.calls.some((c) => c.action === "retryAuth"),
      );
      assert.deepEqual(
        await page.evaluate(() =>
          globalThis.fixture.calls.filter((c) => c.action === "retryAuth"),
        ),
        [{ batchId: "live", action: "retryAuth", confirm: false }],
      );
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        const row = f.data.learningBatches.find((b) => b.batchId === "live");
        row.reason = "unknown";
        row.issues = [{ reason: "authTimeout" }, { reason: "unknown" }];
        await f.update();
      });
      await card.getByText(/送达不明.*原任务/).waitFor();
      await button("重试登录异常页", card).waitFor();
      await button("重试待补", card).press("Enter");
      await card.getByText(/可能重复消耗额度/).waitFor();
      await button("返回", card).press("Enter");
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        delete f.data.learningBatches.find((b) => b.batchId === "live").issues;
        await f.update();
      });
    },
  );
  await t.test(
    "updated rules require fresh authorization but keep the history scope action",
    async () => {
      const card = pane
        .locator("fieldset.range-batch")
        .filter({ hasText: "待关联项目" });
      await button("重试待补", card).waitFor();
      await button("重试待补", card).press("Enter");
      await card.getByText("重试本批待补的会话？").waitFor();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches[0].issues = [{ reason: "unknown" }];
        await f.update();
      });
      await card.getByText(/送达不明.*原任务.*不能换版重试/).waitFor();
      assert.equal(await button("确认重试", card).count(), 0);
      await button("重试待补", card).press("Enter");
      await card.getByText(/可能重复消耗额度/).waitFor();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.historyBatches[0].reasonCode = "protocol";
        await f.update();
      });
      await button("确认重试", card).waitFor({ state: "detached" });
      assert.equal(await button("重试待补", card).count(), 0);
      assert.equal(await button("继续", card).count(), 0);
      assert.doesNotMatch(await card.innerText(), /重新选择范围/);
      assert.equal(
        await page.evaluate(() =>
          globalThis.fixture.calls.some(
            (c) => c.action === "retry" && c.batchId === "history",
          ),
        ),
        false,
      );
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        delete f.data.learningBatches[0].issues;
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
      await button("View or expand scope").press("Enter");
      const scope = page.getByRole("group", {
        name: "Learn from chat history",
      });
      await scope
        .getByRole("radio", { name: /Last 100.*Delivery unknown, no resend 2/ })
        .press("Space");
      await button("Next", scope).press("Enter");
      await button("Show agents for online analysis").press("Enter");
      await scope.getByRole("radio", { name: /Codex/ }).press("Space");
      await scope
        .getByText(/Reanalysis after upgrade 4.*Delivery unknown, no resend 2/)
        .waitFor();
      assert.doesNotMatch(await scope.innerText(), /\p{Script=Han}/u);
      await fits();
      await button("Back", scope).click();
      await button("Back", scope).click();
      await button("Cases only").press("Space");
      await original.waitFor();
      await focused(button("Close cases"));
      const cases = pane.getByRole("region", {
        name: "Original case excerpts",
      });
      await cases.getByText("Classification mismatch").waitFor();
      await cases.getByText(/classified your words differently/).waitFor();
      assert.equal(await cases.getByText("Not confirmed in review").count(), 1);
      assert.equal(await cases.getByText(/Specify when it applies/).count(), 1);
      await cases.getByText("Conditions need verification").waitFor();
      await cases.getByText(/Occurrence of the same quote 2/).waitFor();
      await cases.getByText(/its conditions and any exceptions/).waitFor();
      assert.equal(
        await cases.getByText("Original temporarily unavailable").count(),
        3,
      );
      assert.doesNotMatch(await cases.innerText(), /HIDDEN-|Unknown time/);
      assert.match(await original.textContent(), /设置/);
      await pane.getByText(/If this should apply again/).waitFor();
      await pane
        .locator(".range-case")
        .getByText("Awaiting project link")
        .waitFor();
      await pane
        .locator(".range-case")
        .getByText(/same working folder.*on this device only/)
        .waitFor();
      assert.equal(
        await pane.evaluate((el) => el.getAnimations({ subtree: true }).length),
        0,
      );
      await fits();
      await page.keyboard.press("Escape");
      await cleared();
      await focused(button("Cases only"));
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
      await focused(live);
      assert.equal(await button("Cases only").count(), 0);
      await button("Import files and legacy sources").click();
      await button("Back to chat selection").waitFor();
      assert.doesNotMatch(await pane.innerText(), /\p{Script=Han}/u);
    },
  );
  assert.deepEqual(errors, []);
});
