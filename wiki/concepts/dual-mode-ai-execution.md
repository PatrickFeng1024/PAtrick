---
title: "双模 AI 执行底座与配额直报"
category: concepts
updated: 2026-12-27
sources:
  - docs/requirements/PAtrick-V3.0/对话工作台/README.md
  - docs/plans/PAtrick-V3.0/对话工作台.md
  - docs/requirements/PAtrick-V3.0/分身学习/README.md
  - docs/plans/PAtrick-V3.0/agent-routing-probe.mjs
  - docs/plans/PAtrick-V3.0/方案A-技术评审.md
  - docs/plans/PAtrick技术设计-V3.0.md
  - docs/requirements/PAtrick-V3.0/设计评审.md
  - docs/requirements/PAtrick产品设计-V3.0.md
  - apps/service/src/feishu-chat.ts
  - apps/service/src/local-execution.ts
  - apps/service/src/local-runtime.ts
  - packages/executor/src/backends/pi-agent.ts
  - packages/executor/src/backends/acp-rpc.ts
  - packages/executor/src/backends/http-llm.ts
  - packages/executor/src/backends/local-cli.ts
  - packages/executor/harness/mcp-server.ts
  - packages/executor/src/quota.ts
  - packages/executor/src/worktree.ts
  - apps/service/src/work-orchestrator.ts
  - apps/service/src/local-consultation-backend.ts
  - apps/service/src/local-setup.ts
  - tests/unit/local-cli-executor.test.ts
tags: [executor, pi-agent, acp, pi-rpc, quota, worktree]
---

# 双模 AI 执行底座与配额直报

判断和交付计划只覆盖本次选中的事项。模型返回两个不同选项与明确的推荐编号，缺项时提供重新研判或暂缓。`no credits remaining` 等额度反馈归为 `QUOTA_EXCEEDED`。私聊可用该状态提示更换模型或补充额度，未确认的账务不自动重试。

工作与咨询通过 [local-setup.ts](../../apps/service/src/local-setup.ts) 读取当前配置。[local-execution.ts](../../apps/service/src/local-execution.ts) 统一后端类型、就绪检查、调用参数、用量记录和配额错误。每次调用按工作或咨询单独记账，取消信号随调用传递。

[work-orchestrator.ts](../../apps/service/src/work-orchestrator.ts) 负责工作目录、批准范围与交付校验。[local-consultation-backend.ts](../../apps/service/src/local-consultation-backend.ts) 保留只读咨询、对话上下文和局部输出回调。共用适配器不会把工作权限传给咨询。

**自主学习设计目标**　[分身学习](../../docs/requirements/PAtrick-V3.0/分身学习/README.md)以完整选择和经历为单位。复用已获准的推理工具，学习任务只可读取有界上下文和提出变更，不能发送消息或改变授权。见[技术规格第 3.6 节](../../docs/plans/PAtrick技术设计-V3.0.md)。

**V3.0 设计目标（待实现）**　[方案 A](../../docs/requirements/PAtrick产品设计-V3.0.md)复用已登录的 Codex 和 Antigravity。新工作自动分配只选一次主办，按可比余量优先、并列或不可比轮换。[首发与续聊](../../docs/requirements/PAtrick-V3.0/对话工作台/README.md)同用原文直发。PAtrick 负责选人、授权与交接。按[对话专项](../../docs/plans/PAtrick-V3.0/对话工作台.md)直连 Codex App Server 和 Antigravity ACP。用户消息不经过计划确认，不带隐藏提示词或输出模板。工具授权只答复具体请求。历史读取和交给 Agent 处理分别授权。[技术方案](../../docs/plans/PAtrick技术设计-V3.0.md)沿用事件表恢复轮换，按轮核实模型，委托仅一层。后台复核和学习使用独立会话，前台先行。[评审与实验](../../docs/plans/PAtrick-V3.0/方案A-技术评审.md)只量化合成数据的本机候选定位。下文记录现有实现。

## 1. 四类后端适配路径

| 后端标识 | 实现模块 | 工作机制 |
|---|---|---|
| `pi` | [pi-agent.ts](../../packages/executor/src/backends/pi-agent.ts) | 默认内置模式：基于 `@earendil-works/pi-ai` + `@earendil-works/pi-agent-core` 运行多轮工具循环；持久化 `<dataDir>/sessions/<workId>.jsonl` 分支会话；提供只读工作区检索/读文档工具 |
| `pi-rpc` / `acp` | [acp-rpc.ts](../../packages/executor/src/backends/acp-rpc.ts) | 启动外部支持 `pi --mode rpc`（严格按 `0x0A` LF 字节分帧 JSONL，避免 `U+2028`/`U+2029` 断帧）或标准 ACP `stdio` JSON-RPC 2.0（`initialize → session/new → session/prompt`）的 Agent 进程 |
| `codex` / `grok` / `dsh` | [local-cli.ts](../../packages/executor/src/backends/local-cli.ts) + `backends/{codex,grok,dsh}.ts` | 探测和执行沿用配置的命令，优先保留现有 PATH，再搜索受管工具目录、常见用户安装位置和 Homebrew。以参数数组运行并通过受限 MCP Bridge 交互 |
| `http-llm` | [http-llm.ts](../../packages/executor/src/backends/http-llm.ts) | 直接调用 `openai-chat` / `openai-responses` / `anthropic` REST 接口，用于直连提问、轻量咨询与连通性探活 |

Web 配置选定的协议同时用于 API 连接测试和工作执行。Pi 保留模型目录的能力与定价，并在显式选择协议时使用对应的 SDK 流。一次咨询中的 Markdown 只读工具绑定目录版本，切换目录后新请求使用新目录。

复用 DSH 登录时，执行器把本机 CLI 管理的 `.credentials.yaml` 复制到临时 DSH 目录，并为这次执行启用文件凭据服务。隔离配置沿用 headless 和本机全局配置中的默认模型和模型供应商。MCP 辅助进程对未实现的方法返回标准 JSON-RPC 错误，使 DSH 能完成可选功能探查。浏览器探针用版本命令核对可执行文件，咨询运行时验证凭据及模型可用性。

## 2. 仓库隔离（`git worktree`）与不可信输入边界

- [worktree.ts](../../packages/executor/src/worktree.ts) 在涉及目标工程目录的代码任务中，优先创建独立 `git worktree`（`<dataDir>/worktrees/<safeWorkId>`；非 Git 目录时安全降级为隔离目录副本），防止 Agent 在主工作区污染未审阅更改，并提供 `diff()` 与 `cleanup()`。
- **Prompt / 数据隔离**：外部仓库信息、采集内容或用户原始文本一律写入 `.patrick-untrusted/input.json` 并包裹边界标签，不直接拼接到系统 Prompt 或 Shell 命令参数中。

## 3. 无事前预算锁：直连执行 + `QUOTA_EXCEEDED` + 事后 `spend_logs`

1. **取消事前预算预留**：v2-lite 移除了“先冻结模拟金额再扣款”的前置锁，任何已配妥的模型均可直接发起推理。
2. **精准配额报错（[quota.ts](../../packages/executor/src/quota.ts)）**：
   - `classifyQuotaError(err, provider)` 精确识别 HTTP `402` 及携带余额/配额语义的 `429` 或报错文本（`insufficient_quota`、`credit balance is too low`、`exceeded your current quota`、`余额不足`、`配额不足` 等），统一抛回 `QuotaExceededError`（`code = 'QUOTA_EXCEEDED'`）。
   - 该错误会穿透至工作状态、因果日志表 `work_causality` 并在前端 [WorkWhySection.tsx](../../apps/web/src/components/WorkWhySection.tsx) 醒目提示。
3. **事后对账记账**：每次调用无论成功或失败均汇总 `input_tokens`、`output_tokens`、`cache_read_tokens`、`cache_write_tokens`、`cost_micros`、`status` 写入 `spend_logs`，供 `GET /api/v1/spend` 与 **Stats** 页面审计。

参见：[v2-lite 轻量化演进架构](./v2-lite-architecture.md)、[内嵌单库 Passes 调度引擎](./embedded-passes-engine.md)、[零阻断启动、Web 引导与热生效配置](./zero-block-onboarding.md)。
