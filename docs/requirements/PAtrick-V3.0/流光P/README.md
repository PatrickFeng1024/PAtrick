# PAtrick · 流光 P

方案 A 定稿 · 2026-12-27　[产品设计](../../PAtrick产品设计-V3.0.md) · [技术设计 §7.1](../../../plans/PAtrick技术设计-V3.0.md) · [原始 PNG](PAtrick-A.png) · [母版](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=99-32030) · [侧栏交互组件](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=100-4158)

[在 Figma 播放](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=99%3A32029&node-id=101-4116&starting-point-node-id=101%3A4116&scaling=scale-down&content-scaling=fixed) · [直接试减少动态效果](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=99%3A32029&node-id=101-4571&starting-point-node-id=101%3A4571&scaling=scale-down&content-scaling=fixed) · [打开设计画板](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=101-4116) · [本地交互样例](交互动效.html)

[![选中静止状态的图标动效演示，底部为四档缩放对照](动效预览.png)](https://www.figma.com/proto/9LYIMyfiII47LICyqeXhRp/PAtrick?page-id=99%3A32029&node-id=101-4116&starting-point-node-id=101%3A4116&scaling=scale-down&content-scaling=fixed)

## 用一分钟体验

1. 打开原型，悬停左上角的 P，按住再移出。笔尖应熄灭。在图标内松开，光从笔尖出发，沿折面移到弧顶后淡出。原工作不受影响。
2. 点击“开始执行”。原尺寸与放大图同步播放一次。保持在该页，确认流光结束后仍显示“正在执行”。静止与执行场景可点大图或按 Enter 重播。
3. 点击“待你决定”，看右下角的琥珀菱形，再看[原对话中的决定](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=93-16266)与[工具授权](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=93-18350)。图标提醒你回来处理，具体内容与操作留在对话中。
4. 切到“验收通过”查看勾号，再点“暂停或异常”。图标立刻恢复原样。真实工作只按实际验收结果改变，示例选择器可以独立预览任一状态。
5. 打开“减少动态效果”，逐一切换五个场景。标记、焦点和文字仍可识别，光点不再移动。此开关仅供原型比较，应用跟随系统。

本地体验时把 `交互动效.html` 和 `PAtrick-A.png` 放在同一目录，直接打开 HTML。无需联网或运行 PAtrick。用 Tab 聚焦左上角图标，试 Enter 或空格。系统已开启减少动态效果时，本地样例直接进入静态模式。

| [接手工作](执行瞬间.png) | [待本人处理](待你决定.png) | [已验收](验收通过.png) |
|---|---|---|
| [![流光沿 P 经过右侧弧线](执行瞬间.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=101-5724) | [![琥珀色菱形和叹号](待你决定.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=101-4298) | [![绿色勾号](验收通过.png)](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=101-4389) |

## 交付给设计与工程

黄绿丝带、薄荷色折面、深色底板及外侧留白都在母版里。V3.1 仅在工作侧栏显示透明的丝带 P，字母内孔透出侧栏底色。安装包、系统及首启图标保留完整底板。右下角标记只在应用侧栏叠加，系统图标保持原图。学习仍由右上角的独立入口表示。

| 资源 | 交付约定 |
|---|---|
| 原图 | 1254 × 1254 透明 PNG。SHA-256 为 `864fdb944bc7675b701324049cb1e11646cf89b98844762fb39b47664de02f97` |
| 展开侧栏 | 图标交互区 49 × 49 px，左 8 px。macOS 顶部预留 38 px 给窗口按钮，其他平台 15 px。首次启动 50 × 50 px。16 / 32 / 48 / 64 px 用于缩放对照 |
| 指针反馈 | 悬停或聚焦 140 ms，按下 80 ms，移出取消 120 ms，均缓出。点击仅重播一次。键盘激活与点击等价 |
| 单次流光 | 480 ms，沿笔尖、折点、侧弧、弧顶移动再熄灭。放大样例在 0 / 80 / 190 / 300 / 390 / 480 ms 设关键位置，光斑明暗变化，母版始终不动 |
| 等待本人 | 13 px 琥珀菱形 `#FFCA83` 和深色叹号，160 ms 淡入，不闪烁。核实当前请求已解决后即移除 |
| 通过验收 | 13 px 绿色圆形 `#D6FC80` 与深色勾号，240 ms 淡入。只在当前交付对话内显示，不延迟归档 |
| 减少动态效果 | 直接呈现静态标记，禁用装饰性重播，保留工作行和对话中的文字。使用 Figma 的静态入口可直接走查 |

## 验收序列

| 触发 | 期望 |
|---|---|
| 当前工作开始 → 连续输出 → 工具进度 → 本轮结束 | 总共只自动播放一次。整项尚未验收，不能出现勾号 |
| 工作 A 开始 → 切至 B → A 发来问题或进入验收 | B 看不到 A 的标记。A 的工作行继续提示。重新查看 A 时显示静态终态 |
| 同一问题在飞书已答 → 本机旧卡迟到 | 旧标记不复活。新的未处理请求保留自己的标记，授权范围不变 |
| 无操作 → 后台学习 → 工作等待决定 | 学习只驱动右上角。左侧出现待本人处理标记，两者互不替换 |
| 快速多次激活 → 失焦、隐藏、切换工作或启用减少动态效果 | 不叠加动画，无持续定时器，无消息、授权和业务操作。回到前台不补播 |
| 已验收 → 重新打开工作 → 结果未知 | 旧勾号立即清除，未知状态只在原工作中说明 |
| 安装、首次授权、进入对话和升级 | 核对安装介质、Finder、Dock 与应用内图形来自同一原图。检查普通屏、高分屏和不同桌面背景下的边缘与透明区域 |

原型以合成状态演示。Figma 的页面转场及可交互组件用于核对路径，本地样例补充键盘、快速中断与系统动效偏好。实包、真实回执和跨端竞态须在工程接入后验收。
