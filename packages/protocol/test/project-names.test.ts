import { describe, expect, it } from 'vitest'
import { createProjectSchema } from '../src/index.js'

const create = (name: string) => createProjectSchema.safeParse({ name, description: '研发项目', icon: 'folder' })

describe('project directory names', () => {
  it('trims and normalizes the stored name while preserving case, internal spaces and punctuation', () => {
    const result = create('  研发 Cafe\u0301 (V2.1)_🚀-beta  ')
    expect(result.success && result.data.name).toBe('研发 Café (V2.1)_🚀-beta')
    for (const name of ['.config', 'COM10', 'console', '研发'.repeat(40)]) {
      expect(create(name).success).toBe(true)
    }
  })

  it.each([
    '', '   ', 'a'.repeat(81), '.', '..', '../组', '组/二', '组\\二', 'C:研发', 'QA?', 'A*B',
    '组|二', '组<二', '组>二', '"组"', 'A\u0000B', '\t研发', '研发\n', 'A\u007fB', 'A\udc00B',
    '研发.', '研发. ', 'CON', 'pRn', 'aux.log', 'NUL.tar.gz', 'LPT9', 'COM1', 'com².log', 'NUL .txt',
  ])('rejects invalid single directory name %j', (name) => {
    const result = create(name)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['name'])
  })
})
