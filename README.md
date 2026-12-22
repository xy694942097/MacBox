# MacBox

MacBox 是一个原生 macOS（SwiftUI + AppKit `AVPlayerView` / AVFoundation）的 TVBox 风格影视播放器原型。它可以消费 TVBox `sites` 配置、通过 HTTP 苹果 CMS JSON 接口浏览/搜索/查看详情与选集并实际播放 MP4/M3U8；对无法在当前原型执行的 `csp_` 爬虫、JAR/DEX、Python、XML、`drpy2` JS 规则站明确标注“不支持”和原因，不会伪装加载或播放。

> 当前 SwiftUI/AVFoundation 原型作为真实源与安装验收版本；跨平台路线见 `docs/architecture/cross-platform-release.md`（保留架构研究结论）。
>
> Item 76 新增 Electron + React + TypeScript 桌面版，位于 [`desktop/`](desktop/README.md)：共享 TypeScript Core 已迁移 TVBox/多仓/CMS type=1 解析与浏览、搜索、详情、选集，并接入 Wogg 公开 HTML 搜索/详情/选集及夸克、阿里云盘、UC 公开分享目录与预览解析；第三阶段补齐远程/本地配置持久化与失败恢复、多仓分组/筛选/隐藏恢复/排序、默认选择与 0 兼容警告、播放控制、浅色/深色/跟随系统与主题色。仍使用 HTML5 + hls.js 播放 MP4/M3U8，libmpv 尚未接入。Wogg 当前可能受 Cloudflare 403 限制、夸克本机受 hosts 限制（均不绕过），云盘仅解析官方公开预览，不登录、不转存、不删除。SwiftUI 源码保持原样作为协议与交互参考。

## 功能

- **真实源自动加载**：首次启动自动加载 `MacBox/DefaultSources.json`（淘片采集、虎牙采集、360采集，均为 2026-12-21 联机实测的 HTTP CMS JSON 站点）；也支持 `MACBOX_AUTO_CONFIG_URLS`（远程配置）与 `MACBOX_AUTO_CONFIG_PATH`（本地配置），无需先手工导入。
- **配置管理**：支持添加/删除/启用停用/刷新远程 TVBox 配置与本地 JSON 导入；状态持久化到 `~/Library/Application Support/MacBox/state.json`（可用 `MACBOX_STATE_DIR` 覆盖）。启动优先读取已保存配置与选中站点，刷新失败不会清空缓存配置。
- **TVBox 配置兼容解析**：解析 `sites` / `parses`，保守分类站点兼容性；兼容 FongMi 风格的图片 + 8 位字符 `**` + base64 JSONC 配置包裹和 `//`、`/* */` 注释（用于饭太硬、`top98.json` 等真实配置），并按 Unicode scalar 处理 CRLF 与 emoji 变体选择符。
- **浏览 / 搜索 / 详情**：真实 CMS 分类、分页列表、异步海报（`AsyncImage`，不阻塞主线程）、输入防抖搜索（约 550ms，回车/搜索按钮可立即触发）、详情解析 `vod_play_from` / `vod_play_url` 多线路多选集；iframe/HTML 线路会明确标记为不支持。
- **播放**：AppKit `AVPlayerView` 呈现真实视频；支持 MP4/M3U8，显示加载/缓冲/暂停/播放结束/失败状态与具体原因；失败可重试，切回可用线路可恢复。
- **播放体验**：
  - 倍速：0.5x / 0.75x / 1.0x / 1.25x / 1.5x / 2.0x；
  - 快退/快进 10 秒、上一集/下一集、播放/暂停、重播；
  - 音量滑块与快捷键、全屏切换；
  - 快捷键：`空格` 播放/暂停，`←/→` 快退/快进 10 秒，`↑/↓` 音量 ±10%，`F` 全屏/退出全屏，`[` / `]` 上一集/下一集，`Esc` 退出全屏或返回详情；
  - 播放侧栏展示影片/线路/选集/格式/地址并支持线路和选集切换。
- **真实源兼容性展示**：侧栏和配置管理显示“协议兼容 / 不支持”统计，点击不支持站点展示具体原因码（`csp_ 爬虫`、`JAR/DEX`、`Python 爬虫`、`XML 接口`、`type=3` 等），不发网络请求。

## 项目结构

```
MacBox/                         macOS 应用（SwiftUI）
  App/AppModel.swift            状态、真实源引导、防抖搜索、浏览/详情/播放状态
  App/PlayerModel.swift         AVPlayer 封装：进度、倍速、seek、音量、错误
  Views/                        Root/Browse/Detail/Player/ConfigManager/Sidebar 等
  DefaultSources.json           自动加载的真实 CMS 源配置
MacBoxUITests/                  XCUITest：核心真实源主流程与饭太硬阻塞验证
Packages/MacBoxCore/            可复用核心包（解析、CMS、媒体分类、配置持久化）
  Sources/MacBoxCore/
  Tests/MacBoxCoreTests/        49 个单元测试
scripts/                        构建工程、UI 测试运行、证据导出、真实源矩阵探测
MockServer/                     仅协议/失败测试用的本地 mock（不参与真实源 UI 验收）
TestEvidence/                   UI 测试证据、真实源兼容矩阵、安装验证记录
docs/                           架构与调研文档（保留其他 worker 研究文件）
```

## 构建与测试

环境：macOS 14+（本机 macOS 27 arm64）、Xcode 27 / Swift 6.4 工具链。

```bash
# 1) 核心单元测试（49 个）
cd Packages/MacBoxCore && swift test

# 2) 构建 Debug 应用
xcodebuild -project MacBox.xcodeproj -scheme MacBox -configuration Debug \
  -destination 'platform=macOS' -derivedDataPath build/DerivedData build

# 3) 真实源 UI 测试（不启动 mock；从预置真实源自动加载状态开始）
./scripts/run_ui_tests.sh
# 只跑核心主流程：
./scripts/run_ui_tests.sh -only-testing:MacBoxUITests/MainFlowUITests/testRealSourceCorePlaybackFlow
# 只跑饭太硬阻塞验证：
./scripts/run_ui_tests.sh -only-testing:MacBoxUITests/MainFlowUITests/testFantaiyingAutoLoadsAndShowsWanOuGegeBlocker

# 4) 联机真实源兼容矩阵（8 个配置 URL，输出 JSON/Markdown 到 TestEvidence）
/usr/bin/python3 scripts/real_source_matrix.py
```

### 环境变量 / 测试入口

- `MACBOX_STATE_DIR`：覆盖持久化状态目录（UI 测试用临时目录，避免污染本机用户数据）。
- `MACBOX_AUTO_CONFIG_URLS`：逗号/换行/空格分隔的远程真实配置 URL，首次启动自动抓取并解码。
- `MACBOX_AUTO_CONFIG_PATH`：首次启动自动读取的本地 TVBox JSON 配置路径。
- `MACBOX_DISABLE_AUTO_DEFAULTS=1`：禁用自动加载（仅保留给需要空状态/自定义导入的场景；当前 UI 验收不使用）。
- 普通安装版首次启动自动加载应用内 `DefaultSources.json`，不需要导入弹窗。

## 配置保存位置与重启行为

- 正常安装运行（未设置 `MACBOX_STATE_DIR`）：`~/Library/Application Support/MacBox/state.json`（同目录下写入配置原文、站点选择、启用状态等）。
- 应用启动时先读取已保存状态并恢复选中站点；若配置存在即使远程刷新失败也保留缓存内容与提示。
- 首次启动（无配置时）自动写入默认真实源配置并持久化；之后重启直接进入站点内容页，不再要求导入。

## 真实源兼容性（2026-12-21 联机结论）

完整矩阵与逐项原因见 `TestEvidence/real-sources-matrix.md` / `.json`（由 `scripts/real_source_matrix.py` 生成，使用与 App 相同的 `HTTPRequestFactory`、`URLSessionHTTPClient`、`TVBoxConfigParser`、`CMSClient` 路径）。

- 7 个公开候选配置 + `http://www.饭太硬.cc/tv` 均能通过项目 HTTP 客户端拉取（HTTP 200）；其中 `top98.json` 与饭太硬需要 JSONC/base64 图片包裹解码。
- 公开聚合配置绝大多数站点是 `type=3`：
  - `csp_*` 爬虫（依赖 TVBox spider 运行时/JAR/DEX，部分绑定云盘扩展）；
  - `drpy2` JS 规则（需要 JS 模块运行时 + cheerio/模板/网络桥接）；
  - 少量 Python spider / XML CMS。
- `official.json` 有 19 个 `type=1` CMS JSON 站点，`0821.json` 有 3 个 `type=1` 站点；其余候选 `type=1` 为 0。CMS 站点也可能自身限制搜索或媒体 403/404，应用显示具体错误并允许重试/切线路。
- **饭太硬 / 玩偶哥哥 4K**：饭太硬配置通过项目 UA 抓取为 JPEG + base64 JSONC，解码后 49 个站点全部 `type=3`；“玩偶”站点为 `csp_WoGGGuard` + `Cloud-drive` 扩展，需要 spider 运行时 + 云盘授权，当前无法搜索/详情/播放，界面明确显示“不支持：csp_ 爬虫”，未绕过登录或伪造播放。云盘官方扫码流程与阻塞分析见 `docs/research/cloud-drive-auth-and-type3.md`。
- UI 真实源主流程使用应用自带并实测可播放的 CMS 源（`DefaultSources.json`），在 XCUITest 中真实验证搜索、详情、线路、选集、HLS 播放、倍速、快进/快退、上下集、全屏、音量、快捷键、错误线路恢复。

## 许可与第三方说明

- 许可证：GPL-3.0（`LICENSE`）。
- 第三方参考/适配说明：`THIRD_PARTY_NOTICES.md`（FongMi/TV GPL-3.0 的配置解码、选集解析与布局参考；TVBoxOSC 只读参考；APK 仅静态布局参考，未执行/未复制闭源代码）。
- 不内置影视内容、云盘凭据或闭源爬虫运行时；默认配置只保存公开站点接口元数据。

## 当前未完成 / 已知限制

- 不执行 `type=3`（`csp_*`、JAR/DEX、`drpy2` JS 等）、Python spider、XML CMS 站点；这些站点在 UI 中明确标注原因。
- 仅支持直链 MP4/M3U8；iframe/HTML 播放页、FLV/MKV 等容器会显示明确不支持原因。
- 字幕、弹幕、跨平台 Flutter 迁移不在本原型范围；研究文档见 `docs/`。
- Electron 已支持夸克、阿里云盘官方消费者扫码登录，凭证仅由主进程经 `safeStorage` 加密保存；不包含任意网盘写入、批量删除或清空回收站能力。阿里原画受限及夸克完整播放可仅为当前选集建立临时副本，并通过主进程随机会话精确清理；协议与限制见 `docs/research/cloud-drive-auth-and-type3.md` 和 `desktop/README.md`。
- 未打包外部发布/公证，不做登录自启动；安装版与重启验证证据在 `TestEvidence/install/`（若已生成）。
