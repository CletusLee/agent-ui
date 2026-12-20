import { useState } from 'react'
import { useQueryState } from 'nuqs'
import {
  Activity,
  Building2,
  FileCode2,
  GitCompareArrows,
  History,
  Layers,
  Server,
  Users
} from 'lucide-react'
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
import ManagedTenantsServices from '@/components/managed/ManagedTenantsServices'
import ManagedConfigManagement from '@/components/managed/ManagedConfigManagement'
import type { ManagedSession } from '@/components/managed/api'

function ModeBadge({
  label,
  value,
  tone = 'neutral'
}: {
  label: string
  value: string
  tone?: 'neutral' | 'blue' | 'amber' | 'green'
}) {
  const toneClass =
    tone === 'blue'
      ? 'border-[#b9cdf5] bg-[#eef3fe] text-[#1e4099]'
      : tone === 'amber'
        ? 'border-[#ead39c] bg-[#fdf7e7] text-[#8a5d00]'
        : tone === 'green'
          ? 'border-[#b7e1c9] bg-[#eef8f2] text-[#1b6b3f]'
          : 'border-[#d6dfe8] bg-white text-[#36495e]'
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${toneClass}`}
    >
      <span className="opacity-70">{label}</span>
      <strong className="font-semibold">{value}</strong>
    </span>
  )
}

function ControlPlaneModeBar({
  mode,
  session
}: {
  mode: 'direct' | 'managed'
  session: ManagedSession | null
}) {
  if (mode !== 'managed' || !session) {
    return (
      <div
        role="status"
        aria-label="目前運行模式"
        className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-[#d6dfe8] bg-[#f6f8fb] px-3.5 py-2 text-xs text-[#4a5d73]"
      >
        <ModeBadge label="運行模式" value="Direct" />
        <span>直接連線管理，不啟用 Managed 帳號、團隊與租戶權限控制。</span>
      </div>
    )
  }

  const multiTenant = Boolean(session.multiTenantEnabled)
  const configMode = session.configMode ?? 'legacy'
  const rbacMode = session.tenantRbacMode ?? 'legacy_only'

  const rbacLabel =
    rbacMode === 'tenant_rbac_only'
      ? 'Tenant RBAC'
      : rbacMode === 'dual_intersection'
        ? 'Dual Intersection'
        : 'Legacy Team'
  const rbacTone =
    rbacMode === 'tenant_rbac_only'
      ? 'green'
      : rbacMode === 'dual_intersection'
        ? 'amber'
        : 'neutral'

  const hint =
    rbacMode === 'tenant_rbac_only'
      ? '依單一有效 Tenant RoleBinding 授權，支援跨租戶能力發布與訂閱。'
      : rbacMode === 'dual_intersection'
        ? '過渡驗證中：同時取舊 Team 與新 Tenant RBAC 的交集（不會取聯集）。'
        : multiTenant
          ? '已開啟多租戶介面（「租戶與服務」），但授權仍暫以舊 Team 規則為準。'
          : '依單一企業團隊（Team）隔離；人員須與 AgentOS 屬於同一團隊才能使用。'

  return (
    <div
      role="status"
      aria-label="目前運行模式"
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-[#d6dfe8] bg-[#f6f8fb] px-3.5 py-2 text-xs text-[#4a5d73]"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <ModeBadge label="運行模式" value="Managed" tone="blue" />
        <ModeBadge
          label="多租戶"
          value={multiTenant ? '開啟' : '關閉'}
          tone={multiTenant ? 'green' : 'neutral'}
        />
        <ModeBadge label="授權" value={rbacLabel} tone={rbacTone} />
        <ModeBadge label="設定" value={configMode} />
      </div>
      <span className="text-[#5a6d82]">{hint}</span>
    </div>
  )
}

export default function ControlPlane() {
  const {
    mode,
    session,
    activeTenantId,
    activeTenant,
    runtimes,
    activeRuntimeId,
    selectRuntime,
    onSessionExpired
  } = useManaged()
  const count = useStore((s) => s.connections.length)
  const { active } = useConnections()
  const [tab, setTab] = useQueryState('control_tab', { history: 'push' })
  const [importVersion, setImportVersion] = useState(0)
  const [configYamlDraft, setConfigYamlDraft] = useState<string | null>(null)

  const isManaged = mode === 'managed' && Boolean(session)
  const allowedNav = session?.allowedNav ?? []
  const managedConfig = session?.configMode === 'versioned' || session?.configMode === 'gitops'
  const showMultiTenant = isManaged && session?.multiTenantEnabled &&
    (activeTenantId || (session.isPlatformAdmin && managedConfig))
  const showConfigMgmt =
    isManaged && (Boolean(session?.multiTenantEnabled) || session?.configMode === 'gitops' || session?.configMode === 'versioned')

  const operations = tab === 'operations'
  const diff = tab === 'configuration-diff'
  const access = isManaged && tab === 'access' && allowedNav.includes('access')
  const audit = isManaged && tab === 'audit' && allowedNav.includes('audit')
  const services = isManaged && tab === 'services' && allowedNav.includes('services')
  const tenantsServices = showMultiTenant && tab === 'tenants-services'
  const configMgmt = showConfigMgmt && tab === 'config'
  const isPrimaryTab =
    !operations && !diff && !access && !audit && !services && !tenantsServices && !configMgmt
  const version = useStore((s) => s.authVersion)

  return (
    <main className="cp cp-page">
      {!isManaged && (
        <ConnectionHeader
          showFiles={isPrimaryTab}
          imported={() => setImportVersion((v) => v + 1)}
        />
      )}
      <ControlPlaneModeBar mode={mode} session={session} />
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
        {showMultiTenant && (
          <button
            aria-current={tenantsServices ? 'page' : undefined}
            onClick={() => void setTab('tenants-services')}
          >
            <Building2 />
            租戶與服務
          </button>
        )}
        {showConfigMgmt && (
          <button
            aria-current={configMgmt ? 'page' : undefined}
            onClick={() => void setTab('config')}
          >
            <FileCode2 />
            設定管理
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
        <ManagedAccess key={activeTenantId} session={session} onSessionExpired={onSessionExpired} />
      ) : audit && session ? (
        <ManagedAudit
          isPlatformAdmin={session.isPlatformAdmin}
          onSessionExpired={onSessionExpired}
        />
      ) : services ? (
        <ManagedServices onSessionExpired={onSessionExpired} />
      ) : tenantsServices && session ? (
        <ManagedTenantsServices
          key={activeTenantId}
          tenantId={activeTenantId ?? ''}
          tenantName={activeTenant?.name ?? activeTenantId ?? '平台層'}
          session={session}
          runtimes={runtimes}
          onSessionExpired={onSessionExpired}
          onRequestSubscribe={(cap) => {
            const draft = [
              'apiVersion: agent-platform/v1alpha1',
              'kind: ServiceSubscription',
              'metadata:',
              `  tenantId: ${activeTenantId}`,
              `  environment: ${cap.environment}`,
              `  id: sub-${cap.publicationId}`,
              'spec:',
              `  providerTenantId: ${cap.providerTenantId}`,
              `  publicationId: ${cap.publicationId}`,
              `  contractVersion: ${cap.contractVersion}`,
              `  consumerRuntimeId: ${runtimes[0]?.id ?? 'REPLACE_RUNTIME_ID'}`,
              '  workflowId: software-delivery',
              '  stepId: impact',
              '  actions: [invoke]',
              '  maxConcurrentRuns: 5',
              '  timeoutSeconds: 30',
              '  expiresAt: "2027-12-31T00:00:00Z"'
            ].join('\n')
            setConfigYamlDraft(draft)
            void setTab('config')
          }}
        />
      ) : configMgmt && session ? (
        <ManagedConfigManagement
          key={activeTenantId ?? '_platform'}
          tenantId={activeTenantId}
          tenantName={activeTenant?.name ?? '平台層'}
          session={session}
          initialYamlDraft={configYamlDraft}
          onSessionExpired={onSessionExpired}
        />
      ) : isManaged && session?.multiTenantEnabled && !activeTenantId ? (
        <p role="status" className="p-5 text-sm">
          目前沒有可用的租戶。請先聯絡平台管理員確認租戶與角色綁定，再重新載入頁面。
        </p>
      ) : isManaged && session ? (
        <ManagedFleet
          managedConfig={managedConfig}
          key={activeTenantId ?? '_legacy'}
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
