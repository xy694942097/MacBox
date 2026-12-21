# MacBox Desktop 本地持久化协议

## 目标

替换或重新安装 `/Applications/MacBox.app` 不得重置用户资料。应用包只保存程序，用户资料保存在系统 Application Support 目录，不写进 `.app`。

## 位置与所有权

- macOS：`~/Library/Application Support/MacBox/desktop-state.json`
- 其他平台：Electron `app.getPath('userData')/desktop-state.json`
- 自动化测试：`<MACBOX_STATE_DIR>/desktop-state.json`
- 此文件由 Electron 桌面版独占。旧 Swift 版使用的 `state.json` 不是同一协议，不能互相读写。

## Schema

当前 `version: 1`，顶层字段如下：

| 字段 | 内容 |
|---|---|
| `version` | 协议版本，目前固定为 `1` |
| `configs` | 仓配置：远程 URL/本地来源、原始配置内容、解析后的源、启用状态、多仓父子关系、刷新状态与错误 |
| `selectedSiteId` | 当前选中的源 |
| `preferences` | 仓别名、搜索范围内选中的源、隐藏/折叠、源顺序、筛选、侧栏、外观与主题色 |
| `playbackPreferences` | 倍速、音量、静音、提前缓冲 |
| `searchHistory` | 搜索历史 |
| `playbackHistory` | 播放记录、续播位置与完成状态 |

仓的原始配置和源定义都在 `configs` 内，因此离线重启也能恢复。别名只使用 `preferences.configAliases`，按整条配置（仓）的稳定 ID 保存，不按单个站点保存。

## 写入规则

1. 每次仓/源配置、别名、偏好、搜索历史或播放进度变更后，由主进程立即持久化，不依赖退出时保存。
2. 写入采用“同目录临时文件 + 原子 rename”；写操作串行化，旧写入不能覆盖新状态。
3. Renderer 不直接访问文件系统，只能通过受限 IPC 修改状态。
4. 协议新增字段先保持向后兼容；发生不兼容变更时必须提升 `version` 并提供迁移，不能悄悄丢弃旧字段。
5. 当前文件无法解析或版本不支持时，先保留 `desktop-state.json.corrupt-<timestamp>` 备份，再恢复默认状态；不能因为存在旧 `state.json` 就回退并覆盖较新的桌面状态。

## 首次迁移

1. 优先读取 `desktop-state.json`。
2. 文件不存在时，尝试读取旧 Electron `state.json`；符合 `version: 1 + configs[]` 的全部字段迁移到内存，然后写入 `desktop-state.json`。
3. 旧 `state.json` 始终只读保留，不删除、不改写。若它是 Swift schema 或其他不可识别内容，保留原文件并创建独立桌面状态，同时显示警告。
4. 迁移后所有新写入只进入 `desktop-state.json`，旧版本程序若继续运行，可能与新版各存各的状态；因此升级后不要交替运行新旧版本。

## 不放在此文件中的数据

- 云盘登录凭据：继续由 `credentials/` 下经 Electron `safeStorage` 加密的独立文件保存，绝不写入明文 JSON；系统安全存储可用时，重装应用不影响这些文件。
- CMS/海报缓存：`cache/` 是可重建数据，不属于配置协议。
- 临时播放签名地址、Cookie、token：不进入状态文件。

普通替换 App 不会删除上述目录；使用卸载器、清理工具或手动删除 Application Support 则会删除本地资料，不属于应用重装可以保证恢复的范围。
