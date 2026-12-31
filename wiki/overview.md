---
title: "PAtrick 架构全景与阅读指南"
category: overview
updated: 2026-12-31
sources:
  - docs/requirements/PAtrick产品设计-V3.4.md
  - docs/plans/PAtrick技术设计-V3.4.md
  - desktop/v3/v34-clean-slate.mjs
  - desktop/v3/learning-window.mjs
  - desktop/v3/auto-reply-gate.mjs
  - desktop/v3/V34Panel.jsx
  - docs/plans/PAtrick-V3.3/3.3.14-条件对照与长会话.md
  - docs/plans/PAtrick-V3.3/3.3.14-拒绝保护与原文核对.md
  - desktop/v3/learning-consent.mjs
  - docs/requirements/PAtrick-V3.3/历史学习场景与验收.md
  - docs/plans/PAtrick-V3.3/历史学习实施细节.md
  - desktop/v3/learning-deadline.mjs
  - desktop/v3/learning-pipeline.mjs
  - docs/plans/PAtrick-V3.3/历史学习验收.md
  - desktop/v3/learning-metrics.mjs
  - desktop/v3/chat-flow.mjs
  - desktop/v3/question-router.mjs
  - desktop/v3/learning-contract.mjs
  - desktop/v3/learning-privacy.mjs
  - desktop/v3/episode-consolidator.mjs
  - desktop/v3/judgment.mjs
  - desktop/v3/learning-units.mjs
  - desktop/v3/learning-comparison.mjs
  - desktop/v3/learning-association.mjs
  - docs/requirements/PAtrick产品设计-V3.3.md
  - docs/plans/PAtrick技术设计-V3.3.md
  - docs/plans/PAtrick-V3.2/实施与验收.md
  - docs/requirements/PAtrick产品设计-V3.2.md
  - docs/requirements/PAtrick-V3.2/README.md
  - docs/plans/PAtrick技术设计-V3.2.md
  - docs/plans/PAtrick-V3.1/自动学习技术设计.md
  - docs/plans/PAtrick-V3.0/Preview10-架构复核与实施.md
  - docs/plans/PAtrick-V3.0/preview10-bench.mjs
  - docs/plans/PAtrick-V3.0/preview10-results.json
  - docs/requirements/PAtrick-V3.0/产品独立复核-Preview10.md
  - docs/requirements/PAtrick-V3.0/流光P/README.md
  - docs/requirements/PAtrick-V3.0/流光P/交互动效.html
  - docs/requirements/PAtrick-V3.0/对话工作台/README.md
  - docs/plans/PAtrick-V3.0/对话工作台.md
  - docs/requirements/PAtrick-V3.0/分身学习/README.md
  - docs/requirements/PAtrick-V3.0/自动学习/README.md
  - docs/requirements/PAtrick-V3.0/自动学习/产品复核.md
  - docs/plans/PAtrick-V3.0/会话学习调研与评审.md
  - docs/plans/PAtrick-V3.0/learning-bench.mjs
  - docs/plans/PAtrick-V3.0/learning-runs.json
  - docs/plans/PAtrick-V3.0/项目版技术评审.md
  - docs/plans/PAtrick-V3.0/sidebar-bench.mjs
  - docs/plans/PAtrick-V3.0/sidebar-runs.json
  - docs/plans/PAtrick-V3.0/startup-probe.mjs
  - docs/plans/PAtrick-V3.0/storage-probe.py
  - docs/requirements/PAtrick-V3.0/设计评审.md
  - docs/requirements/PAtrick-V3.0/交互原型.html
  - docs/plans/PAtrick技术设计-V3.0.md
  - docs/plans/PAtrick-V3.0/技术调研与评审.md
  - docs/plans/PAtrick-V3.0/离线实验.md
  - docs/requirements/PAtrick-V3.0/学习范围评审.md
  - docs/requirements/PAtrick产品设计-V3.0.md
  - docs/requirements/PAtrick采集建议与批量决策-产品设计.md
  - docs/plans/PAtrick采集建议与批量决策-技术设计.md
  - docs/requirements/PAtrick设置简化与委托恢复-产品设计.md
  - docs/plans/PAtrick设置简化与委托恢复-技术设计.md
  - docs/requirements/PAtrick业务页与空状态-产品设计.md
  - docs/plans/PAtrick业务页与空状态-技术设计.md
  - docs/requirements/PAtrick设置与GitHub采集-产品设计.md
  - docs/plans/PAtrick设置与GitHub采集-技术设计.md
  - docs/requirements/PAtrick工作台与首次体验-产品设计.md
  - docs/plans/PAtrick工作台与首次体验-技术设计.md
  - docs/requirements/PAtrick三路输入与交付-产品设计.md
  - docs/plans/PAtrick三路输入与交付-技术设计.md
  - apps/service/src/server.ts
  - apps/service/src/factory.ts
  - apps/service/src/local-runtime.ts
  - apps/service/src/local-execution.ts
  - apps/service/src/routes/command-receipts.ts
  - packages/integrations/sources/registry.ts
  - scripts/build-standalone.mjs
  - docs/plans/PAtrick轻量化架构演进-技术设计.md
  - docs/plans/PAtrick一键安装与Web引导配置-技术设计.md
  - docs/plans/PAtrick无虚拟机与安装阶段依赖管理-技术设计.md
  - docs/requirements/PAtrick零门槛安装与自愈体验优化-产品设计.md
  - docs/plans/PAtrick零门槛安装与自愈体验优化-技术设计.md
  - docs/plans/PAtrick-设置端到端验收与修复.md
  - docs/plans/PAtrick-AI连接与Markdown目录设置-技术设计.md
  - docs/requirements/PAtrick架构精简与性能预算-产品设计.md
  - docs/plans/PAtrick架构精简与性能预算-技术设计.md
tags: [overview, architecture, v2-lite, onboarding]
---

# PAtrick 架构全景与阅读指南

**V3.4 已落地（T31–T40）**　[V3.4 产品设计](../docs/requirements/PAtrick产品设计-V3.4.md)与[精简后技术设计](../docs/plans/PAtrick技术设计-V3.4.md)已在 `desktop/v3` 完成实施：独立同级目录 `<appData>/PAtrick-v3.4`（复用现有 `events.db` `DELETE` 独占引擎，0 新建数据库文件、18 → 5 张 `STRICT` 表降幅 72.2%）、3 个内聚零 Electron 模块（`v34-clean-slate.mjs`、`learning-window.mjs`、`auto-reply-gate.mjs` 6 步线性网关）与 `V34Panel.jsx` 界面、自适应 400K 窗口（Codex 240K / AGY `175,000 B` + 头中尾三哨兵）、双生效模式（Mode A/B）与 8 项可控权限门控（`ENABLE_HIGH_RISK_AUTO_REPLY = false` 保持代码锁定）；已退役 `learning-statements.mjs` 及对应 30 个旧版词法否决测试，保留全部回归测试并通过 T39 20 项对抗用例、T40 4 项准入门禁与桌面 E2E。

**3.3.3**　学习时核对限制条件约束的具体要求。工作时优先遵从本人当次要求，未核实的适用条件只作参考。

**3.3.2**　智能体选出连续原话，本机核实前提、例外和项目归属。学习页区分语义分歧、待关联及实际生效。原文只读查阅不触发新分析。

**3.3.1**　从项目对话中区分现状、明确规则、单次选择和普通指令。目录未登记时保留原始依据，建项后仅在本机补关联。验收同时考察误建、漏学和跨项目误用。

[V3.3 产品设计](../docs/requirements/PAtrick产品设计-V3.3.md)和[技术设计](../docs/plans/PAtrick技术设计-V3.3.md)聚焦从原话到应用的全过程。先核实来源、时效与项目，再用单次代号提取和复核。明确要求与多次选择分开判断。验证入口见[桌面模块](modules/desktop-v3.md)。

[V3.2 产品设计](../docs/requirements/PAtrick产品设计-V3.2.md)与[原型路径](../docs/requirements/PAtrick-V3.2/README.md)展示首次学习、对话内决定和本地分身。首次可选最近 50、100 或全部会话，分开约定来源、在线处理方与后续引用。图标和名称一起标明实际执行者。

[V3.2 技术设计与实施计划](../docs/plans/PAtrick技术设计-V3.2.md)把原生对话与个人判断连起来。T1–T8 代码、Mac 打包测试和未验范围见[实施与验收记录](../docs/plans/PAtrick-V3.2/实施与验收.md)。桌面端参考 Orca 的输入控件，直接连接 Codex 和 Antigravity。后台从授权的历史与新工作恢复一次选择的前因后果，核实本人意图、例外和交付证据，再更新本地 Markdown。[学习架构与分工](../docs/plans/PAtrick技术设计-V3.2.md#learning-flow)将统计、授权、复原、提取、核对、写入和应用分为七步，另列三张时序图、八项任务和整体验收。

V3.1 的[自动学习技术设计](../docs/plans/PAtrick-V3.1/自动学习技术设计.md)将本机决策取证、增量归纳与受限回查接入同一条学习流程。进度见[桌面模块](modules/desktop-v3.md)。

[Preview 10 产品复核](../docs/requirements/PAtrick-V3.0/产品独立复核-Preview10.md)区分本机记录、对端接收、本轮结束和整项验收。原话、授权与学习分别核对。

[Preview 10 架构复核](../docs/plans/PAtrick-V3.0/Preview10-架构复核与实施.md)以 Preview 9 为基线，分开前台会话与后台结构化任务，补充取消屏障、未知结果处置、会话上限与测量边界。

**V3.0 图标设计目标**　[流光 P](../docs/requirements/PAtrick-V3.0/流光P/README.md)统一首次启动、侧栏、应用及安装包的图形。左上角只反映当前工作，右上角保留学习入口。动效只读取现有工作视图，不触发业务操作。见[技术规格 §7.1 与 A01a](../docs/plans/PAtrick技术设计-V3.0.md)。本次交付为设计与原型，应用和系统图标待工程接入。

**12 月 27 日产品增补**　[自动学习与设置](../docs/requirements/PAtrick-V3.0/自动学习/README.md)补充五个设置标签、勾选与授权分离、按会话补读及无需逐条确认的本地记忆和标准。[产品复核](../docs/requirements/PAtrick-V3.0/自动学习/产品复核.md)区分 Preview 9 已知现象、未复现项与实包验收目标，包含双端版本只读检查和合成反例。该调整仍为产品规格。

**自主学习设计目标**　[分身学习](../docs/requirements/PAtrick-V3.0/分身学习/README.md)以完整选择和经历为单位。分身自行决定查阅哪些经历及反例，程序限制身份、范围、预算和提交。见[技术规格第 3.6 节](../docs/plans/PAtrick技术设计-V3.0.md)。

**V3.0 设计目标（待实现）**　PAtrick 用 Electron 和 React 提供独立桌面工作台。macOS、Windows、Linux 共用一套架构，首轮只打包测试 Mac App。首期直连 Codex 与 Antigravity。[工作台](../docs/requirements/PAtrick-V3.0/对话工作台/README.md)首发、追问和本人回答均一次直发原文。全程保留实际作者，模型、权限和材料独立传递。分身在工作会话之外核对标准、学习和安排协作。可比余量最高者优先，并列或不可比时轮换。实际协议见[对话专项](../docs/plans/PAtrick-V3.0/对话工作台.md)。长期只学习个人记忆与判断标准，案例随标准管理，工作中按需查证事实。左栏按项目分组，项目目录平级可编辑，对话指定本次目标。项目内与无项目工作都从对话开始。决策卡逐项显示优缺点。分身中可查看、编辑和预览两类 Markdown。 首启可分来源授权后台整理现有和归档会话。记忆按范围和期限管理，标准按有效版本回看。 [会话学习评审](../docs/plans/PAtrick-V3.0/会话学习调研与评审.md)将原句定位、范围内比对和结果回放串联。按来源能力缩小重读量，合成实验不代表首启性能。 [产品设计](../docs/requirements/PAtrick产品设计-V3.0.md) · [学习范围评审](../docs/requirements/PAtrick-V3.0/学习范围评审.md) · [技术设计](../docs/plans/PAtrick技术设计-V3.0.md) · [调研与评审](../docs/plans/PAtrick-V3.0/技术调研与评审.md) · [项目版技术评审](../docs/plans/PAtrick-V3.0/项目版技术评审.md)。[方案 A 技术评审](../docs/plans/PAtrick-V3.0/方案A-技术评审.md)记录主办委托、额度可比性和本机实验。控制事件集中在一个 SQLite 表，左栏从已提交事件按项目整理。下文说明当前实现。

[采集建议与批量决策](../docs/requirements/PAtrick采集建议与批量决策-产品设计.md)把来源登记与任务授权分开。GitHub 和目录先在本机提取建议，所有者勾选并确认后才启动工作。飞书私聊复用咨询队列，任务与决策分页展示。

[设置简化与委托恢复](../docs/requirements/PAtrick设置简化与委托恢复-产品设计.md)沿用六组导航。所有者点击「开始采集」或「接入飞书机器人」后自动验证并保存。本人私聊独立配对。新资料库复用 Markdown 目录，已有独立库保持原路径。执行页自动检测 CLI。交付可按账号或指定仓库授权，合并每个 PR 都要确认。已停止的有效委托可重新启用，旧授权保持撤销。见[技术设计](../docs/plans/PAtrick设置简化与委托恢复-技术设计.md)和 [Web 工作台](modules/web-workbench.md)。

[业务页与空状态](../docs/requirements/PAtrick业务页与空状态-产品设计.md)区分已确认的空数据、无匹配、未加载和读取失败。只有本人能从工作或知识空页添加来源，本机原稿可独立创建。系统分开显示服务、检查、通知和诊断，统计将区间活动、当前积累与全期模型用量分开。

[工作台与首次体验](../docs/requirements/PAtrick工作台与首次体验-产品设计.md)在 TJ 原型中展示首次连接、跳过、对话和交付。启动器使用轻量状态选择页面，[技术设计](../docs/plans/PAtrick工作台与首次体验-技术设计.md)记录了三种查询及复测方法。

[三路输入与交付](../docs/plans/PAtrick三路输入与交付-技术设计.md)将指定 GitHub 仓库接入采集，将飞书本人私聊与 Web 首页接入只读咨询。回答回到原渠道，PR 仍需确认具体仓库。

PAtrick 是一个以**本机回环单进程、文件真源（Markdown First）、双模 AI 执行与人机协同**为核心的个人智能工作台与持续推进系统。

本 Wiki 按照 [`skills/llmwiki/SKILL.md`](../skills/llmwiki/SKILL.md) 规范从仓库源码与设计文档编译而来；后续代码每次变更前，编程 Agent 须遵循 [`AGENTS.md`](../AGENTS.md) 与 [`skills/patrick-commit/SKILL.md`](../skills/patrick-commit/SKILL.md) 同步维护本知识库。

---

## 1. 整体架构图

```mermaid
flowchart TB
    subgraph Launchers["零门槛入口与自包含运行时层 (Zero-Block Launch)"]
        InstallSh["scripts/install.sh (POSIX sh 原子安装/回滚) & install.ps1"]
        Standalone["build-standalone.mjs -> server.mjs + 闭合侧挂物料 (zero node_modules)"]
        PatrickCli["scripts/patrick-cli.mjs (start/repair/stop/status/doctor/autostart)"]
        MacApp["desktop/macos/PAtrickMenuBar.swift (.app / .dmg + 原生诊断)"]
    end

    subgraph Web["前端工作台 (@patrick/web)"]
        SetupUI["/setup 首屏 1 步 AI 引导 (折叠高级选项 + Test & Start / 可跳过)"]
        WorkspaceUI["Knowledge / Standards / 3-Way Diff"]
        WorkUI["Decisions / Work (Why 因果时间线) / Stats (spend_logs)"]
        SettingsUI["/settings/* (含 /settings/execution 热修改 AI)"]
    end

    subgraph Service["本地控制与调度面 (@patrick/service)"]
        HttpServer["server.ts (autoPortFallback + runtime.json + 4态静态自检页)"]
        Routes["routes/* (setup / workspace-docs / work / spend / settings / events)"]
        SetupDyn["local-setup.ts (动态热解析 AI + 探活 + 0600 凭据隔离)"]
        PassesEngine["local-passes.ts + local-engine.ts (同库单飞泵 + N+1 优先准入 + 8 跳熔断)"]
        Orch["work-orchestrator.ts & local-consultation-backend.ts"]
    end

    subgraph Storage["单库与文件真源 (@patrick/storage + @patrick/host)"]
        NodeSqlite["node-sqlite.ts (内置 node:sqlite + FTS5 trigram + WAL + SAVEPOINT)"]
        Migrations["migrations/0002..0038 (manifest.json SHA-256 锁定)"]
        MdStore["markdown-store.ts (活动目录 .md 原稿 + SHA-256 冲突锁 + LCS 3-Way Diff)"]
        CredStore["ConnectorCredentialStore (0600 凭据文件, 与 SQLite 隔离)"]
    end

    subgraph Executor["双模 AI 执行引擎 (@patrick/executor)"]
        PiAgent["pi-agent.ts (@earendil-works/pi-ai + pi-agent-core + JSONL 会话)"]
        AcpRpc["acp-rpc.ts (pi-rpc 0x0A LF JSONL + ACP JSON-RPC 2.0) & local-cli.ts"]
        Quota["quota.ts (HTTP 402/429 配额直报 QUOTA_EXCEEDED + 事后记账)"]
        Worktree["worktree.ts (git worktree 隔离 + .patrick-untrusted/input.json)"]
    end

    Launchers -->|"PATRICK_AUTO_PORT=1 + 检测 /api/v1/setup/status?view=readiness"| HttpServer
    Web <-->|"HTTP + SSE (/api/v1/events) + Origin Gate"| HttpServer
    HttpServer --> Routes
    Routes --> SetupDyn
    Routes --> MdStore
    Routes --> PassesEngine
    PassesEngine --> Orch
    Orch --> SetupDyn
    Orch --> Executor
    SetupDyn --> CredStore
    SetupDyn --> NodeSqlite
    PassesEngine --> NodeSqlite
    MdStore --> NodeSqlite
    NodeSqlite --> Migrations
```

---

## 2. 架构演进脉络（为什么今天长这样）

1. **v2 / v2.1 工程基线（`docs/designs/` 与 `0002`–`0030` 迁移）**：确立了 Fail-Closed 状态机、Passkey / Origin 门禁（`hardened` 模式）、可信变更凭证（`T03`）、GitHub PR 精确审批与交付（`T08`/`T12`）、飞书通道与单机恢复隔离门禁（`T22`/`T25`）。
2. **彻底去虚拟机与安装阶段依赖引擎（`0031`–`0032`）**：移除全部 Docker、Lima、来宾 VM 路径，写入 `isForbiddenVmArtifactPath` 准入门禁；引入 [install-deps.mjs](../scripts/install-deps.mjs) 与 [doctor.mjs](../scripts/doctor.mjs) 管理宿主机与 `<dataDir>/tools` 可选工具。详细信息见 [安全、信任边界与无虚拟机门禁](./concepts/security-and-trust-profiles.md)。
3. **v2-lite 轻量化演进（`0033_v2_lite_core.sql`）**：吸收 `agent-autoloop`、`deepseek-ai/dsh-superagent-prototype` 与 `earendil-works/pi` 的长处，并将核心需求收口为：
   - 统一 Markdown 工作区，默认使用 `<dataDir>/workspace/`，可在工作资料区设置中切换。内置原稿编辑与三路 Diff。
   - **新本机路径不再强制不可变撤回链、不设执行前硬预算预留** → 改用内嵌单库同步引擎 `Passes`（`N+1` 优先槽）、直连执行 + `QUOTA_EXCEEDED` 即时分类 + `spend_logs` 事后记账 + `/why` 因果时间线；
   - **默认 SQLite 切换为 Node 原生 `node:sqlite`**，免除日常运行期的 C++ 编译耦合。详情见 [v2-lite 轻量化演进架构](./concepts/v2-lite-architecture.md)。
4. **一键安装、Web 零阻断引导与 macOS 菜单栏桌面壳（`0034_local_setup_config.sql`）**：服务启动零阻塞（无 `.env`/API Key 亦秒级就绪）、端口自动顺延、Web `/setup` 1 步配置实时热生效、可选集成后置 `/settings/*`，以及阶段一 CLI / 阶段二原生 Swift `PAtrick.app`。详情见 [零阻断启动、Web 引导与热生效配置](./concepts/zero-block-onboarding.md)。

[旧版设置验收清单](../docs/plans/PAtrick-设置端到端验收与修复.md)保留历史验收记录。当前版本见[设置简化与委托恢复](../docs/plans/PAtrick设置简化与委托恢复-技术设计.md)。
5. **零门槛安装与自愈体验优化（P0/P1/P2）**：[build-standalone.mjs](../scripts/build-standalone.mjs) 生成零 `node_modules` 的自包含单文件运行时与闭合侧挂物料，配合 `--standalone` `.app`/`.dmg`、Windows `install.ps1` ZIP 入口、双平台双击启动器与 GitHub Release 流水线（[release-desktop.yml](../.github/workflows/release-desktop.yml)）；源码模式下 `install-deps.mjs` 具备深层能力探测、直接驱动 `vite/bin/vite.js`、受限 `--ignore-scripts` 降级与 `patrick repair` 自愈。详情见 [一键安装、CLI 与 macOS 菜单栏启动器](./modules/installer-cli-and-macos-app.md)。

---

## 3. 当前改造与验收

- [架构精简目标](../docs/requirements/PAtrick架构精简与性能预算-产品设计.md)与[性能基线](../docs/plans/PAtrick架构精简与性能预算-技术设计.md)分别记录代码行、跨包引用与本机性能。启动入口、模型调用、来源更新和部分命令回执已合并。重启校验已有索引与空库首次导入分开计时。整体减半和端到端十倍仍待验收。

## 4. 核心概念与模块导航

### 核心概念（Concepts）
- [v2-lite 轻量化演进架构](./concepts/v2-lite-architecture.md) — 核心设计取舍与三大上游开源项目借鉴落地
- [内嵌单库 Passes 调度引擎](./concepts/embedded-passes-engine.md) — `local-passes.ts` + `local-engine.ts` 单库协调、`N+1` 优先槽与 `why` 因果链
- [文件真源 Markdown 工作区与三路 Diff](./concepts/file-first-markdown-workspace.md) — `.md` 真源、FTS5 trigram 检索、SHA-256 乐观锁与监听机制
- [双模 AI 执行底座与配额直报](./concepts/dual-mode-ai-execution.md) — `pi-agent-core`、`acp`/`pi-rpc`、`git worktree` 与 `QUOTA_EXCEEDED`
- [安全、信任边界与无虚拟机门禁](./concepts/security-and-trust-profiles.md) — `local` vs `hardened`、凭据 `0600` 隔离、不可信数据隔离与 Zero-VM 检查
- [零阻断启动、Web 引导与热生效配置](./concepts/zero-block-onboarding.md) — L0/L1/L2 分层配置、`/setup` 引导与无需重启的热切换

### 代码模块（Modules）
- [Monorepo 工作区与包依赖拓扑](./modules/monorepo-packages.md) — 8 个 npm workspace 包及周边目录职责边界
- [SQLite 存储、node:sqlite 与迁移体系](./modules/storage-and-migrations.md) — `node:sqlite` 适配、`DQS=0` 单引号规则与 `0002`–`0038` 迁移锁机制
- [服务端路由与运行时装配](./modules/service-http-api.md) — `server.ts` / `factory.ts` / `local-runtime.ts` 与全部 HTTP/SSE 路由清单
- [Web 前端工作台与导航契约](./modules/web-workbench.md) — React + Vite 页面结构、`navigation.ts` 8+6 契约与双语体系
- [一键安装、CLI 与 macOS 菜单栏启动器](./modules/installer-cli-and-macos-app.md) — `install.sh`、`patrick` CLI 与 `PAtrickMenuBar.swift`

### 工程红线与研发流程（Operations）
- [工程不变量、锁定资产与编码红线](./operations/invariants-and-guardrails.md) — 改代码前必须核对的红线清单
- [测试矩阵、发布证据与双平台 CI](./operations/testing-and-ci.md) — Node 26 `erasableSyntaxOnly`、本地验收命令与 GitHub Actions 矩阵

- [V3 桌面应用实现与验证范围](modules/desktop-v3.md)

**3.3.4**　中文行动追问支持在原处手答，普通消息和手动关联分开。按原生接收回执判断发送是否完成。历史学习仍沿用 3.3.3 协议。

**3.3.5**　按项目逐项核对原句与持续性，将可查看的复杂要求与可自动回答的规则分开。用可验证回执说明有多少输入没有形成提议。产品目标和实测结果分别见产品设计和[历史学习验收](../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.6**　依据本人原话核实项目事实和要求，在同一句中寻找明确对象与陈述。可回看经核实的行首序号。新补充的标准只供参考，不因编辑或换序获得代答资格。

**3.3.7**　准备和回答分别计时。重复处理前需重新核对原批次的待补范围，已确认的页不因统计失败再次发送。

**3.3.8**　连续编号清单少写句号时，完整项目要求可以分开复核。新补证只供本项目参考，疑问、暂缓、撤回或受共同条件限制的内容不能拆成日常规则。

**3.3.9**　从本人原话学到可核实的判断，尽量留下同段中可以安全分离的要求。后台学习按请求临时遮盖资料，明确拒绝或无法分开时只留本机。直接工作消息保留原文。查看[产品场景](../docs/requirements/PAtrick-V3.3/历史学习场景与验收.md)、[实施细节](../docs/plans/PAtrick-V3.3/历史学习实施细节.md)和[实测结果](../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.10**　如果决定只适用于夜班，系统不能把截掉夜班的要求当作普遍规则。查看学习进程可区分已复核的会话与生效条目。收录为参考并不授权代答。详见[适用范围和纠错](../docs/requirements/PAtrick产品设计-V3.3.md)和[分组核对](../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**核对范围**　3.3.10 诊断的 1 条记忆准确，3 条标准未生效。新两组 4 条参照均未生效。查看[实测与限制](../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.11**　记录表既要记数值，又要标单位。能核实同条追加的义务后，把整句留作项目参考，不能用它代答。见[产品场景](../docs/requirements/PAtrick产品设计-V3.3.md)与[技术约束](../docs/plans/PAtrick技术设计-V3.3.md)。

**实测限制**　3.3.11 诊断命中一条项目背景。诊断和第十一组重跑各三条标准均未生效。第十二组与定向七没有一致长期正例，详见[学习验收](../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.12**　[产品设计 P25](../docs/requirements/PAtrick产品设计-V3.3.md)以明细表与季度汇总表的追加要求说明怎样看原句和纠正漏学。[技术设计 T25](../docs/plans/PAtrick技术设计-V3.3.md)说明如何核对新增对象与字节上限。

**第十三组实测**　[历史学习验收](../docs/plans/PAtrick-V3.3/历史学习验收.md)分开列出追加要求回归命中、定向样本的漏学与误收，以及验证不足的代答效果。

**3.3.13**　[产品设计 P26](../docs/requirements/PAtrick产品设计-V3.3.md)区分一次帮忙和长期约定。[技术设计 T26](../docs/plans/PAtrick技术设计-V3.3.md)按原句限制自动使用，按提议核实复核回执，保留独立要求和人工修改。

**3.3.13 实测**　[原文核对与改进试验](../docs/plans/PAtrick-V3.3/3.3.13-原文核对与改进试验.md)记录 13 个诊断会话、7 个新留出及 8 个旧会话的回归。旧的协作许可不再作长期标准，新留出仍有工作范围误判。个人选择与交付证据不足，未验实际代答准确率。

**3.3.14**　[产品设计 P29](../docs/requirements/PAtrick产品设计-V3.3.md)说明拒绝、主动发送和停止学习的区别。[技术设计 T29](../docs/plans/PAtrick技术设计-V3.3.md)在替换隐私值前识别整条输入的限制，进程页回看旧案例时再次检查。自然语言可能漏识。不愿交出整段内容时请选仅本机整理。

**3.3.14 历史学习**　[本轮真实核对](../docs/plans/PAtrick-V3.3/3.3.14-拒绝保护与原文核对.md)在 13 个诊断会话中完成 12 个，记忆 1/1、标准 0/3。另 3 个真实留出完成，唯一的预标标准适用范围有分歧，未生效。隐私回归挡住已知拒绝，普通请求仍有误拦。两端判断虚构例外关系的成绩不代表实际工作能正确代答。

**3.3.14 补充验收**　[条件对照与长会话](../docs/plans/PAtrick-V3.3/3.3.14-条件对照与长会话.md)记录两份长会话，记忆 0/4、标准 0/8。另有两条项目标准仅供参考，标注有分歧。55 条短答曾在独立盲标中单独在线处理，正式学习时因提问受限一同留在本机。新增虚构题与重启核对脚本，未启用试验中的合并方法。
