# 播放引擎选择与 libmpv/mpv 路线（第一阶段）

> 结论先行：第一阶段采用 **HTML5 `<video>` + hls.js + `PlaybackEngine` 抽象**跑通真实 CMS 的 HLS/MP4 播放；libmpv 路线已完成调研，并在本机尝试实际安装 mpv 验证外部进程能力（见下文），但**未接入应用**。夸克网盘的 H.264/AAC MKV 现由主进程 FFmpeg 无损转封装为 fMP4，再经 MSE 播放（见 2026-12-23 更新）；ASS/SSA 字幕仍未渲染。后续 libmpv 引擎将实现同一个 `PlaybackEngine` 接口。

## 1. PlaybackEngine 抽象

代码位置：`src/renderer/src/playback/PlaybackEngine.ts`。

接口设计目标：把“播放能力”从 App/选集/线路切换/配置中隔离，未来 `libmpv` 引擎（原生插件或受控外部进程）可以作为第二个 engine 注入，而不改业务层。

```ts
interface PlaybackEngine {
  readonly id: string
  readonly label: string
  capabilities(): PlaybackEngineCapabilities
  attach(host: HTMLElement): void          // 挂载渲染面（HTML5 为 <video>，libmpv 可为原生层/窗口）
  load(request: PlaybackLoadRequest): Promise<void> // 直链/清单地址 + 分类格式
  play(): Promise<void>
  pause(): void
  seek(seconds: number): void
  seekBy(deltaSeconds: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  setRate(rate: number): void
  retry(): Promise<void>
  snapshot(): PlaybackSnapshot               // 状态、时间、时长、缓冲、错误
  subscribe(listener): () => void            // 状态事件订阅
  destroy(): void
}
```

`PlaybackSnapshot.state`：`idle / loading / ready / playing / paused / buffering / ended / error`，错误信息会带上具体原因与当前引擎限制。`PlaybackEngineCapabilities` 明确声明可用格式与不可用原因；`PLANNED_MPV_CAPABILITIES` 目前 `available: false`，界面只展示“尚未接入”，不会把其他 MKV 编码或 ASS/SSA 字幕标记为已支持。

## 2. 第一阶段实现：Html5PlaybackEngine

`src/renderer/src/playback/Html5PlaybackEngine.ts`：

- **MP4/M4V/MOV**：直接 `<video src>`。
- **M3U8**：优先 `hls.js`（MSE，Chromium 内置），不支持时回退原生 HLS（Safari/WebKit 风格环境）。
- **HTTP-FLV**：`mpegts.js` 转封装到 MSE（2026-12-22 加入，见文末「后续更新」）。
- 已接入：播放/暂停、进度 seek、快退/快进 10s、上一集/下一集、音量/静音、倍速、重试、全屏、状态覆盖层、错误原因。
- HLS 致命错误映射：网络错误、解码错误（一次 `recoverMediaError` 尝试）、密钥错误；媒体错误码 4 明确提示“可能是 MKV/ASS 或 Chromium 不支持的编码/容器，后续需 libmpv 引擎支持”。
- **明确限制**：AVI / RMVB / TS / WebM 等容器在 `MediaURLResolver` 阶段即判定为不支持并禁用选集按钮；FLV 自 2026-12-22 起已支持（HTTP-FLV，见文末）；夸克网盘 H.264/AAC MKV 自 2026-12-23 起支持无损转封装，其他来源或编码的 MKV 仍不支持；ASS/SSA 等字幕渲染、iframe/HTML 播放页也不支持。

## 3. libmpv / mpv 路线调研

### 可选集成方式

| 路线 | 做法 | 优点 | 主要问题 / 维护成本 |
| --- | --- | --- | --- |
| A. 外部 mpv 进程 + JSON IPC（`node-mpv` / 自管 `--input-ipc-server`） | 应用启动/复用 mpv 二进制，命令与状态走 JSON IPC；视频可独立窗口，Windows 可尝试 `--wid` 嵌入 | 集成快、进程隔离、崩溃不拖垮 Electron；libass/hwdec 等能力随 mpv 获得 | 需要随应用分发/定位 mpv（GPL 许可与体积）；macOS 上无可靠 `--wid` 嵌入，通常只能独立窗口或整窗覆盖；窗口层级/全屏/焦点/键盘控制需额外协调；打包签名与跨平台二进制管理复杂 |
| B. libmpv 原生 Node addon（N-API / FFI，绑定 `libmpv`） | 用 `mpv_create` + `mpv_render_context`（OpenGL/Metal/软件）创建渲染上下文，Electron 内共享纹理或原生层；通过 `mpv_observe_property` 订阅属性 | 真正内嵌于 Electron 窗口，能统一 UI、字幕/音轨/播放列表与状态；Windows/Linux 用 `--wid` 或渲染 API，macOS 用 render API/OpenGL layer | 需为 macOS arm64/x64、Windows x64 维护预编译 `libmpv` 与 addon；Electron/Chromium 升级需重新验证；macOS 需处理 OpenGL/Metal 上下文与层合成、打包/签名/公证；工作量明显大于第一阶段 |
| C. mpv.js / 旧 Electron 插件 | 基于旧版 Electron 的 Chromium 插件 | 历史方案 | 长期无人维护，不适合当前 Electron 45；不采用 |

npm 现状补充：`node-mpv`（1.5.0）与 `mpv`（2.0.3）均为外部进程 JSON IPC 包装，不是原生嵌入渲染方案；`@mpv/core` 等名称在当前 registry 不存在。若选择外部进程路线，建议自管 IPC 协议或锁定维护中的较小依赖，而不是直接依赖无人维护的 Electron 插件。

### 本机实际验证记录

- 环境：macOS 27.3 arm64、Node 22.22.2、Electron 45.8.2。
- npm 元数据核实：`node-mpv@1.5.0`、`mpv@2.0.3` 均为外部 mpv 进程 JSON IPC 包装，不提供 Electron 内嵌渲染；`@fuwafuwa/mpv` 不在当前 registry。
- 通过 Homebrew 两次尝试安装 `mpv 0.42.0_1`（需 27 个依赖）以验证外部进程对真实 HLS 的解码：
  - 第 1 次：`jpeg-turbo` bottle manifest 下载重命名失败（`...incomplete` 文件不存在）。
  - 第 2 次：`glib` / `libplacebo` bottle 同样在 Homebrew 缓存重命名阶段失败（`BREW_EXIT=1`）。
  - 本环境 Homebrew 下载缓存当前不可用，**mpv 未能安装，外部进程解码未实际跑通**；没有把未验证的 mpv 能力写进应用或文档结论。
- 已实际验证的是 Electron 内 HTML5 + hls.js 路线：在 `out/` 构建与打包后的 `MacBox.app` 中均成功播放真实 CMS 返回的 HLS 流（`readyState=4`、`1280×538`、播放进度推进并 seek 成功），证据见 `artifacts/`。
- **结论**：即使外部 mpv 能解码真实 HLS，要在 Electron 应用内获得可接受的嵌入体验，第一阶段仍需投入原生 addon/渲染上下文与跨平台二进制打包；因此第一阶段不阻塞在 libmpv 上，先用 HTML5 + hls.js 完成真实 CMS 核心播放，并保留稳定 `PlaybackEngine` 接口。

### 后续 libmpv 接口落地建议

1. 在 main 进程实现 `MpvPlaybackService`，检测/定位随包或用户配置的 `mpv` / `libmpv`，只通过白名单 IPC 暴露 `load/play/pause/seek/setProperty/observe`。
2. Windows 优先评估 `--wid` 嵌入 + 独立 mpv 进程（改动小）；macOS 评估 N-API addon + `mpv_render_context`（Metal/OpenGL），或先提供受控独立窗口作为过渡并明确标注“外部窗口模式”。
3. 新增 `MpvPlaybackEngine implements PlaybackEngine`，扩展 `PlaybackSnapshot`（音轨、字幕轨、缓冲、硬件解码信息）与 `PlaybackLoadRequest`（外挂字幕、headers）；在 UI 中按 engine capability 解锁其他 MKV 编码、ASS/SSA 字幕等格式。
4. 分发前核对 libmpv/mpv 的 GPL/LGPL 许可与第三方声明，并为 macOS/Windows 增加对应的 CI 打包验证。

### 验证记录补充（2026-12-21）

- HTML5 + hls.js 真实播放验证通过（out 构建与打包应用）。
- Homebrew `mpv` 安装两次均因本环境下载缓存重命名错误失败；外部 mpv 未安装、未运行。libmpv 原生嵌入路线暂缓到后续阶段。

## 后续更新（2026-12-22）

- `Html5PlaybackEngine` 新增 HTTP-FLV：`mpegts.js 1.8.2`（Apache-2.0）把 FLV 转封装后送入 MSE；`src/core/media.ts` 把 `.flv` 分类为可播放格式，能力声明为 `formats: ['mp4', 'm3u8', 'flv']`。
- 新增直播流模式（`PlaybackLoadRequest.isLive`）：直播时 seek、快进快退、倍速为 no-op；播放器隐藏进度条并提供换线与刷新；临时播放地址只在 renderer 内存中保存。
- 未变：AVI/RMVB/TS/WebM、ASS/SSA 字幕、iframe/HTML 播放页仍不支持；夸克网盘以外的 MKV 仍不支持；libmpv 未接入。
- 依据提交 `c16552f`；实测证据与已知限制见 [`README.md` 的「虎牙直播」](../README.md) 和 [`docs/research/huya-live-cdn-and-football-sources.md`](../../docs/research/huya-live-cdn-and-football-sources.md)。

## 后续更新（2026-12-23）：夸克 MKV 无损转封装

- `MediaRemuxService` 仅对夸克网盘的 Matroska/MKV 启用：主进程通过 FFprobe 识别时长和流，FFmpeg 以 `-c copy` 输出 fMP4；不重编码、不改变原始画质或音质。
- 支持首路 H.264 视频，以及首路兼容的 AAC/MP3 音频。HEVC、AV1、AC-3、DTS 等不能仅靠无损转封装在 Chromium 播放的组合会明确报错，不会静默转码或丢弃全部音频。
- renderer 的 `RemuxedMp4Transport` 把 fMP4 追加到 MSE。seek 从目标时间重新启动 stream-copy，并通过 `SourceBuffer.timestampOffset` 恢复完整时间轴；不会为了拖动进度先下载完整原文件。
- 凭据只在主进程使用，FFmpeg 仅接触不含媒体凭据的随机本地票据 URL；跨域重定向移除 Cookie、Authorization、Origin、Referer 等敏感头。切换选集、销毁 renderer 或清理临时文件时撤销票据并终止相关进程。
- 当前只映射首路视频和首路兼容音频；ASS/SSA/内嵌字幕不会显示，也没有多音轨选择。界面明确展示这些限制。
- 随包分发锁定版本的 FFmpeg/FFprobe 二进制，不提供播放时下载；打包拆包路径与 GPL/第三方声明见 `build/ffmpeg-notices.md`。
- `npm run verify:mkv-remux` 使用真实 Electron/Chromium、真实 FFprobe/FFmpeg 和本地生成的 90 秒 H.264 High + AAC + ASS MKV，检查实际解码帧、播放进度、有界预读、45 秒 seek、90 秒时长保持及票据/进程/网络回收。该测试不是原始 JOJO 文件播放证明；原始媒体上游 HTTP 412 属于独立访问阻塞，不能用预览片代替原画成功证据。
