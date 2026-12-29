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

test("matching windows compare independent of order and retain full precision", () => {
  const now = 100000,
    both = ["Codex", "Antigravity"];
  const a = {
    available: true,
    at: now,
    windows: [
      [300, 1.002],
      [10080, 50],
    ],
  };
  const b = {
    available: true,
    at: now,
    windows: [
      [10080, 50],
      [300, 1.001],
    ],
  };
  const choose = () =>
    route({ Codex: a, Antigravity: b }, both, "auto", "Codex", now);
  assert.equal(choose().agent, "Codex");
  b.at = now - 60000;
  assert.match(choose().reason, /不可比/);
  b.at = now;
  b.windows = [
    [300, 2],
    [300, 5],
  ];
  assert.match(choose().reason, /不可比/);
  b.windows = [[300, 0]];
  assert.equal(choose().agent, "Codex");
});
