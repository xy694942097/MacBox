# MacBox Desktop（Item 76 第三阶段性实现）

Electron + React + TypeScript 桌面版：在原有 SwiftUI 原型基础上迁移跨平台共享 TypeScript Core，并已接入第一阶段真实 CMS 浏览/搜索/详情/选集/播放、第二阶段 Wogg 详情/选集与夸克/阿里云盘/UC 官方公开分享解析、第三阶段配置持久化/多仓分组/侧栏筛选排序隐藏恢复/默认选择与 0 兼容警告/播放控制/外观主题色 parity，以及 Item 89/94 的夸克官方扫码登录 Core + 主进程安全存储 + 受限 IPC 协议层 + 最小登录 sheet（顶部“云盘登录”入口、夸克官方二维码本地渲染、等待/已扫码/过期/刷新/取消/错误/退出登录）。原有 SwiftUI 源码保留在仓库根目录作为协议与交互参考；本目录不替代、也不删除旧版。

> 状态边界：这是 Item 76 的**阶段性实现**，不是整个 Item 76 完成。Wogg 当前网络遇到 Cloudflare 403 未绕过；libmpv 原生播放、Windows 真机验证与签名发布等仍留待后续。

## 虎牙直播

已有配置中 `type=3`、`api=./libs/js/drpy2.min.js`、`ext=./libs/js/虎牙直播.js` 的站点使用内置 TypeScript 适配器。启动时会重新识别旧条目。它与预置的「虎牙采集」点播站分开，不执行远程 JS 或 JAR。

支持热门房间、六个分类、分页、详情与「在虎牙官网观看」。仅对免费开播房间提供可选的应用内 HLS 尝试。列表使用虎牙网页 LiveList，详情和点击播放时分别读取 profileRoom。只使用响应自带的虎牙 HLS 地址并升级为 HTTPS，原样保留查询串。临时地址不进入详情或应用缓存。无 HLS、访问受限或仅有 FLV 时请使用[官方观看方式](https://help.huya.com/153)。

2026-12-21 的隔离 Electron 实测中，英雄联盟分类返回 120 个房间，房间 518518 的主清单返回 200，下游 CDN 返回 403，未成功起播。网页接口可能调整。参考了 [Simple Live 的虎牙适配器](https://github.com/xiaoyaocz/dart_simple_live/blob/master/simple_live_core/lib/src/huya_site.dart)（[GPL-3.0](https://github.com/xiaoyaocz/dart_simple_live/blob/master/LICENSE)）的分类和房间模型，独立实现，未移植其播放授权逻辑或引入依赖。

## 技术选型

- Electron `45.8.2`（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`）
- `electron-vite 6` + Vite 8 + React 19 + TypeScript 5.9
- `hls.js 1.7.4`（HTML5 Video 播放 HLS）
- `qrcode 1.5.4`（MIT，renderer 本地把瞬时官方登录 URL 渲染为 PNG data URL 二维码；不落盘、不展示原始内容）
- `electron-builder 26`（macOS zip / Windows x64 zip 配置）
- `vitest 5`（共享 Core 单元测试；真实网络用例默认跳过）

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
      credentialStore.ts       凭据存储抽象与仅测试用内存实现（不落盘）
      quarkAuth.ts             夸克官方扫码登录（旧 Swift 协议移植，隔离 Cookie Jar）
      shareCloudCore.ts        Quark/UC 公开分享协议核心、严格查询编码与会话/错误处理
      quarkClient.ts           夸克公开分享只读客户端
      ucClient.ts              UC 公开分享只读客户端
      aliyunClient.ts          阿里云盘公开分享只读客户端
      wogg.ts                  Wogg HTML 搜索/详情解析、wogg:// 选集与云盘解析
      redaction.ts             异常消息中的 token/Cookie/签名 URL 脱敏
      looseJson.ts             未知 JSON 值的安全读取辅助
      defaultSources.json      预置仓配置（三个 CMS 源 + 玩偶哥哥 Wogg 源）
      sourceLibrary.ts         纯逻辑站点库：偏好、筛选/排序/多仓分组、隐藏链、默认选择解析
      http.ts                  HttpClient 接口与带超时/大小上限的 fetch 实现
    shared/ipc.ts              主进程 / preload / renderer 共享的受限类型化 IPC 契约
    shared/cloudLogin.ts       云盘登录 UI 纯辅助（倒计时、保存时间、状态徽标、二维码图片 URL 校验）
    shared/qrCode.ts           本地登录二维码 PNG data URL 渲染（qrcode，瞬时内容不落盘）
    main/
      index.ts                 创建窗口、CSP/权限/导航限制、生命周期
      ipc.ts                   白名单 IPC handler、参数校验、站点解析、CMS/Wogg/播放解析、夸克登录 IPC
      cloudAuth.ts             云盘登录会话协调与 renderer 视图脱敏（不返回 token/cookie）
      secureCredentialStore.ts 系统安全存储（safeStorage 加密文件 0600，拒绝明文回退）
      store.ts                 desktop-state.json 持久化、旧状态迁移、预置仓自动加载、远程/本地/多仓配置、偏好与损坏备份恢复
    preload/index.ts           contextBridge 暴露窄接口 window.macbox（不暴露 ipcRenderer/Node）
    renderer/src/
      App.tsx                  站点/浏览/搜索/详情/播放状态编排
      components/              Sidebar（多仓/筛选/排序/隐藏/外观）/ BrowseView / DetailView / PlayerView / ConfigModal / CloudLoginModal（夸克扫码登录 sheet 与状态/错误/退出）
      playback/
        PlaybackEngine.ts      播放引擎抽象与能力声明
        Html5PlaybackEngine.ts HTML5 video + hls.js 实现
  tests/                       共享 Core 单元测试（含默认跳过的真实网络测试）
  scripts/verify-real-playback.mjs  第一阶段/第三阶段真实 CMS 核心播放与控制验证脚本
  scripts/verify-phase3.mjs    第三阶段配置持久化、偏好与失败恢复冒烟脚本
  scripts/verify-cloud-login-ui.mjs 夸克登录 sheet UI 冒烟脚本（运行时 IPC fixture，仅验证界面状态，不发起真实登录）
  docs/playback-engine.md      播放引擎选择与 libmpv/mpv 路线调研、验证记录
  docs/bounded-cache.md        有界本地缓存（Item 85）：范围、上限、TTL、LRU、来源隔离与清理
  docs/phase1-verification.md  第一阶段验证证据
  docs/phase2-verification.md  第二阶段验证证据与限制
  docs/phase3-verification.md  第三阶段验证证据与剩余事项
  artifacts/                   本地验证证据（截图、JSON；已 gitignore）
```

## 安全边界

- Renderer 启用 `contextIsolation`、禁用 `nodeIntegration`、开启 `sandbox`；不暴露 `ipcRenderer`、任意 Node/文件/Shell 能力。
- Preload 只暴露固定白名单方法（`bootstrap`、远程/本地配置导入、配置增删/刷新/启用、偏好更新、站点选择、CMS 分类/列表/搜索/详情、`cmsResolvePlayback`、`cmsPoster`、`danmakuLoad`/`danmakuCancel`、`cacheStats`、`clearCache`、`cloudAuthStatus`、夸克二维码开始/轮询/取消/退出），全部经 `IPC_CHANNELS`。
- Main 校验调用窗口来源与每个参数长度/类型；CMS/云盘请求只接受已保存在 main 状态中的站点 ID 和受支持的 `wogg://` 选集 URL，renderer 不能指定任意请求地址。
- 新增远程配置只允许 HTTP(S) URL，并限制响应大小与超时；远程多仓不允许 `file://`。本地配置仅由用户通过 main 进程原生文件对话框选择（最大 8 MB），本地多仓相对文件由 main 注入的有界读取器读取，Core 保持文件系统无关；绝对本地路径不暴露给 renderer。
- 窗口拒绝新窗口与外部导航（仅显式 http/https 链接交给系统浏览器）；web 权限仅放行播放器舞台 `fullscreen`，其他权限（媒体设备、通知、地理定位等）继续拒绝。
- CSP：`default-src 'self'`，禁止 `object-src`/`frame-src`；图片/媒体/连接只放行 http/https（用于海报与视频流）。开发模式仅为 Vite 热更新脚本放宽 `unsafe-inline`，生产构建保持 `script-src 'self'`。
- 公开分享 provider 仍只调用匿名只读接口（token/detail/file list/video preview）；登录能力仅使用夸克官方 Web 登录协议，不绕过登录/试看/付费/访问限制，不使用第三方 token 代理。
- 云盘凭据只由主进程通过 Electron `safeStorage` 加密后写入状态目录下 `credentials/*.bin`（目录 0700、文件 0600）；`safeStorage` 不可用时拒绝读写、绝不回退明文；renderer/日志/Orca 消息不会收到 token/cookie，界面只拿到瞬时二维码展示数据（`loginURL`）与脱敏状态；`desktop-state.json` 不保存凭据；异常、IPC 日志与界面消息经脱敏/截断，界面不展示原始 `wogg://` 或签名播放地址。
- 不包含保存到本人网盘、转存、写入、上传或删除云盘文件的实现或可执行 IPC；公开分享完整播放仍需用户在官方客户端保存到本人网盘并单独确认。

## 迁移核心能力

- **TVBox 配置**：JSON / JSONC（`//`、`/* */`）/ UTF-8 BOM / UTF-16 / FongMi 图片 + 8 位字符 `**` + base64 JSON 包裹解码；保留 CRLF、emoji 变体选择符和字符串内 `//`。
- **站点分类**：与 Swift 版一致的保守分类，明确标注 `csp_`、JAR/DEX、Python、XML、type=2/3/4、缺少/无效 api；`wogg` API 识别为 `woggCloud`。
- **多仓**：`urls`/`repos`/`storeHouse`/`configs`/map/数组/包裹形态、相对地址解析；递归加载支持失败隔离、重复跳过、循环检测和最大深度；桌面端“添加远程配置”会自动展开多仓子配置。
- **CMS（type=1）**：分类、最新/分类列表、搜索、详情（`ac=detail` 失败/空列表/HTML 时回退 `ac=videolist`）、多线路多选集解析、HTML 实体与 HTML 字段清洗；支持 `pageindex`/`recordcount`/`data`/`result`、`JSONP` 等真实站点变体。
- **预置仓**：首次启动自动加载 `defaultSources.json`（淘片采集、虎牙采集、360采集、玩偶哥哥四个源），无需手工导入 JSON；状态持久化到 `MACBOX_STATE_DIR` 或 `~/Library/Application Support/MacBox/desktop-state.json`。
- **配置管理**：支持添加远程 TVBox/多仓地址、导入本地 JSON/本地多仓、启用/停用配置、逐配置/全部刷新、两段确认删除（多仓根同时清理子树）；刷新失败保留缓存站点/子仓库缓存并显示错误，恢复后可刷新清除。
- **本地持久化协议**：仓和源配置、仓别名、搜索范围、搜索历史、播放记录、续播进度及全部偏好写入 `desktop-state.json`；首次启动自动迁移旧 Electron `state.json` 且不改写旧文件，替换 App 后继续复用。字段、原子写入、损坏备份与版本规则见 [`docs/local-persistence.md`](docs/local-persistence.md)。
- **仓内搜索（Item 109/120）**：一个远程或本地配置 URL 是一个**仓**，其 TVBox `sites[]` 条目是**源**。搜索默认聚合当前仓全部支持搜索的可用源，也可勾选一个或多个源；不会跨仓搜索。切换仓会清空旧仓的源选择并回退到新仓全部源；失效选择同样回退到当前仓全部源。主进程独立校验当前仓，结果保留仓别名和源名称，单源失败不影响其他源。配置别名始终是整仓别名。
- **站点库与侧栏**：多仓按子仓分组并标注所属多仓、分组折叠、名称/key/域名筛选、可用/全部/不支持/已隐藏过滤与计数、自动/手动/可用排序、手动上下移动、隐藏/恢复站点与仓库；排序、隐藏、折叠、过滤、侧栏折叠与外观偏好均持久化。
- **默认选择与 0 兼容警告**：恢复上次可用站点，否则选首个兼容站点；隐藏/删除后顺延；没有兼容站点时明确警告且不自动选择不支持站点。
- **外观主题**：浅色/深色/跟随系统 + 蓝色/紫罗兰/青绿/琥珀主题色（沿用 SwiftUI 色板），main 同步 `nativeTheme`，跨重启保存。
- **播放控制**：倍速、快退/快进 10 秒、上一集/下一集、音量减/静音/滑块/音量加、全屏进入/退出状态与快捷键（空格、←/→、↑/↓、`[`/`]`、`D` 弹幕、`F`、`Esc` 退出全屏/返回详情）。
- **内置弹幕（Item 124）**：默认使用 Bilibili 公开只读接口，自动按影片/季/集匹配；Canvas 以媒体时间渲染，支持开关、速度、字号、不透明度、显示区域和关键词重匹配。无需登录、密钥或手填源地址；公开源限流时不影响视频。详见 [`docs/danmaku.md`](docs/danmaku.md)。
- **有界本地缓存（Item 85）**：仅缓存公共 Apple CMS 分类/列表/搜索/详情元数据与经来源 allowlist 校验的海报图片；总字节上限 64 MiB、单条 2 MiB、最多 500 条、元数据 TTL 10 分钟、海报 TTL 24 小时，按来源 SHA-256 隔离、版本化 schema、LRU 淘汰、启动/读写清理、损坏自动恢复、内存索引有界。绝不缓存完整影视、HLS 分片、`cmsResolvePlayback` 临时播放地址、Wogg/云盘数据或 token/cookie/认证响应。详见 [`docs/bounded-cache.md`](docs/bounded-cache.md)。
- **Wogg**：公开 HTML 搜索/详情/云盘链接解析；仅支持搜索模式，不提供分类浏览；Cloudflare 403/访问校验明确报错且不绕过；选集解析夸克/阿里云盘/UC 公开分享并生成 `wogg://` 选集；若仅有不支持的网盘或全部解析失败给出明确错误。
- **云盘公开分享**：`QuarkClient`/`AliyunClient`/`UCClient` 实现 `CloudDriveShareProvider`，支持递归目录解析、可播放预览地址解析、清晰度标签、官方试看提示与网关错误映射；公开分享解析本身保持匿名只读，不转存、不写入、不删除；应用另有顶部“云盘登录”官方扫码入口。
- **云盘登录（Item 89/94 夸克部分）**：
  - 顶部“云盘登录”按钮打开最小登录 sheet；夸克官方登录 URL 仅在本机临时渲染成二维码（`qrcode` PNG data URL），轮询等待/已扫码/已授权，支持刷新、过期、取消、错误重试与退出登录；成功后只刷新脱敏登录状态，界面与日志不出现 token/cookie；凭证沿用主进程 `safeStorage` 加密存储；
  - 夸克官方扫码登录从旧 Swift 协议移植（首页预置、二维码 token、轮询、服务票据交换、`__pus→__puus` 补全、根目录校验、隔离 Cookie Jar 与重定向 Cookie 捕获），扫码会话只写入系统安全存储；
  - 公开分享完整播放需保存到本人网盘（写入/配额），本应用不执行任何保存/写入/删除；详情页云盘提示同步说明登录不会绕过官方试看/时长限制。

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
npm test        # 共享 Core 单元测试（默认跳过真实网络测试）
npm run build   # typecheck + electron-vite build 到 out/
npm run package:mac   # 生成 release/mac-arm64/MacBox.app（不安装到 /Applications）
npm run dist:mac      # 生成 macOS zip（electron-builder）
npm run verify:real   # 构建后运行一次真实 CMS 核心播放与控制验证并输出 artifacts/
npm run verify:cache  # 构建后运行一次真实公共 CMS 有界缓存 miss/hit 冒烟
npm run verify:phase3 # 构建后运行一次配置持久化/偏好/失败恢复冒烟并输出 artifacts/
npm run verify:cloud-login # 构建后运行一次夸克登录 UI 冒烟（运行时 IPC fixture，不触发真实登录）
npm run verify:item120  # 构建后运行本地真实 Electron 单仓多源搜索与切仓限制冒烟
npm run verify:danmaku  # 真实 CMS 播放 + Bilibili 公开弹幕的出现/暂停/seek/切集验证
```

可选真实 provider 探测（每个环境只运行一次核心链路，不记录 token/签名 URL）：

```bash
MACBOX_LIVE_PHASE2=1 npx vitest run tests/liveProviders.test.ts
```

环境变量：

- `MACBOX_STATE_DIR`：覆盖状态目录（验证脚本使用临时目录，避免污染本机数据）。
- `MACBOX_DISABLE_AUTO_DEFAULTS=1`：跳过首次启动的预置仓写入。
- `MACBOX_EXECUTABLE`：`verify-real-playback.mjs` 用于指定已打包的 MacBox 可执行文件进行启动验证。
- `MACBOX_LIVE_PHASE2=1`：显式开启 `tests/liveProviders.test.ts` 的真实公开分享探测。

CI：`.github/workflows/desktop-build.yml` 配置了 `macos-latest` 与 `windows-latest` 的依赖安装、单测、构建、zip 打包与 artifact 上传；尚未推送或触发远端 CI。

## 验证记录

- 第一阶段：见 [`docs/phase1-verification.md`](docs/phase1-verification.md)。
- 第二阶段：见 [`docs/phase2-verification.md`](docs/phase2-verification.md)（含 Wogg 403、夸克本机 hosts 限制、阿里云盘/UC 真实链路、Mac 构建与启动冒烟证据）。
- 第三阶段：见 [`docs/phase3-verification.md`](docs/phase3-verification.md)（含配置持久化/失败恢复 smoke、0 兼容警告、真实 CMS 播放控制与全屏、Mac 打包 `0.3.0-phase3` 启动冒烟）。
- Item 89/94（夸克）：`desktop/tests/cloudAuth.test.ts`、`cloudAuthManager.test.ts`、`mainSecureStore.test.ts`、`cloudLoginUi.test.ts` 与 `desktop/scripts/verify-cloud-login-ui.mjs` 覆盖登录 sheet、二维码 PNG 渲染与等待/过期/刷新/已扫码/已授权/退出/取消/错误状态（smoke 使用运行时 IPC fixture，不发起真实登录）；真实扫码验证沿用 2026-12-21 隔离环境证据，详见 [`docs/research/item89-quark-official-qr-login.md`](../docs/research/item89-quark-official-qr-login.md)。

## 已知限制 / 后续阶段

- Wogg 源站当前网络返回 Cloudflare 403，未绕过；夸克公开分享预览时长限制登录不会绕过。
- 夸克登录 sheet/二维码展示/状态与退出已接入并通过 fixture UI 冒烟；真实扫码登录、根目录只读校验与 safeStorage 跨进程持久化已于 2026-12-21 在隔离状态目录验证并清理临时凭证。
- 阿里云盘官方 QR/本人网盘/转存相关实现仍在后续阶段，未纳入本次合入；本应用不执行保存到本人网盘、转存、写入、上传或删除。公开分享预览有时长与清晰度限制；登录不会绕过该限制。
- 未接入 libmpv，MKV/ASS/FLV 等格式当前明确不支持；无外挂字幕/音轨切换 UI。
- 未实现完整真实源兼容矩阵页面等剩余边缘交互；上一集/下一集在本次真实单集主流程中仅验证了单集禁用状态。
- Windows 尚未在本机实际运行验证；CI 构建配置已准备但未推送触发。
- 未做代码签名、公证与自动发布；旧版 SwiftUI 与 `MacBox.xcodeproj` 保持原样。
