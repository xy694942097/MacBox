# Item 76 第二阶段验证证据与剩余事项

日期：2026-12-21（本地 macOS 27.3 arm64，Node 22.22.2）

第二阶段目标：在现有 Electron + React + TypeScript 共享 Core 与受限 IPC 上，接入 Wogg 页面搜索/详情/选集，以及夸克、阿里云盘、UC 网盘官方公开分享的目录解析与预览播放地址；只读公开分享接口，不登录、不转存、不写入、不删除，不读取或输出真实 Cookie/token。

## 1. 实现范围

- **Wogg**：`src/core/wogg.ts` 实现公开 HTML 搜索、详情、云盘链接解析与 `wogg://` 选集编解码；`WoggClient` 使用浏览器 UA/Referer、不携带 Cookie；遇到 Cloudflare/访问校验返回 `WoggAccessRestrictedError`，明确提示不会绕过。
- **夸克 / UC**：`src/core/shareCloudCore.ts` + `quarkClient.ts` / `ucClient.ts`，复用 `CloudDriveShareProvider`。仅使用 `POST share/sharepage/token`、`GET share/sharepage/detail`、`GET share/sharepage/video_preview`；严格 RFC3986 查询编码；播放时使用同一 stoken 重新获取 `share_fid_token`；解析目录递归、排序和预览信息；UC 使用 `play_info.duration` 作为实际预览时长并映射网关错误码。
- **阿里云盘**：`src/core/aliyunClient.ts` 仅使用 `get_share_token`、`adrive/v3/file/list`、`get_video_preview_play_info_by_share`；递归目录、`X-Canary`/Origin/Referer 请求头、最高可用清晰度选择、预览 URL 中 `{}` 规范化为 `%7B`/`%7D`、分享/提取码/限流错误映射。
- **脱敏**：`src/core/redaction.ts` 对错误消息中的 stoken/fid_token/share_token/passcode/cookie、敏感查询参数和带签名 URL 进行隐藏；单元测试断言异常中不出现上述秘密。
- **IPC 与界面**：新增受限 `cmsResolvePlayback` 通道；Wogg 预置站点随默认源自动载入；详情页/播放器显示云盘公开预览限制、隐藏原始 `wogg://` 与签名播放地址；保留 HTML5 + hls.js 仅支持 MP4/M3U8 的边界，不宣称 MKV/ASS 支持。
- **只读边界**：代码中不存在云盘登录、保存/转存、写入、删除或排序修改接口；不读取磁盘 Cookie 或系统凭据。

## 2. 单元测试

- 命令：`cd desktop && npm test`
- 结果：**5 个单测文件通过，53 个测试通过；另 1 个需显式开启的真实网络测试默认跳过**。
- 覆盖：Wogg 搜索结果、详情元数据、云盘链接去重/提取码、仅不支持网盘报错、Cloudflare 403 错误且无 Cookie 请求；Quark/UC 公开分享目录递归、预览解析、严格查询编码、同 stoken 刷新 `share_fid_token`、错误码/非 2xx JSON 映射；Aliyun 递归列表、清晰度选择、花括号编码、错误映射；所有 provider 的异常脱敏（stoken、fid_token、share_token、passcode、cookie、签名 URL）。

## 3. 真实验证（每个 provider 一次核心链路，未做矩阵/UI 套件）

证据文件：`desktop/artifacts/phase2-live-evidence.json`（本地生成，已忽略）。不记录登录态、Cookie、token 或完整签名播放地址。

- **Wogg 公开网页（受限）**：单次请求 `GET https://www.wogg.net/vodsearch/-------------.html?wd=古乐风华录` 返回 `HTTP 403`，页面标题 `Just a moment...`（Cloudflare 访问校验）。按约束未绕过防护，未重复尝试；因此 Wogg 真实搜索/详情/选集链路在当前网络不可用，HTML 解析与选集装配由单元测试覆盖。
- **夸克公开分享（本机被 hosts 限制）**：使用已知公开活跃分享 ID（未使用任何登录信息）调用 `loadShareListing` 一次，在到达源站前失败于 `CloudDriveProviderError(network): 夸克请求失败：fetch failed`。原因：本机 `/etc/hosts` 将 `drive.quark.cn`、`pan.quark.cn` 等映射到 `127.0.0.1`（`##+sec`）；未绕过本机网络限制，未进行第二次尝试。协议编码/目录/预览/错误与脱敏由单元测试验证。
- **阿里云盘公开分享（通过）**：使用公开活跃分享 ID，未使用 Cookie/登录。`loadShareListing` 递归列出 1 个视频（`名侦探柯南：万圣节的新娘（中配）.mkv`，约 2.09GB）；`playbackInfo` 返回 HLS 预览地址（host `cn-beijing-video-preview.aliyundrive.net`），清晰度 `1080P · 1920×1080 · HLS`，源元数据时长 6625.301s。最小播放探测：m3u8 播放列表 HTTP 200（`audio/x-mpegurl`，`#EXTM3U`，12 个 `#EXTINF` 分段），首个 TS 分段 HTTP 200（`video/MP2T`，读取 2048 字节，Content-Length 3362944）。注意：该次阿里云盘官方接口返回约 2 分钟试看，不能据此推断所有公开分享都有固定上限；界面显示官方预览提示，不宣称完整正片播放。
- **UC 网盘公开分享（通过）**：使用一个公开活跃分享（分享 ID 已脱敏），匿名访问。递归列出 13 个视频（标题 `【4K】幻日的夜羽 -SUNSHINE in the MIRROR-`）；`playbackInfo` 返回 MP4 预览地址（host `dl-c-sz-cf.pds.yun.cn`），质量 `Super · 1440×810 · H264 · MP4`，`play_info.duration=120s`（不使用源文件 1420s 作为预览时长）。最小播放探测：Range GET `bytes=0-1023` 返回 HTTP 206、`video/mp4`、`Content-Range: bytes 0-1023/19477894`，读取 1024 字节。

## 4. macOS 构建与启动冒烟

- `npm run build`：node/web 两套 TypeScript typecheck 通过，electron-vite 构建成功。
- `npm run package:mac`：electron-builder 26.18.0 生成 `desktop/release/mac-arm64/MacBox.app`，`CFBundleShortVersionString = 0.2.0-phase2`，未签名（`identity: null`）。
- 打包应用最小启动冒烟（隔离 `MACBOX_STATE_DIR`，不触碰 `/Applications/MacBox.app`）：自动载入 4 个预置站点（淘片采集、虎牙采集、360采集、玩偶哥哥）；`window.macbox` 包含 `cmsResolvePlayback`；点击玩偶哥哥显示第二阶段说明与 Cloudflare/预览/格式限制提示；无页面运行时错误。证据：`desktop/artifacts/phase2-boot-smoke.json`。
- 未修改 `/Applications/MacBox.app`、`scripts/sdlc/`、`docs/development/sdlc-harness.md`、`.github/workflows/sdlc-harness.yml`；未 commit/push/PR。

## 5. 剩余事项 / 限制（不代表 Item 76 全部完成）

1. **Wogg 真实链路**：当前网络源站 Cloudflare 403，未绕过；需在可正常访问 Wogg 公开网页的网络环境复测搜索/详情/选集。
2. **夸克真实链路**：本机 `/etc/hosts` 将夸克域名映射到 127.0.0.1，真实公开分享链路未能到达源站；需在未被本机 hosts 限制的环境用公开活跃分享复测 token→目录→preview。
3. **Wogg→云盘端到端真实链路**：因 Wogg 403 未完成；阿里云盘、UC provider 已分别通过一次核心链路验证。
4. **播放引擎边界**：仍为 HTML5 + hls.js，仅支持 MP4/M3U8；MKV/ASS/FLV 等不支持，libmpv 原生嵌入未接入。当前真实探测选中文件为 MKV，云盘预览接口返回的仍是可播放的 HLS/MP4 试看片段，不代表本地直接支持 MKV 容器。
5. **云盘能力**：无登录、转存、写入、删除；不做完整正片播放保证；公开预览可能存在约 2 分钟或其他时长限制。
6. **Windows**：CI 配置仍为独立 `desktop-build.yml`，本机未执行 Windows 真实构建/启动，未触发远端 CI。
7. **配置导入/交互**：本地 JSON 文件导入、云盘登录 sheet、完整源兼容矩阵等尚待补齐。

## 6. Item 95 真实 Wogg → 阿里云盘 → HTML5 复验（2026-12-21）

本节是当前复验结果，更新第 3/5 节中 Wogg 403 导致端到端未验证的历史状态；没有修改或绕过 Cloudflare/hosts。

- 真实搜索 `不灭钻石` 返回《JOJO的奇妙冒险 不灭钻石》（详情 ID `83874`），详情页包含阿里云盘公开分享，不需要换用其他词条。
- `MACBOX_LIVE_WOGG_ALIYUN=1 npm test -- tests/liveWoggAliyun.test.ts` 通过：同一核心依次完成搜索、详情分享识别、阿里云盘文件/选集列表、播放地址解析，以及有界媒体前缀读取；测试不输出分享令牌或签名 URL，不写 artifacts。
- `node scripts/verify-wogg-aliyun.mjs` 使用构建后的 Electron 和隔离临时状态跑通真实 UI/IPC：阿里云盘线路返回 **39 集**，选择第 `01` 集后 HTML5 + hls.js 实际进入 `播放中`，`currentTime=1.240164s`、`readyState=4`、`paused=false`，解码画面 **1920×1080**。
- 该资源当次官方播放列表时长为 **120 秒**，因此本次验收证明的是公开分享官方试看播放，不是完整正片。Item 95 当时关于“完整播放需保存到本人网盘”的概括不准确，已由 Item 105 改为以实际播放列表为准；本应用仍不执行保存/转存、写入或删除，也没有绕过登录、试看、访问控制或付费限制。
- 全程未登录、未请求扫码、未转存，未截图或生成 artifacts；只由 HTML5 流式播放足够验证的片段，未下载或再分发完整媒体。阿里云盘 QR+PKCE 的 `client_id` 审核/`AppNotExists` 阻塞没有变化，本轮未将其包装成可用登录。
- 未覆盖 `/Applications/MacBox.app`，未 commit/push/PR。

## 7. Item 105 同资源公开播放链路复核（2026-12-21）

`MACBOX_LIVE_ALIYUN_COMPARE=1 npm test -- tests/liveAliyunCompare.test.ts` 是显式开启的同资源只读比较测试；默认跳过。它只读取少量 API/播放列表数据，不记录 token、Cookie 或签名 URL，不写 artifacts，不下载完整媒体。

### 源码核对

- FongMi/TV：`fongmi` 分支 `9dfad58084acdb91f70ae00c2af5e6b3a867dade`，GPLv3；应用动态加载 spider，默认源码树没有阿里云盘实现。
- FongMi/CatVodSpider：当前 `b6a71ea8904d8d2e97492d7889570d97f162c4ed` 已移除旧文件/云盘 spider；历史 `AliYun.java` 取自 `edd26315f453a4967a85048dbfd6aaf4537df5b5`（2024-09-17），该历史版本没有 LICENSE/COPYING。只核对协议，没有复制其实现。
- 历史 FongMi 的匿名“分享原画”使用 `get_share_link_download_url`；转码/“代理普画”则先复制到本人网盘、使用 OAuth 调播放接口，之后删除临时文件，不属于匿名公开分享能力。其 HLS 代理刷新的是即将过期的分片签名 URL，不会把带 `ENDLIST` 的 120 秒列表自动变成长片列表。
- Alist：`719a4931ff6e271383a7d3cbf220f2001f1932dd`，AGPLv3。分享列表可以匿名，但原画链接和转码请求会附加账号 `Authorization: Bearer ...`，不能作为匿名公开分享等价链路。

### 同一《不灭钻石》第 01 集实测

- `category=quick_video`：HTTP 200，元数据 `duration=1424.214`；FHD 任务可用，但播放列表只有 12 个分片、`EXTINF` 合计 120 秒、`#EXT-X-ENDLIST`、`#EXT-X-MEDIA-SEQUENCE:0`。
- `category=live_transcoding`：HTTP 200，元数据时长相同；FHD 列表同样为 12 个分片、120 秒、`ENDLIST`、序列 0。Android/FongMi 风格请求头也得到同样结果。
- 因此 120 秒不是本轮可通过刷新延续的滑动播放列表；元数据时长、HTTP 200 或把播放头跳到 120 秒之后都不能证明连续播放。
- 匿名 `POST https://api.alipan.com/v2/file/get_share_link_download_url`（Web 与 Android/FongMi 风格请求头，含 `expire_sec=600`）均返回 HTTP 410、空响应体，没有 `download_url`。历史域名 `api.aliyundrive.com` 在本机连接 `127.0.0.1:443` 被拒绝；没有修改或绕过 hosts/DNS。

### 修正与验收边界

- `aliyunClient.ts` 改为请求 `live_transcoding` 并优先使用 `live_transcoding_task_list`，`quick_video_list` 仅作回退；这是对转码语义的修正，但对本资源实测没有延长播放。
- 删除“公开分享固定只有两分钟”及“完整播放只能转存”的笼统文案，改为按实际列表说明。保留只读、无账号令牌、无转存/写入/删除边界。
- 截至本次复核，没有已验证的匿名公开路径能让该资源超过 120 秒，也没有进行伪造 seek 或重复 UI 冒烟。Item 105 的“真实连续播放超过两分钟”验收未通过，因此未安装 MacBox 2；正在运行的 MacBox 保持不动。

## 8. Item 105 阿里云盘官方消费者扫码与登录后播放复核（2026-12-21）

### 官方登录路径

- 当前官方网页 `https://www.alipan.com/sign/in` 使用官方消费者 OAuth 授权码流程；其内嵌登录页 `https://passport.alipan.com/mini_login.htm` 的页面配置明确提供 `/newlogin/qrcode/generate.do` 与 `/newlogin/qrcode/query.do`，状态包括 `SCANED`、`CONFIRMED`、`EXPIRED`、`CANCELED`。
- 该消费者扫码链路使用官网自身的 `appName=aliyun_drive`、`fromSite=52`，确认结果的 `bizExt.pds_login_result` 返回 access/refresh token；没有借用 TVBox、Alist 或其他第三方应用的 client_id、secret、refresh token。
- 这与夸克官方 QR 票据换 Web Cookie 不同，也不同于需要 MacBox 自己注册/审核 client_id 的开放平台 OAuth/PKCE；旧 `AppNotExists` 不再被当作消费者网页登录不可用的证据。
- 实现仅允许官方 HTTPS 端点，CSRF、QR 轮询键和令牌留在主进程；只通过 safeStorage 加密保存 `aliyun.session.bin`，受限 IPC 不返回 Cookie/token，支持刷新、过期、取消、退出登录和成功后的状态自动刷新。

### 真实授权与只读校验

- 独立测试应用展示真实官方二维码，主人使用阿里云盘 App 扫码确认；随后界面自动更新为“阿里云盘已登录”，官方 `/v2/user/get` 身份校验及本人网盘根目录 `limit=1` 列表校验通过。
- 重启测试应用后安全会话自动恢复，没有重新请求二维码。聚焦测试 4 文件 27 项通过，typecheck/build 通过。
- 凭证只存在隔离测试配置的 safeStorage 加密文件中；没有读取、打印、截图或通过 Orca 传输 Cookie/token。

### 登录不等于公开分享完整播放

- 登录后，主进程把 access token 仅在内存中传给 `AliyunClient`，优先只读调用 `v2/file/get_share_link_download_url`，不执行分享文件复制。失败则回退公开预览，并在界面明确说明。
- 对《JOJO的奇妙冒险 不灭钻石》第 01 集，已登录下三种组合（Web/Android 请求头、是否携带 `drive_id`）均返回 **HTTP 410、空响应、无 `download_url`**。因此当前官方域名上的历史“分享原画”路径没有为该资源提供完整播放。
- 真实 UI 起播仍显示 `1080P · 1920×1080 · HLS · 阿里云盘`，即公开预览回退；超过两分钟验收失败，未伪造 seek，也未把元数据时长作为成功证据。
- 当前官网 `aliyun-drive/6.8.12-web/web/bundle.js` 对分享文件仍调用 `get_video_preview_play_info_by_share` 的 `quick_video` 预览。历史 FongMi `edd26315...` 的“分享原画”使用上述已返回 410 的接口；其“转存原画”和“代理普画”会先通过 `adrive/v2/batch /file/copy` 复制到本人网盘，再调用本人文件原画/转码接口，并可能删除临时副本。
- 本轮没有转存、写入、删除或清理。完整播放验收未通过，未安装 MacBox 2、未覆盖 `/Applications`，原 MacBox 未停止；若要走 TVBox/影视仓的转存路径，仍需主人对具体文件另行明确授权。

## 9. Item 105 单文件临时原画路线纠偏与实测状态（2026-12-21）

### Bot 源码调研与当前官网证据

- Bot Item 111 的正式报告为 `/Users/xianyi/orca/reference-repos/tvbox/box-cloud-playback-analysis.md`。其固定宿主快照只含外部 spider 加载与 proxy；阿里机制来自 FongMi/CatVodSpider 历史提交 `edd26315...`。
- 历史阿里实现有三条路径：`分享原画` 不复制；`转存原画` 复制当前单集后调 `openFile/getDownloadUrl`；`代理普画` 也先复制再调 `openFile/getVideoPreviewPlayInfo`。因此 MacBox 缺的不是更多匿名 preview 请求，而是单集复制后的本人文件取址。
- 历史 Open 路径使用另一套 Open OAuth token，且授权码/刷新经过第三方 AList 服务。后续用户明确允许本次功能验证使用源码同款第三方客户端配置和换票；每次确认界面会披露该外发行为，Open access/refresh token 只在主进程内存使用，不保存、不进入 IPC 或日志。
- 当前官网 `aliyun-drive/6.8.12-web/web/bundle.js` 明确区分：消费者 auth token 调 `/file/get_download_url` 与 `/file/get_video_preview_play_info`；Open token 才调 `/adrive/v1.0/openFile/getDownloadUrl` 与 `openFile/getVideoPreviewPlayInfo`。消费者接口实测未取得可用原画后，最终实现改为源码同款 Open 原画链路，不把两种 token 混用，也不把 HLS 转码当作完整 4K 证明。
- 历史 FongMi 快照的 AList 应用标识今天已返回 `AppNotExists`。当前维护的 AList QR 工具（`alistgo.com/tool/aliyundrive/request`）改用新应用标识、`alistgo.com` 回调、`/oauth/authorize` 页面及 `api.alistgo.com/alist/ali_open/code|token`；MacBox 用标准 URL 编码调 `/oauth/users/authorize` 获取授权码，并解析当前响应 `redirectUri` 中的 code。本人文件取址使用当前 AList 相同的官方 `openapi.alipan.com/adrive/v1.0/openFile/getDownloadUrl`。

### 一次授权内的真实尝试与清理

- 目标是《JOJO的奇妙冒险 不灭钻石》第 01 集，源文件 ID `6635a30b9a44ada033224e068daebb6b796372dc`、名称 `01.mp4`、大小 `559741579`，分享 ID `zb348Jing2v`；每次尝试前后均只读核对根目录和回收站，不扩大文件范围。
- 初次复制因内部 `/file/copy` 请求缺少 `share_id` 被 `InvalidParameterNotMatch.ShareId` 拒绝，未留下副本。补齐与分享令牌对应的 `share_id` 后，复制及新文件名称/大小/根目录回读成功，新临时文件 ID 为 `6b294eaed05d8957d629457caa77dbab263877d1`。
- 当时随后调用 `/adrive/v2/file/getVideoPreviewPlayInfo` 返回 `NotFound`，没有取得播放地址，更没有超过两分钟证据。普通删除批处理返回了无嵌套 body 的响应，旧解析器将其误报为清理失败；随后精确回读该新 ID 为 HTTP 404 / `NotFound.File`，根目录和回收站匹配均为空，确认没有残留。代码现接受删除 2xx 空响应，但仍必须回读 `trashed/notFound` 才算成功。
- 公开预览启动与确认暂停之间的 `play()/pause()` 竞态已修复：初始解析中禁用确认，真实脚本先等待公开预览自然播放，再提交单文件确认。

### 最终真实验收（通过）

- 单文件确认、准确元数据补全、复制参数、当前 AList Open 授权码解析与换票、一次 400 刷新重试、本人 Open 原画取址、主进程会话清理、任意 session ID 拒绝、失败重试与并发清理合并的 6 个聚焦测试文件共 **33 项**通过；完整单测 **111 项通过、3 项真实网络测试按默认配置跳过**；typecheck、electron-vite build、验证脚本语法及 `git diff --check` 通过。
- 第一次当前 Open 实测在 AList 换票阶段遇到一次连接超时；因换票发生在复制前，没有创建副本。另一次实测已自然播放至 572.52 秒并收到 4556209 字节二分钟后媒体数据，但当时总大小响应采集过滤器遗漏了不带 `.mp4` 路径的 CDN 响应，故没有判通过；该副本 `6b2957cccc1af0c7071e43e28f5ede77f1b931a5` 已删除并回读 `notFound`。之后一次在 7.62 秒暂停，同样未判通过，其副本 `6b2958f21fbb5d5b9b8e402bbc0c7d7ac5fad3b5` 已回读 `notFound`。
- 最终运行复制的新文件 ID 为 `6b295a03b3af46c168e04f198aae4f668e131a84`，名称/大小/根目录与授权目标一致。原画 MP4 **自然播放至 121.021738 秒**，`readyState=4`、`paused=false`，没有 seek；120 秒后新增真实媒体数据 **603000 字节**。三个媒体响应的总大小均为 **559741579** 字节，与源文件精确匹配；实际时长 **1424.213333 秒**，真实解码 **1920×1080**，所以本集不是 4K，不能将本次结果写成 4K 验证。
- 最终副本通过普通删除清理，精确回读为 `notFound`；随后只读复核根目录和回收站，二者对 `01.mp4` / `559741579` 的匹配均为空。未永久清空回收站，未操作源分享或其他选集。

### 安装与启动验证

- 真实播放和清理同时通过后执行 `npm run package:mac`。正常退出旧版，以 `ditto` 暂存新包，在暂存位置 ad-hoc 签名并严格校验后才替换 `/Applications/MacBox.app`；未操作用户状态或登录数据目录。
- 旧版完整保存在 `/Applications/MacBox.app.backup-item105-20261222`。安装后的 `/Applications/MacBox.app` 已通过 `codesign --verify --deep --strict` 并成功启动，进程 PID 为 `56361`；`CFBundleShortVersionString` 保持 `0.3.0-phase3`。
- 安装包与暂存包的 `Contents/Resources/app.asar` SHA-256 均为 `38c0892ab8e332e0a2121e8bea83056defd1fb6cb8752d0313d5f633f1dcd17a`。

## 10. Item 105 逐文件显式确认安全修正（2026-12-22）

- 删除了分享原画不可用时自动构造 `temporaryTransfer.confirmed = true` 的回退。普通 `cmsResolvePlayback` 只读；需要临时副本时仅返回 opaque、限时、一次性的确认 ID，以及用于展示的确切文件名和大小，不下发分享 ID、文件 ID、drive ID、凭据或签名地址。
- 主进程私有绑定窗口、站点、原始选集、分享和完整文件身份。确认前原子消费 challenge；取消、过期、窗口/站点/选集不一致、重复或并发确认均不会调用复制。renderer 没有提交任意文件 ID、路径或确认布尔值的通道。
- 生产播放器增加中文确认弹窗：明确根目录只创建一个临时副本、取消零复制、AList Open 内存会话外发授权，以及结束/切集/退出通常只普通删除本轮新副本，不清空回收站。保留新副本 ID/名称/大小/根目录核对、随机清理会话和 `trashed/notFound` 回读。
- 状态如实为 `transferConfirmationRequired: true`、`automaticTemporaryOriginal: false`。聚焦测试覆盖未确认零 `/adrive/v2/batch`、精确一次复制和清理、challenge 身份不匹配/取消/过期/重复/并发零额外操作；完整单测 **184 项通过、4 项按默认配置跳过**，typecheck、build、云盘登录 UI fixture 冒烟及 `git diff --check` 通过。
- 上述第 9 节是旧流程的历史证据，不代表本次逐文件确认 UI 已完成 4K 实测。
- 本轮针对唯一授权的《周杰伦 4K修复MV》/《【TG·CH】周杰伦 - 米兰的小铁匠 4K修复版.mp4》（`946510345` 字节）保留 `scripts/verify-cloud-4k-playback.mjs`：使用真实生产确认按钮，无网络限速、无 seek，要求真实 4K 解码、自然播放超过 121 秒、二分钟后媒体字节、精确源大小/约 240 秒时长，以及新副本精确删除和 root/回收站只读回查。
- 2026-12-22 在隔离的已登录 profile 中进行了两次真实 Electron 尝试（第二次前退避 120 秒）。两次均在确认弹窗出现之前由阿里云盘返回“请求过于频繁，请稍后重试”；`currentTime=0`、`duration=null`、`readyState=0`，没有确认点击、临时会话、媒体播放或新副本，脚本输出 `ALIYUN_CLEANUP_NOT_REQUIRED {"temporaryCopy":false}`。因此本轮 **4K 验收未通过**，没有可报告的解码宽高/播放字节指标，也没有伪造清理成功；已停止重试，未操作夸克或其他文件。

## 11. 双网盘真实 4K 验收（2026-12-22）

### 统一验收口径

- `scripts/verify-cloud-4k-playback.mjs` 驱动真实 Electron UI 和真实登录态。夸克既有通过证据采用从零自然播放、不恢复历史位置、`seekCount === 0`；用户后续明确允许阿里通过生产进度条时间验收，因此阿里改为起播后真实点击 `seek-slider` 到约 02:10，不再等待自然播放两分钟，也不再把零 seek 作为阿里的通过条件。
- 两种模式都要求 `currentTime > 121`、完整 `duration > 121`、实际解码宽度至少 3840 或高度至少 2160、超过 121 秒后仍收到真实媒体字节、播放速度 1×。阿里的进度条模式还要求 `[data-testid="current-time"]` 显示超过 121 秒且与视频实际时间一致，并在结果中明确记录 `acceptanceMode: progress-slider-seek`，不能表述为自然播放。
- 同时核对源文件精确名称/大小/预期时长，以及原画响应的完整媒体总大小。成功和失败都通过 main 持有的 opaque session 清理；不输出凭据或签名媒体 URL。
- 确认弹窗背后可能存在无源的黑色 `<video>` 容器。确认前检查禁止的是 `currentSrc/srcObject` 或真实媒体活动，而不是 DOM 中存在一个空元素；其余验收门槛不变。
- HTML5 引擎从零播放不再写入 `currentTime=0`，避免 MP4 edit list 触发一次真实 `seeking`；正数历史位置仍按原逻辑恢复。

### 夸克：通过

- 普通账号的 `play/project` 实测只有 Super 1440×604，不能作为 4K。最终路线为单文件 `save` / `task` / 新 FID，再经官方 PC `file/download` 获取原画；仅网络错误用同一 FID 回退 Web 域名。主进程只对当前 opaque session 的精确夸克 HTTPS URL 附加 PC UA、Referer 和 Cookie，清理时撤销授权。
- Wogg 选集缺少大小时，刷新分享详情补齐精确名称、大小和父目录；临时副本身份、root 位置和大小均须匹配。
- 《灵笼：落子无悔》/《灵笼_落子无悔_4K_H.264.mp4》（834,494,260 字节）最终自然播放至 `currentTime=121.511339`，`duration=1048.213333`，实际解码 **3840×1634**，`readyState=2`、`paused=false`、1×、`seekCount=0`。120 秒后新增媒体字节 **33,063**，总媒体字节 **72,897,706**；三个 HTTP 206 响应的 total 均为 834,494,260，源身份和预期时长匹配。
- 成功后 `QUARK_CLEANUP reason=4k-playback-verified state=deleted`。截图 `/var/folders/8p/_1lwnqss7zb62jzhs5zqw96h0000gn/T/macbox-quark-4k-dV5z6c/quark-4k-playback.png` 显示 02:01 真实画面和 3600 条弹幕。

### 阿里云盘：通过（生产进度条跳转）

- 固定目标《【TG·CH】周杰伦 - 米兰的小铁匠 4K修复版.mp4》（946,510,345 字节）的旧自然播放尝试曾真实达到 3840×2160、约 240 秒、1×、零 seek，但多次在 121 秒前停缓冲，均未按旧口径判通过；对应新副本已精确删除并回读 `notFound`。
- 后续多轮遇到官方“请求过于频繁”。只读诊断分别确认分享 token/list、精确文件身份和 ephemeral Open OAuth 会话可用，公开原画接口返回预期 HTTP 410。12:17 为瞬时 429 增加仅只读请求的有限退避：1.5 秒、3 秒，最多两次；复制和删除不自动重试。限流错误现包含不含凭据的具体接口阶段，便于区分确认前、复制和取址失败。
- 用户明确允许直接根据真实生产进度条确认超过两分钟，因此最终验收 `b3x5z977h` 在起播前确认零 seek，再真实点击 `seek-slider` 到约 02:10。结果为 `acceptanceMode=progress-slider-seek`，`currentTime=130.471063`、`displayedTime=02:10`、`duration=240.171678`、实际解码 **3840×2160**、`readyState=3`、`paused=false`、1×、`seekCount=2`。跳转后新增媒体字节 **5,110,943**，总媒体字节 **15,010,890**；四个 HTTP 206 响应的 total 均为 946,510,345，源身份和预期时长匹配。
- 最终截图 `/Users/xianyi/Library/Application Support/orca/chat-scratch/21d88c240d5e576412dead9e78aa603d/aliyun-progress-seek-final/aliyun-4k-playback.png` 显示 02:10/04:00 的真实画面。成功后 `ALIYUN_CLEANUP reason=4k-playback-verified state=notFound`，精确文件回读、root 和回收站检查均无残留。前一轮 `bu9fvw14b` 也已跳到同一真实画面，但因驱动漏定义时间文本解析函数退出，未计为通过；其 finally 清理同样完成。
- 本次聚焦的阿里 provider/临时会话测试 **22 项**通过，完整桌面 **244 项通过、5 项真实网络测试默认跳过**；typecheck、验证脚本语法和 diff check 通过。上述结果是用户授权的进度条跳转验收，不是自然播放两分钟或零 seek 证据。
- 整合 `origin/main=e0ea06a` 及新增 `mpegts.js` 锁定依赖后，cloud/player/Huya/state 六个聚焦测试文件 **56 项**通过，完整桌面 **253 项通过、5 项默认跳过**，typecheck 和 production build 通过。最终 rebased 代码复验 `btte4zgsp` 再次 exit 0：`currentTime=130.341925`、进度条 `02:10`、3840×2160、readyState=3、1×，跳转后媒体字节 **5,110,943**、总媒体字节 **15,141,962**，四个 206 total 均匹配源大小；截图 `aliyun-progress-seek-rebased/aliyun-4k-playback.png`（位于上述 chat-scratch 目录）。成功清理回读 `notFound`，root 和回收站均无残留。

## 12. 阿里云盘默认自动临时副本（2026-12-23）

- 产品行为已改为：用户主动播放当前选集且已登录阿里云盘时，若官方分享原画不可用，同一次 `cmsResolvePlayback` 请求自动核对当前确切文件、只创建 1 个临时副本并返回原画播放信息，不再经过前端确认弹窗或单独确认 IPC。
- 单文件批处理、副本名称/大小/root/新文件 ID 核对、Open 内存会话、异常清理以及结束/切集/退出的精确普通删除逻辑保持；Quark 的独立流程不变。本变更仅使用 mock 单测、typecheck 和 build 验证，不执行真实云盘写入，也不把此前第 9～11 节的真实确认流程证据当成本轮自动流程实测。
