import { createHash } from 'node:crypto'

export function pathPart(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) ? value : `~${createHash('sha256').update(value).digest('base64url')}`
}
