// Opt in: from desktop/v3, node test/v32-bench.mjs [--report /path/to/new-report.txt]
// Failed thresholds set exit status 1 after writing the report.
// Offline G8 host benchmark. Only the temporary source copies and synthetic
// profiles are used. The measured children run one at a time, never in parallel.
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { tmpdir, platform } from "node:os";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setImmediate as yieldTurn } from "node:timers/promises";

const here = fileURLToPath(import.meta.url);
const source = resolve(import.meta.dirname, "..");
const revision = "74873818";
const stamp = Date.UTC(2025, 0, 1);
const expired = stamp + 86400000;
const deadline = Date.UTC(2099, 0, 1);
const editions = ["v31", "v32"];
const types = ["regular", "synonym", "conflict", "miss", "expired"];
const MiB = 1024 ** 2;
const round = (n) => Math.round(n * 100) / 100;
const hash = (data) => createHash("sha256").update(data).digest("hex");
const fingerprint = (...values) => hash(JSON.stringify(values));
const iso = (ms) => new Date(ms).toISOString();
const id = (n) => "g" + String(n).padStart(5, "0");
const token = (n) => "subject" + String(n).padStart(4, "0");
const project = (n) => "project" + (n % 100);
const model = { agent: "Codex", accountRef: "bench", sessionId: "offline" };
const load = (tree, file) =>
  import(pathToFileURL(join(tree, file + ".mjs")).href);
const exec = (cmd, args) =>
  execFileSync(cmd, args, { cwd: source, encoding: "utf8" }).trim();
const size = (path) => +exec("du", ["-sk", path]).split(/\s+/)[0] / 1024;
const nameOf = (root, version) => join(root, version, "desktop", "v3");
const profile = (root, version) => join(root, version, "profile");
const directories = new Set();

function write(path, text) {
  const base = dirname(path);
  if (!directories.has(base)) {
    mkdirSync(base, { recursive: true, mode: 0o700 });
    directories.add(base);
  }
  writeFileSync(path, text, { mode: 0o600, flag: "wx" });
}

function sample(i) {
  // 100 memories per project. The 500 global rules (50 topics x 10)
  // remain in scope for every query, independent of project selection.
  if (i < 10000) {
    const lane = Math.floor(i / 100);
    const text = "memo" + id(i);
    return {
      id: id(i),
      kind: "memory",
      topic: text,
      projectId: project(i),
      text,
      alias: "syn" + id(i),
      until: lane === 99 ? expired : null,
    };
  }
  const n = i - 10000,
    group = Math.floor(n / 10),
    slot = n % 10;
  const isExpired = group >= 40 && slot < 2;
  const conflict = group >= 20 && group < 40 && slot <= 1;
  const cross = group >= 40 && (slot === 2 || slot === 3);
  const unknown = slot === 9;
  const target = isExpired
    ? 40 + (group - 40) * 2 + slot
    : cross
      ? 20 + (group - 40) * 2 + slot - 2
      : slot === 0 || conflict
        ? group
        : 1000 + n;
  return {
    id: id(i),
    kind: "standard",
    topic: "policy" + group,
    projectId: null,
    text: token(target),
    choice: conflict && slot ? "B" : "A",
    cross,
    unknown,
    audience: unknown ? "unknown" : "internal",
    workType: slot >= 4 && slot < 9 ? "coding" : "writing",
    until: isExpired ? expired : null,
  };
}

function memoryQuery(k, n) {
  const target = k === "expired" ? 9900 + n : n;
  const base = sample(target);
  const goal =
    k === "miss" ? "absentx" + n : k === "synonym" ? base.alias : base.text;
  return {
    ...model,
    kind: "memory",
    projectId: project(n),
    goal,
    query: goal,
    synonyms: k === "synonym" ? [base.text] : [],
    matchedOnly: true,
    expected: ["miss", "expired"].includes(k) ? null : base.id,
  };
}
function policyQuery(k, n) {
  const t =
    k === "regular" || k === "synonym"
      ? n
      : k === "conflict"
        ? n + 20
        : k === "expired"
          ? n + 40
          : n + 100;
  const key = token(t);
  const goal = k === "synonym" ? "alias" + n : key;
  const group = k === "expired" ? 40 + Math.floor(n / 2) : t;
  const fact = (value) => ({
    target: "bench",
    value,
    ref: "synthetic",
    checker: "fixture",
    digest: hash(key),
    verified: true,
    checkedAt: stamp,
    expiresAt: deadline,
  });
  return {
    ...model,
    projectId: project(n),
    goal,
    query: goal,
    topic: "policy" + group,
    synonyms: k === "synonym" ? [key] : [],
    conditions: { object: key, audience: "internal", workType: "writing" },
    target: "bench",
    facts: {
      object: fact(key),
      audience: fact("internal"),
      workType: fact("writing"),
    },
    authorized: true,
    options: ["A", "B"],
  };
}

function seedLegacy(row, dir, put, validate) {
  const file = "00000000-0000-4000-9000-0000000" + row.id.slice(1);
  const global = !row.projectId;
  const rule =
    row.kind === "standard"
      ? {
          when: [
            ["object", "EQ", row.text],
            ["audience", "EQ", row.audience],
            ["workType", "EQ", row.workType],
          ],
          unless: row.cross ? [["audience", "EQ", "internal"]] : [],
          choose: row.choice,
        }
      : null;
  const text = rule
    ? [
        row.text,
        "" + "\x60\x60\x60patrick",
        JSON.stringify(rule),
        "\x60\x60\x60",
      ].join("\n")
    : row.text;
  if (rule) assert.deepEqual(validate(text, row.id, row.kind).rule, rule);
  const record = {
    topic: row.topic,
    text,
    global,
    projectId: row.projectId,
    aliases: row.alias ? [row.alias] : [],
    shared: [],
    agents: ["Codex"],
    cases: [],
    from: stamp,
    until: row.until,
  };
  const ref = file + ".json",
    raw = JSON.stringify(record);
  write(
    join(dir, "workspace", rule ? "standards" : "memory", file + ".md"),
    text,
  );
  write(join(dir, "twin-private", ref), raw);
  put("item:" + row.id, 1, {
    id: row.id,
    kind: row.kind,
    file,
    global,
    projectId: row.projectId,
    shared: [],
    status: "active",
    reviewed: true,
    versions: [
      {
        version: 1,
        at: stamp,
        ref,
        hash: hash(raw),
        digest: hash(text),
        reason: "create",
      },
    ],
  });
  return [
    row.id,
    row.kind,
    record.projectId,
    record.topic,
    record.text.split("\n")[0],
    rule?.choose ?? null,
    record.until,
  ];
}

async function seed(root, version) {
  const tree = nameOf(root, version),
    dir = profile(root, version);
  mkdirSync(dir, { mode: 0o700 });
  const modern = version === "v32";
  // Ask each release's writer to create its own schema. Bulk-load only the
  // fixture, using the journal representation from test/desktop-scale.mjs.
  const { openJournal } = await load(tree, "journal");
  const db = await openJournal(dir);
  await db.close();
  const sql = new DatabaseSync(join(dir, "events.db"));
  const insert = sql.prepare(
    "INSERT INTO events(owner,scope,stream,rev,event_key,kind,at_ms,payload) VALUES ('local','local',?,?,?,?,?,?)",
  );
  const put = (key, rev, value, kind = "save") => {
    const raw = JSON.stringify(value),
      ref = hash(raw);
    write(join(dir, "objects", ref), raw);
    insert.run(
      key,
      rev,
      key + ":" + rev,
      kind,
      stamp,
      JSON.stringify({
        v: 1,
        ref,
        digest: fingerprint(key, ref, kind, rev - 1),
      }),
    );
  };
  let markdown, files, validate;
  if (modern) {
    markdown = await load(tree, "cognitive-markdown");
    files = await load(tree, "cognitive-files");
  } else {
    // Export the legacy private validator only in the seeding process.
    const hook = registerHooks({
      load(url, context, next) {
        const out = next(url, context);
        if (url === pathToFileURL(join(tree, "twin.mjs")).href)
          return {
            ...out,
            source:
              String(out.source) + "\nexport {markdown as validateBench};",
          };
        return out;
      },
    });
    try {
      validate = (await load(tree, "twin")).validateBench;
    } finally {
      hook.deregister();
    }
  }
  const logical = createHash("sha256"),
    topics = new Map(),
    refs = [];
  const settings = {
    language: "zh",
    onboarded: true,
    agents: [],
    memory: 2048,
    capacity: 2048,
    policy: "",
    onlineResearch: false,
    judgmentMode: "auto",
  };
  sql.exec("BEGIN");
  put("settings", 1, settings);
  for (let i = 0; i < 100; i++)
    put("project:" + project(i), 1, {
      id: project(i),
      name: "G8 " + i,
      roots: [],
      ids: {},
      description: "synthetic",
    });
  for (let i = 0; i < 100000; i++) {
    const wi = "case" + (i % 1000);
    const work = {
      id: wi,
      goal: "synthetic " + i,
      projectId: project(i),
      projectRev: 1,
      status: "done",
      phase: "done",
      roots: [],
      ids: {},
      messages: [
        { id: "m" + i, by: "你", text: "工作记录 " + i, at: stamp + i },
      ],
    };
    logical.update(JSON.stringify(work));
    put("work:" + wi, 1 + Math.floor(i / 1000), work);
  }
  for (let i = 0; i < 10500; i++) {
    const row = sample(i);
    let common;
    if (!modern) common = seedLegacy(row, dir, put, validate);
    else {
      const item = {
        itemId: row.id,
        kind: row.kind,
        topic: row.topic,
        scope: row.projectId ? "project/" + row.projectId : "global",
        version: 1,
        enabled: true,
        maturity: "active",
        validFrom: stamp,
        validUntil: row.until,
        ...(row.kind === "memory"
          ? {
              body: row.text,
              category: "fact",
              duration: "long",
              purpose: "offline",
            }
          : {
              trigger: row.text,
              action: row.choice,
              conditions: {
                object: row.text,
                audience: row.audience,
                workType: row.workType,
              },
              exceptions: row.cross ? [{ audience: "internal" }] : [],
              exception: row.cross ? "B" : "无",
            }),
      };
      const text = markdown.renderItem(item);
      const parsed = markdown.parseMarkdown(text, row.kind);
      assert.equal(parsed.errors.length, 0);
      const x = parsed.items[0],
        path = files.topicPath(x);
      common = [
        x.itemId,
        x.kind,
        x.scope === "global" ? null : x.scope.slice(8),
        x.topic,
        x.trigger ?? x.body,
        x.action ?? null,
        x.validUntil ? Date.parse(x.validUntil) : null,
      ];
      if (row.kind === "standard") {
        assert.deepEqual(x.conditions, item.conditions);
        assert.deepEqual(x.exceptions, item.exceptions);
      }
      const before = topics.get(path) ?? "",
        after = before + text;
      topics.set(path, after);
      const opId = "bench-" + row.id,
        snapshot = "twin-private/" + hash(opId) + ".md";
      write(join(dir, snapshot), text);
      const op = {
        opId,
        itemId: x.itemId,
        baseVersion: 0,
        version: 1,
        editorRev: 1,
        scope: x.scope,
        kind: x.kind,
        enabled: true,
        maturity: x.maturity,
        path,
        oldDigest: hash(before),
        newDigest: hash(after),
        digest: fingerprint(x),
        snapshot,
        snapshotDigest: hash(text),
        relation: "create",
        batchId: null,
        inputDigest: fingerprint(item),
        occurredAt: iso(stamp),
        recordedAt: iso(stamp),
        automatic: false,
        legacy: false,
        conflict: false,
        parentOps: [],
        evidenceRefs: [],
        caseIds: [],
        counterRefs: row.cross ? ["counter-" + row.id] : [],
        sources: [],
        batchIds: [],
        grantRev: null,
      };
      for (const [index, state] of ["intent", "confirmed"].entries())
        put(
          "cognitive:op:" + hash(opId),
          index + 1,
          { ...op, state },
          "cognitive." + state,
        );
      if (row.kind === "standard" && !row.until)
        refs.push({ itemId: x.itemId, version: 1, digest: op.digest });
    }
    assert.deepEqual(common, [
      row.id,
      row.kind,
      row.projectId,
      row.topic,
      row.text,
      row.choice ?? null,
      row.until,
    ]);
    logical.update(JSON.stringify(common));
  }
  if (modern) {
    const projections = new Map();
    for (const [path, text] of topics) {
      write(join(dir, path), text);
      const base = dirname(dirname(path));
      if (!projections.has(base))
        projections.set(base, {
          "archive.md": [],
          "JUDGMENTS.md": [],
          "MEMORY.md": [],
        });
      for (const x of markdown.parseMarkdown(text).items) {
        const key = x.validUntil
          ? "archive.md"
          : x.kind === "memory"
            ? "MEMORY.md"
            : "JUDGMENTS.md";
        const relative = path.slice(base.length + 1);
        const index = projections.get(base);
        index[key].push("- [" + x.itemId + "](" + relative + ") · v1");
      }
    }
    for (const [scope, docs] of projections)
      for (const [name, lines] of Object.entries(docs))
        write(
          join(dir, scope, name),
          ["<!-- PAtrick generated -->", ...lines.sort(), ""].join("\n"),
        );
    const grant = {
      ...model,
      workId: null,
      questionId: null,
      purpose: "share",
      expiry: deadline,
      grantRev: 1,
      allowedRefs: refs,
    };
    put(
      "cognitive:grant:" +
        fingerprint(
          model.agent,
          model.accountRef,
          model.sessionId,
          null,
          "share",
          null,
        ),
      1,
      grant,
      "cognitive.grant",
    );
  }
  sql.exec("COMMIT");
  const stats = sql
    .prepare(
      "SELECT count(*) AS events,count(DISTINCT stream) AS streams,max(seq) AS seq FROM events",
    )
    .get();
  assert.equal(
    sql
      .prepare("SELECT count(*) AS n FROM events WHERE stream GLOB 'work:*'")
      .get().n,
    100000,
  );
  sql.close();
  const mib = round(size(dir));
  assert.ok(mib < 1024, "fixture exceeded 1 GiB per edition");
  return { ...stats, mib, logical: logical.digest("hex"), topics: topics.size };
}

export async function prepare(root) {
  const candidate = nameOf(root, "v32");
  mkdirSync(candidate, { recursive: true });
  const sources = createHash("sha256");
  for (const name of readdirSync(source)
    .filter((n) => n.endsWith(".mjs"))
    .sort()) {
    const raw = readFileSync(join(source, name));
    sources.update(name).update(raw);
    write(join(candidate, name), raw);
  }
  const old = join(root, "v31");
  mkdirSync(old);
  const archive = execFileSync("git", ["archive", revision, "desktop/v3"], {
    cwd: resolve(source, "..", ".."),
    maxBuffer: 64 * MiB,
  });
  execFileSync("tar", ["-xf", "-", "-C", old], { input: archive });
  const result = {
    baseline: exec("git", ["rev-parse", revision]),
    head: exec("git", ["rev-parse", "HEAD"]),
    candidateSource: sources.digest("hex"),
  };
  for (const edition of editions) {
    result[edition] = await seed(root, edition);
    copyFileSync(
      join(profile(root, edition), "events.db"),
      join(root, edition, "pristine.db"),
    );
    console.error("seed", edition, result[edition]);
  }
  assert.equal(result.v31.logical, result.v32.logical);
  return result;
}

const pct = (values, p) =>
  round(values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1]);
const summary = (values) => ({
  n: values.length,
  p50: pct(values, 0.5),
  p95: pct(values, 0.95),
  max: pct(values, 1),
});
const clock = () => performance.now();

// No imports of either runtime in the orchestrator. Inside the isolated
// process capture phase boundaries and the host context, without replacing
// any storage, retrieval or eligibility method or writing to either tree.
function observe(tree, receive) {
  const url = pathToFileURL(join(tree, "runtime.mjs")).href;
  globalThis.g8Probe = receive;
  return registerHooks({
    load(name, context, next) {
      const out = next(name, context);
      if (name !== url) return out;
      let code = String(out.source);
      for (const [line, probe] of [
        ["const api = {};", "globalThis.g8Probe('journal');"],
        ["await installWorkflow(ctx);", "globalThis.g8Probe('workflow',ctx);"],
        ["await installTwin(ctx);", "globalThis.g8Probe('twin',ctx);"],
      ]) {
        assert.ok(code.includes(line), line);
        code = code.replace(line, line + "\n" + probe);
      }
      return { ...out, source: code };
    },
  });
}

function local(ctx, q) {
  if (!ctx.cognitive) return ctx.judge(q);
  return ctx.cognitive.policyCandidates(q);
}
function decide(ctx, q, snapshot, k) {
  if (!ctx.cognitive)
    return snapshot.optionId === "A"
      ? "apply"
      : snapshot.reason === "标准之间的选择冲突"
        ? "conflict"
        : snapshot.optionId
          ? "unexpected"
          : "none";
  const checks = snapshot.possible.map((r) => ({
    itemId: r.itemId,
    version: r.version,
    result:
      r.conditions.object !== q.conditions.object
        ? "excluded"
        : r.applicableExceptions.length
          ? k === "exception"
            ? "exception"
            : "excluded"
          : "apply",
  }));
  return ctx.cognitive.evaluatePolicyForQuestion({
    ...q,
    revision: snapshot.revision,
    checks,
  }).status;
}

async function measure(root, version, mode, roundNumber, count, started) {
  const tree = nameOf(root, version),
    dir = profile(root, version),
    modern = version === "v32";
  assert.equal(process.env.HOME, join(root, "sandbox"));
  assert.equal(process.env.PATRICK_V3_HOME, dir);
  const phases = {},
    calls = { provider: 0, load: 0, history: 0 };
  const diag = mode === "diagnose" ? await instrument() : null;
  const startAt = performance.timeOrigin - started;
  const elapsed = () => round(clock() + startAt);
  let ctx;
  const hook = observe(tree, (name, host) => {
    phases[name] = elapsed();
    if (diag) diag.mark(name);
    if (host) ctx = host;
    if (name === "twin" && host.cognitive)
      host.cognitive.ready.then(() => {
        phases.indexReady = elapsed();
      });
  });
  const stub = {
    async probe() {
      return {
        available: true,
        model: "offline",
        account: model.accountRef,
        learningModels: [
          { model: "fixture-light", efforts: ["low"] },
          { model: "fixture-deep", efforts: ["medium"] },
        ],
      };
    },
    async run() {
      calls.provider++;
      return { text: "[]" };
    },
  };
  const deny = () => {
    throw Error("external I/O not permitted in G8");
  };
  globalThis.fetch = deny;
  const { default: net } = await import("node:net");
  net.Socket.prototype.connect = deny;
  const { runtime } = await load(tree, "runtime");
  phases.imported = elapsed();
  const app = await runtime({
    dir,
    historyHome: process.env.HOME,
    changed() {},
    notify() {},
    onPreview() {
      phases.titles = elapsed();
    },
    providers: { Codex: stub, Antigravity: stub },
    openHistoryCodex: mode === "rate" ? historyCorpus(process.env.HOME) : deny,
    caps: {},
    async analyzeLearning(req) {
      const sessionId = "fixed-" + roundNumber + "-" + ++calls.history;
      const input = await req.openInput({ ...req, sessionId, isolated: true });
      const packet = JSON.parse(input.split("\n").at(-1));
      const coverage = packet.events.map((e) => e.ref);
      return {
        sessionId,
        text: JSON.stringify({ coverage, candidates: [], missing: [] }),
      };
    },
  });
  hook.deregister();
  phases.runtime = elapsed();
  assert.ok(ctx && !app.readOnly, ctx?.db?.error ?? "runtime read-only");
  const { api } = app;
  if (diag) {
    try {
      await ctx.cognitive.ready;
      diag.mark("indexReady");
      const conflict = policyQuery("conflict", 1);
      local(ctx, conflict);
      diag.mark("prime");
      const selected = local(ctx, conflict);
      diag.mark("policyCandidates");
      const status = decide(ctx, conflict, selected, "conflict");
      assert.equal(status, "conflict");
      diag.mark("evaluatePolicyForQuestion");
      ctx.cognitive.lookup(memoryQuery("regular", 1));
      diag.mark("lookup");
      return { phases, io: diag.output };
    } finally {
      await app.close();
    }
  }
  if (mode === "rate") {
    try {
      if (modern) await ctx.cognitive.ready;
      return await throughput(ctx, calls);
    } finally {
      await app.close();
    }
  }
  const compact = () => structuredClone(api.snapshot({ compact: true }));
  const draft = await api.draft({
    id: "bench-draft",
    text: "synthetic",
    projectId: null,
  });
  assert.equal(draft.goal, "synthetic");
  const first = compact();
  assert.equal(first.error, "");
  assert.equal(first.works.length, 1001);
  assert.equal(first.projects.length, 100);
  phases.draft = elapsed();
  const coldStart = clock();
  const cold = local(ctx, policyQuery("regular", 0));
  const coldMs = round(clock() - coldStart);
  if (modern) {
    assert.ok(cold.possible.some((r) => r.conditions.object === token(0)));
    await ctx.cognitive.ready;
    assert.equal(ctx.cognitive.status.degraded, false);
    assert.equal(ctx.db.all("cognitive:op:").length, 10500);
  } else {
    assert.equal(cold.optionId, "A");
    assert.equal(ctx.db.all("item:").length, 10500);
  }
  phases.ready = elapsed();
  const readyStart = clock();
  const readyResult =
    cold.complete === false ? local(ctx, policyQuery("regular", 0)) : cold;
  const firstCompleteMs = round(
    (cold.complete === false ? readyStart - coldStart : 0) +
      (cold.complete === false ? clock() - readyStart : coldMs),
  );
  if (modern) assert.ok(readyResult.complete);
  const lag = [];
  const results = [],
    errors = [];
  const receipt = Buffer.from(
    JSON.stringify(
      Array.from({ length: 128 }, (_, i) => ({
        id: i,
        text: "synthetic #" + i,
      })),
    ),
  );
  // One in-flight background analysis lane plus bounded asynchronous local
  // reads. The fixed response avoids a network, credentials or CLI access.
  const { readFile } = await import("node:fs/promises");
  const fixture = join(root, "background.json");
  let loading = true;
  async function background() {
    while (loading && calls.load < 3000) {
      const pair = await Promise.all([readFile(fixture), readFile(fixture)]);
      assert.ok(pair[0].equals(receipt) && pair[1].equals(receipt));
      const rows = JSON.parse(pair[0]);
      const ref = fingerprint(rows);
      await ctx.save(
        "bench:queue",
        { ref, position: ++calls.load, covered: rows.length },
        calls.load - 1,
      );
      await yieldTurn();
    }
  }
  if (mode === "loaded" && !existsSync(fixture)) write(fixture, receipt);
  const work = mode === "loaded" ? background() : null;
  const startRSS = process.resourceUsage().maxRSS;
  const loop = clock();
  for (let i = -10; i < count; i++) {
    const kind = types[(i + 10) % 5],
      n = i < 0 ? Math.floor((i + 10) / 5) : Math.floor(i / 5);
    const q = policyQuery(kind, n),
      mem = memoryQuery(kind, n);
    const begin = clock();
    const prev = ctx.db.get("work:g8question");
    const question = {
      id: "q" + (i + 10),
      revision: 1,
      title: q.goal,
      kind: "question",
      options: [
        { id: "A", title: "中文" },
        { id: "B", title: "英文" },
      ],
    };
    await ctx.save(
      "work:g8question",
      {
        id: "g8question",
        projectId: q.projectId,
        goal: "offline",
        status: "waiting",
        phase: "reply",
        generation: i + 11,
        step: 0,
        agent: "Codex",
        steps: [{ agent: "Codex" }],
        roots: [],
        messages: [],
        question,
      },
      prev?.rev ?? 0,
    );
    const visible = compact().works.find((w) => w.id === "g8question");
    const actionable = clock();
    assert.equal(visible.question.id, question.id);
    assert.equal(visible.question.options.length, 2);
    const lookupStart = clock();
    const selection = local(ctx, q);
    const lookupEnd = clock();
    const state = decide(ctx, q, selection, kind);
    const decisionEnd = clock();
    const memories = modern ? ctx.cognitive.lookup(mem) : ctx.recall(mem);
    const end = clock();
    if ((memories[0]?.id ?? null) !== mem.expected)
      errors.push([kind, n, "memory", memories[0]?.id, mem.expected]);
    const expected =
      kind === "regular" || kind === "synonym"
        ? "apply"
        : kind === "conflict"
          ? "conflict"
          : "none";
    if (state !== expected) errors.push([kind, n, "policy", state, expected]);
    if (modern) {
      assert.ok(selection.complete, "policy coverage incomplete");
      if (
        kind === "conflict" &&
        !selection.candidates.some(
          (x) =>
            x.counterRefs.length && x.conditions.object === q.conditions.object,
        )
      )
        errors.push([kind, n, "excluded counter"]);
    }
    if (i >= 0)
      results.push({
        kind,
        hot: lookupEnd - lookupStart,
        question: actionable - begin,
        decision: decisionEnd - begin,
        memory: end - decisionEnd,
      });
    const tick = clock();
    await yieldTurn();
    if (i >= 0) lag.push(clock() - tick);
  }
  const loopMs = clock() - loop;
  loading = false;
  await work;
  const metrics = Object.fromEntries(
    ["hot", "question", "decision", "memory"].map((key) => [
      key,
      summary(results.map((r) => r[key])),
    ]),
  );
  const byKind = Object.fromEntries(
    types.map((type) => [
      type,
      summary(results.filter((x) => x.kind === type).map((x) => x.hot)),
    ]),
  );
  const peak = round(process.resourceUsage().maxRSS / 1024);
  const stats = {
    version,
    mode,
    round: roundNumber,
    engine: process.versions.electron ?? process.version,
    phases,
    coldMs,
    firstCompleteMs,
    coldComplete: cold.complete ?? true,
    metrics,
    byKind,
    peak,
    startRSS: round(startRSS / 1024),
    loopMs: round(loopMs),
    lag: summary(lag),
    calls,
    errors: errors.slice(0, 5),
    errorCount: errors.length,
  };
  if (modern) {
    stats.warnings = ctx.cognitive.status.warnings;
    const extra = policyQuery("conflict", 0);
    const candidates = local(ctx, extra);
    assert.ok(candidates.candidates.some((r) => r.unknown));
    assert.equal(decide(ctx, extra, candidates, "exception"), "apply");
  }
  await app.close();
  return stats;
}

export function runner(root, version, mode, pass, count) {
  const home = join(root, "sandbox");
  mkdirSync(home, { recursive: true });
  const exe = join(
    source,
    "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
  );
  const child = spawnSync(
    platform() === "darwin" && existsSync(exe) ? exe : process.execPath,
    [
      here,
      "--measure",
      root,
      version,
      mode,
      String(pass),
      String(count),
      String(Date.now()),
    ],
    {
      env: {
        HOME: home,
        USERPROFILE: home,
        CFFIXED_USER_HOME: home,
        XDG_CACHE_HOME: home,
        XDG_CONFIG_HOME: home,
        TMPDIR: home,
        TMP: home,
        TEMP: home,
        CODEX_HOME: join(home, ".codex"),
        PATH: home,
        PATRICK_V3_HOME: profile(root, version),
        ELECTRON_RUN_AS_NODE: "1",
        LANG: "en_US.UTF-8",
      },
      cwd: home,
      encoding: "utf8",
      timeout: 240000,
      maxBuffer: 4 * MiB,
    },
  );
  if (child.status !== 0)
    throw Error(
      String(child.error ?? child.signal ?? "child failed") +
        " " +
        child.stderr +
        " " +
        child.stdout,
    );
  return JSON.parse(child.stdout.trim().split("\n").at(-1));
}

if (process.argv[2] === "--measure") {
  const [root, v, m, round, n, started] = process.argv.slice(3);
  console.log(JSON.stringify(await measure(root, v, m, +round, +n, +started)));
}

function restore(root, edition, seq) {
  // Restore the pristine seed between launches, including removal of just the
  // benchmark's new objects. No hardlinks, profile copies or old cache reuse.
  assert.match(root, /[/\\]patrick-g8\.[a-zA-Z0-9_-]+$/);
  const dir = profile(root, edition);
  const db = join(dir, "events.db");
  const sql = new DatabaseSync(db, { readOnly: true });
  const added = new Set(
    sql
      .prepare("SELECT payload FROM events WHERE seq>?")
      .all(seq)
      .map((r) => JSON.parse(r.payload).ref),
  );
  const count = sql
    .prepare("SELECT count(*) n FROM events WHERE seq<=?")
    .get(seq).n;
  assert.equal(count, seq);
  if (added.size)
    for (const row of sql
      .prepare("SELECT payload FROM events WHERE seq<=?")
      .iterate(seq))
      added.delete(JSON.parse(row.payload).ref);
  sql.close();
  copyFileSync(join(root, edition, "pristine.db"), db);
  for (const ref of added) {
    assert.match(ref, /^[a-f0-9]{64}$/);
    unlinkSync(join(dir, "objects", ref));
  }
}

export function trial(root, meta, version, mode, pass) {
  restore(root, version, meta[version].seq);
  return runner(root, version, mode, pass, 100);
}

export function series(root, meta, onResult) {
  const results = [];
  for (let pass = 1; pass <= 3; pass++) {
    for (const mode of ["idle", "loaded"]) {
      for (const version of pass % 2 === 1 ? editions : editions.toReversed()) {
        const result = trial(root, meta, version, mode, pass);
        results.push(result);
        onResult(result);
      }
    }
  }
  return results;
}

// Separate throughput probe. Use the production import/scheduling paths.
// The archives and the old RPC peer both expose the same 1,000 messages.
function historyCorpus(home) {
  const threads = Array.from({ length: 100 }, (_, i) => ({
    id: "g8thread" + i,
    archived: i % 2 === 0,
    source: "cli",
    at: stamp + 1000 * i,
    messages: Array.from(
      { length: 10 },
      (_, j) => "我负责第" + (10 * i + j + 1) + "片区的生鲜配送调度。",
    ),
  }));
  for (const t of threads) {
    const path = join(
      home,
      ".codex",
      t.archived ? "archived_sessions" : "sessions",
      "rollout-2025-01-01T00-00-00-" + t.id + ".jsonl",
    );
    if (!existsSync(path))
      write(
        path,
        [
          { type: "session_meta", payload: { id: t.id, source: "cli" } },
          ...t.messages.map((message, index) => ({
            type: "event_msg",
            timestamp: iso(t.at),
            payload: {
              type: "user_message",
              turn_id: "turn",
              id: "m" + index,
              message,
            },
          })),
        ]
          .map((x) => JSON.stringify(x) + "\n")
          .join(""),
      );
  }
  const page = (data, nextCursor = null) => ({ data, nextCursor });
  return async () => ({
    close() {},
    async request(method, p) {
      if (method === "account/read")
        return {
          account: { type: "chatgpt", email: "fixture@example.invalid" },
        };
      if (method === "thread/list") {
        assert.ok(p.currentAccountOnly && p.useStateDbOnly);
        const all = threads.filter(
          (t) =>
            t.archived === p.archived &&
            (!p.includedThreadIds || p.includedThreadIds.includes(t.id)),
        );
        const i = Number(p.cursor ?? 0);
        return page(
          all
            .slice(i, i + p.limit)
            .map(({ id, archived, source }) => ({ id, archived, source })),
          i + p.limit < all.length ? String(i + p.limit) : null,
        );
      }
      const t = threads.find((row) => row.id === p.threadId);
      assert.ok(t);
      if (method === "thread/turns/list")
        return {
          ...page([
            { id: "turn", status: "completed", completedAt: t.at / 1000 },
          ]),
          itemsRevision: "v1",
        };
      assert.equal(method, "thread/items/list");
      return page(
        t.messages.map((text, index) => ({
          turnId: "turn",
          item: {
            type: "userMessage",
            id: "m" + index,
            content: [{ type: "text", text }],
          },
        })),
      );
    },
  });
}
async function throughput(ctx, calls) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
  const until = async (fn) => {
    const start = clock();
    while (!fn()) {
      assert.ok(clock() - start < 90000, "history worker timed out");
      await pause();
    }
  };
  async function modern() {
    const choices = await ctx.api.learningProviders();
    assert.ok(choices.some((x) => x.agent === model.agent));
    const processorPlan = {
      ...model,
      extractModel: "fixture-light",
      verifyModel: "fixture-deep",
      effort: { extract: "low", verify: "medium" },
    };
    const api = ctx.api.historyRange;
    const p = await api({
      action: "preview",
      sources: ["Codex"],
      processorPlan,
    });
    assert.equal(p.total, 100);
    const range = p.ranges.find((r) => r.rangeKind === "all");
    const b = await api({
      action: "confirm",
      snapshotId: p.snapshotId,
      rangeKind: "all",
      selectionDigest: range.selectionDigest,
      processorPlan,
      allowOnline: true,
    });
    if (b.feeds.Codex.length) {
      await until(() => ctx.episodeLearning.has(b.batchId));
      await ctx.episodeLearning.idle();
    }
    const status = ctx.transcriptScanner.status(b.batchId);
    const jobs = ctx.db
      .all("episodeJob:")
      .filter((j) => j.batchId === b.batchId);
    return {
      processed: status.progress.processed,
      read: jobs.reduce((n, j) => n + j.anchors.length, 0),
      reused: range.reused,
      state: status.state,
      reason: jobs.find((j) => j.reason)?.reason,
    };
  }
  async function legacy() {
    const api = ctx.api.history;
    const { account } = await api({ action: "identify" });
    const { batch } = await api({
      action: "authorize",
      sources: ["Codex"],
      agent: "source",
      study: true,
      autoApply: false,
      account,
      allowOnline: true,
      allBatches: true,
    });
    const jobs = () => ctx.db.all("learning:").filter((j) => j.batch === batch);
    await until(() =>
      jobs().every(
        (j) => !["queued", "running"].includes(j.status) && !j.inbox?.length,
      ),
    );
    const list = jobs();
    return {
      processed: list.reduce((n, j) => n + j.threads.length, 0),
      read: list.reduce((n, j) => n + j.read, 0),
      state: list.map((j) => j.status).join("/"),
      reason: list.find((j) => j.reason)?.reason,
    };
  }
  const run = async () => {
    const before = calls.provider + calls.history;
    const t = clock(),
      seq = ctx.db.seq;
    const data = ctx.api.historyRange ? await modern() : await legacy();
    return {
      ...data,
      ms: round(clock() - t),
      calls: calls.provider + calls.history - before,
      writes: ctx.db.seq - seq,
    };
  };
  const first = await run(),
    replay = await run();
  return { first, replay };
}
export function rates(root, meta) {
  const results = {};
  for (const edition of editions) {
    restore(root, edition, meta[edition].seq);
    const dir = profile(root, edition);
    const before = size(dir);
    try {
      const result = runner(root, edition, "rate", 0, 0);
      results[edition] = { ...result, deltaMiB: round(size(dir) - before) };
    } catch (error) {
      results[edition] = { error: error.message.slice(0, 1200) };
    }
    console.error("rate", edition, results[edition]);
  }
  return results;
}

function machine() {
  if (platform() !== "darwin")
    return { platform: platform(), node: process.version };
  return {
    model: exec("sysctl", ["-n", "hw.model"]),
    cpu: exec("sysctl", ["-n", "machdep.cpu.brand_string"]),
    ramGiB: +exec("sysctl", ["-n", "hw.memsize"]) / 1024 ** 3,
    ac: /AC Power/.test(exec("pmset", ["-g", "batt"])),
    macOS: exec("sw_vers", ["-productVersion"]),
    node: process.version,
  };
}
const format = (sample) => sample.p50 + "/" + sample.p95;
function replayPassed({ first, replay }) {
  return (
    first?.state === "completed" &&
    first.read === 1000 &&
    first.processed === 100 &&
    first.calls > 0 &&
    replay?.state === "completed" &&
    replay.calls === 0 &&
    replay.read === 0 &&
    replay.reused === 100 &&
    replay.processed === 100
  );
}
export function report(meta, results, throughput, diagnostics) {
  return assess(meta, results, throughput, diagnostics).text;
}

function assess(meta, results, throughput, diagnostics) {
  assert.equal(results.length, 12);
  assert.equal(meta.v31.logical, meta.v32.logical);
  for (const version of editions)
    for (const mode of ["idle", "loaded"])
      for (const pass of [1, 2, 3]) {
        const cell = results.filter(
          (x) => x.version === version && x.mode === mode && x.round === pass,
        );
        assert.equal(cell.length, 1);
        assert.equal(cell[0].metrics.hot.n, 100);
        assert.ok(types.every((type) => cell[0].byKind[type].n === 20));
      }
  const failures = [],
    comparisons = [];
  const find = (version, mode, pass) =>
    results.find(
      (x) => x.version === version && x.mode === mode && x.round === pass,
    );
  const rows = results.map((r) => {
    const key = r.mode + "#" + r.round;
    const relative = r.peak / find("v31", r.mode, r.round).peak;
    const { hot, question, decision, memory } = r.metrics;
    const line = [
      r.version,
      key,
      r.phases.draft,
      r.coldMs,
      r.firstCompleteMs,
      format(hot),
      format(memory),
      format(question),
      format(decision),
      decision.max,
      r.peak,
      r.version === "v32" ? relative.toFixed(3) : "-",
      r.calls.load,
      r.errorCount,
    ].join("\t");
    if (r.version === "v32") {
      const status = {
        draft: r.phases.draft <= 12000,
        cold: r.coldMs <= 2000,
        completeCold: r.firstCompleteMs <= 2000,
        hot: hot.p95 <= 50,
        memory: memory.p95 <= 50,
        question: question.p95 <= 300,
        decision: decision.max <= 8000,
        rss: relative <= 1.25,
        outputs: !r.errorCount && !r.warnings.length,
        load: r.mode !== "loaded" || r.calls.load > 0,
      };
      comparisons.push({ key, relative, ...status });
      for (const [name, passed] of Object.entries(status))
        if (!passed) failures.push(key + " " + name);
    }
    return line;
  });
  const candidate = results.filter((x) => x.version === "v32");
  const range = (fn) => {
    const values = candidate.map(fn);
    return Math.min(...values) + "–" + Math.max(...values);
  };
  const counts = Object.keys(comparisons[0])
    .slice(2)
    .map((k) => k + " " + comparisons.filter((c) => c[k]).length + "/6");
  const replayOK = replayPassed(throughput.v32);
  const speed = (rate) =>
    rate.first?.read
      ? round((1000 * rate.first.read) / rate.first.ms) + " events/s"
      : "unverified";
  const { io } = diagnostics;
  if (!replayOK)
    failures.push("no-change history rescan incomplete or made calls");
  if (throughput.v31.first?.read !== 1000)
    failures.push("V3.1 throughput comparison incomplete");
  if (results.some((r) => r.version === "v31" && r.errorCount))
    failures.push("V3.1 comparison mismatches");
  const text = [
    "PAtrick G8 · V3.2 §7.3 · isolated synthetic host benchmark · " +
      new Date().toISOString(),
    "Verdict " +
      (failures.length ? "NOT PASSED" : "host thresholds met") +
      ". Packaged UI, actual process tree and live providers remain unverified.",
    "Passing candidate runs by metric — " +
      counts.join(", ") +
      ". Unchanged rescan " +
      (replayOK ? "passed" : "unverified or failed") +
      ".",
    "Exceptions — " + (failures.join(", ") || "none"),
    "Expectation mismatches across both versions including warmups = " +
      results.reduce((n, r) => n + r.errorCount, 0),
    "",
    "Environment " +
      JSON.stringify(machine()) +
      ". Electron " +
      results[0].engine +
      " RUN_AS_NODE. Local temp volume. OS caches were left intact.",
    "Baseline " +
      meta.baseline +
      ". Candidate HEAD at source freeze " +
      meta.head +
      " plus worktree files. Frozen top-level mjs SHA-256 " +
      meta.candidateSource +
      ".",
    "Identical common-field SHA-256 " +
      meta.v31.logical +
      ". Both profiles use 1,000 completed works × 100 journal revisions, 100 projects × 100 memories and 500 global standards over 50 topics.",
    "Fixture snapshots " +
      JSON.stringify({ v31: meta.v31, v32: meta.v32 }) +
      ". MiB from du -sk. V3.2 stores intent and confirmation separately.",
    "All 500 parsed by the respective production codecs. Includes 20 expired standards, 20 cross-topic exceptions / counters and 50 unknown-audience rules. No personal data. 100 memories per project including one expired entry.",
    "",
    "Each launch uses a fresh Electron host process and restored synthetic journal, alternating versions. 1 cold query immediately after the draft snapshot, 10 warm-ups, 100 timed lookups per cell, 20 each regular/synonym/conflict/miss/expired. Times in ms. Pairs are p50/p95, nearest rank.",
    "version\trun\tdraft\tcold\tcompleteCold\thot\tmemory\tquestion\tdecision\tmaxDecision\tpeakMiB\tRSS/base\tloadWrites\terrors",
    ...rows,
    "",
    "Candidate phase ranges in ms — journal (cumulative) " +
      range((r) => r.phases.journal) +
      ", persisted draft " +
      range((r) => r.phases.draft) +
      ", first return " +
      range((r) => r.coldMs) +
      ", first complete " +
      range((r) => r.firstCompleteMs) +
      ".",
    "Initial complete results " +
      candidate.filter((r) => r.coldComplete).length +
      "/6. Hot p95 " +
      range((r) => r.metrics.hot.p95) +
      " ms. Memory p95 " +
      range((r) => r.metrics.memory.p95) +
      " ms. Question p95 " +
      range((r) => r.metrics.question.p95) +
      " ms. Decision maximum " +
      range((r) => r.metrics.decision.max) +
      " ms. Peak host RSS " +
      range((r) => r.peak) +
      " MiB.",
    "Per-pass ratios — " +
      comparisons.map((c) => c.key + "=" + c.relative.toFixed(3)).join(", ") +
      ". Threshold is 1.25 per pass. RSS is process.resourceUsage().maxRSS / 1024 for the single measured Electron Node-mode host, including its worker threads. No renderer/GPU or orchestrator.",
    "Candidate timing breakdown by run (ms) and high-water RSS (MiB). Journal includes concurrent budget scan. The twin-to-ready interval can overlap other startup work.",
    "run\tjournalAfterImport\ttwinToIndexReady\truntimeReady\tpeakBeforeWarmup\tpeakThroughLoop",
    ...candidate.map((r) =>
      [
        r.mode + "#" + r.round,
        round(r.phases.journal - r.phases.imported),
        round(r.phases.indexReady - r.phases.twin),
        r.phases.runtime,
        r.startRSS,
        r.peak,
      ].join("\t"),
    ),
    "",
    "Draft runs from spawn to a real api.draft write and a structured clone of the compact snapshot. Question runs from a synthetic pending question journal write to the host snapshot with both options. No Electron window, IPC paint, IME or frame timing.",
    "cold measures the first actual call. completeCold starts at that call and includes the wait for a complete index and a second lookup when needed. An incomplete answer is never credited as complete. Limits are 12 s for draft, 2 s for cold, 50 ms for hot and memory p95, 300 ms for question p95 and 8 s for max decision.",
    "V3.2 hot uses policyCandidates with counter expansion and unknowns retained. Decision includes question, expansion, fixed per-item checks and evaluatePolicyForQuestion. Cross-topic applicability is checked separately. The timed conflict keeps the two opposite choices and excludes the counter after review.",
    "V3.1 judge returns a suggestion or deferral and lacks independent automatic review / cross-topic expansion. Memory uses recall vs V3.2 lookup with matchedOnly and synonyms. Legacy aliases include native IDs. Latencies describe supported paths only. Model accuracy and semantics differ between paths.",
    "Loaded queries overlap two local file reads and one serial synthetic receipt + journal write loop. Same fixed 128-record input in both versions. Load starts after the cold lookup, before warmup. No live provider, external command or network in measured children. Full real provider saturation and user-visible responsiveness are unverified.",
    "",
    "1,000-event throughput and unchanged re-scan — 100 synthetic sessions × 10 owner messages, half archived. Separate launches. Times exclude boot. Calls use fixed empty outputs, no network or provider cost. V3.1 uses a memory RPC peer, V3.2 real local JSONL and a synthetic two-stage processor with no candidates. Processing paths differ. deltaMiB is allocated profile growth for both passes together.",
    "First pass throughput — V3.1 " +
      speed(throughput.v31) +
      ", V3.2 " +
      speed(throughput.v32) +
      ". All model invocations are counted at the stub boundary. The empty candidate list skips second-stage verification. No live first reply, token costs, timeout rate or coverage measured.",
    JSON.stringify(throughput),
    "",
    "Diagnostics (additional pass, not included in gates). " +
      JSON.stringify(diagnostics),
    "V3.2 synchronous calls between twin and index-ready marks — " +
      (io.indexReady.readFileSync ?? 0) +
      " readFileSync and " +
      (io.indexReady.realpathSync ?? 0) +
      " realpathSync. A primed policyCandidates call used " +
      (io.policyCandidates.readFileSync ?? 0) +
      " readFileSync, " +
      (io.policyCandidates.realpathSync ?? 0) +
      " realpathSync and " +
      (io.policyCandidates.lstatSync ?? 0) +
      " lstatSync. Counts include all synchronous reads within each interval.",
    "Queries check the applicable scopes in cognitive-store.mjs. Compare path validation counts and parsed-file/index retention when changing the store. Preserve digest, withdrawal, counter and stale-source checks.",
    "Compare memory at journal replay, index readiness and end of loop before choosing an optimization. The index gate is visible separately from the first response. Re-run with a packaged, sandboxed renderer for the actual GUI and process-tree gates.",
    "Reproduce from desktop/v3 with node test/v32-bench.mjs --report /path/to/new-file.txt. Source snapshots come from the checkout and local git archive. No build, install or git writes.",
    "",
    "Raw observations (one JSON object per launch, all phase stamps cumulative from process spawn, startRSS in MiB)",
    ...results.map((x) => JSON.stringify(x)),
    "",
  ].join("\n");
  return { text, passed: failures.length === 0 };
}

// Count actual synchronous filesystem calls in one extra, untimed candidate
// launch. No profiler or filesystem wrapper runs in the 12 measured trials.
async function instrument() {
  const { default: fs } = await import("node:fs");
  let counts = {};
  const output = {};
  for (const name of [
    "openSync",
    "readFileSync",
    "lstatSync",
    "realpathSync",
    "fstatSync",
    "readdirSync",
  ]) {
    function count(fn) {
      return function (...args) {
        counts[name] = (counts[name] ?? 0) + 1;
        return fn.apply(this, args);
      };
    }
    const original = fs[name];
    fs[name] = count(original);
    // The macOS store uses the native variant. Preserve the method when
    // instrumenting fs, and include those operations in this diagnostic.
    if (name === "realpathSync" && original.native)
      fs[name].native = count(original.native);
  }
  syncBuiltinESMExports();
  return {
    output,
    mark(label) {
      const m = process.memoryUsage();
      output[label] = {
        ...counts,
        rssMiB: round(m.rss / MiB),
        heapUsedMiB: round(m.heapUsed / MiB),
      };
      counts = {};
    },
  };
}
export function diagnose(root, meta) {
  restore(root, "v32", meta.v32.seq);
  return runner(root, "v32", "diagnose", 0, 0);
}

async function main() {
  const args = process.argv.slice(2);
  assert.ok(
    !args.length || (args.length === 2 && args[0] === "--report"),
    "use --report <new file>",
  );
  const target = args[1] && resolve(args[1]);
  if (target) assert.ok(!existsSync(target), "report path must be new");
  const tmp = realpathSync(tmpdir()),
    disk = statfsSync(tmp);
  assert.ok(
    disk.bavail * disk.bsize > 3 * 1024 * MiB,
    "need 3 GiB free in the temporary volume",
  );
  const root = mkdtempSync(join(tmp, "patrick-g8."));
  console.error("G8 isolated profile root", root);
  try {
    const meta = await prepare(root);
    const results = series(root, meta, (r) =>
      console.error(
        "finished",
        r.version,
        r.mode,
        r.round,
        r.peak,
        "MiB, p95",
        r.metrics.hot.p95,
        "ms",
      ),
    );
    const rate = rates(root, meta);
    const diagnostics = diagnose(root, meta);
    const { text, passed } = assess(meta, results, rate, diagnostics);
    if (target) writeFileSync(target, text, { flag: "wx", mode: 0o600 });
    else process.stdout.write(text);
    if (!passed) process.exitCode = 1;
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (
  !process.env.NODE_TEST_CONTEXT &&
  process.argv[2] !== "--measure" &&
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(here)
)
  await main();
