import { describe, expect, it } from 'vitest'
import { assertLibraryProvider, bosReaderPolicy, libraryRuntime, readBosMounts, readBosSettings } from '../src/library-runtime.js'

const userId = '12345678-1234-4234-8234-123456789abd'
const another = '12345678-1234-4234-8234-123456789abe'

describe('library runtime data-source configuration', () => {
  it('keeps unconfigured storage optional and rejects partial credentials', () => {
    expect(readBosSettings({}, 'AGENT_LIBRARY_BOS')).toBeUndefined()
    expect(() => readBosSettings({ AGENT_LIBRARY_BOS_BUCKET: 'private-example' }, 'AGENT_LIBRARY_BOS'))
      .toThrow('AGENT_LIBRARY_BOS')
  })

  it('limits shared BOS credentials to explicitly approved platform users', () => {
    expect(() => bosReaderPolicy('')).toThrow('allowlist')
    expect(() => bosReaderPolicy('invalid/reader')).toThrow('allowlist')
    const authorized = bosReaderPolicy(userId)
    expect(authorized({ userId: another })).toBe(false)
    expect(authorized({ userId })).toBe(true)
  })

  it('keeps connector secrets and private storage mounts out of real Codex processes', () => {
    const env = { AGENT_LIBRARY_BOS_SECRET_ACCESS_KEY: 'synthetic-test-secret' }
    expect(() => assertLibraryProvider('codex', env)).toThrow('mock')
    expect(() => assertLibraryProvider('mock', env)).not.toThrow()
    expect(() => assertLibraryProvider('codex', { AGENT_LIBRARY_BLOB_DIR: '/enterprise/private' })).toThrow('mock')
    expect(() => assertLibraryProvider('codex', { AGENT_LIBRARY_ROOT: '/legacy/local' })).not.toThrow()
  })

  it('loads named mounts separately, each with its own reader allowlist', () => {
    const env = {
      AGENT_LIBRARY_BOS_MOUNTS: '[{"id":"quality","label":"质量归档"}]',
      AGENT_LIBRARY_BOS_QUALITY_ENDPOINT: 'https://bj.bcebos.com',
      AGENT_LIBRARY_BOS_QUALITY_BUCKET: 'quality-example',
      AGENT_LIBRARY_BOS_QUALITY_PREFIX: 'reports/',
      AGENT_LIBRARY_BOS_QUALITY_ACCESS_KEY_ID: 'example-key',
      AGENT_LIBRARY_BOS_QUALITY_SECRET_ACCESS_KEY: 'synthetic-secret',
      AGENT_LIBRARY_BOS_QUALITY_READER_IDS: userId,
    }
    const [mount] = readBosMounts(env)
    expect(mount).toMatchObject({ id: 'quality', label: '质量归档', options: { prefix: 'reports/' } })
    expect(mount?.options.authorize({ userId })).toBe(true)
    expect(mount?.options.authorize({ userId: another })).toBe(false)
    expect(libraryRuntime(env).connectors.map(({ kind }) => kind)).toEqual(['bos'])
    expect(() => readBosMounts({ ...env, AGENT_LIBRARY_BOS_MOUNTS: '[{"id":"default","label":"冲突"}]' }))
      .toThrow('AGENT_LIBRARY_BOS_MOUNTS')
    expect(() => libraryRuntime({
      ...env,
      AGENT_LIBRARY_NATIVE_BOS_ENDPOINT: 'https://bj.bcebos.com/',
      AGENT_LIBRARY_NATIVE_BOS_BUCKET: 'quality-example',
      AGENT_LIBRARY_NATIVE_BOS_PREFIX: 'reports/private/',
      AGENT_LIBRARY_NATIVE_BOS_ACCESS_KEY_ID: 'example-writer',
      AGENT_LIBRARY_NATIVE_BOS_SECRET_ACCESS_KEY: 'synthetic-writer-secret',
    })).toThrow('prefixes must be disjoint')
  })

  it('keeps pagination keys stable when configured and rejects malformed keys', () => {
    const sharedKey = Buffer.alloc(32, 7)
    expect(libraryRuntime({ AGENT_LIBRARY_CURSOR_KEY: sharedKey.toString('base64url') }).cursorKey).toEqual(sharedKey)
    expect(() => libraryRuntime({ AGENT_LIBRARY_CURSOR_KEY: 'unusable' })).toThrow('Invalid AGENT_LIBRARY_CURSOR_KEY')
  })
})
