import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  anchorEvent,
  restoredCases,
  materialize,
} from "../episode-consolidator.mjs";
import {
  numberUnits,
  projectTextRange,
  selectedUnit,
} from "../learning-units.mjs";
import { promptVersion } from "../learning-access.mjs";

// Fictional. One additional duty, equivalent paraphrase, four refusals,
// a nearby restriction and a separate sentence. ◆ marks the exact quote.
export const rows = JSON.parse(
  readFileSync(
    new URL("fixtures/v3311-additive.json", import.meta.url),
    "utf8",
  ),
);
const at = Date.UTC(2026, 8, 1);

// Follow the parser's real selection boundaries. An unavailable selection
// never counts as admission to review.
export function read(
  text,
  wanted = text,
  version = promptVersion,
  candidate = {},
  patch = {},
) {
  const source = { text };
  numberUnits({ ref: "e0", text, start: 0 }, source);
  const start = text.indexOf(wanted);
  assert(start >= 0 && start === text.lastIndexOf(wanted));
  let first, last;
  for (const [key, [from, to]] of source.bounds) {
    if (from <= start && start < to) first = key;
    if (from < start + wanted.length && start + wanted.length <= to) last = key;
  }
  const pos = selectedUnit(source, first, last);
  if (!pos) return;
  const quote = projectTextRange(text, [
    Buffer.byteLength(text.slice(0, pos.from)),
    Buffer.byteLength(text.slice(0, pos.to)),
  ]);
  if (
    Buffer.from(text)
      .subarray(...quote)
      .toString()
      .trim() !== wanted.trim()
  )
    return;
  const events = [{ actor: "user", origin: "owner", at, text, eventId: "e" }];
  const job = {
    anchors: events.map(anchorEvent),
    scanner: true,
    extractorVersion: version,
    projectId: "p",
    sessionKey: "s",
    jobId: "j",
    workId: "w",
    ...patch,
  };
  job.cases = restoredCases(job, events);
  if (!job.cases.length) return;
  return materialize(
    job,
    {
      index: 0,
      caseId: job.cases[0].caseId,
      quote,
      action: quote,
      kind: "standard",
      projectBasis: "projectRule",
      perItem: true,
      scope: "project",
      stance: "affirm",
      duration: "long",
      ...candidate,
    },
    events,
  );
}
