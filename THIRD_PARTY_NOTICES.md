# Third-party notices / 第三方声明

MacBox 是一个基于 Electron + React + TypeScript 的桌面应用；本文件记录实际参考或适配的开源项目、许可证与未使用的内容。

## FongMi/TV（GPL-3.0）

- 仓库：<https://github.com/FongMi/TV>
- 许可证：GNU General Public License v3.0（全文见本项目根目录 `LICENSE`，复制自该仓库 `LICENSE.md`）
- 本次只读参考的提交：`0ca6ecea74d8030b679c84434242509e42729e6d`（2026-12-21，`Optimize XMLTV programme grouping`）
- 本项目对其内容的适配（TypeScript 重写，不是复制 Java 源码文件）：
  - `desktop/src/core/tvbox.ts`：参考 `catvod/src/main/java/com/github/catvod/utils/Decoder.java` 的 `verify` 思路，实现去除 BOM、检测 `[A-Za-z0-9]{8}**` 标记后的 base64 JSON 负载（饭太硬等图片包裹配置）以及字符串外的 JSON 注释清理。AES `2423` 分支自 2026-12-24 起已实现：对照 `fongmi` 分支提交 `9dfad58084acdb91f70ae00c2af5e6b3a867dade` 的 `Decoder.cbc` 与 Box 分支线（`ApiConfig.FindResult`）只读核实了格式（十六进制正文解码为 `"$#" + key + "#$" + AES-128-CBC 密文 + 13 字节 IV 种子`，key 右补 `0` 到 16 字节，IV 为种子加 `"000"`），用 TypeScript 调用运行时自带的 Web Crypto 实现，没有复制源码，也没有引入第三方加密库。
  - `desktop/src/core/cmsClient.ts` 中的 `RemoteConfigService.fetchConfig`：在解析前调用上述兼容解码，使远程配置和应用内抓取路径与 FongMi 的解码行为一致。
  - `desktop/src/core/cmsParsing.ts`：参考 FongMi/TV 的 `Flag.setEpisodes` 拆分 `vod_play_from` / `vod_play_url` 线路与选集，以及 CMS 结果 `page` / `pagecount` 的读取习惯。
  - `desktop/src/renderer` 的浏览/主题样式：参考其电视端分类文字标签/下划线和暗色中性配色布局；只借鉴交互与视觉结构，没有复制其图标、图片或品牌资源。
- 本项目不包含 FongMi/TV 的 APK、DEX、JAR、爬虫运行时、云盘扩展或任何闭源库；本项目也没有复用上述仓库的商标或美术资源。若后续扩展爬虫运行时，需要继续遵守 GPL-3.0 的源码提供与相同方式共享义务。

## TVBox / TVBoxOSC

- 对 `TVBoxOSC` 官方 GitHub 入口的只读核查在本次工作中返回 404；只参考了公开 TVBox 配置格式、`sites` / `type` / `api` / `jar` / `ext` 字段约定以及公开 fork 的行为说明。
- 未复制 TVBoxOSC 或任何 fork 的源码；公开 fork 常见许可证为 AGPL-3.0，如未来复用需单独复核并按 AGPL-3.0 履行义务。

## APK 静态参考（未执行、未复制）

- 本地目录 `/Users/xianyi/Downloads/TV播放器_2026-12-20`、`/Users/xianyi/Downloads/TV内置源APP_2026-12-21` 中的 APK 仅作为不可信的静态 UI 布局参考，使用 `python -I` 只读查看资源；从未运行其代码、从未执行其中二进制、从未复制反编译闭源代码、图标或商标。MacBox 的界面、图标、示例素材和合成测试媒体均为本项目自行实现/生成。

## 默认配置与真实源

- `desktop/src/core/defaultSources.ts` 包含的站点定义来自公开 TVBox 配置 `https://www.tvbox.org/cfg/official.json` 与 `https://tv.203511.xyz/0821.json` 的站点定义，并于 2026-12-21 经本项目 `CMSClient` 联机实测；只保存接口地址和站点元数据，不内置影视内容。
- `MockServer/` 与 `scripts/generate_media.sh`、`scripts/generate_posters.py` 只用于协议/失败测试与本地合成素材，不参与真实源主流程验收。

## qrcode（MIT，二维码本地渲染）

- npm 包：`qrcode` 1.5.4（`https://github.com/soldair/node-qrcode`），开发类型 `@types/qrcode` 1.5.6。
- 许可证：MIT License（Copyright (c) 2012 Ryan Day）。
- 用途：`desktop/src/shared/qrCode.ts` 在 renderer 本地把主进程返回的瞬时官方登录 URL 渲染为 PNG data URL 二维码；不发送内容到第三方，不落盘、不写入日志。未修改其源码。

## quickjs-emscripten / QuickJS（MIT，JS Spider 沙箱）

- npm 包：`quickjs-emscripten` 0.31.0（<https://github.com/justjake/quickjs-emscripten>），包含 `@jitl/quickjs-wasmfile-release-asyncify` 的 QuickJS WASM 构建。
- 用途：`desktop/src/main/jsSpider.ts` 在 Electron main 为每个已授权 Spider 操作创建独立 QuickJS/WASM runtime/context；未修改其源码。
- quickjs-emscripten：Copyright (c) 2019-2024 Jake Teton-Landis。
- QuickJS：Copyright (c) 2017-2021 Fabrice Bellard；Copyright (c) 2017-2021 Charlie Gordon。
- 许可证：MIT License。以下许可声明同时适用于上述对应版权部分：

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## mpegts.js（Apache-2.0，HTTP-FLV 播放）

- npm 包：`mpegts.js` 1.8.2（<https://github.com/xqq/mpegts.js>）。
- 许可证：Apache License 2.0。
- 用途：`desktop/src/renderer/src/playback/Html5PlaybackEngine.ts` 在 renderer 里把站点接口直接返回的公开 HTTP-FLV 直播流转封装到 Chromium MSE；未修改其源码。
- 只播放公开地址，不绕过登录、签名、付费、地域或防盗链控制。

## Android Spider Java helper（dex2jar / ASM / Gson / JSON / Jsoup）

- `desktop/csp-helper` 是本项目自行实现的 Java 17 兼容层与宿主桥；不包含任何第三方 Spider、APK 或 DEX。测试 DEX 只由仓库内 `Fixture.java` 和 `OversizedFixture.java` 构建。
- 运行时包含维护版 dex2jar 2.4.39（Apache-2.0，附带 ANTLR/ASM BSD 许可）、ASM 9.8（BSD-3-Clause）、Gson 2.11.0（Apache-2.0）、org.json 20240303（JSON License）、Jsoup 1.18.3（MIT）。完整声明和许可文本见 `desktop/csp-helper/NOTICE.md`，并随打包应用放入 `Resources/csp-helper/NOTICE.md`。Gson JAR 在构建时由本项目 `PatchGson.java` 加入七处反射目标/注解观察钩子，供沙箱放行 DEX 自有模型、`ArrayList` / `LinkedHashMap` / `HashMap` 公共无参构造器的窄范围元数据读取，以及 DEX 模型的宿主 `SerializedName` 注解在精确 JDK `AnnotationParser` / `Proxy` 路径上的代理生命周期；直接构造任意代理及其他宿主反射仍被拒绝。同一补丁让 Gson 的 `TypeToken` 按未设置 `gson.allowCapturingTypeVariables` 的默认行为运行，保留泛型校验，无需读取宿主系统属性。其余运行时依赖 JAR 未修改。
- R8 9.6.3 只用于在开发/构建机上把自有 Fixture 编译为测试 DEX，不进入应用包。
- dex2jar：<https://github.com/ThexXTURBOXx/dex2jar>；ASM：<https://asm.ow2.io/>；Gson：<https://github.com/google/gson>；JSON-java：<https://github.com/stleary/JSON-java>；Jsoup：<https://jsoup.org/>。

## 未引入的接口/内容

- 未使用任何第三方影视内容、受版权保护的封面、台标或商标；播放验证只通过公开 CMS 接口返回的公开 HLS 地址进行短时在线播放。
- 未内置任何云盘 token、cookie、账号凭据或绕过登录的接口；夸克登录流程说明见 `docs/research/cloud-drive-auth-and-type3.md` 与 `docs/research/item89-quark-official-qr-login.md`。
