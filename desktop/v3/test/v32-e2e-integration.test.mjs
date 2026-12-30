import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { runtime } from "../runtime.mjs";

for (const agent of ["Codex", "Antigravity"])
  test(
    agent +
      " · frozen selection to isolated extraction, Markdown, restart, and withdrawal",
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "v32-pipeline-"));
      const messages = [],
        sessions = [];
      let reads = 0;
      const at = Date.now() - 60000;
      const source = agent === "Codex" ? "Antigravity" : "Codex";
      const input = "以后所有项目的内部文档必须使用简体中文。";
      const adapter = {
        list: async () => ({
          sessions: [
            {
              id: "fixture",
              accountRef: "a",
              sourceRev: "v",
              at,
              archived: true,
              end: 1,
            },
          ],
          stamp: "s",
        }),
        readRange: async () => {
          reads++;
          return {
            rows: [
              {
                actor: "user",
                origin: "owner",
                text: input,
                itemId: "e",
                index: 0,
                at,
              },
            ],
          };
        },
      };
      const peer = {
        probe: async () => ({
          available: true,
          account: "account",
          models: ["demo"],
          learningModels: [{ model: "demo", efforts: ["low", "medium"] }],
        }),
        async run({
          accountRef,
          model,
          signal,
          openInput,
          write,
          effort,
          prompt,
        }) {
          assert.equal(write, false);
          assert.equal(prompt, undefined);
          signal.throwIfAborted();
          const session = randomUUID();
          sessions.push(session);
          const text = await openInput({
            agent,
            sessionId: session,
            model,
            accountRef,
            effort,
            isolated: true,
          });
          const data = JSON.parse(text.split("\n").at(-1));
          messages.push(data);
          const result = data.events
            ? {
                coverage: data.events.map((x) => x.ref),
                unreadableRefs: [],
                candidates: [
                  {
                    kind: "standard",
                    first: Object.keys(data.events[0].units)[0],
                    last: Object.keys(data.events[0].units).at(-1),
                    answerRef: data.events[0].ref,
                    stance: "affirm",
                    scope: "global",
                    duration: "long",
                    action: "简体中文",
                  },
                ],
              }
            : {
                targetId: data.targetId,
                baseVersion: data.baseVersion,
                page: data.page,
                operation: "support",
                support: ["c", ...data.old.map((r) => r.ref)],
                oppose: [],
                unrelated: [],
                agrees: true,
                complete: true,
                relation: "independent",
                horizon: "ongoing",
                basis: "other",
              };
          return { session, model, text: JSON.stringify(result) };
        },
      };
      let app;
      async function boot() {
        await app?.close();
        app = await runtime({
          dir,
          historyAdapters: { [source]: adapter },
          providers: { [agent]: peer },
          changed() {},
        });
        return app.api;
      }
      t.after(async () => {
        await app?.close();
        await rm(dir, { recursive: true, force: true });
      });
      const api = await boot();
      const [{ plan }] = await api.learningProviders();
      const range = await api.historyRange({
        action: "preview",
        sources: [source],
        processorPlan: plan,
      });
      const request = {
        action: "confirm",
        snapshotId: range.snapshotId,
        rangeKind: "all",
        selectionDigest: range.ranges[0].selectionDigest,
        processorPlan: plan,
      };
      assert.equal(reads, 0);
      await assert.rejects(api.historyRange(request));
      assert.equal(reads, 0);
      const { batchId } = await api.historyRange({
        ...request,
        allowOnline: true,
      });
      const deadline = Date.now() + 12000;
      let state;
      do {
        await wait(25);
        state = api.snapshot();
      } while (
        !["done", "partial"].includes(state.learningBatches[0]?.state) &&
        Date.now() < deadline
      );
      assert.equal(
        state.learningBatches[0]?.processed,
        1,
        JSON.stringify(state.learningBatches),
      );
      assert.equal(new Set(sessions).size, 2);
      assert.equal(messages.length, 2);
      assert.equal(state.items.length, 1);
      const item = await api.item({ action: "read", id: state.items[0].id });
      assert.match(item.text, /简体中文/);
      assert.match(item.path, /^workspace\/cognitive\//);
      const show = {
        action: "evidence",
        id: item.id,
        rev: item.rev,
        digest: item.diskDigest,
      };
      assert.equal((await api.item(show))[0].quote, input);
      await assert.rejects(api.item({ ...show, rev: item.rev + 1 }));
      const after = await boot();
      assert.equal(after.snapshot().items.length, 1);
      assert.equal(
        (await after.learningTask({ action: "impact", batchId })).affected,
        1,
      );
      await after.historyRange({ action: "revoke", batchId, confirm: true });
      assert.equal(after.snapshot().items.length, 0);
      await assert.rejects(after.item(show));
      await boot();
      assert.equal(app.api.snapshot().items.length, 0);
      assert.equal(messages.length, 2);
    },
  );
