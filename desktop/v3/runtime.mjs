import { installBudget, scanBudget } from "./budget.mjs";
import { openJournal } from "./journal.mjs";
import { installProjects } from "./projects.mjs";
import { installRouting } from "./routing.mjs";
import * as Codex from "./codex.mjs";
import * as Antigravity from "./agy.mjs";
import { installChat } from "./native-chat.mjs";
import { installWorkflow } from "./workflow.mjs";
import { installDelivery } from "./review.mjs";
import { prepareCognitiveUpgrade } from "./cognitive-upgrade.mjs";
import { installCognitiveStore } from "./cognitive-store.mjs";
import { installHistoryFollow } from "./history-follow.mjs";
import { installTranscriptScanner } from "./transcript-scanner.mjs";
import { installLearningProviders } from "./learning-providers.mjs";
import { installLearning } from "./learning.mjs";
import { installStandards } from "./standard-bridge.mjs";
import { installTwin } from "./twin.mjs";
import { installFeishu } from "./feishu.mjs";
export async function runtime(env) {
  let initialScan;
  const db = await openJournal(env.dir, (titles) => {
    const preview = env.onPreview?.(titles);
    initialScan = scanBudget(env.dir);
    return preview;
  });
  const api = {};
  const views = [],
    dispose = [];
  const ctx = {
    ...env,
    legacyCompatibility: true,
    providers: env.providers || { Codex, Antigravity },
    db,
    api,
    views,
    dispose,
    async save(...args) {
      const v = await db.save(...args);
      env.changed();
      return v;
    },
  };
  // Apply new defaults per missing field, including pre-Preview 3 journals.
  // Never rewrite stored preferences or the revision of an in-flight work.
  const settings = () => ({
    rev: 0,
    language: "zh",
    policy: "",
    memory: 2048,
    capacity: 1024,
    onlineResearch: true,
    judgmentMode: "auto",
    agents: [],
    ...db.get("settings"),
  });
  ctx.settings = settings;
  api.snapshot = ({ compact = false } = {}) =>
    Object.assign(
      {
        seq: db.seq,
        error: db.error,
        caps: env.caps,
        dir: env.dir,
        settings: settings(),
      },
      ...views.map((f) => f({ compact })),
    );
  if (db.error) {
    // No recovery writes, provider probes, external delivery or background
    // services. Expose only verified local work and project views.
    installProjects(ctx);
    return {
      readOnly: true,
      api: {
        snapshot: () => ({
          quota: {},
          jobs: [],
          items: [],
          mobile: {
            issue: "资料库只读，飞书已停用。",
            link: "offline",
            secure: false,
            configured: false,
          },
          ...api.snapshot(),
        }),
      },
      async close() {
        await initialScan;
        await db.close();
      },
    };
  }
  const budget = installBudget(ctx, initialScan);
  const upgrade = prepareCognitiveUpgrade(ctx);
  api.measure = async () => {
    await budget.refresh();
    return budget.status();
  };
  installProjects(ctx);
  installRouting(ctx);
  installDelivery(ctx);
  await installWorkflow(ctx);
  ctx.reason = async ({ agent, prompt, signal }) => {
    const provider = ctx.providers[agent];
    if (!provider || ctx.busy()) throw Error("等待空闲");
    const status = await provider.probe();
    if (!status.available || status.blocked || ctx.busy())
      throw Error("该端不可用");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const cwd = await mkdtemp(ctx.dir + "/study-");
    try {
      return (
        await provider.run({
          cwd,
          agent,
          model: status.model,
          write: false,
          signal,
          prompt,
        })
      ).text;
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
  const store = await installCognitiveStore(ctx);
  dispose.splice(dispose.indexOf(store.close), 1);
  const bindHistory = installLearningProviders(ctx);
  await installLearning(ctx);
  await installTranscriptScanner(ctx);
  bindHistory();
  await ctx.episodeLearning.connectScanner();
  await installHistoryFollow(ctx);
  await installTwin(ctx);
  await upgrade.run();
  views.push(() => ({ upgrade: upgrade.status() }));
  installStandards(ctx);
  await installChat(ctx);
  await installFeishu(ctx);
  dispose.push(store.close);
  api.preferences = async (data) => {
    const old = settings();
    const {
      onlineResearch = old.onlineResearch,
      judgmentMode = old.judgmentMode,
    } = data;
    if (
      !["suggest", "blind", "auto"].includes(judgmentMode) ||
      typeof onlineResearch !== "boolean" ||
      typeof data.policy !== "string" ||
      data.policy.length > 4096 ||
      !["en", "zh"].includes(data.language) ||
      !Array.isArray(data.agents) ||
      data.agents.some((a) => !["Codex", "Antigravity"].includes(a)) ||
      !(
        data.memory >= 128 &&
        data.memory <= 65536 &&
        data.capacity >= 10 &&
        data.capacity <= 102400
      )
    )
      throw Error("检查设置范围");
    const saved = await ctx.save(
      "settings",
      {
        ...old,
        language: data.language,
        policy: data.policy,
        onlineResearch,
        judgmentMode,
        memory: data.memory,
        capacity: data.capacity,
        agents: data.agents,
        onboarded: true,
      },
      data.rev,
    );
    ctx.abortDisabled(saved.agents);
    for (const controller of ctx.active.values()) {
      if (controller.reviewer || controller.searching) controller.abort();
    }
    return saved;
  };
  return {
    api,
    suspendLearning: (reason) => ctx.episodeLearning.suspend(reason),
    async close() {
      for (const fn of dispose) await fn();
      await db.close();
    },
  };
}
