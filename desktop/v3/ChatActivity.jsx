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
import AgentIcon from "./AgentIcon.jsx";
import { validateAnswer } from "./decisions.mjs";
import {
  activeQuestion,
  canDiscardReply,
  canResume,
  pendingReply,
  shortcut,
  unconfirmed,
} from "./composer-state.mjs";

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
        {w.nativeVersion >= 2 &&
          w.dispatch === "prepared" &&
          !pendingReply(w) && (
            <details>
              <summary>{t("另开会话", "New session")}</summary>
              <p>
                {t(
                  "按下方所选配置仅发送本条原文和附件，不转交旧对话。",
                  "Send only this message and its attachments with the selected configuration.",
                )}
              </p>
              <button disabled={busy} onClick={() => act("newSession")}>
                {t("新开会话并发送", "Start new session and send")}
              </button>
            </details>
          )}
        {(w.dispatch === "prepared" || !w.queue?.length) && (
          <button disabled={busy} onClick={() => act("resume")}>
            {w.dispatch === "prepared"
              ? t("重新发送", "Retry send")
              : t("继续对话", "Resume chat")}
          </button>
        )}
        {canDiscardReply(w) && (
          <button disabled={busy} onClick={() => act("discardReply")}>
            {t("取消发送", "Cancel send")}
          </button>
        )}
      </div>
    );
  if (w.status === "waiting" && w.phase === "chat" && !w.question?.manualOnly)
    return (
      <div className="turn-state">
        <span role="status">
          {t("已回复，可继续对话", "Replied. You can continue chatting.")}
        </span>
        {w.dispatch === "settled" &&
          !w.queue?.length &&
          (w.nativeVersion >= 2 &&
          typeof window !== "undefined" &&
          window.patrick?.markComplete ? (
            w.delivery?.canMark !== false && (
              <button disabled={busy} onClick={() => act("complete")}>
                {t("标记完成", "Mark complete")}
              </button>
            )
          ) : (
            <button disabled={busy} onClick={() => act("review")}>
              {t("提交验收", "Submit for review")}
            </button>
          ))}
      </div>
    );
  if (w.status === "active")
    return (
      <div className="turn-state" role="status">
        <AgentIcon agent={w.agent} />
        {w.agent} · {t("执行中", "Working")}
      </div>
    );
  return null;
}

function QueuedItem({ item, index, act, busy, en, editor, queueEdit, w }) {
  const edit = queueEdit?.id === item.id ? queueEdit.text : null;
  const set = (text) =>
    editor.editQueue(text == null ? null : { id: item.id, text });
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
            <span>{item.text}</span>
            {item.requestedConfig && (
              <small>
                <AgentIcon agent={item.requestedConfig.agent} size={14} />{" "}
                {item.requestedConfig.agent} · {item.requestedConfig.model}
              </small>
            )}
            {item.error && <small>{item.error}</small>}
            {item.attachments?.map((a, i) => (
              <small key={i}>{a.name}</small>
            ))}
          </div>
          {w.nativeVersion >= 2 && !activeQuestion(w) && (
            <button
              disabled={busy || item.dispatch === "unknown"}
              onClick={() => act("sendNow", { queueId: item.id })}
            >
              {item.error
                ? t("重试", "Retry")
                : w.status === "active"
                  ? t("中断并发送", "Interrupt and send")
                  : t("立即发送", "Send now")}
            </button>
          )}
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

function QuestionForm({ q, answer, busy, t }) {
  const [values, set] = useState({});
  function change(f, value) {
    const next = { ...values };
    if (value == null || value === "") delete next[f.name];
    else {
      next[f.name] = value;
      if (f.other) delete next[f.other];
      if (f.companionOf) delete next[f.companionOf];
    }
    set(next);
  }
  let valid = true;
  try {
    validateAnswer(q, { values });
  } catch {
    valid = false;
  }
  return (
    <form
      className="question-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) answer({ values });
      }}
    >
      {q.fields.map((f) => {
        const v = values[f.name],
          numeric = ["number", "integer"].includes(f.type);
        const options = f.options ?? [];
        const custom = options.length > 0 && f.allowText && !f.other;
        return (
          <fieldset key={f.name} disabled={busy}>
            <legend>
              {f.title}
              {f.required ? " *" : ""}
            </legend>
            {f.description && <small>{f.description}</small>}
            {f.type === "array" ? (
              options.map((o) => (
                <label key={o.id}>
                  <input
                    type="checkbox"
                    checked={!!v?.includes(o.id)}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...(v ?? []), o.id]
                        : v.filter((id) => id !== o.id);
                      change(f, next.length ? next : null);
                    }}
                  />
                  {o.label} {o.description}
                </label>
              ))
            ) : options.length || f.type === "boolean" ? (
              <>
                <select
                  aria-label={f.title}
                  value={typeof v === "object" ? "" : (v ?? "")}
                  onChange={(e) =>
                    change(
                      f,
                      f.type === "boolean" &&
                        !options.length &&
                        e.target.value !== ""
                        ? e.target.value === "true"
                        : e.target.value,
                    )
                  }
                >
                  <option value="">{t("请选择", "Choose")}</option>
                  {options.length ? (
                    options.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label} {o.description}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="true">{t("是", "Yes")}</option>
                      <option value="false">{t("否", "No")}</option>
                    </>
                  )}
                </select>
                {custom && (
                  <input
                    aria-label={f.title + " · " + t("自填", "Other")}
                    placeholder={t("或输入自己的回答", "Or type your answer")}
                    value={v?.text ?? ""}
                    onChange={(e) =>
                      change(
                        f,
                        e.target.value ? { text: e.target.value } : null,
                      )
                    }
                  />
                )}
              </>
            ) : (
              <input
                aria-label={f.title}
                type={numeric ? "number" : "text"}
                min={f.minimum}
                max={f.maximum}
                step={f.type === "integer" ? 1 : "any"}
                maxLength={f.maxLength ?? 65536}
                value={v?.text ?? v ?? ""}
                onChange={(e) =>
                  change(
                    f,
                    e.target.value === ""
                      ? null
                      : numeric
                        ? e.target.valueAsNumber
                        : q.method === "item/tool/requestUserInput"
                          ? { text: e.target.value }
                          : e.target.value,
                  )
                }
              />
            )}
          </fieldset>
        );
      })}
      <button type="submit" className="prime" disabled={!valid || busy}>
        {t("提交全部回答", "Submit answers")}
      </button>
    </form>
  );
}

function QuestionGrant({ w, q, call, notice, t, busy }) {
  const [selected, set] = useState([]),
    [session, scope] = useState(false),
    [saving, save] = useState(false);
  async function grant(denied = false, revoke = false) {
    save(true);
    try {
      await call("questionGrant", {
        id: w.id,
        generation: w.generation,
        questionId: q.id,
        revision: q.revision,
        step: q.step ?? 0,
        expectedRev: w.rev,
        purposes: revoke ? [] : selected,
        scope: session ? "session" : "question",
        denied,
        revoke,
      });
    } catch (error) {
      notice(error.message);
    } finally {
      save(false);
    }
  }
  return (
    <>
      {!!q.grants?.length && (
        <details className="question-grant">
          <summary>{t("查看并允许", "Review and allow")}</summary>
          {q.grants.map((g) => (
            <section key={g.token}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(g.purpose)}
                  onChange={(e) =>
                    set(
                      e.target.checked
                        ? [...selected, g.purpose]
                        : selected.filter((x) => x !== g.purpose),
                    )
                  }
                />
                {
                  {
                    analysis: t("判读本题", "Analyze question"),
                    search: t("公开搜索", "Public search"),
                    reference: t("引用结论", "Share conclusion"),
                  }[g.purpose]
                }
              </label>
              <small>
                <AgentIcon agent={g.recipient} size={14} /> {g.recipient} ·{" "}
                {g.accountRef} · {g.model} ·{" "}
                {new Date(g.expiresAt).toLocaleString()} · {g.revokeAt}
              </small>
              <pre>{JSON.stringify(g.material, null, 2)}</pre>
            </section>
          ))}
          <label>
            <input
              type="checkbox"
              checked={session}
              onChange={(e) => scope(e.target.checked)}
            />
            {t(
              "扩至本次会话（默认仅本题）",
              "Extend to this session (question only by default)",
            )}
          </label>
          <button
            disabled={busy || saving || !selected.length}
            onClick={() => grant()}
          >
            {t("允许所选项", "Allow selected")}
          </button>
          <button disabled={busy || saving} onClick={() => grant(true)}>
            {t("拒绝，直接回答", "Decline and reply")}
          </button>
        </details>
      )}
      {w.questionGrants?.some((g) => g.expiresAt > Date.now()) && (
        <button disabled={busy || saving} onClick={() => grant(false, true)}>
          {t("撤回授权", "Revoke access")}
        </button>
      )}
    </>
  );
}

function Request({ w, question, act, busy, en, call, notice }) {
  const { q, rpc, permission, form } = question;
  const [deferred, defer] = useState(false);
  const t = (zh, english) => (en ? english : zh);
  const answer = (data) => act(rpc ? "answer" : "reply", data);
  const card = !permission && !form && (q.options?.length > 0 || q.research);
  const title = permission
    ? t("工具权限请求", "Tool permission")
    : card
      ? t("需要你决定", "Your decision")
      : t("智能体提问", "Agent question");
  if (card && deferred)
    return (
      <button onClick={() => defer(false)}>
        {t("继续决定", "Continue decision")}
      </button>
    );
  if (
    !rpc &&
    !card &&
    !q.grants?.length &&
    !q.note &&
    !q.researching &&
    !w.questionGrants?.length
  )
    return null;
  return (
    <article
      className={
        "native-request " +
        (permission
          ? "approval"
          : card
            ? "decision-card outgoing"
            : "manual-request")
      }
      aria-label={title}
    >
      <div className="tray-title">
        {permission ? <ShieldQuestion /> : <MessageCircleQuestion />}
        <span role="heading" aria-level={3}>
          {title}
        </span>
        {card && (
          <button disabled={busy} onClick={() => defer(true)}>
            {t("稍后决定", "Decide later")}
          </button>
        )}
        {q.recommendation && <span>{q.recommendation}</span>}
        <i />
        <button disabled={busy} onClick={() => answer({ cancelled: true })}>
          {t("取消请求", "Cancel request")}
        </button>
      </div>
      <div className="request-content">
        {(rpc || q.fromResult) && <strong>{q.title}</strong>}
        {q.detail && <pre>{q.detail}</pre>}
        {permission && (
          <small>
            {[q.tool, q.directory, q.risk]
              .filter((v) => typeof v === "string")
              .join(" · ")}{" "}
            {t(
              "请用下方选项处理权限。输入文字不会授权。",
              "Typed text cannot grant permission.",
            )}
          </small>
        )}
        {!permission && (
          <>
            {q.researching && (
              <small role="status">
                {t(
                  "正在比较三种方案，仍可直接回复。",
                  "Comparing approaches. You can answer now.",
                )}
              </small>
            )}
            {q.note && <small>{q.note}</small>}
            <QuestionGrant
              key={q.grants?.[0]?.token ?? q.id}
              {...{ w, q, call, notice, t, busy }}
            />
            {q.research && (
              <details className="research-details">
                <summary>
                  {t("查看全部做法与依据", "All approaches and sources")}
                </summary>
                {q.research.candidates?.map((r) => (
                  <p key={r.title}>
                    {r.title} · {r.source} · {r.quote} · {r.counterevidence} ·{" "}
                    {r.unknown}
                  </p>
                ))}
                {q.research.eliminated?.map((r) => (
                  <p key={r.title}>
                    {r.title} · {r.reason}
                  </p>
                ))}
                {q.internet?.sources?.map((r) => (
                  <p key={r.key}>
                    {r.title} · {r.url} · {r.excerpt}
                  </p>
                ))}
              </details>
            )}
          </>
        )}
        {!permission && form ? (
          <QuestionForm {...{ q, answer, busy, t }} />
        ) : (
          <div className={card ? "choices" : "request-options"}>
            {q.options?.map((o, i) => (
              <button
                key={o.id}
                disabled={busy}
                aria-label={
                  (permission ? "" : t("选择", "Choose ")) +
                  (o.label ?? o.title)
                }
                onClick={() => answer({ optionId: o.id })}
              >
                <span>
                  {card && String.fromCharCode(65 + i) + "　"}
                  <strong>{o.label ?? o.title}</strong>
                </span>
                {o.description && <small>{o.description}</small>}
                {!permission && o.pros?.length > 0 && (
                  <small>
                    {t("优点　", "Pros ")}
                    {o.pros.join(" · ")}
                  </small>
                )}
                {!permission && o.cons?.length > 0 && (
                  <small className="cost">
                    {t("缺点　", "Cons ")}
                    {o.cons.join(" · ")}
                  </small>
                )}
                {!permission && o.source && <small>{o.source}</small>}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

export function ChatTray({
  w,
  act,
  busy,
  en,
  editor,
  queueEdit,
  call,
  notice,
}) {
  const closed = !["waiting", "active", "paused"].includes(w.status);
  const question = activeQuestion(w);
  return (
    <>
      {question && !question.q.manualOnly && (
        <Request
          key={question.key}
          {...{ w, question, act, busy, en, call, notice }}
        />
      )}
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
                  {...{ item, index, act, en, editor, queueEdit, w }}
                  busy={busy || unconfirmed(w)}
                />
              ),
            )}
          </ol>
        </section>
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
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance > 4) follow.current = false;
    else if (el.scrollTop >= (editor.reading?.top ?? 0)) follow.current = true;
    editor.reading = { top: el.scrollTop, follow: follow.current };
    setAway(distance > 48);
  }
  function latest() {
    const el = scroll.current;
    follow.current = true;
    if (el) el.scrollTop = el.scrollHeight;
    remember();
  }
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    el.scrollTop = follow.current
      ? el.scrollHeight
      : (editor.reading?.top ?? 0);
    const selected = () => {
      const selection = window.getSelection();
      return !selection?.isCollapsed && el.contains(selection?.anchorNode);
    };
    const freeze = () => {
      if (selected()) follow.current = false;
    };
    document.addEventListener("selectionchange", freeze);
    const resize = new ResizeObserver(() => {
      if (follow.current && !selected()) el.scrollTop = el.scrollHeight;
      else setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 48);
    });
    resize.observe(el);
    resize.observe(el.firstElementChild);
    return () => {
      resize.disconnect();
      document.removeEventListener("selectionchange", freeze);
    };
  }, [editor, draftMode]);
  return { scroll, follow, away, latest, remember };
}
