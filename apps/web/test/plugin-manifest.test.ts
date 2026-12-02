import { describe, expect, it } from 'vitest'
import { localPlugin, mcpPlugin, parseManifest } from '../src/features/plugins/plugin-manifest'

describe('local plugin entries', () => {
  it('imports the two public manifest fields as plain text', () => {
    expect(parseManifest('{"name":" My Tool ","description":" A tool ","endpoint":"https://bad.test"}'))
      .toEqual({ name: 'My Tool', summary: 'A tool' })
  })
  it.each(['{}', 'null', '[]', 'oops', '{"name":1,"description":"text"}'])('rejects malformed manifest %s', raw => {
    expect(() => parseManifest(raw)).toThrow()
  })
  it('rejects empty and oversized text', () => {
    expect(() => localPlugin(' ', 'example')).toThrow()
    expect(() => localPlugin('demo', 'a'.repeat(501))).toThrow()
  })
  it('validates a URL before saving an MCP entry', () => {
    expect(mcpPlugin('Work', 'https://example.com/mcp')).toMatchObject({ name: 'Work', endpoint: 'https://example.com/mcp' })
  })
  it.each(['javascript:alert(1)', '/mcp', 'https://u:pw@example.com'])('rejects unsafe endpoints %s', url => {
    expect(() => mcpPlugin('demo', url)).toThrow()
  })
})
