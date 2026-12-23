import { describe, expect, it } from 'vitest'
import { CMSError, formatCMSError, type CMSErrorCode } from '../src/core/cmsModels'
import { SourceError, formatSourceError, type SourceErrorCode } from '../src/core/sourceError'

describe('SourceError CMS compatibility', () => {
  it('shares one implementation and preserves construction, instanceof and messages', () => {
    expect(CMSError).toBe(SourceError)
    expect(formatCMSError).toBe(formatSourceError)

    const legacyCode: CMSErrorCode = 'httpStatus'
    const code: SourceErrorCode = legacyCode
    const legacyError = new CMSError(code, 503)
    const sourceError = new SourceError('invalidKeyword')

    expect(legacyError).toBeInstanceOf(Error)
    expect(legacyError).toBeInstanceOf(SourceError)
    expect(sourceError).toBeInstanceOf(CMSError)
    expect(legacyError.name).toBe('CMSError')
    expect(sourceError.name).toBe('CMSError')
    expect(legacyError.code).toBe(legacyCode)
    expect(legacyError.detail).toBe(503)
    expect(legacyError.message).toBe('服务器返回 HTTP 503')
    expect(sourceError.message).toBe('请输入搜索关键词')
    expect(formatSourceError('invalidVideoID')).toBe(formatCMSError('invalidVideoID'))
  })
})
