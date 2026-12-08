import { describe, expect, it } from 'vitest'
import { readLoginRoute, safeReturnTo } from '../src/features/auth/routes'

describe('auth return routes', () => {
  it('retains application deep links and their query parameters', () => {
    expect(safeReturnTo('/plugins')).toBe('/plugins')
    expect(safeReturnTo('/auto-skill')).toBe('/auto-skill')
    expect(safeReturnTo('/vision-processing')).toBe('/vision-processing')
    expect(safeReturnTo('/intent-recognition')).toBe('/intent-recognition')
    expect(safeReturnTo('/intent-recognition/trigger-history')).toBe('/intent-recognition/trigger-history')
    expect(safeReturnTo('/projects/pinned?tab=files')).toBe('/projects/pinned?tab=files')
    expect(safeReturnTo('/tasks/00000000-0000-0000-0000-000000000000')).toBe('/tasks/00000000-0000-0000-0000-000000000000')
    expect(safeReturnTo('/business-systems?category=quality&system=inspection')).toBe('/business-systems?category=quality&system=inspection')
    expect(safeReturnTo('/business-dashboards')).toBe('/business-dashboards')
    expect(safeReturnTo('/business-dashboards/c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7'))
      .toBe('/business-dashboards/c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7')
    expect(safeReturnTo('/c/00000000-0000-0000-0000-000000000000')).toBe('/c/00000000-0000-0000-0000-000000000000')
  })

  it('keeps the selected chat project through login', () => {
    const url = '/chat?project=00000000-0000-0000-0000-000000000000'
    expect(safeReturnTo('/chat')).toBe('/chat')
    expect(safeReturnTo(url)).toBe(url)
    expect(readLoginRoute('/login', '?' + new URLSearchParams({ returnTo: url })).returnTo).toBe(url)
  })

  it.each([null, '//outside.example', '/\\outside.example', '/%2F%2Foutside.example', '/api/v1/home',
    '/login?returnTo=/', 'https://outside.example', '/abc/../projects', '/projects#secret',
    '/intent-recognition/unknown'])('rejects %s', (candidate) => {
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
