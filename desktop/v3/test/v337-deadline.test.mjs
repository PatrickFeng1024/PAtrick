import assert from "node:assert/strict";
import test from "node:test";
import { learningDeadline } from "../learning-deadline.mjs";

for (const phase of ["prepare", "reply"])
  test("T19 · late callbacks cannot move the " + phase + " deadline", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let now = 10;
    const deadline = learningDeadline(
      null,
      (stage) => Error(stage),
      () => now,
    );
    if (phase === "reply") {
      now += 89_999;
      deadline.release();
    }
    now += 89_999;
    deadline.check();
    assert.equal(deadline.signal.aborted, false);
    now++;
    // The timer has not run. A delayed microtask at the deadline still loses.
    assert.throws(phase === "prepare" ? deadline.release : deadline.check, {
      message: phase,
    });
    assert.equal(deadline.signal.aborted, true);
    assert.throws(deadline.release, { message: phase });
    deadline.close();
  });

test("T19 · release is single-use and cleanup cannot restart the timer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deadline = learningDeadline(null, (stage) => Error(stage));
  t.mock.timers.tick(89_999);
  deadline.release();
  t.mock.timers.tick(89_999);
  assert.throws(deadline.release, /already released/);
  deadline.check();
  t.mock.timers.tick(1);
  assert.throws(deadline.check, /reply/);
  deadline.close();
  const noRelease = learningDeadline(null, () => assert.fail());
  noRelease.close();
  noRelease.close();
  t.mock.timers.tick(180_000);
  assert.throws(noRelease.release, /closed/);
});

test("T19 · the earlier parent signal always wins", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const stage of ["before", "prepare", "reply"]) {
    const parent = new AbortController();
    const stop = Error("withdrawn");
    if (stage === "before") parent.abort(stop);
    const deadline = learningDeadline(parent.signal, () => assert.fail());
    if (stage === "reply") deadline.release();
    parent.abort(stop);
    t.mock.timers.tick(180_000);
    assert.equal(deadline.signal.reason, stop);
    assert.throws(deadline.check, (e) => e === stop);
    assert.throws(deadline.release, (e) => e === stop);
    deadline.close();
  }
});
