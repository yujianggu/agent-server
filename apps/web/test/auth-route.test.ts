import { describe, expect, it } from 'vitest'
import { readLoginRoute, safeReturnTo } from '../src/features/auth/routes'

describe('auth return routes', () => {
  it('keeps an exact bigint expert link through login', () => {
    const url = '/experts/9223372036854775807?tab=bindings'
    expect(readLoginRoute('/login', '?' + new URLSearchParams({ returnTo: url })).returnTo).toBe(url)
    expect(safeReturnTo('/experts/9223372036854775808')).toBe('/')
    expect(safeReturnTo('/experts/7b91183a-8210-4ec1-8a57-ab2d59057b37')).toBe('/')
  })

  it('retains application deep links and their query parameters', () => {
    expect(safeReturnTo('/plugins')).toBe('/plugins')
    expect(safeReturnTo('/admin/dictionaries')).toBe('/admin/dictionaries')
    expect(safeReturnTo('/admin/market/sources')).toBe('/admin/market/sources')
    expect(safeReturnTo('/admin/work-directories')).toBe('/admin/work-directories')
    expect(safeReturnTo('/admin/projects')).toBe('/admin/projects')
    expect(safeReturnTo('/admin/projects/9223372036854775807')).toBe('/admin/projects/9223372036854775807')
    expect(safeReturnTo('/admin/settings/overview')).toBe('/admin/settings/overview')
    expect(safeReturnTo('/admin/overview')).toBe('/admin/overview')
    expect(safeReturnTo('/admin/skills/installations')).toBe('/admin/skills/installations')
    expect(safeReturnTo('/admin/skills/system')).toBe('/admin/skills/system')
    expect(safeReturnTo('/admin/skills/system/install')).toBe('/admin/skills/system/install')
    expect(safeReturnTo('/admin/skills/system/install/other')).toBe('/')
    expect(safeReturnTo('/admin/skills/overview')).toBe('/admin/skills/overview')
    expect(safeReturnTo('/admin/plugins')).toBe('/admin/plugins')
    expect(safeReturnTo('/admin/plugins/overview')).toBe('/admin/plugins/overview')
    for (const suffix of ['system', 'system/install', 'installations']) {
      const target = '/admin/plugins/' + suffix + '?page=2'
      expect(safeReturnTo(target)).toBe(target)
    }
    expect(safeReturnTo('/admin/plugins/system/files')).toBe('/')
    expect(safeReturnTo('/admin/plugins/sources')).toBe('/')
    expect(safeReturnTo('/admin/unknown')).toBe('/')
    expect(safeReturnTo('/auto-skill')).toBe('/auto-skill')
    expect(safeReturnTo('/vision-processing')).toBe('/vision-processing')
    expect(safeReturnTo('/intent-recognition')).toBe('/intent-recognition')
    expect(safeReturnTo('/intent-recognition/trigger-history')).toBe('/intent-recognition/trigger-history')
    expect(safeReturnTo('/projects/pinned?tab=files')).toBe('/projects/pinned?tab=files')
    expect(safeReturnTo('/projects/42?tab=files')).toBe('/projects/42?tab=files')
    expect(safeReturnTo('/tasks/00000000-0000-0000-0000-000000000000')).toBe('/tasks/00000000-0000-0000-0000-000000000000')
    expect(safeReturnTo('/business-systems?category=quality&system=inspection')).toBe('/business-systems?category=quality&system=inspection')
    expect(safeReturnTo('/business-dashboards')).toBe('/business-dashboards')
    expect(safeReturnTo('/business-dashboards/c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7'))
      .toBe('/business-dashboards/c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7')
    expect(safeReturnTo('/library/sources/9007199254740993?view=recent')).toBe('/library/sources/9007199254740993?view=recent')
    expect(safeReturnTo('/library/spaces/9223372036854775807')).toBe('/library/spaces/9223372036854775807')
    expect(safeReturnTo('/library/items/9223372036854775808')).toBe('/')
  })

  it('preserves canonical conversation links through login', () => {
    const url = '/c/9223372036854775807/?view=full'
    expect(readLoginRoute('/login', '?' + new URLSearchParams({ returnTo: url })).returnTo).toBe(url)
  })

  it('keeps the selected chat project through login', () => {
    const url = '/chat?project=42'
    expect(safeReturnTo('/chat')).toBe('/chat')
    expect(safeReturnTo(url)).toBe(url)
    expect(readLoginRoute('/login', '?' + new URLSearchParams({ returnTo: url })).returnTo).toBe(url)
  })

  it.each([null, '//outside.example', '/\\outside.example', '/%2F%2Foutside.example', '/api/v1/home',
    '/login?returnTo=/', 'https://outside.example', '/abc/../projects', '/projects#secret',
    '/intent-recognition/unknown', '/projects/00000000-0000-0000-0000-000000000000',
    '/c/00000000-0000-0000-0000-000000000000', '/c/01', '/c/9223372036854775808',
    '/projects/0', '/projects/01', '/admin/projects/9223372036854775808'])('rejects %s', (candidate) => {
    expect(safeReturnTo(candidate)).toBe('/')
  })

  it('keeps one-time tokens in component state and returns a safe login URL', () => {
    expect(readLoginRoute('/login', '?invite=one-time-token&returnTo=%2Fprojects')).toEqual({
      returnTo: '/projects', token: { mode: 'invite', value: 'one-time-token' }, error: '',
    })
    expect(readLoginRoute('/login', '?invite=one-time-token&reset=other-token').token).toBeNull()
    expect(readLoginRoute('/projects', '?invite=unexpected').token).toBeNull()
    expect(readLoginRoute('/login', '', '#reset=one-time-token').token).toEqual({ mode: 'reset', value: 'one-time-token' })
    expect(readLoginRoute('/login', '?invite=another-token', '#reset=one-time-token').token).toBeNull()
  })
})
