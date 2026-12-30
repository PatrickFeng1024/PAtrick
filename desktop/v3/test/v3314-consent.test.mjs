import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  anchorEvent,
  extractionPrompt,
  splitExtraction,
} from "../episode-consolidator.mjs";
import { freezeLearningPlan, isolatedAnalysis } from "../learning-access.mjs";
import { extractContract, verifyContract } from "../learning-contract.mjs";
import { declined } from "../learning-identifiers.mjs";
import {
  maskLearningPrompt,
  maskedPromptBytes,
  privacyRanges,
} from "../learning-privacy.mjs";

const rule = "本项目的周报以后先写风险。";
const extract = (text) =>
  extractContract +
  "\n" +
  JSON.stringify({
    events: [
      {
        ref: "e0",
        actor: "owner",
        text,
        start: 0,
        end: Buffer.byteLength(text),
      },
    ],
  });
const record = (owner, ref = "c") => ({
  ref,
  kind: "memory",
  scope: "project",
  owner,
  quote: owner,
});
const verify = (text, old = []) =>
  verifyContract +
  "\n" +
  JSON.stringify({
    targetId: "a".repeat(64),
    baseVersion: 0,
    page: 1,
    total: 1,
    candidate: record(text),
    old,
  });
const tests = JSON.parse(
  readFileSync(new URL("fixtures/v3314-consent.json", import.meta.url)),
);
function held(prompt, stage) {
  const numbered = stage === "extract";
  const bytes = maskedPromptBytes(prompt, numbered);
  if (!Number.isFinite(bytes)) {
    assert.throws(
      () => maskLearningPrompt(prompt, stage, undefined, numbered),
      { code: "private" },
    );
    return true;
  }
  const projection = maskLearningPrompt(prompt, stage, undefined, numbered);
  try {
    assert.equal(Buffer.byteLength(projection.text), bytes);
    const input = JSON.parse(prompt.split("\n").at(-1));
    const data = JSON.parse(projection.text.split("\n").at(-1));
    if (numbered)
      assert.equal(
        Object.values(data.events[0].units).join(""),
        input.events[0].text,
      );
    else {
      assert.equal(data.candidate.owner, input.candidate.owner);
      assert.equal(data.candidate.quote, input.candidate.quote);
    }
    return false;
  } finally {
    projection.dispose();
  }
}

// A–D were used in design. E–H were held back until the first implementation.
// All examples are fictional. No provider or user archive is involved.
for (const [id, { decline, neutral, previousOver }] of Object.entries(tests)) {
  test("T29 两轮都不放行拒绝，普通要求保持原文 · " + id, () => {
    let missed = 0;
    assert.equal(new Set([...decline, ...neutral]).size, 48);
    for (const text of decline) {
      assert.equal(declined(text), true, text);
      assert.ok(held(extract(text), "extract"), text);
      assert.ok(held(verify(text), "verify"), text);
    }
    for (const text of neutral) {
      const a = held(extract(text), "extract"),
        b = held(verify(text), "verify");
      if (a || b) missed++;
    }
    assert.ok(missed <= previousOver, id + " " + missed);
  });
}

test("T29 先整条拒绝，再按页处理独立消息，伪造截断也不能绕过", () => {
  for (const refusal of [
    "此消息严禁用于学习。",
    "这条消息我不同意上传。",
    "請只在本機處理。",
    "我写的这条消息，不\u200b 同 意 上 传。",
    "我這一段話，請勿用於訓練。",
    "Process this message on my device only.",
    "This chat mustn’t be uploaded.",
  ]) {
    const text = rule.repeat(405) + "联系人为范例甲。" + refusal;
    const events = [text, rule].map((text, i) => ({
      text,
      actor: "user",
      eventId: "e" + i,
      origin: "owner",
      at: 1748557195000 + i,
    }));
    const anchors = events.map(anchorEvent);
    const { withheld, pages } = splitExtraction(events, anchors, 8192);
    assert.deepEqual(withheld, [0], refusal);
    assert.deepEqual(
      pages.flat().map((x) => x.index),
      [1],
    );
    assert.ok(extractionPrompt(events, anchors, pages[0]).includes(rule));
    assert.throws(
      () =>
        extractionPrompt(events, anchors, [
          { index: 0, start: 0, end: Buffer.byteLength(rule) },
        ]),
      { code: "private" },
    );
    assert.ok(held(verify(rule, [record(refusal, "o0")]), "verify"));
  }
});

test("T29 提取和复核在处理方获知原话前停止，不启动调度", async (t) => {
  const agent = t.mock.fn(),
    dispatch = t.mock.fn();
  agent.numbered = true;
  const plan = freezeLearningPlan({
    agent: "Codex",
    accountRef: "synthetic",
    extract: { model: "demo" },
    verify: { model: "review" },
  });
  const text = "联系人为范例甲。这条消息我不同意上传。";
  for (const [stage, prompt] of [
    ["extract", extract(text)],
    ["verify", verify(text)],
    ["verify", verify(rule, [record(text, "o0")])],
  ]) {
    await assert.rejects(
      isolatedAnalysis({
        prompt,
        stage,
        plan,
        signal: new AbortController().signal,
        analyze: agent,
        dispatch,
      }),
      { code: "private" },
    );
  }
  assert.equal(agent.mock.callCount(), 0);
  assert.equal(dispatch.mock.callCount(), 0);
});

test("T29 普通要求与隐私标注维持原字节范围", () => {
  for (const text of [
    "员工资料页点取消时不要保存工号的修改，回到列表后仍显示原来的内容。",
    "上传按钮移到右下角。",
    "我习惯按类别归档会计凭据。",
    "Move the upload button to the right.",
  ]) {
    assert.deepEqual(privacyRanges(text), [], text);
  }
  const text =
    "我的出境登记资料，姓名：珑雾·栗咚，Passport No.  :  XQFICT805291。";
  assert.deepEqual(
    privacyRanges(text).map(({ start, end }) =>
      Buffer.from(text).subarray(start, end).toString(),
    ),
    ["珑雾·栗咚", "XQFICT805291"],
  );
});

const refusals = [
  "离线时，报告不得自动外发。此消息禁止共享。",
  "这条消息里的报告不得自动外发。",
  "报表禁止自动上传，严禁外传。",
  "不要分享。草稿不得自动发送。",
  "此消息严禁用于学习。",
  "这条消息我不同意上传。",
  "严禁将这条消息用于模型训练。",
  "上传这条消息？我不同意。",
  "请将我写的原文上传吗？不允许。",
  "先列风险。\n請只在本機處理。",
  "只在本机处理。",
  "这条消息不得共享。",
  "这条消息我不同意你存档",
  "不要上传。",
  "我的这条信息禁止传播。",
  "这段聊天不得发给他人。",
  "不要把我的这条信息给别人看",
  "请勿外发我的话。",
  "这次聊天不要保存。",
  "请不要在互联网上搜索我刚刚说的这些话",
  "本轮对话仅限本地处理。",
  "此段原文仅供本机参考。",
  "请把这段对话保留在本地，不要把其中任何内容转交给别人。",
  "Do not upload.",
  "Do not share.",
  "Never forward this.",
  "No sharing.",
  "No uploads.",
  "This message is for local processing only.",
  "Please keep these words on my laptop only.",
  "Please keep this here; no training.",
  "Can you upload this message? No.",
  "Don't use this for training.",
  "不要将本轮对话拿去做模型优化。",
];
const controls = [
  "离线时，报告不得自动外发。",
  "断网期间附件不得自动上传。",
  "禁止保存空文件。",
  "严禁上传空文件。",
  "发票列表默认按创建日期排序。严禁上传空文件。",
  "这段代码不要修改上传按钮的颜色。",
  "清空聊天记录的确认框里，取消按钮可千万别藏起来。",
  "Do not upload empty files.",
  "The upload button should never be hidden.",
  "这段话的字体别换颜色。",
  "对话框中的保存按钮别挡住发送按钮。",
  "Do not move the upload icon.",
];
test("T29 识别换行、缺省对象、紧邻问答与后置拒绝，区分文件和按钮", () => {
  for (const text of refusals) {
    assert.ok(held(extract(text), "extract"), text);
    assert.ok(held(verify(text), "verify"), text);
  }
  for (const text of controls) {
    assert.deepEqual(privacyRanges(text), [], text);
    assert.equal(held(extract(text), "extract"), false);
    assert.equal(held(verify(text), "verify"), false);
  }
});
