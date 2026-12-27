import { useState, useRef, useLayoutEffect, useSyncExternalStore } from "react";
import {
  Check,
  CircleAlert,
  CircleCheck,
  Clock3,
  ListOrdered,
  MessageCircleQuestion,
  Pencil,
  ShieldQuestion,
  Trash2,
  X,
} from "lucide-react";
import { canResume, shortcut, unconfirmed } from "./composer-state.mjs";

export function deliveryLabel(w, en) {
  if (w.native !== true) return;
  if (unconfirmed(w)) {
    if (w.status === "stopped")
      return en ? "Delivery unconfirmed" : "送达未确认";
    return en ? "Checking delivery" : "正在核对送达";
  }
  if (w.status === "paused" && w.dispatch === "prepared")
    return en ? "Not sent" : "尚未发出";
  return {
    prepared: en ? "Saved locally" : "本机已记录",
    writing: en ? "Sending" : "发送中",
    accepted: en ? "Received by agent" : "智能体已接收",
    settled: en ? "Turn ended" : "本轮已结束",
  }[w.dispatch];
}

function Tool({ tool, en }) {
  const done = ["done", "completed", "success", "succeeded"].includes(
    tool.status,
  );
  const failed = ["failed", "error", "denied"].includes(tool.status);
  const Status = done ? CircleCheck : failed ? CircleAlert : Clock3;
  const status =
    {
      running: en ? "Running" : "执行中",
      pending: en ? "Pending" : "等待执行",
      in_progress: en ? "Running" : "执行中",
      inProgress: en ? "Running" : "执行中",
      cancelled: en ? "Cancelled" : "已取消",
      denied: en ? "Denied" : "已拒绝",
    }[tool.status] ??
    (done
      ? en
        ? "Done"
        : "已完成"
      : failed
        ? en
          ? "Failed"
          : "失败"
        : tool.status);
  const label = (
    <>
      <Status
        aria-hidden="true"
        className={done ? "tool-ok" : failed ? "tool-error" : ""}
      />
      <span>{tool.title}</span>
      <span>{status}</span>
    </>
  );
  return tool.detail ? (
    <details>
      <summary>{label}</summary>
      <pre>{tool.detail}</pre>
    </details>
  ) : (
    <div>{label}</div>
  );
}

export function Tools({ tools, en }) {
  if (!tools?.length) return null;
  return (
    <div className="chat-tools" aria-label={en ? "Tool activity" : "工具活动"}>
      {tools.map((tool) => (
        <Tool key={tool.id} tool={tool} en={en} />
      ))}
    </div>
  );
}

export function NativeActions({ w, act, busy, en }) {
  const t = (zh, english) => (en ? english : zh);
  if (w.status === "stopped") return null;
  if (unconfirmed(w))
    return (
      <div className="turn-state uncertain">
        <span role="status">
          {t(
            "送达未确认，请先核对原会话。放弃跟踪会保留原话和未发队列，不会重发或撤销已执行的操作。",
            "Delivery is unconfirmed. Check the original session. Ending tracking keeps the original and queue, without resending or undoing actions.",
          )}
        </span>
        {w.uncertain && w.status === "paused" && (
          <button disabled={busy} onClick={() => act("abandon")}>
            {t("放弃跟踪", "Stop tracking")}
          </button>
        )}
      </div>
    );
  if (w.status === "paused")
    return (
      <div className="turn-state">
        <span role="status">
          {w.dispatch === "prepared"
            ? t(
                "本轮尚未发出，原文已保留。",
                "Not sent. Your message is saved.",
              )
            : t(
                "本轮已暂停，未发送的内容已保留。",
                "Paused. Unsent messages are saved.",
              )}
        </span>
        {(w.dispatch === "prepared" || !w.queue?.length) && (
          <button disabled={busy} onClick={() => act("resume")}>
            {w.dispatch === "prepared"
              ? t("重新发送", "Retry send")
              : t("继续对话", "Resume chat")}
          </button>
        )}
      </div>
    );
  if (w.status === "waiting" && w.phase === "chat")
    return (
      <div className="turn-state">
        <span role="status">
          {t("已回复，可继续对话", "Replied. You can continue chatting.")}
        </span>
        {w.dispatch === "settled" && !w.queue?.length && (
          <button disabled={busy} onClick={() => act("review")}>
            {t("提交验收", "Submit for review")}
          </button>
        )}
      </div>
    );
  if (w.status === "active")
    return (
      <div className="turn-state" role="status">
        {w.agent} · {t("执行中", "Working")}
      </div>
    );
  return null;
}

function QueuedItem({ item, index, act, busy, en }) {
  const [edit, set] = useState(null);
  const t = (zh, english) => (en ? english : zh);
  async function save() {
    if (edit?.trim() && (await act("edit", { queueId: item.id, text: edit })))
      set(null);
  }
  return (
    <li>
      <span>{index + 1}</span>
      {edit == null ? (
        <>
          <div className="queued-text" tabIndex={0}>
            {item.text}
            {item.attachments?.map((a, i) => (
              <small key={i}>{a.name}</small>
            ))}
          </div>
          <button
            disabled={busy}
            aria-label={
              t("编辑排队消息 ", "Edit queued message ") + (index + 1)
            }
            onClick={() => set(item.text)}
          >
            <Pencil />
            {t("编辑", "Edit")}
          </button>
          <button
            disabled={busy}
            aria-label={
              t("移除排队消息 ", "Remove queued message ") + (index + 1)
            }
            onClick={() => act("remove", { queueId: item.id })}
          >
            <Trash2 />
            {t("移除", "Remove")}
          </button>
        </>
      ) : (
        <>
          <textarea
            aria-label={t("编辑排队消息", "Edit queued message")}
            rows={1}
            autoFocus
            value={edit}
            maxLength={65536}
            readOnly={busy}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.stopPropagation();
                set(null);
              } else if (shortcut(e.nativeEvent)) {
                e.preventDefault();
                void save();
              }
            }}
          />
          <button disabled={busy || !edit.trim()} onClick={save}>
            <Check />
            {t("保存", "Save")}
          </button>
          <button disabled={busy} onClick={() => set(null)}>
            <X />
            {t("取消", "Cancel")}
          </button>
        </>
      )}
    </li>
  );
}

function Request({ request, act, busy, en, attached }) {
  const permission = request.kind === "permission";
  const t = (zh, english) => (en ? english : zh);
  const title = permission
    ? t("工具权限请求", "Tool permission")
    : t("智能体提问", "Agent question");
  return (
    <section className="native-request" aria-label={title}>
      <div className="tray-title">
        {permission ? <ShieldQuestion /> : <MessageCircleQuestion />}
        {title}
        <i />
        <button
          disabled={busy}
          onClick={() => act("answer", { cancelled: true })}
        >
          {t("取消请求", "Cancel request")}
        </button>
      </div>
      <div className="request-content" tabIndex={0}>
        <strong>{request.title}</strong>
        {request.detail && <pre>{request.detail}</pre>}
        <div className="request-options">
          {request.options?.map((o) => (
            <button
              key={o.id}
              disabled={busy}
              onClick={() => act("answer", { optionId: o.id })}
            >
              {o.label}
              {o.description && <small>{o.description}</small>}
            </button>
          ))}
        </div>
        <small>
          {permission
            ? t(
                "请用上方选项处理权限。输入文字不会授权。",
                "Use the options above. Typed text cannot grant permission.",
              )
            : request.allowText === true
              ? attached
                ? t(
                    "回答不能附带文件，请先移除附件。",
                    "Remove attachments before answering.",
                  )
                : t(
                    "也可在下方输入原文作答。",
                    "You can also type your answer below.",
                  )
              : t(
                  "此问题只能选择上方选项。",
                  "Choose one of the provided options.",
                )}
        </small>
      </div>
    </section>
  );
}

export function ChatTray({ w, act, busy, en, attached }) {
  const closed = !["waiting", "active", "paused"].includes(w.status);
  const request =
    w.status === "waiting" &&
    w.phase === "request" &&
    !unconfirmed(w) &&
    w.request;
  return (
    <>
      {!!w.queue?.length && (
        <section
          className="chat-queue"
          aria-label={en ? "Queued messages" : "排队消息"}
        >
          <div className="tray-title">
            <ListOrdered />
            {w.status === "active"
              ? en
                ? "Queued"
                : "排队中"
              : en
                ? "Unsent"
                : "未发送"}{" "}
            · {w.queue.length}
            <i />
            {canResume(w) &&
              !(w.status === "paused" && w.dispatch === "prepared") && (
                <button disabled={busy} onClick={() => act("resume")}>
                  {en ? "Resume queue" : "恢复队列"}
                </button>
              )}
          </div>
          <ol>
            {w.queue.map((item, index) =>
              closed ? (
                <li key={item.id}>
                  <span>{index + 1}</span>
                  <div className="queued-text" tabIndex={0}>
                    {item.text}
                  </div>
                </li>
              ) : (
                <QueuedItem
                  key={item.id}
                  {...{ item, index, act, en }}
                  busy={busy || unconfirmed(w)}
                />
              ),
            )}
          </ol>
        </section>
      )}
      {request && (
        <Request key={request.id} {...{ request, act, busy, en, attached }} />
      )}
    </>
  );
}

export function useEditor(editor, w) {
  const snapshot = useSyncExternalStore(
    editor.subscribe,
    editor.snapshot,
    editor.snapshot,
  );
  useLayoutEffect(() => {
    editor.observe(w);
    if (
      editor.partial?.generation !== w.generation ||
      (w.status === "waiting" && w.phase !== "request") ||
      w.status === "done" ||
      w.messages?.at(-1)?.incomplete
    )
      delete editor.partial;
  }, [w, editor, snapshot.busy, snapshot.stopping]);
  return snapshot;
}

export function useReadingPosition(editor, draftMode) {
  const scroll = useRef(null);
  const follow = useRef(editor.reading?.follow ?? true);
  const [away, setAway] = useState(!follow.current);
  function remember() {
    const el = scroll.current;
    if (!el) return;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    editor.reading = { top: el.scrollTop, follow: follow.current };
    setAway(!follow.current);
  }
  function latest() {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
    remember();
  }
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    el.scrollTop = follow.current
      ? el.scrollHeight
      : (editor.reading?.top ?? 0);
    const resize = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    resize.observe(el);
    resize.observe(el.firstElementChild);
    return () => resize.disconnect();
  }, [editor, draftMode]);
  return { scroll, follow, away, latest, remember };
}
