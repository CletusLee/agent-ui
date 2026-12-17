import { useState } from 'react'
import { useQueryState } from 'nuqs'
import { Activity, GitCompareArrows, History, Layers, Server, Users } from 'lucide-react'
import { useStore } from '@/store'
import { ConnectPrompt, useConnections } from './ConnectionManager'
import Operations from './Operations'
import ConfigurationDiff from './ConfigurationDiff'
import Connections, { ConnectionHeader } from './Connections'
import { useManaged } from '@/components/managed/ManagedContext'
import ManagedFleet from '@/components/managed/ManagedFleet'
import ManagedAccess from '@/components/managed/ManagedAccess'
import ManagedAudit from '@/components/managed/ManagedAudit'
import ManagedServices from '@/components/managed/ManagedServices'

export default function ControlPlane() {
  const { mode, session, activeRuntimeId, selectRuntime, onSessionExpired } = useManaged()
  const count = useStore((s) => s.connections.length)
  const { active } = useConnections()
  const [tab, setTab] = useQueryState('control_tab', { history: 'push' })
  const [importVersion, setImportVersion] = useState(0)

  const isManaged = mode === 'managed' && Boolean(session)
  const allowedNav = session?.allowedNav ?? []

  const operations = tab === 'operations'
  const diff = tab === 'configuration-diff'
  const access = isManaged && tab === 'access' && allowedNav.includes('access')
  const audit = isManaged && tab === 'audit' && allowedNav.includes('audit')
  const services = isManaged && tab === 'services' && allowedNav.includes('services')
  const isPrimaryTab = !operations && !diff && !access && !audit && !services
  const version = useStore((s) => s.authVersion)

  return (
    <main className="cp cp-page">
      {!isManaged && (
        <ConnectionHeader
          showFiles={isPrimaryTab}
          imported={() => setImportVersion((v) => v + 1)}
        />
      )}
      <nav className="cp-tabs" aria-label="Control Plane">
        <button
          aria-current={isPrimaryTab ? 'page' : undefined}
          onClick={() => void setTab(null)}
        >
          <Server />
          {isManaged ? 'AgentOS 管理' : 'Connections'} <span>{count}</span>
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
        {isManaged && allowedNav.includes('access') && (
          <button
            aria-current={access ? 'page' : undefined}
            onClick={() => void setTab('access')}
          >
            <Users />
            帳號與權限
          </button>
        )}
        {isManaged && allowedNav.includes('audit') && (
          <button
            aria-current={audit ? 'page' : undefined}
            onClick={() => void setTab('audit')}
          >
            <History />
            操作紀錄
          </button>
        )}
        {isManaged && allowedNav.includes('services') && (
          <button
            aria-current={services ? 'page' : undefined}
            onClick={() => void setTab('services')}
          >
            <Layers />
            服務設定
          </button>
        )}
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
      ) : access && session ? (
        <ManagedAccess session={session} onSessionExpired={onSessionExpired} />
      ) : audit && session ? (
        <ManagedAudit
          isPlatformAdmin={session.isPlatformAdmin}
          onSessionExpired={onSessionExpired}
        />
      ) : services ? (
        <ManagedServices onSessionExpired={onSessionExpired} />
      ) : isManaged && session ? (
        <ManagedFleet
          isPlatformAdmin={session.isPlatformAdmin}
          activeRuntimeId={activeRuntimeId}
          onSelectRuntime={selectRuntime}
          onSessionExpired={onSessionExpired}
        />
      ) : (
        <Connections key={importVersion} />
      )}
    </main>
  )
}
