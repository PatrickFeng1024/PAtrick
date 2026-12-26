import { realpathSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const { runtime } = await import(
  pathToFileURL(join(process.cwd(), "runtime.mjs"))
);
const id = "reply",
  agent = process.argv[2];
assert.equal(process.env.PATRICK_LIVE, "1");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "pat-reply-")));
const app = await runtime({ dir, changed() {}, notify() {} });
const { api } = app;
try {
  await api.preferences({
    ...api.snapshot().settings,
    agents: [agent],
    policy: "只规划一个步骤，不用工具。",
  });
  await api.probe();
  await api.draft({
    id,
    text: "虚构验收。写一句用我的代号开头的问候语。必须先用 needs_input 询问我代号是什么，不可推断。收到我的代号后再完成问候。",
  });
  const d = { id, manual: agent },
    v = await api.preview(d);
  await api.submit({ ...d, digest: v.digest });
  let rev,
    success = false;
  for (let i = 0; i < 560; i++) {
    const w = api.snapshot().works[0];
    if (w.rev !== rev) {
      rev = w.rev;
      console.log(w.phase, w.status, w.warning);
    }
    if (w.phase === "confirm") {
      await api.confirm({ id, rev });
      continue;
    }
    if (w.phase === "reply") {
      assert.equal(w.decisions?.length ?? 0, 0);
      await api.reply({
        id,
        generation: w.generation,
        questionId: w.question.id,
        revision: w.question.revision,
        text: "  MAPLE-314  ",
      });
      continue;
    }
    if (w.phase === "accept") {
      assert.equal(w.decisions[0].answer, "  MAPLE-314  ");
      assert.ok(w.results[0].text.includes("MAPLE-314"));
      console.log(agent, "raw answer and fresh continuation OK");
      success = true;
      break;
    }
    if (w.status !== "active") {
      console.log(w.messages.at(-1).text.slice(0, 300));
      break;
    }
    await sleep(1000);
  }
  assert.ok(success);
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
