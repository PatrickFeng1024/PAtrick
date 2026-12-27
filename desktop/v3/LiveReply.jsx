import { useLayoutEffect, useRef, useState } from "react";
import { ChatMessage } from "./ChatMessage.jsx";
import { appendFlow } from "./chat-flow.mjs";

// The parent keys native rows by generation. Queue, tool and request events
// advance the work revision, but do not start a new reply.
export default function LiveReply({
  id,
  rev,
  en,
  initial,
  scroll,
  follow,
  native,
  editor,
  generation,
}) {
  const [row, set] = useState(() =>
    initial?.rev === rev
      ? initial
      : native && editor?.partial?.generation === generation
        ? editor?.partial?.row
        : undefined,
  );
  const current = useRef(row);
  useLayoutEffect(() => {
    if (initial?.rev !== rev) return;
    const prior = current.current;
    if (
      prior &&
      (initial.stream < prior.stream ||
        (initial.stream === prior.stream &&
          initial.text.length <= prior.text.length))
    )
      return;
    set((current.current = initial));
  }, [initial, rev]);
  useLayoutEffect(() => {
    let mounted = true,
      recovering = false,
      frame;
    function commit(next) {
      current.current = next;
      if (native && editor) editor.partial = { generation, row: next };
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        set(current.current);
      });
    }
    const unsubscribe = window.patrick.subscribe(({ flow }) => {
      if (!flow || flow.id !== id || flow.rev !== rev) return;
      const next = appendFlow(current.current, flow, rev);
      if (next !== null) {
        if (next !== current.current) commit(next);
        return;
      }
      if (recovering) return;
      recovering = true;
      window.patrick
        .snapshot({ compact: true })
        .then((s) => {
          const latest = s.streaming?.[id];
          const prior = current.current;
          if (
            !mounted ||
            latest?.rev !== rev ||
            (prior &&
              (latest.stream < prior.stream ||
                (latest.stream === prior.stream &&
                  latest.text.length <= prior.text.length)))
          )
            return;
          commit(latest);
        })
        .catch(() => {})
        .finally(() => {
          recovering = false;
        });
    });
    return () => {
      mounted = false;
      if (frame != null) cancelAnimationFrame(frame);
      unsubscribe();
    };
  }, [id, rev, native, editor, generation]);
  useLayoutEffect(() => {
    if (native && editor && row) editor.partial = { generation, row };
    if (follow.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [row, scroll, follow, native, editor, generation]);
  return row && (native || row.rev === rev) ? (
    <ChatMessage
      by={row.agent}
      to="PAtrick"
      text={row.text}
      native={native === true || row.native === true}
      streaming
      en={en}
    />
  ) : null;
}
