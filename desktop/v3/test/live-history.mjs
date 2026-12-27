// Explicitly opt in. Real signed-in CLIs may incur usage. This checks only
// consented local, first-party history and prints aggregate metrics.
import { _electron } from "playwright";
import { mkdir, mkdtemp, rm, realpath, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { openJournal } from "../journal.mjs";
import { installLearning } from "../learning.mjs";
import { installTwin } from "../twin.mjs";
import { installProjects } from "../projects.mjs";
import { identity, codex } from "../history-source.mjs";
import { directoryClaim } from "../history-study.mjs";
const { APP_BIN, PATRICK_LIVE_HISTORY } = process.env;
if (
  !APP_BIN ||
  PATRICK_LIVE_HISTORY !== "my-local-index-and-online-source-agents"
)
  throw Error(
    "Real local history, both owner-only indexes and online processing require opt-in",
  );
const root = await mkdtemp(
  join(await realpath(tmpdir()), "patrick-live-history-"),
);
const dir = join(root, "app"),
  env = { PATRICK_V3_HOME: dir, TMPDIR: root, TEMP: root, TMP: root };
for (const k of [
  "HOME",
  "PATH",
  "LANG",
  "USERPROFILE",
  "CODEX_HOME",
  "PATRICK_CODEX_PATH",
  "PATRICK_AGY_PATH",
])
  if (process.env[k]) env[k] = process.env[k];
const report = {};
let app,
  step = "setup",
  snapshot,
  history;
const requireOk = (value, name) => {
  if (!value) {
    step = name;
    throw Error("failed");
  }
};
const tally = (a, key) =>
  a.reduce((v, x) => {
    const k = x[key];
    if (/^[A-Za-z_]{1,40}$/.test(k)) v[k] = (v[k] || 0) + 1;
    return v;
  }, {});
const summary = (s) =>
  s.jobs.map((j) => ({
    source: j.source,
    partition: j.partition,
    status: j.status,
    stage: j.stage,
    read: j.read,
    threads: j.checkedThreads,
    agent: j.agent,
    attempts: j.attempted,
    batches: j.semantic,
    selected: j.selected,
    skippedByLimit: j.deferred,
    unverified: j.stale,
    accepted: j.accepted,
    remaining: j.remaining,
    fallback: j.fallback,
    issues: tally(j.gaps, "code"),
    results: j.results,
  }));
async function start() {
  app = await _electron.launch({
    executablePath: APP_BIN,
    env,
    args: [
      "--no-first-run",
      "--disable-background-networking",
      "--disable-component-update",
      "--use-mock-keychain",
      "--password-store=basic",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    timeout: 45000,
  });
  const page = await app.firstWindow({ timeout: 25000 });
  requireOk(
    await app.evaluate(({ app, session }, home) => {
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
        (_, done) => done({ cancel: true }),
      );
      return app.isPackaged && app.getPath("userData") === home;
    }, dir),
    "isolation",
  );
  await page.waitForFunction(() => !!globalThis.patrick?.snapshot);
  snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
  history = (p) => page.evaluate((d) => globalThis.patrick.history(d), p);
  for (let i = 0; i < 150; i++) {
    const s = await snapshot();
    if (
      s.dir === dir &&
      s.settings &&
      !s.error &&
      !s.works.length &&
      !s.settings.agents.length
    )
      return page;
    if (i === 149)
      report.startup = {
        phase: step,
        verifiedDir: s.dir === dir,
        error: !!s.error,
        readOnly: /只读/.test(s.error || ""),
        settings: !!s.settings,
        configured: s.settings?.agents?.length,
        works: s.works?.length,
        preview: !!s.preview,
      };
    await delay(130);
  }
  requireOk(false, "profile");
}
async function settle() {
  for (let n = 0; n < 1800; n++) {
    const s = await snapshot();
    requireOk(!s.error && s.dir === dir && s.works.length === 0, "runtime");
    if (n % 30 === 0)
      console.log(
        "progress",
        JSON.stringify(
          summary(s).map((j) => [
            j.source,
            j.partition,
            j.read,
            j.stage,
            j.remaining,
            j.batches,
            j.selected,
            j.accepted,
          ]),
        ),
      );
    if (
      s.jobs.length === 4 &&
      !s.learning &&
      s.jobs.every((j) => !["queued", "running", "waiting"].includes(j.status))
    )
      return s;
    await delay(1000);
  }
  requireOk(false, "timed-out");
}
async function run() {
  await mkdir(dir, { mode: 0o700 });
  step = "agy conversations list";
  const { stdout } = await promisify(execFile)(
    "agy",
    ["conversations", "list", "--limit", "0"],
    { cwd: root, env, maxBuffer: 8 * 1024 * 1024, timeout: 30000 },
  );
  report.cliListed = !!stdout.trim();
  requireOk(report.cliListed, "agy-list-empty");
  step = "first-start";
  const page = await start();
  const allow = page.getByRole("button", {
    name: /^允许并(?:开始|在后台学习)/,
  });
  await allow.waitFor();
  requireOk(!(await snapshot()).jobs.length, "no-implicit-consent");
  // Optional positive control. This project is empty, disposable and never
  // used to execute a work. No source is routed to a real user project.
  let target;
  if (process.env.PATRICK_HISTORY_ORPHANS === "test-project") {
    step = "temporary-project";
    const path = join(root, "temporary-only");
    await mkdir(path, { mode: 0o700 });
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, path);
    target = await page.evaluate(async () =>
      globalThis.patrick.project({
        name: "history-fixture-only",
        roots: await globalThis.patrick.pick(),
      }),
    );
    requireOk(
      target.roots.length === 1 && target.roots[0] === path,
      "isolated-project",
    );
  }
  for (const source of ["Antigravity", "Codex"]) {
    step = "identify-" + source;
    const row = page
      .locator(".lr-option")
      .filter({ has: page.locator("strong").filter({ hasText: source }) })
      .first();
    await row.getByRole("checkbox").click();
    await row
      .locator("[role=status]")
      .waitFor({ state: "detached", timeout: 45000 });
    requireOk(!(await row.locator("[role=alert]").count()), step);
  }
  step = "grant";
  const processor = page.getByRole("combobox", { name: "处理方" });
  requireOk((await processor.inputValue()) === "", "default-is-local");
  await page.getByRole("checkbox", { name: /确认此电脑上所选/ }).check();
  if (target)
    await page
      .getByRole("combobox", { name: "无目录历史的归属" })
      .selectOption(target.id);
  await processor.selectOption("source");
  await page.getByRole("checkbox", { name: /允许处理方/ }).check();
  requireOk(!(await snapshot()).jobs.length, "before-click");
  await allow.click();
  await page.locator(".welcome").waitFor({ state: "hidden" });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.hide()),
  );
  step = "extraction";
  const first = await settle();
  report.jobs = summary(first);
  report.kinds = tally(first.items, "kind");
  report.assigned = target
    ? first.items.filter((x) => x.projectId === target.id).length
    : 0;
  report.automaticDirectory = first.items.filter(
    (x) => x.scope === "directory",
  ).length;
  report.byProcessor = {};
  for (const a of ["Codex", "Antigravity"])
    report.byProcessor[a] = tally(
      first.items.filter((x) => x.agents?.includes(a)),
      "kind",
    );
  report.held = tally(
    first.jobs.flatMap((j) => j.candidates),
    "kind",
  );
  report.scopes = tally(first.items, "scope");
  console.log("aggregate", JSON.stringify(report));
  await app.close();
  app = null;
  step = "restart";
  await start();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.hide()),
  );
  const after = await settle();
  requireOk(
    first.items.length === after.items.length &&
      after.items.every((x) =>
        first.items.some((y) => y.id === x.id && x.text === y.text),
      ),
    "restart-integrity",
  );
  report.markdown = 0;
  report.verified = 0;
  for (const x of after.items) {
    if (!x.automatic || x.status !== "active" || x.problem) continue;
    const p = join(dir, x.path);
    if (
      p.startsWith(dir + "/workspace/") &&
      p.endsWith(".md") &&
      (await realpath(p)) === p &&
      (await readFile(p, "utf8")) === x.text
    )
      report.markdown++;
    const id = x.evidence[0].id;
    const j = (await snapshot()).jobs.find((j) =>
      j.changes.some((c) => c.candidateId === id),
    );
    if (
      j &&
      (
        await history({
          action: "verify",
          id: j.id,
          rev: j.rev,
          candidateId: id,
        })
      ).verified
    )
      report.verified++;
  }
  await app.close();
  app = null;
  step = "scope-recall";
  report.recall = await recall();
  step = "withdraw";
  await start();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.hide()),
  );
  for (const j of (await snapshot()).jobs) {
    const current = (await snapshot()).jobs.find((k) => k.id === j.id);
    await history({ action: "revoke", id: j.id, rev: current.rev });
  }
  const post = await snapshot();
  report.withdrawn = post.jobs.filter((j) => j.status === "revoked").length;
  report.afterRevoke = post.items.filter(
    (x) => x.status === "active" && !x.problem,
  ).length;
  requireOk(report.withdrawn === 4 && !report.afterRevoke, "revocation");
  for (const agent of ["Codex", "Antigravity"]) {
    const jobs = report.jobs.filter((j) => j.source === agent);
    requireOk(
      jobs.length === 2 &&
        jobs.every(
          (j) =>
            j.agent === agent &&
            !j.fallback &&
            ["partial", "done"].includes(j.status) &&
            !j.remaining &&
            j.read > 0 &&
            j.attempts === j.batches,
        ) &&
        jobs.some((j) => j.batches > 0),
      agent + "-live",
    );
  }
  requireOk(report.kinds.memory && report.kinds.standard, "both-kinds");
  requireOk(
    report.markdown === first.items.length &&
      report.verified === report.markdown,
    "durable-evidence",
  );
  requireOk(
    report.recall.hits === report.recall.probes &&
      !report.recall.leaks &&
      !report.recall.unmapped &&
      (!target || report.assigned > 0) &&
      report.recall.memory &&
      report.recall.standard,
    "recall",
  );
}
try {
  await run();
  report.pass = true;
} catch (e) {
  report.pass = false;
  report.step = step;
  report.line = Number(e.stack?.match(/live-history.mjs:(\d+)/)?.[1] || 0);
  process.exitCode = 1;
} finally {
  try {
    await app?.close();
  } finally {
    await rm(root, { recursive: true, maxRetries: 3 });
  }
  console.log("result", JSON.stringify(report));
}
// Reopen the isolated journal in the exact matching release. Resolve only
// already present history roots. No project contents or real work are sent.
async function recall() {
  const db = await openJournal(dir);
  const ctx = {
    db,
    dir,
    views: [],
    api: {},
    dispose: [],
    settings: () => ({ agents: ["Codex", "Antigravity"], memory: 2048 }),
    save: (...a) => db.save(...a),
    changed() {},
  };
  const out = {
    memory: 0,
    standard: 0,
    probes: 0,
    hits: 0,
    leaks: 0,
    matchedRoots: 0,
    unmapped: 0,
  };
  const client = codex(dir);
  try {
    await installLearning(ctx);
    await installTwin(ctx);
    installProjects(ctx);
    const needed = new Set(
      db
        .all("item:")
        .map((x) => x.rootRefs?.[0])
        .filter(Boolean),
    );
    await client.initialize();
    const account = await identity(client);
    requireOk(
      db
        .all("learning:")
        .some((j) => j.source === "Codex" && j.account === account),
      "account",
    );
    const paths = new Set();
    for (const archived of [true, false]) {
      let cursor = null;
      for (let pages = 0; pages < 120; pages++) {
        const page = await client.request("thread/list", {
          archived,
          sourceKinds: ["cli", "vscode", "appServer"],
          modelProviders: [],
          currentAccountOnly: true,
          useStateDbOnly: true,
          limit: 20,
          cursor,
        });
        for (const t of page.data)
          if (typeof t.cwd === "string") paths.add(t.cwd);
        cursor = page.nextCursor;
        if (!cursor) break;
      }
    }
    const matches = [];
    for (const p of paths) {
      const d = await directoryClaim(p);
      if (d && needed.has(d.rootRefs[0])) {
        needed.delete(d.rootRefs[0]);
        matches.push(await realpath(p));
      }
    }
    if (matches.length) {
      ctx.pick = async () =>
        matches.filter(
          (x) => !matches.some((y) => y !== x && x.startsWith(y + "/")),
        );
      const roots = await ctx.api.pick();
      await ctx.api.project({ name: "isolated-history-test", roots });
      out.matchedRoots = roots.length;
    }
    const items = ctx.views.flatMap((f) => f().items ?? []);
    for (const x of items) {
      if (!x.global && !x.projectId) {
        out.unmapped++;
        continue;
      }
      for (const agent of x.agents)
        for (const goal of [x.body, x.topic]) {
          const hit = (a, id) =>
            ctx
              .recall({ agent: a, projectId: id, goal, deferred: [] })
              .some((r) => r.id === x.id);
          out.probes++;
          if (hit(agent, x.projectId)) {
            out.hits++;
            out[x.kind]++;
          }
          if (
            !x.global &&
            (hit(agent, null) || hit(agent, "unrelated-project"))
          )
            out.leaks++;
          if (hit(agent === "Codex" ? "Antigravity" : "Codex", x.projectId))
            out.leaks++;
        }
    }
  } finally {
    client.close();
    for (const fn of ctx.dispose) await fn();
    await db.close();
  }
  return out;
}
