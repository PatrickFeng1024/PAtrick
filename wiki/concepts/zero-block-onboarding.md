---
title: "零阻断启动、Web 引导与热生效配置"
category: concepts
updated: 2026-12-27
sources:
  - docs/requirements/PAtrick-V3.0/自动学习/README.md
  - docs/requirements/PAtrick产品设计-V3.0.md
  - docs/plans/PAtrick技术设计-V3.0.md
  - apps/web/src/features/collection/SourceSuggestions.tsx
  - docs/plans/PAtrick设置简化与委托恢复-技术设计.md
  - apps/web/src/features/settings/SettingsOverview.tsx
  - apps/web/src/features/collection/CollectionPage.tsx
  - scripts/dev-local.mjs
  - scripts/patrick-cli.mjs
  - packages/storage/src/markdown-store.ts
  - docs/plans/PAtrick工作台与首次体验-技术设计.md
  - apps/web/src/app/routes.tsx
  - tests/benchmarks/setup.mjs
  - docs/requirements/PAtrick三路输入与交付-产品设计.md
  - apps/service/src/local-setup.ts
  - apps/service/src/routes/setup.ts
  - apps/service/src/server.ts
  - apps/service/src/local-runtime.ts
  - apps/service/src/work-orchestrator.ts
  - apps/service/src/local-consultation-backend.ts
  - apps/web/src/components/AiSetupCard.tsx
  - apps/web/src/components/setup.css
  - tests/e2e/settings-execution.spec.ts
  - packages/storage/migrations/0034_local_setup_config.sql
tags: [onboarding, setup, hot-reload, port-fallback, l0-l1-l2]
---

# 零阻断启动、Web 引导与热生效配置

**12 月 27 日产品增补**　[首次使用与学习](../../docs/requirements/PAtrick-V3.0/自动学习/README.md)约定首次默认不选。勾选先核实，授权后再读。单端异常可以跳过，版本检查进入智能体页自动触发。学习补读保留已核实部分。

**V3.0 设计目标（待实现）**　[产品设计](../../docs/requirements/PAtrick产品设计-V3.0.md)规划独立桌面窗口。重复启动唤起原窗口，关闭窗口后可继续工作，退出时暂停。[技术设计](../../docs/plans/PAtrick技术设计-V3.0.md)采用 Electron、React 和受限 IPC，面向 macOS、Windows、Linux，首轮只打包测试 `PAtrick.app`。下文说明当前实现。

首页 `/` 提供网页咨询，GitHub 采集、交付账号与飞书绑定均在首次配置后按需启用。所有者填好范围和频率后点「开始采集」，验证与登记在同一次提交内完成。首次采集只产生建议，确认后才执行。后台首次采集另有回执，失败可从已有来源重试。接入飞书机器人时验证凭据和机器人身份。本机首次接入若缺少企业信息读取权限，可在本人私聊绑定时核对企业。保存连接不会授权收发消息。

首屏与设置均默认折叠预设模型的高级参数，自定义端点直接展开。总览读取 `?view=readiness`。进入执行页先加载 `?view=form`，后台自动探测本机 CLI 并更新安装状态，不重置正在编辑的字段。测试连接可检查当前命令或在线模型。

`npm start` 和 `patrick start` 共用服务启动逻辑，优先复用同一数据目录中的健康实例。首次表单用 `countDocs()` 取得原稿数，避免加载全部标题、标签和正文元数据。只判断是否需要引导时无需查询目录。

首次连接使用 `?view=form` 跳过工具版本检查，选取本机工具时再请求完整状态。初次加载超时可重试。密钥错误聚焦输入框，切换服务商、端点或工具时清空待提交密钥。测试通过并保存后进入对话，跳过成功后进入 `/knowledge`。未连接时仍能写入本机原稿，在首页保留问题草稿。

为了彻底解决“用户未先填 `.env` 就无法启动或必须重启进程”的摩擦，PAtrick 将配置按 L0 / L1 / L2 三层解耦。

## 1. L0 / L1 / L2 配置分层模型

| 层级 | 配置项范围 | 产品与运行行为 |
|---|---|---|
| **L0（零配置默认）** | `PATRICK_PROFILE=local`、回环端口 `7777`（占用自动顺延至 `7778..7797`）、`~/.patrick/local`、统一工作区 `workspace/`、单库 `patrick.db`、`node:sqlite`、内嵌 `Passes` 引擎 | 无需用户输入任何环境变量或手工初始化，秒级启动并写出 `<dataDir>/runtime.json` |
| **L1（Web 首屏最小引导，可跳过）** | 沿用环境密钥、API 预设、自定义端点、本机 CLI、`pi-rpc` 或 `acp` | [AiSetupCard.tsx](../../apps/web/src/components/AiSetupCard.tsx) 的「测试并开始使用」先测试当前表单，成功后才保存并热生效。选择「先跳过」可直接使用 Markdown 工作台 |
| **L2（非必要配置后置 `/settings/*`）** | 采集、工作资料、执行、GitHub PR 权限、飞书交互、偏好 | 按需在六个设置分组补齐 |

## 2. 动态热生效解析优先级（`local-setup.ts`）

在 [local-setup.ts](../../apps/service/src/local-setup.ts) 中，`resolveEffectiveWorkBackend` 与 `resolveEffectiveConsultationMode` 按以下固定优先级实时求值：

1. **代码/测试显式传参**：若调用方在 `createServiceRuntime` / `startLocalServer` 中显式传入非 `'auto'` 的 `backend` 对象 → 最优先使用（保持全部集成测试行为不变）。
2. **Web 保存配置（[0034_local_setup_config.sql](../../packages/storage/migrations/0034_local_setup_config.sql) `local_runtime_settings['ai_backend']`）**：读取 JSON 元数据并通过 `credentialRef` 从 `0600` 凭据库恢复 API Key，**下次请求直接生效**。
3. **环境变量探测回退**：读取 `.env` / 进程中的 `PATRICK_BACKEND`、`PATRICK_MODEL_*`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`PATRICK_PI_RPC_COMMAND` 等。
4. **均未配置**：返回 `null`；此时服务端与工作区正常启动且 `/api/v1/setup/status` 返回 `needs_setup: true`，仅 AI 执行/咨询返回明确提示或等待配置。

为支持无 `.env` 启动后在运行期热切通，[local-runtime.ts](../../apps/service/src/local-runtime.ts) **始终挂载**动态评估回调到 [local-consultation-backend.ts](../../apps/service/src/local-consultation-backend.ts) 与 [work-orchestrator.ts](../../apps/service/src/work-orchestrator.ts)。

连接测试匹配表单的协议、地址和模型。API 密钥可来自表单、同一服务基址的保存配置或匹配的环境变量。CLI 成功表示配置命令通过版本检查，登录状态在执行时校验。

切换本机协议时重新输入该协议对应的服务命令。保存过的 ACP 参数逐项还原，含空格的参数保持为同一个参数。清除 Web 配置后，表单和后续调用一起回退到环境探测到的配置。

## 3. 自动端口顺延、元数据、诊断修复页与自动开浏览器

1. **端口顺延（`autoPortFallback`）**：[server.ts](../../apps/service/src/server.ts) 开启 `PATRICK_AUTO_PORT=1` 后，遇 `EADDRINUSE` 自动递增探测 `port..port+20` 并同步更新实际 `listenerUrl` 与 `origin`，确保本地鉴权与 SSE 同源一致。
2. **四态静态前端检查与安全自检页**：`resolveStaticRoot()` 区分 `disabled | missing | invalid | ready`；仅当非显式禁用、`missing`、`localControlTrust === true` 且为本地 `GET /` 或 `GET /setup` 主文档 HTML 导航（`Accept` 含 `text/html` 且 `q > 0`、`!Sec-Fetch-Mode || navigate`）时返回 `200` 中文自检页（提示运行 `npm run setup -- --repair`，带 `no-store` / `Vary` / `nosniff` 且不泄露路径或凭据）；`/api/*`、`/healthz`、`HEAD` 与非 HTML 请求维持既有路由契约。
3. **`runtime.json` 状态文件**：CLI 直接启动或桌面壳运行时会将 `{ pid, url, origin, host, port, dataDir, startedAt }` 原子写入 `<dataDir>/runtime.json`（退出时比对 PID 清理），供 `patrick status`、`patrick stop` 与 `PAtrick.app`（严格匹配 `pid`）使用。
4. **智能跳转**。CLI 与 `PAtrick.app` 就绪后请求 `/api/v1/session/local`，再请求 `GET /api/v1/setup/status?view=readiness`。若 `needs_setup && !dismissed`，打开 `<url>/setup`，否则直达 `<url>/`。此查询不枚举原稿、不启动命令。

参见：[架构全景](../overview.md)、[服务端路由与运行时装配](../modules/service-http-api.md)、[一键安装、CLI 与 macOS 菜单栏启动器](../modules/installer-cli-and-macos-app.md)。
