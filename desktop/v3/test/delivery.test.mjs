import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import {
  prepare,
  inspect,
  deliver,
  evidenceChecklist,
  acceptance,
  revisionCap,
} from "../delivery.mjs";

async function fixture(t) {
  // Everything (including temporary files and synthetic "originals") stays in test/.
  const base = await fs.mkdtemp(join(import.meta.dirname, ".delivery-"));
  async function makeRemovable(dir) {
    await fs.chmod(dir, 0o700);
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await makeRemovable(join(dir, entry.name));
    }
  }
  t.after(async () => {
    await makeRemovable(base);
    await fs.rm(base, { recursive: true, force: true });
  });
  const dir = join(base, "host"),
    a = join(base, "alpha"),
    b = join(base, "beta");
  for (const path of [dir, a, b]) await fs.mkdir(path);
  const start = (roots = [a], targets = roots, limits) =>
    prepare({
      dir,
      work: { id: "example-id", goal: "Synthetic output", roots, targets },
      limits,
    });
  return { dir, base, a, b, start };
}
const put = (path, value = "sample") => fs.writeFile(path, value);
const get = (path) => fs.readFile(path, "utf8");
const absent = (path) => assert.rejects(fs.lstat(path), { code: "ENOENT" });

test("JSON round trip, equal roots, same filenames, private independent attempts", async (t) => {
  const { a, b, dir, start } = await fixture(t);
  await put(join(a, "README"), "A");
  await put(join(b, "README"), "B");
  const s = JSON.parse(JSON.stringify(await start([b, a, a], [b])));
  const other = await start([a, b], [b]);
  assert.equal(s.cwd.startsWith(dir + "/"), true);
  assert.notEqual(s.cwd, other.cwd);
  assert.deepEqual((await fs.readdir(s.cwd)).sort(), ["alpha", "beta"]);
  assert.deepEqual(
    s.manifest.map((f) => f.path),
    ["alpha/README", "beta/README"],
  );
  assert.notEqual(s.manifest[0].rootId, s.manifest[1].rootId);
  assert.equal(JSON.stringify(s).includes("Synthetic output"), false);
  assert.equal((await fs.stat(join(s.cwd, "alpha/README"))).mode & 0o222, 0);
  await put(join(s.cwd, "beta/README"), "updated");
  assert.equal(await get(join(b, "README")), "B");
  assert.equal(await get(join(other.cwd, "beta/README")), "B");
  const report = await inspect(s);
  assert.deepEqual(report, await inspect(s));
  assert.deepEqual(
    report.roots.map((r) => [r.target, r.changes]),
    [
      [false, 0],
      [true, 1],
    ],
  );
  assert.deepEqual(
    report.files.map((f) => f.path),
    ["beta/README"],
  );
  assert.deepEqual(report.files[0].diff, { before: "B", after: "updated" });
  assert.notEqual(report.digest, (await inspect(other)).digest);
  await assert.rejects(deliver(other, report.digest), {
    code: "STALE_APPROVAL",
  });
  const receipt = await deliver(s, report.digest);
  assert.deepEqual(receipt.written, ["beta/README"]);
  assert.equal(await get(join(a, "README")), "A");
  assert.equal(await get(join(b, "README")), "updated");
});

test("zero roots get a fresh empty workspace and no implicit output grant", async (t) => {
  const { start } = await fixture(t);
  const s = await start([]);
  assert.deepEqual(await fs.readdir(s.cwd), []);
  assert.deepEqual((await inspect(s)).files, []);
  await put(join(s.cwd, "unapproved"));
  await assert.rejects(inspect(s), { code: "OUT_OF_SCOPE" });
});

test("fail closed on ambiguous, overlapping, private and out-of-grant roots", async (t) => {
  const { a, b, start, base, dir } = await fixture(t);
  const sub = join(a, "beta");
  await fs.mkdir(sub);
  await assert.rejects(start([a], [b]), { code: "INVALID_TARGET" });
  await assert.rejects(start([a, sub]), { code: "OVERLAPPING_ROOTS" });
  await assert.rejects(start([b, sub]), { code: "DUPLICATE_BASENAME" });
  for (const path of [dir, base, join(dir, "objects")]) {
    await assert.rejects(start([path]), { code: "PRIVATE_ROOT" });
  }
  await assert.rejects(start(["."]), { code: "INVALID_PATH" });
  await assert.rejects(start([a + "/../beta"]), { code: "INVALID_PATH" });
  await fs.chmod(a, 0o555);
  await assert.rejects(start([a]), { code: "READ_ONLY_ROOT" });
  assert.deepEqual(await fs.readdir(dir), []);
});

test("filter private areas and metadata before reading and prohibit inserting them into the copy", async (t) => {
  const { a, start } = await fixture(t);
  for (const part of [".git", ".codex", ".ssh", "node_modules", ".patrick"]) {
    await fs.mkdir(join(a, part));
    await put(join(a, part, "synthetic"));
  }
  await assert.rejects(start([join(a, ".ssh")]), { code: "PRIVATE_ROOT" });
  for (const part of [".env.local", ".npmrc", "pair.key", "credentials.json"])
    await put(join(a, part));
  await put(join(a, "public.txt"), "ok");
  const s = await start([a], [a], { maxBytes: 2 });
  assert.equal(s.usage.excluded, 9);
  assert.deepEqual(await fs.readdir(join(s.cwd, "alpha")), ["public.txt"]);
  await put(join(s.cwd, "alpha/.ENV"));
  await assert.rejects(inspect(s), { code: "PRIVATE_PATH" });
});

test("aggregate and per-file budgets fail without leaking partially copied attempts", async (t) => {
  const { a, b, dir, start } = await fixture(t);
  await put(join(a, "a"), "aaaa");
  await put(join(b, "b"), "bb");
  await fs.mkdir(join(b, "nested"));
  for (const limits of [
    { maxFileBytes: 3 },
    { maxBytes: 5 },
    { maxFiles: 1 },
    { maxDepth: 0 },
    { maxEntries: 4 },
  ]) {
    await assert.rejects(start([a, b], [a, b], limits), {
      code: "COPY_BUDGET",
    });
    assert.deepEqual(await fs.readdir(dir), []);
  }
  await assert.rejects(start([a], [a], { maxBytes: NaN }), {
    code: "INVALID_BUDGET",
  });
  const s = await start([a, b], [a, b], { maxBytes: 6 });
  assert.equal(s.usage.bytes, 6);
  await put(join(s.cwd, "beta/nested/new"), "x");
  await assert.rejects(inspect(s), { code: "COPY_BUDGET" });
  await absent(join(b, "nested/new"));
});

test("links in roots, descendants, copies and writeback paths cannot escape", async (t) => {
  const { a, b, base, dir, start } = await fixture(t);
  const external = join(b, "file");
  await put(external);
  const link = join(base, "redirect");
  await fs.symlink(a, link, "dir");
  await assert.rejects(start([link]), { code: "UNSAFE_DIRECTORY" });
  const path = join(a, "file");
  await fs.symlink(external, path);
  await assert.rejects(start(), { code: "UNSAFE_FILE" });
  await fs.unlink(path);
  await fs.link(external, path);
  await assert.rejects(start(), { code: "UNSAFE_FILE" });
  assert.deepEqual(await fs.readdir(dir), []);
  await fs.unlink(path);
  await fs.mkdir(join(a, "docs"));
  await put(join(a, "docs/file"));
  const s = await start();
  const copied = join(s.cwd, "alpha/docs/file");
  await fs.unlink(copied);
  await fs.link(external, copied);
  await assert.rejects(inspect(s), { code: "UNSAFE_FILE" });
  await fs.unlink(copied);
  await fs.symlink(external, copied);
  await assert.rejects(inspect(s), { code: "UNSAFE_FILE" });
  await fs.unlink(copied);
  await put(copied, "output");
  const { digest } = await inspect(s);
  await fs.rename(join(a, "docs"), join(base, "moved"));
  await fs.symlink(b, join(a, "docs"), "dir");
  await assert.rejects(deliver(s, digest), { code: "UNSAFE_FILE" });
  assert.equal(await get(external), "sample");
});

test("resist chmod bypass on non-targets, swapped root and forged snapshot", async (t) => {
  const { a, b, start, base } = await fixture(t);
  await put(join(a, "x"));
  const s = await start([a, b], [b]);
  const x = join(s.cwd, "alpha/x");
  await fs.chmod(x, 0o600);
  await put(x, "edit");
  await fs.chmod(x, 0o400);
  await assert.rejects(inspect(s), { code: "OUT_OF_SCOPE" });
  const forged = structuredClone(s);
  forged.roots[0].target = true;
  await assert.rejects(inspect(forged), { code: "INVALID_SNAPSHOT" });
  const ok = await start();
  await put(join(ok.cwd, "alpha/x"), "change");
  const { digest } = await inspect(ok);
  await fs.rename(a, join(base, "former"));
  await fs.mkdir(a);
  await put(join(a, "x"));
  await assert.rejects(deliver(ok, digest), { code: "DIRECTORY_CHANGED" });
  assert.equal(await get(join(a, "x")), "sample");
});

test("digest freezes bytes and baseline for an entire multi-root write, including same-length edits", async (t) => {
  const { a, b, start } = await fixture(t);
  await put(join(a, "x"), "a");
  await put(join(b, "x"), "b");
  const s = await start([a, b]);
  await put(join(s.cwd, "alpha/x"), "A");
  await put(join(s.cwd, "beta/x"), "B");
  const { digest } = await inspect(s);
  await assert.rejects(deliver(s), { code: "APPROVAL_REQUIRED" });
  await put(join(s.cwd, "beta/x"), "C");
  await assert.rejects(deliver(s, digest), { code: "STALE_APPROVAL" });
  await put(join(s.cwd, "beta/x"), "B");
  await put(join(b, "x"), "c");
  await assert.rejects(
    deliver(s, digest),
    (e) => e.code === "VERSION_CONFLICT" && !e.receipt.written.length,
  );
  assert.equal(await get(join(a, "x")), "a");
  assert.equal(await get(join(b, "x")), "c");
});

test("publish only inspected changes, preserve modes, support binary and empty files, refuse replay", async (t) => {
  const { a, b, start } = await fixture(t);
  await put(join(a, "script"), "v1");
  await fs.chmod(join(a, "script"), 0o751);
  await put(join(b, "old"));
  const s = await start([a, b]);
  await put(join(s.cwd, "alpha/script"), "v2");
  await fs.unlink(join(s.cwd, "beta/old"));
  await fs.mkdir(join(s.cwd, "beta/nested/deep"), { recursive: true });
  const binary = Buffer.from([0, 1, 255]);
  await put(join(s.cwd, "beta/nested/deep/new"), binary);
  await put(join(s.cwd, "alpha/empty"), "");
  const report = await inspect(s);
  assert.deepEqual(
    report.files.map((f) => f.change),
    ["added", "modified", "added", "deleted"],
  );
  assert.equal(report.files[2].diff, null);
  assert.equal(await get(join(b, "old")), "sample");
  const receipt = await deliver(s, report.digest);
  assert.deepEqual(receipt.pending, []);
  assert.deepEqual(receipt.uncertain, []);
  assert.equal(receipt.written.length, 6);
  assert.deepEqual(await fs.readFile(join(b, "nested/deep/new")), binary);
  assert.equal(await get(join(a, "script")), "v2");
  assert.equal((await fs.stat(join(a, "script"))).mode & 0o777, 0o751);
  assert.equal(await get(join(a, "empty")), "");
  await absent(join(b, "old"));
  assert.deepEqual((await fs.readdir(a)).sort(), ["empty", "script"]);
  await assert.rejects(deliver(s, report.digest), { code: "VERSION_CONFLICT" });
});

test("a competing save wins without being clobbered, retaining the original and a partial receipt", async (t) => {
  const { a, start } = await fixture(t);
  for (const name of ["a", "b", "c"]) await put(join(a, name));
  const s = await start();
  for (const name of ["a", "b", "c"])
    await put(join(s.cwd, "alpha", name), "new");
  const { digest } = await inspect(s);
  const link = fs.link;
  const hook = t.mock.method(fs, "link", async (source, destination) => {
    if (destination === join(a, "b") && source.endsWith("after"))
      await put(destination, "concurrent");
    return link(source, destination);
  });
  syncBuiltinESMExports();
  try {
    let receipt;
    await assert.rejects(deliver(s, digest), (e) => {
      receipt = e.receipt;
      return e.code === "EEXIST";
    });
    assert.deepEqual(receipt.written, ["alpha/a"]);
    assert.deepEqual(receipt.uncertain, ["alpha/b"]);
    assert.deepEqual(receipt.pending, ["alpha/c"]);
    assert.equal(await get(join(a, "b")), "concurrent");
    assert.equal(await get(join(receipt.recovery, "before")), "sample");
    assert.equal(await get(join(a, "a")), "new");
    assert.equal(await get(join(a, "c")), "sample");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

const digest = "a".repeat(64);
const criteria = [
  { id: "run", kind: "test", expected: "The synthetic run exits cleanly" },
  {
    id: "tone",
    kind: "review",
    expected: "Uses direct language",
    rubric: "style-v1",
  },
];
function proof(index, overrides = {}) {
  const row = evidenceChecklist({ digest, criteria })[index];
  return {
    criterionId: row.id,
    digest,
    criterionDigest: row.criterionDigest,
    source: index === 0 ? "host" : "owner",
    verified: true,
    passed: true,
    ref: "receipt-" + index,
    ...overrides,
  };
}

test("A07 host evidence plus approved independent review or owner decision, bound to each expectation", () => {
  const evidence = [
    proof(0),
    proof(1, {
      source: "review",
      independent: true,
      sameSource: true,
      rubric: "style-v1",
    }),
  ];
  const passed = acceptance({ digest, criteria, evidence });
  assert.equal(passed.archive, true);
  assert.equal(passed.action, "archive");
  assert.deepEqual(passed.counts, { passed: 2, failed: 0, missing: 0 });
  assert.equal(passed.checklist[1].sameSource, true);
  const history = structuredClone(passed);
  assert.equal(
    acceptance({ digest: "f".repeat(64), criteria, evidence }).archive,
    false,
  );
  assert.equal(
    acceptance({
      digest,
      criteria: [{ ...criteria[0], expected: "different output" }, criteria[1]],
      evidence,
    }).action,
    "collect",
  );
  evidence[1].independent = false;
  assert.equal(acceptance({ digest, criteria, evidence }).archive, false);
  assert.deepEqual(passed, history);
  assert.ok(
    acceptance({ digest, criteria, evidence: [proof(0), proof(1)] }).archive,
  );
});

test("empty, missing, agent-only, unverified, mismatched rubric and stale evidence are never success", () => {
  assert.equal(acceptance({ digest }).archive, false);
  for (const evidence of [
    [],
    [proof(0, { source: "agent" }), proof(1)],
    [proof(0, { verified: false }), proof(1)],
    [
      proof(0),
      proof(1, {
        source: "review",
        independent: true,
        sameSource: false,
        rubric: "unknown",
      }),
    ],
    [proof(0), proof(1, { ref: "" })],
  ]) {
    const decision = acceptance({ digest, criteria, evidence });
    assert.equal(decision.archive, false);
    assert.equal(decision.action, "collect");
    assert.ok(decision.counts.missing > 0);
  }
  const stale = acceptance({
    digest,
    criteria,
    evidence: [proof(0), proof(1)],
    inspection: { digest: "b".repeat(64) },
  });
  assert.equal(stale.reason, "STALE_EVIDENCE");
  assert.throws(
    () => acceptance({ digest, criteria: [criteria[0], criteria[0]] }),
    { code: "INVALID_CRITERION" },
  );
});

test("file criteria only pass for the inspected artifact and requested change", async (t) => {
  const { start } = await fixture(t);
  const s = await start();
  const path = "alpha/summary";
  await put(join(s.cwd, path), "draft");
  const inspection = await inspect(s);
  const file = {
    id: "summary",
    kind: "file",
    expected: "A new summary",
    path,
    change: "added",
  };
  const input = { digest: inspection.digest, inspection, criteria: [file] };
  assert.equal(acceptance(input).archive, true);
  assert.equal(
    acceptance({ ...input, criteria: [{ ...file, change: "modified" }] })
      .action,
    "revise",
  );
  await put(join(s.cwd, path), "different");
  assert.equal(
    acceptance({ ...input, inspection: await inspect(s) }).archive,
    false,
  );
});

test("A07 revisions target failures, pause at two without closing, and stop only with owner confirmation", () => {
  const input = {
    digest,
    criteria,
    evidence: [proof(0, { passed: false }), proof(0), proof(1)],
  };
  for (const revisions of [0, 1]) {
    const decision = acceptance({ ...input, revisions });
    assert.equal(decision.action, "revise");
    assert.deepEqual(decision.revise, ["run"]);
  }
  assert.equal(acceptance({ ...input, revisions: 2 }).action, "pause");
  assert.equal(
    acceptance({ ...input, revisions: 2, stopConfirmed: true }).action,
    "unmet",
  );
  assert.equal(
    acceptance({ ...input, revisions: 2, evidence: [proof(0), proof(1)] })
      .action,
    "archive",
  );
  for (const [reason, state] of [
    ["REVISION_LIMIT", { revisions: 2 }],
    ["BUDGET", { budgetExhausted: true }],
    ["NO_PROGRESS", { noProgress: true }],
    ["DEADLINE", { now: 40, deadline: 40 }],
  ]) {
    assert.equal(revisionCap(state).allowed, false);
    assert.equal(acceptance({ ...input, ...state }).reason, reason);
  }
  assert.deepEqual(revisionCap({ revisions: 1 }), {
    allowed: true,
    remaining: 1,
    reason: null,
  });
  assert.throws(() => revisionCap({ revisions: -1 }), {
    code: "INVALID_REVISION_STATE",
  });
});

test("replay a journal snapshot with its revision, keep extra private areas out and combine grant and available budgets", async (t) => {
  const { dir, a, b, start } = await fixture(t);
  await put(join(a, "input"), "123");
  const work = {
    id: "work",
    goal: "Example",
    roots: [a],
    targets: [a],
    copyBudget: { maxBytes: 2 },
  };
  await assert.rejects(prepare({ dir, work, limits: { maxBytes: 10 } }), {
    code: "COPY_BUDGET",
  });
  await assert.rejects(
    prepare({ dir, work, privateRoots: [join(a, "private")] }),
    { code: "PRIVATE_ROOT" },
  );
  const s = await start([a], [a, a]);
  assert.deepEqual(await inspect({ ...s, rev: 3 }), await inspect(s));
  const rerouted = structuredClone(s);
  rerouted.roots[0].path = b;
  await assert.rejects(inspect(rerouted), { code: "INVALID_SNAPSHOT" });
});

test("case-only renames, disappearing directories and a replaced workspace fail closed", async (t) => {
  const { a, start, base } = await fixture(t);
  await put(join(a, "output"));
  await fs.mkdir(join(a, "folder"));
  const s = await start();
  const dir = join(s.cwd, "alpha");
  await fs.rename(join(dir, "output"), join(dir, "OUTPUT"));
  await assert.rejects(inspect(s), { code: "AMBIGUOUS_PATH" });
  await fs.rename(join(dir, "OUTPUT"), join(dir, "output"));
  await fs.rmdir(join(dir, "folder"));
  await assert.rejects(inspect(s), { code: "DIRECTORY_REMOVAL" });
  await fs.rename(s.cwd, join(base, "prior-attempt"));
  await fs.mkdir(s.cwd);
  await assert.rejects(inspect(s), { code: "DIRECTORY_CHANGED" });
  assert.equal(await get(join(a, "output")), "sample");
});

test("file evidence needs actual hashed bytes and cannot be a path-only assertion", () => {
  const input = {
    digest,
    criteria: [{ id: "f", kind: "file", path: "alpha/x", expected: "created" }],
  };
  for (const file of [
    { path: "alpha/x" },
    { path: "alpha/x", change: "added", after: "not-a-digest", before: null },
  ]) {
    const result = acceptance({
      ...input,
      inspection: { digest, files: [file] },
    });
    assert.equal(result.action, "collect");
  }
});

test("no hard-link support fails before the original moves and leaves no private stage behind", async (t) => {
  const { a, start } = await fixture(t);
  await put(join(a, "x"));
  const s = await start();
  await put(join(s.cwd, "alpha/x"), "v2");
  const { digest } = await inspect(s);
  const hook = t.mock.method(fs, "link", async () => {
    throw Object.assign(Error("Unsupported"), { code: "ENOTSUP" });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(deliver(s, digest), { code: "ENOTSUP" });
    assert.deepEqual(await fs.readdir(a), ["x"]);
    assert.equal(await get(join(a, "x")), "sample");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a known read-only destination blocks the whole batch before publication", async (t) => {
  const { a, start } = await fixture(t);
  await put(join(a, "last"));
  await fs.chmod(join(a, "last"), 0o444);
  const s = await start();
  await put(join(s.cwd, "alpha/first"));
  await put(join(s.cwd, "alpha/last"), "modified");
  const { digest } = await inspect(s);
  await assert.rejects(
    deliver(s, digest),
    (e) => e.code === "READ_ONLY_FILE" && e.receipt.pending.length === 2,
  );
  await absent(join(a, "first"));
  assert.equal(await get(join(a, "last")), "sample");
});

test("an in-place save racing the displacement is restored with its new bytes", async (t) => {
  const { a, start } = await fixture(t);
  await put(join(a, "file"), "original");
  const s = await start();
  await put(join(s.cwd, "alpha/file"), "proposed");
  const { digest } = await inspect(s);
  const rename = fs.rename;
  const hook = t.mock.method(fs, "rename", async (from, to) => {
    if (from === join(a, "file")) await put(from, "external");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(deliver(s, digest), { code: "VERSION_CONFLICT" });
    assert.equal(await get(join(a, "file")), "external");
    assert.deepEqual(await fs.readdir(a), ["file"]);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});
