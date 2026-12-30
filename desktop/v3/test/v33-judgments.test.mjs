import test from "node:test";
import assert from "node:assert/strict";
import {
  anchorEvent,
  restoredCases,
  splitExtraction,
  extractionPrompt,
  parseExtraction,
  materialize,
  verificationPages,
  parseVerification,
  adjudicate,
} from "../episode-consolidator.mjs";
import { fingerprint } from "../learning-access.mjs";
import {
  privacyRanges,
  maskedPromptBytes,
  maskLearningPrompt,
} from "../learning-privacy.mjs";
import { extractContract, verifyContract } from "../learning-contract.mjs";

const at = Date.parse("2026-08-12T07:00:00Z");
const email = "sample@example.invalid";
const rule = "以后内部文档统一用中文";
const owner = (text, extra = {}) => ({
  actor: "user",
  eventId: "reply",
  origin: "owner",
  at,
  text,
  ...extra,
});
const proposal = (ownerQuote, extra = {}) => ({
  answerRef: "e0",
  ownerQuote,
  kind: "standard",
  stance: "affirm",
  duration: "long",
  scope: "project",
  ...extra,
});
function source(events, overrides = {}) {
  const job = {
    jobId: "j",
    sessionKey: "s",
    workId: "w",
    lineageId: "family",
    projectId: "p",
    sourceRef: "synthetic",
    anchors: events.map(anchorEvent),
    ...overrides,
  };
  job.cases = restoredCases(job, events);
  return { job, events };
}
const pageFor = ({ job, events }) =>
  splitExtraction(events, job.anchors, 8192).pages[0];
function read(f, candidates, page = pageFor(f)) {
  const data = {
    coverage: page.map((r) => "e" + r.index),
    missing: [],
    candidates,
  };
  return parseExtraction(data, f.job, f.events, page);
}
function result(text, quote = text, fields = {}, event = {}, job = {}) {
  const f = source([owner(text, event)], job);
  const [c] = read(f, [proposal(quote, fields)]).candidates;
  return materialize(f.job, c, f.events);
}
const agrees = (...old) => [
  { operation: "support", support: ["c", ...old], oppose: [], agrees: true },
];
function local(x, why) {
  assert.equal(x.caseOnly, true, x.owner);
  assert.equal(x.explicit, false);
  assert.equal(x.independent, false);
  assert.equal(x.caseReason, why);
  assert.equal(adjudicate(x, [], agrees()).operation, "unchanged");
}

test("T1 · 可信工作与来源改绑会改变指纹，旧投影的字段和顺序不变", () => {
  const e = owner(rule);
  const legacy = anchorEvent(e).context;
  assert.equal(
    legacy,
    fingerprint(
      e.digest,
      e.origin,
      e.turnKey,
      e.locator,
      e.workId,
      e.projectId,
      e.lineageId,
      e.channel,
      e.optionId,
      e.selectedOptionId,
      e.choiceIndex,
      e.constraints,
      e.requiresApproval,
      e.kind,
      e.aliases,
      e.sourceRev,
      e.sourceRef,
      e.accountRef,
      e.sessionId,
      e.recommendation,
      e.directory,
    ),
  );
  for (const key of ["verifiedWorkId", "verifiedLineageId"]) {
    const bound = anchorEvent({ ...e, [key]: "first" }).context;
    assert.notEqual(bound, legacy);
    assert.notEqual(bound, anchorEvent({ ...e, [key]: "second" }).context);
  }
});

test("T3 · 同一回答有单次要求、常规、问题和错误提议，逐字节保留独立意图", () => {
  const text = "这次先给摘要🚲。  " + rule + "。上次的图标能复用吗？";
  const f = source([owner(text)]);
  const { candidates, unverified } = read(f, [
    proposal("这次先给摘要🚲"),
    proposal(rule, { action: "中文" }),
    proposal(" " + rule + "。 ", { action: "中文" }),
    proposal("上次的图标能复用吗"),
    proposal("同义改写"),
    proposal(""),
  ]);
  assert.deepEqual(unverified, [0]);
  assert.equal(candidates.length, 3);
  assert.equal(candidates[1].quote[0], Buffer.byteLength("这次先给摘要🚲。  "));
  const [once, good, question] = candidates.map((c) =>
    materialize(f.job, c, f.events),
  );
  local(once, "once");
  local(question, "ambiguous");
  assert.equal(good.explicit, true);
  assert.equal(good.action, "中文");
  assert.equal(good.conditions.audience, "internal");
  assert.equal(adjudicate(good, [], agrees()).maturity, "active");
  assert.throws(() => read(f, [proposal("统一改写成中文")]), {
    code: "format",
  });
  assert.throws(() => read(f, [proposal(rule, { answerRef: "e9" })]), {
    code: "format",
  });
  assert.throws(
    () => read(source([owner(rule + "。" + rule + "。")]), [proposal(rule)]),
    { code: "format" },
  );
});

test("T3 · 相邻事实与偏好分开，项目惯例、长期禁止和明确更正保留完整意思", () => {
  const text = "我负责移动端，习惯先看结论。";
  for (const [quote, kind] of [
    ["我负责移动端", "fact"],
    ["习惯先看结论", "preference"],
  ]) {
    const x = result(text, quote, { kind });
    assert.equal(x.explicit, true);
    assert.equal(x.kind, "memory");
    assert.equal(x.quote, quote);
  }
  for (const raw of [
    "本项目内部文档统一用中文。",
    "这个项目的惯例是周报先写结论",
    "这个项目的文档都写中文。",
    "项目文档统一用中文。",
    "我希望你以后内部文档都用中文。",
    "这个项目以后内部文档统一用中文！",
  ])
    assert.equal(result(raw).explicit, true, raw);
  const negative = "以后内部文档不要使用英文。";
  const x = result(negative, negative, { action: "英文" });
  assert.equal(x.explicit, true);
  assert.equal(x.action, negative);
  assert.equal(
    result("更正，以后内部文档改用英文。", undefined, { kind: "correction" })
      .correction,
    true,
  );
});

test("T3 · 不能删减主语、限定、反对或例外，不能把命令和建议变成长期规则", () => {
  for (const [text, quote] of [
    ["只在本月，" + rule + "。", rule],
    ["如果客户同意，" + rule + "。", rule],
    [rule + "，除非对外。", rule],
    [rule + "。其他项目除外。", rule],
    [rule + "。但只在本项目。", rule],
    [rule + "。我不同意。", rule],
    [rule + "，我不同意。", rule],
    ["我不同意。", "同意"],
    ["我的规则是" + rule + "。", rule],
    ["只有客户签字后才用英文。", "用英文"],
    ["以后内部文档不要使用英文。", "使用英文"],
    ["以后内部文档用中文吗？", "以后内部文档用中文"],
    ["仅限本次：\n" + rule, rule],
    ["以后内部文档用中文，其他项目除外。"],
    ["只在内部发布时，以后周报先写摘要。"],
    ["如果以后内部文档用中文就好了。"],
    ["必须给出三种方案。"],
    ["检查默认设置。"],
    ["整理验收标准。"],
    ["提取内容并按规范格式化。"],
    ["本项目必须马上处理这个问题。"],
    ["以后内部文档用中文，但外部用英文。"],
    ["以后内部文档写中文，对外用英文。"],
    ["我不同意，" + rule, rule],
    ["按你的建议，" + rule, rule],
    ["请帮我选一个默认方案。"],
    ["把报告翻译成中文。"],
    ["我选 B。"],
    ["按你的建议，以后用中文。"],
  ]) {
    const x = result(text, quote);
    assert.equal(x.caseOnly, true, text);
    assert.equal(x.explicit, false, text);
    assert.equal(adjudicate(x, [], agrees()).operation, "unchanged", text);
  }
  local(
    result(rule, rule, { kind: "rejection", stance: "reject" }),
    "ambiguous",
  );
  local(result(rule, rule, { recommendationSeen: true }), "influence");
  for (const event of [
    { origin: "unverified" },
    { autoReply: true },
    { pasted: true },
    { forwarded: true },
    { at: null },
  ]) {
    const f = source([owner(rule, event)]);
    assert.deepEqual(splitExtraction(f.events, f.job.anchors, 8192), {
      pages: [],
      withheld: [0],
    });
    const forged = [{ index: 0, start: 0, end: Buffer.byteLength(rule) }];
    assert.throws(() => extractionPrompt(f.events, f.job.anchors, forged), {
      code: "private",
    });
    // Even an old response received before upgrading cannot confer authority.
    const [c] = read(f, [proposal(rule)], forged).candidates;
    local(materialize(f.job, c, f.events), "author");
  }
});

test("T3 · 全局须跨项目明示，期限按原话发生时间计算，不可解析的期限不能永久生效", () => {
  local(result(rule, rule, { scope: "global" }), "scope");
  local(result(rule, rule, {}, {}, { projectId: null }), "scope");
  const global = result("所有项目以后内部文档用中文。", undefined, {
    scope: "global",
  });
  assert.equal(global.scope, "global");
  assert.equal(
    result("所有项目内部文档一律用中文。", undefined, { scope: "global" })
      .scope,
    "global",
  );
  assert.equal(global.explicit, true);
  const d = result("2026-10-01前内部文档用中文。", undefined, {
    duration: "limited",
  });
  assert.equal(d.explicit, true);
  assert.equal(d.validUntil, Date.parse("2026-10-01"));
  local(
    result("2026-10-01前交付报告。", undefined, { duration: "limited" }),
    "unverified",
  );
  const w = result("这周我在上海。", undefined, {
    duration: "limited",
    kind: "fact",
  });
  assert.equal(w.explicit, true);
  assert.equal(new Date(w.validUntil).getDay(), 1);
  assert.ok(w.validUntil > at && w.validUntil - at < 7 * 86400000);
  for (const s of ["2026-02-30前", "2020-01-01前", "最近", "试点期间"])
    local(result(s + rule, undefined, { duration: "limited" }), "once");
  local(result("这次例外，以后再议。"), "once");
});

test("T2/T3 · 隐私地址能定位，坏代号局部拒收，正文、标题、做法和理由不转写地址", () => {
  const text = rule + "，联系人是 " + email + "。";
  const f = source([owner(text)]);
  const page = pageFor(f);
  const raw = extractionPrompt(f.events, f.job.anchors, page);
  assert.ok(raw.startsWith(extractContract + "\n"));
  const request = maskLearningPrompt(raw, "extract");
  const masked = JSON.parse(request.text.split("\n").at(-1)).events[0].text;
  assert.ok(!masked.includes(email));
  const token = masked.slice(masked.indexOf(" ") + 1, -1);
  const restored = request.restore({
    coverage: ["e0"],
    missing: [],
    candidates: [
      proposal(rule, { action: "中文" }),
      proposal("联系人是 " + token + "。", {
        kind: "fact",
        action: token,
        reason: token,
      }),
      proposal("联系人是 " + token.slice(0, -2) + "X。"),
    ],
  });
  request.dispose();
  const decoded = parseExtraction(restored, f.job, f.events, page);
  assert.equal(decoded.candidates.length, 2);
  assert.deepEqual(decoded.unverified, [0]);
  assert.ok(!JSON.stringify(decoded).includes(email));
  const [good, bad] = decoded.candidates.map((c) =>
    materialize(f.job, c, f.events),
  );
  assert.equal(good.explicit, true);
  assert.equal(good.owner, text);
  local(bad, "privacy");
  for (const { owner: original, ...item } of [good, bad]) {
    assert.equal(original, text);
    assert.ok(!JSON.stringify(item).includes(email));
  }
  const blocked = result(rule + "，除 " + email + " 外。", rule);
  local(blocked, "privacy");
  assert.equal(result(text, rule, { reason: email }).reason, null);
  assert.throws(() => read(f, [proposal("sample")]), { code: "format" });
  const onlyEmpty = read(f, [proposal("")]);
  assert.deepEqual(onlyEmpty, { candidates: [], missing: [], unverified: [0] });
});

test("T2/T3 · 跨页按脱敏预算切分且不碰隐私区间，独立子句可核对，不完整条件只留案例", () => {
  const text =
    "🚲".repeat(173) +
    "。" +
    rule +
    "。" +
    ("资料 " + email + "。").repeat(40) +
    "尾段";
  const f = source([owner(text)]),
    limit = 2048;
  const { pages, withheld } = splitExtraction(f.events, f.job.anchors, limit);
  assert.deepEqual(withheld, []);
  assert.ok(pages.length > 1);
  const ranges = privacyRanges(text);
  let all = "",
    found = false;
  for (const page of pages) {
    const raw = extractionPrompt(f.events, f.job.anchors, page);
    assert.ok(maskedPromptBytes(raw) <= limit);
    const row = JSON.parse(raw.split("\n").at(-1)).events[0];
    assert.equal(row.start, Buffer.byteLength(all));
    assert.ok(!ranges.some((r) => r.start < row.end && row.end < r.end));
    all += row.text;
    if (row.text.includes(rule)) {
      const c = read(f, [proposal(rule)], page).candidates[0];
      assert.equal(materialize(f.job, c, f.events).explicit, true);
      found = true;
    }
  }
  assert.ok(found);
  assert.equal(all, text);
  const first = ranges[0];
  assert.throws(
    () =>
      extractionPrompt(f.events, f.job.anchors, [
        { index: 0, start: 0, end: first.start + 1 },
      ]),
    { code: "private" },
  );
  const long = source([
    owner(rule + "，" + "额外约束".repeat(600) + "。其他项目除外。"),
  ]);
  const page = splitExtraction(long.events, long.job.anchors, limit).pages[0];
  const c = read(long, [proposal(rule)], page).candidates[0];
  local(materialize(long.job, c, long.events), "fragment");
});

test("T2/T4 · 问题、选项、新旧复核上下文按请求替换，末页反例不可遗漏", () => {
  const row = {
    ref: "c",
    owner: rule + "。联系人：" + email,
    quote: rule,
    action: "中文",
    question: "联系 " + email + " 吗？",
    options: [{ id: "A", title: email }],
  };
  const target = "a".repeat(64);
  const pages = verificationPages(
    row,
    Array.from({ length: 9 }, (_, i) => ({ ...row, ref: "o" + i })),
    target,
    1,
    2048,
  );
  assert.ok(pages.length >= 2);
  const votes = pages.map((p, i) => {
    assert.ok(p.text.startsWith(verifyContract + "\n"));
    assert.ok(p.refs.length <= 8);
    const mask = maskLearningPrompt(p.text, "verify");
    assert.ok(!mask.text.includes(email));
    assert.equal(maskedPromptBytes(p.text), Buffer.byteLength(mask.text));
    assert.ok(maskedPromptBytes(p.text) <= 2048);
    mask.dispose();
    const receipt = {
      targetId: target,
      page: p.page,
      baseVersion: 1,
      operation: "support",
      agrees: true,
      support: p.refs,
      oppose: [],
    };
    assert.throws(() => parseVerification({ ...receipt, support: ["c"] }, p), {
      code: "format",
    });
    return parseVerification(
      i === pages.length - 1
        ? { ...receipt, support: ["c"], oppose: p.refs.slice(1) }
        : receipt,
      p,
    );
  });
  assert.equal(adjudicate({ explicit: true }, [], votes).operation, "conflict");
});

const question = (props = {}) => ({
  actor: "assistant",
  eventId: "ask",
  questionId: "native",
  kind: "question",
  revision: 2,
  at: at - 1,
  text: "内部文档使用哪种语言？",
  constraints: ["发布说明"],
  options: [
    { id: "A", title: "英文" },
    { id: "B", title: "中文" },
  ],
  ...props,
});
const respond = (extra = {}) =>
  owner("B", {
    questionId: "native",
    questionRev: 2,
    choiceIndex: 1,
    ...extra,
  });
function choice(
  q = question(),
  a = respond(),
  fields = {},
  job = {},
  proofs = [],
) {
  const f = source([q, a], job);
  const entry = f.job.cases.find((x) => x.answer);
  const proposalRow = proposal(a.text, {
    kind: "choice",
    answerRef: "e1",
    duration: "unknown",
    questionRef: entry.question ? "e0" : null,
    optionId: "B",
    ...fields,
  });
  const c = read(f, [proposalRow]).candidates[0];
  return materialize(
    f.job,
    c,
    f.events,
    entry.question ? q : undefined,
    proofs,
  );
}

test("T1 · 结构化决定绑定修订和选项，歧义、推荐、单选及无独立来源都不能获票", () => {
  const selected = choice();
  assert.equal(selected.independent, true);
  assert.equal(selected.action, "中文");
  assert.equal(selected.explicit, false);
  assert.equal(adjudicate(selected, [], agrees()).maturity, "emerging");
  local(choice(question(), respond({ questionRev: 1 })), "ambiguous");
  local(choice(question(), respond({ questionId: "other" })), "ambiguous");
  local(choice(question(), respond({ choiceIndex: 0 })), "ambiguous");
  local(choice(question(), respond(), { optionId: "A" }), "ambiguous");
  local(choice(question({ recommended: true })), "influence");
  local(
    choice(
      question({
        options: [
          { id: "A", title: "英文", disabled: true },
          { id: "B", title: "中文" },
        ],
      }),
    ),
    "ambiguous",
  );
  local(choice(question({ constraints: [] })), "independence");
  local(
    choice(question(), respond(), {}, { lineageId: undefined }),
    "independence",
  );
  local(
    choice(question(), respond(), {}, { workId: undefined }),
    "independence",
  );
  assert.equal(
    choice(question(), respond(), {}, {}, [{ result: "passed" }]).proofs.length,
    0,
  );
});

test("T1 · 无结构 A/B 可回看文字与取舍，组合答案不选整套，多个问题、断页及插话不猜测", () => {
  const ask = {
    actor: "assistant",
    eventId: "ask",
    at: at - 1,
    text: "封面选哪个？\nA. 深色\nB. 浅色\nC. 透明",
  };
  for (const text of [ask.text, "封面选哪个？ A. 深色，B. 浅色，C. 透明"]) {
    const picked = choice({ ...ask, text }, owner("B"));
    assert.equal(picked.question, text);
    assert.equal(picked.action, "浅色");
    assert.deepEqual(
      picked.options.map((o) => o.title),
      ["深色", "浅色", "透明"],
    );
    local(picked, "independence");
  }
  const both = choice(ask, owner("左边用 C，右边用 B。"));
  assert.equal(both.question, ask.text);
  assert.equal(both.action, "左边用 C，右边用 B。");
  local(both, "ambiguous");
  for (const events of [
    [ask, { ...ask, eventId: "again" }, owner("B")],
    [
      ask,
      { actor: "assistant", eventId: "break", text: "另一个话题" },
      owner("B"),
    ],
    [ask, owner("别的事", { eventId: "turn" }), owner("B")],
    [ask, owner("B", { gapBefore: true })],
    [{ ...ask, index: 1 }, owner("B", { index: 3 })],
  ])
    assert.equal(source(events).job.cases.at(-1).question, undefined);
  const { job } = source([{ ...ask, index: 8 }]);
  const next = source([owner("B", { index: 9 })], { jobId: "next" });
  const restore = (props) =>
    restoredCases({ ...next.job, ...props }, next.events, job.cases)[0]
      .question;
  assert.deepEqual(restore({}), { jobId: "j", index: 0 });
  assert.equal(restore({ sessionKey: "elsewhere" }), undefined);
  assert.equal(restore({ gapDigest: "gap" }), undefined);
});

test("T4 · 两个真正独立且同条件的决定才可借关联交付生效，模型支持不覆盖反证", () => {
  const proof = {
    artifactDigest: "d".repeat(64),
    proofRef: fingerprint("evidence"),
    criterion: fingerprint("criterion"),
    verifiedAt: at + 100,
    result: "passed",
  };
  const x = choice(question(), respond(), {}, {}, [proof]);
  const y = {
    ...choice(
      question({ eventId: "q2" }),
      respond({ eventId: "a2" }),
      {},
      {
        sourceRef: "other",
        workId: "w2",
        lineageId: "family2",
        sessionKey: "s2",
      },
    ),
    ref: "o0",
  };
  const vote = agrees("o0");
  const judge = (other, current = x) => adjudicate(current, [other], vote);
  assert.equal(judge(y).maturity, "active");
  assert.equal(judge(y, { ...x, proofs: [] }).maturity, "emerging");
  for (const change of [
    { sourceKey: x.sourceKey },
    { workId: x.workId },
    { lineageId: x.lineageId },
    { eventId: x.eventId },
    { scope: "project/other" },
    { conditions: { ...y.conditions, audience: "external" } },
    { caseOnly: true },
    { lineageId: undefined },
    { recommendation: true },
  ]) {
    assert.equal(
      judge({ ...y, ...change }).maturity,
      "emerging",
      JSON.stringify(change),
    );
  }
  assert.equal(judge({ ...y, direction: "opposite" }).operation, "conflict");
  assert.equal(
    judge({ ...y, proofs: [{ ...proof, result: "rework" }] }).operation,
    "conflict",
  );
  assert.equal(adjudicate(x, [y], agrees()).operation, "unchanged");
  assert.equal(
    adjudicate(x, [y], [{ ...vote[0], operation: "reject", oppose: ["c"] }])
      .operation,
    "unchanged",
  );
  assert.equal(
    adjudicate(x, [y], [{ ...vote[0], operation: "replace" }]).operation,
    "unchanged",
  );
});

test("T4 · 同主题、同范围、明确更正方可替换，异议和拒绝分开裁决", () => {
  const first = { ...result(rule, rule, { action: "中文" }), ref: "o0" };
  const next = result("更正，以后内部文档改用英文。", undefined, {
    kind: "correction",
    action: "英文",
  });
  const replace = [{ ...agrees("o0")[0], operation: "replace" }];
  assert.equal(adjudicate(next, [first], replace).operation, "replace");
  assert.equal(adjudicate(next, [first], agrees("o0")).operation, "conflict");
  for (const other of [
    { ...first, topic: "其他主题" },
    { ...first, scope: "project/p2" },
    { ...first, at: at + 1 },
    { ...first, conditions: { ...first.conditions, audience: "external" } },
  ])
    assert.notEqual(adjudicate(next, [other], replace).operation, "replace");
  assert.notEqual(
    adjudicate({ ...next, correction: false }, [first], replace).operation,
    "replace",
  );
  assert.equal(
    adjudicate(
      next,
      [first],
      [{ ...replace[0], operation: "reject", oppose: ["c"] }],
    ).operation,
    "unchanged",
  );
});

test("T1/T3 · 补入的问题不可调换上下文，原句同时获肯定和拒绝时均只留案例", () => {
  const q = question(),
    f = source([q, respond()]);
  const page = [pageFor(f)[1]];
  const context = [
    { ref: "q1", actor: "assistant", text: q.text, options: q.options },
  ];
  assert.equal(
    JSON.parse(
      extractionPrompt(f.events, f.job.anchors, page, context)
        .split("\n")
        .at(-1),
    ).context[0].ref,
    "q1",
  );
  const [c] = read(
    f,
    [
      proposal("B", {
        kind: "choice",
        answerRef: "e1",
        questionRef: "q1",
        optionId: "B",
      }),
    ],
    page,
  ).candidates;
  assert.equal(materialize(f.job, c, f.events, q).independent, true);
  local(
    materialize(f.job, c, f.events, { ...q, constraints: ["替换了条件"] }),
    "ambiguous",
  );
  const a = source([owner(rule)]);
  const { candidates } = read(a, [
    proposal(rule),
    proposal(rule, { kind: "rejection", stance: "reject" }),
  ]);
  for (const candidate of candidates)
    local(materialize(a.job, candidate, a.events), "ambiguous");
});

test("T1/T2 · 只匹配紧邻唯一的确认问题，涉及地址的选项仅在本次请求中可见", () => {
  const yes = {
    actor: "assistant",
    text: "是否沿用旧标题？",
    eventId: "confirmation",
    at: at - 1,
  };
  const reply = choice(yes, owner("同意"), { optionId: null });
  assert.equal(reply.question, yes.text);
  local(reply, "ambiguous");
  const q = question({
    options: [
      { id: "A", title: email },
      { id: "B", title: "跳过" },
    ],
  });
  const f = source([q, respond()]);
  const page = pageFor(f);
  const text = extractionPrompt(f.events, f.job.anchors, page);
  const masked = maskLearningPrompt(text, "extract");
  assert.ok(!masked.text.includes(email));
  masked.dispose();
  const poisoned = source([
    question({ options: [{ id: email, title: "选项" }] }),
    owner(rule),
  ]);
  const planned = splitExtraction(poisoned.events, poisoned.job.anchors, 8192);
  assert.deepEqual(planned.withheld, [0]);
  assert.deepEqual(
    planned.pages[0].map((r) => r.index),
    [1],
  );
});

test("T7 · independent project statements require agreement and cannot lose constraints", () => {
  const statement = "泊位列表默认按靠岸时间排序。";
  const fact = "泊岸是面向港口调度员的排班工具";
  const cases = [
    ["整体配色按你的建议。" + statement, statement, "projectRule"],
    [fact + "，请先对照现有文档检查遗漏。", fact, "projectFact"],
    [
      "本项目的分拣单目前默认先列易碎件。",
      "本项目的分拣单目前默认先列易碎件。",
      "projectFact",
    ],
    [
      "具体要求：本项目的夜班交接单必须统一用本地时间，联系人为空。",
      "本项目的夜班交接单必须统一用本地时间",
      "projectRule",
    ],
    [
      "通知默认按到达时间排序，如果来源缺失，则放到最后。",
      "通知默认按到达时间排序，如果来源缺失，则放到最后。",
      "projectRule",
    ],
  ];
  for (const [text, quote, kind] of cases) {
    const x = result(text, quote, { kind });
    assert.equal(x.explicit, true, text);
    assert.equal(x.kind, kind === "projectRule" ? "standard" : "memory");
    assert.equal(x.projectBasis, kind);
    const typed = agrees().map((v) => ({ ...v, basis: kind }));
    assert.equal(adjudicate(x, [], typed).maturity, "active");
    assert.equal(adjudicate(x, [], agrees()).operation, "unchanged");
    assert.equal(
      adjudicate(x, [], [...typed, { ...typed[0], basis: "other" }]).operation,
      "unchanged",
    );
    if (text.includes("如果")) {
      assert.equal(x.action, quote);
      assert.equal(x.conditions.workType, "unknown");
    }
  }
  for (const [text, quote = statement] of [
    ["只在试验期间，" + statement],
    ["仅限这次：\n" + statement],
    ["他说，" + statement],
    ["按你的建议，" + statement],
    ["我不接受" + statement],
    ["假如客户同意，" + statement],
    [statement + "其他项目除外。"],
    [statement + "其实只是举例。"],
    [statement + "我不同意。"],
    ["发货单默认按单号排序，只有内部用户可以用。", "发货单默认按单号排序"],
    ["导出列表默认按提交时间排序吗？", "导出列表默认按提交时间排序"],
    ["现在默认选中第一个标签。", "现在默认选中第一个标签。"],
    ["请检查默认排序的参数。", "请检查默认排序的参数。"],
    ["报表默认按日期排序，如果为客户版，则隐藏日期。", "报表默认按日期排序"],
    ["导出默认设置已修改。", "导出默认设置已修改。"],
    ["试行期间卡片默认按天显示。", "试行期间卡片默认按天显示。"],
  ]) {
    if (!pageFor(source([owner(text)]))) {
      assert.ok(text.includes("他说"), "unexpected local block: " + text);
      continue;
    }
    const x = result(text, quote, { kind: "projectRule" });
    assert.equal(x.explicit, false, text);
    assert.equal(
      adjudicate(
        x,
        [],
        agrees().map((v) => ({ ...v, basis: "projectRule" })),
      ).operation,
      "unchanged",
      text,
    );
  }
  const wrong = result(statement, statement, { kind: "preference" });
  assert.equal(wrong.explicit, false);
  assert.equal(
    result(fact, fact, { kind: "projectFact", scope: "global" }).explicit,
    false,
  );
});

test("T7 · quoted defaults retain a later time limit, veto or exception across pages", () => {
  const statement = "泊位列表默认按靠岸时间排序。";
  for (const tail of [
    "仅本次有效。",
    "如果试用通过才生效。",
    "我不同意这样设置。",
    "不能用于夜班。",
    "到本周五为止。",
  ]) {
    for (const kind of ["projectRule", "standard"]) {
      const before = "甲".repeat(2246) + "。" + statement;
      const f = source([owner(before + tail)]);
      const page = [{ index: 0, start: 0, end: Buffer.byteLength(before) }];
      const [c] = read(f, [proposal(statement, { kind })], page).candidates;
      const x = materialize(f.job, c, f.events);
      assert.ok(!x.owner.includes(tail));
      assert.equal(x.caseOnly, true, tail);
      assert.equal(x.explicit, false, tail);
    }
  }
});
