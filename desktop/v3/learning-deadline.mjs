// One restricted learning request. Startup, retries and openInput share
// the first window. Only the authorized handoff can start a second one.
const windowMs = 90_000;

export function learningDeadline(
  parent,
  timeout,
  now = () => performance.now(),
) {
  const expiry = new AbortController();
  const signal = parent
    ? AbortSignal.any([parent, expiry.signal])
    : expiry.signal;
  const start = now();
  let due = start + windowMs;
  let released = false;
  let timer = setTimeout(expire, windowMs);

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
    if (now() - start >= 60_000) expire();
    check();
  }
  function release() {
    check();
    if (released) throw new Error("Input already released");
    released = true;
    clearTimeout(timer);
    due = now() + windowMs;
    timer = setTimeout(expire, windowMs);
  }
  function close() {
    clearTimeout(timer);
    timer = null;
  }
  return { signal, expire, check, preflight, release, close };
}
