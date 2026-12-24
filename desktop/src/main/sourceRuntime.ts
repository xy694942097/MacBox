import { CMSClient, WoggClient, createFetchHttpClient } from '../core'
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
    jsSpider: new JSSpiderService({ sniffer: sniffSpiderPlayback }),
    cspSpider: new CspSpiderService({ sniffer: sniffSpiderPlayback }),
    pythonSpider: new PythonSpiderService({
      sniffer: sniffSpiderPlayback,
      // Chromium's network stack and proxy rules, so sources that refuse a Node
      // socket or this machine's direct address still work.
      createHttpClient: (maxBytes) => createSpiderNetHttpClient({ maxBytes })
    })
  }
}
