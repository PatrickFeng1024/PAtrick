# 分身如何学习

[产品设计](../../PAtrick产品设计-V3.0.md) · [可编辑画板](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=87-4159) · [从头演示](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=86%3A4110&node-id=87-4159&starting-point-node-id=87%3A4159&scaling=scale-down&content-scaling=fixed) · [来源及撤回](../自动学习/README.md) · [技术规格](../../../plans/PAtrick技术设计-V3.0.md#36从对话中提取)

**方案三 · 2026-12-27**　下次再遇到同一取舍，分身能依据本人的判断处理，也知道什么情况下需要停下来。用户照常工作，不需要整理历史、填写规则或审批条目。画面使用合成记录，未接入真实账号。

## 同一句“选 B”，到底学到了什么

| [还原选择](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=87-5252) | [交换选项](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=86%3A4110&node-id=88-6140&starting-point-node-id=88%3A6140&scaling=scale-down&content-scaling=fixed) |
|---|---|
| ![本次 B 是单索引](choice.png) | ![另一次 B 是双索引](swap.png) |

PAtrick 先还原当时确实能选的方案，再辨认本人的决定。如果只有一个可用选项，记录约束。没有理由就写“理由未知”。不把一次建议、默认选项或验收成功推成通用偏好。只读到“还是按上次的来”且无法确定所指时，说明缺少什么，继续处理其他工作。

## 用户看到的八步

| 步骤 | PAtrick 做什么 | 可见结果 |
|---|---|---|
| 1 授权 | 只在同意后建立现有、归档的可读目录。分别核实是否可读本人消息、对应问题、选项与结果 | [来源与范围](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=88-7563)，可随时暂停和撤回 |
| 2 规划 | 按项目和工作主题确定优先问题，先看本人明确要求、反驳、改稿和返工。未优先的历史仍按批次处理 | [主题和进度](all.png)，不把基础读取进度当作学习成果 |
| 3 阅读 | 一次工作可跨会话，一个会话可包含多次选择。按真实关联找出问题版本、选项、作者、时间和证据 | [一次完整决定](choice.png) |
| 4 找信号 | 比较建议和本人的修改，区分纠错、个人偏好、一次要求、项目约束 | [明确的偏好](preference.png)直接核对 |
| 5 调查 | 寻找同一问题下其他方案被选中或失败的经历。只查已授权本地材料。没有更多依据就停 | [反例](compare.png)或[依据不足](gap.png) |
| 6 归纳 | 记忆回答“应当了解什么”，判断标准回答“什么条件下怎样选”。案例附在标准下 | 自动填写主题、作用域、期限、证据与原因 |
| 7 核对 | 同义合并、本人更正留版、临时例外有期限。冲突只停重叠部分。项目内证据不自动变全局 | [版本对照](rule.png)及[原文](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=88-7214) |
| 8 使用与反馈 | 只取当前有效且相关的条目。本人纠正和交付结果分开记账，下一次先检查例外 | [再次验收](use.png)，可看所用版本、可更正或忘记 |

## 什么时候学习

首次按授权范围逐步建立初始分身。日常在完整发言、决定、纠正和受信回执出现时增量处理。空闲时才做复杂比对。打字、停止和真实工作优先。进入工作后，PAtrick 不会为了学习而要求用户额外表态。遇到必须取舍且标准不足的实际工作，沿用对话里的两项决策卡。

默认仅本机。复杂语义归纳需要额外的处理许可，说明处理方及可用片段。没有许可时按本机能力核实明确陈述，未能归纳的单列。授权一端不能自动转给另一端。学习来源、项目范围和执行权限互相独立。

## 复核与验收

1. 交换 A、B 内容，给出完全相同的本人回答。两个真实选择必须不同。删去选项或让选择对应旧版问题，不能凭字母建立偏好。
2. 两次选择同一方案，但一次因另一方案不可用。归纳必须区分约束和主动选择。重复提醒、归档和代答不能产生额外独立选择。
3. 全局周报偏好与一次海外报告的英文要求共存，后者不改写长期偏好。限时例外到期按原约定处理。
4. 本人明确标准可以立即生效。反例只改变受影响条件。旧工作仍指向旧版。撤回唯一来源后，检索和待发引用同时失效。
5. 点击任务可回到工作。无正文权限不查正文，无在线许可不调在线模型，独立作答与留出样本不进入归纳。再启动只补缺口。
6. 以同类工作中重复交代、代答后被纠正、相同错误复发、过期误用、本人接管和推理开销评估变化。分母为相关决策机会，另报放弃代答和缺少结果的次数。不能用新条目数衡量质量。

原型中的列表到达 83 个会话已核对、1 个缺口。进入任务查看原选择和例外，再看 v2 与复测。直接从 [v2](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=86%3A4110&node-id=88-5423&starting-point-node-id=88%3A5423&scaling=scale-down&content-scaling=fixed) 或 [材料缺失](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=86%3A4110&node-id=88-6499&starting-point-node-id=88%3A6499&scaling=scale-down&content-scaling=fixed) 进入也可。文件编辑和预览沿用[分身编辑器](../自动学习/README.md)。
