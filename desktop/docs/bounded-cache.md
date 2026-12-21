# MacBox Desktop 有界本地缓存（Item 85）

范围：仅由 Electron main 进程读写，renderer 通过既有窄 IPC + `cmsPoster` / `cacheStats` / `clearCache` 使用。缓存目录与 `MACBOX_STATE_DIR` 隔离：

```
<stateDir>/cache/cms-v1/
  schema.json                     # {"schemaVersion":1}
  entries/<sourceHash>/<keyHash>.json
```

`sourceHash`、`keyHash` 都是 SHA-256；磁盘上不保存明文 API 地址、搜索关键词或海报 URL。旧版本目录 `cms-v<旧版本>` 会在启动时清理。

## 缓存内容

只缓存公共 Apple CMS（type=1）的只读元数据与海报：

- 分类列表 `categories`
- 浏览列表 `videos`（按分类 + 页码）
- 搜索结果 `search`（按关键词 + 页码）
- 详情元数据 `detail`（按影片 ID）
- 由同一来源 CMS 响应中出现过的 `posterURL` 对应的海报图片（`image/jpeg`、`image/png`、`image/webp`、`image/gif`、`image/avif`）

明确不缓存：

- 完整影视文件、MP4/M3U8 媒体流、HLS 分片
- `cmsResolvePlayback` 返回的临时/签名播放地址（该 IPC 始终直连解析，不读写缓存）
- 玩偶哥哥 / Wogg 搜索、详情与云盘解析结果
- 云盘 token、cookie、认证响应或任何带凭据的请求/响应
- 状态文件、配置内容（仍由 `desktop-state.json` 独立管理）

关于详情：公共 CMS 详情响应中的 `playSources[].episodes[].rawURL` 属于公共 API 返回的选集引用，随详情元数据一起缓存；只要其中一个地址是 `wogg://` 等非 HTTP(S) scheme、含 URL 用户信息，或查询参数带 `token`/`sign`/`cookie`/`passcode` 等敏感键，整条详情不会写入缓存。海报 IPC 只允许请求当前来源 CMS 元数据中出现过的 HTTP(S) URL，主进程不会替 renderer 抓取任意地址。

## 硬限制

| 项目 | 数值 | 说明 |
|---|---|---|
| Schema 版本 | `1` | 目录名 `cms-v1` + 每条记录 `schemaVersion: 1`；不匹配视为损坏并删除/重置 |
| 总字节上限 | **64 MiB** | 所有 entry 文件实际字节总和（含 JSON 字段与海报 base64 开销）；manifest 另计极小常量 |
| 单条上限 | **2 MiB** | 超过则不写入（按序列化后的文件字节计算） |
| 条目数上限 | **500** | 防止大量极小条目占满 inode/内存索引 |
| 元数据 TTL | **10 分钟** | 从写入时间起算 |
| 海报 TTL | **24 小时** | 从写入时间起算 |
| 单张海报上限 | **1 MiB** | 原始图片字节；只接受受支持栅格 `image/*`，拒绝 SVG |
| 海报 allowlist | **2048 条** | 内存中仅保存当前来源元数据出现过的海报 URL，LRU 淘汰 |

## 一致性、清理与淘汰

- **过期即失效**：读取时检查 `now >= expiresAt`，过期条目直接删除并按 miss 处理，绝不把过期内容当新鲜数据返回。
- **按来源隔离**：不同规范化 CMS 来源使用不同目录；读取时同时校验 `sourceHash` 与 `keyHash`，跨来源复制/伪造的条目会被当作损坏删除。海报 allowlist 也按来源隔离。
- **LRU 淘汰**：命中时更新 entry 文件 mtime 与内存索引 `lastAccessAt`；写入前及启动时按最久未访问优先淘汰，直到同时满足总字节、条目数和单条限制。
- **启动清理**：main 启动时校验/重建 schema manifest、清理临时文件与旧 schema 目录、删除损坏/过期条目并执行容量淘汰。根目录被文件占用或 manifest 损坏时会备份/重置后继续启动。
- **读写时清理**：每次写入前清理全部过期条目并执行容量淘汰；每次读取命中前检查过期与结构有效性；损坏 JSON、错误 schema、错误来源/键、非法 payload、损坏 base64 都会删除该条目并作为 miss 继续（不会阻塞主流程）。
- **原子写入**：先写临时文件再 rename；失败或崩溃留下的临时文件会在下次启动清理。
- **内存有界**：内存只保留受 500 条/64 MiB 上限约束的索引元数据，不保留响应或图片正文；allowlist 最多 2048 条。
- **失败降级**：缓存初始化、读、写、清理失败都只记录警告并退回直连请求/响应，不影响浏览与播放。

## 清理入口

- IPC：`window.macbox.clearCache()` 清空全部缓存并返回最新统计；`window.macbox.cacheStats()` 返回当前条目数、字节数、上限及命中/过期/淘汰/损坏计数。
- 尚未在配置弹窗/侧栏增加可见按钮，避免与 Item 84 的侧栏/配置界面工作区产生大面积 UI 冲突；后续 UI 可直接调用上述 IPC。
- 也可在应用关闭时删除 `<stateDir>/cache/cms-v1`（只影响缓存，不影响配置/状态）。

## 验证

- 单测：`desktop/tests/cache.test.ts` 覆盖 TTL 与过期删除、总字节/单条/条目数上限、LRU 淘汰、来源隔离与跨来源伪造、损坏 JSON/schema/声明文件/根目录/海报恢复、清理与内存 allowlist 上限、敏感播放地址拒绝。
- 真实公共 CMS 冒烟：`desktop/scripts/verify-cache-smoke.mjs` 使用隔离 `MACBOX_STATE_DIR` 和真实预置 CMS 源，验证一次网络 miss + 一次本地 hit，并确认缓存开头无媒体/HLS/播放 URL 写入；脚本只跑一次核心浏览请求，不遍历全量源，不触碰 `/Applications`。
