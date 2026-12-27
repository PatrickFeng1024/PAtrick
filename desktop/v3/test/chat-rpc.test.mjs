import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { EventEmitter, once } from "node:events";
import { createRPC } from "../chat-rpc.mjs";
function mock(hooks = {}) {
  const c = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: 0,
  });
  const writes = [];
  c.stdin.on("data", (x) => writes.push(JSON.parse(x)));
  const rpc = createRPC(c, hooks);
  return {
    rpc,
    writes,
    c,
    write: (p) => c.stdout.write(JSON.stringify(p) + "\n"),
  };
}
test("same numbered peer requests, early events, split UTF8, and delayed replies remain separate", async () => {
  const events = [];
  const { rpc, c, write, writes } = mock({
    onEvent: (m, p) => events.push(p),
    onRequest: async () => ({ decision: "decline" }),
  });
  const a = rpc.request("start", {}),
    b = rpc.request("other", {});
  const bytes = Buffer.from(
    JSON.stringify({ method: "text", params: "中🙂文" }) + "\n",
  );
  for (const byte of bytes) c.stdout.write(Buffer.of(byte));
  write({ id: 1, method: "permission" });
  write({ id: 2, result: "B" });
  write({ id: 1, result: "A" });
  assert.deepEqual(await Promise.all([a, b]), ["A", "B"]);
  assert.deepEqual(events, ["中🙂文"]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(writes.at(-1).result, { decision: "decline" });
  rpc.close();
});
test("cancel does not recycle RPC ids or approve anything", async () => {
  const { rpc, write, writes, c } = mock();
  const ctrl = new AbortController(),
    p = rpc.request("turn", {}, { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(p, { name: "AbortError" });
  write({ id: 1, result: "late" });
  const q = rpc.request("next", {});
  write({ id: 2, result: "ok" });
  assert.equal(await q, "ok");
  const reply = once(c.stdin, "data");
  write({ id: "x", method: "run" });
  await reply;
  assert.equal(writes.at(-1).error.code, -32601);
  const broken = rpc.request("run", {});
  c.stdout.write("bad\n");
  await assert.rejects(broken, /协议/);
  await assert.rejects(rpc.request("again"), /关闭/);
});
test("timeout and process exit clean up every waiter", async () => {
  const { rpc, c } = mock();
  await assert.rejects(rpc.request("no-time", {}, { timeout: 5 }), {
    code: "ETIMEDOUT",
  });
  const p = rpc.request("test", {});
  c.emit("close", 1);
  await assert.rejects(p, /关闭/);
  rpc.close();
});
