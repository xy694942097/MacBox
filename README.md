# MacBox

MacBox 是一个基于 Electron + React + TypeScript 的跨平台桌面影视播放器，位于 [`desktop/`](desktop/README.md)。它可以消费 TVBox `sites` 配置，通过 HTTP 苹果 CMS JSON 接口浏览、搜索、查看详情与选集并实际播放 MP4/M3U8/HTTP-FLV；支持 Wogg 公开页面、夸克/阿里云盘/UC 公开分享、逐源授权的 JavaScript、Android/Java 与 Python Spider 隔离运行时（Python 生产运行当前仅 macOS）、虎牙直播，以及官方消费者扫码登录与受限的单文件临时原画播放。无法执行的 XML 等站点会明确标注“不支持”和原因，不会伪装加载或播放。

## 功能

- **真实源自动加载**：首次启动自动加载内置 `defaultSources.json`，包含三个 CMS、Wogg、原生虎牙直播，以及 JS、Android、Python Spider 代表源，无需手工导入；Spider 默认停用。也支持添加远程 TVBox/多仓配置、本地 JSON/多仓导入、启用停用、刷新与失败恢复。已有状态保留用户已保存的内置仓，不会被自动重写。
- **配置管理**：支持添加/删除/启用停用/刷新配置；状态默认持久化到 `~/.macbox/desktop-state.json`（可用 `MACBOX_STATE_DIR` 覆盖）。启动优先恢复已保存配置、站点选择与偏好，刷新失败不会清空缓存配置。
- **TVBox 配置兼容解析**：解析 `sites` / `parses`，保守分类站点兼容性；兼容 FongMi 风格的图片 + 8 位字符 `**` + base64 JSONC 配置包裹、JSONC 注释和 UTF-8 BOM / UTF-16。
- **浏览 / 搜索 / 详情**：真实 CMS 分类、分页列表、异步海报、防抖搜索、详情解析多线路多选集；iframe/HTML 线路明确标记为不支持。
- **播放**：HTML5 `<video>` + hls.js 播放 MP4/M3U8，mpegts.js 播放 HTTP-FLV；支持倍速、快退/快进 10 秒、上一集/下一集、音量/静音、全屏与快捷键；展示加载/缓冲/错误/不支持原因，可重试或切换线路。
- **多仓与站点库**：多仓分组、筛选/排序、隐藏/恢复、默认选择与 0 兼容警告；偏好跨重启持久化。
- **云盘与登录**：夸克/阿里云盘官方消费者扫码登录，凭证由主进程经 Electron `safeStorage` 加密保存；公开分享解析保持只读，登录后仅为当前选集建立受会话约束的单文件临时副本并可精确清理；不含任意写入、批量删除或清空回收站。
- **扩展能力**：逐源授权的 QuickJS/WASM JS Spider 沙箱、虎牙直播适配器、Bilibili 公开弹幕、有界本地缓存、浅色/深色/跟随系统与四套主题色。

## 项目结构

```
desktop/                Electron + React + TypeScript 桌面应用
  src/core/             纯 TypeScript 共享核心（TVBox、CMS、多仓、云盘协议等）
  src/main/             主进程：IPC、安全存储、持久化、JS Spider 沙箱、临时副本清理
  src/preload/          受限 contextBridge API
  src/renderer/         React 界面与播放引擎
  tests/                Vitest 单元测试与可选真实网络探测
  scripts/              Electron 构建后验证脚本
  docs/                 本地持久化、播放引擎、缓存与阶段验证记录
scripts/sdlc/           SDLC Harness 与自测
MockServer/             仅协议/失败测试用的本地 mock
docs/                   架构与调研文档
```

## 开发与验证

环境：Node.js 22+、npm。

```bash
cd desktop
npm ci
npm run typecheck
npm test
npm run build
```

可选验证与打包脚本见 [`desktop/README.md`](desktop/README.md)，包括 `verify:real`、`verify:phase3`、`verify:cloud-login`、`package:mac`、`package:win`、`dist:mac`、`dist:win` 等。SDLC Harness 用法见 [`docs/development/sdlc-harness.md`](docs/development/sdlc-harness.md)。

## 环境变量

- `MACBOX_STATE_DIR`：覆盖状态目录（验证脚本使用临时目录，避免污染本机数据）。
- `MACBOX_DISABLE_AUTO_DEFAULTS=1`：跳过首次启动的预置仓写入。
- `MACBOX_EXECUTABLE`：验证脚本用于指定已打包的 MacBox 可执行文件。
- 其余真实网络/登录验收开关见 `desktop/README.md` 与相关脚本说明。

## 安全边界

- JavaScript、Android/Java、Python Spider 只有在用户逐源明确启用后，才会在各自的受限运行时中下载或执行远程规则；不绕过登录、付费、DRM、地域或访问控制。XML 等尚未实现的类型会明确标注原因。
- 云盘仅使用官方接口，不绕过登录、试看、付费、访问限制、Cloudflare 或网络限制。
- 凭证只由主进程通过 `safeStorage` 加密保存；renderer、日志与验证输出不包含 Cookie、token 或签名地址。
- 不内置影视内容或云盘凭据；默认配置只保存公开站点接口、脚本、规则和 JAR 地址，远程 Spider 不会因进入内置仓而自动执行。

## 许可与第三方说明

- 许可证：GPL-3.0（`LICENSE`）。
- 第三方参考/适配说明：`THIRD_PARTY_NOTICES.md`。
