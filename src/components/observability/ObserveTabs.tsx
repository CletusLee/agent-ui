import type { KeyboardEvent, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import styles from './observe.module.css'

type ObserveTab<T extends string> = { id: T; label: string; Icon: LucideIcon; unavailable?: string }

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
  const enabled = tabs.filter((tab) => !tab.unavailable)
  const active = enabled.find((tab) => tab.id === selected)
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
    const index = Array.from(buttons).findIndex((button) => button === event.target)
    const lastIndex = enabled.length - 1
    const destinations: Record<string, number | undefined> = {
      ArrowLeft: index <= 0 ? lastIndex : index - 1,
      ArrowRight: index === lastIndex ? 0 : index + 1,
      Home: 0,
      End: lastIndex
    }
    const nextIndex = destinations[event.key]
    if (nextIndex === undefined || !enabled[nextIndex]) return

    event.preventDefault()
    const tab = enabled[nextIndex]
    onSelect(tab.id)
    buttons[nextIndex]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={move}
      className={`${styles.workspaceTabs} flex min-w-0 flex-wrap items-center border-b border-border`}
    >
      {tabs.map(({ id: value, label: tabLabel, Icon, unavailable }) => (
        <button
          key={value}
          id={`${id}-${value}-tab`}
          type="button"
          role="tab"
          aria-controls={`${id}-${value}-panel`}
          aria-selected={active?.id === value}
          disabled={!!unavailable}
          title={unavailable}
          tabIndex={(active ?? enabled[0])?.id === value ? 0 : -1}
          onClick={() => onSelect(value)}
          className="inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-0.5 text-[13px] font-semibold text-muted hover:text-brand aria-selected:border-brand aria-selected:text-brand disabled:opacity-50 sm:px-1 sm:text-sm"
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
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
      className={styles.panel}
    >
      {active && children}
    </div>
  )
}
