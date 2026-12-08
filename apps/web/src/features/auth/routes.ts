export type LoginToken = { mode: 'invite' | 'reset'; value: string }
export type LoginRoute = { returnTo: string; token: LoginToken | null; error: '' | 'sso' | 'sso_link' }

const resourceId = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const workspacePath = new RegExp(`^/(?:(?:chat|plugins|business-systems|auto-skill|vision-processing|intent-recognition(?:/trigger-history)?)/?|c/${resourceId}|projects(?:/(?:pinned|${resourceId}))?/?|(?:tasks|experts|business-dashboards)(?:/${resourceId})?/?|library(?:/(?:sources|spaces|items)/${resourceId})?/?)?$`)

export function safeReturnTo(candidate: string | null): string {
  if (!candidate || /[\\#\u0000-\u001f\u007f]/.test(candidate)) return '/'
  const path = candidate.split('?')[0] ?? ''
  return workspacePath.test(path) ? candidate : '/'
}

export function isLoginPath(path: string): boolean {
  return path === '/login' || path === '/login/'
}

export function loginUrl(returnTo: string): string {
  return returnTo === '/' ? '/login' : '/login?' + new URLSearchParams({ returnTo })
}

export function readLoginRoute(pathname: string, search: string, hash = ''): LoginRoute {
  if (!isLoginPath(pathname)) return { returnTo: safeReturnTo(pathname + search), token: null, error: '' }
  const params = new URLSearchParams(search)
  const fragment = new URLSearchParams(hash.slice(1))
  const invite = [...params.getAll('invite'), ...fragment.getAll('invite')]
  const reset = [...params.getAll('reset'), ...fragment.getAll('reset')]
  const error = params.get('error')
  const token = invite.length === 1 && invite[0] && !reset.length ? { mode: 'invite' as const, value: invite[0] }
    : reset.length === 1 && reset[0] && !invite.length ? { mode: 'reset' as const, value: reset[0] } : null
  return {
    returnTo: safeReturnTo(params.get('returnTo')), token, error: error === 'sso' || error === 'sso_link' ? error : '',
  }
}
