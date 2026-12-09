import type { KeyboardEvent, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

type ObserveTab<T extends string> = { id: T; label: string; Icon: LucideIcon }

export function ObserveTabs<T extends string>({
  id,
  label,
  tabs,
  selected,
  onSelect
}: {
  id: string
  label: string
  tabs: ReadonlyArray<ObserveTab<T>>
  selected: T
  onSelect: (value: T) => void
}) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex((tab) => tab.id === selected)
    const lastIndex = tabs.length - 1
    const destinations: Record<string, number | undefined> = {
      ArrowLeft: index <= 0 ? lastIndex : index - 1,
      ArrowRight: index === lastIndex ? 0 : index + 1,
      Home: 0,
      End: lastIndex
    }
    const nextIndex = destinations[event.key]
    if (nextIndex === undefined) return

    event.preventDefault()
    const tab = tabs[nextIndex]
    onSelect(tab.id)
    event.currentTarget.querySelectorAll('button')[nextIndex]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={move}
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-5 border-b border-border"
    >
      {tabs.map(({ id: value, label: tabLabel, Icon }) => (
        <button
          key={value}
          id={`${id}-${value}-tab`}
          type="button"
          role="tab"
          aria-controls={`${id}-${value}-panel`}
          aria-selected={selected === value}
          tabIndex={selected === value ? 0 : -1}
          onClick={() => onSelect(value)}
          className="inline-flex min-h-10 items-center gap-2 border-b-2 border-transparent px-1 text-sm font-semibold text-muted hover:text-brand aria-selected:border-brand aria-selected:text-brand"
        >
          <Icon className="size-4" aria-hidden="true" />
          {tabLabel}
        </button>
      ))}
    </div>
  )
}

export function ObserveTabPanel({ id, value, active, children }: {
  id: string
  value: string
  active: boolean
  children: ReactNode
}) {
  return (
    <div
      id={`${id}-${value}-panel`}
      role="tabpanel"
      aria-labelledby={`${id}-${value}-tab`}
      hidden={!active}
    >
      {active && children}
    </div>
  )
}
