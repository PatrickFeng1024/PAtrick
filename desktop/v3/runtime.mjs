import { installBudget, scanBudget } from "./budget.mjs";
import { openJournal } from "./journal.mjs";
import { installProjects } from "./projects.mjs";
import { installRouting } from "./routing.mjs";
import * as Codex from "./codex.mjs";
import * as Antigravity from "./agy.mjs";
import { installChat } from "./native-chat.mjs";
import { installWorkflow } from "./workflow.mjs";
import { installDelivery } from "./review.mjs";
import { installCognitiveStore } from "./cognitive-store.mjs";
import { installHistoryFollow } from "./history-follow.mjs";
import { installTranscriptScanner } from "./transcript-scanner.mjs";
import { installLearningProviders } from "./learning-providers.mjs";
import { installLearning } from "./learning.mjs";
import { installStandards } from "./standard-bridge.mjs";
import { installTwin } from "./twin.mjs";
import { installFeishu } from "./feishu.mjs";
import {
  assertExclusionConfirmed,
  computeAuditAnchorMac,
  detectLegacyCoexistence,
  detectMirrorDiff,
  exportRuleMirror,
  importLegacyExclusionsReadOnly,
  verifyAuditChain,
} from "./v34-clean-slate.mjs";
import {
  ENABLE_HIGH_RISK_AUTO_REPLY,
  evaluateAutoReply,
} from "./auto-reply-gate.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
export async function runtime(env) {
  let initialScan;
  const db = await openJournal(env.dir, (titles) => {
    const preview = env.onPreview?.(titles);
    initialScan = scanBudget(env.dir);
    return preview;
  });
  const api = {};
  const views = [],
    dispose = [];
  const ctx = {
    ...env,
    legacyCompatibility: true,
    providers: env.providers || { Codex, Antigravity },
    db,
    api,
    views,
    dispose,
    async save(...args) {
      const v = await db.save(...args);
      env.changed();
      return v;
    },
  };
  // Apply new defaults per missing field, including pre-Preview 3 journals.
  // Never rewrite stored preferences or the revision of an in-flight work.
  const settings = () => ({
    rev: 0,
    language: "zh",
    policy: "",
    memory: 2048,
    capacity: 1024,
    onlineResearch: true,
    judgmentMode: "auto",
    agents: [],
    ...db.get("settings"),
  });
  ctx.settings = settings;
  api.snapshot = ({ compact = false } = {}) =>
    Object.assign(
      {
        seq: db.seq,
        error: db.error,
        caps: env.caps,
        dir: env.dir,
        settings: settings(),
      },
      ...views.map((f) => f({ compact })),
    );
  if (db.error) {
    // No recovery writes, provider probes, external delivery or background
    // services. Expose only verified local work and project views.
    installProjects(ctx);
    return {
      readOnly: true,
      api: {
        snapshot: () => ({
          quota: {},
          jobs: [],
          items: [],
          mobile: {
            issue: "资料库只读，飞书已停用。",
            link: "offline",
            secure: false,
            configured: false,
          },
          ...api.snapshot(),
        }),
      },
      async close() {
        await initialScan;
        await db.close();
      },
    };
  }
  const budget = installBudget(ctx, initialScan);
  // V3.4 clean-slate: bypass legacy V3.2/V3.3 cognitive-upgrade migration.
  const appSessionId = randomUUID();
  const bootId = `${hostname()}-${process.pid}`;
  const memTaint = new Map();
  let auditAnchorStatus = "unverified_keychain_locked";
  let v34ConfigCache = null;
  let v34GenerationEpoch = 0;
  let v34KeychainHmacKey = null;
  const essentialV34Ops = new Set([
    "initSchema",
    "startupRecover",
    "setConfig",
    "upsertSession",
    "taintSession",
    "clearSessionTaint",
    "markWindowSending",
    "completeWindow",
    "splitWindow",
    "commitRules",
    "rollbackBatch",
    "confirmRuleAtomic",
    "rejectOrDeferRule",
    "createOnlyOnceApproval",
    "reserveAndAuditAction",
    "recordWithdraw",
    "setPermission",
    "manageGuard",
    "purgeAuditLogs",
  ]);
  const v34Call = async (op, payload = {}) => {
    if (op === "read" || op === "exportAuditLogs") return db.v34(op, payload);
    const dbTargets = ["", "-journal", "-wal", "-shm"].map((s) => join(env.dir, "events.db" + s));
    const estBytes = Math.max(64 * 1024, Buffer.byteLength(JSON.stringify(payload || {})) + 64 * 1024);
    const res = await budget.files(
      dbTargets,
      estBytes,
      () => db.v34(op, payload),
      { essential: essentialV34Ops.has(op) },
    );
    if (op === "setConfig" && res?.row) {
      v34ConfigCache = res.row.value;
      v34GenerationEpoch = Number(res.generationEpoch ?? v34GenerationEpoch);
      env.changed();
    }
    return res;
  };
  await v34Call("initSchema", {});
  const v34Recovery = await v34Call("startupRecover", { bootId, appSessionId });
  v34GenerationEpoch = Number(v34Recovery.generationEpoch || 0);
  v34ConfigCache = await v34Call("read", { what: "config" });
  const v34State = {
    recovery: v34Recovery,
    coexistence: detectLegacyCoexistence({
      legacyDir: env.legacyDir || "",
      projectRoots: db.all("project:").flatMap((p) => p.roots || []),
    }),
  };
  ctx.v34 = {
    call: v34Call,
    getConfig: () => v34ConfigCache,
    getGenerationEpoch: () => v34GenerationEpoch,
    getAuditAnchorStatus: () => auditAnchorStatus,
    assertExclusionConfirmed: () => assertExclusionConfirmed(v34ConfigCache),
    latchTaintSync(source, sessionId, epoch = 1) {
      const k = `${source}:${sessionId}`;
      const next = Math.max(memTaint.get(k) || 0, epoch);
      memTaint.set(k, next);
      void v34Call("taintSession", { source, sessionId, taintEpoch: next }).catch(() => {});
      return next;
    },
    getMemTaintEpoch: (source, sessionId) => memTaint.get(`${source}:${sessionId}`) || 0,
    evaluateAutoReply: async (input) => {
      const dbTaint =
        input.source && input.sessionId
          ? Number(
              await v34Call("read", {
                what: "sessionTaint",
                source: input.source,
                sessionId: input.sessionId,
              }),
            )
          : 0;
      return evaluateAutoReply(
        {
          ...input,
          activationMode: v34ConfigCache?.activation_mode || "confirm_first_use",
          generationEpoch: v34GenerationEpoch,
          bootId,
          appSessionId,
        },
        {
          enableHighRiskAutoReply: ENABLE_HIGH_RISK_AUTO_REPLY,
          getAuditAnchorStatus: () => auditAnchorStatus,
          getGenerationEpoch: () => v34GenerationEpoch,
          getMemTaintEpoch: (s, id) => memTaint.get(`${s}:${id}`) || 0,
          getDbTaintEpoch: () => dbTaint,
          getStandingConfirmation: (q) => v34Call("read", { what: "standingConfirmation", ...q }),
          getGuardState: () => v34Call("read", { what: "guardState" }),
          reserveAndAuditAction: (p) => v34Call("reserveAndAuditAction", p),
        },
      );
    },
    syncRuleMirror: async (rule) => {
      const diff = detectMirrorDiff(env.dir, rule);
      if (diff.state === "needs_export") {
        const exp = await budget.files(
          [join(env.dir, "workspace", "v34-rules", `${String(rule.rule_id).replace(/[^a-zA-Z0-9_-]/g, "_")}.md`)],
          64 * 1024,
          async () => exportRuleMirror(env.dir, rule),
          { essential: true },
        );
        return { state: "exported", mirrorHash: exp.mirrorHash };
      }
      return diff;
    },
  };
  const loadOrCreateKeychainHmacKey = async () => {
    if (v34KeychainHmacKey) return v34KeychainHmacKey;
    const keyDir = join(env.dir, "twin-private");
    const keyPath = join(keyDir, "v34-audit-hmac.key");
    const canEncrypt =
      Boolean(env.caps?.secure) &&
      typeof env.safeStorage?.encryptString === "function" &&
      typeof env.safeStorage?.decryptString === "function";
    if (!canEncrypt) {
      throw new Error("KEYCHAIN_UNAVAILABLE");
    }
    if (existsSync(keyPath)) {
      const sealed = readFileSync(keyPath);
      const hex = env.safeStorage.decryptString(sealed);
      if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error("KEYCHAIN_KEY_INVALID");
      v34KeychainHmacKey = Buffer.from(hex, "hex");
      return v34KeychainHmacKey;
    }
    const created = randomBytes(32);
    const sealed = env.safeStorage.encryptString(created.toString("hex"));
    await budget.files(
      [keyPath],
      Math.max(4096, sealed.length + 256),
      async () => {
        mkdirSync(keyDir, { recursive: true, mode: 0o700 });
        writeFileSync(keyPath, sealed, { flag: "wx", mode: 0o600, flush: true });
      },
      { essential: true },
    );
    v34KeychainHmacKey = created;
    return v34KeychainHmacKey;
  };
  api.v34VerifyAuditAnchor = async () => {
    try {
      const hmacKey = await loadOrCreateKeychainHmacKey();
      const exp = await v34Call("exportAuditLogs", {});
      if (!exp.ok) {
        auditAnchorStatus = "tampered";
        return { ok: false, status: auditAnchorStatus, reason: exp.reason };
      }
      const keychainAnchor = exp.anchor
        ? { seq: exp.anchor.seq, mac: computeAuditAnchorMac(hmacKey, exp.anchor) }
        : null;
      const recheck = verifyAuditChain(exp.rows, {
        anchor: exp.anchor,
        keychainAnchor,
        hmacKey,
      });
      auditAnchorStatus = recheck.ok ? "ok" : "tampered";
      return { ok: recheck.ok, status: auditAnchorStatus, reason: recheck.reason };
    } catch (e) {
      auditAnchorStatus =
        e?.message === "KEYCHAIN_UNAVAILABLE" ? "unverified_keychain_locked" : "tampered";
      return { ok: false, status: auditAnchorStatus, reason: e?.message || "KEYCHAIN_VERIFY_ERROR" };
    }
  };
  api.v34 = async (data = {}) => {
    const action = data?.action;
    if (action === "status") {
      return {
        config: v34ConfigCache,
        guardState: await v34Call("read", { what: "guardState" }),
        auditAnchorStatus,
        highRiskFlagEnabled: ENABLE_HIGH_RISK_AUTO_REPLY,
        coexistence: v34State.coexistence,
        recovery: v34State.recovery,
      };
    }
    if (action === "confirmExclusions") {
      if (data.importLegacy && env.legacyDir) {
        const imp = importLegacyExclusionsReadOnly({ legacyDir: env.legacyDir });
        for (const p of [...imp.importedPaths, ...imp.unresolvedPaths]) {
          await v34Call("manageGuard", { action: "addExclusion", valueNorm: p.path, unresolved: p.unresolved });
        }
        for (const fp of imp.importedFingerprints) {
          await v34Call("manageGuard", { action: "addFingerprint", fpHash: fp.fp_hash, algo: fp.algo, normVer: fp.norm_ver });
        }
        await v34Call("setConfig", { patch: { exclusion_list_confirmed: 1 } });
        return { ok: true, imported: imp };
      }
      await v34Call("setConfig", { patch: { exclusion_list_confirmed: 1 } });
      return { ok: true };
    }
    if (action === "setConfig") return v34Call("setConfig", { patch: data.patch || {} });
    if (action === "setPermission") return v34Call("setPermission", { ...data, appSessionId, bootId });
    if (action === "manageGuard") return v34Call("manageGuard", data);
    if (action === "openLegacyInFinder") {
      if (env.legacyDir && env.openInFinder) env.openInFinder(env.legacyDir);
      return { ok: true };
    }
    if (action === "list") return v34Call("read", { what: data.what || "rules", entryKind: data.entryKind, limit: data.limit });
    if (action === "exportAuditLogs") return v34Call("exportAuditLogs", {});
    if (action === "purgeAuditLogs") {
      const res = await v34Call("purgeAuditLogs", { beforeTsWall: data.beforeTsWall });
      if (v34KeychainHmacKey) await api.v34VerifyAuditAnchor();
      return res;
    }
    if (action === "readSourceQuote") {
      // Permission-gated live read-only quote lookup; never caches raw quotes in DB.
      if (data.ownerAuthorized !== true) throw Error("SOURCE_QUOTE_PERMISSION_REQUIRED");
      const source = data.source === "Antigravity" ? "Antigravity" : "Codex";
      const adapter = ctx.historyAdapters?.[source];
      if (!adapter?.readRange || !data.sourceRef) {
        return { ok: false, reason: "SOURCE_UNAVAILABLE_OR_UNMOUNTED" };
      }
      try {
        const range = await adapter.readRange({
          sourceRef: data.sourceRef,
          start: Number(data.start || 0),
          end: Number(data.end || 0),
        });
        return { ok: true, rows: Array.isArray(range?.rows) ? range.rows : [], cached: false };
      } catch (e) {
        return { ok: false, reason: e?.code || "SOURCE_DELETED_OR_UNMOUNTED" };
      }
    }
    if (action === "rollbackBatch") return v34Call("rollbackBatch", { batchJobId: data.batchJobId });
    if (action === "confirmRuleAtomic") return v34Call("confirmRuleAtomic", { ...data, expectedEpoch: data.expectedEpoch ?? v34GenerationEpoch });
    if (action === "rejectOrDeferRule") return v34Call("rejectOrDeferRule", data);
    if (action === "recordWithdraw") return v34Call("recordWithdraw", data);
    if (action === "clearSessionTaint") {
      memTaint.delete(`${data.source}:${data.sessionId}`);
      return v34Call("clearSessionTaint", data);
    }
    throw Error(`UNKNOWN_V34_ACTION:${action}`);
  };
  api.measure = async () => {
    await budget.refresh();
    return budget.status();
  };
  installProjects(ctx);
  installRouting(ctx);
  installDelivery(ctx);
  await installWorkflow(ctx);
  ctx.reason = async ({ agent, prompt, signal }) => {
    const provider = ctx.providers[agent];
    if (!provider || ctx.busy()) throw Error("等待空闲");
    const status = await provider.probe();
    if (!status.available || status.blocked || ctx.busy())
      throw Error("该端不可用");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const cwd = await mkdtemp(ctx.dir + "/study-");
    try {
      return (
        await provider.run({
          cwd,
          agent,
          model: status.model,
          write: false,
          signal,
          prompt,
        })
      ).text;
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
  const store = await installCognitiveStore(ctx);
  dispose.splice(dispose.indexOf(store.close), 1);
  const bindHistory = installLearningProviders(ctx);
  await installLearning(ctx);
  await installTranscriptScanner(ctx);
  bindHistory();
  await ctx.episodeLearning.connectScanner();
  await installHistoryFollow(ctx);
  await installTwin(ctx);
  views.push(() => ({
    upgrade: { state: "skipped_v34", legacyCompatibility: false },
    v34: {
      config: v34ConfigCache,
      auditAnchorStatus,
      highRiskFlagEnabled: ENABLE_HIGH_RISK_AUTO_REPLY,
      exclusionConfirmed: Number(v34ConfigCache?.exclusion_list_confirmed) === 1,
    },
  }));
  installStandards(ctx);
  await installChat(ctx);
  await installFeishu(ctx);
  dispose.push(store.close);
  api.preferences = async (data) => {
    const old = settings();
    const {
      onlineResearch = old.onlineResearch,
      judgmentMode = old.judgmentMode,
    } = data;
    if (
      !["suggest", "blind", "auto"].includes(judgmentMode) ||
      typeof onlineResearch !== "boolean" ||
      typeof data.policy !== "string" ||
      data.policy.length > 4096 ||
      !["en", "zh"].includes(data.language) ||
      !Array.isArray(data.agents) ||
      data.agents.some((a) => !["Codex", "Antigravity"].includes(a)) ||
      !(
        data.memory >= 128 &&
        data.memory <= 65536 &&
        data.capacity >= 10 &&
        data.capacity <= 102400
      )
    )
      throw Error("检查设置范围");
    const saved = await ctx.save(
      "settings",
      {
        ...old,
        language: data.language,
        policy: data.policy,
        onlineResearch,
        judgmentMode,
        memory: data.memory,
        capacity: data.capacity,
        agents: data.agents,
        onboarded: true,
      },
      data.rev,
    );
    ctx.abortDisabled(saved.agents);
    for (const controller of ctx.active.values()) {
      if (controller.reviewer || controller.searching) controller.abort();
    }
    return saved;
  };
  return {
    api,
    suspendLearning: (reason) => ctx.episodeLearning.suspend(reason),
    onPowerResume: async () => {
      // Never auto-wake after sleep; mark in-flight 'sending' windows unknown and revalidate TTL/rollback.
      ctx.episodeLearning.suspend("sleep_resume_manual");
      await v34Call("startupRecover", { bootId, appSessionId });
      env.changed();
    },
    async close() {
      for (const fn of dispose) await fn();
      await db.close();
    },
  };
}
