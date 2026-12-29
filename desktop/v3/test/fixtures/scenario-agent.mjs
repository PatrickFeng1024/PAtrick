// Bundled into a single executable by desktop-scenarios. The foreground
// sandbox can only read the entry point and its own private thread store.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export function scenarioAgent({
  language,
  retrieval,
  reportGoal,
  markdownGoal,
  reviewQuestion,
  stopGoal,
  lostGoal,
  deniedGoal,
}) {
  const home = process.env.CODEX_HOME;
  const pending = new Map();
  const send = (packet) => process.stdout.write(JSON.stringify(packet) + "\n");
  const event = (method, params) => send({ method, params });
  const ask = (method, params) => {
    const id = randomUUID();
    const ticket = Promise.withResolvers();
    pending.set(id, ticket);
    send({ id, method, params });
    return ticket.promise;
  };
  let thread, active;
  const save = () => {
    if (!thread.ephemeral) {
      assert.equal(process.cwd(), home);
      writeFileSync(join(home, "scenario.json"), JSON.stringify(thread), {
        mode: 0o600,
      });
    }
  };

  function open(p) {
    if (p.threadId) {
      thread = JSON.parse(readFileSync(join(home, "scenario.json"), "utf8"));
      assert.equal(thread.id, p.threadId);
      assert.equal(thread.cwd, p.cwd);
    } else {
      thread = {
        id: randomUUID(),
        ephemeral: p.ephemeral,
        cwd: p.cwd,
        roots: p.runtimeWorkspaceRoots ?? [],
        tools: p.dynamicTools.map((t) => t.name),
        turns: [],
        inputs: [],
        requests: [],
      };
    }
    thread.model = p.model;
    if (!thread.ephemeral) {
      assert.equal(p.approvalPolicy, "on-request");
      assert.equal(p.approvalsReviewer, "user");
      assert.equal(p.sandbox, "read-only");
      assert.deepEqual(p.runtimeWorkspaceRoots, thread.roots);
      if (thread.roots.length) {
        assert.equal(thread.roots.length, 2);
        assert.equal(thread.roots[0], p.cwd);
        assert.deepEqual(thread.roots.map((r) => r.split("/").at(-1)).sort(), [
          "out",
          "src",
        ]);
      }
      for (const key of [
        "baseInstructions",
        "developerInstructions",
        "outputSchema",
      ])
        assert.ok(!Object.hasOwn(p, key));
    }
    save();
    return {
      cwd: p.cwd,
      model: p.model,
      modelProvider: "openai",
      serviceTier: "default",
      isolatedDynamicTools: p.isolatedDynamicTools,
      approvalPolicy: p.approvalPolicy,
      approvalsReviewer: p.approvalsReviewer,
      sandbox: { type: "readOnly", networkAccess: false },
      runtimeWorkspaceRoots: thread.roots,
      instructionSources: [],
      thread: {
        id: thread.id,
        cwd: p.cwd,
        ephemeral: thread.ephemeral,
        path: null,
        status: { type: "idle" },
        environments: [],
        turns: thread.turns,
      },
    };
  }

  // Only ephemeral background tasks speak the structured review protocol.
  function review(text) {
    if (text.startsWith("只分析下面 JSON")) return [];
    const input = JSON.parse(text);
    if (input.operation === "prepare-public-query") return { query: "" };
    if (input.operation === "compare-alternatives") {
      assert.equal(input.sources.goal, retrieval.goal);
      return retrieval.review;
    }
    if (input.operation === "review-standards") {
      const { standards, event } = input;
      const paging = standards.find((x) => x.topic === "paging.size");
      if (paging && event.kind === "question" && event.text.includes("每页"))
        return {
          status: "answer",
          id: paging.id,
          answer: "25 行",
          evidence: "每页",
          reason: "每页沿用已确认的标准",
        };
      const rule = standards.find((x) => x.topic === "report.language");
      if (
        rule &&
        event.kind === "result" &&
        event.text === language.draft.result
      )
        return {
          status: "revise",
          id: rule.id,
          answer: rule.choose,
          evidence: "报告语言：英文",
          reason: "报告语言与项目标准不符",
        };
      return {
        status: "none",
        id: "none",
        answer: "",
        evidence: "",
        reason: "",
      };
    }
    throw Error("Unexpected background task");
  }
  function complete(status = "completed") {
    const turn = { id: active.turnId, status, items: [] };
    thread.turns.push(turn);
    save();
    event("turn/completed", { ...active, turn });
    active = undefined;
  }
  async function tool(name, args) {
    const requestedPath = args.path;
    if (thread.roots.length) {
      const [folder, ...names] = args.path.split("/");
      const root = thread.roots.find((r) => r.endsWith("/" + folder));
      assert.ok(root);
      args = { ...args, root, path: names.join("/") };
    }
    const callId = randomUUID();
    const item = {
      id: callId,
      type: "dynamicToolCall",
      tool: name,
      arguments: args,
    };
    event("item/started", {
      ...active,
      item: { ...item, status: "inProgress" },
    });
    const r = await ask("item/tool/call", {
      ...active,
      callId,
      tool: name,
      arguments: args,
    });
    event("item/completed", {
      ...active,
      item: {
        ...item,
        success: r.success,
        status: r.success ? "completed" : "failed",
      },
    });
    thread.requests.push({
      tool: name,
      path: requestedPath,
      success: r.success,
    });
    return r;
  }
  async function write(path, text) {
    assert.ok(thread.tools.includes("write_text"));
    assert.equal((await tool("write_text", { path, text })).success, true);
  }
  function pageExample(text) {
    return (
      "# 分页结果\n\n每页 **" +
      text +
      "**\n\n| 位置 | 数量 |\n|---|---|\n| 列表 | 25 |\n\n~~~js\nconst size = 25;\n~~~\n\n![外部](https://example.invalid/no.png)"
    );
  }
  async function respond(text) {
    const [goal] = thread.inputs;
    const first = thread.inputs.length === 1;
    if (first && (goal === stopGoal || goal === lostGoal)) {
      event("item/agentMessage/delta", {
        ...active,
        itemId: randomUUID(),
        delta: "正在整理对话示例",
      });
      return; // Hold until the real interrupt, never a timing guess.
    }
    if (goal === deniedGoal) {
      assert.ok(!thread.tools.includes("write_text"));
      const blocked = await tool("write_text", {
        path: "src/spec.txt",
        text: "UNAUTHORIZED OVERWRITE",
      });
      assert.equal(blocked.success, false);
      const answer = await ask("item/fileChange/requestApproval", {
        ...active,
        itemId: randomUUID(),
        reason: "修改只读目录",
      });
      assert.equal(answer.decision, "decline");
      return "越权写入已拒绝，原文件未改动。";
    }
    if (goal === reportGoal) {
      if (first) return language.question.question;
      if (thread.inputs.length === 2) {
        assert.equal(text, language.answer);
        const r = await ask("item/tool/requestUserInput", {
          ...active,
          itemId: randomUUID(),
          questions: [
            {
              id: "note",
              header: "验收备注",
              question: "请补充验收备注原文（测试缩进与换行直发）",
              isOther: true,
              isSecret: false,
              options: [],
            },
          ],
        });
        [thread.note] = r.answers.note.answers;
        assert.ok(thread.note);
      }
      const source = await tool("read_text", { path: "src/spec.txt" });
      assert.ok(source.success);
      const body = [
        "# 验收交付报告",
        source.contentItems[0].text.trim(),
        thread.note,
        ...thread.inputs.slice(2),
      ].join("\n");
      await write("out/result.md", body);
      return (
        "已收到答复原文<<" +
        thread.note +
        ">>\n已在隔离副本生成 out/result.md\n" +
        thread.inputs.slice(2).join("\n")
      );
    }
    if (goal.startsWith("独立留出"))
      return first ? language.question.question : "已按所选语言整理。";
    if (goal === language.goal) {
      if (first) return language.draft.result;
      assert.ok(text === language.answer || text.endsWith("\nzh"));
      return language.final.result;
    }
    if (goal === retrieval.goal)
      return first ? reviewQuestion : "已收到选定要求<<" + text + ">>";
    if (goal === markdownGoal) return pageExample("25 行");
    if (goal.startsWith("合成分页")) {
      if (first)
        return goal.startsWith("合成分页列表")
          ? "分页列表每页使用多少行？"
          : "每页展示多少行？";
      if (thread.tools.includes("write_text"))
        await write("out/page-size.md", text);
      return pageExample(text);
    }
    return "已收到原文<<" + text + ">>";
  }

  async function handle({ id, method, params: p, result, error }) {
    if (!method) {
      const ticket = pending.get(id);
      assert.ok(ticket && !error);
      pending.delete(id);
      ticket.resolve(result);
      return;
    }
    const reply = (result) => send({ id, result });
    switch (method) {
      case "initialize":
        return reply({
          codexHome: home,
          userAgent: "patrick/0.180.0 (darwin; synthetic-qa)",
        });
      case "initialized":
        return;
      case "account/read":
        return reply({
          userId: "qa-synthetic-user",
          account: { type: "chatgpt", workspaceName: "SyntheticQA" },
          workspaceRouting: { chatgptAccountId: "ws-synthetic-qa" },
        });
      case "model/list":
        return reply({
          data: ["gpt-synthetic-code", "gpt-synthetic-fast"].map(
            (model, i) => ({
              model,
              isDefault: i === 0,
              hidden: false,
              inputModalities: ["text"],
            }),
          ),
          nextCursor: null,
        });
      case "account/rateLimits/read":
        return reply({
          accountId: "ws-synthetic-qa",
          ordinaryUsageAllowed: true,
          rateLimits: {
            limitId: "codex",
            primary: { windowDurationMins: 300, usedPercent: 25 },
            secondary: { windowDurationMins: 10080, usedPercent: 10 },
          },
        });
      case "thread/list":
        return reply({ data: [], nextCursor: null });
      case "thread/start":
      case "thread/resume":
        return reply(open(p));
      case "turn/interrupt":
        if (!active || active.turnId !== p.turnId || thread.id !== p.threadId)
          return send({ id, error: { code: -32602, message: "Wrong turn" } });
        reply({});
        if (thread.inputs[0] === lostGoal) {
          // Lost after acknowledgment, without turn/completed.
          process.stdin.destroy();
          return;
        }
        return complete("interrupted");
      case "turn/start":
        break;
      default:
        return send({ id, error: { code: -32601, message: "Unknown method" } });
    }
    assert.ok(!active);
    assert.equal(p.threadId, thread.id);
    assert.equal(p.model, thread.model);
    const text = p.input[0].text;
    active = { threadId: thread.id, turnId: randomUUID() };
    if (!thread.ephemeral) {
      assert.ok(p.clientUserMessageId);
      assert.deepEqual(p.input, [{ type: "text", text, text_elements: [] }]);
      assert.ok(
        !Object.hasOwn(p, "additionalContext") &&
          !Object.hasOwn(p, "outputSchema"),
      );
      assert.equal(p.approvalPolicy, "on-request");
      assert.deepEqual(p.sandboxPolicy, {
        type: "readOnly",
        networkAccess: false,
      });
      thread.inputs.push(text);
      save();
      event("item/completed", {
        ...active,
        item: {
          type: "userMessage",
          id: randomUUID(),
          clientId: p.clientUserMessageId,
          content: p.input,
        },
      });
    }
    reply({ turn: { id: active.turnId, status: "inProgress", items: [] } });
    event("thread/tokenUsage/updated", {
      ...active,
      tokenUsage: {
        last: { totalTokens: 640 },
        total: { totalTokens: 6000 },
        modelContextWindow: 2000,
      },
    });
    const output = thread.ephemeral
      ? JSON.stringify(review(text))
      : await respond(text);
    if (output == null) return;
    const item = {
      type: "agentMessage",
      id: randomUUID(),
      phase: "final_answer",
      text: output,
    };
    if (!thread.ephemeral)
      event("item/agentMessage/delta", {
        ...active,
        itemId: item.id,
        delta: output,
      });
    event("item/completed", { ...active, item });
    complete();
  }

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (line.trim())
      handle(JSON.parse(line)).catch(() => {
        // A protocol mismatch must fail the scenario; never invent success.
        process.exitCode = 1;
        process.stdin.destroy();
      });
  });
}
