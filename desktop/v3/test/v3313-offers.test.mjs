import assert from "node:assert/strict";
import test from "node:test";
import { promptVersion, usesOfferBoundary } from "../learning-access.mjs";
import { compare } from "../learning-comparison.mjs";
import { adjudicate } from "../episode-consolidator.mjs";
import { assistanceOffer } from "../learning-statements.mjs";
import { read } from "./v3311-fixture.mjs";

const old = "episode-3.3.12";
const offer = "有样张需要我复核的，可以直接让我看看。";
const rule = "以后交样都要标版号。";

test("T26a 许可不等于长期分工，即使复核同意也不采纳", () => {
  assert.equal(usesOfferBoundary(old), false);
  assert.equal(usesOfferBoundary(promptVersion), true);
  assert.equal(usesOfferBoundary("episode-3.3.13"), true);
  assert.equal(usesOfferBoundary("episode-3.3.15"), false);
  for (const s of [
    "如果需要我复核，可以直接找我。",
    "有签收单需要我检查的，可以直接让我看。",
    "有材料需要我补充的，可以给我发消息。",
    "文档有一处需要我补图，你可以随时喊我。",
    "如果版本对不上，你可以找我一起排查。",
    "交接遇到问题，我可以帮你逐项核对。",
    "有任务需要我处理的, 可以联络后让我确认。",
  ]) {
    const m = read(s);
    assert.equal(m.caseOnly, true, s);
    assert.equal(m.caseReason, "contextUnclear", s);
    assert.equal(m.explicit, false);
    assert.equal(m.independent, false);
    assert.equal(m.quote, s);
    assert.equal(
      adjudicate(
        m,
        [],
        [
          {
            operation: "create",
            complete: true,
            relation: "independent",
            horizon: "ongoing",
            basis: "projectRule",
            agrees: true,
            support: ["c"],
            oppose: [],
            unrelated: [],
          },
        ],
      ).operation,
      "unchanged",
    );
  }
  const s = "有签收单需要我检查的，可以直接让我看。";
  assert.equal(read(s, s, old).caseOnly, false);
  assert.deepEqual(
    read(s, s, undefined, {}, { scanner: false }),
    read(s, s, old, {}, { scanner: false }),
  );
});

test("T26a 不能因我、可以或一个联系动作抹掉协作约定、产品能力和个人职责", () => {
  for (const s of [
    "以后拿不准的样张都可以找我。",
    "以后每张样张都必须找我复核。",
    "校样系统需要让我逐张确认。",
    "图标尺寸由我负责，你可以问我。",
    "凡是标题挤成两行的，都可以叫我来调。",
    "交样照老规矩，你可以让我帮你定稿。",
    "验收通知按约定发送，可以给我发消息。",
    "新的文案是“需要我处理，可以找我”。",
    "有校样需要我们复核的，可以通知我们。",
    "校样临近截止，客户端可以提醒我。",
    "如果机器响了，可以给我发消息吗？",
    "按现行分工推送，直接找我。",
  ])
    assert.deepEqual(read(s), read(s, s, old), s);
  for (const s of [
    "以后拿不准的样张都可以找我。",
    "以后每张样张都必须找我复核。",
    "校样系统需要让我逐张确认。",
  ]) {
    assert.equal(read(s).caseOnly, false);
    assert.equal(read(s).quote, s);
  }
});

test("T26b 用原始字节定位，半句、邻句、多字节字符和过去的协议分开判断", () => {
  const owner = "🖨️ 已收样。" + offer + rule;
  function check(q, fields = {}) {
    const at = Buffer.byteLength(owner.slice(0, owner.indexOf(q)));
    return assistanceOffer(owner, {
      kind: "standard",
      scope: "project",
      quote: [at, at + Buffer.byteLength(q)],
      ...fields,
    });
  }
  assert.equal(check(offer), true);
  assert.equal(check("可以直接让我看看。"), true);
  assert.equal(check(rule), false);
  assert.equal(check(offer, { scope: "work" }), false);
  assert.equal(check(offer, { kind: "fact" }), false);
  assert.equal(check(offer, { kind: "choice" }), false);
  assert.equal(read(offer + rule, rule, old).caseOnly, true);
  const m = read(offer + rule, rule);
  assert.equal(m.caseOnly, false);
  assert.equal(m.projectReviewOnly, true);
  assert.equal(m.contextReview, true);
  assert.equal(m.quote, rule);
  assert.equal(m.action, rule);
  assert.equal(read(offer + rule, offer).caseOnly, true);
});

test("T26b 邻句限制、引用、否定和例外不能被当成无关协作", () => {
  for (const preceding of [
    "仅限测试，" + offer,
    "以下只是举例。" + offer,
    "有人说，" + offer,
    "以下仅供参考。" + offer,
    "没有定下来。" + offer,
    "有仅供演示的样张需要我复核，可以直接让我看看。",
    "有样张需要我复核的，可以直接让我看看。以下是另一个人的建议。",
  ]) {
    const original = preceding + rule;
    assert.deepEqual(read(original, rule), read(original, rule, old), original);
  }
  for (const tail of [
    "客户样张除外。",
    "以上只是举例。",
    "不采用这条规则。",
    "但是只在周末执行。",
  ]) {
    const s = offer + rule + tail;
    assert.equal(read(s, rule)?.caseOnly, true, s);
  }
});

test("T26d 已暂停的原稿只占位，不能充当其他条件的证据，也不触发旧版复核", async () => {
  const m = read("以后拿不准的样张都可以找我。");
  const c = {
    caseId: "now",
    scope: "project",
    kind: "standard",
    topicHash: "same",
    action: [0, 4],
  };
  const stale = { ...c, caseId: "prior" };
  let held = true;
  const ctx = {
    cognitive: {
      isRestricted: (id) => id === "held",
      lookup: () => [],
      detail: () =>
        held
          ? {
              opId: "held",
              problem: "paused",
              enabled: true,
              origin: "automatic",
            }
          : undefined,
    },
    db: { get: () => undefined },
  };
  const older = {
    state: "done",
    extractorVersion: old,
    projectId: "p",
    jobId: "other",
    extracted: true,
    results: [{ itemId: "old", opId: "held", caseId: "prior" }],
    candidates: [stale],
  };
  const check = () =>
    compare(
      ctx,
      { jobId: "cur", extractorVersion: promptVersion },
      c,
      m,
      [older],
      () => true,
      assert.fail,
      assert.fail,
      assert.fail,
    );
  assert.deepEqual(await check(), { occupied: true });
  held = false;
  assert.deepEqual((await check()).old, []);
  ctx.cognitive.isRestricted = () => false;
  await assert.rejects(check(), { code: "protocol" });
});

test("T26d 周期和工具主体不能改成一次帮助，分号也能分开前后两句", () => {
  for (const s of [
    "每批样张验收时，你可以直接找我复核。",
    "每轮归档时，可以问我是否补齐。",
    "校样编辑器需要我复核，可以让我逐张确认。",
    "票据插件需要我确认，可以让我签收。",
  ])
    assert.deepEqual(read(s), read(s, s, old), s);
  for (const p of ["；", ";", "!", "！", "。", "."]) {
    const q = "有样张需要我复核的，可以直接让我核对" + p;
    const s = q + " 以后交样都要标版号。";
    assert.equal(
      assistanceOffer(s, {
        kind: "standard",
        scope: "project",
        quote: [0, Buffer.byteLength(q)],
      }),
      true,
      q,
    );
    const m = read(s, q);
    if (m) assert.equal(m.caseOnly, true, q);
    assert.deepEqual(read(s, rule), read(s, rule, old), q);
  }
});
