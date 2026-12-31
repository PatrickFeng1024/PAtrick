// One restricted learning request. Startup, retries and openInput share
// the first window. Only the authorized handoff can start a second one.
const defaultWindowMs = 90_000;
const defaultPreflightMs = 60_000;

export function learningDeadline(
  parent,
  timeout,
  now = () => performance.now(),
  {
    preflightMs = defaultPreflightMs,
    prepareMs = defaultWindowMs,
    replyTimeoutMs = defaultWindowMs,
  } = {},
) {
  const expiry = new AbortController();
  const signal = parent
    ? AbortSignal.any([parent, expiry.signal])
    : expiry.signal;
  const start = now();
  let due = start + prepareMs;
  let released = false;
  let timer = setTimeout(expire, prepareMs);

  function expire() {
    if (timer && !signal.aborted)
      expiry.abort(timeout(released ? "reply" : "prepare"));
  }
  function check() {
    // A blocked event loop can deliver a promise before the timer callback.
    if (now() >= due) expire();
    signal.throwIfAborted();
    if (!timer) throw new Error("Learning call closed");
  }
  function preflight() {
    if (now() - start >= preflightMs) expire();
    check();
  }
  function release() {
    check();
    if (released) throw new Error("Input already released");
    released = true;
    clearTimeout(timer);
    due = now() + replyTimeoutMs;
    timer = setTimeout(expire, replyTimeoutMs);
  }
  function close() {
    clearTimeout(timer);
    timer = null;
  }
  return { signal, expire, check, preflight, release, close };
}
