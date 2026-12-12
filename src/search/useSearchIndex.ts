import { useLayoutEffect } from 'react'
import {
  createStore,
  useStore as useDirectoryState,
  type StoreApi
} from 'zustand'
import { useStore } from '@/store'
import {
  project,
  emptyDirectory,
  isRecordKind,
  publish,
  switchDatabase,
  remember,
  type Directory,
  type Destination,
  type IndexInput,
  type Kind,
  type Status
} from './directory'

export type { SearchItem } from './directory'
export { modelCatalogId } from './directory'

// The workspace scope is a new object even when two profiles have the same URL.
const directories = new WeakMap<AbortController, StoreApi<Directory>>()
function directory(owner: AbortController) {
  const existing = directories.get(owner)
  if (existing) return existing
  const store = createStore<Directory>(() => emptyDirectory)
  directories.set(owner, store)
  owner.signal.addEventListener(
    'abort',
    () => {
      store.setState(emptyDirectory, true)
      directories.delete(owner)
    },
    { once: true }
  )
  return store
}

export function useSearchDatabase(db?: string | null) {
  const owner = useStore((s) => s.scope)
  useLayoutEffect(() => {
    if (owner.signal.aborted || db === undefined) return
    directory(owner).setState(
      (dir) => switchDatabase(dir, db || undefined),
      true
    )
  }, [owner, db])
}

export function useSearchIndex(
  type: Kind,
  items: readonly IndexInput[],
  {
    db,
    status,
    currentId
  }: { db?: string | null; status: Status; currentId?: string | null }
) {
  const owner = useStore((s) => s.scope)
  const token = useStore((s) => s.authToken)
  const active = useStore((s) => s.isEndpointActive)
  const database = db || undefined
  // Array identity can change on every parent render. Keep only a projection in the effect.
  const payload = JSON.stringify(
    status === 'ready' ? project(type, items, database, token) : []
  )
  useLayoutEffect(() => {
    if (!active || owner.signal.aborted || status === 'idle') return
    directory(owner).setState((dir) => {
      const current = isRecordKind(type) ? switchDatabase(dir, database) : dir
      return publish(current, type, status, JSON.parse(payload), currentId)
    }, true)
  }, [owner, active, type, payload, currentId, database, status])
}

export function useDirectory() {
  const owner = useStore((s) => s.scope)
  const store = directory(owner)
  const data = useDirectoryState(store)
  return {
    data,
    visit: (item: Destination) => {
      if (!owner.signal.aborted)
        store.setState((dir) => remember(dir, item), true)
    }
  }
}
