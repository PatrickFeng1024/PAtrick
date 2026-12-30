// Synthetic, in-memory renderer checks. No desktop host or profile.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import localePlugin from "../locale.mjs";
import {
  learningBreakdown as summarize,
  localCases,
} from "../learning-metrics.mjs";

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
      import {LearningPrivacy} from "./LearningRange.jsx";
      const unexpected = () => { throw Error("Unexpected host request") };
      export function renderPrivacy(language, props) {
        return renderToStaticMarkup(<Locale value={language==="en"}>
          <LearningPrivacy {...props}/>
        </Locale>);
      }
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
const { render, renderPrivacy } = mod.exports;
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
  verified: 9,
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
    assert.match(
      zh,
      /临时代号.*识别出的个人信息.*只留本机.*漏识.*上下文.*身份.*普通要求.*误拦.*不想外发.*「仅本机整理」.*主动发送.*按原文.*所选智能体.*允许统计会话/s,
    );
    assert.equal(zh.match(/临时代号/g)?.length, 1);
    assert.match(
      zh,
      /拒绝学习或外发.*整条输入.*下一条仍按原授权处理.*即使写了「不要上传」/s,
    );
    assert.match(
      zh,
      /保存相同工作目录.*只在本机核对.*不会再次在线分析.*允许统计会话/s,
    );
    assert.doesNotMatch(zh, /checked=""/);
    const en = render(mode, "en", {});
    assert.match(
      en,
      /temporary aliases.*stays on this device.*may be missed.*context.*identity.*“Process on this device only”.*selected agent exactly as written.*Allow chat count/s,
    );
    assert.equal(en.match(/temporary aliases/g)?.length, 1);
    assert.match(en, /skips that entire message.*next one.*Even if you write/s);
    assert.doesNotMatch(en, /\p{Script=Han}/u);
    assert.match(
      en,
      /same working folder.*on this device only.*no further online analysis.*Allow chat count/is,
    );
  }
});

test("work and legacy consent use only the choices available at that entry point", () => {
  for (const work of [true, false]) {
    const zh = renderPrivacy("zh", { work });
    const en = renderPrivacy("en", { work });
    assert.match(
      zh,
      /临时代号.*只留本机.*漏识.*上下文.*身份.*主动发送.*按原文.*所选智能体/,
    );
    assert.match(
      en,
      /temporary aliases.*stays on this device.*may be missed.*context.*identity.*selected agent exactly as written/,
    );
    assert.doesNotMatch(en, /\p{Script=Han}/u);
    if (work) {
      assert.match(zh, /不想外发.*勿授权分析这项工作/);
      assert.match(en, /don’t authorize analysis of this task/);
      assert.doesNotMatch(zh, /仅在?本机整理/);
      assert.doesNotMatch(
        en,
        /Process on this device only|Process locally only/,
      );
    } else {
      assert.match(zh, /不想外发.*「仅在本机整理」/);
      assert.match(en, /“Process locally only”/);
    }
  }
});

test("withheld inputs count once by author or privacy, separately from rejected quotes", () => {
  const owner = { actor: "owner", trusted: true };
  const job = {
    anchors: [
      { ...owner, trusted: false },
      owner,
      owner,
      owner,
      { ...owner, excluded: true },
      { actor: "assistant", trusted: false },
    ],
    withheld: [0, 1, 1, 3, 4, 5],
    unverified: [0, 1, 2, 4, 5],
    candidates: [{ index: 2, quote: [0, 12] }],
    results: [{ caseOnly: true, reason: "awaitingProject" }],
  };
  const data = summarize([
    job,
    { ...job, reuse: true },
    { ...job, invalid: true },
  ]);
  assert.deepEqual(
    [
      data.inputs,
      data.localOnly,
      data.untrusted,
      data.privacy,
      data.unverified,
    ],
    [4, 3, 1, 2, 1],
  );
  assert.equal(data.reasons.awaitingProject, 1);
  assert.equal(data.caseOnly, 1);
  assert.equal(data.active, 0);
  const state = { learningBatches: [{ ...batch, learningBreakdown: data }] };
  const zh = render("jobs", "zh", state);
  assert.match(zh, /用户输入<\/dt><dd>4.*仅本机保留<\/dt><dd>3/s);
  assert.match(zh, /作者未核实.*1.*隐私保留.*2.*可能误拦.*手动添加判断标准/s);
  assert.match(zh, /待关联项目<\/dt><dd>1/);
  assert.match(zh, /若原授权已过期.*重新选择范围/);
  const en = render("jobs", "en", state);
  assert.match(
    en,
    /Unverified author.*1.*Kept for privacy.*2.*possible false positives.*add a decision criterion/s,
  );
  assert.match(en, /Awaiting project link<\/dt><dd>1/);
  assert.match(
    en,
    /original authorization has expired.*select the scope again/,
  );
  assert.doesNotMatch(en, /\p{Script=Han}/u);
});

test("case paging excludes withheld or untrusted text via both proposals and full-input fallback", () => {
  const owner = { actor: "owner", trusted: true };
  const job = {
    anchors: [
      { ...owner, trusted: false },
      owner,
      owner,
      owner,
      { ...owner, excluded: true },
      { actor: "assistant", trusted: true },
      owner,
      owner,
    ],
    withheld: [1],
    unverified: [0, 1, 2, 3, 4, 5, 7],
    candidates: Array.from({ length: 7 }, (_, index) => ({
      index,
      quote: [3, 9],
    })),
    results: [
      "once",
      "once",
      "author",
      "privacy",
      "once",
      "once",
      "awaitingProject",
    ].map((reason) => ({ reason, caseOnly: true })),
  };
  const jobs = [job, { ...job, invalid: true }, { ...job, reuse: true }];
  assert.deepEqual(
    [...localCases(jobs)].map(({ index, reason, quote }) => [
      index,
      reason,
      quote,
    ]),
    [
      [6, "awaitingProject", [3, 9]],
      [7, "unverified", undefined],
    ],
  );
  assert.equal(summarize(jobs).readableCases, 2);
});

test("an old record without author proof can be counted but cannot be quoted", () => {
  const jobs = [
    {
      anchors: [{ actor: "owner" }],
      candidates: [{ index: 0, quote: [0, 4] }],
      results: [{ caseOnly: true, reason: "once" }],
      unverified: [0],
    },
  ];
  const data = summarize(jobs);
  assert.equal(data.inputs, 1);
  assert.equal(data.unverified, 1);
  assert.equal(data.readableCases, 0);
  assert.deepEqual([...localCases(jobs)], []);
});

test("separate session, input and proposal counts and legacy reason codes in both languages", () => {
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
    /Cases only<\/dt><dd>7.*Emerging<\/dt><dd>4.*Activated in this batch<\/dt><dd>20.*Unchanged<\/dt><dd>5.*Pending review<\/dt><dd>1/s,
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

test("expired authorization directs users to choose a scope again, without retrying", () => {
  const state = {
    learningBatches: [
      { ...batch, reasonCode: "grant", retryAt: batch.createdAt },
    ],
  };
  const zh = render("jobs", "zh", state);
  const en = render("jobs", "en", state);
  assert.match(zh, /原授权已过期.*重新选择范围/);
  assert.match(en, /authorization.*expired.*select.*scope again/i);
  assert.doesNotMatch(zh, /继续|重试待补|可重试时间/);
  assert.doesNotMatch(en, /Resume|Retry pending|Retry after|\p{Script=Han}/u);
});

test("older tasks with unknown delivery never suggest resending, even with a retry scope", () => {
  for (const flags of [
    { reason: "protocol", issues: [{ reason: "unknown" }] },
    { reason: "unknown", issues: [{ reason: "protocol" }] },
    { reasonCode: "protocol", unknownCount: 1 },
    {
      issues: [
        { reason: "protocol", deliveryUnknown: true },
        { reason: "authTimeout" },
      ],
    },
  ]) {
    const state = {
      learningBatches: [
        {
          ...batch,
          ...flags,
          retryScope: "stale-scope",
          retryCount: 1,
          retryAt: batch.createdAt,
        },
      ],
    };
    const zh = render("jobs", "zh", state);
    const en = render("jobs", "en", state);
    assert.match(
      zh,
      /无法确认是否已送达。旧任务不会重发，已确认的结果仍可查看。/,
    );
    assert.match(
      en,
      /Delivery could not be confirmed.*older task won’t be resent.*still view confirmed results/,
    );
    assert.doesNotMatch(
      zh,
      /原任务|不会自动重发|重新选择范围|重试|继续|stale-scope/,
    );
    assert.doesNotMatch(
      en,
      /original task|automatic resend|renew authorization|retry|Resume|stale-scope|\p{Script=Han}/iu,
    );
  }
});

test("current tasks can still confirm unknown delivery when only the evidence is older", () => {
  const state = {
    learningBatches: [
      {
        ...batch,
        reason: "unknown",
        unknownCount: 1,
        retryCount: 1,
        retryScope: "current-scope",
        learningBreakdown: {
          ...learningBreakdown,
          reasons: { previousProtocol: 1 },
        },
      },
    ],
  };
  const zh = render("jobs", "zh", state);
  const en = render("jobs", "en", state);
  assert.match(
    zh,
    /送达不明.*不会自动重发.*原任务中确认.*不能换版重试.*重试待补/s,
  );
  assert.match(
    en,
    /Delivery unknown.*No automatic resend.*original task.*switching versions.*Retry pending/s,
  );
  assert.doesNotMatch(zh, /旧任务不会重发|current-scope/);
  assert.doesNotMatch(en, /older task|current-scope|\p{Script=Han}/u);
});

const historyBatch = {
  batchId: batch.batchId,
  sources: ["Codex"],
  snapshotId: "snapshot",
  selectedCount: batch.total,
  cutoff: batch.createdAt,
  processorPlan: batch.processorPlan,
  progress: batch,
  state: "partial",
};

test("T23c 混合批次沿用所选进度，只用本批回执，分类、补证、目标和条件分别说明", () => {
  const state = {
    historyBatches: [
      {
        ...historyBatch,
        progress: { ...batch, checked: 10, noReview: 8 },
      },
    ],
    learningBatches: [
      {
        ...batch,
        liveWorkId: undefined,
        total: 5,
        processed: 4,
        verified: 2,
        noVerification: 1,
        verificationUnknown: 1,
        reason: "unrecognized",
        reasonText: "MODEL-EXPLANATION",
        learningBreakdown: {
          ...learningBreakdown,
          accepted: 24,
          reasons: {
            typeDisagreement: 1,
            classificationMissing: 1,
            witnessMismatch: 2,
            targetExists: 1,
            targetUnavailable: 1,
            contextUnclear: 1,
            "MODEL-EXPLANATION": 1,
          },
        },
      },
    ],
  };
  const zh = render("history", "zh", state);
  const en = render("history", "en", state);
  assert.match(
    zh,
    /已处理 10 \/ 13 个会话.*已复核 2 · 无需复核 1.*复核记录不完整.*1/s,
  );
  assert.match(
    zh,
    /只统计本批.*未收录也计入.*本批曾生效按条目去重.*包含仅供参考的条目.*不能代答.*当前状态请在「分身」中查看/s,
  );
  assert.match(zh, /已收录 24 条提议 · 未收录 12 条提议/);
  assert.match(
    zh,
    /复核分类不一致.*复核未给出分类.*原话无法逐字核实.*已有同主题条目.*无法确认能否新增条目.*适用条件待核实/s,
  );
  assert.match(
    en,
    /Processed 10 \/ 13 chats.*Reviewed 2 · No review needed 1/s,
  );
  assert.match(
    en,
    /incomplete review records.*including reference-only items.*cannot answer on your behalf.*See Twin for current status.*Accepted 24 proposals · Not accepted 12 proposals/s,
  );
  assert.match(
    en,
    /Classification mismatch.*Missing classification.*exact wording.*already exists.*Conditions need verification/s,
  );
  assert.doesNotMatch(en, /\p{Script=Han}/u);
  assert.doesNotMatch(zh + en, /MODEL-|<blockquote/);
});

test("T23c 旧范围仅有扫描检查点时，不推算已复核或无需复核", () => {
  const progress = {
    ...batch,
    verified: undefined,
    noVerification: undefined,
    checked: 10,
    noReview: 2,
  };
  const state = { historyBatches: [{ ...historyBatch, progress }] };
  const zh = render("history", "zh", state);
  const en = render("history", "en", state);
  assert.match(zh, /复核记录未核实/);
  assert.match(en, /Review history unverified/);
  assert.doesNotMatch(
    zh + en,
    /已复核 10|无需复核 2|Reviewed 10|No review needed 2/,
  );
});

test("history protocol and online delivery flags combine without losing scope or revocation", () => {
  const state = {
    historyBatches: [{ ...historyBatch, reasonCode: "protocol" }],
    learningBatches: [
      {
        ...batch,
        liveWorkId: undefined,
        issues: [{ reason: "binding", deliveryUnknown: true }],
      },
    ],
  };
  const zh = render("history", "zh", state);
  const en = render("history", "en", state);
  assert.match(
    zh,
    /模型或账号回执不符.*旧任务不会重发.*查看或扩大范围.*撤回本批/s,
  );
  assert.match(
    en,
    /older task won’t be resent.*View or expand scope.*Revoke batch/s,
  );
  assert.doesNotMatch(zh, /原任务|重试|继续|重新选择范围/);
  assert.doesNotMatch(
    en,
    /original task|retry|Resume|renew authorization|\p{Script=Han}/iu,
  );
});

test("a new selection blocked by another task's unknown delivery cannot resume or retry", () => {
  const html = render("history", "zh", {
    historyBatches: [
      { ...historyBatch, batchId: "new", reasonCode: "unknown" },
    ],
  });
  assert.match(html, /送达不明.*原任务.*不能换版重试/);
  assert.doesNotMatch(html, /继续|重试待补|确认重试/);
});

test("T29 定位完成不能让用户误以为联网后会自动开始分析", () => {
  const state = {
    historyBatches: [
      {
        ...historyBatch,
        processorPlan: null,
        state: "located",
        progress: { ...batch, state: "located", processorPlan: null },
      },
    ],
  };
  const zh = render("history", "zh", state);
  const en = render("history", "en", state);
  assert.match(zh, /已完成本机整理.*未授权在线分析.*如需在线学习，请另行授权/s);
  assert.match(
    en,
    /Indexed locally.*Online analysis not authorized.*Authorize online learning separately/s,
  );
  assert.doesNotMatch(zh + en, /待在线分析|Awaiting online analysis/);
  assert.doesNotMatch(en, /\p{Script=Han}/u);
});

test("T29 learning views never fall back to a raw work goal or batch title", () => {
  const hidden = "HIDDEN-REQUEST 此消息严禁用于学习。";
  const workId = "abcdefghijkl";
  const s = {
    works: [
      {
        id: workId,
        agent: "Codex",
        status: "done",
        goal: hidden,
        learningTitle: "#abcdefgh",
        native: true,
      },
    ],
    workStudies: [{ workId, agent: "Codex", expiry: batch.createdAt }],
    learningBatches: [{ ...batch, liveWorkId: workId, title: hidden }],
  };
  for (const language of ["zh", "en"]) {
    const html = render("jobs", language, s);
    assert.match(html, /#abcdefgh/);
    assert.doesNotMatch(html, /HIDDEN-REQUEST|严禁用于学习/);
  }
});
