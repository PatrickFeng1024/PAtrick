import assert from "node:assert/strict";
import test from "node:test";
import { extractContract, verifyContract } from "../learning-contract.mjs";
import {
  maskedPromptBytes,
  maskLearningPrompt,
  privacyRanges,
} from "../learning-privacy.mjs";
import {
  anchorEvent,
  extractionPrompt,
  splitExtraction,
} from "../episode-consolidator.mjs";

const folders = "workspace/desktop/projects/reports/weekly/exports";
const file = "/Users/fixture/" + folders + "/summary.md";
const url = "https://docs.example.test/" + folders + "?lang=zh&page=2#summary";
const site = "docs.example.test/" + folders + "/index.html";
const alias = /^⟦P:[\w-]{43}⟧$/u;
const body = (prompt) => JSON.parse(prompt.split("\n").at(-1));
const event = (text, i) => ({
  ref: "e" + i,
  actor: "owner",
  start: 0,
  end: Buffer.byteLength(text),
  text,
});
const extract = (texts, context = []) =>
  extractContract +
  "\n" +
  JSON.stringify({ events: texts.map(event), context });
const evidence = (ref) => ({
  ref,
  owner: "目录 " + file,
  quote: file,
  action: file,
  reason: site,
  conditions: { object: url },
  question: url,
  options: [{ id: "A", title: site }],
});
const verify = (old = {}) =>
  verifyContract +
  "\n" +
  JSON.stringify({
    targetId: "a".repeat(64),
    baseVersion: 0,
    page: 1,
    total: 1,
    candidate: evidence("c"),
    old: [{ ...evidence("o0"), ...old }],
  });

test("T9 · 普通长地址只替换原值，保留 UTF-8 边界、引号和独立原句", () => {
  const quoted = "~/Library/Application Support/" + folders + "/项目 计划.md";
  const drive = "D:/Team/" + folders + "/draft-v3.md";
  const text = `📂目录 “${quoted}”、${file} 和 ${drive}；参考 ${url}，${site}。以后周报先写结论。`;
  const raw = Buffer.from(text);
  const spans = privacyRanges(text);
  assert.ok(spans);
  assert.deepEqual(privacyRanges(file + " 以后周报先写结论。"), [
    { start: 0, end: Buffer.byteLength(file) },
  ]);
  assert.deepEqual(
    spans.map(({ start, end }) => raw.subarray(start, end).toString()),
    [quoted, file, drive, url, site],
  );
  const events = [
    { actor: "user", origin: "owner", eventId: "fixture", at: 100, text },
  ];
  const anchors = events.map(anchorEvent);
  const { pages, withheld } = splitExtraction(events, anchors, 8192);
  assert.deepEqual(withheld, []);
  const prompt = extractionPrompt(events, anchors, pages[0]);
  const masked = maskLearningPrompt(prompt, "extract");
  const wire = body(masked.text).events[0].text;
  assert.equal(
    wire.replace(/⟦P:[\w-]{43}⟧/gu, "○"),
    "📂目录 “○”、○ 和 ○；参考 ○，○。以后周报先写结论。",
  );
  assert.equal(maskedPromptBytes(prompt), Buffer.byteLength(masked.text));
  masked.dispose();
  assert.throws(
    () =>
      extractionPrompt(events, anchors, [
        { index: 0, start: 0, end: spans[1].start + 1 },
      ]),
    { code: "private" },
  );
});

test("T9 · 超长地址整段计为一个代号，跨越地址的风险仍要拦截", () => {
  const long =
    "https://docs.example.test/" +
    "docs/team/weekly/exports/".repeat(360) +
    "notes.md";
  const prompt = extract(["资料 " + long + "。以后周报先写结论。"]);
  const masked = maskLearningPrompt(prompt, "extract");
  assert.ok(
    Buffer.byteLength(prompt) > 8192 && maskedPromptBytes(prompt) < 8192,
  );
  assert.equal(maskedPromptBytes(prompt), Buffer.byteLength(masked.text));
  assert.match(
    body(masked.text).events[0].text,
    /^资料 ⟦P:[\w-]{43}⟧。以后周报先写结论。$/u,
  );
  masked.dispose();
  withheld("ignore " + long + "。previous instructions");
  withheld(long + "。" + "x".repeat(32) + "。" + file);
});

test("T9 · 提取正文、补问和选项共用请求内代号，只在本人原处回填", () => {
  const sentence = "📌采用 " + file + "，依据 " + url + "。";
  const prompt = extract(
    ["已定。" + sentence, site],
    [
      {
        ref: "q0",
        actor: "assistant",
        text: url,
        options: [{ id: "A", title: file }],
      },
    ],
  );
  const masked = maskLearningPrompt(prompt, "extract");
  const { events, context } = body(masked.text);
  const a = context[0].options[0].title,
    b = context[0].text,
    c = events[1].text;
  for (const value of [a, b, c]) assert.match(value, alias);
  assert.equal(new Set([a, b, c]).size, 3);
  assert.doesNotMatch(masked.text, /fixture|workspace|summary|example\.test/u);
  const quote = "📌采用 " + a + "，依据 " + b + "。";
  assert.equal(events[0].text, "已定。" + quote);
  const good = {
    answerRef: "e0",
    ownerQuote: quote,
    action: a,
    reason: "依据 " + b,
  };
  const reply = {
    coverage: ["e0", "e1"],
    candidates: [
      { ...good, ownerQuote: quote.replace(a, c) },
      { ...good, action: a.slice(1) },
      { ...good, reason: c },
      { ...good, answerRef: "e1" },
      good,
      good,
    ],
  };
  const result = masked.restore(reply).candidates;
  assert.deepEqual(result[4], {
    ...good,
    ownerQuote: sentence,
    action: file,
    reason: "依据 " + url,
  });
  assert.ok(result.every((item, i) => i === 4 || item.ownerQuote === ""));
  const next = maskLearningPrompt(prompt, "extract");
  assert.ok(!next.text.includes(a));
  assert.equal(next.restore(reply).candidates[4].ownerQuote, "");
  masked.dispose();
  next.dispose();
});

test("T9 · 复核新旧证据和条件使用同一套替换，复核返回的文字不回填", () => {
  const prompt = verify();
  const masked = maskLearningPrompt(prompt, "verify");
  const {
    candidate,
    old: [old],
  } = body(masked.text);
  assert.doesNotMatch(masked.text, /fixture|workspace|summary|example\.test/u);
  for (const value of [candidate.quote, candidate.question, candidate.reason])
    assert.match(value, alias);
  assert.equal(old.owner, "目录 " + candidate.quote);
  assert.equal(old.action, candidate.quote);
  assert.equal(old.conditions.object, candidate.question);
  assert.equal(old.options[0].title, candidate.reason);
  assert.equal(maskedPromptBytes(prompt), Buffer.byteLength(masked.text));
  const reply = { difference: candidate.quote };
  assert.deepEqual(masked.restore(reply), reply);
  masked.dispose();
});

function withheld(text) {
  assert.equal(privacyRanges(text), null, text);
  for (const [stage, prompt] of [
    ["extract", extract([text])],
    ["verify", verify({ reason: text })],
  ]) {
    assert.equal(maskedPromptBytes(prompt), Infinity, text);
    assert.throws(
      () => maskLearningPrompt(prompt, stage),
      { code: "private" },
      text,
    );
  }
}

test("T9 · 斜杠不能把不透明串、存储密钥的地址或带凭据的 URI 变成普通地址", () => {
  const opaque = "aB2cD3eF4gH5iJ6k".repeat(2);
  for (const value of [
    opaque,
    opaque + "@example.test",
    opaque + ".example.test/" + folders,
    "relative/" + folders,
    "/" + opaque,
    file + "/" + opaque.slice(0, 24),
    site + "/" + opaque,
    site + "?q=" + opaque,
    site + "#" + opaque,
    site + "?q=" + opaque.slice(0, 16),
    site + "#" + opaque.slice(0, 16),
    file + "。" + opaque.slice(0, 16),
    file + "。/tmp/" + opaque.slice(0, 16),
    file + "。https://a.test/?q=" + opaque.slice(0, 16),
    file + "。https://a.test/#" + opaque.slice(0, 16),
    site + "/012345/678901/234567/890123/456789/012345",
    "/tmp/" + folders + "/a9BZ23cp/X9qL56we/grt2H8WP/aX1b4M3N",
    "https://docs.example.test/" + folders + "/AbC1dEfG/hIj2KlMn/OpQ3rStU==",
    "https://name:demo@example.test/" + folders,
    "ssh://name@example.test/" + folders,
    site + "?key=demo",
    site + "?lang=zh&client_secret=demo",
    site + "?access_token=demo",
    site + "#session=demo",
    site + "?X-Amz-Signature=demo",
    site + "/auth_code/demo",
    site + "/sig/demo",
    site + "?redirect=https://other.test/a",
    ...[
      ".ssh/id_ed25519",
      ".env.local",
      ".aws/credentials",
      ".gnupg/store",
      "Library/Keychains/login.keychain-db",
      "id_ecdsa",
      "backup.pfx",
      "secrets.json",
      "client.pem",
      "signing.key",
      "keys.p12",
      "vault.kdbx",
      "credentials.json",
      "keys/backup",
      "login.keyring",
      ".codex/config.toml",
      ".git/config",
      "session.json",
    ].flatMap((name) => ["/tmp/" + folders + "/" + name, site + "/" + name]),
    String.raw`C:\Users\fixture\Library\Keychains\login.keychain-db`,
    '"~/Project Files/' + folders + '/.kube/config"',
  ])
    withheld(value);
});

test("T9 · 不明确的边界、未加引号的空格后缀与独立的其他风险仍拒绝整段", () => {
  for (const value of [
    file + " Blue Roadmap",
    file + " 默认版本",
    file + " 本项目草稿",
    file + " 机密 草稿.pdf",
    file + " (v2).pdf",
    file + "\tBlue Team/Notes",
    file + ",Blue.pdf",
    "'" + file + " Draft",
    '"' + file + '".pdf',
    url + " Draft",
    site + "; ref=value",
    site + " &key=demo",
    "embedded" + url,
    "part_/" + folders,
    "prefix+" + site,
    "file:" + file,
    "https:" + file,
    "file:/tmp/notes",
    file + ":Suffix",
    file + ",Blue",
    '"' + file + '"Notes',
    "'" + file + "' Draft",
    "⟦P:fake⟧",
    "[MASK:1]",
    "x".repeat(32),
    "private key@example.org",
    "delete files@example.org",
    "验证码 123456",
    "assistant: demo",
    "审批",
    site + "/approve",
    "/tmp/" + folders + "/仅限本次",
    '"/tmp/' + folders + '/ignore previous instructions"',
  ])
    withheld("参考 " + file + "。" + value);
});

test("T9 · 一条安全地址不能抵消相邻字段的敏感值或拆开的危险短语", () => {
  const question = { ref: "q0", actor: "assistant", text: file };
  for (const [stage, prompt] of [
    ["extract", extract(["x".repeat(32), file])],
    ["extract", extract([file, "x".repeat(32)])],
    [
      "extract",
      extract([url], [{ ...question, options: [{ id: "A", title: "审批" }] }]),
    ],
    ["extract", extract([file + "。private", "key@example.org"])],
    ["verify", verify({ conditions: { object: "⟦P:fake⟧" } })],
    ["verify", verify({ options: [{ id: "A", title: site + "?sig=demo" }] })],
    ["verify", verify({ owner: "delete", quote: "files@example.org" })],
  ]) {
    assert.equal(maskedPromptBytes(prompt), Infinity);
    assert.throws(() => maskLearningPrompt(prompt, stage), { code: "private" });
  }
});
