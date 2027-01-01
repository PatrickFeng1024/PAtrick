import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleStop,
  Clock3,
  CornerDownRight,
  ListEnd,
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

export function isPatrickDecisionCard(q) {
  return !!(
    q &&
    (q.recommendation ||
      q.research ||
      q.researching ||
      q.grants?.length ||
      q.options?.some((o) => o.pros?.length || o.cons?.length))
  );
}

export function promptReplacesComposer(w, promptCollapsed, typingCustom) {
  const current = activeQuestion(w);
  if (!current || current.q.manualOnly || promptCollapsed) return false;
  const { q, rpc, permission, form } = current;
  if (!rpc) return false;
  if (permission || form) return true;
  if (isPatrickDecisionCard(q)) return false;
  if (q.options?.length > 0 && (!q.allowText || !typingCustom)) return true;
  return false;
}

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

export function Tools({ tools, active = false, en }) {
  const [open, setOpen] = useState(false);
  const hasTools = !!tools?.length;
  if (!hasTools && !active) return null;
  if (!hasTools) {
    return (
      <div className="chat-tools" aria-label={en ? "Working" : "正在思考"}>
        <div
          className="tool-run-trigger"
          data-native-chat-tool-run-state="live"
          role="status"
        >
          <span className="tool-run-label">
            {en ? "Thinking…" : "正在思考…"}
          </span>
        </div>
      </div>
    );
  }
  const live =
    active &&
    tools.some((t) =>
      ["running", "pending", "in_progress", "inProgress"].includes(t.status),
    );
  const failed = tools.some((t) =>
    ["failed", "error", "denied"].includes(t.status),
  );
  const summary =
    tools.length === 1
      ? tools[0].title
      : live
        ? en
          ? `Running ${tools.length} tools…`
          : `正在运行 ${tools.length} 项工具…`
        : en
          ? `${tools.length} tool calls`
          : `${tools.length} 项工具调用`;
  return (
    <div className="chat-tools" aria-label={en ? "Tool activity" : "工具活动"}>
      <button
        type="button"
        className="tool-run-trigger"
        data-native-chat-tool-run-state={live ? "live" : "settled"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-run-label">{summary}</span>
        {!live &&
          (failed ? (
            <CircleAlert className="tool-error" aria-hidden="true" />
          ) : (
            <Check className="tool-ok" aria-hidden="true" />
          ))}
        <ChevronRight className="tool-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="tool-run-members">
          {tools.map((tool) => (
            <Tool key={tool.id} tool={tool} en={en} />
          ))}
        </div>
      )}
    </div>
  );
}

export function MessageRail({ items, scroll, follow, en }) {
  const [active, setActive] = useState(() => Math.max(0, items.length - 1));
  const [hover, setHover] = useState(-1);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const onScroll = () => {
      const nodes = [
        ...el.querySelectorAll(".chat-column .chat-message.outgoing.user"),
      ];
      if (!nodes.length) return;
      const mid =
        el.getBoundingClientRect().top + el.getBoundingClientRect().height * 0.4;
      let best = 0;
      let dist = Infinity;
      nodes.forEach((node, i) => {
        const d = Math.abs(node.getBoundingClientRect().top - mid);
        if (d < dist) {
          dist = d;
          best = i;
        }
      });
      setActive(best);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, [scroll, items.length]);
  const jump = (i) => {
    const el = scroll.current;
    const node = el?.querySelectorAll(
      ".chat-column .chat-message.outgoing.user",
    )[i];
    if (!node) return;
    follow.current = false;
    setActive(i);
    node.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const label = (m) =>
    (m.body ?? m.text ?? "").trim().split(/\r?\n/, 1)[0].slice(0, 48) ||
    (en ? "Message" : "消息");
  return (
    <div
      className="chat-rail"
      role="toolbar"
      aria-label={en ? "Your messages" : "已发消息"}
      onKeyDown={(e) => {
        if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
        const buttons = [...e.currentTarget.querySelectorAll("button")];
        const idx = buttons.indexOf(document.activeElement);
        if (idx < 0) return;
        e.preventDefault();
        const next =
          e.key === "ArrowDown"
            ? Math.min(buttons.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        buttons[next]?.focus();
      }}
    >
      {items.map((m, i) => (
        <button
          key={m.id ?? m.index ?? i}
          type="button"
          className="rail-tick"
          aria-label={label(m)}
          aria-current={i === active ? "true" : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(-1)}
          onFocus={() => setHover(i)}
          onBlur={() => setHover(-1)}
          onClick={() => jump(i)}
        >
          {hover === i && <span className="rail-preview">{label(m)}</span>}
        </button>
      ))}
    </div>
  );
}

export function NativeActions({ w, act, busy, en }) {
  const t = (zh, english) => (en ? english : zh);
  if (w.status === "stopped") return null;
  if (unconfirmed(w))
    return (
      <div className="turn-state is-notice uncertain">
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
      <div className="turn-state is-notice">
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
  if (w.status === "waiting" && w.phase === "chat" && !w.question?.manualOnly) {
    const canAct = w.dispatch === "settled" && !w.queue?.length;
    if (!canAct) return null;
    const useComplete =
      w.nativeVersion >= 2 &&
      typeof window !== "undefined" &&
      window.patrick?.markComplete;
    if (useComplete && w.delivery?.canMark === false) return null;
    return (
      <div className="turn-state">
        {useComplete ? (
          <button disabled={busy} onClick={() => act("complete")}>
            {t("标记完成", "Mark complete")}
          </button>
        ) : (
          <button disabled={busy} onClick={() => act("review")}>
            {t("提交验收", "Submit for review")}
          </button>
        )}
      </div>
    );
  }
  return null;
}

function QueuedItem({
  item,
  index,
  act,
  busy,
  en,
  editor,
  queueEdit,
  w,
  steerPreview,
}) {
  const [expanded, setExpanded] = useState(false);
  const edit = queueEdit?.id === item.id ? queueEdit.text : null;
  const set = (text) =>
    editor.editQueue(text == null ? null : { id: item.id, text });
  const t = (zh, english) => (en ? english : zh);
  const canExpand =
    typeof item.text === "string" &&
    (item.text.includes("\n") || item.text.length > 60);
  async function save() {
    if (edit?.trim() && (await act("edit", { queueId: item.id, text: edit })))
      set(null);
  }
  return (
    <li
      className="queued-item"
      data-steer-preview={steerPreview ? "true" : undefined}
    >
      {item.error ? (
        <CircleAlert className="queued-icon is-error" aria-hidden="true" />
      ) : (
        <ListEnd className="queued-icon" aria-hidden="true" />
      )}
      {edit == null ? (
        <>
          <div className={"queued-main" + (expanded ? " is-expanded" : "")}>
            <div className="queued-text" tabIndex={0}>
              {item.text}
            </div>
            {(item.requestedConfig || item.error || item.attachments?.length > 0) && (
              <div className="queued-badges">
                {item.requestedConfig && (
                  <span className="queued-badge">
                    <AgentIcon agent={item.requestedConfig.agent} size={12} />{" "}
                    {item.requestedConfig.agent} · {item.requestedConfig.model}
                  </span>
                )}
                {item.attachments?.length > 0 && (
                  <span className="queued-badge">
                    {item.attachments.map((a) => a.name).join(", ")}
                  </span>
                )}
                {item.error && (
                  <span className="queued-badge is-error">{item.error}</span>
                )}
              </div>
            )}
          </div>
          {canExpand && (
            <button
              type="button"
              className="queued-expand"
              aria-label={
                expanded
                  ? t("收起排队消息", "Collapse queued message")
                  : t("展开排队消息", "Expand queued message")
              }
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              <ChevronRight />
            </button>
          )}
          <div className="queued-actions">
            <button
              type="button"
              className="queued-tool"
              disabled={busy}
              aria-label={
                t("编辑排队消息 ", "Edit queued message ") + (index + 1)
              }
              title={t("编辑", "Edit")}
              onClick={() => set(item.text)}
            >
              <Pencil />
            </button>
            <button
              type="button"
              className="queued-tool"
              disabled={busy}
              aria-label={
                t("移除排队消息 ", "Remove queued message ") + (index + 1)
              }
              title={t("移除", "Remove")}
              onClick={() => act("remove", { queueId: item.id })}
            >
              <Trash2 />
            </button>
          </div>
          {w.nativeVersion >= 2 && !activeQuestion(w) && (
            <button
              type="button"
              className="queued-send-now"
              data-queued-message-send
              disabled={busy || item.dispatch === "unknown"}
              onClick={() => act("sendNow", { queueId: item.id })}
            >
              {w.status === "active" ? <CircleStop /> : <CornerDownRight />}
              {item.error
                ? t("重试", "Retry")
                : w.status === "active"
                  ? t("中断并发送", "Interrupt & send")
                  : t("立即发送", "Send now")}
            </button>
          )}
        </>
      ) : (
        <div className="queued-edit-box">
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
          <div className="queued-edit-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => set(null)}
            >
              <X />
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              className="is-save"
              disabled={busy || !edit.trim()}
              onClick={save}
            >
              <Check />
              {t("保存", "Save")}
            </button>
          </div>
        </div>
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

function splitRecommended(raw, en) {
  const match = /\s*(?:\(Recommended\)|（推荐）)\s*$/i.exec(raw ?? "");
  if (!match) return { text: raw, recommended: false };
  return {
    text: raw.slice(0, match.index).trim(),
    recommended: true,
    badge: en ? "Recommended" : "推荐",
  };
}

function Request({
  w,
  question,
  act,
  busy,
  en,
  call,
  notice,
  promptCollapsed = false,
  setPromptCollapsed,
  typingCustom = false,
  setTypingCustom,
}) {
  const { q, rpc, permission, form } = question;
  const [deferred, defer] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const t = (zh, english) => (en ? english : zh);
  const answer = (data) => act(rpc ? "answer" : "reply", data);
  const isDecision = !permission && !form && isPatrickDecisionCard(q);
  const isOrcaCard =
    rpc &&
    !isDecision &&
    (permission || form || q.options?.length > 0);
  const isSlimPrompt =
    rpc && !isDecision && !permission && !form && !q.options?.length;
  const title = permission
    ? q.title || t("工具权限请求", "Tool permission")
    : isDecision
      ? t("需要你决定", "Your decision")
      : t("智能体提问", "Agent question");

  useEffect(() => {
    if (!isOrcaCard || permission || form || promptCollapsed || typingCustom)
      return;
    const onKey = (e) => {
      if (
        busy ||
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        !/^[1-9]$/.test(e.key)
      )
        return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          (target.tagName === "TEXTAREA" &&
            !target.closest('.composer[data-dock-hidden="true"]')))
      )
        return;
      const opt = q.options?.[Number(e.key) - 1];
      if (!opt) return;
      e.preventDefault();
      void answer({ optionId: opt.id });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOrcaCard, permission, form, promptCollapsed, typingCustom, busy, q.options]);

  if (isDecision && deferred)
    return (
      <button onClick={() => defer(false)}>
        {t("继续决定", "Continue decision")}
      </button>
    );
  if (
    !rpc &&
    !isDecision &&
    !q.grants?.length &&
    !q.note &&
    !q.researching &&
    !w.questionGrants?.length
  )
    return null;

  if (isOrcaCard && promptCollapsed) {
    return (
      <article
        className="native-request prompt-strip"
        aria-label={permission ? t("工具权限请求", "Tool permission") : title}
      >
        <span className="prompt-strip-title">{q.title || title}</span>
        <button
          type="button"
          aria-label={t("展开请求", "Expand request")}
          title={t("展开请求", "Expand request")}
          onClick={() => setPromptCollapsed?.(false)}
        >
          <ChevronUp />
        </button>
        <button
          type="button"
          aria-label={t("取消请求", "Cancel request")}
          title={t("取消请求", "Cancel request")}
          disabled={busy}
          onClick={() => answer({ cancelled: true })}
        >
          <X />
        </button>
      </article>
    );
  }

  if (isDecision) {
    return (
      <article
        className="native-request decision-card outgoing"
        aria-label={title}
      >
        <div className="tray-title">
          <MessageCircleQuestion />
          <span role="heading" aria-level={3}>
            {title}
          </span>
          <button disabled={busy} onClick={() => defer(true)}>
            {t("稍后决定", "Decide later")}
          </button>
          {q.recommendation && (
            <span className="decision-rec">{q.recommendation}</span>
          )}
          <i />
          <button
            disabled={busy}
            aria-label={t("取消请求", "Cancel request")}
            onClick={() => answer({ cancelled: true })}
          >
            {t("取消请求", "Cancel request")}
          </button>
        </div>
        <div className="request-content">
          {(rpc || q.fromResult) && <strong>{q.title}</strong>}
          {q.detail && <pre>{q.detail}</pre>}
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
          <div className="choices">
            {q.options?.map((o, i) => (
              <button
                key={o.id}
                disabled={busy}
                aria-label={t("选择", "Choose ") + (o.label ?? o.title)}
                onClick={() => answer({ optionId: o.id })}
              >
                <span>
                  {String.fromCharCode(65 + i) + "　"}
                  <strong>{o.label ?? o.title}</strong>
                </span>
                {o.description && <small>{o.description}</small>}
                {o.pros?.length > 0 && (
                  <small>
                    {t("优点　", "Pros ")}
                    {o.pros.join(" · ")}
                  </small>
                )}
                {o.cons?.length > 0 && (
                  <small className="cost">
                    {t("缺点　", "Cons ")}
                    {o.cons.join(" · ")}
                  </small>
                )}
                {o.source && <small>{o.source}</small>}
              </button>
            ))}
          </div>
        </div>
      </article>
    );
  }

  if (isSlimPrompt) {
    return (
      <article className="native-request manual-request" aria-label={title}>
        <div className="tray-title">
          <MessageCircleQuestion />
          <span role="heading" aria-level={3}>
            {q.title || title}
          </span>
          <i />
          <button
            type="button"
            className="icon-only"
            disabled={busy}
            aria-label={t("取消请求", "Cancel request")}
            title={t("取消请求", "Cancel request")}
            onClick={() => answer({ cancelled: true })}
          >
            <X />
          </button>
        </div>
      </article>
    );
  }

  const longDetail = typeof q.detail === "string" && q.detail.length > 160;
  return (
    <article
      className={"native-request " + (permission ? "approval" : "orca-question")}
      aria-label={permission ? t("工具权限请求", "Tool permission") : title}
    >
      <div className="tray-title">
        {permission ? <ShieldQuestion /> : <MessageCircleQuestion />}
        <span role="heading" aria-level={3}>
          {permission ? title : q.title || title}
        </span>
        {!permission && q.totalSteps > 1 && (
          <span className="prompt-step">
            {(q.step ?? 0) + 1} / {q.totalSteps}
          </span>
        )}
        <i />
        {isOrcaCard && setPromptCollapsed && (
          <button
            type="button"
            className="icon-only"
            disabled={busy}
            aria-label={t("收起请求", "Collapse request")}
            title={t("收起请求", "Collapse request")}
            onClick={() => setPromptCollapsed(true)}
          >
            <ChevronDown />
          </button>
        )}
        <button
          type="button"
          className="icon-only"
          disabled={busy}
          aria-label={t("取消请求", "Cancel request")}
          title={t("取消请求", "Cancel request")}
          onClick={() => answer({ cancelled: true })}
        >
          <X />
        </button>
      </div>
      <div className="request-content">
        {q.detail && (!longDetail || detailsOpen) && <pre>{q.detail}</pre>}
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
        {!permission && form ? (
          <QuestionForm {...{ q, answer, busy, t }} />
        ) : (
          <div
            className={
              permission ? "request-options" : "request-options is-question-list"
            }
          >
            {q.options?.map((o, i) => {
              const rawLabel = o.label ?? o.title;
              if (permission) {
                return (
                  <button
                    key={o.id}
                    type="button"
                    disabled={busy}
                    aria-label={rawLabel}
                    onClick={() => answer({ optionId: o.id })}
                  >
                    {rawLabel}
                  </button>
                );
              }
              const parsed = splitRecommended(rawLabel, en);
              return (
                <button
                  key={o.id}
                  type="button"
                  className="orca-question-option"
                  disabled={busy}
                  aria-label={t("选择", "Choose ") + rawLabel}
                  onClick={() => answer({ optionId: o.id })}
                >
                  <span className="option-radio" aria-hidden="true" />
                  <span className="option-body">
                    <span className="option-label-row">
                      <strong>{parsed.text}</strong>
                      {parsed.recommended && (
                        <span className="option-recommended">
                          {parsed.badge}
                        </span>
                      )}
                    </span>
                    {o.description && <small>{o.description}</small>}
                  </span>
                  {i < 9 && (
                    <kbd className="option-digit" aria-hidden="true">
                      {i + 1}
                    </kbd>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {permission && longDetail && (
        <button
          type="button"
          className="approval-details-toggle"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
        >
          {t("详情", "Details")}
          <ChevronDown />
        </button>
      )}
      {!permission && !form && q.allowText && setTypingCustom && (
        <button
          type="button"
          className="orca-question-writein"
          onClick={() => {
            setTypingCustom((v) => !v);
            requestAnimationFrame(() =>
              document.querySelector(".composer textarea")?.focus(),
            );
          }}
        >
          <Pencil />
          {typingCustom
            ? t("返回选项", "Back to options")
            : t("输入其他回答…", "Type your answer…")}
        </button>
      )}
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
  steerHeadPreview = false,
  promptCollapsed = false,
  setPromptCollapsed,
  typingCustom = false,
  setTypingCustom,
}) {
  const closed = !["waiting", "active", "paused"].includes(w.status);
  const question = activeQuestion(w);
  const showResumeHeader =
    canResume(w) && !(w.status === "paused" && w.dispatch === "prepared");
  return (
    <>
      {question && !question.q.manualOnly && (
        <Request
          key={question.key}
          {...{
            w,
            question,
            act,
            busy,
            en,
            call,
            notice,
            promptCollapsed,
            setPromptCollapsed,
            typingCustom,
            setTypingCustom,
          }}
        />
      )}
      {!!w.queue?.length && (
        <section
          className="chat-queue"
          aria-label={en ? "Queued messages" : "排队消息"}
        >
          {showResumeHeader && (
            <div className="chat-queue-header">
              <span>
                {en ? "Paused queue" : "已暂停队列"} · {w.queue.length}
              </span>
              <button disabled={busy} onClick={() => act("resume")}>
                {en ? "Resume queue" : "恢复队列"}
              </button>
            </div>
          )}
          <ol className="chat-queue-list">
            {w.queue.map((item, index) =>
              closed ? (
                <li key={item.id} className="queued-item">
                  <ListEnd className="queued-icon" aria-hidden="true" />
                  <div className="queued-main">
                    <div className="queued-text" tabIndex={0}>
                      {item.text}
                    </div>
                  </div>
                </li>
              ) : (
                <QueuedItem
                  key={item.id}
                  {...{ item, index, act, en, editor, queueEdit, w }}
                  steerPreview={steerHeadPreview && index === 0}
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
