// PATRICK_CHAT_PERF=1 APP_BIN=... node test/desktop-composer.mjs
// Only the isolated composer fixture, with no network, real CLI or user data.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
export async function measureConversation({
  app,
  page,
  editor,
  hold,
  profile,
  snapshot,
}) {
  const n = Number(process.env.PATRICK_CHAT_SAMPLES || 30);
  assert.ok(Number.isSafeInteger(n) && n > 0 && n <= 100);
  const text = "测试文本 314";
  const incoming = ".chat-column .chat-message.incoming";
  const enter = async (value, action, turn = 0) => {
    if (value) await editor.fill(value);
    return editor.evaluate(
      async (el, { action, turn, incoming }) => {
        const { document, KeyboardEvent } = globalThis;
        const sel = (q) => document.querySelector(q);
        const count = (q) => document.querySelectorAll(q).length;
        const start = performance.now();
        const key = action === "interrupt" ? "Escape" : "Enter";
        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            code: key,
            bubbles: true,
            cancelable: true,
          }),
        );
        const times = {};
        for (let frame = 0; frame < 1200; frame++) {
          await new Promise((resolve) =>
            globalThis.requestAnimationFrame(resolve),
          );
          const dt = performance.now() - start;
          if (action === "queue") {
            if (sel(".queued-text")) return { queue: dt };
          } else if (action === "interrupt") {
            if (
              [...document.querySelectorAll("button")].some(
                (b) => b.textContent === "恢复队列",
              )
            )
              return { interrupt: dt };
          } else {
            if (count(".chat-column .chat-message.outgoing.user") >= turn)
              times.outgoing ??= dt;
            if (
              count(incoming) >= turn &&
              document.querySelectorAll(incoming)[turn - 1].innerText.trim()
            )
              times.visible ??= dt;
            if (
              action === "hold" &&
              sel(".chat-message.streaming .message-plain")
            )
              return { held: dt };
            if (
              action === "send" &&
              times.outgoing &&
              times.visible &&
              count(incoming + ":not(.streaming)") >= turn &&
              sel(".turn-state")?.textContent.includes("提交验收")
            )
              return { ...times, done: dt };
          }
          if (dt > 15000) break;
        }
        throw Error(
          "No frame for " +
            action +
            " " +
            turn +
            " " +
            JSON.stringify(times) +
            " " +
            sel(".turn-state")?.textContent +
            " " +
            sel(".toast")?.textContent,
        );
      },
      { action, turn, incoming },
    );
  };
  const seen = new Set();
  for (const importing of [false, true]) {
    if (
      process.env.PATRICK_CHAT_GROUP &&
      process.env.PATRICK_CHAT_GROUP !== (importing ? "import" : "idle")
    )
      continue;
    const stats = {};
    const record = (prefix, values) => {
      for (const [k, v] of Object.entries(values))
        (stats[prefix + k] ??= []).push(v);
    };
    if (importing) {
      const path = join(profile.project, "archive.json");
      const messages = Array.from({ length: 48000 }, (_, index) =>
        index % 240 === 0
          ? { role: "user", text: "例行合成记录 " + index }
          : { role: "assistant", text: "合成执行回复 " + index },
      );
      writeFileSync(path, JSON.stringify({ messages }));
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [path],
        });
      }, path);
      const ticket = await page.evaluate(() =>
        globalThis.patrick.history({
          action: "authorize",
          sources: ["Manual"],
        }),
      );
      assert.equal(ticket.ids.length, 1);
    }
    const started = performance.now();
    const job = async () =>
      (await snapshot()).jobs.find((x) => x.source === "Manual");
    for (let i = 0; i < n; i++) {
      await page.getByTitle("无项目对话", { exact: true }).click();
      await editor.waitFor();
      await page.getByRole("button", { name: /^权限设置/ }).click();
      await page.getByRole("button", { name: "只读", exact: true }).click();
      record("first.", await enter(text, "send", 1));
      record("next.", await enter(text, "send", 2));
      record("", await enter(hold, "hold", 3));
      record("", await enter("排队测试", "queue"));
      record("", await enter("", "interrupt"));
      const w = (await snapshot()).works.find(
        (w) =>
          !seen.has(w.id) &&
          w.goal === text &&
          w.messages?.length === 5 &&
          w.status === "paused",
      );
      assert.ok(
        w?.native &&
          w.queue?.length === 1 &&
          w.results.length === 2 &&
          w.results.every((r) => r.text === text),
      );
      seen.add(w.id);
      assert.equal(w.queue[0].text, "排队测试");
      assert.equal(await page.locator(".toast").count(), 0);
      if (importing)
        assert.ok(
          ["running", "waiting", "queued"].includes((await job()).status),
        );
      if ((i + 1) % 10 === 0)
        console.log("conversation samples", importing, i + 1);
    }
    const seconds = (performance.now() - started) / 1000;
    const j = importing ? await job() : null;
    if (j) assert.ok(j.skipped > 0);
    const summary = Object.fromEntries(
      Object.entries(stats).map(([name, values]) => {
        assert.equal(values.length, n);
        values.sort((a, b) => a - b);
        const p = (q) => +values[Math.ceil(q * n) - 1].toFixed(1);
        return [name, [p(0.5), p(0.95)]];
      }),
    );
    console.log(
      "conversation",
      JSON.stringify({
        n,
        importing,
        seconds: +seconds.toFixed(1),
        sumOfPeaksKiB: await app.evaluate(({ app }) =>
          app
            .getAppMetrics()
            .reduce((v, p) => v + p.memory.peakWorkingSetSize, 0),
        ),
        read: j?.read,
        skipped: j?.skipped,
        ms: summary,
      }),
    );
    if (j)
      await page.evaluate(
        ({ id, rev }) =>
          globalThis.patrick.history({ action: "revoke", id, rev }),
        { id: j.id, rev: j.rev },
      );
  }
}
