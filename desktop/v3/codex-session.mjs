// Codex v2 has two identities per send. The numeric RPC id belongs to
// createRPC. The stable client id identifies the userMessage echo, including
// one received before the request promise settles.
import { randomUUID } from "node:crypto";
import { nativeImage, versionAtLeast } from "./chat-pool.mjs";

const failure = (code, message) => Object.assign(new Error(message), { code });
export function codexInput(text, attachments, images) {
  const unsupported = () =>
    failure(
      "UNSUPPORTED_ATTACHMENT",
      "此 Codex 会话无法独立接收该附件，请移除或选择支持的智能体。",
    );
  if (!Array.isArray(attachments) || attachments.length > 4)
    throw unsupported();
  const input = [{ type: "text", text, text_elements: [] }];
  let size = 0;
  for (const attachment of attachments) {
    const image = images && nativeImage(attachment);
    if (!image || (size += image.data.length) > 12 * 1024 * 1024)
      throw unsupported();
    input.push({
      type: "image",
      url: "data:" + image.mimeType + ";base64," + image.data,
    });
  }
  if (
    typeof text !== "string" ||
    !text.isWellFormed() ||
    text.includes("\0") ||
    (!text.trim() && !attachments.length)
  )
    throw failure("INPUT", "请输入可无损发送的正文");
  return input;
}

export function codexDispatches() {
  const registered = new Map();
  return {
    register(clientId = randomUUID(), turnId) {
      if (
        typeof clientId !== "string" ||
        !/^[\w.:-]{1,160}$/.test(clientId) ||
        registered.has(clientId)
      )
        throw failure("DUPLICATE", "发送标识无效或已用，请核对原会话");
      const receipt = { clientId, turnId, echoed: false };
      registered.set(clientId, receipt);
      return receipt;
    },
    echo(item, turnId) {
      if (item?.type !== "userMessage") return;
      const entry = registered.get(item.clientId);
      if (!entry || (entry.turnId && entry.turnId !== turnId)) return;
      entry.echoed = true;
      entry.turnId = turnId;
      return entry;
    },
    reject(entry, e) {
      // An explicit pre-execution rejection is the only safe retry. A lost
      // receipt, even for a known client id, is not an idempotency guarantee.
      if (
        !entry.echoed &&
        (e?.sent === false || [-32601, -32602].includes(e?.code))
      ) {
        registered.delete(entry.clientId);
        return true;
      }
      return false;
    },
  };
}

export async function openCodexSession(factory, options) {
  if (options.version && !versionAtLeast(options.version, "0.110.0"))
    throw failure("VERSION", "Codex 版本过低，请升级后再试");
  const session = await factory(options);
  if (
    !session?.sessionId ||
    typeof session.send !== "function" ||
    (options.sessionId && session.sessionId !== options.sessionId) ||
    (options.account && session.account && options.account !== session.account)
  ) {
    await session?.close?.();
    throw failure("RESUME", "无法核对 Codex 原会话身份");
  }
  return session;
}
