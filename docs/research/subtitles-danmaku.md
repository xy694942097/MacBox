# MacBox 字幕与弹幕研究报告

- 核实日期：2026-12-21
- 范围：只读检查 MacBox 当前播放实现；参考电视端可核实开源实现与已下载 APK 的静态信息；不修改 App 功能代码，不运行第三方 APK，不复制闭源代码或资源。
- 结论分级：**已核实**（有本机源码/静态文件或 Git commit 证据）、**推断/建议**（基于实现模式与平台能力给出的方案，需在实现阶段验证）。

## 0. 结论摘要

1. **同步的核心不是“定时器”，而是“媒体时间函数”**。字幕和弹幕都应保存为相对视频时间轴的 cue/item，渲染时只用当前媒体播放位置 `t` 计算可见项与横坐标；暂停、seek、倍速、卡顿都自然正确。FongMi/TV、TVBoxOS、takagen99/Box 的成熟实现都围绕 `player.getCurrentPosition()`/Media3 时间线同步，而不是让弹幕自己跑一套独立时钟。
2. **当前 MacBox 是 AVPlayer 单引擎**（`MacBox/App/PlayerModel.swift`），没有字幕、弹幕、轨道选择或 ASS 渲染能力。建议先做“自绘 overlay 路线”：
   - 字幕：本地 SRT/VTT 解析 + 编码检测 + 时间偏移 + 字号/颜色/位置 + SwiftUI/AppKit overlay；ASS/SSA 先支持基础对话与基础样式降级，不承诺特效完整还原。
   - 内嵌字幕：AVFoundation 只能可靠覆盖它识别的封装/轨道（HLS WebVTT/CEA-608/708、部分 MP4/MOV 文本轨）；MP4/MOV 内嵌轨道通过 `AVMediaSelectionGroup` + `AVMediaSelectionOption` 选择，自定义样式/偏移用 `AVPlayerItemLegibleOutput` 或 overlay。**MKV 内嵌 ASS/SRT、完整 ASS 特效、字体嵌入需要 media_kit/libmpv + libass。**
   - 弹幕：先做本地 Bilibili XML / 弹弹play JSON 导入、手动文件选择、完整显示设置与媒体时间驱动渲染；在线搜索分阶段接入，**不内置来源不明的公共弹幕站**。
3. **FongMi/TV 5.9.7（2026-12-21，GPL-3.0）是最值得抄交互、不要抄代码的参考**：
   - 自动按“影片名 + 集名”调用可配置的弹幕搜索 API，结果是一组 `{name, url}` 弹幕源，用户可手动搜索/切换/清空/导入本地文件；站点可单独关闭弹幕；spider 返回的弹幕与搜索 API 可设优先级。
   - 弹幕设置分四组：外观、时间、密度、显示；默认值（滚动 8s、固定 5s、最多 150 条/屏、滚动区域 50%、行距 1.4、透明度 0、滚动/顶部/底部/逆向/定位/字幕/特殊全开）建议直接沿用。
   - 字幕设置区分“原始样式 / 跟随系统 / 自定义”，支持时间偏移，主/副字幕轨分别偏移和位置，外挂字幕由同目录同名文件扫描自动发现。
4. **TVBoxOSC / TVBoxOS / takagen99 Box 路线更接近“传统电视端实现”**：使用 Apache-2.0 的 DanmakuFlameMaster，弹幕参数简单（开关、速度、透明度、字号、最大行数、随机颜色），seek 时重建弹幕视图并从当前位置重新开始，暂停/恢复转发给弹幕视图。这些实现没有可靠处理播放倍速与弹幕速度的联动，MacBox 不应照搬这一点。
5. **在线来源分三层**：本地 XML/JSON（无账号、无网络）→ 用户自行配置的弹幕搜索服务地址（模板 `{name}`/`{episode}` 或 POST，凭据由用户自己持有）→ 需要正式账号/API Key 的官方服务（如弹弹play 开放平台 AppId/AppSecret、OpenSubtitles API Key）。B 站 `comment.bilibili.com/{cid}.xml` 等公开网页接口是 FongMi 使用的公开端点，**不是可承诺授权的官方开放 API**；社区内置聚合服务（如 TVBoxOS 中的默认地址）不应默认打包。

---

## 1. 当前 MacBox 实现（只读核实）

### 1.1 已有播放链路

| 位置 | 已核实行为 |
|---|---|
| `MacBox/App/PlayerModel.swift:17` | 播放器固定为 `AVPlayer()`；没有可插拔播放引擎抽象。 |
| `MacBox/App/PlayerModel.swift:44-49` | `addPeriodicTimeObserver` 间隔 0.25s，更新 `@Published elapsed`；弹幕/字幕若直接依赖它只有 4fps，不够顺滑，需要渲染层额外插值或更高频时钟。 |
| `MacBox/App/PlayerModel.swift:115-150` | `load(rawURL:)` 每次替换 `AVPlayerItem`，重置 `elapsed/duration`，但不重置 `playbackRate`。 |
| `MacBox/App/PlayerModel.swift:174-215` | 暂停/播放/重播、倍速通过 `player.playImmediately(atRate:)` 或在播放中改 `player.rate`；倍速选项 `[0.5, 0.75, 1.0, 1.25, 1.5, 2.0]`。 |
| `MacBox/App/PlayerModel.swift:252-262` | `seek(to:)` 立即更新 `elapsed` 后 `player.seek`；没有 seek 完成回调或 seek 状态区分。 |
| `MacBox/App/PlayerModel.swift:355-376` | 时间推进、播放结束处理；没有字幕/弹幕事件。 |
| `MacBox/Views/PlayerView.swift:87-128` | `videoStage` 仅放视频表面、缓冲层、错误层；没有 overlay 插槽。 |
| `MacBox/Views/PlayerView.swift:640-657` | `PlayerSurfaceView` 直接实例化 `AVPlayerView`，`controlsStyle = .none`、`videoGravity = .resizeAspect`；`AVPlayerView` 本身可显示已选中的系统/内嵌字幕，但目前没有选择入口，也无法统一控制字号、位置、偏移。 |
| `MacBox/Views/PlayerView.swift:30-33, 375-435` | `.task(id: context.id)` 在 `PlaybackContext.id` 变化时重新 `load`；切集/切线路直接换 `PlaybackContext`，无逐集资源清理钩子（只有视图整体 `.onDisappear` 时 `stop`）。 |
| `MacBox/Views/PlayerView.swift:484-537` | 键盘快捷键：空格、←/→ 10s、↑/↓ 音量、F、`[`/`]` 上下集、Esc；后续字幕/弹幕快捷键需要避开冲突。 |
| `MacBox/App/AppModel.swift:53-64` | `PlaybackContext` 只有 `detail/sourceIndex/episodeIndex` 与 `id`；没有弹幕源、字幕文件、偏移、风格等播放上下文状态。 |
| `Packages/MacBoxCore/Sources/MacBoxCore/CMSModels.swift:41-69` | `CMSEpisode` 只有 `id`（0 起始位置）、`title`、`rawURL`；`CMSPlaySource` 只有 `id/name/episodes`；影片标题在 `detail.summary.name`。 |
| `Packages/MacBoxCore/Sources/MacBoxCore/CMSModels.swift:166-273` | `MediaFormat` 仅 mp4/m3u8/httpOther；`MediaURLResolver` 明确拒绝 `mkv/flv/avi/webm/ts` 等容器。 |
| `MockServer/media/*` | 本机 `ffprobe` 核实现有测试媒体（`star_route_e1.mp4`、`star_route_e2.mp4`、`valley_signal.mp4`、HLS 切片）均只有 H.264 视频 + AAC 音频，**没有内嵌字幕轨**，验收内嵌字幕需要新增专门样本。 |

### 1.2 对后续实现的直接约束

- 数据库/模型层没有 `site.key`、集号（数字）和影片标准名；自动匹配只能用 `detail.summary.name + episode.title`（可再结合 `summary.year/categoryId` 与站点名）。集号需要从 `episode.title` 解析（如“第01集”“EP01”“HD”等）或让用户手动改搜索词。
- `episode.id` 是数组下标，不是真实集号，不能当作弹幕接口的 episode 参数。
- 切集时 `PlayerView` 不消失，只有 `playerModel.load` 重新执行；因此字幕/弹幕状态必须监听 `context.id` 变化并主动重置、取消在途请求，不能只依赖 `onDisappear`。
- `PlayerModel.playbackRate` 会跨集保留；新集加载后弹幕/字幕渲染必须读取当前 `playbackRate`，不能假定 1.0。
- 字幕/弹幕设置应独立于 `CMS` 存储（后续可接 `UserDefaults`/现有 `ConfigurationStore` 旁路），按 App 全局偏好而非按视频保存；逐集手动匹配的弹幕源可作为“影片+集”的缓存记录。

---

## 2. 电视端可核实实现

### 2.1 FongMi/TV（最新实现，强烈建议参考交互）

- 仓库：`https://github.com/FongMi/TV`
- 核实 commit：`0ca6ecea74d8030b679c84434242509e42729e6d`（2026-12-21 11:31 +0800，`Optimize XMLTV programme grouping`）
- 版本与许可证：`app/build.gradle` 中 `versionName "5.9.7"`；根目录 `LICENSE.md` 为 **GNU GPL v3**。
- 本机只读副本：`/tmp/fongmi_tv`（浅克隆，已核实 `app/src/main/java/com/fongmi/android/tv`）。注意：该版本源码中大量使用 `androidx.media3.*` 扩展包（`androidx.media3.ui.danmaku.*`、`androidx.media3.ui.libass.*`、`androidx.media3.common.text.SubtitleOffsets/SubtitleContent` 等），这些渲染器/控制器实现不在 `app` 源码目录内；当前检出的 `gradle/libs.versions.toml`/`app/build.gradle` 未见对应 Media3 依赖坐标，属于外部运行时/媒体库提供。参考时应以行为与接口为准，不复制 GPL 代码。

#### 2.1.1 弹幕匹配与来源选择

| 环节 | 源码位置（仓库相对路径） | 关键行为 |
|---|---|---|
| 搜索 API | `app/src/main/java/com/fongmi/android/tv/api/DanmakuApi.java:24-85` | `canSearch()` 要求总开关 `danmaku_load`、自动搜索 `danmaku_auto` 与有效 API URL 都开启；URL 含 `{name}`/`{episode}` 时做 GET 模板替换，否则 POST 表单 `name`、`episode`；名称/集名经过 `Trans.t2s` 繁转简；返回 JSON 数组，每项 `{name, url}`（`bean/Danmaku.java`）。 |
| 自动匹配 | `app/src/main/java/com/fongmi/android/tv/playback/vod/VodPlaybackMedia.java:45-53` | 播放结果就绪时调用 `searchDanmaku(result, history, episode, ...)`；参数是 `history.getVodName()` 与 `episode.getName()`；站点 `Site.danmaku == 0` 时跳过（`bean/Site.java` 默认 1）；`spiderFirst` 开启且 spider 自带弹幕时把搜索结果的第一个源追加进列表，否则直接用搜索结果替换默认源。 |
| 弹幕源容器 | `app/src/main/java/com/fongmi/android/tv/player/media/PlaySpec.java:69-73, 271-330` | 每个播放 spec 持有 `List<Danmaku>`，初始化时全不选中、默认选中第 0 个；提供 `selectDanmaku/toggleDanmaku/clearDanmaku/addDanmaku`；同一 URL 去重。 |
| spider 弹幕字段 | `app/src/main/java/com/fongmi/android/tv/gson/DanmakuAdapter.java:16-27`、`bean/Result.java:97-99` | `Result.danmaku` 兼容 JSON 数组、对象、字符串 URL（字符串会被包装成 `Danmaku.from(url)`）。 |
| 手动搜索 | `app/src/main/java/com/fongmi/android/tv/ui/dialog/DanmakuSearchDialog.java:132-199` | 预填当前影片 `metadata.title` 与集名 `metadata.artist`；用户可改关键词/集数；搜索前校验播放未过期（`playbackId` + `isCurrentPlayback`）；点击结果先取消自动搜索再 `player.setDanmaku(item)`；无 API URL 时直接打开 API 设置。 |
| 弹幕源弹窗 | `app/src/main/java/com/fongmi/android/tv/ui/dialog/DanmakuDialog.java:66-136` | 列出当前所有弹幕源、当前选中项；提供“搜索”“本地选择文件（`text/*`）”“设置”“弹幕列表”；再点已选项即关闭该弹幕（toggle）。本地文件用 `Danmaku.from(displayName, uri)`，显示名即文件名、url 为 SAF content URI。 |
| 逐集加载 | `app/src/main/java/com/fongmi/android/tv/playback/vod/VodPlaybackController.java:250` | 渲染播放结果时调用 `host.loadDanmaku(result, history, episode)`，即每次换集/换解析结果都会重新走自动匹配。 |

#### 2.1.2 播放中弹幕同步与生命周期

- `app/src/main/java/com/fongmi/android/tv/ui/activity/PlaybackActivity.java:1025-1060`：
  - 创建并持有 `DanmakuPlayerViewController`（`androidx.media3.ui.danmaku`）；`syncPlayerView()` 中 `danmakuController.bind(playerView)`，设置 `setConfig(player().getDanmakuConfig())`，并按 `player().getSelectedDanmakuUri()` `setDataSource(...)`。
  - 直播流走站点的 `spider` 订阅（`LiveDanmaku`），普通点播走 `danmakuController.setDataSource(UrlUtil.resolveProxy(uri))`。
  - `configurePlayerView()` 设置 `OkHttpClient`、`setEnabled(DanmakuSetting.isShow())`、`setConfig(DanmakuSetting.getConfig())`；与系统 `PlayerView` 绑定，因此暂停/seek/倍速的时间轴同步由控制器接管，App 层没有手写逐帧推进逻辑。
- 弹幕源变化由 `PlayerManager` 通知回调 `onDanmakuSourceChanged`（`PlayerManager.java:357-369, 1985-2010`）；切换内容/换集时 `setDanmakuConfig(DanmakuSetting.getConfig())` 重置偏移等状态（`PlayerManager.java:1613, 1925`）。
- 站点/URL 识别 fetcher（均在 `app/src/main/java/com/fongmi/android/tv/player/danmaku/`）：
  - `BiliFetcher.java`：从 B 站视频页 HTML 用正则取 `"cid":数字`，请求 `https://comment.bilibili.com/{cid}.xml`，用 `BiliParser` 解析。
  - `QQFetcher.java`：提取 `vid`，按 60s 分片请求 `dm.video.qq.com` 分段接口。
  - `IQIYIFetcher.java`、`YoukuFetcher.java`、`MGTVFetcher.java`：各自平台页面/接口取参数后拉分段弹幕。
  - `FetcherUtil.java`：单响应上限 8 MiB、统一 UA/Referer、60s 分段计数。
- 弹幕设置持久化与默认值：`app/src/main/java/com/fongmi/android/tv/setting/DanmakuSetting.java`（详见 4.3）；`PlayerManager.getDanmakuConfig/setDanmakuConfig` 在设置上叠加 `timeOffsetMs`（`PlayerManager.java:1357-1364`）。

#### 2.1.3 字幕能力与设置

| 能力 | 源码位置 | 关键行为 |
|---|---|---|
| 字幕风格 | `app/src/main/java/com/fongmi/android/tv/setting/SubtitleSetting.java:20-128, 257-316` | 三种模式：`STYLE_ORIGINAL`（保留字幕自身样式）、`STYLE_SYSTEM`（跟随系统 CaptioningManager）、`STYLE_CUSTOM`；自定义含文字颜色/透明度、背景颜色/透明度、描边类型/颜色/透明度/宽度（0–6）、阴影（0–8）、字体；字号 0.5–4.0；图片字幕亮度 0.5–2.0；主字幕位置 -100–100、副字幕位置 0–200；`applyStyle` 同时设置 `SubtitleView.setApplyEmbeddedStyles(!isStyleForced())`，即“原始”模式不强制覆盖 ASS 样式。 |
| 外挂字幕装载 | `player/media/MediaItemFactory.java:120-178` | 每个 `Sub` 构建成 `MediaItem.SubtitleConfiguration`：`id` 用 URI 的 UUID、`label`、`mimeType`（缺失时按扩展名推断）、`selectionFlags`、`language`；默认字幕按系统语言匹配（`LangUtil.getMatchScore`），否则第一项。 |
| 本地字幕自动发现 | `player/media/LocalSubtitleScanner.java:17-58` | 扫描视频同目录：文件名（去扩展名）等于视频基名或以 `视频基名.` 开头优先；没有匹配时回退目录内全部字幕文件；精确同名排前，再按文件名排序；识别依赖 `SubtitleFile.isSubtitle`。 |
| 格式映射 | `utils/SubtitleFile.java:11-42` | `.xml` 映射 TTML，其余走 `MimeTypes.getSubtitleMimeTypeFromExtension`；未知扩展名默认 `APPLICATION_SUBRIP`。 |
| Exo 渲染 | `player/exo/ExoSubtitleController.java:19-84` | 使用 `LibassPlaybackSession`/`LibassSubtitleController`/`LibassPlayerViewController`；设置底部位置比例、主/副字幕缩放、字体、样式覆盖（仅强制模式下）、副字幕轨。 |
| mpv 渲染 | `player/mpv/MpvUtil.java:124-165` | `MpvSubtitleOptions`：主字幕位置/垂直偏移/缩放、图片字幕亮度、副字幕位置、副字幕 ASS 样式覆盖、字体 family/file，以及自定义/系统/默认样式（颜色、背景、描边、阴影）。 |
| 时间偏移 | `utils/SubtitleOffsetUtil.java`、`PlayerManager.java:1651-1660` | 主/副字幕分别维护毫秒偏移，单边限制 ±300,000 ms（5 分钟），主/副字幕独立生效；`SubtitleSettingPanel` 的 OffsetPanel 调 `setSubtitleOffsets`。 |
| 手动加字幕 | `PlayerManager.java:627-652` | 运行中通过 `SideloadedSubtitleRequests` 添加并选中字幕（Media3 支持动态添加时直接添加，否则提示失败）。 |
| 字幕设置 UI | `ui/dialog/SubtitleSettingPanel.java` | 分“样式 / 调整（字号、图片亮度、位置、副字幕位置）/ 高级（副字幕轨）/ 偏移”等区域；`SubtitleDialog`/`SubtitleSettingDialog` 弹出。 |
| 辅助能力（可后置） | `player/subtitle/*` | 字幕翻译（文本/音频/OCR）、导出等，属于 5.9.x 的增强功能，不是基础字幕所必需。 |

补充：`PlayerManager.java:627-692` 还维护 `SubtitleContent`、`SubtitleSelectionState`、`SubtitleOffsets` 等状态；`ExoPlayerEngine`/`MpvPlayerEngine` 都实现 `getSubtitleOffsets/setSubtitleOffsets/supportsSubtitleOffsets`，说明 FongMi 将“偏移”做成引擎能力，而不是改字幕文件内容。

### 2.2 TVBoxOSC / q215613905 TVBoxOS（传统电视端主流路线）

- 仓库：`https://github.com/q215613905/TVBoxOS`（由 `o0HalfLife0o/TVBoxOSC` 引用聚合）
- 核实 commit：`89ec1b7504426b3ff5e9d0996c3bbf50c9d2eff0`（2026-11-11 15:18 +0000，`Merge branch 'dev'`）
- 许可证：根目录 `LICENSE` 为 **GNU AGPL v3**。
- 弹幕依赖：`app/build.gradle` 使用 `com.github.ctiao:DanmakuFlameMaster:0.9.25`（Apache-2.0；本项目核实过上游 `LICENSE` 为 Apache 2.0）。
- 播放器：ExoPlayer（Media3 前身 `com.google.android.exoplayer2`）与自带的 IJK 播放器 `app/src/main/java/com/github/tvbox/osc/player/ExoPlayer.java`、`IjkMediaPlayer.java`；自研/引入的 `SimpleSubtitleView`。

#### 2.2.1 弹幕实现

| 环节 | 源码位置 | 关键行为 |
|---|---|---|
| 缓存/偏好 | `app/src/main/java/com/github/tvbox/osc/util/DanmuHelper.java` | 默认：`DANMU_OPEN=true`；最大行数 3（可调 1–15）；滚动速度因子 1.5（可选 2.4/1.8/1.5/1.0，对应 UI“超慢/慢/适中/快”）；透明度 0.9（0.1–1.0）；字号缩放 0.8（0.6–2.0）；随机色默认关。 |
| 设置 UI | `ui/dialog/DanmuSettingDialog.java` | 只暴露：随机/默认颜色、速度四档、字号档位（6–20 档，即 0.6–2.0）、行数（1–15）、透明度（10%–100% 步进 10%）；外加“弹幕搜索”入口。比 FongMi 简单很多，适合作为“紧凑设置”的底线。 |
| API 配置 | `api/DanmakuApi.java`、`ui/dialog/DanmuApiDialog.java` | 弹幕接口地址来自配置 `danmaku` 或用户自定义；空/非占位符/非搜索 API 形态时走内置接口；代码里硬编码了内置社区地址 `https://logvardanmu.konfan.cn/87654321`（另有一条被注释的 `saas-oa.shyeguang.cn`）。**这是社区/第三方服务，不是官方授权接口，MacBox 不应默认内置。** |
| 搜索/匹配 | `ui/fragment/PlayFragment.java:1320-1337, 203-223, 334-350` | 自动搜索条件：当前无弹幕、`DanmakuApi.canSearch()`、有当前影片；`mVideoInfo.name` + 当前 `series.name` 作为 name/episode；用 `progressKey` 校验异步结果仍属于当前播放，过期则丢弃；手动搜索弹窗预填影片名与集名。 |
| 控制器状态机 | `player/danmu/DanmuLoadController.java:45-345` | `check()` 先取消旧请求、递增 `loadSeq/seekGeneration`、释放旧 `DanmakuView`；视频未就绪则 `pendingPrepare`；就绪后在单线程后台解析 XML，主线程 `prepare()` 后 `startIfReady()`；初始只加载 500 条（`INITIAL_BATCH_SIZE`），之后每次 1000 条（`APPEND_BATCH_SIZE`）分批 `addDanmaku`，避免大弹幕文件卡主线程；`startIfReady` 等到“视频正在播放且 DanmakuView 已 prepared”，调用 `danmuView.seekTo(position)` 与 `start(position)`。 |
| seek/暂停/恢复/切集 | `player/MyVideoView.java:81-136`、`DanmuLoadController.java:265-345` | `seekTo` 转发给监听器：`onDanmuSeek()` 记录 `pendingSeekPosition`、递增 generation/seq、隐藏并等待重新解析当前时间之后的弹幕，再从新位置开始；`pause/resume` 直接调用 `danmuView.pause()/resume()`；切集/重置调用 `reset()` 清空；播放完成回调 `startIfReady` 重新 `seekTo/getCurrentPosition`。 |
| XML 解析 | `bean/Danmu.java:15-160`、`player/danmu/Parser.java:267-360` | `Danmu.fromXml()` 先尝试 `XmlPullParser`，失败回退正则；对裸 `&` 做转义；支持按 `startPosition` 过滤；`Parser` 把 XML 内容（本地 `file`、`http`、内联字符串）解压（gzip/deflate）后生成 `BaseDanmaku`；`p` 属性取 `time,mode,size,color`，其余字段忽略；支持特殊位置弹幕 `SpecialDanmaku` 的 JSON 解析。 |
| 渲染参数 | `DanmuLoadController.java:57-78` | `DanmakuContext.setMaximumLines(四类弹幕同一 maxLine)、setScrollSpeedFactor、setDanmakuTransparency、setScaleTextSize、setDanmakuStyle(DANMAKU_STYLE_STROKEN, 3)、setDanmakuMargin(8)`。 |
| 倍速问题 | `player/MyVideoView.java`、`DanmuLoadController.java` | 未看到对播放倍速同步弹幕的专门处理（只设置 `setScrollSpeedFactor` 静态滚动速度）；DanmakuFlameMaster 自身时钟与被播放器倍速的联动不完整。**推断**：非 1x 时容易越播越不同步；MacBox 应避免此模式。 |

#### 2.2.2 字幕实现

- 文件/网络字幕：`subtitle/SubtitleLoader.java:38-300` 支持本地文件、`http(s)`、`data:` URI；用 `UniversalDetector`（mozilla universalchardet）检测编码，`UnicodeReader` 处理 UTF-8/16/32 BOM；按扩展名分派 `FormatSRT / FormatASS / FormatSTL`，扩展名不认识时依次尝试 SRT/ASS 等解析器（`loadAndParse` 内 fallback）。`FormatASS`、`FormatSRT` 等文件头部为 J. David Requejo 的 MIT 许可（Copyright 2012），属于轻量 parser，不渲染复杂 ASS 特效。
- 渲染：`subtitle/DefaultSubtitleEngine.java:90-290` 每 100ms 用 `mMediaPlayer.getCurrentPosition()` 查当前 cue，如果命中 cue 则下一轮延迟到该 cue 结束时间；时间偏移是把所有 cue 的 `start/end` 整体平移（`setSubtitleDelay`）；`player/subtitle/widget/SimpleSubtitleView.java` 用 `TextView` + 描边 `TextView` 绘制，支持换行、`\N`、HTML、去除 `{...}` 样式标签和 ASS 前导 9 字段，整体能力是纯文本字幕，不支持 ASS 定位/动画。
- 设置：`util/SubtitleHelper.java` 文字大小按屏幕尺寸自动（16/24/36/46，可调 12–60）；时间延迟毫秒（UI 每按一次 ±0.5s，存 `SUBTITLE_TIME_DELAY`）；Exo 内嵌字幕缩放 50%–200%（步进 5%）、位置 0–80%（步进 0.5%）。
- 内嵌字幕：`player/ExoPlayer.java:223-240, 285-370` 使用 `TrackSelectionOverride` 选择文本轨，并通过 `SubtitleOffsetRenderersFactory` 给文本渲染器注入 `internalSubtitleDelayUs`；`SimpleSubtitleView` 与 `mExoSubtitleView` 负责外部/内嵌字幕开关；`player/IjkMediaPlayer.java:71, 216-270` 打开 IJK `subtitle=1` 并从 `ITrackInfo.MEDIA_TRACK_TYPE_TIMEDTEXT` 枚举内置字幕。`ui/fragment/PlayFragment.java:532-640, 769-900` 提供“内置字幕 / 本地字幕 / 在线字幕”入口，`SubtitleDialog` 提供大小/偏移/样式/位置调节（Exo 内嵌模式下用 `Cue` 重新设置 `fractionalTextSize` 与 `bottomPaddingFraction`）。
- 局限：AGPL 许可；在线字幕搜索依赖第三方字幕站，代码中可见 assrt/aliyun 等 Referer/UA 处理，没有官方授权保证。

### 2.3 takagen99/Box（TVBox 生态另一主流分支）

- 仓库：`https://github.com/takagen99/Box`
- commit：`258a5fef61578869ae905ca230bdde9e99fc19a8`（2026-02-27 11:16 +0800）
- 许可证：**GNU AGPL v3**。
- 依赖：`androidx.media3:*:1.3.1`、`com.github.anilbeesetti.nextlib:nextlib-media3ext:0.7.1`、`com.github.ctiao:DanmakuFlameMaster:0.9.25`。
- 弹幕：`app/src/main/java/com/github/tvbox/osc/player/danmu/Parser.java` 与 TVBoxOS 的 Parser 同源，解析 Bilibili XML；`ui/activity/PlayActivity.java:195-225, 1055-1065` 初始化 `DanmakuView` 和 `DanmakuContext`，设置四类弹幕最大行数、`scrollSpeedFactor`、透明度、字号缩放、描边样式；设置变化时后台 `release + prepare`，并 `seekTo(videoView.getCurrentPosition())`；`player/MyVideoView.java:42-93` 在 `seekTo/pause/resume/stop/release` 时同步转发给 `DanmakuView`；在播放器 prepare/start 后 `danmuView.start(currentPosition)`。
- 弹幕设置：`ui/dialog/DanmuSettingDialog.java` 与 TVBoxOS 类似（开关、颜色、速度、字号、行数、透明度、搜索入口）。
- 字幕：`subtitle/format/FormatSRT/FormatASS/FormatSTL/FormatTTML`、`subtitle/SubtitleLoader/DefaultSubtitleEngine/SimpleSubtitleView` 与 TVBoxOS 同源；在 `EXOmPlayer.java`/`IjkmPlayer.java` 中枚举媒体文本轨供切换；自研/内置播放器同样存在倍速不联动弹幕的问题（与 TVBoxOS 相同，未看到独立时钟同步实现）。

### 2.4 已下载 APK 静态查看（只做类名/字符串核对，不执行、不复制）

- 路径：`~/Downloads/TV播放器_2026-12-20/` 下的 `影视仓/影视仓-TV6.2.14-64位.apk`、`OK影视/OK影视-电视版-5.1.6.apk`、`蜂蜜FongMi/FongMi-TV-5.9.7-arm64.apk`。
- **影视仓 TV 6.2.14（2026-12-07）**：仅静态检查 `classes*.dex` 字符串，出现 `master/flame/danmaku/ui/widget/DanmakuView` 及 `DANMAKU_*` 设置键，说明该 APK 内置 DanmakuFlameMaster；未发现可核实的影视仓官方开源仓库，不应作为可复用源码来源，也没有从其提取资源或代码。
- **OK影视 5.1.6**：静态字符串含 `com/fongmi/android/tv/bean/Danmu`、`com/fongmi/android/tv/gson/DanmakuAdapter`、`master/flame/danmaku/ui/widget/DanmakuView`、`tv/danmaku/ijk/media/player/IjkMediaPlayer`，符合“早期 FongMi 分支 + IJK + DanmakuFlameMaster”的形态。
- **蜂蜜FongMi 5.9.7**：静态字符串含 `androidx/media3/exoplayer/libass/*`、`DanmakuView`、`exo_danmaku must be a DanmakuView`、`Failed to compile libass shader` 等，和当前 FongMi/TV 源码中使用 Media3 danmaku + libass 的路线一致；弹幕数据上限字符串 `Danmaku response exceeds limit for ...` 也与 `FetcherUtil.MAX_RESPONSE_BYTES`（8 MiB）吻合。

---

## 3. 字幕：能力、限制与实现方案

### 3.1 格式与平台能力矩阵

| 场景 | AVPlayer / AVFoundation（MacBox 当前） | media_kit + libmpv | 备注 / 需要的转换或库 |
|---|---|---|---|
| HLS 内嵌 WebVTT / CEA-608/708 | 原生支持，通过 `AVMediaSelectionGroup`（legible）选择；`AVPlayerView` 可显示，也可用 `AVPlayerItemLegibleOutput` 取 `NSAttributedString` 自绘 | libmpv 原生支持，作为字幕轨出现在 `player.stream.tracks.subtitle`，`setSubtitleTrack` 切换 | 需要为 HLS 准备带 WebVTT 的 fixture 才能验证；HLS 的 `EXT-X-MEDIA` 字幕语言/名称可显示 |
| MP4/MOV 内嵌文本字幕 | 取决于封装/编码（如 QuickTime text、部分 `tx3g`/mov_text）；不是所有 MP4 内嵌字幕都能被 AVFoundation 识别，需用真实样本实测 | libmpv 支持 MP4/MOV 中 SRT/ASS/tx3g 等文本轨（取决于 FFmpeg 解复用器） | MacBox 当前只允许 MP4/M3U8；若真片是 MP4 内嵌 mov_text，先实测 AVAsset 是否暴露 legible group；若不支持则需要 mpv 或转换 |
| MKV 内嵌 SRT/ASS/SSA/PGS | **不支持**（`MediaURLResolver` 直接拒绝 mkv，AVFoundation 对 MKV 支持也有限） | **完整支持**，libass 渲染 ASS/SSA，含字体嵌入、`\pos/\move/\an`、卡拉 OK 等 | 若要“真实源兼容”，media_kit/libmpv 是唯一现实路线；单纯 AVPlayer 无法覆盖 |
| 外部 SRT | 无“挂载外挂字幕”的 AVPlayerItem API；需解析后 overlay 自绘，或自行组装 composition | `SubtitleTrack.uri(...)`/`SubtitleTrack.data(...)` 直接挂载，libass 渲染 | MacBox 现有 MP4/M3U8 下，自绘 overlay 最轻量；注意 SRT 序号容错、时间格式 `hh:mm:ss,mmm` / `mm:ss.mmm`、多行、`{\an8}` 等基础标签 |
| 外部 VTT | 无直接挂载 API；可解析后 overlay；或转成 HLS 字幕轨（过重） | `SubtitleTrack.uri(...)` 原生支持（经 FFmpeg/libass） | 自绘时要支持 `NOTE`、`STYLE` 区块跳过，cue `line/position/align` 可按需支持或忽略 |
| 外部 ASS/SSA | 无原生支持；Swift 自解析只能做“降级纯文本/基础样式”（取 Dialogue + 基础字体/颜色/底部位置），特效、定位、动画、矢量绘制会丢失 | **原生完整支持**（libass）；`sub-ass-override` 可控制是否强制覆盖样式 | FongMi 用 libass；TVBox 旧实现用 `FormatASS` 解析后转 TextView 纯文本，说明“能显示文字”与“还原 ASS”差距很大；MacBox 若要显示字幕组 ASS 需 media_kit 或自带 libass（ISC 许可） |
| 编码 | 内嵌由容器声明；外部文件需自行检测。建议顺序：BOM（UTF-8/16 LE/BE/32）→ 严格 UTF-8 → `NSString.stringEncoding(for:encodingOptions:...)` → 尝试 GB18030/GBK/Big5/Shift-JIS；可选 MPL-1.1 的 `uchardet` | FFmpeg/libmpv 自动探测编码；可用 `--sub-codepage`（如 `auto`/`utf8`/`gb18030`）纠正 | TVBoxOS 同时用 BOM Reader + UniversalDetector；下载的 SRT 常见 GBK，必须处理，不能直接 `String(data:encoding:.utf8)` 失败即报错 |
| 时间偏移 | 外挂 cue 自绘：显示时用 `mediaTime - offset`；内嵌系统轨道不能直接偏移（需 `AVPlayerItemLegibleOutput` 自绘或重建 item / 用 mpv） | `sub-delay`（毫秒，正数延后显示）；主/副字幕可分别设置 `secondary-sub-delay` | FongMi 偏移范围 ±300,000ms（5 分钟），TVBoxOS 按钮每步 0.5s；MacBox 推荐 UI ±60s 或沿用 ±300s，步进 0.5s/0.1s，带重置 |
| 字号/颜色/描边/位置 | 外挂 overlay 完全可控；内嵌系统渲染只能跟随系统字幕样式，不能按 App 设置细调（除非用 legible output 自绘） | `sub-scale`、`sub-font-size`、`sub-pos`、`sub-color`、`sub-border-color`、`sub-back-color`、`sub-font`、`sub-ass-override`、`secondary-sub-pos` 等 | FongMi：原始/系统/自定义三档最合理，默认保留 ASS 自带样式；MacBox 自绘时建议同样三档：默认样式 / 自定义（字号、主色、描边、位置） |
| 双字幕 | 自绘可做双 cue 叠加（两套轨道各自解析/偏移）；AVPlayer 原生不支持同时选两条 legible 轨 | `secondary-sub-*` 系列属性原生支持第二条字幕轨 | FongMi 支持主/副字幕及独立偏移；MacBox 可放 Phase 2，不阻塞 MVP |
| 图片字幕（PGS/DVB） | AVFoundation 不支持（MKV 也进不来）；自绘也需解码位图 | libmpv 支持 PGS/DVD/DVB 位图字幕（FFmpeg 解码），`sub-bitmap-brightness` 之类控制亮度 | TVBoxOS 在 Exo 中识别 `pgs/dvb/vobsub` 并剥离/单独处理；MacBox 当前容器限制下暂不涉及 |

### 3.2 对当前 MacBox 的字幕方案（AVPlayer 路线）

**推荐 MVP：外挂字幕 overlay，先覆盖下载/同目录 SRT/VTT；ASS 基础文本降级。**

1. 数据模型（可放 `MacBoxCore`，纯 Swift 便于测试）：
   - `SubtitleCue { startMs: Int, endMs: Int, text: String, style: CueStyle? }`，`SubtitleTrack { id, title, language, source: .embedded/.local/.remote, cues: [SubtitleCue] }`。
   - `SubtitleDocument` 解析完成后按 `startMs` 排序，处理重叠/同时间合并（TVBoxOS 有 `mergeSameTime` 合并同起止时间的多行 cue，避免多行重叠渲染错位）。
2. 解析器：
   - `SRTParser`：兼容序号缺失/乱序、`hh:mm:ss,mmm` 与 `.` 毫秒、多行文本、`<i>/<b>/<u>/<font color>` 基础标签、`{\an8}` 等 SSA 标签转为顶部定位提示（可选）。
   - `VTTParser`：去掉 `WEBVTT`、`NOTE`、`STYLE` 块；解析 `MM:SS.mmm`/`HH:MM:SS.mmm`、`align/line/position` 基础字段。
   - `ASSParser`（降级）：解析 `[Script Info]` 的 `PlayResX/PlayResY`、`[V4+ Styles]` 的 Fontsize/PrimaryColour/OutlineColour/Bold/Alignment/MarginV、`[Events]` 的 `Dialogue: layer,start,end,style,name,marginL,marginR,marginV,effect,text`；去掉 `{...}` 标签、把 `\N/\n` 转行、`\h` 转空格；只保留基础样式。**明确标记“ASS 特效降级”并在 UI 提供选择 media_kit 的提示，不宣称完整支持 ASS。**
   - 编码：按 3.1 的顺序检测；解析失败时返回明确错误（“字幕文件编码无法识别/为空/格式不支持”），不要静默无字幕。
3. 渲染层：
   - 在 `PlayerView.videoStage` 的 `ZStack` 中，视频表面之上添加 `SubtitleOverlayView`（SwiftUI `Canvas` 或 AppKit `NSTextField`/CoreText layer），按 `geometry` 计算 16:9 显示区域内的底部安全区。
   - 只依赖当前媒体时间 `t`（`PlayerModel.elapsed` 在播放时插值、暂停/缓冲/结束时冻结，seek 时立即更新）；实际实现可在 overlay 内用 `CADisplayLink`/`CVDisplayLink` 或 SwiftUI `TimelineView(.animation)` 读取 `player.currentTime()` 或 `PlayerModel.elapsed`，不要用独立 `Timer` 自己累加。
   - 位置：`bottomPaddingFraction` 默认约 0.04–0.08；支持用户位置 0–80%（参照 TVBoxOS/FongMi 的百分比位置），字号按视频显示高度比例缩放（FongMi `DEFAULT_TEXT_SIZE_FRACTION = 0.046`，TVBoxOS Exo 用 0.0533 × scale，可作为起点）。
   - 样式：默认/自定义两档（MVP 可省系统档）：文字色、描边色/宽度、背景色/透明度、字号、粗体；设置即时生效，不重载视频。
   - 时间偏移：显示时 `effectiveTime = t - offsetMs`，偏移变化立即重算；不从文件改写 cue 数组，这样 seek 和调整都不需要重建轨道。
4. 内嵌字幕：
   - 在 `PlayerModel.load` 加载 `AVPlayerItem` 后异步 `AVURLAsset.loadMediaSelectionGroup(for: .legible)`（使用 async API，不阻塞主线程）；枚举 `group.options`，读取 `locale`、`displayName`、`mediaType` 等生成轨道列表（`AVPlayerItem.select(_:in:)` 选中）。
   - `AVPlayerView` 会显示选中的系统字幕；如果需要统一字号/颜色/位置/偏移，则用 `AVPlayerItemLegibleOutput`（设置 `advanceIntervalForDelegateInvocation` 与 `suppressesPlayerRendering = true`）接管为 `NSAttributedString` 自绘，再叠加偏移；注意 `AVPlayerItemLegibleOutput` 仅对 AVFoundation 能解码的文本轨生效，需用真实样本验证。
   - **验收前先确认容器**：目前 MacBox 只允许 MP4/M3U8；若真实 MP4 的 mov_text 不被 AVFoundation 暴露，或需要 MKV，必须评估 media_kit/libmpv 路线，不要用“改后缀/硬解封装”掩盖。
5. 与 FongMi 对齐的交互：
   - 播放器顶部/底部控制栏加“字幕”按钮，打开面板：轨道列表（关闭/内置轨道/外挂文件/已加载文件）、本地文件选择（`NSOpenPanel` 限制 `.srt/.vtt/.ass/.ssa`；或同目录扫描）、时间偏移 -/+ 0.5s（或 0.1s）、字号、颜色/描边、位置、重置；显示当前字幕文件名与编码。
   - 同目录自动发现：参考 `LocalSubtitleScanner`，扫描 `videoURL.deletingLastPathComponent()` 中基名相同或 `基名.*` 的字幕，精确同名优先；网络视频不做同目录扫描，改为用户手动选择或后续远程字幕接口。

### 3.3 media_kit / Flutter + libmpv 路线

如果 MacBox 转向 Flutter，或决定先引入 libmpv 解决 MKV/ASS/FLV 等格式：

- 依赖：`media_kit`（MIT，项目根 `LICENSE` 已核实 2026-12-21）+ `media_kit_video` + `media_kit_libs_macos_video`（打包 libmpv；libass 为 ISC，libmpv/GPL 组件许可需按实际分发的二进制核实并遵守）。
- 字幕接入（已核对 media_kit `main` 源码）：
  - `Player.setSubtitleTrack(SubtitleTrack.uri(uri, title: ..., language: ...))` 或 `SubtitleTrack.data(...)` 挂载外部字幕；`SubtitleTrack.no()` 关闭；轨道列表来自 `player.state.tracks.subtitle` / `player.stream.tracks.subtitle`，当前轨在 `player.state.track.subtitle`（`media_kit/lib/src/player/player.dart:291-308`）。
  - 通过 `(player.platform as NativePlayer).setProperty('sub-delay', '500')` 等设置 mpv 原生属性：`sub-delay`、`sub-scale`、`sub-pos`、`sub-font-size`、`sub-color`、`sub-border-color`、`sub-back-color`、`sub-font`、`sub-ass-override`、`secondary-sub-delay`/`secondary-sub-pos` 等；具体可用属性名随 mpv 版本固定，需在实现时用当前 libmpv 实测（`NativePlayer.setProperty` 见 `media_kit/lib/src/player/native/player/real.dart:1232`）。
  - 本地文件自动扫描：mpv `sub-auto`（如 `exact`/`fuzzy`）及 `--sub-file-paths`；或自己在 Dart 扫描后调用 `SubtitleTrack.uri`，后者更可控且与现有 UI 一致。
  - `media_kit_video` 的 `Video` 自带 `SubtitleView` 渲染（libass）；若需统一控制样式，优先用 mpv 属性而不是自绘字幕。双字幕用 `secondary-sub-*` 系列。
- 迁移成本：现有 `PlayerModel`/`PlayerView` 是 SwiftUI/AppKit 原生栈；只为了弹幕引入 Flutter 不划算。**建议决策点放在“是否需要 MKV/FLV/ASS 完整支持”**，而不是弹幕本身。

---

## 4. 弹幕：匹配、同步与设置

### 4.1 电视端共同模式与差异

| 关注点 | FongMi/TV 5.9.7 | TVBoxOS (q215613905) | takagen99/Box |
|---|---|---|---|
| 弹幕引擎 | Media3 `androidx.media3.ui.danmaku.DanmakuPlayerViewController`（绑定 `PlayerView`，由播放器时间线同步）；数据获取/解析部分在 app 侧 fetcher 注入 | DanmakuFlameMaster `DanmakuView` + 自定义 `Parser`/`DanmuLoadController` | 同 TVBoxOS（DanmakuFlameMaster 0.9.25） |
| 匹配参数 | 影片名 `history.getVodName()` + 集名 `episode.getName()`；繁转简；`site.danmaku` 可禁用 | 影片名 `mVodInfo.name` + 当前线路集名 `series.name`；`progressKey` 防过期结果 | 同源，使用影片名与集名；有搜索入口 |
| 自动/手动 | 自动搜索可开；支持搜索弹窗预填/改词、列出多个弹幕源切换、本地文件、spider 优先 | 自动仅当前无弹幕时触发；支持搜索弹窗、内置 API/自定义 API | 支持搜索弹窗、本地/在线加载 |
| 源数据格式 | `{name,url}` 列表；单源可以是平台页面 URL（fetcher 去取 cid/vid 等）或直接弹幕文件 URL | 搜索 API 返回源 URL；支持搜索列表和直接弹幕文本；XML 为主，内置接口还会把评论 JSON 转 XML | XML 为主，Parser 兼容 file/http/内联字符串 |
| 暂停/恢复 | 绑定 PlayerView，由 Media3 控制器同步（已核实调用侧；内部实现来自外部库） | `MyVideoView.pause/resume` 转发 `DanmakuView.pause/resume` | 同 TVBoxOS |
| seek | 控制器随 Player seek；切换到新弹幕源时 `setDataSource` 重建 | `onDanmuSeek` 清空重建 `DanmakuView`，从当前播放位置重新解析/`seekTo/start` | `seekTo` 转发 `danmuView.seekTo(pos)`（未做分段解析，大文件成本高） |
| 倍速 | Media3 播放器时间线驱动（若内部用 `Player.getCurrentPosition()`/speed 则自动一致；需要在真机 2x 下复核） | 未见倍速联动；`scrollSpeedFactor` 是静态弹幕速度，不等于播放器倍速 | 同 TVBoxOS，未见倍速同步 |
| 上下集/切换 | 每次 `loadDanmaku` 新搜索结果，`setDataSource` 更新；`PlaySpec` 每次重建；手动选择的源在当前 spec 内保留 | 换集/换源调用 `reset`/`reloadForPlayback`，清空旧 `DanmakuView`；请求序号防串台 | 重新 `checkDanmu` 时 `release` + 重新 `prepare` |
| 设置丰富度 | 很高：4 个分组、十多项参数、分组/全部重置 | 较低：仅开关/速度/字号/行数/透明度/颜色；毫秒级时间偏移不在弹幕设置里 | 类似 TVBoxOS |

### 4.2 推荐同步模型（详细设计，适用于 SwiftUI 与 Flutter）

**核心原则：弹幕位置是媒体时间的纯函数。**

设当前播放器媒体时间为 `tMedia`（秒），弹幕有 `timeMs`、类型、持续时长 `durationMs`、文本宽度 `w`、屏幕宽度 `W`、轨道/泳道区域。滚动弹幕的横坐标：

```text
progress = (tMedia - timeMs) / duration                    // 0...1
x = W - progress * (W + w)                                 // 右→左，完全离开屏幕后消失
// 左→右时： x = -w + progress * (W + w)
```

固定弹幕在 `[timeMs, timeMs + fixedDuration)` 内出现在顶部/底部对应行。

这样：

- **暂停**：`tMedia` 不前进，所有弹幕自动冻结，不需要 `pause()` 每个动画。
- **seek**：直接把 `tMedia` 设为新位置，按新的 `tMedia` 做二分查找，重新计算活跃弹幕的 `progress`；不需要重放历史弹幕（或只给新位置附近 `[t- durationMs, t]` 的少量弹幕补位，保持自然）。
- **倍速**：`tMedia` 随播放器倍速推进（如 2x 时每秒走 2 秒媒体时间），滚动弹幕在屏幕上停留的媒体时长仍为 `durationMs`（8s），因此实际观感速度也随倍速变快/变慢，和视频内容保持同步；无需单独改 `scrollSpeedFactor`。若产品希望“弹幕在屏幕上视觉速度不随倍速变化”，才需要额外缩放 `duration`，FongMi/TV 没有证据表明这样做，默认跟随媒体时间更符合“同步”定义。
- **卡顿/缓冲**：只在播放器实际处于播放状态时推进 `tMedia`；`PlayerModel.phase` 为 `.buffering/.loading/.paused/.ended` 时冻结。现有 `elapsed` 在缓冲时未必更新，渲染层需用 `CADisplayLink` 读 `player.currentTime()` 或结合 `phase` 判断。
- **帧率**：`PlayerModel` 的 0.25s observer 只适合进度条/状态；弹幕用 `CADisplayLink`/`CVDisplayLink` 每帧读 `player.currentTime()`（AVPlayer 是线程安全的）或维护 `anchorMediaTime + anchorWallTime * rate`，避免 4fps 抖动；在 `seek`、`rate` 变化、`pause`、`buffering` 时重置 anchor。
- **数据加载**：解析在后台队列/Isolate 完成，排序后主线程替换；限制单文件条数与总内存（FongMi `FetcherUtil` 8 MiB 响应上限；TVBoxOS 初始 500 条/后续 1000 条分批）。大量弹幕时每帧只遍历活跃窗口（维护按时间排序的数组 + 活跃列表），不要每帧全量 filter。

### 4.3 设置项建议（直接参考 FongMi 默认值，按 MacBox 体量收敛）

FongMi `setting/DanmakuSetting.java` 已核实的默认值与范围（建议 MVP 沿用默认值，把高级项放在“更多”或二级面板）：

| 分组 | 设置 | FongMi 默认 | 范围/说明 | MacBox MVP 建议 |
|---|---|---|---|---|
| 总开关 | 加载/显示 | `danmaku_load`、`danmaku_show` 默认开启后为 true | 关闭时隐藏弹幕按钮效果/不请求 | 保留“显示弹幕”开关 |
| 时间 | 时间偏移 | 0 ms | 设置面板单独滑条，建议 ±60s 起，长期支持 ±300s | 保留（±60s，步进 0.1s/0.5s） |
| 时间 | 滚动持续时长 | 8000 ms | 3000–15000 ms | 高级项，可先固定 8s 后开放 |
| 时间 | 固定（顶/底）持续时长 | 5000 ms | 2000–10000 ms | 高级项，可先固定 5s |
| 外观 | 字号缩放 | 1.0 | 0.5–3.0 | 保留（0.6–2.0 更克制，参考 TVBoxOS） |
| 外观 | 透明度 | 0.0（即不透明） | 0.0–0.9（0 最不透明、0.9 最透明） | 保留（0–0.9） |
| 外观 | 粗体 | false | — | 可选 |
| 外观 | 字体 | 系统字体 | 可加载外部字体 | 后置 |
| 外观 | 样式 | 描边 | 无 / 阴影 / 描边 / 投影 | 保留描边/阴影/无三档即可 |
| 外观 | 描边宽度系数 | 0.12 | 0.05–0.3 | 高级项 |
| 外观 | 阴影透明度 | 0.1 | 0–0.9 | 高级项 |
| 外观 | 颜色模式 | 默认（使用弹幕自带颜色） | 默认 / 彩色 / 渐变 | 保留默认/彩色；不强制改色 |
| 密度 | 屏幕最多条数 | 150 | 10–500 | 保留（默认 150 或 100） |
| 密度 | 滚动区域比例 | 0.5 | 0.1–1.0（占屏幕高度） | 保留为“显示区域”滑条，默认 50% |
| 密度 | 滚动间隔系数 | 0 | 0–5.0 | 高级项 |
| 密度 | 行距 | 1.4 | 1.0–2.0 | 高级项 |
| 密度 | 最大滚动/顶部/底部行数 | 0（自动） | 滚动 0–20，固定 0–10 | 可先自动，或参考 TVBoxOS 给“最大行数 1–15”一个简化项 |
| 显示类型 | 滚动/顶部/底部/逆向/定位/字幕型/特殊型 | 全部 true | 各类开关；关闭对应类时不渲染且禁用相关行数 | MVP 至少保留：滚动、顶部、底部、逆向开关 |
| 搜索 | 自动搜索 | 开（需总开关与 API） | — | 默认本地导入时关闭网络自动搜索；启用在线源时再开 |
| 搜索 | spider 优先 | 关 | 站点内置弹幕 vs API 搜索结果优先级 | 后续接在线时再考虑 |

TVBoxOS 的紧凑面板可作为“最小可用 UI”参考：只有开关、颜色（默认/随机）、速度（超慢/慢/适中/快）、字号档位、最大行数、透明度；FongMi 的四组完整面板适合作为“高级设置”展开。MacBox 建议主面板放 **开关、来源、偏移、字号、透明度、速度、显示区域/行数、类型开关**，其余放“高级”。

### 4.4 弹幕匹配与每集切换流程（建议）

1. **输入键**：`MediaMatchKey { videoTitle = detail.summary.name, episodeTitle = episode.title, siteName = source.name, episodeNumber = parseEpisodeNumber(episode.title) }`。`parseEpisodeNumber` 支持“第(\d+)集/话/期”“EP?\s*(\d+)”“\d+(?=\\.)”；无法解析时传原始 `episodeTitle`（与 FongMi/TVBoxOS 做法一致）。
2. **规范化**：去首尾空白、全角转半角、合并空白、移除“HD/高清/国语/中字”等后缀（可选），繁转简（Foundation 可用 `StringTransform("Hant-Hans")`，需测试；不要求精确，仅提高匹配率）。
3. **自动加载**：仅当“弹幕总开关打开 && 已配置在线源或上一集成功源开启自动搜索”时触发；请求带 `requestGeneration`，切集/切线路/手动选源时递增，回调校验 generation 与当前 `PlaybackContext.id`，过期丢弃（对应 TVBoxOS `progressKey`、FongMi `playbackId`）。
4. **清空与保留**：切集时立即清空旧弹幕数据并取消在途请求；可在内存/`UserDefaults` 记录“影片+集”手动绑定的弹幕源 URL 与偏移（可选）；默认每集重新自动匹配。切线路是否保留同集弹幕：建议保留同集已选源（片名/集名一致时），仍重新校验。
5. **匹配失败**：不要阻塞视频；在弹幕按钮上显示状态点/“未找到弹幕”，打开面板可手动搜索或选择本地文件；手动选择后记住到当前集。
6. **弹幕源优先级**：参考 FongMi，允许“片源自带弹幕（CMS 后续若返回）→ 用户手动选择 → 自动搜索”。MacBox 当前 CMS 模型没有弹幕字段，先做“本地文件 + 手动/自动在线源”。

### 4.5 本地弹幕文件格式（第一实现阶段）

优先支持 **Bilibili XML**（电视端事实标准），其次弹弹play JSON；不依赖网络：

```xml
<i>
  <d p="12.345,1,25,16777215,1700000000,0,abc123,12345">弹幕文本</d>
</i>
```

`p` 字段（参照 Bilibili XML 与 FongMi `DanmakuData.java`/TVBoxOS `Parser.java`、`Danmu.java`）：
- `[0]` 出现时间（秒，浮点）→ 毫秒；
- `[1]` 模式：`1/2/3` 滚动（右→左），`4` 底部固定，`5` 顶部固定，`6` 逆向滚动（左→右），`7` 高级定位，`8` 代码/特殊弹幕；MVP 支持 1、4、5、6，其余可忽略或按普通滚动降级；
- `[2]` 字号（Android 密度单位，跨平台需映射为相对视频高度比例，不建议直接当 pt）；
- `[3]` 颜色十进制 RGB（如 `16777215` 白色）；深色文字需加浅色描边/阴影；
- `[4]` 发送时间戳（unused）；
- `[5]` 弹幕池（0 普通/1 字幕/2 特殊）；
- 其余字段（uid、dmid 等）可选忽略；文本需 XML 实体反转义，过滤畸形 `&`，限制单条长度（FongMi 源码中可见 4096 字符上限）。
- 弹弹play JSON（社区常见）：`{ "comments": [ { "cid": ..., "p": "time,mode,color,uid", "m": "text" } ] }`，解析时映射到统一 cue；注意其 `p` 字段顺序与 B 站 XML 不同，需单独适配（本报告未从电视端源码核实到该格式实现，属于**建议支持格式**，实现前按弹弹play 官方文档复核）。

**大文件策略**：解析在后台；按时间排序后只保留活跃窗口索引；单文件上限（如 50 万条/16 MiB，参考 FongMi 8 MiB 响应上限与 TVBoxOS 分批）并在 UI 提示截断。

---

## 5. 在线来源、授权与分阶段处理

### 5.1 来源分类

| 类型 | 例子 | 需要什么 | 授权/合规结论 |
|---|---|---|---|
| 本地弹幕文件 | Bilibili XML、弹弹play JSON、其他网站导出的 XML/JSON | 用户选文件，不需要账号/网络 | **最安全，MVP 默认**；仍需注意用户自备内容的版权与来源 |
| 用户自配弹幕搜索服务 | 自建 `danmu-api`/类似 FongMi 的搜索服务，URL 模板 `/search?name={name}&episode={episode}` 返回 `[{name,url}]` | 用户自己填写 endpoint；若服务需 token，由用户填在 URL/自定义 header 中，MacBox 不内置凭据 | 可行；MacBox 不默认捆绑任何公共实例；需要明确提示“由你提供的服务负责数据来源与授权” |
| 平台公开网页接口 | B 站 `comment.bilibili.com/{cid}.xml`、腾讯/爱奇艺/优酷/芒果页面接口（FongMi `player/danmaku/*Fetcher` 的做法） | 通常无需登录，但可能需要 Cookie/Referer/UA，接口可能变动、限流、返回验证；B 站部分接口需要 wbi 签名 | **不是官方授权的第三方 API**；仅用于用户主动输入对应视频页面/授权抓取时技术验证，不应作为默认功能或商业承诺；需遵守各平台 ToS/robots/版权，不绕过访问控制 |
| 社区内置聚合地址 | TVBoxOS 源码中默认 `https://logvardanmu.konfan.cn/87654321` 等 | 无官方文档/可用性/隐私保证 | **不采用、不默认内置**；其可用性和数据合法性不可控，可能收集查询信息 |
| 弹弹play 开放平台 | 弹幕匹配/获取 API（`api.dandanplay.net`） | AppId + AppSecret（第三方应用通常需申请/审核），请求需签名；用户账号登录用于个人弹幕库等 | **可按官方开放平台协议接入**，但必须用用户自己的 AppId/AppSecret（或应用经批准后的凭据），遵守其条款；弹幕内容仍有版权与第三方来源问题 |
| OpenSubtitles | REST API（字幕搜索/下载） | **API Key**（consumer key + 应用名/版本）；部分下载/功能需要用户登录 | **官方有正式 API 与授权机制**；接入时需用户提供/申请 API Key，遵守 rate limit 与署名要求 |
| ASSRT（伪射手）等 | `assrt.net` API | `assrt_token`（账号 token） | 需要账号/凭据；不是匿名免费源；MacBox 不应硬编码 token |
| SubHD / 字幕库 / 射手网镜像等 | 网页抓取/非公开接口 | 无官方 API/无授权 | 不承诺、不建议做默认来源；若用户自行提供解析规则，也需注意站点条款与版权 |

> 结论：MacBox 应承诺的是“**字幕/弹幕能力 + 用户可控的数据源**”，而不是“自带全网字幕/弹幕”。任何需要登录、API Key、签名或抓取 cookie 的来源都必须由用户显式配置并存储在本机 Keychain/本地设置；不读取/输出 token、cookie。

### 5.2 分阶段接入

**阶段 A（本地优先，无网络凭据）**
- 字幕：本地 SRT/VTT 文件选择 + 同目录扫描 + 页面内嵌字幕（AVFoundation 支持范围内）；设置：字号、颜色/描边、位置、偏移、编码提示。
- 弹幕：本地 Bilibili XML / JSON 导入（文件选择，或拖入），离线解析、渲染、完整设置面板；无自动搜索。
- 这是本报告建议最先交付的范围，验收不依赖任何外部服务。

**阶段 B（用户配置的在线弹幕搜索，可选开启）**
- 在设置里提供“弹幕搜索服务地址”（留空时禁用自动搜索）。协议兼容 FongMi 两种形态：
  1. URL 含 `{name}`/`{episode}`：GET 替换（URL encode）；
  2. 否则 POST 表单 `name`、`episode`；
  3. 响应 JSON 数组 `[{"name": "...", "url": "..."}]`，`url` 可为可直接下载的 XML/JSON 弹幕，或后续支持平台页面解析器（先只支持直链 XML/JSON，避免把平台抓取逻辑写死）。
- 自动匹配时机、防过期、手动搜索弹窗、每集绑定与清空按 4.4；用户可关闭自动搜索。
- 不内置任何公共 endpoint、不内置第三方 token；错误展示明确（超时/空结果/非 JSON），不阻塞播放。

**阶段 C（带官方凭据的服务，按需）**
- 弹弹play：用户在设置中填写自己申请的 `AppId/AppSecret`（存 Keychain），MacBox 实现 `/api/v2/match` + `/api/v2/comment/{episodeId}` 签名请求，遵守官方 API 文档的频率限制与缓存策略（具体路径/签名以届时官方文档为准，本次未联网验证其 2026 版接口细节）。
- OpenSubtitles：用户填写 API Key（及可选账号），搜索字幕列表并下载 `.srt` 到应用缓存后走阶段 A 解析器；显示字幕语言/发布者/评分供选择。
- 任何在线字幕下载完成后仍按阶段 A 本地解析、编码检测、偏移与渲染，不引入第二套播放链路。

---

## 6. 结合 MacBox 的推荐实现顺序与可复用模块

### 6.1 路线选择建议

- **默认路线（不更换播放核心）**：保持 SwiftUI + AVPlayer。适合“MP4/M3U8 + 自备 SRT/VTT + ASS 基础文本 + 本地/自配在线弹幕 XML/JSON”。交付快、风险低、不引入 GPL/Flutter 运行时；缺点是 MKV/ASS 完整特效/多音轨/内嵌字幕覆盖有限。
- **兼容性路线（面向真实源）**：若验收要求 MKV/FLV/ASS 特效/内嵌 SRT 轨等，评估 Flutter + media_kit/libmpv（或为 macOS 原生引入 libmpv 绑定）。`media_kit` 把字幕轨道/偏移/样式/字体/双字幕交给 mpv/libass，MacBox 只需写弹幕 overlay 与平台 UI；代价是重写播放器 UI 与播放状态层，且需核实 libmpv/libass 的许可与打包体积。
- **不要**仅因为弹幕而切 Flutter；弹幕是纯 UI 叠加，SwiftUI/Flutter 都能低风险实现。

### 6.2 建议模块划分（当前仓库）

| 模块 | 建议位置 | 职责 | 可复用/参考 |
|---|---|---|---|
| 字幕数据模型与解析 | `Packages/MacBoxCore/Sources/MacBoxCore/Subtitle*.swift` | `SubtitleCue`/`SubtitleDocument`；SRT/VTT/ASS 降级解析；编码检测；时间偏移纯函数；格式/容量限制 | 解析规则参考 TVBoxOS `SubtitleLoader`/`FormatSRT`/`FormatASS`（仅行为参考，AGPL 代码不直接复制）；MIT 的 J.D. Requejo parser 可评估直接引入并保留版权声明 |
| 弹幕数据模型与解析 | `Packages/MacBoxCore/Sources/MacBoxCore/Danmaku*.swift` | `DanmakuItem`、模式枚举；Bilibili XML 解析、JSON 适配；规范化匹配、集号提取、缓存 key；设置结构体 | 字段定义参考 FongMi `DanmakuData.java`（GPL，不复制代码）、TVBoxOS `Danmu.java`；仅参考规范 |
| 播放时钟 | `MacBox/App/PlayerModel.swift`（扩展）+ `PlaybackClock` | 把 `elapsed/phase/rate/currentTime` 暴露为稳定媒体时钟；seek/rate/pause 事件通知；切集清理回调 | 复用现有 `AVPlayer` 与 `timeObserver`；弹幕层用 `CADisplayLink` 读取 `AVPlayer.currentTime()`，避免改坏现有播放逻辑 |
| 字幕覆盖层 | `MacBox/Views/SubtitleOverlayView.swift`、`SubtitlePanel.swift` | Canvas/CoreText 绘制当前 cue；字号/颜色/描边/位置/偏移；轨道选择面板、本地选择/同目录扫描 | 交互参考 FongMi `SubtitleSettingPanel`/TVBoxOS `SubtitleDialog`；样式参数见 3.1 |
| 弹幕覆盖层 | `MacBox/Views/DanmakuOverlayView.swift`、`DanmakuPanel.swift` | 纯媒体时间函数渲染、泳道分配、碰撞/密度限制、设置面板、时间偏移、开关/类型 | 交互与默认值逐项参考 FongMi `DanmakuSetting`/`DanmakuSettingPanel`；简化桌面 UI，不照抄 Android 组件 |
| 在线服务（后续） | `MacBox/App/DanmakuSourceService.swift`、`SubtitleSourceService.swift` | URL 模板 GET/POST、超时/取消/响应大小限制、generation 校验；凭据只存 Keychain | 协议形态参考 FongMi `DanmakuApi` 与 `VodPlaybackMedia.searchDanmaku`；不引入任何默认公共端点 |

### 6.3 分阶段实现顺序

1. **Phase 0 基础设施（不改变现有播放行为）**
   - 引入 `SubtitleCue`/`DanmakuItem` 纯 Swift 模型与解析器 + 单元测试（SRT/VTT/Bilibili XML、编码字节、偏移、排序/合并）。
   - 在 `PlayerModel` 增加只读媒体时钟查询（`player.currentTime()`）与播放状态/倍速变化通知；`PlayerView` 在 `videoStage` 预留 overlay 层与“字幕/弹幕”入口按钮。
2. **Phase 1 本地字幕 MVP**
   - SRT/VTT 本地文件选择 + 同目录同名扫描 + 编码检测 + overlay 渲染 + 偏移/字号/颜色/位置/重置。
   - 内嵌字幕：AVAsset 枚举可识别 legible 轨道并切换；用真实 MP4/M3U8 样本核实 AVPlayerView 是否显示；如需统一风格再上 `AVPlayerItemLegibleOutput`。
   - ASS 基础文本降级 + 明确提示“特效未还原”。
3. **Phase 2 本地弹幕 MVP**
   - 本地 Bilibili XML（+ JSON）导入；纯媒体时间驱动渲染；泳道/密度/透明度/字号/颜色/偏移/类型开关；暂停、seek、倍速、切集全链路验证。
   - 可先不做在线搜索；弹幕面板显示“本地文件”来源与重载。
4. **Phase 3 在线弹幕与字幕（可选）**
   - 用户配置的搜索 API（GET 模板/POST，兼容 `{name}`/`{episode}` 与 `{name,url}` 结果）；自动匹配、手动搜索弹窗、防过期、按集缓存；无默认公共端点。
   - 凭据型官方源（弹弹play/OpenSubtitles）放最后，单独开关与 Keychain 存储。
5. **Phase 4（条件触发）media_kit / Flutter 或 libmpv 迁移评估**
   - 当真实源验收出现 MKV/FLV、内嵌 ASS/SSA、ASS 特效、双字幕等需求时，先做小规模 spike：Flutter `media_kit` 播一个 MKV+ASS 样本并验证 `setSubtitleTrack`/`sub-delay`；通过后再决定迁移，弹幕模型/格式测试向量可直接复用于 Dart 实现。

---

## 7. 核心验收（少量、可执行）

> 目标不是堆边缘测试，而是证明“真实可用 + 时间同步正确”。建议只保留以下 4 项作为功能验收门槛（另加 1 项数据/权限安全项）：

1. **真实影片内嵌字幕**
   - 素材：1 个真实可播影片样本（优先 MP4/MOV 带真实内嵌文本字幕，如 mov_text/tx3g；或 HLS 带 WebVTT 轨道；若走 media_kit 路线则用真实 MKV 带内嵌 SRT/ASS）。当前 MockServer 的 mp4/HLS 均无字幕轨，**不能**用它们冒充内嵌字幕验收。
   - 通过标准：播放器能列出至少一条内嵌字幕轨并切换显示；关闭后不显示；切集/换片后轨道列表更新且不残留旧字幕；若使用 AVPlayer 且真实样本无法被 AVFoundation 识别，记录为路线缺口并触发 media_kit 评估，而不是当作通过。
   - 风险备注：若真实样本是 MKV 或内嵌 ASS 特效，应直接预期当前 AVPlayer 不满足，属于 Phase 4 触发条件。

2. **本地字幕同步（SRT + 编码 + 偏移 + 样式）**
   - 素材：UTF-8 SRT 与 GBK/UTF-16 至少各 1 个（或同一影片两种编码），外加 1 个简单 ASS。
   - 通过标准：选择/同目录扫描后字幕出现且时间点正确（对照视频对白）；GBK/UTF-16 中文无乱码；偏移 +0.5s/-0.5s 及“重置”立即生效且符号方向符合直觉（正值延后显示）；字号/颜色/位置调整即时生效；seek 后字幕立即切到新时间对应文本；暂停/恢复不漂移；切集自动清除旧字幕并重新扫描/等待用户选择。

3. **弹幕同步（暂停 / seek / 倍速 / 切集）**
   - 素材：本地 Bilibili XML，包含滚动、顶部固定、底部固定及不同颜色/字号；建议同一时间点密集弹幕以观察密度。
   - 通过标准：
     - 播放时弹幕按时间出现、无提前/滞后（对照弹幕时间轴与播放器进度）；
     - 暂停时所有弹幕立即冻结，恢复后从原位置继续；
     - 任意 seek（含进度条拖动、±10s、切集后再回来）后不出现旧弹幕残影/重复/长时间空窗，从新位置附近正确继续；
     - 0.5x/1.5x/2.0x 倍速下连续播放 30s，弹幕与视频内容仍对齐（用同一条带时间戳的弹幕或录屏核对），且切换倍速瞬间不跳变/堆积；
     - 切换上下集立即清空旧弹幕、取消旧请求，新集无弹幕时显示空状态而不显示上一集弹幕；
     - 透明度、字号、速度（滚动时长）、显示区域/行数、屏蔽类型开关即时生效，重启 App 后设置保留。

4. **在线来源边界（若已实现阶段 B/C）**
   - 未配置来源时默认不发起任何弹幕网络请求；用户配置的 URL 模板能正确替换 `{name}`/`{episode}` 并处理空结果/超时/异常响应；快速连续切集时过期响应不会覆盖当前集；凭据只保存在本机 Keychain/安全存储，日志与 UI 不打印 token/cookie。
   - 不把任何内置公共弹幕/字幕站点作为验收前提。

---

## 8. 限制、风险与待确认

1. **AVPlayer 容器与字幕覆盖边界**：本机只读检查确认 MacBox 拒绝 MKV/FLV；AVFoundation 对外部字幕挂载、MP4 内嵌文本轨、legible output 自绘的支持程度必须以真实样本在 macOS 上实测；本报告未修改代码或准备样本，因此“AVPlayer 能否显示某种 MP4 内嵌字幕”属于**待实测**，不能先承诺。
2. **FongMi/TV 的 Media3 扩展来源**：当前检出的 FongMi/TV 使用 `androidx.media3.ui.danmaku.DanmakuPlayerViewController`、`androidx.media3.ui.libass.LibassPlayerViewController` 等接口，但 app 仓库内未包含其实现源码/明确依赖坐标；未来若实现类似能力，需自行选择 libass/libmpv 或可验证的第三方库，不能假定这些类在公开标准 Media3 中开箱即用（本报告只核实到调用侧与 APK 静态类名/字符串）。同时 FongMi/TV 为 GPL-3.0，TVBoxOS/takagen99 Box 为 AGPL-3.0，**代码层面不要复制**，只参考交互、字段规范与算法思路；DanmakuFlameMaster 是 Apache-2.0，可用但它是 Android 视图组件，不适用于 macOS 原生/Flutter。
3. **在线来源合规**：B 站/腾讯/爱奇艺/优酷/芒果等页面接口并非面向第三方的官方授权 API，可能随平台策略失效或要求签名/登录；社区聚合地址不可控。MacBox 若仅提供“用户自配来源”的通用协议，需在 UI/文档明确数据来源由用户负责，并做好隐私（不记录用户搜索内容到外部）与安全（不执行来源返回的任意脚本、限制响应大小/超时、禁止 `http` 凭据泄露）。
4. **弹幕性能/内存**：大型 XML 可能数十 MB；需后台解析、容量上限、活跃窗口渲染、避免每帧全量遍历；SwiftUI `Canvas` 每帧绘制上百条文本需实测，必要时降级为 CoreText/MTKView 或减少默认 `maxOnScreen`（如 80–100）。
5. **ASS 降级预期**：若无 libass，字幕组常见的定位、字体、特效、卡拉 OK 无法还原；产品文案应明确“基础 ASS 文本”，否则用户用 ASS 样本验收会失望。
6. **跨集弹幕源记忆**：FongMi 的 `PlaySpec` 每次播放重建、手动源只在当前播放 spec 保留；MacBox 是否跨集记住用户手动选择的弹幕源需要产品决定；建议默认每集自动匹配，手动选择对当前集生效并可选记忆。

---

## 9. 参考来源清单（核实日期：2026-12-21）

| 来源 | 定位/版本 | 许可证（已核实） | 关键参考点 |
|---|---|---|---|
| MacBox 当前代码 | 本机 `/Users/xianyi/orca/projects/MacBox`（工作树未提交，`master`） | 项目内部 | `MacBox/App/PlayerModel.swift`、`MacBox/Views/PlayerView.swift`、`MacBox/App/AppModel.swift`、`Packages/MacBoxCore/Sources/MacBoxCore/CMSModels.swift`、`MockServer/media/*` |
| FongMi/TV | `https://github.com/FongMi/TV`，commit `0ca6ecea74d8030b679c84434242509e42729e6d`，2026-12-21，versionName 5.9.7 | GPL-3.0（`LICENSE.md`） | `api/DanmakuApi.java`、`playback/vod/VodPlaybackMedia.java`、`player/media/PlaySpec.java`、`ui/activity/PlaybackActivity.java`、`ui/dialog/Danmaku*.java`、`setting/DanmakuSetting.java`、`setting/SubtitleSetting.java`、`player/exo/ExoSubtitleController.java`、`player/mpv/MpvUtil.java`、`player/media/MediaItemFactory.java`、`player/media/LocalSubtitleScanner.java`、`utils/SubtitleOffsetUtil.java`、`utils/SubtitleFile.java`、`player/danmaku/*Fetcher.java` |
| TVBoxOS（q215613905） | `https://github.com/q215613905/TVBoxOS`，commit `89ec1b7504426b3ff5e9d0996c3bbf50c9d2eff0`，2026-11-11 | AGPL-3.0（`LICENSE`） | `bean/Danmu.java`、`api/DanmakuApi.java`、`util/DanmuHelper.java`、`player/danmu/DanmuLoadController.java`、`player/danmu/Parser.java`、`player/MyVideoView.java`、`ui/fragment/PlayFragment.java`、`ui/dialog/DanmuSettingDialog.java`、`ui/dialog/SearchDanmuDialog.java`、`subtitle/SubtitleLoader.java`、`subtitle/DefaultSubtitleEngine.java`、`subtitle/format/FormatSRT.java`、`subtitle/format/FormatASS.java`、`subtitle/widget/SimpleSubtitleView.java`、`util/SubtitleHelper.java`、`player/ExoPlayer.java`、`player/IjkMediaPlayer.java` |
| takagen99/Box | `https://github.com/takagen99/Box`，commit `258a5fef61578869ae905ca230bdde9e99fc19a8`，2026-02-27 | AGPL-3.0（`LICENSE`） | `ui/activity/PlayActivity.java`、`player/MyVideoView.java`、`player/danmu/Parser.java`、`ui/dialog/DanmuSettingDialog.java`、`subtitle/*`、`player/EXOmPlayer.java`、`player/IjkmPlayer.java` |
| DanmakuFlameMaster | `https://github.com/ctiao/DanmakuFlameMaster`（Maven `com.github.ctiao:DanmakuFlameMaster:0.9.25`） | Apache-2.0（上游 `LICENSE`） | TVBoxOS/takagen99/影视仓 APK 静态类名中均为该库；仅作行为/参数参考，不适用于 macOS 原生 |
| 已下载 APK 静态信息 | `~/Downloads/TV播放器_2026-12-20/`（影视仓 TV 6.2.14 64 位、OK影视电视版 5.1.6、FongMi-TV 5.9.7 arm64） | 闭源/第三方，仅静态查看 | `classes*.dex` 类名字符串核对；不执行、不提取/复制代码资源 |
| media_kit | `https://github.com/media-kit/media-kit`（main，2026-12-21 访问 `player.dart`/`real.dart`/`track.dart`） | MIT（根 `LICENSE`） | `setSubtitleTrack(SubtitleTrack.uri/data/no)`、`stream.tracks.subtitle`、`state.track.subtitle`、`NativePlayer.setProperty`；mpv 属性 `sub-delay`/`sub-scale`/`sub-pos`/`sub-ass-override` 等；libmpv/libass 许可按实际打包二进制核实 |
| AVFoundation / AVKit | Apple 平台框架（本地 macOS 27.3 SDK，未附源码） | 系统框架 | `AVPlayerItem`、`AVMediaSelectionGroup`（`.legible`）、`AVPlayerItemLegibleOutput`、`AVPlayerView`；能力边界需按 3.1/8 在真实样本上复测 |
| 开放平台线索（非本次源码核实） | 弹弹play 开放平台（`api.dandanplay.net`，AppId/AppSecret 签名）；OpenSubtitles REST API（API Key）；ASSRT API（token） | 各自服务条款 | 属于阶段 C 需用户凭据/授权的来源；具体接口路径、签名算法和审核要求在实现时以官方文档为准 |

