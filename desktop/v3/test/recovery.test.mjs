import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openJournal } from "../journal.mjs";
import { runtime } from "../runtime.mjs";

// Kill only the disposable writer thread. Hooks exist solely in a test Worker.
const injected = String.raw`
const {workerData:dir,parentPort}=require("node:worker_threads")
const fs=require("node:fs")
const {DatabaseSync}=require("node:sqlite")
const stage=process.env.PATRICK_TEST_STAGE
const original=fs.writeFileSync
fs.writeFileSync=function(...args){
 if(stage==="full")throw Object.assign(Error("ENOSPC"),{code:"ENOSPC"})
 const v=original.apply(this,args)
 if(stage==="blob")process.exit(81)
 return v
}
require("node:module").syncBuiltinESMExports()
const exec=DatabaseSync.prototype.exec
DatabaseSync.prototype.exec=function(sql){
 if(sql==="COMMIT"&&stage==="transaction")process.exit(82)
 const v=exec.call(this,sql)
 if(sql==="COMMIT"&&stage==="ack")process.exit(83)
 return v
}
import(process.env.PATRICK_TEST_ENTRY).then(()=>parentPort.postMessage("ready"))
`;
for (const stage of ["blob", "transaction", "ack", "full"])
  test("recover after writer interruption at " + stage, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pat-write-test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let db = await openJournal(dir);
    await db.save("work:x", { id: "x", goal: "synthetic", status: "draft" });
    await db.close();
    const writer = new Worker(injected, {
      eval: true,
      workerData: dir,
      env: {
        PATRICK_TEST_STAGE: stage,
        PATRICK_TEST_ENTRY: new URL("../writer.mjs", import.meta.url).href,
      },
    });
    const [ready] = await once(writer, "message");
    assert.equal(ready, "ready");
    const stopped = once(writer, stage === "full" ? "message" : "exit");
    writer.postMessage({
      id: "one",
      type: "put",
      data: {
        key: "work:x",
        value: { id: "x", status: "active", phase: "running", generation: 2 },
        expected: 1,
        op: "delivery",
        kind: "save",
      },
    });
    const [result] = await stopped;
    if (stage === "full") {
      assert.match(result.error, /ENOSPC/);
      await writer.terminate();
    } else assert.equal(result, { blob: 81, transaction: 82, ack: 83 }[stage]);
    let launches = 0;
    const app = await runtime({
      dir,
      changed() {},
      providers: {
        Codex: {
          run: async () => {
            launches++;
          },
        },
      },
    });
    try {
      const { works, error } = app.api.snapshot();
      assert.equal(error, "");
      assert.equal(works.length, 1);
      assert.equal(works[0].status, stage === "ack" ? "paused" : "draft");
      if (stage === "ack") {
        assert.equal(works[0].uncertain, true);
        await assert.rejects(
          app.api.control({ id: "x", action: "resume" }),
          /未知/,
        );
      } else assert.equal(readdirSync(join(dir, "objects")).length, 1);
      assert.equal(launches, 0);
    } finally {
      await app.close();
    }
  });
