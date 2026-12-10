export function usernameFromDisplayName(displayName: string): string | null {
  const candidate = displayName.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(candidate) ? candidate : null
}
