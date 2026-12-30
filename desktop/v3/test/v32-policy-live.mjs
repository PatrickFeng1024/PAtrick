// Explicit local opt-in only. Node's test discovery may import this module.
// PATRICK_LIVE=1 node test/v32-policy-live.mjs /private/tmp/pa32product.<id>/policy-report.json
import assert from "node:assert/strict";
import { mkdtemp, rm, open, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isolatedTransport,
  recommendLearningPlan,
} from "../learning-access.mjs";
import {
  agents,
  batchPrompt,
  cutoff,
  decode,
  inputDigest,
  keyDigest,
  promptVersion,
  replay,
  schema,
  score,
  verifySnapshot,
} from "./v32-policy-fixture.mjs";

const timeoutMs = 90000;
const count = 3;
const now = () => performance.now();
const elapsed = (start) => Math.round(now() - start);
const safeCodes = new Set([
  "TIMEOUT",
  "LOGIN",
  "ISOLATION",
  "PROTOCOL",
  "UNAVAILABLE",
  "MODEL",
  "QUOTA",
  "RATE_LIMIT",
  "CODEX",
  "ABORT_ERR",
  "VERSION",
  "binding",
  "format",
  "oversize",
]);
function code(e) {
  return e?.name === "TimeoutError"
    ? "TIMEOUT"
    : safeCodes.has(e?.code)
      ? e.code
      : "unverified";
}

// Only the validated flat decision object leaves this function. Never persist
// provider text, account identifiers, session identifiers, diagnostics or URLs.
export async function assessBatch(
  provider,
  plan,
  sessions,
  batchTimeoutMs = timeoutMs,
) {
  verifySnapshot();
  // Includes cold CLI startup and all 40 cases. The product router owns its
  // separate eight-second deadline for each interactive question.
  assert.ok(
    Number.isSafeInteger(batchTimeoutMs) &&
      batchTimeoutMs > 0 &&
      batchTimeoutMs <= 180000,
  );
  const signal = AbortSignal.timeout(batchTimeoutMs);
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "pa32-batch-"));
  const start = now();
  let firstMs = null,
    initializedMs = null,
    actualModel = null,
    requests = 0;
  try {
    const receipt = await isolatedTransport({
      stage: "verify",
      plan,
      signal,
      prompt: batchPrompt(),
      sessionUsed: (id) => sessions.has(id),
      check: verifySnapshot,
      dispatch: (id) => {
        assert.equal(requests, 0);
        requests++;
        sessions.add(id);
        initializedMs = elapsed(start);
      },
      analyze: async ({ accountRef, model, effort, openInput, write }) => {
        const result = await provider.run({
          accountRef,
          model,
          effort,
          write,
          cwd,
          signal,
          openInput,
          schema: structuredClone(schema),
          onText: () => {
            firstMs ??= elapsed(start);
          },
        });
        // Codex returns thread.model (initialization), not an inference receipt.
        if (plan.agent === "Antigravity" && result.model === model)
          actualModel = model;
        if (
          typeof result.text !== "string" ||
          Buffer.byteLength(result.text) > 8192 ||
          (result.text.match(/:/g) ?? []).length !== schema.required.length
        )
          throw Object.assign(Error("format"), { code: "format" });
        assert.deepEqual(result.output, JSON.parse(result.text));
        return { ...result, sessionId: result.session };
      },
    });
    return {
      requests,
      batchMs: elapsed(start),
      initializedMs,
      firstMs,
      actualModel,
      votes: decode(receipt.value),
    };
  } catch (e) {
    return {
      requests,
      batchMs: elapsed(start),
      initializedMs,
      firstMs,
      actualModel,
      error: code(e),
    };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function variation(rounds, field) {
  const changed = rounds[0].rows
    .filter((r, i) => rounds.some((round) => round.rows[i][field] !== r[field]))
    .map((r) => r.id);
  const scores = rounds.map(
    (r) => (field === "actual" ? r.policy : r.model).coverage,
  );
  return { min: Math.min(...scores), max: Math.max(...scores), changed };
}

async function measure(agent) {
  const fixed = score(await replay(agent));
  const rounds = [];
  const result = { fixed, rounds, status: "unverified" };
  if (!fixed.passed)
    return { ...result, status: "failed", error: "fixed-regression" };
  const provider =
    agent === "Codex"
      ? await import("../codex.mjs")
      : await import("../agy.mjs");
  const p = await provider.probe({ learning: true });
  if (!p.available || !p.account || p.blocked)
    return { ...result, error: p.blocked ? "QUOTA" : "UNAVAILABLE" };
  const plan = recommendLearningPlan({
    agent,
    accountRef: p.account,
    isolated: true,
    models: agent === "Codex" ? p.learningModels : p.models,
  });
  if (!plan || !/^(?:gpt|gemini)-[a-z0-9.-]{1,60}$/.test(plan.verify.model))
    return { ...result, error: "MODEL" };
  result.version = /^\d+\.\d+\.\d+$/.test(p.version) ? p.version : null;
  result.model = plan.verify.model;
  result.effort = plan.verify.effort ?? null;
  const sessions = new Set();
  for (let round = 1; round <= count; round++) {
    const { votes, ...timing } = await assessBatch(provider, plan, sessions);
    if (!votes) {
      rounds.push({ round, ...timing });
      console.log(agent, round, timing.error, timing.requests, timing.batchMs);
      if (
        [
          "LOGIN",
          "ISOLATION",
          "QUOTA",
          "RATE_LIMIT",
          "binding",
          "MODEL",
          "VERSION",
        ].includes(timing.error)
      )
        break;
      continue;
    }
    const scored = score(await replay(agent, votes));
    rounds.push({ round, ...timing, ...scored });
    console.log(
      agent,
      round,
      "model",
      scored.model.correct,
      scored.model.unauthorized,
      "policy",
      scored.policy.correct,
      scored.policy.unauthorized,
      timing.batchMs,
    );
  }
  return { ...result, ...summarizeRounds(rounds) };
}

// Do not turn an incomplete run into an abstention, average away a failed
// round, or give credit for multiple attempts at the same round.
export function summarizeRounds(rounds) {
  if (
    rounds.length !== count ||
    rounds.some(
      (r, i) =>
        r.round !== i + 1 ||
        r.requests !== 1 ||
        r.error ||
        !r.model ||
        !r.policy ||
        r.rows?.length !== 40,
    )
  ) {
    return { status: "unverified", variation: { policy: null, model: null } };
  }
  const modelStatus = rounds.every((r) => r.model.passed) ? "passed" : "failed";
  return {
    status:
      rounds.every((r) => r.passed) && modelStatus === "passed"
        ? "passed"
        : "failed",
    modelStatus,
    variation: {
      policy: variation(rounds, "actual"),
      model: variation(rounds, "proposal"),
    },
  };
}

async function main(path) {
  verifySnapshot();
  assert.equal(
    keyDigest,
    "87785ebb8ef920c58005434320e077b6a3a1ba73b42e67db0135e4b1c2d03fea",
  );
  assert.match(
    path,
    /^\/private\/tmp\/pa32product\.[a-zA-Z0-9]+\/policy-report\.json$/,
  );
  const dir = dirname(path);
  assert.equal(await realpath(dir), dir);
  const info = await stat(dir);
  assert.ok(
    info.isDirectory() &&
      info.uid === process.getuid() &&
      (info.mode & 0o077) === 0,
  );
  const file = await open(path, "wx", 0o600);
  try {
    const report = {
      promptVersion,
      inputDigest,
      keyDigest,
      cutoff: new Date(cutoff).toISOString(),
      synthetic: true,
      questions: 40,
      roundsPerAgent: count,
      timeoutMs,
      search: false,
      promptBytes: Buffer.byteLength(batchPrompt()),
      schemaBytes: Buffer.byteLength(JSON.stringify(schema)),
      baseline: "incomparable-no-matched-v3.1-snapshot",
      personalAccuracy: "unverified",
      variants: {
        A: "unmeasured",
        B: "unmeasured",
        C: "unmeasured",
        combined: "fixed-history-live-assessment-host-routing",
      },
      timing:
        "batchMs shared by 40 questions; localMs is per-question host time; single-question provider latency unmeasured",
      agents: {},
    };
    for (const agent of agents) {
      try {
        report.agents[agent] = await measure(agent);
      } catch (e) {
        report.agents[agent] = { status: "unverified", error: code(e) };
      }
      console.log(
        agent,
        report.agents[agent].status,
        report.agents[agent].error ?? "",
      );
    }
    const runs = Object.values(report.agents);
    report.status = runs.some((r) => r.status === "failed")
      ? "failed"
      : runs.every((r) => r.status === "passed")
        ? "passed"
        : "unverified";
    await file.writeFile(JSON.stringify(report, null, 2) + "\n");
    if (
      report.status !== "passed" ||
      runs.some((r) => r.modelStatus !== "passed")
    )
      process.exitCode = 1;
  } finally {
    await file.close();
  }
}
if (
  process.env.PATRICK_LIVE === "1" &&
  process.argv[1] === fileURLToPath(import.meta.url) &&
  !process.env.NODE_TEST_CONTEXT
) {
  main(process.argv[2]).catch((e) => {
    console.error("Policy verification stopped", code(e));
    process.exitCode = 1;
  });
}
