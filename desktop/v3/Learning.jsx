import { useState } from "react";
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
  partial: "覆盖不完整",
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

function Consent({ run, pending, welcome, close }) {
  const [sources, set] = useState([]);
  const [account, identify] = useState(null);
  const [agent, choose] = useState("");
  const codex = sources.includes("Codex");
  async function toggle(s) {
    if (sources.includes(s)) {
      set(sources.filter((v) => v !== s));
      if (s === "Codex") {
        choose("");
        identify(null);
      }
    } else {
      if (s === "Codex") {
        const result = await run({ action: "identify" });
        if (!result?.account) return;
        identify(result);
      }
      set([...sources, s]);
    }
  }
  async function start() {
    const result = await run({
      action: "authorize",
      sources,
      account: account?.account,
      agent,
      allowOnline: !!agent,
    });
    if (result?.ids?.length) {
      set([]);
      choose("");
      identify(null);
      if (welcome) close();
    }
  }
  return (
    <div className="lr-consent">
      <div>
        <div className="lr-kicker">
          <BookOpen size={18} /> 本机学习
        </div>
        <h1>{welcome ? "让 PAtrick 从你做过的工作开始" : "从历史会话学习"}</h1>
        <p>
          找回以前的偏好和取舍。核对后再加入记忆或判断标准，旧指令不会执行。
        </p>
      </div>
      {welcome && (
        <p>
          授权 Agent
          后，新工作默认允许用公开关键词联网调研，并按生效的判断标准自动代答。可在「设置
          → 任务分配」关闭。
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
            "Antigravity",
            "只读此电脑上 CLI 和桌面端的现有及归档索引。可能包含多个账号，仅在本机整理用户发言，收录前请确认是你本人。",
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
              checked={sources.includes(s)}
              onChange={() => toggle(s)}
            />
            <span>
              <strong>{title}</strong>
              <small>{desc}</small>
            </span>
            {s === "Manual" ? <FileText size={18} /> : <History size={18} />}
          </label>
        ))}
      </fieldset>
      {codex && (
        <div className="lr-panel">
          <label className="lr-line">
            <strong>另行允许语义归纳</strong>
            <select
              value={agent}
              disabled={pending}
              onChange={(e) => choose(e.target.value)}
              aria-label="处理方"
            >
              <option value="">仅在本机整理</option>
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
                agent +
                " 当前登录账号在线提取 Codex 中本人的个人事实和偏好。每批最多 6 句、8 KiB，不含手动文件和工作消息。"
              : "默认仅提取明确表达。选择 Agent 后，必要的 Codex 本人片段可能发往在线服务。"}
          </small>
        </div>
      )}
      <div className="lr-note">
        <LockKeyhole size={16} />{" "}
        <span>
          只读一次，不接管会话或修改原件。可在学习任务中暂停或撤回。中间摘录最多保留
          24 小时。
        </span>
      </div>
      <div className="lr-actions">
        <button
          disabled={!sources.length || pending}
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
          {labels[j.status]}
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
                (j.fallback ? "，部分仅整理原话" : "")
              : "仅整理原话，未归纳"}{" "}
          · 已收录 {j.accepted} · 已排除 {j.excluded}
        </small>
        {j.reason && <p className="lr-warn">{j.reason}</p>}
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
              撤回会清理独有候选，保留本人改写和独立来源。已发给 Agent
              的内容无法收回。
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
      <div className="lr-top">
        <span className="lr-title">
          {welcome && <StartupIcon alt="" />}
          {welcome ? "PAtrick" : mode === "jobs" ? "学习任务" : "历史会话"}
        </span>
        <button
          onClick={close}
          disabled={pending}
          aria-label={welcome ? "跳过，直接开工" : "关闭学习面板"}
        >
          <X size={19} />
        </button>
      </div>
      {error && (
        <div role="alert" className="lr-warn">
          {error}
        </div>
      )}
      <div className="lr-scroll">
        <div className="lr-wrap">
          {mode !== "jobs" && <Consent {...{ run, pending, welcome, close }} />}
          {!welcome && (
            <section className="lr-list">
              <div className="lr-line">
                <h2>{state.learning ? "PAtrick学习中" : "学习任务"}</h2>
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
                  <small>在设置的历史会话中选择来源，或从当前工作开始。</small>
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
