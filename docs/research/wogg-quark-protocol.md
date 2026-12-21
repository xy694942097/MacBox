# 玩偶哥哥 / 夸克 / 阿里云盘 / UC 网盘协议层与可移植接口（2026-12-21）

本文记录 `csp_WoGGGuard` 定向适配中已实测的协议事实、错误语义和与 UI 解耦的接口边界。Swift 实现位于 `Packages/MacBoxCore/Sources/MacBoxCore/`，仅作参考实现；后续 Flutter + Dart Core 应按本文同等语义实现，不依赖 SwiftUI、AppKit 或 AVFoundation。

## 1. 真实链路

饭太硬配置中的“玩偶”站点为：

- `key=玩偶`，`name=👽玩偶哥哥┃4K弹幕`，`type=3`，`api=csp_WoGGGuard`，`ext.Cloud-drive=tvfan/Cloud-drive.txt`。
- `csp_WoGGGuard` 是 Android 端 spider/JAR 入口，MacBox 不执行远程 JAR/DEX/SO，也不复制闭源代码；只静态识别其实际访问的公开站点与云盘协议，并用 Swift 等价实现。

协议链路：

1. 玩偶哥哥站点 `https://www.wogg.net` 提供搜索和详情 HTML；
2. 详情页的 `data-clipboard-text` 给出网盘分享链接（早期样例为 4 个夸克分享 + 2 个百度分享；后续扫描也发现仅含阿里云盘链接的详情，主人补充说明还有 UC 分享，因此统一支持夸克、阿里云盘与 UC 网盘）；
3. 三个网盘都通过统一 `CloudDriveShareProvider` 接口接入 `WoggClient`：`loadShareListing` 负责公开分享令牌与递归目录/选集，`playbackInfo` 负责解析播放地址；夸克与 UC 复用共享的 `ShareCloudProtocolCore` 网关协议核心，阿里云盘保留独立端点实现；
4. 播放前分别用夸克公开 `video_preview`、阿里云盘公开 `get_video_preview_play_info_by_share` 或 UC 公开 `video_preview` 取播放地址；夸克扫码登录后重新请求已验证仍为 121 秒预览；阿里云盘公开分享为官方 2 分钟试看，完整播放需转存到本人阿里云盘（见第 5 节）；UC 公开预览部分文件完整、部分文件约 2 分钟（见第 6 节）。

## 2. 玩偶哥哥 HTML 协议

基础地址：`https://www.wogg.net`

| 操作 | 方法与路径 | 结果 |
|---|---|---|
| 搜索 | `GET /vodsearch/-------------.html?wd=<percent-encoded>` | HTML 结果列表，含 `<div class="module-search-item">`、`/voddetail/<id>.html`、`video-serial`、`data-src`/`src` 等 |
| 详情 | `GET /voddetail/<numeric-id>.html` | HTML 详情，标题 `h1.page-title`，海报、分类、年份、地区、集数、导演、主演、剧情、网盘链接 |

关键发现：

- 搜索“玩偶哥哥4K”返回 0 条，因为它是站点名称而不是影片标题；真实影片搜索请用影片名，例如“古乐风华录”（实测详情 `136397` / `136398`）。
- **反爬校验**：服务端会返回一个 `Set-Cookie`，若客户端把该 Cookie 回传，会得到约 1.2 KB 的英文 JS 校验页而不是正常 HTML；不带 Cookie 的全新请求返回正常页面。MacBox 为 Wogg HTML 使用独立 ephemeral `URLSession`，`httpShouldSetCookies=false`、`httpCookieAcceptPolicy=.never`，与夸克请求会话严格分离。
- 需要项目 HTTP 路径友好 UA（实际 HTML 请求还设置了浏览器 UA、`Accept-Language: zh-CN,zh;q=0.9` 和站点 `Referer`）；请求不得复用其他站点的登录 Cookie。
- 解析为空且页面疑似校验页时返回明确错误 `玩偶哥哥站点触发了访问校验，请稍后重试搜索`，不能伪造空结果或成功页。

详情页云盘链接优先取 `data-clipboard-text`（HTML 实体解码后去重），否则回退 `href="https://pan.*"`。按域名归类：

- `quark.cn` → `夸克网盘`（已实现）
- `baidu.com` → `百度网盘`（当前明确不支持）
- `aliyundrive.com` / `alipan.com` → `阿里云盘`（已实现公开分享解析与播放，见第 5 节）
- `uc.cn` → `UC网盘`（已实现公开分享解析与播放，见第 6 节）

仅当至少解析出一个受支持的网盘（夸克、阿里云盘或 UC 网盘）来源时才构造详情线路；若只有不支持的网盘，错误中明确列出提供方（“该影片仅提供暂不支持的网盘链接：…；当前版本支持夸克网盘、阿里云盘与UC网盘公开分享”），不把阻塞伪装成空详情；受支持网盘存在但解析失败时返回“未能解析云盘分享：<首个错误>”。

## 3. 夸克公开分享协议（未登录可用）

基础地址：`https://drive.quark.cn/1/clouddrive`

| 操作 | 方法与路径 | 关键参数 |
|---|---|---|
| 分享令牌 | `POST /share/sharepage/token` | JSON body: `pwd_id`, `passcode`, `support_visit_limit_private_share: true`；返回 `data.stoken` |
| 目录列表 | `GET /share/sharepage/detail` | query: `pwd_id`, `stoken`, `pdir_fid`（根目录 `"0"`）, `_page`, `_size=100`, `_fetch_total=1` 等；递归列出目录并过滤视频 |
| 新文件令牌 | `GET /share/sharepage/detail`（针对目标父目录重新列目录） | 找到目标 `fid` 的 `share_fid_token` |
| 视频预览 | `GET /share/sharepage/video_preview` | query: `pwd_id`, `stoken`, `fid`, `fid_token`, `pdir_fid`；可带登录 Cookie |

通用 query 含 `pr=ucpro`、`fr=pc`、`uc_param_str=`、`__t`（毫秒时间戳）、`__dt`。所有请求走 `URLSessionHTTPClient`，使用 `application/json` 请求体与桌面浏览器 UA。

### 3.1 两个已定位的真实协议坑

1. **严格 Percent-Encoding**：`URLComponents` 不会对 query 值中的 `+`、`/`、`=` 做编码，而夸克网关会返回 HTTP 400 `非法token`。`QueryEncoding` 按 RFC 3986 unreserved（`A-Za-z0-9-._~`）编码所有 query key/value；`stoken` 中常见 `+`，必须严格编码。
2. **`share_fid_token` 与 `stoken` 绑定**：旧目录调用得到的 `fid_token` 搭配新 `stoken` 请求预览，会得到 HTTP 403 / code `41020`（转存文件token校验异常）。正确顺序是：取新 `stoken` → 用同一 `stoken` 重新列出目标目录，拿最新 `share_fid_token` → 再请求 `video_preview`。

### 3.2 未登录预览的官方限制（已实测）

以“古乐风华录”详情 `136397` 的多个夸克来源为例：

- 三条分享的首集均可解析为夸克 HLS，`play_info` 元数据约 `1440×600`、`H264`、`Super`，`duration` 字段约 2720 秒；
- 但实际返回的 HLS `#EXTINF` 总时长只有 **121 秒**，且带 `#EXT-X-ENDLIST`，AVFoundation 播放项时长也为 121 秒左右；
- 一个直接 MP4 预览文件时长约 45 秒、`1920×1080`；
- 因此未登录公开预览**不能当作完整正片播放**。必须继续验证登录后 `video_preview` 是否解除预览时长限制；若仍受限，只能通过夸克官方账号授权路径获取完整播放地址（见第 6 节），且需说明账号/配额限制，不能绕过。

**登录后复测结果（已实测）**：主人完成官方扫码、Keychain 会话落盘后，`WoggQuarkTests.testLiveWoggPostAuthSystemPlayback` 使用完整会话（Cookie 名仅打印为 `__kp,__kps,__ktd,__pus,__puus,__uid`）重放同一首集：

- `video_preview` 响应带 `usedSession=true`，清晰度仍为 `Super · 1440×600 · H264 · HLS`，元数据 `duration` 2720 秒；
- 实际 HLS playlist `#EXTINF` 总时长仍为 **121 秒**，AVPlayer item 时长也是 121 秒；
- 直接拿分享 `fid` 请求 `/file/v2/play/project` 返回 **HTTP 400**（该接口只接受已转存到本人网盘的文件）；
- 结论：登录会话已成功建立并可用于官方接口，但公开分享预览仍被官方限制为 121 秒；完整播放必须走官方“转存到本人网盘”写操作，并需主人明确同意（见第 7.2 节）。

### 3.3 错误语义

`QuarkError` 已区分的可移植错误类别：

- `network(detail)`：网络失败
- `httpStatus(code)`：HTTP 非 2xx
- `notAuthenticated`：HTTP 401/403 或缺少登录会话
- `invalidResponse(detail)`：响应缺字段 / 非 JSON / 结构变化
- `apiError(code, message)`：夸克业务 `status/code` 非成功
- `expiredOrCancelled(message)`：二维码过期/取消/超时
- `emptyShare(message)`：分享内无可识别视频

## 4. 夸克官方二维码登录链（已实测到真实扫码成功并写入 Keychain）

代码在 `QuarkAuthService`，参照官方 Web 流程与开源 Alist `quark_uc/qr_login.go` 的协议顺序实现，不执行远程代码、不嵌入 WebView 抓取页面：

1. **首页预置 CSRF Cookie**：`GET https://pan.quark.cn/`，取得 host 作用域的 `ctoken` 与 CAS `_UP_*` Cookie；旧实现漏掉这一步，是“扫码成功但未返回会话 Cookie”的根因之一；
2. **生成二维码 token**：`GET https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=<uuid>`；
3. **二维码内容**：官方登录页 `https://su.quark.cn/4_eMHBJ?token=<token>&client_id=532&ssb=weblogin&...`；Mac 端用 CoreImage `CIQRCodeGenerator` 本机绘制真实二维码，不截图、不输出 token；
4. **轮询**：`GET https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?client_id=532&v=1.2&token=<token>&request_id=<uuid>`，状态 `50004001`/`2000000+ok` 为等待，`50004002` 等为过期/取消，`2000000` 且 `data.members.service_ticket` 非空为已授权；
5. **手工 Cookie Jar 与重定向接收**：`URLSession` 关闭自动 Cookie（`httpShouldSetCookies=false`、`httpCookieAcceptPolicy=.never`），由 `QuarkAuthCookieJar` 显式解析每个响应的 `Set-Cookie`；`QuarkAuthRedirectDelegate` 在 3xx 重定向响应上同样捕获 `Set-Cookie`，且只允许跟随 HTTPS `quark.cn`/`*.quark.cn`；过期或空值 Cookie 会删除对应项；CAS 域名 Cookie 与网盘 Cookie 隔离，只有请求 host 匹配的 Cookie 会随请求发送；
6. **票据交换会话**：`GET https://pan.quark.cn/account/info?st=<service_ticket>&lw=scan`，带 `X-CSRF-Token: <ctoken>`、浏览器请求头与 CAS/pan Cookie Jar；响应 JSON 含 `success:false` 或 `AUTH_ERROR:50051` 时明确报过期/失败，不输出响应体（可能含账号信息）；
7. **补全 `__puus`**：官方 Web 票据可能只下发 `__pus`。若缺少 `__puus`，仅携带账号 Cookie 依次请求 `GET https://drive.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc` 和回退 `GET https://drive-pc.quark.cn/1/clouddrive/file/sort?...`，从 `Set-Cookie` 收集白名单 Cookie（`__pus,__puus,__kp,__kps,__ktd,__uid`）；若仍无 `__pus` 则返回明确错误请重新扫码；
8. **会话校验**：用组装好的账号 Cookie 请求 `GET https://drive.quark.cn/1/clouddrive/file/sort` 根目录；`status=200, code=0, data.list` 为数组才算有效，并吸收校验响应可能刷新的 Cookie；随后只把白名单 Cookie 按固定顺序组装成最终 `Cookie` 请求头；
9. **安全存储**：只通过注入的 `QuarkCredentialStore` 保存；App 使用 `KeychainQuarkCredentialStore(service: "dev.macbox.prototype.quark", account: "session")`，保存 `{cookie, savedAt}`，`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`。

安全约束与实测：

- `QuarkQRLogin` / `QuarkCredentials` 的 `description` 均对 token/URL/cookie 做脱敏；
- 不截图二维码，不在日志、Orca 消息、错误文案中输出 token、Cookie、service ticket 或完整播放地址；诊断仅允许输出 Cookie 名；
- 二维码过期时 App 在弹窗打开期间自动重新生成，不生成假二维码；
- 已实测：真实二维码创建且官方轮询返回等待（`LIVE_QUARK_QR_RESULT host=su.quark.cn waiting=true cookieNames=_UP_*... hasCSRF=true`）；主人扫码确认后官方交换与校验通过，Keychain 成功写入完整会话（Cookie 名 `__kp,__kps,__ktd,__pus,__puus,__uid`），MacBox 弹窗自动关闭；`QuarkAuthTests` 单测覆盖首页 prime、`X-CSRF-Token`、组合 `Set-Cookie`、清理 Cookie、`__puus` 补全、回退列表、缺 `__pus` 报错、会话校验与日志脱敏。

注意：这是夸克官方 Web/移动端扫码登录握手，并非夸克面向任意第三方应用公开的 OAuth 开发者协议；如后续夸克提供正式开放平台，应优先迁移到正式 OAuth。

## 5. 阿里云盘公开分享协议（已实现并实测）

实现位于 `AliyunClient.swift`，并已接入 `WoggClient` 的详情、选集、播放解析。协议依据当前官方分享页前端 `https://g.alicdn.com/aliyun-drive-fe/aliyun-drive/6.2.3-share/share/bundle.js`、开源 Alist `aliyundrive_share` 驱动（GPL-3.0，仅静态参考，不复制代码）以及真实公开分享请求验证；未使用任何账号凭据或绕过访问限制。

### 5.1 端点与请求

基础地址：`https://api.alipan.com`。请求带桌面浏览器 UA、`Origin: https://www.alipan.com`、`Referer: https://www.alipan.com/`、`X-Canary: client=web,app=share,version=v2.3.1`，JSON body；分享后续接口带 `x-share-token`，公开分享无需 `Authorization` 或登录 Cookie。

| 操作 | 方法与路径 | 关键参数/结果 |
|---|---|---|
| 分享令牌 | `POST /v2/share_link/get_share_token` | body `{share_id, share_pwd?}`；返回 `share_token`（约 7200 秒有效）、`expires_in`、`expire_time` |
| 目录列表 | `POST /adrive/v3/file/list` | 请求头 `x-share-token`；body `share_id`, `parent_file_id`（根 `root`）, `limit`, `order_by:"name"`, `order_direction:"ASC"`, `marker` 等；按 `next_marker` 翻页并递归目录；返回条目含 `file_id`, `drive_id`, `name`, `type`, `size` |
| 视频播放地址 | `POST /adrive/v2/file/get_video_preview_play_info_by_share` | 请求头 `x-share-token`；body `{share_id, drive_id, file_id, category:"quick_video", template_id:"", get_preview_url:true, get_subtitle_info:true}`；返回 `video_preview_play_info.meta{duration,width,height}` 以及 `quick_video_list` / `live_transcoding_task_list`，任务项含 `template_id`, `template_width`, `template_height`, `status`, `preview_url`（部分场景可能给 `url`） |

补充事实：

- 官方分享页的 `getTemplateList` 使用相同的 `get_video_preview_play_info_by_share` 请求参数；旧版 `/v2/file/get_video_preview_play_info` 在我们探测时只返回任务列表而不含 URL，`/v2/file/get_share_link_download_url` 返回 HTTP 410。
- 客户端从任务列表优先取 `quick_video_list`，否则取 `live_transcoding_task_list`，跳过 `status=failed`，按分辨率像素（回退按 `UHD/QHD/FHD/HD/SD` 模板优先级）选择最高画质；缺 URL 时返回明确的转码中/无播放信息错误。
- 429 `TooManyRequests` / `BlockException` 会映射为限流错误；短时间连续探测（约 6–8 次 API 调用）会触发，测试与实现应保持串行和最低必要请求。
- 分享错误映射：`ShareLink.Cancelled` → “分享已被分享者取消”；`ShareLink.Forbidden` → “分享被禁止访问或已失效”；`NotFound.ShareLink` → “分享不存在或已失效”；`ShareLinkTokenInvalid` → 提示重试；密码错误给出提取码错误；`AliyunShareToken.description`、`AliyunPlaybackInfo.description` 均不输出令牌和完整播放地址。

### 5.2 真实核心验证与官方 2 分钟试看限制（已实测）

用公开活跃视频分享（来自公开网页，非 Wogg）验证完整链路：

- `get_share_token` 匿名成功，令牌有效期 7200 秒；
- 递归目录列出 1 个视频文件 `名侦探柯南：万圣节的新娘（中配）.mkv`，大小 `2,092,088,531` 字节；
- 预览返回 FHD `1920×1080`，元数据 `duration=6625.301` 秒，`preview_url` 指向 HLS `ref_task.m3u8`；
- 实际 HLS playlist 为 12 个 10 秒分片、总时长 120 秒并带 `#EXT-X-ENDLIST`；AVPlayer 可加载、`readyToPlay` 并实际推进播放（currentTime 约 0.72 秒），duration 120 秒；
- 官方分享页前端明确标注“试看 2 分钟，保存或下载查看高清完整视频”，播放结束显示“试看结束，保存或下载查看高清完整视频 / 立即保存”；因此阿里云盘公开分享只能提供**官方 2 分钟试看**，不能宣称完整正片播放；
- 真实协议坑：HLS 分片 URL 的 `x-oss-process=if_status_eq_404{hls/ts,...}` 含原始 `{}`，直接按相对 URL 请求会被 OSS 返回 403 `SignatureDoesNotMatch`；将 `{`/`}` percent-encode 为 `%7B`/`%7D` 后返回 200 `video/MP2T`。AVFoundation 自身请求分片时会规范化该 URL（实测可正常推进播放），因此直接传入 `preview_url` 可用；若在其他客户端手写分片请求，需要同样规范化。
- Wogg 侧：此前扫描到含阿里云盘链接的详情（例如 `85515`《灵武大陆》等），对应分享返回 `ShareLink.Forbidden` / `ShareLink.Cancelled`（分享者取消或禁止公开访问）；本轮尝试重新抓取 `voddetail/136398.html` 仍被站点 Cloudflare 403 校验拦截，因此未能重放主人截图中的那条具体 Wogg 阿里云链接。新增单测覆盖阿里云盘链接解析、详情/选集、播放地址选择与错误映射，并用上述公开活跃分享做真实协议验证。

### 5.3 官方授权与完整播放边界

- 公开分享的令牌、列目录、试看播放均为匿名官方流程，不需要登录；未实现/未生成任何阿里云盘二维码。
- 官方授权现状（已核实）：分享页登录使用官方 `auth_endpoint/v2/oauth/authorize` 的 Web 授权页/iframe，开放平台正式接入需要审核通过的第三方应用（OAuth 2.0 授权码 + PKCE，换取 access/refresh token，见 `cloud-drive-auth-and-type3.md` 第 4 节）；当前未注册/未接入开放平台，也未写入任何阿里云盘凭据。若后续要支持本人网盘写入，应只使用官方 OAuth/扫码授权并把令牌放入 Keychain（拟用独立 service，例如 `dev.macbox.prototype.aliyun`），不得抓取或输出其他账号 Cookie。
- 完整播放路径已核实为官方“保存到本人云盘后播放”：分享页“立即保存”调用 `/adrive/v4/batch`，其中每个请求为 `POST /file/copy`，body `{file_id, share_id, auto_rename, to_parent_file_id, to_drive_id, overwrite}`，`tokenType:["auth","share"]`，需要登录授权与分享令牌。该操作会写入主人阿里云盘并占用配额，**本次未实现未调用、未写入或删除任何文件**。若主人要完整播放，需先单独说明待转存文件、大小、账号剩余配额与清理范围（仅删除本次转存返回的文件），获得明确授权并完成官方登录后再实施。

## 6. UC 网盘公开分享协议（已实现并实测）

实现位于 `UCClient.swift`，并已通过统一 `CloudDriveShareProvider` 接入 `WoggClient` 的详情、选集与播放解析；夸克与 UC 共用 `ShareCloudProtocolCore.swift` 的请求/响应/递归/令牌刷新/预览解析逻辑，避免复制两套相同网关代码。协议依据当前官方分享页前端 `https://g.alicdn.com/uc-cloud-drive-web-system/cloud-drive-web/2.21.6/share.js`、开源 Alist `drivers/quark_uc`（仅静态参考，不复制代码）与真实公开分享请求验证。Alist `quark_uc` 本身是登录态个人盘驱动，不是分享驱动，因此分享链路以官方 `share.js` 与实测为准。

### 6.1 端点与请求

基础地址：`https://pc-api.uc.cn/1/clouddrive`。请求带桌面浏览器 UA、`Origin: https://drive.uc.cn`、`Referer: https://drive.uc.cn/`、`Accept: application/json, text/plain, */*`，query 使用 `pr=UCBrowser&fr=pc`（官方拦截器还会附带 `withCredentials=true`；公开分享匿名请求无需 Cookie）。JSON POST 带 `Content-Type: application/json`；`QueryEncoding` 与夸克共用严格 RFC 3986 percent-encoding。公开分享无需 `x-clouddrive-st`，该头仅用于 H5/登录后接口预留。

| 操作 | 方法与路径 | 关键参数/结果 |
|---|---|---|
| 分享令牌 | `POST /share/sharepage/token` | JSON body `{pwd_id, passcode}`；匿名成功返回 `data.stoken`（约 44 字符）、`title`、`file_num`、`expired_type` 等 |
| 目录列表 | `GET /share/sharepage/detail` | query `pwd_id`, `stoken`, `pdir_fid`（根目录 `"0"`）, `_page`, `_size=50`, `_fetch_banner=1`, `_fetch_share=1`, `_fetch_total=1`；返回 `data.list`，目录 `dir=true/file_type=0`，文件 `dir=false/file_type=1`，每个文件含 `share_fid_token`；递归目录并只保留视频，限制深度 6、最多 60 个目录/1600 视频以防循环 |
| 新文件令牌 | `GET /share/sharepage/detail`（目标父目录） | 与夸克相同，`share_fid_token` 必须与当前 `stoken` 同源刷新；先取新 `stoken`，再列目标目录找 `fid` |
| 视频预览 | `GET /share/sharepage/video_preview` | query `pwd_id`, `stoken`, `fid`, `fid_token`, `pdir_fid`；返回 `data.preview_url` 是 **WebP 海报**，播放地址必须取 `data.play_info.url` |

补充事实：

- `play_info` 含 `url`, `format`, `width`, `height`, `duration`, `size`, `bitrate`, `codec`, `resolution`/`resoultion`, `finish`, `success`，`data` 还含 `accessable`, `right`, `trans_status`, `duration` 等。
- **时长语义**：`data.duration` 是源文件时长，`play_info.duration` 是实际预览视频时长；例如同一分享中的文件 `01.mkv` 源时长 1420 秒，但 `play_info.duration=120`、预览大小 `19,477,894` 字节；文件 `08.mkv` 源时长 1420 秒，`play_info.duration=1420`、大小 `27,277,062` 字节。播放器与 UI 必须使用 `play_info.duration`，不能把源时长当成可播放时长。
- 直链 Range 请求返回 HTTP 206 `Content-Type: video/mp4`、`Accept-Ranges: bytes`；该预览直链对 `HEAD` 可能返回 502，验证/播放器应使用 GET + Range（AVFoundation 实测正常）。不要下载完整大文件，仅取小范围验证。
- UC 网关错误码（来自官方 bundle 常量）：`41004 SHARE_FILE_NOTFOUND`、`41005 SHARE_FILE_ILLEGAL`、`41006 SHARE_NOT_EXISTS`、`41007 ERROR_PASSCODE`、`41008 NEED_PASSCODE`、`41009 DELETED`、`41010/41011 ILLEGAL`、`41012 CANCELED`、`41016 STOKEN_EXPIRED`、`41019 EXPIRED`、`41022/41023 AUDITING`、`41029 USER_SHARE_ILLEGAL`、`41031 USER_ACCESS_ILLEGAL`、`41036 UPLOAD_NOT_READY`、`31001 UNLOGIN`。`UCError` 映射为 `network`、`httpStatus`、`notAuthenticated`、`rateLimited`、`invalidResponse`、`apiError`、`shareUnavailable`、`emptyShare`；不存在分享返回 HTTP 404 但 body 仍是 JSON（`status=404, code=41006`），客户端必须解析非 2xx 的 JSON 错误体才能给出“分享不存在或已失效”。

### 6.2 真实核心验证与公开预览边界（已实测）

使用公开活跃视频分享 `https://drive.uc.cn/s/c7e41f79cfe24`（来自公开网页，非账号凭据；不记录 token/签名 URL）验证：

- `share/sharepage/token` 匿名成功，标题 `【4K】幻日的夜羽 -SUNSHINE in the MIRROR-`；递归目录列出 13 个 `.mkv` 视频；
- `video_preview` 匿名成功，`play_info` 为 `Super · 1440×810 · H264 · MP4`，`preview_url` 为海报 WebP，`play_info.url` 为 MP4 直链；Range GET 返回 HTTP 206、`video/mp4`；
- **预览时长因文件而异**：`01.mkv`（源大小 `3,598,657,082` 字节）实际 `play_info.duration=120` 秒，AVPlayer 可播放并推进到约 0.55 秒；`02.mkv` 实际 `play_info.duration=122` 秒；其余多数文件（如 `08.mkv`，源大小 `3,946,375,236` 字节）实际 `play_info.duration=1420` 秒，AVPlayer 可播放并推进到约 0.72 秒。也就是说 UC 公开预览并非统一 2 分钟，但也不能保证所有文件完整；客户端应如实展示 `play_info.duration`，不宣称全部完整正片；
- Wogg 站点本轮仍返回 Cloudflare 403，未绕过防护；本轮未在 Wogg 页面发现 UC 链接，使用上述公开活跃 UC 分享完成官方协议与播放验证，并已用单测覆盖 Wogg HTML 的 `uc.cn` 链接识别、详情/选集与 `wogg://uc/...` 选集地址。

### 6.3 官方授权、转存边界与待授权信息

- 当前 UC 实现**只调用只读公开分享接口**，不生成/展示二维码，不读取或保存任何 UC 账号凭据，也没有实现登录、转存或删除调用；因此 Keychain 中未写入 UC 凭据（未来如实现官方登录，必须使用独立 Keychain service，例如 `dev.macbox.prototype.uc`，不得输出或传输）。
- 官方 bundle 中的登录入口为 `https://broccoli.uc.cn/apps/ZY5qIZiK/routes/scan_login?...`（另有手机号/密码登录 URL）；登录成功后拦截器才携带账号 Cookie 与 `x-clouddrive-st`。本轮未发起登录。
- 官方转存流程（仅静态核对 bundle，**未调用**）：`POST https://pc-api.uc.cn/1/clouddrive/share/sharepage/save`，body 字段为 `to_pdir_fid`、`fid_list`、`fid_token_list`、`pwd_id`、`stoken`、`pdir_fid`（H5 变体带 `x-clouddrive-st` 头）；随后 `GET /1/clouddrive/task?task_id=...&retry_index=...` 轮询任务。该流程需要登录会话，会把分享文件写入主人 UC 网盘并占用配额。若后续主人要求完整播放被限制为 120 秒的文件，需先通过协调者单独请求授权，并明确目标文件（例如上述 `01.mkv`，源大小 `3,598,657,082` 字节）、目标目录、配额与仅清理本次转存 `savedFID` 的范围；未获明确同意前不得写入或删除。

## 7. 登录后完整播放路径

### 7.1 已实测：带会话请求 `video_preview`

`WoggClient.resolvePlaybackURL(for:credentials:)` 已把会话 Cookie 传给 `QuarkClient.videoPreview`，并报告 `usedQuarkSession`、清晰度、格式、元数据时长。真实会话下复测仍只返回 121 秒预览（见 3.2 节结论），因此公开分享预览无法承担完整正片播放。

### 7.2 官方“转存到本人网盘 + 播放/删除清理”路径（已实现协议层，默认 gated，需主人同意）

公开开源实现（Alist `quark_uc` 驱动与 `quark-auto-save`）使用的官方接口，已等价实现于 `QuarkClient` 和 `WoggClient.resolveFullPlaybackURL`：

- 转存：`POST https://drive.quark.cn/1/clouddrive/share/sharepage/save`，query `pr=ucpro&fr=pc&uc_param_str=&app=clouddrive&__t=...&__dt=...`，body：`fid_list`、`fid_token_list`、`to_pdir_fid`（默认 `"0"` 根目录）、`pwd_id`、`stoken`、`pdir_fid`（来源父目录）、`scene:"link"`，附带登录 Cookie；返回 `data.task_id`；
- 任务轮询：`GET https://drive.quark.cn/1/clouddrive/task?task_id=<id>&retry_index=<n>&pr=ucpro&fr=pc...`，`data.status == 2` 表示完成，返回 `data.save_as.save_as_top_fids` 作为转存后的自有 `fid`；
- 自有文件在线播放：`POST https://drive.quark.cn/1/clouddrive/file/v2/play/project`，body `{"fid": fid, "resolutions": "low,normal,high,super,2k,4k", "supports": "fmp4_av,m3u8,dolby_vision"}`，从 `data.video_list[].video_info.url` 取流，按 `4k > 2k > super > high > normal > low` 选择最高可用清晰度；
- 下载地址（备选，未联机验证）：`POST https://drive-pc.quark.cn/1/clouddrive/file/download`，body `{"fids":[fid]}`，返回 `data[].download_url`；
- 清理（仅针对本次新建的测试转存文件）：`POST https://drive.quark.cn/1/clouddrive/file/delete`，body `{"action_type":2,"filelist":[fid],"exclude_fids":[]}` 并轮询返回任务；查询回收站 `GET /file/recycle/list`，再以 `POST /file/recycle/remove`（`{"select_mode":2,"record_list":[record_id...]}`）清除本次记录的回收站条目；`cleanupSavedFile(fid:cookie:)` 封装以上步骤。

安全与范围约束：

- 转存会写入主人的夸克网盘、占用配额，属于真实写操作；**主人明确同意前不得执行**。MacBox 当前相关 live 测试需同时满足 `MACBOX_RUN_LIVE_WOGG_SAVE_TESTS=1` 且只在获得授权后手工运行；
- 清理只允许删除本次转存返回的 `savedFID` 及对应回收站记录，不扫描、不触碰主人其他网盘内容；
- 默认目标为“古乐风华录”第 40 集（`40.mkv`，约 1.65GB）；另一个约 9MB 的 `video_*.mp4` 只是预告片，不能冒充正片完成验收；
- 若主人不选择转存，则最终只能如实报告“官方登录已成功、公开分享仅 121 秒预览、完整播放需官方转存授权”，不能绕过限制。

## 8. 与 UI 解耦的协议接口（Swift 参考 / Dart 迁移契约）

`Packages/MacBoxCore` 不依赖 SwiftUI/AppKit；`WoggClient`、`QuarkClient`、`QuarkAuthService`、凭证存储协议和解析器均为纯 Foundation（仅 Keychain 存储用 `Security`，封装在协议后）。UI 只持有模型并调用异步接口。迁移 Flutter/Dart 时建议保持以下契约：

```dart
abstract class CloudSiteClient {
  Future<CmsPage> search(String keyword, {int page = 1});
  Future<RawDetail> fetchRawDetail(String videoId);
  Future<VideoDetail> fetchDetail(String videoId);
  Future<ResolvedPlayback> resolvePlayback(
    Episode episode, {QuarkCredentials? credentials}
  );
}

abstract class QuarkAuth {
  Future<QuarkQrLogin> createQrCode(); // 返回官方 su.quark.cn URL，供本机渲染
  Future<QuarkQrPollResult> pollQrCode(String token);
  Future<QuarkCredentials> exchange(String serviceTicket);
  Future<QuarkCredentials> authorize(String token);
  QuarkCredentials? loadStoredCredentials();
  Future<void> clearStoredCredentials();
}

abstract class QuarkCredentialStore {
  Future<Uint8List?> loadCookieData();
  Future<void> saveCookieData(Uint8List data);
  Future<void> clearCookieData();
}
```

补充（阿里云盘公开分享，匿名无需登录）：

```dart
abstract class AliyunShareClient {
  Future<AliyunShareToken> getShareToken(String shareId, {String passcode = ''});
  Future<List<AliyunShareFile>> listShareFiles({
    required String shareId,
    required String shareToken,
    String parentFileId = 'root',
    int limit = 200,
    int maxPages = 50,
  });
  Future<List<AliyunShareFile>> listShareFilesRecursive({
    required String shareId,
    required String shareToken,
    int maxDepth = 8,
    int maxFolders = 80,
  });
  Future<AliyunPlaybackInfo> videoPreview({
    required String shareId,
    required String driveId,
    required String fileId,
    required String shareToken,
  });
}
```

补充（统一云盘 provider 接口，Swift 已实现，Dart 建议同形）：

```dart
enum CloudDriveProviderKind { quark, aliyun, uc }

class CloudDriveShareFile {
  final CloudDriveProviderKind provider;
  final String fileID;
  final String fileName;
  final bool isDirectory;
  final bool isVideo;
  final int? size;
  final String relativePath;
  final String? parentID;
  final String? fileToken; // Quark/UC share_fid_token
  final String? driveID;   // Aliyun
}

abstract class CloudDriveShareProvider {
  CloudDriveProviderKind get providerKind;
  Future<CloudDriveShareListing> loadShareListing(
    String shareId, {String passcode = ''}
  );
  Future<CloudDrivePlaybackInfo> playbackInfo({
    required CloudDriveShareFile file,
    required String shareId,
    String passcode = '',
    String? cookie,
  });
}
```

- Swift 中 `QuarkClient`、`AliyunClient`、`UCClient` 均实现 `CloudDriveShareProvider`；`WoggClient.fetchDetail` 只按 `CloudDriveProviderKind` 遍历 provider，`resolvePlaybackURL` 只构造统一 `CloudDriveShareFile` 并调用 `playbackInfo`，不复制各网盘目录/播放逻辑。
- 夸克与 UC 共用 `ShareCloudProtocolCore`（`ShareCloudProtocolConfig` 配置 base URL/query/UA/Origin/pageSize），Dart Core 可按同样配置表实现，无需为 UC 另写一套 token/detail/preview 状态机。
- 阿里云盘保留其独立 REST 协议，但通过同一 `CloudDriveShareProvider` 适配器输出统一模型。

补充（官方完整播放/清理路径）：

```dart
abstract class QuarkDriveClient {
  Future<String> saveShareFile({
    required String shareId,
    required String stoken,
    required String fid,
    required String fidToken,
    required String cookie,
    String toPdirFid = '0',
    String pdirFid = '0',
  }); // returns task_id
  Future<QuarkSaveTaskState> waitForSaveTask(String taskId, String cookie);
  Future<QuarkPlaybackInfo> playProjectVideo(String fid, String cookie);
  Future<int> cleanupSavedFile(String fid, String cookie);
}

abstract class CloudSiteClient {
  Future<ResolvedPlayback> resolveFullPlayback(
    Episode episode, {required QuarkCredentials credentials}
  );
}
```

模型字段（与 Swift 模型对应）：

- `CmsPage { items, page, pageCount, total }`；`CmsVideoSummary { id, name, posterUrl, remarks, year, typeName }`
- `VideoDetail { summary, content, director, actors, area, playSources }`；`PlaySource { id, name, episodes }`；`Episode { id, title, rawUrl }`
- `RawDetail { summary, ..., cloudLinks }`；`CloudLink { id, provider, url, title, shareId, passcode }`
- `Episode.rawUrl` 使用 `wogg://quark/<shareId>/<fid>?token=<fidToken>&pdir=<parent>&name=<file>`、`wogg://aliyun/<shareId>/<fid>?name=<file>&drive=<driveId>&pwd=<passcode>` 或 `wogg://uc/<shareId>/<fid>?token=<fidToken>&pdir=<parent>&name=<file>&pwd=<passcode>` 自定义 scheme，UI 不解析业务字段（`WoggEpisodeURL.make`/`makeAliyun`/`makeUC`/`parse` 保持兼容）
- 统一模型：`CloudDriveProviderKind { quark, aliyun, uc }`、`CloudDriveShareFile`、`CloudDriveShareListing`、`CloudDrivePlaybackInfo`、`CloudDrivePlaybackOptions`；UC 对应 `UCError`（`network`, `httpStatus`, `notAuthenticated`, `rateLimited`, `invalidResponse`, `apiError(code?, message)`, `shareUnavailable`, `emptyShare`），公开分享接口返回错误均为中文可读错误，不暴露 token/Cookie/播放 URL
- `ResolvedPlayback { url, format, qualityLabel, resolution, width, height, codec, duration, usedQuarkSession, savedFID? }`
- `AliyunShareToken { shareToken（仅协议层持有，描述脱敏）, expireTime?, expiresIn? }`；`AliyunShareFile { fileID, driveID, parentFileID?, name, type, size?, relativePath, isFolder }`；`AliyunPlaybackInfo { url（描述脱敏）, templateID, width?, height?, duration?, qualityLabel }`
- `QuarkSaveTaskState { taskID, status?, savedFIDs, errorMessage? }`；`QuarkRecycleRecord { recordID, fileName?, fileSize?, ... }`；`QuarkPlaybackInfo { url, format, qualityLabel, resolution, width, height, codec, duration }`
- `QuarkQrLogin` 仅暴露官方登录 URL 与创建时间，不暴露 token 字段；二维码可用任意跨平台二维码库渲染

可移植错误枚举：`WoggHtmlChallenge`（触发访问校验）、`NoSupportedCloudLinks(providers)`、`InvalidCloudLink`、`QuarkNotAuthenticated`、`QuarkApiError(code,message)`、`QuarkQrExpired`、`QuarkShareEmpty`、`QuarkInvalidResponse(detail)`（会话补全缺 Cookie、校验失败、转存结果缺字段等）、`QuarkHttpStatus(code)`。Swift 对应 `QuarkError` 的 `invalidResponse`/`httpStatus`/`notAuthenticated`/`apiError`/`expiredOrCancelled`/`emptyShare`/`network`；阿里云盘对应 `AliyunError`：`network(detail)`、`httpStatus(code)`、`invalidResponse(detail)`、`apiError(code,message)`、`shareUnavailable(message)`、`rateLimited`、`emptyShare(message)`；各平台 UI 只做文案映射，不在协议层写 UI 或弹窗。

## 9. 已核实证据（无凭据）

- `swift test`：100 项执行，8 项条件/实时网络测试跳过，0 失败；覆盖严格编码、fid token 绑定、官方二维码登录链（prime/`X-CSRF-Token`/重定向与组合 `Set-Cookie`/`__puus` 补全/校验）、转存任务/选最高清晰度/回收站删除、阿里云盘分享令牌/递归列目录/最高画质预览选择/错误映射与描述脱敏、UC 公开分享令牌/递归目录/新 fid token/预览解析/非 2xx JSON 错误映射/`play_info.duration` 优先/`wogg://uc/...` 选集地址与统一 provider 一致性等协议行为；
- 真实阿里云盘协议（`MACBOX_RUN_LIVE_ALIYUN_TESTS=1 swift test --filter AliyunTests/testLiveAliyunPublicSharePlayback` 通过）：公开活跃视频分享匿名 `get_share_token` → 递归列表 → FHD `get_video_preview_play_info_by_share` → HLS 200（120 秒官方试看）→ percent-encode 分片 URL 200 `video/MP2T` → AVPlayer 可播放并推进；元数据 6625 秒与 120 秒试看的差异已按官方前端“试看 2 分钟”确认并如实记录；
- 真实 UC 网盘协议（`MACBOX_RUN_LIVE_UC_TESTS=1 swift test --filter UCTests/testLiveUCPublicSharePlayback` 通过）：公开活跃分享 `c7e41f79cfe24` 匿名 token → 递归列出 13 个视频 → `video_preview`（`Super · 1440×810 · H264 · MP4`）→ MP4 Range GET HTTP 206 `video/mp4` → AVPlayer readyToPlay 并推进播放；`01.mkv`（3,598,657,082 字节）实际预览时长 120 秒，`08.mkv`（3,946,375,236 字节）实际预览时长 1420 秒，均验证可播放；详细证据见 `TestEvidence/uc-live-verification.md`；
- 真实网络（`MACBOX_RUN_LIVE_WOGG_TESTS=1`）：
  - Wogg 搜索“古乐风华录”返回 2 条，详情 `136397` 有 3 个夸克来源，剧集数分别 2/37/82；
  - 首集 6db/40.mkv 等解析 HLS，质量标签 `Super · 1440×600 · H264 · HLS`，HTTP 200；
  - 未登录 AVPlayer 三项样本均 readyToPlay，但时长均约 121 秒（公开预览限制）；
  - 夸克二维码创建成功且官方轮询状态为 waiting（诊断只打印 Cookie 名与 `hasCSRF=true`）；
- 真实扫码（主人操作）后：
  - 官方交换、`__puus` 补全与根目录校验成功；Keychain 会话保存成功，Cookie 名 `__kp,__kps,__ktd,__pus,__puus,__uid`；
  - MacBox 二维码弹窗自动关闭；未截图、未记录二维码或凭据；
  - 登录后 `video_preview` 仍为 121 秒 HLS，AVPlayer 时长 121 秒；分享 `fid` 直接请求 `/file/v2/play/project` 返回 HTTP 400；
- Keychain 回环测试通过（使用独立测试 service）；
- 官方转存/完整播放 live 测试 `testLiveWoggFullPlaybackViaOfficialSave` 已实现并默认跳过，仅在主人明确同意后以 `MACBOX_RUN_LIVE_WOGG_SAVE_TESTS=1` 运行；一旦取得本次 `savedFID`，无论后续播放成功还是抛错都会先调用 `cleanupSavedFile`（移入回收站并按 fid 精确查找对应记录后清除）；
- UI：Debug/Release 在临时状态目录下真实展示“夸克网盘扫码登录”弹窗，AX 确认二维码图片与等待状态；不截图、不记录二维码内容。

## 10. 仍待完成 / 风险

1. 等待主人对 Item 64 的授权选择；明确同意前不转存、不删除任何网盘文件；
2. 若同意转存正片：运行官方 `saveShareFile → waitForSaveTask → playProjectVideo` live 测试，验证清晰度实选值、时长 >121 秒、拖动到 121 秒之后、播放状态，再调用 `cleanupSavedFile` 删除本次转存 `savedFID` 并清理本次回收站记录，回读确认；若只同意预告片，则只验证传输/协议，不冒充正片完成；
3. 百度网盘链接明确不支持；阿里云盘公开分享详情/选集/2 分钟试看已实现并实测，完整播放需官方保存到本人云盘并占用配额，等待主人单独授权（需先说明文件、大小、配额、清理范围；当前未实现/未调用任何写入或删除）；
4. UC 网盘公开分享详情/递归选集/公开预览已实现并实测；公开预览时长因文件而异（部分 120 秒、部分完整），完整播放被限制时需登录并官方转存到主人 UC 网盘，当前未实现/未调用任何 UC 登录、写入或删除；如主人需要，需先单独说明目标文件（如 `01.mkv`，3,598,657,082 字节）、大小、配额与清理范围并获明确授权；
5. 公开 `csp_WoGGGuard` 结构若改版，需更新 HTML 选择器或协议；遇到校验页将显示明确错误而不是静默空列表；
6. `AppModel.availableSites` 已对重复站点定义去重，避免公共配置重复 `SiteEntry.id` 导致 SwiftUI/字典崩溃；该修复属于共享模型层，不改多仓库/源管理模块内容；
7. 当前 SwiftUI 播放页仍走公开预览路径（夸克 121 秒、阿里云盘官方 2 分钟、UC 视文件 120 秒或完整）；协议层已提供夸克完整播放接口，后续迁移或接入界面时应加显式用户确认与对应清理策略，避免自动写入用户网盘；阿里云盘/UC 网盘完整播放同样需要先获得单独授权并接入官方登录/转存协议。
