import { useId, useLayoutEffect, useMemo, useState, useRef } from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  LockKeyhole,
  Laptop,
  RefreshCw,
} from "lucide-react";
import { AgentIcon } from "./AgentIcon.jsx";
import "./learning-range.css";

const agents = ["Codex", "Antigravity"];
const date = (value) => new Date(value).toLocaleString("zh-CN");
const steps = ["选择来源", "预览范围", "选择处理方式"];
const modelLabels = {
  extract: ["提取", "提取模型", "提取强度"],
  verify: ["独立核对", "独立核对模型", "独立核对强度"],
};
const rangeTitle = (r) =>
  r.rangeKind === "all"
    ? "全部 " + r.count + " 个"
    : "最近 " +
      r.rangeKind +
      " 个" +
      (r.count < Number(r.rangeKind) ? " · 实际 " + r.count : "");
const countLabel = (r) =>
  "已处理 " +
  r.processed +
  " · 已变更 " +
  r.changed +
  " · 新增 " +
  r.added +
  " · 无法读取 " +
  r.unavailable +
  (r.reanalyze > 0 ? " · 升级后需重新分析 " + r.reanalyze : "") +
  (r.unknown > 0 ? " · 送达不明，不重发 " + r.unknown : "");
const icons = (sources) =>
  sources.map((a) => (
    <span className="range-agent" key={a}>
      <AgentIcon agent={a} decorative />
      {a}
    </span>
  ));

export function LearningPrivacy({ history = false, work = false }) {
  return (
    <p className="range-privacy">
      <LockKeyhole size={16} aria-hidden="true" />
      <span>
        {"识别到你拒绝学习或外发时，后台会跳过整条输入。下一条仍按原授权处理。"}
        后台学习会用临时代号遮盖识别出的个人信息，不能安全分开的内容只留本机。仍可能漏识别部分信息，上下文也可能透露你的身份。普通要求也可能被误拦而漏学。
        {history
          ? " 如有会话不想外发，请选「仅本机整理」。"
          : work
            ? " 不想外发这些片段，请勿授权分析这项工作。"
            : " 如有会话不想外发，请选「仅在本机整理」。"}
        {" 即使写了「不要上传」，你主动发送的工作消息仍按原文交给所选智能体。"}
        {history &&
          " 以后在项目中保存相同工作目录时，只在本机核对归属，不会再次在线分析。"}
      </span>
    </p>
  );
}

function PreviousEvidence({ plan, change }) {
  return (
    <label className="lr-choice">
      <input
        type="checkbox"
        checked={plan.allowPrevious === true}
        onChange={(e) => change({ ...plan, allowPrevious: e.target.checked })}
      />
      <span>
        允许复核其他批次的相关旧证据
        <small>
          默认关闭。仅限同一处理端、同一账号和相同用途，且原授权仍有效的证据。
        </small>
      </span>
    </label>
  );
}

function Models({ plan, providers, change }) {
  const models = providers.find((row) => row.agent === plan.agent).models;
  return (
    <div className="range-panel">
      {["extract", "verify"].map((stage) => {
        const field = stage + "Model";
        const efforts = models.find((m) => m.model === plan[field])?.efforts;
        const [name, modelLabel, effortLabel] = modelLabels[stage];
        return (
          <div key={stage} className="lr-line">
            <strong>{name}</strong>
            <select
              aria-label={modelLabel}
              value={plan[field]}
              onChange={(e) => {
                const model = models.find((m) => m.model === e.target.value);
                change({
                  ...plan,
                  [field]: model.model,
                  effort: { ...plan.effort, [stage]: model.efforts?.[0] },
                });
              }}
            >
              {models.map((m) => (
                <option key={m.model}>{m.model}</option>
              ))}
            </select>
            {efforts?.length > 0 && (
              <select
                aria-label={effortLabel}
                value={plan.effort[stage]}
                onChange={(e) =>
                  change({
                    ...plan,
                    effort: { ...plan.effort, [stage]: e.target.value },
                  })
                }
              >
                {efforts.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            )}
          </div>
        );
      })}
      <PreviousEvidence plan={plan} change={change} />
    </div>
  );
}

export function LearningRange({ state, call, welcome, close, legacy }) {
  const [sources, pick] = useState([]);
  const [view, setView] = useState(null);
  const [kind, choose] = useState("");
  const [plan, select] = useState(null);
  const [providers, list] = useState(null);
  const [step, go] = useState(1);
  const [pending, busy] = useState(false);
  const [error, warn] = useState("");
  const [notice, say] = useState("");
  const [impact, ask] = useState(null);
  const top = useRef(null);
  const range = view?.ranges.find((r) => kind === r.rangeKind);
  const batches = state.historyBatches ?? [];
  const en = state.settings?.language === "en";
  const online = new Map(
    (state.learningBatches ?? []).map((v) => [v.batchId, v]),
  );
  async function run(fn) {
    if (pending) return;
    busy(true);
    warn("");
    say("");
    try {
      await fn();
    } catch (e) {
      warn(e.message || "操作未完成，请重新统计");
    } finally {
      busy(false);
    }
  }
  const history = (data) => call("historyRange", data);
  async function preview(data, processorPlan, preferred = kind) {
    const relearn =
      data.relearn ??
      (data.snapshotId &&
        data.snapshotId === view?.snapshotId &&
        view.relearn === true) ??
      false;
    const next = await history({
      action: "preview",
      ...data,
      processorPlan,
      relearn,
    });
    next.relearn = relearn;
    setView(next);
    pick(next.sources);
    choose(
      next.ranges.some((r) => r.rangeKind === preferred)
        ? preferred
        : next.defaultRange,
    );
    select(processorPlan ?? null);
    return next;
  }
  function open(data) {
    return run(async () => {
      await preview(data, null, "");
      list(null);
      go(2);
      top.current?.scrollIntoView({ block: "nearest" });
    });
  }
  function configure(p) {
    return run(() => preview({ snapshotId: view.snapshotId }, p));
  }
  async function begin() {
    await history({
      action: "confirm",
      snapshotId: view.snapshotId,
      rangeKind: kind,
      selectionDigest: range.selectionDigest,
      processorPlan: plan,
      allowOnline: !!plan,
      relearn: view.relearn === true,
    });
    if (welcome) return close();
    say(plan ? "已开始后台学习" : "已开始本机整理，未开启在线分析");
    setView(null);
    pick([]);
    list(null);
    select(null);
    go(1);
  }
  const progressGroup = useId();
  return (
    <>
      {legacy && (
        <fieldset
          ref={top}
          disabled={pending}
          className="range-flow"
          aria-label="从会话历史学习"
        >
          <div className="range-steps">
            {steps.map((s, i) => (
              <span key={s} aria-current={i + 1 === step ? "step" : undefined}>
                {i + 1 < step ? <Check size={14} /> : "0" + (i + 1)}　{s}
              </span>
            ))}
          </div>
          {step === 1 && (
            <>
              <h1>让 PAtrick 从你做过的工作开始</h1>
              <p>
                从过去的对话里记住你的偏好，学会你如何取舍。你可以在分身里查看原话、修改或撤回。
              </p>
              <LearningPrivacy history />
              <div className="range-grid">
                {agents.map((a) => (
                  <label className="range-option" key={a}>
                    <AgentIcon agent={a} size={30} decorative />
                    <span>
                      <strong>{a}</strong>
                      <small>本机 · 当前与归档会话</small>
                      <small>
                        {state.quota?.[a]
                          ? state.quota[a].available
                            ? "可用"
                            : "请检查登录和版本"
                          : "统计时核验来源"}
                        {state.quota?.[a]?.account
                          ? " · 账号 " +
                            state.quota[a].account.slice(0, 6) +
                            "…"
                          : ""}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      checked={sources.includes(a)}
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [...sources, a]
                            : sources.filter((s) => s !== a),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              {welcome && (
                <small>
                  授权智能体后，新工作默认允许用公开关键词联网调研，并按生效的判断标准自动代答。可在「设置
                  → 编排」关闭。
                </small>
              )}
              <div className="range-note">
                只统计会话信息，不读正文。开始整理后，名单保存在本机，方便扩大范围，可随时清除。
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <h1>先从多少个会话开始？</h1>
              <div className="lr-line">
                <div className="range-inline">{icons(sources)}</div>
                <button onClick={() => open({ sources })}>
                  <RefreshCw size={14} /> 刷新到最新
                </button>
              </div>
              <p>
                {date(view.cutoff)} 前 · 合并去重后 {view.total}{" "}
                个会话，已含归档
              </p>
              {view.partial && (
                <div className="lr-warn">
                  只统计到可核对的会话。部分来源不可读，请检查账号、目录及客户端版本后重试。
                </div>
              )}
              {view.undated > 0 && (
                <p>{view.undated} 个会话没有可靠日期，只在全部范围中出现。</p>
              )}
              {view.ranges.map((r) => (
                <label className="range-option" key={r.rangeKind}>
                  <input
                    name="range"
                    type="radio"
                    checked={kind === r.rangeKind}
                    onChange={() => choose(r.rangeKind)}
                  />
                  <span>
                    <strong>{rangeTitle(r)}</strong>
                    <small>
                      {sources.map((a) => a + " " + r.bySource[a]).join(" · ")}
                      　其中归档 {r.archived}
                    </small>
                  </span>
                  <small>{countLabel(r)}</small>
                </label>
              ))}
              {!range ? (
                <p>没有可核对的会话，请换来源或稍后重试。</p>
              ) : (
                <p>
                  尚无本机速度记录时，开始后先测算。前 5
                  个样本用于估算提取耗时。
                </p>
              )}
            </>
          )}
          {step === 3 && range && (
            <>
              <h1>谁来处理这些会话？</h1>
              <LearningPrivacy history />
              <div className="range-inline">
                {icons(sources)}　{range.count} 个会话 · 含归档 {range.archived}
              </div>
              <p>{countLabel(range)}</p>
              {(range.unavailable > 0 || view.relearn) && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!view.relearn}
                    onChange={(e) => {
                      const relearn = e.target.checked;
                      run(() =>
                        preview({ snapshotId: view.snapshotId, relearn }, plan),
                      );
                    }}
                  />{" "}
                  重新授权本次范围内已撤回的会话，从原始记录重新学习
                </label>
              )}
              <label className="range-option">
                <input
                  type="radio"
                  name="processor"
                  checked={!plan}
                  onChange={() => configure(null)}
                />
                <Laptop size={22} />
                <span>
                  <strong>仅本机整理</strong>
                  <small>读取正文，建立定位。暂不提取记忆和判断标准。</small>
                </span>
              </label>
              {providers === null ? (
                <button
                  onClick={() =>
                    run(async () => list(await call("learningProviders", {})))
                  }
                >
                  查看可用于在线分析的智能体
                </button>
              ) : providers.length === 0 ? (
                <p>
                  暂无支持隔离分析的账号。请检查登录和版本，或先在本机整理。
                </p>
              ) : (
                providers.map((row) => (
                  <label className="range-option" key={row.agent}>
                    <input
                      type="radio"
                      name="processor"
                      checked={plan?.agent === row.agent}
                      onChange={() =>
                        configure({ ...row.plan, allowPrevious: false })
                      }
                    />
                    <AgentIcon agent={row.agent} size={22} decorative />
                    <span>
                      <strong>
                        {row.agent} · {row.plan.accountRef.slice(0, 6)}…
                      </strong>
                      <small>在线提取和核对 · 使用此账号的额度</small>
                    </span>
                  </label>
                ))
              )}
              {plan && (
                <>
                  <Models {...{ plan, providers, change: configure }} />
                  <p>
                    允许 {plan.agent} 接收 {sources.join(" / ")}{" "}
                    所选会话的必要问答片段，可能包含私人或项目资料。会消耗额度，结果以
                    Markdown 保存在本机。本次不授权以后分享或读取新增历史。
                  </p>
                </>
              )}
            </>
          )}
          <div className="lr-line">
            <div className="range-inline">
              {step > 1 && (
                <button
                  onClick={() =>
                    run(async () => {
                      if (step === 3 && plan)
                        await preview({ snapshotId: view.snapshotId }, null);
                      go(step - 1);
                    })
                  }
                >
                  返回
                </button>
              )}
              {welcome && (
                <button onClick={close}>
                  {step === 1 ? "跳过，直接开工" : "稍后再说"}
                </button>
              )}
              {step === 1 && (
                <button className="range-link" onClick={legacy}>
                  导入文件与旧版来源
                </button>
              )}
            </div>
            <button
              className="lr-primary"
              disabled={step === 1 ? !sources.length : !range}
              onClick={() =>
                step === 1 ? open({ sources }) : step === 2 ? go(3) : run(begin)
              }
            >
              {pending
                ? "正在核对…"
                : step === 1
                  ? "允许统计会话"
                  : step === 2
                    ? "下一步"
                    : plan
                      ? "允许所选智能体分析并开始"
                      : "允许读取并在本机整理"}
              <ArrowRight size={16} />
            </button>
          </div>
        </fieldset>
      )}
      {!welcome && legacy && step === 1 && (
        <Ongoing {...{ state, call, run, pending }} />
      )}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <div role="alert" className="lr-warn">
          {error}
        </div>
      )}
      {!welcome &&
        (state.learningBatches ?? [])
          .filter((b) => b.liveWorkId)
          .map((stats) => {
            const work = state.works?.find((w) => w.id === stats.liveWorkId);
            const b = {
              ...stats,
              cutoff: stats.createdAt,
              selectedCount: stats.total,
              sources: work?.agent ? [work.agent] : [],
              learningTitle: work?.learningTitle,
            };
            return (
              <Batch
                key={stats.batchId}
                {...{
                  b,
                  stats,
                  en,
                  call,
                  run,
                  pending,
                  ask,
                  impact,
                  progressGroup,
                }}
                history={(d) => call("learningTask", d)}
              />
            );
          })}
      {!welcome &&
        batches.map((b) => (
          <Batch
            key={b.batchId}
            b={b}
            stats={online.get(b.batchId)}
            {...{
              en,
              history,
              call,
              run,
              pending,
              ask,
              impact,
              progressGroup,
              open: legacy && open,
            }}
          />
        ))}
    </>
  );
}

const labels = {
  queued: "排队中",
  running: "处理中",
  waiting: "等待恢复",
  pausing: "正在暂停",
  locate: "定位中",
  local: "未授权在线分析",
  foreground: "等待前台工作完成",
  paused: "已暂停",
  cancelled: "已取消",
  revoked: "已撤回",
  revoking: "正在撤回",
  partial: "部分未完成",
  located: "已完成本机整理 · 未授权在线分析",
  done: "已完成",
  completed: "已完成",
  pending: "待补",
  failed: "读取失败",
  extract: "提取中",
  verify: "核对中",
  quota: "等待额度",
  offline: "等待联网",
  unknown: "发送结果未知",
  grant: "需重新授权",
  changed: "来源已改变",
  busy: "等待前台工作完成",
  storage: "等待可用空间",
};
const blockers = {
  protocol: "学习规则已更新，请重新选择范围并授权",
  grant: "原授权已过期或失效，请在「设置 → 学习」重新选择范围并授权。",
  source: "来源变化或无法复核",
  missing: "证据不完整",
  binding: "模型或账号回执不符",
  format: "分析结果格式有误",
  otherPage: "同一会话的其他页尚未确认，本次请求未发送",
  unknown: "送达不明，不会自动重发。重发须在原任务中确认，不能换版重试。",
  legacyUnknown: "无法确认是否已送达。旧任务不会重发，已确认的结果仍可查看。",
  transient: "等待重试",
  unavailable: "处理端暂时不可用，请稍后重试",
  authWaiting: "等待重试",
  authTimeout: "登录核验未完成，请检查登录后重试",
  unsupported: "处理端不支持隔离分析",
  storage: "保存失败，请检查磁盘",
  oversize: "片段超出可核对范围",
  version: "条目版本变化",
  private: "仅在本机保留",
  withdrawn: "已撤回，需单独重新分析",
  edited: "手动修改待核对",
  blocked: "等待旧例授权",
  locator: "无法安全定位",
  failed: "分析未完成",
  gap: "来源存在缺口",
};
const timeoutLabels = {
  extract: {
    prepare: "提取准备超时，本次未交出输入。",
    reply: "提取时已交出输入，等待回答超时。",
  },
  verify: {
    prepare: "复核准备超时，本次未交出输入。",
    reply: "复核时已交出输入，等待回答超时。",
  },
};
function estimate(eta) {
  if (!eta || eta.state === "done") return "";
  if (eta.state === "waiting") return labels[eta.reason] ?? "计时已暂停";
  if (eta.state === "measuring") return "正在测算 · 样本充足后显示预计耗时";
  const minutes = (v) => Math.max(1, Math.ceil(v / 60000));
  return (
    (eta.state === "extract" ? "提取" : "总计") +
    "预计还需 " +
    minutes(eta.lowMs) +
    "–" +
    minutes(eta.highMs) +
    " 分钟"
  );
}
const caseReasons = {
  once: ["仅限本次", "若以后也适用，请说明长期要求和范围。"],
  scope: ["未能确认项目或范围", "请指明适用的项目或工作范围。"],
  typeDisagreement: [
    "复核分类不一致",
    "提取和复核对原话的分类不同。请说明这是项目现状、长期要求还是本次选择。",
  ],
  classificationMissing: [
    "复核未给出分类",
    "无法核实原话的类别。请在工作对话中说明这是事实还是要求。",
  ],
  witnessMismatch: [
    "原话无法逐字核实",
    "未能在同一句原话中逐字确认对象和陈述。请用完整的一句话说明要求。",
  ],
  targetExists: [
    "已有同主题条目",
    "这类提议只能新增，不能改写已有内容。请在「分身」中核对原条目。",
  ],
  targetUnavailable: [
    "无法确认能否新增条目",
    "请在「分身」中核对相关条目和手动修改。",
  ],
  contextUnclear: [
    "适用条件待核实",
    "请在同一条要求里说明适用对象、前提和例外。",
  ],
  previousProtocol: [
    "旧依据需重新核对",
    "请重新选择包含旧依据的会话。其他要求会继续学习。",
  ],
  notSupported: [
    "复核未确认",
    "复核未能从原话中确认这项判断。请补充适用条件和例外。",
  ],
  unavailable: ["原文暂不可核对"],
  unknownReason: ["未能核实原因"],
  awaitingProject: [
    "待关联项目",
    "在项目中保存相同工作目录后，PAtrick 只在本机核对归属。",
  ],
  author: ["未能确认本人表达", "请用自己的话重新说明决定。"],
  influence: ["受推荐影响", "还需你在没有推荐影响时做出的独立选择。"],
  privacy: ["涉及隐私", "仅在本机保留。可另行说明不含隐私的独立要求。"],
  fragment: ["上下文不完整", "还需完整的问题、选项和回答。"],
  ambiguous: ["选择或指向不明确", "请说明选择了哪个选项，以及适用条件。"],
  independence: [
    "缺少独立证据",
    "需在至少两项独立工作中做出一致选择，并有对应交付通过验收。",
  ],
  unverified: ["引用未核验", "需从有效来源核实本人原话及其上下文。"],
  conflict: ["与已有内容冲突", "请说明新决定是否替换旧要求，以及适用范围。"],
  unchanged: ["未写入新内容", "如有变化，请在工作对话中说明新的要求。"],
  review: ["复核未采纳", "请在工作对话中补充原话、适用条件和相关证据。"],
  limited: ["证据有限", "还需可比较的本人决定和对应的验收结果。"],
  protocol: ["学习规则已更新", "请重新选择范围并授权。"],
};
const inputLabels = {
  inputs: "本人输入",
  localOnly: "仅本机保留",
  unverified: "引用未核验的输入",
};
const proposalLabels = {
  proposals: "提议",
  caseOnly: "仅作案例",
  emerging: "形成中",
  active: "本批曾生效",
  unchanged: "未变化",
  pending: "待核实",
};

// An unverified quote can return the entire original input, including
// addresses the online processor only saw as aliases.
function hasAddress(text) {
  // A/B is a common pair of choices. Check a copy, never edit the quote.
  const value = text.replace(/\b[A-Z]\/[A-Z]\b/g, "");
  return /[@＠/\\]|\b[\w-]+\.[a-z]{2,}\b|(?:\d[ ().+-]*){7}/iu.test(value);
}

function Breakdown({ data, batchId, canRead, showProjectHint }) {
  const [page, show] = useState(null);
  const activeRead = useRef(null);
  const section = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();
  // Batch remounts this section when access or the batch revision changes.
  useLayoutEffect(() => {
    const root = section.current;
    return () => {
      activeRead.current = null;
      if (root.contains(document.activeElement))
        root.closest("details")?.querySelector("summary")?.focus();
    };
  }, []);
  const reasons = Object.entries(caseReasons).filter(
    ([code]) => data.reasons?.[code] > 0,
  );
  const close = () => {
    activeRead.current = null;
    show(null);
    trigger.current?.focus();
  };
  async function read(offset, previous = []) {
    // Keep only page positions. Never cache earlier originals for navigation.
    const request = { offset, previous, loading: true };
    activeRead.current = request;
    show(request);
    const fail = () => {
      if (activeRead.current === request) show({ offset, error: true });
    };
    try {
      // This read must not refresh the app snapshot or put IPC errors in its global notice.
      const result = await globalThis.patrick.learningTask({
        action: "cases",
        batchId,
        offset,
      });
      if (activeRead.current !== request) return;
      const { total, next, rows } = result;
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        (next !== null &&
          (!Number.isSafeInteger(next) || next <= offset || next >= total)) ||
        !Array.isArray(rows) ||
        rows.some(
          (row) =>
            typeof row?.reason !== "string" ||
            (!["unavailable", "privacy"].includes(row.reason) &&
              typeof row.text !== "string"),
        ) ||
        (rows.length && rows.every((row) => row.reason === "unavailable"))
      )
        return fail();
      // Older hosts may still include restricted rows. Keep their position
      // for paging, but never put their original text in component state.
      const cases = rows.map((row) => {
        if (row.reason === "unavailable" || row.reason === "unknownReason")
          return { reason: "unavailable" };
        if (row.trusted === false || row.reason === "author")
          return { reason: "author" };
        if (
          row.withheld ||
          ["privacy", "private"].includes(row.reason) ||
          (row.reason === "unverified" && hasAddress(row.text))
        )
          return { reason: "privacy" };
        return Object.hasOwn(caseReasons, row.reason)
          ? row
          : { reason: "unavailable" };
      });
      show({ offset, previous, total, next, rows: cases });
    } catch {
      fail();
    }
  }
  return (
    <div
      ref={section}
      className="range-breakdown"
      onKeyDown={(e) => {
        if (page && e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <small>
        已复核只统计本批处理完成且有复核回执的会话，未收录也计入。复用的会话不重复计数。
      </small>
      <small>
        本批曾生效按条目去重，包含仅供参考的条目，不能与会话数相加。仅供参考的条目不能代答。当前状态请在「分身」中查看。
      </small>
      <small>
        一条输入可能产生多条提议。输入和提议分别计数。
        {data.accepted != null && (
          <>
            {" "}
            已收录 {data.accepted} 条提议 · 未收录{" "}
            {data.caseOnly + data.unchanged} 条提议
          </>
        )}
      </small>
      {data.localOnly > 0 && data.untrusted != null && data.privacy != null && (
        <small className="range-inline">
          <span>作者未核实 {data.untrusted}</span>
          <span>隐私保留 {data.privacy}</span>
          {data.privacy > 0 && (
            <span>
              隐私保留包括拒绝学习、不能安全遮盖和可能误拦的输入。普通要求若漏学，可在「分身」手动添加判断标准并核对适用范围。
            </span>
          )}
        </small>
      )}
      {[inputLabels, proposalLabels].map((group) => (
        <dl key={Object.keys(group)[0]} className="range-metrics">
          {Object.entries(group).map(([field, label]) => (
            <div key={field}>
              <dt>
                {field === "caseOnly" && canRead ? (
                  <button
                    ref={trigger}
                    aria-expanded={!!page}
                    aria-controls={page ? panelId : undefined}
                    onClick={() => (page ? close() : read(0))}
                  >
                    {label}
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                ) : field === "inputs" && data.untrusted > 0 ? (
                  "用户输入"
                ) : (
                  label
                )}
              </dt>
              <dd>{data[field]}</dd>
            </div>
          ))}
        </dl>
      ))}
      {canRead && (
        <small>点击「仅作案例」可在本机查看案例和引用未核验的输入。</small>
      )}
      {page && (
        <div
          className="range-cases"
          key={page.offset}
          id={panelId}
          role="region"
          aria-label="案例原话"
        >
          <div className="lr-line">
            <strong>本人原话</strong>
            <button autoFocus onClick={close}>
              关闭案例
            </button>
          </div>
          {page.loading ? (
            <p role="status">正在本机核对原话…</p>
          ) : page.error ? (
            <p role="alert">无法读取案例，请检查来源和授权后重新打开。</p>
          ) : !page.rows.length ? (
            <p role="status">暂无可查看的案例。</p>
          ) : (
            <>
              <small role="status">
                {page.offset + 1}–{page.offset + page.rows.length} /{" "}
                {page.total}
              </small>
              {page.rows.map(({ text, reason, at, occurrence }, index) => {
                const [why, hint] = Object.hasOwn(caseReasons, reason)
                  ? caseReasons[reason]
                  : caseReasons.review;
                return (
                  <div key={index} className="range-case">
                    <div className="lr-line">
                      <b>{why}</b>
                      {reason !== "unavailable" && (
                        <small>{at ? date(at) : "时间未知"}</small>
                      )}
                    </div>
                    {text &&
                      Number.isSafeInteger(occurrence) &&
                      occurrence > 0 && (
                        <small>相同原话出现次序 {occurrence}</small>
                      )}
                    {text && <blockquote dir="auto">{text}</blockquote>}
                    {hint && <small>{hint}</small>}
                  </div>
                );
              })}
              <div className="range-inline">
                <button
                  disabled={!page.previous.length}
                  onClick={() =>
                    read(page.previous.at(-1), page.previous.slice(0, -1))
                  }
                >
                  上一页
                </button>
                <button
                  disabled={page.next === null}
                  onClick={() =>
                    read(page.next, [...page.previous, page.offset])
                  }
                >
                  下一页
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {!!reasons.length && (
        <div>
          <b>未生效原因</b>
          <dl className="range-reasons">
            {reasons.map(([code, [why]]) => (
              <div key={code}>
                <dt>{why}</dt>
                <dd>{data.reasons[code]}</dd>
              </div>
            ))}
          </dl>
          {showProjectHint && (
            <small>
              若原授权已过期，请在「设置 → 学习」重新选择范围并授权。
            </small>
          )}
        </div>
      )}
    </div>
  );
}

function NoProposal({ count, en }) {
  const verified = Number.isSafeInteger(count) && count >= 0;
  return (
    <p>
      <strong>
        {en ? "Analyzed inputs without proposals" : "已完成分析但无提议的输入"}{" "}
        {verified ? count : en ? "Unverified" : "未核实"}
      </strong>{" "}
      <small>
        {en
          ? "Only inputs with complete receipts count. This includes routine tasks and does not measure missed requirements. Add missing conditions in the current chat. To correct a rule, disable it in Twin → Decision criteria, then review, edit and preview it."
          : "只统计回执完整的输入。普通任务也在其中，这个数字不等于漏学数。发现遗漏，可在当前对话补充完整条件。已收录的标准有误，可在「分身 → 判断标准」先停用，再核对、编辑和预览。"}
      </small>
    </p>
  );
}

function Batch({
  b,
  stats,
  en,
  history,
  call,
  run,
  pending,
  ask,
  impact,
  open,
  progressGroup,
}) {
  const [expanded, expand] = useState(false);
  const { batchId, snapshotId, processorPlan: plan } = b;
  const breakdown = stats?.learningBreakdown ?? b.learningBreakdown;
  const p = stats && stats.total === b.selectedCount ? stats : b.progress;
  const task = (action, confirm = false, scope) =>
    call("learningTask", {
      batchId,
      action,
      confirm,
      ...(scope && { retryScope: scope }),
    });
  const control = (action) =>
    run(async () => {
      await history({ batchId, action, confirm: action === "revoke" });
      ask(null);
    });
  const state = ["revoking", "revoked", "paused", "cancelled"].includes(b.state)
    ? b.state
    : (stats?.state ?? b.state);
  // When idle, stage can name the next queued job.
  const activeStage = state === "running" ? stats?.stage : undefined;
  const stopped = [
    "revoking",
    "revoked",
    "cancelled",
    "located",
    "completed",
    "done",
  ].includes(state);
  const reason = stats?.reason || stats?.reasonCode || b.reason || b.reasonCode;
  const hasIssue = (code) =>
    [stats, b].some(
      (row) =>
        row?.reason === code ||
        row?.reasonCode === code ||
        row?.issues?.some((issue) => issue.reason === code),
    ) || breakdown?.reasons?.[code] > 0;
  const issues = stats?.issues ?? b.issues ?? [];
  const { retryScope, retryCount, unknownCount } = stats ?? {};
  const unknown =
    unknownCount > 0 ||
    hasIssue("unknown") ||
    issues.some((issue) => issue.deliveryUnknown);
  const timeouts = new Set(
    issues
      .map(({ stage, timeoutPhase }) => timeoutLabels[stage]?.[timeoutPhase])
      .filter(Boolean),
  );
  const grant = hasIssue("grant") || hasIssue("expired");
  const oldProtocol = hasIssue("protocol");
  const renew = grant || oldProtocol;
  const local = !plan;
  const revoked = [b.state, stats?.state].some(
    (s) => s === "revoked" || s === "revoking",
  );
  const canRetry =
    stats &&
    !renew &&
    !stopped &&
    !revoked &&
    state !== "paused" &&
    state !== "pausing";
  const authTimeout = hasIssue("authTimeout");
  const authIssues = issues.filter((issue) => issue.reason === "authTimeout");
  const hasPending = p.failed + p.pending > 0;
  const retryAuth =
    canRetry &&
    hasPending &&
    (authIssues.length
      ? authIssues.some((issue) => !issue.deliveryUnknown)
      : authTimeout);
  const retryOther =
    canRetry &&
    (retryCount != null
      ? retryCount > 0
      : hasPending &&
        (!authTimeout ||
          unknown ||
          issues.some(
            (issue) => !["authWaiting", "authTimeout"].includes(issue.reason),
          )));
  const agent = stats?.processorPlan?.agent ?? plan?.agent;
  const resend = unknownCount == null ? unknown : unknownCount > 0;
  // Pin the exact prompt. A changed scope, even A → B → A, needs a new click.
  const retry = useMemo(
    () =>
      retryOther
        ? { agent, retryScope, retryCount, unknownCount, resend }
        : null,
    [retryOther, agent, retryScope, retryCount, unknownCount, resend],
  );
  const sameBatch = impact?.batchId === batchId;
  const current = sameBatch && (!impact.retry || impact.retry === retry);
  const missingScope =
    retry?.resend && !(typeof retryScope === "string" && retryScope.trim());
  const notices = new Set();
  if (grant) notices.add("grant");
  else if (!unknown && renew) notices.add("protocol");
  else if (!unknown && reason) notices.add(reason);
  if (hasIssue("binding")) notices.add("binding");
  if (hasIssue("unavailable")) notices.add("unavailable");
  if (retryAuth) notices.add("authTimeout");
  if (unknown) notices.add(oldProtocol ? "legacyUnknown" : "unknown");
  const canRead =
    expanded &&
    !pending &&
    !current &&
    !revoked &&
    !grant &&
    ![b.state, stats?.state].includes("cancelled") &&
    (breakdown?.readableCases != null
      ? breakdown.readableCases > 0
      : breakdown?.caseOnly > 0 || breakdown?.unverified > 0);
  return (
    <fieldset className="range-flow range-batch" disabled={pending}>
      <div className="lr-line">
        <div className="range-inline">
          {icons(b.sources)}
          <b>
            {local ? "已定位" : "已处理"} {local ? p.located : p.processed} /{" "}
            {b.selectedCount} 个会话
          </b>
          <span>{p.pending} 个待补</span>
        </div>
        <strong>{labels[state] ?? "学习中"}</strong>
      </div>
      <small>
        截止 {date(b.cutoff)}　
        {local ? (
          <>
            仅本机整理
            {["located", "local"].includes(state) &&
              " 如需在线学习，请另行授权。"}
          </>
        ) : (
          <>
            <AgentIcon agent={plan.agent} decorative /> {plan.agent} ·{" "}
            {plan.extractModel ?? plan.extract?.model} →{" "}
            {plan.verifyModel ?? plan.verify?.model}
          </>
        )}
      </small>
      {b.liveWorkId && (
        <small>{b.learningTitle || "#" + b.liveWorkId.slice(0, 8)}</small>
      )}
      <progress
        max={b.selectedCount || 1}
        value={local ? p.located : p.processed}
        aria-label={local ? "已定位" : "已处理"}
      />
      <small>
        {!local && (
          <>
            已定位 {p.located} · 已提取 {p.analyzed} ·{" "}
            {stats?.verified == null || stats?.noVerification == null ? (
              "复核记录未核实"
            ) : (
              <>
                已复核 {stats.verified} · 无需复核 {stats.noVerification}
              </>
            )}{" "}
            ·{" "}
          </>
        )}
        失败 {p.failed}　跳过 {p.skipped}　
        {!renew &&
          !unknown &&
          !stopped &&
          state !== "paused" &&
          estimate(stats?.eta)}
      </small>
      {!local && stats?.verificationUnknown > 0 && (
        <small>
          复核记录不完整的会话 {stats.verificationUnknown}
          ，未计入「已复核」或「无需复核」。
        </small>
      )}
      {!local && !stopped && (state === "running" || timeouts.size > 0) && (
        <small>
          每次提取或复核最多准备 90 秒，含最多 60
          秒预检。授权有效并交出输入后，最多再等 90 秒回答。排队另计。
        </small>
      )}
      {!local && (revoked || state === "cancelled") && (
        <small>迟到的回答不会写入。已交出的内容可能已被处理。</small>
      )}
      {[...timeouts].map((text) => (
        <p key={text}>{text}</p>
      ))}
      {[...notices].map((code) => (
        <p key={code}>
          {Object.hasOwn(blockers, code)
            ? blockers[code]
            : Object.hasOwn(labels, code)
              ? labels[code]
              : "处理受阻，请检查来源和授权"}{" "}
          {!unknown &&
            !renew &&
            code === reason &&
            stats?.retryAt &&
            " · 可重试时间 " + date(stats.retryAt)}
        </p>
      ))}
      {(breakdown || stats?.input) && (
        <details
          name={progressGroup}
          onToggle={(e) => expand(e.currentTarget.open)}
        >
          <summary>
            <ChevronRight className="lr-chevron" size={16} aria-hidden="true" />
            <span>
              查看进程 · {labels[activeStage] ?? labels[state] ?? "等待调度"}
            </span>
          </summary>
          <NoProposal count={breakdown?.noProposal} en={en} />
          {breakdown && (
            <Breakdown
              key={[
                b.epoch,
                b.rev,
                stats?.rev,
                breakdown.readableCases,
                canRead,
              ].join("/")}
              data={breakdown}
              batchId={batchId}
              canRead={canRead}
              showProjectHint={
                !unknown &&
                !renew &&
                !revoked &&
                breakdown.reasons?.awaitingProject > 0
              }
            />
          )}
          {stats?.input &&
            (breakdown ? (
              <details className="range-events">
                <summary>事件与写入明细</summary>
                <EventCounts stats={stats} />
              </details>
            ) : (
              <EventCounts stats={stats} legacy />
            ))}
          {stats?.elapsedMs != null && (
            <small>
              后台分析 {stats.background ?? 0}/1 · 已用{" "}
              {Math.ceil(stats.elapsedMs / 1000)} 秒 · 更新于{" "}
              {date(stats.updatedAt)}
            </small>
          )}
        </details>
      )}
      {current ? (
        <div className="range-panel" role="alert">
          {impact.retry ? (
            <>
              {retry.retryCount != null ? (
                <b>
                  {retry.agent} · 本批待补任务 {retry.retryCount}
                  {retry.unknownCount > 0 &&
                    " · 其中送达不明 " + retry.unknownCount}
                </b>
              ) : (
                "重试本批待补的会话？"
              )}
              {retry.resend && (
                <p>确认后将重新发送送达不明的请求，可能重复消耗额度。</p>
              )}
              {missingScope && <p>待补范围未核实，暂不能重发。</p>}
            </>
          ) : (
            "将撤销本批许可并重新核对 " +
            impact.affected +
            " 条相关资料，保留原会话。已交出的内容可能已被处理。"
          )}
          <div className="range-inline">
            <button onClick={() => ask(null)}>返回</button>
            <button
              disabled={impact.retry && missingScope}
              onClick={() =>
                impact.retry
                  ? run(async () => {
                      ask(null);
                      if (!missingScope)
                        await task("retry", retry.resend, retry.retryScope);
                    })
                  : control("revoke")
              }
            >
              {impact.retry ? "确认重试" : "确认撤回"}
            </button>
          </div>
        </div>
      ) : (
        <div className="range-inline">
          {!stopped &&
            !renew &&
            (!unknown || stats) &&
            (["paused", "waiting", "partial"].includes(b.state) ? (
              <button onClick={() => control("resume")}>继续</button>
            ) : (
              <button onClick={() => control("pause")}>暂停</button>
            ))}
          {!stopped && (
            <button onClick={() => control("cancel")}>取消剩余</button>
          )}
          {retryAuth && (
            <button onClick={() => run(() => task("retryAuth"))}>
              重试登录异常页
            </button>
          )}
          {retry && (
            <button onClick={() => ask({ batchId, retry })}>重试待补</button>
          )}
          {retry && sameBatch && impact.retry && (
            <small role="status">待补范围已变，请重新核对。</small>
          )}
          {open && !revoked && (
            <button onClick={() => open({ snapshotId })}>查看或扩大范围</button>
          )}
          {!revoked && (
            <button
              onClick={() =>
                run(async () =>
                  ask({
                    batchId,
                    affected: stats ? (await task("impact")).affected : 0,
                  }),
                )
              }
            >
              撤回本批
            </button>
          )}
          {open && (
            <button
              className="range-link"
              onClick={() =>
                run(() => history({ action: "clear", snapshotId }))
              }
            >
              清除扩展名单
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}

function EventCounts({ stats, legacy }) {
  const { input, events, candidates } = stats;
  return (
    <>
      <p>
        {legacy ? "输入" : "原始事件"} {input.raw} · 别名 {input.aliases} ·
        唯一事件 {input.unique} · 未授权 {input.unauthorized} · 损坏{" "}
        {input.damaged}
        {legacy && (
          <>
            {" "}
            · 仅本机保留 {stats.localOnly ?? 0} · 仅作案例 {stats.caseOnly ?? 0}
          </>
        )}
      </p>
      {events && (
        <p>
          已审阅 {events.reviewed} · 待处理 {events.queued} · 待补{" "}
          {events.pending} · 失败 {events.failed}
        </p>
      )}
      {candidates && (
        <p>
          新增 {candidates.created} · 更新 {candidates.updated} · 合并{" "}
          {candidates.merged} · 冲突 {candidates.conflict} · 无变化{" "}
          {candidates.unchanged}
        </p>
      )}
    </>
  );
}

function Ongoing({ state, call, run, pending }) {
  const [providers, load] = useState(null);
  const [selected, pick] = useState("");
  const [plan, set] = useState(null);
  const [sources, change] = useState([]);
  const [preview, show] = useState(null);
  const studies = state.workStudies ?? [];
  const known = new Set(studies.map((s) => s.workId));
  const works = (state.works ?? []).filter(
    (w) =>
      !w.independent &&
      !w.holdout &&
      w.blindGroup == null &&
      !w.requiresApproval &&
      w.status !== "draft" &&
      !known.has(w.id),
  );
  const work = works.find((w) => w.id === selected);
  const follow = state.historyFollow;
  const control = (action) => run(() => call("historyFollow", { action }));
  return (
    <fieldset className="range-flow range-batch" disabled={pending}>
      <details>
        <summary>持续学习 · {studies.length} 项工作</summary>
        <p>
          每项工作单独授权。停止后不再添加任务，已加入的批次可在下方取消或撤回。
        </p>
        {studies.map((s) => (
          <div key={s.workId} className="lr-line">
            <span>
              {icons([s.agent])}
              {state.works.find((w) => w.id === s.workId)?.learningTitle?.slice(0, 36) || "#" + s.workId.slice(0,8)} ·
              至 {date(s.expiry)}
            </span>
            <button
              onClick={() =>
                run(() =>
                  call("workStudy", {
                    action: "stop",
                    workId: s.workId,
                    rev: s.rev,
                  }),
                )
              }
            >
              停止新增
            </button>
          </div>
        ))}
        {works.length > 0 && (
          <div className="range-panel">
            <select
              aria-label="选择要学习的工作"
              value={selected}
              onChange={(e) => {
                pick(e.target.value);
                set(null);
              }}
            >
              <option value="">选择要学习的工作</option>
              {works.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.learningTitle?.slice(0, 66) || "#" + w.id.slice(0, 8)}
                </option>
              ))}
            </select>
            {work &&
              (providers === null ? (
                <button
                  onClick={() =>
                    run(async () => load(await call("learningProviders", {})))
                  }
                >
                  检查处理端
                </button>
              ) : providers.length === 0 ? (
                <p>暂无可用的隔离分析模型</p>
              ) : (
                providers.map((row) => (
                  <label className="range-option" key={row.agent}>
                    <input
                      type="radio"
                      name="work-processor"
                      checked={plan?.agent === row.agent}
                      onChange={() =>
                        set({ ...row.plan, allowPrevious: false })
                      }
                    />
                    {icons([row.agent])} · {row.plan.accountRef.slice(0, 6)}…　
                    {row.plan.extractModel} → {row.plan.verifyModel}
                  </label>
                ))
              ))}
            {plan && work && (
              <>
                <p>
                  未来 24 小时内， {plan.agent}{" "}
                  将收到此工作已有及新增的对话和交付片段。使用所选账号额度，结果保存在本机。
                </p>
                <LearningPrivacy work />
                <PreviousEvidence plan={plan} change={set} />
                <button
                  className="lr-primary"
                  onClick={() =>
                    run(async () => {
                      await call("workStudy", {
                        action: "enroll",
                        workId: work.id,
                        rev: work.rev,
                        confirm: true,
                        processorPlan: plan,
                      });
                      pick("");
                      set(null);
                    })
                  }
                >
                  允许分析这项工作
                </button>
              </>
            )}
          </div>
        )}
      </details>
      {follow && (
        <details>
          <summary>
            新增外部历史 ·{" "}
            {{ active: "仅本机", paused: "已暂停", stopped: "已停止" }[
              follow.state
            ] ?? "未开启"}
          </summary>
          {["active", "paused"].includes(follow.state) ? (
            <>
              <div className="range-inline">{icons(follow.sources)}</div>
              <p>
                自 {date(follow.baselineAt)} · 已定位 {follow.located}{" "}
                个会话修订 · 新增 {follow.events} 条事件 · 跳过 {follow.skipped}
              </p>
              {follow.reason && <p>{follow.reason}</p>}
              <div className="range-inline">
                {follow.state === "active" ? (
                  <>
                    <button onClick={() => control("check")}>立即检查</button>
                    <button onClick={() => control("pause")}>暂停读取</button>
                  </>
                ) : (
                  <button onClick={() => control("resume")}>继续读取</button>
                )}
                <button onClick={() => control("stop")}>停止读取</button>
              </div>
            </>
          ) : (
            <>
              <p>
                每 5
                分钟仅在本机定位新增内容，不发送给在线模型。无法核对账号或起点时会跳过。
              </p>
              <div className="range-inline">
                {agents.map((a) => (
                  <label className="range-agent" key={a}>
                    <input
                      type="checkbox"
                      checked={sources.includes(a)}
                      onChange={(e) => {
                        show(null);
                        change(
                          e.target.checked
                            ? [...sources, a]
                            : sources.filter((v) => v !== a),
                        );
                      }}
                    />
                    {icons([a])}
                  </label>
                ))}
                <button
                  disabled={!sources.length}
                  onClick={() =>
                    run(async () =>
                      show(
                        await call("historyFollow", {
                          action: "preview",
                          sources,
                        }),
                      ),
                    )
                  }
                >
                  允许统计并预览起点
                </button>
              </div>
              {preview && (
                <>
                  <p>
                    {date(preview.baselineAt)} · 排除已有{" "}
                    {preview.baselineCount} 个会话 ·{" "}
                    {preview.accounts
                      .map((a) => a.source + " " + a.account)
                      .join(" · ")}
                  </p>
                  {preview.reason && <p>{preview.reason}</p>}
                  <button
                    disabled={!preview.canEnroll}
                    onClick={() =>
                      run(async () => {
                        await call("historyFollow", {
                          action: "enroll",
                          previewId: preview.previewId,
                          sources: preview.sources,
                          baselineAt: preview.baselineAt,
                          confirm: true,
                        });
                        show(null);
                      })
                    }
                  >
                    从此起点开始 · 仅本机
                  </button>
                </>
              )}
            </>
          )}
        </details>
      )}
    </fieldset>
  );
}
