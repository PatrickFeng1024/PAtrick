import { useEffect, useInsertionEffect, useState } from "react";
import { Check, Copy, Radio, ShieldCheck } from "lucide-react";

// The host CSP allows self-hosted styles only. A constructed sheet keeps
// this pane self-contained without inline style attributes or a CSP change.
const css = `
.patrick-feishu {
  --lime:#d7fa76; --sub:#b3bac1; --edge:#34393f;
  box-sizing:border-box; width:100%; max-width:720px; min-width:0;
  padding:clamp(16px,4vw,32px); color:#f7f8fa; background:#121416;
  font:14px/1.65 system-ui,sans-serif; color-scheme:dark;
  overflow-wrap:anywhere; -webkit-app-region:no-drag;
}
.patrick-feishu * { box-sizing:border-box; }
.patrick-feishu :is(h2,h3,p,fieldset) { margin:0; padding:0; border:none; }
.patrick-feishu h2 { font-size:20px; font-weight:600; }
.patrick-feishu h3,.patrick-feishu legend { font-size:15px; font-weight:600; padding:0; margin:0 0 6px; }
.patrick-feishu :is(p,small,details) { color:var(--sub); font-size:13px; }
.patrick-feishu .fs-row { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
.patrick-feishu .fs-between { justify-content:space-between; }
.patrick-feishu .fs-status { color:var(--sub); font-size:13px; gap:6px; }
.patrick-feishu .fs-ok { color:var(--lime); }
.patrick-feishu .fs-box { background:#1b1e21; border:1px solid var(--edge); border-radius:14px; padding:18px; margin:18px 0; }
.patrick-feishu .fs-gap { display:grid; gap:14px; min-width:0; }
.patrick-feishu .fs-fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr)); gap:12px; }
.patrick-feishu .fs-fields label { display:grid; gap:6px; min-width:0; }
.patrick-feishu .fs-fields input { color:inherit; background:#121416; border-radius:8px; border:1px solid #485058; padding:9px 11px; width:100%; min-width:0; font:inherit; }
.patrick-feishu button { border:1px solid #495057; background:transparent; color:inherit; font:inherit; font-weight:500; line-height:1.4; height:auto; padding:9px 14px; border-radius:9px; cursor:pointer; display:inline-flex; align-items:center; gap:7px; }
.patrick-feishu .fs-primary { background:var(--lime); border-color:var(--lime); color:#15190b; font-weight:600; }
.patrick-feishu button:not(:disabled):hover { border-color:var(--lime); }
.patrick-feishu :is(button,input):disabled { cursor:default; opacity:.55; }
.patrick-feishu :focus-visible { outline:2px solid var(--lime); outline-offset:3px; }
.patrick-feishu .fs-danger,.patrick-feishu [role=alert] { color:#ffb3a9; }
.patrick-feishu [role=alert] { margin-top:12px; }
.patrick-feishu code { color:var(--lime); font:600 16px/1.5 ui-monospace,monospace; user-select:all; }
.patrick-feishu .fs-choice { display:flex; align-items:flex-start; gap:10px; padding:12px 0; cursor:pointer; }
.patrick-feishu .fs-choice+.fs-choice { border-top:1px solid var(--edge); }
.patrick-feishu .fs-choice input { width:16px; height:16px; margin:4px 0 0; accent-color:var(--lime); }
.patrick-feishu small { display:block; }
.patrick-feishu details { margin:14px 0; }
.patrick-feishu summary { cursor:pointer; color:#e4e7e9; }
.patrick-feishu ol { margin:8px 0 0; padding-left:20px; }
.patrick-feishu .fs-note { display:flex; gap:8px; align-items:flex-start; margin-top:16px; }
.patrick-feishu .fs-note svg { flex:none; margin-top:3px; }
`;
const links = {
  online: "长连接在线",
  connecting: "正在连接",
  reconnecting: "正在重连",
  failed: "连接失败",
  offline: "未连接",
};
const choices = [
  ["off", "关闭提醒", "保留本人绑定，工作内容留在本机。"],
  ["notice", "仅提醒", "只发送“有一项工作待处理”，请回工作台操作。"],
  [
    "cards",
    "决定卡与工作进度",
    "允许后续工作发送编号、状态、问题和完整选项利弊。可在单聊选择、按原文答复、暂停或继续工作。无法安全展示时仅提醒。",
  ],
];

function Preferences({ mobile: m, run, busy }) {
  const [mode, setMode] = useState(m.mode);
  return (
    <fieldset className="fs-box" disabled={busy}>
      <legend>提醒范围</legend>
      {choices.map(([value, label, hint]) => (
        <label className="fs-choice" key={value}>
          <input
            type="radio"
            name="patrick-feishu-mode"
            checked={mode === value}
            onChange={() => setMode(value)}
          />
          <span>
            {label}
            {m.mode === value && <span className="fs-ok"> · 当前</span>}
            <small>{hint}</small>
          </span>
        </label>
      ))}
      {mode === "cards" && (
        <details open>
          <summary>本人单聊指令</summary>
          <p>
            发送「进度」查看最多五项已分享工作的编号与状态，或发送「进度
            工作编号」查询一项。
          </p>
          <p>
            发送「新目标
            整理本周计划」只会在本机保存无项目草稿。请在工作台确认后再开始。
          </p>
          <p>请单独发送指令。引用消息和普通聊天不会触发操作。</p>
        </details>
      )}
      <button
        type="button"
        className="fs-primary"
        disabled={mode === m.mode}
        onClick={() => run({ action: "configure", mode, rev: m.rev })}
      >
        保存提醒范围
      </button>
    </fieldset>
  );
}

export default function Feishu({ state, call }) {
  useInsertionEffect(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (x) => x !== sheet,
      );
    };
  }, []);
  const m = state?.mobile ?? {};
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState("");
  async function run(data) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await call("mobile", data);
      setConfirm(false);
    } catch {
      setError("操作未完成，请核对连接和配对状态后再试。");
    } finally {
      setBusy(false);
    }
  }
  // Unlock refreshes the snapshot. Resume only an existing, verified binding.
  useEffect(() => {
    if (!m.resumePending) return;
    void call("mobile", { action: "resume" }).catch(() =>
      setError("操作未完成，请核对连接和配对状态后再试。"),
    );
  }, [m.resumePending, m.rev]);
  const online = m.link === "online";
  const idle = !m.configured && m.stage === "idle";
  const verified = m.stage === "verified";
  const blocked = !m.secure || !!state?.error;
  function connect(event) {
    event.preventDefault();
    const { appId, appSecret } = event.currentTarget.elements;
    const data = {
      action: "connect",
      appId: appId.value.trim(),
      appSecret: appSecret.value.trim(),
    };
    appSecret.value = "";
    run(data);
  }
  return (
    <section className="patrick-feishu" aria-label="飞书配置">
      <div className="fs-row fs-between">
        <h2>飞书配置</h2>
        <span
          className={"fs-row fs-status" + (online ? " fs-ok" : "")}
          role="status"
        >
          <Radio size={15} />
          {links[m.link] ?? "读取中"}
        </span>
      </div>
      <p>只连接本人单聊。收起窗口后仍可使用，退出 PAtrick 后断开。</p>
      {!m.secure && state?.mobile && (
        <p role="alert">系统凭据库不可用，请先解锁安全存储。飞书已停用。</p>
      )}
      {(m.issue || error) && <p role="alert">{m.issue || error}</p>}
      {idle && (
        <form onSubmit={connect} className="fs-box fs-gap" autoComplete="off">
          <div>
            <h3>连接自建应用</h3>
            <details>
              <summary>飞书开发者后台配置说明</summary>
              <ol>
                <li>
                  创建企业自建应用，启用机器人，授予接收用户单聊消息、发送和更新机器人消息的权限。
                </li>
                <li>
                  在这里连接后，回到「事件与回调」，为事件和回调选择长连接。
                </li>
                <li>
                  订阅 im.message.receive_v1 和
                  card.action.trigger，发布应用并确认本人可以使用机器人。
                </li>
              </ol>
            </details>
          </div>
          <div className="fs-fields">
            <label>
              App ID
              <input
                name="appId"
                required
                pattern="cli_[0-9a-fA-F]{16}"
                placeholder="cli_…"
                spellCheck={false}
                disabled={blocked || busy}
              />
            </label>
            <label>
              App Secret
              <input
                name="appSecret"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={256}
                placeholder="输入应用密钥"
                disabled={blocked || busy}
              />
            </label>
          </div>
          <div>
            <button className="fs-primary" disabled={blocked || busy}>
              连接飞书
            </button>
          </div>
        </form>
      )}
      {m.stage === "pairing" && (
        <div className="fs-box fs-gap" aria-live="polite">
          <h3>向机器人私聊发送一次性配对码</h3>
          {online && m.code ? (
            <>
              <div className="fs-row">
                <code>{m.code}</code>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(m.code);
                      setCopied(m.code);
                    } catch {
                      setError("请选中配对码手动复制。");
                    }
                  }}
                >
                  {copied === m.code ? <Check size={15} /> : <Copy size={15} />}
                  {copied === m.code ? "已复制" : "复制"}
                </button>
              </div>
              <p>
                仅发送给自己的机器人。请在{" "}
                {new Date(m.expiresAt).toLocaleTimeString()} 前完成确认。
              </p>
            </>
          ) : (
            <p>连接成功后会显示配对码。若连接失败，请取消配对并检查凭据。</p>
          )}
        </div>
      )}
      {m.owner && (
        <div className="fs-box fs-gap" aria-live="polite">
          <div>
            <h3>{verified ? "已验证本人单聊" : "核对收件人"}</h3>
            <p>
              {m.appId} · 租户 {m.owner.tenant} · 用户 {m.owner.open} · 单聊{" "}
              {m.owner.chat}
            </p>
          </div>
          {m.stage === "candidate" && (
            <div>
              <p>确认收件人后发送一张不含工作内容的测试卡。</p>
              <br />
              <button
                type="button"
                className="fs-primary"
                disabled={!online || busy}
                onClick={() => run({ action: "test", candidate: m.candidate })}
              >
                确认收件人并发送测试卡
              </button>
            </div>
          )}
          {m.stage === "testing" && (
            <p>请在飞书测试卡上点击「确认是我」。未收到时可取消并重新配对。</p>
          )}
          {m.stage === "verifying" && (
            <p>正在验证卡片更新，完成前不会启用提醒。</p>
          )}
        </div>
      )}
      {verified && (
        <Preferences key={m.rev} mobile={m} run={run} busy={busy || blocked} />
      )}
      {state?.mobile && !idle && (
        <div className="fs-row">
          {m.configured && !online && (
            <button
              type="button"
              disabled={busy || blocked}
              onClick={() => run({ action: "retry" })}
            >
              重新连接
            </button>
          )}
          {m.configured && !confirm ? (
            <button
              type="button"
              className="fs-danger"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              撤销绑定
            </button>
          ) : (
            <>
              <button
                type="button"
                className="fs-danger"
                disabled={busy}
                onClick={() => run({ action: "revoke" })}
              >
                {m.configured ? "确认撤销并停用旧卡" : "取消配对"}
              </button>
              {confirm && (
                <button type="button" onClick={() => setConfirm(false)}>
                  保留绑定
                </button>
              )}
            </>
          )}
        </div>
      )}
      <p className="fs-note">
        <ShieldCheck size={16} />
        测试通过后，应用密钥由系统凭据库加密。更换身份或恢复备份后，请撤销绑定并重新配对。
      </p>
    </section>
  );
}
