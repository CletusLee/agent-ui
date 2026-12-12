import { useState } from 'react'
import { useQueryState } from 'nuqs'
import { Activity, GitCompareArrows, Server } from 'lucide-react'
import { useStore } from '@/store'
import { ConnectPrompt, useConnections } from './ConnectionManager'
import Operations from './Operations'
import ConfigurationDiff from './ConfigurationDiff'
import Connections, { ConnectionHeader } from './Connections'

export default function ControlPlane() {
  const count = useStore((s) => s.connections.length)
  const { active } = useConnections()
  const [tab, setTab] = useQueryState('control_tab', { history: 'push' })
  const [importVersion, setImportVersion] = useState(0)
  const operations = tab === 'operations'
  const diff = tab === 'configuration-diff'
  const version = useStore((s) => s.authVersion)
  return (
    <main className="cp cp-page">
      <ConnectionHeader
        showFiles={!operations && !diff}
        imported={() => setImportVersion((v) => v + 1)}
      />
      <nav className="cp-tabs" aria-label="Control Plane">
        <button
          aria-current={!operations && !diff ? 'page' : undefined}
          onClick={() => void setTab(null)}
        >
          <Server />
          Connections <span>{count}</span>
        </button>
        <button
          aria-current={operations ? 'page' : undefined}
          onClick={() => void setTab('operations')}
        >
          <Activity />
          Operations
        </button>
        <button
          aria-current={diff ? 'page' : undefined}
          onClick={() => void setTab('configuration-diff')}
        >
          <GitCompareArrows />
          Configuration Diff
        </button>
      </nav>
      {diff ? (
        <ConfigurationDiff
          key={version}
          row={active?.checks.config?.ok ? active : undefined}
        />
      ) : operations ? (
        active?.checks.config?.ok ? (
          <Operations
            key={JSON.stringify([
              version,
              active.checks.config.config?.session_db_ids
            ])}
            row={active}
          />
        ) : (
          <ConnectPrompt />
        )
      ) : (
        <Connections key={importVersion} />
      )}
    </main>
  )
}
