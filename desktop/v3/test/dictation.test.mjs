import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createDictation } from "../dictation.mjs";

const zh = { action: "start", language: "zh" };
const en = { action: "start", language: "en" };
const finish = { action: "finish" };
const cancel = { action: "cancel" };

function fixture() {
  const children = [];
  const run = createDictation({
    launch(language) {
      const child = Object.assign(new EventEmitter(), {
        language,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        exitCode: null,
        signalCode: null,
        commands: "",
        signals: [],
        kill(signal) {
          this.signals.push(signal);
          this.emit("close", null, signal);
        },
        reply(object, code = 0) {
          this.stdout.write(JSON.stringify(object) + "\n");
          this.emit("close", code);
        },
      });
      child.stdin.on("data", (chunk) => (child.commands += chunk));
      children.push(child);
      return child;
    },
  });
  return { run, children };
}

test("only explicit valid starts launch a helper, unpackaged Node stays unavailable", async () => {
  const { run, children } = fixture();
  await run(finish);
  await run(cancel);
  for (const input of [
    null,
    {},
    { action: "start" },
    { ...zh, language: "fr" },
    { ...en, path: "helper" },
    { action: "other" },
  ])
    await assert.rejects(run(input), /无效|Invalid/);
  assert.equal(children.length, 0);
  await assert.rejects(createDictation()(en), /packaged/);
});

test("one finish per session, only start receives the final UTF-8 text on clean exit", async () => {
  const { run, children } = fixture();
  let settled = false;
  const result = run(zh).then((text) => {
    settled = true;
    return text;
  });
  await assert.rejects(run(en), /already active/);
  assert.equal(children.length, 1);
  const [child] = children;
  assert.equal(child.language, "zh");
  assert.equal(await run(finish), undefined);
  await run(finish);
  assert.equal(child.commands, "finish\n");
  const data = Buffer.from('{"text":"你好，世界"}\n');
  child.stdout.write(data.subarray(0, 10));
  child.stdout.write(data.subarray(10));
  child.stdin.emit("error", Error("EPIPE"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  child.emit("close", 0);
  assert.equal(await result, "你好，世界");
  const next = run(en);
  assert.equal(children[1].language, "en");
  children[1].reply({ text: "hello" });
  assert.equal(await next, "hello");
});

test("cancel discards buffered replies, waits for shutdown and isolates the next task", async () => {
  const { run, children } = fixture();
  const old = run(zh);
  const [child] = children;
  await run(finish);
  child.stdout.write('{"text":"old"}');
  const done = run(cancel);
  const again = run(cancel);
  await run(finish);
  assert.equal(child.commands, "finish\ncancel\n");
  await assert.rejects(run(zh), /正在/);
  child.emit("close", 0);
  await Promise.all([done, again]);
  assert.equal(await old, "");
  const next = run(zh);
  child.reply({ text: "late" });
  await assert.rejects(run(zh), /正在/);
  children[1].reply({ text: "新工作" });
  assert.equal(await next, "新工作");
});

test("denial, missing language/device, empty result and launch failure are actionable", async () => {
  const { run, children } = fixture();
  for (const [error, message] of [
    ["speech", /语音识别/],
    ["microphone", /麦克风/],
    ["device", /输入设备/],
    ["local", /语言/],
    ["empty", /没有听清/],
    ["host", /打包/],
    ["timeout", /超时/],
  ]) {
    const result = run(zh);
    children.at(-1).reply({ error }, 1);
    await assert.rejects(result, message);
  }
  const failed = run(en);
  children.at(-1).emit("error", Error("private path"));
  children.at(-1).emit("close", -2);
  await assert.rejects(failed, /packaged/);
  const unavailable = createDictation({
    launch() {
      throw Error("private path");
    },
  });
  await assert.rejects(unavailable(en), /packaged/);
});

test("invalid, extra, oversized and failed output never reaches a draft", async () => {
  const { run, children } = fixture();
  for (const [data, code] of [
    ["", 0],
    ["not JSON", 0],
    ['{"text":" "}', 0],
    ['{"text":"a"}\n{"text":"b"}', 0],
    ['{"text":"bad","error":"speech"}', 0],
    ['{"text":"bad"}', 1],
    ['{"error":"sensitive"}', 1],
    [Buffer.from([255]), 0],
    ["x".repeat(65537), 0],
  ]) {
    const result = run(en);
    const child = children.at(-1);
    child.stdout.write(data);
    child.emit("close", code);
    await assert.rejects(result, /^Error: On-device dictation failed/);
  }
});

test("permission, finish and cancel timeouts kill stuck helpers and allow restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { run, children } = fixture();
  for (const [command, ms] of [
    [null, 75000],
    [finish, 10000],
    [cancel, 500],
  ]) {
    const result = run(en);
    const child = children.at(-1);
    const sent = command && run(command);
    t.mock.timers.tick(ms - 1);
    assert.deepEqual(child.signals, []);
    t.mock.timers.tick(1);
    await sent;
    assert.deepEqual(child.signals, ["SIGKILL"]);
    if (command === cancel) assert.equal(await result, "");
    else await assert.rejects(result, /timed out/);
  }
  const final = run(en);
  const last = children.at(-1);
  last.reply({ text: "done" });
  assert.equal(await final, "done");
  t.mock.timers.tick(90000);
  assert.deepEqual(last.signals, []);
});

test("late finish and cancel commands cannot touch another recording or draft revision", async () => {
  const { run, children } = fixture();
  const scope = {
    workId: "one",
    draftId: "d",
    draftRev: 3,
    recordingId: "new",
  };
  const pending = run({ ...zh, ...scope });
  for (const wrong of [
    { workId: "two" },
    { draftId: "stale" },
    { draftRev: 2 },
    { recordingId: "prior" },
  ]) {
    await run({ ...finish, ...scope, ...wrong });
    await run({ ...cancel, ...scope, ...wrong });
  }
  assert.equal(children[0].commands, "");
  await run({ ...finish, ...scope });
  children[0].reply({ text: "only this draft" });
  assert.equal(await pending, "only this draft");
  await assert.rejects(run({ ...zh, recordingId: "partial" }), /无效/);
});
