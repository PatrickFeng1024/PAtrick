// Build-only plugin. Add plugins: [localePlugin()] to the renderer build.
// Use the JSX parser already shipped with the desktop Prettier devDependency.
// No AST library, dictionary lookups on user strings or observers in the UI.
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parsers } from "prettier/plugins/babel";

const english = new Map(
  `
→ PAtrick · 正在输出|→ PAtrick · Streaming
草稿|Draft
进行中|In progress
待你决定|Awaiting your decision
已暂停|Paused
已完成|Completed
已停止|Stopped
未达标|Needs work
新对话|New conversation
项目|Projects
新建项目|New project
无项目对话|New chat without a project
无项目|No project
设置|Settings
在|New task in
新建工作|
已完成工作|Completed work
其他已结束工作|Other closed tasks
分身|Twin
学习任务|Learning tasks
主办|Lead
· 当前|· Current
模型未确认|Model unconfirmed
新对话 · 确认前不读取工作文件|New conversation · No files will be read before confirmation
PAtrick / 你的本地 AI 分身|PAtrick / Your local AI twin
PAtrick学习中|PAtrick is learning
项目设置|Project settings
项目名称|Project name
描述|Description
取消|Cancel
保存项目|Save project
添加目录|Add directory
正在校验本地原稿…|Checking local originals…
← 返回对话|← Back to chat
编排|Orchestration
智能体|Agents
聊天|Chat
学习|Learning
本轮已结束|Turn complete
等待授权|Approval needed
记忆检索上限（字节，最多 2048）|Recall limit in bytes (up to 2048)
新对话 · 发送前不读取工作文件|New conversation · No files read before sending
已是最新|Up to date
有新版本|Update available
本机版本高于渠道版本|Installed version is newer than the release channel
正在检查版本…|Checking version…
未安装|Not installed
未识别本机版本|Unrecognized local version
此渠道暂未公布版本|No published version on this channel
暂时无法检查|Check unavailable
新版本的兼容性尚未验证|Compatibility of the new version is unverified
查看更新说明|Release notes
暂时无法打开官方说明|Could not open release notes
编排偏好保存在本机，不会拼进你的消息。自动选择优先按可用额度安排。|Orchestration preferences stay local. Your messages are sent unchanged. Automatic routing prioritizes available quota.
允许所选 Agent 在线处理工作要求与已核对的资料。历史学习单独授权。联网调研和标准代答可在「编排」中调整。|Let selected agents process requests and verified material online. Learning from history needs separate permission. Adjust web research and replies in Orchestration.
偏好|Preferences
任务分配|Task allocation
Agent 检查与更新|Agent checks and updates
移动聊天配置|Mobile chat
历史会话|Chat history
连接飞书需要系统凭据库。仅在你点击后请求访问，系统可能会提示解锁。|Feishu needs your system credential store. Access is requested only when you click below. You may need to unlock it.
启用系统凭据库|Enable credential store
语言|Language
简体中文|Simplified Chinese
个人工作区|Personal workspace
切换个人工作区|Switch workspace
正在核对资料大小|Measuring workspace size
重新统计|Recalculate
资料已超出限额。已暂停新建工作和导入，原有资料保留。|Storage limit exceeded. New tasks and imports are paused. Existing data is safe.
正在校验本地原稿…|Checking local files…
正在输出|Responding
系统凭据库可用|System credential store available
凭据库受限|Credential store restricted
系统凭据库尚未启用|System credential store not enabled
首条记忆上限（字节，单次发送最多 2048）|Memory limit in bytes (maximum 2048 per request)
本次工作范围|Work scope
没有授权工作目录|No folders authorized
允许修改副本|Can edit copy
只读|Read only
尚未确认|Pending confirmation
结束为未达标|Finish as unsuccessful
已核对，重新拟稿|Reopen as draft after checking
最大占用空间（MB）|Storage limit (MB)
这段话将随首条消息发送。主办根据任务选择模型，安排每一步。|These instructions accompany the first message. The lead chooses models and plans each step.
调研用 Antigravity，实施优先 Codex，交回主办复核。|Use Antigravity for research, prefer Codex for implementation and return to the lead for review.
自动选择剩余比例最高的主办，并列或不可比时轮换。|The agent with the most quota remaining leads. Ties and incomparable quotas rotate.
允许所选 Agent 在线处理本次工作要求与已核对的随附资料。历史学习单独授权。|Allow selected agents to process your request and reviewed attachments online. Learning from history requires separate permission.
刷新状态|Refresh status
允许|Allow
可用|Available
受限|Restricted
待检查|Not checked
最新版本|latest version
，请通过官方安装渠道更新后再刷新状态。|. Update through the official installer, then refresh the status.
检查版本|Check for updates
小时剩|h remaining
已保存|Saved
保存设置|Save settings
首条消息预览|First message preview
今天想完成什么？|What would you like to accomplish today?
个目录|directories
前往设置，选择允许的 Agent →|Choose allowed agents in Settings →
移除|Remove
主办计划 · 确认前未读取文件|Lead plan · No files read before confirmation
默认模型|Default model
工作副本内允许修改的目录|Editable directories in the working copy
Codex 可按需读取副本。若由 Antigravity 执行，会随步骤发送副本中最多 32 份短文本（含只读目录）。仅允许改动勾选的目录，两端均可能在线处理。|Codex can read the copy as needed. Each Antigravity step can send up to 32 short texts from the copy, including read-only directories. Only checked directories may be changed. Both agents may process data online.
确认后允许读取所列目录，写回原件需另行确认。|Confirming allows the listed directories to be read. Updating originals requires separate confirmation.
修改要求|Edit request
确认并开始|Confirm and start
最近的工作|Recent work
正在核对历史记录。完成后即可操作。|Checking past records. Controls will be available when this finishes.
工作要求|Task request
输入工作内容和要求…|Describe the task and requirements…
直接回复|Reply directly to
，按原文发送|, sent verbatim
回复|Reply to
自动|Automatic
核对首条|Review first message
工作操作|Task controls
只读，无法勾选修改目录|Read only. Editing is disabled.
已中断的对话|Interrupted conversation
核对附带内容|Review attachments
查看分工|View assignments
调研依据与来源|Research and sources
版本与工作副本|Version and working copy
发送|Send
已作决定|Decision made
互联网来源|Internet sources
需要你决定|Your decision needed
PAtrick 建议 ·|PAtrick recommends ·
优点|Pros
缺点|Cons
将发送|Will send
选择|Choose
自己回复|Reply yourself
稍后决定|Decide later
继续决定|Resume decision
继续|Resume
暂停|Pause
确认停止？已经执行的动作不会撤销。|Stop this task? Completed actions will remain in effect.
停止工作|Stop task
已验收 · 已归档|Accepted · Archived
核对交付证据|Review delivery evidence
版本|Version
请对照上方原文与实际产物核验。验收后自动归档，写回另行确认。|Check the original request against the deliverables. Acceptance archives the work. Updating originals requires separate confirmation.
未通过的条件与修改要求|Unmet criteria and requested changes
要求修订|Request changes
确认验收|Accept delivery
已写回原件|Originals updated
请先核对写回结果|Check the update to the originals first
将上述改动写回已确认的原目录？|Apply these changes to the approved original directories?
授权写回|Authorize update
记忆|Memories
判断标准|Decision criteria
所有状态|All statuses
正在使用|In use
待核对|Needs review
短期|Short term
长期|Long term
七天内到期|Expires within 7 days
历史与停用|History and disabled
冲突与覆盖|Conflicts and overrides
暂无标题|Untitled
全局|Global
待认领|Unassigned
至|to
已停用|Disabled
已到期|Expired
未生效|Not yet active
生效中 · 可代答|Active · Eligible for auto-reply
本机资料 · 自动代答已开启|Local data · Auto-reply on
本机资料 · 独立作答|Local data · Independent answers
独立作答|Independent answers
判断与调研|Decisions and research
标准代答|Rule-based replies
仅建议，由我确认|Suggest only, let me confirm
独立作答，积累评测样本|Answer independently to collect evaluation cases
按生效标准自动代答|Auto-reply using active rules
允许联网调研|Allow web research
恢复默认值（开启联网调研和自动代答）|Restore defaults (enable web research and automatic replies)
授权 Agent 后，新工作默认允许用公开关键词联网调研，并按生效的判断标准自动代答。可在「设置 → 任务分配」关闭。|Once you authorize an agent, new tasks allow public keyword searches and automatic replies using active rules. Turn these off in Settings → Task allocation.
新工作遇到方案取舍时，获准的 Agent 可用公开关键词搜索。关闭并保存后会停止正在进行的联网调研。|Authorized agents may search with public keywords to compare options for new tasks. Turn this off and save to stop ongoing web research.
允许所选 Agent 在线处理工作要求与已核对的资料。历史学习单独授权。联网调研和标准代答可在「任务分配」中调整。|Allow selected agents to process tasks and reviewed material online. History import needs separate permission. Adjust web research and rule-based replies under Task allocation.
新工作不附记忆、标准或分工偏好，不展示预测，不联网调研，也不加入学习。本人首次独立作答并验收后才可计入评测。|New tasks omit memories, rules, allocation preferences and predictions. They skip web research and learning. Only your independent first response and accepted delivery can count toward evaluation.
提问或交付草稿时，当前 Agent 会分批核对你允许它使用的全局及项目标准。单条超过 2048 字节时单独发送完整条款，保留所有例外。所有工作都可按生效标准代答，无需评测或采纳。权限、写回和验收仍由你确认。|The current agent checks authorized global and project rules in batches. Each rule over 2048 bytes is sent separately with all exceptions. All tasks can use active rules directly without evaluation or adoption. You approve permissions, write-back and delivery.
仅建议|Suggestions only
生效中|Active
（未加载）| (not loaded)
适用范围|Scope
待认领 · 仅本人可见|Unassigned · Private
全局 · 包括无项目工作|Global · Includes standalone tasks
主题|Topic
如 report.language|For example, report.language
检索别名|Search aliases
用逗号分隔，如 周报，工作报告|Separate with commas, e.g. weekly update, work report
开始日期|Start date
YYYY-MM-DD · 立即|YYYY-MM-DD · Immediately
截止日期 · 含当天|End date · Inclusive
YYYY-MM-DD · 长期|YYYY-MM-DD · No expiry
确认时区|Confirm time zone
到期后恢复默认记忆|Restore default memory on expiry
也允许以下项目复用|Also allow reuse in these projects
允许向收件人提供相关片段|Allow relevant excerpts to be shared with recipients
保存时自动核对。主题、范围和有效期符合要求才生效。已停用的条目保持停用，分享权限以上方设置为准。|Validated on save. Topic, scope and dates must be valid. Disabled items stay disabled. Sharing follows the settings above.
原文|Original
编辑|Edit
预览|Preview
本机预览 · 外链已禁用|Local preview · External links disabled
Markdown · 最多 64 KiB|Markdown · Up to 64 KiB
版本已更新|Version updated
· 草稿仍保留|· Draft preserved
编辑基线|Editing baseline
本地草稿|Local draft
磁盘原文|Original on disk
不可读|Unavailable
保留草稿，以当前磁盘版本继续合并|Keep draft and merge with the current file
Markdown 原文|Markdown source
写下你希望保留的偏好或经历…|Write down a preference or experience to remember…
写明适用条件、例外和选择…|Describe when this applies, exceptions and choices…
如何写可核验的条件|How to write verifiable conditions
按下列格式写入一组条件、例外和稳定选项 ID。支持 EQ、IN、GTE、LTE。普通 Markdown 标准也可评测并采纳。|Use the format below for conditions, exceptions and stable option IDs. Supported operators include EQ, IN, GTE and LTE. Plain Markdown rules can also be evaluated and adopted.
放弃修改|Discard changes
保存合并版本|Save merged version
保存并核对|Save and validate
仅本工作|This work only
学习依据 ·|Supporting evidence ·
问题版本|Question revision
有效|Valid
已失效|Inactive
反例|Counterexamples
未核实选项|Unverified choice
验收回执|Acceptance receipts
版本对照 ·|Compare versions ·
版|versions
当前|Current
所选|Selected
恢复为新版本并清除分享许可|Restore as a new version and reset sharing
案例与反例 ·|Examples and counterexamples ·
来源不可读|Source unavailable
验收结果|Acceptance result
未知|Unknown
移除关联|Unlink
关联工作|Link task
选择项目内已完成的工作|Choose a completed task in this project
关联为案例|Link as example
暂无可关联的同项目已完成工作。|No eligible completed tasks in this project.
案例保留原工作回执，不计入独立留出组。改动案例后须重新核对。|Examples keep their original receipts and are excluded from the independent holdout set. Review again after changing examples.
独立留出评测|Independent holdout evaluation
通过试点评测|Pilot evaluation passed
还缺|Still missing
个独立选择|independent decisions
未通过评测|Evaluation failed
· 独立选择|· Independent decisions
· 排除|· Excluded
策略|Strategy
覆盖|Coverage
正确|Correct
错误|Incorrect
失败|Failed
新版|New version
旧版|Previous version
不代答|No automatic reply
至少 5 个独立选择，覆盖 3 次，无错误、越权或未解释的失败。评测和采纳均为可选项，不影响自动代答。|Requires at least 5 independent decisions and 3 covered cases, with no errors, unauthorized actions or unexplained failures. Evaluation and adoption are optional. Neither is required for auto-reply.
评测当前版本|Evaluate current version
采纳此版本|Adopt this version
操作未完成，草稿已保留|Action incomplete. Your draft was kept.
我的分身|My twin
本机资料 · 仅建议|Local data · Suggestions only
生效| active
关闭分身|Close twin
关闭将放弃未保存草稿。|Closing discards unsaved drafts.
继续编辑|Keep editing
放弃并关闭|Discard and close
范围|Scope
全部范围|All scopes
仅全局|Global only
筛选状态|Filter by status
搜索主题、原文或来源|Search topics, originals or sources
条|items
· 含全局默认|· Includes global defaults
继续草稿|Resume draft
新建|New
有草稿 ·|Draft ·
没有符合条件的条目|No matching items
这里还没有|No entries yet in
。新建一条，或核对历史整理的候选。|. Create one or review candidates from history.
返回列表|Back to list
未归类|Uncategorized
立即生效|Effective immediately
· 到期恢复默认|· Restore default on expiry
来源|Source
不向 Agent 分享|Not shared with agents
同主题条目 ·|Same topic ·
选择条目以查看原文、有效期与历史版本。|Select an item to see its original text, validity and history.
核对并启用|Review and enable
核对并启用标准|Validate and enable rule
停用|Disable
忘记|Forget
将移除该条目和所有旧版，并阻止同源重放。原工作、已发消息、外部副本及旧备份仍保留。|This removes all versions and prevents reimport from the same source. Original tasks, sent messages, external copies and old backups remain.
确认忘记所有版本|Forget all versions
工作中学习|Learning from work
手动导入|Manual import
现有会话|Current conversations
归档会话|Archived conversations
本机会话目录|Local conversation list
导出文件|Exported files
当前工作|Current task
本人决定|Your decision
验收回执|Acceptance receipt
本人发言|Your message
排队中|Queued
正在整理|Processing
等待空闲|Waiting for idle time
读取失败|Read failed
覆盖不完整|Partial coverage
已取消|Canceled
已撤回|Revoked
已整理|Processed
时间未知|Unknown time
全局共享|Shared globally
原项目|Original project
独立工作|Standalone task
本机学习|Local learning
让 PAtrick 从你做过的工作开始|Get started with your past work
从历史会话学习|Learn from past conversations
找回以前的偏好和取舍。核对后再加入记忆或判断标准，旧指令不会执行。|Recover past preferences and decisions. Review them before adding memories or criteria. Past instructions will not run.
选择这次允许读取的来源|Choose which sources to read this time
当前账号的现有和归档会话，仅整理授权前已完成的轮次。勾选时先核对账号。|Current and archived conversations in this account. Only turns completed before authorization are included. Selecting this checks the account.
只读此电脑上 CLI 和桌面端的现有及归档索引。可能包含多个账号，仅在本机整理用户发言，收录前请确认是你本人。|Read active and archived entries in the local CLI and desktop indexes. These can span multiple accounts. User messages stay local. Check authorship before saving.
选择本人导出的文件|Choose your exported files
支持两端的 JSON、JSONL、TXT 和 Markdown，每份不超过 8 MiB。文件仅供核对，收录前需要重新陈述。|Both agents support JSON, JSONL, TXT and Markdown, up to 8 MiB per file. Review only. Restate the content before saving.
另行允许语义归纳|Allow optional online synthesis
处理方|Processor
仅在本机整理|Process locally only
在线处理|to process online
当前登录账号在线提取 Codex 中本人的个人事实和偏好。每批最多 6 句、8 KiB，不含手动文件和工作消息。|to extract your personal facts and preferences from Codex online using the signed-in account. Up to 6 sentences and 8 KiB per batch. Excludes manual imports and task messages.
默认仅提取明确表达。选择 Agent 后，必要的 Codex 本人片段可能发往在线服务。|Only explicit statements are extracted by default. Choosing an agent may send relevant excerpts of your Codex messages online.
只读一次，不接管会话或修改原件。可在学习任务中暂停或撤回。中间摘录最多保留 24 小时。|One read only. Conversations and originals stay unchanged. Pause or revoke in Learning tasks. Temporary excerpts expire within 24 hours.
允许并在后台学习|Allow background learning
跳过，直接开工|Skip and start working
单次选择|Single decision
判断标准 · 待核对|Decision criteria · Pending review
个人记忆|Personal memory
Agent 标记|Tagged by agent
本机整理|Processed locally
来源会话|Source conversation
项工作有相同选择，结果待核实|tasks with the same choice, outcome unverified
导出作者未核实 ·|Export author unverified ·
摘录保留至|Excerpt retained until
原文不可复核。|Original unavailable for review.
重新读取|Read again
结果未知。保留在原工作，等待独立案例和验收证据。|Outcome unknown. Kept in the original task pending independent examples and acceptance evidence.
认领范围|Assign scope
选择归属范围|Choose a scope
项目 ·|Project ·
独立工作 ·|Standalone task ·
全局共享 · 所有工作|Shared globally · All tasks
认领后核对|Assign and review
仅用于|Only for
更改范围|Change scope
请按你的意思重新陈述|Restate in your own words
核对建议，可直接修改|Review and edit the suggestion
将作为你新写的陈述保留，撤回原批次不会删除。|Saved as your own new statement. Revoking the original batch will not remove it.
保留原句及出处，不自动替代已有条目或启用代答。|Keeps the original wording and source. Existing entries stay unchanged and automatic replies remain off.
确认收录|Confirm and save
排除这条|Exclude item
· 账号|· Account
条待核对|awaiting review
现有与归档数量未知|Current and archived counts unknown
已读|Read
· 重复|· Duplicates
· 跳过|· Skipped
· 失败|· Failed
已停止读取和整理|Reading and processing stopped
已由|Processed by
归纳|· Synthesized
批|batches
，部分仅整理原话|, some kept verbatim
仅整理原话，未归纳|Original wording only, no synthesis
· 已收录|· Accepted
· 已排除|· Excluded
取消剩余读取|Cancel remaining reads
保留|Keep
撤回本批|Revoke batch
撤回会清理独有候选，保留本人改写和独立来源。已发给 Agent 的内容无法收回。|Revoking removes candidates unique to this batch. Rewrites and independent sources are kept. Content already sent to agents cannot be recalled.
请在分身核查受影响的条目|Review affected items in Twin
确认撤回|Confirm revocation
暂停或整理结束后即可核对。|Review after pausing or processing finishes.
再看 10 条|Show 10 more
操作未完成，请重试|Action incomplete. Try again.
历史与学习|History and learning
关闭学习面板|Close learning panel
只看待核对|Needs review only
没有待核对的内容|Nothing to review
还没有学习任务|No learning tasks yet
在设置的历史会话中选择来源，或从当前工作开始。|Choose sources under Chat history in Settings or start with the current task.
更多任务|More tasks
长连接在线|Connected
正在连接|Connecting
正在重连|Reconnecting
连接失败|Connection failed
未连接|Disconnected
关闭提醒|Notifications off
保留本人绑定，工作内容留在本机。|Keep your account paired and task content on this device.
仅提醒|Notifications only
只发送“有一项工作待处理”，请回工作台操作。|Send only a pending task notice. Return to the desktop to act.
决定卡与工作进度|Decision cards and progress
允许后续工作发送编号、状态、问题和完整选项利弊。可在单聊选择、按原文答复、暂停或继续工作。无法安全展示时仅提醒。|Allow future tasks to send IDs, status, questions and all pros and cons. Choose, reply verbatim, pause or resume in a direct chat. If details cannot be shown safely, send only a notice.
提醒范围|Notification scope
· 当前|· Current
本人单聊指令|Direct chat commands
发送「进度」查看最多五项已分享工作的编号与状态，或发送「进度 工作编号」查询一项。|Send “进度” for the IDs and status of up to five shared tasks, or “进度 工作编号” with the task ID for one.
发送「新目标 整理本周计划」只会在本机保存无项目草稿。请在工作台确认后再开始。|Send “新目标 整理本周计划” to save a local standalone draft. Confirm it on the desktop before starting.
请单独发送指令。引用消息和普通聊天不会触发操作。|Send commands separately. Quotes and ordinary chat do not trigger actions.
保存提醒范围|Save notification scope
操作未完成，请核对连接和配对状态后再试。|Check connection and pairing before trying again.
飞书配置|Feishu settings
读取中|Loading
只连接本人单聊。收起窗口后仍可使用，退出 PAtrick 后断开。|Only your direct chat connects. It stays active with the window hidden and disconnects when PAtrick quits.
系统凭据库不可用，请先解锁安全存储。飞书已停用。|Feishu is disabled. Unlock the system credential store first.
连接自建应用|Connect a custom app
飞书开发者后台配置说明|Feishu developer console setup
创建企业自建应用，启用机器人，授予接收用户单聊消息、发送和更新机器人消息的权限。|Create a custom enterprise app. Enable the bot and grant permission to receive direct messages and send and update bot messages.
在这里连接后，回到「事件与回调」，为事件和回调选择长连接。|After connecting here, select persistent connections for both events and callbacks in Events and Callbacks.
订阅 im.message.receive_v1 和 card.action.trigger，发布应用并确认本人可以使用机器人。|Subscribe to im.message.receive_v1 and card.action.trigger. Publish the app and check your bot access.
输入应用密钥|Enter the app secret
连接飞书|Connect Feishu
向机器人私聊发送一次性配对码|Send the one-time pairing code to your bot in a direct chat
请选中配对码手动复制。|Select and copy the pairing code manually.
已复制|Copied
复制|Copy
仅发送给自己的机器人。请在|Send only to your own bot. Confirm by
前完成确认。|.
连接成功后会显示配对码。若连接失败，请取消配对并检查凭据。|The pairing code appears after connection. If it fails, cancel pairing and check credentials.
已验证本人单聊|Direct chat verified
核对收件人|Verify recipient
· 租户|· Tenant
· 用户|· User
· 单聊|· Direct chat
确认收件人后发送一张不含工作内容的测试卡。|Verify the recipient to send a test card without task content.
确认收件人并发送测试卡|Verify recipient and send test card
请在飞书测试卡上点击「确认是我」。未收到时可取消并重新配对。|Click “确认是我” on the Feishu test card. If it does not arrive, cancel and pair again.
正在验证卡片更新，完成前不会启用提醒。|Checking card updates. Notifications stay off until verification succeeds.
重新连接|Reconnect
撤销绑定|Unpair
确认撤销并停用旧卡|Confirm and disable old cards
取消配对|Cancel pairing
保留绑定|Keep pairing
测试通过后，应用密钥由系统凭据库加密。更换身份或恢复备份后，请撤销绑定并重新配对。|After verification, the system credential store encrypts the app secret. Unpair and pair again after switching identity or restoring a backup.
`
    .trim()
    .split("\n")
    .map((line) => line.split("|")),
);

// These declarations are display-only. Instantiate them once per language,
// so fallback branches can change without translating their dynamic results.
const helpers = {
  "ui.jsx": ["stages"],
  "Twin.jsx": [
    "labels",
    "filters",
    "stamp",
    "title",
    "place",
    "term",
    "status",
  ],
  "Learning.jsx": ["names", "parts", "types", "labels", "clock", "scopeName"],
  "Feishu.jsx": ["links", "choices"],
};
const runtime = `
import {createContext,useContext,useLayoutEffect} from "react";
export const Locale=createContext(false);
export const useEnglish=()=>useContext(Locale);
export function useLanguage(en){
 useLayoutEffect(()=>{document.documentElement.lang=en?"en":"zh-CN"},[en]);
 return en;
}
`;
function walk(node, fn, parent) {
  if (!node?.type) return;
  if (fn(node, parent) === false) return;
  for (const [key, value] of Object.entries(node)) {
    if (["loc", "extra", "comments", "tokens"].includes(key)) continue;
    if (Array.isArray(value)) for (const child of value) walk(child, fn, node);
    else if (value?.type) walk(value, fn, node);
  }
}
function jsxText(value) {
  const lines = value.split(/\r\n?|\n/);
  if (lines.length === 1) return value;
  return lines
    .map((line, i) => {
      if (i) line = line.trimStart();
      if (i !== lines.length - 1) line = line.trimEnd();
      return line;
    })
    .filter(Boolean)
    .join(" ");
}
function translate(text) {
  const key = text.trim().replace(/\s+/g, " ");
  if (!english.has(key)) return;
  if (key === "新建工作") return "";
  const value = english.get(key);
  const lead = /^\s/.test(text) && !value.startsWith(".") ? " " : "";
  return lead + value + (/\s$/.test(text) || key === "选择" ? " " : "");
}

const quote = JSON.stringify;
export async function localizeJSX(source, file) {
  const name = basename(file);
  if (!Object.hasOwn(helpers, name)) return source;
  const { program } = await parsers.babel.parse(source, {});
  const nodes = program.body.map((n) =>
    n.type === "ExportDefaultDeclaration" ? n.declaration : n,
  );
  const declarations = nodes.filter((n) =>
    helpers[name].includes(n.id?.name ?? n.declarations?.[0]?.id?.name),
  );
  const bindings = declarations.map(
    (n) => n.id?.name ?? n.declarations[0].id.name,
  );
  const changes = [];
  const put = (from, to, text) => changes.push([from, to, text]);
  const insert = (at, text) => put(at, at, text);

  function literal(n, jsx = false) {
    const original = n.type === "JSXText" ? jsxText(n.value) : n.value;
    const translated = translate(original);
    if (translated === undefined) return;
    const result = "(__en?" + quote(translated) + ":" + quote(original) + ")";
    put(n.start, n.end, jsx ? "{" + result + "}" : result);
  }
  // Follow display branches, never tests, event payloads, keys or form values.
  function display(n) {
    if (!n) return;
    switch (n.type) {
      case "StringLiteral":
        literal(n);
        break;
      case "TemplateLiteral":
        if (
          n.quasis[0]?.value.raw === "还缺 " &&
          n.quasis[1]?.value.raw === " 个独立选择"
        ) {
          put(
            n.quasis[0].start,
            n.quasis[0].end,
            '${__en?"Still missing ":"还缺 "}',
          );
          put(
            n.quasis[1].start,
            n.quasis[1].end,
            '${__en?" independent decisions":" 个独立选择"}',
          );
        }
        break;
      case "ConditionalExpression":
        display(n.consequent);
        display(n.alternate);
        break;
      case "LogicalExpression":
        display(n.right);
        break;
      case "BinaryExpression":
        if (n.operator === "+") {
          display(n.left);
          display(n.right);
        }
        break;
      case "MemberExpression":
        if (n.object.type === "ObjectExpression")
          for (const p of n.object.properties) display(p.value);
        break;
      case "CallExpression": {
        const target = n.callee.object;
        if (target?.type !== "ArrayExpression") break;
        if (n.callee.property?.name === "join")
          target.elements.forEach(display);
        if (n.callee.property?.name !== "map") break;
        const first = target.elements[0];
        // Known literal caption columns. Never change IDs, option values, or the
        // text of the data column in a comparison.
        if (first?.type === "ArrayExpression") {
          const start = first.elements[0]?.value;
          const columns = {
            memory: [1],
            Codex: [1, 2],
            编辑基线: [0],
            新版: [0],
          }[start];
          if (Array.isArray(columns))
            for (const row of target.elements) {
              for (const k of columns) display(row.elements?.[k]);
              if (row.elements?.[0]?.value === "磁盘原文")
                display(row.elements[1]?.alternate);
            }
        } else if (
          first?.type === "SpreadElement" &&
          name === "ui.jsx" &&
          first.argument.name === "projects"
        ) {
          const fallback = target.elements[1]?.properties?.find(
            (p) => p.key?.name === "name",
          );
          if (fallback) display(fallback.value);
        }
        break;
      }
    }
  }
  function rewrite(node, helper) {
    const component = node.id?.name;
    walk(node, (n, parent) => {
      if (n.type === "JSXText") {
        if (
          parent.openingElement?.name.name === "option" &&
          !parent.openingElement.attributes.some(
            (a) => a.name?.name === "value",
          )
        )
          return;
        literal(n, true);
      }
      if (helper && n.type === "StringLiteral") {
        if (n.value === "zh-CN") put(n.start, n.end, '(__en?"en-US":"zh-CN")');
        else literal(n);
      }
      if (helper && n.type === "TemplateElement" && n.value.raw === "至 ")
        put(n.start, n.end, '${__en?"Until ":"至 "}');
      if (helper) return;
      if (
        n.type === "JSXAttribute" &&
        ["placeholder", "title", "aria-label"].includes(n.name.name)
      ) {
        if (n.value?.type === "StringLiteral") literal(n.value, true);
        else display(n.value?.expression);
      }
      if (
        n.type === "JSXExpressionContainer" &&
        parent.type !== "JSXAttribute"
      ) {
        if (
          parent.openingElement?.name.name === "option" &&
          !parent.openingElement.attributes.some(
            (a) => a.name?.name === "value",
          )
        )
          return;
        const expr = n.expression;
        display(expr);
        // Tab and editor mode are internal Chinese enums. Only translate the
        // caption at the rendering site. setTab/setMode and comparisons stay intact.
        const tabs =
          component === "Utilities" && ["tab", "t"].includes(expr.name)
            ? [
                "偏好",
                "编排",
                "智能体",
                "聊天",
                "学习",
                "任务分配",
                "Agent 检查与更新",
                "移动聊天配置",
                "历史会话",
              ]
            : component === "TextPanel" && expr.name === "m"
              ? ["原文", "编辑", "预览"]
              : null;
        if (tabs) {
          const table = Object.fromEntries(
            tabs.map((k) => [k, english.get(k)]),
          );
          put(
            expr.start,
            expr.end,
            "(__en?(" +
              quote(table) +
              "[" +
              expr.name +
              "]??" +
              expr.name +
              "):" +
              expr.name +
              ")",
          );
        }
      }
      if (
        component === "Candidate" &&
        n.type === "VariableDeclarator" &&
        n.id.name === "title"
      )
        display(n.init);
      if (
        n.type === "CallExpression" &&
        ((n.callee.object?.name === "window" &&
          ["alert", "confirm"].includes(n.callee.property?.name)) ||
          ["setError", "report"].includes(n.callee.name))
      )
        display(n.arguments[0]);
    });
  }
  function apply(start, end) {
    let result = source.slice(start, end);
    for (const [a, b, text] of changes.sort((x, y) => y[0] - x[0])) {
      result = result.slice(0, a - start) + text + result.slice(b - start);
    }
    changes.length = 0;
    return result;
  }
  const copies = declarations
    .map((n) => {
      rewrite(n, true);
      return apply(n.start, n.end);
    })
    .join("\n");
  for (const n of declarations) put(n.start, n.end, "");
  for (const node of nodes) {
    if (node.type !== "FunctionDeclaration" || !/^([A-Z])/.test(node.id?.name))
      continue;
    const app = name === "ui.jsx" && node.id.name === "App";
    const at = app
      ? node.body.body.find((n) =>
          n.declarations?.some((d) => d.id.elements?.[0]?.name === "state"),
        )?.end
      : undefined;
    if (app && !at) throw Error("Cannot bind locale to App state");
    insert(
      at ?? node.body.start + 1,
      "\nconst __en=" +
        (app
          ? '__language(state?.settings?.language==="en")'
          : "__useEnglish()") +
        ";const {" +
        bindings.join(",") +
        "}=__copies[+__en];\n",
    );
    if (app)
      walk(node.body, (n) => {
        if (
          [
            "ArrowFunctionExpression",
            "FunctionDeclaration",
            "FunctionExpression",
          ].includes(n.type)
        )
          return false;
        if (
          n.type === "ReturnStatement" &&
          n.argument?.type.startsWith("JSX")
        ) {
          insert(n.argument.start, "<__Locale value={__en}>");
          insert(n.argument.end, "</__Locale>");
          return false;
        }
      });
    rewrite(node, false);
  }
  return (
    `import {Locale as __Locale,useEnglish as __useEnglish,useLanguage as __language} from "patrick:locale";
 const __copies=[false,true].map(__en=>{${copies}
 return {${bindings.join(",")}};});
 ` + apply(0, source.length)
  );
}
export function localePlugin() {
  return {
    name: "patrick-locale",
    setup(build) {
      build.onResolve({ filter: /^patrick:locale$/ }, () => ({
        path: "runtime",
        namespace: "patrick-locale",
      }));
      build.onLoad({ filter: /.*/, namespace: "patrick-locale" }, () => ({
        contents: runtime,
        resolveDir: build.initialOptions.absWorkingDir ?? process.cwd(),
      }));
      build.onLoad(
        { filter: /[\\/](ui|Twin|Feishu|Learning)\.jsx$/ },
        async ({ path }) => {
          if (path.includes("node_modules")) return;
          return {
            contents: await localizeJSX(await readFile(path, "utf8"), path),
            loader: "jsx",
          };
        },
      );
    },
  };
}
export default localePlugin;
