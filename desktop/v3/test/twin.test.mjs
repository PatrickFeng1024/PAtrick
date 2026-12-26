import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { installTwin } from "../twin.mjs";

const directory = new URL("../", import.meta.url);
const journal =
  process.env.PATRICK_TEST_JOURNAL ?? new URL("journal.mjs", directory);
const start = Date.parse("2026-03-07T18:00:00Z");
async function setup(t, beforeSave) {
  const dir = mkdtempSync(join(process.cwd(), ".twin-test-"));
  const rows = new Map();
  let db,
    clock = start;
  const launch = async () => {
    db = existsSync(journal)
      ? await (await import(journal)).openJournal(dir)
      : {
          get: (k) => rows.get(k),
          all: (k) =>
            [...rows].filter(([id]) => id.startsWith(k)).map(([, v]) => v),
          save: async (k, v, rev = 0) => {
            assert.equal(rows.get(k)?.rev ?? 0, rev);
            rows.set(k, structuredClone({ ...v, rev: rev + 1 }));
            return rows.get(k);
          },
          close: async () => {},
        };
    const ctx = {
      dir,
      api: {},
      views: [],
      db,
      save: (...a) => {
        beforeSave?.(a[4]);
        return db.save(...a);
      },
      now: () => clock,
      settings: () => ({ memory: 2048 }),
    };
    await installTwin(ctx);
    return ctx;
  };
  t.after(async () => {
    await db?.close();
    rmSync(dir, { force: true, recursive: true });
  });
  let ctx = await launch();
  const call = (action, x, d = {}) =>
    ctx.api.item({
      action,
      id: x?.id,
      rev: x?.rev,
      digest: x?.diskDigest,
      ...d,
    });
  const create = (extra = {}) =>
    call("create", null, {
      kind: "memory",
      topic: "report.language",
      projectId: "p",
      text: "周报写中文",
      agents: ["Codex"],
      ...extra,
    });
  const enable = async (extra) => call("confirm", await create(extra));
  const recall = (extra = {}) =>
    ctx.recall({ projectId: "p", agent: "Codex", goal: "写周报", ...extra });
  return {
    dir,
    call,
    create,
    enable,
    recall,
    items: () => ctx.views[0]().items,
    offer: (d) => ctx.offer(d),
    judge: (q) => ctx.judge(q),
    put: (w, rev) => db.save("work:" + w.id, w, rev),
    time: (v) => {
      clock = v;
    },
    restart: async () => {
      await db.close();
      ctx = await launch();
    },
  };
}

test("history remains a candidate, scope and per-agent approval are explicit", async (t) => {
  const f = await setup(t);
  const d = {
    kind: "memory",
    source: "synthetic",
    id: "h1",
    topic: "report",
    text: "周报写中文",
    status: "active",
    global: true,
    agents: ["Codex"],
  };
  const offered = await f.offer(d);
  assert.equal(offered.status, "candidate");
  assert.deepEqual(f.recall(), []);
  await assert.rejects(f.call("confirm", offered), /范围/);
  assert.equal((await f.offer(d)).rev, offered.rev);
  const edit = await f.call("save", offered, {
    text: d.text,
    projectId: "p",
    shared: ["q"],
    agents: ["Codex"],
  });
  const x = await f.call("confirm", edit);
  assert.deepEqual(f.recall(), [{ id: "h1", text: d.text, rev: x.rev }]);
  assert.deepEqual(f.recall({ projectId: "q" }), f.recall());
  for (const extra of [
    { agent: "Antigravity" },
    { agent: null },
    { projectId: null },
    { projectId: "other" },
    { goal: "无关目标" },
    { exclude: ["h1"] },
  ])
    assert.deepEqual(f.recall(extra), []);
  await f.call("disable", x);
  assert.deepEqual(f.recall(), []);
});

test("whole topic precedence before top five, fallback only by agreement, DST inclusive end", async (t) => {
  const f = await setup(t);
  for (let i = 0; i < 5; i++) await f.enable({ projectId: null, global: true });
  const local = await f.enable({
    text: "只交英文",
    validFrom: "2026-03-08",
    validUntil: "2026-03-08",
    zone: "America/New_York",
    resume: true,
  });
  assert.equal(local.until, Date.parse("2026-03-09T04:00:00Z"));
  assert.equal(f.recall().length, 5);
  f.time(local.from);
  assert.deepEqual(
    f.recall().map((x) => x.text),
    ["只交英文"],
  );
  assert.deepEqual(f.recall({ exclude: [local.id] }), []);
  assert.equal(f.recall({ projectId: null }).length, 5);
  f.time(local.until);
  assert.equal(f.recall().length, 5);
  f.time(start);
  await f.enable({ validUntil: start + 1 });
  f.time(start + 1);
  assert.deepEqual(f.recall(), []);
});

test("conflicting peers block, aliases normalize, required context cannot be truncated", async (t) => {
  const f = await setup(t);
  await f.enable({ aliases: ["STATUS"] });
  assert.equal(f.recall({ goal: "ｓｔａｔｕｓ" }).length, 1);
  await f.enable({ text: "改成英文" });
  assert.deepEqual(f.recall(), []);
  await f.enable({
    topic: "other",
    text: "本机保留".repeat(500),
    validUntil: start + 10,
  });
  assert.throws(() => f.recall({ goal: "本机保留" }), /超出/);
});

for (const kind of ["memory", "standard"])
  test(
    kind + " CAS, external edits, snapshots and restore as a candidate",
    async (t) => {
      const f = await setup(t);
      const text = "# 周报\r\n\r\n1. **原文**\r\n";
      const x = await f.enable({ kind, text });
      const path = join(f.dir, x.path);
      assert.equal(readFileSync(path, "utf8"), text);
      assert.equal((await f.call("save", x, { text })).rev, x.rev);
      await assert.rejects(
        f.call("save", x, { text: "---\nstatus: active\n---\n周报" }),
        /INVALID_MARKDOWN/,
      );
      await assert.rejects(
        f.call("save", x, { text: "[越界](file:///example)" }),
        /第 1 行/,
      );
      writeFileSync(path + ".other", "外部周报");
      renameSync(path + ".other", path);
      assert.deepEqual(f.recall(), []);
      await assert.rejects(
        f.call("save", x, { text: "编辑" }),
        /VERSION_CONFLICT/,
      );
      assert.equal(readFileSync(path, "utf8"), "外部周报");
      const latest = await f.call("read", x);
      assert.equal(latest.external, "外部周报");
      const next = await f.call("save", latest, { text: "合并周报" });
      assert.equal(next.status, "candidate");
      assert.equal((await f.call("version", next, { version: 1 })).text, text);
      await f.restart();
      const restored = await f.call("restore", next, { version: 1 });
      assert.equal(restored.version, 3);
      assert.equal(restored.text, text);
      assert.deepEqual(restored.agents, []);
      const concurrent = await Promise.allSettled(
        ["甲", "乙"].map((text) => f.call("save", restored, { text })),
      );
      assert.deepEqual(
        concurrent.map((x) => x.status),
        ["fulfilled", "rejected"],
      );
      assert.equal(readFileSync(path, "utf8"), "甲");
      unlinkSync(path);
      symlinkSync(path + ".other", path);
      await assert.rejects(
        f.call("save", concurrent[0].value, { text: "覆盖" }),
        /VERSION_CONFLICT/,
      );
    },
  );

test("forget removes old versions, prevents same-source replay after restart", async (t) => {
  const f = await setup(t);
  const d = {
    id: "h2",
    source: "synthetic",
    sourceId: "s2",
    kind: "memory",
    projectId: "p",
    topic: "report",
    text: "周报合成正文",
  };
  const x = await f.offer(d);
  const y = await f.call("save", x, { text: "替换合成正文" });
  await f.call("forget", y);
  await f.restart();
  assert.deepEqual(f.items(), []);
  assert.equal(
    (await f.offer({ ...d, id: "replay", text: "另一段" })).forgotten,
    true,
  );
  assert.equal(
    (await f.offer({ ...d, id: "changed", sourceId: "s3" })).forgotten,
    true,
  );
  await assert.rejects(f.call("version", y, { version: 1 }), /忘记/);
  for (const file of readdirSync(f.dir, { recursive: true })) {
    const path = join(f.dir, file);
    if (/\.md$|\.json$|\.old$|objects\//.test(file))
      assert.ok(!readFileSync(path).includes(Buffer.from("合成正文")));
  }
});

const standard = {
  kind: "standard",
  topic: "choice",
  text: '单索引\n```patrick\n{"when":[["hits","GTE",17]],"unless":[["miss","EQ",true]],"choose":"single"}\n```',
};
function query() {
  const fact = (value) => ({
    value,
    verified: true,
    target: "v1",
    ref: "e",
    checker: "c1",
    digest: "a".repeat(64),
    checkedAt: start - 100,
    expiresAt: start + 100,
  });
  return {
    topic: "choice",
    projectId: "p",
    authorized: true,
    target: "v1",
    options: ["double", "single"],
    facts: { hits: fact(18), miss: fact(false) },
  };
}
test("deterministic suggestion checks all conditions, exceptions, expiry and competing choices", async (t) => {
  const f = await setup(t);
  await f.enable({ ...standard, global: true, projectId: null });
  await f.enable({ ...standard, validUntil: start + 10 });
  assert.equal(f.judge(query()).optionId, "single");
  assert.equal(f.judge(query()).auto, false);
  const missing = query();
  delete missing.facts.miss;
  assert.match(f.judge(missing).reason, /证据/);
  const exception = query();
  exception.facts.miss.value = true;
  assert.match(f.judge(exception).reason, /例外/);
  for (const delta of [
    { authorized: false },
    { target: "v2" },
    { options: ["single", "single"] },
    { requiresApproval: true },
    { facts: {} },
    { ownerReply: true },
  ])
    assert.equal(f.judge({ ...query(), ...delta }).mode, "ask");
  await f.enable({
    ...standard,
    validUntil: start + 10,
    text: standard.text.replace("single", "double"),
  });
  assert.match(f.judge(query()).reason, /冲突/);
  f.time(start + 10);
  assert.equal(f.judge(query()).mode, "ask");
});

function sample(i, extra = {}) {
  return {
    id: "w" + i,
    projectId: "p",
    status: "done",
    holdout: {
      topic: "choice",
      group: "g" + i,
      frozen: true,
      independent: true,
      author: "owner",
      exposed: false,
      training: false,
      at: start - 1,
      receipt: "r" + i,
      query: query(),
      choice: "single",
      ...extra,
    },
  };
}
test("holdouts exclude contaminated groups and linked cases, cannot forge adoption or reuse samples", async (t) => {
  const f = await setup(t);
  let x = await f.enable(standard);
  for (let i = 0; i < 6; i++) await f.put(sample(i));
  await f.put(sample(7, { group: "g0", training: true }));
  await f.put(sample(8, { exposed: true }));
  await f.put(sample(9, { author: "agent" }));
  x = await f.call("case", x, { workId: "w1" });
  x = await f.call("confirm", x);
  x = await f.call("evaluate", x, { passed: true });
  assert.equal(x.report.independent, 4);
  assert.equal(x.report.missing, 1);
  await assert.rejects(
    f.call("adopt", x, { reportId: x.report.id, passed: true }),
    /评测/,
  );
  await f.put(sample(10));
  x = await f.call("evaluate", x);
  assert.equal(x.report.passed, true);
  await assert.rejects(f.call("adopt", x, { reportId: "fake" }), /失效/);
  x = await f.call("adopt", x, { reportId: x.report.id });
  assert.equal(x.adopted, true);
  await f.put(sample(10, { choice: "double" }), 1);
  await assert.rejects(f.call("adopt", x, { reportId: x.report.id }), /失效/);
  x = await f.call("save", x, { text: standard.text + "\n新说明" });
  assert.equal(x.adopted, false);
  assert.equal(x.report, null);
  assert.equal(f.judge(query()).mode, "ask");
  x = await f.call("evaluate", x);
  assert.equal(x.report.independent, 0);
});

test("interrupted final commit keeps recovery draft but cannot lend the old authorization", async (t) => {
  let interrupt = true;
  const f = await setup(t, (kind) => {
    if (interrupt && kind === "twin.save")
      throw Error("simulated interruption");
  });
  const x = await f.enable();
  await assert.rejects(
    f.call("save", x, { text: "周报新的草稿" }),
    /VERSION_CONFLICT/,
  );
  interrupt = false;
  await f.restart();
  assert.deepEqual(f.recall(), []);
  const pending = await f.call("read", x);
  assert.equal(pending.pendingText, "周报新的草稿");
  const merged = await f.call("save", pending, { text: pending.pendingText });
  assert.equal(merged.status, "candidate");
  await f.call("forget", merged);
  assert.deepEqual(readdirSync(join(f.dir, "twin-private")), ["fingerprint"]);
});

test("expired reports and sensitive imports fail closed", async (t) => {
  const f = await setup(t);
  await assert.rejects(
    f.offer({ id: "secret", kind: "memory", text: "password = example-only" }),
    /敏感/,
  );
  for (let i = 0; i < 5; i++) await f.put(sample(i));
  let x = await f.enable({ ...standard, validUntil: start + 5 });
  x = await f.call("evaluate", x);
  assert.equal(x.report.passed, true);
  f.time(start + 5);
  await assert.rejects(f.call("adopt", x, { reportId: x.report.id }), /失效/);
});

test("React editor and inert preview render without exposing resource attributes", async (t) => {
  const { build } = await import("esbuild");
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { renderToStaticMarkup } = require("react-dom/server");
  const { createElement } = require("react");
  const file = new URL("Twin.jsx", directory);
  const { outputFiles } = await build({
    stdin: {
      contents: readFileSync(file, "utf8") + "\nexport {Preview};",
      resolveDir: fileURLToPath(directory),
      loader: "jsx",
    },
    jsx: "automatic",
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["react", "react/*"],
    loader: { ".css": "empty" },
    write: false,
  });
  const mod = { exports: {} };
  // Only the local component bundle runs here. Synthetic Markdown stays data.
  new Function("require", "module", outputFiles[0].text)(require, mod);
  const { default: Twin, Preview } = mod.exports;
  const preview = renderToStaticMarkup(
    createElement(Preview, {
      text: "**你好** ![图](https://example.invalid/img) <script>alert(1)</script> [点](file:///demo)",
    }),
  );
  assert.match(preview, /<strong>你好<\/strong>/);
  assert.doesNotMatch(preview, /<script|<img| href=| src=/);
  const f = await setup(t);
  await f.enable();
  const ui = renderToStaticMarkup(
    createElement(Twin, {
      state: { items: f.items(), projects: [{ id: "p", name: "合成项目" }] },
      projectId: "p",
    }),
  );
  assert.match(ui, /周报写中文/);
  assert.match(ui, /判断标准/);
});

test("large search indexes only select topics and never authorize stale documents", async (t) => {
  const f = await setup(t);
  for (let i = 0; i < 66; i++)
    await f.enable({ topic: "choice." + i, text: "answer_" + i + "!" });
  const goal = "answer_59!";
  const [hit] = f.recall({ goal });
  assert.equal(hit.text, goal);
  const item = f.items().find((x) => x.id === hit.id);
  writeFileSync(join(f.dir, item.path), "externally changed");
  assert.ok(!f.recall({ goal }).some((x) => x.id === hit.id));
  await f.enable({ topic: "choice.59", text: "conflict" });
  assert.ok(!f.recall({ goal }).some((x) => x.id === hit.id));
});
