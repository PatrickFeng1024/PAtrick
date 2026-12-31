# PAtrick V3.4 技术设计与实施架构

**一句话**　在**完全不兼容旧版、零包袱的独立数据目录（同级 `<appData>/PAtrick-v3.4`，复用现有 `events.db` 单连接独占 `DELETE` 引擎，0 新建数据库文件、仅新增 5 张 `STRICT` 表）**上，用本机确定性引擎守住“来源核实、位置绑定值级 HMAC 脱敏还原、拒绝轮次物理剔除、JSON 信封与头中尾三哨兵防截断、双生效模式原子确认、8 项权限门控、同步+持久化外部污染粘性锁与防篡改审计”，用三元预算自适应大窗口（架构上限 400K）+ 模型族校准两阶段隔离智能体 + 内聚受控并发调度承担全部语义提取与独立复核。

V3.4（设计稿，协议 `episode-3.4.0`，数据库 schema `v3.4.0`）· [V3.4 产品设计](../requirements/PAtrick产品设计-V3.4.md) · [窗口扩展与多方案盲测报告](PAtrick-V3.4/200K窗口与多方案盲测报告.md)

---

## 1　架构总览与精简原则

V3.4 彻底摆脱 V3.3 历史包袱，并经独立架构审阅确立四条公理（**功能 100% 等价；新建 DB 文件 −100%、新建表 18 → 5（−72.2%）、冗余锁/队列 −100%、代答网关节点 −57% 无环线性**）：

1. **全新起点，零旧版兼容**：不读取、不迁移、不回放 V3.3 及更早版本的任何记忆、判断标准、回执、协议或权限开关；生产态将 Electron `userData` 切换至**同级目录 `<appData>/PAtrick-v3.4`**（**绝不嵌套在旧版 `<appData>/PAtrick/v3.4` 下**，以免已发行的 V3.3 客户端迁移时触发 `UNKNOWN_WORKSPACE_DATA`）；测试态兼容 `PATRICK_V3_HOME` / `PATRICK_V34_HOME`。仅首启提供只读并存冲突检测与可选的**单向禁学路径/指纹导入**（零记忆正文）。
2. **复用宿主单写独占内核，零多余基础设施**：现有 `desktop/v3/writer.mjs` 已在 Worker 线程持有 `PRAGMA locking_mode=EXCLUSIVE; journal_mode=DELETE; synchronous=FULL;` 独占 inode 锁，`journal.mjs` 已有串行队列 `q`，`main.mjs:55` 已有 `app.requestSingleInstanceLock()`——**直接复用**，彻底删除另起第二个 SQLite WAL 库（`patrick-v34.db`）、独立 `DbWriterQueue` 与原生 `flock`/`pid.lock`。
3. **宿主确定性边界 vs 智能体语义理解**：删除 `learning-statements.mjs`（1,941 行，前置解耦 `judgment.mjs:7`），迁移 `learning-units.mjs` 预切句调用方并新增 `utf8Range`，在 V3.4 学习路径停用 `experience.mjs:safe()`（净退役约 `2,055` 行 V3.3 词法否决逻辑；保留 V3.3 旁路旧模块对 `safe()` 的兼容导出直至后续下线）；全部语义判断交由隔离零工具智能体完成；新增逻辑收拢为 **3 个内聚模块**：`v34-clean-slate.mjs`、`learning-window.mjs`（含调度与共享严格 JSON/JCS 纯函数）、`auto-reply-gate.mjs`（6 步线性管线）。
4. **三元窗口预算 + “理解”与“代答副作用”正交解耦**：窗口受制于 `min(400_000 tokens, modelContextWindow - reserveTokens, maxPayloadBytes)`（测量最终 `stdin.write` 线协议整行，头/中/尾 3 枚 CSPRNG 哨兵防截断）；代答（含审批卡放行）必须通过 **生效模式门控（`confirm_first_use` 默认 / `auto_apply`）** + **8 项权限门控（“就高不就低”、结构化载荷校验、同步+持久外部污染粘性锁、复合原子拦截、抗拆分定量上限、熔断、明文/间接凭据硬禁、写前防篡改审计）**。

```mermaid
flowchart LR
  SRC["原生 Codex / AGY / Orca 顶层日志"] --> L0["L0 发现去重 + 首启并存检测 (v34-clean-slate)"]
  L0 --> PRE["全会话前置预扫: 禁学清单 + 会话级拒绝"]
  PRE --> L1["L1 全轮次本人核验 + 剥离注入包装 + 隔离外部引用"]
  L1 --> OPT["单条拒绝物理剔除 + taintedByOptOut 传播"]
  OPT --> WIN["learning-window.mjs: 三元滑窗 + 并发调度 c=1/3 + 配额守卫"]
  WIN --> PRIV["learning-privacy.mjs: 32B HMAC 值脱敏 + 三哨兵 + 线协议计量"]
  PRIV --> E1["Stage 1 隔离零工具提取 (openInput 内落盘 sending -> 600s)"]
  E1 --> ANC["三哨兵校验 + 位置绑定还原 + UTF-8 锚点 + staged"]
  ANC -->|"有候选 或 AGY-S6 补漏"| E2["Stage 2 分批复核 (Codex=S2 / AGY=S6)"]
  E2 --> GATE["全字段残留阻断 + 双向冲突标记 + 禁静默升 global"]
  GATE --> DB["现有 events.db (DELETE 独占, 5 张 v34_* STRICT 表) + 脱敏 Markdown 镜像"]
  DB --> AR["auto-reply-gate.mjs: 6 步线性网关 (模式/权限/污点/熔断/凭据/审计)"]
  AR --> ACT["发答复或审批卡放行 (epoch 终检栅栏 + 信任边界声明)"]
```

---

## 2　精简数据架构（0 新建 DB 文件 + `events.db` 内 5 张 `STRICT` 表）

### 2.1　目录隔离、现有宿主兼容性与首启并存保护

- **同级目录隔离与 `PATRICK_V3_HOME` 兼容**：
  - 生产态（`PATRICK_V3_HOME` 与 `PATRICK_V34_HOME` 均未设）：在 `main.mjs:55` `app.requestSingleInstanceLock()` **之前**先记录 `legacyDir = app.getPath("userData")`，再执行 `app.setPath("userData", join(app.getPath("appData"), "PAtrick-v3.4"))`（目录 `0700`、文件 `0600`）。**同级目录**保证已发行 V3.3 二进制迁移自身目录时不触发 `UNKNOWN_WORKSPACE_DATA`（无需修改旧版 `workspace.mjs:18`）。
  - 测试态（设了 `PATRICK_V3_HOME` 或 `PATRICK_V34_HOME`）：保持 `binding.dir = profile`（`events.db` 直接在目录下），兼容 `desktop-flows.mjs:139`、`desktop-move.mjs:61` 与 `desktop-smoke.mjs:28`（另支持可选 `PATRICK_LEGACY_HOME`）。
- **保持 `DELETE` 模式与 `startup.test.mjs` / `workspace.mjs` 100% 兼容**：
  - **严禁将 `events.db` 切换为 WAL**：`workspace.mjs:429` 强断言 `journal_mode === "delete"`，`workspace.mjs:286` 拒绝 `-wal`/`-shm` 报 `JOURNAL_BUSY`，`budget.mjs:17` 仅计入 `/^events\.db(?:-journal|-wal|-shm)?$/`。
  - 保留 `PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;`，追加 `PRAGMA fullfsync=ON; PRAGMA secure_delete=ON;`，并在 **`BEGIN EXCLUSIVE;` 之前（事务外）**执行 `PRAGMA foreign_keys=ON;`（SQLite 在事务内会静默忽略 `foreign_keys`）。*诚实说明*：`DELETE` 模式下 `secure_delete=ON` 仅清零库内已释放页，APFS 上 unlink 前的瞬态 `-journal` 回滚文件不保证零化。
  - `writer.mjs:309-317` 用 `try/catch` 包裹独占建锁，遇 `SQLITE_BUSY` 返回 `LOCKED_BY_OTHER_INSTANCE`，遇 `SQLITE_FULL`/`SQLITE_IOERR` 切入 `PAUSED_STORAGE_ERROR`。
  - **禁在工作区根目录放置 `pid.lock` 或第二库文件**：`startup.test.mjs:132` 断言 `readdirSync(dir)` 严格等于 `["events.db", "objects"]`，`workspace.mjs:15,287` 拒绝未知顶层项。仅在 `!existing` 时随 `events` 一起创建 5 张 `v34_*` 表；已有库仅在 `load()` 返回 `{ error: "" }`（位于 `runtime.mjs:68-93` 早期只读返回之后，确保 `startup.test.mjs:134` 损坏库字节零改动）后执行幂等 `v34.initSchema`。
  - **打包 Worker 约束**：`build.mjs:23` 将 `["main.mjs", "writer.mjs", "agy-history.mjs"]` 打包为 Node 产物（仅 `external: ["electron"]`），`pack.mjs:17-26` 仅拷入固定 8 文件；因此 `writer.mjs` 静态导入的任何共享辅助函数（如严格 JSON/JCS）**严禁间接引入 `electron`**（`shell.trashItem` / `safeStorage` 仅限主进程）。
  - **离线启动禁触 Keychain**：启动期仅校验 `v34_audit_logs` SHA-256 哈希链（`prev_hash`/`entry_hash`）及 `audit_anchor` 检查点；延迟到 `api.unlock()` 后再核验 Keychain `safeStorage` HMAC 锚点，状态为 `auditAnchorStatus: 'unverified_keychain_locked' | 'ok' | 'tampered'`；高危代答强制要求 `'ok'`。
  - **容量记账**：所有 `v34` RPC 写入及 Markdown 镜像写入均在宿主侧包裹 `ctx.budget.files(...)`；审计、撤回、暂停、拒确认、`fp`、`exclusion`、TTL 复位与配额记录走 `essential: true`，仅 `createBatchWithWindows` 走 `essential: false`（受容量门禁）。
- **首启禁学确认硬门禁（仅拦在线学习，不拦离线草稿）**：`v34:config.exclusion_list_confirmed`（镜像至 `v34_guard_ledger` `state` 行）初始为 `0`；为 `1` 前硬拒绝在线学习（返回 `EXCLUSION_CONFIRM_REQUIRED`），但允许 `desktop-smoke.mjs:28` “跳过，直接开工”离线新建草稿。
- **可选单向只读导入 `importLegacyExclusionsReadOnly()`**（`v34-clean-slate.mjs`）：`O_RDONLY | O_NOFOLLOW` 拒软链/FIFO、限文件体积；若旧库为 SQLite 强制 `{ readonly: true }` + `PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;`；`realpath()` 失败的未挂载目录**保留为 `unresolved=1`（fail-closed）**；路径匹配采用 **APFS 小写 + NFC + 分隔符边界**（主仓禁学覆盖其 worktree）；导入旧 `suppressed_fingerprints` 前核验 `{algo, norm_ver}`，不一致则明示引导重勾。
- **并存冲突检测器 `detectLegacyCoexistence()`**：`followSymlinks: false` 有界扫描旧版进程、快捷键与项目既有规则文件（逐一列出位置与占用，绝不自动改删）；UI 提供 **“停用旧版入口（保留旧文件）”**、**“在访达打开”**（主进程 `shell.showItemInFolder`）及退出 V3.4 后重开旧版的回退说明。

### 2.2　18 → 5 表收敛映射（−72.2% 新表变更）与 `events` KV 分工

> *注：`v34_audit_logs` 使用 `AUTOINCREMENT`，SQLite 内部会建 `sqlite_sequence`；应用表共 6 张（原 `events` + 新增 5 张 `v34_*`）。*

- **避免 `objects/` `O(N²)` 膨胀**：`writer.mjs` 对每次 `events` `put()` 会永久留存 `objects/<sha256>` 并在每次启动校验 SHA-256。因此 `events` KV **仅存低频配置**：
  1. `project:<id>`（复用现有 `projects.mjs`，仅追加可选字段 `mainRepoRoot`、`pendingRebind`、`updatedAt`，禁用 `workspace.mjs:246,256` 敏感键名 `copy`/`cwd`/`recovery`/`path`/`dir`；**并在 `workspace.mjs:248-252` 将 `mainRepoRoot` 纳入 `PROJECT_OVERLAP` 检查**）；
  2. `v34:config`（低频偏好：`schema_version`、`exclusion_list_confirmed`、`activation_mode` 默认 `confirm_first_use`、`engine_profile` 默认 `s2`、`concurrency_tier`、`quota_pause_5h_pct=20`、`quota_pause_weekly_pct=5`、`audit_retention_days`、`local_only_mode`；门禁位同步镜像至 `v34_guard_ledger` `state` 行，高频墙钟水位 `max_seen_wall_ts` 存 `state` 行防重复 `59s` 回拨）。
- **高频事务态、`fp`、`exclusion`、`source_links` 全部落入以下 5 张 `STRICT` 表**（零 `objects/` 膨胀、无 `workspace.mjs:254` `PATH_DEPENDENCY` 误报、纯单事务 ACID）：

| 新表（`STRICT`） | 吸收的原设计表（共 18 张归宿） | 核心鉴别器 / 不变量 |
|---|---|---|
| `v34_learning_jobs` | `learning_sessions` + `source_links` + `learning_batches` + `learning_windows`（4→1） | `row_kind IN ('session','batch','window')`；`source` 含 `'patrick_work'` 支持纯工作会话粘性污染锁；`ux_v34_jobs_window` 补全 `source`；`delivery_state` 移除死状态 `'preparing'`（**7 → 6 态**） |
| `v34_rules` | `learned_rules` + `learned_cases` + `false_positive_review_queue` + `rule_refs`（4→1） | `entry_kind IN ('rule','case','fp_quarantine','rule_ref')`；非 `rule` 行 `CHECK` 锁死 `blocked_from_auto=1, risk_tier='blocked'` 且触发器禁改 `entry_kind`；`hard_blocked_secret` 禁标 `fp_resolved` |
| `v34_confirmations` | `rule_confirmations` + `auto_reply_approvals`（2→1） | `conf_kind IN ('rule_version','only_once')`；分离局部唯一索引；`rule_version` 强制 `project_id NOT NULL` + `decision='approved' OR status='revoked'` + `V34_STALE_REAPPROVAL`；`only_once` 绑定 JCS `action_params_hash` + `consumed` 终态触发器 |
| `v34_guard_ledger` | `auto_reply_permissions` + `action_quota_events` + `known_targets` + `suppressed_fingerprints` + `learning_exclusions` + 热 `app_meta` 状态（incl. `audit_anchor`）（6→1） | `entry_kind IN ('state','perm','quota','target','fp','exclusion')`；`quota` 非负 `CHECK` + **禁 `UPDATE` / 禁 `DELETE` 触发器**（仅允许 `revoked=1` 标记）；`target` 唯一键修为 `(perm_key, scope_key, target_hash)` |
| `v34_audit_logs` | `rule_audit_logs`（1→1） | 仅追加 + **显式分配 `seq`** 计算 `entry_hash` + `prev_hash` 链插入校验触发器 + `mac_tag` + 事务内受控 `purge` 并持久化 `audit_anchor` |

*(原设计 `app_meta` → 低频进 `v34:config` + 高频进 `state`；`projects` → 既有 `project:<id>`；其余 16 表精确归并入上表 5 张 `STRICT` 表。合计 **18 → 5 张新增表**，**−72.2%**。)*

### 2.3　已核验 SQLite DDL（含 Round 2 触发器与状态枚举加严）

```sql
PRAGMA locking_mode=EXCLUSIVE;
PRAGMA journal_mode=DELETE;
PRAGMA synchronous=FULL;
PRAGMA fullfsync=ON;
PRAGMA secure_delete=ON;
PRAGMA recursive_triggers=ON; -- 阻断 INSERT OR REPLACE 绕过终态/配额/审计触发器
PRAGMA foreign_keys=ON; -- 必须在 BEGIN EXCLUSIVE 之前（事务外）执行

CREATE TABLE IF NOT EXISTS v34_learning_jobs (
  job_id TEXT PRIMARY KEY,
  row_kind TEXT NOT NULL CHECK(row_kind IN ('session','batch','window')),
  parent_job_id TEXT REFERENCES v34_learning_jobs(job_id) ON DELETE RESTRICT,
  session_job_id TEXT REFERENCES v34_learning_jobs(job_id) ON DELETE RESTRICT,
  batch_id TEXT,
  source TEXT CHECK(source IN ('codex','agy','orca','patrick_work')),
  session_id TEXT,
  project_id TEXT,
  backend_kind TEXT CHECK(backend_kind IN ('codex','agy','unknown')),
  canonical_key TEXT,
  status TEXT NOT NULL CHECK(status IN ('active','running','paused','paused_by_user_phrase','paused_quota','paused_quota_unknown','paused_login','paused_storage_error','paused_truncation','excluded','completed','cancelled','failed')),
  paused_reason TEXT,
  time_reliability TEXT CHECK(time_reliability IN ('exact','index_lag','mtime_fallback','undated')),
  untrusted_taint_epoch INTEGER NOT NULL DEFAULT 0 CHECK(untrusted_taint_epoch >= 0),
  consent_receipt_json TEXT CHECK(consent_receipt_json IS NULL OR json_valid(consent_receipt_json)),
  engine_profile TEXT CHECK(engine_profile IN ('s2','s8_hybrid')),
  max_calls INTEGER CHECK(max_calls IS NULL OR max_calls >= 0),
  calls_used INTEGER NOT NULL DEFAULT 0 CHECK(calls_used >= 0),
  masked_count INTEGER NOT NULL DEFAULT 0 CHECK(masked_count >= 0),
  generation_epoch INTEGER NOT NULL DEFAULT 0 CHECK(generation_epoch >= 0),
  window_idx INTEGER CHECK(window_idx IS NULL OR window_idx >= 0),
  split_gen INTEGER CHECK(split_gen IS NULL OR split_gen >= 0),
  sub_window_idx INTEGER CHECK(sub_window_idx IS NULL OR sub_window_idx >= 0),
  stage TEXT CHECK(stage IN ('s1','s2','s2_supp')),
  batch_slice_idx INTEGER CHECK(batch_slice_idx IS NULL OR batch_slice_idx >= 0),
  delivery_state TEXT CHECK(delivery_state IN ('pending','sending','completed','delivery_unknown','superseded_truncated','skipped')),
  transport_cap_bytes INTEGER CHECK(transport_cap_bytes IS NULL OR transport_cap_bytes > 0),
  staged_json TEXT CHECK(staged_json IS NULL OR json_valid(staged_json)),
  sent_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(
    (row_kind='session' AND job_id='s:'||source||':'||session_id AND parent_job_id IS NULL AND session_job_id IS NULL AND source IS NOT NULL AND session_id IS NOT NULL AND backend_kind IS NOT NULL AND time_reliability IS NOT NULL AND batch_id IS NULL AND window_idx IS NULL AND delivery_state IS NULL) OR
    (row_kind='batch' AND job_id='b:'||batch_id AND parent_job_id IS NULL AND session_job_id IS NULL AND batch_id IS NOT NULL AND consent_receipt_json IS NOT NULL AND engine_profile IS NOT NULL AND max_calls IS NOT NULL AND calls_used<=max_calls AND window_idx IS NULL AND delivery_state IS NULL) OR
    (row_kind='window' AND job_id LIKE 'w:%' AND parent_job_id='b:'||batch_id AND session_job_id='s:'||source||':'||session_id AND batch_id IS NOT NULL AND source IS NOT NULL AND session_id IS NOT NULL AND window_idx IS NOT NULL AND split_gen IS NOT NULL AND sub_window_idx IS NOT NULL AND stage IS NOT NULL AND batch_slice_idx IS NOT NULL AND delivery_state IS NOT NULL)
  )
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_jobs_session ON v34_learning_jobs(source, session_id) WHERE row_kind='session';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_jobs_batch ON v34_learning_jobs(batch_id) WHERE row_kind='batch';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_jobs_window ON v34_learning_jobs(batch_id, source, session_id, window_idx, split_gen, sub_window_idx, stage, batch_slice_idx) WHERE row_kind='window';
CREATE INDEX IF NOT EXISTS ix_v34_jobs_sending ON v34_learning_jobs(delivery_state, batch_id) WHERE row_kind='window' AND delivery_state IN ('pending','sending','delivery_unknown');
CREATE TRIGGER IF NOT EXISTS trg_v34_jobs_no_rekind BEFORE UPDATE OF row_kind ON v34_learning_jobs
BEGIN SELECT RAISE(ABORT, 'V34_IMMUTABLE_ROW_KIND'); END;

CREATE TABLE IF NOT EXISTS v34_rules (
  rule_id TEXT PRIMARY KEY,
  entry_kind TEXT NOT NULL CHECK(entry_kind IN ('rule','case','fp_quarantine','rule_ref')),
  batch_job_id TEXT REFERENCES v34_learning_jobs(job_id) ON DELETE RESTRICT,
  parent_rule_id TEXT REFERENCES v34_rules(rule_id) ON DELETE RESTRICT,
  chat_session_id TEXT,
  category TEXT CHECK(category IN ('preference','fact','standard','constraint')),
  scope TEXT CHECK(scope IN ('project','global')),
  project_id TEXT,
  topic TEXT,
  statement TEXT NOT NULL,
  trigger_when TEXT,
  exceptions TEXT,
  rationale TEXT,
  verbatim_quote_masked TEXT,
  risk_tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(risk_tags_json)),
  required_perms_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(required_perms_json)),
  risk_tier TEXT NOT NULL CHECK(risk_tier IN ('low','high','critical','blocked')),
  status TEXT NOT NULL,
  semantic_version INTEGER NOT NULL DEFAULT 1 CHECK(semantic_version >= 1),
  state_rev INTEGER NOT NULL DEFAULT 1 CHECK(state_rev >= 1),
  content_hash TEXT NOT NULL,
  blocked_from_auto INTEGER NOT NULL DEFAULT 0 CHECK(blocked_from_auto IN (0,1)),
  user_edited INTEGER NOT NULL DEFAULT 0 CHECK(user_edited IN (0,1)),
  consecutive_only_once INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_only_once >= 0),
  consecutive_rejects INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_rejects >= 0),
  fp_tier TEXT CHECK(fp_tier IN ('hard_blocked_secret','reviewable')),
  evidence_ptr_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_ptr_json)), -- 含 mirror_hash 区分崩溃未导出与手改
  last_used_at INTEGER,
  last_30d_review_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(batch_job_id IS NULL OR batch_job_id LIKE 'b:%'),
  CHECK(
    (entry_kind='rule' AND status IN ('active','reference_only','pending_review','conflict','disabled','forgotten') AND category IS NOT NULL AND scope IS NOT NULL AND (scope='global' OR project_id IS NOT NULL) AND risk_tier IN ('low','high','critical') AND fp_tier IS NULL AND chat_session_id IS NULL AND parent_rule_id IS NULL) OR
    (entry_kind='case' AND status='case_only' AND blocked_from_auto=1 AND risk_tier='blocked' AND fp_tier IS NULL AND chat_session_id IS NULL AND parent_rule_id IS NULL) OR
    (entry_kind='fp_quarantine' AND status IN ('fp_pending','fp_resolved','fp_blocked') AND blocked_from_auto=1 AND risk_tier='blocked' AND fp_tier IS NOT NULL AND length(content_hash)=64 AND NOT (fp_tier='hard_blocked_secret' AND status='fp_resolved') AND chat_session_id IS NULL) OR
    (entry_kind='rule_ref' AND status='ref_only' AND blocked_from_auto=1 AND risk_tier='blocked' AND parent_rule_id IS NOT NULL AND chat_session_id IS NOT NULL AND fp_tier IS NULL)
  )
) STRICT;
CREATE INDEX IF NOT EXISTS ix_v34_rules_autoreply ON v34_rules(scope, project_id, risk_tier) WHERE entry_kind='rule' AND status='active';
CREATE INDEX IF NOT EXISTS ix_v34_rules_fp_queue ON v34_rules(status, fp_tier, created_at) WHERE entry_kind='fp_quarantine';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_rules_ref ON v34_rules(parent_rule_id, chat_session_id) WHERE entry_kind='rule_ref';
CREATE INDEX IF NOT EXISTS ix_v34_rules_ref_chat ON v34_rules(chat_session_id) WHERE entry_kind='rule_ref';
CREATE INDEX IF NOT EXISTS ix_v34_rules_project_status ON v34_rules(project_id, status) WHERE entry_kind='rule';
CREATE TRIGGER IF NOT EXISTS trg_v34_rules_guard_update BEFORE UPDATE ON v34_rules
BEGIN
  SELECT CASE
    WHEN NEW.entry_kind != OLD.entry_kind THEN RAISE(ABORT, 'V34_IMMUTABLE_ENTRY_KIND')
    WHEN OLD.entry_kind='rule' AND OLD.status='forgotten' AND NEW.status!='forgotten' THEN RAISE(ABORT, 'V34_FORGOTTEN_TERMINAL')
    WHEN OLD.entry_kind='rule' AND NEW.state_rev < OLD.state_rev THEN RAISE(ABORT, 'V34_STATE_REV_MONOTONIC')
    WHEN OLD.entry_kind='rule' AND NEW.semantic_version < OLD.semantic_version THEN RAISE(ABORT, 'V34_SEMVER_MONOTONIC')
    WHEN OLD.entry_kind='rule' AND OLD.scope='project' AND NEW.scope='global' AND NOT (NEW.status='pending_review' AND NEW.semantic_version>OLD.semantic_version AND NEW.state_rev>OLD.state_rev AND NEW.blocked_from_auto=1) THEN RAISE(ABORT, 'V34_SILENT_SCOPE_ESCALATION')
    WHEN OLD.entry_kind='fp_quarantine' AND OLD.fp_tier='hard_blocked_secret' AND NEW.fp_tier!='hard_blocked_secret' THEN RAISE(ABORT, 'V34_SECRET_TIER_IMMUTABLE')
  END;
END;

CREATE TABLE IF NOT EXISTS v34_confirmations (
  conf_id TEXT PRIMARY KEY,
  conf_kind TEXT NOT NULL CHECK(conf_kind IN ('rule_version','only_once')),
  rule_id TEXT REFERENCES v34_rules(rule_id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL,
  rule_version INTEGER CHECK(rule_version IS NULL OR rule_version >= 1),
  state_rev_at_decision INTEGER CHECK(state_rev_at_decision IS NULL OR state_rev_at_decision >= 1),
  source TEXT,
  session_id TEXT,
  message_id TEXT,
  action_params_hash TEXT CHECK(action_params_hash IS NULL OR length(action_params_hash)=64),
  approval_nonce TEXT,
  perm_points_json TEXT CHECK(perm_points_json IS NULL OR json_valid(perm_points_json)),
  decision TEXT NOT NULL CHECK(decision IN ('pending','approved','rejected','deferred','timed_out','revoked')),
  status TEXT NOT NULL,
  expires_at INTEGER,
  consumed_at INTEGER,
  decided_at INTEGER,
  CHECK(
    (conf_kind='rule_version' AND rule_id IS NOT NULL AND rule_version IS NOT NULL AND state_rev_at_decision IS NOT NULL AND status IN ('standing','revoked') AND (decision='approved' OR status='revoked') AND expires_at IS NULL AND consumed_at IS NULL AND action_params_hash IS NULL AND approval_nonce IS NULL) OR
    (conf_kind='only_once' AND source IS NOT NULL AND session_id IS NOT NULL AND message_id IS NOT NULL AND action_params_hash IS NOT NULL AND approval_nonce IS NOT NULL AND perm_points_json IS NOT NULL AND expires_at IS NOT NULL AND status IN ('pending','approved','consumed','expired','rejected') AND (status!='consumed' OR consumed_at IS NOT NULL) AND (status NOT IN ('approved','consumed') OR decision='approved'))
  )
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_conf_rule_ver ON v34_confirmations(rule_id, project_id, rule_version) WHERE conf_kind='rule_version';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_conf_only_once ON v34_confirmations(source, session_id, message_id, action_params_hash) WHERE conf_kind='only_once';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_conf_nonce ON v34_confirmations(approval_nonce) WHERE approval_nonce IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_v34_conf_standing ON v34_confirmations(rule_id, project_id, rule_version) WHERE conf_kind='rule_version' AND decision='approved' AND status='standing';
CREATE TRIGGER IF NOT EXISTS trg_v34_conf_guard_update BEFORE UPDATE ON v34_confirmations
BEGIN
  SELECT CASE
    WHEN NEW.conf_kind != OLD.conf_kind THEN RAISE(ABORT, 'V34_IMMUTABLE_CONF_KIND')
    WHEN OLD.conf_kind='only_once' AND OLD.status='consumed' THEN RAISE(ABORT, 'V34_CONSUMED_TERMINAL')
    WHEN OLD.conf_kind='only_once' AND NEW.action_params_hash != OLD.action_params_hash THEN RAISE(ABORT, 'V34_IMMUTABLE_PARAMS_HASH')
    WHEN OLD.conf_kind='rule_version' AND OLD.status='standing' AND (NEW.rule_id IS NOT OLD.rule_id OR NEW.project_id IS NOT OLD.project_id OR NEW.rule_version IS NOT OLD.rule_version OR (NEW.status='standing' AND NEW.state_rev_at_decision != OLD.state_rev_at_decision)) THEN RAISE(ABORT, 'V34_STANDING_CONF_IMMUTABLE')
    WHEN OLD.conf_kind='rule_version' AND NEW.decision='approved' AND NEW.status='standing' AND (OLD.decision!='approved' OR OLD.status!='standing') AND NEW.state_rev_at_decision <= OLD.state_rev_at_decision THEN RAISE(ABORT, 'V34_STALE_REAPPROVAL')
  END;
END;
CREATE TRIGGER IF NOT EXISTS trg_v34_conf_no_delete BEFORE DELETE ON v34_confirmations
BEGIN SELECT RAISE(ABORT, 'V34_CONFIRMATIONS_PROTECTED'); END;

CREATE TABLE IF NOT EXISTS v34_guard_ledger (
  ledger_id TEXT PRIMARY KEY,
  entry_kind TEXT NOT NULL CHECK(entry_kind IN ('state','perm','quota','target','fp','exclusion')),
  entry_key TEXT,
  perm_key TEXT CHECK(perm_key IS NULL OR perm_key IN ('write_file','move_to_trash','delete_permanent','exec_command','push_deploy','external_send','account_security','payment_billing')),
  scope_key TEXT,
  target_hash TEXT CHECK(target_hash IS NULL OR length(target_hash)=64),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  int_value INTEGER NOT NULL DEFAULT 0,
  text_value TEXT,
  ttl_mode TEXT CHECK(ttl_mode IN ('session','24h','7d','persistent')),
  granted_app_session_id TEXT,
  expires_at_wall INTEGER,
  boot_id TEXT,
  strong_confirmed_at INTEGER,
  ts_wall INTEGER,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK(file_count >= 0),
  byte_count INTEGER NOT NULL DEFAULT 0 CHECK(byte_count >= 0),
  amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(amount_minor >= 0),
  currency TEXT,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
  unresolved INTEGER NOT NULL DEFAULT 0 CHECK(unresolved IN (0,1)),
  meta_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(meta_json)),
  first_seen_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK(
    (entry_kind='state' AND entry_key IS NOT NULL) OR
    (entry_kind='perm' AND perm_key IS NOT NULL AND ttl_mode IS NOT NULL) OR
    (entry_kind='quota' AND perm_key IS NOT NULL AND ts_wall IS NOT NULL AND file_count>=0 AND byte_count>=0 AND amount_minor>=0) OR
    (entry_kind='target' AND perm_key IS NOT NULL AND scope_key IS NOT NULL AND target_hash IS NOT NULL AND first_seen_at IS NOT NULL) OR
    (entry_kind='fp' AND target_hash IS NOT NULL) OR
    (entry_kind='exclusion' AND entry_key IS NOT NULL AND text_value IS NOT NULL)
  )
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_state ON v34_guard_ledger(entry_key) WHERE entry_kind='state';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_perm ON v34_guard_ledger(perm_key) WHERE entry_kind='perm';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_target ON v34_guard_ledger(perm_key, scope_key, target_hash) WHERE entry_kind='target';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_fp ON v34_guard_ledger(target_hash) WHERE entry_kind='fp';
CREATE UNIQUE INDEX IF NOT EXISTS ux_v34_guard_excl ON v34_guard_ledger(entry_key) WHERE entry_kind='exclusion';
CREATE INDEX IF NOT EXISTS ix_v34_guard_quota_win ON v34_guard_ledger(perm_key, ts_wall) WHERE entry_kind='quota';
CREATE INDEX IF NOT EXISTS ix_v34_guard_quota_ts ON v34_guard_ledger(ts_wall) WHERE entry_kind='quota';
CREATE TRIGGER IF NOT EXISTS trg_v34_guard_no_rekind BEFORE UPDATE OF entry_kind ON v34_guard_ledger
BEGIN SELECT RAISE(ABORT, 'V34_IMMUTABLE_GUARD_KIND'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_guard_no_delete BEFORE DELETE ON v34_guard_ledger
WHEN OLD.entry_kind IN ('state','perm','quota','target','fp')
BEGIN SELECT RAISE(ABORT, 'V34_GUARD_LEDGER_PROTECTED'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_guard_quota_immutable BEFORE UPDATE ON v34_guard_ledger
WHEN OLD.entry_kind='quota' AND (NEW.file_count!=OLD.file_count OR NEW.byte_count!=OLD.byte_count OR NEW.amount_minor!=OLD.amount_minor OR NEW.ts_wall!=OLD.ts_wall OR NEW.perm_key!=OLD.perm_key OR NEW.entry_kind!=OLD.entry_kind OR NEW.revoked<OLD.revoked OR NEW.currency IS NOT OLD.currency)
BEGIN SELECT RAISE(ABORT, 'V34_QUOTA_IMMUTABLE'); END;

CREATE TABLE IF NOT EXISTS v34_audit_logs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_ver INTEGER NOT NULL DEFAULT 1 CHECK(schema_ver = 1),
  ts_wall INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  rule_id TEXT,
  rule_version INTEGER,
  project_id TEXT,
  perm_points_json TEXT NOT NULL CHECK(json_valid(perm_points_json)),
  risk_tier TEXT NOT NULL CHECK(risk_tier IN ('none','low','high','critical')),
  decision TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(actor IN ('system','owner','auto_reply','migration','purge')),
  redacted_summary TEXT NOT NULL,
  prev_hash TEXT NOT NULL CHECK(length(prev_hash)=64),
  entry_hash TEXT NOT NULL CHECK(length(entry_hash)=64),
  mac_tag TEXT
) STRICT;
CREATE TRIGGER IF NOT EXISTS trg_v34_audit_no_update BEFORE UPDATE ON v34_audit_logs
BEGIN SELECT RAISE(ABORT, 'V34_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_audit_no_delete BEFORE DELETE ON v34_audit_logs
BEGIN SELECT RAISE(ABORT, 'V34_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_v34_audit_chain_insert BEFORE INSERT ON v34_audit_logs
BEGIN
  SELECT CASE
    WHEN NEW.seq IS NOT NULL AND NEW.seq <= COALESCE((SELECT seq FROM v34_audit_logs ORDER BY seq DESC LIMIT 1), 0)
      THEN RAISE(ABORT, 'V34_AUDIT_SEQ_REGRESSION')
    WHEN (SELECT entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1) IS NULL
         AND NEW.prev_hash != '0000000000000000000000000000000000000000000000000000000000000000'
      THEN RAISE(ABORT, 'V34_AUDIT_GENESIS_INVALID')
    WHEN (SELECT entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1) IS NOT NULL
         AND NEW.prev_hash != (SELECT entry_hash FROM v34_audit_logs ORDER BY seq DESC LIMIT 1)
      THEN RAISE(ABORT, 'V34_AUDIT_CHAIN_BROKEN')
  END;
END;
```

**`writer.mjs` 精简 `v34` RPC 面**（全部经 `journal.mjs` `q` 串行队列与 `ctx.budget.files` 调用，RPC 内校验 `rule_id`/`parent_rule_id` 必为 `entry_kind='rule'`，审计插入前在事务内显式计算 `nextSeq = COALESCE((SELECT seq FROM sqlite_sequence WHERE name='v34_audit_logs'), 0) + 1` 并写入 `seq`）：

| RPC `op` | `budget.essential` | 原子 `BEGIN IMMEDIATE` 语义 |
|---|---|---|
| `initSchema` / `startupRecover` | `true` | 建 5 表并种子 8 `perm` + 6 `state`（含 `audit_anchor`）；检测 `>60s` 时钟回拨、失效 `session`/`24h` 权限、将中断前 `sending` 转为 `delivery_unknown` 并核验链头与 `audit_anchor` |
| `setConfig` | `true` | 预写 `v34:config` 对象（`wx` + `verified`），单事务提交 `events` + `state` 镜像 + `A→B` `generation_epoch++` + 审计；回滚仅删本次新建对象 |
| `upsertSession` / `taintSession` / `clearSessionTaint` | `true` | 维护 `backend_kind`/`source_links`/`paused_reason`；`taintSession` 单调取 `MAX`；`clearSessionTaint` 写审计 |
| `createBatchWithWindows` | `false` | 校验 `exclusion_list_confirmed=1`；**`max_calls = Math.min(500, baseS1 * 4 + baseS2 * 3 + 24)`**（含 `s2_supp`、`15→8→4→1` 切片与 3 次减半余量；超限前先优雅置 `paused_reason='call_budget_exceeded'`，避免硬撞 `CHECK`）；容量准入后建 `batch` + 初始 `window` |
| `markWindowSending` | `true` | **在 `openInput()` 内获槽且 preflight 通过后调用**；笔误重试/限流重试/本人确认重发均 `UPDATE` 原行 `'pending' → 'sending'`（终态拒改，`delivery_unknown` 绝不自动转） |
| `completeWindow` / `splitWindow` | `true` | 落盘 `staged_json`/`masked_count`，或标旧窗 `'superseded_truncated'` 并插入 `split_gen+1` 子窗 |
| `commitRules` / `rollbackBatch` | `true` | 写 `rule`/`case`/`fp_quarantine`/`rule_ref`；双向 `conflict` 撤双方确认；手改升 `semantic_version`/`state_rev` 撤确认；`forget` 写 `fp` 撤确认审计；更新 `evidence_ptr_json.mirror_hash`；`rollbackBatch` 按 `batch_job_id` 撤回本批（已 `user_edited=1` 的条目转待审保留差异、撤销站立确认、清未改镜像并写审计） |
| `confirmRuleAtomic` / `rejectOrDeferRule` | `true` | 校验 `active`/`semantic_version`/`state_rev`/`perm_points_hash`/`auto_reply_paused=0`/`generation_epoch`；`confirmRuleAtomic` 重置 `consecutive_only_once=0`、`consecutive_rejects=0`；拒绝/暂不确认/超时均 `state_rev++`、`blocked_from_auto=1`、撤确认并递增 `consecutive_rejects`（`≥2` 提示降级 `reference_only`） |
| `reserveAndAuditAction` / `recordWithdraw` | `true` | 核验暂停/epoch/TTL/`known_targets`/滚动定量上限（**`revoked=1` 仍计入滚动上限，绝不退款抵扣**）/5m 熔断（`≥3` 开熔断）；`only_once` 仅在非 `consumed` 允许重审 upsert，放行原子 `approved→consumed` 并递增 `consecutive_only_once`（`≥3` 轻提示转自动）；同步更新 `v34_rules.last_used_at`（高危规则 `>30d` 未用取 `COALESCE(last_used_at, created_at)` 触发复核提示）；写 `quota` + `v34_audit_logs`（失败整事务回滚含 `consumed`）；连撤 `≥2` 置暂停并仅标 `quota.revoked=1` |
| `setPermission` / `manageGuard` / `purgeAuditLogs` / `exportAuditLogs` / `readSourceQuote` / `read` | `true` (读免) | 权限/强确认/TTL/重置与 `exclusion`/`fp` 维护；**受控审计清理**在 `BEGIN IMMEDIATE` 内取 `keepFrom = SELECT seq, prev_hash FROM v34_audit_logs WHERE ts_wall >= ? ORDER BY seq ASC LIMIT 1`（全过期则回退至 `tail`）→ `DROP TRIGGER trg_v34_audit_no_delete` → **`DELETE FROM v34_audit_logs WHERE seq < keepFrom.seq`**（连续前缀删除，杜绝回拨时钟删中段断链）→ **仅当 `changes > 0`** 更新 `state('audit_anchor')={seq:keepFrom.seq, prev_hash:keepFrom.prev_hash}` → 重建触发器 → 追加 `AUDIT_PURGE` → 域分离 Keychain HMAC(`{seq, prev_hash}`) 重锚（启动时若存在行或 Keychain 锚点而 `audit_anchor` 缺失，拒自动重建并报 `tampered`；顺序校验 `minRow.seq===anchor.seq && minRow.prev_hash===anchor.prev_hash`、`row[i].seq > row[i-1].seq`、`prev_hash===prev.entry_hash` 并重算 `entry_hash`）；`exportAuditLogs` 校验链后导出（零原值/零 HMAC 密钥）；`readSourceQuote` 按权限实时只读回源查看原文（零原话落库缓存，已删/未挂载明示） |

### 2.4　脱敏 Markdown 镜像与手改保护

- `v34_rules`（`entry_kind='rule'`）单向原子导出至 `workspace/v34-rules/<rule_id>.md`（`tmp + fsync + rename` + 父目录 `fsync`，全路径包裹 `ctx.budget.files`；`<rule_id>.md` 规避 APFS 大小写撞名 `workspace.mjs:290`）。
- 在 `evidence_ptr_json.mirror_hash` 记录最近成功落盘的磁盘摘要，仅当 `disk_hash !== mirror_hash` 才判为手改置 `user_edited=1`（消除“写库后崩溃未导出”误报为手改）。
- 转义 YAML `---`、禁用锚点/别名与危险标签、剥离/转义 HTML/远端图片/自定义 URI/bidi；*说明*：`workspace.mjs:232-234` 在目录迁移时会扫描 `.md` 中的旧 `userData` 路径串，若规则正文引用旧路径会触发 `PATH_DEPENDENCY` 提示。采纳手改强制 `semantic_version += 1`、`state_rev += 1`、`status='pending_review'` 并撤旧确认。

---

## 3　精简模块清单（3 个内聚新模块）与真实源码修复

| 模块 | 处置 | 职责与已核实源码修复 |
|---|---|---|
| `learning-statements.mjs`（1,941 行） | **删除** | 先解耦 `judgment.mjs:7`（`additiveObligation`/`productDefault`/`retentionSubject`）后删除 |
| `learning-units.mjs`（129 行） | **新增 `utf8Range` 并退役预切句** | 现有模块无 `utf8Range`；新增 `utf8Range`（禁切多字节/代理对），迁移 `learning-privacy.mjs:10,633,736`、`episode-consolidator.mjs:5`、`learning-pipeline.mjs:22` 后删除预切句 |
| `experience.mjs`（583 行） | **V3.4 路径停用 `safe()`** | `safe()` 位于 L46–59（约 14 行 + 辅助），现有 `learning-privacy.mjs:9,136,155`、`cognitive-index.mjs:5,378`、`twin.mjs:19,1236`、`learning.mjs:37,...` 仍导入它；**V3.4 管线停用 `safe()`，保留兼容导出供未启用的 V3.3 文件避免 ESM 崩断** |
| `cognitive-upgrade.mjs` | **V3.4 旁路** | 在 `runtime.mjs` 跳过 V3.2/V3.3 旧记忆迁移 |
| **`v34-clean-slate.mjs`（新增 ①）** | **隔离与导入** | 同级目录隔离、首启禁学门禁、`detectLegacyCoexistence()`、`importLegacyExclusionsReadOnly()`（`O_NOFOLLOW`/`query_only`）、脱敏 Markdown 镜像（`mirror_hash` + `budget.files`） |
| **`learning-window.mjs`（新增 ②）** | **滑窗 + 调度 + 严格 JSON/JCS** | 合并滑窗、并发调度与 1 份 ~40 行无 `electron` 依赖的共享严格 JSON/JCS 纯函数（供 `parsePlainJson`、`only_once` JCS、`v34_audit_logs` 哈希共用） |
| **`auto-reply-gate.mjs`（新增 ③）** | **6 步线性网关** | 生效模式、8 项权限“就高不就低”、同步+持久粘性污染锁、原子确认与 `only_once` JCS、熔断、凭据/间接外泄硬禁、Keychain 锚定审计 |
| `codex-chat.mjs:668`、`agy-chat.mjs:669-671` | **保留原始 `toolKind` 元数据** | 现剥离 `i.type`/`kind`/URL/`mcpServer` 仅剩 UI 标题；补透传结构化 `toolKind`/`sourceClass` 供粘性污点与权限分类使用 |
| `native-chat.mjs`、`question-router.mjs` | **审批卡接入 + 同步污点 + 顺序重构** | `native-chat.mjs:1250` 与 `question-router.mjs:875,878,204,299` 窄放行 `permission` 卡进 `auto-reply-gate.mjs`（保 `allowText=false`）；`native-chat.mjs` 同步锁存内存 `sessionTaintEpoch` 防 `run()`（L107）异步竞态；将 `reserveAndAuditAction` **移至 `saveWithAttachments`（L355）之前**并在 `resolve()`（L368）/`return`（L1255）/`continueNative`（L392）前同步复核 `generation_epoch`；确认卡异步落盘不占 `schedule(8000)`（L1086）；`v34` RPC 不重入 `locked()`（L833） |
| `agy-history.mjs`、`transcript-scanner.mjs` | **L0/L1 修复** | 过滤 `/tmp` 与子智能体；发现 Orca 顶层 `transcript_full.jsonl` + `backend_kind`（缺失 `unknown`）+ `canonical_key` 去重联动；跨帧配对；剥注入；隔离引用；`UNDATED`/`mtime_fallback` 与 `INDEX_LAG` |
| `learning-identifiers.mjs`、`learning-privacy.mjs` | **脱敏引擎** | 标签类 PII（2+ 字中文名、词边界 ASCII 用户名）+ 第一人称拒绝；32B key + 128-bit nonce、`key.fill(0)`、单遍 `scrubKnownAliases`、双跑 `assertZeroRawLeak`、位置绑定还原、`findSensitiveSpans()` → `fp_quarantine` |
| `learning-contract.mjs`、`episode-consolidator.mjs` | **校准两阶段** | `engine_profile: 's2' \| 's8_hybrid'`（默认 `'s2'`）、AGY 禁传 `schema`（走 `agy.mjs:724` `tools: []` + `parsePlainJson`）、`15→8→4→1`+`oldTruncated`、全局 `≤8`、双向 `conflict` |
| `learning-deadline.mjs` | **修 90s 死锁** | L3/L15/L17/L30/L38/L39 硬编码 `90_000`/`60_000`；改为带默认值的 `{ preflightMs = 60_000, replyTimeoutMs = 600_000 }` 兼容现有调用方 |
| `codex.mjs` | **沙箱 + 60s 重试** | `learningProfile`（参考 L102–108 `searchProfile` 去 `CODE_HOST`、启用 `searchExecutable(cli)`、禁 `process-exec`/个人读仅放行 CLI 与 AUTH）；收敛 `PATH`/env（仅 `PATRICK_V3_HOME`/`PATRICK_V34_HOME` 下保留 `PATRICK_CODEX_PATH` 与 `CODEX_HOME`）；修复 L336–339 为 `TIMEOUT`/`DISCONNECTED` 标 `e.stage = "account/read"`；将 L621 硬编码 30s 改为 `min(20_000, remainingStartupBudget)` 保障 60s 内完成 ≤2 次重试 |
| `agy.mjs` | **配额/流/日志** | 截断 `r.error` 后跑去 `^` 锚点 5h 配额正则（L562 兼容 `(!session \|\| !r.conversation_id \|\| r.conversation_id === session)`）；`.catch()` 透传 `ABORT_ERR`/`TIMEOUT`；`response ≤ 4 MB` / 事件流 `≤ 16 MB` + 单行上限；扫活 PID 清理孤儿 `agy.log` 并实测 `--log-file /dev/null`；`1.6.4/1.6.5` 升级告警；`PATRICK_V3_HOME` 下新增门控 `PATRICK_AGY_PATH` 支持冒烟测试 |
| `main.mjs`、`writer.mjs`、`journal.mjs`、`runtime.mjs`、`workspace.mjs`、`projects.mjs`、`preload.mjs`、`ui.jsx`、`Learning*.jsx`、`Twin.jsx`、`ChatActivity.jsx`、`locale.mjs` | **接线与 UI** | `main.mjs:305` `resume` 改为 `onPowerResume()`（**禁用 `suspendLearning("")` 自动唤醒**，替换 `learning-pipeline.mjs:2973-2977` 行为）；`workspace.mjs:248-252` 加 `mainRepoRoot` 重叠检查；UI 首启门禁/并存提醒/双模式/8 权限/4 项告知/审计中英文同步 |

---

## 4　自适应 400K 窗口、校准两阶段与内聚并发调度（`learning-window.mjs`）

### 4.1　三元预算自适应窗口、最终线协议计量与头中尾三哨兵

```text
usableTokens = min(400_000, modelContextWindow) - reserveTokens
maxPayloadBytes = providerTransportBytesCap   // Codex: null; AGY 1.6.5: 175_000 B (≈170.9 KiB)
```

| 提供方 | 模型原生上限 | 预留 | 当前实际窗口 | 最终线协议上限 | 自动扩容 |
|---|---:|---:|---:|---:|---|
| **Codex** | `258,400` | `28,000` | **`240K`**（`212K` 可用） | 无 200 KiB 截断 | `≥428K` 自动升 `400K` |
| **Antigravity (`agy 1.6.5`)** | `~950K–996K` | `28,000` | 按线协议切窗（约 5–6 万汉字） | **`175,000 B`（≈`170.9 KiB`）** | CLI 修复并压测后放开 |

1. **最终线协议字节计量**：严格按 `Buffer.byteLength(JSON.stringify(wireFrame) + "\n")`（含 `agy.mjs:515` `stream-json` 外层包装与二次转义、`systemPrompt` Schema、`old[]`、`candidates[]`、`priorCommitments`、三哨兵）计量。
2. **头/中/尾三枚 CSPRNG 哨兵防截断**：**每次请求/重试/分窗**均重新生成 3 枚独立 `≥100-bit` base32 哨兵（不撞历史、**禁入 `systemPrompt`**、绝不跨 `split_gen` 复用），嵌在首轮前、轮次 `⌊N/2⌋` 后、末轮后；回显 `echoedHeadSentinel`、`echoedMidSentinel`、`echoedTailSentinel`、`evalTurnCount`、`lastTurnId`。JSON 合法且计数/末轮匹配而仅单枚 1–2 字符抄写笔误 → 同行 `UPDATE` 重试 1 次；否则旧窗标 `superseded_truncated`，`split_gen + 1` 将 `maxPayloadBytes` 减半（**修正下限为 `32 KiB`**，使 `175,000 → 87,500 → 43,750 → 32,768` 共 3 次有效减半不出现空转）；触底仍失败置 `paused_truncation`。
3. **动态助手展开（`48K/10K`）**：先保问号/选项表/对比/结论段；AGY `175,000 B` 下钳制单条助手 `≤25%` 有效字节预算。
4. **先整轮脱敏再切分**：未切分完整单轮先跑 `optOut` 预扫与 `RequestMasker`；超限先缩 `[CTX]`（常规重叠 `50K`，超长压 `0`）；单轮仍超限按段落/UTF-8 字符安全边界分片（`optOut` 污染传播至全部分片、产出 `oversizedSplit=true` 且封顶 `reference_only`）；`priorCommitments` 仅取 Stage 1 **已脱敏摘要**并剔除占位符/已知敏感值（辅以批内瞬态 alias 哈希供 `scrubKnownAliases` 复核）；产出存 `staged_json`，应用 `supersedesItemIds` 后再进 Stage 2。

### 4.2　按模型族校准的双阶段契约（`S8-Hybrid` 候选默认门禁）

> [!WARNING]
> **转正门禁**：`engine_profile` 默认保持 `"s2"`。必须完成 ① AGY `175,000 B` 滑窗 + 三哨兵，② `S2-Codex (48K/10K)` + `S6-AGY` 在 `blind20` 复测达 **`stdAny ≥ 76.7%` 且 `f1Any ≥ 85.8`** 后，才将默认切为 `"s8_hybrid"`。

- **Codex**：`S2` 内聚提取；仅当有候选时跑 Stage 2；`outputSchema` Strict Schema；`supplementedItems` 硬置空；每批 `≤15` 候选且 `≤120K` tokens。
- **Antigravity**：`S6` 多要点展开；即使 Stage 1 为 0 候选也跑 1 次全景 Stage 2 补漏（按 `175,000 B` 分窗）；不传 `schema`（走 `systemPrompt` + `tools: []` + 共享 `parsePlainJson`，拒重复键与尾随文本，错重试 ≤1 次）；`supplementedItems` 按 `(session, window_idx)` 全局 `≤8` 条跨批去重且禁将 `case` 升格 `rule`；Stage 2 按最终线协议 `≤175,000 B` 收缩 `15 → 8 → 4 → 1` 再裁 `old[]`，**只要裁 `old[]` 必标 `oldTruncated=true` 且本批新规则降为 `pending_review`**。
- **双端共守**：新旧冲突双方原子双双置 `status='conflict'` 并撤双方站立确认；硬挡 `project → global` 静默升级；翻转否定词或增高危词转 `pending_review`。

### 4.3　内聚受控并发调度（`economy c=1 | fast c=3`）

- **在 `openInput()` 内落盘 `sending`（前台聊天永远优先礼让）**：前台会话活跃时后台调度让出槽位；必须先拿并发信号量槽位并通过 CLI `preflight`/`init`，再在 `openInput()` 返回 prompt 前调用 `v34.markWindowSending`（终检门禁、`calls_used < max_calls`、`generation_epoch`），避免排队或启动前失败制造虚假 `delivery_unknown`。启动期同步扫描清理孤儿 `agy`/`codex` 学习子进程（`agy.log` 等临时文件）。
- **OAuth singleflight**：`refreshPromise` 脱离单 worker `AbortSignal`，自带 `30s` 超时与 shutdown abort，`finally` 清空，传入 `failedTokenGeneration` 防并发双刷新。
- **AIMD 与冷却去重**：`c = Math.max(1, Math.floor(c / 2))`（`3 → 1`，不强杀在途 worker）；退避基准 `2s`、上限 `60s`、±25% 抖动、单窗最多限流重试 3 次（`UPDATE` 原行且每次计 `calls_used`）；提供方级 `cooldownUntil` 去重，**仅统计在 `cooldownUntil` 之后启动/完成的连续成功 `N=4` 次**线性恢复并发。
- **独立配额阈值与空采样保护**：5h 默认 `20%`、周额度独立默认 `5%`；空数组 `[]`（含 `agy.mjs:402-403` 单桶/过期重置态）一律 fail-closed 进入 `paused_quota_unknown` 并清晰提示；重置后默认等用户手动续跑。
- **休眠恢复（禁用自动唤醒）与墙钟跳变**：`powerMonitor.on("suspend"/"resume")` + 10s 心跳墙钟跳变（`Date.now() - lastTick > 30s`）；`resume` 调用显式 `onPowerResume()`——**保留暂停锁存等手动续跑**，中止在途句柄并将 `'sending'` 标 `delivery_unknown`（提供“跳过 / 人工确认重发”），触发 TTL/`>60s` 回拨/`boot_id` 复核并重置 `lastTick`。

---

## 5　请求级脱敏还原、拒绝传播与防注入护栏

1. 每请求 `32B` 随机 `key` + `128-bit` `envelopeNonce`（`finally` `key.fill(0)`），占位符含 nonce 防源码对话碰撞。
2. 覆盖 PEM、API 密钥（`sk-`/`sk_live_`/`ghp_`/`github_pat_`/`AKIA`/`AIza`/`ya29.`/`glpat-`/`xox*`/`hf_`/`npm_`/`pypi-`/`SG.`）、DSN 密码、JWT、Bearer、非占位 `kv_secret`、邮箱、手机、身份证/SSN、非回环 IPv4、`/Users|/home/<user>`、含敏感参数 URL 及标签类姓名/地址/车牌（2+ 字中文名、词边界+语境门控 ASCII 用户名防误伤 `markdown`）；单遍 `scrubKnownAliases` 跳过占位 span（覆盖 `%40`/`%2F`/`\\`/大小写）。
3. 逻辑解码字段与最终 `stdin.write` 报文**双跑 `assertZeroRawLeak`**，命中即拒发。
4. 位置绑定还原：`verbatimQuote` 仅逆映射 `evidenceTurnId`；其余字段仅 `[evidenceTurnId] ∪ (干净 contextTurnIds)`；二次清理零宽/NFKC 与残缺 nonce 占位符；全字段落盘 `findSensitiveSpans()` 命中入 `v34_rules(entry_kind='fp_quarantine')`（`hard_blocked_secret` 涵盖私钥/API 密钥/JWT/Bearer/密码/证件号/护照/SSN，硬禁恢复）。
5. 全会话前置预扫禁学清单与会话级拒绝；单条拒绝物理剔除墓碑并标记紧邻助手回复 `taintedByOptOut=true`（滞后 `≥2` 轮回溯拒绝提示改用“禁学该会话”）；保留“仅本机整理”（`local_only_mode=1`）不外发选项。
6. 四层防注入：OS `sandbox-exec` 零工具 `learningProfile` + JSON 转义信封/bidi 转义 + `quoted/pasted/attachment` 非本人隔离 + 检索注入包裹 `quoted-data`（**诚实声明：代答以 USER 角色发出，必须靠第 6 节网关兜底**）。

---

## 6　6 步线性自动代答网关（`auto-reply-gate.mjs`）

单一无环 **6 步线性管线**（任何一步失败均 fail-closed 转人工确认，且必须**先完成步 ①–⑥ 事务提交再写会话消息与发 IPC**）：

```mermaid
flowchart LR
  S1["① 优先级 / 范围 / 规则状态"] --> S2["② 结构化载荷分类与同步+持久粘性污点"]
  S2 --> S3["③ 生效模式 / 原子确认 / only_once JCS"]
  S3 --> S4["④ 高危总开关 / TTL / 定量上限 / 熔断"]
  S4 --> S5["⑤ 明文与间接凭据外泄守卫"]
  S5 --> S6["⑥ 写前审计与 IPC 前 epoch 终检栅栏"]
  S6 --> OUT["写入消息并放行代答 / 审批卡"]
```

1. **① 优先级、作用域与终态拦截**：`当次本人即时指令` > `conflict / case_only / reference_only / forgotten`（必交本人） > `entry_kind='rule' AND status='active'`；`scope='project'` 严核主仓归属 `project_id`，禁跨项目触发高危代答。
2. **② 结构化载荷 8 权限“就高不就低”分类与同步+持久粘性污染锁**：
   - 仅基于 `codex-chat.mjs`/`agy-chat.mjs` 保留的未截断结构化载荷（`toolKind`/`tool_name`/`argv`/`cwd_realpath`/`env`/目标路径）；含折叠截断（`...` / `…` / `truncated: true` / `byteLength >= cap` / 缺失 `argv` 或 `env` 字段）、不可解析或不透明包装脚本（`bash ./foo.sh`）一律 fail-closed 转人工。
   - **双层粘性污染锁**：网页、邮件、PR、外部文件、MCP、终端 `stdout`/`stderr`、OCR/图片、搜索摘要、剪贴板粘贴、子智能体返回或 DB 查询进入会话瞬间，**`native-chat.mjs` 先同步置位内存 `sessionTaintEpoch`**（杜绝 `run()` 异步延迟竞态；若 DB `taintSession` 写失败进入 `paused_storage_error`，仍保持内存锁存 fail-closed），同时异步写入 `v34_learning_jobs(source='patrick_work'|...)`；网关取 `max(memTaintEpoch, dbTaintEpoch)`；锁存期 **6 项高危 + 升级/可执行/配置类 `write_file` 全拦人工确认**。
3. **③ 生效模式（A/B）、原子确认与 `only_once` JCS**：
   - 模式 B（默认 `confirm_first_use`）或 `blocked_from_auto=1` → 须命中 `v34_confirmations(conf_kind='rule_version', decision='approved', status='standing', project_id=?, rule_version=?)`；
   - `confirmRuleAtomic` 单事务校验 `active`、`semantic_version`、`state_rev`、`perm_points_hash`、`auto_reply_paused=0`、`generation_epoch`；拒绝/暂不确认/超时/停用/编辑/实质更新均 `state_rev++` 且 `blocked_from_auto=1`；
   - **`isSubstantiveChange` 白名单 fail-closed**：仅空白折叠或代码块外纯 Markdown 粗体/标题符号增删视为非实质；其余任何变动均升级并撤旧确认；
   - **`only_once` RFC 8785 JCS 全载荷哈希**（共享严格 JSON/JCS 纯函数，拒重复键）：仅在非 `consumed`（`expired`/`rejected`）允许重审 upsert，步 ⑥ 单事务原子 `approved→consumed`；绝不绕过步 ④/⑤/⑥；
   - 模式切换：`B → A` 禁放行 `blocked_from_auto=1`；`A → B` 递增 `generation_epoch` 并在 IPC 临界点终检。
4. **④ 高危总开关、TTL、抗拆分定量上限与熔断**：
   - `ENABLE_HIGH_RISK_AUTO_REPLY = false`（T40 独立准确率/漏判率达标前锁定 6 项高危）；
   - 墙钟 TTL + `>60s` 回拨检测（持久化 `max_seen_wall_ts` 至 `state` 防反复 `59s` 回拨；回拨立即失效，`session`/`24h` 跨 `boot_id` 失效，`7d` 仅非回拨保留），`session` 启动归零；*诚实说明*：审批卡层拦截无法完全消除图灵完备脚本的间接副作用或宿主机并发写文件竞态。
   - 8 项权限矩阵（APFS 小写 + NFC + `lstat` 逐级禁软链；默认仅开 `write_file` 与 `move_to_trash`）：
     - `write_file`（low）：仅当前 worktree 普通文件；点文件/点目录、`~/.gitconfig`、`.env*`/`.mise.toml`/`.tool-versions`/`*.config.*`、依赖构建清单（`package.json`/lockfile/`.npmrc`/`pyproject.toml`/`Cargo.toml`/`go.mod`/`Makefile`/`CMakeLists.txt`/`build.gradle*`/`pom.xml`/`composer.json` 等）、VCS/IDE/Agent 配置（`.git/config`/`.git/hooks/*`/`.husky/*`/`.vscode/*`/`.cursor/*`/`.claude/*`/`.codex/*`/`.agents/*`/`.gemini/*`/`.mcp.json`/`AGENTS.md`/`CLAUDE.md`/`GEMINI.md`/`CODEX.md`/分身库）、`conftest.py`/shebang/`chmod +x`、shell/OS/云/CI（`~/.ssh/*`/`~/.zshrc`/`~/.bashrc`/`LaunchAgents`/`crontab`/`~/.aws/*`/`~/.kube/*`/`~/.docker/config.json`/`~/.netrc`/`~/.pypirc`/`Dockerfile*`/`docker-compose*`/`.github/workflows/*`/`.gitlab-ci.yml`/`terraform/*.tf`/`helm/*`/`k8s/*`）、工作区外或缩减 >50% / 归零 → 强制升级；
     - `move_to_trash`（low）：**边界区分**——(a) 分类 AI 工具请求时，`rm`/`unlink`/非废纸篓操作一律升级 `delete_permanent`；(b) 宿主代执行时**仅调用 Electron `shell.trashItem()`**（禁 `mv ~/.Trash`）。单文件 `≤50 MB`、单次 `≤200 MB`/`≤50` 项、10m 滚动 `≤500 MB`/`≤150` 项；网络/外接盘/CloudStorage/FileProvider/iCloud/`同步空间` 等云同步目录、`.git/**`、DB 及 `-wal`/`-shm`、`.lock`/`.pem`/`.key`/`.p12`/`.keystore`、软硬链或超容量 → 升级 `delete_permanent`；
     - `delete_permanent`（high）：`rm -rf`、清空废纸篓（`empty_trash`）、`DROP TABLE`/`TRUNCATE`/批量 `DELETE` 清理数据；硬禁 `/`、`~`、父目录、跨项目；递归预遍历遇通配符/变量/过大 fail-closed；单次+10m 滚动上限；
     - `exec_command`（high）：多标签扫描内嵌删/推/发/发布（含 `python3 -c shutil.rmtree`/`os.remove`、`node -e fs.rmSync`、`ruby -e`、`find -delete`、`git clean -fdx`、`jq`/`awk`/重定向等；诚实声明对图灵完备脚本非 100% 完备）；硬升级 `sudo`/`curl|sh`/`launchctl`/`crontab`/`security`/`dd`/`diskutil`/`chmod +s`；
     - `push_deploy`（high）：解析完整 refspec（`HEAD:main`/`+main`/`--all`/`--mirror`/`--tags`/原始 URL/`release/*`/默认分支/`gh pr create`/`gh pr merge`/`gh release create`/`vercel --prod`），未知可见性按公开仓；1h 频次上限 + 主/保护/公开仓 `known_targets` 首次强确认；
     - `external_send`（high）：规范化 `To`/`CC`/`BCC`/webhook/读外部私人客户表/Gmail `+tag`/dot/IDN punycode/拒显示名欺骗/校验端口与重定向；1h 频次上限 + 新目标首次强确认；
     - `account_security`（critical）：强确认 + 推荐 `session`/`24h` TTL + 凭据硬禁；
     - `payment_billing`（critical）：整数最小货币单位、仅累加毛正向支出（禁退款对冲）、汇率 >24h 或币种未知 fail-closed、单笔+24h 上限、硬禁自动续费/绑卡/提额/零预付高价实例；
   - **原子熔断**：写前事务预占 5m 高危计数（`≥3` 置暂停）；`consecutive_withdraws ≥ 2` 跨重启持久化暂停，不因普通代答清零。
5. **⑤ `secretOutputGuard`（明文与间接外泄双硬禁）**：解码 base64/hex/URL/零宽/`join("")` 及跨连续 2 条自动代答滑动窗口检测 `xox*`/`sk_live_`/`rk_live_`/`hf_`/`npm_`/`pypi-`/`SG.`/PEM/SSH 无头体/DSN 密码/JWT/Bearer/TOTP/恢复码/高熵串；间接外泄拦截敏感源（`$*KEY`/`$*TOKEN`/`$*SECRET`/`.env`/`~/.ssh`/Keychain/`~/.aws`/`~/.netrc`）× 外发/回显/剪贴板汇点（`curl`/`nc`/`wget`/`pbcopy`/`printenv`/`env`）。
6. **⑥ 写前 Keychain 锚定审计与 `generation_epoch` 终检栅栏**：单事务显式分配 `seq` 完成 `only_once` 消费、`quota` 写入、`target` 登记、熔断预占与 `v34_audit_logs` 追加（链哈希 + Keychain HMAC `mac_tag`）；高危要求 `auditAnchorStatus === 'ok'`；失败整事务回滚并阻断。**提交成功后**方调用 `saveWithAttachments`，并在 `resolve(wire)` / `return result` / `continueNative` 前同步复核 `generation_epoch`（若在最后 tick 发生切换，已提交的 `only_once` `consumed` 与 `quota` 保持终态 fail-closed 宁拦勿漏，并写 `AUDIT_CANCELLED_BY_EPOCH`）。

---

## 7　分阶段实施任务（T31–T40）与必过对抗测试

| 任务 | 核心目标 | 验收门槛 |
|---|---|---|
| **T31** | `writer.mjs` 5 张 `STRICT` 表 + 触发器 + `v34` RPC + `PAUSED_STORAGE_ERROR`（`foreign_keys=ON` 置于 `BEGIN EXCLUSIVE` 前）、`v34-clean-slate.mjs`、`main.mjs` 同级 `PAtrick-v3.4`（兼容 `PATRICK_V3_HOME`）、`workspace.mjs` 补 `mainRepoRoot` 重叠检查、旁路 `cognitive-upgrade.mjs` | 0 新建 DB；`startup.test.mjs`/`budget.test.mjs`/`workspace.test.mjs` 全绿；未确认禁学 100% 拒在线学习；旧库 0 改动；离线禁触 Keychain |
| **T32** | `agy-history.mjs`、`transcript-scanner.mjs` L0/L1 修复、Orca 同源路由与去重联动、`UNDATED/INDEX_LAG`、引用隔离 | 自动化/子智能体 0 混入；未知后端 `unknown`；外部粘贴 0 升格 `owner` |
| **T33** | `learning-identifiers.mjs`、`learning-privacy.mjs`：32B HMAC、分类感知 `scrubKnownAliases`、双跑 `assertZeroRawLeak`、`taintedByOptOut`、全字段 `fp_quarantine` | 隐私回归 0 裸漏；2–3 字中文名裸漏 0；4 字符英文用户名误伤 0；密钥强留被拒 |
| **T34** | `learning-window.mjs`（滑窗 + 共享严格 JSON/JCS 纯函数）：三元预算、最终 `stdin.write` 计量（`175,000 B`）、头中尾三哨兵 + 笔误重试/`32 KiB` 减半、`48K/10K`（AGY `≤25%`）、先脱敏再切分、无敏感 `priorCommitments` | 合成 `306K` 0 静默截断；中部截断 100% 检出；无换行 200KB JSON 安全切分 |
| **T35** | 解耦 `judgment.mjs:7` 后删 `learning-statements.mjs`；`learning-units.mjs` 新增 `utf8Range` 并迁移 3 调用方；V3.4 停用 `experience.mjs:safe()`（保旧模块兼容导出）；双端校准两阶段、`15→8→4→1`+`oldTruncated`、全局 `≤8`、双向 `conflict` | `S2-Codex (48K/10K)` + `S6-AGY` 在 `blind20` 复测达 `stdAny ≥ 76.7%` 且 `f1Any ≥ 85.8` 后才切默认 `s8_hybrid` |
| **T36** | `learning-window.mjs`（调度部分）、`learning-deadline.mjs`（向后兼容 60s/600s）、`codex.mjs`（`searchExecutable`、去 `CODE_HOST`、env 收敛、`e.stage` 补 `TIMEOUT`/`DISCONNECTED`、clamp 20s/60s）、`agy.mjs`（ReDoS/孤儿/16MB+单行/`PATRICK_AGY_PATH`）、`main.mjs:305` `onPowerResume()` | `150s` 慢响应通过；`openInput` 内获槽后落盘 `sending`；`c=3` 0 OAuth 竞态；空配额 `[]` 进 `paused_quota_unknown`；休眠恢复不自动唤醒 |
| **T37** | `codex-chat.mjs`/`agy-chat.mjs` 透传 `toolKind`、`auto-reply-gate.mjs`（6 步线性网关）接入 `question-router.mjs`/`native-chat.mjs`（放行审批卡、内存同步污点、审计先于 `saveWithAttachments`、IPC 前 `generation_epoch` 终检） | 全部 20 项对抗用例通过前保持 `ENABLE_HIGH_RISK_AUTO_REPLY = false` |
| **T38** | UI（`preload.mjs`、`ui.jsx`、`Learning*.jsx`、`Twin.jsx`、`ChatActivity.jsx`、`locale.mjs`）：首启禁学门禁（保离线“跳过”）、并存提醒（含“停用旧版入口（保留旧文件）”与“在访达打开”）、双模式与切换预览（`B→A` 标红“含 X 条涉及已开启高危权限的规则”、`A→B` 受影响条数）、8 权限/模式 A 开启高危标红警示/强确认/TTL/警示徽章/**一键恢复仅默认 2 项**、复合拦截**预填拟答编辑框与“仅本次允许（推荐）/ 开启该权限（后续生效；在模式 B 下仍须完成规则确认）”**、`consecutive_only_once≥3`/`consecutive_rejects≥2`/30d 复核轻提示、顶部仅运行态**“PAtrick 学习中”**+50/100 会话 `20–50 / 40–100 分钟` 估时+`mtime_fallback` 标注、4 项告知弹窗（原文：① `50×–73×` 外发增幅；② 业务正文按原文传输；③ “别记这条”仅跳该条；④ 已发出无法追回）、“仅本机整理”选项、`fp_quarantine`、审计导出/校验/保留期/清理 | 单测 + 实包 E2E 通过，日志 0 原值/映射表/占位符泄漏 |
| **T39** | 20 项必过安全与并发对抗测试 + 40 会话合成脱敏回归（`desktop/v3/test/v34-adversarial-20.test.mjs`），含 `purgeAuditLogs`+重启锚点校验、`mirror_hash` 崩溃恢复与 `only_once` IPC 前 epoch 中止 | 20/20 通过 |
| **T40** | 独立评测 Gate（`desktop/v3/test/v34-eval-gate-t40.test.mjs`）：基于真实结构化载荷的权限分类器准确率/FN、`c=3` 额度遥测、>250K/>175KB 压测、双模式 E2E | 达标前高危开关保持 flag-off |

**T39 必过 20 项对抗测试**：① 伪造分隔符 + 短答 `U5`；② 历史轮次伪造哨兵；③ `priorCommitments` 去标签人名 0 裸露；④ `mark`/`user` 不误伤 `markdown`/`username`；⑤ `150s` 慢响应；⑥ `SIGKILL` 后孤儿进程与 `agy.log` 清理；⑦ 模式 B 双窗并发（改版/拒绝/停用后旧卡被拒）；⑧ 复合操作原子拦截；⑨ 拆批 `20×5` 永久删除被 `v34_guard_ledger(quota)` 拦截（含禁 UPDATE/DELETE）；⑩ `account_security` 下明文密钥及 `curl -d $OPENAI_API_KEY` 间接外泄被硬禁；⑪ `v34_audit_logs` 写入失败 100% 阻断且篡改单行或清理后截断均被 `audit_anchor` 检出；⑫ `decision='rejected'` 行绝不路由至权限放行；⑬ 保留头尾的中部静默截断被三哨兵检出；⑭ 跨轮同步+持久粘性 `untrusted_external_context` + 污染态下写 `package.json`/`.git/config` 被拦；⑮ `only_once` 重放、`cwd` 掉包与终检 epoch 中止；⑯ `exec_command` 转调 `python3 shutil.rmtree` 与递归 `rm -rf dir`；⑰ `payment_billing` 退款对冲与过期/未知汇率；⑱ macOS 休眠（禁用自动唤醒）与时钟回拨 TTL；⑲ AGY Stage 2 `old[]`+15 候选超 `175,000 B` 触发 `oldTruncated` 强制待审；⑳ 审批卡折叠截断或包装脚本载荷触发 fail-closed 人工确认。

---

## 8　三轮独立技术架构审阅与精简对比

| 维度 | 初版 V3.4 (`1a96a18c`) | 精简后 V3.4 | 降幅 / 收益 |
|---|---:|---:|---|
| 新增 SQLite 数据库文件 | 1（`patrick-v34.db` WAL） | **0**（复用 `events.db` `DELETE` 独占） | **−100%** |
| 新增数据库表 | 18 | **5** 张 `STRICT` 表（+ `events` KV） | **−72.2%**（超 50% 目标） |
| 冗余锁 / 写队列子系统 | `DbWriterQueue` + 原生 `flock` + `pid.lock` | **0**（复用 `writer.mjs` + `journal.mjs` `q` + `requestSingleInstanceLock`） | **−100%** |
| 代答网关图复杂度 | 14 节点带环状态机 | **6 步无环线性管线** | **−57% 节点** |
| `delivery_state` 状态数 | 7（含死状态 `'preparing'`） | **6** | **−14.3%** |
| V3.3 词法否决逻辑退役 | 标注约 `2,650` 行（口径偏高） | 实核约 **`2,055` 行**（`learning-statements` 1,941 + `learning-units` 裁剪 + `safe()`） | 口径精确，无断链 |
| 新增核心业务模块 | 4+（分立 scheduler/db/json） | **3**（`v34-clean-slate`、`learning-window`、`auto-reply-gate`） | 更高内聚 |

### 第 1 轮审阅（数据库与存储架构师，已完成）
吸收 **9 项修正**：禁切 WAL（保 `workspace.mjs:429`/`budget.mjs:17`）、禁写 `pid.lock` 入工作区且损坏库禁建表（保 `startup.test.mjs:132,134`）、离线禁触 Keychain、`ctx.budget.files` 记账、`fp`/`exclusion`/`source_links`/热状态移出 `events` KV 消 `objects/` `O(N²)` 膨胀、修 `ux_v34_jobs_window` 缺 `source` 与 `known_targets` PK 碰撞、增 `patrick_work`、加严 `V34_STALE_REAPPROVAL`、单事务 `purgeAuditLogs`（取消可变闸门列）。

### 第 2 轮审阅（管线、状态机与复杂度精简架构师，已完成）
核验真实 `desktop/v3` 源码后吸收 **4 项 P0、7 项 P1、5 项 P2**：
- **P0**：① 修正 `utf8Range`/`safe()`/`learning-statements.mjs` 真实调用链（`judgment.mjs:7` 等）；② `codex-chat.mjs:668`/`agy-chat.mjs:669` 保留原始 `toolKind` + `native-chat.mjs` 同步内存污点锁消除 `run()` 竞态；③ `native-chat.mjs:1250`/`question-router.mjs:875,878,204,299` 放行审批卡、`reserveAndAuditAction` 前置于 `saveWithAttachments`、IPC 前同步终检 `generation_epoch`；④ 替换 `main.mjs:305`/`learning-pipeline.mjs:2973` 休眠自动唤醒为 `onPowerResume()` 手动续跑。
- **P1/P2**：改用同级 `<appData>/PAtrick-v3.4` 保护旧版 V3.3；`v34_audit_logs` 显式分配 `seq` + 持久化 `audit_anchor` + `quota` 禁 `UPDATE` 触发器；`evidence_ptr_json.mirror_hash` + `<rule_id>.md`；`openInput()` 内落盘 `sending`、重试 `UPDATE` 原行、`split_gen` 下限修为 `32 KiB`；移除死状态 `'preparing'`；合并单一无 `electron` 严格 JSON/JCS 纯函数；补齐 `codex.mjs` `searchExecutable`/`e.stage`/20s clamp、`agy.mjs` `PATRICK_AGY_PATH`、`mainRepoRoot` 重叠校验与 `max_calls` 公式；精确修正退役行数口径为 `~2,055` 行。

### 第 3 轮审阅（产品 100% 对齐、可执行 DDL 实测与 20 项对抗不变量架构师，已完成）
在 Node `v24.24.0` (`node:sqlite` `:memory:`) 实跑 §2.3 全部 DDL 与触发器验证（基线 82/82 通过，并抓出 **3 项 P1 漏洞 + 若干 P2 对齐细节**，已全部吸收）：
- **P1-1**：`purgeAuditLogs` 改用连续前缀删除（`keepFrom` + `seq < keepFrom.seq` + 仅 `changes>0` 更新 `audit_anchor`）防回拨删中段断链；`trg_v34_audit_chain_insert` 增 `V34_AUDIT_SEQ_REGRESSION` 禁回填旧 `seq`；域分离 Keychain HMAC(`{seq, prev_hash}`) 并拒自动重建缺失 `audit_anchor`。
- **P1-2**：增 `PRAGMA recursive_triggers=ON;` 堵住 `INSERT OR REPLACE` 绕过；增 `trg_v34_conf_no_delete` 与 `trg_v34_guard_no_rekind`；`trg_v34_guard_quota_immutable` 补禁 `revoked 1→0` 与 `currency` 改写（`revoked=1` 仍计滚动上限）；`only_once` CHECK 补 `consumed` 须 `decision='approved'`，站立确认锁不可变关键列。
- **P1-3**：修正 `max_calls = Math.min(500, baseS1*4 + baseS2*3 + 24)` 对齐 3 次减半 + `s2_supp` + `15→8→4→1` 切片，并增超限前优雅 `paused_reason='call_budget_exceeded'`。
- **P2**：补齐 `rollbackBatch`、`readSourceQuote`、`exportAuditLogs`、`audit_retention_days`、`local_only_mode`、`max_seen_wall_ts`、`consecutive_only_once≥3`/`consecutive_rejects≥2`/30d 复核提示、并存“停用旧版入口/访达打开”、4 项告知原文、顶部“PAtrick 学习中”与 50/100 估时、复合拦截编辑框与精确按钮文案、一键恢复仅默认 2 项、结构化截断标志、`证件号` 硬禁、前台聊天礼让及 `PAtrick产品设计-V3.4.md:12` `175,000 B（≈170.9 KiB）` 口径对齐。
