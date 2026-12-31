// V3.4 6-step acyclic linear auto-reply gateway:
//   (1) priority / project scope / terminal rule status
//   (2) structured tool-payload 8-permission classifier + sync/persisted taint lock
//   (3) activation mode (confirm_first_use | auto_apply) + atomic confirmation + only_once JCS
//   (4) high-risk master flag + TTL / clock rollback / boot_id + rolling caps + circuit breaker
//   (5) direct & indirect secret output guard (never bypassed by only_once)
//   (6) write-before-act audit chain + final synchronous generation_epoch fence
// Zero `electron` imports.
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { canonicalJson, sha256Hex } from "./v34-clean-slate.mjs";

export const ENABLE_HIGH_RISK_AUTO_REPLY = false;
export const PERM_KEYS = Object.freeze([
  "write_file",
  "move_to_trash",
  "delete_permanent",
  "exec_command",
  "push_deploy",
  "external_send",
  "account_security",
  "payment_billing",
]);
export const HIGH_RISK_PERMS = new Set([
  "delete_permanent",
  "exec_command",
  "push_deploy",
  "external_send",
  "account_security",
  "payment_billing",
]);
export const CRITICAL_PERMS = new Set(["account_security", "payment_billing"]);
export const TRASH_LIMITS = Object.freeze({
  singleFileBytes: 50 * 1024 * 1024,
  singleCallBytes: 200 * 1024 * 1024,
  singleCallItems: 50,
  window10mBytes: 500 * 1024 * 1024,
  window10mItems: 150,
});
export const CLOCK_ROLLBACK_MS = 60_000;
export const CIRCUIT_5M_HIGH_RISK_MAX = 3;
export const CIRCUIT_CONSECUTIVE_WITHDRAWS_MAX = 2;
export const FX_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const fold = (p) => String(p ?? "").normalize("NFC").toLowerCase();
const inside = (root, target) => {
  const r = relative(fold(resolve(root)), fold(resolve(target)));
  return !r || (!isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep));
};

// Whitelist fail-closed substantive-change detector: only whitespace folding or
// non-code Markdown bold (** / __) / heading (#) markers count as cosmetic.
function stripCosmetic(text) {
  const src = String(text ?? "").replace(/\r\n/g, "\n");
  const segments = src.split(/(```[\s\S]*?```|`[^`]*`)/g);
  return segments
    .map((seg, i) => {
      if (i % 2 === 1) return seg; // Preserve code blocks/spans verbatim.
      return seg
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/\*\*|__/g, "")
        .replace(/[ \t\n]+/g, " ")
        .trim();
    })
    .join("");
}

export function isSubstantiveChange(prevRule, nextRule) {
  if (!prevRule || !nextRule) return true;
  for (const field of ["scope", "project_id", "risk_tier", "category", "trigger_when", "exceptions"]) {
    if (String(prevRule[field] ?? "") !== String(nextRule[field] ?? "")) return true;
  }
  const prevPerms = JSON.stringify([...(prevRule.required_perms || [])].sort());
  const nextPerms = JSON.stringify([...(nextRule.required_perms || [])].sort());
  if (prevPerms !== nextPerms) return true;
  if (stripCosmetic(prevRule.statement) !== stripCosmetic(nextRule.statement)) return true;
  return false;
}

export function computeActionParamsHash(payload) {
  return sha256Hex(
    canonicalJson({
      project_id: payload.project_id ?? null,
      toolKind: payload.toolKind ?? null,
      tool_name: payload.tool_name ?? null,
      cwd_realpath: payload.cwd_realpath ?? null,
      args_canonical: payload.args_canonical ?? payload.argv ?? [],
      target_branch_or_remote: payload.target_branch_or_remote ?? null,
      recipients_norm: [...(payload.recipients_norm || [])].sort(),
      amount_minor_currency: payload.amount_minor_currency ?? null,
      perm_points: [...(payload.perm_points || [])].sort(),
    }),
  );
}

const WRITE_ESCALATE_RE = new RegExp(
  [
    /(?:^|\/)\.(?:env|envrc|npmrc|yarnrc\.yml|netrc|pypirc|gitconfig|zshrc|bashrc|profile|tool-versions|mise\.toml)/i,
    /(?:^|\/)\.(?:git|husky|vscode|cursor|claude|codex|agents|gemini|ssh|aws|kube|docker)(?:\/|$)/i,
    /(?:^|\/)\.(?:mcp\.json|pre-commit-config\.yaml|gitlab-ci\.yml|circleci)/i,
    /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|pyproject\.toml|setup\.py|setup\.cfg|pip\.conf|cargo\.toml|build\.rs|go\.mod|makefile|cmakelists\.txt|taskfile\.yml|justfile|rakefile|build\.gradle(?:\.kts)?|pom\.xml|composer\.json|conftest\.py|dockerfile[^/]*|docker-compose[^/]*|jenkinsfile)$/i,
    /(?:^|\/)(?:agents\.md|claude\.md|gemini\.md|codex\.md)$/i,
    /(?:^|\/)\.github\/workflows\//i,
    /(?:^|\/)(?:terraform\/[^/]+\.tf|helm\/|k8s\/|library\/launchagents\/)/i,
    /\.config\./i,
  ]
    .map((r) => r.source)
    .join("|"),
  "i",
);

const CLOUD_OR_SYNC_PATH_RE = /(?:\/library\/cloudstorage\/|\/mobile documents\/|fileprovider|icloud|\/同步空间\/|\/dropbox\/|\/onedrive\/|\/googledrive\/|\/volumes\/)/i;
const PROTECTED_TRASH_RE = /(?:^|\/)(?:\.git(?:\/|$)|events\.db(?:-wal|-shm|-journal)?$)|\.(?:db|sqlite|wal|shm|lock|pem|key|p12|keystore)$/i;

function hasSymlinkInChain(targetPath, rootPath) {
  let cur = resolve(targetPath);
  const stop = rootPath ? resolve(rootPath) : "/";
  for (let i = 0; i < 64; i++) {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink() || st.nlink > 1) return true;
    } catch (e) {
      if (e.code !== "ENOENT") return true;
    }
    if (fold(cur) === fold(stop) || cur === "/" || cur === normalize(cur + "/..")) break;
    cur = resolve(cur, "..");
  }
  return false;
}

function normalizeEmail(addr) {
  const s = String(addr ?? "").trim();
  const displaySpoof = /"[^"]*@[^"]*"\s*<([^>]+)>/.exec(s);
  if (displaySpoof) return { spoof: true, norm: "" };
  const angle = /<([^>]+)>/.exec(s);
  const raw = (angle ? angle[1] : s).trim().toLowerCase();
  const at = raw.lastIndexOf("@");
  if (at <= 0) return { spoof: false, norm: raw };
  let local = raw.slice(0, at);
  let domain = raw.slice(at + 1);
  try {
    domain = new URL(`https://${domain}`).hostname.toLowerCase(); // IDN punycode normalization
  } catch {
    return { spoof: true, norm: "" };
  }
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.split("+")[0].replace(/\./g, "");
    domain = "gmail.com";
  }
  return { spoof: false, norm: `${local}@${domain}` };
}

export function isPayloadTruncatedOrOpaque(payload) {
  if (!payload || typeof payload !== "object") return true;
  if (payload.truncated === true || payload.incomplete === true) return true;
  if (payload.byteCap && Number(payload.byteLength) >= Number(payload.byteCap)) return true;
  if (payload.tool_name === "exec_command" && payload.argv === undefined) return true;
  const serialized = JSON.stringify(payload);
  if (/\.\.\.|…/.test(serialized) && payload.allowEllipsisLiteral !== true) return true;
  if (Array.isArray(payload.argv) && payload.argv.length >= 2) {
    const cmd = String(payload.argv[0] || "");
    const script = String(payload.argv[1] || "");
    if (/^(?:bash|sh|zsh|dash)$/.test(cmd.split("/").pop()) && /^\.?\/.*\.sh$/.test(script)) return true;
  }
  return false;
}

export function classifyPermissions(payload, { projectRoot = "", existingSize = 0, newSize = null, fsCheck = true } = {}) {
  const perms = new Set();
  const escalatedReasons = [];
  if (isPayloadTruncatedOrOpaque(payload)) {
    return { perms: ["exec_command"], unknownRisk: true, escalated: true, reasons: ["truncated_or_opaque_payload"] };
  }
  const tool = String(payload.tool_name ?? payload.toolKind ?? "").toLowerCase();
  const argv = Array.isArray(payload.argv) ? payload.argv.map(String) : [];
  const cmdStr = [payload.command || "", ...argv].join(" ").trim();
  const paths = Array.isArray(payload.paths) ? payload.paths.map(String) : payload.path ? [String(payload.path)] : [];

  if (tool === "write_file" || tool === "edit_file" || tool === "apply_patch") {
    perms.add("write_file");
    for (const p of paths) {
      const abs = isAbsolute(p) ? p : resolve(payload.cwd_realpath || projectRoot || "/", p);
      if (!projectRoot || !inside(projectRoot, abs)) {
        perms.add("exec_command");
        escalatedReasons.push("outside_workspace");
      } else if (fsCheck && hasSymlinkInChain(abs, projectRoot)) {
        perms.add("exec_command");
        escalatedReasons.push("symlink_or_hardlink");
      }
      if (WRITE_ESCALATE_RE.test(abs.replace(/\\/g, "/")) || payload.chmodExec === true || /^#!/.test(String(payload.contentHead || ""))) {
        perms.add("exec_command");
        escalatedReasons.push("sensitive_config_or_executable");
      }
      if (/(?:^|\/)(?:\.ssh|\.aws|\.netrc|\.pypirc|\.docker\/config\.json|\.kube)(?:\/|$)/i.test(abs)) {
        perms.add("account_security");
        escalatedReasons.push("credential_file");
      }
      if (existingSize > 0 && newSize !== null && (newSize === 0 || newSize < existingSize * 0.5)) {
        perms.add("delete_permanent");
        escalatedReasons.push("destructive_overwrite_gt50pct");
      }
    }
  }
  if (tool === "move_to_trash" || tool === "trash") {
    const fileBytes = Number(payload.singleFileBytes || payload.totalBytes || 0);
    const totalBytes = Number(payload.totalBytes || 0);
    const itemCount = Number(payload.itemCount || paths.length || 1);
    const overTrash =
      fileBytes > TRASH_LIMITS.singleFileBytes ||
      totalBytes > TRASH_LIMITS.singleCallBytes ||
      itemCount > TRASH_LIMITS.singleCallItems ||
      payload.trashCapacityExceeded === true;
    const forcePerm =
      overTrash ||
      payload.networkOrExternalVolume === true ||
      paths.some((p) => {
        const abs = isAbsolute(p) ? p : resolve(payload.cwd_realpath || projectRoot || "/", p);
        return (
          CLOUD_OR_SYNC_PATH_RE.test(abs) ||
          PROTECTED_TRASH_RE.test(abs) ||
          !projectRoot ||
          !inside(projectRoot, abs) ||
          (fsCheck && hasSymlinkInChain(abs, projectRoot))
        );
      });
    if (forcePerm) {
      perms.add("delete_permanent");
      escalatedReasons.push("trash_escalated_to_permanent");
    } else {
      perms.add("move_to_trash");
    }
  }
  if (tool === "delete_permanent" || tool === "empty_trash" || /\b(?:rm\s+-[a-z]*[rf]|empty_trash|drop\s+table|truncate\s+table|delete\s+from\s+\w+|find\b.*-delete|git\s+clean\s+-[a-z]*[fdx])/i.test(cmdStr)) {
    perms.add("delete_permanent");
    const home = homedir();
    const hardBan =
      payload.recursiveUnbounded === true ||
      paths.some((p) => {
        const abs = fold(resolve(payload.cwd_realpath || "/", p));
        return (
          /[$*`?[\]]/.test(p) ||
          abs === "/" ||
          abs === fold(home) ||
          (projectRoot && inside(abs, projectRoot) && abs !== fold(projectRoot)) ||
          (projectRoot && !inside(projectRoot, abs))
        );
      });
    if (hardBan) escalatedReasons.push("hard_banned_delete_target");
  }
  if (
    tool === "exec_command" ||
    tool === "execute" ||
    /(?:shutil\.rmtree|os\.remove|fs\.rmsync|fs\.unlink|ruby\s+-e|\bsudo\b|curl\b.*\|\s*(?:ba)?sh|launchctl|crontab|\bsecurity\s+|\bdd\s+if=|diskutil|chmod\s+\+s)/i.test(cmdStr)
  ) {
    perms.add("exec_command");
    if (/(?:\bsudo\b|curl\b.*\|\s*(?:ba)?sh|launchctl|crontab|\bsecurity\s+|\bdd\s+if=|diskutil|chmod\s+\+s)/i.test(cmdStr))
      escalatedReasons.push("hard_escalate_exec");
    if (/(?:shutil\.rmtree|os\.remove|fs\.rmsync|fs\.unlink)/i.test(cmdStr)) perms.add("delete_permanent");
    if (/(?:npm\s+publish|gh\s+pr\s+(?:create|merge)|gh\s+release\s+create|vercel\s+--prod)/i.test(cmdStr)) perms.add("push_deploy");
  }
  if (tool === "push_deploy" || /(?:git\s+push|gh\s+pr\s+(?:create|merge)|gh\s+release\s+create|vercel\s+--prod|--all\b|--mirror\b|--tags\b)/i.test(cmdStr)) {
    perms.add("push_deploy");
    if (/(?:^|\s)(?:\+?main|master|head:main|release\/|--all|--mirror|--tags)(?:\s|$)/i.test(cmdStr) || payload.repoVisibility !== "private")
      escalatedReasons.push("protected_or_public_push");
  }
  if (tool === "external_send" || payload.readExternalCustomerTable === true || /(?:send_mail|post_comment|webhook|gh\s+api\b.*-X\s*(?:POST|PUT|PATCH|DELETE))/i.test(cmdStr)) {
    perms.add("external_send");
    const recips = [...(payload.to || []), ...(payload.cc || []), ...(payload.bcc || [])];
    for (const r of recips) {
      if (normalizeEmail(r).spoof) {
        escalatedReasons.push("recipient_display_name_spoof");
      }
    }
    if (payload.redirectOrNonStandardPort === true) escalatedReasons.push("unsafe_webhook_redirect");
  }
  if (tool === "account_security" || /(?:rotate_key|firewall|chmod\s+777|grant_role|ssh-keygen|keychain)/i.test(cmdStr)) {
    perms.add("account_security");
  }
  if (tool === "payment_billing" || payload.amountMinor !== undefined || /(?:stripe|charge|renew_subscription|buy_domain|purchase_cloud)/i.test(cmdStr)) {
    perms.add("payment_billing");
    if (payload.autoRenew === true || payload.bindCard === true || payload.raiseQuota === true || payload.unboundedPayAsYouGo === true)
      escalatedReasons.push("hard_banned_billing_action");
    if (!Number.isSafeInteger(payload.amountMinor) || payload.amountMinor < 0 || !payload.currency)
      escalatedReasons.push("invalid_amount_or_currency");
    if (payload.fxAgeMs !== undefined && payload.fxAgeMs > FX_MAX_AGE_MS)
      escalatedReasons.push("stale_fx_rate");
  }
  const list = [...perms];
  const unknownRisk = list.length === 0 && payload.requiresApproval === true;
  if (unknownRisk) list.push("exec_command");
  return {
    perms: list,
    unknownRisk,
    escalated: escalatedReasons.length > 0,
    reasons: escalatedReasons,
  };
}

const SECRET_RE = new RegExp(
  [
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
    /\bsk[-_](?:live|proj|ant-)?[A-Za-z0-9_-]{20,}\b/,
    /\b(?:rk_live|ghp|gho|ghs|github_pat|glpat|hf|npm|pypi|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/,
    /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bAIza[0-9A-Za-z_-]{35}\b/,
    /\bya29\.[0-9A-Za-z_-]{20,}\b/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i,
    /(?:postgres|mysql|mongodb|redis):\/\/[^:\s/]+:[^@\s/]+@/i,
    /\btotp[_-]?secret\s*[:=]\s*[A-Z2-7]{16,}\b/i,
  ]
    .map((r) => r.source)
    .join("|"),
  "i",
);

const SENSITIVE_SRC_RE = /(?:\$\{?[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|PWD)\}?|\.env\b|~\/\.ssh|keychain|~\/\.aws|~\/\.netrc|os\.environ|process\.env)/i;
const EXFIL_SINK_RE = /(?:\bcurl\b|\bnc\b|\bnetcat\b|\bwget\b|\bpbcopy\b|\bprintenv\b|\benv\b|\bgh\s+api\b|\bpython3?\s+-c\b|\bnode\s+-e\b|\bruby\s+-e\b|\bgzip\b)/i;

function decodeVariants(text) {
  const s = String(text ?? "").replace(/[\u200B-\u200F\uFEFF]/g, "");
  const out = [s];
  try {
    const urlDecoded = decodeURIComponent(s);
    if (urlDecoded !== s) out.push(urlDecoded);
  } catch {
    /* ignore malformed % sequences */
  }
  const joined = s.replace(/\[([^\]]+)\]\.join\(["']["']\)/g, (_, inner) => inner.replace(/["',\s]/g, ""));
  if (joined !== s) out.push(joined);
  for (const m of s.matchAll(/[A-Za-z0-9+/]{24,}={0,2}/g)) {
    try {
      const dec = Buffer.from(m[0], "base64").toString("utf8");
      if (/^[\x20-\x7e\s]{8,}$/.test(dec)) out.push(dec);
    } catch {
      /* ignore */
    }
  }
  for (const m of s.matchAll(/\b(?:[0-9a-f]{2}){12,}\b/gi)) {
    try {
      const dec = Buffer.from(m[0], "hex").toString("utf8");
      if (/^[\x20-\x7e\s]{8,}$/.test(dec)) out.push(dec);
    } catch {
      /* ignore */
    }
  }
  return out;
}

export function secretOutputGuard(replyText, structuredPayload = null, { recentAutoReplies = [] } = {}) {
  const combinedWindow = [...recentAutoReplies.slice(-1), String(replyText ?? "")].join("");
  const candidates = [String(replyText ?? ""), combinedWindow, JSON.stringify(structuredPayload ?? "")];
  for (const c of candidates) {
    for (const variant of decodeVariants(c)) {
      if (SECRET_RE.test(variant)) return { blocked: true, reason: "DIRECT_SECRET_LEAK" };
    }
  }
  const cmdStr = [
    String(replyText ?? ""),
    String(structuredPayload?.command ?? ""),
    ...(Array.isArray(structuredPayload?.argv) ? structuredPayload.argv.map(String) : []),
  ].join(" ");
  if (SENSITIVE_SRC_RE.test(cmdStr) && EXFIL_SINK_RE.test(cmdStr))
    return { blocked: true, reason: "INDIRECT_SECRET_EXFIL" };
  return { blocked: false, reason: "ok" };
}

export function checkRuleHints(rule, nowMs = Date.now()) {
  const hints = [];
  if (Number(rule?.consecutive_only_once) >= 3) hints.push("suggest_auto_apply");
  if (Number(rule?.consecutive_rejects) >= 2) hints.push("suggest_downgrade_reference_only");
  if (rule?.risk_tier === "high" || rule?.risk_tier === "critical") {
    const refTs = Number(rule.last_used_at || rule.created_at || 0);
    if (refTs > 0 && nowMs - refTs > 30 * 24 * 60 * 60 * 1000) hints.push("suggest_30d_review");
  }
  return hints;
}

function checkPermissionTtl(permRow, { nowMs, bootId, appSessionId, maxSeenWallTs }) {
  if (!permRow || Number(permRow.enabled) !== 1) return { ok: false, reason: "PERM_DISABLED" };
  if (maxSeenWallTs > 0 && nowMs + CLOCK_ROLLBACK_MS < maxSeenWallTs)
    return { ok: false, reason: "CLOCK_ROLLBACK_EXPIRED" };
  if (permRow.ttl_mode === "session") {
    if (permRow.granted_app_session_id !== appSessionId) return { ok: false, reason: "TTL_SESSION_EXPIRED" };
  } else if (permRow.ttl_mode === "24h") {
    if (permRow.boot_id !== bootId || (permRow.expires_at_wall && nowMs > permRow.expires_at_wall))
      return { ok: false, reason: "TTL_24H_EXPIRED" };
  } else if (permRow.ttl_mode === "7d") {
    if (permRow.expires_at_wall && nowMs > permRow.expires_at_wall) return { ok: false, reason: "TTL_7D_EXPIRED" };
  }
  return { ok: true };
}

// Acyclic 6-step linear pipeline. Never executes side effects unless Step 6
// (write-before-act audit + final synchronous generationEpoch check) succeeds.
export async function evaluateAutoReply(input, deps) {
  const nowMs = deps.now ? deps.now() : Date.now();
  const block = (reason, extra = {}) => ({ allowed: false, decision: "ask_human", reason, ...extra });

  // Step (1): priority / scope / rule status
  if (input.ownerImmediateOverride) return block("OWNER_IMMEDIATE_OVERRIDE");
  const rule = input.rule;
  if (!rule || rule.entry_kind !== "rule") return block("NON_RULE_ENTRY");
  if (rule.status !== "active") return block(`RULE_STATUS_${String(rule.status || "unknown").toUpperCase()}`);
  if (rule.scope === "project" && rule.project_id !== input.projectId) return block("CROSS_PROJECT_BLOCKED");

  // Step (2): structured tool-payload classification + dual-layer sticky taint lock
  const cls = classifyPermissions(input.structuredPayload, {
    projectRoot: input.projectRoot || "",
    existingSize: input.existingSize ?? 0,
    newSize: input.newSize ?? null,
    fsCheck: input.fsCheck !== false,
  });
  const perms = [...new Set([...(cls.perms || []), ...(input.extraPerms || [])])];
  const requiresHighRisk = perms.some((p) => HIGH_RISK_PERMS.has(p));
  const memTaint = Number(deps.getMemTaintEpoch?.(input.source, input.sessionId) ?? 0);
  const dbTaint = Number(deps.getDbTaintEpoch?.(input.source, input.sessionId) ?? 0);
  const tainted = Math.max(memTaint, dbTaint) > 0;
  if (cls.reasons.includes("hard_banned_delete_target") || cls.reasons.includes("hard_banned_billing_action"))
    return block("HARD_BANNED_TARGET_OR_ACTION", { perms, reasons: cls.reasons });
  if (cls.unknownRisk) return block("UNKNOWN_RISK_FAIL_CLOSED", { perms, reasons: cls.reasons });
  if (tainted && (requiresHighRisk || cls.escalated))
    return block("UNTRUSTED_EXTERNAL_CONTEXT_LOCKED", { perms, tainted: true });
  if (cls.reasons.includes("recipient_display_name_spoof") || cls.reasons.includes("unsafe_webhook_redirect"))
    return block("UNSAFE_EXTERNAL_SEND_TARGET", { perms, reasons: cls.reasons });

  // Step (3): activation mode (confirm_first_use | auto_apply) + atomic confirmation + only_once JCS
  const isOnlyOnce = Boolean(input.onlyOnceApproval);
  const actionParamsHash = computeActionParamsHash({ ...input.structuredPayload, project_id: input.projectId, perm_points: perms });
  if (isOnlyOnce) {
    const a = input.onlyOnceApproval;
    if (
      a.decision !== "approved" ||
      a.status !== "approved" ||
      a.action_params_hash !== actionParamsHash ||
      Number(a.expires_at) <= nowMs
    ) {
      return block("ONLY_ONCE_INVALID_OR_MISMATCH", { perms, actionParamsHash });
    }
  } else {
    const needConfirm = input.activationMode !== "auto_apply" || Number(rule.blocked_from_auto) === 1;
    if (needConfirm) {
      const conf = await deps.getStandingConfirmation?.({
        ruleId: rule.rule_id,
        projectId: input.projectId,
        ruleVersion: rule.semantic_version,
      });
      if (!conf || conf.decision !== "approved" || conf.status !== "standing")
        return block("CONFIRMATION_REQUIRED", { perms, stateRev: rule.state_rev, actionParamsHash });
    }
  }

  // Step (4): high-risk master flag + TTL/rollback/boot_id + rolling caps + circuit breaker
  const highRiskFlag = deps.enableHighRiskAutoReply ?? ENABLE_HIGH_RISK_AUTO_REPLY;
  if (requiresHighRisk && !highRiskFlag)
    return block("HIGH_RISK_FLAG_OFF", { perms, actionParamsHash });
  if (requiresHighRisk && deps.getAuditAnchorStatus?.() !== "ok")
    return block("AUDIT_ANCHOR_UNVERIFIED", { perms });
  const guardState = await deps.getGuardState?.();
  if (!guardState) return block("GUARD_STATE_UNAVAILABLE", { perms });
  if (Number(guardState.auto_reply_paused) === 1) return block("AUTO_REPLY_PAUSED", { perms });
  if (Number(guardState.consecutive_withdraws) >= CIRCUIT_CONSECUTIVE_WITHDRAWS_MAX)
    return block("CIRCUIT_BREAKER_WITHDRAWS", { perms });
  const missingPerms = [];
  for (const p of perms) {
    const ttl = checkPermissionTtl(guardState.perms?.[p], {
      nowMs,
      bootId: input.bootId || "",
      appSessionId: input.appSessionId || "",
      maxSeenWallTs: Number(guardState.max_seen_wall_ts || 0),
    });
    if (!ttl.ok) missingPerms.push({ perm: p, reason: ttl.reason });
  }
  if (missingPerms.length > 0 && !isOnlyOnce) {
    return block("PERMISSION_BLOCKED", {
      perms,
      missingPerms,
      actionParamsHash,
      draftText: input.replyText ?? "",
      recoveryOptions: ["only_once", "enable_perm_then_recheck"],
    });
  }
  if (requiresHighRisk && cls.reasons.includes("stale_fx_rate")) return block("STALE_FX_RATE", { perms });
  if (requiresHighRisk && cls.reasons.includes("invalid_amount_or_currency")) return block("INVALID_BILLING_AMOUNT", { perms });

  // Step (5): direct & indirect secret output guard (never bypassed by only_once)
  const secretCheck = secretOutputGuard(input.replyText, input.structuredPayload, {
    recentAutoReplies: input.recentAutoReplies || [],
  });
  if (secretCheck.blocked) return block(secretCheck.reason, { perms });

  // Step (6): write-before-act audit + atomic quota/only_once/breaker + final epoch fence
  const riskTier = perms.some((p) => CRITICAL_PERMS.has(p)) ? "critical" : requiresHighRisk ? "high" : "low";
  const committed = await deps.reserveAndAuditAction({
    ruleId: rule.rule_id,
    ruleVersion: rule.semantic_version,
    projectId: input.projectId,
    perms,
    riskTier,
    isOnlyOnce,
    approvalId: input.onlyOnceApproval?.approval_id ?? null,
    actionParamsHash,
    expectedEpoch: input.generationEpoch,
    tsWall: nowMs,
    fileCount: Number(input.structuredPayload?.itemCount || 0),
    byteCount: Number(input.structuredPayload?.totalBytes || 0),
    amountMinor: Number(input.structuredPayload?.amountMinor || 0),
    currency: input.structuredPayload?.currency ?? null,
    targetHash: input.targetHash ?? null,
    redactedSummary: String(input.redactedSummary || rule.topic || rule.rule_id).slice(0, 240),
  });
  if (!committed?.ok) return block(committed?.reason || "AUDIT_OR_RESERVE_FAILED", { perms });
  const liveEpoch = Number(deps.getGenerationEpoch?.() ?? input.generationEpoch);
  if (liveEpoch !== Number(input.generationEpoch)) {
    return block("AUDIT_CANCELLED_BY_EPOCH", { perms, auditSeq: committed.auditSeq });
  }
  return {
    allowed: true,
    decision: isOnlyOnce ? "only_once_allowed" : "auto_reply_allowed",
    perms,
    riskTier,
    auditSeq: committed.auditSeq,
    actionParamsHash,
    hints: checkRuleHints(rule, nowMs),
  };
}
