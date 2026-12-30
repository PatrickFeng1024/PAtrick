import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installLearning } from "../learning.mjs";
import { fingerprint } from "../learning-access.mjs";
import { privacyRanges } from "../learning-privacy.mjs";
import { setup } from "./fixtures/standard-session.mjs";

const hidden = "以后所有项目的周报先写结论。";
const masked = "以后所有项目的日报先列风险。";
const allowed = "以后所有项目的月报默认用中文。";
const refused = "不供学习。" + hidden;
const privateRow = "这次参考 demo.test，" + masked;
const online = { agent: "source", allowOnline: true };

async function fixture(t, messages = []) {
  const f = await setup(t);
  const sent = [];
  async function boot() {
    const { ctx } = f;
    ctx.historyHome = ctx.dir;
    ctx.openHistoryCodex = async () => ({
      close() {},
      async request(method, params) {
        switch (method) {
          case "account/read":
            return {
              account: { type: "chatgpt", email: "fixture@example.invalid" },
            };
          case "thread/list":
            return {
              data: params.archived ? [] : [{ id: "thread", source: "cli" }],
              nextCursor: null,
            };
          case "thread/turns/list":
            return {
              itemsRevision: "v1",
              data: [
                { id: "turn", status: "completed", completedAt: 1700000000 },
              ],
              nextCursor: null,
            };
          case "thread/items/list":
            return {
              data: messages.map((text, i) => ({
                turnId: "turn",
                item: {
                  type: "userMessage",
                  id: "m" + i,
                  content: [{ type: "text", text }],
                },
              })),
              nextCursor: null,
            };
          default:
            assert.fail(method);
        }
      },
    });
    ctx.reason = async ({ prompt }) => {
      const rows = JSON.parse(prompt.split("\n").at(-1));
      sent.push(...rows);
      return JSON.stringify(
        rows.map((quote, index) => ({ quote, index, kind: "preference" })),
      );
    };
    await installLearning(ctx);
  }
  await boot();
  const jobs = () => f.ctx.views.at(-1)().jobs;
  const done = async () => {
    await t.waitFor(
      () =>
        assert.ok(jobs().every((j) => ["done", "paused"].includes(j.status))),
      { interval: 5 },
    );
  };
  return {
    f,
    sent,
    jobs,
    items: () => f.ctx.views[0]().items.map((x) => x.text),
    async start(options = {}) {
      const api = f.ctx.api.history;
      const { account } = await api({ action: "identify" });
      const { ids } = await api({
        action: "authorize",
        account,
        sources: ["Codex"],
        ...options,
      });
      await done();
      return f.ctx.db.get("learning:" + ids[0]);
    },
    async restart() {
      await f.restart();
      await boot();
      await done();
    },
  };
}

test("T22 旧历史入口在拆句前排除整条拒学和需代号的原文，保留独立消息", async (t) => {
  assert.equal(privacyRanges(refused), null);
  assert.ok(privacyRanges(privateRow)?.length);
  const h = await fixture(t, [refused, privateRow, allowed]);
  const job = await h.start(online);
  assert.deepEqual(h.sent, [allowed]);
  assert.deepEqual(h.items(), [allowed]);
  assert.equal(job.sent, 1);
  assert.equal(job.candidates.length, 1);
});

test("T22 只有拒学、姓名、无法分离的地址和伪造代号时不发起分析", async (t) => {
  const rows = [
    "这段别记进记忆。" + hidden,
    "姓名：测试甲。" + masked,
    "参考 demo.test 的归档版本。" + hidden,
    "⟦P:1⟧。" + masked,
  ];
  const h = await fixture(t, rows);
  const job = await h.start(online);
  assert.equal(job.read, rows.length);
  assert.equal(job.skipped, rows.length);
  assert.equal(job.semantic, 0);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(job.candidates, []);
  assert.deepEqual(h.items(), []);
});

test("T22 旧本机整理和工作回调均不能从被拒原文自动建档", async (t) => {
  const h = await fixture(t, [refused, privateRow]);
  await h.start();
  for (const [i, text] of [refused, privateRow, allowed].entries()) {
    const id = "w" + i;
    await h.f.store({
      id,
      native: true,
      messages: [{ by: "你", id: "owner", text }],
    });
    await h.f.ctx.learn({ type: "owner", workId: id, id: "owner", text });
  }
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.items(), [allowed]);
  assert.equal(h.jobs().flatMap((j) => j.changes).length, 1);
});

test("T22 旧单轮分析只发送同页中可独立使用的原文", async (t) => {
  const text = "说明文档要带图例";
  const h = await fixture(t, ["不供学习。" + text, text]);
  const job = await h.start({ agent: "Codex", allowOnline: true });
  assert.deepEqual(h.sent, [text]);
  assert.equal(job.candidates.length, 1);
  assert.deepEqual(h.items(), []);
});

// Recreate the old, byte-exact excerpts without weakening the current detector.
// Use the real grant and locators from a paused scan. Only the prefixes were
// invisible to the old sender and to its disposable previews.
async function recover(t, pending) {
  const quotes = [hidden, masked, allowed];
  const messages = [...quotes];
  const h = await fixture(t, messages);
  h.f.ctx.quota = { Codex: { blocked: true } };
  const job = await h.start(online);
  assert.equal(job.status, "paused");
  assert.equal(job.inbox.length, 3);
  messages.splice(0, 3, refused, privateRow, "本次先用英文，但" + allowed);
  const entries = [];
  for (const c of job.inbox) {
    const i = quotes.findIndex((text) => fingerprint(text) === c.hash);
    const messageHash = fingerprint(messages[i]);
    const end = Buffer.byteLength(messages[i]);
    const start = end - Buffer.byteLength(quotes[i]);
    const id = fingerprint(c.origin, messageHash, start, end, c.hash);
    const entry = { ...c, messageHash, start, end, id };
    if (pending) {
      await writeFile(
        join(h.f.ctx.dir, "learning-previews", c.preview),
        quotes[i],
        { flag: "wx", mode: 0o600 },
      );
      Object.assign(entry, {
        pending: true,
        semantic: true,
        studyKind: "preference",
      });
    }
    entries.push(entry);
  }
  await h.f.put("learning:" + job.id, {
    ...job,
    status: "done",
    inbox: pending ? [] : entries,
    candidates: pending ? entries : [],
  });
  await h.restart();
  return h;
}

test("T22 恢复旧队列在截取前检查整条原文，只发送可用片段", async (t) => {
  const h = await recover(t, false);
  assert.deepEqual(h.sent, [allowed]);
  assert.deepEqual(h.items(), [allowed]);
});

test("T22 重启后不能仅凭旧预览自动收录或手动采纳，已确认结果保留", async (t) => {
  const h = await recover(t, true);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.items(), [allowed]);
  const job = h.jobs().find((j) => j.partition === "active");
  assert.equal(job.accepted, 1);
  assert.equal(job.candidates.length, 2);
  for (const c of job.candidates) {
    const ref = { id: job.id, rev: job.rev, candidateId: c.id };
    await assert.rejects(h.f.ctx.api.history({ ...ref, action: "accept" }));
    await assert.rejects(h.f.ctx.api.history({ ...ref, action: "refresh" }));
  }
  await h.restart();
  assert.deepEqual(h.items(), [allowed]);
  assert.deepEqual(h.jobs().find((j) => j.id === job.id).changes, job.changes);
  assert.deepEqual(h.sent, []);
});

test("T22 旧工作提交前整条原文已改变，保留相同后句也不建档", async (t) => {
  const { f, items } = await fixture(t);
  const text = "本次先用英文，但" + hidden;
  const work = (text) =>
    f.store({
      id: "work",
      native: true,
      messages: [{ id: "owner", by: "你", text }],
    });
  await work(text);
  const save = f.ctx.save;
  f.ctx.save = async (...args) => {
    const row = await save(...args);
    if (row.candidates?.some((c) => c.pending)) await work(refused);
    return row;
  };
  await f.ctx.learn({ type: "owner", id: "owner", workId: "work", text });
  assert.deepEqual(items(), []);
  const [job] = f.ctx.db.all("learning:");
  const ref = {
    action: "accept",
    id: job.id,
    rev: job.rev,
    candidateId: job.candidates[0].id,
  };
  await assert.rejects(f.ctx.api.history(ref), /原文不可复核/);
  await assert.rejects(f.ctx.api.history({ ...ref, text: privateRow }), /敏感/);
  assert.deepEqual(items(), []);
});

test("T22 旧项目默认选择不能把需代号的条件写入标准", async (t) => {
  const { f, items } = await fixture(t);
  const q = {
    id: "q",
    channel: "desktop",
    revision: 1,
    title: "本项目以后验收缺证明时默认如何处理？",
    answer: "退回补齐",
    choiceIndex: 1,
    options: [
      { id: "A", title: "允许通过" },
      { id: "B", title: "退回补齐" },
    ],
    constraints: ["参考 demo.test"],
  };
  for (const workId of ["first", "second"]) {
    await f.store({ id: workId, projectId: "p", decisions: [q] });
    await f.ctx.learn({ type: "decision", id: q.id, workId, text: q.answer });
  }
  for (const job of f.ctx.db.all("learning:")) {
    await assert.rejects(
      f.ctx.api.history({
        action: "accept",
        id: job.id,
        rev: job.rev,
        candidateId: job.candidates[0].id,
      }),
    );
  }
  assert.deepEqual(items(), []);
});

test("T22 已确认的历史结果在原文失效和重启后仍保留原回执，不再发送", async (t) => {
  const messages = [hidden];
  const h = await fixture(t, messages);
  const job = await h.start(online);
  const [c] = job.candidates;
  assert.equal(c.review.state, "accepted");
  const item = h.f.ctx.db.get("item:" + c.review.id);
  messages[0] = refused;
  await h.restart();
  const result = await h.f.ctx.api.history({
    action: "verify",
    id: job.id,
    rev: job.rev,
    candidateId: c.id,
  });
  assert.equal(result.verified, false);
  await h.restart();
  assert.deepEqual(
    h.f.ctx.db.get("learning:" + job.id).candidates[0].review,
    c.review,
  );
  assert.deepEqual(h.f.ctx.db.get("item:" + c.review.id), item);
  assert.deepEqual(h.items(), [hidden]);
  assert.deepEqual(h.sent, [hidden]);
});
