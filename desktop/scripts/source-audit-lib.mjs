const ERROR_MESSAGE_LIMIT = 280

/** Keep diagnostics useful without retaining URLs, queries, credentials or response bodies. */
export function sanitizeDiagnostic(value, limit = ERROR_MESSAGE_LIMIT) {
  let text = value instanceof Error ? value.message : String(value ?? 'Unknown error')
  text = text.replace(/^Error:\s*/i, '')
    .replace(/\b(?:https?|wss?|wogg|file):\/\/[^\s<>"'，。；）)]+/gi, '<url>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(
      /\b(access[_-]?token|refresh[_-]?token|share[_-]?token|token|api[_-]?key|client[_-]?secret|pass(?:word|wd|code)|pwd|cookie|authorization|session(?:[_-]?id)?)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi,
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

export function classifyDiagnostic(value) {
  const message = sanitizeDiagnostic(value)
  const lower = message.toLowerCase()
  const httpMatch = /\b(?:http(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(\d{3})\b/i.exec(message)
  const httpStatus = httpMatch ? Number(httpMatch[1]) : undefined
  let code = 'operation-failed'
  if (httpStatus === 429 || /rate[ -]?limit|too many requests|请求过于频繁|限流/i.test(message)) {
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
  } else if (/certificate|tls|ssl|fetch failed|enotfound|econn|eai_again|timed? ?out|timeout|网络|连接|socket/i.test(message)) {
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
  return ['access-restricted', 'rate-limited', 'auth-required-or-not-verified'].includes(error?.code)
}

/** A captured media HTTP failure is more specific than a generic HTML5 engine error. */
export function classifyPlaybackStartFailure(error, httpResponses = []) {
  const responseFailure = httpResponses.find((response) => response.status >= 400)
  if (!responseFailure) return classifyDiagnostic(error)
  // Put the observed response status first so an HTTP number inside the engine's
  // own message cannot override the actual failed media request.
  return classifyDiagnostic(`HTTP ${responseFailure.status} ${responseFailure.resourceType}; ${error instanceof Error ? error.message : String(error)}`)
}

export function summarizeAuditResults(results, metadata = {}) {
  const summarizeCohort = (cohort) => {
    const rows = results.filter((result) => result.cohort === cohort)
    const execution = { total: rows.length, executed: 0, skipped: 0, reasons: {} }
    const stages = {}
    const classifications = {}
    const failureSignatures = {}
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
      checks: {
        browseOk: classifications['browse-ok'] ?? 0,
        searchOk: classifications['search-ok'] ?? 0,
        detailOk: classifications['detail-ok'] ?? 0,
        playbackResolveOk: classifications['playback-resolve-ok'] ?? 0,
        playbackStarted: classifications['playback-started'] ?? 0,
        playbackResolveOnly: classifications['playback-resolve-only'] ?? 0
      }
    }
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    ...metadata,
    note: 'Skipped and unauthorized sources are not passes. random100, supplement, authorizedSupplement and jsReachableSupplement are never combined into a success rate.',
    cohorts: {
      random100: summarizeCohort('random100'),
      supplement: summarizeCohort('supplement'),
      authorizedSupplement: summarizeCohort('authorizedSupplement'),
      jsReachableSupplement: summarizeCohort('jsReachableSupplement')
    }
  }
}
