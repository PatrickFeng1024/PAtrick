import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { publicQuery, citation } from "../internet.mjs";
import { runtime } from "../runtime.mjs";
import sample from "./fixtures/compare-retrieval.json" with { type: "json" };

const query = "public information retrieval approaches";
const reference = {
  title: "Synthetic study",
  url: "https://docs.example.org/indexes",
  excerpt: "同一批样本中，增强关键词命中 17 条，新增 80 MB。",
};
const receipt = {
  queries: [query],
  sources: [
    reference,
    reference,
    { ...reference, url: "http://localhost/private" },
  ],
};
test("public search terms and inert HTTPS references have explicit boundaries", () => {
  for (const value of [
    "localhost 8000",
    "token: FAKE",
    "客户信息",
    "secret A1",
    "john@example.org",
    "127.0.0.1",
    "~/docs",
    "/Users/user/project",
    "private-workspace update",
    "公开 13700000000",
    "W3C\\nopen",
    "a".repeat(200),
  ])
    assert.equal(
      publicQuery(value, ["/Users/test/private-workspace"]),
      undefined,
    );
  assert.equal(publicQuery(query), query);
  for (const url of [
    "file:///config",
    "http://localhost",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://user:pw@host.org/",
    "https://home.local/",
    "https://site.org?token=test",
    "javascript:alert(2)",
  ])
    assert.equal(citation({ ...reference, url }), undefined);
  assert.equal(citation(reference).url, reference.url);
});
async function start(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "accept-web-")),
    agent = options.agent ?? "Codex",
    calls = [],
    search = [];
  const provider = {
    probe: async () => ({ available: true, models: [] }),
    search: async (input) => {
      search.push(input);
      return options.search ? options.search(input) : receipt;
    },
    run: async (input) => {
      calls.push(input);
      if (input.checkpoint) return { text: JSON.stringify(sample.final) };
      const p = JSON.parse(input.prompt);
      let out;
      if (p.ownerText) out = { steps: [{ task: "核对方案", agent }] };
      else if (p.stepNumber) out = sample.issue;
      else if (p.operation === "prepare-public-query")
        out = { query: options.query ?? query };
      else if (p.operation === "compare-alternatives") {
        out = structuredClone(sample.review);
        if (p.sources["web-1"]) out.candidates[2].source = "web-1";
      }
      return { text: JSON.stringify(out) };
    },
  };
  if (options.localOnly) delete provider.search;
  const { api, close } = await runtime({
    dir,
    changed() {},
    providers: { [agent]: provider },
  });
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const settings = (onlineResearch) =>
    api.preferences({
      ...api.snapshot().settings,
      agents: [agent],
      ...(onlineResearch === undefined ? {} : { onlineResearch }),
    });
  await settings(options.online);
  assert.equal(api.snapshot().settings.onlineResearch, options.online ?? true);
  await api.probe();
  async function wait(fn) {
    for (let i = 0; i < 400; i++) {
      const w = api.snapshot().works[0];
      if (fn(w)) return w;
      await sleep(10);
    }
    assert.fail("workflow timeout");
  }
  const id = "internet",
    d = { id, manual: agent };
  await api.draft({
    id,
    text:
      sample.goal + " 合成标记 PRIVATE-DO-NOT-SHARE。" + (options.extra ?? ""),
  });
  const preview = await api.preview(d);
  await api.submit({ ...d, digest: preview.digest });
  const plan = await wait((w) => w.phase === "confirm");
  await api.confirm({ id, rev: plan.rev });
  const reply = (w, details) =>
    api.reply({
      id,
      generation: w.generation,
      questionId: w.question.id,
      revision: w.question.revision,
      ...details,
    });
  return { calls, search, settings, wait, reply };
}
for (const agent of ["Codex", "Antigravity"])
  test(
    agent + " public-only lookup → grounded comparison → preserved record",
    async (t) => {
      const f = await start(t, { agent });
      const w = await f.wait((w) => w.question?.revision === 2);
      assert.equal(f.search.length, 1);
      assert.deepEqual(Object.keys(f.search[0]).sort(), [
        "model",
        "query",
        "signal",
      ]);
      assert.equal(f.search[0].query, query);
      assert.ok(!JSON.stringify(f.search).includes("PRIVATE"));
      assert.equal(w.question.internet.agent, agent);
      assert.equal(w.question.internet.sources.length, 1);
      assert.equal(w.question.internet.sources[0].url, reference.url);
      assert.equal(w.question.research.candidates[2].source, "web-1");
      assert.equal(w.question.options.length, 2);
      assert.ok(f.calls.every((o) => !o.write));
      await f.reply(w, { optionId: w.question.options[0].id });
      const done = await f.wait((w) => w.phase === "accept");
      assert.deepEqual(done.decisions[0].internet, w.question.internet);
      assert.equal(f.calls.at(-1).prompt, w.question.options[0].instruction);
    },
  );
for (const [label, opts, count, state] of [
  ["provider lacks search capability", { localOnly: true }, 0, "unavailable"],
  ["explicitly turned off", { online: false }, 0, undefined],
  ["owner forbids external search", { extra: "不要联网" }, 0, "blocked"],
  ["sensitive query", { query: "秘密账号 pass123" }, 0, "blocked"],
  [
    "no executed query",
    { search: () => ({ ...receipt, queries: [] }) },
    1,
    "unavailable",
  ],
  [
    "no usable citations",
    { search: () => ({ ...receipt, sources: [] }) },
    1,
    "unavailable",
  ],
  [
    "network failure",
    {
      search: () => {
        throw Error("offline");
      },
    },
    1,
    "unavailable",
  ],
])
  test(label + " never fabricates web evidence", async (t) => {
    const f = await start(t, opts);
    const w = await f.wait((w) => w.question?.revision === 2);
    assert.equal(f.search.length, count);
    if (opts.localOnly)
      assert.deepEqual(
        f.calls.map((c) => JSON.parse(c.prompt).operation),
        [undefined, undefined, "compare-alternatives"],
      );
    assert.equal(w.question.internet?.state, state);
    assert.equal(w.question.options.length, 2);
    assert.ok(
      w.question.research.candidates.every((row) => row.source === "goal"),
    );
  });
for (const event of ["reply", "revoke"])
  test(event + " interrupts search and prevents a stale card", async (t) => {
    const f = await start(t, {
      search: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("cancelled")), {
            once: true,
          }),
        ),
    });
    const w = await f.wait(
      (w) => w.question?.researching && f.search.length === 1,
    );
    if (event === "reply") {
      await f.reply(w, { text: "本人直接决定" });
      const done = await f.wait((w) => w.phase === "accept");
      assert.equal(done.decisions.length, 1);
      assert.equal(f.calls.at(-1).prompt, "本人直接决定");
    } else {
      await f.settings(false);
      const paused = await f.wait((w) => w.question?.revision === 2);
      assert.deepEqual(paused.question.options, []);
      assert.match(paused.question.note, /许可已变更/);
    }
    assert.ok(f.search[0].signal.aborted);
    assert.equal(
      f.calls.some((o) => o.prompt.includes("compare-alternatives")),
      false,
    );
  });

test("explicit tradeoffs and missing public research can trigger search, not private clarifications", async () => {
  const { needsComparison } = await import("../research.mjs");
  const w = { onlineResearch: true, goal: "比较无障碍基线" };
  assert.equal(needsComparison(w, { title: "应选择哪一种基线？" }, {}), true);
  assert.equal(
    needsComparison(w, { title: "请提供官网公开调研材料" }, { kind: "fact" }),
    true,
  );
  assert.equal(
    needsComparison(w, { title: "请提供客户的官网账号" }, { kind: "fact" }),
    false,
  );
  assert.equal(
    needsComparison(
      w,
      { title: "确定支付吗？", requiresApproval: true },
      { kind: "tradeoff" },
    ),
    false,
  );
});

test("private questions and unsafe deep queries never reach the public search service", async () => {
  const { researchQueries } = await import("../research.mjs");
  let calls = 0;
  const reviewer = async () => {
    calls++;
    return {
      output: {
        query,
        directions: ["retrieval indexing", "/private/report", "inverted index"],
      },
    };
  };
  const work = { goal: "比较搜索策略", roots: [] };
  assert.deepEqual(
    await researchQueries(
      work,
      { title: "内部客户检索选哪种？", options: [] },
      reviewer,
    ),
    [],
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await researchQueries(
      work,
      { title: "公开检索选哪种？", options: [] },
      reviewer,
    ),
    [],
  );
  assert.equal(calls, 1);
});
