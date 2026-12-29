import { useState, useRef } from "react";
import {
  ArrowRight,
  Check,
  LockKeyhole,
  Laptop,
  RefreshCw,
} from "lucide-react";
import { AgentIcon } from "./AgentIcon.jsx";
import "./learning-range.css";

const agents = ["Codex", "Antigravity"];
const date = (value) => new Date(value).toLocaleString();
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
  r.unavailable;
const icons = (sources) =>
  sources.map((a) => (
    <span className="range-agent" key={a}>
      <AgentIcon agent={a} decorative />
      {a}
    </span>
  ));

function Models({ plan, providers, change }) {
  const models = providers.find((row) => row.agent === plan.agent).models;
  return (
    <div className="range-panel">
      {["extract", "verify"].map((stage) => {
        const field = stage + "Model";
        const efforts = models.find((m) => m.model === plan[field])?.efforts;
        const name = stage === "extract" ? "提取" : "独立核对";
        return (
          <div key={stage} className="lr-line">
            <strong>{name}</strong>
            <select
              aria-label={name + "模型"}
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
                aria-label={name + "强度"}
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
      <label>
        <input
          type="checkbox"
          checked={!!plan.allowPrevious}
          onChange={(e) => change({ ...plan, allowPrevious: e.target.checked })}
        />{" "}
        同时核对先前已授权给此账号的相关片段
      </label>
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
  const stage = ["选择来源", "预览范围", "选择处理方式"];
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
            {stage.map((s, i) => (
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
                <LockKeyhole size={16} />{" "}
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
                      onChange={() => configure(row.plan)}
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
                    允许 {plan.agent} 接收{sources.join(" 与 ")}{" "}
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
            const work = state.works.find((w) => w.id === stats.liveWorkId);
            const b = {
              ...stats,
              cutoff: stats.createdAt,
              selectedCount: stats.total,
              sources: work?.agent ? [work.agent] : [],
              title: work?.goal ?? "本机工作",
            };
            return (
              <Batch
                key={stats.id}
                {...{ b, stats, call, run, pending, ask, impact }}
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
              history,
              call,
              run,
              pending,
              ask,
              impact,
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
  paused: "已暂停",
  cancelled: "已取消",
  revoked: "已撤回",
  revoking: "正在撤回",
  partial: "部分未完成",
  located: "已定位 · 待在线分析",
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
function Batch({ b, stats, history, call, run, pending, ask, impact, open }) {
  const { batchId, snapshotId, processorPlan: plan } = b;
  const p = stats && stats.total === b.selectedCount ? stats : b.progress;
  const task = (action, confirm = false) =>
    call("learningTask", { batchId, action, confirm });
  const control = (action) =>
    run(async () => {
      await history({ batchId, action, confirm: action === "revoke" });
      ask(null);
    });
  const state = ["revoked", "paused", "cancelled"].includes(b.state)
    ? b.state
    : (stats?.state ?? b.state);
  const stopped = [
    "revoked",
    "cancelled",
    "located",
    "completed",
    "done",
  ].includes(state);
  const current = impact?.batchId === batchId;
  const local = !plan;
  return (
    <fieldset className="range-flow range-batch" disabled={pending}>
      <div className="lr-line">
        <div className="range-inline">
          {icons(b.sources)} · {b.selectedCount} 个会话
        </div>
        <strong>{labels[state] ?? "学习中"}</strong>
      </div>
      <small>
        截止 {date(b.cutoff)}　
        {local ? (
          "仅本机整理"
        ) : (
          <>
            <AgentIcon agent={plan.agent} decorative /> {plan.agent} ·{" "}
            {plan.extractModel ?? plan.extract?.model} →{" "}
            {plan.verifyModel ?? plan.verify?.model}
          </>
        )}
      </small>
      {b.title && <small>{b.title.slice(0, 100)}</small>}
      <progress
        max={b.selectedCount || 1}
        value={local ? p.located : p.processed}
        aria-label={local ? "已定位" : "已处理"}
      />
      <div className="range-inline">
        <b>已定位 {p.located}</b>
        {!local && (
          <>
            {" "}
            · 已提取 {p.analyzed} · 已核对 {p.verified ?? p.checked} · 免核对{" "}
            {p.noVerification ?? p.noReview} · 已处理 {p.processed}
          </>
        )}
      </div>
      <small>
        待补 {p.pending}　失败 {p.failed}　跳过 {p.skipped}　
        {!stopped && state !== "paused" && estimate(stats?.eta)}
      </small>
      {stats?.reason && (
        <p>
          {stats.reasonText ||
            labels[stats.reason] ||
            "处理受阻，请检查来源和授权"}{" "}
          {stats.retryAt && " · " + date(stats.retryAt) + " 后重试"}
        </p>
      )}
      {stats?.input && (
        <details>
          <summary>
            查看进程 · {labels[stats.stage] ?? labels[state] ?? "等待调度"}
          </summary>
          <p>
            输入 {stats.input.raw} · 别名 {stats.input.aliases} · 唯一事件{" "}
            {stats.input.unique} · 未授权 {stats.input.unauthorized} · 损坏{" "}
            {stats.input.damaged}
          </p>
          <p>
            已审阅 {stats.events.reviewed} · 待处理 {stats.events.queued} · 待补{" "}
            {stats.events.pending} · 失败 {stats.events.failed}
          </p>
          <p>
            新增 {stats.candidates.created} · 更新 {stats.candidates.updated} ·
            合并 {stats.candidates.merged} · 冲突 {stats.candidates.conflict} ·
            无变化 {stats.candidates.unchanged}
          </p>
          <small>
            后台分析 {stats.background ?? 0}/1 · 已用{" "}
            {Math.ceil(stats.elapsedMs / 1000)} 秒 · 更新于{" "}
            {date(stats.updatedAt)}
          </small>
        </details>
      )}
      {current ? (
        <div className="range-panel" role="alert">
          {impact.retry
            ? "发送结果不明的请求也将重新发出，可能重复消耗额度。"
            : "将撤销本批许可并重新核对 " +
              impact.affected +
              " 条相关资料，保留原会话。已传给智能体的内容无法收回。"}
          <div className="range-inline">
            <button onClick={() => ask(null)}>返回</button>
            <button
              onClick={() =>
                impact.retry
                  ? run(async () => {
                      await task("retry", true);
                      ask(null);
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
            (["paused", "waiting", "partial"].includes(b.state) ? (
              <button onClick={() => control("resume")}>继续</button>
            ) : (
              <button onClick={() => control("pause")}>暂停</button>
            ))}
          {!stopped && (
            <button onClick={() => control("cancel")}>取消剩余</button>
          )}
          {stats &&
            p.failed + p.pending > 0 &&
            !["revoked", "cancelled", "paused"].includes(state) && (
              <button onClick={() => ask({ batchId, retry: true })}>
                重试待补
              </button>
            )}
          {open && state !== "revoked" && (
            <button onClick={() => open({ snapshotId })}>查看或扩大范围</button>
          )}
          {state !== "revoked" && (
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
              {state.works.find((w) => w.id === s.workId)?.goal?.slice(0, 36)} ·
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
                  {w.goal?.slice(0, 66) || "工作 " + w.id.slice(0, 8)}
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
                      onChange={() => set(row.plan)}
                    />
                    {icons([row.agent])} · {row.plan.accountRef.slice(0, 6)}…　
                    {row.plan.extractModel} → {row.plan.verifyModel}
                  </label>
                ))
              ))}
            {plan && work && (
              <>
                <p>
                  未来 24 小时内，{plan.agent}{" "}
                  将收到此工作已有及新增的对话和交付片段。使用所选账号额度，结果保存在本机。不会读取其他工作。
                </p>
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
