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
      {
        cwd: f.dir,
        env: process.env.ELECTRON_RUN_AS_NODE
          ? { ...f.env, ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE }
          : f.env,
      },
    );
  run("");
  assert.deepEqual(f.calls(), ["initialize", "initialized", "account/read"]);
  run(
    'const p=await threadPage(client,{partition:"archive",account,cutoff:Date.now()}); assert.equal(p.rows.length,5); assert.equal(p.rows[0].threadId,"cx-archived")',
  );
  assert.ok(f.calls().includes("thread/list/true"));
  assert.ok(!f.calls().includes("thread/list/false"));
  f.checkOriginals();
  // A large non-user item must neither terminate the transport nor leave
  // the parser stuck on a partial UTF-8 code point or the next JSONL frame.
  f.codex.threads.find((t) => t.archived).largePage = true;
  f.saveCodex();
  run(
    'const p=await threadPage(client,{partition:"archive",account,cutoff:Date.now()});assert.equal(p.rows.length,5);assert.equal(p.gaps.length,0);assert.equal(await identity(client),account);',
  );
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

test("full reads ignore object key order only and preserve old exact fingerprints", async () => {
  let calls = 0;
  let change = false;
  const snapshot = (reverse) => {
    const done = { status: "completed", result: "合成结果" };
    const other = { status: "completed", result: change ? "变化" : "合成内容" };
    const agentsStates = reverse ? { other, done } : { done, other };
    const one = full("合成原话");
    one.items.push({ type: "collabAgentToolCall", id: "tool", agentsStates });
    return one;
  };
  const f = await setup({
    "thread/turns/list": ({ itemsView }) =>
      page([itemsView === "full" ? snapshot(++calls % 2 === 0) : turn("one")]),
  });
  const p = await f.read();
  assert.equal(p.gaps.length, 0);
  assert.equal(calls, 2);
  const cursor = { ...p.rows[0].locator, threads: ["chat"] };
  assert.deepEqual((await f.read(cursor)).rows, p.rows);
  const legacy = createHash("sha256")
    .update(JSON.stringify([[snapshot(false)], null]))
    .digest("hex");
  assert.equal(
    (await f.read({ ...cursor, fingerprint: legacy })).rows.length,
    1,
  );
  change = true;
  const stale = await f.read(cursor);
  assert.equal(stale.gaps[0].code, "CHANGED");
  assert.deepEqual(stale.rows, []);
  f.reply["thread/turns/list"] = ({ itemsView }) => {
    if (itemsView !== "full") return page([turn("one")]);
    const one = snapshot(false);
    if (++calls % 2) one.items.reverse();
    return page([one]);
  };
  assert.equal((await f.read()).gaps[0].code, "CHANGED");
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

test("a moving suffix freezes only the finished prefix and pins its full bytes on replay", async () => {
  let version = 0;
  let text = "已核实的原话";
  let unstable = false;
  const f = await setup({
    "thread/turns/list": ({ itemsView, cursor, limit }) => {
      if (itemsView === "full") {
        assert.equal(limit, 1);
        assert.equal(cursor, null);
        return page([full(unstable ? String(++version) : text)], "tail");
      }
      const revision = String(++version);
      const tail = turn("live", {
        status: "inProgress",
        completedAt: null,
        startedAt: at + version,
      });
      if (cursor) return page([tail], null, revision);
      if (limit === 1) return page([turn("one")], "tail", revision);
      return page([turn("one"), tail], null, revision);
    },
    "thread/items/list": async ({ turnId }) => {
      assert.equal(turnId, "one");
      const old = input("临时正文");
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          await Promise.resolve();
          version++;
        }),
      );
      return page([{ turnId, item: old }]);
    },
  });
  const p = await f.read();
  assert.deepEqual(p.gaps, []);
  assert.deepEqual(
    p.rows.map((r) => r.text),
    [text],
  );
  const cursor = { ...p.rows[0].locator, threads: ["chat"] };
  assert.ok(cursor.fingerprint);
  assert.equal(cursor.revision, null);
  assert.ok(!JSON.stringify(p.next).includes(text));
  assert.equal(
    f.params("thread/turns/list").filter((p) => p.itemsView === "full").length,
    2,
  );
  const suffix = await f.read(p.next);
  assert.deepEqual(suffix.gaps, []);
  assert.equal(suffix.skipped, 1);
  assert.equal(suffix.next, null);
  assert.equal(f.params("thread/items/list").length, 1);
  assert.deepEqual((await f.read(cursor)).rows, p.rows);
  text = "更正";
  const stale = await f.read(cursor);
  assert.deepEqual(stale.rows, []);
  assert.equal(stale.gaps[0].code, "CHANGED");
  unstable = true;
  const changed = await f.read();
  assert.deepEqual(changed.rows, []);
  assert.equal(changed.gaps[0].code, "CHANGED");
});

test("a frozen walk crosses excluded turns without hydrating them or losing its cursor", async () => {
  let version = 0;
  const f = await setup({
    "thread/turns/list": ({ itemsView, cursor, limit }) => {
      const turns = [
        turn("aborted", { status: "interrupted" }),
        turn("one"),
        turn("outside", { completedAt: Math.floor(cutoff / 1000) }),
      ];
      const start = Number(cursor);
      const next = start + limit < turns.length ? String(start + limit) : null;
      if (itemsView === "full") {
        assert.equal(start, 1);
        assert.equal(limit, 1);
        return page([full("已完成")], next);
      }
      return page(turns.slice(start, start + limit), next, String(++version));
    },
  });
  const first = await f.read();
  assert.deepEqual(first.gaps, []);
  assert.equal(first.skipped, 1);
  assert.equal(first.next.turn, "1");
  const middle = await f.read(structuredClone(first.next));
  assert.deepEqual(
    middle.rows.map((r) => r.text),
    ["已完成"],
  );
  assert.equal(middle.next.turn, "2");
  const last = await f.read(structuredClone(middle.next));
  assert.equal(last.next, null);
  assert.equal(last.skipped, 1);
  assert.deepEqual(last.gaps, []);
  assert.deepEqual(
    f.params("thread/items/list").map((p) => p.turnId),
    ["one"],
  );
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

test("missing completion time and exhausted item budget remain explicit gaps", async () => {
  const f = await setup({
    "thread/turns/list": () =>
      page(
        [
          turn("undated", { startedAt: at - 1, completedAt: null }),
          turn("too-long"),
          turn("ok"),
        ],
        null,
        "revision",
      ),
    "thread/items/list": ({ turnId, cursor, limit }) => {
      assert.equal(limit, 40);
      if (turnId === "ok") return page([{ turnId, item: input() }]);
      assert.equal(turnId, "too-long");
      return page(
        [{ turnId, item: input("不能发布一部分") }],
        String(Number(cursor) + 1),
      );
    },
  });
  const p = await f.read();
  assert.deepEqual(
    p.rows.map((r) => r.turnId),
    ["ok"],
  );
  assert.deepEqual(
    p.gaps.map((g) => [g.stage, g.code]),
    [
      ["thread/turns/list", "MISSING_TIME"],
      ["thread/items/list", "LIMIT"],
    ],
  );
  assert.ok(p.gaps.every((g) => g.locator.retry));
  assert.equal(p.totalKnown, false);
  assert.equal(p.duplicates, 0);
  assert.equal(f.params("thread/items/list").length, 65);
  f.reply["thread/items/list"] = ({ turnId, cursor }) =>
    page(
      [{ turnId, item: input() }],
      Number(cursor) === 63 ? null : String(Number(cursor) + 1),
    );
  assert.equal((await f.read(p.gaps[1].locator)).rows.length, 2);
});

test("only entirely verified text parts form one byte-bounded message", async () => {
  const text = (value, extra) => ({ type: "text", text: value, ...extra });
  const parts = [
    [text("合成 "), text("原话\n")],
    [text("x".repeat(8189)), text("文")],
    [text("x".repeat(8190)), text("文")],
    [text("合成"), text("内容", { forwarded: true })],
    [text("合成"), text("内容", { userId: "other" })],
    [text("合成"), text("内容", { textElements: [{}] })],
    [text("合成"), { type: "image" }],
    [text("合成"), text("\ud800")],
    [text("合成"), text("内容", { startedAtMs: cutoff })],
    [],
  ];
  const f = await setup({
    "thread/items/list": ({ turnId }) =>
      page(
        parts.map((content, i) => ({
          turnId,
          item: { ...input("ignored", String(i)), content },
        })),
      ),
  });
  const p = await f.read();
  assert.equal(p.rows.length, 2);
  assert.equal(p.rows[0].text, "合成 原话\n");
  assert.equal(Buffer.byteLength(p.rows[1].text), 8192);
  assert.equal(p.skipped, parts.length - 2);
  assert.deepEqual(p.gaps, []);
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

test("only a verified list supplies a host-only working directory, including on replay", async () => {
  const cwd = "/fixture/project";
  const f = await setup({
    "thread/list": ({ includedThreadIds }) =>
      page(
        (includedThreadIds ?? ["chat", "other"]).map((id) =>
          thread(id, { cwd }),
        ),
      ),
    "thread/items/list": ({ turnId }) =>
      page([{ turnId, item: { ...input(), cwd: "/forged" } }]),
  });
  const p = await f.read();
  const row = p.rows[0];
  assert.equal(row.cwd, cwd);
  assert.equal({ ...row }.cwd, undefined);
  assert.ok(!JSON.stringify(p).includes(cwd));
  const replay = await f.read({ ...row.locator, threads: ["chat"] });
  assert.equal(replay.rows[0].cwd, cwd);
  assert.equal((await f.read(p.next)).rows[0].cwd, cwd);
  for (const invalid of [
    undefined,
    false,
    "relative",
    "/bad\0path",
    "/a/../b",
  ]) {
    f.reply["thread/list"] = () => page([thread("chat", { cwd: invalid })]);
    const result = await f.read({ ...row.locator, threads: ["chat"], cwd });
    assert.ok(!Object.hasOwn(result.rows[0], "cwd"));
  }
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

test("oversized full turns shrink the page, preserve the replay boundary and isolate one unreadable turn", async () => {
  const ids = ["large", "huge", "last"];
  const f = await setup({
    "thread/turns/list": ({ cursor, limit, itemsView }) => {
      const i = Number(cursor || 0);
      const block = ids.slice(i, i + limit);
      const more =
        i + block.length < ids.length ? String(i + block.length) : null;
      if (itemsView === "notLoaded")
        return page(
          block.map((x) => turn(x)),
          more,
        );
      if (block.length > 1 || block[0] === "huge")
        throw new HistoryError("thread/turns/list", "LIMIT", "oversize");
      return page(
        block.map((x) => ({ ...full(x), id: x })),
        more,
      );
    },
  });
  const first = await f.read();
  assert.deepEqual(
    first.rows.map((x) => x.text),
    ["large"],
  );
  assert.equal(first.rows[0].locator.pageSize, 1);
  const again = await f.read({ ...first.rows[0].locator, threads: ["chat"] });
  assert.deepEqual(again.rows, first.rows);
  const middle = await f.read(first.next);
  assert.deepEqual(middle.rows, []);
  assert.equal(middle.gaps[0].code, "LIMIT");
  const last = await f.read(middle.next);
  assert.deepEqual(
    last.rows.map((x) => x.text),
    ["last"],
  );
  assert.equal(last.next, null);
});

import { resolveChoice, choiceLabel, pairRisk } from "../decisions.mjs";

test("V3.1 maps actual labels in lists, inline and table and rejects ambiguous discussion", () => {
  for (const q of [
    "如何处理？\nA）退回\nB）核对\nC）暂存",
    "何时复核？ A)退回, B)核对",
    "方案表\n|A|退回|\n|B|核对|",
    "选择\n- **A**：退回\n- **B**：核对",
  ])
    assert.equal(resolveChoice(q, "B").selected?.body, "核对");
  for (const q of [
    "没有问题",
    "问题\nB.第二\nA.第一",
    "问题\nA.重复\nB.重复",
    "题一\nA.1\nB.2\n题二\nA.1\nB.2",
    "\n> A)甲 B)乙",
    "~~~\nA)甲 B)乙\n~~~",
    "A.甲\nB.乙",
  ])
    assert.ok(resolveChoice(q, "A").gap, q);
  assert.equal(choiceLabel("选 A。"), "A");
  assert.equal(choiceLabel("B，除非失败"), undefined);
  assert.equal(pairRisk("是否批准推荐项？"), "approval");
  assert.equal(pairRisk("第 3 题"), "survey");
});

const final = (text, id = "q") => ({
  type: "agentMessage",
  id,
  phase: "final_answer",
  text,
});
const sampleQ = "如何处理？\nA. 退回\nB. 核对";
test("V3.1 only reopens an anchored preceding page by consent, checks question revision, and never serializes it", async () => {
  let question = sampleQ;
  const f = await setup({
    "thread/turns/list": ({ cursor }) =>
      cursor
        ? page([turn("two")], null, "r")
        : page([turn("one")], "next", "r"),
    "thread/items/list": ({ turnId }) =>
      page([{ turnId, item: turnId === "one" ? final(question) : input("B") }]),
  });
  const no = await f.read();
  const untouched = await f.read(no.next);
  assert.ok(!untouched.rows[0].pair);
  const open = await f.read(undefined, { context: true });
  assert.ok(open.next.prior);
  assert.ok(!JSON.stringify(open).includes("核对"));
  const next = await f.read(open.next, { context: true });
  const row = next.rows[0];
  assert.equal(row.pair.selected, "核对");
  assert.equal(row.pair.question, question);
  assert.ok(!JSON.stringify(next).includes("核对"));
  const pin = { ...row.locator, threads: ["chat"] };
  assert.equal(
    (await f.read(pin, { context: true })).rows[0].pair.anchor,
    row.pair.anchor,
  );
  question = question.replace("核对", "改题");
  const changed = await f.read(pin, { context: true });
  assert.ok(changed.gaps.length);
  assert.equal(changed.rows.length, 0);
});

test("V3.1 adjacent local choice cannot cross a withheld user input, repeated final or foreign agent", async () => {
  for (const [stream, ok] of [
    [[final(sampleQ), input("A")], true],
    [[final(sampleQ), final(sampleQ, "other"), input("A")], false],
    [[final(sampleQ), final("补充总结", "other"), input("A")], false],
    [[final(sampleQ), input("继续", "prev"), input("A")], false],
    [
      [
        final(sampleQ),
        { ...input("继续", "prev"), forwarded: true },
        input("A"),
      ],
      false,
    ],
    [[{ ...final(sampleQ), accountId: "other" }, input("A")], false],
    [[{ ...final(sampleQ), phase: "commentary" }, input("A")], false],
    [[final(sampleQ), input("A，除非还有问题")], false],
  ]) {
    const f = await setup({
      "thread/items/list": ({ turnId }) =>
        page(stream.map((item) => ({ turnId, item }))),
    });
    const result = await f.read(undefined, { context: true });
    assert.equal(!!result.rows.at(-1)?.pair, ok);
  }
});

test("Codex statistics project state metadata only, pin both partitions and reject link or wrong native ID", async (t) => {
  const { mkdir, mkdtemp, writeFile, symlink, rm, rename } =
    await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { DatabaseSync } = await import("node:sqlite");
  const { codexHistorySource } = await import("../history-source.mjs");
  const { scanJsonl } = await import("../transcript-scanner.mjs");
  const home = await mkdtemp(join(tmpdir(), "t6-codex-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, ".codex"),
    archive = join(root, "archived_sessions");
  const active = join(root, "sessions");
  await mkdir(active, { recursive: true });
  await mkdir(archive, { recursive: true });
  const name = (id) => "rollout-2024-01-02T12-00-00-" + id + ".jsonl";
  const db = new DatabaseSync(join(root, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,source TEXT,archived INTEGER,updated_at INTEGER,title TEXT,archived_at INTEGER)",
  );
  const add = db.prepare(
    "INSERT INTO threads VALUES(?, 'cli', ?, ?, '不准外露', ?)",
  );
  for (const id of ["current", "old", "internal", "wrong", "link"]) {
    add.run(
      id,
      +(id === "old"),
      id === "old" ? 10 : 20,
      id === "old" ? 10 : null,
    );
    if (id === "link") continue;
    const rows = [
      {
        type: "session_meta",
        payload: { id: id === "wrong" ? "another" : id },
      },
      {
        type: "event_msg",
        payload: { type: "user_message", message: "私密正文" },
      },
    ];
    await writeFile(
      join(id === "old" ? archive : active, name(id)),
      rows.map((row) => JSON.stringify(row) + "\n").join(""),
    );
  }
  db.close();
  await symlink(join(active, name("current")), join(active, name("link")));
  const source = codexHistorySource({
    home,
    isInternal: (id) => id === "internal",
  });
  const result = await source.list();
  assert.equal(result.sessions.length, 3);
  assert.ok(result.gaps.some((g) => g.code === "UNSAFE"));
  assert.doesNotMatch(
    JSON.stringify(result),
    /不准外露|私密|\.codex|rollout-|internal/,
  );
  const find = (id) => result.sessions.find((row) => row.id === id);
  assert.equal(find("current").at, 20000);
  assert.equal(find("old").at, null);
  assert.equal(find("old").archived, true);
  assert.equal(
    (await source.readRange(find("wrong"), { scanJsonl })).gaps[0].code,
    "IDENTITY",
  );
  assert.equal(
    (await source.readRange(find("old"), { scanJsonl })).rows[0].text,
    "私密正文",
  );
  await rename(root, root + "-previous");
  await mkdir(root);
  await assert.rejects(source.readRange(find("current"), { scanJsonl }), {
    code: "ACCOUNT_CHANGED",
  });
});
