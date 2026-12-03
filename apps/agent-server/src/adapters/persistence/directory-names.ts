import { caseFold } from 'unicode-case-folding'

export function directoryNameKey(name: string): string {
  return caseFold(name.trim().normalize('NFD')).normalize('NFC')
}
