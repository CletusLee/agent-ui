import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '@/store'
import { parseViews, storageKey, type SavedView } from './conditions'

type Library = { items: SavedView[]; warning?: string }
const temporary =
  'Browser storage is unavailable or full. Changes are kept only in this tab.'
function read(): Library {
  let raw
  try {
    raw = localStorage.getItem(storageKey)
  } catch {
    return { items: [], warning: temporary }
  }
  if (raw === null) return { items: [] }
  try {
    return { items: parseViews(raw) }
  } catch {
    return {
      items: [],
      warning:
        'Saved views are damaged or use an unsupported version. The original data is untouched. Changes are kept only in this tab.'
    }
  }
}

// This storage is intentionally separate from connection profiles and their export.
export function useLocalViews() {
  const [library, setLibrary] = useState<Library>({ items: [] })
  const current = useRef(library)
  function publish(data: Library) {
    current.current = data
    setLibrary(data)
  }
  const write = useCallback((items: SavedView[]) => {
    const { warning } = current.current
    if (warning) {
      publish({ items, warning })
      return
    }
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ version: 1, views: items })
      )
      publish({ items })
    } catch {
      publish({ items, warning: temporary })
    }
  }, [])
  useEffect(() => {
    publish(read())
    const unsubscribe = useStore.subscribe((state, prior) => {
      if (!prior.hydrated || prior.connections === state.connections) return
      const dropped = prior.connections.filter(
        (row) =>
          !state.connections.some(
            (next) => next.id === row.id && next.baseUrl === row.baseUrl
          )
      )
      if (!dropped.length) return
      const before = current.current.items
      const kept = before.filter(
        (v) => !dropped.some((c) => c.id === v.connectionId)
      )
      if (before.length !== kept.length) write(kept)
    })
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey && !current.current.warning) publish(read())
    }
    window.addEventListener('storage', sync)
    return () => {
      unsubscribe()
      window.removeEventListener('storage', sync)
    }
  }, [write])
  return { ...library, write }
}
