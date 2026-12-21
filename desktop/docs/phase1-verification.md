# Item 76 第一阶段验证证据与剩余阶段

日期：2026-12-21（本地 macOS 27.3 arm64）

## 已完成验证

### 1. 共享 Core 单元测试

- 命令：`cd desktop && npm test`
- 结果：**4 个测试文件、37 个测试全部通过**（vitest 5.1.2）。
- 覆盖：TVBox JSON/JSONC/base64 图片包裹解码、BOM/UTF-16、站点保守分类、默认真实源、CMS 请求构造/解析/接口回退/错误映射、多仓解析与递归加载（失败隔离、循环、深度、file:// 限制）、媒体 URL 分类、云盘 provider 类型与 Wogg `wogg://` 编解码。

### 2. 真实 CMS 核心播放（Electron 构建产物 + 打包应用）

- 预置源自动加载：首次启动隔离状态目录（`MACBOX_STATE_DIR`）时自动出现 3 个真实 CMS 站点（淘片采集 / 虎牙采集 / 360采集），无需导入 JSON。
- 真实操作链：选择「360采集」→ 搜索“流浪地球”→ 打开「流浪地球2」详情 → 读取真实线路 `360zy` 与选集 → 点击带 `M3U8` 标记的选集 → HTML5 + hls.js 实际播放。
- 播放实测（out 构建与已打包 `release/mac-arm64/MacBox.app` 均通过）：
  - `video[data-engine="html5"]`：`readyState=4`、`paused=false`、`videoWidth=1280`、`videoHeight=538`、`duration≈10566s`、`currentTime` 从 `1.0s` 推进到 seek 后约 `4.45s`。
  - 播放地址（公开源返回的真实 HLS 地址已脱敏，未记录签名/具体域名路径）。
  - 界面状态覆盖层：`播放中`；右侧明确显示“当前引擎：HTML5 + hls.js”与“libmpv 尚未接入，MKV/ASS/FLV 等不支持”。
- 证据文件（本地生成，已 gitignore）：
  - `desktop/artifacts/real-playback-evidence-out-build.json`（`out/` 构建启动）
  - `desktop/artifacts/real-playback-evidence.json`（已打包 `MacBox.app` 启动，页面来自 `app.asar/out/renderer/index.html`）
  - `desktop/artifacts/phase1-real-playback-out-build.png` 与 `desktop/artifacts/phase1-real-playback.png` 截图

### 3. macOS 构建与启动

- `npm run build`：typecheck（node/web 两套 tsconfig）通过，electron-vite 成功输出 `main`/`preload`/`renderer`。
- `npm run package:mac`：electron-builder 26.18.0 生成 `desktop/release/mac-arm64/MacBox.app`（约 292MB，未签名 `identity: null`）。
- 已通过 Playwright `_electron` 直接启动打包后的 `MacBox.app/Contents/MacOS/MacBox` 并完成上述真实播放验证。
- **未安装或覆盖 `/Applications/MacBox.app`**（该目录原本存在旧版 SwiftUI 安装，本阶段没有写入）。
- 未修改、未删除旧版 SwiftUI/Swift 源码；共享 Core 中仅新增 `desktop/` 与独立 CI workflow，不触碰并行 SDLC Harness 的路径。

### 4. CI 配置（未触发）

- `.github/workflows/desktop-build.yml`：`macos-latest` 与 `windows-latest` 矩阵，执行 `npm ci`、`npm test`、`npm run build`、`npm run dist:mac` / `dist:win`，上传 zip artifact；设置 `CSC_IDENTITY_AUTO_DISCOVERY=false` 避免未签名证书问题。
- 本阶段未 commit / push / 创建 PR，**未触发任何远端 CI**。

## 第一阶段未完成 / 留待后续

1. **Wogg 真实协议**：玩偶哥哥 HTML 搜索/详情/云盘链接解析与选集装配（当前为 `PlaceholderWoggService`，界面明确提示尚未接入）。
2. **夸克 / 阿里云盘 / UC 真实 provider**：公开分享列表与播放地址解析的真实实现；只读、无登录/转存/删除；不接触真实 Cookie/token。当前只固定了 `CloudDriveShareProvider` 等契约与类型。
3. **libmpv 播放引擎**：未接入；MKV/ASS/FLV/AVI/TS/WebM、外挂字幕、ASS 渲染、音轨切换均不可用且界面明确标注。本机两次尝试 `brew install mpv` 均因 Homebrew 缓存下载重命名失败未安装成功，因此外部 mpv 解码也未实际验证；后续实现 `PlaybackEngine` 的 mpv 引擎与分发二进制/许可处理。
4. **完整配置导入与 SwiftUI 交互 parity**：本地 JSON 文件选择导入、云盘登录 sheet、完整真实源兼容矩阵展示、弹幕/字幕控制等尚未迁移。
5. **Windows 实际运行验证**：Windows 构建配置已准备，但本机 macOS 未执行 Windows 构建/启动；未推送触发 CI。
6. **发布工程**：代码签名、公证、自动更新、安装包类型（DMG/NSIS）未做；当前仅未签名 zip / app 目录。
7. **Item 76 整体**：本报告只代表第一阶段（共享 Core + 核心桌面界面 + HTML5 真实播放 + Mac 构建验证），不代表整个 Item 76 完成。
