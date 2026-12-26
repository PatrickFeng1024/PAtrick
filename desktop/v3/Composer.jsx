import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  Mic,
  Plus,
  Settings2,
  Square,
  X,
  AudioLines,
} from "lucide-react";
import { shortcut } from "./composer-state.mjs";
import "./composer.css";

const bytes = (s) => new TextEncoder().encode(s).length;
const total = (files) => files.reduce((n, f) => n + bytes(f.text), 0);
function Meter({ usage }) {
  const ratio = usage ? Math.min(1, usage.used / usage.limit) : 0;
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" strokeWidth="2">
      <circle cx="8" cy="8" r="7" stroke="currentColor" opacity=".37" />
      {usage && (
        <circle
          cx="8"
          cy="8"
          r="7"
          stroke={ratio > 0.9 ? "#ffbe71" : "currentColor"}
          pathLength="1"
          strokeDasharray={ratio + " 1"}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}
export default function Composer({
  w,
  state,
  call,
  notice,
  text,
  draft,
  mode,
  busy,
  send,
  interrupt,
  choice,
  update,
  directories,
  independent,
  preview,
}) {
  const en = state.settings.language === "en",
    t = (zh, enText) => (en ? enText : zh);
  const { manual, model, attachments, permission } = choice;
  const [popup, open] = useState(""),
    [recording, record] = useState(false),
    [picking, choose] = useState(false);
  const root = useRef(),
    field = useRef(),
    session = useRef(0),
    recordingNow = useRef(false);
  const draftMode = w.status === "draft",
    usage = draftMode ? null : w.usage;
  const running = mode === "stop",
    locked = busy || recording || picking;
  const status =
    mode === "preview"
      ? t("核对首条", "Review first message")
      : running
        ? t("停止本轮", "Stop response")
        : t("发送", "Send");
  const modelName = draftMode
    ? manual === "auto"
      ? t("自动选择", "Auto")
      : manual + (model ? " · " + model : "")
    : w.agent + (w.model ? " · " + w.model : "");
  const scope = draftMode
    ? permission === "readOnly"
      ? t("只读", "Read only")
      : t("按目录确认", "Ask before edits")
    : w.phase === "confirm" && w.permission !== "readOnly"
      ? t("按目录确认", "Ask before edits")
      : w.targets?.length
        ? t("可改副本", "Edit copies")
        : t("只读", "Read only");
  function show(key) {
    open(popup === key ? "" : key);
  }
  useEffect(() => {
    if (!popup) return;
    function close(e) {
      if (!root.current?.contains(e.target)) open("");
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [popup]);
  useEffect(() => {
    open("");
  }, [w.phase]);
  useLayoutEffect(() => {
    const el = field.current;
    if (el.selectionEnd === text.length) el.scrollTop = el.scrollHeight;
  }, [text]);
  useEffect(() => {
    const stop = () => {
      session.current++;
      if (recordingNow.current)
        void window.patrick.dictate({ action: "cancel" }).catch(() => {});
      recordingNow.current = false;
      record(false);
    };
    function hide() {
      if (document.hidden) stop();
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, []);
  async function dictate() {
    const invoke = (action) =>
      window.patrick.dictate({ action, language: en ? "en" : "zh" });
    if (recordingNow.current) {
      try {
        await invoke("finish");
      } catch (e) {
        notice(e.message);
      }
      return;
    }
    const el = field.current,
      from = el.selectionStart,
      to = el.selectionEnd,
      token = ++session.current;
    open("");
    recordingNow.current = true;
    record(true);
    try {
      const result = await invoke("start");
      if (session.current !== token || !result) return;
      if (text.length - to + from + result.length > 65536)
        throw Error(
          t("听写后正文过长，请分段输入", "Dictation exceeds the input limit"),
        );
      record(false);
      el.readOnly = false;
      el.focus();
      el.setSelectionRange(from, to);
      // Use the Chromium editing command to retain the native undo history.
      if (!document.execCommand("insertText", false, result))
        draft(text.slice(0, from) + result + text.slice(to));
    } catch (e) {
      if (session.current === token) notice(e.message);
    } finally {
      if (session.current === token) {
        recordingNow.current = false;
        record(false);
      }
    }
  }
  async function attach() {
    open("");
    choose(true);
    try {
      const picked = await window.patrick.attachments();
      const next = attachments.concat(picked);
      if (next.length > 4 || total(next) > 32768)
        throw Error(
          t("最多 4 个文本文件，共 32 KiB", "Up to 4 text files, 32 KiB total"),
        );
      if (picked.length) update({ attachments: next });
    } catch (e) {
      notice(e.message);
    } finally {
      choose(false);
    }
  }
  function pickAgent(manual, model = "") {
    update({ manual, model });
    open("");
    field.current.focus();
  }
  const placeholder = draftMode
    ? t("输入工作内容和要求…", "Describe your task…")
    : w.status === "paused"
      ? t(
          "补充要求，核对现场后再继续…",
          "Add details, then check the interrupted work…",
        )
      : running
        ? t("写下下一条要求，不会自动发送…", "Draft a follow-up…")
        : w.phase === "reply"
          ? t(
              "直接回复 " + w.agent + "，按原文发送",
              "Reply directly to " + w.agent,
            )
          : w.phase === "confirm"
            ? t(
                "请先核对计划和目录权限",
                "Review the plan and directory permissions first",
              )
            : t("请先核对交付结果", "Review the delivery first");
  const panel = (name, body) =>
    popup === name ? (
      <section className={"dock-pop " + name} role="group">
        {body}
      </section>
    ) : null;
  function toggle(name, label, content, extra = {}) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-expanded={popup === name}
        title={label}
        onClick={() => show(name)}
        {...extra}
      >
        {content}
      </button>
    );
  }
  const mic = recording
    ? t("结束听写", "Finish dictation")
    : t("语音输入", "Dictate");
  const attachLabel = t("添加附件", "Attach text files");
  const percentage = usage
    ? Math.round((100 * usage.used) / usage.limit) + "%"
    : t("未报告", "Not reported");
  const selected = attachments[Number(popup.slice(5))];
  return (
    <div
      className="composer"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          open("");
          field.current.focus();
        }
      }}
    >
      {independent}
      {attachments.length > 0 && (
        <div className="dock-files">
          {attachments.map((file, i) => (
            <div key={i} className="dock-chip">
              {toggle(
                "file-" + i,
                file.name,
                <>
                  <FileText />
                  <span>{file.name}</span>
                </>,
              )}
              <button
                disabled={locked}
                aria-label={t("移除 ", "Remove ") + file.name}
                onClick={() => {
                  open("");
                  update({
                    attachments: attachments.filter((_, j) => i !== j),
                  });
                }}
              >
                <X />
              </button>
            </div>
          ))}
          <small>
            {t("随本条发送给 Agent", "Shared with the Agent on send")} ·{" "}
            {total(attachments)} B
          </small>
        </div>
      )}
      {popup.startsWith("file-") &&
        selected &&
        panel(
          popup,
          <>
            <strong>{selected.name}</strong>
            <pre>{selected.text}</pre>
          </>,
        )}
      <textarea
        ref={field}
        aria-label={t("工作要求", "Task request")}
        value={text}
        rows={1}
        maxLength={65536}
        readOnly={busy || recording}
        onFocus={() => open("")}
        onChange={(e) => draft(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key !== "Enter" ||
            e.shiftKey ||
            e.nativeEvent.isComposing ||
            e.nativeEvent.keyCode === 229
          )
            return;
          e.preventDefault();
          if (
            !locked &&
            !running &&
            mode !== "disabled" &&
            shortcut(e.nativeEvent)
          )
            void send();
        }}
        autoFocus
        placeholder={placeholder}
      />
      {recording && (
        <span className="dock-speaking" role="status">
          <AudioLines />{" "}
          {t("正在听写 · 再点一次结束", "Listening · click again to finish")}
        </span>
      )}
      <div className="dock-row">
        <div className="dock-left">
          <button
            disabled={locked || attachments.length >= 4}
            title={attachLabel}
            aria-label={attachLabel}
            onClick={attach}
          >
            <Plus />
          </button>
          {toggle(
            "access",
            t("权限设置", "Permissions"),
            <>
              <Settings2 />
              <span>{scope}</span>
              <ChevronDown />
            </>,
            { className: "dock-picker access-trigger" },
          )}
          {directories}
        </div>
        <div className="dock-right">
          {toggle(
            "models",
            t("模型选择", "Choose model") + " · " + modelName,
            <>
              <span>{modelName}</span>
              <ChevronDown />
            </>,
            {
              className: "dock-picker models-trigger",
              onClick: () => {
                show("models");
                if (
                  draftMode &&
                  popup !== "models" &&
                  state.settings.agents.some(
                    (a) =>
                      !state.quota[a]?.at ||
                      Date.now() - state.quota[a].at > 60000,
                  )
                )
                  void call("probe").catch(() => {});
              },
            },
          )}
          {toggle(
            "usage",
            t("上下文用量", "Context usage") + " · " + percentage,
            <Meter usage={usage} />,
          )}
          <button
            disabled={busy || picking}
            title={mic}
            aria-label={mic}
            aria-pressed={recording}
            onClick={dictate}
          >
            <Mic />
          </button>
          <button
            type="button"
            className={"prime dock-primary" + (running ? " is-running" : "")}
            aria-label={status}
            title={status}
            disabled={
              !running && (locked || mode === "disabled" || !text.trim())
            }
            onClick={() => {
              open("");
              if (running) void interrupt();
              else void send();
            }}
          >
            {running ? <Square fill="currentColor" /> : <ArrowUp />}
          </button>
        </div>
      </div>
      {panel(
        "access",
        <>
          <strong>{t("目录权限", "Directory access")}</strong>
          {draftMode ? (
            ["readOnly", "confirm"].map((p) => (
              <button
                key={p}
                disabled={busy}
                onClick={() => {
                  update({ permission: p });
                  open("");
                }}
              >
                {p === "readOnly"
                  ? t("只读", "Read only")
                  : t("按目录确认修改副本", "Confirm edits per directory")}
                {permission === p && <Check />}
              </button>
            ))
          ) : (
            <p>
              {scope} · {t("变更需重新拟稿", "Change in a new draft")}
            </p>
          )}
          {(w.roots || []).map((d) => (
            <small key={d}>
              {w.targets?.includes(d) ? "✓ " : ""}
              {d}
            </small>
          ))}
          <small>
            {t(
              "附件不增加目录权限。写回原件需单独确认。",
              "Attachments do not grant access. Original files require separate approval.",
            )}
          </small>
        </>,
      )}
      {panel(
        "models",
        draftMode ? (
          <>
            <strong>{t("主办与计划模型", "Lead and planning model")}</strong>
            <button disabled={busy} onClick={() => pickAgent("auto")}>
              {t("自动选择", "Auto")}
              {manual === "auto" && <Check />}
            </button>
            {state.settings.agents.map((a) => (
              <div key={a}>
                <button disabled={busy} onClick={() => pickAgent(a)}>
                  {a} · {t("默认模型", "Default")}
                  {manual === a && !model && <Check />}
                </button>
                {state.quota[a]?.available &&
                  state.quota[a].models?.map((m) => (
                    <button
                      key={m}
                      disabled={busy}
                      onClick={() => pickAgent(a, m)}
                    >
                      {a} · {m}
                      {manual === a && model === m && <Check />}
                    </button>
                  ))}
              </div>
            ))}
            <small>
              {t(
                "仅用于首条计划，后续步骤按分工执行。",
                "Applies to planning. Each step uses its assigned model.",
              )}
            </small>
          </>
        ) : (
          <>
            <strong>{modelName}</strong>
            <p>
              {w.model
                ? t("本轮已报告模型", "Reported model")
                : t("模型未报告", "Model not reported")}
            </p>
            <small>
              {t(
                "新工作可更换主办与计划模型。",
                "Choose a model when starting a new task.",
              )}
            </small>
          </>
        ),
      )}
      {panel(
        "usage",
        <>
          <strong>
            {t("模型上下文", "Model context")} · {percentage}
          </strong>
          <p>
            {usage
              ? w.agent +
                " · " +
                usage.used.toLocaleString() +
                " / " +
                usage.limit.toLocaleString() +
                " tokens " +
                t("（上次报告）", "(last report)")
              : t("当前 Agent 未报告窗口用量", "No window usage reported")}
          </p>
          <small>
            {t("本次输入", "Input")} {text.length} / 65,536　
            {t("附件", "Files")} {total(attachments)} / 32,768 B
          </small>
          <small>
            {t(
              "订阅额度可在设置中查看。",
              "See Settings for subscription limits.",
            )}
          </small>
        </>,
      )}
    </div>
  );
}
