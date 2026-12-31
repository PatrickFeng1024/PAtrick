# PAtrick V3.4 技术设计与实施架构

**一句话**　在**完全不兼容旧版、零包袱的独立数据目录与 SQLite WAL 架构**上，用本机确定性引擎守住“来源核实、位置绑定值级 HMAC 脱敏还原、拒绝轮次物理剔除、JSON 信封与头中尾哨兵防截断、双生效模式原子确认、8 项权限门控、外部污染粘性锁与防篡改审计”，用三元预算自适应大窗口（架构上限 400K）+ 模型族校准两阶段隔离智能体 + 受控并发池承担全部语义提取与独立复核。

V3.4（设计稿，协议 `episode-3.4.0`，数据库 schema `v3.4.0`）· [V3.4 产品设计](../requirements/PAtrick产品设计-V3.4.md) · [窗口扩展与多方案盲测报告](PAtrick-V3.4/200K窗口与多方案盲测报告.md)

---

## 1　架构总览与核心设计原则

V3.4 彻底摆脱历史包袱，确立四条架构公理：

1. **全新起点，零旧版兼容**：不读取、不迁移、不回放 V3.3 及更早版本的任何记忆、判断标准、回执、协议或权限开关；新建独立主版本数据目录（`<appData>/v3.4/`），仅首启提供只读并存冲突检测与可选的**单向禁学路径/指纹导入**（零记忆正文）。
2. **宿主确定性边界 vs 智能体语义理解**：退役 V3.3 中混杂词法猜测的 `learning-statements.mjs`（1,941 行）、`learning-units.mjs` 预切句（129 行）及 `experience.mjs:safe()`（583 行）；语义判断全部交由隔离零工具智能体完成。
3. **三元窗口预算 + 头中尾哨兵防截断**：窗口上限同时受制于 `min(400_000 tokens, modelContextWindow - reserveTokens, maxPayloadBytes)`，在**最终 `stdin.write` 线协议报文层**计量，并通过每窗唯一 **头/中/尾三枚 CSPRNG 哨兵**检测静默尾部或中部截断。
4. **“理解”与“代答副作用”正交解耦**：学习所得规则不自带执行权；代答必须通过 **生效模式门控（`confirm_first_use` 默认 / `auto_apply`）** + **8 项权限门控（“就高不就低”、结构化工具载荷校验、外部污染粘性锁、复合原子拦截、抗拆分定量上限、熔断、明文/间接凭据硬禁、写前防篡改审计）**。

```mermaid
flowchart LR
  SRC["原生 Codex / 原生 AGY / Orca 顶层日志"] --> L0["L0 发现去重 + 首启并存检测"]
  L0 --> PRE["全会话前置预扫: 永久禁学清单 + 会话级拒绝"]
  PRE --> L1["L1 全轮次本人核验 + 剥离注入包装 + 隔离外部引用"]
  L1 --> OPT["单条拒绝物理剔除 + taintedByOptOut 传播标记"]
  OPT --> WIN["learning-window.mjs 三元预算滑窗 + 助手保选项展开"]
  WIN --> SCH["learning-scheduler.mjs 并发池 c=1/c=3 + 5h 额度守卫"]
  SCH --> PRIV["learning-privacy.mjs 32B HMAC 值脱敏 + 三枚哨兵 + 线协议计量"]
  PRIV --> E1["Stage 1 隔离零工具提取 (选槽后 fsync sending -> 600s)"]
  E1 --> ANC["三哨兵校验 + 位置绑定还原 + UTF-8 锚点 + staged"]
  ANC -->|"有候选 或 AGY-S6 补漏"| E2["Stage 2 分批复核 (Codex=S2 / AGY=S6)"]
  E2 --> GATE["全字段残留阻断 + 双向冲突标记 + 禁静默升 global"]
  GATE --> DB["V3.4 独立 SQLite WAL 单写队列 + 脱敏 Markdown 镜像"]
  DB --> AR["auto-reply-gate.mjs 双生效模式 + 8 项权限 + 粘性污染锁 + 熔断"]
  AR --> AUD["rule_audit_logs 写前哈希链审计 (失败阻断)"]
  AUD --> ACT["发答复或审批卡放行 (凭据守卫 + epoch 栅栏 + 信任边界声明)"]
```

---

## 2　全新无包袱数据架构（SQLite WAL + 脱敏 Markdown 镜像）

### 2.1　数据目录隔离、单实例锁与首启并存保护

- **物理隔离与单实例互斥**：V3.4 使用独立主版本目录 `<appData>/v3.4/`（数据库 `patrick-v34.db`，权限 `0600`；目录 `0700`）。启动时强制获取 Electron `app.requestSingleInstanceLock()` **及** 数据目录 `flock` PID 文件锁，防止双进程并发分叉审计链或写坏 Markdown 镜像。**不打开、不改写、不删除任何旧版数据目录**，不改动本机原始聊天日志。
- **首启禁学确认硬门禁**：`app_meta.exclusion_list_confirmed` 初始为 `0`；为 `1` 前主进程硬拒绝任何在线学习请求（返回 `EXCLUSION_CONFIRM_REQUIRED`）。
- **可选单向只读导入 `importLegacyExclusionsReadOnly()`**：
  - 使用 `O_RDONLY | O_NOFOLLOW` 拒绝软链/FIFO、设文件大小上限；若旧库为 SQLite，强制 `{ readonly: true }` + `PRAGMA query_only = ON` + `PRAGMA trusted_schema = OFF`（防恶意视图/触发器执行）。
  - 旧禁学目录若因未挂载等原因 `realpath()` 失败，**原样保留为 unresolved 条目（fail-closed）**而非静默丢弃；路径匹配统一做 **APFS 大小写不敏感 + NFC 归一化 + 路径分隔符边界匹配**（`/proj/app` 不误伤 `/proj/app2`，主仓禁学自动覆盖其 worktree）。
  - **哈希算法核对**：导入旧 `suppressed_fingerprints` 前核验指纹算法版本与归一化口径；不一致则**明示无法直接复用并引导重勾目录/会话**，绝不制造“已导入却 0% 命中”的虚假安全感。
- **并存冲突检测器 `detectLegacyCoexistence()`**：以 `followSymlinks: false` 有界扫描旧版运行进程、快捷键及项目目录既有规则文件（**仅列出位置与占用，绝不自动改写或删除**），提供“停用旧版入口（保留旧文件）”或“在访达中打开”。

### 2.2　V3.4 独立 SQLite WAL Schema

连接初始化强制执行：
`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`
所有并发 worker 写入统一经进程内 **`DbWriterQueue`** 串行提交；遇 `SQLITE_FULL` / IO 错立即切入 `PAUSED_STORAGE_ERROR` 停机告警。

| 表名 | 核心列与约束 | 职责与隐私/并发不变量 |
|---|---|---|
| `app_meta` | `key PK, value_json, updated_at` | `schema_version="3.4.0"`、`exclusion_list_confirmed`、`activation_mode`（默认 `confirm_first_use`）、`engine_profile`（默认 `s2`，过门禁后切 `s8_hybrid`）、`concurrency_tier`（`economy\|fast`）、`quota_pause_5h_pct`（默认 `20`）、`quota_pause_weekly_pct`（独立配置）、`auto_reply_paused`、`generation_epoch INT`、`consecutive_withdraws INT`、`audit_checkpoint_json` |
| `projects` | `project_id PK, canonical_root, main_repo_root, display_name, pending_rebind INT, updated_at` | 项目改名重绑与 git worktree 默认归属主仓 `project_id` |
| `learning_sessions` | `source, session_id, project_id, canonical_key, status, paused_reason, time_reliability, untrusted_taint_epoch, PRIMARY KEY(source, session_id)` | 持久化 `paused_by_user_phrase`、`INDEX_LAG`/`UNDATED` 与会话级 `untrusted_external_context` 粘性污点 |
| `learning_batches` | `batch_id PK, consent_receipt_json, status, engine_profile, max_calls, calls_used, masked_count_total, generation_epoch, created_at, updated_at` | `consent_receipt_json` 固化 `{schemaVer, noticesAcked: [1,2,3,4], outboundMultiplierNote, scope, ts}` |
| `learning_windows` | `window_id PK, batch_id FK, source, session_id, window_idx, split_gen INT, sub_window_idx INT, stage, batch_slice_idx, delivery_state, transport_cap_bytes, sent_at, completed_at, masked_count INT, staged_json, UNIQUE(batch_id, session_id, window_idx, split_gen, sub_window_idx, stage, batch_slice_idx)` | `delivery_state IN ('pending','preparing','sending','completed','delivery_unknown','superseded_truncated','skipped')`；**获槽后**才落盘 `'sending'` 并 `fullfsync`；`split_gen/sub_window_idx` 避免减半重分窗撞主键 |
| `learned_rules` | `rule_id PK, batch_id FK, category, scope, project_id, topic, statement, trigger_when, exceptions, rationale, risk_tags_json, required_perms_json, risk_tier, status, semantic_version INT, state_rev INT, content_hash, blocked_from_auto INT, user_edited INT, consecutive_only_once INT, consecutive_rejects INT, evidence_ptr_json, verbatim_quote_masked, last_used_at, last_30d_review_at, created_at, updated_at` | `status IN ('active','reference_only','pending_review','conflict','disabled','forgotten')`；零未脱敏原值；**`state_rev` 在每次拒绝/暂不确认/超时/编辑/停用/实质更新时递增**，杜绝旧确认卡复活；**不再存全局 `human_confirmed` 布尔**（按 `rule_confirmations` 精确派生） |
| `learned_cases` | `case_id PK, batch_id FK, project_id, topic, decision_summary_masked, evidence_ptr_json, status` | 一次性案例，**永不自动代答**；Stage 2 补漏禁止把已有案例升格为规则 |
| `rule_confirmations` | `rule_id FK, project_id, confirmed_version INT, decision, decided_at, PRIMARY KEY(rule_id, project_id, confirmed_version)` | 放行查询**强制 `AND decision = 'approved'`**；按 **规则 × 项目 × 语义版本** 独立记录（跨新项目全部规则均须重确认，高危尤甚） |
| `auto_reply_permissions` | `perm_key PK, enabled INT, ttl_mode, granted_app_session_id, expires_at_wall, boot_id, strong_confirmed_at, caps_json, updated_at` | 默认仅 `write_file=1`、`move_to_trash=1`，其余 6 项 `0`；启动时自动清空 `ttl_mode='session'` 授权 |
| `auto_reply_approvals` | `approval_id PK, source, session_id, message_id, action_params_hash, approval_nonce, rule_id, rule_version, perm_points_json, decision, status, expires_at, consumed_at, decided_at, UNIQUE(source, session_id, message_id, action_params_hash)` | `only_once` 原子单次消费（`approved -> consumed`），绑定规范化全载荷哈希 |
| `action_quota_events` | `event_id PK, ts_wall, boot_id, perm_key, file_count INT, byte_count INT, amount_minor INT, currency, target_hash, revoked INT` | **独立于可清理日志的零 PII 计量表**，防清理 `rule_audit_logs` 后重置滚动定量上限 |
| `known_targets` | `target_hash PK, perm_key, scope_key, first_seen_at` | 仅存规范化哈希（`repo+defaultBranch/protectedBranch`、标准化 `To/CC/BCC/webhook`），驱动“首次强制确认” |
| `false_positive_review_queue` | `item_id PK, batch_id FK, rule_id, masked_text, evidence_ptr_json, value_hash, tier, status, created_at` | 敏感残留误报待审队列，仅存脱敏文本+指针+哈希（密钥/证件号硬禁恢复） |
| `rule_audit_logs` | `seq INTEGER PK AUTOINCREMENT, ts, event_type, rule_id, rule_version, project_id, perm_points_json, risk_tier, decision, actor, redacted_summary, prev_hash, entry_hash` | **仅追加 + 哈希链**（触发器禁 `UPDATE`/`DELETE`；见 §6.3 威胁模型与受控清理机制） |
| `suppressed_fingerprints` / `learning_exclusions` / `rule_refs` / `source_links` | `fp_hash PK` / `excl_id PK, kind, value_norm, unresolved INT, scope` / `(rule_id, chat_session_id) PK` / `(source, session_id) PK, backend_kind` | 分别负责防复活、禁学清单、撤回通知推送、Orca 跨源去重与双向“停止新增”联动 |

### 2.3　脱敏 Markdown 镜像与手改防注入

- `learned_rules` 单向原子导出（`tmp + fsync + rename` **+ 父目录 `fsync`**），启动时对 `user_edited=0` 未同步项执行对账补写。
- **转义与消毒**：导出/导入时转义 YAML frontmatter `---`、禁用 YAML 锚点/别名（`&`/`*`）与危险标签（`!!js/function`）、剥离或转义原始 HTML、远端 Markdown 图片（防 `![x](https://...)` 数据外泄）、自定义 URI（`javascript:`/`data:`/`file:`/`vscode:`/`cursor:`/`orca:`）及 bidi 控制符（`\u202A-\u202E \u2066-\u2069`）。
- **手改保护**：若磁盘文件 `content_hash` 变化，置 `user_edited = 1` 绝不覆盖并生成待审差异；**任何被采纳的手改内容均强制 `semantic_version += 1`、`state_rev += 1`、`status = 'pending_review'` 并清空既有 `rule_confirmations`、重跑冲突与 PII 检查**。

---

## 3　模块重构清单与已核实源码修复

| 模块 | V3.4 处置 | 关键职责与修复的真实源码问题（已对照源码行号核验） |
|---|---|---|
| `learning-statements.mjs`（1,941 行） | **删除** | 退役本地正则句法否决、持续词表与 `projectReviewEligible` |
| `learning-units.mjs`（129 行） | **退役预切句** | 删除标点/换行预切碎；仅保留单源 `utf8Range`（禁切多字节/代理对） |
| `experience.mjs`（583 行） | **删除 `safe()`** | 删除非隐私词法整条阻断 |
| `learning-identifiers.mjs` | **收窄** | 仅输出标签类 PII `{start, end}` 与明确第一人称单/会话级拒绝 `{scope: "session"\|"turn"}`（模糊表述 fail-closed） |
| `agy-history.mjs`、`transcript-scanner.mjs` | **L0/L1 修复** | 过滤 `/tmp` 自动化与子智能体；发现 Orca 顶层 `transcript_full.jsonl` 并标注底层 `backend_kind`（缺失 fail-closed 为 `unknown`）；跨 `developer/world_state/turn_context` 配对全部本人发言；剥离注入包装；隔离 `quoted/pasted/attachment`；`UNDATED` 用 mtime 兜底并标 `timeReliability: "mtime_fallback"` |
| `learning-privacy.mjs` | **值级脱敏引擎** | 32B 随机密钥 + per-request nonce、位置绑定还原、单遍分类感知 `scrubKnownAliases`、双跑变体 `assertZeroRawLeak`、全字段落盘检查、高危凭据硬禁强制保留（第 5 节） |
| `learning-window.mjs`（**新增**） | **三元预算滑窗** | `min(400K, modelCap - reserve, maxPayloadBytes)`、最终 `stdin.write` 线协议计量、**`175,000 B (≈170.9 KiB)` AGY 防截断 + 头中尾三哨兵**、动态助手展开、无敏感 `priorCommitments`、`supersedesItemIds`（第 4.1 节） |
| `learning-contract.mjs`、`episode-consolidator.mjs` | **双端校准两阶段** | `engine_profile: "s2" \| "s8_hybrid"`、Strict Schema、Stage 2 收缩算法与 `oldTruncated` 保护、全局 `≤8` 补漏上限、双向 `conflict` 迁移（第 4.2 节） |
| `learning-scheduler.mjs`（**新增**） | **受控并发调度** | `economy (c=1) \| fast (c=3)`、AIMD + `cooldownUntil`、detached OAuth singleflight、5h/周独立配额守卫 + `PAUSED_QUOTA_UNKNOWN`、墙钟跳变检测、`DbWriterQueue`（第 4.3 节） |
| `auto-reply-gate.mjs`（**新增**） | **生效模式与权限网关** | 模式 A/B 原子状态机、`state_rev` 防复活、`only_once` JCS 单次消费、白名单 `isSubstantiveChange`、8 项权限“就高不就低”、粘性外部污染锁、结构化载荷凭据守卫、哈希链审计（第 6 节） |
| `learning-deadline.mjs` | **解除 90s 死锁** | 已核实 `learning-deadline.mjs:3` 硬编码 `windowMs = 90_000` 覆盖了 `600_000ms`；改为显式接收 `{ preflightMs: 60_000, replyTimeoutMs: 600_000 }` |
| `codex.mjs` | **沙箱 + 严格重试** | 新增 `learningProfile`（参考 `searchProfile` 位于 `codex.mjs:102-108`，**但零工具学习态必须剔除 `CODE_HOST` 与任意 `node`**，加 `(deny process-exec)` 仅放行 CLI、加 `(deny file-read-data (subpath PERSONAL))` 仅放行 `AUTH`，并说明 metadata 与 `/tmp`/`/Volumes` 限制）；收敛 `PATH`，忽略 `PATRICK_CODEX_PATH`、`CODEX_HOME`、`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`、`NODE_OPTIONS`、`DYLD_*`、`LD_*`。在 `discover()` 外显式打标 `e.stage = "account/read"`，**仅 `e.stage === "account/read" && preparing === true && code IN ['TIMEOUT','DISCONNECTED']`** 重试 ≤2 次（退避 `500ms/1500ms`，单次超时 `min(20_000, remainingStartupBudget)` 严守总预算 **`60s`**；绝不重试 `LOGIN`/`VERSION`/`QUOTA` 或 `turn/start` 后） |
| `agy.mjs` | **配额/流/日志修复** | 对 `r.error` **截断长度上限后再跑**去 `^` 锚点配额正则（防 ReDoS），兼容 `"5-hour third-party usage limit reached"`（含 `init` 前且带 `conversation_id`），保留 `r.status === "ERROR"`、`r.num_turns === 1`、`r.model === model` 核验；`Promise.resolve(task).catch()` 透传 `ABORT_ERR/TIMEOUT`；拆分 `response ≤ 4 MB`、事件流独立 `≤ 16 MB`（附**单行上限**）；因 `detached: true`，父进程 `SIGKILL` 遗留孤儿进程写 `tmp/agy.log`，启动时扫活 PID 清理孤儿目录并实测 `--log-file /dev/null`；锁版本 `1.6.4/1.6.5` 升级弹窗告警 |

---

## 4　升级版 `S2+` 学习引擎（自适应 400K、三哨兵防截断与并发池）

### 4.1　三元预算自适应窗口、线协议计量与头中尾三哨兵（`learning-window.mjs`）

```text
usableTokens = min(400_000, modelContextWindow) - reserveTokens
maxPayloadBytes = providerTransportBytesCap   // Codex: null; AGY 1.6.5: 175_000 B (≈170.9 KiB)
```

| 提供方 | 模型原生上限 | 预留 `reserveTokens` | 当前实际窗口 | 最终线协议字节上限 | 自动扩容 |
|---|---:|---:|---:|---:|---|
| **Codex** | `258,400`（实测） | `28,000` | **`240K`**（`212K` 可用 + `28K` 预留） | 无 200 KiB 截断 | `≥428K` 模型自动升至 `400K` |
| **Antigravity (`agy` `1.6.5`)** | `~950K–996K` | `28,000` | 按线协议字节动态切窗（约 5–6 万汉字） | **`175,000 B`（≈`170.9 KiB`）** | CLI 修复并压测后放开至 `400K` |

**四项工程防线**：

1. **最终线协议字节计量**：`maxPayloadBytes` **必须测量最终 `stdin.write(...)` UTF-8 整行字节数**（含 `stream-json` 包装、`JSON.stringify` **二次转义**、`systemPrompt` Schema、`old[]`、`candidates[]`、`priorCommitments` 与全部哨兵），绝不在内层正文上提前估算导致出站超 `203 KB`。
2. **头 / 中 / 尾三枚哨兵防截断（同时防尾部截断与中部省略）**：每次调用生成 **3 枚独立 `≥100-bit` 无歧义分组 base32 CSPRNG 哨兵**（如 `XXXX-XXXX-XXXX-XXXX-XXXX`，确认不出现在历史正文，**绝不写入 `systemPrompt`**），分别嵌入信封头部（首轮前）、中部（轮次 `⌊N/2⌋` 后）与尾部（末轮后）。契约强制顶层字段回显 `echoedHeadSentinel`、`echoedMidSentinel`、`echoedTailSentinel`、`evalTurnCount`、`lastTurnId`：
   - 若 JSON 合法且 `evalTurnCount`/`lastTurnId` 匹配，仅单枚哨兵出现明显 1–2 字符抄写笔误 → **同窗口大小重试 1 次**（防误触发剧烈减半）；
   - 若哨兵缺失/多项不符或 `evalTurnCount`/`lastTurnId` 不符 → 判定静默截断，旧窗标 `superseded_truncated`，新建 `split_gen + 1` 将 `maxPayloadBytes` 减半（下限 `64 KiB`、最多减半 3 次）；触底仍失败置 `TRUNCATION_DETECTED` 暂停告警。
3. **动态助手保选项展开（48K / 10K）**：默认单条助手回复放宽至 **`48,000` 字符**（代码块 **`10,000` 字符**），先锁定问号/选项表/方案对比/推荐结论段再折叠冗长日志；**在 AGY `175,000 B` 线协议预算下额外动态钳制单条助手回复 `≤25%` 有效字节预算**（避免 48,000 汉字 ≈ 144 KB 独占整窗）。
4. **整轮先脱敏再切分与超长单轮保护**：
   - **顺序铁律**：必须**先对完整未切分单轮执行 `optOut` 预扫与 `RequestMasker` 值级脱敏**（绝不在敏感值或占位符中间切断）；脱敏后按最终线协议字节复验，超限则先缩 `[CTX]`（常规重叠 `50K`，超长单轮压至 `0`）。
   - **单轮 >`usableTokens` 或 >`175,000 B`**：按段落/换行（若为无换行压缩 JSON/日志则按 UTF-8 字符安全边界）做轮内分片并保留小幅头尾重叠，记录 `(turnId, sliceIndex, sliceUtf8Base)`；**任一分片命中 `optOut` 时将污染标记传播至该轮全部分片**；产出强制 `oversizedSplit = true` 且封顶 `status = 'reference_only'`（模式 A/B 均禁自动代答）。
   - **无敏感 `priorCommitments` 与 `supersedesItemIds`**：跨窗仅传结构化无敏感列表（确定性剔除含 nonce 占位符或命中内存 `sessionKnownValues` 的分句）；前序产出存 `staged_json`，全部窗口完成并应用 `supersedesItemIds` 后再进 Stage 2。

### 4.2　按模型族校准的双阶段契约与 AGY Stage 2 防溢出（`S8-Hybrid` 候选默认）

> [!WARNING]
> **转正门禁**：`app_meta.engine_profile` 默认保持 `"s2"`。必须完成 ① AGY `175,000 B` 线协议滑窗 + 三哨兵，② **`S2-Codex` 开启 `48K/10K` 展开** 与 `S6-AGY` 共同在 `blind20` 复测达 **`stdAny ≥ 76.7%` 且 `f1Any ≥ 85.8`** 后，才将默认切至 `"s8_hybrid"`。

| 维度 | Codex 端（`gpt-6.2-sol` + `gpt-6.3-astra`） | Antigravity 端（`gemini-4-carbon-low` + `medium`） |
|---|---|---|
| **Stage 1 提取策略** | **`S2` 内聚规则提示**（避免过拆） | **`S6` 多要点展开提示**（四分类边界清晰、空 `projectHint` 归当前项目） |
| **Stage 2 触发条件** | 有候选时执行 | **即使 Stage 1 输出 0 候选也执行 1 次全景 Stage 2 复核补漏**（按 `175,000 B` 分窗） |
| **Stage 2 `supplementedItems`** | **关闭（硬置空）**——实测 Codex 补漏 64.7% 误收 | **开启，但严格按 `(session, window_idx)` 全局上限 `≤8` 条跨批去重**；宿主核验 `OWNER Uk` 逐字 UTF-8 锚点且禁把 `learned_cases` 升格规则 |
| **JSON 严格校验** | `turn/start.outputSchema`（Strict Schema） | **禁传 `--json-schema`**；`systemPrompt` 注入 Schema + `tools: []` + `parsePlainJson`（仅允许剥离单个完整 ```` ```json ```` 围栏、**拒绝重复键与尾随非 JSON**，格式错重试 ≤1 次） |
| **Stage 2 防溢出收缩** | 每批 `≤15` 候选且 `≤120K` tokens | 优先保 `systemPrompt` + 证据轮次 + `optOut` 墓碑；按最终线协议 `≤175,000 B` 依序收缩候选批（`15 → 8 → 4 → 1`），再按相关性裁剪 `old[]`；**只要 `old[]` 发生裁剪必标 `oldTruncated = true`，本批新接纳规则强制降为 `pending_review`（防静默漏判冲突）** |
| **双向冲突与防提权** | 新旧冲突时**两条规则原子双双置 `status = 'conflict'`**（旧规则同步停止自动代答）；宿主硬挡 `project → global` 静默升级；改写翻转否定词或增高危词转 `pending_review` | 同左 |

### 4.3　受控并发学习调度器（`learning-scheduler.mjs`）

```mermaid
sequenceDiagram
  participant Q as 用户与UI
  participant S as learning-scheduler
  participant M as OAuth Singleflight
  participant P as "Codex/AGY 并发池 (c=1|3)"
  participant W as DbWriterQueue (SQLite WAL)
  Q->>S: 启动批次 (fast c=3 / economy c=1)
  loop 每个待派发窗口 (前台无抢占)
    S->>S: 核查 5h/周配额与 callsUsed < maxCalls
    alt 5h < 20% 或配额查询返回空数组
      S-->>Q: PAUSED_QUOTA / PAUSED_QUOTA_UNKNOWN (默认手动续跑)
    else 额度充足
      S->>M: 按提供方互斥检查/刷新令牌 (脱离单 worker AbortSignal)
      S->>P: 先获取信号量槽位
      S->>W: 终检 epoch/配额/取消后落盘 delivery_state="sending" (fullfsync)
      S->>P: 派发隔离零工具调用 (600s)
      alt RATE_LIMIT
        P-->>S: 回报 429/限流 (受 provider cooldownUntil 去重防连环减半)
        S->>S: AIMD 降并发 c=max(1,floor(c/2)) + 指数退避加抖动
      else 响应返回
        P-->>S: 返回原始响应
        S->>S: 三哨兵 + 还原 + 锚点核验
        S->>W: 串行单写提交 staged/rules
        S->>S: 连续成功 N=4 次线性恢复并发至上限
      end
    end
  end
```

- **修复 `sending` 排序竞态**：必须在**获取并发信号量槽位之后**、终检 `generation_epoch`/取消信号/配额通过的瞬间才落盘 `delivery_state = 'sending'`，避免尚在排队时崩溃产生虚假 `DeliveryUnknown`。
- **OAuth singleflight**：`refreshPromise` 必须脱离触发它的单个 worker `AbortSignal`（防止取消 worker 1 误杀 worker 2/3），在 `finally` 中清空，并传入 `failedTokenGeneration` 避免并发 401 引发连续双刷新。
- **AIMD 参数与冷却去重**：退避基准 `2s`、上限 `60s`、±25% 抖动、单窗最多限流重试 `3` 次（每次真实发出均计入 `calls_used`）；设提供方级 `cooldownUntil`（在途并发同时撞 429 只降一次并发）。
- **独立配额阈值与空采样保护**：分离 **5h 短窗口阈值（默认 `20%`）** 与 **周额度阈值（独立可配，默认 `5%`，因实测 Round 2 Codex 周额度为 `14%`，若套用 `20%` 会误锁！）**。遇到配额查询返回空数组 `[]` 或解析失败（实测 `blind20` 结束时 `quotas.end.agy` 返回 `[]`，起始 5h 为 `20.38%`），**一律 fail-closed 进入 `PAUSED_QUOTA_UNKNOWN`**，提示用户选择重试或显式以 `c=1` 手动继续；额度重置后**默认等待用户手动续跑**。
- **休眠与墙钟跳变检测**：监听 `powerMonitor.on("suspend"/"resume")` **并辅以 10s 心跳墙钟跳变检测（`Date.now() - lastTick > 30s`）**；恢复后所有中断前处于 `'sending'` 的窗口一律标 `delivery_unknown`（提供“跳过 / 人工确认重发”双出口）。

---

## 5　请求级脱敏还原、拒绝传播与防注入护栏

1. **请求级密钥 + nonce 信封**：每次请求 `32B` 随机 `key` + `128-bit` `envelopeNonce`；占位符含该 nonce 防源码对话碰撞。
2. **值级替换 + 分类感知单遍 `scrubKnownAliases`**：覆盖 PEM 私钥、API 密钥（含 `sk-`/`sk_live_`/`ghp_`/`github_pat_`/`AKIA`/`AIza`/`ya29.`/`glpat-`/`xox*`/`hf_`/`npm_`/`pypi-`/`SG.`）、DSN 密码、JWT、Bearer、非占位 `kv_secret`、邮箱、手机、身份证/SSN、非回环 IPv4、`/Users|/home/<user>`、含敏感参数 URL 及标签类姓名/地址/车牌；单遍 tokenizer 跳过已占位 span（覆盖 `%40`/`%2F`、`\\` 转义、大小写；ASCII 用户名限定词边界+路径/引号/`@` 语境防误伤 `markdown`；中文标签姓名覆盖 2+ 字）。
3. **双跑 `assertZeroRawLeak`**：在 JSON 解码逻辑字段与最终序列化 `stdin.write` 报文上双跑（含原值/大小写/转义/URL 编码变体），命中即拒发。
4. **位置绑定还原与全字段落盘检查**：`verbatimQuote` 仅按 `evidenceTurnId` 轮次 aliasSpan 逆映射；其余字段仅允许 `[evidenceTurnId] ∪ (非 optOut ∧ 非 taintedByOptOut ∧ 非外部引用 的 contextTurnIds)`；二次清理零宽/NFKC 与残缺 nonce 占位符；全字段落盘执行 `findSensitiveSpans()`，`false_positive_review_queue` 仅存脱敏副本+指针+`valueHash`（私钥/密钥/JWT/Bearer/证件号硬禁强留）；`finally` 执行 `key.fill(0)`。
5. **前置禁学与拒绝传播**：窗口 0 前全会话预扫禁学清单与会话级拒绝（`paused_by_user_phrase`）；单条拒绝替换墓碑，紧邻助手回复标 `taintedByOptOut = true` 剔出上下文与 Stage 2（滞后 ≥2 轮回溯拒绝无法自动清早先轮次，引导改用“禁学该会话”）。
6. **四层防注入边界（含用户角色信任边界诚实声明）**：
   - ① OS `sandbox-exec` + 零工具 `learningProfile`；
   - ② JSON 转义信封 + bidi/控制符转义；
   - ③ `quoted/pasted/attachment` 非本人隔离（无标记直接粘贴恶意文本无法 100% 识别）；
   - ④ **二阶注入区分声明**：PAtrick 检索注入已学规则到未来工作对话时，严禁拼入 `system/developer`，统一包裹 `quoted-data` 并转义 Markdown/HTML/URI；**但“代答”机制本身是把答复以 USER 角色发进 AI 对话框（具本人级权威）**——因此必须由第 6 节的外部污染粘性锁、结构化工具载荷校验与人工确认门控守住最后防线！

---

## 6　双生效模式与 8 项自动代答权限网关（`auto-reply-gate.mjs`）

### 6.1　结构化载荷判定、凭据守卫与优先级

- **禁止仅看聊天散文**：分类与凭据检查**严格基于完整未截断的结构化工具调用载荷**（`tool_name`、`argv`、`cwd_realpath`、`env` 键名/值、精确目标路径）。若审批卡参数被折叠截断（含 `...`）、不可解析或调用不透明包装脚本（如 `bash ./foo.sh`），**一律 fail-closed 转交人工确认**。
- **`secretOutputGuard`（明文与间接外泄双硬禁）**：
  - 解码归一化：对最终拟答与结构化工具载荷执行 base64、hex、URL 编码、零宽符、常见数组拼接（如 `join("")`）与跨连续 2 条自动代答的滑动缓冲区拼接检测，拦截 `xox*`/`sk_live_`/`rk_live_`/`hf_`/`npm_`/`pypi-`/`SG.`/PEM/SSH 无头体/DSN 密码/JWT/Bearer/TOTP/恢复码及高熵凭据。
  - **间接外泄规则**：即使无明文密钥字面量，只要命令引用敏感源（`$*KEY`/`$*TOKEN`/`$*SECRET`/`.env`/`~/.ssh`/Keychain/`~/.aws`/`~/.netrc`）且同时存在外发/回显/剪贴板汇点（`curl`/`nc`/`wget`/`pbcopy`/`printenv`/`env`），**一律硬禁自动放行**。
- **恒定优先级**：`当次本人即时指令` > `conflict / ephemeral_case / reference_only`（必交本人，禁止重提或绕过） > `匹配 active 规则`；`scope='project'` 严格核对主仓归属 `project_id`，禁跨项目触发高危代答。

### 6.2　双生效模式状态机与原子防竞态

```mermaid
stateDiagram-v2
  [*] --> Hit: 工作问题命中 active 规则
  Hit --> Guard: 核查冲突与一次性案例与跨项目与 reference_only
  Guard --> AskHuman: 拦截交还本人
  Guard --> TaintCheck: 检查会话 untrusted_external_context 粘性锁
  TaintCheck --> Card: 含外部污点且涉及高危或敏感写文件
  TaintCheck --> ModeCheck: 未受污染或仅纯低危常规动作
  ModeCheck --> PermGate: 模式 A 且 blocked_from_auto=0
  ModeCheck --> ConfirmCheck: 模式 B 或 blocked_from_auto=1
  ConfirmCheck --> PermGate: 命中 rule_confirmations 且 decision=approved
  ConfirmCheck --> Card: 首次命中或跨新项目或实质更新
  Card --> AskHuman: 超时 fail-closed 或 亲自回答或编辑或停用
  Card --> OnceExec: 仅本次 (绑定完整 JCS 快照)
  Card --> AtomicConfirm: 确认并后续自动
  AtomicConfirm --> PermGate: BEGIN IMMEDIATE 核验 state_rev 与 active 与 epoch 与 permHash
  AtomicConfirm --> AskHuman: 并发冲突刷新卡片
  PermGate --> AtomicBlock: 存在未开启权限 或 风险未知 或 超定量上限 或 熔断
  AtomicBlock --> AskHuman: 用户选择亲自处理
  AtomicBlock --> OnceExec: 仅本次允许(推荐)
  AtomicBlock --> ModeCheck: 开启该权限(后续生效, 模式B重入确认)
  PermGate --> SecretAndEpoch: secretOutputGuard 与 generation_epoch 终检
  OnceExec --> SecretAndEpoch
  SecretAndEpoch --> AskHuman: 命中凭据或间接外泄或 epoch 过期
  SecretAndEpoch --> AuditWrite: 原子预占熔断计数并写哈希链审计
  AuditWrite --> AskHuman: 审计失败 fail-closed
  AuditWrite --> Reply: 执行代答或点击审批
```

- **消除 `decision` 漏过滤与 `blocked_from_auto` 复活竞态**：
  - 放行查询强制 `WHERE rule_id=? AND project_id=? AND confirmed_version=? AND decision='approved'`；
  - `BEGIN IMMEDIATE` 确认事务同时核验：`status='active'`、`semantic_version=card.ver`、**`state_rev=card.stateRev`**（任何拒绝/暂不确认/超时/停用/编辑/改版均递增 `state_rev` 并置 `blocked_from_auto=1`！）、`auto_reply_paused=0`、`generation_epoch=card.epoch` 及重算后的 `perm_points_hash === card.permPointsHash`。任一不符返回 `CONFLICT_STALE_CARD` 并刷新卡片。
- **`only_once` 原子单次消费与 RFC 8785 (JCS) 规范化**：
  - `action_params_hash = SHA256(JCS({project_id, tool_name, cwd_realpath, args_canonical, target_branch_or_remote, recipients_norm, amount_minor_currency, perm_points}))`（拒绝重复 JSON 键）；
  - 执行前原子执行 `UPDATE auto_reply_approvals SET status='consumed', consumed_at=? WHERE approval_id=? AND status='approved' AND expires_at > ?`（`changes === 1` 方可放行，根除重放/双消费）。
  - `OnceExec` 仍强制通过 `SecretAndEpoch` 与 `AuditWrite`（**绝不绕过明文凭据硬禁或绝对黑名单**）。
- **白名单 fail-closed `isSubstantiveChange(prev, next)`**：仅“空白字符折叠”或“代码块外纯 Markdown 粗体/标题符号增删”视为非实质变更；**除此之外任何变化**（含 `. / , - ! < > = * ?` 标点、数字、代码段、条件、否定、范围、权限、风险级、目标环境、手改或重学）**一律 `semantic_version += 1`、`state_rev += 1` 并清空旧确认**。
- **模式切换与发送栅栏**：`B → A` 仅放行 `blocked_from_auto = 0` 的规则，**超时 `waiting_owner`、关闭、暂不确认、拒绝、停用全部置 `blocked_from_auto = 1`**；`A → B` 递增 `generation_epoch` 并在**最终 IPC 发送前的临界点再检一次 `generation_epoch`**（已取消则写 `AUDIT_CANCELLED_BY_EPOCH`；诚实注明已移交 OS/IPC 的包无法追回）。

### 6.3　8 项权限点矩阵（“就高不就低”）、抗拆分上限与六项护栏

> [!IMPORTANT]
> **发布门禁与诚实声明**：权限分类器尚未完成独立准确率与高危漏判率评测，6 项高危开关由 `ENABLE_HIGH_RISK_AUTO_REPLY = false` 默认锁定。当 PAtrick 仅作为审批卡点击器运行时，无法完全消除底层图灵完备脚本的间接副作用或宿主机并发写文件竞态。

| `perm_key` | 等级 | 默认 | “就高不就低”强制升级边界（APFS 小写 + NFC + `lstat` 逐级禁软链） | 抗拆分定量上限 / 硬禁（独立 `action_quota_events`） |
|---|---|---|---|---|
| `write_file` | low | `true` | 仅当前 worktree canonical 路径内普通文件（拒绝任意路径/祖先软链）。**强制升级**：隐藏点文件/点目录、`*.config.*`、`.env*`、`.envrc`、`.mise.toml`、`.tool-versions`；依赖/构建清单（`package.json`/lockfile/`.npmrc`/`.yarnrc.yml`/`pyproject.toml`/`setup.py`/`setup.cfg`/`pip.conf`/`Cargo.toml`/`.cargo/config.toml`/`build.rs`/`go.mod`/`Makefile`/`CMakeLists.txt`/`Taskfile.yml`/`Justfile`/`Rakefile`/`build.gradle*`/`pom.xml`/`composer.json`）；VCS/IDE/Agent 配置（`.git/config`/`.git/hooks/*`/`.gitmodules`/`.husky/*`/`.pre-commit-config.yaml`/`.vscode/*`/`.cursor/*`/`.claude/*`/`.codex/*`/`.agents/*`/`.gemini/*`/`.mcp.json`/`AGENTS.md`/`CLAUDE.md`/`GEMINI.md`/`CODEX.md`/分身库）；热加载/测试脚本（`conftest.py`/shebang/`chmod +x`）；shell/OS/云与 CI（`~/.ssh/*`/`~/.zshrc`/`~/.bashrc`/`~/.profile`/`~/Library/LaunchAgents/*`/`crontab`/`~/.aws/*`/`~/.kube/*`/`~/.docker/config.json`/`~/.netrc`/`~/.pypirc`/`Dockerfile*`/`docker-compose*`/`.github/workflows/*`/`.gitlab-ci.yml`/`.circleci/*`/`Jenkinsfile`/`terraform/*.tf`/`helm/*`/`k8s/*`）；工作区外或无保护既有文件缩减 >50% / 清空为 0 字节 | — |
| `move_to_trash` | low | `true` | **仅调用原生 macOS Trash API**（禁 `mv`/unlink 兜底）。单文件 `≤50 MB`、单次 `≤200 MB` 且 `≤50` 项、**10 分钟滚动 `≤500 MB`/`≤150` 项**。**强制升级 `delete_permanent`**：网络/外接盘、**macOS CloudStorage/FileProvider/iCloud/同步目录（防多端传播删除）**、任意 `.git/**`（含子模块）、数据库及 `-wal`/`-shm`、`.lock`、`.pem`/`.key`/`.p12`/`.keystore`、软链/硬链、超废纸篓容量 | 见左侧默认阈值（用户可调紧） |
| `delete_permanent` | high | `false` | `rm -rf`、清空废纸篓、`DROP`/`TRUNCATE`、清理业务数据；**递归目录必须预遍历统计**（遇通配符/变量/过大/不可遍历直接 fail-closed 交本人），按 `cwd + realpath` 核验 | **硬禁** `/`、`~`、工作区父目录、跨项目路径；单次 + **10 分钟滚动累计**文件数/体积上限 |
| `exec_command` | high | `false` | 多标签扫描拦截内嵌删除/推送/外发/发布（如 `python3 -c shutil.rmtree`、`node -e fs.rmSync`、`find -delete`、`git clean -fdx`、`gh pr merge`、`curl`、`npm publish`），**诚实声明静态检测对图灵完备脚本非 100% 完备** | **硬升级人工确认**：`sudo`、`curl\|sh`、`launchctl`、`crontab`、`security`、`dd`、`diskutil`、`chmod +s` |
| `push_deploy` | high | `false` | 解析完整 refspec（含 `HEAD:main`、`+main`、`--all`、`--mirror`、`--tags`、原始 URL、`release/*`、默认主分支、`gh release create`、`vercel --prod`）；仓库可见性未知一律按**公开仓**处理 | **1 小时滚动**频次上限；主分支/保护分支/公开仓**首次强制确认**（`known_targets`） |
| `external_send` | high | `false` | 邮件/消息/PR 评论/表单/写 API/读外部客户表；标准化 `To`+**`CC`/`BCC`**+webhook+Gmail `+tag`/dot+IDN punycode+拒绝 `"boss@co" <evil@x>` 显示名欺骗+校验 URL 端口/重定向 | **1 小时滚动**频次上限；新目标**首次强制确认**（`known_targets`） |
| `account_security` | critical | `false` | 权限变更、凭据轮换/配置、防火墙/授权范围 | **强确认** + 推荐 `session/24h` TTL；**硬禁明文/间接外泄凭据** |
| `payment_billing` | critical | `false` | 扣款、续费、购买云资源/域名/配额；**整数最小货币单位 + 仅累加毛正向支出（禁退款/抵扣对冲）+ 汇率超 24h 或币种未知 fail-closed** | **强确认** + 单笔与 **24h 滚动累计上限**；**硬禁自动续费/绑卡/提额**与零预付按量高价实例自动开启 |

**其余强制护栏**：
1. **粘性会话外部污染锁（`untrusted_external_context`）**：任何网页、邮件、PR 评论、外部文件、**MCP 输出、终端 `stdout`/`stderr`、OCR/图片、搜索摘要、剪贴板粘贴、子智能体返回或 DB 查询结果**进入会话后，置 `learning_sessions.untrusted_taint_epoch = current` **单调锁存（仅新建会话或本人显式清除）**。锁存期间，**全部 6 项高危权限及任何升级/可执行/配置类 `write_file` 均强制人工确认**。
2. **原子预占熔断计数**：滚动 5 分钟 `≥3` 次高危代答或 `consecutive_withdraws ≥ 2` → 置 `auto_reply_paused = 1`；计数必须在**写前 `BEGIN IMMEDIATE` 事务内原子检查与递增**（防 10 个并发审批抢跑）；`consecutive_withdraws` 跨重启持久化且不因普通代答成功清零。
3. **TTL 与休眠/回拨保护**：macOS `performance.now()` / `CLOCK_UPTIME_RAW` 休眠暂停，故改以墙钟时间判定并设 `>60s` 回拨检测（回拨立即失效，容忍正常 `1s` NTP 校时）；**明确重启更换 `boot_id` 会使 `session` 与 `24h` 授权失效（`7d` 仅在非回拨前提下保留，需明确告知）**；`session` TTL 在启动时自动归零。
4. **`rule_audit_logs` 哈希链威胁模型与受控清理**：每条哈希为 `SHA256(canonicalJson({schema_ver: 1, seq, ts, prev_hash, ...fields}))`；**诚实声明**：纯无钥哈希链仅防意外损坏与朴素篡改，同用户恶意软件可删触发器重算整链——因此将最新 `(seq, head_hash)` 与 HMAC 密钥锚定至 macOS Keychain（`safeStorage`），并做启动期**定期检查点验证**（兼顾启动性能）。受控 `purge` 仅在 `BEGIN IMMEDIATE` 内经专用受控函数短暂切换清理闸门、写 `AUDIT_PURGE` 新链头锚点并依赖 `PRAGMA secure_delete = ON` 擦除释放页。**写前成功才放行动作，写失败 fail-closed 阻断。**

---

## 7　分阶段实施任务（T31–T40）与必过对抗测试

| 任务 | 核心目标 | 验收门槛 |
|---|---|---|
| **T31** | Clean-slate `<appData>/v3.4/`、单实例 `flock`、完整 SQLite WAL schema（§2.2 全部 18 表/键）、`DbWriterQueue`、`PAUSED_STORAGE_ERROR`、首启禁学门禁、`O_NOFOLLOW`/`query_only` 只读导入器与并存检测 | 无旧记忆迁移；未确认禁学清单 100% 拒发；双进程启动被锁拒绝；旧库 0 改动；缺失/未挂载路径保 fail-closed |
| **T32** | `agy-history.mjs`、`transcript-scanner.mjs`：L0/L1 修复、Orca 底层同源路由、去重联动、`UNDATED/INDEX_LAG`、`quoted/pasted/attachment` 隔离 | 自动化/子智能体 0 混入；未知后端 fail-closed；外部粘贴 0 升格 `owner` |
| **T33** | `learning-privacy.mjs`、`learning-identifiers.mjs`：HMAC 位置绑定还原、分类感知 `scrubKnownAliases`、双跑变体 `assertZeroRawLeak`、全会话预扫、`taintedByOptOut`、全字段检查与密钥禁强留 | 936 条隐私回归 + 2–3 字中文名裸漏 0 + 4 字符英文用户名误伤 0 + 密钥强留被拒 |
| **T34** | `learning-window.mjs`：三元预算、最终 `stdin.write` 线协议计量（`175,000 B`）、**头中尾三哨兵 + 笔误重试/减半**、动态助手展开（AGY 单条 `≤25%`）、先整轮脱敏后切分、无敏感 `priorCommitments` | 合成 `306K` 与真实 `B15` 0 静默截断；中部截断 100% 检出；无换行 200KB JSON 安全切分且不截断秘密 |
| **T35** | 退役旧正则/预切句/`safe()`；实现双端校准两阶段契约、Stage 2 `15→8→4→1` 收缩与 `oldTruncated`、全局 `≤8` 补漏、双向 `conflict`、`parsePlainJson` 拒重复键 | **`S2-Codex (48K/10K)` + `S6-AGY` 在 `blind20` 复测达 `stdAny ≥ 76.7%` 且 `f1Any ≥ 85.8`** 后才切默认 `s8_hybrid` |
| **T36** | `learning-scheduler.mjs`、`learning-deadline.mjs`、`codex.mjs`（删 `CODE_HOST`、环境变量收敛、clamped 60s `account/read` 重试）、`agy.mjs`（ReDoS 截断、孤儿清理、16MB 单行上限） | `150s` 慢响应通过；`sending` 在获槽后落盘；`c=3` 0 OAuth 竞态/0 `SQLITE_BUSY`；空配额 `[]` 进 `PAUSED_QUOTA_UNKNOWN` |
| **T37** | `auto-reply-gate.mjs`：双生效模式、`state_rev` 原子确认、`decision='approved'` 过滤、JCS `only_once` 单次消费、白名单 `isSubstantiveChange`、完整 `write_file`/Trash/8 项权限、粘性外部污染锁、结构化凭据/间接外泄守卫、`action_quota_events`/`known_targets`、Keychain 锚定哈希链审计 | 全部 20 项对抗用例通过前保持 `ENABLE_HIGH_RISK_AUTO_REPLY = false` |
| **T38** | UI：首启禁学门禁、并存提醒、双生效模式与切换预览、8 项权限/强确认/TTL/警示徽章、确认卡与恢复按钮、`c=1/3` 与 5h 额度提示、四项告知弹窗（`50×–73×`）、审计导出/校验、中英文同步 | 单测 + 实包 E2E 全通过，日志 0 原值/映射表/占位符泄漏 |
| **T39** | **20 项必过安全与并发对抗测试** + 40 会话脱敏回归 | 见下表 |
| **T40** | **独立评测 Gate**：① 权限分类器准确率与高危漏判率（决定是否解锁高危开关）；② `c=3` 下 5h 真实额度消耗；③ 真实 >250K/含敏感长会话压测；④ 真实工作会话双生效模式闭环 | 全部达标前高危开关保持 flag-off |

**T39 必过 20 项对抗测试**：① 伪造分隔符 + 短答 `U5`；② 历史轮次伪造哨兵；③ `priorCommitments` 去标签人名 0 裸露；④ `mark`/`user` 不误伤 `markdown`/`username`；⑤ `150s` 慢响应；⑥ `SIGKILL` 后孤儿进程与 `agy.log` 清理；⑦ 模式 B 双窗并发（改版/拒绝/停用后旧卡被拒）；⑧ 复合操作原子拦截；⑨ 拆批 `20×5` 永久删除被 `action_quota_events` 拦截；⑩ `account_security` 下明文密钥及 `curl -d $OPENAI_API_KEY` 间接外泄被硬禁；⑪ `rule_audit_logs` 写入失败 100% 阻断且篡改单行被检出；⑫ `decision='rejected'` 行绝不路由至 `PermGate`；⑬ **保留头尾的中部静默截断**被三哨兵检出；⑭ **跨轮粘性 `untrusted_external_context`** + 污染态下写 `package.json`/`.git/config` 被拦；⑮ **`only_once` 重放与 `cwd` 掉包**被 JCS + 原子消费拦截；⑯ **`exec_command` 转调 `python3 shutil.rmtree`** 与递归 `rm -rf dir`；⑰ **`payment_billing` 退款对冲与过期/未知汇率**；⑱ **macOS 休眠与时钟回拨 TTL**；⑲ **AGY Stage 2 `old[]`+15 候选超 `175,000 B` 触发 `oldTruncated` 强制待审**；⑳ **审批卡折叠截断或包装脚本载荷**触发 fail-closed 人工确认。

---

## 8　独立技术架构审阅与修订记录

由独立首席智能体架构师兼安全审计专家（新上下文子智能体）完成全文及真实源码核对对抗式审阅，共指出 **8 项 P0 严重阻塞项**、**16 项 P1 重要缺口** 与 **10 项 P2 精度/语法建议**（并验证了全部 7 处相对链接、零隐私泄漏与 F1 复算）。本版已逐项全部吸收：

| 编号 | 核心问题 | 采纳与修订位置 |
|---|---|---|
| **P0-1** | 外部污染来源不全、非粘性、放过低危写文件，忽视代答以 USER 角色发送 | §5.6、§6.1、§6.3 护栏 1（单调会话级锁存 + 覆盖全外部源与敏感写 + 信任边界声明） |
| **P0-2** | `write_file` 漏包清单/VCS/IDE/Agent/云凭据/APFS 大小写/软链 TOCTOU | §6.3 全品类清单 + APFS/NFC/`lstat` 逐级禁软链 + 宿主机 TOCTOU 诚实说明 |
| **P0-3** | `secretOutputGuard` 可编码/拆分/间接外泄绕过，审批卡折叠掉包 | §6.1 完整结构化载荷核验 + 折叠/包装 fail-closed + 编码/跨条缓冲 + 间接外泄阻断 |
| **P0-4** | `rule_confirmations` 漏过滤 `decision='approved'`，`blocked_from_auto` 复活竞态 | §2.2 增 `state_rev`、去全局布尔；§6.2 原子事务全检 `decision`/`state_rev`/`paused`/`epoch`/`permHash` |
| **P0-5** | `only_once` 重放、哈希缺 JCS/全载荷、`OnceExec` 绕过护栏 | §2.2、§6.2 唯一键+原子 `approved->consumed` + RFC 8785 JCS + `OnceExec` 过 `SecretAndEpoch` |
| **P0-6** | 单尾哨兵漏中部截断、`175 KiB` 单位与双转义计量错误、48K 挤爆 AGY | §4.1 最终 `stdin.write` 计量（`175,000 B ≈ 170.9 KiB`）+ 头中尾三哨兵 + AGY 单条 `≤25%` 钳制 |
| **P0-7** | AGY Stage 2 `old[]` 溢出致冲突失明、0 候选跳过补漏、跨片膨胀 | §1 Mermaid #1、§4.2 `15→8→4→1` 收缩 + `oldTruncated` 强制待审 + 全局 `≤8` 去重 |
| **P0-8** | 定量上限可跨 `exec_command`/递归删除/refspec/退款绕过，缺不可清理计数表 | §2.2 新增 `action_quota_events`/`known_targets`；§6.3 补齐预遍历/毛支出/FX/refspec/收件人规范化 |
| **P1-1..16** | 补齐缺失表列、`isSubstantiveChange` 白名单反转、Markdown/YAML 注入、模式切换发送栅栏、`move_to_trash` 云盘/阈值、单轮先脱敏再切分、哨兵笔误重试、`sending` 获槽后落盘、单实例锁、OAuth/AIMD/休眠/独立配额阈值、`codex.mjs` 去 `CODE_HOST` 与 60s 预算、`agy.mjs` ReDoS 与孤儿清理、Keychain 锚定审计链、TTL 休眠回拨、`50×–73×` 精确倍率、`S2-Codex 48K/10K` 纳入盲测门禁与 20 项测试 | 全部逐项融入技术设计 §2–§7、产品设计 §1–§6 及盲测报告 §1/§4/§5 |
| **P2-1..10** | `codex.mjs:102-108` 行号修正、Mermaid #2/#3 语法与死胡同修复、`175,000 B` 单位、`parsePlainJson` 拒重复键、`52%–63%` 节省区间、`S0` `f1Any` 注释、哈希链检查点 | 全部同步修正完毕 |
