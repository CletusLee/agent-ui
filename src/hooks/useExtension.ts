import { useStore } from '@/store'
import type { Extension } from '@/control/connections'

export function useExtension(key: Extension) {
  return useStore(
    (state) =>
      state.isEndpointActive &&
      !!state.connections
        .find((row) => row.id === state.activeId)
        ?.extensions?.includes(key)
  )
}
