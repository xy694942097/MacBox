# 虎牙直播 CDN 实测与足球源可用性测试

最后整理：2026-12-22。本文只记录实测到的事实和据此做出的推断，不包含签名地址的实际参数值。

## 1. 结论

- 虎牙原生适配器（已合入 `c16552f`）：HLS 线路可以起播，但 CDN 对同一签名地址的重复请求、以及 TX/AL 线路经常返回 403，所以真实流冒烟的结果随时间波动。FLV 直链不是可持续的直播流。
- 足球源测试：企鹅体育可以看，但必须带 `Referer`；88看球无法直接取流；JRKAN、310.tv 域名不解析。足球测试没有修改仓库代码，也没有接入。

## 2. 虎牙 CDN 行为（2026-12-22 实测）

### 2.1 公开端点

- 列表：`https://www.huya.com/cache.php?m=LiveList&do=getLiveListByPage&gameId=…&tagAll=0&page=…`
- 详情：`https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=…`
- 搜索：`https://search.cdn.huya.com/?m=Search&do=getSearchContent&q=…&uid=0&v=4&typ=-5&livestate=0&rows=40&start=…`，结果在 `response['3'].docs`

### 2.2 403 现象

直接请求 CDN（不经过应用）：

| 房间 | 线路 | 结果 |
|---|---|---|
| 441195 | TX | 6 次请求全部 403 |
| 441195 | HS | 第 1 次 200，之后 5 次 403 |
| 257085 | AL | 6 次请求全部 403 |
| 257085 | TX | 6 次请求全部 403 |
| 257085 | HS | 第 1 次 200，之后 5 次 403 |

每次重新解析得到新的签名地址（`wsTime` 精确到秒）时，房间 441195 的 HS 线路连续 4 个新地址的清单和分片都返回 200；其中第 4 个地址再次请求时连续 403。

**推断（不是虎牙官方说明）：** 签名地址与 `wsTime` 绑定，同一地址被重复拉取（hls.js 会多次请求清单和 level）容易被拒；当时 TX/AL 的 HLS 基本不可用。

对应用的影响：

- 最终树（当时为 `005160c`）的真实流冒烟失败：HLS 9/12 个采样在播、1280×720，最长连续解码推进 4 秒后被 403 打断；之后两次，一次在 TX 线路上报 `manifestLoadError (HTTP 403)`，一次 45 秒超时。
- 同一冒烟脚本在先前通过的树 `7e7b461` 上（隔离临时 worktree 重新构建）也同样超时。
- 因此判断失败来自 CDN 侧，不是代码回归。
- `c16552f`（最后一次 rebase）之后没有再重跑真实流冒烟；该提交上 typecheck、build 和单元测试通过（253 passed，5 skipped）。

### 2.3 FLV 直链

- 虎牙接口返回的 FLV 直链不是可持续直播流：服务端在约 0.4–0.5 秒内发完 0.5–2.3 MB 后结束 chunked 响应。
- 隔离探测中，TX 线路一次可解码到 1920 宽，约 2 秒后响应结束；其余配置直接 403。
- 结论：FLV 线路只作为可选线路保留，可持续观看用 HLS。

## 3. 足球源测试（2026-12-22，未接入）

### 3.1 企鹅体育（可以看）

- 仓库配置里的规则：`py_qie` / `csp_XPath_企鹅体育`。
- 公开列表接口 `https://live.qq.com/api/live/vlist?page_size=60&shortName=Football&page=1` 返回 60 个足球直播间。
- 房间页 `https://m.live.qq.com/<room_id>` 的 HTML 内含 `hls_url`，形如 `hls-broadcast-bd1.qiecdn.com/live/*.m3u8?timestamp=…&secret=…&token=2`。
- **必须带 `Referer: https://m.live.qq.com/`**：不带时 m3u8 返回 403；`https://live.qq.com/` 也被接受；`https://www.qq.com/` 和其他值返回 403。分片不需要 Referer。CDN 对任意 `Origin` 回显 `access-control-allow-credentials: true`。
- 隔离 Electron + hls.js 1.7.5 实测（房间 10207159）：带 Referer 时 1920×1080，25/25 个采样在播，连续 24 秒，无错误。
- 接入含义：播放层需要支持按源附加 Referer 请求头；当前应用对自定义媒体请求头是明确拒绝的，所以没有接入。

### 3.2 88看球（无法直接取流）

- `88kanqiu.cc` 跳转到 `88kanqiu.us`，镜像 `88kanqiu.tw`、`88zhibo.me`，当时可以访问。
- 测试时段没有直播，全部显示「暂无/未开始」。
- 规则的 `<detailUrl>-url` 端点返回 404。
- 直播播放页的 JS 经过混淆，没有逆向。
- 足球回放跳转到咪咕页面；NBA 回放的签名 m3u8（已过期 100 分钟以上）全部 404。

### 3.3 不可达

- JRKAN、310.tv 的域名不解析。

## 4. 边界

- 只做短时段的真实起播验证，没有下载或再分发内容，没有保存签名地址的实际参数。
- 不重算签名，不绕过登录、付费、地域或防盗链控制。
- 足球测试没有修改仓库代码；企鹅体育和 88看球都没有接入。

## 5. 复现方式

验证脚本是会话临时文件，没有入库：

- 虎牙：用 Playwright `_electron` 启动隔离的本地构建，逐秒采样 `readyState`、`paused`、`currentTime`、`videoWidth`。
- 企鹅体育：同一方式，页面内用 hls.js 1.7.5 起播，按环境变量决定是否注入 Referer。
