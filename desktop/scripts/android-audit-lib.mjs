/**
 * Schema helpers for the Android Spider audit, kept compatible with the shared
 * source-audit per-operation schema so Android results and the general runner
 * produce the same shape. Android-specific classification distinguishes JAR,
 * helper environment, rule, network, upstream-empty, MacBox-parse and playback
 * failures instead of collapsing them into one "operation failed" bucket.
 */

const ERROR_MESSAGE_LIMIT = 280

/** Keep diagnostics useful without retaining URLs, queries, credentials or bodies. */
export function sanitizeDiagnostic(value, limit = ERROR_MESSAGE_LIMIT) {
  let text = value instanceof Error ? value.message : String(value ?? 'Unknown error')
  text = text.replace(/^Error:\s*/i, '')
    .replace(/\b(?:https?|wogg):\/\/[^\s<>"'，。；）)]+/gi, '<url>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(
      /\b(access[_-]?token|refresh[_-]?token|share[_-]?token|api[_-]?key|client[_-]?secret|pass(?:word|wd|code)|pwd|cookie|authorization|session(?:[_-]?id)?)\s*[:=]\s*(?:[^\s,;&]+)/gi,
      '$1=<redacted>'
    )
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, '<redacted>')
    .replace(/(?:\/Users\/|\/home\/|\/root\/|[A-Za-z]:\\Users\\)[^\s<>"']+/g, '<path>')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) text = 'Unknown error'
  return text.slice(0, limit)
}

/**
 * Android-first classification. The Android helper reports failures with stable
 * Chinese signatures (see cspSpider.ts and the Java helper); map those to codes
 * that let the audit distinguish the failure class without keeping the body.
 */
export function classifyDiagnostic(value) {
  const message = sanitizeDiagnostic(value)
  const lower = message.toLowerCase()
  const httpMatch = /\b(?:http(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(\d{3})\b/i.exec(message)
  const httpStatus = httpMatch ? Number(httpMatch[1]) : undefined
  let code = 'operation-failed'

  // Android Spider specific buckets, ordered from most specific to generic.
  if (/需要 java 17|请安装 java 17|设置 macbox_csp_java/i.test(message)) {
    code = 'helper-environment-java'
  } else if (/helper 未安装|先构建或安装 csp-helper/i.test(message)) {
    code = 'helper-environment-missing'
  } else if (/jar 下载失败|jar 超过|jar 为空|jar 路径不是|越出所属配置目录/i.test(message)) {
    code = 'jar-fetch-failure'
  } else if (/ext 配置/i.test(message)) {
    code = 'config-ext-fetch-failure'
  } else if (/md5|校验值/i.test(message)) {
    code = 'jar-md5-mismatch'
  } else if (/csp_ 爬虫|必须是有效的 csp_|缺少 jar\/dex 地址/i.test(message)) {
    code = 'rule-invalid-entry'
  } else if (/helper 异常退出|无效协议数据|请求了未知能力|返回结果无效|输出超过协议限制/i.test(message)) {
    code = 'helper-protocol-incompatibility'
  } else if (/nosuchmethoderror|nosuchfielderror|abstractmethoderror|incompatibleclasschangeerror|noclassdeffounderror|exceptionininitializererror/i.test(message)) {
    code = 'helper-shim-incompatibility'
  } else if (/classnotfoundexception:\s*android\./i.test(message)) {
    code = 'helper-shim-incompatibility'
  } else if (/DEX 转换失败|classformaterror|verifyerror|unsupportedclassversionerror|dexexceptionhandler|com\.googlecode\.d2j/i.test(message)) {
    code = 'jar-conversion-failure'
  } else if (/native android/i.test(message)) {
    code = 'native-android-unsupported'
  } else if (/classnotfoundexception/i.test(message)) {
    code = 'jar-missing-class'
  } else if (/stringindexoutofboundsexception|nullpointerexception|arrayindexoutofboundsexception|indexoutofboundsexception|classcastexception|numberformatexception|illegalstateexception|illegalargumentexception/i.test(message)) {
    code = 'upstream-jar-exception'
  } else if (/spider 播放地址不可用|该线路要求网页解析|play\(\) 未返回|指定外部解析器/i.test(message)) {
    code = 'playback-resolve-failure'
  } else if (httpStatus === 429 || /rate[ -]?limit|too many requests|请求过于频繁|限流/i.test(message)) {
    code = 'rate-limited'
  } else if (
    httpStatus === 401 || httpStatus === 403 || httpStatus === 402 || httpStatus === 451 ||
    /cloudflare|captcha|access denied|forbidden|unauthorized|人机验证|访问受限|拒绝访问/i.test(message)
  ) {
    code = 'access-restricted'
  } else if (/not logged|login required|unauthenticated|需要.{0,4}登录|请先登录|登录已失效|授权已失效|未授权/i.test(message)) {
    code = 'auth-required-or-not-verified'
  } else if (httpStatus !== undefined) {
    code = 'http-error'
  } else if (/执行超时|操作已取消|超时|timed? ?out|timeout/i.test(message)) {
    code = 'timeout'
  } else if (/私网|本机|链路本地|保留地址/i.test(message)) {
    code = 'private-network-rejected'
  } else if (/certificate|tls|ssl|fetch failed|enotfound|econn|eai_again|网络|连接|socket|dns/i.test(message)) {
    code = 'network-error'
  } else if (/unsupported|not supported|not implemented|不支持|未实现/i.test(message)) {
    code = 'upstream-unsupported'
  } else if (/parse|json|invalid response|unexpected token|contract|schema|解析|无法识别|格式/i.test(message)) {
    code = 'parse-or-contract-failure'
  }

  return {
    code,
    signature: httpStatus === undefined ? code : `${code}:http-${httpStatus}`,
    message,
    ...(httpStatus === undefined ? {} : { httpStatus })
  }
}

export function isSourceStoppingError(error) {
  // A failed prerequisite applies to every operation. Avoid downloading the
  // same rejected JAR or ext again just to repeat the error for each stage.
  return [401, 403, 412, 429].includes(error?.httpStatus) || [
    'access-restricted', 'rate-limited', 'auth-required-or-not-verified',
    'jar-fetch-failure', 'jar-md5-mismatch', 'config-ext-fetch-failure',
    'helper-environment-java', 'helper-environment-missing', 'rule-invalid-entry'
  ].includes(error?.code) || error?.message?.includes('Native Android libraries are not supported') === true
}

/** Summarize Android results under the same cohort shape as the shared runner. */
export function summarizeAuditResults(results, metadata = {}) {
  const summarizeCohort = (cohort) => {
    const rows = results.filter((result) => result.cohort === cohort)
    const execution = { total: rows.length, executed: 0, skipped: 0, reasons: {} }
    const stages = {}
    const classifications = {}
    const failureSignatures = {}
    const independentJars = new Set()
    const add = (object, key, amount = 1) => {
      if (!key) return
      object[key] = (object[key] ?? 0) + amount
    }
    for (const result of rows) {
      if (result.executed === true) execution.executed += 1
      else {
        execution.skipped += 1
        add(execution.reasons, result.skipReason ?? 'not-executed')
      }
      for (const [name, stage] of Object.entries(result.stages ?? {})) {
        if (!stages[name]) stages[name] = {}
        add(stages[name], stage?.status ?? 'not-run')
      }
      for (const classification of result.classifications ?? []) add(classifications, classification)
      if (result.runtime?.jarIdentity) independentJars.add(result.runtime.jarIdentity)
      for (const stage of Object.values(result.stages ?? {})) {
        if (stage?.error?.signature) add(failureSignatures, stage.error.signature)
        for (const attempt of stage?.attempts ?? []) {
          if (attempt?.error?.signature) add(failureSignatures, attempt.error.signature)
        }
      }
    }
    return {
      execution,
      stages,
      classifications,
      failureSignatures: Object.fromEntries(
        Object.entries(failureSignatures).sort((lhs, rhs) => rhs[1] - lhs[1] || lhs[0].localeCompare(rhs[0]))
      ),
      independentJars: independentJars.size,
      checks: {
        categoriesOk: classifications['categories-ok'] ?? 0,
        browseOk: classifications['browse-ok'] ?? 0,
        searchOk: classifications['search-ok'] ?? 0,
        detailOk: classifications['detail-ok'] ?? 0,
        playbackResolveOk: classifications['playback-resolve-ok'] ?? 0,
        playbackStarted: classifications['playback-started'] ?? 0
      }
    }
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    ...metadata,
    note: 'Skipped and unauthorized sources are not passes. The same JAR across several site entries counts once toward independentJars.',
    cohorts: {
      random100: summarizeCohort('random100'),
      supplement: summarizeCohort('supplement'),
      authorizedSupplement: summarizeCohort('authorizedSupplement')
    }
  }
}
