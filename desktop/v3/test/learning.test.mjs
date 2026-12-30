import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { installLearning } from "../learning.mjs";

async function until(predicate) {
  for (let i = 0; i < 400; i++) {
    const value = predicate();
    if (value) return value;
    await wait(5);
  }
  assert.fail("timed out waiting for learning state");
}
const example = "以后项目报告先写结论，再列条件和例外。";
const item = (text, id = "i") => ({
  turnId: "t",
  item: { id, type: "userMessage", content: [{ type: "text", text }] },
});
async function fixture(t) {
  const dir = await mkdtemp(join(import.meta.dirname, ".learning-"));
  const records = new Map(),
    offers = [],
    calls = [],
    events = [],
    picked = [];
  let ctx;
  const fake = {
    dir,
    calls,
    records,
    events,
    offers,
    picked,
    busy: false,
    account: "example@example.invalid",
    items: [item(example)],
    archived: false,
    revision: "v1",
    requests: [],
    agentCalls: [],
    get ctx() {
      return ctx;
    },
    view: () => ctx.views[0](),
    jobs: () => ctx.views[0]().jobs,
    job: (id) => fake.jobs().find((j) => j.id === id),
    api: (d) => ctx.api.history(d),
    action: (j, action, extra) =>
      fake.api({
        id: j.id,
        rev: j.rev,
        candidateId: j.candidates[0]?.id,
        action,
        ...extra,
      }),
    async start(extra = {}) {
      const { account } = await fake.api({ action: "identify" });
      return fake.api({
        action: "authorize",
        sources: ["Codex"],
        account,
        ...extra,
      });
    },
    done: () =>
      until(
        () =>
          fake.jobs().length &&
          fake
            .jobs()
            .every((j) => !["running", "queued", "waiting"].includes(j.status)),
      ),
    async restart() {
      await ctx?.dispose[0]();
      ctx = {
        dir,
        api: {},
        views: [],
        dispose: [],
        busy: () => fake.busy,
        db: {
          get: (k) => records.get(k),
          all: (p) =>
            [...records.entries()]
              .filter(([k]) => k.startsWith(p))
              .map(([, v]) => v)
              .reverse(),
        },
        async save(k, v, rev = 0) {
          assert.equal(records.get(k)?.rev || 0, rev);
          const value = structuredClone({ ...v, rev: rev + 1 });
          records.set(k, value);
          events.push(value);
          return value;
        },
        pick: async (files) => {
          assert.equal(files, true);
          return picked;
        },
        offer: async (o) => offers.push(o),
        reason: async (req) => {
          fake.agentCalls.push(req);
          return fake.reason(req);
        },
        listHistoryAntigravity: async () => {
          calls.push("directory");
          return { rows: [], partial: "仅能列目录，归档未知", next: null };
        },
        openHistoryCodex: async () => ({
          close() {},
          async request(method, p) {
            calls.push(method);
            fake.requests.push({ method, p });
            switch (method) {
              case "account/read":
                return { account: { type: "chatgpt", email: fake.account } };
              case "thread/list":
                return {
                  data:
                    p.archived === fake.archived
                      ? [{ source: "cli", id: "thread" }]
                      : [],
                  nextCursor: null,
                };
              case "thread/turns/list":
                return {
                  itemsRevision: fake.revision,
                  nextCursor: null,
                  data: [
                    { status: "completed", id: "t", completedAt: 1700000000 },
                    {
                      status: "inProgress",
                      id: "pending",
                      completedAt: 1700000000,
                    },
                    { status: "completed", id: "new", completedAt: 4102444800 },
                  ],
                };
              case "thread/items/list":
                assert.equal(p.turnId, "t");
                return { data: fake.items, nextCursor: null };
              default:
                assert.fail("unexpected history request");
            }
          },
        }),
      };
      await installLearning(ctx);
    },
  };
  t.after(async () => {
    await ctx?.dispose[0]();
    await rm(dir, { recursive: true, force: true });
  });
  await fake.restart();
  return fake;
}

test("no permission, no reads; directory only never means zero archives", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.view(), { jobs: [], learning: false });
  assert.deepEqual(f.calls, []);
  await assert.rejects(f.api({ action: "authorize", sources: [] }));
  await assert.rejects(
    f.api({ action: "authorize", sources: ["Codex"], agent: "Codex" }),
  );
  await f.api({ action: "authorize", sources: ["Antigravity"] });
  await f.done();
  assert.deepEqual(f.calls, ["directory"]);
  assert.equal(f.jobs()[0].status, "partial");
  assert.match(f.jobs()[0].reason, /未知/);
});

test("only completed interactive messages, exact UTF-8 anchors, no template, secrets, assistant or temporary request", async (t) => {
  const f = await fixture(t);
  f.items.push(
    item("我喜欢中文，密码为 123456", "s"),
    item("这次请记住用英文", "x"),
    item("PAtrick 系统偏好：以后用中文", "y"),
    item("> 我喜欢中文", "z"),
    { turnId: "t", item: { type: "agentMessage", text: "已发布" } },
  );
  const { ids } = await f.start();
  await f.done();
  assert.deepEqual(
    f.requests
      .filter((r) => r.method === "thread/list")
      .map((r) => r.p.archived)
      .sort(),
    [false, true],
  );
  assert.equal(f.agentCalls.length, 0);
  assert.equal(f.job(ids[1]).read, 0);
  const j = f.job(ids[0]);
  assert.equal(j.status, "done");
  assert.deepEqual(
    j.candidates.map((c) => c.text),
    [example],
  );
  assert.equal(f.offers.length, 0);
  assert.ok(!JSON.stringify(f.events).includes(example));
  await assert.rejects(f.action(j, "accept"));
  await assert.rejects(
    f.action(j, "claim", { scope: "project", projectId: "missing" }),
  );
  f.records.set("project:p", { id: "p" });
  await f.action(j, "claim", { scope: "project", projectId: "p" });
  await assert.rejects(f.action(j, "accept"), /变化/);
  assert.equal(f.offers.length, 0);
  await f.action(f.job(j.id), "accept");
  assert.equal(f.offers[0].evidence.end, Buffer.byteLength(example));
  assert.equal(f.offers[0].projectId, "p");
  assert.equal(f.offers[0].kind, "memory");
  assert.equal(f.ctx.learningSourceActive(f.offers[0].id), true);
  assert.deepEqual(await readdir(join(f.dir, "learning-previews")), []);
  await f.action(f.job(j.id), "revoke");
  assert.equal(f.ctx.learningSourceActive(f.offers[0].id), false);
});
test("busy queue, CAS pause, restart, archive move, independent grant and final withdrawal", async (t) => {
  const f = await fixture(t);
  f.busy = true;
  const { ids } = await f.start();
  assert.equal(f.view().learning, false);
  assert.equal(f.job(ids[0]).status, "waiting");
  for (const id of ids) await f.action(f.job(id), "pause");
  f.busy = false;
  await f.restart();
  assert.ok(!f.calls.includes("thread/list"));
  for (const id of ids) await f.action(f.job(id), "resume");
  await f.done();
  await f.restart();
  assert.equal(f.job(ids[0]).candidates[0].text, example);
  f.archived = true;
  const again = await f.start();
  await f.done();
  assert.equal(f.job(again.ids[1]).duplicates, 1);
  assert.equal(f.jobs().flatMap((j) => j.candidates).length, 1);
  await f.action(f.job(ids[0]), "revoke");
  assert.equal(f.job(again.ids[1]).candidates[0].text, example);
  await f.action(f.job(again.ids[1]), "revoke");
  await f.start();
  await f.done();
  assert.equal(f.jobs().flatMap((j) => j.candidates).length, 0);
});
test("T29 legacy online learning withholds the whole refusal but still sends its independent neighbour", async (t) => {
  const f = await fixture(t);
  const safe = "说明文档要带图例";
  f.items = [
    item("以后按季度归档报告。此消息严禁用于学习。"),
    item(safe, "b"),
    item("这条消息我不同意上传。临时请人代班。", "c"),
  ];
  f.reason = () => "[]";
  await f.start({ agent: "Antigravity", allowOnline: true });
  await f.done();
  assert.equal(f.agentCalls.length, 1);
  assert.deepEqual(JSON.parse(f.agentCalls[0].prompt.split("\n").at(-1)), [
    safe,
  ]);
  assert.deepEqual(
    f.jobs().flatMap((j) => j.candidates),
    [],
  );
});

test("separate online consent, grouped strict quote validation, late revocation", async (t) => {
  const f = await fixture(t);
  const sentence = "写报告时我习惯于先列风险".replace("习惯于", "会");
  f.items = [item(sentence), item("说明文档要带图例", "b")];
  f.reason = () =>
    JSON.stringify([
      { index: 0, quote: sentence, kind: "fact" },
      { index: 1, quote: "编造", kind: "fact" },
    ]);
  const opts = { agent: "Antigravity", allowOnline: true };
  await f.start(opts);
  await f.done();
  assert.equal(f.agentCalls.length, 1);
  assert.deepEqual(
    f.jobs().flatMap((j) => j.candidates.map((c) => c.text)),
    [sentence],
  );
  const gate = Promise.withResolvers();
  f.reason = () => gate.promise;
  const { ids } = await f.start(opts);
  await until(() => f.agentCalls.length === 2);
  assert.equal(f.view().learning, true);
  await f.action(f.job(ids[0]), "revoke");
  assert.equal(f.agentCalls[1].signal.aborted, true);
  gate.resolve(
    JSON.stringify([{ index: 1, quote: "说明文档要带图例", kind: "fact" }]),
  );
  await f.done();
  assert.equal(f.job(ids[0]).status, "revoked");
  assert.equal(f.jobs().flatMap((j) => j.candidates).length, 1);
});
test("account changed before read and unknown revision are never reported complete", async (t) => {
  const f = await fixture(t);
  const { ids } = await f.start();
  f.account = "other@example.invalid";
  await f.done();
  assert.equal(f.job(ids[0]).status, "failed");
  assert.ok(!f.calls.includes("thread/list"));
  f.revision = null;
  const again = await f.start();
  await f.done();
  assert.equal(f.job(again.ids[0]).status, "failed");
  assert.ok(!f.calls.includes("thread/items/list"));
});
test("manual picker, symlink rejection, changed snapshot, authorship and owner restatement", async (t) => {
  const f = await fixture(t);
  const file = join(f.dir, "export.json"),
    link = join(f.dir, "alias.json");
  await writeFile(
    file,
    JSON.stringify({
      messages: [
        { role: "user", text: example },
        { role: "assistant", text: "我喜欢中文。" },
      ],
    }),
  );
  await symlink(file, link);
  f.picked.push(link);
  const start = () =>
    f.api({ action: "authorize", sources: ["Manual"], paths: ["untrusted"] });
  await assert.rejects(start());
  f.picked[0] = file;
  await start();
  await f.done();
  const j = f.jobs()[0];
  assert.equal(j.candidates.length, 1);
  assert.equal(j.candidates[0].unverified, true);
  assert.ok(!JSON.stringify(j).includes(f.dir));
  await f.action(j, "claim", { scope: "global" });
  await assert.rejects(f.action(f.job(j.id), "accept"), /重新陈述/);
  await f.action(f.job(j.id), "accept", {
    restate: true,
    text: "我希望报告先写结论。",
  });
  assert.equal(f.offers[0].source, "本人重新陈述");
  f.busy = true;
  const { ids } = await start();
  await writeFile(file, "[]");
  f.busy = false;
  await f.done();
  assert.equal(f.job(ids[0]).status, "partial");
  assert.equal(f.agentCalls.length, 0);
});
test("current evidence remains scoped; two independent choices can propose a suggestion with cases", async (t) => {
  const f = await fixture(t);
  const learn = (id, source, kind, text, projectId = "p") =>
    f.ctx.learn({ id, source, kind, text, projectId });
  await learn("a", "w1", "owner", "你好！");
  await learn("b", "w1", "owner", "仅本次使用英文");
  assert.equal(f.jobs().length, 0);
  await learn("c", "w1", "owner", example);
  await learn("c", "w1", "owner", example);
  assert.equal(f.jobs().length, 1);
  await learn("d", "w1", "decision", "选择本地索引");
  await learn("e", "w1", "receipt", "验收失败，已回滚");
  await learn("f", "w2", "decision", "选择本地索引", "different");
  assert.equal(f.jobs()[0].candidates[0].kind, "case");
  await learn("g", "w3", "decision", "选择本地索引");
  const j = f.jobs()[0];
  assert.equal(j.candidates[0].kind, "standard");
  await f.action(j, "accept");
  assert.equal(f.offers[0].suggestionOnly, true);
  assert.deepEqual(f.offers[0].cases[0].receiptIds, ["e"]);
  assert.equal(f.offers[0].cases[1].outcome, "未知");
  assert.equal(f.agentCalls.length, 0);
});
test("expired preview cannot be approved from stale UI, changed revision cannot refresh", async (t) => {
  const f = await fixture(t);
  const { ids } = await f.start();
  await f.done();
  let j = f.job(ids[0]);
  await f.action(j, "claim", { scope: "global" });
  f.records.get("learning:" + j.id).candidates[0].expires = Date.now() - 1;
  await f.restart();
  j = f.job(j.id);
  assert.equal(j.candidates[0].text, undefined);
  assert.deepEqual(await readdir(join(f.dir, "learning-previews")), []);
  await assert.rejects(f.action(j, "accept", { text: example }), /重新陈述/);
  f.revision = "v2";
  await assert.rejects(f.action(j, "refresh"), /复核/);
  await f.action(j, "accept", { restate: true, text: "以后首段概括主要结论" });
  assert.equal(f.offers[0].evidence, undefined);
});
test("cancel retains processed evidence and does not resume on restart", async (t) => {
  const f = await fixture(t);
  f.busy = true;
  const { ids } = await f.start();
  for (const id of ids) await f.action(f.job(id), "cancel");
  f.busy = false;
  await f.restart();
  assert.ok(!f.calls.includes("thread/list"));
  await assert.rejects(f.action(f.job(ids[0]), "resume"));
  assert.equal(f.view().learning, false);
});
test("React automatic JSX renders each pane without invoking host actions", async () => {
  const { build } = await import("esbuild");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createRequire } = await import("node:module");
  const mod = { exports: {} };
  const output = await build({
    entryPoints: [join(import.meta.dirname, "../Learning.jsx")],
    bundle: true,
    write: false,
    platform: "node",
    external: ["react", "react/jsx-runtime"],
    jsx: "automatic",
    loader: { ".css": "empty" },
    format: "cjs",
  });
  Function(
    "module",
    "require",
    output.outputFiles[0].text,
  )(mod, createRequire(import.meta.url));
  for (const [mode, expect] of [
    ["welcome", "跳过，直接开工"],
    ["jobs", "学习任务"],
    ["history", "导入文件与旧版来源"],
  ]) {
    const html = renderToStaticMarkup(
      createElement(mod.exports.default, {
        mode,
        state: { jobs: [] },
        call: assert.fail,
        close: assert.fail,
      }),
    );
    assert.ok(html.includes(expect));
  }
});

test("restart resumes a committed page without replaying it", async (t) => {
  const f = await fixture(t);
  const file = join(f.dir, "pages.json");
  const rows = Array.from({ length: 25 }, (_, i) => ({
    role: "user",
    id: "msg-" + i,
    text: "以后请使用第" + i + "种格式",
  }));
  await writeFile(file, JSON.stringify(rows));
  f.picked.push(file);
  const save = f.ctx.save;
  f.ctx.save = async (...args) => {
    const row = await save(...args);
    if (row.pages === 1) f.busy = true;
    return row;
  };
  const { ids } = await f.api({ action: "authorize", sources: ["Manual"] });
  await until(() => f.job(ids[0]).status === "waiting");
  assert.equal(f.job(ids[0]).read, 24);
  await f.restart();
  f.busy = false;
  await f.done();
  const j = f.job(ids[0]);
  assert.equal(j.read, 25);
  assert.equal(j.duplicates, 0);
  assert.equal(j.candidates.length, 25);
});

test("T29 old pending legacy jobs cannot resume, retry, extend or start on reboot", async (t) => {
  const f = await fixture(t);
  f.busy = true;
  const { ids } = await f.start({ agent: "Codex", allowOnline: true });
  for (const id of ids) {
    const j = f.records.get("learning:" + id);
    assert.equal(j.promptVersion, "episode-3.3.14");
    delete j.promptVersion;
  }
  const count = f.requests.length;
  f.busy = false;
  const patches = [
    { status: "queued" },
    { status: "paused", promptVersion: "episode-3.3.13" },
    {
      status: "done",
      inbox: [{}],
      promptVersion: "episode-3.3.14",
      contractVersion: "episode-3.3.13",
    },
    { status: "partial", inbox: [{}], promptVersion: "episode-3.3.15" },
    { status: "paused", budgetPaused: true, inbox: [{}] },
  ];
  for (const patch of patches) {
    const j = f.records.get("learning:" + ids[0]);
    Object.assign(
      j,
      { inbox: [], promptVersion: undefined, contractVersion: undefined },
      patch,
    );
    await f.restart();
    await f.done();
    assert.equal(f.job(j.id).status, "renew");
    for (const a of ["resume", "retry", "extend"])
      await assert.rejects(f.action(f.job(j.id), a), /学习规则已更新/);
    assert.equal(f.requests.length, count);
    assert.equal(f.agentCalls.length, 0);
  }
  for (const id of ids) {
    await f.action(f.job(id), "revoke");
    assert.equal(f.job(id).status, "revoked");
  }
});
