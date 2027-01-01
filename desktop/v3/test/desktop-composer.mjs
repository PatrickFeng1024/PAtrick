// Real Electron renderer, preload, IPC, draft store and Codex adapter.
// Disposable profile, synthetic stdio peer, no account, network or microphone.
import { _electron } from "playwright";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { isolatedProfile } from "./fixtures/live-learning-env.mjs";

// Written only into the fixture profile. The probe uses an ephemeral thread,
// while the conversation uses a resumable one. Echo except for scripted turns.
async function composerPeer({ hold, manual }) {
  const { createInterface } = await import("node:readline");
  const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
  let ephemeral;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params: p } = JSON.parse(line);
    const reply = (result) => send({ id, result });
    const finish = (turnId, status, items = []) =>
      send({
        method: "turn/completed",
        params: { threadId: p.threadId, turn: { id: turnId, status, items } },
      });
    switch (method) {
      case "initialize":
        reply({
          codexHome: process.env.CODEX_HOME,
          userAgent: "patrick/0.180.0 (composer-fixture)",
        });
        break;
      case "initialized":
        break;
      case "account/read":
        reply({ userId: "fixture", account: { type: "chatgpt" } });
        break;
      case "account/rateLimits/read":
        reply({
          rateLimits: { primary: { windowDurationMins: 300, usedPercent: 10 } },
        });
        break;
      case "model/list":
        reply({
          data: [
            {
              model: "composer-example",
              isDefault: true,
              inputModalities: ["text", "image"],
            },
          ],
        });
        break;
      case "thread/start":
      case "thread/resume":
        ephemeral = p.ephemeral === true;
        if (
          !ephemeral &&
          ("baseInstructions" in p || "developerInstructions" in p)
        )
          throw Error("Unexpected chat instructions");
        reply({
          model: p.model,
          modelProvider: "openai",
          cwd: p.cwd,
          approvalPolicy: p.approvalPolicy,
          approvalsReviewer: p.approvalsReviewer,
          isolatedDynamicTools: p.isolatedDynamicTools,
          sandbox: { type: "readOnly", networkAccess: false },
          instructionSources: [],
          runtimeWorkspaceRoots: [],
          thread: {
            id: p.threadId ?? "demo",
            cwd: p.cwd,
            ephemeral,
            environments: [],
            turns: [],
          },
        });
        break;
      case "turn/start": {
        const input = p.input[0]?.text;
        const answering = input === manual.answer;
        if (
          ephemeral ||
          p.input.length !== (answering ? 2 : 1) ||
          p.input[0].type !== "text" ||
          (answering &&
            (p.input[1].type !== "image" ||
              p.input[1].url !== "data:image/png;base64," + manual.png)) ||
          [
            "baseInstructions",
            "developerInstructions",
            "additionalContext",
            "outputSchema",
          ].some((key) => key in p)
        )
          throw Error("Unexpected native text or attachment");
        const text =
          input === manual.ask
            ? manual.first
            : input === manual.ordinary
              ? manual.second
              : answering
                ? "已记录推送条件。"
                : input;
        const turnId = p.clientUserMessageId;
        reply({ turn: { id: turnId, status: "inProgress", items: [] } });
        send({
          method: "item/agentMessage/delta",
          params: {
            threadId: p.threadId,
            turnId,
            itemId: "answer",
            delta: text,
          },
        });
        // No timer. The second turn stays open until the real interrupt RPC.
        if (text !== hold)
          finish(turnId, "completed", [
            { id: "answer", type: "agentMessage", phase: "final_answer", text },
          ]);
        break;
      }
      case "turn/interrupt":
        reply({});
        finish(p.turnId, "interrupted");
        break;
      default:
        throw Error("Unexpected fixture method " + method);
    }
  }
}

const profile = await isolatedProfile();
const hold = '{"status":"needs_input","question":"这是原文"}';
const manual = {
  ask: "核对提醒安排。",
  first: "提醒服务要暂停推送吗？",
  ordinary: "先核对日报安排。",
  second: "日报需要延迟发送吗？",
  answer: "  仅在站点停运时延迟。\n\t其他时间照常发送。  ",
  png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==",
};
let app;
try {
  const peer = join(profile.env.TMPDIR, "composer-peer.mjs");
  writeFileSync(
    peer,
    "#!/usr/bin/env node\nawait (" +
      composerPeer.toString() +
      ")(" +
      JSON.stringify({ hold, manual }) +
      ");\n",
    { mode: 0o700 },
  );
  app = await _electron.launch({
    ...(process.env.APP_BIN ? { executablePath: process.env.APP_BIN } : {}),
    args: [
      ...(process.env.APP_BIN ? [] : ["."]),
      "--disable-background-networking",
      "--disable-component-update",
      "--use-mock-keychain",
      "--password-store=basic",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    env: { ...profile.env, PATRICK_CODEX_PATH: peer },
    timeout: 30000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  const profileHome = await app.evaluate(({ session }) => {
    // The agent tab checks release channels automatically. Exercise the offline
    // state and block network access in both main and renderer processes.
    globalThis.fetch = async () => {
      throw Error("Offline composer fixture");
    };
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (_, done) => done({ cancel: true }),
    );
    return process.getBuiltinModule("node:os").homedir();
  });
  assert.equal(profileHome, profile.env.HOME);
  const snapshot = () =>
    page.evaluate(() => globalThis.patrick.snapshot({ compact: true }));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", async (dialog) => {
    errors.push("Unexpected dialog: " + dialog.type());
    await dialog.dismiss();
  });
  await button("跳过，直接开工").last().click();
  const editor = page.getByLabel("工作要求", { exact: true });
  await editor.waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal((await snapshot()).dir, profile.data);
  assert.deepEqual((await snapshot()).works, []);
  async function geometry() {
    return page.evaluate(() => {
      const box = (s) =>
        globalThis.document.querySelector(s).getBoundingClientRect();
      const root = box(".composer"),
        el = globalThis.document.querySelector(".composer textarea"),
        action = box(".dock-primary");
      return {
        bottom: root.bottom - action.bottom,
        right: root.right - action.right,
        diameter: action.width,
        y: action.bottom,
        w: el.clientWidth,
        h: el.clientHeight,
        diff: el.scrollHeight - el.scrollTop - el.clientHeight,
        overflow: el.scrollHeight - el.clientHeight,
        extra:
          globalThis.document.documentElement.scrollWidth -
          globalThis.innerWidth,
      };
    });
  }
  const empty = await geometry();
  assert.equal(empty.diameter, 32);
  assert.ok(
    empty.bottom >= 6 && empty.bottom <= 8 && empty.right === empty.bottom,
  );
  assert.equal(await button("发送").isDisabled(), true);
  const assertDirect = async () => {
    assert.equal(await page.locator(".preview").count(), 0);
    assert.equal(await button("核对首条").count(), 0);
    assert.equal(await button("确认并开始").count(), 0);
  };
  await assertDirect();
  await editor.fill("   ");
  assert.equal(await button("发送").isDisabled(), true);
  await editor.fill("新的对话");
  await editor.press("Shift+Enter");
  await editor.pressSequentially("abc");
  const multi = await geometry();
  assert.ok(multi.h > empty.h);
  assert.equal(await editor.inputValue(), "新的对话\nabc");
  await editor.fill("  1. 正文");
  await editor.press("Shift+Enter");
  assert.equal(await editor.inputValue(), "  1. 正文\n  2. ");
  const long = Array.from({ length: 100 }, (_, i) => "line " + i).join("\n");
  await editor.fill(long);
  const tall = await geometry();
  assert.ok(
    tall.h > multi.h && tall.h <= 450 && tall.diff <= 1 && tall.overflow > 100,
  );
  assert.equal(tall.y, empty.y);
  await editor.evaluate((el) => {
    el.setSelectionRange(4, 4);
    el.scrollTop = 0;
  });
  await editor.pressSequentially("x");
  assert.equal((await editor.inputValue()).slice(0, 7), "linex 0");
  assert.ok(
    (await geometry()).diff > 100,
    "Editing near the top moved to the end",
  );
  await editor.evaluate((el) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );
  await editor.press("End");
  await editor.pressSequentially("!");
  assert.ok((await geometry()).diff < 2);
  if (process.env.PATRICK_SCREEN)
    await page.screenshot({
      path: join(process.env.PATRICK_SCREEN, "long.png"),
    });
  await editor.fill("短句");
  const short = await geometry();
  assert.equal(short.h, empty.h);
  assert.equal(short.y, tall.y);
  await editor.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    isComposing: true,
  });
  await page.locator("nav .work").filter({ hasText: "短句" }).waitFor();
  await assertDirect();
  assert.equal(await page.locator(".chat-error").count(), 0);
  assert.equal(await editor.inputValue(), "短句");
  assert.equal((await snapshot()).works[0].status, "draft");
  await button("权限设置").click();
  await button("只读").click();
  assert.ok((await button("权限设置").textContent()).includes("只读"));
  await page.getByRole("button", { name: /^模型选择/ }).click();
  await button("自动选择").click();
  assert.equal(
    await page.getByRole("button", { name: /^上下文用量/ }).count(),
    0,
  );
  assert.equal(
    await editor.evaluate((el) => el === globalThis.document.activeElement),
    true,
  );
  await page.getByRole("button", { name: /^模型选择/ }).press("ArrowUp");
  const search = page.getByRole("searchbox");
  await search.fill("no-such-model");
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await search.press("Escape");
  assert.equal(
    await editor.evaluate((el) => el === globalThis.document.activeElement),
    true,
  );
  assert.equal(await button("语音输入").count(), 1);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(640, 550),
  );
  await editor.fill(long);
  await page.waitForFunction(() => globalThis.innerWidth < 700);
  const narrow = await geometry();
  assert.equal(narrow.extra, 0);
  assert.ok(narrow.h < tall.h && narrow.diff <= 2);
  await editor.fill("恢复短句");
  const file = join(profile.env.HOME, "资料.md");
  const tooLarge = join(profile.env.HOME, "超限.txt");
  writeFileSync(tooLarge, "a".repeat(32769));
  writeFileSync(file, "本次临时材料，供测试");
  await app.evaluate(
    ({ dialog }, files) => {
      dialog.showOpenDialog = async (_window, options) => {
        if (!options.properties.includes("openFile") || !files.length)
          throw Error("Unexpected picker");
        return { canceled: false, filePaths: [files.shift()] };
      };
    },
    [file, tooLarge],
  );
  await button("添加附件").click();
  await button("资料.md").click();
  assert.match(await page.locator(".dock-pop pre").textContent(), /临时材料/);
  await page.keyboard.press("Escape");
  await button("添加附件").click();
  const rejection = page.locator(".chat-error").filter({ hasText: "32 KiB" });
  await rejection.waitFor();
  assert.equal(await editor.inputValue(), "恢复短句");
  assert.equal(await page.locator(".dock-chip").count(), 2);
  assert.equal(await button("发送").isDisabled(), true);
  await button("移除 超限.txt").click();
  await rejection.click();
  await button("移除 资料.md").click();
  assert.equal(await page.locator(".dock-files").count(), 0);
  assert.equal(await editor.inputValue(), "恢复短句");
  if (
    process.env.APP_BIN &&
    process.platform === "darwin" &&
    process.arch === "arm64"
  ) {
    // Drive the real preload, IPC, session manager and editor. Stub only the
    // physical helper boundary, so the test can never request microphone access.
    await app.evaluate(({ BrowserWindow }) => {
      const cp = process.getBuiltinModule("child_process");
      const { EventEmitter } = process.getBuiltinModule("events");
      const { PassThrough } = process.getBuiltinModule("stream");
      const original = cp.spawn;
      globalThis.speechCommands = [];
      cp.spawn = (exe, ...args) => {
        if (!exe.endsWith("/PAtrickDictation")) return original(exe, ...args);
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.kill = () => child.emit("close", null);
        child.stdin.once("data", (chunk) => {
          const command = String(chunk).trim();
          globalThis.speechCommands.push(command);
          const text = command === "finish" ? "听写内容" : "不应出现的旧结果";
          child.stdout.end(JSON.stringify({ text }));
          setImmediate(() => child.emit("close", 0));
        });
        return child;
      };
      process.getBuiltinModule("module").syncBuiltinESMExports();
      BrowserWindow.getAllWindows()[0].isFocused = () => true;
    });
    await editor.evaluate((el) => el.setSelectionRange(2, 2));
    await button("语音输入").click();
    await button("结束听写").click();
    await page.waitForFunction(
      () =>
        globalThis.document.querySelector(".composer textarea").value ===
        "恢复听写内容短句",
    );
    await button("语音输入").click();
    await button("取消听写").click();
    await button("语音输入").waitFor();
    assert.equal(await editor.inputValue(), "恢复听写内容短句");
    await button("语音输入").click();
    await button("结束听写").waitFor();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1200, 780),
    );
    await page.getByTitle("无项目对话").click();
    await button("语音输入").waitFor();
    assert.equal(await editor.inputValue(), "");
    await page
      .locator("nav .work")
      .filter({ hasText: "恢复听写内容短句" })
      .click();
    assert.equal(await editor.inputValue(), "恢复听写内容短句");
    assert.deepEqual(await app.evaluate(() => globalThis.speechCommands), [
      "finish",
      "cancel",
      "cancel",
    ]);
    console.log("PASS simulated speech insertion, cancellation and navigation");
  }
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1200, 780),
  );
  await page.waitForFunction(() => globalThis.innerWidth > 860);

  // No authorized agent yet. Rejection must leave the editable original intact.
  const first =
    '  {\n\t"status":"completed",\n  "result":"原文 **星号** e\u0301 🌍"\n}  ';
  await editor.fill(first);
  await button("发送").click();
  await page.locator(".chat-error").waitFor();
  assert.equal(await editor.inputValue(), first);
  const [saved] = (await snapshot()).works;
  assert.equal(saved.status, "draft");
  assert.equal(saved.goal, first);
  assert.deepEqual(saved.messages, []);
  await assertDirect();
  await page.locator(".chat-error").click();

  await button("设置").click();
  const tabs = page.locator(".pane .tabs button");
  await tabs.first().waitFor();
  assert.deepEqual(await tabs.allTextContents(), [
    "偏好",
    "编排",
    "智能体",
    "聊天",
    "学习",
  ]);
  await button("编排").click();
  const policy = "仅用于选路的合成偏好";
  await page.getByLabel("编排", { exact: true }).fill(policy);
  await page.getByLabel("允许联网调研").uncheck();
  await button("智能体").click();
  assert.equal(await button("刷新状态").count(), 0);
  assert.equal(await button("检查版本").count(), 0);
  // Native Codex process isolation is available on macOS.
  if (process.platform === "darwin") {
    await page
      .locator(".pane .card")
      .filter({ hasText: "composer-example" })
      .waitFor();
    await page
      .getByRole("checkbox", { name: "允许 Codex", exact: true })
      .check();
    await button("保存设置").click();
    await button("已保存").waitFor();
    const settings = (await snapshot()).settings;
    assert.equal(settings.policy, policy);
    assert.deepEqual(settings.agents, ["Codex"]);
    await button("← 返回对话").click();
    assert.equal(await editor.inputValue(), first);
    assert.match(await button("权限设置").textContent(), /只读/);

    const work = async () =>
      (await snapshot()).works.find((w) => w.id === saved.id);
    const outgoing = page.locator(".chat-column .chat-message.outgoing.user");
    const incoming = page.locator(
      ".chat-column .chat-message.incoming:not(.streaming)",
    );
    const raw = page.locator(".message-source .raw-message");
    async function original(row, expected, literal = true) {
      const body = row.locator(".message-body");
      await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const before = await body.boundingBox();
      await row.hover();
      assert.deepEqual(
        await body.boundingBox(),
        before,
        "Hover moved the message",
      );
      if (literal) assert.equal(await body.textContent(), expected);
      await row.getByRole("button", { name: "查看原文" }).click();
      assert.equal(await raw.textContent(), expected);
      if (!literal) {
        // The last expanded reply overflows. Follow it, scroll back to the
        // top and return. Showing the jump button must cost zero layout space,
        // including the fractional part that clientHeight rounds away.
        const region = page.locator(".chat-scroll");
        const jump = page.locator(".chat-latest");
        const height = () =>
          region.evaluate((el) => el.getBoundingClientRect().height);
        await region.evaluate((el) => (el.scrollTop = el.scrollHeight));
        await jump.waitFor({ state: "detached" });
        const atEnd = await height();
        await region.evaluate((el) => (el.scrollTop = 0));
        await jump.waitFor();
        assert.equal(await height(), atEnd, "Jump button resized chat");
        await jump.click();
        await jump.waitFor({ state: "detached" });
        assert.equal(await height(), atEnd);
      }
      await button("返回正文").click();
      await raw.waitFor({ state: "detached" });
    }

    // The echo is produced from the decoded turn/start input. An added prompt,
    // a stripped character or projection as a legacy packet fails this check.
    await editor.press("Enter");
    await button("标记完成").waitFor();
    await assertDirect();
    const sent = await work();
    assert.equal(sent.native, true);
    assert.equal(sent.permission, "readOnly");
    assert.equal(sent.phase, "chat");
    assert.equal(sent.status, "waiting");
    assert.equal(sent.dispatch, "settled");
    assert.deepEqual(
      sent.messages.map((m) => [m.by, m.native, m.text]),
      [
        ["你", true, first],
        ["Codex", true, first],
      ],
    );
    assert.equal(await editor.inputValue(), "");
    await original(outgoing, first);
    await original(incoming, first);
    const background = (row) =>
      row
        .locator(".message-body")
        .evaluate((el) => globalThis.getComputedStyle(el).backgroundColor);
    assert.equal(await background(outgoing), "rgb(33, 33, 33)");
    assert.equal(await background(incoming), "rgba(0, 0, 0, 0)");

    await editor.fill(hold);
    await button("发送").dblclick();
    await button("停止本轮").waitFor();
    const stream = page.locator(".chat-message.streaming .message-plain");
    assert.equal(await stream.textContent(), hold);
    const running = await work();
    assert.equal(running.sessionId, sent.sessionId);
    assert.equal(running.generation, sent.generation + 1);
    assert.equal(running.dispatch, "accepted");

    const queued = "  排队的追问  ";
    const revised = "  修改后的原话\n\t保留缩进  ";
    const unsent = "不要自动发送的草稿";
    await editor.fill(queued);
    await button("加入队列").click();
    const editQueue = button("编辑排队消息 1");
    await editQueue.waitFor();
    await page.locator('.dock-primary[aria-busy="false"]').waitFor();
    const [line] = (await work()).queue;
    assert.equal(line.text, queued);
    await editor.fill("移除这一条");
    await editor.press("Enter");
    await button("移除排队消息 2").click();
    await button("移除排队消息 2").waitFor({ state: "detached" });
    await page.locator('.dock-primary[aria-busy="false"]').waitFor();
    await editor.fill(unsent);
    const edit = page.getByLabel("编辑排队消息", { exact: true });
    await editQueue.click();
    await edit.fill("取消编辑");
    await edit.press("Escape");
    assert.equal(await editor.inputValue(), unsent);
    await editQueue.click();
    assert.equal(await edit.inputValue(), queued);
    await edit.fill(revised);
    await button("保存").click();
    await editQueue.waitFor();
    assert.deepEqual(
      (await work()).queue.map((item) => [item.id, item.text]),
      [[line.id, revised]],
    );
    assert.equal(await editor.inputValue(), unsent);

    // Escape stops an active turn even when the main action is Queue.
    await editor.press("Escape");
    await button("恢复队列").waitFor();
    const paused = await work();
    assert.equal(paused.status, "paused");
    assert.equal(paused.queue[0].text, revised);
    assert.equal(await editor.inputValue(), unsent);
    await button("恢复队列").click();
    await button("标记完成").waitFor();
    const resumed = await work();
    assert.equal(resumed.sessionId, sent.sessionId);
    assert.deepEqual(resumed.queue, []);
    assert.deepEqual(
      resumed.messages.filter((m) => m.by === "你").map((m) => m.text),
      [first, hold, revised],
    );
    assert.equal(resumed.messages.at(-1).text, revised);
    assert.equal(await editor.inputValue(), unsent);
    await original(outgoing.last(), revised);
    // The agent may render this plain follow-up as Markdown. The source must
    // still preserve whitespace, including a trailing tab or space.
    await original(incoming.last(), revised, false);
    await assertDirect();
    assert.equal(await page.locator(".chat-error").count(), 0);
    console.log(
      "PASS native echo, source, colors, queue edit/remove, interrupt and explicit resume",
    );

    const link = button("回复此题");
    const unlink = button("取消关联");
    const idle = page.locator('.dock-primary[aria-busy="false"]');
    async function expectManual(title) {
      await page.getByText(title, { exact: true }).waitFor();
      await link.waitFor();
      await idle.waitFor();
      const current = await work();
      assert.equal(current.question.manualOnly, true);
      assert.equal(current.question.title, title);
      assert.equal(current.question.sourceSession.sessionId, sent.sessionId);
      assert.equal(
        (await page.locator(".chat").innerText()).split(title).length,
        2,
      );
      assert.equal(await button("标记完成").count(), 0);
      assert.equal(await button("提交验收").count(), 0);
      assert.equal(await page.locator(".native-request").count(), 0);
      assert.equal(await button("发送").count(), 1);
      return current;
    }
    await editor.fill(manual.ask);
    await editor.press("Enter");
    const firstPrompt = await expectManual(manual.first);
    await editor.fill(manual.ordinary);
    await editor.press("Enter");
    const nextPrompt = await expectManual(manual.second);
    assert.notEqual(nextPrompt.question.id, firstPrompt.question.id);
    assert.equal(nextPrompt.messages.at(-2).text, manual.ordinary);
    assert.equal(nextPrompt.messages.at(-2).questionId, undefined);
    assert.equal(nextPrompt.decisions.length, firstPrompt.decisions.length);

    await editor.fill(manual.answer);
    await editor.evaluate((el, png) => {
      const data = new globalThis.DataTransfer();
      data.items.add(
        new globalThis.File([Uint8Array.fromBase64(png)], "日报.png", {
          type: "image/png",
        }),
      );
      el.dispatchEvent(
        new globalThis.ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, manual.png);
    await button("日报.png").waitFor();
    const focused = () =>
      editor.evaluate((el) => el === globalThis.document.activeElement);
    await link.press("Enter");
    assert.ok(await focused());
    await unlink.click();
    assert.ok(await focused());
    await link.click();
    await editor.press("Escape");
    await link.waitFor();
    await editor.press("Escape");
    assert.equal(await editor.inputValue(), manual.answer);
    assert.equal(await button("日报.png").count(), 1);
    assert.equal((await work()).rev, nextPrompt.rev);

    await link.click();
    await button("权限设置").click();
    await button("只读").click();
    assert.equal(await unlink.count(), 0);
    await button("取消切换").click();
    await link.click();
    await page.getByTitle("无项目对话", { exact: true }).click();
    assert.equal(await editor.inputValue(), "");
    await page.locator("nav .work").filter({ hasText: "Codex" }).click();
    await link.waitFor();
    assert.equal(await editor.inputValue(), manual.answer);
    assert.equal(await button("日报.png").count(), 1);
    await link.click();
    await button("回答问题").waitFor();
    await page.locator(".dock-primary").dblclick();
    await button("标记完成").waitFor();
    await idle.waitFor();
    const answered = await work();
    assert.equal(answered.sessionId, sent.sessionId);
    assert.ok(!answered.question);
    assert.equal(answered.messages.length, nextPrompt.messages.length + 2);
    assert.equal(answered.messages.at(-2).questionId, nextPrompt.question.id);
    assert.equal(answered.messages.at(-2).text, manual.answer);
    assert.equal(answered.messages.at(-2).attachments[0].data, manual.png);
    assert.equal(answered.messages.at(-1).text, "已记录推送条件。");
    assert.equal(await link.count(), 0);
    assert.equal(await unlink.count(), 0);
    assert.equal(await page.locator(".dock-chip").count(), 0);
    assert.equal(await editor.inputValue(), "");
    assert.equal(await page.locator(".chat-error").count(), 0);
    console.log(
      "PASS ordinary send, local unlink, navigation and one linked native reply with image",
    );
    if (process.env.PATRICK_CHAT_PERF === "1") {
      const { measureConversation } =
        await import("./fixtures/conversation-timing.mjs");
      await measureConversation({ app, page, editor, hold, profile, snapshot });
    }
  } else {
    console.log(
      "Native Codex echo requires macOS isolation. Only editor and picker checks ran.",
    );
  }
  assert.deepEqual(errors, []);
  console.log("PASS composer", JSON.stringify({ empty, multi, tall, narrow }));
} finally {
  try {
    await app?.close();
  } finally {
    await profile.clean();
  }
}
