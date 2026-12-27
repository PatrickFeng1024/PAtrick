#!/usr/bin/env node
// A read-only stdio peer copied into the fixture's bin directory.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const home = process.env.HOME;
assert.equal(process.env.USERPROFILE, home);
assert.equal(process.env.CODEX_HOME, join(home, ".codex"));
assert.equal(import.meta.dirname, join(home, "bin"));
assert.equal(process.cwd(), join(home, "app"));
assert.deepEqual(process.argv.slice(2, 5), [
  "app-server",
  "--listen",
  "stdio://",
]);
const log = (s) => appendFileSync(join(home, "calls"), s + "\n");
const page = (data, nextCursor = null) => ({ data, nextCursor });
let initialized = false;
function respond(method, p) {
  if (method === "initialize") {
    assert.equal(p.clientInfo.name, "patrick_history");
    return {};
  }
  assert.ok(initialized);
  const { email, threads } = JSON.parse(
    readFileSync(join(home, "codex.json"), "utf8"),
  );
  if (method === "account/read") {
    assert.equal(p.refreshToken, false);
    return { account: { type: "chatgpt", email } };
  }
  if (method === "thread/list") {
    assert.equal(p.currentAccountOnly, true);
    assert.equal(typeof p.archived, "boolean");
    const rows = threads.filter((t) => t.archived === p.archived);
    return page([
      { id: "child", source: "cli", parentThreadId: "parent" },
      { id: "generated", source: "appServer", originator: "patrick" },
      ...rows.map((t) => ({ id: t.id, source: "cli" })),
    ]);
  }
  const t = threads.find((t) => t.id === p.threadId);
  assert.ok(t, "unexpected thread");
  if (method === "thread/turns/list") {
    assert.equal(p.itemsView, "notLoaded");
    const completedAt = t.time / 1000;
    return {
      ...page([
        { id: "pending", status: "inProgress", completedAt },
        { id: "future", status: "completed", completedAt: 4102444800 },
        { id: "turn", status: "completed", completedAt },
      ]),
      itemsRevision: t.revision,
    };
  }
  assert.equal(method, "thread/items/list");
  assert.equal(p.turnId, "turn");
  assert.equal(p.deferImages, true);
  const messages = t.messages.map((text, i) => ({
    turnId: "turn",
    item: {
      type: "userMessage",
      id: "input-" + i,
      content: [{ type: "text", text }],
    },
  }));
  if (p.cursor === "more") return page(messages.slice(1));
  assert.equal(p.cursor, null);
  return page(
    [
      {
        turnId: "turn",
        item: {
          type: "agentMessage",
          id: "answer",
          text:
            t.largePage && p.limit > 20 ? "大".repeat(5600000) : t.assistant,
        },
      },
      messages[0],
    ],
    "more",
  );
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  log(method === "thread/list" ? method + "/" + params.archived : method);
  if (method === "initialized") {
    initialized = true;
    continue;
  }
  try {
    const result = respond(method, params);
    process.stdout.write(JSON.stringify({ id, result }) + "\n");
  } catch (e) {
    log("rejected " + e.message);
    process.stdout.write(
      JSON.stringify({
        id,
        error: { code: -32602, message: "Unsupported request" },
      }) + "\n",
    );
  }
}
