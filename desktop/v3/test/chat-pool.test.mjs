import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionPool } from "../chat-pool.mjs";
const work = (id) => ({
  id,
  agent: "Codex",
  permission: "readOnly",
  copy: { cwd: "/" + id },
});
test("bounded work-specific connections never evict a busy work or rebind a resumed session", async () => {
  const closed = [],
    signal = new AbortController().signal;
  const pool = sessionPool(
    async (_, p) => ({ sessionId: p.cwd, close: () => closed.push(p.cwd) }),
    2,
  );
  const a = await pool.take(work("a"), signal),
    b = await pool.take(work("b"), signal);
  await assert.rejects(pool.take(work("c"), signal), /使用/);
  pool.release("a", a);
  assert.equal(await pool.take({ ...work("a"), sessionId: "/a" }, signal), a);
  pool.release("a", a);
  await pool.take(work("c"), signal);
  assert.deepEqual(closed, ["/a"]);
  pool.release("b", b);
  await assert.rejects(
    pool.take({ ...work("a"), sessionId: "/other" }, signal),
    /身份/,
  );
  pool.close();
  assert.deepEqual(closed, ["/a", "/b", "/a", "/c"]);
});
test("pending opens reserve their slot and are disposed if invalidated before ready", async () => {
  const wait = Promise.withResolvers(),
    signal = new AbortController().signal;
  let closed = false;
  const pool = sessionPool(() => wait.promise, 1);
  const res = pool.take(work("x"), signal);
  await assert.rejects(pool.take(work("y"), signal));
  pool.close();
  wait.resolve({
    sessionId: "x",
    close() {
      closed = true;
    },
  });
  await assert.rejects(res, /过期/);
  assert.ok(closed);
});
