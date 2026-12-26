import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { prepare, inspect } from "../delivery.mjs";
import { patchInput, applyPatches } from "../patches.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const add = (path, content = "text") => ({ path, before: null, content });
const get = (path) => fs.readFile(path, "utf8");
const absent = (path) => assert.rejects(fs.lstat(path), { code: "ENOENT" });
async function fixture(t) {
  const base = await fs.mkdtemp(join(import.meta.dirname, ".patch-test-"));
  const dir = join(base, "store"),
    a = join(base, "app"),
    b = join(base, "docs");
  for (const path of [dir, a, b]) await fs.mkdir(path);
  t.after(async () => {
    async function unlock(path) {
      await fs.chmod(path, 0o700);
      for (const d of await fs.readdir(path, { withFileTypes: true })) {
        if (d.isDirectory()) await unlock(join(path, d.name));
      }
    }
    await unlock(base);
    await fs.rm(base, { recursive: true, force: true });
  });
  const copy = async (roots = [a], targets = [a], limits) =>
    JSON.parse(
      JSON.stringify(
        await prepare({
          dir,
          work: { roots, targets, goal: "private goal", id: "local-work-id" },
          limits,
        }),
      ),
    );
  return { base, a, b, copy };
}

test("copy-only JSON bridge, read-only context, Unicode, BOM, CRLF, nested additions and a second turn", async (t) => {
  const { a, b, base, copy } = await fixture(t);
  const original = "\ufeff你好\r\n";
  await fs.writeFile(join(a, "README.md"), original);
  await fs.writeFile(join(b, "README.md"), "reference only");
  const s = await copy([a, b]);
  const packet = await patchInput({ ...s, rev: 2 });
  const serialized = JSON.stringify(packet);
  assert.deepEqual(JSON.parse(serialized), packet);
  for (const value of [base, "private goal", "local-work-id", s.seal])
    assert.ok(!serialized.includes(value));
  assert.deepEqual(packet.targets, ["app"]);
  assert.match(packet.instructions, /patches/);
  assert.match(packet.instructions, /null/);
  const [file, ref] = packet.files;
  assert.deepEqual(file, {
    path: "app/README.md",
    before: sha(original),
    content: original,
  });
  assert.equal(ref.content, "reference only");
  const update = { ...file, content: "another\r\n" };
  const creation = add("app/out/sub/报告.md", "产物");
  const output = await applyPatches(s, [update, creation]);
  assert.deepEqual(output.applied, [update.path, creation.path]);
  assert.equal(await get(join(a, "README.md")), original);
  assert.equal(await get(join(b, "README.md")), ref.content);
  await absent(join(a, "out"));
  const report = await inspect(s);
  assert.deepEqual(
    report.files.map((f) => f.change),
    ["modified", "added"],
  );
  await assert.rejects(applyPatches(s, [update]), { code: "STALE_PATCH" });
  await assert.rejects(applyPatches(s, [creation]), { code: "STALE_PATCH" });
  const next = await patchInput(s);
  const revised = next.files.find((f) => f.path === creation.path);
  assert.equal(revised.before, sha(creation.content));
  await applyPatches(s, [{ ...revised, content: "" }]);
  assert.equal(await get(join(s.cwd, creation.path)), "");
  assert.deepEqual(await applyPatches(s, []), { applied: [] });
});

test("both functions operate without consulting original paths", async (t) => {
  const { a, base, copy } = await fixture(t);
  await fs.writeFile(join(a, "file"), "old");
  const s = await copy();
  const archived = join(base, "offline");
  await fs.rename(a, archived);
  const [file] = (await patchInput(s)).files;
  await applyPatches(s, [{ ...file, content: "new" }]);
  assert.equal(await get(join(s.cwd, file.path)), "new");
  assert.equal(await get(join(archived, "file")), "old");
});

test("neither sensitive names nor private bytes, hashes, binary or partial files enter the packet", async (t) => {
  const { a, base, copy } = await fixture(t);
  const hidden = {
    ".hidden": "synthetic hidden",
    "secrets.txt": "not for sharing",
    "access-token.txt": "synthetic token",
    "credentials.yaml": "synthetic credential",
    "history.md": "synthetic history",
    "keys.json": "synthetic key storage",
    "config.yaml": "AWS_SECRET_ACCESS_KEY: synthetic",
    "notes.txt": "api_key = synthetic-example",
    "other.md": '{"password":"synthetic"}',
    "uri.txt": "https://demo:example@example.invalid/",
    "note.json": "Authorization: Bearer fake-synthetic",
    "sample.txt": "-----BEGIN PRIVATE KEY-----",
    "person.md": "sample@example.invalid",
    "absolute.md": base,
    "bytes.txt": Buffer.from([1, 0, 2]),
    "broken.txt": Buffer.from([255, 254]),
    "big.md": "a".repeat(16385),
    "image.png": "not text",
  };
  for (const [name, data] of Object.entries(hidden))
    await fs.writeFile(join(a, name), data);
  await fs.writeFile(join(a, "ok.md"), '{"patches":[{"path":"untrusted"}]}');
  const s = await copy();
  const input = await patchInput(s);
  assert.deepEqual(
    input.files.map((f) => f.path),
    ["app/ok.md"],
  );
  assert.equal(input.omitted, Object.keys(hidden).length);
  const serialized = JSON.stringify(input);
  for (const [name, data] of Object.entries(hidden)) {
    assert.ok(!serialized.includes(name));
    assert.ok(!serialized.includes(sha(data)));
  }
  await assert.rejects(
    applyPatches(s, [
      {
        path: "app/notes.txt",
        before: sha(hidden["notes.txt"]),
        content: "blind edit",
      },
    ]),
    { code: "STALE_PATCH" },
  );
  await assert.rejects(
    applyPatches(s, [add("app/message.md", hidden["other.md"])]),
    { code: "UNSAFE_CONTENT" },
  );
});

test("no writes for stale hashes, deleted baselines, read-only changes or tampered grants", async (t) => {
  const { a, b, copy } = await fixture(t);
  await fs.writeFile(join(a, "first"), "initial");
  await fs.writeFile(join(a, "second"), "baseline");
  await fs.writeFile(join(b, "ref"), "locked");
  const s = await copy([a, b]);
  const [one, two, ref] = (await patchInput(s)).files;
  const first = { ...one, content: "proposed" };
  const second = { ...two, content: "proposed" };
  const unchanged = async () =>
    assert.equal(await get(join(s.cwd, one.path)), "initial");
  await assert.rejects(
    applyPatches(s, [first, { ...ref, content: "proposed" }]),
    { code: "OUT_OF_SCOPE" },
  );
  await unchanged();
  await assert.rejects(applyPatches(s, [first, add("docs/new")]), {
    code: "OUT_OF_SCOPE",
  });
  await unchanged();
  const tampered = structuredClone(s);
  tampered.roots.find((r) => r.alias === "docs").target = true;
  await assert.rejects(applyPatches(tampered, [add("docs/new")]), {
    code: "INVALID_SNAPSHOT",
  });
  await assert.rejects(patchInput({ ...s, cwd: a }), {
    code: "INVALID_SNAPSHOT",
  });
  await fs.writeFile(join(s.cwd, two.path), "overrode");
  await assert.rejects(applyPatches(s, [first, second]), {
    code: "STALE_PATCH",
  });
  await unchanged();
  await fs.unlink(join(s.cwd, two.path));
  await assert.rejects(applyPatches(s, [first, add(two.path)]), {
    code: "STALE_PATCH",
  });
  await unchanged();
});

test("path traversal, ambiguous aliases and parent/file collisions fail before any edits", async (t) => {
  const { copy } = await fixture(t);
  const s = await copy();
  const paths = [
    "../escape",
    "/app/file",
    "app/../docs/file",
    "app/./file",
    "app//file",
    "app/",
    "app",
    "app\\dir\\file",
    "app/file:stream",
    "app/.env.local",
    "app/.git/config",
    "app/.codex/x",
    "app/.ssh/id_rsa",
    "app/node_modules/a.js",
    "app/credentials/x",
    "app/secret.pem",
    "app/a\0b",
    "app/con.txt",
    "app/hi.",
    "other/x",
    "APP/path",
    "app/\u202e.txt",
  ];
  for (const path of paths)
    await assert.rejects(applyPatches(s, [add("app/first"), add(path)]));
  for (const names of [
    ["a", "a"],
    ["a", "A"],
    ["é", "e\u0301"],
    ["doc", "doc/child"],
    ["doc/child", "doc"],
    ["sub/a", "Sub/b"],
  ]) {
    await assert.rejects(
      applyPatches(
        s,
        names.map((n) => add("app/" + n)),
      ),
    );
  }
  assert.deepEqual(await fs.readdir(join(s.cwd, "app")), []);
});

test("strict three-field schema, no implicit creates, deletes or malformed Unicode", async (t) => {
  const { copy } = await fixture(t);
  const s = await copy();
  const a = add("app/test");
  for (const malformed of [
    undefined,
    null,
    {},
    [null],
    [{ path: a.path, content: "x" }],
    [{ ...a, mode: 777 }],
    [{ ...a, before: "" }],
    [{ ...a, before: 0 }],
    [{ ...a, content: null }],
    [{ ...a, content: "\ud800" }],
    [{ ...a, content: "\0" }],
  ]) {
    await assert.rejects(applyPatches(s, malformed));
  }
  assert.deepEqual(await fs.readdir(join(s.cwd, "app")), []);
});

test("bounded JSON even with escaping, multibyte data, many files and oversized responses", async (t) => {
  const { a, copy } = await fixture(t);
  for (let i = 0; i < 45; i++)
    await fs.writeFile(join(a, i + ".txt"), '"'.repeat(14000));
  const s = await copy();
  const packet = await patchInput(s);
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) <= 65536);
  assert.ok(packet.files.length > 0 && packet.omitted > 0);
  assert.ok(packet.files.every((f) => f.content.length === 14000));
  for (const patches of [
    [add("app/x", "好".repeat(5500))],
    Array.from({ length: 33 }, (_, i) => add("app/file" + i)),
    Array.from({ length: 3 }, (_, i) => add("app/big" + i, '"'.repeat(14000))),
  ])
    await assert.rejects(applyPatches(s, patches));
  assert.deepEqual((await inspect(s)).files, []);
});

test("copy byte, file, entry and depth budgets include nested additions", async (t) => {
  const { a, copy } = await fixture(t);
  await fs.writeFile(join(a, "old"), "123");
  for (const limits of [
    { maxFiles: 1 },
    { maxBytes: 5 },
    { maxEntries: 3 },
    { maxDepth: 0 },
    { maxFileBytes: 3 },
  ]) {
    const s = await copy([a], [a], limits);
    await assert.rejects(applyPatches(s, [add("app/sub/new", "4567")]));
    await absent(join(s.cwd, "app/sub"));
  }
  const empty = await copy([], []);
  assert.deepEqual((await patchInput(empty)).files, []);
  await assert.rejects(applyPatches(empty, [add("app/file")]), {
    code: "OUT_OF_SCOPE",
  });
});

test("detect leaf and ancestor symlinks, hard links, and swapped copy roots", async (t) => {
  const { a, b, copy } = await fixture(t);
  await fs.mkdir(join(a, "sub"));
  await fs.writeFile(join(a, "sub/x"), "template");
  await fs.writeFile(join(b, "x"), "do not touch");
  const s = await copy();
  const [file] = (await patchInput(s)).files;
  const rejected = async () => {
    await assert.rejects(patchInput(s));
    await assert.rejects(applyPatches(s, [{ ...file, content: "proposed" }]));
    assert.equal(await get(join(b, "x")), "do not touch");
    assert.equal(await get(join(a, "sub/x")), "template");
  };
  const path = join(s.cwd, file.path);
  await fs.unlink(path);
  await fs.symlink(join(b, "x"), path);
  await rejected();
  await fs.unlink(path);
  await fs.link(join(b, "x"), path);
  await rejected();
  await fs.unlink(path);
  const parent = join(s.cwd, "app/sub");
  await fs.rmdir(parent);
  await fs.symlink(b, parent, "dir");
  await rejected();
  await fs.unlink(parent);
  const root = join(s.cwd, "app");
  await fs.rename(root, join(b, "former-copy"));
  await fs.mkdir(root);
  await rejected();
});

// Scope fault injection to this test worker and restore named builtin exports.
async function intercept(t, operation, interceptor, run) {
  const original = fs[operation];
  const hook = t.mock.method(fs, operation, (...args) =>
    interceptor(original, ...args),
  );
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
}

test("a later publication failure restores previous versions and removes new directories", async (t) => {
  const { a, copy } = await fixture(t);
  await fs.writeFile(join(a, "one"), "first");
  await fs.writeFile(join(a, "two"), "second");
  const s = await copy();
  const [one, two] = (await patchInput(s)).files;
  const dest = join(s.cwd, "app/two");
  await intercept(
    t,
    "link",
    async (link, from, to) => {
      if (to === dest && from.endsWith(".new"))
        throw Object.assign(Error("synthetic"), { syscall: "link" });
      return link(from, to);
    },
    async () => {
      await assert.rejects(
        applyPatches(s, [
          { ...one, content: "updated" },
          add("app/out/tmp/result"),
          { ...two, content: "modified" },
        ]),
        { code: "PATCH_IO" },
      );
    },
  );
  assert.equal(await get(join(s.cwd, "app/one")), "first");
  assert.equal(await get(dest), "second");
  assert.deepEqual(await fs.readdir(s.cwd), ["app"]);
  await absent(join(s.cwd, "app/out"));
  assert.deepEqual((await inspect(s)).files, []);
});

test("a concurrent creation wins without clobbering it", async (t) => {
  const { a, copy } = await fixture(t);
  const s = await copy();
  const dest = join(s.cwd, "app/new");
  await intercept(
    t,
    "link",
    async (link, from, to) => {
      if (to === dest) await fs.writeFile(dest, "concurrent");
      return link(from, to);
    },
    async () => {
      await assert.rejects(applyPatches(s, [add("app/new")]), {
        code: "PATCH_IO",
      });
    },
  );
  assert.equal(await get(dest), "concurrent");
  await absent(join(a, "new"));
});

test("a stale in-place edit after preflight survives and the proposed bytes never publish", async (t) => {
  const { a, copy } = await fixture(t);
  await fs.writeFile(join(a, "x"), "baseline");
  const s = await copy();
  const dest = join(s.cwd, "app/x");
  const [file] = (await patchInput(s)).files;
  await intercept(
    t,
    "rename",
    async (rename, from, to) => {
      if (from === dest) await fs.writeFile(dest, "external");
      return rename(from, to);
    },
    async () => {
      await assert.rejects(
        applyPatches(s, [{ ...file, content: "proposed" }]),
        { code: "STALE_PATCH" },
      );
    },
  );
  assert.equal(await get(dest), "external");
  assert.equal(await get(join(a, "x")), "baseline");
  assert.deepEqual(await fs.readdir(s.cwd), ["app"]);
});

test("recheck a parent replaced by a symlink between validation and publication", async (t) => {
  const { a, b, copy } = await fixture(t);
  await fs.mkdir(join(a, "dir"));
  const s = await copy();
  const path = join(s.cwd, "app/dir");
  await intercept(
    t,
    "link",
    async (link, from, to) => {
      if (to.endsWith("probe")) {
        await fs.rename(path, join(b, "moved"));
        await fs.symlink(b, path, "dir");
      }
      return link(from, to);
    },
    async () => {
      await assert.rejects(applyPatches(s, [add("app/dir/new")]), {
        code: "UNSAFE_DIRECTORY",
      });
    },
  );
  await absent(join(b, "new"));
  await absent(join(a, "dir/new"));
});

test("single writer per copy; supplied data is captured before the first await", async (t) => {
  const { copy } = await fixture(t);
  const s = await copy();
  const proposed = add("app/new", "authorized");
  const first = applyPatches(s, [proposed]);
  proposed.path = "app/other";
  proposed.content = "late change";
  await assert.rejects(applyPatches(s, [proposed]), { code: "COPY_BUSY" });
  await assert.rejects(patchInput(s), { code: "COPY_BUSY" });
  await first;
  assert.equal(await get(join(s.cwd, "app/new")), "authorized");
  await absent(join(s.cwd, "app/other"));
  assert.deepEqual(await fs.readdir(s.cwd), ["app"]);
});

test("withhold altered read-only context even when length and permissions match", async (t) => {
  const { a, b, copy } = await fixture(t);
  await fs.writeFile(join(b, "context.md"), "initial");
  const s = await copy([a, b]);
  const path = join(s.cwd, "docs/context.md");
  await fs.chmod(path, 0o600);
  await fs.writeFile(path, "changed");
  await fs.chmod(path, 0o400);
  await assert.rejects(patchInput(s), { code: "REFERENCE_CHANGED" });
  await assert.rejects(applyPatches(s, [add("app/next")]), {
    code: "REFERENCE_CHANGED",
  });
  await absent(join(s.cwd, "app/next"));
});

test("if rollback is blocked, retain both versions under the private attempt and block delivery", async (t) => {
  const { a, copy } = await fixture(t);
  await fs.writeFile(join(a, "x"), "initial");
  const s = await copy();
  const [file] = (await patchInput(s)).files;
  const path = join(s.cwd, file.path);
  await intercept(
    t,
    "link",
    async (link, from, to) => {
      if (to === path && from.endsWith(".new"))
        await fs.writeFile(path, "concurrent");
      return link(from, to);
    },
    async () => {
      await assert.rejects(
        applyPatches(s, [{ ...file, content: "proposed" }]),
        { code: "PATCH_RECOVERY_REQUIRED" },
      );
    },
  );
  assert.equal(await get(path), "concurrent");
  const stage = (await fs.readdir(s.cwd)).find((name) =>
    name.startsWith(".patch-"),
  );
  assert.equal(await get(join(s.cwd, stage, "0.old")), "initial");
  assert.equal(await get(join(s.cwd, stage, "0.new")), "proposed");
  assert.equal(await get(join(a, "x")), "initial");
  await assert.rejects(inspect(s), { code: "OUT_OF_SCOPE" });
  await assert.rejects(patchInput(s), { code: "OUT_OF_SCOPE" });
});

test("text-only patches preserve existing execute permission and leave unchanged inodes alone", async (t) => {
  const { a, copy } = await fixture(t);
  await fs.writeFile(join(a, "demo.sh"), "echo sample\n", { mode: 0o700 });
  const s = await copy();
  const [file] = (await patchInput(s)).files;
  const path = join(s.cwd, file.path);
  const original = await fs.stat(path);
  assert.deepEqual((await applyPatches(s, [file])).applied, []);
  assert.equal((await fs.stat(path)).ino, original.ino);
  await applyPatches(s, [
    { ...file, content: "echo example\n" },
    add("app/other.sh", "echo example\n"),
  ]);
  assert.ok((await fs.stat(path)).mode & 0o100);
  assert.equal((await fs.stat(join(s.cwd, "app/other.sh"))).mode & 0o111, 0);
});
