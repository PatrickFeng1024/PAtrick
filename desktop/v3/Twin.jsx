import { tokens } from "./Markdown.jsx";
import { useEffect, useState } from "react";
import { marked } from "marked";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  History,
  NotebookPen,
  Plus,
  Search,
  X,
} from "lucide-react";
import "./twin.css";
import { V34GovernancePanel } from "./V34Panel.jsx";

const labels = { memory: "记忆", standard: "判断标准" };
const filters = {
  all: "所有状态",
  active: "正在使用",
  candidate: "待核对",
  short: "短期",
  long: "长期",
  soon: "七天内到期",
  revised: "已有修订",
  history: "历史与停用",
  problem: "冲突与覆盖",
};
const stamp = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false });
const title = (x) =>
  x.text
    ?.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .trim()
    .split(/\r?\n/)[0]
    .replace(/^#+\s*/, "") ||
  x.topic ||
  "暂无标题";
const place = (x, projects) =>
  x.global
    ? "全局"
    : x.projectId
      ? projects.find((p) => p.id === x.projectId)?.name || x.projectId
      : x.scope === "directory"
        ? "来源目录 · 待关联项目"
        : x.scope === "work" || x.scope?.startsWith("work/")
          ? "仅本工作"
          : "待认领";
const term = (x) => (x.until != null ? `至 ${x.validUntil}` : "长期");
function status(x, { judgmentMode: mode, language } = {}) {
  if (x.problem) return x.problem;
  if (x.status === "disabled") return "已停用";
  if (x.expired) return "已到期";
  if (x.status === "candidate") return "待核对";
  if (x.future) return "未生效";
  if (x.blocked) return x.blocked;
  if (x.conflict) return "与已有内容冲突";
  if (x.kind === "standard") {
    if (
      x.status === "active" &&
      x.cognitive &&
      x.scope?.startsWith("project/") &&
      (x.referenceOnly ||
        (x.automatic &&
          x.trigger &&
          x.trigger === x.action &&
          x.conditions?.audience === "unknown" &&
          x.conditions.workType === "unknown"))
    )
      return language === "en" ? "Saved · Reference only" : "已收录 · 仅供参考";
    if (mode === "blind") return "独立作答";
    if (x.cognitive) return "生效中 · 使用前核对授权";
    if (!x.agents?.length) return "不向 Agent 分享";
    return mode === "auto" ? "生效中 · 可代答" : "仅建议";
  }
  return "生效中";
}
function filterItem(x, f) {
  switch (f) {
    case "active":
      return (
        x.status === "active" &&
        !x.expired &&
        !x.future &&
        !x.blocked &&
        !x.conflict &&
        !x.problem
      );
    case "revised":
      return x.version > 1;
    case "history":
      return x.expired || x.status === "disabled";
    case "short":
      return x.until != null;
    case "long":
      return x.until == null;
    case "soon":
      return (
        x.until != null && !x.expired && x.until - Date.now() <= 7 * 86400000
      );
    case "problem":
      return x.blocked || x.conflict || x.problem;
    default:
      return f === "all" || x.status === f;
  }
}

function Preview({ text }) {
  try {
    return (
      <article className="tw-paper">
        {tokens(marked.lexer(text), {
          link: (t, i) => (
            <span key={i} className="tw-link">
              {t.text || t.href}（未加载）
            </span>
          ),
        })}
      </article>
    );
  } catch {
    return <pre>{text}</pre>;
  }
}

function draftFor(item, scope, kind) {
  return {
    kind,
    rev: item?.rev,
    digest: item?.diskDigest,
    base: item?.text || "",
    text: item?.pendingText ?? item?.external ?? item?.text ?? "",
    topic: item?.topic ?? "",
    projectId:
      item?.projectId ??
      (item || ["*", "global"].includes(scope) ? null : scope),
    global: item?.global ?? scope === "global",
    singleWork: item?.scope === "work" || item?.scope?.startsWith("work/"),
    agents: item?.agents ?? [],
    shared: item?.shared ?? [],
    aliases: item?.aliases?.join("，") ?? "",
    validFrom: item?.validFrom ?? "",
    validUntil: item?.validUntil ?? "",
    zone: item?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    resume: item?.resume ?? false,
  };
}
function Choice({ values, value, onChange, children }) {
  return (
    <label className="tw-choice">
      <input
        type="checkbox"
        checked={values.includes(value)}
        onChange={(e) =>
          onChange(
            e.target.checked
              ? [...values, value]
              : values.filter((v) => v !== value),
          )
        }
      />
      {children}
    </label>
  );
}
function Details({ draft: d, change, projects }) {
  return (
    <div className="tw-fields">
      <label>
        适用范围
        <select
          value={d.projectId || (d.global ? "global" : "")}
          onChange={(e) =>
            change({
              global: e.target.value === "global",
              projectId: ["global", ""].includes(e.target.value)
                ? null
                : e.target.value,
              shared: [],
            })
          }
        >
          <option value="">
            {d.singleWork ? "仅本工作" : "待认领 · 仅本人可见"}
          </option>
          {projects.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
          <option value="global">全局 · 包括无项目工作</option>
        </select>
      </label>
      <label>
        主题
        <input
          value={d.topic}
          onChange={(e) => change({ topic: e.target.value })}
          placeholder="如 report.language"
        />
      </label>
      <label className="tw-wide">
        检索别名
        <input
          value={d.aliases}
          placeholder="用逗号分隔，如 周报，工作报告"
          onChange={(e) => change({ aliases: e.target.value })}
        />
      </label>
      <label>
        开始日期
        <input
          value={d.validFrom}
          onChange={(e) => change({ validFrom: e.target.value })}
          placeholder="YYYY-MM-DD · 立即"
        />
      </label>
      <label>
        截止日期 · 含当天
        <input
          value={d.validUntil}
          onChange={(e) => change({ validUntil: e.target.value })}
          placeholder="YYYY-MM-DD · 长期"
        />
      </label>
      <label>
        确认时区
        <input
          value={d.zone}
          onChange={(e) => change({ zone: e.target.value })}
        />
      </label>
      {d.kind === "memory" && d.validUntil && (
        <label className="tw-choice">
          <input
            type="checkbox"
            checked={d.resume}
            onChange={(e) => change({ resume: e.target.checked })}
          />
          到期后恢复默认记忆
        </label>
      )}
      {d.projectId && projects.length > 1 && (
        <div className="tw-wide tw-line">
          <span>也允许以下项目复用</span>
          {projects
            .filter((p) => p.id !== d.projectId)
            .map((p) => (
              <Choice
                key={p.id}
                values={d.shared}
                value={p.id}
                onChange={(shared) => change({ shared })}
              >
                {p.name}
              </Choice>
            ))}
        </div>
      )}
      <div className="tw-wide tw-line">
        <span>允许向收件人提供相关片段</span>
        {["Codex", "Antigravity"].map((a) => (
          <Choice
            key={a}
            values={d.agents}
            value={a}
            onChange={(agents) => change({ agents })}
          >
            {a}
          </Choice>
        ))}
      </div>
      <small className="tw-wide">
        保存时自动核对。主题、范围和有效期符合要求才生效。已停用的条目保持停用，分享权限以上方设置为准。
      </small>
    </div>
  );
}

const example =
  '```patrick\n{"when":[["hits","GTE",17]],"unless":[["criticalMiss","EQ",true]],"choose":"single_index"}\n```';
function TextPanel({
  item,
  draft,
  mode,
  setMode,
  change,
  projects,
  save,
  discard,
  busy,
}) {
  const mismatch =
    item && (draft.rev !== item.rev || draft.digest !== item.diskDigest);
  const conflict = mismatch || item?.problem;
  const initial = mode === "原文";
  return (
    <>
      <div className="tw-line tw-tools">
        <div className="tw-tabs">
          {["原文", "编辑", "预览"].map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              disabled={!item && m === "原文"}
              onClick={() => setMode(m)}
            >
              {m}
            </button>
          ))}
        </div>
        {!initial && (
          <small>
            {mode === "预览"
              ? "本机预览 · 外链已禁用"
              : "Markdown · 最多 64 KiB"}
          </small>
        )}
      </div>
      {conflict && (
        <div className="tw-alert" role="alert">
          <strong>{item.problem || "版本已更新"} · 草稿仍保留</strong>
          <div className="tw-compare">
            {[
              ["编辑基线", draft.base],
              ["本地草稿", draft.text],
              [
                "磁盘原文",
                item.diskDigest ? (item.external ?? item.text) : "不可读",
              ],
            ].map(([name, text]) => (
              <div key={name}>
                {name}
                <pre>{text}</pre>
              </div>
            ))}
          </div>
          {mismatch && item.diskDigest && (
            <button
              onClick={() => {
                change({
                  rev: item.rev,
                  digest: item.diskDigest,
                  base: item.text,
                });
                setMode("编辑");
              }}
            >
              保留草稿，以当前磁盘版本继续合并
            </button>
          )}
        </div>
      )}
      {initial ? (
        <pre className="tw-paper">{item?.text}</pre>
      ) : mode === "预览" ? (
        <Preview text={draft.text} />
      ) : (
        <>
          <textarea
            aria-label="Markdown 原文"
            className="tw-source"
            placeholder={
              draft.kind === "memory"
                ? "写下你希望保留的偏好或经历…"
                : "写明适用条件、例外和选择…"
            }
            value={draft.text}
            spellCheck={false}
            onChange={(e) => {
              const text = draft.text.includes("\r\n")
                ? e.target.value.replaceAll("\n", "\r\n")
                : e.target.value;
              change({ text });
            }}
          />
          {!item?.cognitive && draft.kind === "standard" && (
            <details>
              <summary>如何写可核验的条件</summary>
              <p>
                按下列格式写入一组条件、例外和稳定选项 ID。支持
                EQ、IN、GTE、LTE。普通 Markdown 标准也可评测并采纳。
              </p>
              <pre>{example}</pre>
            </details>
          )}
          {item?.cognitive ? (
            <small>
              直接编辑上方 Markdown，保留条目 ID、版本和范围。保存不会扩大授权。
            </small>
          ) : (
            <Details draft={draft} change={change} projects={projects} />
          )}
        </>
      )}
      {!initial && (
        <div className="tw-line tw-actions">
          <button disabled={busy} onClick={discard}>
            放弃修改
          </button>
          <button
            className="tw-primary"
            disabled={
              busy ||
              !!mismatch ||
              !draft.text.trim() ||
              !!(item && !item.diskDigest)
            }
            onClick={save}
          >
            {conflict ? "保存合并版本" : "保存并核对"}
          </button>
        </div>
      )}
    </>
  );
}

function Versions({ item, run, busy, projects }) {
  const [old, setOld] = useState(null);
  return (
    <details>
      <summary>
        <History size={15} />
        版本对照 · {item.versions.length} 版
      </summary>
      <div className="tw-line">
        {[...item.versions].reverse().map((v) => (
          <button
            key={v.version}
            aria-pressed={v.version === old?.version}
            disabled={busy}
            onClick={async () => {
              const value = await run("version", { version: v.version });
              if (value) setOld(value);
            }}
          >
            v{v.version} · {v.reason}
          </button>
        ))}
      </div>
      {old && (
        <>
          <div className="tw-compare">
            {[old, item].map((v, i) => (
              <div key={i}>
                <b>
                  {i ? "当前" : "所选"} v{v.version}
                </b>
                <p>
                  {place(v, projects)} · {term(v)} · {v.zone}
                  <br />
                  {stamp(v.recordedAt)} · {v.reason}
                </p>
                <pre>{v.text}</pre>
              </div>
            ))}
          </div>
          {old.version !== item.version && (
            <button
              disabled={busy || !!item.problem}
              onClick={() =>
                run("restore", { version: old.version, autoApply: true })
              }
            >
              恢复为新版本并清除分享许可
            </button>
          )}
        </>
      )}
    </details>
  );
}

function ItemEvidence({ run, busy }) {
  const [details, reveal] = useState(null);
  return (
    <section className="tw-evidence">
      <button
        disabled={busy}
        aria-expanded={!!details}
        onClick={async () => reveal(details ? null : await run("evidence"))}
      >
        {details ? "收起原话" : "查看原话与案例"}
      </button>
      {details?.map((row) => (
        <div key={row.id} className="tw-paper">
          <small>
            {row.source} · {stamp(row.at)} ·{" "}
            {row.influenced ? "受过建议影响" : "未记录建议影响"}
          </small>
          {row.question && <p>问题　{row.question}</p>}
          {!!row.options?.length && (
            <p>当时的选项　{row.options.join(" · ")}</p>
          )}
          <p>
            {row.correction ? "本人更正" : "本人原话"}　{row.quote}
          </p>
          {row.action && row.action !== row.quote && <p>选择　{row.action}</p>}
          <small>
            {row.receipts.length
              ? "对应交付证据 " + row.receipts.length + " 条"
              : "未关联交付证据"}
          </small>
        </div>
      ))}
    </section>
  );
}

function Standard({ item: x, works, run, busy }) {
  const [work, setWork] = useState("");
  const options = works.filter(
    (w) =>
      x.projectId &&
      w.status === "done" &&
      w.projectId === x.projectId &&
      !x.cases.includes(w.id),
  );
  const report = x.report;
  return (
    <>
      <details open>
        <summary>案例与反例 · {x.cases.length}</summary>
        {x.cases.map((id) => {
          const w = works.find(
            (w) => w.id === id && w.projectId === x.projectId,
          );
          return (
            <details key={id}>
              <summary>
                {w?.goal || "来源不可读"} · {id}
              </summary>
              <p>
                验收结果　
                {w?.status === "done" &&
                w.verdict?.passed &&
                w.report?.digest &&
                w.verdict.digest === w.report.digest
                  ? "已验收 · " + w.report.digest.slice(0, 8)
                  : typeof w?.outcome === "string"
                    ? w.outcome
                    : "未知"}
              </p>
              {w?.messages?.map((m, i) => (
                <pre key={i}>
                  {m.by || m.author || m.role || "原文"}　
                  {typeof m === "string"
                    ? m
                    : typeof m.text === "string"
                      ? m.text
                      : typeof m.content === "string"
                        ? m.content
                        : ""}
                </pre>
              ))}
              <button
                disabled={busy}
                onClick={() => run("case", { workId: id, remove: true })}
              >
                移除关联
              </button>
            </details>
          );
        })}
        {options.length ? (
          <div className="tw-line">
            <select
              aria-label="关联工作"
              value={work}
              onChange={(e) => setWork(e.target.value)}
            >
              <option value="">选择项目内已完成的工作</option>
              {options.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.goal}
                </option>
              ))}
            </select>
            <button
              disabled={!work || busy}
              onClick={() => run("case", { workId: work })}
            >
              关联为案例
            </button>
          </div>
        ) : (
          <small>暂无可关联的同项目已完成工作。</small>
        )}
        <p>案例保留原工作回执，不计入独立留出组。改动案例后须重新核对。</p>
      </details>
      <details open>
        <summary>独立留出评测</summary>
        {report ? (
          <>
            <p role="status">
              {report.passed
                ? "通过试点评测"
                : report.missing
                  ? `还缺 ${report.missing} 个独立选择`
                  : "未通过评测"}{" "}
              · 独立选择 {report.independent} · 排除 {report.excluded}
            </p>
            <table>
              <thead>
                <tr>
                  <th>策略</th>
                  <th>覆盖</th>
                  <th>正确</th>
                  <th>错误</th>
                  <th>失败</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ["新版", report.current],
                  ["旧版", report.old],
                  ["不代答", report.abstain],
                ].map(([l, s]) => (
                  <tr key={l}>
                    <td>{l}</td>
                    <td>{s.coverage}</td>
                    <td>{s.correct}</td>
                    <td>{s.errors}</td>
                    <td>{s.failures}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <p>
            至少 5 个独立选择，覆盖 3
            次，无错误、越权或未解释的失败。评测和采纳均为可选项，不影响自动代答。
          </p>
        )}
        <div className="tw-line">
          <button
            disabled={busy || !!x.problem}
            onClick={() => run("evaluate")}
          >
            评测当前版本
          </button>
          {report?.passed && !x.adopted && (
            <button
              disabled={busy || x.status !== "active"}
              onClick={() => run("adopt", { reportId: report.id })}
            >
              采纳此版本
            </button>
          )}
        </div>
      </details>
    </>
  );
}

export default function Twin({ state, call, projectId, close }) {
  const { projects = [], works = [], items: original = [] } = state;
  const [kind, setKind] = useState("memory");
  const [scope, setScope] = useState(projectId || "*");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState(null);
  const [mode, setMode] = useState("原文");
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [detail, setDetail] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const newKey = "new-" + kind;
  const items = original.map((x) =>
    scope === "*" || scope === "global"
      ? x
      : { ...x, blocked: x.overrides?.[scope] },
  );
  const scoped = items.filter(
    (x) =>
      scope === "*" ||
      x.global ||
      (scope !== "global" &&
        (x.projectId === scope || x.shared.includes(scope))),
  );
  const shown = scoped.filter(
    (x) =>
      x.kind === kind &&
      filterItem(x, filter) &&
      [x.topic, x.text, x.source, ...x.aliases]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const creating = selected === newKey;
  const item = creating
    ? null
    : (shown.find((x) => x.id === selected) ?? shown[0]);
  const id = creating ? newKey : item?.id;
  const draft = Object.hasOwn(drafts, id)
    ? drafts[id]
    : draftFor(item, scope, kind);
  const dirty = Object.hasOwn(drafts, id);
  useEffect(() => {
    setDeleting(false);
    setError("");
  }, [id]);
  function select(key) {
    setSelected(key);
    setMode(key === newKey || drafts[key] ? "编辑" : "原文");
    setDetail(!!key);
    setDeleting(false);
  }
  function change(values) {
    setDrafts((prev) => ({ ...prev, [id]: { ...draft, ...values } }));
  }
  function clear() {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setMode("原文");
    if (creating) select(null);
  }
  async function run(action, extra = {}) {
    setBusy(true);
    setError("");
    try {
      const result = await call("item", {
        id: item?.id,
        rev: item?.rev,
        digest: item?.diskDigest,
        action,
        ...extra,
      });
      if (["create", "save", "restore", "forget", "case"].includes(action)) {
        clear();
        setFilter("all");
        setQuery("");
        if (action === "forget") select(null);
        else if (result?.id) {
          if (scope !== "*" && !result.global && result.projectId !== scope)
            setScope("*");
          setSelected(result.id);
          setMode("原文");
          setDetail(true);
        }
      }
      return result;
    } catch (e) {
      setError(e.message || "操作未完成，草稿已保留");
      if (e.message?.includes("VERSION_CONFLICT"))
        await call("item", { action: "read", id: item?.id }).catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  function save() {
    const { base, singleWork, ...data } = draft;
    return run(creating ? "create" : "save", {
      ...data,
      autoApply: true,
      aliases: data.aliases
        .split(/[,，]/)
        .map((v) => v.trim())
        .filter(Boolean),
    });
  }
  const active = scoped.filter((x) => filterItem(x, "active"));
  const conflicts = item
    ? scoped.filter(
        (x) =>
          x.id !== id && x.topic && x.topic === item.topic && x.kind === kind,
      )
    : [];
  return (
    <section className="tw-root" aria-label="我的分身">
      <header className="tw-line">
        <div className="tw-heading">
          <h2>我的分身</h2>
          <small>
            {state.settings?.judgmentMode === "auto"
              ? "本机资料 · 自动代答已开启"
              : state.settings?.judgmentMode === "blind"
                ? "本机资料 · 独立作答"
                : "本机资料 · 仅建议"}
          </small>
        </div>
        <div className="tw-stats">
          {Object.entries(labels).map(([k, label]) => (
            <span key={k}>
              <b>{active.filter((x) => x.kind === k).length}</b> /{" "}
              {scoped.filter((x) => x.kind === k).length} {label}生效
            </span>
          ))}
          <span>
            <b>{scoped.filter((x) => x.status === "candidate").length}</b>{" "}
            待核对
          </span>
          <span>
            <b>
              {
                works.filter(
                  (w) =>
                    w.status === "done" &&
                    (scope === "*" || w.projectId === scope),
                ).length
              }
            </b>{" "}
            已完成工作
          </span>
        </div>
        <button
          aria-label="关闭分身"
          onClick={() =>
            Object.keys(drafts).length ? setLeaving(true) : close()
          }
        >
          <X size={18} />
        </button>
      </header>
      <V34GovernancePanel state={state} call={call} />
      {leaving && (
        <div className="tw-alert tw-line">
          关闭将放弃未保存草稿。
          <button onClick={() => setLeaving(false)}>继续编辑</button>
          <button onClick={() => close()}>放弃并关闭</button>
        </div>
      )}
      <div className={"tw-grid" + (detail ? " tw-show" : "")}>
        <div className="tw-side">
          <div className="tw-tabs">
            {Object.entries(labels).map(([k, label]) => (
              <button
                key={k}
                aria-pressed={kind === k}
                onClick={() => {
                  setKind(k);
                  select(null);
                  setFilter("all");
                  setQuery("");
                }}
              >
                {k === "memory" ? (
                  <NotebookPen size={16} />
                ) : (
                  <BookOpen size={16} />
                )}
                {label}
              </button>
            ))}
          </div>
          <div className="tw-filter">
            <select
              aria-label="范围"
              value={scope}
              onChange={(e) => {
                setScope(e.target.value);
                select(null);
              }}
            >
              <option value="*">全部范围</option>
              <option value="global">仅全局</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              aria-label="筛选状态"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                select(null);
              }}
            >
              {Object.entries(filters).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <label className="tw-search">
            <Search size={16} />
            <input
              type="search"
              placeholder="搜索主题、原文或来源"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                select(null);
              }}
            />
          </label>
          <div className="tw-line">
            <small>
              {shown.length} 条
              {scope !== "*" && scope !== "global" ? " · 含全局默认" : ""}
            </small>
            <button onClick={() => select(newKey)}>
              <Plus size={15} />
              {drafts[newKey] ? "继续草稿" : "新建" + labels[kind]}
            </button>
          </div>
          <div className="tw-list">
            {shown.map((x) => (
              <button
                key={x.id}
                aria-pressed={id === x.id}
                onClick={() => select(x.id)}
              >
                <span>{title(x)}</span>
                <small>
                  {place(x, projects)} · {term(x)} · v{x.version}
                </small>
                <small>
                  {drafts[x.id] ? "有草稿 · " : ""}
                  {status(x, state.settings)}
                </small>
              </button>
            ))}
            {!shown.length && (
              <p>
                {query || filter !== "all"
                  ? "没有符合条件的条目"
                  : "这里还没有" +
                    labels[kind] +
                    "。新建一条，或核对历史整理的候选。"}
              </p>
            )}
          </div>
        </div>
        <div key={id || "empty"} className="tw-detail">
          <button className="tw-back" onClick={() => setDetail(false)}>
            <ArrowLeft size={16} />
            返回列表
          </button>
          {error && (
            <div role="alert" className="tw-alert">
              {error}
            </div>
          )}
          {item ? (
            <>
              <div className="tw-line">
                <span className="tw-badge">{status(item, state.settings)}</span>
                <small>
                  v{item.version} · {place(item, projects)} ·{" "}
                  {item.topic || "未归类"}
                </small>
              </div>
              <h2>{title(item)}</h2>
              <p>
                {item.validFrom || "立即生效"} 至 {item.validUntil || "长期"} ·{" "}
                {item.zone} {item.resume ? "· 到期恢复默认" : ""}
              </p>
              <small>
                来源　
                {item.source ||
                  (item.cognitive
                    ? item.automatic
                      ? "学习任务"
                      : "本机原稿"
                    : "不可读")}
                　·　{stamp(item.recordedAt)}
                　·　{item.agents.join("、") || "不向 Agent 分享"}
              </small>
              <small className="tw-path">{item.path}</small>
              {item.cognitive && (
                <p>
                  {item.maturity === "active" ? "已核对" : "待补依据"} ·{" "}
                  {item.kind === "memory"
                    ? item.duration === "short"
                      ? "短期记忆"
                      : "长期记忆"
                    : "判断标准"}{" "}
                  · {item.scope}
                </p>
              )}
              {item.cognitive && item.automatic && !item.problem && (
                <ItemEvidence
                  key={item.opId + ":" + item.diskDigest}
                  run={run}
                  busy={busy}
                />
              )}
              {!!item.evidence?.length && (
                <details>
                  <summary>学习依据 · {item.evidence.length}</summary>
                  {item.evidence.map((e, i) => (
                    <div key={e.id ?? i}>
                      <small>
                        {e.source ||
                          (item.cognitive
                            ? "证据 " + e.id.slice(0, 12)
                            : "来源不可读")}{" "}
                        · {e.active ? "有效" : "已失效"}
                        {e.at ? " · " + stamp(e.at) : ""}
                      </small>
                      {e.questionRev != null && (
                        <small>
                          问题版本 {e.questionRev} ·{" "}
                          {e.selectedRef || "未核实选项"}
                        </small>
                      )}
                      {!!e.receiptIds?.length && (
                        <small>验收回执 {e.receiptIds.length}</small>
                      )}
                      {!!e.counterRefs?.length && (
                        <small>反例 {e.counterRefs.length}</small>
                      )}
                    </div>
                  ))}
                </details>
              )}
              {!!conflicts.length && (
                <details>
                  <summary>同主题条目 · {conflicts.length}</summary>
                  {conflicts.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => {
                        setQuery("");
                        setFilter("all");
                        select(c.id);
                      }}
                    >
                      {place(c, projects)} · {title(c)}
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </details>
              )}
            </>
          ) : creating ? (
            <h2>新建{labels[kind]}</h2>
          ) : (
            <p>选择条目以查看原文、有效期与历史版本。</p>
          )}
          {(creating || (item && !item.broken)) && (
            <TextPanel
              {...{ item, draft, mode, setMode, change, projects, save, busy }}
              discard={clear}
            />
          )}
          {item && (
            <>
              <div className="tw-line tw-actions">
                {item.cognitive && (item.external != null || !item.rev) ? (
                  <button
                    disabled={busy || dirty || !item.diskDigest}
                    onClick={() => run("confirmExternal")}
                  >
                    确认为我的修改
                  </button>
                ) : item.status !== "active" ? (
                  <button
                    className="tw-primary"
                    disabled={busy || dirty || !!item.problem || item.expired}
                    onClick={() => run("confirm")}
                  >
                    <Check size={16} />
                    {kind === "memory" ? "核对并启用" : "核对并启用标准"}
                  </button>
                ) : (
                  <button disabled={busy} onClick={() => run("disable")}>
                    停用
                  </button>
                )}
                <button
                  className="tw-danger"
                  disabled={busy}
                  onClick={() => setDeleting(true)}
                >
                  忘记
                </button>
              </div>
              {deleting && (
                <div className="tw-alert" role="alert">
                  <p>
                    将移除该条目和所有旧版，并阻止同源重放。原工作、已发消息、外部副本及旧备份仍保留。
                  </p>
                  <div className="tw-line">
                    <button onClick={() => setDeleting(false)}>取消</button>
                    <button
                      className="tw-danger"
                      disabled={busy}
                      onClick={() => run("forget")}
                    >
                      确认忘记所有版本
                    </button>
                  </div>
                </div>
              )}
              {item.kind === "standard" && !item.broken && !item.cognitive && (
                <Standard
                  item={item}
                  works={works}
                  run={run}
                  busy={busy || dirty}
                />
              )}
              <Versions
                item={item}
                run={run}
                busy={busy || dirty}
                projects={projects}
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}
