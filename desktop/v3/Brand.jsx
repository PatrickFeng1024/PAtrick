import { useLayoutEffect, useRef, useState } from "react";
import "./brand.css";

function Icon({ size, alt = "" }) {
  return (
    <img
      className="patrick-icon"
      src="./patrick.png"
      alt={alt}
      width={size}
      height={size}
      draggable={false}
    />
  );
}

export function StartupIcon({ alt }) {
  return <Icon size={50} alt={alt} />;
}

function Badge({ kind }) {
  return (
    <svg className="patrick-badge" viewBox="0 0 26 26" aria-hidden="true">
      {kind === "pending" ? (
        <>
          <rect
            x="4"
            y="4"
            width="18"
            height="18"
            rx="3.6"
            fill="#ffca83"
            transform="rotate(45 13 13)"
          />
          <path d="M13 7v7 M13 18v.1" stroke="#33210b" strokeWidth="3" />
        </>
      ) : (
        <>
          <circle cx="13" cy="13" r="12.3" fill="#d6fc80" />
          <path d="m6 13 5 5 9-10" stroke="#182416" strokeWidth="3.2" />
        </>
      )}
    </svg>
  );
}

// Keep only the selected work's presentation and watermarks, never its content.
function frame(work) {
  const { id, generation, rev, seq, status, request, question } = work ?? {};
  const trusted =
    !!id && !work.uncertain && work.dispatch !== "unknown" && !work.revoked;
  const current = (item) =>
    item && (item.generation == null || item.generation === generation);
  const active = trusted && status === "active";
  const waiting = trusted && (status === "waiting" || status === "paused");
  let badge = null;
  if (
    ((waiting || active) && current(request)) ||
    (waiting && current(question))
  )
    badge = "pending";
  else if (trusted && status === "done" && work.verdict?.passed === true)
    badge = "passed";
  return {
    id,
    generation,
    rev,
    seq,
    status,
    badge,
    active,
  };
}

// Coordinates are light centres on the 128-unit master. The spot is 42 units wide.
const sweep = [
  [0, 43, 92, 1],
  [80, 52, 71, 1],
  [190, 82, 62, 1],
  [300, 94, 44, 1],
  [390, 73, 30, 0.94],
  [480, 73, 30, 0],
].map(([ms, x, y, opacity]) => ({
  offset: ms / 480,
  transform: `translate(${((x - 21) / 42) * 100}%, ${((y - 21) / 42) * 100}%)`,
  opacity,
  easing: "ease-out",
}));

export default function Brand({ work }) {
  const box = useRef(null);
  const light = useRef(null);
  const marker = useRef(null);
  const last = useRef(null);
  const playing = useRef(null);
  const aborted = useRef(false);
  const [badge, setBadge] = useState(() => frame(work).badge);
  const [media] = useState(() =>
    globalThis.matchMedia?.("(prefers-reduced-motion: reduce)"),
  );
  const [interactive, setInteractive] = useState(
    () => !!globalThis.Element?.prototype.animate && !media?.matches,
  );

  function stop() {
    playing.current?.animation.cancel();
    playing.current = null;
    if (light.current) light.current.style.opacity = "0";
  }
  function visible() {
    return (
      interactive &&
      !media?.matches &&
      !document.hidden &&
      box.current.getClientRects().length
    );
  }
  function play(kind, node, frames, duration) {
    const animation = node.animate(frames, {
      duration,
      easing: kind === "sweep" ? "linear" : "ease-out",
    });
    playing.current = { kind, animation };
    animation.onfinish = () => {
      if (playing.current?.animation === animation) playing.current = null;
    };
  }
  function replay() {
    if (!visible() || playing.current?.kind === "sweep") return;
    stop();
    play("sweep", light.current, sweep, 480);
  }
  function tip(opacity, duration) {
    if (!visible() || (playing.current && playing.current.kind !== "tip"))
      return;
    const from = Number(getComputedStyle(light.current).opacity);
    stop();
    light.current.style.opacity = String(opacity);
    if (from !== opacity)
      play("tip", light.current, [{ opacity: from }, { opacity }], duration);
  }
  function release() {
    aborted.current = true;
    tip(0, 120);
  }

  useLayoutEffect(() => {
    const reset = () => {
      aborted.current = true;
      stop();
    };
    const preference = () => {
      reset();
      const button = box.current.querySelector("button");
      if (media.matches && button && button === document.activeElement) {
        const controls = box.current
          .closest("aside")
          ?.querySelectorAll("button:enabled");
        Array.from(controls ?? [])
          .find((el) => el !== button && el.getClientRects().length)
          ?.focus({ preventScroll: true });
      }
      setInteractive(!!Element.prototype.animate && !media.matches);
    };
    media?.addEventListener("change", preference);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("pagehide", reset);
    window.addEventListener("blur", reset);
    const observer =
      globalThis.ResizeObserver &&
      new ResizeObserver(([entry]) => {
        if (!entry.contentRect.width) reset();
      });
    observer?.observe(box.current);
    return () => {
      observer?.disconnect();
      media?.removeEventListener("change", preference);
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("pagehide", reset);
      window.removeEventListener("blur", reset);
      stop();
    };
  }, [media]);

  useLayoutEffect(() => {
    const next = frame(work);
    const prev = last.current;
    const same = prev && prev.id === next.id;
    if (
      same &&
      (next.generation < prev.generation ||
        next.rev < prev.rev ||
        next.seq < prev.seq)
    )
      return;
    const sameRun = same && prev.generation === next.generation;
    const seen = sameRun && prev.entered;
    // A native request may be the first snapshot we see of a turn. Answering
    // it resumes that same turn, even when the user just switched back to it.
    last.current = {
      ...next,
      entered:
        next.status === "active" ||
        (next.generation != null && (seen || next.badge === "pending")),
    };
    if (
      sameRun &&
      prev.status === next.status &&
      prev.active === next.active &&
      prev.badge === next.badge
    )
      return;
    aborted.current = true;
    setBadge(next.badge);
    if (same && next.active && !next.badge && !seen) {
      replay();
      return;
    }
    stop();
    if (same && next.badge && next.badge !== prev.badge && visible())
      play(
        "badge",
        marker.current,
        [{ opacity: 0 }, { opacity: 1 }],
        next.badge === "pending" ? 160 : 240,
      );
  }, [work]);

  const layers = (
    <>
      <Icon size={49} />
      <span className="patrick-light" ref={light} aria-hidden="true" />
      <span className="patrick-marker" ref={marker} aria-hidden="true">
        {badge && <Badge kind={badge} />}
      </span>
    </>
  );
  return (
    <div className="patrick-brand" ref={box}>
      {interactive ? (
        <button
          type="button"
          className="patrick-mark"
          aria-label="重播流光"
          onPointerEnter={(event) => {
            if (!event.buttons) tip(0.52, 140);
          }}
          onFocus={(event) => {
            if (event.target.matches(":focus-visible")) tip(0.52, 140);
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            aborted.current = false;
            tip(1, 80);
          }}
          onPointerLeave={release}
          onPointerCancel={release}
          onBlur={() => {
            if (playing.current?.kind === "sweep") stop();
            release();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            if (event.repeat) return event.preventDefault();
            tip(1, 80);
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (!event.detail || !aborted.current) replay();
          }}
        >
          {layers}
        </button>
      ) : (
        <span className="patrick-mark">{layers}</span>
      )}
      <strong>PAtrick</strong>
    </div>
  );
}
