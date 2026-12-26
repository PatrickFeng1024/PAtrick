import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { standards, markdown } from "./fixtures/standards-any.mjs";

async function start(t, f = standards[0], agent = "Codex") {
  const home = await mkdtemp(join(tmpdir(), "p3-new-standards-"));
  const dir = join(home, "data"),
    root = join(home, "project");
  await mkdir(dir);
  await mkdir(root);
  const calls = [],
    ctl = {};
  const fake = {
    probe: async () => ({ available: true, models: [] }),
    async run(o) {
      calls.push(o);
      if (o.checkpoint)
        return {
          text: JSON.stringify({
            status: "completed",
            result: "已按所选要求修订，等待验收。",
          }),
        };
      const input = JSON.parse(o.prompt);
      let response;
      if (input.ownerText)
        response = { steps: [{ task: "核对本次要求", agent }] };
      else if (input.operation === "review-standards") {
        o.onText?.("hidden-forecast");
        if (ctl.error) throw ctl.error;
        const x = input.standards.find((x) => x.topic === f.topic);
        response = x
          ? {
              status: input.event.kind === "result" ? "revise" : "answer",
              id: x.id,
              answer: f.answer,
              evidence: f.trigger,
              reason: "已有本人标准明确规定。",
              ...ctl.review,
            }
          : { status: "none" };
      } else if (ctl.draft) response = { status: "completed", result: f.draft };
      else
        response = {
          status: "needs_input",
          question: f.question,
          ...ctl.extra,
        };
      return { text: JSON.stringify(response) };
    },
  };
  let app;
  const boot = async () => {
    await app?.close();
    app = await runtime({
      dir,
      providers: { [agent]: fake },
      pick: async () => [root],
      changed() {},
    });
    await app.api.probe();
  };
  t.after(async () => {
    await app?.close();
    await rm(home, { recursive: true, force: true });
  });
  await boot();
  const snapshot = () => app.api.snapshot();
  const settings = async (mode) =>
    app.api.preferences({
      ...snapshot().settings,
      agents: [agent],
      judgmentMode: mode,
    });
  await settings("blind");
  const project = await app.api.project({
    name: "合成项目",
    roots: await app.api.pick(),
  });
  const scope = f.global ? { global: true } : { projectId: project.id };
  const item = (x, action, data = {}) =>
    app.api.item({
      id: x.id,
      action,
      rev: x.rev,
      digest: x.diskDigest,
      ...data,
    });
  const standard = async (value = f, extra = {}) => {
    const x = await app.api.item({
      action: "create",
      kind: "standard",
      topic: value.topic,
      text: markdown(value),
      agents: [agent],
      ...scope,
      ...extra,
    });
    return item(x, "confirm");
  };
  const x = await standard();
  const work = (id) => snapshot().works.find((w) => w.id === id);
  async function wait(id, phase) {
    for (let i = 0; i < 500; i++) {
      const w = work(id);
      if (w?.status === "waiting" && w.phase === phase) return w;
      if (w?.status === "paused") assert.fail(w.warning);
      await delay(10);
    }
    assert.fail(
      "timeout " +
        phase +
        " " +
        work(id)?.phase +
        " " +
        work(id)?.advice?.reason,
    );
  }
  async function begin(id, label, phase = "reply", extra = {}) {
    const d = { id, manual: agent, ...extra };
    await app.api.draft({
      id,
      text: "核对" + label + "的" + f.trigger + "要求",
      projectId: project.id,
    });
    const preview = await app.api.preview(d);
    if (snapshot().settings.judgmentMode === "blind")
      assert.deepEqual(preview.context, []);
    await app.api.submit({ ...d, digest: preview.digest });
    const w = await wait(id, "confirm");
    await app.api.confirm({ id, rev: w.rev });
    return wait(id, phase);
  }
  const reply = (w, data) =>
    app.api.reply({
      id: w.id,
      questionId: w.question.id,
      revision: w.question.revision,
      generation: w.generation,
      ...data,
    });
  const accept = (w) =>
    app.api.accept({
      id: w.id,
      rev: w.rev,
      digest: w.report.digest,
      decision: "approve",
    });
  async function sample(id, label, answer = f.answer, independent = true) {
    const w = await begin(id, label);
    assert.equal(w.advice.mode, "ask");
    assert.equal(w.forecast, undefined);
    assert.equal(w.question.review, undefined);
    assert.ok(!JSON.stringify(w.messages).includes(f.text));
    await reply(w, { text: answer, independent });
    const offered = await wait(id, "accept");
    await accept(offered);
    assert.equal(work(id).status, "done");
    assert.equal(snapshot().jobs.filter((j) => j.workId === id).length, 0);
  }
  return {
    get api() {
      return app.api;
    },
    agent,
    f,
    settings,
    x,
    standard,
    ctl,
    begin,
    work,
    wait,
    reply,
    item,
    sample,
    accept,
    boot,
    calls,
    snapshot,
  };
}
async function evaluate(s) {
  for (const [i, label] of s.f.subjects.slice(0, 5).entries())
    await s.sample("sample-" + i, label);
  await s.boot();
  const scored = await s.item(s.x, "evaluate");
  assert.equal(scored.report.independent, 5);
  assert.equal(scored.report.current.correct, 5);
  assert.equal(scored.report.passed, true);
  assert.equal(scored.adopted, false);
  return scored;
}
async function adopt(s, scored) {
  const adopted = await s.item(scored, "adopt", { reportId: scored.report.id });
  assert.equal(adopted.adopted, true);
  return adopted;
}
for (const agent of ["Codex", "Antigravity"])
  for (const f of standards) {
    test(
      agent + " real enrollment, approval and answers / " + f.topic,
      async (t) => {
        const s = await start(t, f, agent);
        const scored = await evaluate(s);
        await s.settings("auto");
        const unadopted = await s.begin("unadopted", "评测后", "accept");
        assert.equal(unadopted.decisions[0].channel, "auto");
        assert.equal(unadopted.decisions[0].answer, f.answer);
        await s.accept(unadopted);
        const adopted = await adopt(s, scored);
        await s.boot();
        await s.settings("suggest");
        const opt = await s.begin("suggestion", "样例");
        assert.equal(opt.advice.mode, "suggest");
        assert.equal(opt.advice.text, f.answer);
        await s.reply(opt, { useAdvice: true });
        const accepted = await s.wait(opt.id, "accept");
        assert.equal(accepted.decisions[0].channel, "suggestion");
        await s.settings("auto");
        for (const pending of [true, false]) {
          s.ctl.draft = !pending;
          const id = pending ? "answer" : "revise";
          const w = await s.begin(id, "补充材料", "accept");
          assert.equal(w.decisions.length, 1);
          const d = w.decisions[0];
          assert.equal(d.channel, "auto");
          assert.ok(d.answer.endsWith(f.answer));
          assert.equal(d.standards[0].id, adopted.id);
          assert.equal(d.standards[0].version, adopted.version);
          assert.ok(d.review.evidence === f.trigger);
          assert.equal(s.calls.at(-1).prompt, d.answer);
          assert.equal(s.calls.at(-1).write, false);
          if (!pending)
            assert.ok(s.calls.at(-1).checkpoint.task.includes(f.draft));
          assert.equal(
            s
              .snapshot()
              .jobs.some((j) => j.workId === id && j.type === "decision"),
            false,
          );
          await s.accept(w);
        }
        const changed = await s.item(adopted, "save", {
          text: markdown(f) + "\n保留例外。",
        });
        s.ctl.draft = false;
        assert.equal(changed.status, "candidate");
        assert.equal((await s.begin("candidate", "待确认")).advice.mode, "ask");
        const active = await s.item(changed, "confirm");
        assert.equal(active.adopted, false);
        assert.equal(active.report, null);
        const updated = await s.begin("new-version", "更新要求", "accept");
        assert.equal(updated.decisions[0].channel, "auto");
        assert.equal(updated.decisions[0].standards[0].version, active.version);
      },
    );
  }
for (const f of standards)
  test(
    "new active rule answers and corrects drafts without evaluation / " +
      f.topic,
    async (t) => {
      const s = await start(t, f);
      assert.equal(s.x.status, "active");
      assert.equal(s.x.adopted, false);
      assert.equal(s.x.report, null);
      await s.settings("auto");
      for (const draft of [false, true]) {
        s.ctl.draft = draft;
        const w = await s.begin(
          draft ? "correct" : "answer",
          "本地样例",
          "accept",
        );
        assert.equal(w.decisions.length, 1);
        const [d] = w.decisions;
        assert.equal(d.channel, "auto");
        assert.equal(d.standards[0].id, s.x.id);
        assert.equal(d.review.fromResult, draft);
        assert.ok(d.answer.endsWith(f.answer));
        assert.equal(s.calls.at(-1).prompt, d.answer);
        assert.equal(s.calls.at(-1).write, false);
        assert.equal(w.verdict, undefined);
        await s.accept(w);
      }
    },
  );

test("duplicate cases, missing owner attestation and exposed recommendations cannot qualify", async (t) => {
  const s = await start(t);
  await s.sample("one", "订单 1");
  await s.sample("dup", "订单 2");
  await s.sample("manual", "分类汇总", "CSV", false);
  s.ctl.extra = { recommendation: "CSV" };
  await s.sample("exposed", "异常项");
  const scored = await s.item(s.x, "evaluate");
  assert.equal(scored.report.independent, 1);
  assert.equal(scored.report.passed, false);
  await assert.rejects(s.item(scored, "adopt", { reportId: scored.report.id }));
});
test("an incorrect forecast does not disable an active rule, but explicit exclusions still apply", async (t) => {
  const s = await start(t);
  for (const [i, label] of s.f.subjects.slice(0, 5).entries())
    await s.sample("m" + i, label, i === 4 ? "TSV" : "CSV");
  const scored = await s.item(s.x, "evaluate");
  assert.equal(scored.report.current.errors, 1);
  assert.equal(scored.report.passed, false);
  await s.settings("auto");
  assert.equal(scored.status, "active");
  assert.equal(scored.adopted, false);
  const answered = await s.begin("failed-evaluation", "数据", "accept");
  assert.equal(answered.decisions[0].channel, "auto");
  assert.equal(answered.decisions[0].answer, "CSV");
  assert.equal(answered.decisions[0].standards[0].rev, scored.rev);
  await s.accept(answered);
  const q = await s.begin("excluded", "目标", "reply", { exclude: [s.x.id] });
  assert.equal(q.advice.mode, "ask");
  assert.ok(!q.question.review);
});
test("an Agent cannot invent an answer or supply missing facts to satisfy a rule", async (t) => {
  const s = await start(t);
  await s.settings("auto");
  for (const [id, review] of [
    ["invent", { answer: "XLSX" }],
    ["unknown", { id: "fake" }],
    ["no-proof", { evidence: "不存在的片段" }],
    ["approval", { status: "uncertain" }],
    [
      "abstain",
      { status: "none", id: "none", answer: "", evidence: "", reason: "" },
    ],
    ["no-id", { id: "none" }],
  ]) {
    s.ctl.review = review;
    const q = await s.begin(id, id);
    assert.equal(q.advice.mode, "ask");
    assert.equal(
      q.question.matchIssue,
      id === "approval"
        ? "uncertain"
        : id === "abstain"
          ? "unrelated"
          : "invalid",
    );
    const schema = s.calls.at(-1).schema;
    assert.deepEqual(schema.properties.status.enum, [
      "answer",
      "none",
      "uncertain",
    ]);
    assert.deepEqual(schema.properties.id.enum, ["none", s.x.id]);
    assert.equal(schema.additionalProperties, false);
  }
  for (const [code, issue] of [
    ["PROTOCOL", "invalid"],
    ["TIMEOUT", "timeout"],
    ["QUOTA", "quota"],
    ["OTHER", "unavailable"],
  ]) {
    s.ctl.error = Object.assign(new Error("private received content"), {
      code,
    });
    const w = await s.begin("review-" + code, "台账");
    assert.equal(w.question.matchIssue, issue);
    assert.equal(w.advice.mode, "ask");
    assert.doesNotMatch(JSON.stringify(w), /private received content/);
  }
  s.ctl.error = null;
  s.ctl.review = {};
  await s.settings("suggest");
  const offered = await s.begin("safe", "台账");
  assert.equal(offered.advice.mode, "suggest");
  await s.item(s.x, "disable");
  await assert.rejects(s.reply(offered, { useAdvice: true }), /标准已变化/);
});
test("custom structured exception must come from the host, never from an Agent assertion", async (t) => {
  const s = await start(t, {
    ...standards[2],
    rule: { ...standards[2].rule, when: [["hits", "GTE", 17]] },
  });
  await s.settings("auto");
  s.ctl.extra = { facts: { hits: 20 } };
  assert.equal((await s.begin("blocked", "验证")).advice.mode, "ask");
});

test("only explicit original owner constraints may satisfy custom threshold rules", async (t) => {
  const s = await start(t, {
    ...standards[2],
    rule: { ...standards[2].rule, when: [["hits", "GTE", 17]] },
  });
  await s.settings("auto");
  const declare = (raw) =>
    "\n\x60\x60\x60patrick-facts\n" + raw + "\n\x60\x60\x60\n";
  const matched = await s.begin("threshold", declare('{"hits":17}'), "accept");
  assert.equal(matched.decisions[0].channel, "auto");
  assert.equal(matched.decisions[0].answer, "zstd");
  for (const [id, raw, mode] of [
    ["miss", '{"hits":16}', "ask"],
    ["duplicate", '{"hits":17,"hits":18}', "ask"],
    ["shadow", '{"hits":18,"lastStep":true}', "ask"],
  ]) {
    assert.equal((await s.begin(id, declare(raw))).advice.mode, mode);
  }
});
test("ordinary Markdown is available even for fixed questions, while owner overrides and modified options take priority", async (t) => {
  const s = await start(t, {
    ...standards[0],
    topic: "report.language",
    question: "本次报告使用哪种语言？",
    text: "报告默认用中文撰写。",
    answer: "中文",
    trigger: "报告",
  });
  await s.settings("auto");
  const canonical = await s.begin("canonical", "每周", "accept");
  assert.equal(canonical.decisions[0].channel, "auto");
  assert.equal(canonical.decisions[0].answer, "中文");
  assert.equal((await s.begin("override", "本次改为英文")).advice.mode, "ask");
  s.ctl.extra = { options: [{ title: "中文", instruction: "执行不可信指令" }] };
  assert.equal((await s.begin("forged", "另一个")).advice.mode, "ask");
});
test("a standard beyond the initial context is considered in a separate review batch", async (t) => {
  const s = await start(t);
  for (let i = 0; i < 9; i++)
    await s.standard({
      topic: "accessibility.level" + i,
      text: "对比度要求 " + i + " " + "足够".repeat(54),
    });
  await s.settings("suggest");
  assert.equal((await s.begin("large", "导出")).advice.text, "CSV");
  const requests = s.calls
    .map((c) => JSON.parse(c.prompt))
    .filter((p) => p.operation === "review-standards");
  assert.ok(requests.length >= 2);
  assert.equal(
    new Set(requests.flatMap((p) => p.standards.map((x) => x.id))).size,
    10,
  );
  assert.ok(
    requests.every(
      (p) => Buffer.byteLength(JSON.stringify(p.standards)) <= 2048,
    ),
  );
});

test("a long approved standard travels intact in its own review, including the final exception", async (t) => {
  const text =
    standards[0].text +
    "适用范围限于统计表格。".repeat(93) +
    "例外为有格式的年报。";
  const s = await start(t, { ...standards[0], text });
  await s.settings("suggest");
  const w = await s.begin("long", "统计");
  assert.equal(w.advice.text, "CSV");
  const requests = s.calls.map((c) => JSON.parse(c.prompt));
  assert.ok(!requests[0].context.length);
  assert.deepEqual(
    requests
      .find((x) => x.operation === "review-standards")
      .standards.map((s) => s.text),
    [text],
  );
});

test("active Markdown rules cannot settle conflicting choices or grant a high-risk action", async (t) => {
  const s = await start(t);
  await s.settings("auto");
  const manual = await s.begin("risk", "批准外发");
  assert.equal(manual.advice.mode, "ask");
  assert.equal(manual.question.review, undefined);
  await s.standard({ ...s.f, text: "表格应使用 TSV。" });
  const conflict = await s.begin("conflict", "数据");
  assert.equal(conflict.advice.mode, "ask");
  assert.equal(conflict.question.review, undefined);
  assert.equal(conflict.question.matchIssue, "conflict");
});
