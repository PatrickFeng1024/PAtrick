#!/usr/bin/env node
// Synthetic stdio peer. One process owns one conversation. No disk, real
// identity, history discovery or network. Keep the old ephemeral task peer
// for the quota probe and the pre-native workflow acceptance suite.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  agentResult,
  followup,
  order,
  preference,
  replies,
  respond,
} from "./live-learning.mjs";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const threadId = randomUUID();
const instruction = "本次对话中的报告先写结论，再写过程。";
const clients = new Set();
let initialized = false,
  native,
  turn,
  sequence = 0,
  inputs,
  outputs,
  pending;
function event(method, params) {
  send({ method, params: { threadId, turnId: turn.id, ...params } });
}
function finish(text) {
  const item = {
    type: "agentMessage",
    phase: "final_answer",
    id: randomUUID(),
    text,
  };
  const mid = Math.floor(text.length / 2);
  for (const delta of [text.slice(0, mid), text.slice(mid)])
    event("item/agentMessage/delta", { itemId: item.id, delta });
  event("item/completed", { item });
  // Same snapshot appears twice on the real wire.
  send({
    method: "turn/completed",
    params: { threadId, turn: { ...turn, status: "completed", items: [item] } },
  });
  turn = null;
}
function dispatch(p, reply) {
  assert.equal(p.threadId, threadId);
  assert.equal(p.model, "synthetic");
  assert.ok(turn == null);
  assert.equal(typeof p.clientUserMessageId, "string");
  assert.ok(p.clientUserMessageId && !clients.has(p.clientUserMessageId));
  clients.add(p.clientUserMessageId);
  assert.ok(!("additionalContext" in p || "outputSchema" in p));
  const text = p.input[0].text;
  if (!inputs) {
    if (text === preference) {
      inputs = [preference, ...replies.map(([, x]) => x)];
      outputs = [...replies.map(([q]) => q.replace(/。$/u, "？")), agentResult];
    } else {
      inputs = [followup, instruction];
      outputs = [order, agentResult];
    }
  }
  assert.ok(sequence < inputs.length);
  assert.deepEqual(p.input, [
    { type: "text", text: inputs[sequence], text_elements: [] },
  ]);
  turn = { id: "turn-" + ++sequence, status: "inProgress", items: [] };
  send({ method: "turn/started", params: { threadId, turn } });
  event("item/completed", {
    item: {
      type: "userMessage",
      id: randomUUID(),
      clientId: p.clientUserMessageId,
      content: p.input,
    },
  });
  reply({ turn });
  if (sequence === 1 && text === preference) {
    pending = randomUUID();
    send({
      method: "item/tool/requestUserInput",
      id: pending,
      params: {
        threadId,
        turnId: turn.id,
        itemId: randomUUID(),
        isBlocking: true,
        autoResolutionMs: null,
        questions: [
          {
            id: "sample",
            header: "校验合成样本",
            question: "样本编号是什么？",
            isSecret: false,
            isOther: true,
            options: null,
          },
        ],
      },
    });
  } else finish(outputs[sequence - 1]);
}

for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (!initialized)
    assert.ok(method === "initialize" || method === "initialized");
  switch (method) {
    case "initialize":
      assert.equal(params.clientInfo.name, "patrick");
      assert.equal(params.capabilities.experimentalApi, true);
      reply({
        codexHome: process.env.CODEX_HOME,
        userAgent: "patrick/0.180.0 (synthetic)",
      });
      break;
    case "initialized":
      initialized = true;
      break;
    case "account/read":
      reply({ userId: "synthetic", account: { type: "chatgpt" } });
      break;
    case "account/rateLimits/read":
      reply({
        rateLimits: { primary: { windowDurationMins: 300, usedPercent: 10 } },
      });
      break;
    case "model/list":
      reply({
        data: [
          { model: "synthetic", isDefault: true, inputModalities: ["text"] },
        ],
        nextCursor: null,
      });
      break;
    case "thread/start":
      assert.equal(native, undefined);
      native = params.ephemeral === false;
      if (native) {
        for (const key of [
          "baseInstructions",
          "developerInstructions",
          "outputSchema",
          "history",
        ])
          assert.ok(!(key in params));
        assert.equal(params.approvalPolicy, "on-request");
        assert.equal(params.approvalsReviewer, "user");
        assert.equal(params.sandbox, "read-only");
        assert.deepEqual(params.environments, []);
      } else assert.equal(params.ephemeral, true);
      reply({
        model: params.model,
        modelProvider: "openai",
        isolatedDynamicTools: !native,
        approvalPolicy: native ? "on-request" : "never",
        approvalsReviewer: "user",
        sandbox: { type: "readOnly", networkAccess: false },
        cwd: params.cwd,
        runtimeWorkspaceRoots: [],
        instructionSources: [],
        thread: {
          id: threadId,
          cwd: params.cwd,
          ephemeral: !native,
          environments: [],
          turns: [],
          status: { type: "idle" },
        },
      });
      break;
    case "turn/start": {
      if (native) {
        dispatch(params, reply);
        break;
      }
      const context = params.additionalContext?.patrick_checkpoint?.value;
      const output = respond(
        params.input[0].text,
        context && JSON.parse(context),
      );
      turn = { id: "sample-turn", status: "inProgress", items: [] };
      reply({ turn });
      finish(JSON.stringify(output));
      break;
    }
    case undefined:
      assert.ok(pending && id === pending);
      assert.deepEqual(result, {
        answers: { sample: { answers: ["  MAPLE-314  "] } },
      });
      pending = null;
      finish(outputs[0]);
      break;
    default:
      throw Error("Unexpected Codex request");
  }
}
