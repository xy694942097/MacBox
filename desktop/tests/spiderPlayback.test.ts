import { describe, expect, it } from 'vitest'
import {
  filterSpiderPlaybackHeaders,
  isSpiderMediaCandidate,
  mergeSpiderPlaybackHeaders,
  sanitizeSpiderPlaybackHeaders,
  spiderMediaFormat
} from '../src/main/spiderPlayback'

describe('Spider playback compatibility helpers', () => {
  it('keeps only non-credential media headers', () => {
    expect(filterSpiderPlaybackHeaders({
      'user-agent': ['Fixture UA'],
      referer: ' https://media.test/ ',
      origin: 'https://media.test',
      cookie: 'anonymous-cookie-must-not-cross',
      authorization: 'must-not-cross',
      'x-api-key': 'must-not-cross',
      accept: '*/*',
      'x-invalid': 'bad\r\nvalue'
    })).toEqual({
      'User-Agent': 'Fixture UA',
      Referer: 'https://media.test/',
      Origin: 'https://media.test',
      Accept: '*/*'
    })
  })

  it('accepts rule JSON headers but rejects credential or arbitrary fields', () => {
    expect(sanitizeSpiderPlaybackHeaders('{"Referer":"https://media.test/"}')).toEqual({
      Referer: 'https://media.test/'
    })
    expect(() => sanitizeSpiderPlaybackHeaders({ Cookie: 'must-not-cross' })).toThrow('不允许字段')
    expect(() => sanitizeSpiderPlaybackHeaders({ Authorization: 'must-not-cross' })).toThrow('不允许字段')
    expect(() => sanitizeSpiderPlaybackHeaders('not-json')).toThrow('有效 JSON')
  })

  it('drops non-credential browser metadata headers instead of failing playback', () => {
    // Regression: real spiders return a full browser header set including
    // Sec-Fetch-* metadata; those are not credentials and must not abort an
    // otherwise playable URL.
    expect(sanitizeSpiderPlaybackHeaders({
      'User-Agent': 'Mozilla/5.0',
      Accept: '*/*',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1'
    })).toEqual({ 'User-Agent': 'Mozilla/5.0', Accept: '*/*' })
    expect(() => sanitizeSpiderPlaybackHeaders({ 'X-Api-Key': 'must-not-cross' })).toThrow('不允许字段')
    expect(() => sanitizeSpiderPlaybackHeaders({ 'X-Auth-Token': 'must-not-cross' })).toThrow('不允许字段')
  })

  it('matches the Box/FongMi media URL shapes without treating HTML as video', () => {
    expect(isSpiderMediaCandidate('https://cdn.test/a/b.mp4?sign=redacted')).toBe(true)
    expect(isSpiderMediaCandidate('https://cdn.test/a/b.m3u8')).toBe(true)
    expect(isSpiderMediaCandidate('https://cdn.test/video/tos/item?id=1')).toBe(true)
    expect(isSpiderMediaCandidate('https://media.test/watch?id=1', 'text/html; charset=utf-8')).toBe(false)
    expect(isSpiderMediaCandidate('https://media.test/watch.html?id=1')).toBe(false)
    expect(isSpiderMediaCandidate('https://cdn.test/manifest', 'application/vnd.apple.mpegurl; charset=utf-8')).toBe(true)
    expect(spiderMediaFormat('https://cdn.test/manifest', 'application/x-mpegURL')).toEqual({ kind: 'm3u8' })
    expect(spiderMediaFormat('https://cdn.test/video/tos/item', 'video/mp4; charset=utf-8')).toEqual({ kind: 'mp4' })
  })

  it('replaces playback headers case-insensitively', () => {
    expect(mergeSpiderPlaybackHeaders(
      { referer: 'https://old.test/', Accept: 'old', Other: 'kept' },
      { Referer: 'https://media.test/', Accept: '*/*' }
    )).toEqual({ Other: 'kept', Referer: 'https://media.test/', Accept: '*/*' })
  })
})
