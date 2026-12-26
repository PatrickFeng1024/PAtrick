# PAtrick 3.0 桌面预览版验收记录

2026-12-26 · macOS 27.3.1 (26C91) · Apple Silicon arm64

**结论为继续在分支试用，暂缓合并和发布。** 两种主办顺序均已在解压后的 Mac 应用中交付并恢复。飞书实租户、真实盲评、完整故障和性能矩阵仍缺少证据。自动代答保持关闭。

[产品设计](../../docs/requirements/PAtrick产品设计-V3.0.md) · [技术设计第 8、9 节](../../docs/plans/PAtrick技术设计-V3.0.md) · [TJ 高保真原型](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=38-4749)

## 交付内容

| 任务 | 本轮可复核结果 | 范围与缺口 |
|---|---|---|
| T01、T02 | 独立 Electron 窗口、预加载接口、单写 SQLite 事件与内容校验、文件工作区、异常退出恢复。旧版本正文损坏也转只读 | 已测离线启动、关窗恢复、重载、写线程中断、重启和同版覆盖。跨版本升级、旧版迁移与实际断电恢复待验 |
| T03、T04 | 项目与无项目草稿、多目录、首条预览、背景移除、分配说明、额度选择和计划确认。33 项导航与目录测试通过 | 同名目录替换、跨草稿借用授权均已回归。更改范围后需要重新确认 |
| T05a、T05b | 使用本人许可的当前 Codex 0.180.0、Antigravity 1.6.4。实包先后跑通两种主办顺序，各完成两步、验收归档并重启确认。运行时另测两端追问后的原文续答和双目录同名文件定向写入 | 仅使用临时样例。Antigravity 文件操作限受控文本补丁。设置可检查版本，更新交给官方渠道。全量协议版本、模型切换和真实耗尽窗口仍待验 |
| T06、T07 | 原文、两项利弊、稍后决定、直接答复、迟到答复拒绝、隔离副本、两轮返工和单独授权写回。在途结果不明时可核对后重新拟稿 | 触发真实额度不足、断网接手、独立审阅及各类外部副作用的恢复未逐项验完。手动核验交付，系统不会假定外部动作成功 |
| T08、T09 | 首次授权入口、后台学习、记忆和带案例的判断标准、Markdown 编辑、作用范围、版本、冲突和建议。导入、撤回、重新导入和原稿保护用合成资料验证 | Codex 提供现有及归档读取路径。当前 Antigravity 端只确认目录，正文及归档需用户导出。没有读取本人真实历史作为测试样本。缺少生产盲评入组和代答闭环 |
| T10 | 移动聊天配置中的飞书、配对、回调去重、建议与决定卡、撤销。离线 SDK 测试在发起 HTTPS 请求时拦截，验证了连接地址、失败提示、取消配对和秘密字段不回显 | 测试使用模拟钥匙串与虚构凭据。未验证真实 Keychain 提示、租户配对、单聊收发、桌面与移动端抢答、掉线重连和卡片终态 |
| T11 | Mac arm64 实包、校验、LaunchServices 启动、数据规模抽测与第三方回归 | 尚无 Developer ID 分发签名或公证结果。Windows、Linux 未做真机验收 |

## 实包与测试证据

本轮用 Electron 45.8.2、React、esbuild 和 `@electron/packager` 构建。技术稿列出的 electron-vite 和 electron-builder 尚未采用。环境使用 Node.js 26 和 Playwright 1.64.1。受测应用代码对应 `5920ed27`，之后补充测试和记录。

| 本地制品 | SHA-256 |
|---|---|
| `PAtrick-3.0.0-mac-arm64.zip` | `5c502310589272bb68038a5c3c1ad9be1a07c09a72740d84b594f03db74ae5a7` |
| `Contents/Resources/app.asar` | `9a01a52abd92b422c64c3fc6be5b5307ff51334c90c0a6ca851cb3e109bcb90f` |

用 `ditto` 解压，`codesign --verify --deep --strict` 和压缩包校验通过。本地临时签名只证明受测包完整。通过 macOS LaunchServices 启动独立临时资料目录，检测到窗口与事件库并退出。同一包再次覆盖后，临时草稿和数据库校验通过。未验证从互联网下载后首次打开时的 Gatekeeper 体验。

- V3 的 `node --test test/*.test.mjs` 共 160 项通过。根目录 wiki 校验、ESLint、类型检查和每次提交时选取的 26 项回归通过。
- 旧版仓库单元 477、集成 691、契约 71、恢复 330、T00 两项通过。恢复另有 1 项跳过。一次完整 admission 运行得到 687 通过、5 失败、109 跳过。处理 T23、T25 的驱动验证、批准记录和快照时序后，两组复测得到 58 通过和 2 通过。尚无修复后整套 admission 单次全绿记录。
- 当前账号只用于授权的 CLI 调用与第三方测试。目录选择、近似输入、身份、飞书回调和会话导入夹具均与真实资料分开。实包结果与适配器运行时、模拟协议测试分别记录。

## 第三方复测

Antigravity CLI 使用 `gemini-4-carbon-low`。第一轮在十分钟时限内生成补充场景，未完成报告。调试时修正了测试选择器、模拟目录名、等待异步提交的方式和沙盒依赖。生产端修复了切换标签后的保存、空草稿、语言切换、工作范围、两轮修订后的结束入口、在途暂停恢复、历史正文校验和飞书 SDK 加载失败。

两次后续独立调用均执行了 `smoke`、`flows`、`learning`、`move`、`independent`、`feishu` 六套离线脚本及补充测试。各有 15 个补充场景通过、0 个意外失败、1 个保留问题。两次测试的是同一 ASAR，使用同一组脚本。独立场景的回归版本见 [desktop-scenarios.mjs](test/desktop-scenarios.mjs)。

- **ISS-06 仍在。** 已看到建议的决定不能当作盲评标签。当前实包未打通真实独立样本的安全入组与自动代答。单元测试中注入的独立样本不作发布依据。需要在无建议曝光、无同源污染的条件下验证至少 5 个独立选择、至少 3 次覆盖、无错误代答或越权、对照旧版、本人采纳和停用。
- **首条背景有 2 KiB 上限。** 将设置调到 8192 字节也不能突破单次上限。已在设置注明。必要条件超限会暂停，后续可收紧可选数值范围以免误解。

## 性能抽测

一次临时资料库写入 10 万条工作事件、1 万条短记忆、500 条候选标准。每次启动渲染最近 50 个已验标题，校验全部历史内容前拒绝写入。以下是同一资料库连续两次启动，未清空操作系统文件缓存。

| 实包测量 | 第一次 | 第二次 |
|---|---:|---:|
| 最近工作标题可读 | 1.445 秒 | 1.340 秒 |
| 完整可操作 | 9.796 秒 | 5.660 秒 |
| 输入并观察到已保存的草稿 | 75 毫秒 | 44 毫秒 |
| 各进程内存高点之和 | 594656 KiB | 573488 KiB |

数据集约 546 MiB。只读标题在两次测试中均达到了 2 秒内可读的目标。完整校验仍明显影响开始操作的时间。另在同一份数据上用运行时直接检索 20 次，首次 1210 毫秒，其余 9 至 12 毫秒，20 次合计的 P95 为 12 毫秒。检索时间不含模型调用和界面展示。

该结果不覆盖冷暖各 30 次、空闲与导入并发、三种写入频率、逐次模型调用与取消、前台阻塞、飞书重试及峰值内存的全量验收。进程历史内存高点之和也不能代表应用的瞬时峰值。

## 复现

以下命令在 Mac 上的 `desktop/v3` 运行。脚本创建独立资料目录。离线飞书测试使用虚构凭据，拦截网络请求。运行规模测试须另留临时空间。

```sh
npm ci
npm test
npm run pack:mac
(cd dist/mac && shasum -a 256 -c *.sha256)
installed="$(mktemp -d)"
ditto -x -k "dist/mac/PAtrick-3.0.0-mac-arm64.zip" "$installed"
codesign --verify --deep --strict "$installed/PAtrick.app"
export APP_BIN="$installed/PAtrick.app/Contents/MacOS/PAtrick"
for name in smoke flows learning move independent feishu scenarios scale
do
  node "test/desktop-$name.mjs" || exit 1
done
```

以下单独调用已登录的 CLI 并消耗额度。仅在授权后执行。

```sh
export PATRICK_LIVE=1
node test/desktop-live.mjs
REVERSE=1 node test/desktop-live.mjs
for agent in Codex Antigravity
do
  node test/live-files.mjs "$agent"
  node test/live-reply.mjs "$agent"
done
```
