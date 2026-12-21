# 内置弹幕

MacBox 默认使用 **Bilibili 公开弹幕**，不需要用户查找或填写弹幕源，也不使用账号、Cookie、密钥、验证码或私有签名。

## 匹配链路

1. 清理影片名中的清晰度、封装格式、季集标记，并做有限简繁归一化。
2. 通过公开的 `api.bilibili.com/x/web-interface/search/type`（`media_bangumi`，必要时 `media_ft`）查找影剧候选。
3. 通过 `api.bilibili.com/pgc/view/web/season` 获取候选的公开选集与 CID，再按显式集数和选集位置匹配。
4. 通过 `comment.bilibili.com/{cid}.xml` 下载公开实时弹幕池，解析滚动、顶部、底部弹幕。

接口形式也可在公开的 [bilibili-API-collect](https://github.com/SocialSisterYi/bilibili-API-collect) 文档项目中交叉查阅。MacBox 只消费 JSON/XML 数据，不执行远端脚本或引用第三方播放器实现。

## 边界

- 网络仅在 Electron 主进程发生，preload 只暴露 `danmakuLoad(query)` 与 `danmakuCancel()`，renderer 无法借此请求任意 URL。
- 单请求 12 秒超时，请求启动至少间隔 350ms；JSON/XML 响应最大 4 MiB，剧集信息内部上限 3 MiB。
- 每集最多保留 6000 条，单条最多 160 个 Unicode 码点；移除控制字符与双向文本控制符。
- 搜索、剧集、弹幕分别是最多 32 项的内存 LRU，带 TTL；不落盘，不保存媒体 URL 或凭据。
- 切集、关闭弹幕、发起新匹配和销毁窗口会取消旧请求。
- 远端文本仅交给 Canvas `fillText`/`strokeText`，不进入 HTML。
- Canvas 动画只以 `video.currentTime` 为时钟。暂停会冻结，seek 会重建游标并清空车道，倍速由媒体时间自然同步。

公开服务可能临时限流（HTTP 412/429），此时播放不受影响，界面可重试或修改匹配关键词。实时弹幕池由源站维护，并不保证覆盖所有影片，也不包含需要登录的历史弹幕。

## 2026-12-22 验证

- 直接公开接口实测：搜索“凡人修仙传”得到 season 28747；其第 1 集 CID 1022370693 的 XML 返回 3600 条弹幕。
- 隔离 Electron 状态目录中，经真实 360采集 CMS 搜索并起播《凡人修仙传》，内置源匹配同一标题和 3600 条公开弹幕。脚本在已知真实弹幕时间 seek 后观察到非零 Canvas 活跃弹幕；暂停 300ms 前后像素数据 URL 一致；快捷关闭后 Canvas 全透明；重新开启并切到第 2 集后匹配为“凡人风起天南2重制版”。
- 同一轮进入元素全屏成功。验证脚本随后用第二次鼠标点击退出全屏时超时；该额外自动化步骤不计入上述核心弹幕结论，应用已有 Esc 退出路径未在这轮形成最终通过证据。
- 另一轮重跑时公开搜索返回 HTTP 412，脚本如实失败；未绕过限流，也未把该轮写成通过。复验命令为 `npm run verify:danmaku`，依赖公开源当时可用。
