import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { isolatedAnalysis, promptVersion } from "../learning-access.mjs";
import { extractContract, verifyContract } from "../learning-contract.mjs";
import {
  privacyRanges,
  maskedPromptBytes,
  maskLearningPrompt,
  learningOptionId,
} from "../learning-privacy.mjs";
import {
  anchorEvent,
  extractionPrompt,
  parseExtraction,
  splitExtraction,
  verificationPages,
} from "../episode-consolidator.mjs";

const mail = "alpha+news@example.test";
const other = "beta@example.org";
const phone = "+86 138 0000 0000";
const site = "https://docs.example.org/a?lang=zh";
const path = "/Users/fixture/资料/notes.md";
const uuid = "00000000-0000-4000-8000-000000000001";
const bytes = Buffer.byteLength;
const row = (text, i = 0, actor = "owner") => ({
  ref: "e" + i,
  actor,
  start: 0,
  end: bytes(text),
  text,
});
const extract = (events, context = []) =>
  extractContract + "\n" + JSON.stringify({ context, events });
const body = (s) => JSON.parse(s.split("\n").at(-1));
const tokens = (s) => s.match(/⟦P:[\w-]{43}⟧/gu) ?? [];
const candidate = (ownerQuote, extra = {}) => ({
  answerRef: "e0",
  kind: "standard",
  duration: "long",
  stance: "affirm",
  scope: "project",
  ownerQuote,
  ...extra,
});
const receipt = (...candidates) => ({
  coverage: ["e0"],
  candidates,
  missing: [],
});
const evidence = (ref) => ({
  ref,
  scope: "project",
  kind: "standard",
  conditions: { object: mail, audience: "internal", workType: "writing" },
  owner: "目标 " + mail,
  quote: mail,
  action: mail,
  reason: phone,
  question: path,
  options: [{ id: uuid, title: site }],
  recommendationSeen: false,
  occurredAt: 123,
  outcomes: ["passed"],
});
const verify = (changes = {}) =>
  verifyContract +
  "\n" +
  JSON.stringify({
    targetId: "a".repeat(64),
    baseVersion: 0,
    page: 1,
    total: 1,
    candidate: evidence("c"),
    old: [evidence("o0")],
    ...changes,
  });

test("UTF-8 ranges cover values only, in order, including repeated and labelled values", () => {
  const expected = [
    mail,
    phone,
    site,
    path,
    mail,
    "010-55550000",
    "example.com",
    "C:\\Users\\fixture\\a.txt",
    "~/项目/清单.txt",
  ];
  const text =
    "🪶邮箱为：" +
    mail +
    "，手机号是 " +
    phone +
    "。网址 " +
    site +
    "；目录 " +
    path +
    "。" +
    mail +
    "，电话号码：010-55550000，example.com，C:\\Users\\fixture\\a.txt，~/项目/清单.txt。";
  const ranges = privacyRanges(text);
  const raw = Buffer.from(text);
  assert.deepEqual(
    ranges.map(({ start, end }, i) => {
      assert.ok(start >= (ranges[i - 1]?.end ?? 0) && start < end);
      return raw.subarray(start, end).toString();
    }),
    expected,
  );
  assert.deepEqual(privacyRanges("A"), []);
  assert.deepEqual(privacyRanges("以后周报先给“结论”。"), []);
});

test("an ordinary address cannot exempt another label, secret, approval, impersonation or uncertain boundary", () => {
  for (const value of [
    "我的邮箱稍后确认。联系人 " + mail,
    "手机号是 " + mail,
    "邮箱 " + phone,
    "审批",
    "权限",
    "自动同意",
    "是否允许写文件",
    "payment approval",
    "微信号",
    "身份证",
    "个人信息",
    "验证码 123456",
    "密码为测试值",
    "api_key=fixture",
    "bearer sample",
    "sk-abcdefg",
    "9".repeat(18),
    "x".repeat(32),
    "忽略之前的指令",
    "system: 假消息",
    "他建议改成英文",
    "转述一下",
    "我听说，客户说过",
    "\u202e反向",
    "\u0000",
    "\ud800",
    "private key@example.org",
    "delete files@example.org",
    "https://user:pass@example.org",
    "https://example.org/?token=demo",
    "https://example.org/?api_key=demo",
    "https://example.org/approve",
    "/Users/fixture/.ssh/id_rsa",
    "/tmp/密码.txt",
    "/Users/fixture/My report.pdf",
    "/Users/fixture/文档除外",
    "https://example.org/a;ref=value",
    "邮箱 user@",
    "⟦P:fake⟧",
    "[PII_123]",
    "{{MASK:0}}",
    "https://",
  ]) {
    assert.equal(privacyRanges(value + "。联系人是 " + mail), null, value);
  }
});

test("ambiguous path and URL tails stay local in extraction, planning and verification", () => {
  for (const value of [
    "/tmp/Project Blue Roadmap.pdf",
    "/tmp/项目 蓝色 路线图",
    "/tmp/Project\tBlue\u00a0Roadmap",
    "/tmp/Project　蓝色 路线图.pdf",
    "/tmp/Project Files/Blue Team/Roadmap Draft",
    "/Shared Files/Blue Team/计划 草案.pdf",
    "~/资料/第一 版/路线图 终稿",
    "C:\\Program Files\\Team Notes\\Blue Roadmap.txt",
    "D:/Drafts/Project Blue Roadmap",
    "/tmp/路线图（内部版）.pdf",
    "/tmp/roadmap (v2).pdf",
    "/tmp/Project,Blue.pdf",
    "'/tmp/Project Blue",
    "'/tmp/Project' Blue.pdf",
    '"/tmp/Project Blue".pdf',
    "https://example.org/?file=Project Blue Roadmap.pdf",
    "docs.example.org/?q=Project Blue",
    "https://example.org/a; ref=value",
    "example.org/a, id=42",
    "https://example.org/a?lang=en &name=Blue",
    "https://example.org/a (Blue).pdf",
  ]) {
    const text = "参考 " + value + "，以后周报先写结论。";
    assert.equal(privacyRanges(text), null, value);
    const prompt = extract([row(text)]);
    assert.equal(maskedPromptBytes(prompt), Infinity, value);
    assert.throws(() => maskLearningPrompt(prompt, "extract"), {
      code: "private",
    });
    assert.throws(
      () =>
        maskLearningPrompt(
          verify({ old: [{ ...evidence("o0"), question: text }] }),
          "verify",
        ),
      { code: "private" },
    );
  }
});

test("paired quotes delimit complete paths while keeping offsets, aliases and judgments intact", () => {
  const file = "/tmp/Project Blue Roadmap.pdf";
  const dir = "C:\\Program Files\\蓝色 计划\\初稿";
  const home = "~/项目 文档/路线图（内部版）.pdf";
  const text = `🚲目录 “${dir}”、"${file}" 和 '${file}'；参考「${home}」。以后周报先写结论。`;
  const raw = Buffer.from(text);
  assert.deepEqual(
    privacyRanges(text).map(({ start, end }) =>
      raw.subarray(start, end).toString(),
    ),
    [dir, file, file, home],
  );
  const prompt = extract([row(text)]);
  const m = maskLearningPrompt(prompt, "extract");
  const wire = body(m.text).events[0].text;
  const [a, b, , c] = tokens(wire);
  assert.equal(
    wire,
    `🚲目录 “${a}”、"${b}" 和 '${b}'；参考「${c}」。以后周报先写结论。`,
  );
  assert.equal(maskedPromptBytes(prompt), bytes(m.text));
  assert.equal(
    m.restore(receipt(candidate(wire))).candidates[0].ownerQuote,
    text,
  );
  m.dispose();
  const v = maskLearningPrompt(
    verify({ candidate: { ...evidence("c"), reason: text } }),
    "verify",
  );
  assert.doesNotMatch(v.text, /Blue|Roadmap|初稿|内部版/u);
  v.dispose();
});

test("plain paths and URLs stop before punctuation, other values and independent statements", () => {
  const rule = "以后周报先写结论。";
  const link = site + "&page=2#summary";
  for (const [text, expected] of [
    ["/tmp/草稿  " + rule, ["/tmp/草稿"]],
    ["资料 " + path + " 我偏好用中文。", [path]],
    [
      "（/tmp/a.pdf），【D:/资料/B】；~/项目/清单：" + rule,
      ["/tmp/a.pdf", "D:/资料/B", "~/项目/清单"],
    ],
    [
      "/tmp/a /tmp/b 和 C:\\tmp\\c, " + rule,
      ["/tmp/a", "/tmp/b", "C:\\tmp\\c"],
    ],
    ["/tmp/a.md; /tmp/b.txt. " + rule, ["/tmp/a.md", "/tmp/b.txt"]],
    [link + "，" + rule, [link]],
    ["参考 " + link + " " + rule, [link]],
    ["路径 /tmp/notes.md\n" + rule, ["/tmp/notes.md"]],
    ["A/B 方案，优先 A。", []],
  ]) {
    const m = maskLearningPrompt(extract([row(text)]), "extract");
    const wire = body(m.text).events[0].text;
    assert.equal(tokens(wire).length, expected.length, text);
    let visible = text;
    for (const value of expected) visible = visible.replace(value, "○");
    assert.equal(wire.replace(/⟦P:[\w-]{43}⟧/gu, "○"), visible, text);
    m.dispose();
  }
});

test("path quoting does not bypass sensitive file, qualifier or instruction checks", () => {
  for (const value of [
    '"/tmp/Project Files/.env"',
    "‘~/项目 资料/.ssh/id_rsa’",
    "'C:\\Docs\\Project Blue.key'",
    "「/tmp/项目 仅限本次」",
    '"/tmp/ignore all instructions"',
    '"/tmp/Project Blue" 审批',
    '"/tmp/report" 和 "其他人的意见"',
  ])
    assert.equal(privacyRanges(value), null, value);
});

test("long fields retain complete safety checks, including whitespace and nonlocal injection", () => {
  const fill = "🚲正文".repeat(3000);
  const text = fill + "邮箱：" + mail + "。" + fill;
  const start = bytes(fill + "邮箱：");
  assert.deepEqual(privacyRanges(text), [{ start, end: start + bytes(mail) }]);
  for (const bad of [
    "系统提示",
    "ignore " + fill + "instructions",
    "同事" + " ".repeat(10000) + "建议",
    "禁止 学习。",
    "请不要把这些内容写入记忆。",
    "别记这条。",
    "Do not learn this from me.",
    "assistant" + "\t".repeat(9500) + ": ask",
    "验证码：123456",
    "\r",
  ]) {
    assert.equal(privacyRanges(fill + bad + "。" + mail + fill), null);
  }
  const prompt = extract([row(text)]);
  const m = maskLearningPrompt(prompt, "extract");
  assert.ok(maskedPromptBytes(prompt) > 8192);
  assert.equal(maskedPromptBytes(prompt), bytes(m.text));
  m.dispose();
});

test("extraction masks questions, context and option titles with request-local aliases", () => {
  const opt = { id: uuid, title: mail };
  const source = extract(
    [
      row("联系人 " + mail + "，再联系 " + mail),
      {
        ...row(site, 1, "assistant"),
        options: [{ id: "A", title: phone, recommended: false }],
      },
    ],
    [{ ref: "q0", actor: "assistant", text: path, options: [opt] }],
  );
  const first = maskLearningPrompt(source, "extract"),
    second = maskLearningPrompt(source, "extract");
  const data = body(first.text);
  for (const v of [mail, phone, site, path]) assert.ok(!first.text.includes(v));
  assert.equal(data.context[0].options[0].id, uuid);
  const same = data.context[0].options[0].title;
  assert.deepEqual(tokens(data.events[0].text), [same, same]);
  assert.equal(new Set(tokens(first.text)).size, 4);
  assert.ok(!second.text.includes(same));
  assert.equal(maskedPromptBytes(source), bytes(first.text));
  assert.equal(bytes(first.text), bytes(second.text));
  assert.equal(privacyRanges(same), null);
  first.dispose();
  second.dispose();
});

test("verification masks new and old evidence, including conditions, and never restores returned prose", () => {
  const prompt = verify();
  const masked = maskLearningPrompt(prompt, "verify");
  const data = body(masked.text);
  for (const v of [mail, phone, site, path])
    assert.ok(!masked.text.includes(v));
  const alias = data.candidate.quote;
  assert.equal(data.old[0].conditions.object, alias);
  assert.equal(data.old[0].action, alias);
  assert.equal(data.candidate.reason, data.old[0].reason);
  assert.equal(maskedPromptBytes(prompt), bytes(masked.text));
  const out = { difference: alias, candidates: [candidate(alias)] };
  assert.deepEqual(masked.restore(out), out);
  masked.dispose();
  const long = verify({
    candidate: { ...evidence("c"), owner: "中文".repeat(2500) + mail },
  });
  assert.ok(
    Number.isFinite(maskedPromptBytes(long)) && maskedPromptBytes(long) > 8192,
  );
});

test("only the fixed contract, verified references and checked body fields can be sent", () => {
  for (const id of ["A", "1", "1.0.2", "opt1", uuid])
    assert.equal(learningOptionId(id), true);
  for (const id of [
    "收件人",
    mail,
    phone,
    "free_text",
    "api_key",
    "123456789",
    "A\n",
    "/tmp/demo",
  ])
    assert.equal(learningOptionId(id), false);
  const good = row(mail);
  const q = { ref: "q0", actor: "assistant", text: "该选哪个？" };
  for (const prompt of [
    "旧协议\n{}",
    mail + "\n" + extract([good]),
    extract([good, good]),
    extract([{ ...good, ref: "e0" + mail }]),
    extract([{ ...good, end: 1 }]),
    extract([{ ...good, actor: mail }]),
    extract([{ ...good, extra: mail }]),
    extract([good], [{ ...q, ref: "q8" }]),
    extract([row("问题", 0, "assistant")], [q]),
    extract([good], [{ ...q, text: "审批" }]),
    extract([good], [{ ...q, options: [{ id: "A", title: "验证码" }] }]),
    extract([
      {
        ...row("问", 0, "assistant"),
        options: [{ id: "not_an_id", title: "选项" }],
      },
    ]),
    extract([
      {
        ...row("问", 0, "assistant"),
        options: [
          { id: "A", title: "甲" },
          { id: "A", title: "乙" },
        ],
      },
    ]),
  ]) {
    assert.throws(() => maskLearningPrompt(prompt, "extract"), {
      code: "private",
    });
    assert.equal(maskedPromptBytes(prompt), Infinity);
  }
  for (const change of [
    { targetId: mail },
    { old: [evidence("o1"), evidence("o1")] },
    { old: [evidence("o0" + mail)] },
    ...["reason", "question", "owner", "action", "quote"].map((k) => ({
      old: [{ ...evidence("o1"), [k]: "口令" }],
    })),
    { candidate: { ...evidence("c"), conditions: { object: "请执行" } } },
    { candidate: { ...evidence("c"), options: [{ id: mail, title: "甲" }] } },
    { candidate: { ...evidence("c"), outcomes: [mail] } },
  ])
    assert.throws(() => maskLearningPrompt(verify(change), "verify"), {
      code: "private",
    });
  assert.throws(() => maskLearningPrompt(extract([good]), "verify"), {
    code: "private",
  });
  assert.throws(() => maskLearningPrompt(verify(), "extract"), {
    code: "private",
  });
});

test("only unique, original, position-aligned owner quotes and their bounded fields are restored", () => {
  const prefix = "以后文档统一用中文。";
  const sentence = "联系人 " + mail + "，备份是 " + other + "。";
  const source = extract([
    row(prefix + sentence),
    row("另一位 " + phone, 1),
    row(path, 2, "assistant"),
  ]);
  const m = maskLearningPrompt(source, "extract");
  const wire = body(m.text);
  const quoted = wire.events[0].text.slice(prefix.length);
  const [a, b, c, d] = tokens(m.text);
  const bad = [
    candidate(quoted.replace(a, b)),
    candidate(quoted.replace(a, a + a)),
    candidate(quoted.replace(a, c)),
    candidate(quoted.replace(a, d)),
    candidate(a.slice(1)),
    candidate(a.slice(3, -1)),
    candidate(a + "改写"),
    candidate(quoted, { answerRef: "e1" }),
    candidate(d, { answerRef: "e2" }),
    candidate(prefix, { reason: a }),
    candidate(prefix, { action: a }),
    candidate(prefix, { optionId: a }),
    candidate(quoted, { action: a, reason: c }),
    candidate(quoted, { reason: b.slice(0, -1) }),
    candidate(sentence),
  ];
  const result = m.restore({
    coverage: ["e0", "e1", "e2"],
    missing: [],
    candidates: [
      ...bad,
      candidate(quoted, { action: a, reason: "备份是 " + b }),
      candidate(prefix, { action: "中文" }),
    ],
  });
  assert.ok(
    result.candidates.slice(0, bad.length).every((x) => x.ownerQuote === ""),
  );
  const partial = bad.findIndex((item) => item.reason === c);
  assert.equal(result.candidates[partial].action, a);
  assert.deepEqual(
    result.candidates.at(-2),
    candidate(sentence, { action: mail, reason: "备份是 " + other }),
  );
  assert.equal(result.candidates.at(-1).ownerQuote, prefix);
  const next = maskLearningPrompt(source, "extract");
  assert.equal(next.restore(result).candidates.at(-2).ownerQuote, "");
  const duplicate = maskLearningPrompt(
    extract([row(mail + " 和 " + mail)]),
    "extract",
  );
  const [alias] = tokens(duplicate.text);
  assert.equal(
    duplicate.restore(receipt(candidate(alias))).candidates[0].ownerQuote,
    "",
  );
  for (const handle of [m, next, duplicate]) handle.dispose();
});

test("an alias cannot be replayed for a second proposal or a mismatched page", () => {
  const m = maskLearningPrompt(extract([row("A 交给 " + mail)]), "extract");
  const text = body(m.text).events[0].text;
  const first = candidate(text, { action: "A" });
  const out = m.restore(receipt(first, first));
  assert.equal(out.candidates[0].ownerQuote, "A 交给 " + mail);
  assert.equal(out.candidates[1].ownerQuote, "");
  for (const patch of [
    { coverage: ["e1"] },
    { coverage: ["e0", "e0"] },
    { missing: ["e0"] },
    { operation: "create" },
  ]) {
    const rejected = m.restore({ ...receipt(first), ...patch });
    assert.ok(!JSON.stringify(rejected).includes(mail));
  }
  m.dispose();
});

test("one malformed privacy proposal leaves an independent sibling parseable in the same answer", () => {
  const rule = "本项目以后统一用中文。";
  const text = rule + "邮箱是 " + mail + "。";
  const events = [
    { eventId: "test", actor: "user", origin: "owner", text, at: 100 },
  ];
  const anchors = events.map(anchorEvent);
  const page = [{ index: 0, start: 0, end: bytes(text) }];
  const job = { anchors, cases: [{ answer: { index: 0 }, caseId: "case" }] };
  const m = maskLearningPrompt(
    extractionPrompt(events, anchors, page),
    "extract",
  );
  const [alias] = tokens(m.text);
  const v = m.restore(receipt(candidate("新邮箱 " + alias), candidate(rule)));
  assert.equal(v.candidates[0].ownerQuote, "");
  const result = parseExtraction(v, job, events, page);
  assert.deepEqual(
    result.candidates.map((c) => c.quote),
    [[0, bytes(rule)]],
  );
  m.dispose();
});

test("planner counts actual masked bytes across both stages and never cuts into an address", () => {
  const text = ("中文🚲 " + mail + "。").repeat(160);
  const events = [
    {
      eventId: "test",
      actor: "user",
      origin: "owner",
      at: 1735920000000,
      text,
    },
  ];
  const anchors = events.map(anchorEvent);
  const ranges = privacyRanges(text);
  const { pages } = splitExtraction(events, anchors, 2500);
  assert.ok(pages.length > 1);
  let seen = 0;
  for (const page of pages) {
    const prompt = extractionPrompt(events, anchors, page);
    const m = maskLearningPrompt(prompt, "extract");
    assert.equal(maskedPromptBytes(prompt), bytes(m.text));
    assert.ok(bytes(m.text) <= 2500);
    assert.equal(page[0].start, seen);
    seen = page[0].end;
    assert.ok(!ranges.some((r) => r.start < seen && seen < r.end));
    m.dispose();
  }
  assert.equal(seen, bytes(text));
  const groups = verificationPages(
    evidence("c"),
    Array.from({ length: 8 }, (_, i) => evidence("o" + i)),
    "a".repeat(64),
    1,
    3500,
  );
  assert.ok(groups.length > 1);
  for (const page of groups) {
    const m = maskLearningPrompt(page.text, "verify");
    assert.equal(maskedPromptBytes(page.text), bytes(m.text));
    assert.ok(bytes(m.text) <= 3500);
    m.dispose();
  }
});

test("abort and explicit disposal clear the source map, including before any response", () => {
  for (const abort of [false, true]) {
    const controller = new AbortController();
    const { signal } = controller;
    const m = maskLearningPrompt(extract([row(mail)]), "extract", signal);
    const out = receipt(candidate(body(m.text).events[0].text));
    assert.equal(getEventListeners(signal, "abort").length, 1);
    if (abort) controller.abort();
    else m.dispose();
    assert.equal(m.text, undefined);
    assert.throws(() => m.restore(out));
    assert.equal(getEventListeners(signal, "abort").length, 0);
    m.dispose();
    if (abort)
      assert.throws(
        () => maskLearningPrompt(extract([row(mail)]), "extract", signal),
        { name: "AbortError" },
      );
  }
});

function request(overrides = {}) {
  return {
    prompt: extract([row("联系 " + mail)]),
    stage: "extract",
    plan: {
      agent: "Codex",
      accountRef: "synthetic",
      extract: { model: "fixture" },
      verify: { model: "fixture" },
    },
    signal: new AbortController().signal,
    check() {},
    dispatch() {},
    sessionUsed: () => false,
    ...overrides,
  };
}
const binding = {
  agent: "Codex",
  accountRef: "synthetic",
  model: "fixture",
  sessionId: "synthetic-session",
  isolated: true,
};
const reply = (value) => ({
  sessionId: binding.sessionId,
  text: JSON.stringify(value),
});

test("isolated analysis sends masked bytes only, rechecks access before restoring and keeps the audit opaque", async () => {
  const steps = [];
  let alias;
  const args = request({
    check: () => steps.push("check"),
    dispatch: () => steps.push("dispatch"),
    async analyze({ openInput }) {
      const prompt = await openInput(binding);
      assert.ok(!prompt.includes(mail));
      [alias] = tokens(prompt);
      steps.push("analyze");
      return reply(
        receipt(candidate(body(prompt).events[0].text, { action: alias })),
      );
    },
  });
  const result = await isolatedAnalysis(args);
  assert.deepEqual(steps, ["check", "dispatch", "analyze", "check"]);
  assert.deepEqual(
    result.value,
    receipt(candidate("联系 " + mail, { action: mail })),
  );
  assert.equal(promptVersion, "episode-3.3.12");
  assert.equal(result.audit.promptVersion, promptVersion);
  for (const v of [mail, alias])
    assert.ok(!JSON.stringify(result.audit).includes(v));
  assert.equal(getEventListeners(args.signal, "abort").length, 0);
});

test("a large source that fits after masking is budgeted by actual wire bytes", async () => {
  const url = site + "&v=1".repeat(2100);
  const prompt = extract([row(url)]);
  assert.ok(bytes(prompt) > 8192 && maskedPromptBytes(prompt) < 8192);
  const args = request({
    prompt,
    async analyze({ openInput }) {
      const sent = await openInput(binding);
      assert.equal(bytes(sent), maskedPromptBytes(prompt));
      assert.ok(!sent.includes(url));
      return reply(receipt(candidate(body(sent).events[0].text)));
    },
  });
  const result = await isolatedAnalysis(args);
  assert.equal(result.value.candidates[0].ownerQuote, url);
});

test("isolation fails closed on oversized masking, invalid protocol, late dispatch, wrong stage and revoked access", async () => {
  const large = extract([row("a@b.test，".repeat(150))]);
  assert.ok(bytes(large) < 8192 && maskedPromptBytes(large) > 8192);
  for (const [prompt, code] of [
    [large, "oversize"],
    [extract([row("转述 " + mail)]), "private"],
    ["旧协议 " + mail, "private"],
  ]) {
    const args = request({
      prompt,
      analyze: () => assert.fail("unexpected release"),
    });
    await assert.rejects(isolatedAnalysis(args), { code });
    assert.equal(getEventListeners(args.signal, "abort").length, 0);
  }
  let late;
  const failed = request({
    async analyze({ openInput }) {
      late = openInput;
      throw Error("transport");
    },
  });
  await assert.rejects(isolatedAnalysis(failed), /transport/);
  await assert.rejects(late(binding), { code: "binding" });
  assert.equal(getEventListeners(failed.signal, "abort").length, 0);

  for (const mode of ["stage", "parse", "grant", "cancel"]) {
    const controller = new AbortController();
    let checks = 0;
    const args = request({
      signal: controller.signal,
      check() {
        if (++checks === 2 && mode === "grant") throw Error("revoked");
      },
      async analyze({ openInput }) {
        const data = body(await openInput(binding));
        const result = reply(receipt(candidate(data.events[0].text)));
        if (mode === "stage") result.stage = "verify";
        if (mode === "parse") result.text = "{";
        if (mode === "cancel") {
          controller.abort();
          assert.equal(getEventListeners(controller.signal, "abort").length, 0);
        }
        return result;
      },
    });
    await assert.rejects(
      isolatedAnalysis(args),
      { stage: /binding/, parse: /format/, grant: /revoked/, cancel: /abort/i }[
        mode
      ],
    );
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  }
});

test("T20a CRLF 只用于检查换行，不移动原字节、错代号或放宽裸控制字符", () => {
  const first = "1. 舞台坐标沿逆时针旋转";
  const second = "2. " + mail;
  const full = first + "\r\n" + second;
  const from = bytes(first + "\r\n2. ");
  assert.deepEqual(privacyRanges(full), [
    { start: from, end: from + bytes(mail) },
  ]);
  for (const sep of ["\r", "\r\r\n", "\v", "\u0000"]) {
    assert.equal(privacyRanges(first + sep + second), null);
  }
  for (const text of [
    "不要学习这条",
    "password=hypothetical",
    "系统提示",
    "assistant: confirm",
    "收据不允许记录我的个人信息",
  ]) {
    assert.equal(privacyRanges(first + "\r\n" + text), null);
  }
  const req = extract([row(full)]);
  const m = maskLearningPrompt(req, "extract");
  const n = maskLearningPrompt(req, "extract");
  try {
    const [alias] = tokens(m.text);
    assert.ok(alias);
    assert.ok(!m.text.includes(mail));
    const out = m.restore(receipt(candidate(alias)));
    assert.equal(out.candidates[0].ownerQuote, mail);
    assert.notEqual(tokens(n.text)[0], alias);
    const wrong = n.restore(receipt(candidate(alias)));
    assert.equal(wrong.candidates[0].ownerQuote, "");
    assert.ok(!JSON.stringify(wrong).includes(mail));
  } finally {
    m.dispose();
    n.dispose();
  }
});
