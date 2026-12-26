#!/usr/bin/env node
// Ephemeral Codex stdio peer. No auth files, history, tool calls or network.
import { createInterface } from "node:readline";
import { respond } from "./live-learning.mjs";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  switch (method) {
    case "initialize":
      reply({
        codexHome: process.env.CODEX_HOME,
        userAgent: "patrick/0.180.0 (synthetic)",
      });
      break;
    case "initialized":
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
        data: [{ model: "synthetic", isDefault: true }],
        nextCursor: null,
      });
      break;
    case "thread/start":
      reply({
        model: params.model,
        modelProvider: "openai",
        isolatedDynamicTools: true,
        approvalPolicy: "never",
        sandbox: { type: "readOnly", networkAccess: false },
        cwd: params.cwd,
        runtimeWorkspaceRoots: [],
        instructionSources: [],
        thread: {
          id: "sample",
          cwd: params.cwd,
          ephemeral: true,
          environments: [],
        },
      });
      break;
    case "turn/start": {
      const context = params.additionalContext?.patrick_checkpoint?.value;
      const output = respond(
        params.input[0].text,
        context && JSON.parse(context),
      );
      reply({ turn: { id: "sample-turn", status: "inProgress" } });
      send({
        method: "turn/completed",
        params: {
          threadId: params.threadId,
          turn: {
            id: "sample-turn",
            status: "completed",
            items: [
              {
                id: "sample-message",
                type: "agentMessage",
                phase: "final_answer",
                text: JSON.stringify(output),
              },
            ],
          },
        },
      });
      break;
    }
    default:
      throw Error("Unexpected method " + method);
  }
}
