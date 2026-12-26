import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { openJournal } from "../journal.mjs";
import { standardCards } from "../standard-bridge.mjs";
import {
  historyFixture,
  checkImport,
  collect,
  review,
  waitForJobs,
  rejected,
  shared,
  language,
  otherOwner,
} from "./fixtures/history.mjs";

async function setup(t, respond) {
  const f = historyFixture();
  // The history client spawns with the host environment. Even an accidental
  // lookup by command name must not resolve a system provider or real profile.
  const previous = { ...process.env };
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, f.env);
  let host;
  async function close() {
    await host?.close();
    host = undefined;
  }
  t.after(async () => {
    try {
      await close();
    } finally {
      for (const k of Object.keys(f.env)) delete process.env[k];
      Object.assign(process.env, previous);
      f.cleanup();
    }
  });
  assert.equal(homedir(), f.home);
  const { runtime } = await import("../runtime.mjs");
  const requests = [];
  const provider = {
    probe: async () => ({ available: true, model: "offline" }),
    async run({ prompt, write, cwd }) {
      requests.push({ prompt, write, cwd });
      if (respond) return { text: JSON.stringify(respond(prompt)) };
      const card = standardCards.find((c) => c.topic === "report.language");
      const output =
        requests.length === 1
          ? { steps: [{ task: "撰写月报", agent: "Codex" }] }
          : {
              status: "needs_input",
              question: card.title,
              options: Object.values(card.options).reverse(),
            };
      return { text: JSON.stringify(output) };
    },
  };
  async function start() {
    host = await runtime({
      dir: f.dir,
      historyHome: f.home,
      changed() {},
      pick: async () => [join(f.home, "project")],
      providers: { Codex: provider, Antigravity: provider },
    });
    assert.equal(host.api.snapshot().error, "");
    return host.api;
  }
  return { ...f, requests, close, start, api: await start() };
}

function checkPrivacy(f) {
  // Check every immutable payload, including older revisions, and the
  // removable files. An excluded preview must disappear after review.
  const contents = [
    "objects",
    "learning-previews",
    "twin-private",
    "workspace",
  ].flatMap((folder) => {
    const root = join(f.dir, folder);
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => readFileSync(join(file.parentPath, file.name), "utf8"));
  });
  for (const text of [...rejected, otherOwner])
    assert.ok(
      !contents.some((file) => file.includes(text)),
      "unexpected stored text: " + text,
    );
}

async function checkEvidence(f, entries, items) {
  const db = await openJournal(f.dir);
  try {
    assert.equal(db.error, "");
    assert.equal(db.all("item:").length, items.length);
    for (const e of entries) {
      const j = db.get("learning:" + e.jobId);
      assert.equal(j.source, e.source);
      assert.equal(j.partition, e.partition);
      const c = j.candidates.find((c) => c.id === e.id);
      for (const k of ["threadId", "turnId", "itemId", "kind", "at"])
        assert.equal(c[k], e[k]);
      assert.equal(c.start, 0);
      assert.equal(c.end, Buffer.byteLength(e.text));
      assert.equal(
        c.hash,
        createHash("sha256")
          .update(JSON.stringify([e.text]))
          .digest("hex"),
      );
      assert.equal(
        c.review.state,
        e.text === otherOwner ? "excluded" : "accepted",
      );
    }
    for (const x of items) {
      const record = db.get("item:" + x.id);
      const refs = entries.filter((e) => e.text === x.text).map((e) => e.id);
      assert.deepEqual(record.evidenceIds.toSorted(), refs.sort());
      assert.equal(record.sources.length, refs.length);
    }
  } finally {
    await db.close();
  }
}

const itemAction = (api, x, action, data = {}) =>
  api.item({ id: x.id, rev: x.rev, digest: x.diskDigest, action, ...data });

async function waitForWork(api, id, phase) {
  for (let i = 0; i < 300; i++) {
    const w = api.snapshot().works.find((w) => w.id === id);
    assert.notEqual(w.status, "paused", w.warning);
    if (w.status === "waiting" && w.phase === phase) return w;
    await sleep(20);
  }
  assert.fail("Work never reached " + phase);
}

async function nextWork(api, f, projectId) {
  const id = "next-report",
    manual = "Codex";
  // Keep this question open to verify withdrawal on the same pending work.
  await api.preferences({
    ...api.snapshot().settings,
    agents: sources,
    judgmentMode: "suggest",
  });
  await api.probe();
  await api.draft({
    id,
    projectId,
    text: "整理月报，核对交付风险和报告语言。",
  });
  const preview = (extra = {}) => api.preview({ id, manual, ...extra });
  const { items } = api.snapshot();
  const memory = items.find((x) => x.text === shared);
  const rule = items.find((x) => x.text === language);
  assert.deepEqual((await preview()).context, []);
  // The owner must confirm scope and recipients before imported material is used.
  const structured =
    language +
    '\n```patrick\n{"when":[["readOnly","EQ",true]],"unless":[],"choose":"zh"}\n```';
  for (const [x, topic, text] of [
    [memory, "report.risks", shared],
    [rule, "report.language", language],
  ]) {
    const edited = await itemAction(api, x, "save", {
      text,
      topic,
      agents: [manual],
    });
    const confirmed = await itemAction(api, edited, "confirm");
    assert.equal(confirmed.adopted, false);
  }
  // The original excerpts already work as context without any rewriting.
  assert.deepEqual(
    (await preview()).context.map((c) => c.text),
    [language, shared],
  );
  const active = await api.item({ action: "read", id: rule.id });
  assert.equal(active.rule, null);
  const edited = await itemAction(api, active, "save", { text: structured });
  await itemAction(api, edited, "confirm");
  await api.draft({
    id: "unrelated",
    text: "整理月报，核对交付风险和报告语言。",
  });
  for (const extra of [{ manual: "Antigravity" }, { id: "unrelated" }])
    assert.deepEqual((await preview(extra)).context, []);
  assert.deepEqual(
    (await preview({ exclude: [memory.id] })).context.map((c) => c.id),
    [rule.id],
  );
  const v = await preview();
  assert.deepEqual(
    v.context.map((c) => [c.id, c.text]),
    [
      [rule.id, structured],
      [memory.id, shared],
    ],
  );
  assert.deepEqual(f.requests, []);
  await api.submit({ id, manual, digest: v.digest });
  const plan = await waitForWork(api, id, "confirm");
  assert.deepEqual(JSON.parse(f.requests[0].prompt).context, v.context);
  await api.confirm({ id, rev: plan.rev });
  const w = await waitForWork(api, id, "reply");
  assert.equal(w.advice.mode, "suggest");
  assert.equal(w.advice.auto, false);
  assert.equal(
    w.advice.optionId,
    w.question.options.find((o) => o.title === "中文").id,
  );
  assert.deepEqual(
    w.advice.refs.map((r) => r.id),
    [rule.id],
  );
  assert.equal(w.decisions?.length ?? 0, 0);
  assert.equal(f.requests.length, 2);
  assert.ok(
    f.requests.every((r) => r.write === false && r.cwd.startsWith(f.dir + "/")),
  );
  return id;
}

async function checkWithdrawal(api, f, id, projectId) {
  await api.draft({
    id: "after-revoke",
    projectId,
    text: "整理月报和报告语言。",
  });
  const current = api.snapshot().works.find((w) => w.id === id);
  assert.equal(current.advice.mode, "ask");
  assert.equal(current.advice.auto, false);
  assert.equal(current.status, "waiting");
  assert.deepEqual(
    (await api.preview({ id: "after-revoke", manual: "Codex" })).context,
    [],
  );
  assert.equal(f.requests.length, 2);
}

const sources = ["Codex", "Antigravity"];
test("consented Codex stdio and Antigravity v3 history survive review, replay and scoped reuse", async (t) => {
  const f = await setup(t);
  let { api } = f;
  assert.deepEqual(api.snapshot().jobs, []);
  assert.deepEqual(f.calls(), []);
  await assert.rejects(api.history({ action: "authorize", sources }), /账号/);
  const { account } = await api.history({ action: "identify" });
  const grant = { action: "authorize", sources, account };
  await assert.rejects(api.history({ ...grant, agent: "Codex" }), /单独确认/);
  assert.deepEqual(f.calls(), ["initialize", "initialized", "account/read"]);
  assert.deepEqual(api.snapshot().jobs, []);

  await api.history(grant);
  const entries = await checkImport(api, f);
  assert.deepEqual(f.requests, []);
  const objects = join(f.dir, "objects");
  const journal = readdirSync(objects).map((name) =>
    readFileSync(join(objects, name), "utf8"),
  );
  for (const entry of entries)
    assert.ok(
      !journal.some((payload) => payload.includes(entry.text)),
      "unreviewed text in journal",
    );
  await assert.rejects(review(api, entries[0], "accept"), /请选择现有项目/);
  const project = await api.project({
    name: "合成月报",
    roots: await api.pick(),
  });
  const scope = { scope: "project", projectId: project.id };
  const items = await collect(api, f, entries, scope);
  assert.deepEqual(readdirSync(join(f.dir, "learning-previews")), []);
  assert.deepEqual(f.requests, []);
  checkPrivacy(f);
  await f.close();
  await checkEvidence(f, entries, items);
  api = await f.start();
  assert.deepEqual(
    api
      .snapshot()
      .items.map((x) => x.text)
      .sort(),
    items.map((x) => x.text).sort(),
  );
  const again = await api.history(grant);
  const jobs = await waitForJobs(api, 8);
  for (const j of jobs.filter((j) => j.batch === again.batch)) {
    assert.equal(j.status, "done", j.reason);
    assert.equal(
      j.duplicates,
      entries.filter(
        (e) => e.source === j.source && e.partition === j.partition,
      ).length,
    );
  }
  assert.deepEqual(
    jobs.flatMap((j) => j.candidates),
    [],
  );
  assert.equal(api.snapshot().items.length, 8);
  checkPrivacy(f);
  f.checkOriginals();

  const workId = await nextWork(api, f, project.id);
  const revoke = async (list) => {
    for (const { id, rev } of list)
      await api.history({ action: "revoke", id, rev });
  };
  await revoke(jobs.filter((j) => j.batch !== again.batch));
  assert.ok(api.snapshot().items.every((x) => !x.problem));
  const additional = jobs.filter((j) => j.batch === again.batch);
  await revoke(additional.filter((j) => j.source === "Codex"));
  assert.equal(api.snapshot().items.find((x) => x.text === shared).problem, "");
  assert.equal(api.snapshot().items.filter((x) => x.problem).length, 3);
  await revoke(additional.filter((j) => j.source === "Antigravity"));
  assert.ok(api.snapshot().items.every((x) => x.problem.includes("撤销")));
  await checkWithdrawal(api, f, workId, project.id);
});

test("changed identity, Codex revision or Antigravity file blocks stale acceptance", async (t) => {
  const f = await setup(t);
  const { api } = f;
  const { account } = await api.history({ action: "identify" });
  await api.history({ action: "authorize", sources, account });
  const entries = await checkImport(api, f);
  const cx = entries.find(
    (e) => e.source === "Codex" && e.partition === "archive",
  );
  const agy = entries.find((e) => e.text === language);
  for (const e of [cx, agy]) await review(api, e, "claim", { scope: "global" });

  const email = f.codex.email;
  f.codex.email = "second@example.invalid";
  f.saveCodex();
  const before = f.calls().length;
  await assert.rejects(review(api, cx, "accept"), /复核/);
  assert.deepEqual(f.calls().slice(before), [
    "initialize",
    "initialized",
    "account/read",
  ]);
  f.codex.email = email;
  f.codex.threads.find((t) => t.id === cx.threadId).revision = "v2";
  f.saveCodex();
  await assert.rejects(review(api, cx, "accept"), /复核/);

  const db = new DatabaseSync(f.indexes[0]);
  try {
    db.exec(
      "UPDATE conversations_fts SET user_body='内容已修改' WHERE chunk_index=0",
    );
  } finally {
    db.close();
  }
  await assert.rejects(review(api, agy, "accept"), /复核/);
  assert.deepEqual(api.snapshot().items, []);
  assert.deepEqual(f.requests, []);
});

test("separate consent exposes only unresolved Codex owner text to the offline model substitute", async (t) => {
  const quote = "排班表以周一为每周第一天。";
  const f = await setup(t, () => [
    { index: 0, kind: "fact", quote: "编造的偏好" },
    { index: 0, kind: "preference", quote },
  ]);
  const { api } = f;
  const { account } = await api.history({ action: "identify" });
  await api.history({
    action: "authorize",
    sources,
    account,
    agent: "Codex",
    allowOnline: true,
  });
  const jobs = await waitForJobs(api, 4);
  assert.ok(jobs.every((j) => j.status === "done" && !j.fallback));
  assert.equal(f.requests.length, 1);
  const [{ prompt, write }] = f.requests;
  assert.equal(write, false);
  assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)), [quote]);
  assert.deepEqual(
    jobs.flatMap((j) =>
      j.candidates
        .filter((c) => c.semantic)
        .map((c) => [j.source, j.partition, c.text]),
    ),
    [["Codex", "active", quote]],
  );
  assert.deepEqual(api.snapshot().items, []);
  f.checkOriginals();
});
