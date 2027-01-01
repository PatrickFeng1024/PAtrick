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
回到底部|Scroll to bottom
已发消息|Your messages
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
选择来源|Choose sources
预览范围|Preview scope
选择处理方式|Choose processing
提取|Extraction
提取模型|Extraction model
提取强度|Extraction effort
独立核对|Independent review
独立核对模型|Review model
独立核对强度|Review effort
全部|All
个|chats
最近|Last
· 实际|· Available
已处理|Processed
· 已变更|· Changed
· 新增|· New
· 无法读取|· Unreadable
· 升级后需重新分析|· Reanalysis after upgrade
· 送达不明，不重发|· Delivery unknown, no resend
识别到你拒绝学习或外发时，后台会跳过整条输入。下一条仍按原授权处理。|If we detect a request not to learn or share, background learning skips that entire message. Your existing permission still applies to the next one.
后台学习会用临时代号遮盖识别出的个人信息，不能安全分开的内容只留本机。仍可能漏识别部分信息，上下文也可能透露你的身份。普通要求也可能被误拦而漏学。|Background learning masks detected personal information with temporary aliases. Anything that can’t be safely separated stays on this device. Some details may be missed, and context may reveal your identity. Some ordinary requests may also be excluded by mistake.
如有会话不想外发，请选「仅本机整理」。|If you don’t want to share a chat, choose “Process on this device only”.
如有会话不想外发，请选「仅在本机整理」。|If you don’t want to share a chat, choose “Process locally only”.
不想外发这些片段，请勿授权分析这项工作。|If you don’t want to share these excerpts, don’t authorize analysis of this task.
即使写了「不要上传」，你主动发送的工作消息仍按原文交给所选智能体。|Even if you write “do not upload”, messages you send directly still go to the selected agent exactly as written.
以后在项目中保存相同工作目录时，只在本机核对归属，不会再次在线分析。|If you later save the same working folder in a project, PAtrick checks the match on this device only. There’s no further online analysis.
允许复核其他批次的相关旧证据|Allow review of relevant evidence from earlier batches
默认关闭。仅限同一处理端、同一账号和相同用途，且原授权仍有效的证据。|Off by default. Only evidence still authorized for the same processor, account and purpose is eligible.
操作未完成，请重新统计|Action incomplete. Count conversations again.
已开始后台学习|Background learning started
已开始本机整理，未开启在线分析|Local processing started. Online analysis is off.
从会话历史学习|Learn from chat history
从过去的对话里记住你的偏好，学会你如何取舍。你可以在分身里查看原话、修改或撤回。|PAtrick learns your preferences and decisions from past conversations. In Twin, you can check your original words, make changes or revoke access.
本机 · 当前与归档会话|On this device · Current and archived chats
请检查登录和版本|Check sign-in and version
统计时核验来源|Source verified when counting
授权智能体后，新工作默认允许用公开关键词联网调研，并按生效的判断标准自动代答。可在「设置 → 编排」关闭。|After you authorize an agent, new tasks allow public keyword searches and automatic replies using active rules. Turn these off in Settings → Orchestration.
授权 Agent 后，新工作默认允许用公开关键词联网调研，并按生效的判断标准自动代答。可在「设置 → 编排」关闭。|After you authorize an agent, new tasks allow public keyword searches and automatic replies using active rules. Turn these off in Settings → Orchestration.
只读本机 CLI 和桌面端当前及归档索引。未核实归属的内容仅供本机核对。|Read only current and archived indexes from the local CLI and desktop app. Content with unverified authorship stays on this device for review.
仅整理点击授权前完成的轮次。默认在本机处理，仅读取已就绪的来源，不接管会话或修改原件。可暂停或撤回，中间摘录最多保留 24 小时。|Only turns completed before authorization are processed. Processing is local by default and uses ready sources only. Original chats remain unchanged. Pause or revoke at any time. Temporary excerpts are kept for up to 24 hours.
仅核对身份与读取能力…|Checking identity and read access only…
· 取消勾选后可重试，此次不会读取。|· Uncheck to retry. This source will be skipped.
确认此电脑上所选本机索引中的用户发言来自我本人。共享设备请勿勾选。|I wrote the user messages in the selected local indexes on this device. Leave unchecked on a shared device.
无目录的历史|History without a folder
无目录历史的归属|Scope for history without a folder
保留候选，不跨项目引用|Keep candidates within their original scope
只在确认本批缺少目录的历史属于同一项目时指定。已有目录的记录仍按原目录匹配。|Select a project only if every chat without a folder in this batch belongs to it. Other chats still use their original folders.
只统计会话信息，不读正文。开始整理后，名单保存在本机，方便扩大范围，可随时清除。|Counting uses chat metadata only. When processing starts, the list is saved locally so you can expand the scope. Clear it at any time.
先从多少个会话开始？|How many chats should PAtrick start with?
刷新到最新|Refresh
前 · 合并去重后|· Unique chats through this date
个会话，已含归档|chats including archives
只统计到可核对的会话。部分来源不可读，请检查账号、目录及客户端版本后重试。|Only verified chats are counted. Some sources are unreadable. Check the account, folders and app version before trying again.
个会话没有可靠日期，只在全部范围中出现。|chats lack reliable dates and are included only if you choose all chats.
其中归档|· Archived
没有可核对的会话，请换来源或稍后重试。|No verifiable chats. Choose a different source or try again later.
尚无本机速度记录时，开始后先测算。前 5 个样本用于估算提取耗时。|If local timings are unavailable, the first five samples will be used to estimate extraction time.
谁来处理这些会话？|Who should process these chats?
个会话 · 含归档|chats · Archived
重新授权本次范围内已撤回的会话，从原始记录重新学习|Authorize previously revoked chats in this selection and learn from the originals again
仅本机整理|Process on this device only
读取正文，建立定位。暂不提取记忆和判断标准。|Index chat content locally without extracting memories or decision criteria.
查看可用于在线分析的智能体|Show agents for online analysis
暂无支持隔离分析的账号。请检查登录和版本，或先在本机整理。|No account supports isolated analysis. Check sign-in and version, or process locally first.
在线提取和核对 · 使用此账号的额度|Online extraction and review · Uses this account’s quota
接收|to receive excerpts from
所选会话的必要问答片段，可能包含私人或项目资料。会消耗额度，结果以 Markdown 保存在本机。本次不授权以后分享或读取新增历史。|chats. Necessary questions and answers may include personal or project details. This uses quota and saves results locally as Markdown. Future sharing and new chats require separate permission.
返回|Back
稍后再说|Later
导入文件与旧版来源|Import files and legacy sources
返回会话范围|Back to chat selection
从过往对话开始|Start with past conversations
从你以前的选择中找回偏好和取舍。能核实作者、范围和依据的记忆与判断标准会自动生效。旧指令不会执行。|Recover preferences and decisions from past choices. Memories and rules take effect when authorship, scope and evidence are verified. Old instructions will not run.
在设置的学习页中选择来源，或从当前工作开始。|Choose sources in Settings → Learning or start from the current task.
正在核对…|Checking…
允许统计会话|Allow chat count
下一步|Next
允许所选智能体分析并开始|Allow the selected agent to analyze and start
允许读取并在本机整理|Allow reading and process locally
本机工作|Local task
处理中|Processing
等待恢复|Waiting to resume
正在暂停|Pausing
定位中|Indexing
未授权在线分析|Online analysis not authorized
等待前台工作完成|Waiting for foreground work
正在撤回|Revoking
部分未完成|Partially complete
已完成本机整理 · 未授权在线分析|Indexed locally · Online analysis not authorized
如需在线学习，请另行授权。|Authorize online learning separately if you want to use it.
待补|Pending
提取中|Extracting
核对中|Verifying
等待额度|Waiting for quota
等待联网|Waiting for a connection
发送结果未知|Delivery unknown
需重新授权|Renew authorization
来源已改变|Source changed
等待可用空间|Waiting for disk space
原授权已过期或失效，请在「设置 → 学习」重新选择范围并授权。|The original authorization has expired or is no longer valid. In Settings → Learning, select the scope again and renew authorization.
学习规则已更新，请重新选择范围并授权|Learning rules have changed. Select the scope again and renew authorization.
学习规则已更新|Learning rules have changed
请重新选择范围并授权。|Select the scope again and renew authorization.
来源变化或无法复核|Source changed or cannot be verified
证据不完整|Incomplete evidence
模型或账号回执不符|Model or account confirmation mismatch
分析结果格式有误|Invalid analysis result
同一会话的其他页尚未确认，本次请求未发送|Another page in this conversation still needs confirmation. This request was not sent.
送达不明，不会自动重发。重发须在原任务中确认，不能换版重试。|Delivery unknown. No automatic resend. Resending requires confirmation in the original task. You can’t retry by switching versions.
无法确认是否已送达。旧任务不会重发，已确认的结果仍可查看。|Delivery could not be confirmed. Requests from this older task won’t be resent. You can still view confirmed results.
每次提取或复核最多准备 90 秒，含最多 60 秒预检。授权有效并交出输入后，最多再等 90 秒回答。排队另计。|Setup takes up to 90 seconds per extraction or review, including up to 60 seconds for checks. After authorized handoff, PAtrick waits up to another 90 seconds for a reply. Queue time is separate.
提取准备超时，本次未交出输入。|Extraction setup timed out before this input was handed off.
复核准备超时，本次未交出输入。|Review setup timed out before this input was handed off.
提取时已交出输入，等待回答超时。|Extraction timed out waiting for a reply after handoff.
复核时已交出输入，等待回答超时。|Review timed out waiting for a reply after handoff.
迟到的回答不会写入。已交出的内容可能已被处理。|Late replies won’t be saved. Content already handed off may have been processed.
等待重试|Waiting to retry
登录核验未完成，请检查登录后重试|Sign-in check incomplete. Check your account and try again.
重试登录异常页|Retry sign-in checks
处理端暂时不可用，请稍后重试|Agent unavailable. Try again later.
处理端不支持隔离分析|The processor does not support isolated analysis
保存失败，请检查磁盘|Save failed. Check disk space.
片段超出可核对范围|Excerpt too large to verify
条目版本变化|Item version changed
仅在本机保留|Kept on this device
已撤回，需单独重新分析|Revoked. A separate analysis is required.
手动修改待核对|Manual edits need review
等待旧例授权|Awaiting access to earlier cases
无法安全定位|Cannot safely locate the source
分析未完成|Analysis incomplete
来源存在缺口|Gap in source material
计时已暂停|Timer paused
正在测算 · 样本充足后显示预计耗时|Measuring · Estimates appear after enough samples
总计|Total
预计还需| · Estimated time remaining
分钟|min
仅限本次|This time only
若以后也适用，请说明长期要求和范围。|If this should apply again, state the ongoing requirement and its scope.
未能确认项目或范围|Project or scope unclear
请指明适用的项目或工作范围。|Specify the project or tasks this applies to.
复核分类不一致|Classification mismatch
提取和复核对原话的分类不同。请说明这是项目现状、长期要求还是本次选择。|Extraction and review classified your words differently. Clarify whether this describes the project today, an ongoing requirement or a one-time choice.
复核未给出分类|Missing classification in review
无法核实原话的类别。请在工作对话中说明这是事实还是要求。|The review could not establish a category. Clarify in the task chat whether this is a fact or a requirement.
原话无法逐字核实|Could not verify the exact wording
未能在同一句原话中逐字确认对象和陈述。请用完整的一句话说明要求。|The subject and statement could not both be matched exactly in one sentence. Restate the requirement in a complete sentence.
已有同主题条目|An item on this topic already exists
这类提议只能新增，不能改写已有内容。请在「分身」中核对原条目。|This type of proposal can only add a new item. Check the existing item in Twin.
无法确认能否新增条目|Could not confirm that a new item can be added
请在「分身」中核对相关条目和手动修改。|Check related items and manual edits in Twin.
适用条件待核实|Conditions need verification
请在同一条要求里说明适用对象、前提和例外。|State what the requirement applies to, its conditions and any exceptions together.
旧依据需重新核对|Earlier evidence needs review
请重新选择包含旧依据的会话。其他要求会继续学习。|Select the conversations containing the earlier evidence again. Other requirements will continue to be processed.
相同原话出现次序|Occurrence of the same quote
复核未确认|Not confirmed in review
复核未能从原话中确认这项判断。请补充适用条件和例外。|The review could not confirm this decision from your original words. Specify when it applies and any exceptions.
原文暂不可核对|Original temporarily unavailable
未能核实原因|Reason unavailable
待关联项目|Awaiting project link
在项目中保存相同工作目录后，PAtrick 只在本机核对归属。|Save the same working folder in a project. PAtrick checks the match on this device only.
若原授权已过期，请在「设置 → 学习」重新选择范围并授权。|If the original authorization has expired, select the scope again in Settings → Learning and renew authorization.
未能确认本人表达|Authorship unverified
请用自己的话重新说明决定。|Restate the decision in your own words.
受推荐影响|Influenced by a recommendation
还需你在没有推荐影响时做出的独立选择。|An independent choice without a recommendation is needed.
涉及隐私|Private information
仅在本机保留。可另行说明不含隐私的独立要求。|Kept on this device. You can state a separate requirement without private details.
上下文不完整|Incomplete context
还需完整的问题、选项和回答。|The full question, options and answer are needed.
选择或指向不明确|Unclear choice or reference
请说明选择了哪个选项，以及适用条件。|Identify the option you chose and when it applies.
缺少独立证据|Insufficient independent evidence
需在至少两项独立工作中做出一致选择，并有对应交付通过验收。|Matching choices in at least two independent tasks and a verified delivery tied to the choice are needed.
引用未核验|Unverified quote
需从有效来源核实本人原话及其上下文。|Your original words and context need verification against a valid source.
与已有内容冲突|Conflicts with existing guidance
请说明新决定是否替换旧要求，以及适用范围。|Clarify whether the new decision replaces the old one and where it applies.
未写入新内容|No new content saved
如有变化，请在工作对话中说明新的要求。|If anything changed, state the new requirement in the task chat.
复核未采纳|Declined in review
请在工作对话中补充原话、适用条件和相关证据。|Add the original wording, conditions and relevant evidence in the task chat.
证据有限|Limited evidence
还需可比较的本人决定和对应的验收结果。|Comparable decisions you made and their verified outcomes are needed.
本人输入|Your inputs
用户输入|User inputs
作者未核实|Unverified author
隐私保留|Kept for privacy
隐私保留包括拒绝学习、不能安全遮盖和可能误拦的输入。普通要求若漏学，可在「分身」手动添加判断标准并核对适用范围。|This includes opt-outs, details that cannot be safely masked and possible false positives. For missed requests, add a decision criterion in Twin and check its scope.
仅本机保留|Local only
引用未核验的输入|Inputs with unverified quotes
提议|Proposals
仅作案例|Cases only
形成中|Emerging
本批曾生效|Activated in this batch
未变化|Unchanged
待核实|Pending review
已复核只统计本批处理完成且有复核回执的会话，未收录也计入。复用的会话不重复计数。|Reviewed counts completed chats with a review receipt in this batch, even if nothing was accepted. Reused chats are excluded.
本批曾生效按条目去重，包含仅供参考的条目，不能与会话数相加。仅供参考的条目不能代答。当前状态请在「分身」中查看。|Count each activated item once, including reference-only items. Keep this total separate from chat counts. Reference-only items cannot answer on your behalf. See Twin for current status.
一条输入可能产生多条提议。输入和提议分别计数。|One input can yield several proposals. Inputs and proposals are counted separately.
已收录|Accepted
条提议 · 未收录|proposals · Not accepted
条提议|proposals
点击「仅作案例」可在本机查看案例和引用未核验的输入。|Open “Cases only” to read cases and inputs with unverified quotes on this device.
案例原话|Original case excerpts
本人原话|Your original words
关闭案例|Close cases
正在本机核对原话…|Checking original wording on this device…
无法读取案例，请检查来源和授权后重新打开。|Cannot read cases. Check the source and permissions, then reopen.
暂无可查看的案例。|No cases available to view.
上一页|Previous page
下一页|Next page
未生效原因|Why items are not active
已定位|Indexed
个会话|chats
个待补|pending
学习中|Learning
截止|As of
· 已提取|· Extracted
已复核|Reviewed
· 无需复核|· No review needed
复核记录未核实|Review history unverified
复核记录不完整的会话|Chats with incomplete review records
，未计入「已复核」或「无需复核」。|. Excluded from “Reviewed” and “No review needed”.
跳过|Skipped
处理受阻，请检查来源和授权|Processing blocked. Check sources and permissions.
· 可重试时间|· Retry after
查看进程 ·|View progress ·
事件与写入明细|Event and write details
原始事件|Raw events
等待调度|Waiting
输入|Inputs
· 别名|· Aliases
· 唯一事件|· Unique events
· 未授权|· Unauthorized
· 损坏|· Damaged
· 仅本机保留|· Local only
· 仅作案例|· Cases only
已审阅|Reviewed
· 待处理|· Queued
· 待补|· Pending
新增|New
· 更新|· Updated
· 合并|· Merged
· 冲突|· Conflicts
· 无变化|· Unchanged
后台分析|Background analysis
/1 · 已用|/1 · Elapsed
秒 · 更新于|s · Updated
· 本批待补任务|· Tasks to retry in this batch
· 其中送达不明|· Delivery unknown
确认后将重新发送送达不明的请求，可能重复消耗额度。|Confirming will resend requests with unknown delivery and may use quota twice.
待补范围未核实，暂不能重发。|The retry scope is unverified. Resending is disabled.
待补范围已变，请重新核对。|The retry scope changed. Review it again.
重试本批待补的会话？|Retry pending chats in this batch?
将撤销本批许可并重新核对|Revoke this batch and recheck
条相关资料，保留原会话。已交出的内容可能已被处理。|related items. Original chats stay intact. Content already handed off may have been processed.
确认重试|Confirm retry
取消剩余|Cancel remaining
重试待补|Retry pending
查看或扩大范围|View or expand scope
清除扩展名单|Clear saved list
持续学习 ·|Ongoing learning ·
项工作|tasks
每项工作单独授权。停止后不再添加任务，已加入的批次可在下方取消或撤回。|Authorize each task separately. Stopping prevents new additions. You can cancel or revoke existing batches below.
· 至|· Until
停止新增|Stop adding
选择要学习的工作|Choose a task to learn from
工作|Task
检查处理端|Check processors
暂无可用的隔离分析模型|No model for isolated analysis is available
未来 24 小时内，|For the next 24 hours,
将收到此工作已有及新增的对话和交付片段。使用所选账号额度，结果保存在本机。|will receive excerpts of existing and new conversations and deliveries for this task. This uses the selected account’s quota. Results stay on this device.
允许分析这项工作|Allow analysis of this task
新增外部历史 ·|New external history ·
仅本机|Local only
未开启|Off
自|Since
· 已定位|· Indexed
个会话修订 · 新增|chat revisions · Added
条事件 · 跳过|events · Skipped
立即检查|Check now
暂停读取|Pause reading
继续读取|Resume reading
停止读取|Stop reading
每 5 分钟仅在本机定位新增内容，不发送给在线模型。无法核对账号或起点时会跳过。|Index new content locally every five minutes without sending it to online models. Skip sources whose account or starting point cannot be verified.
允许统计并预览起点|Allow counting and preview starting point
· 排除已有|· Excludes
个会话 ·|existing chats ·
从此起点开始 · 仅本机|Start here · Local only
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
  "LearningRange.jsx": [
    "date",
    "steps",
    "modelLabels",
    "rangeTitle",
    "countLabel",
    "labels",
    "blockers",
    "timeoutLabels",
    "estimate",
    "caseReasons",
    "inputLabels",
    "proposalLabels",
  ],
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
    n.type === "ExportDefaultDeclaration" ||
    (n.type === "ExportNamedDeclaration" &&
      n.declaration?.type === "FunctionDeclaration")
      ? n.declaration
      : n,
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
          ["setError", "report"].includes(n.callee.name) ||
          (name === "LearningRange.jsx" &&
            ["say", "warn"].includes(n.callee.name)))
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
        { filter: /[\\/](ui|Twin|Feishu|Learning|LearningRange)\.jsx$/ },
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
