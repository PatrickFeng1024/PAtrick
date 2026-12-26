// Explicit opt-in. Never send user history, a project, or test labels.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Codex from "../codex.mjs";
import * as Antigravity from "../agy.mjs";
import { researchRequest, compare } from "../research.mjs";
import { parsed } from "../routing.mjs";
import data from "./fixtures/compare-retrieval.json" with { type: "json" };
const agent = process.argv[2];
assert.equal(process.env.PATRICK_LIVE, "1");
assert.ok(["Codex", "Antigravity"].includes(agent));
const provider = { Codex, Antigravity }[agent];
const status = await provider.probe();
assert.ok(status.available && !status.blocked, "Agent unavailable");
const cwd = await mkdtemp(join(tmpdir(), "p3-research-"));
try {
  const prompt = researchRequest(
    { goal: data.goal },
    { title: data.issue.question },
  );
  const response = await provider.run({
    cwd,
    model: status.model,
    prompt,
    write: false,
    signal: AbortSignal.timeout(180000),
  });
  const output = parsed(response);
  const card = compare(prompt, output);
  if (!card.research)
    console.error(
      "invalid structured comparison",
      JSON.stringify(output).slice(0, 2600),
    );
  assert.equal(card.research?.candidates.length, 3);
  assert.equal(card.options.length, 2);
  assert.ok(
    card.options.every((o) => o.feasible && o.pros.length && o.cons.length),
  );
  assert.ok(
    card.research.candidates.some(
      (o) => !o.feasible && /向量|15/.test(o.quote),
    ),
  );
  console.log(
    agent,
    "synthetic local comparison OK",
    card.options.map((o) => o.title),
  );
} finally {
  await rm(cwd, { recursive: true, force: true });
}
