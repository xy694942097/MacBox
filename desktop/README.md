# MacBox Desktop（Item 76 第三阶段性实现）

Electron + React + TypeScript 桌面版：在原有 SwiftUI 原型基础上迁移跨平台共享 TypeScript Core，并已接入第一阶段真实 CMS 浏览/搜索/详情/选集/播放、第二阶段 Wogg 详情/选集与夸克/阿里云盘/UC 官方公开分享解析，以及第三阶段配置持久化/多仓分组/侧栏筛选排序隐藏恢复/默认选择与 0 兼容警告/播放控制/外观主题色 parity。原有 SwiftUI 源码保留在仓库根目录作为协议与交互参考；本目录不替代、也不删除旧版。

> 状态边界：这是 Item 76 的**阶段性实现**，不是整个 Item 76 完成。Wogg 当前网络遇到 Cloudflare 403 与夸克真实链路在本机受 `/etc/hosts` 限制均保持现状、未重试/未绕过；libmpv 原生播放、Windows 真机验证与签名发布等仍留待后续。

## 技术选型

- Electron `45.8.2`（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`）
- `electron-vite 6` + Vite 8 + React 19 + TypeScript 5.9
- `hls.js 1.7.4`（HTML5 Video 播放 HLS）
- `electron-builder 26`（macOS zip / Windows x64 zip 配置）
- `vitest 5`（共享 Core 单元测试，67 个通过；另 1 个真实网络测试默认跳过）

## 目录结构

```
desktop/
  src/
    core/                      纯 TypeScript 共享核心（不依赖 Electron / React / DOM）
      tvbox.ts                 TVBox JSON/JSONC/base64 解码、配置解析、保守站点分类
      multiRepo.ts             FongMi/影视仓多仓解析与递归加载（深度限制、循环检测、失败隔离）
      cmsRequestBuilder.ts     CMS ac=list/videolist/detail 请求构造（保留额外参数）
      cmsParsing.ts            CMS 分类/列表/搜索/详情/选集容错解析
      cmsClient.ts             CMSClient + RemoteConfigService（注入 HttpClient）
      media.ts                 MediaURLResolver 与 MP4/M3U8 分类
      cloudDrive.ts            夸克/阿里云盘/UC provider 稳定接口与共享类型
      shareCloudCore.ts        Quark/UC 公开分享协议核心、严格查询编码与会话/错误处理
      quarkClient.ts           夸克公开分享只读客户端
      ucClient.ts              UC 公开分享只读客户端
      aliyunClient.ts          阿里云盘公开分享只读客户端
      wogg.ts                  Wogg HTML 搜索/详情解析、wogg:// 选集与云盘解析
      redaction.ts             异常消息中的 token/Cookie/签名 URL 脱敏
      looseJson.ts             未知 JSON 值的安全读取辅助
      defaultSources.json      预置公开源（三个 CMS 源 + 玩偶哥哥 Wogg）
      sourceLibrary.ts         纯逻辑站点库：偏好、筛选/排序/多仓分组、隐藏链、默认选择解析
      http.ts                  HttpClient 接口与带超时/大小上限的 fetch 实现
    shared/ipc.ts              主进程 / preload / renderer 共享的受限类型化 IPC 契约
    main/
      index.ts                 创建窗口、CSP/权限/导航限制、生命周期
      ipc.ts                   白名单 IPC handler、参数校验、站点解析、CMS/Wogg/播放解析
      store.ts                 state.json 持久化、预置源自动加载、远程/本地/多仓配置、偏好与损坏备份恢复
    preload/index.ts           contextBridge 暴露窄接口 window.macbox（不暴露 ipcRenderer/Node）
    renderer/src/
      App.tsx                  站点/浏览/搜索/详情/播放状态编排
      components/              Sidebar（多仓/筛选/排序/隐藏/外观）/ BrowseView / DetailView / PlayerView / ConfigModal
      playback/
        PlaybackEngine.ts      播放引擎抽象与能力声明
        Html5PlaybackEngine.ts HTML5 video + hls.js 实现
  tests/                       共享 Core 单元测试（含默认跳过的真实网络测试）
  scripts/verify-real-playback.mjs  第一阶段/第三阶段真实 CMS 核心播放与控制验证脚本
  scripts/verify-phase3.mjs    第三阶段配置持久化、偏好与失败恢复冒烟脚本
  docs/playback-engine.md      播放引擎选择与 libmpv/mpv 路线调研、验证记录
  docs/bounded-cache.md        有界本地缓存（Item 85）：范围、上限、TTL、LRU、来源隔离与清理
  docs/phase1-verification.md  第一阶段验证证据
  docs/phase2-verification.md  第二阶段验证证据与限制
  docs/phase3-verification.md  第三阶段验证证据与剩余事项
  artifacts/                   本地验证证据（截图、JSON；已 gitignore）
```

## 安全边界

- Renderer 启用 `contextIsolation`、禁用 `nodeIntegration`、开启 `sandbox`；不暴露 `ipcRenderer`、任意 Node/文件/Shell 能力。
- Preload 只暴露固定白名单方法（`bootstrap`、远程/本地配置导入、配置增删/刷新/启用、偏好更新、站点选择、CMS 分类/列表/搜索/详情、`cmsResolvePlayback`、`cmsPoster`、`cacheStats`、`clearCache`），全部经 `IPC_CHANNELS`。
- Main 校验调用窗口来源与每个参数长度/类型；CMS/云盘请求只接受已保存在 main 状态中的站点 ID 和受支持的 `wogg://` 选集 URL，renderer 不能指定任意请求地址。
- 新增远程配置只允许 HTTP(S) URL，并限制响应大小与超时；远程多仓不允许 `file://`。本地配置仅由用户通过 main 进程原生文件对话框选择（最大 8 MB），本地多仓相对文件由 main 注入的有界读取器读取，Core 保持文件系统无关；绝对本地路径不暴露给 renderer。
- 窗口拒绝新窗口与外部导航（仅显式 http/https 链接交给系统浏览器）；web 权限仅放行播放器舞台 `fullscreen`，其他权限（媒体设备、通知、地理定位等）继续拒绝。
- CSP：`default-src 'self'`，禁止 `object-src`/`frame-src`；图片/媒体/连接只放行 http/https（用于海报与视频流）。开发模式仅为 Vite 热更新脚本放宽 `unsafe-inline`，生产构建保持 `script-src 'self'`。
- 不读取、不输出、不迁移真实 Cookie/token；所有云盘 provider 只调用公开分享只读接口（token/detail/file list/video preview），不包含登录、转存、写入或删除能力；异常、IPC 日志与界面消息经脱敏/截断，界面不展示原始 `wogg://` 或签名播放地址；状态文件不保存 Cookie。

## 迁移核心能力

- **TVBox 配置**：JSON / JSONC（`//`、`/* */`）/ UTF-8 BOM / UTF-16 / FongMi 图片 + 8 位字符 `**` + base64 JSON 包裹解码；保留 CRLF、emoji 变体选择符和字符串内 `//`。
- **站点分类**：与 Swift 版一致的保守分类，明确标注 `csp_`、JAR/DEX、Python、XML、type=2/3/4、缺少/无效 api；`wogg` API 识别为 `woggCloud`。
- **多仓**：`urls`/`repos`/`storeHouse`/`configs`/map/数组/包裹形态、相对地址解析；递归加载支持失败隔离、重复跳过、循环检测和最大深度；桌面端“添加远程配置”会自动展开多仓子配置。
- **CMS（type=1）**：分类、最新/分类列表、搜索、详情（`ac=detail` 失败/空列表/HTML 时回退 `ac=videolist`）、多线路多选集解析、HTML 实体与 HTML 字段清洗；支持 `pageindex`/`recordcount`/`data`/`result`、`JSONP` 等真实站点变体。
- **预置公开源**：首次启动自动加载 `defaultSources.json`（淘片采集、虎牙采集、360采集、玩偶哥哥），无需手工导入 JSON；状态持久化到 `MACBOX_STATE_DIR` 或 `~/Library/Application Support/MacBox/state.json`。
- **配置管理**：支持添加远程 TVBox/多仓地址、导入本地 JSON/本地多仓、启用/停用配置、逐配置/全部刷新、两段确认删除（多仓根同时清理子树）；配置保存到本机状态文件并跨重启自动加载；刷新失败保留缓存站点/子仓库缓存并显示错误，恢复后可刷新清除；损坏状态文件先备份再恢复并提示。
- **站点库与侧栏**：多仓按子仓分组并标注所属多仓、分组折叠、名称/key/域名筛选、可用/全部/不支持/已隐藏过滤与计数、自动/手动/可用排序、手动上下移动、隐藏/恢复站点与仓库；排序、隐藏、折叠、过滤、侧栏折叠与外观偏好均持久化。
- **默认选择与 0 兼容警告**：恢复上次可用站点，否则选首个兼容站点；隐藏/删除后顺延；没有兼容站点时明确警告且不自动选择不支持站点。
- **外观主题**：浅色/深色/跟随系统 + 蓝色/紫罗兰/青绿/琥珀主题色（沿用 SwiftUI 色板），main 同步 `nativeTheme`，跨重启保存。
- **播放控制**：倍速、快退/快进 10 秒、上一集/下一集、音量减/静音/滑块/音量加、全屏进入/退出状态与快捷键（空格、←/→、↑/↓、`[`/`]`、`F`、`Esc` 退出全屏/返回详情）。
- **有界本地缓存（Item 85）**：仅缓存公共 Apple CMS 分类/列表/搜索/详情元数据与经来源 allowlist 校验的海报图片；总字节上限 64 MiB、单条 2 MiB、最多 500 条、元数据 TTL 10 分钟、海报 TTL 24 小时，按来源 SHA-256 隔离、版本化 schema、LRU 淘汰、启动/读写清理、损坏自动恢复、内存索引有界。绝不缓存完整影视、HLS 分片、`cmsResolvePlayback` 临时播放地址、Wogg/云盘数据或 token/cookie/认证响应。详见 [`docs/bounded-cache.md`](docs/bounded-cache.md)。
- **Wogg**：公开 HTML 搜索/详情/云盘链接解析；仅支持搜索模式，不提供分类浏览；Cloudflare 403/访问校验明确报错且不绕过；选集解析夸克/阿里云盘/UC 公开分享并生成 `wogg://` 选集；若仅有不支持的网盘或全部解析失败给出明确错误。
- **云盘公开分享**：`QuarkClient`/`AliyunClient`/`UCClient` 实现 `CloudDriveShareProvider`，支持递归目录解析、可播放预览地址解析、清晰度标签、官方试看提示与网关错误映射；不登录、不转存、不写入、不删除。

## 播放引擎

当前选用 **HTML5 `<video>` + hls.js**，通过 `PlaybackEngine` 接口与界面隔离：

- 支持：直链 MP4/M4V/MOV、HLS（M3U8 via hls.js / 原生 HLS）。
- 明确不支持且不伪装：MKV、FLV、AVI、TS、WebM 等容器；ASS/SSA 等字幕渲染；iframe/HTML 播放页；网页线路在详情页禁用并显示原因。
- 云盘公开分享通常只提供官方试看片段（如阿里云盘约 2 分钟、夸克常见约 121 秒、UC 视文件而定）；界面显示预览限制说明，不宣称完整正片播放。
- libmpv 后续接口与路线调研、实际验证结果见 [`docs/playback-engine.md`](docs/playback-engine.md)。

## 构建与运行

```bash
cd desktop
npm ci
npm test        # 67 个共享 Core 单元测试通过（默认跳过 1 个真实网络测试）
npm run build   # typecheck + electron-vite build 到 out/
npm run package:mac   # 生成 release/mac-arm64/MacBox.app（不安装到 /Applications）
npm run dist:mac      # 生成 macOS zip（electron-builder）
npm run verify:real   # 构建后运行一次真实 CMS 核心播放与控制验证并输出 artifacts/
npm run verify:cache  # 构建后运行一次真实公共 CMS 有界缓存 miss/hit 冒烟
npm run verify:phase3 # 构建后运行一次配置持久化/偏好/失败恢复冒烟并输出 artifacts/
```

可选真实 provider 探测（每个环境只运行一次核心链路，不记录 token/签名 URL）：

```bash
MACBOX_LIVE_PHASE2=1 npx vitest run tests/liveProviders.test.ts
```

环境变量：

- `MACBOX_STATE_DIR`：覆盖状态目录（验证脚本使用临时目录，避免污染本机数据）。
- `MACBOX_DISABLE_AUTO_DEFAULTS=1`：跳过首次启动的预置源写入。
- `MACBOX_EXECUTABLE`：`verify-real-playback.mjs` 用于指定已打包的 MacBox 可执行文件进行启动验证。
- `MACBOX_LIVE_PHASE2=1`：显式开启 `tests/liveProviders.test.ts` 的真实公开分享探测。

CI：`.github/workflows/desktop-build.yml` 配置了 `macos-latest` 与 `windows-latest` 的依赖安装、单测、构建、zip 打包与 artifact 上传；尚未推送或触发远端 CI。

## 验证记录

- 第一阶段：见 [`docs/phase1-verification.md`](docs/phase1-verification.md)。
- 第二阶段：见 [`docs/phase2-verification.md`](docs/phase2-verification.md)（含 Wogg 403、夸克本机 hosts 限制、阿里云盘/UC 真实链路、Mac 构建与启动冒烟证据）。
- 第三阶段：见 [`docs/phase3-verification.md`](docs/phase3-verification.md)（含配置持久化/失败恢复 smoke、0 兼容警告、真实 CMS 播放控制与全屏、Mac 打包 `0.3.0-phase3` 启动冒烟）。

## 已知限制 / 后续阶段

- Wogg 源站当前网络返回 Cloudflare 403，未绕过；夸克真实公开分享链路受本机 `/etc/hosts` 限制；需在允许的环境复测。
- 未实现云盘登录、转存、写入、删除；不读取/输出真实 Cookie/token。公开预览有时长与清晰度限制。
- 未接入 libmpv，MKV/ASS/FLV 等格式当前明确不支持；无外挂字幕/弹幕/音轨切换 UI。
- 未实现云盘登录 sheet、完整真实源兼容矩阵页面等剩余边缘交互；上一集/下一集在本次真实单集主流程中仅验证了单集禁用状态。
- Windows 尚未在本机实际运行验证；CI 构建配置已准备但未推送触发。
- 未做代码签名、公证与自动发布；旧版 SwiftUI 与 `MacBox.xcodeproj` 保持原样。
