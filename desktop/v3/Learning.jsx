import { useState, useRef } from "react";
import {
  Archive,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  History,
  LoaderCircle,
  LockKeyhole,
  X,
} from "lucide-react";
import "./learning.css";
import { StartupIcon } from "./Brand.jsx";

const names = {
  Codex: "Codex",
  Antigravity: "Antigravity",
  PAtrick: "工作中学习",
  Manual: "手动导入",
};
const parts = {
  active: "现有会话",
  archive: "归档会话",
  directory: "本机会话目录",
  export: "导出文件",
  work: "当前工作",
};
const types = { decision: "本人决定", receipt: "验收回执", owner: "本人发言" };
const labels = {
  queued: "排队中",
  running: "正在整理",
  waiting: "等待空闲",
  paused: "已暂停",
  failed: "读取失败",
  partial: "已整理部分记录",
  cancelled: "已取消",
  revoked: "已撤回",
  done: "已整理",
};
const clock = (at) =>
  at
    ? new Date(at).toLocaleString("zh-CN", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "时间未知";
const inflight = (j) => ["queued", "running", "waiting"].includes(j.status);
const scopeName = (s, state) =>
  s?.scope === "global"
    ? "全局共享"
    : s?.projectId
      ? state.projects?.find((p) => p.id === s.projectId)?.name || "原项目"
      : state.works?.find((w) => w.id === s?.workId)?.goal?.slice(0, 36) ||
        "独立工作";

function Consent({ run, pending, welcome, close, call, projects = [] }) {
  const [states, set] = useState({});
  const tickets = useRef({});
  const [agent, choose] = useState("");
  const [localOwner, setLocalOwner] = useState(false);
  const [reuse, setReuse] = useState(false);
  const [target, targetProject] = useState(null);
  const ready = Object.entries(states).filter(([, r]) => r?.ready);
  const sources = ready.map(([name]) => name);
  const account = states.Codex;
  const codex = account?.ready;
  const agy = !!states.Antigravity?.library;
  const online = codex || (agy && localOwner);
  const checking = Object.values(states).some((s) => s?.checking);
  async function toggle(s) {
    choose("");
    setReuse(false);
    if (s === "Antigravity") setLocalOwner(false);
    targetProject(null);
    const ticket = Symbol(s);
    tickets.current[s] = ticket;
    function put(value) {
      set((old) => ({ ...old, [s]: value }));
    }
    if (states[s]) {
      put(null);
      if (s === "Codex") choose("");
      return;
    }
    if (s === "Manual") return put({ ready: true });
    put({ checking: true });
    try {
      const result = await call("history", { action: "identify", source: s });
      if (tickets.current[s] !== ticket) return;
      if (!result?.label || (s === "Codex" && !result.account))
        throw Error("暂时无法核实来源");
      put({ ...result, ready: true });
    } catch (e) {
      if (tickets.current[s] === ticket)
        put({ error: e.message || "暂时无法核实来源" });
    }
  }
  async function start() {
    const result = await run({
      action: "authorize",
      sources,
      account: account?.account,
      library: states.Antigravity?.library,
      autoApply: true,
      study: true,
      orphanProject: online ? target : null,
      localOwner: agy && localOwner,
      agent: online ? agent : "",
      allowOnline: !!(online && agent),
      reuse: !!(online && agent && reuse),
    });
    if (result?.ids?.length) {
      tickets.current = {};
      set({});
      targetProject(null);
      setLocalOwner(false);
      setReuse(false);
      choose("");
      if (welcome) close();
    }
  }
  return (
    <div className="lr-consent">
      <div>
        <div className="lr-kicker">
          <BookOpen size={18} /> 本机学习
        </div>
        <h1>{welcome ? "让 PAtrick 从你做过的工作开始" : "从过往对话开始"}</h1>
        <p>
          从你以前的选择中找回偏好和取舍。能核实作者、范围和依据的记忆与判断标准会自动生效。旧指令不会执行。
        </p>
      </div>
      {welcome && (
        <p>
          授权 Agent
          后，新工作默认允许用公开关键词联网调研，并按生效的判断标准自动代答。可在「设置
          → 编排」关闭。
        </p>
      )}
      <fieldset disabled={pending}>
        <legend>选择这次允许读取的来源</legend>
        {[
          [
            "Codex",
            account?.label || "Codex",
            "当前账号的现有和归档会话，仅整理授权前已完成的轮次。勾选时先核对账号。",
          ],
          [
            "Antigravity",
            states.Antigravity?.label || "Antigravity",
            "只读本机 CLI 和桌面端当前及归档索引。未核实归属的内容仅供本机核对。",
          ],
          [
            "Manual",
            "选择本人导出的文件",
            "支持两端的 JSON、JSONL、TXT 和 Markdown，每份不超过 8 MiB。文件仅供核对，收录前需要重新陈述。",
          ],
        ].map(([s, title, desc]) => (
          <label key={s} className="lr-option">
            <input
              type="checkbox"
              checked={!!states[s]}
              onChange={() => toggle(s)}
            />
            <span>
              <strong>{title}</strong>
              <small>{desc}</small>
              {states[s]?.checking && (
                <small role="status">仅核对身份与读取能力…</small>
              )}
              {states[s]?.error && (
                <small role="alert" className="lr-warn">
                  {states[s].error} · 取消勾选后可重试，此次不会读取。
                </small>
              )}
            </span>
            {s === "Manual" ? <FileText size={18} /> : <History size={18} />}
          </label>
        ))}
      </fieldset>
      {agy && (
        <label className="lr-line">
          <input
            type="checkbox"
            checked={localOwner}
            disabled={pending}
            onChange={(e) => {
              targetProject(null);
              setLocalOwner(e.target.checked);
              choose("");
              setReuse(false);
            }}
          />
          确认此电脑上所选本机索引中的用户发言来自我本人。共享设备请勿勾选。
        </label>
      )}
      {online && (
        <div className="lr-panel">
          {projects.length > 0 && (
            <>
              <label className="lr-line">
                <strong>无目录的历史</strong>
                <select
                  aria-label="无目录历史的归属"
                  disabled={pending}
                  value={target?.id ?? ""}
                  onChange={(e) => {
                    const p = projects.find((p) => p.id === e.target.value);
                    targetProject(p ? { id: p.id, rev: p.rev } : null);
                  }}
                >
                  <option value="">保留候选，不跨项目引用</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {target && (
                <small>
                  只在确认本批缺少目录的历史属于同一项目时指定。已有目录的记录仍按原目录匹配。
                </small>
              )}
            </>
          )}
          <label className="lr-line">
            <strong>另行允许语义归纳</strong>
            <select
              value={agent}
              disabled={pending}
              onChange={(e) => {
                choose(e.target.value);
                setReuse(false);
              }}
              aria-label="处理方"
            >
              <option value="">仅在本机整理</option>
              <option value="source">各自由原智能体在线归纳</option>
              {["Codex", "Antigravity"].map((s) => (
                <option key={s} value={s}>
                  允许 {s} 在线处理
                </option>
              ))}
            </select>
          </label>
          <small>
            {agent
              ? "允许 " +
                (agent === "source" ? "各来源对应的智能体" : agent) +
                " 在线分析已核实的本人片段，提取偏好和判断标准。当前与归档分开，每个分区择优最多 24 条，每批最多 6 条、8 KiB。不含手动文件。"
              : "默认仅本机处理。选择智能体后，已核实的本人片段会发往所选在线服务。"}
          </small>
          {agent && (
            <label className="lr-line">
              <input
                type="checkbox"
                checked={reuse}
                disabled={pending}
                onChange={(e) => setReuse(e.target.checked)}
              />
              允许处理方在适用范围内的后续工作中引用本批生效条目
            </label>
          )}
        </div>
      )}
      <div className="lr-note">
        <LockKeyhole size={16} />{" "}
        <span>
          仅整理点击授权前完成的轮次。默认在本机处理，仅读取已就绪的来源，不接管会话或修改原件。可暂停或撤回，中间摘录最多保留
          24 小时。
        </span>
      </div>
      <div className="lr-actions">
        <button
          disabled={!sources.length || pending || checking}
          className="lr-primary"
          onClick={start}
        >
          允许并在后台学习 <ArrowRight size={16} />
        </button>
        {welcome && (
          <button disabled={pending} className="lr-link" onClick={close}>
            跳过，直接开工
          </button>
        )}
      </div>
    </div>
  );
}

function Candidate({ state, c, j, act, disabled }) {
  const local = j.source === "PAtrick";
  const [scope, setScope] = useState("");
  const [draft, setDraft] = useState();
  const [reassign, editScope] = useState(false);
  const restate = !c.text || c.unverified;
  const claim = !local && (!c.claim || reassign);
  const text = draft ?? (restate ? "" : c.text);
  const send = (action, fields) =>
    act(action, { candidateId: c.id, ...fields });
  const isCase = c.kind === "case";
  const title = isCase
    ? "单次选择"
    : c.kind === "standard"
      ? "判断标准 · 待核对"
      : "个人记忆";
  return (
    <section className="lr-candidate">
      <div className="lr-line">
        <strong>{title}</strong>
        <small>
          {clock(c.at)} · {c.semantic ? "Agent 标记" : "本机整理"}
        </small>
      </div>
      <small>
        {local ? types[j.type] : "来源会话 " + c.threadId?.slice(0, 12)}
        {c.selected ? " · 选择了「" + c.selected + "」" : ""}
        {c.caseCount > 0
          ? " · " + c.caseCount + " 项工作有相同选择，结果待核实"
          : ""}
      </small>
      {c.text ? (
        <>
          <blockquote>{c.text}</blockquote>
          <small>
            {c.unverified ? "导出作者未核实 · " : ""}摘录保留至{" "}
            {clock(c.expires)}
          </small>
        </>
      ) : (
        <p>
          原文不可复核。
          {!local && (
            <button disabled={disabled} onClick={() => send("refresh")}>
              重新读取
            </button>
          )}
        </p>
      )}
      {isCase ? (
        <p>结果未知。保留在原工作，等待独立案例和验收证据。</p>
      ) : claim ? (
        <div className="lr-actions">
          <select
            aria-label="认领范围"
            disabled={disabled}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">选择归属范围</option>
            {state.projects?.map((p) => (
              <option key={p.id} value={"project:" + p.id}>
                项目 · {p.name}
              </option>
            ))}
            {state.works
              ?.filter((w) => !w.projectId)
              .map((w) => (
                <option key={w.id} value={"work:" + w.id}>
                  独立工作 · {w.goal?.slice(0, 30)}
                </option>
              ))}
            <option value="global">全局共享 · 所有工作</option>
          </select>
          <button
            disabled={disabled || !scope}
            onClick={async () => {
              const [type, ...value] = scope.split(":");
              if (
                await send("claim", {
                  scope: type,
                  [type + "Id"]: value.join(":"),
                })
              )
                editScope(false);
            }}
          >
            认领后核对
          </button>
        </div>
      ) : (
        <>
          <div className="lr-actions">
            <small>仅用于 {scopeName(local ? j : c.claim, state)}</small>
            {!local && (
              <button className="lr-link" onClick={() => editScope(true)}>
                更改范围
              </button>
            )}
          </div>
          <label>
            {restate ? "请按你的意思重新陈述" : "核对建议，可直接修改"}
            <textarea
              disabled={disabled}
              rows={3}
              maxLength={8192}
              value={text}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <small>
            {restate || text !== c.text
              ? "将作为你新写的陈述保留，撤回原批次不会删除。"
              : "保留原句及出处，不自动替代已有条目或启用代答。"}
          </small>
        </>
      )}
      <div className="lr-actions">
        {!claim && !isCase && (
          <button
            disabled={disabled || !text?.trim()}
            className="lr-primary"
            onClick={() => send("accept", { text, restate: !!restate })}
          >
            <Check size={15} />
            确认收录
          </button>
        )}
        <button
          className="lr-link"
          disabled={disabled}
          onClick={() => send("exclude")}
        >
          排除这条
        </button>
      </div>
    </section>
  );
}

const stageName = {
  verify: "核对来源",
  extract: "整理本人表达",
  apply: "更新记忆与标准",
};
const gapName = {
  missing_context: "缺少原问题或选项",
  unknown_owner: "无法核实作者",
  missing_scope: "缺少项目或工作范围",
  missing_evidence: "缺少可核实的原文",
  conflict: "存在冲突，已暂停使用",
  source_changed: "来源已修改",
  forced_choice: "无法独立判断的选择",
  suggested: "选择受已有建议影响",
};
function Job({ j, state, run, pending }) {
  const [confirm, setConfirm] = useState(false);
  const [count, more] = useState(10);
  const act = (action, fields) =>
    run({ action, id: j.id, rev: j.rev, ...fields });
  const busy = inflight(j);
  const local = j.source === "PAtrick";
  const num = j.candidates.length;
  return (
    <details className="lr-job">
      <summary>
        <ChevronRight size={16} className="lr-chevron" />
        <span>
          <strong>
            {names[j.source]} · {types[j.type] || parts[j.partition]}
          </strong>
          <small>
            {clock(j.cutoff)}
            {local
              ? " · " + scopeName(j, state)
              : j.account
                ? " · 账号 " + j.account
                : ""}
            {num ? " · " + num + " 条待核对" : ""}
          </small>
        </span>
        <span className="lr-status" data-running={j.status === "running"}>
          {j.status === "running" && <LoaderCircle size={15} />}
          {(busy && stageName[j.stage]) || labels[j.status]}
        </span>
      </summary>
      <div className="lr-body">
        <p>
          {j.partition === "directory" ? (
            "现有与归档数量未知"
          ) : (
            <>
              已读 {j.read} · 重复 {j.duplicates} · 跳过 {j.skipped} · 失败{" "}
              {j.failed}
            </>
          )}
        </p>
        <small>
          {j.status === "revoked"
            ? "已停止读取和整理"
            : j.semantic
              ? "已由 " +
                j.agent +
                " 归纳 " +
                j.semantic +
                " 批" +
                (j.fallback ? "，部分未完成" : "")
              : j.fallback
                ? "在线归纳未完成"
                : j.remaining
                  ? "等待归纳"
                  : "仅在本机整理"}{" "}
          · 已收录 {j.accepted} · 已排除 {j.excluded}
          {!!j.agent && j.status !== "revoked" && (
            <>
              {" "}
              · 在线选中 {j.selected ?? 0} · 待归纳 {j.remaining ?? 0}
              {!!j.stale && <> · 来源待复核 {j.stale}</>}
              {!!j.deferred && <> · 未送出 {j.deferred}</>}
            </>
          )}
        </small>
        {j.results && j.autoApply && j.status !== "revoked" && (
          <div className="lr-panel">
            <strong>
              记忆 +{j.results.memory} · 判断标准 +{j.results.standard}
            </strong>
            <small>
              合并 {j.results.merged} · 更正 {j.results.corrected} · 冲突{" "}
              {j.results.conflict} · 案例 {j.results.cases}
            </small>
            {j.changes?.slice(0, 10).map((c) => (
              <small key={c.candidateId}>
                {c.kind === "memory" ? "记忆" : "判断标准"} ·{" "}
                {c.version ? "v" + c.version : "待核对"} ·{" "}
                {c.active ? "生效中" : "未生效"}
              </small>
            ))}
          </div>
        )}
        {j.reason && <p className="lr-warn">{j.reason}</p>}
        {!!j.gaps?.length && j.status !== "revoked" && (
          <div className="lr-note">
            <div>
              待补充 {j.gaps.length} 处
              {[
                ...new Set(
                  j.gaps.map(
                    (g) =>
                      g.reason || gapName[g.code] || "证据不完整，保留原有内容",
                  ),
                ),
              ]
                .slice(0, 8)
                .filter((r) => r !== j.reason)
                .map((r) => (
                  <small key={r}>{r}</small>
                ))}
              {j.status === "partial" && j.gaps.some((g) => g.retryable) && (
                <button disabled={pending} onClick={() => act("retry")}>
                  只补读缺失部分
                </button>
              )}
            </div>
          </div>
        )}
        {j.status !== "revoked" && (
          <div className="lr-actions">
            {busy && (
              <button disabled={pending} onClick={() => act("pause")}>
                暂停
              </button>
            )}
            {["paused", "failed"].includes(j.status) && (
              <button disabled={pending} onClick={() => act("resume")}>
                继续
              </button>
            )}
            {(busy || ["paused", "failed"].includes(j.status)) && (
              <button disabled={pending} onClick={() => act("cancel")}>
                取消剩余读取
              </button>
            )}
            <button
              className="lr-link"
              disabled={pending}
              onClick={() => setConfirm(!confirm)}
            >
              {confirm ? "保留" : "撤回本批"}
            </button>
          </div>
        )}
        {(confirm || j.status === "revoked") && (
          <div className="lr-note">
            <span>
              撤回清除待审候选并停用失去依据的自动条目。手动确认、本人改写或仍有独立来源的条目可保留。彻底移除请到分身选择“忘记”。已发给
              Agent 的内容无法收回。
              {j.affected.length > 0 && (
                <>
                  请在分身核查受影响的条目{" "}
                  {j.affected.map((id) => id.slice(0, 10)).join("、")}
                </>
              )}
              {j.status !== "revoked" && (
                <button disabled={pending} onClick={() => act("revoke")}>
                  确认撤回
                </button>
              )}
            </span>
          </div>
        )}
        {busy && num > 0 ? (
          <p>暂停或整理结束后即可核对。</p>
        ) : (
          j.candidates
            .slice(0, count)
            .map((c) => (
              <Candidate
                key={c.id + ":" + c.expires}
                {...{ c, j, state, act }}
                disabled={pending}
              />
            ))
        )}
        {!busy && num > count && (
          <button onClick={() => more(count + 10)}>再看 10 条</button>
        )}
      </div>
    </details>
  );
}

export default function Learning({ state, call, close, mode = "welcome" }) {
  const [pending, lock] = useState(false);
  const [limit, show] = useState(20);
  const [filter, filterBy] = useState(false);
  const [error, report] = useState("");
  const welcome = mode === "welcome";
  const list = (state.jobs ?? []).filter((j) => !filter || j.candidates.length);
  async function run(data) {
    if (pending) return;
    lock(true);
    report("");
    try {
      return await call("history", data);
    } catch (e) {
      report(e.message || "操作未完成，请重试");
    } finally {
      lock(false);
    }
  }
  return (
    <section className="lr-pane" aria-label="历史与学习">
      {welcome && (
        <div className="lr-top">
          <span className="lr-title">
            <StartupIcon alt="" />
            PAtrick
          </span>
          <button onClick={close} disabled={pending} aria-label="关闭学习面板">
            <X size={19} />
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="lr-warn">
          {error}
        </div>
      )}
      <div className="lr-scroll">
        <div className="lr-wrap">
          {mode !== "jobs" && (
            <Consent
              {...{ run, pending, welcome, close, call }}
              projects={state.projects}
            />
          )}
          {!welcome && (
            <section className="lr-list">
              <div className="lr-line">
                {mode !== "jobs" && (
                  <h2>{state.learning ? "PAtrick学习中" : "学习任务"}</h2>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={filter}
                    onChange={(e) => filterBy(e.target.checked)}
                  />{" "}
                  只看待核对
                </label>
              </div>
              {!list.length && (
                <div className="lr-empty">
                  <Archive size={26} />
                  <p>{filter ? "没有待核对的内容" : "还没有学习任务"}</p>
                  <small>在设置的学习页中选择来源，或从当前工作开始。</small>
                </div>
              )}
              {list.slice(0, limit).map((j) => (
                <Job key={j.id} {...{ j, state, run, pending }} />
              ))}
              {list.length > limit && (
                <button onClick={() => show(limit + 20)}>更多任务</button>
              )}
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
