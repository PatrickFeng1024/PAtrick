---
title: "安全、信任边界与无虚拟机门禁"
category: concepts
updated: 2026-12-31
sources:
  - desktop/v3/learning.mjs
  - desktop/v3/projects.mjs
  - desktop/v3/learning-consent.mjs
  - desktop/v3/learning-receipts.mjs
  - desktop/v3/test/v3312-postposed.test.mjs
  - desktop/v3/test/v3311-additive.test.mjs
  - desktop/v3/test/v3311-policy.test.mjs
  - desktop/v3/test/v331-associate.test.mjs
  - desktop/v3/learning-identifiers.mjs
  - desktop/v3/learning-deadline.mjs
  - desktop/v3/LearningRange.jsx
  - desktop/v3/cognitive-index.mjs
  - desktop/v3/cognitive-store.mjs
  - desktop/v3/learning-pipeline.mjs
  - desktop/v3/learning-metrics.mjs
  - desktop/v3/question-router.mjs
  - desktop/v3/native-chat.mjs
  - desktop/v3/chat-flow.mjs
  - desktop/v3/learning-contract.mjs
  - desktop/v3/learning-statements.mjs
  - desktop/v3/episode-consolidator.mjs
  - desktop/v3/judgment.mjs
  - desktop/v3/learning-units.mjs
  - desktop/v3/learning-comparison.mjs
  - desktop/v3/learning-scanner.mjs
  - desktop/v3/learning-association.mjs
  - desktop/v3/learning-providers.mjs
  - desktop/v3/transcript-scanner.mjs
  - desktop/v3/learning-privacy.mjs
  - desktop/v3/learning-access.mjs
  - desktop/v3/test/learning-privacy.test.mjs
  - docs/plans/PAtrick技术设计-V3.3.md
  - packages/integrations/sources/suggestions.ts
  - apps/service/src/routes/github-merge.ts
  - apps/service/src/routes/workspace-settings.ts
  - apps/service/src/settings/delivery.ts
  - packages/domain/src/delegation.ts
  - apps/service/src/routes/sources.ts
  - apps/web/src/features/collection/githubInput.ts
  - apps/web/src/components/AiSetupCard.tsx
  - apps/service/src/local-setup.ts
  - apps/service/src/feishu-chat.ts
  - packages/integrations/feishu/ws-receiver.ts
  - packages/integrations/feishu/live-adapter.ts
  - apps/service/src/local-runtime.ts
  - tests/unit/feishu-probe.test.ts
  - apps/service/src/auth.ts
  - apps/service/src/routes/setup.ts
  - apps/service/src/settings/builtin.ts
  - packages/integrations/vault/connection.ts
  - apps/service/src/routes/http.ts
  - apps/service/src/routes/command-receipts.ts
  - packages/integrations/sources/registry.ts
  - packages/storage/src/markdown-store.ts
  - packages/host/src/connector-credentials.ts
  - deploy/lib/deployment-templates.mjs
  - scripts/pack-release.mjs
  - docs/plans/PAtrick无虚拟机与安装阶段依赖管理-技术设计.md
tags: [security, auth, credentials, zero-vm, origin]
---

# 安全、信任边界与无虚拟机门禁

**3.3.3 复核**　完整性、类别和适用条件分别核对。每页都明确支持了本项，才允许它参与旧证据的冲突或替换裁决。3.3.1、3.3.2 的已确认关联按原摘要和原权限只读核验。待定关联不补权。新提议若需要重新分析旧协议证据，原话不自动重发，本机只搁置受影响的提议。

**3.3.2 本机回看**　隐私代号在同一原句内按位置还原，禁止由模型指定指针或跨回答查表。已确认的旧版证据仅按原许可和范围核对。查看不重排任务、不恢复撤回权限。来源单独变化时位置保留且无正文，换号或授权变化拒绝整页。在途结果及已显示的原话均失效。

**3.3.1 发送与恢复**　未核实作者和无关助手发言不得进入学习请求。确认时固定处理协议，旧授权不能用于新版重放。无法确认是否送达时保留来源摘要，即使换账号、取消、重启和重新选取也不可重发。补关联复用原批次的语义复核，在本机重新判定归属和写入资格，不授予引用或任何额外操作。

**桌面 V3.3 后台学习**　[隐私检查](../../desktop/v3/learning-privacy.mjs)在提取、复核及旧证据重放前运行。有明确边界的联系方式等按请求使用随机密钥生成 HMAC 代号，只允许对当前回答中的唯一位置进行还原。审批、凭据及无法安全拆分的内容不交给模型。用户主动发送的会话仍按原生协议。详见[桌面学习设计](../../docs/plans/PAtrick技术设计-V3.3.md)。

本机运行时为飞书原生传输启用 `localProxyDns`。只有 `open.feishu.cn` 且所有 IPv4 答案均落在 `198.18.0.0/15` 时允许本机代理映射。混入公网、回环或私网地址时拒绝。固定目标 IP、端口 443、TLS 根证书和域名验证继续生效，校验对端后才能取用请求体。其他主机和默认传输不启用此例外。

输入仓库令牌通过 `POST /api/v1/sources/credentials` 暂存十分钟。令牌前后空白会被去除，内部空白和控制字符在提交前被拒绝。预览错误只传受控原因，不能通过 GitHub 404 推断私有仓库是否存在。仅选择 `.` 可明确批准根目录，路径出错不能自动扩大范围。

回答、编辑和标准路由在写入新命令回执的事务中重新解析资源所属域，复查权限和恢复状态。同一调用者重复使用请求键时核对指纹。采集建议只允许所有者访问。用户确认时核对资料域、当前文件修订和来源版本。飞书私聊回复在认领及实际发送前核对本人绑定、授权版本和恢复状态。原稿扫描发现路径替换时放弃此次变更，保留已提交的索引。

本机状态仅在已有会话中读取，响应禁止缓存。启动判断只返回两个布尔值。表单切换地址或服务商后清空待提交密钥，服务端独立校验已有凭据的地址。首次连接测试失败不会保存该输入。

`feishu` 调用者只获 `consultations.write`。私聊入站和回复出站都校验配对、测试、凭据可用性与授权版本。回复正文仅作纯文本卡片内容。仅本机首次核验通过但缺少企业信息权限时标记 `TENANT_FROM_PAIRING`。此时只允许发起配对，受监督的飞书连接须核对应用、企业、本人私聊、有效配对码及当前凭据版本，事务确认真实企业后才可继续。未核验连接和手工投递的事件不能补全企业身份。

仓库发现接受短期 `cred_*`，也可复用同一账号、域及仓库所有者的已保存交付引用 `conn_*`。请求固定 GitHub 地址且不跟随重定向，发现结果不赋予 PR 写入权。

PAtrick 将**安全默认模式（`hardened`）**与**本机托管回环模式（`local`）**明确区分，同时在打包与准入层强制实施零虚拟机/零容器硬门禁。

## 1. 双配置文件：`local` vs `hardened`

| 维度 | `local`（本机工作台默认） | `hardened`（严格发布/远程门禁基线） |
|---|---|---|
| 监听与绑定检查 | 强制校验 `isLoopbackBindHost(host)`（`127.0.0.1` / `::1` / `localhost`），拒绝绑定外网地址 | Passkey 认证 + Origin 校验 + 严格宿主设备与作用域签名链 |
| 会话来源 | `POST /api/v1/session/local` + 回环 Cookie `patrick_session` | Passkey 登录签发会话与显式 `BrowserAuthority` |
| `/api/v1/setup/*` | 仅当传递本机 `setupContext` 时挂载，且强制 `requireSession` + `assertWriteOrigin` | 不挂载，不影响 `hardened` 任何路由与攻击面 |
| 飞书通道安全 | 不改动核心协议，外部凭证隔离于 `feishu` 目录或 `~/.patrick/secrets/feishu.env` | 同等强制保护 `packages/integrations/feishu/provider-https.ts` |

## 2. 凭据存储与脱敏（Zero Secret Leakage）

GitHub 交付授权绑定到账号、域、凭据引用与配置版本。指定仓库按数字 ID 和完整名称匹配，全部仓库模式仍限制所有者。旧版单仓配置不含合并权限。合并要求域所有者近期认证，复查回执、同仓来源分支、头提交与 `main` 后发送指定 SHA 的写请求，失败不自动重发。停止委托后原执行授权永久保持撤销。重新启用需通过最新版本的确认提案。

- [connector-credentials.ts](../../packages/host/src/connector-credentials.ts)（`ConnectorCredentialStore`）：
  - 在 Web `/setup` 或 `/settings/*` 输入的所有 AI API Key、GitHub PAT 等敏感密钥全部写入 `<dataDir>/credentials/` 下独立 `0600` 权限文件，返回不透明引用 `conn_<hash>`。
  - SQLite 表 `local_runtime_settings` 仅保存非敏感元数据与该引用串，**绝不存明文 Secret**；所有 HTTP GET 返回仅暴露 `has_api_key: boolean`。
  - API 探测按提供商和各自协议的规范化基址复用密钥，拒绝 HTTP 重定向。更换远程地址时会先校验新配置的凭据来源。探测结果返回凭据来源与分类后的诊断。
  - 本地自检脚本 [doctor.mjs](../../scripts/doctor.mjs) 对环境变量仅输出 `set` / `unset`（验证于 `tests/unit/ops-scripts.test.ts`）。

## 3. 路径安全与命令注入防御

本机目录选择接口检查同源与所有者权限，只允许一个活动对话框。固定命令调用 macOS、Windows 或 Linux 系统选择器，参数不包含用户输入。选择结果仍需走保存时的路径校验。

- Markdown 工作区与安装器均使用 `realpathSync` 做目录前缀验证，拒绝符号链接跳出目标目录与 `..` 路径逃逸。
- 本机目录设置写操作校验 Origin 和所有者权限。服务检查路径、读写权限和运行时目录身份。
- 更换 Vault 位置使用可信设置变更。候选目录的物理身份、已登记编辑设备和配置版本参与核验，应用前重验，旧目录原稿保留。
- Vault 发布和草稿保存期间保留原目录绑定。换址时为尚未收录的编辑记录冲突，避免新位置的文件完成旧编辑。
- 外部进程（`local-cli.ts`、`acp-rpc.ts`、`install-deps.mjs`、`build-macos-app.mjs`、`patrick-cli.mjs`）统一采用参数数组调用，禁止 `shell: true` 拼接用户输入。

## 4. 彻底去除虚拟机与容器的准入门禁

根据无虚拟机基线，[deployment-templates.mjs](../../deploy/lib/deployment-templates.mjs) 定义 `isForbiddenVmArtifactPath(path)`：
- 一旦发现 `deploy/lima/`、`scripts/start-executor-vm.mjs`、`Dockerfile*`、`docker-compose*.yml`、`.dockerignore` 或 `lima.yml`：
  - `checkDeploymentRecord` 立刻抛出 `vm/container artifact forbidden: <path>` 阻断准入；
  - [pack-release.mjs](../../scripts/pack-release.mjs) 自动过滤上述违禁文件路径，确保发行包仅包含原生与纯粹 JS/TS/Swift 运行资产。

参见：[工程不变量、锁定资产与编码红线](../operations/invariants-and-guardrails.md)、[SQLite 存储、node:sqlite 与迁移体系](../modules/storage-and-migrations.md)、[服务端路由与运行时装配](../modules/service-http-api.md)。

**3.3.4 手答**　`manualOnly` 由桌面生成，不能申请引用、研究、预测、转交飞书或审批。准备后只允许相同账号、原生会话、权限、模型、目录与设置修订。`discardReply` 仅撤销本机可证明未写入且仍匹配的最后一条关联答复，禁止清除送达不明记录。

**3.3.5 项目证据**　新规则在提议、复核和登记时核验作者、原句、持续性与独立性。未决和旧回执不补签，参考不能用于投票、覆盖或代答。不同对象的留存参数不参与文档语言和清单排序，不能排除重叠时仍需本人选择。无提议计数仅使用已完成批次的无正文回执。

**3.3.6 参考与权限**　复核端不能自报核验成功。缺失、伪造、重叠或歧义的配对不得补证。撤权后不得回读。只读重建 3.3.5 已确认的原版本，拒绝追加新证明。仅供参考的用途随写入操作保留，代答、复用投票和验收均须检查。

明确禁止学习时，整条原话先于分页和脱敏被保留在本机。列表用途以原始行判定，隐私邻项或单独动作字段不能解除限制。

**学习的送达边界**　同一进程可以区分登记意图与实际交出输入，崩溃后遇到未确认意图要保守处理。交出后账号、会话绑定或许可检查失败，仍保留单向来源锁。重试必须匹配宿主在原批次计算的当前待补任务摘要，重查授权并单独确认可能重复消耗。取消、撤回及过期许可不能收回已传出的内容，也不允许迟到响应写入。

**3.3.8 逐项核对**　隐私筛查把一组回车换行视为一次换行，代号、证据和存档仍使用原始字节。私密限制不能从原句剪掉。新的整行补证仅供项目参考，不能用作投票、执行或代答。

**3.3.9 个人资料和拒绝学习**　开始在线分析前提醒本人可能漏识身份或误拦普通内容。资料按一次请求替换，边界不明不发送。仅讨论字段与提供实际值应区分。识别到拒绝留存或外传时阻断整条本人输入，后续独立输入仍遵照原授权。恢复和提交前复查关联问答、授权链与原始范围。已确认的旧回执只作本机核实。旧版未确认操作、错配回执和送达不明均不能自动补交。

**3.3.10 代答的适用范围**　来源真实不保证引文完整。按原操作、原候选及修订在本机核对旧标准。识别到条件遗漏，原件保留、暂停使用，授权与代答都不能依赖这一项或依赖它的自动修订。其余条目仍须正常核对。人工独立更正按新版本使用。缺授权、来源变化、待提交等其他原因仍按原保护规则处理。

**3.3.11**　本人原句的后半项不能由第一项的证据代替。保留意见、引用他人做法、等待决定或截断条件时不应新增。项目参考只有参考用途。原有独立的周报语言与列表排序答案仍须逐条匹配，不能从参考取得权限或支持票。撤回、待关联、编辑、版本和来源验证继续适用。

**3.3.12**　核对“乙也需要……”时仍须保留原话和完整义务。不得把第一项一并填为对象，不得自动补字。脱敏、明确拒绝和旧任务隔离不因说明改变而失效。可选说明只在原消息可安全发送时参与计量。拒绝新说明中的未授权字段或非法头部，逐项保留 3.3.11 原有的补证语义。

**3.3.13**　同批中另一条提议的复核不能证明这条已经核验。新扫描的复核记录绑定任务、提议位置及请求和响应指纹。已确认的旧操作按原协议核对，缺证或对不上停用受影响项，不补发。临时协作至多保留案例，旧错误标准和沿用它的自动版本暂停检索、投票和代答，原稿与个人编辑单独处理。

标识操作与当前取舍的适用范围不明或重合时，由本人决定。证据不完整时不得据此排除潜在冲突。

**3.3.14**　先逐条检查授权与拒绝，再检查个人值。简繁与英文的规范化副本只用于本机判定。原始字节、请求级代号和严格证据校验不变。被拦截的旧案例只返回原因，其他行仍可以翻页。主动发给工作智能体的消息不会被本检查拦截。

仅接受已发布的协议。核实回执时比对原批次的处理端、账号、模型、阶段和指纹。旧版显示标题与正文分离，授权不取决于标题。
