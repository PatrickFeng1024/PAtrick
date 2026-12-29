import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import * as sdk from "@larksuiteoapi/node-sdk";
import { build } from "esbuild";
import { installFeishu } from "../feishu.mjs";
import { runtime } from "../runtime.mjs";
import { openJournal } from "../journal.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const appId = "cli_0123456789abcdef";
const appSecret = "synthetic-secret-do-not-log";
const owner = {
  open: "ou_self123",
  chat: "oc_owner123",
  tenant: "tenant_1234567",
};
const question = () => ({
  id: "question-1",
  revision: 2,
  title: "选择发布方式",
  options: [
    {
      id: "internal-one",
      title: "分批发布",
      pros: ["风险低", "容易回退"],
      cons: ["时间较长"],
      instruction: "private instruction A",
    },
    {
      id: "internal-two",
      title: "一次发布",
      pros: ["耗时少"],
      cons: ["回退较慢"],
      instruction: "private instruction B",
    },
  ],
});
const work = (fields = {}) => ({
  id: "W-104",
  rev: 1,
  generation: 3,
  status: "waiting",
  goal: "/Users/synthetic/private",
  agent: "do not send",
  question: question(),
  ...fields,
});
const buttons = (card) =>
  card.body.elements
    .flatMap((e) => (e.tag === "form" ? e.elements : [e]))
    .filter((e) => e.tag === "button");
const token = (sent, n = 0) => buttons(sent.card)[n].behaviors[0].value.key;
async function until(condition) {
  for (let i = 0; i < 80; i++) {
    if (condition()) return;
    await tick();
  }
  assert.fail("expected asynchronous transition");
}

// Use the installed SDK's real event normalization, token manager, create
// and patch serialization. The fake socket and HTTP adapter have no network.
async function setup(options = {}) {
  const records = options.records ?? new Map(),
    ops = new Set(),
    sockets = [],
    requests = [],
    sent = [],
    patched = [],
    drafts = [],
    replies = [],
    controls = [];
  let sequence = 0;
  const mock = {
    records,
    sent,
    patched,
    drafts,
    replies,
    controls,
    sockets,
    requests,
  };
  class WSClient {
    constructor(params) {
      this.options = params;
      sockets.push(this);
    }
    start({ eventDispatcher }) {
      this.dispatch = eventDispatcher;
      this.options.onReady();
    }
    close() {
      this.closed = true;
    }
  }
  const ctx = {
    api: {
      draft: async (args) => {
        drafts.push(args);
        if (mock.draft) return mock.draft(args);
        return ctx.save("work:" + args.id, {
          id: args.id,
          goal: args.text,
          projectId: args.projectId,
          status: "draft",
          roots: [],
        });
      },
      reply: async (args) => {
        replies.push(args);
        return mock.reply?.(args);
      },
      control: async (args) => {
        controls.push(args);
      },
    },
    views: [],
    dispose: [],
    changed() {},
    caps: { platform: "darwin", secure: true },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from([...text].reverse().join("")),
      decryptString: (bytes) => [...bytes.toString()].reverse().join(""),
    },
    feishuSdk: {
      ...sdk,
      WSClient,
      defaultHttpInstance: {
        async request(req) {
          const url = new URL(req.url);
          assert.equal(url.origin, "https://open.feishu.cn");
          assert.equal(req.maxRedirects, 0);
          assert.equal(req.signal.aborted, false);
          requests.push(url.pathname);
          if (url.pathname.endsWith("/tenant_access_token/internal")) {
            assert.equal(req.data.app_secret, appSecret);
            return {
              code: 0,
              tenant_access_token: "synthetic-access",
              expire: 7200,
            };
          }
          assert.equal(req.headers.Authorization, "Bearer synthetic-access");
          if (
            req.method === "POST" &&
            url.pathname === "/open-apis/im/v1/messages"
          ) {
            assert.equal(req.params.receive_id_type, "chat_id");
            assert.equal(req.data.receive_id, owner.chat);
            assert.equal(req.data.msg_type, "interactive");
            const item = {
              message: "om_" + (sent.length + 1),
              card: JSON.parse(req.data.content),
            };
            sent.push(item);
            if (mock.failPost) throw Error(appSecret);
            return {
              code: 0,
              data: { chat_id: owner.chat, message_id: item.message },
            };
          }
          assert.equal(req.method, "PATCH");
          const item = {
            message: url.pathname.split("/").at(-1),
            card: JSON.parse(req.data.content),
          };
          patched.push(item);
          return mock.failPatch ? { code: 999, msg: appSecret } : { code: 0 };
        },
      },
    },
    db: {
      get: (key) => records.get(key),
      all: (prefix) =>
        [...records].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v),
    },
    async save(key, row, expected = 0, op) {
      await tick();
      if (
        mock.readonly ||
        (records.get(key)?.rev ?? 0) !== expected ||
        (op && ops.has(op))
      )
        throw Error("conflict");
      if (op) ops.add(op);
      const stored = structuredClone({ ...row, rev: expected + 1 });
      records.set(key, stored);
      return stored;
    },
    ...options.ctx,
  };
  const host = options.runtime
    ? await runtime({
        ...options.runtime,
        changed() {},
        feishuSdk: ctx.feishuSdk,
        safeStorage: ctx.safeStorage,
        caps: ctx.caps,
      })
    : null;
  const mobile = (data) => (host?.api ?? ctx.api).mobile(data);
  const state = () => (host ? host.api.snapshot() : ctx.views[0]()).mobile;
  const socket = () => sockets.at(-1);
  const emit = (type, body, header = {}, ws = socket()) =>
    ws.dispatch.invoke(
      {
        schema: "2.0",
        header: {
          event_type: type,
          event_id: "ev_" + ++sequence,
          tenant_key: owner.tenant,
          app_id: appId,
          ...header,
        },
        event: body,
      },
      { needCheck: false },
    );
  const pair = (code = state().code, patch = {}, header = {}) =>
    emit(
      "im.message.receive_v1",
      {
        sender: {
          sender_type: "user",
          tenant_key: owner.tenant,
          sender_id: { open_id: owner.open },
        },
        message: {
          message_id: "om_pair",
          message_type: "text",
          chat_type: "p2p",
          chat_id: owner.chat,
          content: JSON.stringify({ text: code }),
        },
        ...patch,
      },
      header,
    );
  const dm = (text, { header, sender, message, ws } = {}) =>
    emit(
      "im.message.receive_v1",
      {
        sender: {
          sender_type: "user",
          tenant_key: owner.tenant,
          sender_id: { open_id: owner.open },
          ...sender,
        },
        message: {
          message_id: "om_dm_" + ++sequence,
          create_time: String(Date.now()),
          message_type: "text",
          chat_type: "p2p",
          chat_id: owner.chat,
          content: JSON.stringify({ text }),
          ...message,
        },
      },
      header,
      ws,
    );
  const click = (item, key = token(item), patch = {}, header = {}, ws) =>
    emit(
      "card.action.trigger",
      {
        operator: { open_id: owner.open, tenant_key: owner.tenant },
        context: { open_chat_id: owner.chat, open_message_id: item.message },
        action: { tag: "button", value: { key } },
        ...patch,
      },
      header,
      ws,
    );
  const connect = () => mobile({ action: "connect", appId, appSecret });
  const probe = () => mobile({ action: "test", candidate: state().candidate });
  const configure = (mode) =>
    mobile({ action: "configure", mode, rev: state().rev });
  const bind = async (mode = "cards") => {
    await connect();
    await pair();
    await probe();
    await click(sent.at(-1));
    await until(() => state().stage === "verified");
    if (mode !== "off") await configure(mode);
  };
  const update = async (w) => {
    records.set("work:" + w.id, w);
    await ctx.onWork(w);
  };
  if (!host) await installFeishu(ctx);
  return Object.assign(mock, {
    host,
    ctx,
    state,
    mobile,
    socket,
    pair,
    dm,
    click,
    connect,
    probe,
    configure,
    bind,
    update,
    close: () => (host ? host.close() : ctx.dispose[0]()),
  });
}

test("no network or credentials before explicit connect, no insecure storage fallback", async () => {
  const h = await setup();
  assert.equal(h.sockets.length, 0);
  await h.update(work());
  assert.equal(h.requests.length, 0);
  await assert.rejects(
    h.mobile({ action: "connect", appId: "cli_invalid", appSecret }),
  );
  await assert.rejects(h.mobile({ action: "callback" }));
  h.ctx.caps.platform = "linux";
  h.ctx.safeStorage.getSelectedStorageBackend = () => "basic_text";
  await assert.rejects(h.connect());
  assert.equal(h.state().secure, false);
  assert.equal(h.sockets.length, 0);
});

test("one-time DM pairing, desktop recipient check, test send + owner click + patch required", async () => {
  const h = await setup();
  await h.connect();
  const { code } = h.state();
  assert.match(code, /^[A-F0-9]{16}$/);
  await h.pair("wrong");
  await h.pair(code, {}, { app_id: "cli_other" });
  await h.pair(code, {}, { tenant_key: "other" });
  await h.pair(code, {
    message: {
      message_id: "om_group",
      chat_type: "group",
      chat_id: owner.chat,
      message_type: "text",
      content: JSON.stringify({ text: code }),
    },
  });
  await h.pair(code, {
    sender: {
      sender_type: "app",
      tenant_key: owner.tenant,
      sender_id: { open_id: owner.open },
    },
  });
  assert.equal(h.state().stage, "pairing");
  await h.pair();
  const candidate = h.state().candidate;
  await h.pair(code, {
    sender: {
      sender_type: "user",
      tenant_key: owner.tenant,
      sender_id: { open_id: "ou_other" },
    },
  });
  assert.equal(h.state().candidate, candidate);
  assert.equal(h.state().code, undefined);
  assert.equal(h.sent.length, 0);
  await assert.rejects(h.mobile({ action: "test", candidate: "wrong" }));
  await h.probe();
  const probe = h.sent[0];
  assert.equal(h.state().configured, false);
  await h.update(work());
  assert.equal(h.sent.length, 1);
  await h.click(probe, undefined, { operator: { open_id: "other" } });
  await h.click(probe, "wrong");
  assert.equal(h.patched.length, 0);
  h.failPatch = true;
  await h.click(probe);
  await until(() => h.state().stage === "candidate");
  assert.equal(h.state().configured, false);
  h.failPatch = false;
  await h.probe();
  await h.click(probe);
  assert.equal(h.state().stage, "testing");
  await h.click(h.sent[1]);
  await until(() => h.state().stage === "verified");
  assert.equal(h.state().mode, "off");
  await h.update(work());
  assert.equal(h.sent.length, 2);
  assert.ok(h.records.get("feishu:binding").sealed);
  const visible = JSON.stringify([
    h.state(),
    [...h.records],
    h.sent,
    h.patched,
  ]);
  for (const value of [code, appSecret, owner.open, owner.chat, owner.tenant])
    assert.ok(!visible.includes(value));
  await h.close();
});

test("two complete options, opaque IDs, exact reply contract, first click wins", async () => {
  const h = await setup();
  await h.bind();
  const w = work();
  await h.update(w);
  await h.update(w);
  assert.equal(h.sent.length, 2);
  const item = h.sent[1],
    body = JSON.stringify(item.card);
  assert.equal(buttons(item.card).length, 3);
  for (const o of w.question.options) {
    for (const field of [o.title, ...o.pros, ...o.cons])
      assert.ok(body.includes(field));
    for (const field of [o.id, o.instruction, w.goal, w.agent, w.question.id])
      assert.ok(!body.includes(field));
  }
  await h.pair("选择 B");
  assert.equal(h.replies.length, 0);
  const clicks = await Promise.all([
    h.click(item),
    h.click(item, token(item, 1)),
  ]);
  assert.equal(clicks.filter((c) => c.toast.type === "success").length, 1);
  assert.deepEqual(h.replies, [
    {
      id: w.id,
      generation: 3,
      questionId: "question-1",
      revision: 2,
      optionId: "internal-one",
      channel: "feishu",
    },
  ]);
  await h.click(item);
  assert.equal(h.replies.length, 1);
  await until(() => h.patched.length === 2);
  assert.equal(buttons(h.patched[1].card).length, 0);
  await h.close();
});

test("mismatched app, tenant, open ID, chat, message, event and forged action cannot decide", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  for (const header of [
    { app_id: "other" },
    { tenant_key: "other" },
    { event_id: "" },
  ])
    await h.click(item, undefined, {}, header);
  for (const patch of [
    { operator: { open_id: "ou_other" } },
    { operator: { open_id: owner.open, tenant_key: "other" } },
    { context: { open_message_id: item.message, open_chat_id: "oc_other" } },
    { context: { open_chat_id: owner.chat, open_message_id: "other" } },
    { action: { tag: "button", value: { optionId: "internal-two" } } },
  ])
    await h.click(item, undefined, patch);
  await h.click(item, "wrong");
  assert.equal(h.replies.length, 0);
  const text = "  先验证样例\n再发布。  ";
  const form = (answer) =>
    h.click(item, undefined, {
      action: {
        tag: "button",
        value: { key: token(item, 2) },
        form_value: { answer },
      },
    });
  await form(" ");
  await form("a".repeat(8001));
  assert.equal(h.replies.length, 0);
  await form(text);
  assert.equal(h.replies[0].text, text);
  assert.ok(!("optionId" in h.replies[0]));
  assert.ok(!JSON.stringify([...h.records]).includes("先验证样例"));
  await h.close();
});

test("unsafe or incomplete terms remove every business field and button, consent can shrink", async () => {
  const h = await setup();
  await h.bind();
  for (const value of [
    "",
    "/Users/foo/key",
    "C:\\data\\doc",
    "api key",
    "\u0060\u0060\u0060code",
    "https://example.org",
    "申请权限",
    "sk-secret",
    "alice@example.org",
  ]) {
    const w = work({ id: "W-" + h.sent.length });
    w.question.options[1].cons = [value];
    await h.update(w);
    const item = h.sent.at(-1);
    assert.equal(buttons(item.card).length, 0);
    assert.doesNotMatch(JSON.stringify(item.card), /发布|W-|Users/);
  }
  await h.update(work({ allowOutbound: false }));
  const before = h.sent.length;
  await h.configure("notice");
  await h.update(work());
  assert.equal(h.sent.length, before + 1);
  assert.equal(buttons(h.sent.at(-1).card).length, 0);
  assert.doesNotMatch(JSON.stringify(h.sent.at(-1)), /W-104|发布/);
  await h.configure("off");
  await h.update(work({ status: "done" }));
  assert.equal(h.sent.length, before + 1);
  await h.close();
});

test("pairing expires, old session callbacks and stale recipient confirmations are ignored", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const h = await setup();
  await h.connect();
  await h.pair();
  const { candidate } = h.state();
  t.mock.timers.tick(600001);
  assert.equal(h.state().stage, "idle");
  await h.connect();
  await h.pair();
  await assert.rejects(h.mobile({ action: "test", candidate }));
  assert.equal(h.sent.length, 0);
  await h.close();
});

test("frozen generation, revision, decision contents, and desktop winner invalidate old actions", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  for (const w of [
    work({ generation: 4 }),
    work({ status: "done" }),
    work({ question: { ...question(), id: "q2" } }),
    work({ question: { ...question(), revision: 3 } }),
    work({ allowFeishu: false }),
    work(),
  ]) {
    if (
      w.status === "waiting" &&
      w.question.revision === 2 &&
      w.question.id === "question-1" &&
      w.generation === 3 &&
      w.allowFeishu !== false
    )
      w.question.options[1].cons = ["需要长时间回退"];
    h.records.set("work:" + w.id, w);
    await h.click(item);
  }
  assert.equal(h.replies.length, 0);
  await h.update(work({ generation: 4 }));
  const next = h.sent.at(-1);
  assert.notEqual(next.message, item.message);
  await h.click(item);
  assert.equal(h.replies.length, 0);
  h.reply = async () => {
    throw Error("desktop won");
  };
  const result = await h.click(next);
  assert.equal(result.toast.type, "warning");
  await h.click(next);
  assert.equal(h.replies.length, 1);
  await h.close();
});

test("offline updates reconcile latest state, control buttons call only pause and resume", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const waiting = h.sent.at(-1);
  h.socket().options.onReconnecting();
  await h.update(work({ status: "paused" }));
  await h.update(work({ status: "active", generation: 5 }));
  await h.click(waiting);
  assert.equal(h.replies.length, 0);
  assert.equal(h.sent.length, 2);
  h.socket().options.onReconnected();
  await until(() => h.sent.length === 3);
  const active = h.sent.at(-1);
  await until(() =>
    [...h.records.values()].some((v) => v.message === active.message),
  );
  assert.equal(h.patched.at(-1).message, waiting.message);
  const header = { event_id: "stable_event" };
  await h.click(active, undefined, {}, header);
  await h.update(work({ status: "paused", generation: 5 }));
  const paused = h.sent.at(-1);
  await h.click(paused, undefined, {}, header);
  assert.equal(h.controls.length, 1);
  await h.click(paused);
  assert.deepEqual(h.controls, [
    { id: "W-104", action: "pause" },
    { id: "W-104", action: "resume" },
  ]);
  await h.update(work({ status: "done", generation: 5 }));
  assert.equal(buttons(h.sent.at(-1).card).length, 0);
  assert.match(JSON.stringify(h.sent.at(-1)), /已完成/);
  await h.close();
});

test("connection restore uses encrypted configuration; replay, revoked cards and old sockets fail closed", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  await h.close();
  assert.equal(h.socket().closed, true);
  const restored = await setup({ records: h.records, ctx: { restored: true } });
  assert.equal(restored.sockets.length, 0);
  await restored.close();
  const next = await setup({ records: h.records });
  assert.equal(next.state().mode, "cards");
  await next.click(item, undefined, {}, {}, h.socket());
  assert.equal(h.replies.length, 0);
  await next.click(item);
  assert.equal(next.replies.length, 1);
  await next.update(work({ id: "W-222" }));
  const fresh = next.sent.at(-1);
  const oldSocket = next.socket();
  await next.mobile({ action: "revoke" });
  assert.equal(next.state().configured, false);
  assert.equal(oldSocket.closed, true);
  await next.click(fresh);
  assert.equal(next.replies.length, 1);
  await next.bind();
  await next.click(fresh, undefined, {}, {}, oldSocket);
  await next.click(fresh);
  assert.equal(next.replies.length, 1);
  await next.close();
});

test("uncertain send never replays; a failed callback patch is retried as read-only on reconnect", async () => {
  const h = await setup();
  await h.bind();
  h.failPost = true;
  await h.update(work());
  assert.ok(!h.state().issue.includes(appSecret));
  assert.ok(h.state().issue);
  h.failPost = false;
  h.socket().options.onReconnected();
  await h.update(work());
  assert.equal(h.sent.length, 2);
  await h.update(work({ id: "W-222" }));
  const item = h.sent.at(-1);
  h.failPatch = true;
  await h.click(item);
  await until(() => h.patched.length === 2);
  await tick();
  h.failPatch = false;
  h.socket().options.onReconnected();
  await until(() => h.patched.length === 3);
  assert.equal(h.patched.at(-1).message, item.message);
  assert.equal(buttons(h.patched.at(-1).card).length, 0);
  await h.click(item);
  assert.equal(h.replies.length, 1);
  await h.close();
});

test("revocation during callback claim and journal write failure cannot submit", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  h.readonly = true;
  await h.click(item);
  assert.equal(h.replies.length, 0);
  h.readonly = false;
  const pending = h.click(item);
  await h.mobile({ action: "revoke" });
  await pending;
  assert.equal(h.replies.length, 0);
  await h.close();
});

test("React 19 automatic JSX builds for the sandboxed desktop renderer without Node SDK", async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../Feishu.jsx", import.meta.url))],
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    write: false,
    metafile: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  assert.ok(result.outputFiles[0].contents.length > 0);
  assert.ok(
    !Object.keys(result.metafile.inputs).some((name) =>
      name.includes("node-sdk"),
    ),
  );
});

test("a replaced card with a failed PATCH is still closed after restart without creating a duplicate", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const old = h.sent.at(-1);
  h.failPatch = true;
  await h.update(work({ question: { ...question(), revision: 3 } }));
  const current = h.sent.at(-1);
  assert.notEqual(old.message, current.message);
  await h.click(old);
  assert.equal(h.replies.length, 0);
  await h.close();
  const next = await setup({ records: h.records });
  await until(() => next.patched.length === 1);
  assert.equal(next.patched[0].message, old.message);
  assert.equal(buttons(next.patched[0].card).length, 0);
  assert.equal(next.sent.length, 0);
  await next.click(current);
  assert.equal(next.replies[0].revision, 3);
  await next.close();
});

test("corrupt or unavailable credential store never opens a socket; revocation still works", async () => {
  const h = await setup();
  await h.bind();
  await h.close();
  for (const available of [true, false]) {
    const next = await setup({
      records: new Map(h.records),
      ctx: {
        safeStorage: {
          isEncryptionAvailable: () => available,
          decryptString() {
            throw Error(appSecret);
          },
        },
      },
    });
    assert.equal(next.sockets.length, 0);
    assert.equal(next.state().configured, true);
    await assert.rejects(
      next.mobile({ action: "retry" }),
      (e) => !e.message.includes(appSecret),
    );
    assert.ok(!JSON.stringify(next.state()).includes(appSecret));
    await next.mobile({ action: "revoke" });
    assert.equal(next.state().configured, false);
    await next.close();
  }
});

test("outbound policy is rechecked after tenant token acquisition before sending work", async () => {
  const h = await setup();
  await h.bind();
  const original = h.ctx.feishuSdk.defaultHttpInstance.request;
  h.ctx.feishuSdk.defaultHttpInstance.request = async (req) => {
    const response = await original(req);
    if (req.url.endsWith("/tenant_access_token/internal"))
      h.records.set("work:W-104", work({ allowOutbound: false }));
    return response;
  };
  await h.update(work());
  assert.equal(h.sent.length, 1);
  assert.equal(
    h.requests.at(-1),
    "/open-apis/auth/v3/tenant_access_token/internal",
  );
  await h.close();
});

test("an earlier permission scope cannot decide after disabling and re-enabling detailed cards", async () => {
  const h = await setup();
  await h.bind();
  const rev = h.state().rev;
  await h.update(work());
  const item = h.sent.at(-1);
  await h.configure("off");
  await assert.rejects(h.mobile({ action: "configure", mode: "cards", rev }));
  await h.configure("cards");
  await h.click(item);
  assert.equal(h.replies.length, 0);
  await h.update(work());
  const current = h.sent.at(-1);
  assert.notEqual(current.message, item.message);
  await h.click(current);
  assert.equal(h.replies.length, 1);
  await h.close();
});

test("discovery is restricted to Feishu HTTPS and returned socket endpoints must use trusted WSS", async () => {
  const h = await setup();
  let calls = 0;
  let target = "wss://open.feishu.cn/ws/v2";
  h.ctx.feishuSdk.defaultHttpInstance.request = async (req) => {
    calls++;
    assert.equal(req.maxRedirects, 0);
    return { code: 0, data: { URL: target } };
  };
  await h.connect();
  const { httpInstance } = h.socket().options;
  const url = "https://open.feishu.cn/callback/ws/endpoint";
  await assert.rejects(
    httpInstance.request({ url: "http://open.feishu.cn/callback/ws/endpoint" }),
  );
  await assert.rejects(
    httpInstance.request({ url: "https://other.invalid/callback/ws/endpoint" }),
  );
  assert.equal(calls, 0);
  await httpInstance.request({ url });
  for (target of [
    "ws://open.feishu.cn/ws",
    "wss://open.feishu.cn.other.invalid/ws",
    "wss://open.feishu.cn:1234/ws",
  ])
    await assert.rejects(httpInstance.request({ url }));
  await h.close();
  await assert.rejects(httpInstance.request({ url }));
  assert.equal(calls, 4);
});

test("slow core receives a single command and the callback only acknowledges receipt", async (t) => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  h.reply = () => pending.promise;
  const result = h.click(item);
  await until(() => h.replies.length === 1);
  t.mock.timers.tick(1900);
  assert.equal((await result).toast.type, "info");
  await h.click(item);
  assert.equal(h.replies.length, 1);
  pending.resolve();
  await until(() => h.patched.length === 2);
  await h.close();
});

test("simultaneous redelivery of the same SDK event cannot share a successful journal receipt", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  const save = h.ctx.save;
  const inflight = new Map();
  h.ctx.save = (key, row, expected, op) => {
    if (!op) return save(key, row, expected, op);
    if (!inflight.has(op)) inflight.set(op, save(key, row, expected, op));
    return inflight.get(op);
  };
  const deliver = () =>
    h.click(item, undefined, {}, { event_id: "redelivery" });
  await Promise.all([deliver(), deliver(), deliver()]);
  assert.equal(h.replies.length, 1);
  await h.close();
});

test("new goal creates one unscoped draft, preserving text without forwarding it or starting anything", async () => {
  const h = await setup();
  await h.bind();
  const unauthorized = [];
  for (const name of [
    "pick",
    "project",
    "preview",
    "submit",
    "confirm",
    "accept",
    "deliver",
    "history",
  ])
    h.ctx.api[name] = async (args) => unauthorized.push([name, args]);
  const text =
    '  合成草稿\n{"projectId":"fake","roots":["/synthetic"],"confirm":true}  ';
  await h.dm("新目标：" + text);
  assert.equal(h.drafts.length, 1);
  const { id } = h.drafts[0];
  assert.match(
    id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.deepEqual(h.drafts[0], { id, text, projectId: null });
  assert.equal(h.records.get("work:" + id).status, "draft");
  assert.equal(h.records.get("work:" + id).goal, text);
  assert.equal(h.sent.length, 2);
  assert.match(JSON.stringify(h.sent[1]), /草稿.*尚未开始/);
  assert.equal(buttons(h.sent[1].card).length, 0);
  assert.doesNotMatch(
    JSON.stringify([h.sent, h.state(), h.ctx.db.all("feishu:")]),
    /合成草稿|synthetic|projectId/,
  );
  await h.dm("/goal next example");
  assert.equal(h.drafts[1].text, "next example");
  assert.notEqual(h.drafts[1].id, id);
  assert.deepEqual([...unauthorized, ...h.replies, ...h.controls], []);
  await h.close();
});

test("only current owner, matching app, tenant, p2p, user and original standalone text can issue commands", async () => {
  const h = await setup();
  await h.connect();
  await h.pair();
  await h.dm("新目标 提前发送");
  await h.probe();
  await h.dm("进度");
  const first = h.socket();
  await h.click(h.sent[0]);
  await until(() => h.state().stage === "verified");
  await h.dm("/goal disabled");
  await h.dm("进度");
  await h.configure("notice");
  await h.dm("/goal notice");
  await h.dm("进度");
  await h.configure("cards");
  for (const patch of [
    { ws: first },
    { header: { app_id: "cli_other" } },
    { header: { event_id: "" } },
    {
      header: { tenant_key: "elsewhere" },
      sender: { tenant_key: "elsewhere" },
    },
    { sender: { sender_id: { open_id: "ou_other" } } },
    { sender: { sender_type: "app" } },
    { sender: { tenant_key: "other" } },
    { message: { chat_id: "oc_other" } },
    { message: { chat_type: "group" } },
    { message: { message_type: "post" } },
    { message: { message_id: "" } },
    { message: { parent_id: "om_old" } },
    { message: { root_id: "om_old" } },
    { message: { thread_id: "thread" } },
    { message: { mentions: [{ key: "@someone" }] } },
    { message: { content: "{" } },
    { message: { create_time: "1" } },
    { message: { create_time: "invalid" } },
  ]) {
    await h.dm("新目标 合成测试", patch);
    await h.dm("查进度", patch);
  }
  for (const text of [
    "选择 A",
    "进度 /synthetic",
    "进度 abc 分享给别人",
    "请执行新目标 整理",
    "新目标",
    "新目标   ",
    "/goal " + "x".repeat(8001),
    "新目标 a\0b",
    "/share W-104",
    "/confirm",
    "/progress *",
  ])
    await h.dm(text);
  h.socket().options.onReconnecting();
  await h.dm("/goal offline");
  await h.dm("/progress");
  assert.equal(h.sent.length, 1);
  assert.equal(h.drafts.length, 0);
  assert.equal(h.replies.length, 0);
  assert.equal(h.ctx.db.all("feishu:command:").length, 0);
  await h.close();
});

test("delivery replay cannot duplicate drafts or repurpose an earlier event after reconnect or restart", async () => {
  const h = await setup();
  await h.bind();
  const binding = {
    header: { event_id: "event_goal" },
    message: { message_id: "om_goal" },
  };
  const run = () => h.dm("/goal keep one", binding);
  await Promise.all([run(), run(), run()]);
  await h.dm("/goal changed", { message: binding.message });
  await h.dm("/goal same event", { header: binding.header });
  h.socket().options.onReconnecting();
  h.socket().options.onReconnected();
  await run();
  assert.equal(h.drafts.length, 1);
  assert.equal(h.sent.length, 2);
  await h.close();
  const next = await setup({ records: h.records });
  await next.dm("/goal changed again", binding);
  assert.equal(next.drafts.length, 0);
  assert.equal(next.sent.length, 0);
  await next.close();
});

test("progress only uses approved IDs and live statuses, never the question, goals, agents or other work", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  h.records.set(
    "work:W-104",
    work({ status: "done", results: [{ text: "SYNTHETIC RESULT" }] }),
  );
  h.records.set("work:never-shared", work({ id: "never-shared" }));
  await h.update(work({ id: "generic-only", question: null }));
  await h.update(work({ id: "denied", allowOutbound: false }));
  await h.dm("查进度 W-104");
  const result = h.sent.at(-1).card;
  assert.equal(buttons(result).length, 0);
  assert.match(JSON.stringify(result), /W-104 · 已完成/);
  assert.doesNotMatch(
    JSON.stringify(result),
    /发布|RESULT|private|send|internal|Users|generic-only|denied|never-shared/,
  );
  const prefix = h.sent.length;
  for (const id of ["missing", "never-shared", "denied", "generic-only"])
    await h.dm("/progress " + id);
  for (const { card } of h.sent.slice(prefix)) {
    assert.equal(buttons(card).length, 0);
    assert.match(JSON.stringify(card), /暂无可显示/);
    assert.doesNotMatch(
      JSON.stringify(card),
      /missing|never-shared|denied|generic-only/,
    );
  }
  await h.dm("进度");
  assert.deepEqual(h.sent.at(-1).card, result);
  for (let i = 1; i <= 7; i++)
    await h.update(work({ id: "W-" + i, status: "active" }));
  await h.dm("/progress");
  assert.equal(h.sent.at(-1).card.body.elements.length, 5);
  await h.configure("off");
  await h.configure("cards");
  await h.dm("进度");
  assert.match(JSON.stringify(h.sent.at(-1).card), /暂无可显示/);
  await h.close();
});

test("journal failure, revocation during a claim, or a failed draft cannot produce a success receipt", async () => {
  const h = await setup();
  await h.bind();
  h.readonly = true;
  await h.dm("新目标 本机失败");
  assert.equal(h.drafts.length, 0);
  h.readonly = false;
  h.draft = async () => {
    throw Error(appSecret);
  };
  await h.dm("新目标 测试草稿");
  assert.equal(h.drafts.length, 1);
  assert.match(h.state().issue, /草稿/);
  assert.ok(!h.state().issue.includes(appSecret));
  const pending = h.dm("新目标 撤销途中");
  await h.mobile({ action: "revoke" });
  await pending;
  assert.equal(h.drafts.length, 1);
  assert.equal(h.sent.length, 1);
  await h.close();
});

test("progress permission is rechecked after token refresh, without exposing a revoked status", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  await h.close();
  const next = await setup({ records: h.records });
  const request = next.ctx.feishuSdk.defaultHttpInstance.request;
  next.ctx.feishuSdk.defaultHttpInstance.request = async (req) => {
    const response = await request(req);
    if (req.url.endsWith("/tenant_access_token/internal"))
      next.records.set("work:W-104", work({ allowFeishu: false }));
    return response;
  };
  await next.dm("进度 W-104");
  assert.equal(next.sent.length, 0);
  assert.equal(next.requests.length, 1);
  await next.close();
});

test("reconnect retires archived, stopped, removed and returned-to-draft cards, never sending a new work reminder", async () => {
  const h = await setup();
  await h.bind();
  for (const id of ["archived", "stopped", "removed", "draft", "restricted"])
    await h.update(work({ id }));
  const old = h.sent.slice(1);
  h.socket().options.onReconnecting();
  h.records.set("work:archived", work({ id: "archived", archived: true }));
  h.records.set("work:stopped", work({ id: "stopped", status: "stopped" }));
  h.records.delete("work:removed");
  h.records.set("work:draft", { id: "draft", status: "draft" });
  h.records.set(
    "work:restricted",
    work({ id: "restricted", allowOutbound: false }),
  );
  h.socket().options.onReconnected();
  for (const item of old) await h.click(item);
  await until(() =>
    h.ctx.db
      .all("feishu:card:")
      .every((r) => ["closed", "blocked"].includes(r.state)),
  );
  assert.deepEqual(
    h.patched
      .slice(1)
      .map((x) => x.message)
      .sort(),
    old
      .slice(0, 4)
      .map((x) => x.message)
      .sort(),
  );
  for (const { card } of h.patched.slice(1)) {
    assert.equal(buttons(card).length, 0);
    assert.doesNotMatch(
      JSON.stringify(card),
      /archived|stopped|removed|draft|发布|private/,
    );
  }
  assert.equal(h.sent.length, 6);
  assert.equal(h.replies.length, 0);
  await h.close();
});

test("reconnect replaces a stale question from the current journal and removes controls for local-only phases", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const first = h.sent.at(-1);
  h.socket().options.onReconnecting();
  h.records.set(
    "work:W-104",
    work({ question: { ...question(), revision: 4 } }),
  );
  h.socket().options.onReconnected();
  await h.click(first);
  await until(() =>
    h.ctx.db
      .all("feishu:card:")
      .some((row) => row.message && row.message !== first.message),
  );
  const replacement = h.sent.at(-1);
  assert.equal(h.patched.at(-1).message, first.message);
  assert.equal(buttons(replacement.card).length, 3);
  await h.click(first);
  assert.equal(h.replies.length, 0);
  await h.update(
    work({ phase: "confirm", question: { ...question(), revision: 4 } }),
  );
  await h.click(replacement);
  assert.equal(h.replies.length, 0);
  assert.equal(buttons(h.sent.at(-1).card).length, 0);
  await h.update(work({ status: "paused", uncertain: true }));
  assert.equal(buttons(h.sent.at(-1).card).length, 0);
  await h.close();
});

test("archiving offline permanently invalidates the card even if the same version is restored before reconnect", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const old = h.sent.at(-1);
  h.socket().options.onReconnecting();
  await h.update(work({ archived: true }));
  assert.equal(h.ctx.db.all("feishu:card:")[0].state, "retiring");
  h.records.set("work:W-104", work());
  h.socket().options.onReconnected();
  await h.click(old);
  await until(() => h.ctx.db.all("feishu:card:")[0].state === "closed");
  assert.equal(h.patched.at(-1).message, old.message);
  assert.equal(buttons(h.patched.at(-1).card).length, 0);
  assert.equal(h.replies.length, 0);
  await h.close();
});

test("a slow progress response does not block acknowledgement and is not replayed", async (t) => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const pending = Promise.withResolvers();
  let calls = 0;
  const request = h.ctx.feishuSdk.defaultHttpInstance.request;
  h.ctx.feishuSdk.defaultHttpInstance.request = async (req) => {
    calls++;
    await pending.promise;
    return request(req);
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const event = { message: { message_id: "om_delayed_progress" } };
  const delivery = h.dm("/progress", event);
  await until(() => calls === 1);
  t.mock.timers.tick(1900);
  await delivery;
  await h.dm("/progress", event);
  assert.equal(h.sent.length, 2);
  pending.resolve();
  await until(() => h.sent.length === 3);
  assert.equal(calls, 1);
  await h.close();
});

test("unlock resumes a sealed binding once, never before consent or after revocation or restore", async () => {
  const first = await setup();
  await first.bind();
  await first.update(work());
  const item = first.sent.at(-1);
  await first.close();
  for (const restored of [true, false]) {
    const caps = { secure: false, platform: "darwin" };
    const h = await setup({
      records: new Map(first.records),
      ctx: { caps, restored },
    });
    let reads = 0;
    const decrypt = h.ctx.safeStorage.decryptString;
    h.ctx.safeStorage.decryptString = (data) => {
      reads++;
      return decrypt(data);
    };
    const resume = () => h.mobile({ action: "resume" });
    await resume();
    assert.equal(reads, 0);
    assert.equal(h.sockets.length, 0);
    caps.secure = true;
    await Promise.all([resume(), resume()]);
    assert.equal(reads, restored ? 0 : 1);
    assert.equal(h.sockets.length, restored ? 0 : 1);
    if (!restored) {
      assert.equal(h.state().mode, "cards");
      assert.equal(h.sent.length, 0);
      await h.click(item);
      assert.equal(h.replies.length, 1);
    }
    await h.mobile({ action: "revoke" });
    await resume();
    assert.equal(h.sockets.length, restored ? 0 : 1);
    await h.close();
  }
});

test("offline changes burn old authority even when the exact question returns before reconnect", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  h.socket().options.onReconnecting();
  await h.update(work({ status: "done", question: null }));
  const row = h.ctx.db.all("feishu:card:")[0];
  assert.equal(row.state, "retiring");
  assert.deepEqual(row.keys, {});
  assert.equal(h.patched.length, 1);
  await h.update(work());
  h.socket().options.onReconnected();
  await h.click(item);
  assert.equal(h.replies.length, 0);
  await until(() => h.patched.length === 2);
  assert.equal(buttons(h.patched.at(-1).card).length, 0);
  await h.close();
});

test("offline desktop decision survives PATCH failure and restart with a safe, read-only outcome", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const old = h.sent.at(-1);
  h.socket().options.onReconnecting();
  await h.update(
    work({
      status: "done",
      generation: 4,
      question: null,
      decisions: [
        { ...question(), channel: "desktop", answer: "private answer" },
        { ...question(), revision: 3, channel: "feishu", answer: "later" },
      ],
    }),
  );
  h.failPatch = true;
  h.socket().options.onReconnected();
  await until(() => h.ctx.db.all("feishu:card:")[0].message !== old.message);
  await until(() => h.ctx.db.all("feishu:card:")[0].state === "sent");
  assert.equal(h.sent.length, 3);
  assert.equal(buttons(h.sent.at(-1).card).length, 0);
  await h.close();
  const next = await setup({ records: h.records });
  await until(() => next.patched.length === 1);
  const { message, card } = next.patched[0];
  assert.equal(message, old.message);
  assert.equal(buttons(card).length, 0);
  assert.match(JSON.stringify(card), /W-104.*桌面.*已完成/);
  assert.doesNotMatch(
    JSON.stringify([card, h.ctx.db.all("feishu:")]),
    /发布|private|question-1|internal-one|later|synthetic/,
  );
  await next.click(old);
  assert.equal(next.sent.length + next.replies.length, 0);
  await next.close();
});

test("real workflow arbitrates opposite answers at commit, one winner across eight deliveries", async () => {
  const { installWorkflow } = await import("../workflow.mjs");
  for (const winner of ["desktop", "feishu"]) {
    const h = await setup();
    await h.bind();
    const w = work({
      phase: "reply",
      agent: "Codex",
      allowed: ["Codex"],
      messages: [],
    });
    await h.update(w);
    const card = h.sent.at(-1);
    const { ctx } = h;
    const save = ctx.save;
    const gate = Promise.withResolvers();
    const commits = [];
    const attempts = [];
    ctx.save = async (key, row, rev, op) => {
      if (op?.startsWith("answer:")) {
        const actor = row.decisions[0].channel;
        attempts.push({ actor, at: performance.now() });
        if (actor !== winner) await gate.promise;
        const stored = await save(key, row, rev, op);
        commits.push({ actor, at: performance.now() });
        gate.resolve();
        return stored;
      }
      return save(key, row, rev, op);
    };
    ctx.settings = () => ({ agents: ["Codex"] });
    ctx.active = new Map();
    await installWorkflow(ctx);
    const launches = [];
    ctx.execute = (row) => launches.push(row.pendingText);
    const mobile = () => h.click(card, token(card, 1));
    const desktop = () =>
      ctx.api.reply({
        id: w.id,
        generation: w.generation,
        questionId: w.question.id,
        revision: w.question.revision,
        optionId: w.question.options[0].id,
      });
    const loser = winner === "desktop" ? mobile() : desktop();
    await until(() => attempts.length === 1);
    const race = await Promise.allSettled([
      loser,
      winner === "desktop" ? desktop() : mobile(),
      ...Array.from({ length: 6 }, mobile),
    ]);
    assert.equal(attempts.length, 2);
    assert.deepEqual(
      commits.map((x) => x.actor),
      [winner],
    );
    assert.equal(ctx.db.get("work:" + w.id).decisions.length, 1);
    assert.deepEqual(launches, [
      w.question.options[winner === "desktop" ? 0 : 1].instruction,
    ]);
    assert.equal(
      race.filter((r) => r.value?.toast?.type === "success").length,
      winner === "desktop" ? 0 : 1,
    );
    await until(() => h.patched.length >= 2);
    const retired = h.patched.find((x) => x.message === card.message).card;
    assert.equal(buttons(retired).length, 0);
    assert.match(
      JSON.stringify(retired),
      winner === "desktop" ? /桌面.*答复/ : /飞书.*答复/,
    );
    assert.doesNotMatch(JSON.stringify(retired), /发布|private|instruction/);
    if (winner === "desktop") assert.match(race[0].value.toast.content, /桌面/);
    await Promise.all(ctx.dispose.map((dispose) => dispose()));
  }
});

test("loss during SDK token acquisition retries only a provably unposted card", async () => {
  const h = await setup();
  await h.bind();
  const { options } = h.socket();
  const transport = h.ctx.feishuSdk.defaultHttpInstance;
  const original = transport.request;
  transport.request = async (req) => {
    if (req.url.endsWith("/tenant_access_token/internal")) {
      options.onReconnecting();
      throw Error(appSecret);
    }
    return original(req);
  };
  await h.update(work());
  assert.equal(h.sent.length, 1);
  assert.equal(h.ctx.db.all("feishu:card:")[0].state, "pending");
  transport.request = original;
  options.onReconnected();
  await until(() => h.ctx.db.all("feishu:card:")[0].state === "sent");
  assert.equal(h.sent.length, 2);
  assert.equal(options.autoReconnect, true);
  assert.ok(options.handshakeTimeoutMs > 0);
  assert.ok(options.wsConfig.pingTimeout > 0);
  await h.close();
});

test("reconnect during an unresolved core reply waits for a committed outcome", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const old = h.sent.at(-1);
  const gate = Promise.withResolvers();
  h.reply = async () => {
    await gate.promise;
    await h.update(
      work({
        status: "active",
        question: null,
        generation: 4,
        decisions: [{ ...question(), channel: "feishu", answer: "private" }],
      }),
    );
  };
  const click = h.click(old);
  await until(() => h.replies.length === 1);
  h.socket().options.onReconnecting();
  h.socket().options.onReconnected();
  await h.update(work());
  await h.click(old);
  assert.equal(h.replies.length, 1);
  gate.resolve();
  await click;
  assert.equal(h.patched.length, 2);
  assert.match(JSON.stringify(h.patched.at(-1).card), /飞书.*答复/);
  await h.close();
});

test("a valid stale click reconciles a missed host notification without submitting", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const old = h.sent.at(-1);
  h.records.set("work:W-104", work({ status: "stopped", generation: 4 }));
  await h.click(old, "wrong");
  await tick();
  assert.equal(h.patched.length, 1);
  assert.equal((await h.click(old)).toast.type, "warning");
  await until(() => h.patched.length === 2);
  assert.match(JSON.stringify(h.patched[1].card), /已停止/);
  assert.equal(h.replies.length, 0);
  assert.equal(h.sent.length, 2);
  await h.close();
});

test("SDK v2 context and legacy top-level message IDs must agree and belong to the owner", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  const ids = { open_message_id: item.message, open_chat_id: owner.chat };
  await h.click(item, undefined, { open_message_id: "om_wrong" });
  await h.click(item, undefined, { open_chat_id: "oc_wrong" });
  await h.click(item, undefined, {
    context: undefined,
    ...ids,
    open_chat_id: "oc_wrong",
  });
  assert.equal(h.replies.length, 0);
  await h.click(item, undefined, { context: undefined, ...ids });
  assert.equal(h.replies.length, 1);
  await h.close();
});

test("a slow journal claim has a bounded callback and cannot win after a desktop answer", async (t) => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const old = h.sent.at(-1);
  const gate = Promise.withResolvers();
  const save = h.ctx.save;
  let entered = false;
  h.ctx.save = async (...args) => {
    if (args[1].state === "claimed") {
      entered = true;
      await gate.promise;
    }
    return save(...args);
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ack;
  const click = h.click(old).then((response) => {
    ack = response;
  });
  await until(() => entered);
  t.mock.timers.tick(1900);
  await tick();
  const early = ack?.toast.type;
  h.records.set(
    "work:W-104",
    work({
      status: "done",
      question: null,
      generation: 4,
      decisions: [{ ...question(), channel: "desktop", answer: "private" }],
    }),
  );
  gate.resolve();
  await click;
  await until(() => h.patched.length === 2);
  assert.equal(early, "info");
  assert.match(JSON.stringify(h.patched[1].card), /桌面.*答复/);
  assert.equal(h.replies.length, 0);
  await h.close();
});

test("the installed SDK frames a v2 action and returns our toast without opening a socket", async (t) => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const item = h.sent.at(-1);
  const { options, dispatch } = h.socket();
  let frame, discovery;
  // Stop at synthetic endpoint discovery. No WS address is supplied, and
  // connect/sendMessage are replaced even if the SDK changes its retry path.
  class OfflineWS extends sdk.WSClient {
    connect() {
      throw new Error("unexpected connection");
    }
    sendMessage(packet) {
      frame = JSON.parse(Buffer.from(packet.payload).toString());
    }
  }
  const original = h.ctx.feishuSdk.defaultHttpInstance.request;
  h.ctx.feishuSdk.defaultHttpInstance.request = async (req) => {
    if (!req.url.endsWith("/callback/ws/endpoint")) return original(req);
    discovery = req;
    return { code: 403, data: {}, msg: "offline" };
  };
  const ws = new OfflineWS({ ...options, autoReconnect: false, onError() {} });
  t.after(async () => {
    ws.close({ force: true });
    await h.close();
  });
  await ws.start({ eventDispatcher: dispatch });
  await until(() => ws.getConnectionStatus().state === "failed");
  assert.equal(discovery.data.AppID, appId);
  assert.equal(discovery.data.AppSecret, appSecret);
  assert.equal(discovery.maxRedirects, 0);
  assert.equal(discovery.proxy, false);
  const event = {
    schema: "2.0",
    header: {
      event_type: "card.action.trigger",
      tenant_key: owner.tenant,
      app_id: appId,
      event_id: "sdk_frame_1",
    },
    event: {
      operator: { open_id: owner.open, tenant_key: owner.tenant },
      context: { open_chat_id: owner.chat, open_message_id: item.message },
      action: {
        tag: "button",
        value: { key: token(item, 2) },
        form_value: { answer: "  synthetic answer " },
      },
    },
  };
  await ws.handleEventData({
    headers: Object.entries({
      message_id: "packet",
      type: "event",
      sum: "1",
      seq: "0",
    }).map(([key, value]) => ({ key, value })),
    payload: Buffer.from(JSON.stringify(event)),
  });
  assert.equal(h.replies[0].text, "  synthetic answer ");
  assert.equal(frame.code, 200);
  const ack = JSON.parse(Buffer.from(frame.data, "base64").toString());
  assert.equal(ack.toast.type, "success");
  assert.doesNotMatch(JSON.stringify(ack), /synthetic|private|internal/);
});

test("late workflow notification cannot burn a newer live decision", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work({ phase: "reply", generation: 6, rev: 8 }));
  const latest = h.sent.at(-1);
  await h.ctx.onWork(work({ status: "active", generation: 5, rev: 7 }));
  await h.click(latest);
  assert.equal(h.replies.length, 1);
  assert.equal(h.replies[0].generation, 6);
  await h.close();
});

test("a queued transient work transition invalidates the original button before reconnect", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const first = h.sent.at(-1);
  h.socket().options.onReconnecting();
  const changed = h.update(work({ status: "paused" }));
  const back = h.update(work());
  h.socket().options.onReconnected();
  await h.click(first);
  await Promise.all([changed, back]);
  assert.equal(h.replies.length, 0);
  assert.equal(h.patched.at(-1).message, first.message);
  assert.equal(buttons(h.patched.at(-1).card).length, 0);
  await h.close();
});

test("settings effect requests resume on the unlocked snapshot even without a new host hook", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../Feishu.jsx", import.meta.url))],
    bundle: true,
    jsx: "automatic",
    platform: "node",
    format: "cjs",
    external: ["react", "lucide-react"],
    write: false,
  });
  const mod = { exports: {} };
  const hooks = {
    useState: (value) => [value, () => {}],
    useInsertionEffect() {},
    useEffect: (effect) => effect(),
  };
  new Function("module", "require", result.outputFiles[0].text)(mod, (name) =>
    name === "react" ? hooks : require(name),
  );
  const first = await setup();
  await first.bind();
  await first.close();
  const caps = { platform: "darwin", checked: false, secure: false };
  const h = await setup({ records: first.records, ctx: { caps } });
  const calls = [];
  const render = () =>
    mod.exports.default({
      state: { mobile: h.state(), caps },
      call: async (name, data) => {
        calls.push([name, data]);
        return h.ctx.api[name](data);
      },
    });
  render();
  assert.equal(calls.length, 0);
  Object.assign(caps, { checked: true, secure: true });
  render();
  render();
  assert.deepEqual(calls, [["mobile", { action: "resume" }]]);
  assert.equal(h.state().link, "online");
  await h.close();
});

test("terminal PATCH respects notice mode and a policy change during credential refresh", async () => {
  const h = await setup();
  await h.bind("notice");
  await h.update(work());
  await h.update(work({ status: "done", question: null }));
  assert.doesNotMatch(
    JSON.stringify([h.patched, h.sent]),
    /W-104|发布|已完成|桌面答复/,
  );
  await h.configure("cards");
  await h.update(work());
  await h.close();
  const next = await setup({ records: h.records });
  const transport = next.ctx.feishuSdk.defaultHttpInstance;
  const original = transport.request;
  transport.request = async (req) => {
    const response = await original(req);
    if (req.url.endsWith("/tenant_access_token/internal"))
      next.records.set("work:W-104", work({ allowOutbound: false }));
    return response;
  };
  await next.update(work({ status: "done", question: null }));
  assert.equal(next.sent.length + next.patched.length, 0);
  assert.equal(next.requests.length, 1);
  await next.close();
});

test("a withdrawn offline pending reminder cannot escape through a later reconnect", async () => {
  const h = await setup();
  await h.bind();
  h.socket().options.onReconnecting();
  await h.update(work());
  assert.equal(h.ctx.db.all("feishu:card:")[0].state, "pending");
  await h.update(work({ allowFeishu: false }));
  assert.equal(h.ctx.db.all("feishu:card:")[0].state, "blocked");
  h.records.set("work:W-104", work());
  h.socket().options.onReconnected();
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.patched.length, 1);
  await h.close();
});

test("a disconnect after cached token lookup but before the POST remains retryable", async () => {
  const h = await setup();
  await h.bind();
  await h.update(work());
  const { options } = h.socket();
  const cache = options.cache;
  const get = cache.get.bind(cache);
  cache.get = async (...args) => {
    const value = await get(...args);
    options.onReconnecting();
    return value;
  };
  await h.update(work({ id: "W-205" }));
  const receipt = () =>
    h.ctx.db.all("feishu:card:").find((r) => r.id === "W-205");
  assert.equal(receipt().state, "pending");
  assert.equal(h.sent.length, 2);
  cache.get = get;
  options.onReconnected();
  await until(() => receipt().state === "sent");
  assert.equal(h.sent.length, 3);
  await h.close();
});

for (const first of ["mobile", "concurrent", "offline"]) {
  test(
    "SDK to real journal and workflow, opposing decisions and restart: " +
      first,
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "patrick-mobile-journal-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const calls = [];
      const fake = {
        probe: async () => ({
          available: true,
          windows: [[300, 90]],
          models: [],
        }),
        run: async (input) => {
          calls.push(input);
          const output = [
            { steps: [{ agent: "Codex", task: "确认路径" }] },
            {
              status: "needs_input",
              question: "应如何处理？",
              options: ["A", "B"].map((title) => ({
                title,
                pros: ["优点"],
                cons: ["缺点"],
                instruction: "choose " + title,
              })),
            },
            {
              candidates: ["C", "A", "B"].map((title) => ({
                title,
                pros: ["优点"],
                cons: ["缺点"],
                instruction: "choose " + title,
                feasible: title !== "C",
                source: "goal",
                quote: "合成验收任务",
                scores: [5, 5, 5, 5, 5, 5],
                counterevidence: "受空间限制",
                unknown: "仍需复测",
              })),
            },
            { status: "completed", result: "完成" },
          ][calls.length - 1];
          return { text: JSON.stringify(output), output };
        },
      };
      const h = await setup({ runtime: { dir, providers: { Codex: fake } } });
      const api = h.host.api,
        id = "case",
        draft = { id, manual: "Codex" };
      const work = () => api.snapshot().works[0];
      const wait = async (predicate) => {
        for (let i = 0; i < 500; i++) {
          if (predicate()) return;
          await delay(8);
        }
        assert.fail("workflow timeout");
      };
      let channel;
      try {
        await api.preferences({
          ...api.snapshot().settings,
          agents: ["Codex"],
          policy: "Assign",
        });
        await api.probe();
        await api.draft({ id, text: "合成验收任务" });
        const p = await api.preview(draft);
        await api.submit({ ...draft, digest: p.digest });
        await wait(() => work().phase === "confirm");
        await h.connect();
        await h.pair();
        await h.probe();
        await h.click(h.sent.at(-1));
        await wait(() => h.state().stage === "verified");
        await h.configure("cards");
        await api.confirm({ id, rev: work().rev });
        await wait(
          () =>
            work().phase === "reply" &&
            h.sent.some((m) => buttons(m.card).length === 3),
        );
        const card = h.sent.find((m) => buttons(m.card).length === 3),
          q = work().question;
        assert.equal(q.revision, 2);
        assert.equal(q.research.candidates.length, 3);
        assert.deepEqual(
          q.options.map((o) => o.title),
          ["A", "B"],
        );
        assert.equal(
          JSON.parse(calls[2].prompt).operation,
          "compare-alternatives",
        );
        assert.equal(calls[2].write, false);
        assert.equal(JSON.stringify(card.card).includes("合成验收任务"), false);
        const args = {
          id,
          questionId: q.id,
          generation: work().generation,
          revision: q.revision,
          optionId: q.options[1].id,
        };
        if (first === "concurrent")
          await Promise.allSettled([h.click(card), api.reply(args)]);
        else if (first === "mobile") {
          const ack = await h.click(card);
          assert.equal(ack.toast.type, "success", JSON.stringify(ack));
        } else {
          h.socket().options.onReconnecting();
          await api.reply(args);
          await wait(() => work().phase === "accept");
          h.socket().options.onReconnected();
        }
        await wait(
          () =>
            work().results?.length === 1 &&
            h.patched.some((x) => x.message === card.message),
        );
        const w = work();
        assert.equal(w.decisions.length, 1);
        channel = w.decisions[0].channel;
        if (first !== "concurrent")
          assert.equal(channel, first === "mobile" ? "feishu" : "desktop");
        const choice = channel === "feishu" ? "A" : "B";
        assert.equal(w.decisions[0].answer, choice);
        assert.equal(calls[3].prompt, "choose " + choice);
        await assert.rejects(api.reply(args));
        await h.click(card, token(card, 1));
        const terminal = h.patched.find((x) => x.message === card.message);
        assert.equal(buttons(terminal.card).length, 0);
        assert.ok(JSON.stringify(terminal.card).includes("已选 " + choice));
        assert.match(
          JSON.stringify(terminal.card),
          channel === "feishu" ? /已在飞书答复/ : /已在桌面答复/,
        );
        assert.equal(calls.length, 4);
        await h.mobile({ action: "revoke" });
      } finally {
        await h.close();
      }
      const db = await openJournal(dir);
      try {
        assert.equal(db.error, "");
        const w = db.get("work:" + id);
        assert.equal(w.decisions.length, 1);
        assert.equal(w.decisions[0].channel, channel);
        assert.equal(w.results.length, 1);
      } finally {
        await db.close();
      }
    },
  );
}

for (const variant of ["valid", "wrong message", "revoked", "failed receipt"]) {
  test("a click beats the create receipt: " + variant, async () => {
    const h = await setup(),
      gate = Promise.withResolvers();
    try {
      await h.bind();
      const save = h.ctx.save;
      h.ctx.save = async (key, row, ...rest) => {
        if (row.state === "sent") {
          await gate.promise;
          if (variant === "failed receipt") throw Error("write failed");
        }
        return save(key, row, ...rest);
      };
      const sending = h.update(work());
      await until(() => h.sent.length === 2);
      const card = { ...h.sent.at(-1) };
      if (variant === "wrong message") card.message = "om_different";
      const early = h.click(card);
      await tick();
      assert.deepEqual(h.replies, []);
      if (variant === "revoked") await h.mobile({ action: "revoke" });
      gate.resolve();
      await sending;
      const response = await early;
      const valid = variant === "valid";
      assert.equal(response.toast.type, valid ? "success" : "warning");
      assert.equal(h.replies.length, valid ? 1 : 0);
    } finally {
      gate.resolve();
      await h.close();
    }
  });
}

test("late acceptance receipts disclose only the channel and an authenticated option label", async () => {
  for (const variant of ["typed", "option", "modified"]) {
    const h = await setup();
    try {
      await h.bind();
      const q = question();
      await h.update(work({ question: q }));
      const message = h.sent.at(-1).message;
      h.socket().options.onReconnecting();
      const decision = { ...q, channel: "desktop", answer: q.options[0].title };
      if (variant !== "typed") decision.choiceIndex = 0;
      if (variant === "modified") decision.options[1].instruction = "changed";
      await h.update(
        work({ question: null, phase: "accept", decisions: [decision] }),
      );
      h.socket().options.onReconnected();
      await until(() => h.patched.some((m) => m.message === message));
      const text = JSON.stringify(
        h.patched.find((m) => m.message === message).card,
      );
      assert.match(text, /已在桌面答复/);
      assert.equal(text.includes("已选 A"), variant === "option");
      assert.doesNotMatch(text, /发布|private|instruction|changed/);
    } finally {
      await h.close();
    }
  }
});

test("native Feishu controls bind one generation, retire on tool approval and cannot confirm uncertain sends", async (t) => {
  const h = await setup();
  t.after(() => h.close());
  await h.bind();
  const row = work({
    native: true,
    phase: "chat",
    status: "active",
    question: null,
  });
  await h.update(row);
  const initial = h.sent.at(-1);
  assert.equal(buttons(initial.card).length, 1);
  await h.click(initial);
  assert.deepEqual(h.controls, [
    { action: "pause", id: row.id, generation: 3, rev: 1 },
  ]);
  await h.update({ ...row, rev: 2, status: "paused" });
  const paused = h.sent.at(-1);
  await h.click(paused);
  assert.deepEqual(h.controls[1], {
    action: "resume",
    id: row.id,
    generation: 3,
    rev: 2,
  });
  await h.update({ ...row, rev: 3, generation: 4 });
  const active = h.sent.at(-1);
  const sent = h.sent.length;
  await h.update({
    ...row,
    generation: 4,
    rev: 4,
    status: "waiting",
    phase: "request",
    request: { kind: "permission", title: "private tool" },
  });
  await h.click(active);
  await h.update({
    ...row,
    generation: 4,
    rev: 5,
    status: "paused",
    uncertain: true,
  });
  await h.update({ ...row, generation: 4, rev: 6, status: "waiting" });
  assert.equal(h.sent.length, sent);
  assert.equal(h.controls.length, 2);
  assert.equal(h.replies.length, 0);
  assert.equal(JSON.stringify(h.sent).includes("private tool"), false);
  await h.update({
    ...row,
    generation: 4,
    rev: 7,
    status: "waiting",
    phase: "reply",
    question: question(),
  });
  const current = h.sent.at(-1);
  await h.click(current, token(current, 1));
  assert.deepEqual(h.replies, [
    {
      id: row.id,
      generation: 4,
      questionId: "question-1",
      revision: 2,
      optionId: "internal-two",
      channel: "feishu",
    },
  ]);
});
test("live native business questions keep all four choices and reject late or privileged actions", async (t) => {
  const h = await setup();
  t.after(() => h.close());
  await h.bind();
  const replies = [];
  h.ctx.api.chat = async (d) => {
    replies.push(d);
  };
  const request = {
    id: "n1",
    revision: 7,
    kind: "question",
    title: "内部材料用什么语言？",
    allowText: false,
    options: ["中文", "英文", "双语", "德文"].map((label, i) => ({
      id: "internal-" + i,
      label,
    })),
  };
  const row = work({
    native: true,
    status: "waiting",
    phase: "request",
    question: null,
    request,
  });
  await h.update(row);
  const first = h.sent.at(-1);
  assert.equal(buttons(first.card).length, 4);
  assert.doesNotMatch(JSON.stringify(first.card), /internal-|proposal/);
  await h.click(first, token(first, 3));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].optionId, "internal-3");
  assert.equal(replies[0].channel, "feishu");
  assert.equal(replies[0].requestId, "n1");
  await h.update({ ...row, rev: 2, request: { ...request, revision: 8 } });
  const current = h.sent.at(-1);
  await h.click(first, token(first, 1));
  for (const patch of [
    { kind: "permission" },
    { schema: { type: "object" } },
    { detail: "private key" },
    { options: [...request.options, { label: "多余", id: "more" }] },
  ]) {
    const before = h.sent.length;
    await h.update({ ...row, rev: 3, request: { ...request, ...patch } });
    assert.equal(h.sent.length, before);
  }
  await h.click(current, token(current, 2));
  assert.equal(replies.length, 1);
});
