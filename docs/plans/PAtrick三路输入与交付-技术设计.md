# 三路输入与交付的实现与恢复

2026-12-16 · [产品设计](../requirements/PAtrick三路输入与交付-产品设计.md)

## 拆分依据

保留 `SourceRegistry`、`createConsultationApi`、`NotificationPort` 和审批后 PR 交付四个已有边界。GitHub 的采集对象按版本进入工作，私聊及网页问题以只读咨询受理。咨询回答不会隐式变成代码交付指令。回执由原业务对象持有，飞书另外记一条发送状态。

```mermaid
flowchart LR
  Repo[指定仓库与路径] --> Registry[来源检测与去重] --> Save[验证并登记新来源] --> Collect[后台采集]
  Collect -->|所有者确认建议| Work[工作与本人决策]
  Work -->|已授权| PR[当前仓库 PR]
  Work --> Notify[飞书决策与通知卡]
  DM[飞书本人私聊] --> Ask[咨询与本机调度]
  Web[网页聊天框] --> Ask
  Ask -->|浏览器调用者| Receipt[同域咨询回执]
  Ask -->|飞书调用者| Delivery[校验原绑定并发送回复卡]
```

## 仓库发现和写入

1. `POST /api/v1/sources/credentials` 把令牌交给本机凭据库，页面立即清空令牌。`POST /api/v1/setup/github-repositories` 只接收 `owner`、`page` 及短期 `credential_ref`，拒绝 `conn_*` 与环境引用。只在 local 挂载，校验 Origin、本人会话、账户、域权限，返回 `no-store`。
2. `githubRepositoryPage` 固定请求 `https://api.github.com/user/repos`，每页 100，按完整名称升序，拒绝跳转，超时十秒。只使用自己计算的下一页，不接收任意分页网址。正好 100 条时可能多读一个空页。按 `owner.login` 忽略大小写过滤，以仓库数字 ID 去重。输出仅有 `id`、`repo`、`branch`、`writable` 及 `next`。
3. `GithubDeliverySettings` 选择后填入数字 ID 与默认分支。手工编辑即清除所选 ID，换仓不继承原有的规则集、应用和持久凭据。复用 `configure_github_delivery` 预检和提交时的身份验证，`delivery_targets` 仍以账户、域和提供商唯一。仓库列表属于发现结果，实际写入需另过审批和版本校验。
4. 采集表单默认选择 GitHub，可在同一列表切换到本地目录。新增来源一次提交，保留来源按频率采集，确认建议后才创建工作。组织未批准的凭据无法枚举隐藏仓库。

## 飞书消息生命周期

`ws-receiver` 保留配对、测试和决策按钮处理。仅 `ready + active` 且与应用、租户、已验证的本人和单聊匹配的文本进入 `createFeishuChat`。`feishu` 仅被授予 `consultations.write`，启动时不覆盖已有撤权记录。对连接 ID 和消息 ID 做 SHA-256，作为调用方的幂等键。在同一事务创建咨询和 `0035_feishu_chat.sql` 的 `feishu_chat_replies` 记录，表中不复制消息正文。

| 条件 | 状态推进 | 恢复行为 |
| --- | --- | --- |
| 等待模型完成或取消 | `waiting` | 重启继续扫描终态咨询，回复泵每轮处理一条 |
| 绑定摘要、权限版本或身份变化 | `waiting → stale` | 不改投其他会话 |
| 原子认领成功 | `waiting → unknown` | 发出前重验绑定、恢复门禁与取消信号，并发认领者退出 |
| 平台返回明确结果 | `unknown → sent / rejected` | 保存发送证据，拒绝结果不自动重发 |
| 超时、进程崩溃或回执身份不一致 | `unknown` | 保留现场，按请求 ID 和平台记录核查，禁止盲目补发 |

出站复用 `interactive` 卡片，回答作为 `plain_text` 发送。数据库迁移只追加表及索引。回退应用前备份数据库和凭据目录，停止接收和发送，保留未知状态用于核对，不改历史迁移或手工清空回执。

## Web 与验证

首页 `ChatPage` 通过现有 `CommandSession` 补齐浏览器身份、请求 ID 和摘要。只展示同请求且无父工作的咨询，按 1.2 秒刷新，完成即停止成功请求的轮询。可取消待处理任务。上下文只存在当前页面的最近 30 轮显示记录中，下一次最多取 3 轮，每轮问题、回答各截取 1,500、2,500 个 UTF-16 单元，置于用户消息，系统指令保持独立。离开页面后不自动恢复已结束会话。业务页原有咨询弹窗与关联工作能力保留。

运行 `npm run test:t00`、`npm run test:settings:e2e`，并以 Vitest 执行 `T02`、`setup-onboarding`、`feishu-live-channel`、`consultation-live`、`collection-github`。本机模拟模型、飞书与 GitHub，检查重复消息、并发发送、跨域拒绝、凭据藏匿、仓库过滤、换行和新会话。测试不向真实仓库或租户发送消息。
