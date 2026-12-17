import { businessDashboardPagePath, conversationIdFromPath, isExpertPagePath, isLibraryPagePath, projectIdSchema, taskPagePath } from '@agent-server/protocol'

export type LoginToken = { mode: 'invite' | 'reset'; value: string }
export type LoginRoute = { returnTo: string; token: LoginToken | null; error: '' | 'sso' | 'sso_link' | 'sso_unbound' }

const projectPath = /^\/(?:admin\/)?projects(?:\/([^/]+))?\/?$/
const workspacePath = /^\/(?:(?:chat|plugins|business-systems|auto-skill|vision-processing|intent-recognition(?:\/trigger-history)?)\/?|admin(?:\/plugins(?:\/overview)?|\/skills(?:\/(?:sources|overview|installations|system(?:\/install)?))?|\/(?:dictionaries|work-directories|market\/sources|settings\/overview|overview))?\/?|projects\/pinned\/?)?$/

export function safeReturnTo(candidate: string | null): string {
  if (!candidate || /[\\#\u0000-\u001f\u007f]/.test(candidate)) return '/'
  const path = candidate.split('?')[0] ?? ''
  if (conversationIdFromPath(path) || isExpertPagePath(path) || isLibraryPagePath(path) || businessDashboardPagePath(path) || taskPagePath(path)) return candidate
  const project = projectPath.exec(path)
  if (project && (!project[1] || projectIdSchema.safeParse(project[1]).success)) return candidate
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
    returnTo: safeReturnTo(params.get('returnTo')), token, error: error === 'sso' || error === 'sso_link' || error === 'sso_unbound' ? error : '',
  }
}

export function ssoErrorMessage(error: LoginRoute['error']): string {
  if (error === 'sso_unbound') return '此第三方账号尚未绑定。请用已有方式登录，再通过头像菜单的「设置」绑定账号。'
  if (error === 'sso_link') return '第三方账号绑定失败，请检查所选账号后重试。'
  return error === 'sso' ? '第三方登录验证失败，请重试。' : ''
}
