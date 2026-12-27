import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { identity, threadPage, HistoryError } from "../history-source.mjs";
import { historyFixture } from "./fixtures/history.mjs";

const cutoff = 1700000000123;
const at = 1699999999;
const account = { type: "chatgpt", email: null };
const login = {
  account,
  userId: "one",
  workspaceRouting: { chatgptAccountId: "org" },
};
const page = (data, nextCursor = null, itemsRevision) => ({
  data,
  nextCursor,
  itemsRevision,
});
const thread = (id, extra = {}) => ({ id, source: "cli", ...extra });
const turn = (id, extra = {}) => ({
  id,
  status: "completed",
  completedAt: at,
  ...extra,
});
const input = (text = "合成原话", id = "a") => ({
  type: "userMessage",
  id,
  content: [{ type: "text", text, text_elements: [] }],
});
const full = (text) => turn("one", { itemsView: "full", items: [input(text)] });
async function setup(options = {}) {
  const calls = [];
  const reply = {
    "account/read": () => login,
    "thread/list": () => page([thread("chat")]),
    "thread/turns/list": () => page([turn("one")], null, "v1"),
    "thread/items/list": ({ turnId }) => page([{ turnId, item: input() }]),
    ...options,
  };
  const client = {
    async request(method, params) {
      calls.push({ method, ...params });
      return reply[method](params);
    },
  };
  const job = {
    source: "Codex",
    account: await identity(client),
    partition: "active",
    cutoff,
    grantRev: 1,
  };
  const controller = new AbortController();
  return {
    client,
    calls,
    job,
    controller,
    reply,
    read: (cursor, extra) =>
      threadPage(client, { ...job, cursor, ...extra }, controller.signal),
    params: (method) => calls.filter((c) => c.method === method),
  };
}

test("stdio identification never enumerates or resumes, archives only after a grant", (t) => {
  const f = historyFixture();
  t.after(f.cleanup);
  const module = new URL("../history-source.mjs", import.meta.url).href;
  const run = (body) =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import {codex,identity,threadPage} from ${JSON.stringify(module)};
    import assert from "node:assert/strict";
    const client=codex(process.cwd());
    try {
      await client.initialize();
      const account=await identity(client);
      assert.match(account,/^[a-f0-9]{64}$/);
      await assert.rejects(client.request("thread/resume",{}));
      ${body}
    } finally { client.close() }
  `,
      ],
      { cwd: f.dir, env: f.env },
    );
  run("");
  assert.deepEqual(f.calls(), ["initialize", "initialized", "account/read"]);
  run(
    'const p=await threadPage(client,{partition:"archive",account,cutoff:Date.now()}); assert.equal(p.rows.length,5); assert.equal(p.rows[0].threadId,"cx-archived")',
  );
  assert.ok(f.calls().includes("thread/list/true"));
  assert.ok(!f.calls().includes("thread/list/false"));
  f.checkOriginals();
});

test("nullable email, workspace binding and safe RPC reasons", async () => {
  const key = (data) => identity({ request: () => data });
  assert.notEqual(await key(login), await key({ ...login, userId: "two" }));
  assert.notEqual(
    await key(login),
    await key({ ...login, workspaceRouting: { chatgptAccountId: "other" } }),
  );
  await assert.rejects(key({ account: null }), /登录/);
  await assert.rejects(key({ account }), /核实/);
  for (const [code, expected] of [
    [-32601, "UNSUPPORTED"],
    [-32602, "PARAMS"],
    [401, "LOGIN"],
    ["ETIMEDOUT", "TIMEOUT"],
    ["EPIPE", "CONNECTION"],
    [-32001, "UNKNOWN"],
  ]) {
    await assert.rejects(
      identity({
        request() {
          throw { code, message: "private@example.invalid" };
        },
      }),
      (e) => {
        assert.ok(e instanceof HistoryError);
        assert.equal(e.stage, "account/read");
        assert.equal(e.code, expected);
        assert.doesNotMatch(e.message, /private|invalid/);
        assert.equal(e.message.includes("不支持"), code === -32601);
        return true;
      },
    );
  }
});

test("missing revision requires two independent full snapshots and strict locator refresh", async () => {
  let text = "合成原话";
  const f = await setup({
    "thread/turns/list": ({ itemsView }) =>
      page([itemsView === "full" ? full(text) : turn("one")], null, null),
  });
  const p = await f.read();
  assert.equal(p.partial, undefined);
  assert.equal(p.rows[0].text, text);
  assert.deepEqual(
    f.params("thread/turns/list").map((p) => p.itemsView),
    ["notLoaded", "full", "full"],
  );
  assert.equal(f.params("thread/items/list").length, 0);
  const cursor = { ...p.rows[0].locator, threads: ["chat"] };
  assert.deepEqual((await f.read(cursor)).rows, p.rows);
  text = "发生变化";
  assert.deepEqual((await f.read(cursor)).rows, []);
});

test("unstable revision or absent full snapshot only affects that thread", async () => {
  let i = 0;
  const f = await setup({
    "thread/list": () =>
      page([thread("moving"), thread("missing"), thread("ok")]),
    "thread/turns/list": ({ threadId }) =>
      page(
        [turn("one")],
        null,
        threadId === "moving"
          ? String(++i)
          : threadId === "ok"
            ? "yes"
            : undefined,
      ),
  });
  const p = await f.read();
  assert.deepEqual(p.rows, []);
  assert.equal(p.gaps[0].code, "CHANGED");
  assert.ok(i <= 4);
  const q = await f.read(p.next);
  assert.equal(q.gaps[0].code, "REVISION");
  assert.deepEqual(q.rows, []);
  assert.doesNotMatch(q.partial, /重新授权/);
  const r = await f.read(q.next);
  assert.equal(r.rows[0].threadId, "ok");
  assert.equal(r.next, null);
  f.reply["thread/turns/list"] = () => page([turn("one")], null, "now-ready");
  assert.equal((await f.read(q.gaps[0].locator)).rows[0].threadId, "missing");
});

test("a change during item reads discards the provisional page and only accepts the new stable bytes", async () => {
  let revision = "old";
  const f = await setup({
    "thread/turns/list": () => page([turn("one")], null, revision),
    "thread/items/list": ({ turnId }) => {
      const item = input(revision);
      revision = "new";
      return page([{ turnId, item }]);
    },
  });
  const p = await f.read();
  assert.deepEqual(
    p.rows.map((r) => r.text),
    ["new"],
  );
  assert.equal(p.rows[0].locator.revision, "new");
  revision = "later";
  const stale = await f.read({ ...p.rows[0].locator, threads: ["chat"] });
  assert.ok(stale.partial);
  assert.deepEqual(stale.rows, []);
});

test("pagination rechecks the changed thread from its head, deduplicates prior turns and bounds cursor loops", async () => {
  let revision = "one";
  const f = await setup({
    "thread/list": ({ cursor, includedThreadIds }) =>
      page(
        [thread("chat")],
        includedThreadIds ? null : cursor ? "second" : "first",
      ),
    "thread/turns/list": ({ cursor }) =>
      cursor
        ? page([turn("two")], null, revision)
        : page([turn("one")], "more", revision),
  });
  const page1 = await f.read();
  assert.equal(page1.rows[0].turnId, "one");
  assert.doesNotMatch(JSON.stringify(page1.next), /合成原话/);
  revision = "two";
  const replay = await f.read(structuredClone(page1.next));
  assert.equal(replay.duplicates, 1);
  assert.deepEqual(replay.rows, []);
  const more = await f.read(replay.next);
  assert.deepEqual(
    more.rows.map((r) => r.turnId),
    ["two"],
  );
  const duplicate = await f.read(more.next);
  assert.equal(duplicate.duplicates, 1);
  assert.equal(duplicate.rows.length, 0);
  f.reply["thread/list"] = () => page([], "first");
  const loop = await f.read(duplicate.next);
  assert.equal(loop.next, null);
  assert.ok(loop.partial);
});

test("bad item continuation, time, source and role stay isolated from independently verified turns", async () => {
  const f = await setup({
    "thread/list": () =>
      page([
        thread("child", { parentThreadId: "root" }),
        thread("account", { userId: "other" }),
        thread("ok"),
      ]),
    "thread/turns/list": () =>
      page(
        [
          turn("bad"),
          turn("later", { completedAt: Math.floor(cutoff / 1000) }),
          turn("date", { completedAt: null }),
          turn("live", { status: "inProgress" }),
          turn("good"),
        ],
        null,
        "v",
      ),
    "thread/items/list": ({ turnId, cursor }) => {
      if (turnId === "bad")
        return page([{ turnId, item: input("不完整") }], "repeated");
      if (cursor)
        return page([
          { turnId, item: input() },
          { turnId, item: input("还有一句", "b") },
        ]);
      return page(
        [
          { turnId, item: input() },
          { turnId, item: { type: "agentMessage", text: "其他人" } },
          { turnId, item: { ...input("异源", "c"), userId: "other" } },
          { turnId, item: input("超时", "d"), completedAtMs: cutoff },
        ],
        "continue",
      );
    },
  });
  const p = await f.read();
  assert.ok(p.partial);
  assert.equal(p.gaps.length, 2);
  assert.equal(p.duplicates, 1);
  assert.deepEqual(
    p.rows.map((r) => r.text),
    ["合成原话", "还有一句"],
  );
  assert.deepEqual(
    f.params("thread/items/list").map((p) => p.turnId),
    ["bad", "bad", "good", "good"],
  );
  const [list] = f.params("thread/list");
  assert.equal(list.currentAccountOnly, true);
  assert.equal(list.useStateDbOnly, true);
  assert.equal(list.archived, false);
});

test("account or grant changes and cancellation stop reads, including late replies", async () => {
  const f = await setup({
    "thread/list": () => page([thread("a"), thread("b")]),
  });
  const p = await f.read();
  for (const changes of [
    { partition: "archive" },
    { cutoff: cutoff + 1 },
    { source: "Antigravity" },
    { batch: "different" },
    { status: "revoked" },
  ])
    await assert.rejects(f.read(p.next, changes), /授权/);
  f.reply["account/read"] = () => ({ ...login, userId: "other" });
  await assert.rejects(f.read(), /账号已更换/);
  assert.equal(f.params("thread/list").length, 1);
  const g = await setup({
    "thread/items/list": ({ turnId }) => {
      g.reply["account/read"] = () => ({ ...login, userId: "other" });
      return page([{ turnId, item: input() }]);
    },
  });
  await assert.rejects(g.read(), /账号已更换/);
  const h = await setup({
    "thread/list": () => {
      h.controller.abort();
      return page([thread("x")]);
    },
  });
  await assert.rejects(h.read(), /abort/i);
  assert.equal(h.params("thread/turns/list").length, 0);
});

test("missing revisions never hydrate the cutoff suffix, even on replay", async () => {
  const f = await setup({
    "thread/turns/list": ({ cursor, itemsView, limit }) => {
      const late = turn("late", { completedAt: Math.floor(cutoff / 1000) });
      if (cursor) return page([late]);
      if (itemsView === "full") return page([full("合成原话")], "next");
      return limit === 1
        ? page([turn("one")], "next")
        : page([turn("one"), late]);
    },
  });
  const p = await f.read();
  assert.deepEqual(
    p.rows.map((r) => r.turnId),
    ["one"],
  );
  const q = await f.read(p.next, { grantRev: 3 });
  assert.equal(q.next, null);
  assert.equal(q.skipped, 1);
  assert.equal(q.rows.length, 0);
  assert.deepEqual(
    f
      .params("thread/turns/list")
      .filter((p) => p.itemsView === "full")
      .map((p) => [p.limit, p.cursor]),
    [
      [1, null],
      [1, null],
    ],
  );
});

test("changed grant during a read stops before the next RPC, and ignored page limits fail safely", async () => {
  const f = await setup({
    "thread/list": () => {
      f.job.grantRev++;
      return page([thread("one")]);
    },
  });
  await assert.rejects(
    threadPage(f.client, f.job, f.controller.signal),
    /授权/,
  );
  assert.equal(f.params("thread/turns/list").length, 0);
  const g = await setup({
    "thread/turns/list": () =>
      page([
        turn("one"),
        turn("late", { completedAt: Math.floor(cutoff / 1000) }),
      ]),
  });
  await assert.rejects(g.read(), (e) => e.code === "PROTOCOL");
  assert.ok(!g.params("thread/turns/list").some((p) => p.itemsView === "full"));
});

test("an account-visible app-server thread cannot attest to user authorship", async () => {
  const f = await setup({
    "thread/list": () => page([thread("x", { source: "appServer" })]),
  });
  const p = await f.read();
  assert.equal(p.rows[0].ownerVerified, false);
});

test("gap repair skips only matching evidence in the same account, preserving changed input and strict re-reads", async () => {
  const f = await setup();
  const digest = (...args) =>
    createHash("sha256").update(JSON.stringify(args)).digest("hex");
  const one = await f.read();
  const row = one.rows[0];
  const origin = digest(
    "Codex",
    f.job.account,
    row.threadId,
    row.turnId,
    row.itemId,
  );
  const evidence = { candidates: [{ origin, messageHash: digest(row.text) }] };
  const replay = await f.read(undefined, evidence);
  assert.equal(replay.rows.length, 0);
  assert.equal(replay.duplicates, 1);
  const anchored = await f.read(
    { ...row.locator, threads: [row.threadId] },
    evidence,
  );
  assert.equal(anchored.rows[0].text, row.text);
  f.reply["thread/items/list"] = ({ turnId }) =>
    page([{ turnId, item: input("本人更正") }]);
  const changed = await f.read(undefined, evidence);
  assert.equal(changed.rows[0].text, "本人更正");
  const unbound = await f.read(undefined, {
    candidates: [{ origin: digest("other"), messageHash: digest("本人更正") }],
  });
  assert.equal(unbound.rows.length, 1);
});
