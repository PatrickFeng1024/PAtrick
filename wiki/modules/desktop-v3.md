---
title: "V3 桌面客户端"
category: modules
updated: 2027-01-01
sources:
  - desktop/v3/test/orca-parity.test.mjs
  - desktop/v3/composer.css
  - desktop/v3/chat-reading.css
  - desktop/v3/Composer.jsx
  - desktop/v3/ChatMessage.jsx
  - desktop/v3/ChatActivity.jsx
  - desktop/v3/LiveReply.jsx
  - desktop/v3/ui.jsx
  - desktop/v3/ui.css
  - desktop/v3/locale.mjs
  - docs/requirements/PAtrick产品设计-V3.4.md
  - docs/plans/PAtrick技术设计-V3.4.md
  - desktop/v3/v34-clean-slate.mjs
  - desktop/v3/learning-window.mjs
  - desktop/v3/auto-reply-gate.mjs
  - desktop/v3/V34Panel.jsx
  - desktop/v3/test/v34-adversarial-20.test.mjs
  - desktop/v3/test/v34-eval-gate-t40.test.mjs
  - desktop/v3/test/desktop-v34.mjs
  - docs/plans/PAtrick-V3.3/3.3.14-条件对照与长会话.md
  - desktop/v3/test/diagnose-conditions.mjs
  - desktop/v3/test/fixtures/v3314-conditions.json
  - desktop/v3/learning-consent.mjs
  - desktop/v3/learning-receipts.mjs
  - desktop/v3/test/v331-receipt-writer.mjs
  - desktop/v3/test/v3311-fixture.mjs
  - desktop/v3/test/fixtures/v3311-additive.json
  - desktop/v3/test/fixtures/v3310-scope.json
  - desktop/v3/test/v339-receipts.test.mjs
  - desktop/v3/learning-identifiers.mjs
  - docs/requirements/PAtrick-V3.3/历史学习场景与验收.md
  - docs/plans/PAtrick-V3.3/历史学习实施细节.md
  - desktop/v3/learning-deadline.mjs
  - desktop/v3/test/v336-numbering.test.mjs
  - desktop/v3/test/v336-reference.test.mjs
  - docs/plans/PAtrick-V3.3/历史学习验收.md
  - desktop/v3/test/manual-followup.test.mjs
  - desktop/v3/test/v333-policy.test.mjs
  - desktop/v3/learning-units.mjs
  - desktop/v3/learning-comparison.mjs
  - desktop/v3/test/v332-comparison.test.mjs
  - desktop/v3/test/v332-cases.test.mjs
  - desktop/v3/test/v331-live-trust.test.mjs
  - desktop/v3/learning-association.mjs
  - desktop/v3/test/v331-upgrade.test.mjs
  - desktop/v3/test/v331-path-privacy.test.mjs
  - docs/requirements/PAtrick产品设计-V3.3.md
  - docs/plans/PAtrick技术设计-V3.3.md
  - desktop/v3/learning-contract.mjs
  - desktop/v3/learning-privacy.mjs
  - desktop/v3/test/history-native.test.mjs
  - desktop/v3/test/learning-privacy.test.mjs
  - desktop/v3/test/desktop-v33.mjs
  - desktop/v3/test/v33-source.test.mjs
  - docs/plans/PAtrick-V3.2/实施与验收.md
  - desktop/v3/LearningRange.jsx
  - desktop/v3/cognitive-upgrade.mjs
  - desktop/v3/history-follow.mjs
  - desktop/v3/learning-range.css
  - desktop/v3/test/cognitive-store-perf.test.mjs
  - desktop/v3/test/cognitive-upgrade.test.mjs
  - desktop/v3/test/desktop-v32-composer.mjs
  - desktop/v3/test/desktop-v32.mjs
  - desktop/v3/test/history-follow.test.mjs
  - desktop/v3/test/v32-bench.mjs
  - desktop/v3/test/v32-policy-fixture.mjs
  - desktop/v3/test/v32-policy-live.mjs
  - desktop/v3/test/v32-sessions-live.mjs
  - desktop/v3/episode-consolidator.mjs
  - desktop/v3/learning-access.mjs
  - desktop/v3/learning-live.mjs
  - desktop/v3/learning-metrics.mjs
  - desktop/v3/learning-pipeline.mjs
  - desktop/v3/learning-scanner.mjs
  - desktop/v3/learning-providers.mjs
  - desktop/v3/test/learning-providers.test.mjs
  - desktop/v3/AgentIcon.jsx
  - desktop/v3/test/composer-renderer.test.mjs
  - desktop/v3/codex.png
  - desktop/v3/antigravity.png
  - desktop/v3/question-router.mjs
  - desktop/v3/test/question-router.test.mjs
  - desktop/v3/codex-session.mjs
  - desktop/v3/transcript-scanner.mjs
  - desktop/v3/test/transcript-scanner.test.mjs
  - desktop/v3/cognitive-files.mjs
  - desktop/v3/cognitive-index.mjs
  - desktop/v3/cognitive-ledger.mjs
  - desktop/v3/cognitive-markdown.mjs
  - desktop/v3/cognitive-store.mjs
  - desktop/v3/test/cognitive-markdown.test.mjs
  - desktop/v3/test/cognitive-store.test.mjs
  - desktop/v3/acp-runtime.mjs
  - desktop/v3/jsonl-framer.mjs
  - desktop/v3/test/transport-v32.test.mjs
  - docs/requirements/PAtrick产品设计-V3.2.md
  - docs/requirements/PAtrick-V3.2/README.md
  - docs/plans/PAtrick技术设计-V3.2.md
  - docs/plans/PAtrick技术设计-V3.0.md
  - docs/requirements/PAtrick产品设计-V3.0.md
  - docs/requirements/PAtrick-V3.0/流光P/README.md
  - docs/plans/PAtrick-V3.1/验收.md
  - desktop/v3/test/learning-bench-v31.mjs
  - desktop/v3/test/desktop-decisions.mjs
  - desktop/v3/test/meaning-v31.test.mjs
  - desktop/v3/study-queue.mjs
  - desktop/v3/test/local-pairs.mjs
  - desktop/v3/decisions.mjs
  - docs/plans/PAtrick-V3.1/自动学习技术设计.md
  - desktop/v3/test/fixtures/conversation-timing.mjs
  - desktop/v3/test/desktop-upgrade.mjs
  - desktop/v3/test/journal-bench.mjs
  - desktop/v3/test/fixtures/scenario-agent.mjs
  - desktop/v3/ChatActivity.jsx
  - desktop/v3/test/direct-editor.test.mjs
  - desktop/v3/experience.mjs
  - desktop/v3/test/experience.test.mjs
  - desktop/v3/codex-chat.mjs
  - desktop/v3/test/codex-chat.test.mjs
  - desktop/v3/agy-chat.mjs
  - desktop/v3/test/agy-chat.test.mjs
  - desktop/v3/history-source.mjs
  - desktop/v3/test/history-source.test.mjs
  - desktop/v3/history-study.mjs
  - desktop/v3/test/history-study.test.mjs
  - desktop/v3/test/live-history.mjs
  - desktop/v3/test/live-history-control.mjs
  - desktop/v3/Brand.jsx
  - desktop/v3/brand.css
  - desktop/v3/test/brand.test.mjs
  - desktop/v3/test/desktop-brand.mjs
  - desktop/v3/agent-updates.mjs
  - desktop/v3/test/agent-updates.test.mjs
  - desktop/v3/native-chat.mjs
  - desktop/v3/chat-observe.mjs
  - desktop/v3/test/native-chat.test.mjs
  - desktop/v3/chat-pool.mjs
  - desktop/v3/test/chat-pool.test.mjs
  - desktop/v3/test/journal-views.test.mjs
  - desktop/v3/chat-rpc.mjs
  - desktop/v3/test/chat-rpc.test.mjs
  - desktop/v3/patrick.svg
  - desktop/v3/mac-installer.mjs
  - desktop/v3/test/mac-icons.mjs
  - desktop/v3/test/chat-bench.mjs
  - desktop/v3/test/desktop-composer.mjs
  - desktop/v3/test/composer-state.test.mjs
  - desktop/v3/composer.css
  - desktop/v3/composer-state.mjs
  - desktop/v3/Composer.jsx
  - desktop/v3/test/chat-reading.test.mjs
  - desktop/v3/chat-reading.css
  - desktop/v3/test/dictation.test.mjs
  - desktop/v3/Dictation.swift
  - desktop/v3/dictation.mjs
  - desktop/v3/test/composer-materials.test.mjs
  - desktop/v3/attachments.mjs
  - desktop/v3/test/chat-flow.test.mjs
  - desktop/v3/chat-flow.mjs
  - desktop/v3/LiveReply.jsx
  - desktop/v3/test/acceptance-writable.test.mjs
  - desktop/v3/test/live-writable.mjs
  - desktop/v3/test/acceptance-transcript.test.mjs
  - desktop/v3/transcript.mjs
  - desktop/v3/Markdown.jsx
  - desktop/v3/ChatMessage.jsx
  - desktop/v3/test/acceptance-defaults.test.mjs
  - desktop/v3/test/desktop-defaults.mjs
  - desktop/v3/test/fixtures/standards-any.mjs
  - desktop/v3/test/codex-search.test.mjs
  - desktop/v3/test/agy-search.test.mjs
  - desktop/v3/test/acceptance-internet.test.mjs
  - desktop/v3/test/acceptance-general.test.mjs
  - desktop/v3/test/live-internet.mjs
  - desktop/v3/internet.mjs
  - desktop/v3/judgment.mjs
  - desktop/v3/test/fixtures/report-judgment.json
  - desktop/v3/test/fixtures/history-codex.mjs
  - desktop/v3/test/fixtures/standard-session.mjs
  - desktop/v3/test/fixtures/compare-retrieval.json
  - desktop/v3/test/fixtures/live-learning-env.mjs
  - desktop/v3/test/fixtures/live-learning.mjs
  - desktop/v3/test/fixtures/live-learning-cli.mjs
  - desktop/v3/test/fixtures/history.mjs
  - desktop/v3/test/desktop-acceptance-history.mjs
  - desktop/v3/test/acceptance-judgment.test.mjs
  - desktop/v3/test/desktop-acceptance-live-learning.mjs
  - desktop/v3/test/acceptance-research.test.mjs
  - desktop/v3/test/acceptance-live-learning.test.mjs
  - desktop/v3/test/live-research.mjs
  - desktop/v3/test/acceptance-history.test.mjs
  - desktop/v3/research.mjs
  - desktop/v3/test/startup.test.mjs
  - desktop/v3/test/agy-index-fixture.mjs
  - desktop/v3/test/desktop-agy-history.mjs
  - desktop/v3/test/agy-history.test.mjs
  - desktop/v3/agy-history.mjs
  - desktop/v3/ACCEPTANCE.md
  - desktop/v3/test/desktop-scenarios.mjs
  - desktop/v3/test/desktop-feishu.mjs
  - desktop/v3/test/desktop-independent.mjs
  - desktop/v3/test/locale.test.mjs
  - desktop/v3/locale.mjs
  - desktop/v3/test/budget.test.mjs
  - desktop/v3/budget.mjs
  - desktop/v3/test/workspace.test.mjs
  - desktop/v3/test/desktop-move.mjs
  - desktop/v3/workspace.mjs
  - desktop/v3/test/live-reply.mjs
  - desktop/v3/test/recovery.test.mjs
  - desktop/v3/test/live-files.mjs
  - desktop/v3/test/desktop-scale.mjs
  - desktop/v3/test/bridge.test.mjs
  - desktop/v3/standard-bridge.mjs
  - desktop/v3/test/patches.test.mjs
  - desktop/v3/patches.mjs
  - desktop/v3/test/desktop-learning.mjs
  - desktop/v3/test/desktop-flows.mjs
  - desktop/v3/test/desktop-live.mjs
  - desktop/v3/pack.mjs
  - desktop/v3/test/agy.test.mjs
  - desktop/v3/agy.mjs
  - desktop/v3/test/feishu.test.mjs
  - desktop/v3/feishu.mjs
  - desktop/v3/Feishu.jsx
  - desktop/v3/test/twin.test.mjs
  - desktop/v3/Twin.jsx
  - desktop/v3/twin.mjs
  - desktop/v3/twin.css
  - desktop/v3/test/learning.test.mjs
  - desktop/v3/learning.mjs
  - desktop/v3/Learning.jsx
  - desktop/v3/learning.css
  - desktop/v3/test/delivery.test.mjs
  - desktop/v3/review.mjs
  - desktop/v3/delivery.mjs
  - desktop/v3/test/workflow.test.mjs
  - desktop/v3/workflow.mjs
  - desktop/v3/test/codex.test.mjs
  - desktop/v3/codex.mjs
  - desktop/v3/test/desktop-smoke.mjs
  - desktop/v3/test/routing.test.mjs
  - desktop/v3/routing.mjs
  - desktop/v3/test/projects.test.mjs
  - desktop/v3/projects.mjs
  - desktop/v3/test/store.test.mjs
  - desktop/v3/writer.mjs
  - desktop/v3/journal.mjs
  - desktop/v3/test/policy.test.mjs
  - desktop/v3/main.mjs
  - desktop/v3/policy.mjs
  - desktop/v3/build.mjs
  - desktop/v3/runtime.mjs
  - desktop/v3/package.json
  - desktop/v3/package-lock.json
  - desktop/v3/ui.css
  - desktop/v3/ui.jsx
  - desktop/v3/preload.mjs
  - desktop/v3/index.html
tags: [desktop, electron, v3]
---

# V3 桌面客户端

**V3.4（T31–T40，版本 `3.4.0`）**　在 `desktop/v3` 实施无旧版兼容架构，生产数据目录切至同级 `<appData>/PAtrick-v3.4`（保护 V3.3 实包不受 `UNKNOWN_WORKSPACE_DATA` 影响；测试保留 `PATRICK_V3_HOME`/`PATRICK_V34_HOME`）。复用现有 `events.db`（`DELETE` 独占模式、`fullfsync`、`secure_delete`、`recursive_triggers=ON`、`foreign_keys=ON`），0 新建数据库文件，新增 5 张 `STRICT` 表并经 `writer.mjs` 的 `v34Rpc` 与 `journal.mjs` 的 `db.v34()` 串行提交。核心逻辑收敛于 3 个零 `electron` 模块：

- [`v34-clean-slate.mjs`](../../desktop/v3/v34-clean-slate.mjs)：`V34_DDL`、严格 JSON/JCS、HMAC-SHA256 连续防篡改审计链与锚点（`audit_anchor`，密钥仅于解锁后读取 `twin-private/v34-audit-hmac.key`）、只读 `O_RDONLY|O_NOFOLLOW` 导入旧版禁学清单、原子 Markdown 镜像（`mirror_hash` 检测手工改动）。
- [`learning-window.mjs`](../../desktop/v3/learning-window.mjs)：三元字节预算、精确线上报文计量、头中尾 3×104-bit 三哨兵（防静默截断）、`175,000 B → 32,768 B` 半减与 Stage 2 批缩放（`15→8→4→1`）、`c=1/c=3` AIMD 并发调度、OAuth 单飞与独立 5h `20%` / 周 `5%` 配额门槛、睡眠唤醒不自动恢复。
- [`auto-reply-gate.mjs`](../../desktop/v3/auto-reply-gate.mjs)：6 步无环线性网关、`ENABLE_HIGH_RISK_AUTO_REPLY = false`（代码锁死）、8 项权限分类矩阵（APFS 小写/NFC/无软链、云盘/同步空间、Python/Node 删除、邮件/计费/FX 等）、密钥输出与间接外泄防护、`only_once` JCS 参数摘要与 `generation_epoch` 防重放。

UI 通过 [`V34Panel.jsx`](../../desktop/v3/V34Panel.jsx) 在 `Learning.jsx` 挂载禁学确认门控（含四项同意告知与「跳过，直接开工」离线直达）、在 `Twin.jsx` 挂载 Mode A/B 切换与 8 项权限/审计校验导出清理面板。`codex-chat.mjs`/`agy-chat.mjs` 以不可枚举属性附加 `toolKind` 与 `sourceClass` 供 `native-chat.mjs` 同步锁定污点，`question-router.mjs` 在 `saveWithAttachments` 之前执行 6 步网关。已退役 `learning-statements.mjs`（1,941 行）及 30 个旧版词法否决测试。因 `AgentIcon.jsx` 使用 `Uint8Array.fromBase64`，`desktop/v3/package.json` 的 `test` 与 `test:acceptance` 统一以 `ELECTRON_RUN_AS_NODE=1 electron --test --test-concurrency=4 --test-timeout=45000` 运行（`attachments.mjs` 仅在 `process.type === "browser"` 时调用 `nativeImage`；`history-source.test.mjs` 与 `fixtures/history.mjs` 透传 `ELECTRON_RUN_AS_NODE`）。验收脚本见 `test/v34-adversarial-20.test.mjs`（T39 20 项对抗 + 40 会话隐私回归）、`test/v34-eval-gate-t40.test.mjs`（T40 四项门禁）与 `test/desktop-v34.mjs`（Playwright E2E）。

**对话定位**　回到底部按钮的占位与负边距使用同一个高度，按钮切换时滚动区高度不变。实包测试比较含小数的边界框，并保留悬停前后逐像素核对。

**Mac 安装包**　构建时用锁定的 Electron 依赖所附清单验证相同版本与架构的 ZIP，缺少对应摘要即中止。已缓存正确的 ZIP 时无需联网另取清单。首次下载运行时仍需网络。

**3.3.3 条件归属**　认证服务超时只重试确认未放行的学习页。耗尽后单独恢复，保留其他页的限额与警告。提取可以分页，核对必须包含完整的本人输入或仅保留案例。转述和本人否认不能改变旧标准。原生复核按完整输入核对连续引文。遇到重复文字，由本机核验选中次序。每页都需判定该项可以独立成立，才允许它改变原标准。相邻条件经核对只约束其他对象时，完整的长期项目规则可用于原项目参考。不可验证的条件不用于自动发送。当次本人要求优先。

**3.3.2 连续引文**　先检查完整输入，再分配[原文编号](../../desktop/v3/learning-units.mjs)。原生分析端只选同一回答内的首尾编号，宿主将它们对应到真实字节并核验限定。一次最多 6 个本人输入片段。复核区分是否完整与归属，未绑定项目不能取得使用权限。[比较旧依据](../../desktop/v3/learning-comparison.mjs)按条目生效范围进行。撤回、过期和已拒绝的内容不能支持新判断。

**3.3.1 项目判断**　项目用途和产品默认行为分别归入项目记忆与标准。普通执行指令只计检查。项目型表达须在两次判读中语义一致。已通过原批次复核、唯一缺项为目录归属时暂存为待关联案例。[补关联](../../desktop/v3/learning-association.mjs)只在本机核实来源、精确根目录身份、现有条目和批次有效性，沿用原贡献日志提交。登记目录不能触发额外模型调用，目录移交不能转移原判断。

**V3.3 历史学习**　[产品流程](../../docs/requirements/PAtrick产品设计-V3.3.md)和[实现边界](../../docs/plans/PAtrick技术设计-V3.3.md)覆盖当前与归档。读取来源元数据后，由本机将目录身份与项目匹配。仅本人、有明确范围及持续意图的完整语句才可形成生效判断。推断还须满足跨工作独立性、条件、方向及对应交付证据。以决定为单位校验回执，未关联的整体验收不计入。

后台提取与复核用[同一隐私模块](../../desktop/v3/learning-privacy.mjs)处理，临时代号逐请求更换，复核页进度不依赖随机代号。设置中的输入、提议和会话分别计数。`learningTask({action: "cases", batchId, offset})` 每次最多按原授权回读 8 条本地案例。操作不传任意定位符，撤回后不能再次读取。工作学习引用早前证据须额外选择并验证既有许可。

在 `desktop/v3` 运行 `npm test` 及 `npm run test:learning:ui` 检查合成样本和界面。真实对照需另行授权和独立资料目录，不将原话、代号或定位符纳入仓库。

**V3.2 · 原生对话与个人判断**

[V3.2 产品设计](../../docs/requirements/PAtrick产品设计-V3.2.md)与[原型路径](../../docs/requirements/PAtrick-V3.2/README.md)展示首次学习、对话内决定和本地分身。首次可选最近 50、100 或全部会话，分开约定来源、在线处理方与后续引用。图标和名称一起标明实际执行者。

[V3.2 技术设计与实施计划](../../docs/plans/PAtrick技术设计-V3.2.md)分成两条实施路径。以下为目标行为，实施情况按任务单列。

- **对话与执行（T1–T4）**　常驻编辑器分开保存当前答案与下一条草稿。原题回原会话，排队项绑定提交时的配置。桌面与飞书按同一问题版本竞争首答。缺少标准且确有取舍时保留联网调研和两种方案的利弊，工具审批始终单独处理。
- **学习与存储（T5–T7）**　归并历史、归档和实时事件，先恢复案例，再逐条对照旧例与反例。明确标准可直接生效，推断标准需要独立选择与交付证据。个人原文保存在 Markdown，复用 events.db 记录进度与依赖，内存全文索引可重建。失效先隔离，再重算。
- **范围与速度（T6–T8）**　按冻结会话名单结算。后台以一个获准账号串行提取和核对，最多两个本机读取、一个写入。无可靠速度先测算，按剩余片段与核对请求估时，等待额度不倒计时。见[调用与调度](../../docs/plans/PAtrick技术设计-V3.2.md#learning-models)。
- **迁移与验收（T8）**　原有授权、结果核对与回归在替代路径验证前保留。验收区分合成结构测试、真实模型语义测试、获准本人样本和 Mac 实包，不能用问答恢复率代替判断准确率。

**V3.2 实施记录**

- **T1 双向传输与会话能力**　JSONL 使用严格字节分帧。写队列不超过 16 MiB，反向请求可独立处理。取消不再派发排队消息，退出限时排空，能力按实际回执提供。

- **T5 分域 Markdown、版本检索和写入恢复**　正文按主题保存，写入经版本和摘要核对。按来源和批次撤回时沿证据关系失效，分享与代答另行核验接收端和授权。

- **T6 当前与归档会话的统一读取**　统计时只读元数据，确认后按冻结顺序分段核对，新增、归档别名、坏行与无日期会话分别处理。两个来源合计最多两个并行读取，同账号串行。

- **T2 双端原生会话、派发和故障恢复**　启动前核对账号、目录、图片和模型能力，锁定队列配置。发送状态未知时不自动重发，隔离分析在确认会话身份后才允许读取输入。

- **T3 原题路由、调研与交付证据**　识别业务问题与真实权限审批，按题目版本和接收账号核对授权。前台判断限时，线上调研按授权取证，人工完成与可验证验收分别记录。

- **T4 输入框交互、原文消息与跨端首答**　编辑器跟随能力展示附件、模型、听写和发送状态，保留原题与草稿。桌面和飞书按同一版本抢答，工具审批和复合表单留在桌面。

- **T7 两阶段提取、核对与可撤回学习**　提取与核对按不同模型和授权分开执行。后台在线调用串行，前台判断优先。按会话、事件和候选记录进度，支持断点恢复、撤回依赖重算和逐工作授权。

- **T8 分身与学习界面、旧资料升级和整包验收**　首次启动按来源和范围分步授权，分身可查看 Markdown、版本与案例原话。迁移按范围核对并保留原件，撤回不会复活旧授权。交付和答复回执在同一版本结清。增加双端合成问答回归、会话、输入框和容量验收脚本。

- **T8.1 区分原文操作的鼠标与键盘焦点**　键盘可逐项查看原文，鼠标关闭原文并离开后收起操作栏，Esc 只关闭当前浮层。整包验证同时检查两种交互。

- **T8.2 减少跨项目检索的目录解析开销**　保留各级目录的身份检查，创建目录前核对父路径，访问前统一解析完整路径。替换祖先目录或改成链接后拒绝读写。

- **T8.3 保留原生路径诊断入口**　容量测试的额外诊断同时记录 realpathSync 与其 native 方法，计时轮次不插入探针。

- **T8.4 实施与验收记录**　[验收结果](../../docs/plans/PAtrick-V3.2/实施与验收.md)按任务标明代码、合成回放、真实模型与本机容量对照，保留未验清单。

**V3.1 · 自动学习设计**

[设计与评审](../../docs/plans/PAtrick-V3.1/自动学习技术设计.md)记录 13 个归档会话的脱敏结构验证。提取题目、确认本人选择、获得长期依据分别计数。已发布 Preview 11 的规则见下。

**V3.1 T1 · 本机问答定位**

只有新批次明确开启 context 时才在本机恢复相邻问答。跨页只记来源锚点并重读，问答正文不进入序列化状态。可在桌面目录设置 PATRICK_READ_ARCHIVED_PAIRS=1 和 PATRICK_HISTORY_CUTOFF（ISO 时间）后执行 node test/local-pairs.mjs，只输出归档统计。

**V3.1 T2 · 可恢复归纳**

稳定按会话轮流排序，默认每区归纳 24 个后保留其余定位。扩展授权或全量授权后每批最多 6 条、8 KiB。暂时失败退避，三次失败或配额不足暂停。重启继续，撤回清队。发送前与发布前分别按页复核。

**V3.1 T3 · 区分历史案例、默认值与条件标准**

通过 history.inspect 在本机重新核实题目与本人原答。自然语言邻接只存候选，权限请求不能产生标准。已提交的本人项目长期默认选择需有条件、题目版本和选中内容，失去依据即停用。明确更正优先独立核对。首次自动写入先登记日志，再独占创建原稿。按报表周期补充同义匹配，先检查权限、范围与例外。

**V3.1 T3 补测 · 本人表达复核**

提取、排序与回读共享职责分类依据。包含产品名的本人职责可以归到个人事实，要求发一份报告、转发提示或拒绝记忆的语句不能成为偏好。带短时例外前缀与中文引号的汇报结构保留长期部分的原字节位置。

**V3.1 T4 · 学习授权与回查**

桌面包版本 3.1.0。启动和设置的学习入口将本机原题读取、在线归纳和额外批次预算分开，切换来源清空选择。任务展示读取、配对、排队、发送、返回和生效情况，区分故障恢复与扩大授权。点击后按原始位置回读问答，关卡片或撤权后清除临时内容。新增实包脚本随 `test:acceptance:app` 执行。

**V3.1 T5 性能复核 · 首次写入共用来源回执**

首次创建条目先落日志，来源任务成功后才可引用。利用该回执省去每条额外的完成事件。只接受同一来源、第一版、同一内容与主题的未确认重放。用独立日志对比 Preview 11 和 3.1，同页 24 条的读取数为 49 和 9，两版均 36 个日志事件、4 批、24 条生效。单次故障恢复、手动修改及删除有回归测试。

**V3.1 T5 · 分支验收**

[验收记录](../../docs/plans/PAtrick-V3.1/验收.md)包含只读核对、两端合成控制组、单元和集成、15 组实包脚本、旧版升级与性能复测。13 个目标会话的 240 条字母回复中，239 条能定位选项并在原位置复读一致。余下 1 条只确认存在先前消息，不自动补全。性能改善有实测边界，缺乏个人盲评时保持自然语言选择仅供核对。

**V3.1 · 首页侧栏对齐**

Mac 的 `hiddenInset` 窗口在侧栏顶部留 38 px 给系统按钮，其他平台保留 15 px。仅侧栏的 49 px 图片沿丝带 P 的外轮廓与内孔显示，保留流光、角标和键盘焦点。首次授权和系统图标仍用完整母版。已完成工作与项目行共用左侧图标列。用 `node test/desktop-brand.mjs` 核对透明边缘、内孔和动效，用 `node test/desktop-smoke.mjs` 核对实包布局和展开状态。

**Preview 11 · 从现有和归档会话中学习**

- **授权**　首次启动或在「设置 → 学习」勾选来源只核对账号或资料库。点「允许并在后台学习」才分开读取现有和归档会话，默认仅在本机整理。手动导入只供核对，收录须本人重新陈述。
- **Codex**　只读当前账号在授权前完成的轮次，排除授权当秒。仅保留完整的用户纯文本消息，每条最多 8 KiB。修订号缺失或会话尾部变动时，独立读取两次核对已完成部分。遇到超过 16 MiB 的回复，读完该帧后缩小页长重试，复核时沿用同一分页边界。缺少完成时间或单轮仍超限时记录缺口，不影响其他可核对的轮次。
- **Antigravity**　核对 CLI 和桌面端 v3 索引的归属、权限与版本，跳过链接文件和日志未合并的库。只在内存快照中核对授权前已结束的本机顶层会话，按时间、步序与 UTF-8 字节位置提取用户原话。仅补读能定位的缺口。
- **在线归纳**　另选各自的原智能体或指定一端，只发送筛选过的本人片段。Antigravity 自动收录或外发前须确认索引中的用户发言均出自本人，共享设备请勿勾选。每个来源的现有和归档分区各选至多 24 条，每批最多 6 条、合计 8 KiB。中间摘录 24 小时后过期。
- **来源复核**　处理方只标记个人事实、偏好、项目约定或判断标准。发送前和采纳前按会话、轮次和消息回读，核对整条消息的摘要和指定字节范围内的原句。失败时跳过并计入「来源待复核」。已自动收录的条目可通过 `history` 的 `verify` 操作复核，失败时该依据失效。
- **范围与引用**　仅明确跨项目的表述可自动归入全局。按真实路径、设备号和 inode 的摘要匹配项目根目录，无法唯一匹配时显示「来源目录 · 待关联项目」。确实没有目录信息的片段默认保留为候选。仅当整批缺少目录的历史属于同一项目时，可在授权前指定该项目。回读时再检查项目版本，不覆盖已知目录。后续引用须另行勾选，限所选处理方和适用范围内的生效条目。对话「本地匹配」仅供查看，发送时保留原文。
- **撤回**　在分身展开「学习依据」查看来源状态。在对应分区确认「撤回本批」会清除待处理片段，停用失去依据的自动条目。手动确认、本人改写或另有依据的条目可保留。可在分身点「忘记」移除所有版本。已发出的片段无法收回。
- **回归**　[验收记录](../../desktop/v3/ACCEPTANCE.md) 区分默认离线回归、双端合成对照与授权后的真实会话实包测试。只保存汇总，不提交本机历史、候选和项目路径。

**P10-T11**　记录双端真实对话、公开调研、标准代答、原件不变、Preview 9 覆盖升级和签名。区分实包计时和热读，列出真实租户、盲评、平台和性能的未验范围。

**P10-T11h**　在两份独立的实包配置中各采样 30 个新会话，按帧量出已发送、首个答复、排队和中断。使用隔离的本机协议回显，不把时间归为云端模型速度。

**P10-T11g**　两端实包均在合成项目命中 25 行，代答后只授予指定副本一次工具权限，原目录字节不变。公开调研断言真实来源、三种候选和两个选项。

**P10-T05c**　登录状态子进程退出无法证明已登出。状态探测仅重查一次，仍失败则不启用。已返回的未知身份、实际工作和授权不重试。

**P10-T11f**　在临时目录独立安装两份签名 App，核对原草稿空格、编排、代答偏好、原有 Markdown 的摘要和逐字内容。

**P10-T04b**　重复点击可命中相同原文，换正文或换附件的请求被拒绝。移除队列项后只保留已作废标识，迟到重试不能重新派发。

**P10-T09c**　本人保存与恢复自动核对范围和有效期，保留停用状态，恢复的新版本不继承分享权限。详情区分仅本工作和待认领，并展示证据状态与回执。实测编辑、冲突合并、撤回与冷重启。

**P10-T02b**　基准从上版基线获取实际读写模块，用同一份落盘样本轮换测量工作、条目和学习列表，多轮比较结果顺序及写后失效，独立于实包性能判断。

**P10-T11e**　真实安装包连接隔离的协议替身，验证先查标准、无关标准不拦截三案调研、两项取舍、独立样本、审批、修订、越权拒绝、重启和损坏保护。21 项全部通过。

**P10-T06b**　代答向首答仲裁器提交已落盘的决定代次与问题修订号。实包发现已判为自动的回答仍拿上一轮的版本提交，现已加回归测试核对完整提交参数。

**P10-T06a**　观察到完整答复后先冻结原轮次，再发布下一版本决定。无标准或主题不相关可进入调研，冲突和无法核验的证据不自动裁决。原文工作显式使用空上下文，独立预测不再因字段缺失退出。

**P10-T08d**　补读只跳过同一账号、同一条目且正文一致的已处理证据，原文更正与主动查证仍然回读。

**P10-T11d**　显式启用的实包双端检查使用无目录的临时资料库。核对初始文本、同会话追问、双端交接、交付摘要和冷启动，不导入实际历史。

**P10-T10**　移动端只接受当前工作、版本与轮次的暂停或继续，原生工具授权、送达未明和普通结束状态撤销旧卡。二选一决策仍由主进程仲裁首答。

**P10-T11c**　合成 Codex 服务覆盖原文、连续对话、标准自动使用、本人决定、交付和回执，校验代理代答不作为新的本人选择。

**P10-T03**　项目授权版本改变时立即取消关联的原生请求和临时授权，迟到确认不能复用。仅附件输入可建立草稿，不支持的 Codex 文本附件在发送前原样退回。

**P10-T11b**　实包以合成资料检查现有和归档的只读授权、变更后的补读、作者核实、自动生效、直接输入更正、手工 Markdown 冲突、停用和撤回。

**P10-T11a**　实包验证五栏、双端独立版本状态、关闭后保留草稿、对话排队、停止、附件、听写取消与断网飞书配对。以保存完成后的界面状态核对新修订。

**P10-T06**　新工作从输入框直接发送，按工作保存草稿、滚动和排队状态。原生对话保留输入、正文与附件独立来源。权限必须本人单次选择，未知送达不复投，旧工作继续使用原流程。

**P10-T08c**　勾选来源只核对账号或本机资料库，按来源隔离失败与迟到结果。授权后展示记忆、标准、修订、冲突和缺失原因，能定位的记录可单独补读。

**P10-T08b**　将可核实的本人表达归入合适的范围，自动整理记忆和标准。保留选择版本、交付证据和反例，局部补读与撤回按授权版本生效，作者或范围不明时保留待核对。

**P10-T05a**　前台 Codex 以 App Server 原生线程接收输入，隔离早到回显和迟到工具事件，停止按实际轮次执行，身份或模型不符不续投。

**P10-T05b**　Antigravity 通过原生 ACP 逐轮收发原文，核实模型与权限，恢复时隔离回放。停止须等提示和工具退出，断线不重投。

**P10-T09b**　设置统一为偏好、编排、智能体、聊天、学习，去掉同名标题和手动检查按钮。进入智能体页并发核对版本，区分未知、离线与版本差异，预加载桥去除 Electron 的异常前缀。

**P10-T08a**　Codex 独立只读会话核验账号与修订，区分协议、安装和超时。Antigravity 分开检查索引，保留可核验的完整轮次和缺口定位。

**P10-T01a**　统一首启、侧栏、安装包与运行图标，校验母版摘要和十档像素，保留可中断动效和减少动态效果选项。

**P10-T09a**　版本查询合并同一渠道进行中的请求，五分钟内复用成功结果。失败保留时间戳并允许下次重试，更新说明只打开两个固定官方地址。

**P10-T07**　原生问答只结束一轮。无写目标的验收绑定正文版本，返工沿原线程发送，已替换的验收单不可批准。原件写回仍须明确确认。

**P10-T04-C2**　原生工作通过 chat 命令登记本人输入与原生会话，先记录写入边界再发送。保留 Preview 9 在途任务。已写出而接收不明时暂停，不能静默重试。原生审批按轮次作废，本人排队优先于自然问句判定。

**P10-T05**　同时至多四个会话，建连即占位。只淘汰空闲且可恢复的会话。工作、模型、身份或副本不符时不能复用。

**P10-T02**　单写 Worker 完成后按工作、项目、学习和条目失效各自缓存。投影冻结，返回列表可独立排序。保留原 SQLite 与修订冲突检查。

**P10-C1**　前台的两端适配器共享逐行 RPC 传输，各会话独占子进程。请求号按方向隔离，断线清理，未知工具默认拒绝。

从 [技术设计](../../docs/plans/PAtrick技术设计-V3.0.md) 出发的新入口。仓库内进入 `desktop/v3`，安装 `npm ci`，运行 `npm start`，测试 `npm test`。下列实现记录不代表实机准入。旧版服务与数据库独立。


- **T01**　新增独立 Electron 入口、单实例和受限预加载桥

- **T02**　单写线程持久化事件、内容引用与偏好，支持版本冲突和只读恢复

- **T03**　按项目分组工作，接入平级目录选择、独立对话与持久草稿

- **T04**　按余量选择主办，核对记忆和分工后首发并冻结计划授权

- **A01**　修复主进程就绪阻塞，增加离线启动、输入区定位与草稿重载实测

- **T05a**　接入 Codex App Server，核对模型、隔离、额度及原文续答

- **A05a**　收紧 Codex 副本和版本校验，补充越界与续答测试

- **T06**　接入已确认的逐步委托、双选决策卡、原文续答和首答冲突裁决

- **T07**　隔离多目录副本、核验成果版本与证据，单独批准写回并记录回执

- **T08**　接入首次来源授权、历史批次、工作回执学习与后台进度

- **T09**　接入分身统计、分层 Markdown 记忆和判断标准、版本评测与来源撤回

- **T10**　接入飞书本人配对、密钥加密、长连接、决策回调和状态回填

- **T05b**　连接隔离的 Antigravity 文本任务、起始额度与模型探测，限制未验证能力

- **T11a**　生成 Mac 本机测试包，按需启用钥匙串并加入真实双端验收脚本

- **A03**　修复跨草稿借用目录、同名目录替换与重启前后状态差异，增加桌面回归用例

- **A05b**　限制 Codex 写入范围，接入 Antigravity 短文本补丁与原文续答

- **A11**　修复既有安装包驱动验证与采集批准演练

- **A10**　支持飞书本人进度查询、无项目草稿、断线恢复与重复消息去重

- **A09**　把适用标准的建议放回原决策卡，隔离评测样本和副本清单

- **T11b**　缩短事件重放与热检索耗时，补齐规模实验和同名文件双端验收

- **A02**　强制中断写入线程并注入磁盘满，验证安装包本体与未知回执保护

- **A06**　实时展示两端输出，撤销授权即中止请求并丢弃迟到片段

- **README-V3**　中英文首页加入真实项目示例、桌面版启动说明和当前限制

- **A05f**　实测两端按原文回复与追问后恢复，限制续答结果格式

- **A02b**　切换个人工作区前关闭写入并核对文件与版本，保留原目录

- **A02c**　按本地容量限制新草稿、学习与副本，保留撤回和恢复通道

- **A03b**　支持中英文界面切换并修复跨标签保存，加入独立验收脚本

- **A10b**　修复实包飞书 SDK 初始化和首次断网提示，验证取消配对时凭据不外泄

- **T11c**　大库先展示已校验标题并锁定写入，修复清空草稿、设置保留、重新拟稿与两次修订后的结束操作

- **A11b**　保留第三方实包回归中的十五个离线场景，验证可见建议不得计作盲评样本

- **A11c**　汇总 Mac 实包、双向交接和第三方复测证据，列明发布前缺口

- **A11d**　核实大库写入与切换耗时，补齐全量安装回归、双向交接终态和重启证据

- **A02d**　修复冷启动容量扫描与设置写入并发时第一份草稿偶发被拒绝的问题

- **A10c**　记录真实飞书单聊配对、回调更新和撤销，核验最新实包与两个项目目录的显示

- **A09c**　确认仅建议范围，将真实盲评、依赖评测的采纳与自动代答列为未验

- **A08d**　授权后只读 Antigravity 本机现有及归档索引并复核用户原文

- **A10d**　恢复飞书授权连接并按实际首答更新跨端决定卡

- **A11e**　并行打开工作列表和校验历史资料，校验完成前禁止操作

- **A10e**　以真实事件库回放飞书抢答、离线答复及重启后唯一续办

- **A10f**　飞书重连跨过验收步骤时仍回填已核对的选项编号及答复来源

- **A11f**　记录真实飞书竞答和 Mac 预览版最终回归，更新中英文试用说明

- **A12**　补齐会话学习、标准代答、三方案比选及持续学习的合成验收与实包回归

- **A13**　联网调研、通用标准代答及独立评测验收

- **A14**　默认开启联网调研与已采纳标准的自动代答，保留用户偏好

- **A15**　按生效标准直接代答，分开展示对话正文与原始回执

- **A16**　在只读和可写工作中按标准代答，精简对话并按需显示消息操作

- **A17**　本地核对明确数量标准，区分审阅失败原因并将本人消息标为蓝色

- **C01**　定义对话工作台并交付可交互 Figma 与六张桌面稿

- **C02**　产品复核明确中断、权限、材料和用量的验收边界

- **C03**　对照 Orca 完成技术设计与三轮复核并采纳 Carbon 的竞态和长流建议

- **T4**　隔离本轮流式增量、停止竞态与 Codex 实报上下文

- **T2**　将一次性文本附件、主办计划模型与副本权限纳入核对和派发

- **T3**　接入 macOS 本机听写并将原生助手和权限说明纳入签名包

- **T1**　投影两端原生回复并完善流式 Markdown、代码复制与附件阅读

- **T5**　实现框内收发、长输入滚动、权限模型菜单、用量环与听写回填

- **T6**　补齐实包回归与基准，修复滚动区底色并记录双端和听写验收

- **Preview 9**　首页和安装包均从 `patrick.svg` 取图。打包时生成 10 个规格，写入磁盘卷和应用签名覆盖的 `PAtrick.icns`。Finder 和运行中的应用读取同一资源，开发环境单独设置 Dock 图标。分发 `.dmg.zip` 保留安装文件的 Finder 属性，保留裸 DMG 和直接解压的应用 ZIP。用 `node test/mac-icons.mjs` 复核。

**3.3.4 中文追问**　完整回复没有现成问题时，`chat-flow.mjs` 识别少量行动问句。`question-router.mjs` 只在桌面保存可选手答，保留普通聊天模式，绕过推送、授权和预测。`composer-state.mjs` 共用草稿与附件，仅显式关联才作答。`native-chat.mjs` 绑定原生会话和设置版本，接收回执后才清空同版草稿。未写入时可在原会话恢复或取消，送达不明不重发。

**3.3.5 项目学习**　提取端逐项选择连续原句，复核端检查完整上下文与持续性。相邻建议不替代当前对象的意愿。项目事实需要现状依据。新收录的复杂要求仅供参考，冲突时不改已有版本。分身标明用途，学习进程汇总获完整回执但无提议的输入。原会话可接手保存时长短问。

**3.3.5 复查**　留存参数按业务对象与属性核对冲突，原句不变。检索时不能因结构助词差异排除同一对象。独立建议和编号共用前提分别核对。

**3.3.6 取证**　提取端按原输入中的连续编号定位。仅在列表可确定且无隐私代号时分离行首序号。本机核实额外复核需要的两个不重叠片段，只保存配对是否成立。新补证和分离序号所得的标准只可新增，写入操作记录其用途。在分身查看原句、编辑和重建索引后均保留限制。详情见[技术设计第 10 节](../../docs/plans/PAtrick技术设计-V3.3.md)。

**3.3.7 等待分析回答**　每次在线提取、复核的准备时限为 90 秒，包含 60 秒预检。核实授权且写下交接意图后，仅在真正放行时开启一次最多 90 秒的回答时间。父信号可提前中止。任务泵与两端各自守住边界，前台及普通工作不变。页结果、审计与推进位置一同写入，耗时样本随后记录。界面区分阶段与待补范围变化。

**3.3.8 编号清单**　只把完整、连续、唯一、无敏感信息的行作为额外边界。先用本人原话否决询问、临时操作、整单限制和同一对象的例外。涉及新增边界时，核对逐字对象和陈述，确认新增参考的限制在关联、编辑和重启后保留。新的提取协议为 3.3.8，3.3.6 与 3.3.7 共用原回执。见[技术设计第 12 节](../../docs/plans/PAtrick技术设计-V3.3.md)。

**3.3.9 识别和再核对**　`learning-identifiers.mjs` 判断本人拒绝、个人资料标签、表单内容与关系线索，`learning-privacy.mjs` 在当前请求内逐值遮盖并校验回复位置。提取和复核各自检查整组后再编号或分页。扫描跨页问答、标题、选项编号及旧证据也适用。无法安全分离的输入留在本机，其他有依据的内容继续。当前协议为 `episode-3.3.9`，保留 3.3.8 的分类说明。授权、混合协议、旧任务恢复与在途写入见[技术设计](../../docs/plans/PAtrick技术设计-V3.3.md)。

**启动预览**　日志超过 4,096 序号并有可展示的工作标题时，写入线程用一次性消息通道等待主进程处理预览，完成后再读原文件核对，才允许清理和写入。拒绝、断开或 30 秒未确认时保持只读。主进程只回是否完成，不传回异常详情。没有预览的启动不等待。

**3.3.10 从判断到用途**　`learning-statements` 读取原句的两侧，检查未结束的引导、共同标题和后置例外。`episode-consolidator` 在准入末尾执行，不能靠收到完整的复核意见放行。对象与陈述验证完整后缀、唯一性、顺序、句界与遗漏否定。用 `episode-3.3.10` 生成新任务。旧协议可验证已确认的资料，不能发新请求。后台按会话统计真实复核，按条目标识统计生效，分别说明条件、补证、分类或冲突。

**3.3.11 追加要求**　只对本版完整的逐项项目要求识别“不只是……还必须……”。检查同句的两个动作和两侧限定。可定位的主体与完整陈述只作补证核对，不从生成内容写 Markdown。复核一致后只能新增项目参考。使用前区分独立操作与同一主题、字段、例外和反例。3.3.10 已确认的回执按原编号、补证与范围规则只读。

**3.3.12 对象在后半句**　当前处理任务对已经符合追加要求条件的首次项目参考，才可能使用更精确的补证说明。对外数据不传开启标志。旧报文和带说明报文各按脱敏后字节数核算，后者仅在有限大小超限时沿用旧报文。项目待关联时仍要逐字核实。原协议 3.3.11 的已确认结果可按当时用途读回，不能沿用旧任务发新请求。参见[技术设计 T25](../../docs/plans/PAtrick技术设计-V3.3.md)。

**旧回执只读核对**　仅为已确认的 3.3.0 扫描任务兼容原格式缺少的范围版本。仍核对授权、来源、各处协议、签名和任务标识。不得据此重发或扩权。

**3.3.13**　按原话的字节范围找到协作句，提议声称长期适用仍要核实。支持在同条消息中分别核对临时许可和具有独立条件的下一句。暂停的原稿继续占用目标，避免后续比较将它当作支持证据或覆盖原稿。统计显示「本批曾生效」，当前可用状态在分身中查看。恢复同一来源的直接写入时，按当时的顺序重建每个复核页的对照条件。

`learning-receipts.mjs` 统一核对原句位置和复核证明，供学习结果恢复、统计和判断使用。只在确认同项目的末句要求与周报语言或具名列表的排序无交集时排除标识操作。原参考不得成为答复依据。

**3.3.14**　学习范围页以不同状态呈现本机完成、获准在线学习与持续追加。检查顺序为授权、作者、整条拒绝、隐私遮盖、逐页提取和复核。升级后 3.3.13 的已确认操作只读恢复，核对同一候选和原协议的回执。旧批不新增发送。

旧版在线整理同样核对协议。暂停中的旧任务不再给出继续或补读入口，可撤回。工作标题在宿主检查全文后才给学习页，不能沿用已截断的文字作为授权。

“报告不得自动外发”有明确操作对象，仅从缺省对象的拒绝检查中排除该动作。原话有拒绝处理本人消息的表述时仍保留整条输入。

**3.3.14 条件诊断**　[新增验收](../../docs/plans/PAtrick-V3.3/3.3.14-条件对照与长会话.md)区分正确的例外、不同对象、短期限时和自相矛盾。测试显式替换历史源和处理端，重启后按案例标识、出处、原话、动作、版本与日志交叉核对。临时项目不连接日常资料库。

**Orca 1:1 对话与输入框对齐**　`desktop/v3` 在保留 PAtrick 决策建议（`需要你决定` 卡片与 `pros`/`cons`/调研依据）、自动代答（`PAtrick 代答` + V3.4 `evaluateAutoReply` 六步门禁）及无建议手答底栏小字提示（`暂无决策建议，需要你直接输入回复`）的前提下，将聊天区和输入区细节与交互对齐 Orca：
- **配色与几何**：中性单色暗/亮表面令牌（暗色用户气泡 `rgb(33, 33, 33)`、亮色 `rgb(240, 240, 240)`，短句自适应宽度不再最小拉伸 `386px`；单色主发送按钮与次级停止按钮，输入框恒定边框无焦点闪烁；保留侧栏 `#d6fc80` 品牌丝带 P 与决策卡暖色底）；`46rem` 对齐列、`32px` 底部滚动渐变遮罩、零高度挂载 `32px` 毛玻璃圆形回到底部按钮（不抢焦点）及多轮对话右侧 `MessageRail`（`role="toolbar"`）快速跳转刻度。
- **消息、代码块与工具折叠**：移除常规助手消息的重复作者头及每段悬浮复制按钮；`24px` 纯图标操作条（复制、滚至顶部、查看原文）在最新已完成助手回复上常显，历史回复与用户消息仅在悬停/聚焦时显露；代码块仅在有语言标记时展示顶栏（含自动换行切换与复制按钮），无标记时悬浮操作；流式文本首帧直出并按 `60ms` 节流保持文本节点选区稳定；工具调用聚合为可展开摘要行（`ToolRun` live shimmer / settled summary），移除多余「执行中」与「已回复，可继续对话」状态栏。
- **阻塞请求与内嵌队列**：纯原生 `permission`（`ApprovalCard`）与 `question`（`QuestionCard` 含单选圆点、`（推荐）` 徽标、`1`–`9` 数字快捷键、`PromptStrip` 折叠条、表单及「输入其他回答…」）在打开时视觉替代输入框位置，通过 `data-dock-hidden="true"` 保持 `<textarea>` DOM 节点与键盘事件不断开；排队消息内嵌贴合输入框顶部，支持展开、行内编辑/保存/取消与立即/中断发送。
- **工具栏三段折叠、快捷键预览与底栏**：`ResizeObserver` + `MutationObserver` 实现完整标签 → `data-compact` 隐文字 → 按 `usage → mic → mode → access → attach` 优先级折入 `Ellipsis`（极窄时 `terminal` 换行）；移除 `.dock-status` 与 `.dock-speaking` 额外横条，录音中在工具栏提供紧凑取消按钮；长按 `Cmd/Ctrl` `150ms` 实时预览主按钮为 `补充本轮` 或 `中断并发送`（高亮队首），`Cmd/Ctrl+Shift+Enter` 立即插队队首；附件为 `56px` 图片缩略图 / `44px` 文件卡片配右上角外凸圆叉；用量环弹窗带进度条与分类明细；`22px` 底部工作区栏支持点击复制目录路径与分支展示。
- 专项回归见 [`orca-parity.test.mjs`](../../desktop/v3/test/orca-parity.test.mjs)。
