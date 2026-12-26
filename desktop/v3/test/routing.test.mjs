import { route, parsed } from "../routing.mjs";
import test from "node:test";
import assert from "node:assert/strict";
test("route, ties, manual and stale signals", () => {
  const both = ["Codex", "Antigravity"],
    q = (n) => ({
      available: true,
      windows: [
        [300, 90],
        [10080, n],
      ],
      at: Date.now(),
    }),
    a = q(30),
    b = q(45),
    snap = { Codex: a, Antigravity: b };
  assert.equal(route(snap, both, "auto").agent, both[1]);
  assert.equal(route(snap, both, "Codex").agent, both[0]);
  b.windows[1][1] = 30;
  assert.equal(route(snap, both, "auto", "Codex").agent, both[1]);
  a.at = 0;
  assert.match(route(snap, both, "auto").reason, /不可比/);
  a.blocked = true;
  assert.throws(() => route(snap, both, "Codex"));
  assert.deepEqual(parsed({ text: "raw" }), {});
});
