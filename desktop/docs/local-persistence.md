# MacBox Desktop 本地持久化协议

## 目标

替换或重新安装 `/Applications/MacBox.app` 不得重置用户资料。应用包只保存程序，用户资料默认保存在用户主目录的 `~/.macbox`，不写进 `.app`。

## 位置与所有权

- 所有平台默认：`~/.macbox/desktop-state.json`
- 自动化测试：`<MACBOX_STATE_DIR>/desktop-state.json`
- 旧版 macOS 位置：`~/Library/Application Support/MacBox/desktop-state.json`，仅作为首次迁移来源
- 此文件由 Electron 桌面版独占，不与其他状态格式互相读写。
- Electron 的 Chromium 运行数据与缓存也使用同一数据根目录；设置 `MACBOX_STATE_DIR` 时会一并隔离，避免自动化测试读写真实用户目录。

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

## 配置解析与管理职责

- `core/multiRepo.ts` 的 `ConfigDocumentParser` 是配置文档统一解析入口：先按响应/文件字节解码，再根据内容区分单配置和多仓目录，不根据 URL 后缀或 MIME 判断仓库类型。旧 `MultiRepoConfigParser`、`parseMultiRepoString` 等名称保留为兼容别名。
- `MultiRepoLoader` 负责远程/本地传输、相对地址、最终重定向地址、递归深度、循环/重复检测和子仓失败隔离；`RemoteConfigService` 只是同一加载器的兼容门面。
- `main/configCatalog.ts` 负责 `StoredConfig` 记录、配置 ID、父子树安装和刷新时的缓存替换。它是纯领域模块，不直接访问网络或磁盘。
- `main/sourceIdentity.ts` 负责源 ID 及旧 ID 迁移。源 ID 由配置 ID、JSON 编码后的 `key` 和 `api` 组成，不含列表位置或显示名称；相同 `key + api` 的重复条目按出现次序添加后缀。
- `main/store.ts` 负责把远程添加、本地导入、预置仓和刷新编排到同一目录模块，并串行、原子地写入下述状态文件；播放、搜索和偏好仍由 `StateStore` 统一管理。

状态协议继续保持 `version: 1`。启动时会把旧的“配置 ID + 数组下标 + key/api/name”源 ID 迁移到新 ID，同时更新当前选择、隐藏源、搜索范围、源排序、Spider 授权和播放记录；播放记录会按新 `siteId` 重新计算主键。无法匹配的旧 ID 原样保留，不会猜测对应关系。

逐源能力由 `core/sourceCapabilities.ts` 根据已解析的 site 和本地适配器实时推导，分类、浏览、搜索、详情和播放的本地支持情况放在 `capabilities.operations`；原始声明继续保留在 `SiteView` 原有的 `searchable`、`quickSearch`、`filterable` 字段中，不重复复制。Spider 操作为 `runtime-dependent`，只有逐源授权后才可由产品入口使用。

`StateStore` 只在生成 `SiteView` 时附加这份派生能力，主进程搜索范围和 Renderer 浏览入口读取同一模型。能力不写入 `configs[].sites[]` 或其他持久化字段，避免原始声明更新后派生数据过期，也无需迁移旧状态。

## 写入规则

1. 每次仓/源配置、别名、偏好、搜索历史或播放进度变更后，由主进程立即持久化，不依赖退出时保存。
2. 写入采用“同目录临时文件 + 原子 rename”；写操作串行化，旧写入不能覆盖新状态。
3. Renderer 不直接访问文件系统，只能通过受限 IPC 修改状态。
4. 协议新增字段先保持向后兼容；发生不兼容变更时必须提升 `version` 并提供迁移，不能悄悄丢弃旧字段。
5. 当前文件无法解析或版本不支持时，先保留 `desktop-state.json.corrupt-<timestamp>` 备份，再恢复默认状态；不能因为存在旧 `state.json` 就回退并覆盖较新的桌面状态。

## 首次迁移与目录迁移

1. 优先读取 `~/.macbox/desktop-state.json`。
2. 新文件不存在时，读取旧目录 `app.getPath('appData')/MacBox/desktop-state.json`（macOS 通常为 `~/Library/Application Support/MacBox/desktop-state.json`）。
3. 上述文件都不存在时，依次尝试新、旧目录中的旧 Electron `state.json`；符合 `version: 1 + configs[]` 的全部字段迁移到内存，然后写入 `~/.macbox/desktop-state.json`。
4. 一旦选中的状态文件存在但无法解析或版本不支持，保留损坏备份并恢复默认状态，不回退到更旧的数据。
5. 所有迁移来源始终只读保留，不删除、不改写。若旧 `state.json` 是不可识别的内容，保留原文件并创建独立桌面状态，同时显示警告。
6. 旧目录 `credentials/` 中的加密凭据会复制到 `~/.macbox/credentials/`；只补不存在的文件，不覆盖新目录已有登录，不跟随符号链接，也不删除旧凭据。
7. `cache/` 不迁移，在新目录按需重建。迁移后所有新写入只进入 `~/.macbox`；不要交替运行仍使用旧目录的新旧版本。

## 不放在此文件中的数据

- 云盘登录凭据：由同一数据目录下 `credentials/` 内经 Electron `safeStorage` 加密的独立文件保存，绝不写入明文 JSON；系统安全存储可用时，重装应用不影响这些文件。
- CMS/海报缓存：同一数据目录下 `cache/` 是可重建数据，不属于配置协议，目录迁移时无需复制。
- 临时播放签名地址、Cookie、token：不进入状态文件。

普通替换 App 不会删除上述目录；使用卸载器、清理工具或手动删除 `~/.macbox` 则会删除本地资料，不属于应用重装可以保证恢复的范围。备份用户资料时应保存整个 `~/.macbox`；仅凭加密凭据文件无法绕过系统安全存储或账号本身的鉴权。
