import { createHash, randomBytes, randomUUID } from "node:crypto";

const CONFIG = "feishu:binding";
const CARD = "feishu:card:";
const RETRY = "feishu:retired:";
const COMMAND = "feishu:command:";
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
const notice = (done) =>
  card(
    "PAtrick",
    line(
      done
        ? "工作状态已更新，请回到工作台查看。"
        : "有一项工作待处理，请回到工作台查看。",
    ),
  );
const closed = (text) => card("PAtrick · 只读", line(text));

// Only short display fields are eligible. Never partially redact a trade-off
// or fall back to work.goal, an instruction, evidence, or an agent transcript.
function displayable(text) {
  return (
    typeof text === "string" &&
    text.trim().length > 0 &&
    text.length <= 120 &&
    /^[\p{Script=Han}a-zA-Z0-9 ，。、：！？；（）“”‘’「」·(),!?%+-]+$/u.test(
      text,
    ) &&
    !/(?:[a-z0-9-]{17}|\d{7}|secret|token|passw|api[ -]?key|bearer|private key|http|授权|批准|权限|凭据|密码|口令|密钥|令牌|验证码|机密|敏感|身份证|账号|银行卡|手机号|私钥|删除文件|付款|转账|执行命令)/i.test(
      text,
    )
  );
}
// Project a single business question into a card. Approval requests and
// compound schemas never share this path. Native callbacks keep the original IDs.
function mobileWork(w) {
  const q = w?.request;
  if (
    !w?.native ||
    !q ||
    !["waiting", "active"].includes(w.status) ||
    q.kind !== "question" ||
    q.schema ||
    q.fields ||
    q.form ||
    q.questions ||
    q.secret ||
    q.requiresApproval ||
    q.permission ||
    q.researching ||
    q.answer ||
    q.closed ||
    q.dispatch ||
    !Array.isArray(q.options) ||
    !displayable(q.title) ||
    (q.detail && !displayable(q.detail))
  )
    return w;
  const question = {
    id: q.id,
    revision: q.revision ?? 1,
    nativeChoice: true,
    title: q.title,
    detail: q.detail,
    allowText: q.allowText === true,
    options: q.options.map((o) => ({
      id: o?.id,
      title: o?.label,
      description: o?.description,
    })),
  };
  if (!canDecide(question)) return w;
  return {
    ...w,
    phase: "reply",
    status: "waiting",
    request: null,
    question,
    fromRequest: true,
  };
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
    q.options.length >= 2 &&
    q.options.length <= 4 &&
    q.options.every(
      (o) =>
        typeof o?.id === "string" &&
        !!o.id &&
        displayable(o.title) &&
        (q.nativeChoice
          ? !o.description || displayable(o.description)
          : list(o.pros) &&
            list(o.cons) &&
            typeof o.instruction === "string" &&
            !!o.instruction.trim()),
    ) &&
    new Set(q.options.map((o) => o.id)).size === q.options.length &&
    new Set(q.options.map((o) => o.title)).size === q.options.length
  );
}

function localOnly(w) {
  return !!(
    w.requiresApproval ||
    w.uncertain ||
    (w.status === "waiting" && w.phase && w.phase !== "reply")
  );
}
function displayableId(id) {
  return (
    identifier(id) &&
    id.length <= 40 &&
    !/secret|token|password|^sk[-_]|^gh[pousr]_/i.test(id)
  );
}
function render(work, mode, keys = {}) {
  if (mode !== "cards" || localOnly(work) || !displayableId(work.id)) return;
  const title = "工作 " + work.id + " · " + statuses[work.status];
  const q = work.question;
  if (work.status === "waiting") {
    if (!canDecide(q)) return;
    const elements = [line(q.title)];
    if (q.nativeChoice && q.detail) elements.push(line(q.detail));
    q.options.forEach((o, i) => {
      const label = "ABCD"[i];
      elements.push(
        line(label + " · " + o.title),
        ...(q.nativeChoice
          ? o.description
            ? [line(o.description)]
            : []
          : [
              line("优点　" + o.pros.join("；")),
              line("缺点　" + o.cons.join("；")),
            ]),
        button("选择 " + label, (keys[i] = opaque())),
      );
    });
    if (q.allowText !== false)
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
    !!w.fromRequest,
    localOnly(w),
  ]);
}
// Match the core's decision key. Never persist the answer, the option IDs or
// the raw question in a mobile receipt. A claim alone is not a decision.
const decisionKey = (q) => hash([q.id, q.revision]);
function answerSource(row, w) {
  if (!row.decision) return;
  const native = w?.requestReceipts?.find(
    (r) =>
      r.kind === "question" &&
      !r.cancelled &&
      r.generation != null &&
      hash([r.id, r.revision ?? 1, r.generation]) === row.decision,
  );
  if (native && ["desktop", "feishu"].includes(native.channel))
    return native.channel === "desktop" ? "已在桌面答复" : "已在飞书答复";
  if (!Array.isArray(w?.decisions)) return;
  const decision = w.decisions.find(
    (d) => d && decisionKey(d) === row.decision,
  );
  if (!decision || !["desktop", "feishu"].includes(decision.channel)) return;
  const source =
    decision.channel === "desktop" ? "已在桌面答复" : "已在飞书答复";
  // Only label the frozen option actually displayed on this message. Free-text
  // replies (including one equal to a title) are never echoed or inferred.
  const i = decision.choiceIndex;
  if (
    Number.isInteger(i) &&
    i >= 0 &&
    i < 4 &&
    row.optionsHash &&
    Array.isArray(decision.options) &&
    row.optionsHash === hash(decision.options) &&
    decision.options[i]?.title === decision.answer &&
    displayable(decision.answer)
  )
    return source + "，已选 " + "ABCD"[i];
  return source;
}
function outboundDenied(w) {
  return w?.allowFeishu === false || w?.allowOutbound === false;
}
function eligible(w) {
  return (
    w &&
    typeof w.id === "string" &&
    !!w.id &&
    Number.isSafeInteger(w.generation) &&
    Object.hasOwn(statuses, w.status) &&
    !w.archived &&
    // A completed native turn, a tool grant and an unknown dispatch are
    // local states. Retire any old buttons without sending a new question.
    (!w.native ||
      (!w.request &&
        !w.uncertain &&
        (w.status !== "waiting" ||
          (w.phase === "reply" && !w.question?.researching)))) &&
    !outboundDenied(w)
  );
}
// Commands are whole messages, never snippets found inside ordinary chat.
// Consume exactly the command separator and preserve the owner's draft verbatim.
function parseCommand(text) {
  const progress =
    /^(?:查?进度|\/progress)(?:[ \t]+([a-zA-Z0-9_-]{1,40}))?$/u.exec(
      text.trim(),
    );
  if (progress) return { kind: "progress", id: progress[1] };
  const goal = /^(?:新目标|\/goal)[ \t:：\n]([\s\S]+)$/u.exec(text);
  if (
    goal &&
    goal[1].trim() &&
    goal[1].length <= 8000 &&
    !goal[1].includes("\0")
  )
    return { kind: "draft", text: goal[1] };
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
    const token =
      url.pathname === "/open-apis/auth/v3/tenant_access_token/internal";
    if (!discovery && session.creation)
      session.creation.enteredTransport = true;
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
    // The SDK first POSTs for a token, then issues the message request.
    // Beyond this boundary an interrupted create has an unknown outcome.
    if (!discovery && !token && session.creation)
      session.creation.attempted = true;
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
    // An unpaired user needs an immediate actionable failure. Once bound,
    // restore subsequent disconnects through the SDK's reconnect loop.
    autoReconnect: Boolean(session.owner),
    handshakeTimeoutMs: 15_000,
    wsConfig: { pingTimeout: 15 },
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
 * Install once, after the core draft/reply/control endpoints. Invoke ctx.onWork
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
      resumePending: canResume(),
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
      const since = Date.now();
      const sealed = ctx.safeStorage
        .encryptString(
          JSON.stringify({ appId, secret, owner, scope, mode, since }),
        )
        .toString("base64");
      const row = await ctx.save(CONFIG, { sealed }, s.rev);
      if (!live(s)) return;
      Object.assign(s, { rev: row.rev, scope, mode, since, stage: "verified" });
      clearTimeout(s.timer);
      s.expiresAt = s.candidate = s.probe = undefined;
      report(s, "");
    });
    writes = job.catch(() => {});
    return job;
  }

  const keyFor = (id) => CARD + hash(id);
  const latest = (id) =>
    mobileWork(
      db.get("work:" + id) ?? db.all("work:").find((w) => w.id === id),
    );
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

  // Retirement only removes controls from an existing message. Recheck
  // outbound policy even when token acquisition races a local revocation.
  function outcome(s, row) {
    const w = latest(row.id);
    if (!enabled(s) || outboundDenied(w) || (w && w.id !== row.id)) return;
    if (s.mode === "cards" && row.shared && w && !w.archived) {
      const source = answerSource(row, w);
      // A local acceptance step can overtake reconciliation while offline.
      // Retire the previously shared question without disclosing the next step.
      if (localOnly(w)) {
        if (
          source &&
          w.phase === "accept" &&
          !w.requiresApproval &&
          !w.uncertain
        )
          return source + "。此问题已结束，后续请回工作台查看。";
        return "此卡片已失效，请在工作台查看。";
      }
      if (w.status === "stopped" || w.status === "failed") {
        const state = w.status === "stopped" ? "工作已停止" : "工作未达标";
        return (source ? source + "。" : "") + state + "。请在工作台查看。";
      }
      if (eligible(w)) {
        const result =
          source ??
          (row.state === "claimed" && row.stamp === version(w)
            ? "请求已收到，请在工作台核对最终结果"
            : "此版本已结束");
        const label =
          displayableId(row.id) && !row.id.includes(s.secret)
            ? "工作 " + row.id + " · "
            : "";
        return (
          label +
          result +
          "。更新时" +
          statuses[w.status] +
          "，详情请回工作台查看。"
        );
      }
    }
    return "此卡片已失效，请在工作台查看。";
  }
  async function retire(s, row) {
    const text = outcome(s, row);
    s.checkWork = () => !!text && outcome(s, row) === text;
    try {
      if (!s.checkWork()) throw Error();
      await patch(s, row.message, closed(text));
    } finally {
      s.checkWork = undefined;
    }
  }

  // A create without a definite receipt remains uncertain. Reconnect may
  // retry a read-only PATCH but never repeats an ambiguous message creation.
  async function reconcile(s, id) {
    if (!enabled(s)) return;
    const key = keyFor(id);
    let row = readCard(s, key);
    const w = latest(id);
    // A work item can leave the workflow while the socket is offline. Drop
    // its callback authority immediately, even if the remote PATCH must wait.
    if (!eligible(w) || w.id !== id) {
      if (row?.state === "pending") {
        await writeCard(s, key, { id, rev: row.rev, state: "blocked" });
        return;
      }
      if (!row?.message || row.state === "closed" || row.state === "blocked")
        return;
      s.messages.delete(row.message);
      s.invalidated.delete(row.message);
      if (outboundDenied(w) || (w && w.id !== id)) {
        await writeCard(s, key, {
          ...row,
          state: "blocked",
          keys: {},
          shared: false,
        });
        return;
      }
      if (row.state !== "retiring")
        row = await writeCard(s, key, {
          ...row,
          state: "retiring",
          keys: {},
          shared:
            row.shared &&
            !w?.archived &&
            ["stopped", "failed"].includes(w?.status),
        });
      if (!online(s) || !enabled(s)) return;
      await retire(s, row);
      if (enabled(s) && readCard(s, key)?.rev === row.rev)
        await writeCard(s, key, {
          ...row,
          state: "closed",
          keys: {},
          shared: false,
        });
      return;
    }
    const stamp = version(w);
    if (
      row?.message &&
      row.state === "sent" &&
      (row.stamp !== stamp || s.invalidated.has(row.message))
    ) {
      s.messages.delete(row.message);
      row = await writeCard(s, key, { ...row, state: "retiring", keys: {} });
      s.invalidated.delete(row.message);
    }
    if (!online(s)) {
      if (!row) await writeCard(s, key, { id, state: "pending" });
      return;
    }
    // A reconnect may race a live core transaction. Its claim is not yet
    // an outcome. The submitter schedules reconciliation again on settlement.
    if (
      row?.state === "claimed" &&
      row.stamp === stamp &&
      s.claims.has(row.message)
    )
      return;
    if (row?.message && ["claimed", "retiring"].includes(row.state)) {
      try {
        await retire(s, row);
      } catch {
        report(s, "旧卡片更新失败，旧按钮已失效。重新连接后将重试更新。");
        // A stale card must not block a newer decision.
        if (row.stamp === stamp || !enabled(s)) return;
        const retryKey = RETRY + hash([s.scope, row.message]);
        if (!db.get(retryKey))
          await ctx.save(
            retryKey,
            {
              scope: s.scope,
              id,
              message: row.message,
              shared: row.shared,
              decision: row.decision,
              optionsHash: row.optionsHash,
            },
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
    const shared = !!content && !JSON.stringify(content).includes(s.secret);
    if (!shared) {
      content = notice(w.status === "done");
      for (const name of Object.keys(keys)) delete keys[name];
    }
    const uuid = randomUUID();
    row = await writeCard(s, key, {
      id,
      stamp,
      uuid,
      state: "sending",
      keys,
      shared,
      ...(shared && w.status === "waiting"
        ? {
            decision: w.fromRequest
              ? hash([w.question.id, w.question.revision, w.generation])
              : decisionKey(w.question),
            optionsHash: hash(w.question.options),
          }
        : {}),
    });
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
    // Feishu can deliver a button event before the corresponding POST has
    // returned its message ID. Wait only for this card's opaque controls.
    const creation = {
      enteredTransport: false,
      attempted: false,
      controls: new Set(Object.values(keys)),
      receipt: Promise.withResolvers(),
    };
    s.creation = creation;
    try {
      const message = await send(s, content, uuid);
      creation.attempted = true;
      if (enabled(s)) {
        await writeCard(s, key, { ...row, message, state: "sent" });
        s.messages.set(message, id);
      }
    } catch (error) {
      if (
        creation.enteredTransport &&
        !creation.attempted &&
        enabled(s) &&
        readCard(s, key)?.rev === row.rev
      )
        await writeCard(s, key, { id, rev: row.rev, state: "pending" });
      throw error;
    } finally {
      s.creation = s.checkWork = undefined;
      creation.receipt.resolve();
    }
  }
  function queue(s, task) {
    if (!enabled(s)) return;
    s.outbound = s.outbound.then(task).catch(() => {
      report(s, "提醒或回执未能确认，工作台仍可操作。请检查飞书连接和权限。");
    });
    return s.outbound;
  }
  const enqueue = (s, id) => queue(s, () => reconcile(s, id));
  ctx.onWork = (work) => {
    const s = current;
    if (typeof work?.id !== "string" || !enabled(s)) return;
    // Observe the committed version now, even if a slow outbound queue would
    // otherwise see only the final state of a change followed by a rollback.
    const row = readCard(s, keyFor(work.id));
    // The host can notify late after learning has settled. Only the journal
    // can tell whether this notification is already superseded.
    const now = latest(work.id);
    if (
      row?.state === "sent" &&
      (!eligible(now) || version(now) !== row.stamp)
    ) {
      s.messages.delete(row.message);
      s.invalidated.add(row.message);
    }
    return enqueue(s, work.id);
  };

  const canCommand = (s) => enabled(s) && online(s) && s.mode === "cards";
  // The current grant's successful, non-generic cards are the entire query
  // surface. Never search arbitrary work text, projects, or other histories.
  function progressLine(s, id) {
    const row = readCard(s, keyFor(id));
    if (
      !row?.message ||
      row.id !== id ||
      !["sent", "closed", "claimed"].includes(row.state)
    )
      return;
    // Older receipts did not record "shared". A button proves the work ID
    // was displayed. An unidentifiable notice never establishes this grant.
    if (!(row.shared ?? Object.keys(row.keys ?? {}).length > 0)) return;
    const w = latest(id);
    if (
      !eligible(w) ||
      w.id !== id ||
      localOnly(w) ||
      !displayableId(id) ||
      id.includes(s.secret)
    )
      return;
    return "工作 " + id + " · " + statuses[w.status];
  }

  function respond(s, command, uuid) {
    return queue(s, async () => {
      if (!canCommand(s)) return;
      const entries = [];
      if (command.kind === "progress") {
        const rows = command.id
          ? [{ id: command.id }]
          : db.all(CARD).filter((r) => r.scope === s.scope);
        for (const { id } of rows) {
          const text = progressLine(s, id);
          if (text) entries.push({ id, text });
          if (entries.length === 5) break;
        }
      }
      const content =
        command.kind === "draft"
          ? closed("已保存为无项目草稿，尚未开始。请在工作台核对并确认。")
          : entries.length
            ? card("PAtrick · 工作进度", ...entries.map((e) => line(e.text)))
            : closed("暂无可显示的进度，请在工作台核对。");
      // Token refresh can yield to a permission or work change.
      s.checkWork = () =>
        canCommand(s) && entries.every((e) => progressLine(s, e.id) === e.text);
      try {
        await send(s, content, uuid);
      } finally {
        s.checkWork = undefined;
      }
    });
  }

  async function ownerCommand(s, event, text) {
    const started = Date.now();
    const m = event.message;
    const created = Number(m.create_time);
    if (
      !canCommand(s) ||
      event.tenant_key !== s.owner.tenant ||
      m.chat_id !== s.owner.chat ||
      event.sender.sender_id.open_id !== s.owner.open ||
      !Number.isSafeInteger(created) ||
      created < s.since ||
      m.mentions?.length ||
      m.parent_id ||
      m.root_id ||
      m.thread_id
    )
      return;
    const command = parseCommand(text);
    if (!command) return;
    const identity = [s.appId, s.owner.tenant, s.owner.open, s.owner.chat];
    const key = COMMAND + hash([...identity, m.message_id]);
    if (db.get(key)) return;
    // CAS by immutable message ID, journal operation by event ID. A fresh UUID
    // distinguishes concurrent claimants even on idempotent journal replay.
    // No command text is copied into the receipt. Never replay uncertain work.
    const uuid = randomUUID();
    try {
      await ctx.save(
        key,
        { uuid },
        0,
        "feishu:dm:" + hash([...identity, event.event_id]),
      );
    } catch {
      if (!db.get(key)) report(s, "未能记录飞书指令，请在工作台核对。");
      return;
    }
    if (!canCommand(s) || db.get(key)?.uuid !== uuid) return;
    if (command.kind === "draft") {
      try {
        const result = await ctx.api.draft({
          id: uuid,
          text: command.text,
          projectId: null,
        });
        if (result?.ok === false) throw Error();
      } catch {
        report(s, "未能确认草稿保存结果，请在工作台核对。");
        return;
      }
    }
    // Do not hold the delivery acknowledgement behind a slow reconnect queue.
    // Only the receipt type and an optional work ID leave this handler.
    return boundedAck(
      respond(s, { kind: command.kind, id: command.id }, uuid),
      undefined,
      started,
    );
  }

  function message(s, event) {
    if (!online(s) || (s.stage !== "pairing" && !canCommand(s))) return;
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
      m.content.length > (s.stage === "pairing" ? 512 : 50_000)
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
    if (typeof text !== "string") return;
    if (s.stage === "verified") return ownerCommand(s, event, text);
    if (Date.now() >= s.expiresAt || text.trim() !== s.code) return;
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
    // The SDK also accepts older surfaces with both IDs at the root.
    // Never mix the two shapes or accept conflicting identifiers.
    const context = e.context ?? e;
    return (
      online(s) &&
      s.owner &&
      e.app_id === s.appId &&
      identifier(e.event_id) &&
      e.tenant_key === s.owner.tenant &&
      e.operator?.open_id === s.owner.open &&
      (e.operator.tenant_key === undefined ||
        e.operator.tenant_key === s.owner.tenant) &&
      context.open_chat_id === s.owner.chat &&
      identifier(context.open_message_id) &&
      (e.open_chat_id === undefined ||
        e.open_chat_id === context.open_chat_id) &&
      (e.open_message_id === undefined ||
        e.open_message_id === context.open_message_id) &&
      e.action?.tag === "button" &&
      identifier(e.action.value?.key)
    );
  }
  async function action(s, event) {
    if (!match(s, event)) return stale();
    const token = event.action.value.key;
    const message = (event.context ?? event).open_message_id;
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
    const sending = s.creation;
    if (!s.messages.has(message) && sending?.controls.has(token)) {
      await sending.receipt.promise;
      if (!match(s, event) || !enabled(s) || s.mode !== "cards") return stale();
    }
    const workId = s.messages.get(message);
    if (!workId) return stale();
    const key = keyFor(workId);
    const row = readCard(s, key);
    const w = latest(workId);
    if (
      row?.message !== message ||
      row.state !== "sent" ||
      !Object.values(row.keys ?? {}).includes(token)
    )
      return stale();
    if (
      !eligible(w) ||
      localOnly(w) ||
      w.id !== workId ||
      version(w) !== row.stamp
    ) {
      // Some host transitions do not notify onWork. A verified old button
      // can request reconciliation, never a command.
      s.messages.delete(message);
      s.invalidated.add(message);
      enqueue(s, workId);
      return stale();
    }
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
        const index = q.options.findIndex((_, i) => row.keys[i] === token);
        if (index === -1) return stale();
        args.optionId = q.options[index].id;
      }
      submit = () =>
        w.fromRequest
          ? ctx.api.chat({
              action: "answer",
              id,
              generation,
              expectedRev: w.rev,
              requestId: q.id,
              revision: q.revision,
              channel: "feishu",
              ...("text" in args
                ? { text: args.text }
                : { optionId: args.optionId }),
            })
          : ctx.api.reply(args);
    } else if (
      token === row.keys.control &&
      ["active", "paused"].includes(w.status)
    ) {
      submit = () =>
        ctx.api.control({
          id,
          action: w.status === "active" ? "pause" : "resume",
          ...(w.native ? { generation, rev: w.rev } : {}),
        });
    } else return stale();

    // Journal CAS claims this card and event. The core alone arbitrates the
    // cross-channel first answer. Identical concurrent operations can both
    // get the same successful journal receipt, so allow one claimant per card.
    if (s.claims.has(message)) return stale();
    s.claims.add(message);
    try {
      await writeCard(
        s,
        key,
        { ...row, state: "claimed", keys: {} },
        "feishu:" + hash([s.scope, event.event_id]),
      );
    } catch {
      s.claims.delete(message);
      return stale();
    }
    function conflict() {
      const now = latest(id);
      if (!canCommand(s) || !eligible(now) || now.id !== id || localOnly(now))
        return;
      const source = answerSource(row, now);
      if (source) return toast(source + "，此卡片已失效。", "warning");
    }
    try {
      const now = latest(id);
      if (
        !enabled(s) ||
        !online(s) ||
        !eligible(now) ||
        version(now) !== row.stamp
      )
        return conflict() ?? stale();
      const result = await submit();
      if (result?.ok === false) return conflict() ?? stale();
      return toast("已提交，请在工作台查看处理结果。", "success");
    } catch {
      return (
        conflict() ?? toast("未能确认处理结果，请回工作台核对。", "warning")
      );
    } finally {
      s.claims.delete(message);
      enqueue(s, id);
    }
  }

  async function boundedAck(operation, fallback, started = Date.now()) {
    let timer;
    try {
      return await Promise.race([
        operation,
        new Promise((resolve) => {
          timer = setTimeout(
            () => resolve(fallback),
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
      invalidated: new Set(),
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
      s.messages.clear();
      for (const row of db.all(CARD)) {
        if (row.scope !== s.scope || !row.id || row.state === "blocked")
          continue;
        const w = latest(row.id);
        if (
          row.state === "sent" &&
          !s.invalidated.has(row.message) &&
          eligible(w) &&
          row.stamp === version(w)
        )
          s.messages.set(row.message, row.id);
        enqueue(s, row.id);
      }
      for (const retry of db.all(RETRY)) {
        if (retry.scope !== s.scope || !retry.message) continue;
        s.outbound = s.outbound
          .then(async () => {
            if (!enabled(s) || !online(s) || outboundDenied(latest(retry.id)))
              return;
            const key = RETRY + hash([s.scope, retry.message]);
            if (db.get(key)?.rev !== retry.rev) return;
            await retire(s, retry);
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
        // Include the durable claim in the acknowledgement deadline. The
        // provisional toast only confirms receipt, never a winning decision.
        action: (e) =>
          boundedAck(
            action(s, e).catch(() => stale()),
            toast("已收到请求，正在核对工作状态。"),
          ),
      },
      () => live(s),
    ).catch(failed);
    changed();
  }

  function restore() {
    if (!available() || !config()?.sealed) throw Error();
    const {
      appId,
      secret,
      owner,
      scope,
      mode,
      since = Date.now(),
    } = JSON.parse(
      ctx.safeStorage.decryptString(Buffer.from(config().sealed, "base64")),
    );
    if (
      !validApp(appId) ||
      !validSecret(secret) ||
      !validOwner(owner) ||
      !identifier(scope) ||
      !Number.isSafeInteger(since) ||
      !modes.includes(mode)
    )
      throw Error();
    start({ appId, secret, owner, scope, mode, since });
  }
  // The Electron host unlocks its credential store after runtime installation.
  // Both an explicit host hook and the settings pane may signal this transition.
  function canResume() {
    return (
      !stopped &&
      !changing &&
      !current &&
      !problem &&
      !!config()?.sealed &&
      available()
    );
  }
  function resume() {
    if (!canResume()) return;
    try {
      restore();
    } catch {
      problem = "无法解密原绑定，请检查系统凭据库或撤销后重新配对。";
    }
  }
  ctx.api.mobile = async (data = {}) => {
    if (stopped) throw Error("飞书连接已关闭");
    const s = current;
    if (data.action === "resume") resume();
    if (data.action === "status" || data.action === "resume") return view();
    if (data.action === "revoke") {
      changing = true;
      stop();
      problem = "";
      changed();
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
  resume();
}
