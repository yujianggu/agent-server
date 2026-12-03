const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isMockProviderId(value: string | null, kind: 'thread' | 'turn') {
  const prefix = `mock-${kind}-`
  return value !== null && value.length === prefix.length + 36 && value.startsWith(prefix) && uuid.test(value.slice(prefix.length))
}
