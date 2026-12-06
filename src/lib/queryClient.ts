import { QueryClient } from '@tanstack/react-query'
import { AuthRequiredError } from '../auth/errors'
import { ApiError, NetworkError } from '../providers/graph'

/**
 * In-memory cache for everything fetched from Google/Microsoft. It is never persisted:
 * closing the app discards all mail, events and tasks.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      refetchOnWindowFocus: true,
      // The Graph client already retries throttling/5xx; retry other failures once, but never
      // retry sign-in or client errors (they won't fix themselves). A lost connection is retried
      // for about 15 seconds (1+2+4+8 s): after a phone wakes the app up, the network is often
      // not ready yet, and the error is shown only if it is still failing then.
      retry: (count, error) => {
        if (error instanceof AuthRequiredError) return false
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false
        return count < (error instanceof NetworkError ? 4 : 1)
      },
    },
    mutations: { retry: false },
  },
})
