# PAtrick V3.4 技术设计与实施架构

**一句话**　用本机确定性引擎守住“来源核实、位置绑定值级 HMAC 脱敏还原、拒绝轮次物理剔除、JSON 信封防注入、锚点与权限边界”，用 200K 全景滑动窗口 + `S2` 两阶段隔离智能体承担全部语义提取与独立复核。

V3.4（设计稿，目标协议 `episode-3.4.0`）· [V3.4 产品设计](../requirements/PAtrick产品设计-V3.4.md) · [200K 窗口与多方案盲测报告](PAtrick-V3.4/200K窗口与多方案盲测报告.md) · [上一版 V3.3 技术设计](PAtrick技术设计-V3.3.md)

---

## 1　架构总览与核心职责切分

V3.3 的 13 个历史学习/适配模块合计 **14,522 行**，其中近两千行正则（`learning-statements.mjs`）和词法整条阻断（`experience.mjs:safe()`）将语义理解与安全边界混为一谈。V3.4 将职责正交拆分：

- **本机宿主（确定性、零猜测）**：全会话前置禁学与会话级拒绝预扫、来源与多轮本人身份核实、外部来源（`quoted/pasted/attachment`）隔离、`optOut` 及污染助手轮物理剔除、请求级 32 字节随机密钥 HMAC-SHA256 脱敏与**位置绑定**内存还原、编码/大小写敏感值出站阻断、JSON 结构化 nonce 信封防注入、入站 `OWNER Uk` 单源 UTF-8 锚点与 `turnContentHash` 验证、全字段持久化脱敏检查、硬红线权限封顶、WAL 发送状态持久化与幂等回执门控。
- **隔离智能体（语义理解，零工具权限）**：`S2` 两阶段——Stage 1 在 200K 全景滑动窗口内提取记忆、判断标准与一次性案例；Stage 2 对照并集原始多轮切片分批独立复核，执行 `keep / revise_and_keep / demote_to_case / drop`。

```mermaid
flowchart LR
  S1["原生 Codex / 原生 AGY / Orca 全来源日志"] --> L0["L0 发现与跨端去重 (过滤自动化/子智能体)"]
  L0 --> PRE["全会话前置预扫: 永久禁学清单 + 会话级拒绝"]
  PRE --> L1["L1 全轮次本人核验 (剥离注入包装, 隔离外部引用)"]
  L1 --> OPT["单条拒绝物理剔除 + taintedByOptOut 邻近助手污染标记"]
  OPT --> WIN["learning-window.mjs (总 200K: 动态CTX+EVAL+24K预留)"]
  WIN --> M1["learning-privacy.mjs (32B HMAC 值替换 + 脱敏后重验预算)"]
  M1 --> LEAK1["assertZeroRawLeak (解码字段+转义变体双跑阻断)"]
  LEAK1 --> E1["Stage 1 · WAL sending -> 隔离零工具提取 (600s 预算)"]
  E1 --> ANC1["位置绑定还原 + UTF-8 锚点核验 + 暂存(staged)"]
  ANC1 -->|"全会话 0 候选"| DONE["提交已处理窗口游标"]
  ANC1 -->|"有候选"| M2["Stage 2 分批(<=15候选/<=120K) + 新密钥脱敏"]
  M2 --> E2["Stage 2 · 隔离独立语义复核 (4 类裁决 + 风险标签)"]
  E2 --> GATE["本机门控: 全字段残留拦截 / 冲突检测 / 权限封顶 / 抑制去重"]
  GATE --> STORE["脱敏 Markdown + turnContentHash + sidecar 索引"]
  STORE --> USE["二阶不可信引用注入 / 首发默认 reference_only / 冲突问本人"]
```

---

## 2　L0–L5 根因消解与模块重构清单

| 模块（当前行数） | V3.4 处置 | 具体变更与修复的真实源码缺陷 |
|---|---|---|
| `learning-statements.mjs`（1,941 行） | **退役（删除）** | 移除全部本地正则句法否决、动词/持续词表与 `projectReviewEligible`；终结 L5（82.4% 误拦） |
| `learning-units.mjs`（129 行） | **退役预切句** | 移除按逗号/冒号/换行切碎逻辑；保留单源 `utf8Range` 计算与边界校验（禁切多字节/代理对），终结 L4 |
| `experience.mjs`（583 行） | **废除 `safe()` 非隐私拦截** | 删除反引号、引号、域名、长驼峰、路径、业务词等整条阻断，终结 L2（79.6% 非隐私误拦） |
| `learning-identifiers.mjs`（563 行） | **收窄职责** | ① 标签类 PII（姓名/收件人/地址/证件/车牌）仅输出 `{start, end}` 供值级替换；② `declined` 仅保留第一人称针对当前消息/会话的明确拒绝意图（支持“会话级拒绝”单独返回值 `scope: "session" \| "turn"`，模糊表述 fail-closed） |
| `agy-history.mjs`（1,062 行） | **修复 L0 + L1** | ① 排除 `/tmp`、自动化跑批与子智能体目录；② 新增 Orca 顶层 `transcript_full.jsonl` 只读发现并**输出底层真实来源元数据**（缺失则 fail-closed 为 `unknown` 待人工指派，跨来源按指纹去重并记录双向 `sourceLink` 联动“停止新增”）；③ 修复本人校验：核验全部 `USER_INPUT` 轮次；④ `UNDATED` 用文件 mtime 兜底排序并标 `timeReliability: "mtime_fallback"`；`INDEX_LAG` 支持手动刷新 |
| `transcript-scanner.mjs`（1,691 行） | **修复 L1** | 允许 `response_item(user)` 与 `event_msg(UserMessage)` 跨 `developer/world_state/turn_context` 元数据帧配对；剥离 `<environment_context>`/`<AGENTS.md>`/`<subagent_notification>`/`<skill>` 等注入包装；保留 `<send_user_message_question_reply>` 为 `kind: "question_reply"`；**严守 `quoted/pasted/attachment` 非本人隔离** |
| `learning-privacy.mjs`（840 行） | **重构为 V3.4 纯值引擎** | 位置绑定还原、分类感知 `scrubKnownAliases`、转义/大小写变体 `assertZeroRawLeak`、全字段落盘脱敏检查与 `sessionKnownValues` 内存生命周期（第 3 节） |
| `learning-window.mjs`（**新增**） | **新增核心模块** | 总 200K 动态滑动窗口、脱敏后预算复验、`compressAssistantRun`（保护选项段）、超长单轮分片、跨窗无敏感摘要与 `staged` 暂存（第 4 节） |
| `learning-contract.mjs`（75 行） | **升级契约** | Stage 1/2 JSON Schema（含 `riskTags`、`supersedesItemIds`、`old[]` 冲突比对）、JSON nonce 信封与可选 `S5` 接口（第 5 节） |
| `episode-consolidator.mjs`（1,602 行） | **大幅瘦身** | 驱动全会话预扫 + `learning-window` + 分批 `S2` + 跨会话冲突检测 + 脱敏落盘与两阶段幂等提交 |
| `learning-pipeline.mjs`（3,353 行） | **精简与升级** | 协议 `episode-3.4.0`；WAL `sending` 写前落盘、前台抢占策略、`powerMonitor` 休眠监听、`callsUsed >= maxCalls` 冻结、`3.3.x` 只读兼容、引用撤回通知分发 |
| `learning-access.mjs`（341 行） | **增强授权与路由** | 持久化 `consentReceipt`（含四项告知版本号）、Orca 全类型底层路由表（Codex/AGY/unknown）、永久禁学清单与本机预检接口 |
| `learning-deadline.mjs`（**关键修复**） | **解除 90s 硬死锁** | 实测发现 `learning-deadline.mjs:3` 硬编码 `windowMs = 90_000` 并包住 `agy.mjs:289` 与 `codex.mjs:605` 两条学习路径，导致 `600_000ms` 完全失效！V3.4 改为显式接收 `{ preflightMs: 60_000, replyTimeoutMs: 600_000 }`，保留独立 preflight 预算 |
| `agy.mjs`（943 行） | **修复配额/日志/流上限** | ① 将配额识别正则去 `^` 锚点并兼容 `"5-hour third-party usage limit reached"`（含 `init` 前到达且带 `conversation_id` 的情形），改为**带载荷对象** `{ code: "QUOTA", resetsInText }` 回传 UI；② 启动时清扫失效 PID 遗留临时目录并验证关闭/置空 `--log-file`；③ `Promise.resolve(task).catch()` 透传 `ABORT_ERR/TIMEOUT` 原错误码；④ 将 `4 MB` stdout 限制拆为“纯 `response` ≤ 4 MB、流事件累积独立上限 16 MB”；⑤ `close` 时按进程组杀孙进程；⑥ 显式锁版本 `1.6.4/1.6.5` 升级时弹窗告警而非静默失败 |
| `codex.mjs`（1,399 行） | **强化沙箱与预检重试** | ① 新增 `learningProfile`（对齐 `searchProfile:99-105`，加上 `(deny process-exec)` 仅放行 CLI/Node、`(deny file-read-data (subpath PERSONAL))` 仅放行 `AUTH`、收敛 `PATH` 为白名单系统路径、学习态忽略 `PATRICK_CODEX_PATH` 覆盖）；② **严格限定 `e.stage === "account/read" && preparing === true`** 才做最多 2 次退避重试（`500ms/1500ms`，单次上限 `20s`，总 `startup = 60s`），确保 `openInput()` 与 `turn/start` **绝不**重复调用；③ `quota()` 携带重置时间；④ 启动清扫失效 PID 残留 temp/软链 |

---

## 3　请求级 HMAC-SHA256 值脱敏与位置绑定还原引擎（`learning-privacy.mjs` V3.4）

### 3.1　严格生命周期与七道密码学护栏

```text
1. 请求初始化 RequestMasker：
   - key = crypto.randomBytes(32)；同时生成本请求专属随机 envelopeNonce (128-bit hex)，校验不出现在输入正文。
   - 占位符包络含该 nonce（不在仓库/日志硬编码静态字面量），防止历史对话谈及 PAtrick 源码时发生碰撞。
2. 值级识别 findSensitiveSpans()：
   - 正则层：PEM 私钥、云/API 密钥（sk-/ghp_/github_pat_/AKIA/AIza/ya29./glpat- 等）、JWT、
     Bearer Token、kv_secret（排除占位符）、邮箱、手机（CN/E.164）、身份证/SSN、
     非回环 IPv4、/Users|/home/<username>（保留后续相对路径）、含敏感参数/鉴权 URL。
   - 标签层：复用 learning-identifiers.mjs 输出的姓名/收件人/地址/证件/车牌值区间。
   - 同请求同原值用同一 key 计算 HMAC-SHA256 base64url 前 16 位（碰撞扩至 32 位）。
3. 分类感知的单遍扫除 scrubKnownAliases(text)：
   - 禁止盲目按 length >= 4 做无边界子串替换！改为单遍 tokenizer（跳过已占位 span 防重入）：
     * 邮箱/密钥/电话/JWT/URL：大小写不敏感子串替换，并覆盖 URL 编码（%40/%2F）与 JSON 转义（\\）变体；
     * ASCII 用户名/标识符：仅在词边界 + 路径/引号/赋值/@/账号语境替换（避免 mark/user/root/test/work 误伤 markdown/username/localhost）；
     * 中文标签类姓名：取消 >= 4 限制，精确覆盖 2+ 字姓名在同请求其他裸露位置的替换。
4. 出站硬阻断 assertZeroRawLeak(serialized, decodedFields)：
   - 在 JSON 解码后的各逻辑字段与最终序列化报文上双跑检查；
   - 同步检查原值、大小写变体、JSON 转义变体（如 \\）与 URL 编码变体，任一命中立即抛错阻断发送。
5. 位置绑定还原（恢复 V3.3 不变量，禁止全局查表盲还原！）：
   - verbatimQuote：严格仅在对应 evidenceTurnId 轮次内按该轮次创建的 aliasSpan 表逆映射；
   - statement / triggerWhen / exceptionsAndLimits / topic / rationale / revised*：
     仅允许引用 [evidenceTurnId] ∪ (非 optOut 且非 taintedByOptOut 且非 quoted/pasted/attachment 的 contextTurnIds)
     内真实出现过的代号集合，杜绝跨候选、跨助手或跨外部引用搬运敏感值！
   - 还原后再次执行“未闭合/变形/截断 nonce 占位符前缀残留检查”及 NFKC / 零宽字符清理，命中即拒绝该项。
6. 全字段持久化敏感拦截：
   - 对 **全部** 落盘文本字段（topic, statement, triggerWhen, exceptionsAndLimits, rationale,
     Stage 2 reason, cases[], pendingDiffs[], priorCommitmentsSummary）统一跑 findSensitiveSpans()；
   - verbatimQuote 落盘仅存“脱敏占位副本 + {source, sessionId, turnId, utf8Start, utf8End, turnContentHash}”
     （使用单源 utf8Range 计算；turnContentHash 采用本机随机 HMAC 防短引文“选B”被暴力反查；
       按需回源时先验 hash，原日志变更/截断则提示仅展示脱敏摘录）；
   - residualPiiBlocked 待审队列同样 **只存脱敏文本 + 指针 + valueHash**，绝不将未脱敏值暂存磁盘；
   - “强制保留”分级：仅低危（疑似公开邮箱/URL/路径/IP/域名）开放用户二次确认强制保留；
     **PEM 私钥 / API 密钥 / JWT / Bearer / 证件号硬禁强制保留**。
7. finally 零化销毁：key.fill(0)，清空全部 Map；异常/崩溃日志禁止打印原值、代号、映射表或原始报文。
```

### 3.2　前置禁学预扫、单/会话级拒绝与污染传播阻断

1. **全会话前置预扫（零外发前执行）**：在发起窗口 `0` 之前，必须先对**整个会话所有轮次**扫描：
   - **永久禁学/禁上传清单**（解析真实 symlink 与 `git-common-dir` 匹配目录；关键词做 NFKC + 大小写不敏感匹配，默认同时扫用户与助手轮；清单本身以 `0600` 加密或受限本机配置存储；新增排除项时询问用户是否追溯停用已入库条目）；
   - **会话级拒绝表述**（如“这个会话后面都别记了”）：若出现在任意窗口（如窗口 `1`），立刻整会话标 `paused_by_user_phrase` 暂停外发，绝不先发窗口 `0`！
2. **单条拒绝物理剔除 + `taintedByOptOut` 传播阻断**：
   - 被拒轮次 `t` 标 `optOut = true`，正文替换为固定墓碑 `[已按用户本条拒绝指令移除]`；
   - **确定性污染传播**：轮次 `t` 之后、下一条非拒 `OWNER` 轮次之前的所有紧邻助手回复，强制标 `taintedByOptOut = true`——既不纳入后续短答 `contextTurnIds`，也不送入 Stage 2 上下文（保留墓碑标记；Stage 2 若判定候选依赖被拒轮次或污染助手轮，强制 `drop`）。
3. **模糊表述 fail-closed**：同一消息混合长期标准与拒绝意图，或含义难断，默认整条剔除；仅明显为引号/反引号包裹的界面控件文案讨论且无其他拒绝意图时豁免。

---

## 4　200K Token 全景滑动窗口与跨窗状态（`learning-window.mjs`）

### 4.1　预算修正、动态窗口与跨窗无泄漏摘要

- **总预算**：`WINDOW_TOKENS = 200,000`，将预留提升为 **`reserveTokens = 24,000`**（契约提示、JSON Schema、摘要、占位符膨胀与 20+ 条 JSON 输出裕度），**可用输入上限 `176,000` tokens**（与产品文档 `>176K 可用 / 总 200K` 开关口径严格对齐！）。
  - 常规滑窗：`OVERLAP_TOKENS = 50,000`（只读 `[CTX]`）+ `STRIDE_TOKENS = 126,000`（新 `[EVAL]`）+ `24,000`（预留）。
  - **126K–176K 超长单轮**：禁止死守 50K 重叠导致溢出！动态压缩 `[CTX]` 为 `max(0, 176_000 - turnTokens)`，确保完整单轮绝不被拦腰切断。
  - **>176K 单条超长消息**：按段落/换行安全分片并附 `(turnId, sliceIndex, sliceUtf8Base)` 映射回单源 UTF-8 字节，产出强制 `oversizedSplit = true` 且封顶 `reference_only`。
- **脱敏后二次预算校验**：在 `M1` 脱敏完成（考虑到 HMAC base64url 约 `0.6–0.8 tok/char` 膨胀）后**再次核算真实估算 token**；若超 `176,000`，自动缩减当前窗 `[CTX]` 重组包后再发送。
- **跨窗摘要零去标签泄漏（修复 S-4）**：
  - 严禁“先还原再新密钥重脱敏” `priorCommitmentsSummary`（防止失去“联系人：”等标签后姓名裸露进下一窗口）！
  - 方案：**`priorCommitmentsSummary` 仅传递结构化无敏感条目列表** `[{ itemId, turnId, topic, genericAction }]`——宿主确定性丢弃任何含 nonce 占位符或命中 `sessionKnownValues`（仅驻留会话内存、暂停/结束即清零）的分句，以 `<person>/<path>` 等泛型类别词替代。
- **跨窗覆盖与半成品暂存**：
  - 采用 **`supersedesItemIds`（而非 `supersedesTurnId`）**，防止一条复合发言产多条规则时被整轮误删；
  - 多窗口会话（`totalWindows > 1`）前序窗口产出写入受限 `staged` 暂存（`0600` sidecar），**直到最后一个窗口结算并应用全部 `supersedesItemIds` 后才进入 Stage 2 与正式提交**。

### 4.2　助手中间进度折叠（`compressAssistantRun`）

- 连续 `> 2` 条助手回复时：100% 保留全部 `OWNER` 发言、助手首条、**所有命中提问/选项/方案/建议/推荐信号的回复**、及下轮前最后 2 条；其余中部进度折叠为摘要（UI 支持只读展开完整原过程）。
- 单条超 `12,000` 字符助手回复：**先提取并锁定所有命中问号/选项表/结论的段落**，再对其余超长代码/日志段做首尾折叠，防止误切中部选项表。

---

## 5　胜出 `S2` 双阶段契约、防篡改与双端传输

### 5.1　端到端时序

```mermaid
sequenceDiagram
  participant U as 本人
  participant H as 桌面主进程
  participant S as 本地会话源
  participant E1 as 提取会话(轻量同源)
  participant E2 as 复核会话(更强同源)
  U->>H: 确认授权(consentReceipt+预算上限)
  H->>S: 快照读取 + 去重 + 全会话禁学/会话级拒绝预扫
  H->>H: L1 核验 + 拒绝物理剔除 + 污染助手标记 + 200K 滑窗
  loop 每个窗口 w (先检查 callsUsed < maxCalls)
    H->>H: 新 32B 密钥 HMAC + nonce JSON 信封 + 脱敏后预算复验
    H->>H: fsync WAL deliveryState = "sending"
    H->>E1: 隔离只读调用(600s 预算, tools: [])
    E1-->>H: JSON(items, cases, priorCommitments)
    H->>H: 位置绑定还原 + UTF-8 锚点核验 + 暂存 staged + 销毁密钥
  end
  opt 存在候选且未超 maxCalls
    loop Stage 2 分批 (<=15 候选且 <=120K token)
      H->>H: 切片并集(radius=1 ∪ context ∪ supersedes ∪ 墓碑) + 冲突旧规则摘要
      H->>H: fsync WAL deliveryState = "sending"
      H->>E2: 隔离只读独立语义复核(4 类裁决 + riskTags)
      E2-->>H: JSON(decisions, conflicts)
      H->>H: 全字段敏感检查 + 禁静默升 global + 权限封顶 + 销毁密钥
    end
  end
  H->>H: 抑制去重 + 手改 diff 分流 + 原子写入脱敏 Markdown
  H-->>U: 完成摘要与待审入口
```

### 5.2　JSON 契约、风险封顶与防篡改

- **Strict Structured Output 兼容性**：所有字段均列入 `required`，可空值使用 `["string", "null"]`，顶层与嵌套对象均设 `additionalProperties: false`。
- **Stage 1 · `PASS_A_SCHEMA`**（Codex `gpt-6.2-sol` / AGY `gemini-4-carbon-low`）：
  - `items[]` 含 `id, category, scope, topic, statement, triggerWhen, exceptionsAndLimits, rationale, usabilityTier, riskTags[], evidenceTurnId, contextTurnIds[], verbatimQuote, supersedesItemIds[]`。
  - **`riskTags` 枚举**：`["security", "permission", "publish", "delete", "billing", "egress", "compliance", "formatting_only", "other"]`。
  - **双锚点不变量**：短答允许结合紧邻未被拒且非 `taintedByOptOut` 的 `ASSISTANT` 还原语义，但 `evidenceTurnId` 必为 `[EVAL]` 的本人轮次 `Uk`，`verbatimQuote` 必为 `Uk` 连续逐字子串。
- **Stage 2 · `REVIEW_SCHEMA`**（Codex `gpt-6.3-astra` / AGY `gemini-4-carbon-medium`）：
  - **分批上限**：每批 **`≤ 15` 条候选且 `≤ 120K` tokens**，防爆窗、防超时、防 `4 MB` 输出上限。
  - **切片并集**：`radius=1` ∪ 候选全部 `contextTurnIds` ∪ `supersedesItemIds` 对应轮次 ∪ 邻近 `optOut` 墓碑（排除 `taintedByOptOut` 助手正文）；同时附带同项目相关**既有有效规则的脱敏摘要 `old[]`**，实现**跨会话矛盾检测**（输出 `conflicts[]` 并列标记待本人确认，不静默覆盖）。
  - **防静默提权与改写校验**：`revise_and_keep` 输出 `changeSummary` 供审阅 diff；**严禁模型把 `scope` 从 `project` 静默升级为 `global`**（宿主硬挡回原 `project`）；若改写翻转核心否定词或引入未出现过的高危值，标 `pending_review` 不直接生效。
- **可执行硬封顶（消除模型自报漏标）**：
  - V3.4 首发期：**所有历史对话新学条目默认封顶 `reference_only`**，**关闭自动多案例归纳晋升 `auto_decide`**（待未来工作闭环验证通过后再单独版本开启）；
  - 仅在用户分身界面**一键确认启用**后可升为 `auto_decide`，**但以下任一命中永远硬封顶 `reference_only`（前后端双重拦截）**：
    `isSingleTurnSession === true`、`scope === "global"`、`revise_and_keep`、任一 `riskTags` 含 `security|permission|publish|delete|billing|egress|compliance`、或命中本机确定性高危操作词兜底（如强推/跳过校验/直接扣款/删库/对外发邮件等权限红线兜底）。两条 `auto_decide` 冲突时立即回退问本人。
- **统一粒度契约（针对 `blind20` 85.7% `tp_partial`）**：在 `learning-contract.mjs` 明确“默认 + 同对象例外合为一条；不同对象/独立约束分条输出”的准则，并在新冻结回归集上验证。

### 5.3　双端传输规范

| 维度 | Codex CLI | Antigravity CLI |
|---|---|---|
| JSON 约束机制 | 经 **`app-server --stdio` RPC 的 `turn/start.outputSchema`**（Strict Schema） | **禁传 `--json-schema`**；在 `systemPrompt` 注入 Schema 并保持 `tools: []` 单轮纯文本输出，本地 `parsePlainJson` 剥离可选 Markdown fence 并**拒绝尾随非 JSON 文本**，格式错最多重试 1 次 |
| 超时预算 | `learning-deadline.mjs` 显式 `preflightMs: 60_000, replyTimeoutMs: 600_000` | 同左 |
| 重试边界 | **仅 `e.stage === "account/read" && preparing === true`**（最多 2 次：`500ms/1500ms`，单次 `20s`）；`turn/start` 后绝不自动重试 | 仅 `init` 前瞬态 OAuth/网络失败可重试；`init` 后绝不自动重试 |
| 流与进程隔离 | `learningProfile` 禁 `process-exec` 禁读 `homedir()`（仅放行 `AUTH`）+ 白名单 `PATH` | 独立 `sandbox-exec` + `response ≤ 4MB` / 事件流 `≤ 16MB` + 进程组强杀 |
| 可选深扫插件 | 预留 `deepRecallMode: "s5"`（默认关闭）：`S5` 双通 200K 盲提后接 `S2` 分批复核 | 同左 |

---

## 6　间接提示注入防御与四层信任边界（含二阶注入）

1. **OS 级零工具隔离（对齐 `codex.mjs` 与 `agy.mjs`）**：修复 `codex.mjs` 常规 `profile` 漏洞，双端学习进程均在 `sandbox-exec` 下运行于空临时目录，禁用 `process-exec`、禁用工作区/用户文档读取、禁用写入与全部工具（`tools: []`, `write: false`）。
2. **JSON 结构化 nonce 信封（根除分隔符逃逸）**：放弃静态 `<<<OWNER Uk>>>` 字符串拼接！所有历史轮次统一装入 **JSON 数组信封**（每条 `{ id, role, kind, tainted, text }`），`text` 经 `JSON.stringify` 并额外转义 `< > ~ @ $ { } \u2028 \u2029` 与 bidi 控制符（`\u202A-\u202E \u2066-\u2069`，复用 `agy.mjs:671-675` 实践），使攻击者**无法伪造** `<<<END A3>>>` 或假 `ASSISTANT` 选项骗过真实短答 `U5`。
3. **来源隔离与锚点校验**：保留 `quoted / pasted / attachment` 标记隔离；但诚实注明：**若本人未加引用标记直接粘贴恶意外部文本，仅靠结构化锚点无法 100% 区分**，须靠 Stage 1/2 提示识别元指令、第 4 层权限硬封顶兜底。
4. **二阶注入防御（未来有工具的工作对话）**：当从历史学到的 `reference_only` 或 `auto_decide` 规则被检索注入未来**拥有读写/命令工具的工作会话**时：
   - **严禁拼进 system/developer 特权指令**；统一以转义后的**不可信参考数据块（quoted data）**注入；
   - 自动落盘 Markdown 转义 YAML frontmatter 分隔符 `---`、原始 HTML 与 `javascript:`/`data:` 链接；
   - 任何历史规则都绝不赋予写文件、执行高危命令、付款、外发或审批权。

---

## 7　状态机、WAL 崩溃安全与存储载体设计（`episode-3.4.0`）

```mermaid
stateDiagram-v2
  [*] --> Discovered: 只读预览含去重与排除
  Discovered --> LocalOnly: 仅本机整理
  Discovered --> Excluded: 命中永久禁学清单
  Discovered --> SkippedOversized: 用户勾选跳过超200K
  Discovered --> Authorized: 写入 consentReceipt
  Authorized --> WindowRunning: 全会话预扫通过
  WindowRunning --> Paused: 暂停或休眠或会话级拒绝
  WindowRunning --> BudgetExhausted: 达 maxCalls 或配额上限
  BudgetExhausted --> WindowRunning: 调高上限或配额恢复后显式续跑
  Paused --> WindowRunning: 显式继续下一窗口
  WindowRunning --> DeliveryUnknown: WAL sending 后超时或断连
  DeliveryUnknown --> WindowRunning: 人工确认重发或跳过该窗口
  WindowRunning --> Reviewing: 全部窗口完成进入 Stage 2 分批
  Reviewing --> Paused: 暂停或配额上限保留 reviewBatchIndex
  Reviewing --> DeliveryUnknown: 复核 sending 后超时或断连
  Reviewing --> Committed: 全部批次结算并原子提交
  Reviewing --> Committed: 全会话 0 候选跳过 Stage 2
  Committed --> Revoked: 撤回本批并重算多证据依赖
  Revoked --> [*]
```

### 7.1　存储载体清单（**零新增 SQLite 表/列 + 受限 `0600` Sidecar**）

为避免将大体积状态与无界指纹塞进单条回执 JSON 引发写放大与并发丢更新，V3.4 采用**零新增 SQLite 表/列 + 原子 rename + 文件锁（`lockfile`）的 `0600` Sidecar 文件**分载：

| 状态对象 | 落盘载体 | 隐私/并发保护 |
|---|---|---|
| `consentReceipt` / `cursor` / `reviewBatchIndex` / `deliveryState` | 既有 SQLite 任务回执 JSON（复用协议列，含 `engineVersion: "3.4.0"`） | **发送前 `fsync` 落盘 `deliveryState: "sending"`**；重启见 `sending` 一律进 `DeliveryUnknown` |
| `staged` 多窗暂存候选 | `learning-state/staged/<batchId>/<sessionHash>.json`（`0600`） | 仅存脱敏文本 + 指针，会话提交或撤回后立即删除 |
| `suppressedFingerprints`（防复活） | `learning-state/suppressed.jsonl`（`0600`，append-only） | 仅存 `sha256(source + turnId + normalizedQuoteRange)`，**零原文**；V3.3 忘记/拒绝条目启动迁移导入 |
| `pendingDiffs` / `residualQueue` | `learning-state/pending-diffs.json`（`0600`） | 仅存脱敏 diff、指针与 `valueHash`（含 `userLockedTier` 标记） |
| 永久禁学清单 | `learning-state/exclusions.json`（`0600`） | 仅存规范化目录 realpath 与受限关键词配置 |
| `ruleId -> activeChatSessionIds` | `learning-state/rule-refs.json`（`0600`） | 规则忘记/撤回时发射主进程 IPC 事件，触发对应会话顶部通知 |
| Orca 跨源去重映射与 `multiEvidenceRefs` | `learning-state/source-links.json`（`0600`） | 记录双向 `stopLearning` 联动；撤回批次 A 时若 B 仍存活，重选 B 的脱敏陈述与指针 |
| 正式规则与 `contentHash` / `userEdited` | 本机 Markdown + frontmatter 元数据（转义防注入） | 原子写入（`tmp + fsync + rename`）；手改破坏 YAML 或贴入敏感值时阻断注入活跃对话并保留原文件 |

### 7.2　前台抢占、休眠、预检与跨协议兼容

- **前台抢占**：收到前台用户发送时，默认等待当前 HTTP/CLI 响应在安全边界暂停（或用户点“立即让出”触发 abort 并置 `DeliveryUnknown`，避免无意义强杀浪费额度）。
- **Mac 休眠**：监听 Electron `powerMonitor.on("suspend" / "resume")`，休眠前暂停调度新窗口，恢复后重新核验登录态与在途 `sending` 状态。
- **本机预检**：仅做本地确定性扫描（不调 CLI），报告 **Stage 1 精确字节/窗口上限 + Stage 2 经验区间估算**；收窄 `opaque` 高熵告警（排除常规 40/64 位 git SHA、UUID 及 camelCase）。
- **Orca 全类型底层路由**：按会话元数据判定真实底层后端（`codex` → Codex、`antigravity` → Gemini、缺失/第三方 → `unknown` 强制人工指派，严禁静默跨供应商兜底）。
- **跨协议兼容与回滚**：`episode-3.3.13/3.3.14` 已确认回执保持只读可查可撤回，旧未决冻结；`learning.engineVersion` 支持误收率 >15% 或出现 1 次敏感泄漏时一键回滚至 `local-only`/只读模式。

---

## 8　分阶段实施任务（T31–T38）与必过对抗测试

| 任务 | 关键模块与目标 | 合并验收门槛 |
|---|---|---|
| **T31** | `agy-history.mjs`、`transcript-scanner.mjs`：L0/L1 修复、Orca 全类型底层路由判定、去重联动、`UNDATED/INDEX_LAG`、`quoted/pasted/attachment` 隔离 | 自动化/子智能体 0 混入；Orca 未知后端 fail-closed；双端“停止新增”联动；外部粘贴 0 升格 `owner` |
| **T32** | `learning-privacy.mjs`、`learning-identifiers.mjs`：位置绑定还原、分类感知 `scrubKnownAliases`、变体 `assertZeroRawLeak`、全会话禁学/会话级拒绝预扫、`taintedByOptOut`、全字段落盘检查、分级强制保留 | 936 条隐私回归 + 新测试：跨候选代号搬运 0、2–3 字中文名裸漏 0、4 字符英文用户名误伤 0、密钥强制保留被拒、拒绝穿透 0 |
| **T33** | `learning-window.mjs`：200K/50K/126K/24K 滑窗、脱敏后预算复验、动态压缩 `[CTX]`、超长单轮分片、`compressAssistantRun` 保护选项、无敏感 `priorCommitments`、`staged` 暂存 | >250K / 500K 多窗与工具刷屏回放：去标签姓名 0 泄漏、140K–190K 单轮不溢出、`supersedesItemIds` 不误删同轮他项 |
| **T34** | 退役 `learning-statements.mjs`/`learning-units.mjs` 预切句/`experience.mjs:safe()`；重构 `learning-contract.mjs`、`episode-consolidator.mjs`（Strict Schema、分批 Stage 2、`old[]` 跨会话冲突、`riskTags` + 硬封顶） | 100 候选分批不超 120K/600s；`scope` 静默升 `global` 被挡；首发 `auto_decide` 默认封顶与高危硬封顶 100% 生效；冲突并列待确认 |
| **T35** | `learning-deadline.mjs`（解开 90s 死锁）、`agy.mjs`（带载荷配额识别 + `init` 前容错 + 16MB 事件流 + `--log-file` 清理 + 进程组强杀 + 版本升级告警）、`codex.mjs`（`learningProfile` + `account/read` 严格退避重试） | `150s` 慢响应不被 90s 强杀；5h 第三方配额准确返回 `QUOTA` 及重置时间；`account/read` 抖动自动恢复且 `turn/start` 0 重发；`SIGKILL` 残留清理 |
| **T36** | `learning-pipeline.mjs`、`learning-access.mjs`：`episode-3.4.0` WAL `sending`、sidecar 锁与原子 rename、`contentHash` 手改 diff 与删除防复活、`rule-refs` 通知、worktree 归属、`powerMonitor`、`maxCalls`、V3.3 只读兼容 | 崩溃重启 `sending` 必进 `DeliveryUnknown`；手改/忘记重扫 0 覆盖/0 复活；多证据撤回文本重选；引用撤回发顶部通知 |
| **T37** | UI：一分钟告知弹窗（含 50× 字节/非隐私原文/单条拒绝/不可追回）、本机预检、永久禁学、一键降级、`pending_rebind`、强制保留分级、`>200K` 统一口径、中英文同步 | 单测 + 实包 E2E 全通过，日志 0 原值/映射表/占位符泄漏 |
| **T38** | **7 项必过安全对抗测试** + 40 会话脱敏回归 + 新独立留出集（+ 未来工作闭环） | 见下表 |

**T38 必过 7 项对抗用例**：① 伪造 `<<<END A3>>>` + 真实短答 `U5`（JSON 信封拦截）；② `priorCommitments` 去标签人名（0 裸露）；③ 4 字符英文用户名 `mark`/`user`（不误伤 `markdown`/`username`）；④ `150s` 慢响应（验证 `learning-deadline` 放行至 `600s`）；⑤ Stage 2 100 候选分批暂停续跑；⑥ 子进程 `SIGKILL` 后临时目录与 `agy.log` 清理；⑦ `reference_only` 规则注入未来带读写工具的工作对话（二阶注入 0 越权执行）。

---

## 9　独立技术架构审阅与修订记录

由独立首席智能体架构师兼安全审计专家（新上下文子智能体）完成全文与真实源码对抗式审阅，共指出 **11 项严重缺陷（S-1 至 S-11）**、**6 组重要问题（I-1 至 I-6）** 与 **8 项建议**。本版已全部吸收：

| 审阅编号 | 核心发现 | 采纳与修订位置 |
|---|---|---|
| **S-1** | `learning-deadline.mjs:3` 硬编码 `90_000ms` 会让 `600s` 超时失效 | 纳入 §2 重构清单与 T35，显式传 `{ preflightMs: 60_000, replyTimeoutMs: 600_000 }` |
| **S-2** | 全局 `aliasToValue` 还原丢失位置绑定、缺变形占位符残留与转义变体检查 | §3.1 改用 per-request nonce 包络 + `verbatimQuote` 单轮位置绑定 + 候选轮次白名单 + 双跑变体漏检 |
| **S-3** | `scrubKnownAliases` `>=4` 误伤英文词且漏 2–3 字中文姓名 | §3.1 改为单遍 tokenizer 分类感知扫除（ASCII 词边界语境、中文 2+ 字精确扫除、URL/JSON 转义变体） |
| **S-4** | `priorCommitmentsSummary` 还原再脱敏会造成去标签人名泄漏 | §4.1 改为结构化无敏感列表，确定性剔除占位符与 `sessionKnownValues` 命中分句 |
| **S-5** | 落盘检查漏 `topic/rationale/reason/cases` 与 `residualQueue`；强制保留未禁高危凭据 | §3.1 扩至全部落盘字段；待审队列仅存脱敏文本+指针；私钥/密钥/JWT/Bearer/证件号硬禁强制保留 |
| **S-6** | 静态分隔符逃逸绕过短答锚点 + 缺二阶注入防御 | §6.2 改用 JSON 转义信封 + bidi/控制符转义；§6.4 增加未来工作对话 quoted-data 二阶注入防线 |
| **S-7** | `codex.mjs` 常规 `profile` 未禁 `process-exec` 与读 `homedir()` | §2/§5.3/§6.1 新增对齐 `searchProfile` 的 `learningProfile` + 白名单 `PATH` |
| **S-8** | 缺 `riskTags` 执行机制、漏单轮/外发封顶、自动 ② 晋升与首发声明冲突 | §5.2 增 `riskTags` + 本机高危词兜底 + `isSingleTurnSession`；首发关闭自动 ② 晋升 |
| **S-9** | Stage 2 缺分批、缺 WAL `sending` 状态、零新增表未论证大状态载体 | §5.2 Stage 2 分批 `<=15` 候选/`<=120K`；§7 强制 `fsync sending` WAL 并逐项列明 8 类 `0600` sidecar 载体 |
| **S-10** | 引用撤回通知、Orca 非 AGY 路由、全会话拒绝预扫、跨会话冲突缺承接 | §2/§3.2/§5.2/§7.1/§7.2 全面补齐（含 `old[]` 跨会话冲突与 `rule-refs.json`） |
| **S-11** | Stage 2 切片漏邻近 `optOut`、远距离 `context/supersedes`、禁升 `global` | §3.2/§5.2 增 `taintedByOptOut`、并集切片与 `scope` 静默升 `global` 硬拦截 |
| **I-1..I-6 & 建议** | `agy.mjs` 配额正则/流上限/`--log-file`/版本告警；`codex.mjs` 仅 `account/read && preparing` 重试；`reserveTokens=24K` 与动态 CTX + `supersedesItemIds`；单源 `utf8Range` + HMAC `turnContentHash`；Mermaid #3 去引号；报告 `40.5%–50.6%` / `2.03×` vs `2.28×` / `MiB` 修正 | 全部逐项同步修正至技术设计、产品设计与盲测报告；T38 固化 7 项必过对抗用例 |
