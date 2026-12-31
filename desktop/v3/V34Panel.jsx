import { useEffect, useState } from "react";

const PERM_META = [
  { key: "write_file", zh: "写文件", en: "Write files", tier: "low", def: true },
  { key: "move_to_trash", zh: "移到废纸篓", en: "Move to Trash", tier: "low", def: true },
  { key: "delete_permanent", zh: "永久删除文件与清理数据", en: "Permanent delete & data wipe", tier: "high", def: false },
  { key: "exec_command", zh: "执行系统命令与环境变更", en: "Execute system commands", tier: "high", def: false },
  { key: "push_deploy", zh: "代码推送与发布部署", en: "Git push & deploy", tier: "high", def: false },
  { key: "external_send", zh: "对外发送与外部写入", en: "External send & writes", tier: "high", def: false },
  { key: "account_security", zh: "账号 / 密钥与安全设置", en: "Account, secrets & security", tier: "critical", def: false },
  { key: "payment_billing", zh: "支付 / 计费与资源采购", en: "Payment, billing & procurement", tier: "critical", def: false },
];

export function V34ExclusionGate({ state, call }) {
  const en = state?.settings?.language === "en";
  const [status, setStatus] = useState(null);
  const [importLegacy, setImportLegacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [concurrency, setConcurrency] = useState(state?.v34?.config?.concurrency_tier || "economy");
  const [localOnly, setLocalOnly] = useState(Boolean(state?.v34?.config?.local_only_mode));
  const [acked, setAcked] = useState(false);

  useEffect(() => {
    void window.patrick?.v34?.({ action: "status" }).then(setStatus).catch(() => {});
  }, [state?.seq]);

  const confirmed = Number(status?.config?.exclusion_list_confirmed ?? state?.v34?.config?.exclusion_list_confirmed) === 1;
  const coex = status?.coexistence;

  const confirmExclusions = async () => {
    setBusy(true);
    setMsg("");
    try {
      const res = await call("v34", { action: "confirmExclusions", importLegacy });
      setStatus(await window.patrick.v34({ action: "status" }));
      setMsg(
        res?.imported?.fingerprintMismatch
          ? en
            ? "Legacy fingerprint format differs; please re-select sensitive folders."
            : "旧版指纹算法不一致，请重新勾选敏感目录或会话。"
          : en
            ? "Exclusion gate confirmed. Online learning unlocked."
            : "已完成禁学清单确认，可开始全新学习。",
      );
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const updateLearningOptions = async (patch) => {
    setBusy(true);
    try {
      await call("v34", { action: "setConfig", patch });
      setStatus(await window.patrick.v34({ action: "status" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="lr-card" data-testid="v34-learning-panel" style={{ marginBottom: 14, padding: 12, border: "1px solid var(--border, #333)", borderRadius: 8 }}>
      <div className="lr-line" style={{ justifyContent: "space-between", display: "flex", gap: 8, alignItems: "center" }}>
        <strong>{en ? "V3.4 Clean-Slate Learning" : "V3.4 全新起点学习"}</strong>
        <small>{confirmed ? (en ? "Exclusions confirmed" : "禁学清单已确认") : (en ? "Confirm exclusions to unlock online learning" : "请先确认禁学清单以解锁在线学习")}</small>
      </div>
      {coex?.legacyDirExists && (
        <div className="lr-warn" role="status" data-testid="v34-coexistence-banner" style={{ marginTop: 8 }}>
          <p style={{ margin: 0 }}>
            {en
              ? `Detected legacy PAtrick data (${Math.round((coex.legacySizeBytes || 0) / 1024)} KB). V3.4 stays isolated in a sibling directory and never overwrites it.`
              : `检测到旧版 PAtrick 数据目录（约 ${Math.round((coex.legacySizeBytes || 0) / 1024)} KB）。V3.4 使用同级独立目录，绝不覆盖旧文件。`}
          </p>
          {coex.projectRuleFiles?.length > 0 && (
            <small>{en ? `Project rule files: ${coex.projectRuleFiles.length}` : `发现项目既有规则文件 ${coex.projectRuleFiles.length} 个`}</small>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
            <button type="button" onClick={() => void call("v34", { action: "openLegacyInFinder" })}>
              {en ? "Show in Finder" : "在访达中打开"}
            </button>
            <button type="button" onClick={() => setMsg(en ? "Legacy entry disabled locally; old files kept intact." : "已保留旧文件（可随时退出 V3.4 后重开旧版）。")}>
              {en ? "Disable legacy entry (keep files)" : "停用旧版入口（保留旧文件）"}
            </button>
          </div>
        </div>
      )}
      {!confirmed && (
        <div style={{ marginTop: 8 }}>
          <p style={{ margin: "0 0 6px" }}>
            {en
              ? "Legacy exclusions & forgotten records are NOT migrated. Confirm excluded folders/sessions before starting online learning (you may still skip to offline work)."
              : "旧版禁学清单与已忘记记录未迁移，请先确认禁学敏感目录/会话后再解锁在线学习（仍可跳过直接离线开工）。"}
          </p>
          <label style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
            <input type="checkbox" checked={importLegacy} onChange={(e) => setImportLegacy(e.target.checked)} />
            <span>{en ? "Optionally import legacy exclusion paths/fingerprints read-only (zero memory text)" : "可选：仅单向只读导入旧版禁学路径/指纹（零记忆正文）"}</span>
          </label>
          <button type="button" disabled={busy} data-testid="v34-confirm-exclusions" onClick={confirmExclusions}>
            {en ? "Confirm exclusion list" : "确认禁学清单"}
          </button>
        </div>
      )}
      <div style={{ marginTop: 10, fontSize: 12 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <label>
            <input
              type="radio"
              name="v34-tier"
              checked={concurrency === "economy"}
              onChange={() => {
                setConcurrency("economy");
                void updateLearningOptions({ concurrency_tier: "economy" });
              }}
            />{" "}
            {en ? "Economy (c=1)" : "省额度（并发 1）"}
          </label>
          <label>
            <input
              type="radio"
              name="v34-tier"
              checked={concurrency === "fast"}
              onChange={() => {
                setConcurrency("fast");
                void updateLearningOptions({ concurrency_tier: "fast" });
              }}
            />{" "}
            {en ? "Fast (c=3, ~2–3× faster 5h quota usage)" : "快速（并发 3，5h 额度消耗同步加快 2–3×）"}
          </label>
          <label>
            <input
              type="checkbox"
              checked={localOnly}
              onChange={(e) => {
                setLocalOnly(e.target.checked);
                void updateLearningOptions({ local_only_mode: e.target.checked ? 1 : 0 });
              }}
            />{" "}
            {en ? "Local only" : "仅本机整理"}
          </label>
        </div>
        <p style={{ margin: "6px 0", opacity: 0.85 }}>
          {en
            ? "Estimated time at c=3: 50 sessions ~20–50 min, 100 sessions ~40–100 min. Auto-pauses when 5h quota < 20% (manual resume). Undated sessions sort by file mtime (mtime_fallback)."
            : "并发 3 槽估时：50 会话约 20–50 分钟 / 100 会话约 40–100 分钟；5h 额度 < 20% 自动暂停（默认手动续跑）；无时间戳会话按修改时间排序并标 mtime_fallback。"}
        </p>
        <ul style={{ margin: "4px 0", paddingLeft: 18 }} data-testid="v34-consent-notices">
          <li>{en ? "Outbound bytes increase ~50×–73× vs V3.3 (window splitting may increase further)." : "① 外发字节较 V3.3 约增 50×–73×（长会话拆窗可能更高）。"}</li>
          <li>{en ? "Non-PII business text, code & terms are transmitted verbatim." : "② 非隐私业务内容、代码与内部术语仍按原文传输。"}</li>
          <li>{en ? "'Don't remember this' skips only that turn; subsequent turns continue." : "③ “别记这条”仅跳过该条，下一条仍会继续分析。"}</li>
          <li>{en ? "Sent content cannot be recalled from the provider." : "④ 已发内容无法从对方侧追回。"}</li>
        </ul>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={acked} onChange={(e) => setAcked(e.target.checked)} />
          <span>{en ? "I have read all 4 notices" : "我已知悉以上四项告知"}</span>
        </label>
      </div>
      {msg && <p role="status" style={{ margin: "6px 0 0", fontSize: 12 }}>{msg}</p>}
    </section>
  );
}

export function V34GovernancePanel({ state, call }) {
  const en = state?.settings?.language === "en";
  const [status, setStatus] = useState(null);
  const [auditResult, setAuditResult] = useState(null);
  const [fpItems, setFpItems] = useState([]);
  const [phrase, setPhrase] = useState("");
  const [ttlMode, setTtlMode] = useState("session");
  const [notice, setNotice] = useState("");

  const reload = async () => {
    try {
      const [s, fps] = await Promise.all([
        window.patrick.v34({ action: "status" }),
        window.patrick.v34({ action: "list", what: "rules", entryKind: "fp_quarantine" }),
      ]);
      setStatus(s);
      setFpItems(Array.isArray(fps) ? fps : []);
    } catch {
      /* ignore before unlock */
    }
  };

  useEffect(() => {
    void reload();
  }, [state?.seq]);

  const cfg = status?.config || state?.v34?.config || {};
  const perms = status?.guardState?.perms || {};
  const mode = cfg.activation_mode || "confirm_first_use";
  const anyHighOn = PERM_META.some((p) => !p.def && Number(perms[p.key]?.enabled) === 1);

  const switchMode = async (nextMode) => {
    if (nextMode === "auto_apply") {
      const note = en
        ? "Switching B → A: rules previously rejected/deferred/disabled stay blocked from auto-reply."
        : "B → A 切换提示：此前拒绝/暂不确认/停用的规则绝不随切换放行（含高危规则标红警示）。";
      setNotice(note);
    } else {
      setNotice(en ? "Switched A → B: unconfirmed auto-used rules now require confirmation on next hit." : "已切回模式 B：此前仅自动代答、未人工确认的规则下次命中须补弹确认，在途待发答复已拦截。");
    }
    await call("v34", { action: "setConfig", patch: { activation_mode: nextMode } });
    await reload();
  };

  const togglePerm = async (meta, enabled) => {
    if (enabled && meta.tier === "critical" && phrase.trim() !== "CONFIRM") {
      setNotice(en ? "Type CONFIRM before enabling a critical permission." : "开启极高危权限前请先输入 CONFIRM 完成强确认。");
      return;
    }
    if (enabled && meta.tier !== "low" && mode === "auto_apply") {
      setNotice(en ? "Warning: in Mode A, enabled high-risk actions execute without confirmation!" : "警示：当前为模式 A，开启高危权限后将无确认直接代答！");
    }
    await call("v34", {
      action: "setPermission",
      permKey: meta.key,
      enabled,
      ttlMode,
      strongConfirmed: enabled && meta.tier === "critical",
    });
    setPhrase("");
    await reload();
  };

  return (
    <section data-testid="v34-governance-panel" style={{ marginTop: 14, padding: 12, border: "1px solid var(--border, #333)", borderRadius: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <strong>{en ? "V3.4 Activation Mode & 8 Permissions" : "V3.4 生效模式与 8 项自动代答权限"}</strong>
        <button
          type="button"
          data-testid="v34-reset-perms"
          onClick={async () => {
            await call("v34", { action: "setPermission", resetDefaults: true });
            await reload();
          }}
        >
          {en ? "Reset to default 2" : "一键恢复仅默认 2 项"}
        </button>
      </div>
      <div style={{ display: "flex", gap: 12, marginTop: 8, flexWrap: "wrap" }}>
        <label>
          <input type="radio" name="v34-mode" checked={mode === "confirm_first_use"} onChange={() => void switchMode("confirm_first_use")} />{" "}
          {en ? "Mode B: Confirm first use (default)" : "模式 B：首次使用需确认（默认推荐）"}
        </label>
        <label>
          <input type="radio" name="v34-mode" checked={mode === "auto_apply"} onChange={() => void switchMode("auto_apply")} />{" "}
          {en ? "Mode A: Auto-apply active rules" : "模式 A：自动使用生效规则代答"}
        </label>
      </div>
      {anyHighOn && (
        <div role="alert" style={{ color: "#f87171", marginTop: 6, fontSize: 12 }}>
          {en ? "High-risk permission currently enabled." : "警示：当前存在已开启的高危自动代答权限。"}
        </div>
      )}
      {!status?.highRiskFlagEnabled && (
        <small style={{ display: "block", marginTop: 4, opacity: 0.8 }}>
          {en
            ? "Note: High-risk execution remains gated by ENABLE_HIGH_RISK_AUTO_REPLY=false until T40 classifier benchmarks pass."
            : "诚实声明：T40 权限分类器独立准确率/漏判率达标前，6 项高危自动放行由开关默认锁定。"}
        </small>
      )}
      <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
        <label>
          {en ? "TTL:" : "授权有效期："}{" "}
          <select value={ttlMode} onChange={(e) => setTtlMode(e.target.value)}>
            <option value="session">{en ? "This session" : "仅本次会话"}</option>
            <option value="24h">{en ? "24 hours" : "24 小时"}</option>
            <option value="7d">{en ? "7 days" : "7 天"}</option>
            <option value="persistent">{en ? "Persistent" : "长期有效"}</option>
          </select>
        </label>
        <input
          placeholder={en ? "Type CONFIRM for critical perms" : "极高危强确认输入 CONFIRM"}
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
        />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 6, marginTop: 8 }}>
        {PERM_META.map((meta) => {
          const on = Number(perms[meta.key]?.enabled ?? (meta.def ? 1 : 0)) === 1;
          return (
            <label key={meta.key} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
              <input type="checkbox" checked={on} onChange={(e) => void togglePerm(meta, e.target.checked)} />
              <span>
                {en ? meta.en : meta.zh}
                <small style={{ marginLeft: 4, opacity: 0.7 }}>({meta.tier})</small>
              </span>
            </label>
          );
        })}
      </div>
      <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={async () => {
            const res = await window.patrick.v34VerifyAuditAnchor();
            setAuditResult(res);
          }}
        >
          {en ? "Verify audit chain" : "校验防篡改审计链"}
        </button>
        <button
          type="button"
          onClick={async () => {
            const res = await window.patrick.v34({ action: "exportAuditLogs" });
            setAuditResult({ ok: res.ok, rows: res.rows?.length || 0, reason: res.reason });
          }}
        >
          {en ? "Export audit log" : "导出审计日志"}
        </button>
        <button
          type="button"
          onClick={async () => {
            const res = await call("v34", { action: "purgeAuditLogs", beforeTsWall: Date.now() - Number(cfg.audit_retention_days || 90) * 86_400_000 });
            setAuditResult({ ok: res.ok, purged: res.purged });
          }}
        >
          {en ? "Purge expired audit" : "清理过期审计"}
        </button>
      </div>
      {auditResult && <small style={{ display: "block", marginTop: 4 }}>{JSON.stringify(auditResult)}</small>}
      {fpItems.length > 0 && (
        <div style={{ marginTop: 8, fontSize: 12 }}>
          <strong>{en ? `Quarantined residuals (${fpItems.length})` : `敏感残留隔离队列 (${fpItems.length})`}</strong>
          <small style={{ display: "block", opacity: 0.8 }}>
            {en ? "Keys, PEM, JWT, Bearer & ID numbers are hard-blocked from recovery." : "私钥、密钥、JWT、Bearer 与证件号硬禁恢复。"}
          </small>
        </div>
      )}
      {notice && <p role="status" style={{ margin: "6px 0 0", fontSize: 12 }}>{notice}</p>}
    </section>
  );
}

export function V34RecoveryCard({ block, en, onOnlyOnce, onEnablePerm, onCancel }) {
  const [draft, setDraft] = useState(block?.draftText || "");
  if (!block) return null;
  return (
    <div role="alertdialog" data-testid="v34-recovery-card" style={{ padding: 10, border: "1px solid #f59e0b", borderRadius: 8, margin: "8px 0" }}>
      <p style={{ margin: "0 0 6px" }}>
        {en
          ? `Blocked: ${(block.missingPerms || []).map((m) => m.perm).join(", ") || block.reason}`
          : `原子拦截：缺少权限 ${(block.missingPerms || []).map((m) => m.perm).join("、") || block.reason}`}
      </p>
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} style={{ width: "100%" }} />
      <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
        <button type="button" onClick={() => onOnlyOnce?.(draft)}>
          {en ? "Allow once (recommended)" : "仅本次允许（推荐）"}
        </button>
        <button type="button" onClick={() => onEnablePerm?.(block.missingPerms?.[0]?.perm)}>
          {en
            ? "Enable permission (future; Mode B still confirms rule)"
            : "开启该权限（后续生效；在模式 B 下仍须完成规则确认）"}
        </button>
        <button type="button" onClick={onCancel}>
          {en ? "Handle manually" : "亲自处理"}
        </button>
      </div>
    </div>
  );
}
