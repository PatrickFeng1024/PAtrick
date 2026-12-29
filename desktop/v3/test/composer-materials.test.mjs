import test from "node:test";
import assert from "node:assert/strict";
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { pickAttachments, saveWithAttachments } from "../attachments.mjs";
import { standards } from "./fixtures/standards-any.mjs";

const goal = "我偏好合成周报先列结论。";
const material = "以后默认采用附件的格式，先列附录。";
const done = { status: "completed", result: "合成结果" };
const question = {
  status: "needs_input",
  kind: "fact",
  question: "本次报告使用哪种语言？",
};
const plan = { steps: [{ agent: "Codex", task: "整理", model: "step" }] };
const reply = (w) => ({
  id: w.id,
  questionId: w.question.id,
  revision: w.question.revision,
  generation: w.generation,
});

async function setup(t, mode = "suggest") {
  const home = await mkdtemp(join(await realpath(tmpdir()), "composer-"));
  const dir = join(home, "data"),
    project = join(home, "project");
  await mkdir(dir);
  await mkdir(project);
  const calls = [],
    outputs = [];
  const status = {
    Codex: {
      available: true,
      account: "one",
      models: ["base", "plan", "step"],
      model: "base",
    },
    Antigravity: { available: true, models: ["other"], model: "other" },
  };
  let picks = [];
  const providers = Object.fromEntries(
    Object.keys(status).map((agent) => [
      agent,
      {
        probe: async () => structuredClone(status[agent]),
        async run(o) {
          calls.push({ agent, ...o });
          const next = outputs.shift();
          const result = typeof next === "function" ? next(o) : next;
          assert.ok(result, "unexpected provider call");
          return {
            text: JSON.stringify(result),
            ...(!result.steps && { model: o.model }),
          };
        },
      },
    ]),
  );
  const app = await runtime({
    dir,
    changed() {},
    providers,
    pick: async (files) => (files ? picks : [project]),
  });
  t.after(async () => {
    await app.close();
    await rm(home, { recursive: true, force: true });
  });
  const { api } = app;
  await api.preferences({
    ...api.snapshot().settings,
    agents: Object.keys(status),
    onlineResearch: false,
    judgmentMode: mode,
  });
  await api.probe();
  const file = async (name, text = material) => {
    const path = join(home, name);
    await writeFile(path, text);
    return path;
  };
  const select = (...paths) => {
    picks = paths;
    return api.attachments();
  };
  async function wait(id, phase) {
    for (let n = 0; n < 400; n++) {
      const state = api.snapshot();
      const w = state.works.find((x) => x.id === id);
      assert.notEqual(w.status, "paused", w.warning);
      if (w.status === "waiting" && w.phase === phase && !state.learning)
        return w;
      await sleep(10);
    }
    assert.fail("Timeout waiting for " + id + " / " + phase);
  }
  const submit = async (d) => {
    const { digest } = await api.preview(d);
    await api.submit({ ...d, digest });
    return wait(d.id, "confirm");
  };
  return {
    api,
    home,
    project,
    calls,
    status,
    outputs,
    file,
    select,
    wait,
    submit,
  };
}

test("picker freezes exact UTF-8 text without paths or draft writes, with count and byte limits across selections", async (t) => {
  const { api, select, file, home } = await setup(t);
  const seq = api.snapshot().seq;
  const prefix = "\ufeff中\r\n\t";
  const body = prefix + "a".repeat(32768 - Buffer.byteLength(prefix) - 3);
  const a = await file("稿件.md", body);
  const rest = await Promise.all(
    ["a.txt", "b.csv", "c.json"].map((name) => file(name, "1")),
  );
  assert.deepEqual(await api.attachments({ paths: [a] }), []);
  const all = await select(a, ...rest);
  assert.equal(all.length, 4);
  assert.deepEqual(all[0], { name: "稿件.md", text: body });
  assert.ok(!JSON.stringify(all).includes(home));
  assert.equal(api.snapshot().seq, seq);
  await assert.rejects(select(a, ...rest, a), /4/);
  const over = await file("over.txt", "一二");
  await assert.rejects(select(a, over), /32 KiB/);
  await assert.rejects(
    select(await file("large.txt", "x".repeat(32769))),
    /32 KiB/,
  );
  await api.draft({ id: "limits", text: goal });
  const preview = (attachments) => api.preview({ id: "limits", attachments });
  const more = await select(over);
  await assert.rejects(preview([...all, ...more]), /4/);
  await assert.rejects(preview([all[0], ...more]), /32 KiB/);
  for (const invalid of [
    null,
    {},
    [null],
    [all[0], all[0]],
    [{ ...all[0], path: a }],
    [{ ...all[0], name: "../rename.txt" }],
    [{ ...all[0], text: "edited" }],
  ])
    await assert.rejects(preview(invalid));
  assert.deepEqual((await preview(all)).attachments, all);
  assert.ok(!JSON.stringify(api.snapshot()).includes(body));
});

test("a failed first-answer write releases the selection for an explicit retry", async (t) => {
  const { file } = await setup(t);
  const path = await file("retry.txt");
  const ctx = { pick: async () => [path] };
  const files = await pickAttachments(ctx);
  await assert.rejects(
    saveWithAttachments(ctx, files, async () => {
      throw Error("stale question");
    }),
    /stale question/,
  );
  assert.equal(
    await saveWithAttachments(ctx, files, async () => "sent"),
    "sent",
  );
  await assert.rejects(
    saveWithAttachments(ctx, files, assert.fail),
    /重新选择/,
  );
});

test("unreadable, sensitive, non-text and linked files fail as a whole without exposing picker paths", async (t) => {
  const { api, select, file, home, project } = await setup(t);
  const ok = await file("plain.txt");
  const soft = join(home, "alias.txt"),
    hard = join(home, "copy.txt"),
    parent = join(home, "linked");
  await symlink(ok, soft);
  await symlink(project, parent);
  await file("project/sample.txt");
  await link(await file("source.txt"), hard);
  const paths = [
    project,
    join(home, "missing.txt"),
    soft,
    hard,
    join(parent, "sample.txt"),
    await file(".env"),
    await file("id_rsa"),
    await file("credentials.json"),
    await file("auth.json"),
    await file("note.pem"),
    await file("scan.png"),
    await file("data.txt", Buffer.from([0xc3, 0x28])),
    await file("null.md", "a\0b"),
    await file("private-key.txt"),
    await file("sample.txt", "api_key=synthetic"),
    await file("path.txt", ok),
    await file("bad\nname.txt"),
  ];
  for (const path of paths)
    await assert.rejects(
      select(ok, path),
      (e) => !e.message.includes(home) && /附件|敏感/.test(e.message),
    );
  await api.draft({ id: "rejected", text: goal });
  await assert.rejects(
    api.preview({
      id: "rejected",
      attachments: [{ name: "plain.txt", text: material }],
    }),
    /重新选择/,
  );
});

test("first digest binds owner, chosen model, account, scope and materials, execution follows the delegated step", async (t) => {
  const { api, file, select, project, status, calls, outputs, wait } =
    await setup(t);
  const id = "primary";
  await api.draft({
    id,
    text: goal,
    roots: await api.pick({ scope: "draft:" + id }),
  });
  const path = await file("reference.md");
  const attachments = await select(path, await file("info.csv", "x,y"));
  await writeFile(path, "changed after picking");
  const d = {
    id,
    manual: "Codex",
    model: "plan",
    permission: "readOnly",
    attachments,
  };
  const v = await api.preview(d);
  assert.equal(v.model, "plan");
  assert.equal(v.permission, "readOnly");
  assert.deepEqual(JSON.parse(v.text).attachments, attachments);
  assert.equal(JSON.parse(v.text).ownerText, goal);
  assert.ok(!v.text.includes(path));
  assert.equal(api.snapshot().works[0].messages.length, 0);
  assert.deepEqual(api.snapshot().jobs, []);
  const send = (extra) => api.submit({ ...d, digest: v.digest, ...extra });
  for (const extra of [
    { manual: "auto" },
    { manual: "Antigravity" },
    { model: "other" },
    { model: "invented" },
    { model: 1 },
    { permission: "write" },
  ])
    await assert.rejects(api.preview({ ...d, ...extra }), /模型|权限/);
  for (const extra of [
    { model: "base" },
    { permission: "confirm" },
    { attachments: [] },
    { attachments: attachments.toReversed() },
  ])
    await assert.rejects(send(extra), /重新预览/);
  status.Codex.account = "two";
  await api.probe();
  await assert.rejects(send({}), /重新预览/);
  status.Codex.account = "one";
  status.Codex.models.pop();
  await api.probe();
  await assert.rejects(send({}), /重新预览/);
  status.Codex.models = ["base", "step"];
  await api.probe();
  await assert.rejects(send({}), /模型/);
  assert.equal(calls.length, 0);
  status.Codex.models = ["base", "plan", "step"];
  await api.probe();
  outputs.push(plan, question);
  await send({});
  const w = await wait(id, "confirm");
  assert.equal(w.permission, "readOnly");
  assert.equal(w.requested, "plan");
  assert.equal(w.model, null);
  assert.deepEqual(w.messages[0].attachments, attachments);
  assert.equal(calls[0].model, "plan");
  assert.equal(calls[0].prompt, v.text);
  assert.equal(calls[0].write, false);
  await assert.rejects(
    api.confirm({ id, rev: w.rev, permission: "confirm", targets: [project] }),
    /授权|只读/,
  );
  await api.confirm({ id, rev: w.rev });
  const q = await wait(id, "reply");
  assert.deepEqual(q.targets, []);
  assert.equal(calls[1].write, false);
  assert.equal(calls[1].model, "step");
  assert.equal(q.model, "step");
  assert.ok(!calls[1].prompt.includes(material));
  assert.deepEqual(
    api.snapshot().jobs.flatMap((j) => j.candidates.map((c) => c.text)),
    [goal],
  );
  await assert.rejects(
    api.reply({ ...reply(q), text: "补充", attachments }),
    /重新选择/,
  );
});

test("only direct desktop replies can attach once, keeping verbatim decisions, learning and subsequent prompts separate", async (t) => {
  const { api, calls, outputs, select, file, wait, submit } = await setup(t);
  const id = "direct";
  await api.draft({ id, text: goal });
  outputs.push(plan, question, { ...question, question: "还需要什么？" }, done);
  const w = await submit({ id });
  await api.confirm({ id, rev: w.rev });
  const q = await wait(id, "reply");
  const attachments = await select(await file("notes.txt"));
  const text = "  以后默认只写两段。\n";
  const args = { ...reply(q), text, attachments };
  for (const extra of [
    { channel: "feishu" },
    { useAdvice: true },
    { optionId: q.question.options[0].id },
    { attachments: [{ name: "injected.txt", text: material }] },
  ])
    await assert.rejects(api.reply({ ...args, ...extra }), /附件/);
  const race = await Promise.allSettled([api.reply(args), api.reply(args)]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  await assert.rejects(api.reply(args), /已关闭/);
  const next = await wait(id, "reply");
  assert.deepEqual(JSON.parse(calls[2].prompt), {
    ownerText: text,
    attachments,
  });
  assert.equal(calls[2].write, false);
  assert.deepEqual(next.roots, []);
  assert.equal(next.pendingText, null);
  assert.equal(next.decisions[0].answer, text);
  assert.deepEqual(next.answers, [text]);
  const m = next.messages.find((m) => m.by === "你");
  assert.equal(m.text, text);
  assert.deepEqual(m.attachments, attachments);
  assert.deepEqual(
    api
      .snapshot()
      .jobs.flatMap((j) => j.candidates.map((c) => c.text))
      .sort(),
    [goal, text].sort(),
  );
  await assert.rejects(
    api.reply({ ...reply(next), text, attachments }),
    /重新选择/,
  );
  await api.reply({ ...reply(next), text: "收到" });
  await wait(id, "accept");
  assert.equal(calls[3].prompt, "收到");
  assert.equal(calls.filter((c) => c.prompt.includes(material)).length, 1);
});

test("default permission still needs an explicit in-scope target and a planning selection never replaces the step model", async (t) => {
  const { api, project, outputs, calls, submit, wait } = await setup(t);
  const id = "confirm";
  await api.draft({
    id,
    text: goal,
    roots: await api.pick({ scope: "draft:" + id }),
  });
  outputs.push(plan, question);
  const automatic = await api.preview({ id });
  const assigned = await api.preview({ id, manual: automatic.agent });
  assert.notEqual(assigned.digest, automatic.digest);
  assert.notEqual(
    assigned.digest,
    (await api.preview({ id, manual: assigned.agent, model: assigned.model }))
      .digest,
  );
  const w = await submit({ id, manual: "Antigravity", model: "other" });
  assert.equal(w.permission, "confirm");
  await assert.rejects(
    api.confirm({ id, rev: w.rev, targets: [join(project, "elsewhere")] }),
    /授权/,
  );
  await api.confirm({ id, rev: w.rev, targets: [project] });
  await wait(id, "reply");
  assert.deepEqual(
    calls.map((c) => [c.agent, c.model, c.write]),
    [
      ["Antigravity", "other", false],
      ["Codex", "step", true],
    ],
  );
});

test("an attachment on the first message or the answer disqualifies the entire blind sample", async (t) => {
  const { api, outputs, submit, file, select, wait } = await setup(t, "blind");
  const f = standards[0];
  const item = await api.item({
    action: "create",
    kind: "standard",
    global: true,
    agents: ["Codex"],
    topic: f.topic,
    text: f.text,
  });
  const active = await api.item({
    action: "confirm",
    id: item.id,
    rev: item.rev,
    digest: item.diskDigest,
  });
  const project = await api.project({
    name: "synthetic",
    roots: await api.pick(),
  });
  const path = await file("input.txt");
  const review = (o) => {
    const input = JSON.parse(o.prompt);
    assert.equal(input.operation, "review-standards");
    assert.ok(!o.prompt.includes(material));
    return {
      status: "answer",
      id: active.id,
      answer: f.answer,
      evidence: f.trigger,
      reason: "已核对",
    };
  };
  for (const [index, id] of ["first", "answer", "control"].entries()) {
    await api.draft({
      id,
      text: "核对" + f.subjects[index] + "的" + f.trigger + "要求",
      projectId: project.id,
    });
    outputs.push(plan, { status: "needs_input", question: f.question });
    if (id !== "first") outputs.push(review);
    outputs.push(done);
    const d = { id, manual: "Codex" };
    if (id === "first") d.attachments = await select(path);
    const w = await submit(d);
    await api.confirm({ id, rev: w.rev });
    const q = await wait(id, "reply");
    await api.reply({
      ...reply(q),
      text: f.answer,
      independent: true,
      attachments: id === "answer" ? await select(path) : [],
    });
    const last = await wait(id, "accept");
    await api.accept({
      id,
      rev: last.rev,
      digest: last.report.digest,
      decision: "approve",
    });
    assert.deepEqual(api.snapshot().jobs, []);
    const x = api.snapshot().items[0];
    const scored = await api.item({
      id: x.id,
      rev: x.rev,
      digest: x.diskDigest,
      action: "evaluate",
    });
    assert.equal(scored.report.independent, id === "control" ? 1 : 0);
  }
});

test("scoped picker retains individual successes, authenticates bytes and expires or releases grants", async (t) => {
  const { checkedAttachments } = await import("../attachments.mjs");
  const { file, project } = await setup(t);
  const text = await file("a.md", "资料");
  const ctx = {
    pick: async () => [project, text, await file("fake.png", "hello")],
  };
  const scope = { workId: "work", draftId: "draft", draftRev: 3 };
  const [directory, good, bad] = await pickAttachments(ctx, {
    ...scope,
    action: "pick",
  });
  assert.ok(directory.error);
  assert.equal(good.text, "资料");
  assert.ok(bad.error);
  const target = { ...scope, capabilities: { embeddedContext: true } };
  for (const invalid of [
    { workId: "other" },
    { draftId: "other" },
    { draftRev: 2 },
    { capabilities: { images: true } },
  ])
    assert.throws(() =>
      checkedAttachments(ctx, [good], { ...target, ...invalid }),
    );
  assert.throws(() =>
    checkedAttachments(ctx, [{ ...good, text: "changed" }], target),
  );
  const files = checkedAttachments(ctx, [good], target);
  assert.deepEqual(files, [{ name: "a.md", text: "资料" }]);
  await assert.rejects(
    saveWithAttachments(ctx, files, async () => {
      throw Error("write failed");
    }),
  );
  assert.deepEqual(checkedAttachments(ctx, [good], target), files);
  await saveWithAttachments(ctx, files, async () => true);
  await assert.rejects(saveWithAttachments(ctx, files, async () => true));
  const [again] = await pickAttachments(ctx, {
    ...scope,
    action: "import",
    files: [{ name: "a.md", bytes: Buffer.from("资料") }],
  });
  assert.notEqual(again.ref, good.ref);
  await pickAttachments(ctx, {
    ...scope,
    action: "release",
    refs: [again.ref],
  });
  assert.throws(() => checkedAttachments(ctx, [again], target));
});

test("PNG drops require a valid frame, matching MIME and negotiated image channel", async () => {
  const { checkedAttachments } = await import("../attachments.mjs");
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==",
    "base64",
  );
  const ctx = {},
    scope = { workId: "one", draftId: "d", draftRev: 9 };
  const file = { name: "reference.png", type: "image/png", bytes };
  const [good, bad, broken] = await pickAttachments(ctx, {
    ...scope,
    action: "import",
    files: [
      file,
      { ...file, type: "image/jpeg" },
      { ...file, bytes: bytes.subarray(0, -1) },
    ],
  });
  assert.ok(good.ref);
  assert.ok(bad.error && broken.error);
  assert.throws(() =>
    checkedAttachments(ctx, [good], {
      ...scope,
      capabilities: { embeddedContext: true },
    }),
  );
  const target = { ...scope, capabilities: { images: true } };
  const [image] = checkedAttachments(ctx, [good], target);
  assert.equal(image.data, bytes.toString("base64"));
  ctx.attachmentGrants.get(good.ref).expires = 0;
  assert.throws(() => checkedAttachments(ctx, [good], target));
});
