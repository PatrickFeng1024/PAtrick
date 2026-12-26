import { useEffect, useState, useRef } from "react";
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
  ArrowUp,
  FolderPlus,
  X,
  PanelLeft,
  ChevronDown,
  Activity,
} from "lucide-react";
import "./ui.css";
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
function App() {
  const [state, set] = useState(),
    [page, go] = useState("chat"),
    [selected, choose] = useState(() => initial()),
    [editing, edit] = useState(),
    [err, notice] = useState(""),
    [archive, toggle] = useState(false),
    [side, show] = useState(false);
  const refresh = async () => {
    const data = await api.snapshot();
    set((old) => (old && old.seq > data.seq ? old : data));
  };
  const call = async (method, data) => {
    try {
      const result = await api[method](data);
      await refresh();
      return result;
    } catch (e) {
      notice(e.message);
      throw e;
    }
  };
  useEffect(() => {
    refresh();
    return api.subscribe(async (e) => {
      if (e?.focus) {
        choose({ id: e.focus });
        go("chat");
      }
      await refresh();
    });
  }, []);
  if (!state) return <main className="center">PAtrick</main>;
  const { projects, works } = state,
    w = works.find((o) => o.id === selected.id) || selected,
    project = projects.find((p) => p.id === w.projectId);
  function open(item) {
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
            {item.goal?.slice(0, 28) || "新对话"}
            <small>
              {item.agent}　{stages[item.status]}
            </small>
          </span>
        </button>
      ));
  return (
    <div className={"shell " + (side ? "opened" : "")}>
      <aside>
        <strong className="brand">
          <b>P</b> PAtrick
        </strong>
        <div className="line">
          <strong>项目</strong>
          <i />
          <button
            title="新建项目"
            onClick={() => edit({ name: "", roots: [], description: "" })}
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
          <button onClick={() => toggle(!archive)}>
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
        <header>
          <button className="menu" onClick={() => show(!side)}>
            <PanelLeft />
          </button>
          <div>
            <strong>
              {page === "chat"
                ? project?.name || "无项目"
                : { settings: "设置", twin: "分身", jobs: "学习任务" }[page]}
            </strong>
            <small>
              {page === "chat"
                ? w.agent
                  ? "主办 " +
                    w.lead +
                    " · 当前 " +
                    w.agent +
                    " · " +
                    (w.model || "模型未确认")
                  : "新对话 · 确认前不读取工作文件"
                : "PAtrick　/　你的本地 AI 分身"}
            </small>
          </div>
          <i />
          <button
            title="学习任务"
            className={state.learning ? "learn" : ""}
            onClick={() => go(page === "jobs" ? "chat" : "jobs")}
          >
            <BrainCircuit />
            {state.learning && "PAtrick学习中"}
          </button>
        </header>
        {state.error && <div role="alert">{state.error}</div>}
        {page === "chat" ? (
          <Chat key={w.id} {...{ state, w, project, call, go, notice }} />
        ) : (
          <div className="pane">
            <button onClick={() => go("chat")}>返回对话</button>
            <p>{state.dir}</p>
            <p>{state.caps.secure ? "凭据库可用" : "凭据库受限"}</p>
          </div>
        )}
      </main>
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
      {err && (
        <button className="toast" onClick={() => notice("")}>
          {err}
          <X />
        </button>
      )}
    </div>
  );
}
function Directories({ paths, change, call }) {
  return (
    <div>
      <button
        type="button"
        onClick={async () =>
          change([...new Set([...paths, ...(await call("pick"))])])
        }
      >
        <FolderPlus />
        添加目录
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
function Chat({ w, project, call }) {
  const [text, set] = useState(w.goal),
    [paths, change] = useState(w.roots),
    [agent, select] = useState("auto");
  const queue = useRef(Promise.resolve());
  function draft(value, roots = paths) {
    set(value);
    queue.current = queue.current
      .catch(() => {})
      .then(() =>
        call("draft", { id: w.id, projectId: w.projectId, text: value, roots }),
      );
  }
  return (
    <div className="chat">
      <div className="center">
        <Activity size={74} />
        <h1>今天想完成什么？</h1>
        <small>
          {project?.name || "无项目"}　/　{(project?.roots || paths).length}{" "}
          个目录
        </small>
      </div>
      <div className="composer">
        <textarea
          aria-label="工作要求"
          value={text}
          onChange={(e) => draft(e.target.value)}
          autoFocus
          placeholder="输入工作内容和要求…"
        />
        <div className="line">
          <b>PAtrick</b>
          <select value={agent} onChange={(e) => select(e.target.value)}>
            <option value="auto">自动</option>
            <option>Codex</option>
            <option>Antigravity</option>
          </select>
          {!project && (
            <Directories
              paths={paths}
              call={call}
              change={(r) => {
                change(r);
                draft(text, r);
              }}
            />
          )}
          <i />
          <button className="prime" disabled>
            <ArrowUp />
          </button>
        </div>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
