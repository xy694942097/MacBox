import { CMSClient, WoggClient, createFetchHttpClient, type HttpClient } from '../core'
import { HuyaClient } from '../core/huya'
import { DEFAULT_POSTER_MAX_BYTES } from './cache'
import { CspSpiderService } from './cspSpider'
import { JSSpiderService } from './jsSpider'
import { PythonSpiderService } from './pythonSpider'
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

/**
 * All Spider runtimes share the proxy-aware Chromium transport so JAR/script
 * downloads and guest requests follow the user's proxy or fake-ip DNS setup.
 * Direct connections still validate the resolved address before opening a socket.
 */
const createSpiderHttpClient = (maxBytes: number): HttpClient => createSpiderNetHttpClient({ maxBytes })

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
      createHttpClient: createSpiderHttpClient
    }),
    cspSpider: new CspSpiderService({
      sniffer: sniffSpiderPlayback,
      createHttpClient: createSpiderHttpClient
    }),
    pythonSpider: new PythonSpiderService({
      sniffer: sniffSpiderPlayback,
      createHttpClient: createSpiderHttpClient
    })
  }
}
