import { afterEach, describe, expect, it, vi } from 'vitest'
import { advanceSessionRevision, ApiError, authenticationRequiredEvent, setSessionContext, watchAuthentication } from '../src/api/client'
import { openEventStream } from '../src/api/stream'

afterEach(() => {
  setSessionContext(null)
  vi.unstubAllGlobals()
})

function watchEvents() {
  const browser = new EventTarget()
  const events = vi.fn()
  browser.addEventListener(authenticationRequiredEvent, events)
  vi.stubGlobal('window', browser)
  return events
}

describe('workspace session invalidation', () => {
  it('ignores ordinary access denial, but refreshes when current workspace access is lost', () => {
    const events = watchEvents()
    const observe = watchAuthentication()
    observe(new ApiError(403, 'FORBIDDEN', 'Denied'))
    expect(events).not.toHaveBeenCalled()
    observe(new ApiError(403, 'AUTH_WORKSPACE_REQUIRED', 'Choose a workspace'))
    expect(events).toHaveBeenCalledOnce()
  })

  it('refreshes the session when shared cookies changed between tabs', () => {
    const events = watchEvents()
    const observe = watchAuthentication()
    observe(new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Retry the operation'))
    expect(events).not.toHaveBeenCalled()
    observe(new ApiError(409, 'AUTH_CONTEXT_CHANGED', 'Refresh sign-in context'))
    expect(events).toHaveBeenCalledOnce()
  })

  it('treats old and aborted requests as unrelated to the active session', () => {
    const events = watchEvents()
    const obsolete = watchAuthentication()
    advanceSessionRevision()
    const controller = new AbortController()
    const aborted = watchAuthentication(controller.signal)
    const current = watchAuthentication()
    controller.abort()
    const unauthorized = new ApiError(401, 'AUTH_REQUIRED', 'Login required')
    obsolete(unauthorized)
    aborted(unauthorized)
    expect(events).not.toHaveBeenCalled()
    current(unauthorized)
    expect(events).toHaveBeenCalledOnce()
  })

  it('reports the unauthorized status returned when reconnecting the event stream', async () => {
    const events = watchEvents()
    const response = Response.json({
      error: { code: 'AUTH_REQUIRED', message: 'Login required', requestId: 'test' },
    }, { status: 401 })
    setSessionContext('original-context')
    const reconnect = vi.fn<typeof fetch>().mockResolvedValue(response)
    await expect(openEventStream('conversation', 3, new AbortController().signal, reconnect))
      .rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(events).toHaveBeenCalledOnce()
    expect(new Headers(reconnect.mock.calls[0]?.[1]?.headers).get('X-Agent-Session-Context')).toBe('original-context')
  })
})
