---
title: "测试矩阵、发布证据与双平台 CI"
category: operations
updated: 2026-12-31
sources:
  - docs/plans/PAtrick-V3.3/3.3.14-条件对照与长会话.md
  - desktop/v3/test/diagnose-conditions.mjs
  - desktop/v3/test/fixtures/v3314-conditions.json
  - docs/plans/PAtrick-V3.3/3.3.14-拒绝保护与原文核对.md
  - desktop/v3/test/projects.test.mjs
  - desktop/v3/test/v3314-consent.test.mjs
  - desktop/v3/test/fixtures/v3314-consent.json
  - desktop/v3/test/learning.test.mjs
  - desktop/v3/test/v33-view.test.mjs
  - desktop/v3/test/v3313-disjoint.test.mjs
  - desktop/v3/test/v3313-offers.test.mjs
  - desktop/v3/test/v331-receipt-writer.mjs
  - desktop/v3/episode-consolidator.mjs
  - desktop/v3/learning-access.mjs
  - desktop/v3/learning-association.mjs
  - desktop/v3/learning-contract.mjs
  - desktop/v3/learning-pipeline.mjs
  - desktop/v3/learning-privacy.mjs
  - desktop/v3/test/v3312-postposed.test.mjs
  - desktop/v3/test/v3311-fixture.mjs
  - desktop/v3/learning-metrics.mjs
  - desktop/v3/test/v3311-additive.test.mjs
  - desktop/v3/test/v3311-policy.test.mjs
  - desktop/v3/test/fixtures/v3311-additive.json
  - desktop/v3/test/v3310-scope.test.mjs
  - desktop/v3/test/fixtures/v3310-scope.json
  - desktop/v3/test/v3310-metrics.test.mjs
  - desktop/v3/test/startup.test.mjs
  - desktop/v3/test/recovery.test.mjs
  - desktop/v3/test/v339-access.test.mjs
  - desktop/v3/test/v339-legacy.test.mjs
  - desktop/v3/test/v339-privacy.test.mjs
  - desktop/v3/test/v339-quarantine.test.mjs
  - desktop/v3/test/v339-receipts.test.mjs
  - desktop/v3/test/v339-scan-page.test.mjs
  - desktop/v3/test/fixtures/v339-privacy.json
  - desktop/v3/test/v338-family.test.mjs
  - desktop/v3/test/fixtures/v338-lists.json
  - desktop/v3/test/v338-items.test.mjs
  - desktop/v3/test/learning-privacy.test.mjs
  - desktop/v3/test/v337-deadline.test.mjs
  - desktop/v3/test/v33-recovery.test.mjs
  - desktop/v3/test/codex.test.mjs
  - desktop/v3/test/v336-numbering.test.mjs
  - desktop/v3/test/v336-reference.test.mjs
  - desktop/v3/test/v336-witness.test.mjs
  - desktop/v3/test/v335-project.test.mjs
  - desktop/v3/test/v335-metrics.test.mjs
  - docs/plans/PAtrick-V3.3/历史学习验收.md
  - desktop/v3/test/composer-state.test.mjs
  - desktop/v3/test/desktop-composer.mjs
  - desktop/v3/test/manual-followup.test.mjs
  - desktop/v3/test/native-chat.test.mjs
  - desktop/v3/agy.mjs
  - desktop/v3/test/agy.test.mjs
  - desktop/v3/test/v333-statements.test.mjs
  - desktop/v3/test/v333-review.test.mjs
  - desktop/v3/test/v333-policy.test.mjs
  - desktop/v3/test/v332-units.test.mjs
  - desktop/v3/test/v332-statements.test.mjs
  - desktop/v3/test/v332-comparison.test.mjs
  - desktop/v3/test/v332-cases.test.mjs
  - desktop/v3/pack.mjs
  - desktop/v3/test/v331-live-trust.test.mjs
  - desktop/v3/test/v331-associate.test.mjs
  - desktop/v3/test/v331-path-privacy.test.mjs
  - desktop/v3/test/v331-upgrade.test.mjs
  - desktop/v3/test/episode-learning.test.mjs
  - desktop/v3/test/v33-judgments.test.mjs
  - desktop/v3/test/desktop-v33.mjs
  - desktop/v3/test/v33-history-to-decision.test.mjs
  - desktop/v3/test/desktop-v32.mjs
  - desktop/v3/package.json
  - tests/integration/T21-recovery.test.ts
  - deploy/runtime/upgrade-research.ts
  - tests/support/pilot-rehearsal.ts
  - tests/e2e/T15.spec.ts
  - tests/recovery/T22-sources.test.ts
  - docs/plans/PAtrick设置简化与委托恢复-技术设计.md
  - tests/integration/T08.test.ts
  - tests/integration/local-operation-settings.test.ts
  - tests/integration/pr-delivery-local-pat.test.ts
  - tests/e2e/settings-materials.spec.ts
  - tests/e2e/settings-preferences.spec.ts
  - tests/e2e/settings-operation.spec.ts
  - tests/e2e/settings-interaction.spec.ts
  - tests/e2e/settings-feishu-fixture.ts
  - tests/e2e/settings-workbench.spec.ts
  - tests/e2e/T16.spec.ts
  - tests/e2e/T17.spec.ts
  - tests/e2e/T19.spec.ts
  - tests/e2e/T24-responsive.spec.ts
  - tests/e2e/settings-layout.spec.ts
  - tests/integration/collection-github.test.ts
  - tests/visual/T24-settings-index.spec.ts
  - tests/benchmarks/setup.mjs
  - tests/unit/setup-ui.test.tsx
  - tests/unit/v2-lite-ui.test.tsx
  - tests/integration/local-bootstrap-auth.test.ts
  - tests/integration/feishu-live-channel.test.ts
  - tests/integration/T20-feishu.test.ts
  - tests/unit/T25-feishu-provider-protocol.test.ts
  - tests/unit/feishu-probe.test.ts
  - tests/visual/T24-feishu.spec.ts
  - tests/e2e/T18.spec.ts
  - tests/integration/setup-onboarding.test.ts
  - tests/e2e/settings-delivery.spec.ts
  - tests/e2e/settings-collection.spec.ts
  - tests/e2e/settings-execution.spec.ts
  - .github/workflows/ci.yml
  - .github/workflows/release-darwin.yml
  - .github/workflows/release-desktop.yml
  - package.json
  - scripts/doctor.mjs
  - scripts/lint-wiki.mjs
  - scripts/check-release-evidence.mjs
  - tests/unit/desktop-macos.test.ts
  - tests/unit/one-click-install.test.ts
  - tests/unit/zero-friction-install.test.ts
  - tests/unit/local-setup.test.ts
  - tests/benchmarks/workspace.mjs
  - tests/unit/install-deps.test.ts
  - tests/unit/markdown-store.test.ts
  - tests/unit/web-api-responses.test.ts
  - tests/integration/T18-suggestions.test.ts
  - tests/integration/T02.test.ts
  - tests/integration/work-orchestrator-e2e.test.ts
  - docs/plans/PAtrick架构精简与性能预算-技术设计.md
  - tests/integration/workspace-docs.test.ts
  - tests/e2e/settings.config.ts
  - tests/admission/T23-harness-closure.test.ts
  - docs/plans/PAtrick-设置端到端验收与修复.md
tags: [testing, ci, verification, vitest, github-actions]
---

# 测试矩阵、发布证据与双平台 CI

**Mac 构建复验**　已安装锁定的依赖且缓存 Electron 运行包时，断网运行桌面端的 `npm run pack:mac`。核对产物 SHA-256、挂载卷、应用签名与 `app.asar`，再对主程序运行实包验收。缺少对应架构的校验值应中止。

**3.3.3 回归**　在桌面目录执行 `node --test test/agy.test.mjs test/v333-*.test.mjs test/v33-history-to-decision.test.mjs test/v331-associate.test.mjs test/episode-learning.test.mjs` 和 `npm run test:learning:ui`。验证认证超时只恢复未发页、限额不绕过、转述不改旧标准、整条脱敏复核、多页拒绝、重复位置、升级重开、旧依据隔离、当前要求优先、多条规则共存和跨项目拦截。按消息与产物分开验收代答、交还和交付。该对照不添加本人证据。

**3.3.2 回归**　在桌面目录执行 `node --test test/v332-*.test.mjs test/v331-associate.test.mjs test/v32-e2e-integration.test.mjs` 及 `npm run test:learning:ui`。覆盖重复位置、多字节、隐私代号、作用范围、旧版证据、本机查看、并发撤权和迟到响应。随机组与按线索抽样分报，模型输出仅作参照，不能代表本人盲评。

**3.3.1 实证**　从 `desktop/v3` 运行 `node --test test/v33*.test.mjs test/episode-learning.test.mjs test/learning-privacy.test.mjs`。检查未核实输入零外发、普通任务误建、请求级代号、项目补关联不重发、同对象代答及授权中断恢复。真实历史按独立批次保留清单、先验判读和原文核对，仓库只保存匿名统计。原始与二次意见有分歧时均保留，缺少本人盲评须注明。

**V3.3 桌面学习**　在 `desktop/v3` 执行 `npm run build`、`npm test`、`npm run test:acceptance`，另用 `npm run test:learning:ui` 验证合成快照的中英文控件。Mac 临时签名打包后，设置 `APP_BIN` 指向应用的 `Contents/MacOS/PAtrick`，执行 `npm run smoke` 及 `npm run test:acceptance:app`。[原生格式合成回放](../../desktop/v3/test/v33-history-to-decision.test.mjs)覆盖目录、学习、问答授权、原话回读、撤回。真实留出集的统计单独报告。

T21 恢复测试先等待观察器开始读回，再触发受控的中止信号。从中止开始检查原有的 25 ms 响应界限，避免把前置鉴权和数据库准备计入读回。测试同时校验生产代码传入的策略期限。

`T15` 使用跨页任务测试全选、跳过不可操作项、暂停与停止、两个决定、自填和委托。飞书回归使用隔离长连接服务，核对本人回复、未配置、额度不足、账务状态及撤销权限。

`settings-collection` 核对GitHub 和目录一次提交、重复保护、320 像素视口、键盘顺序及登记后令牌重置。`T18` 核对仅允许两类来源。`settings-materials` 模拟系统选择器返回路径和取消，使用真实临时目录验证接通与索引。`feishu-probe` 验证代理地址边界和错误分类。`settings-interaction` 用隔离服务检查失败后修正、自动接入、独立私聊授权和重启。`T24-feishu` 覆盖双语导航和无实时核验器时拒绝保存。

`settings-delivery`、`local-operation-settings` 和 `pr-delivery-local-pat` 验证分页多选、只允许合并的配置、重启和停用、提交变化、分支保护和重复确认。出站 GitHub 操作仅使用模拟服务。`T08` 核对委托恢复后旧授权仍然撤销。`settings-workbench` 覆盖同一会话跨页读取和停止后刷新浏览器，再明确确认恢复委托。

`settings-layout` 在 1280、768、390、320 四档宽度检查中英文设置首页和分组的导航、内容宽度与首卡位置。`PATRICK_LAYOUT_CAPTURE=1` 在测试输出目录保留对照截图。`collection-github` 通过隔离服务验证格式拒绝、读取范围、错误映射和凭证保密。`T24-settings-index` 另验缩放、键盘及受限会话。

`settings-workbench` 使用同一组视口和本机隔离实例核对七个业务页。覆盖空状态的真实操作、已有默认委托、搜索与筛选焦点、工作区分类以及请求失败后重试。`T16`、`T17`、`T19` 和 `T24-responsive` 补充可信控制与回执、偏好读取、时段切换及真实浏览器缩放检查。

`T02` 核对 `0036` 部分索引的范围、队列优先级和重新入队，再验证 `0037` 升级保留已有单仓目标、凭据引用与配置版本，默认不授予合并权限。

`settings-execution` 覆盖窄屏引导、减少动效、读取重试、密钥与地址错误分流、成功跳转、跳过后草稿恢复及本机工具按需探测。运行 `node --import ./scripts/ts-loader.mjs tests/benchmarks/setup.mjs` 比较完整状态、首次表单和启动判断三种请求。耗时依赖本地命令，基准不作为跨机器固定时限。

该套件同时确认构建后的内嵌 SVG 能解码，标签页与引导字标使用相同地址。独立的 Web 文件仍受 Darwin 发布清单校验。

`local-bootstrap-auth` 逐项检查五个本机调用者，飞书仅有咨询写入权。重复启动不得恢复飞书或 Web 的已撤销授权。

`feishu-live-channel` 覆盖直接核验企业与配对时核验企业两条路径，以及本人绑定、重复投递、撤权和卡片正文。`feishu-probe` 区分企业权限、凭据错误与限流。`T05` 验证 GitHub 长任务续期、旧租约失效、响应截断重试、内容复用和失败时不提交部分修订。`setup-onboarding` 覆盖仓库分页与拒绝跨来源凭据。设置端到端套件通过本机替身验证聊天追问、主动清空上下文与 GitHub 仓库选择。

PAtrick 的质量验证涵盖静态检查、知识库一致性检查、契约测试、单元测试、集成测试、恢复隔离测试与双平台真实 GitHub Actions CI。

飞书验收分三层。`zero-friction-install` 在仓库之外初始化打包的 SDK。`feishu-live-channel` 在回环 WebSocket 上测试生成配对码主动唤醒接收器和 SDK 展平事件。`settings-interaction` 验证连接前隐藏配对码，确认本人、拒绝并重新配对、回信验证和启用入口均可在不点击刷新按钮的情况下完成。

`T25` 分别验证自建应用租户令牌与离线 OAuth 协议。`T20` 验证不确定回执只能由所有者指定原测试重新预览，发送中和已发送的测试不能替换。浏览器用例以回环服务模拟无发送权限、发信后断线、刷新恢复、旧回复错配和新消息回传，检查预览不发信。

## 1. 标准本地验证命令清单（[package.json](../../package.json)）

```sh
npm run lint                      # ESLint 10 全局代码检查
npm run lint:wiki                 # 校验 AGENTS.md、skills/ 与 wiki/（sources/、链接、无孤儿页）
npm run typecheck                 # 根 tsconfig + @patrick/web 类型检查
npm run build -w @patrick/web     # 打包 React Web 工作台静态产物
npm run build:standalone          # 打包零 node_modules 自包含服务端归档与 manifest.json
npm run test:t00                  # node:test 执行 T00 锁定设计输入与 registered-mac 门禁
npm run test:unit                 # Vitest 单元测试（含 zero-friction-install、wiki-and-skills、desktop-macos 等）
npm run test:contract             # 协议与事件契约测试
npm run test:integration          # HTTP/SQLite/编排/E2E 集成测试
npm run test:settings:e2e         # 生产 Web 构建 + Chromium 对真实本机服务的设置流程
npm run test:recovery             # 恢复与隔离门禁测试（T22/T25）
node scripts/doctor.mjs --json    # 只读宿主环境检查（ok: true）
for dir in release-evidence/*/; do node scripts/check-release-evidence.mjs "$dir"; done
```

使用 `node --import ./scripts/ts-loader.mjs tests/benchmarks/workspace.mjs` 独立复测本机认领、三路比较、重启核对、空库重建、复扫、500 篇批量更新、计数与查询。另报进程峰值 RSS。基准采用临时文件数据库，须将新源码纳入 Git 跟踪后再计数。详见[性能基线](../../docs/plans/PAtrick架构精简与性能预算-技术设计.md)。

`web-api-responses` 验证授权范围、异常正文与写入回执。`T18-suggestions` 覆盖需求分析、修订失效、去重和确认后派发。`markdown-store` 覆盖扫描时路径替换、批量增删、索引缺行与脏数据恢复。`install-deps` 验证两种启动入口和无效端口。沿用 CI 顺序，单元测试之后才给契约、集成和恢复测试设置 `PATRICK_AUTOLOOP_SRC`，避免影响离线安装夹具。

## 2. 跨平台 CI 矩阵（[ci.yml](../../.github/workflows/ci.yml) & [release-desktop.yml](../../.github/workflows/release-desktop.yml)）

- **触发条件**：`ci.yml` 覆盖所有 `pull_request` 及推送至 `main`；`release-desktop.yml` 支持 `workflow_dispatch` 与 `v*` 标签构建桌面/standalone 分发制品。
- **并发与矩阵配置**：`fail-fast: false`，并行运行 **`verify (ubuntu-latest, 26.13.0)`** 与 **`verify (macos-latest, 26.13.0)`**（Node `26.13.0`）。
- **步骤流水线**：`npm ci` → `npm run lint` → `npm run typecheck` → `T00 native contract` → `Unit tests` → 准备固定 Hub 版本 → `Contract tests` → `Integration tests` → `Recovery tests` → `Release evidence`。
- 契约和集成套件通过 `PATRICK_AUTOLOOP_SRC` 共用经过提交与文件摘要校验的 Hub 源码。准备源码在业务用例计时之前完成。本机静态检查与 Vitest 排除 `.worktrees/` 和 `.superpowers/` 内的其他检出。
- Linux CI 在恢复测试后安装 Chromium，运行设置端到端测试。测试启动独立的回环服务并使用临时数据目录，外部协议可使用本机供应商替身。当前验收范围见[技术设计](../../docs/plans/PAtrick设置简化与委托恢复-技术设计.md)。[旧版设置验收清单](../../docs/plans/PAtrick-设置端到端验收与修复.md)仅供历史对照。
- Darwin 发布候选作业验证执行器辅助材料随签名候选归档完整收录，并覆盖缺失文件、额外文件、入口不匹配以及模块分片不可达的拒绝路径。
- **Node 26 兼容验证（额外防御）**：后端源码与测试可执行以下过滤检查确认无不可擦除语法：
  ```sh
  ./node_modules/.bin/tsc --noEmit --erasableSyntaxOnly 2>&1 | grep -v "^apps/web/" || true
  ```

## 3. 平台条件用例说明与端到端安装测试

| 测试文件 | Linux (`ubuntu-latest`) | macOS (`macos-latest`) |
|---|---|---|
| [local-setup.test.ts](../../tests/unit/local-setup.test.ts) 和 [workspace-docs.test.ts](../../tests/integration/workspace-docs.test.ts) | 验证协议与密钥作用域、目录热切换、重启恢复、旧编辑器写入条件及路由门禁 | 同左，并用本机 CLI 探测和 Swift 编译验证桌面启动路径 |
| [desktop-macos.test.ts](../../tests/unit/desktop-macos.test.ts) | 7 项跨平台 `.app` 骨架/Swift 符号/架构校验通过，1 项原生编译按 `test.skipIf(process.platform !== 'darwin')` 跳过 | 全 8 项通过，调用真实 `/usr/bin/swiftc -warnings-as-errors` 编译 `PAtrickMenuBar.swift` 并校验 Mach-O 魔数 |
| [zero-friction-install.test.ts](../../tests/unit/zero-friction-install.test.ts) | 全量通过（含仓库外零 `node_modules` 启动 `server.mjs` 全链路、`node:sqlite` + FTS5 trigram 高亮、`server.ts` 四态诊断页边界与迁移清单篡改负例） | 全量通过（`dash -n` 按宿主机是否安装 `dash` 条件执行） |
| `tests/recovery/T22-installed-generation.test.ts` | 按平台跳过（20 用例） | 完整编译测试原生已安装代次生命周期（20 用例） |
| [one-click-install.test.ts](../../tests/unit/one-click-install.test.ts) | 验证 `install.sh` POSIX 兼容性/沙盒幂等安装、`patrick` 后台守护进程生命周期、LaunchAgent 三模式 XML 与便携打包 | 额外在真实 macOS 上以 `/var/folders` 符号链接路径验证 `patrick` shim 入口 |

## 4. 每次提交前的强制流程

详见 [AGENTS.md](../../AGENTS.md) 与 [patrick-commit Skill](../../skills/patrick-commit/SKILL.md)：提交代码前须根据修改影响更新 `wiki/` 与 `AGENTS.md`，并跑通 `npm run lint:wiki`、`npm run lint`、`npm run typecheck` 及受影响测试。

参见：[工程不变量、锁定资产与编码红线](./invariants-and-guardrails.md)、[一键安装、CLI 与 macOS 菜单栏启动器](../modules/installer-cli-and-macos-app.md)。

[V3 模块](../modules/desktop-v3.md)在 `desktop/v3` 下运行 `npm test`。`npm run test:acceptance` 运行合成验收，覆盖历史与持续学习、通用标准、独立作答、代答及联网调研的证据校验。设置 `PATRICK_LIVE=1` 后可按验收记录运行 `test/live-internet.mjs`，仅用于获准的真实账号和公开测试题。Mac 解包后设置 `APP_BIN` 运行 `npm run test:acceptance:app`。真实账号调用与合成回放分开，实名盲评不能使用合成标签。详见[桌面验收记录](../../desktop/v3/ACCEPTANCE.md)。

### 旧版安装回归

T23 的已安装控制器在可迁移包内实际打开随包的原生数据库驱动。升级演练使用已批准的来源修订来验证恢复写入门禁。T25 演练先验证采集仅产生建议，再由本人确认生成唯一工作。Mac 测试须使用可独立迁移的 Node 26。该要求仅涉及旧控制器。

**3.3.4 回归**　在 `desktop/v3` 下运行 `node --test test/manual-followup.test.mjs test/composer-state.test.mjs test/native-chat.test.mjs test/v33-history-to-decision.test.mjs`。固定四个应答和八个应询问，合成原生接收端逐条核对。`node test/desktop-composer.mjs` 在已构建的 Electron 或指定的 `APP_BIN` 内验证键盘、切换工作、带图片关联与取消。真实测评按协议和来源分组，已完成的历史不因界面变化而重发。

**3.3.5 回归**　在桌面目录执行 `node --test test/v335-*.test.mjs test/v331-associate.test.mjs test/v33-history-to-decision.test.mjs` 和 `npm run test:learning:ui`。检查限制和撤回、登记和旧证明、无提议和仅供参考、相同对象与无关规则的手答和代答。独立留出事先封存，诊断、随机组和定向组分别报告。

**3.3.5 审阅回归**　上述用例新增同一保存参数的空格变体、不同值同时登记、既有版本保护、同一对象的结构助词和不同对象的前置建议。所有原句均为虚构，失败必须保留。

**3.3.6 回归**　在桌面目录运行 `node --test test/v336-*.test.mjs test/v33-history-to-decision.test.mjs test/v331-associate.test.mjs`。覆盖行首编号、上下文限制、证据唯一性、旧回执、真实发送路径与重启。对照组与实验组共同封存后再查看标签。只差编号另列，不能修改事前规定的严格评分。

**3.3.7 验收**　在 `desktop/v3` 运行 `node --test test/{v337-deadline,codex,agy,episode-learning,v33-recovery}.test.mjs` 和构建后的 `npm run test:learning:ui`。两端都模拟 77.255 秒准备、18 秒回答以及各自到期的前后边界。覆盖抢占、取消、送达不明、来源读取消、持久化、重试范围变化和双语界面。合成时间只检验截止规则，真实耗时和召回另列。

**3.3.8 清单回归**　在桌面目录运行 `node --test test/{v338-items,learning-privacy,v331-associate,v33-history-to-decision}.test.mjs`。核对顺序、句末符号、换行、共同限制、操作与否决，检查新旧协议只读重建。独立题按题族评分。真实处理端的整份命中、未返回和新建档的用途另计。详见[历史学习验收](../../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**独立题族**　`v338-family.test.mjs` 校验回归集原始摘要，固定旧版成功题号和五种负例的既有复核位置。整组计一票，漏收与误放分开核对。仅虚构数据进入版本库。

**3.3.8 真实留出**　[实测记录](../../docs/plans/PAtrick-V3.3/历史学习验收.md)分列原诊断、随机九与定向四。独立标注、原引用命中、生效、引用权限和本人后续选择分别验收。只向登记过该来源的处理端交出可用输入。额外全量标注只报告分歧，不在揭晓后改分母。

**3.3.9 历史学习隐私**　在桌面目录运行 `node --test test/v339-*.test.mjs test/v33-history-to-decision.test.mjs test/learning-privacy.test.mjs test/v331-path-privacy.test.mjs` 与 `npm run test:learning:ui`。覆盖虚构中英文场景、字段组合、跨页关联、提取与复核、确认后中断、旧版回执、撤回与重启。按每条最差值判定，分别报告错放、只留本机和普通需求误拦。虚构题首次揭晓后只能作回归。真实对照先封存样本和评分规则，旧版也受新版的发送前限制。

**启动预览顺序**　在桌面目录运行 `node --test test/startup.test.mjs test/recovery.test.mjs`。核对慢回调期间修改资料，必须保留未引用文件并拒写。异步回调报错时只提示预览未确认，不展示内部异常。

**3.3.10 适用条件与复核**　在桌面目录运行 `node --test test/v3310-*.test.mjs test/v331-associate.test.mjs test/v333-review.test.mjs test/v336-witness.test.mjs test/v33-history-to-decision.test.mjs test/v33-view.test.mjs` 和 `npm run test:learning:ui`。模拟复核误判完整、句末证据、复核后退回、旧协议直接入库与项目补关联。检查同页独立标准授权、原稿不变、两次重启及独立手工修订。线上评价按组别锁定正文摘要、预标注、旧版和待测版回执。只提交去标识计数。

**3.3.10 实包与真实回测**　合入后通过桌面 1,290、界面 17、验收 121、实包 29 项。诊断完成 12/13，Antigravity 仅回放 4 份，保留 1 份未确认。随机十一和定向六共 10 个新会话的 17 条提议均未进入生产复核。参见[原句对照与未生效原因](../../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.11 追加要求**　在桌面目录运行 `node --test test/v3311-*.test.mjs test/v331-associate.test.mjs test/v339-receipts.test.mjs test/v3310-*.test.mjs`。736 条虚构输入检查原句的两部分、邻句限制和原有表达。分别测试能进入复核、复核成功、实际收录及后续使用。参见[同题对照和验收](../../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**第十二组与实包**　3.3.11 合并后通过桌面 1,329、界面 17、验收 121、实包 29 项。新留出 7 个会话没有一致长期正例，上一组回归从零次到一次复核但未实际收录。参考[分组对照和反例](../../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.12 逐字补证**　在桌面目录运行 `node --test test/v3312-postposed.test.mjs test/v331-associate.test.mjs test/v339-receipts.test.mjs test/v3311-*.test.mjs`。覆盖固定说明适用范围、一个字节的差距、混版、代号、完整义务、已登记与补登记、两次重启和撤回。真实客户端的虚构输入按两端、批次、实际送达次数与原话逐条核对。新增要求和整条消息分别评分，末句丢失不能算整条成功。

**旧版本测试**　在桌面目录运行 `node --test test/episode-learning.test.mjs test/v332-cases.test.mjs test/v331-associate.test.mjs`。用测试写入器在首次启动时生成完整的旧协议记录。只覆盖两处版本号得到混版反例，必须保留可见提示且无法检索。

**3.3.12 主干实包**　桌面 1,349、学习界面 17、验收 121、实包 29 项。第十三组 6 个随机会话和 2 个定向会话分开揭晓。另重跑第十一组，标准从 0/3 到 1/3。详见[测试与未验项](../../docs/plans/PAtrick-V3.3/历史学习验收.md)。

**3.3.13**　在桌面目录运行 `node --test test/v3313-*.test.mjs test/v331-associate.test.mjs`。覆盖单次许可、周期分工、能力描述、混合原话、同页错位和补登记。`npm run test:learning:ui` 核实批次曾经生效的数量与当前可用状态分开显示。两端同结果回放单列，不能代替使用真实处理端的独立运行。

代答比较必须核实原答案、引用来源和权限。已登记、补登记、重启测试分别覆盖无关操作、同名对象、字段重合、版本变化和撤权。

**3.3.13 复测**　核对两个语言版本都标清「本批曾生效」包含仅供参考的条目。跨页检查的旧操作样例要带版本与独立复核证据。在虚构副本中跳过跨页核对时，两种写入状态均须测试失败，确保真实的保护逻辑确实受测。

**3.3.13 最终核对**　[真实留出、对照试验与打包结果](../../docs/plans/PAtrick-V3.3/3.3.13-原文核对与改进试验.md)按完整原句、类别、作用域和当前版本评分。单列模型事后分歧和未核实项。本人选择与交付证据仍不足，不能用未发生代答当作正确。默认分支与例外合并、持续词过滤均未启用。实包用虚构数据验收，真实记录另用隔离运行时检查。复审另发现 3.3.13 对两种拒绝措辞漏拦，234 条原有题通过不能代表新表达也安全。

**3.3.14**　在桌面目录运行 `node --test test/v3314-consent.test.mjs test/v339-privacy.test.mjs test/learning.test.mjs test/v332-cases.test.mjs test/v33-view.test.mjs test/v331-associate.test.mjs`。两组虚构数据按首次测试和修订后回归分开统计，按整条输入检查提取及复核的可见内容。额外验证普通要求误拦、整页隐私占位、跨版回执与新授权边界。

另测重启不重复调用、逐条拒绝错账号复核、换行和紧邻否定问答。工作标题必须先检查完整输入，再决定是否显示。

**3.3.14 全量回归**　在同一来源的两个操作中分别核实安全项和有风险项。测试传入原批次处理计划，另断言错账号不能通过。业务规则中“离线时报告不得自动外发”必须保留为禁止性条件，不能与拒绝学习混为一谈。

**3.3.14 结果**　[原话差异、打包和独立试验](../../docs/plans/PAtrick-V3.3/3.3.14-拒绝保护与原文核对.md)将真实运行、只读回放及虚构判读分列。新增学习调用 23 次均确认，送达不明的旧请求仍未补发。两组共 192 条拒绝均通过最终回归，另有 18/192 条普通话语没有按原文通过。安全改进不能由新增提议数验收。

**3.3.14 条件与例外**　在根目录执行 `node desktop/v3/test/diagnose-conditions.mjs`，加 `--json` 可逐项比较原始提议、解析后候选、复核和实际生效。命令只运行模拟处理端的压力测试。正常退出表示完成测量。保留全部错误、未出现提议和多个失败标记，不把写入数量当作正确率。详见[分组结果](../../docs/plans/PAtrick-V3.3/3.3.14-条件对照与长会话.md)。
