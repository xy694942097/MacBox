/**
 * What changed in each MacBox version. The app shows this list under the
 * version entry at the bottom of the sidebar, so it is available offline.
 *
 * How to maintain it:
 * - A change that users can notice gets a line under the newest entry.
 * - When a version is released, fill in its `releasedAt` date.
 * - The next version starts with a new entry at the top, together with the
 *   new `version` in package.json. The newest entry must name that version;
 *   a test checks it (tests/releaseNotes.test.ts).
 */

export interface ReleaseNotes {
  /** Same format as `version` in package.json. */
  version: string
  /** Release date as YYYY-MM-DD. Left out until the version is released. */
  releasedAt?: string
  /** User-facing changes, one sentence each, most important first. */
  changes: string[]
}

export const RELEASE_NOTES: readonly ReleaseNotes[] = [
  {
    version: '0.4.0',
    changes: [
      'Windows 安装始终重新构建当前源码和 Android helper，使用全新的隔离目录；只有新构建成功才替换现有版本，失败时恢复完整旧版本。',
      'Windows 界面提前标明 Python Spider 仅支持 macOS，并从搜索和自动选源中排除；主进程仍在执行入口拒绝不支持的平台。',
      '在非 macOS 平台使用 Python Spider 时，会在读取或下载规则前明确提示仅支持 macOS，不再产生规则网络请求。',
      '统一详情页与播放页的选集状态和提示；Spider 选集不再被原始地址误判为不支持，虎牙直播按 HLS / FLV 线路显示格式。',
      '修复开启代理的 fake-ip 模式时，Spider 的 JAR、脚本与配置被误判为私网地址而加载失败的问题；三类 Spider 统一走代理感知网络。',
      '修复 Android Spider 旧配置丢失参数和部分 Java 规则加载失败的问题。首页为空时尝试首个分类，浏览、查看详情和播放时减少重复下载规则包。',
      'Android Spider 现在先检查 helper 和 Java 17，再下载 JAR 或扩展配置；环境不符时直接提示原因。',
      '改进 Python 源兼容性，恢复旧配置中缺失的扩展参数，首页为空时打开首个分类，详情缺片名时沿用列表片名，并支持多清晰度播放地址和临时会话 Cookie。',
      '设置中新增网络代理，可为 Python、JS 和 Android Spider 的规则请求、网页解析和视频流指定代理。',
      '播放页以视频为主：播放器占满整行，线路和选集收进右侧抽屉，快捷键说明改为弹层，进度条悬停可看时间。',
      '弹幕可按滚动、顶部、底部单独隐藏；弹幕设置和匹配收进播放器里的弹层。',
      '修复哔哩哔哩公开接口限流导致弹幕经常匹配失败的问题；可在设置里添加第三方弹幕接口。',
      '侧栏显示仓库和源的状态，悬停可看源类型说明。',
      '新增内置源跨运行时真实播放测试集；首次启动的内置仓增加虎牙直播及 JS、Android、Python 代表源，Spider 仍需逐源启用。',
      '新增 Wogg 站点的首页与分类浏览。',
      '新增 Python Spider 和 Android/Java Spider 来源，Spider 在沙箱内运行。',
      '阿里云盘原画受限时自动创建临时副本播放，不再弹窗确认。',
      '新增构建并安装到本机的脚本：npm run install:mac。',
      '左下角可查看当前版本和每个版本的更新说明。',
      '修正几处显示细节：版本入口多余的内嵌边框、影片信息里没有集数的“更新至”和为 0 的评分。',
      '详情页新增“立即播放 / 继续播放”主按钮，不用再自己挑一集。',
      '播放时视频占满窗口，侧栏和顶栏收起，可随时展开；播放信息与诊断日志默认收起。',
      '顶栏更简洁：搜索框不再重复显示源名，云盘登录改为图标，搜索范围不再重复源名。',
      '侧栏每个配置只占一行，筛选与排序收进筛选框；来源众多的分类分为主要标签和次要分类两行。',
      '“仓”统一改称“配置”。清空、清理等删除类操作需要点两次确认，并显示为红色。',
      '侧栏的配置汇总分别显示“稳定”和“测试中”的数量；源的悬停提示只显示域名，不再显示完整地址。',
      '最近播放的信息分层显示；删除单条记录后可在 6 秒内撤销。',
      '设置里读取缓存失败时可以重试，清理后显示释放了多少空间。',
      '顶栏去掉搜索框右侧的“范围”按钮；自选参与搜索的源改为从左侧的源菜单进入。',
      '设置、版本等对话框统一用 ✕ 关闭；第三方弹幕接口在离开输入框时自动保存；云盘登录按钮不再抢眼。'    ]
  },
  {
    version: '0.3.0-phase3',
    releasedAt: '2026-12-22',
    changes: [
      '内置哔哩哔哩公开弹幕，不需要配置弹幕源。',
      '新增设置中心，集中管理来源、播放、历史记录、网盘、缓存和外观。',
      '记住播放进度和搜索历史，可从上次位置继续观看。',
      '搜索可以限定在当前仓库内进行。',
      '支持 TVBox 配置和 JavaScript Spider 来源，Spider 在沙箱内运行。',
      '支持夸克网盘和阿里云盘的原画播放。',
      '分集网格分页显示，进度条显示已缓冲的范围。',
      '应用数据保存在 ~/.macbox，重新安装应用后设置仍然保留。',
      '虎牙直播支持搜索、多线路切换和断线恢复。'
    ]
  },
  {
    version: '0.1.0',
    releasedAt: '2026-12-21',
    changes: [
      '第一个原型版本：桌面端可以浏览、搜索和播放 AppleCMS 来源。',
      '播放器支持全屏、倍速、音量记忆等常用操作，缓存有容量上限。'
    ]
  }
]
