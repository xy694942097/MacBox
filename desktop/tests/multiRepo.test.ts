import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  ConfigDocumentParser,
  HttpClient,
  HttpRequestInit,
  HttpResponse,
  MultiRepoConfigError,
  MultiRepoConfigParser,
  MultiRepoLoader,
  decodeConfigTextFromBytes,
  parseMultiRepoString
} from '../src/core'

const encoder = new TextEncoder()

function imageWrappedConfig(text: string): Uint8Array {
  const prefix = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const payload = encoder.encode(`alFoySJl**${Buffer.from(text, 'utf8').toString('base64')}`)
  return new Uint8Array([...prefix, ...payload])
}

function mockClient(handler: (url: string) => { status: number; body: string | Uint8Array; finalUrl?: string } | never): {
  client: HttpClient
  requested: string[]
} {
  const requested: string[] = []
  const client: HttpClient = {
    async send(request: HttpRequestInit): Promise<HttpResponse> {
      requested.push(request.url)
      const result = handler(request.url)
      const response: HttpResponse = {
        status: result.status,
        body: typeof result.body === 'string' ? encoder.encode(result.body) : result.body
      }
      if (result.finalUrl !== undefined) response.finalUrl = result.finalUrl
      return response
    }
  }
  return { client, requested }
}

describe('MultiRepoConfigParser', () => {
  const base = 'https://root.example.com/dir/index.json'

  it('uses the canonical document parser for both configs and directories', () => {
    const config = ConfigDocumentParser.parseString(
      '{"sites":[{"key":"a","name":"A","type":1,"api":"https://a.example.com/api.php/provide/vod/"}]}'
    )
    expect(config.kind).toBe('config')
    const directory = ConfigDocumentParser.parseString(
      '{"urls":["./child"]}',
      'https://root.example.com/no-json-suffix'
    )
    expect(directory.kind).toBe('directory')
    if (directory.kind === 'directory') {
      expect(directory.directory.entries[0].resolvedURL).toBe('https://root.example.com/child')
    }
  })

  it('parses canonical FongMi urls array and resolves relative URLs', () => {
    const json = JSON.stringify({
      name: '多仓总入口',
      urls: [
        { name: '甲仓', url: './repo-a.json' },
        { name: '乙仓', url: '../shared/repo-b.json' },
        { name: '丙仓', url: 'https://other.example.com/c.json' }
      ]
    })
    const doc = parseMultiRepoString(json, base)
    expect(doc.kind).toBe('directory')
    if (doc.kind !== 'directory') return
    expect(doc.directory.name).toBe('多仓总入口')
    expect(doc.directory.entries.map((entry) => entry.name)).toEqual(['甲仓', '乙仓', '丙仓'])
    expect(doc.directory.entries.map((entry) => entry.resolvedURL)).toEqual([
      'https://root.example.com/dir/repo-a.json',
      'https://root.example.com/shared/repo-b.json',
      'https://other.example.com/c.json'
    ])
  })

  it('parses common field variants, wrapped forms, map forms and arrays', () => {
    const repos = parseMultiRepoString(
      '{"repos":[{"title":"仓储一","link":"https://a.example.com/a.json"},"https://b.example.com/b.json"]}',
      base
    )
    expect(repos.kind).toBe('directory')
    if (repos.kind === 'directory') {
      expect(repos.directory.entries.map((entry) => entry.name)).toEqual([
        '仓储一',
        'b.example.com'
      ])
    }

    const storeHouse = parseMultiRepoString(
      '{"storeHouse":[{"name":"影视仓仓","address":"http://x.example.com/x.json"},{"desc":"别名","url":"http://y.example.com/y.json"}]}',
      base
    )
    if (storeHouse.kind === 'directory') {
      expect(storeHouse.directory.entries.map((entry) => entry.name)).toEqual(['影视仓仓', '别名'])
    }

    const wrapped = parseMultiRepoString(
      '{"name":"包一层的仓","data":{"configs":["https://c.example.com/c.json"]}}',
      base
    )
    expect(wrapped.kind).toBe('directory')
    if (wrapped.kind === 'directory') {
      expect(wrapped.directory.name).toBe('包一层的仓')
      expect(wrapped.directory.entries).toHaveLength(1)
    }

    const mapForm = parseMultiRepoString(
      '{"urls":{"仓甲":"https://a.example.com/a.json","仓乙":"https://b.example.com/b.json"}}',
      base
    )
    if (mapForm.kind === 'directory') {
      expect(new Set(mapForm.directory.entries.map((entry) => entry.name))).toEqual(
        new Set(['仓甲', '仓乙'])
      )
    }

    const arrayRoot = parseMultiRepoString(
      '[{"name":"根数组仓","url":"https://d.example.com/d.json"}]',
      'https://root.example.com/index.json'
    )
    if (arrayRoot.kind === 'directory') {
      expect(arrayRoot.directory.entries[0].name).toBe('根数组仓')
    }

    const bareMap = parseMultiRepoString(
      '{"仓一":"https://e.example.com/e.json","仓二":"https://f.example.com/f.json"}',
      'https://root.example.com/index.json'
    )
    expect(bareMap.kind).toBe('directory')
    if (bareMap.kind === 'directory') {
      expect(bareMap.directory.entries).toHaveLength(2)
    }
  })

  it('gives a non-empty sites array precedence over repository keys', () => {
    const doc = parseMultiRepoString(
      JSON.stringify({
        name: '普通配置',
        urls: [{ name: '误报仓', url: 'https://x.example.com/x.json' }],
        sites: [
          { key: 'a', name: 'A', type: 1, api: 'https://a.example.com/api.php/provide/vod/' }
        ]
      })
    )
    expect(doc.kind).toBe('config')
    if (doc.kind === 'config') {
      expect(doc.config.sites).toHaveLength(1)
      expect(doc.config.name).toBe('普通配置')
    }
  })

  it('decodes JSONC multi-repo content with comments', () => {
    const jsonc = `{
      // comment
      "urls": [{"name": "甲仓", "url": "./a.json"}]
    }`
    const text = decodeConfigTextFromBytes(encoder.encode(jsonc))
    expect(text).toContain('"urls"')
    expect(text).not.toContain('// comment')
    const doc = MultiRepoConfigParser.parseString(text, base)
    expect(doc.kind).toBe('directory')
  })

  it('decodes image/base64 multi-repo indexes and rejects HTML or plain images clearly', () => {
    const doc = MultiRepoConfigParser.parseBytes(
      imageWrappedConfig('{"name":"图片多仓","urls":[{"name":"子仓","url":"./child.json"}]}'),
      base
    )
    expect(doc.kind).toBe('directory')
    if (doc.kind === 'directory') {
      expect(doc.directory.entries[0].resolvedURL).toBe('https://root.example.com/dir/child.json')
    }

    expect(() => parseMultiRepoString('<!DOCTYPE html><html><title>导航</title></html>')).toThrowError(
      /HTML 页面，不是 TVBox 配置/
    )
    expect(() => MultiRepoConfigParser.parseBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toThrowError(
      /服务器返回了图片/
    )
  })
})

describe('MultiRepoLoader', () => {
  it('loads children, isolates failures, supports nested directories, and tracks requests', async () => {
    const rootBase = 'https://root.example.com/index.json'
    const directoryJSON = JSON.stringify({
      urls: [
        { name: '甲仓', url: './a.json' },
        { name: '乙仓', url: './b.json' },
        { name: '坏仓', url: './broken.json' },
        { name: '嵌套仓', url: './nested.json' }
      ]
    })
    const parsed = parseMultiRepoString(directoryJSON, rootBase)
    if (parsed.kind !== 'directory') throw new Error('expected directory')

    const { client, requested } = mockClient((url) => {
      const path = new URL(url).pathname
      switch (path) {
        case '/a.json':
          return {
            status: 200,
            body: '{"name":"甲仓内部名","sites":[{"key":"a","name":"站点A","type":1,"api":"https://cms-a.example.com/api.php/provide/vod/"}]}'
          }
        case '/b.json':
          return {
            status: 200,
            body: '{"name":"乙仓内部名","sites":[{"key":"b","name":"站点B","type":3,"api":"csp_B"}]}'
          }
        case '/broken.json':
          return { status: 500, body: 'server error' }
        case '/nested.json':
          return { status: 200, body: '{"urls":[{"name":"孙仓","url":"./nested-c.json"}]}' }
        case '/nested-c.json':
          return {
            status: 200,
            body: '{"name":"孙仓内部名","sites":[{"key":"c","name":"站点C","type":1,"api":"https://cms-c.example.com/api.php/provide/vod/"}]}'
          }
        default:
          throw new Error(`Unexpected request ${path}`)
      }
    })
    const loader = new MultiRepoLoader(client, { maxDepth: 3 })
    const nodes = await loader.loadChildren(parsed.directory, rootBase)
    expect(nodes).toHaveLength(4)

    expect(nodes[0].name).toBe('甲仓')
    expect(nodes[0].urlString).toBe('https://root.example.com/a.json')
    expect(nodes[0].content.kind).toBe('config')
    if (nodes[0].content.kind === 'config') {
      expect(nodes[0].content.config.sites[0].name).toBe('站点A')
    }

    expect(nodes[1].content.kind).toBe('config')
    if (nodes[1].content.kind === 'config') {
      expect(nodes[1].content.config.sites[0].compatibility.kind).toBe('androidSpider')
    }

    expect(nodes[2].content.kind).toBe('failed')
    if (nodes[2].content.kind === 'failed') {
      expect(nodes[2].content.message).toContain('500')
    }

    expect(nodes[3].content.kind).toBe('directory')
    expect(nodes[3].children).toHaveLength(1)
    expect(nodes[3].children[0].name).toBe('孙仓')
    expect(nodes[3].children[0].depth).toBe(2)
    if (nodes[3].children[0].content.kind === 'config') {
      expect(nodes[3].children[0].content.config.sites[0].name).toBe('站点C')
    }
    expect(requested).toHaveLength(5)
  })

  it('detects cycles, skips duplicates and enforces maxDepth', async () => {
    const rootBase = 'https://root.example.com/index.json'
    const cycleDoc = parseMultiRepoString('{"urls":[{"name":"A仓","url":"./a.json"}]}', rootBase)
    if (cycleDoc.kind !== 'directory') throw new Error('expected directory')
    const { client: cycleClient } = mockClient((url) => {
      if (url.endsWith('/a.json')) {
        return { status: 200, body: '{"urls":[{"name":"回到根","url":"./index.json"}]}' }
      }
      return { status: 200, body: '{}' }
    })
    const cycleNodes = await new MultiRepoLoader(cycleClient).loadChildren(
      cycleDoc.directory,
      rootBase
    )
    const rootNode = cycleNodes[0]
    expect(rootNode.content.kind).toBe('directory')
    const backNode = rootNode.children[0]
    expect(backNode.content.kind).toBe('failed')
    if (backNode.content.kind === 'failed') {
      expect(backNode.content.message).toContain('循环引用')
    }

    // depth limit
    const deepLoader = new MultiRepoLoader(
      {
        async send() {
          return {
            status: 200,
            body: encoder.encode('{"urls":[{"name":"下一层","url":"./next.json"}]}')
          }
        }
      },
      { maxDepth: 1 }
    )
    const depthDoc = parseMultiRepoString('{"urls":[{"name":"第一层","url":"./one.json"}]}', rootBase)
    if (depthDoc.kind !== 'directory') throw new Error('expected directory')
    const depthNodes = await deepLoader.loadChildren(depthDoc.directory, rootBase)
    const one = depthNodes[0].children[0]
    expect(one.content.kind).toBe('failed')
    if (one.content.kind === 'failed') {
      expect(one.content.message).toContain('最大深度')
    }
  })

  it('rejects file:// repos for remote roots and reports HTTP failures', async () => {
    const rootBase = 'https://root.example.com/index.json'
    const doc = parseMultiRepoString(
      '{"urls":[{"name":"本地仓","url":"file:///tmp/local.json"},{"name":"缺失","url":"./missing.json"}]}',
      rootBase
    )
    if (doc.kind !== 'directory') throw new Error('expected directory')
    const { client } = mockClient(() => ({ status: 404, body: 'missing' }))
    const loader = new MultiRepoLoader(client)
    const nodes = await loader.loadChildren(doc.directory, rootBase)
    expect(nodes[0].content.kind).toBe('failed')
    if (nodes[0].content.kind === 'failed') {
      expect(nodes[0].content.message).toContain('file://')
    }
    expect(nodes[1].content.kind).toBe('failed')
    if (nodes[1].content.kind === 'failed') {
      expect(nodes[1].content.message).toContain('404')
    }

    await expect(loader.fetchDocument('ftp://example.com/a.json')).rejects.toBeInstanceOf(
      MultiRepoConfigError
    )
  })

  it('loads local file:// multi-repo children through an injected host reader', async () => {
    const files: Record<string, string> = {
      '/tmp/macbox-local/index.json':
        '{"name":"本地多仓","urls":[{"name":"子仓","url":"./child.json"},{"name":"缺失仓","url":"./missing.json"}]}',
      '/tmp/macbox-local/child.json':
        '{"name":"本地子配置","sites":[{"key":"local1","name":"本地站点","type":3,"api":"https://local.example.com/","searchable":1,"quickSearch":1}]}'
    }
    const requested: string[] = []
    const loader = new MultiRepoLoader(
      mockClient(() => ({ status: 500, body: 'network should not be used' })).client,
      {
        allowFileURLs: true,
        readFileURL: async (url) => {
          requested.push(url.pathname)
          const content = files[url.pathname]
          if (content === undefined) {
            const error = new Error('ENOENT') as NodeJS.ErrnoException
            error.code = 'ENOENT'
            throw error
          }
          return encoder.encode(content)
        }
      }
    )
    const root = await loader.loadNode('file:///tmp/macbox-local/index.json')
    expect(root.content.kind).toBe('directory')
    expect(root.name).toBe('index')
    expect(root.children).toHaveLength(2)
    const child = root.children[0]
    expect(child.content.kind).toBe('config')
    if (child.content.kind === 'config') {
      expect(child.content.config.name).toBe('本地子配置')
      expect(child.content.config.sites[0].name).toBe('本地站点')
    }
    const missing = root.children[1]
    expect(missing.content.kind).toBe('failed')
    if (missing.content.kind === 'failed') {
      expect(missing.content.message).toContain('ENOENT')
    }
    expect(requested).toEqual([
      '/tmp/macbox-local/index.json',
      '/tmp/macbox-local/child.json',
      '/tmp/macbox-local/missing.json'
    ])
  })

  it('normalizes Unicode hosts and resolves relative children against the final redirect URL', async () => {
    const { client, requested } = mockClient((url) => {
      if (url === 'http://www.xn--sss604efuw.cc/tv') {
        return {
          status: 200,
          finalUrl: 'https://cdn.example.com/config/root',
          body: '{"name":"跳转多仓","urls":[{"name":"子仓","url":"./child"}]}'
        }
      }
      if (url === 'https://cdn.example.com/config/child') {
        return {
          status: 200,
          body: '{"sites":[{"key":"ok","name":"可选择站点","type":1,"api":"https://cms.example.com/api.php/provide/vod/"}]}'
        }
      }
      throw new Error(`Unexpected request ${url}`)
    })
    const root = await new MultiRepoLoader(client).loadNode('http://www.饭太硬.cc/tv')
    expect(root.urlString).toBe('https://cdn.example.com/config/root')
    expect(root.children[0].urlString).toBe('https://cdn.example.com/config/child')
    expect(root.children[0].content.kind).toBe('config')
    expect(requested).toEqual([
      'http://www.xn--sss604efuw.cc/tv',
      'https://cdn.example.com/config/child'
    ])
  })

  it('loads the preserved 49-site 饭太硬 image/base64 JSONC fixture through the full loader', async () => {
    const raw = readFileSync(
      new URL('./fixtures/real-fantaiying-49.json', import.meta.url),
      'utf8'
    )
    const { client, requested } = mockClient(() => ({ status: 200, body: imageWrappedConfig(raw) }))
    const root = await new MultiRepoLoader(client).loadNode('http://www.饭太硬.cc/tv')
    expect(root.content.kind).toBe('config')
    if (root.content.kind === 'config') {
      expect(root.content.config.sites).toHaveLength(49)
      const wogg = root.content.config.sites.find((site) => site.key === '玩偶')
      expect(wogg?.compatibility.kind).toBe('woggCloud')
    }
    expect(requested).toEqual(['http://www.xn--sss604efuw.cc/tv'])
  })
})
