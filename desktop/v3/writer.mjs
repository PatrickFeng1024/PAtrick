import {
  MessageChannel,
  Worker,
  parentPort,
  workerData,
} from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  readdirSync,
  opendirSync,
  lstatSync,
  constants,
  openSync,
  fstatSync,
  closeSync,
} from "node:fs";
import { isUtf8 } from "node:buffer";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { hash as digestBytes, randomUUID } from "node:crypto";
import {
  GENESIS_HASH,
  V34_DDL,
  V34_DEFAULT_CONFIG,
  V34_PERM_DEFAULTS,
  V34_STATE_DEFAULTS,
  computeAuditEntryHash,
  verifyAuditChain,
} from "./v34-clean-slate.mjs";
const hash = (s) => digestBytes("sha256", s);
const dir = typeof workerData === "string" ? workerData : workerData.dir;
const blobs = join(dir, "objects");
const objectName = /^[a-f0-9]{64}$/;
let db, objectDirectory, openError = "";
function checkDirectory() {
  const st = lstatSync(blobs);
  if (
    !st.isDirectory() ||
    st.dev !== objectDirectory.dev ||
    st.ino !== objectDirectory.ino
  )
    throw Error("无效的资料目录");
}

function reference(payload) {
  const { v, ref } = JSON.parse(payload);
  if (v !== 1 || typeof ref !== "string" || !objectName.test(ref))
    throw Error("记录缺失或版本不兼容");
  return ref;
}

// Check the opened file itself. A link must fail even if its target contains
// the expected bytes. Never decode a title before verifying the raw bytes.
function verified(ref) {
  const path = join(blobs, ref);
  if (!constants.O_NOFOLLOW && lstatSync(path).isSymbolicLink())
    throw Error("内容校验失败");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw Error("内容校验失败");
    const bytes = readFileSync(fd);
    if (hash(bytes) !== ref) throw Error("内容校验失败");
    return bytes;
  } finally {
    closeSync(fd);
  }
}
function decode(r) {
  const bytes = verified(reference(r.payload));
  if (!isUtf8(bytes)) throw Error("内容校验失败");
  return {
    key: r.stream,
    seq: r.seq,
    value: { ...JSON.parse(bytes.toString("utf8")), rev: r.rev },
  };
}

function classifyStorageErr(e) {
  const msg = String(e?.message || e?.errstr || "");
  if (/SQLITE_BUSY|database is locked/i.test(msg)) return "LOCKED_BY_OTHER_INSTANCE";
  if (/SQLITE_FULL|SQLITE_IOERR|disk full/i.test(msg)) return "PAUSED_STORAGE_ERROR";
  return "";
}

// ---- V3.4 helpers inside the sole writer connection ----
function v34GetState(key) {
  return db
    .prepare("SELECT int_value, text_value FROM v34_guard_ledger WHERE entry_kind='state' AND entry_key=?")
    .get(key);
}
function v34SetState(key, { intValue = 0, textValue = null, now = Date.now() }) {
  db.prepare(
    `INSERT INTO v34_guard_ledger(ledger_id,entry_kind,entry_key,int_value,text_value,updated_at)
     VALUES(?,'state',?,?,?,?)
     ON CONFLICT(entry_key) WHERE entry_kind='state'
     DO UPDATE SET int_value=excluded.int_value, text_value=excluded.text_value, updated_at=excluded.updated_at`,
  ).run(`st:${key}`, key, intValue, textValue, now);
}
function v34AppendAudit({
  tsWall = Date.now(),
  eventType,
  ruleId = null,
  ruleVersion = null,
  projectId = null,
  permPoints = [],
  riskTier = "none",
  decision,
  actor = "system",
  redactedSummary = "",
  macTag = null,
}) {
  const tail = db.prepare("SELECT seq, entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1").get();
  const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='v34_audit_logs'").get();
  const nextSeq = Math.max(Number(seqRow?.seq ?? 0), Number(tail?.seq ?? 0)) + 1;
  const prevHash = tail ? tail.entry_hash : GENESIS_HASH;
  const entry = {
    seq: nextSeq,
    ts_wall: tsWall,
    event_type: String(eventType),
    rule_id: ruleId,
    rule_version: ruleVersion,
    project_id: projectId,
    perm_points_json: JSON.stringify(permPoints),
    risk_tier: riskTier,
    decision: String(decision),
    actor,
    redacted_summary: String(redactedSummary).slice(0, 500),
    prev_hash: prevHash,
  };
  const entryHash = computeAuditEntryHash(entry);
  db.prepare(
    `INSERT INTO v34_audit_logs(seq,schema_ver,ts_wall,event_type,rule_id,rule_version,project_id,perm_points_json,risk_tier,decision,actor,redacted_summary,prev_hash,entry_hash,mac_tag)
     VALUES(?,1,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    entry.seq,
    entry.ts_wall,
    entry.event_type,
    entry.rule_id,
    entry.rule_version,
    entry.project_id,
    entry.perm_points_json,
    entry.risk_tier,
    entry.decision,
    entry.actor,
    entry.redacted_summary,
    entry.prev_hash,
    entryHash,
    macTag,
  );
  return { seq: entry.seq, entry_hash: entryHash, prev_hash: entry.prev_hash };
}
function v34SeedDefaults(now = Date.now()) {
  for (const [key, val] of Object.entries(V34_STATE_DEFAULTS)) {
    const existing = v34GetState(key);
    if (!existing) {
      v34SetState(key, {
        intValue: typeof val === "number" ? val : 0,
        textValue: typeof val === "string" ? val : null,
        now,
      });
    }
  }
  for (const [permKey, enabled] of Object.entries(V34_PERM_DEFAULTS)) {
    db.prepare(
      `INSERT OR IGNORE INTO v34_guard_ledger(ledger_id,entry_kind,perm_key,enabled,ttl_mode,meta_json,updated_at)
       VALUES(?,'perm',?,?,'persistent','{}',?)`,
    ).run(`perm:${permKey}`, permKey, enabled, now);
  }
}
function v34RequireRuleEntry(ruleId) {
  const row = db.prepare("SELECT * FROM v34_rules WHERE rule_id=? AND entry_kind='rule'").get(ruleId);
  if (!row) throw Error("V34_RULE_NOT_FOUND");
  return row;
}
function v34ExecTx(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore rollback error */
    }
    const code = classifyStorageErr(e);
    if (code) {
      const err = new Error(`${code}: ${e.message}`);
      err.code = code;
      throw err;
    }
    throw e;
  }
}
function v34GetConfigSnapshot() {
  const row = db
    .prepare("SELECT seq, rev, payload FROM events WHERE owner='local' AND scope='local' AND stream='v34:config' ORDER BY rev DESC LIMIT 1")
    .get();
  if (!row) return { ...V34_DEFAULT_CONFIG, rev: 0 };
  return { ...V34_DEFAULT_CONFIG, ...decode(row).value };
}

function v34Rpc({ op, payload = {} }) {
  const now = Number(payload.nowMs || Date.now());
  if (op === "initSchema") {
    return v34ExecTx(() => {
      db.exec(V34_DDL.replace(/PRAGMA[^;]+;/g, ""));
      v34SeedDefaults(now);
      return { ok: true };
    });
  }
  if (op === "startupRecover") {
    const bootId = String(payload.bootId || "");
    const appSessionId = String(payload.appSessionId || randomUUID());
    return v34ExecTx(() => {
      v34SeedDefaults(now);
      const hwmRow = v34GetState("max_seen_wall_ts");
      const maxSeen = Number(hwmRow?.int_value || 0);
      const clockRollback = maxSeen > 0 && now + 60_000 < maxSeen;
      if (now > maxSeen) v34SetState("max_seen_wall_ts", { intValue: now, now });
      // Reset session-scoped permissions, plus 24h permissions on boot_id change or rollback/expiry.
      const perms = db.prepare("SELECT * FROM v34_guard_ledger WHERE entry_kind='perm'").all();
      for (const p of perms) {
        if (Number(p.enabled) !== 1) continue;
        const expireSession = p.ttl_mode === "session" && p.granted_app_session_id !== appSessionId;
        const expire24h = p.ttl_mode === "24h" && (p.boot_id !== bootId || (p.expires_at_wall && now > p.expires_at_wall));
        const expire7d = p.ttl_mode === "7d" && p.expires_at_wall && now > p.expires_at_wall;
        if (clockRollback || expireSession || expire24h || expire7d) {
          db.prepare("UPDATE v34_guard_ledger SET enabled=0, updated_at=? WHERE ledger_id=?").run(now, p.ledger_id);
        }
      }
      // Any window left 'sending' before a crash/sleep becomes 'delivery_unknown' (never auto-resends).
      const unknownRows = db
        .prepare("UPDATE v34_learning_jobs SET delivery_state='delivery_unknown', updated_at=? WHERE row_kind='window' AND delivery_state='sending'")
        .run(now);
      // Verify SHA-256 chain offline (no Keychain access).
      const anchorRaw = v34GetState("audit_anchor")?.text_value || "";
      const anchor = anchorRaw ? JSON.parse(anchorRaw) : null;
      const auditRows = db.prepare("SELECT * FROM v34_audit_logs ORDER BY seq ASC").all();
      const chain = verifyAuditChain(auditRows, { anchor, keychainAnchor: payload.keychainAnchor || null, hmacKey: payload.hmacKey || null });
      return {
        ok: true,
        clockRollback,
        recoveredUnknownWindows: unknownRows.changes,
        auditChainOk: chain.ok,
        auditChainReason: chain.reason,
        auditTail: chain.head,
        auditAnchor: anchor,
        generationEpoch: Number(v34GetState("generation_epoch")?.int_value || 0),
        autoReplyPaused: Number(v34GetState("auto_reply_paused")?.int_value || 0),
        consecutiveWithdraws: Number(v34GetState("consecutive_withdraws")?.int_value || 0),
      };
    });
  }
  if (op === "setConfig") {
    checkDirectory();
    const current = v34GetConfigSnapshot();
    const nextCfg = {
      ...current,
      ...payload.patch,
      schema_version: V34_DEFAULT_CONFIG.schema_version,
    };
    delete nextCfg.rev;
    const text = JSON.stringify(nextCfg);
    const ref = hash(text);
    const opKey = payload.opKey || `v34:config:${randomUUID()}`;
    const expected = current.rev;
    const digest = hash(JSON.stringify(["v34:config", ref, "v34-config", expected]));
    const blobPath = join(blobs, ref);
    let createdBlob = false;
    if (!existsSync(blobPath)) {
      writeFileSync(blobPath, text, { flag: "wx", mode: 0o600, flush: true });
      createdBlob = true;
    }
    verified(ref);
    try {
      return v34ExecTx(() => {
        const rev =
          db
            .prepare("SELECT max(rev) AS r FROM events WHERE owner='local' AND scope='local' AND stream='v34:config'")
            .get().r ?? 0;
        if (rev !== expected) throw Error("版本已变化，请重新核对");
        const seq = db
          .prepare(
            "INSERT INTO events(owner,scope,stream,rev,event_key,kind,at_ms,payload) VALUES('local','local','v34:config',?,?,'v34-config',?,?)",
          )
          .run(rev + 1, opKey, now, JSON.stringify({ v: 1, ref, digest })).lastInsertRowid;
        if (payload.patch?.exclusion_list_confirmed !== undefined) {
          v34SetState("exclusion_list_confirmed", {
            intValue: Number(nextCfg.exclusion_list_confirmed) === 1 ? 1 : 0,
            now,
          });
        }
        let epoch = Number(v34GetState("generation_epoch")?.int_value || 0);
        if (current.activation_mode === "auto_apply" && nextCfg.activation_mode === "confirm_first_use") {
          epoch++;
          v34SetState("generation_epoch", { intValue: epoch, now });
        }
        if (current.activation_mode !== nextCfg.activation_mode) {
          v34AppendAudit({
            tsWall: now,
            eventType: "MODE_SWITCH",
            riskTier: "none",
            decision: `${current.activation_mode}->${nextCfg.activation_mode}`,
            actor: "owner",
            redactedSummary: `activation_mode ${current.activation_mode} -> ${nextCfg.activation_mode}`,
          });
        }
        return {
          ok: true,
          generationEpoch: epoch,
          row: { key: "v34:config", seq, value: { ...nextCfg, rev: rev + 1 } },
        };
      });
    } catch (e) {
      if (createdBlob) {
        try {
          unlinkSync(blobPath);
        } catch {
          /* ignore */
        }
      }
      throw e;
    }
  }
  if (op === "upsertSession") {
    return v34ExecTx(() => {
      const jobId = `s:${payload.source}:${payload.sessionId}`;
      db.prepare(
        `INSERT INTO v34_learning_jobs(job_id,row_kind,source,session_id,project_id,backend_kind,canonical_key,status,paused_reason,time_reliability,created_at,updated_at)
         VALUES(?,'session',?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(source,session_id) WHERE row_kind='session'
         DO UPDATE SET project_id=COALESCE(excluded.project_id,project_id), backend_kind=excluded.backend_kind,
           canonical_key=COALESCE(excluded.canonical_key,canonical_key), status=excluded.status,
           paused_reason=excluded.paused_reason, time_reliability=excluded.time_reliability, updated_at=excluded.updated_at`,
      ).run(
        jobId,
        payload.source,
        payload.sessionId,
        payload.projectId ?? null,
        payload.backendKind || "unknown",
        payload.canonicalKey ?? null,
        payload.status || "active",
        payload.pausedReason ?? null,
        payload.timeReliability || "exact",
        now,
        now,
      );
      return { ok: true, jobId };
    });
  }
  if (op === "taintSession") {
    return v34ExecTx(() => {
      const jobId = `s:${payload.source}:${payload.sessionId}`;
      const epoch = Number(payload.taintEpoch || 1);
      db.prepare(
        `INSERT INTO v34_learning_jobs(job_id,row_kind,source,session_id,backend_kind,status,time_reliability,untrusted_taint_epoch,created_at,updated_at)
         VALUES(?,'session',?,?,'unknown','active','exact',?,?,?)
         ON CONFLICT(source,session_id) WHERE row_kind='session'
         DO UPDATE SET untrusted_taint_epoch=MAX(untrusted_taint_epoch, excluded.untrusted_taint_epoch), updated_at=excluded.updated_at`,
      ).run(jobId, payload.source, payload.sessionId, epoch, now, now);
      return { ok: true, jobId, untrustedTaintEpoch: epoch };
    });
  }
  if (op === "clearSessionTaint") {
    return v34ExecTx(() => {
      const jobId = `s:${payload.source}:${payload.sessionId}`;
      db.prepare("UPDATE v34_learning_jobs SET untrusted_taint_epoch=0, updated_at=? WHERE job_id=? AND row_kind='session'").run(now, jobId);
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "TAINT_CLEARED",
        riskTier: "low",
        decision: "cleared",
        actor: "owner",
        redactedSummary: `cleared taint for ${payload.source}:${payload.sessionId}`,
      });
      return { ok: true, auditSeq: aud.seq };
    });
  }
  if (op === "createBatchWithWindows") {
    return v34ExecTx(() => {
      if (Number(v34GetState("exclusion_list_confirmed")?.int_value || 0) !== 1) {
        const err = new Error("EXCLUSION_CONFIRM_REQUIRED");
        err.code = "EXCLUSION_CONFIRM_REQUIRED";
        throw err;
      }
      const batchJobId = `b:${payload.batchId}`;
      const epoch = Number(v34GetState("generation_epoch")?.int_value || 0);
      db.prepare(
        `INSERT INTO v34_learning_jobs(job_id,row_kind,batch_id,status,consent_receipt_json,engine_profile,max_calls,calls_used,masked_count,generation_epoch,created_at,updated_at)
         VALUES(?,'batch',?,'running',?,?,?,0,0,?,?,?)`,
      ).run(
        batchJobId,
        payload.batchId,
        JSON.stringify(payload.consentReceipt),
        payload.engineProfile || "s2",
        Number(payload.maxCalls || 28),
        epoch,
        now,
        now,
      );
      const insertWin = db.prepare(
        `INSERT INTO v34_learning_jobs(job_id,row_kind,parent_job_id,session_job_id,batch_id,source,session_id,status,window_idx,split_gen,sub_window_idx,stage,batch_slice_idx,delivery_state,transport_cap_bytes,created_at,updated_at)
         VALUES(?,'window',?,?,?,?,?,'active',?,?,?,?,?,'pending',?,?,?)`,
      );
      for (const w of payload.windows || []) {
        insertWin.run(
          `w:${payload.batchId}:${w.source}:${w.sessionId}:${w.windowIdx}:${w.splitGen || 0}:${w.subWindowIdx || 0}:${w.stage || "s1"}:${w.batchSliceIdx || 0}`,
          batchJobId,
          `s:${w.source}:${w.sessionId}`,
          payload.batchId,
          w.source,
          w.sessionId,
          w.windowIdx,
          w.splitGen || 0,
          w.subWindowIdx || 0,
          w.stage || "s1",
          w.batchSliceIdx || 0,
          w.transportCapBytes ?? null,
          now,
          now,
        );
      }
      return { ok: true, batchJobId, generationEpoch: epoch };
    });
  }
  if (op === "markWindowSending") {
    return v34ExecTx(() => {
      if (Number(v34GetState("exclusion_list_confirmed")?.int_value || 0) !== 1)
        return { ok: false, reason: "EXCLUSION_CONFIRM_REQUIRED" };
      const win = db.prepare("SELECT * FROM v34_learning_jobs WHERE job_id=? AND row_kind='window'").get(payload.windowJobId);
      if (!win) return { ok: false, reason: "WINDOW_NOT_FOUND" };
      if (["completed", "superseded_truncated", "skipped"].includes(win.delivery_state))
        return { ok: false, reason: "WINDOW_TERMINAL" };
      if (win.delivery_state === "delivery_unknown" && payload.ownerConfirmedResend !== true)
        return { ok: false, reason: "DELIVERY_UNKNOWN_NEEDS_CONFIRM" };
      const batch = db.prepare("SELECT * FROM v34_learning_jobs WHERE job_id=? AND row_kind='batch'").get(win.parent_job_id);
      if (!batch || batch.status !== "running") return { ok: false, reason: "BATCH_NOT_RUNNING" };
      if (batch.calls_used >= batch.max_calls) {
        db.prepare("UPDATE v34_learning_jobs SET status='paused', paused_reason='call_budget_exceeded', updated_at=? WHERE job_id=?").run(now, batch.job_id);
        return { ok: false, reason: "CALL_BUDGET_EXCEEDED" };
      }
      db.prepare("UPDATE v34_learning_jobs SET calls_used=calls_used+1, updated_at=? WHERE job_id=?").run(now, batch.job_id);
      db.prepare("UPDATE v34_learning_jobs SET delivery_state='sending', sent_at=?, updated_at=? WHERE job_id=?").run(now, now, win.job_id);
      return { ok: true, callsUsed: batch.calls_used + 1, maxCalls: batch.max_calls };
    });
  }
  if (op === "completeWindow") {
    return v34ExecTx(() => {
      db.prepare(
        "UPDATE v34_learning_jobs SET delivery_state=?, staged_json=?, masked_count=?, completed_at=?, updated_at=? WHERE job_id=? AND row_kind='window'",
      ).run(
        payload.deliveryState || "completed",
        payload.stagedJson ? JSON.stringify(payload.stagedJson) : null,
        Number(payload.maskedCount || 0),
        now,
        now,
        payload.windowJobId,
      );
      if (payload.maskedCount) {
        const win = db.prepare("SELECT parent_job_id FROM v34_learning_jobs WHERE job_id=?").get(payload.windowJobId);
        if (win)
          db.prepare("UPDATE v34_learning_jobs SET masked_count=masked_count+?, updated_at=? WHERE job_id=?").run(Number(payload.maskedCount), now, win.parent_job_id);
      }
      return { ok: true };
    });
  }
  if (op === "splitWindow") {
    return v34ExecTx(() => {
      const oldWin = db.prepare("SELECT * FROM v34_learning_jobs WHERE job_id=? AND row_kind='window'").get(payload.windowJobId);
      if (!oldWin) throw Error("WINDOW_NOT_FOUND");
      db.prepare("UPDATE v34_learning_jobs SET delivery_state='superseded_truncated', updated_at=? WHERE job_id=?").run(now, oldWin.job_id);
      const nextGen = oldWin.split_gen + 1;
      const insertWin = db.prepare(
        `INSERT INTO v34_learning_jobs(job_id,row_kind,parent_job_id,session_job_id,batch_id,source,session_id,status,window_idx,split_gen,sub_window_idx,stage,batch_slice_idx,delivery_state,transport_cap_bytes,created_at,updated_at)
         VALUES(?,'window',?,?,?,?,?,'active',?,?,?,?,?,'pending',?,?,?)`,
      );
      const created = [];
      for (let i = 0; i < (payload.subWindows || []).length; i++) {
        const sw = payload.subWindows[i];
        const id = `w:${oldWin.batch_id}:${oldWin.source}:${oldWin.session_id}:${oldWin.window_idx}:${nextGen}:${i}:${oldWin.stage}:${oldWin.batch_slice_idx}`;
        insertWin.run(
          id,
          oldWin.parent_job_id,
          oldWin.session_job_id,
          oldWin.batch_id,
          oldWin.source,
          oldWin.session_id,
          oldWin.window_idx,
          nextGen,
          i,
          oldWin.stage,
          oldWin.batch_slice_idx,
          sw.transportCapBytes ?? null,
          now,
          now,
        );
        created.push(id);
      }
      return { ok: true, created, splitGen: nextGen };
    });
  }
  if (op === "commitRules") {
    return v34ExecTx(() => {
      const ids = [];
      for (const r of payload.items || []) {
        const id = r.rule_id || randomUUID();
        const entryKind = r.entry_kind || "rule";
        const contentHash = r.content_hash || hash(JSON.stringify([r.statement, r.trigger_when || "", r.exceptions || ""]));
        db.prepare(
          `INSERT INTO v34_rules(rule_id,entry_kind,batch_job_id,parent_rule_id,chat_session_id,category,scope,project_id,topic,statement,trigger_when,exceptions,rationale,verbatim_quote_masked,risk_tags_json,required_perms_json,risk_tier,status,semantic_version,state_rev,content_hash,blocked_from_auto,user_edited,fp_tier,evidence_ptr_json,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(rule_id) DO UPDATE SET
             status=excluded.status, semantic_version=excluded.semantic_version, state_rev=excluded.state_rev,
             statement=excluded.statement, trigger_when=excluded.trigger_when, exceptions=excluded.exceptions,
             content_hash=excluded.content_hash, blocked_from_auto=excluded.blocked_from_auto,
             user_edited=excluded.user_edited, evidence_ptr_json=excluded.evidence_ptr_json, updated_at=excluded.updated_at`,
        ).run(
          id,
          entryKind,
          r.batch_job_id ?? null,
          r.parent_rule_id ?? null,
          r.chat_session_id ?? null,
          r.category ?? null,
          r.scope ?? null,
          r.project_id ?? null,
          r.topic ?? null,
          r.statement,
          r.trigger_when ?? null,
          r.exceptions ?? null,
          r.rationale ?? null,
          r.verbatim_quote_masked ?? null,
          JSON.stringify(r.risk_tags || []),
          JSON.stringify(r.required_perms || []),
          entryKind === "rule" ? r.risk_tier || "low" : "blocked",
          r.status || (entryKind === "case" ? "case_only" : entryKind === "fp_quarantine" ? "fp_pending" : entryKind === "rule_ref" ? "ref_only" : "active"),
          r.semantic_version || 1,
          r.state_rev || 1,
          contentHash,
          entryKind === "rule" ? (r.blocked_from_auto ? 1 : 0) : 1,
          r.user_edited ? 1 : 0,
          r.fp_tier ?? null,
          JSON.stringify(r.evidence_ptr || {}),
          now,
          now,
        );
        if (r.conflictWithRuleId && entryKind === "rule") {
          for (const cid of [id, r.conflictWithRuleId]) {
            db.prepare("UPDATE v34_rules SET status='conflict', blocked_from_auto=1, state_rev=state_rev+1, updated_at=? WHERE rule_id=? AND entry_kind='rule'").run(now, cid);
            db.prepare("UPDATE v34_confirmations SET status='revoked', decision='revoked', decided_at=? WHERE conf_kind='rule_version' AND rule_id=? AND status='standing'").run(now, cid);
          }
          v34AppendAudit({ tsWall: now, eventType: "CONFLICT_PAIR", ruleId: id, riskTier: "low", decision: "conflict", redactedSummary: `conflict ${id} <-> ${r.conflictWithRuleId}` });
        }
        ids.push(id);
      }
      return { ok: true, ids };
    });
  }
  if (op === "rollbackBatch") {
    return v34ExecTx(() => {
      const batchJobId = payload.batchJobId.startsWith("b:") ? payload.batchJobId : `b:${payload.batchJobId}`;
      const rows = db.prepare("SELECT * FROM v34_rules WHERE batch_job_id=? AND entry_kind='rule'").all(batchJobId);
      const affected = [];
      for (const r of rows) {
        db.prepare("UPDATE v34_confirmations SET status='revoked', decision='revoked', decided_at=? WHERE conf_kind='rule_version' AND rule_id=? AND status='standing'").run(now, r.rule_id);
        if (Number(r.user_edited) === 1) {
          db.prepare("UPDATE v34_rules SET status='pending_review', blocked_from_auto=1, state_rev=state_rev+1, updated_at=? WHERE rule_id=?").run(now, r.rule_id);
        } else {
          db.prepare("UPDATE v34_rules SET status='disabled', blocked_from_auto=1, state_rev=state_rev+1, updated_at=? WHERE rule_id=?").run(now, r.rule_id);
        }
        affected.push({ ruleId: r.rule_id, userEdited: Number(r.user_edited) === 1 });
      }
      db.prepare("UPDATE v34_learning_jobs SET status='cancelled', updated_at=? WHERE job_id=?").run(now, batchJobId);
      v34AppendAudit({ tsWall: now, eventType: "BATCH_ROLLBACK", riskTier: "low", decision: "rolled_back", actor: "owner", redactedSummary: `rollback ${batchJobId} (${affected.length} rules)` });
      return { ok: true, affected };
    });
  }
  if (op === "confirmRuleAtomic") {
    return v34ExecTx(() => {
      const rule = v34RequireRuleEntry(payload.ruleId);
      const paused = Number(v34GetState("auto_reply_paused")?.int_value || 0);
      const epoch = Number(v34GetState("generation_epoch")?.int_value || 0);
      if (
        rule.status !== "active" ||
        rule.semantic_version !== Number(payload.semanticVersion) ||
        rule.state_rev !== Number(payload.stateRev) ||
        paused === 1 ||
        epoch !== Number(payload.expectedEpoch)
      ) {
        return { ok: false, reason: "CONFLICT_STALE_CARD" };
      }
      const permHash = hash(JSON.stringify([...(JSON.parse(rule.required_perms_json || "[]"))].sort()));
      if (payload.permPointsHash && payload.permPointsHash !== permHash)
        return { ok: false, reason: "CONFLICT_STALE_CARD" };
      const confId = `rv:${rule.rule_id}:${payload.projectId}:${rule.semantic_version}`;
      db.prepare(
        `INSERT INTO v34_confirmations(conf_id,conf_kind,rule_id,project_id,rule_version,state_rev_at_decision,decision,status,decided_at)
         VALUES(?,'rule_version',?,?,?,?,'approved','standing',?)
         ON CONFLICT(rule_id,project_id,rule_version) WHERE conf_kind='rule_version'
         DO UPDATE SET decision='approved', status='standing', state_rev_at_decision=excluded.state_rev_at_decision, decided_at=excluded.decided_at`,
      ).run(confId, rule.rule_id, payload.projectId, rule.semantic_version, rule.state_rev, now);
      db.prepare(
        "UPDATE v34_rules SET blocked_from_auto=0, consecutive_only_once=0, consecutive_rejects=0, updated_at=? WHERE rule_id=?",
      ).run(now, rule.rule_id);
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "RULE_CONFIRMED",
        ruleId: rule.rule_id,
        ruleVersion: rule.semantic_version,
        projectId: payload.projectId,
        riskTier: rule.risk_tier,
        decision: "approved",
        actor: "owner",
        redactedSummary: `confirmed ${rule.rule_id} v${rule.semantic_version}`,
      });
      return { ok: true, confId, auditSeq: aud.seq };
    });
  }
  if (op === "rejectOrDeferRule") {
    return v34ExecTx(() => {
      const rule = v34RequireRuleEntry(payload.ruleId);
      const isReject = payload.decision === "rejected";
      db.prepare(
        `UPDATE v34_rules SET blocked_from_auto=1, state_rev=state_rev+1,
         consecutive_rejects=consecutive_rejects+?, status=?, updated_at=? WHERE rule_id=?`,
      ).run(isReject ? 1 : 0, payload.disable ? "disabled" : rule.status, now, rule.rule_id);
      db.prepare(
        "UPDATE v34_confirmations SET status='revoked', decision=?, decided_at=? WHERE conf_kind='rule_version' AND rule_id=? AND status='standing'",
      ).run(payload.decision || "rejected", now, rule.rule_id);
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "RULE_REJECT_OR_DEFER",
        ruleId: rule.rule_id,
        ruleVersion: rule.semantic_version,
        projectId: payload.projectId ?? null,
        riskTier: rule.risk_tier,
        decision: payload.decision || "rejected",
        actor: "owner",
        redactedSummary: `${payload.decision || "rejected"} ${rule.rule_id}`,
      });
      return { ok: true, stateRev: rule.state_rev + 1, consecutiveRejects: rule.consecutive_rejects + (isReject ? 1 : 0), auditSeq: aud.seq };
    });
  }
  if (op === "createOnlyOnceApproval") {
    return v34ExecTx(() => {
      const approvalId = payload.approvalId || `oo:${randomUUID()}`;
      db.prepare(
        `INSERT INTO v34_confirmations(conf_id,conf_kind,rule_id,project_id,rule_version,source,session_id,message_id,action_params_hash,approval_nonce,perm_points_json,decision,status,expires_at,decided_at)
         VALUES(?,'only_once',?,?,?,?,?,?,?,?,?,'approved','approved',?,?)
         ON CONFLICT(source,session_id,message_id,action_params_hash) WHERE conf_kind='only_once'
         DO UPDATE SET decision='approved', status='approved', approval_nonce=excluded.approval_nonce, expires_at=excluded.expires_at, decided_at=excluded.decided_at
         WHERE v34_confirmations.status IN ('expired','rejected')`,
      ).run(
        approvalId,
        payload.ruleId ?? null,
        payload.projectId,
        payload.ruleVersion ?? null,
        payload.source,
        payload.sessionId,
        payload.messageId,
        payload.actionParamsHash,
        payload.approvalNonce || randomUUID(),
        JSON.stringify(payload.permPoints || []),
        Number(payload.expiresAt),
        now,
      );
      const row = db
        .prepare("SELECT * FROM v34_confirmations WHERE conf_kind='only_once' AND source=? AND session_id=? AND message_id=? AND action_params_hash=?")
        .get(payload.source, payload.sessionId, payload.messageId, payload.actionParamsHash);
      if (!row || row.status !== "approved") return { ok: false, reason: "ALREADY_CONSUMED" };
      return { ok: true, approval: row };
    });
  }
  if (op === "reserveAndAuditAction") {
    return v34ExecTx(() => {
      const paused = Number(v34GetState("auto_reply_paused")?.int_value || 0);
      const epoch = Number(v34GetState("generation_epoch")?.int_value || 0);
      if (paused === 1) return { ok: false, reason: "AUTO_REPLY_PAUSED" };
      if (epoch !== Number(payload.expectedEpoch)) return { ok: false, reason: "AUDIT_CANCELLED_BY_EPOCH" };
      const maxSeen = Number(v34GetState("max_seen_wall_ts")?.int_value || 0);
      if (maxSeen > 0 && now + 60_000 < maxSeen) return { ok: false, reason: "CLOCK_ROLLBACK_EXPIRED" };
      if (now > maxSeen) v34SetState("max_seen_wall_ts", { intValue: now, now });
      const perms = Array.isArray(payload.perms) ? payload.perms : [];
      const isHigh = payload.riskTier === "high" || payload.riskTier === "critical";
      if (isHigh) {
        const win5m = now - 5 * 60 * 1000;
        const recentHigh = db
          .prepare("SELECT COUNT(*) AS n FROM v34_audit_logs WHERE ts_wall>=? AND risk_tier IN ('high','critical') AND decision IN ('auto_reply_allowed','only_once_allowed')")
          .get(win5m).n;
        if (recentHigh >= 3) {
          v34SetState("auto_reply_paused", { intValue: 1, now });
          return { ok: false, reason: "CIRCUIT_BREAKER_5M_RATE" };
        }
      }
      // Rolling quota check (revoked=1 rows intentionally remain counted!).
      if (perms.includes("delete_permanent") && payload.deleteLimits) {
        const sum = db
          .prepare("SELECT COALESCE(SUM(file_count),0) AS f, COALESCE(SUM(byte_count),0) AS b FROM v34_guard_ledger WHERE entry_kind='quota' AND perm_key='delete_permanent' AND ts_wall>=?")
          .get(now - 10 * 60 * 1000);
        if (sum.f + Number(payload.fileCount || 0) > payload.deleteLimits.maxFiles10m || sum.b + Number(payload.byteCount || 0) > payload.deleteLimits.maxBytes10m)
          return { ok: false, reason: "DELETE_QUOTA_EXCEEDED" };
      }
      if (perms.includes("move_to_trash")) {
        const sum = db
          .prepare("SELECT COALESCE(SUM(file_count),0) AS f, COALESCE(SUM(byte_count),0) AS b FROM v34_guard_ledger WHERE entry_kind='quota' AND perm_key='move_to_trash' AND ts_wall>=?")
          .get(now - 10 * 60 * 1000);
        if (sum.f + Number(payload.fileCount || 0) > 150 || sum.b + Number(payload.byteCount || 0) > 500 * 1024 * 1024)
          return { ok: false, reason: "TRASH_QUOTA_EXCEEDED" };
      }
      if (perms.includes("payment_billing") && payload.billingLimits) {
        const sum = db
          .prepare("SELECT COALESCE(SUM(amount_minor),0) AS amt FROM v34_guard_ledger WHERE entry_kind='quota' AND perm_key='payment_billing' AND ts_wall>=?")
          .get(now - 24 * 60 * 60 * 1000);
        if (Number(payload.amountMinor || 0) > payload.billingLimits.maxSingle || sum.amt + Number(payload.amountMinor || 0) > payload.billingLimits.max24h)
          return { ok: false, reason: "BILLING_QUOTA_EXCEEDED" };
      }
      if (payload.targetHash && (perms.includes("push_deploy") || perms.includes("external_send"))) {
        const permKey = perms.includes("push_deploy") ? "push_deploy" : "external_send";
        const known = db
          .prepare("SELECT 1 FROM v34_guard_ledger WHERE entry_kind='target' AND perm_key=? AND scope_key=? AND target_hash=?")
          .get(permKey, payload.projectId || "global", payload.targetHash);
        if (!known && !payload.isOnlyOnce && !payload.confirmNewTarget)
          return { ok: false, reason: "NEW_TARGET_CONFIRM_REQUIRED" };
        if (!known) {
          db.prepare(
            "INSERT INTO v34_guard_ledger(ledger_id,entry_kind,perm_key,scope_key,target_hash,first_seen_at,updated_at) VALUES(?,'target',?,?,?,?,?)",
          ).run(`tgt:${randomUUID()}`, permKey, payload.projectId || "global", payload.targetHash, now, now);
        }
      }
      if (payload.isOnlyOnce) {
        const upd = db
          .prepare(
            `UPDATE v34_confirmations SET status='consumed', consumed_at=?
             WHERE conf_id=? AND conf_kind='only_once' AND status='approved' AND decision='approved'
               AND action_params_hash=? AND expires_at>?`,
          )
          .run(now, payload.approvalId, payload.actionParamsHash, now);
        if (upd.changes !== 1) return { ok: false, reason: "ONLY_ONCE_REPLAY_OR_EXPIRED" };
      }
      for (const permKey of perms) {
        db.prepare(
          `INSERT INTO v34_guard_ledger(ledger_id,entry_kind,perm_key,ts_wall,file_count,byte_count,amount_minor,currency,updated_at)
           VALUES(?,'quota',?,?,?,?,?,?,?)`,
        ).run(
          `q:${randomUUID()}`,
          permKey,
          now,
          Math.max(0, Number(payload.fileCount || 0)),
          Math.max(0, Number(payload.byteCount || 0)),
          Math.max(0, Number(payload.amountMinor || 0)),
          payload.currency ?? null,
          now,
        );
      }
      if (payload.ruleId) {
        db.prepare(
          "UPDATE v34_rules SET last_used_at=?, consecutive_only_once=consecutive_only_once+?, updated_at=? WHERE rule_id=? AND entry_kind='rule'",
        ).run(now, payload.isOnlyOnce ? 1 : 0, now, payload.ruleId);
      }
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "AUTO_REPLY_EXECUTE",
        ruleId: payload.ruleId ?? null,
        ruleVersion: payload.ruleVersion ?? null,
        projectId: payload.projectId ?? null,
        permPoints: perms,
        riskTier: payload.riskTier || "low",
        decision: payload.isOnlyOnce ? "only_once_allowed" : "auto_reply_allowed",
        actor: payload.isOnlyOnce ? "owner" : "auto_reply",
        redactedSummary: payload.redactedSummary || "",
        macTag: payload.macTag ?? null,
      });
      return { ok: true, auditSeq: aud.seq, entryHash: aud.entry_hash };
    });
  }
  if (op === "recordWithdraw") {
    return v34ExecTx(() => {
      const prev = Number(v34GetState("consecutive_withdraws")?.int_value || 0) + 1;
      v34SetState("consecutive_withdraws", { intValue: prev, now });
      if (prev >= 2) v34SetState("auto_reply_paused", { intValue: 1, now });
      if (payload.quotaLedgerId) {
        db.prepare("UPDATE v34_guard_ledger SET revoked=1, updated_at=? WHERE ledger_id=? AND entry_kind='quota'").run(now, payload.quotaLedgerId);
      }
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "AUTO_REPLY_WITHDRAWN",
        ruleId: payload.ruleId ?? null,
        riskTier: "low",
        decision: prev >= 2 ? "paused_circuit_breaker" : "withdrawn",
        actor: "owner",
        redactedSummary: `withdraw #${prev}`,
      });
      return { ok: true, consecutiveWithdraws: prev, paused: prev >= 2, auditSeq: aud.seq };
    });
  }
  if (op === "setPermission") {
    return v34ExecTx(() => {
      if (payload.resetDefaults) {
        for (const [k, defVal] of Object.entries(V34_PERM_DEFAULTS)) {
          db.prepare("UPDATE v34_guard_ledger SET enabled=?, ttl_mode='persistent', expires_at_wall=NULL, updated_at=? WHERE entry_kind='perm' AND perm_key=?").run(defVal, now, k);
        }
        const aud = v34AppendAudit({ tsWall: now, eventType: "PERM_RESET_DEFAULTS", riskTier: "low", decision: "reset", actor: "owner", redactedSummary: "reset to default 2 permissions" });
        return { ok: true, auditSeq: aud.seq };
      }
      const ttlMode = payload.ttlMode || "session";
      const expiresAt = ttlMode === "24h" ? now + 86_400_000 : ttlMode === "7d" ? now + 7 * 86_400_000 : null;
      db.prepare(
        `UPDATE v34_guard_ledger SET enabled=?, ttl_mode=?, granted_app_session_id=?, expires_at_wall=?, boot_id=?, strong_confirmed_at=?, meta_json=?, updated_at=?
         WHERE entry_kind='perm' AND perm_key=?`,
      ).run(
        payload.enabled ? 1 : 0,
        ttlMode,
        payload.appSessionId ?? null,
        expiresAt,
        payload.bootId ?? null,
        payload.strongConfirmed ? now : null,
        JSON.stringify(payload.caps || {}),
        now,
        payload.permKey,
      );
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "PERM_CHANGED",
        permPoints: [payload.permKey],
        riskTier: ["account_security", "payment_billing"].includes(payload.permKey) ? "critical" : ["write_file", "move_to_trash"].includes(payload.permKey) ? "low" : "high",
        decision: payload.enabled ? "enabled" : "disabled",
        actor: "owner",
        redactedSummary: `${payload.permKey}=${payload.enabled ? 1 : 0} ttl=${ttlMode}`,
      });
      return { ok: true, auditSeq: aud.seq };
    });
  }
  if (op === "manageGuard") {
    return v34ExecTx(() => {
      if (payload.action === "addExclusion") {
        const key = hash(`excl:${String(payload.valueNorm)}`);
        db.prepare(
          `INSERT INTO v34_guard_ledger(ledger_id,entry_kind,entry_key,text_value,unresolved,meta_json,updated_at)
           VALUES(?,'exclusion',?,?,?,?,?)
           ON CONFLICT(entry_key) WHERE entry_kind='exclusion'
           DO UPDATE SET text_value=excluded.text_value, unresolved=excluded.unresolved, updated_at=excluded.updated_at`,
        ).run(`ex:${key.slice(0, 16)}`, key, String(payload.valueNorm), payload.unresolved ? 1 : 0, JSON.stringify(payload.meta || {}), now);
      } else if (payload.action === "removeExclusion") {
        db.prepare("DELETE FROM v34_guard_ledger WHERE entry_kind='exclusion' AND entry_key=?").run(payload.entryKey);
      } else if (payload.action === "addFingerprint") {
        db.prepare(
          `INSERT OR IGNORE INTO v34_guard_ledger(ledger_id,entry_kind,target_hash,meta_json,updated_at)
           VALUES(?,'fp',?,?,?)`,
        ).run(`fp:${String(payload.fpHash).slice(0, 16)}`, payload.fpHash, JSON.stringify({ algo: payload.algo || "sha256", norm_ver: payload.normVer || "v3.4-nfc" }), now);
      } else if (payload.action === "resumeAutoReply") {
        v34SetState("auto_reply_paused", { intValue: 0, now });
        v34SetState("consecutive_withdraws", { intValue: 0, now });
        v34AppendAudit({ tsWall: now, eventType: "AUTO_REPLY_RESUMED", riskTier: "low", decision: "resumed", actor: "owner", redactedSummary: "owner resumed auto-reply" });
      }
      return { ok: true };
    });
  }
  if (op === "purgeAuditLogs") {
    return v34ExecTx(() => {
      const cutoff = Number(payload.beforeTsWall);
      const tail = db.prepare("SELECT seq, prev_hash, entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1").get();
      if (!tail) return { ok: true, purged: 0, anchor: null };
      const keepFrom =
        db.prepare("SELECT seq, prev_hash FROM v34_audit_logs WHERE ts_wall >= ? ORDER BY seq ASC LIMIT 1").get(cutoff) ||
        { seq: tail.seq, prev_hash: tail.prev_hash };
      db.exec("DROP TRIGGER trg_v34_audit_no_delete");
      let deleted;
      try {
        deleted = db.prepare("DELETE FROM v34_audit_logs WHERE seq < ?").run(keepFrom.seq).changes;
        if (deleted > 0) {
          v34SetState("audit_anchor", {
            intValue: keepFrom.seq,
            textValue: JSON.stringify({ seq: keepFrom.seq, prev_hash: keepFrom.prev_hash }),
            now,
          });
        }
      } finally {
        db.exec("CREATE TRIGGER trg_v34_audit_no_delete BEFORE DELETE ON v34_audit_logs BEGIN SELECT RAISE(ABORT, 'V34_AUDIT_APPEND_ONLY'); END");
      }
      const aud = v34AppendAudit({
        tsWall: now,
        eventType: "AUDIT_PURGE",
        riskTier: "low",
        decision: "purged",
        actor: "purge",
        redactedSummary: `purged ${deleted} rows before seq ${keepFrom.seq}`,
      });
      const anchor = deleted > 0 ? { seq: keepFrom.seq, prev_hash: keepFrom.prev_hash } : JSON.parse(v34GetState("audit_anchor")?.text_value || "null");
      return { ok: true, purged: deleted, anchor, auditSeq: aud.seq, headHash: aud.entry_hash };
    });
  }
  if (op === "exportAuditLogs") {
    const anchorRaw = v34GetState("audit_anchor")?.text_value || "";
    const anchor = anchorRaw ? JSON.parse(anchorRaw) : null;
    const rows = db.prepare("SELECT seq,schema_ver,ts_wall,event_type,rule_id,rule_version,project_id,perm_points_json,risk_tier,decision,actor,redacted_summary,prev_hash,entry_hash FROM v34_audit_logs ORDER BY seq ASC").all();
    const chain = verifyAuditChain(rows, { anchor });
    return { ok: chain.ok, reason: chain.reason, anchor, head: chain.head, rows };
  }
  if (op === "read") {
    if (payload.what === "config") return v34GetConfigSnapshot();
    if (payload.what === "guardState") {
      const states = Object.fromEntries(db.prepare("SELECT entry_key, int_value, text_value FROM v34_guard_ledger WHERE entry_kind='state'").all().map((r) => [r.entry_key, { int: r.int_value, text: r.text_value }]));
      const perms = Object.fromEntries(db.prepare("SELECT * FROM v34_guard_ledger WHERE entry_kind='perm'").all().map((r) => [r.perm_key, r]));
      return {
        auto_reply_paused: Number(states.auto_reply_paused?.int ?? 0),
        generation_epoch: Number(states.generation_epoch?.int ?? 0),
        consecutive_withdraws: Number(states.consecutive_withdraws?.int ?? 0),
        exclusion_list_confirmed: Number(states.exclusion_list_confirmed?.int ?? 0),
        max_seen_wall_ts: Number(states.max_seen_wall_ts?.int ?? 0),
        audit_anchor: states.audit_anchor?.text ? JSON.parse(states.audit_anchor.text) : null,
        perms,
      };
    }
    if (payload.what === "rules") {
      return db.prepare("SELECT * FROM v34_rules WHERE entry_kind=? ORDER BY updated_at DESC").all(payload.entryKind || "rule");
    }
    if (payload.what === "standingConfirmation") {
      return db.prepare("SELECT * FROM v34_confirmations WHERE conf_kind='rule_version' AND rule_id=? AND project_id=? AND rule_version=? AND decision='approved' AND status='standing'").get(payload.ruleId, payload.projectId, Number(payload.ruleVersion)) || null;
    }
    if (payload.what === "sessionTaint") {
      const row = db.prepare("SELECT untrusted_taint_epoch FROM v34_learning_jobs WHERE row_kind='session' AND source=? AND session_id=?").get(payload.source, payload.sessionId);
      return Number(row?.untrusted_taint_epoch || 0);
    }
    if (payload.what === "exclusions") {
      return db.prepare("SELECT entry_key, text_value, unresolved, meta_json, updated_at FROM v34_guard_ledger WHERE entry_kind='exclusion' ORDER BY updated_at DESC").all();
    }
    if (payload.what === "fingerprints") {
      return db.prepare("SELECT target_hash, meta_json FROM v34_guard_ledger WHERE entry_kind='fp'").all();
    }
    if (payload.what === "audit") {
      return db.prepare("SELECT seq,ts_wall,event_type,rule_id,rule_version,project_id,perm_points_json,risk_tier,decision,actor,redacted_summary,prev_hash,entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT ?").all(Math.min(500, Number(payload.limit || 100)));
    }
    if (payload.what === "jobs") {
      return db.prepare("SELECT * FROM v34_learning_jobs WHERE row_kind=? ORDER BY updated_at DESC LIMIT 200").all(payload.rowKind || "batch");
    }
    throw Error(`UNKNOWN_V34_READ:${payload.what}`);
  }
  throw Error(`UNKNOWN_V34_OP:${op}`);
}

// Walk the primary key backwards under the writer's exclusive lock. Mark a
// stream seen before filtering blank goals: never resurrect an older draft.
async function preview() {
  if (!(db.prepare("SELECT max(seq) AS n FROM events").get().n > 4096)) return;
  const seen = new Set(),
    titles = [];
  for (const row of db
    .prepare(
      "SELECT stream, seq, rev, payload FROM events WHERE stream GLOB 'work:*' ORDER BY seq DESC",
    )
    .iterate()) {
    if (seen.has(row.stream)) continue;
    seen.add(row.stream);
    const { goal, status } = decode(row).value;
    if (typeof goal !== "string" || !goal.trim()) continue;
    titles.push({
      seq: row.seq,
      goal: goal.slice(0, 100),
      status: typeof status === "string" ? status : "",
    });
    if (titles.length === 50) break;
  }
  if (!titles.length) return;

  const { port1, port2 } = new MessageChannel();
  const ack = Promise.withResolvers();
  const deadline = setTimeout(() => ack.resolve(false), 30_000);
  try {
    port1.once("message", ack.resolve);
    port1.once("close", () => ack.resolve(false));
    parentPort.postMessage({ preview: titles, receipt: port2 }, [port2]);
    if ((await ack.promise) !== true) throw Error("启动预览未确认");
  } finally {
    clearTimeout(deadline);
    port1.close();
  }
}

function checkShard(refs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { dir, refs },
      resourceLimits: { maxYoungGenerationSizeMb: 8 },
    });
    let count;
    worker.once("message", (n) => {
      count = n;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code || count !== refs.length) reject(Error("历史校验中断"));
      else resolve();
    });
  });
}
async function checkHistory(historic) {
  const threads = Math.min(
    4,
    Math.max(1, availableParallelism() - 1),
    Math.ceil(historic.size / 8192),
  );
  if (threads < 2) {
    for (const ref of historic) verified(ref);
    return;
  }
  const refs = Array.from(historic);
  const size = Math.ceil(refs.length / threads);
  const jobs = [];
  for (let i = size; i < refs.length; i += size)
    jobs.push(checkShard(refs.slice(i, i + size)));
  jobs.push(
    (async () => {
      for (let i = 0; i < size; i++) verified(refs[i]);
    })(),
  );
  const failed = (await Promise.allSettled(jobs)).find(
    (r) => r.status === "rejected",
  );
  if (failed) throw failed.reason;
}

async function load(showPreview, replay = true) {
  let seq = 0,
    error = openError,
    cleaned = false;
  const refs = new Map(),
    current = new Map();
  try {
    if (openError) return { seq, error: openError, cleaned };
    if (!db) throw Error("资料目录或数据库链接无效");
    checkDirectory();
    if (showPreview) {
      await preview();
      checkDirectory();
    }
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
      throw Error("数据库损坏");
    for (const row of db
      .prepare("SELECT stream, seq, rev, payload FROM events ORDER BY seq")
      .iterate()) {
      seq = row.seq;
      refs.set(reference(row.payload), false);
      current.set(row.stream, row);
    }
    const historic = new Set(refs.keys());
    for (const row of current.values()) historic.delete(reference(row.payload));
    try {
      await checkHistory(historic);
    } catch (e) {
      error = "只读 · " + e.message;
    }
    historic.clear();
    let batch = [];
    for (const row of current.values()) {
      const record = decode(row);
      if (!replay) continue;
      batch.push(record);
      if (batch.length === 512) {
        parentPort.postMessage({ batch });
        batch = [];
      }
    }
    current.clear();
    if (batch.length) parentPort.postMessage({ batch });
    if (error) return { seq, error };
    checkDirectory();
    const orphans = [];
    const listing = opendirSync(blobs, { bufferSize: 256 });
    try {
      for (let entry; (entry = listing.readSync()); ) {
        const { name } = entry;
        if (!objectName.test(name)) continue;
        if (refs.has(name)) {
          refs.set(name, true);
          continue;
        }
        const path = join(blobs, name);
        const st = lstatSync(path);
        if (!st.isFile() || st.nlink !== 1) throw Error("内容校验失败");
        orphans.push(path);
      }
    } finally {
      listing.closeSync();
    }
    for (const found of refs.values())
      if (!found) throw Error("记录缺失或版本不兼容");
    checkDirectory();
    for (const path of orphans) unlinkSync(path);
    cleaned = orphans.length > 0;
  } catch (e) {
    error = "只读 · " + e.message;
  }
  return { seq, error, cleaned };
}
function put({ key, value, op, kind, expected }) {
  checkDirectory();
  const text = JSON.stringify(value),
    ref = hash(text),
    digest = hash(JSON.stringify([key, ref, kind, expected]));
  const old = db
    .prepare("select * from events where owner='local' and event_key=?")
    .get(op);
  if (old) {
    if (JSON.parse(old.payload).digest !== digest) throw Error("操作键冲突");
    return { row: decode(old), repeat: true };
  }
  const path = join(blobs, ref);
  if (!existsSync(path))
    writeFileSync(path, text, { flag: "wx", mode: 0o600, flush: true });
  verified(ref);
  db.exec("BEGIN IMMEDIATE");
  try {
    const rev =
      db
        .prepare(
          "select max(rev) as r from events where owner='local' and scope='local' and stream=?",
        )
        .get(key).r ?? 0;
    if (rev !== expected) throw Error("版本已变化，请重新核对");
    const seq = db
      .prepare(
        "insert into events(owner,scope,stream,rev,event_key,kind,at_ms,payload) values('local','local',?,?,?,?,?,?)",
      )
      .run(
        key,
        rev + 1,
        op,
        kind,
        Date.now(),
        JSON.stringify({ v: 1, ref, digest }),
      ).lastInsertRowid;
    db.exec("COMMIT");
    return { row: { key, seq, value: { ...JSON.parse(text), rev: rev + 1 } } };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
if (typeof workerData !== "string") {
  for (const ref of workerData.refs) verified(ref);
  parentPort.postMessage(workerData.refs.length);
} else {
  const path = join(dir, "events.db");
  const stat = (file) => lstatSync(file, { throwIfNoEntry: false });
  const existing = stat(path);
  objectDirectory = stat(blobs);
  if (!objectDirectory && !existing) {
    mkdirSync(blobs, { recursive: true, mode: 0o700 });
    objectDirectory = stat(blobs);
  }
  if (
    objectDirectory?.isDirectory() &&
    (existing
      ? existing.isFile() && existing.nlink === 1
      : !readdirSync(blobs).length) &&
    ["-journal", "-wal", "-shm"].every((suffix) => {
      const file = stat(path + suffix);
      return !file || (file.isFile() && file.nlink === 1);
    })
  ) {
    try {
      db = new DatabaseSync(path);
      // Execute foreign_keys & recursive_triggers OUTSIDE any transaction.
      db.exec(
        "PRAGMA locking_mode=EXCLUSIVE;PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;PRAGMA fullfsync=ON;PRAGMA secure_delete=ON;PRAGMA recursive_triggers=ON;PRAGMA foreign_keys=ON;BEGIN EXCLUSIVE;",
      );
      if (!existing) {
        db.exec(
          `CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,stream TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0),event_key TEXT NOT NULL,kind TEXT NOT NULL,at_ms INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),UNIQUE(owner,scope,stream,rev),UNIQUE(owner,event_key)) STRICT`,
        );
        db.exec(V34_DDL.replace(/PRAGMA[^;]+;/g, ""));
        v34SeedDefaults(Date.now());
      }
      db.exec("COMMIT;");
    } catch (e) {
      const code = classifyStorageErr(e);
      try {
        db?.close();
      } catch {
        /* ignore */
      }
      db = undefined;
      if (code === "LOCKED_BY_OTHER_INSTANCE") {
        throw Object.assign(new Error(`${code}: ${e.message}`), { code });
      }
      openError = code ? `${code}: ${e.message}` : `只读 · ${e.message}`;
    }
  }
  let ready;
  parentPort.on("message", async ({ id, type, data }) => {
    try {
      let value;
      if (type === "load") {
        if (ready) throw Error("重复打开");
        const opening = load(data?.preview);
        ready = opening.then((state) => state.error);
        value = await opening;
      } else {
        if ((type === "put" || type === "v34") && !ready)
          ready = load(false, false).then((state) => state.error);
        const error = await ready;
        if (type === "close") value = db?.close();
        else if (error) throw Error(error);
        else if (type === "put") value = put(data);
        else if (type === "v34") value = v34Rpc(data);
        else throw Error("未知请求");
      }
      parentPort.postMessage({ id, value });
    } catch (e) {
      parentPort.postMessage({ id, error: e.message });
    }
  });
}
