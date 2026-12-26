import { memo, useEffect, useMemo, useState } from "react";
import { Check, Copy, Braces, Text } from "lucide-react";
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

export const ChatMessage = memo(function ChatMessage({
  by,
  to,
  at,
  text,
  en,
  streaming = false,
}) {
  const [raw, showRaw] = useState(false);
  const view = useMemo(
    () => transcript(text, by, { streaming, en }),
    [text, by, en, streaming],
  );
  const self = by === "你";
  const outgoing = self || by === "PAtrick";
  const source = raw && !streaming;
  const canToggle = view.wrapped || view.markdown;
  const exact = source || (!view.wrapped && !view.markdown);
  const copy = source
    ? text
    : [view.body, ...view.fields.map(([k, v]) => k + "\n" + v)]
        .filter(Boolean)
        .join("\n\n");
  return (
    <article
      className={[
        "chat-message",
        outgoing ? "outgoing" : "incoming",
        self ? "user" : "",
        streaming ? "streaming" : "",
      ].join(" ")}
      aria-live="off"
    >
      {to && (
        <div className="message-meta">
          <strong>{self && en ? "You" : by}</strong>
          <span>→</span>
          {to}
          {streaming ? (
            <span className="message-pulse">{en ? "Writing" : "正在输出"}</span>
          ) : (
            <time>{new Date(at).toLocaleTimeString()}</time>
          )}
        </div>
      )}
      <div className="message-body">
        {source ? (
          <pre className="raw-message">{text}</pre>
        ) : (
          <>
            {view.markdown && !streaming ? (
              <Prose body={view.body} en={en} />
            ) : view.body ? (
              <div className="message-plain">{view.body}</div>
            ) : null}
            {!!view.fields.length && (
              <dl>
                {view.fields.map(([k, v], i) => (
                  <div key={i}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        )}
      </div>
      {!streaming && (
        <div className="message-actions">
          {canToggle && (
            <button
              type="button"
              onClick={() => showRaw(!raw)}
              aria-pressed={raw}
            >
              {raw ? <Text /> : <Braces />}
              {raw
                ? en
                  ? "Show message"
                  : "返回正文"
                : en
                  ? "View original"
                  : "查看原文"}
            </button>
          )}
          <CopyText
            key={String(source)}
            en={en}
            value={copy}
            label={
              exact
                ? en
                  ? "Copy original"
                  : "复制原文"
                : en
                  ? "Copy text"
                  : "复制正文"
            }
          />
        </div>
      )}
    </article>
  );
});
