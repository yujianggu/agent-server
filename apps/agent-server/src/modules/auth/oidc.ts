import { ServiceError } from '../../service-error.js'

export type OidcIdentity = {
  issuer: string
  subject: string
  email?: string
  displayName?: string
}

export interface OidcLogin {
  begin(returnTo: string, linkingSessionId?: string): Promise<{ authorizationUrl: string; flowCredential: string }>
  complete(callbackUrl: URL, flowCredential: string): Promise<OidcIdentity & { returnTo: string; linkingSessionId?: string }>
}

export class OidcLoginError extends ServiceError {
  constructor(code: 'OIDC_CALLBACK_INVALID' | 'OIDC_PROVIDER_UNAVAILABLE') {
    super(code, code === 'OIDC_CALLBACK_INVALID' ? 400 : 503)
  }
}

const returnBase = 'https://local.invalid'

export function safeOidcReturnTo(value: string): string {
  if (value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(value)) return '/'
  const url = new URL(value, returnBase)
  if (url.origin !== returnBase || url.pathname.startsWith('//')) return '/'
  return url.pathname + url.search + url.hash
}
