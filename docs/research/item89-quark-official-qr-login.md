# Item 89/94：夸克官方扫码登录（Electron）记录

最后整理：2026-12-21。本文只覆盖**已合入**的夸克官方扫码登录完成部分；阿里云盘官方 QR、本人网盘只读和转存相关进行中的实现不在本次合入范围，留在对应后续完成时再合。

## 1. 结论

- 旧版 SwiftUI 真正跑通的是夸克官方扫码登录（主人扫码确认后建立会话并写入 Keychain）。Electron 已把该官方 Web/移动端二维码登录握手逐协议移植到 TypeScript Core。
- 本次合入完成：夸克官方二维码创建、renderer 本地 PNG 渲染、状态轮询/刷新、ticket 交换、`__pus → __puus` 补全、根目录只读校验、`safeStorage` 加密持久化、受限 IPC，以及登录 sheet 的等待/已扫码/过期/刷新/取消/错误/退出 UI。
- 真实扫码验收已于 2026-12-21 20:25 CST 在隔离状态目录完成；本次合入沿用该证据，不重复要求扫码。

## 2. 协议（官方端点，仅 HTTPS `quark.cn` 域）

1. `GET https://pan.quark.cn/` 预置 host 作用域 `ctoken` CSRF Cookie 与 CAS `_UP_*` Cookie。
2. `uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=...` 取二维码 token。
3. 官方登录页 `https://su.quark.cn/4_eMHBJ?token=...` 在 renderer 本地用 `qrcode` 渲染 PNG data URL，不截图、不记录 URL/token。
4. 轮询 `uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken`，等待/授权/过期分别处理；二维码过期可刷新。
5. 手工隔离 `QuarkAuthCookieJar`：捕获 3xx `Set-Cookie`，仅允许 HTTPS `quark.cn` 域，避免“扫码成功但未返回会话 Cookie”。
6. `GET pan.quark.cn/account/info?st=<service_ticket>&lw=scan` 携带 `X-CSRF-Token: ctoken` 交换；若只返回 `__pus`，用 `drive.quark.cn/1/clouddrive/config` 与 `drive-pc.quark.cn/1/clouddrive/file/sort` 仅携账号 Cookie 补全 `__puus`。
7. 以 `drive.quark.cn/1/clouddrive/file/sort` 根目录校验 `status=200/code=0/data.list`；仅把白名单 Cookie（`__pus`、`__puus` 等固定名单）按序组装 Cookie 头并写入安全存储。
8. 会话只在注入的 `CredentialStore` 中流转；token/URL/cookie 脱敏，不打日志、不外传；诊断只允许输出 Cookie 名。

## 3. 文件与职责

- `desktop/src/core/quarkAuth.ts`：`QuarkAuthService` + `QuarkAuthCookieJar`，完整握手。
- `desktop/src/core/credentialStore.ts`：`CredentialStore` 抽象 + 仅测试用 `InMemoryCredentialStore`。
- `desktop/src/core/http.ts`：`redirect?: 'follow' | 'manual'`，fetch 客户端保留多行 `Set-Cookie`（`getSetCookie()` 换行连接）。
- `desktop/src/main/secureCredentialStore.ts`：`EncryptedFileCredentialStore`，写入 `<stateDir>/credentials/<key>.bin`，目录 0700、文件 0600；`safeStorage` 不可用拒绝读写，不回退明文。
- `desktop/src/main/cloudAuth.ts`：`CloudAuthManager` 管理内存中临时二维码会话，对 renderer 只返回脱敏状态与瞬时 `loginURL`。
- `desktop/src/shared/cloudLogin.ts`、`desktop/src/shared/qrCode.ts`：倒计时/保存时间/徽标、二维码 PNG 渲染（`qrcode 1.5.4`，MIT）。
- `desktop/src/renderer/src/components/CloudLoginModal.tsx`：顶部“云盘登录”入口打开的最小登录 sheet，等待/已扫码/过期/刷新/取消/错误/退出。
- IPC 通道：`macbox:cloud:auth-status`、`quark-qr-start`、`quark-qr-poll`、`quark-qr-cancel`、`quark-logout`（全部在主进程校验窗口来源与参数，renderer 不能传任意 URL/token/cookie）。

## 4. 真实验证（2026-12-21 20:25 CST，隔离环境）

- 主人恢复 `/etc/hosts` 中 `pan.quark.cn`/`drive.quark.cn` 正常访问后，在 `MACBOX_STATE_DIR` 指向的隔离状态目录启动构建后的 Electron，通过官方协议生成全新二维码并在本机渲染 240×240 PNG。
- 主人扫码并确认后，主进程轮询返回 `authorized`，完成官方 ticket 交换与根目录校验；`cloudAuthStatus` 返回 `quark.loggedIn: true`、`savedAt: 2026-12-21T12:25:17.000Z`、`writeOperationsEnabled: false`、`transferConfirmationRequired: true`。
- 凭证加密写入隔离目录 `credentials/quark.session.bin`（文件 0600、目录 0700，无 `cookie`/`__pus` 等明文标记）；重启构建后的 Electron 进程后仍通过 `safeStorage` 解密并显示已登录；同进程用解密后的白名单 Cookie 只读请求 `/1/clouddrive/file/sort?...&_size=1` 实测 HTTP 200、`status: 200`、`code: 0`，未输出任何 Cookie、token、ticket 或文件名。
- 验证后已删除临时二维码 PNG 与隔离状态目录（含测试凭证），未改动 `/Applications` 中的默认应用状态，未转存/写入/删除任何云盘文件。

## 5. 验证与限制

- 单测（Vitest，mock HttpClient，无真实网络/登录/写入）：`cloudAuth.test.ts`（完整握手、跨重定向 Set-Cookie、`__pus→__puus`、非官方重定向拒绝、脱敏、会话失败清理）、`cloudAuthManager.test.ts`（对外视图不泄露 token/cookie）、`mainSecureStore.test.ts`（0600/无明文、加密不可用拒绝、损坏密文拒绝）、`cloudLoginUi.test.ts`（倒计时/保存时间/徽标/二维码 PNG 不泄露原始内容）。
- UI smoke：`node scripts/verify-cloud-login-ui.mjs` 用运行时 IPC fixture（`fixtureOnly: true`、`realLoginAttempted: false`）覆盖打开 sheet、二维码本地 PNG、等待→过期→刷新→已扫码→已授权→退出→取消→错误→关闭，且 DOM 与 console 不含二维码 payload。
- 限制：已登录只代表本机安全存储持有夸克会话；`writeOperationsEnabled: false`，不执行转存/保存/上传/写入/删除；公开分享完整播放所需的保存到本人网盘仍是单独动作，登录不绕过官方试看/时长限制。
