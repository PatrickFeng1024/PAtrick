import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import card from "./fixtures/report-judgment.json" with { type: "json" };
import { standards, markdown } from "./fixtures/standards-any.mjs";

const path = "out/report.md";
const addition = { path, before: null, content: "saved once" };
const finished = { status: "completed", result: "最终报告" };
const fixed = {
  topic: "report.language",
  text: "报告语言",
  rule: { when: [["readOnly", "EQ", false]], unless: [], choose: "zh" },
};
const plain = standards[0];

async function job(
  t,
  agent,
  standard,
  run,
  {
    mode = "auto",
    reviewError,
    goal = "整理已授权目录的表格和报告。不要执行命令或联网。",
  } = {},
) {
  const home = await mkdtemp(join(import.meta.dirname, ".writable-"));
  const dir = join(home, "data"),
    target = join(home, "out"),
    ref = join(home, "ref");
  for (const p of [dir, target, ref]) await mkdir(p);
  const id = "work",
    calls = [],
    reviews = [];
  const provider = {
    probe: async () => ({ available: true, models: [] }),
    async run(o) {
      const input = o.checkpoint ? null : JSON.parse(o.prompt);
      let out;
      if (input?.ownerText)
        out = { steps: [{ agent, task: "撰写表格和报告" }] };
      else if (input?.operation === "review-standards") {
        reviews.push(o);
        if (reviewError) throw reviewError;
        out = {
          status: input.event.kind === "question" ? "answer" : "revise",
          id: input.standards[0].id,
          answer: plain.answer,
          evidence: plain.trigger,
          reason: "使用表格格式标准",
        };
      } else if (input?.operation === "compare-alternatives") {
        assert.equal(o.write, false);
        assert.equal(o.checkpoint, undefined);
        out = {};
      } else {
        calls.push(o);
        out = await run(o, calls.length, { target, ref });
      }
      return { text: JSON.stringify(out) };
    },
  };
  const app = await runtime({
    dir,
    providers: { [agent]: provider },
    pick: async () => [target, ref],
    changed() {},
  });
  const { api } = app;
  t.after(async () => {
    await app.close();
    await rm(home, { recursive: true, force: true });
  });
  await api.preferences({
    ...api.snapshot().settings,
    agents: [agent],
    judgmentMode: mode,
    onlineResearch: false,
  });
  await api.probe();
  const project = await api.project({
    name: "合成项目",
    roots: await api.pick(),
  });
  const x = await api.item({
    action: "create",
    kind: "standard",
    topic: standard.topic,
    global: true,
    agents: [agent],
    text: markdown(standard),
  });
  await api.item({
    action: "confirm",
    id: x.id,
    rev: x.rev,
    digest: x.diskDigest,
  });
  const wait = async (phase, other) => {
    for (let i = 0; i < 400; i++) {
      const w = api.snapshot().works.find((r) => r.id === id);
      if (
        w.status === "paused" ||
        (w.status === "waiting" &&
          (w.phase === phase || (w.phase === other && !w.advice?.auto)))
      )
        return w;
      await delay(10);
    }
    assert.fail("timeout " + phase + " / " + api.snapshot().works[0].phase);
  };
  await api.draft({ id, projectId: project.id, text: goal });
  const d = { id, manual: agent };
  await api.submit({ ...d, digest: (await api.preview(d)).digest });
  const plan = await wait("confirm");
  await assert.rejects(
    api.confirm({ id, rev: plan.rev, targets: [dir] }),
    /授权/,
  );
  await api.confirm({ id, rev: plan.rev, targets: [target] });
  return { api, wait, calls, reviews, home, ref };
}
for (const agent of ["Codex", "Antigravity"])
  for (const draft of [false, true])
    for (const standard of [fixed, plain]) {
      test(
        agent +
          " / writable " +
          standard.topic +
          (draft ? " draft" : " question"),
        async (t) => {
          const isFixed = standard === fixed;
          const s = await job(t, agent, standard, async (o, n) => {
            if (n === 1 && !draft)
              return isFixed
                ? card.question
                : { status: "needs_input", question: plain.question };
            if (n === 2 && draft) return finished;
            const response = draft
              ? isFixed
                ? card.draft
                : { status: "completed", result: plain.draft }
              : finished;
            if (agent === "Antigravity")
              return { ...response, patches: [addition] };
            await writeFile(join(o.cwd, path), addition.content, {
              flag: "wx",
            });
            return response;
          });
          const w = await s.wait("accept");
          assert.equal(w.phase, "accept", w.warning);
          assert.equal(w.status, "waiting", w.warning);
          assert.equal(w.decisions.length, 1);
          const [decision] = w.decisions;
          assert.equal(decision.channel, "auto");
          assert.equal(!!decision.fromResult, draft);
          assert.equal(s.calls.length, 2);
          const [first, last] = s.calls;
          assert.equal(last.prompt, isFixed ? card.answer : decision.answer);
          if (!isFixed) assert.ok(last.prompt.endsWith(plain.answer));
          assert.equal(s.reviews.length, isFixed ? 0 : 1);
          for (const r of s.reviews) {
            assert.equal(r.write, false);
            assert.equal(r.folders, undefined);
            assert.notEqual(r.cwd, w.copy.cwd);
            assert.ok(!r.prompt.includes(addition.content));
          }
          if (agent === "Codex") {
            assert.equal(first.write, true);
            assert.deepEqual(first.folders, ["out"]);
            assert.equal(last.write, !draft);
            assert.deepEqual(last.folders, draft ? undefined : ["out"]);
          } else {
            assert.equal(first.write, false);
            assert.equal(last.write, false);
            assert.deepEqual(JSON.parse(first.prompt).materials.targets, [
              "out",
            ]);
            assert.equal(!!last.schema.properties.patches, !draft);
            if (!draft)
              assert.match(last.checkpoint.task, /"targets":\["out"\]/);
          }
          if (draft) {
            assert.equal(last.write, false);
            assert.notEqual(last.cwd, w.copy.cwd);
            assert.ok(!last.checkpoint.task.includes(addition.content));
          }
          assert.deepEqual(
            w.report.files.map((f) => f.path),
            [path],
          );
          assert.equal(
            await readFile(join(w.copy.cwd, path), "utf8"),
            addition.content,
          );
          const req = { id: w.id, rev: w.rev, digest: w.report.digest };
          await assert.rejects(s.api.deliver(req));
          await assert.rejects(
            s.api.accept({ ...req, digest: "changed", decision: "approve" }),
          );
          await s.api.accept({ ...req, decision: "approve" });
          await assert.rejects(readFile(join(s.home, path)), {
            code: "ENOENT",
          });
        },
      );
    }

for (const [label, out] of [
  [
    "outside target",
    { ...card.draft, patches: [{ ...addition, path: "ref/file.md" }] },
  ],
  [
    "stale hash",
    { ...card.draft, patches: [{ ...addition, before: "a".repeat(64) }] },
  ],
  ["pending", { ...card.question, patches: [addition] }],
  ["approval", { ...card.draft, kind: "approval", patches: [addition] }],
  ["malformed", { ...card.draft, patches: addition }],
])
  test("invalid patch blocks correction / " + label, async (t) => {
    const s = await job(t, "Antigravity", fixed, () => out);
    const w = await s.wait("reply");
    assert.equal(w.status, "paused");
    assert.equal(w.uncertain, true);
    assert.equal(s.calls.length, 1);
    assert.equal(w.decisions, undefined);
    await assert.rejects(readFile(join(w.copy.cwd, path)), { code: "ENOENT" });
    await assert.rejects(s.api.control({ id: w.id, action: "resume" }));
  });

test("a text correction cannot submit another batch", async (t) => {
  const s = await job(t, "Antigravity", fixed, (_, n) => ({
    ...card.draft,
    patches: [n === 1 ? addition : { ...addition, path: "out/extra.md" }],
  }));
  const w = await s.wait("accept");
  assert.equal(w.status, "paused");
  assert.equal(s.calls.length, 2);
  assert.equal(
    await readFile(join(w.copy.cwd, path), "utf8"),
    addition.content,
  );
  await assert.rejects(readFile(join(w.copy.cwd, "out/extra.md")), {
    code: "ENOENT",
  });
});

for (const [label, rule, out, mode = "auto"] of [
  [
    "read-only card",
    { ...fixed, rule: { ...fixed.rule, when: [["readOnly", "EQ", true]] } },
    card.question,
  ],
  [
    "read-only general",
    {
      ...plain,
      rule: { when: [["readOnly", "EQ", true]], unless: [], choose: "CSV" },
    },
    { status: "needs_input", question: plain.question },
  ],
  ["approval", fixed, { ...card.question, kind: "approval" }],
  [
    "unmarked permission request",
    plain,
    { status: "needs_input", question: "是否允许写入表格目录？" },
  ],
  ["opt-out", fixed, card.question, "suggest"],
  ["independent", fixed, card.question, "blind"],
])
  test("manual decision retained / " + label, async (t) => {
    const s = await job(t, "Codex", rule, () => out, { mode });
    const w = await s.wait("reply");
    assert.equal(w.status, "waiting");
    assert.equal(w.advice.mode, mode === "suggest" ? "suggest" : "ask");
    assert.equal(w.advice.auto, false);
    assert.equal(w.decisions, undefined);
    assert.equal(s.calls.length, 1);
    assert.equal(s.reviews.length, 0);
  });

test("a replaced writable copy cannot receive an automatic continuation", async (t) => {
  const s = await job(t, "Codex", fixed, async (o) => {
    const p = join(o.cwd, "out");
    await rename(p, p + "-old");
    await mkdir(p);
    return card.question;
  });
  const w = await s.wait("reply");
  assert.equal(w.status, "paused");
  assert.equal(w.uncertain, true);
  assert.equal(s.calls.length, 1);
  assert.equal(w.decisions, undefined);
});

const pagination = {
  topic: "catalog.page",
  text: "商品列表使用每页 25 行的分页。",
  question: "商品列表每页显示多少行？",
  answer: "25 行",
};
for (const [agent, sample] of [
  ["Codex", pagination],
  [
    "Antigravity",
    {
      topic: "import.batch",
      text: "订单导入每批处理 42 条。",
      question: "订单导入每批处理多少条？",
      answer: "42 条",
    },
  ],
])
  test(
    agent +
      " / exact quantity survives an unavailable reviewer without a second inference",
    async (t) => {
      const s = await job(
        t,
        agent,
        sample,
        async (o, n) => {
          if (n === 1)
            return {
              status: "needs_input",
              kind: "fact",
              question: sample.question,
              options: [],
            };
          if (agent === "Antigravity")
            return { ...finished, patches: [addition] };
          await writeFile(join(o.cwd, path), addition.content, { flag: "wx" });
          return finished;
        },
        {
          goal:
            "进行副本核对。先提问「" +
            sample.question +
            "」收到答复后更新副本。不要执行命令或联网。",
          reviewError: new Error("synthetic unavailable reviewer"),
        },
      );
      const w = await s.wait("accept", "reply");
      assert.equal(w.phase, "accept", w.advice?.reason);
      assert.equal(s.reviews.length, 0);
      assert.equal(w.decisions[0].channel, "auto");
      assert.equal(w.decisions[0].review.method, "exact");
      assert.equal(s.calls.length, 2);
      assert.equal(s.calls[1].prompt, sample.answer);
      assert.equal(
        await readFile(join(w.copy.cwd, path), "utf8"),
        addition.content,
      );
    },
  );

for (const [label, changes, goal, question] of [
  ["conditional", { text: "商品列表每页 25 行。促销商品除外。" }],
  ["negated", { text: "商品列表每页不要显示 25 行。" }],
  ["different unit", { text: "商品列表每页 25 列。" }],
  ["different subject", { text: "订单列表每页 25 行。" }],
  ["value is a decision", {}, undefined, { kind: "tradeoff" }],
  ["multiple values", { text: "商品列表每页 25 行或 50 行。" }],
  ["exception in owner goal", {}, "商品列表每页用 30 行，核对分页。"],
  [
    "options",
    {},
    undefined,
    { options: [{ title: "每页 20 行" }, { title: "每页 50 行" }] },
  ],
])
  test("exact quantity defers to contextual review / " + label, async (t) => {
    const s = await job(
      t,
      "Codex",
      { ...pagination, ...changes },
      () => ({
        status: "needs_input",
        kind: "fact",
        question: pagination.question,
        ...question,
      }),
      {
        goal: goal ?? "核对商品列表的分页。",
        reviewError: new Error("synthetic private details"),
      },
    );
    const w = await s.wait("reply");
    assert.equal(w.advice.mode, "ask");
    assert.equal(s.reviews.length, 1);
    assert.equal(s.calls.length, 1);
    assert.equal(w.question.matchIssue, "unavailable");
    assert.doesNotMatch(JSON.stringify(w), /synthetic private details/);
    assert.match(w.advice.reason, /未能完成标准审阅/);
  });

test("an exact answer respects suggestion mode and can never grant permission", async (t) => {
  for (const kind of ["fact", "approval"]) {
    const s = await job(
      t,
      "Codex",
      pagination,
      () => ({ status: "needs_input", kind, question: pagination.question }),
      {
        goal: "核对商品列表的分页。",
        mode: kind === "fact" ? "suggest" : "auto",
      },
    );
    const w = await s.wait("reply");
    assert.equal(s.reviews.length, 0);
    assert.equal(s.calls.length, 1);
    assert.equal(w.advice.auto, false);
    assert.equal(
      w.advice.text,
      kind === "fact" ? pagination.answer : undefined,
    );
  }
});
