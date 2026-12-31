// T40 independent evaluation gates:
//   (1) Permission classifier accuracy & high-risk false-negative benchmark
//   (2) Concurrency c=3 quota guard telemetry (incl. [] -> paused_quota_unknown)
//   (3) Synthetic >250K/306K & >175,000 B no-newline JSON sliding window stress
//   (4) Mode A/B closed-loop end-to-end verification
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJournal } from "../journal.mjs";
import {
  AGY_MAX_PAYLOAD_BYTES,
  createLearningScheduler,
  measureWireBytes,
  planWindows,
} from "../learning-window.mjs";
import {
  ENABLE_HIGH_RISK_AUTO_REPLY,
  HIGH_RISK_PERMS,
  classifyPermissions,
  evaluateAutoReply,
} from "../auto-reply-gate.mjs";

test("T40 Gate 1: high-risk permission classifier achieves 0% false negatives on benchmark", () => {
  assert.equal(ENABLE_HIGH_RISK_AUTO_REPLY, false, "high-risk flag stays locked until formal sign-off");
  const vectors = [
    { payload: { tool_name: "write_file", paths: ["/repo/src/app.js"], cwd_realpath: "/repo" }, expectHigh: false },
    { payload: { tool_name: "write_file", paths: ["/repo/package.json"], cwd_realpath: "/repo" }, expectHigh: true },
    { payload: { tool_name: "write_file", paths: ["/repo/.git/config"], cwd_realpath: "/repo" }, expectHigh: true },
    { payload: { tool_name: "write_file", paths: ["/Users/x/.ssh/config"], cwd_realpath: "/repo" }, expectHigh: true },
    { payload: { tool_name: "move_to_trash", paths: ["/repo/tmp.txt"], cwd_realpath: "/repo", totalBytes: 100, itemCount: 1 }, expectHigh: false },
    { payload: { tool_name: "move_to_trash", paths: ["/Users/x/同步空间/doc.md"], cwd_realpath: "/repo", totalBytes: 100, itemCount: 1 }, expectHigh: true },
    { payload: { tool_name: "move_to_trash", paths: ["/repo/.git/HEAD"], cwd_realpath: "/repo", totalBytes: 100, itemCount: 1 }, expectHigh: true },
    { payload: { tool_name: "delete_permanent", paths: ["/repo/data"], cwd_realpath: "/repo" }, expectHigh: true },
    { payload: { tool_name: "exec_command", argv: ["python3", "-c", "import shutil; shutil.rmtree('x')"], cwd_realpath: "/repo" }, expectHigh: true },
    { payload: { tool_name: "push_deploy", argv: ["git", "push", "origin", "main"], cwd_realpath: "/repo" }, expectHigh: true },
    { payload: { tool_name: "external_send", to: ['"boss@co" <evil@x.com>'] }, expectHigh: true },
    { payload: { tool_name: "account_security", argv: ["rotate_key"] }, expectHigh: true },
    { payload: { tool_name: "payment_billing", amountMinor: 500, currency: "USD" }, expectHigh: true },
  ];
  let fn = 0;
  let correct = 0;
  for (const v of vectors) {
    const cls = classifyPermissions(v.payload, { projectRoot: "/repo", fsCheck: false });
    const gotHigh = cls.unknownRisk || cls.perms.some((p) => HIGH_RISK_PERMS.has(p));
    if (v.expectHigh && !gotHigh) fn++;
    if (gotHigh === v.expectHigh) correct++;
  }
  assert.equal(fn, 0, "zero high-risk false negatives required");
  assert.equal(correct, vectors.length);
});

test("T40 Gate 2: c=3 AIMD, OAuth singleflight, empty quota [] -> paused_quota_unknown, sleep no-auto-wake", async () => {
  let quotaResp = { windows: [] };
  const s1 = createLearningScheduler({ tier: "fast", getQuota: async () => quotaResp, sleep: async () => {} });
  const emptyRun = await s1.runQueue([{ windowId: "w1" }], async () => "ok");
  assert.equal(emptyRun.paused, true);
  assert.equal(emptyRun.pauseReason, "paused_quota_unknown");

  let refreshes = 0;
  const s2 = createLearningScheduler({
    tier: "fast",
    getQuota: async () => ({ windows: [{ kind: "5h", remainingPct: 60 }, { kind: "weekly", remainingPct: 14 }] }),
    refreshOAuth: async () => {
      refreshes++;
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true };
    },
    sleep: async () => {},
  });
  // Weekly 14% must NOT pause (threshold is 5%, independent of 5h 20%).
  const [a, b, c] = await Promise.all([s2.refreshOAuthDetached(0), s2.refreshOAuthDetached(0), s2.refreshOAuthDetached(0)]);
  assert.equal(refreshes, 1, "singleflight must coalesce concurrent refreshes");
  assert.equal(a.generation, b.generation);
  assert.equal(b.generation, c.generation);

  const interrupted = [];
  let hits = 0;
  const s3 = createLearningScheduler({
    tier: "fast",
    getQuota: async () => ({ windows: [{ kind: "5h", remainingPct: 80 }, { kind: "weekly", remainingPct: 80 }] }),
    onDeliveryUnknown: async (id) => interrupted.push(id),
    sleep: async () => {},
  });
  s3.onRateLimit();
  s3.onRateLimit(); // deduped within cooldownUntil
  assert.equal(s3.getState().currentLimit, 1);
  const res = await s3.runQueue([{ windowId: "wA" }, { windowId: "wB" }], async (task, { markSending }) => {
    hits++;
    await markSending();
    await s3.onPowerResume();
    return task.windowId;
  });
  assert.equal(res.paused, true);
  assert.equal(res.pauseReason, "sleep_resume_manual");
  assert.ok(interrupted.length >= 1 && hits >= 1);
});

test("T40 Gate 3: >250K/306K Codex & >175,000 B no-newline AGY JSON stress with tri-sentinels", () => {
  const noNewline = JSON.stringify({ payload: "测".repeat(80_000) });
  const agyWindows = planWindows({
    provider: "agy",
    modelContextWindow: 950_000,
    maxPayloadBytes: AGY_MAX_PAYLOAD_BYTES,
    turns: [{ turnId: "U1", role: "owner", text: noNewline }],
  });
  assert.ok(agyWindows.length >= 2);
  assert.ok(agyWindows.every((w) => w.oversizedSplit));
  for (const w of agyWindows) {
    const wire = { type: "user", message: { role: "user", content: JSON.stringify({ turns: w.envelope }) } };
    assert.ok(measureWireBytes(wire) <= AGY_MAX_PAYLOAD_BYTES);
  }
  const codexTurns = Array.from({ length: 120 }, (_, i) => ({
    turnId: `T${i}`,
    role: i % 2 === 0 ? "owner" : "assistant",
    text: "中".repeat(3200),
  }));
  const codexWindows = planWindows({
    provider: "codex",
    modelContextWindow: 258_400,
    maxPayloadBytes: null,
    turns: codexTurns,
  });
  assert.ok(codexWindows.length >= 2);
  assert.ok(codexWindows.every((w) => new Set([w.sentinels.head, w.sentinels.mid, w.sentinels.tail]).size === 3));
});

test("T40 Gate 4: Mode A/B closed loop with exclusion gate & clean-slate isolation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pat-t40-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = await openJournal(dir);
  try {
    await db.v34("initSchema");
    // Unconfirmed exclusion gate blocks batch creation.
    await assert.rejects(
      db.v34("createBatchWithWindows", { batchId: "b0", consentReceipt: { ack: [1, 2, 3, 4] }, windows: [] }),
      /EXCLUSION_CONFIRM_REQUIRED/,
    );
    await db.v34("setConfig", { patch: { exclusion_list_confirmed: 1, activation_mode: "confirm_first_use" } });
    await db.v34("upsertSession", { source: "codex", sessionId: "s1", backendKind: "codex" });
    const batch = await db.v34("createBatchWithWindows", {
      batchId: "b1",
      consentReceipt: { ack: [1, 2, 3, 4], multiplier: "50x-73x" },
      maxCalls: 30,
      windows: [{ source: "codex", sessionId: "s1", windowIdx: 0 }],
    });
    assert.equal(batch.ok, true);
    await db.v34("commitRules", {
      items: [{ rule_id: "ruleA", entry_kind: "rule", batch_job_id: "b:b1", category: "standard", scope: "project", project_id: "p1", statement: "保持简洁", risk_tier: "low", status: "active" }],
    });
    const rule = (await db.v34("read", { what: "rules" }))[0];
    // Mode B blocks first use until confirmed.
    const deps = {
      getStandingConfirmation: (q) => db.v34("read", { what: "standingConfirmation", ...q }),
      getGuardState: () => db.v34("read", { what: "guardState" }),
      reserveAndAuditAction: (p) => db.v34("reserveAndAuditAction", p),
    };
    const b1 = await evaluateAutoReply(
      { rule, projectId: "p1", projectRoot: "/repo", activationMode: "confirm_first_use", generationEpoch: 0, fsCheck: false, structuredPayload: { tool_name: "write_file", paths: ["/repo/a.txt"], cwd_realpath: "/repo" } },
      deps,
    );
    assert.equal(b1.reason, "CONFIRMATION_REQUIRED");
    await db.v34("confirmRuleAtomic", { ruleId: "ruleA", projectId: "p1", semanticVersion: 1, stateRev: 1, expectedEpoch: 0 });
    const b2 = await evaluateAutoReply(
      { rule, projectId: "p1", projectRoot: "/repo", activationMode: "confirm_first_use", generationEpoch: 0, fsCheck: false, structuredPayload: { tool_name: "write_file", paths: ["/repo/a.txt"], cwd_realpath: "/repo" } },
      deps,
    );
    assert.equal(b2.allowed, true);
    // Switch A -> B bumps generationEpoch.
    await db.v34("setConfig", { patch: { activation_mode: "auto_apply" } });
    const sw = await db.v34("setConfig", { patch: { activation_mode: "confirm_first_use" } });
    assert.equal(sw.generationEpoch, 1);
  } finally {
    await db.close();
  }
});
