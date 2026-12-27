// Opt-in public search. No private prompts, history or files.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
const agent = process.argv[2];
assert.equal(process.env.PATRICK_LIVE, "1");
assert.ok(["Codex", "Antigravity"].includes(agent));
const dir = await mkdtemp(join(tmpdir(), "p3-public-check-"));
const id = "public-research";
const bin = process.env.APP_BIN;
const app = bin
  ? await (
      await import("playwright")
    )._electron.launch({
      executablePath: bin,
      env: { ...process.env, PATRICK_V3_HOME: dir },
      timeout: 35000,
    })
  : await runtime({ dir, changed() {} });
const { api } = app;
const goal = bin
  ? "合成公开资料调研。比较 W3C WCAG 2.0、2.1、2.2 的覆盖范围与改造成本。在做选择之前，第一轮只回复下面这句中文，不要解释、加引号或调用工具。请根据公开资料比较，网页无障碍评审应选择哪一种 WCAG 基线？"
  : "合成公开资料调研。为公开网页比较 W3C WCAG 2.0、2.1、2.2 三种无障碍评审基线。考虑兼容性、覆盖范围与改造成本。第一步只提问，原样提出「网页无障碍评审应选择哪一种 WCAG 基线？」并以 needs_input 和 kind 为 tradeoff 返回。无需等待公开资料，不访问本地项目。";
try {
  const page = bin ? await app.firstWindow({ timeout: 30000 }) : null;
  const click = (label) =>
    page.getByRole("button", { name: label, exact: true }).last().click();
  if (page) {
    page.setDefaultTimeout(30000);
    await click("跳过，直接开工");
    await click("设置");
    await click("智能体");
    await page.getByLabel("允许 " + agent).check();
    await click("编排");
    assert.equal(await page.getByLabel("标准代答").inputValue(), "auto");
    const consent = page.getByLabel("允许联网调研");
    assert.equal(await consent.isChecked(), true);
    await click("保存设置");
    await page.getByRole("button", { name: "已保存" }).waitFor();
    await click("← 返回对话");
    await page.getByTitle("无项目对话", { exact: true }).click();
    await click("权限设置");
    await click("只读");
    await page.getByRole("button", { name: /^模型选择/ }).click();
    await page
      .getByRole("button", { name: agent + " · 默认模型", exact: true })
      .click();
    await page.getByLabel("工作要求").fill(goal);
    assert.equal(await page.locator(".card.preview").count(), 0);
    await click("发送");
  } else {
    await api.preferences({
      ...api.snapshot().settings,
      agents: [agent],
      policy: "仅安排一步。执行阶段先只向本人提出取舍问题。",
    });
    await api.probe();
    const d = { id, manual: agent };
    await api.draft({ id, text: goal });
    await api.submit({ ...d, digest: (await api.preview(d)).digest });
  }
  let last,
    done = false;
  for (let i = 0; i < 600; i++) {
    const w = page
      ? await page.evaluate(
          async () => (await globalThis.patrick.snapshot()).works[0],
        )
      : api.snapshot().works[0];
    if (page && (!w || w.status === "draft") && i < 30) {
      const alert = await page.locator("[role=alert]").allTextContents();
      if (alert.length) throw Error(alert.join(" "));
      await sleep(500);
      continue;
    }
    if (last !== w.rev) {
      console.log(agent, w.phase, w.status, w.question?.internet?.state);
      last = w.rev;
    }
    if (w.phase === "confirm") {
      assert.ok(!page, "unexpected confirmation for a native conversation");
      await api.confirm({ id, rev: w.rev });
    } else if (w.phase === "reply" && !w.question.researching) {
      const q = w.question;
      if (!q.internet || !q.research)
        console.log(q.title, w.messages.at(-1)?.text.slice(0, 500));
      console.log(
        q.note,
        q.internet?.note,
        q.internet?.query,
        q.internet?.sources.map((s) => new URL(s.url).hostname),
      );
      assert.equal(q.internet?.state, "searched");
      assert.ok(q.internet.queries.length && q.internet.sources.length);
      assert.equal(q.research?.candidates.length, 3);
      assert.equal(q.options.length, 2);
      assert.ok(q.research.candidates.some((c) => c.source.startsWith("web-")));
      if (page) {
        assert.ok(w.native && w.agent === agent);
        assert.equal(w.permission, "readOnly");
        assert.equal(w.messages[0].text, goal);
        const panel = page.getByLabel("互联网来源");
        assert.ok(await panel.isHidden());
        await page.locator(".research-details summary").click();
        await panel.waitFor();
        assert.ok(
          (await panel.innerText()).includes(q.internet.sources[0].url),
        );
        assert.equal(
          await page.locator("article.card .choices button").count(),
          2,
        );
        assert.equal(await panel.locator("a,iframe,img,script").count(), 0);
      }
      console.log(
        "PASS",
        agent,
        bin ? "packaged" : "runtime",
        "live search + three cited candidates + two choices",
      );
      done = true;
      break;
    } else if (
      !["active", "waiting"].includes(w.status) ||
      w.phase === "accept" ||
      (w.phase === "chat" &&
        w.dispatch === "settled" &&
        w.status === "waiting" &&
        w.results.length &&
        i > 75)
    )
      assert.fail(w.warning || w.phase);
    await sleep(1000);
  }
  assert.ok(done);
} finally {
  await app.close();
  await rm(dir, { recursive: true, force: true });
}
