// Read-only metadata. No credentials, installer or invocation of a CLI updater.
const version = /^(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})$/;
export const notes = Object.freeze({
  Codex: "https://github.com/openai/codex/releases",
  Antigravity: "https://github.com/google-antigravity/antigravity-cli/releases",
});
export async function agyRelease(
  platform = process.platform,
  arch = process.arch,
) {
  if (platform !== "darwin" || arch !== "arm64")
    return { status: "unsupported" };
  const result = await fetch(
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json",
    { redirect: "error", signal: AbortSignal.timeout(6000) },
  );
  if (!result.ok) throw Error("未取得公开清单");
  let size = 0;
  const chunks = [];
  for await (const chunk of result.body) {
    if ((size += chunk.byteLength) > 32768) throw Error("版本清单过大");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof data.version !== "string" || !version.test(data.version))
    throw Error("未识别版本");
  return { latest: data.version };
}
export function compareVersion(installed, result) {
  if (result?.status !== "ok") return result?.status ?? "checking";
  if (!version.test(installed) || !version.test(result.latest))
    return "unknown";
  const latest = result.latest.split(".").map(Number);
  const delta = installed
    .split(".")
    .map((part, i) => Number(part) - latest[i])
    .find(Boolean);
  return !delta ? "current" : delta < 0 ? "newer" : "unverified";
}
export function versionLookup(providers, now = Date.now) {
  const pending = new Map(),
    success = new Map();
  return (id) => {
    if (
      typeof id !== "string" ||
      !Object.hasOwn(notes, id) ||
      !Object.hasOwn(providers, id) ||
      !providers[id]?.checkUpdate
    )
      return Promise.resolve({ status: "unsupported" });
    if (pending.has(id)) return pending.get(id);
    const old = success.get(id);
    if (old && now() - old.at >= 0 && now() - old.at < 300000)
      return Promise.resolve(old);
    const task = Promise.resolve()
      .then(() => providers[id].checkUpdate())
      .then((data) => {
        if (data?.status === "unsupported") return { status: "unsupported" };
        if (typeof data?.latest !== "string" || !version.test(data.latest))
          throw Error();
        const record = { status: "ok", latest: data.latest, at: now() };
        success.set(id, record);
        return record;
      })
      .catch(() => ({ ...old, status: "offline" }))
      .finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  };
}
