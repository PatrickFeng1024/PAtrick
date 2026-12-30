// Synthetic, in-memory renderer checks. No desktop host or profile.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import localePlugin from "../locale.mjs";

const root = join(import.meta.dirname, "..");
const bundle = await build({
  absWorkingDir: root,
  stdin: {
    resolveDir: root,
    loader: "jsx",
    contents: `
      import {renderToStaticMarkup} from "react-dom/server";
      import {Locale} from "patrick:locale";
      import Learning from "./Learning.jsx";
      const unexpected = () => { throw Error("Unexpected host request") };
      export function render(mode, language, state) {
        return renderToStaticMarkup(<Locale value={language==="en"}>
          <Learning mode={mode} state={{settings:{language}, works:[], ...state}} call={unexpected} close={unexpected}/>
        </Locale>);
      }
    `,
  },
  jsx: "automatic",
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["react", "react-dom/server"],
  loader: { ".css": "empty" },
  plugins: [localePlugin()],
  write: false,
});
const mod = { exports: {} };
new Function("module", "require", bundle.outputFiles[0].text)(
  mod,
  createRequire(import.meta.url),
);
const { render } = mod.exports;
const batch = {
  batchId: "demo",
  liveWorkId: "demo-work",
  state: "partial",
  createdAt: 1700000000000,
  total: 13,
  processed: 10,
  pending: 3,
  located: 13,
  analyzed: 12,
  verified: 10,
  noVerification: 1,
  failed: 0,
  skipped: 0,
  processorPlan: { agent: "Codex", extractModel: "Alpha", verifyModel: "Beta" },
  caseOnly: 9,
  localOnly: 3,
};
const codes = [
  "once",
  "scope",
  "author",
  "influence",
  "privacy",
  "fragment",
  "ambiguous",
  "independence",
  "unverified",
  "conflict",
  "unchanged",
  "review",
  "limited",
];
const learningBreakdown = {
  inputs: 30,
  localOnly: 3,
  proposals: 37,
  caseOnly: 7,
  unverified: 2,
  active: 20,
  emerging: 4,
  unchanged: 5,
  pending: 1,
  reasons: Object.fromEntries(codes.map((code, i) => [code, i + 1])),
};

test("first run and settings explain privacy before any authorization", () => {
  for (const mode of ["welcome", "history"]) {
    const zh = render(mode, "zh", {});
    assert.match(zh, /临时代号.*只留本机.*主动发送.*按原文.*允许统计会话/s);
    assert.doesNotMatch(zh, /checked=""/);
    const en = render(mode, "en", {});
    assert.match(
      en,
      /temporary aliases.*stays on this device.*exactly as written.*Allow chat count/s,
    );
    assert.doesNotMatch(en, /\p{Script=Han}/u);
  }
});

test("separate session, input and proposal counts and all 13 reason codes in both languages", () => {
  const state = { learningBatches: [{ ...batch, learningBreakdown }] };
  const zh = render("jobs", "zh", state);
  const en = render("jobs", "en", state);
  assert.match(zh, /已处理 10 \/ 13 个会话.*3 个待补/s);
  assert.match(
    zh,
    /本人输入<\/dt><dd>30.*引用未核验的输入<\/dt><dd>2.*提议<\/dt><dd>37.*仅作案例<\/dt><dd>7/s,
  );
  assert.match(en, /Processed 10 \/ 13 chats.*3 pending/s);
  assert.match(
    en,
    /Cases only<\/dt><dd>7.*Emerging<\/dt><dd>4.*Active<\/dt><dd>20.*Unchanged<\/dt><dd>5.*Pending review<\/dt><dd>1/s,
  );
  assert.doesNotMatch(en, /\p{Script=Han}/u);
  for (const html of [zh, en]) {
    const reasons = html.match(/class="range-reasons">(.*?)<\/dl>/s)[1];
    assert.deepEqual(
      [...reasons.matchAll(/<dd>(\d+)<\/dd>/g)].map((m) => +m[1]),
      codes.map((_, i) => i + 1),
    );
    assert.doesNotMatch(html, /<blockquote|class="range-cases"/);
  }
});

test("3.2.1 snapshots retain the historical total when the split is absent", () => {
  const html = render("jobs", "zh", {
    learningBatches: [
      {
        ...batch,
        input: { raw: 42, aliases: 1, unique: 41, unauthorized: 0, damaged: 0 },
      },
    ],
  });
  assert.match(html, /输入 42.*仅本机保留 3 · 仅作案例 9/s);
  assert.doesNotMatch(html, /range-breakdown|range-cases/);
});

test("outdated work batches have a translated explanation and no retry action", () => {
  const state = {
    learningBatches: [
      { ...batch, reasonCode: "protocol", retryAt: 1700000000000 },
    ],
  };
  const zh = render("jobs", "zh", state);
  assert.match(zh, /学习规则已更新，请重新选择范围并授权/);
  assert.doesNotMatch(zh, /重试待补|确认重试|可重试时间/);
  const en = render("jobs", "en", state);
  assert.match(en, /Learning rules have changed.*renew authorization/);
  assert.doesNotMatch(
    en,
    /Retry pending|Confirm retry|Retry after|\p{Script=Han}/u,
  );
});
