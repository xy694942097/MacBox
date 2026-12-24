import * as readline from 'node:readline'

const output = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const pending = new Map()
const MANY_REQUESTS = 20

const resultFor = (operation, content) => {
  const method = operation.method
  if (method === 'home') return JSON.stringify({ class: [{ type_id: 'movie', type_name: content || '电影' }] })
  if (method === 'homeVod' || method === 'category') {
    return JSON.stringify({ list: [{ vod_id: 'fixture-1', vod_name: '独立进程 Fixture' }] })
  }
  if (method === 'search') {
    return JSON.stringify({ list: [{ vod_id: 'fixture-1', vod_name: `搜索:${operation.args[0]}` }] })
  }
  if (method === 'detail') {
    return JSON.stringify({
      list: [{
        vod_id: operation.args[0][0],
        vod_name: '独立进程 Fixture',
        vod_play_from: 'fixture',
        vod_play_url: '第一集$https://media.example.com/index.m3u8'
      }]
    })
  }
  if (method === 'play') {
    return JSON.stringify({ parse: 0, url: operation.args[1] })
  }
  return '{}'
}

const singleRequest = (message, id, method, url, extra = {}) => {
  pending.set(id, message)
  output({ type: 'httpRequest', id, method, url, headers: { Accept: 'text/plain' }, ...extra })
}

for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  if (message.type === 'invoke') {
    if (message.className === 'Bili') {
      output({ type: 'result', id: 'operation', value: resultFor(message, message.ext) })
      continue
    }
    if (message.ext === 'hang') continue
    if (message.ext === 'many-requests') {
      for (let index = 0; index < MANY_REQUESTS; index += 1) {
        singleRequest(message, `many-${index}`, 'GET', `https://example.com/page${index}.txt`)
      }
      continue
    }
    if (message.ext === 'network' || message.ext === 'private-network' || message.ext === 'redirect-post') {
      singleRequest(
        message,
        'network-1',
        message.ext === 'redirect-post' ? 'POST' : 'GET',
        message.ext === 'private-network' ? 'http://127.0.0.1/private' : `https://example.com/${message.ext === 'redirect-post' ? 'start' : 'category.txt'}`,
        message.ext === 'redirect-post' ? { 'Content-Type': 'text/plain', bodyBase64: Buffer.from('fixture-body').toString('base64') } : {}
      )
      continue
    }
    output({ type: 'result', id: 'operation', value: resultFor(message, '') })
  } else if (message.type === 'httpResponse') {
    const operation = pending.get(message.id)
    pending.delete(message.id)
    if (!operation) continue
    if (!message.ok) {
      output({ type: 'result', id: 'operation', error: message.error })
      continue
    }
    const content = Buffer.from(message.bodyBase64, 'base64').toString('utf8')
    if (operation.ext === 'many-requests') {
      const remaining = pending.size
      if (remaining === 0) {
        output({ type: 'result', id: 'operation', value: resultFor(operation, 'many-requests-complete') })
      }
    } else {
      output({ type: 'result', id: 'operation', value: resultFor(operation, content) })
    }
  }
}
