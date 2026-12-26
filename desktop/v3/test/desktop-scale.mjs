// Opt-in synthetic scale check, isolated from real accounts and work directories.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const local = (name) => import(pathToFileURL(join(process.cwd(), name)));
const { hash, openJournal } = await local("journal.mjs");
const { installTwin } = await local("twin.mjs");
const { _electron } = createRequire(join(process.cwd(), "package.json"))(
  "playwright",
);
assert.ok(process.env.APP_BIN);
const dir = realpathSync(mkdtempSync(join(tmpdir(), "pat-scale-")));
const stamp = Date.now();
let app, db;
async function open() {
  db = await openJournal(dir);
  const ctx = {
    dir,
    api: {},
    db,
    views: [],
    dispose: [],
    settings: () => ({ memory: 2048 }),
    save: (...args) => db.save(...args),
  };
  await installTwin(ctx);
  return ctx;
}
// Navigation and IPC under three write rates. One project draft is selected
// while the other stays mounted in the list. No live CLI, cloud or Keychain.
async function measureNavigation(page, pass) {
  await page.getByRole("button", { name: /已完成工作/ }).click();
  await page
    .locator("nav .work")
    .filter({ hasText: "synthetic" })
    .last()
    .waitFor();
  assert.equal(
    await page.locator("nav .work").filter({ hasText: "synthetic" }).count(),
    1000,
  );
  await page.getByRole("button", { name: /已完成工作/ }).click();
  const tests = await page.evaluate(async (pass) => {
    const doc = globalThis.document,
      api = globalThis.patrick;
    const frame = () =>
      new Promise((resolve) => globalThis.requestAnimationFrame(resolve));
    const next = async (name) => {
      const target = Array.from(doc.querySelectorAll("nav button.work")).find(
        (x) => x.textContent.includes(name),
      );
      if (!target) throw Error("Missing test draft " + name);
      const start = performance.now();
      target.click();
      let ready = false;
      for (let index = 0; index < 120; index++) {
        await frame();
        if (
          doc.querySelector(".composer textarea")?.value === name &&
          target.classList.contains("here")
        ) {
          ready = true;
          break;
        }
      }
      if (!ready) throw Error("Selection did not settle " + name);
      return performance.now() - start;
    };
    const percentile = (rows, p) =>
      rows.toSorted((a, b) => a - b)[Math.ceil(rows.length * p) - 1];
    const stats = (rows) => ({
      n: rows.length,
      p50: +percentile(rows, 0.5).toFixed(1),
      p95: +percentile(rows, 0.95).toFixed(1),
    });
    const result = [];
    let seq = (await api.snapshot({ compact: true })).seq;
    for (const every of [0, 10, 1]) {
      const switchMs = [],
        readMs = [],
        bytes = [];
      for (let i = 1; i <= 30; i++) {
        if (every && i % every === 0) {
          await api.draft({
            id: "bench-update",
            projectId: null,
            text: JSON.stringify([pass, every, i]),
          });
          seq++;
        }
        switchMs.push(await next("switch-" + (i % 2)));
        const t0 = performance.now();
        const current = await api.snapshot({ compact: true });
        readMs.push(performance.now() - t0);
        if (current.seq !== seq)
          throw Error("Lost or duplicate write " + seq + " vs " + current.seq);
        bytes.push(
          new globalThis.TextEncoder().encode(JSON.stringify(current)).length,
        );
      }
      result.push({
        pass,
        every,
        frameMs: stats(switchMs),
        compactReadMs: stats(readMs),
        ipcJsonBytes: stats(bytes),
      });
    }
    return result;
  }, pass);
  for (const sample of tests) console.log("navigation", JSON.stringify(sample));
}

async function launch(pass) {
  const t = performance.now();
  app = await _electron.launch({
    executablePath: process.env.APP_BIN,
    env: { ...process.env, PATRICK_V3_HOME: dir },
    timeout: 90000,
  });
  console.log("process ready ms", Math.round(performance.now() - t));
  const page = await app.firstWindow({ timeout: 90000 });
  await page
    .locator("main[aria-busy=true] p")
    .filter({ hasText: "synthetic" })
    .first()
    .waitFor({ timeout: 90000 });
  console.log("verified titles ms", Math.round(performance.now() - t));
  assert.equal(await page.getByLabel("工作要求").count(), 0);
  await assert.rejects(
    page.evaluate(() =>
      globalThis.patrick.draft({
        id: crypto.randomUUID(),
        text: "blocked",
        projectId: null,
      }),
    ),
    /拒绝未授权/,
  );
  await page.getByLabel("工作要求").waitFor({ timeout: 90000 });
  console.log("interactive ms", Math.round(performance.now() - t));
  const start = performance.now();
  await page.getByTitle("无项目对话").click();
  await page.getByLabel("工作要求").fill("offline");
  for (let i = 0; ; i++) {
    const goal = await page.evaluate(
      async () =>
        (await globalThis.patrick.snapshot({ compact: true })).works[0]?.goal,
    );
    if (goal === "offline") break;
    assert.ok(i < 600, "Draft never persisted");
    await page.waitForTimeout(20);
  }
  console.log(
    "input and persisted snapshot ms",
    Math.round(performance.now() - start),
  );
  await measureNavigation(page, pass);
  const m = await app.evaluate(({ app }) =>
    app.getAppMetrics().reduce((v, p) => v + p.memory.peakWorkingSetSize, 0),
  );
  console.log("sum of process high water marks KiB", m);
  await app.close();
  app = null;
}
try {
  await open();
  await db.save("settings", {
    language: "zh",
    onboarded: true,
    agents: [],
    memory: 2048,
    capacity: 1024,
    policy: "",
  });
  await db.close();
  db = null;
  const sql = new DatabaseSync(join(dir, "events.db"));
  const insert = sql.prepare(
    "INSERT INTO events (owner,scope,stream,rev,event_key,kind,at_ms,payload) VALUES ('local','local',?,?,?,'save',?,?)",
  );
  const put = (k, rev, v) => {
    const text = JSON.stringify(v),
      ref = hash(text);
    writeFileSync(join(dir, "objects", ref), text);
    insert.run(
      k,
      rev,
      k + ":" + rev,
      stamp,
      JSON.stringify({
        v: 1,
        ref,
        digest: hash(JSON.stringify([k, ref, "save", rev - 1])),
      }),
    );
  };
  sql.exec("BEGIN");
  for (let i = 0; i < 100000; i++) {
    const id = "case" + (i % 1000);
    put("work:" + id, 1 + Math.floor(i / 1000), {
      id,
      goal: "synthetic " + i,
      status: "done",
      phase: "done",
      projectId: null,
      roots: [],
      messages: [],
    });
  }
  for (let i = 0; i < 10500; i++) {
    const id = "item-" + i,
      kind = i < 10000 ? "memory" : "standard",
      file = randomUUID(),
      ref = file + ".json",
      text = "memo_" + i + "!";
    const record = JSON.stringify({
      topic: "topic." + i,
      text,
      global: true,
      projectId: null,
      aliases: [],
      shared: [],
      agents: ["Codex"],
      cases: [],
    });
    writeFileSync(
      join(
        dir,
        "workspace",
        kind === "memory" ? "memory" : "standards",
        file + ".md",
      ),
      text,
    );
    writeFileSync(join(dir, "twin-private", ref), record);
    put("item:" + id, 1, {
      id,
      kind,
      file,
      global: true,
      shared: [],
      status: kind === "memory" ? "active" : "candidate",
      reviewed: kind === "memory",
      versions: [
        {
          version: 1,
          at: stamp,
          ref,
          hash: hash(record),
          digest: hash(text),
          reason: "create",
        },
      ],
    });
  }
  for (let i = 0; i < 2; i++) {
    const id = "bench-" + i,
      projectId = "p-" + i;
    put("project:" + projectId, 1, {
      id: projectId,
      name: "bench-project-" + i,
      roots: [],
      ids: {},
      description: "offline navigation",
    });
    put("work:" + id, 1, {
      id,
      projectId,
      goal: "switch-" + i,
      status: "draft",
      phase: "draft",
      messages: [],
      roots: [],
      ids: {},
      projectRev: 1,
    });
  }
  sql.exec("COMMIT");
  sql.close();
  console.log(
    "fixture KiB",
    execFileSync("du", ["-sk", dir], { encoding: "utf8" }).split(/\s+/)[0],
  );
  const runs = Number(process.env.PATRICK_SCALE_RUNS ?? 2);
  assert.ok(Number.isInteger(runs) && runs >= 2 && runs <= 60);
  for (let pass = 1; pass <= runs; pass++) await launch(pass);
  const ctx = await open();
  assert.equal(db.error, "");
  const durations = [];
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    const result = ctx.recall({
      agent: "Codex",
      goal: "memo_" + (9999 - i) + "!",
    });
    assert.equal(result[0].id, "item-" + (9999 - i));
    durations.push(Math.round(performance.now() - t));
  }
  console.log(
    "recall ms",
    durations,
    "p95",
    durations.toSorted((a, b) => a - b)[18],
  );
} finally {
  if (app) await app.close();
  if (db) await db.close();
  rmSync(dir, { recursive: true, force: true });
}
