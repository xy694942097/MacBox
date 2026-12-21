# Item 76 第二阶段验证证据与剩余事项

日期：2026-12-21（本地 macOS 27.3 arm64，Node 22.22.2）

第二阶段目标：在现有 Electron + React + TypeScript 共享 Core 与受限 IPC 上，接入 Wogg 页面搜索/详情/选集，以及夸克、阿里云盘、UC 网盘官方公开分享的目录解析与预览播放地址；只读公开分享接口，不登录、不转存、不写入、不删除，不读取或输出真实 Cookie/token。

## 1. 实现范围

- **Wogg**：`src/core/wogg.ts` 实现公开 HTML 搜索、详情、云盘链接解析与 `wogg://` 选集编解码；`WoggClient` 使用浏览器 UA/Referer、不携带 Cookie；遇到 Cloudflare/访问校验返回 `WoggAccessRestrictedError`，明确提示不会绕过。
- **夸克 / UC**：`src/core/shareCloudCore.ts` + `quarkClient.ts` / `ucClient.ts`，复用 `CloudDriveShareProvider`。仅使用 `POST share/sharepage/token`、`GET share/sharepage/detail`、`GET share/sharepage/video_preview`；严格 RFC3986 查询编码；播放时使用同一 stoken 重新获取 `share_fid_token`；解析目录递归、排序和预览信息；UC 使用 `play_info.duration` 作为实际预览时长并映射网关错误码。
- **阿里云盘**：`src/core/aliyunClient.ts` 仅使用 `get_share_token`、`adrive/v3/file/list`、`get_video_preview_play_info_by_share`；递归目录、`X-Canary`/Origin/Referer 请求头、最高可用清晰度选择、预览 URL 中 `{}` 规范化为 `%7B`/`%7D`、分享/提取码/限流错误映射。
- **脱敏**：`src/core/redaction.ts` 对错误消息中的 stoken/fid_token/share_token/passcode/cookie、敏感查询参数和带签名 URL 进行隐藏；单元测试断言异常中不出现上述秘密。
- **IPC 与界面**：新增受限 `cmsResolvePlayback` 通道；Wogg 预置站点随默认源自动载入；详情页/播放器显示云盘公开预览限制、隐藏原始 `wogg://` 与签名播放地址；保留 HTML5 + hls.js 仅支持 MP4/M3U8 的边界，不宣称 MKV/ASS 支持。
- **只读边界**：代码中不存在云盘登录、保存/转存、写入、删除或排序修改接口；不读取磁盘 Cookie/Keychain 凭据。

## 2. 单元测试

- 命令：`cd desktop && npm test`
- 结果：**5 个单测文件通过，53 个测试通过；另 1 个需显式开启的真实网络测试默认跳过**。
- 覆盖：Wogg 搜索结果、详情元数据、云盘链接去重/提取码、仅不支持网盘报错、Cloudflare 403 错误且无 Cookie 请求；Quark/UC 公开分享目录递归、预览解析、严格查询编码、同 stoken 刷新 `share_fid_token`、错误码/非 2xx JSON 映射；Aliyun 递归列表、清晰度选择、花括号编码、错误映射；所有 provider 的异常脱敏（stoken、fid_token、share_token、passcode、cookie、签名 URL）。

## 3. 真实验证（每个 provider 一次核心链路，未做矩阵/UI 套件）

证据文件：`desktop/artifacts/phase2-live-evidence.json`（本地生成，已忽略）。不记录登录态、Cookie、token 或完整签名播放地址。

- **Wogg 公开网页（受限）**：单次请求 `GET https://www.wogg.net/vodsearch/-------------.html?wd=古乐风华录` 返回 `HTTP 403`，页面标题 `Just a moment...`（Cloudflare 访问校验）。按约束未绕过防护，未重复尝试；因此 Wogg 真实搜索/详情/选集链路在当前网络不可用，HTML 解析与选集装配由单元测试覆盖。
- **夸克公开分享（本机被 hosts 限制）**：使用已知活跃分享 ID（来自 `WoggQuarkTests.swift`，未使用任何登录信息）调用 `loadShareListing` 一次，在到达源站前失败于 `CloudDriveProviderError(network): 夸克请求失败：fetch failed`。原因：本机 `/etc/hosts` 将 `drive.quark.cn`、`pan.quark.cn` 等映射到 `127.0.0.1`（`##+sec`）；未绕过本机网络限制，未进行第二次尝试。协议编码/目录/预览/错误与脱敏由单元测试验证。
- **阿里云盘公开分享（通过）**：使用 `AliyunTests.swift` 中的公开活跃分享 ID，未使用 Cookie/登录。`loadShareListing` 递归列出 1 个视频（`名侦探柯南：万圣节的新娘（中配）.mkv`，约 2.09GB）；`playbackInfo` 返回 HLS 预览地址（host `cn-beijing-video-preview.aliyundrive.net`），清晰度 `1080P · 1920×1080 · HLS`，源元数据时长 6625.301s。最小播放探测：m3u8 播放列表 HTTP 200（`audio/x-mpegurl`，`#EXTM3U`，12 个 `#EXTINF` 分段），首个 TS 分段 HTTP 200（`video/MP2T`，读取 2048 字节，Content-Length 3362944）。注意：阿里云盘官方接口仍为约 2 分钟试看，界面显示官方预览提示，不宣称完整正片播放。
- **UC 网盘公开分享（通过）**：使用一个公开活跃分享（分享 ID 已脱敏），匿名访问。递归列出 13 个视频（标题 `【4K】幻日的夜羽 -SUNSHINE in the MIRROR-`）；`playbackInfo` 返回 MP4 预览地址（host `dl-c-sz-cf.pds.yun.cn`），质量 `Super · 1440×810 · H264 · MP4`，`play_info.duration=120s`（不使用源文件 1420s 作为预览时长）。最小播放探测：Range GET `bytes=0-1023` 返回 HTTP 206、`video/mp4`、`Content-Range: bytes 0-1023/19477894`，读取 1024 字节。

## 4. macOS 构建与启动冒烟

- `npm run build`：node/web 两套 TypeScript typecheck 通过，electron-vite 构建成功。
- `npm run package:mac`：electron-builder 26.18.0 生成 `desktop/release/mac-arm64/MacBox.app`，`CFBundleShortVersionString = 0.2.0-phase2`，未签名（`identity: null`）。
- 打包应用最小启动冒烟（隔离 `MACBOX_STATE_DIR`，不触碰 `/Applications/MacBox.app`）：自动载入 4 个预置站点（淘片采集、虎牙采集、360采集、玩偶哥哥）；`window.macbox` 包含 `cmsResolvePlayback`；点击玩偶哥哥显示第二阶段说明与 Cloudflare/预览/格式限制提示；无页面运行时错误。证据：`desktop/artifacts/phase2-boot-smoke.json`。
- 未修改 SwiftUI 源码、`/Applications/MacBox.app`、`scripts/sdlc/`、`docs/development/sdlc-harness.md`、`.github/workflows/sdlc-harness.yml`；未 commit/push/PR。

## 5. 剩余事项 / 限制（不代表 Item 76 全部完成）

1. **Wogg 真实链路**：当前网络源站 Cloudflare 403，未绕过；需在可正常访问 Wogg 公开网页的网络环境复测搜索/详情/选集。
2. **夸克真实链路**：本机 `/etc/hosts` 将夸克域名映射到 127.0.0.1，真实公开分享链路未能到达源站；需在未被本机 hosts 限制的环境用公开活跃分享复测 token→目录→preview。
3. **Wogg→云盘端到端真实链路**：因 Wogg 403 未完成；阿里云盘、UC provider 已分别通过一次核心链路验证。
4. **播放引擎边界**：仍为 HTML5 + hls.js，仅支持 MP4/M3U8；MKV/ASS/FLV 等不支持，libmpv 原生嵌入未接入。当前真实探测选中文件为 MKV，云盘预览接口返回的仍是可播放的 HLS/MP4 试看片段，不代表本地直接支持 MKV 容器。
5. **云盘能力**：无登录、转存、写入、删除；不做完整正片播放保证；公开预览可能存在约 2 分钟或其他时长限制。
6. **Windows**：CI 配置仍为独立 `desktop-build.yml`，本机未执行 Windows 真实构建/启动，未触发远端 CI。
7. **配置导入/交互 parity**：本地 JSON 文件导入、云盘登录 sheet、完整源兼容矩阵等尚未迁移。
