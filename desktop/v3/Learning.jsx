import { useEffect, useState, useRef } from "react";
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
import { LearningPrivacy, LearningRange } from "./LearningRange.jsx";
import { StartupIcon } from "./Brand.jsx";
import { V34ExclusionGate } from "./V34Panel.jsx";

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
  renew: "需重新授权",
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
      : state.works
          ?.find((w) => w.id === s?.workId)
          ?.learningTitle?.slice(0, 36) || "独立工作";

function Consent({ run, pending, welcome, close, call, projects = [], en }) {
  const [states, set] = useState({});
  const tickets = useRef({});
  const [agent, choose] = useState("");
  const [context, setContext] = useState(false);
  const [allBatches, setAllBatches] = useState(false);
  const [localOwner, setLocalOwner] = useState(false);
  const [reuse, setReuse] = useState(false);
  const [target, targetProject] = useState(null);
  const ready = Object.entries(states).filter(([, r]) => r?.ready);
  const sources = ready.map(([name]) => name);
  const account = states.Codex;
  const codex = !!account?.ready;
  const agy = !!states.Antigravity?.library;
  const eligible = codex || (agy && localOwner);
  const online = eligible && !!agent;
  const checking = Object.values(states).some((s) => s?.checking);
  function selectAgent(value) {
    choose(value);
    setAllBatches(false);
    setReuse(false);
  }
  function resetOptions() {
    selectAgent("");
    setContext(false);
    targetProject(null);
  }
  async function toggle(s) {
    resetOptions();
    if (s === "Antigravity") setLocalOwner(false);
    const ticket = Symbol(s);
    tickets.current[s] = ticket;
    function put(value) {
      set((old) => ({ ...old, [s]: value }));
    }
    if (states[s]) return put(null);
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
      orphanProject: eligible ? target : null,
      localOwner: agy && localOwner,
      context: codex && context,
      agent: online ? agent : "",
      allowOnline: online,
      allBatches: online && allBatches,
      reuse: online && reuse,
    });
    if (result?.ids?.length) {
      tickets.current = {};
      set({});
      resetOptions();
      setLocalOwner(false);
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
        <LearningPrivacy />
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
        <label className="lr-choice">
          <input
            type="checkbox"
            checked={localOwner}
            disabled={pending || checking}
            onChange={(e) => {
              resetOptions();
              setLocalOwner(e.target.checked);
            }}
          />
          确认此电脑上所选本机索引中的用户发言来自我本人。共享设备请勿勾选。
        </label>
      )}
      {eligible && (
        <div className="lr-panel">
          {codex && (
            <label className="lr-choice">
              <input
                type="checkbox"
                checked={context}
                disabled={pending || checking}
                onChange={(e) => setContext(e.target.checked)}
                aria-labelledby="lr-context"
                aria-describedby="lr-context-note"
              />
              <span>
                <strong id="lr-context">
                  {en
                    ? "Recover adjacent questions locally"
                    : "在本机恢复相邻问题"}
                </strong>
                <small id="lr-context-note">
                  {en
                    ? "Codex only. Check the question and options immediately before your reply. They stay on this device and cannot grant permissions or trigger replies."
                    : "仅限 Codex。读取你回复前紧邻的问题和选项，核对当时的选择。原题和选项仅留在本机，不能据此授权或代答。"}
                </small>
              </span>
            </label>
          )}
          {projects.length > 0 && (
            <>
              <label className="lr-line">
                <strong>无目录的历史</strong>
                <select
                  aria-label="无目录历史的归属"
                  disabled={pending || checking}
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
              disabled={pending || checking}
              onChange={(e) => selectAgent(e.target.value)}
              aria-label="处理方"
            >
              <option value="">仅在本机整理</option>
              <option value="source">
                {en
                  ? "Use each source’s own agent online"
                  : "各自由原智能体在线归纳"}
              </option>
              {["Codex", "Antigravity"].map((s) => (
                <option key={s} value={s}>
                  允许 {s} 在线处理
                </option>
              ))}
            </select>
          </label>
          {online ? (
            <>
              <small>
                {en
                  ? "Only verified excerpts of your messages go to the selected service after privacy checks and masking. Each batch contains up to 6 excerpts and 8 KiB. Manual imports stay local."
                  : "本人片段经核实和隐私处理后，才会发给所选处理方，在线提取偏好和判断标准。每批最多 6 条、8 KiB，不含手动文件。"}
              </small>
              <label className="lr-choice">
                <input
                  type="checkbox"
                  checked={allBatches}
                  disabled={pending || checking}
                  onChange={(e) => setAllBatches(e.target.checked)}
                />
                <span>
                  {en
                    ? "Send all eligible excerpts in batches"
                    : "允许分批发送全部符合条件的本人片段"}
                  <small>
                    {en
                      ? "If unchecked, each source sends up to 24 excerpts per partition (current or archived), then pauses for your consent."
                      : "未勾选时，各来源的现有和归档会话分开计算，每个分区最多 24 条。超出后暂停，等待你同意继续。"}
                  </small>
                </span>
              </label>
              <label className="lr-choice">
                <input
                  type="checkbox"
                  checked={reuse}
                  disabled={pending || checking}
                  onChange={(e) => setReuse(e.target.checked)}
                />
                {en
                  ? "Allow this processor to reuse active entries from this batch in future tasks within their scope"
                  : "允许处理方在适用范围内的后续工作中引用本批生效条目"}
              </label>
            </>
          ) : (
            <small>
              {en
                ? "Processing stays local by default. Selecting an agent sends verified excerpts of your messages to that service."
                : "默认仅本机处理。选择智能体后，已核实的本人片段会发往所选在线服务。"}
            </small>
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

const risks = {
  approval: ["涉及审批", "Approval request"],
  survey: ["疑似问卷", "Possible survey"],
  suggested: ["含推荐意见", "Includes a suggestion"],
  unknown: ["结果未知", "Unknown outcome"],
};

function PairedCandidate({ c, j, en, view, inspect, act, disabled }) {
  const risk = risks[c.risk] ?? risks.unknown;
  const t = (zh, english) => (en ? english : zh);
  return (
    <section className="lr-candidate">
      <div className="lr-line">
        <strong>单次选择</strong>
        <span className="lr-risk">{risk[en ? 1 : 0]}</span>
      </div>
      <small>
        {clock(c.at)} ·{" "}
        {j.source === "PAtrick"
          ? types[j.type]
          : t("来源会话 ", "Source conversation ") + c.threadId?.slice(0, 12)}
      </small>
      <small>
        {en
          ? "For local review only. This choice cannot grant permission or become a decision rule."
          : "仅供本机核对。这次选择不能授予权限或转为判断标准。"}
      </small>
      <div className="lr-actions">
        <button
          disabled={disabled || j.status === "cancelled" || view?.loading}
          aria-expanded={!!view?.result}
          onClick={() => inspect(view?.result ? null : c)}
        >
          <LockKeyhole size={15} />
          {view?.loading
            ? t("正在核对…", "Checking…")
            : view?.result
              ? t("收起问答", "Hide Q&A")
              : t("在本机查看问答", "View Q&A locally")}
        </button>
        <button
          className="lr-link"
          disabled={disabled}
          onClick={() => act("exclude", { candidateId: c.id })}
        >
          排除这条
        </button>
      </div>
      {view?.error && (
        <p role="alert" className="lr-warn">
          {en
            ? "Unable to verify this Q&A. Check the source and authorization."
            : "暂时无法核实这组问答，请检查来源和授权。"}
        </p>
      )}
      {view?.result && (
        <dl className="lr-evidence">
          <dt>{en ? "Original question" : "原问题"}</dt>
          <dd>{view.result.question}</dd>
          <dt>{en ? "Your reply" : "本人回答"}</dt>
          <dd>{view.result.answer}</dd>
          <dt>{en ? "Selected option" : "所选选项"}</dt>
          <dd>{view.result.selected}</dd>
        </dl>
      )}
    </section>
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
                  独立工作 ·{" "}
                  {w.learningTitle?.slice(0, 30) || "#" + w.id.slice(0, 8)}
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
function useInspection(j, call, works) {
  const [view, setView] = useState(null);
  const workRev = () => j.workId && works?.find((w) => w.id === j.workId)?.rev;
  const current =
    view &&
    view.rev === j.rev &&
    view.workRev === workRev() &&
    view.status === j.status &&
    j.status !== "revoked" &&
    j.candidates.some(
      (c) =>
        c.id === view.id &&
        c.paired === true &&
        c.risk === view.risk &&
        c.expires === view.expires,
    );
  useEffect(() => {
    if (!view) return;
    if (!current) return setView(null);
    if (!view.expires || !view.result) return;
    const timer = setTimeout(
      () => setView((active) => (active === view ? null : active)),
      view.expires - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [view, current]);

  async function inspect(c) {
    if (!c) return setView(null);
    const request = {
      id: c.id,
      risk: c.risk,
      expires: c.expires,
      rev: j.rev,
      workRev: workRev(),
      status: j.status,
      loading: true,
    };
    setView(request);
    // A late reply must never reopen a closed, replaced or revoked selection.
    const finish = (data) =>
      setView((active) =>
        active === request ? { ...request, loading: false, ...data } : active,
      );
    try {
      const { question, answer, selected } = await call("history", {
        action: "inspect",
        id: j.id,
        rev: j.rev,
        candidateId: c.id,
      });
      if (
        (c.expires && c.expires <= Date.now()) ||
        ![question, answer, selected].every((s) => typeof s === "string")
      )
        return finish({ error: true });
      finish({ result: { question, answer, selected } });
    } catch {
      finish({ error: true });
    }
  }
  return [current ? view : null, inspect];
}

function Job({ j, state, call, run, pending }) {
  const [confirm, setConfirm] = useState(false);
  const [count, more] = useState(10);
  const [view, inspect] = useInspection(j, call, state.works);
  const act = (action, fields) => {
    inspect(null);
    return run({ action, id: j.id, rev: j.rev, ...fields });
  };
  const busy = inflight(j);
  const en = state.settings?.language === "en";
  const budgetPaused = j.status === "paused" && j.budgetPaused === true;
  const local = j.source === "PAtrick";
  const num = j.status === "revoked" ? 0 : j.candidates.length;
  return (
    <details
      className="lr-job"
      onToggle={(e) => {
        if (!e.currentTarget.open) inspect(null);
      }}
    >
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
          {budgetPaused
            ? en
              ? "Paused for consent"
              : "已暂停 · 等待授权"
            : (busy && stageName[j.stage]) || labels[j.status]}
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
        {j.status !== "revoked" &&
          (j.source === "Codex" || j.paired > 0 || j.ambiguous > 0) && (
            <small className="lr-counts">
              <span>
                {en ? "Paired" : "问答已配对"} {j.paired ?? 0}
              </span>
              <span>
                {en ? "Ambiguous" : "有歧义"} {j.ambiguous ?? 0}
              </span>
            </small>
          )}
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
                : j.agent
                  ? j.agent + (en ? " · Online synthesis" : " · 在线归纳")
                  : "仅在本机整理"}{" "}
          · 已收录 {j.accepted} · 已排除 {j.excluded}
        </small>
        {!!j.agent && j.status !== "revoked" && (
          <small className="lr-counts">
            <span>
              {en ? "Sent" : "已发送"} {j.sent ?? 0}
            </span>
            <span>
              {en ? "Returned" : "已返回"} {j.returned ?? 0}
            </span>
            <span>
              {en ? "Rejected" : "已拒绝"} {j.rejected ?? 0}
            </span>
            <span>
              {en ? "Selected online" : "在线选中"} {j.selected ?? 0}
            </span>
            <span>
              {en ? "Retries" : "重试"} {j.retries ?? 0}
            </span>
            <span>
              {en ? "Remaining" : "待归纳"} {j.remaining ?? 0}
            </span>
            {!!j.stale && <span>来源待复核 {j.stale}</span>}
            {!!j.deferred && !budgetPaused && <span>未送出 {j.deferred}</span>}
          </small>
        )}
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
        {budgetPaused ? (
          <p className="lr-warn">
            {en
              ? "This partition reached the 24-excerpt limit. Continuing will send all remaining eligible excerpts to "
              : "本分区已达到 24 条上限。继续将把本分区余下的全部合格原句分批发给 "}
            {j.agent}
            {en ? "." : "。"}
          </p>
        ) : j.status === "renew" ? (
          <p className="lr-warn">学习规则已更新，请重新选择范围并授权</p>
        ) : (
          j.reason && <p className="lr-warn">{j.reason}</p>
        )}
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
            {budgetPaused ? (
              <button disabled={pending} onClick={() => act("extend")}>
                {en
                  ? "Allow all remaining batches online"
                  : "同意在线处理余下所有批次"}
              </button>
            ) : (
              ["paused", "failed"].includes(j.status) && (
                <button disabled={pending} onClick={() => act("resume")}>
                  继续
                </button>
              )
            )}
            {(busy || ["paused", "failed"].includes(j.status)) && (
              <button disabled={pending} onClick={() => act("cancel")}>
                取消剩余读取
              </button>
            )}
            <button
              className="lr-link"
              disabled={pending}
              onClick={() => {
                inspect(null);
                setConfirm(!confirm);
              }}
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
          j.status !== "revoked" &&
          j.candidates
            .slice(0, count)
            .map((c) =>
              c.paired === true ? (
                <PairedCandidate
                  key={c.id}
                  {...{ c, j, en, inspect, act }}
                  view={view?.id === c.id ? view : null}
                  disabled={pending}
                />
              ) : (
                <Candidate
                  key={c.id + ":" + c.expires}
                  {...{ c, j, state, act }}
                  disabled={pending}
                />
              ),
            )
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
  const [advanced, toggle] = useState(false);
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
          {!advanced && (
            <LearningRange
              {...{ state, call, welcome, close }}
              legacy={mode !== "jobs" && (() => toggle(true))}
            />
          )}
          <V34ExclusionGate state={state} call={call} />
          {advanced && (
            <button onClick={() => toggle(false)}>返回会话范围</button>
          )}
          {advanced && mode !== "jobs" && (
            <Consent
              {...{ run, pending, welcome, close, call }}
              projects={state.projects}
              en={state.settings?.language === "en"}
            />
          )}
          {!welcome &&
            (advanced || list.length > 0 || !state.historyBatches?.length) && (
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
                  <Job key={j.id} {...{ j, state, call, run, pending }} />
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
