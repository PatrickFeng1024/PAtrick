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
    verified: 9,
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
      noProposal: 2,
      proposals: 16,
      accepted: 5,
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
      noProposal: undefined,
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
      goal: "Hidden-Request " + id + " — Do not upload.",
      learningTitle: id === "a" ? "Task a" : "#b",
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
    async setLive(patch) {
      data.learningBatches[1] = { ...live, ...patch };
      await this.update();
    },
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
    async item(d) {
      fixture.calls.push(d);
      throw Error("Unexpected item request");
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
      if (mode === "attribution")
        return {
          total: 5,
          next: null,
          rows: [
            { text: "A", reason: "witnessMismatch" },
            { text: "B", reason: "targetExists" },
            { text: "C", reason: "classificationMissing" },
            { text: "D", reason: "targetUnavailable" },
            { text: "HIDDEN-UNKNOWN", reason: "MODEL-EXPLANATION" },
          ],
        };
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
    assert.doesNotMatch(
      await page.locator("body").textContent(),
      /PRIVATE-|Hidden-Request/,
    );
  };
  const fits = async () => {
    const bad = await page
      .locator(
        ".lr-scroll, .range-flow, .range-panel, .range-privacy, .range-cases, .range-metrics",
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
  const historyPrivacy =
    /临时代号.*只留本机.*漏识.*上下文.*身份.*普通要求.*误拦.*不想外发.*「仅本机整理」.*主动发送.*按原文.*所选智能体/;
  const workPrivacy = pane.locator(".range-panel .range-privacy");
  const progress = pane
    .locator("summary")
    .filter({ hasText: /查看进程|View progress/ });
  const history = progress.last();
  const live = progress.first();
  const liveCard = pane
    .locator("fieldset.range-batch")
    .filter({ has: page.getByRole("progressbar"), hasText: "Task a" });
  const setLive = (patch) =>
    page.evaluate((patch) => globalThis.fixture.setLive(patch), patch);
  const retries = () =>
    page.evaluate(() =>
      globalThis.fixture.calls.filter((c) =>
        ["retry", "retryAuth"].includes(c.action),
      ),
    );
  const original = pane.locator("blockquote").first();
  async function checkAttribution(en) {
    await next("attribution");
    await button(en ? "Cases only" : "仅作案例").click();
    const cases = pane.locator(".range-cases");
    await cases
      .getByText(en ? /subject and statement/ : /逐字确认对象和陈述/)
      .waitFor();
    await cases
      .getByText(en ? /Check the existing item/ : /只能新增，不能改写/)
      .waitFor();
    await cases
      .getByText(en ? /a fact or a requirement/ : /事实还是要求/)
      .waitFor();
    await cases.getByText(en ? /manual edits/ : /相关条目和手动修改/).waitFor();
    assert.deepEqual(await cases.locator("blockquote").allTextContents(), [
      "A",
      "B",
      "C",
      "D",
    ]);
    assert.doesNotMatch(await cases.innerText(), /HIDDEN-|MODEL-/);
    if (en) assert.doesNotMatch(await cases.innerText(), /\p{Script=Han}/u);
    await fits();
    await button(en ? "Close cases" : "关闭案例").click();
    await cleared();
  }
  const focused = async (locator) =>
    assert.equal(
      await locator.evaluate((el) => el === el.ownerDocument.activeElement),
      true,
    );

  await t.test(
    "existing setup selectors and privacy before online or local access",
    async () => {
      await group.getByText(historyPrivacy).waitFor();
      await fits();
      await group
        .getByText(/保存相同工作目录.*只在本机核对.*不会再次在线分析/)
        .waitFor();
      assert.equal(await group.locator("input:checked").count(), 0);
      await button("导入文件与旧版来源").click();
      await pane
        .getByText(
          /临时代号.*漏识.*上下文.*身份.*「仅在本机整理」.*主动发送.*按原文/,
        )
        .waitFor();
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
      await group
        .getByRole("radio", { name: /仅本机整理/, checked: true })
        .waitFor();
      await group.getByText(historyPrivacy).waitFor();
      await button("查看可用于在线分析的智能体").click();
      await group.getByRole("radio", { name: /Codex/ }).check();
      await group.getByText(historyPrivacy).waitFor();
      await group.getByText(/允许\s*Codex\s*接收/).waitFor();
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
      await group.getByText(historyPrivacy).waitFor();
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
      await pane.getByText(/未来 24 小时内，\s*Codex.*已有及新增/).waitFor();
      assert.match(
        await workPrivacy.innerText(),
        /临时代号.*只留本机.*漏识.*上下文.*身份.*不想外发.*勿授权分析这项工作.*主动发送.*按原文/,
      );
      assert.doesNotMatch(await workPrivacy.innerText(), /仅在?本机整理/);
      await fits();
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
      await expanded.getByText(/已收录 5 条提议 · 未收录 10 条提议/).waitFor();
      await expanded.getByText("已完成分析但无提议的输入 2").waitFor();
      await expanded
        .getByText(/普通任务.*漏学数.*当前对话.*分身.*停用.*编辑/)
        .waitFor();
      assert.equal(
        await expanded.getByRole("button", { name: /无提议/ }).count(),
        0,
      );
      await expanded
        .getByText(/本批曾生效按条目去重.*当前状态请在「分身」中查看/)
        .waitFor();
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
      await checkAttribution(false);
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
      await pane.getByText("已完成分析但无提议的输入 未核实").waitFor();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.learningBatches.find(
          (b) => b.batchId === "live",
        ).learningBreakdown.noProposal = 0;
        await f.update();
      });
      await pane.getByText("已完成分析但无提议的输入 0").waitFor();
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
      const card = liveCard;
      for (const reason of ["transient", "unknown"]) {
        await setLive({
          reason,
          ...(reason === "unknown" && {
            retryScope: "scope-live",
            retryCount: 2,
            unknownCount: 1,
          }),
        });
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
        await retries(),
        [false, true].map((confirm) => ({
          batchId: "live",
          action: "retry",
          confirm,
          ...(confirm && { retryScope: "scope-live" }),
        })),
      );
    },
  );
  await t.test(
    "an exhausted pre-login failure has an isolated retry action",
    async () => {
      const card = liveCard;
      await setLive({ reason: "authTimeout" });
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
      await setLive({
        reason: "unknown",
        issues: [{ reason: "authTimeout" }, { reason: "unknown" }],
      });
      await card.getByText(/送达不明.*原任务/).waitFor();
      await button("重试登录异常页", card).waitFor();
      await button("重试待补", card).press("Enter");
      await card.getByText(/可能重复消耗额度/).waitFor();
      await card.getByText(/待补范围未核实/).waitFor();
      assert.equal(await button("确认重试", card).isDisabled(), true);
      await button("返回", card).press("Enter");
      await setLive({
        reason: "authTimeout",
        issues: [{ reason: "authTimeout", deliveryUnknown: true }],
      });
      await button("重试登录异常页", card).waitFor({ state: "detached" });
      await card.getByText(/送达不明.*原任务/).waitFor();
    },
  );
  await t.test(
    "T19c · 提取与复核分段等待，交出前后只按明确标记解释超时",
    async () => {
      const before = await retries();
      for (const [stage, progressLabel, name] of [
        ["extract", "提取中", "提取"],
        ["verify", "核对中", "复核"],
      ]) {
        await setLive({
          stage,
          state: "running",
          elapsedMs: 180001,
          updatedAt: 1700000180001,
          eta: { state: "total", lowMs: 61000, highMs: 121000 },
        });
        await liveCard.getByText("处理中", { exact: true }).waitFor();
        await liveCard.getByText("查看进程 · " + progressLabel).waitFor();
        await liveCard
          .getByText(
            /准备 90 秒.*60 秒预检.*授权有效并交出输入后.*再等 90 秒回答.*排队另计/,
          )
          .waitFor();
        assert.match(await liveCard.innerText(), /总计预计还需 2–3 分钟/);
        assert.doesNotMatch(
          await liveCard.innerText(),
          /超时|送达不明|暂时不可用/,
        );

        await setLive({
          stage,
          reason: "unavailable",
          issues: [{ stage, reason: "unavailable", timeoutPhase: "prepare" }],
        });
        await liveCard.getByText(name + "准备超时，本次未交出输入。").waitFor();
        await liveCard.getByText("查看进程 · 部分未完成").waitFor();
        await liveCard.getByText(/处理端暂时不可用/).waitFor();
        assert.doesNotMatch(
          await liveCard.innerText(),
          /送达不明|等待回答超时/,
        );

        await setLive({
          stage,
          reason: "unknown",
          issues: [{ stage, reason: "unknown", timeoutPhase: "reply" }],
        });
        await liveCard
          .getByText(name + "时已交出输入，等待回答超时。")
          .waitFor();
        await liveCard.getByText(/送达不明.*不会自动重发/).waitFor();
        assert.doesNotMatch(
          await liveCard.innerText(),
          /准备超时|暂时不可用|已收到|提取中|核对中/,
        );
      }
      await setLive({ reason: "unavailable" });
      await liveCard.getByText(/处理端暂时不可用/).waitFor();
      assert.doesNotMatch(await liveCard.innerText(), /超时|交出输入|送达不明/);
      assert.deepEqual(await retries(), before);
    },
  );
  await t.test(
    "T19c · 待补增减和等量替换均作废确认，仅重试登录异常不携带重发许可",
    async () => {
      const before = (await retries()).length;
      const pending = (retryScope, retryCount = 2, jobId = "original") => ({
        retryScope,
        retryCount,
        unknownCount: 1,
        reason: "binding",
        issues: [
          { jobId, stage: "verify", reason: "binding", deliveryUnknown: true },
          ...Array.from({ length: retryCount - 1 }, (_, i) => ({
            jobId: "pending-" + i,
            stage: "extract",
            reason: "unavailable",
          })),
          { stage: "extract", reason: "authTimeout" },
        ],
      });
      const open = button("重试待补", liveCard);
      const confirm = button("确认重试", liveCard);
      const prompt = liveCard.getByRole("alert");
      await setLive(pending("scope-a"));
      await liveCard.getByText("模型或账号回执不符").waitFor();
      await liveCard.getByText(/送达不明.*原任务/).waitFor();
      await button("重试登录异常页", liveCard).click();
      await open.click();
      await prompt
        .getByText("Codex · 本批待补任务 2 · 其中送达不明 1")
        .waitFor();
      await prompt.getByText(/重新发送.*可能重复消耗额度/).waitFor();
      assert.doesNotMatch(await liveCard.textContent(), /scope-a/);
      // Only the host digest changes. No renderer-visible count or reason changes.
      await setLive(pending("scope-b"));
      await confirm.waitFor({ state: "detached" });
      await liveCard
        .getByRole("status")
        .filter({ hasText: "待补范围已变" })
        .waitFor();
      await setLive({ ...pending("scope-a"), processed: 9 });
      await liveCard.getByText(/已处理 9 \/ 13/).waitFor();
      assert.equal(await confirm.count(), 0);
      for (const next of [
        pending("scope-c", 3),
        pending("scope-d", 1),
        pending("scope-replaced", 1, "replacement"),
      ]) {
        await open.click();
        await confirm.waitFor();
        await setLive(next);
        await confirm.waitFor({ state: "detached" });
      }
      assert.deepEqual((await retries()).slice(before), [
        { batchId: "live", action: "retryAuth", confirm: false },
      ]);
      await open.click();
      await prompt
        .getByText("Codex · 本批待补任务 1 · 其中送达不明 1")
        .waitFor();
      await setLive({
        ...pending("scope-replaced", 1, "replacement"),
        processed: 11,
      });
      await liveCard.getByText(/已处理 11 \/ 13/).waitFor();
      await confirm.press("Enter");
      await open.waitFor();
      await setLive({
        reason: "unavailable",
        retryScope: "scope-e",
        retryCount: 2,
        unknownCount: 0,
      });
      await liveCard.getByText(/处理端暂时不可用/).waitFor();
      await open.click();
      assert.doesNotMatch(await prompt.innerText(), /送达不明|重复消耗/);
      await confirm.press("Enter");
      await open.waitFor();
      assert.deepEqual((await retries()).slice(before + 1), [
        {
          batchId: "live",
          action: "retry",
          confirm: true,
          retryScope: "scope-replaced",
        },
        {
          batchId: "live",
          action: "retry",
          confirm: false,
          retryScope: "scope-e",
        },
      ]);
    },
  );
  await t.test(
    "T19c · 失去授权或取消后保留送达警告和阻断原因，不能凭摘要恢复",
    async () => {
      const before = await retries();
      const binding = {
        stage: "verify",
        reason: "binding",
        deliveryUnknown: true,
      };
      const batch = {
        retryScope: "scope-grant",
        retryCount: 1,
        unknownCount: 1,
      };
      await setLive({ ...batch, reason: "binding", issues: [binding] });
      await liveCard.getByText("模型或账号回执不符").waitFor();
      await button("重试待补", liveCard).click();
      await button("确认重试", liveCard).waitFor();
      await setLive({
        ...batch,
        reason: "grant",
        issues: [{ stage: "verify", reason: "grant", deliveryUnknown: true }],
      });
      await liveCard.getByText(/原授权已过期或失效/).waitFor();
      await liveCard.getByText(/送达不明.*不会自动重发/).waitFor();
      assert.doesNotMatch(await liveCard.innerText(), /确认重试|重试待补|继续/);
      await setLive({
        state: "cancelled",
        reason: "cancelled",
        issues: [binding],
      });
      await liveCard.getByText(/迟到的回答不会写入.*可能已被处理/).waitFor();
      await liveCard.getByText("模型或账号回执不符").waitFor();
      await liveCard.getByText(/送达不明.*原任务/).waitFor();
      assert.doesNotMatch(await liveCard.innerText(), /超时|重试待补|继续/);
      assert.deepEqual(await retries(), before);
      await setLive({ reason: "unknown" });
      await button("重试待补", liveCard).waitFor();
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
      await card
        .getByText(
          "无法确认是否已送达。旧任务不会重发，已确认的结果仍可查看。",
          { exact: true },
        )
        .waitFor();
      assert.equal(await button("重试待补", card).count(), 0);
      assert.equal(await button("继续", card).count(), 0);
      assert.doesNotMatch(
        await card.innerText(),
        /重新选择范围|原任务|不会自动重发|重试登录异常页|可重试时间/,
      );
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
      const privacy =
        /temporary aliases.*may be missed.*context.*identity.*“Process on this device only”.*exactly as written/;
      await pane.getByText(privacy).waitFor();
      await pane
        .getByText(/Learning rules have changed.*renew authorization/)
        .waitFor();
      await setLive({
        retryScope: "scope-english",
        retryCount: 2,
        unknownCount: 1,
        reason: "unavailable",
        issues: [
          { stage: "extract", reason: "unavailable", timeoutPhase: "prepare" },
          {
            stage: "verify",
            reason: "unknown",
            timeoutPhase: "reply",
            deliveryUnknown: true,
          },
        ],
      });
      await liveCard
        .getByText(
          /90 seconds.*60 seconds.*authorized handoff.*another 90 seconds/,
        )
        .waitFor();
      await liveCard
        .getByText(/Extraction setup timed out before.*handed off/)
        .waitFor();
      await liveCard
        .getByText(/Review timed out waiting for a reply after handoff/)
        .waitFor();
      await liveCard.getByText(/Agent unavailable/).waitFor();
      await liveCard
        .getByText(/Delivery unknown.*No automatic resend/)
        .waitFor();
      await button("Retry pending", liveCard).click();
      const prompt = liveCard.getByRole("alert");
      await prompt
        .getByText(/Codex.*Tasks to retry in this batch 2.*Delivery unknown 1/)
        .waitFor();
      await prompt.getByText(/will resend.*may use quota twice/).waitFor();
      assert.doesNotMatch(
        await liveCard.innerText(),
        /\p{Script=Han}|scope-english/u,
      );
      await fits();
      await button("Back", prompt).click();
      const before = await retries();
      await setLive({
        reasonCode: "protocol",
        issues: [{ reason: "protocol", deliveryUnknown: true }],
        retryScope: "scope-english",
        retryCount: 2,
        unknownCount: 1,
      });
      await liveCard
        .getByText(
          /Delivery could not be confirmed.*older task won’t be resent.*still view confirmed results/,
        )
        .waitFor();
      assert.doesNotMatch(
        await liveCard.innerText(),
        /original task|automatic resend|renew authorization|retry|Resume|scope-english|\p{Script=Han}/iu,
      );
      assert.deepEqual(await retries(), before);
      await fits();
      await setLive({ reason: "unknown" });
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
      await scope.getByText(privacy).waitFor();
      await scope
        .getByText(/Reanalysis after upgrade 4.*Delivery unknown, no resend 2/)
        .waitFor();
      assert.doesNotMatch(await scope.innerText(), /\p{Script=Han}/u);
      await fits();
      await button("Back", scope).click();
      await button("Back", scope).click();
      const ongoing = pane
        .locator("summary")
        .filter({ hasText: "Ongoing learning" });
      await ongoing.press("Enter");
      await pane.getByLabel("Choose a task to learn from").selectOption("a");
      await button("Check processors").click();
      await pane.getByRole("radio", { name: /Codex/ }).check();
      await button("Allow analysis of this task").waitFor();
      assert.match(
        await workPrivacy.innerText(),
        /temporary aliases.*may be missed.*context.*identity.*don’t authorize analysis of this task.*exactly as written/,
      );
      assert.doesNotMatch(
        await workPrivacy.innerText(),
        /Process on this device only|Process locally only|\p{Script=Han}/u,
      );
      await fits();
      await ongoing.press("Enter");
      await pane.getByText("Analyzed inputs without proposals 2").waitFor();
      await pane
        .locator("details[name][open]")
        .getByText(
          /Count each activated item once.*See Twin for current status/,
        )
        .waitFor();
      await pane
        .locator("details[name][open]")
        .getByText(/routine tasks.*current chat.*disable.*Twin/)
        .waitFor();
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
      await checkAttribution(true);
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
      await pane
        .getByText(
          /temporary aliases.*“Process locally only”.*exactly as written/,
        )
        .waitFor();
      assert.doesNotMatch(await pane.innerText(), /\p{Script=Han}/u);
    },
  );
  await t.test(
    "T17b · 分身列表与详情同步标明参考用途，停用、过期和冲突优先",
    async () => {
      await page.setViewportSize({ width: 1280, height: 840 });
      const rule = {
        kind: "standard",
        cognitive: true,
        automatic: true,
        status: "active",
        maturity: "active",
        projectId: "p",
        scope: "project/p",
        trigger: "设备离线时，巡检台显示上次上报时间。",
        action: "设备离线时，巡检台显示上次上报时间。",
        conditions: { audience: "unknown", workType: "unknown" },
        agents: [],
        aliases: [],
        shared: [],
        cases: [],
        versions: [],
        recordedAt: 1700000000000,
        version: 1,
        rev: 1,
      };
      const active = "生效中 · 使用前核对授权";
      const reference = "已收录 · 仅供参考";
      const tests = [
        [{}, reference],
        [{ status: "disabled" }, "已停用"],
        [{ expired: true }, "已到期"],
        [{ future: true }, "未生效"],
        [{ status: "candidate", maturity: "emerging" }, "待核对"],
        [{ problem: "原稿冲突" }, "原稿冲突"],
        [{ blocked: "项目已覆盖" }, "项目已覆盖"],
        [{ conflict: true }, "与已有内容冲突"],
        [{ automatic: false }, active],
        [
          {
            referenceOnly: true,
            automatic: false,
            conditions: { audience: "any", workType: "any" },
          },
          reference,
        ],
        [{ scope: "work/w", projectId: null }, active],
        [{ scope: "global", global: true, projectId: null }, active],
        [{ action: "显示上次上报时间" }, active],
        [{ trigger: undefined, action: undefined }, active],
        [{ conditions: { ...rule.conditions, audience: "any" } }, active],
        [{ conditions: { ...rule.conditions, workType: "any" } }, active],
        [{ cognitive: false }, "不向 Agent 分享"],
      ];
      const items = tests.map(([patch], i) => ({
        ...rule,
        ...patch,
        id: "rule-" + i,
        text: "合成条目 " + i,
      }));
      const before = await page.evaluate(async (items) => {
        const f = globalThis.fixture;
        f.data.settings.language = "zh";
        f.data.settings.judgmentMode = "auto";
        f.data.projects = [
          { id: "p", name: "巡检" },
          { id: "other", name: "其他" },
        ];
        f.data.items = items;
        await f.update();
        return f.calls.length;
      }, items);
      await button("分身").click();
      await button("判断标准").click();
      const rows = page.locator(".tw-list button");
      const badge = page.locator(".tw-detail .tw-badge");
      for (const [i, [, expected]] of tests.entries()) {
        const row = rows.nth(i);
        await row.click();
        assert.equal(await row.getAttribute("aria-pressed"), "true");
        assert.equal(await row.locator("small").last().textContent(), expected);
        assert.equal(await badge.textContent(), expected);
      }
      const filter = page.getByLabel("筛选状态");
      await filter.selectOption("problem");
      assert.deepEqual(
        await rows.locator("small:last-child").allTextContents(),
        ["原稿冲突", "项目已覆盖", "与已有内容冲突"],
      );
      await filter.selectOption("active");
      assert.equal(await rows.getByText(reference).count(), 2);
      assert.equal(await rows.getByText("与已有内容冲突").count(), 0);
      await filter.selectOption("all");
      const scope = page.getByLabel("范围", { exact: true });
      await scope.selectOption("other");
      assert.equal(await rows.count(), 1);
      assert.equal(await badge.textContent(), active);
      await scope.selectOption("p");
      await rows.first().click();
      await page.evaluate(async () => {
        const f = globalThis.fixture;
        f.data.settings.language = "en";
        f.data.settings.judgmentMode = "blind";
        await f.update();
      });
      await badge.getByText("Saved · Reference only").waitFor();
      assert.equal(
        await rows.first().locator("small").last().textContent(),
        "Saved · Reference only",
      );
      assert.equal(
        await page.evaluate(() => globalThis.fixture.calls.length),
        before,
      );
    },
  );
  assert.deepEqual(errors, []);
});
