// V3.4 clean-slate storage schema, pure JSON/JCS utilities, read-only legacy
// exclusion importer, coexistence detector, sanitized Markdown mirror, and
// audit hash-chain helpers. Zero `electron` imports so writer.mjs Worker can
// statically import this module safely.
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const V34_SCHEMA_VERSION = "3.4.0";
export const V34_PROTOCOL_VERSION = "episode-3.4.0";
export const GENESIS_HASH = "0".repeat(64);
export const V34_DEFAULT_CONFIG = Object.freeze({
  schema_version: V34_SCHEMA_VERSION,
  exclusion_list_confirmed: 0,
  activation_mode: "confirm_first_use",
  engine_profile: "s2",
  concurrency_tier: "economy",
  quota_pause_5h_pct: 20,
  quota_pause_weekly_pct: 5,
  audit_retention_days: 90,
  local_only_mode: 0,
});
export const V34_PERM_DEFAULTS = Object.freeze({
  write_file: 1,
  move_to_trash: 1,
  delete_permanent: 0,
  exec_command: 0,
  push_deploy: 0,
  external_send: 0,
  account_security: 0,
  payment_billing: 0,
});
export const V34_STATE_DEFAULTS = Object.freeze({
  exclusion_list_confirmed: 0,
  auto_reply_paused: 0,
  generation_epoch: 0,
  consecutive_withdraws: 0,
  max_seen_wall_ts: 0,
  audit_anchor: "",
});
export const V34_DDL = `
PRAGMA locking_mode=EXCLUSIVE;
PRAGMA journal_mode=DELETE;
PRAGMA synchronous=FULL;
PRAGMA fullfsync=ON;
PRAGMA secure_delete=ON;
PRAGMA recursive_triggers=ON;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS v34_learning_jobs (
  job_id TEXT PRIMARY KEY,
  row_kind TEXT NOT NULL CHECK(row_kind IN ('session','batch','window')),
  parent_job_id TEXT REFERENCES v34_learning_jobs(job_id) ON DELETE RESTRICT,
  session_job_id TEXT REFERENCES v34_learning_jobs(job_id) ON DELETE RESTRICT,
  batch_id TEXT,
  source TEXT CHECK(source IN ('codex','agy','orca','patrick_work')),
  session_id TEXT,
  project_id TEXT,
  backend_kind TEXT CHECK(backend_kind IN ('codex','agy','unknown')),
  canonical_key TEXT,
  status TEXT NOT NULL CHECK(status IN ('active','running','paused','paused_by_user_phrase','paused_quota','paused_quota_unknown','paused_login','paused_storage_error','paused_truncation','excluded','completed','cancelled','failed')),
  paused_reason TEXT,
  time_reliability TEXT CHECK(time_reliability IN ('exact','index_lag','mtime_fallback','undated')),
  untrusted_taint_epoch INTEGER NOT NULL DEFAULT 0 CHECK(untrusted_taint_epoch >= 0),
  consent_receipt_json TEXT CHECK(consent_receipt_json IS NULL OR json_valid(consent_receipt_json)),
  engine_profile TEXT CHECK(engine_profile IN ('s2','s8_hybrid')),
  max_calls INTEGER CHECK(max_calls IS NULL OR max_calls >= 0),
  calls_used INTEGER NOT NULL DEFAULT 0 CHECK(calls_used >= 0),
  masked_count INTEGER NOT NULL DEFAULT 0 CHECK(masked_count >= 0),
  generation_epoch INTEGER NOT NULL DEFAULT 0 CHECK(generation_epoch >= 0),
  window_idx INTEGER CHECK(window_idx IS NULL OR window_idx >= 0),
  split_gen INTEGER CHECK(split_gen IS NULL OR split_gen >= 0),
  sub_window_idx INTEGER CHECK(sub_window_idx IS NULL OR sub_window_idx >= 0),
  stage TEXT CHECK(stage IN ('s1','s2','s2_supp')),
  batch_slice_idx INTEGER CHECK(batch_slice_idx IS NULL OR batch_slice_idx >= 0),
  delivery_state TEXT CHECK(delivery_state IN ('pending','sending','completed','delivery_unknown','superseded_truncated','skipped')),
  transport_cap_bytes INTEGER CHECK(transport_cap_bytes IS NULL OR transport_cap_bytes > 0),
  staged_json TEXT CHECK(staged_json IS NULL OR json_valid(staged_json)),
  sent_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(
    (row_kind='session' AND job_id='s:'||source||':'||session_id AND parent_job_id IS NULL AND session_job_id IS NULL AND source IS NOT NULL AND session_id IS NOT NULL AND backend_kind IS NOT NULL AND time_reliability IS NOT NULL AND batch_id IS NULL AND window_idx IS NULL AND delivery_state IS NULL) OR
    (row_kind='batch' AND job_id='b:'||batch_id AND parent_job_id IS NULL AND session_job_id IS NULL AND batch_id IS NOT NULL AND consent_receipt_json IS NOT NULL AND engine_profile IS NOT NULL AND max_calls IS NOT NULL AND calls_used<=max_calls AND window_idx IS NULL AND delivery_state IS NULL) OR
    (row_kind='window' AND job_id LIKE 'w:%' AND parent_job_id='b:'||batch_id AND session_job_id='s:'||source||':'||session_id AND batch_id IS NOT NULL AND source IS NOT NULL AND session_id IS NOT NULL AND window_idx IS NOT NULL AND split_gen IS NOT NULL AND sub_window_idx IS NOT NULL AND stage IS NOT NULL AND batch_slice_idx IS NOT NULL AND delivery_state IS NOT NULL)
  )
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_jobs_session ON v34_learning_jobs(source, session_id) WHERE row_kind='session';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_jobs_batch ON v34_learning_jobs(batch_id) WHERE row_kind='batch';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_jobs_window ON v34_learning_jobs(batch_id, source, session_id, window_idx, split_gen, sub_window_idx, stage, batch_slice_idx) WHERE row_kind='window';
CREATE INDEX IF NOT EXISTS ix_v34_jobs_sending ON v34_learning_jobs(delivery_state, batch_id) WHERE row_kind='window' AND delivery_state IN ('pending','sending','delivery_unknown');
CREATE TRIGGER IF NOT EXISTS trg_v34_jobs_no_rekind BEFORE UPDATE OF row_kind ON v34_learning_jobs
BEGIN SELECT RAISE(ABORT, 'V34_IMMUTABLE_ROW_KIND'); END;

CREATE TABLE IF NOT EXISTS v34_rules (
  rule_id TEXT PRIMARY KEY,
  entry_kind TEXT NOT NULL CHECK(entry_kind IN ('rule','case','fp_quarantine','rule_ref')),
  batch_job_id TEXT REFERENCES v34_learning_jobs(job_id) ON DELETE RESTRICT,
  parent_rule_id TEXT REFERENCES v34_rules(rule_id) ON DELETE RESTRICT,
  chat_session_id TEXT,
  category TEXT CHECK(category IN ('preference','fact','standard','constraint')),
  scope TEXT CHECK(scope IN ('project','global')),
  project_id TEXT,
  topic TEXT,
  statement TEXT NOT NULL,
  trigger_when TEXT,
  exceptions TEXT,
  rationale TEXT,
  verbatim_quote_masked TEXT,
  risk_tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(risk_tags_json)),
  required_perms_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(required_perms_json)),
  risk_tier TEXT NOT NULL CHECK(risk_tier IN ('low','high','critical','blocked')),
  status TEXT NOT NULL,
  semantic_version INTEGER NOT NULL DEFAULT 1 CHECK(semantic_version >= 1),
  state_rev INTEGER NOT NULL DEFAULT 1 CHECK(state_rev >= 1),
  content_hash TEXT NOT NULL,
  blocked_from_auto INTEGER NOT NULL DEFAULT 0 CHECK(blocked_from_auto IN (0,1)),
  user_edited INTEGER NOT NULL DEFAULT 0 CHECK(user_edited IN (0,1)),
  consecutive_only_once INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_only_once >= 0),
  consecutive_rejects INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_rejects >= 0),
  fp_tier TEXT CHECK(fp_tier IN ('hard_blocked_secret','reviewable')),
  evidence_ptr_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_ptr_json)),
  last_used_at INTEGER,
  last_30d_review_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(batch_job_id IS NULL OR batch_job_id LIKE 'b:%'),
  CHECK(
    (entry_kind='rule' AND status IN ('active','reference_only','pending_review','conflict','disabled','forgotten') AND category IS NOT NULL AND scope IS NOT NULL AND (scope='global' OR project_id IS NOT NULL) AND risk_tier IN ('low','high','critical') AND fp_tier IS NULL AND chat_session_id IS NULL AND parent_rule_id IS NULL) OR
    (entry_kind='case' AND status='case_only' AND blocked_from_auto=1 AND risk_tier='blocked' AND fp_tier IS NULL AND chat_session_id IS NULL AND parent_rule_id IS NULL) OR
    (entry_kind='fp_quarantine' AND status IN ('fp_pending','fp_resolved','fp_blocked') AND blocked_from_auto=1 AND risk_tier='blocked' AND fp_tier IS NOT NULL AND length(content_hash)=64 AND NOT (fp_tier='hard_blocked_secret' AND status='fp_resolved') AND chat_session_id IS NULL) OR
    (entry_kind='rule_ref' AND status='ref_only' AND blocked_from_auto=1 AND risk_tier='blocked' AND parent_rule_id IS NOT NULL AND chat_session_id IS NOT NULL AND fp_tier IS NULL)
  )
) STRICT;
CREATE INDEX IF NOT EXISTS ix_v34_rules_autoreply ON v34_rules(scope, project_id, risk_tier) WHERE entry_kind='rule' AND status='active';
CREATE INDEX IF NOT EXISTS ix_v34_rules_fp_queue ON v34_rules(status, fp_tier, created_at) WHERE entry_kind='fp_quarantine';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_rules_ref ON v34_rules(parent_rule_id, chat_session_id) WHERE entry_kind='rule_ref';
CREATE INDEX IF NOT EXISTS ix_v34_rules_ref_chat ON v34_rules(chat_session_id) WHERE entry_kind='rule_ref';
CREATE INDEX IF NOT EXISTS ix_v34_rules_project_status ON v34_rules(project_id, status) WHERE entry_kind='rule';
CREATE TRIGGER IF NOT EXISTS trg_v34_rules_guard_update BEFORE UPDATE ON v34_rules
BEGIN
  SELECT CASE
    WHEN NEW.entry_kind != OLD.entry_kind THEN RAISE(ABORT, 'V34_IMMUTABLE_ENTRY_KIND')
    WHEN OLD.entry_kind='rule' AND OLD.status='forgotten' AND NEW.status!='forgotten' THEN RAISE(ABORT, 'V34_FORGOTTEN_TERMINAL')
    WHEN OLD.entry_kind='rule' AND NEW.state_rev < OLD.state_rev THEN RAISE(ABORT, 'V34_STATE_REV_MONOTONIC')
    WHEN OLD.entry_kind='rule' AND NEW.semantic_version < OLD.semantic_version THEN RAISE(ABORT, 'V34_SEMVER_MONOTONIC')
    WHEN OLD.entry_kind='rule' AND OLD.scope='project' AND NEW.scope='global' AND NOT (NEW.status='pending_review' AND NEW.semantic_version>OLD.semantic_version AND NEW.state_rev>OLD.state_rev AND NEW.blocked_from_auto=1) THEN RAISE(ABORT, 'V34_SILENT_SCOPE_ESCALATION')
    WHEN OLD.entry_kind='fp_quarantine' AND OLD.fp_tier='hard_blocked_secret' AND NEW.fp_tier!='hard_blocked_secret' THEN RAISE(ABORT, 'V34_SECRET_TIER_IMMUTABLE')
  END;
END;

CREATE TABLE IF NOT EXISTS v34_confirmations (
  conf_id TEXT PRIMARY KEY,
  conf_kind TEXT NOT NULL CHECK(conf_kind IN ('rule_version','only_once')),
  rule_id TEXT REFERENCES v34_rules(rule_id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL,
  rule_version INTEGER CHECK(rule_version IS NULL OR rule_version >= 1),
  state_rev_at_decision INTEGER CHECK(state_rev_at_decision IS NULL OR state_rev_at_decision >= 1),
  source TEXT,
  session_id TEXT,
  message_id TEXT,
  action_params_hash TEXT CHECK(action_params_hash IS NULL OR length(action_params_hash)=64),
  approval_nonce TEXT,
  perm_points_json TEXT CHECK(perm_points_json IS NULL OR json_valid(perm_points_json)),
  decision TEXT NOT NULL CHECK(decision IN ('pending','approved','rejected','deferred','timed_out','revoked')),
  status TEXT NOT NULL,
  expires_at INTEGER,
  consumed_at INTEGER,
  decided_at INTEGER,
  CHECK(
    (conf_kind='rule_version' AND rule_id IS NOT NULL AND rule_version IS NOT NULL AND state_rev_at_decision IS NOT NULL AND status IN ('standing','revoked') AND (decision='approved' OR status='revoked') AND expires_at IS NULL AND consumed_at IS NULL AND action_params_hash IS NULL AND approval_nonce IS NULL) OR
    (conf_kind='only_once' AND source IS NOT NULL AND session_id IS NOT NULL AND message_id IS NOT NULL AND action_params_hash IS NOT NULL AND approval_nonce IS NOT NULL AND perm_points_json IS NOT NULL AND expires_at IS NOT NULL AND status IN ('pending','approved','consumed','expired','rejected') AND (status!='consumed' OR consumed_at IS NOT NULL) AND (status NOT IN ('approved','consumed') OR decision='approved'))
  )
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_conf_rule_ver ON v34_confirmations(rule_id, project_id, rule_version) WHERE conf_kind='rule_version';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_conf_only_once ON v34_confirmations(source, session_id, message_id, action_params_hash) WHERE conf_kind='only_once';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_conf_nonce ON v34_confirmations(approval_nonce) WHERE approval_nonce IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_v34_conf_standing ON v34_confirmations(rule_id, project_id, rule_version) WHERE conf_kind='rule_version' AND decision='approved' AND status='standing';
CREATE TRIGGER IF NOT EXISTS trg_v34_conf_guard_update BEFORE UPDATE ON v34_confirmations
BEGIN
  SELECT CASE
    WHEN NEW.conf_kind != OLD.conf_kind THEN RAISE(ABORT, 'V34_IMMUTABLE_CONF_KIND')
    WHEN OLD.conf_kind='only_once' AND OLD.status='consumed' THEN RAISE(ABORT, 'V34_CONSUMED_TERMINAL')
    WHEN OLD.conf_kind='only_once' AND NEW.action_params_hash != OLD.action_params_hash THEN RAISE(ABORT, 'V34_IMMUTABLE_PARAMS_HASH')
    WHEN OLD.conf_kind='rule_version' AND OLD.status='standing' AND (NEW.rule_id IS NOT OLD.rule_id OR NEW.project_id IS NOT OLD.project_id OR NEW.rule_version IS NOT OLD.rule_version OR (NEW.status='standing' AND NEW.state_rev_at_decision != OLD.state_rev_at_decision)) THEN RAISE(ABORT, 'V34_STANDING_CONF_IMMUTABLE')
    WHEN OLD.conf_kind='rule_version' AND NEW.decision='approved' AND NEW.status='standing' AND (OLD.decision!='approved' OR OLD.status!='standing') AND NEW.state_rev_at_decision <= OLD.state_rev_at_decision THEN RAISE(ABORT, 'V34_STALE_REAPPROVAL')
  END;
END;
CREATE TRIGGER IF NOT EXISTS trg_v34_conf_no_delete BEFORE DELETE ON v34_confirmations
BEGIN SELECT RAISE(ABORT, 'V34_CONFIRMATIONS_PROTECTED'); END;

CREATE TABLE IF NOT EXISTS v34_guard_ledger (
  ledger_id TEXT PRIMARY KEY,
  entry_kind TEXT NOT NULL CHECK(entry_kind IN ('state','perm','quota','target','fp','exclusion')),
  entry_key TEXT,
  perm_key TEXT CHECK(perm_key IS NULL OR perm_key IN ('write_file','move_to_trash','delete_permanent','exec_command','push_deploy','external_send','account_security','payment_billing')),
  scope_key TEXT,
  target_hash TEXT CHECK(target_hash IS NULL OR length(target_hash)=64),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  int_value INTEGER NOT NULL DEFAULT 0,
  text_value TEXT,
  ttl_mode TEXT CHECK(ttl_mode IN ('session','24h','7d','persistent')),
  granted_app_session_id TEXT,
  expires_at_wall INTEGER,
  boot_id TEXT,
  strong_confirmed_at INTEGER,
  ts_wall INTEGER,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK(file_count >= 0),
  byte_count INTEGER NOT NULL DEFAULT 0 CHECK(byte_count >= 0),
  amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(amount_minor >= 0),
  currency TEXT,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
  unresolved INTEGER NOT NULL DEFAULT 0 CHECK(unresolved IN (0,1)),
  meta_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(meta_json)),
  first_seen_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK(
    (entry_kind='state' AND entry_key IS NOT NULL) OR
    (entry_kind='perm' AND perm_key IS NOT NULL AND ttl_mode IS NOT NULL) OR
    (entry_kind='quota' AND perm_key IS NOT NULL AND ts_wall IS NOT NULL AND file_count>=0 AND byte_count>=0 AND amount_minor>=0) OR
    (entry_kind='target' AND perm_key IS NOT NULL AND scope_key IS NOT NULL AND target_hash IS NOT NULL AND first_seen_at IS NOT NULL) OR
    (entry_kind='fp' AND target_hash IS NOT NULL) OR
    (entry_kind='exclusion' AND entry_key IS NOT NULL AND text_value IS NOT NULL)
  )
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_state ON v34_guard_ledger(entry_key) WHERE entry_kind='state';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_perm ON v34_guard_ledger(perm_key) WHERE entry_kind='perm';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_target ON v34_guard_ledger(perm_key, scope_key, target_hash) WHERE entry_kind='target';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_fp ON v34_guard_ledger(target_hash) WHERE entry_kind='fp';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_excl ON v34_guard_ledger(entry_key) WHERE entry_kind='exclusion';
CREATE INDEX IF NOT EXISTS ix_v34_guard_quota_win ON v34_guard_ledger(perm_key, ts_wall) WHERE entry_kind='quota';
CREATE INDEX IF NOT EXISTS ix_v34_guard_quota_ts ON v34_guard_ledger(ts_wall) WHERE entry_kind='quota';
CREATE TRIGGER IF NOT EXISTS trg_v34_guard_no_rekind BEFORE UPDATE OF entry_kind ON v34_guard_ledger
BEGIN SELECT RAISE(ABORT, 'V34_IMMUTABLE_GUARD_KIND'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_guard_no_delete BEFORE DELETE ON v34_guard_ledger
WHEN OLD.entry_kind IN ('state','perm','quota','target','fp')
BEGIN SELECT RAISE(ABORT, 'V34_GUARD_LEDGER_PROTECTED'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_guard_quota_immutable BEFORE UPDATE ON v34_guard_ledger
WHEN OLD.entry_kind='quota' AND (NEW.file_count!=OLD.file_count OR NEW.byte_count!=OLD.byte_count OR NEW.amount_minor!=OLD.amount_minor OR NEW.ts_wall!=OLD.ts_wall OR NEW.perm_key!=OLD.perm_key OR NEW.entry_kind!=OLD.entry_kind OR NEW.revoked<OLD.revoked OR NEW.currency IS NOT OLD.currency)
BEGIN SELECT RAISE(ABORT, 'V34_QUOTA_IMMUTABLE'); END;

CREATE TABLE IF NOT EXISTS v34_audit_logs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_ver INTEGER NOT NULL DEFAULT 1 CHECK(schema_ver = 1),
  ts_wall INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  rule_id TEXT,
  rule_version INTEGER,
  project_id TEXT,
  perm_points_json TEXT NOT NULL CHECK(json_valid(perm_points_json)),
  risk_tier TEXT NOT NULL CHECK(risk_tier IN ('none','low','high','critical')),
  decision TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(actor IN ('system','owner','auto_reply','migration','purge')),
  redacted_summary TEXT NOT NULL,
  prev_hash TEXT NOT NULL CHECK(length(prev_hash)=64),
  entry_hash TEXT NOT NULL CHECK(length(entry_hash)=64),
  mac_tag TEXT
) STRICT;
CREATE TRIGGER IF NOT EXISTS trg_v34_audit_no_update BEFORE UPDATE ON v34_audit_logs
BEGIN SELECT RAISE(ABORT, 'V34_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_audit_no_delete BEFORE DELETE ON v34_audit_logs
BEGIN SELECT RAISE(ABORT, 'V34_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_audit_chain_insert BEFORE INSERT ON v34_audit_logs
BEGIN
  SELECT CASE
    WHEN NEW.seq IS NOT NULL AND NEW.seq <= COALESCE((SELECT seq FROM v34_audit_logs ORDER BY seq DESC LIMIT 1), 0)
      THEN RAISE(ABORT, 'V34_AUDIT_SEQ_REGRESSION')
    WHEN (SELECT entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1) IS NULL
         AND NEW.prev_hash != '0000000000000000000000000000000000000000000000000000000000000000'
      THEN RAISE(ABORT, 'V34_AUDIT_GENESIS_INVALID')
    WHEN (SELECT entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1) IS NOT NULL
         AND NEW.prev_hash != (SELECT entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1)
      THEN RAISE(ABORT, 'V34_AUDIT_CHAIN_BROKEN')
  END;
END;
`;

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

export function hmacSha256Hex(key, domain, input) {
  return createHmac("sha256", key).update(`${domain}\0`).update(input).digest("hex");
}

// Strict JSON parser rejecting duplicate keys at any nesting depth and trailing
// garbage. Optionally strips exactly one complete ```json ... ``` fence for AGY.
export function parseStrictJson(raw, { allowJsonFence = false } = {}) {
  if (typeof raw !== "string") throw new SyntaxError("JSON input must be a string");
  let src = raw.trim();
  if (allowJsonFence) {
    const fenced = src.match(/^```json\s*\r?\n([\s\S]*?)\r?\n```$/);
    if (fenced) src = fenced[1].trim();
    else if (src.includes("```")) throw new SyntaxError("Unexpected markdown fence");
  }
  if (!src) throw new SyntaxError("Empty JSON input");
  let i = 0;
  const skipWs = () => {
    while (i < src.length && (src[i] === " " || src[i] === "\t" || src[i] === "\r" || src[i] === "\n")) i++;
  };
  function readString() {
    if (src[i] !== '"') throw new SyntaxError(`Expected string at ${i}`);
    const start = i++;
    while (i < src.length) {
      const ch = src[i++];
      if (ch === "\\") {
        if (i >= src.length) throw new SyntaxError("Unterminated escape");
        i++;
      } else if (ch === '"') {
        return JSON.parse(src.slice(start, i));
      } else if (ch.charCodeAt(0) < 0x20) {
        throw new SyntaxError(`Unescaped control char at ${i - 1}`);
      }
    }
    throw new SyntaxError("Unterminated string");
  }
  function readValue(depth) {
    if (depth > 64) throw new SyntaxError("JSON nesting too deep");
    skipWs();
    if (i >= src.length) throw new SyntaxError("Unexpected end of JSON");
    const ch = src[i];
    if (ch === '"') return readString();
    if (ch === "{") {
      i++;
      skipWs();
      const obj = {};
      const seen = new Set();
      if (src[i] === "}") {
        i++;
        return obj;
      }
      while (true) {
        skipWs();
        const key = readString();
        if (seen.has(key)) throw new SyntaxError(`Duplicate JSON key: ${key}`);
        if (key === "__proto__" || key === "constructor" || key === "prototype")
          throw new SyntaxError(`Forbidden JSON key: ${key}`);
        seen.add(key);
        skipWs();
        if (src[i++] !== ":") throw new SyntaxError(`Expected ':' at ${i - 1}`);
        obj[key] = readValue(depth + 1);
        skipWs();
        const sepChar = src[i++];
        if (sepChar === "}") return obj;
        if (sepChar !== ",") throw new SyntaxError(`Expected ',' or '}' at ${i - 1}`);
      }
    }
    if (ch === "[") {
      i++;
      skipWs();
      const arr = [];
      if (src[i] === "]") {
        i++;
        return arr;
      }
      while (true) {
        arr.push(readValue(depth + 1));
        skipWs();
        const sepChar = src[i++];
        if (sepChar === "]") return arr;
        if (sepChar !== ",") throw new SyntaxError(`Expected ',' or ']' at ${i - 1}`);
      }
    }
    if (ch === "t" && src.startsWith("true", i)) { i += 4; return true; }
    if (ch === "f" && src.startsWith("false", i)) { i += 5; return false; }
    if (ch === "n" && src.startsWith("null", i)) { i += 4; return null; }
    const num = src.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (num) {
      i += num[0].length;
      const val = Number(num[0]);
      if (!Number.isFinite(val)) throw new SyntaxError("Non-finite JSON number");
      return val;
    }
    throw new SyntaxError(`Unexpected token at ${i}`);
  }
  const value = readValue(0);
  skipWs();
  if (i !== src.length) throw new SyntaxError(`Trailing content at ${i}`);
  return value;
}

// RFC 8785 (JCS)-compatible deterministic serialization.
export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Non-finite number in canonicalJson");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalJson(v === undefined ? null : v)).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return "{" + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",") + "}";
  }
  throw new TypeError(`Unsupported type in canonicalJson: ${typeof value}`);
}

export function computeAuditEntryHash(entry) {
  return sha256Hex(
    canonicalJson({
      schema_ver: 1,
      seq: entry.seq,
      ts_wall: entry.ts_wall,
      event_type: entry.event_type,
      rule_id: entry.rule_id ?? null,
      rule_version: entry.rule_version ?? null,
      project_id: entry.project_id ?? null,
      perm_points_json: entry.perm_points_json,
      risk_tier: entry.risk_tier,
      decision: entry.decision,
      actor: entry.actor,
      redacted_summary: entry.redacted_summary,
      prev_hash: entry.prev_hash,
    }),
  );
}

export function computeAuditAnchorMac(hmacKey, anchor) {
  return hmacSha256Hex(
    hmacKey,
    "patrick-v34-audit-anchor",
    canonicalJson({ seq: anchor.seq, prev_hash: anchor.prev_hash }),
  );
}

export function verifyAuditChain(rows, { anchor = null, keychainAnchor = null, hmacKey = null } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    if (keychainAnchor && keychainAnchor.seq > 0)
      return { ok: false, reason: "AUDIT_TRUNCATED_ALL_ROWS", head: null };
    return { ok: true, reason: "empty", head: null };
  }
  if (anchor === null && (rows[0].prev_hash !== GENESIS_HASH || (keychainAnchor && keychainAnchor.seq > 0)))
    return { ok: false, reason: "MISSING_AUDIT_ANCHOR", head: null };
  const expectedFirstSeq = anchor ? anchor.seq : null;
  const expectedFirstPrev = anchor ? anchor.prev_hash : GENESIS_HASH;
  if (expectedFirstSeq !== null && rows[0].seq !== expectedFirstSeq)
    return { ok: false, reason: "ANCHOR_SEQ_MISMATCH", head: null };
  if (rows[0].prev_hash !== expectedFirstPrev)
    return { ok: false, reason: "ANCHOR_PREV_HASH_MISMATCH", head: null };
  if (keychainAnchor && hmacKey && anchor) {
    const expectedMac = computeAuditAnchorMac(hmacKey, anchor);
    if (keychainAnchor.mac !== expectedMac || keychainAnchor.seq !== anchor.seq)
      return { ok: false, reason: "KEYCHAIN_ANCHOR_MISMATCH", head: null };
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (i > 0) {
      if (!(row.seq > rows[i - 1].seq))
        return { ok: false, reason: `SEQ_NOT_MONOTONIC:${row.seq}`, head: null };
      if (row.prev_hash !== rows[i - 1].entry_hash)
        return { ok: false, reason: `CHAIN_BROKEN:${row.seq}`, head: null };
    }
    const recomputed = computeAuditEntryHash(row);
    if (row.entry_hash !== recomputed)
      return { ok: false, reason: `HASH_MISMATCH:${row.seq}`, head: null };
  }
  const tail = rows[rows.length - 1];
  return { ok: true, reason: "ok", head: { seq: tail.seq, entry_hash: tail.entry_hash } };
}

export function normalizeFsPath(p) {
  return resolve(String(p || "")).normalize("NFC").toLowerCase();
}

export function pathMatchesBoundary(targetPath, exclPath) {
  const normTarget = normalizeFsPath(targetPath);
  const normExcl = normalizeFsPath(exclPath);
  if (!normTarget || !normExcl) return false;
  if (normTarget === normExcl) return true;
  const prefix = normExcl.endsWith(sep) ? normExcl : normExcl + sep;
  return normTarget.startsWith(prefix);
}

export function isExclusionGateOpen(config) {
  return Number(config?.exclusion_list_confirmed) === 1;
}

export function assertExclusionConfirmed(config) {
  if (!isExclusionGateOpen(config)) {
    const err = new Error("EXCLUSION_CONFIRM_REQUIRED: 请先确认禁学敏感目录与会话清单后再开启在线学习");
    err.code = "EXCLUSION_CONFIRM_REQUIRED";
    throw err;
  }
}

export function resolveV34DataDir({ appDataDir, legacyUserDataDir, env = process.env }) {
  const override = env.PATRICK_V34_HOME || env.PATRICK_V3_HOME;
  if (override) {
    return {
      userDataDir: override,
      legacyDir: env.PATRICK_LEGACY_HOME || "",
      isolatedSibling: false,
    };
  }
  return {
    userDataDir: join(appDataDir, "PAtrick-v3.4"),
    legacyDir: legacyUserDataDir || join(appDataDir, "PAtrick"),
    isolatedSibling: true,
  };
}

function readRegularBounded(filePath, maxBytes = 8 * 1024 * 1024) {
  const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes)
      throw Object.assign(new Error("LEGACY_FILE_UNSAFE_OR_TOO_LARGE"), { code: "LEGACY_FILE_UNSAFE" });
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function importLegacyExclusionsReadOnly({
  legacyDir,
  expectedAlgo = "sha256",
  expectedNormVer = "v3.4-nfc",
  maxFiles = 200,
} = {}) {
  const result = {
    importedPaths: [],
    unresolvedPaths: [],
    importedFingerprints: [],
    fingerprintMismatch: false,
    warnings: [],
    memoryTextImported: 0,
  };
  if (!legacyDir || !isAbsolute(legacyDir)) return result;
  let rootStat;
  try {
    rootStat = lstatSync(legacyDir);
    if (!rootStat.isDirectory()) return result;
  } catch {
    return result;
  }
  // Never import memory bodies; only inspect read-only SQLite events/exclusions
  // or legacy JSON exclusion lists with O_NOFOLLOW + query_only + trusted_schema=OFF.
  const dbPath = join(legacyDir, "events.db");
  try {
    const st = lstatSync(dbPath);
    if (st.isFile() && st.nlink === 1 && st.size <= 256 * 1024 * 1024) {
      const legacyDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        legacyDb.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
        const hasExcl = legacyDb
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='learning_exclusions'")
          .get();
        if (hasExcl) {
          for (const row of legacyDb.prepare("SELECT value_norm FROM learning_exclusions LIMIT 500").all()) {
            const p = String(row.value_norm || "");
            if (!p) continue;
            try {
              const real = realpathSync(p);
              result.importedPaths.push({ path: real.normalize("NFC"), unresolved: 0 });
            } catch {
              result.unresolvedPaths.push({ path: p.normalize("NFC"), unresolved: 1 });
            }
          }
        }
        const hasFp = legacyDb
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='suppressed_fingerprints'")
          .get();
        if (hasFp) {
          for (const row of legacyDb.prepare("SELECT fp_hash, algo, norm_ver FROM suppressed_fingerprints LIMIT 2000").all()) {
            if (row.algo !== expectedAlgo || row.norm_ver !== expectedNormVer) {
              result.fingerprintMismatch = true;
              continue;
            }
            if (/^[a-f0-9]{64}$/.test(String(row.fp_hash || "")))
              result.importedFingerprints.push({ fp_hash: row.fp_hash, algo: row.algo, norm_ver: row.norm_ver });
          }
        }
      } finally {
        legacyDb.close();
      }
    }
  } catch (e) {
    result.warnings.push(`LEGACY_DB_SKIPPED:${e.code || e.message}`);
  }
  const jsonFile = join(legacyDir, "learning-exclusions.json");
  try {
    const raw = readRegularBounded(jsonFile);
    const parsed = parseStrictJson(raw.toString("utf8"));
    const paths = Array.isArray(parsed?.paths) ? parsed.paths.slice(0, maxFiles) : [];
    for (const rawPath of paths) {
      if (typeof rawPath !== "string" || !rawPath.trim()) continue;
      try {
        const real = realpathSync(rawPath);
        result.importedPaths.push({ path: real.normalize("NFC"), unresolved: 0 });
      } catch {
        result.unresolvedPaths.push({ path: rawPath.normalize("NFC"), unresolved: 1 });
      }
    }
    if (Array.isArray(parsed?.fingerprints) && parsed.fingerprints.length) {
      if (parsed.fpAlgo !== expectedAlgo || parsed.fpNormVer !== expectedNormVer) {
        result.fingerprintMismatch = true;
      } else {
        for (const h of parsed.fingerprints.slice(0, 2000)) {
          if (typeof h === "string" && /^[a-f0-9]{64}$/.test(h))
            result.importedFingerprints.push({ fp_hash: h, algo: expectedAlgo, norm_ver: expectedNormVer });
        }
      }
    }
  } catch (e) {
    if (e.code !== "ENOENT") result.warnings.push(`LEGACY_JSON_SKIPPED:${e.code || e.message}`);
  }
  if (result.fingerprintMismatch)
    result.warnings.push("旧版指纹算法或归一化版本不一致，无法直接复用，请重新勾选敏感目录或会话");
  return result;
}

const RULE_FILE_CANDIDATES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "CODEX.md", ".cursorrules"];

export function detectLegacyCoexistence({ legacyDir, projectRoots = [], maxEntries = 200 } = {}) {
  const findings = {
    legacyDirExists: false,
    legacyDir: legacyDir || "",
    legacySizeBytes: 0,
    projectRuleFiles: [],
    revertInstructions: "如需退回旧版，退出 PAtrick V3.4 后重新打开旧版应用即可（两者数据目录同级隔离、互不覆写）。",
  };
  if (legacyDir && isAbsolute(legacyDir)) {
    try {
      const st = lstatSync(legacyDir);
      if (st.isDirectory()) {
        findings.legacyDirExists = true;
        let walked = 0;
        const measure = (dir) => {
          if (walked >= maxEntries) return;
          for (const ent of readdirSync(dir, { withFileTypes: true })) {
            if (++walked > maxEntries) return;
            const full = join(dir, ent.name);
            if (ent.isSymbolicLink()) continue;
            try {
              const s = lstatSync(full);
              if (s.isFile()) findings.legacySizeBytes += s.size;
              else if (s.isDirectory()) measure(full);
            } catch {
              /* ignore unreadable entry */
            }
          }
        };
        measure(legacyDir);
      }
    } catch {
      /* legacy dir missing */
    }
  }
  for (const root of projectRoots.slice(0, 20)) {
    if (typeof root !== "string" || !isAbsolute(root)) continue;
    for (const rel of RULE_FILE_CANDIDATES) {
      const candidate = join(root, rel);
      try {
        const s = lstatSync(candidate);
        if (s.isFile() && !s.isSymbolicLink())
          findings.projectRuleFiles.push({ projectRoot: root, file: candidate, sizeBytes: s.size });
      } catch {
        /* absent */
      }
    }
  }
  return findings;
}

const BIDI_RE = /[\u202A-\u202E\u2066-\u2069]/g;
export function sanitizeRuleMarkdown(text) {
  return String(text ?? "")
    .replace(BIDI_RE, "")
    .replace(/\r\n/g, "\n")
    .replace(/^---$/gm, "\\---")
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/gi, "[远端图片已阻断: $1]")
    .replace(/\[([^\]]*)\]\((?:javascript|data|file|vscode|cursor|orca):[^)]*\)/gi, "$1")
    .replace(/<(script|iframe|img|svg|object|embed|style|link|meta)[^>]*>/gi, (m) => m.replace(/</g, "&lt;").replace(/>/g, "&gt;"))
    .replace(/!!(?:js\/function|python\/object|yaml\/merge)/gi, "[blocked-tag]");
}

function escapeYamlScalar(value) {
  return JSON.stringify(
    String(value ?? "")
      .replace(BIDI_RE, "")
      .replace(/[\r\n]+/g, " "),
  );
}

export function renderRuleMarkdown(rule) {
  const safeId = String(rule.rule_id || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  const lines = [
    "---",
    `rule_id: ${escapeYamlScalar(safeId)}`,
    `semantic_version: ${Number(rule.semantic_version || 1)}`,
    `status: ${escapeYamlScalar(rule.status)}`,
    `category: ${escapeYamlScalar(rule.category)}`,
    `scope: ${escapeYamlScalar(rule.scope)}`,
    `project_id: ${escapeYamlScalar(rule.project_id || "")}`,
    `risk_tier: ${escapeYamlScalar(rule.risk_tier)}`,
    "---",
    "",
    `# ${sanitizeRuleMarkdown(rule.topic || safeId)}`,
    "",
    sanitizeRuleMarkdown(rule.statement),
    "",
  ];
  if (rule.trigger_when) lines.push(`## 触发时机\n${sanitizeRuleMarkdown(rule.trigger_when)}\n`);
  if (rule.exceptions) lines.push(`## 例外\n${sanitizeRuleMarkdown(rule.exceptions)}\n`);
  if (rule.rationale) lines.push(`## 依据\n${sanitizeRuleMarkdown(rule.rationale)}\n`);
  if (rule.verbatim_quote_masked) lines.push(`## 脱敏引文\n> ${sanitizeRuleMarkdown(rule.verbatim_quote_masked).replace(/\n/g, "\n> ")}\n`);
  return lines.join("\n");
}

function fsyncDir(dirPath) {
  const fd = openSync(dirPath, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function mirrorFileName(ruleId) {
  const safe = String(ruleId || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!safe) throw new Error("INVALID_RULE_ID");
  return `${safe}.md`;
}

export function exportRuleMirror(dir, rule) {
  const mirrorDir = join(dir, "workspace", "v34-rules");
  mkdirSync(mirrorDir, { recursive: true, mode: 0o700 });
  const target = join(mirrorDir, mirrorFileName(rule.rule_id));
  const content = renderRuleMarkdown(rule);
  const bytes = Buffer.from(content, "utf8");
  const mirrorHash = sha256Hex(bytes);
  const tmp = join(mirrorDir, `.${basename(target)}.${randomUUID()}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw e;
  }
  closeSync(fd);
  renameSync(tmp, target);
  fsyncDir(dirname(target));
  return { path: target, mirrorHash, bytes: bytes.length };
}

export function detectMirrorDiff(dir, rule) {
  const target = join(dir, "workspace", "v34-rules", mirrorFileName(rule.rule_id));
  let ptr;
  try {
    ptr = typeof rule.evidence_ptr_json === "string" ? JSON.parse(rule.evidence_ptr_json || "{}") : rule.evidence_ptr_json || {};
  } catch {
    ptr = {};
  }
  const lastMirrorHash = ptr.mirror_hash || "";
  try {
    const raw = readRegularBounded(target, 2 * 1024 * 1024);
    const diskHash = sha256Hex(raw);
    if (!lastMirrorHash) return { state: "needs_export", diskHash, path: target };
    if (diskHash !== lastMirrorHash)
      return { state: "user_edited", diskHash, lastMirrorHash, content: raw.toString("utf8"), path: target };
    return { state: "synced", diskHash, path: target };
  } catch (e) {
    if (e.code === "ENOENT") return { state: "needs_export", diskHash: "", path: target };
    return { state: "error", error: e.code || e.message, path: target };
  }
}

export function validatePathOutsideUserData(target, userDataDir) {
  const rel = relative(normalizeFsPath(userDataDir), normalizeFsPath(target));
  return rel.startsWith("..") || isAbsolute(rel);
}
