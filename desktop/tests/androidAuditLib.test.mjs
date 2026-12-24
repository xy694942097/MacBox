import { describe, expect, it } from 'vitest'
import { classifyDiagnostic, isSourceStoppingError, sanitizeDiagnostic, summarizeAuditResults } from '../scripts/android-audit-lib.mjs'

describe('sanitizeDiagnostic', () => {
  it('strips URLs, bearer tokens and absolute paths', () => {
    const text = sanitizeDiagnostic('JAR 下载失败 https://xhztv.top/xhz/a.jar Bearer abc123.def /Users/x/secret.json')
    expect(text).not.toMatch(/xhztv\.top/)
    expect(text).not.toMatch(/abc123/)
    expect(text).not.toMatch(/\/Users\//)
    expect(text).toContain('<url>')
  })

  it('keeps the stable Android helper signature without its HTTP detail', () => {
    expect(sanitizeDiagnostic('Android Spider JAR 下载失败：HTTP 404')).toBe('Android Spider JAR 下载失败：HTTP 404')
  })
})

describe('classifyDiagnostic', () => {
  it('stops on failed prerequisites and access denials without hiding independent operation failures', () => {
    for (const message of ['Android Spider JAR 下载失败：HTTP 403', 'Android Spider ext 配置下载失败：HTTP 429',
      'Android Spider JAR 与配置声明的 MD5 不一致', 'Native Android libraries are not supported']) {
      expect(isSourceStoppingError(classifyDiagnostic(message))).toBe(true)
    }
    expect(isSourceStoppingError(classifyDiagnostic('接口返回格式错误：响应内容为空'))).toBe(false)
  })
  it.each([
    ['Android Spider 需要 Java 17；请安装 Java 17 或设置 MACBOX_CSP_JAVA', 'helper-environment-java'],
    ['Android Spider helper 未安装，请先构建或安装 csp-helper', 'helper-environment-missing'],
    ['Android Spider JAR 下载失败：HTTP 404', 'jar-fetch-failure'],
    ['Android Spider JAR 与配置声明的 MD5 不一致', 'jar-md5-mismatch'],
    ['Android Spider helper 异常退出（1）', 'helper-protocol-incompatibility'],
    ['Android Spider helper 请求了未知能力', 'helper-protocol-incompatibility'],
    ['Spider 播放地址不可用：无法识别', 'playback-resolve-failure'],
    ['该线路要求网页解析，但当前运行环境未提供隔离网页解析器', 'playback-resolve-failure'],
    ['Spider play() 未返回可识别的播放对象', 'playback-resolve-failure'],
    ['Android Spider 执行超时', 'timeout'],
    ['Spider 网络地址不得指向本机、私网、链路本地或保留地址', 'private-network-rejected'],
    ['接口返回格式错误：响应内容为空', 'parse-or-contract-failure'],
    ['page.evaluate: Error: NoSuchMethodError: android.content.Context.getPackageManager()', 'helper-shim-incompatibility'],
    ['page.evaluate: Error: ClassNotFoundException: android.webkit.WebViewClient', 'helper-shim-incompatibility'],
    ['page.evaluate: Error: ClassFormatError: Bad string initial value in class file com/github/catvod/spider/Init', 'jar-conversion-failure'],
    ['IllegalArgumentException: DEX 转换失败: ArrayIndexOutOfBoundsException', 'jar-conversion-failure'],
    ['page.evaluate: Error: NullPointerException: Cannot invoke "com.googlecode.d2j.dex.DexExceptionHandler.handleFileException(java.lang.Exception)" because the return value of "com.googlecode.d2j.dex.Dex2jar.access$100(com.googlecode.d2j.dex.Dex2jar)" is null', 'jar-conversion-failure'],
    ['page.evaluate: Error: IllegalArgumentException: Native Android libraries are not supported', 'native-android-unsupported'],
    ['page.evaluate: Error: UnsupportedOperationException: Native Android Dialog UI is not supported', 'native-android-unsupported'],
    ['page.evaluate: Error: ClassNotFoundException: com.github.catvod.spider.UpYun', 'jar-missing-class'],
    ['page.evaluate: Error: ClassNotFoundException: okhttp3.MultipartBody$Builder', 'jar-missing-class'],
    ['page.evaluate: Error: StringIndexOutOfBoundsException: begin 0, end -1, length 0', 'upstream-jar-exception'],
    ['429 Too Many Requests', 'rate-limited'],
    ['HTTP 403 Forbidden', 'access-restricted']
  ])('maps %s to %s', (message, expected) => {
    expect(classifyDiagnostic(message).code).toBe(expected)
  })

  it('keeps an http status in the signature', () => {
    const result = classifyDiagnostic('Android Spider JAR 下载失败：HTTP 500')
    expect(result.signature).toBe('jar-fetch-failure:http-500')
    expect(result.httpStatus).toBe(500)
  })
})

describe('summarizeAuditResults', () => {
  it('dedupes the same JAR across entries into one independent jar', () => {
    const result = (sampleId, jarIdentity, classification) => ({
      cohort: 'random100',
      executed: true,
      classifications: [classification],
      runtime: { jarIdentity },
      stages: { categories: { status: 'ok' } }
    })
    const summary = summarizeAuditResults([
      result('S001', 'md5:aaaa', 'categories-ok'),
      result('S002', 'md5:aaaa', 'categories-ok'),
      result('S003', 'md5:bbbb', 'categories-ok')
    ], { run: {}, resultCount: 3 })
    expect(summary.cohorts.random100.independentJars).toBe(2)
    expect(summary.cohorts.random100.checks.categoriesOk).toBe(3)
  })

  it('never counts skipped sources as passes', () => {
    const summary = summarizeAuditResults([{
      cohort: 'random100',
      executed: false,
      skipReason: 'unauthorized-runtime',
      classifications: ['unauthorized-runtime'],
      stages: { categories: { status: 'skipped', notAPass: true } }
    }], { run: {}, resultCount: 1 })
    expect(summary.cohorts.random100.execution.executed).toBe(0)
    expect(summary.cohorts.random100.execution.skipped).toBe(1)
  })
})
