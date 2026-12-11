export function normalizeUsername(value: string): string | null {
  const candidate = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(candidate) ? candidate : null
}
