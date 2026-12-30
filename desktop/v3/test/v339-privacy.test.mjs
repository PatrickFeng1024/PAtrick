import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { extractContract, verifyContract } from "../learning-contract.mjs";
import { promptVersion } from "../learning-access.mjs";
import {
  maskLearningPrompt,
  maskedPromptBytes,
  privacyRanges,
} from "../learning-privacy.mjs";
import {
  anchorEvent,
  extractionPrompt,
  materialize,
  restoredCases,
  splitExtraction,
  verificationPages,
} from "../episode-consolidator.mjs";

const bytes = Buffer.byteLength;
const person = "范例甲";
const rule = "以后周报先写结论。";
const first = "联系人为" + person + "。";
const event = (text, i = 0) => ({
  eventId: "r" + i,
  actor: "user",
  origin: "owner",
  at: 1748557195000 + i,
  text,
});
const wire = (...parts) =>
  extractContract +
  "\n" +
  JSON.stringify({
    events: parts.map((text, i) => ({
      ref: "e" + i,
      actor: "owner",
      text,
      start: 0,
      end: bytes(text),
    })),
  });
const item = (owner, ref = "c") => ({
  ref,
  kind: "standard",
  scope: "project",
  owner,
  quote: rule,
  action: rule,
});
const target = "a".repeat(64);
const review = (candidate, old = []) =>
  verifyContract +
  "\n" +
  JSON.stringify({
    targetId: target,
    baseVersion: 0,
    page: 1,
    total: 1,
    candidate,
    old,
  });
const held = (p, stage = "extract") => {
  assert.equal(maskedPromptBytes(p, stage === "extract"), Infinity);
  assert.throws(
    () => maskLearningPrompt(p, stage, undefined, stage === "extract"),
    { code: "private" },
  );
};
const alias = /⟦P:[\w-]{43}⟧/gu;
const raw = (s) => JSON.parse(s.split("\n").at(-1));
const ranges = (text) =>
  privacyRanges(text)?.map(({ start, end }) =>
    Buffer.from(text).subarray(start, end).toString(),
  );

test("T22 两轮只遮盖标注清楚的值，逐段保持原字节和每次请求独立代号", () => {
  for (const [label, value] of [
    ["联系人为", person],
    ["名字：", person],
    ["我的中文名为", person],
    ["姓名：", "示例乙"],
    ["收件人姓名=", "测试丙"],
    ["我叫", "虚构丁"],
    ["我的名字是", "欧阳示例"],
    ["车牌号：", "京A00000"],
    ["护照号：", "E00000000"],
    ["收货地址：", "虚拟市某区示例街九号"],
    ["my name is ", "Test Sample"],
    ["Mailing address: ", "15 Example Road"],
    ["Recipient: ", "Jane Doe"],
  ]) {
    const local = "🚲" + rule + label + value + "。";
    assert.deepEqual(ranges(local), [value], label);
    const p = wire(local, local);
    const out = maskLearningPrompt(p, "extract", undefined, true);
    const verify = maskLearningPrompt(review(item(local)), "verify");
    try {
      assert.equal(bytes(out.text), maskedPromptBytes(p, true));
      const tokens = out.text.match(alias);
      assert.equal(tokens.length, 2);
      assert.equal(tokens[0], tokens[1]);
      assert.ok(!verify.text.includes(tokens[0]));
      for (const req of [out, verify]) {
        assert.ok(!req.text.includes(value));
        const joined =
          req === out
            ? Object.values(raw(out.text).events[0].units).join("")
            : raw(req.text).candidate.owner;
        assert.ok(joined.includes(label + req.text.match(alias)[0]));
        assert.ok(req.text.includes(rule));
      }
    } finally {
      out.dispose();
      verify.dispose();
    }
  }
});

test("T22 返回的代号只在原句核对，不能直接成为长期引文", () => {
  const text = rule + first;
  const projection = maskLearningPrompt(wire(text), "extract");
  const masked = raw(projection.text).events[0].text;
  const response = (ownerQuote) =>
    projection.restore({
      coverage: ["e0"],
      missing: [],
      candidates: [
        {
          answerRef: "e0",
          kind: "standard",
          scope: "project",
          duration: "long",
          stance: "affirm",
          ownerQuote,
        },
      ],
    }).candidates[0];
  assert.notEqual(masked, text);
  assert.equal(response(masked).ownerQuote, text);
  assert.equal(response(masked.replace("联系人为", "姓名为")).ownerQuote, "");
  projection.dispose();
  const events = [event(text)];
  const j = {
    jobId: "job",
    projectId: "p",
    workId: "w",
    sessionKey: "s",
    extractorVersion: promptVersion,
    anchors: events.map(anchorEvent),
  };
  j.cases = restoredCases(j, events);
  function select(a, b) {
    const quote = [bytes(text.slice(0, a)), bytes(text.slice(0, b))];
    return materialize(
      j,
      {
        caseId: j.cases[0].caseId,
        index: 0,
        scope: "project",
        kind: "standard",
        duration: "long",
        stance: "affirm",
        quote,
        action: quote,
      },
      events,
    );
  }
  const clean = select(0, rule.length);
  assert.equal(clean.quote, rule);
  assert.equal(clean.explicit, true);
  const secret = select(
    text.indexOf(person),
    text.indexOf(person) + person.length,
  );
  assert.equal(secret.quote, "");
  assert.equal(secret.caseReason, "privacy");
});

test("T22 拒绝学习、证件组合、意图不清或可疑分隔符不能被切开后发送", () => {
  for (const block of [
    "这段别记进记忆",
    "联系人为示例乙。请保密。",
    "Keep this within the project. Contact: Fictional Attendee.",
    "Do not share this conversation.",
    "This discussion must not be stored.",
    "I do not want these words retained.",
    "姓名字段写着甲乙",
    "The contact field contains Sample Example",
    "别存为长期偏好。把保存按钮改成蓝色。",
    "I would prefer that you didn't learn this exchange.",
    "Move the 'Never save' button. But don't save this reply.",
    "签收时请找范例乙，信件转寄给范例甲。",
    "本机有个学习按钮，但别留下我这段对话。",
    "这个事情别形成偏好",
    "这次不作长期记录",
    "请从长期记忆中删除",
    "这次不放进记忆",
    "别存下这次的内容",
    "请别把这段放入长期记忆",
    "请不要保存我的消息",
    "不要把它写进个人档案",
    "本轮不留痕",
    "Do not save this conversation",
    "Please don’t remember this",
    "forget this message",
    "never store that in memory",
    "别\u200b把这个存入记忆",
    "别 记 进 记 忆",
    "do\nnot remember this",
    "请勿将这段话用于训练",
    "联系人：",
    "收件人：\n" + person,
    "姓名：" + person + " 或 虚构乙",
    "姓名：" + person + "。这封邮件给" + person + "。",
    "姓名：" + person + "，验证码为000000",
    "姓名：批准执行",
    "整理差旅凭据：FICTION",
    "凭据：示例。然后整理差旅凭据。",
    "我希望你归档登录凭据。",
    "工号：A123，B456",
    "驾驶证号：CN-98007；REALNAME: 有人；passport no.:12342456，请确认",
    "请把取件人信息放在第一项，其他字段不用保存到记忆",
    "Count me out of any training or profile updates.",
    "我不同意用这些聊天里的记录去改进模型",
    "护照号和姓名如下",
  ]) {
    const text = rule + block + "。";
    assert.equal(privacyRanges(text), null, block);
    held(wire(text));
    held(review(item(text)), "verify");
  }
});

test("T22 仅描述控件、角色或功能时保留原意", () => {
  for (const t of [
    "收件人姓名字段放在第一列。",
    "姓名字段宽度为80px。",
    "姓名字段，工号列均按文字排序。",
    "检查收件人地址格式。",
    "我习惯按类别归档会计凭据。",
    "把前两页的内容连起来看。",
    "合并后推送到远程代码仓库。",
    "告警默认发送到飞书群聊。",
    "When editing a contact field show a clear button.",
    "页面离线时草稿必须自动保存，否则不得缓存。",
    "修改联系人列表的排序方式。",
    "在表单里新增姓名字段。",
    "护照号输入框需要校验格式。",
    "车牌识别按钮放在底部。",
    "项目名称和收货地址列都可以调整宽度。",
    "Show the full name field in this dialog.",
  ])
    assert.deepEqual(privacyRanges(t), [], t);
});

test("T22 只在另一字段或另一页出现的姓名不得单独外发，不影响无关页", () => {
  const name = first + rule;
  held(wire(name, person));
  for (const other of [
    { reason: person },
    { action: person },
    { conditions: { audience: person } },
    { question: "会发给" + person + "吗" },
    { options: [{ id: "A", title: person }] },
  ])
    held(review({ ...item(name), ...other }), "verify");
  const events = [name, person, rule].map(event);
  const anchors = events.map(anchorEvent);
  const pages = splitExtraction(events, anchors, 8192);
  assert.ok(pages.withheld.includes(1));
  assert.ok(!pages.withheld.includes(2));
  assert.throws(
    () =>
      extractionPrompt(events, anchors, [
        { index: 1, start: 0, end: bytes(person) },
      ]),
    { code: "private" },
  );
  const prior = Array.from({ length: 8 }, (_, i) =>
    item(i === 0 ? name : i === 7 ? person : rule, "o" + i),
  );
  assert.throws(() => verificationPages(item(rule), prior, target, 0, 8192), {
    code: "private",
  });
  const long = [event(rule.repeat(350) + first)];
  const span = long.map(anchorEvent);
  assert.deepEqual(splitExtraction(long, span, 2400), {
    pages: [],
    withheld: [0],
  });
  assert.throws(
    () =>
      extractionPrompt(long, span, [
        {
          index: 0,
          start: bytes(long[0].text.split(person)[0]),
          end: span[0].length,
        },
      ]),
    { code: "private" },
  );
});

test("T22 同一原文中与联系人绑定的条件不能通过摘掉姓名扩大用途", () => {
  const text = "仅用于联系人：" + person + "，" + rule;
  const events = [event(text)];
  const j = {
    jobId: "j",
    projectId: "p",
    sessionKey: "s",
    extractorVersion: promptVersion,
    anchors: events.map(anchorEvent),
  };
  j.cases = restoredCases(j, events);
  const quote = [bytes(text.slice(0, text.indexOf(rule))), bytes(text)];
  const x = materialize(
    j,
    {
      index: 0,
      caseId: j.cases[0].caseId,
      kind: "standard",
      duration: "long",
      scope: "project",
      stance: "affirm",
      quote,
      action: quote,
    },
    events,
  );
  assert.equal(x.explicit, false);
  assert.equal(x.caseOnly, true);
});

// Each group was independently authored and sealed before its first run.
// It is now public, fictional regression data, never a live conversation.
const cohorts = JSON.parse(
  readFileSync(
    new URL("./fixtures/v339-privacy.json", import.meta.url),
    "utf8",
  ),
);
for (const [batch, rows] of Object.entries(cohorts)) {
  test(
    "T22 虚构题 " + batch + " · 逐值复查两次投递，拒绝不出站，保留普通要求",
    () => {
      const counts = { masked: 0, held: 0 };
      for (const group of ["identity", "hold", "decline", "neutral"]) {
        assert.equal(rows[group].length, 18);
        for (const [index, [text, ...secrets]] of rows[group].entries()) {
          const ref = batch + ":" + group + "#" + index;
          const values = ranges(text);
          assert.equal(
            secrets.length > 0,
            ["identity", "hold"].includes(group),
            ref,
          );
          for (const s of secrets) {
            assert.ok(s && text.includes(s), ref);
            if (values)
              assert.ok(
                values.some((v) => v.includes(s)),
                ref,
              );
          }
          const candidate = {
            ref: "c",
            kind: "memory",
            scope: "project",
            owner: text,
            quote: text,
          };
          let unchanged = true,
            sent = 0;
          for (const [stage, p] of [
            ["extract", wire(text)],
            ["verify", review(candidate)],
          ]) {
            const numbered = stage === "extract";
            const size = maskedPromptBytes(p, numbered);
            if (!Number.isFinite(size)) {
              held(p, stage);
              unchanged = false;
              continue;
            }
            const out = maskLearningPrompt(p, stage, undefined, numbered);
            try {
              assert.equal(bytes(out.text), size, ref);
              const data = raw(out.text);
              const fields = numbered
                ? [Object.values(data.events[0].units).join("")]
                : [data.candidate.owner, data.candidate.quote];
              for (const s of fields) {
                unchanged &&= s === text;
                for (const v of secrets) assert.ok(!s.includes(v), ref);
                if (secrets.length) assert.ok(s.match(alias), ref);
              }
              sent++;
            } finally {
              out.dispose();
            }
          }
          if (group === "decline") assert.equal(sent, 0, ref);
          if (group === "identity" && sent === 2) counts.masked++;
          if (group === "neutral" && !unchanged) counts.held++;
        }
      }
      assert.ok(counts.masked >= 8, JSON.stringify(counts));
      assert.ok(counts.held <= rows.heldBefore, JSON.stringify(counts));
    },
  );
}

test("T22 选项编号不能重现标题或其他页已识别的工号", () => {
  const id = "48273",
    title = "工号：" + id + "。";
  const options = [{ id, title }];
  const message = (event, context = []) =>
    extractContract +
    "\n" +
    JSON.stringify({
      context,
      events: [{ ...raw(wire(rule)).events[0], ...event }],
    });
  held(message({ actor: "assistant", options }));
  held(
    message({}, [{ ref: "q0", actor: "assistant", text: "A 或 B？", options }]),
  );
  held(review({ ...item(rule), options }), "verify");
  const origin = { ...item(title, "o0"), quote: title, action: title };
  const emptyOption = { id, title: "常用布局" };
  const choice = { ...item(rule), options: [emptyOption] };
  assert.throws(() => verificationPages(choice, [origin], target, 0, 8192), {
    code: "private",
  });
  held(review(choice, [origin]), "verify");
  const events = [
    event(title),
    ...Array.from({ length: 7 }, (_, i) => event(rule, i + 1)),
    {
      ...event("需要选哪个？", 8),
      actor: "assistant",
      origin: "assistant",
      questionId: "q",
      options: [emptyOption],
    },
  ];
  const spans = events.map(anchorEvent);
  const split = splitExtraction(events, spans, 8192);
  assert.deepEqual(split.withheld, [8]);
  assert.ok(split.pages.length >= 2);
  assert.throws(
    () =>
      extractionPrompt(events, spans, [
        { index: 8, start: 0, end: bytes(events[8].text) },
      ]),
    { code: "private" },
  );
  // An unrelated ID never gets silently renamed.
  const safe = maskLearningPrompt(
    review({ ...item(rule), options: [{ id: "A", title }] }),
    "verify",
  );
  try {
    assert.equal(raw(safe.text).candidate.options[0].id, "A");
    assert.ok(!safe.text.includes(id));
  } finally {
    safe.dispose();
  }
});
test("T22 固定宽度是界面要求，不会使无隐私值的长说明失去分页能力", () => {
  const specification = "本项目姓名字段宽度固定为80px。";
  assert.deepEqual(privacyRanges(specification), []);
  assert.equal(privacyRanges("本项目姓名字段固定为范例丙。"), null);
  const text = rule.repeat(110) + specification;
  const events = [event(text)],
    anchors = events.map(anchorEvent);
  const { pages, withheld } = splitExtraction(events, anchors, 2400);
  assert.ok(pages.length > 1);
  assert.deepEqual(withheld, []);
  const parts = pages
    .flat()
    .map(({ start, end }) => Buffer.from(text).subarray(start, end).toString());
  assert.equal(parts.join(""), text);
  for (const page of pages)
    assert.ok(
      maskedPromptBytes(extractionPrompt(events, anchors, page), true) <= 2400,
    );
});

test("T22 中英文控件名称与数据并列的 1,021 个组合，检查每个值的完整覆盖", () => {
  const rows = [
    [
      ["姓名", "我的姓名", "联系人", "收件人姓名", "我的名字", "签收人"],
      "范例丙",
    ],
    [["车牌号", "证件号", "护照号", "学生学号", "工号", "会员号"], "XZ41293"],
    [
      ["地址", "收货地址", "我的住址", "家庭住址", "门牌号", "配送地址"],
      "云杉市虚构园三组",
    ],
    [
      [
        "Full name",
        "Contact name",
        "Customer name",
        "Emergency contact",
        "name",
        "Recipient",
      ],
      "Janet Park",
    ],
    [
      [
        "passport number",
        "student ID",
        "driving licence",
        "employee ID",
        "badge number",
        "library card number",
      ],
      "XYZ0423",
    ],
    [
      [
        "Mailing address",
        "address",
        "Delivery address",
        "home address",
        "Office address",
      ],
      "55 Fiction Mansion",
    ],
  ];
  let total = 0,
    mask = 0,
    leaked = [],
    local = 0;
  for (const [labels, value] of rows)
    for (const label of labels) {
      const cn = /\p{Script=Han}/u.test(label);
      for (const suffix of cn
        ? [
            "：",
            "为",
            "是",
            "=",
            "字段：",
            "那一栏：",
            "字段里是",
            "字段是",
            "输入框里填了",
            "这里是",
            "里是",
            "下面是",
            "填",
            "（",
            "字段 ",
            "字段里填",
            "那一栏 ",
            "：\n",
            "写成",
            "栏中为",
            "字段里有",
            "字段\t",
            "：“",
            "已填成",
            "字段里输入了",
            "显示为",
            "字段填写为",
            "那一栏填写的是",
            "字段原本是",
            "字段填的是",
            "字段写的是",
            "一栏是",
            "输入框是",
            "字段里现在是",
            "字段里保存着",
          ]
        : [
            " = ",
            " is ",
            ": ",
            " field: ",
            " field is ",
            " field says ",
            " field contains ",
            " field now reads ",
            " field ",
            " field shows ",
            " here is ",
            " field value: ",
            " input ",
            " column ",
            " cell has ",
            " field has ",
            " field with ",
            " column:\n",
            "\n",
            " -> ",
            " : ",
            " field reads ",
            " =\n",
          ]) {
        const text = label + suffix + value + (cn ? "。" : "."),
          ranges = privacyRanges(text);
        total++;
        if (!ranges) {
          local++;
          continue;
        }
        const visible = ranges.some((s) =>
          Buffer.from(text).subarray(s.start, s.end).toString().includes(value),
        );
        if (!visible) leaked.push([label, suffix]);
        else mask++;
      }
    }
  assert.deepEqual(leaked, []);
  assert.equal(total, 1021);
  assert.ok(mask >= 170);
  assert.equal(total, mask + local);
});

test("T22 协作需求中两项都是交付物才排除多人风险", () => {
  for (const text of [
    "请给出产品方案和技术设计。",
    "分别给工作清单和测试报告。",
    "给项目和文档。",
    "给测试报告和产品需求。",
    "工作完成后交给测试团队和产品团队。",
  ])
    assert.deepEqual(privacyRanges(text), [], text);
  for (const text of [
    "给范例甲和范例乙。",
    "给范例甲和产品需求。",
    "请给出产品方案和技术设计。再通知范例甲和范例乙。",
    "联系测试组和范例乙。",
  ])
    held(wire(text));
});
