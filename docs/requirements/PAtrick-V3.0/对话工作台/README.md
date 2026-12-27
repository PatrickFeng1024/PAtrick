# 对话工作台 · 按发送就开始

[产品设计](../../PAtrick产品设计-V3.0.md) · [技术设计与源码对照](../../../plans/PAtrick-V3.0/对话工作台.md) · [可编辑 Figma](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-4110) · [从新工作演示](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=92-7481&starting-point-node-id=92%3A7481&scaling=scale-down&content-scaling=fixed)

**2026-12-27，桌面目标稿。** 在项目旁点 ＋，输入“先跑 20 道离线检索题，比较两种方案。暂时不要改代码。”按 Enter。右侧出现同一句话，左侧开始收到回复。没有第二个发送按钮，没有系统要求的计划。用户可以继续输入、查看工具进度，随时停止这一轮。

![本人原文与运行进展](直发/stream.png)

左上角采用[流光 P](../流光P/README.md)。琥珀菱形提示当前工作需要你处理，工作行区分待答与等待授权。图标上不能提交答案或批准操作。仅有智能体回复不会亮起验收勾号。

## 原型怎么试

[01 新工作 · 自动选择并直发](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=92-7481&starting-point-node-id=92%3A7481&scaling=scale-down&content-scaling=fixed) · [02 Codex · 追问与停止](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=91-4110&starting-point-node-id=91%3A4110&scaling=scale-down&content-scaling=fixed) · [03 Antigravity · 续聊](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=92-8453&starting-point-node-id=92%3A8453&scaling=scale-down&content-scaling=fixed) · [04 忙时补充和排队](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=91-4757&starting-point-node-id=91%3A4757&scaling=scale-down&content-scaling=fixed) · [05 PAtrick 代答与决策](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=93-16266&starting-point-node-id=93%3A16266&scaling=scale-down&content-scaling=fixed) · [06 运行中工具授权](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=93-18350&starting-point-node-id=93%3A18350&scaling=scale-down&content-scaling=fixed) · [07 断线恢复](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=93-19327&starting-point-node-id=93%3A19327&scaling=scale-down&content-scaling=fixed) · [08 长文输入](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=92-11411&starting-point-node-id=92%3A11411&scaling=scale-down&content-scaling=fixed) · [09 阅读和原文](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=91-5443&starting-point-node-id=91%3A5443&scaling=scale-down&content-scaling=fixed)

在新对话里点底部文字区填入示例，按上箭头直接发出。运行时点空输入区再输入，点箭头放入队列，点方块停止。将指针移到完成的回答上查看复制、引用、分支和原文。选项卡可点 A、B 或点底部输入区自己答。权限和断线用独立入口重现，不是每次对话的必经步骤。

[10 窄窗口](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=95-20330&starting-point-node-id=95%3A20330&scaling=scale-down&content-scaling=fixed) · [11 文件和代码](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=95-18661&starting-point-node-id=95%3A18661&scaling=scale-down&content-scaling=fixed) · [12 命令菜单](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=95-19006&starting-point-node-id=95%3A19006&scaling=scale-down&content-scaling=fixed) · [13 材料不兼容](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=89%3A4110&node-id=95-19655&starting-point-node-id=95%3A19655&scaling=scale-down&content-scaling=fixed) · [设置与编排](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-18364)

同一 TJ 文件新增 60 个画面。正文、按钮和状态均为可编辑图层。13 个入口使用固定范例，切换动画模拟事件到达，控件选项和时间为示意。主要发送和中断路径支持 Enter 和 Esc。原型不连接真实账号、不调用模型、不写文件。旧稿 [01–06](01.png) 仅保留历史对照。

## 一次发送包括什么

| 谁触发 | 谁看到什么 | 谁能继续 |
|---|---|---|
| 本人按发送 | 首发、追问、补充和回答都只有本人输入的原文。材料另列，设置不进入正文 | 本次已选端收到一次。自动模式选好实际端后在会话中显示 |
| Agent 返回内容 | 正文、原生问题、工具进度和授权请求分开。普通文字、Markdown、代码、确实要展示的 JSON 都能读 | 正文可以直接结束本轮。不会因为缺一份计划表而失败 |
| PAtrick 发现既有标准适用 | 绿色署名答复，能查版本、问题和证据。若本轮明确说“暂时不要改代码”，不能自动下达修改指令 | 分身在同一问题下另发一次答复，原话不变。仅有记忆偏好不能代替判断 |
| 尚有真实取舍 | 右侧卡片保留上下文，两项都列出收益和代价。点选直接显示实际代发原话。也可以不选，直接打字 | 同一问题首个有效提交生效。本人发言不算分身预测命中，分身自答也不能证明本人偏好 |
| 工具申请具体操作 | 在输入区上方展示工具、目标、差异和原生可选项。只在请求抵达时出现 | 本次允许、拒绝或取消按原协议回复。关闭菜单、按 Esc 或选择决策项均不授权 |
| 断线或账号不可用 | 已发消息原位标记状态。未投递的内容可编辑，未知送达先查回执 | 不把在途原文再次投给另一端。已核实可安全接手才继续，并标出实际接手者 |

**分身何时用上所学。** 一条已生效的标准限定“样本只留本机”。用户问“比较两种检索方案”，原话就这样交给执行端。PAtrick 在本机限制未授权外发。若智能体问能否上传，分身另发“只在本机评测”。若它只是输出方案，分身按当前证据核对，有偏差再明确指出。后台学习读取经许可的用户选择和结果，避免把这句代答重新学成用户指令。

## 一个输入框

对齐 [Orca 1.4.323 原生聊天](https://github.com/stablyai/orca/tree/d0ea8932dcc60124d16507afa9c7b3b31a541d27/src/renderer/src/components/native-chat)。沿用 PAtrick 工作导航、学习入口和发言配色。默认正文与输入栏共用居中的 46 rem 栏，根字号 16 px 时宽 736 px。对话首尾内收 5 px。输入框 12 px 圆角，边框 1 px、内边距 6 px。滚动正文与编辑区独立，工具栏和主按钮贴底。

| 从左到右 | 交互 |
|---|---|
| 加号 | 选择文件、拖入或粘贴后显示可删除的材料。附件可见名称、格式、预览与失效原因。只有端点支持的独立类型才能随消息发送。纯文字粘贴保留缩进和换行 |
| 手掌与下箭头 | 只列此端可落实的权限模式。更改模式不会放大项目授权。计划、目标等模式仅在当前端提供且用户启用时显示可退出标签 |
| 模型、强度与下箭头 | 新工作默认自动。可固定 Codex 或 Antigravity，按端显示模型和推理能力。无可选模型不画空菜单。切换中保留草稿，已发轮次不受影响 |
| 用量环 | 仅使用原生报告。示例中的 28% 是本会话用量。悬停或聚焦看已用和总量。与订阅余量、材料字节分开，缺数据不画猜测的环 |
| 麦克风 | 按配置点按开始或按住听写。首次使用请求系统许可。结束识别只回填原草稿的选区，取消丢弃本次结果。切换工作不把迟到结果填到另一处 |
| 圆形主按钮 | 32 px 点击区、16 px 上箭头、14 px 实心方块。空白无材料禁发。一个焦点位置，按钮名跟随动作。连续双击不能先发送再误停 |

普通文本 14 px，行高随用户字号变化。输入从 48 px 起增长，在 8–20 行的范围内随对话高度调整，附件和窄矮窗口让出空间。超过上限出现纵向滚动条，尾部输入跟随最新行，在中段修改保持插入点。选中内容、输入法组词和手动回滚均不被新输出打断。

窄窗先缩文字为图标，再依次把用量、草稿提示、听写、取消编辑、模式、权限、附件移进更多菜单。当前聚焦项不搬走，最后才给主按钮独立一行。问答或权限卡贴合输入框顶部，卡面较长时内容自滚动，底部操作仍能触达。

## 发送与停止

| 当前状态 | 主动作和按键 | 下一步 |
|---|---|---|
| 空闲且有输入 | Enter 或箭头直接发送。Shift + Enter 换行，输入法确认不发送 | 受理后清除已发草稿，保留此后新输入。短暂的等待只显示进度 |
| 执行中且无新输入 | 方块或 Esc 停止本轮。Esc 优先收起菜单、候选或退出编辑 | 等待原生终态时禁重复中断。保留已有文本、作用结果和未发内容 |
| 执行中且有新输入 | 恢复箭头。默认排队。端点支持时 ⌘/Ctrl + Enter 立即补充，按住修饰键展示对应动作 | 在队列区查看、修改、保存、移动、删除或提前发。不可插话就保留队列，不模拟取消重发 |
| 收到明确的原生提问 | 按请求编号回填，不在问题后排队等它结束。单选接口只呈现真实可选项 | 用户与分身只提交一个有效答案。无法表示原文时保留草稿并说明 |
| 已停止或未送达 | 已停止可继续输入。队列需主动恢复。发送前失败允许重试 | 若不确定是否送达先对账，保留来源和时间。关闭、停止本轮与永久结束工作分别处理 |

输入 `@` 显示当前范围可用文件，输入 `/` 显示该端命令。方向键导航，Enter 先选中，Esc 先关闭。用户只是写出一段路径、代码或示例时不得据此执行命令。没有明确选择时保留文本。发送快捷键可改为 ⌘/Ctrl + Enter 或 Shift + Enter，替代动作同步更新。

## 把回包读成对话

- 左侧透明底自然排版，用户原文右对齐，气泡最大宽度 80%，深蓝 `#1B416D`。PAtrick 代答为 `#243326`，决策卡为 `#202D24`。序列化外壳、内部约束、账号和私有推理不进正文。
- 增量加入同一个段落。标题、列表、引用、表格、链接、行内代码、代码块和文件差异保留顺序。表格与长代码横向滚动。代码块显示语言、可单独复制。连续工具默认显示简短进度，展开看命令、差异及结果。用户可见正文不折叠。
- 鼠标悬停或键盘聚焦显示方向、时间、正文复制、引用、原文与当前端支持的分支或回退操作。触控可由菜单到达。复制去掉界面标签，查看原文保留 Markdown。历史原始报文和内部审阅材料不能复制成本人输入。
- 已在底部才跟随输出。向上阅读后显示回到底部入口，加载更早记录保持视觉锚点。草稿、引用、队列、进度和滚动位置各自绑定工作。动效限于真实状态切换，原型用 140 ms 淡入淡出。减少动态效果时取消过渡。

## 产品复核与验收边界

1. 新工作和第十条追问都只需一次发送。关闭学习、只开启一种 Agent 或处理长历史时，普通问答都能及时开始。
2. 贴入两端空格、中文换行、反引号、代码、JSON、斜杠与表情，核对实际请求和“查看原文”。逐字符相同，前后无分身附言。载荷验收见技术稿 C1–C7。
3. 在收到回答时继续输入，验证默认排队、立即补充、撤销未发消息、键盘停止和连续点击。确认没有丢稿和重复发送。
4. 要求解释一个函数和要求写文件分开测。前者无授权弹窗，后者在确有操作请求时处理。拒绝只阻止这项动作，不要把整个聊天标成失败。
5. 用同一历史分别复演本人、分身、飞书回答及工具批准。核对作者、时序、证据和学习排除项。真实安装包、键盘、粘贴、听写、协议及长对话性能仍需工程验收。

## 关键画面

| 输入与对话 | 相关状态 |
|---|---|
| [![原文首发](直发/draft.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-4110) | [![执行与停止](直发/stream.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-4426) |
| [![阅读答复](直发/done.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-5443) | [![悬停工具](直发/hover.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-5786) |
| [![长文输入](直发/long.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=92-11411) | [![选择模型](直发/models.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=92-8105) |
| [![Antigravity 回复](直发/agyResult.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=92-9085) | [![忙时排队](直发/queued.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-5091) |
| [![代答与选择](直发/choice.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=93-16266) | [![具体工具授权](直发/approve.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=93-18350) |
| [![项目内新对话](直发/empty.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=92-7481) | [![工具展开](直发/tools.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-6503) |
| [![读取原文](直发/source.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=91-6149) | [![重新连接](直发/unknown.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=93-19327) |
| [![文件候选](直发/atmenu.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-18661) | [![命令菜单](直发/commands.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-19006) |
| [![代码和用户要求的 JSON](直发/referenceEnd.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-19987) | [![材料限制与草稿](直发/refused.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-19655) |

[![设置中的分工偏好由本机使用](直发/orchestration.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-18364)

窄窗可在 Figma 切换[工具栏紧凑状态](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-20330)与[用量弹层](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=95-20388)，画板宽 368 px。
