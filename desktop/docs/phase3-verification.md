# Item 76 第三阶段验证证据与剩余事项

日期：2026-12-21（本地 macOS 27.3 arm64，Node 22.22.2）

第三阶段目标：在 Electron + React + TypeScript 桌面版上，从 SwiftUI 参考版补齐日常使用 parity：远程/本地配置添加、保存、自动加载与失败恢复；多仓分组/折叠/筛选/隐藏恢复/排序及持久化；默认站点选择与 0 兼容警告；核心播放控制；浅色/深色/跟随系统与主题色并跨重启保存。保持 HTML5 + hls.js 边界，不接入 libmpv；不重试或绕过 Wogg Cloudflare / Quark hosts 限制；不做大规模视觉重构。

## 1. 实现范围

- **场景库纯逻辑解耦**：新增 `src/core/sourceLibrary.ts`（无 Electron/React/文件系统依赖），包含 `SourceLibraryPreferences`、容忍损坏/缺失字段的 decoder、名称/key/API/域名匹配、仓库及祖先隐藏链、手动/名称/可用状态排序、可见项相邻上移下移、过滤计数、`available→all` 零兼容回退、多仓分组与 `SiteSelectionResolver`（恢复上次可用、回退首个兼容、隐藏后顺延、无兼容不自动选择）。共享 Core 继续不依赖 UI。
- **配置持久化与失败恢复**：
  - `StoredConfig` 扩展为 `preset/remote/local` 来源 + `config/repository` 角色、`enabled`、`parentId`、本地文件名/内部源路径；`PersistedState` 增加 `preferences`（兼容 Phase 2 `version:1` 状态文件，加载时规范化并回写）。
  - 远程单配置与 FongMi 多仓均递归加载并保存为根多仓 + 子配置（失败子仓库保存错误节点，不丢弃其他仓库）；刷新失败保留缓存站点/子仓库缓存并记录 `lastError`，恢复后刷新清除错误；多仓中永久 404 子仓库持续显示错误。
  - 本地 JSON 导入仅在 main 通过原生文件选择对话框读取（最大 8 MB，读取失败不改状态），可解析本地多仓相对 `file://` 子仓库（由 main 注入有界本地读取器，Core 保持文件系统无关）；本地源文件被删除后刷新保留缓存并报明确错误；重启离线自动加载已保存内容。
  - 状态文件损坏时先备份为 `state.json.corrupt-<timestamp>`，恢复默认状态并返回明确警告，不阻塞启动。
- **配置管理**：新增导入本地 JSON、逐配置刷新、启用/停用、两段确认删除（删除多仓根同时清理子树与相关偏好）；多仓卡片展示聚合站点/可用/失败统计及子仓库层级、来源、错误/提示；`configs` 计数 0 兼容时给出警告。
- **侧栏 parity**：多仓分组（显示子仓所属多仓）、分组折叠、名称/key/域名筛选、可用/全部/不支持/已隐藏过滤与计数、零兼容回退提示、手动/名称/可用排序、手动上下移动、隐藏/恢复站点与仓库、侧栏折叠 rail、外观入口；空状态与过滤空状态提示。排序、隐藏、折叠、过滤和外观偏好持久化。
- **默认选择与 0 兼容**：启动/配置变更后恢复上次支持且可见的站点，否则按显示顺序选择首个兼容站点；隐藏或删除当前站点后顺延到下一个兼容站点；当前没有任何兼容站点时显示明确 0 兼容警告且不自动选择不支持站点，同时“可用”过滤回退显示全部并提示原因。
- **外观与主题色**：按 SwiftUI `Theme.swift` 色板实现 `system/light/dark` 与 `blue/violet/teal/amber` 四套主题色（含浅/深变体），通过 `data-theme`/`data-accent` 语义变量应用到现有布局；main 同步 `nativeTheme.themeSource`；偏好写入状态文件并跨重启恢复；系统模式监听 `prefers-color-scheme`。
- **播放控制**：补齐倍速（0.5/0.75/1/1.25/1.5/2）、快退/快进 10 秒、上一集/下一集、音量减/静音/滑块/音量加、全屏进入/退出状态、快捷键提示与按钮 `title`；键盘支持空格、←/→、↑/↓、`[`/`]`、`F`、`Esc`（全屏时退出全屏，否则返回详情），忽略修饰键与输入控件；修复焦点停留在倍速 `<select>` 时 `Esc` 无法退出全屏的问题；仅放行 `fullscreen` 权限，其他 web 权限继续拒绝；全屏容器布局适配舞台与控制栏。
- **日志脱敏**：main IPC 失败日志使用共享 `redactSensitiveText` + `truncateMessage`；不记录 Cookie/token/签名 URL；状态文件不保存任何 Cookie。

## 2. 单元测试

- 命令：`cd desktop && npm test`
- 结果：**6 个测试文件通过，67 个测试通过；另 1 个需显式开启的真实网络测试默认跳过**。
- 新增覆盖：`tests/sourceLibrary.test.ts`（偏好容错与 patch、名称/key/API/域名匹配、祖先仓库隐藏、三种排序与手动顺序回退、可见项相邻移动、过滤计数与零兼容回退、多仓分组/折叠/隐藏/错误行、选择恢复/回退/顺延/0 兼容不自动选择）；`tests/multiRepo.test.ts` 新增本地 `file://` 多仓通过注入读取器加载、相对子仓与缺失子仓失败隔离。
- `npm run typecheck`：node/web 两套 TypeScript 检查通过。

## 3. 配置持久化与失败恢复 smoke

脚本：`scripts/verify-phase3.mjs`（真实 Electron 进程 + 隔离 `MACBOX_STATE_DIR` + 本地 HTTP fixture；一次性冒烟，不是 UI 全量套件）。证据：`desktop/artifacts/phase3-config-smoke.json`（本地生成，已 gitignore）。

覆盖并全部通过：

1. 空状态启动 → 配置管理中通过界面添加远程单配置、远程多仓（2 个成功子仓 + 1 个 404 失败子仓）、通过原生对话框导入本地 JSON（测试在 Electron main 进程内临时替换 `dialog.showOpenDialog`，产品代码无测试后门）；验证本地绝对路径未暴露给 renderer。
2. 默认选择首个兼容站点；隐藏当前站点后自动顺延到下一兼容站点；隐藏过滤中恢复站点；全部过滤下隐藏本地不支持站点；手动下移子站 A 后 DOM 与持久化顺序均为 B/A 且不改变当前选择；折叠子仓、隐藏/恢复/再次隐藏多仓子仓；切换浅色 + 紫罗兰主题。
3. 关闭并重启同一状态目录：6 个配置、预置偏好（手动顺序、隐藏站点/仓库、折叠分组、`all` 过滤、浅色 + 紫罗兰）与上次选中站点全部自动恢复；本地配置离线仍显示缓存站点；不存在 Cookie。
4. 模拟故障：单配置 500、多仓子仓 503、本地源文件删除。点击“刷新全部配置”后全部记录错误，但单配置/本地/多仓子仓的缓存站点数量（2/2/2）保持不变。
5. 恢复源并重建本地文件后再次刷新：错误清除，永久 404 子仓仍保留明确错误；隐藏仓库可从“已隐藏”视图恢复。
6. 损坏状态恢复：写入非法 JSON 启动后显示“状态文件损坏…保留备份”，生成 `state.json.corrupt-*` 并重写合法状态；随后添加仅含不支持站点的配置，验证不自动选择站点、显示 0 兼容警告与过滤回退提示、有效过滤高亮“全部”并显示不支持站点。

## 4. 真实 CMS 主流程与播放控制

脚本：`scripts/verify-real-playback.mjs`（一次真实 360采集 CMS 主流程）。证据：`desktop/artifacts/real-playback-evidence.json` 与截图 `desktop/artifacts/phase1-real-playback.png`。

- 4 个预置站点自动加载；选择 360采集，搜索“流浪地球”，打开《流浪地球2》，点击唯一 M3U8 选集；HTML5 + hls.js 真实播放并推进（`readyState=4`、1280×538、`currentTime > 1`），快进 seek 后继续解码。
- 实测播放控制结果：倍速切到 1.5x 生效并恢复 1x；音量 1 → 0.9 → 1；静音切换后恢复非静音；快进按钮 `4.66s → 14.68s`、快退按钮回到 `4.68s`；暂停按钮使 `video.paused=true`，再次点击恢复播放；单集详情下上一集/下一集按钮存在且按预期禁用；全屏进入后 `document.fullscreenElement` 为 `.player-stage-wrap` 且按钮文字变为“退出全屏”，按 `Esc` 退出并恢复“全屏”；快捷键提示文本显示正常。播放器日志无页面错误，不记录签名播放地址。
- 说明：本次真实主流程标题为单集，因此上一集/下一集的跨集切换逻辑已实现并通过单集禁用状态检查，但未在本轮做多集真实源切换。

## 5. macOS 构建、打包与启动冒烟

- `npm run build`：typecheck + electron-vite 构建成功。
- `npm run package:mac`：electron-builder 26.18.0 生成 `desktop/release/mac-arm64/MacBox.app`，版本 `0.3.0-phase3`，未签名（`identity: null`）；未覆盖 `/Applications/MacBox.app`。
- 打包应用最小启动冒烟（隔离 `MACBOX_STATE_DIR`）：自动载入 4 个预置站点（淘片采集、虎牙采集、360采集、玩偶哥哥）；`window.macbox` 暴露新增的 `importLocalConfig`/`refreshConfig`/`setConfigEnabled`/`updatePreferences`，无 Node/Electron 泄漏；主题默认跟随系统（本机浅色）+ 蓝色；无页面运行时错误。证据：`desktop/artifacts/phase3-boot-smoke.json`。
- 未修改 SwiftUI 源码、`/Applications/MacBox.app`、`scripts/sdlc/`、`docs/development/sdlc-harness.md`、`.github/workflows/sdlc-harness.yml`；未 commit/push/PR。

## 6. 剩余事项 / 限制（不代表 Item 76 全部完成）

1. **协议环境限制保持现状**：Wogg Cloudflare 403 与夸克本机 `/etc/hosts` 限制未重试、未修改 hosts、未绕过；Phase 2 结论继续有效，需在允许环境复测。
2. **播放引擎边界**：仍为 HTML5 + hls.js，仅支持 Chromium 可解码 MP4/M3U8；MKV/ASS/FLV/AVI 与 iframe/HTML 播放页明确不支持；libmpv 原生嵌入入口已预留但未接入，本阶段未让 libmpv/Homebrew 阻塞。
3. **跨集真实切换**：上一集/下一集按钮与导航逻辑已实现，本轮真实主流程为单集，仅验证了单集禁用状态。
4. **Windows**：独立 CI `.github/workflows/desktop-build.yml` 保留未推送触发，本机未执行 Windows 真实构建/运行；需后续在 Windows 环境验证主题、文件对话框和本地多仓路径处理。
5. **云盘与边缘交互**：仍无云盘登录、转存、写入、删除；未新增云盘登录 sheet、完整源兼容矩阵页面或大规模视觉重构；公开预览仍受官方时长/清晰度限制。
