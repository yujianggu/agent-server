import { afterEach, expect, test, vi } from 'vitest'
import { workDirectoryApi } from '../src/features/admin/work-directories-api'
import { ApiError, errorText } from '../src/api/client'

afterEach(() => vi.unstubAllGlobals())

test('uses row ids for changes and dictionary codes as editable data', async () => {
  const secondId = '9007199254740993'
  const list = {
    items: [
      { id: '1', dirTypeCode: 'logs', name: '日志', directoryPath: 'runtime/logs-a' },
      { id: secondId, dirTypeCode: 'logs', name: '日志', directoryPath: 'runtime/logs-b' },
    ],
    types: [{ code: 'logs', name: '日志' }, { code: 'archive', name: '归档' }],
  }
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
    Response.json({ success: true, data: list }))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  expect(await workDirectoryApi.list(signal)).toEqual(list)
  await workDirectoryApi.create('logs', 'runtime/logs-b')
  await workDirectoryApi.update(secondId, 'archive', 'archive/logs')
  await workDirectoryApi.remove(secondId)
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/admin/work-directories', expect.objectContaining({ signal }))
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/admin/work-directories', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ dirTypeCode: 'logs', directoryPath: 'runtime/logs-b' }),
  }))
  expect(fetch).toHaveBeenNthCalledWith(3, '/api/v1/admin/work-directories/' + secondId, expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ dirTypeCode: 'archive', directoryPath: 'archive/logs' }),
  }))
  expect(fetch).toHaveBeenNthCalledWith(4, '/api/v1/admin/work-directories/' + secondId, expect.objectContaining({ method: 'DELETE' }))
})

test('reports when a directory type is unavailable or referenced', () => {
  expect(errorText(new ApiError(409, 'DICTIONARY_VALUE_IN_USE', 'Conflict'))).toContain('工作目录')
  expect(errorText(new ApiError(400, 'WORK_DIRECTORY_TYPE_INVALID', 'Bad request'))).toContain('sys_server_dir_type')
})
