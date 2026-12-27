import test from "node:test";
import assert from "node:assert/strict";
import {
  compareVersion,
  agyRelease,
  versionLookup,
} from "../agent-updates.mjs";
test("compare stable versions numerically and never label missing/older channel as current", () => {
  const r = { status: "ok", latest: "1.10.0" };
  for (const [v, expected] of [
    ["1.2.9", "newer"],
    ["1.10.0", "current"],
    ["2.0.1", "unverified"],
    ["", "unknown"],
    ["1.10.0-beta", "unknown"],
  ])
    assert.equal(compareVersion(v, r), expected);
  assert.equal(
    compareVersion("1.10.0", { ...r, status: "offline" }),
    "offline",
  );
});
test("provider lookups coalesce, are independent, retry on re-entry and retain stale timestamp", async () => {
  let n = 0,
    now = 40;
  const lookup = versionLookup(
    {
      Codex: {
        async checkUpdate() {
          if (++n !== 1) throw Error("private");
          return { latest: "1.0.0" };
        },
      },
      Antigravity: {},
    },
    () => now,
  );
  const a = lookup("Codex");
  assert.equal(a, lookup("Codex"));
  assert.deepEqual(await lookup("Antigravity"), { status: "unsupported" });
  assert.deepEqual(await lookup("constructor"), { status: "unsupported" });
  const old = await a;
  assert.equal(old.status, "ok");
  assert.deepEqual(await lookup("Codex"), old);
  now += 301000;
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await lookup("Codex"), { ...old, status: "offline" });
  assert.equal(n, 3);
});
test("no installer, redirects or unverifiable platform fallback", async (t) => {
  let body = '{"version":"1.6.4","url":"file:///never"}';
  const stub = t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.match(url, /\/manifests\/darwin_arm64\.json$/);
    assert.equal(opts.redirect, "error");
    assert.ok(opts.signal);
    return new Response(body);
  });
  assert.deepEqual(await agyRelease("linux", "arm64"), {
    status: "unsupported",
  });
  assert.equal(stub.mock.callCount(), 0);
  assert.deepEqual(await agyRelease("darwin", "arm64"), { latest: "1.6.4" });
  body = '{"version":"installer"}';
  await assert.rejects(agyRelease("darwin", "arm64"));
  body = " ".repeat(33000);
  await assert.rejects(agyRelease("darwin", "arm64"), /过大/);
});
