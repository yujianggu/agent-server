import { describe, expect, it } from 'vitest'
import { readLoginRoute, safeReturnTo } from '../src/features/auth/routes'

describe('auth return routes', () => {
  it('retains application deep links and their query parameters', () => {
    expect(safeReturnTo('/plugins')).toBe('/plugins')
    expect(safeReturnTo('/projects/pinned?tab=files')).toBe('/projects/pinned?tab=files')
    expect(safeReturnTo('/tasks/00000000-0000-0000-0000-000000000000')).toBe('/tasks/00000000-0000-0000-0000-000000000000')
    expect(safeReturnTo('/business-systems?category=quality&system=inspection')).toBe('/business-systems?category=quality&system=inspection')
    expect(safeReturnTo('/c/00000000-0000-0000-0000-000000000000')).toBe('/c/00000000-0000-0000-0000-000000000000')
  })

  it.each([null, '//outside.example', '/\\outside.example', '/%2F%2Foutside.example', '/api/v1/home',
    '/login?returnTo=/', 'https://outside.example', '/abc/../projects', '/projects#secret'])('rejects %s', (candidate) => {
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
