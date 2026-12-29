import { question } from "./workflow.mjs";
import { needsComparison } from "./research.mjs";
import { sealForecast } from "./judgment.mjs";
import { isFormatQuestion } from "./standard-bridge.mjs";
import { verify } from "./routing.mjs";

// Invoked once after native completion, never on a delta or replay.
export async function nativeObservation(ctx, w, text) {
  if (ctx.routeCompleted) return ctx.routeCompleted(w, text, question);
  const current = () => ctx.db.get("work:" + w.id)?.rev === w.rev;
  if (
    !current() ||
    w.dispatch !== "settled" ||
    w.queue?.length ||
    w.request ||
    w.question ||
    w.uncertain ||
    w.settingsRev !== ctx.settings().rev ||
    w.messages.some((m) => m.attachments?.length)
  )
    return;
  const title = text.trim();
  const asking =
    /[?？]$/.test(title) && !title.includes("```") && title.length <= 4096;
  const q = question({
    question: asking ? title : "是否按现有判断标准修订本次成果？",
  });
  const decision = asking && needsComparison(w, q, {});
  let assessment, issue;
  if (!isFormatQuestion(q) || !asking || w.independent) {
    try {
      const out = await ctx.assess?.(w, {
        kind: asking ? "question" : "result",
        decision,
        text: asking ? title : text,
      });
      if (out?.issue) issue = out.issue;
      else assessment = out;
    } catch {
      issue = "unavailable";
    }
  }
  if (!current() || (!asking && !assessment)) return;
  if (!asking) {
    q.fromResult = true;
    q.draft = text;
  }
  let forecast;
  if (w.independent) {
    q.options = [];
    forecast = sealForecast(w, q, assessment);
    q.note = "独立作答中，未展示分身建议。";
  } else if (assessment) {
    q.review = assessment;
    q.options = [];
  } else if (
    decision &&
    (!issue || ["empty", "unrelated", "conditions"].includes(issue))
  ) {
    q.researching = true;
    q.options = [];
  }
  if (issue && !w.independent) q.matchIssue = issue;
  const row = await ctx.save(
    "work:" + w.id,
    // Freeze the assessed turn before publishing the next decision. The
    // judgment binding checks the immediately preceding generation.
    {
      ...w,
      generation: w.generation + 1,
      question: q,
      phase: "reply",
      forecast,
    },
    w.rev,
  );
  if (q.researching) {
    try {
      return await ctx.investigateNative(row, w.model);
    } catch {
      if (ctx.db.get("work:" + w.id)?.rev === row.rev) {
        await ctx.save(
          "work:" + w.id,
          {
            ...row,
            question: {
              ...q,
              researching: false,
              note: "调研暂不可用，可以直接回答。",
            },
          },
          row.rev,
        );
      }
      return;
    }
  }
  const advice = ctx.advise?.(row, row.question);
  if (advice?.auto) {
    try {
      await verify(ctx, row);
      await ctx.answerNative(
        {
          id: w.id,
          generation: row.generation,
          questionId: row.question.id,
          revision: row.question.revision,
          optionId: advice.optionId,
        },
        advice,
      );
      return;
    } catch {
      /* A changed standard or faster owner answer wins. */
    }
  }
  if (ctx.db.get("work:" + w.id)?.rev === row.rev) {
    ctx.notify?.(w.id);
    await ctx.onWork?.(row);
  }
}
