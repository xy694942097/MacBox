import { describe, expect, it } from 'vitest'
import type { HttpClient, HttpResponse } from '../src/core'
import { JSSpiderService, type JSSpiderTarget } from '../src/main/jsSpider'

// drpy2 leaves pdfh / pdfa / pd to the host app. Their behaviour follows TVBox's
// HtmlParser: "&&" chains select inside the previous result, a step without its own
// index is narrowed to its first match (except the last step of a list rule), and
// the last part of a reading rule names Text, Html or an attribute.
const page = `
<div class="module">
  <ul class="list">
    <li class="v"><a href="/play/1.html" title=" 第一部 ">One</a><img data-original="/pic/1.jpg" src="/loading.gif"></li>
    <li class="v"><a href="/play/2.html" title="第二部">Two</a><img data-original="//cdn.example.test/pic/2.jpg"></li>
    <li class="v"><a href="magnet:?xt=1">Three</a></li>
  </ul>
  <div class="meta"><p class="data">2024</p><p class="data">8.5</p><p class="data">地区</p></div>
  <div class="cover" style="background-image: url('/img/bg.jpg')"></div>
</div>`

// [name, expression evaluated inside the rule, expected value]
const checks: [string, string, unknown][] = [
  ['listWithoutOption', 'pdfa(html, "ul.list&&li.v").length', 3],
  ['listThroughModule', 'pdfa(html, ".module&&ul.list&&li.v").length', 3],
  // Attribute values come back as written, including spaces around them.
  ['firstTitle', 'pdfh(html, "ul.list&&li.v&&a&&title")', ' 第一部 '],
  ['indexedTitle', 'pdfh(html, "ul.list&&li.v:eq(1)&&a&&title")', '第二部'],
  ['negativeIndex', 'pdfh(html, "ul.list&&li.v:eq(-1)&&a&&Text")', 'Three'],
  ['text', 'pdfh(html, "ul.list&&li.v:eq(0)&&a&&Text")', 'One'],
  ['bodyText', 'pdfh(html, "body&&Text").includes("One")', true],
  ['indexedData', 'pdfh(html, ".meta&&p.data:eq(2)&&Text")', '地区'],
  ['excluded', 'pdfh(html, "div.module--ul.list&&Html").includes("<ul")', false],
  ['attribute', 'pdfh(html, "ul.list&&li.v:eq(0)&&img&&data-original")', '/pic/1.jpg'],
  ['firstAttributeFound', 'pdfh(html, "ul.list&&li.v&&img&&data-original")', '/pic/1.jpg'],
  ['styleUrl', 'pdfh(html, ".cover&&style")', '/img/bg.jpg'],
  // Links that start with "/" are resolved from the site root.
  ['joinedWithPage', 'pd(html, "ul.list&&li.v:eq(0)&&img&&data-original", "https://example.test/vod/")', 'https://example.test/pic/1.jpg'],
  ['joinedAttribute', 'pd(html, "ul.list&&li.v:eq(0)&&a&&href", "https://example.test/vod/")', 'https://example.test/play/1.html'],
  ['protocolRelative', 'pd(html, "ul.list&&li.v:eq(1)&&img&&data-original", "https://example.test/vod/")', 'https://cdn.example.test/pic/2.jpg'],
  ['specialLinkNotJoined', 'pd(html, "ul.list&&li.v:eq(2)&&a&&href", "https://example.test/vod/")', 'magnet:?xt=1'],
  ['notALinkAttribute', 'pd(html, "ul.list&&li.v:eq(0)&&a&&title", "https://example.test/vod/")', ' 第一部 '],
  ['usesMyUrl', '(globalThis.MY_URL = "https://example.test/vod/", pd(html, "ul.list&&li.v:eq(0)&&a&&href"))', 'https://example.test/play/1.html'],
  ['missingElement', 'pdfh(html, "ul.list&&li.nothing&&a&&title") === ""', true],
  ['emptyList', 'pdfa(html, "ul.list&&li.nothing").length', 0]
]

const encoder = new TextEncoder()

function response(body: string, url: string): HttpResponse {
  return { status: 200, body: encoder.encode(body), headers: {}, finalUrl: url }
}

function fixtureClient(scripts: Record<string, string>): HttpClient {
  return {
    async send(request) {
      const body = scripts[request.url]
      if (body === undefined) return { ...response('', request.url), status: 404 }
      return response(body, request.url)
    }
  }
}

function fixture(code: string) {
  const scripts: Record<string, string> = { 'https://fixture.test/rule.js': code }
  const target: JSSpiderTarget = { siteId: 'fixture', name: 'Fixture', api: 'https://fixture.test/rule.js' }
  return { target, scripts }
}

describe('drpy2 selector helpers', () => {
  it('parses chained rules the way TVBox does', async () => {
    const rows = checks.map(([name, expression], index) =>
      `{ type_id: "${index}", type_name: ${JSON.stringify(`${name}=`)} + JSON.stringify(${expression}) }`).join(', ')
    const code = `
      // Mentioning these makes the host install its pdfh/pdfa/pd.
      const defaultParser = { pdfh, pdfa, pd };
      const pdfh2 = defaultParser.pdfh;
      export default { home() {
        const html = ${JSON.stringify(page)};
        return { class: [${rows}] };
      } }
    `
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture(code).scripts) })
    const categories = await service.categories(fixture(code).target)
    expect(Object.fromEntries(categories.map((category) => [category.id, category.name]))).toEqual(
      Object.fromEntries(checks.map(([name, , value], index) => [index, `${name}=${JSON.stringify(value)}`]))
    )
  })
})

describe('drpy2 placeholder rows', () => {
  it('does not present the no-data placeholder of an empty category as a resource', async () => {
    const code = `
      export default { category(tid, pg) {
        return { list: [{ vod_id: "no_data", vod_name: "", vod_pic: "" }, { vod_id: "1", vod_name: "Real" }] };
      } }
    `
    const service = new JSSpiderService({ httpClient: fixtureClient(fixture(code).scripts) })
    const listed = await service.videos(fixture(code).target, '1', 1)
    expect(listed.items).toEqual([{ id: '1', name: 'Real' }])
  })
})
