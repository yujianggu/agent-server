export const feishuCallbackPath = '/api/v1/library/feishu/callback'

export type FeishuOAuthConfig = {
  clientId: string
  clientSecret: string
  tenantKey: string
  encryptionKey: Buffer
  redirectUri: string
  scopes: string[]
}

export function feishuOAuthConfig(env: NodeJS.ProcessEnv, publicOrigin?: string): FeishuOAuthConfig | undefined {
  const {
    AGENT_FEISHU_APP_ID: clientId,
    AGENT_FEISHU_APP_SECRET: clientSecret,
    AGENT_FEISHU_TENANT_KEY: tenantKey,
    AGENT_FEISHU_TOKEN_KEY: encodedKey,
    AGENT_FEISHU_SCOPES: configuredScopes,
  } = env
  if (![clientId, clientSecret, tenantKey, encodedKey, configuredScopes].some(Boolean)) return undefined
  if (!clientId || !/^cli_[A-Za-z0-9]+$/.test(clientId) || !clientSecret?.trim()
    || !tenantKey || !/^[A-Za-z0-9_-]{1,128}$/.test(tenantKey)
    || !encodedKey || !/^[A-Za-z0-9_-]{43}$/.test(encodedKey)) throw new Error('Invalid Feishu OAuth configuration')
  const origin = publicOrigin ? new URL(publicOrigin) : undefined
  if (!origin || origin.protocol !== 'https:' || origin.origin !== publicOrigin) {
    throw new Error('Feishu OAuth requires the managed HTTPS origin')
  }
  const encryptionKey = Buffer.from(encodedKey, 'base64url')
  if (encryptionKey.length !== 32 || encryptionKey.toString('base64url') !== encodedKey) {
    throw new Error('Invalid Feishu OAuth encryption key')
  }
  const scopes = [...new Set((configuredScopes || 'docx:document:readonly bitable:app:readonly')
    .trim().split(/\s+/).concat('offline_access'))]
  if (scopes.length > 50 || scopes.some(scope => !/^[a-z0-9_:.-]{1,128}$/.test(scope))) {
    throw new Error('Invalid Feishu OAuth scopes')
  }
  return { clientId, clientSecret, tenantKey, encryptionKey, redirectUri: new URL(feishuCallbackPath, origin).href, scopes }
}
