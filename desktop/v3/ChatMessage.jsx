import { memo, useEffect, useRef, useState } from "react";
import { Check, Copy, Braces, X } from "lucide-react";
import { marked } from "marked";
import { tokens } from "./Markdown.jsx";
import { transcript } from "./transcript.mjs";

function CopyText({ value, label, en }) {
  const [result, set] = useState("");
  useEffect(() => {
    if (result) {
      const timer = setTimeout(() => set(""), 1800);
      return () => clearTimeout(timer);
    }
  }, [result, value]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      set("ok");
    } catch {
      set("failed");
    }
  }
  return (
    <button type="button" title={label} aria-label={label} onClick={copy}>
      {result === "ok" ? <Check /> : <Copy />}
      <span aria-live="polite">
        {result === "ok"
          ? en
            ? "Copied"
            : "已复制"
          : result === "failed"
            ? en
              ? "Select and copy manually"
              : "请选中文字复制"
            : label}
      </span>
    </button>
  );
}

const Prose = memo(function Prose({ body, en }) {
  try {
    return (
      <div className="message-prose">
        {tokens(marked.lexer(body, { gfm: true, breaks: true }), {
          link: (t, i) => (
            <span key={i} className="message-url">
              {t.type === "image" && (en ? "Image · " : "图片 · ")}
              {t.text && t.text !== t.href ? (
                <>
                  {t.text} <span>{t.href}</span>
                </>
              ) : (
                t.href
              )}
            </span>
          ),
          code: (t, i) => (
            <div className="message-code" key={i}>
              <div>
                <span>{t.lang || (en ? "Code" : "代码")}</span>
                <CopyText
                  value={t.text}
                  label={en ? "Copy code" : "复制代码"}
                  en={en}
                />
              </div>
              <pre>
                <code>{t.text}</code>
              </pre>
            </div>
          ),
        })}
      </div>
    );
  } catch {
    return <div className="message-plain">{body}</div>;
  }
});

function Source({ text, en, related, decision, matchReason, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return (
    <dialog
      className="message-source"
      ref={dialog}
      aria-label={en ? "Original message" : "原始消息"}
      onClose={onClose}
    >
      <div className="source-bar">
        <strong>{en ? "Original message" : "原始消息"}</strong>
        <i />
        <CopyText
          en={en}
          label={en ? "Copy original" : "复制原文"}
          value={text}
        />
        <button type="button" onClick={() => dialog.current.close()}>
          {en ? "Back to message" : "返回正文"}
          <X />
        </button>
      </div>
      <pre className="raw-message">{text}</pre>
      {matchReason && (
        <details>
          <summary>{en ? "Why PAtrick paused" : "为什么未自动代答"}</summary>
          <p>{matchReason}</p>
        </details>
      )}
      {decision && (
        <details>
          <summary>{en ? "Decision record" : "决定记录"}</summary>
          <p>{decision.title}</p>
          {decision.reason && <p>{decision.reason}</p>}
          {decision.standards?.map((s) => (
            <div key={s.id}>
              {s.id} · v{s.version}
            </div>
          ))}
          {decision.options?.map((o) => (
            <p key={o.id}>
              {o.title} · {o.instruction}
            </p>
          ))}
          {decision.internet?.sources?.map((s) => (
            <p key={s.key}>
              {s.title} · {s.url}
            </p>
          ))}
        </details>
      )}
      {related?.map((m, i) => (
        <details key={i}>
          <summary>
            {en ? "Related message" : "附带消息"} · {m.by} → {m.to} ·{" "}
            {new Date(m.at).toLocaleTimeString()}
          </summary>
          <pre>{m.text}</pre>
        </details>
      ))}
    </dialog>
  );
}

export const ChatMessage = memo(function ChatMessage({
  by,
  to,
  at,
  text,
  en,
  streaming = false,
  view,
  matchReason,
}) {
  const [raw, showRaw] = useState(false);
  const { body, markdown, owner, decision, related } =
    view ?? transcript(text, by, { streaming });
  const self = by === "你" || owner;
  const automatic = decision?.channel === "auto";
  const outgoing = self || by === "PAtrick";
  const author = by === "你" && en ? "You" : by;
  return (
    <article
      className={[
        "chat-message",
        outgoing ? "outgoing" : "incoming",
        self ? "user" : "",
        automatic ? "automatic" : "",
        streaming ? "streaming" : "",
      ].join(" ")}
      tabIndex={streaming ? undefined : 0}
      aria-live="off"
    >
      <div className="message-body">
        {markdown && !streaming ? (
          <Prose body={body} en={en} />
        ) : (
          <div className="message-plain">{body}</div>
        )}
        {streaming && (
          <span
            className="message-pulse"
            role="status"
            aria-label={en ? "Writing" : "正在输出"}
          />
        )}
      </div>
      {!streaming && (
        <div className="message-tools">
          {to && (
            <div className="message-meta">
              <strong>
                {automatic
                  ? en
                    ? "PAtrick auto-replied"
                    : "PAtrick 已代答"
                  : author}
              </strong>
              <span>→</span>
              {to}
              {at != null && <time>{new Date(at).toLocaleTimeString()}</time>}
            </div>
          )}
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => showRaw(true)}
          >
            <Braces />
            {en ? "View original" : "查看原文"}
          </button>
          <CopyText
            en={en}
            label={en ? "Copy text" : "复制正文"}
            value={body}
          />
        </div>
      )}
      {raw && (
        <Source
          text={text}
          en={en}
          related={related}
          decision={decision}
          matchReason={matchReason}
          onClose={() => showRaw(false)}
        />
      )}
    </article>
  );
});
