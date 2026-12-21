# MacBox 跨平台架构与 Release 路线

> 状态：架构研究建议（未实施迁移）
> 核实日期：2026-12-21
> 范围：只读检查 `/Users/xianyi/orca/projects/MacBox` 当前代码与公开官方资料；本文只给出建议与可执行方案，不改动 App、Packages、Tests、Scripts、README。
> 说明：外链事实均标注核实日期；价格、runner 标签、平台版本会变化，执行前以链接页面当日内容为准。

---

## 0. 一页结论（TL;DR）

1. **主推荐：以 Flutter（Dart）作为唯一长期 UI 代码库，配共享 Dart Core + 可替换播放内核（首选 media_kit/libmpv），覆盖 macOS、Windows、iOS；不再同时维护 SwiftUI 和另一套 UI。**
   当前 SwiftUI/AVFoundation 原型很小（App 约 3,900 行、Core 约 2,100 行，尚无字幕、ASS、弹幕），适合继续用作「真实源 Mac 原型」和体验参考，但不适合作为 Windows/iOS 的长期底座：Windows 需要彻底重写，iOS 要重做交互且 AVFoundation 对 FLV/MKV/ASS 支持不足。把它冻结在「验证协议与交互」的岗位，核心体验（播放器、字幕、弹幕、皮肤）只在新代码库里做一次。

2. **Mac 上不能原生完成全部 Windows 构建。**
   - Dart/Flutter 业务代码、单元/Widget 测试、`flutter analyze`、MockServer：macOS 本地即可。
   - macOS / iOS 构建、签名、公证、TestFlight 上传：必须在 macOS + Xcode（本地 Mac 或 `macos-latest` runner）。
   - Windows 桌面构建（`flutter build windows` 需要 Windows + Visual Studio「使用 C++ 的桌面开发」）、MSIX 打包与签名、Windows 真机/GPU 验收：必须在 Windows runner/VM 上完成。
   - **推荐用 GitHub Actions 矩阵**：`windows-latest` 构建/打包 Windows，`macos-latest` 构建 macOS 与 iOS；本地 Mac 只负责开发、测试与 Apple 侧签名。runner 标签截至 2026-12-21：`windows-latest` = Windows Server 2025 x64，`macos-latest` = macOS 26 Arm64；发布流水线建议固定为 `windows-2025`、`macos-26` 等显式标签。

3. **Release 采用「三平台矩阵 + 不可变 GitHub Release + 同目录 SHA256SUMS.txt + 仓库内 release notes」。**
   macOS 首版 `.app` 装进 DMG，Windows 首版便携 ZIP（MSIX/安装器作为签名可用后的增强），iOS 只在有 Apple Developer Program 账号时走模拟器 + TestFlight/Ad Hoc，不承诺公开 App Store 上架。
   **没有证书时的真实限制**：macOS 未 Developer ID 签名/未公证会被 Gatekeeper 拦截，用户需右键「打开」；Windows 未签名或新证书签名仍会触发 SmartScreen「未知发布者」，需用户点「仍要运行」，且每个新文件从零积累信誉；MSIX 完全未签名无法安装；iOS 未签名 IPA 无法安装到普通设备。

4. **播放核心先定接口，再接引擎。**
   用 `PlaybackEngine` 抽象隔离 media_kit/libmpv 与平台原生实现，应用层管理 `PlaylistController`（上一集/下一集/换源/续播）、字幕（内嵌/外挂/SRT/ASS/编码/偏移/样式）、弹幕（独立时间轴 + 覆盖层渲染）和皮肤/主题。解码、渲染、字幕排版、弹幕绘制尽量用成熟库（libmpv/libass、QuickJS 等），只自研 TVBox/CMS 协议适配、源兼容、交互与视觉这些差异化部分。

5. **FongMi/TV 是 GPL-3.0 的 Android/Java 代码，不能直接搬进闭源跨平台 App。**
   可以复用其公开协议认知、功能清单、数据格式和测试思路，但代码必须独立实现（clean-room）；除非整个 MacBox 以 GPL-3.0 开源且放弃 App Store 分发，否则不要复制其源码/资源/JAR。media_kit 为 MIT，但内置 libmpv/mpv 默认 GPLv2+（可用 `-Dgpl=false` 构建出 LGPLv2.1+），分发前必须核对实际二进制许可证并附带声明。

6. **分阶段路线**：Phase 0 冻结原型、补验收与设计契约 → Phase 1 Flutter 骨架 + 核心逻辑移植 + CI 冒烟 → Phase 2 播放体验（倍速/跳转/选集/字幕/ASS/弹幕/皮肤）→ Phase 3 跨平台 Beta（macOS DMG + Windows ZIP + iOS TestFlight）→ Phase 4 CI Release（矩阵、校验、公证/签名、回滚演练）。

---

## 1. 当前代码盘点（只读核实）

| 项目 | 已核实事实 | 对架构的含义 |
|---|---|---|
| UI | SwiftUI，`MACOSX_DEPLOYMENT_TARGET = 14.0`；`RootView` 固定 `minWidth: 1100, minHeight: 720`；App 代码 14 个 Swift 文件约 3,900 行 | 桌面三栏布局；不是 iOS 自适应布局，迁移 iOS 需重新设计导航与触控/遥控交互 |
| 播放 | `PlayerModel` 直接用 `AVPlayer`；`PlayerView` 通过 `NSViewRepresentable` 嵌入 `AVKit.AVPlayerView`，并直接调用 `NSApp` 判断/切换全屏；`PlayerModel` 已有 0.5–2.0 倍速、±秒跳转、音量、进度、重试、超时 | 播放状态机与 UI 有一定参考价值，但播放器表面与窗口管理是 AppKit 绑定，无法直接用于 iOS/Windows |
| 支持格式 | `MediaFormat.isPlayable` 仅 `.mp4`、`.m3u8`、`.httpOther`；`flv/avi/mkv/rmvb/rm/wmv/mpg/mpeg/ts/m2ts/webm/3gp/vob` 明确标为不支持 | AVFoundation 路线对 TVBox 常见格式覆盖不足；仅换平台原生播放器解决不了，需要 libmpv/FFmpeg 级解码 |
| 剧集/线路 | 详情页有线路和剧集网格；播放页有剧集侧栏与 `switchPlayback`；`PlaybackContext` 记录 detail/source/episode | 「上一集/下一集」需在应用层抽成播放队列，而不是塞进播放内核 |
| 字幕/弹幕 | 代码中未发现字幕、ASS、弹幕实现 | 这些功能从零开始，正好按统一接口一次做对 |
| Core | `Packages/MacBoxCore` 仅 `import Foundation`，声明 `.macOS(.v14)` / `.iOS(.v17)`，约 2,100 行（含测试），含 TVBox 配置解析、CMS 请求/解析、JSONValue、配置存储；有单测 | 这是最值得保留并移植为 Dart/Rust 共享核心的资产；测试向量应原样迁移 |
| 工程 | 无 git commit；`CODE_SIGN_IDENTITY = "-"`（ad-hoc），`DEVELOPMENT_TEAM = ""`，Bundle ID `dev.macbox.prototype`，版本 `0.1.0 (1)`；`Info.plist` 设置 `NSAllowsArbitraryLoads = true` | 还未进入签名/发布配置阶段；iOS 上 ATS 全放开需要审核理由，建议尽早改为按域名/配置控制 |
| 构建脚本 | `scripts/gen_xcodeproj.py` 生成 Xcode 工程；`scripts/run_ui_tests.sh` 跑真实源 XCUITest | 现有验证证据可保留为原型验收；目标工程需要自己的 CI 测试与截图基线 |

**结论**：当前原型处于「验证 TVBox 配置与 CMS 真实源能在 Mac 上浏览、搜索、选集、基础播放」阶段，体量小、未绑定复杂业务；现在决定长期技术栈的沉没成本最低。

---

## 2. 技术路线评估与主推荐

### 2.1 继续在 SwiftUI / AVFoundation 上扩展的成本

| 目标平台 | 现实成本 | 说明 |
|---|---|---|
| macOS | **低–中**：现有代码可继续演进 | 但 AVFoundation 对 FLV/MKV/RMVB/ASS 覆盖有限，最终仍需桥接 libmpv/FFmpeg（Swift ↔ C/Objective-C），仍要自己处理字幕渲染与弹幕层 |
| iOS | **中–高**：同语言但不同 UI/交互 | SwiftUI 桌面布局、键盘快捷键、多栏、窗口全屏 API 都需要重做；`AVPlayerViewController` 与桌面 AVPlayerView 行为不同；iPad/iPhone 布局、后台音频、画中画、ATS 例外都要重新处理；iPhone 竖屏布局基本等于新 UI |
| Windows | **极高**：事实上的完全重写 | Swift 语言即使能在 Windows 编译，SwiftUI、AVKit、AVFoundation、AppKit、Combine 都不存在于 Windows；需要另一套 UI + 播放 + 系统集成，等于长期维护两套产品 |
| 结论 | 支撑 Mac-only 原型可以，支撑 Mac+Windows+iOS 会出现两套 UI/两套状态机/两套测试，违背「不重复造轮子」和统一 taste 把关 | 只有当明确「永久只做 macOS」时才建议继续以 SwiftUI 为主 |

补充：若坚持原生，可以选「SwiftUI（macOS+iOS）+ WinUI 3/WPF（Windows）」，共享 Rust/C 核心与 libmpv。这条路线原生观感最好，但 UI、交互、测试、发布都翻倍，且需要 Windows/C# 能力；在单人/小团队和个人工具定位下不推荐作为主路线。

### 2.2 Flutter + media_kit/libmpv 路线评估

**平台与工具链现状（核实 2026-12-21）**

- Flutter 官方支持矩阵（文档页面标注 Flutter 3.50，最后更新 2026-11-11）：
  - iOS：arm64，支持 15–27（CI 测试 18 和 26）
  - macOS：x64/arm64，支持 Monterey (12)–Golden Gate (27)；Intel Mac 正在退场
  - Windows：x64/arm64，支持 Windows 10、11（CI 测试 10）
  - Android：24–37（未来若做 Android TV 也覆盖）
- 构建要求：Flutter Windows 桌面需要 Windows 上的 Visual Studio 与「Desktop development with C++」工作负载；macOS/iOS 需要 macOS + Xcode。**macOS 不能原生完成 Windows 桌面构建。**
- `media_kit`（核实 2026-12-21）：MIT；README 标注支持 Android/iOS/macOS/Windows/Linux/Web；pub.dev 最新版本 `media_kit 1.2.6`（2025-12-13）、`media_kit_video 2.0.1`（2025-12-02）、`media_kit_libs_video 1.0.7`（2025-10-05）。封装 libmpv，支持倍速、音轨/字幕轨、外挂字幕、硬件解码、HLS/DASH 等。
- `media_kit` 的风险：发布节奏偏慢（版本跨年更新）、GitHub 未关闭 issue 较多（页面显示 356 issues / 31 PRs，核实 2026-12-21），遇到平台 bug 可能需要 fork 或自行打补丁；内置 libmpv/FFmpeg 体积较大；移动端硬件解码/后台音频/画中画需要额外验证；libmpv 的许可证取决于实际构建方式（见第 5.3 节）。

**适合 MacBox 的点**

- 一套 UI/交互/主题/状态管理/测试，三端一致，无需维护两套界面。
- libmpv 原生覆盖 TVBox 常见网络流、FLV/TS/MKV、HLS、软硬解回退、内嵌/外挂字幕、libass 渲染 ASS，正好补上 AVFoundation 的硬伤。
- Flutter 自定义绘制能力强，适合 TV 风格大屏 UI、自定义皮肤、播放器控件与弹幕覆盖层；桌面端 Flutter 用 Impeller 渲染，配合合理的状态管理与列表虚拟化可以做到流畅。
- Dart 是强类型、单线程事件循环 + isolate 模型，业务核心（配置解析、CMS 解析、播放队列、弹幕时间轴）易测试；现有 `MacBoxCore` 的逻辑和测试用例可以较直接地按同等语义移植。

**代价与必须做的工程约束**

- 团队要接受 Dart/Flutter 技术栈；macOS 原生菜单、窗口拖拽、焦点环、文本输入法等需要额外打磨（可用 `macos_ui` 等成熟包或少量 platform channel）。
- Windows 构建与运行验收必须在 Windows 环境；不能只靠 Mac 上看代码。
- 视频纹理、全屏、HDR、多屏、VSync、弹幕高密度场景需要性能预算和真机测量，不能只看 Debug 模式。
- iOS 上 libmpv 的 App Store 合规性、后台/画中画、包体大小需要专项验证；App Store 审核风险主要来自内容聚合形态本身，与引擎无关。

**其它备选（简述，不推荐作为主线）**

- **Kotlin Multiplatform / Compose Multiplatform**：UI 可覆盖 Android/Desktop/iOS，但桌面端 Windows/macOS 的生态与视频内核整合成熟度、iOS 稳定性和团队经验都需要额外投入；相比 Flutter + media_kit，现成的跨平台视频播放封装更少。
- **Tauri 2 / Electron**：桌面端 + Web UI 成熟，但 iOS 视频/系统集成弱，Electron 包体与内存占用不适合长期播放器；Tauri 移动端仍需原生插件实现播放器，收益不明确。
- **原生四端**：体验上限最高，但工作量与维护成本最高，不符合当前阶段。

### 2.3 明确推荐与「何时保留 / 何时迁移」

**主推荐：Flutter 单 UI 代码库 + 共享 Dart Core + `PlaybackEngine` 抽象 + media_kit/libmpv 默认实现（macOS/Windows），iOS 优先 media_kit，保留 AVPlayer 适配器作为可选/降级实现。**

理由：MacBox 的差异化是源兼容、播放体验、字幕/弹幕/皮肤与设计品味，不是各平台原生控件；解码与字幕排版是最不该自研的部分。Flutter + libmpv 让这些能力只实现一次，并让 Windows/iOS 成为同一产品的构建目标而不是第二个项目。

**保留现有 SwiftUI 原型的时机与方式：**

- 保留到「真实源 Mac 原型」验收完成为止（Phase 0）：配置加载、搜索、详情、选集、基础播放、错误态有 XCUITest/截图证据。
- 保留期间**冻结新增功能**：不再在 SwiftUI 里加字幕、弹幕、皮肤、Windows 相关抽象；只修阻塞真实源验收的 bug。
- 把 SwiftUI 原型当作「参考实现/设计评审样机」，后续所有功能只在 Flutter 代码库实现，避免双轨开发。

**启动迁移的触发条件（满足任一条即进入 Phase 1）：**

1. 真实源 Mac 原型核心流程通过验收；或
2. 确认需要 Windows 或 iOS 版本；或
3. 需要支持 FLV/MKV/ASS/弹幕，而 AVFoundation 无法满足。

**例外（何时不迁移）：** 如果主人明确决定「永久只服务自己的 macOS」，可保留 SwiftUI，只把播放内核替换为 libmpv（通过 C/Objective-C 桥接）并补字幕/弹幕层；即使如此，也建议先做 `PlaybackEngine` 接口隔离，避免再次与 AVFoundation 强绑定。只要 Windows/iOS 仍在路线图上，就不建议继续投入 SwiftUI。

---

## 3. 在 Mac 上如何开发 Windows / macOS / iOS App

### 3.1 哪些能在 macOS 本地完成，哪些必须去对应平台

| 工作项 | macOS 本机 | 必须 Windows | 必须 macOS/Xcode | 说明 |
|---|---|---|---|---|
| Dart/Flutter 业务代码、UI 编写、`flutter analyze`、`flutter test` | ✅ | – | – | 纯 Dart 测试在 Mac 上即可运行 |
| 核心逻辑单测、解析 golden 测试、MockServer 联调 | ✅ | – | – | 可复用现有 `MockServer/` 与 `fixtures` 思路 |
| macOS 构建、运行、截图、UI 测试 | ✅ | – | ✅ | 需要 Xcode；签名/公证还需要 Apple 开发者账号 |
| iOS 模拟器构建/测试 | – | – | ✅ | Xcode Simulator 仅 macOS 提供 |
| iOS 真机安装、TestFlight、App Store 上传 | – | – | ✅ | 需要 macOS + Xcode/Transporter + 签名凭据 |
| Windows Release 构建（`flutter build windows`） | ❌ | ✅ | – | 依赖 MSVC、Windows SDK、Visual Studio 桌面 C++ 工作负载 |
| Windows 插件/原生代码（C++/C#）编译 | ❌ | ✅ | – | 不能靠交叉编译覆盖全部场景 |
| MSIX 打包、SignTool 签名、安装/升级/卸载测试 | ❌ | ✅ | – | `makeappx`/`signtool` 以及实际安装验证都在 Windows |
| Windows 性能/GPU/高分屏/多显示器验收 | ❌ | ✅（真机或 VM） | – | 需要真实运行环境 |
| macOS `.app` → DMG、`codesign`、`notarytool`、`stapler` | ✅ | – | ✅ | 可在本地 Mac 或 macOS runner 完成 |

### 3.2 推荐方案：GitHub Actions 矩阵 + 本地 Mac

**推荐 GitHub Actions 作为权威构建环境**，理由：

- 单次提交即可得到三个平台的一致构建；不要求主人维护常开的 Windows 机器或复杂 VM。
- 官方 runner 覆盖所需工具链（核实 2026-12-21）：
  - `windows-latest`（Windows Server 2025 x64，含 Visual Studio）
  - `macos-latest`（macOS 26 Arm64，含 Xcode）
  - 需要 Intel Mac 产物时另有 `macos-15-intel`；不要假设 `macos-latest` 是 Intel。
- 公共仓库标准 runner 免费；私有仓库按套餐包含额度计费（macOS/Windows 按倍率消耗），详见 GitHub 计费文档。

**建议的仓库布局与职责分离：**

```
macbox/
├─ apps/macbox/                 # Flutter App（UI、平台壳、资源）
├─ packages/macbox_core/        # 纯 Dart：TVBox 配置、CMS 协议、模型（由 MacBoxCore 移植）
├─ packages/playback/           # PlaybackEngine 接口 + media_kit 适配 + 播放队列/字幕/弹幕模型
├─ mock_server/                 # 本地测试源与测试媒体（沿用现有 fixtures）
├─ docs/
│  ├─ architecture/              # 本文与 ADR
│  ├─ design/                   # 设计 token、页面规范、动效与性能预算
│  └─ release-notes/            # vX.Y.Z.md
├─ tool/                        # 版本号同步、校验和、打包脚本
└─ .github/workflows/           # ci.yml（PR）、release.yml（tag）、nightly.yml（可选）
```

> 迁移初期可以在现有仓库新建 Flutter 工程目录，保留原 `MacBox/` 作为参考直到 Phase 2 结束，再删除或归档；**不要用两个长期并行分支各自演化。**

**本地 Mac 开发体验：**

- 日常开发用 `flutter run -d macos`；用 `flutter test` + `mock_server` 快速验证。
- 需要本地看 UI 时用 iOS Simulator；需要真机调试 iOS 时使用个人 Apple ID 免费签名（约 7 天过期）或正式开发者账号。
- 需要本地调 Windows 时可用 Windows 11 ARM/x64 虚拟机（UTM/Parallels/VMware）或一台 Windows 机器；但**发布构建以 CI `windows-2025` 为准**，避免本地环境漂移。若只做偶尔调试，优先用 `workflow_dispatch` 在 CI 上跑 Windows 构建并下载 artifact。

**CI 矩阵示意（标签固定版本，避免 `-latest` 漂移）：**

| Job | Runner | 触发 | 主要命令/产物 |
|---|---|---|---|
| `analyze_test` | `macos-26` | PR / push | `flutter pub get`、`dart format --set-exit-if-changed`、`flutter analyze`、`flutter test`、Core 包 `dart test` |
| `build_macos` | `macos-26` | PR 冒烟 / tag | `flutter build macos --release`；输出 `.app`，验证架构（`lipo -info`）；tag 时打 DMG |
| `build_windows` | `windows-2025` | PR 冒烟 / tag | `flutter build windows --release`；输出 ZIP；可选 Inno Setup/MSIX |
| `build_ios_sim` | `macos-26` | PR / push | `flutter build ios --simulator --debug`（无需签名）验证 iOS 编译 |
| `release_ios` | `macos-26` | tag / 手动 | 仅当配置了 Apple 证书/描述文件：`flutter build ipa` + 上传 TestFlight |
| `release_assets` | `ubuntu-latest` 或 `macos-26` | tag | 汇总产物、生成 `SHA256SUMS.txt`、生成/校验 Release notes、创建 GitHub Release |

**安全与可复现：**

- Actions 固定到具体版本/commit SHA；第三方 action 尽量少，打包优先用平台自带 `hdiutil`、PowerShell `Compress-Archive`/`Get-FileHash`、`signtool`、`notarytool`。
- 凭据放 GitHub Environments / Secrets，tag 发布需审批；PR 不接触签名密钥。
- 缓存 Flutter SDK 与 pub cache；锁定 Flutter 版本（`.fvmrc` 或 workflow 指定版本），避免“昨天能构建今天不行”。

---

## 4. Release 工程方案

### 4.1 目录、版本与分支管理

- **版本格式**：Semantic Versioning `MAJOR.MINOR.PATCH`；`pubspec.yaml` 写 `version: 1.2.3+45`（版本名 + 构建号）。
  - 构建号只增不减：iOS `CFBundleVersion`、macOS `CFBundleVersion`、Windows MSIX 的 `Version` 都要随之递增。
  - 用脚本 `tool/bump_version.dart` 同步 `pubspec.yaml`、`Info.plist`/`Runner.xcodeproj`、Windows packaging 版本、THIRD_PARTY 版本信息，禁止手工多改漏改。
- **Git**：`main` 保持可发布；功能分支/PR 合并；发布打签名 tag `v1.2.3`（附完整 release notes）。避免在 tag 上重打同一版本号，产物不可变。
- **分支策略**：小团队采用 trunk-based + 短分支；紧急修复从最新 tag 开 `hotfix/...` 分支并回合 `main`。
- **产物命名**：`MacBox-<version>-<platform>-<arch>.<ext>`，例如：
  - `MacBox-0.1.0-macos-arm64.dmg`
  - `MacBox-0.1.0-macos-universal.dmg`
  - `MacBox-0.1.0-windows-x64.zip`
  - `MacBox-0.1.0-windows-x64.msix`
  - `MacBox-0.1.0-windows-x64-setup.exe`
- **Release notes**：存仓库 `docs/release-notes/vX.Y.Z.md`，中文为主，包含：
  - 新增 / 改进 / 修复 / 已知问题与限制（尤其未签名提示、iOS 限制）；
  - 最低系统版本（macOS 12+ / Windows 10+ / iOS 15+，随 Flutter 支持矩阵确认）；
  - 校验值指引与下载说明（SmartScreen / Gatekeeper 的预期提示）；
  - 第三方组件与开源许可证变化摘要。
- **数据兼容**：用户配置、观看历史、收藏、皮肤设置都带 `schemaVersion`；只做向后兼容的增量迁移。这是所有平台回滚的最后防线。

### 4.2 CI 构建矩阵与产物

**触发策略**

- PR：快速门禁（格式、analyze、单测、Core 测试、macOS + Windows 编译冒烟、iOS 模拟器编译冒烟）；不发布。
- 合并 `main`：滚动构建 nightly/内测 artifact（可选），版本号带 `-dev.<run>`。
- 推送 `v*` tag：发布流水线，三平台并行构建 → 汇总校验和 → 生成发布说明草稿 → 人工确认后发布 GitHub Release（先 draft/prerelease）。
- `workflow_dispatch`：手动重跑某平台或某 tag，支持仅重传损坏产物（版本号不变时只允许替换同一 commit 的失败产物，不对已发布产物改内容）。

**Mac 打包步骤（在 `macos-26` runner）**

1. `flutter build macos --release` 得到 `MacBox.app`；检查 `lipo -info` 架构、`plutil -lint Info.plist`、Rpaths 与嵌入的 libmpv/ffmpeg 动态库。
2. 如有 Developer ID：`codesign --deep --force --options runtime --sign "Developer ID Application: ..." MacBox.app`（建议逐层签内部 dylib/framework，再签 app），用 `codesign --verify --deep --strict` 自检。
3. 制作 DMG：`hdiutil create -volname "MacBox" -srcfolder dist/MacBox.app -ov -format UDZO MacBox-<ver>-macos-<arch>.dmg`；给 DMG 签名（可选但推荐）。
4. 公证：`xcrun notarytool submit app.dmg --keychain-profile ... --wait`，通过后 `xcrun stapler staple app.dmg` 并 `spctl --assess` 复核。
5. 生成 `.sha256`。

**Windows 打包步骤（在 `windows-2025` runner）**

1. `flutter build windows --release` 得到 `build/windows/x64/runner/Release/` 目录（exe + DLL + data + 插件 DLL）。
2. **首版推荐便携 ZIP**：PowerShell `Compress-Archive -Path build\windows\x64\runner\Release\* -DestinationPath MacBox-<ver>-windows-x64.zip`。优点是用户解压即用、不需要证书与安装器；缺点是无自动更新、SmartScreen 直接作用于 exe。
3. **增强（有证书时）**：
   - 安装器：Inno Setup（生成 `-setup.exe`）或 WiX；对安装器和内部 exe 都签。
   - MSIX：用 Windows SDK `makeappx` 打包，`signtool` 签名，注意声明 `runFullTrust` 能力、标识/名称/Publisher 必须与证书主题一致。MSIX 支持干净安装/卸载/自动更新，但**未签名无法安装**；自签名证书必须先在目标机器导入受信任证书（不适合公开分发）。
4. SmartScreen 验证：在干净的 Windows 10/11 虚拟机里从浏览器下载，记录首次提示、点「更多信息 → 仍要运行」的路径，写入 release notes 的已知限制。
5. 生成 `.sha256`。

**iOS 构建步骤（在 `macos-26` runner，仅当有 Apple Developer Program）**

1. 证书/描述文件通过 App Store Connect API Key 或临时 keychain 注入（Secrets），不要提交仓库。
2. `flutter build ipa --release --export-options-plist=...`（App Store/Ad Hoc 对应不同 profile）。
3. 上传：用 Xcode Organizer 上传的替代 CI 路径（App Store Connect API、Transporter、fastlane `upload_to_testflight` 等）——以 Apple 当前官方文档为准。
4. **没有证书时只能做无签名构建验证**（`flutter build ios --no-codesign` / simulator 构建），产物不能安装到普通 iOS 设备，不能算作可分发 Release。
5. 首次发布先限内部/小范围测试（内部测试员 100 人，外部测试员最多 10,000 人；外部构建首个 build 需 Beta Review），再考虑 App Store。

### 4.3 Apple 公证与 Windows SmartScreen / 代码签名的真实限制

#### macOS（无证书 = 用户要多一步）

- 没有加入 Apple Developer Program（核实 2026-12-21：99 USD/年）就无法签发 Developer ID Application 证书，也无法完成可被 Gatekeeper 信任的公证。
- 未签名/未公证的 DMG/App 从网络下载后，首次打开会被 Gatekeeper 拦下（“无法验证开发者/Apple 无法检查是否包含恶意软件”）。用户可在 Finder 中右键 →「打开」，或到「系统设置 → 隐私与安全性 → 仍要打开」才能运行；这是每台新机器/每个新版都要面对的摩擦。
- Ad-hoc 签名（`-`）只校验完整性，**不提供身份信任，也不等于公证**。
- 正式做法：Developer ID 签名 → `notarytool` 公证 → `stapler staple` 钉入票据；公证通常需要数分钟到数小时，CI 应设超时/重试并允许手工补公证。
- Mac App Store 是另一条路：需要 App Sandbox、审核，且内容聚合类 App 风险高；不建议作为首要分发渠道。

#### Windows（无证书 = SmartScreen 警告；签名也非立竿见影）

根据 Microsoft Learn（核实 2026-12-21）：

- SmartScreen 评估**发布者信誉**（是否签名、证书是否可信）和**文件哈希信誉**。未签名文件每个新版本哈希都从零开始；签名证书（OV/EV）也要积累下载历史，**新 App 仍会先出现警告，通常需要数周积累**。
- Microsoft 自 2024 年起不再把 EV 当作即时绕过 SmartScreen 的手段；EV 主要价值是身份与生态兼容。
- 签名选项（官方概览页，核实 2026-12-21）：
  - **Azure Artifact Signing（原 Trusted Signing）**：约 $9.99/月，云端托管、适合 CI；公开信任证书资格：组织限美国/加拿大/欧盟/英国且需 3 年以上税务历史，个人开发者仅限美国/加拿大。**若主人是以中国个人身份申请，通常不符合公开信任证书资格**，执行前务必按 Microsoft 的身份验证页面确认。
  - **OV 代码签名证书**：约 $150–300/年（Microsoft Learn 代码签名选项页），全球可申请，需要组织/身份验证；可配合 Azure Key Vault 或硬件令牌在 CI 签名。
  - **EV 证书**：$400+/年；不再即时绕过警告。
  - **自签名证书**：免费，仅适合开发/测试或受管理的企业内部分发；普通用户需要手动信任证书。
  - **Microsoft Store**：提交 MSIX/MSI，由商店重新签名，无 SmartScreen 警告且免费；但内容政策审核风险与 App Store 类似。
- **不签名的诚实结论**：便携 ZIP 最实际，用户首次运行需在 SmartScreen 弹窗点「更多信息 → 仍要运行」；每个新版本都可能再次提示。可在 release notes 里给出 SHA-256 与官方下载页让用户自行校验。
- MSIX 即使签了自签名证书也要先让用户信任证书才能安装；完全未签名的 MSIX 无法安装。无证书阶段优先 ZIP，不要把 MSIX 当默认产物。

#### iOS 的真实限制

- 构建只能在 macOS + Xcode；签名必须有 Apple 账号。
- 免费 Apple ID（Personal Team）只能本地调试安装，签名有效期约 7 天，到期需重装；不能分发。
- Apple Developer Program（99 USD/年）：
  - Ad Hoc：每会员年、每产品家族最多注册 100 台设备，适合自己/小圈子，需收集设备 UDID 并重新打包。
  - TestFlight：构建可供测试最多 90 天；外部测试员最多 10,000，首个外部 build 需要 App Review。
  - App Store：需要审核；TVBox 类「聚合第三方播放源」应用存在较高拒审风险（如知识产权 5.2、功能/内容合规等条款），**不应把 App Store 上架作为路线图前置条件**。
  - 没有企业证书/IPA 公开分发渠道；任何“下载未签名 IPA 直接装”只在越狱/自签工具等非标准场景成立，不作为正式方案。

### 4.4 SHA-256、Release Notes 与回滚

- **SHA-256**：
  - CI 生成 `SHA256SUMS.txt`（macOS/Linux：`shasum -a 256`；Windows：PowerShell `Get-FileHash -Algorithm SHA256`），随 Release 上传；建议同时在 release notes 的「校验」段落列文件名与哈希。
  - 用户校验命令写在 notes 里：macOS `shasum -a 256 MacBox-*.dmg`，Windows `certutil -hashfile MacBox-*.zip SHA256`。
- **Release notes**：模板固定，人工编辑后再发布；禁止只贴 commit 列表。草稿由 PR 标题自动汇总，但必须补充已知限制和升级/回滚说明。
- **回滚机制**：
  - **产物层**：GitHub Release 永不覆盖已发布 tag/asset；旧版本保持可下载。出现重大问题时，优先**重新发布旧代码的新补丁版本**（`vX.Y.(Z+1)`），而不是删除发布记录。
  - **macOS**：用户可手动装回旧 DMG（保持数据 schema 向后兼容；若新版本做了不可逆迁移，必须提供导出/备份或保留旧版读取能力）。
  - **Windows ZIP**：可覆盖/回退目录，但用户数据在 `%APPDATA%`，需注意配置 schema 迁移；**MSIX 不支持降级安装**（低版本覆盖高版本会失败），回滚只能发布更高版本号。
  - **iOS**：TestFlight/App Store 不允许用户降级，只能热修后发更高构建号；所以 iOS 的 schema 迁移必须格外保守，必要时用远端开关关闭问题功能。
  - **应用内开关**：配置/功能用本地 feature flag 与远端配置（可选）控制，出错时可降级而不必发版。
  - **回滚演练**：Phase 4 至少演练一次「撤回/替换 nightly、旧版本重装、配置迁移回退」。

---

## 5. 播放核心：接口预留、开源复用与许可证

### 5.1 `PlaybackEngine` 接口（先定契约，后接引擎）

目标：UI、字幕、弹幕、剧集队列与具体解码器解耦，未来可替换 media_kit / 原生 AVPlayer / 其它内核；iOS/macOS 与 Windows 的行为差异通过能力矩阵暴露，不在 UI 里到处写 `if platform`。

```dart
// packages/playback/lib/src/playback_engine.dart（建议草案）
enum PlaybackPhase { idle, opening, buffering, playing, paused, ended, failed }

class MediaRequest {
  final Uri uri;
  final Map<String, String> headers; // Referer / User-Agent / Cookie 等源站要求
  final Duration? startPosition;
  final bool autoPlay;
  final List<String> preferredAudioLanguages;
  final List<String> preferredSubtitleLanguages;
}

class MediaTrack {
  final String id;
  final String title;
  final String? language;
  final String? codec;
  final bool isDefault;
  final bool isExternal;
}

class SubtitleStyle {
  final String fontFamily;
  final double fontSize;
  final double outlineWidth;
  final double shadow;
  final double marginVertical;
  final double opacity;
  final bool backgroundBox;
  final Color? primaryColor;
}

abstract class PlaybackEngine {
  Stream<PlaybackState> get state;       // phase, position, duration, buffered, rate, tracks, error
  Stream<PlaybackEvent> get events;      // ended, seeked, tracksChanged, error, stats
  Future<void> open(MediaRequest request);
  Future<void> play();
  Future<void> pause();
  Future<void> seekTo(Duration position);
  Future<void> seekBy(Duration delta);
  Future<void> setRate(double rate);     // 0.5–4.0，由内核能力钳制
  Future<void> setVolume(double volume);
  Future<void> setAudioTrack(String id);
  Future<void> setSubtitleTrack(String? id); // null = 关闭
  Future<void> addExternalSubtitle(SubtitleSource source, {Duration offset});
  Future<void> setSubtitleOffset(Duration offset);
  Future<void> setSubtitleStyle(SubtitleStyle style);
  Future<EngineCapabilities> capabilities();
  Future<void> dispose();
}

class PlaybackController { /* 应用层：片单、上下集、换源、续播、失败自动降级 */ }
```

**能力矩阵 `EngineCapabilities` 至少包含**：支持格式/协议、硬解开关、内嵌字幕、外挂字幕格式（srt/ass/vtt）、ASS 样式渲染、字幕偏移/样式自定义、音轨切换、倍速范围与音调保持、截帧/截图、画面比例/裁剪、HDR、画中画/后台音频、统计（fps/掉帧/缓冲）。

### 5.2 功能预留与归属

| 功能 | 归属层 | 接口/策略 | 关键点 |
|---|---|---|---|
| 倍速 | 引擎 + 控制器 | `setRate`、`availableRates`、`supportsPitch` | 记住每个内容/全局的倍速偏好；切换剧集保持倍速；音频节目可单独倍速 |
| 前进后退 | 引擎 + UI | `seekBy(±5/10/30s)`、`seekTo`、手势/键盘长按 2x | 预览缩略图可后置；拖动时先本地更新时间轴，再 debounce seek；处理直播/不可 seek 流 |
| 上一集/下一集 | **应用层** `PlaylistController` | 队列模型：`PlaylistItem(sourceId, episodeId, title, request)`；`next/previous/select(index)`；`onEnded` 自动下一集（可配置倒计时）；换源重开 | 内核只管单条媒体；队列负责历史、续播、失败自动换源/下一线路、边界提示 |
| 内嵌字幕 | 引擎 | 轨道发现 `tracksChanged`；`setSubtitleTrack` | 默认语言、关闭记忆、字幕延迟 ±/帧同步 |
| 外挂字幕 | 引擎 + 字幕仓库 | `addExternalSubtitle(file/url/srt/ass/vtt)`；自动匹配同名文件/字幕站下载 | 编码探测（UTF-8/UTF-16/GBK/Big5）；加载失败给出明确提示；支持拖拽/文件选择 + 自动关联剧集 |
| ASS 特效 | 引擎（libass） | `setSubtitleStyle` 仅作用于无样式/可覆盖字幕；ASS 以原始样式为主，提供全局缩放/字体/位置覆盖开关 | libmpv 自带 libass；AVPlayer 原生不支持 ASS，能力矩阵如实标记 |
| 弹幕 | **应用层**（模型 + 渲染覆盖层）+ 引擎时间轴 | `DanmakuSource`（XML/JSON/本地/远端）、`DanmakuTrack`（时间、文本、颜色、模式、字号）、`DanmakuOverlay`（CustomPainter/Texture 之上） | 与 `position`/`rate`/`seek`/暂停 同步；支持密度、透明度、速度、字号、显示区域（1/4、半屏、全屏）、关键词屏蔽、合并重复、屏蔽顶部/底部、轨道防重叠；性能上按时间窗口批量绘制，不能每帧重建全部弹幕 |
| 外观自定义 | 主题/皮肤层 | `ThemeTokens`（色板、圆角、阴影、间距、字体、动效时长）；`PlayerSkin`（控制栏布局、进度条样式、手势映射、快捷键） | 用设计 token 驱动 Flutter 与桌面端；提供实时预览与重置；持久化；README/文档中记录规范 |
| 源站请求 | 网络层/播放请求 | headers（Referer/UA/Cookie）、超时、重试、可选代理、防盗链 | 与解析器解耦，便于对每个源单独配置与诊断 |
| 流畅性 | 全链路 | 性能预算 + 埋点 | 首帧、起播、seek 响应、掉帧率、缓冲次数、内存、弹幕开启时帧率；Debug 与 Release 分开看 |

**性能预算建议（Phase 2 起在 CI/真机测量）**：

- 播放启动到首帧：本地/测试源 < 1.5s，网络源在缓存命中/正常网络下可用时间不劣于原型；
- 控件响应 < 100ms；1100×720 以上窗口列表滚动稳定 60fps，120Hz 屏幕尽量 120fps；
- 播放中 UI isolate 不阻塞；解析/网络请求走 isolate；
- 切集/换源有明确 loading/失败/重试状态，禁止黑屏无反馈。

### 5.3 复用 FongMi 等开源逻辑与许可证义务

**FongMi/TV（核实 2026-12-21）**

- 仓库 `github.com/FongMi/TV` 标注 **GPL-3.0**；源码主要为 Android/Java 工程（`app/build.gradle` 版本 `5.9.7`，依赖 Android SDK、AndroidX/Media3 等），并包含 CatVod 爬虫体系；配套 `FongMi/CatVodSpider` 提供 Java/Python/QuickJS 爬虫示例。
- **直接复用代码的后果**：GPL-3.0 是强 copyleft。复制 FongMi 的 Java/Kotlin 代码、资源、JAR 或紧密改写，会使用户分发时整个组合作品需按 GPL-3.0 提供对应源码、许可证与修改说明（个人私下使用一般不触发分发义务，但公开仓库/发布安装包即构成分发）。GPL-3.0 与 App Store 的分发条款通常不兼容，也会阻止闭源商业分发。
- **推荐复用方式**：
  1. **协议与行为层复用**：TVBox 配置 JSON、CMS API 参数/响应、爬虫接口约定、播放/字幕/弹幕的功能清单与边界行为，属于事实/接口层面可独立实现的认知；用现有 MacBoxCore 的测试向量 + 自建真实源用例写 Dart 实现，不复制 FongMi 源码与资源。
  2. **爬虫能力**：若未来需要执行 JS/QuickJS 爬虫，使用成熟的 QuickJS 绑定或独立实现沙箱，不复用 FongMi 的 Android JAR/QuickJS wrapper 代码；Java/Python 爬虫依赖 Android/JVM/Chaquopy，不适合跨平台，首版明确只支持 CMS JSON 源 + 现有解析能力，后续按需求扩展。
  3. **设计参考**：看 FongMi 的交互与功能列表来补齐需求清单，但界面和代码独立完成（clean-room）。
  4. 如果确实需要引入 GPL 代码：先决定整个项目是否愿意 GPL-3.0 开源 + 放弃 App Store；否则不要碰。涉及商业/上架决策时请法务复核，本报告不构成法律意见。

**media_kit / libmpv / mpv**

- `media_kit` 封装层为 **MIT**：保留版权与许可声明即可。
- `mpv` 本身（`mpv-player/mpv` 的 `Copyright`，核实 2026-12-21）：默认 **GPLv2+**；用 `-Dgpl=false` 构建可得到 LGPLv2.1+ 的 libmpv（但官方说明构建系统本身不自动授予 LGPL，且会排除部分功能）。media_kit 随包分发的预编译 libmpv/FFmpeg 二进制可能是 GPL 或 LGPL 组合，**必须以实际发布二进制为准**。
- 义务清单：
  - 在应用「关于/开源许可」页与安装包内包含 `THIRD_PARTY_LICENSES`（MIT/BSD/LGPL/GPL 全文、版权声明）；
  - 如分发 GPL 组件，提供对应源码或书面源码获取方式；如为 LGPL 动态库，保留替换库的可能并附许可与源码获取方式；
  - CI 生成依赖许可证清单（`flutter pub deps`/license scanner），发版前人工复核新增依赖；
  - 若未来上架 App Store，先审查 libmpv/FFmpeg 实际许可证与商店条款的兼容性（LGPL 相对可行，GPL 通常不行）。

---

## 6. 分阶段路线（避免两套 UI 与重复迁移）

### Phase 0：冻结并验收当前真实源 Mac 原型（约 1–3 天）

- **目标**：把现有 SwiftUI 原型验证到可以当「参考样机」的程度。
- 验收项：真实源配置导入/切换、浏览、搜索、详情、选集、基础播放控制、错误提示、退出重进状态恢复；现有 XCUITest + 截图证据归档。
- 产出：
  - 一页「真实源兼容性清单」（哪些配置/字段/接口已支持、哪些已知不支持）；
  - Core 测试向量清单（供 Phase 1 移植对照）；
  - 设计基线：现有主题色/间距/字体/图标风格整理成 `docs/design/tokens.md` 草案；页面状态规范（loading/empty/error/offline）。
- **规则**：从此刻起 SwiftUI 不再新增非阻塞功能；所有新需求记入 Flutter 路线待办。

### Phase 1：Flutter 骨架 + 核心移植 + 双平台 CI 冒烟（约 1–2 周）

- 建 Flutter 工程与三个内部包（`app`、`macbox_core`、`playback`）；锁定 Flutter 版本；统一 lint/format。
- 将 `MacBoxCore` 的配置解析、CMS 请求/解析、模型、存储迁移为 Dart，跑通从 Swift 测试迁移来的 golden cases，保证同一输入输出一致。
- 建立设计系统与桌面外壳：主题 token、响应式窗口、导航（侧栏 + 内容区）、配置管理、浏览/搜索/详情/选集（先接 mock/真实源，播放器可先用占位视图）。
- 搭 `.github/workflows/ci.yml`：`flutter analyze`、`flutter test`、`build_macos`、`build_windows`、`build_ios_sim` 冒烟；确保 Windows runner 真实产出 `.exe`。
- 产出：Mac 与 Windows 都能启动并浏览真实源列表；CI 全绿；设计评审一次（taste/架构/性能预算）。

### Phase 2：核心播放体验（约 2–3 周，可并行拆任务）

- 实现 `PlaybackEngine` 接口与 `media_kit` 适配；在 macOS、Windows 上跑通真实源播放（MP4/HLS/FLV/TS 等），记录格式/硬解/性能矩阵。
- 实现 `PlaylistController`：选集、上一集/下一集、续播、换源/线路失败回退、播放历史。
- 字幕：内嵌轨道切换、外挂 SRT/ASS/VTT、编码探测、偏移与样式设置；ASS 由 libmpv/libass 渲染并验证。
- 弹幕：数据模型与时间轴、覆盖层渲染（CustomPainter/Texture 叠加）、常用控制（开关、密度、透明度、速度、字号、显示区、屏蔽词）；seek/暂停/倍速同步。
- 外观：主题 token + 3 套预设皮肤 + 播放器控制栏自定义；快捷键/手势映射。
- 流畅性专项：真机/VM 测量首帧、seek、掉帧、内存；修复长列表与弹幕高频重建问题。
- 结束时做一次「原型对照评审」：决定归档/删除 SwiftUI 原型（保留截图与代码 tag 作参考）。

### Phase 3：跨平台 Beta（约 2–4 周）

- macOS：DMG、图标、关于页、开源许可页、更新说明；无证书阶段先发内部/自用版本并记录 Gatekeeper 提示。
- Windows：ZIP 便携版；在干净 Windows 10/11 环境走完整流程（下载、解压、SmartScreen、播放、字幕、弹幕、退出、卸载残留检查）；按需要再加 Inno Setup 安装器。
- iOS：先模拟器 + 真机自用；有开发者账号后再上 TestFlight（Ad Hoc/内部测试）；验证 ATS 例外最小化、后台音频、画中画、热管理。
- 发布 `v0.1.0` / `v0.2.0` 预发布，收集真实源兼容与性能问题；每版写 release notes。

### Phase 4：CI Release 工程化（约 1 周，与 Phase 3 末重叠）

- 完成 `release.yml`：tag 触发 → 三平台矩阵构建 → 签名（若密钥已配置）→ 公证/上传 → 生成 `SHA256SUMS.txt` → 汇总 release notes → draft/pre-release 人工确认发布。
- 实现版本号同步脚本、依赖许可证扫描、回滚演练、失败 job 重跑手册。
- 证书路线决策：
  - Apple Developer Program（$99/年）→ macOS Developer ID + notarize；iOS TestFlight。
  - Windows：确认主体资格（个人/公司/地区）→ OV 证书或 Azure Artifact Signing；资格不符则维持 ZIP + 明确 SmartScreen 指引，或评估 Microsoft Store。
- 建立发版检查单（Pre-release checklist）：功能验收、性能基线、崩溃/日志检查、许可证、版本号、哈希、release notes、回滚方案。

---

## 7. 让 taste、架构、页面与流畅性可持续把关的机制（建议）

1. **ADRs（Architecture Decision Records）**：每个重大选择（播放引擎、状态管理、存储、依赖库、签名路线）写一页 `docs/architecture/adr/NNNN-*.md`（背景/选项/决定/后果/复核日期）；避免下次重新争论或重复造轮子。
2. **设计 token 与组件白名单**：`docs/design/tokens.md` 定义颜色、字体、间距、圆角、阴影、动效曲线与时长；只允许用 tokens 写 UI；新组件先查现成库/组件，再决定是否自建。
3. **页面状态规范**：每个页面必须覆盖全部状态——加载、空、错误、离线/超时、权限/凭据缺失、小窗口、大屏；交互必须有键盘/遥控/触控同等路径；动效有明确时长与缓动。
4. **「不重复造轮子」评审规则**：PR 描述必须写「复用了什么库/为什么自研」；依赖选型看许可证、维护节奏、平台覆盖、包体/性能；优先考虑 media_kit/libmpv、QuickJS 绑定、成熟状态管理/存储/网络库。
5. **性能预算入 CI/验收**：把首帧、seek 延迟、掉帧、内存、启动时间写成可测指标；每次跨平台 Beta 前做一次真机测量并记录到 release notes/内部报告。
6. **视觉与流程回归**：关键页面（浏览、详情、播放器空闲/播放/字幕/弹幕/错误、设置）建立黄金截图对比（Flutter golden tests）；XCUITest 逻辑复用为验收场景。
7. **单一 UI 原则**：任何功能只在一个代码库实现；禁止“SwiftUI 先做一个、Flutter 再抄一遍”的长期双轨。

---

## 8. 风险与待决事项

| 风险/待决 | 影响 | 建议动作 |
|---|---|---|
| media_kit 维护节奏与平台 bug | 播放/渲染/移动端可能需自行修 | Phase 2 前做 spike（macOS/Windows/iOS 各测真实源 + 字幕/弹幕）；保留引擎抽象，必要时换 libmpv 绑定或 fork |
| libmpv/FFmpeg 许可证与 iOS 上架 | 可能阻止闭源/App Store 分发 | 确认实际二进制许可证；发版前法务/自查；优先 LGPL 构建或清晰声明 |
| 无 Apple/Windows 签名证书 | 用户安装摩擦、信任感低 | 先内部/自用分发；明确提示文案；评估 Apple Developer Program 与 Windows OV 证书投入 |
| iOS App Store 审核风险 | 可能无法上架 | 不把 App Store 作为 v1 目标；先 TestFlight/Ad Hoc；保持条款合规与源配置说明 |
| 真实源稳定性与兼容性 | 源站变化导致播放失败 | 保留错误诊断与换源回退；配置解析保持宽容；不要硬编码源址 |
| 弹幕渲染性能 | 高密度弹幕掉帧 | 独立时间轴 + 批量绘制 + 窗口裁剪；性能预算测试；可关闭/降密度 |
| 主体资格（Windows 签名） | 无法购买/使用 Azure Artifact Signing | 先确认身份与地区资格；否则选 OV 证书或保持未签名 ZIP |
| 原型与新代码并行过久 | 重复维护、体验分叉 | Phase 0 后冻结 SwiftUI；Phase 2 结束立即归档原型 |

**需要主人决定的少数事项（不影响先执行 Phase 0）：**

1. 是否确认长期按「Mac + Windows + iOS」产品定位走 Flutter 主线（决定后即停止 SwiftUI 新功能）；
2. 是否愿意投入 Apple Developer Program（$99/年）和 Windows 代码签名证书预算，或先接受未签名版本；
3. iOS 的优先级与分发目标（仅自用/TestFlight，还是争取 App Store）；
4. 是否接受 GPL 约束的自开源路线（决定能否直接复用 FongMi 代码；默认推荐 clean-room 独立实现）。

---

## 9. 官方来源与核实记录（均于 2026-12-21 访问/核实）

- Flutter supported deployment platforms — https://docs.flutter.dev/reference/supported-platforms （页面标注 Flutter 3.50，最后更新 2026-11-11）
- Flutter Windows 开发环境（Visual Studio 与 Desktop development with C++）— https://docs.flutter.dev/platform-integration/windows/install-windows/install-windows-from-web
- GitHub Actions runner images 可用标签 — https://github.com/actions/runner-images （README 表格：`windows-latest` = Windows Server 2025 x64；`macos-latest` = macOS 26 Arm64；`macos-15-intel`）
- GitHub Actions 计费与包含额度 — https://docs.github.com/en/actions/learn-github-actions/usage-limits-billing-and-administration
- media_kit 仓库（MIT、平台覆盖、功能）— https://github.com/media-kit/media-kit
- media_kit 当前版本 — https://pub.dev/packages/media_kit （1.2.6，2025-12-13）；https://pub.dev/packages/media_kit_video （2.0.1，2025-12-02）；https://pub.dev/packages/media_kit_libs_video （1.0.7，2025-10-05）
- mpv 许可证说明（GPLv2+ 默认 / `-Dgpl=false` LGPLv2.1+）— https://github.com/mpv-player/mpv/blob/master/Copyright
- FongMi/TV（GPL-3.0、README、Gradle 版本 5.9.7 与 Android 依赖）— https://github.com/FongMi/TV ；https://github.com/FongMi/CatVodSpider
- GNU GPLv3 — https://www.gnu.org/licenses/gpl-3.0.html
- Apple Developer ID / Gatekeeper — https://developer.apple.com/developer-id/
- Apple 公证文档 — https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
- Apple Developer Program 价格 — https://developer.apple.com/programs/whats-included/
- Apple 注册设备 100 台上限 — https://developer.apple.com/help/account/devices/devices-overview/
- TestFlight 90 天与测试员上限/审核 — https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/
- Microsoft Learn：MSIX 签名方案、Azure Artifact Signing 价格与资格 — https://learn.microsoft.com/en-us/windows/msix/package/signing-package-overview
- Microsoft Learn：Windows 代码签名选项 — https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options
- Microsoft Learn：SmartScreen 声誉机制 — https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation
- Microsoft Learn：Windows 分发路径选择 — https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/choose-distribution-path
