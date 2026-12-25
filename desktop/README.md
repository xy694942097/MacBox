# MacBox Desktop（Item 76 第三阶段性实现）

Electron + React + TypeScript 桌面版：共享 TypeScript Core 支持真实 CMS 浏览/搜索/详情/选集/播放、Wogg 详情/选集与夸克/阿里云盘/UC 官方公开分享解析、配置持久化/多仓分组/侧栏筛选排序隐藏恢复/默认选择与 0 兼容警告/播放控制/外观主题色，以及夸克/阿里云盘官方扫码登录 Core + 主进程安全存储 + 受限 IPC 协议层 + 最小登录 sheet（顶部“云盘登录”入口、官方二维码本地渲染、等待/已扫码/过期/刷新/取消/错误/退出登录）。

> 状态边界：这是持续迭代中的桌面实现。Wogg 当前网络遇到 Cloudflare 403 未绕过；libmpv 原生播放、Windows 真机验证与签名发布等仍留待后续。

## TVBox type=3 JavaScript Spider（Item 123）

`type=3` 且自身 `api` 指向 `.js` 的站点由主进程 QuickJS/WASM 沙箱运行；`csp_` key 不会覆盖真实 `.js` API 的识别，根级 `spider` JAR 也不会误伤这些条目。`csp_` Android/Java 与 `.py` Python 来源分别使用独立受限 helper，三类 Spider 都需要逐源明确授权；Python 的生产平台边界见下节。原生虎牙和 Wogg 适配器保持原路径。

- **逐源明确授权**：导入后所有 JS Spider 默认停用，不参与默认源、聚合搜索或仓内勾选搜索。侧栏「启」和浏览页「明确启用此源」会展示远程代码风险提示；只有授权后 main 才允许下载该源脚本。停用同时撤销选择与搜索资格，授权状态跨重启保存。
- **当前协议子集**：普通全局脚本与 ES module；`init` 和 `home` / `homeVod` / `category` / `search` / `detail` / `play` 六类模型方法，其中后六者可同步返回或返回 Promise，main 会等待结果并传播 Promise 拒绝，并复用现有 CMS 分类、列表、详情、选集与缓存模型。提供有界 `req`、文本 `fetch`、`http.get/post(...).json()/text()`、基础 drpy2 Cheerio `pdfh/pdfa/pd`、字符串和同步定时器兼容层。完整浏览器事件循环和全部 drpy2 扩展 API 尚不支持。
- **首页与空页面**：JS Spider 源没有 `homeVod()`、`homeVod()` 返回 `{}` 或首页列表为空时，main 自动改取第一个真实分类的第一页，并在结果上附带 `fallbackCategory` 导航提示（仅 main 进程生成，不写入上游条目或缓存）；浏览页选中该分类、隐藏「全部」、翻页停留在同一分类，并显示「该源没有首页列表」。分类或列表请求失败显示原因和重试按钮，不会被当作空列表；分类、搜索为空时只提供真实可用的下一步（查看最新内容、搜索此源、本机搜索历史与当前分类名），不生成推荐或热词，不跨源填充。真实 Electron 隔离验收：`npm run verify:discovery`。
- **依赖边界**：支持远程 HTTP(S) 相对模块、限制在已导入配置目录内的本地依赖，以及 `assets://js/lib/` 与 `assets://js/vendor/` 下固定的 `cheerio.min.js`、`crypto-js.js` 内置兼容资产。不会静默改下第三方脚本，也不会把缺失的远程依赖替换为内置副本；未登记的 `assets://` 依赖会明确失败。本地 realpath 与路径包含校验共同阻止目录逃逸。
- **资源限制**：每次操作使用全新 runtime/context，默认 25 秒、64 MiB QuickJS 堆、1 MiB 栈；另有独立 WASM 内存硬上限，覆盖 QuickJS 不计入堆限制的 `ArrayBuffer` 后备存储。单次最多 16 个请求，单响应 2 MiB、聚合响应 10 MiB；脚本数量/大小和返回值也有上限。HTTP 流达到上限即取消，不先分配完整响应。
- **能力与播放边界**：guest 没有 Node、process、Buffer、文件系统、Shell、IPC 或云盘凭据对象；console 仅是无输出兼容层。网络桥和模块下载只允许公网 HTTP(S) 地址，拒绝 localhost、`.local`、回环、私网、链路本地、保留地址及 IPv4-mapped 私网地址；应用内网络桥使用代理感知的 Chromium 网络栈并遵循会话代理，直连仍校验目标地址。重定向最多 5 跳并逐跳重新校验。网络桥仅允许 GET/POST，拒绝 URL 凭据和危险请求头，响应不向 guest 暴露 `Set-Cookie`。播放支持 `playUrl` 前缀与 `parse=1` / `jx=1` 的隔离网页嗅探，直链仍按现有媒体格式能力校验；只转发白名单安全媒体请求头，拒绝 Cookie、Authorization 等凭据头。`json:` / `parse:` 指定的外部解析服务仍明确拒绝，不绕过登录、DRM、Cloudflare、付费或访问控制。

验证：`tests/jsSpider.test.ts` 使用脱敏 fixture 覆盖模型映射、Promise 解决/拒绝、ES module/drpy2 初始化、内置资产、HTTP 包装、CSS helper、网页嗅探与安全播放请求头、Node/文件隔离、死循环、QuickJS 堆与 WASM 后备存储上限、请求/响应上限、本地路径逃逸和播放拒绝；`tests/statePersistence.test.ts` 覆盖逐源授权持久化与搜索排除。默认测试不执行远程脚本。

`MACBOX_LIVE_SPIDER=1 npx vitest run tests/jsSpiderLive.test.ts` 是显式联网用例，固定公开配置/规则提交，只输出数量，不输出凭据、播放地址或正文。它仍是单条 JS 规则探测，不代表所有第三方规则可用。跨 CMS、云盘公开预览、原生直播及三类 Spider 的固定真实播放验收使用 [`docs/source-test-matrix.md`](docs/source-test-matrix.md) 中的内置测试集。

## Python Spider 平台边界

`.py` Spider 的生产运行当前仅支持 macOS：主进程要求系统 `/usr/bin/sandbox-exec` 和 Python 3.9+，非 macOS 会明确拒绝执行，不会退化为无沙箱运行。`scripts/build-py-helper.mjs` 只检查 helper 源码语法，其固定的第三方 bundle 只包含面向 macOS CPython 3.9 的 universal2 wheels；非 CPython 3.9 解释器不安装该 bundle，使用 helper 自带 shim。Windows 打包配置会复制 helper 源码资源，但这不表示 Windows Python helper 已完整支持。详细协议、依赖和沙箱边界见 [`py-helper/README.md`](py-helper/README.md)。

## 虎牙直播

已有配置中 `type=3`、`api` 指向 `drpy2.min.js`、`ext` 指向 `虎牙直播.js` / `虎牙.js` 的站点使用内置 TypeScript 适配器，启动时会重新识别旧条目。它与预置的「虎牙采集」点播站分开，不执行远程 JS 或 JAR。

详情页保留「在虎牙官网观看」外链入口，应用内播放失败时也会提示该入口。

技术路线与 Box 一致：源负责找流，点击播放时才动态解析地址，再按协议交给播放层。

- 列表：虎牙网页 LiveList，11 个分类 + 分页；搜索走虎牙公开搜索接口。原生适配器自带搜索，因此不受规则自身 `searchable` 标记影响。
- 详情：`profileRoom`，仅保留免费且开播中的房间；付费/一起看 VIP 房间直接拒绝。
- 线路：把 `stream.hls.multiLine` 与 `stream.flv.multiLine` 的每条 CDN 线路各映射为一个「选集」，地址原样保留查询串并升级 HTTPS，不进入详情或缓存。HLS 线路排在前面，非 TX 的 HLS 优先。
- 播放：HLS 走 `hls.js`，HTTP-FLV 走 `mpegts.js`（Apache-2.0）转封装到 MSE。
- 直播控制：隐藏进度条、快进快退与倍速，只保留播放/暂停、音量、全屏、换线与刷新。
- 失败恢复：出错或直播流提前结束时，先重新解析当前线路的临时地址，连续失败再换下一条线路，线路耗尽回到第一条；总次数有上限，实际播放恢复后重置预算。

不实现签名：不重算 `wsSecret`/`wsTime`，不把 FLV 地址改写成 HLS，也不绕过登录、付费、地域或防盗链。

2026-12-22 隔离 Electron 实测（真实虎牙房间，短时起播，未下载或再分发内容）：

| 项目 | 结果 |
|---|---|
| 列表 / 分类 | 英雄联盟分类返回 120 个房间，11 个分类可用 |
| 搜索「姿态」 | 返回 6 个房间，全部命中关键词 |
| HLS 起播 | 火山线路 1280×720，12 秒内 11 个采样在播，最长连续解码推进 5 秒 |
| HLS 间歇 403 | 阿里线路首次 403，自动重新解析并切到火山线路后恢复 |
| FLV 起播 | 阿里线路 2560×1440 可解码，但约 2.5 秒后服务端结束响应 |
| 直播 UI | 直播标记存在，无进度条、无倍速 |

已知限制：虎牙接口返回的 FLV 直链不是可持续直播流——服务端在约 0.4–0.5 秒内发完 0.5–2.3 MB 后结束 chunked 响应，所以 FLV 线路只能起播约 2 秒；可持续观看请用 HLS 线路。CDN 会间歇性返回 403（HLS 清单、level 与 FLV 均有），依赖上面的自动重试与换线恢复。网页接口可能调整。

参考了 [Simple Live 的虎牙适配器](https://github.com/xiaoyaocz/dart_simple_live/blob/master/simple_live_core/lib/src/huya_site.dart)（[GPL-3.0](https://github.com/xiaoyaocz/dart_simple_live/blob/master/LICENSE)）的分类和房间模型，独立实现，未移植其播放授权逻辑或引入依赖。

CDN 403 的实测数据、最终树冒烟失败的排查过程，以及足球源（企鹅体育、88看球）可用性测试记录在 [`docs/research/huya-live-cdn-and-football-sources.md`](../docs/research/huya-live-cdn-and-football-sources.md)。

## 技术选型

- Electron `45.8.2`（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`）
- `electron-vite 6` + Vite 8 + React 19 + TypeScript 5.9
- `hls.js 1.7.4`（HTML5 Video 播放 HLS）
- `mpegts.js 1.8.2`（HTTP-FLV 转封装到 MSE，Apache-2.0）
- `qrcode 1.5.4`（MIT，renderer 本地把瞬时官方登录 URL 渲染为 PNG data URL 二维码；不落盘、不展示原始内容）
- `quickjs-emscripten 0.31.0`（MIT，main 进程独立 QuickJS/WASM runtime；承载逐源授权的 type=3 JS Spider）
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
      credentialStore.ts       云盘登录凭据存储抽象与测试内存实现（不落盘）
      quarkAuth.ts             夸克官方扫码登录、隔离 Cookie Jar 与会话校验
      aliyunAuth.ts            阿里云盘官方消费者扫码登录与安全凭据边界
      shareCloudCore.ts        Quark/UC 公开分享协议核心、严格查询编码与会话/错误处理
      quarkClient.ts           夸克公开分享、单文件临时转存完整播放与精确清理客户端
      ucClient.ts              UC 公开分享只读客户端
      aliyunClient.ts          阿里云盘公开分享与单文件确认临时原画客户端
      wogg.ts                  Wogg HTML 首页/分类/搜索/详情解析、wogg:// 选集与云盘解析
      redaction.ts             异常消息中的 token/Cookie/签名 URL 脱敏
      looseJson.ts             未知 JSON 值的安全读取辅助
      defaultSources.json      预置仓：CMS、Wogg、原生虎牙与三类 Spider 代表源
      sourceTestMatrix.json    每个内置源的固定搜索、选片、格式与播放预期
      sourceLibrary.ts         纯逻辑站点库：偏好、筛选/排序/多仓分组、隐藏链、默认选择解析
      http.ts                  HttpClient 接口与带超时/大小上限的 fetch 实现
    shared/ipc.ts              主进程 / preload / renderer 共享的受限类型化 IPC 契约
    shared/cloudLogin.ts       云盘登录 UI 纯辅助（倒计时、保存时间、状态徽标、二维码图片 URL 校验）
    shared/qrCode.ts           本地登录二维码 PNG data URL 渲染（qrcode，瞬时内容不落盘）
    main/
      index.ts                 创建窗口、CSP/权限/导航限制、生命周期
      ipc.ts                   白名单 IPC handler、参数校验、站点解析、CMS/Wogg/JS Spider/播放解析、云盘登录与临时副本清理 IPC
      jsSpider.ts              逐源授权的 QuickJS/WASM 沙箱、drpy2 子集、资源限制与 CMS 模型映射
      cloudAuth.ts             夸克/阿里云盘登录会话协调与 renderer 视图脱敏（不返回 token/cookie）
      temporaryPlayback.ts     主进程持有的随机会话与精确临时副本清理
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
  scripts/source-audit-runner.mjs   固定审计与内置测试集共用的隔离真实源 runner
  scripts/verify-phase3.mjs    第三阶段配置持久化、偏好与失败恢复冒烟脚本
  scripts/verify-cloud-login-ui.mjs 夸克登录 sheet UI 冒烟脚本（运行时 IPC fixture，仅验证界面状态，不发起真实登录）
  scripts/verify-cloud-4k-playback.mjs 单个明确授权阿里/夸克 4K 文件的自然播放与精确清理验收；阿里另验证生产逐文件确认及清理回读（需隔离的已登录 profile）
  docs/playback-engine.md      播放引擎选择与 libmpv/mpv 路线调研、验证记录
  docs/bounded-cache.md        有界本地缓存（Item 85）：范围、上限、TTL、LRU、来源隔离与清理
  docs/phase1-verification.md  第一阶段验证证据
  docs/phase2-verification.md  第二阶段验证证据与限制
  docs/phase3-verification.md  第三阶段验证证据与剩余事项
  artifacts/                   本地验证证据（截图、JSON；已 gitignore）
```

## 安全边界

- Renderer 启用 `contextIsolation`、禁用 `nodeIntegration`、开启 `sandbox`；不暴露 `ipcRenderer`、任意 Node/文件/Shell 能力。
- Preload 只暴露固定白名单方法（`bootstrap`、远程/本地配置导入、配置增删/刷新/启用、偏好与历史、站点选择、CMS 分类/列表/单仓搜索/详情、`cmsResolvePlayback`、阿里临时副本的 opaque challenge 确认/取消、`cmsPoster`、`danmakuLoad`/`danmakuCancel`、缓存、云盘脱敏状态、夸克/阿里云盘二维码开始/轮询/取消/退出，以及只接受随机会话 ID 的临时副本清理），全部经 `IPC_CHANNELS`；没有任意 URL、凭据、文件或 Shell 通道。
- Main 校验调用窗口来源与每个参数长度/类型；CMS/云盘请求只接受已保存在 main 状态中的站点 ID 和受支持的 `wogg://` 选集 URL，renderer 不能指定任意请求地址。
- 新增远程配置只允许 HTTP(S) URL，并限制响应大小与超时；远程多仓不允许 `file://`。本地配置仅由用户通过 main 进程原生文件对话框选择（最大 8 MB），本地多仓相对文件由 main 注入的有界读取器读取，Core 保持文件系统无关；绝对本地路径不暴露给 renderer。
- 窗口拒绝新窗口与外部导航（仅显式 http/https 链接交给系统浏览器）；web 权限仅放行播放器舞台 `fullscreen`，其他权限（媒体设备、通知、地理定位等）继续拒绝。
- CSP：`default-src 'self'`，禁止 `object-src`/`frame-src`；图片/媒体/连接只放行 http/https（用于海报与视频流）。开发模式仅为 Vite 热更新脚本放宽 `unsafe-inline`，生产构建保持 `script-src 'self'`。
- JS Spider 仅在用户逐源明确启用后于 main 的 QuickJS/WASM 中加载；preload 仅暴露 `setSpiderEnabled`，guest 只得到有界 HTTP(S) 桥，不得到 Node、文件、进程、Shell、原始 IPC 或云盘凭据。未授权源不会参与自动选择、聚合搜索或脚本下载。
- 公开分享 provider 默认只调用匿名只读接口（token/detail/file list/video preview）；登录能力仅使用夸克、阿里云盘官方 Web 登录协议，不绕过登录/试看/付费/访问限制。阿里 Open 原画只使用当前 AList 公开应用配置与显式授权的 `api.alistgo.com` 换票服务，Open 令牌仅留在主进程内存。夸克完整播放使用登录后的官方单文件转存与转码播放接口，只处理当前选集。
- 云盘凭据只由主进程通过 Electron `safeStorage` 加密后写入状态目录下 `credentials/*.bin`（目录 0700、文件 0600）；`safeStorage` 不可用时拒绝读写、绝不回退明文；renderer/日志/Orca 消息不会收到 token/cookie，界面只拿到瞬时二维码展示数据（`loginURL`）与脱敏状态；`desktop-state.json` 不保存凭据；异常、IPC 日志与界面消息经脱敏/截断，界面不展示原始 `wogg://` 或签名播放地址。
- 不包含任意保存、上传、批量删除或清空回收站能力。阿里云盘已登录且当前选集的官方分享原画明确不可用时，解析只返回不含源 ID 的一次性 opaque challenge；界面展示确切文件名和大小，用户确认后才可创建唯一一个临时副本到本人根目录，取消、过期、窗口/站点/选集不匹配或重复确认均为零复制。夸克已登录时为完整播放只转存当前选集。主进程私有保存并校验完整文件身份，只暴露随机会话 ID，退出、切集或播放结束仅清理本轮新副本；阿里回读 `trashed/notFound`，夸克仅删除新 FID 并清除其匹配回收站记录，renderer 不能提交任意文件 ID 复制或删除。网络错误不会触发复制；若复制后解析失败会立即尝试精确清理，诊断区不记录令牌或签名 URL。

## 迁移核心能力

- **TVBox 配置**：JSON / JSONC（`//`、`/* */`）/ UTF-8 BOM / UTF-16 / FongMi 图片 + 8 位字符 `**` + base64 JSON 包裹解码；保留 CRLF、emoji 变体选择符和字符串内 `//`。
- **站点分类**：保守分类，明确标注真实 `.js` Spider、`csp_`、JAR/DEX、Python、XML、type=2/3/4、缺少/无效 api；逐源结合 `api`、`jar` 与继承的根级 `spider` 判断；`wogg` API 识别为 `woggCloud`。
- **多仓**：`urls`/`repos`/`storeHouse`/`configs`/map/数组/包裹形态、相对地址解析；递归加载支持失败隔离、重复跳过、循环检测和最大深度；桌面端“添加远程配置”会自动展开多仓子配置。
- **CMS（type=1）**：分类、最新/分类列表、搜索、详情（`ac=detail` 失败/空列表/HTML 时回退 `ac=videolist`）、多线路多选集解析、HTML 实体与 HTML 字段清洗；支持 `pageindex`/`recordcount`/`data`/`result`、`JSONP` 等真实站点变体。
- **JS Spider（type=3，Item 123）**：逐源授权的 QuickJS/WASM 隔离执行、同步 Spider/drpy2 子集、分类/首页/搜索/详情/播放解析与有界缓存；具体协议、安全限制及真实源验收方式见上方专节。
- **预置仓**：首次启动自动加载 `defaultSources.json` 的八个代表源，覆盖 CMS、Wogg、原生虎牙、JS、Android 和 Python；Spider 默认停用，无需手工导入 JSON。已有状态继续保留用户保存的内置仓内容，不在升级时静默合并或重写。状态持久化到 `MACBOX_STATE_DIR` 或 `~/.macbox/desktop-state.json`。
- **配置管理**：支持添加远程 TVBox/多仓地址、导入本地 JSON/本地多仓、启用/停用配置、逐配置/全部刷新、两段确认删除（多仓根同时清理子树）；刷新失败保留缓存站点/子仓库缓存并显示错误，恢复后可刷新清除。
- **本地持久化协议**：仓和源配置、仓别名、搜索范围、搜索历史、播放记录、续播进度及全部偏好默认写入 `~/.macbox/desktop-state.json`；首次启动自动迁移原 Application Support 目录中的桌面状态、旧 Electron `state.json` 和加密云盘凭据，且不改写或删除旧文件。新目录已有凭据不会被旧文件覆盖，缓存则在新目录重建。字段、原子写入、损坏备份与版本规则见 [`docs/local-persistence.md`](docs/local-persistence.md)。
- **仓内搜索（Item 109/120）**：一个远程或本地配置 URL 是一个**仓**，其 TVBox `sites[]` 条目是**源**。搜索默认聚合当前仓全部支持搜索的可用源，也可勾选一个或多个源；不会跨仓搜索。切换仓会清空旧仓的源选择并回退到新仓全部源；失效选择同样回退到当前仓全部源。主进程独立校验当前仓，结果保留仓别名和源名称，单源失败不影响其他源。配置别名始终是整仓别名。
- **站点库与侧栏**：多仓按子仓分组并标注所属多仓、分组折叠、名称/key/域名筛选、可用/全部/不支持/已隐藏过滤与计数、自动/手动/可用排序、手动上下移动、隐藏/恢复站点与仓库；排序、隐藏、折叠、过滤、侧栏折叠与外观偏好均持久化。
- **默认选择与 0 兼容警告**：恢复上次可用站点，否则选首个兼容站点；隐藏/删除后顺延；没有兼容站点时明确警告且不自动选择不支持站点。
- **外观主题**：浅色/深色/跟随系统 + 蓝色/紫罗兰/青绿/琥珀主题色，main 同步 `nativeTheme`，跨重启保存。
- **播放控制**：倍速、快退/快进 10 秒、上一集/下一集、音量减/静音/滑块/音量加、全屏进入/退出状态与快捷键（空格、←/→、↑/↓、`[`/`]`、`D` 弹幕、`F`、`Esc` 退出全屏/返回详情）。
- **内置弹幕（Item 124）**：默认使用 Bilibili 公开只读接口，自动按影片/季/集匹配；Canvas 以媒体时间渲染，支持开关、速度、字号、不透明度、显示区域和关键词重匹配。无需登录、密钥或手填源地址；公开源限流时不影响视频。详见 [`docs/danmaku.md`](docs/danmaku.md)。
- **有界本地缓存（Item 85）**：仅缓存公共 Apple CMS 分类/列表/搜索/详情元数据与经来源 allowlist 校验的海报图片；总字节上限 64 MiB、单条 2 MiB、最多 500 条、元数据 TTL 10 分钟、海报 TTL 24 小时，按来源 SHA-256 隔离、版本化 schema、LRU 淘汰、启动/读写清理、损坏自动恢复、内存索引有界。绝不缓存完整影视、HLS 分片、`cmsResolvePlayback` 临时播放地址、Wogg/云盘数据或 token/cookie/认证响应。详见 [`docs/bounded-cache.md`](docs/bounded-cache.md)。
- **Wogg**：公开 HTML 首页、分类、搜索、详情与云盘链接解析；默认浏览显示真实首页，分类列表支持分页；Cloudflare 403/访问校验明确报错且不绕过；选集解析夸克/阿里云盘/UC 公开分享并生成 `wogg://` 选集；若仅有不支持的网盘或全部解析失败给出明确错误。
- **云盘公开分享**：`QuarkClient`/`AliyunClient`/`UCClient` 实现 `CloudDriveShareProvider`，支持递归目录解析、可播放预览地址解析、清晰度标签、官方试看提示与网关错误映射；匿名分享解析保持只读，只有下述登录后的当前选集完整播放路线会建立受会话约束的新副本。
- **夸克/阿里云盘官方扫码登录（Item 89/94/105）**：顶栏“云盘登录”打开统一设置中心的云盘面板，支持本地官方二维码渲染、等待/已扫码/过期/刷新/取消/错误与退出登录；凭证只经主进程并由 `safeStorage` 加密保存。夸克使用官方网页 QR + Web Cookie；阿里云盘使用 `passport.alipan.com` 官方消费者网页 QR，确认后获得消费者 access/refresh token，与需要自有应用审核的开放平台 OAuth/PKCE 是不同授权路径。
- **阿里云盘单文件临时原画（逐文件确认）**：已登录时先只读尝试官方分享原画；仅当其明确不可用且本人网盘身份已就绪，才显示当前选集确切文件名、大小和一次性确认，不先加载公开两分钟预览，也绝不自动复制。用户点击“确认创建并播放”后，主进程原子消费一次性 challenge，再核对源文件 ID/名称/大小，以单个 `/file/copy` 到本人根目录，回读新 ID/名称/大小/目录；重复/并发点击、取消、过期或选择变化不会新增副本。按用户明确授权复用当前 AList 的公开客户端配置，将官方 Open 授权码及必要的 refresh token 发给 `api.alistgo.com` 换票，再调用官方 `openapi.alipan.com/adrive/v1.0/openFile/getDownloadUrl`；Open 令牌仅保留在主进程内存，不进入 safeStorage、IPC 或日志。退出、切集或播放结束仅清理该会话的新副本，失败保留可见错误与精确 ID；技术细节和清理结果放入默认折叠的诊断区。分享 token、目录、原画读取和副本元数据等只读请求遇到瞬时 429 时仅按 1.5 秒、3 秒退避最多两次；复制和删除绝不自动重试。
- **夸克单文件临时完整原画**：已登录时刷新当前分享的 stoken 与目标文件 token，调用官方 `share/sharepage/save` 只转存当前 FID，轮询任务取得新 FID，再以官方 PC `drive-pc.quark.cn` 的 `file/download` 只请求该新 FID 的原画下载地址（仅网络失败时以同一 FID 和 PC 客户端标识回退 Web 域名），不把普通账号最高仅 Super 的转码结果冒充 4K。播放结束、切集、退出、媒体加载失败或播放地址解析失败时，仅删除该新 FID，并只清除回收站中 FID 精确匹配的记录；未登录仍走匿名公开预览。原画仍受 HTML5 容器/编码支持约束，MKV 不会伪装成可播放。官方 CDN 所需的 PC UA、Referer、Cookie 仅由主进程附加到当前 opaque session 的精确夸克 HTTPS 签名 URL，清理即撤销；其他 URL 不携带这些头。凭证和清理闭包均只留在主进程。

## 播放引擎

当前选用 **HTML5 `<video>` + hls.js**，通过 `PlaybackEngine` 接口与界面隔离：

- 支持：直链 MP4/M4V/MOV、HLS（M3U8 via hls.js / 原生 HLS）、HTTP-FLV（mpegts.js 转封装到 MSE）。
- 明确不支持且不伪装：MKV、AVI、TS、WebM 等容器；ASS/SSA 等字幕渲染；iframe/HTML 播放页；网页线路在详情页禁用并显示原因。
- 云盘公开分享的可播放时长以实际返回的播放列表为准；Item 105 对“不灭钻石”同一集的 `quick_video` 与 `live_transcoding` 实测均为 120 秒，但这不表示所有公开分享都有固定两分钟上限。匿名公开预览不宣称完整正片播放；登录后的单文件临时原画/转存路线按上述独立流程处理。
- 阿里云盘真实消费者扫码、重启后 safeStorage 恢复和只读身份/根目录列表已验证。登录后解析会先只读尝试 `get_share_link_download_url`；该资源在 Web/Android 请求头及是否携带 `drive_id` 的组合下均返回 HTTP 410，因此当前选集会先进入逐文件临时副本确认，不先加载公开预览。历史 AList 客户端已返回 `AppNotExists`，现按当前维护的 AList QR 工具更新授权入口、应用标识、回调和换票服务。第 01 集真实验收已自然播放至 121.02 秒，120 秒后收到 603000 字节媒体数据，原画总大小三次均为 559741579 字节，实际时长 1424.21 秒、解码 1920×1080（不是 4K）；本轮新副本已回读 `notFound`，根目录/回收站无匹配残留。33 项聚焦测试与 typecheck/build 通过。
- libmpv 后续接口与路线调研、实际验证结果见 [`docs/playback-engine.md`](docs/playback-engine.md)。

## 构建与运行

```bash
cd desktop
npm ci
npm test        # 共享 Core 单元测试（默认跳过真实网络测试）
npm run build   # typecheck + electron-vite build 到 out/
npm run package:mac   # 生成 release/mac-arm64/MacBox.app（不安装到 /Applications）
npm run install:mac   # 拉取最新 origin/main、打包、备份并替换 /Applications/MacBox.app，然后重新启动
npm run dist:mac      # 生成 macOS zip（electron-builder）
npm run verify:real   # 构建后运行一次真实 CMS 核心播放与控制验证并输出 artifacts/
npm run verify:source-matrix # 显式重型验证：构建三类 Spider 依赖并实测八个内置源
npm run verify:cache  # 构建后运行一次真实公共 CMS 有界缓存 miss/hit 冒烟
npm run verify:phase3 # 构建后运行一次配置持久化/偏好/失败恢复冒烟并输出 artifacts/
npm run verify:cloud-login # 构建后运行夸克/阿里云盘登录面板 + CMS 切换 fixture 冒烟，不发起真实登录
MACBOX_CLOUD_TEST_PROFILE=/path/to/isolated-profile npm run verify:cloud-4k # 仅授权的阿里 4K 文件；真实生产确认、自然播放且强制精确清理
npm run verify:item118  # 构建设置中心后运行本地 UI 冒烟
npm run verify:item120  # 构建后运行本地真实 Electron 单仓多源搜索与切仓限制冒烟
npm run verify:danmaku  # 真实 CMS 播放 + Bilibili 公开弹幕的出现/暂停/seek/切集验证
npm run verify:wogg-aliyun # 构建后验证“不灭钻石”公开分享 HTML5 起播；不登录/转存/落盘
MACBOX_CLOUD_TEST_PROFILE=/path/to/profile npm run verify:cloud-4k -- aliyun # 真实 4K UI 自然播放与精确清理；会创建当前文件临时副本
MACBOX_CLOUD_TEST_PROFILE=/path/to/profile npm run verify:cloud-4k -- quark  # 同上；夸克走单文件临时转存与原画下载
```

可选真实 provider 探测（每个环境只运行一次核心链路，不记录 token/签名 URL）：

```bash
MACBOX_LIVE_PHASE2=1 npx vitest run tests/liveProviders.test.ts
MACBOX_LIVE_WOGG_ALIYUN=1 npx vitest run tests/liveWoggAliyun.test.ts
MACBOX_LIVE_ALIYUN_COMPARE=1 npx vitest run tests/liveAliyunCompare.test.ts
```

环境变量：

- `MACBOX_STATE_DIR`：覆盖状态目录（验证脚本使用临时目录，避免污染本机数据）。
- `MACBOX_DISABLE_AUTO_DEFAULTS=1`：跳过首次启动的预置仓写入。
- `MACBOX_EXECUTABLE`：`verify-real-playback.mjs` 用于指定已打包的 MacBox 可执行文件进行启动验证。
- `MACBOX_LIVE_PHASE2=1`：显式开启 `tests/liveProviders.test.ts` 的真实公开分享探测。
- `MACBOX_CLOUD_TEST_PROFILE`：仅用于显式真实 4K 验收的隔离 Electron profile，需已登录目标网盘；`MACBOX_CLOUD_SCREENSHOT_DIR` 可指定不含签名 URL 的截图目录。该验收会临时写入当前选集，成功和失败路径都只清理本轮新副本。

CI：`.github/workflows/desktop-build.yml` 在 `desktop/**` 或该 workflow 变更的 push / pull request 以及手动触发时，于 `macos-latest` 与 `windows-latest` 安装依赖、运行单测和构建、完成 zip 打包并上传 artifact；`.github/workflows/sdlc-harness.yml` 在 push / pull request 和手动触发时运行 macOS / Windows fast verify（含隔离 smoke）并上传报告。这里只描述当前配置与触发条件，不代表最近一次远端运行已通过。

## 版本与更新说明

- 应用版本是 `desktop/package.json` 的 `version`。侧栏左下角显示“版本 x.y.z”，点击可查看每个版本的更新说明；说明随应用打包，离线可读。
- 更新说明在 `desktop/src/shared/releaseNotes.ts`，最新的版本排在最前。用户能感知的改动要在最新一条下面加一行；发版时填写 `releasedAt`，升版本号时在最上方新开一条。
- 最新一条的版本号必须和 `package.json` 一致，由 `desktop/tests/versionModal.test.ts` 检查。

## 验证记录

- 第一阶段：见 [`docs/phase1-verification.md`](docs/phase1-verification.md)。
- 第二阶段：见 [`docs/phase2-verification.md`](docs/phase2-verification.md)（含 Wogg 403、夸克本机 hosts 限制、阿里云盘/UC 真实链路、Mac 构建与启动冒烟证据）。
- 第三阶段：见 [`docs/phase3-verification.md`](docs/phase3-verification.md)（含配置持久化/失败恢复 smoke、0 兼容警告、真实 CMS 播放控制与全屏、Mac 打包 `0.3.0-phase3` 启动冒烟）。
- Item 89/94（夸克）：`desktop/tests/cloudAuth.test.ts`、`cloudAuthManager.test.ts`、`mainSecureStore.test.ts`、`cloudLoginUi.test.ts` 与 `desktop/scripts/verify-cloud-login-ui.mjs` 覆盖登录 sheet、二维码 PNG 渲染与等待/过期/刷新/已扫码/已授权/退出/取消/错误状态（smoke 使用运行时 IPC fixture，不发起真实登录）；真实扫码验证沿用 2026-12-21 隔离环境证据，详见 [`docs/research/item89-quark-official-qr-login.md`](../docs/research/item89-quark-official-qr-login.md)。

## 已知限制 / 后续阶段

- Wogg 源站可能按网络环境返回 Cloudflare 访问校验，MacBox 不绕过；Item 95 已在当前正常网络下完成“不灭钻石”真实搜索、阿里云盘 39 集列表和 HTML5 官方试看起播。夸克公开分享预览时长限制登录不会绕过。
- 夸克真实扫码、`safeStorage` 跨重启与只读列表已在 Item 89 的隔离环境验证；统一设置中心的云盘面板复用实现。正式安装后仍需用户重新扫码建立本机会话。
- 不实现持久化、后台或任意文件转存授权；逐文件确认的原画路线只处理当前文件，每次清理只针对本会话新副本。早期版本同款 Open/AList 原画链路已完成真实超过两分钟、后续媒体数据、原文件总字节、实际宽高及新副本删除验收；当时本集实际为 1080p，新逐文件确认实现需对授权 4K 文件另行验收。源码同款 Open/AList 原画链路已完成真实超过两分钟、后续媒体数据、原文件总字节、实际宽高及新副本删除验收；本集实际为 1080p，4K 仍需以其他 4K 文件的真实解码宽高单独验证。
- 未接入 libmpv，MKV/ASS 等格式当前明确不支持；无外挂字幕/音轨切换 UI。
- 未实现完整真实源兼容矩阵页面等剩余边缘交互；上一集/下一集在本次真实单集主流程中仅验证了单集禁用状态。
- Windows 尚未在本机实际运行验证；上述 CI 已配置 Windows 单测、构建、打包和 fast verify，但不能替代 Windows 真机交互验证。Python Spider 生产运行时仅支持 macOS，不能由 Windows 打包配置推断其可用。
- 仅做本机 ad-hoc 签名；未做 Developer ID 签名、公证与自动发布。
