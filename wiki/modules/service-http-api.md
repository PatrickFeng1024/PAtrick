---
title: "服务端路由与运行时装配"
category: modules
updated: 2026-12-18
sources:
  - apps/service/src/work-stop.ts
  - packages/integrations/sources/suggestions.ts
  - apps/service/src/routes/work-controls.ts
  - apps/service/src/routes/github-merge.ts
  - apps/service/src/pr-delivery.ts
  - packages/domain/src/delegation.ts
  - apps/service/src/routes/sources.ts
  - apps/service/src/settings/sources.ts
  - packages/contracts/src/resources.ts
  - tests/integration/setup-onboarding.test.ts
  - docs/plans/PAtrick工作台与首次体验-技术设计.md
  - apps/service/src/feishu-chat.ts
  - apps/service/src/notification-maintenance.ts
  - apps/service/src/notification-source.ts
  - apps/service/src/server.ts
  - apps/service/src/factory.ts
  - apps/service/src/local-runtime.ts
  - apps/service/src/local-execution.ts
  - apps/service/src/routes/command-receipts.ts
  - apps/service/src/routes/http.ts
  - apps/service/src/routes/answers.ts
  - apps/service/src/routes/edits.ts
  - apps/service/src/routes/standards.ts
  - packages/integrations/sources/registry.ts
  - apps/service/src/local-setup.ts
  - apps/service/src/routes/setup.ts
  - apps/service/src/routes/workspace-docs.ts
  - apps/service/src/routes/workspace-settings.ts
  - apps/service/src/routes/settings.ts
  - apps/service/src/settings/builtin.ts
  - apps/service/src/settings/changes.ts
  - packages/integrations/feishu/live-adapter.ts
  - packages/integrations/feishu/provider-protocol.ts
  - packages/integrations/feishu/outbound.ts
  - packages/integrations/feishu/ws-receiver.ts
  - apps/service/src/routes/feishu.ts
  - apps/service/src/settings/delivery.ts
  - apps/service/src/settings/network.ts
  - packages/integrations/sources/github.ts
  - apps/service/src/routes/work.ts
  - apps/service/src/routes/spend.ts
tags: [service, hono, routes, api, sse]
---

# 服务端路由与运行时装配

`GET /api/v1/source-suggestions` 返回当前资料域的文件统计和最多 60 项建议。`POST /api/v1/source-suggestions/review` 在一次事务内核对授权、来源版本与文件修订，记录执行或忽略。按修订合并已选事项，跳过未确认的历史事件。`GET /api/v1/work` 返回游标、来源文件和已停标记。问题读取时附上可用的 `recommended_option_id`。

首次飞书接入通过 `set_feishu_connection` 校验和应用。`probeFeishuApp` 验证租户访问令牌 `tenant_access_token` 和机器人身份，应用时复核后持久保存。优先从企业或机器人接口读取租户标识。仅在本机首次接入且企业接口明确返回缺少权限 `99991672` 时，允许把企业核对留到本人私聊配对。设置核验响应可携带受限的 `reason`，区分网络、限流、应用凭据、企业信息权限和机器人能力。未装配实时核验器的旧环境仍支持待核验状态，新界面遇到 `feishu_probe_unavailable` 停止提交。此流程不绑定私聊身份，不发送卡片。

`GET /api/v1/setup/status` 禁止缓存。无参数保留完整状态，`view=readiness` 仅返回是否需要配置和是否跳过，`view=form` 保留表单与集成摘要并省略命令探测。`PUT /api/v1/setup/ai` 也支持表单视图。连接测试缺密钥时通过 `invalid_config` 和 `reason=ai_key_required` 定位字段。

本机 `POST /api/v1/setup/github-repositories` 校验域所有者、Origin 和短期 `cred_*`，也可复用同一账号、域及仓库所有者已绑定的 `conn_*`。服务分页列出指定 GitHub 账号可见的仓库。`GET /api/v1/setup/github-pulls` 只返回有权限且已有核验回执的 PAtrick 交付。`POST /api/v1/setup/github-pulls/merge` 核对近期认证、配置版本和提交后请求 GitHub 合并到 `main`。

合并请求携带 `intent_id`、`revision`、`repo`、`number` 和 `head_sha`。授权关闭、PR 变化或 GitHub 明确拒绝返回 `409`。身份确认已过期返回 `428`。无法确定合并结果时返回 `503`，用户应先核对 GitHub 状态。

飞书消息由长连接送入 `createFeishuChat`，复用咨询命令和通知维护周期。每轮最多认领一条回复。未配置模型时取消未派发的咨询并发出提示，结算不确定或到期时提示检查模型。发送结果未知时保留证据供核查。

`@patrick/service` 将 HTTP/SSE API（Hono）、静态前端托管、SQLite 调度循环和后台工作协程聚合成单一本地运行时进程。

本机创建或拒绝飞书配对的事务完成后，`createFeishuReceiverWorker` 立即检查长连接。企业身份待核对时需要有效的当前配对。接收器合并并发启动请求，定期复核连接与凭据。只有本人在安全同源页面读取有效待配对状态时才能看到 `receiver_state`。

本机私聊测试从 `open.feishu.cn` 获取自建应用租户令牌，读取 `tenant_access_token` 与 `expire`，两次请求都在交付前重新检查绑定。明确拒绝的测试过期并暴露白名单原因。无法确定送达时保留 `unknown`，所有者核对后提交匹配的 `replace_unknown_test_id` 才能在原子事务内生成新预览。回信只核验已取得飞书消息编号的当前测试，引用的旧消息不能代替本次回执。

## 1. 装配主链：`server.ts` → `factory.ts` → `local-runtime.ts`

1. [server.ts](../../apps/service/src/server.ts)（`startLocalServer`）：
   - 默认以 `PATRICK_PROFILE=local`、`PATRICK_HOST=127.0.0.1`、`PATRICK_PORT=7777`（`PATRICK_AUTO_PORT=1` 时向 `+20` 探测空闲端口）监听回环口。
   - 初始化 `<dataDir>`（`patrick.db`、`workspace/`、`credentials/`、`artifacts/`、`receipts/`、`ledger/`）；启用默认嵌入式 Hub（`createEmbeddedHub`）。`defaultWebDistDir()` 自动兼容 standalone 布局（`./web/dist`）与源码工作区（`../../web/dist`），`resolveStaticRoot()` 以四态机（`disabled | missing | invalid | ready`）托管静态前端并在仅缺前端资源的本机浏览器 HTML 导航时返回中文修复自检页（`serveWebRepairPage`）。同源运行时路径亦自适应解析 `./harness`、`./assets/vault-kit` 与 `./fixtures/evaluation/product/manifest.json`。
   - 作为独立主入口（`isDirectMain` 采用 `realpathSync` 判断以兼容 macOS `/var` 符号链接）运行时自动维护 `<dataDir>/runtime.json`。
2. [factory.ts](../../apps/service/src/factory.ts)（`createApp` / `createServiceRuntime`）：
   - 挂载通用核心路由及按需本地托管路由；维护任务/Worker 生命周期及优雅关停 (`drain`)。
3. [local-runtime.ts](../../apps/service/src/local-runtime.ts)：
   - 装配 `Passes` 单飞泵、Sources 收集、WorkOrchestrator、ConsultationBackend / ConversationResponder、PR 交付、飞书通道（未设 `PATRICK_FEISHU=off` 时），并将动态配置读取器注入执行器与咨询协程。

## 2. 路由模块索引

`http.ts` 统一查找接口契约及拒绝重复单值参数。回答、编辑、标准通过 `command-receipts.ts` 校验指纹并写入回执，各路由仍控制资源查找和重放时机。工作详情和时间线共用投影读取，越权返回 403，授权范围内尚未投影的工作返回可重试的 503。

| 分组 | 关键路由文件与端点 | 职责与门禁要点 |
|---|---|---|
| **首屏引导与热设置** | [setup.ts](../../apps/service/src/routes/setup.ts)<br>`GET /api/v1/setup/status`<br>`POST /api/v1/setup/test-ai`<br>`PUT/DELETE /api/v1/setup/ai`<br>`POST /api/v1/setup/dismiss`<br>`POST /api/v1/setup/adopt-env` | 本机挂载。要求会话，写操作校验 Origin。测试连接返回 `ok`、`invalid_key`、`quota_exceeded`、`unreachable` 或 `invalid_config` |
| **Markdown 工作区设置** | [workspace-settings.ts](../../apps/service/src/routes/workspace-settings.ts)<br>`GET/PUT /api/v1/setup/workspace`<br>`POST /api/v1/setup/workspace/choose` | 本机挂载。系统选择器只返回路径或取消，保存后才切换目录 |
| **Markdown 工作区** | [workspace-docs.ts](../../apps/service/src/routes/workspace-docs.ts)<br>`GET/PUT/DELETE /api/v1/workspace/doc`<br>`GET /api/v1/workspace/docs`<br>`GET /api/v1/workspace/search`<br>`POST /api/v1/workspace/diff`<br>`POST /api/v1/workspace/sync` | 对活动目录同步 FTS。原稿读写支持 `workspace_dir`、`workspace_identity` 前置条件及 `expected_sha256` 文件版本校验 |
| **工作、因果链与花费** | [work.ts](../../apps/service/src/routes/work.ts)、[spend.ts](../../apps/service/src/routes/spend.ts)、[work-controls.ts](../../apps/service/src/routes/work-controls.ts)、[work-scope.ts](../../apps/service/src/routes/work-scope.ts)<br>`GET /api/v1/work/:id/why`、`GET /api/v1/spend` | 查询项目与任务状态、停止控制、因果时间线 (`work_causality`) 与费用日志 (`spend_logs`) |
| **咨询与对话** | [consultations.ts](../../apps/service/src/routes/consultations.ts)、[consultation-commands.ts](../../apps/service/src/routes/consultation-commands.ts)、[conversations.ts](../../apps/service/src/routes/conversations.ts)、[answers.ts](../../apps/service/src/routes/answers.ts) | 人工问题卡片、人工回答提交与咨询调度 |
| **知识、标准与资料** | [knowledge.ts](../../apps/service/src/routes/knowledge.ts)、[standards.ts](../../apps/service/src/routes/standards.ts)、[sources.ts](../../apps/service/src/routes/sources.ts)、[edits.ts](../../apps/service/src/routes/edits.ts)、[vaults.ts](../../apps/service/src/routes/vaults.ts)、[learning-scope.ts](../../apps/service/src/routes/learning-scope.ts) | 标准采纳、来源采集与历史 Vault 读写边界 |
| **系统、设置、通知与推送** | [events.ts](../../apps/service/src/routes/events.ts)、[settings.ts](../../apps/service/src/routes/settings.ts)、[preferences.ts](../../apps/service/src/routes/preferences.ts)、[stats.ts](../../apps/service/src/routes/stats.ts)、[diagnostics.ts](../../apps/service/src/routes/diagnostics.ts)、[notifications.ts](../../apps/service/src/routes/notifications.ts)、[delegations.ts](../../apps/service/src/routes/delegations.ts)、[feishu.ts](../../apps/service/src/routes/feishu.ts)、[http.ts](../../apps/service/src/routes/http.ts) | 同源 SSE 事件流（`projection.updated`）、可信变更设置、飞书适配与健康诊断 |

GitHub 来源预览和采集共享固定的 GitHub REST 入口，分别编码仓库所有者和名称，读取已批准分支及目录范围内的对象。读取发生连接重置或响应中断可在原超时内重试一次。授权错误、限流和写请求不重试。后台采集每 15 秒检查并续期当前租约。以远端文件树为准，核对 Git 对象摘要与 SHA-256 后才能复用同账号和资料域的已有文件。大文件按声明大小有界读取，完整扫描后提交修订和游标，失败写入回执。Vault 接通及换址复用设置核验、控制提案与变更回执，返回已登记设备映射。

`POST /api/v1/sources/detect` 通过 `params.reason` 区分 `github_target`（本地格式）、`github_path`（已读取树但路径无匹配）、`github_not_found`（仓库或分支不可见）、令牌及权限问题。限流使用 429，外部服务不可达使用 503。客户端与集成层复用仓库名和分支校验。

GitHub PR 交付在核验和生效时复查令牌对指定仓库的写权限、仓库 ID 和当前基准分支。发布工作者在写入前复查配置版本。系统诊断仍可检查网络与执行器，设置页不再列出检查入口或未注册的主机操作。委托通过已有提案和回执流程恢复，已停止的委托需重新核对资料域、委托类型和到期日。

参见：[零阻断启动、Web 引导与热生效配置](./../concepts/zero-block-onboarding.md)、[安全、信任边界与无虚拟机门禁](../concepts/security-and-trust-profiles.md)、[Web 前端工作台与导航契约](./web-workbench.md)。
