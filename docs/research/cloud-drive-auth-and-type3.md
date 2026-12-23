# 饭太硬 / 玩偶哥哥 4K 与云盘接入说明

最后整理：2026-12-23。实现路径均位于 `desktop/`。

## 1. 饭太硬配置解析

- 远程配置 `http://www.饭太硬.cc/tv` 使用项目抓取路径时返回 JPEG 图片，图片尾部包含 `alFoySJl**` 标记与 base64 JSONC；普通浏览器 UA 可能被重定向到首页 HTML。
- `desktop/src/core/tvbox.ts` 的兼容解码器实现去除 BOM、检测 `[A-Za-z0-9]{8}**` 包裹 base64、清理字符串外 JSON 注释，并按 Unicode code point 处理 CRLF 和 variation selector。
- 解码后该配置包含 49 个 `type=3` 站点；“玩偶”站点为 `api=csp_WoGGGuard`，扩展含 `Cloud-drive`。公开候选配置中的大多数 `type=3` 站点为 `csp_*`、JAR/DEX、Python 或 XML 接口，MacBox 不执行这些运行时，并在界面中明确标记不支持。

## 2. 玩偶哥哥与公开分享协议

- **Wogg**：`desktop/src/core/wogg.ts` 解析公开 HTML 首页、分类、搜索、详情与 `data-clipboard-text` 云盘链接；请求不携带 Cookie，遇到 Cloudflare 访问校验时明确报错且不绕过。站点按网络环境可能返回 403。
- **夸克 / UC**：`desktop/src/core/shareCloudCore.ts` 实现公开分享 `token → detail → video_preview`；必须严格进行 RFC 3986 查询编码，并用同一个新 `stoken` 重新获取 `share_fid_token`。UC 使用 `play_info.duration` 作为实际预览时长。
- **阿里云盘**：`desktop/src/core/aliyunClient.ts` 实现 `get_share_token → file/list → get_video_preview_play_info_by_share`；选择可用清晰度的预览地址，并对只读请求的瞬时 429 做有限退避。
- 公开分享预览受官方时长/清晰度限制（常见约 2 分钟试看、部分 MP4 预览更短），不能据此宣称完整正片播放；未登录时保持只读。

## 3. 官方扫码登录与临时原画

- **夸克**：`desktop/src/core/quarkAuth.ts` 使用官方 Web/移动端二维码登录握手，隔离 Cookie Jar，白名单 Cookie 仅经主进程 `safeStorage` 加密保存；登录后仅为当前选集调用官方单文件转存与原画下载，播放结束/切集/退出时只删除本轮新 FID 并清除其精确匹配的回收站记录。
- **阿里云盘**：`desktop/src/core/aliyunAuth.ts` 使用官方消费者网页二维码登录并保存加密会话；用户主动播放当前选集且官方分享原画不可用时，自动核对并复制该单个文件到本人根目录，不再要求前端逐文件确认，结束时精确清理并回读状态。Open 令牌仅保留在主进程内存。
- **UC**：当前仅支持匿名公开分享，不包含登录、写入或删除。
- 详细协议端点、错误语义与测试覆盖见 `desktop/tests/` 对应测试及 `desktop/README.md`。

## 4. 安全边界

- 只使用官方接口，不绕过登录、试看、付费、访问限制、Cloudflare 或网络限制。
- 凭证不进入 renderer、日志、状态 JSON 或验证输出；状态文件与日志经过脱敏。
- 云盘写操作仅限用户主动播放当前选集所触发的单文件临时副本；真实云盘验证仍需主人明确逐文件授权。不提供任意文件写入、批量删除或清空回收站能力。
