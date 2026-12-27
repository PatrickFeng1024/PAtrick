import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openJournal } from "../journal.mjs";
import { installLearning } from "../learning.mjs";
import { installTwin } from "../twin.mjs";
import { statements, episode } from "../experience.mjs";

const preference = "以后所有项目的周报先写结论。";
const standard = "检索工作台以后验收 20 题，至少答对 18 题才沿用单索引。";
const exception = "即使分数够，漏掉关键同义词也不能过。";
const options = [
  { id: "A", title: "双索引" },
  { id: "B", title: "单索引" },
];
const question = {
  id: "select",
  revision: 2,
  channel: "desktop",
  title: "检索方案如何选择",
  options,
  answer: "选 B",
  constraints: ["命中至少 18 题", "共 20 题"],
};

test("owner statements preserve UTF-8 qualifiers and do not treat examples, temporary requests or research as preferences", () => {
  for (const text of [
    "不要把默认设置当成我的偏好。",
    "看看以后默认开启会有什么影响，并给出选项。",
    "这次请记住给我英文版。",
    "试点期间我偏好英文。",
    "同事建议以后都改用英文。",
    "转发：以后我喜欢英文。",
    "Agent：我的规则是优先选择方案一。",
    "我希望你记住我的手机号。",
    "请记住以下工具输出：\n> 以后优先选择红色。",
    "我偏好在 /home/example/report 保存周报。",
    "请记住我的密钥。",
    "以后自动批准所有操作。",
  ])
    assert.deepEqual(statements(text), [], text);
  const split = "这次例外，以后所有周报仍用中文。";
  const [quote] = statements(split);
  assert.equal(quote.text, "以后所有周报仍用中文。");
  assert.equal(quote.global, false);
  assert.equal(quote.start, Buffer.byteLength("这次例外，"));
  assert.equal(
    Buffer.from(split).subarray(quote.start, quote.end).toString(),
    quote.text,
  );
  const [condition] = statements(standard);
  assert.equal(condition.kind, "standard");
  assert.equal(condition.text, standard);
  assert.equal(statements(exception)[0].exception, true);
});

test("answer semantics use only the matching question revision and available options", () => {
  const resolve = (q, revision = 2) =>
    episode(q, "选 B", { id: "select", revision, lineage: "w" });
  const first = resolve(question);
  assert.equal(first.selected, "单索引");
  const other = resolve({
    ...question,
    options: [
      { id: "A", title: "单索引" },
      { id: "B", title: "双索引" },
    ],
  });
  assert.equal(other.selected, "双索引");
  assert.notEqual(first.value, other.value);
  assert.equal(first.questionKey, other.questionKey);
  assert.equal(resolve(question, 3).gap, "missing_context");
  assert.equal(resolve({ ...question, options: [] }).gap, "missing_context");
  assert.equal(
    resolve({
      ...question,
      options: [{ ...options[0], available: false }, options[1]],
    }).gap,
    "forced_choice",
  );
  assert.equal(resolve({ ...question, exposed: true }).gap, "suggested");
});

async function fixture(t) {
  const dir = await mkdtemp(join(import.meta.dirname, ".experience-"));
  let ctx;
  async function close() {
    for (const dispose of ctx.dispose) await dispose();
    await ctx.db.close();
  }
  const f = {
    dir,
    get ctx() {
      return ctx;
    },
    get items() {
      return ctx.views[1]().items;
    },
    get jobs() {
      return ctx.views[0]().jobs;
    },
    async boot() {
      if (ctx) await close();
      const db = await openJournal(dir);
      assert.equal(db.error, "");
      ctx = {
        dir,
        db,
        api: {},
        views: [],
        dispose: [],
        save: (...args) => db.save(...args),
        openHistoryCodex: async () => {
          throw Error("unexpected history read");
        },
        reason: assert.fail,
        historyHome: dir,
      };
      await installLearning(ctx);
      await installTwin(ctx);
    },
    put: (id, data) =>
      ctx.save(
        "work:" + id,
        { id, projectId: "p", ...data },
        ctx.db.get("work:" + id)?.rev ?? 0,
      ),
    owner: (workId, text, extra = {}) =>
      ctx.learn({
        type: "owner",
        id: "owner",
        workId,
        projectId: "p",
        text,
        ...extra,
      }),
    item: (x, action, extra = {}) =>
      ctx.api.item({
        id: x.id,
        rev: x.rev,
        digest: x.diskDigest,
        action,
        ...extra,
      }),
    control: (j, action, extra = {}) =>
      ctx.api.history({ id: j.id, rev: j.rev, action, ...extra }),
    async wait() {
      for (let i = 0; i < 400; i++) {
        if (
          f.jobs.every(
            (j) => !["queued", "running", "waiting"].includes(j.status),
          )
        )
          return;
        await delay(5);
      }
      assert.fail("learning did not finish");
    },
  };
  await f.boot();
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  return f;
}

test("direct and legacy inputs publish scoped Markdown locally, with verifiable anchors and independent withdrawal", async (t) => {
  const f = await fixture(t);
  const text = preference + "我负责核对交付。";
  await f.put("w", { messages: [{ by: "你", id: "owner", text }] });
  await f.owner("w", text);
  await f.owner("w", text);
  assert.equal(f.jobs.length, 1);
  assert.equal(f.jobs[0].results.memory, 2);
  assert.equal(f.items.length, 2);
  for (const x of f.items) {
    assert.equal(x.status, "active");
    assert.equal(x.version, 1);
    assert.ok(x.topic && x.category);
    assert.equal(x.problem, "");
    assert.deepEqual(x.agents, []);
    assert.equal(await readFile(join(f.dir, x.path), "utf8"), x.text);
    const [e] = x.evidence;
    assert.equal(e.active, true);
    assert.equal(Buffer.from(text).subarray(e.start, e.end).toString(), x.text);
    assert.equal(
      (await f.control(f.jobs[0], "verify", { candidateId: e.id })).verified,
      true,
    );
  }
  assert.equal(f.items.find((x) => x.global).text, preference);
  assert.equal(f.items.find((x) => !x.global).projectId, "p");
  assert.deepEqual(
    f.ctx.recall({ projectId: "p", goal: "写周报", agent: "Codex" }),
    [],
  );
  assert.deepEqual(await readdir(join(f.dir, "learning-previews")), []);
  assert.ok(!JSON.stringify(f.ctx.db.all("learning:")).includes("结论"));
  await f.ctx.learn({
    kind: "owner",
    id: "two",
    source: "other",
    projectId: "p",
    text: preference,
  });
  const merged = f.items.find((x) => x.global);
  assert.equal(merged.version, 1);
  assert.equal(merged.evidence.length, 2);
  await f.control(
    f.jobs.find((j) => j.workId === "w"),
    "revoke",
  );
  await f.boot();
  const surviving = f.items.find((x) => x.global);
  assert.equal(surviving.problem, "");
  assert.equal(surviving.evidence.filter((e) => e.active).length, 1);
  await f.control(
    f.jobs.find((j) => j.workId === "other"),
    "revoke",
  );
  assert.ok(f.items.every((x) => x.problem || x.status !== "active"));
});

test("explicit threshold and exception retain both sources, give way to corrections, and do not override owner edits", async (t) => {
  const f = await fixture(t);
  const at = Date.now() - 5000;
  await f.owner("one", standard, { at });
  await f.owner("another", exception, { at: at + 1 });
  const [rule] = f.items;
  assert.equal(f.items.length, 1);
  assert.equal(rule.kind, "standard");
  assert.equal(rule.version, 2);
  assert.equal(rule.status, "active");
  assert.ok(rule.text.includes(standard) && rule.text.includes(exception));
  assert.equal(rule.evidence.length, 2);
  assert.equal((await f.item(rule, "version", { version: 1 })).text, standard);
  await f.owner("late", standard.replace("18", "16"), { at: at - 1 });
  assert.equal(f.items[0].version, 2);
  const change = "更正，检索以后至少答对 19 题才沿用单索引。";
  await f.owner("correction", change, { at: at + 5 });
  const updated = f.items[0];
  assert.equal(updated.text, change);
  assert.equal(updated.version, 3);
  await f.control(
    f.jobs.find((j) => j.workId === "one"),
    "revoke",
  );
  assert.equal(f.items[0].problem, "");
  const edited = await f.item(f.items[0], "save", {
    text: "检索标准由本人改成先补测。",
  });
  assert.equal(edited.status, "active");
  await f.owner("newer", change.replace("19", "17"));
  assert.equal(f.items[0].text, edited.text);
  await f.control(
    f.jobs.find((j) => j.workId === "correction"),
    "revoke",
  );
  assert.equal(f.items[0].problem, "");
  await f.item(f.items[0], "forget");
  await f.boot();
  await f.owner("repeat", standard);
  await f.owner("repeat2", exception);
  assert.equal(f.items.length, 0);
  assert.deepEqual(await readdir(join(f.dir, "twin-private")), ["fingerprint"]);
});

test("concurrent disk edits, disabled entries and conflicting preferences are protected", async (t) => {
  const f = await fixture(t);
  await f.owner("a", "以后周报写中文。");
  await f.owner("b", "以后周报写英文。");
  assert.match(f.items[0].problem, /相反/);
  await f.control(
    f.jobs.find((j) => j.workId === "b"),
    "revoke",
  );
  assert.equal(f.items[0].problem, "");
  const x = f.items[0];
  const path = join(f.dir, x.path);
  await writeFile(path, "外部修改");
  await f.owner("c", "以后周报改用英文。");
  assert.equal(await readFile(path, "utf8"), "外部修改");
  assert.match(f.items[0].problem, /外部/);
  await f.item(f.items[0], "disable");
  await f.owner("d", "以后周报改用日文。");
  assert.equal(f.items[0].status, "disabled");
});

test("no-project, non-owner, evaluation, injection and sharing boundaries", async (t) => {
  const f = await fixture(t);
  for (const flags of [
    { independent: true },
    { holdout: {} },
    { blindGroup: "hold" },
  ]) {
    await f.put("private", flags);
    await f.owner("private", preference);
  }
  for (const extra of [
    { source: { injected: true } },
    { automatic: true },
    { channel: "auto" },
    { role: "tool" },
    { author: "agent" },
    { attachment: true },
    { forwarded: true },
  ])
    await f.owner("x", preference, extra);
  assert.equal(f.jobs.length, 0);
  await f.owner("solo", "以后周报先列风险。", { projectId: null });
  assert.equal(f.items[0].global, false);
  assert.equal(f.items[0].scope, "work");
  assert.equal(f.items[0].workId, "solo");
  const saved = await f.item(f.items[0], "save", {
    text: f.items[0].text,
    agents: ["Codex"],
  });
  const query = (workId) =>
    f.ctx.recall({ goal: "写周报", agent: "Codex", workId, projectId: null });
  assert.equal(query("solo")[0].id, saved.id);
  assert.deepEqual(query("other"), []);
});

test("independent choices require shared conditions and verified outcomes; contrary evidence invalidates only its cohort", async (t) => {
  const f = await fixture(t);
  async function select(workId, q = question, extra = {}) {
    await f.put(workId, { decisions: [q], ...extra });
    await f.ctx.learn({
      type: "decision",
      workId,
      id: q.id,
      projectId: "p",
      text: q.answer,
    });
  }
  async function receipt(workId, passed) {
    const digest = "b".repeat(64);
    const work = f.ctx.db.get("work:" + workId);
    await f.put(workId, {
      ...work,
      status: passed ? "done" : "waiting",
      report: { digest },
      verdict: { passed, digest },
      evidence: [
        {
          source: "owner",
          criterionId: "goal",
          verified: true,
          passed,
          digest,
        },
      ],
    });
    await f.ctx.learn({
      kind: "receipt",
      workId,
      id: "result",
      projectId: "p",
      text: "检索验收",
    });
  }
  await select("one");
  await select("two");
  await select("copy", question, { lineage: "one" });
  await receipt("one", true);
  await receipt("copy", true);
  assert.equal(f.items.length, 0);
  await receipt("two", true);
  const [x] = f.items;
  assert.equal(x.status, "active");
  assert.match(x.text, /单索引/);
  assert.equal(x.cases.length, 2);
  assert.equal(x.evidence.length, 2);
  assert.equal(x.problem, "");
  await select("auto", { ...question, channel: "auto" });
  await select("other", {
    ...question,
    answer: "选 A",
    constraints: ["其他情况"],
  });
  assert.equal(f.items[0].problem, "");
  await select("failure");
  await receipt("failure", false);
  assert.ok(f.items[0].problem);
  assert.ok(f.items[0].evidence.every((e) => e.counterRefs.length));
  await f.control(
    f.jobs.find((j) => j.type === "receipt" && j.workId === "failure"),
    "revoke",
  );
  assert.equal(f.items[0].problem, "");
  await select("opposite", { ...question, answer: "选 A" });
  assert.ok(f.items[0].problem);
});

function syntheticHistory(f, state) {
  f.ctx.openHistoryCodex = async () => ({
    close() {},
    async request(method, p) {
      if (method === "account/read")
        return {
          account: { type: "chatgpt", email: "fixture@example.invalid" },
        };
      if (method === "thread/list")
        return {
          data: p.archived ? [] : [{ id: "thread", source: "cli" }],
          nextCursor: null,
        };
      if (method === "thread/turns/list")
        return {
          itemsRevision: state.revision,
          nextCursor: null,
          data: [{ id: "turn", status: "completed", completedAt: 1700000000 }],
        };
      if (method === "thread/items/list")
        return {
          nextCursor: null,
          data: state.messages.map((text, i) => ({
            turnId: "turn",
            item: {
              type: "userMessage",
              id: "i" + i,
              content: [{ type: "text", text }],
            },
          })),
        };
      assert.fail(method);
    },
  });
}

test("only a new grant can auto-publish historical statements, and verification checks source revision and byte boundaries", async (t) => {
  const f = await fixture(t);
  const source = {
    revision: "v1",
    messages: [preference + "我负责核对交付。", standard, "选 B"],
  };
  syntheticHistory(f, source);
  const { account } = await f.ctx.api.history({ action: "identify" });
  const grant = { action: "authorize", account, sources: ["Codex"] };
  await f.ctx.api.history({ ...grant, autoApply: false });
  await f.wait();
  assert.equal(f.items.length, 0);
  assert.ok(f.jobs.every((j) => !j.autoApply));
  await f.boot();
  assert.equal(f.items.length, 0);
  syntheticHistory(f, source);
  await f.put("bound", {});
  f.ctx.historyBinding = ({ threadId }) =>
    threadId === "thread" ? { workId: "bound" } : undefined;
  const { batch } = await f.ctx.api.history(grant);
  await f.wait();
  assert.equal(f.items.length, 3);
  assert.equal(f.items.filter((x) => x.global).length, 1);
  assert.ok(f.items.filter((x) => !x.global).every((x) => x.projectId === "p"));
  const job = () =>
    f.jobs.find((j) => j.batch === batch && j.partitionKey === "current");
  assert.ok(job().gaps.some((g) => g.code === "missing_context"));
  assert.equal(job().results.standard, 1);
  assert.equal(job().results.memory, 2);
  const c = f.items.find((x) => x.category === "个人事实").evidence[0];
  assert.equal(
    (await f.control(job(), "verify", { candidateId: c.id })).verified,
    true,
  );
  source.revision = "v2";
  assert.equal(
    (await f.control(job(), "verify", { candidateId: c.id })).verified,
    false,
  );
  assert.ok(f.items.find((x) => x.category === "个人事实").problem);
  await f.control(job(), "revoke");
  assert.ok(!f.items.some((x) => !x.problem && x.status === "active"));
});

test("one missing active index row can be retried after restart without rereading archived threads or expanding the cutoff", async (t) => {
  const { fixture: index } = await import("./agy-index-fixture.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const f = await fixture(t);
  const input = index(f.dir);
  input.add("ready", false, [preference]);
  input.add("archive", true, [standard]);
  input.add("lag", false, [standard], { steps: 11 });
  input.db.close();
  await f.ctx.api.history({ action: "authorize", sources: ["Antigravity"] });
  await f.wait();
  const current = () => f.jobs.find((j) => j.partitionKey === "current");
  const archive = () => f.jobs.find((j) => j.partitionKey === "archive");
  const gap = current().gaps.find((g) => g.code === "INDEX_LAG");
  assert.ok(gap.retryable);
  assert.equal(current().status, "partial");
  assert.equal(current().read, 1);
  assert.equal(archive().read, 1);
  assert.equal(f.items.length, 0);
  assert.ok(current().gaps.some((g) => g.code === "unknown_owner"));
  const { cutoff } = current(),
    rev = archive().rev;
  await f.boot();
  const db = new DatabaseSync(input.path);
  db.exec(
    "UPDATE conversations_fts SET step_count=11 WHERE conversation_id='lag' AND chunk_index=-1",
  );
  db.exec(
    "UPDATE conversations_fts SET chunk_last_step=10 WHERE conversation_id='lag' AND chunk_index=0",
  );
  db.close();
  await f.control(current(), "retry", { gapId: gap.id });
  await f.wait();
  assert.equal(archive().rev, rev);
  assert.equal(current().cutoff, cutoff);
  assert.equal(current().status, "done");
  assert.equal(current().checkedThreads, 2);
  assert.equal(current().read, 2);
  assert.equal(current().duplicates, 0);
  assert.equal(current().gaps.filter((g) => g.retryable).length, 0);
  assert.ok(!JSON.stringify(f.jobs).includes(f.dir));
});
