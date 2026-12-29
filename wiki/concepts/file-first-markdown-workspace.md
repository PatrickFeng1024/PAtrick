---
title: "文件真源 Markdown 工作区与三路 Diff"
category: concepts
updated: 2026-12-29
sources:
  - desktop/v3/cognitive-store.mjs
  - desktop/v3/cognitive-files.mjs
  - docs/plans/PAtrick-V3.2/实施与验收.md
  - docs/requirements/PAtrick-V3.0/分身学习/README.md
  - docs/requirements/PAtrick-V3.0/自动学习/README.md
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
  - apps/web/src/features/settings/WorkMaterials.tsx
  - apps/web/src/features/settings/ChooseDirectory.tsx
  - docs/plans/PAtrick业务页与空状态-技术设计.md
  - apps/web/src/features/knowledge/KnowledgePage.tsx
  - apps/web/src/components/workspace.css
  - packages/storage/src/markdown-store.ts
  - apps/service/src/local-setup.ts
  - tests/benchmarks/workspace.mjs
  - apps/service/src/routes/workspace-docs.ts
  - apps/service/src/factory.ts
  - apps/service/src/local-workspace.ts
  - apps/service/src/routes/workspace-settings.ts
  - apps/web/src/features/settings/MarkdownWorkspaceSettings.tsx
  - apps/web/src/components/MarkdownWorkspacePanel.tsx
  - apps/web/src/components/ThreeWayDiffViewer.tsx
  - tests/unit/markdown-store.test.ts
  - tests/integration/workspace-docs.test.ts
  - tests/e2e/settings-markdown-workspace.spec.ts
tags: [markdown, workspace, fts5, 3-way-diff, file-first]
---

# 文件真源 Markdown 工作区与三路 Diff

**12 月 27 日产品增补**　[自动生效目标](../../docs/requirements/PAtrick-V3.0/自动学习/README.md)要求在有效授权内自动确定主题、范围与版本。本人更正优先，冲突只暂停重叠条件。旧授权不扩大。

**自主学习设计目标**　[分身学习](../../docs/requirements/PAtrick-V3.0/分身学习/README.md)以完整选择和经历为单位。本人更正与可信经历分开核实。版本自动合并，评测只供质量观察。见[技术规格第 3.6 节](../../docs/plans/PAtrick技术设计-V3.0.md)。

**V3.0 设计目标（待实现）**　个人记忆与判断标准以本地 Markdown 保存，案例作为判断依据。保留既有资料与人工笔记，不新增通用知识提取。分身只设记忆和判断标准两个内容标签。预览草稿不写盘，保存后自动核对是否适用，评测仅供参考。项目目录平级可编辑，对话指定本次目标，工作确认时冻结本次范围。无项目可不选目录，各次对话独立。 首启可分来源授权后台整理现有和归档会话。记忆按范围和期限管理，标准按有效版本回看。 [会话学习评审](../../docs/plans/PAtrick-V3.0/会话学习调研与评审.md)将原句定位、范围内比对和结果回放串联。按来源能力缩小重读量，合成实验不代表首启性能。 [产品设计](../../docs/requirements/PAtrick产品设计-V3.0.md) · [学习范围评审](../../docs/requirements/PAtrick-V3.0/学习范围评审.md) · [技术设计](../../docs/plans/PAtrick技术设计-V3.0.md) · [调研与评审](../../docs/plans/PAtrick-V3.0/技术调研与评审.md) · [项目版技术评审](../../docs/plans/PAtrick-V3.0/项目版技术评审.md)。正文以 Markdown 为准。控制事件记录引用、许可和撤回。并发保存时保留双方版本。下文说明当前实现。

活动目录中的 `.md` 原稿是权威真源。SQLite 中的 `workspace_docs` 与 `docs_fts` 保存派生的全文索引和元数据。外部编辑器可以直接编辑同一批文件。

首次跳过模型配置后打开 `/knowledge`。上方搜索可引用的知识与证据，下方原稿区按文档种类筛选并搜索标题、标签、正文。当前分类为空时保留新建和浏览所有分类的入口。查无匹配时可重置搜索，加载或读取失败不显示空目录提示。新建和编辑本地原稿无需模型。

默认目录为 `<dataDir>/workspace/`。本机「设置 → 工作资料区 → Markdown 保存目录」接受已存在的绝对路径。配置与新根路径的索引在一次 SQLite 事务中更新。提交后切换监听，原稿留在原处。启动参数或 `PATRICK_WORKSPACE_DIR` 可指定受启动配置管理的目录。自定义目录暂时失联时，工作区返回不可用，用户仍可在设置页恢复默认目录或重新选择。

恢复默认目录时重新检查默认路径的解析结果与数据目录的边界，使用恢复动作当时的目录身份。

## V3.2 桌面端

[本机分身](../modules/desktop-v3.md)按全局、项目与工作范围存储 Markdown，以稳定条目 ID 和版本关联证据。主题文件写入由日志记录意图和确认。使用前检查文件摘要、目录身份、授权和来源。检索索引可重建，来源撤回时先隔离受影响条目。升级和外部编辑的验证范围见[实施与验收](../../docs/plans/PAtrick-V3.2/实施与验收.md)。下文记录旧版工作区实现。

## 1. 统一目录拓扑（`WORKSPACE_STANDARD_DIRS`）

本机工作资料页通过系统对话框选择目录，也能手填绝对路径。取消选择、未提交或目录不可用时不写入任何设置。新资料库直接使用已保存的 Markdown 目录，模板初始化需主动勾选。已有独立库保持原址，更换路径需要另行确认。未提供本机工作区接口的服务保留单独的资料库路径输入。

| 相对目录 | 语义类型 (`WorkspaceDocKind`) | 用途 |
|---|---|---|
| `knowledge/*.md` | `knowledge` | 沉淀知识笔记、调研复盘与背景材料 |
| `standards/*.md` | `standard` | 当前生效的判断标准与工作规则 |
| `standards/candidates/*.md` | `candidate` | 待确认或待审阅的标准候选 |
| `cases/*.md` | `case` | 代表性历史案例与评估样本 |

[markdown-store.ts](../../packages/storage/src/markdown-store.ts) 内置零依赖 YAML Frontmatter 解析器（兼容标准知识笔记与 `SKILL.md` 的 `name`/`description` 字段），缺省 Frontmatter 时自动提取首个 `# H1` 标题。

## 2. 安全读写、SHA-256 并发控制与原子落盘

1. **路径逃逸拦截（`normalizeWorkspaceRelPath`）**：禁止 `..`、绝对路径、`\0` 字节及非 `.md` 后缀；并通过 `realpathSync` 验证实际解析路径始终位于工作区根目录下，防止符号链接越狱。
2. **原子写盘**：先写入 `.tmp.<uuid>` 临时文件再 `renameSync` 覆盖目标，并在同库事务中同步更新 `workspace_docs` 和 `docs_fts`。
3. **SHA-256 乐观并发锁（`409 WORKSPACE_DOC_CONFLICT`）**：写删请求携带 `expectedSha256`（或 HTTP 字段 `expected_sha256`）与磁盘现有文件哈希不匹配时拒绝覆盖并抛出 `WorkspaceDocConflictError`，前端提示刷新或使用三方 Diff 合并。
4. **原稿目录绑定**。浏览器在原稿操作中传递 `workspace_dir` 和 `workspace_identity`。切换目录或在原路径替换物理目录会返回 `409 WORKSPACE_DIRECTORY_CHANGED`，编辑器保留草稿。

## 3. FTS5(trigram) 检索与跨平台文件监听

全量核对重新读取和散列每份原稿。macOS 用 `O_NOFOLLOW_ANY` 打开规范目录中的真实文件，其他平台核验真实路径和文件身份。打开后从同一描述符取属性、确认普通文件并读取。扫描前后复核根目录身份，同大小同修改时间的覆盖仍会被发现。

新实例在写事务内核对元数据数量、路径、标题、摘要、正文、标签、前置字段、时间与哈希。每一行都相同时可保留原索引。有偏差或需要持久化目录切换时，原子清空两张表后用预编译语句重建。增量修改将已删除和需替换的路径作为一个 JSON 数组绑定，单次扫描全文表清理旧行，再写入新内容。`countDocs()` 复用目录检查，直接让 SQLite 返回数量。

- **中英文子串搜索（`searchDocs`）**：`docs_fts` 启用 `tokenize='trigram'`，对长度 `>= 3` 的词条走 `FTS5 MATCH`；对 1–2 字的中文短词（如 `"轻"`、`"架构"`）自动回退到转义后的 `LIKE` 精确匹配，并返回围绕命中词的 `snippet`。
- **目录实时监听（`startWatcher`）**：
  - Linux 下通过递归遍历子目录挂接非阻塞 `fs.watch({ persistent: false })`。
  - **macOS 与 Windows 优化**：由于新建子目录后立即写文件在 macOS `kqueue`/FSEvents 上可能存在事件窗口竞争，`startWatcher` 在 `darwin`/`win32` 上采用原生 `{ persistent: false, recursive: true }` 监听，并配合一个 `unref()` 增量扫表定时器（`200–1000ms` 区间）仅当检测到实际增删改（`synced > 0 || removed > 0`）时补发 `onSync`，保证跨平台一致触发。

## 4. 基于 LCS 的三路 Contrast/Merge（`computeThreeWayDiff`）

先剔除相同前缀。共同后缀的首行若在任一侧剩余前段重复，保留完整后段做比较以维持原有平局处理。优先在半宽 4 的对角带内求插删距离，必要时扩到 32，再按剩余容量决定是否使用全矩阵。单个分数矩阵最多 16 MiB。超过预算且无法精确对齐时保留整块分歧供人确认。连续对齐的行一次生成一个块。

给定 `(base, current, incoming)` 三份文本，通过行级最长公共子序列（LCS）识别 `unchanged`、`incoming_only`、`local_only`、`conflict` 四类块（Hunk）：
- 当零 `conflict` 时直接输出可落盘的 `merged` 文本；
- 当存在冲突块时交由 Web 端 [ThreeWayDiffViewer.tsx](../../apps/web/src/components/ThreeWayDiffViewer.tsx) 展示逐块差异辅助人工抉择。

参见：[v2-lite 轻量化演进架构](./v2-lite-architecture.md)、[SQLite 存储、node:sqlite 与迁移体系](../modules/storage-and-migrations.md)、[Web 前端工作台与导航契约](../modules/web-workbench.md)。
