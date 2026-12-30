import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { runtime } from "../runtime.mjs";
test("grouped drafts and equal directories", async () => {
  const p = mkdtempSync(tmpdir() + "/pat-project-"),
    a = p + "/a",
    b = p + "/b";
  for (const d of [a, b, a + "/child"]) mkdirSync(d);
  const h = await runtime({
    dir: p + "/data",
    changed() {},
    pick: async () => [a, a, b],
  });
  try {
    const roots = await h.api.pick();
    assert.equal(roots.length, 2);
    await assert.rejects(
      h.api.project({ name: "x", roots: [a, a + "/child"] }),
    );
    const pr = await h.api.project({ name: "A", roots });
    await h.api.draft({ id: "one", projectId: pr.id, text: "draft" });
    await h.api.draft({ id: "two", text: "solo" });
    assert.equal(h.api.snapshot().works[0].roots.length, 0);
    assert.equal(h.api.snapshot().works[1].roots.length, 2);
  } finally {
    await h.close();
    rmSync(p, { recursive: true });
  }
});

test("revoking a directory during a native request aborts the lease and forbids late approval", async (t) => {
  const p = mkdtempSync(tmpdir() + "/native-scope-"),
    a = p + "/alpha",
    b = p + "/beta";
  mkdirSync(a);
  mkdirSync(b);
  const ready = Promise.withResolvers(),
    abort = Promise.withResolvers();
  const h = await runtime({
    dir: p + "/data",
    changed() {},
    pick: async () => [a, b],
    providers: {
      Codex: {
        probe: async () => ({
          available: true,
          model: "M",
          models: ["M"],
          account: "a",
        }),
        openSession: async () => ({
          sessionId: "one",
          close() {},
          async send(input) {
            await input.onWriting();
            await input.onAccepted({ turnId: "T" });
            input.signal.addEventListener("abort", () => abort.resolve(), {
              once: true,
            });
            ready.resolve();
            const choice = await input.onRequest({
              kind: "permission",
              title: "写入",
              options: [{ id: "yes", label: "仅一次" }],
            });
            assert.ok(choice.cancelled);
            return { cancelled: true };
          },
        }),
      },
    },
  });
  t.after(async () => {
    await h.close();
    rmSync(p, { recursive: true, force: true });
  });
  const api = h.api,
    read = () => api.snapshot().works.find((w) => w.id === "native");
  await api.preferences({ ...api.snapshot().settings, agents: ["Codex"] });
  const project = await api.project({ name: "目标", roots: await api.pick() });
  await api.draft({ id: "native", projectId: project.id, text: "做一次检查" });
  await api.chat({
    action: "send",
    id: "native",
    text: "做一次检查",
    requestId: "first",
    manual: "Codex",
  });
  await ready.promise;
  for (let i = 0; !read().request && i < 200; i++)
    await new Promise((r) => setTimeout(r, 10));
  const requestId = read().request.id;
  await api.project({ ...project, roots: project.roots.slice(0, 1) });
  await abort.promise;
  await assert.rejects(
    api.chat({ action: "answer", id: "native", requestId, optionId: "yes" }),
  );
  for (let i = 0; read().status !== "paused" && i < 200; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(read().request, null);
  assert.equal(read().status, "paused");
  await assert.rejects(api.chat({ action: "resume", id: "native" }), /项目/);
});

test("T29 learning titles check the entire goal while preserving the work text", async (t) => {
  const dir = mkdtempSync(tmpdir() + "/title-");
  const h = await runtime({ dir, changed() {}, pick: async () => [] });
  t.after(async () => {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const [id, text, safe] of [
    [
      "abcdefghi",
      "本项目周报先写风险。".repeat(20) + "这条消息严禁用于学习。",
      false,
    ],
    ["abcdef12", "联系人为范例甲。", false],
    ["abcdef13", "整理本周安排", true],
  ]) {
    await h.api.draft({ id, text });
    const work = h.api.snapshot().works.find((w) => w.id === id);
    assert.equal(work.goal, text);
    assert.equal(work.learningTitle, safe ? text : "#" + id.slice(0, 8));
  }
});
