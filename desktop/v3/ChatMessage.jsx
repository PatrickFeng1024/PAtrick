import { memo, useEffect, useRef, useState } from "react";
import { ArrowUp, Braces, Check, Copy, WrapText, X } from "lucide-react";
import { marked } from "marked";
import { tokens } from "./Markdown.jsx";
import { transcript } from "./transcript.mjs";
import reading from "./chat-reading.css" with { type: "text" };

// Keep the standalone server renderer free of CSS output files. Only adopt
// the bundled stylesheet, never message text or model-provided styles.
if (typeof document !== "undefined" && document.adoptedStyleSheets) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(reading);
  document.adoptedStyleSheets.push(sheet);
}

function CopyText({ value, label, en, iconOnly = false }) {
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
  const state =
    result === "ok"
      ? en
        ? "Copied"
        : "已复制"
      : result === "failed"
        ? en
          ? "Select and copy manually"
          : "请选中文字复制"
        : label;
  return (
    <button
      type="button"
      className={iconOnly ? "icon-tool" : undefined}
      title={state}
      aria-label={label}
      onClick={copy}
    >
      {result === "ok" ? <Check /> : <Copy />}
      {!iconOnly && <span aria-live="polite">{state}</span>}
    </button>
  );
}

const languages = new Map([
  ["js", "JavaScript"],
  ["ts", "TypeScript"],
  ["py", "Python"],
  ["sh", "Shell"],
  ["md", "Markdown"],
  ["json", "JSON"],
  ["sql", "SQL"],
  ["html", "HTML"],
  ["css", "CSS"],
]);
function codeLanguage(info) {
  const tag = info?.trim().split(/\s+/, 1)[0];
  return tag ? (languages.get(tag.toLowerCase()) ?? tag) : "";
}

function Diff({ text }) {
  return text.split("\n").map((line, i, lines) => (
    <span
      key={i}
      className={
        line.startsWith("+")
          ? "diff-add"
          : line.startsWith("-")
            ? "diff-remove"
            : line.startsWith("@@")
              ? "diff-hunk"
              : ""
      }
    >
      {line}
      {i < lines.length - 1 ? "\n" : ""}
    </span>
  ));
}

function CodeBlock({ token, en, streaming }) {
  const [wrap, setWrap] = useState(false);
  const lang = codeLanguage(token.lang);
  const controls = !streaming && (
    <div className={lang ? "code-actions" : "code-actions floating"}>
      <button
        type="button"
        className="icon-tool"
        aria-label={en ? "Toggle line wrap" : "切换自动换行"}
        title={en ? "Toggle line wrap" : "切换自动换行"}
        aria-pressed={wrap}
        onClick={() => setWrap((v) => !v)}
      >
        <WrapText />
      </button>
      <CopyText
        value={token.text}
        label={en ? "Copy code" : "复制代码"}
        en={en}
        iconOnly
      />
    </div>
  );
  return (
    <div className={"message-code " + (lang ? "has-lang" : "no-lang")}>
      {lang ? (
        <div className="code-head">
          <span className="code-language">{lang}</span>
          {controls}
        </div>
      ) : (
        controls
      )}
      <pre data-wrap={wrap ? "true" : undefined}>
        <code>
          {/^(?:diff|patch)\b/i.test(token.lang ?? "") ? (
            <Diff text={token.text} />
          ) : (
            token.text
          )}
        </code>
      </pre>
    </div>
  );
}

function NativeImage({ file }) {
  if (
    !/^image\/(?:png|jpeg)$/.test(file?.mimeType) ||
    typeof file.data !== "string" ||
    file.data.length > 8 * 1024 * 1024 ||
    !/^[A-Za-z0-9+/]+=*$/.test(file.data)
  )
    return null;
  return (
    <img
      loading="lazy"
      className="file-preview"
      src={"data:" + file.mimeType + ";base64," + file.data}
      alt={file.name ?? ""}
    />
  );
}

const Prose = memo(function Prose({ body, en, streaming }) {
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
            <CodeBlock key={i} token={t} en={en} streaming={streaming} />
          ),
        })}
      </div>
    );
  } catch {
    return <div className="message-plain">{body}</div>;
  }
});

// Lex only the stable prefix as it changes. Keep the unfinished block as
// literal text: a blank line inside an open code fence isn't a boundary.
function GrowingProse({ body, en }) {
  let fence = "",
    end = 0,
    start = 0;
  for (;;) {
    const newline = body.indexOf("\n", start);
    if (newline < 0) break;
    const line = body.slice(start, newline);
    start = newline + 1;
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) {
        fence = "";
        end = start;
      }
    } else if (marker) fence = marker;
    else if (!line.trim()) end = start;
  }
  return (
    <>
      {end > 0 && <Prose body={body.slice(0, end)} en={en} streaming />}
      {end < body.length && (
        <div className="message-plain">{body.slice(end)}</div>
      )}
    </>
  );
}

function Source({ text, en, related, decision, matchReason, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    const opener = document.activeElement;
    el.focus({ preventScroll: true });
    const close = (e) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      }
    };
    // Consume Escape before the composer sees it, even after re-renders.
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("keydown", close, true);
      if (opener?.isConnected && document.activeElement === document.body)
        opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <section
      role="dialog"
      tabIndex={-1}
      className="message-source"
      ref={dialog}
      aria-label={en ? "Original message" : "原始消息"}
    >
      <div className="source-bar">
        <strong>{en ? "Original message" : "原始消息"}</strong>
        <i />
        <CopyText
          en={en}
          label={en ? "Copy original" : "复制原文"}
          value={text}
        />
        <button type="button" onClick={onClose}>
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
          {decision.review?.evidence && (
            <blockquote>{decision.review.evidence}</blockquote>
          )}
          {decision.recommendation && <p>{decision.recommendation}</p>}
          {decision.research?.candidates?.map((c) => (
            <p key={c.title}>
              {c.title} · {c.source} · {c.quote}
            </p>
          ))}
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
      {related
        ?.filter(
          (m) => !m.internal && !m.private && m.native && m.by !== "PAtrick",
        )
        .map((m, i) => (
          <details key={i}>
            <summary>
              {en ? "Related message" : "附带消息"} · {m.by} → {m.to} ·{" "}
              {new Date(m.at).toLocaleTimeString()}
            </summary>
            <pre>{m.text}</pre>
          </details>
        ))}
    </section>
  );
}

export const ChatMessage = memo(function ChatMessage({
  by,
  to,
  at,
  text,
  en,
  streaming = false,
  isLastSettled = false,
  view,
  native = false,
  incomplete = false,
  delivery,
  matchReason,
}) {
  const [raw, showRaw] = useState(false);
  const articleRef = useRef(null);
  const { body, markdown, owner, decision, related } =
    view ?? transcript(text, by, { streaming, native });
  const self = by === "你" || owner;
  const automatic = decision?.channel === "auto" || view?.automatic;
  const outgoing = self || by === "PAtrick";
  const author = self ? (en ? "You" : "你") : by;
  const scrollToTop = () => {
    const el = articleRef.current;
    const container = el?.closest(".chat-scroll");
    if (!el || !container) return;
    const top =
      el.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop -
      16;
    container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  };
  return (
    <article
      ref={articleRef}
      className={[
        "chat-message",
        outgoing ? "outgoing" : "incoming",
        self ? "user" : "",
        automatic ? "automatic" : "",
        streaming ? "streaming" : "",
        isLastSettled && !outgoing ? "is-last-settled" : "",
        raw ? "source-open" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      tabIndex={streaming ? undefined : 0}
      onPointerDownCapture={(e) => {
        delete e.currentTarget.dataset.keyboard;
      }}
      onKeyDown={(e) => {
        if (e.key === "Tab" || e.key === "Enter")
          e.currentTarget.dataset.keyboard = "true";
        // Chromium may hide the hover rail between leaving the article and
        // focusing its first action. Move focus before the rail disappears.
        if (
          e.key !== "Tab" ||
          e.shiftKey ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.target !== e.currentTarget ||
          streaming
        )
          return;
        const next = e.currentTarget.querySelector(
          "a[href],button:enabled,summary",
        );
        if (next) {
          next.focus();
          if (next === document.activeElement) e.preventDefault();
        }
      }}
      aria-live="off"
    >
      {by === "PAtrick" && !self && (
        <div className="message-author">
          {automatic
            ? en
              ? "PAtrick auto-replied"
              : "PAtrick 代答"
            : "PAtrick"}
          {decision && (
            <button type="button" onClick={() => showRaw(true)}>
              {en ? "Evidence" : "依据"} ↗
            </button>
          )}
        </div>
      )}
      {decision?.options?.length > 0 && (
        <details className="answered-decision">
          <summary>
            {decision.title} · {en ? "Answered" : "已答复"} ·{" "}
            {decision.channel === "feishu"
              ? en
                ? "Feishu"
                : "飞书"
              : automatic
                ? "PAtrick"
                : en
                  ? "Desktop"
                  : "桌面"}
          </summary>
          {decision.options.map((option, index) => (
            <div key={option.id}>
              <strong>
                {decision.choiceIndex === index && <Check />} {option.title}
              </strong>
              <div>
                {en ? "Pros" : "优点"}　{option.pros?.join(" · ")}
              </div>
              <div>
                {en ? "Cons" : "缺点"}　{option.cons?.join(" · ")}
              </div>
            </div>
          ))}
        </details>
      )}
      {view?.attachments?.map((file, index) => (
        <details key={index} className="sent-file">
          <summary>{file.name}</summary>
          {file.mimeType ? <NativeImage file={file} /> : <pre>{file.text}</pre>}
        </details>
      ))}
      <div className="message-body">
        {view?.type === "image" ? (
          <NativeImage file={view} />
        ) : view?.type === "diff" ? (
          <pre className="message-diff">
            <Diff text={body} />
          </pre>
        ) : markdown ? (
          streaming ? (
            <GrowingProse body={body} en={en} />
          ) : (
            <Prose body={body} en={en} />
          )
        ) : (
          <div className="message-plain">{body}</div>
        )}
      </div>
      {delivery && (
        <div role="status" className="message-delivery">
          {to} · {delivery}
        </div>
      )}
      {(view?.incomplete || incomplete) && (
        <div className="message-incomplete">
          {en ? "Interrupted" : "输出未完成"}
        </div>
      )}
      {!streaming && (
        <div className="message-tools">
          {outgoing && to && (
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
              {at != null && (
                <time dateTime={new Date(at).toISOString()}>
                  {new Date(at).toLocaleTimeString()}
                </time>
              )}
            </div>
          )}
          <CopyText
            en={en}
            label={en ? "Copy message text" : "复制正文"}
            value={view?.native ? text : body}
            iconOnly
          />
          {!outgoing && (
            <button
              type="button"
              className="icon-tool"
              aria-label={en ? "Scroll message to top" : "滚至消息顶部"}
              title={en ? "Scroll message to top" : "滚至消息顶部"}
              onClick={scrollToTop}
            >
              <ArrowUp />
            </button>
          )}
          <button
            type="button"
            className="icon-tool"
            aria-label={en ? "View original" : "查看原文"}
            title={en ? "View original" : "查看原文"}
            aria-expanded={raw}
            onClick={() => showRaw(!raw)}
          >
            <Braces />
          </button>
          {!outgoing && to && (
            <div className="message-meta">
              <strong>{author}</strong>
              <span>→</span>
              {to}
              {at != null && (
                <time dateTime={new Date(at).toISOString()}>
                  {new Date(at).toLocaleTimeString()}
                </time>
              )}
            </div>
          )}
        </div>
      )}
      {raw && (
        <Source
          text={view && !view.native && view.owner ? body : text}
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
