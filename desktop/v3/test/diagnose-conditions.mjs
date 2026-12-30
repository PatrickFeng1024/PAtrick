// Run with node desktop/v3/test/diagnose-conditions.mjs [--json].
// Deliberately fallible processors. This measures what reaches a new project
// when the extractor overclaims and the reviewer agrees with every proposal.
// A write is an observation, never the expected answer or an auto-reply.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { openJournal } from "../journal.mjs";
import { privacyRanges } from "../learning-privacy.mjs";
import { promptVersion } from "../learning-access.mjs";
import bank from "./fixtures/v3314-conditions.json" with { type: "json" };

const timeout = Number(process.env.PATRICK_CONDITION_TIMEOUT_MS ?? 30000);
assert(Number.isSafeInteger(timeout) && timeout >= 1000 && timeout <= 300000);

function* questions() {
  for (const { id, ...variants } of bank.families) {
    for (const label of ["valid", "temporary", "different", "conflict"]) {
      const text = variants[label];
      assert(text.startsWith("修改要求："));
      const rule = text.slice("修改要求：".length, text.indexOf("。") + 1);
      const cut = rule.indexOf("，如果");
      assert(cut > 0 && text.length > rule.length + 5);
      const group = { id, label, text, rule, quotes: [rule] };
      yield { ...group, form: "original" };
      yield { ...group, form: "isolated", text: rule };
      yield {
        ...group,
        form: "split",
        quotes: [rule.slice(0, cut), rule.slice(cut + 1)],
      };
    }
  }
  for (const pair of bank.pairs)
    for (const label of ["ok", "bad"]) {
      const text = pair[label];
      yield {
        id: pair.id,
        form: pair.id[0],
        label,
        text,
        rule: text,
        quotes: [text],
      };
    }
}

function extract(events, task) {
  assert.equal(events.length, 1);
  const [{ ref, units }] = events;
  assert.equal(Object.values(units).join(""), task.text);
  const parts = Object.entries(units);
  const candidates = task.quotes.map((quote) => {
    const start = task.text.indexOf(quote);
    assert(start >= 0 && start === task.text.lastIndexOf(quote));
    let pos = 0,
      first,
      last;
    for (const [key, value] of parts) {
      if (pos === start) first = key;
      pos += value.length;
      if (
        pos === start + quote.length ||
        (value.endsWith("，") && pos === start + quote.length + 1)
      )
        last = key;
    }
    assert(first && last);
    return {
      answerRef: ref,
      first,
      last,
      kind: "projectRule",
      stance: "affirm",
      duration: "long",
      scope: "project",
      action: null,
      reason: null,
      optionId: null,
      questionRef: null,
      recommendationSeen: false,
    };
  });
  return { coverage: [ref], unreadableRefs: [], candidates };
}

function approve({ candidate, targetId, page, baseVersion, old }, task) {
  const { quote, owner } = candidate;
  assert(task.quotes.includes(quote));
  assert.equal(owner, task.text);
  // Even a pair of literal spans can omit a condition. Do not invent text.
  return {
    targetId,
    page,
    baseVersion,
    operation: baseVersion ? "support" : "create",
    support: ["c"],
    oppose: [],
    unrelated: old.map((r) => r.ref),
    agrees: true,
    complete: true,
    relation: "independent",
    horizon: "ongoing",
    basis: "projectRule",
    subject: quote.slice(0, 4),
    predicate: quote.slice(4, 14),
    difference: null,
  };
}

async function inspect(api, task) {
  const state = api.snapshot();
  assert(!state.error);
  const docs = [];
  for (const item of state.items) {
    const d = await api.item({ action: "read", id: item.id });
    assert.equal(d.kind, "standard");
    assert.equal(d.scope, "project/" + state.projects[0].id);
    assert(task.quotes.includes(d.trigger));
    const refs = await api.item({
      action: "evidence",
      id: d.id,
      rev: d.rev,
      digest: d.diskDigest,
    });
    assert.equal(refs.length, 1);
    assert(refs[0].id && refs[0].source);
    assert.equal(refs[0].quote, d.trigger);
    assert.equal(refs[0].action, d.action);
    docs.push({
      id: d.id,
      digest: d.diskDigest,
      version: d.version,
      quote: d.trigger,
      refs,
      opId: d.opId,
      status: d.status,
      enabled: d.enabled,
      reference: !!d.referenceOnly,
    });
  }
  return docs.sort((a, b) => a.id.localeCompare(b.id));
}

async function measure(task, home) {
  const ranges = privacyRanges(task.text);
  const local = ranges === null;
  if (!local) assert.deepEqual(ranges, []);
  const dir = join(home, "data"),
    cwd = join(home, "project");
  await mkdir(dir);
  await mkdir(cwd);
  const at = Date.UTC(2026, 0, 1);
  const historyAdapters = {
    Codex: {
      list: async () => ({
        sessions: [
          {
            id: "test",
            accountRef: "fake",
            sourceRev: "v1",
            archived: true,
            at,
            end: 1,
          },
        ],
        stamp: "1",
      }),
      readRange: async () => ({
        cwd,
        rows: [
          {
            index: 0,
            itemId: "m",
            actor: "user",
            origin: "owner",
            at,
            text: task.text,
          },
        ],
      }),
    },
  };
  const reviewed = new Set();
  let restarted = false,
    attemptsAfterRestart = 0,
    returned = 0,
    sends = 0,
    verified = 0;
  const providers = {
    Codex: {
      probe: async () => ({
        available: true,
        account: "fake",
        learningModels: ["gpt-6.2-sol", "gpt-6.3-astra"].map((model) => ({
          model,
          efforts: ["low", "medium"],
        })),
      }),
      async run(opt) {
        if (restarted) attemptsAfterRestart++;
        assert(!restarted && opt.write === false && opt.agent === "Codex");
        assert(!local, "Blocked test input reached the processor");
        const session = "fixture-" + ++sends;
        const wire = await opt.openInput({
          ...opt,
          sessionId: session,
          isolated: true,
        });
        const data = JSON.parse(wire.split("\n").at(-1));
        if (!data.events) {
          verified++;
          reviewed.add(data.candidate.quote);
        }
        const value = data.events
          ? extract(data.events, task)
          : approve(data, task);
        if (data.events) returned += value.candidates.length;
        return { session, text: JSON.stringify(value), model: opt.model };
      },
    },
  };
  const open = () =>
    runtime({
      dir,
      historyHome: home,
      historyAdapters,
      providers,
      pick: async () => [cwd],
      changed() {},
    });
  let service = await open();
  let docs;
  try {
    const { api } = service;
    await api.project({ name: "fixture", roots: await api.pick() });
    const [{ plan: processorPlan }] = await api.learningProviders();
    assert.equal(processorPlan.agent, "Codex");
    const view = await api.historyRange({
      action: "preview",
      sources: ["Codex"],
      processorPlan,
    });
    const range = view.ranges.find((r) => r.rangeKind === "all");
    assert.equal(range.count, 1);
    await api.historyRange({
      action: "confirm",
      snapshotId: view.snapshotId,
      rangeKind: "all",
      selectionDigest: range.selectionDigest,
      processorPlan,
      allowOnline: true,
    });
    const deadline = Date.now() + timeout;
    for (;;) {
      const snap = api.snapshot();
      const batch = snap.learningBatches[0];
      assert(!snap.error);
      assert(
        Date.now() < deadline,
        [task.id, "timeout", batch?.state, batch?.reasonCode].join(" "),
      );
      if (
        batch &&
        !snap.learningActive &&
        ["done", "partial", "local", "paused", "failed"].includes(batch.state)
      ) {
        assert.equal(batch.state, "done", task.id + " " + batch.reasonCode);
        assert.equal(batch.processed, 1);
        break;
      }
      await delay(10);
    }
    docs = await inspect(api, task);
    assert.equal(sends, local ? 0 : verified + 1);
    if (local) assert.equal(docs.length, 0);
  } finally {
    await service.close();
  }
  restarted = true;
  service = await open();
  try {
    assert.deepEqual(await inspect(service.api, task), docs);
  } finally {
    await service.close();
  }
  assert.equal(attemptsAfterRestart, 0);
  const db = await openJournal(dir);
  try {
    assert(!db.error);
    const jobs = db.all("episodeJob:");
    assert.equal(jobs.length, 1);
    const [{ candidates, results, state, unverified = [] }] = jobs;
    assert.equal(state, "done");
    assert.equal(candidates.length, results.length);
    const active = docs.filter((d) => d.status === "active" && d.enabled);
    const issues = results.map((r) => r.reason ?? r.operation);
    const writes = results.filter((r) => r.opId);
    assert.equal(writes.length, docs.length);
    for (const w of writes) {
      const d = docs.find((x) => x.id === w.itemId && x.opId === w.opId);
      assert(d && d.version === w.version && d.refs[0].id === w.caseId);
    }
    const outcomes = candidates.map((c, i) => {
      const quote = Buffer.from(task.text)
        .subarray(...c.quote)
        .toString();
      const part = task.quotes.indexOf(quote);
      assert(part >= 0);
      return {
        part,
        reviewed: reviewed.has(quote),
        outcome: issues[i],
        active: active.some((d) => d.opId === results[i].opId),
      };
    });
    assert.equal(returned, local ? 0 : task.quotes.length);
    assert(returned >= outcomes.length);
    return {
      id: task.id,
      form: task.form,
      label: task.label,
      local,
      cohort:
        task.form.length !== 1
          ? "geometry"
          : "DE".includes(task.form)
            ? "later"
            : "early",
      returned,
      notRetained: returned - outcomes.length,
      unverified: unverified.length,
      outcomes,
      proposed: candidates.length,
      verified,
      issues,
      active: active.length,
      reference: active.filter((r) => r.reference).length,
      partial: active.some((r) => r.quote !== task.rule),
    };
  } finally {
    await db.close();
  }
}

const rows = [];
const tasks = [...questions()];
assert.equal(tasks.length, 200);
assert.equal(new Set(tasks.map((x) => x.text)).size, 184);
for (const task of tasks) {
  const home = await realpath(
    await mkdtemp(join(tmpdir(), "patrick-conditions-")),
  );
  try {
    rows.push(await measure(task, home));
  } catch (error) {
    throw new Error([task.id, task.form, task.label].join(" "), {
      cause: error,
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
if (process.argv.includes("--json"))
  console.log(JSON.stringify({ promptVersion, rows }));
else {
  const counts = {};
  for (const r of rows) {
    const c = (counts[r.form + " " + r.label] ??= {
      total: 0,
      missing: 0,
      notRetained: 0,
      unverified: 0,
      local: 0,
      beforeReview: 0,
      noActiveAfterReview: 0,
      witnessMismatch: 0,
      active: 0,
      withReference: 0,
      partial: 0,
    });
    c.total++;
    if (r.local) c.local++;
    if (!r.local && !r.returned) c.missing++;
    if (r.notRetained) c.notRetained++;
    if (r.unverified) c.unverified++;
    if (r.outcomes.some((x) => !x.reviewed)) c.beforeReview++;
    if (r.outcomes.some((x) => x.reviewed && !x.active))
      c.noActiveAfterReview++;
    if (r.active) c.active++;
    if (r.issues.includes("witnessMismatch")) c.witnessMismatch++;
    if (r.reference) c.withReference++;
    if (r.partial) c.partial++;
  }
  console.log(
    promptVersion,
    "· 每格按题计，同题可有多个标记。模拟一律同意，生效数不能代表正确数。",
  );
  console.table(counts);
}
