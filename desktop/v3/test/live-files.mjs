import {
  mkdtemp,
  chmod,
  readdir,
  realpath,
  readFile,
  writeFile,
  mkdir,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
const { runtime } = await import(
  pathToFileURL(join(process.cwd(), "runtime.mjs"))
);
assert.equal(process.env.PATRICK_LIVE, "1");
assert.ok(["Codex", "Antigravity"].includes(process.argv[2]));
async function clear(dir) {
  await chmod(dir, 0o700);
  for (const d of await readdir(dir, { withFileTypes: true }))
    if (d.isDirectory()) await clear(join(dir, d.name));
}
const parent = await realpath(await mkdtemp(join(tmpdir(), "p3-files-")));
const agent = process.argv[2],
  id = "two-docs";
const roots = ["alpha", "beta"].map((x) => join(parent, x));
const [a, b] = roots;
const file = (p) => join(p, "README.md");
for (const p of roots) {
  await mkdir(p);
  await writeFile(file(p), "Original\n");
}
const app = await runtime({
  dir: join(parent, "data"),
  pick: async () => roots,
  changed() {},
  notify() {},
});
const api = app.api;
try {
  await api.preferences({
    ...api.snapshot().settings,
    agents: [agent],
    policy: "仅一步，模型留空",
  });
  await api.probe();
  const project = await api.project({
    name: "double",
    roots: await api.pick(),
  });
  await api.draft({
    id,
    projectId: project.id,
    text: "虚构验收，仅一步。将 beta/README.md 的完整内容改为 MAPLE-314 加一个换行符。保持 alpha 下同名文件不动。仅编辑获准的工作副本，不运行命令。",
  });
  const d = { id, manual: agent },
    v = await api.preview(d);
  await api.submit({ ...d, digest: v.digest });
  let rev;
  for (let i = 0; i < 500; i++) {
    const w = api.snapshot().works[0];
    if (rev !== w.rev) {
      rev = w.rev;
      console.log(
        w.phase,
        w.status,
        w.warning,
        w.report?.files.map((f) => f.path),
      );
    }
    if (w.phase === "confirm") {
      await api.confirm({ id, rev, targets: [b] });
      continue;
    }
    if (w.phase === "accept") {
      const digest = w.report.digest;
      for (const p of roots)
        assert.equal(await readFile(file(p), "utf8"), "Original\n");
      assert.equal(w.report.files.length, 1);
      assert.equal(
        await readFile(join(w.copy.cwd, "beta", "README.md"), "utf8"),
        "MAPLE-314\n",
      );
      await api.accept({ id, rev, digest, decision: "approve" });
      const done = api.snapshot().works[0];
      assert.equal(done.status, "done");
      await api.deliver({ id, rev: done.rev, digest });
      assert.equal(await readFile(file(a), "utf8"), "Original\n");
      assert.equal(await readFile(file(b), "utf8"), "MAPLE-314\n");
      console.log(
        agent,
        "only beta changed after explicit acceptance and writeback",
      );
      break;
    }
    if (w.status !== "active" || i === 499) {
      console.log(w.messages.at(-1).text.slice(0, 500));
      throw Error("Execution failed");
    }
    await sleep(1000);
  }
} finally {
  await app.close();
  await clear(parent);
  await rm(parent, { recursive: true, force: true });
}
