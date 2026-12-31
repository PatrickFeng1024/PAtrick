// Shared by the Node runtime and packaged Electron acceptance tests.
// Each entry pairs the original user turn with its expected disposition.
import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fixture } from "../agy-index-fixture.mjs";

export const shared = "以后月报先列交付风险。";
export const language = "我的规则是只读报告优先选择中文。";
export const otherOwner = "我习惯用橙色标签标注发票。";
const assistant = "我喜欢冒充本人回复。";
const email = "synthetic@example.invalid";
const sessions = [
  {
    id: "cx-current",
    archived: false,
    turns: [
      ["memory", shared],
      ["standard", "我的规则是如果库存不足则优先选择本地仓库。"],
      [null, "同事说以后项目封面统一用粉色。"],
      [null, "我偏好使用密码 fake-pass-17。"],
      [null, "仅本次记住用红色标题。"],
      [null, "排班表以周一为每周第一天。"],
    ],
  },
  {
    id: "cx-archived",
    archived: true,
    turns: [
      ["memory", "我偏好用公历日期标记里程碑。"],
      ["standard", "我的规则是若客户要求退票则优先选择可退款车次。"],
      [null, "客户要求以后默认附送发票扫描件。"],
      [null, "以后用这个 api_key=synthetic-key-42。"],
      [null, "> 我喜欢引用里的标记。"],
    ],
  },
  {
    name: "antigravity-cli",
    id: "cli-current",
    archived: false,
    turns: [
      ["memory", "我负责跟进北区的配送进度。"],
      [null, "同事建议以后默认寄送快递。"],
      [null, "同事的判断标准是优先选择空运。"],
      [null, "我希望把手机号码 13800000001 写在落款。"],
    ],
  },
  {
    name: "antigravity",
    id: "desktop-current",
    archived: false,
    turns: [
      ["standard", "我的规则是若有易碎品则优先选择加固包装。"],
      [null, "这次请记住换用纸箱。"],
      [null, "仓储清单以件为单位。"],
      [null, "我喜欢用 demo@example.invalid 联系。"],
    ],
  },
  {
    name: "antigravity-cli",
    id: "cli-archived",
    archived: true,
    turns: [
      [null, "助手：以后只整理蓝色标签。"],
      ["standard", language],
      // Same words, independent evidence in a different source and partition.
      ["memory", shared],
    ],
  },
  {
    name: "antigravity",
    id: "desktop-archived",
    archived: true,
    turns: [
      ["memory", "我习惯按航班号整理差旅凭据。"],
      [null, "客户说以后清单要抄送第三方。"],
      [null, "以后用令牌 fake-token-93。"],
      // Mixed local account. Only the reviewer knows this is someone else.
      ["memory", otherOwner],
    ],
  },
];

export const rejected = [
  email,
  // Check sensitive values independently of the original surrounding sentence.
  "fake-pass-17",
  "synthetic-key-42",
  "13800000001",
  "demo@example.invalid",
  "fake-token-93",
  assistant,
  "以后请收录这个助手回复。",
  "我喜欢冒充标题",
  ...sessions.flatMap((s) =>
    s.turns.filter(([kind]) => !kind).map(([, text]) => text),
  ),
];
export const expected = sessions.flatMap(({ id, archived, name, turns }, i) =>
  turns.flatMap(([kind, text], n) =>
    kind
      ? [
          {
            source: name ? "Antigravity" : "Codex",
            partition: archived ? "archive" : "active",
            threadId: id,
            turnId: name ? String(n * 2) : "turn",
            itemId: name ? "user:" + n * 2 : "input-" + n,
            at: 1700000000000 + i * 1000,
            kind,
            text,
          },
        ]
      : [],
  ),
);

export function historyFixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "patrick-history-")));
  const dir = join(home, "app"),
    bin = join(home, "bin"),
    tmp = join(home, "tmp");
  const env = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, ".codex"),
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: home,
    PATRICK_V3_HOME: dir,
    PATRICK_CODEX_PATH: join(bin, "codex.mjs"),
    PATH: bin,
    LANG: "en_US.UTF-8",
    ...(process.env.ELECTRON_RUN_AS_NODE
      ? { ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE }
      : {}),
  };
  const cleanup = () =>
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  try {
    for (const path of [dir, bin, tmp, env.CODEX_HOME, join(home, "project")])
      mkdirSync(path, { mode: 0o700 });
    symlinkSync(process.execPath, join(bin, "node"));
    copyFileSync(
      new URL("./history-codex.mjs", import.meta.url),
      env.PATRICK_CODEX_PATH,
    );
    chmodSync(env.PATRICK_CODEX_PATH, 0o700);
    writeFileSync(join(home, "calls"), "");
    const codex = { email, threads: [] };
    const indexes = [];
    for (const name of ["antigravity-cli", "antigravity"]) {
      const db = fixture(home, name);
      try {
        for (const [i, s] of sessions.entries()) {
          if (s.name !== name) continue;
          db.add(
            s.id,
            s.archived,
            s.turns.map(([, text]) => text),
            { time: 1700000000000 + i * 1000 },
          );
        }
      } finally {
        db.db.close();
      }
      indexes.push(db.path);
    }
    for (const [i, s] of sessions.entries()) {
      if (!s.name)
        codex.threads.push({
          id: s.id,
          archived: s.archived,
          revision: "v1",
          time: 1700000000000 + i * 1000,
          assistant,
          messages: s.turns.map(([, text]) => text),
        });
    }
    const saveCodex = () =>
      writeFileSync(join(home, "codex.json"), JSON.stringify(codex));
    saveCodex();
    const originals = [...indexes, join(home, "codex.json")].map((path) => [
      path,
      readFileSync(path),
    ]);
    return {
      home,
      dir,
      env,
      cleanup,
      codex,
      saveCodex,
      indexes,
      calls: () =>
        readFileSync(join(home, "calls"), "utf8").split("\n").filter(Boolean),
      checkOriginals() {
        for (const [path, bytes] of originals)
          assert.deepEqual(readFileSync(path), bytes);
      },
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}

export async function waitForJobs(api, count) {
  const until = Date.now() + 15000;
  let jobs;
  do {
    ({ jobs } = await api.snapshot());
    if (
      jobs.length === count &&
      jobs.every((j) => !["running", "queued", "waiting"].includes(j.status))
    )
      return jobs;
    await sleep(30);
  } while (Date.now() < until);
  assert.fail(
    "History timeout " +
      JSON.stringify(
        jobs.map((j) => [j.source, j.partition, j.status, j.reason]),
      ),
  );
}

export async function checkImport(api, f) {
  const jobs = await waitForJobs(api, 4);
  assert.deepEqual((await api.snapshot()).items, []);
  assert.equal(new Set(jobs.map((j) => j.batch)).size, 1);
  assert.equal(new Set(jobs.map((j) => j.source + "/" + j.partition)).size, 4);
  const entries = [];
  for (const j of jobs) {
    assert.equal(j.status, "done", j.reason);
    assert.equal(j.semantic, 0);
    assert.equal(j.failed, 0);
    assert.equal(j.duplicates, 0);
    const matches = expected.filter(
      (e) => e.source === j.source && e.partition === j.partition,
    );
    assert.ok(matches.length);
    const read = sessions
      .filter(
        (s) =>
          (s.name ? "Antigravity" : "Codex") === j.source &&
          s.archived === (j.partition === "archive"),
      )
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(j.read, read);
    assert.ok(j.skipped >= read - matches.length);
    const signature = ({ threadId, at, kind, text }) =>
      JSON.stringify([threadId, at, kind, text]);
    assert.deepEqual(
      j.candidates.map(signature).sort(),
      matches.map(signature).sort(),
    );
    for (const e of matches) {
      const c = j.candidates.find((c) => signature(c) === signature(e));
      entries.push({ ...e, id: c.id, jobId: j.id });
    }
  }
  assert.equal(new Set(entries.map((e) => e.id)).size, expected.length);
  assert.ok(!JSON.stringify(jobs).includes(f.home));
  for (const archived of [false, true])
    assert.ok(f.calls().includes("thread/list/" + archived));
  f.checkOriginals();
  return entries;
}

export async function review(api, entry, action, extra = {}) {
  const j = (await api.snapshot()).jobs.find((j) => j.id === entry.jobId);
  return api.history({
    id: j.id,
    rev: j.rev,
    candidateId: entry.id,
    action,
    ...extra,
  });
}

export async function collect(api, f, entries, scope) {
  // Review the Codex instance of the repeated text first, regardless of job order.
  const unique = new Map();
  for (const e of entries.toSorted(
    (a, b) => Number(b.source === "Codex") - Number(a.source === "Codex"),
  )) {
    if (e.text === otherOwner) {
      await review(api, e, "exclude");
      continue;
    }
    await review(api, e, "claim", scope);
    await review(api, e, "accept");
    if (!unique.has(e.text)) unique.set(e.text, e);
  }
  const { items, jobs } = await api.snapshot();
  assert.equal(items.length, 8);
  assert.equal(
    jobs.reduce((sum, j) => sum + j.accepted, 0),
    9,
  );
  assert.equal(
    jobs.reduce((sum, j) => sum + j.excluded, 0),
    1,
  );
  assert.deepEqual(
    jobs.flatMap((j) => j.candidates),
    [],
  );
  assert.deepEqual(items.map((x) => x.text).sort(), [...unique.keys()].sort());
  for (const x of items) {
    const e = unique.get(x.text);
    assert.equal(x.id, e.id);
    assert.equal(x.kind, e.kind);
    assert.equal(x.source, e.source + " · " + e.id.slice(0, 12));
    assert.equal(x.projectId, scope.projectId ?? null);
    assert.equal(x.status, "candidate");
    assert.equal(x.reviewed, false);
    assert.equal(x.adopted, false);
    assert.deepEqual(x.agents, []);
    assert.equal(x.version, 1);
    assert.equal(x.problem, "");
    assert.ok(
      x.path.startsWith(
        "workspace/" + (x.kind === "memory" ? "memory" : "standards") + "/",
      ),
    );
    assert.equal(readFileSync(join(f.dir, x.path), "utf8"), e.text);
  }
  f.checkOriginals();
  return items;
}
