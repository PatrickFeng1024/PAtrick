import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMarkdown,
  renderItem,
  replaceSection,
} from "../cognitive-markdown.mjs";

const rule = {
  kind: "standard",
  itemId: "j17",
  version: 2,
  scope: "project/p7",
  topic: "内部文档的语言",
  enabled: true,
  maturity: "active",
  validFrom: "2026-12-29T00:00:00Z",
  validUntil: null,
  conditions: { object: "document", audience: "internal", workType: "writing" },
  exceptions: [{ audience: "external" }],
  caseIds: ["c28"],
  trigger: "内部语言",
  action: "简体中文\n保留日期",
  reason: "本人明确规定",
  exception: "对外英文",
  cases: "c28，长期",
};

test("enabled and maturity are orthogonal. Preserve fenced examples, notes, siblings and line endings", () => {
  for (const enabled of [true, false])
    for (const maturity of ["active", "emerging"]) {
      const item = { ...rule, enabled, maturity };
      const section = renderItem(item);
      const other = renderItem({ ...rule, itemId: "j18" });
      const notes =
        "\n- 新字段 = yes\n<!--\n## 注释\n- 启用 = false\n-->\n````md\n```\n## 示例\n- 启用 = false\n````\n### 备注\n- 启用 = false\n";
      const text = (section + notes + other).replaceAll("\n", "\r\n");
      const { items, errors } = parseMarkdown(text);
      assert.deepEqual(errors, []);
      assert.equal(items.length, 2);
      assert.equal(items[0].enabled, enabled);
      assert.equal(items[0].maturity, maturity);
      assert.equal(items[0].action, item.action);
      assert.equal(replaceSection(text, items[0]), text);
      const edited = replaceSection(text, { ...items[0], action: "English" });
      assert.ok(edited.endsWith((notes + other).replaceAll("\n", "\r\n")));
      assert.equal(parseMarkdown(edited).items[0].action, "English");
    }
});
test("reject invalid fields and ambiguous IDs without losing independent siblings", () => {
  const text = renderItem(rule);
  for (const bad of [
    text + text,
    text + "- 启用 = true\n",
    text.replace("active", "inactive"),
    text.replace("internal", "internalx"),
    text.replace("true", "TRUE"),
    text.replace("- 成熟度", "- 备注成熟度"),
    text.replace("2026-12-29", "2026-02-31"),
  ]) {
    const { items, errors } = parseMarkdown(
      bad + renderItem({ ...rule, itemId: "j19" }),
    );
    assert.ok(errors[0]?.line);
    assert.deepEqual(
      items.map((x) => x.itemId),
      ["j19"],
    );
  }
});
test("short-term facts require a real end and multiline plain text cannot inject fields", () => {
  const item = {
    ...rule,
    kind: "memory",
    duration: "short",
    category: "fact",
    body: "第一行\n- 启用 = false\n## 标题",
    purpose: "参考",
    validUntil: "2026-12-30T00:00:00Z",
  };
  const text = renderItem(item);
  assert.equal(parseMarkdown(text).items[0].body, item.body);
  assert.throws(() => renderItem({ ...item, validUntil: null }));
});
