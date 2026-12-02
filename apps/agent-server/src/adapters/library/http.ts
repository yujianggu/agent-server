import { ServiceError } from '../../service-error.js'

export const maxLibraryTextBytes = 32 * 1024

export const unavailable = () => new ServiceError('LIBRARY_SOURCE_UNAVAILABLE', 502)
export const tooLarge = () => new ServiceError('LIBRARY_CONTENT_TOO_LARGE', 413)

export async function vendorRequest(fetcher: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000) })
  } catch {
    throw unavailable()
  }
}

export function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => {})
}

export function assertVendorSuccess(response: Response): void {
  if (response.ok) return
  discardBody(response)
  if (response.status === 401 || response.status === 403) throw new ServiceError('FORBIDDEN', 403)
  if (response.status === 404) throw new ServiceError('NOT_FOUND', 404)
  throw unavailable()
}

export async function boundedBytes(response: Response, allowance: number): Promise<Uint8Array> {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null && Number(contentLength) > allowance) {
    discardBody(response)
    throw tooLarge()
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      length += item.value.length
      if (length > allowance) {
        void reader.cancel().catch(() => {})
        throw tooLarge()
      }
      chunks.push(item.value)
    }
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw unavailable()
  } finally {
    reader.releaseLock()
  }
  return new Uint8Array(Buffer.concat(chunks, length))
}

export async function boundedJson(response: Response, allowance: number): Promise<unknown> {
  const bytes = await boundedBytes(response, allowance)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
  } catch {
    throw unavailable()
  }
}
