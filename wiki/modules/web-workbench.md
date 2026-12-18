---
title: "Web 前端工作台与导航契约"
category: modules
updated: 2026-12-18
sources:
  - apps/web/src/api/command-journal.ts
  - apps/web/src/features/decisions/useDecisionText.tsx
  - apps/web/src/features/work/WorkList.tsx
  - apps/web/src/features/work/batch.tsx
  - apps/web/src/features/decisions/decisionText.ts
  - apps/web/src/features/collection/SourceSuggestions.tsx
  - apps/web/src/features/settings/ChooseDirectory.tsx
  - apps/web/src/features/delegation/ControlPreview.tsx
  - apps/web/src/features/delegation/DelegationCreate.tsx
  - docs/plans/PAtrick设置简化与委托恢复-技术设计.md
  - docs/requirements/PAtrick业务页与空状态-产品设计.md
  - docs/plans/PAtrick业务页与空状态-技术设计.md
  - apps/web/src/components/EmptyState.tsx
  - apps/web/src/components/empty-state.css
  - apps/web/src/features/decisions/DecisionsPage.tsx
  - apps/web/src/features/work/WorkPage.tsx
  - apps/web/src/features/delegation/DelegationsPage.tsx
  - apps/web/src/features/standards/StandardsPage.tsx
  - apps/web/src/features/stats/StatsPage.tsx
  - apps/web/src/features/stats/stats.css
  - apps/web/src/features/system/system.css
  - apps/web/src/features/system/SystemCategories.tsx
  - apps/web/src/features/system/DiagnosticsPanel.tsx
  - apps/web/src/features/system/NotificationPanel.tsx
  - docs/requirements/PAtrick设置与GitHub采集-产品设计.md
  - docs/plans/PAtrick设置与GitHub采集-技术设计.md
  - apps/web/src/styles/settings.css
  - apps/web/src/features/settings/SettingsOverview.tsx
  - apps/web/src/features/settings/SettingField.tsx
  - apps/web/src/features/collection/githubInput.ts
  - docs/requirements/PAtrick工作台与首次体验-产品设计.md
  - apps/web/src/patrick.svg
  - apps/web/src/main.tsx
  - apps/web/src/components/ServiceLogo.tsx
  - apps/web/src/styles/tokens.css
  - apps/web/src/styles/motion.css
  - apps/web/src/features/knowledge/KnowledgePage.tsx
  - apps/web/src/components/workspace.css
  - apps/web/src/features/consultation/ChatPage.tsx
  - apps/web/src/styles/channels.css
  - apps/web/src/app/navigation.ts
  - apps/web/src/app/routes.tsx
  - apps/web/src/app/AppShell.tsx
  - apps/web/src/api/client.ts
  - apps/web/src/api/query.tsx
  - apps/web/src/features/settings/useSettingsInspection.tsx
  - packages/contracts/src/resources.ts
  - tests/unit/web-api-responses.test.ts
  - apps/web/src/components/AiSetupCard.tsx
  - apps/web/src/components/setup.css
  - apps/web/src/components/SetupOnboardingBanner.tsx
  - apps/web/src/components/MarkdownWorkspacePanel.tsx
  - apps/web/src/features/settings/MarkdownWorkspaceSettings.tsx
  - apps/web/src/components/ThreeWayDiffViewer.tsx
  - apps/web/src/components/WorkWhySection.tsx
  - apps/web/src/components/SpendSummaryCard.tsx
  - apps/web/src/features/settings/SettingsGroup.tsx
  - apps/web/src/features/settings/WorkMaterials.tsx
  - apps/web/src/features/settings/AccountPreferences.tsx
  - apps/web/src/features/settings/FeishuSetup.tsx
  - apps/web/src/features/settings/GithubDeliverySettings.tsx
  - apps/web/src/features/collection/CollectionPage.tsx
  - apps/web/src/features/settings/SettingsChangeWizard.tsx
  - apps/web/src/features/settings/settingsChange.tsx
  - apps/web/src/features/settings/FeishuSetupCopy.ts
tags: [web, react, navigation, ui, i18n, onboarding]
---

# Web 前端工作台与导航契约

中文界面将执行动作映射为中文。旧版英文判断仅在浏览器已有可用英中翻译模型时做本地翻译，不主动下载或向外部翻译服务发送内容。文件名和输入原文保持不变。

任务和决策共用[分页列表](../../apps/web/src/features/work/WorkList.tsx)。每页 10 项，切换页保留选择。全选全部按游标查询。批量预览最多四路并发，按任务、代次、修订、问题和权限复查。批量答复的暂存记录不追加到当前分页。后台正在处理的停止回执只读复查一次，分开显示已核验、正在停止、待核对和未执行。旧卡片不伪造选项，允许自定义时用重新研判或澄清补齐。外文原始依据保留在折叠区。

[设置首页](../../apps/web/src/features/settings/SettingsOverview.tsx)分别查询来源、工作区、执行就绪度、交付、飞书通道配置与偏好。交互页再读取绑定及传输详情。只读刷新按权限执行，未核验状态不推定为可用。子页共享返回链接和分组导航，使用 [SettingField](../../apps/web/src/features/settings/SettingField.tsx) 关联说明与错误。切换目标、替换令牌或暂存过期会清空旧预览。

[采集](../../apps/web/src/features/collection/CollectionPage.tsx)将采集频率放在「开始采集」前。所有者一次提交完成检测、授权、登记和回读，重复来源只提供查看入口。非所有者同时具备 `sources.read` 和 `sources.detect` 才能预览样本。自动调度产生独立的首次采集回执。已登记来源列表仅在最新查询确认没有记录时展示空状态。

首次接入飞书和新增采集来源共用[设置变更](../../apps/web/src/features/settings/settingsChange.tsx)。只接受初始版本零，核对回执的范围、操作、目标与验证记录。需要近期认证时只重新准备提案。现有来源的暂停、修改、断开及机器人换密钥仍通过[变更向导](../../apps/web/src/features/settings/SettingsChangeWizard.tsx)核对。

引导、聊天、服务状态和标签页共用[内嵌 P 标志](../../apps/web/src/patrick.svg)，入口脚本注册图标，无额外资源请求。配置采用单栏，保存成功聚焦对话框，跳过进入本机知识工作区。知识页将可引用证据与本机原稿分开检索。系统和账户的减少动效偏好都能关闭动画。见[产品设计与 TJ 原型](../../docs/requirements/PAtrick工作台与首次体验-产品设计.md)。

真实首页 `/` 是常驻对话，独立于原有八项导航。复用命令回执与取消权限，最多向下一轮携带三轮内容。新对话清空页面上下文。采集仅提供 GitHub 和本地目录。采集与决策页都能选择建议或全部忽略。开始采集时自动提交 GitHub 令牌，登记工作目录可通过 `?source=directory` 直达。飞书按当前步骤展示操作，启用后折叠管理详情。偏好保存使用带无障碍名称的绿色勾。检查执行器与主机的入口留在系统页，设置不再渲染不可用的操作。

[委托控制](../../apps/web/src/features/delegation/ControlPreview.tsx)在确认前分别说明暂停、停止及恢复的影响。界面隐藏兼容协议的预算字段。重新启用已停止的委托要重新授权，原工作不会自动重启。

`@patrick/web` 基于 React、React Router、TanStack Query 与 Vite 构建，支持实时服务（Loopback 回环 Origin 校验）和离线演示两种运行模式。

本机飞书配对等待接收器在线后才展示配对码。交互页可见且正在等待配对或测试回信时，每 1.5 秒读取状态。切回页面立即读取，收到候选身份后隐藏配对码并要求本人确认，测试回信通过后重新读取可用设置操作。当前步骤排在更换账号、轮换凭据之前。更换账号展开后明确说明当前私聊身份和测试结果将失效。

私聊测试区按鉴权、网络、发信权限、限流和拒绝原因给出下一步。没有送达回执时引导所有者在飞书核对，再点击「我已核对，重新预览」。重新预览不发信，必须再次确认发送，已有绑定保持不变。启用后仅在当前配置与测试、应用、本人和资料范围一致，且回执和回信证据齐全时显示收发测试已通过。这一结果描述已经完成的测试。

## 1. 受测试保护的导航 8+6 契约（`navigation.ts`）

在 [navigation.ts](../../apps/web/src/app/navigation.ts) 中，导航条数量与顺序受到 `tests/unit/T14.test.ts` 与 `tests/unit/T28.test.ts` 保护，**不得随意增减主导航与设置主页分组**：

- **主导航（8 项）**：`/decisions`、`/work`、`/standards`、`/knowledge`、`/delegations`、`/system`、`/stats`、`/settings`。
- **设置分组（6 项）**：`/settings/collection`（采集）、`/settings/materials`（资料目录）、`/settings/execution`（执行与模型）、`/settings/operation`（运维与 GitHub PAT）、`/settings/interaction`（飞书交互）、`/settings/preferences`（偏好）。
- **独立引导直达路由（`/setup`）**：在 [routes.tsx](../../apps/web/src/app/routes.tsx) 中注册为直达页面，**不占用**主导航 8 项与设置 6 项配额。

## 2. 核心新增与增强 UI 组件

[业务页布局](../../docs/plans/PAtrick业务页与空状态-技术设计.md)沿用 8+6 导航顺序。双语工作台侧栏每项高至少 44，间隔 8。判断标准、知识和委托列表通过 `ListStatus` 呈现加载、异常或旧快照，仅在最新读取确认无记录后展示 `EmptyState`。工作筛选保留焦点，知识搜索可清空，受限账户不显示新增来源动作。默认委托的名称只在显示时替换，详情和控制请求保留真实 ID、版本与确认。

系统的服务状态、分类检查、通知与诊断各自展示状态和操作。待投递时可以本机预览通知摘要，诊断下载保留预览和校验。设置变更回执中的设置快照时间与实际核验时间使用各自的时间戳。

| 组件 / 文件 | 挂载位置 | 功能说明 |
|---|---|---|
| [AiSetupCard.tsx](../../apps/web/src/components/AiSetupCard.tsx) & [setup.css](../../apps/web/src/components/setup.css) | `/setup`（`mode="onboarding"`）与 [SettingsGroup.tsx](../../apps/web/src/features/settings/SettingsGroup.tsx) `group === 'execution'`（`mode="settings"`） | 统一双模热配置卡：服务商小白提示、渐进折叠 `<details data-testid="setup-advanced-options">`（`onboarding` 非 `custom` 默认收起模型/地址/协议/引擎）、一键沿用探测环境、云端预设（OpenAI / Anthropic / DeepSeek / Gemini / 自定义兼容）、本机 CLI / `pi-rpc` / `acp`，以及 **「测试并开始使用 / Test & Start」**（`runTestAndSaveAi` 确保先测试成功再保存热生效） |
| [SettingsOverview.tsx](../../apps/web/src/features/settings/SettingsOverview.tsx) | `/settings` | 执行行显示待连接状态，业务页面不再重复挂载配置横幅。服务健康时间和配置来源可展开 |
| [MarkdownWorkspaceSettings.tsx](../../apps/web/src/features/settings/MarkdownWorkspaceSettings.tsx) | `/settings/materials` | 通过系统选择器或输入绝对路径切换 Markdown 目录。新资料库复用已保存路径，独立资料库保留原路径 |
| [WorkMaterials.tsx](../../apps/web/src/features/settings/WorkMaterials.tsx) | `/settings/materials` | 入口连接本机工作目录登记、采集频率和启停管理。Vault 初始化后通过一个向导确认已登记设备，也可将已连接的 Vault 指向新目录 |
| [GithubDeliverySettings.tsx](../../apps/web/src/features/settings/GithubDeliverySettings.tsx) | `/settings/operation` | 分页读取账号下的仓库。全部可写或逐项勾选，分别允许发起 PR 和合并到 main。选择一个当前仓库，合并前核对 PR 和提交 |
| [MarkdownWorkspacePanel.tsx](../../apps/web/src/components/MarkdownWorkspacePanel.tsx) & [ThreeWayDiffViewer.tsx](../../apps/web/src/components/ThreeWayDiffViewer.tsx) | `KnowledgePage` 与 `StandardsPage` | 无需 Obsidian 直接新建/编辑 `.md` 原稿、全文检索、提示 SHA-256 `409` 并发冲突并执行三方 Diff 比对与合并 |
| [WorkWhySection.tsx](../../apps/web/src/components/WorkWhySection.tsx) | `WorkDetail` | 按需展开执行步骤与事件。额度不足时说明处理方法，不直接展示服务商原始错误 |
| [SpendSummaryCard.tsx](../../apps/web/src/components/SpendSummaryCard.tsx) | `StatsPage` | 展示全期模型用量及最近调用状态，读取失败可重试。统计时段仅控制活动指标，未知值用破折号 |

## 3. API 客户端与双语字体约定

- 注册接口的名称和响应类型由 `resources.ts` 推导。`ApiClient` 按契约校验响应并验证授权范围，`useScopedSnapshot` 缓存按权限隔离的原始快照。每个观察者用 `select` 独立解析，防止知识与资料页共享不同形状的 `listVaults` 结果，或飞书和委托互相覆盖 `getSession` 字段。事件流和工作交付各用独立读取路径。
- 系统页使用 `useSettingsInspection` 管理诊断检查结果、进行中状态及错误。执行和运行设置已移除重复的手动检查。
- [client.ts](../../apps/web/src/api/client.ts) 封装 AI 设置、Markdown 目录与原稿、工作因果链和支出接口。原稿请求携带打开时的目录，目录变化时编辑器保留草稿。
- 中英双语包分别位于 `apps/web/src/i18n/zh.json` 与 `en.json`；内置本地 font 资产（`Inter`、`Noto Sans SC`）与 `T14` 视觉锁定兼容。
- 已认证工作台会加载账户语言和动效偏好。多窗口更新时仅重提用户实际更改的字段，保留其他窗口已保存的偏好。

参见：[零阻断启动、Web 引导与热生效配置](../concepts/zero-block-onboarding.md)、[工程不变量、锁定资产与编码红线](../operations/invariants-and-guardrails.md)。
