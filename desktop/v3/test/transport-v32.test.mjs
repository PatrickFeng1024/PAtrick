import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { EventEmitter } from "node:events";
import { setImmediate as next } from "node:timers/promises";
import { createRPC } from "../chat-rpc.mjs";
import { createFramer } from "../jsonl-framer.mjs";
import { createACPRuntime } from "../acp-runtime.mjs";

function peer(opts) {
  const writes = [],
    flush = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new Writable({
      highWaterMark: 1,
      write(data, _, cb) {
        writes.push(JSON.parse(data));
        flush.push(cb);
      },
    }),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: 0,
  });
  const rpc = createRPC(child, opts);
  const recv = (p) => child.stdout.write(JSON.stringify(p) + "\n");
  return {
    writes,
    child,
    rpc,
    recv,
    async drain() {
      flush.shift()?.();
      await next();
    },
  };
}
test("streaming frames enforce byte limits and strict UTF-8 instead of losing split characters", () => {
  const lines = [];
  const f = createFramer((x) => lines.push(x), 6);
  for (const b of Buffer.from("中中\n👤\r\n \n")) f.push(Buffer.of(b));
  f.end();
  assert.deepEqual(lines, ["中中", "👤"]);
  assert.throws(() => createFramer(() => {}, 5).push(Buffer.from("中中")));
  assert.throws(() => createFramer(() => {}).push(Buffer.of(0xff, 10)));
  const t = createFramer(() => {});
  t.push(Buffer.from("{}"));
  assert.throws(() => t.end());
});
test("backpressure never blocks stdout and timed out queued commands cannot run later", async () => {
  const { rpc, child, writes, recv, drain } = peer();
  const a = rpc.request("long", {});
  const late = rpc.request("discard", {}, { timeout: 10 });
  rpc.notify("notice", {});
  recv({ id: 1, result: true });
  recv({ id: 1, method: "unknown" });
  assert.equal(await a, true);
  await assert.rejects(late, { code: "ETIMEDOUT" });
  assert.equal(writes.length, 1);
  assert.equal(child.stdin.listenerCount("drain"), 1);
  await drain();
  await drain();
  await drain();
  assert.deepEqual(
    writes.map((x) => x.method || x.error.code),
    ["long", "notice", -32601],
  );
  await rpc.close();
  assert.equal(child.stdin.listenerCount("drain"), 0);
  assert.equal(child.stdout.listenerCount("data"), 0);
});
test("bounded queue rejects overflow without poisoning the accepted request", async () => {
  const { rpc, drain, recv, writes } = peer({ queueBytes: 100 });
  const a = rpc.request("accepted", {});
  await assert.rejects(rpc.request("x".repeat(60), {}), { code: "QUEUE_FULL" });
  recv({ id: 1, result: 1 });
  assert.equal(await a, 1);
  await drain();
  await rpc.close();
  assert.equal(writes.length, 1);
});
test("close declines unanswered peer calls, cancels queued sends and releases listeners once", async () => {
  let releases = 0;
  const { child, rpc, recv, drain, writes } = peer({
    onRequest: () => new Promise(() => {}),
    onClose: () => releases++,
  });
  rpc.notify("start");
  recv({ method: "permission", id: 11 });
  await next();
  const task = rpc.request("unsent");
  const closing = rpc.close();
  rpc.close();
  await assert.rejects(task, /关闭/);
  await drain();
  await drain();
  await closing;
  assert.equal(writes.at(-1).error.code, -32800);
  assert.equal(releases, 1);
  assert.equal(child.listenerCount("close"), 0);
});
test("capabilities fail closed, ids never leak into the provider RPC space and shutdown aborts", async () => {
  let stopped = 0;
  const rt = createACPRuntime(async () => ({
    sessionId: "s",
    canResume: true,
    capabilities: { model: true, effort: "yes" },
    send({ signal }) {
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
    async close() {
      stopped++;
    },
  }));
  assert.equal((await rt.probe()).resume, false);
  const s = await rt.open({});
  assert.equal(s.capabilities.model, true);
  assert.equal(s.capabilities.effort, false);
  assert.equal(s.capabilities.resume, true);
  assert.equal(s.steer, undefined);
  const p = rt.send(s, { text: "a" });
  await rt.close(s);
  await assert.rejects(p);
  assert.equal(stopped, 1);
  await rt.close(s);
  assert.equal(stopped, 1);
  await assert.rejects(rt.send(s, {}));
});
