import LiveReply from "./LiveReply.jsx";
import { conversation } from "./transcript.mjs";
import { useEffect, useState, useRef, useMemo } from "react";
import { createRoot } from "react-dom/client";
import {
  Plus,
  SquarePen,
  Folder,
  Settings2,
  Archive,
  Settings,
  ScanFace,
  BrainCircuit,
  Ellipsis,
  FolderPlus,
  X,
  PanelLeft,
  ChevronDown,
  Activity,
  MessageSquare,
  ArrowDown,
} from "lucide-react";
import "./ui.css";
import Brand from "./Brand.jsx";
import Composer from "./Composer.jsx";
import AgentIcon from "./AgentIcon.jsx";
import { draftQueue } from "./composer-state.mjs";
import { ChatMessage } from "./ChatMessage.jsx";
import { compareVersion } from "./agent-updates.mjs";
const api = window.patrick;
const initial = (id) => ({
  id: crypto.randomUUID(),
  projectId: id || null,
  roots: [],
  goal: "",
  messages: [],
  status: "draft",
});
const stages = {
  draft: "草稿",
  active: "进行中",
  waiting: "待你决定",
  paused: "已暂停",
  done: "已完成",
  stopped: "已停止",
  failed: "未达标",
};
const ended = (w) => ["done", "stopped", "failed"].includes(w.status);
import Learning from "./Learning.jsx";
import Twin from "./Twin.jsx";
import Feishu from "./Feishu.jsx";
function App() {
  const [state, set] = useState(),
    [page, go] = useState("chat"),
    [selected, choose] = useState(() => initial()),
    [editing, edit] = useState(),
    [err, notice] = useState(""),
    [archive, toggle] = useState(false),
    [side, show] = useState(false);
  const preferenceDraft = useRef();
  const replyDrafts = useRef(new Map());
  const [scope, showScope] = useState(false);
  const pageRef = useRef(page);
  pageRef.current = page;
  const refresh = async () => {
    const compact = pageRef.current !== "twin";
    const data = await api.snapshot({ compact });
    if (compact && pageRef.current === "twin") return;
    set((old) => (old && old.seq > data.seq ? old : data));
  };
  const call = async (method, data) => {
    notice("");
    try {
      const result = await api[method](data);
      await refresh();
      return result;
    } catch (e) {
      if (!["item", "history"].includes(method)) notice(e.message);
      throw e;
    }
  };
  useEffect(() => {
    if (page === "twin") void refresh();
  }, [page]);
  useEffect(() => {
    refresh();
    return api.subscribe(async (e) => {
      if (e?.flow) return;
      if (e?.focus) {
        choose({ id: e.focus });
        go("chat");
      }
      await refresh();
    });
  }, []);
  if (!state) return <main className="center">PAtrick</main>;
  if (state.preview)
    return (
      <main className="pane" aria-busy="true">
        <h2>最近的工作</h2>
        <p role="status">正在核对历史记录。完成后即可操作。</p>
        {state.preview.map((t) => (
          <p key={t.seq}>
            <small>{stages[t.status]}　</small>
            {t.goal}
          </p>
        ))}
      </main>
    );
  if (!state.settings.onboarded && !state.error)
    return (
      <div className="welcome">
        <Learning
          state={state}
          call={call}
          close={() => call("preferences", state.settings)}
        />
      </div>
    );
  const learning =
    state.learning ||
    state.learningActive ||
    state.historyBatches?.some(
      (b) => !b.processorPlan && b.state === "running",
    );
  const { projects, works } = state,
    w = works.find((o) => o.id === selected.id) || selected,
    project = projects.find((p) => p.id === w.projectId);
  function open(item) {
    notice("");
    choose(item);
    go("chat");
    show(false);
  }
  const list = (items) =>
    items
      .sort(
        (a, b) =>
          Number(b.status === "waiting") - Number(a.status === "waiting"),
      )
      .map((item) => (
        <button
          className={
            "work " + (item.id === w.id && page === "chat" ? "here" : "")
          }
          key={item.id}
          onClick={() => open(item)}
        >
          <span className={"dot " + item.status} />
          <span>
            {item.goal?.trim().split("\n")[0].slice(0, 28) || "新对话"}
            <small>
              {item.agent && (
                <AgentIcon agent={item.agent} size={14} decorative />
              )}{" "}
              {item.agent}　
              {item.native && item.phase === "chat" && item.status === "waiting"
                ? "本轮已结束"
                : item.request?.kind === "permission"
                  ? "等待授权"
                  : item.status === "paused" && item.warning
                    ? item.warning
                    : stages[item.status]}
            </small>
          </span>
        </button>
      ));
  return (
    <div className={"shell " + (side ? "opened" : "")}>
      <aside data-platform={state.caps.platform}>
        <Brand work={page === "chat" ? w : undefined} />
        <div className="line">
          <strong>项目</strong>
          <i />
          <button
            title="新建项目"
            onClick={() =>
              edit({
                name: "",
                roots: [],
                description: "",
                nonce: crypto.randomUUID(),
              })
            }
          >
            <Plus />
          </button>
          <button title="无项目对话" onClick={() => open(initial())}>
            <SquarePen />
          </button>
        </div>
        <nav>
          {[...projects, { id: null, name: "无项目" }].map((p) => (
            <section key={p.id || "solo"}>
              <div className="line">
                <Folder />
                {p.name}
                <i />
                {p.id && (
                  <>
                    <button title={"设置 " + p.name} onClick={() => edit(p)}>
                      <Settings2 />
                    </button>
                    <button
                      title={"在 " + p.name + " 新建工作"}
                      onClick={() => open(initial(p.id))}
                    >
                      <Plus />
                    </button>
                  </>
                )}
              </div>
              {list(works.filter((x) => x.projectId === p.id && !ended(x)))}
            </section>
          ))}
          <button
            className="line archive-toggle"
            aria-expanded={archive}
            onClick={() => toggle(!archive)}
          >
            <Archive />
            已完成工作　{works.filter((x) => x.status === "done").length}
            <ChevronDown />
          </button>
          {archive && list(works.filter((x) => x.status === "done"))}
          {works.some((x) => ended(x) && x.status !== "done") && (
            <details>
              <summary>其他已结束工作</summary>
              {list(works.filter((x) => ended(x) && x.status !== "done"))}
            </details>
          )}
        </nav>
        <div className="line bottom">
          <button
            onClick={() => {
              go("twin");
              show(false);
            }}
          >
            <ScanFace />
            分身
          </button>
          <i />
          <button
            onClick={() => {
              go("settings");
              show(false);
            }}
          >
            <Settings />
            设置
          </button>
        </div>
      </aside>
      <main>
        <header className={page === "chat" ? "chat-header" : undefined}>
          <button
            className="menu"
            aria-label="项目侧栏"
            onClick={() => show(!side)}
          >
            <PanelLeft />
          </button>
          <div>
            <strong
              role={page === "chat" ? "button" : undefined}
              tabIndex={page === "chat" ? 0 : undefined}
              onClick={() => page === "chat" && showScope(true)}
              onKeyDown={(e) => {
                if (page === "chat" && (e.key === "Enter" || e.key === " "))
                  showScope(true);
              }}
            >
              {page === "chat"
                ? w.agent
                  ? (project?.name || "无项目") + "　/　" + w.goal.slice(0, 30)
                  : project?.name || "无项目"
                : { settings: "设置", twin: "分身", jobs: "学习任务" }[page]}
            </strong>
            <small className="header-session">
              {page === "chat" && w.agent && (
                <AgentIcon agent={w.agent} size={14} decorative />
              )}
              {page === "chat"
                ? w.agent
                  ? "当前 " + w.agent + " · " + (w.model || "模型未确认")
                  : "新对话 · 发送前不读取工作文件"
                : "PAtrick　/　你的本地 AI 分身"}
            </small>
          </div>
          <i />
          {state.v34?.highRiskFlagEnabled && (
            <small className="v34-warn-badge" role="status">
              高危权限已解锁
            </small>
          )}
          <button
            title="学习任务"
            className={learning ? "learn" : ""}
            onClick={() => go(page === "jobs" ? "chat" : "jobs")}
          >
            <BrainCircuit />
            {learning && "PAtrick学习中"}
          </button>
        </header>
        {state.error && <div role="alert">{state.error}</div>}
        {page === "chat" ? (
          <Chat
            key={w.id + (w.reconciledRevision || "")}
            {...{ state, w, project, call, go, notice, replyDrafts, err }}
          />
        ) : (
          <Utilities {...{ state, call, page, go, project, preferenceDraft }} />
        )}
      </main>
      {scope && (
        <div className="shade">
          <section className="card" role="dialog" aria-label="本次工作范围">
            <h2>本次工作范围</h2>
            <p>{w.goal}</p>
            <p>{w.reason}</p>
            {w.steps?.map((step, i) => (
              <p key={i}>
                {i + 1} · {step.agent} · {step.model || "默认模型"}　{step.task}
              </p>
            ))}
            {!(w.roots || project?.roots)?.length && <p>没有授权工作目录</p>}
            {(w.roots || project?.roots)?.map((r) => (
              <p key={r}>
                {w.targets?.includes(r)
                  ? "允许修改副本"
                  : w.copy
                    ? "只读"
                    : "尚未确认"}
                　{r}
              </p>
            ))}
            {w.copy && <p>{w.copy.cwd}</p>}
            <button onClick={() => showScope(false)}>关闭</button>
          </section>
        </div>
      )}
      {editing && (
        <div className="shade">
          <form
            className="card"
            onSubmit={async (e) => {
              e.preventDefault();
              const pr = await call("project", editing);
              if (!editing.id) open(initial(pr.id));
              edit(null);
            }}
          >
            <h2>{editing.id ? "项目设置" : "新建项目"}</h2>
            <label>
              项目名称
              <input
                autoFocus
                value={editing.name}
                required
                onChange={(e) => edit({ ...editing, name: e.target.value })}
              />
            </label>
            <Directories
              scope={"project:" + (editing.id || editing.nonce)}
              paths={editing.roots}
              change={(roots) => edit({ ...editing, roots })}
              call={call}
            />
            <label>
              描述
              <textarea
                value={editing.description}
                onChange={(e) =>
                  edit({ ...editing, description: e.target.value })
                }
              />
            </label>
            <div className="line">
              <button type="button" onClick={() => edit(null)}>
                取消
              </button>
              <i />
              <button className="prime">保存项目</button>
            </div>
          </form>
        </div>
      )}
      {err && (page !== "chat" || ended(w) || editing) && (
        <button className="toast" onClick={() => notice("")}>
          {err}
          <X />
        </button>
      )}
    </div>
  );
}
function Directories({ scope, paths, change, call, compact = false }) {
  return (
    <div className={compact ? "dock-directories" : undefined}>
      <button
        type="button"
        title="添加目录"
        aria-label="添加目录"
        onClick={async () =>
          change([...new Set([...paths, ...(await call("pick", { scope }))])])
        }
      >
        <FolderPlus />
        {!compact && "添加目录"}
      </button>
      {paths.map((p) => (
        <div className="line" key={p}>
          {p}
          <i />
          <button
            type="button"
            onClick={() => change(paths.filter((x) => x !== p))}
          >
            <X />
          </button>
        </div>
      ))}
    </div>
  );
}
function Version({ agent, result, installed, reason }) {
  const status = compareVersion(installed, result);
  const label = {
    current: "已是最新",
    newer: "有新版本",
    unverified: "本机版本高于渠道版本",
    checking: "正在检查版本…",
    unknown: /未找到|安装路径/.test(reason ?? "") ? "未安装" : "未识别本机版本",
    unsupported: "此渠道暂未公布版本",
    offline: "暂时无法检查",
  }[status];
  const [fail, error] = useState(false);
  return (
    <div className="channel-info">
      <span role="status">
        {label}
        {result?.latest && (
          <>
            {" "}
            · {result.latest} · {new Date(result.at).toLocaleString()}
          </>
        )}
      </span>
      {status === "newer" && <small>新版本的兼容性尚未验证</small>}
      <button
        onClick={() => api.releaseNotes({ agent }).catch(() => error(true))}
      >
        查看更新说明
      </button>
      {fail && <small>暂时无法打开官方说明</small>}
    </div>
  );
}
function Utilities({ state, call, page, go, project, preferenceDraft }) {
  const [tab, set] = useState("偏好"),
    [s, edit] = useState(() =>
      preferenceDraft.current?.rev === state.settings.rev
        ? preferenceDraft.current
        : state.settings,
    ),
    [saved, save] = useState(false);
  const [versions, showVersions] = useState({});
  useEffect(() => {
    if (page !== "settings" || tab !== "智能体") return;
    let current = true;
    void api.probe().catch(() => {});
    for (const agent of ["Codex", "Antigravity"]) {
      void api
        .probe({ check: agent })
        .catch(() => ({ status: "offline" }))
        .then((result) => {
          if (current) showVersions((old) => ({ ...old, [agent]: result }));
        });
    }
    return () => {
      current = false;
    };
  }, [page, tab]);
  const exit = () => go("chat");
  const update = (data) => {
    save(false);
    preferenceDraft.current = { ...s, ...data };
    edit(preferenceDraft.current);
  };
  return (
    <div className="pane">
      {page === "twin" && !state.items && <p>正在校验本地原稿…</p>}
      {page === "twin" && state.items && (
        <Twin state={state} call={call} projectId={project?.id} close={exit} />
      )}
      {page === "jobs" && (
        <Learning mode="jobs" state={state} call={call} close={exit} />
      )}
      <button onClick={exit}>← 返回对话</button>
      {page === "settings" && (
        <>
          <div className="tabs">
            {["偏好", "编排", "智能体", "聊天", "学习"].map((t) => (
              <button
                key={t}
                onClick={() => set(t)}
                className={tab === t ? "selected" : ""}
              >
                {t}
              </button>
            ))}
          </div>
          {tab === "学习" && (
            <Learning mode="history" state={state} call={call} close={exit} />
          )}
          {tab === "聊天" && (
            <>
              {!state.caps.secure && (
                <div className="card">
                  <p>
                    连接飞书需要系统凭据库。仅在你点击后请求访问，系统可能会提示解锁。
                  </p>
                  <button onClick={() => call("unlock")}>启用系统凭据库</button>
                </div>
              )}
              <Feishu state={state} call={call} />
            </>
          )}
          {tab === "偏好" && (
            <>
              <label>
                语言
                <select
                  value={s.language}
                  onChange={(e) => update({ language: e.target.value })}
                >
                  <option value="zh">简体中文</option>
                  <option value="en">English</option>
                </select>
              </label>
              <p>个人工作区　{state.dir}</p>
              <p>
                {state.budget?.usedBytes != null
                  ? (state.budget.usedBytes / 1048576).toFixed(1) +
                    " / " +
                    state.budget.limitBytes / 1048576 +
                    " MB"
                  : "正在核对资料大小"}
                　<button onClick={() => call("measure")}>重新统计</button>
              </p>
              {state.budget?.overLimit && (
                <p role="alert">
                  资料已超出限额。已暂停新建工作和导入，原有资料保留。
                </p>
              )}
              <button
                onClick={async () => {
                  if (await call("moveWorkspace", { rev: s.rev }))
                    globalThis.location.reload();
                }}
              >
                切换个人工作区
              </button>
              <p>
                {state.caps.secure
                  ? "系统凭据库可用"
                  : state.caps.checked
                    ? "凭据库受限"
                    : "系统凭据库尚未启用"}
              </p>
              {[
                ["memory", "记忆检索上限（字节，最多 2048）"],
                ["capacity", "最大占用空间（MB）"],
              ].map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    type="number"
                    value={s[key]}
                    onChange={(e) => update({ [key]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </>
          )}
          {tab === "编排" && (
            <>
              <p>
                编排偏好保存在本机，不会拼进你的消息。自动选择优先按可用额度安排。
              </p>
              <textarea
                aria-label="编排"
                rows={6}
                placeholder="调研用 Antigravity，实施优先 Codex，交回主办复核。"
                value={s.policy}
                onChange={(e) => update({ policy: e.target.value })}
              />
              <p>自动选择剩余比例最高的主办，并列或不可比时轮换。</p>
              <h3>判断与调研</h3>
              <label>
                标准代答
                <select
                  aria-label="标准代答"
                  value={s.judgmentMode}
                  onChange={(e) => update({ judgmentMode: e.target.value })}
                >
                  <option value="suggest">仅建议，由我确认</option>
                  <option value="blind">独立作答，积累评测样本</option>
                  <option value="auto">按生效标准自动代答</option>
                </select>
              </label>
              <p>
                提问或交付草稿时，当前 Agent
                会分批核对你允许它使用的全局及项目标准。单条超过 2048
                字节时单独发送完整条款，保留所有例外。所有工作都可按生效标准代答，无需评测或采纳。权限、写回和验收仍由你确认。
              </p>
              {s.judgmentMode === "blind" && (
                <p>
                  新工作不附记忆、标准或分工偏好，不展示预测，不联网调研，也不加入学习。本人首次独立作答并验收后才可计入评测。
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  aria-label="允许联网调研"
                  checked={s.onlineResearch === true}
                  onChange={(e) => update({ onlineResearch: e.target.checked })}
                />
                允许联网调研
              </label>
              <p>
                新工作遇到方案取舍时，获准的 Agent
                可用公开关键词搜索。关闭并保存后会停止正在进行的联网调研。
              </p>
              {(s.judgmentMode !== "auto" || !s.onlineResearch) && (
                <button
                  type="button"
                  onClick={() =>
                    update({ onlineResearch: true, judgmentMode: "auto" })
                  }
                >
                  恢复默认值（开启联网调研和自动代答）
                </button>
              )}
            </>
          )}
          {tab === "智能体" && (
            <>
              <p>
                允许所选 Agent
                在线处理工作要求与已核对的资料。历史学习单独授权。联网调研和标准代答可在「编排」中调整。
              </p>

              {["Codex", "Antigravity"].map((a) => {
                const q = state.quota[a];
                return (
                  <div className="card" key={a}>
                    <label>
                      <input
                        type="checkbox"
                        checked={s.agents.includes(a)}
                        onChange={(e) =>
                          update({
                            agents: e.target.checked
                              ? [...s.agents, a]
                              : s.agents.filter((x) => x !== a),
                          })
                        }
                      />
                      <AgentIcon agent={a} decorative /> 允许 {a}
                    </label>
                    <small>
                      {q
                        ? [
                            q.version,
                            q.available ? "可用" : "受限",
                            q.reason,
                            q.model,
                            new Date(q.at).toLocaleTimeString(),
                          ].join(" · ")
                        : "待检查"}
                    </small>
                    <Version
                      agent={a}
                      result={versions[a]}
                      installed={q?.version}
                      reason={q?.reason}
                    />
                    {q?.windows?.map(([m, v]) => (
                      <span key={m}>
                        {m / 60} 小时剩 {v}%　
                      </span>
                    ))}
                  </div>
                );
              })}
            </>
          )}
          {(!["聊天", "学习"].includes(tab) ||
            JSON.stringify(state.settings) !== JSON.stringify(s)) && (
            <button
              className="prime"
              onClick={async () => {
                edit(await call("preferences", s));
                preferenceDraft.current = undefined;
                save(true);
              }}
            >
              {saved ? "已保存" : "保存设置"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
function Chat({ w, project, call, go, state, notice, replyDrafts, err }) {
  const draftMode = w.status === "draft";
  const native = w.native === true;
  const en = state.settings.language === "en";
  // Snapshots clone messages, including when only another work changed.
  const earlier = useMemo(
    () =>
      w.previousTurns?.flatMap((t) =>
        conversation(t.messages ?? [], t.decisions),
      ) ?? [],
    [w.id, w.reconciledRevision],
  );
  const rows = useMemo(
    () => conversation(w.messages ?? [], w.decisions),
    [w.id, w.rev],
  );
  const [editor] = useState(() => {
    const existing = replyDrafts.current.get(w.id);
    if (existing && existing.reconciledRevision === w.reconciledRevision)
      return existing;
    const saves = draftQueue((data) => call("draft", data));
    const next = createChatEditor(w, call, saves);
    replyDrafts.current.set(w.id, next);
    return next;
  });
  const {
    text,
    paths,
    choice,
    busy,
    stopping,
    draftId,
    draftRev,
    pendingChoice,
    queueEdit,
  } = useEditor(editor, w);
  const [targets, pick] = useState([]);
  const [independentId, attest] = useState("");
  const [steerHeadPreview, setSteerHeadPreview] = useState(false);
  const [promptCollapsed, setPromptCollapsed] = useState(false);
  const [typingCustom, setTypingCustom] = useState(false);
  const requestId = w.request?.id;
  useEffect(() => {
    setPromptCollapsed(false);
    setTypingCustom(false);
  }, [requestId]);
  const { scroll, follow, away, latest, remember } = useReadingPosition(
    editor,
    draftMode,
  );
  const draft = (value, roots) => editor.draft(w, value, roots);
  const update = editor.choose;
  function failed(error) {
    notice(error.message);
    return false;
  }
  const act = (action, data) => editor.act(w, action, data).catch(failed);
  const interrupt = () => editor.interrupt(w).catch(failed);
  const send = (options) =>
    editor
      .send(w, !!w.independent && independentId === w.question?.id, options)
      .catch(failed);
  const delivery = useMemo(
    () =>
      native &&
      (w.pendingId
        ? rows.find((m) => m.id === w.pendingId)
        : rows.findLast(
            (m) => m.native && (m.by === "你" || m.by === "PAtrick"),
          )),
    [native, rows, w.pendingId],
  );
  const lastSettledIncoming = useMemo(
    () =>
      w.status !== "active"
        ? rows.findLast((m) => m.by !== "你" && !m.owner && m.by !== "PAtrick")
        : null,
    [rows, w.status],
  );
  const userTurns = useMemo(
    () => rows.filter((m) => m.by === "你" || m.owner),
    [rows],
  );
  const history = earlier.length > 0 && (
    <details className="turn-history">
      <summary>已中断的对话</summary>
      {earlier.map((m, i) => (
        <ChatMessage
          key={i}
          by={m.by}
          to={m.to}
          at={m.at}
          text={m.text}
          view={m}
          en={state.settings.language === "en"}
        />
      ))}
    </details>
  );
  return (
    <div className="chat">
      {draftMode ? (
        <div className="center scroll chat-empty">
          <div className="chat-empty-badge" aria-hidden="true">
            {w.agent ? <AgentIcon agent={w.agent} size={22} decorative /> : <MessageSquare />}
          </div>
          <h1>今天想完成什么？</h1>
          <small>
            {project?.name || "无项目"}　/　{(project?.roots || paths).length}{" "}
            个目录
          </small>
          {!state.settings.agents.length && (
            <button className="selected" onClick={() => go("settings")}>
              前往设置，选择允许的 Agent →
            </button>
          )}
          {history}
        </div>
      ) : (
        <div
          className="scroll chat-scroll"
          ref={scroll}
          onScroll={remember}
          onToggleCapture={(e) => {
            if (e.target.open) follow.current = false;
          }}
        >
          <div className="chat-column">
            {history}
            {w.fallback && w.reason && <p role="status">{w.reason}</p>}
            {rows.map((m) => (
              <ChatMessage
                key={m.id ?? w.id + "-" + m.index + "-" + m.at}
                delivery={m === delivery ? deliveryLabel(w, en) : undefined}
                by={m.by}
                to={m.to}
                at={m.at}
                text={m.text}
                view={m}
                isLastSettled={m === lastSettledIncoming}
                matchReason={
                  m === rows.at(-1) && w.question && w.advice?.mode === "ask"
                    ? w.advice.reason
                    : undefined
                }
                en={state.settings.language === "en"}
              />
            ))}
            {native && (
              <Tools tools={w.tools} active={w.status === "active"} en={en} />
            )}
            {(w.status === "active" ||
              (native && w.phase === "request" && w.status === "waiting")) && (
              <LiveReply
                key={w.id + "-" + (native ? w.generation : w.rev)}
                native={native}
                editor={editor}
                generation={w.generation}
                id={w.id}
                rev={w.rev}
                en={state.settings.language === "en"}
                initial={state.streaming?.[w.id]}
                scroll={scroll}
                follow={follow}
              />
            )}
            {native &&
              ["paused", "stopped"].includes(w.status) &&
              editor.partial?.generation === w.generation &&
              editor.partial?.row.text &&
              !rows.at(-1)?.incomplete && (
                <ChatMessage
                  by={editor.partial.row.agent}
                  to="PAtrick"
                  text={editor.partial.row.text}
                  native
                  incomplete
                  en={en}
                />
              )}
            {w.warning && <p role="alert">{w.warning}</p>}
            {!native && w.phase === "confirm" && (
              <div className="card">
                <h3>主办计划　·　确认前未读取文件</h3>
                <details>
                  <summary>查看分工</summary>
                  {w.steps.map((s, i) => (
                    <p key={i}>
                      {i + 1}　{s.agent} · {s.model || "默认模型"}　{s.task}
                    </p>
                  ))}
                </details>
                <p>工作副本内允许修改的目录</p>
                <small>
                  Codex 可按需读取副本。若由 Antigravity
                  执行，会随步骤发送副本中最多 32
                  份短文本（含只读目录）。仅允许改动勾选的目录，两端均可能在线处理。
                </small>
                {w.permission === "readOnly" && (
                  <small>只读，无法勾选修改目录</small>
                )}
                {w.roots.map((r) => (
                  <label key={r}>
                    <input
                      type="checkbox"
                      disabled={w.permission === "readOnly"}
                      checked={
                        w.permission !== "readOnly" && targets.includes(r)
                      }
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [...targets, r]
                            : targets.filter((x) => x !== r),
                        )
                      }
                    />
                    {r}
                  </label>
                ))}
                <small>确认后允许读取所列目录，写回原件需另行确认。</small>
                <button
                  onClick={async () => {
                    await call("confirm", {
                      id: w.id,
                      rev: w.rev,
                      reset: true,
                    });
                    pick([]);
                    draft(w.goal);
                  }}
                >
                  修改要求
                </button>
                <button
                  className="prime"
                  disabled={!w.steps.length}
                  onClick={() =>
                    call("confirm", {
                      id: w.id,
                      rev: w.rev,
                      targets: w.permission === "readOnly" ? [] : targets,
                    })
                  }
                >
                  确认并开始
                </button>
              </div>
            )}
            <WorkActions
              {...{ w, state, call, act }}
              busy={busy || stopping}
              supplement={text}
            />
            {native && ended(w) && <ChatTray {...{ w, act, en }} busy />}
          </div>
        </div>
      )}
      {!draftMode && userTurns.length >= 2 && (
        <MessageRail items={userTurns} scroll={scroll} follow={follow} en={en} />
      )}
      <div className="chat-latest-anchor">
        {away && !draftMode && (
          <button
            type="button"
            className="chat-latest"
            aria-label="回到底部"
            title="回到底部"
            onMouseDown={(e) => e.preventDefault()}
            onClick={latest}
          >
            <ArrowDown />
          </button>
        )}
      </div>
      {!ended(w) && (
        <div className="chat-dock">
          {native && (
            <ChatTray
              {...{ w, act, en, editor, queueEdit, call, notice }}
              busy={busy || stopping}
              attached={!!choice.attachments.length}
              steerHeadPreview={steerHeadPreview}
              promptCollapsed={promptCollapsed}
              setPromptCollapsed={setPromptCollapsed}
              typingCustom={typingCustom}
              setTypingCustom={setTypingCustom}
            />
          )}
          {err && (
            <button
              className="chat-error"
              onClick={() => notice("")}
              role="alert"
            >
              <span className="notice-text">{err}</span>
              <X className="notice-close" />
            </button>
          )}
          <Composer
            {...{
              w,
              state,
              call,
              notice,
              text,
              draft,
              editor,
              act,
              draftId,
              draftRev,
              pendingChoice,
              busy,
              send,
              interrupt,
              choice,
              update,
              stopping,
              promptCollapsed,
              typingCustom,
              setSteerHeadPreview,
            }}
            roots={draftMode ? (project?.roots ?? paths) : w.roots}
            independent={
              w.independent &&
              w.phase === "reply" &&
              w.question && (
                <label className="dock-independent">
                  <input
                    type="checkbox"
                    checked={independentId === w.question.id}
                    onChange={(e) =>
                      attest(e.target.checked ? w.question.id : "")
                    }
                  />
                  未参考建议，由我独立作答
                </label>
              )
            }
            directories={
              draftMode &&
              !project && (
                <Directories
                  compact
                  scope={"draft:" + w.id}
                  paths={paths}
                  call={call}
                  change={(r) => draft(editor.snapshot().text, r)}
                />
              )
            }
          />
        </div>
      )}
    </div>
  );
}

import { createChatEditor, unconfirmed } from "./composer-state.mjs";
import {
  ChatTray,
  MessageRail,
  NativeActions,
  Tools,
  deliveryLabel,
  useEditor,
  useReadingPosition,
} from "./ChatActivity.jsx";

function WorkActions({ w, call, state, supplement, act, busy }) {
  const q =
      w.native && w.question?.returnMode
        ? null
        : w.phase === "reply" || !w.native
          ? w.question
          : null,
    [show, set] = useState(false);
  function renderQuestion(q, done) {
    return (
      <article
        className="outgoing card decision-card"
        key={q.id}
        aria-label={q.title}
      >
        <h3>{q.fromResult ? q.title : "需要你决定"}</h3>
        {q.researching && !done && (
          <p role="status">正在比较三种方案，仍可直接回复。</p>
        )}
        {q.note && !q.research && <p>{q.note}</p>}
        {q.internet?.note && <p role="status">{q.internet.note}</p>}
        {(q.internet?.state === "searched" || q.research) && (
          <details className="research-details">
            <summary>调研依据与来源</summary>
            {q.research && q.note && <p>{q.note}</p>}
            {q.internet?.state === "searched" && (
              <section aria-label="互联网来源">
                <strong>
                  联网调研 · {q.internet.agent} ·{" "}
                  {new Date(q.internet.at).toLocaleString()}
                </strong>
                <p>检索词　{q.internet.queries.join(" · ")}</p>
                {q.internet.sources.map((s) => (
                  <p key={s.key}>
                    <b>
                      {s.key}　{s.title}
                    </b>
                    <br />
                    {s.url}
                    <br />
                    Agent 摘要　{s.excerpt}
                  </p>
                ))}
              </section>
            )}
            {q.research && (
              <div>
                <p>
                  {q.internet?.state === "searched"
                    ? "调研依据"
                    : "依据本次工作资料"}{" "}
                  · {new Date(q.research.checkedAt).toLocaleDateString()} ·{" "}
                  {q.research.axes.join(" / ")}
                </p>
                {q.research.candidates.map((row) => (
                  <p key={row.title}>
                    <b>{row.title}</b>　
                    {!row.feasible ? "未满足约束" : row.total + " / 30"} ·{" "}
                    {row.scores.join(" / ")}
                    <br />
                    依据　{row.source} · {row.quote}
                    <br />
                    风险　{row.counterevidence}　待验证　{row.unknown}
                  </p>
                ))}
              </div>
            )}
          </details>
        )}
        {q.fromResult && !q.review && (
          <p>交付草稿的格式与当前判断标准不一致。</p>
        )}
        {!done && w.advice?.text && (
          <div className="selected">
            <strong>PAtrick 建议 · {w.advice.topic}</strong>
            <p>{w.advice.reason}</p>
            <pre>{w.advice.text}</pre>
            <small>
              依据　{q.review.evidence} · 标准版本 {q.review.ref.version}
            </small>
            <button
              className="prime"
              disabled={busy}
              onClick={() => act("reply", { useAdvice: true })}
            >
              按标准回复
            </button>
          </div>
        )}
        <div className="choices">
          {q.options.map((o) => (
            <div key={o.id}>
              <strong>{o.title}</strong>
              {!done && w.advice?.optionId === o.id && (
                <p className="selected">
                  PAtrick 建议 · {w.advice.reason}　
                  {w.advice.refs.map((x) => x.id).join("、")}
                </p>
              )}
              <p>优点　{o.pros.join(" · ")}</p>
              <p>缺点　{o.cons.join(" · ")}</p>
              <details>
                <summary>将发送</summary>
                <p>{o.instruction}</p>
              </details>
              {!done && (
                <button
                  className="prime"
                  disabled={busy}
                  onClick={() => act("reply", { optionId: o.id })}
                >
                  选择{o.title}
                </button>
              )}
            </div>
          ))}
        </div>
        {!done && (
          <>
            <button
              onClick={() =>
                document.querySelector(".composer textarea")?.focus()
              }
            >
              自己回复
            </button>
            <button onClick={() => set(true)}>稍后决定</button>
          </>
        )}
      </article>
    );
  }
  return (
    <>
      <Receipt w={w} call={call} />
      {w.native === true && !ended(w) && (
        <NativeActions
          {...{ w, act, busy }}
          en={state.settings.language === "en"}
        />
      )}
      {q &&
        (q.options?.length > 0 || w.advice?.text || q.researching || q.note) &&
        (show ? (
          <button onClick={() => set(false)}>继续决定</button>
        ) : (
          renderQuestion(q, w.status !== "waiting" || unconfirmed(w))
        ))}
      {!ended(w) && w.native !== true && (
        <div className="line">
          {w.uncertain && w.status === "paused" && (
            <details>
              <summary>重新拟稿</summary>
              <p>
                请先核对原始记录及工作副本，确认没有外部动作。不会自动重发。
              </p>
              <button
                onClick={() =>
                  call("control", {
                    id: w.id,
                    rev: w.rev,
                    action: "redraft",
                    supplement,
                  })
                }
              >
                已核对，重新拟稿
              </button>
            </details>
          )}
          {w.status === "paused" && (
            <button
              disabled={w.uncertain}
              onClick={() => call("control", { id: w.id, action: "resume" })}
            >
              继续
            </button>
          )}
          <details className="work-options">
            <summary title="工作操作" aria-label="工作操作">
              <Ellipsis />
            </summary>
            {w.status !== "paused" && (
              <button
                onClick={() => call("control", { id: w.id, action: "pause" })}
              >
                暂停
              </button>
            )}
            <details>
              <summary>停止工作</summary>
              <p>已经执行的动作不会撤销。</p>
              <button
                onClick={() => call("control", { id: w.id, action: "stop" })}
              >
                确认停止
              </button>
            </details>
          </details>
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
function Receipt({ w, call }) {
  const [notes, edit] = useState("");
  if (!w.report || !["accept", "done"].includes(w.phase)) return null;
  const data = { id: w.id, rev: w.rev, digest: w.report.digest };
  return (
    <div className="card receipt">
      <b>{w.verdict?.passed ? "已验收 · 已归档" : "核对交付证据"}</b>
      {w.report.files.map((f) => (
        <p key={f.path}>
          {f.change}　{f.path}
          <small>
            {f.before} → {f.after}
          </small>
        </p>
      ))}
      <details>
        <summary>版本与工作副本</summary>
        <small>
          版本 {data.digest.slice(0, 18)}　{w.copy?.cwd}
        </small>
      </details>
      {w.status === "waiting" ? (
        <>
          <p>请对照上方原文与实际产物核验。验收后自动归档，写回另行确认。</p>
          {w.revisions >= 2 && (
            <button
              onClick={() => {
                if (window.confirm("确认不再修订并结束为未达标？"))
                  call("accept", {
                    ...data,
                    decision: "reject",
                    feedback: notes,
                  });
              }}
            >
              结束为未达标
            </button>
          )}
          <textarea
            placeholder="未通过的条件与修改要求"
            value={notes}
            onChange={(e) => edit(e.target.value)}
          />
          <button
            disabled={!notes.trim() || w.revisions >= 2}
            onClick={() =>
              call("accept", { ...data, decision: "revise", feedback: notes })
            }
          >
            要求修订
          </button>
          <button
            className="prime"
            onClick={() => call("accept", { ...data, decision: "approve" })}
          >
            确认验收
          </button>
        </>
      ) : w.writeback ? (
        <p>{w.writeback === "sent" ? "已写回原件" : "请先核对写回结果"}</p>
      ) : (
        w.report.files.length > 0 && (
          <button
            onClick={() => {
              if (window.confirm("将上述改动写回已确认的原目录？"))
                call("deliver", data);
            }}
          >
            授权写回
          </button>
        )
      )}
    </div>
  );
}
