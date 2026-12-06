import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NETWORK_GRACE_MS, useStatus } from './store'

const error = (id: string) => useStatus.getState().accounts[id]?.error

describe('account errors', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows a connection error only if the account does not work again in time', () => {
    const s = useStatus.getState()
    s.reportError('a', 'network', 'offline')
    expect(error('a')).toBeUndefined()
    vi.advanceTimersByTime(NETWORK_GRACE_MS / 2)
    s.reportSuccess('a')
    vi.advanceTimersByTime(NETWORK_GRACE_MS)
    expect(error('a')).toBeUndefined()

    s.reportError('b', 'network', 'offline')
    vi.advanceTimersByTime(NETWORK_GRACE_MS / 2)
    s.reportError('b', 'network', 'still offline')
    vi.advanceTimersByTime(NETWORK_GRACE_MS / 2)
    expect(error('b')?.kind).toBe('network')
  })

  it('shows other errors at once', () => {
    useStatus.getState().reportError('c', 'auth', 'sign in')
    expect(error('c')?.kind).toBe('auth')
  })
})
