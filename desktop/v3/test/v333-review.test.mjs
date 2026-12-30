import test from "node:test";
import assert from "node:assert/strict";
import {
  anchorEvent,
  materialize,
  restoredCases,
  adjudicate,
  verificationPages,
  parseVerification,
} from "../episode-consolidator.mjs";
import { promptVersion } from "../learning-access.mjs";
import { maskLearningPrompt } from "../learning-privacy.mjs";
import { verifyContract } from "../learning-contract.mjs";
const focus = "如果站点停运，提醒服务必须暂停推送。";
const lead = "研发需求：";
const neighbor = "后台导入工单时，校验器显示文件大小。";
const source = lead + focus + neighbor;
function restore(text = source, quote = focus, extra = {}) {
  const events = [
    {
      eventId: "s",
      actor: "user",
      origin: "owner",
      at: 1748554195000,
      text,
      ...extra.event,
    },
  ];
  const job = {
    extractorVersion: promptVersion,
    jobId: "j",
    sessionKey: "s",
    workId: "w",
    projectId: "p",
    scanner: true,
    anchors: events.map(anchorEvent),
    ...extra.job,
  };
  job.cases = restoredCases(job, events);
  const start = Buffer.byteLength(text.slice(0, text.lastIndexOf(quote)));
  const pos = [start, start + Buffer.byteLength(quote)];
  const c = {
    index: 0,
    caseId: job.cases[0]?.caseId,
    quote: pos,
    action: pos,
    scope: "project",
    duration: "long",
    stance: "affirm",
    kind: "standard",
    projectBasis: "projectRule",
    ...extra.candidate,
  };
  return materialize(job, c, events);
}
const meta = { targetId: "a".repeat(64), page: 1, baseVersion: 1 };
function review(changes = {}) {
  return parseVerification(
    {
      ...meta,
      basis: "projectRule",
      complete: true,
      relation: "independent",
      horizon: "ongoing",
      operation: "support",
      support: ["c"],
      oppose: [],
      agrees: true,
      ...changes,
    },
    { ...meta, refs: ["c"], reviewMode: "compare" },
    true,
  );
}

test("T13 一条完整条件同时保留动作与否定，核对邻句，不变成无条件默认值", () => {
  const rule = restore();
  assert.equal(rule.contextReview, true);
  const ordinary = "泊位清单默认按靠岸时间排序。";
  const incomplete = review();
  delete incomplete.relation;
  assert.equal(
    adjudicate(restore(ordinary, ordinary), [], [incomplete]).reason,
    "contextUnclear",
  );
  assert.equal(rule.owner, source);
  assert.equal(rule.quote, focus);
  assert.equal(rule.action, focus);
  assert.equal(rule.conditions.workType, "unknown");
  assert.equal(rule.conditions.audience, "unknown");
  assert.equal(rule.explicit, true);
  assert.equal(rule.independent, false);
  assert.equal(adjudicate(rule, [], [review()]).maturity, "active");
  const unbound = restore(source, focus, { job: { projectId: null } });
  assert.equal(unbound.referenceOnly, true);
  assert.equal(adjudicate(unbound, [], [review()]).maturity, "emerging");
});
test("T13 新语境分支不得给旧协议、临时、疑问或缺授权的证据补权", () => {
  for (const extra of [
    { event: { ownerVerified: false } },
    { event: { suggestion: true } },
    { event: { questionId: "q" } },
    { event: { pasted: true } },
    { job: { extractorVersion: "episode-3.3.2" } },
    ...[
      { ambiguous: true },
      { optionHash: "opt" },
      { questionLinked: true },
      { fragment: true },
      { scope: "global" },
      { influenced: true },
      { pageRange: [0, Buffer.byteLength(focus + lead)] },
      { stance: "uncertain" },
      { duration: "once" },
      { duration: "unknown" },
    ].map((candidate) => ({ candidate })),
  ]) {
    const row = restore(source, focus, extra);
    assert.equal(row.caseOnly, true, JSON.stringify(extra));
    assert.equal(row.contextReview, undefined);
  }
  const multi = focus.replace("，", "，\n");
  assert.equal(restore(multi, multi).caseReason, "contextUnclear");
  const hidden = focus.replace("站点", "ops@example.org 的站点");
  assert.equal(restore(hidden, hidden).caseReason, "privacy");
});
test("T13 联系方式只替换局部，依赖私密对象的限制不得截走后发布", () => {
  const email = "ops@example.org";
  const owner = source + "联系人为 " + email + "。";
  const rule = restore(owner);
  assert.equal(rule.contextReview, true);
  const [page] = verificationPages(
    { ref: "c", owner: rule.owner, quote: rule.quote },
    [],
    meta.targetId,
    1,
    8192,
  );
  const handle = maskLearningPrompt(page.text, "verify");
  try {
    assert.ok(!handle.text.includes(email));
    assert.match(handle.text, /⟦P:[a-zA-Z0-9_-]{43}⟧/u);
    assert.ok(handle.text.includes(focus));
  } finally {
    handle.dispose();
  }
  const limited = restore(source + "但 " + email + " 维护的站点除外。");
  assert.equal(limited.caseOnly, true);
  assert.equal(limited.caseReason, "privacy");
});

test("T14 复核标明脱敏后原话的第几处，不能越界、回传位置或读取首次分类", () => {
  const quote = "泊位列表默认按到港时间排序。";
  const owner = "联系人 ops@example.org。" + quote + quote;
  const r = restore(owner, quote);
  assert.equal(r.occurrence, 2);
  const row = { ref: "c", owner, quote, occurrence: r.occurrence };
  const [page] = verificationPages(row, [], meta.targetId, 1, 8192);
  const handle = maskLearningPrompt(page.text, "verify");
  try {
    assert.ok(!handle.text.includes("ops@example.org"));
    const data = JSON.parse(handle.text.split("\n").at(-1));
    assert.equal(data.candidate.occurrence, 2);
    assert.equal(data.candidate.projectBasis, undefined);
  } finally {
    handle.dispose();
  }
  for (const occurrence of [0, 3, 1.5, "1"]) {
    const prompt =
      verifyContract +
      "\n" +
      JSON.stringify({
        ...meta,
        total: 1,
        candidate: { ...row, occurrence },
        old: [],
      });
    assert.throws(() => maskLearningPrompt(prompt, "verify"), {
      code: "private",
    });
  }
  assert.throws(() => review({ occurrence: 1 }), { code: "format" });
});
test("T14 复核必须逐页确认完整和独立，矛盾、漏字段或滥用文本不能影响旧项", () => {
  const rule = {
    explicit: true,
    projectBasis: "projectRule",
    contextReview: true,
  };
  const yes = review();
  for (const relation of [
    "limited",
    "suggested",
    "denied",
    "unclear",
    undefined,
  ]) {
    const no = review({ relation });
    assert.deepEqual(
      adjudicate(rule, [], [yes, JSON.parse(JSON.stringify(no))]),
      { operation: "unchanged", reason: "contextUnclear" },
    );
  }
  assert.throws(() => review({ relation: "owner@example.invalid" }), {
    code: "format",
  });
  for (const v of [
    { ...yes, agrees: false, oppose: ["o1"] },
    {
      ...yes,
      operation: "conflict",
      support: [],
      unrelated: ["c"],
      oppose: ["o1"],
    },
    { ...yes, complete: false, oppose: ["o1"] },
    { ...yes, operation: "reject", oppose: ["o1"] },
    { ...yes, operation: "limit", oppose: ["o1"] },
  ])
    assert.equal(
      adjudicate(rule, [{ ref: "o1" }], [yes, v]).operation,
      "unchanged",
    );
  assert.equal(
    adjudicate(rule, [], [{ ...yes, relation: undefined }]).reason,
    "contextUnclear",
  );
  assert.equal(adjudicate(rule, [], [yes]).operation, "support");
});

test("T13 本人没确认的转述不会因复核误判而降级本人原标准", () => {
  const old = "列表每页必须显示20条。",
    rule = "列表每页显示50条。",
    stable = "列表每页必须显示50条。";
  const prior = restore(old, old);
  assert.equal(prior.explicit, true);
  for (const claim of [rule, stable])
    for (const text of [
      "客户已确认，" + claim + "我没有确认。",
      "对方说：" + claim,
      "同事已经同意。" + claim,
      claim + "本人并没有确认。",
      claim + "我尚未批准。",
      claim + "我还没同意。",
      "客户要求" + claim,
    ]) {
      const x = restore(text, claim);
      assert.equal(x.caseOnly, true, text);
      assert.equal(x.explicit, false, text);
      assert.equal(x.contextReview, undefined);
      assert.equal(
        adjudicate(
          x,
          [{ ...prior, ref: "o1" }],
          [{ ...review(), operation: "create", unrelated: ["o1"] }],
        ).operation,
        "unchanged",
      );
    }
  const official = "客户确认按钮默认隐藏。";
  assert.equal(restore(official, official).explicit, true);
});

test("T13 分页提取只能用整条消息复核，超出预算不按最后一页推断", () => {
  const rule = "车辆列表默认按返场时间排序。";
  for (const count of [8, 235]) {
    const prefix = "检查派单台示例和页面细节。".repeat(count);
    const text = prefix + rule;
    const x = restore(text, rule, {
      candidate: {
        pageRange: [Buffer.byteLength(prefix), Buffer.byteLength(text)],
      },
    });
    assert.equal(x.explicit, true);
    assert.equal(x.owner, text);
    const check = () =>
      verificationPages(
        { owner: x.owner, quote: x.quote, ref: "c" },
        [],
        meta.targetId,
        0,
        8192,
      );
    if (count === 235) assert.throws(check, { code: "oversize" });
    else
      assert.equal(
        JSON.parse(check()[0].text.split("\n").at(-1)).candidate.owner,
        text,
      );
  }
});

test("T23 提取编号不改变句界，复核端误判完整也不能扩大适用范围", () => {
  const rule = "车辆列表默认按返场时间排序。";
  const raw = rule.slice(0, -1);
  for (const [owner, quote = rule] of [
    ["夜班，" + rule],
    ["等所有返场信息都补齐了，" + rule],
    ["请先做早班的展示。晚班还是按工号。" + rule],
    [rule + "有待修车辆要排在前面。"],
    ["🚢 接驳站：" + rule],
    ["夜班交接页\n库区编号固定在首列。\n" + rule],
    ["晚班的专用要求。编号显示在首列。" + rule],
    ["外场车辆清单\n\n登记号加粗。" + rule],
    [raw + "，分拨中心除外。", raw],
    [rule + "\n我指的是园区的自有车辆。"],
    [rule + "我刚才忘了，临时车要单列。"],
    [rule + "冷链车改按出库顺序。"],
    [rule + "团体票不适用。"],
  ]) {
    for (const projectId of ["p", null]) {
      const x = restore(owner, quote, {
        job: { projectId },
        candidate: { perItem: true },
      });
      assert.equal(x.caseOnly, true, owner);
      assert.equal(x.explicit, false);
      assert.equal(x.referenceOnly, false);
      assert.notEqual(adjudicate(x, [], [review()]).maturity, "active");
    }
  }
  for (const owner of [
    rule,
    "仓库新增两个库位。" + rule,
    "库房的摄像头换好了，" + rule,
    rule + "大厅的窗台下面有盆花。",
    "要求：" + rule,
  ]) {
    const x = restore(owner, rule, { candidate: { perItem: true } });
    assert.equal(x.explicit, true, owner);
    assert.equal(x.quote, rule);
    assert.equal(x.action, "按返场时间排序");
    assert.equal(x.conditions.audience, "any");
  }
  const owner = "夜班，" + rule;
  const bounded = restore(owner, owner, { candidate: { perItem: true } });
  assert.equal(bounded.quote, owner);
  assert.equal(bounded.conditions.audience, "unknown");
  assert.equal(bounded.action, owner);
});
