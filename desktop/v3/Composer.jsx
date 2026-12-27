import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  Ellipsis,
  Hand,
  Info,
  LoaderCircle,
  ShieldCheck,
  Mic,
  Plus,
  Square,
  X,
  AudioLines,
} from "lucide-react";
import { shortcut, unconfirmed, continueList } from "./composer-state.mjs";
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
  stopping,
  roots,
}) {
  const en = state.settings.language === "en",
    t = (zh, enText) => (en ? enText : zh);
  const { manual, model, attachments, permission } = choice;
  const [popup, open] = useState(""),
    [recording, record] = useState(false),
    [picking, choose] = useState(false),
    [width, measure] = useState(Infinity),
    [focused, focus] = useState("");
  const root = useRef(),
    field = useRef(),
    session = useRef(0),
    recordingNow = useRef(false),
    composing = useRef(false),
    previous = useRef(""),
    toolbar = useRef();
  const draftMode = w.status === "draft",
    usage =
      !draftMode &&
      Number.isFinite(w.usage?.used) &&
      w.usage.used >= 0 &&
      Number.isFinite(w.usage.limit) &&
      w.usage.limit > 0
        ? w.usage
        : null;
  const running = mode === "stop";
  const locked = busy || stopping || recording || picking;
  const blocked =
    locked ||
    mode === "disabled" ||
    (!running && !text.trim() && (!attachments.length || w.phase === "reply"));
  const status = stopping
    ? t("正在停止", "Stopping")
    : busy
      ? t("正在提交", "Submitting")
      : running
        ? t("停止本轮", "Stop response")
        : mode === "queue"
          ? t("加入队列", "Queue message")
          : mode === "answer"
            ? t("回答问题", "Answer question")
            : t("发送", "Send");
  const modelName = draftMode
    ? manual === "auto"
      ? t("自动选择", "Auto")
      : manual + (model ? " · " + model : "")
    : w.agent + (w.model ? " · " + w.model : "");
  const readOnly = (draftMode ? permission : w.permission) === "readOnly";
  const scope = readOnly
    ? t("只读", "Read only")
    : draftMode || w.native
      ? t("按需授权", "Ask when needed")
      : w.phase === "confirm"
        ? t("按目录确认", "Ask before edits")
        : w.targets?.length
          ? t("可改副本", "Edit copies")
          : t("只读", "Read only");
  useLayoutEffect(() => {
    const bar = toolbar.current;
    const observer = new ResizeObserver(([entry]) =>
      measure(entry.contentRect.width),
    );
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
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
    if (
      text.length > previous.current.length &&
      el.selectionStart === text.length &&
      !composing.current
    )
      el.scrollTop = el.scrollHeight;
    previous.current = text;
  }, [text]);
  function cancelDictation() {
    session.current++;
    if (recordingNow.current)
      void window.patrick.dictate({ action: "cancel" }).catch(() => {});
    recordingNow.current = false;
    record(false);
  }
  useEffect(() => {
    function escape(e) {
      if (
        e.key !== "Escape" ||
        e.repeat ||
        e.defaultPrevented ||
        e.isComposing ||
        composing.current ||
        e.keyCode === 229 ||
        document.querySelector("dialog[open], .shade, .shell.opened")
      )
        return;
      if (popup) {
        open("");
        field.current.focus();
      } else if (recordingNow.current) cancelDictation();
      else if (
        w.phase !== "request" &&
        !picking &&
        (e.target === document.body || e.target.closest?.(".chat")) &&
        (e.target === field.current ||
          !e.target.matches?.("textarea, input, select"))
      )
        void interrupt();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [popup, picking, interrupt, w.phase]);
  useEffect(() => {
    function hide() {
      if (document.hidden) cancelDictation();
    }
    window.addEventListener("blur", cancelDictation);
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("blur", cancelDictation);
      cancelDictation();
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
      if (
        session.current !== token ||
        !result ||
        el.value !== text ||
        el.selectionStart !== from ||
        el.selectionEnd !== to
      )
        return;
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
    : unconfirmed(w)
      ? t(
          "请先核对送达情况，草稿将保留…",
          "Check delivery first. Your draft is kept…",
        )
      : w.phase === "request"
        ? mode === "answer"
          ? t("输入你的回答…", "Type your answer…")
          : t(
              "请在上方处理请求，草稿将保留…",
              "Use the request above. Your draft is kept…",
            )
        : w.phase === "accept"
          ? t("请先核对交付结果", "Review the delivery first")
          : w.phase === "confirm"
            ? t(
                "请先核对计划和目录权限",
                "Review the plan and directory permissions first",
              )
            : w.status === "paused"
              ? t(
                  "本轮已暂停，未发内容将保留…",
                  "Paused. Unsent messages are kept…",
                )
              : w.status === "active"
                ? w.native
                  ? t("补充要求，发送后排队…", "Queue a follow-up…")
                  : t("写下下一条要求，不会自动发送…", "Draft a follow-up…")
                : t(
                    "直接回复 " + w.agent + "，按原文发送",
                    "Reply directly to " + w.agent,
                  );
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
  // Use the actual toolbar width. Keep focused and expanded controls in place.
  const overflow = [
    ["usage", 352, t("上下文用量", "Context usage") + " · " + percentage],
    ["mic", 302, mic],
    ["access", 252, t("权限设置", "Permissions") + " · " + scope],
    ["attach", 215, attachLabel],
  ].filter(
    ([key, minimum]) =>
      width < minimum &&
      key !== focused &&
      key !== popup &&
      !(key === "mic" && recording),
  );
  const hidden = (key) => overflow.some(([name]) => key === name);
  const cannotAttach =
    locked || attachments.length >= 4 || w.phase === "request";
  const controls = {
    usage: () => show("usage"),
    mic: dictate,
    access: () => show("access"),
    attach,
  };
  return (
    <>
      <div
        className="composer"
        ref={root}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          notice(
            t("请用加号选择文本附件。", "Use + to select a text attachment."),
          );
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
              {t("仅支持独立附件的会话可发送", "Requires attachment support")} ·{" "}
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
          readOnly={recording}
          onFocus={() => open("")}
          onChange={(e) => draft(e.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onPaste={(e) => {
            const el = e.currentTarget;
            if (e.clipboardData.files.length) {
              e.preventDefault();
              notice(
                t(
                  "请用加号选择文本附件。",
                  "Use + to select a text attachment.",
                ),
              );
            } else if (
              text.length -
                el.selectionEnd +
                el.selectionStart +
                e.clipboardData.getData("text/plain").length >
              65536
            ) {
              e.preventDefault();
              notice(t("正文过长，请分段粘贴。", "Paste in smaller sections."));
            }
          }}
          onKeyDown={(e) => {
            const event = e.nativeEvent;
            if (
              e.key !== "Enter" ||
              event.isComposing ||
              composing.current ||
              event.keyCode === 229
            )
              return;
            if (event.repeat || popup) {
              e.preventDefault();
              return;
            }
            if (shortcut(event, state.settings.sendShortcut)) {
              e.preventDefault();
              if (!blocked && !running) void send();
            } else if (!event.ctrlKey && !event.metaKey && !recording) {
              const el = e.currentTarget;
              const item = continueList(
                text,
                el.selectionStart,
                el.selectionEnd,
              );
              if (item || event.altKey) {
                e.preventDefault();
                if (item) el.setSelectionRange(item.start, el.selectionEnd);
                if (item?.text === "") document.execCommand("delete");
                else
                  document.execCommand("insertText", false, item?.text ?? "\n");
              }
            }
          }}
          autoFocus
          placeholder={placeholder}
        />
        {recording && (
          <span className="dock-speaking" role="status">
            <AudioLines />{" "}
            {t("正在听写 · 再点一次结束", "Listening · click again to finish")}
            <button onClick={cancelDictation}>
              {t("取消听写", "Cancel dictation")}
            </button>
          </span>
        )}
        <div
          className="dock-row"
          ref={toolbar}
          onFocusCapture={(e) => focus(e.target.dataset.key || "")}
          onBlurCapture={() => focus("")}
        >
          <div className="dock-left">
            {!hidden("attach") && (
              <button
                data-key="attach"
                disabled={cannotAttach}
                title={attachLabel}
                aria-label={attachLabel}
                onClick={attach}
              >
                <Plus />
              </button>
            )}
            {!hidden("access") &&
              toggle(
                "access",
                t("权限设置", "Permissions"),
                <>
                  {readOnly ? <Hand /> : <ShieldCheck />}
                  <span>{scope}</span>
                  <ChevronDown />
                </>,
                {
                  className: "dock-picker access-trigger",
                  "data-key": "access",
                },
              )}
            {(overflow.length > 0 || popup === "more" || focused === "more") &&
              toggle("more", t("更多操作", "More actions"), <Ellipsis />, {
                "data-key": "more",
              })}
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
            {!hidden("usage") &&
              toggle(
                "usage",
                t("上下文用量", "Context usage") + " · " + percentage,
                usage ? <Meter usage={usage} /> : <Info />,
                { "data-key": "usage" },
              )}
            {!hidden("mic") && (
              <button
                data-key="mic"
                disabled={busy || picking}
                title={mic}
                aria-label={mic}
                aria-pressed={recording}
                onClick={dictate}
              >
                <Mic />
              </button>
            )}
            <button
              type="button"
              className={"prime dock-primary" + (running ? " is-running" : "")}
              aria-label={status}
              title={status}
              aria-disabled={blocked}
              aria-busy={busy || stopping}
              onMouseDown={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.repeat && (e.key === "Enter" || e.key === " "))
                  e.preventDefault();
              }}
              onClick={(e) => {
                if (blocked || e.detail > 1 || composing.current) return;
                open("");
                field.current.focus({ preventScroll: true });
                if (running) void interrupt();
                else void send();
              }}
            >
              {busy || stopping ? (
                <LoaderCircle />
              ) : running ? (
                <Square fill="currentColor" />
              ) : (
                <ArrowUp />
              )}
            </button>
          </div>
        </div>
        {panel(
          "more",
          overflow.map(([key, , label]) => (
            <button
              key={key}
              onClick={controls[key]}
              disabled={
                key === "attach"
                  ? cannotAttach
                  : key === "mic" && (busy || picking)
              }
            >
              {label}
            </button>
          )),
        )}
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
                    : t(
                        "按需请求工具权限",
                        "Ask for tool permissions as needed",
                      )}
                  {permission === p && <Check />}
                </button>
              ))
            ) : (
              <p>
                {scope} · {t("变更需重新拟稿", "Change in a new draft")}
              </p>
            )}
            {(roots ?? w.roots ?? []).map((d) => (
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
              <strong>{t("会话智能体与模型", "Agent and model")}</strong>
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
                  "发送后沿用本次选择。",
                  "This selection applies to the conversation.",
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
                  "新对话可更换智能体和模型。",
                  "Choose a different agent or model in a new chat.",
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
      {directories ||
        (!!roots?.length && (
          <div className="dock-workspace">
            {roots.map((path) => (
              <span title={path} key={path}>
                {path.split(/[\\/]/).filter(Boolean).at(-1) || path}
              </span>
            ))}
          </div>
        ))}
    </>
  );
}
