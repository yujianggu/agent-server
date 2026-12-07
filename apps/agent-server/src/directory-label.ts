export function directoryLabel(name: string | null, fallback: string) {
  // Preserve display punctuation and internal spaces. Exclude separators, controls,
  // and names reserved by the private ownership markers and staging directories.
  const clean = (name ?? '').normalize('NFC').replace(/[\/\\:\p{Cc}\p{Cf}]/gu, '_').trim()
  if (!clean || clean === '.' || clean === '..') return fallback
  const visible = /^\.(?:id-|user-|new-)/iu.test(clean) ? '_' + clean : clean
  let bytes = 0
  let value = ''
  for (const char of visible) {
    bytes += Buffer.byteLength(char)
    if (bytes > 240) break
    value += char
  }
  return value
}
