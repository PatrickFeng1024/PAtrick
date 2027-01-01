import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  Ellipsis,
  FilePenLine,
  FileText,
  Folder,
  GitBranch,
  Hand,
  LoaderCircle,
  Mic,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import AgentIcon from "./AgentIcon.jsx";
import { promptReplacesComposer } from "./ChatActivity.jsx";
import {
  activeQuestion,
  canLinkReply,
  composerAction,
  currentConfig,
  pendingReply,
  shortcut,
  unconfirmed,
  continueList,
} from "./composer-state.mjs";
import "./composer.css";

function Meter({ usage }) {
  const ratio = usage ? Math.min(1, usage.used / usage.limit) : 0;
  const critical = ratio >= 0.9;
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" strokeWidth="1.8">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" opacity=".28" />
      {usage && (
        <circle
          cx="8"
          cy="8"
          r="6.5"
          stroke={critical ? "var(--chat-destructive)" : "currentColor"}
          strokeLinecap="round"
          pathLength="1"
          strokeDasharray={ratio + " 1"}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

const modelId = (m) =>
  typeof m === "string" ? m : (m.id ?? m.model ?? m.reasoningEffort);
const nameOf = (item) =>
  typeof item === "string" ? item : (item.label ?? item.name ?? modelId(item));
function modelOptions(quota, model) {
  return (
    quota?.modelDetails?.[model] ??
    quota?.models?.find((m) => modelId(m) === model)
  );
}
const formatConfig = ({ manual, model, effort, speed }, t) =>
  manual === "auto"
    ? t("自动选择", "Auto")
    : [manual, model, effort, speed].filter(Boolean).join(" · ");

function Models({ state, choice, update, t, busy, close, locked }) {
  const { agents } = state.settings;
  const { manual, model } = choice;
  const [browse, select] = useState(
    agents.includes(manual) ? manual : agents[0],
  );
  const [query, search] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? agents : browse ? [browse] : [];
  const rows = shown.flatMap((agent) => {
    const quota = state.quota[agent];
    return (
      quota?.models?.length
        ? quota.models
        : [{ id: "", label: t("默认模型", "Default model") }]
    )
      .map((m) => ({
        agent,
        model: modelId(m),
        label: nameOf(m),
        disabled: quota?.available === false || quota?.blocked || m.disabled,
        reason: m.reason ?? quota?.reason,
      }))
      .filter((r) =>
        (agent + " " + r.model + " " + r.label).toLowerCase().includes(needle),
      );
  });
  const info = modelOptions(state.quota[manual], model);
  function pick(agent, model, finish) {
    const details = modelOptions(state.quota[agent], model);
    update({
      manual: agent,
      model,
      effort: details?.defaultEffort,
      speed: details?.defaultSpeed,
      mode: undefined,
    });
    if (finish || agent === "auto") close();
    else {
      select(agent);
      search("");
    }
  }
  function parameter(key, label, values) {
    if (!Array.isArray(values) || !values.length) return null;
    const index = values.findIndex((v) => modelId(v) === choice[key]);
    return (
      <label className="model-param">
        {label}
        {key === "effort" && index >= 0 && values.length > 1 ? (
          <>
            <output>{nameOf(values[index])}</output>
            <input
              aria-label={label}
              type="range"
              min={0}
              max={values.length - 1}
              step={1}
              value={index}
              aria-valuetext={nameOf(values[index])}
              disabled={busy || locked}
              onChange={(e) =>
                update({ [key]: modelId(values[e.target.value]) })
              }
            />
          </>
        ) : (
          <select
            value={choice[key] ?? ""}
            disabled={busy || locked}
            onChange={(e) => update({ [key]: e.target.value || undefined })}
          >
            <option value="">{t("默认", "Default")}</option>
            {values.map((v) => (
              <option key={modelId(v)} value={modelId(v)}>
                {nameOf(v)}
              </option>
            ))}
          </select>
        )}
      </label>
    );
  }
  return (
    <>
      <div className="model-search">
        <Search />
        <input
          type="search"
          aria-label={t("搜索所有智能体与模型", "Search agents and models")}
          placeholder={t("搜索所有智能体与模型", "Search agents and models")}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
              return;
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              search("");
            }
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              if (!busy && !locked && !e.repeat) {
                const selected = rows.find((r) => !r.disabled);
                if (selected) pick(selected.agent, selected.model, true);
              }
            }
          }}
        />
        <button aria-label={t("关闭", "Close")} onClick={close}>
          <X />
        </button>
      </div>
      <div className="model-panes">
        <div className="agent-list">
          <button
            disabled={busy || locked}
            aria-label={t("自动选择", "Auto")}
            aria-pressed={manual === "auto"}
            onClick={() => pick("auto", "", true)}
          >
            <AgentIcon agent="auto" decorative />
            <span>{t("自动", "Auto")}</span>
          </button>
          {agents.map((agent) => (
            <button
              key={agent}
              title={agent}
              aria-label={agent}
              aria-pressed={agent === browse}
              onClick={() => {
                select(agent);
                search("");
              }}
            >
              <AgentIcon agent={agent} />
              <span>{agent}</span>
            </button>
          ))}
        </div>
        <div className="model-list">
          {!needle && browse && (
            <strong>
              <AgentIcon agent={browse} /> {browse}
            </strong>
          )}
          {rows.map((r) => (
            <button
              key={r.agent + ":" + r.model}
              data-model={r.model}
              disabled={busy || locked || r.disabled}
              aria-pressed={manual === r.agent && (model ?? "") === r.model}
              onClick={(e) => pick(r.agent, r.model, e.detail === 0)}
            >
              <span>
                {needle && (
                  <>
                    <AgentIcon agent={r.agent} /> {r.agent} ·{" "}
                  </>
                )}
                {r.label}
                {r.disabled && (
                  <small>{r.reason || t("当前不可用", "Unavailable")}</small>
                )}
              </span>
              {manual === r.agent && (model ?? "") === r.model && <Check />}
            </button>
          ))}
          {!rows.length && (
            <p>
              {needle
                ? t("没有匹配的模型", "No matching model")
                : t("请在设置中允许智能体", "Allow an agent in Settings")}
            </p>
          )}
          {needle && (
            <button onClick={() => search("")}>
              {t("清空搜索", "Clear search")}
            </button>
          )}
          {!needle && browse === manual && (
            <>
              {parameter(
                "effort",
                t("推理强度", "Reasoning effort"),
                info?.efforts ?? info?.supportedReasoningEfforts,
              )}
              {parameter("speed", t("速度", "Speed"), info?.speeds)}
            </>
          )}
          {locked && (
            <small>
              {t("此工作沿用原会话配置", "This work uses its original session")}
            </small>
          )}
        </div>
      </div>
    </>
  );
}

const permissionInfo = {
  confirm: [
    Hand,
    "按需授权",
    "Ask when needed",
    "工具操作前按需询问，目录范围不变。",
    "Ask before restricted actions within authorized directories.",
  ],
  readOnly: [
    ShieldCheck,
    "只读",
    "Read only",
    "仅允许读取授权目录。",
    "Read authorized directories only.",
  ],
  auto: [
    ShieldCheck,
    "自动",
    "Automatic",
    "仅在授权范围内自动处理。",
    "Automatic within the permitted scope.",
  ],
  fullAccess: [
    ShieldAlert,
    "完全访问",
    "Full access",
    "仅限已授权目录。",
    "Authorized directories only.",
  ],
  acceptEdits: [
    FilePenLine,
    "接受编辑",
    "Accept edits",
    "允许修改指定目录内的文件。",
    "Allow edits in the specified directories.",
  ],
};

// 3-stage toolbar collapse matching Orca:
// 1) Full labels -> 2) data-compact (hide [data-composer-label] text) -> 3) priority overflow to Ellipsis -> terminal wrap fallback.
function useToolbar(toolbar, popup, recording, label) {
  const [layout, set] = useState({ compact: false, terminal: false, folded: [] });
  useLayoutEffect(() => {
    const bar = toolbar.current;
    if (!bar) return;
    let disposed = false;
    function measure() {
      if (disposed) return;
      const buttons = [...bar.querySelectorAll("[data-key]")];
      const gap = (el) => parseFloat(getComputedStyle(el).columnGap) || 0;
      const width = (b) =>
        b.offsetWidth + (parseFloat(getComputedStyle(b).marginLeft) || 0);
      const pinned = (b) =>
        b.dataset.key === popup ||
        b === document.activeElement ||
        (b.dataset.key === "mic" && recording) ||
        b.dataset.key === "mic-cancel";
      const more = buttons.find((b) => b.dataset.key === "more");
      const total = (hidden) =>
        [...bar.children].reduce((sum, side) => {
          const shown = buttons.filter(
            (b) =>
              b.parentElement === side &&
              !hidden.includes(b.dataset.key) &&
              (b !== more || hidden.length || pinned(b)),
          );
          return (
            sum +
            shown.reduce((n, b) => n + width(b), 0) +
            Math.max(0, shown.length - 1) * gap(side)
          );
        }, gap(bar));
      const available = bar.clientWidth;
      const prevCompact = bar.getAttribute("data-compact");
      // Stage 1: try full labels.
      bar.removeAttribute("data-compact");
      let compact = false;
      let terminal = false;
      const hidden = [];
      if (total(hidden) > available) {
        // Stage 2: compact labels first before folding any control.
        compact = true;
        bar.setAttribute("data-compact", "true");
        // Stage 3: fold controls in Orca priority order.
        for (const key of ["usage", "mic", "mode", "access", "attach"]) {
          if (total(hidden) <= available) break;
          const b = buttons.find((el) => el.dataset.key === key);
          if (b && !pinned(b)) hidden.push(key);
        }
        if (total(hidden) > available) terminal = true;
      }
      if (prevCompact === null) bar.removeAttribute("data-compact");
      else bar.setAttribute("data-compact", prevCompact);
      const sig = `${compact}:${terminal}:${hidden.join()}`;
      set((old) =>
        `${old.compact}:${old.terminal}:${old.folded.join()}` === sig
          ? old
          : { compact, terminal, folded: hidden },
      );
    }
    const resize = new ResizeObserver(measure);
    resize.observe(bar);
    [...bar.querySelectorAll("[data-key]")].forEach((b) => resize.observe(b));
    const mutate = new MutationObserver(measure);
    mutate.observe(bar, { childList: true, subtree: true, characterData: true });
    bar.addEventListener("focusin", measure);
    bar.addEventListener("focusout", measure);
    measure();
    return () => {
      disposed = true;
      resize.disconnect();
      mutate.disconnect();
      bar.removeEventListener("focusin", measure);
      bar.removeEventListener("focusout", measure);
    };
  }, [popup, recording, label]);
  return layout;
}

function usePopover(root, popup, open, restore) {
  useLayoutEffect(() => {
    if (!popup) return;
    const el = root.current;
    const panel = el.querySelector(".dock-pop");
    const anchor =
      el.querySelector('[data-key="' + popup + '"]:not([data-folded])') ??
      el.querySelector('[data-key="more"]');
    if (!panel || !anchor) return;
    function place() {
      const parent = el.getBoundingClientRect();
      const box = anchor.getBoundingClientRect();
      // Keep typed text visible while comparing providers and permissions.
      const edge = parent.top > 144 ? parent.top : box.top;
      const above = edge - 15,
        below = innerHeight - box.bottom - 15;
      const flip = above < Math.min(panel.scrollHeight, 260) && below > above;
      const x = ["models", "usage", "actions"].includes(popup)
        ? box.right - panel.offsetWidth
        : box.left;
      panel.style.left =
        Math.max(8, Math.min(x, innerWidth - 8 - panel.offsetWidth)) -
        parent.left -
        1 +
        "px";
      panel.style.maxHeight =
        Math.max(64, Math.min(440, flip ? below : above)) + "px";
      panel.style.bottom = flip ? "auto" : parent.bottom - edge + 6 + "px";
      panel.style.top = flip ? box.bottom - parent.top + 6 + "px" : "auto";
    }
    function outside(e) {
      if (!panel.contains(e.target) && !anchor.contains(e.target)) open("");
    }
    function keys(e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && e.target.type === "search" && e.target.value)
        return;
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        open("");
        if (popup !== "usage") restore();
        return;
      }
      if (
        !["ArrowUp", "ArrowDown"].includes(e.key) ||
        e.target.matches("select,input[type=range]")
      )
        return;
      const options = [...panel.querySelectorAll("button:enabled")];
      if (!options.length) return;
      const index = options.indexOf(document.activeElement);
      const next =
        index < 0
          ? e.key === "ArrowUp"
            ? options.length - 1
            : 0
          : (index + (e.key === "ArrowUp" ? -1 : 1) + options.length) %
            options.length;
      e.preventDefault();
      options[next].focus();
    }
    const observer = new ResizeObserver(place);
    [el, panel, anchor].forEach((b) => observer.observe(b));
    place();
    if (popup !== "usage")
      (
        panel.querySelector('input[type="search"]') ??
        panel.querySelector('[aria-pressed="true"]:enabled') ??
        panel.querySelector("button:enabled") ??
        panel
      ).focus({ preventScroll: true });
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    panel.addEventListener("keydown", keys);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      panel.removeEventListener("keydown", keys);
    };
  }, [popup]);
}

export default function Composer({
  w,
  state,
  call,
  notice,
  text,
  draft,
  busy,
  send,
  interrupt,
  choice,
  update,
  directories,
  independent,
  stopping,
  roots = [],
  editor,
  act,
  draftId,
  draftRev,
  pendingChoice,
  promptCollapsed = false,
  typingCustom = false,
  setSteerHeadPreview,
}) {
  const en = state.settings.language === "en",
    t = (zh, english) => (en ? english : zh);
  const { manual, model, attachments, permission } = choice;
  const [popup, open] = useState(""),
    [recording, record] = useState(""),
    [picking, choose] = useState(false),
    [copiedRoot, setCopiedRoot] = useState(""),
    [chord, setChord] = useState("up");
  const [suggestion, suggest] = useState(""),
    [cursor, move] = useState(0);
  const root = useRef(),
    field = useRef(),
    toolbar = useRef(),
    composing = useRef(false),
    session = useRef(),
    gesture = useRef(),
    hover = useRef(),
    picker = useRef(),
    chordPhase = useRef("up"),
    chordTimer = useRef(),
    previous = useRef("");
  const replacesComposer = promptReplacesComposer(
    w,
    promptCollapsed,
    typingCustom,
  );
  const first = w.status === "draft";
  const current = activeQuestion(w);
  // This link lives only for the mounted composer. Navigation keeps the draft.
  const [reply, link] = useState();
  const question = current?.q.manualOnly && !reply ? undefined : current;
  const switching = !first && !!pendingChoice;
  const config = currentConfig(w);
  const recipient = question?.allowText ? config.manual : manual;
  const quota = state.quota[recipient];
  const caps =
    ((!switching || question?.allowText) && !first
      ? (w.activeSession?.capabilities ?? w.capabilities)
      : null) ??
    (recipient === "Codex" ? quota?.modelDetails?.[model] : null) ??
    quota?.capabilities ??
    {};
  const usage =
    Number.isFinite(w.usage?.used) &&
    w.usage.used >= 0 &&
    Number.isFinite(w.usage.limit) &&
    w.usage.limit > 0
      ? w.usage
      : null;
  const percentage = usage
    ? Math.round((100 * usage.used) / usage.limit) + "%"
    : "";
  const supported = (file) =>
    file.mimeType
      ? (caps.attachments === true && caps.images !== false) ||
        caps.images === true ||
        caps.image === true ||
        caps.attachments?.image === true
      : (recipient !== "Codex" &&
          caps.attachments === true &&
          caps.embeddedContext !== false) ||
        caps.attachments?.text === true ||
        caps.embeddedContext === true;
  const invalidConfig =
    (first || switching) &&
    manual !== "auto" &&
    (!state.settings.agents.includes(manual) ||
      quota?.available === false ||
      (model &&
        quota?.models &&
        !quota.models.some((m) => modelId(m) === model)));
  const flags = {
    busy,
    stopping,
    transcribing: !!recording,
    picking,
    switching,
    invalidConfig,
    preferSteer: state.settings.runningAction === "steer",
    unsupported: attachments.some((f) => !supported(f)),
    versioned: true,
    grantRev: state.settings.rev,
    replyKey: reply?.key,
  };
  const canLink =
    canLinkReply(w, current, flags) &&
    state.settings.agents.includes(w.agent) &&
    (!w.account || !quota?.account || quota.account === w.account);
  useLayoutEffect(() => {
    if (
      reply &&
      (!canLink ||
        reply.key !== current?.key ||
        reply.grantRev !== flags.grantRev)
    )
      link(undefined);
  }, [reply, canLink, current?.key, flags.grantRev]);
  const action = composerAction(w, { text, attachments }, flags);
  const locked = busy || stopping || picking;
  const settingsLocked = !first && (!w.native || pendingReply(w));
  const status = stopping
    ? t("正在停止", "Stopping")
    : busy
      ? t("正在提交", "Submitting")
      : ({
          stop: t("停止本轮", "Stop response"),
          queue: t("加入队列", "Queue message"),
          steer: t("补充本轮", "Add to turn"),
          answer: t("回答问题", "Answer question"),
        }[action.mode] ?? t("发送", "Send"));
  const modelName = formatConfig(choice, t);
  const [Icon, zh, english] =
    permissionInfo[permission] ?? permissionInfo.confirm;
  const scope = t(zh, english);
  const modes = caps.modes ?? [];
  const {
    compact: toolbarCompact,
    terminal: toolbarTerminal,
    folded: overflow,
  } = useToolbar(
    toolbar,
    popup,
    !!recording,
    [modelName, scope, percentage, modes.length].join(),
  );
  const folded = (key) => overflow.includes(key);
  const isMac = /mac|darwin/i.test(
    state.caps?.platform ??
      (typeof navigator !== "undefined" ? navigator.platform : ""),
  );
  const chordKey = isMac ? "Meta" : "Control";
  const canSteerDraft =
    w.status === "active" &&
    !!text.trim() &&
    action.alternate === "steer" &&
    !action.disabled;
  const canSteerHead =
    w.status === "active" &&
    !text.trim() &&
    !!w.queue?.length &&
    w.nativeVersion >= 2 &&
    !activeQuestion(w) &&
    !action.disabled;
  const chordEnabled =
    !popup &&
    !replacesComposer &&
    state.settings.sendShortcut !== "mod-enter" &&
    (canSteerDraft || canSteerHead);
  useEffect(() => {
    const release = () => {
      clearTimeout(chordTimer.current);
      if (chordPhase.current !== "up") {
        chordPhase.current = "up";
        setChord("up");
      }
    };
    if (!chordEnabled) {
      release();
      return;
    }
    const el = field.current;
    if (!el) return;
    const onKeyDown = (e) => {
      if (e.key !== chordKey) {
        release();
        return;
      }
      const otherChord =
        e.altKey || e.shiftKey || (isMac ? e.ctrlKey : e.metaKey);
      if (e.isComposing || otherChord) {
        release();
      } else if (!e.repeat && chordPhase.current === "up") {
        chordPhase.current = "down";
        setChord("down");
        chordTimer.current = setTimeout(() => {
          const next = document.hasFocus() ? "held" : "up";
          chordPhase.current = next;
          setChord(next);
        }, 150);
      }
    };
    const onKeyUp = (e) => {
      if (e.key === chordKey) release();
    };
    const onHidden = () => {
      if (document.hidden) release();
    };
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("keyup", onKeyUp);
    el.addEventListener("focusout", release);
    el.addEventListener("compositionstart", release);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("keyup", onKeyUp);
      el.removeEventListener("focusout", release);
      el.removeEventListener("compositionstart", release);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onHidden);
      release();
    };
  }, [chordEnabled, chordKey, isMac]);
  const chordPreview =
    chord !== "held" || !chordEnabled
      ? null
      : canSteerDraft
        ? "steer"
        : canSteerHead
          ? "steer-queued"
          : null;
  useEffect(() => {
    setSteerHeadPreview?.(chordPreview === "steer-queued");
    return () => setSteerHeadPreview?.(false);
  }, [chordPreview, setSteerHeadPreview]);
  const capture = (el = field.current) => {
    if (!el || editor.snapshot().draftId !== draftId) return;
    editor.select({
      start: el.selectionStart,
      end: el.selectionEnd,
      top: el.scrollTop,
      direction: el.selectionDirection,
    });
    move(el.selectionStart);
  };
  function restore() {
    const el = field.current;
    if (!el) return;
    const { start, end, direction, top } = editor.selection();
    el.focus({ preventScroll: true });
    el.setSelectionRange(start, end, direction);
    el.scrollTop = top;
  }
  function close() {
    open("");
    restore();
  }
  function unlink() {
    link(undefined);
    close();
  }
  usePopover(root, popup, open, restore);
  useLayoutEffect(() => {
    open("");
    suggest("");
    choose(false);
    picker.current = null;
    restore();
    return () => {
      cancelDictation();
      picker.current = null;
      clearTimeout(hover.current);
    };
  }, [draftId]);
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
    const active = session.current;
    session.current = null;
    gesture.current = null;
    if (active)
      void window.patrick
        .dictate({ ...active.scope, action: "cancel" })
        .catch(() => {});
    record("");
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) cancelDictation();
    };
    window.addEventListener("blur", cancelDictation);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", cancelDictation);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  function insert(result, start, end) {
    const el = field.current;
    if (el.value.length - end + start + result.length > 65536)
      return notice(t("正文过长，请分段输入", "Input too long"));
    el.focus();
    el.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, result))
      draft(el.value.slice(0, start) + result + el.value.slice(end));
    suggest("");
  }
  async function dictate() {
    const active = session.current;
    if (active) {
      record("finishing");
      try {
        await window.patrick.dictate({ ...active.scope, action: "finish" });
      } catch (e) {
        if (session.current === active) {
          notice(e.message);
          cancelDictation();
        }
      }
      return;
    }
    capture();
    const ticket = {
      scope: {
        workId: w.id,
        draftId,
        draftRev,
        recordingId: crypto.randomUUID(),
        language: en ? "en" : "zh",
      },
      ...editor.selection(),
    };
    open("");
    session.current = ticket;
    record("listening");
    try {
      const result = await window.patrick.dictate({
        ...ticket.scope,
        action: "start",
      });
      if (
        session.current !== ticket ||
        editor.snapshot().draftId !== draftId ||
        !result
      )
        return;
      if (editor.snapshot().draftRev !== draftRev) suggest(result);
      else insert(result, ticket.start, ticket.end);
    } catch (e) {
      if (session.current === ticket) notice(e.message);
    } finally {
      if (session.current === ticket) {
        session.current = null;
        record("");
      }
    }
  }
  function release(files) {
    const refs = files.map((f) => f.ref).filter(Boolean);
    if (refs.length)
      void window.patrick
        .attachments({ action: "release", workId: w.id, draftId, refs })
        .catch(() => {});
  }
  const cannotAttach =
    locked ||
    !!(question?.allowText && (question.rpc || !question.q.returnMode)) ||
    attachments.length >= 4;
  async function attach(files, retry) {
    if (
      locked ||
      picker.current ||
      (question?.allowText && (question.rpc || !question.q.returnMode))
    )
      return;
    if (retry == null && attachments.length >= 4)
      return notice(t("最多 4 个附件", "Up to four attachments"));
    const ticket = { workId: w.id, draftId, draftRev };
    open("");
    choose(true);
    picker.current = ticket;
    try {
      const pending = files ? Array.from(files) : null;
      if (pending && pending.length > 4 - attachments.length)
        throw Error(t("最多 4 个附件", "Up to four attachments"));
      const imported =
        pending &&
        (await Promise.all(
          pending.map(async (file) => {
            const { name, type, size } = file;
            if (size > 4 * 1024 * 1024)
              return { name, error: "图片合计不超过 4 MiB" };
            try {
              return {
                name,
                type,
                bytes: new Uint8Array(await file.arrayBuffer()),
              };
            } catch {
              return {
                name,
                error: t("无法读取文件或目录", "Cannot read file or folder"),
              };
            }
          }),
        ));
      if (picker.current !== ticket) return;
      const picked = await window.patrick.attachments({
        ...ticket,
        action: files ? "import" : "pick",
        ...(files && { files: imported }),
      });
      if (!picked.length) return;
      const now = editor.snapshot();
      if (
        picker.current !== ticket ||
        now.draftId !== draftId ||
        now.draftRev !== draftRev
      ) {
        release(picked);
        if (picker.current === ticket)
          notice(
            t(
              "草稿已改变，请重新选择附件",
              "Draft changed. Select the files again.",
            ),
          );
        return;
      }
      const next = attachments.filter((_, i) => i !== retry);
      let error;
      for (const f of picked) {
        if (
          next.length >= 4 ||
          (f.digest && next.some((a) => a.digest === f.digest))
        ) {
          release([f]);
          error = t("最多 4 个不同的附件", "Choose up to four distinct files");
          continue;
        }
        if (f.error) error = f.error;
        next.push(f);
      }
      update({ attachments: next });
      notice(error || "");
    } catch (e) {
      if (picker.current === ticket) notice(e.message);
    } finally {
      if (picker.current === ticket) {
        picker.current = null;
        choose(false);
        restore();
      }
    }
  }

  const candidates = () => {
    const match = /(?:^|\s)([@/])([^\s]*)$/.exec(text.slice(0, cursor));
    if (!match || question || composing.current) return [];
    const items = match[1] === "/" ? caps.commands : caps.references;
    if (!Array.isArray(items)) return [];
    return items
      .filter(
        (i) =>
          nameOf(i)?.toLowerCase().includes(match[2].toLowerCase()) &&
          (match[1] === "/" || i.ref),
      )
      .slice(0, 16)
      .map((item) => ({
        item,
        kind: match[1],
        start: cursor - match[2].length - 1,
      }));
  };
  const suggestions = candidates();
  const [dismissed, dismiss] = useState(null);
  const [index, highlight] = useState(0);
  const completing = !popup && dismissed !== text && suggestions.length > 0;
  function complete(entry) {
    if (!entry) return;
    if (entry.kind === "/")
      insert(
        "/" + nameOf(entry.item).replace(/^\//, "") + " ",
        entry.start,
        cursor,
      );
    else {
      if (cannotAttach) return;
      update({ attachments: [...attachments, entry.item] });
      field.current.setSelectionRange(entry.start, cursor);
      document.execCommand("delete");
    }
    highlight(0);
  }
  useEffect(() => {
    function escape(e) {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        composing.current ||
        document.querySelector("dialog[open],.shade,.shell.opened")
      )
        return;
      if (popup) {
        open("");
        if (popup !== "usage") restore();
      } else if (reply) unlink();
      else if (completing) dismiss(text);
      else if (session.current) cancelDictation();
      else if (editor.snapshot().queueEdit) {
        editor.editQueue(null);
        restore();
      } else if (current?.q.manualOnly) return;
      else if (question)
        void act(question.rpc ? "answer" : "reply", { cancelled: true });
      else if (
        !picking &&
        (e.target === document.body || e.target.closest?.(".chat"))
      )
        void interrupt();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });
  function submit(alternate = false) {
    if (composing.current || action.disabled) return;
    open("");
    restore();
    if (action.mode === "stop") void interrupt();
    else void send({ ...flags, alternate });
  }
  const labels = {
    attach: t("添加附件", "Attach files"),
    access: t("权限设置", "Permissions"),
    mic: recording
      ? t("结束听写", "Finish dictation")
      : t("语音输入", "Dictate"),
    models: t("模型选择", "Choose model") + " · " + modelName,
    usage: t("上下文用量", "Context usage") + " · " + percentage,
    more: t("更多操作", "More actions"),
    mode: t("工作模式", "Work mode"),
    actions: t("本轮操作", "Turn actions"),
  };
  const controls = {
    usage: () => {
      clearTimeout(hover.current);
      open("usage");
    },
    mic: () => dictate(),
    attach: () => attach(),
  };
  function trigger(key, content, props = {}) {
    const expanded = popup === key;
    const hidden = key === "more" ? !overflow.length && !expanded : folded(key);
    const toggle =
      controls[key] ??
      (() => {
        open(expanded ? "" : key);
        if (
          key === "models" &&
          !expanded &&
          state.settings.agents.some(
            (a) =>
              !state.quota[a]?.at || Date.now() - state.quota[a].at > 60000,
          )
        )
          void call("probe").catch(() => {});
      });
    return (
      <button
        type="button"
        data-key={key}
        data-folded={hidden || undefined}
        inert={hidden}
        title={
          key === "access"
            ? labels[key] +
              " · " +
              scope +
              " · " +
              (first
                ? t("本次选择", "Selected")
                : t("当前会话", "Current session"))
            : labels[key]
        }
        aria-label={labels[key]}
        aria-expanded={["mic", "attach"].includes(key) ? undefined : expanded}
        onKeyDown={(e) => {
          if (e.repeat && ["Enter", " "].includes(e.key)) e.preventDefault();
          if (
            ["ArrowDown", "ArrowUp"].includes(e.key) &&
            !["attach", "mic"].includes(key)
          ) {
            e.preventDefault();
            open(key);
          }
        }}
        onClick={toggle}
        {...props}
      >
        {content}
      </button>
    );
  }
  function hoverUsage(enter) {
    clearTimeout(hover.current);
    hover.current = setTimeout(
      () =>
        open((current) =>
          enter ? current || "usage" : current === "usage" ? "" : current,
        ),
      enter ? 150 : 100,
    );
  }
  const selected = popup.startsWith("file-")
    ? attachments[Number(popup.slice(5))]
    : null;
  const permissions = caps.permissions ?? caps.permissionModes;
  const available = Array.isArray(permissions)
    ? permissions
    : ["confirm", "readOnly"];
  const hint =
    question?.allowText &&
    !question.q.manualOnly &&
    !question.q.options?.length &&
    !question.q.researching &&
    !w.advice?.text;
  const placeholder = unconfirmed(w)
    ? t(
        "请先核对送达情况，草稿将保留…",
        "Check delivery first. Your draft is kept…",
      )
    : question?.allowText
      ? question.q.options?.length
        ? t("也可以直接输入你的方案…", "Or enter your own approach…")
        : t("输入你的回答…", "Type your answer…")
      : question
        ? t(
            "请在上方处理请求，草稿将保留…",
            "Handle the request above. Your draft is kept…",
          )
        : first
          ? t("输入工作内容和要求…", "Describe your task…")
          : w.status === "active"
            ? t("补充要求，发送后排队…", "Queue a follow-up…")
            : t("输入消息…", "Message…");
  const problem =
    action.reason === "attachments"
      ? t(
          "附件未就绪或当前端不支持独立发送，请重试、移除或更换智能体。",
          "Retry or remove the file, or choose an agent with attachment support.",
        )
      : action.reason === "config"
        ? t(
            "所选模型已不可用，请重新选择。",
            "The model is no longer available. Choose again.",
          )
        : picking
          ? t("正在检查附件…", "Checking attachments…")
          : editor.snapshot().reattach
            ? t(
                "原附件已失效，请重新添加。",
                "Please attach the original files again.",
              )
            : "";
  return (
    <>
      {switching && (
        <div className="next-choice" role="status">
          <AgentIcon agent={config.manual} />
          {t("当前", "Current")} {config.manual} →
          <AgentIcon agent={manual} />
          <span>
            {t("下一条", "Next")} {modelName} · {scope}
          </span>
          <button
            disabled={busy}
            onClick={() => {
              editor.cancelChoice();
              restore();
            }}
          >
            {t("取消切换", "Cancel switch")}
          </button>
          {manual !== config.manual && (
            <small>
              {t(
                "新会话只发送下一条内容，不传旧对话。",
                "Only the next message goes to the new session.",
              )}
            </small>
          )}
        </div>
      )}
      {problem && (
        <div className="chat-notice" role="status">
          <AlertCircle className="notice-icon" aria-hidden="true" />
          <span className="notice-text">{problem}</span>
        </div>
      )}
      {suggestion && (
        <div className="dock-transcript-hint" role="status">
          <button
            type="button"
            onClick={() =>
              insert(
                suggestion,
                field.current.selectionStart,
                field.current.selectionEnd,
              )
            }
          >
            {t("插入识别结果", "Insert transcript")}
          </button>
          <button
            type="button"
            aria-label={t("关闭", "Close")}
            onClick={() => suggest("")}
          >
            <X />
          </button>
        </div>
      )}
      <div
        className="composer"
        data-dock-hidden={replacesComposer ? "true" : undefined}
        ref={root}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length) void attach(e.dataTransfer.files);
        }}
      >
        {independent}
        {!!attachments.length && (
          <div className="dock-files">
            {attachments.map((file, i) => (
              <div
                key={file.ref ?? i}
                className={
                  "dock-chip " + (file.mimeType ? "is-image" : "is-file")
                }
                data-failed={!!file.error}
              >
                <button
                  type="button"
                  className="dock-chip-preview"
                  data-key={"file-" + i}
                  aria-label={file.name}
                  title={file.error || file.name}
                  onClick={() => open("file-" + i)}
                >
                  {file.mimeType ? (
                    <img
                      alt=""
                      src={"data:" + file.mimeType + ";base64," + file.data}
                    />
                  ) : (
                    <FileText />
                  )}
                  <span className="dock-chip-label">{file.name}</span>
                </button>
                {file.error && (
                  <button
                    type="button"
                    className="dock-chip-retry"
                    disabled={locked}
                    aria-label={t("重试 ", "Retry ") + file.name}
                    onClick={() => attach(null, i)}
                  >
                    <RotateCcw />
                  </button>
                )}
                <button
                  type="button"
                  className="dock-chip-remove"
                  disabled={locked}
                  aria-label={t("移除 ", "Remove ") + file.name}
                  onClick={() => {
                    open("");
                    release([file]);
                    update({
                      attachments: attachments.filter((_, j) => i !== j),
                    });
                    restore();
                  }}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={field}
          aria-label={t("工作要求", "Task request")}
          value={text}
          rows={1}
          maxLength={65536}
          placeholder={placeholder}
          onFocus={() => {
            if (popup !== "usage") open("");
          }}
          onBlur={(e) => capture(e.currentTarget)}
          onSelect={(e) => capture(e.currentTarget)}
          onScroll={(e) => capture(e.currentTarget)}
          onChange={(e) => {
            draft(e.target.value);
            capture(e.target);
            highlight(0);
            dismiss(null);
          }}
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
              void attach(e.clipboardData.files);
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
            if (event.isComposing || composing.current || event.keyCode === 229)
              return;
            if (
              completing &&
              ["ArrowUp", "ArrowDown", "Enter"].includes(e.key)
            ) {
              e.preventDefault();
              if (e.key === "Enter") {
                if (!event.repeat) complete(suggestions[index]);
              } else
                highlight(
                  (index +
                    (e.key === "ArrowDown" ? 1 : -1) +
                    suggestions.length) %
                    suggestions.length,
                );
              return;
            }
            if (e.key !== "Enter") return;
            if (event.repeat) {
              e.preventDefault();
              return;
            }
            if (
              (isMac ? event.metaKey : event.ctrlKey) &&
              event.shiftKey &&
              !event.altKey &&
              !(isMac ? event.ctrlKey : event.metaKey) &&
              canSteerHead
            ) {
              e.preventDefault();
              void act("sendNow", { queueId: w.queue[0].id });
            } else if (shortcut(event, state.settings.sendShortcut)) {
              e.preventDefault();
              submit();
            } else if (
              action.alternate &&
              state.settings.sendShortcut !== "mod-enter" &&
              shortcut(event, "mod-enter")
            ) {
              e.preventDefault();
              submit(true);
            } else if (!event.ctrlKey && !event.metaKey) {
              const el = e.currentTarget,
                item = continueList(text, el.selectionStart, el.selectionEnd);
              if (item || event.altKey) {
                e.preventDefault();
                if (item) el.setSelectionRange(item.start, el.selectionEnd);
                if (item?.text === "") document.execCommand("delete");
                else
                  document.execCommand("insertText", false, item?.text ?? "\n");
              }
            }
          }}
        />
        {completing && (
          <section className="dock-pop candidates">
            {suggestions.map((entry, i) => (
              <button
                key={i}
                aria-pressed={i === index}
                onClick={() => complete(entry)}
              >
                {entry.kind}
                {nameOf(entry.item)}
              </button>
            ))}
          </section>
        )}
        <div
          className="dock-row"
          ref={toolbar}
          data-compact={toolbarCompact ? "true" : undefined}
          data-terminal={toolbarTerminal ? "true" : undefined}
        >
          <div className="dock-left">
            {trigger("attach", <Plus />, { disabled: cannotAttach })}
            {trigger(
              "access",
              <>
                <Icon />
                <span data-composer-label="true">{scope}</span>
                <ChevronDown />
              </>,
              {
                className: "dock-picker access-trigger",
                "data-full-access": permission === "fullAccess" || undefined,
              },
            )}
            {!!modes.length &&
              trigger(
                "mode",
                <span data-composer-label="true">
                  {choice.mode || labels.mode}
                </span>,
                { className: "dock-picker" },
              )}
            {trigger("more", <Ellipsis />)}
          </div>
          <div className="dock-right">
            {trigger(
              "models",
              <>
                <AgentIcon agent={manual} />
                <span>{modelName}</span>
                <ChevronDown />
              </>,
              { className: "dock-picker models-trigger" },
            )}
            {usage &&
              trigger("usage", <Meter usage={usage} />, {
                className: "usage-trigger",
                onMouseEnter: () => hoverUsage(true),
                onMouseLeave: () => hoverUsage(false),
                onMouseDown: (e) => e.preventDefault(),
              })}
            {recording && (
              <button
                type="button"
                data-key="mic-cancel"
                className="mic-cancel"
                aria-label={t("取消听写", "Cancel dictation")}
                title={t("取消听写", "Cancel dictation")}
                onClick={cancelDictation}
              >
                <X />
              </button>
            )}
            {trigger(
              "mic",
              recording ? <Square fill="currentColor" /> : <Mic />,
              {
                disabled: busy || picking || recording === "finishing",
                "aria-pressed": !!recording,
                onPointerDown: (e) => {
                  if (e.button !== 0) return;
                  if (recording) {
                    void dictate();
                    return;
                  }
                  e.currentTarget.setPointerCapture(e.pointerId);
                  gesture.current = {
                    id: e.pointerId,
                    start: performance.now(),
                  };
                  void dictate();
                },
                onPointerUp: (e) => {
                  const hold = gesture.current;
                  if (!hold || hold.id !== e.pointerId) return;
                  gesture.current = null;
                  if (performance.now() - hold.start >= 300 && session.current)
                    void dictate();
                },
                onLostPointerCapture: () => {
                  if (gesture.current) cancelDictation();
                },
                onPointerCancel: cancelDictation,
                onClick: (e) => {
                  if (e.detail === 0) void dictate();
                },
              },
            )}
            <button
              type="button"
              data-key="primary"
              data-mode={chordPreview ?? action.mode}
              className={
                "dock-primary" +
                (!chordPreview && action.mode === "stop" ? " is-running" : "")
              }
              aria-label={
                chordPreview === "steer"
                  ? t("补充本轮", "Add to turn")
                  : chordPreview === "steer-queued"
                    ? t("中断并发送", "Interrupt & send")
                    : status
              }
              title={
                chordPreview === "steer"
                  ? t("补充本轮", "Add to turn")
                  : chordPreview === "steer-queued"
                    ? t("中断并发送", "Interrupt & send")
                    : status
              }
              aria-disabled={action.disabled}
              aria-busy={busy || stopping}
              onMouseDown={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.repeat && ["Enter", " "].includes(e.key))
                  e.preventDefault();
              }}
              onClick={(e) => {
                if (e.detail >= 2) return;
                if (chordPreview === "steer-queued" && w.queue?.[0])
                  void act("sendNow", { queueId: w.queue[0].id });
                else if (chordPreview === "steer") submit(true);
                else submit();
              }}
            >
              {busy || stopping ? (
                <LoaderCircle />
              ) : chordPreview ? (
                <CornerDownRight />
              ) : action.mode === "stop" ? (
                <Square fill="currentColor" />
              ) : (
                <ArrowUp />
              )}
            </button>
          </div>
        </div>
        {popup && (
          <section
            className={"dock-pop " + popup}
            role="group"
            tabIndex={-1}
            onMouseEnter={() => {
              if (popup === "usage") hoverUsage(true);
            }}
            onMouseLeave={() => {
              if (popup === "usage") hoverUsage(false);
            }}
          >
            {selected && (
              <>
                <strong>{selected.name}</strong>
                {selected.mimeType ? (
                  <img
                    className="file-preview"
                    alt={selected.name}
                    src={
                      "data:" + selected.mimeType + ";base64," + selected.data
                    }
                  />
                ) : (
                  <pre>{selected.error ?? selected.text}</pre>
                )}
                <button onClick={close}>{t("关闭", "Close")}</button>
              </>
            )}
            {popup === "more" &&
              overflow.map((key) => (
                <button
                  key={key}
                  disabled={
                    key === "mic"
                      ? busy || picking
                      : key === "attach" && cannotAttach
                  }
                  onClick={() => (controls[key] ? controls[key]() : open(key))}
                >
                  {labels[key]} {key === "access" ? scope : ""}{" "}
                  {key === "attach" &&
                    cannotAttach &&
                    t("当前无法添加", "Unavailable")}
                </button>
              ))}
            {popup === "models" && (
              <Models
                {...{ state, choice, update, t, busy, close }}
                locked={settingsLocked}
              />
            )}
            {popup === "access" && (
              <>
                <strong>
                  {t("目录权限", "Directory access")} · {t("当前", "Current")}{" "}
                  {t(
                    ...(
                      permissionInfo[first ? permission : config.permission] ??
                      permissionInfo.confirm
                    ).slice(1, 3),
                  )}
                </strong>
                {available.map((item) => {
                  const key = modelId(item),
                    info = permissionInfo[key];
                  if (!info) return null;
                  const [Glyph, zh, english, description, explanation] = info;
                  const unsafe =
                    item.expandsRoots ||
                    (key === "fullAccess" && item.confined !== true);
                  return (
                    <button
                      key={key}
                      disabled={
                        busy || settingsLocked || unsafe || item.disabled
                      }
                      aria-label={t(zh, english)}
                      aria-pressed={permission === key}
                      onClick={() => {
                        update({ permission: key });
                        close();
                      }}
                    >
                      <Glyph />
                      <span>
                        {t(zh, english)}
                        <small>
                          {unsafe
                            ? t(
                                "会超出授权目录",
                                "Exceeds authorized directories",
                              )
                            : (item.reason ?? t(description, explanation))}
                        </small>
                      </span>
                      {permission === key && <Check />}
                    </button>
                  );
                })}
                {roots.map((d) => (
                  <small key={d}>{d}</small>
                ))}
                <small>
                  {t(
                    "附件不会扩大目录权限。",
                    "Files do not grant directory access.",
                  )}
                </small>
              </>
            )}
            {popup === "mode" &&
              modes.map((m) => (
                <button
                  key={modelId(m)}
                  aria-pressed={choice.mode === modelId(m)}
                  disabled={settingsLocked || busy}
                  onClick={() => {
                    update({ mode: modelId(m) });
                    close();
                  }}
                >
                  {nameOf(m)}
                </button>
              ))}
            {popup === "usage" && usage && (
              <>
                <div className="usage-head">
                  <strong>{t("上下文", "Context")}</strong>
                  <span>{percentage}</span>
                </div>
                <div className="usage-bar" aria-hidden="true">
                  <span
                    data-critical={usage.used / usage.limit >= 0.9 || undefined}
                    style={{
                      width:
                        Math.min(100, Math.round((100 * usage.used) / usage.limit)) +
                        "%",
                    }}
                  />
                </div>
                <p className="usage-stats">
                  {w.agent} · {usage.used.toLocaleString()} /{" "}
                  {usage.limit.toLocaleString()} tokens
                </p>
                {usage.estimated && (
                  <small>
                    {t("估算", "Estimated")} · {usage.source}
                  </small>
                )}
                {Object.entries(usage.breakdown ?? {}).map(([name, n]) => (
                  <div className="usage-row" key={name}>
                    <span>{name}</span>
                    <span>{String(n)}</span>
                  </div>
                ))}
                {usage.onDemand?.map((item) => (
                  <small key={nameOf(item)}>{nameOf(item)}</small>
                ))}
                <small>
                  {t(
                    "订阅额度可在设置中查看。",
                    "See Settings for subscription limits.",
                  )}
                </small>
              </>
            )}
          </section>
        )}
      </div>
      <div className="dock-footer">
        <div className="dock-footer-left">
          {directories ||
            (!!roots.length && (
              <div className="dock-workspace">
                {roots.map((path) => {
                  const base = path.split(/[\\/]/).filter(Boolean).at(-1) || path;
                  const copied = copiedRoot === path;
                  return (
                    <button
                      type="button"
                      className="dock-workspace-btn"
                      key={path}
                      title={path}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(path);
                          setCopiedRoot(path);
                          setTimeout(
                            () =>
                              setCopiedRoot((old) => (old === path ? "" : old)),
                            1500,
                          );
                        } catch {}
                      }}
                    >
                      {copied ? <Check /> : <Folder />}
                      <span>{base}</span>
                    </button>
                  );
                })}
                {w.branch && (
                  <span className="dock-branch">
                    <GitBranch />
                    {w.branch}
                  </span>
                )}
              </div>
            ))}
        </div>
        <div className="dock-footer-right">
          {hint && (
            <span>
              {t(
                "暂无决策建议，需要你直接输入回复",
                "No suggestion yet. Type your reply.",
              )}
            </span>
          )}
          {canLink && !reply && (
            <>
              <span role="status">
                {t("等你回答", "Waiting for your answer")}
              </span>
              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  link({ key: current.key, grantRev: flags.grantRev });
                  close();
                }}
              >
                {t("回复此题", "Reply to this question")}
              </button>
            </>
          )}
          {reply && (
            <>
              <span role="status">
                {t("正在回复此题", "Replying to this question")}
              </span>
              <button type="button" onClick={unlink}>
                {t("取消关联", "Unlink")}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
