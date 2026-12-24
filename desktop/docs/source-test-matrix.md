# 内置源真实播放测试集

内置仓既用于首次启动，也作为跨来源运行时的回归样本。`src/core/defaultSources.json` 保存公开源定义；`src/core/sourceTestMatrix.json` 保存每个源的测试策略。两者都不保存媒体直链、Cookie、令牌或网盘凭据。

## 当前覆盖

| 测试 ID | 来源运行时 | 选资源策略 | 预期格式 / 内容 |
| --- | --- | --- | --- |
| `cms-taopian-hls` | Apple CMS | 搜索“流浪地球” | M3U8 点播 |
| `cms-huya-hls` | Apple CMS | 首页首个资源；另测搜索 | M3U8 点播 |
| `cms-360-hls` | Apple CMS | 搜索“流浪地球” | M3U8 点播 |
| `wogg-aliyun-public-preview` | Wogg → 公开云盘分享 | 搜索“不灭钻石” | M3U8 或 MP4，必须有官方公开预览提示 |
| `native-huya-live-hls` | 原生虎牙适配器 | 首页首个直播间 | M3U8 直播 |
| `js-tuxiaobei-mp4` | JS Spider | 首页首个资源；搜索允许为空 | MP4 点播 |
| `android-dianyingmifeng-hls` | Android/Java Spider | 搜索“吞噬星空” | M3U8 点播 |
| `python-fanqie-hls` | Python Spider | 首页首个动漫；搜索允许为空 | M3U8 点播 |

`httpOther` 只是 URL 分类，不声称已经识别容器或编码；任何用例即使声明该格式，也只有 HTML5 实际解码和播放进度通过才算播放通过。Wogg 用例只验收官方公开预览，不把 120 秒预览称为完整正片，也不验证登录后的原画。

## 运行

```bash
cd desktop
npm run verify:source-matrix

# 已构建 helper 和应用时，只重跑一条：
node scripts/source-audit-runner.mjs \
  --builtin-matrix \
  --sample-id cms-360-hls \
  --output-dir /tmp/macbox-one-source-result
```

这是显式重型外网验证，不属于默认 `npm test`、fast verify 或 CI。未指定输出目录时，runner 在系统临时目录创建唯一结果目录并打印路径。`summary.json` 给出总通过状态；`entries/<测试 ID>.json` 保留脱敏的分阶段证据。

每条用例分别检查：

1. fresh preset 中的运行时分类与测试集一致；
2. 分类、浏览、搜索（按 `required` / `allow-empty` / `skip`）和详情；
3. 播放解析后的实际格式符合 `expectedFormats`；
4. 点播、直播、官方公开预览标记符合 `content`；
5. 现有播放器 UI 中 HTML5 已解码且 `currentTime >= 0.5`，随后立即暂停。

因此，跳过、仅解析出地址、必需搜索为空、格式变化或实际解码失败都不是通过。上游站点和 CDN 会变化，失败结果应按网络、访问限制、规则/契约、解析、格式或播放引擎分类处理，不能为了让矩阵变绿而改成跳过。

## 隔离和写操作边界

- 先从一个全新的临时状态读取真实 preset，再为每个源复制独立 `desktop-state.json` 和 Electron profile；正式 `~/.macbox` 不参与运行。
- JS、Android、Python 每次只授权当前一个 Spider，其他源隐藏，其他 Spider 授权清空。原生虎牙不执行描述用 JS/JAR。
- 不复制凭据，不记录播放 URL、查询串、响应正文、Cookie 或令牌，不下载完整媒体。
- 不绕过登录、付费、DRM、Cloudflare、地域、403/412/429 或其他访问控制。
- 云盘用例仅匿名读取公开分享，不登录、不转存、不创建临时副本，也不执行任何云盘写操作。

## 维护规则

- 每个内置源必须在测试集中恰好出现一次；`getSourceTestMatrix()` 会对照实际解析结果校验 key、运行时类型和覆盖数量。
- 新增 Spider 的 `api`、`ext`、`jar` 必须是可独立定位的地址。合并 preset 没有单一上游 base URL，不能依赖原仓相对路径；`csp_` 是类名，不得改成 URL。
- 优先固定公开脚本/规则 commit；拒绝带 URL 凭据、敏感查询参数或本地凭据文件引用的条目。
- 测试集记录动态资源选择策略，不固定会过期的资源 ID、剧集 ID 或签名媒体 URL。
- 新增内置源不会自动写进已有用户的 preset 状态；矩阵总是使用新建隔离状态，避免升级时覆盖用户修改。
