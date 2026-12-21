# 饭太硬 / 玩偶哥哥 4K 与云盘扫码登录调研（2026-12-21）

> 本文已按本轮真实协议适配结果更新；更细的端点、错误语义和可移植 Dart 接口见 `docs/research/wogg-quark-protocol.md`。

## 1. 饭太硬配置联机结果（已核实事实）

- URL：`http://www.饭太硬.cc/tv`
- 使用项目现有抓取路径（`HTTPRequestFactory` / `URLSessionHTTPClient`，User-Agent：`MacBox/0.1 (macOS; local prototype)`）请求：
  - HTTP `200`，`Content-Type`：`image/x-ms-bmp`，响应体 18351 字节；
  - 实际内容以 `FF D8 FF E0 ... JFIF` 开头，是 JPEG 图片后追加 ASCII 文本；
  - 追加部分包含 `alFoySJl**` 标记，之后是 base64；base64 解码得到带 `//` 注释的 JSONC；
  - 用普通浏览器 UA 访问会被 301 到首页 HTML（没有配置 JSON），因此应用必须保留项目 UA 的抓取路径，不能改用浏览器 UA 或直接 WebView。
- 按 FongMi/TV `Decoder` 的包裹解码思路实现 `TVBoxConfigParser.decodeText` 后，Swift 核心解析成功：
  - 共 **49 个站点，全部 `type=3`，0 个 `type=1`**；
  - “玩偶”站点：`key=玩偶`、`name=👽玩偶哥哥┃4K弹幕`、`type=3`、`api=csp_WoGGGuard`、`timeout=30`、`searchable=1`、`quickSearch=1`、`changeable=0`、`ext={"Cloud-drive":"tvfan/Cloud-drive.txt"}`。
- 同步修复了配置解码器的两个真实兼容问题：`stripComments` 改为按 Unicode scalar 扫描，避免 Swift `Character` 把 CRLF 当作一个字符、以及 variation selector 附着到引号导致状态错位；`top98.json` 与饭太硬配置因此都能正确解析。核心单测新增 CRLF/变体选择符回归用例。

## 2. 玩偶哥哥 4K 真实协议适配结果

- 不再把 `type=3` 当作不可适配的终点：静态识别 `csp_WoGGGuard` 指向的真实站点 `https://www.wogg.net`，用纯 Swift 实现其搜索、详情、网盘链接解析与夸克分享解析（不执行远程 JAR/DEX/SO，不复制闭源代码）。
- 已实测：
  - 搜索 `GET /vodsearch/-------------.html?wd=...`；“玩偶哥哥4K”是站点名而非影片标题，实测返回 0 条；按真实片名“古乐风华录”搜索返回详情 `136397` / `136398`；
  - 详情 `https://www.wogg.net/voddetail/136397.html` 有海报、分类、年份、地区、演员、剧情和 `data-clipboard-text` 网盘链接：早期样例 4 个夸克分享 + 2 个百度分享；后续扫描也发现仅含阿里云盘链接的详情（例如 `85515`《灵武大陆》等，但对应阿里云盘分享返回 `ShareLink.Forbidden`/`Cancelled`）。主人截图所示的阿里云盘链接因 Wogg 当前对探测 IP 返回 Cloudflare 403，本轮未能重新抓取具体该条链接；
  - 已处理站点反爬：回传服务端 Cookie 会触发约 1.2 KB 英文 JS 校验页；Wogg HTML 请求使用独立无 Cookie ephemeral 会话，夸克/阿里云盘/UC 请求用独立客户端；触发校验页时返回明确错误；
  - 夸克分享 `share/sharepage/token` → `share/sharepage/detail` 递归列目录 → `share/sharepage/video_preview` 已联通；3 个来源首集可解析为 HLS（`Super · 1440×600 · H264 · HLS`），HTTP 200，AVPlayer readyToPlay；
  - 修复两个真实协议问题：query 值严格 percent-encoding（否则 `+` 导致 `非法token`）；`share_fid_token` 必须用同一个新 `stoken` 重新列目录获取（否则 403/41020）；
  - 新增阿里云盘公开分享适配：解析详情页 `alipan.com`/`aliyundrive.com` 链接；官方 `POST /v2/share_link/get_share_token` → 带 `x-share-token` 的 `POST /adrive/v3/file/list` 递归目录 → `POST /adrive/v2/file/get_video_preview_play_info_by_share`（`category=quick_video`, `get_preview_url=true`）选择最高画质 `preview_url`；已接入详情、选集与播放解析，错误中不再把阿里云盘列为“不支持”。
  - 新增 UC 网盘公开分享适配：识别 `uc.cn` 链接，官方 `pc-api.uc.cn/1/clouddrive` 的 `share/sharepage/token` → `share/sharepage/detail` 递归目录 → `share/sharepage/video_preview`；与夸克共用 `ShareCloudProtocolCore` 和统一 `CloudDriveShareProvider` 接口，已接入详情、选集（`wogg://uc/...`）与播放解析；用公开活跃分享实测匿名协议、MP4 Range 206 与 AVPlayer 播放，未登录、未写入或删除任何 UC 网盘文件。
- 未登录公开预览限制：`play_info.duration` 元数据约 2720 秒，但实际 HLS 仅 121 秒且带 `#EXT-X-ENDLIST`；直接 MP4 预览约 45 秒/1920×1080。因此未登录状态只能作为预览，不能宣称完整正片播放，需继续验证登录后刷新。
- 阿里云盘公开分享限制与验证：用公开活跃视频分享实测匿名 `get_share_token` → 递归列表 → `get_video_preview_play_info_by_share` 成功，返回 FHD `1920×1080`、元数据 `6625.301` 秒的 HLS；实际 playlist 为 12×10 秒=120 秒且 `#EXT-X-ENDLIST`，官方分享页明确显示“试看 2 分钟，保存或下载查看高清完整视频”，AVPlayer 可正常播放并推进到约 0.72 秒。HLS 分片 URL 中的 `{}` 需 percent-encode 后再请求，否则 OSS 返回 403 `SignatureDoesNotMatch`；AVFoundation 可直接使用 `preview_url`。因此阿里云盘公开分享仅支持官方 2 分钟试看，完整播放须由官方“保存到本人云盘”后播放，属于写入用户网盘与占用配额的操作。

## 3. type=3 兼容层评估

- 公开候选配置中大量 `type=3` 站点：
  - `csp_*`：远程 spider（`official.json` / `newwex.json` 指向 `.jpg;md5;...` 包裹的远程包，`fty.json`/`xiaosa/api.json`/`0821.json` 指向远程或本地 jar）——需要 JVM/DEX 或 FongMi 的 Android 兼容运行时，macOS 原生 Swift 原型无法直接执行；仅对 `csp_WoGGGuard` 做了等价 HTTP 协议适配；
  - `drpy2` JS 规则：`0821.json` 有 21 个、`fty.json` 有 3 个、`top98.json` 有 2 个，`api=./lib/drpy2.min.js` 或 `./FTY/drpy2.min.js`。已只读检查 `https://tv.203511.xyz/lib/drpy2.min.js`（约 112 KB，ES module，继续 import `./drpy-core-lite.min.js` 和 cheerio/模板）与示例规则 JS；需要 JS 模块运行时、DOM/选择器、模板、网络与平台桥接，工作量与维护成本高，本轮未实现；
  - `python` / XML：`xiaosa/api.json` 有 1 个 Python spider，`0821.json` 有 2 个 `type=0` XML 接口；当前均明确标记不支持。
- 已落地最高价值真实源兼容：FongMi 风格图片/base64/JSONC 解码（修复 饭太硬 与 `top98.json` 拉取后解析失败），以及 iframe/HTML 播放页在详情/播放页明确标记“不支持：网页/iframe 播放页”，避免误当直链尝试。
- 后续若要做 drpy2 兼容，优先评估 JavaScriptCore + 最小 cheerio/模板实现与官方 FongMi 规则字段映射，但必须单独验收，不能先声称支持。

## 4. 阿里云盘 / 夸克 / UC 在 Mac 上的官方扫码登录流程

> 原则：只使用官方授权页面/官方客户端确认，二维码只在本机渲染，令牌只保存到本机安全存储，不打日志、不展示、不发送给任何第三方；不抓取/复用非授权 cookie，不绕过登录或云盘限制。

### 阿里云盘

- 已核实公开分享 Web 流程：官方分享页前端 `aliyun-drive/6.2.3-share/share/bundle.js` 对公开分享使用匿名 `get_share_token` + `x-share-token` 列目录/获取试看地址，不需要账号 Cookie；MacBox 已实现该匿名协议（见 `docs/research/wogg-quark-protocol.md` 第 5 节），未生成/展示任何阿里云盘二维码，未写入 Keychain 或读取任何阿里云盘账号凭据。
- 已核实账号授权边界：
  - 官方分享页登录使用 `auth_endpoint/v2/oauth/authorize` 的官方 Web 授权页/iframe，登录后由回调 code 交换会话/令牌；
  - 官方开放平台提供 OAuth 2.0 授权（授权码 + PKCE）供审核通过的第三方应用接入；应用需要先注册/审核获得 client id、配置 redirect URI 与 scope，授权页由阿里云盘官方域名承载，用户用官方 App 扫码并在官方页面/客户端确认，回调只把一次性授权码交给应用，再由应用向官方 token 接口换取 access token / refresh token（具体端点、scope 与二维码有效期以接入时的官方开放平台最新文档为准）；
  - 本轮未接入开放平台，也未实现/发起阿里云盘扫码登录；若后续主人授权完整播放（转存到本人云盘），应先完成官方授权，并将令牌仅保存到本机 Keychain（独立 service，例如 `dev.macbox.prototype.aliyun`），不得输出或传输。
- 官方分享页“立即保存”已核实调用 `/adrive/v4/batch`，内部请求为 `POST /file/copy`，body `{file_id, share_id, auto_rename, to_parent_file_id, to_drive_id, overwrite}`，`tokenType:["auth","share"]`。该操作会写入主人阿里云盘并占用配额（官方前端会因容量不足提示空间不足/开通会员）；**未获主人单独授权前不得实现调用、写入或删除**。当前未执行任何阿里云盘转存/删除。
- 阿里云盘限流：短时间多次 API 请求会返回 HTTP 429 `BlockException rule:TooManyRequests`；客户端已将其映射为明确限流错误，真实验证保持串行并最少请求。

### 夸克

- 已实现并实测成功（主人扫码确认后完成会话建立、Keychain 写入与根目录校验）的官方 Web/移动端二维码登录握手（不是第三方 OAuth 开放平台），协议顺序对照官方 Web 流程与开源 Alist `quark_uc/qr_login.go`：
  1. 先用 `GET https://pan.quark.cn/` 预置 host 作用域的 `ctoken` CSRF Cookie 与 CAS `_UP_*` Cookie；
  2. `uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=...` 取二维码 token；
  3. 官方登录页 `https://su.quark.cn/4_eMHBJ?token=...` 在本机用 CoreImage 渲染真实二维码，不截图、不记录 URL/token；
  4. 轮询 `uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken`，等待/过期/授权状态分别处理；二维码过期时弹窗内自动重新生成；
  5. 官方 `URLSession` 自动 Cookie 关闭，改用手工 `QuarkAuthCookieJar`；重定向 delegate 捕获 3xx 的 `Set-Cookie` 且仅允许 HTTPS `quark.cn` 域，避免“扫码成功但未返回会话 Cookie”；
  6. `GET pan.quark.cn/account/info?st=<service_ticket>&lw=scan` 携带 `X-CSRF-Token: ctoken` 交换；若只返回 `__pus`，用 `drive.quark.cn/1/clouddrive/config` 及回退 `drive-pc.quark.cn/1/clouddrive/file/sort` 仅携账号 Cookie 补全 `__puus`；
  7. 以 `drive.quark.cn/1/clouddrive/file/sort` 根目录校验 `status=200/code=0/data.list`，仅把白名单 Cookie（`__pus,__puus,__kp,__kps,__ktd,__uid`）按固定顺序组装 Cookie 头并写入 Keychain（service `dev.macbox.prototype.quark`，account `session`，`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`）；
  8. 会话只在注入的 `QuarkCredentialStore` 中流转；描述对象对 token/URL/cookie 脱敏，不写日志、不外传；诊断只允许输出 Cookie 名。
- 实测结果：主人扫码确认后登录成功、二维码弹窗自动关闭，Keychain 存在完整会话（Cookie 名 `__kp,__kps,__ktd,__pus,__puus,__uid`，不输出值）。
- 登录后复测 `video_preview` 仍返回约 121 秒 HLS（元数据 2720 秒），直接以分享 `fid` 请求 `/file/v2/play/project` 返回 HTTP 400；确认官方公开分享预览限制必须通过“转存到本人网盘 → `/file/v2/play/project` → 测后删除”解决。该路径已在 `MacBoxCore` 实现并有单测，但属于写入用户网盘的写操作，必须经主人明确同意后才会运行 live 测试；清理仅限本次生成的 `savedFID` 及其回收站记录。

### UC 网盘

- 已实现并实测匿名公开分享协议：官方 `cloud-drive-web/2.21.6/share.js` 使用 `https://pc-api.uc.cn/1/clouddrive`、query `pr=UCBrowser&fr=pc`、`Origin/Referer: https://drive.uc.cn`；`token`/`detail`/`video_preview` 无需登录即可访问公开分享。Alist `drivers/quark_uc` 是登录态个人盘驱动，仅作静态参考，未复制代码。
- 真实公开活跃分享实测（`TestEvidence/uc-live-verification.md`）：13 个视频递归列表成功；MP4 预览 Range GET 206 `video/mp4`；AVPlayer 可播放并推进。公开预览时长因文件而异：`01.mkv` 实际 `play_info.duration=120` 秒，`08.mkv` 实际 `play_info.duration=1420` 秒；必须以 `play_info.duration` 展示，不把源时长 `data.duration` 当成可播放时长。
- 官方登录现状（静态核实）：官方 bundle 登录入口为 `https://broccoli.uc.cn/apps/ZY5qIZiK/routes/scan_login?...`（另有手机号/密码登录 URL）；登录后拦截器携带账号 Cookie 与 `x-clouddrive-st`。当前未实现/未发起 UC 登录，未生成二维码，未读取或保存任何 UC 凭据；未来实现时凭据只能存入独立 Keychain service（拟 `dev.macbox.prototype.uc`），不输出、不传输。
- 官方转存/完整播放边界（仅静态核对 bundle，未调用）：`POST https://pc-api.uc.cn/1/clouddrive/share/sharepage/save` body 含 `to_pdir_fid`、`fid_list`、`fid_token_list`、`pwd_id`、`stoken`、`pdir_fid`（H5 变体带 `x-clouddrive-st`），随后 `GET /1/clouddrive/task?task_id=...&retry_index=...` 轮询。该流程需要登录会话并写入主人 UC 网盘、占用配额。若主人需要完整播放受限文件（例如本次分享 `01.mkv`，源大小 3,598,657,082 字节），需先通过协调者说明文件、大小、配额与仅清理本次转存 `savedFID` 的范围并获明确授权；未授权前不得写入或删除。

## 5. 证据位置

- `docs/research/wogg-quark-protocol.md`：真实端点、错误语义、可移植接口、官方登录修复细节、转存/清理协议与实测结果；
- `Packages/MacBoxCore/Tests/MacBoxCoreTests/WoggQuarkTests.swift`、`AliyunTests.swift`、`UCTests.swift`：解析、严格编码、官方二维码登录链、转存/播放/清理协议单测、阿里云盘公开分享单测、UC 公开分享/错误映射/`play_info.duration`/`wogg://uc/...` 单测与条件跳过的真实网络探针；
- 最新全量 `swift test`：100 项执行，8 项条件/实时测试跳过，0 失败；另单独运行 `MACBOX_RUN_LIVE_ALIYUN_TESTS=1 swift test --filter AliyunTests/testLiveAliyunPublicSharePlayback` 通过（公开活跃分享，匿名协议、HLS 120 秒试看与 AVPlayer 播放已实测），以及 `MACBOX_RUN_LIVE_UC_TESTS=1 swift test --filter UCTests/testLiveUCPublicSharePlayback` 通过（公开活跃 UC 分享匿名协议、MP4 Range 206、AVPlayer 播放推进）；UC 证据见 `TestEvidence/uc-live-verification.md`；
- `TestEvidence/real-sources-matrix.json`、`TestEvidence/real-sources-matrix.md`：8 个配置 URL 的联机抓取/解码/兼容矩阵；
- `TestEvidence/screenshots/fantai-*.png`：之前阻塞阶段的 UI 记录（历史证据）；
- `Packages/MacBoxCore/Tests/MacBoxCoreTests/ConfigDecoderTests.swift`：base64/JSONC/CRLF/variation selector 回归测试。

## 6. Electron（Item 89/94）夸克官方扫码登录（2026-12-21 更新）

- 详细实现和真实验收记录见 [`docs/research/item89-quark-official-qr-login.md`](item89-quark-official-qr-login.md)。
- Electron 已接入夸克官方二维码创建、本地渲染、状态轮询/刷新、ticket 交换、会话校验、safeStorage 加密持久化、受限 IPC，以及登录 sheet 的状态和退出 UI。
- 2026-12-21 20:25 CST 已在隔离状态目录完成真实扫码登录、根目录只读校验和跨进程 safeStorage 解密验证；临时二维码与验证凭证已清理。本次合入沿用该证据，不重复要求扫码。
- 不包含转存、保存、上传、写入或删除；登录不绕过公开分享试看/时长限制。阿里云盘官方 QR、本人网盘和转存相关进行中的实现不在本次合入范围。
