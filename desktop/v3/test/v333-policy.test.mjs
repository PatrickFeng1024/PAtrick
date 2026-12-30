import test from "node:test";
import assert from "node:assert/strict";
import {
  createIndex,
  policyCandidates,
  resolvePolicy,
} from "../cognitive-index.mjs";
import { topicFor } from "../experience.mjs";
import { cognitivePolicy } from "../judgment.mjs";
import { installQuestionRouter } from "../question-router.mjs";
import { question } from "../workflow.mjs";

function rule(
  itemId,
  trigger,
  action,
  object,
  workType = "any",
  audience = "any",
) {
  const topic = topicFor(trigger, "standard");
  return {
    itemId,
    kind: "standard",
    scope: "project/p",
    origin: "automatic",
    version: 1,
    digest: itemId,
    opId: itemId,
    maturity: "active",
    enabled: true,
    topic,
    trigger,
    action,
    conditions: { object: object ?? topic, workType, audience },
    exception: "无",
    exceptions: [],
  };
}
const language = rule(
  "lang",
  "本项目以后内部文档一律用简体中文。",
  "简体中文",
  "document",
  "writing",
  "internal",
);
const sort = rule(
  "sort",
  "车辆列表默认按返场时间排序。",
  "按返场时间排序",
  "车辆列表",
);
const conditional = (text) =>
  rule("conditional", text, text, null, "unknown", "unknown");
const stop = conditional("如果站点停运，提醒服务必须暂停推送。");
const doc = { goal: "起草内部文档", title: "内部文档使用哪种语言？" };
const cars = {
  goal: "核对车辆列表的默认排序",
  title: "车辆列表默认按什么排序？",
};

// Use the host's full candidate set and version checks. Only the grant is synthetic.
function policyContext(t, rows, granted = true) {
  const index = createIndex();
  t.after(() => index.close());
  for (const row of rows) index.upsert(row);
  const snapshot = (q) => policyCandidates(index, index.get(q), q, 0, true);
  return {
    settings: () => ({ judgmentMode: "auto", agents: ["Codex"], rev: 1 }),
    cognitive: { policyCandidates: snapshot },
    evaluatePolicyForQuestion: (q) =>
      resolvePolicy(snapshot(q), q, () => granted),
  };
}
function policy(t, rows, granted) {
  const ctx = policyContext(t, rows, granted);
  return ({ goal, title, latest = goal, detail, projectId = "p", effect }) =>
    cognitivePolicy(
      ctx,
      {
        id: "work",
        projectId,
        roots: [],
        targets: [],
        goal,
        messages: [
          { by: "你", text: goal },
          { by: "你", text: latest },
          { by: "Codex", text: title },
        ],
      },
      {
        id: "q",
        kind: "question",
        title,
        detail,
        effect,
        allowText: true,
        options: [],
      },
    );
}

test("T14 · 当次要求优先于语言和排序标准，包括原题精确命中", (t) => {
  for (const [item, question, change] of [
    [language, doc, "这份用英文"],
    [sort, cars, "车辆列表按名称排序"],
  ]) {
    for (const standard of [
      item,
      { ...item, origin: "owner", trigger: question.title },
    ]) {
      const answer = policy(t, [standard]);
      assert.equal(answer(question).answer, item.action);
      for (const patch of [
        { goal: change, latest: "继续" },
        { latest: change },
        { detail: change },
        { title: change + "，" + question.title },
        { title: question.title + change },
        { goal: "继续核对", title: "退款" + question.title },
      ]) {
        assert.notEqual(
          answer({ ...question, ...patch })?.status,
          "apply",
          JSON.stringify(patch),
        );
      }
      assert.equal(answer(question).answer, item.action);
    }
  }
});

test("T14 · 同一项目多条规则共存，只引用本题标准，临时改语言后恢复", (t) => {
  const berth = rule(
    "berth",
    "泊位列表默认按到港时间排序。",
    "按到港时间排序",
    "泊位列表",
  );
  const rows = [stop, language, sort, berth];
  const answer = policy(t, rows);
  const literal = { ...language, origin: "owner", trigger: doc.title };
  assert.equal(policy(t, [literal, sort, stop])(cars)?.answer, sort.action);
  for (const [q, item] of [
    [cars, sort],
    [doc, language],
  ]) {
    const result = answer(q);
    assert.equal(result?.answer, item.action);
    assert.equal(result.shared, true);
    assert.deepEqual(
      result.refs.map((r) => r.itemId),
      [item.itemId],
    );
    assert.notEqual(answer({ ...q, projectId: "other" })?.status, "apply");
    assert.notEqual(policy(t, rows, false)(q)?.shared, true);
  }
  assert.notEqual(answer({ ...doc, latest: "这份用英文" })?.status, "apply");
  assert.equal(answer(doc).answer, language.action);
});

test("T14 · 缩写的当次要求和其他语种也交还本人", (t) => {
  const answer = policy(t, [language, sort]);
  for (const latest of [
    "按名称",
    "这份按车牌号",
    "车辆列表用车牌号",
    "车辆列表使用名称排序",
    "车辆列表使用说明字段排序",
    "按名称排",
  ]) {
    assert.notEqual(answer({ ...cars, latest })?.status, "apply", latest);
  }
  for (const latest of [
    "这份改写为泰语",
    "用西班牙文",
    "Use English for this one",
  ]) {
    assert.notEqual(answer({ ...doc, latest })?.status, "apply", latest);
  }
});

test("T14 · 对象大小写不能消除冲突，也不能把带限定的子列表当成独立对象", (t) => {
  const sku = rule("sku", "SKU列表默认按编号排序。", "按编号排序", "SKU列表");
  const ask = (name) => ({
    goal: "核对" + name + "的默认排序",
    title: name + "默认怎么排序？",
  });
  for (const name of ["sku列表", "退货sku列表"]) {
    const other = rule("other", name + "默认按名称排序。", "按名称排序", name);
    for (const rows of [
      [sku, other],
      [other, sku],
    ]) {
      const answer = policy(t, rows);
      for (const target of ["SKU列表", name, "Sku列表"])
        assert.equal(answer(ask(target))?.status, "conflict", target);
    }
  }
  const distinct = policy(t, [sku, sort, language, stop]);
  assert.equal(distinct(ask("SKU列表"))?.answer, sku.action);
  assert.equal(distinct(cars)?.answer, sort.action);
  for (const text of [
    "如果sku失效，采集模块必须暂停推送。",
    "如果库存不足，归档模块必须隐藏sku。",
  ])
    assert.equal(
      policy(t, [sku, conditional(text)])(ask("SKU列表"))?.status,
      "conflict",
      text,
    );
});

test("T14 · 完整排序谓语不依赖分词能否单独切出「按」", (t) => {
  const answer = policy(t, [language, sort]);
  for (const field of ["序号", "时长", "键值"]) {
    const instruction = "车辆列表按" + field + "排序";
    for (const patch of [
      { goal: instruction, latest: "继续" },
      { latest: instruction },
      { latest: "请核对车辆列表，按" + field + "排序。" },
      { latest: instruction, effect: "local_advice" },
    ])
      assert.notEqual(
        answer({ ...cars, ...patch })?.status,
        "apply",
        JSON.stringify(patch),
      );
  }
  assert.equal(answer(cars)?.answer, sort.action);
});

test("T14 · 已给出业务默认设置时不采用旧值", (t) => {
  const item = rule(
    "display",
    "车辆列表默认显示可用车辆。",
    "显示可用车辆",
    "车辆列表",
  );
  const answer = policy(t, [item]);
  const q = {
    goal: "检查车辆列表",
    title: "车辆列表默认设置是什么？",
    effect: "local_advice",
  };
  assert.equal(answer(q)?.answer, item.action);
  for (const latest of [
    "车辆列表默认显示全部车辆。",
    "车辆列表默认设置为全部车辆",
  ]) {
    assert.notEqual(answer({ ...q, latest })?.status, "apply");
  }
});

test("T14 · 只排除完整、对象独立的条件行为，不把条件当作已满足", (t) => {
  for (const text of [
    "若网络中断，采集模块应当缓存读数。",
    "当设备过热时，温控组件禁止开启加热器。",
    "如果磁盘空间不足，归档任务必须清理缓存。",
  ]) {
    const other = conditional(text);
    const answer = policy(t, [other, language, sort]);
    assert.equal(answer(cars)?.answer, sort.action, text);
    assert.equal(answer(doc)?.answer, language.action, text);
    assert.notEqual(
      policy(t, [other])({ goal: text, title: text, effect: "local_advice" })
        ?.status,
      "apply",
    );
  }
});

test("T14 · 对象名、用例、按需加载和按钮都不是本次排序指令", (t) => {
  for (const [name, goal] of [
    ["用户列表", "核对用户列表的默认排序"],
    ["可用车辆列表", "检查可用车辆列表的排序"],
    ["车辆列表", "核对车辆列表用例"],
    ["车辆列表", "检查车辆列表的按需加载按钮和按键"],
    ["车辆列表", "检查车辆列表按钮和默认排序"],
    ["车辆列表", "核对车辆列表的按需加载和默认排序"],
    ["车辆列表", "核对车辆列表按时刷新和默认排序"],
    ["车辆列表", "核对车辆列表按键与排序"],
    ["车辆列表", "核对车辆列表的使用说明和默认排序"],
    ["按时到达列表", "核对按时到达列表的默认排序"],
    ["车辆列表", "核对车辆列表的使用说明"],
  ]) {
    const item = rule("one", name + "默认按编号排序。", "按编号排序", name);
    assert.equal(
      policy(t, [item])({ goal, title: name + "默认怎么排序？" })?.answer,
      item.action,
      goal,
    );
  }
});

test("T14 · 列表导出有明确操作对象，但不能据此区分具体子列表", (t) => {
  const item = rule(
    "export",
    "列表导出默认按编号排序。",
    "按编号排序",
    "列表导出",
  );
  const q = { goal: "核对列表导出", title: "列表导出默认如何排序？" };
  const answer = policy(t, [item, language, stop]);
  assert.equal(answer(q)?.answer, item.action);
  assert.equal(answer(doc)?.answer, language.action);
  const child = rule(
    "child",
    "退款列表导出默认按名称排序。",
    "按名称排序",
    "退款列表导出",
  );
  assert.notEqual(policy(t, [item, child])(q)?.status, "apply");
});

test("T14 · 完整条件只能作参考，不能靠问题、本人描述或原话命中核实站点状态", (t) => {
  const answer = policy(t, [stop, language, sort]);
  for (const goal of ["站点已停运", "站点未停运", "核对站点状态"]) {
    for (const title of ["提醒服务是否暂停推送？", stop.trigger, stop.topic]) {
      assert.notEqual(
        answer({ goal, title, effect: "local_advice" })?.status,
        "apply",
      );
    }
  }
});

test("T14 · 未知对象、同对象、可能的反例和例外都继续阻止代答", (t) => {
  for (const other of [
    conditional("若网络中断，采集模块应当缓存车辆列表。"),
    conditional("当网络中断时，该模块应当缓存读数。"),
    conditional("当设备过热时，温控组件必须开启。"),
    conditional("如果站点停运，该服务必须暂停推送。"),
    conditional("如果车辆离线，采集模块必须清理缓存。"),
    conditional("如果站点停运，归档任务必须隐藏返场时间。"),
    conditional("如果站点停运，调度模块应当启用倒序。"),
    conditional("如果站点停运，调度模块必须暂停并清空缓存。"),
    conditional("如果站点停运，车辆列表必须按名称排序。"),
    conditional("如果站点停运，必须暂停推送。"),
    conditional("如果站点停运，提醒服务必须暂停推送车辆列表。"),
    conditional("如果站点停运，提醒服务必须暂停推送，车辆列表默认按名称排序。"),
    rule("other", "提醒服务", "暂停推送", "unknown", "unknown", "unknown"),
    rule("other", "车辆列表默认按名称排序。", "按名称排序", "车辆列表"),
    rule("other", "列表默认按名称排序。", "按名称排序", "列表"),
    rule("other", "所有列表默认按名称排序。", "按名称排序", "所有列表"),
    rule("other", "相关列表默认按名称排序。", "按名称排序", "相关列表"),
    rule("other", "车辆清单默认按名称排序。", "按名称排序", "车辆清单"),
    rule("other", "退款车辆列表默认按名称排序。", "按名称排序", "退款车辆列表"),
    { ...stop, counterRefs: ["opposed"] },
    {
      ...stop,
      topic: "车辆列表",
      conditions: { ...stop.conditions, object: "车辆列表" },
    },
    { ...language, conflict: true },
    { ...language, exceptions: [{ object: "车辆列表" }], exception: "另议" },
  ]) {
    assert.notEqual(
      policy(t, [sort, other])(cars)?.status,
      "apply",
      other.trigger,
    );
  }
});

test("T14 · 组件规则中包含文档、语言或指代时仍可能约束写作", (t) => {
  for (const text of [
    "若文档未完成，归档模块应当缓存草稿。",
    "当网络中断时，排版组件必须启用英文。",
    "如果站点停运，归档任务必须隐藏语言选项。",
    "如果站点停运，归档任务必须隐藏该项。",
  ]) {
    assert.notEqual(
      policy(t, [language, conditional(text)])(doc)?.status,
      "apply",
      text,
    );
  }
});

// Let question-router write the actual answer messages and decisions. Only
// the work journal and transport are replaced with in-memory counterparts.
function conversation(t, rows = [language, sort], goal = doc.goal) {
  let work = {
    id: "work",
    rev: 1,
    native: true,
    agent: "Codex",
    generation: 1,
    projectId: "p",
    projectRev: 1,
    settingsRev: 1,
    roots: [],
    targets: [],
    ids: {},
    goal,
    messages: [{ by: "你", text: goal }],
  };
  const sent = [];
  const ctx = {
    ...policyContext(t, rows),
    api: {},
    dir: import.meta.dirname,
    db: {
      get: (key) =>
        key === "work:work"
          ? work
          : key === "project:p"
            ? { rev: 1 }
            : undefined,
    },
    save(key, row, rev) {
      assert.equal(key, "work:work");
      assert.equal(rev, work.rev);
      work = { ...row, rev: rev + 1 };
      return work;
    },
    continueNative: (row) => sent.push(row.messages.at(-1)),
  };
  installQuestionRouter(ctx);
  return {
    sent,
    say(by, text) {
      work = { ...work, messages: [...work.messages, { by, text }] };
    },
    async reply(text) {
      await ctx.api.reply({
        id: work.id,
        generation: work.generation,
        questionId: work.question.id,
        revision: work.question.revision,
        text,
      });
    },
    async answer(input, kind = "question") {
      const request = {
        id: "rpc-" + work.rev,
        revision: 1,
        kind,
        returnMode: "rpc",
        title: "请选择本次处理方式？",
        allowText: kind === "question",
        options: [
          {
            id: "a",
            label: "这份用英文",
            instruction: kind === "question" ? "继续执行已选方案" : undefined,
          },
          { id: "b", label: "继续" },
        ],
      };
      work = { ...work, status: "active", phase: "request", request };
      let reply;
      await ctx.answerActiveQuestion(
        {
          id: work.id,
          generation: work.generation,
          requestId: request.id,
          ...input,
        },
        {
          resolve: (result) => {
            reply = result;
          },
        },
      );
      assert.deepEqual(
        reply,
        input.optionId ? { optionId: input.optionId } : { text: input.text },
      );
      return work.messages.at(-1);
    },
    async ask(title) {
      work = {
        ...work,
        status: "waiting",
        phase: "chat",
        dispatch: "settled",
        messages: [...work.messages, { by: work.agent, text: title }],
      };
      await ctx.routeCompleted(work, title, question);
      return work.question;
    },
  };
}

test("T14 · 手动输入和点选后再问，问题留给本人，不发送默认答案", async (t) => {
  for (const [input, target] of [
    [{ text: "这份用英文" }, doc],
    [{ optionId: "a" }, doc],
    [{ optionId: "a", channel: "feishu" }, doc],
    [{ text: "车辆列表按时长排序" }, cars],
  ]) {
    const chat = conversation(t, [language, sort], target.goal);
    const message = await chat.answer(input);
    assert.equal(message.by, input.optionId ? "PAtrick" : "你");
    if (input.optionId) assert.equal(message.text, "继续执行已选方案");
    assert.equal(message.automatic, false);
    assert.ok(message.questionId);
    const q = await chat.ask(target.title);
    assert.equal(q?.title, target.title, JSON.stringify(input));
    assert.equal(q.note, undefined);
    assert.deepEqual(chat.sent, []);
  }
});

test("T14 · 对话里手动回答英文后再问内部文档语言，原题留在对话中", async (t) => {
  const chat = conversation(t);
  const first = await chat.ask("这份文档有什么要求？");
  await chat.reply("这份用英文");
  assert.equal(chat.sent[0].questionId, first.id);
  assert.equal(chat.sent[0].channel, "desktop");
  assert.equal((await chat.ask(doc.title))?.title, doc.title);
  assert.deepEqual(
    chat.sent.map((m) => m.text),
    ["这份用英文"],
  );
});

test("T14 · 自动答复、权限选择和模型输出不能冒充本人，也不能覆盖主动说明", async (t) => {
  const external = rule(
    "external",
    "外部文档默认用英文。",
    "英文",
    "document",
    "writing",
    "external",
  );
  for (const instruction of [false, true]) {
    const chat = conversation(t, [language, sort, external]);
    if (instruction) chat.say("你", "这份用英文");
    else {
      await chat.ask("外部文档使用哪种语言？");
      assert.equal(chat.sent[0]?.automatic, true);
      assert.equal(chat.sent[0].text, "英文");
    }
    const approval = await chat.answer(
      { optionId: instruction ? "b" : "a" },
      "permission",
    );
    assert.equal(approval.by, "你");
    assert.equal(approval.approval, true);
    chat.say("Codex", instruction ? "继续" : "这份用英文");
    const q = await chat.ask(doc.title);
    if (instruction) {
      assert.equal(q?.title, doc.title);
      assert.deepEqual(chat.sent, []);
    } else {
      assert.equal(q, null);
      assert.equal(chat.sent[1]?.text, language.action);
    }
  }
});

test("T14 · 不相关的手动答复不能抹掉本轮主动说明或此前的手动要求", async (t) => {
  for (const manual of [false, true]) {
    const chat = conversation(t);
    if (manual) await chat.answer({ text: "这份用英文" });
    else chat.say("你", "这份用英文");
    await chat.answer({ text: "继续" });
    assert.equal((await chat.ask(doc.title))?.title, doc.title);
    assert.deepEqual(chat.sent, []);
  }
});

test("T14 · 手动指定排序后，语言仍可代答，随后追问排序仍交还本人", async (t) => {
  const chat = conversation(t, [language, sort], "核对车辆列表并起草内部文档");
  await chat.answer({ text: "车辆列表按序号排序" });
  assert.equal(await chat.ask(doc.title), null);
  assert.equal(chat.sent[0]?.channel, "auto");
  await chat.answer({ optionId: "b" }, "permission");
  assert.equal((await chat.ask(cars.title))?.title, cars.title);
  assert.deepEqual(
    chat.sent.map((m) => m.text),
    [language.action],
  );
});

test("T14 · 新一轮普通输入不继承上一份文档的手动语言选择", async (t) => {
  const chat = conversation(t);
  await chat.answer({ text: "这份用英文" });
  chat.say("你", "再起草一份内部文档");
  assert.equal(await chat.ask(doc.title), null);
  assert.deepEqual(
    chat.sent.map((m) => m.text),
    [language.action],
  );
});

test("T14 · 手动答复不会重置连续两次代答的限制", async (t) => {
  const chat = conversation(t);
  assert.equal(await chat.ask(doc.title), null);
  assert.equal(await chat.ask(doc.title), null);
  await chat.answer({ text: "继续" });
  assert.equal((await chat.ask(doc.title))?.title, doc.title);
  assert.equal(chat.sent.length, 2);
});
