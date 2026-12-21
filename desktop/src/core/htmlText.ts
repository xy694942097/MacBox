/**
 * HTML-to-text helper for Apple CMS fields containing markup, entities or
 * CDATA. Ported from MacBoxCore/HTMLText.swift.
 */

const NAMED_ENTITIES: Array<[string, string]> = [
  ['&nbsp;', ' '],
  ['&amp;', '&'],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&#39;', "'"],
  ['&apos;', "'"],
  ['&hellip;', '…'],
  ['&mdash;', '—'],
  ['&ndash;', '–'],
  ['&ldquo;', '“'],
  ['&rdquo;', '”']
]

function decodeEntities(input: string): string {
  let text = input
  for (const [entity, replacement] of NAMED_ENTITIES) {
    text = text.replace(new RegExp(entity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), replacement)
  }
  if (!text.includes('&#')) return text
  text = text.replace(/&#(x?[0-9a-fA-F]+);/g, (match, raw: string) => {
    const codePoint = raw.toLowerCase().startsWith('x')
      ? Number.parseInt(raw.slice(1), 16)
      : Number.parseInt(raw, 10)
    if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match
    try {
      return String.fromCodePoint(codePoint)
    } catch {
      return match
    }
  })
  return text
}

export function htmlToPlain(raw: string, preservingLineBreaks = false): string {
  let text = raw.trim()
  if (text === '') return ''
  if (text.startsWith('<![CDATA[') && text.endsWith(']]>')) {
    text = text.slice(9, -3)
  }
  if (preservingLineBreaks) {
    text = text.replace(/<\/p\s*>\s*<br\s*\/?>/gi, '\n')
    text = text.replace(/<\/p\s*>\s*<p[^>]*>/gi, '\n')
    text = text.replace(/<br\s*\/?>/gi, '\n')
    text = text.replace(/<\/p\s*>/gi, '\n')
    text = text.replace(/<p[^>]*>/gi, '')
  } else {
    text = text.replace(/<[^>]+>/g, '')
  }
  text = text.replace(/<[^>]+>/g, '')
  text = decodeEntities(text)
  if (preservingLineBreaks) {
    text = text.replace(/[ \t]+\n/g, '\n')
    text = text.replace(/\n{3,}/g, '\n\n')
  } else {
    text = text.replace(/\s+/g, ' ')
  }
  return text.trim()
}
