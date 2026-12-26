import { createHash, randomBytes, randomUUID } from "node:crypto";

const CONFIG = "feishu:binding";
const CARD = "feishu:card:";
const RETRY = "feishu:retired:";
const TTL = 10 * 60_000;
const modes = ["off", "notice", "cards"];
const statuses = {
  waiting: "等待决定",
  done: "已完成",
  paused: "已暂停",
  active: "进行中",
};
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const opaque = () => randomBytes(18).toString("base64url");
const identifier = (s) =>
  typeof s === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const validApp = (s) =>
  typeof s === "string" && /^cli_[0-9a-fA-F]{16}$/.test(s);
const validSecret = (s) => typeof s === "string" && /^[!-~]{8,256}$/.test(s);
const validOwner = (owner) =>
  [owner?.tenant, owner?.open, owner?.chat].every(identifier);
const toast = (content, type = "info") => ({ toast: { type, content } });
const stale = () => toast("卡片已失效，请在 PAtrick 查看当前状态。", "warning");
const plain = (content) => ({ tag: "plain_text", content });
const line = (text) => ({ tag: "div", text: plain(text) });
const button = (text, key) => ({
  tag: "button",
  text: plain(text),
  type: "default",
  behaviors: [{ type: "callback", value: { key } }],
});
const card = (title, ...elements) => ({
  schema: "2.0",
  config: { update_multi: true, enable_forward: false },
  header: { title: plain(title), template: "green" },
  body: { elements },
});
const notice = () =>
  card("PAtrick", line("有一项工作待处理，请回到工作台查看。"));
const closed = (text) => card("PAtrick · 只读", line(text));

// Only short display fields are eligible. Never partially redact a trade-off
// or fall back to work.goal, an instruction, evidence, or an agent transcript.
function displayable(text) {
  return (
    typeof text === "string" &&
    text.trim().length > 0 &&
    text.length <= 120 &&
    /^[\p{Script=Han}a-zA-Z0-9 ，。、：！？；（）“”‘’(),!?%+-]+$/u.test(text) &&
    !/(?:[a-z0-9-]{17}|\d{7}|secret|token|passw|api[ -]?key|bearer|private key|http|授权|批准|权限|凭据|密码|口令|密钥|令牌|验证码|机密|敏感|身份证|账号|银行卡|手机号|私钥|删除文件|付款|转账|执行命令)/i.test(
      text,
    )
  );
}
function canDecide(q) {
  const list = (xs) =>
    Array.isArray(xs) &&
    xs.length > 0 &&
    xs.length <= 4 &&
    xs.every(displayable);
  return (
    displayable(q?.title) &&
    !q.requiresApproval &&
    !q.permission &&
    (!q.kind || ["decision", "comparison", "choice"].includes(q.kind)) &&
    typeof q.id === "string" &&
    !!q.id &&
    Number.isSafeInteger(q.revision) &&
    Array.isArray(q.options) &&
    q.options.length === 2 &&
    q.options.every(
      (o) =>
        typeof o?.id === "string" &&
        !!o.id &&
        displayable(o.title) &&
        list(o.pros) &&
        list(o.cons) &&
        typeof o.instruction === "string" &&
        !!o.instruction.trim(),
    ) &&
    q.options[0].id !== q.options[1].id
  );
}

function render(work, mode, keys = {}) {
  if (
    mode !== "cards" ||
    work.requiresApproval ||
    !identifier(work.id) ||
    work.id.length > 40 ||
    /secret|token|password|^sk[-_]|^gh[pousr]_/i.test(work.id)
  )
    return notice();
  const title = "工作 " + work.id + " · " + statuses[work.status];
  const q = work.question;
  if (work.status === "waiting") {
    if (!canDecide(q)) return notice();
    const elements = [line(q.title)];
    q.options.forEach((o, i) => {
      const label = i ? "B" : "A";
      elements.push(
        line(label + " · " + o.title),
        line("优点　" + o.pros.join("；")),
        line("缺点　" + o.cons.join("；")),
        button("选择 " + label, (keys[i] = opaque())),
      );
    });
    elements.push({
      tag: "form",
      name: "proposal",
      elements: [
        {
          tag: "input",
          name: "answer",
          required: true,
          placeholder: plain("写我的方案"),
        },
        {
          ...button("按原文发送", (keys.text = opaque())),
          name: "send",
          form_action_type: "submit",
        },
      ],
    });
    return card(title, ...elements);
  }
  if (work.status === "done")
    return card(title, line("回到 PAtrick 查看成果与验收记录。"));
  const pause = work.status === "active";
  return card(
    title,
    line("仅沿用本机已确认的权限。"),
    button(pause ? "暂停工作" : "继续工作", (keys.control = opaque())),
  );
}

// Version the actual frozen choice as well as the public revision. Arbitrary
// option IDs and instructions never appear in a callback or a card record.
function version(w) {
  return hash([
    w.id,
    w.generation,
    w.status,
    w.status === "waiting" ? w.question : null,
    !!w.requiresApproval,
  ]);
}
function eligible(w) {
  return (
    w &&
    typeof w.id === "string" &&
    !!w.id &&
    Number.isSafeInteger(w.generation) &&
    Object.hasOwn(statuses, w.status) &&
    !w.archived &&
    w.allowFeishu !== false &&
    w.allowOutbound !== false
  );
}
function secure(ctx) {
  try {
    if (ctx.caps?.secure === false || !ctx.safeStorage?.isEncryptionAvailable())
      return false;
    if ((ctx.caps?.platform ?? process.platform) === "linux") {
      const backend = ctx.safeStorage.getSelectedStorageBackend?.();
      return !!backend && !["basic_text", "unknown"].includes(backend);
    }
    return true;
  } catch {
    return false;
  }
}

// One isolated SDK cache per connection. Even token refreshes and the actual
// POST after refresh must still belong to the current live connection.
async function connectSdk(ctx, session, handlers, allowed) {
  const sdk = ctx.feishuSdk ?? (await import("@larksuiteoapi/node-sdk"));
  if (!allowed()) return;
  const logger = { error() {}, warn() {}, info() {}, debug() {}, trace() {} };
  async function request(options) {
    const url = new URL(options.url);
    const discovery = url.pathname === "/callback/ws/endpoint";
    if (
      !allowed() ||
      session.stage === "changing" ||
      (!discovery && session.link !== "online") ||
      (!discovery && session.checkWork && !session.checkWork()) ||
      url.origin !== "https://open.feishu.cn" ||
      url.username ||
      url.password
    )
      throw Error();
    const response = await sdk.defaultHttpInstance.request({
      ...options,
      signal: session.abort.signal,
      timeout: 15000,
      maxRedirects: 0,
      proxy: false,
    });
    if (!allowed()) throw Error();
    if (discovery && response.code === 0) {
      const target = new URL(response.data.URL);
      if (
        target.protocol !== "wss:" ||
        target.username ||
        target.password ||
        target.port ||
        !target.hostname.endsWith(".feishu.cn")
      )
        throw Error();
    }
    return response;
  }
  const options = {
    appId: session.appId,
    appSecret: session.secret,
    domain: sdk.Domain.Feishu,
    cache: new sdk.DefaultCache(),
    logger,
    httpInstance: {
      request,
      post: (url, data) => request({ url, data, method: "post" }),
    },
  };
  const dispatcher = new sdk.EventDispatcher({
    logger,
    cache: options.cache,
  }).register({
    "im.message.receive_v1": handlers.message,
    "card.action.trigger": handlers.action,
  });
  session.client = new sdk.Client(options);
  session.ws = new sdk.WSClient({
    ...options,
    autoReconnect: true,
    onReady: handlers.ready,
    onReconnected: handlers.ready,
    onReconnecting: handlers.offline,
    onError: handlers.failed,
  });
  await session.ws.start({ eventDispatcher: dispatcher });
}

async function send(s, content, uuid) {
  const result = await s.client.im.message.create({
    params: { receive_id_type: "chat_id" },
    data: {
      receive_id: s.owner.chat,
      msg_type: "interactive",
      content: JSON.stringify(content),
      uuid,
    },
  });
  if (
    result?.code !== 0 ||
    !identifier(result.data?.message_id) ||
    (result.data.chat_id && result.data.chat_id !== s.owner.chat)
  )
    throw Error();
  return result.data.message_id;
}
async function patch(s, messageId, content) {
  const result = await s.client.im.message.patch({
    path: { message_id: messageId },
    data: { content: JSON.stringify(content) },
  });
  if (result?.code !== 0) throw Error();
}

/**
 * Install once, after the core reply/control endpoints. Invoke ctx.onWork
 * after the committed work is readable in the journal. A restored journal
 * must be marked ctx.restored by the host before install. Encrypted journal
 * history alone cannot distinguish a rollback from an ordinary restart.
 *
 * Reminders start off. "cards" is an explicit grant for display fields in
 * future work transitions. A host with finer permissions must supply
 * allowOutbound=false or allowFeishu=false for work that cannot be shared.
 */
export async function installFeishu(ctx) {
  const { db } = ctx;
  let current,
    stopped = false,
    problem = "",
    changing = false;
  let writes = Promise.resolve();
  const config = () => db.get(CONFIG);
  const changed = () => ctx.changed?.();
  let needsPairing = !!ctx.restored && !!config()?.sealed;
  const available = () => !db.error && !needsPairing && secure(ctx);
  const live = (s) =>
    !!s && s === current && !stopped && available() && !s.abort.signal.aborted;
  const online = (s) => live(s) && s.link === "online";
  const enabled = (s) =>
    live(s) &&
    s.stage === "verified" &&
    s.mode !== "off" &&
    config()?.rev === s.rev;
  const report = (s, msg) => {
    if (s === current && !stopped) {
      problem = msg;
      changed();
    }
  };
  const view = () => {
    const s = current;
    const mask = (id) => "••••" + id.slice(-6);
    return {
      secure: secure(ctx),
      configured: !!config()?.sealed,
      rev: config()?.rev ?? 0,
      stage: s?.stage ?? "idle",
      link: s?.link ?? "offline",
      appId: s?.appId ?? "",
      mode: s?.mode ?? "off",
      code: s?.code,
      expiresAt: s?.expiresAt,
      candidate: s?.candidate,
      owner: s?.owner && {
        tenant: mask(s.owner.tenant),
        open: mask(s.owner.open),
        chat: mask(s.owner.chat),
      },
      issue: db.error
        ? "资料库只读，飞书已停用。"
        : needsPairing
          ? "恢复备份后请撤销旧绑定并重新配对。"
          : problem,
    };
  };
  ctx.views.push(() => ({ mobile: view() }));

  // Retire the socket before any asynchronous work. Old callbacks retain the
  // old session object even if a replacement uses the same application ID.
  function stop() {
    const s = current;
    current = undefined;
    if (!s) return;
    clearTimeout(s.timer);
    s.abort.abort();
    try {
      s.ws?.close({ force: true });
    } catch {
      /* Already disconnected. */
    }
    s.secret = s.code = undefined;
  }
  function saveConfig(s, mode) {
    const job = writes.then(async () => {
      if (!live(s)) throw Error();
      const { appId, secret, owner } = s;
      const scope = randomUUID();
      const sealed = ctx.safeStorage
        .encryptString(JSON.stringify({ appId, secret, owner, scope, mode }))
        .toString("base64");
      const row = await ctx.save(CONFIG, { sealed }, s.rev);
      if (!live(s)) return;
      Object.assign(s, { rev: row.rev, scope, mode, stage: "verified" });
      clearTimeout(s.timer);
      s.expiresAt = s.candidate = s.probe = undefined;
      report(s, "");
    });
    writes = job.catch(() => {});
    return job;
  }

  const keyFor = (id) => CARD + hash(id);
  const latest = (id) =>
    db.get("work:" + id) ?? db.all("work:").find((w) => w.id === id);
  const readCard = (s, key) => {
    const row = db.get(key);
    return row?.scope === s.scope ? row : undefined;
  };
  const writeCard = (s, key, row, op) =>
    ctx.save(
      key,
      { ...row, scope: s.scope },
      row.rev ?? db.get(key)?.rev ?? 0,
      op,
    );

  // A create without a definite receipt remains uncertain. Reconnect may
  // retry a read-only PATCH but never repeats an ambiguous message creation.
  async function reconcile(s, id) {
    if (!enabled(s)) return;
    const key = keyFor(id);
    let row = readCard(s, key);
    const w = latest(id);
    if (!eligible(w) || w.id !== id) return;
    const stamp = version(w);
    if (!online(s)) {
      if (!row) await writeCard(s, key, { id, state: "pending" });
      return;
    }
    if (
      row?.message &&
      row.state !== "closed" &&
      (row.stamp !== stamp || row.state === "claimed")
    ) {
      const text =
        row.state === "claimed"
          ? "请求已收到，请在工作台核对最终结果。"
          : "此版本已结束，请在工作台查看最新进度与决定来源。";
      try {
        await patch(s, row.message, closed(text));
      } catch {
        report(s, "旧卡片更新失败，旧按钮已失效。重新连接后将重试更新。");
        // A stale card must not block a newer decision.
        if (row.stamp === stamp || !enabled(s)) return;
        const retryKey = RETRY + hash([s.scope, row.message]);
        if (!db.get(retryKey))
          await ctx.save(
            retryKey,
            { scope: s.scope, id, message: row.message },
            0,
          );
      }
      if (!enabled(s) || readCard(s, key)?.rev !== row.rev) return;
      s.messages.delete(row.message);
      row = await writeCard(s, key, { ...row, state: "closed", keys: {} });
    }
    if (row?.stamp === stamp) {
      if (row.state === "sending")
        report(s, "提醒送达情况未知，未重复发送。请回工作台核对。");
      return;
    }
    if (
      !enabled(s) ||
      !online(s) ||
      !eligible(latest(id)) ||
      version(latest(id)) !== stamp
    )
      return;
    if (s.mode === "notice" && w.status === "active") return;
    const keys = {};
    let content = render(w, s.mode, keys);
    if (JSON.stringify(content).includes(s.secret)) {
      content = notice();
      for (const name of Object.keys(keys)) delete keys[name];
    }
    const uuid = randomUUID();
    row = await writeCard(s, key, { id, stamp, uuid, state: "sending", keys });
    if (
      !enabled(s) ||
      !online(s) ||
      !eligible(latest(id)) ||
      version(latest(id)) !== stamp
    ) {
      if (enabled(s))
        await writeCard(s, key, { id, rev: row.rev, state: "pending" });
      return;
    }
    // The SDK may await a tenant token before sending the actual message.
    // The outbound queue serializes this guard through the final HTTP call.
    s.checkWork = () => {
      const now = latest(id);
      return enabled(s) && eligible(now) && version(now) === stamp;
    };
    try {
      const message = await send(s, content, uuid);
      if (enabled(s)) {
        await writeCard(s, key, { ...row, message, state: "sent" });
        s.messages.set(message, id);
      }
    } finally {
      s.checkWork = undefined;
    }
  }
  function enqueue(s, id) {
    if (!enabled(s)) return;
    s.outbound = s.outbound
      .then(() => reconcile(s, id))
      .catch(() => {
        report(s, "提醒或回执未能确认，工作台仍可操作。请检查飞书连接和权限。");
      });
    return s.outbound;
  }
  ctx.onWork = (work) => {
    if (eligible(work)) return enqueue(current, work.id);
  };

  function message(s, event) {
    if (!online(s) || s.stage !== "pairing" || Date.now() >= s.expiresAt)
      return;
    const { sender, message: m } = event;
    if (
      event.app_id !== s.appId ||
      !identifier(event.event_id) ||
      !identifier(m?.message_id) ||
      m.chat_type !== "p2p" ||
      m.message_type !== "text" ||
      sender?.sender_type !== "user" ||
      event.tenant_key !== sender.tenant_key ||
      typeof m.content !== "string" ||
      m.content.length > 512
    )
      return;
    const owner = {
      tenant: event.tenant_key,
      open: sender.sender_id?.open_id,
      chat: m.chat_id,
    };
    if (!validOwner(owner)) return;
    let text;
    try {
      text = JSON.parse(m.content)?.text;
    } catch {
      return;
    }
    if (typeof text !== "string" || text.trim() !== s.code) return;
    // Consume synchronously. A second sender cannot replace the candidate.
    s.code = undefined;
    s.candidate = opaque();
    s.owner = owner;
    s.stage = "candidate";
    changed();
  }
  async function test(s, candidate) {
    if (
      !online(s) ||
      s.stage !== "candidate" ||
      !candidate ||
      s.candidate !== candidate ||
      Date.now() >= s.expiresAt
    )
      throw Error();
    s.stage = "testing";
    changed();
    const key = opaque();
    try {
      const message = await send(
        s,
        card(
          "PAtrick · 连接测试",
          line("请确认这是你本人的单聊。本次测试不包含工作内容。"),
          button("确认是我", key),
        ),
        randomUUID(),
      );
      if (!live(s)) return;
      s.probe = { message, key };
      s.stage = "testing";
      report(s, "");
    } catch {
      s.stage = "candidate";
      report(s, "测试卡未送达。请检查机器人发信权限，再重新测试。");
      throw Error();
    }
  }
  async function verify(s, message) {
    try {
      if (!online(s)) throw Error();
      await patch(s, message, closed("测试成功。请回 PAtrick 选择提醒范围。"));
      if (!online(s) || Date.now() >= s.expiresAt) throw Error();
      await saveConfig(s, "off");
    } catch {
      if (!live(s)) return;
      s.stage = "candidate";
      report(s, "更新测试卡或加密保存失败，尚未启用。请检查权限后重新测试。");
    }
  }
  function match(s, e) {
    return (
      online(s) &&
      s.owner &&
      e.app_id === s.appId &&
      identifier(e.event_id) &&
      e.tenant_key === s.owner.tenant &&
      e.operator?.open_id === s.owner.open &&
      (e.operator.tenant_key === undefined ||
        e.operator.tenant_key === s.owner.tenant) &&
      e.context?.open_chat_id === s.owner.chat &&
      identifier(e.context.open_message_id) &&
      e.action?.tag === "button" &&
      identifier(e.action.value?.key)
    );
  }
  async function action(s, event) {
    const started = Date.now();
    if (!match(s, event)) return stale();
    const token = event.action.value.key;
    const message = event.context.open_message_id;
    if (
      s.stage === "testing" &&
      s.probe?.message === message &&
      s.probe.key === token &&
      Date.now() < s.expiresAt
    ) {
      s.stage = "verifying";
      s.probe = undefined;
      changed();
      setImmediate(() => void verify(s, message));
      return toast("已收到确认，正在验证卡片更新。");
    }
    if (!enabled(s) || s.mode !== "cards") return stale();
    const workId = s.messages.get(message);
    if (!workId) return stale();
    const key = keyFor(workId);
    const row = readCard(s, key);
    const w = latest(workId);
    if (
      row?.message !== message ||
      row.state !== "sent" ||
      !eligible(w) ||
      w.id !== workId ||
      version(w) !== row.stamp
    )
      return stale();
    const { id, generation, question: q } = w;
    let submit;
    if (w.status === "waiting" && canDecide(q) && !w.requiresApproval) {
      const args = {
        id,
        generation,
        questionId: q.id,
        revision: q.revision,
        channel: "feishu",
      };
      if (token === row.keys.text) {
        const text = event.action.form_value?.answer;
        if (typeof text !== "string" || !text.trim() || text.length > 8000)
          return toast("请输入 1 到 8000 个字符。", "warning");
        args.text = text;
      } else {
        const index = [row.keys[0], row.keys[1]].indexOf(token);
        if (index === -1) return stale();
        args.optionId = q.options[index].id;
      }
      submit = () => ctx.api.reply(args);
    } else if (
      token === row.keys.control &&
      ["active", "paused"].includes(w.status)
    ) {
      submit = () =>
        ctx.api.control({
          id,
          action: w.status === "active" ? "pause" : "resume",
        });
    } else return stale();

    // Journal CAS claims this card and event. The core alone arbitrates the
    // cross-channel first answer. Identical concurrent operations can both
    // get the same successful journal receipt, so allow one claimant per card.
    if (s.claims.has(key)) return stale();
    s.claims.add(key);
    try {
      await writeCard(
        s,
        key,
        { ...row, state: "claimed", keys: {} },
        "feishu:" + hash([s.scope, event.event_id]),
      );
    } catch {
      return stale();
    } finally {
      s.claims.delete(key);
    }
    async function apply() {
      try {
        const now = latest(id);
        if (
          !enabled(s) ||
          !online(s) ||
          !eligible(now) ||
          version(now) !== row.stamp
        )
          return stale();
        const result = await submit();
        if (result?.ok === false) return stale();
        return toast("已提交，请在工作台查看处理结果。", "success");
      } catch {
        return toast("未能确认处理结果，请回工作台核对。", "warning");
      } finally {
        enqueue(s, id);
      }
    }
    // A slow core command must not hold the WebSocket acknowledgement open.
    // This provisional toast only confirms receipt, never the decision.
    let timer;
    try {
      return await Promise.race([
        apply(),
        new Promise((resolve) => {
          timer = setTimeout(
            () => resolve(toast("已收到请求，正在核对工作状态。")),
            Math.max(0, 1800 - (Date.now() - started)),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function start(data) {
    stop();
    problem = "";
    const s = (current = {
      ...data,
      rev: config()?.rev ?? 0,
      link: "connecting",
      abort: new AbortController(),
      stage: data.owner ? "verified" : "pairing",
      outbound: Promise.resolve(),
      messages: new Map(),
      claims: new Set(),
    });
    if (!s.owner) {
      s.code = randomBytes(8).toString("hex").toUpperCase();
      s.expiresAt = Date.now() + TTL;
      s.timer = setTimeout(() => {
        if (s !== current || s.stage === "verified") return;
        stop();
        problem = "配对已过期，请重新连接。";
        changed();
      }, TTL);
      s.timer.unref();
    }
    function ready() {
      if (!live(s)) return;
      s.link = "online";
      report(s, "");
      if (!enabled(s)) return;
      // Only reconcile work already tracked in this permission scope. Never
      // enumerate old work for first-time delivery after enabling reminders.
      for (const row of db.all(CARD)) {
        if (row.scope !== s.scope || !row.id) continue;
        if (row.state === "sent") s.messages.set(row.message, row.id);
        enqueue(s, row.id);
      }
      for (const retry of db.all(RETRY)) {
        if (retry.scope !== s.scope || !retry.message) continue;
        s.outbound = s.outbound
          .then(async () => {
            if (!enabled(s) || !online(s) || !eligible(latest(retry.id)))
              return;
            const key = RETRY + hash([s.scope, retry.message]);
            if (db.get(key)?.rev !== retry.rev) return;
            await patch(
              s,
              retry.message,
              closed("此版本已结束，请在工作台查看最新进度。"),
            );
            if (enabled(s)) await ctx.save(key, { closed: true }, retry.rev);
          })
          .catch(() => report(s, "旧卡片更新失败，请在工作台查看最新状态。"));
      }
    }
    function failed() {
      s.link = "failed";
      report(s, "长连接失败，请核对自建应用凭据和长连接配置。");
    }
    void connectSdk(
      ctx,
      s,
      {
        ready,
        failed,
        offline() {
          s.link = "reconnecting";
          report(s, "正在重连，仍可在工作台操作。");
        },
        message: (e) => message(s, e),
        action: (e) => action(s, e).catch(() => stale()),
      },
      () => live(s),
    ).catch(failed);
    changed();
  }

  function restore() {
    if (!available() || !config()?.sealed) throw Error();
    const { appId, secret, owner, scope, mode } = JSON.parse(
      ctx.safeStorage.decryptString(Buffer.from(config().sealed, "base64")),
    );
    if (
      !validApp(appId) ||
      !validSecret(secret) ||
      !validOwner(owner) ||
      !identifier(scope) ||
      !modes.includes(mode)
    )
      throw Error();
    start({ appId, secret, owner, scope, mode });
  }
  ctx.api.mobile = async (data = {}) => {
    if (stopped) throw Error("飞书连接已关闭");
    const s = current;
    if (data.action === "status") return view();
    if (data.action === "revoke") {
      stop();
      problem = "";
      changed();
      changing = true;
      try {
        await writes;
        if (config()?.sealed)
          await ctx.save(CONFIG, { revoked: true }, config().rev);
        needsPairing = false;
      } catch {
        problem =
          "本次连接已关闭，未能保存撤销。重启前请修复资料库并再次撤销。";
        throw Error(problem);
      } finally {
        changing = false;
        changed();
      }
      return view();
    }
    if (!available() || changing) throw Error("当前无法安全更改飞书配置");
    try {
      switch (data.action) {
        case "connect": {
          const { appId, appSecret } = data;
          if (config()?.sealed || !validApp(appId) || !validSecret(appSecret))
            throw Error();
          start({ appId, secret: appSecret, mode: "off" });
          break;
        }
        case "test":
          await test(s, data.candidate);
          break;
        case "configure": {
          if (
            !live(s) ||
            s.stage !== "verified" ||
            data.rev !== s.rev ||
            !modes.includes(data.mode)
          )
            throw Error();
          if (s.mode === data.mode) break;
          changing = true;
          s.stage = "changing";
          // Disable in-flight sends and invalidate old buttons before switching
          // the permission scope, even when the new mode is more permissive.
          s.link = "offline";
          try {
            s.ws?.close({ force: true });
            await saveConfig(s, data.mode);
            if (live(s)) restore();
          } catch {
            if (current === s) stop();
            problem = "未能保存提醒范围，连接已关闭。请重试或撤销绑定。";
            throw Error();
          } finally {
            changing = false;
            changed();
          }
          break;
        }
        case "retry":
          restore();
          break;
        default:
          throw Error();
      }
      return view();
    } catch {
      throw Error(problem || "操作未完成，请核对凭据、配对状态和设置版本。");
    }
  };
  ctx.dispose.push(async () => {
    stopped = true;
    stop();
    await writes;
  });
  if (config()?.sealed && available()) {
    try {
      restore();
    } catch {
      problem = "无法解密原绑定，请检查系统凭据库或撤销后重新配对。";
    }
  }
}
