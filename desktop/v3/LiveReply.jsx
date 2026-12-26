import { useLayoutEffect, useState } from "react";
import { ChatMessage } from "./ChatMessage.jsx";
import { appendFlow } from "./chat-flow.mjs";

// This row alone subscribes to deltas. The main view still owns committed turns.
export default function LiveReply({ id, rev, en, initial, scroll, follow }) {
  const [row, set] = useState(initial);
  useLayoutEffect(() => {
    let current = initial,
      mounted = true,
      recovering = false;
    const unsubscribe = window.patrick.subscribe(({ flow }) => {
      if (!flow || flow.id !== id) return;
      const next = appendFlow(current, flow, rev);
      if (next !== null) {
        if (next !== current) set((current = next));
        return;
      }
      if (recovering) return;
      recovering = true;
      window.patrick
        .snapshot({ compact: true })
        .then((s) => {
          const latest = s.streaming?.[id];
          if (
            !mounted ||
            latest?.rev !== rev ||
            (current &&
              (latest.stream < current.stream ||
                (latest.stream === current.stream &&
                  latest.text.length <= current.text.length)))
          )
            return;
          set((current = latest));
        })
        .catch(() => {})
        .finally(() => {
          recovering = false;
        });
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [id, rev, initial]);
  useLayoutEffect(() => {
    if (follow.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [row]);
  return row?.rev === rev ? (
    <ChatMessage
      by={row.agent}
      to="PAtrick"
      text={row.text}
      streaming
      en={en}
    />
  ) : null;
}
