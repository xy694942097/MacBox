import { CMSClient, WoggClient, createFetchHttpClient, type HttpClient } from '../core'
import { HuyaClient } from '../core/huya'
import { DEFAULT_POSTER_MAX_BYTES } from './cache'
import { CspSpiderService } from './cspSpider'
import { JSSpiderService } from './jsSpider'
import { PythonSpiderService } from './pythonSpider'
import { spiderProxy } from './proxyConfig'
import { createPinnedSpiderHttpClient } from './spiderNetwork'
import { createSpiderNetHttpClient } from './spiderNetClient'
import { sniffSpiderPlayback } from './spiderSniffer'

export interface SourceRuntimeServices {
  httpClient: ReturnType<typeof createFetchHttpClient>
  posterHttpClient: ReturnType<typeof createFetchHttpClient>
  cms: CMSClient
  huya: HuyaClient
  wogg: WoggClient
  jsSpider: JSSpiderService
  cspSpider: CspSpiderService
  pythonSpider: PythonSpiderService
}

/** Keep the existing JS and Android transports unless the user opts in. */
function withManualProxy(createClient: (options: { maxBytes: number }) => HttpClient) {
  return (maxBytes: number): HttpClient => {
    const original = createClient({ maxBytes })
    const proxied = createSpiderNetHttpClient({ maxBytes })
    return { send: (request) => (spiderProxy.mode === 'manual' ? proxied : original).send(request) }
  }
}

/** Composition root for the existing source services; no adapter behavior lives here. */
export function createSourceRuntimeServices(): SourceRuntimeServices {
  const httpClient = createFetchHttpClient()
  return {
    httpClient,
    posterHttpClient: createFetchHttpClient({ maxBytes: DEFAULT_POSTER_MAX_BYTES }),
    cms: new CMSClient(httpClient),
    huya: new HuyaClient(createFetchHttpClient({
      fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error', credentials: 'omit' })
    })),
    wogg: new WoggClient(httpClient),
    jsSpider: new JSSpiderService({
      sniffer: sniffSpiderPlayback,
      createHttpClient: withManualProxy(createFetchHttpClient)
    }),
    cspSpider: new CspSpiderService({
      sniffer: sniffSpiderPlayback,
      createHttpClient: withManualProxy(createPinnedSpiderHttpClient)
    }),
    pythonSpider: new PythonSpiderService({
      sniffer: sniffSpiderPlayback,
      createHttpClient: (maxBytes) => createSpiderNetHttpClient({ maxBytes })
    })
  }
}
