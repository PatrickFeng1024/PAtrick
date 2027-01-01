# PAtrick LLM Wiki 维护日志 (`wiki/log.md`)

本文件按 [`skills/llmwiki/SKILL.md`](../skills/llmwiki/SKILL.md) 规范以只增不删方式记录知识库的初始化、摄入、提交同步与健康巡检历史。

---

## [2026-12-07] init | Initialize PAtrick LLM Wiki & Project Skills
- **Scope**: `wiki/index.md`, `wiki/log.md`, `wiki/overview.md`, `skills/llmwiki/SKILL.md`, `skills/patrick-commit/SKILL.md`, `scripts/lint-wiki.mjs`
- **Summary**: Established the Karpathy-pattern three-layer LLM Wiki (`raw sources` -> `wiki/` -> `AGENTS.md` + `skills/`) and automated link/frontmatter/orphan linting.

## [2026-12-07] ingest | Compile PAtrick v2-lite, VM-Free, and Phase 1/2 Onboarding Architecture
- **Scope**: 14 content pages across `wiki/overview.md`, `wiki/concepts/*`, `wiki/modules/*`, `wiki/operations/*`
- **Summary**: Synthesized repository structure (`main` @ `ca02cc4`), v2-lite single-DB `Passes` engine, `node:sqlite` + 29 migrations (`0002`–`0034`), file-first Markdown workspace & 3-way diff, dual-mode `pi-agent-core`/`acp`/`pi-rpc` executors with `QUOTA_EXCEEDED`, L0/L1/L2 zero-block Web onboarding (`/setup` + `/settings/execution`), `install.sh`/`patrick` CLI, macOS Swift MenuBar launcher (`PAtrick.app`/`.dmg`), Node 26 `erasableSyntaxOnly` compatibility, and dual-platform CI rules.

## [2026-12-07] commit-sync | Publish AGENTS.md & Automated Wiki Governance Tests
- **Commit Scope**: `AGENTS.md`, `tests/unit/wiki-and-skills.test.ts`
- **Wiki Updates**: Confirmed all 14 compiled wiki pages align with repository rules and verified `npm run lint:wiki` + `tests/unit/wiki-and-skills.test.ts` enforcement.

## [2026-12-07] commit-sync | Rename PAtrick-commit Skill to patrick-commit
- **Commit Scope**: `skills/patrick-commit/SKILL.md`, `skills/README.md`, `skills/llmwiki/SKILL.md`, `scripts/lint-wiki.mjs`, `tests/unit/wiki-and-skills.test.ts`, `AGENTS.md`, `wiki/`
- **Wiki Updates**: Updated all skill references and links across `AGENTS.md`, `wiki/index.md`, `wiki/overview.md`, `wiki/modules/monorepo-packages.md`, and `wiki/operations/testing-and-ci.md` to `skills/patrick-commit/SKILL.md`.

## [2026-12-07] commit-sync | Fix macOS Directory Watcher E2E Race in source-trigger-e2e
- **Commit Scope**: `apps/service/src/local-runtime.ts`, `tests/integration/source-trigger-e2e.test.ts`
- **Wiki Updates**: Confirmed `wiki/modules/service-http-api.md` and `wiki/operations/testing-and-ci.md` remain accurate; propagated `sourcePollMs` to `createDirectoryWatcher.resyncMs` to prevent 2s timer races in E2E watcher tests on macOS.

## [2026-12-07] commit-sync | Zero-Friction Install, Standalone Bundle, Hardened MenuBar & Self-Healing Onboarding
- **Commit Scope**: `docs/requirements/PAtrick零门槛安装与自愈体验优化-产品设计.md`, `docs/plans/PAtrick零门槛安装与自愈体验优化-技术设计.md`, `scripts/{install-deps.mjs,install.sh,install.ps1,start-patrick.command,start-patrick.bat,build-standalone.mjs,build-macos-app.mjs,install-launchagent.mjs,patrick-cli.mjs,dev-local.mjs,doctor.mjs}`, `apps/service/src/server.ts`, `apps/web/src/components/{AiSetupCard.tsx,setup.css}`, `desktop/macos/{PAtrickMenuBar.swift,README.md}`, `packages/{storage,executor,integrations,domain}/**`, `.github/workflows/release-desktop.yml`, `tests/unit/{zero-friction-install,install-deps,one-click-install,desktop-macos}.test.ts`, `tests/unit/setup-ui.test.tsx`, `AGENTS.md`
- **Wiki Updates**: Updated `wiki/overview.md`, `wiki/concepts/zero-block-onboarding.md`, `wiki/modules/{installer-cli-and-macos-app,service-http-api,storage-and-migrations,web-workbench}.md`, and `wiki/operations/testing-and-ci.md` to document `build:standalone` (zero-`node_modules` closed bundle), `install-deps` deep check + `patrick repair` + cloud-sync warning, strict POSIX `sh` `install.sh` atomic rollback, 4-state `server.ts` repair page, hardened `PAtrickMenuBar.swift` + `--standalone` `.dmg`/`.app`, `install.ps1` / double-click launchers, `AiSetupCard` progressive `<details>` & `runTestAndSaveAi`, and out-of-repo E2E tests.

## [2026-12-09] commit-sync | 修复 AI 探测并支持 Markdown 保存目录

- **范围** `local-setup.ts`、执行器、Markdown 存储、Web 工作资料区与 macOS 菜单栏。
- **Wiki 更新** 记录探测与运行的协议和命令、凭据复用范围、工作区设置路由、索引切换、原稿目录前置条件及回归覆盖。

## [2026-12-10] commit-sync | 设置端到端验收与修复

- **范围** 采集、执行、工作资料、运维、飞书和账户偏好。增加完整设置浏览器回归、Vault 换址和运维集成回归。
- **Wiki 更新** 补充 GitHub 仓库路径与投递配置、可信 Vault 换址、按保存目标运行主机检查、账户偏好的加载和并发保存，以及 CI 的设置流程与固定 Hub 源码准备。

## [2026-12-10] commit-sync | 收敛设置验收与 Darwin 发布校验

- **范围** 设置表单加载断言、macOS 幂等安装用例期限与构建归档中的执行器辅助材料。
- **Wiki 更新** 记录 Darwin 归档的执行器辅助材料校验和发布候选的回归用例。

## [2026-12-10] commit-sync | 验证 Darwin 运行时模块分片

- **范围** Darwin 签名候选归档的模块引用校验以及静态、延迟和不可达分片回归。
- **Wiki 更新** 补充归档模块闭包的验证方式与 CI 覆盖。

## [2026-12-10] commit-sync | 修复 DSH 设置复用并稳定目录监听回归

- **范围** DSH 隔离执行复用原生模型配置和凭据。MCP 方法探查、执行器登录复用和目录监听增加相应回归检查。
- **Wiki 更新** 补充本机 DSH 设置路径、MCP 方法探查和咨询执行验证。

## [2026-12-10] commit-sync | 使用 ESM YAML 解析器构建 Darwin 归档

- **范围** Darwin 受控运行时构建为 YAML 依赖选用 ESM 入口，支持归档解包后的运行时导入测试。
- **Wiki 更新** 记录 Darwin 归档的 YAML 入口和 Node ESM 约束。

## [2026-12-16] commit-sync | 精简调度认领与原稿处理

- **范围** 任务认领、索引重建、三路比较、基准脚本及精简产品和技术方案。
- **Wiki 更新** 记录队列准入前提、重复行回退、复测口径和全仓目标的进展。

## [2026-12-16] commit-sync | 打通指定仓库、飞书本人私聊和网页对话

- **范围** 新增迁移 0035、飞书私聊回复、GitHub 账号仓库发现、网页连续咨询及配套产品与技术设计。
- **Wiki 更新** 同步架构全景、存储与门禁、服务端、工作台、热配置、信任边界、测试矩阵和 AGENTS。

## [2026-12-16] commit-sync | 覆盖飞书调用者最小权限与撤销

- **范围** 启动回归测试纳入飞书，断言重启不会恢复已撤销的咨询权限。
- **Wiki 更新** 补充启动权限的测试矩阵，运行时与工程约束无变更。

## [2026-12-16] commit-sync | 重绘工作台并修复首次连接流程

- **范围** TJ 原型与双文档、共享标志、对话和知识页、配置反馈、启动器轻量查询、浏览器回归与基准。
- **Wiki 更新** 同步架构全景、Web、原稿、服务、启动器、包边界、安全、测试矩阵与 AGENTS。核对锁定资产与导航契约未变。

## [2026-12-16] commit-sync | 内嵌工作台标志以兼容发布清单

- **范围** 将唯一的 SVG 源文件内嵌到前端脚本，增加图标解码与复用回归。现有发行包资产规则不变。
- **Wiki 更新** 修正工作台的资源路径、测试说明及两份设计文档。

## [2026-12-16] commit-sync | 归并执行与接口契约并减少原稿索引写入

- **范围** 共用启动器、后端调用、命令回执、来源更新和契约推导。追加 `0036` 排队规则索引。优化原稿读取、重启核对、批量更新及三路比较，补充两份架构设计和可复现基准。
- **Wiki 更新** 同步概览、调度、模型、原稿、引导、安全、包边界、存储、服务、Web、启动器、测试、工程约束与 AGENTS。保留既有迁移及导航契约。

## [2026-12-17] commit-sync | 按分组显示设置状态并定位 GitHub 采集错误

- **范围** 完成设置设计及 TJ 原型，接通返回、分组导航、逐项验证和远端错误说明。增加采集接口与浏览器回归，保留旧来源、可信变更与 8+6 导航。
- **Wiki 更新** 同步总览、引导、安全、服务、工作台和测试说明。现有工程规则与命令不变。

## [2026-12-17] commit-sync | 区分业务页数据状态并完善原稿、系统与统计

- **范围** 七个业务页和对应 TJ 原型、产品及技术设计。复核设置入口、回执时间、键盘与缩放。对话、旧迁移、导航顺序及权限协议保持不变。
- **Wiki 更新** 同步总览、文件工作区、Web 工作台与测试矩阵。现有工程约束和验证命令仍适用。

## [2026-12-17] commit-sync | 将采集预览与输入分开并衔接键盘操作

- **范围** 对照 TJ 已验证画板调整样本、频率和返回入口，完善暂存结束和来源状态提示，补充窄屏与键盘回归。
- **Wiki 更新** 同步总览、引导、Web 工作台和测试矩阵，保留原确认流程、导航与验证命令。

## [2026-12-17] commit-sync | 简化六组设置，隔离页面快照并恢复已停止的有效委托

- **范围** 预览自动提交令牌、目录选择与复用、自动探测 CLI、仓库范围和 PR 权限、飞书展开、保存勾选、跨页缓存及委托确认。
- **Wiki 更新** 同步总览、工作区、引导、信任边界、服务与 Web 模块、迁移和测试。`0037` 保留旧单仓权限并记录确认合并，`AGENTS.md` 和索引更新迁移边界。

## [2026-12-17] commit-sync | 一次提交接入飞书机器人和采集来源

- **范围** 接入流程、飞书本机代理兼容、核验原因、双语反馈与浏览器回归。保留本人绑定和已有配置的授权流程。
- **Wiki 更新** 同步总览、引导、Web、服务、信任边界与测试。未改变调度槽位、路由、迁移或锁定协议。

## [2026-12-18] commit-sync | 采集建议、任务批量操作与飞书私聊回执

- **范围** 收起已启用的飞书配置，处理配对与模型异常，采集保留 GitHub 和目录，建议须本人确认。任务与决定按页选择并逐项核验。
- **Wiki 更新** 同步采集、执行、消息、工作台、权限、打包与测试说明。登记第 33 个迁移 `0038_source_suggestions.sql`，更新迁移保护范围。

## [2026-12-25] commit-sync | V3.0 产品设计与交互原型
- **Scope**　`docs/requirements/PAtrick产品设计-V3.0.md`
- **Summary**　双向原文对话、按步骤分配与故障接手，附设计评审、原型及导出画面。同步架构全景与文件工作区，区分设计与现状。

## [2026-12-25] commit-sync | V3.0 学习范围评审
- **Scope**　`docs/requirements/PAtrick-V3.0/学习范围评审.md`
- **Summary**　收敛长期学习对象，明确案例、事实查证与撤回边界。同步架构全景与文件工作区，区分设计与现状。

## [2026-12-25] commit-sync | V3.0 技术设计与评审
- **Scope**　`docs/plans/PAtrick技术设计-V3.0.md`、`docs/plans/PAtrick-V3.0/技术调研与评审.md`、`docs/plans/PAtrick-V3.0/离线实验.md`
- **Summary**　记录从零设计的三方案取舍、提取检索路径、独立实验和评审结论。同步架构全景与文件工作区，区分设计与现状。

## [2026-12-25] commit-sync | V3.0 分身编辑、多目录工作与决策卡
- **Scope**　产品与技术设计、设计评审、交互原型及 Figma 导出图。
- **Summary**　同步架构概览与 Markdown 工作区，明确两类资料编辑、逐目录访问方式和两个选项的利弊展示。均为设计目标。

## [2026-12-25] commit-sync | V3.0 独立桌面工作台与打包范围
- **Scope**　`docs/requirements/PAtrick产品设计-V3.0.md`、`docs/plans/PAtrick技术设计-V3.0.md`
- **Summary**　同步架构概览与启动说明。记录三平台共用的桌面架构、窗口生命周期及首轮仅验证 Mac App 的计划。

## [2026-12-25] commit-sync | V3.0 项目导航与对话起点
- **Scope**　产品规格、Figma 画面、交互原型、产品评审与索引。
- **Summary**　同步概览和文件工作区，补充项目多目录、无项目范围和草稿隔离。移除独立新建工作页面。

## [2026-12-25] commit-sync | V3.0 项目技术设计与验证
- **Scope**　技术设计、评审记录、项目列表和存储实验、架构概览与文件工作区。
- **Summary**　记录项目与独立工作隔离、首答事务、文件并写保护和分项验收。补充三轮架构复核与 Gemini 4 Carbon 外审。实验使用合成数据，桌面程序和运行库未改动。

## [2026-12-26] commit-sync | V3.0 首启与分身产品设计
- **Scope**　产品规格、Figma 快照、交互原型、设计评审、架构全景和 Markdown 工作区。
- **Summary**　项目目录平级，首启可选地学习已有与归档会话。增加项目与全局记忆、时限和判断版本。仅调整设计。

## [2026-12-26] commit-sync | V3.0 会话学习与增量恢复
- **Scope**　技术设计、会话学习调研、合成重放脚本和数据、架构全景及 Markdown 工作区。
- **Summary**　核对首启授权、历史与归档身份、目标范围、时限和版本。保留一张控制表，三轮独立检查后吸收外部评审。文档实验未改运行时。

## [2026-12-26] commit-sync | V3.0 产品定位与一句话核心价值
- **Scope**　`docs/requirements/PAtrick产品设计-V3.0.md`
- **Summary**　定位改为“PAtrick是你的本地AI分身。”，核心价值改为“理解你的偏好，使用你的判断”开头。功能和架构未变。

## [2026-12-26] commit-sync | V3.0 移动聊天配置
- **范围**　产品设计、设置原型、Figma 快照与画面索引。
- **同步**　设置标签改为“移动聊天配置”，页内保留“飞书配置”。飞书配对与提醒行为不变，现有架构说明仍适用。

## [2026-12-26] commit-sync | V3.0 方案 A 产品评审
- **范围**　产品设计、设计评审、总览及双模 AI 执行概念页。
- **说明**　确认首条拼接、按余量选择主办、模型切换与受控委托。分离历史读取与 Agent 处理，保留旧原型示意。仅更新设计。

## [2026-12-26] commit-sync | V3.0 方案 A 技术设计与复验
- **范围**　技术设计、三轮评审、分配与检索实验、总览和双模 AI 执行概念页。
- **说明**　首发由额度与授权确定主办，按步受控委托，学习与复核沿用已有 Agent。保留一张事件表。记录协议与性能验证边界。

## [2026-12-26] commit-sync | V3 首条与授权原型
- 更新设计索引和总览，标明离线模拟边界。

## [2026-12-26] commit-sync | T01 新增独立 Electron 入口、单实例和受限预加载桥
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T02 单写线程持久化事件、内容引用与偏好，支持版本冲突和只读恢复
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T03 按项目分组工作，接入平级目录选择、独立对话与持久草稿
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T04 按余量选择主办，核对记忆和分工后首发并冻结计划授权
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A01 修复主进程就绪阻塞，增加离线启动、输入区定位与草稿重载实测
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T05a 接入 Codex App Server，核对模型、隔离、额度及原文续答
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A05a 收紧 Codex 副本和版本校验，补充越界与续答测试
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T06 接入已确认的逐步委托、双选决策卡、原文续答和首答冲突裁决
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T07 隔离多目录副本、核验成果版本与证据，单独批准写回并记录回执
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T08 接入首次来源授权、历史批次、工作回执学习与后台进度
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T09 接入分身统计、分层 Markdown 记忆和判断标准、版本评测与来源撤回
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T10 接入飞书本人配对、密钥加密、长连接、决策回调和状态回填
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T05b 连接隔离的 Antigravity 文本任务、起始额度与模型探测，限制未验证能力
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T11a 生成 Mac 本机测试包，按需启用钥匙串并加入真实双端验收脚本
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A03 修复跨草稿借用目录、同名目录替换与重启前后状态差异，增加桌面回归用例
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A05b 限制 Codex 写入范围，接入 Antigravity 短文本补丁与原文续答
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A11 修复既有安装包驱动验证与采集批准演练
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A10 支持飞书本人进度查询、无项目草稿、断线恢复与重复消息去重
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A09 把适用标准的建议放回原决策卡，隔离评测样本和副本清单
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T11b 缩短事件重放与热检索耗时，补齐规模实验和同名文件双端验收
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A02 强制中断写入线程并注入磁盘满，验证安装包本体与未知回执保护
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A06 实时展示两端输出，撤销授权即中止请求并丢弃迟到片段
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | README-V3 中英文首页加入真实项目示例、桌面版启动说明和当前限制
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A05f 实测两端按原文回复与追问后恢复，限制续答结果格式
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A02b 切换个人工作区前关闭写入并核对文件与版本，保留原目录
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A02c 按本地容量限制新草稿、学习与副本，保留撤回和恢复通道
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A03b 支持中英文界面切换并修复跨标签保存，加入独立验收脚本
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A10b 修复实包飞书 SDK 初始化和首次断网提示，验证取消配对时凭据不外泄
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T11c 大库先展示已校验标题并锁定写入，修复清空草稿、设置保留、重新拟稿与两次修订后的结束操作
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A11b 保留第三方实包回归中的十五个离线场景，验证可见建议不得计作盲评样本
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A11c 汇总 Mac 实包、双向交接和第三方复测证据，列明发布前缺口
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A11d 核实大库写入与切换耗时，补齐全量安装回归、双向交接终态和重启证据
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A02d 修复冷启动容量扫描与设置写入并发时第一份草稿偶发被拒绝的问题
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A10c 记录真实飞书单聊配对、回调更新和撤销，核验最新实包与两个项目目录的显示
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A09c 确认仅建议范围，将真实盲评、依赖评测的采纳与自动代答列为未验
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A08d 授权后只读 Antigravity 本机现有及归档索引并复核用户原文
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A10d 恢复飞书授权连接并按实际首答更新跨端决定卡
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A11e 并行打开工作列表和校验历史资料，校验完成前禁止操作
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A10e 以真实事件库回放飞书抢答、离线答复及重启后唯一续办
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A10f 飞书重连跨过验收步骤时仍回填已核对的选项编号及答复来源
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A11f 记录真实飞书竞答和 Mac 预览版最终回归，更新中英文试用说明
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A12 补齐会话学习、标准代答、三方案比选及持续学习的合成验收与实包回归
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A13 联网调研、通用标准代答及独立评测验收
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A14 默认开启联网调研与已采纳标准的自动代答，保留用户偏好
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A15 按生效标准直接代答，分开展示对话正文与原始回执
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A16 在只读和可写工作中按标准代答，精简对话并按需显示消息操作
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | A17 本地核对明确数量标准，区分审阅失败原因并将本人消息标为蓝色
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | C01 定义对话工作台并交付可交互 Figma 与六张桌面稿
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | C02 产品复核明确中断、权限、材料和用量的验收边界
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | C03 对照 Orca 完成技术设计与三轮复核并采纳 Carbon 的竞态和长流建议
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T4 隔离本轮流式增量、停止竞态与 Codex 实报上下文
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T2 将一次性文本附件、主办计划模型与副本权限纳入核对和派发
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T3 接入 macOS 本机听写并将原生助手和权限说明纳入签名包
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T1 投影两端原生回复并完善流式 Markdown、代码复制与附件阅读
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T5 实现框内收发、长输入滚动、权限模型菜单、用量环与听写回填
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | T6 补齐实包回归与基准，修复滚动区底色并记录双端和听写验收
- 同步 V3 桌面模块、来源及相关验证范围。

## [2026-12-26] commit-sync | 归档 Preview 8 下载复测结果
- 补充桌面验收报告的签名、实包复测、联网重试记录与原型入口，修正产品设计章节的链接文字。既有桌面架构和接口不变。

## [2026-12-26] commit-sync | Preview 9 统一首页与 Mac 图标
- 在桌面模块记录共享图标、磁盘映像打包和安装后验证。更新中英文下载入口和验收说明。

## [2026-12-27] commit-sync | V3 自动学习与设置产品复核
- 更新产品主文档、自动学习增补、复核及 Figma 原型索引。同步概览、首次启动和 Markdown 条目说明。记录已定位的错误归并及首次勾选未复现，暂未变更技术设计或运行代码。

## [2026-12-27] commit-sync | 补充自动检查与误学反例
- 记录只读版本查询与合成样本核对的边界，更新智能体页示例。

## [2026-12-27] commit-sync | 方案三与自主学习
- 更新产品、技术规格和分身学习原型。核对问题版本、选项语义、本人决定、反例和结果。同步概览、执行和 Markdown 页。应用行为待实现。

## [2026-12-27] commit-sync | 原文直发与原生会话
- 核对 Orca 1.4.323 与 PAtrick Preview 9 的界面和请求路径，替换旧的首条预览、计划与输出格式约束。同步桌面及飞书目标、两套协议、交互原型与验收条件。设计示例已离线核对，客户端尚待实现。

## [2026-12-27] commit-sync | 流光 P 与图标交互
- 同步产品规格、技术设计 §7.1、工作台画面和原型。补充当前工作、本人请求、交付验收与后台学习的显示规则，更新概览和 A01a 验收用例。应用与安装包尚未改动。

## [2026-12-27] commit-sync | docs: 复核首发、送达、工具授权、学习和交付边界
- 同步产品复核、验收入口与概览，保留独立授权和送达语义。

## [2026-12-27] commit-sync | docs: 对照 main 与 Orca 完成三轮复核并纳入 Gemini 4 Carbon 评审
- 同步工程清单、局部实验和第三方意见，标明复杂度与端到端收益尚无十倍证据。

## [2026-12-27] commit-sync | docs: 落实 Carbon 全文复核的七项风险与性能测量约束
- 全文评审补充协议迁移、材料归属、取消屏障、跨批例外和同口径测量约束。

## [2026-12-27] commit-sync | P10-C1 隔离双向会话 RPC 并校验早到回显与取消
- 前台的两端适配器共享逐行 RPC 传输，各会话独占子进程。请求号按方向隔离，断线清理，未知工具默认拒绝。

## [2026-12-27] commit-sync | P10-T02 复用同族查询并隔离可变引用
- 单写 Worker 完成后按工作、项目、学习和条目失效各自缓存。投影冻结，返回列表可独立排序。保留原 SQLite 与修订冲突检查。

## [2026-12-27] commit-sync | P10-T05 限制活动连接并按工作与账号隔离原生会话
- 同时至多四个会话，建连即占位。只淘汰空闲且可恢复的会话。工作、模型、身份或副本不符时不能复用。

## [2026-12-27] commit-sync | P10-T04-C2 提交本人原文并串行处理队列、原生请求和送达核对
- 原生工作通过 chat 命令登记本人输入与原生会话，先记录写入边界再发送。保留 Preview 9 在途任务。已写出而接收不明时暂停，不能静默重试。原生审批按轮次作废，本人排队优先于自然问句判定。

## [2026-12-27] commit-sync | P10-T07 用交付正文核验无文件任务并在原会话修订
- 原生问答只结束一轮。无写目标的验收绑定正文版本，返工沿原线程发送，已替换的验收单不可批准。原件写回仍须明确确认。

## [2026-12-27] commit-sync | P10-T09a 分渠道自动查询可用版本并隔离离线与兼容状态
- 版本查询合并同一渠道进行中的请求，五分钟内复用成功结果。失败保留时间戳并允许下次重试，更新说明只打开两个固定官方地址。

## [2026-12-27] commit-sync | P10-T01a 接入流光 P 与首启、侧栏和安装包的统一母版
- 统一首启、侧栏、安装包与运行图标，校验母版摘要和十档像素，保留可中断动效和减少动态效果选项。

## [2026-12-27] commit-sync | P10-T08a 隔离两端历史读取并保留可重试的局部缺口
- Codex 独立只读会话核验账号与修订，区分协议、安装和超时。Antigravity 分开检查索引，保留可核验的完整轮次和缺口定位。

## [2026-12-27] commit-sync | P10-T09b 精简五栏设置并在智能体页分别检查两个渠道
- 设置统一为偏好、编排、智能体、聊天、学习，去掉同名标题和手动检查按钮。进入智能体页并发核对版本，区分未知、离线与版本差异，预加载桥去除 Electron 的异常前缀。

## [2026-12-27] commit-sync | P10-T05b 让 Antigravity 在隔离 ACP 会话中接收原文和本轮授权
- Antigravity 通过原生 ACP 逐轮收发原文，核实模型与权限，恢复时隔离回放。停止须等提示和工具退出，断线不重投。

## [2026-12-27] commit-sync | P10-T05a 在 Codex App Server 按线程和轮次关联输入、审批及中断
- 前台 Codex 以 App Server 原生线程接收输入，隔离早到回显和迟到工具事件，停止按实际轮次执行，身份或模型不符不续投。

## [2026-12-27] commit-sync | P10-T08b 接入历史与持续学习、来源撤回和标准版本核对
- 将可核实的本人表达归入合适的范围，自动整理记忆和标准。保留选择版本、交付证据和反例，局部补读与撤回按授权版本生效，作者或范围不明时保留待核对。

## [2026-12-27] commit-sync | P10-T08c 按来源展示授权、整理结果和可补读的缺失部分
- 勾选来源只核对账号或本机资料库，按来源隔离失败与迟到结果。授权后展示记忆、标准、修订、冲突和缺失原因，能定位的记录可单独补读。

## [2026-12-27] commit-sync | P10-T06 发送原文、忙时排队并将工具状态与审批放回对话
- 新工作从输入框直接发送，按工作保存草稿、滚动和排队状态。原生对话保留输入、正文与附件独立来源。权限必须本人单次选择，未知送达不复投，旧工作继续使用原流程。

## [2026-12-27] commit-sync | P10-T11a 覆盖实包设置、工作范围、对话和凭据隔离回归
- 实包验证五栏、双端独立版本状态、关闭后保留草稿、对话排队、停止、附件、听写取消与断网飞书配对。以保存完成后的界面状态核对新修订。

## [2026-12-27] commit-sync | P10-T11b 覆盖双端四分区授权、增量补读、自动生效与撤回
- 实包以合成资料检查现有和归档的只读授权、变更后的补读、作者核实、自动生效、直接输入更正、手工 Markdown 冲突、停用和撤回。

## [2026-12-27] commit-sync | P10-T03 撤销旧项目范围并保留空正文附件草稿
- 项目授权版本改变时立即取消关联的原生请求和临时授权，迟到确认不能复用。仅附件输入可建立草稿，不支持的 Codex 文本附件在发送前原样退回。

## [2026-12-27] commit-sync | P10-T11c 用独立原生协议夹具验收持续学习与标准代答
- 合成 Codex 服务覆盖原文、连续对话、标准自动使用、本人决定、交付和回执，校验代理代答不作为新的本人选择。

## [2026-12-27] commit-sync | P10-T10 给飞书原生对话控制绑定轮次与工作版本
- 移动端只接受当前工作、版本与轮次的暂停或继续，原生工具授权、送达未明和普通结束状态撤销旧卡。二选一决策仍由主进程仲裁首答。

## [2026-12-27] commit-sync | P10-T11d 用真实双端的合成词首发、追问、交接和重启复验
- 显式启用的实包双端检查使用无目录的临时资料库。核对初始文本、同会话追问、双端交接、交付摘要和冷启动，不导入实际历史。

## [2026-12-27] commit-sync | P10-T08d 补读时按账号、来源定位和正文版本去重
- 补读只跳过同一账号、同一条目且正文一致的已处理证据，原文更正与主动查证仍然回读。

## [2026-12-27] commit-sync | P10-T06a 修正标准绑定轮次并在无匹配时启动方案对比
- 观察到完整答复后先冻结原轮次，再发布下一版本决定。无标准或主题不相关可进入调研，冲突和无法核验的证据不自动裁决。原文工作显式使用空上下文，独立预测不再因字段缺失退出。

## [2026-12-27] commit-sync | P10-T06b 对已写入的决策轮次执行一次标准代答
- 代答向首答仲裁器提交已落盘的决定代次与问题修订号。实包发现已判为自动的回答仍拿上一轮的版本提交，现已加回归测试核对完整提交参数。

## [2026-12-27] commit-sync | P10-T11e 用二十一项实包场景回归原文、研究、决策和交付
- 真实安装包连接隔离的协议替身，验证先查标准、无关标准不拦截三案调研、两项取舍、独立样本、审批、修订、越权拒绝、重启和损坏保护。21 项全部通过。

## [2026-12-27] commit-sync | P10-T02b 以同一资料快照校验两代仓库读取结果和耗时
- 基准从上版基线获取实际读写模块，用同一份落盘样本轮换测量工作、条目和学习列表，多轮比较结果顺序及写后失效，独立于实包性能判断。

## [2026-12-27] commit-sync | P10-T09c 保存本人更正后立即核对并展示学习依据
- 本人保存与恢复自动核对范围和有效期，保留停用状态，恢复的新版本不继承分享权限。详情区分仅本工作和待认领，并展示证据状态与回执。实测编辑、冲突合并、撤回与冷重启。

## [2026-12-27] commit-sync | P10-T04b 拒绝相同发送标识换正文、换附件和重投已移除的消息
- 重复点击可命中相同原文，换正文或换附件的请求被拒绝。移除队列项后只保留已作废标识，迟到重试不能重新派发。

## [2026-12-27] commit-sync | P10-T11f 验证从 Preview 9 隔离覆盖升级保留权限和原稿
- 在临时目录独立安装两份签名 App，核对原草稿空格、编排、代答偏好、原有 Markdown 的摘要和逐字内容。

## [2026-12-27] commit-sync | P10-T05c 对 Antigravity 登录状态读取短暂失败只重查一次
- 登录状态子进程退出无法证明已登出。状态探测仅重查一次，仍失败则不启用。已返回的未知身份、实际工作和授权不重试。

## [2026-12-27] commit-sync | P10-T11g 用真实智能体核验原文调研、自动代答和副本授权
- 两端实包均在合成项目命中 25 行，代答后只授予指定副本一次工具权限，原目录字节不变。公开调研断言真实来源、三种候选和两个选项。

## [2026-12-27] commit-sync | P10-T11h 对照空闲与批量学习中的首发、续聊、排队和停止延迟
- 在两份独立的实包配置中各采样 30 个新会话，按帧量出已发送、首个答复、排队和中断。使用隔离的本机协议回显，不把时间归为云端模型速度。

## [2026-12-27] commit-sync | P10-T11 记录 Preview 10 实包验证、性能边界和发布摘要
- 记录双端真实对话、公开调研、标准代答、原件不变、Preview 9 覆盖升级和签名。区分实包计时和热读，列出真实租户、盲评、平台和性能的未验范围。

## [2026-12-27] commit-sync | P10-T11i 从观察器进入后验证中止回执，排除恢复请求准备时延
- 修复 macOS CI 在 T21 恢复读回中的计时竞争，维持 25 ms 的中止响应上限并核实策略期限。重新运行三个完整 T21 套件及集成测试。

## [2026-12-27] commit-sync | Preview 11 历史学习
- 在 `AGENTS.md` 和 [V3 桌面模块](modules/desktop-v3.md) 记录只读边界、分项授权、来源复核、项目内引用和撤回。同步 Codex 超大分页重试、Antigravity 索引一致性和独立实包验收入口。

## [2026-12-27] commit-sync | V3.1 · 自动学习设计

- **Commit Scope**　docs/plans/PAtrick-V3.1、wiki/overview.md
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T1 · 本机问答定位

- **Commit Scope**　desktop/v3/history-source.mjs、decisions.mjs、读取测试
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T2 · 可恢复归纳

- **Commit Scope**　desktop/v3/learning.mjs、study-queue.mjs、experience.test.mjs
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T3 · 区分历史案例、默认值与条件标准

- **Commit Scope**　学习、原始陈述、来源复核、分身发布及检索
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T3 补测 · 本人表达复核

- **Commit Scope**　desktop/v3/{experience,history-study}.mjs、test/meaning-v31.test.mjs
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T4 · 学习授权与回查

- **Commit Scope**　desktop/v3/Learning.jsx、learning.css、test/desktop-decisions.mjs、版本与 CLI 客户端标识
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T5 性能复核 · 首次写入共用来源回执

- **Commit Scope**　desktop/v3/twin.mjs、test/experience.test.mjs、test/learning-bench-v31.mjs
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 T5 · 分支验收

- **Commit Scope**　docs/plans/PAtrick-V3.1、desktop/v3/test/local-pairs.mjs、AGENTS.md
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.1 · 首页侧栏对齐

- **Commit Scope**　desktop/v3 的品牌与导航样式、两项桌面测试及图标说明
- **Wiki Updates**　更新桌面模块的实现边界和验收依据。

## [2026-12-27] commit-sync | V3.2 技术设计初稿：对齐 Orca 原生对话机制与多轮上下文认知学习架构

- **Commit Scope**: `docs/plans/PAtrick技术设计-V3.2.md`
- **Wiki Updates**: 更新 `wiki/overview.md` 与 `wiki/modules/desktop-v3.md`，登记 V3.2 零弹窗零拼接对话架构、多 Agent 结构化协议对齐规格及分层上下文记忆/判断自主学习设计。

## [2026-12-28] commit-sync | V3.2 技术设计三轮独立架构评审修订定稿

- **Commit Scope**: `docs/plans/PAtrick技术设计-V3.2.md`, `wiki/overview.md`, `wiki/modules/desktop-v3.md`, `wiki/log.md`
- **Wiki Updates**: 按三轮独立首席架构师评审（协议真实性闭环、8 模块极简收敛与单一持久化源、多 Agent 对称扩展与长周期预算/撤回实机核验）更新 `wiki/overview.md` 与 `wiki/modules/desktop-v3.md` 中的 V3.2 终稿架构摘要。

## [2026-12-29] commit-sync | V3.2 原生对话与个人判断技术设计复核

- **Commit Scope** 涵盖 `docs/plans/PAtrick技术设计-V3.2.md`、`wiki/overview.md`、`wiki/modules/desktop-v3.md` 与本日志。
- **Wiki Updates** 同步对话与首答、案例归纳、授权撤回、任务依赖和验收口径。技术稿记录三轮独立评审及 Antigravity Orchestrator（Carbon）的采纳结果。未改动桌面实现与工程约束。

## [2026-12-29] commit-sync | V3.2 产品设计与原型评审
- **Commit Scope**  新增产品设计、Figma 跳转索引和关键画面，区分历史选择、跨端授权和工作中引用。
- **Wiki Updates**  overview、modules/desktop-v3 增加待实施的产品路径与设计依据。

## [2026-12-29] commit-sync | V3.2 学习流程与联合审阅
- **Commit Scope**　产品稿与技术稿同步更新授权、选取范围、模型、七步学习、并发、估时及发布验证。加入两端图标及三轮内部和 Carbon 第三方审阅的处理记录。
- **Wiki Updates**　overview、modules/desktop-v3 补充学习架构及调度索引，保留设计待实施标记。未变更现行工程约束。

## [2026-12-29] commit-sync | V3.2 T1 双向传输与会话能力
- **Commit Scope**　desktop/v3 的双向传输与会话能力与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。JSONL 使用严格字节分帧。写队列不超过 16 MiB，反向请求可独立处理。取消不再派发排队消息，退出限时排空，能力按实际回执提供。

## [2026-12-29] commit-sync | V3.2 T5 分域 Markdown、版本检索和写入恢复
- **Commit Scope**　desktop/v3 的分域 Markdown、版本检索和写入恢复与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。正文按主题保存，写入经版本和摘要核对。按来源和批次撤回时沿证据关系失效，分享与代答另行核验接收端和授权。

## [2026-12-29] commit-sync | V3.2 T6 当前与归档会话的统一读取
- **Commit Scope**　desktop/v3 的当前与归档会话的统一读取与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。统计时只读元数据，确认后按冻结顺序分段核对，新增、归档别名、坏行与无日期会话分别处理。两个来源合计最多两个并行读取，同账号串行。

## [2026-12-29] commit-sync | V3.2 T2 双端原生会话、派发和故障恢复
- **Commit Scope**　desktop/v3 的双端原生会话、派发和故障恢复与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。启动前核对账号、目录、图片和模型能力，锁定队列配置。发送状态未知时不自动重发，隔离分析在确认会话身份后才允许读取输入。

## [2026-12-29] commit-sync | V3.2 T3 原题路由、调研与交付证据
- **Commit Scope**　desktop/v3 的原题路由、调研与交付证据与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。识别业务问题与真实权限审批，按题目版本和接收账号核对授权。前台判断限时，线上调研按授权取证，人工完成与可验证验收分别记录。

## [2026-12-29] commit-sync | V3.2 T4 输入框交互、原文消息与跨端首答
- **Commit Scope**　desktop/v3 的输入框交互、原文消息与跨端首答与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。编辑器跟随能力展示附件、模型、听写和发送状态，保留原题与草稿。桌面和飞书按同一版本抢答，工具审批和复合表单留在桌面。

## [2026-12-29] commit-sync | V3.2 T7 两阶段提取、核对与可撤回学习
- **Commit Scope**　desktop/v3 的两阶段提取、核对与可撤回学习与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。提取与核对按不同模型和授权分开执行。后台在线调用串行，前台判断优先。按会话、事件和候选记录进度，支持断点恢复、撤回依赖重算和逐工作授权。

## [2026-12-29] commit-sync | V3.2 T8 分身与学习界面、旧资料升级和整包验收
- **Commit Scope**　desktop/v3 的分身与学习界面、旧资料升级和整包验收与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。首次启动按来源和范围分步授权，分身可查看 Markdown、版本与案例原话。迁移按范围核对并保留原件，撤回不会复活旧授权。交付和答复回执在同一版本结清。增加双端合成问答回归、会话、输入框和容量验收脚本。

## [2026-12-29] commit-sync | V3.2 T8.1 区分原文操作的鼠标与键盘焦点
- **Commit Scope**　desktop/v3 的区分原文操作的鼠标与键盘焦点与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。键盘可逐项查看原文，鼠标关闭原文并离开后收起操作栏，Esc 只关闭当前浮层。整包验证同时检查两种交互。

## [2026-12-29] commit-sync | V3.2 T8.2 减少跨项目检索的目录解析开销
- **Commit Scope**　desktop/v3 的减少跨项目检索的目录解析开销与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。保留各级目录的身份检查，创建目录前核对父路径，访问前统一解析完整路径。替换祖先目录或改成链接后拒绝读写。

## [2026-12-29] commit-sync | V3.2 T8.3 保留原生路径诊断入口
- **Commit Scope**　desktop/v3 的保留原生路径诊断入口与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。容量测试的额外诊断同时记录 realpathSync 与其 native 方法，计时轮次不插入探针。

## [2026-12-29] commit-sync | V3.2 T8.4 实施与验收记录
- **Commit Scope**　desktop/v3 的实施与验收记录与相关回归。
- **Wiki Updates**　modules/desktop-v3 更新实现边界与源文件索引。[验收结果](../docs/plans/PAtrick-V3.2/实施与验收.md)按任务标明代码、合成回放、真实模型与本机容量对照，保留未验清单。

## [2026-12-30] commit-sync | V3.3 历史学习与判断复用
- **Commit Scope**　桌面 V3.3 的产品和技术设计、来源核验、请求脱敏、独立语义、决定回执、批次解释与合成回放。
- **Wiki Updates**　同步全景、桌面模块、信任边界、测试说明与 AGENTS.md 的学习授权规则。

## [2026-12-30] commit-sync | V3.3.1 项目语义和本机补关联
- **Commit Scope**　两阶段判读、项目归属、作者与隐私边界、发送前预检、协议升级、代答及学习界面。
- **Wiki Updates**　同步架构全景、桌面模块、授权边界、自动学习测试和 AGENTS.md。

## [2026-12-30] commit-sync | 缓存运行包的可复现验证
- **Commit Scope**　桌面打包从锁定依赖读取 Electron 清单，继续验证缓存文件，避免临时网络错误影响复验。
- **Wiki Updates**　补全桌面模块、测试矩阵中的打包方法与实时作者回归入口。

## [2026-12-30] commit-sync | 对话滚动定位
- **Commit Scope**　统一回到底部按钮的占位与抵消高度，在实包中验证显隐前后的滚动区不变。
- **Wiki Updates**　桌面模块记录半像素高度差的防回归条件。

## [2026-12-30] commit-sync | V3.3.2 连续原话定位与案例回看
- **Commit Scope**　按原文位置提取、显式语义完整性、逐项证据比较、只读回看、旧证明兼容与撤权清屏。
- **Wiki Updates**　同步桌面模块、架构全景、信任边界、验收命令与 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.3 核对相邻条件和当次指令
- **Commit Scope**　原文次序、逐页复核、关联兼容、旧协议隔离、当次指令优先和交付对照。
- **Wiki Updates**　更新桌面模块、架构全景、信任边界、回归命令和 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.4 原会话手答与接收回执
- **Commit Scope**　补识别中文行动问句，保留普通发送，验证交还、权限边界和原会话回执。
- **Wiki Updates**　同步模块、架构全景、信任边界、测试和 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.5 长消息中的项目要求
- **Commit Scope**　逐项核实持续性、限定和当前版本，标明参考用途与已读无提议数。
- **Wiki Updates**　补充验收记录、模块、概览、信任边界、测试和 AGENTS.md。

## [2026-12-30] commit-sync | 期限和编号列表的一致性
- **Commit Scope**　补齐登记前后冲突、原话格式、名称重叠和跨行建议用例，修正只新增与交还条件。
- **Wiki Updates**　更新桌面模块与测试记录。复核既有 AGENTS.md、信任边界和概览，适用约束不变。

## [2026-12-30] commit-sync | V3.3.6 项目原句取证
- **Commit Scope**　核实项目背景和要求的语境、编号及原句，分开保存参考与可代答的用途，兼容旧回执重读。
- **Wiki Updates**　同步桌面模块、概览、信任边界、测试与 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.7 分段计时与重发确认
- **Commit Scope**　统一提取、复核和原生端的时限，修复在途交接、持久化与重试确认的竞态，补齐取消和过期授权测试。
- **Wiki Updates**　同步桌面模块、概览、信任边界、测试与 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.8 编号清单与整单限制
- **Commit Scope**　完善 P20、T20 与 3.3.5–3.3.7 验收，分离编号边界与持续意图，保护共享限制、跨平台原话和旧回执。
- **Wiki Updates**　同步桌面模块、信任边界、概览、验收及 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.8 第九组留出验证
- **Commit Scope**　补齐诊断复测、随机留出、清单组、操作与撤回压力测试和已合并版本的安装包验证。
- **Wiki Updates**　同步验收口径。只提交去标识统计，不提交个人会话、原文映射或本地报告。

## [2026-12-30] commit-sync | V3.3.9 请求内代号与旧任务恢复
- **Commit Scope**　整理产品、技术主文和实施细节，记录分类对照未达标，扩展资料识别、授权提醒、跨页检查与已确认回执恢复，增加虚构回归题。
- **Wiki Updates**　同步桌面模块、信任边界、概览、验收及 AGENTS.md。

## [2026-12-30] commit-sync | V3.3.9 启动预览和写入时序
- **Commit Scope**　修复忙碌时预览未处理、后台已完成校验的竞态。覆盖慢回调和异步失败。
- **Wiki Updates**　同步桌面模块与启动回归。预览与写入权限、存储格式和旧版使用方式保持原有约定。

## [2026-12-30] commit-sync | V3.3.10 适用条件、复核结果与旧资料
- **Commit Scope**　区分案例、参考和代答，检查原句限制、补证位置、按会话复核的回执和原操作的使用资格。
- **Wiki Updates**　同步产品技术文档、信任边界、桌面模块、测试入口、概览与 AGENTS.md。

## [2026-12-30] commit-sync | 3.3.10 实包与第十一组留出
- **Commit Scope**　记录三组严格命中、复核前拦截、资格对照试验和真实调用回执。
- **Wiki Updates**　更新实测入口和概览。未改变接口及工程规则。

## [2026-12-30] commit-sync | 3.3.11 追加要求与参考用途
- **Commit Scope**　学习原句两项义务，检查后文撤回、补证、项目用途、独立代答和既有回执。
- **Wiki Updates**　同步产品和技术审阅、判定依据、桌面模块、安全边界、测试与 AGENTS.md。

## [2026-12-30] commit-sync | 3.3.11 实包与第十二组核对
- **Commit Scope**　补入已见回归、首次留出和本机试验。区分找到原话、补证一致与实际收录。
- **Wiki Updates**　同步实测与测试入口。本次不改处理协议和工程规则。

## [2026-12-30] commit-sync | 3.3.12 核对后半句的项目对象
- **Commit Scope**　收紧复核说明的启用范围，保留完整上下文、严格补证、新增参考限制和旧版已确认记录。
- **Wiki Updates**　同步产品与架构审阅、测试、桌面模块、安全边界、概览和 AGENTS.md。

## [2026-12-30] commit-sync | 恢复早期只读范围的核对
- **Commit Scope**　区分缺少范围协议的 3.3.0 既有回执、完整的旧协议和混版反例。沿用严格的出站协议。
- **Wiki Updates**　同步技术设计、桌面和兼容测试。

## [2026-12-30] commit-sync | 追加要求复验和第十三组留出
- **Commit Scope**　记录合并后验收、真实原话核对的计数、误收与邻项互证和分类说明实验。无真实原句、来源标识或代号映射。
- **Wiki Updates**　同步产品实测、技术结论、总览和测试限制。

## [2026-12-31] commit-sync | 识别临时协作和逐条核验回执
- **Commit Scope**　P26 与 T26、历史句子边界、旧自动版本核实、同页比较、批次统计、独立操作代答与回归。只提交虚构测试资料。
- **Wiki Updates**　同步总览、V3 桌面、安全边界、测试和 AGENTS.md。

## [2026-12-31] commit-sync | 批次说明和跨页保护复测
- **Commit Scope**　完善中英文批次说明，补齐旧操作测试中的版本与逐条复核证据。保留生产端证据要求。
- **Wiki Updates**　同步测试矩阵和产品验收说明。

## [2026-12-31] commit-sync | 3.3.13 真实留出、回归与改进试验
- **Commit Scope**　更新产品和技术设计的实测结论，补录 71 次学习调用、临时许可回归、范围错误和两项未启用方案。
- **Wiki Updates**　同步总览与测试矩阵，链接本轮去标识报告。

## [2026-12-31] commit-sync | 3.3.14 先确认是否允许处理
- **Commit Scope**　修订 P29 和 T29，在分页与隐私替换前核对拒绝，旧案例回读时重新检查，升级限制按原协议恢复。
- **Wiki Updates**　同步桌面模块、隐私、测试、总览和入口指引，记录中英文界面与两轮虚构对照。

## [2026-12-31] commit-sync | 业务禁止条件与旧回执补测
- **Commit Scope**　修正有对象的业务禁令误拦，旧扫描页测试传入真实的原批次处理计划，补上错账号反例。
- **Wiki Updates**　同步桌面模块与测试矩阵。

## [2026-12-31] commit-sync | 3.3.14 原文与结果核对
- **Commit Scope**　更新产品和技术要点，按问题展开审阅与实现细节。记录诊断、新留出、拒绝保护和双端关系判读对照。
- **Wiki Updates**　同步总览和测试矩阵，列明误拦、送达边界和未验证的实际代答。

## [2026-12-31] commit-sync | 3.3.14 条件与例外诊断
- **Commit Scope**　补齐产品验收、技术设计和独立审阅意见。新增虚构题集及隔离诊断，区分复核前拦截、提议、写入和重启后证据。
- **Wiki Updates**　同步全景、桌面模块、测试矩阵和仓库指引。区分压力测试、长会话正式学习和独立盲标，注明受限问答、误收与未核实项。

## [2026-12-31] commit-sync | V3.4 技术设计三轮独立架构审阅与精简
- **Commit Scope**　`docs/plans/PAtrick技术设计-V3.4.md`、`docs/requirements/PAtrick产品设计-V3.4.md`（口径对齐 `175,000 B ≈ 170.9 KiB`）。经三轮独立审阅，在功能 100% 等价前提下将新建 DB 文件 1 → 0（复用 `events.db` `DELETE` 独占）、新建表 18 → 5 张 `STRICT` 表（−72.2%）、移除冗余锁与队列、收敛为 3 个内聚模块与 6 步无环线性网关，并通过 `node:sqlite` `:memory:` 触发器实测。
- **Wiki Updates**　更新 `wiki/overview.md` 登记 V3.4 设计基线。

## [2026-12-31] commit-sync | V3.4 全量实施 (T31–T40) 与对抗验收
- **Commit Scope**　`desktop/v3/{v34-clean-slate.mjs,learning-window.mjs,auto-reply-gate.mjs,V34Panel.jsx,writer.mjs,journal.mjs,runtime.mjs,main.mjs,preload.mjs,attachments.mjs,codex.mjs,agy.mjs,codex-chat.mjs,agy-chat.mjs,native-chat.mjs,question-router.mjs,learning-*.mjs,judgment.mjs,episode-consolidator.mjs,workspace.mjs,package.json,Learning.jsx,Twin.jsx,ui.jsx}`；退役 `learning-statements.mjs` 及 30 个旧版词法否决测试；新增 T39（20 项对抗用例 + 40 会话隐私回归）、T40（4 项准入门禁）与 `desktop-v34.mjs` Playwright E2E；`test` 与 `test:acceptance` 切换为 `ELECTRON_RUN_AS_NODE=1 electron` 并修复 `nativeImage` 与子进程环境变量透传。
- **Wiki Updates**　更新 `wiki/overview.md`、`wiki/modules/desktop-v3.md`、`wiki/concepts/security-and-trust-profiles.md`、`wiki/operations/testing-and-ci.md` 及 `AGENTS.md`，移除已退役文件的 `sources:` 条目并登记 V3.4 模块与测试。

## [2027-01-01] commit-sync | desktop/v3 对话框与输入框 1:1 对齐 Orca
- **Commit Scope**　`desktop/v3/{composer.css,chat-reading.css,ui.css,ui.jsx,locale.mjs,ChatMessage.jsx,LiveReply.jsx,ChatActivity.jsx,Composer.jsx}`、`desktop/v3/test/{orca-parity.test.mjs,chat-reading.test.mjs,desktop-composer.mjs,desktop-scenarios.mjs,desktop-v32-composer.mjs}`。在保留 PAtrick 决策建议（`需要你决定` 卡）、自动代答（`PAtrick 代答`）及底栏无建议小字提示、以及侧栏 `#d6fc80` 品牌丝带 P 与原话逐字纯净前提下，将暗/亮令牌、短气泡自适应宽度、单色主/次按钮、最新消息操作条常显、代码块语言顶栏与自动换行切换、工具折叠、`MessageRail`、零高度圆形回到底部、阻塞请求（`ApprovalCard`/`QuestionCard`/`PromptStrip`）替代输入框槽位并保活 `<textarea>`、内嵌排队消息托盘、工具栏三段折叠、`Cmd/Ctrl` `150ms` 预览与 `Cmd/Ctrl+Shift+Enter` 插队、`56px` 附件缩略图、用量进度弹窗及可复制目录底栏全部对齐 Orca。
- **Wiki Updates**　同步 `wiki/modules/desktop-v3.md`、`wiki/operations/testing-and-ci.md` 与 `AGENTS.md`。

## [2027-01-01] commit-sync | 稳定 desktop-composer.mjs 悬停定位检查
- **Commit Scope**　`desktop/v3/test/desktop-composer.mjs`（`original()` 将目标消息居中后再执行悬停布局检查，避免浮动的 `32px` `.chat-latest` 圆形按钮遮挡触发 Playwright 自动滚动）。
- **Wiki Updates**　确认既有 `wiki/` 说明无需改动；9/9 实包 `APP_BIN` E2E 全部通过。
