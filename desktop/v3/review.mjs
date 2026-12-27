import {
  acceptance,
  prepare,
  COPY_LIMITS,
  inspect,
  deliver,
  evidenceChecklist,
} from "./delivery.mjs";
import { randomUUID } from "node:crypto";
import { hash } from "./journal.mjs";
import { verify } from "./routing.mjs";
import { realpath } from "node:fs/promises";
export function installDelivery(ctx) {
  const { api, db, save } = ctx;
  ctx.prepare = async ({ dir, work }) =>
    ctx.budget.prepare(
      {
        dir: await realpath(dir),
        work,
        privateRoots: ctx.previous || [],
      },
      prepare,
      COPY_LIMITS.maxBytes,
    );
  const inspection = async (w) =>
    w.copy && (!w.native || w.targets?.length)
      ? inspect(w.copy)
      : { digest: hash(JSON.stringify(w.results)), files: [] };
  ctx.review = async (w) => {
    const report = await inspection(w);
    const criteria = [{ id: "goal", kind: "review", expected: w.goal }];
    if (w.targets.length && !report.files.length)
      throw Error("未检测到目标文件变化，请核对交付内容");
    const row = await save(
      "work:" + w.id,
      {
        ...w,
        report,
        phase: "accept",
        status: "waiting",
        criteria,
        warning: "",
      },
      w.rev,
    );
    ctx.notify?.(w.id);
    await ctx.onWork?.(row);
  };
  api.accept = async ({ id, rev, digest, decision, feedback }) => {
    const key = "work:" + id,
      w = db.get(key);
    if (
      w?.phase !== "accept" ||
      w.status !== "waiting" ||
      w.rev !== rev ||
      w.report.digest !== digest
    )
      throw Error("验收版本已失效");
    await verify(ctx, w);
    const report = await inspection(w);
    if (report.digest !== digest) throw Error("产物已变化，请重新验收");
    if (decision === "reject" && w.revisions >= 2) {
      const row = await save(
        key,
        {
          ...w,
          phase: "failed",
          status: "failed",
          warning: feedback || "本人确认不再修订",
          completedAt: Date.now(),
        },
        rev,
        "rejected:" + id + ":" + rev,
      );
      await ctx.onWork?.(row);
      return row.id;
    }
    if (decision === "revise") {
      if (!feedback?.trim() || w.revisions >= 2)
        throw Error("请填写返工原因，最多两轮");
      const pendingId = randomUUID();
      const row = await save(
        key,
        {
          ...w,
          revisions: (w.revisions || 0) + 1,
          phase: "execute",
          status: "active",
          step: w.steps.length - 1,
          answers: [feedback],
          ...(w.native
            ? {
                phase: "chat",
                report: null,
                tools: [],
                dispatch: "prepared",
                pendingId,
                messages: [
                  ...w.messages,
                  {
                    id: pendingId,
                    by: "你",
                    to: w.agent,
                    native: true,
                    text: feedback,
                    at: Date.now(),
                  },
                ],
              }
            : {}),
          generation: w.generation + 1,
        },
        rev,
      );
      if (w.native) ctx.continueNative(row);
      else ctx.execute(row);
      return;
    }
    if (decision !== "approve") throw Error("必须明确验收");
    const input = { criteria: w.criteria, inspection: report, digest };
    const evidence = evidenceChecklist(input).map((c) => ({
      criterionId: c.id,
      criterionDigest: c.criterionDigest,
      digest,
      ref: "owner/" + id + "/" + rev,
      verified: true,
      passed: true,
      source: "owner",
    }));
    const verdict = acceptance({ ...input, evidence });
    if (!verdict.passed) throw Error("未通过验收");
    const row = await save(
      key,
      {
        ...w,
        status: "done",
        phase: "done",
        verdict,
        evidence,
        completedAt: Date.now(),
      },
      rev,
      "accepted:" + id + ":" + rev,
    );
    await ctx.onWork?.(row);
    if (!w.independent)
      await ctx.learn?.({
        id: id + "-receipt",
        workId: id,
        projectId: w.projectId,
        text: w.goal,
        kind: "receipt",
        source: id,
      });
    return row.id;
  };
  api.deliver = async ({ id, rev, digest }) => {
    const key = "work:" + id,
      w = db.get(key);
    if (
      !w?.copy ||
      (w.native && !w.targets?.length) ||
      !w.verdict?.passed ||
      w.status !== "done" ||
      w.rev !== rev ||
      w.report.digest !== digest ||
      w.writeback
    )
      throw Error("授权无效或已有写回记录");
    await verify(ctx, w);
    const start = await save(key, { ...w, writeback: "pending" }, rev);
    let receipt;
    try {
      receipt = await deliver(w.copy, digest);
    } catch (e) {
      await save(
        key,
        { ...start, writeback: "unknown", receipt: e.receipt },
        start.rev,
      );
      throw e;
    }
    return save(key, { ...start, writeback: "sent", receipt }, start.rev);
  };
}
